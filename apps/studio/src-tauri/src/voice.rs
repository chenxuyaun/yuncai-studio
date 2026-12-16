//! 语音模型消费（M1 拟人助理）：转写（STT）与朗读（TTS）。
//!
//! 走模型中心里已登记的「语音（speech）」服务，按 OpenAI 兼容协议：
//! - 转写：`POST {base}/audio/transcriptions`（multipart：model + file）
//! - 朗读：`POST {base}/audio/speech`（JSON：model / input / voice）
//!
//! 安全口径（与媒体桥出图一致）：
//! - 密钥只在 Rust 侧从模型中心的密钥存储读，走 `Authorization: Bearer`，
//!   绝不进入返回值、前端、任务文本或事件日志；
//! - 地址来自模型中心（真实本机配置），**不做任何代理替换**；非回环 http 会被
//!   `validate_credential_url` 拒绝（回环 / HTTPS 放行）；
//! - 未配置语音服务时如实报错，不假装能听/能说；
//! - 录音与语音响应都有大小上限，避免一次灌爆内存。
//!
//! 长任务在 `spawn_blocking` 里跑，不占 WebView 线程。

use std::io::Read;

use serde::{Deserialize, Serialize};

/// 单次音频上限：录音 12MB、朗读响应 12MB（短句足够；超限如实报错而不是截断）。
const MAX_AUDIO_BYTES: usize = 12 * 1024 * 1024;
/// 朗读文字上限：过长的回复截断并加省略号，避免一次把整篇文本塞给 TTS。
const MAX_SPEECH_CHARS: usize = 2000;
/// 模型中心里没有指定音色字段时用 OpenAI 兼容的默认音色。
const DEFAULT_TTS_VOICE: &str = "alloy";

/// 朗读文本规整：去空白、空串返回 None、超长截断（加省略号）。
fn speech_text(text: &str) -> Option<String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut out: String = trimmed.chars().take(MAX_SPEECH_CHARS).collect();
    if trimmed.chars().count() > MAX_SPEECH_CHARS {
        out.push('…');
    }
    Some(out)
}

#[derive(Clone)]
pub struct SpeechConfig {
    pub label: String,
    pub base_url: String,
    pub model: String,
    /// 朗读用的模型（可空=与 model 相同）。语音服务常常「识别一个模型、合成另一个模型」。
    pub tts_model: String,
    key: String,
}

/// 朗读返回给前端的音频：base64 + mime（前端拼 data URL 播放，走 CSP 的 media-src data:）。
#[derive(Serialize)]
pub struct VoiceAudio {
    pub base64: String,
    pub mime: String,
    pub bytes: usize,
}

/// 从模型中心解析语音服务；没有就如实报错。
pub fn resolve_config(root: &std::path::Path) -> Result<SpeechConfig, String> {
    let (label, base_url, model, tts_model, key) =
        crate::models::speech_service(root).ok_or_else(|| {
            "模型中心还没有可用的语音服务：请添加类型为「语音」的服务并填写密钥".to_owned()
        })?;
    yz_kernel::validate_credential_url(&base_url, false)?;
    Ok(SpeechConfig {
        label,
        base_url,
        model,
        tts_model,
        key,
    })
}

fn authorized(request: ureq::Request, config: &SpeechConfig) -> ureq::Request {
    if config.key.is_empty() {
        request
    } else {
        request.set("Authorization", &format!("Bearer {}", config.key))
    }
}

/// 失败文案只带动作、状态码与地址，绝不带密钥。
/// 音色被拒时给一句能照做的指引（不同厂商的音色格式不一样，光说「Invalid voice」没用）。
fn voice_hint(error: &str) -> Option<String> {
    let lower = error.to_ascii_lowercase();
    if !lower.contains("voice") {
        return None;
    }
    Some(
        "音色不被这个服务认可：去面板「默认参数 → 语音」换成服务要求的写法（例如硅基流动要「模型:音色」，如 FunAudioLLM/CosyVoice2-0.5B:bella）"
            .to_owned(),
    )
}
/** 从服务端错误正文里挑出人能看懂的原因（JSON 的 message / error.message，或原文前 120 字）。 */
/** 服务端错误正文 → 人能看懂的原因（委托 kernel，三处共用一份实现）。 */
fn server_reason(body: &str) -> String {
    yz_kernel::error_reason(body)
}
fn http_error(action: &str, base_url: &str, error: ureq::Error) -> String {
    match error {
        // 把服务端说的原因带上：只报「HTTP 400」等于让用户猜（真机踩过：音色不被支持，
        // 服务端明明回了 {"message":"Invalid voice"}，界面却只有状态码）。
        ureq::Error::Status(code, response) => {
            let body = response.into_string().unwrap_or_default();
            let reason = server_reason(&body);
            if reason.is_empty() {
                format!("{action}失败：HTTP {code}（{base_url}）")
            } else {
                format!("{action}失败：HTTP {code}：{reason}（{base_url}）")
            }
        }
        ureq::Error::Transport(transport) => {
            format!("{action}失败：连不上 {base_url}（{}）", transport.kind())
        }
    }
}

/// 清理 multipart 头字段值，防止 CR/LF/引号注入。
fn sanitize_multipart_value(raw: &str) -> String {
    raw.chars()
        .filter(|&c| !matches!(c, '\r' | '\n' | '\0' | '"'))
        .collect::<String>()
        .trim()
        .to_owned()
}

/// 转写：把一段录音交给语音服务，返回文本。空文本如实报错（不返回空字符串冒充成功）。
pub fn transcribe_blocking(
    config: &SpeechConfig,
    audio: &[u8],
    filename: &str,
    mime: &str,
) -> Result<String, String> {
    if audio.is_empty() {
        return Err("录音为空".to_owned());
    }
    if audio.len() > MAX_AUDIO_BYTES {
        return Err(format!("录音太大（{} 字节），单次上限 12MB", audio.len()));
    }
    yz_kernel::validate_credential_url(&config.base_url, false)?;

    let safe_model = sanitize_multipart_value(&config.model);
    let safe_filename = {
        let s = sanitize_multipart_value(filename);
        if s.is_empty() {
            "clip.webm".to_owned()
        } else {
            s
        }
    };
    let safe_mime = {
        let s = sanitize_multipart_value(mime);
        if s.is_empty() {
            "application/octet-stream".to_owned()
        } else {
            s
        }
    };

    let boundary = format!("----yuncai{}", uuid::Uuid::new_v4().simple());
    let mut body: Vec<u8> = Vec::with_capacity(audio.len() + 512);
    body.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\n{safe_model}\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{safe_filename}\"\r\nContent-Type: {safe_mime}\r\n\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(audio);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());

    let url = format!(
        "{}/audio/transcriptions",
        config.base_url.trim_end_matches('/')
    );
    let started = std::time::Instant::now();
    let response = authorized(ureq::post(&url), config)
        .set(
            "Content-Type",
            &format!("multipart/form-data; boundary={boundary}"),
        )
        // 转写正常 1–3 秒就能回；120 秒会让面板「正在转写…」空等两分钟没有任何反馈。
        .timeout(std::time::Duration::from_secs(30))
        .send_bytes(&body)
        .map_err(|error| http_error("语音转写", &config.base_url, error))?;
    let status = response.status();
    let elapsed_ms = started.elapsed().as_millis();

    let mut raw = String::new();
    response
        .into_reader()
        .take((2 * 1024 * 1024) as u64)
        .read_to_string(&mut raw)
        .map_err(|error| format!("读取转写响应失败：{error}"))?;
    let value: serde_json::Value =
        serde_json::from_str(&raw).map_err(|error| format!("转写响应不是 JSON：{error}"))?;
    let text = value
        .get("text")
        .and_then(|item| item.as_str())
        .unwrap_or("")
        .trim()
        .to_owned();
    if text.is_empty() {
        // 空文本有两种可能：录音里确实没说话，或上游回了 200 但没给内容（排队/降级）。
        // 这里不替用户断言原因，只给可核对的事实（状态码 + 耗时）。
        return Err(empty_transcript_message(status, elapsed_ms));
    }
    Ok(text)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceWord {
    pub start: f64,
    pub end: f64,
    pub word: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceTranscriptSegment {
    pub start: f64,
    pub end: f64,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub speaker: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub words: Vec<VoiceWord>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceSegmentsTranscript {
    pub text: String,
    pub segments: Vec<VoiceTranscriptSegment>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub words: Vec<VoiceWord>,
    pub estimated_timing: bool,
    pub model: String,
    pub latency_ms: u64,
}

/// 带时间戳的语音转写（供自动剪辑工作台使用）：优先请求 OpenAI 兼容 `verbose_json` 分段，
/// 若上游仅返回纯 `{ text }` 则诚实标记 `estimated_timing: true`，绝不编造时间码。
pub fn transcribe_segments_blocking(
    config: &SpeechConfig,
    audio: &[u8],
    filename: &str,
    mime: &str,
    fallback_duration_sec: f64,
) -> Result<VoiceSegmentsTranscript, String> {
    if audio.is_empty() {
        return Err("提取的音频为空".to_owned());
    }
    if audio.len() > MAX_AUDIO_BYTES {
        return Err(format!(
            "提取后的音频体积过大（{} 字节，上限 12MB）：请分段处理或导入外部 .srt/.vtt 字幕",
            audio.len()
        ));
    }
    yz_kernel::validate_credential_url(&config.base_url, false)?;

    let safe_model = sanitize_multipart_value(&config.model);
    let safe_filename = {
        let s = sanitize_multipart_value(filename);
        if s.is_empty() {
            "audio.mp3".to_owned()
        } else {
            s
        }
    };
    let safe_mime = {
        let s = sanitize_multipart_value(mime);
        if s.is_empty() {
            "audio/mpeg".to_owned()
        } else {
            s
        }
    };

    let boundary = format!("----yuncai{}", uuid::Uuid::new_v4().simple());
    let mut body: Vec<u8> = Vec::with_capacity(audio.len() + 768);
    body.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\n{safe_model}\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"response_format\"\r\n\r\nverbose_json\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"timestamp_granularities[]\"\r\n\r\nword\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"timestamp_granularities[]\"\r\n\r\nsegment\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{safe_filename}\"\r\nContent-Type: {safe_mime}\r\n\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(audio);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());

    let url = format!(
        "{}/audio/transcriptions",
        config.base_url.trim_end_matches('/')
    );
    let started = std::time::Instant::now();
    let response = authorized(ureq::post(&url), config)
        .set(
            "Content-Type",
            &format!("multipart/form-data; boundary={boundary}"),
        )
        .timeout(std::time::Duration::from_secs(90))
        .send_bytes(&body)
        .map_err(|error| http_error("语音转写", &config.base_url, error))?;
    let status = response.status();
    let elapsed_ms = started.elapsed().as_millis();

    let mut raw = String::new();
    response
        .into_reader()
        .take((4 * 1024 * 1024) as u64)
        .read_to_string(&mut raw)
        .map_err(|error| format!("读取转写响应失败：{error}"))?;
    let value: serde_json::Value =
        serde_json::from_str(&raw).map_err(|error| format!("转写响应不是 JSON：{error}"))?;

    let mut parsed_words: Vec<VoiceWord> = Vec::new();
    if let Some(warr) = value.get("words").and_then(|v| v.as_array()) {
        for item in warr {
            let start = item
                .get("start")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0)
                .max(0.0);
            let end = item.get("end").and_then(|v| v.as_f64()).unwrap_or(start);
            let wtext = item
                .get("word")
                .or_else(|| item.get("text"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            if !wtext.is_empty() && end >= start {
                parsed_words.push(VoiceWord {
                    start: (start * 1000.0).round() / 1000.0,
                    end: (end.max(start + 0.02) * 1000.0).round() / 1000.0,
                    word: wtext.to_owned(),
                });
            }
        }
    }

    let mut segments: Vec<VoiceTranscriptSegment> = Vec::new();
    if let Some(arr) = value.get("segments").and_then(|v| v.as_array()) {
        for item in arr {
            let start = item
                .get("start")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0)
                .max(0.0);
            let end = item.get("end").and_then(|v| v.as_f64()).unwrap_or(start);
            let seg_text = item
                .get("text")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            let speaker = item
                .get("speaker")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned);
            let mut seg_words: Vec<VoiceWord> = Vec::new();
            if let Some(item_words) = item.get("words").and_then(|v| v.as_array()) {
                for w in item_words {
                    let ws = w
                        .get("start")
                        .and_then(|v| v.as_f64())
                        .unwrap_or(start)
                        .max(0.0);
                    let we = w.get("end").and_then(|v| v.as_f64()).unwrap_or(ws);
                    let wt = w
                        .get("word")
                        .or_else(|| w.get("text"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .trim();
                    if !wt.is_empty() && we >= ws {
                        seg_words.push(VoiceWord {
                            start: (ws * 1000.0).round() / 1000.0,
                            end: (we.max(ws + 0.02) * 1000.0).round() / 1000.0,
                            word: wt.to_owned(),
                        });
                    }
                }
            }
            if seg_words.is_empty() && !parsed_words.is_empty() {
                seg_words = parsed_words
                    .iter()
                    .filter(|w| w.end > start - 0.04 && w.start < end + 0.04)
                    .cloned()
                    .collect();
            }
            if !seg_text.is_empty() && end > start + 0.02 {
                segments.push(VoiceTranscriptSegment {
                    start: (start * 1000.0).round() / 1000.0,
                    end: (end * 1000.0).round() / 1000.0,
                    text: seg_text.to_owned(),
                    speaker,
                    words: seg_words,
                });
            }
        }
    }
    if segments.is_empty() && !parsed_words.is_empty() {
        segments = group_words_into_segments(&parsed_words);
    }

    let text = value
        .get("text")
        .and_then(|item| item.as_str())
        .unwrap_or("")
        .trim()
        .to_owned();

    if segments.is_empty() && text.is_empty() {
        return Err(empty_transcript_message(status, elapsed_ms));
    }

    let estimated_timing = segments.is_empty();
    if estimated_timing {
        segments.push(VoiceTranscriptSegment {
            start: 0.0,
            end: fallback_duration_sec.max(0.5),
            text: text.clone(),
            speaker: None,
            words: Vec::new(),
        });
    }

    Ok(VoiceSegmentsTranscript {
        text: if text.is_empty() {
            segments
                .iter()
                .map(|s| s.text.as_str())
                .collect::<Vec<_>>()
                .join(" ")
        } else {
            text
        },
        segments,
        words: parsed_words,
        estimated_timing,
        model: config.model.clone(),
        latency_ms: elapsed_ms as u64,
    })
}

/// 空转写时给的事实性错误（状态码与耗时都带上，不猜「录音太短」这种没证据的原因）。
fn empty_transcript_message(status: u16, elapsed_ms: u128) -> String {
    format!(
        "语音服务返回了空转写（HTTP {status}，耗时 {elapsed_ms} ms）：可能是录音里没有说话，或上游排不上队"
    )
}

/// 朗读用哪个模型：显式配了 tts_model 就用它，否则沿用 model（旧行为）。
fn speech_model(config: &SpeechConfig) -> &str {
    let tts = config.tts_model.trim();
    if tts.is_empty() {
        config.model.as_str()
    } else {
        tts
    }
}
/// 朗读：把一段文字交给语音服务，返回音频字节与 mime。
pub fn speak_blocking(
    config: &SpeechConfig,
    text: &str,
    voice: Option<&str>,
) -> Result<(Vec<u8>, String), String> {
    let Some(text) = speech_text(text) else {
        return Err("没有要朗读的内容".to_owned());
    };
    yz_kernel::validate_credential_url(&config.base_url, false)?;

    let trimmed_base = config.base_url.trim_end_matches('/');
    let lower_base = trimmed_base.to_ascii_lowercase();
    let is_fish = lower_base.contains("fish.audio") || lower_base.ends_with("/tts");
    let (url, payload, fish_model) = if is_fish {
        let target_url = if lower_base.ends_with("/tts") {
            trimmed_base.to_owned()
        } else {
            format!("{trimmed_base}/tts")
        };
        let raw_model = speech_model(config).trim();
        let (model_part, embedded_ref) = match raw_model.split_once(':') {
            Some((m, r)) => (m.trim(), Some(r.trim()).filter(|s| !s.is_empty())),
            None => (raw_model, None),
        };
        let ref_id = voice
            .map(str::trim)
            .filter(|v| !v.is_empty() && *v != DEFAULT_TTS_VOICE)
            .or(embedded_ref);
        let body = match ref_id {
            Some(rid) => serde_json::json!({
                "text": text,
                "reference_id": rid,
                "format": "mp3",
            }),
            None => serde_json::json!({
                "text": text,
                "format": "mp3",
            }),
        };
        let model_hdr = if model_part.is_empty() {
            "s3-pro".to_owned()
        } else {
            model_part.to_owned()
        };
        (target_url, body, Some(model_hdr))
    } else {
        let model_id = speech_model(config);
        let resolved_voice = match voice.map(str::trim).filter(|v| !v.is_empty()) {
            Some(v)
                if lower_base.contains("siliconflow")
                    && v == DEFAULT_TTS_VOICE
                    && !model_id.is_empty() =>
            {
                format!("{model_id}:bella")
            }
            Some(v) => v.to_owned(),
            None if lower_base.contains("siliconflow") && !model_id.is_empty() => {
                format!("{model_id}:bella")
            }
            None => DEFAULT_TTS_VOICE.to_owned(),
        };
        (
            format!("{trimmed_base}/audio/speech"),
            serde_json::json!({
                "model": model_id,
                "input": text,
                "voice": resolved_voice,
            }),
            None,
        )
    };
    let mut req = authorized(ureq::post(&url), config)
        .set("Content-Type", "application/json")
        .timeout(std::time::Duration::from_secs(120));
    if let Some(m) = fish_model {
        req = req.set("model", &m);
    }
    let response = req.send_string(&payload.to_string()).map_err(|error| {
        let base = http_error("语音朗读", &config.base_url, error);
        match voice_hint(&base) {
            Some(hint) => format!("{base}。{hint}"),
            None => base,
        }
    })?;

    let mime = response
        .header("content-type")
        .unwrap_or("audio/mpeg")
        .to_owned();
    let mut bytes = Vec::new();
    response
        .into_reader()
        .take(MAX_AUDIO_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("读取语音响应失败：{error}"))?;
    if bytes.is_empty() {
        return Err("语音服务返回了空音频".to_owned());
    }
    if bytes.len() > MAX_AUDIO_BYTES {
        return Err("语音响应超过 12MB，已拒绝（避免一次灌爆内存）".to_owned());
    }
    Ok((bytes, mime))
}

/// 录音转写：前端把 MediaRecorder 的 base64 传进来，Rust 侧调语音服务。
#[tauri::command]
pub async fn voice_transcribe(
    state: tauri::State<'_, crate::AppState>,
    audio_base64: String,
    mime: String,
) -> Result<String, String> {
    use base64::Engine as _;
    let raw = base64::engine::general_purpose::STANDARD
        .decode(audio_base64.trim())
        .map_err(|_| "录音不是合法的 base64".to_owned())?;
    let mime = if mime.trim().is_empty() {
        "audio/webm".to_owned()
    } else {
        mime.trim().to_owned()
    };
    let root = state.data_root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        let config = resolve_config(&root)?;
        let ext = match mime.as_str() {
            "audio/wav" => "wav",
            "audio/mp3" | "audio/mpeg" => "mp3",
            "audio/ogg" => "ogg",
            _ => "webm",
        };
        transcribe_blocking(&config, &raw, &format!("clip.{ext}"), &mime)
    })
    .await
    .map_err(|error| format!("转写线程失败：{error}"))?
}

/// 当上游仅返回词级时间码 `words[]` 时，按句末标点或较长停顿自动归并为句级字幕段。
fn group_words_into_segments(words: &[VoiceWord]) -> Vec<VoiceTranscriptSegment> {
    let mut out = Vec::new();
    let mut buf: Vec<VoiceWord> = Vec::new();
    for w in words {
        let gap = buf.last().map(|prev| w.start - prev.end).unwrap_or(0.0);
        if !buf.is_empty() && (gap >= 0.45 || buf.len() >= 14) {
            let text = buf
                .iter()
                .map(|x| x.word.as_str())
                .collect::<Vec<_>>()
                .join(" ");
            let start = buf.first().map(|x| x.start).unwrap_or(0.0);
            let end = buf.last().map(|x| x.end).unwrap_or(start + 0.2);
            out.push(VoiceTranscriptSegment {
                start,
                end,
                text,
                speaker: None,
                words: std::mem::take(&mut buf),
            });
        }
        let ends_sentence = w
            .word
            .chars()
            .last()
            .is_some_and(|c| matches!(c, '。' | '！' | '？' | '.' | '!' | '?' | '，' | ','));
        buf.push(w.clone());
        if ends_sentence && buf.len() >= 4 {
            let text = buf
                .iter()
                .map(|x| x.word.as_str())
                .collect::<Vec<_>>()
                .join(" ");
            let start = buf.first().map(|x| x.start).unwrap_or(0.0);
            let end = buf.last().map(|x| x.end).unwrap_or(start + 0.2);
            out.push(VoiceTranscriptSegment {
                start,
                end,
                text,
                speaker: None,
                words: std::mem::take(&mut buf),
            });
        }
    }
    if !buf.is_empty() {
        let text = buf
            .iter()
            .map(|x| x.word.as_str())
            .collect::<Vec<_>>()
            .join(" ");
        let start = buf.first().map(|x| x.start).unwrap_or(0.0);
        let end = buf.last().map(|x| x.end).unwrap_or(start + 0.2);
        out.push(VoiceTranscriptSegment {
            start,
            end,
            text,
            speaker: None,
            words: buf,
        });
    }
    out
}

fn parse_vtt_clock(raw: &str) -> Option<f64> {
    let clean = raw.trim().replace(',', ".");
    let parts: Vec<&str> = clean.split(':').collect();
    match parts.len() {
        2 => {
            let m = parts[0].parse::<f64>().ok()?;
            let s = parts[1].parse::<f64>().ok()?;
            Some((m * 60.0 + s).max(0.0))
        }
        3 => {
            let h = parts[0].parse::<f64>().ok()?;
            let m = parts[1].parse::<f64>().ok()?;
            let s = parts[2].parse::<f64>().ok()?;
            Some((h * 3600.0 + m * 60.0 + s).max(0.0))
        }
        _ => None,
    }
}

pub(crate) fn parse_vtt_cues(raw: &str) -> Vec<VoiceTranscriptSegment> {
    let mut cues = Vec::new();
    let normalized = raw.replace("\r\n", "\n");
    for block in normalized.split("\n\n") {
        let lines: Vec<&str> = block
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .collect();
        if lines.is_empty() || lines[0].starts_with("WEBVTT") {
            continue;
        }
        let Some(time_idx) = lines.iter().position(|l| l.contains("-->")) else {
            continue;
        };
        let mut sides = lines[time_idx].split("-->");
        let Some(start) = sides.next().and_then(parse_vtt_clock) else {
            continue;
        };
        let Some(end) = sides
            .next()
            .and_then(|s| s.split_whitespace().next())
            .and_then(parse_vtt_clock)
        else {
            continue;
        };
        let text = lines[time_idx + 1..].join(" ").trim().to_owned();
        if !text.is_empty() && end > start + 0.02 {
            cues.push(VoiceTranscriptSegment {
                start: (start * 1000.0).round() / 1000.0,
                end: (end * 1000.0).round() / 1000.0,
                text,
                speaker: None,
                words: Vec::new(),
            });
        }
    }
    cues
}

/// 用 Edge-TTS 生成配音文件并原生写出同步 `.vtt` 字幕（零错位）。
pub fn speak_edge_tts_with_subtitles_blocking(
    text: &str,
    voice_name: &str,
    out_dir: &std::path::Path,
) -> Result<(std::path::PathBuf, Vec<VoiceTranscriptSegment>), String> {
    let Some(clean) = speech_text(text) else {
        return Err("没有要配音的文案".to_owned());
    };
    let voice = if voice_name.trim().is_empty() {
        "zh-CN-XiaoxiaoNeural"
    } else {
        voice_name.trim()
    };
    std::fs::create_dir_all(out_dir).map_err(|e| format!("建配音目录失败：{e}"))?;
    let id = uuid::Uuid::new_v4().simple().to_string();
    let mp3_path = out_dir.join(format!("tts-{id}.mp3"));
    let vtt_path = out_dir.join(format!("tts-{id}.vtt"));
    let mp3_str = mp3_path.to_string_lossy().to_string();
    let vtt_str = vtt_path.to_string_lossy().to_string();

    let run_cmd = |program: &str, args: &[&str]| -> Result<std::process::Output, std::io::Error> {
        let mut cmd = std::process::Command::new(program);
        cmd.args(args);
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        cmd.output()
    };

    let output = match run_cmd(
        "edge-tts",
        &[
            "--voice",
            voice,
            "--text",
            &clean,
            "--write-media",
            &mp3_str,
            "--write-subtitles",
            &vtt_str,
        ],
    ) {
        Ok(out) => out,
        Err(_) => run_cmd(
            "python",
            &[
                "-m",
                "edge_tts",
                "--voice",
                voice,
                "--text",
                &clean,
                "--write-media",
                &mp3_str,
                "--write-subtitles",
                &vtt_str,
            ],
        )
        .map_err(|err| format!("未检测到本机 edge-tts（请先运行 pip install edge-tts）：{err}"))?,
    };

    if !output.status.success() {
        let _ = std::fs::remove_file(&mp3_path);
        let _ = std::fs::remove_file(&vtt_path);
        let stderr = String::from_utf8_lossy(&output.stderr);
        let detail = stderr.trim().lines().last().unwrap_or("未知错误");
        return Err(format!("Edge 配音合成失败：{detail}"));
    }
    let vtt_raw = std::fs::read_to_string(&vtt_path).unwrap_or_default();
    let _ = std::fs::remove_file(&vtt_path);
    let cues = parse_vtt_cues(&vtt_raw);
    Ok((mp3_path, cues))
}

/// 内置免费微软 Edge 神经语音（无需 API Key，走本机 edge-tts CLI 或 python -m edge_tts）。
pub fn speak_edge_tts_blocking(text: &str, voice_name: &str) -> Result<(Vec<u8>, String), String> {
    let Some(text) = speech_text(text) else {
        return Err("没有要朗读的内容".to_owned());
    };
    let voice = if voice_name.trim().is_empty() {
        "zh-CN-XiaoxiaoNeural"
    } else {
        voice_name.trim()
    };

    let tmp_path =
        std::env::temp_dir().join(format!("yuncai-edge-tts-{}.mp3", uuid::Uuid::new_v4()));
    let tmp_str = tmp_path.to_string_lossy().to_string();

    let run_cmd = |program: &str, args: &[&str]| -> Result<std::process::Output, std::io::Error> {
        let mut cmd = std::process::Command::new(program);
        cmd.args(args);
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        cmd.output()
    };

    let output = match run_cmd(
        "edge-tts",
        &["--voice", voice, "--text", &text, "--write-media", &tmp_str],
    ) {
        Ok(out) => out,
        Err(_) => run_cmd(
            "python",
            &[
                "-m",
                "edge_tts",
                "--voice",
                voice,
                "--text",
                &text,
                "--write-media",
                &tmp_str,
            ],
        )
        .map_err(|err| format!("未检测到本机 edge-tts（请先运行 pip install edge-tts）：{err}"))?,
    };

    if !output.status.success() {
        let _ = std::fs::remove_file(&tmp_path);
        let stderr = String::from_utf8_lossy(&output.stderr);
        let detail = stderr.trim().lines().last().unwrap_or("未知错误");
        return Err(format!("微软 Edge 语音合成失败：{detail}"));
    }

    let bytes = std::fs::read(&tmp_path).map_err(|err| format!("读取 Edge 语音输出失败：{err}"))?;
    let _ = std::fs::remove_file(&tmp_path);

    if bytes.is_empty() {
        return Err("微软 Edge 语音返回了空音频".to_owned());
    }
    if bytes.len() > MAX_AUDIO_BYTES {
        return Err("语音响应超过 12MB，已拒绝（避免一次灌爆内存）".to_owned());
    }
    Ok((bytes, "audio/mpeg".to_owned()))
}

/// 文字转语音：返回 base64 音频（前端拼 data URL 播放）。
#[tauri::command]
pub async fn voice_speak(
    state: tauri::State<'_, crate::AppState>,
    text: String,
    voice: Option<String>,
) -> Result<VoiceAudio, String> {
    use base64::Engine as _;
    let root = state.data_root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        let (bytes, mime) = if let Some(edge_voice) = voice
            .as_deref()
            .map(str::trim)
            .and_then(|v| v.strip_prefix("edge:"))
        {
            speak_edge_tts_blocking(&text, edge_voice)?
        } else if let Ok(config) = resolve_config(&root) {
            speak_blocking(&config, &text, voice.as_deref())?
        } else {
            speak_edge_tts_blocking(&text, "zh-CN-XiaoxiaoNeural")?
        };
        Ok::<VoiceAudio, String>(VoiceAudio {
            base64: base64::engine::general_purpose::STANDARD.encode(&bytes),
            mime,
            bytes: bytes.len(),
        })
    })
    .await
    .map_err(|error| format!("朗读线程失败：{error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::net::TcpListener;
    use std::sync::mpsc;

    /// 空转写不等于「录音太短」：消息必须带上可核对的状态码与耗时，不能替用户断言原因。
    #[test]
    fn empty_transcript_message_reports_facts_not_guesses() {
        let message = empty_transcript_message(200, 51_093);
        assert!(message.contains("HTTP 200"), "{message}");
        assert!(message.contains("51093 ms"), "{message}");
        assert!(message.contains("没有说话"), "{message}");
        assert!(message.contains("上游排不上队"), "{message}");
        assert!(
            !message.contains("录音太短或没人说话"),
            "不能保留没有证据的原因断言：{message}"
        );
    }

    fn config(url: &str) -> SpeechConfig {
        SpeechConfig {
            label: "测试语音".to_owned(),
            base_url: url.to_owned(),
            model: "whisper-test".to_owned(),
            tts_model: String::new(),
            key: "sk-secret".to_owned(),
        }
    }

    /// 起一个只应答一次的假语音服务，返回地址和「收到的原始请求」。
    fn fake_server(
        content_type: &'static str,
        response_body: Vec<u8>,
    ) -> (String, mpsc::Receiver<Vec<u8>>) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let address = listener.local_addr().expect("addr");
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept");
            let mut buffer = Vec::new();
            let mut chunk = [0u8; 4096];
            loop {
                let read = stream.read(&mut chunk).unwrap_or(0);
                if read == 0 {
                    break;
                }
                buffer.extend_from_slice(&chunk[..read]);
                if let Some(header_end) = find(&buffer, b"\r\n\r\n") {
                    let head = String::from_utf8_lossy(&buffer[..header_end]).to_ascii_lowercase();
                    let length = head
                        .lines()
                        .find_map(|line| line.strip_prefix("content-length:"))
                        .and_then(|value| value.trim().parse::<usize>().ok())
                        .unwrap_or(0);
                    if buffer.len() >= header_end + 4 + length {
                        break;
                    }
                }
            }
            let _ = tx.send(buffer);
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                response_body.len()
            );
            let _ = stream.write_all(head.as_bytes());
            let _ = stream.write_all(&response_body);
            let _ = stream.flush();
        });
        (format!("http://{address}"), rx)
    }

    fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
        haystack
            .windows(needle.len())
            .position(|window| window == needle)
    }

    #[test]
    fn transcribe_sends_multipart_and_returns_text() {
        let (url, received) = fake_server(
            "application/json",
            "{\"text\":\"  打开画布  \"}".as_bytes().to_vec(),
        );
        let text = transcribe_blocking(&config(&url), b"fake-audio", "clip.webm", "audio/webm")
            .expect("转写应成功");
        assert_eq!(text, "打开画布", "应去掉首尾空白");
        let request = received.recv().expect("应收到请求");
        let as_text = String::from_utf8_lossy(&request);
        assert!(
            as_text.starts_with("POST /audio/transcriptions"),
            "{as_text}"
        );
        assert!(as_text.contains("name=\"model\""), "应带 model 字段");
        assert!(as_text.contains("name=\"file\""), "应带 file 字段");
        let as_lower = as_text.to_ascii_lowercase();
        assert!(
            as_lower.contains("authorization: bearer sk-secret"),
            "应带 Bearer 头（测试内可断言，生产不打印）；实际请求：{}",
            &as_text[..as_text.len().min(400)]
        );
    }

    #[test]
    fn speech_text_trims_empty_and_truncates_long_text() {
        assert!(speech_text("   ").is_none());
        assert_eq!(speech_text(" 你好 ").unwrap(), "你好");
        let long = "字".repeat(MAX_SPEECH_CHARS + 500);
        let cut = speech_text(&long).unwrap();
        assert_eq!(cut.chars().count(), MAX_SPEECH_CHARS + 1);
        assert!(cut.ends_with('…'));
    }

    #[test]
    fn speak_returns_audio_bytes_and_mime() {
        let audio = b"\x49\x44\x33fake-mp3".to_vec();
        let (url, received) = fake_server("audio/mpeg", audio.clone());
        let (bytes, mime) = speak_blocking(&config(&url), "你好", None).expect("朗读应成功");
        assert_eq!(bytes, audio);
        assert_eq!(mime, "audio/mpeg");
        let request = received.recv().expect("应收到请求");
        let as_text = String::from_utf8_lossy(&request);
        assert!(as_text.starts_with("POST /audio/speech"), "{as_text}");
        assert!(as_text.contains("\"input\":\"你好\""), "应带朗读文本");
        assert!(
            as_text.contains("\"voice\":\"alloy\""),
            "未指定音色时用默认"
        );
    }

    /// 朗读模型与转写模型可以不同：配了 tts_model 就用它，没配就沿用 model（旧行为）。
    #[test]
    fn speak_uses_tts_model_when_configured() {
        let audio = b"\x49\x44\x33fake-mp3".to_vec();
        let (url, received) = fake_server("audio/mpeg", audio);
        let mut with_tts = config(&url);
        with_tts.tts_model = "FunAudioLLM/CosyVoice2-0.5B".to_owned();
        speak_blocking(&with_tts, "你好", None).expect("朗读应成功");
        let request = received.recv().expect("应收到请求");
        let as_text = String::from_utf8_lossy(&request);
        assert!(
            as_text.contains("\"model\":\"FunAudioLLM/CosyVoice2-0.5B\""),
            "应使用朗读模型：{as_text}"
        );

        let (url2, received2) = fake_server("audio/mpeg", b"\x49\x44\x33x".to_vec());
        let plain = config(&url2);
        speak_blocking(&plain, "你好", None).expect("朗读应成功");
        let request2 = received2.recv().expect("应收到请求");
        let as_text2 = String::from_utf8_lossy(&request2);
        assert!(
            as_text2.contains("\"model\":\"whisper-test\""),
            "没配朗读模型时应沿用原模型：{as_text2}"
        );
    }

    /// 服务端 400 时要把它的原话带出来：只报「HTTP 400」等于让用户猜（真机踩过 Invalid voice）。
    #[test]
    fn server_error_reason_is_surfaced() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let address = listener.local_addr().expect("addr");
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept");
            let mut buffer = Vec::new();
            let mut chunk = [0u8; 4096];
            loop {
                let read = stream.read(&mut chunk).unwrap_or(0);
                if read == 0 {
                    break;
                }
                buffer.extend_from_slice(&chunk[..read]);
                if find(&buffer, b"\r\n\r\n").is_some() {
                    break;
                }
            }
            let body = r#"{"code":20047,"message":"Invalid voice.","data":null}"#;
            let response = format!(
                "HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = stream.write_all(response.as_bytes());
            let _ = stream.flush();
            // 写完不能立刻 drop：Windows 上带未读入站数据 close 会发 RST，客户端会偶发
            // 「连不上（Network Error）」（和 bridge_provider 夹具同一个坑，实测 1/20 概率）。
            let _ = stream.shutdown(std::net::Shutdown::Write);
            let _ = stream.set_read_timeout(Some(std::time::Duration::from_millis(300)));
            let mut drain = [0u8; 256];
            loop {
                match stream.read(&mut drain) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => continue,
                }
            }
        });
        let error = speak_blocking(&config(&format!("http://{address}")), "你好", None)
            .expect_err("400 应当失败");
        assert!(error.contains("HTTP 400"), "{error}");
        assert!(error.contains("Invalid voice"), "必须带服务端原因：{error}");
        assert!(
            error.contains("默认参数") && error.contains("模型:音色"),
            "音色被拒时要给可照做的指引：{error}"
        );
        assert!(voice_hint("连不上某处").is_none(), "非音色错误不加指引");

        assert_eq!(server_reason(""), "");
        assert_eq!(server_reason(r#"{"message":"X"}"#), "X");
        assert_eq!(server_reason(r#"{"error":{"message":"Y"}}"#), "Y");
        assert_eq!(server_reason("纯文本原因"), "纯文本原因");
    }
    #[test]
    fn empty_inputs_are_rejected_with_reasons() {
        let config = config("http://127.0.0.1:9");
        assert!(
            transcribe_blocking(&config, b"", "a.webm", "audio/webm")
                .unwrap_err()
                .contains("录音为空")
        );
        assert!(
            speak_blocking(&config, "   ", None)
                .unwrap_err()
                .contains("没有要朗读的内容")
        );
    }

    #[test]
    fn non_loopback_http_is_refused_before_request() {
        let config = config("http://speech.example.com/v1");
        let error = speak_blocking(&config, "你好", None).unwrap_err();
        assert!(
            error.contains("HTTPS"),
            "非回环 http 应被拒绝并说明原因：{error}"
        );
    }

    #[test]
    fn missing_speech_service_is_honest() {
        let root =
            std::env::temp_dir().join(format!("yuncai-voice-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&root).expect("temp root");
        let error = match resolve_config(&root) {
            Err(error) => error,
            Ok(_) => panic!("没有语音服务时不应解析成功"),
        };
        assert!(error.contains("模型中心"), "{error}");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn resolve_config_uses_saved_speech_provider_and_key() {
        let root = std::env::temp_dir().join(format!(
            "yuncai-voice-saved-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&root).expect("temp root");
        let saved = crate::models::save(
            &root,
            None,
            "本地语音".to_owned(),
            "http://127.0.0.1:9/v1".to_owned(),
            "whisper-test".to_owned(),
            String::new(),
            "speech".to_owned(),
            Some("sk-test".to_owned()),
            false,
            None,
        )
        .expect("保存语音服务应成功");
        // kind 必须原样保留为 speech（早先会被静默改写成 chat）。
        assert_eq!(saved["providers"][0]["kind"], "speech");

        let config = resolve_config(&root).expect("应能解析出语音服务");
        assert_eq!(config.model, "whisper-test");
        assert_eq!(config.base_url, "http://127.0.0.1:9/v1");
        assert_eq!(config.label, "本地语音");
        // 密钥可用于请求，但不参与任何 Debug/展示输出。
        assert_eq!(config.key, "sk-test");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn oversized_recording_is_refused() {
        let config = config("http://127.0.0.1:9");
        let audio = vec![0u8; MAX_AUDIO_BYTES + 1];
        let error = transcribe_blocking(&config, &audio, "a.webm", "audio/webm").unwrap_err();
        assert!(error.contains("12MB"), "{error}");
    }

    #[test]
    fn sanitize_multipart_value_strips_header_injection() {
        assert_eq!(
            sanitize_multipart_value("audio/webm\r\nX-Injected: evil\""),
            "audio/webmX-Injected: evil"
        );
        assert_eq!(sanitize_multipart_value("\r\n\0\""), "");
    }
}
