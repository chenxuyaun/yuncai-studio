//! 云章模型网关：本地模型配置 + OpenAI 兼容端点 + 写作参考知识库。
//!
//! 只绑 127.0.0.1，配置页在 `/`，写作页在 `/write`。

mod api;
mod config;
mod kb;
mod responses;
mod secrets;
mod upstream;
mod util;

use std::net::SocketAddr;
use std::sync::OnceLock;

use axum::response::Html;
use axum::routing::{get, post};
use axum::Router;

static PORT: OnceLock<u16> = OnceLock::new();

pub fn current_port() -> u16 {
    *PORT.get().unwrap_or(&8799)
}

async fn index_page() -> Html<&'static str> {
    Html(include_str!("../ui/index.html"))
}

async fn write_page() -> Html<&'static str> {
    Html(include_str!("../ui/write.html"))
}

#[tokio::main]
async fn main() {
    let port: u16 = std::env::var("YC_GATEWAY_PORT")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(8799);
    let _ = PORT.set(port);

    let state = std::sync::Arc::new(config::AppState::new());

    let app = Router::new()
        .route("/", get(index_page))
        .route("/write", get(write_page))
        .route("/v1/models", get(api::models))
        .route("/v1/chat/completions", post(api::chat_completions))
        .route("/v1/embeddings", post(api::embeddings))
        .route("/v1/responses", post(api::responses_api))
        .route("/api/state", get(api::admin_state))
        .route("/api/providers/save", post(api::admin_save_provider))
        .route("/api/providers/delete", post(api::admin_delete_provider))
        .route("/api/providers/default", post(api::admin_set_default))
        .route("/api/providers/test", post(api::admin_test_provider))
        .route("/api/kb/save", post(api::admin_save_kb))
        .route("/api/kb/rebuild", post(api::admin_rebuild_kb))
        .route("/api/kb/search", post(api::admin_search_kb))
        .route("/api/token/reset", post(api::admin_reset_token))
        .with_state(state);

    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .unwrap_or_else(|e| panic!("端口 {port} 绑定失败：{e}"));
    println!("云章模型网关已启动");
    println!("  配置页: http://127.0.0.1:{port}/");
    println!("  写作页: http://127.0.0.1:{port}/write");
    println!("  OpenAI 兼容入口: http://127.0.0.1:{port}/v1 （Bearer 令牌见配置页）");
    axum::serve(listener, app).await.unwrap();
}
