//! harness 的 HTTP 传输层（`harness-rs serve`）：TCP 监听、请求头解析与限流、
//! 令牌闸、CORS、SSE 事件流。只在 `http` feature 下编译。
//!
//! 业务逻辑全部在父模块 `server`（进程内 `core::Engine` 也直接调那些函数），
//! 这里不放任何业务判断：新增接口时，逻辑写在 `server`，这里只加路由分支。

use super::*;

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::time::{Duration, Instant};

use crate::server_events::{read_new_lines_bounded, tail_lines_start, SSE_TAIL_LINES};

pub(super) fn sse_data_frame(line: &str) -> String {
    format!("data: {line}\n\n")
}

pub(super) const SSE_PING: &str = ": ping\n\n";

/// SSE：先补发 `events.jsonl` 已有的完整行，之后每 500ms 追新增行，每 10s 一个 ping。
///
/// 不能用 `respond()`：它带 `Content-Length` 并关连接，而事件流是无限长的。
/// 退出条件只有三个：写失败（客户端断了）、30 分钟没有新事件、或者进程结束。
fn stream_events(stream: &mut TcpStream, dir: &Path) {
    if !dir.join("state.json").exists() {
        respond(
            stream,
            404,
            &json!({"error": format!("no state.json in {}", dir.display())}).to_string(),
        );
        return;
    }
    let head = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\
         Cache-Control: no-cache\r\nConnection: keep-alive\r\n\
         {}X-Accel-Buffering: no\r\n\r\n",
        cors_allow_origin_line()
    );
    if stream.write_all(head.as_bytes()).is_err() || stream.flush().is_err() {
        return;
    }
    let _ = stream.set_nodelay(true);

    let path = dir.join("events.jsonl");
    // F5：初次重放不再从 offset 0 补发全部历史，而是「末尾 SSE_TAIL_LINES 行 +
    // 首帧如实标注省略数」。控制行用 `type`（不是 kind）：前端 parseEventLine 要求
    // record.type 非空，且 hook 会把它当控制行、不抬高 eventsRaw。
    let (tail_start, omitted) = tail_lines_start(&path, SSE_TAIL_LINES).unwrap_or((0, 0));
    if omitted > 0 {
        let control = json!({
            "seq": 0, "time": "", "type": "harness/log-window",
            "data": {"omitted": omitted}
        });
        if stream
            .write_all(sse_data_frame(&control.to_string()).as_bytes())
            .is_err()
            || stream.flush().is_err()
        {
            return;
        }
    }
    let mut offset: u64 = tail_start;
    let mut last_event = Instant::now();
    let mut last_ping = Instant::now();
    loop {
        // 文件还不存在（run 刚建、还没写第一条事件）是正常情况，下一轮再看。
        // 用有界读取：单次最多 256KB / 500 行，长 run 不会把整个事件文件读进内存。
        if let Ok((lines, next, _truncated)) = read_new_lines_bounded(&path, offset) {
            offset = next;
            if !lines.is_empty() {
                for line in lines {
                    if stream.write_all(sse_data_frame(&line).as_bytes()).is_err() {
                        return;
                    }
                }
                if stream.flush().is_err() {
                    return;
                }
                last_event = Instant::now();
            }
        }
        if last_ping.elapsed() >= Duration::from_secs(10) {
            if stream.write_all(SSE_PING.as_bytes()).is_err() || stream.flush().is_err() {
                return;
            }
            last_ping = Instant::now();
        }
        if last_event.elapsed() >= Duration::from_secs(30 * 60) {
            return;
        }
        std::thread::sleep(Duration::from_millis(500));
    }
}

thread_local! {
    /// 当前连接请求的 Origin。`handle` 在读完头部后写入；`respond` / SSE 头读它拼 CORS 头。
    /// 不放进 ServerConfig：Origin 是每请求的值，而 cfg 是整个 serve 共享的。
    static REQ_ORIGIN: std::cell::RefCell<Option<String>> = const { std::cell::RefCell::new(None) };
}

fn set_req_origin(origin: Option<&str>) {
    REQ_ORIGIN.with(|cell| *cell.borrow_mut() = origin.map(|v| v.trim().to_owned()));
}

/// 从原始请求头里取一个字段值（字段名大小写不敏感，**值保留原样**：
/// CORS 要求 `Access-Control-Allow-Origin` 与请求 Origin 逐字节一致）。
fn header_value(headers: &str, name: &str) -> Option<String> {
    headers.lines().find_map(|line| {
        let (key, value) = line.split_once(':')?;
        if key.trim().eq_ignore_ascii_case(name) {
            Some(value.trim().to_owned())
        } else {
            None
        }
    })
}

fn is_loopback_origin(origin: &str) -> bool {
    let rest = origin
        .strip_prefix("http://")
        .or_else(|| origin.strip_prefix("https://"))
        .unwrap_or("");
    let authority = rest.split('/').next().unwrap_or("");
    let host = if let Some(inner) = authority.strip_prefix('[') {
        inner.split(']').next().unwrap_or("")
    } else {
        authority.split(':').next().unwrap_or("")
    };
    matches!(host, "127.0.0.1" | "localhost" | "::1") || host.starts_with("127.")
}

/// 来源白名单：`YC_HARNESS_ALLOWED_ORIGINS`（逗号分隔）覆盖；默认只放行回环来源
/// —— vite preview 的 `http://127.0.0.1:<port>` 必须能用，其它来源一律不允许。
fn origin_allowed(origin: &str) -> bool {
    let normalized = origin.trim().to_ascii_lowercase();
    if let Ok(list) = std::env::var("YC_HARNESS_ALLOWED_ORIGINS") {
        if list
            .split(',')
            .any(|v| !v.trim().is_empty() && v.trim().to_ascii_lowercase() == normalized)
        {
            return true;
        }
    }
    is_loopback_origin(&normalized)
}

/// 本次响应的 CORS 头：命中白名单就回显该 Origin；否则回 `null`。
/// **绝不再返回 `*`** —— 独立 serve 能读账本、能提交任务，`*` 等于把本机端口开放给任意网页。
fn cors_allow_origin_line() -> String {
    let echoed = REQ_ORIGIN
        .with(|cell| cell.borrow().clone())
        .filter(|origin| origin_allowed(origin));
    format!(
        "Access-Control-Allow-Origin: {}\r\n",
        echoed.unwrap_or_else(|| "null".to_owned())
    )
}

fn respond(stream: &mut TcpStream, code: u16, body: &str) {
    let reason = match code {
        200 => "OK",
        400 => "Bad Request",
        404 => "Not Found",
        405 => "Method Not Allowed",
        _ => "Error",
    };
    let _ = write!(
        stream,
        "HTTP/1.1 {code} {reason}\r\nContent-Type: application/json; charset=utf-8\r\n\
         Content-Length: {}\r\nCache-Control: no-store\r\n\
         {}\
         Access-Control-Allow-Methods: GET, POST, DELETE, OPTIONS\r\n\
         Access-Control-Allow-Headers: Content-Type, X-Harness-Token\r\n\
         Connection: close\r\n\r\n{body}",
        body.len(),
        cors_allow_origin_line(),
    );
}

/// serve 的读超时：请求头 10 秒、之后每次读 30 秒（对齐 Python 版）。
/// 事件流（stream_events）自己设 30 秒读超时，但写不超时 —— 不能用 30 秒写死整条连接。
fn set_rw_timeouts(stream: &TcpStream) {
    let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(30)));
    let _ = stream.set_write_timeout(Some(std::time::Duration::from_secs(30)));
}

/// serve 并发计数（模块级：down/up 必须操作同一个计数）。
static SERVE_LIVE_CONNS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// serve 的连接闸：原子计数限并发，拿不到槽位就明确回 503，
/// 而不是让第 65 个 socket 挂着「连接成功但永不响应」（那比拒绝更糟）。
fn serve_conns_down(max: usize) -> bool {
    let mut current = SERVE_LIVE_CONNS.load(std::sync::atomic::Ordering::Relaxed);
    loop {
        if current >= max {
            return false;
        }
        match SERVE_LIVE_CONNS.compare_exchange_weak(
            current,
            current + 1,
            std::sync::atomic::Ordering::Acquire,
            std::sync::atomic::Ordering::Relaxed,
        ) {
            Ok(_) => return true,
            Err(next) => current = next,
        }
    }
}

fn serve_conns_up() {
    SERVE_LIVE_CONNS.fetch_sub(1, std::sync::atomic::Ordering::Release);
}

/// 并发上限：默认 64，`YC_HARNESS_MAX_CONNS` 覆盖（测试用小值）。
fn serve_max_conns() -> usize {
    std::env::var("YC_HARNESS_MAX_CONNS")
        .ok()
        .and_then(|v| v.trim().parse().ok())
        .filter(|v: &usize| (1..=512).contains(v))
        .unwrap_or(64)
}

/// 可选访问令牌：设了 `YC_HARNESS_TOKEN` 就要求 `X-Harness-Token` 完全一致。
/// 默认不设 —— 监听器只绑回环，本机的其他用户进程仍可能连上，这是它唯一暴露面。
fn serve_token_ok(headers: &str) -> bool {
    match std::env::var("YC_HARNESS_TOKEN") {
        Ok(expected) if !expected.trim().is_empty() => headers.lines().any(|l| {
            l.to_ascii_lowercase()
                .strip_prefix("x-harness-token:")
                .is_some_and(|v| v.trim() == expected.trim())
        }),
        _ => true,
    }
}

/// F7：请求行 / 头部字节与行数上限，以及从 accept 到读完请求头的绝对时限。
/// 单次 `read_line` 超时会被滴灌反复重置，所以这里另记一个不重置的 deadline。
pub(super) const MAX_REQUEST_LINE_BYTES: usize = 8 * 1024;
pub(super) const MAX_HEADER_BYTES: usize = 64 * 1024;
pub(super) const MAX_HEADER_LINES: usize = 128;
const HEADER_READ_DEADLINE: Duration = Duration::from_secs(10);

fn respond_431(stream: &mut TcpStream) {
    let _ = write!(
        stream,
        "HTTP/1.1 431 Request Header Fields Too Large\r\n\
         {}Content-Length: 0\r\nConnection: close\r\n\r\n",
        cors_allow_origin_line()
    );
}

fn handle(mut stream: TcpStream, cfg: &ServerConfig, queue: &Arc<Mutex<QueueState>>) {
    // 读请求头/体给 10 秒：发半截请求的 socket 不能永久占住工作线程
    let _ = stream.set_read_timeout(Some(HEADER_READ_DEADLINE));
    // 绝对截止：滴灌式慢速发送不能靠持续重置单次读超时占住 64 个连接槽位。
    let header_deadline = Instant::now() + HEADER_READ_DEADLINE;
    let mut reader = BufReader::new(match stream.try_clone() {
        Ok(s) => s,
        Err(_) => return,
    });
    let mut request_line = String::new();
    // 读超时/读失败（半截请求、慢连接）：静默关掉连接，不发响应。
    // 既有 half_sent_request_line_times_out... 断言这种情况不应收到任何字节。
    if reader.read_line(&mut request_line).is_err() {
        return;
    }
    // 只有「确实读到了内容却越界」才回 431，让客户端知道是被拒而不是断线。
    if request_line.len() > MAX_REQUEST_LINE_BYTES || Instant::now() > header_deadline {
        respond_431(&mut stream);
        return;
    }
    let parts: Vec<&str> = request_line.split_whitespace().collect();
    if parts.len() < 2 {
        return;
    }
    let method = parts[0];
    let target = parts[1];
    let (path, query) = match target.split_once('?') {
        Some((p, q)) => (p, q),
        None => (target, ""),
    };

    // 读掉头，POST 时把 body 也读进来。三个上限 + 绝对截止一起收束缓冲区。
    let mut content_length = 0usize;
    let mut headers_text = String::new();
    let mut header_lines = 0usize;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).is_err() {
            return;
        }
        if line.trim().is_empty() {
            break;
        }
        headers_text.push_str(&line);
        header_lines += 1;
        if headers_text.len() > MAX_HEADER_BYTES
            || header_lines > MAX_HEADER_LINES
            || Instant::now() > header_deadline
        {
            respond_431(&mut stream);
            return;
        }
        if let Some(v) = line.to_lowercase().strip_prefix("content-length:") {
            content_length = v.trim().parse().unwrap_or(0);
        }
    }
    // 每请求记录 Origin，供 respond / SSE 头拼 CORS 回显（进程内 Engine 不进这里）。
    let origin = header_value(&headers_text, "origin");
    set_req_origin(origin.as_deref());
    // OPTIONS 预检先答：它不带自定义头（包括 X-Harness-Token）、也没 body，
    // 必须排在 413/令牌闸之前 —— 否则设了 YC_HARNESS_TOKEN 会让浏览器所有
    // POST/DELETE 卡死在预检 401（实测会打断预览页与脚本）。
    // 但来源必须命中白名单：不能让任意网页预检通过后再带令牌打写接口。
    if method == "OPTIONS" {
        let allowed = origin.as_deref().is_some_and(origin_allowed);
        if !allowed {
            let _ = write!(
                stream,
                "HTTP/1.1 403 Forbidden\r\n{}Content-Length: 0\r\nConnection: close\r\n\r\n",
                cors_allow_origin_line()
            );
            return;
        }
        let _ = write!(
            stream,
            "HTTP/1.1 204 No Content\r\n{}\
             Access-Control-Allow-Methods: GET, POST, DELETE, OPTIONS\r\n\
             Access-Control-Allow-Headers: Content-Type, X-Harness-Token\r\n\
             Content-Length: 0\r\nConnection: close\r\n\r\n",
            cors_allow_origin_line()
        );
        return;
    }
    // 写接口（POST/DELETE）跨站防护：带 Origin 的浏览器请求必须命中白名单；
    // 无 Origin 的本机 CLI/curl 请求仍要过令牌闸（下面）。
    let is_write = matches!(method, "POST" | "DELETE");
    if is_write {
        if let Some(value) = origin.as_deref() {
            if !origin_allowed(value) {
                let _ = write!(
                    stream,
                    "HTTP/1.1 403 Forbidden\r\n{}Content-Length: 0\r\nConnection: close\r\n\r\n",
                    cors_allow_origin_line()
                );
                return;
            }
        }
    }
    // 请求体上限：默认 8MB，`YC_HARNESS_MAX_BODY` 覆盖。超限直接拒绝，
    // 不把那么大一个 JSON 读进内存再解析。
    let max_body = std::env::var("YC_HARNESS_MAX_BODY")
        .ok()
        .and_then(|v| v.trim().parse::<usize>().ok())
        .filter(|v| (1024..=64 * 1024 * 1024).contains(v))
        .unwrap_or(8 * 1024 * 1024);
    if content_length > max_body {
        let _ = write!(
            stream,
            "HTTP/1.1 413 Payload Too Large\r\n{}Content-Length: 0\r\nConnection: close\r\n\r\n",
            cors_allow_origin_line()
        );
        return;
    }
    if !serve_token_ok(&headers_text) {
        let _ = write!(
            stream,
            "HTTP/1.1 401 Unauthorized\r\n{}Content-Length: 0\r\nConnection: close\r\n\r\n",
            cors_allow_origin_line()
        );
        return;
    }
    let mut body = vec![0u8; content_length];
    if content_length > 0 {
        // 头部读完还不够：慢 body 同样不能绕过 accept 起的绝对截止。
        let remaining = header_deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            respond_431(&mut stream);
            return;
        }
        let _ = stream.set_read_timeout(Some(remaining));
        let _ = reader.read_exact(&mut body);
    }
    // 进路由前换成 30 秒读写超时：响应写慢半拍的本地服务也该有上限；
    // 事件流每 10 秒有 ping，30 秒写超时只会掐掉真死掉的连接。
    set_rw_timeouts(&stream);

    match (method, path) {
        ("GET", "/api/health") => {
            let body =
                json!({"ok": true, "service": "harness-rs", "version": env!("CARGO_PKG_VERSION")});
            respond(&mut stream, 200, &body.to_string());
        }
        ("GET", "/api/runs") => {
            let q = queue.lock().unwrap();
            let body = runs_response(&cfg.runs_root, &q, &parse_run_query(query));
            respond(&mut stream, 200, &body.to_string());
        }
        ("GET", "/api/templates") => {
            let body = templates_response(cfg.templates_dir.as_deref());
            respond(&mut stream, 200, &body.to_string());
        }
        ("GET", "/api/benchmarks") => {
            let body = benchmarks_response(cfg.benchmarks_dir.as_deref(), &cfg.runs_root);
            respond(&mut stream, 200, &body.to_string());
        }
        ("POST", "/api/benchmark") => match run_benchmark(&body, cfg, queue) {
            Ok(v) => respond(&mut stream, 200, &v.to_string()),
            Err(e) => respond(&mut stream, 400, &json!({"error": e}).to_string()),
        },
        ("POST", "/api/benchmarks/import-arc") => {
            let req: Value = serde_json::from_slice(&body).unwrap_or(json!({}));
            let Some(path) = req.get("path").and_then(|v| v.as_str()) else {
                respond(
                    &mut stream,
                    400,
                    &json!({"error": "missing path"}).to_string(),
                );
                return;
            };
            let suite = req.get("suite").and_then(|v| v.as_str());
            let force = req.get("force").and_then(|v| v.as_bool()).unwrap_or(false);
            match cfg.benchmarks_dir.as_deref() {
                Some(dir) => match import_arc(Path::new(path), dir, suite, force) {
                    Ok(v) => respond(&mut stream, 200, &v.to_string()),
                    Err(e) => respond(&mut stream, 400, &json!({"error": e}).to_string()),
                },
                None => respond(
                    &mut stream,
                    400,
                    &json!({"error": "benchmarks directory not found"}).to_string(),
                ),
            }
        }
        ("POST", "/api/benchmarks/import-arc-dir") => {
            let req: Value = serde_json::from_slice(&body).unwrap_or(json!({}));
            let Some(dir) = req.get("dir").and_then(|v| v.as_str()) else {
                respond(
                    &mut stream,
                    400,
                    &json!({"error": "missing dir"}).to_string(),
                );
                return;
            };
            let prefix = req
                .get("prefix")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty());
            let force = req.get("force").and_then(|v| v.as_bool()).unwrap_or(false);
            match cfg.benchmarks_dir.as_deref() {
                Some(bench) => match import_arc_dir(Path::new(dir), bench, prefix, force) {
                    Ok(v) => respond(&mut stream, 200, &v.to_string()),
                    Err(e) => respond(&mut stream, 400, &json!({"error": e}).to_string()),
                },
                None => respond(
                    &mut stream,
                    400,
                    &json!({"error": "benchmarks directory not found"}).to_string(),
                ),
            }
        }
        ("POST", "/api/scorecard/snapshot") => match snapshot_scorecard(&cfg.runs_root, &body) {
            Ok(v) => respond(&mut stream, 200, &v.to_string()),
            Err(e) => respond(&mut stream, 400, &json!({"error": e}).to_string()),
        },
        ("GET", "/api/scorecard/history") => {
            let label = query_param(query, "label").filter(|v| !v.trim().is_empty());
            let limit = query_param(query, "limit")
                .and_then(|v| v.trim().parse::<usize>().ok())
                .unwrap_or(20)
                .clamp(1, 200);
            let body = scorecard_history(&cfg.runs_root, label.as_deref(), limit);
            respond(&mut stream, 200, &body.to_string());
        }
        ("GET", "/api/leaderboard") => {
            respond(&mut stream, 200, &leaderboard(&cfg.runs_root).to_string());
        }
        ("GET", "/api/report") => {
            let label = query_param(query, "label").filter(|v| !v.trim().is_empty());
            let format = query_param(query, "format").unwrap_or_default();
            if format == "json" {
                let body = evaluation_report_json(
                    &cfg.runs_root,
                    label.as_deref(),
                    cfg.benchmarks_dir.as_deref(),
                );
                respond(&mut stream, 200, &body.to_string());
            } else if format == "csv" {
                let body = evaluation_report_csv(&cfg.runs_root, label.as_deref());
                respond(&mut stream, 200, &body);
            } else {
                let slow = query_param(query, "slow")
                    .and_then(|v| v.trim().parse::<usize>().ok())
                    .unwrap_or(5)
                    .clamp(1, 20);
                let body = evaluation_report(
                    &cfg.runs_root,
                    label.as_deref(),
                    cfg.benchmarks_dir.as_deref(),
                    slow,
                );
                respond(&mut stream, 200, &body);
            }
        }
        ("GET", "/api/scorecard") => {
            let label = query_param(query, "label").filter(|v| !v.trim().is_empty());
            let model = query_param(query, "model").filter(|v| !v.trim().is_empty());
            let body = scorecard_filtered(&cfg.runs_root, label.as_deref(), model.as_deref());
            respond(&mut stream, 200, &body.to_string());
        }
        ("GET", "/api/events") => match query_param(query, "dir") {
            Some(dir) => stream_events(&mut stream, Path::new(&dir)),
            None => respond(
                &mut stream,
                400,
                &json!({"error": "missing dir"}).to_string(),
            ),
        },
        ("GET", "/api/run") => match query_param(query, "dir") {
            Some(dir) => match run_detail(Path::new(&dir)) {
                Ok(v) => respond(&mut stream, 200, &v.to_string()),
                Err(e) => respond(&mut stream, 404, &json!({"error": e}).to_string()),
            },
            None => respond(
                &mut stream,
                400,
                &json!({"error": "missing dir"}).to_string(),
            ),
        },
        ("GET", "/api/memory") => match memory_path() {
            Some(path) => respond(&mut stream, 200, &memory_info(&path).to_string()),
            None => respond(
                &mut stream,
                400,
                &json!({"error": "no memory path"}).to_string(),
            ),
        },
        ("POST", "/api/memory") => {
            let req: Value = serde_json::from_slice(&body).unwrap_or(json!({}));
            let content = req.get("content").and_then(|v| v.as_str()).unwrap_or("");
            match memory_path() {
                Some(path) => match memory_write(&path, content) {
                    Ok(info) => respond(&mut stream, 200, &info.to_string()),
                    Err(e) => respond(&mut stream, 500, &json!({"error": e}).to_string()),
                },
                None => respond(
                    &mut stream,
                    400,
                    &json!({"error": "no memory path"}).to_string(),
                ),
            }
        }
        ("DELETE", "/api/memory") => match memory_path() {
            Some(path) => {
                let _ = std::fs::remove_file(&path);
                respond(
                    &mut stream,
                    200,
                    &json!({"exists": false, "path": path.display().to_string()}).to_string(),
                );
            }
            None => respond(
                &mut stream,
                400,
                &json!({"error": "no memory path"}).to_string(),
            ),
        },
        ("GET", "/api/checkpoints") => match query_param(query, "dir") {
            Some(dir) => respond(&mut stream, 200, &checkpoints(Path::new(&dir)).to_string()),
            None => respond(
                &mut stream,
                400,
                &json!({"error": "missing dir"}).to_string(),
            ),
        },
        ("GET", "/api/tools") => {
            let limit = query_param(query, "limit")
                .and_then(|v| v.trim().parse::<usize>().ok())
                .unwrap_or(200)
                .clamp(1, 1000);
            if let Some(dir) = query_param(query, "dir") {
                respond(
                    &mut stream,
                    200,
                    &tools_audit(&cfg.runs_root, Some(Path::new(&dir)), None, limit).to_string(),
                );
            } else {
                let label = query_param(query, "label").filter(|v| !v.trim().is_empty());
                respond(
                    &mut stream,
                    200,
                    &tools_audit(&cfg.runs_root, None, label.as_deref(), limit).to_string(),
                );
            }
        }
        ("POST", "/api/pipeline") => {
            let spec: Value = serde_json::from_slice(&body).unwrap_or(json!({}));
            let out = pipeline_parse_response(&spec);
            let bad = out
                .get("errors")
                .and_then(|v| v.as_array())
                .map(|a| !a.is_empty())
                .unwrap_or(false);
            let code = if bad { 400 } else { 200 };
            respond(&mut stream, code, &out.to_string());
        }
        ("GET", "/api/pipeline") => {
            respond(&mut stream, 200, &pipeline_example().to_string());
        }
        ("GET", "/api/pipeline/for-run") => {
            let dir = query_param(query, "dir").unwrap_or_default();
            match pipeline_for_run(&dir, &cfg.runs_root) {
                Ok(value) => respond(&mut stream, 200, &value.to_string()),
                Err(error) => respond(&mut stream, 404, &json!({"error": error}).to_string()),
            }
        }
        ("POST", "/api/pipeline/rerun") => match pipeline_rerun(&body, cfg, queue) {
            Ok(value) => respond(&mut stream, 200, &value.to_string()),
            Err(error) => respond(&mut stream, 400, &json!({"error": error}).to_string()),
        },
        ("GET", "/api/pipelines") => {
            respond(
                &mut stream,
                200,
                &pipelines_list(&cfg.runs_root).to_string(),
            );
        }
        ("POST", "/api/pipeline/run") => match pipeline_start(&body, cfg, queue) {
            Ok(value) => respond(&mut stream, 200, &value.to_string()),
            Err(error) => respond(&mut stream, 400, &json!({"error": error}).to_string()),
        },
        ("GET", "/api/pipeline/status") => {
            let id = query_param(query, "id").unwrap_or_default();
            match pipeline_status_with_reconcile(&id, cfg, queue) {
                Ok(value) => respond(&mut stream, 200, &value.to_string()),
                Err(error) => respond(&mut stream, 404, &json!({"error": error}).to_string()),
            }
        }
        ("POST", "/api/merge") => {
            let req: Value = serde_json::from_slice(&body).unwrap_or(json!({}));
            let (code, value) = merge_respond(&req);
            respond(&mut stream, code, &value.to_string());
        }
        ("GET", "/api/acceptance-audit") => {
            // 口径：label（同以前）+ since（只看此时间之后记录的 run）+ engine（只看同一份引擎产出的 run）
            let label = query_param(query, "label").filter(|v| !v.trim().is_empty());
            let since = query_param(query, "since").filter(|v| !v.trim().is_empty());
            let engine = query_param(query, "engine").filter(|v| !v.trim().is_empty());
            let filter = AuditFilter {
                label: label.as_deref(),
                since: since.as_deref(),
                engine: engine.as_deref(),
            };
            respond(
                &mut stream,
                200,
                &acceptance_audit(&cfg.runs_root, &filter).to_string(),
            );
        }
        ("GET", "/api/insights") => {
            let limit = query_param(query, "limit")
                .and_then(|v| v.trim().parse::<usize>().ok())
                .unwrap_or(30)
                .clamp(1, 200);
            respond(
                &mut stream,
                200,
                &insights(&cfg.runs_root, limit).to_string(),
            );
        }
        ("GET", "/api/trace") => match query_param(query, "dir") {
            Some(dir) => match run_trace(Path::new(&dir)) {
                Ok(v) => respond(&mut stream, 200, &v.to_string()),
                Err(e) => respond(&mut stream, 404, &json!({"error": e}).to_string()),
            },
            None => {
                let label = query_param(query, "label").filter(|v| !v.trim().is_empty());
                let body = traces(&cfg.runs_root, label.as_deref());
                if query_param(query, "format").as_deref() == Some("jsonl") {
                    let lines = body["traces"]
                        .as_array()
                        .map(|items| {
                            items
                                .iter()
                                .map(|item| item.to_string())
                                .collect::<Vec<_>>()
                                .join("\n")
                        })
                        .unwrap_or_default();
                    respond(&mut stream, 200, &lines);
                } else {
                    respond(&mut stream, 200, &body.to_string());
                }
            }
        },
        ("GET", "/api/live") => match query_param(query, "dir") {
            Some(dir) => match live(Path::new(&dir)) {
                Ok(v) => respond(&mut stream, 200, &v.to_string()),
                Err(e) => respond(&mut stream, 404, &json!({"error": e}).to_string()),
            },
            None => respond(
                &mut stream,
                400,
                &json!({"error": "missing dir"}).to_string(),
            ),
        },
        ("POST", "/api/start") => {
            let started = start_run(&body, cfg, queue);
            match started {
                Ok(v) => respond(&mut stream, 200, &v.to_string()),
                Err(e) => respond(&mut stream, 400, &json!({"error": e}).to_string()),
            }
        }
        ("POST", "/api/cancel") => match cancel_run(&body, queue) {
            Ok(v) => respond(&mut stream, 200, &v.to_string()),
            Err(e) => respond(&mut stream, 400, &json!({"error": e}).to_string()),
        },
        ("POST", "/api/resume") => match resume_run(&body, cfg, queue) {
            Ok(v) => respond(&mut stream, 200, &v.to_string()),
            Err(e) => respond(&mut stream, 400, &json!({"error": e}).to_string()),
        },
        ("GET", "/api/diff") => match (query_param(query, "dir"), query_param(query, "round")) {
            (Some(dir), Some(round)) => match read_workspace_diff(Path::new(&dir), &round) {
                Ok(v) => respond(&mut stream, 200, &v.to_string()),
                Err(e) => respond(&mut stream, 404, &json!({"error": e}).to_string()),
            },
            _ => respond(
                &mut stream,
                400,
                &json!({"error": "missing dir or round"}).to_string(),
            ),
        },
        ("DELETE", "/api/queue") => {
            // 下标从 0 起；缺参、非数字、越界、队列空都给 400，错误文案是给人看的。
            let removed = match query_param(query, "i") {
                None => Err("missing index i".to_owned()),
                Some(raw) => match raw.trim().parse::<usize>() {
                    Ok(i) => remove_queue_item(&mut queue.lock().unwrap(), i),
                    Err(_) => Err(format!("bad index i: {raw:?}")),
                },
            };
            match removed {
                Ok(v) => respond(&mut stream, 200, &v.to_string()),
                Err(e) => respond(&mut stream, 400, &json!({"error": e}).to_string()),
            }
        }
        _ => respond(&mut stream, 404, &json!({"error": "not found"}).to_string()),
    }
}

pub fn serve(cfg: ServerConfig) -> Result<(), String> {
    let addr = format!("127.0.0.1:{}", cfg.port);
    let listener = TcpListener::bind(&addr).map_err(|e| format!("绑定 {addr} 失败: {e}"))?;
    println!("harness-rs API: http://{addr}");
    println!("  runs: {}", cfg.runs_root.display());
    match cfg.templates_dir.as_deref() {
        Some(dir) => println!("  templates: {}", dir.display()),
        None => println!("  templates: (not found -- /api/templates returns empty)"),
    }
    // attach() 登记全局配置并建队列：泵线程与进程内引擎共用同一份状态。
    let queue = attach(cfg.clone());
    for stream in listener.incoming() {
        let Ok(mut stream) = stream else { continue };
        // 并发闸：超了就 503，别让 socket 挂着不答复
        let max = serve_max_conns();
        if !serve_conns_down(max) {
            let _ = write!(
                stream,
                "HTTP/1.1 503 Service Unavailable\r\n{}Content-Length: 0\r\nConnection: close\r\n\r\n",
                cors_allow_origin_line()
            );
            continue;
        }
        let queue = queue.clone();
        let runs_root = cfg.runs_root.clone();
        let exe = cfg.exe.clone();
        let templates_dir = cfg.templates_dir.clone();
        let benchmarks_dir = cfg.benchmarks_dir.clone();
        let port = cfg.port;
        std::thread::spawn(move || {
            // 请求结束（包括 panic 展开）都归还名额
            struct ConnGuard;
            impl Drop for ConnGuard {
                fn drop(&mut self) {
                    serve_conns_up();
                }
            }
            let _guard = ConnGuard;
            handle(
                stream,
                &ServerConfig {
                    port,
                    runs_root,
                    exe,
                    templates_dir,
                    benchmarks_dir,
                },
                &queue,
            );
        });
    }
    Ok(())
}
