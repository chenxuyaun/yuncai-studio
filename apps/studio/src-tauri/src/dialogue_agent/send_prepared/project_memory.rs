//! 发送主流程 · 项目记忆。
//!
//! 由 `send_prepared::dialogue_agent_send_prepared` 在意图分类之后按意图分发进来。
//! 输入只读（`SendCtx`），产出写进 `TurnState`，由主流程统一落盘。
//! 每个函数 `#[inline(never)]`，防止 LLVM 把它们内联回一个巨型函数。

use super::*;

#[inline(never)]
pub(super) fn on_memory_manage(cx: SendCtx<'_>, st: &mut TurnState) -> Result<(), String> {
    let SendCtx {
        root,
        thread_id,
        user_text,
        run_id,
        bound_pid,
        ..
    } = cx;
    let TurnState {
        checkpoints,
        plan,
        pending_ticket,
        delivery_status,
        reply_text,
        next_actions,
        ..
    } = st;
    let pid = bound_pid.clone().unwrap_or_default();
    let action = memory_action(user_text).unwrap_or("list");
    match action {
        "list" => {
            let mems = dialogue_memory_list(root, Some(&pid))
                .unwrap_or_else(|_| json!({ "memories": [] }));
            let items = mems
                .get("memories")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let mut reply = if items.is_empty() {
                "当前项目还没有已保存的项目记忆。".to_owned()
            } else {
                format!("当前项目有 {} 条项目记忆：", items.len())
            };
            for m in items.iter().take(12) {
                reply.push_str(&format!(
                    "\n- [{}] {}（{}）",
                    m.get("id").and_then(|v| v.as_str()).unwrap_or(""),
                    m.get("content").and_then(|v| v.as_str()).unwrap_or(""),
                    if m.get("confirmed")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false)
                    {
                        "作者确认"
                    } else {
                        "模型推断/待确认"
                    },
                ));
            }
            *delivery_status = "reply_only".to_owned();
            *reply_text = reply;
            next_actions.push("记住一条设定".to_owned());
            checkpoints.push("memory_listed".to_owned());
        }
        "confirm" => {
            let content = memory_content(user_text);
            if content.is_empty() {
                *delivery_status = "reply_only".to_owned();
                *reply_text = "请在「记住」后面写出要保存的项目记忆内容。".to_owned();
                next_actions.push("补充记忆内容".to_owned());
            } else {
                let args_payload = json!({
                    "projectId": pid,
                    "scope": "project_fact",
                    "category": "general",
                    "content": content,
                });
                let now = now_secs();
                let ticket = DialogueApprovalTicket {
                    ticket_id: new_id("apr"),
                    run_id: run_id.clone(),
                    thread_id: thread_id.to_owned(),
                    tool_name: "confirm_project_memory".to_owned(),
                    project_id: pid.clone(),
                    work_key: String::new(),
                    args_digest: canonical_digest(&args_payload),
                    args_payload,
                    target_summary: format!(
                        "保存项目记忆：{}",
                        content.chars().take(60).collect::<String>()
                    ),
                    diff_preview: format!("+ 项目记忆（作者确认）\n{}", content),
                    base_version: String::new(),
                    estimated_cost: "免费 / 本地项目记忆".to_owned(),
                    expires_at: now + 1800,
                    created_at: now,
                    status: "pending".to_owned(),
                    resolved_at: None,
                    consumed_at: None,
                };
                *pending_ticket = Some(ticket.clone());
                *delivery_status = "awaiting_approval".to_owned();
                *plan = Some(DialoguePlan {
                    intent: "memory_manage".to_owned(),
                    summary: "等待确认写入项目记忆".to_owned(),
                    context_refs: vec![pid.clone()],
                    estimated_impact: format!("保存记忆：{content}"),
                    steps: vec![DialoguePlanStep {
                        step_id: "step-1".to_owned(),
                        title: "人工确认记忆内容".to_owned(),
                        tool_name: "confirm_project_memory".to_owned(),
                        status: "awaiting_approval".to_owned(),
                        detail: content.chars().take(80).collect::<String>(),
                    }],
                });
                *reply_text = format!(
                    "已生成待确认的项目记忆（尚未写入）：\n{content}\n请在审批卡确认或拒绝。"
                );
                *next_actions = vec!["确认执行".to_owned(), "拒绝".to_owned()];
                checkpoints.push("awaiting_approval".to_owned());
            }
        }
        "forget" => {
            if let Some(memory_id) = extract_memory_id(user_text) {
                let mems = dialogue_memory_list(root, Some(&pid))
                    .unwrap_or_else(|_| json!({ "memories": [] }));
                let exists = mems
                    .get("memories")
                    .and_then(|v| v.as_array())
                    .map(|a| {
                        a.iter().any(|m| {
                            m.get("id").and_then(|v| v.as_str()) == Some(memory_id.as_str())
                        })
                    })
                    .unwrap_or(false);
                if !exists {
                    *delivery_status = "reply_only".to_owned();
                    *reply_text = format!("当前项目里找不到记忆 {memory_id}，未执行删除。");
                    next_actions.push("查看项目记忆".to_owned());
                } else {
                    let args_payload = json!({ "projectId": pid, "memoryId": memory_id });
                    let now = now_secs();
                    let ticket = DialogueApprovalTicket {
                        ticket_id: new_id("apr"),
                        run_id: run_id.clone(),
                        thread_id: thread_id.to_owned(),
                        tool_name: "forget_project_memory".to_owned(),
                        project_id: pid.clone(),
                        work_key: String::new(),
                        args_digest: canonical_digest(&args_payload),
                        args_payload,
                        target_summary: format!("删除项目记忆 {memory_id}"),
                        diff_preview: format!("- 删除项目记忆 {memory_id}（只删这一条）"),
                        base_version: String::new(),
                        estimated_cost: "免费 / 本地项目记忆".to_owned(),
                        expires_at: now + 1800,
                        created_at: now,
                        status: "pending".to_owned(),
                        resolved_at: None,
                        consumed_at: None,
                    };
                    *pending_ticket = Some(ticket.clone());
                    *delivery_status = "awaiting_approval".to_owned();
                    *plan = Some(DialoguePlan {
                        intent: "memory_manage".to_owned(),
                        summary: format!("等待确认删除项目记忆 {memory_id}"),
                        context_refs: vec![pid.clone()],
                        estimated_impact: format!("删除记忆 {memory_id}"),
                        steps: vec![DialoguePlanStep {
                            step_id: "step-1".to_owned(),
                            title: "人工确认删除范围".to_owned(),
                            tool_name: "forget_project_memory".to_owned(),
                            status: "awaiting_approval".to_owned(),
                            detail: memory_id.clone(),
                        }],
                    });
                    *reply_text = format!(
                        "已生成待确认的删除方案（尚未删除）：\n- 记忆 ID：{memory_id}\n请在审批卡确认或拒绝。"
                    );
                    *next_actions = vec!["确认执行".to_owned(), "拒绝".to_owned()];
                    checkpoints.push("awaiting_approval".to_owned());
                }
            } else {
                *delivery_status = "reply_only".to_owned();
                *reply_text = "请提供要删除的项目记忆 ID（例如「忘记记忆 mem-abc123」）；可先让我「查看项目记忆」。".to_owned();
                next_actions.push("查看项目记忆".to_owned());
                checkpoints.push("memory_id_missing".to_owned());
            }
        }
        _ => {}
    }
    Ok(())
}
