//! 写工具 · 小说：5 个工具的执行体。
//!
//! 由 `write_tools::execute_write_tool` 在通过 Bot 授权、参数 schema 与版本基线校验后分发进来；
//! 这里只做各工具自己的业务写入。每个函数 `#[inline(never)]`，防止 LLVM 把它们内联回一个巨型函数。

use super::*;

#[inline(never)]
pub(super) fn save_novel_revision(
    _app: Option<&crate::AppState>,
    root: &Path,
    ticket: &DialogueApprovalTicket,
) -> Result<WriteToolOutcome, String> {
    let get_str = |key: &str| -> Result<String, String> {
        ticket
            .args_payload
            .get(key)
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_owned)
            .ok_or_else(|| format!("保存参数缺少 {key}"))
    };
    let project_id = get_str("projectId")?;
    let work_key = get_str("workKey")?;
    let book_id = get_str("bookId")?;
    let chapter_id = get_str("chapterId")?;
    let revision_id = get_str("revisionId")?;
    let label = get_str("label")?;
    let content = ticket
        .args_payload
        .get("content")
        .and_then(|v| v.as_str())
        .filter(|v| !v.trim().is_empty())
        .map(str::to_owned)
        .ok_or_else(|| "保存参数缺少 content".to_owned())?;
    let chapter_hash = get_str("chapterHash")?;
    let canon_hash = get_str("canonHash")?;
    let _preview_hash = get_str("previewHash")?;
    if work_key != format!("novel:{book_id}") {
        return Err("保存参数里的作品与书籍不一致，已拦截写入".to_owned());
    }
    // 归属仍由服务端核验：作品必须属于该项目。
    let _ = verify_work_reopenable_impl(root, &project_id, &work_key)?;
    let books_val = novel_list(root);
    let mut book = books_val
        .get("books")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .filter_map(|b| serde_json::from_value::<NovelBook>(b.clone()).ok())
                .find(|b| b.id == book_id)
        })
        .ok_or_else(|| format!("找不到小说作品 {book_id}"))?;
    let chapter_pos = book
        .chapters
        .iter()
        .position(|c| c.id == chapter_id)
        .ok_or_else(|| "目标章节已不存在，已拦截写入".to_owned())?;
    let chapter = &book.chapters[chapter_pos];
    let chapter_title = chapter.title.clone();
    if short_content_hash(&[&chapter.content]) != chapter_hash {
        return Err(
            "版本冲突：章节正文在确认前被修改，已拦截写入。请重新审校生成预览。".to_owned(),
        );
    }
    if canon_version(&book) != canon_hash {
        return Err(
            "版本冲突：已确认正史在确认前发生变化，已拦截写入。请重新审校生成预览。"
                .to_owned(),
        );
    }
    // 幂等：同一 revision id 已存在且内容一致 → 视为已保存。
    if let Some(existing) = chapter.revisions.iter().find(|r| r.id == revision_id) {
        if existing.content == content && existing.label == label {
            let artifact = DialogueArtifactRef {
                id: existing.id.clone(),
                work_key: format!("novel:{}", book.id),
                medium: "novel".to_owned(),
                title: format!("《{}》{} · {}", book.title, chapter_title, existing.label),
                project_id: Some(project_id.clone()),
                target_page: "novel".to_owned(),
                version_token: short_content_hash(&[&existing.content]),
                file_path: None,
                saved: true,
                reopenable: true,
                adopted: false,
            };
            return Ok(WriteToolOutcome {
                artifact,
                message: format!(
                    "《{}》{} 的这份修订稿此前已保存，本次确认未重复写入。",
                    book.title, chapter_title
                ),
                external_job_id: None,
                delivery_status: "artifact_verified".to_owned(),
            });
        }
        return Err(
            "结果 ID 已被另一份修订稿占用，已拦截覆盖。请重新审校生成预览。".to_owned(),
        );
    }
    let original_chapter_content = book.chapters[chapter_pos].content.clone();
    book.chapters[chapter_pos].revisions.push(NovelRevision {
        id: revision_id.clone(),
        label: label.clone(),
        content: content.clone(),
        created_at: now_secs(),
    });
    book.updated_at = now_secs();
    novel_save(root, book)?;
    // 写入后真实重读核验
    let reread = novel_list(root)
        .get("books")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .filter_map(|b| serde_json::from_value::<NovelBook>(b.clone()).ok())
                .find(|b| b.id == book_id)
        })
        .ok_or_else(|| "保存后无法从存储重新读到小说".to_owned())?;
    let reread_chapter = reread
        .chapters
        .iter()
        .find(|c| c.id == chapter_id)
        .ok_or_else(|| "保存后无法重新读到目标章节".to_owned())?;
    let reread_rev = reread_chapter
        .revisions
        .iter()
        .find(|r| r.id == revision_id)
        .ok_or_else(|| "保存后无法从版本记录重新读到修订稿".to_owned())?;
    if reread_rev.content != content || reread_rev.label != label {
        return Err(
            "保存后重读的修订稿与已确认预览不一致，已停止并保留现场以便对账".to_owned(),
        );
    }
    if reread_chapter.content != original_chapter_content {
        return Err("保存后章节正文与确认前不一致，已停止并保留现场以便对账".to_owned());
    }
    let artifact = DialogueArtifactRef {
        id: reread_rev.id.clone(),
        work_key: format!("novel:{}", reread.id),
        medium: "novel".to_owned(),
        title: format!(
            "《{}》{} · {}",
            reread.title, reread_chapter.title, reread_rev.label
        ),
        project_id: Some(project_id.clone()),
        target_page: "novel".to_owned(),
        version_token: short_content_hash(&[&reread_rev.content]),
        file_path: None,
        saved: true,
        reopenable: true,
        adopted: false,
    };
    return Ok(WriteToolOutcome {
        artifact,
        message: format!(
            "已保存到《{}》{} 的版本记录（{}），当前正文未改动；可从小说工作室的章节版本入口打开。",
            reread.title, reread_chapter.title, reread_rev.label
        ),
        external_job_id: None,
        delivery_status: "artifact_verified".to_owned(),
    });
}

#[inline(never)]
pub(super) fn continue_novel_chapter(
    _app: Option<&crate::AppState>,
    root: &Path,
    ticket: &DialogueApprovalTicket,
) -> Result<WriteToolOutcome, String> {
    let get_str = |key: &str| -> Result<String, String> {
        ticket
            .args_payload
            .get(key)
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_owned)
            .ok_or_else(|| format!("续写参数缺少 {key}"))
    };
    let project_id = get_str("projectId")?;
    let work_key = get_str("workKey")?;
    let book_id = get_str("bookId")?;
    let chapter_id = get_str("chapterId")?;
    let base_hash = get_str("baseHash")?;
    let canon_hash = get_str("canonHash")?;
    let added_text = ticket
        .args_payload
        .get("addedText")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .map(str::to_owned)
        .ok_or_else(|| "续写参数缺少 addedText".to_owned())?;
    if work_key != format!("novel:{book_id}") {
        return Err("续写参数里的作品与书籍不一致，已拦截写入".to_owned());
    }
    let _ = verify_work_reopenable_impl(root, &project_id, &work_key)?;
    let mut book = novel_list(root)
        .get("books")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .filter_map(|b| serde_json::from_value::<NovelBook>(b.clone()).ok())
                .find(|b| b.id == book_id)
        })
        .ok_or_else(|| format!("找不到小说作品 {book_id}"))?;
    let others_before: Vec<(String, String)> = book
        .chapters
        .iter()
        .map(|c| (c.id.clone(), c.content.clone()))
        .collect();
    let pos = book
        .chapters
        .iter()
        .position(|c| c.id == chapter_id)
        .ok_or_else(|| "目标章节已不存在，已拦截写入".to_owned())?;
    let old_content = book.chapters[pos].content.clone();
    if short_content_hash(&[&old_content]) != base_hash {
        return Err(
            "版本冲突：章节正文在确认前被修改，已拦截写入。请重新生成预览。".to_owned(),
        );
    }
    if canon_version(&book) != canon_hash {
        return Err(
            "版本冲突：已确认正史在确认前发生变化，已拦截写入。请重新生成预览。".to_owned(),
        );
    }
    let new_content = if old_content.trim().is_empty() {
        added_text.trim().to_owned()
    } else {
        format!("{}\n\n{}", old_content.trim_end(), added_text.trim())
    };
    let now = now_secs();
    let chapter = &mut book.chapters[pos];
    if !old_content.trim().is_empty() {
        chapter.revisions.push(NovelRevision {
            id: new_id("rev"),
            label: format!("续写前原文 · {now}"),
            content: old_content.clone(),
            created_at: now,
        });
    }
    chapter.content = new_content.clone();
    chapter.words = new_content.chars().filter(|c| !c.is_whitespace()).count();
    chapter.updated_at = now;
    novel_save(root, book)?;
    let reread = novel_list(root)
        .get("books")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .filter_map(|b| serde_json::from_value::<NovelBook>(b.clone()).ok())
                .find(|b| b.id == book_id)
        })
        .ok_or_else(|| "写入后无法从小说存储重新读到书籍".to_owned())?;
    let chapter = reread
        .chapters
        .iter()
        .find(|c| c.id == chapter_id)
        .ok_or_else(|| "写入后找不到目标章节".to_owned())?;
    if chapter.content != new_content {
        return Err("写入后重读的章节正文与确认内容不一致，已停止并保留现场".to_owned());
    }
    if !chapter.revisions.iter().any(|r| r.content == old_content) {
        return Err("写入后没有找到续写前原文版本记录，已停止并保留现场".to_owned());
    }
    for (id, content) in &others_before {
        if id == &chapter_id {
            continue;
        }
        let now_content = reread
            .chapters
            .iter()
            .find(|c| &c.id == id)
            .map(|c| c.content.clone())
            .unwrap_or_default();
        if &now_content != content {
            return Err(format!(
                "写入后其他章节 {id} 的内容发生变化，已停止并保留现场"
            ));
        }
    }
    let (reopened, _) = verify_work_reopenable_impl(root, &project_id, &work_key)?;
    Ok(WriteToolOutcome {
        artifact: DialogueArtifactRef {
            work_key: reopened.work_key,
            project_id: Some(project_id.clone()),
            medium: "novel".to_owned(),
            id: reopened.id,
            title: format!("{} · 续写", reopened.title),
            target_page: "novel".to_owned(),
            version_token: reopened.version_token,
            file_path: None,
            saved: true,
            reopenable: true,
            adopted: false,
        },
        message: format!(
            "已把 {} 字新正文追加到《{}》的章节末尾；续写前原文已存为版本记录，其他章节未改，可从小说工作室打开继续改。",
            added_text.chars().count(),
            reread.title
        ),
        external_job_id: None,
        delivery_status: "artifact_verified".to_owned(),
    })
}

#[inline(never)]
pub(super) fn rewrite_novel_selection(
    _app: Option<&crate::AppState>,
    root: &Path,
    ticket: &DialogueApprovalTicket,
) -> Result<WriteToolOutcome, String> {
    let get_str = |key: &str| -> Result<String, String> {
        ticket
            .args_payload
            .get(key)
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_owned)
            .ok_or_else(|| format!("改写参数缺少 {key}"))
    };
    let project_id = get_str("projectId")?;
    let work_key = get_str("workKey")?;
    let book_id = get_str("bookId")?;
    let chapter_id = get_str("chapterId")?;
    let base_hash = get_str("baseHash")?;
    let canon_hash = get_str("canonHash")?;
    let paragraph_index = ticket
        .args_payload
        .get("paragraphIndex")
        .and_then(|v| v.as_u64())
        .ok_or_else(|| "改写参数缺少 paragraphIndex".to_owned())?
        as usize;
    let original_text = ticket
        .args_payload
        .get("originalText")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .map(str::to_owned)
        .ok_or_else(|| "改写参数缺少 originalText".to_owned())?;
    let rewritten_text = ticket
        .args_payload
        .get("rewrittenText")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .map(str::to_owned)
        .ok_or_else(|| "改写参数缺少 rewrittenText".to_owned())?;
    if work_key != format!("novel:{book_id}") {
        return Err("改写参数里的作品与书籍不一致，已拦截写入".to_owned());
    }
    let _ = verify_work_reopenable_impl(root, &project_id, &work_key)?;
    let mut book = novel_list(root)
        .get("books")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .filter_map(|b| serde_json::from_value::<NovelBook>(b.clone()).ok())
                .find(|b| b.id == book_id)
        })
        .ok_or_else(|| format!("找不到小说作品 {book_id}"))?;
    let pos = book
        .chapters
        .iter()
        .position(|c| c.id == chapter_id)
        .ok_or_else(|| "目标章节已不存在，已拦截写入".to_owned())?;
    let old_content = book.chapters[pos].content.clone();
    if short_content_hash(&[&old_content]) != base_hash {
        return Err("版本冲突：章节正文在确认前被修改，已拦截写入。请重新预览。".to_owned());
    }
    if canon_version(&book) != canon_hash {
        return Err(
            "版本冲突：已确认正史在确认前发生变化，已拦截写入。请重新预览。".to_owned(),
        );
    }
    let paragraphs: Vec<String> = old_content.split("\n\n").map(str::to_owned).collect();
    let target = paragraphs.get(paragraph_index).ok_or_else(|| {
        format!(
            "第 {} 段不存在；当前章节共 {} 段",
            paragraph_index + 1,
            paragraphs.len()
        )
    })?;
    if *target != original_text {
        return Err(format!(
            "段落锚点已变化：第 {} 段不是确认时选中的内容，已拦截写入。请重新选中段落。",
            paragraph_index + 1
        ));
    }
    let mut next_paragraphs = paragraphs.clone();
    next_paragraphs[paragraph_index] = rewritten_text.clone();
    let new_content = next_paragraphs.join("\n\n");
    let now = now_secs();
    let chapter = &mut book.chapters[pos];
    chapter.revisions.push(NovelRevision {
        id: new_id("rev"),
        label: format!("改写前原文 · {now}"),
        content: old_content.clone(),
        created_at: now,
    });
    chapter.content = new_content.clone();
    chapter.words = new_content.chars().filter(|c| !c.is_whitespace()).count();
    chapter.updated_at = now;
    novel_save(root, book)?;
    let reread = novel_list(root)
        .get("books")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .filter_map(|b| serde_json::from_value::<NovelBook>(b.clone()).ok())
                .find(|b| b.id == book_id)
        })
        .ok_or_else(|| "写入后无法从小说存储重新读到书籍".to_owned())?;
    let chapter = reread
        .chapters
        .iter()
        .find(|c| c.id == chapter_id)
        .ok_or_else(|| "写入后找不到目标章节".to_owned())?;
    if chapter.content != new_content {
        return Err("写入后重读的章节正文与确认内容不一致，已停止并保留现场".to_owned());
    }
    let reread_paragraphs: Vec<&str> = chapter.content.split("\n\n").collect();
    for (i, para) in paragraphs.iter().enumerate() {
        if i == paragraph_index {
            if reread_paragraphs.get(i).copied() != Some(rewritten_text.as_str()) {
                return Err("写入后目标段落与确认内容不一致，已停止并保留现场".to_owned());
            }
        } else if reread_paragraphs.get(i).copied() != Some(para.as_str()) {
            return Err(format!(
                "写入后未选中的第 {} 段发生变化，已停止并保留现场",
                i + 1
            ));
        }
    }
    if !chapter.revisions.iter().any(|r| r.content == old_content) {
        return Err("写入后没有找到改写前原文版本记录，已停止并保留现场".to_owned());
    }
    let (reopened, _) = verify_work_reopenable_impl(root, &project_id, &work_key)?;
    let _ = clear_canvas_selection(root, &ticket.thread_id);
    Ok(WriteToolOutcome {
        artifact: DialogueArtifactRef {
            work_key: reopened.work_key,
            project_id: Some(project_id.clone()),
            medium: "novel".to_owned(),
            id: reopened.id,
            title: format!("{} · 段落改写", reopened.title),
            target_page: "novel".to_owned(),
            version_token: reopened.version_token,
            file_path: None,
            saved: true,
            reopenable: true,
            adopted: false,
        },
        message: format!(
            "已改写《{}》第 {} 段：其他段落未动，改写前原文已存为版本记录；可从小说工作室打开继续改。",
            reread.title,
            paragraph_index + 1
        ),
        external_job_id: None,
        delivery_status: "artifact_verified".to_owned(),
    })
}

#[inline(never)]
pub(super) fn create_novel_outline_draft(
    _app: Option<&crate::AppState>,
    root: &Path,
    ticket: &DialogueApprovalTicket,
) -> Result<WriteToolOutcome, String> {
    let get_str = |key: &str| -> Result<String, String> {
        ticket
            .args_payload
            .get(key)
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_owned)
            .ok_or_else(|| format!("大纲参数缺少 {key}"))
    };
    let project_id = get_str("projectId")?;
    let work_key = get_str("workKey")?;
    let book_id = get_str("bookId")?;
    let title = get_str("title")?;
    let outline = get_str("outline")?;
    let beats: Vec<String> = ticket
        .args_payload
        .get("beats")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|b| b.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    if work_key != format!("novel:{book_id}") {
        return Err("大纲参数里的作品与书籍不一致，已拦截写入".to_owned());
    }
    let _ = verify_work_reopenable_impl(root, &project_id, &work_key)?;
    let mut book = novel_list(root)
        .get("books")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .filter_map(|b| serde_json::from_value::<NovelBook>(b.clone()).ok())
                .find(|b| b.id == book_id)
        })
        .ok_or_else(|| format!("找不到小说作品 {book_id}"))?;
    let before: Vec<(String, String, String)> = book
        .chapters
        .iter()
        .map(|c| (c.id.clone(), c.title.clone(), c.content.clone()))
        .collect();
    let chapter_id = new_id("chap");
    let now = now_secs();
    book.chapters.push(NovelChapter {
        id: chapter_id.clone(),
        title: title.clone(),
        outline: outline.clone(),
        content: String::new(),
        words: 0,
        updated_at: now,
        status: "outline".to_owned(),
        scene_beats: beats.clone(),
        ..Default::default()
    });
    novel_save(root, book)?;
    let reread = novel_list(root)
        .get("books")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .filter_map(|b| serde_json::from_value::<NovelBook>(b.clone()).ok())
                .find(|b| b.id == book_id)
        })
        .ok_or_else(|| "写入后无法从小说存储重新读到书籍".to_owned())?;
    let created = reread
        .chapters
        .iter()
        .find(|c| c.id == chapter_id)
        .ok_or_else(|| "写入后找不到新增大纲章节".to_owned())?;
    if created.title != title || created.outline != outline || !created.content.is_empty() {
        return Err("写入后重读的大纲与确认内容不一致，已停止并保留现场".to_owned());
    }
    for (id, old_title, old_content) in &before {
        let same = reread
            .chapters
            .iter()
            .find(|c| &c.id == id)
            .map(|c| &c.title == old_title && &c.content == old_content)
            .unwrap_or(false);
        if !same {
            return Err(format!("写入后已有章节 {id} 发生变化，已停止并保留现场"));
        }
    }
    let (reopened, _) = verify_work_reopenable_impl(root, &project_id, &work_key)?;
    Ok(WriteToolOutcome {
        artifact: DialogueArtifactRef {
            work_key: reopened.work_key,
            project_id: Some(project_id.clone()),
            medium: "novel".to_owned(),
            id: reopened.id,
            title: format!("{} · 大纲", reopened.title),
            target_page: "novel".to_owned(),
            version_token: reopened.version_token,
            file_path: None,
            saved: true,
            reopenable: true,
            adopted: false,
        },
        message: format!(
            "已在《{}》新增一章大纲草稿「{}」（{} 条节拍），已有章节正文未改，可从小说工作室打开补充正文。",
            reread.title,
            created.title,
            created.scene_beats.len()
        ),
        external_job_id: None,
        delivery_status: "artifact_verified".to_owned(),
    })
}

#[inline(never)]
pub(super) fn create_novel_chapter_draft(
    _app: Option<&crate::AppState>,
    root: &Path,
    ticket: &DialogueApprovalTicket,
) -> Result<WriteToolOutcome, String> {
    let book_id = ticket
        .work_key
        .strip_prefix("novel:")
        .unwrap_or(&ticket.work_key);
    let books_val = novel_list(root);
    let mut book = books_val
        .get("books")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .filter_map(|b| serde_json::from_value::<NovelBook>(b.clone()).ok())
                .find(|b| b.id == book_id)
        })
        .ok_or_else(|| format!("找不到小说作品 {book_id}"))?;
    let ch_title = ticket
        .args_payload
        .get("chapterTitle")
        .and_then(|v| v.as_str())
        .unwrap_or("新章节草稿")
        .trim()
        .to_owned();
    let content = ticket
        .args_payload
        .get("content")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_owned();
    let ch_id = new_id("chap");
    let words = content.chars().filter(|c| !c.is_whitespace()).count();
    book.chapters.push(NovelChapter {
        id: ch_id.clone(),
        title: ch_title.clone(),
        outline: "由对话助手经用户确认后创建的草稿".to_owned(),
        content,
        words,
        updated_at: now_secs(),
        status: "draft".to_owned(),
        ..Default::default()
    });
    novel_save(root, book)?;
    let (reopened, _) =
        verify_work_reopenable_impl(root, &ticket.project_id, &ticket.work_key)?;
    Ok(WriteToolOutcome {
        artifact: DialogueArtifactRef {
            work_key: reopened.work_key,
            project_id: Some(ticket.project_id.clone()),
            medium: "novel".to_owned(),
            id: reopened.id,
            title: format!("{} · {}", reopened.title, ch_title),
            target_page: "novel".to_owned(),
            version_token: reopened.version_token,
            saved: true,
            reopenable: true,
            file_path: None,
            adopted: false,
        },
        message: format!(
            "已为小说《{}》新增章节草稿「{}」（{words} 字），并已核验可重新打开。",
            ch_title, ch_title
        ),
        external_job_id: None,
        delivery_status: "artifact_verified".to_owned(),
    })
}
