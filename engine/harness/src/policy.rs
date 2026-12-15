//! 工具白名单的启动提示和轮末审计（`allowed_tools`）。
//!
//! 两种手段，缺一不可：
//!
//! 1. **能力移除**（预防）：把不允许的「动系统」工具从 DSH 组合里 `disabled` 掉，
//!    模型根本看不到它 —— 生成一份 per-run patch，追加到默认 patch 后面。
//!    目前能关的：`bash` / `pwsh`（以及 bash 的持久会话插件）。
//! 2. **使用检测**（兜底）：跑完一轮后扫这一轮的工具调用记录，
//!    出现白名单外的工具就把这一轮判负，并写 `tool/policy_violation` 事件。
//!
//! 为什么两者都要：patch 只能覆盖「已知的、可按插件关掉」的工具；
//! 其它工具（read/write/glob…）没有单独的开关，只能事后判负。
//! 白名单为空 = 不限制（保持旧行为）。

use std::path::{Path, PathBuf};

use serde_json::{json, Value};

/// 关掉一个能力时要 disabled 的插件 id。
///
/// 名字来自 DSH 的包名（`dsh-tool-bash` 等）；组合里的 id 一般与包名一致。
pub fn plugin_ids_for(capability: &str) -> &'static [&'static str] {
    match capability {
        // 组合里的 id 是短名（`- id: tool-pwsh`，name 才是包名）。
        // 关 shell 时连「作业控制」一起关：它只是 shell 的配套面板。
        "bash" => &["tool-bash", "tool-jobs"],
        "pwsh" => &["tool-pwsh", "tool-jobs"],
        _ => &[],
    }
}

/// 允许列表里没有的能力 → 要关掉的插件 id（去重、保序）。
pub fn disables_for(allowed: &[String]) -> Vec<&'static str> {
    if allowed.is_empty() {
        return Vec::new();
    }
    let has = |name: &str| allowed.iter().any(|item| item == name);
    let mut out: Vec<&'static str> = Vec::new();
    for capability in ["bash", "pwsh"] {
        if has(capability) {
            continue;
        }
        for id in plugin_ids_for(capability) {
            if !out.contains(id) {
                out.push(id);
            }
        }
    }
    out
}

/// 生成 per-run patch：默认 patch 原文 + 要 disabled 的插件。
///
/// 返回 `None` 表示不需要改（白名单为空或没有可关的东西）。
pub fn write_patch(base: Option<&str>, allowed: &[String], out: &Path) -> Result<Option<PathBuf>, String> {
    let disables = disables_for(allowed);
    if disables.is_empty() {
        return Ok(None);
    }
    let mut text = String::new();
    text.push_str("# 由 harness 生成。实际调用前限制由运行时工具策略执行。\n");
    if let Some(base) = base {
        let body = std::fs::read_to_string(base)
            .map_err(|error| format!("读默认 patch 失败（{base}）：{error}"))?;
        text.push_str(&body);
        if !body.ends_with('\n') {
            text.push('\n');
        }
    }
    for id in disables {
        text.push_str(&format!("- id: {id}\n  disabled: true\n"));
    }
    if let Some(parent) = out.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|error| format!("建 patch 目录失败：{error}"))?;
    }
    std::fs::write(out, text).map_err(|error| format!("写 per-run patch 失败：{error}"))?;
    Ok(Some(out.to_path_buf()))
}

/// 从一条 DSH 事件里取工具名（`tool/call` 才有）。
/// 从一条 DSH 通知里取工具名（`tool/call` 才有）。
///
/// 复用 [`crate::dsh`] 的两个解析函数，保证与落盘记录同源：
/// `notification_kind == "tool/call"`，名字在 `event_data.name`。
pub fn tool_name(note: &Value) -> Option<String> {
    if crate::dsh::notification_kind(note) != "tool/call" {
        return None;
    }
    crate::dsh::event_data(note)
        .get("name")
        .and_then(|v| v.as_str())
        .map(str::to_owned)
}
pub fn violations(notifications: &[Value], allowed: &[String]) -> Vec<Value> {
    if allowed.is_empty() {
        return Vec::new();
    }
    let has = |name: &str| allowed.iter().any(|item| item == name);
    let mut order: Vec<String> = Vec::new();
    let mut counts: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    for note in notifications {
        let Some(name) = tool_name(note) else { continue };
        if has(&name) {
            continue;
        }
        if !counts.contains_key(&name) {
            order.push(name.clone());
        }
        *counts.entry(name).or_insert(0) += 1;
    }
    order
        .into_iter()
        .map(|name| json!({"tool": name, "count": counts[&name]}))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_whitelist_means_no_restriction() {
        assert!(disables_for(&[]).is_empty());
        let notes = vec![json!({
            "method": "session.event",
            "params": {"event": {"type": "tool/call", "data": {"name": "pwsh"}}}
        })];
        assert!(violations(&notes, &[]).is_empty());
    }

    #[test]
    fn whitelist_without_shell_disables_both() {
        let allowed = vec!["read".to_owned(), "write".to_owned()];
        let disables = disables_for(&allowed);
        assert!(disables.contains(&"tool-bash"));
        assert!(disables.contains(&"tool-pwsh"));
    }

    #[test]
    fn whitelist_keeps_allowed_shell() {
        let allowed = vec!["pwsh".to_owned()];
        let disables = disables_for(&allowed);
        assert!(!disables.contains(&"tool-pwsh"), "pwsh 被允许，不该关");
        assert!(disables.contains(&"tool-bash"), "bash 没被允许，要关");
    }

    #[test]
    fn violations_list_out_of_whitelist_tools_once() {
        let allowed = vec!["read".to_owned()];
        // 原始 DSH 通知形状（params.event.type / params.event.data.name）
        let call = |name: &str| {
            json!({
                "method": "session.event",
                "params": {"event": {"type": "tool/call", "data": {"name": name}}}
            })
        };
        let notes = vec![
            call("read"),
            call("pwsh"),
            call("pwsh"),
            json!({"method": "session.event", "params": {"event": {"type": "message/delta"}}}),
        ];
        let found = violations(&notes, &allowed);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0]["tool"], json!("pwsh"));
        assert_eq!(found[0]["count"], json!(2));
    }

    #[test]
    fn patch_file_contains_base_and_disables() {
        let dir = std::env::temp_dir().join(format!("harness-policy-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let base = dir.join("base.yml");
        std::fs::write(&base, "- id: approval\n  config:\n    policy: never\n").unwrap();
        let out = dir.join("patch.yml");
        let path = write_patch(
            Some(base.to_str().unwrap()),
            &["read".to_owned()],
            &out,
        )
        .unwrap()
        .expect("应当生成 patch");
        let text = std::fs::read_to_string(path).unwrap();
        assert!(text.contains("policy: never"));
        assert!(text.contains("- id: tool-bash\n  disabled: true"));
        assert!(text.contains("- id: tool-pwsh\n  disabled: true"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}





