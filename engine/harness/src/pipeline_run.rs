//! 流水线运行时：把 `pipeline.rs` 的静态计划真正跑起来。
//!
//! 静态部分（拓扑、层级、ready 判定）在 [`crate::pipeline`]；
//! 这里管的是「谁在跑、跑完算不算过、下一步该起谁」：
//!
//! * 每个节点一条真 run（独立工作区 `<workspace_root>/<pipeline>/<node>`）；
//! * 节点完成时按 run 的 `outcome + final_verdict` 判定通过/失败；
//! * 依赖全部通过 → 子节点进入待启动；任一依赖失败 → 子节点 blocked；
//! * 状态落盘到 `<runs_root>/pipelines/<id>.json`，服务重启也能看。
//!
//! 和 server 的分工：这里只算状态、返回「该起哪些节点 + 任务正文」，
//! 真正 spawn 由 server 调 `start_run` 完成（避免模块互相引用）。

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use serde_json::{json, Value};

use crate::pipeline::Pipeline;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum NodeStatus {
    Pending,
    Running,
    Passed,
    Repairing,
    Failed,
    Blocked,
}

impl NodeStatus {
    fn as_str(&self) -> &'static str {
        match self {
            NodeStatus::Pending => "pending",
            NodeStatus::Running => "running",
            NodeStatus::Repairing => "repairing",
            NodeStatus::Passed => "passed",
            NodeStatus::Failed => "failed",
            NodeStatus::Blocked => "blocked",
        }
    }
}

#[derive(Clone, Debug)]
pub struct NodeState {
    pub status: NodeStatus,
    pub dir: Option<String>,
    pub outcome: Option<String>,
    pub verdict: Option<String>,
    /// 这一轮开始的时间（毫秒，仅内存）：界面上显示「跑了多久」用。
    pub started_at: Option<u64>,
}

#[derive(Clone, Debug)]
pub struct RunState {
    pub id: String,
    pub spec: Value,
    pub workspace_root: PathBuf,
    pub runs_root: PathBuf,
    /// 节点 id → 状态（按 spec 里的顺序）
    pub nodes: BTreeMap<String, NodeState>,
    /// run 目录 → 节点 id（完成回调靠它反查）
    pub dir_index: HashMap<String, String>,
    /// 节点 id → 依赖
    pub deps: BTreeMap<String, Vec<String>>,
    /// 修复节点 → 它要修的原节点
    pub repairs: BTreeMap<String, String>,
    /// 原节点已用的修复次数
    pub attempts: BTreeMap<String, u32>,
}

fn now_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn registry() -> &'static Mutex<HashMap<String, RunState>> {
    static REGISTRY: OnceLock<Mutex<HashMap<String, RunState>>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 单个节点要写进 task.md 的正文。
///
/// 节点可以给 `acceptance`（YAML 片段字符串）；没给就用默认的「交接文件」验收 ——
/// 这样每个节点都有一份可核验的产物，而不是「模型说做完了」。
pub fn node_body(spec: &Value, node_id: &str, node_kind: &str) -> String {
    let goal = spec
        .get("goal")
        .and_then(|v| v.as_str())
        .unwrap_or("完成流水线任务");
    let node = spec
        .get("nodes")
        .and_then(|v| v.as_array())
        .and_then(|nodes| {
            nodes
                .iter()
                .find(|item| item.get("id").and_then(|v| v.as_str()) == Some(node_id))
        });
    let node_goal = node
        .and_then(|item| item.get("goal"))
        .and_then(|v| v.as_str())
        .unwrap_or(goal);
    let acceptance = node
        .and_then(|item| item.get("acceptance"))
        .and_then(|v| v.as_str())
        .map(str::to_owned)
        .unwrap_or_else(|| {
            format!(
                "- id: handoff\n  kind: artifact\n  path: pipeline/{node_id}.md\n  min_bytes: 1"
            )
        });
    format!(
        "# {goal}\n\n## 本节点：{node_id}（{node_kind}）\n\n{node_goal}\n\n\
交接要求：把这一步的结论/产物写进 `pipeline/{node_id}.md`（至少一行），后续节点会读它。\n\n\
```yaml acceptance\n{acceptance}\n```\n"
    )
}

/// 建一条流水线：校验 spec、登记节点、返回需要立刻启动的根节点。
pub fn create(spec: &Value, workspace_root: &Path, runs_root: &Path) -> Result<(String, Vec<(String, String)>), String> {
    let (pipeline, errors) = Pipeline::parse(spec);
    if !errors.is_empty() {
        return Err(errors.join("；"));
    }
    let id = pipeline.id.clone();
    let mut nodes = BTreeMap::new();
    let mut deps = BTreeMap::new();
    for node in &pipeline.nodes {
        nodes.insert(
            node.id.clone(),
            NodeState {
                started_at: None,
                status: NodeStatus::Pending,
                dir: None,
                outcome: None,
                verdict: None,
            },
        );
        deps.insert(node.id.clone(), node.deps.clone());
    }
    let ready = pipeline.ready(&[], &[]);
    let kind_of = |node_id: &str| {
        pipeline
            .nodes
            .iter()
            .find(|node| node.id == node_id)
            .map(|node| format!("{:?}", node.kind).to_lowercase())
            .unwrap_or_else(|| "unknown".to_owned())
    };
    let starts: Vec<(String, String)> = ready
        .iter()
        .map(|node_id| (node_id.clone(), node_body(spec, node_id, &kind_of(node_id))))
        .collect();

    let state = RunState {
        id: id.clone(),
        spec: spec.clone(),
        workspace_root: workspace_root.to_path_buf(),
        runs_root: runs_root.to_path_buf(),
        nodes,
        dir_index: HashMap::new(),
        deps,
        repairs: BTreeMap::new(),
        attempts: BTreeMap::new(),
    };
    registry().lock().unwrap().insert(id.clone(), state);
    let _ = persist(&id);
    Ok((id, starts))
}

/// 记录某个节点对应的 run 目录（start_run 成功后调用）。
pub fn bind_dir(pipeline_id: &str, node_id: &str, dir: &str) -> bool {
    let mut registry = registry().lock().unwrap();
    let Some(state) = registry.get_mut(pipeline_id) else {
        return false;
    };
    state.dir_index.insert(dir.to_owned(), node_id.to_owned());
    if let Some(node) = state.nodes.get_mut(node_id) {
        node.dir = Some(dir.to_owned());
        node.status = NodeStatus::Running;
    }
    drop(registry);
    let _ = persist(pipeline_id);
    true
}

/// 某个 run 完成：更新节点状态，返回新解锁的节点 `(id, body)`。
///
/// 判定口径：`outcome == complete` 且 `final_verdict == pass` 才算过；
/// 其余（failed / blocked / budget-limited / cancelled / 没有 verdict）一律算失败。
pub fn record_finished(
    dir: &str,
    outcome: &str,
    verdict: &str,
    context: &str,
) -> Option<(String, Vec<(String, String)>)> {
    let (pipeline_id, node_id) = {
        let registry = registry().lock().unwrap();
        let (id, state) = registry
            .iter()
            .find(|(_, state)| state.dir_index.contains_key(dir))?;
        (id.clone(), state.dir_index[dir].clone())
    };
    record(&pipeline_id, &node_id, outcome, verdict, context)
}

/// 修复次数上限：`spec.repair.max_attempts`；`spec.repair = false` 或 0 表示不修。
///
/// 默认 1 次：失败后自动派一轮修复，修不好就把原节点判失败、下游 blocked。
fn max_repair_attempts(spec: &Value) -> u32 {
    match spec.get("repair") {
        Some(Value::Bool(false)) => 0,
        Some(Value::Number(number)) => number.as_u64().unwrap_or(0) as u32,
        Some(Value::Object(object)) => object
            .get("max_attempts")
            .and_then(|v| v.as_u64())
            .unwrap_or(1) as u32,
        Some(Value::Bool(true)) => 1,
        _ => 1,
    }
}

/// 修复节点的任务正文：原目标 + 上一次失败证据 + 原节点的验收（修好才算过）。
fn repair_body(spec: &Value, node_id: &str, attempt: u32, context: &str) -> String {
    let goal = spec
        .get("goal")
        .and_then(|v| v.as_str())
        .unwrap_or("完成流水线任务");
    let node = spec.get("nodes").and_then(|v| v.as_array()).and_then(|nodes| {
        nodes
            .iter()
            .find(|item| item.get("id").and_then(|v| v.as_str()) == Some(node_id))
    });
    let node_goal = node
        .and_then(|item| item.get("goal"))
        .and_then(|v| v.as_str())
        .unwrap_or(goal);
    let acceptance = node
        .and_then(|item| item.get("acceptance"))
        .and_then(|v| v.as_str())
        .map(str::to_owned)
        .unwrap_or_else(|| {
            format!("- id: handoff\n  kind: artifact\n  path: pipeline/{node_id}.md\n  min_bytes: 1")
        });
    let evidence = if context.trim().is_empty() {
        "（没有留下证据，请自己跑一遍验收看问题在哪）".to_owned()
    } else {
        context.trim().to_owned()
    };
    let mut out = String::new();
    out.push_str(&format!("# {goal}\n\n## 修复轮：{node_id} 第 {attempt} 次没通过\n\n{node_goal}\n\n"));
    out.push_str("上一次失败证据：\n");
    out.push_str(&evidence);
    out.push_str("\n\n要求：定位原因并修好，不要只改验收；修完把结论补进交接文件。\n\n");
    out.push_str("```yaml acceptance\n");
    out.push_str(&acceptance);
    out.push_str("\n```\n");
    out
}

/// 直接按 (pipeline, node) 记录结果；返回需要启动的节点（含自动派的修复轮）。
///
/// `context` 是这一单失败的证据摘要（失败节点才会用到）。
pub fn record(
    pipeline_id: &str,
    node_id: &str,
    outcome: &str,
    verdict: &str,
    context: &str,
) -> Option<(String, Vec<(String, String)>)> {
    let mut registry = registry().lock().unwrap();
    let state = registry.get_mut(pipeline_id)?;
    let spec = state.spec.clone();
    let passed = outcome == "complete" && verdict == "pass";
    let max_attempts = max_repair_attempts(&spec);

    // 情况一：这个 run 是修复轮
    if let Some(orig) = state.repairs.get(node_id).cloned() {
        {
            let node = state.nodes.get_mut(node_id)?;
            node.status = if passed { NodeStatus::Passed } else { NodeStatus::Failed };
            node.outcome = Some(outcome.to_owned());
            node.verdict = Some(verdict.to_owned());
        }
        if passed {
            let node = state.nodes.get_mut(orig.as_str())?;
            node.status = NodeStatus::Passed;
            node.outcome = Some(outcome.to_owned());
            node.verdict = Some(verdict.to_owned());
        } else {
            let used = *state.attempts.get(orig.as_str()).unwrap_or(&0);
            if used < max_attempts {
                let starts = spawn_repair(state, orig.as_str(), used + 1, context);
                drop(registry);
                let _ = persist(pipeline_id);
                return Some((pipeline_id.to_owned(), starts));
            }
            let node = state.nodes.get_mut(orig.as_str())?;
            node.status = NodeStatus::Failed;
        }
        let starts = unlock_downstream(state, &spec);
        drop(registry);
        let _ = persist(pipeline_id);
        return Some((pipeline_id.to_owned(), starts));
    }

    // 情况二：普通节点
    {
        let node = state.nodes.get_mut(node_id)?;
        node.outcome = Some(outcome.to_owned());
        node.verdict = Some(verdict.to_owned());
    }
    if passed {
        state.nodes.get_mut(node_id)?.status = NodeStatus::Passed;
        let starts = unlock_downstream(state, &spec);
        drop(registry);
        let _ = persist(pipeline_id);
        return Some((pipeline_id.to_owned(), starts));
    }
    let used = *state.attempts.get(node_id).unwrap_or(&0);
    if used < max_attempts {
        let starts = spawn_repair(state, node_id, used + 1, context);
        drop(registry);
        let _ = persist(pipeline_id);
        return Some((pipeline_id.to_owned(), starts));
    }
    state.nodes.get_mut(node_id)?.status = NodeStatus::Failed;
    let starts = unlock_downstream(state, &spec);
    drop(registry);
    let _ = persist(pipeline_id);
    Some((pipeline_id.to_owned(), starts))
}
/// 登记一个修复节点并把原节点标为「修复中」；返回要启动的 `(节点 id, 正文)`。
///
/// 注意：调用方还持有注册表锁，这里**不能**再调 `persist`（会自锁死）。
fn spawn_repair(state: &mut RunState, orig: &str, attempt: u32, context: &str) -> Vec<(String, String)> {
    let repair_id = format!("{orig}-r{attempt}");
    let body = repair_body(&state.spec, orig, attempt, context);
    if let Some(node) = state.nodes.get_mut(orig) {
        node.status = NodeStatus::Repairing;
    }
    state.attempts.insert(orig.to_owned(), attempt);
    state.repairs.insert(repair_id.clone(), orig.to_owned());
    state.nodes.insert(
        repair_id.clone(),
        NodeState {
            started_at: Some(now_millis()),
            status: NodeStatus::Running,
            dir: None,
            outcome: None,
            verdict: None,
        },
    );
    vec![(repair_id, body)]
}

/// 合并门（`gate: merge`）不跑 run：依赖全过即通过，返回新解锁的节点。
///
/// 为什么单开这条路：合并门是**汇合点**，本来就没有「活」要干 —— 各分支的产物要么已经在
/// 共享 worktree 里（`worktree` 同名即共享），要么由后续节点自己取。以前它和普通节点一样起 run，
/// 结果是让模型为一件确定性动作写命令、花 token，而且因为看不到上游产物还会「重造一份」
/// （2026-11-12 实测：拼接节点把两个片段各造了一遍，却照样通过验收）。
pub fn pass_gate(pipeline_id: &str, node_id: &str) -> Vec<(String, String)> {
    let mut registry = registry().lock().unwrap();
    let Some(state) = registry.get_mut(pipeline_id) else {
        return Vec::new();
    };
    let spec = state.spec.clone();
    if let Some(node) = state.nodes.get_mut(node_id) {
        node.status = NodeStatus::Passed;
        node.outcome = Some("passed".to_owned());
        node.verdict = Some("pass".to_owned());
    }
    let starts = unlock_downstream(state, &spec);
    drop(registry);
    let _ = persist(pipeline_id);
    starts
}

/// 确定性节点（`role: deterministic`）跑完：直接记结果，**不进修复轮**。
///
/// 为什么不走 `record()`：那条路会按 `repair` 派模型修复轮 —— 对一条确定性命令来说毫无意义
/// （重试由 `run_deterministic_node` 自己按 `deterministic_retries` 做，失败就失败）。
/// 确定性节点也没有 run 目录：没有模型参与，就没有轮次可记；证据是命令日志 + 验收结果。
pub fn record_deterministic(pipeline_id: &str, node_id: &str, passed: bool) -> Vec<(String, String)> {
    let mut registry = registry().lock().unwrap();
    let Some(state) = registry.get_mut(pipeline_id) else {
        return Vec::new();
    };
    let spec = state.spec.clone();
    if let Some(node) = state.nodes.get_mut(node_id) {
        node.status = if passed {
            NodeStatus::Passed
        } else {
            NodeStatus::Failed
        };
        node.outcome = Some(if passed { "passed" } else { "failed" }.to_owned());
        node.verdict = Some(if passed { "pass" } else { "fail" }.to_owned());
    }
    let starts = unlock_downstream(state, &spec);
    drop(registry);
    let _ = persist(pipeline_id);
    starts
}

/// 依赖全过的 pending 节点解锁；任一依赖失败的置 blocked。
///
/// ⚠️ 这里返回的只是「该派出去」的节点，**不改它们的状态**（模型节点由 `bind_dir` 落 running，
/// 合并门 / 确定性节点由跑完后的 `pass_gate` / `record_deterministic` 落 passed）。所以
/// 同一次推进里再调一次，返回的仍是同一批节点 —— **调用方必须按 node id 去重**
/// （见 `server::pipeline_enqueue` 的 `dispatched`）。
fn unlock_downstream(state: &mut RunState, spec: &Value) -> Vec<(String, String)> {
    let mut newly_ready = Vec::new();
    let deps = state.deps.clone();
    for (id, node_deps) in deps {
        if state
            .nodes
            .get(id.as_str())
            .map(|node| node.status != NodeStatus::Pending)
            .unwrap_or(true)
        {
            continue;
        }
        let mut blocked = false;
        let mut all_passed = true;
        for dep in &node_deps {
            match state.nodes.get(dep).map(|node| node.status.clone()) {
                Some(NodeStatus::Passed) => {}
                Some(NodeStatus::Failed) | Some(NodeStatus::Blocked) => {
                    blocked = true;
                    break;
                }
                _ => all_passed = false,
            }
        }
        if blocked {
            if let Some(node) = state.nodes.get_mut(id.as_str()) {
                node.status = NodeStatus::Blocked;
            }
        } else if all_passed {
            newly_ready.push(id);
        }
    }
    newly_ready
        .into_iter()
        .map(|id| (id.clone(), node_body(spec, &id, "node")))
        .collect()
}

/// 拿一条流水线的 spec（推进后续节点时要读模型覆盖 / 轮数）。
pub fn spec_of(pipeline_id: &str) -> Option<Value> {
    registry()
        .lock()
        .unwrap()
        .get(pipeline_id)
        .map(|state| state.spec.clone())
}
/// 从磁盘快照补进内存（服务重启后，老流水线也要能查状态、能对账）。
pub fn ensure_loaded(id: &str, runs_root: &Path) {
    if registry().lock().unwrap().contains_key(id) {
        return;
    }
    let path = runs_root.join("pipelines").join(format!("{id}.json"));
    let Ok(text) = std::fs::read_to_string(path) else {
        return;
    };
    let Ok(value) = serde_json::from_str::<Value>(&text) else {
        return;
    };
    let Some(spec) = value.get("spec").cloned() else {
        return;
    };
    let (pipeline, errors) = Pipeline::parse(&spec);
    if !errors.is_empty() {
        return;
    }
    let mut nodes = BTreeMap::new();
    let mut dir_index = HashMap::new();
    let mut deps = BTreeMap::new();
    for node in &pipeline.nodes {
        deps.insert(node.id.clone(), node.deps.clone());
    }
    if let Some(items) = value.get("nodes").and_then(|v| v.as_array()) {
        for item in items {
            let Some(node_id) = item.get("id").and_then(|v| v.as_str()) else {
                continue;
            };
            let status = item
                .get("status")
                .and_then(|v| v.as_str())
                .map(status_from_str)
                .unwrap_or(NodeStatus::Pending);
            let dir = item.get("dir").and_then(|v| v.as_str()).map(str::to_owned);
            if let Some(dir) = &dir {
                dir_index.insert(dir.clone(), node_id.to_owned());
            }
            nodes.insert(
                node_id.to_owned(),
                NodeState {
                    status,
                    dir,
                    outcome: item.get("outcome").and_then(|v| v.as_str()).map(str::to_owned),
                    verdict: item.get("verdict").and_then(|v| v.as_str()).map(str::to_owned),
                    started_at: None,
                },
            );
        }
    }
    let workspace_root = value
        .get("workspaceRoot")
        .and_then(|v| v.as_str())
        .map(PathBuf::from)
        .unwrap_or_else(|| runs_root.join("pipeline").join(id));
    registry().lock().unwrap().insert(
        id.to_owned(),
        RunState {
            id: id.to_owned(),
            spec,
            workspace_root,
            runs_root: runs_root.to_path_buf(),
            nodes,
            dir_index,
            deps,
            repairs: BTreeMap::new(),
            attempts: BTreeMap::new(),
        },
    );
}

fn status_from_str(value: &str) -> NodeStatus {
    match value {
        "running" => NodeStatus::Running,
        "repairing" => NodeStatus::Repairing,
        "passed" => NodeStatus::Passed,
        "failed" => NodeStatus::Failed,
        "blocked" => NodeStatus::Blocked,
        _ => NodeStatus::Pending,
    }
}

/// 带磁盘回落的 status：老流水线先补进内存再读。
pub fn status_at(id: &str, runs_root: &Path) -> Option<Value> {
    ensure_loaded(id, runs_root);
    status(id)
}
/// 对账：把「状态还是 running/repairing、但 run 其实已经结束」的节点补记进账。
///
/// 为什么需要：服务重启、或子进程被外部杀掉时，`advance_pipeline` 不会被执行，
/// 节点会永远停在「运行中 / 修复中」。这里按 run 目录里的 state.json 补记，
/// 返回需要启动的节点（可能在补记过程中派了修复轮）。
pub fn reconcile(pipeline_id: &str) -> Vec<(String, String)> {
    let pending: Vec<(String, String)> = {
        let registry = registry().lock().unwrap();
        let Some(state) = registry.get(pipeline_id) else {
            return Vec::new();
        };
        state
            .nodes
            .iter()
            .filter(|(_, node)| {
                matches!(node.status, NodeStatus::Running | NodeStatus::Repairing)
                    && node.dir.is_some()
                    && node.outcome.is_none()
            })
            .filter_map(|(id, node)| node.dir.clone().map(|dir| (id.clone(), dir)))
            .collect()
    };
    let mut starts: Vec<(String, String)> = Vec::new();
    for (node_id, dir) in pending {
        let path = Path::new(&dir).join("state.json");
        let Ok(text) = std::fs::read_to_string(path) else {
            continue;
        };
        let Ok(state_json) = serde_json::from_str::<Value>(&text) else {
            continue;
        };
        let Some(outcome) = state_json.get("outcome").and_then(|v| v.as_str()) else {
            continue;
        };
        if outcome.is_empty() {
            continue;
        }
        let verdict = state_json
            .get("rounds")
            .and_then(|v| v.as_array())
            .and_then(|rounds| rounds.last())
            .and_then(|round| round.get("verdict"))
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if let Some((_, more)) = record_finished(&dir, outcome, verdict, "") {
            starts.extend(more);
        } else {
            // 没在 dir_index 里（老快照）：直接按节点记
            if let Some((_, more)) = record(pipeline_id, &node_id, outcome, verdict, "") {
                starts.extend(more);
            }
        }
    }
    starts
}
/// 某个 run 目录属于哪条流水线的哪个节点（先查内存，再查磁盘快照）。
pub fn find_by_dir(dir: &str, runs_root: &Path) -> Option<(String, String)> {
    {
        let registry = registry().lock().unwrap();
        for (id, state) in registry.iter() {
            if let Some(node) = state.dir_index.get(dir) {
                return Some((id.clone(), node.clone()));
            }
        }
    }
    let entries = std::fs::read_dir(runs_root.join("pipelines")).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("json") {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Ok(value) = serde_json::from_str::<Value>(&text) else {
            continue;
        };
        let Some(id) = value.get("id").and_then(|v| v.as_str()) else {
            continue;
        };
        let Some(nodes) = value.get("nodes").and_then(|v| v.as_array()) else {
            continue;
        };
        for node in nodes {
            if node.get("dir").and_then(|v| v.as_str()) == Some(dir) {
                let node_id = node.get("id").and_then(|v| v.as_str()).unwrap_or("?");
                return Some((id.to_owned(), node_id.to_owned()));
            }
        }
    }
    None
}

/// 取一条流水线的 spec：内存优先，回落磁盘快照（重启后仍能「再跑一遍」）。
pub fn spec_for(id: &str, runs_root: &Path) -> Option<Value> {
    if let Some(spec) = spec_of(id) {
        return Some(spec);
    }
    let path = runs_root.join("pipelines").join(format!("{id}.json"));
    let text = std::fs::read_to_string(path).ok()?;
    let value: Value = serde_json::from_str(&text).ok()?;
    value.get("spec").cloned()
}

/// 给「再跑一遍」找一个不冲突的新 id：`<id>-r2`、`-r3` …（r1 视为原单）。
pub fn next_run_id(id: &str, runs_root: &Path) -> String {
    let dir = runs_root.join("pipelines");
    for index in 2..1000u32 {
        let candidate = format!("{id}-r{index}");
        if dir.join(format!("{candidate}.json")).exists() {
            continue;
        }
        let taken = registry().lock().unwrap().contains_key(&candidate);
        if !taken {
            return candidate;
        }
    }
    format!("{id}-r{}", std::process::id())
}
/// 节点跑了多久（秒）：跑着看 started_at，结束了看 run 里每轮 seconds 之和。
fn node_elapsed_seconds(node: &NodeState) -> Option<u64> {
    if matches!(node.status, NodeStatus::Running | NodeStatus::Repairing) {
        return node
            .started_at
            .map(|started| now_millis().saturating_sub(started) / 1000);
    }
    let dir = node.dir.as_deref()?;
    let text = std::fs::read_to_string(Path::new(dir).join("state.json")).ok()?;
    let value: Value = serde_json::from_str(&text).ok()?;
    let total: f64 = value
        .get("rounds")
        .and_then(|v| v.as_array())
        .map(|rounds| {
            rounds
                .iter()
                .filter_map(|round| round.get("seconds").and_then(|v| v.as_f64()))
                .sum()
        })
        .unwrap_or(0.0);
    if total > 0.0 {
        Some(total.round() as u64)
    } else {
        None
    }
}

/// 流水线快照（给 `GET /api/pipeline/status`）。
pub fn status(pipeline_id: &str) -> Option<Value> {
    let registry = registry().lock().unwrap();
    let state = registry.get(pipeline_id)?;
    let passed: Vec<String> = state
        .nodes
        .iter()
        .filter(|(_, node)| node.status == NodeStatus::Passed)
        .map(|(id, _)| id.clone())
        .collect();
    let failed: Vec<String> = state
        .nodes
        .iter()
        .filter(|(_, node)| node.status == NodeStatus::Failed)
        .map(|(id, _)| id.clone())
        .collect();
    let pipeline = Pipeline::parse(&state.spec).0;
    Some(json!({
        "id": state.id,
        "workspaceRoot": state.workspace_root,
        "runsRoot": state.runs_root,
        "passed": passed,
        "failed": failed,
        // 只把真正「还在等」的节点算作 ready：修复中的原节点不该再被启动一次
        "ready": pipeline
            .ready(&passed, &failed)
            .into_iter()
            .filter(|id| {
                state
                    .nodes
                    .get(id)
                    .map(|node| node.status == NodeStatus::Pending)
                    .unwrap_or(false)
            })
            .collect::<Vec<_>>(),
        "nodes": state.nodes.iter().map(|(id, node)| json!({
            "id": id,
            "status": node.status.as_str(),
            "dir": node.dir,
            "outcome": node.outcome,
            "verdict": node.verdict,
            "elapsedSeconds": node_elapsed_seconds(node),
            "deps": state.deps.get(id).cloned().unwrap_or_default(),
        })).collect::<Vec<_>>(),
    }))
}

/// 列出所有流水线：优先用内存里的实时状态，进程重启后回落到磁盘快照。
///
/// 排序：最近更新的在前（磁盘 mtime；内存里的统一算「现在」）。
pub fn list(runs_root: &Path) -> Vec<Value> {
    let dir = runs_root.join("pipelines");
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut out: Vec<(u64, Value)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("json") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|stem| stem.to_str()) else {
            continue;
        };
        let stored_at = std::fs::metadata(&path)
            .and_then(|meta| meta.modified())
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis() as u64)
            .unwrap_or(0);
        if let Some(live) = status(stem) {
            out.push((u64::MAX, live));
            continue;
        }
        let Ok(text) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Ok(value) = serde_json::from_str::<Value>(&text) else {
            continue;
        };
        out.push((stored_at, value));
    }
    out.sort_by(|a, b| b.0.cmp(&a.0));
    out.into_iter().map(|(_, value)| value).collect()
}
fn persist(pipeline_id: &str) -> Result<(), String> {
    let snapshot = {
        let registry = registry().lock().unwrap();
        let state = registry.get(pipeline_id).ok_or("unknown pipeline")?;
        let value = json!({
            "id": state.id,
            "spec": state.spec,
            "workspaceRoot": state.workspace_root,
            "nodes": state.nodes.iter().map(|(id, node)| json!({
                "id": id,
                "status": node.status.as_str(),
                "dir": node.dir,
                "outcome": node.outcome,
                "verdict": node.verdict,
            })).collect::<Vec<_>>(),
        });
        (state.runs_root.clone(), value)
    };
    let dir = snapshot.0.join("pipelines");
    std::fs::create_dir_all(&dir).map_err(|error| format!("建 pipelines 目录失败：{error}"))?;
    let text = serde_json::to_string_pretty(&snapshot.1).map_err(|error| error.to_string())?;
    std::fs::write(dir.join(format!("{pipeline_id}.json")), text)
        .map_err(|error| format!("写流水线状态失败：{error}"))
}

/// 清空注册表（测试用）。
#[cfg(test)]
pub fn reset_for_tests() {
    registry().lock().unwrap().clear();
}

/// 测试用的进程内串行锁：注册表是全局的，而 `reset_for_tests` 会**清空整张表** ——
/// 谁在这期间 `create` 了一条流水线，谁的节点就会凭空消失（实测：并行跑时
/// `record_deterministic` 找不到 state，节点解锁链直接断掉，看起来像"没派下游"）。
/// 所以凡是碰注册表的测试（本模块 + server 里跑 `pipeline_enqueue` 的）都先抢这把锁。
#[cfg(test)]
pub fn test_serial_lock() -> std::sync::MutexGuard<'static, ()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec() -> Value {
        spec_with("p1")
    }

    /// 每个测试用不同 id：注册表是全局的，并行跑同名会互相覆盖。
    fn spec_with(id: &str) -> Value {
        json!({
            "id": id,
            "goal": "把功能做完",
            "nodes": [
                {"id": "plan", "role": "planner"},
                {"id": "impl", "role": "executor", "depends_on": ["plan"]},
                {"id": "review", "role": "reviewer", "depends_on": ["impl"]}
            ]
        })
    }

    /// 注册表是全局的，测试必须串行跑（否则 reset_for_tests 会互相清掉）。
    fn serial() -> std::sync::MutexGuard<'static, ()> {
        test_serial_lock()
    }

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("yz-pipe-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn roots_start_first_then_chain_on_pass() {
        let _guard = serial();
        reset_for_tests();
        let root = temp("chain");
        let (id, starts) = create(&spec_with("chain"), &root, &root).unwrap();
        assert_eq!(starts.len(), 1, "只有根节点该启动");
        assert_eq!(starts[0].0, "plan");

        bind_dir(&id, "plan", "C:/runs/a");
        // plan 通过 → impl 解锁
        let (_, next) = record(&id, "plan", "complete", "pass", "").unwrap();
        assert_eq!(next.len(), 1);
        assert_eq!(next[0].0, "impl");

        bind_dir(&id, "impl", "C:/runs/b");
        let (_, next) = record(&id, "impl", "complete", "pass", "").unwrap();
        assert_eq!(next.len(), 1);
        assert_eq!(next[0].0, "review");

        // nodes 按 id 字母序：impl / plan / review
        let state = status(&id).unwrap();
        assert_eq!(state["nodes"][1]["status"], "passed", "plan 已通过");
        assert_eq!(state["nodes"][2]["status"], "pending", "review 还没解锁（impl 尚未通过）");
        assert_eq!(state["ready"][0], "review");
    }

    /// 普通节点失败 → 自动派一轮修复；修复通过 → 原节点算过，下游解锁。
    #[test]
    fn failure_spawns_repair_and_pass_resumes() {
        let _guard = serial();
        reset_for_tests();
        let root = temp("repair-ok");
        let (id, _) = create(&spec_with("repair-ok"), &root, &root).unwrap();
        bind_dir(&id, "plan", "C:/runs/plan");
        let (_, next) = record(&id, "plan", "failed", "", "第 1 轮结论：fail\n- handoff 没过：缺 pipeline/plan.md").unwrap();
        assert_eq!(next.len(), 1, "失败应当派一轮修复");
        assert_eq!(next[0].0, "plan-r1");
        assert!(next[0].1.contains("修复轮"), "修复正文要说明这是修复轮");
        assert!(next[0].1.contains("缺 pipeline/plan.md"), "修复正文要带上失败证据");
        let state = status(&id).unwrap();
        assert_eq!(state["nodes"][1]["status"], "repairing", "原节点进修复中");

        bind_dir(&id, "plan-r1", "C:/runs/plan-r1");
        let (_, next) = record(&id, "plan-r1", "complete", "pass", "").unwrap();
        assert_eq!(next.len(), 1, "修复通过后解锁 impl");
        assert_eq!(next[0].0, "impl");
        let state = status(&id).unwrap();
        assert_eq!(state["nodes"][1]["status"], "passed", "原节点算通过");
    }

    /// 修复也没过、次数用尽 → 原节点判失败，下游 blocked，不再派第二轮。
    #[test]
    fn repair_exhausted_blocks_downstream() {
        let _guard = serial();
        reset_for_tests();
        let root = temp("repair-bad");
        let (id, _) = create(&spec_with("repair-bad"), &root, &root).unwrap();
        bind_dir(&id, "plan", "C:/runs/p");
        let (_, next) = record(&id, "plan", "failed", "", "").unwrap();
        assert_eq!(next[0].0, "plan-r1");
        bind_dir(&id, "plan-r1", "C:/runs/p-r1");
        let (_, next) = record(&id, "plan-r1", "failed", "", "").unwrap();
        assert!(next.is_empty(), "次数用尽后不该再派修复");
        let state = status(&id).unwrap();
        assert_eq!(state["nodes"][1]["status"], "failed");
        assert_eq!(state["nodes"][0]["status"], "blocked");
    }

    /// `repair: false` → 不自动修，直接判失败并阻塞下游。
    #[test]
    fn repair_disabled_fails_fast() {
        let _guard = serial();
        reset_for_tests();
        let root = temp("repair-off");
        let mut spec = spec_with("repair-off");
        spec["repair"] = serde_json::json!(false);
        let (id, _) = create(&spec, &root, &root).unwrap();
        bind_dir(&id, "plan", "C:/runs/off");
        let (_, next) = record(&id, "plan", "failed", "", "").unwrap();
        assert!(next.is_empty(), "关掉修复就不该派修复轮");
        let state = status(&id).unwrap();
        assert_eq!(state["nodes"][1]["status"], "failed");
        assert_eq!(state["nodes"][0]["status"], "blocked");
    }

    /// 对账：run 已经在磁盘上结束了，但流水线还停在 running → 补记并派修复轮。
    #[test]
    fn reconcile_picks_up_finished_run() {
        let _guard = serial();
        reset_for_tests();
        let root = temp("reconcile");
        let (id, _) = create(&spec_with("reconcile"), &root, &root).unwrap();
        let dir = root.join("run-a");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("state.json"),
            json!({"outcome": "blocked", "rounds": [{"verdict": ""}]}).to_string(),
        )
        .unwrap();
        bind_dir(&id, "plan", dir.to_str().unwrap());
        let starts = reconcile(&id);
        assert_eq!(starts.len(), 1, "失败应当派修复轮");
        assert_eq!(starts[0].0, "plan-r1");
        let state = status(&id).unwrap();
        assert_eq!(state["nodes"][1]["status"], "repairing");
    }

    /// 服务重启后（内存清空），老流水线仍能按磁盘快照读出来。
    #[test]
    fn status_falls_back_to_disk_snapshot() {
        let _guard = serial();
        reset_for_tests();
        let root = temp("snapshot");
        let (id, _) = create(&spec_with("snapshot"), &root, &root).unwrap();
        bind_dir(&id, "plan", "C:/runs/snap");
        reset_for_tests(); // 模拟重启：内存丢光
        let state = status_at(&id, &root).expect("磁盘快照应能读出来");
        assert_eq!(state["id"], json!(id));
        let nodes = state["nodes"].as_array().unwrap();
        assert!(nodes.iter().any(|node| node["id"] == json!("plan")));
    }

    #[test]
    fn node_body_has_acceptance_and_handoff_hint() {
        let _guard = serial();
        let body = node_body(&spec(), "impl", "executor");
        assert!(body.contains("```yaml acceptance"));
        assert!(body.contains("pipeline/impl.md"));
        assert!(body.contains("本节点：impl"));
    }
}


















