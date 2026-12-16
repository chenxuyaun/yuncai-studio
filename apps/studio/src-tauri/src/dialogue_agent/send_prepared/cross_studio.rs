//! 发送主流程 · 跨工作室交接（角色→漫画、小说→漫画）。
//!
//! 由 `send_prepared::dialogue_agent_send_prepared` 在意图分类之后按意图分发进来。
//! 输入只读（`SendCtx`），产出写进 `TurnState`，由主流程统一落盘。
//! 每个函数 `#[inline(never)]`，防止 LLVM 把它们内联回一个巨型函数。

use super::*;

#[inline(never)]
pub(super) fn on_character_to_comic(cx: SendCtx<'_>, st: &mut TurnState) -> Result<(), String> {
    let SendCtx {
        root,
        thread_id,
        run_id,
        bound_pid,
        bound_wk,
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
    let wk = bound_wk.clone().unwrap_or_default();
    let card_id = wk.strip_prefix("character:").unwrap_or("").to_owned();
    let card = character_list(root)
        .get("items")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .filter_map(|c| serde_json::from_value::<CharacterCard>(c.clone()).ok())
                .find(|c| c.id == card_id)
        });
    if card.is_none() {
        *delivery_status = "reply_only".to_owned();
        *reply_text = "找不到当前角色卡，请重新选择角色作品。".to_owned();
        next_actions.push("选择角色作品".to_owned());
    } else {
        let card = card.unwrap();
        let comic_id = format!(
            "cmc-{}",
            &sha256_hex(&format!("{run_id}|{}", card.id))[..12]
        );
        let title = format!("《{}》漫画草稿", card.name);
        let source_version = character_version(&card);
        let args_payload = json!({
            "projectId": pid,
            "characterId": card.id,
            "comicId": comic_id,
            "title": title,
            "sourceVersion": source_version,
        });
        let now = now_secs();
        let ticket = DialogueApprovalTicket {
            ticket_id: new_id("apr"),
            run_id: run_id.clone(),
            thread_id: thread_id.to_owned(),
            tool_name: "create_comic_from_character".to_owned(),
            project_id: pid.clone(),
            work_key: wk.clone(),
            args_digest: canonical_digest(&args_payload),
            args_payload,
            target_summary: format!("从角色卡《{}》生成漫画草稿", card.name),
            diff_preview: format!(
                "+ 新建漫画工程《{title}》\n来源：角色卡 {}（版本 {}）\n用角色设定生成一格可编辑分格草稿，不改动角色卡",
                card.id,
                &source_version[..10]
            ),
            base_version: String::new(),
            estimated_cost: "免费 / 本地漫画工程写入".to_owned(),
            expires_at: now + 1800,
            created_at: now,
            status: "pending".to_owned(),
            resolved_at: None,
            consumed_at: None,
        };
        *pending_ticket = Some(ticket.clone());
        *delivery_status = "awaiting_approval".to_owned();
        *plan = Some(DialoguePlan {
            intent: "character_to_comic".to_owned(),
            summary: format!("等待确认从角色卡《{}》生成漫画草稿", card.name),
            context_refs: vec![wk.clone()],
            estimated_impact: format!("新建漫画工程，保留来源 role / {}", card.id),
            steps: vec![DialoguePlanStep {
                step_id: "step-1".to_owned(),
                title: "确认角色来源与目标项目".to_owned(),
                tool_name: "create_comic_from_character".to_owned(),
                status: "awaiting_approval".to_owned(),
                detail: format!("{} / {}", card.id, source_version),
            }],
        });
        *reply_text = format!(
            "已生成待确认的跨媒介方案（尚未写入）：\n- 来源：角色卡《{}》\n- 目标：新建漫画草稿《{}》\n- 变更：用角色设定生成一格可编辑分格，角色卡保持原样\n请在审批卡确认或拒绝。",
            card.name, title
        );
        *next_actions = vec!["确认执行".to_owned(), "拒绝".to_owned()];
        checkpoints.push("awaiting_approval".to_owned());
    }
    Ok(())
}

#[inline(never)]
pub(super) fn on_novel_to_comic(cx: SendCtx<'_>, st: &mut TurnState) -> Result<(), String> {
    let SendCtx {
        root,
        thread_id,
        user_text,
        run_id,
        bound_pid,
        bound_wk,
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
    let wk = bound_wk.clone().unwrap_or_default();
    let books = novel_list(root);
    let book = books
        .get("books")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .filter_map(|v| serde_json::from_value::<NovelBook>(v.clone()).ok())
                .find(|b| format!("novel:{}", b.id) == wk)
        });
    let chapter = book.as_ref().and_then(|b| pick_novel_chapter(b, user_text));
    if book.is_none() || chapter.is_none() {
        *delivery_status = "reply_only".to_owned();
        *reply_text = if book.is_none() {
            "目标作品不是可读取的小说，请重新选择小说作品。".to_owned()
        } else {
            let names = book
                .as_ref()
                .map(|b| {
                    b.chapters
                        .iter()
                        .map(|c| format!("「{}」", c.title))
                        .collect::<Vec<_>>()
                        .join("、")
                })
                .unwrap_or_default();
            format!(
                "这本书有多个章节，请写明要改编的章节（例如「把第 2 章改编成漫画」）。可选章节：{names}"
            )
        };
        next_actions.push("指定章节".to_owned());
        checkpoints.push("handoff_chapter_missing".to_owned());
    } else {
        let book = book.as_ref().unwrap();
        let chapter = chapter.unwrap();
        if chapter.content.trim().is_empty() {
            *delivery_status = "reply_only".to_owned();
            *reply_text = "目标章节正文为空，请先在小说工作室补写这一章。".to_owned();
            next_actions.push("打开小说工作室".to_owned());
        } else {
            let comic_id = format!(
                "cmc-{}",
                &sha256_hex(&format!("{run_id}|{}", chapter.id))[..12]
            );
            let title = format!("《{}》{} · 漫画草稿", book.title, chapter.title);
            let source_hash = short_content_hash(&[&chapter.content]);
            let args_payload = json!({
                "projectId": pid,
                "novelId": book.id,
                "chapterId": chapter.id,
                "comicId": comic_id,
                "title": title,
                "sourceHash": source_hash,
            });
            let now = now_secs();
            let ticket = DialogueApprovalTicket {
                ticket_id: new_id("apr"),
                run_id: run_id.clone(),
                thread_id: thread_id.to_owned(),
                tool_name: "create_comic_from_novel".to_owned(),
                project_id: pid.clone(),
                work_key: wk.clone(),
                args_digest: canonical_digest(&args_payload),
                args_payload,
                target_summary: format!("从《{}》{} 生成漫画草稿", book.title, chapter.title),
                diff_preview: format!(
                    "+ 新建漫画工程《{title}》\n来源：{} / {}（版本 {}）\n按章节段落生成可编辑分格草稿，不改动小说原文",
                    book.title,
                    chapter.title,
                    &source_hash[..10]
                ),
                base_version: String::new(),
                estimated_cost: "免费 / 本地漫画工程写入".to_owned(),
                expires_at: now + 1800,
                created_at: now,
                status: "pending".to_owned(),
                resolved_at: None,
                consumed_at: None,
            };
            *pending_ticket = Some(ticket.clone());
            *delivery_status = "awaiting_approval".to_owned();
            *plan = Some(DialoguePlan {
                intent: "novel_to_comic".to_owned(),
                summary: format!("等待确认从《{}》{} 生成漫画草稿", book.title, chapter.title),
                context_refs: vec![wk.clone()],
                estimated_impact: format!("新建漫画工程，保留来源 {} / {}", book.id, chapter.id),
                steps: vec![
                    DialoguePlanStep {
                        step_id: "step-1".to_owned(),
                        title: "确认来源章节与目标项目".to_owned(),
                        tool_name: "create_comic_from_novel".to_owned(),
                        status: "awaiting_approval".to_owned(),
                        detail: format!("{} / {}", book.id, chapter.id),
                    },
                    DialoguePlanStep {
                        step_id: "step-2".to_owned(),
                        title: "写入漫画草稿并核验可重开".to_owned(),
                        tool_name: "verify_work_reopenable".to_owned(),
                        status: "pending".to_owned(),
                        detail: "确认后执行".to_owned(),
                    },
                ],
            });
            *reply_text = format!(
                "已生成待确认的跨媒介方案（尚未写入）：\n- 来源：{} / {}\n- 目标：新建漫画草稿《{}》\n- 变更：按章节段落拆成可编辑分格，来源作品保持原样\n请在审批卡确认或拒绝。",
                book.title, chapter.title, title
            );
            *next_actions = vec!["确认执行".to_owned(), "拒绝".to_owned()];
            checkpoints.push("awaiting_approval".to_owned());
        }
    }
    Ok(())
}
