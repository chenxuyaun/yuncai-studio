//! C3 流水线编排骨架（纯逻辑，不调用模型、不写工作区）。
//!
//! 一条流水线是 DAG：节点有角色（planner / executor / reviewer）或闸门（gate: merge / review），
//! 通过 depends_on 声明依赖。编排器只做三件事：
//!   1. 校验 spec（id 唯一、依赖存在、无环、gate 类型合法）；
//!   2. 算拓扑层级（同层节点可并行）；
//!   3. 维护一个状态机：给定已完成/失败集合，算出「现在哪些节点可跑」，失败会阻塞下游。
//!
//! 它不启动 DSH 会话、不调用 /api/merge；真正的执行留给调用方（GUI / 脚本 / 未来的 orchestrator）。
//! 这样 review gate 可以只读复现：同样的 spec + 同样的完成集合 → 同样的 ready 集合。

use std::collections::{BTreeMap, BTreeSet, VecDeque};

use serde_json::{json, Value};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum NodeKind {
    Planner,
    Executor,
    Reviewer,
    /// 确定性节点：直接跑 `cmd`，不经过模型（见 `server::run_deterministic_node`）。
    Deterministic,
    MergeGate,
    ReviewGate,
    Unknown,
}

#[derive(Clone, Debug)]
pub struct Node {
    pub id: String,
    pub kind: NodeKind,
    pub deps: Vec<String>,
    pub worktree: Option<String>,
    /// 确定性节点要跑的命令（`role: deterministic` 必填）
    pub cmd: Option<String>,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Status {
    Pending,
    Ready,
    Passed,
    Failed,
    Blocked,
}

#[derive(Clone, Debug)]
pub struct Pipeline {
    pub id: String,
    pub nodes: Vec<Node>,
    pub order: Vec<String>, // 拓扑序（稳定）
}

impl Pipeline {
    /// 从 JSON spec 解析并校验；返回 (pipeline, errors)。errors 非空时 pipeline 不可用。
    pub fn parse(spec: &Value) -> (Pipeline, Vec<String>) {
        let mut errors = Vec::new();
        let id = spec
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or("pipeline")
            .to_owned();
        let mut nodes: Vec<Node> = Vec::new();
        let mut seen: BTreeSet<String> = BTreeSet::new();

        let raw_nodes = spec
            .get("nodes")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        if raw_nodes.is_empty() {
            errors.push("nodes 为空".to_owned());
        }
        for n in &raw_nodes {
            let nid = n
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_owned();
            if nid.trim().is_empty() {
                errors.push("有节点缺 id".to_owned());
                continue;
            }
            if !seen.insert(nid.clone()) {
                errors.push(format!("节点 id 重复：{nid}"));
                continue;
            }
            let deps: Vec<String> = n
                .get("depends_on")
                .and_then(|v| v.as_array())
                .map(|a| {
                    a.iter()
                        .filter_map(|x| x.as_str().map(str::to_owned))
                        .collect()
                })
                .unwrap_or_default();
            let role = n.get("role").and_then(|v| v.as_str()).unwrap_or("");
            let gate = n.get("gate").and_then(|v| v.as_str()).unwrap_or("");
            let explicit_kind = n.get("kind").and_then(|v| v.as_str()).unwrap_or("");
            let kind = if explicit_kind == "gate" || !gate.is_empty() {
                match gate {
                    "merge" => NodeKind::MergeGate,
                    "review" => NodeKind::ReviewGate,
                    "" => {
                        errors.push(format!("{nid}: gate 节点缺 gate 字段（merge/review）"));
                        NodeKind::Unknown
                    }
                    other => {
                        errors.push(format!("{nid}: 未知 gate 类型 {other}"));
                        NodeKind::Unknown
                    }
                }
            } else {
                match role {
                    "planner" => NodeKind::Planner,
                    "executor" => NodeKind::Executor,
                    "reviewer" => NodeKind::Reviewer,
                    "deterministic" => NodeKind::Deterministic,
                    "" => {
                        errors.push(format!(
                            "{nid}: 缺 role（planner/executor/reviewer/deterministic）"
                        ));
                        NodeKind::Unknown
                    }
                    other => {
                        errors.push(format!("{nid}: 未知 role {other}"));
                        NodeKind::Unknown
                    }
                }
            };
            let cmd = n
                .get("cmd")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(str::to_owned);
            if kind == NodeKind::Deterministic && cmd.is_none() {
                errors.push(format!("{nid}: 确定性节点必须给 cmd（要跑的命令）"));
            }
            nodes.push(Node {
                id: nid,
                kind,
                deps,
                worktree: n
                    .get("worktree")
                    .and_then(|v| v.as_str())
                    .map(str::to_owned),
                cmd,
            });
        }

        let ids: BTreeSet<String> = nodes.iter().map(|n| n.id.clone()).collect();
        for n in &nodes {
            for d in &n.deps {
                if !ids.contains(d) {
                    errors.push(format!("{} 依赖了不存在的节点 {d}", n.id));
                }
                if d == &n.id {
                    errors.push(format!("{} 依赖自己", n.id));
                }
            }
        }

        // 拓扑排序（Kahn），同时检测环。
        let mut indeg: BTreeMap<&str, usize> = BTreeMap::new();
        let mut children: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
        for n in &nodes {
            indeg.entry(n.id.as_str()).or_insert(0);
        }
        for n in &nodes {
            for d in &n.deps {
                if ids.contains(d) {
                    *indeg.entry(n.id.as_str()).or_insert(0) += 1;
                    children.entry(d.as_str()).or_default().push(n.id.as_str());
                }
            }
        }
        let mut q: VecDeque<&str> = indeg
            .iter()
            .filter(|(_, v)| **v == 0)
            .map(|(k, _)| *k)
            .collect::<Vec<_>>()
            .into();
        let mut order: Vec<String> = Vec::new();
        while let Some(cur) = q.pop_front() {
            order.push(cur.to_owned());
            if let Some(cs) = children.get(cur) {
                for c in cs {
                    let e = indeg.entry(c).or_insert(0);
                    *e -= 1;
                    if *e == 0 {
                        q.push_back(c);
                    }
                }
            }
        }
        if order.len() != nodes.len() {
            errors.push("依赖有环（或不可达节点）".to_owned());
        }

        // 结构性建议（不算致命错误）：merge gate 前面应至少有两个「干活的」节点。
        for n in &nodes {
            if n.kind == NodeKind::MergeGate {
                let exec_upstream = n
                    .deps
                    .iter()
                    .filter(|d| {
                        nodes.iter().any(|x| {
                            &x.id == *d
                                && matches!(x.kind, NodeKind::Executor | NodeKind::Deterministic)
                        })
                    })
                    .count();
                if exec_upstream < 2 {
                    errors.push(format!(
                        "{}: merge gate 直接依赖的干活节点少于 2 个（{}），多 agent 合并意义不大",
                        n.id, exec_upstream
                    ));
                }
            }
        }

        (Pipeline { id, nodes, order }, errors)
    }

    /// 拓扑层级：同层节点之间无依赖，可并行。
    pub fn levels(&self) -> Vec<Vec<String>> {
        let mut done: BTreeSet<String> = BTreeSet::new();
        let mut remaining: Vec<&Node> = self.nodes.iter().collect();
        let mut out = Vec::new();
        while !remaining.is_empty() {
            let level: Vec<String> = remaining
                .iter()
                .filter(|n| n.deps.iter().all(|d| done.contains(d)))
                .map(|n| n.id.clone())
                .collect();
            if level.is_empty() {
                break;
            }
            for id in &level {
                done.insert(id.clone());
            }
            remaining.retain(|n| !level.contains(&n.id));
            out.push(level);
        }
        out
    }

    /// 状态机：给定已通过 / 已失败节点，返回每个节点当前状态。
    /// 规则：依赖全 passed → ready；任一依赖 failed/blocked → blocked；自身结果优先。
    pub fn statuses(&self, passed: &[String], failed: &[String]) -> BTreeMap<String, Status> {
        let p: BTreeSet<&str> = passed.iter().map(String::as_str).collect();
        let f: BTreeSet<&str> = failed.iter().map(String::as_str).collect();
        let mut out: BTreeMap<String, Status> = BTreeMap::new();
        // 按拓扑序推进，保证下游能看到上游的 blocked 传播。
        for id in &self.order {
            if p.contains(id.as_str()) {
                out.insert(id.clone(), Status::Passed);
                continue;
            }
            if f.contains(id.as_str()) {
                out.insert(id.clone(), Status::Failed);
                continue;
            }
            let node = self.nodes.iter().find(|n| &n.id == id).unwrap();
            let mut blocked = false;
            let mut ready = true;
            for d in &node.deps {
                match out.get(d) {
                    Some(Status::Passed) => {}
                    Some(Status::Failed) | Some(Status::Blocked) => blocked = true,
                    _ => ready = false,
                }
            }
            out.insert(
                id.clone(),
                if blocked {
                    Status::Blocked
                } else if ready {
                    Status::Ready
                } else {
                    Status::Pending
                },
            );
        }
        out
    }

    /// 当前可启动的节点（review gate 只读复现的入口）。
    pub fn ready(&self, passed: &[String], failed: &[String]) -> Vec<String> {
        self.statuses(passed, failed)
            .into_iter()
            .filter(|(_, s)| *s == Status::Ready)
            .map(|(k, _)| k)
            .collect()
    }

    pub fn to_json(&self) -> Value {
        json!({
            "id": self.id,
            "order": self.order,
            "levels": self.levels(),
            "nodes": self.nodes.iter().map(|n| json!({
                "id": n.id,
                "kind": format!("{:?}", n.kind),
                "deps": n.deps,
                "worktree": n.worktree,
            })).collect::<Vec<_>>(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec() -> Value {
        json!({
            "id": "p1",
            "nodes": [
                {"id": "plan", "role": "planner"},
                {"id": "exec-a", "role": "executor", "depends_on": ["plan"], "worktree": "a"},
                {"id": "exec-b", "role": "executor", "depends_on": ["plan"], "worktree": "b"},
                {"id": "merge", "kind": "gate", "gate": "merge", "depends_on": ["exec-a", "exec-b"]},
                {"id": "review", "role": "reviewer", "depends_on": ["merge"]}
            ]
        })
    }

    #[test]
    fn valid_pipeline_topo_and_levels() {
        let (p, errs) = Pipeline::parse(&spec());
        assert!(errs.is_empty(), "{errs:?}");
        assert_eq!(p.order, vec!["plan", "exec-a", "exec-b", "merge", "review"]);
        let lv = p.levels();
        assert_eq!(lv.len(), 4);
        assert_eq!(lv[0], vec!["plan"]);
        assert_eq!(lv[1].len(), 2, "两个 executor 应同层并行");
        assert!(lv[1].contains(&"exec-a".to_owned()) && lv[1].contains(&"exec-b".to_owned()));
        assert_eq!(lv[2], vec!["merge"]);
        assert_eq!(lv[3], vec!["review"]);
    }

    #[test]
    fn ready_starts_at_root_then_advances() {
        let (p, _) = Pipeline::parse(&spec());
        assert_eq!(p.ready(&[], &[]), vec!["plan"]);
        assert_eq!(p.ready(&["plan".into()], &[]).len(), 2);
        let r = p.ready(&["plan".into(), "exec-a".into(), "exec-b".into()], &[]);
        assert_eq!(r, vec!["merge"]);
        assert_eq!(
            p.ready(
                &[
                    "plan".into(),
                    "exec-a".into(),
                    "exec-b".into(),
                    "merge".into()
                ],
                &[]
            ),
            vec!["review"]
        );
        assert!(p
            .ready(
                &[
                    "plan".into(),
                    "exec-a".into(),
                    "exec-b".into(),
                    "merge".into(),
                    "review".into()
                ],
                &[]
            )
            .is_empty());
    }

    #[test]
    fn failure_blocks_downstream() {
        let (p, _) = Pipeline::parse(&spec());
        let st = p.statuses(&["plan".into()], &["exec-a".into()]);
        assert_eq!(st["exec-a"], Status::Failed);
        assert_eq!(st["merge"], Status::Blocked, "exec-a 失败应阻塞 merge");
        assert_eq!(st["review"], Status::Blocked);
        assert!(p
            .ready(&["plan".into()], &["exec-a".into()])
            .contains(&"exec-b".to_owned()));
    }

    #[test]
    fn reviewer_readonly_reproduces() {
        let (p, _) = Pipeline::parse(&spec());
        let passed = vec!["plan".to_owned(), "exec-a".to_owned()];
        assert_eq!(p.ready(&passed, &[]), p.ready(&passed, &[]));
        assert_eq!(p.to_json()["levels"], p.to_json()["levels"]);
    }

    /// 确定性节点：`role: deterministic` + `cmd` 必填；缺 cmd（或只给空白）要报错。
    #[test]
    fn deterministic_node_requires_cmd() {
        let ok = json!({"id": "p", "nodes": [
            {"id": "a", "role": "deterministic", "cmd": "echo hi"},
            {"id": "b", "role": "deterministic", "cmd": "echo hi"},
            {"id": "m", "kind": "gate", "gate": "merge", "depends_on": ["a", "b"]}
        ]});
        let (pipeline, errors) = Pipeline::parse(&ok);
        assert!(errors.is_empty(), "{errors:?}");
        let a = pipeline.nodes.iter().find(|n| n.id == "a").unwrap();
        assert_eq!(a.kind, NodeKind::Deterministic);
        assert_eq!(a.cmd.as_deref(), Some("echo hi"));

        let missing = json!({"id": "p", "nodes": [
            {"id": "a", "role": "deterministic"},
            {"id": "b", "role": "deterministic", "cmd": "echo hi"},
            {"id": "m", "kind": "gate", "gate": "merge", "depends_on": ["a", "b"]}
        ]});
        let (_, errors) = Pipeline::parse(&missing);
        assert!(
            errors.iter().any(|e| e.contains("必须给 cmd")),
            "缺 cmd 要报错：{errors:?}"
        );

        let blank = json!({"id": "p", "nodes": [
            {"id": "a", "role": "deterministic", "cmd": "   "},
            {"id": "b", "role": "deterministic", "cmd": "echo hi"},
            {"id": "m", "kind": "gate", "gate": "merge", "depends_on": ["a", "b"]}
        ]});
        let (_, errors) = Pipeline::parse(&blank);
        assert!(
            errors.iter().any(|e| e.contains("必须给 cmd")),
            "{errors:?}"
        );
    }

    #[test]
    fn invalid_specs_are_rejected() {
        let cycle = json!({"nodes": [
            {"id":"a","role":"planner","depends_on":["b"]},
            {"id":"b","role":"executor","depends_on":["a"]}
        ]});
        let (_, e) = Pipeline::parse(&cycle);
        assert!(e.iter().any(|x| x.contains("环")), "{e:?}");

        let dup = json!({"nodes": [
            {"id":"a","role":"planner"},
            {"id":"a","role":"executor"}
        ]});
        let (_, e) = Pipeline::parse(&dup);
        assert!(e.iter().any(|x| x.contains("重复")), "{e:?}");

        let bad_dep = json!({"nodes": [
            {"id":"a","role":"planner","depends_on":["ghost"]}
        ]});
        let (_, e) = Pipeline::parse(&bad_dep);
        assert!(e.iter().any(|x| x.contains("不存在")), "{e:?}");

        let bad_gate = json!({"nodes": [
            {"id":"a","role":"executor"},{"id":"b","role":"executor"},
            {"id":"m","kind":"gate","depends_on":["a","b"]}
        ]});
        let (_, e) = Pipeline::parse(&bad_gate);
        assert!(e.iter().any(|x| x.contains("gate 字段")), "{e:?}");

        let single_exec_merge = json!({"nodes": [
            {"id":"a","role":"executor"},
            {"id":"m","kind":"gate","gate":"merge","depends_on":["a"]}
        ]});
        let (_, e) = Pipeline::parse(&single_exec_merge);
        assert!(e.iter().any(|x| x.contains("少于 2")), "{e:?}");
    }
}
