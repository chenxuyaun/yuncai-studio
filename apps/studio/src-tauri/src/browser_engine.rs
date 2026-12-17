//! 云章内置浏览器与进程内原生 WebView2 CDP 引擎。
//!
//! 设计原则：
//! 1. 零外部依赖、零发版体积膨胀：复用 Windows Evergreen WebView2 运行时，持久化登录态存于
//!    `<data_root>/browser-profile`，重启与切换标签均保持登录。
//! 2. 零暴露本地调试端口：通过 `ICoreWebView2::CallDevToolsProtocolMethod` 在进程内直调 CDP
//!    （截图、DOM 索引快照 `@e1..@eN`、可信点击/输入/滚动、本地文件直传 `DOM.setFileInputFiles`）。
//! 3. 防 Windows WebView2 死锁：所有子 WebView 创建与 CDP 调用均通过 `async` 命令调度，不阻塞主线程。
//! 4. 安全与人机接力：检测登录/验证码或高危发布/提交/支付操作时强制暂停，交由用户在可见页面亲自确认或接管。

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Rect, Url, Webview, WebviewUrl,
    WindowEvent,
    webview::{DownloadEvent, NewWindowResponse, PageLoadEvent, WebviewBuilder},
    window::WindowBuilder,
};

const POPOUT_WINDOW_LABEL: &str = "browser-popout";
const DEFAULT_HOME_URL: &str = "https://creator.xiaohongshu.com/";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Default for BrowserBounds {
    fn default() -> Self {
        Self {
            x: 280.0,
            y: 112.0,
            width: 720.0,
            height: 600.0,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserTabInfo {
    pub id: String,
    pub label: String,
    pub title: String,
    pub url: String,
    pub loading: bool,
    pub detached: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserDownloadInfo {
    pub path: String,
    pub file_name: String,
    pub url: String,
    pub finished_at: i64,
    pub success: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserDownloadedFile {
    pub path: String,
    pub file_name: String,
    pub bytes_base64: String,
    pub sheet_rows: Option<Vec<Vec<String>>>,
}

fn calamine_cell_to_string(cell: &calamine::Data) -> String {
    match cell {
        calamine::Data::Empty => String::new(),
        calamine::Data::String(s) => s.trim().to_owned(),
        calamine::Data::Int(i) => i.to_string(),
        calamine::Data::Float(f) => {
            if !f.is_finite() {
                String::new()
            } else if f.fract().abs() < 1e-9 {
                format!("{:.0}", f)
            } else {
                format!("{f}")
            }
        }
        calamine::Data::Bool(b) => if *b { "true" } else { "false" }.to_owned(),
        calamine::Data::DateTime(dt) => dt
            .as_datetime()
            .map(|d| d.format("%Y-%m-%d").to_string())
            .unwrap_or_else(|| dt.to_string()),
        calamine::Data::DateTimeIso(s) | calamine::Data::DurationIso(s) => s.trim().to_owned(),
        calamine::Data::Error(_) => String::new(),
    }
}

/// 解析 `.xls`（BIFF8/OLE2）与 `.xlsx/.xlsm/.ods` 字节流为二维字符串表（0 外部脚本依赖）。
pub fn parse_excel_bytes_to_rows(bytes: &[u8]) -> Result<Vec<Vec<String>>, String> {
    use calamine::{Reader, open_workbook_auto_from_rs};
    let cursor = std::io::Cursor::new(bytes);
    let mut wb =
        open_workbook_auto_from_rs(cursor).map_err(|e| format!("解析 Excel 报表失败：{e}"))?;
    let names = wb.sheet_names();
    for name in names {
        if let Ok(range) = wb.worksheet_range(&name) {
            let rows: Vec<Vec<String>> = range
                .rows()
                .map(|r| r.iter().map(calamine_cell_to_string).collect())
                .filter(|r: &Vec<String>| r.iter().any(|c| !c.is_empty()))
                .collect();
            if !rows.is_empty() {
                return Ok(rows);
            }
        }
    }
    Ok(Vec::new())
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserStateSnapshot {
    pub available: bool,
    pub visible: bool,
    pub detached: bool,
    pub active_tab_id: Option<String>,
    pub profile_dir: String,
    pub tabs: Vec<BrowserTabInfo>,
    pub bounds: BrowserBounds,
    pub last_download: Option<BrowserDownloadInfo>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserElementRef {
    pub ref_id: String,
    pub tag: String,
    pub role: String,
    pub input_type: String,
    pub label: String,
    pub placeholder: String,
    pub value: String,
    pub href: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub is_file_input: bool,
    pub disabled: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserCrossOriginFrame {
    pub src: String,
    pub x_norm: u32,
    pub y_norm: u32,
    pub width_norm: u32,
    pub height_norm: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserPageSnapshot {
    pub tab_id: String,
    pub url: String,
    pub title: String,
    pub text_summary: String,
    pub has_captcha_or_verify: bool,
    pub has_login_prompt: bool,
    pub elements: Vec<BrowserElementRef>,
    #[serde(default)]
    pub ax_count: usize,
    #[serde(default)]
    pub cross_origin_frames: Vec<BrowserCrossOriginFrame>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserActionRisk {
    pub requires_approval: bool,
    pub risk_level: String, // low | high
    pub reason: String,
}

struct BrowserInner {
    profile_dir: PathBuf,
    downloads_dir: PathBuf,
    next_seq: u64,
    visible: bool,
    detached: bool,
    active_tab_id: Option<String>,
    bounds: BrowserBounds,
    tabs: Vec<BrowserTabInfo>,
    tab_order_map: HashMap<String, usize>,
    pending_downloads: HashMap<String, PathBuf>,
    last_download: Option<BrowserDownloadInfo>,
}

#[derive(Clone)]
pub struct BrowserManager {
    inner: Arc<Mutex<BrowserInner>>,
}

impl BrowserManager {
    pub fn new(data_root: &Path) -> Self {
        let profile_dir = data_root.join("browser-profile");
        let downloads_dir = data_root.join("browser-downloads");
        let _ = std::fs::create_dir_all(&profile_dir);
        let _ = std::fs::create_dir_all(&downloads_dir);
        Self {
            inner: Arc::new(Mutex::new(BrowserInner {
                profile_dir,
                downloads_dir,
                next_seq: 1,
                visible: false,
                detached: false,
                active_tab_id: None,
                bounds: BrowserBounds::default(),
                tabs: Vec::new(),
                tab_order_map: HashMap::new(),
                pending_downloads: HashMap::new(),
                last_download: None,
            })),
        }
    }

    pub fn snapshot(&self) -> BrowserStateSnapshot {
        let g = self.inner.lock().unwrap();
        BrowserStateSnapshot {
            available: true,
            visible: g.visible,
            detached: g.detached,
            active_tab_id: g.active_tab_id.clone(),
            profile_dir: g.profile_dir.to_string_lossy().into_owned(),
            tabs: g.tabs.clone(),
            bounds: g.bounds.clone(),
            last_download: g.last_download.clone(),
        }
    }

    fn emit_state(&self, app: &AppHandle) {
        let snap = self.snapshot();
        let _ = app.emit_to("main", "browser:state", snap);
    }

    fn active_label(&self, tab_id: Option<&str>) -> Result<(String, String), String> {
        let g = self.inner.lock().unwrap();
        let target_id = tab_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .or_else(|| g.active_tab_id.clone())
            .ok_or_else(|| "当前还没有打开的内置浏览器标签页，请先打开一个网址。".to_owned())?;
        let tab = g
            .tabs
            .iter()
            .find(|t| t.id == target_id)
            .ok_or_else(|| format!("找不到浏览器标签页：{target_id}"))?;
        Ok((tab.id.clone(), tab.label.clone()))
    }
}

/// 标准化用户或 Agent 输入的网址（自动补 https://，阻止危险 scheme）。
pub fn normalize_browser_url(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Url::parse(DEFAULT_HOME_URL).map_err(|e| format!("默认地址解析失败：{e}"));
    }
    let lower = trimmed.to_ascii_lowercase();
    for blocked in ["javascript:", "vbscript:", "file://", "data:"] {
        if lower.starts_with(blocked) {
            return Err(format!("安全策略禁止直接导航到协议：{blocked}"));
        }
    }
    let with_scheme = if lower.starts_with("http://") || lower.starts_with("https://") {
        trimmed.to_owned()
    } else if trimmed.contains('.') && !trimmed.contains(' ') {
        format!("https://{trimmed}")
    } else {
        // 按关键词使用 Bing 搜索
        format!(
            "https://www.bing.com/search?q={}",
            urlencoding_basic(trimmed)
        )
    };
    let parsed =
        Url::parse(&with_scheme).map_err(|e| format!("网址格式不正确（{with_scheme}）：{e}"))?;
    match parsed.scheme() {
        "http" | "https" => Ok(parsed),
        other => Err(format!("不支持的网址协议：{other}")),
    }
}

fn urlencoding_basic(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 2);
    for b in s.as_bytes() {
        match *b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char);
            }
            b' ' => out.push('+'),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

/// 校验拟上传到网页文件框的本地文件路径，阻止敏感系统/凭据文件外泄。
pub fn validate_upload_file_paths(paths: &[String]) -> Result<Vec<String>, String> {
    if paths.is_empty() {
        return Err("未提供待上传的本地文件路径。".to_owned());
    }
    let mut validated = Vec::with_capacity(paths.len());
    for raw in paths {
        let p = Path::new(raw.trim());
        if !p.is_file() {
            return Err(format!("待上传文件不存在或不是普通文件：{}", raw.trim()));
        }
        let canon = std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
        let lower = canon.to_string_lossy().to_ascii_lowercase();
        for forbidden in [".rpc-token", "credentials", "id_rsa", ".env", "secrets"] {
            if lower.contains(forbidden) {
                return Err(format!("安全策略拦截敏感文件上传：{}", canon.display()));
            }
        }
        // Windows canonicalize 可能带 `\\?\` 前缀，CDP setFileInputFiles 需要标准盘符路径
        let clean = canon.to_string_lossy().to_string();
        let clean = clean.strip_prefix(r"\\?\").unwrap_or(&clean).to_owned();
        validated.push(clean);
    }
    Ok(validated)
}

/// 高危操作分类器：发布/提交/删除/支付等不可逆或外发动作必须经过用户显式批准。
pub fn classify_action_risk(action: &str, target_label: &str, text: &str) -> BrowserActionRisk {
    classify_action_risk_with_enter(action, target_label, text, false)
}

/// 扩展版高危分类器：支持 `type_at` 带回车提交时仅检查目标上下文而不误伤正文输入。
pub fn classify_action_risk_with_enter(
    action: &str,
    target_label: &str,
    text: &str,
    press_enter: bool,
) -> BrowserActionRisk {
    let act = action.trim().to_ascii_lowercase();
    let check_target_only = act == "type_at" && press_enter;
    if !matches!(act.as_str(), "click" | "submit" | "press_key") && !check_target_only {
        return BrowserActionRisk {
            requires_approval: false,
            risk_level: "low".to_owned(),
            reason: "常规浏览/填表/素材准备动作".to_owned(),
        };
    }
    let combined = if check_target_only {
        target_label.to_ascii_lowercase()
    } else {
        format!("{target_label} {text}").to_ascii_lowercase()
    };
    let high_keywords_zh = [
        "发布",
        "发表",
        "群发",
        "立即发布",
        "确认发布",
        "提交发布",
        "正式发布",
        "确认提交",
        "提交审核",
        "提交订单",
        "投稿",
        "立即投稿",
        "发布笔记",
        "发布作品",
        "发布视频",
        "发布文章",
        "删除",
        "永久删除",
        "清空",
        "注销",
        "解绑",
        "支付",
        "立即支付",
        "付款",
        "结算",
        "下单",
        "充值",
        "提现",
    ];
    let high_keywords_en = [
        "publish",
        "post now",
        "submit order",
        "pay now",
        "checkout",
        "delete permanently",
    ];
    for kw in high_keywords_zh {
        if combined.contains(kw) {
            return BrowserActionRisk {
                requires_approval: true,
                risk_level: "high".to_owned(),
                reason: format!(
                    "命中高危/外发动作关键词「{kw}」，需由你在确认卡点击批准后才执行。"
                ),
            };
        }
    }
    for kw in high_keywords_en {
        if combined.contains(kw) {
            return BrowserActionRisk {
                requires_approval: true,
                risk_level: "high".to_owned(),
                reason: format!("命中高危/外发动作关键词「{kw}」，需由你批准后才执行。"),
            };
        }
    }
    BrowserActionRisk {
        requires_approval: false,
        risk_level: "low".to_owned(),
        reason: "常规浏览/填表/素材准备动作".to_owned(),
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CdpKeySpec {
    pub key: String,
    pub code: String,
    pub vk: u32,
    pub modifiers: u32,
}

/// 将诸如 `["ctrl", "a"]`、`["Escape"]`、`["Enter"]` 的键位描述规范为 CDP `Input.dispatchKeyEvent` 参数。
/// `modifiers` 位掩码符合 CDP 规范：`Alt=1, Ctrl=2, Meta=4, Shift=8`。
pub fn parse_cdp_key_combo(keys: &[String]) -> Result<CdpKeySpec, String> {
    if keys.is_empty() {
        return Err("按键序列不能为空".to_owned());
    }
    let mut modifiers = 0u32;
    let mut primary_raw: Option<String> = None;
    for raw in keys {
        for token in raw.split('+').map(str::trim).filter(|s| !s.is_empty()) {
            match token.to_ascii_lowercase().as_str() {
                "alt" | "option" | "menu" => modifiers |= 1,
                "ctrl" | "control" => modifiers |= 2,
                "meta" | "cmd" | "command" | "win" | "super" => modifiers |= 4,
                "shift" => modifiers |= 8,
                _ => primary_raw = Some(token.to_owned()),
            }
        }
    }
    let primary = primary_raw.ok_or_else(|| "缺少主键名（例如 Escape / Enter / a）".to_owned())?;
    let low = primary.to_ascii_lowercase();
    let (key, code, vk) = match low.as_str() {
        "esc" | "escape" => ("Escape".to_owned(), "Escape".to_owned(), 27),
        "enter" | "return" => ("Enter".to_owned(), "Enter".to_owned(), 13),
        "tab" => ("Tab".to_owned(), "Tab".to_owned(), 9),
        "backspace" => ("Backspace".to_owned(), "Backspace".to_owned(), 8),
        "delete" | "del" => ("Delete".to_owned(), "Delete".to_owned(), 46),
        "space" | " " => (" ".to_owned(), "Space".to_owned(), 32),
        "arrowup" | "up" => ("ArrowUp".to_owned(), "ArrowUp".to_owned(), 38),
        "arrowdown" | "down" => ("ArrowDown".to_owned(), "ArrowDown".to_owned(), 40),
        "arrowleft" | "left" => ("ArrowLeft".to_owned(), "ArrowLeft".to_owned(), 37),
        "arrowright" | "right" => ("ArrowRight".to_owned(), "ArrowRight".to_owned(), 39),
        "pageup" => ("PageUp".to_owned(), "PageUp".to_owned(), 33),
        "pagedown" => ("PageDown".to_owned(), "PageDown".to_owned(), 34),
        "home" => ("Home".to_owned(), "Home".to_owned(), 36),
        "end" => ("End".to_owned(), "End".to_owned(), 35),
        _ if primary.chars().count() == 1 => {
            let ch = primary.chars().next().unwrap();
            if ch.is_ascii_alphabetic() {
                let up = ch.to_ascii_uppercase();
                (
                    if modifiers & 8 != 0 {
                        up.to_string()
                    } else {
                        ch.to_ascii_lowercase().to_string()
                    },
                    format!("Key{up}"),
                    up as u32,
                )
            } else if ch.is_ascii_digit() {
                (ch.to_string(), format!("Digit{ch}"), ch as u32)
            } else {
                (primary.clone(), String::new(), ch as u32)
            }
        }
        _ => return Err(format!("暂不支持的按键：{primary}")),
    };
    Ok(CdpKeySpec {
        key,
        code,
        vk,
        modifiers,
    })
}

// ── Windows WebView2 进程内原生 CDP 调用封装 ───────────────────────────────

#[cfg(target_os = "windows")]
pub fn cdp_call_blocking(
    webview: &Webview,
    method: &str,
    params: Value,
    timeout_ms: u64,
) -> Result<Value, String> {
    use std::sync::mpsc;
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows_core::PCWSTR;

    let method_owned = method.to_owned();
    let params_str = serde_json::to_string(&params).unwrap_or_else(|_| "{}".to_owned());
    let (tx, rx) = mpsc::channel::<Result<String, String>>();

    webview
        .with_webview(move |platform_wv| {
            let controller = platform_wv.controller();
            let core = match unsafe { controller.CoreWebView2() } {
                Ok(c) => c,
                Err(err) => {
                    let _ = tx.send(Err(format!("获取 CoreWebView2 失败：{err}")));
                    return;
                }
            };
            let method_wide: Vec<u16> = method_owned
                .encode_utf16()
                .chain(std::iter::once(0))
                .collect();
            let params_wide: Vec<u16> = params_str
                .encode_utf16()
                .chain(std::iter::once(0))
                .collect();
            let tx_cb = tx.clone();
            let method_err = method_owned.clone();
            let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                move |hr, result_json| {
                    if let Err(err) = hr {
                        let _ = tx_cb.send(Err(format!("CDP {method_err} 返回错误：{err}")));
                    } else {
                        let _ = tx_cb.send(Ok(result_json));
                    }
                    Ok(())
                },
            ));
            let call_res = unsafe {
                core.CallDevToolsProtocolMethod(
                    PCWSTR(method_wide.as_ptr()),
                    PCWSTR(params_wide.as_ptr()),
                    &handler,
                )
            };
            if let Err(err) = call_res {
                let _ = tx.send(Err(format!("调用 CDP {method_owned} 失败：{err}")));
            }
        })
        .map_err(|e| format!("调度 WebView2 线程失败：{e}"))?;

    let raw = rx
        .recv_timeout(Duration::from_millis(timeout_ms.max(1000)))
        .map_err(|_| format!("CDP {method} 响应超时（>{timeout_ms}ms）"))??;
    if raw.trim().is_empty() {
        return Ok(json!({}));
    }
    serde_json::from_str(&raw).map_err(|e| format!("解析 CDP {method} 响应失败：{e}"))
}

#[cfg(not(target_os = "windows"))]
pub fn cdp_call_blocking(
    _webview: &Webview,
    method: &str,
    _params: Value,
    _timeout_ms: u64,
) -> Result<Value, String> {
    Err(format!("当前平台暂未实现进程内 CDP：{method}"))
}

async fn cdp_call_async(
    webview: Webview,
    method: &'static str,
    params: Value,
    timeout_ms: u64,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        cdp_call_blocking(&webview, method, params, timeout_ms)
    })
    .await
    .map_err(|e| format!("CDP 后台任务中断：{e}"))?
}

/// 抽取页面可交互元素并打上 `data-yc-ref="eN"` 索引，同时检测登录弹窗与人机验证。
/// 兼容现代 SPA 与主流创作平台（小红书/抖音/B站/公众号/知乎）的自定义组件按钮（如 `<xhs-publish-btn>`）、
/// 非语义 clickable Tab（如 `.creator-tab`）与富文本编辑器（TipTap/ProseMirror/Quill）。
const SNAPSHOT_JS: &str = r#"(() => {
  const crossOriginFrames = [];
  const collectDocs = () => {
    const list = [{ doc: document, win: window, ox: 0, oy: 0 }];
    const queue = [{ root: document, doc: document, win: window, ox: 0, oy: 0, depth: 0 }];
    const vw = Math.max(100, window.innerWidth || 1280);
    const vh = Math.max(100, window.innerHeight || 720);
    const scanShadowHosts = (node, doc, win, ox, oy, depth) => {
      if (depth >= 3 || list.length >= 24) return;
      for (const el of node.querySelectorAll('*')) {
        if (el.shadowRoot) {
          list.push({ doc: el.shadowRoot, ownerDoc: doc, win, ox, oy, isShadow: true });
          scanShadowHosts(el.shadowRoot, doc, win, ox, oy, depth + 1);
        }
      }
    };
    scanShadowHosts(document, document, window, 0, 0, 0);
    while (queue.length > 0 && list.length < 24) {
      const cur = queue.shift();
      if (!cur || cur.depth >= 2) continue;
      const iframes = cur.doc.querySelectorAll('iframe');
      for (const ifr of iframes) {
        const rect = ifr.getBoundingClientRect();
        if (rect.width < 12 || rect.height < 12) continue;
        const ox = cur.ox + rect.left;
        const oy = cur.oy + rect.top;
        try {
          const idoc = ifr.contentDocument;
          const iwin = ifr.contentWindow;
          if (!idoc || !iwin || !idoc.body) {
            if (crossOriginFrames.length < 8 && oy + rect.height >= 0 && oy <= vh) {
              crossOriginFrames.push({
                src: String(ifr.getAttribute('src') || 'cross-origin-iframe').slice(0, 140),
                xNorm: Math.max(0, Math.min(1000, Math.round(((ox + rect.width / 2) / vw) * 1000))),
                yNorm: Math.max(0, Math.min(1000, Math.round(((oy + rect.height / 2) / vh) * 1000))),
                widthNorm: Math.max(1, Math.min(1000, Math.round((rect.width / vw) * 1000))),
                heightNorm: Math.max(1, Math.min(1000, Math.round((rect.height / vh) * 1000))),
              });
            }
            continue;
          }
          list.push({ doc: idoc, win: iwin, ox, oy });
          scanShadowHosts(idoc, idoc, iwin, ox, oy, 0);
          queue.push({ root: idoc, doc: idoc, win: iwin, ox, oy, depth: cur.depth + 1 });
        } catch (_e) {
          // 跨域 iframe 暴露归一化区域坐标给视觉模式操作，不抛错
          if (crossOriginFrames.length < 8 && oy + rect.height >= 0 && oy <= vh) {
            crossOriginFrames.push({
              src: String(ifr.getAttribute('src') || 'cross-origin-iframe').slice(0, 140),
              xNorm: Math.max(0, Math.min(1000, Math.round(((ox + rect.width / 2) / vw) * 1000))),
              yNorm: Math.max(0, Math.min(1000, Math.round(((oy + rect.height / 2) / vh) * 1000))),
              widthNorm: Math.max(1, Math.min(1000, Math.round((rect.width / vw) * 1000))),
              heightNorm: Math.max(1, Math.min(1000, Math.round((rect.height / vh) * 1000))),
            });
          }
        }
      }
    }
    return list;
  };

  const docFrames = collectDocs();
  const isVisible = (el, win, oy) => {
    if (el.tagName === 'INPUT' && (el.type || '').toLowerCase() === 'file') return true;
    const style = win.getComputedStyle(el);
    if (!style || style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    const absTop = rect.top + oy;
    const absBottom = rect.bottom + oy;
    return rect.width >= 4 && rect.height >= 4 && absBottom >= -100 && absTop <= window.innerHeight + 600;
  };

  for (const frame of docFrames) {
    frame.doc.querySelectorAll('[data-yc-ref]').forEach((n) => n.removeAttribute('data-yc-ref'));
  }

  const semanticSelector = [
    'a[href]',
    'button',
    'input',
    'textarea',
    'select',
    '[role="button"]',
    '[role="tab"]',
    '[role="menuitem"]',
    '[role="textbox"]',
    '[contenteditable="true"]',
    '.tiptap',
    '.ProseMirror',
    '.ql-editor'
  ].join(',');

  // 补充扫描主流创作平台（小红书 / 微信公众号 / 抖音 / B站）常见的自定义 Web Component 与可点击 Tab/按钮
  const platformActionRe = /^(上传图文|上传视频|写长文|写新图文|写新文章|图文消息|图片消息|图片\/文字|新的创作|文章|发播客|发布|发布笔记|立即发布|确认发布|发表|群发|保存并群发|投稿|立即投稿|暂存离开|存草稿|保存草稿|保存为草稿|草稿箱|内容分析|图文分析|数据统计|数据分析|数据看板|笔记数据|直播数据|单篇群发|单篇图文|发表记录|内容与数据|全部文章|下载数据明细|导出数据|最近30天|近30天|最近7天|近7天|从图片库选择|本地上传|从本地上传|上传图片|图片|添加封面|选择封面|预览|原创|我知道了|下一步|下一页|上一页|[2-9]|确认|取消|完成|关联|添加话题|话题|原创声明|收起侧边栏|#[^\s]{1,18})$/;
  const customSelector = [
    '[class*="creator-tab"]',
    '[class*="publish-btn"]',
    '[class*="publishBtn"]',
    '[class*="d-button"]',
    '[class*="d-pagination"] [class*="item"]',
    '[class*="pagination"] button',
    '[class*="pagination"] li',
    '[class*="pager"] li',
    '[class*="menu-item"]',
    '[class*="upload-btn"]',
    '[class*="submit-btn"]',
    '[class*="tab-item"]',
    '[class*="weui-desktop-btn"]',
    '[class*="weui-desktop-tab"]',
    '[class*="weui-desktop-pagination"]',
    '[class*="weui-desktop-dropdown"]'
  ].join(',');

  const inferCustomLabel = (tag) => {
    if (/publish/i.test(tag)) return '发布 (' + tag + ')';
    if (/submit|post|send/i.test(tag)) return '提交 (' + tag + ')';
    if (/upload/i.test(tag)) return '上传 (' + tag + ')';
    return tag;
  };

  const elements = [];
  const seenKeys = new Set();
  let seq = 1;

  for (const frame of docFrames) {
    const { doc, win, ox, oy } = frame;
    const candidateSet = new Set(Array.from(doc.querySelectorAll(semanticSelector)));
    doc.querySelectorAll(customSelector).forEach((el) => candidateSet.add(el));
    // 兼容微信公众号 UEditor iframe 内部 <body class="view" contenteditable="true">
    if (doc !== document && doc.body && (doc.body.isContentEditable || doc.designMode === 'on')) {
      candidateSet.add(doc.body);
    }

    for (const el of doc.querySelectorAll('*')) {
      const tag = (el.tagName || '').toLowerCase();
      // 捕获关闭 Shadow DOM 的自定义组件按钮（例如小红书 <xhs-publish-btn>）
      if (tag.includes('-') && /(publish|submit|btn|button|post|send|upload|tab)/i.test(tag)) {
        candidateSet.add(el);
        continue;
      }
      if (tag === 'div' || tag === 'span' || tag === 'li') {
        if (el.children.length > 3) continue;
        const txt = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
        if (!txt || txt.length > 20) continue;
        const style = win.getComputedStyle(el);
        if (style && style.cursor === 'pointer' && platformActionRe.test(txt)) {
          candidateSet.add(el);
        }
      }
    }

    for (const el of candidateSet) {
      if (elements.length >= 110) break;
      if (!isVisible(el, win, oy)) continue;
      const rect = el.getBoundingClientRect();
      const tag = (el.tagName || '').toLowerCase();
      const inputType = tag === 'input' ? (el.getAttribute('type') || 'text').toLowerCase() : '';
      const isFileInput = tag === 'input' && inputType === 'file';
      const isCustomBtn = tag.includes('-') && /(publish|submit|btn|button|post|send|upload|tab)/i.test(tag);
      const isRichEditor =
        Boolean(el.isContentEditable) ||
        (tag === 'body' && doc.designMode === 'on') ||
        el.classList.contains('ProseMirror') ||
        el.classList.contains('tiptap') ||
        el.classList.contains('ql-editor');
      const dataPh = (
        el.getAttribute('placeholder') ||
        el.getAttribute('data-placeholder') ||
        (isRichEditor ? (el.querySelector('[data-placeholder]')?.getAttribute('data-placeholder') || '') : '')
      ).replace(/\s+/g, ' ').trim();
      let label = (
        el.getAttribute('aria-label') ||
        el.getAttribute('title') ||
        el.innerText ||
        el.textContent ||
        dataPh ||
        el.getAttribute('name') ||
        ''
      ).replace(/\s+/g, ' ').trim().slice(0, 80);
      if (!label && isCustomBtn) {
        label = inferCustomLabel(tag);
      }
      if (!label && /pagination|pager/i.test(String(el.className || ''))) {
        const cls = String(el.className || '');
        if (/next/i.test(cls)) label = '下一页';
        else if (/prev/i.test(cls)) label = '上一页';
      }
      if (isRichEditor) {
        const hint = dataPh || (doc !== document ? '公众号富文本编辑区(iframe)' : '输入正文内容');
        label = label ? ('正文富文本编辑框: ' + label.slice(0, 50)) : ('正文富文本编辑框 (' + hint.slice(0, 40) + ')');
      }
      if (isFileInput) {
        const acc = (el.getAttribute('accept') || '').trim();
        if (!label) label = acc ? ('文件上传框 ' + acc.slice(0, 40)) : '文件上传框';
      }
      if (!label && !isFileInput && tag !== 'input' && tag !== 'textarea' && !isRichEditor) continue;

      const cx = Math.round(rect.left + ox + rect.width / 2);
      const cy = Math.round(rect.top + oy + rect.height / 2);
      // 同坐标重叠父子节点去重（文件框永不去重）
      if (!isFileInput) {
        const key = label + '@' + Math.round(cx / 12) + ',' + Math.round(cy / 12);
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
      }

      const refId = 'e' + seq++;
      el.setAttribute('data-yc-ref', refId);
      elements.push({
        refId,
        tag,
        role: el.getAttribute('role') || (isCustomBtn ? 'button' : (isRichEditor ? 'textbox' : '')),
        inputType,
        label,
        placeholder: (dataPh || (isFileInput ? (el.getAttribute('accept') || '') : '')).slice(0, 60),
        value: (tag === 'input' || tag === 'textarea' || tag === 'select')
          ? (inputType === 'password' ? '***' : String(el.value || '').slice(0, 60))
          : (isRichEditor ? String(el.innerText || '').trim().slice(0, 60) : ''),
        href: tag === 'a' ? String(el.getAttribute('href') || '').slice(0, 140) : '',
        x: cx,
        y: cy,
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        isFileInput,
        disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true')
      });
    }
  }

  // 优先提取页面上的真实 <table>（含 Ant Design / Red Design / WeUI 拆分布局表头+表体），转为纯制表符 TSV 供前端 10ms 零延迟确定性解析
  const tableBlocks = [];
  for (const f of docFrames) {
    const tables = Array.from(f.doc.querySelectorAll('table'));
    const pendingHeaders = [];
    for (const tbl of tables) {
      const style = f.win.getComputedStyle(tbl);
      if (!style || style.display === 'none' || style.visibility === 'hidden') continue;
      const rows = Array.from(tbl.querySelectorAll('tr')).map((tr) =>
        Array.from(tr.querySelectorAll('th,td')).map((c) =>
          (c.innerText || c.textContent || '').replace(/\s+/g, ' ').trim(),
        ),
      ).filter((cells) => cells.length >= 2 && cells.some((x) => x.length > 0));
      if (rows.length === 0) continue;
      const hasTh = Boolean(tbl.querySelector('th')) && !tbl.querySelector('tbody td');
      const looksLikeHeaderOnly =
        rows.length <= 2 &&
        (hasTh || /基础信息|笔记标题|图文标题|曝光|观看|阅读|点击率|完读|点赞|送达/.test(rows[0].join(' ')));
      if (looksLikeHeaderOnly && tables.length > 1) {
        pendingHeaders.push(...rows.map((r) => r.join('\t')));
        continue;
      }
      if (rows.length >= 2 || (pendingHeaders.length > 0 && rows.length >= 1)) {
        const merged = pendingHeaders.length > 0
          ? [...pendingHeaders, ...rows.map((r) => r.join('\t'))]
          : rows.map((r) => r.join('\t'));
        pendingHeaders.length = 0;
        tableBlocks.push(merged.join('\n'));
      }
    }
    if (tableBlocks.length === 0) {
      const divTables = Array.from(f.doc.querySelectorAll('[role="table"], [class*="d-table"]'));
      for (const dt of divTables) {
        const rowEls = Array.from(dt.querySelectorAll('[role="row"], tr'));
        const rows = rowEls.map((tr) =>
          Array.from(tr.querySelectorAll('[role="columnheader"], [role="cell"], th, td')).map((c) =>
            (c.innerText || c.textContent || '').replace(/\s+/g, ' ').trim(),
          ),
        ).filter((cells) => cells.length >= 2 && cells.some((x) => x.length > 0));
        if (rows.length >= 2) {
          tableBlocks.push(rows.map((r) => r.join('\t')).join('\n'));
        }
      }
    }
  }

  const rawTextParts = docFrames
    .filter((f) => !f.isShadow)
    .map((f) => (f.doc.body ? (f.doc.body.innerText || '') : ''))
    .filter((s) => s.trim().length > 0);
  const rawBody = (
    tableBlocks.length > 0
      ? tableBlocks.join('\n\n') + '\n\n' + rawTextParts.join('\n\n')
      : rawTextParts.join('\n\n')
  );
  const bodyText = rawBody
    .replace(/\r\n/g, '\n')
    .replace(/[ \f\v]+/g, ' ')
    .replace(/\t+/g, '\t')
    .replace(/[ ]*\n[ ]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const low = bodyText.toLowerCase();
  const hasCaptchaOrVerify =
    /验证码|滑块验证|人机验证|安全验证|拖动滑块|点选文字|captcha|recaptcha|turnstile|verify you are human|are you a robot/i.test(bodyText) ||
    Boolean(document.querySelector('iframe[src*="captcha"], iframe[src*="turnstile"], iframe[src*="recaptcha"], [class*="captcha" i]'));
  const hasLoginPrompt =
    /(扫码登录|短信登录|手机号登录|微信扫码|密码登录|请先登录|sign in|log in)/i.test(low) &&
    (/login|signin|passport|auth/i.test(location.href) || Boolean(document.querySelector('input[type="password"]')));
  return {
    url: location.href,
    title: document.title || location.hostname || '新标签页',
    textSummary: bodyText.slice(0, 24000),
    hasCaptchaOrVerify,
    hasLoginPrompt,
    elements,
    crossOriginFrames
  };
})()"#;

fn find_ref_js_helper(ref_json: &str) -> String {
    format!(
        r#"const findRef = (rootNode, ox, oy, depth) => {{
    if (!rootNode || depth > 4) return null;
    const direct = rootNode.querySelector('[data-yc-ref=' + {ref_json} + ']');
    if (direct) return {{ el: direct, ox, oy }};
    for (const host of rootNode.querySelectorAll('*')) {{
      if (host.shadowRoot) {{
        const inShadow = findRef(host.shadowRoot, ox, oy, depth + 1);
        if (inShadow) return inShadow;
      }}
    }}
    if (depth >= 2) return null;
    for (const ifr of rootNode.querySelectorAll('iframe')) {{
      try {{
        const idoc = ifr.contentDocument;
        if (!idoc) continue;
        const r = ifr.getBoundingClientRect();
        const found = findRef(idoc, ox + r.left, oy + r.top, depth + 1);
        if (found) return found;
      }} catch (_e) {{}}
    }}
    return null;
  }};"#
    )
}

fn build_resolve_ref_js(ref_id: &str) -> String {
    let ref_json = serde_json::to_string(ref_id).unwrap_or_else(|_| "\"\"".to_owned());
    let helper = find_ref_js_helper(&ref_json);
    format!(
        r#"(() => {{
  {helper}
  const hit = findRef(document, 0, 0, 0);
  if (!hit) return {{ found: false }};
  const {{ el, ox, oy }} = hit;
  el.scrollIntoView({{ block: 'center', inline: 'center', behavior: 'instant' }});
  const rect = el.getBoundingClientRect();
  const tag = (el.tagName || '').toLowerCase();
  // 小红书 <xhs-publish-btn> 为宽底栏（左「暂存离开」cx-72，右红「发布」cx+72），精准点击右侧发布按钮
  const xOffset = (tag === 'xhs-publish-btn' && rect.width >= 260) ? 72 : 0;
  return {{
    found: true,
    tag,
    isContentEditable: Boolean(el.isContentEditable) || (tag === 'body' && el.ownerDocument?.designMode === 'on'),
    x: rect.left + ox + rect.width / 2 + xOffset,
    y: rect.top + oy + rect.height / 2,
    width: rect.width,
    height: rect.height
  }};
}})()"#
    )
}

fn build_focus_and_clear_js(ref_id: &str, clear: bool) -> String {
    let ref_json = serde_json::to_string(ref_id).unwrap_or_else(|_| "\"\"".to_owned());
    let helper = find_ref_js_helper(&ref_json);
    format!(
        r#"(() => {{
  {helper}
  const hit = findRef(document, 0, 0, 0);
  if (!hit) return {{ found: false }};
  const {{ el, ox, oy }} = hit;
  const ownerDoc = el.ownerDocument || document;
  const ownerWin = ownerDoc.defaultView || window;
  el.scrollIntoView({{ block: 'center', inline: 'center', behavior: 'instant' }});
  const wasFocused = ownerDoc.activeElement === el || el.contains(ownerDoc.activeElement);
  el.focus();
  const isEditable = Boolean(el.isContentEditable) || ((el.tagName || '').toLowerCase() === 'body' && ownerDoc.designMode === 'on');
  if ({clear}) {{
    if ('value' in el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) {{
      const proto = el.tagName === 'TEXTAREA' ? ownerWin.HTMLTextAreaElement.prototype : ownerWin.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, '');
      else el.value = '';
      el.dispatchEvent(new Event('input', {{ bubbles: true }}));
      el.dispatchEvent(new Event('change', {{ bubbles: true }}));
    }} else if (isEditable) {{
      try {{
        ownerDoc.execCommand('selectAll', false, null);
        ownerDoc.execCommand('delete', false, null);
      }} catch (_e) {{}}
      if ((el.innerText || '').trim().length > 0) {{
        el.innerHTML = '';
      }}
      el.dispatchEvent(new Event('input', {{ bubbles: true }}));
    }}
  }} else {{
    // 追加模式：严禁跳到正文中间，强制将选区折叠到最末尾（兼容 TipTap/ProseMirror/Quill/UEditor iframe 与原生输入框）
    if ('value' in el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) {{
      const len = String(el.value || '').length;
      if (typeof el.setSelectionRange === 'function') {{
        el.setSelectionRange(len, len);
      }}
    }} else if (isEditable) {{
      try {{
        const range = ownerDoc.createRange();
        range.selectNodeContents(el);
        range.collapse(false);
        const sel = ownerWin.getSelection();
        if (sel) {{
          sel.removeAllRanges();
          sel.addRange(range);
        }}
      }} catch (_e) {{}}
    }}
  }}
  const rect = el.getBoundingClientRect();
  return {{
    found: true,
    wasFocused,
    isContentEditable: isEditable,
    x: rect.left + ox + Math.min(32, rect.width / 2),
    y: rect.top + oy + Math.min(22, rect.height / 2)
  }};
}})()"#
    )
}

fn eval_result_value(cdp_resp: &Value) -> Result<Value, String> {
    if let Some(exc) = cdp_resp.get("exceptionDetails") {
        let msg = exc
            .pointer("/exception/description")
            .or_else(|| exc.get("text"))
            .and_then(|v| v.as_str())
            .unwrap_or("页面脚本执行异常");
        return Err(msg.to_owned());
    }
    Ok(cdp_resp
        .pointer("/result/value")
        .cloned()
        .unwrap_or(Value::Null))
}

fn apply_tab_visibility(app: &AppHandle, manager: &BrowserManager) {
    let (visible, detached, active_id, bounds, tabs) = {
        let g = manager.inner.lock().unwrap();
        (
            g.visible,
            g.detached,
            g.active_tab_id.clone(),
            g.bounds.clone(),
            g.tabs.clone(),
        )
    };
    let popout_size = if detached {
        app.get_window(POPOUT_WINDOW_LABEL)
            .and_then(|w| {
                w.inner_size()
                    .ok()
                    .map(|s| (s, w.scale_factor().unwrap_or(1.0)))
            })
            .map(|(s, sf)| BrowserBounds {
                x: 0.0,
                y: 0.0,
                width: (s.width as f64 / sf).max(320.0),
                height: (s.height as f64 / sf).max(240.0),
            })
    } else {
        None
    };

    for tab in tabs {
        if let Some(wv) = app.get_webview(&tab.label) {
            let is_active = active_id.as_deref() == Some(tab.id.as_str());
            if detached && tab.detached && is_active {
                if let Some(ref pb) = popout_size {
                    let _ = wv.set_bounds(Rect {
                        position: LogicalPosition::new(pb.x, pb.y).into(),
                        size: LogicalSize::new(pb.width, pb.height).into(),
                    });
                }
                let _ = wv.show();
            } else if !detached && visible && is_active {
                let _ = wv.set_bounds(Rect {
                    position: LogicalPosition::new(bounds.x, bounds.y).into(),
                    size: LogicalSize::new(bounds.width.max(120.0), bounds.height.max(120.0))
                        .into(),
                });
                let _ = wv.show();
                #[cfg(target_os = "windows")]
                {
                    let _ = wv.with_webview(|platform_wv| unsafe {
                        let _ = platform_wv.controller().SetIsVisible(true);
                    });
                }
            } else {
                let _ = wv.hide();
            }
        }
    }
}

// ── Tauri Async Commands（防 Windows WebView2 死锁） ────────────────────────

#[tauri::command]
pub async fn browser_state(
    manager: tauri::State<'_, BrowserManager>,
) -> Result<BrowserStateSnapshot, String> {
    Ok(manager.snapshot())
}

#[tauri::command]
pub async fn browser_open_tab(
    app: AppHandle,
    manager: tauri::State<'_, BrowserManager>,
    url: Option<String>,
    bounds: Option<BrowserBounds>,
    show: Option<bool>,
) -> Result<BrowserStateSnapshot, String> {
    let target_url = normalize_browser_url(url.as_deref().unwrap_or(DEFAULT_HOME_URL))?;
    let (tab_id, label, profile_dir, eff_bounds, is_detached) = {
        let mut g = manager.inner.lock().unwrap();
        if let Some(b) = bounds {
            if b.width >= 80.0 && b.height >= 80.0 {
                g.bounds = b;
            }
        }
        if let Some(s) = show {
            g.visible = s;
        } else {
            g.visible = true;
        }
        let seq = g.next_seq;
        g.next_seq += 1;
        let id = format!("tab-{seq}");
        let label = format!("ycb-tab-{seq}");
        let info = BrowserTabInfo {
            id: id.clone(),
            label: label.clone(),
            title: target_url.host_str().unwrap_or("加载中…").to_owned(),
            url: target_url.as_str().to_owned(),
            loading: true,
            detached: g.detached,
        };
        let idx = g.tabs.len();
        g.tabs.push(info);
        g.tab_order_map.insert(id.clone(), idx);
        g.active_tab_id = Some(id.clone());
        (
            id,
            label,
            g.profile_dir.clone(),
            g.bounds.clone(),
            g.detached,
        )
    };

    let host_window = if is_detached {
        app.get_window(POPOUT_WINDOW_LABEL)
            .or_else(|| app.get_window("main"))
    } else {
        app.get_window("main")
    }
    .ok_or_else(|| "找不到云章主窗口".to_owned())?;

    let app_for_load = app.clone();
    let mgr_for_load = manager.inner().clone();
    let tab_id_for_load = tab_id.clone();

    let app_for_new = app.clone();
    let label_for_new = label.clone();

    let app_for_dl = app.clone();
    let mgr_for_dl = manager.inner().clone();

    let builder = WebviewBuilder::new(&label, WebviewUrl::External(target_url.clone()))
        .data_directory(profile_dir)
        .additional_browser_args(
            "--proxy-bypass-list=*.douyin.com;*.iesdouyin.com;*.bytedance.com;*.byteimg.com;*.xiaohongshu.com;*.xhscdn.com;*.bilibili.com;*.toutiao.com;*.baidu.com",
        )
        .on_download(move |_wv, event| {
            match event {
                DownloadEvent::Requested { url, destination } => {
                    let raw_name = destination
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("export.xlsx");
                    let safe_name: String = raw_name
                        .chars()
                        .map(|c| {
                            if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                                '_'
                            } else {
                                c
                            }
                        })
                        .collect();
                    let final_name = format!(
                        "{}-{}",
                        chrono::Utc::now().timestamp_millis(),
                        if safe_name.trim().is_empty() {
                            "export.xlsx"
                        } else {
                            safe_name.trim()
                        }
                    );
                    let dl_dir = {
                        let g = mgr_for_dl.inner.lock().unwrap();
                        g.downloads_dir.clone()
                    };
                    let _ = std::fs::create_dir_all(&dl_dir);
                    let target = dl_dir.join(final_name);
                    {
                        let mut g = mgr_for_dl.inner.lock().unwrap();
                        g.pending_downloads.insert(url.as_str().to_owned(), target.clone());
                    }
                    *destination = target;
                }
                DownloadEvent::Finished { url, path, success } => {
                    let dl_info = {
                        let mut g = mgr_for_dl.inner.lock().unwrap();
                        let fallback_path = g.pending_downloads.remove(url.as_str());
                        let final_path = path.or(fallback_path);
                        final_path.map(|p| {
                            let file_name = p
                                .file_name()
                                .and_then(|n| n.to_str())
                                .unwrap_or("export.xlsx")
                                .to_owned();
                            let info = BrowserDownloadInfo {
                                path: p.to_string_lossy().into_owned(),
                                file_name,
                                url: url.as_str().to_owned(),
                                finished_at: chrono::Utc::now().timestamp_millis(),
                                success,
                            };
                            if success {
                                g.last_download = Some(info.clone());
                            }
                            info
                        })
                    };
                    if let Some(info) = dl_info {
                        let _ = app_for_dl.emit_to("main", "browser:download", &info);
                        mgr_for_dl.emit_state(&app_for_dl);
                    }
                }
                _ => {}
            }
            true
        })
        .on_page_load(move |wv, payload| {
            let event_url = payload.url().as_str().to_owned();
            let loading = matches!(payload.event(), PageLoadEvent::Started);
            {
                let mut g = mgr_for_load.inner.lock().unwrap();
                if let Some(tab) = g.tabs.iter_mut().find(|t| t.id == tab_id_for_load) {
                    tab.url = event_url.clone();
                    tab.loading = loading;
                    if !loading {
                        if let Some(host) = payload.url().host_str() {
                            if tab.title.is_empty() || tab.title == "加载中…" {
                                tab.title = host.to_owned();
                            }
                        }
                    }
                }
            }
            // 加载完成时尝试通过 WebView2 异步读取真实页面标题（非阻塞）
            if !loading {
                let wv_title = wv.clone();
                let mgr_title = mgr_for_load.clone();
                let app_title = app_for_load.clone();
                let tid_title = tab_id_for_load.clone();
                tauri::async_runtime::spawn(async move {
                    if let Ok(resp) = cdp_call_async(
                        wv_title,
                        "Runtime.evaluate",
                        json!({ "expression": "document.title", "returnByValue": true }),
                        3000,
                    )
                    .await
                    {
                        if let Some(title) = resp.pointer("/result/value").and_then(|v| v.as_str()) {
                            let clean = title.trim();
                            if !clean.is_empty() {
                                let mut g = mgr_title.inner.lock().unwrap();
                                if let Some(tab) = g.tabs.iter_mut().find(|t| t.id == tid_title) {
                                    tab.title = clean.chars().take(48).collect();
                                }
                            }
                            mgr_title.emit_state(&app_title);
                        }
                    }
                });
            }
            mgr_for_load.emit_state(&app_for_load);
        })
        .on_new_window(move |new_url, _features| {
            // 拦截 target="_blank" 新窗口，直接在内置浏览器当前页打开以保持登录态与嵌入体验（异步调度避免阻塞 UI 线程）
            let app_nav = app_for_new.clone();
            let label_nav = label_for_new.clone();
            tauri::async_runtime::spawn(async move {
                if let Some(wv) = app_nav.get_webview(&label_nav) {
                    let _ = wv.navigate(new_url);
                }
            });
            NewWindowResponse::Deny
        });

    let (pos, size) = if is_detached {
        let sf = host_window.scale_factor().unwrap_or(1.0);
        let sz = host_window
            .inner_size()
            .map(|s| {
                LogicalSize::new(
                    (s.width as f64 / sf).max(320.0),
                    (s.height as f64 / sf).max(240.0),
                )
            })
            .unwrap_or_else(|_| LogicalSize::new(1180.0, 800.0));
        (LogicalPosition::new(0.0, 0.0), sz)
    } else {
        (
            LogicalPosition::new(eff_bounds.x, eff_bounds.y),
            LogicalSize::new(eff_bounds.width.max(120.0), eff_bounds.height.max(120.0)),
        )
    };

    let created = host_window
        .add_child(builder, pos, size)
        .map_err(|e| format!("创建内置浏览器子视图失败：{e}"))?;

    // Windows 下 add_child 新建的子 WebView2 HWND 默认可能排在主 WebView2 之下（导致被底层占位遮挡，
    // 只有弹出独立窗再收回触发 reparent 后才置顶）。创建后立即 reparent 回宿主窗口即可置顶显示。
    if !is_detached {
        let _ = created.reparent(&host_window);
    }

    // 隐藏其他非激活标签页，只显示新标签页（若当前 visible=false 则也先隐藏）
    let visible_now = manager.inner.lock().unwrap().visible;
    if !visible_now && !is_detached {
        let _ = created.hide();
    }
    apply_tab_visibility(&app, manager.inner());
    if visible_now && !is_detached {
        let _ = created.set_focus();
    }
    manager.emit_state(&app);
    Ok(manager.snapshot())
}

#[tauri::command]
pub async fn browser_open_external(url: String) -> Result<bool, String> {
    let target_url = normalize_browser_url(&url)?;
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(target_url.as_str())
            .spawn()
            .map_err(|e| format!("无法调用系统浏览器打开链接：{e}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(target_url.as_str())
            .spawn()
            .map_err(|e| format!("无法调用系统浏览器打开链接：{e}"))?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(target_url.as_str())
            .spawn()
            .map_err(|e| format!("无法调用系统浏览器打开链接：{e}"))?;
    }
    Ok(true)
}

#[tauri::command]
pub async fn browser_navigate(
    app: AppHandle,
    manager: tauri::State<'_, BrowserManager>,
    url: String,
    tab_id: Option<String>,
) -> Result<BrowserStateSnapshot, String> {
    let target_url = normalize_browser_url(&url)?;
    // 若还没有任何标签页，直接新建一个
    let has_tabs = !manager.inner.lock().unwrap().tabs.is_empty();
    if !has_tabs {
        return browser_open_tab(
            app,
            manager,
            Some(target_url.as_str().to_owned()),
            None,
            Some(true),
        )
        .await;
    }
    let (tid, label) = manager.active_label(tab_id.as_deref())?;
    let wv = app
        .get_webview(&label)
        .ok_or_else(|| format!("内置浏览器视图 {label} 不存在"))?;
    wv.navigate(target_url.clone())
        .map_err(|e| format!("页面跳转失败：{e}"))?;
    {
        let mut g = manager.inner.lock().unwrap();
        if let Some(tab) = g.tabs.iter_mut().find(|t| t.id == tid) {
            tab.url = target_url.as_str().to_owned();
            tab.loading = true;
        }
    }
    manager.emit_state(&app);
    Ok(manager.snapshot())
}

#[tauri::command]
pub async fn browser_select_tab(
    app: AppHandle,
    manager: tauri::State<'_, BrowserManager>,
    tab_id: String,
) -> Result<BrowserStateSnapshot, String> {
    {
        let mut g = manager.inner.lock().unwrap();
        if !g.tabs.iter().any(|t| t.id == tab_id) {
            return Err(format!("找不到标签页：{tab_id}"));
        }
        g.active_tab_id = Some(tab_id);
    }
    apply_tab_visibility(&app, manager.inner());
    manager.emit_state(&app);
    Ok(manager.snapshot())
}

#[tauri::command]
pub async fn browser_close_tab(
    app: AppHandle,
    manager: tauri::State<'_, BrowserManager>,
    tab_id: String,
) -> Result<BrowserStateSnapshot, String> {
    let label = {
        let mut g = manager.inner.lock().unwrap();
        let pos = g
            .tabs
            .iter()
            .position(|t| t.id == tab_id)
            .ok_or_else(|| format!("找不到标签页：{tab_id}"))?;
        let removed = g.tabs.remove(pos);
        if g.active_tab_id.as_deref() == Some(tab_id.as_str()) {
            g.active_tab_id = g.tabs.last().map(|t| t.id.clone());
        }
        removed.label
    };
    if let Some(wv) = app.get_webview(&label) {
        let _ = wv.close();
    }
    apply_tab_visibility(&app, manager.inner());
    manager.emit_state(&app);
    Ok(manager.snapshot())
}

#[tauri::command]
pub async fn browser_set_bounds(
    app: AppHandle,
    manager: tauri::State<'_, BrowserManager>,
    bounds: BrowserBounds,
) -> Result<BrowserStateSnapshot, String> {
    if bounds.width >= 60.0 && bounds.height >= 60.0 {
        manager.inner.lock().unwrap().bounds = bounds;
        apply_tab_visibility(&app, manager.inner());
    }
    Ok(manager.snapshot())
}

#[tauri::command]
pub async fn browser_set_visible(
    app: AppHandle,
    manager: tauri::State<'_, BrowserManager>,
    visible: bool,
) -> Result<BrowserStateSnapshot, String> {
    manager.inner.lock().unwrap().visible = visible;
    apply_tab_visibility(&app, manager.inner());
    Ok(manager.snapshot())
}

#[tauri::command]
pub async fn browser_toggle_detach(
    app: AppHandle,
    manager: tauri::State<'_, BrowserManager>,
    detach: Option<bool>,
) -> Result<BrowserStateSnapshot, String> {
    let currently_detached = manager.inner.lock().unwrap().detached;
    let want_detach = detach.unwrap_or(!currently_detached);
    if want_detach == currently_detached {
        return Ok(manager.snapshot());
    }

    if want_detach {
        // 创建独立停靠窗口并将现有浏览器标签 reparent 过去（零刷新、完整保留表单与登录态）
        let popout = if let Some(existing) = app.get_window(POPOUT_WINDOW_LABEL) {
            let _ = existing.unminimize();
            let _ = existing.show();
            let _ = existing.set_focus();
            existing
        } else {
            let w = WindowBuilder::new(&app, POPOUT_WINDOW_LABEL)
                .title("云章 · 内置浏览器（独立窗口）")
                .inner_size(1200.0, 820.0)
                .center()
                .build()
                .map_err(|e| format!("创建独立浏览窗口失败：{e}"))?;
            let app_ev = app.clone();
            let mgr_ev = manager.inner().clone();
            w.on_window_event(move |event| match event {
                WindowEvent::Resized(_) => {
                    // 关键：on_window_event 运行在 Windows 主事件循环线程，严禁同步调用
                    // w.inner_size()/w.scale_factor()/wv.reparent()，否则会造成事件循环自死锁。
                    let app_bg = app_ev.clone();
                    let mgr_bg = mgr_ev.clone();
                    tauri::async_runtime::spawn(async move {
                        apply_tab_visibility(&app_bg, &mgr_bg);
                    });
                }
                WindowEvent::CloseRequested { api, .. } => {
                    // 同步拦截关闭，再在异步工作线程中把 WebView2 reparent 回主窗口，避免 UI 线程死锁
                    api.prevent_close();
                    let app_bg = app_ev.clone();
                    let mgr_bg = mgr_ev.clone();
                    tauri::async_runtime::spawn(async move {
                        if let Some(main_win) = app_bg.get_window("main") {
                            let labels: Vec<String> = {
                                let mut g = mgr_bg.inner.lock().unwrap();
                                g.detached = false;
                                g.visible = true;
                                for t in &mut g.tabs {
                                    t.detached = false;
                                }
                                g.tabs.iter().map(|t| t.label.clone()).collect()
                            };
                            for lbl in labels {
                                if let Some(wv) = app_bg.get_webview(&lbl) {
                                    let _ = wv.reparent(&main_win);
                                }
                            }
                            let _ = main_win.set_focus();
                        }
                        if let Some(pw) = app_bg.get_window(POPOUT_WINDOW_LABEL) {
                            let _ = pw.hide();
                        }
                        apply_tab_visibility(&app_bg, &mgr_bg);
                        mgr_bg.emit_state(&app_bg);
                    });
                }
                _ => {}
            });
            w
        };

        let labels: Vec<String> = {
            let mut g = manager.inner.lock().unwrap();
            g.detached = true;
            for t in &mut g.tabs {
                t.detached = true;
            }
            g.tabs.iter().map(|t| t.label.clone()).collect()
        };
        for lbl in labels {
            if let Some(wv) = app.get_webview(&lbl) {
                wv.reparent(&popout)
                    .map_err(|e| format!("迁移浏览器视图到独立窗口失败：{e}"))?;
            }
        }
        let _ = popout.show();
        let _ = popout.set_focus();
    } else {
        let main_win = app
            .get_window("main")
            .ok_or_else(|| "找不到主窗口".to_owned())?;
        let labels: Vec<String> = {
            let mut g = manager.inner.lock().unwrap();
            g.detached = false;
            g.visible = true;
            for t in &mut g.tabs {
                t.detached = false;
            }
            g.tabs.iter().map(|t| t.label.clone()).collect()
        };
        for lbl in labels {
            if let Some(wv) = app.get_webview(&lbl) {
                wv.reparent(&main_win)
                    .map_err(|e| format!("收回浏览器视图到主窗口失败：{e}"))?;
            }
        }
        if let Some(pw) = app.get_window(POPOUT_WINDOW_LABEL) {
            let _ = pw.hide();
        }
        let _ = main_win.set_focus();
    }

    apply_tab_visibility(&app, manager.inner());
    manager.emit_state(&app);
    Ok(manager.snapshot())
}

#[tauri::command]
pub async fn browser_history_action(
    app: AppHandle,
    manager: tauri::State<'_, BrowserManager>,
    action: String, // back | forward | reload
    tab_id: Option<String>,
) -> Result<Value, String> {
    let (_tid, label) = manager.active_label(tab_id.as_deref())?;
    let wv = app
        .get_webview(&label)
        .ok_or_else(|| format!("内置浏览器视图 {label} 不存在"))?;
    match action.as_str() {
        "reload" => {
            wv.reload().map_err(|e| format!("刷新失败：{e}"))?;
            Ok(json!({ "ok": true, "action": "reload" }))
        }
        "back" => {
            let _ = cdp_call_async(
                wv,
                "Runtime.evaluate",
                json!({ "expression": "history.back()", "returnByValue": true }),
                4000,
            )
            .await?;
            Ok(json!({ "ok": true, "action": "back" }))
        }
        "forward" => {
            let _ = cdp_call_async(
                wv,
                "Runtime.evaluate",
                json!({ "expression": "history.forward()", "returnByValue": true }),
                4000,
            )
            .await?;
            Ok(json!({ "ok": true, "action": "forward" }))
        }
        other => Err(format!("不支持的导航动作：{other}")),
    }
}

#[derive(Clone, Debug)]
struct AxInteractiveNode {
    role: String,
    name: String,
    disabled: bool,
    backend_dom_node_id: Option<i64>,
}

fn ax_str_prop(node: &Value, key: &str) -> String {
    node.pointer(&format!("/{key}/value"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or("")
        .to_owned()
}

fn ax_bool_prop(node: &Value, prop_name: &str) -> bool {
    node.get("properties")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter().any(|p| {
                p.get("name").and_then(|n| n.as_str()) == Some(prop_name)
                    && p.pointer("/value/value").and_then(|b| b.as_bool()) == Some(true)
            })
        })
        .unwrap_or(false)
}

fn extract_ax_interactive_nodes(ax_resp: &Value) -> Vec<AxInteractiveNode> {
    let Some(nodes) = ax_resp.get("nodes").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for node in nodes {
        if node.get("ignored").and_then(|v| v.as_bool()) == Some(true) {
            continue;
        }
        let role = ax_str_prop(node, "role").to_ascii_lowercase();
        let is_interactive = matches!(
            role.as_str(),
            "button"
                | "link"
                | "textbox"
                | "searchbox"
                | "tab"
                | "menuitem"
                | "combobox"
                | "switch"
                | "checkbox"
                | "radio"
        );
        if !is_interactive {
            continue;
        }
        let name = ax_str_prop(node, "name");
        if name.is_empty() {
            continue;
        }
        out.push(AxInteractiveNode {
            role,
            name: name.chars().take(80).collect(),
            disabled: ax_bool_prop(node, "disabled"),
            backend_dom_node_id: node.get("backendDOMNodeId").and_then(|v| v.as_i64()),
        });
    }
    out
}

fn quad_bounds(quad: &[f64]) -> Option<(f64, f64, f64, f64)> {
    if quad.len() < 8 {
        return None;
    }
    let xs = [quad[0], quad[2], quad[4], quad[6]];
    let ys = [quad[1], quad[3], quad[5], quad[7]];
    let min_x = xs.iter().copied().fold(f64::INFINITY, f64::min);
    let max_x = xs.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let min_y = ys.iter().copied().fold(f64::INFINITY, f64::min);
    let max_y = ys.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    if !min_x.is_finite() || !max_x.is_finite() || !min_y.is_finite() || !max_y.is_finite() {
        return None;
    }
    let width = max_x - min_x;
    let height = max_y - min_y;
    if width < 4.0 || height < 4.0 {
        return None;
    }
    Some(((min_x + max_x) / 2.0, (min_y + max_y) / 2.0, width, height))
}

async fn enrich_elements_with_ax_tree(wv: Webview, elements: &mut Vec<BrowserElementRef>) -> usize {
    let _ = cdp_call_async(wv.clone(), "Accessibility.enable", json!({}), 1000).await;
    let Ok(ax_resp) =
        cdp_call_async(wv.clone(), "Accessibility.getFullAXTree", json!({}), 1800).await
    else {
        return 0;
    };
    let ax_nodes = extract_ax_interactive_nodes(&ax_resp);
    if ax_nodes.is_empty() {
        return 0;
    }

    let mut touched = 0usize;
    // 1. 为已有 DOM 元素补齐语义 role
    for el in elements.iter_mut() {
        if !el.role.is_empty() || el.label.is_empty() {
            continue;
        }
        let low = el.label.to_ascii_lowercase();
        if let Some(matched) = ax_nodes.iter().find(|n| n.name.to_ascii_lowercase() == low) {
            el.role = matched.role.clone();
            touched += 1;
        }
    }

    // 2. 补充 DOM 选择器漏掉的可交互无障碍节点（上限 6 个，避免额外耗时）
    let mut added = 0usize;
    let mut next_seq = elements.len() + 1;
    for node in ax_nodes {
        if added >= 6 || elements.len() >= 116 {
            break;
        }
        let low_name = node.name.to_ascii_lowercase();
        let already_present = elements.iter().any(|el| {
            let l = el.label.to_ascii_lowercase();
            !l.is_empty() && (l == low_name || l.contains(&low_name) || low_name.contains(&l))
        });
        if already_present {
            continue;
        }
        let Some(backend_id) = node.backend_dom_node_id else {
            continue;
        };
        let Ok(box_resp) = cdp_call_async(
            wv.clone(),
            "DOM.getBoxModel",
            json!({ "backendNodeId": backend_id }),
            600,
        )
        .await
        else {
            continue;
        };
        let quad: Vec<f64> = box_resp
            .pointer("/model/content")
            .and_then(|v| v.as_array())
            .map(|arr| arr.iter().filter_map(|x| x.as_f64()).collect())
            .unwrap_or_default();
        let Some((cx, cy, width, height)) = quad_bounds(&quad) else {
            continue;
        };
        if cx < 0.0 || !(0.0..=2000.0).contains(&cy) {
            continue;
        }
        let Ok(resolved) = cdp_call_async(
            wv.clone(),
            "DOM.resolveNode",
            json!({ "backendNodeId": backend_id }),
            600,
        )
        .await
        else {
            continue;
        };
        let Some(object_id) = resolved
            .pointer("/object/objectId")
            .and_then(|v| v.as_str())
        else {
            continue;
        };
        let ref_id = format!("e{next_seq}");
        let stamped = cdp_call_async(
            wv.clone(),
            "Runtime.callFunctionOn",
            json!({
                "objectId": object_id,
                "functionDeclaration": "function(refId) { if (this && this.setAttribute) { this.setAttribute('data-yc-ref', refId); return true; } return false; }",
                "arguments": [{ "value": ref_id }],
                "returnByValue": true
            }),
            600,
        )
        .await
        .ok()
        .and_then(|v| v.pointer("/result/value").and_then(|b| b.as_bool()))
        .unwrap_or(false);
        if !stamped {
            continue;
        }
        next_seq += 1;
        added += 1;
        elements.push(BrowserElementRef {
            ref_id,
            tag: "ax".to_owned(),
            role: node.role.clone(),
            input_type: if node.role == "textbox" || node.role == "searchbox" {
                "text".to_owned()
            } else {
                String::new()
            },
            label: node.name,
            placeholder: String::new(),
            value: String::new(),
            href: String::new(),
            x: cx.round(),
            y: cy.round(),
            width: width.round(),
            height: height.round(),
            is_file_input: false,
            disabled: node.disabled,
        });
    }
    touched + added
}

#[tauri::command]
pub async fn browser_snapshot(
    app: AppHandle,
    manager: tauri::State<'_, BrowserManager>,
    tab_id: Option<String>,
) -> Result<BrowserPageSnapshot, String> {
    let (tid, label) = manager.active_label(tab_id.as_deref())?;
    let wv = app
        .get_webview(&label)
        .ok_or_else(|| format!("内置浏览器视图 {label} 不存在"))?;
    let resp = cdp_call_async(
        wv.clone(),
        "Runtime.evaluate",
        json!({
            "expression": SNAPSHOT_JS,
            "returnByValue": true,
            "awaitPromise": false
        }),
        8000,
    )
    .await?;
    let val = eval_result_value(&resp)?;
    let url = val
        .get("url")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_owned();
    let title = val
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_owned();
    let text_summary = val
        .get("textSummary")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_owned();
    let has_captcha_or_verify = val
        .get("hasCaptchaOrVerify")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let has_login_prompt = val
        .get("hasLoginPrompt")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let mut elements: Vec<BrowserElementRef> = val
        .get("elements")
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();
    let cross_origin_frames: Vec<BrowserCrossOriginFrame> = val
        .get("crossOriginFrames")
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();

    let ax_count = enrich_elements_with_ax_tree(wv, &mut elements).await;

    // 顺手同步最新 URL 与标题到 tab 列表
    {
        let mut g = manager.inner.lock().unwrap();
        if let Some(tab) = g.tabs.iter_mut().find(|t| t.id == tid) {
            if !url.is_empty() {
                tab.url = url.clone();
            }
            if !title.is_empty() {
                tab.title = title.chars().take(48).collect();
            }
            tab.loading = false;
        }
    }
    manager.emit_state(&app);

    Ok(BrowserPageSnapshot {
        tab_id: tid,
        url,
        title,
        text_summary,
        has_captcha_or_verify,
        has_login_prompt,
        elements,
        ax_count,
        cross_origin_frames,
    })
}

#[tauri::command]
pub async fn browser_screenshot(
    app: AppHandle,
    manager: tauri::State<'_, BrowserManager>,
    tab_id: Option<String>,
    quality: Option<u32>,
) -> Result<Value, String> {
    let (tid, label) = manager.active_label(tab_id.as_deref())?;
    let wv = app
        .get_webview(&label)
        .ok_or_else(|| format!("内置浏览器视图 {label} 不存在"))?;
    let q = quality.unwrap_or(76).clamp(30, 95);
    let resp = cdp_call_async(
        wv,
        "Page.captureScreenshot",
        json!({ "format": "jpeg", "quality": q }),
        10_000,
    )
    .await?;
    let b64 = resp
        .get("data")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "CDP 截图未返回图像数据".to_owned())?;
    Ok(json!({
        "tabId": tid,
        "mime": "image/jpeg",
        "dataUrl": format!("data:image/jpeg;base64,{b64}")
    }))
}

async fn resolve_target_coords(
    wv: Webview,
    ref_id: Option<&str>,
    x: Option<f64>,
    y: Option<f64>,
) -> Result<(f64, f64), String> {
    if let Some(r) = ref_id {
        let resp = cdp_call_async(
            wv,
            "Runtime.evaluate",
            json!({ "expression": build_resolve_ref_js(r), "returnByValue": true }),
            5000,
        )
        .await?;
        let info = eval_result_value(&resp)?;
        if !info.get("found").and_then(|v| v.as_bool()).unwrap_or(false) {
            return Err(format!("元素 {r} 已不在当前页面，请重新获取页面快照。"));
        }
        Ok((
            info.get("x").and_then(|v| v.as_f64()).unwrap_or(0.0),
            info.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0),
        ))
    } else if let (Some(px), Some(py)) = (x, y) {
        Ok((px, py))
    } else {
        Err("请提供元素编号 refId 或坐标 (x, y)。".to_owned())
    }
}

async fn dispatch_cdp_mouse_click(wv: Webview, cx: f64, cy: f64) -> Result<(), String> {
    let _ = cdp_call_async(
        wv.clone(),
        "Input.dispatchMouseEvent",
        json!({ "type": "mouseMoved", "x": cx, "y": cy }),
        3000,
    )
    .await?;
    let _ = cdp_call_async(
        wv.clone(),
        "Input.dispatchMouseEvent",
        json!({ "type": "mousePressed", "x": cx, "y": cy, "button": "left", "clickCount": 1 }),
        3000,
    )
    .await?;
    let _ = cdp_call_async(
        wv,
        "Input.dispatchMouseEvent",
        json!({ "type": "mouseReleased", "x": cx, "y": cy, "button": "left", "clickCount": 1 }),
        3000,
    )
    .await?;
    Ok(())
}

async fn dispatch_cdp_key_spec(wv: Webview, spec: &CdpKeySpec) -> Result<(), String> {
    let mut down_payload = json!({
        "type": "keyDown",
        "key": spec.key,
        "windowsVirtualKeyCode": spec.vk,
        "nativeVirtualKeyCode": spec.vk,
        "modifiers": spec.modifiers,
    });
    let mut up_payload = json!({
        "type": "keyUp",
        "key": spec.key,
        "windowsVirtualKeyCode": spec.vk,
        "nativeVirtualKeyCode": spec.vk,
        "modifiers": spec.modifiers,
    });
    if !spec.code.is_empty() {
        down_payload["code"] = json!(spec.code);
        up_payload["code"] = json!(spec.code);
    }
    let _ = cdp_call_async(wv.clone(), "Input.dispatchKeyEvent", down_payload, 3000).await?;
    let _ = cdp_call_async(wv, "Input.dispatchKeyEvent", up_payload, 3000).await?;
    Ok(())
}

#[tauri::command]
pub async fn browser_click(
    app: AppHandle,
    manager: tauri::State<'_, BrowserManager>,
    ref_id: Option<String>,
    x: Option<f64>,
    y: Option<f64>,
    tab_id: Option<String>,
) -> Result<Value, String> {
    let (_tid, label) = manager.active_label(tab_id.as_deref())?;
    let wv = app
        .get_webview(&label)
        .ok_or_else(|| format!("内置浏览器视图 {label} 不存在"))?;
    let (cx, cy) = resolve_target_coords(wv.clone(), ref_id.as_deref(), x, y).await?;
    dispatch_cdp_mouse_click(wv, cx, cy).await?;
    Ok(json!({ "ok": true, "x": cx, "y": cy, "refId": ref_id }))
}

#[tauri::command]
pub async fn browser_hover(
    app: AppHandle,
    manager: tauri::State<'_, BrowserManager>,
    ref_id: Option<String>,
    x: Option<f64>,
    y: Option<f64>,
    tab_id: Option<String>,
) -> Result<Value, String> {
    let (_tid, label) = manager.active_label(tab_id.as_deref())?;
    let wv = app
        .get_webview(&label)
        .ok_or_else(|| format!("内置浏览器视图 {label} 不存在"))?;
    let (cx, cy) = resolve_target_coords(wv.clone(), ref_id.as_deref(), x, y).await?;
    let _ = cdp_call_async(
        wv,
        "Input.dispatchMouseEvent",
        json!({ "type": "mouseMoved", "x": cx, "y": cy }),
        3000,
    )
    .await?;
    Ok(json!({ "ok": true, "x": cx, "y": cy, "refId": ref_id }))
}

#[tauri::command]
pub async fn browser_type(
    app: AppHandle,
    manager: tauri::State<'_, BrowserManager>,
    ref_id: String,
    text: String,
    clear: Option<bool>,
    press_enter: Option<bool>,
    tab_id: Option<String>,
) -> Result<Value, String> {
    let (_tid, label) = manager.active_label(tab_id.as_deref())?;
    let wv = app
        .get_webview(&label)
        .ok_or_else(|| format!("内置浏览器视图 {label} 不存在"))?;
    let should_clear = clear.unwrap_or(true);

    // 1. 先检查元素位置；若需要清空或尚未获得焦点，先轻点一次激活编辑器框架焦点，再精准清空或把光标移至文末
    let pre = cdp_call_async(
        wv.clone(),
        "Runtime.evaluate",
        json!({
            "expression": build_resolve_ref_js(&ref_id),
            "returnByValue": true
        }),
        5000,
    )
    .await?;
    let pre_info = eval_result_value(&pre)?;
    if !pre_info
        .get("found")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
    {
        return Err(format!("输入框 {ref_id} 已不在当前页面，请重新快照。"));
    }
    if should_clear {
        let cx = pre_info.get("x").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let cy = pre_info.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let _ = cdp_call_async(
            wv.clone(),
            "Input.dispatchMouseEvent",
            json!({ "type": "mousePressed", "x": cx, "y": cy, "button": "left", "clickCount": 1 }),
            3000,
        )
        .await;
        let _ = cdp_call_async(
            wv.clone(),
            "Input.dispatchMouseEvent",
            json!({ "type": "mouseReleased", "x": cx, "y": cy, "button": "left", "clickCount": 1 }),
            3000,
        )
        .await;
    }

    // 2. 清空（clear=true）或把选区折叠到文末（clear=false，防止在 TipTap/ProseMirror 中间插入）
    let resp = cdp_call_async(
        wv.clone(),
        "Runtime.evaluate",
        json!({
            "expression": build_focus_and_clear_js(&ref_id, should_clear),
            "returnByValue": true
        }),
        5000,
    )
    .await?;
    let info = eval_result_value(&resp)?;
    if !info.get("found").and_then(|v| v.as_bool()).unwrap_or(false) {
        return Err(format!("输入框 {ref_id} 已不在当前页面，请重新快照。"));
    }

    if !text.is_empty() {
        let _ = cdp_call_async(
            wv.clone(),
            "Input.insertText",
            json!({ "text": text }),
            5000,
        )
        .await?;
    }
    if press_enter.unwrap_or(false) {
        let enter_spec = parse_cdp_key_combo(&["Enter".to_owned()])?;
        dispatch_cdp_key_spec(wv, &enter_spec).await?;
    }
    Ok(json!({ "ok": true, "refId": ref_id, "chars": text.chars().count() }))
}

async fn yield_sleep_ms(ms: u64) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        std::thread::sleep(Duration::from_millis(ms));
    })
    .await;
}

#[tauri::command]
pub async fn browser_type_at(
    app: AppHandle,
    manager: tauri::State<'_, BrowserManager>,
    x: f64,
    y: f64,
    text: String,
    clear: Option<bool>,
    press_enter: Option<bool>,
    tab_id: Option<String>,
) -> Result<Value, String> {
    let (_tid, label) = manager.active_label(tab_id.as_deref())?;
    let wv = app
        .get_webview(&label)
        .ok_or_else(|| format!("内置浏览器视图 {label} 不存在"))?;
    dispatch_cdp_mouse_click(wv.clone(), x, y).await?;
    yield_sleep_ms(60).await;
    if clear.unwrap_or(true) {
        let select_all = parse_cdp_key_combo(&["ctrl".to_owned(), "a".to_owned()])?;
        dispatch_cdp_key_spec(wv.clone(), &select_all).await?;
        let backspace = parse_cdp_key_combo(&["Backspace".to_owned()])?;
        dispatch_cdp_key_spec(wv.clone(), &backspace).await?;
    }
    if !text.is_empty() {
        let _ = cdp_call_async(
            wv.clone(),
            "Input.insertText",
            json!({ "text": text }),
            5000,
        )
        .await?;
    }
    if press_enter.unwrap_or(false) {
        let enter_spec = parse_cdp_key_combo(&["Enter".to_owned()])?;
        dispatch_cdp_key_spec(wv, &enter_spec).await?;
    }
    Ok(json!({ "ok": true, "x": x, "y": y, "chars": text.chars().count() }))
}

#[tauri::command]
pub async fn browser_scroll(
    app: AppHandle,
    manager: tauri::State<'_, BrowserManager>,
    delta_y: f64,
    tab_id: Option<String>,
) -> Result<Value, String> {
    let (_tid, label) = manager.active_label(tab_id.as_deref())?;
    let wv = app
        .get_webview(&label)
        .ok_or_else(|| format!("内置浏览器视图 {label} 不存在"))?;
    let dy = delta_y.clamp(-4000.0, 4000.0);
    let _ = cdp_call_async(
        wv,
        "Runtime.evaluate",
        json!({ "expression": format!("window.scrollBy({{ top: {dy}, behavior: 'smooth' }}); window.scrollY"), "returnByValue": true }),
        4000,
    )
    .await?;
    Ok(json!({ "ok": true, "deltaY": dy }))
}

#[tauri::command]
pub async fn browser_scroll_at(
    app: AppHandle,
    manager: tauri::State<'_, BrowserManager>,
    x: Option<f64>,
    y: Option<f64>,
    delta_x: Option<f64>,
    delta_y: Option<f64>,
    tab_id: Option<String>,
) -> Result<Value, String> {
    let (_tid, label) = manager.active_label(tab_id.as_deref())?;
    let wv = app
        .get_webview(&label)
        .ok_or_else(|| format!("内置浏览器视图 {label} 不存在"))?;
    let dx = delta_x.unwrap_or(0.0).clamp(-4000.0, 4000.0);
    let dy = delta_y.unwrap_or(480.0).clamp(-4000.0, 4000.0);
    if let (Some(px), Some(py)) = (x, y) {
        let _ = cdp_call_async(
            wv,
            "Input.dispatchMouseEvent",
            json!({
                "type": "mouseWheel",
                "x": px,
                "y": py,
                "deltaX": dx,
                "deltaY": dy
            }),
            4000,
        )
        .await?;
        Ok(json!({ "ok": true, "x": px, "y": py, "deltaX": dx, "deltaY": dy }))
    } else {
        let _ = cdp_call_async(
            wv,
            "Runtime.evaluate",
            json!({ "expression": format!("window.scrollBy({{ left: {dx}, top: {dy}, behavior: 'smooth' }}); window.scrollY"), "returnByValue": true }),
            4000,
        )
        .await?;
        Ok(json!({ "ok": true, "deltaX": dx, "deltaY": dy }))
    }
}

#[tauri::command]
pub async fn browser_press_key(
    app: AppHandle,
    manager: tauri::State<'_, BrowserManager>,
    keys: Vec<String>,
    tab_id: Option<String>,
) -> Result<Value, String> {
    let (_tid, label) = manager.active_label(tab_id.as_deref())?;
    let wv = app
        .get_webview(&label)
        .ok_or_else(|| format!("内置浏览器视图 {label} 不存在"))?;
    let spec = parse_cdp_key_combo(&keys)?;
    dispatch_cdp_key_spec(wv, &spec).await?;
    Ok(json!({ "ok": true, "key": spec.key, "modifiers": spec.modifiers }))
}

#[tauri::command]
pub async fn browser_drag(
    app: AppHandle,
    manager: tauri::State<'_, BrowserManager>,
    from_x: f64,
    from_y: f64,
    to_x: f64,
    to_y: f64,
    steps: Option<u32>,
    tab_id: Option<String>,
) -> Result<Value, String> {
    let (_tid, label) = manager.active_label(tab_id.as_deref())?;
    let wv = app
        .get_webview(&label)
        .ok_or_else(|| format!("内置浏览器视图 {label} 不存在"))?;
    let step_count = steps.unwrap_or(8).clamp(2, 24);
    let _ = cdp_call_async(
        wv.clone(),
        "Input.dispatchMouseEvent",
        json!({ "type": "mouseMoved", "x": from_x, "y": from_y }),
        3000,
    )
    .await?;
    let _ = cdp_call_async(
        wv.clone(),
        "Input.dispatchMouseEvent",
        json!({ "type": "mousePressed", "x": from_x, "y": from_y, "button": "left", "clickCount": 1 }),
        3000,
    )
    .await?;
    for i in 1..=step_count {
        let t = f64::from(i) / f64::from(step_count);
        let nx = from_x + (to_x - from_x) * t;
        let ny = from_y + (to_y - from_y) * t;
        let _ = cdp_call_async(
            wv.clone(),
            "Input.dispatchMouseEvent",
            json!({ "type": "mouseMoved", "x": nx, "y": ny, "button": "left", "buttons": 1 }),
            3000,
        )
        .await?;
        yield_sleep_ms(16).await;
    }
    let _ = cdp_call_async(
        wv,
        "Input.dispatchMouseEvent",
        json!({ "type": "mouseReleased", "x": to_x, "y": to_y, "button": "left", "clickCount": 1 }),
        3000,
    )
    .await?;
    Ok(json!({ "ok": true, "fromX": from_x, "fromY": from_y, "toX": to_x, "toY": to_y }))
}

#[tauri::command]
pub async fn browser_upload_files(
    app: AppHandle,
    manager: tauri::State<'_, BrowserManager>,
    files: Vec<String>,
    ref_id: Option<String>,
    selector: Option<String>,
    tab_id: Option<String>,
) -> Result<Value, String> {
    let clean_files = validate_upload_file_paths(&files)?;
    let (_tid, label) = manager.active_label(tab_id.as_deref())?;
    let wv = app
        .get_webview(&label)
        .ok_or_else(|| format!("内置浏览器视图 {label} 不存在"))?;

    let (css, accepts_multiple) = if let Some(ref s) =
        selector.as_deref().map(str::trim).filter(|s| !s.is_empty())
    {
        ((*s).to_owned(), true)
    } else {
        // 即使 LLM 误传了「上传图片」按钮的 refId，也要校验其是否为真实 <input type="file">；
        // 若不是，则跨主文档 + 同源 iframe 自动匹配真实的 <input type="file"> 并检测是否支持 multiple。
        let ref_json = serde_json::to_string(ref_id.as_deref().unwrap_or("").trim())
            .unwrap_or_else(|_| "\"\"".to_owned());
        let want_image = clean_files.iter().any(|p| {
            let low = p.to_ascii_lowercase();
            low.ends_with(".png")
                || low.ends_with(".jpg")
                || low.ends_with(".jpeg")
                || low.ends_with(".webp")
                || low.ends_with(".gif")
        });
        let want_video = clean_files.iter().any(|p| {
            let low = p.to_ascii_lowercase();
            low.ends_with(".mp4")
                || low.ends_with(".mov")
                || low.ends_with(".mkv")
                || low.ends_with(".webm")
        });
        let pick_js = format!(
            r#"(() => {{
  const docs = [document];
  const queue = [document];
  while (queue.length > 0 && docs.length < 12) {{
    const cur = queue.shift();
    for (const ifr of cur.querySelectorAll('iframe')) {{
      try {{
        if (ifr.contentDocument && !docs.includes(ifr.contentDocument)) {{
          docs.push(ifr.contentDocument);
          queue.push(ifr.contentDocument);
        }}
      }} catch (_e) {{}}
    }}
  }}
  for (const d of docs) {{
    d.querySelectorAll('[data-yc-upload-target]').forEach((n) => n.removeAttribute('data-yc-upload-target'));
  }}
  const refId = {ref_json};
  if (refId) {{
    for (const d of docs) {{
      const byRef = d.querySelector('[data-yc-ref="' + refId + '"]');
      if (byRef && byRef.tagName === 'INPUT' && (byRef.type || '').toLowerCase() === 'file') {{
        byRef.setAttribute('data-yc-upload-target', '1');
        return JSON.stringify({{ picked: true, multiple: Boolean(byRef.multiple) }});
      }}
    }}
  }}
  const inputs = docs.flatMap((d) => Array.from(d.querySelectorAll('input[type="file"]')));
  if (!inputs.length) return JSON.stringify({{ picked: false, multiple: true }});
  let chosen = null;
  if ({want_image}) {{
    chosen = inputs.find((el) => /image|png|jpg|jpeg|webp/i.test(el.getAttribute('accept') || '') && el.multiple)
      || inputs.find((el) => /image|png|jpg|jpeg|webp/i.test(el.getAttribute('accept') || ''));
  }} else if ({want_video}) {{
    chosen = inputs.find((el) => /video|mp4|mov|mkv|webm/i.test(el.getAttribute('accept') || ''));
  }}
  const target = chosen || inputs[0];
  target.setAttribute('data-yc-upload-target', '1');
  return JSON.stringify({{ picked: true, multiple: Boolean(target.multiple) }});
}})()"#
        );
        let raw_pick = cdp_call_async(
            wv.clone(),
            "Runtime.evaluate",
            json!({ "expression": pick_js, "returnByValue": true }),
            4000,
        )
        .await
        .ok()
        .and_then(|v| eval_result_value(&v).ok())
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_default();
        let parsed: Value = serde_json::from_str(&raw_pick).unwrap_or_else(|_| json!({}));
        let picked = parsed
            .get("picked")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let multiple = parsed
            .get("multiple")
            .and_then(|v| v.as_bool())
            .unwrap_or(true);
        if picked {
            ("[data-yc-upload-target=\"1\"]".to_owned(), multiple)
        } else {
            ("input[type=\"file\"]".to_owned(), true)
        }
    };

    let _ = cdp_call_async(wv.clone(), "DOM.enable", json!({}), 4000).await?;
    let mut node_id: i64 = 0;
    if let Ok(flat) = cdp_call_async(
        wv.clone(),
        "DOM.getFlattenedDocument",
        json!({ "depth": -1, "pierce": true }),
        5000,
    )
    .await
    {
        if let Some(nodes) = flat.get("nodes").and_then(|v| v.as_array()) {
            for node in nodes {
                if let Some(attrs) = node.get("attributes").and_then(|v| v.as_array()) {
                    let matched = attrs.chunks_exact(2).any(|pair| {
                        pair[0].as_str() == Some("data-yc-upload-target")
                            && pair[1].as_str() == Some("1")
                    });
                    if matched {
                        node_id = node.get("nodeId").and_then(|v| v.as_i64()).unwrap_or(0);
                        if node_id > 0 {
                            break;
                        }
                    }
                }
            }
        }
    }
    if node_id <= 0 {
        let doc = cdp_call_async(
            wv.clone(),
            "DOM.getDocument",
            json!({ "depth": 1, "pierce": true }),
            5000,
        )
        .await?;
        let root_node_id = doc
            .pointer("/root/nodeId")
            .and_then(|v| v.as_i64())
            .ok_or_else(|| "获取页面 DOM 根节点失败".to_owned())?;
        let q = cdp_call_async(
            wv.clone(),
            "DOM.querySelector",
            json!({ "nodeId": root_node_id, "selector": css }),
            5000,
        )
        .await?;
        node_id = q.get("nodeId").and_then(|v| v.as_i64()).unwrap_or(0);
    }
    if node_id <= 0 {
        return Err(format!(
            "当前页面未找到文件上传控件（选择器：{css}）。若在微信公众号，请先点开「选择封面 / 本地上传 / 图片」弹窗或切换「图片/文字」模式再上传。"
        ));
    }

    let upload_files_vec: Vec<String> = if !accepts_multiple && clean_files.len() > 1 {
        vec![clean_files[0].clone()]
    } else {
        clean_files
    };
    let uploaded_count = upload_files_vec.len();

    let _ = cdp_call_async(
        wv,
        "DOM.setFileInputFiles",
        json!({ "nodeId": node_id, "files": upload_files_vec }),
        8000,
    )
    .await?;

    Ok(json!({
        "ok": true,
        "selector": css,
        "uploadedCount": uploaded_count,
        "multiple": accepts_multiple,
        "files": upload_files_vec
    }))
}

#[tauri::command]
pub async fn browser_eval(
    app: AppHandle,
    manager: tauri::State<'_, BrowserManager>,
    expression: String,
    tab_id: Option<String>,
) -> Result<Value, String> {
    let (_tid, label) = manager.active_label(tab_id.as_deref())?;
    let wv = app
        .get_webview(&label)
        .ok_or_else(|| format!("内置浏览器视图 {label} 不存在"))?;
    let resp = cdp_call_async(
        wv,
        "Runtime.evaluate",
        json!({ "expression": expression, "returnByValue": true }),
        8000,
    )
    .await?;
    eval_result_value(&resp)
}

#[tauri::command]
pub async fn browser_classify_risk(
    action: String,
    target_label: String,
    text: Option<String>,
    press_enter: Option<bool>,
) -> Result<BrowserActionRisk, String> {
    Ok(classify_action_risk_with_enter(
        &action,
        &target_label,
        text.as_deref().unwrap_or(""),
        press_enter.unwrap_or(false),
    ))
}

#[tauri::command]
pub async fn browser_read_downloaded_file(
    manager: tauri::State<'_, BrowserManager>,
    path: Option<String>,
) -> Result<BrowserDownloadedFile, String> {
    use base64::Engine as _;
    let (dl_dir, target) = {
        let g = manager.inner.lock().unwrap();
        let requested = path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
            .or_else(|| {
                g.last_download
                    .as_ref()
                    .filter(|d| d.success)
                    .map(|d| PathBuf::from(&d.path))
            })
            .ok_or_else(|| {
                "内置浏览器暂未记录到已完成的下载文件，请先点击页面中的「导出数据 / 导出表格」。"
                    .to_owned()
            })?;
        (g.downloads_dir.clone(), requested)
    };

    let canon_dir = dl_dir
        .canonicalize()
        .map_err(|e| format!("访问浏览器下载目录失败：{e}"))?;
    let canon_file = target
        .canonicalize()
        .map_err(|e| format!("下载文件不存在或尚在写入（{}）：{e}", target.display()))?;
    if !canon_file.starts_with(&canon_dir) {
        return Err("安全策略仅允许读取内置浏览器下载目录中的导出文件".to_owned());
    }
    let meta =
        std::fs::metadata(&canon_file).map_err(|e| format!("读取下载文件元数据失败：{e}"))?;
    if meta.len() > 20 * 1024 * 1024 {
        return Err("下载文件超过 20MB 上限".to_owned());
    }
    let bytes = std::fs::read(&canon_file).map_err(|e| format!("读取下载文件失败：{e}"))?;
    let file_name = canon_file
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("export.xlsx")
        .to_owned();
    let lower_name = file_name.to_ascii_lowercase();
    let looks_excel = lower_name.ends_with(".xls")
        || lower_name.ends_with(".xlsx")
        || lower_name.ends_with(".xlsm")
        || lower_name.ends_with(".ods")
        || bytes.starts_with(&[0xD0, 0xCF, 0x11, 0xE0])
        || bytes.starts_with(b"PK");
    let sheet_rows = if looks_excel {
        Some(parse_excel_bytes_to_rows(&bytes)?)
    } else {
        None
    };
    Ok(BrowserDownloadedFile {
        path: canon_file.to_string_lossy().into_owned(),
        file_name,
        bytes_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
        sheet_rows,
    })
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserDownloadEntry {
    pub path: String,
    pub file_name: String,
    pub kind: String,
    pub size_bytes: u64,
    pub modified_ms: u64,
}

pub(crate) fn classify_media_kind(name_or_url: &str) -> &'static str {
    let clean = name_or_url
        .split('?')
        .next()
        .unwrap_or(name_or_url)
        .trim()
        .to_ascii_lowercase();
    if clean.ends_with(".mp4")
        || clean.ends_with(".mov")
        || clean.ends_with(".mkv")
        || clean.ends_with(".webm")
        || clean.ends_with(".avi")
        || clean.ends_with(".m4v")
    {
        "video"
    } else if clean.ends_with(".mp3")
        || clean.ends_with(".wav")
        || clean.ends_with(".ogg")
        || clean.ends_with(".m4a")
        || clean.ends_with(".aac")
        || clean.ends_with(".flac")
    {
        "audio"
    } else if clean.ends_with(".png")
        || clean.ends_with(".jpg")
        || clean.ends_with(".jpeg")
        || clean.ends_with(".webp")
    {
        "image"
    } else {
        "other"
    }
}

fn guess_media_ext(url: &str, content_type: &str) -> &'static str {
    let clean_url = url.split('?').next().unwrap_or(url).to_ascii_lowercase();
    for ext in [
        "mp4", "webm", "mov", "mkv", "mp3", "wav", "ogg", "m4a", "aac", "png", "jpg", "webp",
    ] {
        if clean_url.ends_with(&format!(".{ext}")) {
            return ext;
        }
    }
    let ctype = content_type.to_ascii_lowercase();
    if ctype.contains("video/webm") {
        "webm"
    } else if ctype.contains("video/") {
        "mp4"
    } else if ctype.contains("wav") {
        "wav"
    } else if ctype.contains("ogg") {
        "ogg"
    } else if ctype.contains("aac") || ctype.contains("audio/mp4") {
        "m4a"
    } else if ctype.contains("audio/") {
        "mp3"
    } else if ctype.contains("png") {
        "png"
    } else if ctype.contains("webp") {
        "webp"
    } else if ctype.contains("jpeg") || ctype.contains("jpg") {
        "jpg"
    } else {
        "mp4"
    }
}

fn sanitize_dl_stem(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric()
                || matches!(c, '-' | '_' | '.')
                || ('\u{4E00}'..='\u{9FFF}').contains(&c)
            {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('_');
    if trimmed.is_empty() {
        "media".to_owned()
    } else {
        trimmed.chars().take(36).collect()
    }
}

#[tauri::command]
pub async fn browser_list_downloads(
    app: tauri::AppHandle,
    manager: tauri::State<'_, BrowserManager>,
) -> Result<Vec<BrowserDownloadEntry>, String> {
    let dl_dir = {
        let g = manager.inner.lock().unwrap();
        g.downloads_dir.clone()
    };
    let entries = tauri::async_runtime::spawn_blocking(
        move || -> Result<Vec<BrowserDownloadEntry>, String> {
            if !dl_dir.is_dir() {
                return Ok(Vec::new());
            }
            let mut out = Vec::new();
            let Ok(rd) = std::fs::read_dir(&dl_dir) else {
                return Ok(Vec::new());
            };
            for item in rd.flatten() {
                let p = item.path();
                if !p.is_file() {
                    continue;
                }
                let file_name = p
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("")
                    .to_owned();
                let kind = classify_media_kind(&file_name);
                if kind == "other" {
                    continue;
                }
                let Ok(meta) = item.metadata() else {
                    continue;
                };
                if meta.len() < 512 {
                    continue;
                }
                let modified_ms = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0);
                out.push(BrowserDownloadEntry {
                    path: p.to_string_lossy().into_owned(),
                    file_name,
                    kind: kind.to_owned(),
                    size_bytes: meta.len(),
                    modified_ms,
                });
            }
            out.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms));
            out.truncate(40);
            Ok(out)
        },
    )
    .await
    .map_err(|e| format!("读取浏览器下载列表线程失败：{e}"))??;

    #[cfg(feature = "protocol-asset")]
    {
        use tauri::Manager;
        let scope = app.asset_protocol_scope();
        for entry in &entries {
            let _ = scope.allow_file(Path::new(&entry.path));
        }
    }
    Ok(entries)
}

#[tauri::command]
pub async fn browser_fetch_media_to_downloads(
    app: tauri::AppHandle,
    manager: tauri::State<'_, BrowserManager>,
    url: String,
    title: Option<String>,
    referer: Option<String>,
) -> Result<BrowserDownloadEntry, String> {
    let clean_url = url.trim().to_owned();
    yz_kernel::validate_credential_url(&clean_url, false)?;

    let dl_dir = {
        let g = manager.inner.lock().unwrap();
        g.downloads_dir.clone()
    };

    let entry =
        tauri::async_runtime::spawn_blocking(move || -> Result<BrowserDownloadEntry, String> {
            use sha2::{Digest, Sha256};
            use std::io::Read as _;

            std::fs::create_dir_all(&dl_dir).map_err(|e| format!("创建浏览器下载目录失败：{e}"))?;
            let mut hasher = Sha256::new();
            hasher.update(clean_url.as_bytes());
            let hash = format!("{:x}", hasher.finalize());
            let short_hash = &hash[..10];
            let stem = sanitize_dl_stem(title.as_deref().unwrap_or("web-media"));

            // 复用已缓存的同名同 URL 媒体，避免重复拉取
            if let Ok(rd) = std::fs::read_dir(&dl_dir) {
                let prefix = format!("grab-{short_hash}-");
                for item in rd.flatten() {
                    let p = item.path();
                    if p.is_file() {
                        if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                            if name.starts_with(&prefix) {
                                if let Ok(meta) = item.metadata() {
                                    if meta.len() >= 1024 {
                                        let modified_ms = meta
                                            .modified()
                                            .ok()
                                            .and_then(|t| {
                                                t.duration_since(std::time::UNIX_EPOCH).ok()
                                            })
                                            .map(|d| d.as_millis() as u64)
                                            .unwrap_or(0);
                                        return Ok(BrowserDownloadEntry {
                                            path: p.to_string_lossy().into_owned(),
                                            file_name: name.to_owned(),
                                            kind: classify_media_kind(name).to_owned(),
                                            size_bytes: meta.len(),
                                            modified_ms,
                                        });
                                    }
                                }
                            }
                        }
                    }
                }
            }

            let mut req = ureq::get(&clean_url)
                .set(
                    "User-Agent",
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) YunCaiStudio/0.1",
                )
                .timeout(std::time::Duration::from_secs(45));
            if let Some(ref_url) = referer
                .as_deref()
                .map(str::trim)
                .filter(|s| s.starts_with("http"))
            {
                req = req.set("Referer", ref_url);
            }
            let resp = req.call().map_err(|e| format!("拉取网页媒体失败：{e}"))?;
            let ctype = resp.header("Content-Type").unwrap_or("").to_owned();
            let ext = guess_media_ext(&clean_url, &ctype);

            const MAX_MEDIA_BYTES: usize = 48 * 1024 * 1024;
            let mut buf = Vec::new();
            let mut reader = resp.into_reader().take((MAX_MEDIA_BYTES + 1) as u64);
            reader
                .read_to_end(&mut buf)
                .map_err(|e| format!("读取媒体字节流失败：{e}"))?;
            if buf.len() > MAX_MEDIA_BYTES {
                return Err(
                    "该媒体文件超过 48MB 上限，建议在网页中直接点击下载后从「已下载」区导入"
                        .to_owned(),
                );
            }
            if buf.len() < 1024 {
                return Err(
                    "抓到的媒体内容过小或为受保护页面，请在页面点原下载按钮后再导入".to_owned(),
                );
            }

            let file_name = format!("grab-{short_hash}-{stem}.{ext}");
            let out_path = dl_dir.join(&file_name);
            std::fs::write(&out_path, &buf).map_err(|e| format!("保存抓获媒体失败：{e}"))?;
            let modified_ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);

            Ok(BrowserDownloadEntry {
                path: out_path.to_string_lossy().into_owned(),
                file_name: file_name.clone(),
                kind: classify_media_kind(&file_name).to_owned(),
                size_bytes: buf.len() as u64,
                modified_ms,
            })
        })
        .await
        .map_err(|e| format!("网页媒体抓取线程失败：{e}"))??;

    #[cfg(feature = "protocol-asset")]
    {
        use tauri::Manager;
        let _ = app
            .asset_protocol_scope()
            .allow_file(Path::new(&entry.path));
    }
    Ok(entry)
}

#[tauri::command]
pub async fn browser_parse_excel_base64(bytes_base64: String) -> Result<Vec<Vec<String>>, String> {
    use base64::Engine as _;
    let clean: String = bytes_base64
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect();
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(clean)
        .map_err(|e| format!("Excel 文件编码解析失败：{e}"))?;
    parse_excel_bytes_to_rows(&bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_urls_and_blocks_dangerous_schemes() {
        assert_eq!(
            normalize_browser_url("creator.xiaohongshu.com")
                .unwrap()
                .as_str(),
            "https://creator.xiaohongshu.com/"
        );
        assert!(normalize_browser_url("https://mp.weixin.qq.com/").is_ok());
        assert!(
            normalize_browser_url("云章工作室 教程")
                .unwrap()
                .as_str()
                .starts_with("https://www.bing.com/search?q=")
        );
        assert!(normalize_browser_url("javascript:alert(1)").is_err());
        assert!(normalize_browser_url("file:///C:/Windows/win.ini").is_err());
    }

    #[test]
    fn classifies_high_risk_publish_and_payment_actions() {
        let r1 = classify_action_risk("click", "发布笔记", "");
        assert!(r1.requires_approval);
        assert_eq!(r1.risk_level, "high");

        let r2 = classify_action_risk("click", "确认支付", "");
        assert!(r2.requires_approval);

        let r3 = classify_action_risk("click", "上传图文", "");
        assert!(!r3.requires_approval);
        assert_eq!(r3.risk_level, "low");

        // 验证小红书自定义发布按钮标签同样受高危门禁保护
        let r4 = classify_action_risk("click", "发布 (xhs-publish-btn)", "");
        assert!(r4.requires_approval);
        assert_eq!(r4.risk_level, "high");
    }

    #[test]
    fn rejects_sensitive_or_missing_upload_files() {
        assert!(validate_upload_file_paths(&[]).is_err());
        assert!(
            validate_upload_file_paths(&["Z:/definitely-missing-file-12345.png".into()]).is_err()
        );
    }

    #[test]
    fn rejects_corrupt_excel_bytes_cleanly() {
        assert!(parse_excel_bytes_to_rows(b"not an excel file").is_err());
    }

    #[test]
    fn parses_cdp_key_combos_and_modifiers() {
        let esc = parse_cdp_key_combo(&["Escape".into()]).unwrap();
        assert_eq!(esc.key, "Escape");
        assert_eq!(esc.vk, 27);
        assert_eq!(esc.modifiers, 0);

        let select_all = parse_cdp_key_combo(&["ctrl".into(), "a".into()]).unwrap();
        assert_eq!(select_all.key, "a");
        assert_eq!(select_all.code, "KeyA");
        assert_eq!(select_all.vk, 65);
        assert_eq!(select_all.modifiers, 2);

        let combo_plus = parse_cdp_key_combo(&["Ctrl+Shift+Enter".into()]).unwrap();
        assert_eq!(combo_plus.key, "Enter");
        assert_eq!(combo_plus.modifiers, 10);

        assert!(parse_cdp_key_combo(&[]).is_err());
    }

    #[test]
    fn extracts_ax_interactive_nodes_and_quad_bounds() {
        let ax_resp = json!({
            "nodes": [
                {
                    "ignored": false,
                    "role": { "type": "role", "value": "button" },
                    "name": { "type": "computedString", "value": "发布笔记" },
                    "backendDOMNodeId": 42,
                    "properties": [{ "name": "disabled", "value": { "value": false } }]
                },
                {
                    "ignored": true,
                    "role": { "type": "role", "value": "button" },
                    "name": { "type": "computedString", "value": "隐藏按钮" },
                    "backendDOMNodeId": 43
                },
                {
                    "ignored": false,
                    "role": { "type": "role", "value": "StaticText" },
                    "name": { "type": "computedString", "value": "普通段落" }
                }
            ]
        });
        let extracted = extract_ax_interactive_nodes(&ax_resp);
        assert_eq!(extracted.len(), 1);
        assert_eq!(extracted[0].role, "button");
        assert_eq!(extracted[0].name, "发布笔记");
        assert_eq!(extracted[0].backend_dom_node_id, Some(42));

        let bounds =
            quad_bounds(&[100.0, 200.0, 220.0, 200.0, 220.0, 240.0, 100.0, 240.0]).unwrap();
        assert_eq!(bounds, (160.0, 220.0, 120.0, 40.0));
        assert!(quad_bounds(&[0.0, 0.0, 1.0, 0.0, 1.0, 1.0, 0.0, 1.0]).is_none());

        let r_type_enter =
            classify_action_risk_with_enter("type_at", "确认提交按钮", "普通文本", true);
        assert!(r_type_enter.requires_approval);
        let r_type_body =
            classify_action_risk_with_enter("type_at", "标题框", "如何发布爆款笔记", true);
        assert!(!r_type_body.requires_approval);
    }

    #[test]
    fn classifies_media_kinds_and_extensions() {
        assert_eq!(
            classify_media_kind("https://cdn.example.com/clip.mp4?token=1"),
            "video"
        );
        assert_eq!(classify_media_kind("song-01.MP3"), "audio");
        assert_eq!(classify_media_kind("poster.webp"), "image");
        assert_eq!(classify_media_kind("report.xlsx"), "other");
        assert_eq!(
            guess_media_ext("https://example.com/a?x=1", "audio/mpeg"),
            "mp3"
        );
        assert_eq!(
            guess_media_ext("https://example.com/v.webm", "application/octet-stream"),
            "webm"
        );
        assert_eq!(sanitize_dl_stem("CLANNAD / 01?"), "CLANNAD___01");
    }
}
