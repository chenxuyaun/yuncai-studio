//! HTTP 层：/v1 兼容端点 + 配置/知识库管理 API。

use std::sync::Arc;

use axum::Json;
use axum::body::Body;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use base64::Engine;
use futures_util::StreamExt;
use serde_json::{Value, json};
use tokio_stream::wrappers::ReceiverStream;

use crate::config::{AppState, KbConfig, Provider};
use crate::upstream::{UpstreamError, error_from_response, post_json};

pub type SharedState = Arc<AppState>;

fn error_response(status: StatusCode, message: impl Into<String>) -> Response {
    (
        status,
        Json(json!({ "error": { "message": message.into(), "type": "gateway_error" } })),
    )
        .into_response()
}

fn openai_error(err: UpstreamError) -> Response {
    let status = StatusCode::from_u16(err.http_status()).unwrap_or(StatusCode::BAD_GATEWAY);
    (status, Json(err.to_openai_body())).into_response()
}

fn check_bearer(state: &AppState, headers: &HeaderMap) -> Result<(), Response> {
    let provided = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(|v| v.trim().to_owned());
    match provided {
        Some(token) if token == state.gateway_token => Ok(()),
        _ => Err(error_response(
            StatusCode::UNAUTHORIZED,
            "网关令牌不正确：请在配置页复制 Bearer 令牌",
        )),
    }
}

fn resolve_chat_provider(
    state: &AppState,
    requested_model: Option<&str>,
) -> Result<(Provider, Option<String>), String> {
    let store = state.store.lock().unwrap_or_else(|e| e.into_inner());
    let provider = if let Some(model) = requested_model.filter(|m| !m.is_empty()) {
        store
            .providers()
            .iter()
            .find(|p| p.model == model && p.kind_normalized() == "chat")
            .or_else(|| store.providers().iter().find(|p| p.model == model))
            .or_else(|| store.default_chat())
    } else {
        store.default_chat()
    }
    .cloned()
    .ok_or_else(|| "还没有配置 chat 模型服务：先打开配置页添加".to_owned())?;
    let key = crate::secrets::load_model_key(&provider.id);
    Ok((provider, key))
}

fn resolve_embedding_provider(
    state: &AppState,
    requested_model: Option<&str>,
) -> Result<(Provider, Option<String>), String> {
    let store = state.store.lock().unwrap_or_else(|e| e.into_inner());
    let provider = if let Some(model) = requested_model.filter(|m| !m.is_empty()) {
        store
            .providers()
            .iter()
            .find(|p| p.model == model && p.kind_normalized() == "embedding")
            .or_else(|| store.providers().iter().find(|p| p.model == model))
            .or_else(|| store.default_embedding())
    } else {
        store.default_embedding()
    }
    .cloned()
    .ok_or_else(|| "还没有配置 embedding 模型服务".to_owned())?;
    let key = crate::secrets::load_model_key(&provider.id);
    Ok((provider, key))
}

async fn load_kb_index(state: &AppState) -> Option<Arc<crate::kb::Index>> {
    {
        let cache = state.kb_index.read().await;
        if let Some(index) = cache.as_ref() {
            return Some(index.clone());
        }
    }
    let root = state
        .store
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .root()
        .to_path_buf();
    let loaded = tokio::task::spawn_blocking(move || crate::kb::load_index(&root))
        .await
        .ok()
        .flatten()
        .map(Arc::new);
    if let Some(index) = &loaded {
        let mut cache = state.kb_index.write().await;
        *cache = Some(index.clone());
    }
    loaded
}

/// 取最近几轮对话文本作为检索 query。
fn reference_query(messages: &[Value]) -> String {
    let mut parts = Vec::new();
    for message in messages.iter().rev().take(3) {
        let role = message.get("role").and_then(|v| v.as_str()).unwrap_or("");
        if role == "system" {
            continue;
        }
        if let Some(content) = message.get("content").and_then(|v| v.as_str()) {
            parts.push(content.chars().take(400).collect::<String>());
        }
    }
    parts.join("\n")
}

pub async fn chat_completions(
    State(state): State<SharedState>,
    headers: HeaderMap,
    Json(mut body): Json<Value>,
) -> Response {
    if let Err(resp) = check_bearer(&state, &headers) {
        return resp;
    }
    let requested_model = body
        .get("model")
        .and_then(|v| v.as_str())
        .map(|s| s.to_owned());
    let (provider, key) = match resolve_chat_provider(&state, requested_model.as_deref()) {
        Ok(pair) => pair,
        Err(message) => return error_response(StatusCode::BAD_REQUEST, message),
    };

    let reference_on = headers
        .get("x-reference")
        .and_then(|v| v.to_str().ok())
        .map(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "on" | "1" | "true"))
        .unwrap_or(false);

    let mut references_header: Option<String> = None;
    if reference_on {
        if let Some(index) = load_kb_index(&state).await {
            let messages = body
                .get("messages")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let query = reference_query(&messages);
            if !query.trim().is_empty() {
                let hits = index.search(&query, 5);
                if !hits.is_empty() {
                    let mut block = String::from(
                        "以下是从作者知识库检索到的参考材料，写作时参考其写法、氛围与设定，不要照抄原文：\n",
                    );
                    let mut refs_meta = Vec::new();
                    for (n, (idx, _score)) in hits.iter().enumerate() {
                        let chunk = &index.file.chunks[*idx];
                        block.push_str(&format!(
                            "\n[{}] 来源：{} · {}\n{}\n",
                            n + 1,
                            chunk.source,
                            chunk.title,
                            chunk.text.chars().take(500).collect::<String>()
                        ));
                        refs_meta.push(json!({
                            "n": n + 1,
                            "source": chunk.source,
                            "title": chunk.title,
                            "snippet": chunk.text.chars().take(160).collect::<String>(),
                        }));
                    }
                    if let Some(messages) = body.get_mut("messages").and_then(|v| v.as_array_mut())
                    {
                        let has_system = messages
                            .first()
                            .and_then(|m| m.get("role"))
                            .and_then(|r| r.as_str())
                            == Some("system");
                        if has_system {
                            if let Some(content) = messages[0]
                                .get_mut("content")
                                .and_then(|v| v.as_str())
                                .map(|s| s.to_owned())
                            {
                                messages[0]["content"] = json!(format!("{content}\n\n{block}"));
                            }
                        } else {
                            messages.insert(0, json!({ "role": "system", "content": block }));
                        }
                    }
                    references_header = Some(
                        base64::engine::general_purpose::URL_SAFE_NO_PAD
                            .encode(serde_json::to_vec(&refs_meta).unwrap_or_default()),
                    );
                }
            }
        }
    }

    if body
        .get("model")
        .and_then(|v| v.as_str())
        .map(|m| m.is_empty())
        .unwrap_or(true)
    {
        body["model"] = json!(provider.model);
    }
    let stream = body
        .get("stream")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    let resp = match post_json(
        &state.client,
        &provider,
        key.as_deref(),
        "chat/completions",
        &body,
    )
    .await
    {
        Ok(resp) => resp,
        Err(err) => return openai_error(err),
    };
    if !resp.status().is_success() {
        return openai_error(error_from_response(resp).await);
    }

    let status = resp.status();
    let content_type = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/json")
        .to_owned();

    let mut response = if stream {
        let body_stream = resp.bytes_stream();
        Response::new(Body::from_stream(body_stream))
    } else {
        match resp.bytes().await {
            Ok(bytes) => Response::new(Body::from(bytes)),
            Err(e) => {
                return error_response(StatusCode::BAD_GATEWAY, format!("读取上游响应失败：{e}"));
            }
        }
    };
    *response.status_mut() = status;
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        header::HeaderValue::from_str(&content_type)
            .unwrap_or(header::HeaderValue::from_static("application/json")),
    );
    if let Some(encoded) = references_header {
        if let Ok(value) = header::HeaderValue::from_str(&encoded) {
            response.headers_mut().insert("x-references-b64", value);
        }
    }
    response
}

pub async fn embeddings(
    State(state): State<SharedState>,
    headers: HeaderMap,
    Json(mut body): Json<Value>,
) -> Response {
    if let Err(resp) = check_bearer(&state, &headers) {
        return resp;
    }
    let requested_model = body
        .get("model")
        .and_then(|v| v.as_str())
        .map(|s| s.to_owned());
    let (provider, key) = match resolve_embedding_provider(&state, requested_model.as_deref()) {
        Ok(pair) => pair,
        Err(message) => return error_response(StatusCode::BAD_REQUEST, message),
    };
    if body
        .get("model")
        .and_then(|v| v.as_str())
        .map(|m| m.is_empty())
        .unwrap_or(true)
    {
        body["model"] = json!(provider.model);
    }
    let resp = match post_json(
        &state.client,
        &provider,
        key.as_deref(),
        "embeddings",
        &body,
    )
    .await
    {
        Ok(resp) => resp,
        Err(err) => return openai_error(err),
    };
    if !resp.status().is_success() {
        return openai_error(error_from_response(resp).await);
    }
    match resp.bytes().await {
        Ok(bytes) => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(bytes))
            .unwrap_or_else(|_| error_response(StatusCode::INTERNAL_SERVER_ERROR, "构造响应失败")),
        Err(e) => error_response(StatusCode::BAD_GATEWAY, format!("读取上游响应失败：{e}")),
    }
}

pub async fn responses_api(
    State(state): State<SharedState>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    if let Err(resp) = check_bearer(&state, &headers) {
        return resp;
    }
    let requested_model = body
        .get("model")
        .and_then(|v| v.as_str())
        .map(|s| s.to_owned());
    let (provider, key) = match resolve_chat_provider(&state, requested_model.as_deref()) {
        Ok(pair) => pair,
        Err(message) => return error_response(StatusCode::BAD_REQUEST, message),
    };
    let messages = crate::responses::responses_input_to_messages(
        body.get("input").unwrap_or(&Value::Null),
        body.get("instructions").and_then(|v| v.as_str()),
    );
    if messages.is_empty() {
        return error_response(StatusCode::BAD_REQUEST, "input 不能为空");
    }
    let model = body
        .get("model")
        .and_then(|v| v.as_str())
        .filter(|m| !m.is_empty())
        .unwrap_or(&provider.model)
        .to_owned();
    let stream = body
        .get("stream")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let chat_body = json!({
        "model": model,
        "messages": messages,
        "stream": stream,
    });

    let resp = match post_json(
        &state.client,
        &provider,
        key.as_deref(),
        "chat/completions",
        &chat_body,
    )
    .await
    {
        Ok(resp) => resp,
        Err(err) => return openai_error(err),
    };
    if !resp.status().is_success() {
        return openai_error(error_from_response(resp).await);
    }

    if !stream {
        let value: Value = match resp.json().await {
            Ok(value) => value,
            Err(e) => {
                return error_response(StatusCode::BAD_GATEWAY, format!("上游响应解析失败：{e}"));
            }
        };
        return Json(crate::responses::chat_to_response(&value, &model)).into_response();
    }

    // 流式：把 chat SSE 增量翻译成 Responses 事件。
    let (tx, rx) = tokio::sync::mpsc::channel::<Result<String, std::convert::Infallible>>(32);
    let model_for_task = model.clone();
    tokio::spawn(async move {
        let _ = tx
            .send(Ok(crate::responses::response_created_event(
                &model_for_task,
            )))
            .await;
        let mut upstream = resp.bytes_stream();
        let mut buffer = String::new();
        let mut full_text = String::new();
        while let Some(chunk) = upstream.next().await {
            let Ok(bytes) = chunk else { break };
            buffer.push_str(&String::from_utf8_lossy(&bytes));
            while let Some(pos) = buffer.find('\n') {
                let line = buffer[..pos].trim_end_matches('\r').to_owned();
                buffer.drain(..=pos);
                let Some(data) = line.strip_prefix("data:") else {
                    continue;
                };
                let data = data.trim();
                if data.is_empty() || data == "[DONE]" {
                    continue;
                }
                let Ok(value) = serde_json::from_str::<Value>(data) else {
                    continue;
                };
                let delta = value
                    .pointer("/choices/0/delta/content")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                if delta.is_empty() {
                    continue;
                }
                full_text.push_str(delta);
                let _ = tx
                    .send(Ok(crate::responses::response_text_delta_event(delta)))
                    .await;
            }
        }
        let _ = tx
            .send(Ok(crate::responses::response_completed_event(
                &full_text,
                &model_for_task,
            )))
            .await;
    });
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/event-stream")
        .header(header::CACHE_CONTROL, "no-cache")
        .body(Body::from_stream(ReceiverStream::new(rx)))
        .unwrap_or_else(|_| error_response(StatusCode::INTERNAL_SERVER_ERROR, "构造流式响应失败"))
}

pub async fn models(State(state): State<SharedState>, headers: HeaderMap) -> Response {
    if let Err(resp) = check_bearer(&state, &headers) {
        return resp;
    }
    let store = state.store.lock().unwrap_or_else(|e| e.into_inner());
    let data: Vec<Value> = store
        .providers()
        .iter()
        .filter(|p| matches!(p.kind_normalized(), "chat" | "embedding"))
        .map(|p| {
            json!({
                "id": p.model,
                "object": "model",
                "created": 0,
                "owned_by": if p.name.is_empty() { "yuncai-gateway" } else { &p.name },
            })
        })
        .collect();
    Json(json!({ "object": "list", "data": data })).into_response()
}

// ── 配置页管理 API（仅本机、只接受 application/json）──────────────────────

pub async fn admin_state(State(state): State<SharedState>) -> Response {
    let store = state.store.lock().unwrap_or_else(|e| e.into_inner());
    let mut view = store.view();
    view["gateway"] = json!({
        "baseUrl": format!("http://127.0.0.1:{}/v1", crate::current_port()),
        "token": state.gateway_token,
        "pageUrl": format!("http://127.0.0.1:{}/", crate::current_port()),
        "writeUrl": format!("http://127.0.0.1:{}/write", crate::current_port()),
    });
    let index_meta = {
        let path = crate::kb::index_path(store.root());
        std::fs::metadata(&path).ok().map(|meta| {
            json!({
                "exists": true,
                "bytes": meta.len(),
                "mtime": meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs()),
            })
        })
    };
    view["kbIndex"] = index_meta.unwrap_or_else(|| json!({ "exists": false }));
    Json(view).into_response()
}

pub async fn admin_save_provider(
    State(state): State<SharedState>,
    Json(body): Json<Value>,
) -> Response {
    let result = {
        let mut store = state.store.lock().unwrap_or_else(|e| e.into_inner());
        store.save_provider(
            body.get("id")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(|s| s.to_owned()),
            body.get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_owned(),
            body.get("baseUrl")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_owned(),
            body.get("model")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_owned(),
            body.get("kind")
                .and_then(|v| v.as_str())
                .unwrap_or("chat")
                .to_owned(),
            body.get("key")
                .and_then(|v| v.as_str())
                .map(|s| s.to_owned()),
            body.get("makeDefault")
                .and_then(|v| v.as_bool())
                .unwrap_or(false),
        )
    };
    match result {
        Ok(provider) => Json(json!({ "ok": true, "id": provider.id })).into_response(),
        Err(message) => error_response(StatusCode::BAD_REQUEST, message),
    }
}

pub async fn admin_delete_provider(
    State(state): State<SharedState>,
    Json(body): Json<Value>,
) -> Response {
    let result = {
        let mut store = state.store.lock().unwrap_or_else(|e| e.into_inner());
        store.delete_provider(body.get("id").and_then(|v| v.as_str()).unwrap_or(""))
    };
    match result {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(message) => error_response(StatusCode::BAD_REQUEST, message),
    }
}

pub async fn admin_set_default(
    State(state): State<SharedState>,
    Json(body): Json<Value>,
) -> Response {
    let result = {
        let mut store = state.store.lock().unwrap_or_else(|e| e.into_inner());
        store.set_default(body.get("id").and_then(|v| v.as_str()).unwrap_or(""))
    };
    match result {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(message) => error_response(StatusCode::BAD_REQUEST, message),
    }
}

pub async fn admin_test_provider(
    State(state): State<SharedState>,
    Json(body): Json<Value>,
) -> Response {
    let id = body
        .get("id")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_owned();
    let provider = {
        let store = state.store.lock().unwrap_or_else(|e| e.into_inner());
        store.providers().iter().find(|p| p.id == id).cloned()
    };
    let Some(provider) = provider else {
        return error_response(StatusCode::NOT_FOUND, "未找到该服务");
    };
    let key = crate::secrets::load_model_key(&provider.id);
    let url = format!("{}/models", provider.base_url.trim_end_matches('/'));
    let mut req = state.client.get(&url);
    if let Some(key) = key.filter(|k| !k.is_empty()) {
        req = req.bearer_auth(key);
    }
    match req.send().await {
        Ok(resp) => {
            let status = resp.status().as_u16();
            let text = resp.text().await.unwrap_or_default();
            let models: Vec<String> = serde_json::from_str::<Value>(&text)
                .ok()
                .and_then(|v| v.get("data").and_then(|d| d.as_array()).cloned())
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| {
                            item.get("id")
                                .and_then(|v| v.as_str())
                                .map(|s| s.to_owned())
                        })
                        .take(8)
                        .collect()
                })
                .unwrap_or_default();
            Json(json!({ "ok": (200..300).contains(&status), "status": status, "models": models }))
                .into_response()
        }
        Err(e) => {
            Json(json!({ "ok": false, "status": 0, "error": format!("{e}") })).into_response()
        }
    }
}

pub async fn admin_save_kb(State(state): State<SharedState>, Json(body): Json<Value>) -> Response {
    let kb = KbConfig {
        doc_dirs: body
            .get("docDirs")
            .and_then(|v| v.as_array())
            .map(|items| {
                items
                    .iter()
                    .filter_map(|v| v.as_str().map(|s| s.to_owned()))
                    .collect()
            })
            .unwrap_or_default(),
        corpus_jsonl: body
            .get("corpusJsonl")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_owned(),
        include_works: body
            .get("includeWorks")
            .and_then(|v| v.as_bool())
            .unwrap_or(true),
    };
    let result = {
        let mut store = state.store.lock().unwrap_or_else(|e| e.into_inner());
        store.set_kb(kb)
    };
    match result {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(message) => error_response(StatusCode::BAD_REQUEST, message),
    }
}

pub async fn admin_rebuild_kb(State(state): State<SharedState>) -> Response {
    let (root, config) = {
        let store = state.store.lock().unwrap_or_else(|e| e.into_inner());
        (store.root().to_path_buf(), store.kb().clone())
    };
    let result = tokio::task::spawn_blocking(move || {
        let (index, report) = crate::kb::build_index(&root, &config);
        crate::kb::save_index(&root, &index).map(|_| (report, Arc::new(index)))
    })
    .await;
    match result {
        Ok(Ok((report, index))) => {
            *state.kb_index.write().await = Some(index);
            Json(json!({
                "ok": true,
                "chunks": report.chunks,
                "sourceCounts": report.source_counts,
                "log": report.log,
            }))
            .into_response()
        }
        Ok(Err(message)) => error_response(StatusCode::INTERNAL_SERVER_ERROR, message),
        Err(e) => error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("重建索引任务失败：{e}"),
        ),
    }
}

pub async fn admin_search_kb(
    State(state): State<SharedState>,
    Json(body): Json<Value>,
) -> Response {
    let query = body
        .get("query")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_owned();
    let k = body.get("k").and_then(|v| v.as_u64()).unwrap_or(5) as usize;
    let Some(index) = load_kb_index(&state).await else {
        return error_response(
            StatusCode::BAD_REQUEST,
            "知识库索引不存在：先点「重建索引」",
        );
    };
    let hits = index.search(&query, k);
    let items: Vec<Value> = hits
        .iter()
        .map(|(idx, score)| {
            let chunk = &index.file.chunks[*idx];
            json!({
                "score": score,
                "source": chunk.source,
                "title": chunk.title,
                "text": chunk.text.chars().take(300).collect::<String>(),
            })
        })
        .collect();
    Json(json!({ "items": items })).into_response()
}

pub async fn admin_reset_token(State(_state): State<SharedState>) -> Response {
    let (token, result) = crate::secrets::reset_gateway_token();
    match result {
        Ok(()) => {
            // state 里的令牌是一次性快照，重置后需要重启生效；这里明确告知。
            Json(json!({
                "ok": true,
                "token": token,
                "note": "已写入系统凭据库；重启网关后新令牌生效",
            }))
            .into_response()
        }
        Err(message) => error_response(StatusCode::INTERNAL_SERVER_ERROR, message),
    }
}
