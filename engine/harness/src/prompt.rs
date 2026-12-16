//! 每轮给执行者的提示词 + 交给下一轮的 handoff。
//!
//! Python 版的教训（review O2）：fresh 模式第二轮曾经给了一份**没有任务文本**的提示词
//! （824 字符，全是环境信息），执行者只能靠猜。所以这里把四样东西按固定顺序拼：
//! 任务正文、验收清单、上一轮的 verdict/失败项、上一轮的 workspace.diff。
//!
//! handoff 字段有长度上限（Python 版 `HANDOFF_FIELD_CAP = 400`），超长要**截断并标注**，
//! 而不是整轮崩掉（review O6）。

use serde_json::{json, Value};

use crate::state::Run;

pub const HANDOFF_FIELD_CAP: usize = 400;

fn clip(text: &str, cap: usize) -> String {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= cap {
        return text.to_owned();
    }
    let kept: String = chars[..cap].iter().collect();
    format!("{kept}… [truncated {} chars]", chars.len() - cap)
}

/// 任务正文里第一行有内容的部分（handoff 只带标题，不带全文）。
pub fn goal_head(goal: &str) -> String {
    goal.lines()
        .map(|l| l.trim())
        .find(|l| !l.is_empty())
        .unwrap_or("")
        .to_owned()
}

/// 上一轮交给这一轮的东西。
pub fn build_handoff(
    round: u32,
    verdict: &str,
    goal: &str,
    evidence: &[Value],
    workspace_diff: &[String],
    executor_report: &str,
) -> Value {
    let acceptance: Vec<Value> = evidence
        .iter()
        .map(|e| {
            json!({
                "id": e.get("acceptance_id"),
                "ok": e.get("ok"),
                "exit": e.get("exit"),
                "bytes": e.get("bytes"),
            })
        })
        .collect();
    json!({
        "round": round,
        "verdict": verdict,
        "goal_head": clip(&goal_head(goal), HANDOFF_FIELD_CAP),
        "acceptance": acceptance,
        "evidence": evidence,
        "workspace_diff": workspace_diff.iter().take(60).cloned().collect::<Vec<_>>(),
        "executor_report": clip(executor_report, HANDOFF_FIELD_CAP),
        "truncated": goal_head(goal).chars().count() > HANDOFF_FIELD_CAP
            || executor_report.chars().count() > HANDOFF_FIELD_CAP,
    })
}

/// 历史经验段（来自过往 run 的失败模式）；没给就返回空串。
pub fn memory_section(memory: Option<&str>) -> String {
    let Some(text) = memory else {
        return String::new();
    };
    let text = text.trim();
    if text.is_empty() {
        return String::new();
    }
    let clipped = clip(text, 2000);
    format!("\n\n## 历史经验（来自过往 run，仅供参考；与任务冲突时以任务和验收为准）\n{clipped}\n")
}

/// 这一轮的提示词。
pub fn build_prompt(
    run: &Run,
    round: u32,
    previous: Option<&Value>,
    memory: Option<&str>,
    role: Option<&str>,
) -> String {
    let goal = run.state.get("goal").and_then(|g| g.as_str()).unwrap_or("");
    let mut out = String::new();
    out.push_str(&format!("Round {round}. 你是被 harness 驱动的执行者。\n\n"));
    if let Some(role) = role {
        let line = match role {
            "planner" => "## 角色：规划者\n你只做任务拆分与计划，不修改工作区文件；输出可执行的步骤与验收点。\n\n",
            "reviewer" => "## 角色：审查者\n你只读检查（工作区、证据、diff），给出 pass/fail 与理由；不修改文件。\n\n",
            "executor" => "## 角色：执行者\n按计划实现并自测；验收以 harness 的命令为准。\n\n",
            _ => "",
        };
        out.push_str(line);
    }
    out.push_str("## 任务\n");
    out.push_str(goal.trim());
    out.push_str("\n\n## 验收（harness 亲自跑这些命令，你的自述不算证据）\n");
    for item in run.acceptance() {
        let id = item.get("id").and_then(|v| v.as_str()).unwrap_or("?");
        match item.get("kind").and_then(|v| v.as_str()).unwrap_or("") {
            "command" => {
                let cmd = item.get("cmd").and_then(|v| v.as_str()).unwrap_or("");
                let expect = item
                    .get("expect_exit")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0);
                out.push_str(&format!("- {id}: 运行 `{cmd}`，期望退出码 {expect}\n"));
            }
            // 产物来源：harness 拿上游输入清单的 sha256 与磁盘上的字节比（模型改不了这个判定）
            "provenance" => {
                let require = item.get("require").and_then(|v| v.as_str()).unwrap_or("");
                let from = item
                    .get("from")
                    .and_then(|v| v.as_str())
                    .unwrap_or("（扫 pipeline/*.inputs.json）");
                out.push_str(&format!(
                    "- {id}: 输出必须由这些上游输入拼成 `{require}`（比对上游清单 {from} 的 sha256）\n"
                ));
            }
            // 可注册验收器：模板只声明要什么，怎么查在代码里
            "check" => {
                let check = item.get("check").and_then(|v| v.as_str()).unwrap_or("");
                let path = item.get("path").and_then(|v| v.as_str()).unwrap_or("");
                let mut extra = String::new();
                for key in ["expect", "tol", "suffix"] {
                    if let Some(value) = item.get(key) {
                        extra.push_str(&format!(" {key}={value}"));
                    }
                }
                out.push_str(&format!("- {id}: 验收器 `{check}` 检查 `{path}`{extra}\n"));
            }
            _ => {
                let path = item.get("path").and_then(|v| v.as_str()).unwrap_or("");
                let min = item.get("min_bytes").and_then(|v| v.as_u64()).unwrap_or(1);
                out.push_str(&format!("- {id}: 文件 `{path}` 至少 {min} 字节\n"));
            }
        }
    }

    out.push_str(&memory_section(memory));

    if let Some(prev) = previous {
        let verdict = prev.get("verdict").and_then(|v| v.as_str()).unwrap_or("?");
        out.push_str(&format!(
            "\n## 上一轮（round {}）结论：{verdict}\n",
            prev.get("round").and_then(|v| v.as_u64()).unwrap_or(0)
        ));
        let failed: Vec<String> = prev
            .get("evidence")
            .and_then(|e| e.as_array())
            .map(|items| {
                items
                    .iter()
                    .filter(|e| e.get("ok").and_then(|o| o.as_bool()) != Some(true))
                    .map(|e| {
                        format!(
                            "{}: {}",
                            e.get("acceptance_id")
                                .and_then(|v| v.as_str())
                                .unwrap_or("?"),
                            e.get("stdout_tail")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .lines()
                                .last()
                                .unwrap_or("(无输出)")
                        )
                    })
                    .collect()
            })
            .unwrap_or_default();
        if failed.is_empty() {
            out.push_str("上一轮全部通过。\n");
        } else {
            out.push_str("未通过的验收：\n");
            for line in failed {
                out.push_str(&format!("- {line}\n"));
            }
        }
        if let Some(diff) = prev.get("workspace_diff").and_then(|d| d.as_array()) {
            if !diff.is_empty() {
                out.push_str("\n上一轮改动过：\n");
                for line in diff.iter().take(20) {
                    if let Some(s) = line.as_str() {
                        out.push_str(&format!("- {s}\n"));
                    }
                }
            }
        }
    }

    out.push_str(
        "\n## 要求\n\
         - 直接改当前工作目录里的文件；不要改与任务无关的东西。\n\
         - 验收命令你可以自己先跑一遍；harness 会在你结束后再跑。\n\
         - 完成后用一两句话说明你做了什么。\n",
    );
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn memory_section_is_bounded_and_optional() {
        assert!(memory_section(None).is_empty());
        assert!(memory_section(Some("   ")).is_empty());
        let text = "a".repeat(3000);
        let section = memory_section(Some(&text));
        assert!(section.contains("历史经验"), "{section}");
        assert!(section.len() < 2200, "section too long: {}", section.len());
    }

    #[test]
    fn prompt_adds_role_sections() {
        let base = std::env::temp_dir().join(format!("harness-role-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        let task = base.join("task.md");
        std::fs::write(
            &task,
            "# t\n\n```yaml acceptance\n- id: f\n  kind: artifact\n  path: f.txt\n  min_bytes: 1\n```",
        )
        .unwrap();
        let run = Run::create(&base.join("run"), &task, &base, "continued", 3, "queued").unwrap();
        assert!(build_prompt(&run, 1, None, None, Some("planner")).contains("角色：规划者"));
        assert!(build_prompt(&run, 1, None, None, Some("reviewer")).contains("角色：审查者"));
        assert!(!build_prompt(&run, 1, None, None, None).contains("角色："));
    }

    #[test]
    fn prompt_includes_memory_when_given() {
        let base = std::env::temp_dir().join(format!("harness-prompt-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        let task = base.join("task.md");
        std::fs::write(
            &task,
            "# t\n\n```yaml acceptance\n- id: f\n  kind: artifact\n  path: f.txt\n  min_bytes: 1\n```",
        )
        .unwrap();
        let run = Run::create(&base.join("run"), &task, &base, "continued", 3, "queued").unwrap();
        let with = build_prompt(&run, 1, None, Some("上次失败：少了换行"), None);
        assert!(with.contains("历史经验"), "{with}");
        assert!(with.contains("少了换行"), "{with}");
        let without = build_prompt(&run, 1, None, None, None);
        assert!(!without.contains("历史经验"), "{without}");
    }
}
