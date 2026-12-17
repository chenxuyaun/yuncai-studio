//! 事后对账与体检（Python 版 `verify` / `diagnose` 的移植）。
//!
//! 两者的价值都在"不信任记录、重新去问磁盘"：
//! * `verify` 重跑某一轮的验收，和当初记下的判定比对；
//! * `diagnose` 直接看状态文件，把不一致的地方点出来。
//!
//! 退出码与 Python 版对齐：verify 全部一致 0、有分歧 1、blocked 轮无从对账 4。

use std::path::Path;

use serde_json::{json, Value};

use crate::accept;
use crate::state::Run;

/// 重跑第 `round` 轮的验收，与记录比对。返回 (退出码, 报告行)。
pub fn verify(run_dir: &Path, round: u32) -> (i32, Vec<String>) {
    let mut out = Vec::new();
    let run = match Run::load(run_dir) {
        Ok(r) => r,
        Err(err) => return (5, vec![format!("error: {err}")]),
    };
    let audit_path = run.round_dir(round).join("audit.json");
    let audit: Value = match std::fs::read_to_string(&audit_path)
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
    {
        Some(v) => v,
        None => {
            return (
                5,
                vec![format!(
                    "error: no audit.json for round {round} at {}",
                    audit_path.display()
                )],
            )
        }
    };
    let verdict = audit.get("verdict").and_then(|v| v.as_str()).unwrap_or("?");
    if verdict == "blocked" {
        out.push(format!(
            "round {round}: verdict=blocked, evidence={} -- NOTHING TO RECONCILE",
            audit
                .get("evidence")
                .and_then(|e| e.as_array())
                .map(|a| a.len())
                .unwrap_or(0)
        ));
        return (4, out);
    }

    let workspace = Path::new(
        run.state
            .get("workspace")
            .and_then(|v| v.as_str())
            .unwrap_or("."),
    );
    let recorded: Vec<Value> = audit
        .get("evidence")
        .and_then(|e| e.as_array())
        .cloned()
        .unwrap_or_default();
    let fresh = accept::run_all(&run.acceptance(), workspace);

    let mut disagree = 0;
    for item in &fresh {
        let id = item
            .get("acceptance_id")
            .and_then(|v| v.as_str())
            .unwrap_or("?");
        let old = recorded
            .iter()
            .find(|e| e.get("acceptance_id").and_then(|v| v.as_str()) == Some(id))
            .and_then(|e| e.get("ok"))
            .and_then(|v| v.as_bool());
        let now = item.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
        match old {
            Some(before) if before == now => {
                out.push(format!("{id}: recorded ok={before}, now ok={now} -- AGREE"));
            }
            Some(before) => {
                disagree += 1;
                out.push(format!(
                    "{id}: recorded ok={before}, now ok={now} -- DISAGREE"
                ));
            }
            None => {
                disagree += 1;
                out.push(format!(
                    "{id}: no recorded result, now ok={now} -- DISAGREE"
                ));
            }
        }
    }
    if disagree == 0 {
        (0, out)
    } else {
        (1, out)
    }
}

fn pid_alive(pid: u32) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let out = std::process::Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/NH"])
            .creation_flags(0x0800_0000)
            .output();
        if let Ok(out) = out {
            let text = String::from_utf8_lossy(&out.stdout);
            return text.contains(&pid.to_string());
        }
        false
    }
    #[cfg(not(windows))]
    {
        Path::new(&format!("/proc/{pid}")).exists()
    }
}

/// 体检：返回 (是否干净, 问题列表)。
pub fn diagnose(run_dir: &Path) -> (bool, Vec<Value>, Option<String>) {
    let run = match Run::load(run_dir) {
        Ok(r) => r,
        Err(err) => return (false, vec![], Some(err)),
    };
    let rounds = run.rounds();
    let mut problems: Vec<Value> = Vec::new();
    let mut push = |code: &str, severity: &str, detail: String| {
        problems.push(json!({"code": code, "severity": severity, "detail": detail}));
    };

    if let Some(halted) = run.state.get("halted") {
        push(
            "halted",
            "high",
            format!(
                "run is halted: {}",
                halted
                    .get("reason")
                    .and_then(|v| v.as_str())
                    .unwrap_or("(no reason)")
            ),
        );
    }

    let started = run.budget().get("rounds_started").copied().unwrap_or(0);
    if started > rounds.len() as u64 {
        push(
            "ledger_gap",
            "high",
            format!(
                "{} round(s) started but only {} recorded",
                started,
                rounds.len()
            ),
        );
    }

    for r in &rounds {
        let n = r.get("n").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
        if !run.round_dir(n).join("audit.json").exists() {
            push(
                "missing_audit",
                "high",
                format!("round {n} has no audit.json"),
            );
        }
        if r.get("verdict").and_then(|v| v.as_str()) == Some("pass")
            && r.get("verified").and_then(|v| v.as_bool()) != Some(true)
        {
            push(
                "unverified_pass",
                "high",
                format!("round {n} is pass but verified={:?}", r.get("verified")),
            );
        }
    }

    if !run.dir.join("report.json").exists() && !rounds.is_empty() {
        push(
            "no_report",
            "medium",
            format!(
                "report.json does not exist although {} round(s) were recorded",
                rounds.len()
            ),
        );
    }

    let lock = run.dir.join("state.lock");
    if let Ok(text) = std::fs::read_to_string(&lock) {
        if let Ok(pid) = text.trim().parse::<u32>() {
            if !pid_alive(pid) {
                push(
                    "stale_lock",
                    "medium",
                    format!("state.lock names pid {pid}, which is no longer alive"),
                );
            }
        }
    }

    if run.state.get("halted").is_none() {
        let blocked: Vec<u64> = rounds
            .iter()
            .filter(|r| r.get("verdict").and_then(|v| v.as_str()) == Some("blocked"))
            .filter(|r| r.get("crash_tail").and_then(|v| v.as_bool()) != Some(true))
            .filter_map(|r| r.get("n").and_then(|v| v.as_u64()))
            .collect();
        if !blocked.is_empty() {
            push(
                "blocked_without_halt",
                "medium",
                format!("round(s) {blocked:?} ended blocked but state.halted is absent"),
            );
        }
    }

    if run.acceptance().is_empty() {
        push(
            "no_acceptance",
            "medium",
            "state.acceptance is empty".to_owned(),
        );
    }

    (problems.is_empty(), problems, None)
}
