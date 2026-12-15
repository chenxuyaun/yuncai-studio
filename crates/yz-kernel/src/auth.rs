//! 账号登录 / 注册：换取提示词库需要的访问令牌。
//!
//! 接口（对照服务端路由确认）：
//!
//! ```text
//! POST {base}/api/auth/login     {email, password} → 200 {token, account}
//! POST {base}/api/auth/register  {email, password} → 201 {token, account}
//! ```
//!
//! 服务端校验：邮箱需合法，密码至少 8 位；并发有节流（可能返回 429）。
//! 失败语义：401「邮箱或密码不对」/ 409「这个邮箱已经注册过了」。
//!
//! **密码只走内存**：提交后立刻从输入框清掉，不落盘、不进日志、不进历史记录。

use std::sync::mpsc;

/// 登录还是注册。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AuthMode {
    Login,
    Register,
}

impl AuthMode {
    fn path(self) -> &'static str {
        match self {
            Self::Login => "/api/auth/login",
            Self::Register => "/api/auth/register",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Login => "登录",
            Self::Register => "注册",
        }
    }
}

/// 成功后的会话信息。`token` 要交给凭据管理器保存。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AuthSession {
    pub token: String,
    pub email: String,
}

/// 提交前的本地校验：不合法就别浪费一次往返，也避免把弱密码发出去。
pub fn validate(email: &str, password: &str) -> Result<(), String> {
    validate_email(email)?;
    if password.chars().count() < 8 {
        return Err("密码至少 8 位".to_owned());
    }
    Ok(())
}

/// 只要邮箱的接口（忘记密码）走得通的最基本校验。
pub fn validate_email(email: &str) -> Result<(), String> {
    let email = email.trim();
    if email.is_empty() {
        return Err("请填写邮箱".to_owned());
    }
    // 只做「像不像邮箱」的粗查，真正的规则以服务端为准。
    if !email.contains('@') || email.starts_with('@') || email.ends_with('@') {
        return Err("邮箱格式看起来不对".to_owned());
    }
    Ok(())
}

/// 验证码：服务端要求 6 位数字。
pub fn validate_code(code: &str) -> Result<(), String> {
    let code = code.trim();
    if code.chars().count() != 6 || !code.chars().all(|value| value.is_ascii_digit()) {
        return Err("验证码是 6 位数字".to_owned());
    }
    Ok(())
}

/// 重置密码：用邮箱收到的验证码换新密码。成功时服务端也会返回新会话。
pub fn reset_password(
    base_url: &str,
    email: &str,
    code: &str,
    password: &str,
) -> Result<AuthSession, String> {
    validate(email, password)?;
    validate_code(code)?;
    let url = format!("{}/api/auth/reset", base_url.trim_end_matches('/'));
    let body = serde_json::json!({
        "email": email.trim(),
        "code": code.trim(),
        "password": password,
    });
    let value = post_json(&url, body)?;
    read_session(&value, email)
}

/// 请求发送验证码。成功只代表「请求已被受理」——
/// 邮箱不存在时服务端也回 200（不泄露注册状态），所以这里不区分。
pub fn request_password_code(base_url: &str, email: &str) -> Result<(), String> {
    validate_email(email)?;
    let url = format!("{}/api/auth/forgot", base_url.trim_end_matches('/'));
    let body = serde_json::json!({ "email": email.trim() });
    post_json(&url, body)?;
    Ok(())
}

/// 校验本地保存的令牌是否仍然有效（`GET /api/auth/me`）。
///
/// 只用来判断「要不要显示登录页」：401 说明令牌被吊销/过期，
/// 其它错误（断网等）不应该让用户丢掉登录态。
pub fn verify_token(base_url: &str, token: &str) -> Result<AuthSession, AuthError> {
    if token.trim().is_empty() {
        return Err(AuthError::Unauthorized);
    }
    let url = format!("{}/api/auth/me", base_url.trim_end_matches('/'));
    // ureq 2.x：`set` 是链式的设置器，`header` 是读取器。
    let authorization = format!("Bearer {}", token.trim());
    let response = match ureq::get(&url)
        .timeout(std::time::Duration::from_secs(15))
        .set("authorization", &authorization)
        .call()
    {
        Ok(response) => response,
        Err(ureq::Error::Status(401, _)) => return Err(AuthError::Unauthorized),
        Err(ureq::Error::Status(code, response)) => {
            let body = response.into_string().unwrap_or_default();
            return Err(AuthError::Message(map_error(code, &body)));
        }
        Err(ureq::Error::Transport(transport)) => {
            return Err(AuthError::Message(format!(
                "连不上云章服务：{transport}"
            )));
        }
    };
    let value: serde_json::Value = response
        .into_json()
        .map_err(|error| AuthError::Message(format!("服务返回的不是 JSON：{error}")))?;
    let email = value
        .get("account")
        .and_then(|account| account.get("email"))
        .and_then(|value| value.as_str())
        .unwrap_or("已登录")
        .to_owned();
    Ok(AuthSession {
        token: token.trim().to_owned(),
        email,
    })
}

/// 发 POST JSON 并把错误翻译成人话。
fn post_json(url: &str, body: serde_json::Value) -> Result<serde_json::Value, String> {
    let response = match ureq::post(url)
        .timeout(std::time::Duration::from_secs(20))
        .send_json(body)
    {
        Ok(response) => response,
        // ureq 把所有非 2xx 都当错误返回，这里要看具体状态码给可操作的话。
        Err(ureq::Error::Status(code, response)) => {
            let text = response.into_string().unwrap_or_default();
            return Err(map_error(code, &text));
        }
        Err(ureq::Error::Transport(transport)) => {
            return Err(format!("连不上云章服务：{transport}"));
        }
    };
    response
        .into_json()
        .map_err(|error| format!("服务返回的不是 JSON：{error}"))
}

/// 从 `{token, account}` 里取出会话。
fn read_session(value: &serde_json::Value, fallback_email: &str) -> Result<AuthSession, String> {
    let token = value
        .get("token")
        .and_then(|value| value.as_str())
        .filter(|token| !token.is_empty())
        .ok_or_else(|| "服务没有返回令牌".to_owned())?
        .to_owned();
    let email = value
        .get("account")
        .and_then(|account| account.get("email"))
        .and_then(|value| value.as_str())
        .unwrap_or_else(|| fallback_email.trim())
        .to_owned();
    Ok(AuthSession { token, email })
}

/// 同步发起登录/注册（在工作线程里调用）。
pub fn authenticate(
    base_url: &str,
    mode: AuthMode,
    email: &str,
    password: &str,
) -> Result<AuthSession, String> {
    validate(email, password)?;
    let url = format!("{}{}", base_url.trim_end_matches('/'), mode.path());
    let body = serde_json::json!({
        "email": email.trim(),
        "password": password,
    });
    let value = post_json(&url, body)?;
    read_session(&value, email)
}

/// 把服务端错误翻译成用户能照做的一句话。
fn map_error(code: u16, body: &str) -> String {
    let server_message = serde_json::from_str::<serde_json::Value>(body)
        .ok()
        .and_then(|value| {
            value
                .get("error")
                .and_then(|error| {
                    // 两种形状都出现过：{"error":"文案"} 和 {"error":{"message":"文案"}}
                    error
                        .as_str()
                        .map(str::to_owned)
                        .or_else(|| error.get("message")?.as_str().map(str::to_owned))
                })
        })
        .filter(|message| !message.trim().is_empty());
    match code {
        401 => server_message.unwrap_or_else(|| "邮箱或密码不对".to_owned()),
        409 => server_message.unwrap_or_else(|| "这个邮箱已经注册过了，直接登录就好".to_owned()),
        429 => "尝试次数太多，过一会儿再试".to_owned(),
        400 | 422 => server_message.unwrap_or_else(|| "邮箱或密码不符合要求".to_owned()),
        // 503 通常是「服务端没配邮件通道」这类运维状态：服务端文案已经说清，
        // 不要再追加 (HTTP 503) 干扰用户。
        503 => server_message.unwrap_or_else(|| "服务器暂时不可用，请稍后再试".to_owned()),
        _ => match server_message {
            Some(message) => format!("{message}（HTTP {code}）"),
            None => format!("登录失败（HTTP {code}）"),
        },
    }
}

/// 鉴权失败的两类：界面处理方式完全不同。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AuthError {
    /// 令牌失效/被吊销 —— 应当清掉本地令牌并回到登录页。
    Unauthorized,
    /// 其它原因（网络、服务端错误），保留令牌，允许重试。
    Message(String),
}

impl AuthError {
    pub fn text(&self) -> String {
        match self {
            Self::Unauthorized => "登录已过期，请重新登录".to_owned(),
            Self::Message(message) => message.clone(),
        }
    }
}

impl std::fmt::Display for AuthError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.text())
    }
}

enum AuthMsg {
    Done(Result<AuthOutcome, AuthError>),
}

/// 一次鉴权操作的结果：拿到会话、验证码已受理、或登录态校验通过。
#[derive(Clone, Debug)]
pub enum AuthOutcome {
    Session(AuthSession),
    CodeRequested,
    /// 启动时校验本地令牌是否还有效。
    Verified(AuthSession),
}

enum AuthJob {
    Authenticate {
        base_url: String,
        mode: AuthMode,
        email: String,
        password: String,
    },
    Forgot {
        base_url: String,
        email: String,
    },
    Reset {
        base_url: String,
        email: String,
        code: String,
        password: String,
    },
    Verify {
        base_url: String,
        token: String,
    },
}

impl AuthJob {
    fn base_url(&self) -> &str {
        match self {
            Self::Authenticate { base_url, .. }
            | Self::Forgot { base_url, .. }
            | Self::Reset { base_url, .. }
            | Self::Verify { base_url, .. } => base_url,
        }
    }
}

/// 后台跑登录/注册/发码/重置：UI 线程只发请求、取结果，不发网络请求。
pub struct AuthRunner {
    tx: mpsc::Sender<AuthJob>,
    rx: mpsc::Receiver<AuthMsg>,
    waiting: bool,
    /// 本地校验失败时直接把错误放在这里，`poll` 优先交付，不经过网络线程。
    ready: Option<Result<AuthOutcome, AuthError>>,
}

impl AuthRunner {
    pub fn new() -> Self {
        let (job_tx, job_rx) = mpsc::channel::<AuthJob>();
        let (result_tx, result_rx) = mpsc::channel::<AuthMsg>();
        std::thread::spawn(move || {
            while let Ok(job) = job_rx.recv() {
                let result = run_job(job);
                if result_tx.send(AuthMsg::Done(result)).is_err() {
                    break;
                }
            }
        });
        Self {
            tx: job_tx,
            rx: result_rx,
            waiting: false,
            ready: None,
        }
    }

    fn submit(&mut self, job: AuthJob, check: Result<(), String>) {
        if let Err(message) = check {
            self.waiting = false;
            self.ready = Some(Err(AuthError::Message(message)));
            return;
        }
        self.waiting = true;
        let _ = self.tx.send(job);
    }

    /// 登录 / 注册。
    pub fn start(&mut self, base_url: &str, mode: AuthMode, email: &str, password: &str) {
        let check = validate(email, password);
        self.submit(
            AuthJob::Authenticate {
                base_url: base_url.to_owned(),
                mode,
                email: email.trim().to_owned(),
                password: password.to_owned(),
            },
            check,
        );
    }

    /// 请求发送重置密码的验证码。
    pub fn start_forgot(&mut self, base_url: &str, email: &str) {
        let check = validate_email(email);
        self.submit(
            AuthJob::Forgot {
                base_url: base_url.to_owned(),
                email: email.trim().to_owned(),
            },
            check,
        );
    }

    /// 用验证码换新密码。
    pub fn start_reset(&mut self, base_url: &str, email: &str, code: &str, password: &str) {
        let check = validate(email, password).and_then(|()| validate_code(code));
        self.submit(
            AuthJob::Reset {
                base_url: base_url.to_owned(),
                email: email.trim().to_owned(),
                code: code.trim().to_owned(),
                password: password.to_owned(),
            },
            check,
        );
    }

    pub fn is_waiting(&self) -> bool {
        self.waiting
    }

    /// 启动时校验本地令牌是否还有效。
    pub fn start_verify(&mut self, base_url: &str, token: &str) {
        self.waiting = true;
        let _ = self.tx.send(AuthJob::Verify {
            base_url: base_url.to_owned(),
            token: token.to_owned(),
        });
    }

    pub fn poll(&mut self) -> Option<Result<AuthOutcome, AuthError>> {
        if let Some(ready) = self.ready.take() {
            return Some(ready);
        }
        match self.rx.try_recv() {
            Ok(AuthMsg::Done(result)) => {
                self.waiting = false;
                Some(result)
            }
            Err(_) => None,
        }
    }
}

/// 在工作线程里执行一次操作。密码只在这个作用域里存在。
fn run_job(job: AuthJob) -> Result<AuthOutcome, AuthError> {
    let base = job.base_url().to_owned();
    match job {
        AuthJob::Authenticate {
            mode,
            email,
            mut password,
            ..
        } => {
            let result = authenticate(&base, mode, &email, &password);
            password.clear();
            result.map(AuthOutcome::Session).map_err(AuthError::Message)
        }
        AuthJob::Forgot { email, .. } => request_password_code(&base, &email)
            .map(|()| AuthOutcome::CodeRequested)
            .map_err(AuthError::Message),
        AuthJob::Reset {
            email,
            code,
            mut password,
            ..
        } => {
            let result = reset_password(&base, &email, &code, &password);
            password.clear();
            result.map(AuthOutcome::Session).map_err(AuthError::Message)
        }
        AuthJob::Verify { token, .. } => verify_token(&base, &token).map(AuthOutcome::Verified),
    }
}

impl Default for AuthRunner {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_short_password_before_network() {
        let error = validate("a@b.com", "1234567").expect_err("7 位应当被拒");
        assert!(error.contains("8 位"), "{error}");
        assert!(validate("a@b.com", "12345678").is_ok());
    }

    #[test]
    fn rejects_obviously_bad_email() {
        assert!(validate("", "12345678").is_err());
        assert!(validate("没有at符号", "12345678").is_err());
        assert!(validate("@b.com", "12345678").is_err());
        assert!(validate("a@b.com", "12345678").is_ok());
    }

    #[test]
    fn maps_status_codes_to_actionable_text() {
        assert_eq!(map_error(401, ""), "邮箱或密码不对");
        assert!(map_error(409, "").contains("已经注册"));
        assert!(map_error(429, "").contains("过一会儿"));
        assert_eq!(
            map_error(409, r#"{"error":"这个邮箱已经注册过了，直接登录就好。"}"#),
            "这个邮箱已经注册过了，直接登录就好。"
        );
        assert_eq!(
            map_error(500, r#"{"error":{"message":"服务器炸了"}}"#),
            "服务器炸了（HTTP 500）"
        );
    }

    #[test]
    fn runner_surfaces_local_validation_without_network() {
        let mut runner = AuthRunner::new();
        runner.start("http://127.0.0.1:1", AuthMode::Login, "a@b.com", "short");
        let result = loop {
            if let Some(result) = runner.poll() {
                break result;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        };
        let error = result.expect_err("短密码应当失败");
        // 本地校验失败时不应该变成「连不上服务器」
        let text = error.text();
        assert!(!text.contains("连不上"), "不该走网络：{text}");
    }

    /// 假服务记录下来的请求：(路径, 请求体) 列表。
    type Seen = std::sync::Arc<std::sync::Mutex<Vec<(String, String)>>>;

    /// 起一个假鉴权服务：记录收到的路径与请求体，按预设状态码回应。
    fn spawn_auth_server(status: u16, body: &'static str) -> (String, Seen) {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        use std::sync::{Arc, Mutex};

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let addr = listener.local_addr().expect("addr");
        let seen = Arc::new(Mutex::new(Vec::new()));
        let log = Arc::clone(&seen);
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { break };
                // 必须按 Content-Length 把请求体读满：没读完就回包并关闭，
                // Windows 会发 RST，客户端报「连接被中止」而不是拿到响应。
                let mut buf = Vec::new();
                let mut chunk = [0u8; 1024];
                let mut body_start = None;
                let mut content_length = 0usize;
                loop {
                    let read = stream.read(&mut chunk).unwrap_or(0);
                    if read == 0 {
                        break;
                    }
                    buf.extend_from_slice(&chunk[..read]);
                    if body_start.is_none()
                        && let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n")
                    {
                        let head = String::from_utf8_lossy(&buf[..pos]).to_lowercase();
                        content_length = head
                            .lines()
                            .find_map(|line| line.strip_prefix("content-length:"))
                            .and_then(|value| value.trim().parse::<usize>().ok())
                            .unwrap_or(0);
                        body_start = Some(pos + 4);
                    }
                    if let Some(start) = body_start
                        && buf.len() >= start + content_length
                    {
                        break;
                    }
                }
                let start = body_start.unwrap_or(buf.len());
                let head_part = String::from_utf8_lossy(&buf[..start.saturating_sub(4)]).to_string();
                let payload = String::from_utf8_lossy(&buf[start.min(buf.len())..]).to_string();
                let path = head_part
                    .lines()
                    .next()
                    .unwrap_or("")
                    .split_whitespace()
                    .nth(1)
                    .unwrap_or("")
                    .to_owned();
                log.lock().unwrap().push((path, payload));
                let response = format!(
                    "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(response.as_bytes());
                let _ = stream.flush();
            }
        });
        (format!("http://{addr}"), seen)
    }

    #[test]
    fn login_posts_credentials_and_parses_session() {
        let (base, seen) = spawn_auth_server(
            200,
            r#"{"token":"tok-123","account":{"id":"a1","email":"me@example.com"}}"#,
        );
        let session = authenticate(&base, AuthMode::Login, " me@example.com ", "password8")
            .expect("应当成功");
        assert_eq!(session.token, "tok-123");
        assert_eq!(session.email, "me@example.com");

        let calls = seen.lock().unwrap();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].0, "/api/auth/login");
        let body: serde_json::Value = serde_json::from_str(&calls[0].1).expect("请求体应当是 JSON");
        assert_eq!(body["email"], "me@example.com", "邮箱应当被 trim");
        assert_eq!(body["password"], "password8");
    }

    #[test]
    fn register_uses_register_endpoint() {
        let (base, seen) = spawn_auth_server(
            201,
            r#"{"token":"tok-new","account":{"email":"new@example.com"}}"#,
        );
        let session = authenticate(&base, AuthMode::Register, "new@example.com", "password8")
            .expect("应当成功");
        assert_eq!(session.token, "tok-new");
        assert_eq!(seen.lock().unwrap()[0].0, "/api/auth/register");
    }

    #[test]
    fn wrong_password_surfaces_server_message() {
        let (base, _) = spawn_auth_server(401, r#"{"error":"邮箱或密码不对。"}"#);
        let error = authenticate(&base, AuthMode::Login, "me@example.com", "password8")
            .expect_err("应当失败");
        assert_eq!(error, "邮箱或密码不对。");
    }

    #[test]
    fn duplicate_email_surfaces_server_message() {
        let (base, _) = spawn_auth_server(
            409,
            r#"{"error":"这个邮箱已经注册过了，直接登录就好。"}"#,
        );
        let error = authenticate(&base, AuthMode::Register, "me@example.com", "password8")
            .expect_err("应当失败");
        assert!(error.contains("已经注册"), "{error}");
    }
}

#[cfg(test)]
mod verify_tests {
    use super::*;

    /// 假服务器：只处理 GET /api/auth/me。
    fn spawn_me_server(status: u16, body: &'static str) -> String {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let addr = listener.local_addr().expect("addr");
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { break };
                let mut buf = [0u8; 2048];
                let _ = stream.read(&mut buf);
                let response = format!(
                    "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(response.as_bytes());
                let _ = stream.flush();
            }
        });
        format!("http://{addr}")
    }

    #[test]
    fn valid_token_returns_the_account_email() {
        let base = spawn_me_server(200, r#"{"account":{"email":"me@example.com"}}"#);
        let session = verify_token(&base, "tok-1").expect("应当通过");
        assert_eq!(session.email, "me@example.com");
        assert_eq!(session.token, "tok-1");
    }

    #[test]
    fn revoked_token_is_unauthorized_not_a_message() {
        let base = spawn_me_server(401, r#"{"error":"Sign in to YunZhang"}"#);
        assert_eq!(verify_token(&base, "dead"), Err(AuthError::Unauthorized));
    }

    #[test]
    fn empty_token_short_circuits_without_network() {
        // 端口 1 上没有服务：真发请求会得到 Transport 错误，这里必须是 Unauthorized
        assert_eq!(
            verify_token("http://127.0.0.1:1", "   "),
            Err(AuthError::Unauthorized)
        );
    }

    #[test]
    fn network_failure_keeps_the_session_retryable() {
        let error = verify_token("http://127.0.0.1:1", "tok").expect_err("应当失败");
        assert!(
            matches!(error, AuthError::Message(_)),
            "断网不该被当成登录过期，实际 {error:?}"
        );
    }
}