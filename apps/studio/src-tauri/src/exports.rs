//! 用户主动导出的成品文件落盘。
//!
//! 桌面端不依赖 WebView 的下载行为：`save_export_file` 把 Blob 字节写进
//! 数据根 `exports/`，返回真实绝对路径给前端展示。Web 端仍走浏览器下载。

use std::fs;
use std::path::PathBuf;

use base64::Engine as _;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportBundleItem {
    pub filename: String,
    pub bytes_base64: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportBundleResult {
    pub dir: String,
    pub files: Vec<String>,
}

/// 允许导出的扩展名：创作成品与可编辑文档，不含脚本/可执行文件。
const ALLOWED_EXTENSIONS: [&str; 15] = [
    "pptx", "ppt", "pdf", "png", "jpg", "jpeg", "webp", "gif", "wav", "mp3", "mp4", "txt", "md",
    "csv", "json",
];

/// 清洗用户提供的文件名：去路径、非法字符，限制长度，保留扩展名。
pub fn sanitize_export_filename(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("导出文件名为空".into());
    }
    let name = trimmed
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(trimmed)
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '|' | '?' | '*' | '\u{00}'..='\u{1f}' => '_',
            _ => c,
        })
        .collect::<String>()
        .trim()
        .to_string();
    if name.is_empty() || name == "_" {
        return Err("导出文件名无效".into());
    }
    let ext = name
        .rsplit('.')
        .next()
        .filter(|e| !e.is_empty() && e.len() < name.len())
        .map(|e| e.to_ascii_lowercase());
    let ext_suffix = ext.as_deref().unwrap_or("bin");
    // 截断时给扩展名留位，保证「含扩展名」的总长度仍受控。
    let mut capped: String = name
        .chars()
        .take(120 - ext_suffix.chars().count().min(20))
        .collect();
    if !capped
        .rsplit('.')
        .next()
        .map(|e| e.eq_ignore_ascii_case(ext_suffix))
        .unwrap_or(false)
    {
        capped = format!("{capped}.{ext_suffix}");
    }
    let final_ext = capped
        .rsplit('.')
        .next()
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    if !ALLOWED_EXTENSIONS.contains(&final_ext.as_str()) {
        return Err(format!("不支持的导出类型 .{final_ext}"));
    }
    Ok(capped)
}

/// 把 base64 编码的成品写入 `<数据根>/exports/`，同名自动加序号，返回绝对路径。
pub fn save_export_file(
    root: &std::path::Path,
    filename: &str,
    base64_bytes: &str,
) -> Result<PathBuf, String> {
    let safe_name = sanitize_export_filename(filename)?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(base64_bytes.trim())
        .map_err(|e| format!("导出内容 base64 解码失败：{e}"))?;
    if bytes.is_empty() {
        return Err("导出内容为空".into());
    }
    let dir = root.join("exports");
    fs::create_dir_all(&dir).map_err(|e| format!("创建导出目录失败：{e}"))?;

    let path = unique_target(&dir, &safe_name);
    fs::write(&path, &bytes).map_err(|e| format!("写入导出文件失败：{e}"))?;
    Ok(path)
}

/// 清洗导出文件夹名称，禁止路径穿越与非法字符。
pub fn sanitize_export_folder_name(raw: &str) -> String {
    let base = raw
        .trim()
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '|' | '?' | '*' | '.' | '\u{00}'..='\u{1f}' => '_',
            _ => c,
        })
        .collect::<String>()
        .trim_matches([' ', '_', '-'])
        .chars()
        .take(64)
        .collect::<String>();
    if base.is_empty() {
        "图文发稿包".to_owned()
    } else {
        base
    }
}

fn unique_dir(root_exports: &std::path::Path, safe_folder: &str) -> PathBuf {
    let first = root_exports.join(safe_folder);
    if !first.exists() {
        return first;
    }
    for n in 2..10_000u32 {
        let candidate = root_exports.join(format!("{safe_folder}-{n}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    root_exports.join(format!(
        "{safe_folder}-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or_default()
    ))
}

/// 批量导出发稿包：在 `<数据根>/exports/<目录名>/` 下写入全部 PNG/TXT/MD 等成品，绝不覆盖既有目录。
pub fn save_export_bundle(
    root: &std::path::Path,
    folder_name: &str,
    items: &[ExportBundleItem],
) -> Result<ExportBundleResult, String> {
    if items.is_empty() {
        return Err("导出包为空，至少需要 1 个文件".into());
    }
    if items.len() > 60 {
        return Err("单次导出文件过多（上限 60 个）".into());
    }
    let exports_root = root.join("exports");
    fs::create_dir_all(&exports_root).map_err(|e| format!("创建导出目录失败：{e}"))?;
    let safe_folder = sanitize_export_folder_name(folder_name);
    let target_dir = unique_dir(&exports_root, &safe_folder);
    fs::create_dir_all(&target_dir).map_err(|e| format!("创建发稿目录失败：{e}"))?;

    let mut written = Vec::with_capacity(items.len());
    for item in items {
        let safe_name = sanitize_export_filename(&item.filename)?;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(item.bytes_base64.trim())
            .map_err(|e| format!("文件「{safe_name}」解码失败：{e}"))?;
        if bytes.is_empty() {
            return Err(format!("文件「{safe_name}」内容为空"));
        }
        let file_path = unique_target(&target_dir, &safe_name);
        fs::write(&file_path, &bytes).map_err(|e| format!("写入「{safe_name}」失败：{e}"))?;
        written.push(file_path.to_string_lossy().into_owned());
    }

    Ok(ExportBundleResult {
        dir: target_dir.to_string_lossy().into_owned(),
        files: written,
    })
}

/// 同名冲突时生成 `name-2.ext`、`name-3.ext`…，绝不覆盖既有导出。
fn unique_target(dir: &std::path::Path, safe_name: &str) -> PathBuf {
    let first = dir.join(safe_name);
    if !first.exists() {
        return first;
    }
    let (stem, ext) = match safe_name.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() => (s.to_string(), format!(".{e}")),
        _ => (safe_name.to_string(), String::new()),
    };
    for n in 2..10_000u32 {
        let candidate = dir.join(format!("{stem}-{n}{ext}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    dir.join(format!(
        "{stem}-{}{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or_default(),
        ext
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp_root(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("yz-exports-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn sanitizes_names_and_rejects_bad_types() {
        assert_eq!(
            sanitize_export_filename("..\\..\\evil\\客户合作简报.pptx").unwrap(),
            "客户合作简报.pptx"
        );
        assert_eq!(
            sanitize_export_filename("a<b>:c.PPTX").unwrap(),
            "a_b__c.PPTX"
        );
        assert!(sanitize_export_filename("").is_err());
        assert!(sanitize_export_filename("no-ext").is_err());
        assert!(sanitize_export_filename("virus.exe").is_err());
        assert!(sanitize_export_filename("script.sh").is_err());
        // 超长名字仍保留扩展名
        let long = format!("{}.pptx", "长".repeat(200));
        let cleaned = sanitize_export_filename(&long).unwrap();
        assert!(cleaned.ends_with(".pptx"));
        assert!(cleaned.chars().count() <= 121);
    }

    #[test]
    fn writes_file_and_never_overwrites() {
        use base64::Engine as _;
        let root = tmp_root("write");
        let payload = base64::engine::general_purpose::STANDARD.encode(b"PK\x03\x04hello");
        let p1 = save_export_file(&root, "导出.pptx", &payload).unwrap();
        assert!(p1.starts_with(root.join("exports")));
        assert_eq!(fs::read(&p1).unwrap(), b"PK\x03\x04hello");
        let p2 = save_export_file(&root, "导出.pptx", &payload).unwrap();
        assert_ne!(p1, p2);
        assert!(p2.to_string_lossy().contains("导出-2.pptx"));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_empty_payload() {
        let root = tmp_root("empty");
        let err = save_export_file(&root, "a.pptx", "").unwrap_err();
        assert!(err.contains("解码失败") || err.contains("为空"), "{err}");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn writes_export_bundle_folder_without_overwriting_and_guards_names() {
        let root = tmp_root("bundle");
        let items = vec![
            ExportBundleItem {
                filename: "xhs_00_封面.png".into(),
                bytes_base64: base64::engine::general_purpose::STANDARD
                    .encode(b"\x89PNG\r\n\x1a\n"),
            },
            ExportBundleItem {
                filename: "..\\..\\小红书文案.txt".into(),
                bytes_base64: base64::engine::general_purpose::STANDARD
                    .encode("标题与正文".as_bytes()),
            },
        ];
        let r1 = save_export_bundle(&root, "../我的发稿包", &items).unwrap();
        assert!(PathBuf::from(&r1.dir).starts_with(root.join("exports")));
        assert_eq!(r1.files.len(), 2);
        assert!(PathBuf::from(&r1.files[0]).is_file());
        assert!(PathBuf::from(&r1.files[1]).ends_with("小红书文案.txt"));

        let r2 = save_export_bundle(&root, "../我的发稿包", &items).unwrap();
        assert_ne!(r1.dir, r2.dir);
        assert!(r2.dir.contains("我的发稿包-2"));

        let bad = vec![ExportBundleItem {
            filename: "evil.exe".into(),
            bytes_base64: base64::engine::general_purpose::STANDARD.encode(b"x"),
        }];
        assert!(save_export_bundle(&root, "bad", &bad).is_err());
        let _ = fs::remove_dir_all(&root);
    }
}
