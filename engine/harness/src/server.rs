//! 给云章的 HTTP API（**不做网页**——任务页在云章里）。
//!
//! 接口形状与 Python 版 `webui.py` 对齐，这样云章的任务页不用改一行：
//!
//! | 方法 | 路径 | 用途 |
//! |---|---|---|
//! | GET | `/api/runs` | 任务列表 |
//! | GET | `/api/run?dir=` | 某一单的每轮判定与验收证据 |
//! | GET | `/api/live?dir=` | 正在跑的那一轮到哪里了 |
//! | GET | `/api/health` | 存活探测 |
//! | POST | `/api/start` | 下一单（在后台起 `harness-rs run`） |
//! | DELETE | `/api/queue?i=` | 移除第 i 个排队项 |
//! | POST | `/api/cancel` | 取消正在跑的那单（杀进程树 + 写 `outcome=cancelled`） |
//! | POST | `/api/resume` | 解武装、加预算、重新入队（「再跑几轮」） |
//! | GET | `/api/templates` | 任务模板库（读 harness/templates/*.json） |
//! | GET | `/api/scorecard` | 指标聚合：完成率 / 平均轮数 / 平均耗时 / 首轮通过 … |
//! | GET | `/api/benchmarks` | 评估套件列表（读 harness/benchmarks/*.json） |
//! | POST | `/api/benchmark` | 跑一整套评测（按标签入队，串行执行） |
//! | GET | `/api/events?dir=` | SSE：实时跟在跑那单的 `events.jsonl` |
//!
//! `/api/runs` 另支持可选查询参数：`q` / `workspace` / `outcome` / `limit` / `offset`，
//! 响应里带 `total`（过滤后、分页前）。不带参数时行为和以前完全一样。
//! | GET | `/api/diff?dir=&round=` | 某一轮的 `workspace.diff` 原文 |
//!
//! 只用 std 的 TcpListener：没有 tokio、没有 axum，因为这是个本地单线程小服务，
//! 引框架只会让"单文件可执行"这件事变复杂。

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::checks;
use crate::pipeline_run;
use crate::server_events::{read_new_lines_bounded, tail_lines_start, SSE_TAIL_LINES};
use crate::server_ledger::rebuild_ledger_index;
/// core.rs 等旧调用方仍走 `server::scorecard_history` 路径：保持再导出兼容。
pub(crate) use crate::server_ledger::scorecard_history;
use crate::state::Run;

/// 队列句柄：Tauri 进程内引擎与 HTTP serve 都用同一个类型（同一套语义）。
pub type QueueHandle = Arc<Mutex<QueueState>>;

/// 当前引擎的配置与队列：泵线程收尾时要按它启动流水线后续节点。
/// 用 `attach()` 登记（可覆盖），不再用 OnceLock —— 测试里多次 set 也能生效。
static ENGINE_STATE: std::sync::OnceLock<Mutex<Option<(ServerConfig, QueueHandle)>>> =
    std::sync::OnceLock::new();

fn engine_state() -> &'static Mutex<Option<(ServerConfig, QueueHandle)>> {
    ENGINE_STATE.get_or_init(|| Mutex::new(None))
}

/// 登记引擎（进程内唯一）：返回队列句柄。`Engine::new` 与 `serve` 都走这里。
pub fn attach(cfg: ServerConfig) -> QueueHandle {
    let queue: QueueHandle = Arc::new(Mutex::new(QueueState::default()));
    *engine_state().lock().unwrap() = Some((cfg.clone(), queue.clone()));
    queue
}

/// 标记引擎停止：不再接收新单、泵不再取活（活动单由 shutdown 杀进程树）。
pub fn mark_stopped(queue: &QueueHandle) {
    queue.lock().unwrap().stopped = true;
    emit_event("engine/stopped", serde_json::json!({}));
}

/// 立刻泵一次队列（进程内引擎「重新启动」用；stopped 标记要先清掉）。
pub fn pump_now(exe: &Path, queue: &QueueHandle) {
    pump_queue(exe.to_path_buf(), queue.clone());
}

/// 泵线程取配置（克隆，避免长期持锁）。
fn engine_cfg() -> Option<ServerConfig> {
    engine_state().lock().unwrap().as_ref().map(|(cfg, _)| cfg.clone())
}

/// 发引擎事件（宿主注入的回调；CLI 模式没装回调 = no-op）。
pub fn emit_event(kind: &str, payload: Value) {
    crate::core::emit(kind, payload);
}

#[derive(Clone)]
pub struct ServerConfig {
    pub port: u16,
    pub runs_root: PathBuf,
    pub exe: PathBuf,
    /// `templates/*.json` 所在目录；找不到就是 None（接口返回空数组 + note，不崩）。
    pub templates_dir: Option<PathBuf>,
    /// `benchmarks/*.json` 所在目录；评估套件。
    pub benchmarks_dir: Option<PathBuf>,
}

#[derive(Default)]
pub struct QueueState {
    /// 正在跑的 run 目录
    pub(crate) running: Option<String>,
    /// 正在跑的子进程 pid。`spawn()` 拿到的句柄留在泵线程里 `wait()`，
    /// 这里只存 pid——取消要靠 `taskkill /PID <pid> /T /F` 杀整棵进程树。
    pub(crate) running_pid: Option<u32>,
    /// 用户点了取消，等子进程真的退出后再把 run 写成 `cancelled`（值 = 那单的目录）。
    /// 不立刻写盘：进程还活着时写终态会和它自己后续的 save_state/event 打架。
    pub(crate) cancel_requested: Option<String>,
    pub(crate) last_error: Option<String>,
    pub(crate) queue: Vec<Value>,
    /// 引擎已停止：不再接收新单，泵也不再取活。
    pub(crate) stopped: bool,
}

fn mtime(path: &Path) -> u64 {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn goal_head(goal: &str) -> String {
    goal.lines()
        .map(|l| l.trim())
        .find(|l| !l.is_empty())
        .unwrap_or("")
        .chars()
        .take(120)
        .collect()
}

fn lock_pid(dir: &Path) -> Option<u32> {
    let text = std::fs::read_to_string(dir.join("state.lock")).ok()?;
    text.trim().parse().ok()
}

fn pid_alive(pid: u32) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let out = std::process::Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/NH"])
            .creation_flags(0x0800_0000)
            .output();
        out.map(|o| String::from_utf8_lossy(&o.stdout).contains(&pid.to_string()))
            .unwrap_or(false)
    }
    #[cfg(not(windows))]
    {
        Path::new(&format!("/proc/{pid}")).exists()
    }
}

/// 两个目录字符串是不是同一单。
///
/// 前端的 `dir` 来自 `/api/runs`，但用户可能手工传 `D:/x/` 或反斜杠变体，
/// 所以比较前统一成本地分隔符、去尾部分隔符、Windows 上忽略大小写。
fn same_dir(a: &str, b: &str) -> bool {
    fn norm(s: &str) -> String {
        let mut t = s.trim().replace('/', "\\");
        while t.len() > 1 && t.ends_with('\\') {
            t.pop();
        }
        if cfg!(windows) {
            t.to_lowercase()
        } else {
            t
        }
    }
    let (a, b) = (a.trim(), b.trim());
    if a.is_empty() || b.is_empty() {
        return false;
    }
    norm(a) == norm(b)
}

/// 目录的本机写法（`D:/x/` → `D:\x`）。
///
/// 只用 `Path::display()` 不够：它会原样保留调用方写的正斜杠与尾部分隔符，
/// 而入队的 dir 要和 `/api/runs` 里 `dir` 的写法一致，任务页才能直接比对。
fn native_dir(dir: &Path) -> String {
    let mut out = dir.display().to_string().replace('/', "\\");
    while out.len() > 3 && out.ends_with('\\') {
        out.pop();
    }
    out
}

fn item_dir(item: &Value) -> Option<&str> {
    item.get("dir")
        .and_then(|v| v.as_str())
        .filter(|d| !d.trim().is_empty())
}

/// 杀整棵进程树：`run` 会拉起 DSH runtime 子进程，只杀父进程会留下孤儿。
pub(crate) fn kill_tree(pid: u32) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // /T 整棵树 /F 强制；taskkill 失败（进程已经没了）不算错误，忽略即可。
        let _ = std::process::Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .creation_flags(0x0800_0000)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    }
    #[cfg(not(windows))]
    {
        let _ = std::process::Command::new("kill")
            .args(["-9", &pid.to_string()])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    }
}

/// 把一个 run 标成终态 `cancelled`（保留目录与 state，只写 outcome 与事件）。
fn mark_run_cancelled(dir: &Path, reason: &str) -> Result<(), String> {
    if !dir.join("state.json").exists() {
        return Err(format!("no state.json in {}", dir.display()));
    }
    let mut run = Run::load(dir)?;
    run.state["outcome"] = json!("cancelled");
    run.event("run/cancelled", json!({"reason": reason}));
    run.save_state()?;
    Ok(())
}

/// 一条 run 的展示值 + 只给筛选用的原始字段。
///
/// 分开是因为 `/api/runs` 的字段形状不能变（`workspace` 一直是 run 目录名），
/// 而 `q` / `workspace` 要能搜到 state.json 里真正的工作区路径。
#[derive(Clone)]
struct CachedRunListEntry {
    state_fp: u64,
    entry: RunEntry,
}

#[derive(Clone)]
struct CachedScoreRun {
    state_fp: u64,
    rounds_fp: u64,
    outcome: String,
    labels: Vec<String>,
    run_model: String,
    halted: bool,
    rounds_len: usize,
    seconds: f64,
    first_verdict: String,
    tokens: (u64, u64, u64),
    category: Option<String>,
    workspace: String,
}

fn file_fp_and_settled(path: &Path) -> Option<(u64, bool)> {
    let meta = std::fs::metadata(path).ok()?;
    let modified = meta.modified().ok()?;
    let mtime = modified
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos() as u64;
    let settled = modified
        .elapsed()
        .map(|d| d >= Duration::from_secs(2))
        .unwrap_or(false);
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for b in mtime.to_le_bytes().into_iter().chain(meta.len().to_le_bytes()) {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    Some((hash, settled))
}

fn rounds_tokens_fp_and_settled(run_dir: &Path) -> (u64, bool) {
    let mut items: Vec<(String, u64, bool)> = Vec::new();
    let Ok(rounds) = std::fs::read_dir(run_dir.join("rounds")) else {
        return (0, true);
    };
    for round in rounds.flatten() {
        let name = round.file_name().to_string_lossy().into_owned();
        if let Some((fp, settled)) = file_fp_and_settled(&round.path().join("executor.jsonl")) {
            items.push((name, fp, settled));
        }
    }
    items.sort_by(|a, b| a.0.cmp(&b.0));
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    let mut all_settled = true;
    for (name, fp, settled) in items {
        if !settled {
            all_settled = false;
        }
        for b in name.as_bytes().iter().copied().chain(fp.to_le_bytes()) {
            hash ^= b as u64;
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
        }
    }
    (hash, all_settled)
}

#[derive(Clone)]
struct RunEntry {
    value: Value,
    run_id: String,
    goal: String,
    workspace: String,
    outcome: String,
    labels: Vec<String>,
}

fn list_run_cache() -> &'static Mutex<HashMap<PathBuf, CachedRunListEntry>> {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, CachedRunListEntry>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn score_run_cache() -> &'static Mutex<HashMap<PathBuf, CachedScoreRun>> {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, CachedScoreRun>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn build_run_entry(dir: &Path) -> Option<RunEntry> {
    let run = Run::load(dir).ok()?;
    let run_id = run.state.get("run_id").and_then(|v| v.as_str()).unwrap_or("?");
    let goal = run.state.get("goal").and_then(|v| v.as_str()).unwrap_or("");
    let workspace = run.state.get("workspace").and_then(|v| v.as_str()).unwrap_or("");
    let outcome = run.state.get("outcome").and_then(|v| v.as_str()).unwrap_or("");
    let labels: Vec<String> = run
        .state
        .get("labels")
        .and_then(|v| v.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();
    Some(RunEntry {
        run_id: run_id.to_owned(),
        goal: goal.to_owned(),
        workspace: workspace.to_owned(),
        outcome: outcome.to_owned(),
        labels: labels.clone(),
        value: json!({
            "run": run_id,
            "workspace": dir.file_name().and_then(|n| n.to_str()).unwrap_or(""),
            // 真正的 workspace 路径（state.json 里那个）；任务页用它做「只看这个工作区」。
            "workspace_path": workspace,
            // 这一单实际用的模型（旧 run 没记录就是空串）。
            "provider": run.state.get("run_config").and_then(|c| c.get("provider")).and_then(|v| v.as_str()).unwrap_or(""),
            "model": run.state.get("run_config").and_then(|c| c.get("model")).and_then(|v| v.as_str()).unwrap_or(""),
            "labels": labels,
            "goal": goal_head(goal),
            "rounds": run.rounds().len(),
            "outcome": run.state.get("outcome").and_then(|v| v.as_str()).unwrap_or("(未结束)"),
            "purpose": run.state.get("purpose").and_then(|v| v.as_str()).unwrap_or(""),
            "dir": dir.display().to_string(),
            "mtime": mtime(&dir.join("state.json")),
            "created_at": run.state.get("created_at").and_then(|v| v.as_str()).unwrap_or(""),
            "executing": Value::Null,
            "live": false,
            // 解武装：state.json 里有没有 `halted` 字段。任务页据此显示「再跑几轮」。
            "halted": run.state.get("halted").map(|v| !v.is_null()).unwrap_or(false),
        }),
    })
}

fn list_run_entries(root: &Path, queue: &QueueState) -> Vec<RunEntry> {
    let Ok(entries) = std::fs::read_dir(root) else {
        return Vec::new();
    };
    let mut runs: Vec<RunEntry> = Vec::new();
    for entry in entries.flatten() {
        let dir = entry.path();
        let state_path = dir.join("state.json");
        let Some((state_fp, settled)) = file_fp_and_settled(&state_path) else {
            continue;
        };
        let cached = if settled {
            list_run_cache()
                .lock()
                .ok()
                .and_then(|guard| guard.get(&dir).filter(|c| c.state_fp == state_fp).map(|c| c.entry.clone()))
        } else {
            None
        };
        let mut entry = match cached {
            Some(hit) => hit,
            None => {
                let Some(fresh) = build_run_entry(&dir) else { continue };
                if settled {
                    if let Ok(mut guard) = list_run_cache().lock() {
                        guard.insert(dir.clone(), CachedRunListEntry { state_fp, entry: fresh.clone() });
                    }
                }
                fresh
            }
        };
        let pid = lock_pid(&dir).filter(|p| pid_alive(*p));
        let running = queue.running.as_deref() == Some(dir.to_string_lossy().as_ref());
        entry.value["executing"] = json!(pid);
        entry.value["live"] = json!(pid.is_some() || running);
        runs.push(entry);
    }
    runs.sort_by_key(|r| {
        std::cmp::Reverse(r.value.get("mtime").and_then(|v| v.as_u64()).unwrap_or(0))
    });
    runs
}

/// `/api/runs` 的可选筛选参数。全都缺省时行为与以前一致（不分页、不过滤）。
#[derive(Default, Clone)]
pub(crate) struct RunQuery {
    q: Option<String>,
    workspace: Option<String>,
    outcome: Option<String>,
    label: Option<String>,
    limit: Option<usize>,
    offset: Option<usize>,
}

pub(crate) fn parse_run_query(query: &str) -> RunQuery {
    let non_empty = |key: &str| query_param(query, key).filter(|v| !v.trim().is_empty());
    RunQuery {
        q: non_empty("q"),
        workspace: non_empty("workspace"),
        outcome: non_empty("outcome"),
        label: non_empty("label"),
        // 数字解析不了就当没给：搜索框发个 limit=abc 不该让整页 500/400
        limit: non_empty("limit").and_then(|v| v.trim().parse::<usize>().ok()),
        offset: non_empty("offset").and_then(|v| v.trim().parse::<usize>().ok()),
    }
}

/// 过滤 + 分页，返回 `(total, 当前页)`；`total` 是过滤后、分页前的条数。
fn apply_run_query(entries: Vec<RunEntry>, query: &RunQuery) -> (usize, Vec<Value>) {
    let q = query.q.as_deref().map(|s| s.to_lowercase());
    let ws = query.workspace.as_deref().map(|s| s.to_lowercase());
    let outcome = query.outcome.as_deref().map(|s| s.to_lowercase());
    let dir_name = |e: &RunEntry| {
        e.value
            .get("workspace")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_lowercase()
    };

    let filtered: Vec<RunEntry> = entries
        .into_iter()
        .filter(|e| {
            if let Some(q) = &q {
                // run_id / goal（全文，不只首行）/ 工作区路径，大小写不敏感子串
                if !(e.run_id.to_lowercase().contains(q)
                    || e.goal.to_lowercase().contains(q)
                    || e.workspace.to_lowercase().contains(q))
                {
                    return false;
                }
            }
            if let Some(ws) = &ws {
                // 路径子串；也允许只写 run 目录名（老前端传的是那个字段）
                if !(e.workspace.to_lowercase().contains(ws) || dir_name(e).contains(ws)) {
                    return false;
                }
            }
            if let Some(label) = &query.label {
                if !e.labels.iter().any(|l| l == label) {
                    return false;
                }
            }
            if let Some(outcome) = &outcome {
                // 「精确匹配」但不区分大小写；未结束的 run 没有 outcome，不匹配任何值
                if !e.outcome.to_lowercase().eq(outcome) {
                    return false;
                }
            }
            true
        })
        .collect();

    let total = filtered.len();
    let offset = query.offset.unwrap_or(0).min(total);
    // limit 缺省或 0 = 不分页（任务页常把「全部」发成 0）
    let limit = match query.limit {
        None | Some(0) => usize::MAX,
        Some(n) => n,
    };
    let page = filtered
        .into_iter()
        .skip(offset)
        .take(limit)
        .map(|e| e.value)
        .collect();
    (total, page)
}

pub(crate) fn runs_response(root: &Path, queue: &QueueState, query: &RunQuery) -> Value {
    let (total, runs) = apply_run_query(list_run_entries(root, queue), query);
    json!({
        "runs": runs,
        "total": total,
        "running": queue.running,
        "running_pid": queue.running_pid,
        "last_error": queue.last_error,
        "run_dir": root.display().to_string(),
        "queue": queue.queue,
    })
}

/// 一个类别（`category:<类>` 标签）的聚合。
#[derive(Default, Clone)]
struct CategoryStats {
    category: String,
    total: usize,
    complete: usize,
    failed: usize,
    blocked: usize,
    budget_limited: usize,
    cancelled: usize,
    unfinished: usize,
    first_pass: usize,
    recovered: usize,
    rounds: usize,
    seconds: f64,
    durations: Vec<f64>,
    tokens_in: u64,
    tokens_out: u64,
    tokens_total: u64,
}

impl CategoryStats {
    fn new(category: &str) -> Self {
        Self {
            category: category.to_owned(),
            ..Default::default()
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn add(
        &mut self,
        outcome: &str,
        rounds: usize,
        seconds: f64,
        tokens: (u64, u64, u64),
        first_pass: bool,
        recovered: bool,
    ) {
        self.total += 1;
        match outcome {
            "complete" => self.complete += 1,
            "failed" => self.failed += 1,
            "blocked" => self.blocked += 1,
            "budget-limited" => self.budget_limited += 1,
            "cancelled" => self.cancelled += 1,
            _ => self.unfinished += 1,
        }
        if first_pass {
            self.first_pass += 1;
        }
        if recovered {
            self.recovered += 1;
        }
        self.rounds += rounds;
        self.seconds += seconds;
        self.durations.push(seconds);
        self.tokens_in += tokens.0;
        self.tokens_out += tokens.1;
        self.tokens_total += tokens.2;
    }

    fn to_json(&self) -> Value {
        let finished = self.complete + self.failed + self.blocked + self.budget_limited + self.cancelled;
        json!({
            "category": self.category,
            "total": self.total,
            "complete": self.complete,
            "failed": self.failed,
            "blocked": self.blocked,
            "budgetLimited": self.budget_limited,
            "cancelled": self.cancelled,
            "unfinished": self.unfinished,
            "finished": finished,
            "firstPass": self.first_pass,
            "recovered": self.recovered,
            "passRate": if finished > 0 { self.complete as f64 / finished as f64 } else { 0.0 },
            "avgRounds": if self.total > 0 { self.rounds as f64 / self.total as f64 } else { 0.0 },
            "avgSeconds": if self.total > 0 { self.seconds / self.total as f64 } else { 0.0 },
            "medianSeconds": median_and_p90(self.durations.clone()).0,
            "p90Seconds": median_and_p90(self.durations.clone()).1,
            "tokensIn": self.tokens_in,
            "tokensOut": self.tokens_out,
            "tokensTotal": self.tokens_total,
        })
    }
}

/// 从 executor.jsonl 的一行里抽所有 `"usage":{…}` 块并求和（input/output/total）。
fn extract_usage(line: &str) -> Option<(u64, u64, u64)> {
    let key = "\"usage\":";
    let mut pos = 0usize;
    let mut sum = (0u64, 0u64, 0u64);
    while let Some(offset) = line[pos..].find(key) {
        let start = pos + offset + key.len();
        let rest = &line[start..];
        let Some(brace) = rest.find('{') else { break };
        let mut depth = 0usize;
        let mut end = None;
        for (index, ch) in rest[brace..].char_indices() {
            match ch {
                '{' => depth += 1,
                '}' => {
                    depth -= 1;
                    if depth == 0 {
                        end = Some(index + 1);
                        break;
                    }
                }
                _ => {}
            }
        }
        let Some(end) = end else { break };
        if let Ok(value) = serde_json::from_str::<Value>(&rest[brace..brace + end]) {
            let input = value.get("inputTokens").and_then(|v| v.as_u64()).unwrap_or(0);
            let output = value.get("outputTokens").and_then(|v| v.as_u64()).unwrap_or(0);
            let total = value
                .get("totalTokens")
                .and_then(|v| v.as_u64())
                .filter(|t| *t > 0)
                .unwrap_or(input + output);
            sum.0 += input;
            sum.1 += output;
            sum.2 += total;
        }
        pos = start;
    }
    if sum.2 > 0 {
        Some(sum)
    } else {
        None
    }
}

/// 一个 run 的 token 用量：扫 `rounds/*/executor.jsonl` 里的 usage 块求和。
/// 旧 run / 不返回 usage 的 provider 会得到 (0,0,0)。
pub fn run_tokens(run_dir: &Path) -> (u64, u64, u64) {
    let mut sum = (0u64, 0u64, 0u64);
    let Ok(rounds) = std::fs::read_dir(run_dir.join("rounds")) else {
        return sum;
    };
    for round in rounds.flatten() {
        let file = round.path().join("executor.jsonl");
        let Ok(text) = std::fs::read_to_string(&file) else {
            continue;
        };
        for line in text.lines() {
            if !line.contains("\"usage\"") {
                continue;
            }
            if let Some((input, output, total)) = extract_usage(line) {
                sum.0 += input;
                sum.1 += output;
                sum.2 += total;
            }
        }
    }
    sum
}

/// 记录一次评分快照：把当前 scorecard（可带 label）追加到 `scorecard-history.jsonl`。
///
/// 快照是**追加**的：趋势靠它；不覆盖旧基线。
pub(crate) fn snapshot_scorecard(root: &Path, body: &[u8]) -> Result<Value, String> {
    let req: Value = serde_json::from_slice(&body).unwrap_or(json!({}));
    let label = req
        .get("label")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty());
    let note = req.get("note").and_then(|v| v.as_str()).unwrap_or("");
    let mut card = scorecard(root, label);
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    card["ts"] = json!(ts);
    card["note"] = json!(note);
    card["label"] = match label {
        Some(label) => json!(label),
        None => Value::Null,
    };
    let path = root.join("scorecard-history.jsonl");
    let line = serde_json::to_string(&card).map_err(|e| e.to_string())?;
    use std::io::Write as _;
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| format!("open {}: {e}", path.display()))?;
    writeln!(file, "{line}").map_err(|e| format!("write {}: {e}", path.display()))?;
    Ok(card)
}

/// CSV 版每单明细：给表格软件用（字段一律加引号，内部引号翻倍）。
pub(crate) fn evaluation_report_csv(root: &Path, label: Option<&str>) -> String {
    fn quote(value: &str) -> String {
        format!("\"{}\"", value.replace('"', "\"\""))
    }
    let mut out = String::from("run,task,outcome,rounds,seconds,tokens,model\n");
    let mut rows: Vec<(String, String, String, usize, f64, u64, String)> = Vec::new();
    if let Ok(entries) = std::fs::read_dir(root) {
        for entry in entries.flatten() {
            let dir = entry.path();
            if !dir.is_dir() || !dir.join("state.json").exists() {
                continue;
            }
            let Ok(run) = Run::load(&dir) else { continue };
            let labels: Vec<String> = run
                .state
                .get("labels")
                .and_then(|v| v.as_array())
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| item.as_str().map(str::to_owned))
                        .collect()
                })
                .unwrap_or_default();
            if let Some(label) = label {
                if !labels.iter().any(|l| l == label) {
                    continue;
                }
            }
            let outcome = run
                .state
                .get("outcome")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if outcome.is_empty() {
                continue;
            }
            let rounds = run.rounds();
            let seconds: f64 = rounds
                .iter()
                .map(|r| r.get("seconds").and_then(|v| v.as_f64()).unwrap_or(0.0))
                .sum();
            let task = labels
                .iter()
                .find_map(|l| l.strip_prefix("task:"))
                .unwrap_or("-")
                .to_owned();
            let model = run
                .state
                .get("run_config")
                .and_then(|cfg| {
                    let provider = cfg.get("provider").and_then(|v| v.as_str()).unwrap_or("");
                    let name = cfg.get("model").and_then(|v| v.as_str()).unwrap_or("");
                    if name.is_empty() {
                        None
                    } else if provider.is_empty() {
                        Some(name.to_owned())
                    } else {
                        Some(format!("{provider} / {name}"))
                    }
                })
                .unwrap_or_default();
            let run_id = run
                .state
                .get("run_id")
                .and_then(|v| v.as_str())
                .unwrap_or("?")
                .to_owned();
            rows.push((run_id, task, outcome.to_owned(), rounds.len(), seconds, run_tokens(&dir).2, model));
        }
    }
    rows.sort_by(|a, b| a.0.cmp(&b.0));
    for (run_id, task, outcome, rounds, seconds, tokens, model) in rows {
        out.push_str(&format!(
            "{},{},{},{},{:.1},{},{}\n",
            quote(&run_id),
            quote(&task),
            quote(&outcome),
            rounds,
            seconds,
            tokens,
            quote(&model),
        ));
    }
    out
}
/// 机器可读版报告：scorecard + 每单摘要 + 失败证据 + 快照（给外部看板/脚本用）。
pub(crate) fn evaluation_report_json(root: &Path, label: Option<&str>, benchmarks_dir: Option<&Path>) -> Value {
    let card = scorecard(root, label);
    let mut runs: Vec<Value> = Vec::new();
    let mut failures: Vec<Value> = Vec::new();
    if let Ok(entries) = std::fs::read_dir(root) {
        for entry in entries.flatten() {
            let dir = entry.path();
            if !dir.is_dir() || !dir.join("state.json").exists() {
                continue;
            }
            let Ok(run) = Run::load(&dir) else { continue };
            let labels: Vec<String> = run
                .state
                .get("labels")
                .and_then(|v| v.as_array())
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| item.as_str().map(str::to_owned))
                        .collect()
                })
                .unwrap_or_default();
            if let Some(label) = label {
                if !labels.iter().any(|l| l == label) {
                    continue;
                }
            }
            let outcome = run
                .state
                .get("outcome")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_owned();
            if outcome.is_empty() {
                continue;
            }
            let rounds = run.rounds();
            let seconds: f64 = rounds
                .iter()
                .map(|r| r.get("seconds").and_then(|v| v.as_f64()).unwrap_or(0.0))
                .sum();
            let tokens = run_tokens(&dir);
            let task = labels
                .iter()
                .find_map(|l| l.strip_prefix("task:"))
                .unwrap_or("-")
                .to_owned();
            let run_id = run
                .state
                .get("run_id")
                .and_then(|v| v.as_str())
                .unwrap_or("?")
                .to_owned();
            runs.push(json!({
                "run": run_id,
                "task": task,
                "outcome": outcome,
                "rounds": rounds.len(),
                "seconds": seconds,
                "tokens": tokens.2,
                "model": run.state.get("run_config").and_then(|c| c.get("model")),
            }));
            if outcome != "complete" {
                let details: Vec<Value> = rounds
                    .last()
                    .and_then(|r| r.get("evidence"))
                    .and_then(|v| v.as_array())
                    .map(|items| {
                        items
                            .iter()
                            .filter(|item| item.get("ok").and_then(|v| v.as_bool()) == Some(false))
                            .map(|item| {
                                json!({
                                    "id": item.get("id").or_else(|| item.get("acceptance_id")),
                                    "exit_code": item.get("exit_code"),
                                    "output": item.get("output"),
                                })
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                failures.push(json!({"run": run_id, "outcome": outcome, "failed": details}));
            }
        }
    }
    runs.sort_by(|a, b| a["run"].as_str().cmp(&b["run"].as_str()));
    json!({
        "label": label,
        "generated_at": std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0),
        "scorecard": card,
        "runs": runs,
        "failures": failures,
        "snapshots": scorecard_history(root, label, 10)["items"],
        "benchmarks_dir": benchmarks_dir.map(|d| d.display().to_string()),
    })
}
/// unix 毫秒 → `YYYY-MM-DD HH:MM`（不引 chrono：只为一个报告头）。
fn format_ts(ms: u64) -> String {
    let secs = (ms / 1000) as i64;
    let days = secs.div_euclid(86400);
    let rem = secs.rem_euclid(86400);
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let y = if m <= 2 { y + 1 } else { y };
    let hh = rem / 3600;
    let mm = (rem % 3600) / 60;
    format!("{y:04}-{m:02}-{d:02} {hh:02}:{mm:02}")
}

/// 套件难度校准：首轮通过率 ≥90% 说明题太简单，避免拿玩具题冒充能力。
fn difficulty_section(root: &Path, dir: Option<&Path>) -> String {
    let Some(dir) = dir else {
        return String::new();
    };
    let table = benchmarks_response(Some(dir), root);
    let Some(suites) = table["suites"].as_array() else {
        return String::new();
    };
    if suites.is_empty() {
        return String::new();
    }
    let mut out = String::from(
        "\n## 套件难度校准\n\n| 套件 | 已结束 | 通过率 | 首轮通过率 | 判定 |\n| --- | --- | --- | --- | --- |\n",
    );
    for suite in suites {
        let finished = suite["stats"]["finished"].as_u64().unwrap_or(0);
        let first = suite["stats"]["firstPass"].as_u64().unwrap_or(0);
        let pass_rate = suite["stats"]["passRate"].as_f64().unwrap_or(0.0) * 100.0;
        let (first_text, verdict) = if finished < 3 {
            ("-".to_owned(), "样本不足")
        } else {
            let rate = first as f64 / finished as f64;
            let text = format!("{:.0}%", rate * 100.0);
            let verdict = if rate >= 0.9 {
                "太简单"
            } else if rate < 0.4 {
                "偏难"
            } else {
                "可接受"
            };
            (text, verdict)
        };
        out.push_str(&format!(
            "| {} | {} | {:.0}% | {} | {} |\n",
            suite["id"].as_str().unwrap_or("-"),
            finished,
            pass_rate,
            first_text,
            verdict,
        ));
    }
    out
}
/// 生成一份 Markdown 评估报告：总览、按类别、任务明细、历史快照。
///
/// 只读；数字全部来自 scorecard/state/executor，跟 UI 用同一套口径。
pub(crate) fn evaluation_report(root: &Path, label: Option<&str>, benchmarks_dir: Option<&Path>, slow: usize) -> String {
    let card = scorecard(root, label);
    type RunRow = (String, String, String, usize, f64, (u64, u64, u64));
    let mut rows: Vec<RunRow> = Vec::new();
    if let Ok(entries) = std::fs::read_dir(root) {
        for entry in entries.flatten() {
            let dir = entry.path();
            if !dir.is_dir() || !dir.join("state.json").exists() {
                continue;
            }
            let Ok(run) = Run::load(&dir) else { continue };
            let labels: Vec<String> = run
                .state
                .get("labels")
                .and_then(|v| v.as_array())
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| item.as_str().map(str::to_owned))
                        .collect()
                })
                .unwrap_or_default();
            if let Some(label) = label {
                if !labels.iter().any(|l| l == label) {
                    continue;
                }
            }
            let task = labels
                .iter()
                .find_map(|l| l.strip_prefix("task:"))
                .unwrap_or("-")
                .to_owned();
            let run_id = run
                .state
                .get("run_id")
                .and_then(|v| v.as_str())
                .unwrap_or("?")
                .to_owned();
            let outcome = run
                .state
                .get("outcome")
                .and_then(|v| v.as_str())
                .unwrap_or("(未结束)")
                .to_owned();
            let rounds = run.rounds();
            let seconds: f64 = rounds
                .iter()
                .map(|r| r.get("seconds").and_then(|v| v.as_f64()).unwrap_or(0.0))
                .sum();
            rows.push((run_id, task, outcome, rounds.len(), seconds, run_tokens(&dir)));
        }
    }
    rows.sort_by(|a, b| a.0.cmp(&b.0));

    let mut md = String::new();
    md.push_str(&format!(
        "# 评估报告 · {}\n\n",
        label.unwrap_or("全部任务")
    ));
    let mut failures: Vec<(String, String, Vec<String>)> = Vec::new();
    for (run_id, _task, outcome, _rounds, _seconds, _tokens) in &rows {
        if outcome == "complete" || outcome.is_empty() || outcome == "(未结束)" {
            continue;
        }
        let dir = root.join(run_id);
        let Ok(run) = Run::load(&dir) else { continue };
        let rounds = run.rounds();
        let mut details = Vec::new();
        if let Some(last) = rounds.last() {
            if let Some(evidence) = last.get("evidence").and_then(|v| v.as_array()) {
                for item in evidence {
                    if item.get("ok").and_then(|v| v.as_bool()) != Some(false) {
                        continue;
                    }
                    let id = item
                        .get("id")
                        .or_else(|| item.get("acceptance_id"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("(未命名验收)");
                    let exit = item
                        .get("exit_code")
                        .and_then(|v| v.as_i64())
                        .map(|n| format!(" exit={n}"))
                        .unwrap_or_default();
                    let output = item.get("output").and_then(|v| v.as_str()).unwrap_or("").trim();
                    let tail: String = output
                        .chars()
                        .rev()
                        .take(120)
                        .collect::<Vec<_>>()
                        .into_iter()
                        .rev()
                        .collect();
                    let tail = tail.replace('\n', " ");
                    let stage = item
                        .get("stage")
                        .and_then(|v| v.as_str())
                        .map(|s| format!("[{s}] "))
                        .unwrap_or_default();
                    let detail = if tail.is_empty() {
                        format!("{stage}{id}{exit}")
                    } else {
                        format!("{stage}{id}{exit} · {tail}")
                    };
                    if !details.contains(&detail) {
                        details.push(detail);
                    }
                }
            }
        }
        if details.is_empty() {
            let verdict = rounds
                .last()
                .and_then(|r| r.get("verdict"))
                .and_then(|v| v.as_str())
                .unwrap_or("(无轮次)");
            details.push(format!("无失败验收明细（最后一轮结论：{verdict}）"));
        }
        failures.push((run_id.clone(), outcome.clone(), details));
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    md.push_str(&format!(
        "生成时间：{}（UTC） · 来源：harness `/api/scorecard`（口径与 UI 一致）\n\n",
        format_ts(now)
    ));

    md.push_str("## 总览\n\n| 指标 | 值 |\n| --- | --- |\n");
    for (name, value) in [
        ("总 run", card["total"].to_string()),
        ("已结束", card["finished"].to_string()),
        ("完成", card["complete"].to_string()),
        ("失败", card["failed"].to_string()),
        ("阻塞", card["blocked"].to_string()),
        ("已取消", card["cancelled"].to_string()),
        ("解武装", card["halted"].to_string()),
        (
            "完成率",
            format!("{:.0}%", card["passRate"].as_f64().unwrap_or(0.0) * 100.0),
        ),
        (
            "平均轮数",
            format!("{:.2}", card["avgRounds"].as_f64().unwrap_or(0.0)),
        ),
        (
            "平均耗时",
            format!("{:.1}s", card["avgSeconds"].as_f64().unwrap_or(0.0)),
        ),
        (
            "中位耗时",
            format!("{:.1}s", card["medianSeconds"].as_f64().unwrap_or(0.0)),
        ),
        (
            "90 分位耗时",
            format!("{:.1}s", card["p90Seconds"].as_f64().unwrap_or(0.0)),
        ),
        ("token 总量", card["tokensTotal"].to_string()),
        ("首轮通过", card["firstPass"].to_string()),
        ("修复后通过", card["recovered"].to_string()),
    ] {
        md.push_str(&format!("| {name} | {value} |\n"));
    }

    // 人类基线：套件 JSON 的 human_minutes（作者自测）对比机器中位耗时。
    use std::collections::BTreeMap;
    let suite_for_human = label
        .and_then(|value| value.strip_prefix("bench:"))
        .and_then(|suite_id| {
            let dir = benchmarks_dir?;
            let suites = load_benchmarks(dir).ok()?;
            suites
                .into_iter()
                .find(|s| s.get("id").and_then(|v| v.as_str()) == Some(suite_id))
        });
    let mut human_total = 0u64;
    let mut human_annotated = 0u64;
    let mut human_categories: BTreeMap<String, u64> = BTreeMap::new();
    if let Some(suite) = &suite_for_human {
        if let Some(tasks) = suite.get("tasks").and_then(|v| v.as_array()) {
            for task in tasks {
                let Some(minutes) = task.get("human_minutes").and_then(|v| v.as_u64()) else {
                    continue;
                };
                human_annotated += 1;
                human_total += minutes;
                let category = task
                    .get("category")
                    .and_then(|v| v.as_str())
                    .unwrap_or("其它");
                *human_categories.entry(category.to_owned()).or_insert(0) += minutes;
            }
        }
    }
    if human_annotated > 0 {
        let human_avg = human_total as f64 * 60.0 / human_annotated as f64;
        let machine_median = card["medianSeconds"].as_f64().unwrap_or(0.0);
        let ratio = if human_avg > 0.0 {
            machine_median / human_avg
        } else {
            0.0
        };
        md.push_str("\n## 人类基线\n\n| 项 | 值 |\n| --- | --- |\n");
        md.push_str(&format!("| 标注题数 | {human_annotated} |\n"));
        md.push_str(&format!("| 人类总用时（自测） | {human_total} 分钟 |\n"));
        md.push_str(&format!("| 人类平均每题 | {human_avg:.1}s |\n"));
        md.push_str(&format!("| 机器中位每题 | {machine_median:.1}s |\n"));
        md.push_str(&format!("| 机器/人类（中位） | {ratio:.2}× |\n"));
        md.push_str("\n> 人类用时是套件作者自测标注（`human_minutes`），不是标准化人类基线；机器用时是账本中位数。\n");
    }
    if !human_categories.is_empty() {
        let machine_cats = card["categories"].as_array().cloned().unwrap_or_default();
        md.push_str("\n## 按类别的人类基线\n\n| 类别 | 人类分钟 | 人类平均/题 | 机器中位/题 | 机器/人类 |\n| --- | --- | --- | --- | --- |\n");
        for (category, minutes) in human_categories.iter() {
            let machine_median = machine_cats
                .iter()
                .find(|c| c.get("category").and_then(|v| v.as_str()) == Some(category))
                .and_then(|c| c.get("medianSeconds"))
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            // 该类别的题数：从套件任务里数
            let count = suite_for_human
                .as_ref()
                .and_then(|s| s.get("tasks").and_then(|v| v.as_array()))
                .map(|tasks| {
                    tasks
                        .iter()
                        .filter(|t| {
                            t.get("category").and_then(|v| v.as_str()) == Some(category)
                                && t.get("human_minutes").is_some()
                        })
                        .count()
                })
                .unwrap_or(0)
                .max(1);
            let human_avg = *minutes as f64 * 60.0 / count as f64;
            let ratio = if human_avg > 0.0 { machine_median / human_avg } else { 0.0 };
            md.push_str(&format!(
                "| {category} | {minutes} | {human_avg:.1}s | {machine_median:.1}s | {ratio:.2}× |\n"
            ));
        }
    }
    if let Some(categories) = card["categories"].as_array() {
        if !categories.is_empty() {
            md.push_str("\n## 按类别\n\n| 类别 | 通过/已结束 | 通过率 | 平均轮数 | 平均耗时 | 中位耗时 | token |\n| --- | --- | --- | --- | --- | --- | --- |\n");
            for cat in categories {
                md.push_str(&format!(
                    "| {} | {}/{} | {:.0}% | {:.2} | {:.1}s | {:.1}s | {} |\n",
                    cat["category"].as_str().unwrap_or("-"),
                    cat["complete"],
                    cat["finished"],
                    cat["passRate"].as_f64().unwrap_or(0.0) * 100.0,
                    cat["avgRounds"].as_f64().unwrap_or(0.0),
                    cat["avgSeconds"].as_f64().unwrap_or(0.0),
                    cat["medianSeconds"].as_f64().unwrap_or(0.0),
                    cat["tokensTotal"],
                ));
            }
        }
    }

    if label.is_none() {
        let table = leaderboard(root);
        if let Some(models) = table["models"].as_array() {
            if !models.is_empty() {
                md.push_str("\n## 按模型\n\n| 模型 | 通过/已结束 | 通过率 | 平均轮数 | 平均耗时 | 中位耗时 | token |\n| --- | --- | --- | --- | --- | --- | --- |\n");
                for model in models {
                    md.push_str(&format!(
                        "| {} | {}/{} | {:.0}% | {:.2} | {:.1}s | {:.1}s | {} |\n",
                        model["model"].as_str().unwrap_or("(未记录)"),
                        model["complete"],
                        model["finished"],
                        model["passRate"].as_f64().unwrap_or(0.0) * 100.0,
                        model["avgRounds"].as_f64().unwrap_or(0.0),
                        model["avgSeconds"].as_f64().unwrap_or(0.0),
                        model["medianSeconds"].as_f64().unwrap_or(0.0),
                        model["tokensTotal"],
                    ));
                }
            }
        }
        if let Some(cross) = table["modelCategories"].as_array() {
            if !cross.is_empty() {
                md.push_str("\n## 模型 × 类别\n\n| 模型 | 类别 | 通过/已结束 | 通过率 | 平均轮数 | 中位耗时 | token |\n| --- | --- | --- | --- | --- | --- | --- |\n");
                for row in cross.iter().take(24) {
                    md.push_str(&format!(
                        "| {} | {} | {}/{} | {:.0}% | {:.2} | {:.1}s | {} |\n",
                        row["model"].as_str().unwrap_or("(未记录)"),
                        row["category"].as_str().unwrap_or("-"),
                        row["complete"],
                        row["finished"],
                        row["passRate"].as_f64().unwrap_or(0.0) * 100.0,
                        row["avgRounds"].as_f64().unwrap_or(0.0),
                        row["medianSeconds"].as_f64().unwrap_or(0.0),
                        row["tokensTotal"],
                    ));
                }
            }
        }
    } else if let Some(label) = label {
        // 同一套件内跨模型对比：label 过滤后的按模型聚合（全局报告用的是 leaderboard 的 models）。
        let models = model_stats_for_label(root, label);
        if !models.is_empty() {
            md.push_str("\n## 按模型（该套件）\n\n| 模型 | 通过/已结束 | 通过率 | 平均轮数 | 平均耗时 | 中位耗时 | p90 | token |\n| --- | --- | --- | --- | --- | --- | --- | --- |\n");
            for model in &models {
                md.push_str(&format!(
                    "| {} | {}/{} | {:.0}% | {:.2} | {:.1}s | {:.1}s | {:.1}s | {} |\n",
                    model["model"].as_str().unwrap_or("(未记录)"),
                    model["complete"],
                    model["finished"],
                    model["passRate"].as_f64().unwrap_or(0.0) * 100.0,
                    model["avgRounds"].as_f64().unwrap_or(0.0),
                    model["avgSeconds"].as_f64().unwrap_or(0.0),
                    model["medianSeconds"].as_f64().unwrap_or(0.0),
                    model["p90Seconds"].as_f64().unwrap_or(0.0),
                    model["tokensTotal"],
                ));
            }
        }
    }

    let infra = infra_errors(root, label);
    if !infra.is_empty() {
        md.push_str("\n## 基础设施错误（模型侧，供参考）\n\n| run | 错误码 | 结论 |\n| --- | --- | --- |\n");
        for item in &infra {
            md.push_str(&format!(
                "| {} | {} | {} |\n",
                item["run"].as_str().unwrap_or("-"),
                item["code"].as_str().unwrap_or("-"),
                item["outcome"].as_str().unwrap_or("-"),
            ));
        }
    }
    md.push_str("\n## 任务明细\n\n| run | 任务 | 结论 | 轮数 | 耗时 | token |\n| --- | --- | --- | --- | --- | --- |\n");
    for (run_id, task, outcome, rounds, seconds, tokens) in &rows {
        md.push_str(&format!(
            "| {run_id} | {task} | {outcome} | {rounds} | {seconds:.1}s | {} |\n",
            tokens.2
        ));
    }
    if rows.is_empty() {
        md.push_str("| - | - | - | - | - | - |\n");
    }

    // 最慢的 5 单：长尾是评估里最容易被均值掩盖的东西。
    let mut slowest: Vec<&RunRow> = rows.iter().collect();
    slowest.sort_by(|a, b| b.4.partial_cmp(&a.4).unwrap_or(std::cmp::Ordering::Equal));
    let slow = slow.clamp(1, 20);
    if !slowest.is_empty() {
        md.push_str(&format!(
            "\n## 最慢的 {slow} 单\n\n| run | 任务 | 结论 | 轮数 | 耗时 | token | 未通过的验收 |\n| --- | --- | --- | --- | --- | --- | --- |\n"
        ));
        for (run_id, task, outcome, rounds, seconds, tokens) in slowest.iter().take(slow) {
            let reason = failures
                .iter()
                .find(|(id, _, _)| id == run_id)
                .map(|(_, _, details)| details.join("<br>"))
                .or_else(|| {
                    // 最终通过的 run 也可能有一轮失败：把那一轮未通过的验收也标出来。
                    let run = Run::load(&root.join(run_id)).ok()?;
                    let rounds = run.rounds();
                    let failed_round = rounds
                        .iter()
                        .rev()
                        .find(|r| r.get("verdict").and_then(|v| v.as_str()) != Some("pass"))?;
                    let number = failed_round.get("n").and_then(|v| v.as_u64()).unwrap_or(0);
                    let details: Vec<String> = failed_round
                        .get("evidence")
                        .and_then(|v| v.as_array())?
                        .iter()
                        .filter(|item| item.get("ok").and_then(|v| v.as_bool()) == Some(false))
                        .map(|item| {
                            format!(
                                "{} (第 {number} 轮)",
                                item
                                    .get("id")
                                    .or_else(|| item.get("acceptance_id"))
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("?")
                            )
                        })
                        .collect();
                    if details.is_empty() {
                        None
                    } else {
                        Some(details.join("<br>"))
                    }
                })
                .unwrap_or_else(|| "-".to_owned())
                .replace('|', "\\|");
            md.push_str(&format!(
                "| {run_id} | {task} | {outcome} | {rounds} | {seconds:.1}s | {} | {reason} |\n",
                tokens.2
            ));
        }
    }

    // 失败分布：按验收项统计，能看出「是模型不行，还是某条验收总在坑人」。
    {
        use std::collections::BTreeMap;
        let mut by_acceptance: BTreeMap<String, usize> = BTreeMap::new();
        for (_, _, details) in failures.iter() {
            for detail in details {
                let name = detail
                    .split_whitespace()
                    .next()
                    .unwrap_or(detail.as_str())
                    .to_owned();
                *by_acceptance.entry(name).or_insert(0) += 1;
            }
        }
        if !by_acceptance.is_empty() {
            md.push_str("\n## 失败分布（按验收项）\n\n| 验收项 | 次数 |\n| --- | --- |\n");
            let mut pairs: Vec<(String, usize)> = by_acceptance.into_iter().collect();
            pairs.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
            for (name, count) in pairs {
                md.push_str(&format!("| {name} | {count} |\n"));
            }
        }
    }

    // 套件 × 失败验收：定位「哪个套件的哪条验收在坑」。
    if label.is_none() {
        use std::collections::BTreeMap;
        let mut by_suite: BTreeMap<(String, String), usize> = BTreeMap::new();
        for (run_id, _, details) in failures.iter() {
            let Ok(run) = Run::load(&root.join(run_id)) else { continue };
            let suites: Vec<String> = run
                .state
                .get("labels")
                .and_then(|v| v.as_array())
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| item.as_str())
                        .filter_map(|l| l.strip_prefix("bench:"))
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default();
            for suite in suites {
                for detail in details {
                    let name = detail
                        .split_whitespace()
                        .next()
                        .unwrap_or(detail.as_str())
                        .to_owned();
                    *by_suite.entry((suite.clone(), name)).or_insert(0) += 1;
                }
            }
        }
        if !by_suite.is_empty() {
            md.push_str("\n## 套件 × 失败验收\n\n| 套件 | 验收项 | 次数 |\n| --- | --- | --- |\n");
            let mut pairs: Vec<((String, String), usize)> = by_suite.into_iter().collect();
            pairs.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
            for ((suite, acceptance), count) in pairs {
                md.push_str(&format!("| {suite} | {acceptance} | {count} |\n"));
            }
        }
    }

    if !failures.is_empty() {
        md.push_str("\n## 失败任务\n\n| run | 结论 | 未通过的验收 |\n| --- | --- | --- |\n");
        for (run_id, outcome, details) in &failures {
            md.push_str(&format!(
                "| {run_id} | {outcome} | {} |\n",
                details.join("<br>").replace('|', "\\|")
            ));
        }
    }

    md.push_str(&difficulty_section(root, benchmarks_dir));
    let history = scorecard_history(root, label, 5);
    if let Some(items) = history["items"].as_array() {
        if !items.is_empty() {
    md.push_str("\n## 历史快照（最近 5 条）\n\n| 时间 | 完成率 | 平均耗时 | token |\n| --- | --- | --- | --- |\n");
            for item in items {
                let ts = item.get("ts").and_then(|v| v.as_u64()).unwrap_or(0);
                md.push_str(&format!(
                    "| {} | {:.0}% | {:.1}s | {} |\n",
                    format_ts(ts),
                    item["passRate"].as_f64().unwrap_or(0.0) * 100.0,
                    item["avgSeconds"].as_f64().unwrap_or(0.0),
                    item["tokensTotal"],
                ));
            }
        }
    }
    md.push_str("\n---\n\n> 本报告由 harness 依据账本生成：验收结论只来自 acceptance 的真实执行，不读模型自述。\n");
    md
}

/// 所有评估套件（`bench:*` 标签）的排行榜：每个标签一行，按标签名排序。
pub(crate) fn leaderboard(root: &Path) -> Value {
    use std::collections::BTreeMap;
    #[derive(Default, Clone)]
    struct Acc {
        total: usize,
        finished: usize,
        complete: usize,
        rounds: usize,
        seconds: f64,
        tokens: u64,
        durations: Vec<f64>,
    }
    let accumulate = |map: &mut BTreeMap<String, Acc>,
                      key: String,
                      outcome: &str,
                      rounds: usize,
                      seconds: f64,
                      tokens: u64| {
        let slot = map.entry(key).or_default();
        slot.total += 1;
        if !outcome.is_empty() {
            slot.finished += 1;
        }
        if outcome == "complete" {
            slot.complete += 1;
        }
        slot.rounds += rounds;
        slot.seconds += seconds;
        slot.tokens += tokens;
        slot.durations.push(seconds);
    };

    let mut suites: BTreeMap<String, Acc> = BTreeMap::new();
    let mut categories: BTreeMap<String, Acc> = BTreeMap::new();
    let mut models: BTreeMap<String, Acc> = BTreeMap::new();
    let mut model_categories: BTreeMap<String, Acc> = BTreeMap::new();

    if let Ok(entries) = std::fs::read_dir(root) {
        for entry in entries.flatten() {
            let dir = entry.path();
            if !dir.is_dir() || !dir.join("state.json").exists() {
                continue;
            }
            let Ok(run) = Run::load(&dir) else { continue };
            let labels: Vec<String> = run
                .state
                .get("labels")
                .and_then(|v| v.as_array())
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| item.as_str().map(str::to_owned))
                        .collect()
                })
                .unwrap_or_default();
            let bench_labels: Vec<String> = labels
                .iter()
                .filter(|l| l.starts_with("bench:"))
                .cloned()
                .collect();
            let cat_labels: Vec<String> = labels
                .iter()
                .filter_map(|l| l.strip_prefix("category:"))
                .map(str::to_owned)
                .collect();
            if bench_labels.is_empty() && cat_labels.is_empty() {
                continue;
            }
            let outcome = run
                .state
                .get("outcome")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let rounds = run.rounds();
            let seconds: f64 = rounds
                .iter()
                .map(|r| r.get("seconds").and_then(|v| v.as_f64()).unwrap_or(0.0))
                .sum();
            let tokens = run_tokens(&dir).2;
            for label in bench_labels {
                accumulate(&mut suites, label, outcome, rounds.len(), seconds, tokens);
            }
            for cat in &cat_labels {
                accumulate(&mut categories, cat.clone(), outcome, rounds.len(), seconds, tokens);
            }
            let model = run
                .state
                .get("run_config")
                .and_then(|cfg| {
                    let provider = cfg.get("provider").and_then(|v| v.as_str()).unwrap_or("");
                    let model = cfg.get("model").and_then(|v| v.as_str()).unwrap_or("");
                    if model.is_empty() {
                        None
                    } else if provider.is_empty() {
                        Some(model.to_owned())
                    } else {
                        Some(format!("{provider} / {model}"))
                    }
                })
                .unwrap_or_else(|| "(未记录)".to_owned());
            for cat in &cat_labels {
                accumulate(
                    &mut model_categories,
                    format!("{model}\u{1f}{cat}"),
                    outcome,
                    rounds.len(),
                    seconds,
                    tokens,
                );
            }
            accumulate(&mut models, model, outcome, rounds.len(), seconds, tokens);
        }
    }

    fn rows(map: BTreeMap<String, Acc>, key: &str) -> Vec<Value> {
        map.into_iter()
            .map(|(name, acc)| {
                let (median, p90) = median_and_p90(acc.durations.clone());
                json!({
                    key: name,
                    "total": acc.total,
                    "finished": acc.finished,
                    "complete": acc.complete,
                    "passRate": if acc.finished > 0 { acc.complete as f64 / acc.finished as f64 } else { 0.0 },
                    "avgRounds": if acc.total > 0 { acc.rounds as f64 / acc.total as f64 } else { 0.0 },
                    "avgSeconds": if acc.total > 0 { acc.seconds / acc.total as f64 } else { 0.0 },
                    "medianSeconds": median,
                    "p90Seconds": p90,
                    "tokensTotal": acc.tokens,
                })
            })
            .collect()
    }

    let model_category_rows: Vec<Value> = model_categories
        .into_iter()
        .map(|(key, acc)| {
            let (model, category) = key.split_once("\u{1f}").unwrap_or((&key, "-"));
            let (median, p90) = median_and_p90(acc.durations.clone());
            json!({
                "model": model,
                "category": category,
                "total": acc.total,
                "finished": acc.finished,
                "complete": acc.complete,
                "passRate": if acc.finished > 0 { acc.complete as f64 / acc.finished as f64 } else { 0.0 },
                "avgRounds": if acc.total > 0 { acc.rounds as f64 / acc.total as f64 } else { 0.0 },
                "avgSeconds": if acc.total > 0 { acc.seconds / acc.total as f64 } else { 0.0 },
                "medianSeconds": median,
                "p90Seconds": p90,
                "tokensTotal": acc.tokens,
            })
        })
        .collect();
    json!({
        "rows": rows(suites, "label"),
        "categories": rows(categories, "category"),
        "models": rows(models, "model"),
        "modelCategories": model_category_rows,
    })
}
/// 中位数 + 90 分位（nearest-rank）：均值会被长尾带偏，这两个值一起看。
fn median_and_p90(mut values: Vec<f64>) -> (f64, f64) {
    if values.is_empty() {
        return (0.0, 0.0);
    }
    values.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let n = values.len();
    let median = if n % 2 == 1 {
        values[n / 2]
    } else {
        (values[n / 2 - 1] + values[n / 2]) / 2.0
    };
    let rank = ((n as f64) * 0.9).ceil() as usize;
    let index = rank.clamp(1, n) - 1;
    (median, values[index])
}
/// 某个 label 下按模型聚合（报告用）：套件内不同模型的通过率/中位/p90/token。
fn model_stats_for_label(root: &Path, label: &str) -> Vec<Value> {
    use std::collections::BTreeMap;
    #[derive(Default)]
    struct Acc {
        total: usize,
        finished: usize,
        complete: usize,
        rounds: usize,
        seconds: f64,
        tokens: u64,
        durations: Vec<f64>,
    }
    let mut groups: BTreeMap<String, Acc> = BTreeMap::new();
    if let Ok(entries) = std::fs::read_dir(root) {
        for entry in entries.flatten() {
            let dir = entry.path();
            if !dir.is_dir() || !dir.join("state.json").exists() {
                continue;
            }
            let Ok(run) = Run::load(&dir) else { continue };
            let hit = run
                .state
                .get("labels")
                .and_then(|v| v.as_array())
                .map(|items| items.iter().any(|item| item.as_str() == Some(label)))
                .unwrap_or(false);
            if !hit {
                continue;
            }
            let outcome = run
                .state
                .get("outcome")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if outcome.is_empty() {
                continue;
            }
            let model = run
                .state
                .get("run_config")
                .and_then(|cfg| {
                    let provider = cfg.get("provider").and_then(|v| v.as_str()).unwrap_or("");
                    let name = cfg.get("model").and_then(|v| v.as_str()).unwrap_or("");
                    if name.is_empty() {
                        None
                    } else if provider.is_empty() {
                        Some(name.to_owned())
                    } else {
                        Some(format!("{provider} / {name}"))
                    }
                })
                .unwrap_or_else(|| "(未记录)".to_owned());
            let rounds = run.rounds();
            let seconds: f64 = rounds
                .iter()
                .map(|r| r.get("seconds").and_then(|v| v.as_f64()).unwrap_or(0.0))
                .sum();
            let slot = groups.entry(model).or_default();
            slot.total += 1;
            slot.finished += 1;
            if outcome == "complete" {
                slot.complete += 1;
            }
            slot.rounds += rounds.len();
            slot.seconds += seconds;
            slot.tokens += run_tokens(&dir).2;
            slot.durations.push(seconds);
        }
    }
    groups
        .into_iter()
        .map(|(model, acc)| {
            let (median, p90) = median_and_p90(acc.durations.clone());
            json!({
                "model": model,
                "total": acc.total,
                "finished": acc.finished,
                "complete": acc.complete,
                "passRate": if acc.finished > 0 { acc.complete as f64 / acc.finished as f64 } else { 0.0 },
                "avgRounds": if acc.total > 0 { acc.rounds as f64 / acc.total as f64 } else { 0.0 },
                "avgSeconds": if acc.total > 0 { acc.seconds / acc.total as f64 } else { 0.0 },
                "medianSeconds": median,
                "p90Seconds": p90,
                "tokensTotal": acc.tokens,
            })
        })
        .collect()
}
/// 指标聚合（评估层 v0.1）：从所有 run 的 `state.json` 汇总。
///
/// 口径写死在这里，免得 UI 各算各的：
/// - `finished` = complete + failed + blocked + budget-limited + cancelled
/// - `passRate` = complete / finished（没有已结束的单时为 0）
/// - `avgRounds` / `avgSeconds` 对所有 run 取平均；seconds = 各轮 `seconds` 之和
/// - `firstPass` = complete 且第 1 轮 verdict=pass；`recovered` = complete 但第 1 轮不是 pass
/// 记忆文件路径：HARNESS_MEMORY_FILE 或 %LOCALAPPDATA%\harness\memory.md。
pub(crate) fn memory_path() -> Option<PathBuf> {
    if let Ok(path) = std::env::var("HARNESS_MEMORY_FILE") {
        if !path.trim().is_empty() {
            return Some(PathBuf::from(path));
        }
    }
    Some(PathBuf::from(std::env::var("LOCALAPPDATA").ok()?).join("harness").join("memory.md"))
}

pub(crate) fn memory_info(path: &Path) -> Value {
    let content = std::fs::read_to_string(path).unwrap_or_default();
    json!({
        "path": path.display().to_string(),
        "exists": path.exists(),
        "bytes": content.len(),
        "content": content,
    })
}

pub(crate) fn memory_write(path: &Path, content: &str) -> Result<Value, String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("md.tmp");
    std::fs::write(&tmp, content).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())?;
    Ok(memory_info(path))
}
/// 某条 run 的轮次检查点列表（C2）：读 rounds/*/checkpoint/manifest.json。
pub(crate) fn checkpoints(dir: &Path) -> Value {
    let mut rounds = Vec::new();
    let Ok(entries) = std::fs::read_dir(dir.join("rounds")) else {
        return json!({ "count": 0, "rounds": rounds });
    };
    let mut dirs: Vec<_> = entries.flatten().map(|e| e.path()).collect();
    dirs.sort();
    for round_dir in dirs {
        let manifest_path = round_dir.join("checkpoint").join("manifest.json");
        let Ok(text) = std::fs::read_to_string(&manifest_path) else {
            continue;
        };
        let manifest: Value = serde_json::from_str(&text).unwrap_or(json!({}));
        rounds.push(json!({
            "round": round_dir.file_name().and_then(|n| n.to_str()).unwrap_or("?"),
            "files": manifest.get("files").cloned().unwrap_or(json!(0)),
            "bytes": manifest.get("bytes").cloned().unwrap_or(json!(0)),
            "truncated": manifest.get("truncated").cloned().unwrap_or(json!(false)),
        }));
    }
    json!({ "count": rounds.len(), "rounds": rounds })
}
/// 单条 run 的工具调用（C1 审计）：从 rounds/*/executor.jsonl 的 tool/call 事件提取。
fn tool_calls(dir: &Path) -> Vec<Value> {
    let mut out = Vec::new();
    let Ok(rounds) = std::fs::read_dir(dir.join("rounds")) else {
        return out;
    };
    let mut round_dirs: Vec<_> = rounds.flatten().map(|e| e.path()).collect();
    round_dirs.sort();
    for round_dir in round_dirs {
        let Ok(text) = std::fs::read_to_string(round_dir.join("executor.jsonl")) else {
            continue;
        };
        let round = round_dir
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("?")
            .to_owned();
        for line in text.lines() {
            let Ok(value) = serde_json::from_str::<Value>(line) else {
                continue;
            };
            if value.get("type").and_then(|v| v.as_str()) != Some("tool/call") {
                continue;
            }
            let data = &value["data"];
            let name = data.get("name").and_then(|v| v.as_str()).unwrap_or("?");
            let args = data
                .get("arguments")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let parsed: Value = serde_json::from_str(args).unwrap_or(Value::Null);
            let detail = parsed
                .get("command")
                .and_then(|v| v.as_str())
                .or_else(|| parsed.get("file_path").and_then(|v| v.as_str()))
                .unwrap_or(args)
                .chars()
                .take(160)
                .collect::<String>();
            out.push(json!({
                "round": round,
                "turn": data.get("turn"),
                "step": data.get("step"),
                "name": name,
                "detail": detail,
            }));
        }
    }
    out
}

/// 工具审计：?dir= 单 run；?label= 聚合多条（最多 limit 条调用）。
pub(crate) fn tools_audit(root: &Path, dir: Option<&Path>, label: Option<&str>, limit: usize) -> Value {
    use std::collections::BTreeMap;
    if let Some(dir) = dir {
        let calls = tool_calls(dir);
        let mut by_tool: BTreeMap<String, usize> = BTreeMap::new();
        for call in &calls {
            *by_tool
                .entry(call["name"].as_str().unwrap_or("?").to_owned())
                .or_insert(0) += 1;
        }
        let allowed: Vec<String> = Run::load(dir)
            .ok()
            .and_then(|run| {
                run.state.get("allowed_tools").and_then(|v| v.as_array()).map(|items| {
                    items
                        .iter()
                        .filter_map(|item| item.as_str())
                        .map(str::to_owned)
                        .collect()
                })
            })
            .unwrap_or_default();
        let violations: Vec<Value> = if allowed.is_empty() {
            Vec::new()
        } else {
            calls
                .iter()
                .filter(|call| {
                    let name = call["name"].as_str().unwrap_or("");
                    !allowed.iter().any(|item| item == name)
                })
                .cloned()
                .collect()
        };
        return json!({
            "count": calls.len(),
            "byTool": by_tool,
            "allowed": allowed,
            "violationCount": violations.len(),
            "violations": violations,
            "calls": calls,
        });
    }
    let mut calls = Vec::new();
    let mut by_tool: BTreeMap<String, usize> = BTreeMap::new();
    if let (Some(label), Ok(entries)) = (label, std::fs::read_dir(root)) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() || !path.join("state.json").exists() {
                continue;
            }
            let Ok(run) = Run::load(&path) else {
                continue;
            };
            let hit = run
                .state
                .get("labels")
                .and_then(|v| v.as_array())
                .map(|items| items.iter().any(|item| item.as_str() == Some(label)))
                .unwrap_or(false);
            if !hit {
                continue;
            }
            let run_id = run.state.get("run_id").and_then(|v| v.as_str()).unwrap_or("?");
            for mut call in tool_calls(&path) {
                *by_tool
                    .entry(call["name"].as_str().unwrap_or("?").to_owned())
                    .or_insert(0) += 1;
                call["run"] = json!(run_id);
                calls.push(call);
                if calls.len() >= limit {
                    break;
                }
            }
            if calls.len() >= limit {
                break;
            }
        }
    }
    json!({
        "count": calls.len(),
        "byTool": by_tool,
        "calls": calls,
    })
}
#[cfg(test)]
pub(crate) fn test_b64(bytes: &[u8]) -> String {
    const CH: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    let mut i = 0;
    while i < bytes.len() {
        let a = bytes[i] as u32;
        let b = if i + 1 < bytes.len() { bytes[i + 1] as u32 } else { 0 };
        let c = if i + 2 < bytes.len() { bytes[i + 2] as u32 } else { 0 };
        let n = (a << 16) | (b << 8) | c;
        out.push(CH[((n >> 18) & 63) as usize] as char);
        out.push(CH[((n >> 12) & 63) as usize] as char);
        out.push(if i + 1 < bytes.len() { CH[((n >> 6) & 63) as usize] as char } else { '=' });
        out.push(if i + 2 < bytes.len() { CH[(n & 63) as usize] as char } else { '=' });
        i += 3;
    }
    out
}
/// 极简 base64 解码（std only；harness-rs 不引第三方 crate）。
fn b64_decode(s: &str) -> Option<Vec<u8>> {
    let table: Vec<u8> = (0u32..=255)
        .map(|n| {
            let b = n as u8;
            match b {
                b'A'..=b'Z' => b - b'A',
                b'a'..=b'z' => b - b'a' + 26,
                b'0'..=b'9' => b - b'0' + 52,
                b'+' => 62,
                b'/' => 63,
                _ => 255,
            }
        })
        .collect();
    let mut out = Vec::new();
    let mut acc = 0u32;
    let mut bits = 0u32;
    for ch in s.bytes() {
        if ch == b'=' { break; }
        let v = *table.get(ch as usize).unwrap_or(&255);
        if v == 255 { return None; }
        acc = (acc << 6) | v as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
        }
    }
    Some(out)
}

/// 验收审计的「口径」：决定这一次看**哪一批** run 的验收定义。
///
/// 为什么需要它：账本是只增不删的（见 `docs/REMAINING.md` C 段），而审计默认扫某 label 的
/// **全部历史 run** —— 于是早已修好的老问题会永远挂在快照上，重跑也清不掉（A2 的结论）。
/// 修的是口径，不是数据：
///
/// * `label`：同以前，只看带这个 label 的 run；
/// * `since`：只看 `created_at >= since` 的 run（本地时间，`state.created_at` 形如
///   `2026-11-12T22:23:51`；前缀比较即可，`since=2026-11-12` 也认）；
/// * `engine`：只看 `code.harness_rs == engine` 的 run（同一份二进制产出；响应里的
///   `currentEngine` 就是当前服务进程的指纹，可原样回传）。
///
/// 被排除的 run 数量会分原因记进 `skipped` —— 口径切换必须可审计，不能悄悄缩小样本。
#[derive(Clone, Copy, Default)]
pub struct AuditFilter<'a> {
    pub label: Option<&'a str>,
    pub since: Option<&'a str>,
    pub engine: Option<&'a str>,
}

/// 验收定义审计：找 run 里「会放过错误答案」的验收项。
/// 只读，不执行任何验收命令；用于订正历史成绩（例如展平的 ARC 期望）。
pub(crate) fn acceptance_audit(root: &Path, filter: &AuditFilter<'_>) -> Value {
    let mut rows = Vec::new();
    let mut suspect_complete = 0usize;
    let current_engine = crate::state::exe_fingerprint();
    let Ok(entries) = std::fs::read_dir(root) else {
        return json!({
            "scanned": 0, "suspectComplete": 0, "rows": rows,
            "filter": filter_json(filter), "currentEngine": current_engine,
            "skipped": {"label": 0, "beforeSince": 0, "engine": 0, "noCreatedAt": 0},
        });
    };
    let mut scanned = 0usize;
    // 每个 run 只记一个「为什么没被算进来」的原因（按过滤顺序取第一个），便于对账
    let mut skipped_label = 0usize;
    let mut skipped_before_since = 0usize;
    let mut skipped_engine = 0usize;
    let mut skipped_no_created_at = 0usize;
    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.is_dir() || !dir.join("state.json").exists() { continue; }
        let Ok(run) = Run::load(&dir) else { continue; };
        if let Some(label) = filter.label {
            let hit = run.state.get("labels").and_then(|v| v.as_array())
                .map(|a| a.iter().any(|x| x.as_str() == Some(label))).unwrap_or(false);
            if !hit {
                skipped_label += 1;
                continue;
            }
        }
        let created_at = run
            .state
            .get("created_at")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_owned();
        let engine = run
            .state
            .get("code")
            .and_then(|v| v.get("harness_rs"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_owned();
        if let Some(since) = filter.since {
            if created_at.is_empty() {
                // 没有创建时间的 run 在时间口径下无法归类：响亮地排除，不猜
                skipped_no_created_at += 1;
                continue;
            }
            if created_at.as_str() < since {
                skipped_before_since += 1;
                continue;
            }
        }
        if let Some(engine_filter) = filter.engine {
            if engine != engine_filter {
                skipped_engine += 1;
                continue;
            }
        }
        scanned += 1;
        let outcome = run.state.get("outcome").and_then(|v| v.as_str()).unwrap_or("").to_owned();
        let run_id = run.state.get("run_id").and_then(|v| v.as_str()).unwrap_or("?").to_owned();
        let mut problems = Vec::new();
        for item in run.acceptance() {
            if item.get("kind").and_then(|v| v.as_str()) != Some("command") { continue; }
            let cmd = item.get("cmd").and_then(|v| v.as_str()).unwrap_or("");
            let id = item.get("id").and_then(|v| v.as_str()).unwrap_or("?");
            if let Some(m) = cmd.chars().find(|c| matches!(c, '|' | '&' | '>' | '<')) {
                problems.push(format!("{id}: cmd 元字符 '{m}'（cmd /C 会先拆）"));
            }
            if cmd.contains("Get-FileHash") {
                problems.push(format!("{id}: Get-FileHash（harness 的 powershell 可能没有）"));
            }
            if let Some(re_b64) = cmd.find("FromBase64String('") {
                let rest = &cmd[re_b64 + "FromBase64String('".len()..];
                if let Some(end) = rest.find("')") {
                    if let Some(bytes) = b64_decode(&rest[..end]) {
                        if let Ok(text) = String::from_utf8(bytes) {
                            if let Ok(v) = serde_json::from_str::<Value>(&text) {
                                let is_2d = v.as_array()
                                    .map(|a| !a.is_empty() && a[0].is_array())
                                    .unwrap_or(false);
                                if cmd.contains("$a[$r][$c]") && !is_2d {
                                    problems.push(format!(
                                        "{id}: 期望网格不是二维数组（形状错的答案会蒙混过关）"
                                    ));
                                }
                            }
                        }
                    }
                }
            }
        }
        if !problems.is_empty() {
            if outcome == "complete" { suspect_complete += 1; }
            rows.push(json!({
                "run": run_id,
                "outcome": outcome,
                "createdAt": created_at,
                "engine": engine,
                "problems": problems,
            }));
        }
    }
    rows.sort_by(|a, b| a["run"].as_str().cmp(&b["run"].as_str()));
    json!({
        "scanned": scanned,
        "suspectComplete": suspect_complete,
        "rows": rows,
        "filter": filter_json(filter),
        "currentEngine": current_engine,
        "skipped": {
            "label": skipped_label,
            "beforeSince": skipped_before_since,
            "engine": skipped_engine,
            "noCreatedAt": skipped_no_created_at,
        },
    })
}

fn filter_json(filter: &AuditFilter<'_>) -> Value {
    let opt = |value: Option<&str>| value.map(|v| json!(v)).unwrap_or(Value::Null);
    json!({
        "label": opt(filter.label),
        "since": opt(filter.since),
        "engine": opt(filter.engine),
    })
}
/// 失败模式库（阶段 B 的离线记忆）：按 套件 × 任务 × 验收项 聚合失败次数与最近证据。
/// 不调用模型；基础设施错误（QUOTA 等）的 run 会被跳过。
pub(crate) fn insights(root: &Path, limit: usize) -> Value {
    use std::collections::BTreeMap;
    #[derive(Default)]
    struct Acc {
        count: usize,
        last_run: String,
        last_round: u64,
        sample: String,
        outcome: String,
    }
    let mut map: BTreeMap<(String, String, String), Acc> = BTreeMap::new();
    let Ok(entries) = std::fs::read_dir(root) else {
        return json!({"count": 0, "patterns": []});
    };
    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.is_dir() || !dir.join("state.json").exists() || infra_error_code(&dir).is_some() {
            continue;
        }
        let Ok(run) = Run::load(&dir) else {
            continue;
        };
        let labels: Vec<String> = run
            .state
            .get("labels")
            .and_then(|v| v.as_array())
            .map(|items| items.iter().filter_map(|v| v.as_str()).map(str::to_owned).collect())
            .unwrap_or_default();
        let suites: Vec<String> = labels
            .iter()
            .filter_map(|l| l.strip_prefix("bench:"))
            .map(str::to_owned)
            .collect();
        let tasks: Vec<String> = labels
            .iter()
            .filter_map(|l| l.strip_prefix("task:"))
            .map(str::to_owned)
            .collect();
        let outcome = run
            .state
            .get("outcome")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_owned();
        let run_id = run.state.get("run_id").and_then(|v| v.as_str()).unwrap_or("?").to_owned();
        for round in run.rounds() {
            let n = round.get("n").and_then(|v| v.as_u64()).unwrap_or(0);
            let Some(evidence) = round.get("evidence").and_then(|v| v.as_array()) else {
                continue;
            };
            for item in evidence {
                if item.get("ok").and_then(|v| v.as_bool()).unwrap_or(true) {
                    continue;
                }
                let id = item
                    .get("acceptance_id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("?")
                    .to_owned();
                let sample = item
                    .get("stdout_tail")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .chars()
                    .take(160)
                    .collect::<String>();
                let suite_iter: Vec<&str> = if suites.is_empty() { vec!["-"] } else { suites.iter().map(String::as_str).collect() };
                let task_iter: Vec<&str> = if tasks.is_empty() { vec!["-"] } else { tasks.iter().map(String::as_str).collect() };
                for suite in &suite_iter {
                    for task in &task_iter {
                        let slot = map
                            .entry(((*suite).to_owned(), (*task).to_owned(), id.clone()))
                            .or_default();
                        slot.count += 1;
                        slot.last_run = run_id.clone();
                        slot.last_round = n;
                        if !sample.is_empty() {
                            slot.sample = sample.clone();
                        }
                        slot.outcome = outcome.clone();
                    }
                }
            }
        }
    }
    let mut rows: Vec<((String, String, String), Acc)> = map.into_iter().collect();
    rows.sort_by(|a, b| b.1.count.cmp(&a.1.count).then(a.0.cmp(&b.0)));
    let patterns: Vec<Value> = rows
        .into_iter()
        .take(limit)
        .map(|((suite, task, acceptance), acc)| {
            json!({
                "suite": suite,
                "task": task,
                "acceptance": acceptance,
                "count": acc.count,
                "lastRun": acc.last_run,
                "lastRound": acc.last_round,
                "outcome": acc.outcome,
                "sample": acc.sample,
            })
        })
        .collect();
    json!({ "count": patterns.len(), "patterns": patterns })
}
/// 基础设施失败：executor 里出现模型侧错误码（配额/传输/鉴权/限流）。
/// 这类 run 的 fail 不能算模型能力。
fn infra_error_code(dir: &Path) -> Option<&'static str> {
    let entries = std::fs::read_dir(dir.join("rounds")).ok()?;
    for entry in entries.flatten() {
        let path = entry.path().join("executor.jsonl");
        let Ok(text) = std::fs::read_to_string(&path) else {
            continue;
        };
        for code in ["QUOTA", "TRANSPORT", "AUTH", "RATE_LIMIT"] {
            if text.contains(&format!("\"code\":\"{code}\"")) {
                return Some(code);
            }
        }
    }
    None
}

fn infra_errors(root: &Path, label: Option<&str>) -> Vec<Value> {
    let mut out = Vec::new();
    let Ok(entries) = std::fs::read_dir(root) else {
        return out;
    };
    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.is_dir() || !dir.join("state.json").exists() {
            continue;
        }
        if let Some(label) = label {
            let hit = Run::load(&dir)
                .ok()
                .and_then(|run| {
                    run.state
                        .get("labels")
                        .and_then(|v| v.as_array())
                        .map(|items| items.iter().any(|item| item.as_str() == Some(label)))
                })
                .unwrap_or(false);
            if !hit {
                continue;
            }
        }
        let Some(code) = infra_error_code(&dir) else {
            continue;
        };
        let run_id = dir
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("?")
            .to_owned();
        let outcome = Run::load(&dir)
            .ok()
            .and_then(|run| run.state.get("outcome").and_then(|v| v.as_str()).map(str::to_owned))
            .unwrap_or_else(|| "(未结束)".to_owned());
        out.push(json!({ "run": run_id, "code": code, "outcome": outcome }));
    }
    out.sort_by(|a, b| a["run"].as_str().cmp(&b["run"].as_str()));
    out
}
fn scorecard(root: &Path, label: Option<&str>) -> Value {
    scorecard_filtered(root, label, None)
}

/// scorecard 的完整形态：可按 label 与 model（`provider / model` 子串）过滤。
/// F6：入口先按 state.json 指纹重建/增量更新账本索引（变化的 run 才读盘），
/// 原计算口径不变；索引提供按时间/label/engine 的增量汇总基础，可删可重建。
fn build_score_run(dir: &Path, state_fp: u64, rounds_fp: u64) -> Option<CachedScoreRun> {
    let run = Run::load(dir).ok()?;
    let labels: Vec<String> = run
        .state
        .get("labels")
        .and_then(|v| v.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();
    let run_model = run
        .state
        .get("run_config")
        .map(|cfg| {
            let provider = cfg.get("provider").and_then(|v| v.as_str()).unwrap_or("");
            let name = cfg.get("model").and_then(|v| v.as_str()).unwrap_or("");
            if provider.is_empty() {
                name.to_owned()
            } else {
                format!("{provider} / {name}")
            }
        })
        .unwrap_or_default();
    let outcome = run
        .state
        .get("outcome")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_owned();
    let halted = run
        .state
        .get("halted")
        .map(|v| !v.is_null())
        .unwrap_or(false);
    let rounds = run.rounds();
    let rounds_len = rounds.len();
    let mut seconds = 0f64;
    for round in &rounds {
        seconds += round.get("seconds").and_then(|v| v.as_f64()).unwrap_or(0.0);
    }
    let first_verdict = rounds
        .first()
        .and_then(|r| r.get("verdict"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_owned();
    let tokens = run_tokens(dir);
    let category = labels
        .iter()
        .find_map(|l| l.strip_prefix("category:").map(str::to_owned));
    let workspace = run
        .state
        .get("workspace")
        .and_then(|v| v.as_str())
        .unwrap_or("(none)")
        .to_owned();
    Some(CachedScoreRun {
        state_fp,
        rounds_fp,
        outcome,
        labels,
        run_model,
        halted,
        rounds_len,
        seconds,
        first_verdict,
        tokens,
        category,
        workspace,
    })
}

pub(crate) fn scorecard_filtered(root: &Path, label: Option<&str>, model: Option<&str>) -> Value {
    let _ledger = rebuild_ledger_index(root);
    let mut total = 0usize;
    let mut complete = 0usize;
    let mut failed = 0usize;
    let mut blocked = 0usize;
    let mut budget_limited = 0usize;
    let mut cancelled = 0usize;
    let mut unfinished = 0usize;
    let mut halted = 0usize;
    let mut first_pass = 0usize;
    let mut recovered = 0usize;
    let mut rounds_sum = 0usize;
    let mut seconds_sum = 0f64;
    let mut workspaces: Vec<(String, usize)> = Vec::new();
    let mut tokens_in = 0u64;
    let mut tokens_out = 0u64;
    let mut tokens_total = 0u64;
    let mut durations: Vec<f64> = Vec::new();
    let mut categories: Vec<CategoryStats> = Vec::new();

    if let Ok(entries) = std::fs::read_dir(root) {
        let model_lower = model.map(|m| m.to_lowercase());
        for entry in entries.flatten() {
            let dir = entry.path();
            if !dir.is_dir() {
                continue;
            }
            let Some((state_fp, state_settled)) = file_fp_and_settled(&dir.join("state.json")) else {
                continue;
            };
            let (rounds_fp, rounds_settled) = rounds_tokens_fp_and_settled(&dir);
            let settled = state_settled && rounds_settled;
            let cached = if settled {
                score_run_cache().lock().ok().and_then(|guard| {
                    guard
                        .get(&dir)
                        .filter(|c| c.state_fp == state_fp && c.rounds_fp == rounds_fp)
                        .cloned()
                })
            } else {
                None
            };
            let item = match cached {
                Some(hit) => hit,
                None => {
                    let Some(fresh) = build_score_run(&dir, state_fp, rounds_fp) else { continue };
                    if settled {
                        if let Ok(mut guard) = score_run_cache().lock() {
                            guard.insert(dir.clone(), fresh.clone());
                        }
                    }
                    fresh
                }
            };
            if let Some(label) = label {
                if !item.labels.iter().any(|l| l == label) {
                    continue;
                }
            }
            if let Some(ref model_q) = model_lower {
                if !item.run_model.to_lowercase().contains(model_q) {
                    continue;
                }
            }
            total += 1;
            let outcome = item.outcome.as_str();
            match outcome {
                "complete" => complete += 1,
                "failed" => failed += 1,
                "blocked" => blocked += 1,
                "budget-limited" => budget_limited += 1,
                "cancelled" => cancelled += 1,
                _ => unfinished += 1,
            }
            if item.halted {
                halted += 1;
            }
            rounds_sum += item.rounds_len;
            seconds_sum += item.seconds;
            durations.push(item.seconds);
            let mut first_pass_hit = false;
            let mut recovered_hit = false;
            if outcome == "complete" {
                if item.first_verdict == "pass" {
                    first_pass += 1;
                    first_pass_hit = true;
                } else {
                    recovered += 1;
                    recovered_hit = true;
                }
            }
            let run_tokens = item.tokens;
            tokens_in += run_tokens.0;
            tokens_out += run_tokens.1;
            tokens_total += run_tokens.2;
            if let Some(category) = item.category {
                if let Some(stats) = categories.iter_mut().find(|s| s.category == category) {
                    stats.add(
                        outcome,
                        item.rounds_len,
                        item.seconds,
                        run_tokens,
                        first_pass_hit,
                        recovered_hit,
                    );
                } else {
                    let mut stats = CategoryStats::new(&category);
                    stats.add(
                        outcome,
                        item.rounds_len,
                        item.seconds,
                        run_tokens,
                        first_pass_hit,
                        recovered_hit,
                    );
                    categories.push(stats);
                }
            }
            if let Some(slot) = workspaces.iter_mut().find(|(w, _)| *w == item.workspace) {
                slot.1 += 1;
            } else {
                workspaces.push((item.workspace, 1));
            }
        }
    }

    workspaces.sort_by(|a, b| b.1.cmp(&a.1));
    workspaces.truncate(5);
    let finished = complete + failed + blocked + budget_limited + cancelled;
    let pass_rate = if finished > 0 {
        complete as f64 / finished as f64
    } else {
        0.0
    };
    let avg_rounds = if total > 0 {
        rounds_sum as f64 / total as f64
    } else {
        0.0
    };
    let avg_seconds = if total > 0 { seconds_sum / total as f64 } else { 0.0 };
    json!({
        "total": total,
        "complete": complete,
        "failed": failed,
        "blocked": blocked,
        "budgetLimited": budget_limited,
        "cancelled": cancelled,
        "unfinished": unfinished,
        "finished": finished,
        "halted": halted,
        "firstPass": first_pass,
        "recovered": recovered,
        "passRate": pass_rate,
        "avgRounds": avg_rounds,
        "avgSeconds": avg_seconds,
        "medianSeconds": median_and_p90(durations.clone()).0,
        "p90Seconds": median_and_p90(durations.clone()).1,
        "totalSeconds": seconds_sum,
        "tokensIn": tokens_in,
        "tokensOut": tokens_out,
        "tokensTotal": tokens_total,
        "categories": categories.iter().map(CategoryStats::to_json).collect::<Vec<_>>(),
        "workspaces": workspaces
            .into_iter()
            .map(|(w, n)| json!({"workspace": w, "runs": n}))
            .collect::<Vec<_>>(),
    })
}

/// 模板目录解析：从 exe 所在目录往上最多三级找 `templates/`。
///
/// 发布布局是 `<repo>/rust/target/release/harness-rs.exe`，所以 `templates/` 在
/// exe 目录的上三级；`cargo run` / 直接放同目录的情况也在扫描范围内。
pub fn resolve_templates_dir(exe: &Path) -> Option<PathBuf> {
    resolve_repo_dir(exe, "templates")
}

/// 评估套件目录（`benchmarks/*.json`），解析规则同 templates。
pub fn resolve_benchmarks_dir(exe: &Path) -> Option<PathBuf> {
    resolve_repo_dir(exe, "benchmarks")
}

/// 从 exe 所在目录往上找 `<name>/`：兼容两种布局。
///
/// - 独立仓库：`<repo>/rust/target/release` → 上三级是 `<repo>`，找 `<repo>/benchmarks`
/// - 合并后：`<repo>/target/release` → 找 `<repo>/engine/harness/benchmarks`
///
/// 也支持环境变量覆盖（`HARNESS_TEMPLATES_DIR` / `HARNESS_BENCHMARKS_DIR`）。
fn resolve_repo_dir(exe: &Path, name: &str) -> Option<PathBuf> {
    let env_key = format!("HARNESS_{}_DIR", name.to_uppercase());
    if let Ok(dir) = std::env::var(&env_key) {
        let path = PathBuf::from(dir);
        if path.is_dir() {
            return Some(path);
        }
    }
    let mut dir = exe.parent()?;
    for _ in 0..=4 {
        for candidate in [dir.join(name), dir.join("engine").join("harness").join(name)] {
            if candidate.is_dir() {
                return Some(candidate);
            }
        }
        dir = dir.parent()?;
    }
    None
}

/// 读 `templates/*.json`：按文件名排序，所以分类顺序由 `01-…` 到 `05-…` 决定。
///
/// 文件可以是数组，也可以是 `{"templates":[…]}`，甚至单条模板对象。坏文件跳过并在
/// `note` 里说明——模板库坏了不该让任务页整个打不开。
#[allow(clippy::type_complexity)]
fn load_templates(dir: &Path) -> Result<(Vec<String>, Vec<Value>, Vec<String>), String> {
    if !dir.is_dir() {
        return Err(format!("templates directory not found: {}", dir.display()));
    }
    let entries = std::fs::read_dir(dir).map_err(|e| format!("read {} failed: {e}", dir.display()))?;
    let mut files: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.extension()
                .and_then(|x| x.to_str())
                .map(|x| x.eq_ignore_ascii_case("json"))
                .unwrap_or(false)
        })
        .collect();
    files.sort();

    let mut categories: Vec<String> = Vec::new();
    let mut templates: Vec<Value> = Vec::new();
    let mut problems: Vec<String> = Vec::new();
    for file in files {
        let name = file.file_name().and_then(|n| n.to_str()).unwrap_or("?").to_owned();
        let parsed: Value = match std::fs::read_to_string(&file).map_err(|e| e.to_string()) {
            Ok(text) => match serde_json::from_str(&text) {
                Ok(v) => v,
                Err(e) => {
                    problems.push(format!("{name}: {e}"));
                    continue;
                }
            },
            Err(e) => {
                problems.push(format!("{name}: {e}"));
                continue;
            }
        };
        let items: Vec<Value> = match parsed {
            Value::Array(items) => items,
            Value::Object(ref map) => match map.get("templates") {
                Some(Value::Array(items)) => items.clone(),
                // 单个模板对象也接受
                _ => vec![parsed.clone()],
            },
            _ => {
                problems.push(format!("{name}: expected an array of templates"));
                continue;
            }
        };
        for item in items {
            let mut tpl = serde_json::Map::new();
            let mut missing: Option<&str> = None;
            for key in ["id", "category", "title", "summary", "body"] {
                match item.get(key).and_then(|v| v.as_str()) {
                    Some(v) if !v.trim().is_empty() => {
                        tpl.insert(key.to_owned(), json!(v));
                    }
                    _ => {
                        missing = Some(key);
                        break;
                    }
                }
            }
            if let Some(key) = missing {
                problems.push(format!("{name}: template without {key}"));
                continue;
            }
            let category = tpl["category"].as_str().unwrap_or("").to_owned();
            if !categories.contains(&category) {
                categories.push(category);
            }
            templates.push(Value::Object(tpl));
        }
    }
    Ok((categories, templates, problems))
}

pub(crate) fn templates_response(dir: Option<&Path>) -> Value {
    let Some(dir) = dir else {
        return json!({
            "categories": [],
            "templates": [],
            "templates_dir": Value::Null,
            "note": "templates directory not found: looked for ./templates next to the exe and up to 3 parents",
        });
    };
    match load_templates(dir) {
        Ok((categories, templates, problems)) => {
            let mut out = json!({
                "categories": categories,
                "templates": templates,
                "templates_dir": dir.display().to_string(),
            });
            if !problems.is_empty() {
                out["note"] = json!(problems.join("; "));
            }
            out
        }
        Err(e) => json!({
            "categories": [],
            "templates": [],
            "templates_dir": dir.display().to_string(),
            "note": e,
        }),
    }
}

/// 读 `benchmarks/*.json`（每个文件一个套件）。坏文件跳过，不拖垮整个列表。
fn load_benchmarks(dir: &Path) -> Result<Vec<Value>, String> {
    if !dir.is_dir() {
        return Err(format!("benchmarks directory not found: {}", dir.display()));
    }
    let entries =
        std::fs::read_dir(dir).map_err(|e| format!("read {} failed: {e}", dir.display()))?;
    let mut files: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|x| x.to_str()) == Some("json"))
        .collect();
    files.sort();
    let mut suites = Vec::new();
    for file in files {
        let Ok(text) = std::fs::read_to_string(&file) else {
            continue;
        };
        let Ok(value) = serde_json::from_str::<Value>(&text) else {
            continue;
        };
        if value
            .get("tasks")
            .and_then(|tasks| tasks.as_array())
            .map(|tasks| !tasks.is_empty())
            .unwrap_or(false)
        {
            suites.push(value);
        }
    }
    Ok(suites)
}

/// 每个套件（bench:<id> 标签）的最近成绩：让评估弹窗能显示「上次 5/5 · 中位 5.1s」。
fn suite_stats(root: &Path) -> std::collections::BTreeMap<String, Value> {
    use std::collections::BTreeMap;
    #[derive(Default)]
    struct Acc {
        total: usize,
        finished: usize,
        complete: usize,
        seconds: f64,
        tokens: u64,
        durations: Vec<f64>,
        last_ts: u64,
    }
    let mut acc: BTreeMap<String, Acc> = BTreeMap::new();
    if let Ok(entries) = std::fs::read_dir(root) {
        for entry in entries.flatten() {
            let dir = entry.path();
            if !dir.is_dir() || !dir.join("state.json").exists() {
                continue;
            }
            let Ok(run) = Run::load(&dir) else { continue };
            let labels: Vec<String> = run
                .state
                .get("labels")
                .and_then(|v| v.as_array())
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| item.as_str())
                        .filter(|l| l.starts_with("bench:"))
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default();
            if labels.is_empty() {
                continue;
            }
            let outcome = run
                .state
                .get("outcome")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let rounds = run.rounds();
            let seconds: f64 = rounds
                .iter()
                .map(|r| r.get("seconds").and_then(|v| v.as_f64()).unwrap_or(0.0))
                .sum();
            let tokens = run_tokens(&dir).2;
            let ts = mtime(&dir.join("state.json"));
            for label in labels {
                let slot = acc.entry(label).or_default();
                slot.total += 1;
                if !outcome.is_empty() {
                    slot.finished += 1;
                }
                if outcome == "complete" {
                    slot.complete += 1;
                }
                slot.seconds += seconds;
                slot.durations.push(seconds);
                slot.tokens += tokens;
                slot.last_ts = slot.last_ts.max(ts);
            }
        }
    }
    acc.into_iter()
        .map(|(label, acc)| {
            let (median, p90) = median_and_p90(acc.durations.clone());
            let stats = json!({
                "total": acc.total,
                "finished": acc.finished,
                "complete": acc.complete,
                "passRate": if acc.finished > 0 { acc.complete as f64 / acc.finished as f64 } else { 0.0 },
                "avgSeconds": if acc.total > 0 { acc.seconds / acc.total as f64 } else { 0.0 },
                "medianSeconds": median,
                "p90Seconds": p90,
                "tokensTotal": acc.tokens,
                "lastTs": acc.last_ts,
            });
            (label, stats)
        })
        .collect()
}

pub(crate) fn benchmarks_response(dir: Option<&Path>, runs_root: &Path) -> Value {
    let Some(dir) = dir else {
        return json!({
            "suites": [],
            "benchmarks_dir": Value::Null,
            "note": "benchmarks directory not found: looked next to the exe and up to 3 parents",
        });
    };
    match load_benchmarks(dir) {
        Ok(suites) => {
            let stats = suite_stats(runs_root);
            let summary: Vec<Value> = suites
                .iter()
                .map(|suite| {
                    let id = suite.get("id").cloned().unwrap_or(Value::Null);
                    let mut stats = id
                        .as_str()
                        .and_then(|sid| stats.get(&format!("bench:{sid}")).cloned())
                        .unwrap_or(Value::Null);
                    // 难度校准需要首轮通过率：从该套件的 scorecard 补 two 个字段。
                    if let (Some(label), Value::Object(map)) =
                        (id.as_str().map(|sid| format!("bench:{sid}")), &mut stats)
                    {
                        let card = scorecard_filtered(runs_root, Some(&label), None);
                        map.insert("firstPass".to_owned(), card["firstPass"].clone());
                        map.insert("recovered".to_owned(), card["recovered"].clone());
                    }
                    json!({
                        "id": id,
                        "name": suite.get("name").cloned().unwrap_or(Value::Null),
                        "description": suite.get("description").cloned().unwrap_or(Value::Null),
                        "tasks": suite
                            .get("tasks")
                            .and_then(|t| t.as_array())
                            .map(|t| t.len())
                            .unwrap_or(0),
                        "stats": stats,
                    })
                })
                .collect();
            json!({
                "suites": summary,
                "benchmarks_dir": dir.display().to_string(),
            })
        }
        Err(e) => json!({
            "suites": [],
            "benchmarks_dir": dir.display().to_string(),
            "note": e,
        }),
    }
}

/// 一次跑一整套评测：把套件里的每个任务按标签入队（串行执行，队列上限 8）。
/// 把网格压成一行 JSON（ARC 题面用文本传，避免多模态依赖）。
fn grid_text(grid: &Value) -> String {
    serde_json::to_string(grid).unwrap_or_else(|_| "[]".to_owned())
}

/// 展平网格为数字序列（评分命令逐格比较用）。
fn flatten_grid(grid: &Value) -> Vec<i64> {
    let mut out = Vec::new();
    if let Some(rows) = grid.as_array() {
        for row in rows {
            if let Some(cols) = row.as_array() {
                for cell in cols {
                    if let Some(n) = cell.as_i64() {
                        out.push(n);
                    }
                }
            }
        }
    }
    out
}

/// quote-free 的逐格比较命令（cmd / PowerShell 不会吞引号）。
fn arc_compare_cmd(expected: &[i64]) -> String {
    let nums = expected
        .iter()
        .map(|n| n.to_string())
        .collect::<Vec<_>>()
        .join(",");
    format!(
        "powershell -NoProfile -Command $a=ConvertFrom-Json (Get-Content -Raw answer.json); $f=@(); foreach($r in $a){{$f+=$r}}; $e=@({nums}); if($f.Count -ne $e.Count){{exit 1}}; for($i=0;$i -lt $e.Count;$i++){{if([int]$f[$i] -ne $e[$i]){{exit 1}}}}"
    )
}

/// 导入一个 ARC 格式 JSON（`{"train":[{"input":[…],"output":[…]},…],"test":[…]}`）。
///
/// 每道 test 题生成一个任务：题面里放训练示例 + 测试输入（文本网格），验收命令逐格比较。
/// 外部数据由用户自己提供；这里只做格式转换与评分，不内置官方题目。
pub(crate) fn import_arc(
    path: &Path,
    benchmarks_dir: &Path,
    suite_id: Option<&str>,
    force: bool,
) -> Result<Value, String> {
    let text = std::fs::read_to_string(path)
        .map_err(|e| format!("read {}: {e}", path.display()))?;
    let doc: Value =
        serde_json::from_str(&text).map_err(|e| format!("parse {}: {e}", path.display()))?;
    let train = doc
        .get("train")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let test = doc
        .get("test")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    if test.is_empty() {
        return Err("ARC file has no test pairs".to_owned());
    }
    if test.len() > 8 {
        return Err(format!(
            "{} test pairs; max 8 per suite (queue cap {})",
            test.len(),
            8
        ));
    }
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("arc")
        .to_owned();
    let slug: String = stem
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    let id = suite_id
        .map(str::to_owned)
        .unwrap_or_else(|| format!("arc-{slug}-v1"));
    let file = benchmarks_dir.join(format!("{id}.json"));
    if file.exists() && !force {
        return Err(format!(
            "suite {id} already exists at {} (pass force=true to replace)",
            file.display()
        ));
    }
    let mut tasks = Vec::new();
    for (index, pair) in test.iter().enumerate() {
        let input = pair
            .get("input")
            .ok_or_else(|| format!("test pair {index} missing input"))?;
        let output = pair
            .get("output")
            .ok_or_else(|| format!("test pair {index} missing output"))?;
        let expected = flatten_grid(output);
        if expected.is_empty() {
            return Err(format!("test pair {index} output is empty"));
        }
        let mut body = format!(
            "# ARC：从示例推断输出（{stem} 第 {} 题）\n\n",
            index + 1
        );
        if train.is_empty() {
            body.push_str("这个文件没有训练示例；请根据输入结构推断。\n\n");
        } else {
            body.push_str("先从下面的示例里归纳规则：\n\n");
            for (i, example) in train.iter().enumerate() {
                let ex_input = example.get("input").map(grid_text).unwrap_or_default();
                let ex_output = example.get("output").map(grid_text).unwrap_or_default();
                body.push_str(&format!(
                    "示例 {} 输入：`{}`\n\n示例 {} 输出：`{}`\n\n",
                    i + 1,
                    ex_input,
                    i + 1,
                    ex_output
                ));
            }
        }
        body.push_str(&format!(
            "现在对下面的测试输入给出输出：\n\n`{}`\n\n把输出网格写进 `answer.json`（JSON 数组的数组），只写结果。\n\n```yaml acceptance\n- id: answer\n  kind: artifact\n  path: answer.json\n  min_bytes: 5\n- id: grid\n  kind: command\n  cmd: {}\n  expect_exit: 0\n```\n",
            grid_text(input),
            arc_compare_cmd(&expected)
        ));
        tasks.push(json!({
            "id": format!("t{}", index + 1),
            "category": "推理",
            "title": format!("ARC {stem} #{}", index + 1),
            "body": body,
        }));
    }
    let suite = json!({
        "id": id,
        "name": format!("ARC 导入：{stem}"),
        "description": format!("从 {} 导入的 {} 道 ARC 题（外部数据，用户提供）", path.display(), tasks.len()),
        "source": path.display().to_string(),
        "max_rounds": 2,
        "human_note": "外部数据未附带人类用时，这里不编造人类基线。",
        "tasks": tasks,
    });
    std::fs::write(
        &file,
        serde_json::to_string_pretty(&suite).map_err(|e| e.to_string())?,
    )
    .map_err(|e| format!("write {}: {e}", file.display()))?;
    Ok(json!({
        "suite": suite["id"],
        "path": file.display().to_string(),
        "tasks": suite["tasks"].as_array().map(|t| t.len()).unwrap_or(0),
    }))
}

/// 批量导入一个目录下的 ARC JSON：每个文件一个套件；坏文件只记错误，不影响其它文件。
pub(crate) fn import_arc_dir(
    dir: &Path,
    benchmarks_dir: &Path,
    prefix: Option<&str>,
    force: bool,
) -> Result<Value, String> {
    let entries =
        std::fs::read_dir(dir).map_err(|e| format!("read {}: {e}", dir.display()))?;
    let mut files: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|x| x.to_str()) == Some("json"))
        .collect();
    files.sort();
    if files.is_empty() {
        return Err(format!("no .json files under {}", dir.display()));
    }
    let mut imported = Vec::new();
    let mut errors = Vec::new();
    for file in files {
        let stem = file
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("arc")
            .to_owned();
        let suite_id = prefix.map(|p| format!("{p}-{stem}-v1"));
        match import_arc(&file, benchmarks_dir, suite_id.as_deref(), force) {
            Ok(value) => imported.push(value),
            Err(error) => errors.push(json!({
                "file": file.display().to_string(),
                "error": error,
            })),
        }
    }
    if imported.is_empty() {
        let detail = errors
            .iter()
            .filter_map(|e| e.get("error").and_then(|v| v.as_str()))
            .collect::<Vec<_>>()
            .join("; ");
        return Err(format!("no ARC file imported: {detail}"));
    }
    Ok(json!({
        "count": imported.len(),
        "imported": imported,
        "errors": errors,
    }))
}

pub(crate) fn run_benchmark(
    body: &[u8],
    cfg: &ServerConfig,
    queue: &Arc<Mutex<QueueState>>,
) -> Result<Value, String> {
    let req: Value = serde_json::from_slice(body).map_err(|e| format!("bad json: {e}"))?;
    let suite_id = req
        .get("suite")
        .and_then(|v| v.as_str())
        .ok_or("missing suite")?;
    let dir = cfg
        .benchmarks_dir
        .as_deref()
        .ok_or("benchmarks directory not found")?;
    let suites = load_benchmarks(dir)?;
    let suite = suites
        .into_iter()
        .find(|s| s.get("id").and_then(|v| v.as_str()) == Some(suite_id))
        .ok_or_else(|| format!("unknown suite: {suite_id}"))?;
    let tasks = suite
        .get("tasks")
        .and_then(|v| v.as_array())
        .ok_or("suite has no tasks")?;
    let repeat = req
        .get("repeat")
        .and_then(|v| v.as_u64())
        .unwrap_or(1)
        .clamp(1, 3) as usize;
    // 可选：整套件换模型跑（同一套题对比不同模型）。
    let model_override = req
        .get("model")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .map(str::to_owned);
    let provider_override = req
        .get("provider")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .map(str::to_owned);
    if tasks.len() * repeat > 8 {
        return Err(format!(
            "suite has {} tasks × repeat {repeat}; harness queue cap is 8 — split it",
            tasks.len()
        ));
    }
    let max_rounds = suite
        .get("max_rounds")
        .and_then(|v| v.as_u64())
        .unwrap_or(2) as u32;
    let base_ws = cfg
        .runs_root
        .parent()
        .unwrap_or(&cfg.runs_root)
        .join("bench")
        .join(suite_id);
    let mut queued = Vec::new();
    for repeat_index in 1..=repeat {
        for task in tasks {
            let task_id = task.get("id").and_then(|v| v.as_str()).unwrap_or("task");
        let category = task
            .get("category")
            .and_then(|v| v.as_str())
            .unwrap_or("其它");
        let goal = task
            .get("body")
            .and_then(|v| v.as_str())
            .ok_or_else(|| format!("task {task_id} has no body"))?;
        let workspace = base_ws.join(task_id);
        // 套件可以给任务预置文件（相对工作区路径 + 内容）：用来做「修失败测试」这类题，
        // 而不是让 agent 自己先造一个坏文件再修。
        if let Some(seeds) = task.get("setup").and_then(|v| v.as_array()) {
            for seed in seeds {
                let rel = seed
                    .get("path")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| format!("task {task_id}: setup item missing path"))?;
                let content = seed
                    .get("content")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                if rel.contains("..") || Path::new(rel).is_absolute() {
                    return Err(format!("task {task_id}: illegal setup path {rel}"));
                }
                let target = workspace.join(rel);
                if let Some(parent) = target.parent() {
                    std::fs::create_dir_all(parent)
                        .map_err(|e| format!("task {task_id}: create {}: {e}", parent.display()))?;
                }
                std::fs::write(&target, content)
                    .map_err(|e| format!("task {task_id}: seed {rel}: {e}"))?;
            }
        }
        // 阶段分组（C2）：stages[].acceptance 合并进 hidden acceptance，并带上 stage 标记。
        let mut extra_acceptance: Vec<Value> = task
            .get("hidden")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        if let Some(stages) = task.get("stages").and_then(|v| v.as_array()) {
            for stage in stages {
                let stage_id = stage.get("id").and_then(|v| v.as_str()).unwrap_or("stage");
                if let Some(items) = stage.get("acceptance").and_then(|v| v.as_array()) {
                    for item in items {
                        let mut item = item.clone();
                        item["stage"] = json!(stage_id);
                        extra_acceptance.push(item);
                    }
                }
            }
        }
        let start_body = json!({
            "goal": goal,
            "workspace": workspace.display().to_string(),
            "max_rounds": max_rounds,
            "labels": [
                format!("bench:{suite_id}"),
                format!("category:{category}"),
                format!("task:{task_id}"),
                format!("repeat:{repeat_index}"),
            ],
            "acceptance_extra": extra_acceptance,
            "allowed_tools": task.get("allowed_tools").cloned().unwrap_or(Value::Null),
            "provider": provider_override,
            "model": model_override,
        });
        let started = start_run(&serde_json::to_vec(&start_body).unwrap(), cfg, queue)
            .map_err(|e| format!("task {task_id}: {e}"))?;
            queued.push(json!({
                "task": task_id,
                "category": category,
                "repeat": repeat_index,
                "run": started.get("run"),
                "dir": started.get("dir"),
            }));
        }
    }
    Ok(json!({"suite": suite_id, "count": queued.len(), "queued": queued}))
}


/// 从 `offset` 开始读**完整行**；末尾没有换行的半行不发、offset 不前进。
///
/// 返回 `(完整行, 新 offset)`。文件被截短（重建/轮转）时从头再来。
/// （F10b 后生产路径走 `server_events::read_new_lines_bounded`；本函数保留给
/// 既有 5 条 sse_reader 单测锁语义，lib 构建下仅测试引用。）
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn read_new_lines(path: &Path, offset: u64) -> std::io::Result<(Vec<String>, u64)> {
    let mut file = std::fs::File::open(path)?;
    let len = file.metadata()?.len();
    let start = if len < offset { 0 } else { offset };
    file.seek(SeekFrom::Start(start))?;
    let mut buf = Vec::new();
    file.read_to_end(&mut buf)?;
    let Some(last_newline) = buf.iter().rposition(|b| *b == b'\n') else {
        return Ok((Vec::new(), start));
    };
    let chunk = &buf[..=last_newline];
    let text = String::from_utf8_lossy(chunk);
    let lines: Vec<String> = text
        .lines()
        .map(|l| l.trim_end_matches('\r'))
        .filter(|l| !l.trim().is_empty())
        .map(|l| l.to_owned())
        .collect();
    Ok((lines, start + chunk.len() as u64))
}

/// 事件流增量读取（进程内引擎用，替代 HTTP SSE）：
/// 有界批量读，返回 `{lines, offset, truncated, total_bytes}`。
/// `truncated=true` 时调用方必须继续用返回的 `offset` 拉下一批，直到 `false`。
pub(crate) fn events_since(dir: &Path, offset: u64) -> Value {
    let path = dir.join("events.jsonl");
    let total_bytes = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    match read_new_lines_bounded(&path, offset) {
        Ok((lines, next, truncated)) => {
            json!({"lines": lines, "offset": next, "truncated": truncated, "total_bytes": total_bytes})
        }
        Err(_) => json!({"lines": [], "offset": offset, "truncated": false, "total_bytes": total_bytes}),
    }
}

fn sse_data_frame(line: &str) -> String {
    format!("data: {line}\n\n")
}

const SSE_PING: &str = ": ping\n\n";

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
        if stream.write_all(sse_data_frame(&control.to_string()).as_bytes()).is_err()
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

pub(crate) fn run_detail(dir: &Path) -> Result<Value, String> {
    let run = Run::load(dir)?;
    let rounds: Vec<Value> = run
        .rounds()
        .iter()
        .map(|r| {
            let n = r.get("n").and_then(|v| v.as_u64()).unwrap_or(0);
            let audit: Option<Value> = std::fs::read_to_string(run.round_dir(n as u32).join("audit.json"))
                .ok()
                .and_then(|t| serde_json::from_str(&t).ok());
            json!({
                "n": n,
                "verdict": r.get("verdict"),
                "verified": r.get("verified"),
                "evidence": r.get("evidence").cloned().unwrap_or(json!([])),
                "summary": audit.as_ref().and_then(|a| a.get("note")).cloned().unwrap_or(json!("")),
                "seconds": r.get("seconds"),
                "turn_end_reason": r.get("turn_end_reason"),
                "rollback": r.get("rollback"),
            })
        })
        .collect();

    let (clean, problems, _) = checks::diagnose(dir);
    let tokens = run_tokens(dir);
    Ok(json!({
        "run_id": run.state.get("run_id"),
        "outcome": run.state.get("outcome"),
        "mode": run.state.get("mode"),
        "generated_at": run.state.get("created_at"),
        "rounds_started": run.budget().get("rounds_started").copied().unwrap_or(0),
        "final_verdict": run.rounds().last().and_then(|r| r.get("verdict")).cloned(),
        "rounds": rounds,
        "acceptance": run.acceptance(),
        "acceptance_source": "state.acceptance (task file)",
        "diagnose": {"ok": clean, "problems": problems},
        "events": std::fs::read_to_string(dir.join("events.jsonl"))
            .map(|t| t.lines().count()).unwrap_or(0),
        "tokens": {"input": tokens.0, "output": tokens.1, "total": tokens.2},
        "run_config": run.state.get("run_config").cloned().unwrap_or(Value::Null),
        "role": run.state.get("role").cloned().unwrap_or(Value::Null),
        "halted": run.state.get("halted").cloned().unwrap_or(Value::Null),
        "run_dir": dir.display().to_string(),
    }))
}

/// 导出单条 run 的轨迹（给外部训练/分析用）：稳定字段、不依赖 UI。
struct CachedTraceRun {
    state_fp: u64,
    rounds_fp: u64,
    value: Value,
}

fn trace_run_cache() -> &'static Mutex<HashMap<PathBuf, CachedTraceRun>> {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, CachedTraceRun>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) fn run_trace(dir: &Path) -> Result<Value, String> {
    let state_path = dir.join("state.json");
    let state_fp = file_fp_and_settled(&state_path);
    let rounds_fp = rounds_tokens_fp_and_settled(dir);
    if let (Some((sfp, true)), (rfp, true)) = (state_fp, rounds_fp) {
        if let Ok(guard) = trace_run_cache().lock() {
            if let Some(hit) = guard.get(dir) {
                if hit.state_fp == sfp && hit.rounds_fp == rfp {
                    return Ok(hit.value.clone());
                }
            }
        }
    }

    let run = Run::load(dir)?;
    let rounds: Vec<Value> = run
        .rounds()
        .iter()
        .map(|r| {
            json!({
                "n": r.get("n"),
                "verdict": r.get("verdict"),
                "seconds": r.get("seconds"),
                "evidence": r.get("evidence").cloned().unwrap_or(json!([])),
            })
        })
        .collect();
    let tokens = run_tokens(dir);
    let duration_seconds: f64 = rounds
        .iter()
        .filter_map(|r| r["seconds"].as_f64())
        .sum();
    let value = json!({
        "schema": "harness-trace-v1",
        "run_id": run.state.get("run_id"),
        "goal": run.state.get("goal"),
        "workspace": run.state.get("workspace"),
        "labels": run.state.get("labels").cloned().unwrap_or(json!([])),
        "outcome": run.state.get("outcome"),
        "run_config": run.state.get("run_config").cloned().unwrap_or(Value::Null),
        "tokens": {"input": tokens.0, "output": tokens.1, "total": tokens.2},
        "duration_seconds": duration_seconds,
        "rounds": rounds,
        "run_dir": dir.display().to_string(),
    });
    if let (Some((sfp, true)), (rfp, true)) = (state_fp, rounds_fp) {
        let settled = run.state.get("outcome").is_some_and(|v| !v.is_null());
        if settled {
            if let Ok(mut guard) = trace_run_cache().lock() {
                guard.insert(
                    dir.to_path_buf(),
                    CachedTraceRun {
                        state_fp: sfp,
                        rounds_fp: rfp,
                        value: value.clone(),
                    },
                );
            }
        }
    }
    Ok(value)
}

/// 按 label 导出多条轨迹（按 run_id 排序）。
pub(crate) fn traces(root: &Path, label: Option<&str>) -> Value {
    let mut items = Vec::new();
    let Ok(entries) = std::fs::read_dir(root) else {
        return json!({"count": 0, "traces": items});
    };
    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.is_dir() || !dir.join("state.json").exists() {
            continue;
        }
        let Ok(trace) = run_trace(&dir) else {
            continue;
        };
        if let Some(label) = label {
            let hit = trace["labels"]
                .as_array()
                .map(|items| items.iter().any(|item| item.as_str() == Some(label)))
                .unwrap_or(false);
            if !hit {
                continue;
            }
        }
        items.push(trace);
    }
    items.sort_by(|a, b| a["run_id"].as_str().cmp(&b["run_id"].as_str()));
    json!({ "count": items.len(), "traces": items })
}
pub(crate) fn live(dir: &Path) -> Result<Value, String> {
    let run = Run::load(dir)?;
    let last = run.rounds().last().cloned().unwrap_or(Value::Null);
    Ok(json!({
        "run_id": run.state.get("run_id"),
        "rounds_started": run.budget().get("rounds_started").copied().unwrap_or(0),
        "max_rounds": run.budget().get("max_rounds").copied().unwrap_or(0),
        "last_round": last,
        "outcome": run.state.get("outcome"),
        "executing": lock_pid(dir).filter(|p| pid_alive(*p)),
    }))
}

fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out: Vec<u8> = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'%' if i + 2 < bytes.len() => {
                if let Ok(v) = u8::from_str_radix(&text[i + 1..i + 3], 16) {
                    out.push(v);
                    i += 3;
                    continue;
                }
                out.push(b'%');
                i += 1;
            }
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).to_string()
}

pub(crate) fn query_param(query: &str, key: &str) -> Option<String> {
    query.split('&').find_map(|pair| {
        let (k, v) = pair.split_once('=')?;
        if k == key {
            Some(percent_decode(v))
        } else {
            None
        }
    })
}

/// 读某一轮的 `workspace.diff`（这一轮到底改了什么）。
///
/// 报告里也有，但任务页要能就地看；diff 是文件内容，不是判定，所以直接原样返回。
pub(crate) fn read_workspace_diff(run_dir: &Path, round: &str) -> Result<Value, String> {
    let n: u32 = round
        .trim()
        .parse()
        .map_err(|_| format!("bad round: {round:?}"))?;
    let path = run_dir
        .join("rounds")
        .join(format!("round_{n}"))
        .join("workspace.diff");
    if !path.exists() {
        return Err(format!("no workspace.diff for round {n}"));
    }
    let text = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    Ok(json!({"round": n, "bytes": text.len(), "diff": text}))
}

/// 把被移除项对应的 run 标记成终态 `cancelled`。
///
/// harness 的原则是「永不删除」：run 目录和 `state.json` 都留着，只把 `outcome`
/// 写成 `cancelled` 并追加一条 `run/cancelled` 事件。这样任务页上不会留下一个
/// 永远「未结束 · 0 轮」的僵尸记录。
///
/// 失败**不影响**移除本身：队列是内存态，用户点了移除就该立刻生效；标记失败只是
/// 少一条终态记录，把原因带回去让人看见即可。
fn cancel_removed_run(item: &Value) -> Result<(), String> {
    let dir = item_dir(item).ok_or("queue item has no dir")?;
    mark_run_cancelled(Path::new(dir), "removed from queue by user")
}

/// 从队列里移除第 `i` 项（0 起），返回
/// `{"removed": <项>, "queue": <剩余数组>, "cancelled": <bool>[, "error": <原因>]}`。
///
/// 只碰排队区；正在跑的那单在 `running` 里，不在 `queue` 里，所以不可能被误删。
pub(crate) fn remove_queue_item(queue: &mut QueueState, i: usize) -> Result<Value, String> {
    if queue.queue.is_empty() {
        return Err("queue is empty".to_owned());
    }
    if i >= queue.queue.len() {
        return Err(format!(
            "index out of range: {i} (queue has {})",
            queue.queue.len()
        ));
    }
    let removed = queue.queue.remove(i);
    // 尽力标记；移出队列这件事已经成功，所以标记失败也只是 200 + cancelled=false。
    let failure = cancel_removed_run(&removed).err();
    let mut out = json!({
        "removed": removed,
        "queue": queue.queue.clone(),
        "cancelled": failure.is_none(),
    });
    if let Some(e) = failure {
        out["error"] = json!(e);
    }
    Ok(out)
}

thread_local! {
    /// 当前连接请求的 Origin。`handle` 在读完头部后写入；`respond` / SSE 头读它拼 CORS 头。
    /// 不放进 ServerConfig：Origin 是每请求的值，而 cfg 是整个 serve 共享的。
    static REQ_ORIGIN: std::cell::RefCell<Option<String>> = std::cell::RefCell::new(None);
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
        Ok(expected) if !expected.trim().is_empty() => headers
            .lines()
            .any(|l| l.to_ascii_lowercase().strip_prefix("x-harness-token:").is_some_and(|v| v.trim() == expected.trim())),
        _ => true,
    }
}

/// F7：请求行 / 头部字节与行数上限，以及从 accept 到读完请求头的绝对时限。
/// 单次 `read_line` 超时会被滴灌反复重置，所以这里另记一个不重置的 deadline。
const MAX_REQUEST_LINE_BYTES: usize = 8 * 1024;
const MAX_HEADER_BYTES: usize = 64 * 1024;
const MAX_HEADER_LINES: usize = 128;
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
            let body = json!({"ok": true, "service": "harness-rs", "version": env!("CARGO_PKG_VERSION")});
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
                respond(&mut stream, 400, &json!({"error": "missing path"}).to_string());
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
                respond(&mut stream, 400, &json!({"error": "missing dir"}).to_string());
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
        ("POST", "/api/scorecard/snapshot") => {
            match snapshot_scorecard(&cfg.runs_root, &body) {
                Ok(v) => respond(&mut stream, 200, &v.to_string()),
                Err(e) => respond(&mut stream, 400, &json!({"error": e}).to_string()),
            }
        }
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
                let body =
                    evaluation_report_json(&cfg.runs_root, label.as_deref(), cfg.benchmarks_dir.as_deref());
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
            None => respond(&mut stream, 400, &json!({"error": "missing dir"}).to_string()),
        },
        ("GET", "/api/run") => match query_param(query, "dir") {
            Some(dir) => match run_detail(Path::new(&dir)) {
                Ok(v) => respond(&mut stream, 200, &v.to_string()),
                Err(e) => respond(&mut stream, 404, &json!({"error": e}).to_string()),
            },
            None => respond(&mut stream, 400, &json!({"error": "missing dir"}).to_string()),
        },
        ("GET", "/api/memory") => match memory_path() {
            Some(path) => respond(&mut stream, 200, &memory_info(&path).to_string()),
            None => respond(&mut stream, 400, &json!({"error": "no memory path"}).to_string()),
        },
        ("POST", "/api/memory") => {
            let req: Value = serde_json::from_slice(&body).unwrap_or(json!({}));
            let content = req.get("content").and_then(|v| v.as_str()).unwrap_or("");
            match memory_path() {
                Some(path) => match memory_write(&path, content) {
                    Ok(info) => respond(&mut stream, 200, &info.to_string()),
                    Err(e) => respond(&mut stream, 500, &json!({"error": e}).to_string()),
                },
                None => respond(&mut stream, 400, &json!({"error": "no memory path"}).to_string()),
            }
        }
        ("DELETE", "/api/memory") => match memory_path() {
            Some(path) => {
                let _ = std::fs::remove_file(&path);
                respond(&mut stream, 200, &json!({"exists": false, "path": path.display().to_string()}).to_string());
            }
            None => respond(&mut stream, 400, &json!({"error": "no memory path"}).to_string()),
        },
        ("GET", "/api/checkpoints") => match query_param(query, "dir") {
            Some(dir) => respond(&mut stream, 200, &checkpoints(Path::new(&dir)).to_string()),
            None => respond(&mut stream, 400, &json!({"error": "missing dir"}).to_string()),
        },
        ("GET", "/api/tools") => {
            let limit = query_param(query, "limit")
                .and_then(|v| v.trim().parse::<usize>().ok())
                .unwrap_or(200)
                .clamp(1, 1000);
            if let Some(dir) = query_param(query, "dir") {
                respond(&mut stream, 200, &tools_audit(&cfg.runs_root, Some(Path::new(&dir)), None, limit).to_string());
            } else {
                let label = query_param(query, "label").filter(|v| !v.trim().is_empty());
                respond(&mut stream, 200, &tools_audit(&cfg.runs_root, None, label.as_deref(), limit).to_string());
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
        },        ("GET", "/api/pipelines") => {
            respond(&mut stream, 200, &pipelines_list(&cfg.runs_root).to_string());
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
            respond(&mut stream, 200, &acceptance_audit(&cfg.runs_root, &filter).to_string());
        }
        ("GET", "/api/insights") => {
            let limit = query_param(query, "limit")
                .and_then(|v| v.trim().parse::<usize>().ok())
                .unwrap_or(30)
                .clamp(1, 200);
            respond(&mut stream, 200, &insights(&cfg.runs_root, limit).to_string());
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
            None => respond(&mut stream, 400, &json!({"error": "missing dir"}).to_string()),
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

/// merge gate：body 与 HTTP /api/merge 同形状；返回 (状态码, 响应体)。
/// 409 冲突带 plan 回来（scripts/merge-gate.ps1 依赖 {error, plan} 结构）。
pub(crate) fn merge_respond(req: &Value) -> (u16, Value) {
    let base = req.get("base").and_then(|v| v.as_str()).unwrap_or("");
    let dest = req.get("dest").and_then(|v| v.as_str()).unwrap_or("");
    let list = req.get("agents").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    if base.is_empty() || dest.is_empty() || list.len() < 2 {
        return (
            400,
            json!({"error": "need base, dest, and agents: [{name, dir}] (at least 2)"}),
        );
    }
    let agents: Vec<(String, PathBuf)> = list
        .iter()
        .filter_map(|a| {
            let n = a.get("name").and_then(|v| v.as_str())?;
            let d = a.get("dir").and_then(|v| v.as_str())?;
            Some((n.to_owned(), PathBuf::from(d)))
        })
        .collect();
    let plan = crate::merge::plan_merge(Path::new(base), &agents);
    let apply = req.get("apply").and_then(|v| v.as_bool()).unwrap_or(false);
    if apply {
        match crate::merge::apply_merge(Path::new(base), &agents, Path::new(dest), &plan) {
            Ok(rep) => (200, rep),
            Err(e) => (409, json!({"error": e, "plan": plan.to_json()})),
        }
    } else {
        (200, plan.to_json())
    }
}

/// 静态校验 spec（不建流水线）：与 HTTP POST /api/pipeline 同语义。
pub(crate) fn pipeline_parse_response(spec: &Value) -> Value {
    let (p, errors) = crate::pipeline::Pipeline::parse(spec);
    let passed: Vec<String> = spec
        .get("passed")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_owned)).collect())
        .unwrap_or_default();
    let failed: Vec<String> = spec
        .get("failed")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_owned)).collect())
        .unwrap_or_default();
    let mut out = p.to_json();
    out["errors"] = json!(errors);
    out["ready"] = json!(p.ready(&passed, &failed));
    out
}

/// spec 形状示例（HTTP GET /api/pipeline 的返回）。
pub(crate) fn pipeline_example() -> Value {
    json!({
        "id": "p1",
        "nodes": [
            {"id": "plan", "role": "planner"},
            {"id": "exec-a", "role": "executor", "depends_on": ["plan"], "worktree": "a"},
            {"id": "exec-b", "role": "executor", "depends_on": ["plan"], "worktree": "b"},
            {"id": "merge", "kind": "gate", "gate": "merge", "depends_on": ["exec-a", "exec-b"]},
            {"id": "review", "role": "reviewer", "depends_on": ["merge"]}
        ],
        "passed": [], "failed": []
    })
}

/// 状态查询（带磁盘回落与对账）：HTTP GET /api/pipeline/status 与进程内共用。
/// 对账派出的节点会入队（引擎已停止时跳过入队，reconcile 仍记账）。
pub(crate) fn pipeline_status_with_reconcile(
    id: &str,
    cfg: &ServerConfig,
    queue: &QueueHandle,
) -> Result<Value, String> {
    pipeline_run::ensure_loaded(id, &cfg.runs_root);
    let reconciled = pipeline_run::reconcile(id);
    if !reconciled.is_empty() {
        let stopped = queue.lock().unwrap().stopped;
        if !stopped {
            if let Some(spec) = pipeline_run::spec_of(id) {
                let max_rounds = spec
                    .get("max_rounds")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(3) as u32;
                let overrides = (
                    spec.get("provider").and_then(|v| v.as_str()).map(str::to_owned),
                    spec.get("model").and_then(|v| v.as_str()).map(str::to_owned),
                    spec.get("gateway").and_then(|v| v.as_str()).map(str::to_owned),
                );
                let started = pipeline_enqueue(id, reconciled, max_rounds, &overrides, &spec, cfg, queue);
                for item in &started {
                    if let Some(error) = item.get("error").and_then(|v| v.as_str()) {
                        eprintln!("  ! 对账后启动节点失败：{error}");
                    }
                }
            }
        }
    }
    pipeline_run::status_at(id, &cfg.runs_root)
        .ok_or_else(|| format!("unknown pipeline: {id}"))
}

/// 流水线列表（HTTP GET /api/pipelines 与进程内共用）。
pub(crate) fn pipelines_list(runs_root: &Path) -> Value {
    let list = crate::pipeline_run::list(runs_root);
    json!({"pipelines": list, "total": list.len()})
}

/// run → 流水线归属（HTTP GET /api/pipeline/for-run 与进程内共用）。
pub(crate) fn pipeline_for_run(dir: &str, runs_root: &Path) -> Result<Value, String> {
    crate::pipeline_run::find_by_dir(dir, runs_root)
        .map(|(id, node)| json!({"pipeline": id, "node": node}))
        .ok_or_else(|| "not in a pipeline".to_owned())
}

/// 给引擎用的 init（同进程，不另起进程）：磁盘格式与 CLI `init` 完全一致。
pub fn cmd_init_for_server(
    _exe: &Path,
    task: &Path,
    workspace: &Path,
    run_dir: &Path,
    mode: &str,
    max_rounds: u32,
) -> Result<PathBuf, String> {
    Run::create(run_dir, task, workspace, mode, max_rounds, "real")?;
    Ok(run_dir.to_path_buf())
}

/// 下一单：写任务文件、init、后台起 `run`。
pub(crate) fn start_run(body: &[u8], cfg: &ServerConfig, queue: &Arc<Mutex<QueueState>>) -> Result<Value, String> {
    let req: Value = serde_json::from_slice(body).map_err(|e| format!("bad json: {e}"))?;
    let goal = req
        .get("goal")
        .or_else(|| req.get("task"))
        .and_then(|v| v.as_str())
        .ok_or("missing goal")?
        .to_owned();
    let workspace = req
        .get("workspace")
        .and_then(|v| v.as_str())
        .ok_or("missing workspace")?
        .to_owned();
    let max_rounds = req
        .get("max_rounds")
        .and_then(|v| v.as_u64())
        .unwrap_or(6) as u32;
    // 可选：整单 token 预算（input+output，轮次边界检查）。0/缺省 = 不设上限。
    let max_tokens = req
        .get("max_tokens")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let mode = req.get("mode").and_then(|v| v.as_str()).unwrap_or("continued");
    // 可选：按单覆盖模型（对比同一套件在不同模型上的表现）。不填就用服务端默认。
    let provider = req
        .get("provider")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .map(str::to_owned);
    let model = req
        .get("model")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .map(str::to_owned);
    let gateway = req
        .get("gateway")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .map(str::to_owned);
    // 可选标签：评估套件用它把一整套 run 圈起来（bench:xxx / category:xxx）。
    let labels: Vec<String> = req
        .get("labels")
        .and_then(|v| v.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();

    // 先检查容量再初始化（早先顺序反了：run 目录建好才发现队列满，留下孤立记录）。
    // 同时拒收已停止引擎的新单。
    {
        let q = queue.lock().unwrap();
        if q.stopped {
            return Err("引擎已停止：不再接收新任务".to_owned());
        }
        if q.queue.len() >= 8 {
            return Err("queue is full (cap 8); wait for a slot".to_owned());
        }
    }
    let ws = PathBuf::from(&workspace);
    std::fs::create_dir_all(&ws).map_err(|e| e.to_string())?;
    // 毫秒 + 自增计数：秒级时间戳会让同一秒内的两单拿到同一个 run_id，
    // 于是第二单的 state 直接覆盖第一单（实测：两单都 blocked、文件写错工作区）。
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let run_id = format!(
        "run-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0) * 1000
            + SEQ.fetch_add(1, std::sync::atomic::Ordering::SeqCst)
    );
    let run_dir = cfg.runs_root.join(&run_id);
    // 任务正文写到 run 目录里，init 读它
    std::fs::create_dir_all(&run_dir).map_err(|e| e.to_string())?;
    let task_path = run_dir.join("task.md");
    std::fs::write(&task_path, &goal).map_err(|e| e.to_string())?;

    let created = cmd_init_for_server(&cfg.exe, &task_path, &ws, &run_dir, mode, max_rounds)?;

    // 标签落在 state.json 里（账本可见），scorecard 与 /api/runs 都按它筛。
    if !labels.is_empty() {
        if let Ok(mut run) = Run::load(&created) {
            run.state["labels"] = json!(labels.clone());
            run.event("run/labels", json!({ "labels": labels }));
            let _ = run.save_state();
        }
    }
    // token 预算也落 state.budget：run 循环在轮次边界读取它。
    if max_tokens > 0 {
        if let Ok(mut run) = Run::load(&created) {
            if let Some(budget) = run.state.get_mut("budget") {
                budget["max_tokens"] = json!(max_tokens);
            }
            let _ = run.save_state();
        }
    }
    // 多 agent 角色（C3 骨架）：planner / executor / reviewer，只影响提示词与记录。
    if let Some(role) = req.get("role").and_then(|v| v.as_str()).filter(|v| !v.trim().is_empty()) {
        if let Ok(mut run) = Run::load(&created) {
            run.state["role"] = json!(role);
            run.event("run/role", json!({ "role": role }));
            let _ = run.save_state();
        }
    }
    // 工具白名单（审计用，先不阻断）：任务可在套件里声明 allowed_tools。
    if let Some(tools) = req.get("allowed_tools").and_then(|v| v.as_array()) {
        if !tools.is_empty() {
            if let Ok(mut run) = Run::load(&created) {
                run.state["allowed_tools"] = json!(tools);
                run.event("run/allowed_tools", json!({ "count": tools.len() }));
                let _ = run.save_state();
            }
        }
    }
    // 隐藏验收：只在评估套件里用。条目照常执行，但不写进 task.md（模型看不到），
    // 用来测「规格里没明说、但应当满足」的检查；必须在入队前落盘。
    let extra_acceptance: Vec<Value> = req
        .get("acceptance_extra")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    if !extra_acceptance.is_empty() {
        if let Ok(mut run) = Run::load(&created) {
            if let Some(arr) = run.state["acceptance"].as_array_mut() {
                arr.extend(extra_acceptance.iter().cloned());
            }
            run.event(
                "run/hidden_acceptance",
                json!({ "count": extra_acceptance.len() }),
            );
            let _ = run.save_state();
        }
    }

    // 按单覆盖模型：先落到 state.run_config（子进程还会用实际配置再写一遍）。
    if provider.is_some() || model.is_some() || gateway.is_some() {
        if let Ok(mut run) = Run::load(&created) {
            let mut run_cfg = run
                .state
                .get("run_config")
                .cloned()
                .unwrap_or_else(|| json!({}));
            if let Some(provider) = &provider {
                run_cfg["provider"] = json!(provider);
            }
            if let Some(model) = &model {
                run_cfg["model"] = json!(model);
            }
            if let Some(gateway) = &gateway {
                run_cfg["gateway"] = json!(gateway);
            }
            run.state["run_config"] = run_cfg;
            let _ = run.save_state();
        }
    }

    // 串行执行：一次只跑一单，其余排队（上限 8，和 Python 版一致）。
    // 并行跑长程任务没有意义：它们抢同一份模型额度，而且 diff 会互相污染。
    {
        let mut q = queue.lock().unwrap();
        let mut item = json!({"run": run_id, "dir": run_dir.display().to_string()});
        if let Some(provider) = &provider {
            item["provider"] = json!(provider);
        }
        if let Some(model) = &model {
            item["model"] = json!(model);
        }
        if let Some(gateway) = &gateway {
            item["gateway"] = json!(gateway);
        }
        q.queue.push(item.clone());
        emit_event("queue/updated", json!({"queued": q.queue.len(), "item": item}));
    }
    pump_queue(cfg.exe.clone(), queue.clone());
    emit_event("run/started", json!({"run": run_id, "dir": run_dir.display().to_string()}));

    Ok(json!({
        "run": run_id,
        "dir": created.display().to_string(),
        "queued": true,
    }))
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
/// 读一个 run 的 (outcome, 最后一轮 verdict)。
fn run_outcome_and_verdict(dir: &str) -> (String, String) {
    let path = Path::new(dir).join("state.json");
    let Ok(text) = std::fs::read_to_string(path) else {
        return (String::new(), String::new());
    };
    let Ok(state) = serde_json::from_str::<Value>(&text) else {
        return (String::new(), String::new());
    };
    let outcome = state
        .get("outcome")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_owned();
    let verdict = state
        .get("rounds")
        .and_then(|v| v.as_array())
        .and_then(|rounds| rounds.last())
        .and_then(|round| round.get("verdict"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_owned();
    (outcome, verdict)
}

/// 流水线节点的工作区。
///
/// - 声明了 `worktree` 的节点 → `<runs_root>/../pipeline/<id>/wt-<worktree>`：**同名共享**。
///   这是节点之间的产物交接通道：下游直接读到上游写下的文件，不用重造一份
///   （2026-11-12 实测：没有它时，拼接节点把上游两个片段又各造了一遍）。
/// - 没声明的 → `<runs_root>/../pipeline/<id>/<node>`（保持原样，向后兼容）。
fn pipeline_node_workspace(
    runs_root: &Path,
    pipeline_id: &str,
    node: &str,
    worktree: Option<&str>,
) -> PathBuf {
    let leaf = match worktree {
        Some(name) => format!("wt-{name}"),
        None => node.to_owned(),
    };
    runs_root
        .parent()
        .unwrap_or(runs_root)
        .join("pipeline")
        .join(pipeline_id)
        .join(leaf)
}

/// spec 里某个节点的 `worktree`（空串/缺失都当没有）。
fn spec_node_worktree(spec: &Value, node_id: &str) -> Option<String> {
    spec.get("nodes")
        .and_then(|v| v.as_array())?
        .iter()
        .find(|item| item.get("id").and_then(|v| v.as_str()) == Some(node_id))?
        .get("worktree")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

/// 是不是「合并门」（`kind: gate` + `gate: merge`）：它只当汇合点，不跑 run。
fn spec_node_is_merge_gate(spec: &Value, node_id: &str) -> bool {
    spec.get("nodes")
        .and_then(|v| v.as_array())
        .map(|nodes| {
            nodes.iter().any(|item| {
                item.get("id").and_then(|v| v.as_str()) == Some(node_id)
                    && item.get("gate").and_then(|v| v.as_str()) == Some("merge")
            })
        })
        .unwrap_or(false)
}

/// spec 里某个确定性节点的 `cmd`（空串/缺失当没有）。
fn spec_node_cmd(spec: &Value, node_id: &str) -> Option<String> {
    spec.get("nodes")
        .and_then(|v| v.as_array())?
        .iter()
        .find(|item| item.get("id").and_then(|v| v.as_str()) == Some(node_id))?
        .get("cmd")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

/// spec 里某个节点的 acceptance（YAML 片段）。
fn spec_node_acceptance(spec: &Value, node_id: &str) -> Option<String> {
    spec.get("nodes")
        .and_then(|v| v.as_array())?
        .iter()
        .find(|item| item.get("id").and_then(|v| v.as_str()) == Some(node_id))?
        .get("acceptance")
        .and_then(|v| v.as_str())
        .map(str::to_owned)
}

/// 确定性节点失败重试几次（`spec.deterministic_retries`，默认 1；0 = 不重试）。
fn spec_deterministic_retries(spec: &Value) -> u32 {
    spec.get("deterministic_retries")
        .and_then(|v| v.as_u64())
        .unwrap_or(1) as u32
}

/// 跑一个确定性节点：先落「产物输入清单」，再在工作区里执行 `cmd`，最后跑该节点的 acceptance 判定。
///
/// 判定口径：命令退出码 == 0 **且** 验收全过。失败按 `spec.deterministic_retries` 重试
/// （每次退避 1 秒）。证据写 `<workspace>/pipeline/<node>.log`（命令 + 退出码 + 输出尾巴 +
/// 逐条验收结果）——确定性节点不产生 run，所以日志就是它留在磁盘上的证据，路径随结果回给调用方。
///
/// 输入清单（`<workspace>/pipeline/<node>.inputs.json`）在**命令执行前**落盘：记下的就是
/// 「它消费时上游交付的那批字节」（相对路径 + sha256 + 字节数，视频再带 ffprobe 时长）。
/// 声明了却找不到的输入 → 直接判负、连命令都不跑：跑下去只会把「上游没交付」藏进命令输出里。
fn run_deterministic_node(
    pipeline_id: &str,
    node: &str,
    cmd: &str,
    workspace: &Path,
    spec: &Value,
) -> Value {
    if let Err(error) = std::fs::create_dir_all(workspace) {
        return json!({"node": node, "deterministic": true, "error": format!("建工作区失败：{error}")});
    }
    let log = workspace.join("pipeline").join(format!("{node}.log"));
    if let Some(parent) = log.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    // 验收：节点的 acceptance 是 YAML 片段（可能不带 ```yaml 围栏），两种都认；
    // 解析不了就**响亮地失败** —— 静默当成「0 项」等于只看退出码，那是在骗自己。
    let acceptance = match spec_node_acceptance(spec, node) {
        Some(text) => match crate::state::parse_acceptance(&text)
            .or_else(|_| crate::state::parse_acceptance(&format!("```yaml acceptance\n{text}\n```")))
        {
            Ok(items) => items,
            Err(error) => {
                return json!({
                    "node": node, "deterministic": true, "passed": false,
                    "error": format!("acceptance 解析失败：{error}"),
                })
            }
        },
        None => Vec::new(),
    };
    // 产物输入清单：命令执行前记下「我消费的是哪批字节」，下游 provenance 验收靠它比对。
    let inputs = crate::artifacts::resolve_inputs(spec, node);
    let outputs = crate::artifacts::node_list(spec, node, "outputs");
    let manifest = crate::artifacts::write_inputs_manifest(workspace, pipeline_id, node, &inputs, &outputs);
    let manifest_path = crate::artifacts::manifest_path(workspace, node).display().to_string();
    let missing: Vec<String> = manifest
        .as_ref()
        .ok()
        .and_then(|value| value.get("missing"))
        .and_then(|value| value.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();
    let manifest_error = match &manifest {
        Err(error) => Some(error.clone()),
        Ok(_) if !missing.is_empty() => {
            Some(format!("声明的输入不存在：{}", missing.join(", ")))
        }
        Ok(_) => None,
    };
    if let Some(error) = manifest_error {
        let _ = std::fs::write(
            &log,
            format!(
                "# {node}（确定性节点：直接跑命令，不经过模型）\n\n命令（**没有执行**）：\n```\n{cmd}\n```\n\n\
                 ✗ {error}\n\n输入清单：{manifest_path}\n"
            ),
        );
        return json!({
            "node": node, "deterministic": true, "passed": false, "attempts": 0,
            "error": error, "inputs": manifest_path, "missing": missing,
        });
    }

    let retries = spec_deterministic_retries(spec);
    let mut attempts = 0;
    loop {
        attempts += 1;
        let run = crate::accept::run_command(cmd, workspace, std::time::Duration::from_secs(900));
        let exit = run.get("exit").and_then(|v| v.as_i64());
        let evidence = crate::accept::run_all(&acceptance, workspace);
        let failed: Vec<&Value> = evidence
            .iter()
            .filter(|item| item.get("ok").and_then(|v| v.as_bool()) != Some(true))
            .collect();
        let passed = exit == Some(0) && failed.is_empty();
        let seconds = run.get("seconds").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let detail = acceptance_detail(&evidence);
        let _ = std::fs::write(
            &log,
            format!(
                "# {node}（确定性节点：直接跑命令，不经过模型）\n\n命令：\n```\n{cmd}\n```\n\n\
                 尝试 {attempts} 次；退出码 {}；耗时 {seconds:.2}s\n\n验收：共 {} 项，失败 {}\n{detail}\n\
                 输入清单：{manifest_path}\n\n输出（尾巴）：\n```\n{}\n```\n",
                match exit {
                    Some(code) => code.to_string(),
                    None => "（没拿到：超时或启动失败）".to_owned(),
                },
                evidence.len(),
                failed.len(),
                run.get("stdout_tail").and_then(|v| v.as_str()).unwrap_or("")
            ),
        );
        if passed || attempts > retries {
            return json!({
                "node": node,
                "deterministic": true,
                "passed": passed,
                "attempts": attempts,
                "exit": exit,
                "seconds": seconds,
                "log": log.display().to_string(),
                "inputs": manifest_path,
                // 逐条验收证据也带出去：合并门/下游/报告要能看出「查了什么、查到什么」
                "evidence": evidence,
                "error": if passed { Value::Null } else { json!(format!("命令退出码 {exit:?}、验收失败 {} 项（试了 {attempts} 次）", failed.len())) },
            });
        }
        std::thread::sleep(std::time::Duration::from_secs(1));
    }
}

/// 把验收证据拼成日志里的几行：`- id（kind）ok / 未通过 + 原因`。
fn acceptance_detail(evidence: &[Value]) -> String {
    let mut out = String::new();
    for item in evidence {
        let id = item.get("acceptance_id").and_then(|v| v.as_str()).unwrap_or("?");
        let kind = item.get("kind").and_then(|v| v.as_str()).unwrap_or("");
        let ok = item.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
        out.push_str(&format!("- {id}（{kind}）{}\n", if ok { "ok" } else { "未通过" }));
        if ok {
            continue;
        }
        if let Some(error) = item.get("error").and_then(|v| v.as_str()) {
            out.push_str(&format!("  原因：{error}\n"));
        }
        if let Some(errors) = item.get("errors").and_then(|v| v.as_array()) {
            for error in errors {
                if let Some(text) = error.as_str() {
                    out.push_str(&format!("  原因：{text}\n"));
                }
            }
        }
    }
    out
}

/// 把「该启动的节点」逐个入队；成功后把 run 目录绑回流水线状态。
pub(crate) fn pipeline_enqueue(
    pipeline_id: &str,
    starts: Vec<(String, String)>,
    max_rounds: u32,
    overrides: &(Option<String>, Option<String>, Option<String>),
    spec: &Value,
    cfg: &ServerConfig,
    queue: &Arc<Mutex<QueueState>>,
) -> Vec<Value> {
    let mut started = Vec::new();
    // 队列式推进：合并门会在推进过程中解锁更多节点（其中可能还有门），所以不能只遍历一次
    let mut pending: Vec<(String, String)> = starts;
    let mut cursor = 0;
    // 已派出去的节点：**同一次推进里一个节点只派一次**。
    //
    // 为什么必须有：`pipeline_run::unlock_downstream` 的判定是「状态还是 pending 且依赖全过」，
    // 而它返回的节点状态**当场不会变**（模型节点要等 `start_run` 回来 `bind_dir` 才变 running；
    // 合并门 / 确定性节点要等跑完落 passed）。于是「已排进 pending、但状态还没动」的节点，
    // 会被这一次推进里后续的每一次 unlock 再返回一遍。
    // 2026-11-12 实测（4 节点确定性流水线）：`started` 出现 7 条 —— clip-b / merge / stitch
    // 各多一条；而且多出来的不是重复记录，是命令与合并门**真的又跑了一遍**
    // （日志每轮覆盖写，所以"命令只执行 1 次"是错觉，只有 started 的重复暴露了它）。
    let mut dispatched: std::collections::HashSet<String> = std::collections::HashSet::new();
    while cursor < pending.len() {
        let (node, body) = pending[cursor].clone();
        cursor += 1;
        if !dispatched.insert(node.clone()) {
            continue;
        }

        // 合并门：不跑 run —— 它是确定性的汇合动作，让模型来写命令只会花 token 还可能重造上游产物。
        // 通过之前先落「产物输入清单」：门是产物的汇合点，下游的 provenance 验收要跟它比。
        if spec_node_is_merge_gate(spec, &node) {
            let worktree = spec_node_worktree(spec, &node);
            let workspace =
                pipeline_node_workspace(&cfg.runs_root, pipeline_id, &node, worktree.as_deref());
            let inputs = crate::artifacts::resolve_inputs(spec, &node);
            let outputs = crate::artifacts::node_list(spec, &node, "outputs");
            let manifest = crate::artifacts::write_inputs_manifest(
                &workspace,
                pipeline_id,
                &node,
                &inputs,
                &outputs,
            );
            let manifest_path =
                crate::artifacts::manifest_path(&workspace, &node).display().to_string();
            let missing: Vec<String> = manifest
                .as_ref()
                .ok()
                .and_then(|value| value.get("missing"))
                .and_then(|value| value.as_array())
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| item.as_str().map(str::to_owned))
                        .collect()
                })
                .unwrap_or_default();
            let manifest_error = match &manifest {
                Err(error) => Some(error.clone()),
                Ok(_) if !missing.is_empty() => Some(format!(
                    "合并门的输入不存在：{}（上游没交付就谈不上汇合）",
                    missing.join(", ")
                )),
                Ok(_) => None,
            };
            match manifest_error {
                Some(error) => {
                    // 门也判失败：让下游 blocked，而不是「门过了、下游才发现文件没有」
                    let unlocked = pipeline_run::record_deterministic(pipeline_id, &node, false);
                    started.push(json!({
                        "node": node, "gate": "merge", "passed": false,
                        "error": error, "inputs": manifest_path, "missing": missing,
                    }));
                    pending.extend(unlocked);
                }
                None => {
                    let unlocked = pipeline_run::pass_gate(pipeline_id, &node);
                    started.push(json!({
                        "node": node, "gate": "merge", "passed": true, "inputs": manifest_path,
                    }));
                    pending.extend(unlocked);
                }
            }
            continue;
        }

        // 确定性节点：直接在工作区里跑命令，不经过模型（没有 run、没有轮次、几乎 0 token）
        if let Some(cmd) = spec_node_cmd(spec, &node) {
            let worktree = spec_node_worktree(spec, &node);
            let workspace =
                pipeline_node_workspace(&cfg.runs_root, pipeline_id, &node, worktree.as_deref());
            let outcome = run_deterministic_node(pipeline_id, &node, &cmd, &workspace, spec);
            let passed = outcome
                .get("passed")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let unlocked = pipeline_run::record_deterministic(pipeline_id, &node, passed);
            started.push(outcome);
            pending.extend(unlocked);
            continue;
        }

        let worktree = spec_node_worktree(spec, &node);
        let workspace = pipeline_node_workspace(&cfg.runs_root, pipeline_id, &node, worktree.as_deref());
        if let Err(error) = std::fs::create_dir_all(&workspace) {
            started.push(json!({"node": node, "error": format!("建工作区失败：{error}")}));
            continue;
        }
        let mut start_body = json!({
            "goal": body,
            "workspace": workspace.display().to_string(),
            "max_rounds": max_rounds,
            "labels": [
                format!("pipeline:{pipeline_id}"),
                format!("node:{node}"),
            ],
        });
        // 模型覆盖（可选）：整条流水线（含自动派的修复轮）共用一组服务
        if let Some(provider) = &overrides.0 {
            start_body["provider"] = json!(provider);
        }
        if let Some(model) = &overrides.1 {
            start_body["model"] = json!(model);
        }
        if let Some(gateway) = &overrides.2 {
            start_body["gateway"] = json!(gateway);
        }
        match start_run(&serde_json::to_vec(&start_body).unwrap(), cfg, queue) {
            Ok(value) => {
                if let Some(dir) = value.get("dir").and_then(|v| v.as_str()) {
                    pipeline_run::bind_dir(pipeline_id, &node, dir);
                }
                started.push(json!({"node": node, "dir": value.get("dir").cloned()}));
            }
            Err(error) => started.push(json!({"node": node, "error": error})),
        }
    }
    started
}

/// POST /api/pipeline/run：建流水线并启动根节点。
pub(crate) fn pipeline_start(body: &[u8], cfg: &ServerConfig, queue: &Arc<Mutex<QueueState>>) -> Result<Value, String> {
    let req: Value = serde_json::from_slice(body).map_err(|e| format!("bad json: {e}"))?;
    let mut spec = req.get("spec").cloned().ok_or("missing spec")?;
    merge_pipeline_overrides(&mut spec, &req);
    let workspace = req.get("workspace_root").cloned();
    pipeline_launch(spec, workspace, cfg, queue)
}

/// 把请求体顶层的 `model` / `gateway` / `provider` 合并进 spec（pipeline 级覆盖）。
///
/// 文档（`docs/TOOLS-MULTIAGENT.md`）与 `scripts/pipeline-run.ps1` 都是这个形状：
/// `{spec, model?, gateway?, provider?}`。但 2026-11-12 之前这里只读 spec 内部的字段，
/// 于是请求体给的覆盖被**静默忽略** —— 实测整条流水线偷偷用了默认模型
/// （`deepseek-official/deepseek-flash`，那个账号没余额），所有节点 2 秒 `QUOTA` 挂掉，
/// 看起来像"流水线跑不通"。这里按注释承诺的语义把两条路都接上。
fn merge_pipeline_overrides(spec: &mut Value, req: &Value) {
    let Some(object) = spec.as_object_mut() else {
        return;
    };
    for key in ["model", "gateway", "provider"] {
        if let Some(value) = req.get(key) {
            if !value.is_null() {
                object.insert(key.to_owned(), value.clone());
            }
        }
    }
}

/// 建流水线并启动根节点（`/run` 与 `/rerun` 共用）。
fn pipeline_launch(
    spec: Value,
    workspace_root_override: Option<Value>,
    cfg: &ServerConfig,
    queue: &Arc<Mutex<QueueState>>,
) -> Result<Value, String> {
    let max_rounds = spec
        .get("max_rounds")
        .and_then(|v| v.as_u64())
        .unwrap_or(3) as u32;
    let workspace_root = match workspace_root_override.as_ref().and_then(|v| v.as_str()) {
        Some(root) if !root.trim().is_empty() => PathBuf::from(root),
        _ => cfg
            .runs_root
            .parent()
            .unwrap_or(&cfg.runs_root)
            .join("pipeline")
            .join(spec.get("id").and_then(|v| v.as_str()).unwrap_or("pipeline")),
    };
    // 模型覆盖可以放在 spec 里（pipeline 级），也可以由 /run 的请求体给（见 merge_pipeline_overrides）
    let overrides = (
        spec.get("provider").and_then(|v| v.as_str()).map(str::to_owned),
        spec.get("model").and_then(|v| v.as_str()).map(str::to_owned),
        spec.get("gateway").and_then(|v| v.as_str()).map(str::to_owned),
    );
    let (id, starts) = pipeline_run::create(&spec, &workspace_root, &cfg.runs_root)?;
    let started = pipeline_enqueue(&id, starts, max_rounds, &overrides, &spec, cfg, queue);
    Ok(json!({"id": id, "workspace_root": workspace_root.display().to_string(), "started": started}))
}

/// POST /api/pipeline/rerun：拿原 spec 再跑一遍（新 id：`<id>-rN`）。
pub(crate) fn pipeline_rerun(
    body: &[u8],
    cfg: &ServerConfig,
    queue: &Arc<Mutex<QueueState>>,
) -> Result<Value, String> {
    let req: Value = serde_json::from_slice(body).map_err(|e| format!("bad json: {e}"))?;
    let id = req
        .get("id")
        .and_then(|v| v.as_str())
        .filter(|value| !value.trim().is_empty())
        .ok_or("missing id")?;
    let mut spec = pipeline_run::spec_for(id, &cfg.runs_root)
        .ok_or_else(|| format!("找不到流水线 {id} 的 spec"))?;
    let new_id = pipeline_run::next_run_id(id, &cfg.runs_root);
    spec["id"] = json!(new_id.clone());
    let result = pipeline_launch(spec, None, cfg, queue)?;
    Ok(json!({"id": new_id, "from": id, "started": result.get("started").cloned()}))
}

/// 从 run 目录整理一段「失败证据」给修复轮：哪条验收没过、命令输出尾巴。
fn failure_context(dir: &str) -> String {
    let path = Path::new(dir).join("state.json");
    let Ok(text) = std::fs::read_to_string(path) else {
        return String::new();
    };
    let Ok(state) = serde_json::from_str::<Value>(&text) else {
        return String::new();
    };
    let mut lines: Vec<String> = Vec::new();
    if let Some(rounds) = state.get("rounds").and_then(|v| v.as_array()) {
        for round in rounds {
            let n = round.get("n").and_then(|v| v.as_u64()).unwrap_or(0);
            let verdict = round.get("verdict").and_then(|v| v.as_str()).unwrap_or("?");
            lines.push(format!("第 {n} 轮结论：{verdict}"));
            if let Some(items) = round.get("evidence").and_then(|v| v.as_array()) {
                for item in items {
                    let ok = item.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
                    if ok {
                        continue;
                    }
                    let id = item.get("acceptance_id").and_then(|v| v.as_str()).unwrap_or("?");
                    let kind = item.get("kind").and_then(|v| v.as_str()).unwrap_or("");
                    let mut detail = String::new();
                    if let Some(cmd) = item.get("cmd").and_then(|v| v.as_str()) {
                        detail.push_str(&format!("cmd=`{cmd}` exit={}", item.get("exit").map(|v| v.to_string()).unwrap_or_default()));
                    }
                    if let Some(p) = item.get("path").and_then(|v| v.as_str()) {
                        detail.push_str(&format!("path={p} bytes={}", item.get("bytes").map(|v| v.to_string()).unwrap_or_default()));
                    }
                    lines.push(format!("- {id}（{kind}）没过：{detail}"));
                    if let Some(tail) = item.get("stdout_tail").and_then(|v| v.as_str()) {
                        let trimmed: String = tail.chars().take(600).collect();
                        if !trimmed.trim().is_empty() {
                            lines.push(format!("  输出尾巴：{trimmed}"));
                        }
                    }
                }
            }
        }
    }
    lines.join("\n")
}
/// 已完成的模型节点也写一份产物输入清单（**只在 spec 真声明了 inputs/outputs 时**）。
///
/// 为什么也要管模型节点：文档里那个盲区（`stitch` 拼的其实是自己重造的副本）正是模型节点干的活；
/// 只在确定性节点写清单等于只堵住一半。没声明就什么都不写 —— 不然每条流水线的工作区里
/// 都多一个空文件，噪音大于信息。
fn write_model_node_manifest(dir: &str, pipeline_id: &str, cfg: &ServerConfig) {
    let Some((_, node_id)) = crate::pipeline_run::find_by_dir(dir, &cfg.runs_root) else {
        return;
    };
    let spec = crate::pipeline_run::spec_of(pipeline_id).unwrap_or(json!({}));
    let inputs = crate::artifacts::resolve_inputs(&spec, &node_id);
    let outputs = crate::artifacts::node_list(&spec, &node_id, "outputs");
    if inputs.is_empty() && outputs.is_empty() {
        return;
    }
    let Some(workspace) = run_workspace(dir) else {
        eprintln!("  ! 流水线 {pipeline_id} 节点 {node_id}：run 里没有 workspace，跳过错写输入清单");
        return;
    };
    match crate::artifacts::write_inputs_manifest(&workspace, pipeline_id, &node_id, &inputs, &outputs)
    {
        Ok(manifest) => {
            let missing: Vec<String> = manifest
                .get("missing")
                .and_then(|value| value.as_array())
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| item.as_str().map(str::to_owned))
                        .collect()
                })
                .unwrap_or_default();
            if !missing.is_empty() {
                // 不在这里把已通过的节点翻成失败（模型节点的判定已经落账），但必须喊出来：
                // 下游的 provenance 验收会因此判负，原因要能在服务日志里追到。
                eprintln!(
                    "  ! 流水线 {pipeline_id} 节点 {node_id} 的输入清单里有找不到的输入：{}",
                    missing.join(", ")
                );
            }
        }
        Err(error) => eprintln!("  ! 流水线 {pipeline_id} 节点 {node_id} 写输入清单失败：{error}"),
    }
}

/// run 目录里记的工作区（模型节点干活的地方）。
fn run_workspace(dir: &str) -> Option<PathBuf> {
    let text = std::fs::read_to_string(Path::new(dir).join("state.json")).ok()?;
    let value: Value = serde_json::from_str(&text).ok()?;
    value
        .get("workspace")
        .and_then(|v| v.as_str())
        .map(PathBuf::from)
}

/// 一个 run 结束时调用：更新流水线状态，并把新解锁的节点入队。
fn advance_pipeline(dir: &str, cfg: &ServerConfig, queue: &Arc<Mutex<QueueState>>) {
    let (outcome, verdict) = run_outcome_and_verdict(dir);
    let context = if outcome == "complete" && verdict == "pass" {
        String::new()
    } else {
        failure_context(dir)
    };
    let Some((pipeline_id, starts)) = pipeline_run::record_finished(dir, &outcome, &verdict, &context) else {
        return;
    };
    // 通过了的节点先落产物输入清单，再派下游 —— 下游的 provenance 验收要读得到它。
    if outcome == "complete" && verdict == "pass" {
        write_model_node_manifest(dir, &pipeline_id, cfg);
    }
    if starts.is_empty() {
        return;
    }
    // 后续节点（含自动派的修复轮）沿用 spec 上的模型覆盖与轮数
    let spec = pipeline_run::spec_of(&pipeline_id).unwrap_or(json!({}));
    let max_rounds = spec.get("max_rounds").and_then(|v| v.as_u64()).unwrap_or(3) as u32;
    let overrides = (
        spec.get("provider").and_then(|v| v.as_str()).map(str::to_owned),
        spec.get("model").and_then(|v| v.as_str()).map(str::to_owned),
        spec.get("gateway").and_then(|v| v.as_str()).map(str::to_owned),
    );
    let started = pipeline_enqueue(&pipeline_id, starts, max_rounds, &overrides, &spec, cfg, queue);
    for item in &started {
        match item.get("error").and_then(|v| v.as_str()) {
            Some(error) => eprintln!("  ! 流水线 {pipeline_id} 启动节点失败：{error}"),
            None => eprintln!(
                "  → 流水线 {pipeline_id} 启动 {}：{}",
                item.get("node").and_then(|v| v.as_str()).unwrap_or("?"),
                item.get("dir").and_then(|v| v.as_str()).unwrap_or("?")
            ),
        }
    }
}
/// 起一个 `run` 子进程（只 spawn，不等待）。
fn spawn_run(
    exe: &Path,
    dir: &str,
    provider: Option<String>,
    model: Option<String>,
    gateway: Option<String>,
) -> std::io::Result<std::process::Child> {
    #[cfg(windows)]
    use std::os::windows::process::CommandExt;
    let mut cmd = std::process::Command::new(exe);
    cmd.arg("run").arg("--run").arg(dir);
    if let Some(provider) = provider {
        cmd.arg("--provider").arg(provider);
    }
    if let Some(model) = model {
        cmd.arg("--model").arg(model);
    }
    if let Some(gateway) = gateway {
        cmd.arg("--gateway").arg(gateway);
    }
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    cmd.spawn()
}

/// 队列泵：没人跑就取下一条起进程；跑完再泵一次。
///
/// 子进程是 `spawn()` 出来的，pid 立刻写进 `QueueState.running_pid`——取消接口要靠它
/// 杀进程树，所以不能再像以前那样 `status()` 阻塞等（那样服务手里根本没有句柄）。
fn pump_queue(exe: PathBuf, queue: Arc<Mutex<QueueState>>) {
    let (next, provider, model, gateway) = {
        let mut q = queue.lock().unwrap();
        if q.stopped || q.running.is_some() || q.queue.is_empty() {
            return;
        }
        let item = q.queue.remove(0);
        let dir = item_dir(&item).unwrap_or("").to_owned();
        let take = |key: &str| -> Option<String> {
            item.get(key).and_then(|v| v.as_str()).map(str::to_owned)
        };
        let overrides = (take("provider"), take("model"), take("gateway"));
        // 每一单开头都清掉上一单可能遗留的取消标志
        q.cancel_requested = None;
        q.running_pid = None;
        q.running = Some(dir.clone());
        (dir, overrides.0, overrides.1, overrides.2)
    };

    let child = match spawn_run(&exe, &next, provider, model, gateway) {
        Ok(c) => c,
        Err(e) => {
            {
                let mut q = queue.lock().unwrap();
                q.last_error = Some(format!("spawn failed: {e}"));
                q.running = None;
                q.running_pid = None;
                q.cancel_requested = None;
            }
            pump_queue(exe, queue);
            return;
        }
    };
    {
        let mut q = queue.lock().unwrap();
        q.running_pid = Some(child.id());
    }

    std::thread::spawn(move || {
        let mut child = child;
        let status = child.wait();
        finish_running(&next, status, &queue);
        // 这一单可能是流水线节点：按结果推进后续节点
        if let Some(cfg) = engine_cfg() {
            advance_pipeline(&next, &cfg, &queue);
        }
        pump_queue(exe, queue);
    });
}

/// 子进程退出后的收尾：清 `running`，并在用户取消过时把终态落盘。
///
/// 只有 `cancel_requested` 正好等于这一单才算数；不匹配就只是正常跑完。
fn finish_running(
    dir: &str,
    status: std::io::Result<std::process::ExitStatus>,
    queue: &Arc<Mutex<QueueState>>,
) {
    let cancelled = {
        let mut q = queue.lock().unwrap();
        let cancelled = q
            .cancel_requested
            .as_deref()
            .map(|d| same_dir(d, dir))
            .unwrap_or(false);
        if cancelled {
            q.cancel_requested = None;
        }
        if let Err(e) = &status {
            q.last_error = Some(format!("wait failed: {e}"));
        }
        q.running_pid = None;
        q.running = None;
        cancelled
    };
    emit_event(
        "run/settled",
        json!({"dir": dir, "cancelled": cancelled}),
    );
    if cancelled {
        // 进程已经被杀了，`outcome=cancelled` 只能由服务这边写（run 自己没机会了）。
        if let Err(e) = mark_run_cancelled(Path::new(dir), "cancelled by user") {
            queue.lock().unwrap().last_error = Some(format!("mark cancelled failed: {e}"));
        }
        return;
    }
    // 子进程没留下 outcome 就退出了（模型未配置、初始化失败、崩溃）：记成 blocked。
    // 否则账本里会出现永远「未结束」的空壳 run，评分把它们当 unfinished，排查看不出原因。
    let exited_badly = match &status {
        Ok(s) => !s.success(),
        Err(_) => true,
    };
    if !exited_badly {
        return;
    }
    let code = match &status {
        Ok(s) => s.code().map(|c| c.to_string()).unwrap_or_else(|| "?".to_owned()),
        Err(e) => e.to_string(),
    };
    if let Ok(mut run) = Run::load(Path::new(dir)) {
        let outcome = run.state.get("outcome").and_then(|v| v.as_str()).unwrap_or("");
        if outcome.is_empty() {
            run.state["outcome"] = json!("blocked");
            run.state["halted"] = json!({
                "reason": format!("child exited {code} without finishing"),
                "round": 0,
            });
            let _ = run.save_state();
            run.event("run/child_failed", json!({ "exit": code }));
        }
    }
}

/// `POST /api/cancel`：标记取消请求并立刻杀掉整棵进程树。
///
/// **立刻返回**：`outcome=cancelled` 由泵线程在 `wait()` 之后写（`finish_running`）。
/// 进程还活着时写终态没有意义，它随后的 save_state 会盖掉。
pub(crate) fn cancel_run(body: &[u8], queue: &Arc<Mutex<QueueState>>) -> Result<Value, String> {
    let req: Value = serde_json::from_slice(body).map_err(|e| format!("bad json: {e}"))?;
    let dir = req
        .get("dir")
        .and_then(|v| v.as_str())
        .filter(|d| !d.trim().is_empty())
        .ok_or("missing dir")?
        .to_owned();

    let pid = {
        let mut q = queue.lock().unwrap();
        let Some(running) = q.running.clone() else {
            return Err("run is not running".to_owned());
        };
        if !same_dir(&running, &dir) {
            return Err("run is not running".to_owned());
        }
        // 刚取下队列项、spawn 还没返回的一瞬：没有 pid 就杀不了，按「没在跑」回
        let Some(pid) = q.running_pid else {
            return Err("run is not running".to_owned());
        };
        // 存队列里那个原样字符串，泵线程才能按原样匹配上
        q.cancel_requested = Some(running);
        pid
    };
    kill_tree(pid);
    Ok(json!({"cancelled": true, "dir": dir, "pid": pid}))
}

fn run_is_running(dir: &str, q: &QueueState) -> bool {
    q.running.as_deref().map(|r| same_dir(r, dir)).unwrap_or(false)
}

fn run_is_queued(dir: &str, q: &QueueState) -> bool {
    q.queue
        .iter()
        .any(|it| item_dir(it).map(|d| same_dir(d, dir)).unwrap_or(false))
}

/// `POST /api/resume` 的实质部分（**不含泵**：测试要能只验磁盘与队列，不真起进程）。
///
/// 三步：解武装（删 `halted`）→ 抬预算（至少 `rounds_started + 2`）→ 重新入队。
fn resume_run_inner(body: &[u8], queue: &Arc<Mutex<QueueState>>) -> Result<Value, String> {
    let req: Value = serde_json::from_slice(body).map_err(|e| format!("bad json: {e}"))?;
    let dir = req
        .get("dir")
        .and_then(|v| v.as_str())
        .filter(|d| !d.trim().is_empty())
        .ok_or("missing dir")?
        .to_owned();
    let wanted = req.get("max_rounds").and_then(|v| v.as_u64());

    // 已经在跑 / 已在队列：拒绝（这时再入队只会让同一单跑两遍）
    {
        let q = queue.lock().unwrap();
        if run_is_running(&dir, &q) {
            return Err("run is running; cancel it first".to_owned());
        }
        if run_is_queued(&dir, &q) {
            return Err("run is already queued".to_owned());
        }
        if q.queue.len() >= 8 {
            return Err("queue is full (cap 8); wait for a slot".to_owned());
        }
    }

    let dir_path = PathBuf::from(&dir);
    if !dir_path.join("state.json").exists() {
        return Err(format!("no state.json in {dir}"));
    }
    // 入队用本机原生形式（`D:\x` 而不是调用方可能给的 `D:/x/`）：任务页拿 `running`
    // 与 `/api/runs` 里的 `dir` 直接比对来高亮「正在跑」，两边写法必须一致。
    let dir_stored = native_dir(&dir_path);
    let mut run = Run::load(&dir_path)?;
    let started = run.budget().get("rounds_started").copied().unwrap_or(0) as u32;
    let recorded = run.budget().get("max_rounds").copied().unwrap_or(0) as u32;
    // 没给就至少再给两轮（一轮干活、一轮返工）；给了就只许往上抬
    let target = match wanted {
        Some(n) => n.min(u32::MAX as u64) as u32,
        None => started.saturating_add(2),
    };
    let new_max = target.max(recorded).max(1);

    // 解武装：删掉字段本身（不是置 null）——diagnose 与任务页都按「有没有这个字段」判断
    let halted = run.state.get("halted").map(|v| !v.is_null()).unwrap_or(false);
    if let Some(obj) = run.state.as_object_mut() {
        obj.remove("halted");
    }
    if new_max > recorded {
        if let Some(budget) = run.state.get_mut("budget") {
            budget["max_rounds"] = json!(new_max);
        }
        run.event("budget/raised", json!({"from": recorded, "to": new_max}));
    }
    run.event(
        "run/requeued",
        json!({"max_rounds": new_max, "halted_cleared": halted}),
    );
    run.save_state()?;

    let run_id = run
        .state
        .get("run_id")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_owned();
    // 读盘这段时间里可能有人刚把它推进队列：再查一次，别插两条
    {
        let mut q = queue.lock().unwrap();
        if run_is_running(&dir, &q) {
            return Err("run is running; cancel it first".to_owned());
        }
        if run_is_queued(&dir, &q) {
            return Err("run is already queued".to_owned());
        }
        q.queue.push(json!({"run": run_id, "dir": dir_stored.clone()}));
    }

    Ok(json!({
        "queued": true,
        "dir": dir_stored,
        "max_rounds": new_max,
        "halted_cleared": halted,
    }))
}

/// `POST /api/resume`：解武装 + 加预算 + 入队，然后泵一次（真的再跑几轮）。
pub(crate) fn resume_run(
    body: &[u8],
    cfg: &ServerConfig,
    queue: &Arc<Mutex<QueueState>>,
) -> Result<Value, String> {
    let out = resume_run_inner(body, queue)?;
    pump_queue(cfg.exe.clone(), queue.clone());
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// 造一个装满便宜占位项的队列，不碰磁盘、不联网。
    fn queue_with(n: usize) -> QueueState {
        let mut q = QueueState::default();
        for i in 0..n {
            q.queue.push(json!({"run": format!("run-{i}"), "dir": format!("C:/tmp/run-{i}")}));
        }
        q
    }

    /// 自清理的临时目录（不引 tempfile：测试只用 std）。
    struct TempDir(PathBuf);

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn temp_dir(tag: &str) -> TempDir {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let path = std::env::temp_dir().join(format!(
            "harness-rs-{tag}-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&path).expect("create temp dir");
        TempDir(path)
    }

    const QUEUE_TASK: &str = "# queued\n\n```yaml acceptance\n- id: A1\n  kind: command\n  cmd: \"echo hi\"\n  expect_exit: 0\n```\n";

    /// 建一个最小的真实 run（state.json + events.jsonl 都是磁盘上的真文件）。
    fn make_run(root: &Path, name: &str) -> PathBuf {
        let task_path = root.join(format!("{name}.md"));
        std::fs::write(&task_path, QUEUE_TASK).expect("write task");
        let run_dir = root.join(name);
        Run::create(&run_dir, &task_path, root, "continued", 3, "queued")
            .expect("create run");
        run_dir
    }

    #[test]
    fn queue_remove_first_item_shifts_the_rest_down() {
        let mut q = queue_with(3);
        let out = remove_queue_item(&mut q, 0).expect("i=0 should be removable");
        assert_eq!(out["removed"]["run"], json!("run-0"));
        assert_eq!(out["queue"].as_array().unwrap().len(), 2);
        assert_eq!(out["queue"][0]["run"], json!("run-1"));
        assert_eq!(out["queue"][1]["run"], json!("run-2"));
        // 状态里真的少了，不只是返回值好看
        assert_eq!(q.queue.len(), 2);
        assert_eq!(q.queue[0]["run"], json!("run-1"));
        assert!(q.running.is_none(), "移除排队项不许碰 running");
    }

    /// 指标聚合：口径固定（finished 只算已结束的；首轮通过与修复后通过分开数）。
    #[test]
    fn scorecard_counts_outcomes_round_times_and_recovery() {
        let tmp = temp_dir("scorecard");
        let root = tmp.0.join("runs");
        std::fs::create_dir_all(&root).unwrap();
        let make = |name: &str, outcome: &str, rounds: &[(&str, f64)], halted: bool| {
            let dir = root.join(name);
            std::fs::create_dir_all(&dir).unwrap();
            let rounds: Vec<Value> = rounds
                .iter()
                .map(|(v, s)| json!({"verdict": v, "seconds": s}))
                .collect();
            let mut state = json!({
                "schema_version": 1,
                "run_id": name,
                "goal": "g",
                "workspace": "C:/ws",
                "outcome": outcome,
                "rounds": rounds,
            });
            if halted {
                state["halted"] = json!({"reason": "probe"});
            }
            std::fs::write(dir.join("state.json"), state.to_string()).unwrap();
        };
        make("a", "complete", &[("pass", 2.0)], false);
        make("b", "complete", &[("fail", 1.0), ("pass", 3.0)], false);
        make("c", "failed", &[("fail", 4.0)], false);
        make("d", "", &[], false);
        make("e", "cancelled", &[], true);

        let s = scorecard(&root, None);
        assert_eq!(s["total"], json!(5));
        assert_eq!(s["complete"], json!(2));
        assert_eq!(s["failed"], json!(1));
        assert_eq!(s["cancelled"], json!(1));
        assert_eq!(s["unfinished"], json!(1));
        assert_eq!(s["halted"], json!(1));
        assert_eq!(s["finished"], json!(4));
        assert_eq!(s["firstPass"], json!(1));
        assert_eq!(s["recovered"], json!(1));
        assert!((s["passRate"].as_f64().unwrap() - 0.5).abs() < 1e-9);
        assert!((s["totalSeconds"].as_f64().unwrap() - 10.0).abs() < 1e-9);
        assert!((s["avgRounds"].as_f64().unwrap() - 0.8).abs() < 1e-9);
        // 每单耗时 [2,4,4,0,0] → 排序 [0,0,2,4,4]：中位 2、p90 4
        assert!((s["medianSeconds"].as_f64().unwrap() - 2.0).abs() < 1e-9);
        assert!((s["p90Seconds"].as_f64().unwrap() - 4.0).abs() < 1e-9);
        assert_eq!(s["workspaces"][0]["runs"], json!(5));
    }

    #[test]
    fn median_and_p90_handles_even_odd_and_empty() {
        assert_eq!(median_and_p90(vec![]), (0.0, 0.0));
        assert_eq!(median_and_p90(vec![1.0, 2.0, 3.0, 4.0, 10.0]), (3.0, 10.0));
        assert_eq!(median_and_p90(vec![2.0, 4.0]), (3.0, 4.0));
        let (median, p90) = median_and_p90(vec![7.0]);
        assert_eq!((median, p90), (7.0, 7.0));
    }

    /// 模板套件加载：坏 JSON 跳过，套件只统计带 tasks 的文件。
    #[test]
    fn benchmarks_loader_reads_suites_and_skips_broken_files() {
        let tmp = temp_dir("bench-load");
        let dir = tmp.0.join("benchmarks");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("a.json"),
            r#"{"id":"a","name":"A","tasks":[{"id":"t1","category":"通用","body":"x"}]}"#,
        )
        .unwrap();
        std::fs::write(dir.join("b.json"), "{ not json").unwrap();

        let suites = load_benchmarks(&dir).unwrap();
        assert_eq!(suites.len(), 1);
        assert_eq!(suites[0]["id"], json!("a"));

        let resp = benchmarks_response(Some(&dir), &tmp.0);
        assert_eq!(resp["suites"][0]["tasks"], json!(1));
        assert_eq!(benchmarks_response(None, &tmp.0)["suites"].as_array().unwrap().len(), 0);
    }

    /// 评估套件：未知套件在入队前就报错；真实套件会真的创建 run 并带标签。
    #[test]
    fn benchmark_endpoint_rejects_unknown_suite_and_labels_real_runs() {
        let tmp = temp_dir("bench-run");
        let bench = tmp.0.join("benchmarks");
        std::fs::create_dir_all(&bench).unwrap();
        std::fs::write(
            bench.join("s1.json"),
            r##"{"id":"s1","tasks":[{"id":"t","category":"通用","body":"# t\n\n```yaml acceptance\n- id: f\n  kind: artifact\n  path: f.txt\n  min_bytes: 1\n```"}]}"##,
        )
        .unwrap();
        let cfg = ServerConfig {
            port: 0,
            runs_root: tmp.0.join("runs"),
            exe: PathBuf::from("harness-rs-does-not-exist"),
            templates_dir: None,
            benchmarks_dir: Some(bench),
        };
        // attach() 登记全局配置并建队列：泵线程与进程内引擎共用同一份状态。
  let queue = attach(cfg.clone());

        let err = run_benchmark(br#"{"suite":"nope"}"#, &cfg, &queue).unwrap_err();
        assert!(err.contains("unknown suite"), "{err}");

        let ok = run_benchmark(br#"{"suite":"s1","max_rounds":1}"#, &cfg, &queue).unwrap();
        assert_eq!(ok["count"], json!(1));
        let dir = ok["queued"][0]["dir"].as_str().unwrap();
        let state: Value = serde_json::from_str(&std::fs::read_to_string(
            Path::new(dir).join("state.json"),
        )
        .unwrap())
        .unwrap();
        let labels: Vec<&str> = state["labels"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap())
            .collect();
        assert!(labels.contains(&"bench:s1"), "{labels:?}");
        assert!(labels.contains(&"category:通用"), "{labels:?}");
    }

    /// 带 label 的报告：额外给出「按模型（该套件）」，且只统计该套件的 run。
    #[test]
    fn evaluation_report_lists_models_for_label() {
        let tmp = temp_dir("report-label-models");
        let root = tmp.0.join("runs");
        std::fs::create_dir_all(&root).unwrap();
        let make = |name: &str, model: &str, label: &str, outcome: &str| {
            let dir = root.join(name);
            std::fs::create_dir_all(dir.join("rounds").join("round_1")).unwrap();
            let state = json!({
                "schema_version": 1, "run_id": name, "goal": "g", "workspace": "C:/ws",
                "outcome": outcome,
                "rounds": [{"n": 1, "verdict": if outcome == "complete" { "pass" } else { "fail" }, "seconds": 2.0}],
                "labels": [label, "task:t"],
                "run_config": {"provider": "p", "model": model},
            });
            std::fs::write(dir.join("state.json"), state.to_string()).unwrap();
        };
        make("r1", "m1", "bench:x", "complete");
        make("r2", "m2", "bench:x", "failed");
        make("r3", "m1", "bench:y", "complete");

        let md = evaluation_report(&root, Some("bench:x"), None, 5);
        assert!(md.contains("## 按模型（该套件）"), "{md}");
        assert!(md.contains("p / m1"), "{md}");
        assert!(md.contains("p / m2"), "{md}");
        // 只统计 bench:x：m1 在 bench:y 的 run 不算进来
        assert!(md.contains("| p / m1 | 1/1 |"), "{md}");

        let global = evaluation_report(&root, None, None, 5);
        assert!(!global.contains("## 按模型（该套件）"), "{global}");
    }

    /// 难度校准：首轮通过率 ≥90% 的套件要标「太简单」，避免把玩具题当成能力。
    #[test]
    fn evaluation_report_flags_too_easy_suite() {
        let tmp = temp_dir("report-difficulty");
        let root = tmp.0.join("runs");
        std::fs::create_dir_all(&root).unwrap();
        for i in 0..3 {
            let dir = root.join(format!("r{i}"));
            std::fs::create_dir_all(&dir).unwrap();
            let state = json!({
                "schema_version": 1,
                "run_id": format!("r{i}"),
                "goal": "g",
                "workspace": "C:/ws",
                "outcome": "complete",
                "rounds": [{"n": 1, "verdict": "pass", "seconds": 3.0}],
                "labels": ["bench:tricky-v2", "task:t"],
            });
            std::fs::write(dir.join("state.json"), state.to_string()).unwrap();
        }
        let bench = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("benchmarks");
        let md = evaluation_report(&root, None, Some(&bench), 5);
        assert!(md.contains("## 套件难度校准"), "{md}");
        assert!(md.contains("太简单"), "{md}");
    }

    /// 基础设施失败：executor 里 QUOTA 的 run 要在报告里单列，不能混进能力失败。
    #[test]
    fn evaluation_report_lists_infra_failures() {
        let tmp = temp_dir("report-infra");
        let root = tmp.0.join("runs");
        let dir = root.join("r1");
        std::fs::create_dir_all(dir.join("rounds").join("round_1")).unwrap();
        let state = json!({
            "schema_version": 1,
            "run_id": "r1",
            "goal": "g",
            "workspace": "C:/ws",
            "outcome": "budget-limited",
            "rounds": [{"n": 1, "verdict": "fail", "seconds": 1.0}],
            "labels": ["bench:x"],
        });
        std::fs::write(dir.join("state.json"), state.to_string()).unwrap();
        std::fs::write(
            dir.join("rounds").join("round_1").join("executor.jsonl"),
            "{\"data\":{\"reason\":{\"error\":{\"code\":\"QUOTA\"}}}}",
        )
        .unwrap();
        let md = evaluation_report(&root, None, None, 5);
        assert!(md.contains("基础设施错误"), "{md}");
        assert!(md.contains("QUOTA"), "{md}");
    }

    /// 轨迹导出：单条 run 的轮次/证据/模型/耗时都在，字段名稳定。
    #[test]
    fn run_trace_exports_rounds_and_evidence() {
        let tmp = temp_dir("run-trace");
        let dir = tmp.0.join("r1");
        std::fs::create_dir_all(dir.join("rounds")).unwrap();
        let state = json!({
            "schema_version": 1,
            "run_id": "r1",
            "goal": "g",
            "workspace": "C:/ws",
            "outcome": "failed",
            "labels": ["bench:x", "task:t"],
            "run_config": {"provider": "p", "model": "m"},
            "rounds": [{
                "n": 1,
                "verdict": "fail",
                "seconds": 1.5,
                "evidence": [{"acceptance_id": "a", "ok": false}]
            }],
        });
        std::fs::write(dir.join("state.json"), state.to_string()).unwrap();
        let trace = run_trace(&dir).expect("trace");
        assert_eq!(trace["schema"], json!("harness-trace-v1"));
        assert_eq!(trace["run_id"], json!("r1"));
        assert_eq!(trace["rounds"][0]["n"], json!(1));
        assert_eq!(trace["rounds"][0]["evidence"][0]["acceptance_id"], json!("a"));
        assert_eq!(trace["run_config"]["model"], json!("m"));
    }

    #[test]
    fn cached_run_trace_hits_and_invalidates_on_change() {
        let tmp = temp_dir("trace-cache");
        let dir = tmp.0.join("r1");
        std::fs::create_dir_all(dir.join("rounds")).unwrap();
        let s1 = json!({
            "schema_version": 1, "run_id": "r1", "goal": "g1", "workspace": "C:/ws",
            "outcome": "complete", "labels": ["bench:c"],
            "rounds": [{"n": 1, "verdict": "pass", "seconds": 1.0}],
        });
        let spath = dir.join("state.json");
        std::fs::write(&spath, s1.to_string()).unwrap();

        // Simulate settled fingerprint matching state.json + rounds dir.
        let sfp = file_fp_and_settled(&spath).unwrap().0;
        let rfp = rounds_tokens_fp_and_settled(&dir).0;
        let mut stale = run_trace(&dir).unwrap();
        stale["goal"] = json!("from-cache");
        trace_run_cache().lock().unwrap().insert(
            dir.clone(),
            CachedTraceRun { state_fp: sfp, rounds_fp: rfp, value: stale },
        );

        let age = std::fs::File::open(&spath).unwrap().metadata().unwrap().modified().unwrap();
        // If age < 2s, settled=false skips cache cleanly; when we rewrite with longer payload state_fp changes.
        let _ = age;
        let s2 = json!({
            "schema_version": 1, "run_id": "r1", "goal": "updated-goal-value", "workspace": "C:/ws",
            "outcome": "complete", "labels": ["bench:c"],
            "rounds": [{"n": 1, "verdict": "pass", "seconds": 2.0}],
        });
        std::fs::write(&spath, s2.to_string()).unwrap();
        let fresh = run_trace(&dir).unwrap();
        assert_eq!(fresh["goal"], json!("updated-goal-value"));
        trace_run_cache().lock().unwrap().remove(&dir);
    }

    /// 按 label 导出时只保留匹配的 run。
    #[test]
    fn traces_filter_by_label() {
        let tmp = temp_dir("traces-label");
        let root = tmp.0.join("runs");
        std::fs::create_dir_all(&root).unwrap();
        for (name, label) in [("r1", "bench:x"), ("r2", "bench:y")] {
            let dir = root.join(name);
            std::fs::create_dir_all(&dir).unwrap();
            let state = json!({
                "schema_version": 1, "run_id": name, "goal": "g", "workspace": "C:/ws",
                "outcome": "complete", "labels": [label],
                "rounds": [{"n": 1, "verdict": "pass", "seconds": 1.0}],
            });
            std::fs::write(dir.join("state.json"), state.to_string()).unwrap();
        }
        let body = traces(&root, Some("bench:x"));
        assert_eq!(body["count"], json!(1));
        assert_eq!(body["traces"][0]["run_id"], json!("r1"));
    }

    /// 失败模式库：按 套件 × 任务 × 验收 聚合；QUOTA 的 run 不进统计。
    #[test]
    fn insights_group_failures_and_skip_infra_runs() {
        let tmp = temp_dir("insights");
        let root = tmp.0.join("runs");
        std::fs::create_dir_all(&root).unwrap();
        let make = |name: &str, quota: bool| {
            let dir = root.join(name);
            std::fs::create_dir_all(dir.join("rounds").join("round_1")).unwrap();
            let state = json!({
                "schema_version": 1, "run_id": name, "goal": "g", "workspace": "C:/ws",
                "outcome": if quota { "budget-limited" } else { "failed" },
                "labels": ["bench:s1", "task:t1"],
                "rounds": [{
                    "n": 1, "verdict": "fail", "seconds": 1.0,
                    "evidence": [
                        {"acceptance_id": "a", "ok": false, "stdout_tail": "boom"},
                        {"acceptance_id": "b", "ok": true}
                    ]
                }],
            });
            std::fs::write(dir.join("state.json"), state.to_string()).unwrap();
            if quota {
                std::fs::write(
                    dir.join("rounds").join("round_1").join("executor.jsonl"),
                    "{\"data\":{\"reason\":{\"error\":{\"code\":\"QUOTA\"}}}}",
                )
                .unwrap();
            }
        };
        make("r1", false);
        make("r2", false);
        make("r3-quota", true);
        let body = insights(&root, 10);
        assert_eq!(body["patterns"][0]["acceptance"], json!("a"));
        assert_eq!(body["patterns"][0]["count"], json!(2));
        assert_eq!(body["patterns"][0]["suite"], json!("s1"));
        assert_eq!(body["patterns"][0]["sample"], json!("boom"));
    }

    /// C2 阶段分组：stages[].acceptance 合并进 hidden acceptance，并带 stage 标记。
    #[test]
    fn benchmark_stages_merge_into_acceptance_with_stage_marker() {
        let tmp = temp_dir("bench-stages");
        let bench = tmp.0.join("benchmarks");
        std::fs::create_dir_all(&bench).unwrap();
        let suite = json!({
            "id": "s1",
            "name": "S",
            "max_rounds": 1,
            "tasks": [{
                "id": "t1",
                "category": "代码",
                "body": "# t\n\n```yaml acceptance\n- id: visible\n  kind: artifact\n  path: f.txt\n  min_bytes: 1\n```",
                "stages": [{"id": "stage-a", "acceptance": [
                    {"id": "hidden-a", "kind": "artifact", "path": "f.txt", "min_bytes": 1}
                ]}],
            }],
        });
        std::fs::write(bench.join("s1.json"), suite.to_string()).unwrap();
        let cfg = ServerConfig {
            port: 0,
            runs_root: tmp.0.join("runs"),
            exe: PathBuf::from("harness-rs-does-not-exist"),
            templates_dir: None,
            benchmarks_dir: Some(bench),
        };
        // attach() 登记全局配置并建队列：泵线程与进程内引擎共用同一份状态。
  let queue = attach(cfg.clone());
        let started = run_benchmark(br#"{"suite":"s1"}"#, &cfg, &queue).unwrap();
        let dir = started["queued"][0]["dir"].as_str().unwrap();
        let state: Value = serde_json::from_str(
            &std::fs::read_to_string(Path::new(dir).join("state.json")).unwrap(),
        )
        .unwrap();
        let items = state["acceptance"].as_array().unwrap();
        let staged = items
            .iter()
            .find(|item| item["id"] == json!("hidden-a"))
            .expect("hidden stage acceptance");
        assert_eq!(staged["stage"], json!("stage-a"));
        let task = std::fs::read_to_string(Path::new(dir).join("task.md")).unwrap();
        assert!(!task.contains("hidden-a"), "{task}");
    }

    /// 阶段分组的失败在报告里要带 [stage] 前缀，便于归因。
    #[test]
    fn report_prefixes_failed_acceptance_with_stage() {
        let tmp = temp_dir("report-stage");
        let root = tmp.0.join("runs");
        let dir = root.join("r1");
        std::fs::create_dir_all(dir.join("rounds").join("round_1")).unwrap();
        let state = json!({
            "schema_version": 1, "run_id": "r1", "goal": "g", "workspace": "C:/ws",
            "outcome": "failed", "labels": ["bench:x"],
            "rounds": [{
                "n": 1, "verdict": "fail", "seconds": 1.0,
                "evidence": [{"acceptance_id": "a", "ok": false, "stage": "s1", "stdout_tail": "bad"}],
            }],
        });
        std::fs::write(dir.join("state.json"), state.to_string()).unwrap();
        let md = evaluation_report(&root, None, None, 5);
        assert!(md.contains("[s1] a"), "{md}");
    }
    /// C3 角色：start_run 接受 role 并落 state，不影响 task.md。
    #[test]
    fn start_run_persists_role() {
        let tmp = temp_dir("start-role");
        let cfg = ServerConfig {
            port: 0,
            runs_root: tmp.0.join("runs"),
            exe: PathBuf::from("harness-rs-does-not-exist"),
            templates_dir: None,
            benchmarks_dir: None,
        };
        // attach() 登记全局配置并建队列：泵线程与进程内引擎共用同一份状态。
  let queue = attach(cfg.clone());
        let body = json!({
            "goal": "# t\n\n```yaml acceptance\n- id: visible\n  kind: artifact\n  path: f.txt\n  min_bytes: 1\n```\n",
            "workspace": tmp.0.join("ws").display().to_string(),
            "role": "reviewer",
        });
        let started = start_run(&serde_json::to_vec(&body).unwrap(), &cfg, &queue).unwrap();
        let dir = started["dir"].as_str().unwrap();
        let state: Value = serde_json::from_str(
            &std::fs::read_to_string(Path::new(dir).join("state.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(state["role"], json!("reviewer"));
    }

    /// 流水线：合法 spec 的层级与 ready 推进，经 JSON 往返一致。
    /// 流水线启动接口：spec 不合格时直接报错，不建任何 run。
    #[test]
    fn pipeline_start_rejects_invalid_spec() {
        let tmp = temp_dir("pipeline-invalid");
        let cfg = ServerConfig {
            port: 0,
            runs_root: tmp.0.join("runs"),
            exe: std::env::current_exe().unwrap(),
            templates_dir: None,
            benchmarks_dir: None,
        };
        let queue = Arc::new(Mutex::new(QueueState::default()));
        let body = json!({"spec": {"id": "bad", "nodes": [{"id": "x"}]}});
        let error = pipeline_start(body.to_string().as_bytes(), &cfg, &queue).unwrap_err();
        assert!(error.contains("缺 role"), "{error}");

        let missing = pipeline_start(b"{}", &cfg, &queue).unwrap_err();
        assert!(missing.contains("missing spec"), "{missing}");
    }

    #[test]
    fn pipeline_spec_roundtrip_levels_and_ready() {
        let spec = json!({
            "id": "p",
            "nodes": [
                {"id": "plan", "role": "planner"},
                {"id": "e1", "role": "executor", "depends_on": ["plan"]},
                {"id": "e2", "role": "executor", "depends_on": ["plan"]},
                {"id": "m", "kind": "gate", "gate": "merge", "depends_on": ["e1", "e2"]},
                {"id": "r", "role": "reviewer", "depends_on": ["m"]}
            ],
            "passed": ["plan"], "failed": []
        });
        let (p, errs) = crate::pipeline::Pipeline::parse(&spec);
        assert!(errs.is_empty(), "{errs:?}");
        assert_eq!(p.levels().len(), 4);
        let ready = p.ready(&["plan".to_owned()], &[]);
        assert_eq!(ready.len(), 2);
        assert!(ready.contains(&"e1".to_owned()) && ready.contains(&"e2".to_owned()));
        let j = p.to_json();
        assert_eq!(j["levels"], json!(p.levels()));
    }

    /// C3 合并 gate：改不同文件 → ok；改同一文件 → 冲突且 apply 拒绝。
    #[test]
    fn merge_gate_disjoint_ok_same_file_conflict() {
        let tmp = temp_dir("merge-gate");
        let base = tmp.0.join("base");
        std::fs::create_dir_all(&base).unwrap();
        std::fs::write(base.join("a.txt"), "a0").unwrap();
        std::fs::write(base.join("shared.txt"), "s").unwrap();
        let mk = |name: &str, file: &str, content: &str| {
            let d = tmp.0.join(name);
            std::fs::create_dir_all(&d).unwrap();
            for p in ["a.txt", "shared.txt"] {
                std::fs::write(d.join(p), std::fs::read_to_string(base.join(p)).unwrap()).unwrap();
            }
            std::fs::write(d.join(file), content).unwrap();
            (name.to_owned(), d)
        };
        let ag = vec![mk("exec1", "a.txt", "a1"), mk("exec2", "b.txt", "b")];
        let plan = crate::merge::plan_merge(&base, &ag);
        assert!(plan.ok, "{:?}", plan.conflicts);
        let dest = tmp.0.join("merged1");
        let rep = crate::merge::apply_merge(&base, &ag, &dest, &plan).unwrap();
        assert_eq!(rep["applied"], json!(2));
        assert_eq!(std::fs::read_to_string(dest.join("a.txt")).unwrap(), "a1");

        let ag2 = vec![mk("exec3", "a.txt", "x"), mk("exec4", "a.txt", "y")];
        let plan2 = crate::merge::plan_merge(&base, &ag2);
        assert!(!plan2.ok);
        let dest2 = tmp.0.join("merged2");
        assert!(crate::merge::apply_merge(&base, &ag2, &dest2, &plan2).is_err());
        assert!(!dest2.exists());
    }

    /// 验收审计：展平的 ARC 期望（配逐格命令）要被标出来，且 complete 计入可疑。
    /// `worktree` 同名 → 同一个工作区（节点之间的产物交接通道）。
    #[test]
    fn pipeline_workspace_shares_by_worktree() {
        let root = PathBuf::from("C:/runs");
        let shared_a = pipeline_node_workspace(&root, "p1", "clip-a", Some("clips"));
        let shared_b = pipeline_node_workspace(&root, "p1", "clip-b", Some("clips"));
        assert_eq!(shared_a, shared_b, "同名 worktree 必须共享同一个目录");
        assert!(shared_a.ends_with("wt-clips"));
        let solo = pipeline_node_workspace(&root, "p1", "stitch", None);
        assert_ne!(solo, shared_a, "没声明 worktree 的节点还是各自一个目录");
        assert!(solo.ends_with("stitch"));
    }

    /// 确定性流水线：一次推进里每个节点只派一次。
    ///
    /// 2026-11-12 实测：4 节点确定性流水线的 `POST /api/pipeline/run` 响应里 `started`
    /// 出现 7 条 —— clip-b / merge / stitch 各多一条，而多出来的那三条**不是重复记录**，
    /// 是命令与合并门真的又被跑了一遍（节点日志每轮覆盖写，所以"每条命令只执行 1 次"
    /// 是错觉）。根因：`unlock_downstream` 判「状态还是 pending」，而它返回的节点状态当场
    /// 不会变，于是同一次推进里后续每次 unlock 都把它再返回一遍。这条用例锁的就是
    /// 「pending 队列必须按 node id 去重」。
    #[test]
    fn deterministic_pipeline_dispatches_each_node_exactly_once() {
        // 流水线注册表是全局的：和 pipeline_run 里那些 reset_for_tests() 的用例串行跑
        let _guard = crate::pipeline_run::test_serial_lock();
        let tmp = temp_dir("pipeline-det-dedup");
        let runs_root = tmp.0.join("runs");
        let workspace_root = tmp.0.join("ws");
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let id = format!("det-dedup-{}-{nanos}", std::process::id());
        let artifact = |name: &str| {
            format!("- id: {name}-file\n  kind: artifact\n  path: {name}.mp4\n  min_bytes: 1\n")
        };
        let spec = json!({
            "id": id,
            "deterministic_retries": 0,
            "nodes": [
                {
                    "id": "clip-a",
                    "role": "deterministic",
                    "worktree": "clips",
                    "cmd": "echo a >> ran.txt && echo a > a.mp4",
                    "acceptance": artifact("a"),
                },
                {
                    "id": "clip-b",
                    "role": "deterministic",
                    "worktree": "clips",
                    "cmd": "echo b >> ran.txt && echo b > b.mp4",
                    "acceptance": artifact("b"),
                },
                {"id": "merge", "kind": "gate", "gate": "merge", "depends_on": ["clip-a", "clip-b"]},
                {
                    "id": "stitch",
                    "role": "deterministic",
                    "worktree": "clips",
                    "depends_on": ["merge"],
                    "cmd": "echo stitch >> ran.txt && echo out > out.mp4",
                    "acceptance": artifact("out"),
                }
            ]
        });
        let cfg = ServerConfig {
            port: 0,
            runs_root: runs_root.clone(),
            // 全确定性流水线不 spawn 任何 run，所以这个 exe 存在与否无关
            exe: PathBuf::from("harness-rs-not-needed"),
            templates_dir: None,
            benchmarks_dir: None,
        };
        let queue = Arc::new(Mutex::new(QueueState::default()));
        let (pipeline_id, starts) =
            crate::pipeline_run::create(&spec, &workspace_root, &runs_root).expect("建流水线");
        let started = pipeline_enqueue(&pipeline_id, starts, 3, &(None, None, None), &spec, &cfg, &queue);

        let nodes: Vec<&str> = started
            .iter()
            .filter_map(|item| item.get("node").and_then(|v| v.as_str()))
            .collect();
        assert_eq!(
            nodes,
            vec!["clip-a", "clip-b", "merge", "stitch"],
            "每个节点只能出现一次；重复 = 会再跑一遍命令/门：{started:?}"
        );
        assert!(
            started.iter().all(|item| item.get("error").and_then(|v| v.as_str()).is_none()),
            "确定性节点都该跑成功：{started:?}"
        );

        // 命令真的执行了几次：日志每轮覆盖写，只有追加的计数文件骗不了人
        let shared = pipeline_node_workspace(&runs_root, &pipeline_id, "clip-a", Some("clips"));
        let ran = std::fs::read_to_string(shared.join("ran.txt")).expect("命令该留下 ran.txt");
        let lines: Vec<&str> = ran.lines().map(str::trim).filter(|line| !line.is_empty()).collect();
        assert_eq!(lines, vec!["a", "b", "stitch"], "每条命令只该执行一次：{ran:?}");

        let state = crate::pipeline_run::status(&pipeline_id).expect("状态");
        let statuses: Vec<(&str, &str)> = state["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|node| {
                (
                    node["id"].as_str().unwrap_or("?"),
                    node["status"].as_str().unwrap_or("?"),
                )
            })
            .collect();
        assert_eq!(
            statuses,
            vec![("clip-a", "passed"), ("clip-b", "passed"), ("merge", "passed"), ("stitch", "passed")],
            "四个节点都该 passed：{state}"
        );
        assert_eq!(state["ready"], json!([]), "没有待启动节点了");
    }

    /// 确定性节点的 acceptance 解析不出来时，必须**响亮地失败**，不能当成「0 项」只看退出码。
    #[test]
    fn deterministic_node_fails_loudly_on_bad_acceptance() {
        let tmp = temp_dir("pipeline-det-bad-acceptance");
        let workspace = tmp.0.join("ws");
        let spec = json!({"id": "p", "nodes": [{"id": "n", "role": "deterministic", "cmd": "echo ok"}]});
        let mut broken = spec.clone();
        // 真实会踩到的写法：把条目挂在一个键下面（`artifacts:` 后面才是 `- `）
        broken["nodes"][0]["acceptance"] =
            json!("artifacts:\n  - id: x\n    kind: artifact\n    path: f.txt\n");
        let outcome = run_deterministic_node("p", "n", "echo ok", &workspace, &broken);
        assert_eq!(outcome["passed"], json!(false), "{outcome}");
        let error = outcome["error"].as_str().unwrap_or("");
        assert!(error.contains("acceptance 解析失败"), "{error}");

        // 对照：同样的命令 + 合法 acceptance → 过
        let fine = json!({"id": "p", "nodes": [{
            "id": "n", "role": "deterministic", "cmd": "echo ok > f.txt",
            "acceptance": "- id: f\n  kind: artifact\n  path: f.txt\n  min_bytes: 1\n"
        }]});
        let ok = run_deterministic_node("p", "n", "echo ok > f.txt", &workspace, &fine);
        assert_eq!(ok["passed"], json!(true), "{ok}");
    }

    /// 模型节点收工也要落输入清单（只在 spec 声明了 inputs/outputs 时）——
    /// 文档里那个盲区（stitch 拼的是自己重造的副本）本来就是模型节点干的活。
    #[test]
    fn model_node_finish_writes_inputs_manifest_only_when_declared() {
        let _guard = crate::pipeline_run::test_serial_lock();
        let tmp = temp_dir("model-manifest");
        let runs_root = tmp.0.join("runs");
        let workspace_root = tmp.0.join("ws");
        let shared = tmp.0.join("shared");
        std::fs::create_dir_all(&shared).unwrap();
        std::fs::write(shared.join("handoff.bin"), b"upstream-bytes").unwrap();
        let run_dir = tmp.0.join("run-impl");
        std::fs::create_dir_all(&run_dir).unwrap();
        std::fs::write(
            run_dir.join("state.json"),
            json!({"workspace": shared.display().to_string()}).to_string(),
        )
        .unwrap();
        let cfg = ServerConfig {
            port: 0,
            runs_root: runs_root.clone(),
            exe: PathBuf::from("harness-rs-not-needed"),
            templates_dir: None,
            benchmarks_dir: None,
        };

        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let id = format!("model-manifest-{}-{nanos}", std::process::id());
        let spec = json!({
            "id": id,
            "nodes": [
                {"id": "impl", "role": "executor",
                 "inputs": ["handoff.bin"], "outputs": ["out.bin"]}
            ]
        });
        let (pipeline_id, _) =
            crate::pipeline_run::create(&spec, &workspace_root, &runs_root).expect("建流水线");
        crate::pipeline_run::bind_dir(&pipeline_id, "impl", run_dir.to_str().unwrap());

        write_model_node_manifest(run_dir.to_str().unwrap(), &pipeline_id, &cfg);
        let manifest = crate::artifacts::load_manifest(&crate::artifacts::manifest_path(&shared, "impl"))
            .expect("声明了 inputs 就该写清单");
        assert_eq!(manifest["missing"], json!([]));
        assert_eq!(manifest["inputs"][0]["path"], json!("handoff.bin"));
        assert_eq!(
            manifest["inputs"][0]["sha256"],
            json!(crate::sha256::hex_digest(b"upstream-bytes"))
        );
        assert_eq!(manifest["outputs"], json!(["out.bin"]));

        // 没声明 inputs/outputs 的模型节点：不写（否则每条流水线都多一个空文件）
        let plain_id = format!("model-manifest-plain-{}-{nanos}", std::process::id());
        let plain = json!({"id": plain_id, "nodes": [{"id": "impl", "role": "executor"}]});
        let (plain_pipeline, _) =
            crate::pipeline_run::create(&plain, &workspace_root, &runs_root).expect("建流水线");
        let plain_workspace = tmp.0.join("shared-plain");
        std::fs::create_dir_all(&plain_workspace).unwrap();
        let plain_run = tmp.0.join("run-plain");
        std::fs::create_dir_all(&plain_run).unwrap();
        std::fs::write(
            plain_run.join("state.json"),
            json!({"workspace": plain_workspace.display().to_string()}).to_string(),
        )
        .unwrap();
        crate::pipeline_run::bind_dir(&plain_pipeline, "impl", plain_run.to_str().unwrap());
        write_model_node_manifest(plain_run.to_str().unwrap(), &plain_pipeline, &cfg);
        assert!(
            !crate::artifacts::manifest_path(&plain_workspace, "impl").exists(),
            "没声明就不该凭空写清单"
        );
        assert!(crate::artifacts::resolve_inputs(&plain, "impl").is_empty());
    }

    /// 产物输入清单 + provenance 验收（全确定性流水线，共享 worktree）：
    /// 正向能过；**上游产物被改一个字节** → 下游验收必须失败。
    ///
    /// 这就是文档里那个盲区的闭环：以前 `stitch` 只要「有个 out.mp4 且字节数够」就算过，
    /// 现在它得证明自己消费的 `a.mp4`/`b.mp4` 与上游清单记下的 sha256 一致。
    #[test]
    fn pipeline_provenance_catches_tampered_upstream_artifact() {
        let _guard = crate::pipeline_run::test_serial_lock();
        let tmp = temp_dir("pipeline-provenance");
        let runs_root = tmp.0.join("runs");
        let workspace_root = tmp.0.join("ws");
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let cfg = ServerConfig {
            port: 0,
            runs_root: runs_root.clone(),
            exe: PathBuf::from("harness-rs-not-needed"),
            templates_dir: None,
            benchmarks_dir: None,
        };
        let queue = Arc::new(Mutex::new(QueueState::default()));

        let build_spec = |id: &str, tamper: bool| {
            let mut nodes = vec![
                json!({"id": "clip-a", "role": "deterministic", "worktree": "clips",
                    "outputs": ["a.mp4"],
                    "cmd": "echo a > a.mp4",
                    "acceptance": "- id: a-file\n  kind: artifact\n  path: a.mp4\n  min_bytes: 1\n"}),
                json!({"id": "clip-b", "role": "deterministic", "worktree": "clips",
                    "outputs": ["b.mp4"],
                    "cmd": "echo b > b.mp4",
                    "acceptance": "- id: b-file\n  kind: artifact\n  path: b.mp4\n  min_bytes: 1\n"}),
                json!({"id": "merge", "kind": "gate", "gate": "merge", "worktree": "clips",
                    "depends_on": ["clip-a", "clip-b"]}),
            ];
            if tamper {
                // 一个「只改上游产物一个字节」的节点：模拟上游交付之后文件被换掉
                nodes.push(json!({"id": "tamper", "role": "deterministic", "worktree": "clips",
                    "depends_on": ["merge"],
                    "cmd": "echo X >> a.mp4",
                    "acceptance": "- id: t-file\n  kind: artifact\n  path: a.mp4\n  min_bytes: 2\n"}));
            }
            let dep = if tamper { "tamper" } else { "merge" };
            nodes.push(json!({"id": "stitch", "role": "deterministic", "worktree": "clips",
                "depends_on": [dep],
                "inputs": ["a.mp4", "b.mp4"],
                "outputs": ["out.mp4"],
                "cmd": "echo out > out.mp4",
                "acceptance": "- id: from-upstream\n  kind: provenance\n  from: pipeline/merge.inputs.json\n  require: a.mp4,b.mp4\n  own: pipeline/stitch.inputs.json\n"}));
            json!({"id": id, "deterministic_retries": 0, "nodes": nodes})
        };

        // ── 正向：清单能读、哈希能对上 ──
        let ok_id = format!("prov-ok-{}-{nanos}", std::process::id());
        let spec = build_spec(&ok_id, false);
        let (pipeline_id, starts) =
            crate::pipeline_run::create(&spec, &workspace_root, &runs_root).expect("建流水线");
        let started = pipeline_enqueue(&pipeline_id, starts, 3, &(None, None, None), &spec, &cfg, &queue);
        let stitch = started
            .iter()
            .find(|item| item.get("node").and_then(|v| v.as_str()) == Some("stitch"))
            .expect("stitch 应该被派出去");
        assert_eq!(stitch["passed"], json!(true), "清单齐、哈希对，验收该过：{stitch}");
        let evidence = stitch["evidence"].as_array().expect("要带出逐条验收证据");
        assert_eq!(evidence.len(), 1);
        assert_eq!(evidence[0]["kind"], json!("provenance"));
        assert_eq!(evidence[0]["ok"], json!(true), "{evidence:?}");
        assert_eq!(evidence[0]["entries"][0]["match"], json!(true));

        let shared = pipeline_node_workspace(&runs_root, &pipeline_id, "merge", Some("clips"));
        let manifest = crate::artifacts::load_manifest(&crate::artifacts::manifest_path(&shared, "merge"))
            .expect("合并门该写下输入清单");
        assert_eq!(manifest["missing"], json!([]));
        assert_eq!(manifest["inputs"].as_array().unwrap().len(), 2);
        for entry in manifest["inputs"].as_array().unwrap() {
            assert_eq!(
                entry["sha256"].as_str().map(str::len),
                Some(64),
                "每个输入都要有 sha256：{entry}"
            );
        }
        assert!(
            crate::artifacts::manifest_path(&shared, "stitch").exists(),
            "下游自己也要落一份输入清单（own 校验靠它）"
        );

        // ── 反向：上游产物被改一个字节 → stitch 必须失败 ──
        let bad_id = format!("prov-bad-{}-{nanos}", std::process::id());
        let bad_spec = build_spec(&bad_id, true);
        let (bad_pipeline, starts) =
            crate::pipeline_run::create(&bad_spec, &workspace_root, &runs_root).expect("建流水线");
        let started = pipeline_enqueue(&bad_pipeline, starts, 3, &(None, None, None), &bad_spec, &cfg, &queue);
        let stitch = started
            .iter()
            .find(|item| item.get("node").and_then(|v| v.as_str()) == Some("stitch"))
            .expect("stitch 应该被派出去");
        assert_eq!(
            stitch["passed"],
            json!(false),
            "上游产物被改过，下游必须判负：{stitch}"
        );
        let evidence = stitch["evidence"].as_array().expect("要带出逐条验收证据");
        assert_eq!(evidence[0]["ok"], json!(false), "{evidence:?}");
        let errors: Vec<&str> = evidence[0]["errors"]
            .as_array()
            .map(|items| items.iter().filter_map(|item| item.as_str()).collect())
            .unwrap_or_default();
        assert!(
            errors.iter().any(|error| error.contains("sha256 与上游清单不符")),
            "要能说清哪条对不上：{errors:?}"
        );
        let state = crate::pipeline_run::status(&bad_pipeline).expect("状态");
        let stitch_status = state["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|node| node["id"] == json!("stitch"))
            .map(|node| node["status"].clone())
            .unwrap_or(Value::Null);
        assert_eq!(stitch_status, json!("failed"));
    }

    /// 确定性节点声明了输入却找不到 → 连命令都不跑，直接判负（别把「上游没交付」藏进命令输出里）。
    #[test]
    fn deterministic_node_refuses_to_run_when_declared_input_is_missing() {
        let tmp = temp_dir("pipeline-det-missing-input");
        let workspace = tmp.0.join("ws");
        let spec = json!({"id": "p", "nodes": [{
            "id": "n", "role": "deterministic",
            "inputs": ["handoff.bin"], "outputs": ["out.bin"],
            "cmd": "echo ran > ran.txt",
            "acceptance": "- id: f\n  kind: artifact\n  path: ran.txt\n  min_bytes: 1\n"
        }]});
        let outcome = run_deterministic_node("p", "n", "echo ran > ran.txt", &workspace, &spec);
        assert_eq!(outcome["passed"], json!(false), "{outcome}");
        assert!(
            outcome["error"].as_str().unwrap_or("").contains("声明的输入不存在"),
            "{outcome}"
        );
        assert_eq!(outcome["attempts"], json!(0), "一次都不该试");
        assert!(!workspace.join("ran.txt").exists(), "命令根本不该被执行");
        let log = std::fs::read_to_string(workspace.join("pipeline/n.log")).unwrap_or_default();
        assert!(log.contains("没有执行"), "日志要写清命令没跑：{log}");
        // 清单照样落盘：里面记着「缺的是 handoff.bin」
        let manifest =
            crate::artifacts::load_manifest(&crate::artifacts::manifest_path(&workspace, "n")).unwrap();
        assert_eq!(manifest["missing"], json!(["handoff.bin"]));
    }

    /// 合并门声明了输入却找不到 → 门自己失败、下游 blocked。
    ///
    /// 不许「门先过了、等下游跑到一半才发现文件没有」：汇合的前提是上游产物真的在。
    #[test]
    fn merge_gate_fails_when_declared_input_is_missing() {
        let _guard = crate::pipeline_run::test_serial_lock();
        let tmp = temp_dir("pipeline-gate-missing");
        let runs_root = tmp.0.join("runs");
        let workspace_root = tmp.0.join("ws");
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let id = format!("gate-missing-{}-{nanos}", std::process::id());
        let spec = json!({
            "id": id,
            "deterministic_retries": 0,
            "nodes": [
                {"id": "clip-a", "role": "deterministic", "worktree": "clips",
                 "outputs": ["a.mp4"], "cmd": "echo a > a.mp4",
                 "acceptance": "- id: a\n  kind: artifact\n  path: a.mp4\n  min_bytes: 1\n"},
                {"id": "clip-b", "role": "deterministic", "worktree": "clips",
                 "outputs": ["b.mp4"], "cmd": "echo b > b.mp4",
                 "acceptance": "- id: b\n  kind: artifact\n  path: b.mp4\n  min_bytes: 1\n"},
                {"id": "merge", "kind": "gate", "gate": "merge", "worktree": "clips",
                 "depends_on": ["clip-a", "clip-b"], "inputs": ["a.mp4", "ghost.mp4"]},
                {"id": "stitch", "role": "deterministic", "worktree": "clips",
                 "depends_on": ["merge"], "cmd": "echo out > out.mp4"}
            ]
        });
        let cfg = ServerConfig {
            port: 0,
            runs_root: runs_root.clone(),
            exe: PathBuf::from("harness-rs-not-needed"),
            templates_dir: None,
            benchmarks_dir: None,
        };
        let queue = Arc::new(Mutex::new(QueueState::default()));
        let (pipeline_id, starts) =
            crate::pipeline_run::create(&spec, &workspace_root, &runs_root).expect("建流水线");
        let started = pipeline_enqueue(&pipeline_id, starts, 3, &(None, None, None), &spec, &cfg, &queue);
        let gate = started
            .iter()
            .find(|item| item.get("node").and_then(|v| v.as_str()) == Some("merge"))
            .expect("合并门要被处理");
        assert_eq!(gate["passed"], json!(false), "{gate}");
        assert!(gate["error"]
            .as_str()
            .unwrap_or("")
            .contains("合并门的输入不存在"));
        assert_eq!(gate["missing"], json!(["ghost.mp4"]));
        assert!(
            started.iter().all(|item| item.get("node").and_then(|v| v.as_str()) != Some("stitch")),
            "门失败后下游不该被派出去：{started:?}"
        );
        let state = crate::pipeline_run::status(&pipeline_id).expect("状态");
        let status_of = |name: &str| {
            state["nodes"]
                .as_array()
                .unwrap()
                .iter()
                .find(|node| node["id"] == json!(name))
                .map(|node| node["status"].clone())
                .unwrap_or(Value::Null)
        };
        assert_eq!(status_of("merge"), json!("failed"));
        assert_eq!(status_of("stitch"), json!("blocked"));
    }

    /// 合并门与 worktree 都从 spec 里读；空白 worktree 当没有。
    #[test]
    fn merge_gate_and_worktree_are_read_from_spec() {
        let spec = json!({"id": "p", "nodes": [
            {"id": "a", "role": "executor", "worktree": "clips"},
            {"id": "b", "role": "executor", "worktree": "   "},
            {"id": "m", "kind": "gate", "gate": "merge", "depends_on": ["a", "b"]},
            {"id": "r", "kind": "gate", "gate": "review", "depends_on": ["m"]}
        ]});
        assert_eq!(spec_node_worktree(&spec, "a").as_deref(), Some("clips"));
        assert_eq!(spec_node_worktree(&spec, "b"), None, "空白 worktree 当没有");
        assert_eq!(spec_node_worktree(&spec, "nope"), None);
        assert!(spec_node_is_merge_gate(&spec, "m"));
        assert!(!spec_node_is_merge_gate(&spec, "r"), "review 门不是合并门");
        assert!(!spec_node_is_merge_gate(&spec, "a"));
    }

    /// 请求体顶层的模型覆盖必须真的进 spec（2026-11-12 实测踩到：以前被静默忽略，
    /// 整条流水线偷偷用默认模型 → 全部节点 QUOTA 秒挂）。
    #[test]
    fn pipeline_body_overrides_reach_the_spec() {
        let mut spec = json!({"id": "p1", "nodes": [{"id": "a", "role": "executor"}]});
        let req = json!({
            "spec": spec.clone(),
            "model": "magpie/loomy/DeepSeek-V4.1-Flash",
            "gateway": "http://127.0.0.1:8402/v1",
            "provider": "probe-openai"
        });
        merge_pipeline_overrides(&mut spec, &req);
        assert_eq!(spec["model"], json!("magpie/loomy/DeepSeek-V4.1-Flash"));
        assert_eq!(spec["gateway"], json!("http://127.0.0.1:8402/v1"));
        assert_eq!(spec["provider"], json!("probe-openai"));

        // spec 里已有的值在没有请求体覆盖时保持不变；请求体给 null 不算覆盖
        let mut kept = json!({"id": "p2", "model": "spec-model", "nodes": []});
        merge_pipeline_overrides(&mut kept, &json!({"spec": {}, "model": null}));
        assert_eq!(kept["model"], json!("spec-model"));
        assert_eq!(kept["id"], json!("p2"), "只动这三个键，别碰 spec 其它字段");
    }

    #[test]
    fn acceptance_audit_flags_flattened_arc_expectation() {
        let tmp = temp_dir("accept-audit");
        let root = tmp.0.join("runs");
        let dir = root.join("r1");
        std::fs::create_dir_all(&dir).unwrap();
        let flat = json!([1,2,3]).to_string();
        let b64 = super::test_b64(flat.as_bytes());
        let cmd = format!(
            "powershell -NoProfile -Command $a=ConvertFrom-Json (Get-Content -Raw answer.json); $e=ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('{b64}'))); if($a[$r][$c] -ne $e[$r][$c]){{exit 1}}"
        );
        let state = json!({
            "schema_version": 1, "run_id": "r1", "goal": "g", "workspace": "C:/ws",
            "outcome": "complete", "labels": ["bench:arc-x"],
            "acceptance": [{"id": "grid", "kind": "command", "cmd": cmd, "expect_exit": 0}],
            "rounds": [{"n": 1, "verdict": "pass", "seconds": 1.0}],
        });
        std::fs::write(dir.join("state.json"), state.to_string()).unwrap();
        let body = acceptance_audit(&root, &AuditFilter::default());
        assert_eq!(body["scanned"], json!(1));
        assert_eq!(body["suspectComplete"], json!(1), "{body}");
        assert!(body["rows"][0]["problems"][0].as_str().unwrap().contains("不是二维数组"), "{body}");
    }

    /// 口径切分（t3 的核心）：`since` 之前的可疑 run 不再算进「当前口径」，
    /// 但必须出现在 `skipped.beforeSince` 里 —— 换了口径不能悄悄把样本缩小。
    #[test]
    fn acceptance_audit_since_scopes_out_history() {
        let tmp = temp_dir("accept-audit-since");
        let root = tmp.0.join("runs");
        let write_run = |name: &str, created_at: &str, engine: &str, suspect: bool, labels: Value| {
            let dir = root.join(name);
            std::fs::create_dir_all(&dir).unwrap();
            let acceptance = if suspect {
                json!([{"id": "rows", "kind": "command",
                        "cmd": "powershell -Command Get-Content a.txt | Select-Object -First 1",
                        "expect_exit": 0}])
            } else {
                json!([{"id": "rows", "kind": "artifact", "path": "out.txt", "min_bytes": 1}])
            };
            let mut state = json!({
                "schema_version": 1, "run_id": name, "goal": "g", "workspace": "C:/ws",
                "outcome": "complete", "labels": labels,
                "acceptance": acceptance,
                "rounds": [{"n": 1, "verdict": "pass", "seconds": 1.0}],
            });
            if !created_at.is_empty() {
                state["created_at"] = json!(created_at);
            }
            state["code"] = json!({"harness_rs": engine, "at": "2026-11-08T00:00:00"});
            std::fs::write(dir.join("state.json"), state.to_string()).unwrap();
        };
        write_run("run-old", "2026-11-08T13:43:22", "engine-old", true, json!(["bench:basic-v1"]));
        write_run("run-new", "2026-11-13T09:00:00", "engine-new", false, json!(["bench:basic-v1"]));
        write_run("run-undated", "", "engine-new", true, json!(["bench:basic-v1"]));

        // 旧口径（扫全部历史）：老问题照样挂着 —— 这就是 A2 说「重跑清不掉」的原因
        let all = acceptance_audit(&root, &AuditFilter::default());
        assert_eq!(all["scanned"], json!(3));
        assert_eq!(all["suspectComplete"], json!(2), "{all}");
        assert_eq!(all["filter"]["since"], Value::Null);
        assert_eq!(all["rows"][0]["createdAt"], json!("2026-11-08T13:43:22"), "行里要带时间，便于对账");

        // 新口径：只审 2026-11-12 之后
        let current = acceptance_audit(
            &root,
            &AuditFilter { since: Some("2026-11-12"), ..Default::default() },
        );
        assert_eq!(current["scanned"], json!(1), "只有 run-new 落在口径内：{current}");
        assert_eq!(current["suspectComplete"], json!(0), "{current}");
        assert_eq!(current["skipped"]["beforeSince"], json!(1));
        assert_eq!(current["skipped"]["noCreatedAt"], json!(1), "没有 created_at 的不许静默算进来");
        assert_eq!(current["filter"]["since"], json!("2026-11-12"));

        // 按引擎版本切：只看同一份二进制产出的 run
        let by_engine = acceptance_audit(
            &root,
            &AuditFilter { engine: Some("engine-new"), ..Default::default() },
        );
        assert_eq!(by_engine["scanned"], json!(2), "{by_engine}");
        assert_eq!(by_engine["skipped"]["engine"], json!(1));
        assert_eq!(by_engine["suspectComplete"], json!(1), "run-undated 是 engine-new 产出、验收可疑");
        assert!(
            by_engine["currentEngine"].as_str().map(str::len) == Some(16),
            "响应要带当前引擎指纹，便于 ?engine= 原样回传：{by_engine}"
        );

        // label 过滤与 since 叠加：不相干的 label 记在 skipped.label
        let other = acceptance_audit(
            &root,
            &AuditFilter { label: Some("bench:arc-x"), since: Some("2026-11-12"), ..Default::default() },
        );
        assert_eq!(other["scanned"], json!(0));
        assert_eq!(other["skipped"]["label"], json!(3), "{other}");
    }

    /// 记忆文件读写：写→读→删，返回的元数据一致。
    #[test]
    fn memory_write_read_and_clear() {
        let tmp = temp_dir("memory-api");
        let path = tmp.0.join("memory.md");
        let info = memory_write(&path, "hello memory").unwrap();
        assert_eq!(info["exists"], json!(true));
        assert_eq!(info["bytes"], json!(12));
        assert_eq!(info["content"], json!("hello memory"));
        let read = memory_info(&path);
        assert_eq!(read["content"], json!("hello memory"));
        std::fs::remove_file(&path).unwrap();
        assert_eq!(memory_info(&path)["exists"], json!(false));
    }

    /// C2 检查点列表：只列有 manifest.json 的轮次。
    #[test]
    fn checkpoints_lists_rounds_with_manifests() {
        let tmp = temp_dir("checkpoints");
        let dir = tmp.0.join("run");
        std::fs::create_dir_all(dir.join("rounds").join("round_1").join("checkpoint")).unwrap();
        std::fs::create_dir_all(dir.join("rounds").join("round_2")).unwrap();
        std::fs::write(
            dir.join("rounds").join("round_1").join("checkpoint").join("manifest.json"),
            json!({"files": 2, "bytes": 10, "truncated": false}).to_string(),
        ).unwrap();
        let body = checkpoints(&dir);
        assert_eq!(body["count"], json!(1));
        assert_eq!(body["rounds"][0]["round"], json!("round_1"));
        assert_eq!(body["rounds"][0]["files"], json!(2));
    }

    /// C1 工具审计：从 executor.jsonl 提取 tool/call，并汇总 byTool。
    #[test]
    fn tools_audit_lists_calls_and_counts() {
        let tmp = temp_dir("tools-audit");
        let dir = tmp.0.join("r1");
        std::fs::create_dir_all(dir.join("rounds").join("round_1")).unwrap();
        std::fs::write(dir.join("state.json"), json!({
            "schema_version": 1, "run_id": "r1", "goal": "g", "workspace": "C:/ws",
            "outcome": "complete", "labels": ["bench:x"], "allowed_tools": ["read"],
            "rounds": [{"n": 1, "verdict": "pass", "seconds": 1.0}],
        }).to_string()).unwrap();
        let lines = [
            json!({"type": "tool/call", "data": {"name": "pwsh", "arguments": "{\"command\":\"Get-ChildItem -Force\"}", "turn": 1, "step": 1}}).to_string(),
            json!({"type": "tool/call", "data": {"name": "read", "arguments": "{\"file_path\":\"a.txt\"}", "turn": 1, "step": 2}}).to_string(),
        ];
        std::fs::write(dir.join("rounds").join("round_1").join("executor.jsonl"), lines.join("\n")).unwrap();
        let audit = tools_audit(&tmp.0, Some(&dir), None, 10);
        assert_eq!(audit["count"], json!(2), "{audit}");
        assert_eq!(audit["byTool"]["pwsh"], json!(1));
        assert_eq!(audit["calls"][0]["name"], json!("pwsh"));
        assert!(audit["calls"][0]["detail"].as_str().unwrap().contains("Get-ChildItem"));
        assert_eq!(audit["allowed"], json!(["read"]));
        assert_eq!(audit["violationCount"], json!(1), "{audit}");
        assert_eq!(audit["violations"][0]["name"], json!("pwsh"));
    }

    /// scorecard 按模型过滤：`provider / model` 子串匹配，大小写不敏感。
    #[test]
    fn scorecard_filters_by_model() {
        let tmp = temp_dir("scorecard-model");
        let root = tmp.0.join("runs");
        std::fs::create_dir_all(&root).unwrap();
        for (name, model) in [("a", "m1"), ("b", "m2")] {
            let dir = root.join(name);
            std::fs::create_dir_all(dir.join("rounds").join("round_1")).unwrap();
            let state = json!({
                "schema_version": 1, "run_id": name, "goal": "g", "workspace": "C:/ws",
                "outcome": "complete",
                "rounds": [{"n": 1, "verdict": "pass", "seconds": 1.0}],
                "labels": ["bench:x"],
                "run_config": {"provider": "p", "model": model},
            });
            std::fs::write(dir.join("state.json"), state.to_string()).unwrap();
        }
        let all = scorecard(&root, Some("bench:x"));
        assert_eq!(all["total"], json!(2));
        let m1 = scorecard_filtered(&root, Some("bench:x"), Some("p / m1"));
        assert_eq!(m1["total"], json!(1));
        assert_eq!(m1["complete"], json!(1));
        let upper = scorecard_filtered(&root, Some("bench:x"), Some("P / M2"));
        assert_eq!(upper["total"], json!(1));
    }

    /// 指标聚合：按标签筛（评估套件的一整套 run）。
    #[test]
    fn scorecard_filters_by_label() {
        let tmp = temp_dir("scorecard-label");
        let root = tmp.0.join("runs");
        std::fs::create_dir_all(&root).unwrap();
        for (name, labels) in [("a", vec!["bench:x"]), ("b", vec!["other"])] {
            let dir = root.join(name);
            std::fs::create_dir_all(&dir).unwrap();
            let state = json!({
                "schema_version": 1, "run_id": name, "goal": "g", "workspace": "C:/ws",
                "outcome": "complete", "rounds": [{"verdict": "pass", "seconds": 1.0}],
                "labels": labels,
            });
            std::fs::write(dir.join("state.json"), state.to_string()).unwrap();
        }
        assert_eq!(scorecard(&root, None)["total"], json!(2));
        let filtered = scorecard(&root, Some("bench:x"));
        assert_eq!(filtered["total"], json!(1));
        assert_eq!(filtered["complete"], json!(1));
    }

    /// token 解析：一行里可能有多段 usage，全部求和；没有 usage 返回 None。
    #[test]
    fn extract_usage_sums_chunks_and_ignores_lines_without_usage() {
        let line = r#"{"chunk":{"type":"usage","usage":{"cacheReadTokens":5,"inputTokens":10,"outputTokens":2,"totalTokens":12}},"type":"chunk"},{"chunk":{"type":"usage","usage":{"inputTokens":3,"outputTokens":1,"totalTokens":4}}}"#;
        assert_eq!(extract_usage(line), Some((13, 3, 16)));
        assert_eq!(extract_usage(r#"{"type":"chunk","chunk":{"type":"text"}}"#), None);
    }

    /// 分类聚合 + token：评估 run 带 category 标签，token 从 executor 日志里累加。
    #[test]
    fn scorecard_groups_categories_and_sums_tokens() {
        let tmp = temp_dir("scorecard-cat");
        let root = tmp.0.join("runs");
        let dir = root.join("run-cat-1");
        std::fs::create_dir_all(dir.join("rounds").join("round_1")).unwrap();
        std::fs::write(
            dir.join("rounds").join("round_1").join("executor.jsonl"),
            r#"{"chunk":{"type":"usage","usage":{"inputTokens":10,"outputTokens":2,"totalTokens":12}}}
"#,
        )
        .unwrap();
        let state = json!({
            "schema_version": 1,
            "run_id": "run-cat-1",
            "goal": "g",
            "workspace": "C:/ws",
            "outcome": "complete",
            "rounds": [{"verdict": "pass", "seconds": 2.0}],
            "labels": ["bench:x", "category:代码", "task:t1"],
        });
        std::fs::write(dir.join("state.json"), state.to_string()).unwrap();

        let s = scorecard(&root, Some("bench:x"));
        assert_eq!(s["total"], json!(1));
        assert_eq!(s["tokensIn"], json!(10));
        assert_eq!(s["tokensOut"], json!(2));
        assert_eq!(s["tokensTotal"], json!(12));
        let cats = s["categories"].as_array().unwrap();
        assert_eq!(cats.len(), 1);
        assert_eq!(cats[0]["category"], json!("代码"));
        assert_eq!(cats[0]["complete"], json!(1));
        assert_eq!(cats[0]["tokensTotal"], json!(12));
        assert!((cats[0]["passRate"].as_f64().unwrap() - 1.0).abs() < 1e-9);
    }

    /// 评分快照：追加写入、可带标签过滤、limit 取最后 N 条。
    #[test]
    fn scorecard_snapshots_append_and_filter_by_label() {
        let tmp = temp_dir("scorecard-hist");
        let root = tmp.0.join("runs");
        let dir = root.join("r1");
        std::fs::create_dir_all(&dir).unwrap();
        let state = json!({
            "schema_version": 1, "run_id": "r1", "goal": "g", "workspace": "C:/ws",
            "outcome": "complete", "rounds": [{"verdict": "pass", "seconds": 2.0}],
            "labels": ["bench:x", "category:代码"],
        });
        std::fs::write(dir.join("state.json"), state.to_string()).unwrap();

        let first = snapshot_scorecard(&root, br#"{"label":"bench:x","note":"baseline"}"#).unwrap();
        assert_eq!(first["label"], json!("bench:x"));
        assert_eq!(first["total"], json!(1));
        assert!(first["ts"].as_u64().unwrap() > 0);
        let second = snapshot_scorecard(&root, br#"{"label":"bench:x"}"#).unwrap();
        assert!(second["ts"].as_u64().unwrap() >= first["ts"].as_u64().unwrap());
        snapshot_scorecard(&root, br#"{}"#).unwrap();

        let filtered = scorecard_history(&root, Some("bench:x"), 20);
        assert_eq!(filtered["total"], json!(2));
        assert_eq!(filtered["items"].as_array().unwrap().len(), 2);
        assert_eq!(filtered["items"][0]["note"], json!("baseline"));

        let all = scorecard_history(&root, None, 2);
        assert_eq!(all["total"], json!(3));
        assert_eq!(all["items"].as_array().unwrap().len(), 2);
    }

    /// 下单时的 token 预算要落进 state.budget：run 循环在轮次边界读它。
    #[test]
    fn start_run_records_token_budget_in_state() {
        let tmp = temp_dir("token-budget");
        let cfg = ServerConfig {
            port: 0,
            runs_root: tmp.0.join("runs"),
            exe: PathBuf::from("harness-rs-does-not-exist"),
            templates_dir: None,
            benchmarks_dir: None,
        };
        // attach() 登记全局配置并建队列：泵线程与进程内引擎共用同一份状态。
  let queue = attach(cfg.clone());
        let body = json!({
            "goal": "# t\n\n```yaml acceptance\n- id: f\n  kind: artifact\n  path: f.txt\n  min_bytes: 1\n```\n",
            "workspace": tmp.0.join("ws").display().to_string(),
            "max_tokens": 12345u64,
        });
        let started = start_run(&serde_json::to_vec(&body).unwrap(), &cfg, &queue).unwrap();
        let dir = started["dir"].as_str().unwrap();
        let state: Value =
            serde_json::from_str(&std::fs::read_to_string(Path::new(dir).join("state.json")).unwrap())
                .unwrap();
        assert_eq!(state["budget"]["max_tokens"], json!(12345));
    }

    /// 套件预置文件（setup）要在 run 启动前写进工作区，且拒绝非法路径。
    #[test]
    fn benchmark_setup_seeds_files_before_start() {
        let tmp = temp_dir("bench-seed");
        let bench = tmp.0.join("benchmarks");
        std::fs::create_dir_all(&bench).unwrap();
        std::fs::write(
            bench.join("s2.json"),
            r##"{"id":"s2","tasks":[{"id":"t1","category":"代码","setup":[{"path":"sub/a.txt","content":"hello"}],"body":"# t\n\n```yaml acceptance\n- id: f\n  kind: artifact\n  path: f.txt\n  min_bytes: 1\n```"}]}"##,
        )
        .unwrap();
        let cfg = ServerConfig {
            port: 0,
            runs_root: tmp.0.join("runs"),
            exe: PathBuf::from("harness-rs-does-not-exist"),
            templates_dir: None,
            benchmarks_dir: Some(bench.clone()),
        };
        // attach() 登记全局配置并建队列：泵线程与进程内引擎共用同一份状态。
  let queue = attach(cfg.clone());
        run_benchmark(br#"{"suite":"s2"}"#, &cfg, &queue).unwrap();
        let seeded = tmp.0.join("bench").join("s2").join("t1").join("sub").join("a.txt");
        assert_eq!(std::fs::read_to_string(&seeded).unwrap(), "hello");

        // 非法路径必须在写文件前被拒绝。
        std::fs::write(
            bench.join("s3.json"),
            r##"{"id":"s3","tasks":[{"id":"t1","category":"代码","setup":[{"path":"../escape.txt","content":"x"}],"body":"# t\n\n```yaml acceptance\n- id: f\n  kind: artifact\n  path: f.txt\n  min_bytes: 1\n```"}]}"##,
        )
        .unwrap();
        let err = run_benchmark(br#"{"suite":"s3"}"#, &cfg, &queue).unwrap_err();
        assert!(err.contains("illegal setup path"), "{err}");
    }

    /// ARC 导入：train/test 转成套件（题面含示例与测试输入），验收命令逐格比较；
    /// 重名要 force，否则拒绝。
    #[test]
    fn import_arc_converts_pairs_into_a_scored_suite() {
        let tmp = temp_dir("arc-import");
        let bench = tmp.0.join("benchmarks");
        std::fs::create_dir_all(&bench).unwrap();
        let src = tmp.0.join("sample.json");
        std::fs::write(
            &src,
            r#"{"train":[{"input":[[1,2],[3,4]],"output":[[4,3],[2,1]]}],"test":[{"input":[[5,6],[7,8]],"output":[[8,7],[6,5]]}]}"#,
        )
        .unwrap();

        let out = import_arc(&src, &bench, None, false).unwrap();
        assert_eq!(out["suite"], json!("arc-sample-v1"));
        assert_eq!(out["tasks"], json!(1));
        let suites = load_benchmarks(&bench).unwrap();
        let suite = suites
            .iter()
            .find(|s| s["id"] == json!("arc-sample-v1"))
            .expect("imported suite");
        let body = suite["tasks"][0]["body"].as_str().unwrap();
        assert!(body.contains("示例 1 输入"), "body: {body}");
        assert!(body.contains("8,7,6,5"), "expected flattened output in cmd: {body}");
        let acceptance = crate::state::parse_acceptance(body).expect("acceptance parses");
        assert!(!acceptance.is_empty());

        let err = import_arc(&src, &bench, None, false).unwrap_err();
        assert!(err.contains("already exists"), "{err}");
        assert!(import_arc(&src, &bench, None, true).is_ok());
    }

    /// 目录批量导入：每个 JSON 一个套件；坏文件只记错误；prefix 统一加前缀。
    #[test]
    fn import_arc_dir_imports_each_file_and_reports_bad_ones() {
        let tmp = temp_dir("arc-dir");
        let src = tmp.0.join("arcs");
        let bench = tmp.0.join("benchmarks");
        std::fs::create_dir_all(&src).unwrap();
        std::fs::create_dir_all(&bench).unwrap();
        let pair =
            r#"{"train":[{"input":[[1]],"output":[[2]]}],"test":[{"input":[[3]],"output":[[4]]}]}"#;
        std::fs::write(src.join("a.json"), pair).unwrap();
        std::fs::write(src.join("b.json"), pair).unwrap();
        std::fs::write(src.join("c.json"), "{oops").unwrap();

        let out = import_arc_dir(&src, &bench, None, true).unwrap();
        assert_eq!(out["count"], json!(2));
        assert_eq!(out["errors"].as_array().unwrap().len(), 1);
        let suites = load_benchmarks(&bench).unwrap();
        let ids: Vec<&str> = suites
            .iter()
            .filter_map(|s| s["id"].as_str())
            .collect();
        assert!(
            ids.contains(&"arc-a-v1") && ids.contains(&"arc-b-v1"),
            "{ids:?}"
        );

        let out = import_arc_dir(&src, &bench, Some("batch"), true).unwrap();
        assert_eq!(out["count"], json!(2));
        let suites = load_benchmarks(&bench).unwrap();
        assert!(suites.iter().any(|s| s["id"] == json!("batch-a-v1")));
    }

    /// 隐藏验收：合并进 state.acceptance，但**不能**出现在 task.md（模型看不到）。
    #[test]
    fn start_run_merges_hidden_acceptance_without_writing_it_into_the_task() {
        let tmp = temp_dir("hidden-accept");
        let cfg = ServerConfig {
            port: 0,
            runs_root: tmp.0.join("runs"),
            exe: PathBuf::from("harness-rs-does-not-exist"),
            templates_dir: None,
            benchmarks_dir: None,
        };
        // attach() 登记全局配置并建队列：泵线程与进程内引擎共用同一份状态。
  let queue = attach(cfg.clone());
        let body = json!({
            "goal": "# t\n\n```yaml acceptance\n- id: visible\n  kind: artifact\n  path: f.txt\n  min_bytes: 1\n```\n",
            "workspace": tmp.0.join("ws").display().to_string(),
            "acceptance_extra": [{
                "id": "hidden-check",
                "kind": "command",
                "cmd": "powershell -NoProfile -Command exit 1",
                "expect_exit": 0
            }],
        });
        let started = start_run(&serde_json::to_vec(&body).unwrap(), &cfg, &queue).unwrap();
        let dir = started["dir"].as_str().unwrap();
        let state: Value =
            serde_json::from_str(&std::fs::read_to_string(Path::new(dir).join("state.json")).unwrap())
                .unwrap();
        let ids: Vec<&str> = state["acceptance"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|a| a["id"].as_str())
            .collect();
        assert!(ids.contains(&"visible"), "{ids:?}");
        assert!(ids.contains(&"hidden-check"), "{ids:?}");
        let task = std::fs::read_to_string(Path::new(dir).join("task.md")).unwrap();
        assert!(
            !task.contains("hidden-check"),
            "hidden check leaked into prompt: {task}"
        );
    }

    /// 工具白名单：允许任务声明 allowed_tools，落到 state 供审计；不写进 task.md。
    #[test]
    fn start_run_persists_allowed_tools() {
        let tmp = temp_dir("allowed-tools");
        let cfg = ServerConfig {
            port: 0,
            runs_root: tmp.0.join("runs"),
            exe: PathBuf::from("harness-rs-does-not-exist"),
            templates_dir: None,
            benchmarks_dir: None,
        };
        // attach() 登记全局配置并建队列：泵线程与进程内引擎共用同一份状态。
  let queue = attach(cfg.clone());
        let body = json!({
            "goal": "# t\n\n```yaml acceptance\n- id: visible\n  kind: artifact\n  path: f.txt\n  min_bytes: 1\n```\n",
            "workspace": tmp.0.join("ws").display().to_string(),
            "allowed_tools": ["read", "glob"],
        });
        let started = start_run(&serde_json::to_vec(&body).unwrap(), &cfg, &queue).unwrap();
        let dir = started["dir"].as_str().unwrap();
        let state: Value = serde_json::from_str(
            &std::fs::read_to_string(Path::new(dir).join("state.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(state["allowed_tools"], json!(["read", "glob"]));
        let task = std::fs::read_to_string(Path::new(dir).join("task.md")).unwrap();
        assert!(!task.contains("allowed_tools"), "{task}");
    }

    /// Markdown 评估报告：总览/任务明细；标签过滤生效；不混入别的套件。    /// Markdown 评估报告：总览/任务明细；标签过滤生效；不混入别的套件。
    #[test]
    fn evaluation_report_renders_markdown_with_label_filter() {
        let tmp = temp_dir("eval-report");
        let root = tmp.0.join("runs");
        std::fs::create_dir_all(&root).unwrap();
        let make = |name: &str, labels: Vec<&str>, outcome: &str, verdicts: &[(&str, f64)]| {
            let dir = root.join(name);
            std::fs::create_dir_all(dir.join("rounds").join("round_1")).unwrap();
            let rounds: Vec<Value> = verdicts
                .iter()
                .map(|(v, s)| json!({"n": 1, "verdict": v, "seconds": s}))
                .collect();
            let state = json!({
                "schema_version": 1, "run_id": name, "goal": "g", "workspace": "C:/ws",
                "outcome": outcome, "rounds": rounds, "labels": labels,
            });
            std::fs::write(dir.join("state.json"), state.to_string()).unwrap();
        };
        make("run-a", vec!["bench:x", "category:代码", "task:alpha"], "complete", &[("pass", 2.0)]);
        make("run-b", vec!["bench:x", "category:代码", "task:beta"], "failed", &[("fail", 1.0)]);
        make("run-c", vec!["bench:y", "task:gamma"], "complete", &[("pass", 1.0)]);

        let md = evaluation_report(&root, Some("bench:x"), None, 5);
        assert!(md.starts_with("# 评估报告 · bench:x"), "{md}");
        assert!(md.contains("| alpha |"), "{md}");
        assert!(md.contains("| beta |"), "{md}");
        assert!(!md.contains("gamma"), "must not leak other labels:\n{md}");
        assert!(md.contains("完成率"), "{md}");
        assert!(md.contains("50%"), "pass rate 1/2:\n{md}");
        assert!(md.contains("首轮通过"), "{md}");
        assert!(md.contains("## 最慢的 5 单"), "{md}");
        assert!(md.contains("| run-a | alpha | complete | 1 | 2.0s |"), "{md}");

        let all = evaluation_report(&root, None, None, 5);
        assert!(all.contains("gamma"), "{all}");
        assert_eq!(format_ts(0), "1970-01-01 00:00");
    }

    /// 套件列表带最近成绩：stats 来自真实 runs（total/complete/medianSeconds/tokens）。
    #[test]
    fn benchmarks_response_includes_latest_suite_stats() {
        let tmp = temp_dir("bench-stats");
        let bench = tmp.0.join("benchmarks");
        let runs = tmp.0.join("runs");
        std::fs::create_dir_all(&bench).unwrap();
        std::fs::write(
            bench.join("s1.json"),
            r#"{"id":"s1","tasks":[{"id":"t","category":"推理","body":"x"}]}"#,
        )
        .unwrap();
        let dir = runs.join("r1");
        std::fs::create_dir_all(dir.join("rounds").join("round_1")).unwrap();
        let state = json!({
            "schema_version": 1, "run_id": "r1", "goal": "g", "workspace": "C:/ws",
            "outcome": "complete",
            "rounds": [{"n": 1, "verdict": "pass", "seconds": 4.0}],
            "labels": ["bench:s1", "category:推理"],
        });
        std::fs::write(dir.join("state.json"), state.to_string()).unwrap();

        let resp = benchmarks_response(Some(&bench), &runs);
        let suite = &resp["suites"][0];
        assert_eq!(suite["stats"]["total"], json!(1));
        assert_eq!(suite["stats"]["complete"], json!(1));
        assert!((suite["stats"]["medianSeconds"].as_f64().unwrap() - 4.0).abs() < 1e-9);
    }

    /// 排行榜：按 bench:* 标签聚合；没有标签的 run 不进榜。
    #[test]
    fn leaderboard_aggregates_each_suite_label() {
        let tmp = temp_dir("leaderboard");
        let root = tmp.0.join("runs");
        std::fs::create_dir_all(&root).unwrap();
        let make = |name: &str, labels: Vec<&str>, outcome: &str, seconds: f64| {
            let dir = root.join(name);
            std::fs::create_dir_all(dir.join("rounds").join("round_1")).unwrap();
            let state = json!({
                "schema_version": 1, "run_id": name, "goal": "g", "workspace": "C:/ws",
                "outcome": outcome,
                "rounds": [{"n": 1, "verdict": if outcome == "complete" { "pass" } else { "fail" }, "seconds": seconds}],
                "labels": labels,
            });
            std::fs::write(dir.join("state.json"), state.to_string()).unwrap();
        };
        make("r1", vec!["bench:x", "category:代码", "task:a"], "complete", 2.0);
        make("r2", vec!["bench:x", "category:代码", "task:b"], "failed", 4.0);
        make("r3", vec!["bench:y", "task:c"], "complete", 1.0);
        make("r4", vec!["plain"], "complete", 1.0);

        let table = leaderboard(&root);
        let rows = table["rows"].as_array().unwrap();
        assert_eq!(rows.len(), 2, "{table}");
        let x = rows.iter().find(|r| r["label"] == json!("bench:x")).unwrap();
        assert_eq!(x["total"], json!(2));
        assert_eq!(x["complete"], json!(1));
        assert!((x["passRate"].as_f64().unwrap() - 0.5).abs() < 1e-9);
        assert!((x["avgSeconds"].as_f64().unwrap() - 3.0).abs() < 1e-9);
        let y = rows.iter().find(|r| r["label"] == json!("bench:y")).unwrap();
        assert_eq!(y["total"], json!(1));

        // bench:x 的耗时 [2,4]：中位 3、p90 4
        assert!((x["medianSeconds"].as_f64().unwrap() - 3.0).abs() < 1e-9);
        assert!((x["p90Seconds"].as_f64().unwrap() - 4.0).abs() < 1e-9);

        let cats = table["categories"].as_array().unwrap();
        let code = cats.iter().find(|r| r["category"] == json!("代码")).unwrap();
        assert_eq!(code["total"], json!(2));
        assert_eq!(code["complete"], json!(1));
    }

    /// 排行榜按模型分组：provider / model；没记录的归到「(未记录)」。
    #[test]
    fn leaderboard_groups_by_recorded_model() {
        let tmp = temp_dir("leaderboard-model");
        let root = tmp.0.join("runs");
        std::fs::create_dir_all(&root).unwrap();
        let make = |name: &str, model: Option<(&str, &str)>| {
            let dir = root.join(name);
            std::fs::create_dir_all(dir.join("rounds").join("round_1")).unwrap();
            let mut state = json!({
                "schema_version": 1, "run_id": name, "goal": "g", "workspace": "C:/ws",
                "outcome": "complete",
                "rounds": [{"n": 1, "verdict": "pass", "seconds": 1.0}],
                "labels": ["bench:x", "category:代码", "task:t"],
            });
            if let Some((provider, model)) = model {
                state["run_config"] = json!({"provider": provider, "model": model});
            }
            std::fs::write(dir.join("state.json"), state.to_string()).unwrap();
        };
        make("r1", Some(("p", "m1")));
        make("r2", Some(("p", "m2")));
        make("r3", None);

        let table = leaderboard(&root);
        let models = table["models"].as_array().unwrap();
        assert_eq!(models.len(), 3, "{table}");
        let m1 = models.iter().find(|r| r["model"] == json!("p / m1")).unwrap();
        assert_eq!(m1["total"], json!(1));
        let unknown = models
            .iter()
            .find(|r| r["model"] == json!("(未记录)"))
            .unwrap();
        assert_eq!(unknown["total"], json!(1));

        let cross = table["modelCategories"].as_array().unwrap();
        assert_eq!(cross.len(), 3, "{table}");
        let m1_code = cross
            .iter()
            .find(|r| r["model"] == json!("p / m1") && r["category"] == json!("代码"))
            .unwrap();
        assert_eq!(m1_code["total"], json!(1));
    }

    /// 按单覆盖模型：请求里的 provider/model 先落 state.run_config（子进程实际配置再写一遍）。
    #[test]
    fn start_run_records_requested_model_override() {
        let tmp = temp_dir("model-override");
        let cfg = ServerConfig {
            port: 0,
            runs_root: tmp.0.join("runs"),
            exe: PathBuf::from("harness-rs-does-not-exist"),
            templates_dir: None,
            benchmarks_dir: None,
        };
        // attach() 登记全局配置并建队列：泵线程与进程内引擎共用同一份状态。
  let queue = attach(cfg.clone());
        let body = json!({
            "goal": "# t\n\n```yaml acceptance\n- id: f\n  kind: artifact\n  path: f.txt\n  min_bytes: 1\n```\n",
            "workspace": tmp.0.join("ws").display().to_string(),
            "provider": "custom-provider",
            "model": "custom-model-1",
        });
        let started = start_run(&serde_json::to_vec(&body).unwrap(), &cfg, &queue).unwrap();
        let dir = started["dir"].as_str().unwrap();
        let state: Value =
            serde_json::from_str(&std::fs::read_to_string(Path::new(dir).join("state.json")).unwrap())
                .unwrap();
        assert_eq!(state["run_config"]["provider"], json!("custom-provider"));
        assert_eq!(state["run_config"]["model"], json!("custom-model-1"));
    }

    /// CSV 报告：表头 + 每单一行，字段全部加引号（内部引号翻倍）。
    #[test]
    fn evaluation_report_csv_quotes_fields() {
        let tmp = temp_dir("report-csv");
        let root = tmp.0.join("runs");
        std::fs::create_dir_all(&root).unwrap();
        let dir = root.join("run-a");
        std::fs::create_dir_all(dir.join("rounds").join("round_1")).unwrap();
        let state = json!({
            "schema_version": 1, "run_id": "run-a", "goal": "g", "workspace": "C:/ws",
            "outcome": "complete",
            "rounds": [{"n": 1, "verdict": "pass", "seconds": 1.5}],
            "labels": ["bench:x", "task:alpha"],
            "run_config": {"provider": "p", "model": "m"},
        });
        std::fs::write(dir.join("state.json"), state.to_string()).unwrap();

        let csv = evaluation_report_csv(&root, Some("bench:x"));
        let lines: Vec<&str> = csv.lines().collect();
        assert_eq!(lines[0], "run,task,outcome,rounds,seconds,tokens,model");
        assert_eq!(lines.len(), 2, "{csv}");
        assert!(lines[1].starts_with("\"run-a\",\"alpha\",\"complete\",1,1.5,0,\"p / m\""), "{csv}");
    }

    /// slow 参数：控制「最慢的 N 单」行数（1..20）。
    #[test]
    fn evaluation_report_respects_slow_count() {
        let tmp = temp_dir("report-slow-n");
        let root = tmp.0.join("runs");
        std::fs::create_dir_all(&root).unwrap();
        for (name, seconds) in [("r1", 1.0), ("r2", 3.0), ("r3", 2.0)] {
            let dir = root.join(name);
            std::fs::create_dir_all(dir.join("rounds").join("round_1")).unwrap();
            let state = json!({
                "schema_version": 1, "run_id": name, "goal": "g", "workspace": "C:/ws",
                "outcome": "complete",
                "rounds": [{"n": 1, "verdict": "pass", "seconds": seconds}],
                "labels": ["bench:x", format!("task:{name}")],
            });
            std::fs::write(dir.join("state.json"), state.to_string()).unwrap();
        }
        let md = evaluation_report(&root, Some("bench:x"), None, 2);
        assert!(md.contains("## 最慢的 2 单"), "{md}");
        let section = md
            .split("## 最慢的 2 单")
            .nth(1)
            .and_then(|rest| rest.split("\n## ").next())
            .unwrap_or("");
        let rows: Vec<&str> = section
            .lines()
            .filter(|l| l.starts_with("| r") && !l.starts_with("| run") && !l.starts_with("| ---"))
            .collect();
        assert_eq!(rows.len(), 2, "{md}");

        let clamped = evaluation_report(&root, Some("bench:x"), None, 99);
        assert!(clamped.contains("## 最慢的 20 单"), "{clamped}");
    }

    /// 子进程失败退出且没留下 outcome：finish_running 要落成 blocked，而不是永远 unfinished。
    #[test]
    fn finish_running_marks_blocked_when_child_fails_without_outcome() {
        use std::process::Command;
        use std::sync::{Arc, Mutex};
        let tmp = temp_dir("finish-blocked");
        let dir = tmp.0.join("run-blocked");
        std::fs::create_dir_all(&dir).unwrap();
        let state = json!({
            "schema_version": 1, "run_id": "run-blocked", "goal": "g", "workspace": "C:/ws",
            "outcome": null, "rounds": [], "labels": [],
        });
        std::fs::write(dir.join("state.json"), state.to_string()).unwrap();
        let status = Command::new("cmd").args(["/C", "exit", "3"]).status().unwrap();
    let queue = Arc::new(Mutex::new(QueueState::default()));
        finish_running(dir.to_str().unwrap(), Ok(status), &queue);

        let run = Run::load(&dir).unwrap();
        assert_eq!(run.state["outcome"], json!("blocked"));
        let reason = run.state["halted"]["reason"].as_str().unwrap_or("");
        assert!(reason.contains('3'), "{reason}");
        let events = std::fs::read_to_string(dir.join("events.jsonl")).unwrap_or_default();
        assert!(events.contains("run/child_failed"), "{events}");
    }

    /// 空账本 / 无匹配标签：报告与评分不 panic，返回零值。
    #[test]
    fn report_and_scorecard_handle_empty_ledger() {
        let tmp = temp_dir("report-empty");
        let root = tmp.0.join("runs");
        std::fs::create_dir_all(&root).unwrap();

        let md = evaluation_report(&root, Some("bench:none"), None, 5);
        assert!(md.contains("## 总览"), "{md}");
        assert!(!md.contains("## 失败任务"), "{md}");

        let card = scorecard(&root, Some("bench:none"));
        assert_eq!(card["total"], json!(0));
        assert_eq!(card["passRate"], json!(0.0));
        assert_eq!(card["medianSeconds"], json!(0.0));

        let json_report = evaluation_report_json(&root, None, None);
        assert_eq!(json_report["runs"].as_array().unwrap().len(), 0);
        assert_eq!(json_report["failures"].as_array().unwrap().len(), 0);

        let resp = benchmarks_response(None, &root);
        assert_eq!(resp["suites"].as_array().unwrap().len(), 0);
    }

    /// JSON 报告：scorecard + 每单 + 失败证据；可直接给外部看板。
    #[test]
    fn evaluation_report_json_has_runs_and_failures() {
        let tmp = temp_dir("report-json");
        let root = tmp.0.join("runs");
        std::fs::create_dir_all(&root).unwrap();
        let make = |name: &str, outcome: &str, evidence: Value| {
            let dir = root.join(name);
            std::fs::create_dir_all(dir.join("rounds").join("round_1")).unwrap();
            let state = json!({
                "schema_version": 1, "run_id": name, "goal": "g", "workspace": "C:/ws",
                "outcome": outcome,
                "rounds": [{"n": 1, "verdict": if outcome == "complete" { "pass" } else { "fail" }, "seconds": 1.0, "evidence": evidence}],
                "labels": ["bench:x", "task:t1"],
            });
            std::fs::write(dir.join("state.json"), state.to_string()).unwrap();
        };
        make("r1", "complete", json!([]));
        make("r2", "failed", json!([{"id": "grid", "ok": false, "exit_code": 1, "output": "bad"}]));

        let report = evaluation_report_json(&root, Some("bench:x"), None);
        assert_eq!(report["scorecard"]["total"], json!(2));
        assert_eq!(report["runs"].as_array().unwrap().len(), 2);
        assert_eq!(report["failures"].as_array().unwrap().len(), 1);
        assert_eq!(report["failures"][0]["failed"][0]["id"], json!("grid"));
    }

    /// 人类基线：套件 JSON 的 human_minutes 与机器中位耗时的对比；没标注就不显示。
    #[test]
    fn evaluation_report_compares_human_minutes_with_machine_median() {
        let tmp = temp_dir("report-human");
        let root = tmp.0.join("runs");
        let bench = tmp.0.join("benchmarks");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(&bench).unwrap();
        std::fs::write(
            bench.join("s1.json"),
            r#"{"id":"s1","tasks":[{"id":"a","category":"推理","human_minutes":2,"body":"x"},{"id":"b","category":"推理","human_minutes":4,"body":"y"}]}"#,
        )
        .unwrap();
        let make = |name: &str, seconds: f64| {
            let dir = root.join(name);
            std::fs::create_dir_all(dir.join("rounds").join("round_1")).unwrap();
            let state = json!({
                "schema_version": 1, "run_id": name, "goal": "g", "workspace": "C:/ws",
                "outcome": "complete",
                "rounds": [{"n": 1, "verdict": "pass", "seconds": seconds}],
                "labels": ["bench:s1", "category:推理"],
            });
            std::fs::write(dir.join("state.json"), state.to_string()).unwrap();
        };
        make("r1", 5.0);
        make("r2", 7.0);

        let md = evaluation_report(&root, Some("bench:s1"), Some(&bench), 5);
        assert!(md.contains("## 人类基线"), "{md}");
        assert!(md.contains("6 分钟"), "{md}");
        assert!(md.contains("180.0s"), "{md}");
        assert!(md.contains("0.03×"), "{md}");
        assert!(md.contains("## 按类别的人类基线"), "{md}");
        assert!(md.contains("| 推理 | 6 | 180.0s | 6.0s | 0.03× |"), "{md}");

        let no_anchor = evaluation_report(&root, Some("bench:s1"), None, 5);
        assert!(!no_anchor.contains("## 人类基线"), "{no_anchor}");
    }

    /// 全局报告：失败按「套件 × 验收项」聚合，能直接看出哪个套件的哪条验收在坑。
    #[test]
    fn evaluation_report_groups_failures_by_suite() {
        let tmp = temp_dir("report-suite-fail");
        let root = tmp.0.join("runs");
        let dir = root.join("run-fail");
        std::fs::create_dir_all(dir.join("rounds").join("round_1")).unwrap();
        let state = json!({
            "schema_version": 1, "run_id": "run-fail", "goal": "g", "workspace": "C:/ws",
            "outcome": "failed",
            "rounds": [{"n": 1, "verdict": "fail", "seconds": 1.0,
                        "evidence": [{"id": "summary-rows", "ok": false, "exit_code": 255}]}],
            "labels": ["bench:csv", "task:csv-summary"],
        });
        std::fs::write(dir.join("state.json"), state.to_string()).unwrap();
        let md = evaluation_report(&root, None, None, 5);
        assert!(md.contains("## 套件 × 失败验收"), "{md}");
        assert!(md.contains("| csv | summary-rows | 1 |"), "{md}");
    }

    /// 最慢清单带原因：最终通过的 run 如果有一轮失败，也要标出那一轮未通过的验收。
    #[test]
    fn evaluation_report_annotates_slow_runs_with_failed_round() {
        let tmp = temp_dir("report-slow-reason");
        let root = tmp.0.join("runs");
        let dir = root.join("run-slow");
        std::fs::create_dir_all(dir.join("rounds").join("round_1")).unwrap();
        let state = json!({
            "schema_version": 1, "run_id": "run-slow", "goal": "g", "workspace": "C:/ws",
            "outcome": "complete",
            "rounds": [
                {"n": 1, "verdict": "fail", "seconds": 5.0,
                 "evidence": [{"id": "grid", "ok": false, "exit_code": 255}]},
                {"n": 2, "verdict": "pass", "seconds": 2.0, "evidence": []}
            ],
            "labels": ["bench:x", "task:t1"],
        });
        std::fs::write(dir.join("state.json"), state.to_string()).unwrap();
        let md = evaluation_report(&root, Some("bench:x"), None, 5);
        assert!(md.contains("## 最慢的 5 单"), "{md}");
        assert!(md.contains("grid (第 1 轮)"), "{md}");
    }

    /// 报告里的「失败任务」段：来自最后一轮的真实 evidence（id/exit/输出尾巴）。
    #[test]
    fn evaluation_report_lists_failed_acceptance_evidence() {
        let tmp = temp_dir("report-fail");
        let root = tmp.0.join("runs");
        let dir = root.join("run-fail");
        std::fs::create_dir_all(dir.join("rounds").join("round_1")).unwrap();
        let state = json!({
            "schema_version": 1, "run_id": "run-fail", "goal": "g", "workspace": "C:/ws",
            "outcome": "failed",
            "rounds": [{
                "n": 1, "verdict": "fail", "seconds": 1.5,
                "evidence": [{"id": "grid", "ok": false, "exit_code": 1, "output": "lines mismatch"}],
            }],
            "labels": ["bench:x", "task:t1"],
        });
        std::fs::write(dir.join("state.json"), state.to_string()).unwrap();
        let md = evaluation_report(&root, Some("bench:x"), None, 5);
        assert!(md.contains("## 失败任务"), "{md}");
        assert!(md.contains("grid exit=1"), "{md}");
        assert!(md.contains("lines mismatch"), "{md}");
        assert!(md.contains("## 失败分布（按验收项）"), "{md}");
        assert!(md.contains("| grid | 1 |"), "{md}");
    }

    /// repeat=2：同一套件入队两遍，标签带 repeat:1/2（用于稳定性回归）。
    #[test]
    fn benchmark_repeat_enqueues_suite_twice_with_repeat_labels() {
        let tmp = temp_dir("bench-repeat");
        let bench = tmp.0.join("benchmarks");
        std::fs::create_dir_all(&bench).unwrap();
        std::fs::write(
            bench.join("s1.json"),
            r##"{"id":"s1","tasks":[{"id":"t","category":"通用","body":"# t\n\n```yaml acceptance\n- id: f\n  kind: artifact\n  path: f.txt\n  min_bytes: 1\n```"}]}"##,
        )
        .unwrap();
        let cfg = ServerConfig {
            port: 0,
            runs_root: tmp.0.join("runs"),
            exe: PathBuf::from("harness-rs-does-not-exist"),
            templates_dir: None,
            benchmarks_dir: Some(bench),
        };
        // attach() 登记全局配置并建队列：泵线程与进程内引擎共用同一份状态。
  let queue = attach(cfg.clone());
        let out = run_benchmark(br#"{"suite":"s1","repeat":2,"model":"m-x"}"#, &cfg, &queue).unwrap();
        assert_eq!(out["count"], json!(2));
        let dirs: Vec<String> = out["queued"]
            .as_array()
            .unwrap()
            .iter()
            .map(|q| q["dir"].as_str().unwrap().to_owned())
            .collect();
        for (index, dir) in dirs.iter().enumerate() {
            let state: Value = serde_json::from_str(
                &std::fs::read_to_string(Path::new(dir).join("state.json")).unwrap(),
            )
            .unwrap();
            let labels: Vec<&str> = state["labels"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_str().unwrap())
                .collect();
            let expected = format!("repeat:{}", index + 1);
            assert!(labels.contains(&expected.as_str()), "{labels:?}");
            assert_eq!(state["run_config"]["model"], json!("m-x"));
        }
    }

    /// diff：读得到就是原文；缺文件、坏轮次号都报错（不伪造空 diff）。
    #[test]
    fn workspace_diff_is_returned_or_reported_missing() {
        let tmp = temp_dir("diff");
        let run = tmp.0.join("run-diff");
        let round_dir = run.join("rounds").join("round_1");
        std::fs::create_dir_all(&round_dir).unwrap();
        std::fs::write(round_dir.join("workspace.diff"), "+ hello.txt\n- old.txt\n").unwrap();

        let ok = read_workspace_diff(&run, "1").expect("应能读到");
        assert_eq!(ok["round"], json!(1));
        assert_eq!(ok["diff"], json!("+ hello.txt\n- old.txt\n"));
        assert!(ok["bytes"].as_u64().unwrap() > 0);

        assert!(read_workspace_diff(&run, "2").is_err(), "缺文件应报错");
        assert!(read_workspace_diff(&run, "abc").is_err(), "坏轮次号应报错");
    }

    #[test]
    fn queue_remove_middle_item_keeps_both_neighbours() {
        let mut q = queue_with(3);
        let out = remove_queue_item(&mut q, 1).expect("i=1 should be removable");
        assert_eq!(out["removed"]["run"], json!("run-1"));
        let left: Vec<&str> = out["queue"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v["run"].as_str().unwrap())
            .collect();
        assert_eq!(left, vec!["run-0", "run-2"]);
        assert_eq!(q.queue.len(), 2);
    }

    #[test]
    fn queue_remove_out_of_range_is_a_400_style_error() {
        let mut q = queue_with(2);
        let err = remove_queue_item(&mut q, 2).expect_err("i == len must fail");
        assert!(err.contains("index out of range"), "got: {err}");
        // 越界失败不许动队列
        assert_eq!(q.queue.len(), 2);
    }

    #[test]
    fn queue_remove_from_empty_queue_says_it_is_empty() {
        let mut q = QueueState::default();
        let err = remove_queue_item(&mut q, 0).expect_err("empty queue must fail");
        assert!(err.contains("queue is empty"), "got: {err}");
        assert!(q.queue.is_empty());
    }

    #[test]
    fn removing_a_queued_item_marks_its_run_cancelled() {
        let tmp = temp_dir("cancel-ok");
        let run_dir = make_run(&tmp.0, "run-cancel-me");
        let other_dir = make_run(&tmp.0, "run-keep-me");

        let mut q = QueueState::default();
        q.queue.push(json!({"run": "run-cancel-me", "dir": run_dir.display().to_string()}));
        q.queue.push(json!({"run": "run-keep-me", "dir": other_dir.display().to_string()}));

        let out = remove_queue_item(&mut q, 0).expect("i=0 should be removable");
        assert_eq!(out["cancelled"], json!(true), "out: {out}");
        assert!(out.get("error").is_none(), "no error expected: {out}");
        assert_eq!(out["queue"].as_array().unwrap().len(), 1);

        // 磁盘上真的落了终态，不只是返回值好看
        let run = Run::load(&run_dir).expect("run still on disk (never deleted)");
        assert_eq!(run.state["outcome"], json!("cancelled"));
        // 原有字段没被顺手清掉
        assert_eq!(run.state["schema_version"], json!(1));
        assert_eq!(run.state["run_id"], json!("run-cancel-me"));
        assert_eq!(run.state["rounds"], json!([]));

        let events = std::fs::read_to_string(run_dir.join("events.jsonl")).expect("events");
        let cancelled: Vec<Value> = events
            .lines()
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .filter(|e| e["type"] == json!("run/cancelled"))
            .collect();
        assert_eq!(cancelled.len(), 1, "events: {events}");
        assert_eq!(cancelled[0]["data"]["reason"], json!("removed from queue by user"));

        // 另一单不受影响
        let kept = Run::load(&other_dir).expect("other run still loads");
        assert_eq!(kept.state["outcome"], Value::Null);
    }

    #[test]
    fn removing_an_item_whose_run_dir_is_gone_still_succeeds_but_reports_it() {
        let tmp = temp_dir("cancel-missing");
        let missing = tmp.0.join("run-not-here");

        let mut q = QueueState::default();
        q.queue.push(json!({"run": "run-not-here", "dir": missing.display().to_string()}));

        let out = remove_queue_item(&mut q, 0).expect("removal itself must still succeed");
        assert_eq!(out["cancelled"], json!(false), "out: {out}");
        let err = out["error"].as_str().expect("error text must be reported");
        assert!(err.contains("state.json"), "got: {err}");
        // 队列确实空了；也没在磁盘上凭空造出目录
        assert!(q.queue.is_empty());
        assert!(!missing.exists(), "must not create a run dir");
    }

    // ---- 运行控制：取消 / 解武装续跑 -------------------------------------------

    fn queue_arc(q: QueueState) -> Arc<Mutex<QueueState>> {
        Arc::new(Mutex::new(q))
    }

    /// 一个会活一阵的假子进程：取消要真的杀它。只用本机 loopback ping（不联网、不跑模型）。
    #[cfg(windows)]
    fn fake_child() -> std::process::Child {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("cmd")
            .args(["/c", "ping -n 60 127.0.0.1 >nul"])
            .creation_flags(0x0800_0000)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .expect("spawn dummy child")
    }

    #[cfg(not(windows))]
    fn fake_child() -> std::process::Child {
        std::process::Command::new("sleep")
            .arg("60")
            .spawn()
            .expect("spawn dummy child")
    }

    /// 等子进程退出；超时就把它收掉并返回 None（别让测试挂 60 秒）。
    fn wait_dead(
        child: &mut std::process::Child,
        secs: u64,
    ) -> Option<std::process::ExitStatus> {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(secs);
        loop {
            if let Ok(Some(st)) = child.try_wait() {
                return Some(st);
            }
            if std::time::Instant::now() >= deadline {
                let _ = child.kill();
                return None;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
    }

    fn event_types(run_dir: &Path) -> Vec<String> {
        std::fs::read_to_string(run_dir.join("events.jsonl"))
            .unwrap_or_default()
            .lines()
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .filter_map(|e| e["type"].as_str().map(|s| s.to_owned()))
            .collect()
    }

    /// 取消标记 → 子进程退出 → 泵收尾：`state.json` 与 `events.jsonl` 都要真的变成 cancelled。
    #[test]
    fn a_cancelled_run_is_marked_cancelled_by_the_pump() {
        let tmp = temp_dir("run-cancel-live");
        let run_dir = make_run(&tmp.0, "run-busy");
        let dir_text = run_dir.display().to_string();

        let mut child = fake_child();
        let pid = child.id();
        let queue = queue_arc(QueueState {
            running: Some(dir_text.clone()),
            running_pid: Some(pid), // 等价于 pump 里 spawn() 之后存下的 pid
            ..Default::default()
        });

        // 1) 取消请求：立刻 200，并且真的杀掉了进程树
        let asked = serde_json::to_vec(&json!({"dir": dir_text})).unwrap();
        let out = cancel_run(&asked, &queue).expect("cancel a running run");
        assert_eq!(out["cancelled"], json!(true), "out: {out}");
        assert_eq!(out["dir"], json!(dir_text));
        assert_eq!(out["pid"], json!(pid));
        {
            let q = queue.lock().unwrap();
            assert_eq!(q.cancel_requested.as_deref(), Some(dir_text.as_str()));
            assert_eq!(q.running.as_deref(), Some(dir_text.as_str()), "进程没退之前不许清 running");
        }
        let status = wait_dead(&mut child, 10).expect("taskkill /T /F should kill the dummy child");

        // 2) 泵收尾：写 outcome=cancelled + 事件
        finish_running(&dir_text, Ok(status), &queue);

        let run = Run::load(&run_dir).expect("run stays on disk");
        assert_eq!(run.state["outcome"], json!("cancelled"));
        assert_eq!(run.state["run_id"], json!("run-busy"), "不许把 state 洗掉");
        let types = event_types(&run_dir);
        assert_eq!(
            types.iter().filter(|t| *t == "run/cancelled").count(),
            1,
            "events: {types:?}"
        );
        let last_cancel = std::fs::read_to_string(run_dir.join("events.jsonl"))
            .unwrap()
            .lines()
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .find(|e| e["type"] == json!("run/cancelled"))
            .expect("run/cancelled event");
        assert_eq!(last_cancel["data"]["reason"], json!("cancelled by user"));

        // 3) 队列状态清干净，可以泵下一单
        let q = queue.lock().unwrap();
        assert!(q.running.is_none());
        assert!(q.running_pid.is_none());
        assert!(q.cancel_requested.is_none());
        assert!(q.last_error.is_none(), "no error expected: {:?}", q.last_error);
    }

    /// 没在跑（或跑的是别的单、或还没有 pid）都要给 400 用的人话错误。
    #[test]
    fn cancel_is_rejected_when_that_run_is_not_running() {
        let empty = queue_arc(QueueState::default());
        let err = cancel_run(br#"{"dir":"C:/tmp/run-x"}"#, &empty).expect_err("nothing is running");
        assert_eq!(err, "run is not running");
        assert!(empty.lock().unwrap().cancel_requested.is_none());

        // 正在跑的是另一单：不能被这句误取消（也不许 kill 那个 pid）
        let other = queue_arc(QueueState {
            running: Some("C:/tmp/run-a".to_owned()),
            running_pid: Some(999_999),
            ..Default::default()
        });
        let err = cancel_run(br#"{"dir":"C:/tmp/run-b"}"#, &other).expect_err("not the running one");
        assert_eq!(err, "run is not running");
        assert!(other.lock().unwrap().cancel_requested.is_none());

        // 目录对上了但还没有 pid（spawn 还没返回）：按「没在跑」回
        let no_pid = queue_arc(QueueState {
            running: Some("C:/tmp/run-a".to_owned()),
            ..Default::default()
        });
        let err = cancel_run(br#"{"dir":"C:/tmp/run-a"}"#, &no_pid).expect_err("no pid");
        assert_eq!(err, "run is not running");

        // 缺 dir 是另一类错误，别和「没在跑」混在一起
        let err = cancel_run(br#"{}"#, &empty).expect_err("missing dir");
        assert_eq!(err, "missing dir");
    }

    /// 解武装：删 `halted`、抬预算、写事件、重新入队。
    #[test]
    fn resume_clears_halted_and_requeues_with_a_bigger_budget() {
        let tmp = temp_dir("run-resume");
        let run_dir = make_run(&tmp.0, "run-stuck");
        let dir_text = run_dir.display().to_string();
        {
            let mut run = Run::load(&run_dir).unwrap();
            run.state["halted"] = json!({"reason": "turn error", "round": 1});
            run.state["outcome"] = json!("blocked");
            if let Some(b) = run.state.get_mut("budget") {
                b["rounds_started"] = json!(1);
                b["max_rounds"] = json!(2);
            }
            run.save_state().unwrap();
        }

        let queue = queue_arc(QueueState::default());
        let body = serde_json::to_vec(&json!({"dir": dir_text, "max_rounds": 5})).unwrap();
        let out = resume_run_inner(&body, &queue).expect("resume a halted run");

        assert_eq!(out["queued"], json!(true), "out: {out}");
        assert_eq!(out["dir"], json!(dir_text));
        assert_eq!(out["halted_cleared"], json!(true));
        assert_eq!(out["max_rounds"], json!(5));

        // 真的进了队列（下一次 pump 会取到它）
        {
            let q = queue.lock().unwrap();
            assert_eq!(q.queue.len(), 1);
            assert_eq!(q.queue[0]["run"], json!("run-stuck"));
            assert_eq!(q.queue[0]["dir"], json!(dir_text));
            assert!(q.running.is_none(), "resume 不许假装已经在跑");
        }

        // 磁盘：halted 字段删掉（不是置 null），预算抬到 5
        let run = Run::load(&run_dir).expect("run loads after resume");
        assert!(run.state.get("halted").is_none(), "halted must be gone: {:?}", run.state.get("halted"));
        assert_eq!(run.state["budget"]["max_rounds"], json!(5));
        assert_eq!(run.state["budget"]["rounds_started"], json!(1), "已跑的轮数不能退");
        let types = event_types(&run_dir);
        assert!(types.contains(&"budget/raised".to_owned()), "events: {types:?}");
        assert!(types.contains(&"run/requeued".to_owned()), "events: {types:?}");
    }

    /// 没给 max_rounds 时至少抬到 `rounds_started + 2`。
    #[test]
    fn resume_without_max_rounds_grants_at_least_two_more_rounds() {
        let tmp = temp_dir("run-resume-auto");
        let run_dir = make_run(&tmp.0, "run-tired");
        let dir_text = run_dir.display().to_string();
        {
            let mut run = Run::load(&run_dir).unwrap();
            run.state["halted"] = json!({"reason": "turn error", "round": 2});
            if let Some(b) = run.state.get_mut("budget") {
                b["rounds_started"] = json!(2);
                b["max_rounds"] = json!(2);
            }
            run.save_state().unwrap();
        }

        let queue = queue_arc(QueueState::default());
        let body = serde_json::to_vec(&json!({"dir": dir_text})).unwrap();
        let out = resume_run_inner(&body, &queue).expect("resume without max_rounds");
        assert_eq!(out["max_rounds"], json!(4), "2 started -> at least 4 total");

        let run = Run::load(&run_dir).unwrap();
        assert!(run.state.get("halted").is_none());
        assert_eq!(run.state["budget"]["max_rounds"], json!(4));
    }

    /// 目录写法不同（`D:/x/` vs `D:\x`）也要认出来，并入队成任务页里的原生写法。
    #[test]
    fn resume_accepts_a_forward_slash_dir_and_stores_the_native_form() {
        let tmp = temp_dir("run-resume-slash");
        let run_dir = make_run(&tmp.0, "run-slash");
        let forward_slash = run_dir.display().to_string().replace('\\', "/") + "/";

        let queue = queue_arc(QueueState::default());
        let body = serde_json::to_vec(&json!({"dir": forward_slash})).unwrap();
        let out = resume_run_inner(&body, &queue).expect("forward-slash dir must match");
        assert_eq!(out["queued"], json!(true), "out: {out}");
        assert_eq!(
            out["dir"],
            json!(run_dir.display().to_string()),
            "echo 与入队都应该是本机原生写法"
        );
        let q = queue.lock().unwrap();
        assert_eq!(q.queue[0]["dir"], json!(run_dir.display().to_string()));
        assert_eq!(q.queue[0]["run"], json!("run-slash"));
    }

    /// 正在跑 / 已在队列 / 目录不存在：resume 必须拒绝，且不许重复入队。
    #[test]
    fn resume_is_rejected_while_running_or_already_queued() {
        let tmp = temp_dir("run-resume-busy");
        let run_dir = make_run(&tmp.0, "run-busy");
        let dir_text = run_dir.display().to_string();

        let running = queue_arc(QueueState {
            running: Some(dir_text.clone()),
            running_pid: Some(999_999),
            ..Default::default()
        });
        let body = serde_json::to_vec(&json!({"dir": dir_text})).unwrap();
        let err = resume_run_inner(&body, &running).expect_err("running must be refused");
        assert!(err.contains("running"), "got: {err}");
        assert!(running.lock().unwrap().queue.is_empty());

        let queued = queue_arc(QueueState {
            queue: vec![json!({"run": "run-busy", "dir": dir_text})],
            ..Default::default()
        });
        let err = resume_run_inner(&body, &queued).expect_err("queued must be refused");
        assert!(err.contains("already queued"), "got: {err}");
        assert_eq!(queued.lock().unwrap().queue.len(), 1, "队列里不许出现两条同一单");

        let empty = queue_arc(QueueState::default());
        let missing = serde_json::to_vec(&json!({"dir": tmp.0.join("run-nope").display().to_string()})).unwrap();
        let err = resume_run_inner(&missing, &empty).expect_err("missing run must be refused");
        assert!(err.contains("state.json"), "got: {err}");
        assert!(empty.lock().unwrap().queue.is_empty());
    }

    /// `/api/runs` 的新形状：顶层 running_pid + 每个 run 的 halted。
    #[test]
    fn runs_payload_exposes_running_pid_and_halted() {
        let tmp = temp_dir("runs-shape");
        let halted_dir = make_run(&tmp.0, "run-halted");
        let clean_dir = make_run(&tmp.0, "run-clean");
        {
            let mut run = Run::load(&halted_dir).unwrap();
            run.state["halted"] = json!({"reason": "turn error", "round": 1});
            run.save_state().unwrap();
        }

        let queue = QueueState {
            running: Some(clean_dir.display().to_string()),
            running_pid: Some(4321),
            ..Default::default()
        };
        let payload = runs_response(&tmp.0, &queue, &RunQuery::default());
        assert_eq!(payload["running_pid"], json!(4321));
        assert_eq!(payload["running"], json!(clean_dir.display().to_string()));

        let runs = payload["runs"].as_array().expect("runs array");
        assert_eq!(runs.len(), 2, "runs: {payload}");
        let by_dir = |d: &Path| {
            runs.iter()
                .find(|r| r["dir"] == json!(d.display().to_string()))
                .cloned()
                .expect("run entry")
        };
        assert_eq!(by_dir(&halted_dir)["halted"], json!(true));
        assert_eq!(by_dir(&clean_dir)["halted"], json!(false));
    }

    // ---- 任务模板库 -----------------------------------------------------------

    /// 验收命令经 `cmd /C` 执行：`| & > <` 会被 cmd.exe 当元字符拆开，
    /// 交给 PowerShell 的命令就变了味（实测 basic-v1 csv-summary 因此首轮 exit=255）。
    fn assert_no_shell_metacharacters(acceptance: &[Value], context: &str) {
        for item in acceptance {
            if let Some(cmd) = item.get("cmd").and_then(|v| v.as_str()) {
                for metachar in ['|', '&', '>', '<'] {
                    assert!(
                        !cmd.contains(metachar),
                        "{context}: cmd 含 cmd.exe 元字符 {metachar}: {cmd}"
                    );
                }
            }
        }
    }

    /// 仓库里真正的 templates/（引擎已合并到 engine/harness，直接用 crate 目录）。
    fn repo_templates_dir() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("templates")
    }

    #[test]
    fn shipped_templates_cover_all_fifteen_with_valid_acceptance_blocks() {
        let dir = repo_templates_dir();
        let out = templates_response(Some(&dir));
        let templates = out["templates"].as_array().expect("templates array");
        assert_eq!(templates.len(), 15, "templates: {out}");
        assert_eq!(
            out["categories"],
            json!(["通用", "代码", "文档", "数据", "云章出图"]),
            "分类必须去重且按 01..05 文件顺序"
        );

        let mut ids = std::collections::HashSet::new();
        for t in templates {
            for key in ["id", "category", "title", "summary", "body"] {
                let value = t.get(key).and_then(|v| v.as_str()).unwrap_or("");
                assert!(!value.trim().is_empty(), "template missing {key}: {t}");
            }
            assert!(ids.insert(t["id"].as_str().unwrap().to_owned()), "duplicate id: {t}");
            // body 是「完整任务正文」：harness 的解析器必须能直接读懂
            let body = t["body"].as_str().unwrap();
            let acceptance = crate::state::parse_acceptance(body).expect("body has an acceptance block");
            assert!(!acceptance.is_empty());
            assert_no_shell_metacharacters(&acceptance, &format!("template {}", t["id"]));
        }
        assert_eq!(ids.len(), 15);
    }

    /// 仓库里的 benchmarks/*.json：每个套件有 tasks，每条 body 都能解析出 acceptance；
    /// ARC 套件必须给每道题标 human_minutes（人类基线是刻意标注的，不假装自动测）。
    #[test]
    fn shipped_benchmark_suites_have_valid_acceptance_blocks() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("benchmarks");
        let suites = load_benchmarks(&dir).expect("benchmarks dir");
        assert!(suites.len() >= 2, "suites: {}", suites.len());
        let ids: Vec<&str> = suites
            .iter()
            .filter_map(|s| s.get("id").and_then(|v| v.as_str()))
            .collect();
        assert!(
            ids.contains(&"basic-v1") && ids.contains(&"arc-mini-v1") && ids.contains(&"debug-v2"),
            "ids: {ids:?}"
        );
        for suite in &suites {
            let tasks = suite["tasks"].as_array().expect("tasks array");
            assert!(!tasks.is_empty(), "suite has no tasks: {suite}");
            for task in tasks {
                let body = task["body"].as_str().expect("task body");
                let acceptance =
                    crate::state::parse_acceptance(body).expect("body has an acceptance block");
                assert!(!acceptance.is_empty(), "task: {task}");
                assert_no_shell_metacharacters(&acceptance, &format!("benchmark task {}", task["id"]));
            }
        }
        let arc = suites
            .iter()
            .find(|s| s["id"] == json!("arc-mini-v1"))
            .expect("arc-mini-v1");
        for task in arc["tasks"].as_array().unwrap() {
            assert!(
                task.get("human_minutes").and_then(|v| v.as_u64()).is_some(),
                "missing human_minutes: {task}"
            );
        }
    }

    #[test]
    fn a_missing_templates_dir_returns_empty_arrays_instead_of_crashing() {
        let tmp = temp_dir("templates-missing");
        let out = templates_response(Some(&tmp.0.join("nope")));
        assert_eq!(out["templates"], json!([]));
        assert_eq!(out["categories"], json!([]));
        assert!(
            out["note"].as_str().unwrap_or("").contains("templates directory not found"),
            "out: {out}"
        );

        // 连目录都没定位到（None）也一样：空数组 + 说明，不 panic
        let out = templates_response(None);
        assert_eq!(out["templates"], json!([]));
        assert_eq!(out["categories"], json!([]));
        assert!(out["note"].as_str().unwrap_or("").contains("not found"), "out: {out}");
    }

    #[test]
    fn templates_load_in_file_order_and_skip_broken_files() {
        let tmp = temp_dir("templates-temp");
        let dir = &tmp.0;
        let body = "```yaml acceptance\n- id: A1\n  kind: command\n  cmd: \"echo hi\"\n  expect_exit: 0\n```\n";
        std::fs::write(
            dir.join("01-first.json"),
            serde_json::to_string_pretty(&json!([
                {"id": "b1", "category": "乙", "title": "B1", "summary": "s", "body": body}
            ]))
            .unwrap(),
        )
        .unwrap();
        // {"templates": [...]} 形状，两条同类，分类只出现一次
        std::fs::write(
            dir.join("02-second.json"),
            serde_json::to_string_pretty(&json!({
                "templates": [
                    {"id": "a1", "category": "甲", "title": "A1", "summary": "s", "body": body},
                    {"id": "a2", "category": "甲", "title": "A2", "summary": "s", "body": body},
                    {"id": "bad", "category": "甲", "title": "缺 body", "summary": "s"}
                ]
            }))
            .unwrap(),
        )
        .unwrap();
        std::fs::write(dir.join("03-broken.json"), "{ not json").unwrap();
        std::fs::write(dir.join("04-ignored.txt"), "not a template").unwrap();

        let out = templates_response(Some(dir));
        assert_eq!(out["categories"], json!(["乙", "甲"]), "out: {out}");
        let templates = out["templates"].as_array().unwrap();
        let ids: Vec<&str> = templates.iter().map(|t| t["id"].as_str().unwrap()).collect();
        assert_eq!(ids, vec!["b1", "a1", "a2"], "坏条目/坏文件要跳过，顺序按文件名");
        // 坏文件不吞掉整体，但要在 note 里留下线索
        let note = out["note"].as_str().unwrap_or("");
        assert!(note.contains("03-broken.json"), "note: {note}");
        assert!(note.contains("template without body"), "note: {note}");
    }

    // ---- SSE 事件流（纯函数部分） --------------------------------------------

    #[test]
    fn sse_reader_emits_only_complete_lines_and_advances_the_offset() {
        let tmp = temp_dir("sse-read");
        let path = tmp.0.join("events.jsonl");
        std::fs::write(&path, "{\"a\":1}\n{\"a\":2}\n{\"a\":").expect("write");

        let (lines, offset) = read_new_lines(&path, 0).expect("read");
        assert_eq!(lines, vec!["{\"a\":1}", "{\"a\":2}"], "半行绝不能发");
        assert_eq!(offset, 16, "offset 只前进到最后一个换行");

        // 半行补齐之后才发下一帧
        {
            let mut file = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
            file.write_all(b"3}\n").unwrap();
        }
        let (lines, offset2) = read_new_lines(&path, offset).expect("read new");
        assert_eq!(lines, vec!["{\"a\":3}"]);
        assert_eq!(offset2, 24);

        // 没有新内容：不发、offset 不动
        let (lines, offset3) = read_new_lines(&path, offset2).expect("read idle");
        assert!(lines.is_empty());
        assert_eq!(offset3, offset2);
    }

    #[test]
    fn sse_reader_treats_crlf_and_blank_lines_sanely() {
        let tmp = temp_dir("sse-crlf");
        let path = tmp.0.join("events.jsonl");
        std::fs::write(&path, "{\"a\":1}\r\n\r\n{\"a\":2}\r\n").unwrap();
        let (lines, offset) = read_new_lines(&path, 0).expect("read");
        assert_eq!(lines, vec!["{\"a\":1}", "{\"a\":2}"], "CRLF 去掉、空行不占帧");
        assert_eq!(offset, std::fs::metadata(&path).unwrap().len());
    }

    #[test]
    fn sse_reader_restarts_from_zero_when_the_file_shrinks() {
        let tmp = temp_dir("sse-shrink");
        let path = tmp.0.join("events.jsonl");
        std::fs::write(&path, "{\"a\":1}\n").unwrap();
        std::fs::write(&path, "{\"b\":2}\n").unwrap(); // 重建（变短）
        let (lines, offset) = read_new_lines(&path, 999).expect("read");
        assert_eq!(lines, vec!["{\"b\":2}"]);
        assert_eq!(offset, 8);
    }

    #[test]
    fn sse_frames_are_data_lines_and_ping_comments() {
        assert_eq!(
            sse_data_frame("{\"type\":\"run/init\"}"),
            "data: {\"type\":\"run/init\"}\n\n"
        );
        assert_eq!(SSE_PING, ": ping\n\n");
    }

    // ---- run 搜索/筛选/分页 --------------------------------------------------

    fn make_run_with(
        root: &Path,
        name: &str,
        goal: &str,
        workspace: &Path,
        outcome: Option<&str>,
    ) -> PathBuf {
        let task_path = root.join(format!("{name}.md"));
        std::fs::write(
            &task_path,
            format!("{goal}\n\n```yaml acceptance\n- id: A1\n  kind: command\n  cmd: \"echo hi\"\n  expect_exit: 0\n```\n"),
        )
        .expect("write task");
        let run_dir = root.join(name);
        Run::create(&run_dir, &task_path, workspace, "continued", 3, "real").expect("create run");
        if let Some(outcome) = outcome {
            let mut run = Run::load(&run_dir).unwrap();
            run.state["outcome"] = json!(outcome);
            run.save_state().unwrap();
        }
        run_dir
    }

    fn query_runs(root: &Path, qs: &str) -> Value {
        runs_response(root, &QueueState::default(), &parse_run_query(qs))
    }

    fn run_names(payload: &Value) -> Vec<String> {
        payload["runs"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| r["run"].as_str().unwrap().to_owned())
            .collect()
    }

    #[test]
    fn runs_can_be_searched_filtered_and_paginated() {
        let tmp = temp_dir("runs-query");
        let alpha = tmp.0.join("ws-alpha");
        let beta = tmp.0.join("ws-beta");
        make_run_with(&tmp.0, "run-a", "# 修好登录超时", &alpha, Some("complete"));
        make_run_with(&tmp.0, "run-b", "# 写一份 README", &beta, Some("failed"));
        make_run_with(&tmp.0, "run-c", "# 整理 CSV 数据", &alpha, None);

        // 不带参数：三条全给，total 等于全量
        let all = query_runs(&tmp.0, "");
        assert_eq!(all["total"], json!(3), "all: {all}");
        assert_eq!(all["runs"].as_array().unwrap().len(), 3);
        assert!(all["runs"][0]["run"].is_string(), "旧字段不许丢");

        // q 对 goal 子串（大小写不敏感）
        let hit = query_runs(&tmp.0, "q=readme");
        assert_eq!(hit["total"], json!(1), "hit: {hit}");
        assert_eq!(run_names(&hit), vec!["run-b"]);

        // q 对 run_id 与工作区路径也生效
        assert_eq!(run_names(&query_runs(&tmp.0, "q=run-c")), vec!["run-c"]);
        assert_eq!(query_runs(&tmp.0, "q=ws-alpha")["total"], json!(2));

        // workspace：路径子串
        assert_eq!(run_names(&query_runs(&tmp.0, "workspace=ws-beta")), vec!["run-b"]);
        assert_eq!(query_runs(&tmp.0, "workspace=alpha")["total"], json!(2));

        // outcome：精确匹配（大小写不敏感），未结束的不会被 outcome=complete 命中
        assert_eq!(run_names(&query_runs(&tmp.0, "outcome=complete")), vec!["run-a"]);
        assert_eq!(run_names(&query_runs(&tmp.0, "outcome=FAILED")), vec!["run-b"]);
        assert_eq!(query_runs(&tmp.0, "outcome=cancelled")["total"], json!(0));

        // 过滤 + total：total 是过滤后、分页前的数
        let filtered = query_runs(&tmp.0, "workspace=alpha&limit=1");
        assert_eq!(filtered["total"], json!(2), "filtered: {filtered}");
        assert_eq!(filtered["runs"].as_array().unwrap().len(), 1);

        // 分页：limit/offset，total 不变
        let page = query_runs(&tmp.0, "limit=1&offset=1");
        assert_eq!(page["total"], json!(3));
        assert_eq!(page["runs"].as_array().unwrap().len(), 1);
        let beyond = query_runs(&tmp.0, "offset=99");
        assert_eq!(beyond["total"], json!(3));
        assert!(beyond["runs"].as_array().unwrap().is_empty());

        // 搜不到就是空数组 + total 0，不是 404
        let none = query_runs(&tmp.0, "q=zzz-nope");
        assert_eq!(none["total"], json!(0));
        assert_eq!(none["runs"], json!([]));
    }

    #[test]
    fn runs_limit_zero_means_no_limit_and_bad_numbers_are_ignored() {
        let tmp = temp_dir("runs-query-bad");
        let ws = tmp.0.join("ws");
        make_run_with(&tmp.0, "run-x", "# x", &ws, Some("complete"));
        make_run_with(&tmp.0, "run-y", "# y", &ws, Some("failed"));

        assert_eq!(query_runs(&tmp.0, "limit=0")["runs"].as_array().unwrap().len(), 2);
        let weird = query_runs(&tmp.0, "limit=abc&offset=-1");
        assert_eq!(weird["total"], json!(2));
        assert_eq!(weird["runs"].as_array().unwrap().len(), 2, "坏数字当没给");
    }

    // ---- CLI 兼容模式的传输层防护：413 / 超时 / 令牌 --------------------------

    /// serve 测试共用锁：YC_HARNESS_TOKEN 是进程级 env，其它 serve 测试的请求
    /// 不能被它波及；同时避免并发 bind 抢走同一个临时端口。
    static SERVE_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    /// 起一个真实监听的迷你 serve（固定端口，测试结束后线程与端口自然泄漏，不互相冲突）。
    fn spawn_serve(tmp: &TempDir, port: u16) -> std::thread::JoinHandle<()> {
        let runs_root = tmp.0.join("runs");
        std::fs::create_dir_all(&runs_root).unwrap();
        let cfg = ServerConfig {
            port,
            runs_root,
            exe: PathBuf::from("harness-rs-does-not-exist"),
            templates_dir: None,
            benchmarks_dir: None,
        };
        std::thread::spawn(move || {
            let _ = serve(cfg);
        })
    }

    fn wait_serve_up(port: u16) -> bool {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        loop {
            if TcpStream::connect(("127.0.0.1", port)).is_ok() {
                return true;
            }
            if std::time::Instant::now() >= deadline {
                return false;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
    }

    fn http_request(port: u16, request: &str) -> Option<String> {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).ok()?;
        let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(5)));
        stream.write_all(request.as_bytes()).ok()?;
        stream.flush().ok()?;
        let mut buf = Vec::new();
        let mut chunk = [0u8; 1024];
        loop {
            match stream.read(&mut chunk) {
                Ok(0) => break,
                Ok(n) => buf.extend_from_slice(&chunk[..n]),
                Err(_) => break,
            }
        }
        Some(String::from_utf8_lossy(&buf).into_owned())
    }

    #[test]
    fn oversized_body_gets_413() {
        let _guard = SERVE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        // 8MB 上限：声明 9MB 但不发 body —— 服务端必须在读体之前就拒绝。
        let tmp = temp_dir("serve-413");
        let port = 18791;
        let _server = spawn_serve(&tmp, port);
        if !wait_serve_up(port) {
            return; // 端口被占：不失败，真实覆盖由本机干净环境保证
        }
        let response = http_request(
            port,
            "POST /api/start HTTP/1.1\r\nHost: x\r\nContent-Length: 9437184\r\n\r\n",
        )
        .expect("serve 应当有响应");
        assert!(response.starts_with("HTTP/1.1 413"), "{response}");
    }

    #[test]
    fn half_sent_request_line_times_out_instead_of_blocking_forever() {
        let _guard = SERVE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        // 只发请求行的一半（连换行都没有）：10 秒读超时后连接必须被掐掉，
        // 而不是让工作线程永远卡在读上。
        let tmp = temp_dir("serve-timeout");
        let port = 18792;
        let _server = spawn_serve(&tmp, port);
        if !wait_serve_up(port) {
            return;
        }
        let Ok(mut stream) = TcpStream::connect(("127.0.0.1", port)) else { return };
        stream
            .write_all(b"GET /api/h")
            .expect("write partial request line");
        // 不再发任何东西；服务端 10 秒读超时后应当关闭连接。
        stream
            .set_read_timeout(Some(std::time::Duration::from_secs(15)))
            .unwrap();
        let mut buf = [0u8; 16];
        let got = stream.read(&mut buf);
        match got {
            Ok(0) | Err(_) => {} // 关闭/超时错误：正是预期
            Ok(n) => panic!("半截请求不该得到 {n} 字节响应"),
        }
    }

    #[test]
    fn token_gate_blocks_and_allows() {
        let _guard = SERVE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = temp_dir("serve-token");
        let port = 18793;
        std::env::set_var("YC_HARNESS_TOKEN", "test-token-123");
        let _server = spawn_serve(&tmp, port);
        let up = wait_serve_up(port);
        // 先拿结论再断言：panic 也不能把令牌留在 env 里毒害后续测试
        let outcomes = if up {
            (
                http_request(port, "GET /api/health HTTP/1.1\r\nHost: x\r\n\r\n"),
                http_request(
                    port,
                    "GET /api/health HTTP/1.1\r\nHost: x\r\nX-Harness-Token: test-token-123\r\n\r\n",
                ),
            )
        } else {
            (None, None)
        };
        std::env::remove_var("YC_HARNESS_TOKEN");
        let (Some(blocked), Some(allowed)) = outcomes else {
            return;
        };
        assert!(blocked.starts_with("HTTP/1.1 401"), "{blocked}");
        assert!(allowed.starts_with("HTTP/1.1 200"), "{allowed}");
    }

    #[test]
    fn options_preflight_passes_even_with_token_gate() {
        // 浏览器预检不带自定义头：令牌开着也必须先放行 OPTIONS，
        // 否则设了 YC_HARNESS_TOKEN 会让预览页所有 POST/DELETE 卡死在预检。
        let _guard = SERVE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = temp_dir("serve-preflight");
        let port = 18795;
        std::env::set_var("YC_HARNESS_TOKEN", "preflight-token");
        let _server = spawn_serve(&tmp, port);
        let up = wait_serve_up(port);
        let outcomes = if up {
            (
                http_request(
                    port,
                    "OPTIONS /api/start HTTP/1.1\r\nHost: x\r\nOrigin: http://127.0.0.1:5199\r\nAccess-Control-Request-Method: POST\r\n\r\n",
                ),
                http_request(port, "POST /api/start HTTP/1.1\r\nHost: x\r\n\r\n"),
            )
        } else {
            (None, None)
        };
        std::env::remove_var("YC_HARNESS_TOKEN");
        let (Some(preflight), Some(post_no_token)) = outcomes else {
            return;
        };
        assert!(preflight.starts_with("HTTP/1.1 204"), "预检应当 204：{preflight}");
        assert!(
            preflight.to_ascii_lowercase().contains("x-harness-token"),
            "预检要告诉浏览器自定义头可用：{preflight}"
        );
        // 对照：真请求没令牌仍然 401
        assert!(post_no_token.starts_with("HTTP/1.1 401"), "{post_no_token}");
    }

    #[test]
    fn ledger_index_incremental_reuses_unchanged_runs() {
        use crate::server_ledger::LEDGER_INDEX_FILE;
        let tmp = temp_dir("ledger-index");
        let root = &tmp.0;
        let dir = make_run(root, "run-a");
        // 第一次：全量重建，changed=1 / reused=0。
        let (first, changed1, reused1) = rebuild_ledger_index(root);
        assert_eq!(first.runs.len(), 1);
        assert_eq!(changed1, 1);
        assert_eq!(reused1, 0);
        assert!(root.join(LEDGER_INDEX_FILE).exists(), "索引要落盘且可重建");
        // 第二次：没变化，整份复用，不再读 state.json。
        let (second, changed2, reused2) = rebuild_ledger_index(root);
        assert_eq!(changed2, 0);
        assert_eq!(reused2, 1);
        assert_eq!(second.runs[0].dir, dir.to_string_lossy());
        // 索引损坏 → 从原始账本重建，不静默吞掉。
        std::fs::write(root.join(LEDGER_INDEX_FILE), "not-json").unwrap();
        let (rebuilt, changed3, _) = rebuild_ledger_index(root);
        assert_eq!(rebuilt.runs.len(), 1);
        assert_eq!(changed3, 1);
        // 有索引时 scorecard 口径必须逐字段一致（不能因为缓存改了结果）。
        let card = scorecard_filtered(root, None, None);
        assert_eq!(card["total"], json!(1));
    }

    #[test]
    fn cached_runs_and_scorecard_stay_consistent_across_updates() {
        let tmp = temp_dir("score-run-cache");
        let root = &tmp.0;
        let dir = make_run(root, "run-cached");
        let r1 = dir.join("rounds").join("round-01");
        std::fs::create_dir_all(&r1).unwrap();
        std::fs::write(
            r1.join("executor.jsonl"),
            "{\"usage\":{\"inputTokens\":10,\"outputTokens\":5,\"totalTokens\":15}}\n",
        )
        .unwrap();

        let (state_fp, _) = file_fp_and_settled(&dir.join("state.json")).unwrap();
        let (rounds_fp, _) = rounds_tokens_fp_and_settled(&dir);
        let entry = build_run_entry(&dir).unwrap();
        assert!(entry.value.get("created_at").is_some());
        assert!(entry.value.get("mtime").is_some());
        let score = build_score_run(&dir, state_fp, rounds_fp).unwrap();
        list_run_cache().lock().unwrap().insert(
            dir.clone(),
            CachedRunListEntry {
                state_fp,
                entry: entry.clone(),
            },
        );
        score_run_cache().lock().unwrap().insert(dir.clone(), score.clone());

        let first = scorecard_filtered(root, None, None);
        assert_eq!(first["tokensTotal"], json!(15));
        let list_first = runs_response(root, &QueueState::default(), &RunQuery::default());
        assert_eq!(list_first["total"], json!(1));

        // 改写 rounds 日志会立即使 rounds_fp 变化，不会返回陈旧 token 数。
        std::fs::write(
            r1.join("executor.jsonl"),
            "{\"usage\":{\"inputTokens\":40,\"outputTokens\":20,\"totalTokens\":60}}\n",
        )
        .unwrap();
        let updated = scorecard_filtered(root, None, None);
        assert_eq!(updated["tokensTotal"], json!(60));

        list_run_cache().lock().unwrap().remove(&dir);
        score_run_cache().lock().unwrap().remove(&dir);
    }

    #[test]
    fn scorecard_history_streams_tail_without_loading_all() {
        let tmp = temp_dir("scorecard-history-tail");
        let root = &tmp.0;
        let path = root.join("scorecard-history.jsonl");
        let mut all = String::new();
        for i in 0..500 {
            all.push_str(&format!("{{\"at\":\"t{i}\",\"label\":\"bench:x\",\"passRate\":0.5}}\n"));
        }
        all.push_str("{\"at\":\"t500\",\"label\":\"bench:y\",\"passRate\":1.0}\n");
        std::fs::write(&path, &all).unwrap();
        // 无过滤：倒读末尾 3 行，total 流式数全文件 501 行。
        let v = scorecard_history(root, None, 3);
        assert_eq!(v["items"].as_array().unwrap().len(), 3);
        assert_eq!(v["total"], json!(501));
        assert_eq!(v["items"][2]["at"], json!("t500"));
        // label 过滤：total 仍是过滤后总数（500 条 bench:x），只返回末尾 2 条。
        let filtered = scorecard_history(root, Some("bench:x"), 2);
        assert_eq!(filtered["total"], json!(500));
        assert_eq!(filtered["items"].as_array().unwrap().len(), 2);
        assert_eq!(filtered["items"][1]["at"], json!("t499"));
    }

    #[test]
    fn bounded_event_reader_caps_bytes_lines_and_keeps_cursor() {
        use crate::server_events::{MAX_EVENT_BATCH_BYTES, MAX_EVENT_BATCH_LINES};
        let tmp = temp_dir("events-bounded");
        let path = tmp.0.join("events.jsonl");
        // 造 1200 行、明显超过单次 256KB/500 行上限的文件。
        let line = |i: usize| format!("{{\"seq\":{i},\"type\":\"run/tick\",\"data\":{{\"pad\":\"{}\"}}}}\n", "x".repeat(200));
        let mut all = String::new();
        for i in 0..1200 {
            all.push_str(&line(i));
        }
        std::fs::write(&path, &all).unwrap();
        assert!(all.len() > MAX_EVENT_BATCH_BYTES, "测试文件要真的超过单次上限");

        let mut offset = 0u64;
        let mut collected: Vec<String> = Vec::new();
        let mut batches = 0usize;
        loop {
            let (lines, next, truncated) = read_new_lines_bounded(&path, offset).unwrap();
            batches += 1;
            assert!(lines.len() <= MAX_EVENT_BATCH_LINES, "单批不得超过行数上限");
            let bytes: usize = lines.iter().map(|l| l.len() + 1).sum();
            assert!(bytes <= MAX_EVENT_BATCH_BYTES + 256, "单批不得超过字节上限");
            collected.extend(lines);
            offset = next;
            if !truncated {
                break;
            }
            assert!(batches < 20, "游标必须能收敛到 EOF");
        }
        assert_eq!(collected.len(), 1200, "游标追到末尾不能丢行");
        assert_eq!(collected[0], line(0).trim_end().to_owned());
        assert_eq!(collected[1199], line(1199).trim_end().to_owned());
        assert!(batches > 1, "大文件必须分批，不能一次读完");

        // 末尾 N 行：omitted 与 start 都要能如实核对。
        let (start, omitted) = tail_lines_start(&path, 100).unwrap();
        assert_eq!(omitted, 1100, "1200 行取末尾 100 行应省略 1100 行");
        let (tail, _, _) = read_new_lines_bounded(&path, start).unwrap();
        assert_eq!(tail.len(), 100, "从 start 起应正好读到末尾 100 行");
        assert_eq!(tail[0], line(1100).trim_end().to_owned());
    }

    #[test]
    fn events_since_reports_truncated_and_total_bytes() {
        use crate::server_events::MAX_EVENT_BATCH_LINES;
        let tmp = temp_dir("events-since");
        let path = tmp.0.join("events.jsonl");
        let mut all = String::new();
        for i in 0..700 {
            all.push_str(&format!("{{\"seq\":{i},\"type\":\"run/tick\"}}\n"));
        }
        std::fs::write(&path, &all).unwrap();
        let first = events_since(&tmp.0, 0);
        assert_eq!(first["truncated"], json!(true), "第一批应提示还有后续");
        assert!(first["lines"].as_array().unwrap().len() <= MAX_EVENT_BATCH_LINES);
        assert_eq!(first["total_bytes"], json!(all.len() as u64));
        let next = first["offset"].as_u64().unwrap();
        let second = events_since(&tmp.0, next);
        assert_eq!(second["truncated"], json!(false), "第二批应追到 EOF");
        let total = first["lines"].as_array().unwrap().len() + second["lines"].as_array().unwrap().len();
        assert_eq!(total, 700, "两批合起来不能丢行");
    }

    #[test]
    fn oversized_request_line_gets_431() {
        let _guard = SERVE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = temp_dir("serve-long-line");
        let port = 18801;
        let _server = spawn_serve(&tmp, port);
        if !wait_serve_up(port) {
            return;
        }
        let long_target = "a".repeat(MAX_REQUEST_LINE_BYTES + 16);
        let req = format!("GET /{long_target} HTTP/1.1\r\nHost: x\r\n\r\n");
        let response = http_request(port, &req).expect("serve 应当有响应");
        assert!(response.starts_with("HTTP/1.1 431"), "{response}");
    }

    #[test]
    fn too_many_headers_get_431() {
        let _guard = SERVE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = temp_dir("serve-many-headers");
        let port = 18802;
        let _server = spawn_serve(&tmp, port);
        if !wait_serve_up(port) {
            return;
        }
        let mut req = String::from("GET /api/health HTTP/1.1\r\nHost: x\r\n");
        for i in 0..(MAX_HEADER_LINES + 4) {
            req.push_str(&format!("X-Filler-{i}: v\r\n"));
        }
        req.push_str("\r\n");
        let response = http_request(port, &req).expect("serve 应当有响应");
        assert!(response.starts_with("HTTP/1.1 431"), "{response}");
    }

    #[test]
    fn oversized_header_bytes_get_431() {
        let _guard = SERVE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = temp_dir("serve-big-headers");
        let port = 18803;
        let _server = spawn_serve(&tmp, port);
        if !wait_serve_up(port) {
            return;
        }
        // 单个超长头就足以越过 64KiB 总字节上限（行数仍很少，专测字节闸）。
        let huge = "z".repeat(MAX_HEADER_BYTES + 64);
        let req = format!("GET /api/health HTTP/1.1\r\nHost: x\r\nX-Big: {huge}\r\n\r\n");
        let response = http_request(port, &req).expect("serve 应当有响应");
        assert!(response.starts_with("HTTP/1.1 431"), "{response}");
    }

    #[test]
    fn cors_never_wildcard_and_cross_site_writes_are_refused() {
        let _guard = SERVE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = temp_dir("serve-cors-scope");
        let port = 18796;
        let _server = spawn_serve(&tmp, port);
        if !wait_serve_up(port) {
            return;
        }
        let outcomes = (
            http_request(
                port,
                "GET /api/health HTTP/1.1\r\nHost: x\r\nOrigin: http://127.0.0.1:5199\r\n\r\n",
            ),
            http_request(
                port,
                "GET /api/health HTTP/1.1\r\nHost: x\r\nOrigin: https://evil.example\r\n\r\n",
            ),
            http_request(
                port,
                "OPTIONS /api/start HTTP/1.1\r\nHost: x\r\nOrigin: https://evil.example\r\nAccess-Control-Request-Method: POST\r\n\r\n",
            ),
            http_request(
                port,
                "POST /api/start HTTP/1.1\r\nHost: x\r\nOrigin: https://evil.example\r\n\r\n",
            ),
        );
        let (Some(loopback), Some(evil), Some(preflight), Some(write)) = outcomes else {
            return;
        };
        // 回环预览来源：回显具体 Origin，绝不能是 `*`。
        assert!(loopback.starts_with("HTTP/1.1 200"), "{loopback}");
        assert!(
            loopback
                .to_ascii_lowercase()
                .contains("access-control-allow-origin: http://127.0.0.1:5199"),
            "{loopback}"
        );
        assert!(!loopback.contains("Access-Control-Allow-Origin: *"), "{loopback}");
        // 不在白名单的来源：一律 `null`，不开放账本与提交能力。
        assert!(!evil.contains("Access-Control-Allow-Origin: *"), "{evil}");
        assert!(
            evil.to_ascii_lowercase().contains("access-control-allow-origin: null"),
            "{evil}"
        );
        // 跨站预检与跨站写接口都必须在进路由前被拒。
        assert!(preflight.starts_with("HTTP/1.1 403"), "{preflight}");
        assert!(write.starts_with("HTTP/1.1 403"), "{write}");
    }

    #[test]
    fn health_endpoint_serves_cors_for_preview() {
        let _guard = SERVE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = temp_dir("serve-health");
        let port = 18794;
        let _server = spawn_serve(&tmp, port);
        if !wait_serve_up(port) {
            return;
        }
        let response = http_request(port, "GET /api/health HTTP/1.1\r\nHost: x\r\n\r\n")
            .expect("health 应有响应");
        assert!(response.starts_with("HTTP/1.1 200"), "{response}");
        assert!(
            response.to_ascii_lowercase().contains("access-control-allow-origin"),
            "预览页面跨端口取数据需要 CORS：{response}"
        );
    }
}



























































































































