//! 发送主流程 · 新建角色卡。
//!
//! 由 `send_prepared::dialogue_agent_send_prepared` 在意图分类之后按意图分发进来。
//! 输入只读（`SendCtx`），产出写进 `TurnState`，由主流程统一落盘。
//! 每个函数 `#[inline(never)]`，防止 LLVM 把它们内联回一个巨型函数。

use super::*;

#[inline(never)]
pub(super) fn on_character_create(cx: SendCtx<'_>, st: &mut TurnState) -> Result<(), String> {
    let SendCtx {
        thread_id,
        user_text,
        run_id,
        bound_pid,
        llm_plan_opt,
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
    let name = llm_plan_opt
        .as_ref()
        .and_then(|p| p.tool_args.as_ref())
        .and_then(|a| a.get("name"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_owned)
        .or_else(|| extract_character_name(user_text))
        .unwrap_or_else(|| "新角色".to_owned());
    let role = llm_plan_opt
        .as_ref()
        .and_then(|p| p.tool_args.as_ref())
        .and_then(|a| a.get("role"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| "对话创建的角色草稿".to_owned());
    let personality = llm_plan_opt
        .as_ref()
        .and_then(|p| p.tool_args.as_ref())
        .and_then(|a| a.get("personality"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| user_text.chars().take(300).collect());
    let character_id = format!("chr-{}", &sha256_hex(&format!("{run_id}|{name}"))[..12]);
    let args_payload = json!({
        "projectId": pid,
        "characterId": character_id,
        "name": name,
        "role": role,
        "personality": personality,
        "tags": ["对话创建"],
    });
    let now = now_secs();
    let target_summary = format!("项目内新建角色卡《{name}》");
    let diff_preview = format!(
        "+ 新建角色卡《{name}》\n角色：{role}\n设定：{}\n（写入后可从角色页打开继续补充）",
        personality.chars().take(120).collect::<String>()
    );
    let ticket = DialogueApprovalTicket {
        ticket_id: new_id("apr"),
        run_id: run_id.clone(),
        thread_id: thread_id.to_owned(),
        tool_name: "create_character_card".to_owned(),
        project_id: pid.clone(),
        work_key: String::new(),
        args_digest: canonical_digest(&args_payload),
        args_payload,
        target_summary: target_summary.clone(),
        diff_preview: diff_preview.clone(),
        base_version: String::new(),
        estimated_cost: "免费 / 本地角色卡写入".to_owned(),
        expires_at: now + 1800,
        created_at: now,
        status: "pending".to_owned(),
        resolved_at: None,
        consumed_at: None,
    };
    *pending_ticket = Some(ticket.clone());
    *delivery_status = "awaiting_approval".to_owned();
    *plan = Some(DialoguePlan {
        intent: "character_create".to_owned(),
        summary: format!("等待确认新建 {target_summary}"),
        context_refs: vec![pid.clone()],
        estimated_impact: diff_preview.clone(),
        steps: vec![
            DialoguePlanStep {
                step_id: "step-1".to_owned(),
                title: "人工确认新角色内容".to_owned(),
                tool_name: "create_character_card".to_owned(),
                status: "awaiting_approval".to_owned(),
                detail: name.clone(),
            },
            DialoguePlanStep {
                step_id: "step-2".to_owned(),
                title: "写入并核验可从角色页打开".to_owned(),
                tool_name: "verify_work_reopenable".to_owned(),
                status: "pending".to_owned(),
                detail: "确认后执行".to_owned(),
            },
        ],
    });
    *reply_text = format!(
        "已生成待确认的新角色方案（尚未写入）：\n- 角色：{name}\n- 角色定位：{role}\n- 设定摘要：{}\n请在审批卡点击「确认执行」或「拒绝」。",
        personality.chars().take(120).collect::<String>()
    );
    *next_actions = vec!["确认执行".to_owned(), "拒绝".to_owned()];
    checkpoints.push("awaiting_approval".to_owned());
    Ok(())
}
