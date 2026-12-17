//! 本地回环 HTTP RPC 与静态资产桥接服务（`127.0.0.1:8796`）。
//!
//! 让云章前端无论运行在 Tauri WebView 还是浏览器开发/预览模式（`http://localhost:5173/`），
//! 都能调用**同一份 Rust + DSH 后端逻辑与本地持久化账本**，不维护两套后端。
//!
//! 安全边界：
//! - 仅绑定 `127.0.0.1` 回环地址；
//! - 带 `Origin` 时做**精确解析**（scheme://host[:port]），只放行回环主机；
//!   `http://tauri.localhost.example.com` 这类前缀撞车会被拒（Q1）；
//! - RPC 需要启动时生成的随机令牌（`/api/saios/health` 免令牌但只吐服务状态），
//!   令牌写入 `<data_root>/saios/.rpc-token`，仅回环进程可读 —— 浏览器开发模式由
//!   Vite 代理转发时带 `X-Yuncai-Token` 头（Q1）；
//! - `/api/saios/asset` 仅放行 `<data_root>/{assets,videos,thumbs,music-exports,comic-exports}` 与
//!   `~/.dsh/dsh-imagegen/images` 中**扩展名属于图片/音视频**的文件；工程元数据、
//!   账本、服务配置与鉴权材料（`<data_root>/saios/*`）一律不可通过媒体入口读取。
//!   内的常规文件，拒绝路径穿越与任意磁盘读；
//! - 与 Tauri 命令一样，永不向响应体吐出任何 API 密钥或令牌。

use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{Value, json};

use crate::{
    dsh_bridge, engine, harness, models, provider, provider_mode, resources, saios_store,
    video_tools, voice,
};

const MAX_RPC_BODY_BYTES: usize = 8 * 1024 * 1024;
/// 单张图片 20 MB 上限，Base64 后约 26.7 MB；只为两个图片上传入口放宽到这里。
const MAX_IMAGE_UPLOAD_BODY_BYTES: usize = 32 * 1024 * 1024;
const DEFAULT_PORT: u16 = 8796;

fn max_body_bytes_for(path: &str) -> usize {
    if path.ends_with("/upload_image_base64")
        || path.ends_with("/design_asset_import_base64")
        || path.ends_with("/save_export_file")
        || path.ends_with("/save_export_bundle")
    {
        MAX_IMAGE_UPLOAD_BODY_BYTES
    } else {
        MAX_RPC_BODY_BYTES
    }
}

pub struct ServerContext {
    pub app: crate::AppState,
    pub engine: Arc<harness_rs::core::Engine>,
    pub gateway: harness::GatewayService,
}

impl ServerContext {
    pub fn initialize() -> Result<Arc<Self>, String> {
        crate::jev::inject_key();
        let app = crate::AppState::new();
        // 与桌面端同一数据根时只能有一个执行者：后到者必须在监听端口前明确失败。
        if let Some(conflict) = app.executor_conflict() {
            return Err(conflict.to_owned());
        }
        let engine = engine::standalone_engine()?;
        let gateway = harness::GatewayService::new();
        Ok(Arc::new(Self {
            app,
            engine,
            gateway,
        }))
    }
}

pub fn default_port() -> u16 {
    std::env::var("YC_SAIOS_PORT")
        .ok()
        .and_then(|s| s.trim().parse().ok())
        .filter(|&p| p > 0)
        .unwrap_or(DEFAULT_PORT)
}

/// 令牌落盘路径：`<data_root>/saios/.rpc-token`（仅本机回环进程可读）。
fn rpc_token_path() -> Option<PathBuf> {
    let root = yz_kernel::default_data_root();
    Some(crate::dsh_bridge::saios_dir(&root).join(".rpc-token"))
}

/// 启动时把当前进程的令牌写到磁盘（覆盖旧进程的）。
/// 失败只影响浏览器开发模式（拿不到令牌），桌面端走 Tauri invoke 不受影响，如实打日志。
fn persist_rpc_token() {
    let Some(path) = rpc_token_path() else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Err(err) = crate::write_text_atomic(&path, &format!("{}\n", rpc_token())) {
        eprintln!("[saios-server] 无法写入 RPC 令牌文件：{err}");
    }
}

const HTTP_WORKER_STACK_BYTES: usize = 8 * 1024 * 1024;

pub fn run_server_blocking(port: u16) -> Result<(), String> {
    let ctx = ServerContext::initialize()?;
    persist_rpc_token();
    let addr = format!("127.0.0.1:{port}");
    let listener = TcpListener::bind(&addr).map_err(|e| format!("绑定 {addr} 失败：{e}"))?;
    eprintln!("[saios-server] listening on http://{addr}");

    for incoming in listener.incoming() {
        let Ok(stream) = incoming else {
            continue;
        };
        let ctx_ref = Arc::clone(&ctx);
        if let Err(err) = std::thread::Builder::new()
            .name("saios-http-worker".into())
            .stack_size(HTTP_WORKER_STACK_BYTES)
            .spawn(move || {
                let _ = handle_connection(stream, &ctx_ref);
            })
        {
            eprintln!("[saios-server] 创建请求处理线程失败：{err}");
        }
    }
    Ok(())
}

fn is_loopback_origin(origin: &str) -> bool {
    let trimmed = origin.trim();
    if trimmed.is_empty() {
        return true;
    }
    // 精确解析（Q1）：scheme://host[:port]，不再做 starts_with 前缀撞车。
    // 接受：http(s)://localhost[:*]、http(s)://127.0.0.1[:*]、http(s)://[::1][:*]、tauri://*。
    let Some((scheme, rest)) = trimmed.split_once("://") else {
        return false;
    };
    let scheme = scheme.to_ascii_lowercase();
    let rest_lower = rest.to_ascii_lowercase();
    match scheme.as_str() {
        "tauri" => true, // Tauri 自定义协议本身只能由本应用产生
        "http" | "https" => {
            // 去掉端口与路径：host 部分以第一个 '/'、'?'、':'（非 IPv6 括号内）截止。
            let host = match rest_lower.find(['/', '?']) {
                Some(idx) => &rest_lower[..idx],
                None => &rest_lower,
            };
            let host = strip_port(host);
            matches!(
                host,
                "localhost" | "127.0.0.1" | "[::1]" | "[0:0:0:0:0:0:0:1]"
            )
        }
        _ => false,
    }
}

/// 剥离 host 尾部的端口（IPv6 括号地址的端口在 `]` 之后）。
fn strip_port(host: &str) -> &str {
    if host.starts_with('[') {
        // [::1]:5173 → 保留到 ']'
        match host.find(']') {
            Some(idx) => &host[..=idx],
            None => host,
        }
    } else {
        match host.rfind(':') {
            Some(idx) => &host[..idx],
            None => host,
        }
    }
}

/// 启动时生成一次的 RPC 令牌（Q1）：OnlyOnce 进程内常量，落盘供本机前端/代理读取。
fn rpc_token() -> &'static str {
    use std::sync::OnceLock;
    static TOKEN: OnceLock<String> = OnceLock::new();
    TOKEN.get_or_init(|| format!("yc-{}", uuid::Uuid::new_v4().simple()))
}

/// RPC 是否放行：请求必须带上与启动令牌一致的 `X-Yuncai-Token`。
/// health / OPTIONS 之外的一切 RPC 都要过这关；令牌永不进入响应体。
fn rpc_authorized(token_header: &str) -> bool {
    if token_header.is_empty() {
        return false;
    }
    // 常量时间比较不必要（本地回环、令牌仅启动时可读），但直接比较足够明确。
    token_header == rpc_token()
}

fn handle_connection(mut stream: TcpStream, ctx: &ServerContext) -> std::io::Result<()> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(15)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(60)));

    let cloned = stream.try_clone()?;
    let mut reader = BufReader::new(cloned);

    let mut request_line = String::new();
    if reader.read_line(&mut request_line)? == 0 {
        return Ok(());
    }
    let parts: Vec<&str> = request_line.split_whitespace().collect();
    if parts.len() < 2 {
        return write_json(
            &mut stream,
            400,
            "",
            &json!({"ok": false, "error": "Bad request line"}),
        );
    }
    let method = parts[0];
    let target = parts[1];

    let mut content_length = 0usize;
    let mut origin = String::new();
    let mut range_header = String::new();
    let mut token_header = String::new();
    loop {
        let mut line = String::new();
        let n = reader.read_line(&mut line)?;
        if n == 0 || line == "\r\n" || line == "\n" {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim();
            if key == "content-length" {
                content_length = val.parse().unwrap_or(0);
            } else if key == "origin" {
                origin = val.to_owned();
            } else if key == "range" {
                range_header = val.to_owned();
            } else if key == "x-yuncai-token" {
                token_header = val.to_owned();
            }
        }
    }

    if !is_loopback_origin(&origin) {
        return write_json(
            &mut stream,
            403,
            "",
            &json!({"ok": false, "error": "Cross-origin access denied"}),
        );
    }

    if method == "OPTIONS" {
        return write_preflight(&mut stream, &origin);
    }

    let request_path = target.split('?').next().unwrap_or(target);
    let max_body = max_body_bytes_for(request_path);
    if content_length > max_body {
        return write_json(
            &mut stream,
            413,
            &origin,
            &json!({"ok": false, "error": "Payload too large"}),
        );
    }

    let mut body_bytes = vec![0u8; content_length];
    if content_length > 0 {
        reader.read_exact(&mut body_bytes)?;
    }

    let (path, query) = target.split_once('?').unwrap_or((target, ""));

    if method == "GET" && (path == "/api/saios/health" || path == "/health") {
        return write_json(
            &mut stream,
            200,
            &origin,
            &json!({
                "ok": true,
                "service": "yuncai-saios-server",
                "version": env!("CARGO_PKG_VERSION"),
                "dsh": dsh_bridge::collect_dsh_status(),
            }),
        );
    }

    if method == "GET" && path == "/api/saios/asset" {
        return serve_asset(
            &mut stream,
            &origin,
            query,
            &range_header,
            ctx.app.data_root(),
        );
    }

    if method == "POST" {
        if let Some(rpc_method) = path
            .strip_prefix("/api/saios/rpc/")
            .or_else(|| path.strip_prefix("/rpc/"))
        {
            // Q1：RPC 需要启动令牌 —— 本机其它进程或网页无法凭空拿到它。
            if !rpc_authorized(&token_header) {
                return write_json(
                    &mut stream,
                    401,
                    &origin,
                    &json!({"ok": false, "error": "RPC 需要有效的 X-Yuncai-Token 令牌"}),
                );
            }
            let args: Value = if body_bytes.is_empty() {
                json!({})
            } else {
                match serde_json::from_slice(&body_bytes) {
                    Ok(v) => v,
                    Err(e) => {
                        return write_json(
                            &mut stream,
                            400,
                            &origin,
                            &json!({"ok": false, "error": format!("请求 JSON 无效：{e}")}),
                        );
                    }
                }
            };
            return match dispatch_rpc(ctx, rpc_method, args) {
                Ok(data) => write_json(
                    &mut stream,
                    200,
                    &origin,
                    &json!({"ok": true, "data": data}),
                ),
                Err(err) => {
                    let (code, message) = if let Some((c, m)) = err.split_once("::") {
                        (c.trim(), m.trim())
                    } else {
                        ("RPC_ERROR", err.as_str())
                    };
                    let status = match code {
                        "THREAD_NOT_FOUND" | "PROJECT_NOT_FOUND" | "MEDIA_NOT_FOUND" => 404,
                        "CROSS_PROJECT_DENIED"
                        | "CROSS_THREAD_DENIED"
                        | "FORBIDDEN_MEDIA_PATH"
                        | "PERMISSION_DENIED" => 403,
                        "VERSION_CONFLICT" | "TICKET_CONSUMED" => 409,
                        "PROJECT_INDEX_CORRUPT" | "PROJECT_INDEX_UNREADABLE" | "STORAGE_ERROR" => {
                            500
                        }
                        _ => 400,
                    };
                    write_json(
                        &mut stream,
                        status,
                        &origin,
                        &json!({"ok": false, "code": code, "error": message}),
                    )
                }
            };
        }
    }

    write_json(
        &mut stream,
        404,
        &origin,
        &json!({"ok": false, "error": format!("Not found: {path}")}),
    )
}

fn cors_header(origin: &str) -> String {
    if !origin.is_empty() && is_loopback_origin(origin) {
        format!("Access-Control-Allow-Origin: {origin}\r\nVary: Origin\r\n")
    } else {
        String::new()
    }
}

fn write_preflight(stream: &mut TcpStream, origin: &str) -> std::io::Result<()> {
    let cors = cors_header(origin);
    let head = format!(
        "HTTP/1.1 204 No Content\r\n{cors}Access-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type, X-Yuncai-Token\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(head.as_bytes())?;
    stream.flush()
}

fn write_json(
    stream: &mut TcpStream,
    status: u16,
    origin: &str,
    body: &Value,
) -> std::io::Result<()> {
    let bytes = serde_json::to_vec(body).unwrap_or_else(|_| b"{}".to_vec());
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        413 => "Payload Too Large",
        _ => "Error",
    };
    let cors = cors_header(origin);
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json; charset=utf-8\r\n{cors}Content-Length: {}\r\nConnection: close\r\n\r\n",
        bytes.len()
    );
    stream.write_all(head.as_bytes())?;
    stream.write_all(&bytes)?;
    stream.flush()
}

fn url_decode(input: &str) -> String {
    let mut out = Vec::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = u8::from_str_radix(&input[i + 1..i + 3], 16) {
                out.push(hex);
                i += 3;
                continue;
            }
        } else if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn extract_query_param(query: &str, key: &str) -> Option<String> {
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == key {
                return Some(url_decode(v));
            }
        }
    }
    None
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AssetPathCheck {
    Allowed(PathBuf),
    MissingInAllowedRoot,
    Forbidden,
}

fn allowed_canonical_roots(data_root: &Path) -> Vec<PathBuf> {
    let mut allowed_roots = vec![
        data_root.join("assets"),
        data_root.join("cards"),
        data_root.join("videos"),
        data_root.join("thumbs"),
        data_root.join("music-exports"),
        data_root.join("comic-exports"),
    ];
    if let Some(dsh) = dsh_bridge::dsh_home() {
        // DSH 生图插件的产物目录：只放行图片/模板/画布媒体，不把插件配置目录整体暴露。
        allowed_roots.push(dsh.join("dsh-imagegen").join("images"));
        allowed_roots.push(dsh.join("dsh-imagegen").join("template-images"));
        allowed_roots.push(dsh.join("dsh-imagegen").join("canvas"));
    }
    allowed_roots
        .into_iter()
        .filter_map(|root| std::fs::canonicalize(root).ok())
        .collect()
}

/// 可经媒体入口展示的扩展名。数据库/JSON/文本/密钥一类「非媒体记录」一律不在其中。
/// SVG 作为设计素材保留，响应带 `CSP: sandbox`，不会在回环源上执行脚本。
const ALLOWED_MEDIA_EXTENSIONS: &[&str] = &[
    "png", "jpg", "jpeg", "webp", "gif", "avif", "bmp", "svg", "mp4", "webm", "mov", "m4v", "mp3",
    "wav", "m4a", "ogg", "flac", "aac",
];

pub fn is_allowed_media_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ALLOWED_MEDIA_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

pub fn check_asset_path(data_root: &Path, candidate: &Path) -> AssetPathCheck {
    let canonical_roots = allowed_canonical_roots(data_root);
    if canonical_roots.is_empty() {
        return AssetPathCheck::Forbidden;
    }

    if let Ok(canonical) = std::fs::canonicalize(candidate) {
        if !canonical_roots.iter().any(|r| canonical.starts_with(r)) {
            return AssetPathCheck::Forbidden;
        }
        if !is_allowed_media_extension(&canonical) {
            return AssetPathCheck::Forbidden;
        }
        return if canonical.is_file() {
            AssetPathCheck::Allowed(canonical)
        } else {
            AssetPathCheck::MissingInAllowedRoot
        };
    }

    // 未落盘/已清理文件：禁止未规范化的 `..` 跳转，并要求最近存在的祖先目录位于白名单内才返回 404。
    if candidate
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return AssetPathCheck::Forbidden;
    }
    if !is_allowed_media_extension(candidate) {
        return AssetPathCheck::Forbidden;
    }
    let mut ancestor = candidate.parent();
    while let Some(dir) = ancestor {
        if let Ok(canon_dir) = std::fs::canonicalize(dir) {
            return if canonical_roots.iter().any(|r| canon_dir.starts_with(r)) {
                AssetPathCheck::MissingInAllowedRoot
            } else {
                AssetPathCheck::Forbidden
            };
        }
        ancestor = dir.parent();
    }
    AssetPathCheck::Forbidden
}

pub fn is_safe_asset_path(data_root: &Path, candidate: &Path) -> Option<PathBuf> {
    match check_asset_path(data_root, candidate) {
        AssetPathCheck::Allowed(path) => Some(path),
        _ => None,
    }
}

fn asset_mime(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "mp4" | "m4v" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "m4a" | "aac" => "audio/aac",
        "ogg" => "audio/ogg",
        "flac" => "audio/flac",
        _ => "application/octet-stream",
    }
}

const MAX_OPEN_RANGE_CHUNK: u64 = 2 * 1024 * 1024;

/// 解析 HTTP `Range: bytes=...` 请求头。
/// 返回 `Ok(Some((start, end)))` 表示闭区间 `[start, end]`，
/// `Ok(None)` 表示头无效/未提供应按完整文件响应，`Err(())` 表示越界 (`416`)。
fn parse_byte_range(header: &str, total: u64) -> Result<Option<(u64, u64)>, ()> {
    let trimmed = header.trim();
    let Some(spec) = trimmed
        .strip_prefix("bytes=")
        .or_else(|| trimmed.strip_prefix("BYTES="))
    else {
        return Ok(None);
    };
    let first = spec.split(',').next().unwrap_or("").trim();
    let Some((start_s, end_s)) = first.split_once('-') else {
        return Ok(None);
    };
    if total == 0 {
        return Err(());
    }
    let start_s = start_s.trim();
    let end_s = end_s.trim();
    if start_s.is_empty() {
        let Ok(suffix) = end_s.parse::<u64>() else {
            return Ok(None);
        };
        if suffix == 0 {
            return Err(());
        }
        let start = total.saturating_sub(suffix);
        return Ok(Some((start, total - 1)));
    }
    let Ok(start) = start_s.parse::<u64>() else {
        return Ok(None);
    };
    if start >= total {
        return Err(());
    }
    let end = if end_s.is_empty() {
        start
            .saturating_add(MAX_OPEN_RANGE_CHUNK - 1)
            .min(total - 1)
    } else {
        let Ok(explicit) = end_s.parse::<u64>() else {
            return Ok(None);
        };
        if explicit < start {
            return Err(());
        }
        explicit.min(total - 1)
    };
    Ok(Some((start, end)))
}

fn media_security_headers() -> &'static str {
    // 媒体响应禁止被当作 HTML/脚本执行；即便扩展名校验被绕过也不会在回环源上执行脚本。
    "X-Content-Type-Options: nosniff\r\nContent-Security-Policy: default-src 'none'; sandbox\r\nCross-Origin-Resource-Policy: cross-origin\r\n"
}

fn serve_asset(
    stream: &mut TcpStream,
    origin: &str,
    query: &str,
    range_header: &str,
    data_root: &Path,
) -> std::io::Result<()> {
    let Some(raw_path) = extract_query_param(query, "path") else {
        return write_json(
            stream,
            400,
            origin,
            &json!({"ok": false, "error": "Missing path"}),
        );
    };
    let file_path = match check_asset_path(data_root, Path::new(&raw_path)) {
        AssetPathCheck::Allowed(path) => path,
        AssetPathCheck::MissingInAllowedRoot => {
            return write_json(
                stream,
                404,
                origin,
                &json!({"ok": false, "error": "Asset file missing on disk"}),
            );
        }
        AssetPathCheck::Forbidden => {
            return write_json(
                stream,
                403,
                origin,
                &json!({"ok": false, "error": "仅允许读取应用管理的图片/音视频资产；工程数据、配置与凭据不在媒体范围内"}),
            );
        }
    };
    let mut file = std::fs::File::open(&file_path)?;
    let total = file.metadata()?.len();
    let mime = asset_mime(&file_path);
    let cors = cors_header(origin);
    let security = media_security_headers();

    match parse_byte_range(range_header, total) {
        Err(()) => {
            let head = format!(
                "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{total}\r\nContent-Length: 0\r\n{cors}{security}Connection: close\r\n\r\n"
            );
            stream.write_all(head.as_bytes())?;
            return stream.flush();
        }
        Ok(Some((start, end))) => {
            let len = end - start + 1;
            file.seek(SeekFrom::Start(start))?;
            let head = format!(
                "HTTP/1.1 206 Partial Content\r\nContent-Type: {mime}\r\nAccept-Ranges: bytes\r\nContent-Range: bytes {start}-{end}/{total}\r\nContent-Length: {len}\r\n{cors}{security}Connection: close\r\n\r\n"
            );
            stream.write_all(head.as_bytes())?;
            let mut limited = file.take(len);
            std::io::copy(&mut limited, stream)?;
            return stream.flush();
        }
        Ok(None) => {}
    }

    let head = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: {mime}\r\nAccept-Ranges: bytes\r\nContent-Length: {total}\r\nCache-Control: private, max-age=60\r\n{cors}{security}Connection: close\r\n\r\n"
    );
    stream.write_all(head.as_bytes())?;
    std::io::copy(&mut file, stream)?;
    stream.flush()
}

fn str_arg(args: &Value, key: &str) -> String {
    args.get(key)
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_owned()
}

fn opt_str_arg(args: &Value, key: &str) -> Option<String> {
    args.get(key).and_then(|v| v.as_str()).map(str::to_owned)
}

fn usize_arg(args: &Value, key: &str, default: usize) -> usize {
    args.get(key)
        .and_then(|v| v.as_u64())
        .map(|n| n as usize)
        .unwrap_or(default)
}

/// u32 参数：夹在 [min, max] 内，0/负值回退默认值（days=0 没有意义）。
fn u32_arg(args: &Value, key: &str, default: u32) -> u32 {
    args.get(key)
        .and_then(|v| v.as_u64())
        .filter(|n| *n > 0)
        .map(|n| n.min(u32::MAX as u64) as u32)
        .unwrap_or(default)
}

fn bool_arg(args: &Value, key: &str, default: bool) -> bool {
    args.get(key).and_then(|v| v.as_bool()).unwrap_or(default)
}

fn to_json<T: serde::Serialize>(val: T) -> Result<Value, String> {
    serde_json::to_value(val).map_err(|e| format!("序列化响应失败：{e}"))
}

/// Q2：RPC 路径的 planner-agent 监督闸门（与桌面端 engine.rs 的 gate_planner_action 同语义）。
fn gate_planner() -> Result<(), String> {
    let root = yz_kernel::default_data_root();
    saios_store::agent_os_gate(&root, "planner-agent", "engine_submit_or_resume", true)
}

/// 统一 RPC 分发器：覆盖基础 Studio 命令、Embedded Engine 命令以及 DSH / saiOS 命令。
pub fn dispatch_rpc(ctx: &ServerContext, method: &str, args: Value) -> Result<Value, String> {
    let root = ctx.app.data_root();
    match method {
        // ── 基础应用 & 设置 & 模型中心 ──
        "app_info" => to_json(crate::app_info_of(&ctx.app)),
        "upload_image_base64" => {
            let data_b64 = str_arg(&args, "dataBase64");
            let prefix = opt_str_arg(&args, "prefix");
            to_json(crate::save_uploaded_image_base64(
                root,
                &data_b64,
                prefix.as_deref(),
            )?)
        }
        "save_export_file" => {
            let filename = str_arg(&args, "filename");
            let bytes_b64 = str_arg(&args, "bytesBase64");
            let path = crate::exports::save_export_file(root, &filename, &bytes_b64)?;
            Ok(json!(path.to_string_lossy().into_owned()))
        }
        "save_export_bundle" => {
            let folder_name = str_arg(&args, "folderName");
            let items: Vec<crate::exports::ExportBundleItem> =
                serde_json::from_value(args.get("items").cloned().unwrap_or_else(|| json!([])))
                    .map_err(|e| format!("导出包文件清单格式错误：{e}"))?;
            to_json(crate::exports::save_export_bundle(
                root,
                &folder_name,
                &items,
            )?)
        }
        "critique_generated_image" => {
            let image_path = str_arg(&args, "imagePath");
            let goal = str_arg(&args, "goal");
            let brief_notes = opt_str_arg(&args, "briefNotes");
            to_json(crate::chat::critique_generated_image_sync(
                root,
                &image_path,
                &goal,
                brief_notes.as_deref(),
            )?)
        }
        "check_local_update" => to_json(crate::local_update::check_local_update(root)),
        "apply_local_update" => to_json(crate::local_update::spawn_local_update(root)?),
        "drawing_project_list" => to_json(crate::drawing_anim::list_projects(root)?),
        "drawing_project_load" => to_json(crate::drawing_anim::load_project(
            root,
            &str_arg(&args, "id"),
        )?),
        "drawing_project_save" => {
            let project = args.get("project").cloned().unwrap_or(args);
            to_json(crate::drawing_anim::save_project(root, &project)?)
        }
        "drawing_env" => Ok(crate::drawing_anim::environment()),
        "design_doc_list" => {
            let pid = opt_str_arg(&args, "projectId");
            to_json(crate::design_db::list_documents(root, pid.as_deref())?)
        }
        "design_doc_load" => to_json(crate::design_db::load_document(
            root,
            &str_arg(&args, "id"),
        )?),
        "design_doc_save" => {
            let asset_ids: Vec<String> = args
                .get("assetIds")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(str::to_owned))
                        .collect()
                })
                .unwrap_or_default();
            let schema_version = args
                .get("schemaVersion")
                .and_then(|v| v.as_i64())
                .unwrap_or(1);
            to_json(crate::design_db::save_document(
                root,
                &str_arg(&args, "id"),
                &str_arg(&args, "projectId"),
                &str_arg(&args, "title"),
                schema_version,
                &str_arg(&args, "docJson"),
                &asset_ids,
            )?)
        }
        "design_doc_autosave" => {
            crate::design_db::autosave_document(
                root,
                &str_arg(&args, "id"),
                &str_arg(&args, "autosaveJson"),
            )?;
            Ok(json!(true))
        }
        "design_doc_delete" => {
            crate::design_db::delete_document(root, &str_arg(&args, "id"))?;
            Ok(json!(true))
        }
        "project_work_link_list" => to_json(crate::design_db::list_work_links(root)?),
        "project_work_link_set" => {
            let pid = opt_str_arg(&args, "projectId");
            to_json(crate::design_db::set_work_link(
                root,
                &str_arg(&args, "workKey"),
                pid.as_deref(),
                &str_arg(&args, "medium"),
            )?)
        }
        "design_asset_import_base64" => to_json(crate::design_db::import_asset_base64(
            root,
            &str_arg(&args, "dataBase64"),
            &str_arg(&args, "originalName"),
        )?),
        "design_asset_import_file" => to_json(crate::design_db::import_asset_file(
            root,
            std::path::Path::new(&str_arg(&args, "path")),
        )?),
        "design_asset_list" => {
            let q = opt_str_arg(&args, "query");
            to_json(crate::design_db::list_assets(root, q.as_deref())?)
        }
        "design_asset_get" => to_json(crate::design_db::get_asset(
            root,
            &str_arg(&args, "sha256"),
        )?),
        "design_asset_gc" => to_json(crate::design_db::gc_orphan_assets(root)?),
        "design_collection_list" => {
            let kind = opt_str_arg(&args, "kind");
            to_json(crate::design_db::list_collections(root, kind.as_deref())?)
        }
        "design_collection_save" => {
            let asset_ids: Vec<String> = args
                .get("assetIds")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(str::to_owned))
                        .collect()
                })
                .unwrap_or_default();
            to_json(crate::design_db::save_collection(
                root,
                &str_arg(&args, "id"),
                &str_arg(&args, "kind"),
                &str_arg(&args, "name"),
                &str_arg(&args, "specJson"),
                &asset_ids,
            )?)
        }
        "design_collection_delete" => {
            crate::design_db::delete_collection(root, &str_arg(&args, "id"))?;
            Ok(json!(true))
        }
        "kernel_memory_upsert" => {
            let confidence = args
                .get("confidence")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.8);
            let expires_at = args.get("expiresAt").and_then(|v| v.as_i64());
            to_json(crate::design_db::upsert_kernel_memory(
                root,
                &str_arg(&args, "id"),
                &str_arg(&args, "domain"),
                &str_arg(&args, "kind"),
                &str_arg(&args, "key"),
                &str_arg(&args, "value"),
                confidence,
                &str_arg(&args, "source"),
                expires_at,
            )?)
        }
        "kernel_memory_query" => {
            let domain = opt_str_arg(&args, "domain");
            let query = opt_str_arg(&args, "query");
            to_json(crate::design_db::query_kernel_memories(
                root,
                domain.as_deref(),
                query.as_deref(),
            )?)
        }
        "kernel_memory_forget" => {
            crate::design_db::forget_kernel_memory(root, &str_arg(&args, "id"))?;
            Ok(json!(true))
        }
        "kernel_memory_prune" => to_json(crate::design_db::prune_expired_memories(root)?),
        "kernel_run_save" => to_json(crate::design_db::save_kernel_run(
            root,
            &str_arg(&args, "id"),
            &str_arg(&args, "goal"),
            &str_arg(&args, "domain"),
            &str_arg(&args, "status"),
            &str_arg(&args, "stateJson"),
        )?),
        "kernel_run_list" => to_json(crate::design_db::list_kernel_runs(root)?),
        "comfy_health" => {
            let u = opt_str_arg(&args, "url");
            to_json(crate::comfy::check_health(
                &crate::comfy::resolve_comfy_url(u.as_deref()),
            ))
        }
        "comfy_run_controlnet" => {
            let u = opt_str_arg(&args, "url");
            let base = crate::comfy::resolve_comfy_url(u.as_deref());
            let uploaded = crate::comfy::upload_image(
                &base,
                std::path::Path::new(&str_arg(&args, "imagePath")),
            )?;
            let w = args.get("width").and_then(|v| v.as_u64()).unwrap_or(1024) as u32;
            let h = args.get("height").and_then(|v| v.as_u64()).unwrap_or(1024) as u32;
            let graph = crate::comfy::build_controlnet_prompt(
                &str_arg(&args, "prompt"),
                &str_arg(&args, "controlKind"),
                &uploaded,
                w,
                h,
            );
            to_json(crate::comfy::submit_prompt(&base, graph)?)
        }
        "comfy_run_sam2" => {
            let u = opt_str_arg(&args, "url");
            let base = crate::comfy::resolve_comfy_url(u.as_deref());
            let uploaded = crate::comfy::upload_image(
                &base,
                std::path::Path::new(&str_arg(&args, "imagePath")),
            )?;
            let graph =
                crate::comfy::build_sam2_segment_prompt(&uploaded, &str_arg(&args, "targetLabel"));
            to_json(crate::comfy::submit_prompt(&base, graph)?)
        }
        "comfy_poll_result" => {
            let u = opt_str_arg(&args, "url");
            let base = crate::comfy::resolve_comfy_url(u.as_deref());
            to_json(crate::comfy::poll_result_to_cas(
                root,
                &base,
                &str_arg(&args, "promptId"),
            )?)
        }
        "design_version_create" => to_json(crate::design_db::create_snapshot(
            root,
            &str_arg(&args, "docId"),
            &str_arg(&args, "label"),
            &str_arg(&args, "docJson"),
        )?),
        "design_version_list" => to_json(crate::design_db::list_snapshots(
            root,
            &str_arg(&args, "docId"),
        )?),
        "get_provider_mode" => Ok(json!(match provider_mode::get(root) {
            provider_mode::ProviderMode::Mock => "mock",
            provider_mode::ProviderMode::Auto => "auto",
        })),
        "set_provider_mode" => {
            let mode = str_arg(&args, "mode");
            let parsed = match mode.as_str() {
                "mock" => provider_mode::ProviderMode::Mock,
                "auto" => provider_mode::ProviderMode::Auto,
                other => return Err(format!("只支持 auto / mock，收到 {other}")),
            };
            provider_mode::set(root, parsed)?;
            Ok(json!(mode))
        }
        "model_providers" => Ok(models::state(root)),
        "save_model_provider" => models::save(
            root,
            opt_str_arg(&args, "id"),
            str_arg(&args, "name"),
            str_arg(&args, "baseUrl"),
            str_arg(&args, "model"),
            str_arg(&args, "provider"),
            str_arg(&args, "kind"),
            opt_str_arg(&args, "key"),
            bool_arg(&args, "makeDefault", false),
            opt_str_arg(&args, "modelTts"),
        ),
        "delete_model_provider" => models::delete(root, &str_arg(&args, "id")),
        "set_default_model_provider" => models::set_default(root, &str_arg(&args, "id")),
        "set_image_provider" => models::set_image_provider(root, &str_arg(&args, "id")),
        "set_video_provider" => models::set_video_provider(root, &str_arg(&args, "id")),
        "test_model_provider" => models::test(root, &str_arg(&args, "id")),
        "fetch_model_catalog" => {
            models::catalog(&str_arg(&args, "baseUrl"), &str_arg(&args, "key"))
        }
        "volcengine_state" => {
            let cfg = yz_kernel::VolcengineConfig::resolve();
            Ok(json!({
                "configured": cfg.is_configured(),
                "model": cfg.model,
                "url": cfg.url,
            }))
        }
        "save_volcengine" => {
            yz_kernel::save_volcengine_config(
                &str_arg(&args, "key"),
                &str_arg(&args, "model"),
                &str_arg(&args, "url"),
            )?;
            let cfg = yz_kernel::VolcengineConfig::resolve();
            Ok(json!({ "configured": cfg.is_configured(), "model": cfg.model, "url": cfg.url }))
        }
        "clear_volcengine" => {
            yz_kernel::delete_volcengine_config()?;
            let cfg = yz_kernel::VolcengineConfig::resolve();
            Ok(json!({ "configured": cfg.is_configured(), "model": cfg.model, "url": cfg.url }))
        }
        "provider_state" => to_json(provider::collect_state()),
        "save_provider" => {
            yz_kernel::save_bridge_config(&str_arg(&args, "token"), &str_arg(&args, "url"))?;
            to_json(provider::collect_state())
        }
        "clear_provider" => {
            yz_kernel::delete_bridge_config()?;
            to_json(provider::collect_state())
        }
        "bridge_status" => to_json(provider::probe_bridge()),
        "jev_state" => to_json(crate::jev::state_of(root)),
        "save_jev" => to_json(crate::jev::save_of(
            root,
            opt_str_arg(&args, "key"),
            bool_arg(&args, "enabled", false),
            str_arg(&args, "baseUrl"),
            str_arg(&args, "model"),
        )?),
        "clear_jev" => to_json(crate::jev::clear_of(root)?),

        // ── 提示词 / 任务 / 历史 / 图像 / 视频 / 语音 ──
        "search_prompts" => to_json(crate::search_prompts_page(
            str_arg(&args, "text"),
            opt_str_arg(&args, "category").filter(|value| !value.trim().is_empty()),
            usize_arg(&args, "offset", 0).min(1_000_000),
            usize_arg(&args, "limit", 40).clamp(1, 100),
        )?),
        "local_prompts" => Ok(crate::local_prompts::state(root)),
        "toggle_prompt_favorite" => {
            let entry: crate::local_prompts::LocalPrompt =
                serde_json::from_value(args.get("entry").cloned().unwrap_or(Value::Null))
                    .map_err(|e| format!("提示词格式错误：{e}"))?;
            crate::local_prompts::toggle_favorite(root, entry)
        }
        "save_local_prompt" => {
            let entry: crate::local_prompts::LocalPrompt =
                serde_json::from_value(args.get("entry").cloned().unwrap_or(Value::Null))
                    .map_err(|e| format!("提示词格式错误：{e}"))?;
            crate::local_prompts::upsert_custom(root, entry)
        }
        "delete_local_prompt" => crate::local_prompts::delete(root, &str_arg(&args, "id")),
        "image_inspirations" => Ok(crate::image_inspirations::list(root)),
        "save_image_inspiration" => {
            let entry: crate::image_inspirations::ImageInspiration =
                serde_json::from_value(args.get("entry").cloned().unwrap_or(Value::Null))
                    .map_err(|error| format!("美图收藏格式错误：{error}"))?;
            crate::image_inspirations::upsert(root, entry)
        }
        "delete_image_inspiration" => {
            crate::image_inspirations::delete(root, &str_arg(&args, "id"))
        }
        "reverse_image_inspiration_prompt" => {
            crate::image_inspirations::reverse_prompt_for_entry(root, &str_arg(&args, "id"))
        }
        "creator_assets_status" => Ok(crate::creator_assets::assets_status(root)),
        "set_creator_assets_dir" => {
            crate::creator_assets::set_assets_dir(root, &str_arg(&args, "dir"))
        }
        "search_creator_topics" => to_json(crate::creator_assets::search_topics(
            root,
            &str_arg(&args, "text"),
            opt_str_arg(&args, "category")
                .filter(|v| !v.trim().is_empty())
                .as_deref(),
            usize_arg(&args, "offset", 0).min(1_000_000),
            usize_arg(&args, "limit", 40).clamp(1, 100),
        )?),
        "search_creator_lowfans" => to_json(crate::creator_assets::search_lowfans(
            root,
            &str_arg(&args, "text"),
            opt_str_arg(&args, "category")
                .filter(|v| !v.trim().is_empty())
                .as_deref(),
            usize_arg(&args, "offset", 0).min(1_000_000),
            usize_arg(&args, "limit", 40).clamp(1, 100),
        )?),
        "search_creator_images" => to_json(crate::creator_assets::search_images(
            root,
            &str_arg(&args, "text"),
            opt_str_arg(&args, "category")
                .filter(|v| !v.trim().is_empty())
                .as_deref(),
            usize_arg(&args, "offset", 0).min(1_000_000),
            usize_arg(&args, "limit", 40).clamp(1, 100),
        )?),
        "list_creator_hotspots" => crate::creator_assets::list_hotspots(
            root,
            opt_str_arg(&args, "platform")
                .filter(|v| !v.trim().is_empty())
                .as_deref(),
            &str_arg(&args, "text"),
            usize_arg(&args, "offset", 0).min(1_000_000),
            usize_arg(&args, "limit", 40).clamp(1, 100),
        ),
        "gaoren_deai_clean" => to_json(crate::creator_assets::gaoren_deai_clean(
            root,
            &str_arg(&args, "content"),
            bool_arg(&args, "useModel", false),
            opt_str_arg(&args, "model").as_deref(),
        )),
        "wechat_article_list" => Ok(crate::creator_assets::wechat_article_list(root)),
        "wechat_article_save" => {
            let record: crate::creator_assets::WechatArticleRecord =
                serde_json::from_value(args.get("record").cloned().unwrap_or(Value::Null))
                    .map_err(|e| format!("公众号文稿格式错误：{e}"))?;
            crate::creator_assets::wechat_article_save(
                root,
                record,
                opt_str_arg(&args, "revisionLabel").as_deref(),
            )
        }
        "wechat_article_delete" => {
            crate::creator_assets::wechat_article_delete(root, &str_arg(&args, "id"))
        }
        "export_wechat_markdown" => crate::creator_assets::export_wechat_markdown(
            root,
            &str_arg(&args, "title"),
            &str_arg(&args, "summary"),
            &str_arg(&args, "body"),
        ),
        "refresh_creator_hotspots" => Ok(crate::creator_assets::refresh_hotspots(
            root,
            opt_str_arg(&args, "baseUrl").as_deref(),
        )),
        "web_search_creator" => Ok(crate::creator_assets::web_search_creator(&str_arg(
            &args, "query",
        ))),
        "creator_deslop_text" => dsh_bridge::creator_deslop_text_blocking(
            &str_arg(&args, "text"),
            opt_str_arg(&args, "mode").as_deref(),
            opt_str_arg(&args, "endpoint").as_deref(),
        ),
        "creator_deslop_health" => Ok(dsh_bridge::creator_deslop_health_blocking(
            opt_str_arg(&args, "endpoint").as_deref(),
        )),
        "baoyu_wechat_status" => Ok(crate::creator_assets::baoyu_wechat_status(root)),
        "save_baoyu_wechat_credentials" => crate::creator_assets::save_baoyu_wechat_credentials(
            root,
            &str_arg(&args, "appId"),
            &str_arg(&args, "appSecret"),
        ),
        "push_wechat_draft" => {
            let image_paths: Vec<String> = args
                .get("imagePaths")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(str::to_owned))
                        .collect()
                })
                .unwrap_or_default();
            crate::creator_assets::push_wechat_draft(
                root,
                &str_arg(&args, "title"),
                &str_arg(&args, "summary"),
                &str_arg(&args, "body"),
                &str_arg(&args, "mode"),
                opt_str_arg(&args, "theme").as_deref().unwrap_or("grace"),
                opt_str_arg(&args, "articleType")
                    .as_deref()
                    .unwrap_or("news"),
                &image_paths,
            )
        }
        "submit_job" => {
            let payload: crate::SubmitPayload =
                serde_json::from_value(args.get("payload").cloned().unwrap_or(args.clone()))
                    .map_err(|e| format!("生图参数错误：{e}"))?;
            to_json(crate::submit_job_of(&ctx.app, payload)?)
        }
        "poll_jobs" => to_json(crate::poll_jobs_of(&ctx.app)),
        "query_jobs" => {
            let ids: Vec<String> =
                serde_json::from_value(args.get("ids").cloned().unwrap_or(Value::Null))
                    .map_err(|e| format!("任务 ID 列表格式错误：{e}"))?;
            to_json(crate::query_jobs_of(&ctx.app, ids)?)
        }
        "query_job" => {
            let id = str_arg(&args, "id");
            let mut results = crate::query_jobs_of(&ctx.app, vec![id])?;
            to_json(results.pop().ok_or("单条查询必有一条结果")?)
        }
        "cancel_job" => {
            crate::cancel_job_of(&ctx.app, &str_arg(&args, "id"))?;
            Ok(json!({"ok": true}))
        }
        "job_capabilities" => to_json(crate::job_capabilities_of(&ctx.app)),
        "list_history" => to_json(crate::list_history_of(
            &ctx.app,
            usize_arg(&args, "limit", 40),
            usize_arg(&args, "offset", 0),
        )?),
        "search_history" => to_json(crate::search_history_of(
            &ctx.app,
            &str_arg(&args, "query"),
            usize_arg(&args, "limit", 40),
            usize_arg(&args, "offset", 0),
        )?),
        "history_count" => to_json(crate::history_count_of(&ctx.app)?),
        "history_trend" => to_json(crate::history_trend_of(
            &ctx.app,
            u32_arg(&args, "days", 7),
        )?),
        "delete_history" => {
            crate::delete_history_of(&ctx.app, &str_arg(&args, "id"))?;
            Ok(json!({"ok": true}))
        }
        "path_exists" => {
            let paths: Vec<String> = args
                .get("paths")
                .and_then(|v| serde_json::from_value(v.clone()).ok())
                .unwrap_or_default();
            to_json(crate::path_exists_of(paths))
        }
        "list_videos" => to_json(video_tools::list_videos(&ctx.app.data)),
        "delete_video" => {
            let target = video_tools::within_videos(&ctx.app.data, &str_arg(&args, "path"))?;
            std::fs::remove_file(&target).map_err(|e| format!("删除视频失败：{e}"))?;
            Ok(json!({"ok": true}))
        }
        "render_video" => {
            let plan: video_tools::VideoPlan =
                serde_json::from_value(args.get("plan").cloned().unwrap_or(Value::Null))
                    .map_err(|e| format!("视频分镜参数错误：{e}"))?;
            let render_id = opt_str_arg(&args, "renderId");
            to_json(video_tools::render_tracked(
                &ctx.app.data,
                &plan,
                render_id.as_deref(),
            )?)
        }
        "autocut_capabilities" => to_json(crate::autocut::capabilities(root)),
        "autocut_probe_media" => {
            let path = str_arg(&args, "path");
            to_json(crate::autocut::probe_media(std::path::Path::new(&path))?)
        }
        "autocut_analyze" => {
            let req: crate::autocut::AnalyzeRequest =
                serde_json::from_value(args.get("request").cloned().unwrap_or(args))
                    .map_err(|e| format!("自动剪辑分析参数错误：{e}"))?;
            to_json(crate::autocut::analyze_media(root, &req)?)
        }
        "autocut_render" => {
            let req: crate::autocut::AutoCutRenderRequest =
                serde_json::from_value(args.get("request").cloned().unwrap_or(Value::Null))
                    .map_err(|e| format!("自动剪辑导出参数错误：{e}"))?;
            let render_id = opt_str_arg(&args, "renderId");
            to_json(crate::autocut::render_autocut(
                &ctx.app.data,
                &req,
                render_id.as_deref(),
            )?)
        }
        "autocut_batch_render" => {
            let req: crate::autocut::AutoCutBatchRenderRequest =
                serde_json::from_value(args.get("request").cloned().unwrap_or(Value::Null))
                    .map_err(|e| format!("多画幅批量导出参数错误：{e}"))?;
            to_json(crate::autocut::batch_render_autocut(&ctx.app.data, &req)?)
        }
        "autocut_export_timeline" => {
            let req: crate::autocut::TimelineExportRequest =
                serde_json::from_value(args.get("request").cloned().unwrap_or(Value::Null))
                    .map_err(|e| format!("剪辑工程导出参数错误：{e}"))?;
            to_json(crate::autocut::export_timeline_nle(&ctx.app.data, &req)?)
        }
        "autocut_transcribe" => {
            let source_path = str_arg(&args, "sourcePath");
            to_json(crate::autocut::transcribe_media(root, &source_path)?)
        }
        "autocut_jev_review" => {
            let req: crate::autocut::JevReviewRequest =
                serde_json::from_value(args.get("request").cloned().unwrap_or(args))
                    .map_err(|e| format!("JEV 复核参数错误：{e}"))?;
            to_json(crate::autocut::jev_review_suggestions(root, &req))
        }
        "nle_extract_clip_thumbs" => {
            let source_path = str_arg(&args, "sourcePath");
            let count = args
                .get("count")
                .and_then(|v| v.as_u64())
                .map(|n| n as usize);
            to_json(crate::nle::extract_clip_thumbs(root, &source_path, count)?)
        }
        "nle_narrate_tts" => {
            let text = str_arg(&args, "text");
            let voice = opt_str_arg(&args, "voice");
            to_json(crate::nle::narrate_tts(root, &text, voice.as_deref())?)
        }
        "nle_vision_highlight_scan" => {
            let req: crate::nle::NleVisionScanRequest =
                serde_json::from_value(args.get("request").cloned().unwrap_or(args))
                    .map_err(|e| format!("视觉扫描参数错误：{e}"))?;
            to_json(crate::nle::vision_highlight_scan(root, &req))
        }
        "nle_render" => {
            let req: crate::nle::NleRenderRequest =
                serde_json::from_value(args.get("request").cloned().unwrap_or(Value::Null))
                    .map_err(|e| format!("多轨合成参数错误：{e}"))?;
            let render_id = opt_str_arg(&args, "renderId");
            to_json(crate::nle::nle_render_video(
                &ctx.app.data,
                &req,
                render_id.as_deref(),
            )?)
        }
        "local_motion_render" => {
            let req: crate::local_motion::LocalMotionRenderRequest =
                serde_json::from_value(args.get("request").cloned().unwrap_or(args))
                    .map_err(|e| format!("局部动效渲染参数错误：{e}"))?;
            to_json(crate::local_motion::render_local_motion(
                &ctx.app.data,
                &req,
            )?)
        }
        "submit_muse_video" => dispatch_submit_muse_video(root, &args),
        "poll_muse_video" => dispatch_poll_muse_video(root, &args),
        "submit_scnet_video" => {
            let config = yz_kernel::resolve_bridge_config();
            let prompt = str_arg(&args, "prompt");
            let first_image = str_arg(&args, "firstImage");
            to_json(crate::scnet_video::submit(
                &config,
                std::path::Path::new(&first_image),
                &prompt,
            )?)
        }
        "submit_scnet_wan22_video" => {
            let config = yz_kernel::resolve_bridge_config();
            let prompt = str_arg(&args, "prompt");
            let negative_prompt = str_arg(&args, "negativePrompt");
            let seed = args
                .get("seed")
                .and_then(Value::as_u64)
                .and_then(|value| u32::try_from(value).ok())
                .ok_or_else(|| "Wan2.2 随机种子无效".to_owned())?;
            let first_image = str_arg(&args, "firstImage");
            to_json(crate::scnet_video::submit_wan22(
                &config,
                std::path::Path::new(&first_image),
                &prompt,
                &negative_prompt,
                seed,
            )?)
        }
        "submit_scnet_cosmos3_video" => {
            let config = yz_kernel::resolve_bridge_config();
            let prompt = str_arg(&args, "prompt");
            let negative_prompt = str_arg(&args, "negativePrompt");
            let seed = args
                .get("seed")
                .and_then(Value::as_u64)
                .and_then(|value| u32::try_from(value).ok())
                .ok_or_else(|| "Cosmos3 随机种子无效".to_owned())?;
            let first_image = str_arg(&args, "firstImage");
            to_json(crate::scnet_video::submit_cosmos3(
                &config,
                std::path::Path::new(&first_image),
                &prompt,
                &negative_prompt,
                seed,
            )?)
        }
        "poll_scnet_video" => {
            let videos = root.join("videos");
            let id = str_arg(&args, "id");
            to_json(crate::scnet_video::poll(
                &yz_kernel::resolve_bridge_config(),
                &videos,
                &id,
            )?)
        }
        "voice_speak" => {
            let cfg = voice::resolve_config(root)?;
            let (bytes, mime) = voice::speak_blocking(
                &cfg,
                &str_arg(&args, "text"),
                opt_str_arg(&args, "voice").as_deref(),
            )?;
            use base64::Engine as _;
            to_json(voice::VoiceAudio {
                base64: base64::engine::general_purpose::STANDARD.encode(&bytes),
                mime,
                bytes: bytes.len(),
            })
        }
        "open_path" => {
            crate::open_in_system(&str_arg(&args, "path"))?;
            Ok(json!({"ok": true}))
        }

        // ── 多模型对话 / 路由 / DSH / 系统遥测 ──
        "chat_complete_v2" => {
            let messages: Vec<dsh_bridge::ChatMessageInput> =
                serde_json::from_value(args.get("messages").cloned().unwrap_or(json!([])))
                    .map_err(|e| format!("消息格式错误：{e}"))?;
            let res = dsh_bridge::chat_complete_v2_blocking_with_tier(
                root,
                &messages,
                opt_str_arg(&args, "providerId").as_deref(),
                opt_str_arg(&args, "model").as_deref(),
                opt_str_arg(&args, "tier").as_deref(),
                args.get("maxTokens")
                    .and_then(|v| v.as_u64())
                    .map(|n| n as u32),
                args.get("temperature")
                    .and_then(|v| v.as_f64())
                    .map(|f| f as f32),
            )?;
            to_json(res)
        }
        "system_metrics" => Ok(dsh_bridge::collect_system_metrics(root)),
        "dsh_status" => to_json(dsh_bridge::collect_dsh_status()),
        "dsh_web_ensure" => dsh_bridge::ensure_dsh_web_running(),
        "dsh_skills_list" => Ok(dsh_bridge::list_dsh_skills(root)),
        "dsh_skill_toggle" => dsh_bridge::toggle_dsh_skill(
            root,
            &str_arg(&args, "id"),
            bool_arg(&args, "enabled", true),
        ),
        "dsh_skill_save" => dsh_bridge::save_dsh_skill(
            root,
            &str_arg(&args, "slug"),
            &str_arg(&args, "name"),
            &str_arg(&args, "description"),
            &str_arg(&args, "body"),
        ),
        "dsh_skill_detail" => dsh_bridge::get_dsh_skill_detail(root, &str_arg(&args, "id")),
        "dsh_sessions_list" => Ok(dsh_bridge::list_dsh_sessions(usize_arg(&args, "limit", 60))),
        "dsh_run_agent_turn" => dsh_bridge::run_dsh_agent_turn(
            root,
            &str_arg(&args, "prompt"),
            opt_str_arg(&args, "model").as_deref(),
            bool_arg(&args, "preferSdkRuntime", false),
            opt_str_arg(&args, "botId").as_deref(),
        ),
        "saios_agent_dsh_tool_registry" => dsh_bridge::dsh_tool_registry(root),
        "dsh_mcp_governance" => {
            let audit = ctx.engine.tools_audit(None, None, 200);
            Ok(dsh_bridge::mcp_governance_state(root, Some(&audit)))
        }
        "dsh_mcp_toggle" => dsh_bridge::toggle_mcp_tool(
            root,
            &str_arg(&args, "toolName"),
            bool_arg(&args, "enabled", true),
        ),
        "model_router_overview" => Ok(dsh_bridge::model_router_overview(root)),
        "model_router_save" => {
            let chain: Vec<String> =
                serde_json::from_value(args.get("fallbackChain").cloned().unwrap_or(json!([])))
                    .unwrap_or_default();
            dsh_bridge::save_router_preferences(
                root,
                str_arg(&args, "primaryModel"),
                chain,
                str_arg(&args, "strategy"),
            )
        }
        "model_router_probe" => dsh_bridge::probe_model_endpoint(
            root,
            opt_str_arg(&args, "providerId").as_deref(),
            opt_str_arg(&args, "model").as_deref(),
            bool_arg(&args, "runChatPing", false),
        ),

        // ── 创作与知识库 Store ──
        "saios_dialogue_list" => to_json(saios_store::dialogue_list(root)),
        "saios_dialogue_create" => saios_store::dialogue_create_for_agent(
            root,
            opt_str_arg(&args, "title").as_deref(),
            opt_str_arg(&args, "model").as_deref(),
            opt_str_arg(&args, "agentId").as_deref(),
        ),
        "saios_dialogue_delete" => saios_store::dialogue_delete(root, &str_arg(&args, "id")),
        "saios_dialogue_rename" => {
            saios_store::dialogue_rename(root, &str_arg(&args, "id"), &str_arg(&args, "title"))
        }
        "saios_dialogue_send" => {
            // 技能三态（Q10）：有 clearSkill=true → Some("")（明确清除）；
            // 带了 skillId → Some(值)；两个都没有 → None（不触碰线程技能）。
            let skill_arg = if args
                .get("clearSkill")
                .and_then(|v| v.as_bool())
                .unwrap_or(false)
            {
                Some(String::new())
            } else {
                opt_str_arg(&args, "skillId")
            };
            saios_store::dialogue_send(
                root,
                &str_arg(&args, "threadId"),
                &str_arg(&args, "content"),
                opt_str_arg(&args, "model").as_deref(),
                opt_str_arg(&args, "providerId").as_deref(),
                skill_arg.as_deref(),
                bool_arg(&args, "useKnowledge", false),
            )
        }
        "saios_projects_list" => crate::dialogue_agent::projects_list(root),
        "saios_projects_create" => {
            crate::dialogue_agent::projects_create(root, opt_str_arg(&args, "name").as_deref())
        }
        "saios_projects_rename" => crate::dialogue_agent::projects_rename(
            root,
            &str_arg(&args, "projectId"),
            &str_arg(&args, "name"),
        ),
        "saios_projects_migrate_local" => {
            let items: Vec<crate::dialogue_agent::ProjectManifestDisk> = args
                .get("items")
                .cloned()
                .and_then(|v| serde_json::from_value(v).ok())
                .unwrap_or_default();
            crate::dialogue_agent::projects_migrate_local(root, items)
        }
        "saios_dialogue_context_overview" => {
            crate::dialogue_agent::dialogue_context_overview_checked(
                root,
                opt_str_arg(&args, "projectId").as_deref(),
            )
        }
        "saios_dialogue_bind_context" => crate::dialogue_agent::dialogue_bind_context(
            root,
            &str_arg(&args, "threadId"),
            opt_str_arg(&args, "projectId").as_deref(),
            opt_str_arg(&args, "workKey").as_deref(),
        ),
        "saios_dialogue_bind_selection" => crate::dialogue_agent::dialogue_bind_selection(
            root,
            &str_arg(&args, "threadId"),
            &str_arg(&args, "projectId"),
            &str_arg(&args, "workKey"),
            &str_arg(&args, "layerId"),
            &str_arg(&args, "maskPath"),
            opt_str_arg(&args, "prompt").as_deref(),
        ),
        "saios_dialogue_bind_novel_selection" => {
            crate::dialogue_agent::dialogue_bind_novel_selection(
                root,
                &str_arg(&args, "threadId"),
                &str_arg(&args, "projectId"),
                &str_arg(&args, "workKey"),
                &str_arg(&args, "bookId"),
                &str_arg(&args, "chapterId"),
                &str_arg(&args, "selectedText"),
            )
        }
        "saios_dialogue_stream_start" => {
            let skill_arg = if args
                .get("clearSkill")
                .and_then(|v| v.as_bool())
                .unwrap_or(false)
            {
                Some(String::new())
            } else {
                opt_str_arg(&args, "skillId")
            };
            let attached_images = args
                .get("attachedImages")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            crate::dialogue_agent::dialogue_agent_send_stream_start_with_images(
                root,
                &str_arg(&args, "threadId"),
                &str_arg(&args, "content"),
                opt_str_arg(&args, "model").as_deref(),
                opt_str_arg(&args, "providerId").as_deref(),
                skill_arg.as_deref(),
                bool_arg(&args, "useKnowledge", false),
                opt_str_arg(&args, "projectId").as_deref(),
                opt_str_arg(&args, "workKey").as_deref(),
                &attached_images,
                opt_str_arg(&args, "idempotencyKey").as_deref(),
                false,
                None,
            )
        }
        "saios_dialogue_regenerate" => {
            let skill_arg = if args
                .get("clearSkill")
                .and_then(|v| v.as_bool())
                .unwrap_or(false)
            {
                Some(String::new())
            } else {
                opt_str_arg(&args, "skillId")
            };
            crate::dialogue_agent::dialogue_agent_regenerate(
                root,
                &str_arg(&args, "threadId"),
                opt_str_arg(&args, "model").as_deref(),
                opt_str_arg(&args, "providerId").as_deref(),
                skill_arg.as_deref(),
                bool_arg(&args, "useKnowledge", false),
                opt_str_arg(&args, "projectId").as_deref(),
                opt_str_arg(&args, "workKey").as_deref(),
                opt_str_arg(&args, "idempotencyKey").as_deref(),
                false,
                None,
            )
        }
        "saios_dialogue_stream_poll" => Ok(crate::dialogue_agent::dialogue_agent_send_stream_poll(
            &str_arg(&args, "streamId"),
            args.get("sinceSeq").and_then(|v| v.as_u64()).unwrap_or(0),
        )),
        "saios_dialogue_try_image" => {
            let payload: crate::dialogue_media::ChatImageSubmitArgs =
                serde_json::from_value(args.get("args").cloned().unwrap_or(args))
                    .map_err(|e| format!("对话生图参数错误：{e}"))?;
            crate::dialogue_media::try_submit_chat_image(&ctx.app, payload)
        }
        "saios_dialogue_sync_media" => {
            let tid = opt_str_arg(&args, "threadId");
            crate::dialogue_media::sync_dialogue_media(&ctx.app, tid.as_deref())
        }
        "saios_dialogue_set_active_target" => crate::dialogue_media::set_active_edit_target(
            root,
            &str_arg(&args, "threadId"),
            opt_str_arg(&args, "messageId").as_deref(),
            opt_str_arg(&args, "mediaId").as_deref(),
        ),
        "saios_dialogue_try_video" => {
            let payload: crate::dialogue_video::ChatVideoSubmitArgs =
                serde_json::from_value(args.get("args").cloned().unwrap_or(args))
                    .map_err(|e| format!("对话视频参数错误：{e}"))?;
            crate::dialogue_video::try_submit_chat_video(&ctx.app, payload)
        }
        "saios_dialogue_cancel_media" => crate::dialogue_video::cancel_dialogue_media(
            &ctx.app,
            &str_arg(&args, "threadId"),
            &str_arg(&args, "mediaId"),
        ),
        "saios_dialogue_retry_video_download" => {
            crate::dialogue_video::retry_dialogue_video_download(
                root,
                &str_arg(&args, "threadId"),
                &str_arg(&args, "mediaId"),
            )
        }
        "saios_dialogue_try_novel" => {
            let payload: crate::dialogue_novel::ChatNovelSubmitArgs =
                serde_json::from_value(args.get("args").cloned().unwrap_or(args))
                    .map_err(|e| format!("对话小说参数错误：{e}"))?;
            crate::dialogue_novel::try_chat_novel(root, payload)
        }
        "saios_dialogue_set_active_novel" => crate::dialogue_novel::set_active_novel_target(
            root,
            &str_arg(&args, "threadId"),
            opt_str_arg(&args, "bookId").as_deref(),
            opt_str_arg(&args, "chapterId").as_deref(),
        ),
        "saios_dialogue_novel_commit" => {
            let payload: crate::dialogue_novel::DialogueNovelCommitArgs =
                serde_json::from_value(args.get("args").cloned().unwrap_or(args))
                    .map_err(|e| format!("对话小说落盘参数错误：{e}"))?;
            crate::dialogue_novel::commit_dialogue_novel_action(root, payload)
        }
        "saios_dialogue_stream_stop" => {
            crate::dialogue_agent::dialogue_agent_send_stream_stop(&str_arg(&args, "streamId"))
        }
        "saios_dialogue_streams_active" => {
            Ok(crate::dialogue_agent::dialogue_agent_streams_active(
                opt_str_arg(&args, "threadId").as_deref(),
            ))
        }
        "saios_dialogue_agent_send" => {
            let skill_arg = if args
                .get("clearSkill")
                .and_then(|v| v.as_bool())
                .unwrap_or(false)
            {
                Some(String::new())
            } else {
                opt_str_arg(&args, "skillId")
            };
            crate::dialogue_agent::dialogue_agent_send(
                root,
                &str_arg(&args, "threadId"),
                &str_arg(&args, "content"),
                opt_str_arg(&args, "model").as_deref(),
                opt_str_arg(&args, "providerId").as_deref(),
                skill_arg.as_deref(),
                bool_arg(&args, "useKnowledge", false),
                opt_str_arg(&args, "projectId").as_deref(),
                opt_str_arg(&args, "workKey").as_deref(),
                opt_str_arg(&args, "idempotencyKey").as_deref(),
                false,
            )
        }
        "saios_dialogue_resolve_approval" => {
            crate::dialogue_agent::dialogue_resolve_approval_with_app(
                Some(&ctx.app),
                root,
                &str_arg(&args, "ticketId"),
                bool_arg(&args, "approved", false),
            )
        }
        "saios_dialogue_cancel_run" => crate::dialogue_agent::dialogue_cancel_run_with_app(
            Some(&ctx.app),
            root,
            &str_arg(&args, "runId"),
        ),
        "saios_dialogue_resume_run" => {
            crate::dialogue_agent::dialogue_resume_run(root, &str_arg(&args, "runId"))
        }
        "saios_dialogue_task_resume" => {
            crate::dialogue_agent::dialogue_task_resume(root, &str_arg(&args, "runId"))
        }
        "saios_dialogue_task_cancel" => {
            crate::dialogue_agent::dialogue_task_cancel(root, &str_arg(&args, "runId"))
        }
        "saios_dialogue_reconcile_runs" => crate::dialogue_agent::dialogue_reconcile_runs_with_app(
            Some(&ctx.app),
            root,
            opt_str_arg(&args, "threadId").as_deref(),
        ),
        "saios_dialogue_runs_list" => Ok(crate::dialogue_agent::dialogue_runs_list(
            root,
            opt_str_arg(&args, "threadId").as_deref(),
        )),
        "saios_dialogue_pending_image_jobs" => crate::dialogue_agent::dialogue_pending_image_jobs(
            root,
            &ctx.app,
            &str_arg(&args, "threadId"),
            &str_arg(&args, "projectId"),
            opt_str_arg(&args, "workKey").as_deref(),
        ),
        "saios_dialogue_adopt_artifact" => crate::dialogue_agent::dialogue_adopt_artifact(
            root,
            &str_arg(&args, "threadId"),
            &str_arg(&args, "messageId"),
            bool_arg(&args, "adopted", true),
        ),
        "saios_dialogue_memory_list" => crate::dialogue_agent::dialogue_memory_list(
            root,
            opt_str_arg(&args, "projectId").as_deref(),
        ),
        "saios_dialogue_memory_confirm" => crate::dialogue_agent::dialogue_memory_confirm(
            root,
            &str_arg(&args, "projectId"),
            &str_arg(&args, "scope"),
            &str_arg(&args, "category"),
            &str_arg(&args, "content"),
        ),
        "saios_dialogue_memory_forget" => {
            crate::dialogue_agent::dialogue_memory_forget(root, &str_arg(&args, "memoryId"))
        }
        "saios_novel_list" => Ok(saios_store::novel_list(root)),
        "saios_novel_save" => {
            let book: saios_store::NovelBook =
                serde_json::from_value(args.get("book").cloned().unwrap_or(args))
                    .map_err(|e| format!("小说数据结构错误：{e}"))?;
            saios_store::novel_save(root, book)
        }
        "saios_novel_revision_save" => saios_store::novel_revision_save(
            root,
            &str_arg(&args, "bookId"),
            &str_arg(&args, "chapterId"),
            &str_arg(&args, "revisionId"),
            &str_arg(&args, "content"),
            opt_str_arg(&args, "label").as_deref(),
        ),
        "saios_novel_delete" => saios_store::novel_delete(root, &str_arg(&args, "id")),
        // P0-2 作者高频词库：Web/桌面共用的本地词表
        "saios_novel_user_words" => saios_store::novel_user_words(root),
        "saios_novel_add_user_word" => {
            saios_store::novel_add_user_word(root, &str_arg(&args, "word"))
        }
        "saios_novel_remove_user_word" => {
            saios_store::novel_remove_user_word(root, &str_arg(&args, "word"))
        }
        // P1-3 一键开篇：灵感卡驱动，直接生成带开篇正文的第一章并建书
        "saios_novel_quick_opening" => crate::dialogue_novel::quick_opening(
            root,
            opt_str_arg(&args, "inspiration").as_deref(),
            opt_str_arg(&args, "title").as_deref(),
            opt_str_arg(&args, "model").as_deref(),
        ),
        "saios_novel_sync_merge" => {
            let remote_books: Vec<saios_store::NovelBook> = serde_json::from_value(
                args.get("remoteBooks")
                    .cloned()
                    .unwrap_or_else(|| serde_json::json!([])),
            )
            .map_err(|e| format!("同步书籍数据结构错误：{e}"))?;
            saios_store::novel_sync_merge(root, remote_books)
        }
        "saios_novel_ai_assist" => saios_store::novel_ai_assist(
            root,
            &str_arg(&args, "mode"),
            &str_arg(&args, "bookTitle"),
            &str_arg(&args, "chapterTitle"),
            &str_arg(&args, "outline"),
            &str_arg(&args, "currentText"),
            opt_str_arg(&args, "instruction").as_deref(),
            opt_str_arg(&args, "model").as_deref(),
            opt_str_arg(&args, "bookId").as_deref(),
        ),
        "saios_novel_deconstruct" => crate::dialogue_novel::deconstruct_novel_text(
            root,
            opt_str_arg(&args, "title").as_deref(),
            opt_str_arg(&args, "sourceKind").as_deref(),
            &str_arg(&args, "rawText"),
            opt_str_arg(&args, "model").as_deref(),
        ),
        "saios_novel_templates_list" => Ok(crate::dialogue_novel::list_novel_templates(root)),
        "saios_novel_template_delete" => {
            crate::dialogue_novel::delete_novel_template(root, &str_arg(&args, "id"))
        }
        "saios_novel_template_create_book" => crate::dialogue_novel::create_book_from_template(
            root,
            &str_arg(&args, "templateId"),
            &str_arg(&args, "newTitle"),
            &str_arg(&args, "newPremise"),
            opt_str_arg(&args, "threadId").as_deref(),
            opt_str_arg(&args, "model").as_deref(),
        ),
        "saios_novel_to_script" => crate::dialogue_novel::novel_chapter_to_script(
            root,
            &str_arg(&args, "bookId"),
            &str_arg(&args, "chapterId"),
            args.get("targetDurationSecs")
                .and_then(|v| v.as_u64())
                .map(|n| n as u32),
            opt_str_arg(&args, "styleHint").as_deref(),
            opt_str_arg(&args, "model").as_deref(),
        ),
        "saios_character_list" => Ok(saios_store::character_list(root)),
        "saios_character_save" => {
            let card: saios_store::CharacterCard =
                serde_json::from_value(args.get("card").cloned().unwrap_or(args))
                    .map_err(|e| format!("角色卡结构错误：{e}"))?;
            saios_store::character_save(root, card)
        }
        "saios_character_delete" => saios_store::character_delete(root, &str_arg(&args, "id")),
        "saios_character_ai_persona" => saios_store::character_ai_persona(
            root,
            &str_arg(&args, "seed"),
            opt_str_arg(&args, "model").as_deref(),
        ),
        "saios_comic_list" => Ok(saios_store::comic_list(root)),
        "saios_comic_save" => {
            let project: saios_store::ComicProject =
                serde_json::from_value(args.get("project").cloned().unwrap_or(args))
                    .map_err(|e| format!("漫画分镜数据错误：{e}"))?;
            saios_store::comic_save(root, project)
        }
        "saios_comic_delete" => saios_store::comic_delete(root, &str_arg(&args, "id")),
        "saios_comic_export_pages" => crate::dialogue_agent::export_comic_pages_direct(
            root,
            &str_arg(&args, "comicId"),
            args.get("panelsPerPage")
                .and_then(|v| v.as_u64())
                .unwrap_or(4) as usize,
        ),
        "saios_video_project_list" => Ok(saios_store::video_project_list(root)),
        "saios_video_project_save" => {
            let project: saios_store::VideoProjectRecord =
                serde_json::from_value(args.get("project").cloned().unwrap_or(args))
                    .map_err(|e| format!("视频工程数据错误：{e}"))?;
            saios_store::video_project_save(root, project)
        }
        "saios_video_project_delete" => {
            saios_store::video_project_delete(root, &str_arg(&args, "id"))
        }
        "saios_comic_ai_storyboard" => saios_store::comic_ai_storyboard(
            root,
            &str_arg(&args, "storyIdea"),
            &str_arg(&args, "style"),
            opt_str_arg(&args, "model").as_deref(),
        ),
        "saios_music_list" => Ok(saios_store::music_list(root)),
        "saios_music_save" => {
            let track: saios_store::MusicTrack =
                serde_json::from_value(args.get("track").cloned().unwrap_or(args))
                    .map_err(|e| format!("音乐曲目数据错误：{e}"))?;
            saios_store::music_save(root, track)
        }
        "saios_music_delete" => saios_store::music_delete(root, &str_arg(&args, "id")),
        "saios_music_export_wav" => {
            crate::dialogue_agent::export_music_wav_direct(root, &str_arg(&args, "trackId"))
        }
        "saios_music_ai_compose" => saios_store::music_ai_compose(
            root,
            &str_arg(&args, "style"),
            &str_arg(&args, "mood"),
            &str_arg(&args, "theme"),
            opt_str_arg(&args, "model").as_deref(),
        ),
        "saios_knowledge_list" => Ok(saios_store::knowledge_list(root)),
        "saios_knowledge_add_doc" => {
            let tags: Vec<String> =
                serde_json::from_value(args.get("tags").cloned().unwrap_or(json!([])))
                    .unwrap_or_default();
            saios_store::knowledge_add_doc(
                root,
                &str_arg(&args, "title"),
                &str_arg(&args, "category"),
                &str_arg(&args, "content"),
                tags,
            )
        }
        "saios_knowledge_update_doc" => {
            let tags: Vec<String> =
                serde_json::from_value(args.get("tags").cloned().unwrap_or(json!([])))
                    .unwrap_or_default();
            saios_store::knowledge_update_doc(
                root,
                &str_arg(&args, "id"),
                &str_arg(&args, "title"),
                &str_arg(&args, "category"),
                &str_arg(&args, "content"),
                tags,
            )
        }
        "saios_knowledge_delete_doc" => {
            saios_store::knowledge_delete_doc(root, &str_arg(&args, "id"))
        }
        // 在线知识库检索与桌面端 `knowledge_search` 共用同一条 Rust 通道；
        // 浏览器端通过回环 RPC 也能检索，不再静默返回空数组。
        "knowledge_search" => {
            let base = yz_kernel::api_base_url();
            let hits = resources::fetch_knowledge_search(
                &base,
                &str_arg(&args, "query"),
                usize_arg(&args, "limit", 10),
            )?;
            to_json(hits)
        }
        "saios_knowledge_ask_rag" => saios_store::knowledge_ask_rag(
            root,
            &str_arg(&args, "question"),
            opt_str_arg(&args, "model").as_deref(),
        ),
        "saios_knowledge_graph" => Ok(saios_store::knowledge_graph(root)),
        "saios_resources_overview" => Ok(saios_store::resources_overview_paged(
            root,
            usize_arg(&args, "offset", 0),
            usize_arg(&args, "limit", 200),
            args.get("kind")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty()),
        )),
        "saios_resources_delete_item" => {
            saios_store::resources_delete_item(root, &str_arg(&args, "path"))
        }
        "saios_agent_os_overview" => {
            let runs = ctx.engine.runs("limit=20");
            Ok(saios_store::agent_os_overview(root, Some(&runs)))
        }
        "saios_agent_bots_list" => Ok(saios_store::agent_bots_list(root)),
        "saios_agent_bot_save" => {
            let routing_keywords: Vec<String> = args
                .get("routingKeywords")
                .and_then(|value| serde_json::from_value(value.clone()).ok())
                .unwrap_or_default();
            saios_store::agent_bot_profile_save(
                root,
                opt_str_arg(&args, "botId").as_deref(),
                &str_arg(&args, "name"),
                &str_arg(&args, "description"),
                &str_arg(&args, "instructions"),
                &routing_keywords,
                opt_str_arg(&args, "model").as_deref(),
                opt_str_arg(&args, "skillId").as_deref(),
            )
        }
        "saios_agent_bot_set_enabled" => saios_store::agent_bot_set_enabled(
            root,
            &str_arg(&args, "botId"),
            bool_arg(&args, "enabled", true),
        ),
        "saios_agent_bot_set_workflows" => {
            let allowed: Vec<String> = args
                .get("allowedWorkflows")
                .and_then(|value| serde_json::from_value(value.clone()).ok())
                .unwrap_or_default();
            saios_store::agent_bot_set_workflows(root, &str_arg(&args, "botId"), &allowed)
        }
        "saios_agent_bot_set_dsh_tools" => {
            let allowed: Vec<String> = args
                .get("allowedDshTools")
                .and_then(|value| serde_json::from_value(value.clone()).ok())
                .unwrap_or_default();
            saios_store::agent_bot_set_dsh_tools(root, &str_arg(&args, "botId"), &allowed)
        }
        "saios_agent_bot_handoff" => crate::dialogue_agent::dialogue_agent_bot_handoff(
            root,
            &str_arg(&args, "parentRunId"),
            &str_arg(&args, "targetBotId"),
            &str_arg(&args, "task"),
        ),
        "saios_agent_bot_handoff_status" => {
            crate::dialogue_agent::dialogue_agent_bot_handoff_status(
                root,
                &str_arg(&args, "parentRunId"),
            )
        }
        "saios_agent_os_set_supervision" => saios_store::agent_os_set_supervision(
            root,
            &str_arg(&args, "agentId"),
            opt_str_arg(&args, "supervision").as_deref(),
            args.get("paused").and_then(|v| v.as_bool()),
        ),
        "saios_agent_os_submit_approval" => saios_store::agent_os_submit_approval(
            root,
            &str_arg(&args, "agentId"),
            &str_arg(&args, "action"),
            &str_arg(&args, "risk"),
        ),
        "saios_agent_os_resolve_approval" => saios_store::agent_os_resolve_approval(
            root,
            &str_arg(&args, "approvalId"),
            bool_arg(&args, "approved", false),
        ),

        // ── Story-to-Video OS (P1) ──
        "story_video_list" => crate::story_video_service::list_stories(root),
        "story_video_seed_golden" => crate::story_video_service::seed_golden_story(root),
        "story_video_draft_screenplay" => {
            let payload: crate::story_video_service::DraftScreenplayArgs =
                serde_json::from_value(args).map_err(|e| format!("剧本草稿参数错误：{e}"))?;
            crate::story_video_service::draft_screenplay(root, payload)
        }
        "story_video_create_from_novel" => {
            let payload: crate::story_video_service::CreateFromNovelArgs =
                serde_json::from_value(args).map_err(|e| format!("建剧参数错误：{e}"))?;
            crate::story_video_service::create_from_novel(root, payload)
        }
        "story_video_update_asset_spec" => {
            let payload: crate::story_video_service::UpdateAssetSpecArgs =
                serde_json::from_value(args).map_err(|e| format!("资产设定参数错误：{e}"))?;
            crate::story_video_service::update_asset_spec(root, payload)
        }
        "story_video_detail" => {
            crate::story_video_service::story_detail(root, &str_arg(&args, "storyId"))
        }
        "story_video_update_shot" => {
            let payload: crate::story_video_service::UpdateShotArgs =
                serde_json::from_value(args).map_err(|e| format!("镜头编辑参数错误：{e}"))?;
            crate::story_video_service::update_shot(root, payload)
        }
        "story_video_compile_shot" => {
            let overrides: Option<yz_story_video::compiler::ReferencePackOverrides> = args
                .get("overrides")
                .filter(|v| !v.is_null())
                .cloned()
                .map(serde_json::from_value)
                .transpose()
                .map_err(|e| format!("ReferencePack 覆盖参数错误：{e}"))?;
            crate::story_video_service::compile_shot(
                root,
                &str_arg(&args, "storyId"),
                &str_arg(&args, "shotId"),
                opt_str_arg(&args, "targetProtocol").as_deref(),
                overrides,
            )
        }
        "story_video_generate_asset_visual" => crate::story_video_service::generate_asset_visual(
            root,
            &str_arg(&args, "storyId"),
            &str_arg(&args, "assetId"),
            opt_str_arg(&args, "customPrompt").as_deref(),
        ),
        "story_video_generate_keyframe" => crate::story_video_service::generate_keyframe(
            root,
            &str_arg(&args, "storyId"),
            &str_arg(&args, "shotId"),
        ),
        "story_video_generate_video" => {
            let payload: crate::story_video_service::GenerateVideoArgs =
                serde_json::from_value(args).map_err(|e| format!("视频生成参数错误：{e}"))?;
            crate::story_video_service::generate_video(root, payload)
        }
        "story_video_sync_video_take" => crate::story_video_service::sync_video_take(
            root,
            &str_arg(&args, "storyId"),
            &str_arg(&args, "takeId"),
        ),
        "story_video_commit_shot" => crate::story_video_service::commit_shot(
            root,
            &str_arg(&args, "storyId"),
            &str_arg(&args, "shotId"),
            &str_arg(&args, "takeId"),
            opt_str_arg(&args, "humanOverrideReason").as_deref(),
        ),
        "story_video_export_episode" => crate::story_video_service::export_episode(
            &ctx.app.data,
            &str_arg(&args, "storyId"),
            bool_arg(&args, "allowKeyframeFallback", false),
            bool_arg(&args, "burnSubtitles", false),
            bool_arg(&args, "includeVoiceAudio", true),
            opt_str_arg(&args, "bgmMood").as_deref(),
        ),
        "story_video_nkg_snapshot" => crate::story_video_service::nkg_snapshot(
            root,
            &str_arg(&args, "storyId"),
            args.get("dayIndex")
                .and_then(|v| v.as_i64())
                .map(|n| n as i32),
            args.get("clockOrder")
                .and_then(|v| v.as_i64())
                .map(|n| n as i32),
        ),
        "story_video_nkg_upsert_relation" => {
            let payload: crate::story_video_service::NkgUpsertRelationArgs =
                serde_json::from_value(args).map_err(|e| format!("时态关系参数错误：{e}"))?;
            crate::story_video_service::nkg_upsert_relation(root, payload)
        }
        "story_video_nkg_upsert_knowledge" => {
            let payload: crate::story_video_service::NkgUpsertKnowledgeArgs =
                serde_json::from_value(args).map_err(|e| format!("角色认知参数错误：{e}"))?;
            crate::story_video_service::nkg_upsert_knowledge(root, payload)
        }
        "story_video_nkg_add_causal_edge" => {
            let payload: crate::story_video_service::NkgAddCausalEdgeArgs =
                serde_json::from_value(args).map_err(|e| format!("因果边参数错误：{e}"))?;
            crate::story_video_service::nkg_add_causal_edge(root, payload)
        }
        "story_video_asset_upsert_state" => {
            let payload: crate::story_video_service::AssetUpsertStateArgs =
                serde_json::from_value(args).map_err(|e| format!("资产时间态参数错误：{e}"))?;
            crate::story_video_service::asset_upsert_state(root, payload)
        }
        "story_video_asset_activate_version" => crate::story_video_service::asset_activate_version(
            root,
            &str_arg(&args, "storyId"),
            &str_arg(&args, "assetId"),
            &str_arg(&args, "versionId"),
        ),
        "story_video_rollback_shot" => crate::story_video_service::rollback_shot(
            root,
            &str_arg(&args, "storyId"),
            &str_arg(&args, "shotId"),
        ),
        "story_video_deep_review_shot" => crate::story_video_service::deep_review_shot(
            root,
            &str_arg(&args, "storyId"),
            &str_arg(&args, "shotId"),
            opt_str_arg(&args, "takeId").as_deref(),
            bool_arg(&args, "runVlm", true),
        ),
        "story_video_apply_repair" => crate::story_video_service::apply_repair(
            root,
            &str_arg(&args, "storyId"),
            &str_arg(&args, "shotId"),
            opt_str_arg(&args, "reportId").as_deref(),
            opt_str_arg(&args, "preferredVideoEngine").as_deref(),
        ),
        "story_video_generate_shot_audio" => crate::story_video_service::generate_shot_audio(
            root,
            &str_arg(&args, "storyId"),
            &str_arg(&args, "shotId"),
            opt_str_arg(&args, "voice").as_deref(),
            opt_str_arg(&args, "customText").as_deref(),
        ),
        "story_video_experience_create" => {
            let payload: crate::story_video_service::ExperienceCreateArgs =
                serde_json::from_value(args).map_err(|e| format!("生产经验参数错误：{e}"))?;
            crate::story_video_service::experience_create(root, payload)
        }
        "story_video_experience_update_status" => {
            crate::story_video_service::experience_update_status(
                root,
                &str_arg(&args, "storyId"),
                &str_arg(&args, "experienceId"),
                &str_arg(&args, "status"),
            )
        }
        "story_video_experience_delete" => crate::story_video_service::experience_delete(
            root,
            &str_arg(&args, "storyId"),
            &str_arg(&args, "experienceId"),
        ),

        // ── 视频技术体检 ──
        "video_checkup_capabilities" => Ok(crate::video_checkup::capabilities()),
        "video_checkup_start" => crate::video_checkup::start_scan_with_scope(
            root,
            &str_arg(&args, "storyId"),
            opt_str_arg(&args, "shotId").as_deref(),
            opt_str_arg(&args, "scope").as_deref(),
            &crate::video_checkup::CheckupOptions::default(),
        ),
        "video_checkup_content_summary" => {
            crate::video_checkup::content_summary(root, &str_arg(&args, "storyId"))
        }
        "video_checkup_job" => crate::video_checkup::job_status(root, &str_arg(&args, "jobId")),
        "video_checkup_scan_file" => crate::video_checkup::scan_file_to_report(
            root,
            std::path::Path::new(&str_arg(&args, "path")),
        ),
        "video_checkup_cancel" => Ok(json!(crate::video_checkup::cancel_job(&str_arg(
            &args, "jobId"
        )))),
        "video_checkup_apply" => crate::video_checkup::apply_repair(
            root,
            &str_arg(&args, "reportId"),
            &str_arg(&args, "repairId"),
        ),
        "video_checkup_export_redraw" => {
            crate::video_checkup::export_redraw_job(root, &str_arg(&args, "reportId"))
        }
        "fetch_live_hot_topics_cmd" => {
            let per_source = args
                .get("perSource")
                .and_then(|v| v.as_u64())
                .map(|n| n as usize)
                .unwrap_or(8);
            to_json(crate::hot_topics::fetch_live_hot_topics(per_source))
        }
        "video_checkup_reports" => Ok(crate::video_checkup::list_reports(
            root,
            opt_str_arg(&args, "storyId").as_deref(),
            opt_str_arg(&args, "shotId").as_deref(),
            args.get("limit").and_then(|v| v.as_u64()).unwrap_or(20) as usize,
        )),

        // ── Embedded Harness Engine ──
        "engine_status" => Ok(ctx.engine.status()),
        "engine_health" => Ok(ctx.engine.health()),
        "engine_runs" => Ok(ctx.engine.runs(&str_arg(&args, "query"))),
        "engine_run_detail" => ctx.engine.run_detail(&str_arg(&args, "dir")),
        "engine_run_trace" => ctx.engine.run_trace(&str_arg(&args, "dir")),
        "engine_traces" => Ok(ctx.engine.traces(opt_str_arg(&args, "label").as_deref())),
        "engine_checkpoints" => Ok(ctx.engine.checkpoints(&str_arg(&args, "dir"))),
        "engine_diff" => ctx
            .engine
            .diff(&str_arg(&args, "dir"), &str_arg(&args, "round")),
        "engine_tools_audit" => Ok(ctx.engine.tools_audit(
            opt_str_arg(&args, "dir").as_deref(),
            opt_str_arg(&args, "label").as_deref(),
            usize_arg(&args, "limit", 200),
        )),
        "engine_scorecard" => Ok(ctx.engine.scorecard(
            opt_str_arg(&args, "label").as_deref(),
            opt_str_arg(&args, "model").as_deref(),
        )),
        "engine_templates" => Ok(ctx.engine.templates()),
        "engine_benchmarks" => Ok(ctx.engine.benchmarks()),
        "engine_pipelines" => Ok(ctx.engine.pipelines()),
        "engine_pipeline_status" => ctx.engine.pipeline_status(&str_arg(&args, "id")),
        "engine_pipeline_run" => {
            gate_planner()?;
            ctx.engine
                .pipeline_run(args.get("body").cloned().unwrap_or(args))
        }
        "engine_start" => {
            gate_planner()?;
            ctx.engine.start(args.get("body").cloned().unwrap_or(args))
        }
        "engine_cancel" => ctx.engine.cancel(args.get("body").cloned().unwrap_or(args)),
        "engine_resume" => {
            gate_planner()?;
            ctx.engine.resume(args.get("body").cloned().unwrap_or(args))
        }
        "engine_memory" => ctx.engine.memory(),
        "engine_memory_write" => ctx.engine.memory_write(&str_arg(&args, "content")),
        "engine_start_engine" => {
            ctx.engine.start_engine();
            Ok(ctx.engine.status())
        }
        "engine_shutdown" => {
            ctx.engine.shutdown();
            Ok(json!({"stopped": true}))
        }

        "browser_state" => Ok(json!({
            "available": false,
            "visible": false,
            "detached": false,
            "activeTabId": null,
            "profileDir": root.join("browser-profile").to_string_lossy().into_owned(),
            "tabs": [],
            "bounds": { "x": 280, "y": 112, "width": 720, "height": 600 }
        })),
        "browser_classify_risk" => to_json(crate::browser_engine::classify_action_risk(
            &str_arg(&args, "action"),
            &str_arg(&args, "targetLabel"),
            &str_arg(&args, "text"),
        )),

        _ => Err(format!("未知 RPC 命令：{method}")),
    }
}

#[inline(never)]
fn dispatch_submit_muse_video(root: &Path, args: &Value) -> Result<Value, String> {
    let config = crate::resolve_muse_video_config(root).ok_or_else(|| {
        "还没有配置视频服务：模型中心 → 添加一个「视频生成」类型的服务".to_owned()
    })?;
    let prompt = str_arg(args, "prompt");
    let duration = args.get("duration").and_then(|v| v.as_u64()).unwrap_or(4) as u32;
    let landscape = args
        .get("landscape")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    let first_image = opt_str_arg(args, "firstImage");
    let first = first_image.as_deref().map(std::path::Path::new);
    to_json(crate::muse_video::submit(
        &config, &prompt, duration, landscape, first,
    )?)
}

#[inline(never)]
fn dispatch_poll_muse_video(root: &Path, args: &Value) -> Result<Value, String> {
    let config = crate::resolve_muse_video_config(root).ok_or_else(|| {
        "还没有配置视频服务：模型中心 → 添加一个「视频生成」类型的服务".to_owned()
    })?;
    let videos = root.join("videos");
    let id = str_arg(args, "id");
    to_json(crate::muse_video::poll(&config, &videos, &id)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loopback_origin_fence_blocks_remote_origins() {
        assert!(is_loopback_origin(""));
        assert!(is_loopback_origin("http://localhost:5173"));
        assert!(is_loopback_origin("http://127.0.0.1:5173"));
        assert!(!is_loopback_origin("https://evil.example.com"));
        assert!(!is_loopback_origin("http://192.168.1.50:5173"));
        // Q1：精确解析 —— 前缀撞车不再放行。
        assert!(!is_loopback_origin("http://tauri.localhost.example.com"));
        assert!(!is_loopback_origin("http://127.0.0.1.evil.com:5173"));
        assert!(!is_loopback_origin("ftp://127.0.0.1"));
        assert!(!is_loopback_origin("127.0.0.1"));
        // IPv6 括号地址带端口也要放行。
        assert!(is_loopback_origin("http://[::1]:5173"));
        assert!(is_loopback_origin("tauri://localhost"));
    }

    #[test]
    fn rpc_token_gate_rejects_empty_or_wrong_token() {
        let token = rpc_token();
        assert!(token.starts_with("yc-"), "令牌应有固定前缀");
        assert!(rpc_authorized(token));
        assert!(!rpc_authorized(""));
        assert!(!rpc_authorized("yc-wrong"));
        assert!(!rpc_authorized(&token.to_uppercase()), "大小写敏感");
    }

    #[test]
    fn safe_asset_path_rejects_traversal_and_outside_files() {
        // 用仓库内 .tmp 做隔离夹具：部分 Windows 环境对系统 temp 目录有额外 ACL 限制。
        let fixture_root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../.tmp/test-fixtures");
        std::fs::create_dir_all(&fixture_root).unwrap();
        let fixture_root = std::fs::canonicalize(&fixture_root).unwrap();
        let root = fixture_root.join(format!("yz-asset-fence-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(root.join("assets")).unwrap();
        let good = root.join("assets").join("demo.png");
        std::fs::write(&good, b"png").unwrap();
        let bad = fixture_root.join(format!(
            "outside-secret-{}.txt",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::write(&bad, b"secret").unwrap();

        assert!(is_safe_asset_path(&root, &good).is_some());
        assert!(is_safe_asset_path(&root, &bad).is_none());
        let sneaky = root
            .join("assets")
            .join("..")
            .join("..")
            .join(bad.file_name().unwrap());
        assert!(is_safe_asset_path(&root, &sneaky).is_none());

        assert_eq!(
            check_asset_path(&root, &good),
            AssetPathCheck::Allowed(std::fs::canonicalize(&good).unwrap())
        );
        assert_eq!(check_asset_path(&root, &bad), AssetPathCheck::Forbidden);
        assert_eq!(check_asset_path(&root, &sneaky), AssetPathCheck::Forbidden);

        let missing_in_allowed = root.join("assets").join("deleted-history-edit.png");
        assert_eq!(
            check_asset_path(&root, &missing_in_allowed),
            AssetPathCheck::MissingInAllowedRoot
        );

        let missing_sneaky = root.join("assets").join("..").join("missing-outside.png");
        assert_eq!(
            check_asset_path(&root, &missing_sneaky),
            AssetPathCheck::Forbidden
        );

        // 非媒体记录：即使位于受控媒体目录内也不得读取（工程元数据/账本/配置/凭据）。
        let metadata = root.join("assets").join("notes.json");
        std::fs::write(&metadata, b"{}").unwrap();
        assert_eq!(
            check_asset_path(&root, &metadata),
            AssetPathCheck::Forbidden
        );
        let ledger = root.join("assets").join("novels.db");
        std::fs::write(&ledger, b"db").unwrap();
        assert_eq!(check_asset_path(&root, &ledger), AssetPathCheck::Forbidden);
        let scriptable = root.join("assets").join("diagram.svg");
        std::fs::write(&scriptable, b"<svg/>").unwrap();
        assert!(
            is_safe_asset_path(&root, &scriptable).is_some(),
            "SVG 设计素材应可预览（响应带 sandbox CSP）"
        );

        // 数据根下的私有目录（含 .rpc-token / 工程库）不再是媒体根。
        std::fs::create_dir_all(root.join("saios")).unwrap();
        let token = root.join("saios").join(".rpc-token");
        std::fs::write(&token, b"yc-secret").unwrap();
        assert_eq!(check_asset_path(&root, &token), AssetPathCheck::Forbidden);
        let db = root.join("saios").join("novels.db");
        std::fs::write(&db, b"db").unwrap();
        assert_eq!(check_asset_path(&root, &db), AssetPathCheck::Forbidden);

        // 音视频继续允许，并带 Range。
        let clip = root.join("videos").join("demo.mp4");
        std::fs::create_dir_all(root.join("videos")).unwrap();
        std::fs::write(&clip, b"mp4").unwrap();
        assert!(is_safe_asset_path(&root, &clip).is_some());
        assert_eq!(parse_byte_range("bytes=0-1", 3), Ok(Some((0, 1))));

        let headers = media_security_headers();
        assert!(headers.contains("X-Content-Type-Options: nosniff"));
        assert!(headers.contains("sandbox"));

        let _ = std::fs::remove_file(&bad);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn byte_range_parser_supports_explicit_open_suffix_and_bounds() {
        assert_eq!(parse_byte_range("bytes=0-99", 1000), Ok(Some((0, 99))));
        assert_eq!(parse_byte_range("bytes=100-", 1000), Ok(Some((100, 999))));
        assert_eq!(
            parse_byte_range("bytes=0-", 10 * 1024 * 1024),
            Ok(Some((0, MAX_OPEN_RANGE_CHUNK - 1)))
        );
        assert_eq!(parse_byte_range("bytes=-200", 1000), Ok(Some((800, 999))));
        assert_eq!(parse_byte_range("bytes=1000-", 1000), Err(()));
        assert_eq!(parse_byte_range("bytes=500-200", 1000), Err(()));
        assert_eq!(parse_byte_range("", 1000), Ok(None));
    }

    #[test]
    fn http_worker_stack_size_is_at_least_8_mib() {
        const {
            assert!(HTTP_WORKER_STACK_BYTES >= 8 * 1024 * 1024);
        }
    }
}
