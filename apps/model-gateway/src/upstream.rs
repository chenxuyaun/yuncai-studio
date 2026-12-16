//! 上游转发：chat（流式/非流式）、embeddings、错误归一。

use serde_json::Value;

use crate::config::Provider;

#[derive(Debug)]
pub enum UpstreamError {
    /// 上游返回非 2xx（已尽量带上游错误文本）。
    Status(u16, String),
    /// 网络/构造类错误。
    Transport(String),
}

impl UpstreamError {
    pub fn to_openai_body(&self) -> Value {
        match self {
            Self::Status(code, detail) => serde_json::json!({
                "error": {
                    "message": detail,
                    "type": if *code == 401 || *code == 403 { "authentication_error" } else { "upstream_error" },
                    "code": code.to_string(),
                }
            }),
            Self::Transport(detail) => serde_json::json!({
                "error": { "message": detail, "type": "upstream_unreachable", "code": "unreachable" }
            }),
        }
    }

    pub fn http_status(&self) -> u16 {
        match self {
            Self::Status(code, _) => *code,
            Self::Transport(_) => 502,
        }
    }
}

fn join_url(base: &str, path: &str) -> String {
    format!(
        "{}/{}",
        base.trim_end_matches('/'),
        path.trim_start_matches('/')
    )
}

pub async fn post_json(
    client: &reqwest::Client,
    provider: &Provider,
    key: Option<&str>,
    path: &str,
    body: &Value,
) -> Result<reqwest::Response, UpstreamError> {
    let url = join_url(&provider.base_url, path);
    let mut req = client.post(&url).json(body);
    if let Some(key) = key.filter(|k| !k.is_empty()) {
        req = req.bearer_auth(key);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| UpstreamError::Transport(format!("请求上游失败（{url}）：{e}")))?;
    Ok(resp)
}

pub async fn error_from_response(resp: reqwest::Response) -> UpstreamError {
    let status = resp.status().as_u16();
    let text = resp.text().await.unwrap_or_default();
    let detail = if text.trim().is_empty() {
        format!("上游返回 HTTP {status}")
    } else {
        // 上游通常是 OpenAI 错误体，尽量抽出 message。
        let parsed = serde_json::from_str::<Value>(&text).ok();
        parsed
            .as_ref()
            .and_then(|v| v.pointer("/error/message").and_then(|m| m.as_str()))
            .map(|m| format!("上游 HTTP {status}：{m}"))
            .unwrap_or_else(|| {
                format!(
                    "上游 HTTP {status}：{}",
                    text.chars().take(500).collect::<String>()
                )
            })
    };
    UpstreamError::Status(status, detail)
}

#[cfg(test)]
mod tests {
    use super::{UpstreamError, join_url};

    #[test]
    fn url_join_handles_slashes() {
        assert_eq!(
            join_url("http://127.0.0.1:1/v1/", "chat/completions"),
            "http://127.0.0.1:1/v1/chat/completions"
        );
        assert_eq!(
            join_url("https://api.x.com/v1", "/embeddings"),
            "https://api.x.com/v1/embeddings"
        );
    }

    #[test]
    fn error_body_maps_auth_vs_upstream() {
        let body = UpstreamError::Status(401, "bad key".into()).to_openai_body();
        assert_eq!(body["error"]["type"], "authentication_error");
        let body = UpstreamError::Transport("down".into()).to_openai_body();
        assert_eq!(body["error"]["type"], "upstream_unreachable");
    }
}
