//! SCNet Hygon video adapters for the existing video-workspace I2V actions.
//!
//! The remote bridge owns the Slurm job record. This adapter only maps its
//! durable status and verified MP4 into the existing local video-library flow.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Serialize;
use yz_kernel::BridgeConfig;

const SUBMIT_TIMEOUT: Duration = Duration::from_secs(30);
const STATUS_TIMEOUT: Duration = Duration::from_secs(30);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(600);
const MAX_IMAGE_BYTES: u64 = 8 * 1024 * 1024;
const MAX_VIDEO_BYTES: u64 = 512 * 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScnetVideoJob {
    pub id: String,
    pub status: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScnetVideoStatus {
    pub id: String,
    /// queued / running / succeeded / failed
    pub status: String,
    pub error: Option<String>,
    /// Local, verified video path (only when succeeded).
    pub path: Option<String>,
}

fn endpoint(config: &BridgeConfig, path: &str) -> String {
    format!("{}{path}", config.url.trim_end_matches('/'))
}

fn require_config(config: &BridgeConfig) -> Result<(), String> {
    if config.token.trim().is_empty() {
        return Err("还没有配置媒体桥令牌：设置 → 媒体桥里填地址与令牌".to_owned());
    }
    yz_kernel::validate_credential_url(&config.url, false)
}

fn api_error(prefix: &str, error: ureq::Error) -> String {
    match error {
        ureq::Error::Status(code, response) => {
            let text = response.into_string().unwrap_or_default();
            let message = serde_json::from_str::<serde_json::Value>(&text)
                .ok()
                .and_then(|value| value.pointer("/error/message")?.as_str().map(str::to_owned))
                .unwrap_or_else(|| text.trim().to_owned());
            if message.is_empty() {
                format!("{prefix}（HTTP {code}）")
            } else {
                format!("{prefix}（HTTP {code}）：{message}")
            }
        }
        ureq::Error::Transport(transport) => {
            format!("{prefix}：连不上 SCNet 媒体桥（{transport}）—— 确认 SSH 本地隧道已启动")
        }
    }
}

fn safe_id(id: &str) -> Result<&str, String> {
    let id = id.trim();
    if id.len() != 32
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
    {
        return Err("SCNet 返回的任务 ID 格式无效".to_owned());
    }
    Ok(id)
}

fn image_data_url(path: &Path) -> Result<String, String> {
    let metadata = std::fs::metadata(path).map_err(|error| format!("读取首帧图失败：{error}"))?;
    if metadata.len() == 0 {
        return Err("首帧图是空文件".to_owned());
    }
    if metadata.len() > MAX_IMAGE_BYTES {
        return Err("首帧图超过 8 MiB（SCNet SVD-XT 接口限制）".to_owned());
    }
    let bytes = std::fs::read(path).map_err(|error| format!("读取首帧图失败：{error}"))?;
    let (mime, valid) = match path
        .extension()
        .and_then(|ext| ext.to_str())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("png") => ("image/png", bytes.starts_with(b"\x89PNG\r\n\x1a\n")),
        Some("jpg" | "jpeg") => ("image/jpeg", bytes.starts_with(b"\xff\xd8\xff")),
        Some("webp") => (
            "image/webp",
            bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP",
        ),
        _ => return Err("SCNet 图生视频只接受 PNG、JPEG 或 WebP 首帧图".to_owned()),
    };
    if !valid {
        return Err("首帧图内容与文件扩展名不匹配".to_owned());
    }
    use base64::Engine as _;
    Ok(format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    ))
}

/// Submit one first-frame-conditioned video job to the fixed bridge route.
/// The bridge acknowledges accepted jobs with HTTP 504 plus `job_id`.
fn submit_to_route(
    config: &BridgeConfig,
    first_image: &Path,
    route: &str,
    prompt: &str,
    extra: serde_json::Value,
) -> Result<ScnetVideoJob, String> {
    require_config(config)?;
    let image = image_data_url(first_image)?;
    let prompt = prompt.trim();
    let mut payload = serde_json::json!({ "image": image, "prompt": prompt });
    if let (Some(target), Some(source)) = (payload.as_object_mut(), extra.as_object()) {
        target.extend(source.clone());
    }
    let response = match ureq::post(&endpoint(config, route))
        .timeout(SUBMIT_TIMEOUT)
        .set("X-Bridge-Token", &config.token)
        .send_json(payload)
    {
        Ok(response) => response,
        Err(ureq::Error::Status(504, response)) => response,
        Err(error) => return Err(api_error("提交 SCNet 图生视频任务失败", error)),
    };
    let value: serde_json::Value = response
        .into_json()
        .map_err(|error| format!("解析 SCNet 视频任务回执失败：{error}"))?;
    let id = value
        .get("job_id")
        .and_then(serde_json::Value::as_str)
        .ok_or_else(|| "SCNet 未返回任务 ID".to_owned())?;
    Ok(ScnetVideoJob {
        id: safe_id(id)?.to_owned(),
        status: "queued".to_owned(),
    })
}

/// Submit an SVD-XT preview job. SVD-XT ignores text prompts by design.
pub fn submit(
    config: &BridgeConfig,
    first_image: &Path,
    prompt: &str,
) -> Result<ScnetVideoJob, String> {
    submit_to_route(
        config,
        first_image,
        "/v1/videos/generations",
        prompt,
        serde_json::json!({}),
    )
}

/// Submit a prompt-driven Wan2.2 TI2V-5B job.
pub fn submit_wan22(
    config: &BridgeConfig,
    first_image: &Path,
    prompt: &str,
    negative_prompt: &str,
    seed: u32,
) -> Result<ScnetVideoJob, String> {
    if prompt.trim().is_empty() || prompt.chars().count() > 4000 {
        return Err("Wan2.2 动作提示词不能为空且不能超过 4000 字符".to_owned());
    }
    if negative_prompt.chars().count() > 4000 {
        return Err("Wan2.2 负面提示词不能超过 4000 字符".to_owned());
    }
    submit_to_route(
        config,
        first_image,
        "/v1/videos/wan22/generations",
        prompt,
        serde_json::json!({ "negative_prompt": negative_prompt, "seed": seed }),
    )
}

/// Submit an experimental Cosmos3 Nano job. Its single-action Hygon sample has
/// visible motion, but line-art/detail fidelity has not passed user review.
pub fn submit_cosmos3(
    config: &BridgeConfig,
    first_image: &Path,
    prompt: &str,
    negative_prompt: &str,
    seed: u32,
) -> Result<ScnetVideoJob, String> {
    if prompt.trim().is_empty() || prompt.chars().count() > 4000 {
        return Err("Cosmos3 动作提示词不能为空且不能超过 4000 字符".to_owned());
    }
    if negative_prompt.chars().count() > 4000 {
        return Err("Cosmos3 负面提示词不能超过 4000 字符".to_owned());
    }
    submit_to_route(
        config,
        first_image,
        "/v1/videos/cosmos3/generations",
        prompt,
        serde_json::json!({ "negative_prompt": negative_prompt, "seed": seed }),
    )
}

fn download(config: &BridgeConfig, videos_dir: &Path, id: &str) -> Result<PathBuf, String> {
    std::fs::create_dir_all(videos_dir).map_err(|error| format!("创建视频目录失败：{error}"))?;
    let target = videos_dir.join(format!("scnet-{id}.mp4"));
    if target.is_file() {
        return Ok(target);
    }
    let response = ureq::get(&endpoint(
        config,
        &format!("/api/jobs/{id}/files/video.mp4"),
    ))
    .timeout(DOWNLOAD_TIMEOUT)
    .set("X-Bridge-Token", &config.token)
    .call()
    .map_err(|error| api_error("下载 SCNet 视频失败", error))?;
    let temp = videos_dir.join(format!("scnet-{id}.part"));
    let mut file =
        std::fs::File::create(&temp).map_err(|error| format!("创建视频临时文件失败：{error}"))?;
    let mut reader = response.into_reader().take(MAX_VIDEO_BYTES + 1);
    let written = std::io::copy(&mut reader, &mut file).map_err(|error| {
        let _ = std::fs::remove_file(&temp);
        format!("读取 SCNet 视频失败：{error}")
    })?;
    drop(file);
    if written > MAX_VIDEO_BYTES || written < 1024 {
        let _ = std::fs::remove_file(&temp);
        return Err(format!("SCNet 视频大小无效（{written} 字节），已拒绝导入"));
    }
    let mut header = [0u8; 12];
    let header_ok = std::fs::File::open(&temp)
        .and_then(|mut file| file.read_exact(&mut header))
        .is_ok()
        && &header[4..8] == b"ftyp";
    if !header_ok {
        let _ = std::fs::remove_file(&temp);
        return Err("SCNet 下载内容不是有效的 MP4 容器，已拒绝导入".to_owned());
    }
    std::fs::rename(&temp, &target).map_err(|error| {
        let _ = std::fs::remove_file(&temp);
        format!("保存 SCNet 视频失败：{error}")
    })?;
    Ok(target)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScnetPollOutcome {
    Queued,
    Running,
    Succeeded { path: String },
    DownloadFailed { error: String },
    Failed(String),
    Cancelled,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScnetCancelOutcome {
    Cancelled,
    Unsupported(String),
}

/// 区分远端 Slurm 失败、已取消与成片下载失败的详细轮询（供对话视频恢复与断点重下载）。
pub fn poll_detailed(
    config: &BridgeConfig,
    videos_dir: &Path,
    id: &str,
) -> Result<ScnetPollOutcome, String> {
    require_config(config)?;
    let id = safe_id(id)?;
    let response = ureq::get(&endpoint(config, &format!("/api/jobs/{id}")))
        .timeout(STATUS_TIMEOUT)
        .set("X-Bridge-Token", &config.token)
        .call()
        .map_err(|error| api_error("查询 SCNet 视频任务失败", error))?;
    let value: serde_json::Value = response
        .into_json()
        .map_err(|error| format!("解析 SCNet 视频状态失败：{error}"))?;
    let remote_status = value
        .get("status")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    match remote_status {
        "queued" | "pending" => Ok(ScnetPollOutcome::Queued),
        "running" => Ok(ScnetPollOutcome::Running),
        "done" => match download(config, videos_dir, id) {
            Ok(path) => Ok(ScnetPollOutcome::Succeeded {
                path: path.to_string_lossy().into_owned(),
            }),
            Err(error) => Ok(ScnetPollOutcome::DownloadFailed { error }),
        },
        "cancelled" => Ok(ScnetPollOutcome::Cancelled),
        "error" => Ok(ScnetPollOutcome::Failed(
            value
                .get("error")
                .and_then(serde_json::Value::as_str)
                .map(str::to_owned)
                .unwrap_or_else(|| "SCNet Slurm 作业执行失败".to_owned()),
        )),
        _ => Err("SCNet 返回了未知视频任务状态".to_owned()),
    }
}

/// 取消 SCNet Slurm 视频作业（调用桥接已实现的 `DELETE /api/jobs/{id}`）。
pub fn cancel(config: &BridgeConfig, id: &str) -> Result<ScnetCancelOutcome, String> {
    require_config(config)?;
    let id = safe_id(id)?;
    match ureq::delete(&endpoint(config, &format!("/api/jobs/{id}")))
        .timeout(STATUS_TIMEOUT)
        .set("X-Bridge-Token", &config.token)
        .call()
    {
        Ok(_) => Ok(ScnetCancelOutcome::Cancelled),
        Err(ureq::Error::Status(code, _)) if matches!(code, 404 | 405 | 501) => {
            Ok(ScnetCancelOutcome::Unsupported(
                "当前 SCNet 桥接版本不支持取消运行中的 Slurm 作业".to_owned(),
            ))
        }
        Err(error) => Err(api_error("取消 SCNet 视频任务失败", error)),
    }
}

/// Poll the bridge's durable job state and download only after it reports `done`.
pub fn poll(
    config: &BridgeConfig,
    videos_dir: &Path,
    id: &str,
) -> Result<ScnetVideoStatus, String> {
    require_config(config)?;
    let id = safe_id(id)?;
    let response = ureq::get(&endpoint(config, &format!("/api/jobs/{id}")))
        .timeout(STATUS_TIMEOUT)
        .set("X-Bridge-Token", &config.token)
        .call()
        .map_err(|error| api_error("查询 SCNet 视频任务失败", error))?;
    let value: serde_json::Value = response
        .into_json()
        .map_err(|error| format!("解析 SCNet 视频状态失败：{error}"))?;
    let remote_status = value
        .get("status")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    match remote_status {
        "queued" | "pending" => Ok(ScnetVideoStatus {
            id: id.to_owned(),
            status: "queued".to_owned(),
            error: None,
            path: None,
        }),
        "running" => Ok(ScnetVideoStatus {
            id: id.to_owned(),
            status: "running".to_owned(),
            error: None,
            path: None,
        }),
        "done" => {
            let path = download(config, videos_dir, id)?;
            Ok(ScnetVideoStatus {
                id: id.to_owned(),
                status: "succeeded".to_owned(),
                error: None,
                path: Some(path.to_string_lossy().into_owned()),
            })
        }
        "error" | "cancelled" => Ok(ScnetVideoStatus {
            id: id.to_owned(),
            status: "failed".to_owned(),
            error: value
                .get("error")
                .and_then(serde_json::Value::as_str)
                .map(str::to_owned)
                .or_else(|| Some("SCNet Slurm 作业失败或已取消".to_owned())),
            path: None,
        }),
        _ => Err("SCNet 返回了未知视频任务状态".to_owned()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::net::{TcpListener, TcpStream};
    use yz_kernel::TokenOrigin;

    const TEST_ID: &str = "0123456789abcdef0123456789abcdef";

    fn read_request(stream: &mut TcpStream) -> Vec<u8> {
        let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
        let mut data = Vec::new();
        let mut chunk = [0u8; 4096];
        loop {
            if let Some(end) = data.windows(4).position(|window| window == b"\r\n\r\n") {
                let headers = String::from_utf8_lossy(&data[..end]).to_ascii_lowercase();
                let body_len = headers
                    .lines()
                    .find_map(|line| {
                        line.strip_prefix("content-length:")?
                            .trim()
                            .parse::<usize>()
                            .ok()
                    })
                    .unwrap_or(0);
                if data.len() >= end + 4 + body_len {
                    return data;
                }
            }
            match stream.read(&mut chunk) {
                Ok(0) | Err(_) => return data,
                Ok(count) => data.extend_from_slice(&chunk[..count]),
            }
        }
    }

    fn respond(stream: &mut TcpStream, status: &str, content_type: &str, body: &[u8]) {
        let headers = format!(
            "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        );
        stream.write_all(headers.as_bytes()).unwrap();
        stream.write_all(body).unwrap();
        stream.flush().unwrap();
    }

    #[test]
    fn scnet_job_ids_are_exactly_32_lowercase_hex_chars() {
        assert_eq!(
            safe_id("0123456789abcdef0123456789abcdef").unwrap(),
            "0123456789abcdef0123456789abcdef"
        );
        assert!(safe_id("../etc/passwd").is_err());
        assert!(safe_id("ABCDEF0123456789ABCDEF0123456789").is_err());
        assert!(safe_id("short").is_err());
    }

    #[test]
    fn input_images_are_size_limited_and_signature_checked() {
        let root = std::env::temp_dir().join(format!("scnet-video-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let png = root.join("frame.png");
        std::fs::write(&png, b"\x89PNG\r\n\x1a\nsmall").unwrap();
        assert!(
            image_data_url(&png)
                .unwrap()
                .starts_with("data:image/png;base64,")
        );
        let bad = root.join("bad.png");
        std::fs::write(&bad, b"not a png").unwrap();
        assert!(image_data_url(&bad).is_err());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn asynchronous_bridge_contract_submits_polls_and_saves_verified_mp4() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let bridge = std::thread::spawn(move || {
            let expected = [
                ("POST /v1/videos/generations", "504 Gateway Timeout"),
                ("GET /api/jobs/", "200 OK"),
                ("GET /api/jobs/", "200 OK"),
            ];
            for (index, (prefix, status)) in expected.into_iter().enumerate() {
                let (mut stream, _) = listener.accept().unwrap();
                let request = read_request(&mut stream);
                let request_text = String::from_utf8_lossy(&request);
                assert!(
                    request_text.starts_with(prefix),
                    "unexpected request: {request_text}"
                );
                if index == 0 {
                    assert!(request_text.contains("X-Bridge-Token: test-secret"));
                    assert!(request_text.contains("image/png"));
                    respond(
                        &mut stream,
                        status,
                        "application/json",
                        format!(r#"{{"job_id":"{TEST_ID}","error":{{"message":"queued"}}}}"#)
                            .as_bytes(),
                    );
                } else if index == 1 {
                    assert!(request_text.starts_with(&format!("GET /api/jobs/{TEST_ID} ")));
                    respond(
                        &mut stream,
                        status,
                        "application/json",
                        br#"{"status":"done","results":["video.mp4"]}"#,
                    );
                } else {
                    assert!(
                        request_text
                            .starts_with(&format!("GET /api/jobs/{TEST_ID}/files/video.mp4 "))
                    );
                    let mut mp4 = b"\0\0\0\x18ftypisom".to_vec();
                    mp4.resize(2048, 0);
                    respond(&mut stream, status, "video/mp4", &mp4);
                }
            }
        });

        let root =
            std::env::temp_dir().join(format!("scnet-video-api-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let image = root.join("frame.png");
        std::fs::write(&image, b"\x89PNG\r\n\x1a\nfixture").unwrap();
        let config = BridgeConfig {
            url: format!("http://{addr}"),
            token: "test-secret".to_owned(),
            origin: TokenOrigin::None,
        };

        let submitted = submit(&config, &image, "gentle motion").unwrap();
        assert_eq!(submitted.id, TEST_ID);
        assert_eq!(submitted.status, "queued");
        let status = poll(&config, &root.join("videos"), TEST_ID).unwrap();
        assert_eq!(status.status, "succeeded");
        let saved = PathBuf::from(status.path.unwrap());
        assert!(saved.ends_with(format!("scnet-{TEST_ID}.mp4")));
        assert_eq!(std::fs::metadata(&saved).unwrap().len(), 2048);
        bridge.join().unwrap();
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn wan22_submit_uses_dedicated_route_and_sends_motion_prompt() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let bridge = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let request = read_request(&mut stream);
            let header_end = request
                .windows(4)
                .position(|window| window == b"\r\n\r\n")
                .unwrap();
            let header = String::from_utf8_lossy(&request[..header_end]);
            assert!(header.starts_with("POST /v1/videos/wan22/generations "));
            assert!(
                header
                    .to_ascii_lowercase()
                    .contains("x-bridge-token: test-secret")
            );
            let body: serde_json::Value =
                serde_json::from_slice(&request[header_end + 4..]).unwrap();
            assert_eq!(body["prompt"], "steam curls upward; locked camera");
            assert_eq!(body["negative_prompt"], "zooming image");
            assert_eq!(body["seed"], 42);
            assert!(
                body["image"]
                    .as_str()
                    .unwrap()
                    .starts_with("data:image/png;base64,")
            );
            respond(
                &mut stream,
                "504 Gateway Timeout",
                "application/json",
                format!(r#"{{"job_id":"{TEST_ID}","error":{{"message":"queued"}}}}"#).as_bytes(),
            );
        });

        let root =
            std::env::temp_dir().join(format!("scnet-wan22-api-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let image = root.join("frame.png");
        std::fs::write(&image, b"\x89PNG\r\n\x1a\nfixture").unwrap();
        let config = BridgeConfig {
            url: format!("http://{addr}"),
            token: "test-secret".to_owned(),
            origin: TokenOrigin::None,
        };
        let submitted = submit_wan22(
            &config,
            &image,
            "steam curls upward; locked camera",
            "zooming image",
            42,
        )
        .unwrap();
        assert_eq!(submitted.id, TEST_ID);
        bridge.join().unwrap();
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn cosmos3_submit_uses_experimental_route_and_sends_motion_prompt() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let bridge = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let request = read_request(&mut stream);
            let header_end = request
                .windows(4)
                .position(|window| window == b"\r\n\r\n")
                .unwrap();
            let header = String::from_utf8_lossy(&request[..header_end]);
            assert!(header.starts_with("POST /v1/videos/cosmos3/generations "));
            assert!(
                header
                    .to_ascii_lowercase()
                    .contains("x-bridge-token: test-secret")
            );
            let body: serde_json::Value =
                serde_json::from_slice(&request[header_end + 4..]).unwrap();
            assert_eq!(body["prompt"], "steam curls upward; locked camera");
            assert_eq!(body["negative_prompt"], "whole-image zoom");
            assert_eq!(body["seed"], 314);
            assert!(
                body["image"]
                    .as_str()
                    .unwrap()
                    .starts_with("data:image/png;base64,")
            );
            respond(
                &mut stream,
                "504 Gateway Timeout",
                "application/json",
                format!(r#"{{"job_id":"{TEST_ID}","error":{{"message":"queued"}}}}"#).as_bytes(),
            );
        });

        let root =
            std::env::temp_dir().join(format!("scnet-cosmos3-api-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let image = root.join("frame.png");
        std::fs::write(&image, b"\x89PNG\r\n\x1a\nfixture").unwrap();
        let config = BridgeConfig {
            url: format!("http://{addr}"),
            token: "test-secret".to_owned(),
            origin: TokenOrigin::None,
        };
        let submitted = submit_cosmos3(
            &config,
            &image,
            "steam curls upward; locked camera",
            "whole-image zoom",
            314,
        )
        .unwrap();
        assert_eq!(submitted.id, TEST_ID);
        bridge.join().unwrap();
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn poll_detailed_handles_download_failure_and_cancel_calls_delete() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let bridge = std::thread::spawn(move || {
            // 1. poll_detailed -> status done
            let (mut s1, _) = listener.accept().unwrap();
            let req1 = String::from_utf8_lossy(&read_request(&mut s1)).into_owned();
            assert!(req1.starts_with(&format!("GET /api/jobs/{TEST_ID} ")));
            respond(
                &mut s1,
                "200 OK",
                "application/json",
                br#"{"status":"done"}"#,
            );

            // 2. download -> 502 error (must report DownloadFailed, not job failure)
            let (mut s2, _) = listener.accept().unwrap();
            let req2 = String::from_utf8_lossy(&read_request(&mut s2)).into_owned();
            assert!(req2.starts_with(&format!("GET /api/jobs/{TEST_ID}/files/video.mp4 ")));
            respond(
                &mut s2,
                "502 Bad Gateway",
                "application/json",
                br#"{"error":{"message":"file transfer interrupted"}}"#,
            );

            // 3. cancel -> DELETE /api/jobs/{id}
            let (mut s3, _) = listener.accept().unwrap();
            let req3 = String::from_utf8_lossy(&read_request(&mut s3)).into_owned();
            assert!(req3.starts_with(&format!("DELETE /api/jobs/{TEST_ID} ")));
            respond(
                &mut s3,
                "200 OK",
                "application/json",
                br#"{"status":"cancelled"}"#,
            );
        });

        let root =
            std::env::temp_dir().join(format!("scnet-detailed-cancel-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let config = BridgeConfig {
            url: format!("http://{addr}"),
            token: "test-secret".to_owned(),
            origin: TokenOrigin::None,
        };

        let outcome = poll_detailed(&config, &root.join("videos"), TEST_ID).unwrap();
        assert!(
            matches!(outcome, ScnetPollOutcome::DownloadFailed { .. }),
            "expected DownloadFailed, got {outcome:?}"
        );
        let cancel_res = cancel(&config, TEST_ID).unwrap();
        assert_eq!(cancel_res, ScnetCancelOutcome::Cancelled);

        bridge.join().unwrap();
        let _ = std::fs::remove_dir_all(root);
    }
}
