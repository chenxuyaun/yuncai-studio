//! Tauri 进程内的 harness 引擎：manage 一个 `core::Engine`，
//! 用 commands + events 对前端提供全部能力（不再启动 harness-rs serve / HTTP / SSE）。
//!
//! 生命周期：
//! - `setup` 里建引擎（runs_root = %LOCALAPPDATA%\harness\runs，与旧 serve 同一批账本），
//!   并把事件回调装成 `app.emit("harness://engine", …)`；
//! - 应用退出（`RunEvent::Exit`）调 `shutdown()`：拒收新单、杀掉自己起的 run 子进程树。
//!
//! 子进程边界（重要）：
//! - 被迁移掉的是 **harness-rs serve**（HTTP 服务进程）；
//! - 每条 run 仍然是 `harness-rs run` 子进程 —— 这是引擎的执行模型（取消要能杀进程树），
//!   所以这里必须解析出**捆绑的 harness-rs.exe**，不能用 `current_exe`（那是云章自己）。
//! - 模型网关代理（8402）是单独职责，由 harness.rs 的 GatewaySupervisor 管，不在这里。

use std::path::{Path, PathBuf};
use std::sync::Arc;

use harness_rs::core::{Engine, EventSink};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager, State};

/// 前端事件名：所有引擎事件都走这一条通道，payload 里带 kind 与 dir。
pub const EVENT_NAME: &str = "engine-event";

#[derive(Clone, Serialize, Deserialize)]
pub struct EngineEvent {
    pub kind: String,
    pub payload: Value,
}

/// Tauri 侧的引擎包装。
pub struct EmbeddedEngine {
    pub engine: Arc<Engine>,
}

impl EmbeddedEngine {
    /// 建引擎并装事件回调（回调失败不影响引擎本身）。
    pub fn new(app: &AppHandle) -> Result<Self, String> {
        let runs_root = default_runs_root()?;
        let exe = resolve_harness_exe(app)?;
        let templates_dir = resolve_engine_dir(app).map(|d| d.join("templates"));
        let benchmarks_dir = resolve_engine_dir(app).map(|d| d.join("benchmarks"));

        // 事件回调：把引擎事件转成 Tauri emit。宿主没准备好时静默丢弃（不炸引擎）。
        let handle = app.clone();
        let sink: EventSink = Box::new(move |kind: &str, payload: Value| {
            let _ = handle.emit(
                EVENT_NAME,
                EngineEvent {
                    kind: kind.to_owned(),
                    payload,
                },
            );
        });
        harness_rs::core::set_event_sink(sink);

        let engine = Engine::new(runs_root, exe, templates_dir, benchmarks_dir);
        Ok(Self { engine })
    }
}

/// `%LOCALAPPDATA%\harness\runs` —— 与旧 `harness-rs serve` 默认同一批账本，
/// 迁移不改变磁盘格式，历史 run 直接可见。
fn default_runs_root() -> Result<PathBuf, String> {
    let base = std::env::var("LOCALAPPDATA").map_err(|_| "找不到 LOCALAPPDATA".to_owned())?;
    let dir = PathBuf::from(base).join("harness").join("runs");
    std::fs::create_dir_all(&dir).map_err(|e| format!("建 runs 目录失败：{e}"))?;
    Ok(dir)
}

/// 安装目录里引擎资源的位置：`<资源目录>/engine/harness/`（tauri.conf resources 的落点）。
/// 开发期回落到仓库里的 engine/harness（网关脚本与模板都在那里）。
pub fn engine_dir_of(app: &AppHandle) -> Option<PathBuf> {
    if let Some(dir) = resolve_engine_dir(app) {
        return Some(dir);
    }
    // 开发期：exe 在 target/{debug,release}，往上找仓库根的 engine/harness
    if let Some(exe_dir) = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(Path::to_path_buf))
    {
        let mut current = exe_dir.parent();
        for _ in 0..4 {
            let Some(dir) = current else { break };
            let candidate = dir.join("engine").join("harness");
            if candidate.exists() {
                return Some(candidate);
            }
            current = dir.parent();
        }
    }
    None
}

/// 安装目录里引擎资源的位置：`<exe目录>/engine/harness/`（tauri.conf resources 的落点）。
fn resolve_engine_dir(app: &AppHandle) -> Option<PathBuf> {
    let candidate = app
        .path()
        .resource_dir()
        .ok()
        .map(|dir| dir.join("engine").join("harness"))
        .filter(|path| path.exists())?;
    Some(candidate)
}

/// 解析 harness-rs.exe：资源目录 → 并排 → 开发期 target。
/// 找不到就明确报错 —— 静默回退到 current_exe 会让每条 run 变成「再开一个云章」。
fn resolve_harness_exe(app: &AppHandle) -> Result<PathBuf, String> {
    // 显式覆盖（调试用）
    if let Ok(bin) = std::env::var("YC_HARNESS_BIN") {
        let path = PathBuf::from(&bin);
        if path.exists() {
            return Ok(path);
        }
    }
    if let Some(dir) = resolve_engine_dir(app) {
        let candidate = dir.join("harness-rs.exe");
        if candidate.exists() {
            return Ok(candidate);
        }
    }
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|path| path.parent().map(Path::to_path_buf));
    let found = pick_harness_exe(exe_dir.as_deref());
    found.ok_or_else(|| {
        "找不到 harness-rs.exe：安装包缺少 engine/harness 资源（开发期先 cargo build -p harness-rs）".to_owned()
    })
}

/// 从「云章 exe 所在目录」推导 harness-rs.exe：并排 / 资源子目录 / 往上找 target\{profile}。
/// 纯函数，便于单测（不依赖 AppHandle）。
fn pick_harness_exe(exe_dir: Option<&Path>) -> Option<PathBuf> {
    let exe_dir = exe_dir?;
    for candidate in [
        exe_dir.join("harness-rs.exe"),
        exe_dir
            .join("engine")
            .join("harness")
            .join("harness-rs.exe"),
        exe_dir
            .join("resources")
            .join("engine")
            .join("harness")
            .join("harness-rs.exe"),
    ] {
        if candidate.exists() {
            return Some(candidate);
        }
    }
    // 开发期：exe 在 target\{debug,release}，仓库根往上找另一个 profile。
    // 任意目录（例如临时目录）不参与向上回溯，避免误用仓库里的构建产物。
    let is_dev_profile = exe_dir
        .file_name()
        .and_then(|n| n.to_str())
        .map(|n| n == "debug" || n == "release")
        .unwrap_or(false);
    if !is_dev_profile {
        return None;
    }
    let mut current = exe_dir.parent();
    for _ in 0..4 {
        let Some(dir) = current else { break };
        for profile in ["release", "debug"] {
            let candidate = dir.join("target").join(profile).join("harness-rs.exe");
            if candidate.exists() {
                return Some(candidate);
            }
        }
        current = dir.parent();
    }
    None
}

/// command 返回统一包一层：HTTP 时代的「非 200 + {error}」语义映射成 Err(String)，
/// 前端 `postHarness` 的错误文案直接可用。
type CmdResult = Result<Value, String>;

fn engine<'a>(state: &'a State<'_, EmbeddedEngine>) -> &'a Engine {
    &state.engine
}

/// Q2：引擎下单/续跑属于 planner-agent 的高风险动作 —— 过 Agent OS 监督闸门。
/// 暂停（paused）或 Manual/Supervised 未批准时，这里直接拒绝，引擎不会接到任务。
/// 取消（engine_cancel）不过闸：停下执行永远放行。
fn gate_planner_action() -> Result<(), String> {
    let root = yz_kernel::default_data_root();
    crate::saios_store::agent_os_gate(&root, "planner-agent", "engine_submit_or_resume", true)
}

// ── commands ────────────────────────────────────────────────────────────

#[tauri::command]
pub fn engine_status(state: State<'_, EmbeddedEngine>) -> Value {
    engine(&state).status()
}

#[tauri::command]
pub fn engine_health(state: State<'_, EmbeddedEngine>) -> Value {
    engine(&state).health()
}

#[tauri::command]
pub fn engine_runs(state: State<'_, EmbeddedEngine>, query: Option<String>) -> Value {
    engine(&state).runs(query.as_deref().unwrap_or(""))
}

#[tauri::command]
pub fn engine_run_detail(state: State<'_, EmbeddedEngine>, dir: String) -> CmdResult {
    engine(&state).run_detail(&dir)
}

#[tauri::command]
pub fn engine_run_trace(state: State<'_, EmbeddedEngine>, dir: String) -> CmdResult {
    engine(&state).run_trace(&dir)
}

#[tauri::command]
pub fn engine_traces(state: State<'_, EmbeddedEngine>, label: Option<String>) -> Value {
    engine(&state).traces(label.as_deref())
}

#[tauri::command]
pub fn engine_live(state: State<'_, EmbeddedEngine>, dir: String) -> CmdResult {
    engine(&state).live(&dir)
}

/// 事件流增量读取（替代 HTTP SSE）：前端按 run 的进度事件驱动来拉新行。
#[tauri::command]
pub fn engine_events_since(state: State<'_, EmbeddedEngine>, dir: String, offset: u64) -> Value {
    engine(&state).events_since(&dir, offset)
}

#[tauri::command]
pub fn engine_diff(state: State<'_, EmbeddedEngine>, dir: String, round: String) -> CmdResult {
    engine(&state).diff(&dir, &round)
}

#[tauri::command]
pub fn engine_checkpoints(state: State<'_, EmbeddedEngine>, dir: String) -> Value {
    engine(&state).checkpoints(&dir)
}

#[tauri::command]
pub fn engine_tools_audit(
    state: State<'_, EmbeddedEngine>,
    dir: Option<String>,
    label: Option<String>,
    limit: Option<usize>,
) -> Value {
    engine(&state).tools_audit(dir.as_deref(), label.as_deref(), limit.unwrap_or(200))
}

#[tauri::command]
pub fn engine_acceptance_audit(state: State<'_, EmbeddedEngine>, label: Option<String>) -> Value {
    engine(&state).acceptance_audit(label.as_deref())
}

#[tauri::command]
pub fn engine_insights(state: State<'_, EmbeddedEngine>, limit: Option<usize>) -> Value {
    engine(&state).insights(limit.unwrap_or(30))
}

#[tauri::command]
pub fn engine_templates(state: State<'_, EmbeddedEngine>) -> Value {
    engine(&state).templates()
}

#[tauri::command]
pub fn engine_benchmarks(state: State<'_, EmbeddedEngine>) -> Value {
    engine(&state).benchmarks()
}

#[tauri::command]
pub fn engine_scorecard(
    state: State<'_, EmbeddedEngine>,
    label: Option<String>,
    model: Option<String>,
) -> Value {
    engine(&state).scorecard(label.as_deref(), model.as_deref())
}

#[tauri::command]
pub fn engine_scorecard_history(
    state: State<'_, EmbeddedEngine>,
    label: Option<String>,
    limit: Option<usize>,
) -> Value {
    engine(&state).scorecard_history(label.as_deref(), limit.unwrap_or(20))
}

#[tauri::command]
pub fn engine_leaderboard(state: State<'_, EmbeddedEngine>) -> Value {
    engine(&state).leaderboard()
}

/// 报告：format = ""（markdown）/ "json" / "csv"；markdown/csv 包在 {text} 里。
#[tauri::command]
pub fn engine_report(
    state: State<'_, EmbeddedEngine>,
    label: Option<String>,
    format: Option<String>,
    slow: Option<usize>,
) -> Value {
    engine(&state).report(
        label.as_deref(),
        format.as_deref().unwrap_or(""),
        slow.unwrap_or(5),
    )
}

#[tauri::command]
pub fn engine_memory(state: State<'_, EmbeddedEngine>) -> CmdResult {
    engine(&state).memory()
}

#[tauri::command]
pub fn engine_memory_write(state: State<'_, EmbeddedEngine>, content: String) -> CmdResult {
    engine(&state).memory_write(&content)
}

#[tauri::command]
pub fn engine_memory_clear(state: State<'_, EmbeddedEngine>) -> CmdResult {
    engine(&state).memory_clear()
}

#[tauri::command]
pub fn engine_start(state: State<'_, EmbeddedEngine>, body: Value) -> CmdResult {
    gate_planner_action()?;
    engine(&state).start(body)
}

#[tauri::command]
pub fn engine_cancel(state: State<'_, EmbeddedEngine>, body: Value) -> CmdResult {
    engine(&state).cancel(body)
}

#[tauri::command]
pub fn engine_resume(state: State<'_, EmbeddedEngine>, body: Value) -> CmdResult {
    gate_planner_action()?;
    engine(&state).resume(body)
}

#[tauri::command]
pub fn engine_remove_queued(state: State<'_, EmbeddedEngine>, index: usize) -> CmdResult {
    engine(&state).remove_queued(index)
}

#[tauri::command]
pub fn engine_run_benchmark(state: State<'_, EmbeddedEngine>, body: Value) -> CmdResult {
    engine(&state).run_benchmark(body)
}

#[tauri::command]
pub fn engine_snapshot_scorecard(state: State<'_, EmbeddedEngine>, body: Value) -> CmdResult {
    engine(&state).snapshot_scorecard(body)
}

#[tauri::command]
pub fn engine_import_arc(
    state: State<'_, EmbeddedEngine>,
    path: String,
    suite: Option<String>,
    force: Option<bool>,
) -> CmdResult {
    engine(&state).import_arc(&path, suite.as_deref(), force.unwrap_or(false))
}

#[tauri::command]
pub fn engine_import_arc_dir(
    state: State<'_, EmbeddedEngine>,
    dir: String,
    prefix: Option<String>,
    force: Option<bool>,
) -> CmdResult {
    engine(&state).import_arc_dir(&dir, prefix.as_deref(), force.unwrap_or(false))
}

/// merge gate：返回 {code, body}（409 = apply 冲突带 plan；保持与 HTTP 相同的语义）。
#[tauri::command]
pub fn engine_merge(state: State<'_, EmbeddedEngine>, body: Value) -> Value {
    let (code, value) = engine(&state).merge(body);
    json!({"code": code, "body": value})
}

#[tauri::command]
pub fn engine_pipeline_parse(state: State<'_, EmbeddedEngine>, spec: Value) -> Value {
    engine(&state).pipeline_parse(spec)
}

#[tauri::command]
pub fn engine_pipeline_run(state: State<'_, EmbeddedEngine>, body: Value) -> CmdResult {
    gate_planner_action()?;
    engine(&state).pipeline_run(body)
}

#[tauri::command]
pub fn engine_pipeline_rerun(state: State<'_, EmbeddedEngine>, body: Value) -> CmdResult {
    gate_planner_action()?;
    engine(&state).pipeline_rerun(body)
}

#[tauri::command]
pub fn engine_pipeline_status(state: State<'_, EmbeddedEngine>, id: String) -> CmdResult {
    engine(&state).pipeline_status(&id)
}

#[tauri::command]
pub fn engine_pipelines(state: State<'_, EmbeddedEngine>) -> Value {
    engine(&state).pipelines()
}

#[tauri::command]
pub fn engine_pipeline_for_run(state: State<'_, EmbeddedEngine>, dir: String) -> CmdResult {
    engine(&state).pipeline_for_run(&dir)
}

/// 停止引擎（任务页「停止」按钮）：拒收新单 + 杀活动 run 进程树。
/// 网关代理不在这里管（单独职责，见 harness.rs）。
#[tauri::command]
pub fn engine_shutdown(state: State<'_, EmbeddedEngine>) -> Value {
    engine(&state).stop();
    json!({"stopped": true})
}

/// 重新启动引擎（点过「停止」后恢复接收任务）。
#[tauri::command]
pub fn engine_start_engine(state: State<'_, EmbeddedEngine>) -> Value {
    engine(&state).start_engine();
    engine(&state).status()
}

/// 供 run() 的退出钩子复用。
pub fn shutdown_of(app: &AppHandle) {
    if let Some(state) = app.try_state::<EmbeddedEngine>() {
        state.engine.shutdown();
    }
}

/// 独立 HTTP 桥（`saios-server`）无 `AppHandle` 时构建同一内置引擎实例。
pub fn standalone_engine() -> Result<Arc<Engine>, String> {
    let runs_root = default_runs_root()?;
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()));
    let exe =
        pick_harness_exe(exe_dir.as_deref()).unwrap_or_else(|| PathBuf::from("harness-rs.exe"));
    let engine_dir = crate::dsh_bridge::workspace_root()
        .map(|w| w.join("engine").join("harness"))
        .filter(|d| d.is_dir());
    let templates_dir = engine_dir
        .as_ref()
        .map(|d| d.join("templates"))
        .filter(|d| d.is_dir());
    let benchmarks_dir = engine_dir
        .as_ref()
        .map(|d| d.join("benchmarks"))
        .filter(|d| d.is_dir());
    Ok(Engine::new(runs_root, exe, templates_dir, benchmarks_dir))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_tagged(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("yz-engine-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn touch(path: &Path) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, b"fake").unwrap();
    }

    /// 并排的 harness-rs.exe 优先 —— 开发期最常见的布局。
    #[test]
    fn picks_sibling_exe_first() {
        let root = temp_tagged("sibling");
        let exe_dir = root.join("target").join("debug");
        touch(&exe_dir.join("yuncai-studio.exe"));
        touch(&exe_dir.join("harness-rs.exe"));
        let found = pick_harness_exe(Some(&exe_dir)).expect("应找到并排 exe");
        assert_eq!(found, exe_dir.join("harness-rs.exe"));
        let _ = std::fs::remove_dir_all(&root);
    }

    /// 安装包布局：resources/engine/harness/harness-rs.exe。
    #[test]
    fn picks_packaged_resource_layout() {
        let root = temp_tagged("packaged");
        let exe_dir = root.clone();
        touch(&exe_dir.join("云章.exe"));
        touch(
            &exe_dir
                .join("resources")
                .join("engine")
                .join("harness")
                .join("harness-rs.exe"),
        );
        let found = pick_harness_exe(Some(&exe_dir)).expect("应找到资源里的 exe");
        assert!(found.ends_with("harness-rs.exe"));
        // 绝不能回退成云章自己的 exe（那等于每条 run 再开一个应用）
        assert_ne!(found, exe_dir.join("云章.exe"));
        let _ = std::fs::remove_dir_all(&root);
    }

    /// 开发期兜底：exe 在仓库根 target\debug，harness-rs.exe 在隔壁 target\release。
    #[test]
    fn walks_up_to_repo_target() {
        let root = temp_tagged("devup");
        let exe_dir = root.join("target").join("debug");
        touch(&exe_dir.join("yuncai-studio.exe"));
        touch(&root.join("target").join("release").join("harness-rs.exe"));
        let found = pick_harness_exe(Some(&exe_dir)).expect("应往上找到仓库 target");
        assert_eq!(
            found,
            root.join("target").join("release").join("harness-rs.exe")
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    /// 哪都没有：明确报错，不静默回退。
    #[test]
    fn missing_exe_is_a_hard_error() {
        let root = temp_tagged("missing");
        let exe_dir = root.join("somewhere");
        std::fs::create_dir_all(&exe_dir).unwrap();
        assert!(pick_harness_exe(Some(&exe_dir)).is_none());
        let _ = std::fs::remove_dir_all(&root);
    }
}
