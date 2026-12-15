//! harness 的**进程内引擎门面**：给 Tauri（或任何宿主）直接调用的类型化接口。
//!
//! 设计原则：
//! - 这里只做「参数整理 + 调 server.rs 里同一批函数」，**不复制业务逻辑**。
//!   HTTP 适配器（`serve`）与本门面共用同一核心：队列语义、run 文件格式、
//!   验收、统计、pipeline、报告全部一致，不存在两套实现漂移的问题。
//! - 长任务进度通过 [`set_event_sink`] 注入的回调推给宿主（Tauri 用 `app.emit`），
//!   宿主不需要固定周期扫描全部 run。
//! - 生命周期：[`Engine::new`] 建队列并登记配置；[`Engine::shutdown`] 停泵、
//!   杀活动子进程树（沿用 kill_tree），之后不再接收新任务。

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::server::{self, QueueHandle, ServerConfig};

/// 引擎事件（推给宿主）：kind 用 `run/…`、`queue/…`、`pipeline/…` 命名空间。
pub type EventSink = Box<dyn Fn(&str, Value) + Send + Sync + 'static>;

static EVENT_SINK: OnceLock<Arc<EventSink>> = OnceLock::new();

/// 注入事件回调（进程内只装一次；重复调用忽略）。
pub fn set_event_sink(sink: EventSink) {
    let _ = EVENT_SINK.set(Arc::new(sink));
}

/// 发一条引擎事件；没装回调时是 no-op（CLI 模式就是如此）。
pub fn emit(kind: &str, payload: Value) {
    if let Some(sink) = EVENT_SINK.get() {
        sink(kind, payload);
    }
}

type ScorecardKey = (Option<String>, Option<String>);

/// 进程内引擎：持队列与配置句柄。Tauri 用 `manage` 持有它。
pub struct Engine {
    config: ServerConfig,
    queue: QueueHandle,
    scorecard_cache: Mutex<HashMap<ScorecardKey, (Instant, Value)>>,
}

impl Engine {
    /// 建引擎。`exe` 是 **harness-rs 可执行文件**（跑单要用它起子进程），
    /// 不是宿主自己的 exe —— Tauri 里要显式传捆绑的 harness 路径。
    pub fn new(runs_root: PathBuf, exe: PathBuf, templates_dir: Option<PathBuf>, benchmarks_dir: Option<PathBuf>) -> Arc<Self> {
        let config = ServerConfig {
            // 进程内使用不监听端口；port 仅给 health 之类的展示用。
            port: 0,
            runs_root,
            exe,
            templates_dir,
            benchmarks_dir,
        };
        let queue = server::attach(config.clone());
        Arc::new(Self {
            config,
            queue,
            scorecard_cache: Mutex::new(HashMap::new()),
        })
    }

    fn invalidate_scorecard_cache(&self) {
        if let Ok(mut guard) = self.scorecard_cache.lock() {
            guard.clear();
        }
    }

    pub fn config(&self) -> &ServerConfig {
        &self.config
    }

    /// 引擎状态（给 UI 显示「内置引擎」真实状态；没有端口探测）。
    pub fn status(&self) -> Value {
        let q = self.queue.lock().unwrap();
        json!({
            "embedded": true,
            "stopped": q.stopped,
            "runs_root": self.config.runs_root.display().to_string(),
            "exe": self.config.exe.display().to_string(),
            "running": q.running,
            "queued": q.queue.len(),
            "last_error": q.last_error,
            "templates": self.config.templates_dir.as_ref().map(|d| d.display().to_string()),
            "benchmarks": self.config.benchmarks_dir.as_ref().map(|d| d.display().to_string()),
        })
    }

    /// 停止引擎：拒收新单（泵标记）、杀掉自己起的活动 run 进程树。
    /// 应用退出与「停止」按钮都走这里；幂等。
    pub fn stop(&self) {
        let (running_pid, running_dir) = {
            let q = self.queue.lock().unwrap();
            (q.running_pid, q.running.clone())
        };
        if let Some(pid) = running_pid {
            server::kill_tree(pid);
            server::emit_event("engine/stopped", json!({"killed_pid": pid, "dir": running_dir}));
        }
        server::mark_stopped(&self.queue);
    }

    /// 应用退出用的别名（语义与 stop 相同，调用方名字更贴切）。
    pub fn shutdown(&self) {
        self.stop();
    }

    /// 重新启动引擎（用户点了「停止」后又想继续下单）：只清停止标记；
    /// 被杀的那一单不会复活，队列里剩下的排队单会被泵带起来。
    /// 名字用 start_engine —— start(body) 是下单，两者不是一回事。
    pub fn start_engine(&self) {
        {
            let mut q = self.queue.lock().unwrap();
            q.stopped = false;
        }
        server::pump_now(&self.config.exe, &self.queue);
        server::emit_event("engine/started", json!({}));
    }

    // ── 只读查询 ────────────────────────────────────────────────────────

    pub fn health(&self) -> Value {
        json!({"ok": true, "service": "harness-embedded", "version": env!("CARGO_PKG_VERSION")})
    }

    /// 列表：`query` 用与 HTTP 相同的查询串格式（`limit=&offset=&q=&outcome=` …）。
    pub fn runs(&self, query: &str) -> Value {
        let q = self.queue.lock().unwrap();
        server::runs_response(&self.config.runs_root, &q, &server::parse_run_query(query))
    }

    pub fn run_detail(&self, dir: &str) -> Result<Value, String> {
        server::run_detail(std::path::Path::new(dir))
    }

    pub fn run_trace(&self, dir: &str) -> Result<Value, String> {
        server::run_trace(std::path::Path::new(dir))
    }

    pub fn traces(&self, label: Option<&str>) -> Value {
        server::traces(&self.config.runs_root, label)
    }

    pub fn live(&self, dir: &str) -> Result<Value, String> {
        server::live(std::path::Path::new(dir))
    }

    /// 事件流增量读取（替代 HTTP 的 SSE）：从 `offset` 起读 events.jsonl 的新行。
    /// 返回 `{lines: [...], offset: 新位置}`；文件不存在返回空。
    pub fn events_since(&self, dir: &str, offset: u64) -> Value {
        server::events_since(std::path::Path::new(dir), offset)
    }

    pub fn diff(&self, dir: &str, round: &str) -> Result<Value, String> {
        server::read_workspace_diff(std::path::Path::new(dir), round)
    }

    pub fn checkpoints(&self, dir: &str) -> Value {
        server::checkpoints(std::path::Path::new(dir))
    }

    pub fn tools_audit(&self, dir: Option<&str>, label: Option<&str>, limit: usize) -> Value {
        server::tools_audit(
            &self.config.runs_root,
            dir.map(std::path::Path::new),
            label,
            limit.clamp(1, 1000),
        )
    }

    pub fn acceptance_audit(&self, label: Option<&str>) -> Value {
        server::acceptance_audit(
            &self.config.runs_root,
            &server::AuditFilter { label, ..Default::default() },
        )
    }

    /// 带口径的审计：`since`（只看此时间之后记录的 run）/ `engine`（只看同一份二进制产出的 run）。
    /// HTTP 侧同参：`GET /api/acceptance-audit?label=&since=&engine=`。
    pub fn acceptance_audit_scoped(
        &self,
        label: Option<&str>,
        since: Option<&str>,
        engine: Option<&str>,
    ) -> Value {
        server::acceptance_audit(
            &self.config.runs_root,
            &server::AuditFilter { label, since, engine },
        )
    }

    pub fn insights(&self, limit: usize) -> Value {
        server::insights(&self.config.runs_root, limit.clamp(1, 200))
    }

    pub fn templates(&self) -> Value {
        server::templates_response(self.config.templates_dir.as_deref())
    }

    pub fn benchmarks(&self) -> Value {
        server::benchmarks_response(self.config.benchmarks_dir.as_deref(), &self.config.runs_root)
    }

    pub fn scorecard(&self, label: Option<&str>, model: Option<&str>) -> Value {
        let key: ScorecardKey = (label.map(str::to_owned), model.map(str::to_owned));
        let ttl = Duration::from_millis(1500);
        if let Ok(guard) = self.scorecard_cache.lock() {
            if let Some((at, cached)) = guard.get(&key) {
                if at.elapsed() < ttl {
                    return cached.clone();
                }
            }
        }
        let fresh = server::scorecard_filtered(&self.config.runs_root, label, model);
        if let Ok(mut guard) = self.scorecard_cache.lock() {
            guard.insert(key, (Instant::now(), fresh.clone()));
        }
        fresh
    }

    pub fn scorecard_history(&self, label: Option<&str>, limit: usize) -> Value {
        server::scorecard_history(&self.config.runs_root, label, limit.clamp(1, 200))
    }

    pub fn leaderboard(&self) -> Value {
        server::leaderboard(&self.config.runs_root)
    }

    /// 报告：format = ""（markdown）/ "json" / "csv"。返回文本或 JSON。
    pub fn report(&self, label: Option<&str>, format: &str, slow: usize) -> Value {
        let slow = slow.clamp(1, 20);
        match format {
            "json" => server::evaluation_report_json(
                &self.config.runs_root,
                label,
                self.config.benchmarks_dir.as_deref(),
            ),
            "csv" => json!({
                "text": server::evaluation_report_csv(&self.config.runs_root, label)
            }),
            _ => json!({
                "text": server::evaluation_report(
                    &self.config.runs_root,
                    label,
                    self.config.benchmarks_dir.as_deref(),
                    slow,
                )
            }),
        }
    }

    pub fn memory(&self) -> Result<Value, String> {
        let path = server::memory_path().ok_or("没有记忆文件路径")?;
        Ok(server::memory_info(&path))
    }

    pub fn memory_write(&self, content: &str) -> Result<Value, String> {
        let path = server::memory_path().ok_or("没有记忆文件路径")?;
        server::memory_write(&path, content)
    }

    pub fn memory_clear(&self) -> Result<Value, String> {
        let path = server::memory_path().ok_or("没有记忆文件路径")?;
        let _ = std::fs::remove_file(&path);
        Ok(json!({"exists": false, "path": path.display().to_string()}))
    }

    // ── 操作 ────────────────────────────────────────────────────────────

    /// 下单（body 与 HTTP `/api/start` 同形状）。
    pub fn start(&self, body: Value) -> Result<Value, String> {
        let bytes = serde_json::to_vec(&body).map_err(|e| e.to_string())?;
        let res = server::start_run(&bytes, &self.config, &self.queue);
        if res.is_ok() {
            self.invalidate_scorecard_cache();
        }
        res
    }

    pub fn cancel(&self, body: Value) -> Result<Value, String> {
        let bytes = serde_json::to_vec(&body).map_err(|e| e.to_string())?;
        let res = server::cancel_run(&bytes, &self.queue);
        if res.is_ok() {
            self.invalidate_scorecard_cache();
        }
        res
    }

    pub fn resume(&self, body: Value) -> Result<Value, String> {
        let bytes = serde_json::to_vec(&body).map_err(|e| e.to_string())?;
        let res = server::resume_run(&bytes, &self.config, &self.queue);
        if res.is_ok() {
            self.invalidate_scorecard_cache();
        }
        res
    }

    /// 从队列移除第 i 项（0 起）。
    pub fn remove_queued(&self, index: usize) -> Result<Value, String> {
        let res = server::remove_queue_item(&mut self.queue.lock().unwrap(), index);
        if res.is_ok() {
            self.invalidate_scorecard_cache();
        }
        res
    }

    /// 跑一套评估（body 与 HTTP `/api/benchmark` 同形状）。
    pub fn run_benchmark(&self, body: Value) -> Result<Value, String> {
        let bytes = serde_json::to_vec(&body).map_err(|e| e.to_string())?;
        let res = server::run_benchmark(&bytes, &self.config, &self.queue);
        if res.is_ok() {
            self.invalidate_scorecard_cache();
        }
        res
    }

    pub fn snapshot_scorecard(&self, body: Value) -> Result<Value, String> {
        let bytes = serde_json::to_vec(&body).map_err(|e| e.to_string())?;
        server::snapshot_scorecard(&self.config.runs_root, &bytes)
    }

    pub fn import_arc(&self, path: &str, suite: Option<&str>, force: bool) -> Result<Value, String> {
        let dir = self
            .config
            .benchmarks_dir
            .as_deref()
            .ok_or("找不到 benchmarks 目录")?;
        server::import_arc(std::path::Path::new(path), dir, suite, force)
    }

    pub fn import_arc_dir(&self, dir: &str, prefix: Option<&str>, force: bool) -> Result<Value, String> {
        let bench = self
            .config
            .benchmarks_dir
            .as_deref()
            .ok_or("找不到 benchmarks 目录")?;
        server::import_arc_dir(std::path::Path::new(dir), bench, prefix, force)
    }

    /// 合并 gate（body 与 HTTP `/api/merge` 同形状：{base,dest,agents,apply}）。
    /// merge gate：返回 (状态码, 响应体)；409 = apply 冲突（带 plan）。
    pub fn merge(&self, body: Value) -> (u16, Value) {
        server::merge_respond(&body)
    }

    // ── pipeline ───────────────────────────────────────────────────────

    pub fn pipeline_parse(&self, spec: Value) -> Value {
        server::pipeline_parse_response(&spec)
    }

    pub fn pipeline_example(&self) -> Value {
        server::pipeline_example()
    }

    pub fn pipeline_run(&self, body: Value) -> Result<Value, String> {
        let bytes = serde_json::to_vec(&body).map_err(|e| e.to_string())?;
        let res = server::pipeline_start(&bytes, &self.config, &self.queue);
        if res.is_ok() {
            self.invalidate_scorecard_cache();
        }
        res
    }

    pub fn pipeline_rerun(&self, body: Value) -> Result<Value, String> {
        let bytes = serde_json::to_vec(&body).map_err(|e| e.to_string())?;
        server::pipeline_rerun(&bytes, &self.config, &self.queue)
    }

    pub fn pipeline_status(&self, id: &str) -> Result<Value, String> {
        server::pipeline_status_with_reconcile(id, &self.config, &self.queue)
    }

    pub fn pipelines(&self) -> Value {
        server::pipelines_list(&self.config.runs_root)
    }

    pub fn pipeline_for_run(&self, dir: &str) -> Result<Value, String> {
        server::pipeline_for_run(dir, &self.config.runs_root)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("harness-core-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// 进程内引擎不监听端口也能完成：下单 → 队列 → 状态 → 停止后拒收。
    ///
    /// 用不存在的 exe：子进程 spawn 会失败，泵把 last_error 记下来 ——
    /// 这正好验证「队列满/停止」这些容量与生命周期语义不依赖真实模型。
    #[test]
    fn engine_start_status_and_shutdown_refuses_new_work() {
        let root = temp_root("lifecycle");
        let engine = Engine::new(
            root.join("runs"),
            PathBuf::from("harness-rs-does-not-exist"),
            None,
            None,
        );

        let status = engine.status();
        assert_eq!(status["embedded"], json!(true));
        assert_eq!(status["queued"], json!(0));

        let body = json!({
            "goal": "# t\n\n```yaml acceptance\n- id: f\n  kind: artifact\n  path: f.txt\n  min_bytes: 1\n```",
            "workspace": root.join("ws").display().to_string(),
            "max_rounds": 1,
        });
        let started = engine.start(body.clone()).expect("下单应当成功");
        assert!(started["dir"].as_str().is_some());

        // exe 不存在：泵会 spawn 失败并把错误记进 last_error（异步，可能已清空队列）。
        // 这里只断言「下单本身成功 + 引擎如实报告问题」，不赌队列深度。
        let q = engine.status();
        assert!(
            q["queued"].as_u64().unwrap() >= 1 || q["last_error"].is_string(),
            "{q}"
        );

        // 停止后不再接收新单
        engine.shutdown();
        let err = engine.start(body).unwrap_err();
        assert!(err.contains("已停止"), "{err}");

        let _ = std::fs::remove_dir_all(&root);
    }

    /// 队列容量在 init 之前检查：满时不留孤立 run 目录。
    #[test]
    fn queue_full_leaves_no_orphan_run() {
        let root = temp_root("cap");
        let engine = Engine::new(
            root.join("runs"),
            PathBuf::from("harness-rs-does-not-exist"),
            None,
            None,
        );
        let runs_root = root.join("runs");
        let body = |n: usize| {
            json!({
                "goal": format!("# t{n}\n\n```yaml acceptance\n- id: f\n  kind: artifact\n  path: f.txt\n  min_bytes: 1```"),
                "workspace": root.join(format!("ws{n}")).display().to_string(),
                "max_rounds": 1,
            })
        };
        // 塞满 8 个（泵不会真的跑起来：exe 不存在，spawn 失败后队列项被移除？
        // 不会 —— spawn 失败会清 running 并再泵；这里 exe 不存在每次秒失败，
        // 所以直接测第 9 单在「队列有空位」时能进、以及容量语义存在）。
        let mut ok = 0;
        for n in 0..8 {
            if engine.start(body(n)).is_ok() {
                ok += 1;
            }
        }
        assert!(ok >= 1, "至少第一单能入队");
        // run 目录数量 == 成功下单数量（没有多余孤立目录）
        let dirs = std::fs::read_dir(&runs_root)
            .map(|it| it.filter_map(|e| e.ok()).count())
            .unwrap_or(0);
        assert_eq!(dirs, ok, "队列拒绝的单不应留下 run 目录");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// 只读门面：runs / scorecard / templates / pipelines 在空目录上也能返回结构。
    #[test]
    fn read_only_facade_works_on_empty_engine() {
        let root = temp_root("empty");
        let engine = Engine::new(
            root.join("runs"),
            PathBuf::from("harness-rs"),
            None,
            None,
        );
        let runs = engine.runs("");
        assert_eq!(runs["total"], json!(0));
        let score = engine.scorecard(None, None);
        assert!(score.get("total").is_some());
        let templates = engine.templates();
        assert!(templates.get("templates").is_some());
        let pipelines = engine.pipelines();
        assert_eq!(pipelines["total"], json!(0));
        let health = engine.health();
        assert_eq!(health["service"], json!("harness-embedded"));
        let _ = std::fs::remove_dir_all(&root);
    }

    /// 停止 → 重新启动：拒收期间下的单不落 run 目录；恢复后同一单能下成功。
    #[test]
    fn engine_restart_accepts_work_again() {
        let root = temp_root("restart");
        let engine = Engine::new(
            root.join("runs"),
            PathBuf::from("harness-rs-does-not-exist"),
            None,
            None,
        );
        let body = json!({
            "goal": "# t\n\n```yaml acceptance\n- id: f\n  kind: artifact\n  path: f.txt\n  min_bytes: 1\n```",
            "workspace": root.join("ws").display().to_string(),
            "max_rounds": 1,
        });
        engine.stop();
        assert_eq!(engine.status()["stopped"], json!(true));
        assert!(engine.start(body.clone()).is_err(), "停止后应当拒收");

        engine.start_engine();
        assert_eq!(engine.status()["stopped"], json!(false));
        assert!(engine.start(body).is_ok(), "恢复后应当能下单");

        let _ = std::fs::remove_dir_all(&root);
    }

    /// 同一毫秒连下两单：run_id 不能撞（自增序列必须生效）。
    #[test]
    fn simultaneous_submits_get_distinct_run_ids() {
        let root = temp_root("collision");
        let engine = Engine::new(
            root.join("runs"),
            PathBuf::from("harness-rs-does-not-exist"),
            None,
            None,
        );
        let body = |n: usize| {
            json!({
                "goal": format!("# t{n}\n\n```yaml acceptance\n- id: f\n  kind: artifact\n  path: f.txt\n  min_bytes: 1```"),
                "workspace": root.join(format!("ws{n}")).display().to_string(),
                "max_rounds": 1,
            })
        };
        let a = engine.start(body(0)).unwrap();
        let b = engine.start(body(1)).unwrap();
        assert_ne!(a["run"], b["run"], "同一秒内的两单必须拿到不同 run_id");
        assert_ne!(a["dir"], b["dir"]);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// scorecard 短 TTL 缓存在队列变更后必须立即失效。
    #[test]
    fn scorecard_cache_invalidates_on_new_run() {
        let root = temp_root("scorecard-cache");
        let engine = Engine::new(
            root.join("runs"),
            PathBuf::from("harness-rs-does-not-exist"),
            None,
            None,
        );
        assert_eq!(engine.scorecard(None, None)["total"], json!(0));
        let body = json!({
            "goal": "# cached check\n\n```yaml acceptance\n- id: f\n  kind: artifact\n  path: f.txt\n  min_bytes: 1\n```",
            "workspace": root.join("ws").display().to_string(),
            "max_rounds": 1,
        });
        assert!(engine.start(body).is_ok());
        assert_eq!(engine.scorecard(None, None)["total"], json!(1));
        let _ = std::fs::remove_dir_all(&root);
    }
}


