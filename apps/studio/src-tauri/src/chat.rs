//! 对话模型消费（M1 意图理解）：按 OpenAI 兼容协议打 `{base}/chat/completions`。
//!
//! 安全口径与出图/语音一致：密钥只在 Rust 侧读、走 `Authorization: Bearer`，
//! 不进返回值/前端/任务文本/日志；地址来自模型中心（真实本机配置，不做代理替换），
//! 非回环 http 被 `validate_credential_url` 拒绝。未配置对话服务时如实报错。
//!
//! 注意：这是**辅助理解**，失败必须让调用方回落到规则解析，不能把失败当成「模型说不行」。

use base64::Engine as _;
use serde::{Deserialize, Serialize};

const MAX_REPLY_CHARS: usize = 12000;

#[derive(Clone)]
pub struct ChatConfig {
    #[expect(
        dead_code,
        reason = "provider display label retained on ChatConfig for future diagnostics"
    )]
    pub label: String,
    pub base_url: String,
    pub model: String,
    key: String,
}

#[derive(Serialize)]
pub struct ChatReply {
    pub text: String,
    pub model: String,
}

pub fn resolve_config(root: &std::path::Path) -> Result<ChatConfig, String> {
    let (label, base_url, model, key) = crate::models::chat_service(root).ok_or_else(|| {
        "模型中心还没有可用的对话服务：请添加类型为「对话」的服务并填写密钥".to_owned()
    })?;
    yz_kernel::validate_credential_url(&base_url, false)?;
    Ok(ChatConfig {
        label,
        base_url,
        model,
        key,
    })
}

fn http_error(action: &str, base_url: &str, error: ureq::Error) -> String {
    match error {
        // 带服务端原因：只报状态码时用户没法自查（密钥过期、模型不存在、额度不足都返 4xx）。
        ureq::Error::Status(code, response) => {
            let body = response.into_string().unwrap_or_default();
            let reason = yz_kernel::error_reason(&body);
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

fn post_chat_completion(
    config: &ChatConfig,
    messages: Vec<serde_json::Value>,
    max_tokens: u32,
) -> Result<String, String> {
    yz_kernel::validate_credential_url(&config.base_url, false)?;
    let payload = serde_json::json!({
        "model": config.model,
        "messages": messages,
        "temperature": 0,
        "max_tokens": max_tokens,
    });

    let url = format!("{}/chat/completions", config.base_url.trim_end_matches('/'));
    let mut request = ureq::post(&url)
        .set("Content-Type", "application/json")
        .timeout(std::time::Duration::from_secs(60));
    if !config.key.is_empty() {
        request = request.set("Authorization", &format!("Bearer {}", config.key));
    }
    let response = request
        .send_string(&payload.to_string())
        .map_err(|error| http_error("对话请求", &config.base_url, error))?;
    let raw = response
        .into_string()
        .map_err(|error| format!("读取对话响应失败：{error}"))?;
    let value: serde_json::Value =
        serde_json::from_str(&raw).map_err(|error| format!("对话响应不是 JSON：{error}"))?;
    let text = value
        .pointer("/choices/0/message/content")
        .and_then(|item| item.as_str())
        .unwrap_or("")
        .trim()
        .to_owned();
    if text.is_empty() {
        return Err("对话服务没有返回内容".to_owned());
    }
    Ok(text.chars().take(MAX_REPLY_CHARS).collect())
}

/// 发一条对话请求，返回助手回复文本。空回复如实报错。
pub fn complete_blocking(
    config: &ChatConfig,
    system: Option<&str>,
    prompt: &str,
) -> Result<String, String> {
    let prompt = prompt.trim();
    if prompt.is_empty() {
        return Err("没有要问的内容".to_owned());
    }
    let mut messages = Vec::new();
    if let Some(system) = system.map(str::trim).filter(|value| !value.is_empty()) {
        messages.push(serde_json::json!({ "role": "system", "content": system }));
    }
    messages.push(serde_json::json!({ "role": "user", "content": prompt }));
    post_chat_completion(config, messages, 2400)
}

fn image_mime_for(path: &std::path::Path) -> &'static str {
    match path
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        _ => "image/png",
    }
}

/// 发一条带图片的多模态对话请求（OpenAI 兼容 `image_url` 格式）。
pub fn complete_with_images_blocking(
    config: &ChatConfig,
    system: Option<&str>,
    prompt: &str,
    image_paths: &[&std::path::Path],
    max_tokens: u32,
) -> Result<String, String> {
    let prompt = prompt.trim();
    if prompt.is_empty() {
        return Err("没有要问的内容".to_owned());
    }
    let mut content = vec![serde_json::json!({ "type": "text", "text": prompt })];
    for path in image_paths {
        let meta = std::fs::metadata(path)
            .map_err(|error| format!("读取图片失败（{}）：{error}", path.display()))?;
        if meta.len() > yz_kernel::MAX_SOURCE_IMAGE_BYTES {
            return Err(format!(
                "图片 {} 超过 {} MB 上限，无法发送视觉自检",
                path.display(),
                yz_kernel::MAX_SOURCE_IMAGE_BYTES / (1024 * 1024)
            ));
        }
        let bytes = std::fs::read(path)
            .map_err(|error| format!("读取图片失败（{}）：{error}", path.display()))?;
        if bytes.is_empty() {
            return Err(format!("图片是空文件：{}", path.display()));
        }
        let mime = image_mime_for(path);
        let url = format!(
            "data:{mime};base64,{}",
            base64::engine::general_purpose::STANDARD.encode(&bytes)
        );
        content.push(serde_json::json!({
            "type": "image_url",
            "image_url": { "url": url }
        }));
    }
    let mut messages = Vec::new();
    if let Some(system) = system.map(str::trim).filter(|value| !value.is_empty()) {
        messages.push(serde_json::json!({ "role": "system", "content": system }));
    }
    messages.push(serde_json::json!({ "role": "user", "content": content }));
    post_chat_completion(config, messages, max_tokens)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VisualBrief {
    pub refined_prompt: String,
    #[serde(default)]
    pub negative_prompt: Option<String>,
    #[serde(default)]
    pub suggested_ratio: Option<String>,
    #[serde(default)]
    pub layout_notes: Option<String>,
    #[serde(default)]
    pub variants: Vec<String>,
    #[serde(default)]
    pub model: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VisionCritique {
    pub passed: bool,
    pub score: u8,
    #[serde(default)]
    pub issues: Vec<String>,
    #[serde(default)]
    pub fix_prompt: Option<String>,
    #[serde(default)]
    pub model: String,
}

/// 剥离 `<think>...</think>` 思考过程以及 ```json ... ``` 围栏，并尽量提取首个 JSON 对象。
fn strip_json_fence(raw: &str) -> &str {
    let without_think = if let Some(end) = raw.rfind("</think>") {
        &raw[end + "</think>".len()..]
    } else {
        raw
    };
    let trimmed = without_think.trim();
    let unfenced = if let Some(rest) = trimmed.strip_prefix("```json") {
        rest.trim().strip_suffix("```").unwrap_or(rest).trim()
    } else if let Some(rest) = trimmed.strip_prefix("```") {
        rest.trim().strip_suffix("```").unwrap_or(rest).trim()
    } else {
        trimmed
    };
    if let (Some(start), Some(end)) = (unfenced.find('{'), unfenced.rfind('}')) {
        if end >= start {
            return &unfenced[start..=end];
        }
    }
    unfenced
}

pub fn parse_visual_brief(raw: &str, fallback_prompt: &str, model: &str) -> VisualBrief {
    let cleaned = strip_json_fence(raw);
    if let Ok(mut parsed) = serde_json::from_str::<VisualBrief>(cleaned) {
        if parsed.refined_prompt.trim().is_empty() {
            parsed.refined_prompt = fallback_prompt.to_owned();
        }
        parsed.model = model.to_owned();
        return parsed;
    }
    VisualBrief {
        refined_prompt: fallback_prompt.to_owned(),
        negative_prompt: None,
        suggested_ratio: None,
        layout_notes: Some(raw.trim().to_owned()),
        variants: Vec::new(),
        model: model.to_owned(),
    }
}

pub fn parse_vision_critique(raw: &str, model: &str) -> Result<VisionCritique, String> {
    let cleaned = strip_json_fence(raw);
    let mut parsed: VisionCritique = serde_json::from_str(cleaned)
        .map_err(|error| format!("视觉自检返回格式无法解析：{error}"))?;
    parsed.score = parsed.score.min(100);
    parsed.model = model.to_owned();
    Ok(parsed)
}

/// 助手理解一句话（前端只在有对话服务时调用；失败回落规则解析）。
#[tauri::command]
pub async fn chat_complete(
    state: tauri::State<'_, crate::AppState>,
    prompt: String,
    system: Option<String>,
) -> Result<ChatReply, String> {
    let root = state.data_root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        let config = resolve_config(&root)?;
        let text = complete_blocking(&config, system.as_deref(), &prompt)?;
        Ok::<ChatReply, String>(ChatReply {
            text,
            model: config.model,
        })
    })
    .await
    .map_err(|error| format!("对话线程失败：{error}"))?
}

/// 生图前创意策划：把模糊需求拆解成结构化视觉简报（JSON）。
#[tauri::command]
pub async fn plan_visual_brief(
    state: tauri::State<'_, crate::AppState>,
    prompt: String,
    memory_context: Option<String>,
    ref_names: Option<Vec<String>>,
) -> Result<VisualBrief, String> {
    let root = state.data_root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        let config = resolve_config(&root)?;
        let system = "你是资深视觉设计总监。请把用户的模糊创作需求转化为可直接用于 AI 生图的结构化方案，严格只输出 JSON（不要额外解释）：\
{\"refinedPrompt\":\"精炼后的中文或双语生图提示词（含主体、构图、光线、材质、留白）\",\"negativePrompt\":\"负向避坑词\",\"suggestedRatio\":\"1:1|3:2|2:3|16:9|3:4\",\"layoutNotes\":\"排版/留白建议\",\"variants\":[\"备选方向1\",\"备选方向2\"]}";
        let mut user_msg = format!("用户需求：{prompt}");
        if let Some(mem) = memory_context.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            user_msg.push_str(&format!("\n项目视觉规范记忆：{mem}"));
        }
        if let Some(refs) = ref_names.as_ref().filter(|r| !r.is_empty()) {
            user_msg.push_str(&format!("\n参考图：{}", refs.join("、")));
        }
        let mut messages = vec![
            serde_json::json!({ "role": "system", "content": system }),
            serde_json::json!({ "role": "user", "content": user_msg }),
        ];
        // 若用户需求很短，900 tokens 足够输出完整方案与变体
        let raw = post_chat_completion(&config, std::mem::take(&mut messages), 900)?;
        Ok::<VisualBrief, String>(parse_visual_brief(&raw, prompt.trim(), &config.model))
    })
    .await
    .map_err(|error| format!("策划线程失败：{error}"))?
}

/// 同步执行多模态视觉自检：供 Tauri Command 与 HTTP Bridge 共用。
pub fn critique_generated_image_sync(
    root: &std::path::Path,
    image_path: &str,
    goal: &str,
    brief_notes: Option<&str>,
) -> Result<VisionCritique, String> {
    let config = resolve_config(root)?;
    let system = "你是严格的视觉质量评审。请检查生成图片是否满足用户目标，重点排查：文字乱码/错字、人物肢体畸形、主体被裁切、构图失衡、风格偏离。\
严格只输出 JSON：{\"passed\":true或false,\"score\":0到100整数,\"issues\":[\"问题1\"],\"fixPrompt\":\"若不合格，给出可直接用于图生图局部/整体修正的中文指令；合格可为null\"}";
    let mut user_msg = format!("创作目标：{goal}");
    if let Some(notes) = brief_notes.map(str::trim).filter(|s| !s.is_empty()) {
        user_msg.push_str(&format!("\n设计要求：{notes}"));
    }
    let path = std::path::Path::new(image_path);
    let raw = complete_with_images_blocking(&config, Some(system), &user_msg, &[path], 700)?;
    parse_vision_critique(&raw, &config.model)
}

/// 生图后多模态视觉自检：对照目标检查文字、构图、比例与质量。
#[tauri::command]
pub async fn critique_generated_image(
    state: tauri::State<'_, crate::AppState>,
    image_path: String,
    goal: String,
    brief_notes: Option<String>,
) -> Result<VisionCritique, String> {
    let root = state.data_root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        critique_generated_image_sync(&root, &image_path, &goal, brief_notes.as_deref())
    })
    .await
    .map_err(|error| format!("自检线程失败：{error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::mpsc;

    fn config(url: &str) -> ChatConfig {
        ChatConfig {
            label: "测试对话".to_owned(),
            base_url: url.to_owned(),
            model: "chat-test".to_owned(),
            key: "sk-chat".to_owned(),
        }
    }

    fn fake_server(body: String) -> (String, mpsc::Receiver<Vec<u8>>) {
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
                if let Some(header_end) = buffer.windows(4).position(|window| window == b"\r\n\r\n")
                {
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
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            let _ = stream.write_all(head.as_bytes());
            let _ = stream.write_all(body.as_bytes());
            let _ = stream.flush();
            // 写完别立刻 drop：Windows 上带未读入站数据 close 会发 RST（已在两处夹具踩过）。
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
        (format!("http://{address}"), rx)
    }

    /// 错误服务：返回指定状态码与正文（验证「错误里带服务端原因」）。
    fn fake_error_server(status: &'static str, body: &'static str) -> String {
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
                if buffer.windows(4).any(|window| window == b"\r\n\r\n") {
                    break;
                }
            }
            let head = format!(
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            let _ = stream.write_all(head.as_bytes());
            let _ = stream.write_all(body.as_bytes());
            let _ = stream.flush();
            // 同其它夹具：写完 shutdown(Write) + 读到 EOF，避免 Windows RST。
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
        format!("http://{address}")
    }

    /// 401 要把服务端原话带出来：只报状态码用户没法自查（密钥过期/模型不存在/额度不足都是 4xx）。
    #[test]
    fn complete_surfaces_server_error_reason() {
        let url = fake_error_server(
            "401 Unauthorized",
            r#"{"error":{"message":"Invalid API key","type":"auth"}}"#,
        );
        let error = complete_blocking(&config(&url), None, "你好").expect_err("401 应当失败");
        assert!(error.contains("HTTP 401"), "{error}");
        assert!(
            error.contains("Invalid API key"),
            "必须带服务端原因：{error}"
        );

        let url2 = fake_error_server("500 Internal Server Error", "");
        let error2 = complete_blocking(&config(&url2), None, "你好").expect_err("500 应当失败");
        assert!(error2.contains("HTTP 500"), "{error2}");
    }

    #[test]
    fn complete_posts_messages_and_reads_reply() {
        let body = r#"{"choices":[{"message":{"content":"  {\"kind\":\"creative-short\"}  "}}]}"#
            .to_owned();
        let (url, received) = fake_server(body);
        let text = complete_blocking(&config(&url), Some("你是解析器"), "做 15 秒短片")
            .expect("应返回内容");
        assert_eq!(text, "{\"kind\":\"creative-short\"}", "应去掉首尾空白");
        let request = received.recv().expect("应收到请求");
        let as_text = String::from_utf8_lossy(&request).to_ascii_lowercase();
        assert!(as_text.starts_with("post /chat/completions"), "{as_text}");
        assert!(
            as_text.contains("authorization: bearer sk-chat"),
            "应带 Bearer"
        );
        assert!(as_text.contains("\"role\":\"system\""), "应带 system 消息");
        assert!(as_text.contains("做 15 秒短片"), "应带用户输入");
    }

    #[test]
    fn empty_prompt_and_empty_reply_are_rejected() {
        let cfg = config("http://127.0.0.1:9");
        assert!(
            complete_blocking(&cfg, None, "  ")
                .unwrap_err()
                .contains("没有要问的内容")
        );
        let (url, _received) =
            fake_server(r#"{"choices":[{"message":{"content":"   "}}]}"#.to_owned());
        assert!(
            complete_blocking(&config(&url), None, "你好")
                .unwrap_err()
                .contains("没有返回内容")
        );
    }

    #[test]
    fn non_loopback_http_is_refused() {
        let cfg = config("http://chat.example.com/v1");
        let error = complete_blocking(&cfg, None, "你好").unwrap_err();
        assert!(error.contains("HTTPS"), "{error}");
    }

    #[test]
    fn missing_chat_service_is_honest() {
        let root =
            std::env::temp_dir().join(format!("yuncai-chat-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&root).expect("temp root");
        let error = match resolve_config(&root) {
            Err(error) => error,
            Ok(_) => panic!("没有对话服务时不应解析成功"),
        };
        assert!(error.contains("模型中心"), "{error}");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn multimodal_completion_sends_image_url_and_parses_critique() {
        let img =
            std::env::temp_dir().join(format!("yuncai-vlm-{}.png", uuid::Uuid::new_v4().simple()));
        std::fs::write(&img, b"\x89PNG\r\n\x1a\nfake").expect("write png");

        let reply_json = r#"```json
{"passed":false,"score":62,"issues":["标题文字模糊"],"fixPrompt":"保持构图，重绘顶部标题文字使其清晰锐利"}
```"#;
        let body = serde_json::json!({
            "choices": [{ "message": { "content": reply_json } }]
        })
        .to_string();
        let (url, received) = fake_server(body);
        let raw = complete_with_images_blocking(
            &config(&url),
            Some("评审"),
            "检查海报",
            &[img.as_path()],
            700,
        )
        .expect("VLM 应返回内容");
        let _ = std::fs::remove_file(&img);

        let request = received.recv().expect("应收到请求");
        let as_text = String::from_utf8_lossy(&request);
        assert!(as_text.contains("\"type\":\"image_url\""), "{as_text}");
        assert!(as_text.contains("data:image/png;base64,"), "{as_text}");

        let critique = parse_vision_critique(&raw, "chat-test").expect("解析自检 JSON");
        assert!(!critique.passed);
        assert_eq!(critique.score, 62);
        assert_eq!(critique.issues, vec!["标题文字模糊"]);
        assert!(
            critique
                .fix_prompt
                .as_deref()
                .unwrap_or("")
                .contains("清晰锐利")
        );
    }

    #[test]
    fn parse_visual_brief_falls_back_cleanly_on_non_json() {
        let brief = parse_visual_brief("这是纯文本建议", "极简登录页", "chat-test");
        assert_eq!(brief.refined_prompt, "极简登录页");
        assert_eq!(brief.layout_notes.as_deref(), Some("这是纯文本建议"));
    }
}
