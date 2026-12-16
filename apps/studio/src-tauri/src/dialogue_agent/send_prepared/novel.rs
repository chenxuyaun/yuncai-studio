//! 发送主流程 · 小说：续写 / 改写 / 大纲，以及审稿。
//!
//! 由 `send_prepared::dialogue_agent_send_prepared` 在意图分类之后按意图分发进来。
//! 输入只读（`SendCtx`），产出写进 `TurnState`，由主流程统一落盘。
//! 每个函数 `#[inline(never)]`，防止 LLVM 把它们内联回一个巨型函数。

use super::*;

#[inline(never)]
pub(super) fn on_novel_write(
    cx: SendCtx<'_>,
    st: &mut TurnState,
) -> Result<(), String> {
    let SendCtx { root, thread_id, user_text, provider_id, run_id, selected_model, bound_pid, bound_wk, intent, .. } = cx;
    let TurnState { checkpoints, plan, pending_ticket, delivery_status, reply_text, next_actions, .. } = st;
    'novel_arm: {
        let pid = bound_pid.clone().unwrap_or_default();
        let works = scoped_works_for_project(root, &pid);
        let novels: Vec<ScopedWorkSummary> = works
            .iter()
            .filter(|w| w.medium == "novel")
            .cloned()
            .collect();
        let target_work = bound_wk
            .as_deref()
            .and_then(|wk| novels.iter().find(|w| w.work_key == wk).cloned())
            .or_else(|| {
                if novels.len() == 1 {
                    novels.first().cloned()
                } else {
                    None
                }
            });
        if target_work.is_none() {
            *delivery_status = "reply_only".to_owned();
            *reply_text = if novels.is_empty() {
                "当前项目还没有小说作品；先把小说归入这个项目，或在「目标作品」里选择小说。"
                    .to_owned()
            } else {
                format!(
                    "当前项目有 {} 本小说（{}），请先在「目标作品」里选择要写的那一本。",
                    novels.len(),
                    novels
                        .iter()
                        .take(6)
                        .map(|w| format!("《{}》", w.title))
                        .collect::<Vec<_>>()
                        .join("、")
                )
            };
            next_actions.push("选择目标作品".to_owned());
        } else {
            let w = target_work.unwrap();
            let book_id = w.work_key.strip_prefix("novel:").unwrap_or("").to_owned();
            let book_opt = novel_list(root)
                .get("books")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|b| serde_json::from_value::<NovelBook>(b.clone()).ok())
                        .find(|b| b.id == book_id)
                });
            let Some(book) = book_opt else {
                *delivery_status = "reply_only".to_owned();
                *reply_text = format!("找不到小说《{}》（可能已被删除）。", w.title);
                break 'novel_arm;
            };
            if intent != "novel_outline" {
                // 编辑器「交给对话」会绑定书/章/段落；用户只说「选中的这一段」时，
                // 章节要从选区里取，不能只靠正文里的「第 N 章」。
                let bound_chapter = bound_novel_chapter(root, thread_id, &book).cloned();
                let Some(chapter) = novel_chapter_target(&book, user_text)
                    .cloned()
                    .or(bound_chapter)
                else {
                    *delivery_status = "reply_only".to_owned();
                    *reply_text = format!(
                        "请说明要写哪一章。这本书共 {} 章：{}",
                        book.chapters.len(),
                        book.chapters
                            .iter()
                            .take(10)
                            .map(|c| c.title.clone())
                            .collect::<Vec<_>>()
                            .join("、")
                    );
                    next_actions.push("说明目标章节".to_owned());
                    break 'novel_arm;
                };
                let (canon_text, canon_refs) = build_novel_canon(&book);
                let canon_hash = canon_version(&book);
                let base_hash = short_content_hash(&[&chapter.content]);
                let canon_ctx = canon_text.chars().take(3000).collect::<String>();
                let canon_note = if canon_refs.is_empty() {
                    "本书暂无已确认正史，本次只依据目标章节上下文。"
                } else {
                    "已带上本书已确认正史。"
                };
                if intent == "novel_continue" {
                    let system = "你是中文小说续写助手。只输出 JSON 对象 {\"addedText\":\"...\"}。要求：延续既有叙事视角、语气与人物状态；不要复述原文；不要写章节标题；不要输出解释。";
                    let user = format!(
                        "【已确认正史】\n{canon_ctx}\n\n【目标章节】{}\n【章节末尾正文】\n{}\n\n【作者要求】{}",
                        chapter.title,
                        tail_chars(&chapter.content, 1800),
                        user_text
                    );
                    match call_novel_json(root, provider_id, &selected_model, system, &user) {
                        Ok(v) => {
                            let added = v
                                .get("addedText")
                                .and_then(|x| x.as_str())
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .map(str::to_owned);
                            match added {
                                Some(added) if added.chars().count() <= 8000 => {
                                    let args = json!({
                                        "projectId": pid,
                                        "workKey": w.work_key,
                                        "bookId": book_id,
                                        "chapterId": chapter.id,
                                        "baseHash": base_hash,
                                        "canonHash": canon_hash,
                                        "addedText": added,
                                        "objectKind": "chapter",
                                        "objectId": chapter.id,
                                        "objectParentId": book_id,
                                        "objectLabel": chapter.title,
                                    });
                                    let ticket = new_dialogue_ticket(
                                        &run_id,
                                        thread_id,
                                        &pid,
                                        &w.work_key,
                                        "continue_novel_chapter",
                                        args,
                                        format!("《{}》{} · 续写", book.title, chapter.title),
                                        format!(
                                            "{canon_note}\n追加位置：章节末尾\n新增正文（{} 字）：\n{}",
                                            added.chars().count(),
                                            novel_chapter_preview(&added, 600)
                                        ),
                                        &w.version_token,
                                        "免费 / 本地正史与章节写入",
                                    );
                                    *pending_ticket = Some(ticket.clone());
                                    *delivery_status = "awaiting_approval".to_owned();
                                    *plan = Some(DialoguePlan {
                                        intent: intent.clone(),
                                        summary: format!(
                                            "等待确认续写《{}》{}",
                                            book.title, chapter.title
                                        ),
                                        context_refs: vec![
                                            w.work_key.clone(),
                                            chapter.id.clone(),
                                        ],
                                        estimated_impact: format!(
                                            "在章节末尾追加 {} 字",
                                            added.chars().count()
                                        ),
                                        steps: vec![DialoguePlanStep {
                                            step_id: "step-1".to_owned(),
                                            title: "人工确认续写位置与新增正文".to_owned(),
                                            tool_name: "continue_novel_chapter".to_owned(),
                                            status: "awaiting_approval".to_owned(),
                                            detail: canon_note.to_owned(),
                                        }],
                                    });
                                    *reply_text = format!(
                                        "已生成续写预览（尚未写入）：\n- 目标：{} / {}\n- {}\n- 追加位置：章节末尾\n\n新增正文（{} 字）：\n{}\n\n请确认后保存；原文章节会保留为版本记录。",
                                        book.title,
                                        chapter.title,
                                        canon_note,
                                        added.chars().count(),
                                        novel_chapter_preview(&added, 600)
                                    );
                                    *next_actions =
                                        vec!["确认执行".to_owned(), "拒绝".to_owned()];
                                    checkpoints.push("awaiting_approval".to_owned());
                                }
                                _ => {
                                    *delivery_status = "reply_only".to_owned();
                                    *reply_text = "续写预览未通过校验：模型没有返回有效的新增正文，未创建审批。".to_owned();
                                    next_actions.push("重试续写".to_owned());
                                }
                            }
                        }
                        Err(err) => {
                            *delivery_status = "reply_only".to_owned();
                            *reply_text = format!("续写预览未能生成：{err}\n未写入任何内容。");
                            next_actions.push("重试续写".to_owned());
                        }
                    }
                } else if intent == "novel_rewrite" {
                    let paragraphs: Vec<String> =
                        chapter.content.split("\n\n").map(str::to_owned).collect();
                    let bound_selection = canvas_selection_for(root, thread_id).filter(|s| {
                        s.get("kind").and_then(|v| v.as_str()) == Some("novel")
                            && s.get("bookId").and_then(|v| v.as_str())
                                == Some(book.id.as_str())
                            && s.get("chapterId").and_then(|v| v.as_str())
                                == Some(chapter.id.as_str())
                    });
                    let bound_idx = bound_selection.as_ref().and_then(|s| {
                        let i = s.get("paragraphIndex").and_then(|v| v.as_u64())? as usize;
                        let excerpt = s.get("excerpt").and_then(|v| v.as_str())?;
                        if i < paragraphs.len() && paragraphs[i] == excerpt {
                            Some(i)
                        } else {
                            None
                        }
                    });
                    let explicit = ordinal_after_di(user_text, &['段']);
                    let idx = bound_idx.or_else(|| match explicit {
                        Some(n) => {
                            let i = n.saturating_sub(1) as usize;
                            if i < paragraphs.len() { Some(i) } else { None }
                        }
                        None if paragraphs.len() == 1 => Some(0),
                        None => None,
                    });
                    let Some(idx) = idx else {
                        *delivery_status = "reply_only".to_owned();
                        *reply_text = if explicit.is_some() {
                            format!(
                                "这一章共 {} 段，没有第 {} 段。",
                                paragraphs.len(),
                                explicit.unwrap_or(0)
                            )
                        } else {
                            format!(
                                "这一章共 {} 段，请说明要改第几段（例如「把第 2 段改得更紧凑」）。",
                                paragraphs.len()
                            )
                        };
                        next_actions.push("说明目标段落".to_owned());
                        break 'novel_arm;
                    };
                    let original = paragraphs[idx].clone();
                    if original.trim().is_empty() {
                        *delivery_status = "reply_only".to_owned();
                        *reply_text = format!("第 {} 段是空段落，请选择有内容的段落。", idx + 1);
                        break 'novel_arm;
                    }
                    // 同一段文字在章节里出现多次且用户没指明第几段时，必须让用户选具体位置。
                    if bound_idx.is_none()
                        && explicit.is_none()
                        && chapter.content.matches(original.as_str()).count() > 1
                    {
                        *delivery_status = "reply_only".to_owned();
                        *reply_text = format!(
                            "这段文字在章节里出现了 {} 次，请具体说明要改第几段，我再生成预览。",
                            chapter.content.matches(original.as_str()).count()
                        );
                        next_actions.push("说明目标段落".to_owned());
                        break 'novel_arm;
                    }
                    let prev = if idx > 0 {
                        paragraphs[idx - 1].clone()
                    } else {
                        String::new()
                    };
                    let next = paragraphs.get(idx + 1).cloned().unwrap_or_default();
                    let system = "你是中文小说编辑。只改写用户选中的这一段，保持人物、事实、叙事视角与上下文衔接；不要改其他段落，不要解释。只输出 JSON 对象 {\"rewrittenText\":\"...\"}。";
                    let user = format!(
                        "【已确认正史】\n{canon_ctx}\n\n【章节】{}\n【上一段】{}\n【选中段落·只改这一段】\n{}\n【下一段】{}\n\n【作者要求】{}",
                        chapter.title, prev, original, next, user_text
                    );
                    match call_novel_json(root, provider_id, &selected_model, system, &user) {
                        Ok(v) => {
                            let rewritten = v
                                .get("rewrittenText")
                                .and_then(|x| x.as_str())
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .map(str::to_owned);
                            match rewritten {
                                Some(rewritten) if rewritten.chars().count() <= 8000 => {
                                    let args = json!({
                                        "projectId": pid,
                                        "workKey": w.work_key,
                                        "bookId": book_id,
                                        "chapterId": chapter.id,
                                        "baseHash": base_hash,
                                        "canonHash": canon_hash,
                                        "paragraphIndex": idx,
                                        "originalText": original,
                                        "rewrittenText": rewritten,
                                        "objectKind": "chapter",
                                        "objectId": chapter.id,
                                        "objectParentId": book_id,
                                        "objectLabel": format!("{} · 第 {} 段", chapter.title, idx + 1),
                                    });
                                    let ticket = new_dialogue_ticket(
                                        &run_id,
                                        thread_id,
                                        &pid,
                                        &w.work_key,
                                        "rewrite_novel_selection",
                                        args,
                                        format!(
                                            "《{}》{} 第 {} 段",
                                            book.title,
                                            chapter.title,
                                            idx + 1
                                        ),
                                        format!(
                                            "{canon_note}\n原文：\n{}\n\n改后：\n{}",
                                            novel_chapter_preview(&original, 500),
                                            novel_chapter_preview(&rewritten, 500)
                                        ),
                                        &w.version_token,
                                        "免费 / 本地正史与章节写入",
                                    );
                                    *pending_ticket = Some(ticket.clone());
                                    *delivery_status = "awaiting_approval".to_owned();
                                    *plan = Some(DialoguePlan {
                                        intent: intent.clone(),
                                        summary: format!("等待确认改写第 {} 段", idx + 1),
                                        context_refs: vec![
                                            w.work_key.clone(),
                                            chapter.id.clone(),
                                        ],
                                        estimated_impact: format!(
                                            "只替换第 {} 段，其他段落保持原样",
                                            idx + 1
                                        ),
                                        steps: vec![DialoguePlanStep {
                                            step_id: "step-1".to_owned(),
                                            title: "人工确认原文与改后片段".to_owned(),
                                            tool_name: "rewrite_novel_selection".to_owned(),
                                            status: "awaiting_approval".to_owned(),
                                            detail: format!(
                                                "章节 {} 第 {} 段",
                                                chapter.title,
                                                idx + 1
                                            ),
                                        }],
                                    });
                                    *reply_text = format!(
                                        "已生成段落改写预览（尚未写入）：\n- 目标：{} / {} / 第 {} 段\n- {}\n\n原文：\n{}\n\n改后：\n{}\n\n同章其他段落与未选中的内容会保留；请确认后保存。",
                                        book.title,
                                        chapter.title,
                                        idx + 1,
                                        canon_note,
                                        novel_chapter_preview(&original, 500),
                                        novel_chapter_preview(&rewritten, 500)
                                    );
                                    *next_actions =
                                        vec!["确认执行".to_owned(), "拒绝".to_owned()];
                                    checkpoints.push("awaiting_approval".to_owned());
                                }
                                _ => {
                                    *delivery_status = "reply_only".to_owned();
                                    *reply_text = "改写预览未通过校验：模型没有返回有效的改写段，未创建审批。".to_owned();
                                    next_actions.push("重试改写".to_owned());
                                }
                            }
                        }
                        Err(err) => {
                            *delivery_status = "reply_only".to_owned();
                            *reply_text = format!("改写预览未能生成：{err}\n未写入任何内容。");
                            next_actions.push("重试改写".to_owned());
                        }
                    }
                }
            } else {
                // novel_outline：新增一章大纲草稿，不动已有章节正文。
                let titles = book
                    .chapters
                    .iter()
                    .map(|c| c.title.clone())
                    .collect::<Vec<_>>()
                    .join("、");
                let system = "你是小说大纲策划。只输出 JSON 对象 {\"title\":\"第 N 章 …\",\"outline\":\"...\",\"beats\":[\"...\"]}。outline 写本章冲突与转折，beats 写 2–6 条场景节拍；不要写正文，不要解释。";
                let user = format!(
                    "【书籍】{}（{}）\n【已有章节】{}\n【作者要求】{}",
                    book.title, book.summary, titles, user_text
                );
                match call_novel_json(root, provider_id, &selected_model, system, &user) {
                    Ok(v) => {
                        let title = v
                            .get("title")
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .trim()
                            .to_owned();
                        let outline = v
                            .get("outline")
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .trim()
                            .to_owned();
                        let beats: Vec<String> = v
                            .get("beats")
                            .and_then(|x| x.as_array())
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(|b| b.as_str())
                                    .map(str::trim)
                                    .filter(|s| !s.is_empty())
                                    .map(str::to_owned)
                                    .collect()
                            })
                            .unwrap_or_default();
                        if title.is_empty() || outline.is_empty() {
                            *delivery_status = "reply_only".to_owned();
                            *reply_text =
                                "大纲预览未通过校验：模型没有返回标题或大纲，未创建审批。"
                                    .to_owned();
                            next_actions.push("重试大纲".to_owned());
                        } else {
                            let args = json!({
                                "projectId": pid,
                                "workKey": w.work_key,
                                "bookId": book_id,
                                "title": title,
                                "outline": outline,
                                "beats": beats,
                            });
                            let ticket = new_dialogue_ticket(
                                &run_id,
                                thread_id,
                                &pid,
                                &w.work_key,
                                "create_novel_outline_draft",
                                args,
                                format!("《{}》新增大纲「{}」", book.title, title),
                                format!(
                                    "新增章节大纲（不改已有正文）\n标题：{title}\n大纲：{}\n节拍：{}",
                                    novel_chapter_preview(&outline, 500),
                                    if beats.is_empty() {
                                        "（无）".to_owned()
                                    } else {
                                        beats.join("；")
                                    }
                                ),
                                &w.version_token,
                                "免费 / 本地章节写入",
                            );
                            *pending_ticket = Some(ticket.clone());
                            *delivery_status = "awaiting_approval".to_owned();
                            *plan = Some(DialoguePlan {
                                intent: intent.clone(),
                                summary: format!("等待确认新增章节大纲「{title}」"),
                                context_refs: vec![w.work_key.clone()],
                                estimated_impact: "只新增一章大纲草稿，已有章节正文不改"
                                    .to_owned(),
                                steps: vec![DialoguePlanStep {
                                    step_id: "step-1".to_owned(),
                                    title: "人工确认新增大纲结构".to_owned(),
                                    tool_name: "create_novel_outline_draft".to_owned(),
                                    status: "awaiting_approval".to_owned(),
                                    detail: title.clone(),
                                }],
                            });
                            *reply_text = format!(
                                "已生成大纲预览（尚未写入）：\n- 书籍：{}\n- 新增章节：{}\n- 大纲：{}\n- 节拍：{}\n\n确认后保存为大纲草稿，已有章节正文不动。",
                                book.title,
                                title,
                                novel_chapter_preview(&outline, 500),
                                if beats.is_empty() {
                                    "（无）".to_owned()
                                } else {
                                    beats.join("；")
                                }
                            );
                            *next_actions = vec!["确认执行".to_owned(), "拒绝".to_owned()];
                            checkpoints.push("awaiting_approval".to_owned());
                        }
                    }
                    Err(err) => {
                        *delivery_status = "reply_only".to_owned();
                        *reply_text = format!("大纲预览未能生成：{err}\n未写入任何内容。");
                        next_actions.push("重试大纲".to_owned());
                    }
                }
            }
        }
    }
    Ok(())
}

#[inline(never)]
pub(super) fn on_novel_review(
    cx: SendCtx<'_>,
    st: &mut TurnState,
) -> Result<(), String> {
    let SendCtx { root, thread_id, user_text, provider_id, run_id, msg_id, stream_ctx, started, selected_model, selected_bot, handoff_parent_run_id, handoff_depth, bound_pid, bound_wk, .. } = cx;
    let TurnState { checkpoints, task_opt, pending_ticket, used_streaming, delivery_status, reply_text, run_error, next_actions, .. } = st;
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
    let project_ok = !pid.is_empty()
        && load_projects_from_disk(root)
            .iter()
            .any(|p| p.project_id == pid);
    let chapter_pick = book.as_ref().map(|b| {
        // 显式「第 N 章」优先；其次标题包含；只有一章时直接用；否则列出章节让用户确认。
        let mut found: Option<&NovelChapter> = None;
        if let Some(n) = parse_chapter_number(user_text) {
            found = b
                .chapters
                .iter()
                .find(|c| parse_chapter_number(&c.title) == Some(n));
        }
        if found.is_none() {
            found = b
                .chapters
                .iter()
                .filter(|c| {
                    !c.title.trim().is_empty() && user_text.contains(c.title.trim())
                })
                .max_by_key(|c| c.title.chars().count());
        }
        if found.is_none() && b.chapters.len() == 1 {
            found = b.chapters.first();
        }
        found
    });
    let task_build: Result<DialogueTask, String> = if !project_ok {
        Err("请先选择一个项目，再发起单章审校任务。".to_owned())
    } else if book.is_none() {
        Err("目标作品不是可读取的小说，请重新选择小说作品。".to_owned())
    } else if chapter_pick.is_none()
        || chapter_pick.as_ref().map(|c| c.is_none()).unwrap_or(true)
    {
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
        Err(format!(
            "这本书有多个章节，请在这句话里写明要审校的章节（例如「第 3 章」）。可选章节：{names}"
        ))
    } else {
        let book = book.as_ref().unwrap();
        let chapter = chapter_pick.as_ref().unwrap().as_ref().unwrap();
        if chapter.content.trim().is_empty() {
            Err("目标章节正文为空，请先在小说工作室补写这一章。".to_owned())
        } else {
            let (_, canon) = build_novel_canon(book);
            if canon.is_empty() {
                Err("这本书还没有已确认的人物/时间线/世界规则，无法作为确凿冲突的依据。请先在小说工作室「正史」里确认相关设定。".to_owned())
            } else {
                let canon_hash = canon_version(book);
                Ok(new_novel_task(
                    &run_id,
                    &pid,
                    &wk,
                    book,
                    chapter,
                    &canon_hash,
                    novel_check_only(user_text),
                ))
            }
        }
    };
    match task_build {
        Ok(task) => {
            let guard = TaskExecutorGuard::begin(&run_id);
            if guard.is_none() {
                *delivery_status = "failed".to_owned();
                *reply_text = "同一任务正在执行，已拒绝重复启动。".to_owned();
                next_actions.push("继续任务".to_owned());
                *task_opt = Some(task);
                checkpoints.push("task_executor_busy".to_owned());
            } else {
                let _task_executor = guard.unwrap();
                let ctx = TaskCtx {
                    root,
                    thread_id,
                    run_id: &run_id,
                    msg_id: &msg_id,
                    project_id: &pid,
                    work_key: &wk,
                    model: &selected_model,
                    bot_id: selected_bot.as_ref().map(|bot| bot.id.as_str()),
                    handoff_parent_run_id: handoff_parent_run_id.clone(),
                    handoff_depth,
                    provider_id,
                    stream: stream_ctx,
                    started,
                };
                let outcome = execute_novel_pipeline(&ctx, task);
                *task_opt = Some(outcome.task);
                *delivery_status = outcome.status;
                *reply_text = outcome.reply;
                *next_actions = outcome.next;
                *pending_ticket = outcome.ticket;
                *run_error = outcome.error;
                checkpoints.extend(outcome.checkpoints);
                *used_streaming = false;
            }
        }
        Err(err) => {
            *delivery_status = "reply_only".to_owned();
            *reply_text = err;
            next_actions.push("选择项目上下文".to_owned());
            next_actions.push("打开小说工作室".to_owned());
        }
    }
    Ok(())
}
