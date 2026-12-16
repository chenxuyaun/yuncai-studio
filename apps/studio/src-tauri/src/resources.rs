//! 资源图库（衣服 / 姿势 / 人物 / 深度…）：索引与图片都从服务器取。
//!
//! 为什么放在 Rust 侧：
//! - 前端 CSP 只允许 `'self'` 与 `asset:`，外链图片和 `fetch` 都会被拦；
//! - 下载完立刻落进资产目录，之后统一走 `convertFileSrc`，和其它素材一条路。
//!
//! 安全边界（**不信任前端传进来的 URL**）：
//! - 索引地址由固定模板拼（`{origin}/muse/assets/resources/index.json`）；
//! - 图片只接受 `/api/resources/file?` 开头的相对路径，且 `source` 必须在白名单里，
//!   `path` 不许 `..`、不许以 `/` 开头 —— 与服务器端同一套规则，双保险。

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};

/// 服务器认可的图库来源（与 `openmuse/apps/server/src/resource-files.ts` 的 RESOURCE_SOURCES 对齐）。
pub const SOURCES: &[&str] = &["costume", "pose", "portrait", "depth", "handraw", "gallery"];

/// 单张图片下载上限：原图最大约几 MB，超过这个数说明不对劲，直接放弃。
const MAX_IMAGE_BYTES: usize = 40 * 1024 * 1024;

/// 索引条目（字段与服务器 `/muse/assets/resources/index.json` 一致）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResourceEntry {
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub cat: String,
    #[serde(default)]
    pub kind: String,
    /// 相对路径，形如 `/api/resources/file?source=costume&variant=thumb&path=AUT-0001.webp`
    #[serde(default)]
    pub thumb: String,
    #[serde(default)]
    pub full: String,
}

/// 从 API 基址推出站点根（`https://yuncai.site/muse-api` → `https://yuncai.site`）。
pub fn site_origin(api_base: &str) -> String {
    let trimmed = api_base.trim_end_matches('/');
    match trimmed.strip_suffix("/muse-api") {
        Some(origin) => origin.to_owned(),
        None => trimmed.to_owned(),
    }
}

/// 索引地址。
pub fn index_url(api_base: &str) -> String {
    format!("{}/muse/assets/resources/index.json", site_origin(api_base))
}

/// 相对资源路径是否可接受：只认 `/api/resources/file?...`，且参数合法。
pub fn is_safe_resource_url(relative: &str) -> bool {
    let Some(query) = relative.strip_prefix("/api/resources/file?") else {
        return false;
    };
    let mut source = None;
    let mut path = None;
    for pair in query.split('&') {
        let mut parts = pair.splitn(2, '=');
        let key = parts.next().unwrap_or("");
        let value = parts.next().unwrap_or("");
        match key {
            "source" => source = Some(value),
            "path" => path = Some(value),
            "variant" => {
                if !matches!(value, "thumb" | "full") {
                    return false;
                }
            }
            _ => return false,
        }
    }
    let (Some(source), Some(path)) = (source, path) else {
        return false;
    };
    if !SOURCES.contains(&source) {
        return false;
    }
    is_safe_relative_path(path)
}

/// 相对路径校验：非空、长度合理、不许绝对路径、不许 `..`、不许空段。
pub fn is_safe_relative_path(value: &str) -> bool {
    if value.is_empty() || value.len() > 300 {
        return false;
    }
    if value.starts_with('/') || value.contains("..") || value.contains('\\') {
        return false;
    }
    value.split('/').all(|segment| {
        !segment.is_empty()
            && segment
                .chars()
                .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-' | ' '))
    })
}

fn get(url: &str, timeout: Duration) -> Result<(u16, String, Vec<u8>), String> {
    let response = ureq::get(url)
        .timeout(timeout)
        .call()
        .map_err(|error| match error {
            ureq::Error::Status(code, _) => format!("服务器返回 HTTP {code}"),
            ureq::Error::Transport(transport) => format!("连不上服务器（{}）", transport.kind()),
        })?;
    let status = response.status();
    let content_type = response.header("content-type").unwrap_or("").to_owned();
    let mut bytes = Vec::new();
    response
        .into_reader()
        .take((MAX_IMAGE_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("下载中断：{error}"))?;
    Ok((status, content_type, bytes))
}

use std::io::Read as _;

/// 拉索引（一次性 6000+ 条，约 2MB）。
pub fn fetch_index(api_base: &str) -> Result<Vec<ResourceEntry>, String> {
    let url = index_url(api_base);
    let (status, _content_type, bytes) = get(&url, Duration::from_secs(30))?;
    if status != 200 {
        return Err(format!("索引拉取失败：HTTP {status}"));
    }
    serde_json::from_slice::<Vec<ResourceEntry>>(&bytes)
        .map_err(|error| format!("索引不是预期的 JSON：{error}"))
}

/// 下载一张图到资产目录，返回本地绝对路径。
pub fn fetch_image(api_base: &str, relative: &str, assets_dir: &Path) -> Result<PathBuf, String> {
    if !is_safe_resource_url(relative) {
        return Err("这个资源地址不在白名单里，拒绝下载".to_owned());
    }
    let url = format!("{}{relative}", api_base.trim_end_matches('/'));
    let (status, content_type, bytes) = get(&url, Duration::from_secs(60))?;
    if status != 200 {
        return Err(format!("图片下载失败：HTTP {status}"));
    }
    if !content_type.starts_with("image/") {
        return Err(format!("返回的不是图片（{content_type}）"));
    }
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err("这张图太大了，放弃下载".to_owned());
    }
    let ext = yz_kernel::detect_image_ext(&bytes).unwrap_or("png");
    let name = format!("resource-{}.{ext}", uuid::Uuid::new_v4().simple());
    std::fs::create_dir_all(assets_dir).map_err(|error| format!("无法创建资产目录：{error}"))?;
    let path = assets_dir.join(name);
    std::fs::write(&path, &bytes).map_err(|error| format!("写文件失败：{error}"))?;
    Ok(path)
}

/// 读取一份**文本类**资源（项目文档是 .md）：只允许静态资源根的 `/resources/` 下文件，
/// 上限 2MB，返回原文。图片仍走 `fetch_image`。
pub fn fetch_text(api_base: &str, relative: &str) -> Result<String, String> {
    let Some(path) = relative.strip_prefix("/resources/") else {
        return Err("只支持读取 /resources/ 下的文档".to_owned());
    };
    if !is_safe_relative_path(&format!("resources/{path}")) {
        return Err("这个文档路径不合法，拒绝读取".to_owned());
    }
    // 文档在静态根（{origin}/muse/assets/…），不是 API 基址。
    let url = format!("{}/muse/assets{relative}", site_origin(api_base));
    let (status, content_type, bytes) = get(&url, Duration::from_secs(30))?;
    if status != 200 {
        return Err(format!("文档读取失败：HTTP {status}"));
    }
    if bytes.len() > 2 * 1024 * 1024 {
        return Err("这份文档太大了（超过 2MB）".to_owned());
    }
    if content_type.starts_with("image/") {
        return Err("这是图片，不是文档".to_owned());
    }
    String::from_utf8(bytes).map_err(|_| "文档不是 UTF-8 文本".to_owned())
}

/// 知识库检索结果条目（字段与检索服务 `/knowledge/search` 的 results 一致）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KnowledgeHit {
    pub id: String,
    #[serde(rename = "docId", default)]
    pub doc_id: String,
    #[serde(default)]
    pub file: String,
    #[serde(default)]
    pub heading: String,
    #[serde(default)]
    pub line: u32,
    #[serde(default)]
    pub anchor: String,
    #[serde(default)]
    pub snippet: String,
    #[serde(default)]
    pub score: f64,
    #[serde(default)]
    pub url: String,
}

/// 查询参数百分号编码（RFC 3986 unreserved 之外全编码；避免为一个小参数引依赖）。
fn encode_query_component(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.as_bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                out.push(*byte as char)
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

/// 知识库检索（AKOS 一期）：前端 CSP 不允许外域 fetch，走这条 Rust 通道。
/// 检索服务在 `{origin}/knowledge/`（nginx 反代 127.0.0.1:18700），返回 Top-K 块。
pub fn fetch_knowledge_search(
    api_base: &str,
    query: &str,
    limit: usize,
) -> Result<Vec<KnowledgeHit>, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Err("搜索词是空的".to_owned());
    }
    if trimmed.chars().count() > 200 {
        return Err("搜索词太长（最多 200 字）".to_owned());
    }
    let limit = limit.clamp(1, 50);
    let url = format!(
        "{}/knowledge/search?q={}&limit={limit}",
        site_origin(api_base),
        encode_query_component(trimmed)
    );
    let (status, _content_type, bytes) = get(&url, Duration::from_secs(10))?;
    if status != 200 {
        return Err(format!("知识库检索失败：HTTP {status}"));
    }
    #[derive(Deserialize)]
    struct SearchBody {
        #[serde(default)]
        results: Vec<KnowledgeHit>,
    }
    let body: SearchBody = serde_json::from_slice(&bytes)
        .map_err(|error| format!("检索结果不是预期的 JSON：{error}"))?;
    Ok(body.results)
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn derives_origin_from_api_base() {
        assert_eq!(
            site_origin("https://yuncai.site/muse-api"),
            "https://yuncai.site"
        );
        assert_eq!(
            site_origin("https://yuncai.site/muse-api/"),
            "https://yuncai.site"
        );
        assert_eq!(
            index_url("https://yuncai.site/muse-api"),
            "https://yuncai.site/muse/assets/resources/index.json"
        );
    }

    #[test]
    fn only_whitelisted_resource_urls_pass() {
        assert!(is_safe_resource_url(
            "/api/resources/file?source=costume&variant=thumb&path=AUT-0001.webp"
        ));
        assert!(is_safe_resource_url(
            "/api/resources/file?source=pose&variant=full&path=full_sexy_P001_side.png"
        ));
        // 其它接口、缺参数、非法来源、越界路径、非法 variant 一律拒绝
        assert!(!is_safe_resource_url("/api/library/prompts?offset=0"));
        assert!(!is_safe_resource_url(
            "/api/resources/file?source=costume&variant=thumb"
        ));
        assert!(!is_safe_resource_url(
            "/api/resources/file?source=secret&variant=thumb&path=a.webp"
        ));
        assert!(!is_safe_resource_url(
            "/api/resources/file?source=costume&variant=thumb&path=../etc/passwd"
        ));
        assert!(!is_safe_resource_url(
            "/api/resources/file?source=costume&variant=huge&path=a.webp"
        ));
        assert!(!is_safe_resource_url(
            "https://evil.example.com/api/resources/file?source=costume&variant=thumb&path=a.webp"
        ));
    }

    #[test]
    fn relative_path_rules() {
        assert!(is_safe_relative_path("AUT-0001.webp"));
        assert!(is_safe_relative_path("chunks/3d_12.json"));
        assert!(!is_safe_relative_path("/abs.webp"));
        assert!(!is_safe_relative_path("a/../b.webp"));
        assert!(!is_safe_relative_path("a//b.webp"));
        assert!(!is_safe_relative_path(""));
    }
}
