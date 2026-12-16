//! C3 多智能体：合并 gate（纯逻辑，不调用模型）。
//!
//! 场景：base 工作区被复制给若干 agent，各自独立修改；合并时按「谁碰了哪个文件」判定：
//! * 同一路径被 ≥2 个 agent 改动（或删改混合）→ **冲突，拒绝合并**（保守，不做自动三方合并）；
//! * 只被 1 个 agent 改动 / 删除 → 采纳；
//! * 没人碰的文件 → 保留 base。
//!
//! 内容比较复用 `fingerprint`（FNV-1a + 大小），不引第三方 crate。
//! 合并计划是确定性的：审查者用同样的输入重算一次即可「只读复现」。

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use crate::fingerprint::{workspace_fingerprint, FilePrint, Fingerprint};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Touch {
    Upsert, // 新增或内容变化
    Delete, // 相对 base 被删
}

#[derive(Clone, Debug)]
pub struct FileDecision {
    pub path: String,
    pub agent: String,
    pub delete: bool,
}

#[derive(Clone, Debug)]
pub struct MergePlan {
    pub ok: bool,
    pub agents: Vec<String>,
    pub conflicts: Vec<(String, Vec<String>)>, // (path, agents)
    pub decisions: Vec<FileDecision>,
    pub unchanged: usize,
}

fn same(a: Option<&FilePrint>, b: Option<&FilePrint>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(x), Some(y)) => x.size == y.size && x.hash == y.hash,
        _ => false,
    }
}

fn all_paths(prints: &[&Fingerprint]) -> Vec<String> {
    let mut set = std::collections::BTreeSet::new();
    for fp in prints {
        for k in fp.keys() {
            set.insert(k.clone());
        }
    }
    set.into_iter().collect()
}

/// 计算合并计划（只读，不写任何目录）。
pub fn plan_merge(base: &Path, agents: &[(String, PathBuf)]) -> MergePlan {
    let base_fp = workspace_fingerprint(base);
    let mut prints: Vec<(&String, Fingerprint)> = Vec::new();
    for (name, dir) in agents {
        prints.push((name, workspace_fingerprint(dir)));
    }
    // 每个路径 → 哪些 agent 碰过它
    let mut by_path: BTreeMap<String, Vec<(String, Touch)>> = BTreeMap::new();
    for (name, fp) in &prints {
        let refs: Vec<&Fingerprint> = vec![&base_fp, fp];
        for path in all_paths(&refs) {
            let b = base_fp.get(&path);
            let a = fp.get(&path);
            if same(b, a) {
                continue;
            }
            let touch = if a.is_some() {
                Touch::Upsert
            } else {
                Touch::Delete
            };
            by_path
                .entry(path)
                .or_default()
                .push(((*name).clone(), touch));
        }
    }
    let mut conflicts = Vec::new();
    let mut decisions = Vec::new();
    for (path, hits) in &by_path {
        if hits.len() >= 2 {
            conflicts.push((path.clone(), hits.iter().map(|(n, _)| n.clone()).collect()));
        } else {
            let (agent, touch) = &hits[0];
            decisions.push(FileDecision {
                path: path.clone(),
                agent: agent.clone(),
                delete: *touch == Touch::Delete,
            });
        }
    }
    let agent_names: Vec<String> = agents.iter().map(|(n, _)| n.clone()).collect();
    MergePlan {
        ok: conflicts.is_empty(),
        agents: agent_names,
        conflicts,
        decisions,
        unchanged: base_fp.len().saturating_sub(by_path.len()),
    }
}

impl MergePlan {
    pub fn to_json(&self) -> Value {
        json!({
            "ok": self.ok,
            "agents": self.agents,
            "unchanged": self.unchanged,
            "conflicts": self.conflicts.iter().map(|(p, a)| json!({
                "path": p, "agents": a,
            })).collect::<Vec<_>>(),
            "decisions": self.decisions.iter().map(|d| json!({
                "path": d.path, "agent": d.agent, "delete": d.delete,
            })).collect::<Vec<_>>(),
        })
    }
}

fn copy_file(src: &Path, dst: &Path) -> Result<(), String> {
    if let Some(parent) = dst.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::copy(src, dst)
        .map_err(|e| format!("copy {} -> {}: {e}", src.display(), dst.display()))?;
    Ok(())
}

/// 执行合并：把结果写到 dest（要求 dest 不存在或为空，避免误删用户目录）。
/// 有冲突时直接返回 Err，不写任何东西。
pub fn apply_merge(
    base: &Path,
    agents: &[(String, PathBuf)],
    dest: &Path,
    plan: &MergePlan,
) -> Result<Value, String> {
    if !plan.ok {
        return Err(format!(
            "merge 有 {} 处冲突，拒绝写入：{}",
            plan.conflicts.len(),
            plan.conflicts
                .iter()
                .map(|(p, a)| format!("{p}({})", a.join(",")))
                .collect::<Vec<_>>()
                .join("; ")
        ));
    }
    if dest.exists() {
        let mut it = std::fs::read_dir(dest).map_err(|e| e.to_string())?;
        if it.next().is_some() {
            return Err(format!("目标目录非空，拒绝覆盖：{}", dest.display()));
        }
    }
    std::fs::create_dir_all(dest).map_err(|e| e.to_string())?;

    // 1) 先复制 base 全量（fingerprint 已排除 .git/.harness 等）
    let base_fp = workspace_fingerprint(base);
    for path in base_fp.keys() {
        copy_file(&base.join(path), &dest.join(path))?;
    }
    // 2) 按决策覆盖 / 删除
    let dirs: BTreeMap<&str, &Path> = agents
        .iter()
        .map(|(n, d)| (n.as_str(), d.as_path()))
        .collect();
    let mut applied = 0usize;
    for d in &plan.decisions {
        let agent_dir = dirs
            .get(d.agent.as_str())
            .ok_or_else(|| format!("unknown agent {}", d.agent))?;
        if d.delete {
            let f = dest.join(&d.path);
            if f.exists() {
                std::fs::remove_file(&f).map_err(|e| e.to_string())?;
            }
        } else {
            copy_file(&agent_dir.join(&d.path), &dest.join(&d.path))?;
        }
        applied += 1;
    }
    Ok(json!({
        "ok": true,
        "dest": dest.display().to_string(),
        "unchanged": plan.unchanged,
        "applied": applied,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(tag: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("harness-merge-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&p);
        std::fs::create_dir_all(&p).unwrap();
        p
    }
    fn write(root: &Path, rel: &str, s: &str) {
        let f = root.join(rel);
        std::fs::create_dir_all(f.parent().unwrap()).unwrap();
        std::fs::write(f, s).unwrap();
    }
    fn agents(base: &Path, specs: &[(&str, &[(&str, &str)], &[&str])]) -> Vec<(String, PathBuf)> {
        // specs: (name, [(rel, content)], [deleted rel])
        let mut out = Vec::new();
        let bfp = workspace_fingerprint(base);
        for (name, upserts, deletes) in specs {
            let dir = base.parent().unwrap().join(format!("agent-{name}"));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            for p in bfp.keys() {
                if deletes.contains(&p.as_str()) {
                    continue;
                }
                write(
                    &dir,
                    p,
                    &std::fs::read_to_string(base.join(p)).unwrap_or_default(),
                );
            }
            for (rel, content) in *upserts {
                write(&dir, rel, content);
            }
            out.push(((*name).to_owned(), dir));
        }
        out
    }

    #[test]
    fn disjoint_changes_merge_ok() {
        let base = tmp("disjoint").join("base");
        write(&base, "a.txt", "a0");
        write(&base, "shared.txt", "s");
        let ag = agents(
            &base,
            &[
                ("exec1", &[("a.txt", "a1")], &[]),
                ("exec2", &[("b.txt", "b")], &[]),
            ],
        );
        let plan = plan_merge(&base, &ag);
        assert!(plan.ok, "{:?}", plan.conflicts);
        assert_eq!(plan.conflicts.len(), 0);
        assert_eq!(plan.decisions.len(), 2);
        let dest = base.parent().unwrap().join("merged");
        let rep = apply_merge(&base, &ag, &dest, &plan).unwrap();
        assert_eq!(rep["applied"], json!(2));
        assert_eq!(std::fs::read_to_string(dest.join("a.txt")).unwrap(), "a1");
        assert_eq!(std::fs::read_to_string(dest.join("b.txt")).unwrap(), "b");
        assert_eq!(
            std::fs::read_to_string(dest.join("shared.txt")).unwrap(),
            "s"
        );
    }

    #[test]
    fn same_file_is_conflict_and_apply_refuses() {
        let base = tmp("conflict").join("base");
        write(&base, "x.txt", "0");
        let ag = agents(
            &base,
            &[
                ("exec1", &[("x.txt", "1")], &[]),
                ("exec2", &[("x.txt", "2")], &[]),
            ],
        );
        let plan = plan_merge(&base, &ag);
        assert!(!plan.ok);
        assert_eq!(plan.conflicts.len(), 1);
        assert_eq!(plan.conflicts[0].0, "x.txt");
        assert_eq!(plan.conflicts[0].1.len(), 2);
        let dest = base.parent().unwrap().join("merged");
        assert!(apply_merge(&base, &ag, &dest, &plan).is_err());
        assert!(!dest.join("x.txt").exists(), "冲突时不得写入 dest");
    }

    #[test]
    fn delete_by_one_agent_is_applied() {
        let base = tmp("delete").join("base");
        write(&base, "a.txt", "a");
        write(&base, "gone.txt", "g");
        let ag = agents(&base, &[("exec1", &[("a.txt", "a1")], &["gone.txt"])]);
        let plan = plan_merge(&base, &ag);
        assert!(plan.ok);
        assert!(plan
            .decisions
            .iter()
            .any(|d| d.path == "gone.txt" && d.delete));
        let dest = base.parent().unwrap().join("merged");
        apply_merge(&base, &ag, &dest, &plan).unwrap();
        assert!(!dest.join("gone.txt").exists());
        assert_eq!(std::fs::read_to_string(dest.join("a.txt")).unwrap(), "a1");
    }

    #[test]
    fn reviewer_readonly_reproduces_same_plan() {
        let base = tmp("repro").join("base");
        write(&base, "x.txt", "0");
        let ag = agents(
            &base,
            &[
                ("exec1", &[("y.txt", "1")], &[]),
                ("exec2", &[("z.txt", "2")], &[]),
            ],
        );
        let p1 = plan_merge(&base, &ag).to_json();
        let p2 = plan_merge(&base, &ag).to_json();
        assert_eq!(p1, p2, "审查者只读重算应得到完全一样的计划");
        assert_eq!(p1["ok"], json!(true));
    }
}
