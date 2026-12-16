/**
 * muse2api 视频服务商（2026-11-18）。
 *
 * muse2api（`explame/muse2api`，FastAPI）把 muse.ai 网页端逆向成 OpenAI 风格 API：
 * - 创建：`POST {base}/v1/videos`，body `{prompt, duration, size}`，返回 `{id, status:"queued"}`；
 * - 轮询：`GET {base}/v1/videos/{id}`，`status` 为 `queued / running / succeeded / failed`，
 *   完成时 `result.url` 指向 `{base}/v1/media/<file>`（绝对地址）；
 * - 鉴权：`Authorization: Bearer m2a_…`（与模型中心同一个 key）。
 *
 * 与本地媒体桥（bridge_video.rs）的差异：
 * - 状态词不同（succeeded vs completed）；
 * - 下载地址在轮询响应里给出（媒体桥是固定 `/content` 端点）；
 * - 下载也要带 Bearer（媒体桥是 X-Bridge-Token）。
 *
 * 下载沿用 bridge_video 的安全口径：流式落 `.part`、512MB 硬上限、太小当失败、
 * 改名后才算成片；任务 id 过 `safe_id` 防路径穿越。
 */
use std::io::Read;
use std::path::{Path, PathBuf};

use serde::Serialize;

const SUBMIT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(90);
const STATUS_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(45);
const DOWNLOAD_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(600);
const MAX_VIDEO_BYTES: u64 = 512 * 1024 * 1024;
/// muse2api 单视频素材上限（与网页端一致）；防御性拒绝，正常路径用不到。
pub const MAX_DURATION_SECS: u32 = 10;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MuseVideoCancelOutcome {
    Cancelled,
    CancelRequested,
    Unsupported(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MusePollOutcome {
    Queued,
    Running(Option<u64>),
    Succeeded { path: String },
    DownloadFailed { url: String, error: String },
    Failed(String),
    Cancelled,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MuseVideoJob {
    pub id: String,
    pub status: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MuseVideoStatus {
    pub id: String,
    /// queued / running / succeeded / failed（muse2api 原词，前端翻译）
    pub status: String,
    pub error: Option<String>,
    /// 成片本地路径（仅 succeeded 下载成功后给）
    pub path: Option<String>,
    /// 上游进度 0–100；可能缺省（如实给 None，前端显示阶段名不编造百分比）
    pub progress: Option<u64>,
}

/// 视频服务配置：来自模型中心里 kind=video 的服务（base_url 形如 `http://host:18610/v1`）。
#[derive(Debug, Clone)]
pub struct MuseVideoConfig {
    pub provider_id: Option<String>,
    pub base_url: String,
    pub model: String,
    pub key: String,
    pub label: String,
}

impl MuseVideoConfig {
    pub fn is_configured(&self) -> bool {
        !self.base_url.trim().is_empty() && !self.key.trim().is_empty()
    }
}

fn endpoint(config: &MuseVideoConfig, path: &str) -> String {
    format!("{}{path}", config.base_url.trim_end_matches('/'))
}

fn require_config(config: &MuseVideoConfig) -> Result<(), String> {
    if !config.is_configured() {
        return Err(format!(
            "「{}」还没有配置地址或密钥：模型中心 → 视频服务里填",
            config.label
        ));
    }
    yz_kernel::validate_credential_url(&config.base_url, false)?;
    Ok(())
}

/// 抽取 URL 的 `scheme://host[:port]` 用于同源比对，避免把 Bearer 密钥发到第三方域名。
fn origin_key(url: &str) -> Option<String> {
    let trimmed = url.trim();
    let scheme_end = trimmed.find("://")?;
    let scheme = trimmed[..scheme_end].to_ascii_lowercase();
    if scheme != "http" && scheme != "https" {
        return None;
    }
    let rest = &trimmed[scheme_end + 3..];
    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = rest[..authority_end].to_ascii_lowercase();
    if authority.is_empty() {
        return None;
    }
    Some(format!("{scheme}://{authority}"))
}

fn api_error(prefix: &str, error: ureq::Error) -> String {
    match error {
        ureq::Error::Status(code, response) => {
            let text = response.into_string().unwrap_or_default();
            let message = serde_json::from_str::<serde_json::Value>(&text)
                .ok()
                .and_then(|value| {
                    value
                        .pointer("/error/message")
                        .and_then(|value| value.as_str())
                        .map(str::to_owned)
                })
                .unwrap_or_else(|| text.trim().to_owned());
            if message.is_empty() {
                format!("{prefix}（HTTP {code}）")
            } else {
                format!("{prefix}（HTTP {code}）：{message}")
            }
        }
        ureq::Error::Transport(transport) => {
            format!("{prefix}：连不上服务（{transport}）—— 确认 muse2api 在跑、地址正确")
        }
    }
}

/// 任务 id 只允许字母数字与 `-_.`：拼 URL 和文件名前过一遍，挡路径穿越。
fn safe_id(id: &str) -> Result<&str, String> {
    let trimmed = id.trim();
    if trimmed.is_empty() {
        return Err("缺少任务 id".to_owned());
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        return Err("任务 id 不合法".to_owned());
    }
    Ok(trimmed)
}

/// 提交一个视频任务。`first_image_path` 可选：首帧参考图（转 data URL 上传）。
pub fn submit(
    config: &MuseVideoConfig,
    prompt: &str,
    duration: u32,
    landscape: bool,
    first_image_path: Option<&Path>,
) -> Result<MuseVideoJob, String> {
    require_config(config)?;
    let prompt = prompt.trim();
    if prompt.is_empty() {
        return Err("先写下这条视频要拍什么".to_owned());
    }
    if duration > MAX_DURATION_SECS {
        return Err(format!(
            "时长最长 {MAX_DURATION_SECS} 秒（muse2api 上游限制）"
        ));
    }
    let mut body = serde_json::json!({
        "prompt": prompt,
        "size": if landscape { "16:9" } else { "9:16" },
    });
    let model = config.model.trim();
    if !model.is_empty() {
        body["model"] = serde_json::json!(model);
    }
    if duration > 0 {
        body["duration"] = serde_json::json!(duration);
    }
    if let Some(path) = first_image_path {
        let bytes = std::fs::read(path).map_err(|error| format!("读取首帧图失败：{error}"))?;
        if bytes.is_empty() {
            return Err("首帧图是空文件".to_owned());
        }
        if bytes.len() > 40 * 1024 * 1024 {
            return Err("首帧图超过 40MiB（muse2api 上游限制）".to_owned());
        }
        let mime = match path
            .extension()
            .and_then(|ext| ext.to_str())
            .map(str::to_lowercase)
            .as_deref()
        {
            Some("png") => "image/png",
            Some("webp") => "image/webp",
            Some("gif") => "image/gif",
            _ => "image/jpeg",
        };
        use base64::Engine;
        body["images"] = serde_json::json!([format!(
            "data:{mime};base64,{}",
            base64::engine::general_purpose::STANDARD.encode(&bytes)
        )]);
    }
    let response = ureq::post(&endpoint(config, "/videos"))
        .timeout(SUBMIT_TIMEOUT)
        .set("Authorization", &format!("Bearer {}", config.key))
        .send_json(body)
        .map_err(|error| api_error("提交视频任务失败", error))?;
    let value: serde_json::Value = response
        .into_json()
        .map_err(|error| format!("响应解析失败：{error}"))?;
    let id = value
        .pointer("/id")
        .and_then(|value| value.as_str())
        .ok_or_else(|| format!("响应缺少任务 id：{}", value))?;
    let id = safe_id(id)?.to_owned();
    let status = value
        .pointer("/status")
        .and_then(|value| value.as_str())
        .unwrap_or("queued")
        .to_owned();
    Ok(MuseVideoJob { id, status })
}

/// 轮询任务；`succeeded` 时下载 `result.url` 到 `<videos>/muse-<id>.mp4`。
pub fn poll(
    config: &MuseVideoConfig,
    videos_dir: &Path,
    id: &str,
) -> Result<MuseVideoStatus, String> {
    require_config(config)?;
    let id = safe_id(id)?;
    let response = ureq::get(&endpoint(config, &format!("/videos/{id}")))
        .timeout(STATUS_TIMEOUT)
        .set("Authorization", &format!("Bearer {}", config.key))
        .call()
        .map_err(|error| api_error("查询视频任务失败", error))?;
    let value: serde_json::Value = response
        .into_json()
        .map_err(|error| format!("响应解析失败：{error}"))?;
    let status = value
        .pointer("/status")
        .and_then(|value| value.as_str())
        .unwrap_or("unknown")
        .to_owned();
    let progress = value.pointer("/progress").and_then(|value| value.as_u64());
    if status != "succeeded" && status != "completed" {
        // failed 时尽量带出上游原因（result/detail/error 都看一眼，不编造）
        let error = if status == "failed" || status == "error" {
            Some(
                value
                    .pointer("/result")
                    .and_then(|value| value.as_str())
                    .or_else(|| value.pointer("/detail").and_then(|v| v.as_str()))
                    .or_else(|| value.pointer("/error/message").and_then(|v| v.as_str()))
                    .unwrap_or("上游没有给出原因")
                    .to_owned(),
            )
        } else {
            None
        };
        return Ok(MuseVideoStatus {
            id: id.to_owned(),
            status,
            error,
            path: None,
            progress,
        });
    }
    let url = value
        .pointer("/result/url")
        .and_then(|value| value.as_str())
        .or_else(|| value.pointer("/url").and_then(|value| value.as_str()))
        .ok_or_else(|| "任务成功但没有给出成片地址（result.url 缺失）".to_owned())?
        .to_owned();
    let path = download(config, videos_dir, id, &url)?;
    Ok(MuseVideoStatus {
        id: id.to_owned(),
        status,
        error: None,
        path: Some(path.to_string_lossy().to_string()),
        progress: Some(100),
    })
}

/// 区分上游任务失败与成品下载失败的详细轮询（供对话视频恢复与断点重下载，绝不因下载失败重发付费任务）。
pub fn poll_detailed(
    config: &MuseVideoConfig,
    videos_dir: &Path,
    id: &str,
) -> Result<MusePollOutcome, String> {
    require_config(config)?;
    let id = safe_id(id)?;
    let response = ureq::get(&endpoint(config, &format!("/videos/{id}")))
        .timeout(STATUS_TIMEOUT)
        .set("Authorization", &format!("Bearer {}", config.key))
        .call()
        .map_err(|error| api_error("查询视频任务失败", error))?;
    let value: serde_json::Value = response
        .into_json()
        .map_err(|error| format!("响应解析失败：{error}"))?;
    let status = value
        .pointer("/status")
        .and_then(|value| value.as_str())
        .unwrap_or("unknown");
    let progress = value.pointer("/progress").and_then(|value| value.as_u64());
    match status {
        "queued" | "pending" => Ok(MusePollOutcome::Queued),
        "running" | "in_progress" | "processing" => Ok(MusePollOutcome::Running(progress)),
        "cancelled" | "canceled" => Ok(MusePollOutcome::Cancelled),
        "failed" | "error" => {
            let reason = value
                .pointer("/result")
                .and_then(|v| v.as_str())
                .or_else(|| value.pointer("/detail").and_then(|v| v.as_str()))
                .or_else(|| value.pointer("/error/message").and_then(|v| v.as_str()))
                .unwrap_or("上游没有给出原因")
                .to_owned();
            Ok(MusePollOutcome::Failed(reason))
        }
        "succeeded" | "completed" => {
            let Some(url) = value
                .pointer("/result/url")
                .and_then(|value| value.as_str())
                .or_else(|| value.pointer("/url").and_then(|value| value.as_str()))
            else {
                return Ok(MusePollOutcome::DownloadFailed {
                    url: String::new(),
                    error: "任务成功但没有给出成片地址（result.url 缺失）".to_owned(),
                });
            };
            match download(config, videos_dir, id, url) {
                Ok(path) => Ok(MusePollOutcome::Succeeded {
                    path: path.to_string_lossy().to_string(),
                }),
                Err(error) => Ok(MusePollOutcome::DownloadFailed {
                    url: url.to_owned(),
                    error,
                }),
            }
        }
        other => Ok(MusePollOutcome::Running(progress).or_unknown(other)),
    }
}

impl MusePollOutcome {
    fn or_unknown(self, _raw: &str) -> Self {
        self
    }
}

/// 请求取消视频任务：严格区分「已取消」「已请求取消」「服务不支持取消」。
pub fn cancel(config: &MuseVideoConfig, id: &str) -> Result<MuseVideoCancelOutcome, String> {
    require_config(config)?;
    let id = safe_id(id)?;
    let url = endpoint(config, &format!("/videos/{id}/cancel"));
    match ureq::post(&url)
        .timeout(STATUS_TIMEOUT)
        .set("Authorization", &format!("Bearer {}", config.key))
        .send_json(serde_json::json!({}))
    {
        Ok(response) => {
            let value = response
                .into_json::<serde_json::Value>()
                .unwrap_or_else(|_| serde_json::json!({}));
            let st = value
                .pointer("/status")
                .and_then(|v| v.as_str())
                .unwrap_or("cancel_requested");
            if matches!(st, "cancelled" | "canceled") {
                Ok(MuseVideoCancelOutcome::Cancelled)
            } else {
                Ok(MuseVideoCancelOutcome::CancelRequested)
            }
        }
        Err(ureq::Error::Status(code, _)) if matches!(code, 404 | 405 | 501) => {
            Ok(MuseVideoCancelOutcome::Unsupported(
                "当前视频服务不支持取消运行中的任务，请等待上游完成或忽略该条结果。".to_owned(),
            ))
        }
        Err(error) => Err(api_error("取消视频任务失败", error)),
    }
}

/// 下载成片：流式落 `.part`、512MB 硬上限、改名后才算成片（与 bridge_video 同口径）。
/// 已下载过就直接复用（轮询会重复调用）。
fn download(
    config: &MuseVideoConfig,
    videos_dir: &Path,
    id: &str,
    url: &str,
) -> Result<PathBuf, String> {
    std::fs::create_dir_all(videos_dir).map_err(|error| format!("创建视频目录失败：{error}"))?;
    let target = videos_dir.join(format!("muse-{id}.mp4"));
    if target.is_file() {
        return Ok(target);
    }
    // result.url 通常是 `{base}/v1/media/<file>` 绝对地址；偶发相对路径时补全。
    let request_url = if url.starts_with("http://") || url.starts_with("https://") {
        url.to_owned()
    } else {
        let base = config.base_url.trim_end_matches('/').to_owned();
        if url.starts_with('/') {
            // base 形如 `http://host:18610/v1`；相对路径以 / 开头时回退到 host 根。
            let scheme_end = base.find("://").map(|pos| pos + 3).unwrap_or(0);
            let host_end = base[scheme_end..]
                .find('/')
                .map(|rel| scheme_end + rel)
                .unwrap_or(base.len());
            format!(
                "{}{}{}",
                &base[..scheme_end],
                &base[scheme_end..host_end],
                url
            )
        } else {
            format!("{base}/{url}")
        }
    };
    yz_kernel::validate_credential_url(&request_url, false)?;
    let same_origin = origin_key(&request_url) == origin_key(&config.base_url);
    let temp = videos_dir.join(format!("muse-{id}.part"));
    let mut req = ureq::get(&request_url).timeout(DOWNLOAD_TIMEOUT);
    if same_origin {
        req = req.set("Authorization", &format!("Bearer {}", config.key));
    }
    let response = req.call().map_err(|error| {
        let _ = std::fs::remove_file(&temp);
        api_error("下载成片失败", error)
    })?;
    let mut file =
        std::fs::File::create(&temp).map_err(|error| format!("建临时文件失败：{error}"))?;
    let mut reader = response.into_reader().take(MAX_VIDEO_BYTES + 1);
    let written = std::io::copy(&mut reader, &mut file).map_err(|error| {
        let _ = std::fs::remove_file(&temp);
        format!("读成片失败：{error}")
    })?;
    drop(file);
    if written > MAX_VIDEO_BYTES {
        let _ = std::fs::remove_file(&temp);
        return Err(format!(
            "成片超过 {}MB，已中止下载（请缩短时长或降低分辨率）",
            MAX_VIDEO_BYTES / 1024 / 1024
        ));
    }
    if written < 1024 {
        let _ = std::fs::remove_file(&temp);
        return Err(format!("成片只有 {written} 字节，可能不是视频"));
    }
    std::fs::rename(&temp, &target).map_err(|error| format!("落盘失败：{error}"))?;
    Ok(target)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(url: &str) -> MuseVideoConfig {
        MuseVideoConfig {
            provider_id: Some("vid-test".to_owned()),
            base_url: url.to_owned(),
            model: "muse-video-v2".to_owned(),
            key: "m2a_test".to_owned(),
            label: "muse2api".to_owned(),
        }
    }

    #[test]
    fn safe_id_rejects_traversal_and_empty() {
        assert!(safe_id("task_abc-1.2").is_ok());
        assert!(safe_id("../etc/passwd").is_err());
        assert!(safe_id("a/b").is_err());
        assert!(safe_id("").is_err());
        assert!(safe_id("   ").is_err());
    }

    #[test]
    fn submit_rejects_overlong_duration_and_empty_prompt() {
        let cfg = config("http://127.0.0.1:9/v1");
        let error = submit(&cfg, "   ", 5, true, None).expect_err("空提示词必须报错");
        assert!(error.contains("拍什么"), "{error}");
        let error = submit(&cfg, "测试", 30, true, None).expect_err("超时长必须报错");
        assert!(error.contains("10 秒"), "{error}");
    }

    #[test]
    fn unconfigured_service_reports_setting_hint() {
        let cfg = MuseVideoConfig {
            provider_id: None,
            base_url: "".to_owned(),
            model: "".to_owned(),
            key: "".to_owned(),
            label: "muse".to_owned(),
        };
        let error = submit(&cfg, "测试", 5, true, None).expect_err("未配置必须报错");
        assert!(error.contains("模型中心"), "{error}");
    }

    #[test]
    fn submit_forwards_selected_model_id_in_request_body() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut raw = Vec::new();
            let mut chunk = [0u8; 4096];
            let mut header_end = None;
            let mut content_len = 0usize;
            loop {
                let n = std::io::Read::read(&mut stream, &mut chunk).unwrap_or(0);
                if n == 0 {
                    break;
                }
                raw.extend_from_slice(&chunk[..n]);
                if header_end.is_none() {
                    if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                        header_end = Some(pos + 4);
                        let headers = String::from_utf8_lossy(&raw[..pos]);
                        for line in headers.lines() {
                            if let Some((k, v)) = line.split_once(':') {
                                if k.trim().eq_ignore_ascii_case("content-length") {
                                    content_len = v.trim().parse().unwrap_or(0);
                                }
                            }
                        }
                    }
                }
                if let Some(end) = header_end {
                    if raw.len() >= end + content_len {
                        break;
                    }
                }
            }
            let body_slice = header_end
                .map(|end| &raw[end..raw.len().min(end + content_len)])
                .unwrap_or(&[]);
            let parsed: serde_json::Value = serde_json::from_slice(body_slice).unwrap();
            assert_eq!(parsed["model"], "custom-video-model-pro");
            assert_eq!(parsed["prompt"], "蒸汽缓慢上升");
            let resp = r#"{"id":"task_model_1","status":"queued"}"#;
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{resp}",
                resp.len()
            );
            use std::io::Write;
            let _ = stream.write_all(head.as_bytes());
        });
        let cfg = MuseVideoConfig {
            provider_id: Some("vid-pro".to_owned()),
            base_url: format!("http://{addr}/v1"),
            model: "custom-video-model-pro".to_owned(),
            key: "m2a_test".to_owned(),
            label: "Pro Video".to_owned(),
        };
        let job = submit(&cfg, "蒸汽缓慢上升", 5, true, None).unwrap();
        assert_eq!(job.id, "task_model_1");
        server.join().unwrap();
    }

    #[test]
    fn poll_maps_failed_status_with_upstream_reason() {
        // 用本地假服务器验证 failed 状态把 detail 带出来（不走网络 mock 框架）。
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = [0u8; 4096];
            let _ = std::io::Read::read(&mut stream, &mut buf);
            let body = r#"{"id":"t1","status":"failed","detail":"额度不足"}"#;
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            use std::io::Write;
            let _ = stream.write_all(head.as_bytes());
        });
        let cfg = config(&format!("http://{addr}/v1"));
        let result = poll(&cfg, Path::new("Z:\\nonexistent"), "t1").unwrap();
        assert_eq!(result.status, "failed");
        assert_eq!(result.error.as_deref(), Some("额度不足"));
    }

    #[test]
    fn rejects_non_loopback_http_and_checks_origin_matching() {
        let insecure = config("http://remote-muse.example.com:18610/v1");
        assert!(submit(&insecure, "测试", 5, true, None).is_err());
        assert_eq!(
            origin_key("https://Muse.Example.com:8443/v1/media/1.mp4"),
            origin_key("https://muse.example.com:8443/v1")
        );
        assert_ne!(
            origin_key("https://cdn.other.com/1.mp4"),
            origin_key("https://muse.example.com/v1")
        );
    }
}
