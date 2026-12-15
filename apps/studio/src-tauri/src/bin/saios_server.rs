//! 独立后端 RPC 服务入口（供浏览器 `http://localhost:5173/` 与自动化验证直接复用全套 Rust + DSH 能力）。

fn main() {
    let port = yuncai_studio_lib::http_bridge::default_port();
    if let Err(err) = yuncai_studio_lib::http_bridge::run_server_blocking(port) {
        eprintln!("[saios-server] fatal: {err}");
        std::process::exit(1);
    }
}
