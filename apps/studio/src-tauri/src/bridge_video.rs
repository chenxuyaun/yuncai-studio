//! 本地媒体桥（pc-bridge）的生视频通道：提交异步任务 → 轮询状态 → 下载成品 mp4。
//!
//! 与 `video_tools.rs` 的分工：
//! - `video_tools.rs`：本机 ffmpeg 合成（图片序列 + 转场 + 字幕 + 配乐），不联网、0 元；
//! - 这里：把提示词交给**用户自己的**媒体桥 worker（Muse），成品回传后落 `<dataDir>/videos/`。
//!
//! 桥的契约（pc-bridge v3，2026-11-12 实测）：
//! - `POST /v1/videos` `{prompt, clips}` → `{id, object, status:"queued"}`（立刻返回，异步）
//! - `GET  /v1/videos/<id>` → `{id, status: queued|in_progress|completed|failed, error}`
//! - `GET  /v1/videos/<id>/content` → 成品 mp4 字节
//!
//! **如实边界**：这一版桥只收 `prompt`（+ `clips`），没有首帧图字段，所以这里只做文生视频，
//! 不做图生视频；桥不在线时任务会一直排队（界面要如实说明，不能假装在生成）。

use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use yz_kernel::BridgeConfig;

/// 桥的 `clips` 上限（1–6；桥按 `ceil(seconds / 10)` 折算）。
pub const MAX_CLIPS: u32 = 6;
/// 提交超时：桥是「建任务立刻返回」，正常几百毫秒。
const SUBMIT_TIMEOUT: Duration = Duration::from_secs(30);
/// 查状态超时。
const STATUS_TIMEOUT: Duration = Duration::from_secs(20);
/// 下载成品超时：成片可能几十 MB。
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(300);
/// 单次成品上限：写入磁盘前就卡住，避免"边下载边吃光内存"（P2-13）。
const MAX_VIDEO_BYTES: u64 = 512 * 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeVideoJob {
    pub id: String,
    pub status: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeVideoStatus {
    pub id: String,
    /// queued / in_progress / completed / failed
    pub status: String,
    pub error: Option<String>,
    /// 已下载到本地的成片路径（仅 completed 时给）
    pub path: Option<String>,
}

#[derive(Debug, Deserialize)]
struct VideoPayload {
    id: String,
    #[serde(default)]
    status: String,
    #[serde(default)]
    error: Option<String>,
}

/// 任务 id 只允许字母数字与 `-_.`：它会拼进 URL 和文件名，挡掉路径穿越。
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

fn endpoint(config: &BridgeConfig, path: &str) -> String {
    format!("{}{path}", config.url.trim_end_matches('/'))
}

fn require_token(config: &BridgeConfig) -> Result<(), String> {
    if config.token.trim().is_empty() {
        return Err("还没有配置媒体桥令牌：模型中心 →「出图通道」里填地址与令牌".to_owned());
    }
    yz_kernel::validate_credential_url(&config.url, false)?;
    Ok(())
}

/// 桥返回的错误文本：优先取 `error.message`，没有就退回状态码。
fn bridge_error(prefix: &str, error: ureq::Error) -> String {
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
            format!("{prefix}：连不上媒体桥（{transport}）—— 确认桥在跑、Tailscale 已连")
        }
    }
}

/// 提交一个文生视频任务（异步，立刻返回任务 id）。
pub fn submit(config: &BridgeConfig, prompt: &str, clips: u32) -> Result<BridgeVideoJob, String> {
    require_token(config)?;
    let prompt = prompt.trim();
    if prompt.is_empty() {
        return Err("先写下这条视频要拍什么".to_owned());
    }
    if !(1..=MAX_CLIPS).contains(&clips) {
        return Err(format!("时长段数要在 1–{MAX_CLIPS} 之间"));
    }
    let body = serde_json::json!({
        "model": "media-bridge-video",
        "prompt": prompt,
        "clips": clips,
    });
    let response = ureq::post(&endpoint(config, "/v1/videos"))
        .timeout(SUBMIT_TIMEOUT)
        .set("X-Bridge-Token", &config.token)
        .send_json(body)
        .map_err(|error| bridge_error("提交失败", error))?;
    let value: serde_json::Value = response
        .into_json()
        .map_err(|error| format!("响应解析失败：{error}"))?;
    let payload: VideoPayload =
        serde_json::from_value(value).map_err(|error| format!("响应形状不认识：{error}"))?;
    let id = safe_id(&payload.id)?.to_owned();
    Ok(BridgeVideoJob {
        id,
        status: if payload.status.is_empty() {
            "queued".to_owned()
        } else {
            payload.status
        },
    })
}

/// 查任务状态；`completed` 时把成品下载到 `<videos>/bridge-<id>.mp4`。
pub fn poll(
    config: &BridgeConfig,
    videos_dir: &Path,
    id: &str,
) -> Result<BridgeVideoStatus, String> {
    require_token(config)?;
    let id = safe_id(id)?;
    let response = ureq::get(&endpoint(config, &format!("/v1/videos/{id}")))
        .timeout(STATUS_TIMEOUT)
        .set("X-Bridge-Token", &config.token)
        .call()
        .map_err(|error| bridge_error("查询状态失败", error))?;
    let value: serde_json::Value = response
        .into_json()
        .map_err(|error| format!("响应解析失败：{error}"))?;
    let payload: VideoPayload =
        serde_json::from_value(value).map_err(|error| format!("响应形状不认识：{error}"))?;
    if payload.status != "completed" {
        return Ok(BridgeVideoStatus {
            id: id.to_owned(),
            status: payload.status,
            error: payload.error,
            path: None,
        });
    }
    let path = download(config, videos_dir, id)?;
    Ok(BridgeVideoStatus {
        id: id.to_owned(),
        status: payload.status,
        error: None,
        path: Some(path.to_string_lossy().to_string()),
    })
}

/// 下载成品；已下载过就直接复用（轮询会重复调用）。
fn download(config: &BridgeConfig, videos_dir: &Path, id: &str) -> Result<PathBuf, String> {
    std::fs::create_dir_all(videos_dir).map_err(|error| format!("创建视频目录失败：{error}"))?;
    let target = videos_dir.join(format!("bridge-{id}.mp4"));
    if target.is_file() {
        return Ok(target);
    }
    let response = ureq::get(&endpoint(config, &format!("/v1/videos/{id}/content")))
        .timeout(DOWNLOAD_TIMEOUT)
        .set("X-Bridge-Token", &config.token)
        .call()
        .map_err(|error| bridge_error("下载成品失败", error))?;
    // **流式落盘 + 硬上限**：以前整段读进 `Vec`，一个 2GB 成品就是 2GB 内存（还可能再翻倍），
    // 拿到的却只是一个本地文件。现在边读边写 `.part`，超过上限立刻中止并清理。
    let temp = videos_dir.join(format!("bridge-{id}.part"));
    let mut file =
        std::fs::File::create(&temp).map_err(|error| format!("建临时文件失败：{error}"))?;
    let mut reader = response.into_reader().take(MAX_VIDEO_BYTES + 1);
    let written = std::io::copy(&mut reader, &mut file).map_err(|error| {
        let _ = std::fs::remove_file(&temp);
        format!("读成品失败：{error}")
    })?;
    drop(file);
    if written > MAX_VIDEO_BYTES {
        let _ = std::fs::remove_file(&temp);
        return Err(format!(
            "成品超过 {}MB，已中止下载（请缩短时长或降低分辨率）",
            MAX_VIDEO_BYTES / 1024 / 1024
        ));
    }
    if written < 1024 {
        let _ = std::fs::remove_file(&temp);
        return Err(format!("成品只有 {written} 字节，可能不是视频"));
    }
    // 先写 .part 再改名：中途失败不会留下半截 mp4 被「最近合成」当成成片列出来。
    std::fs::rename(&temp, &target).map_err(|error| format!("落盘失败：{error}"))?;
    Ok(target)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::net::TcpListener;
    use yz_kernel::TokenOrigin;

    fn config(url: &str) -> BridgeConfig {
        BridgeConfig {
            url: url.to_owned(),
            token: "tok".to_owned(),
            origin: TokenOrigin::None,
        }
    }

    /// 读满一个请求（头部 + `Content-Length` 指定的 body）再回应。
    ///
    /// 只读一次就回应会让客户端「body 还没写完就收到响应 + 连接关闭」，触发 RST
    /// （Windows 上表现为 `os error 10054`：远程主机强迫关闭了一个现有的连接）。
    fn read_request(stream: &mut std::net::TcpStream) -> Vec<u8> {
        let mut data: Vec<u8> = Vec::new();
        let mut buffer = [0u8; 4096];
        loop {
            if let Some(pos) = data.windows(4).position(|window| window == b"\r\n\r\n") {
                let head = String::from_utf8_lossy(&data[..pos]).to_ascii_lowercase();
                let length = head
                    .lines()
                    .find_map(|line| {
                        line.strip_prefix("content-length:")?
                            .trim()
                            .parse::<usize>()
                            .ok()
                    })
                    .unwrap_or(0);
                let body_start = pos + 4;
                while data.len() < body_start + length {
                    match stream.read(&mut buffer) {
                        Ok(0) | Err(_) => break,
                        Ok(count) => data.extend_from_slice(&buffer[..count]),
                    }
                }
                return data;
            }
            match stream.read(&mut buffer) {
                Ok(0) | Err(_) => return data,
                Ok(count) => data.extend_from_slice(&buffer[..count]),
            }
        }
    }

    /// 起一个「按顺序吐固定响应」的假桥，返回地址（线程在后台跑）。
    fn fake_bridge(bodies: Vec<Vec<u8>>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for body in bodies {
                let Ok((mut stream, _)) = listener.accept() else {
                    return;
                };
                let _ = read_request(&mut stream);
                let head = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(&body);
                let _ = stream.flush();
                // 回应完**读干净再关**：Windows 上带着未读数据关 socket 会发 RST，
                // 客户端会偶发报「远程主机强迫关闭了一个现有的连接（os error 10054）」。
                // 读超时是防挂死：客户端要是不关，这个线程也能自己往下走。
                let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                let mut sink = [0u8; 1024];
                while let Ok(count) = stream.read(&mut sink) {
                    if count == 0 {
                        break;
                    }
                }
            }
        });
        format!("http://{addr}")
    }

    #[test]
    fn submit_poll_and_download_round_trip() {
        let url = fake_bridge(vec![
            br#"{"id":"job-1","object":"video","status":"queued"}"#.to_vec(),
            br#"{"id":"job-1","object":"video","status":"in_progress","error":null}"#.to_vec(),
            br#"{"id":"job-1","object":"video","status":"completed","error":null}"#.to_vec(),
            vec![7u8; 4096],
        ]);
        let config = config(&url);
        let dir = std::env::temp_dir().join(format!("yc-bridge-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();

        let job = submit(&config, "一只猫在草地上走", 2).unwrap();
        assert_eq!(job.id, "job-1");
        assert_eq!(job.status, "queued");

        let running = poll(&config, &dir, &job.id).unwrap();
        assert_eq!(running.status, "in_progress");
        assert!(running.path.is_none(), "没完成时不该给路径");

        let done = poll(&config, &dir, &job.id).unwrap();
        assert_eq!(done.status, "completed");
        let path = PathBuf::from(done.path.expect("完成时要有路径"));
        assert!(path.is_file());
        assert_eq!(std::fs::metadata(&path).unwrap().len(), 4096);

        // 已经下载过：再下载直接复用本地文件，不再打桥（假桥已经没有下一条响应了）
        assert_eq!(download(&config, &dir, "job-1").unwrap(), path);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_bad_input_and_unsafe_ids() {
        let config = config("http://127.0.0.1:1");
        assert!(submit(&config, "   ", 1).is_err(), "空提示词要拒");
        assert!(submit(&config, "ok", 0).is_err(), "段数下界");
        assert!(submit(&config, "ok", MAX_CLIPS + 1).is_err(), "段数上界");

        assert!(safe_id("../etc/passwd").is_err());
        assert!(safe_id("a/b").is_err());
        assert!(safe_id("a\\b").is_err());
        assert!(safe_id("   ").is_err());
        assert_eq!(
            safe_id("job-20261112-164942-efdac8").unwrap(),
            "job-20261112-164942-efdac8"
        );

        let no_token = BridgeConfig {
            url: "http://127.0.0.1:1".to_owned(),
            token: String::new(),
            origin: TokenOrigin::None,
        };
        assert!(submit(&no_token, "ok", 1).unwrap_err().contains("令牌"));
        assert!(poll(&no_token, Path::new("."), "job-1").is_err());
    }

    #[test]
    fn failed_job_reports_bridge_error() {
        let url = fake_bridge(vec![
            br#"{"id":"job-9","object":"video","status":"queued"}"#.to_vec(),
            br#"{"id":"job-9","object":"video","status":"failed","error":"worker rejected"}"#
                .to_vec(),
        ]);
        let config = config(&url);
        let dir = std::env::temp_dir().join(format!("yc-bridge-{}", uuid::Uuid::new_v4().simple()));
        let job = submit(&config, "x", 1).unwrap();
        let failed = poll(&config, &dir, &job.id).unwrap();
        assert_eq!(failed.status, "failed");
        assert_eq!(failed.error.as_deref(), Some("worker rejected"));
        assert!(failed.path.is_none());
    }

    #[test]
    fn rejects_non_loopback_plaintext_http_bridge_url() {
        let cfg = config("http://remote-bridge.example.com:9900");
        assert!(submit(&cfg, "sunset over sea", 1).is_err());
        assert!(poll(&cfg, Path::new("."), "job-1").is_err());
    }
}
