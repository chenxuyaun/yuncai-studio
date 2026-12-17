//! Responses API ⇄ Chat Completions 形状互转。

use serde_json::{Value, json};

/// 把 /v1/responses 的 input 转成 Chat 的 messages。
pub fn responses_input_to_messages(input: &Value, instructions: Option<&str>) -> Vec<Value> {
    let mut messages = Vec::new();
    if let Some(system) = instructions.filter(|s| !s.trim().is_empty()) {
        messages.push(json!({ "role": "system", "content": system }));
    }
    match input {
        Value::String(text) => messages.push(json!({ "role": "user", "content": text })),
        Value::Array(items) => {
            for item in items {
                // 字符串数组 → 依次当作用户消息
                if let Some(text) = item.as_str() {
                    messages.push(json!({ "role": "user", "content": text }));
                    continue;
                }
                let role = item.get("role").and_then(|v| v.as_str()).unwrap_or("user");
                let content = item.get("content");
                let mapped = match content {
                    Some(Value::String(text)) => Value::String(text.clone()),
                    Some(Value::Array(parts)) => {
                        let texts: Vec<String> = parts
                            .iter()
                            .filter_map(|part| {
                                let kind = part.get("type").and_then(|v| v.as_str()).unwrap_or("");
                                if kind == "input_text" || kind == "text" || kind == "output_text" {
                                    part.get("text")
                                        .and_then(|v| v.as_str())
                                        .map(|s| s.to_owned())
                                } else {
                                    None
                                }
                            })
                            .collect();
                        Value::String(texts.join("\n"))
                    }
                    Some(other) => other.clone(),
                    None => Value::String(String::new()),
                };
                messages.push(json!({ "role": role, "content": mapped }));
            }
        }
        _ => {}
    }
    messages
}

/// 非流式：Chat 响应 → Responses 响应体。
pub fn chat_to_response(chat: &Value, model: &str) -> Value {
    let text = chat
        .pointer("/choices/0/message/content")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let usage = chat.get("usage").cloned().unwrap_or_else(|| json!({}));
    let input_tokens = usage
        .get("prompt_tokens")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let output_tokens = usage
        .get("completion_tokens")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    json!({
        "id": format!("resp_{}", uuid::Uuid::new_v4().simple()),
        "object": "response",
        "created_at": now_secs(),
        "status": "completed",
        "model": model,
        "output": [{
            "id": format!("msg_{}", uuid::Uuid::new_v4().simple()),
            "type": "message",
            "role": "assistant",
            "status": "completed",
            "content": [{ "type": "output_text", "text": text, "annotations": [] }]
        }],
        "output_text": text,
        "usage": {
            "input_tokens": input_tokens,
            "output_tokens": output_tokens,
            "total_tokens": input_tokens + output_tokens
        }
    })
}

/// 流式 SSE 事件行（Responses 形状）。
pub fn sse_event(event: &str, data: &Value) -> String {
    format!("event: {event}\ndata: {data}\n\n")
}

pub fn response_created_event(model: &str) -> String {
    sse_event(
        "response.created",
        &json!({
            "type": "response.created",
            "response": {
                "id": format!("resp_{}", uuid::Uuid::new_v4().simple()),
                "object": "response",
                "status": "in_progress",
                "model": model
            }
        }),
    )
}

pub fn response_text_delta_event(delta: &str) -> String {
    sse_event(
        "response.output_text.delta",
        &json!({ "type": "response.output_text.delta", "delta": delta }),
    )
}

pub fn response_completed_event(full_text: &str, model: &str) -> String {
    sse_event(
        "response.completed",
        &json!({
            "type": "response.completed",
            "response": {
                "id": format!("resp_{}", uuid::Uuid::new_v4().simple()),
                "object": "response",
                "status": "completed",
                "model": model,
                "output": [{
                    "type": "message",
                    "role": "assistant",
                    "content": [{ "type": "output_text", "text": full_text }]
                }],
                "output_text": full_text
            }
        }),
    )
}

pub fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_string_input_with_instructions() {
        let msgs = responses_input_to_messages(&json!("写个开头"), Some("你是写作助手"));
        assert_eq!(msgs.len(), 2);
        assert_eq!(msgs[0]["role"], "system");
        assert_eq!(msgs[1]["content"], "写个开头");
    }

    #[test]
    fn maps_message_array_and_content_parts() {
        let input = json!([
            { "role": "user", "content": [{"type": "input_text", "text": "第一段"}, {"type": "input_text", "text": "第二段"}] }
        ]);
        let msgs = responses_input_to_messages(&input, None);
        assert_eq!(msgs.len(), 1);
        assert_eq!(msgs[0]["content"], "第一段\n第二段");
    }

    #[test]
    fn wraps_chat_completion_as_response() {
        let chat = json!({
            "choices": [{"message": {"content": "你好"}}],
            "usage": {"prompt_tokens": 3, "completion_tokens": 5}
        });
        let resp = chat_to_response(&chat, "test-model");
        assert_eq!(resp["object"], "response");
        assert_eq!(resp["output_text"], "你好");
        assert_eq!(resp["usage"]["total_tokens"], 8);
    }
}
