//! 多模型 Provider 能力矩阵 + 火山方舟 Seedance / 硅基流动 Wan2.2-14B 真实协议适配器。
//!
//! 密钥零落盘约束：本模块只接受调用方从 Windows 凭据管理器读取后传入的内存 `api_key`，
//! 绝不写入日志、事件、SQLite 或错误信息。

use std::io::Read as _;
use std::path::Path;
use std::time::Duration;

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::models::VideoProviderCapabilities;

pub const PROTOCOL_VOLCENGINE_SEEDREAM: &str = "volcengine_seedream";
pub const PROTOCOL_VOLCENGINE_SEEDANCE: &str = "volcengine_seedance";
pub const PROTOCOL_SILICONFLOW_WAN: &str = "siliconflow_wan";
pub const PROTOCOL_MUSE_VIDEO: &str = "muse_video";
pub const PROTOCOL_SCNET_BRIDGE: &str = "scnet_bridge";
pub const PROTOCOL_COMFYUI_LOCAL: &str = "comfyui_local";

pub const DEFAULT_VOLCENGINE_ARK_BASE_URL: &str = "https://ark.cn-beijing.volces.com/api/v3";
pub const DEFAULT_VOLCENGINE_SEEDANCE_MODEL: &str = "doubao-seedance-1-0-pro-250528";
pub const DEFAULT_SILICONFLOW_BASE_URL: &str = "https://api.siliconflow.cn/v1";
pub const DEFAULT_SILICONFLOW_WAN_I2V_MODEL: &str = "Wan-AI/Wan2.2-I2V-A14B";
pub const DEFAULT_SILICONFLOW_WAN_T2V_MODEL: &str = "Wan-AI/Wan2.2-T2V-A14B";

/// 返回全部受支持模型协议的能力矩阵（严格对齐 `ASSET_SCHEMA.md` §6）。
pub fn all_provider_capabilities() -> Vec<VideoProviderCapabilities> {
    vec![
        VideoProviderCapabilities {
            protocol: PROTOCOL_VOLCENGINE_SEEDREAM.to_owned(),
            display_name: "火山方舟 Seedream 图像".to_owned(),
            medium: "image".to_owned(),
            supports_t2v: false,
            supports_first_frame: false,
            supports_last_frame: false,
            max_reference_images: 4,
            supports_native_audio: false,
            supported_durations_sec: vec![],
            supported_ratios: vec![
                "16:9".to_owned(),
                "9:16".to_owned(),
                "1:1".to_owned(),
                "3:2".to_owned(),
                "4:3".to_owned(),
            ],
            supports_cancel: false,
            download_url_ttl_hint_sec: Some(3600),
        },
        VideoProviderCapabilities {
            protocol: PROTOCOL_VOLCENGINE_SEEDANCE.to_owned(),
            display_name: "火山方舟 Seedance 视频".to_owned(),
            medium: "video".to_owned(),
            supports_t2v: true,
            supports_first_frame: true,
            supports_last_frame: true,
            max_reference_images: 4,
            supports_native_audio: true,
            supported_durations_sec: vec![5, 10],
            supported_ratios: vec![
                "16:9".to_owned(),
                "9:16".to_owned(),
                "1:1".to_owned(),
                "4:3".to_owned(),
                "3:4".to_owned(),
            ],
            supports_cancel: true,
            download_url_ttl_hint_sec: Some(24 * 3600),
        },
        VideoProviderCapabilities {
            protocol: PROTOCOL_SILICONFLOW_WAN.to_owned(),
            display_name: "硅基流动 Wan2.2-14B 视频".to_owned(),
            medium: "video".to_owned(),
            supports_t2v: true,
            supports_first_frame: true,
            supports_last_frame: false,
            max_reference_images: 1,
            supports_native_audio: false,
            supported_durations_sec: vec![5],
            supported_ratios: vec!["16:9".to_owned(), "9:16".to_owned(), "1:1".to_owned()],
            supports_cancel: false,
            download_url_ttl_hint_sec: Some(3600),
        },
        VideoProviderCapabilities {
            protocol: PROTOCOL_MUSE_VIDEO.to_owned(),
            display_name: "Muse / OpenAI 兼容视频".to_owned(),
            medium: "video".to_owned(),
            supports_t2v: false,
            supports_first_frame: true,
            supports_last_frame: false,
            max_reference_images: 1,
            supports_native_audio: false,
            supported_durations_sec: vec![5, 6, 8, 10],
            supported_ratios: vec!["16:9".to_owned(), "9:16".to_owned(), "1:1".to_owned()],
            supports_cancel: true,
            download_url_ttl_hint_sec: Some(3600),
        },
        VideoProviderCapabilities {
            protocol: PROTOCOL_SCNET_BRIDGE.to_owned(),
            display_name: "SCNet 本地/桥接视频".to_owned(),
            medium: "video".to_owned(),
            supports_t2v: true,
            supports_first_frame: true,
            supports_last_frame: false,
            max_reference_images: 1,
            supports_native_audio: false,
            supported_durations_sec: vec![2, 3, 5],
            supported_ratios: vec!["16:9".to_owned(), "9:16".to_owned()],
            supports_cancel: true,
            download_url_ttl_hint_sec: None,
        },
        VideoProviderCapabilities {
            protocol: PROTOCOL_COMFYUI_LOCAL.to_owned(),
            display_name: "ComfyUI 本地工作流".to_owned(),
            medium: "image".to_owned(),
            supports_t2v: false,
            supports_first_frame: true,
            supports_last_frame: false,
            max_reference_images: 4,
            supports_native_audio: false,
            supported_durations_sec: vec![],
            supported_ratios: vec!["16:9".to_owned(), "9:16".to_owned(), "1:1".to_owned()],
            supports_cancel: true,
            download_url_ttl_hint_sec: None,
        },
    ]
}

pub fn capability_for_protocol(protocol: &str) -> VideoProviderCapabilities {
    let lower = protocol.trim().to_ascii_lowercase();
    all_provider_capabilities()
        .into_iter()
        .find(|c| c.protocol == lower)
        .unwrap_or_else(|| VideoProviderCapabilities {
            protocol: lower,
            display_name: "自定义视频服务".to_owned(),
            medium: "video".to_owned(),
            supports_t2v: false,
            supports_first_frame: true,
            supports_last_frame: false,
            max_reference_images: 1,
            supports_native_audio: false,
            supported_durations_sec: vec![5],
            supported_ratios: vec!["16:9".to_owned(), "9:16".to_owned()],
            supports_cancel: false,
            download_url_ttl_hint_sec: Some(3600),
        })
}

/// 根据 base_url 与 model 自动推断商业视频协议（火山方舟 Seedance / 硅基流动 Wan2.2）。
pub fn detect_video_protocol(base_url: &str, model: &str) -> Option<&'static str> {
    let url = base_url.trim().to_ascii_lowercase();
    let m = model.trim().to_ascii_lowercase();
    if url.contains("volces.com") || m.contains("seedance") {
        return Some(PROTOCOL_VOLCENGINE_SEEDANCE);
    }
    if url.contains("siliconflow.cn")
        || url.contains("siliconflow.com")
        || m.starts_with("wan-ai/wan2.2")
    {
        return Some(PROTOCOL_SILICONFLOW_WAN);
    }
    None
}

// ── 统一异步视频任务提交 / 轮询 / 取消响应类型 ─────────────────────────────

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoReferenceInput {
    /// "first_frame" | "last_frame" | "reference_image"
    pub role: String,
    /// `data:image/...;base64,...` 或 HTTPS URL
    pub image_data_uri_or_url: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoGenerateRequest {
    pub model: String,
    pub prompt: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub negative_prompt: Option<String>,
    pub ratio: String,
    pub duration_sec: u32,
    #[serde(default)]
    pub generate_audio: bool,
    #[serde(default)]
    pub references: Vec<VideoReferenceInput>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoSubmitResult {
    pub upstream_job_id: String,
    pub raw_status: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VideoPollOutcome {
    Pending { progress: Option<u64> },
    Running { progress: Option<u64> },
    Succeeded { download_url: String },
    Failed { error: String },
    Cancelled,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VideoCancelOutcome {
    Cancelled,
    Requested { note: String },
    Unsupported { note: String },
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadedMediaFile {
    pub sha256: String,
    pub bytes: u64,
    pub magic_valid: bool,
}

/// 将本地图片文件编码为 `data:image/<ext>;base64,...` 供商业 I2V API 使用。
pub fn encode_image_file_as_data_uri(path: &Path) -> Result<String, String> {
    let bytes =
        std::fs::read(path).map_err(|e| format!("读取参考图失败（{}）：{e}", path.display()))?;
    let mime = if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        "image/png"
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        "image/jpeg"
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else {
        return Err(format!(
            "参考图不是受支持的 PNG/JPEG/WEBP 格式：{}",
            path.display()
        ));
    };
    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(format!("data:{mime};base64,{b64}"))
}

/// 校验字节流是否为真实 MP4/MOV/WebM 容器魔数，拒绝把 HTML/JSON 报错页当成视频落盘。
pub fn is_valid_video_magic(bytes: &[u8]) -> bool {
    if bytes.len() < 12 {
        return false;
    }
    // ISO Base Media (MP4 / MOV): box size + "ftyp"
    if &bytes[4..8] == b"ftyp" {
        return true;
    }
    // WebM / Matroska EBML header
    if bytes.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]) {
        return true;
    }
    false
}

/// 流式下载视频成片、校验 MP4 魔数并原子落盘，返回 SHA-256 哈希。
pub fn download_video_verified(
    url: &str,
    bearer_key: Option<&str>,
    dest_path: &Path,
) -> Result<DownloadedMediaFile, String> {
    let mut req = ureq::get(url).timeout(Duration::from_secs(180));
    if let Some(k) = bearer_key.filter(|s| !s.trim().is_empty()) {
        req = req.set("Authorization", &format!("Bearer {k}"));
    }
    let resp = req.call().map_err(|e| format!("下载视频成片失败：{e}"))?;

    let mut bytes = Vec::new();
    resp.into_reader()
        .take(512 * 1024 * 1024)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("读取视频响应流失败：{e}"))?;

    if !is_valid_video_magic(&bytes) {
        let preview = String::from_utf8_lossy(&bytes[..bytes.len().min(200)]);
        return Err(format!(
            "下载内容未通过 MP4/WebM 魔数校验（len={}，头部预览：{}）",
            bytes.len(),
            preview.replace('\n', " ")
        ));
    }

    if let Some(parent) = dest_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建视频落盘目录失败：{e}"))?;
    }
    let tmp = dest_path.with_extension("mp4.tmp");
    std::fs::write(&tmp, &bytes).map_err(|e| format!("写入视频临时文件失败：{e}"))?;
    std::fs::rename(&tmp, dest_path).map_err(|e| format!("原子落盘视频文件失败：{e}"))?;

    let mut hasher = Sha256::new();
    hasher.update(&bytes);
    let sha256: String = hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();

    Ok(DownloadedMediaFile {
        sha256,
        bytes: bytes.len() as u64,
        magic_valid: true,
    })
}

fn read_ureq_response_or_err(res: Result<ureq::Response, ureq::Error>) -> Result<Value, String> {
    match res {
        Ok(resp) => {
            let text = resp
                .into_string()
                .map_err(|e| format!("读取上游响应体失败：{e}"))?;
            serde_json::from_str::<Value>(&text).map_err(|e| {
                format!(
                    "解析上游 JSON 失败（{e}）：{}",
                    &text[..text.len().min(240)]
                )
            })
        }
        Err(ureq::Error::Status(code, resp)) => {
            let body = resp.into_string().unwrap_or_default();
            Err(format!(
                "上游返回 HTTP {code}：{}",
                &body[..body.len().min(320)]
            ))
        }
        Err(ureq::Error::Transport(err)) => Err(format!("连接上游网络失败：{err}")),
    }
}

// ── 1. 火山方舟 Ark Seedance 适配器 ────────────────────────────────────────

#[derive(Clone)]
pub struct VolcengineSeedanceConfig {
    pub base_url: String,
    pub api_key: String,
}

impl std::fmt::Debug for VolcengineSeedanceConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("VolcengineSeedanceConfig")
            .field("base_url", &self.base_url)
            .field("api_key", &"<redacted>")
            .finish()
    }
}

/// 构造火山方舟 Ark `POST /contents/generations/tasks` 请求体（支持纯文生/首帧/尾帧/多参考图）。
pub fn build_seedance_submit_body(req: &VideoGenerateRequest) -> Value {
    let mut content: Vec<Value> = Vec::new();
    let ratio = if req.ratio.trim().is_empty() {
        "16:9"
    } else {
        req.ratio.trim()
    };
    let duration = if req.duration_sec == 0 {
        5
    } else {
        req.duration_sec.clamp(4, 12)
    };
    let mut text_prompt = req.prompt.trim().to_owned();
    if !text_prompt.contains("--ratio") {
        text_prompt.push_str(&format!(" --ratio {ratio}"));
    }
    if !text_prompt.contains("--duration") && !text_prompt.contains("--dur") {
        text_prompt.push_str(&format!(" --duration {duration}"));
    }
    content.push(json!({
        "type": "text",
        "text": text_prompt,
    }));

    for r in &req.references {
        let mut img_entry = json!({
            "type": "image_url",
            "image_url": { "url": r.image_data_uri_or_url },
        });
        if !r.role.trim().is_empty() {
            img_entry["role"] = Value::String(r.role.clone());
        }
        content.push(img_entry);
    }

    let mut body = json!({
        "model": if req.model.trim().is_empty() { DEFAULT_VOLCENGINE_SEEDANCE_MODEL } else { req.model.trim() },
        "content": content,
    });
    if req.generate_audio {
        body["generate_audio"] = Value::Bool(true);
    }
    body
}

pub fn seedance_submit(
    cfg: &VolcengineSeedanceConfig,
    req: &VideoGenerateRequest,
) -> Result<VideoSubmitResult, String> {
    let url = format!(
        "{}/contents/generations/tasks",
        cfg.base_url.trim_end_matches('/')
    );
    let body = build_seedance_submit_body(req);
    let val = read_ureq_response_or_err(
        ureq::post(&url)
            .timeout(Duration::from_secs(60))
            .set("Authorization", &format!("Bearer {}", cfg.api_key))
            .set("Content-Type", "application/json")
            .send_json(body),
    )?;
    let id = val
        .get("id")
        .or_else(|| val.get("task_id"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("火山 Seedance 提交响应缺少任务 id：{val}"))?
        .to_owned();
    let status = val
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("queued")
        .to_owned();
    Ok(VideoSubmitResult {
        upstream_job_id: id,
        raw_status: status,
    })
}

pub fn seedance_poll(
    cfg: &VolcengineSeedanceConfig,
    task_id: &str,
) -> Result<VideoPollOutcome, String> {
    let url = format!(
        "{}/contents/generations/tasks/{}",
        cfg.base_url.trim_end_matches('/'),
        task_id.trim()
    );
    let val = read_ureq_response_or_err(
        ureq::get(&url)
            .timeout(Duration::from_secs(30))
            .set("Authorization", &format!("Bearer {}", cfg.api_key))
            .call(),
    )?;
    parse_seedance_poll_response(&val)
}

pub fn parse_seedance_poll_response(val: &Value) -> Result<VideoPollOutcome, String> {
    let status = val
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let progress = val.get("progress").and_then(|v| v.as_u64());
    match status.as_str() {
        "queued" | "pending" | "submitted" => Ok(VideoPollOutcome::Pending { progress }),
        "running" | "processing" | "in_progress" => Ok(VideoPollOutcome::Running { progress }),
        "succeeded" | "completed" => {
            let video_url = val
                .pointer("/content/video_url")
                .or_else(|| val.pointer("/output/video_url"))
                .or_else(|| val.get("video_url"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| format!("火山 Seedance 任务已成功但响应缺少 video_url：{val}"))?;
            Ok(VideoPollOutcome::Succeeded {
                download_url: video_url.to_owned(),
            })
        }
        "cancelled" | "canceled" => Ok(VideoPollOutcome::Cancelled),
        "failed" | "expired" => {
            let msg = val
                .pointer("/error/message")
                .or_else(|| val.get("message"))
                .and_then(|v| v.as_str())
                .unwrap_or("火山 Seedance 上游任务失败");
            Ok(VideoPollOutcome::Failed {
                error: msg.to_owned(),
            })
        }
        other => Err(format!(
            "无法识别的火山 Seedance 任务状态「{other}」：{val}"
        )),
    }
}

pub fn seedance_cancel(
    cfg: &VolcengineSeedanceConfig,
    task_id: &str,
) -> Result<VideoCancelOutcome, String> {
    let url = format!(
        "{}/contents/generations/tasks/{}",
        cfg.base_url.trim_end_matches('/'),
        task_id.trim()
    );
    match ureq::delete(&url)
        .timeout(Duration::from_secs(20))
        .set("Authorization", &format!("Bearer {}", cfg.api_key))
        .call()
    {
        Ok(_) => Ok(VideoCancelOutcome::Cancelled),
        Err(ureq::Error::Status(404 | 405, _)) => Ok(VideoCancelOutcome::Unsupported {
            note: "上游任务已结束或当前接口不支持取消".to_owned(),
        }),
        Err(ureq::Error::Status(code, resp)) => Err(format!(
            "取消火山 Seedance 任务失败（HTTP {code}）：{}",
            resp.into_string().unwrap_or_default()
        )),
        Err(ureq::Error::Transport(e)) => Err(format!("取消火山 Seedance 任务网络失败：{e}")),
    }
}

// ── 2. 硅基流动 SiliconFlow Wan2.2-14B 适配器 ──────────────────────────────

#[derive(Clone)]
pub struct SiliconFlowWanConfig {
    pub base_url: String,
    pub api_key: String,
}

impl std::fmt::Debug for SiliconFlowWanConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SiliconFlowWanConfig")
            .field("base_url", &self.base_url)
            .field("api_key", &"<redacted>")
            .finish()
    }
}

pub fn siliconflow_image_size_for_ratio(ratio: &str) -> &'static str {
    match ratio.trim() {
        "9:16" | "3:4" => "720x1280",
        "1:1" => "960x960",
        _ => "1280x720",
    }
}

/// 构造硅基流动 `POST /video/submit` 请求体（自动区分 I2V 首帧与 T2V）。
pub fn build_siliconflow_submit_body(req: &VideoGenerateRequest) -> Value {
    let first_frame = req
        .references
        .iter()
        .find(|r| r.role == "first_frame")
        .or_else(|| req.references.first())
        .map(|r| r.image_data_uri_or_url.as_str());

    let model = if !req.model.trim().is_empty() {
        req.model.trim().to_owned()
    } else if first_frame.is_some() {
        DEFAULT_SILICONFLOW_WAN_I2V_MODEL.to_owned()
    } else {
        DEFAULT_SILICONFLOW_WAN_T2V_MODEL.to_owned()
    };

    let mut body = json!({
        "model": model,
        "prompt": req.prompt.trim(),
        "image_size": siliconflow_image_size_for_ratio(&req.ratio),
    });
    if let Some(neg) = req
        .negative_prompt
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        body["negative_prompt"] = Value::String(neg.to_owned());
    }
    if let Some(img) = first_frame {
        body["image"] = Value::String(img.to_owned());
    }
    body
}

pub fn siliconflow_submit(
    cfg: &SiliconFlowWanConfig,
    req: &VideoGenerateRequest,
) -> Result<VideoSubmitResult, String> {
    let url = format!("{}/video/submit", cfg.base_url.trim_end_matches('/'));
    let body = build_siliconflow_submit_body(req);
    let val = read_ureq_response_or_err(
        ureq::post(&url)
            .timeout(Duration::from_secs(60))
            .set("Authorization", &format!("Bearer {}", cfg.api_key))
            .set("Content-Type", "application/json")
            .send_json(body),
    )?;
    let req_id = val
        .get("requestId")
        .or_else(|| val.get("request_id"))
        .or_else(|| val.get("id"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("硅基流动 Wan2.2 提交响应缺少 requestId：{val}"))?
        .to_owned();
    Ok(VideoSubmitResult {
        upstream_job_id: req_id,
        raw_status: "InQueue".to_owned(),
    })
}

pub fn siliconflow_poll(
    cfg: &SiliconFlowWanConfig,
    request_id: &str,
) -> Result<VideoPollOutcome, String> {
    let url = format!("{}/video/status", cfg.base_url.trim_end_matches('/'));
    let val = read_ureq_response_or_err(
        ureq::post(&url)
            .timeout(Duration::from_secs(30))
            .set("Authorization", &format!("Bearer {}", cfg.api_key))
            .set("Content-Type", "application/json")
            .send_json(json!({ "requestId": request_id.trim() })),
    )?;
    parse_siliconflow_poll_response(&val)
}

pub fn parse_siliconflow_poll_response(val: &Value) -> Result<VideoPollOutcome, String> {
    let status = val
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match status.as_str() {
        "inqueue" | "queued" | "pending" => Ok(VideoPollOutcome::Pending { progress: None }),
        "inprogress" | "running" | "processing" => Ok(VideoPollOutcome::Running { progress: None }),
        "succeed" | "succeeded" | "completed" => {
            let video_url = val
                .pointer("/results/videos/0/url")
                .or_else(|| val.pointer("/results/video/url"))
                .or_else(|| val.get("video_url"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| format!("硅基流动 Wan2.2 已成功但缺少视频链接：{val}"))?;
            Ok(VideoPollOutcome::Succeeded {
                download_url: video_url.to_owned(),
            })
        }
        "failed" | "error" => {
            let reason = val
                .get("reason")
                .or_else(|| val.get("message"))
                .and_then(|v| v.as_str())
                .unwrap_or("硅基流动 Wan2.2 上游任务失败");
            Ok(VideoPollOutcome::Failed {
                error: reason.to_owned(),
            })
        }
        other => Err(format!("无法识别的硅基流动 Wan2.2 状态「{other}」：{val}")),
    }
}

pub fn siliconflow_cancel_unsupported() -> VideoCancelOutcome {
    VideoCancelOutcome::Unsupported {
        note: "硅基流动 Wan2.2 异步接口暂不提供上游取消端点，已停止本地轮询但无法撤回已提交任务。"
            .to_owned(),
    }
}
