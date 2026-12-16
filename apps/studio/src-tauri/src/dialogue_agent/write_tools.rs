use super::*;

// ── 写工具（需单次作用域审批 + 版本冲突校验 + 可重开核验） ─────────────────

pub(super) fn current_work_version(root: &Path, project_id: &str, work_key: &str) -> Result<String, String> {
    let (work, _) = verify_work_reopenable_impl(root, project_id, work_key)?;
    Ok(work.version_token)
}

pub(super) struct WriteToolOutcome {
    pub(super) artifact: DialogueArtifactRef,
    pub(super) message: String,
    pub(super) external_job_id: Option<String>,
    pub(super) delivery_status: String,
}

pub(super) fn append_pending_image_binding_warning(
    mut message: String,
    job_id: &str,
    binding_error: Option<String>,
) -> String {
    if let Some(error) = binding_error {
        message.push_str(&format!(
            "\n\n⚠️ 任务已提交，主任务 ID：{job_id}。但保存对话待回填关联失败：{error}。请勿重复提交；该任务暂时不会出现在本对话的待回填列表中。"
        ));
    }
    message
}

pub(super) struct ParsedImageGenParams {
    pub(super) ratio: String,
    pub(super) count: u8,
    pub(super) long_edge: u32,
}

pub(super) fn parse_image_gen_params(user_text: &str) -> Result<ParsedImageGenParams, String> {
    let lower = user_text.to_lowercase();
    for unsupported in [
        "透明背景",
        "alpha通道",
        "seed=",
        "随机种子",
        "4k",
        "8k",
        "lora",
    ] {
        if lower.contains(unsupported) {
            return Err(format!(
                "当前对话生图暂不支持「{unsupported}」参数（支持比例 1:1/16:9/3:2/3:4/2:3、1~4 张、长边 512~2048px）。请移除该要求或前往视觉工作区调整。"
            ));
        }
    }

    let ratio = if lower.contains("16:9")
        || user_text.contains("横屏")
        || user_text.contains("宽屏")
    {
        Some("16:9".to_owned())
    } else if lower.contains("3:4") || user_text.contains("竖屏") {
        Some("3:4".to_owned())
    } else if lower.contains("2:3") {
        Some("2:3".to_owned())
    } else if lower.contains("3:2") || user_text.contains("默认比例") {
        Some("3:2".to_owned())
    } else if lower.contains("1:1") || user_text.contains("方图") || user_text.contains("正方形")
    {
        Some("1:1".to_owned())
    } else {
        None
    };

    let mut parsed_count: Option<u8> = None;
    for (pat, val) in [
        ("1张", 1),
        ("一张", 1),
        ("单张", 1),
        ("2张", 2),
        ("两张", 2),
        ("二张", 2),
        ("3张", 3),
        ("三张", 3),
        ("4张", 4),
        ("四张", 4),
    ] {
        if lower.contains(pat) {
            parsed_count = Some(val);
            break;
        }
    }
    if parsed_count.is_none() {
        for num in 5..=20u32 {
            if lower.contains(&format!("{num}张")) {
                return Err(format!(
                    "单次生图最多支持 4 张（你请求了 {num} 张）。请将张数调整为 1~4 张后重新发起。"
                ));
            }
        }
    }

    let Some(ratio_val) = ratio else {
        return Err("生图前请明确画面比例（支持 1:1、16:9、3:2、3:4、2:3）和张数（1~4 张），例如：「执行生图 16:9 2张 赛博雨夜古城门」。".to_owned());
    };
    let count_val = match parsed_count {
        Some(c) => c,
        None => {
            return Err(format!(
                "已识别画面比例 {ratio_val}，请同时说明需要生成的张数（1~4 张），避免默认按单张提交。"
            ));
        }
    };

    let long_edge = if lower.contains("2048") || user_text.contains("高清") {
        2048
    } else if lower.contains("512") {
        512
    } else {
        1024
    };

    Ok(ParsedImageGenParams {
        ratio: ratio_val,
        count: count_val,
        long_edge,
    })
}

pub(super) fn execute_write_tool(
    app: Option<&crate::AppState>,
    root: &Path,
    ticket: &DialogueApprovalTicket,
) -> Result<WriteToolOutcome, String> {
    if let Some(bot_id) = dialogue_run_bot_id(root, &ticket.run_id) {
        let bot = saios_store::agent_bot_profile(root, &bot_id)
            .filter(|profile| profile.enabled)
            .ok_or_else(|| format!("BOT_TOOL_DENIED::审批执行时 Bot「{bot_id}」不存在或已停用"))?;
        ensure_bot_dialogue_tool_allowed(Some(&bot), &ticket.tool_name)?;
    }

    let spec = find_tool_spec(&ticket.tool_name)
        .ok_or_else(|| format!("未注册的写工具: {}", ticket.tool_name))?;
    validate_tool_args(&spec, &ticket.args_payload)?;

    // 再次核验版本基线，防并发覆盖。
    // 章节修订稿用章节内容哈希 + 正史哈希做更精确的校验（见 save_novel_revision 分支），
    // 不用整本书的 updatedAt 版本，避免其他章节并发编辑造成误拦截。
    if !matches!(
        ticket.tool_name.as_str(),
        "save_novel_revision"
            | "create_character_card"
            | "confirm_project_memory"
            | "forget_project_memory"
            | "create_comic_from_novel"
            | "create_comic_from_character"
            | "create_video_from_image"
            | "create_design_from_image"
            | "create_video_from_character"
            | "create_drawing_from_image"
            | "apply_completed_image_results"
    ) {
        let latest_version = current_work_version(root, &ticket.project_id, &ticket.work_key)?;
        if latest_version != ticket.base_version {
            return Err(format!(
                "版本冲突：作品 {} 已更新（审批基线 {}，当前 {}）。已保留原内容，请重新发起确认。",
                ticket.work_key, ticket.base_version, latest_version
            ));
        }
    }

    match ticket.tool_name.as_str() {
        "save_script_revision" => {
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
            let result_work_id = get_str("resultWorkId")?;
            let title = get_str("title")?;
            // 正文不能 trim：用户确认的是逐字内容（首尾空行也算内容）。
            let script_text = ticket
                .args_payload
                .get("scriptText")
                .and_then(|v| v.as_str())
                .filter(|v| !v.trim().is_empty())
                .map(str::to_owned)
                .ok_or_else(|| "保存参数缺少 scriptText".to_owned())?;
            let source_hash = get_str("sourceHash")?;
            let result_hash = get_str("resultHash")?;
            let shots = ticket
                .args_payload
                .get("shots")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            // 旧票据没有 shotCount：按历史六镜兼容；新票据由任务参数决定。
            let shot_count = ticket
                .args_payload
                .get("shotCount")
                .and_then(|v| v.as_u64())
                .unwrap_or(DEFAULT_SHOT_COUNT as u64) as u32;
            if !(MIN_SHOT_COUNT..=MAX_SHOT_COUNT).contains(&shot_count) {
                return Err(format!(
                    "保存失败：目标镜头数 {shot_count} 超出支持范围，已拦截写入"
                ));
            }
            if shots.len() != shot_count as usize {
                return Err(format!(
                    "保存失败：预览里是 {} 个镜头，任务目标是 {shot_count} 个，已拦截写入",
                    shots.len()
                ));
            }
            // 归属与来源并发校验：工程仍属于该项目，且源脚本没有被改动。
            let source = verify_work_reopenable_impl(root, &project_id, &work_key)?;
            let _ = source;
            if current_work_version(root, &project_id, &work_key)? != source_hash {
                return Err(
                    "版本冲突：源视频工程在确认前被修改，已拦截写入。请重新生成预览。".to_owned(),
                );
            }
            // 幂等：同一结果 id 已存在且内容一致 → 视为已保存，不重复写。
            if let Some(existing) = video_project_list(root)
                .get("projects")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|v| {
                            serde_json::from_value::<VideoProjectRecord>(v.clone()).ok()
                        })
                        .find(|v| v.id == result_work_id)
                })
            {
                let existing_version = video_project_version(&existing);
                if existing.title == title
                    && existing.script_text == script_text
                    && existing.shots == shots
                {
                    let artifact = DialogueArtifactRef {
                        id: existing.id.clone(),
                        work_key: format!("video-project:{}", existing.id),
                        medium: "video-project".to_owned(),
                        title: existing.title.clone(),
                        project_id: Some(project_id.clone()),
                        target_page: "video".to_owned(),
                        version_token: existing_version,
                        file_path: None,
                        saved: true,
                        reopenable: true,
                        adopted: false,
                    };
                    return Ok(WriteToolOutcome {
                        artifact,
                        message: format!("《{}》此前已保存，本次确认未重复写入。", existing.title),
                        external_job_id: None,
                        delivery_status: "artifact_verified".to_owned(),
                    });
                }
                return Err("结果 ID 已被另一份内容占用，已拦截覆盖。请重新生成预览。".to_owned());
            }
            let record = VideoProjectRecord {
                id: result_work_id.clone(),
                title: title.clone(),
                idea_input: String::new(),
                script_text: script_text.clone(),
                ratio: "16:9".to_owned(),
                motion: "推进".to_owned(),
                transition: "淡入淡出".to_owned(),
                fit: "适应".to_owned(),
                clip_duration: 3.0,
                fps: 30,
                transition_duration: 0.6,
                clips: Vec::new(),
                shots: shots.clone(),
                character_ids: Vec::new(),
                rendered_video_path: None,
                source_project_id: Some(project_id.clone()),
                source_work_key: Some(work_key.clone()),
                source_hash: Some(source_hash.clone()),
                updated_at: now_secs(),
                ..Default::default()
            };
            let _ = result_hash; // 保留给界面/诊断；写入一致性用字段逐项比对，避免 JSON 序列化细节影响
            video_project_save(root, record)?;
            // 归档到同一项目；失败留给对账补齐，不伪造成已归档。
            // 验收钩子（仅 debug）：模拟归档失败，验证「已写入但未归档」的展示与补齐。
            #[cfg(debug_assertions)]
            let link_res = if std::env::var("YC_TEST_FAIL_ARCHIVE").as_deref() == Ok("1") {
                Err("test-only archive failure".to_owned())
            } else {
                crate::design_db::set_work_link(
                    root,
                    &format!("video-project:{result_work_id}"),
                    Some(&project_id),
                    "video-project",
                )
            };
            #[cfg(not(debug_assertions))]
            let link_res = crate::design_db::set_work_link(
                root,
                &format!("video-project:{result_work_id}"),
                Some(&project_id),
                "video-project",
            );
            let reopen = video_project_list(root)
                .get("projects")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|v| {
                            serde_json::from_value::<VideoProjectRecord>(v.clone()).ok()
                        })
                        .find(|v| v.id == result_work_id)
                })
                .ok_or_else(|| "保存后无法从存储重新读到新工程".to_owned())?;
            let reread_version = video_project_version(&reopen);
            let content_matches =
                reopen.title == title && reopen.script_text == script_text && reopen.shots == shots;
            if !content_matches {
                return Err(
                    "保存后重读内容与已确认预览不一致，已停止并保留现场以便对账。".to_owned(),
                );
            }
            let archived = link_res.is_ok();
            let artifact = DialogueArtifactRef {
                id: reopen.id.clone(),
                work_key: format!("video-project:{}", reopen.id),
                medium: "video-project".to_owned(),
                title: reopen.title.clone(),
                project_id: Some(project_id.clone()),
                target_page: "video".to_owned(),
                version_token: reread_version,
                file_path: None,
                saved: true,
                reopenable: true,
                adopted: false,
            };
            let message = if archived {
                format!(
                    "已保存为新的视频工程《{}》，并核验可重新打开。",
                    reopen.title
                )
            } else {
                format!(
                    "新工程《{}》已落盘并核验可重新打开，但归档到项目失败；可在任务卡重试补齐。",
                    reopen.title
                )
            };
            return Ok(WriteToolOutcome {
                artifact,
                message,
                external_job_id: None,
                delivery_status: "artifact_verified".to_owned(),
            });
        }
        "save_novel_revision" => {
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
        "continue_novel_chapter" => {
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
        "rewrite_novel_selection" => {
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
        "create_novel_outline_draft" => {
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
        "create_novel_chapter_draft" => {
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
        "export_comic_pages" => {
            let get_str = |key: &str| -> Result<String, String> {
                ticket
                    .args_payload
                    .get(key)
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_owned)
                    .ok_or_else(|| format!("分页导出参数缺少 {key}"))
            };
            let project_id = get_str("projectId")?;
            let work_key = get_str("workKey")?;
            let comic_hash = get_str("comicHash")?;
            let comic_id = work_key.strip_prefix("comic:").unwrap_or("").to_owned();
            if comic_id.is_empty() {
                return Err("目标作品不是漫画工程".to_owned());
            }
            let comic = comic_list(root)
                .get("projects")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|c| serde_json::from_value::<ComicProject>(c.clone()).ok())
                        .find(|c| c.id == comic_id)
                })
                .ok_or_else(|| format!("找不到漫画工程 {comic_id}"))?;
            if comic_panels_hash(&comic) != comic_hash {
                return Err("版本冲突：漫画工程在确认前被修改，已拦截导出。请重新预览。".to_owned());
            }
            let pages: Vec<usize> = ticket
                .args_payload
                .get("pages")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|p| p.as_u64())
                        .map(|p| p as usize)
                        .collect()
                })
                .unwrap_or_default();
            let panels_per_page = ticket
                .args_payload
                .get("panelsPerPage")
                .and_then(|v| v.as_u64())
                .map(|v| v.clamp(1, 9) as usize)
                .unwrap_or(4);
            if pages.is_empty() || pages.len() > 20 {
                return Err("分页导出页码数量需在 1..=20 之间".to_owned());
            }
            let total_pages = (comic.panels.len() + panels_per_page - 1) / panels_per_page;
            if total_pages == 0 {
                return Err("这份漫画还没有分格，无法分页导出".to_owned());
            }
            for p in &pages {
                if *p < 1 || *p > total_pages {
                    return Err(format!(
                        "第 {p} 页不存在；这份漫画共 {total_pages} 页（每页 {panels_per_page} 格）"
                    ));
                }
            }
            let dir = root.join("comic-exports");
            std::fs::create_dir_all(&dir).map_err(|e| format!("创建漫画导出目录失败：{e}"))?;
            let mut files: Vec<String> = Vec::new();
            let mut dims = (0u32, 0u32);
            for page in pages {
                let out = dir.join(format!(
                    "{}-p{}-{}.png",
                    comic.id,
                    page,
                    &comic_hash[..8.min(comic_hash.len())]
                ));
                dims = render_comic_page(root, &comic, page, panels_per_page, &out)?;
                let size = std::fs::metadata(&out).map(|m| m.len()).unwrap_or(0);
                if size == 0 {
                    return Err(format!("第 {page} 页导出后文件为空"));
                }
                files.push(out.to_string_lossy().to_string());
            }
            let (reopened, _) = verify_work_reopenable_impl(root, &project_id, &work_key)?;
            let first = files.first().cloned();
            Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    work_key: reopened.work_key,
                    project_id: Some(project_id.clone()),
                    medium: "comic".to_owned(),
                    id: reopened.id,
                    title: format!("{} · 分页图片", reopened.title),
                    target_page: "comic".to_owned(),
                    version_token: comic_hash,
                    file_path: first,
                    saved: true,
                    reopenable: true,
                    adopted: false,
                },
                message: format!(
                    "已导出 {} 页漫画图片（每页 {panels_per_page} 格，{}×{}）：{}；分格画面与对白按确认的格序合成，其他页未重新导出。",
                    files.len(),
                    dims.0,
                    dims.1,
                    files
                        .iter()
                        .filter_map(|f| Path::new(f)
                            .file_name()
                            .map(|n| n.to_string_lossy().to_string()))
                        .collect::<Vec<_>>()
                        .join("、")
                ),
                external_job_id: None,
                delivery_status: "artifact_verified".to_owned(),
            })
        }
        "generate_character_image" => {
            let app_state = app
                .ok_or_else(|| "生图任务队列（AppState）未就绪，无法提交角色图像任务".to_owned())?;
            let get_str = |key: &str| -> Result<String, String> {
                ticket
                    .args_payload
                    .get(key)
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_owned)
                    .ok_or_else(|| format!("角色图像参数缺少 {key}"))
            };
            let project_id = get_str("projectId")?;
            let work_key = get_str("workKey")?;
            let card_version = get_str("cardVersion")?;
            let output_type = get_str("outputType")?;
            let prompt = get_str("prompt")?;
            let ratio = get_str("ratio")?;
            let long_edge = ticket
                .args_payload
                .get("longEdge")
                .and_then(|v| v.as_u64())
                .unwrap_or(1024) as u32;
            if !["avatar", "turnaround", "illustration"].contains(&output_type.as_str()) {
                return Err(
                    "不支持的输出类型（只支持 avatar / turnaround / illustration）".to_owned(),
                );
            }
            let card_id = work_key.strip_prefix("character:").unwrap_or("").to_owned();
            if card_id.is_empty() {
                return Err("目标作品不是角色卡".to_owned());
            }
            let scoped = scoped_works_for_project(root, &project_id);
            if !scoped.iter().any(|w| w.work_key == work_key) {
                return Err("角色卡不属于当前项目或已被删除".to_owned());
            }
            let card = character_list(root)
                .get("items")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|c| serde_json::from_value::<CharacterCard>(c.clone()).ok())
                        .find(|c| c.id == card_id)
                })
                .ok_or_else(|| format!("找不到角色卡 {card_id}"))?;
            if character_version(&card) != card_version {
                return Err("版本冲突：角色设定在确认前被修改，已拦截。请重新预览。".to_owned());
            }
            {
                let rstore: DialogueRunStore = read_json_or(&runs_path(root));
                if let Some(existing_run) = rstore.runs.iter().find(|r| r.run_id == ticket.run_id) {
                    if let Some(ref existing_job_id) = existing_run.external_job_id {
                        return Err(format!(
                            "幂等拦截：运行记录 {} 已存在外部任务 {}，禁止重复提交。",
                            ticket.run_id, existing_job_id
                        ));
                    }
                }
            }
            let source_image = if output_type == "avatar" {
                None
            } else {
                card.avatar_path
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(PathBuf::from)
                    .filter(|p| p.is_file())
                    .map(|p| p.to_string_lossy().to_string())
            };
            let batch = crate::submit_job_of(
                app_state,
                crate::SubmitPayload {
                    prompt,
                    ratio: ratio.clone(),
                    long_edge,
                    count: 1,
                    source_image,
                    source_images: None,
                    mask_image: None,
                    negative_prompt: None,
                    provider_id: None,
                },
            )?;
            let job_id = batch
                .ids
                .first()
                .cloned()
                .ok_or_else(|| format!("角色图像任务入队失败：{}", batch.message))?;
            let binding_error = record_pending_image_job(
                root,
                &job_id,
                json!({
                    "kind": "character-image",
                    "threadId": ticket.thread_id,
                    "runId": ticket.run_id,
                    "projectId": project_id,
                    "workKey": work_key,
                    "targetId": card_id,
                    "baseHash": card_version,
                    "outputType": output_type,
                    "createdAt": now_secs(),
                }),
            )
            .err();
            let type_label = match output_type.as_str() {
                "turnaround" => "正侧背三视图",
                "illustration" => "全身插画",
                _ => "头像",
            };
            let angle_note = if output_type == "turnaround" {
                "本产物是单张三视图 sheet（正面/侧面/背面同图），不拆分独立角度；回填后请按实际画面确认三个角度是否齐全，缺角需重新生成。"
            } else {
                ""
            };
            Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    work_key: work_key.clone(),
                    project_id: Some(project_id.clone()),
                    medium: "character".to_owned(),
                    id: card.id.clone(),
                    title: format!("{} · {} {}", card.name, type_label, job_id),
                    target_page: "character".to_owned(),
                    version_token: character_version(&card),
                    saved: false,
                    reopenable: false,
                    adopted: false,
                    ..Default::default()
                },
                message: append_pending_image_binding_warning(
                    format!(
                        "已为角色《{}》提交{}生图任务（主任务 ID：{job_id}，比例 {ratio}，长边 {long_edge}px）。当前仅代表任务已创建；角色设定未改动，任务完成后可把产物挂回头像/三视图。{angle_note}",
                        card.name, type_label
                    ),
                    &job_id,
                    binding_error,
                ),
                external_job_id: Some(job_id),
                delivery_status: "task_created".to_owned(),
            })
        }
        "generate_comic_panel_image" => {
            let app_state = app
                .ok_or_else(|| "生图任务队列（AppState）未就绪，无法提交分格出图任务".to_owned())?;
            let get_str = |key: &str| -> Result<String, String> {
                ticket
                    .args_payload
                    .get(key)
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_owned)
                    .ok_or_else(|| format!("分格出图参数缺少 {key}"))
            };
            let project_id = get_str("projectId")?;
            let work_key = get_str("workKey")?;
            let comic_hash = get_str("comicHash")?;
            let panel_id = get_str("panelId")?;
            let prompt = get_str("prompt")?;
            let ratio = get_str("ratio")?;
            let long_edge = ticket
                .args_payload
                .get("longEdge")
                .and_then(|v| v.as_u64())
                .unwrap_or(1024) as u32;
            let comic_id = work_key.strip_prefix("comic:").unwrap_or("").to_owned();
            if comic_id.is_empty() {
                return Err("目标作品不是漫画工程".to_owned());
            }
            {
                let rstore: DialogueRunStore = read_json_or(&runs_path(root));
                if let Some(existing_run) = rstore.runs.iter().find(|r| r.run_id == ticket.run_id) {
                    if let Some(ref existing_job_id) = existing_run.external_job_id {
                        return Err(format!(
                            "幂等拦截：运行记录 {} 已存在外部任务 {}，禁止重复提交。",
                            ticket.run_id, existing_job_id
                        ));
                    }
                }
            }
            let comic = comic_list(root)
                .get("projects")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|c| serde_json::from_value::<ComicProject>(c.clone()).ok())
                        .find(|c| c.id == comic_id)
                })
                .ok_or_else(|| format!("找不到漫画工程 {comic_id}"))?;
            if comic_panels_hash(&comic) != comic_hash {
                return Err("版本冲突：漫画工程在确认前被修改，已拦截提交。请重新预览。".to_owned());
            }
            let panel = comic
                .panels
                .iter()
                .find(|p| p.id == panel_id)
                .ok_or_else(|| format!("找不到分格 {panel_id}"))?;
            let source_image = panel
                .image_path
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(PathBuf::from)
                .filter(|p| p.is_file())
                .map(|p| p.to_string_lossy().to_string());
            let batch = crate::submit_job_of(
                app_state,
                crate::SubmitPayload {
                    prompt: format!(
                        "{}。漫画分格重绘：{}。保持工程画风：{}。",
                        prompt, panel.description, comic.style
                    ),
                    ratio: ratio.clone(),
                    long_edge,
                    count: 1,
                    source_image,
                    source_images: None,
                    mask_image: None,
                    negative_prompt: None,
                    provider_id: None,
                },
            )?;
            let job_id = batch
                .ids
                .first()
                .cloned()
                .ok_or_else(|| format!("分格出图任务入队失败：{}", batch.message))?;
            let binding_error = record_pending_image_job(
                root,
                &job_id,
                json!({
                    "kind": "comic-panel",
                    "threadId": ticket.thread_id,
                    "runId": ticket.run_id,
                    "projectId": project_id,
                    "workKey": work_key,
                    "targetId": panel_id,
                    "baseHash": comic_hash,
                    "createdAt": now_secs(),
                }),
            )
            .err();
            Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    work_key: work_key.clone(),
                    project_id: Some(project_id.clone()),
                    medium: "comic".to_owned(),
                    id: comic.id.clone(),
                    title: format!("{} · 第 {} 格出图 {}", comic.title, panel.index, job_id),
                    target_page: "comic".to_owned(),
                    version_token: comic_hash,
                    saved: false,
                    reopenable: false,
                    adopted: false,
                    ..Default::default()
                },
                message: append_pending_image_binding_warning(
                    format!(
                        "已为第 {} 格提交生图任务（主任务 ID：{job_id}，比例 {ratio}，长边 {long_edge}px）。当前仅代表任务已创建；其他分格未改动。任务完成后可在漫画工作室按此格回填。",
                        panel.index
                    ),
                    &job_id,
                    binding_error,
                ),
                external_job_id: Some(job_id),
                delivery_status: "task_created".to_owned(),
            })
        }
        "export_comic_storyboard" => {
            let project_id = ticket
                .args_payload
                .get("projectId")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_owned();
            let work_key = ticket
                .args_payload
                .get("workKey")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_owned();
            let comic_id = work_key.strip_prefix("comic:").unwrap_or("").to_owned();
            if comic_id.is_empty() {
                return Err("目标作品不是漫画".to_owned());
            }
            let _ = verify_work_reopenable_impl(root, &project_id, &work_key)?;
            let comic = comic_list(root)
                .get("projects")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|v| serde_json::from_value::<ComicProject>(v.clone()).ok())
                        .find(|c| c.id == comic_id)
                })
                .ok_or_else(|| "找不到漫画工程".to_owned())?;
            let mut md = format!("# {}\n\n", comic.title);
            if !comic.style.trim().is_empty() {
                md.push_str(&format!("- 风格：{}\n", comic.style));
            }
            if let Some(src) = &comic.source_work_key {
                md.push_str(&format!("- 来源：{}\n", src));
            }
            md.push('\n');
            for p in &comic.panels {
                md.push_str(&format!("## 第 {} 格 · {}\n\n", p.index, p.shot));
                md.push_str(&format!("{}\n\n", p.description));
                if !p.dialogue.trim().is_empty() {
                    md.push_str(&format!("**对白**：{}\n\n", p.dialogue));
                }
            }
            let dir = root.join("comic-exports");
            std::fs::create_dir_all(&dir).map_err(|e| format!("创建导出目录失败：{e}"))?;
            let hash = short_content_hash(&[&md]);
            let path = dir.join(format!("comic-{comic_id}-{}.md", &hash[..8]));
            std::fs::write(&path, md.as_bytes()).map_err(|e| format!("写入导出文件失败：{e}"))?;
            let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
            if size == 0 {
                return Err("导出的分镜文件为空".to_owned());
            }
            let (reopened, _) = verify_work_reopenable_impl(root, &project_id, &work_key)?;
            return Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    work_key: reopened.work_key,
                    project_id: Some(project_id.clone()),
                    medium: "comic".to_owned(),
                    id: reopened.id,
                    title: format!("{} · 分镜导出", reopened.title),
                    target_page: "comic".to_owned(),
                    version_token: hash,
                    file_path: Some(path.to_string_lossy().to_string()),
                    saved: true,
                    reopenable: true,
                    adopted: false,
                },
                message: format!(
                    "已导出漫画分镜 Markdown：{}（{} 字节，{} 格）。",
                    path.display(),
                    size,
                    comic.panels.len()
                ),
                external_job_id: None,
                delivery_status: "artifact_verified".to_owned(),
            });
        }
        "update_comic_panel" => {
            let get_str = |key: &str| -> Result<String, String> {
                ticket
                    .args_payload
                    .get(key)
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_owned)
                    .ok_or_else(|| format!("分格参数缺少 {key}"))
            };
            let project_id = get_str("projectId")?;
            let work_key = get_str("workKey")?;
            let comic_id = work_key.strip_prefix("comic:").unwrap_or("").to_owned();
            if comic_id.is_empty() {
                return Err("目标作品不是漫画".to_owned());
            }
            let panel_id = get_str("panelId")?;
            let expected_hash = get_str("comicHash")?;
            let mut comic = comic_list(root)
                .get("projects")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|c| serde_json::from_value::<ComicProject>(c.clone()).ok())
                        .find(|c| c.id == comic_id)
                })
                .ok_or_else(|| format!("找不到漫画 {comic_id}"))?;
            if comic_panels_hash(&comic) != expected_hash {
                return Err("版本冲突：分格在确认前被修改，已拦截。请重新发起。".to_owned());
            }
            let panel = comic
                .panels
                .iter_mut()
                .find(|p| p.id == panel_id)
                .ok_or_else(|| "目标分格已不存在".to_owned())?;
            let mut changed = false;
            for (key, field) in [
                ("shot", &mut panel.shot),
                ("description", &mut panel.description),
                ("dialogue", &mut panel.dialogue),
                ("prompt", &mut panel.prompt),
            ] {
                if let Some(value) = ticket.args_payload.get(key).and_then(|v| v.as_str()) {
                    *field = value.to_owned();
                    changed = true;
                }
            }
            if !changed {
                return Err("没有给出要修改的分格内容".to_owned());
            }
            let expected_dialogue = panel.dialogue.clone();
            let expected_description = panel.description.clone();
            comic.updated_at = now_secs();
            comic_save(root, comic)?;
            let reread = comic_list(root)
                .get("projects")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|c| serde_json::from_value::<ComicProject>(c.clone()).ok())
                        .find(|c| c.id == comic_id)
                })
                .ok_or_else(|| "写入后无法重新读到漫画".to_owned())?;
            let reread_panel = reread
                .panels
                .iter()
                .find(|p| p.id == panel_id)
                .ok_or_else(|| "写入后找不到目标分格".to_owned())?;
            if reread_panel.dialogue != expected_dialogue
                || reread_panel.description != expected_description
            {
                return Err("写入后重读的分格内容与确认内容不一致，已停止并保留现场".to_owned());
            }
            let (reopened, _) = verify_work_reopenable_impl(root, &project_id, &work_key)?;
            return Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    work_key: reopened.work_key,
                    project_id: Some(project_id.clone()),
                    medium: "comic".to_owned(),
                    id: reopened.id,
                    title: format!("{} · 第 {} 格", reread.title, reread_panel.index),
                    target_page: "comic".to_owned(),
                    version_token: reopened.version_token,
                    file_path: None,
                    saved: true,
                    reopenable: true,
                    adopted: false,
                },
                message: format!(
                    "已更新《{}》第 {} 格的{}；其他分格未改动。",
                    reread.title,
                    reread_panel.index,
                    if !reread_panel.dialogue.is_empty() {
                        "对白"
                    } else {
                        "描述"
                    }
                ),
                external_job_id: None,
                delivery_status: "artifact_verified".to_owned(),
            });
        }
        "create_comic_storyboard_draft" => {
            let comic_id = ticket
                .work_key
                .strip_prefix("comic:")
                .unwrap_or(&ticket.work_key);
            let comics_val = comic_list(root);
            let mut comic = comics_val
                .get("projects")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|c| serde_json::from_value::<ComicProject>(c.clone()).ok())
                        .find(|c| c.id == comic_id)
                })
                .ok_or_else(|| format!("找不到漫画作品 {comic_id}"))?;
            let shot = ticket
                .args_payload
                .get("shot")
                .and_then(|v| v.as_str())
                .unwrap_or("新分格")
                .trim()
                .to_owned();
            let desc = ticket
                .args_payload
                .get("description")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_owned();
            let idx = comic.panels.len() + 1;
            comic.panels.push(ComicPanel {
                id: new_id("pnl"),
                index: idx,
                shot: shot.clone(),
                description: desc,
                dialogue: String::new(),
                prompt: String::new(),
                image_path: None,
            });
            comic_save(root, comic)?;
            let (reopened, _) =
                verify_work_reopenable_impl(root, &ticket.project_id, &ticket.work_key)?;
            Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    work_key: reopened.work_key,
                    project_id: Some(ticket.project_id.clone()),
                    medium: "comic".to_owned(),
                    id: reopened.id,
                    title: format!("{} · {}", reopened.title, shot),
                    target_page: "comic".to_owned(),
                    version_token: reopened.version_token,
                    saved: true,
                    reopenable: true,
                    file_path: None,
                    adopted: false,
                },
                message: format!(
                    "已为漫画新增分格草稿「{}」（第 {} 格），并已核验可重新打开。",
                    shot, idx
                ),
                external_job_id: None,
                delivery_status: "artifact_verified".to_owned(),
            })
        }
        "add_design_shape_node" => {
            let get_str = |key: &str| -> Result<String, String> {
                ticket
                    .args_payload
                    .get(key)
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_owned)
                    .ok_or_else(|| format!("设计参数缺少 {key}"))
            };
            let project_id = get_str("projectId")?;
            let work_key = get_str("workKey")?;
            let doc_id = work_key
                .strip_prefix("image-studio:")
                .unwrap_or("")
                .to_owned();
            if doc_id.is_empty() {
                return Err("目标作品不是设计工程".to_owned());
            }
            let expected_hash = get_str("docHash")?;
            let doc = design_db::load_document(root, &doc_id)?
                .ok_or_else(|| format!("找不到设计工程 {doc_id}"))?;
            if short_content_hash(&[&doc.doc_json]) != expected_hash {
                return Err("版本冲突：设计工程在确认前被修改，已拦截。请重新发起。".to_owned());
            }
            let mut value: Value = serde_json::from_str(&doc.doc_json)
                .map_err(|e| format!("设计工程 docJson 无法解析：{e}"))?;
            let metadata = value
                .get_mut("metadata")
                .and_then(|m| m.as_object_mut())
                .ok_or_else(|| "设计工程缺少 metadata".to_owned())?;
            let now_ms = (now_secs() as u128 * 1000) as u64;
            metadata.insert("updatedAt".to_owned(), json!(now_ms));
            let revision = metadata
                .get("revision")
                .and_then(|v| v.as_u64())
                .unwrap_or(1);
            metadata.insert("revision".to_owned(), json!(revision + 1));
            let kind = ticket
                .args_payload
                .get("shapeKind")
                .and_then(|v| v.as_str())
                .unwrap_or("rect")
                .to_owned();
            if !["rect", "ellipse", "line"].contains(&kind.as_str()) {
                return Err("形状只支持 rect / ellipse / line".to_owned());
            }
            let node_id = format!(
                "node-{}",
                &sha256_hex(&format!("{doc_id}|shape|{now_ms}"))[..10]
            );
            let canvas = value
                .get("canvas")
                .cloned()
                .unwrap_or_else(|| json!({"width":1024,"height":1024}));
            let cw = canvas
                .get("width")
                .and_then(|v| v.as_f64())
                .unwrap_or(1024.0);
            let ch = canvas
                .get("height")
                .and_then(|v| v.as_f64())
                .unwrap_or(1024.0);
            let x = ticket
                .args_payload
                .get("x")
                .and_then(|v| v.as_f64())
                .unwrap_or(cw * 0.2);
            let y = ticket
                .args_payload
                .get("y")
                .and_then(|v| v.as_f64())
                .unwrap_or(ch * 0.2);
            let width = ticket
                .args_payload
                .get("width")
                .and_then(|v| v.as_f64())
                .unwrap_or(cw * 0.5);
            let height = ticket
                .args_payload
                .get("height")
                .and_then(|v| v.as_f64())
                .unwrap_or(ch * 0.2);
            let fill = ticket
                .args_payload
                .get("fill")
                .and_then(|v| v.as_str())
                .unwrap_or("#F05A36")
                .to_owned();
            let corner = ticket
                .args_payload
                .get("cornerRadius")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            let stroke = ticket
                .args_payload
                .get("stroke")
                .and_then(|v| v.as_str())
                .map(str::to_owned);
            let stroke_width = ticket
                .args_payload
                .get("strokeWidth")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            let node = json!({
                "id": node_id,
                "name": "对话形状",
                "type": "shape",
                "visible": true,
                "locked": false,
                "opacity": 1,
                "blendMode": "normal",
                "transform": { "x": x, "y": y, "width": width, "height": height, "rotation": 0 },
                "shapeKind": kind,
                "fill": fill,
                "stroke": stroke,
                "strokeWidth": stroke_width,
                "cornerRadius": corner
            });
            let children = value
                .get_mut("children")
                .and_then(|c| c.as_array_mut())
                .ok_or_else(|| "设计工程缺少 children".to_owned())?;
            children.push(node);
            let mut asset_ids: Vec<String> = Vec::new();
            fn collect_shape_assets(v: &Value, out: &mut Vec<String>) {
                match v {
                    Value::Object(map) => {
                        for key in ["assetId", "maskAssetId"] {
                            if let Some(id) = map.get(key).and_then(|x| x.as_str()) {
                                if !id.trim().is_empty() && !out.iter().any(|x| x == id) {
                                    out.push(id.to_owned());
                                }
                            }
                        }
                        for child in map.values() {
                            collect_shape_assets(child, out);
                        }
                    }
                    Value::Array(arr) => {
                        for child in arr {
                            collect_shape_assets(child, out);
                        }
                    }
                    _ => {}
                }
            }
            collect_shape_assets(&value, &mut asset_ids);
            let doc_json =
                serde_json::to_string(&value).map_err(|e| format!("序列化设计工程失败：{e}"))?;
            design_db::save_document(
                root,
                &doc_id,
                &project_id,
                &doc.title,
                doc.schema_version,
                &doc_json,
                &asset_ids,
            )?;
            let _ = design_db::create_snapshot(root, &doc_id, "对话添加形状", &doc_json);
            let reread = design_db::load_document(root, &doc_id)?
                .ok_or_else(|| "保存后无法重新读到设计工程".to_owned())?;
            let reread_value: Value = serde_json::from_str(&reread.doc_json)
                .map_err(|e| format!("重读设计工程失败：{e}"))?;
            let found = reread_value
                .get("children")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .any(|n| n.get("id").and_then(|v| v.as_str()) == Some(node_id.as_str()))
                })
                .unwrap_or(false);
            if !found {
                return Err("保存后重读没有找到新增形状图层，已停止并保留现场".to_owned());
            }
            let (reopened, _) = verify_work_reopenable_impl(root, &project_id, &work_key)?;
            return Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    work_key: reopened.work_key,
                    project_id: Some(project_id.clone()),
                    medium: "image-studio".to_owned(),
                    id: reopened.id,
                    title: format!("{} · 形状图层", reopened.title),
                    target_page: "image".to_owned(),
                    version_token: reopened.version_token,
                    file_path: None,
                    saved: true,
                    reopenable: true,
                    adopted: false,
                },
                message: format!(
                    "已在设计工程「{}」追加形状图层，并生成版本快照；其他图层未改动。",
                    doc.title
                ),
                external_job_id: None,
                delivery_status: "artifact_verified".to_owned(),
            });
        }
        "add_design_text_node" => {
            let get_str = |key: &str| -> Result<String, String> {
                ticket
                    .args_payload
                    .get(key)
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_owned)
                    .ok_or_else(|| format!("设计参数缺少 {key}"))
            };
            let project_id = get_str("projectId")?;
            let work_key = get_str("workKey")?;
            let doc_id = work_key
                .strip_prefix("image-studio:")
                .unwrap_or("")
                .to_owned();
            if doc_id.is_empty() {
                return Err("目标作品不是设计工程".to_owned());
            }
            let expected_hash = get_str("docHash")?;
            let text = get_str("text")?;
            let doc = design_db::load_document(root, &doc_id)?
                .ok_or_else(|| format!("找不到设计工程 {doc_id}"))?;
            if short_content_hash(&[&doc.doc_json]) != expected_hash {
                return Err("版本冲突：设计工程在确认前被修改，已拦截。请重新发起。".to_owned());
            }
            let mut value: Value = serde_json::from_str(&doc.doc_json)
                .map_err(|e| format!("设计工程 docJson 无法解析：{e}"))?;
            let metadata = value
                .get_mut("metadata")
                .and_then(|m| m.as_object_mut())
                .ok_or_else(|| "设计工程缺少 metadata".to_owned())?;
            let now_ms = (now_secs() as u128 * 1000) as u64;
            metadata.insert("updatedAt".to_owned(), json!(now_ms));
            let revision = metadata
                .get("revision")
                .and_then(|v| v.as_u64())
                .unwrap_or(1);
            metadata.insert("revision".to_owned(), json!(revision + 1));
            let node_id = format!(
                "node-{}",
                &sha256_hex(&format!("{doc_id}|{text}|{now_ms}"))[..10]
            );
            let canvas = value
                .get("canvas")
                .cloned()
                .unwrap_or_else(|| json!({"width":1024,"height":1024}));
            let cw = canvas
                .get("width")
                .and_then(|v| v.as_f64())
                .unwrap_or(1024.0);
            let ch = canvas
                .get("height")
                .and_then(|v| v.as_f64())
                .unwrap_or(1024.0);
            let x = ticket
                .args_payload
                .get("x")
                .and_then(|v| v.as_f64())
                .unwrap_or(cw * 0.1);
            let y = ticket
                .args_payload
                .get("y")
                .and_then(|v| v.as_f64())
                .unwrap_or(ch * 0.1);
            let width = ticket
                .args_payload
                .get("width")
                .and_then(|v| v.as_f64())
                .unwrap_or((cw * 0.8).max(64.0));
            let height = ticket
                .args_payload
                .get("height")
                .and_then(|v| v.as_f64())
                .unwrap_or(120.0);
            let font_size = ticket
                .args_payload
                .get("fontSize")
                .and_then(|v| v.as_f64())
                .unwrap_or(48.0);
            let color = ticket
                .args_payload
                .get("color")
                .and_then(|v| v.as_str())
                .unwrap_or("#171B1F")
                .to_owned();
            let node = json!({
                "id": node_id,
                "name": "对话文字",
                "type": "text",
                "visible": true,
                "locked": false,
                "opacity": 1,
                "blendMode": "normal",
                "transform": { "x": x, "y": y, "width": width, "height": height, "rotation": 0 },
                "text": text,
                "style": {
                    "fontFamily": "PingFang SC, Microsoft YaHei, sans-serif",
                    "fontSize": font_size,
                    "fontWeight": 600,
                    "color": color,
                    "lineHeight": 1.35,
                    "letterSpacing": 0,
                    "textAlign": "left"
                }
            });
            let children = value
                .get_mut("children")
                .and_then(|c| c.as_array_mut())
                .ok_or_else(|| "设计工程缺少 children".to_owned())?;
            children.push(node);
            // 保留现有 image/mask 素材引用，避免保存时把引用表清空。
            let mut asset_ids: Vec<String> = Vec::new();
            fn collect(v: &Value, out: &mut Vec<String>) {
                match v {
                    Value::Object(map) => {
                        for key in ["assetId", "maskAssetId"] {
                            if let Some(id) = map.get(key).and_then(|x| x.as_str()) {
                                if !id.trim().is_empty() && !out.iter().any(|x| x == id) {
                                    out.push(id.to_owned());
                                }
                            }
                        }
                        for child in map.values() {
                            collect(child, out);
                        }
                    }
                    Value::Array(arr) => {
                        for child in arr {
                            collect(child, out);
                        }
                    }
                    _ => {}
                }
            }
            collect(&value, &mut asset_ids);
            let doc_json =
                serde_json::to_string(&value).map_err(|e| format!("序列化设计工程失败：{e}"))?;
            design_db::save_document(
                root,
                &doc_id,
                &project_id,
                &doc.title,
                doc.schema_version,
                &doc_json,
                &asset_ids,
            )?;
            let _ = design_db::create_snapshot(root, &doc_id, "对话添加文字", &doc_json);
            let reread = design_db::load_document(root, &doc_id)?
                .ok_or_else(|| "保存后无法重新读到设计工程".to_owned())?;
            let reread_value: Value = serde_json::from_str(&reread.doc_json)
                .map_err(|e| format!("重读设计工程失败：{e}"))?;
            let found = reread_value
                .get("children")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter().any(|n| {
                        n.get("id").and_then(|v| v.as_str()) == Some(node_id.as_str())
                            && n.get("text").and_then(|v| v.as_str()) == Some(text.as_str())
                    })
                })
                .unwrap_or(false);
            if !found {
                return Err("保存后重读没有找到新增文字图层，已停止并保留现场".to_owned());
            }
            let (reopened, _) = verify_work_reopenable_impl(root, &project_id, &work_key)?;
            return Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    work_key: reopened.work_key,
                    project_id: Some(project_id.clone()),
                    medium: "image-studio".to_owned(),
                    id: reopened.id,
                    title: format!("{} · 文字图层", reopened.title),
                    target_page: "image".to_owned(),
                    version_token: reopened.version_token,
                    file_path: None,
                    saved: true,
                    reopenable: true,
                    adopted: false,
                },
                message: format!(
                    "已在设计工程「{}」追加文字图层「{}」，并生成版本快照；其他图层未改动。",
                    doc.title, text
                ),
                external_job_id: None,
                delivery_status: "artifact_verified".to_owned(),
            });
        }
        "apply_completed_image_results" => {
            let app_state =
                app.ok_or_else(|| "生图任务队列（AppState）未就绪，无法回填结果".to_owned())?;
            let project_id = ticket
                .args_payload
                .get("projectId")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .ok_or_else(|| "批量回填缺少 projectId".to_owned())?
                .to_owned();
            let only_work = ticket
                .args_payload
                .get("workKey")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .map(str::to_owned);
            let mut pending = pending_image_jobs(root, &project_id);
            if let Some(ref wk) = only_work {
                pending.retain(|(_, b)| {
                    b.get("workKey").and_then(|v| v.as_str()) == Some(wk.as_str())
                });
            }
            let completed: Vec<(String, Value)> = pending
                .into_iter()
                .filter(|(id, _)| {
                    ledger_job(root, id)
                        .and_then(|j| j.get("status").and_then(|v| v.as_str()).map(str::to_owned))
                        .as_deref()
                        == Some("完成")
                })
                .collect();
            if completed.is_empty() {
                return Err(
                    "没有「已完成且待回填」的生图任务；可先说「生图任务好了吗」查状态".to_owned(),
                );
            }
            let mut applied = 0usize;
            let mut failures: Vec<String> = Vec::new();
            let mut last_artifact: Option<DialogueArtifactRef> = None;
            for (job_id, binding) in completed {
                let kind = binding.get("kind").and_then(|v| v.as_str()).unwrap_or("");
                let work_key = binding
                    .get("workKey")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_owned();
                let work_version = scoped_works_for_project(root, &project_id)
                    .into_iter()
                    .find(|w| w.work_key == work_key)
                    .map(|w| w.version_token)
                    .unwrap_or_default();
                let (tool, args) = match kind {
                    "design-layer" => (
                        "apply_design_image_result",
                        json!({
                            "projectId": project_id,
                            "workKey": work_key,
                            "layerId": binding.get("targetId").and_then(|v| v.as_str()).unwrap_or(""),
                            "layerHash": binding.get("baseHash").and_then(|v| v.as_str()).unwrap_or(""),
                            "jobId": job_id,
                        }),
                    ),
                    "comic-panel" => (
                        "apply_comic_panel_result",
                        json!({
                            "projectId": project_id,
                            "workKey": work_key,
                            "panelId": binding.get("targetId").and_then(|v| v.as_str()).unwrap_or(""),
                            "baseComicHash": binding.get("baseHash").and_then(|v| v.as_str()).unwrap_or(""),
                            "jobId": job_id,
                        }),
                    ),
                    "character-image" => (
                        "apply_character_image_result",
                        json!({
                            "projectId": project_id,
                            "workKey": work_key,
                            "cardVersion": binding.get("baseHash").and_then(|v| v.as_str()).unwrap_or(""),
                            "jobId": job_id,
                            "outputType": binding.get("outputType").and_then(|v| v.as_str()).unwrap_or("avatar"),
                        }),
                    ),
                    other => {
                        failures.push(format!("{job_id}: 未知绑定类型 {other}"));
                        continue;
                    }
                };
                let child = new_dialogue_ticket(
                    &format!("{}-{}", ticket.run_id, job_id),
                    &ticket.thread_id,
                    &project_id,
                    &work_key,
                    tool,
                    args,
                    format!("回填任务 {job_id}"),
                    "批量回填已完成任务".to_owned(),
                    &work_version,
                    "免费",
                );
                match execute_write_tool(Some(app_state), root, &child) {
                    Ok(out) => {
                        applied += 1;
                        last_artifact = Some(out.artifact);
                    }
                    Err(err) => failures.push(format!("{job_id}: {err}")),
                }
            }
            let Some(artifact) = last_artifact else {
                return Err(format!("所有任务都未能回填：{}", failures.join("；")));
            };
            Ok(WriteToolOutcome {
                artifact,
                message: format!(
                    "批量回填完成：成功 {applied} 个，失败 {} 个。{}",
                    failures.len(),
                    if failures.is_empty() {
                        "所有已完成任务都已写回作品。".to_owned()
                    } else {
                        format!("未回填的绑定已保留：{}", failures.join("；"))
                    }
                ),
                external_job_id: None,
                delivery_status: if failures.is_empty() {
                    "artifact_verified".to_owned()
                } else {
                    "artifact_saved".to_owned()
                },
            })
        }
        "apply_design_image_result" => {
            let app_state =
                app.ok_or_else(|| "生图任务队列（AppState）未就绪，无法回填结果".to_owned())?;
            let get_str = |key: &str| -> Result<String, String> {
                ticket
                    .args_payload
                    .get(key)
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_owned)
                    .ok_or_else(|| format!("回填参数缺少 {key}"))
            };
            let project_id = get_str("projectId")?;
            let work_key = get_str("workKey")?;
            let layer_id = get_str("layerId")?;
            let layer_hash = get_str("layerHash")?;
            let job_id = get_str("jobId")?;
            let doc_id = work_key
                .strip_prefix("image-studio:")
                .unwrap_or("")
                .to_owned();
            let (_status, result_path) = image_job_result(app_state, &job_id)?;
            let doc = design_db::load_document(root, &doc_id)?
                .ok_or_else(|| format!("找不到设计工程 {doc_id}"))?;
            let mut value: Value = serde_json::from_str(&doc.doc_json)
                .map_err(|e| format!("设计工程 docJson 无法解析：{e}"))?;
            let children = value
                .get_mut("children")
                .and_then(|c| c.as_array_mut())
                .ok_or_else(|| "设计工程缺少 children".to_owned())?;
            let pos = children
                .iter()
                .position(|n| n.get("id").and_then(|v| v.as_str()) == Some(layer_id.as_str()))
                .ok_or_else(|| format!("找不到图层 {layer_id}"))?;
            // 幂等：同一 job 已经回填过，直接返回既有产物，不再重复入库。
            if children[pos]
                .get("aiSource")
                .and_then(|s| s.get("jobId"))
                .and_then(|v| v.as_str())
                == Some(job_id.as_str())
            {
                let (reopened, _) = verify_work_reopenable_impl(root, &project_id, &work_key)?;
                return Ok(WriteToolOutcome {
                    artifact: DialogueArtifactRef {
                        work_key: reopened.work_key,
                        project_id: Some(project_id.clone()),
                        medium: "image-studio".to_owned(),
                        id: reopened.id,
                        title: format!("{} · 结果已回填", reopened.title),
                        target_page: "image".to_owned(),
                        version_token: short_content_hash(&[&doc.doc_json]),
                        file_path: Some(result_path.to_string_lossy().to_string()),
                        saved: true,
                        reopenable: true,
                        adopted: false,
                        ..Default::default()
                    },
                    message: format!("图层 {layer_id} 此前已回填任务 {job_id}，本次未重复写入。"),
                    external_job_id: Some(job_id),
                    delivery_status: "artifact_verified".to_owned(),
                });
            }
            let before_hashes: Vec<(String, String)> = children
                .iter()
                .map(|n| {
                    (
                        n.get("id")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_owned(),
                        json_object_hash(n),
                    )
                })
                .collect();
            if json_object_hash(&children[pos]) != layer_hash {
                return Err(
                    "版本冲突：目标图层在确认后又被修改，已拦截回填。请重新预览。".to_owned(),
                );
            }
            let asset = design_db::import_asset_file(root, &result_path)?;
            if let Some(obj) = children[pos].as_object_mut() {
                obj.insert("assetId".to_owned(), json!(asset.sha256));
                obj.remove("src");
                obj.insert(
                    "aiSource".to_owned(),
                    json!({ "jobId": job_id, "prompt": ticket.args_payload.get("prompt").and_then(|v| v.as_str()).unwrap_or("") }),
                );
            }
            let now_ms = (now_secs() as u128 * 1000) as u64;
            if let Some(meta) = value.get_mut("metadata").and_then(|m| m.as_object_mut()) {
                meta.insert("updatedAt".to_owned(), json!(now_ms));
                let rev = meta.get("revision").and_then(|v| v.as_u64()).unwrap_or(1);
                meta.insert("revision".to_owned(), json!(rev + 1));
            }
            let mut asset_ids = Vec::new();
            collect_asset_ids_from_value(&value, &mut asset_ids);
            let doc_json =
                serde_json::to_string(&value).map_err(|e| format!("序列化设计工程失败：{e}"))?;
            design_db::save_document(
                root,
                &doc_id,
                &project_id,
                &doc.title,
                doc.schema_version,
                &doc_json,
                &asset_ids,
            )?;
            let _ = design_db::create_snapshot(root, &doc_id, "对话回填重绘", &doc_json);
            let reread = design_db::load_document(root, &doc_id)?
                .ok_or_else(|| "回填后无法重新读到设计工程".to_owned())?;
            let reread_value: Value = serde_json::from_str(&reread.doc_json)
                .map_err(|e| format!("重读设计工程失败：{e}"))?;
            let reread_children = reread_value
                .get("children")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let target = reread_children
                .iter()
                .find(|n| n.get("id").and_then(|v| v.as_str()) == Some(layer_id.as_str()))
                .ok_or_else(|| "回填后找不到目标图层".to_owned())?;
            if target.get("assetId").and_then(|v| v.as_str()) != Some(asset.sha256.as_str()) {
                return Err("回填后重读的图层素材与任务结果不一致，已停止并保留现场".to_owned());
            }
            for (id, hash) in &before_hashes {
                if id == &layer_id {
                    continue;
                }
                let same = reread_children
                    .iter()
                    .find(|n| n.get("id").and_then(|v| v.as_str()) == Some(id.as_str()))
                    .map(|n| &json_object_hash(n) == hash)
                    .unwrap_or(false);
                if !same {
                    return Err(format!("回填后其他图层 {id} 发生变化，已停止并保留现场"));
                }
            }
            let _ = clear_pending_image_job(root, &job_id);
            let (reopened, _) = verify_work_reopenable_impl(root, &project_id, &work_key)?;
            Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    work_key: reopened.work_key,
                    project_id: Some(project_id.clone()),
                    medium: "image-studio".to_owned(),
                    id: reopened.id,
                    title: format!("{} · 结果已回填", reopened.title),
                    target_page: "image".to_owned(),
                    version_token: short_content_hash(&[&reread.doc_json]),
                    file_path: Some(result_path.to_string_lossy().to_string()),
                    saved: true,
                    reopenable: true,
                    adopted: false,
                    ..Default::default()
                },
                message: format!(
                    "已把任务 {job_id} 的结果回填到图层 {layer_id}（已入 CAS，sha256 {}）；其他图层未变，并生成版本快照。",
                    &asset.sha256[..12.min(asset.sha256.len())]
                ),
                external_job_id: Some(job_id),
                delivery_status: "artifact_verified".to_owned(),
            })
        }
        "apply_comic_panel_result" => {
            let app_state =
                app.ok_or_else(|| "生图任务队列（AppState）未就绪，无法回填结果".to_owned())?;
            let get_str = |key: &str| -> Result<String, String> {
                ticket
                    .args_payload
                    .get(key)
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_owned)
                    .ok_or_else(|| format!("回填参数缺少 {key}"))
            };
            let project_id = get_str("projectId")?;
            let work_key = get_str("workKey")?;
            let panel_id = get_str("panelId")?;
            let base_hash = get_str("baseComicHash")?;
            let job_id = get_str("jobId")?;
            let comic_id = work_key.strip_prefix("comic:").unwrap_or("").to_owned();
            let (_status, result_path) = image_job_result(app_state, &job_id)?;
            let result_str = result_path.to_string_lossy().to_string();
            let comic = comic_list(root)
                .get("projects")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|c| serde_json::from_value::<ComicProject>(c.clone()).ok())
                        .find(|c| c.id == comic_id)
                })
                .ok_or_else(|| format!("找不到漫画工程 {comic_id}"))?;
            let panel = comic
                .panels
                .iter()
                .find(|p| p.id == panel_id)
                .ok_or_else(|| format!("找不到分格 {panel_id}"))?;
            if panel.image_path.as_deref() == Some(result_str.as_str()) {
                let (reopened, _) = verify_work_reopenable_impl(root, &project_id, &work_key)?;
                return Ok(WriteToolOutcome {
                    artifact: DialogueArtifactRef {
                        work_key: reopened.work_key,
                        project_id: Some(project_id.clone()),
                        medium: "comic".to_owned(),
                        id: reopened.id,
                        title: format!("{} · 第 {} 格已回填", reopened.title, panel.index),
                        target_page: "comic".to_owned(),
                        version_token: comic_panels_hash(&comic),
                        file_path: Some(result_str),
                        saved: true,
                        reopenable: true,
                        adopted: false,
                    },
                    message: format!(
                        "第 {} 格此前已回填任务 {job_id}，本次未重复写入。",
                        panel.index
                    ),
                    external_job_id: Some(job_id),
                    delivery_status: "artifact_verified".to_owned(),
                });
            }
            if comic_panels_hash(&comic) != base_hash {
                return Err(
                    "版本冲突：漫画工程在任务完成后被修改，已拦截回填。请重新确认该格。".to_owned(),
                );
            }
            let mut next = comic.clone();
            let target = next
                .panels
                .iter_mut()
                .find(|p| p.id == panel_id)
                .ok_or_else(|| "回填时找不到目标分格".to_owned())?;
            target.image_path = Some(result_str.clone());
            comic_save(root, next)?;
            let reread = comic_list(root)
                .get("projects")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|c| serde_json::from_value::<ComicProject>(c.clone()).ok())
                        .find(|c| c.id == comic_id)
                })
                .ok_or_else(|| "回填后无法重新读到漫画工程".to_owned())?;
            let target_after = reread
                .panels
                .iter()
                .find(|p| p.id == panel_id)
                .ok_or_else(|| "回填后找不到目标分格".to_owned())?;
            if target_after.image_path.as_deref() != Some(result_str.as_str()) {
                return Err("回填后重读的分格图片与任务结果不一致，已停止".to_owned());
            }
            for old in &comic.panels {
                if old.id == panel_id {
                    continue;
                }
                let same = reread
                    .panels
                    .iter()
                    .find(|p| p.id == old.id)
                    .map(|p| {
                        p.image_path == old.image_path
                            && p.dialogue == old.dialogue
                            && p.prompt == old.prompt
                    })
                    .unwrap_or(false);
                if !same {
                    return Err(format!(
                        "回填后其他分格 {} 发生变化，已停止并保留现场",
                        old.id
                    ));
                }
            }
            let _ = clear_pending_image_job(root, &job_id);
            let (reopened, _) = verify_work_reopenable_impl(root, &project_id, &work_key)?;
            Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    work_key: reopened.work_key,
                    project_id: Some(project_id.clone()),
                    medium: "comic".to_owned(),
                    id: reopened.id,
                    title: format!("{} · 第 {} 格已回填", reopened.title, target_after.index),
                    target_page: "comic".to_owned(),
                    version_token: comic_panels_hash(&reread),
                    file_path: Some(result_str),
                    saved: true,
                    reopenable: true,
                    adopted: false,
                },
                message: format!(
                    "已把任务 {job_id} 的结果回填到第 {} 格；其他分格未变，可从漫画工作室重开查看。",
                    target_after.index
                ),
                external_job_id: Some(job_id),
                delivery_status: "artifact_verified".to_owned(),
            })
        }
        "apply_character_image_result" => {
            let app_state =
                app.ok_or_else(|| "生图任务队列（AppState）未就绪，无法回填结果".to_owned())?;
            let get_str = |key: &str| -> Result<String, String> {
                ticket
                    .args_payload
                    .get(key)
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_owned)
                    .ok_or_else(|| format!("回填参数缺少 {key}"))
            };
            let project_id = get_str("projectId")?;
            let work_key = get_str("workKey")?;
            let card_version = get_str("cardVersion")?;
            let job_id = get_str("jobId")?;
            let output_type = get_str("outputType")?;
            let card_id = work_key.strip_prefix("character:").unwrap_or("").to_owned();
            let (_status, result_path) = image_job_result(app_state, &job_id)?;
            let result_str = result_path.to_string_lossy().to_string();
            let mut card = character_list(root)
                .get("items")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|c| serde_json::from_value::<CharacterCard>(c.clone()).ok())
                        .find(|c| c.id == card_id)
                })
                .ok_or_else(|| format!("找不到角色卡 {card_id}"))?;
            let already = match output_type.as_str() {
                "avatar" => card.avatar_path.as_deref() == Some(result_str.as_str()),
                "turnaround" => card.turnaround_path.as_deref() == Some(result_str.as_str()),
                _ => false,
            };
            if already {
                let (reopened, _) = verify_work_reopenable_impl(root, &project_id, &work_key)?;
                return Ok(WriteToolOutcome {
                    artifact: DialogueArtifactRef {
                        work_key: reopened.work_key,
                        project_id: Some(project_id.clone()),
                        medium: "character".to_owned(),
                        id: reopened.id,
                        title: format!("{} · 已回填", reopened.title),
                        target_page: "character".to_owned(),
                        version_token: character_version(&card),
                        file_path: Some(result_str),
                        saved: true,
                        reopenable: true,
                        adopted: false,
                        ..Default::default()
                    },
                    message: format!("角色图像任务 {job_id} 此前已回填，本次未重复写入。"),
                    external_job_id: Some(job_id),
                    delivery_status: "artifact_verified".to_owned(),
                });
            }
            if output_type != "illustration" && character_version(&card) != card_version {
                return Err(
                    "版本冲突：角色设定在任务完成后被修改，已拦截回填。请重新确认。".to_owned(),
                );
            }
            if output_type == "illustration" {
                let asset = design_db::import_asset_file(root, &result_path)?;
                let img = image::open(&result_path).map_err(|e| format!("读不了插画结果：{e}"))?;
                let (w, h) = img.dimensions();
                let doc_id = format!(
                    "doc-chr-{}",
                    &sha256_hex(&format!("{card_id}|{job_id}"))[..12]
                );
                let doc = json!({
                    "schemaVersion": 1,
                    "id": doc_id,
                    "projectId": project_id,
                    "title": format!("{} · 全身插画", card.name),
                    "canvas": { "width": w, "height": h, "unit": "px", "background": "#FFFFFF", "colorSpace": "sRGB" },
                    "children": [{
                        "id": format!("node-{}", &asset.sha256[..10]),
                        "name": "角色插画",
                        "type": "image",
                        "visible": true,
                        "locked": false,
                        "opacity": 1,
                        "blendMode": "normal",
                        "transform": { "x": 0, "y": 0, "width": w, "height": h, "rotation": 0 },
                        "assetId": asset.sha256,
                        "aiSource": { "jobId": job_id, "prompt": ticket.args_payload.get("prompt").and_then(|v| v.as_str()).unwrap_or("") }
                    }],
                    "metadata": { "createdAt": now_secs() * 1000, "updatedAt": now_secs() * 1000, "revision": 1 },
                    "source": { "workKey": work_key, "version": card_version }
                });
                design_db::save_document(
                    root,
                    &doc_id,
                    &project_id,
                    &format!("{} · 全身插画", card.name),
                    1,
                    &serde_json::to_string(&doc).unwrap(),
                    &[asset.sha256.clone()],
                )?;
                let _ = design_db::set_work_link(
                    root,
                    &format!("image-studio:{doc_id}"),
                    Some(&project_id),
                    "image-studio",
                );
                let _ = clear_pending_image_job(root, &job_id);
                let (reopened, _) = verify_work_reopenable_impl(root, &project_id, &work_key)?;
                return Ok(WriteToolOutcome {
                    artifact: DialogueArtifactRef {
                        work_key: format!("image-studio:{doc_id}"),
                        project_id: Some(project_id.clone()),
                        medium: "image-studio".to_owned(),
                        id: doc_id.clone(),
                        title: format!("{} · 全身插画", card.name),
                        target_page: "image".to_owned(),
                        version_token: short_content_hash(&[&asset.sha256]),
                        file_path: Some(result_str),
                        saved: true,
                        reopenable: true,
                        adopted: false,
                        ..Default::default()
                    },
                    message: format!(
                        "已把任务 {job_id} 的插画结果生成为可编辑图像工程《{} · 全身插画》，并记录来源角色 {}。角色卡设定未变。",
                        card.name, work_key
                    ),
                    external_job_id: Some(job_id),
                    delivery_status: "artifact_verified".to_owned(),
                });
            }
            let before = serde_json::to_value(&card).unwrap_or(Value::Null);
            match output_type.as_str() {
                "avatar" => card.avatar_path = Some(result_str.clone()),
                "turnaround" => card.turnaround_path = Some(result_str.clone()),
                _ => {}
            }
            character_save(root, card.clone())?;
            let reread = character_list(root)
                .get("items")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|c| serde_json::from_value::<CharacterCard>(c.clone()).ok())
                        .find(|c| c.id == card_id)
                })
                .ok_or_else(|| "回填后无法重新读到角色卡".to_owned())?;
            let after = serde_json::to_value(&reread).unwrap_or(Value::Null);
            let mut before_obj = before.as_object().cloned().unwrap_or_default();
            let mut after_obj = after.as_object().cloned().unwrap_or_default();
            before_obj.remove("avatarPath");
            before_obj.remove("turnaroundPath");
            before_obj.remove("updatedAt");
            after_obj.remove("avatarPath");
            after_obj.remove("turnaroundPath");
            after_obj.remove("updatedAt");
            if Value::Object(before_obj) != Value::Object(after_obj) {
                return Err("回填后角色其他设定发生变化，已停止并保留现场".to_owned());
            }
            let _ = clear_pending_image_job(root, &job_id);
            let (reopened, _) = verify_work_reopenable_impl(root, &project_id, &work_key)?;
            Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    work_key: reopened.work_key,
                    project_id: Some(project_id.clone()),
                    medium: "character".to_owned(),
                    id: reopened.id,
                    title: format!("{} · 图像已回填", reopened.title),
                    target_page: "character".to_owned(),
                    version_token: character_version(&reread),
                    file_path: Some(result_str),
                    saved: true,
                    reopenable: true,
                    adopted: false,
                    ..Default::default()
                },
                message: format!(
                    "已把任务 {job_id} 的结果回填为角色《{}》的{}；其他设定未变，可从角色工作室重开查看。{}",
                    reread.name,
                    match output_type.as_str() {
                        "avatar" => "头像",
                        "turnaround" => "三视图",
                        _ => "图像",
                    },
                    if output_type == "turnaround" {
                        "本产物为单张三视图 sheet，未拆分独立角度；请按画面确认正面/侧面/背面是否齐全。"
                    } else {
                        ""
                    }
                ),
                external_job_id: Some(job_id),
                delivery_status: "artifact_verified".to_owned(),
            })
        }
        "edit_design_image_region" => {
            let app_state = app
                .ok_or_else(|| "生图任务队列（AppState）未就绪，无法提交局部重绘任务".to_owned())?;
            let get_str = |key: &str| -> Result<String, String> {
                ticket
                    .args_payload
                    .get(key)
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_owned)
                    .ok_or_else(|| format!("局部重绘参数缺少 {key}"))
            };
            let project_id = get_str("projectId")?;
            let work_key = get_str("workKey")?;
            let layer_id = get_str("layerId")?;
            let layer_hash = get_str("layerHash")?;
            let mask_path = get_str("maskPath")?;
            let prompt = get_str("prompt")?;
            let ratio = get_str("ratio")?;
            let long_edge = ticket
                .args_payload
                .get("longEdge")
                .and_then(|v| v.as_u64())
                .unwrap_or(1024) as u32;
            let doc_id = work_key
                .strip_prefix("image-studio:")
                .unwrap_or("")
                .to_owned();
            if doc_id.is_empty() {
                return Err("目标作品不是设计工程".to_owned());
            }
            {
                let rstore: DialogueRunStore = read_json_or(&runs_path(root));
                if let Some(existing_run) = rstore.runs.iter().find(|r| r.run_id == ticket.run_id) {
                    if let Some(ref existing_job_id) = existing_run.external_job_id {
                        return Err(format!(
                            "幂等拦截：运行记录 {} 已存在外部任务 {}，禁止重复提交。",
                            ticket.run_id, existing_job_id
                        ));
                    }
                }
            }
            let doc = design_db::load_document(root, &doc_id)?
                .ok_or_else(|| format!("找不到设计工程 {doc_id}"))?;
            let value: Value = serde_json::from_str(&doc.doc_json)
                .map_err(|e| format!("设计工程 docJson 无法解析：{e}"))?;
            let layer = value
                .get("children")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .find(|n| n.get("id").and_then(|v| v.as_str()) == Some(layer_id.as_str()))
                })
                .cloned()
                .ok_or_else(|| format!("找不到图层 {layer_id}"))?;
            if layer.get("type").and_then(|v| v.as_str()) != Some("image") {
                return Err("只有图片图层可以局部重绘".to_owned());
            }
            if json_object_hash(&layer) != layer_hash {
                return Err("版本冲突：图层在确认前被修改，已拦截。请重新框选并预览。".to_owned());
            }
            let source_path = design_asset_path(root, &layer)
                .ok_or_else(|| "图层引用的源图缺失，无法局部重绘".to_owned())?;
            let root_canon = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
            let mask_canon = PathBuf::from(&mask_path)
                .canonicalize()
                .map_err(|_| format!("蒙版文件不存在：{mask_path}"))?;
            if !mask_canon.starts_with(&root_canon) {
                return Err("蒙版文件必须位于本机云章数据目录内".to_owned());
            }
            let mask_img = image::open(&mask_canon).map_err(|e| format!("读不了蒙版图片：{e}"))?;
            let src_img = image::open(&source_path).map_err(|e| format!("读不了源图片：{e}"))?;
            if mask_img.dimensions() != src_img.dimensions() {
                return Err(format!(
                    "蒙版尺寸 {}×{} 与源图 {}×{} 不一致，请重新导出蒙版",
                    mask_img.dimensions().0,
                    mask_img.dimensions().1,
                    src_img.dimensions().0,
                    src_img.dimensions().1
                ));
            }
            let mask_rgba = mask_img.to_rgba8();
            let total = (mask_rgba.width() as u64 * mask_rgba.height() as u64).max(1);
            let white = mask_rgba
                .pixels()
                .filter(|p| p[0] > 127 && p[1] > 127 && p[2] > 127)
                .count() as u64;
            let repaint_ratio = white as f64 / total as f64;
            if repaint_ratio <= 0.0001 || repaint_ratio >= 0.9999 {
                return Err(
                    "蒙版可重绘区域接近全黑或全白，已拦截；请明确框选要修改的区域".to_owned(),
                );
            }
            let batch = crate::submit_job_of(
                app_state,
                crate::SubmitPayload {
                    prompt: prompt.clone(),
                    ratio,
                    long_edge,
                    count: 1,
                    source_image: Some(source_path.to_string_lossy().to_string()),
                    source_images: None,
                    mask_image: Some(mask_canon.to_string_lossy().to_string()),
                    negative_prompt: None,
                    provider_id: None,
                },
            )?;
            let primary_job_id = batch
                .ids
                .first()
                .cloned()
                .ok_or_else(|| format!("局部重绘任务入队失败：{}", batch.message))?;
            let _ = clear_canvas_selection(root, &ticket.thread_id);
            let binding_error = record_pending_image_job(
                root,
                &primary_job_id,
                json!({
                    "kind": "design-layer",
                    "threadId": ticket.thread_id,
                    "runId": ticket.run_id,
                    "projectId": project_id,
                    "workKey": work_key,
                    "targetId": layer_id,
                    "baseHash": layer_hash,
                    "prompt": prompt,
                    "createdAt": now_secs(),
                }),
            )
            .err();
            let layer_name = layer
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("图片图层");
            Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    work_key: work_key.clone(),
                    project_id: Some(project_id.clone()),
                    medium: "image-studio".to_owned(),
                    id: doc.id.clone(),
                    title: format!("{} · 局部重绘 {}", doc.title, primary_job_id),
                    target_page: "image".to_owned(),
                    version_token: short_content_hash(&[&doc.doc_json]),
                    saved: false,
                    reopenable: false,
                    adopted: false,
                    ..Default::default()
                },
                message: append_pending_image_binding_warning(
                    format!(
                        "已提交局部重绘到生图 Worker 队列（图层「{layer_name}」，蒙版 {}×{}，白色重绘区域 {:.1}%，主任务 ID：{primary_job_id}）。当前仅代表任务已创建；其他图层与未编辑区域未改动。",
                        src_img.dimensions().0,
                        src_img.dimensions().1,
                        repaint_ratio * 100.0
                    ),
                    &primary_job_id,
                    binding_error,
                ),
                external_job_id: Some(primary_job_id),
                delivery_status: "task_created".to_owned(),
            })
        }
        "export_design_png" => {
            let get_str = |key: &str| -> Result<String, String> {
                ticket
                    .args_payload
                    .get(key)
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_owned)
                    .ok_or_else(|| format!("导出参数缺少 {key}"))
            };
            let project_id = get_str("projectId")?;
            let work_key = get_str("workKey")?;
            let doc_hash = get_str("docHash")?;
            let doc_id = work_key
                .strip_prefix("image-studio:")
                .unwrap_or("")
                .to_owned();
            if doc_id.is_empty() {
                return Err("目标作品不是设计工程".to_owned());
            }
            let doc = design_db::load_document(root, &doc_id)?
                .ok_or_else(|| format!("找不到设计工程 {doc_id}"))?;
            if short_content_hash(&[&doc.doc_json]) != doc_hash {
                return Err("版本冲突：设计工程在确认前被修改，已拦截导出。请重新预览。".to_owned());
            }
            let dir = root.join("design-exports");
            std::fs::create_dir_all(&dir).map_err(|e| format!("创建导出目录失败：{e}"))?;
            let out_path = dir.join(format!(
                "{doc_id}-{}.png",
                &doc_hash[..8.min(doc_hash.len())]
            ));
            let (width, height, warnings) = render_design_png(root, &doc, &out_path)?;
            let warning_note = if warnings.is_empty() {
                String::new()
            } else {
                format!(" 注意：{}。", warnings.join("；"))
            };
            let size = std::fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0);
            if size == 0 {
                return Err("导出完成但没有可读取的 PNG 文件".to_owned());
            }
            let (reopened, _) = verify_work_reopenable_impl(root, &project_id, &work_key)?;
            Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    work_key: reopened.work_key,
                    project_id: Some(project_id.clone()),
                    medium: "image-studio".to_owned(),
                    id: reopened.id,
                    title: format!("{} · PNG", reopened.title),
                    target_page: "image".to_owned(),
                    version_token: doc_hash,
                    file_path: Some(out_path.to_string_lossy().to_string()),
                    saved: true,
                    reopenable: true,
                    adopted: false,
                },
                message: format!(
                    "已按确认版本导出 PNG：{}（{width}×{height}，{size} 字节），工程仍可重新打开。{warning_note}",
                    out_path.display()
                ),
                external_job_id: None,
                delivery_status: "artifact_verified".to_owned(),
            })
        }
        "create_design_snapshot" => {
            let doc_id = ticket
                .work_key
                .strip_prefix("image-studio:")
                .unwrap_or(&ticket.work_key);
            let doc = design_db::load_document(root, doc_id)?
                .ok_or_else(|| format!("找不到设计工程 {doc_id}"))?;
            let label = ticket
                .args_payload
                .get("label")
                .and_then(|v| v.as_str())
                .unwrap_or("对话创建快照")
                .trim()
                .to_owned();
            let ver = design_db::create_snapshot(root, doc_id, &label, &doc.doc_json)?;
            let (reopened, _) =
                verify_work_reopenable_impl(root, &ticket.project_id, &ticket.work_key)?;
            Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    work_key: reopened.work_key,
                    project_id: Some(ticket.project_id.clone()),
                    medium: "image-studio".to_owned(),
                    id: reopened.id,
                    title: format!("{} · 快照 {}", reopened.title, ver.label),
                    target_page: "image".to_owned(),
                    version_token: reopened.version_token,
                    saved: true,
                    reopenable: true,
                    file_path: None,
                    adopted: false,
                },
                message: format!(
                    "已为设计工程创建版本快照「{}」，并已核验可重新打开。",
                    label
                ),
                external_job_id: None,
                delivery_status: "artifact_verified".to_owned(),
            })
        }
        "create_comic_from_character" => {
            let get_str = |key: &str| -> Result<String, String> {
                ticket
                    .args_payload
                    .get(key)
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_owned)
                    .ok_or_else(|| format!("交接参数缺少 {key}"))
            };
            let project_id = get_str("projectId")?;
            let character_id = get_str("characterId")?;
            let comic_id = get_str("comicId")?;
            let title = get_str("title")?;
            let source_version = get_str("sourceVersion")?;
            if !comic_id.starts_with("cmc-") {
                return Err("漫画 ID 不合法，已拦截写入".to_owned());
            }
            let work_key = format!("character:{character_id}");
            let _ = verify_work_reopenable_impl(root, &project_id, &work_key)?;
            let card = character_list(root)
                .get("items")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|c| serde_json::from_value::<CharacterCard>(c.clone()).ok())
                        .find(|c| c.id == character_id)
                })
                .ok_or_else(|| "来源角色卡已不存在".to_owned())?;
            if character_version(&card) != source_version {
                return Err("版本冲突：角色卡在确认前被修改，已拦截。请重新发起改编。".to_owned());
            }
            if let Some(existing) = comic_list(root)
                .get("projects")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|v| serde_json::from_value::<ComicProject>(v.clone()).ok())
                        .find(|c| c.id == comic_id)
                })
            {
                if existing.source_work_key.as_deref() == Some(work_key.as_str())
                    && existing.source_version.as_deref() == Some(source_version.as_str())
                {
                    let link_res = crate::design_db::set_work_link(
                        root,
                        &format!("comic:{comic_id}"),
                        Some(&project_id),
                        "comic",
                    );
                    let (reopened, _) = verify_work_reopenable_impl(
                        root,
                        &project_id,
                        &format!("comic:{comic_id}"),
                    )?;
                    return Ok(WriteToolOutcome {
                        artifact: DialogueArtifactRef {
                            work_key: reopened.work_key,
                            project_id: Some(project_id.clone()),
                            medium: "comic".to_owned(),
                            id: reopened.id,
                            title: reopened.title,
                            target_page: "comic".to_owned(),
                            version_token: reopened.version_token,
                            file_path: None,
                            saved: true,
                            reopenable: true,
                            adopted: false,
                        },
                        message: if link_res.is_ok() {
                            "这份角色漫画草稿此前已写入，本次确认未重复创建。".to_owned()
                        } else {
                            "这份角色漫画草稿此前已写入，但项目关联失败；可重新确认补齐。"
                                .to_owned()
                        },
                        external_job_id: None,
                        delivery_status: "artifact_verified".to_owned(),
                    });
                }
                return Err("漫画 ID 已被另一份内容占用，已拦截覆盖".to_owned());
            }
            let description = [
                card.role.trim(),
                card.personality.trim(),
                card.outfit_notes.trim(),
                card.style_prompt.trim(),
            ]
            .into_iter()
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join("；");
            let comic = ComicProject {
                id: comic_id.clone(),
                title: title.clone(),
                style: "角色设定漫画草稿".to_owned(),
                updated_at: now_secs(),
                panels: vec![ComicPanel {
                    id: String::new(),
                    index: 1,
                    shot: format!("{} · 角色登场", card.name),
                    description: if description.is_empty() {
                        card.name.clone()
                    } else {
                        description
                    },
                    dialogue: card.catchphrase.clone(),
                    prompt: format!("{}，{}", card.name, card.style_prompt.trim()),
                    image_path: card.avatar_path.clone(),
                }],
                source_work_key: Some(work_key.clone()),
                source_version: Some(source_version.clone()),
                bound_character_id: Some(card.id.clone()),
            };
            comic_save(root, comic)?;
            let link_res = crate::design_db::set_work_link(
                root,
                &format!("comic:{comic_id}"),
                Some(&project_id),
                "comic",
            );
            let (reopened, _) =
                verify_work_reopenable_impl(root, &project_id, &format!("comic:{comic_id}"))?;
            return Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    work_key: reopened.work_key,
                    project_id: Some(project_id.clone()),
                    medium: "comic".to_owned(),
                    id: reopened.id,
                    title: reopened.title,
                    target_page: "comic".to_owned(),
                    version_token: reopened.version_token,
                    file_path: None,
                    saved: true,
                    reopenable: true,
                    adopted: false,
                },
                message: if link_res.is_ok() {
                    format!(
                        "已从角色卡《{}》生成漫画草稿《{}》，来源版本已记录，可从漫画工作室继续编辑。",
                        card.name, title
                    )
                } else {
                    format!(
                        "已生成角色漫画草稿《{}》，但项目关联失败；可在漫画工作室重新归档。",
                        title
                    )
                },
                external_job_id: None,
                delivery_status: "artifact_verified".to_owned(),
            });
        }
        "create_comic_from_novel" => {
            let get_str = |key: &str| -> Result<String, String> {
                ticket
                    .args_payload
                    .get(key)
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_owned)
                    .ok_or_else(|| format!("交接参数缺少 {key}"))
            };
            let project_id = get_str("projectId")?;
            let novel_id = get_str("novelId")?;
            let chapter_id = get_str("chapterId")?;
            let comic_id = get_str("comicId")?;
            let title = get_str("title")?;
            let source_hash = get_str("sourceHash")?;
            if !comic_id.starts_with("cmc-") {
                return Err("漫画 ID 不合法，已拦截写入".to_owned());
            }
            let work_key = format!("novel:{novel_id}");
            let _ = verify_work_reopenable_impl(root, &project_id, &work_key)?;
            let book = novel_list(root)
                .get("books")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|v| serde_json::from_value::<NovelBook>(v.clone()).ok())
                        .find(|b| b.id == novel_id)
                })
                .ok_or_else(|| "来源小说已不存在".to_owned())?;
            let chapter = book
                .chapters
                .iter()
                .find(|c| c.id == chapter_id)
                .ok_or_else(|| "来源章节已不存在".to_owned())?;
            if short_content_hash(&[&chapter.content]) != source_hash {
                return Err("版本冲突：来源章节在确认前被修改，已拦截。请重新发起改编。".to_owned());
            }
            // 幂等：同一漫画 id 已存在且来源一致 → 视为已写入。
            if let Some(existing) = comic_list(root)
                .get("projects")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|v| serde_json::from_value::<ComicProject>(v.clone()).ok())
                        .find(|c| c.id == comic_id)
                })
            {
                if existing.source_work_key.as_deref() == Some(work_key.as_str())
                    && existing.source_version.as_deref() == Some(source_hash.as_str())
                {
                    let link_res = crate::design_db::set_work_link(
                        root,
                        &format!("comic:{comic_id}"),
                        Some(&project_id),
                        "comic",
                    );
                    let (reopened, _) = verify_work_reopenable_impl(
                        root,
                        &project_id,
                        &format!("comic:{comic_id}"),
                    )?;
                    return Ok(WriteToolOutcome {
                        artifact: DialogueArtifactRef {
                            work_key: reopened.work_key,
                            project_id: Some(project_id.clone()),
                            medium: "comic".to_owned(),
                            id: reopened.id,
                            title: reopened.title,
                            target_page: "comic".to_owned(),
                            version_token: reopened.version_token,
                            file_path: None,
                            saved: true,
                            reopenable: true,
                            adopted: false,
                        },
                        message: if link_res.is_ok() {
                            "这份漫画草稿此前已写入，本次确认未重复创建。".to_owned()
                        } else {
                            "这份漫画草稿此前已写入，但项目关联失败；可重新确认补齐。".to_owned()
                        },
                        external_job_id: None,
                        delivery_status: "artifact_verified".to_owned(),
                    });
                }
                return Err("漫画 ID 已被另一份内容占用，已拦截覆盖".to_owned());
            }
            // 按段落拆格，最多 6 格；没有段落时退回章节大纲/标题。
            let mut blocks: Vec<String> = chapter
                .content
                .split('\n')
                .flat_map(|line| line.split("\n\n"))
                .map(str::trim)
                .filter(|line| !line.is_empty())
                .map(|line| line.chars().take(300).collect::<String>())
                .take(6)
                .collect();
            if blocks.is_empty() {
                let fallback = if chapter.outline.trim().is_empty() {
                    chapter.title.clone()
                } else {
                    chapter.outline.chars().take(300).collect::<String>()
                };
                blocks.push(fallback);
            }
            let panels: Vec<ComicPanel> = blocks
                .iter()
                .enumerate()
                .map(|(i, block)| ComicPanel {
                    id: String::new(),
                    index: i + 1,
                    shot: format!("第 {} 格 · 对话改编", i + 1),
                    description: block.clone(),
                    dialogue: String::new(),
                    prompt: block.clone(),
                    image_path: None,
                })
                .collect();
            let comic = ComicProject {
                id: comic_id.clone(),
                title: title.clone(),
                style: "对话改编草稿".to_owned(),
                updated_at: now_secs(),
                panels,
                source_work_key: Some(work_key.clone()),
                source_version: Some(source_hash.clone()),
                bound_character_id: None,
            };
            comic_save(root, comic)?;
            let link_res = crate::design_db::set_work_link(
                root,
                &format!("comic:{comic_id}"),
                Some(&project_id),
                "comic",
            );
            let (reopened, _) =
                verify_work_reopenable_impl(root, &project_id, &format!("comic:{comic_id}"))?;
            return Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    work_key: reopened.work_key,
                    project_id: Some(project_id.clone()),
                    medium: "comic".to_owned(),
                    id: reopened.id,
                    title: reopened.title,
                    target_page: "comic".to_owned(),
                    version_token: reopened.version_token,
                    file_path: None,
                    saved: true,
                    reopenable: true,
                    adopted: false,
                },
                message: if link_res.is_ok() {
                    format!(
                        "已从《{}》{} 生成漫画草稿《{}》，来源版本已记录，可从漫画工作室继续编辑。",
                        book.title, chapter.title, title
                    )
                } else {
                    format!(
                        "已生成漫画草稿《{}》，但项目关联失败；可在漫画工作室重新归档。",
                        title
                    )
                },
                external_job_id: None,
                delivery_status: "artifact_verified".to_owned(),
            });
        }
        "confirm_project_memory" => {
            let get_str = |key: &str| -> Result<String, String> {
                ticket
                    .args_payload
                    .get(key)
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_owned)
                    .ok_or_else(|| format!("记忆参数缺少 {key}"))
            };
            let project_id = get_str("projectId")?;
            let scope = get_str("scope").unwrap_or_else(|_| "project_fact".to_owned());
            let category = ticket
                .args_payload
                .get("category")
                .and_then(|v| v.as_str())
                .unwrap_or("general")
                .to_owned();
            let content = get_str("content")?;
            if !load_projects_from_disk(root)
                .iter()
                .any(|p| p.project_id == project_id)
            {
                return Err("目标项目不存在，已拦截写入".to_owned());
            }
            let res = dialogue_memory_confirm(root, &project_id, &scope, &category, &content)?;
            let memory = res
                .get("memories")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .find(|m| {
                            m.get("content").and_then(|v| v.as_str()) == Some(content.as_str())
                        })
                        .cloned()
                })
                .ok_or_else(|| "写入后无法从项目记忆重新读到这条内容".to_owned())?;
            let memory_id = memory
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_owned();
            if memory_id.is_empty() {
                return Err("写入后项目记忆缺少 id，已停止并保留现场".to_owned());
            }
            let version = short_content_hash(&[&content]);
            return Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    id: memory_id.clone(),
                    work_key: format!("memory:{memory_id}"),
                    medium: "memory".to_owned(),
                    title: format!("项目记忆：{}", content.chars().take(40).collect::<String>()),
                    project_id: Some(project_id.clone()),
                    target_page: "dialogue".to_owned(),
                    version_token: version,
                    file_path: None,
                    saved: true,
                    reopenable: false,
                    adopted: false,
                },
                message: format!(
                    "已保存项目记忆 {memory_id}（作者确认，作用域 {scope}）。可在项目记忆里查看或删除。"
                ),
                external_job_id: None,
                delivery_status: "artifact_saved".to_owned(),
            });
        }
        "forget_project_memory" => {
            let get_str = |key: &str| -> Result<String, String> {
                ticket
                    .args_payload
                    .get(key)
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_owned)
                    .ok_or_else(|| format!("记忆参数缺少 {key}"))
            };
            let project_id = get_str("projectId")?;
            let memory_id = get_str("memoryId")?;
            let mems = dialogue_memory_list(root, Some(&project_id))?;
            let exists = mems
                .get("memories")
                .and_then(|v| v.as_array())
                .map(|a| {
                    a.iter()
                        .any(|m| m.get("id").and_then(|v| v.as_str()) == Some(memory_id.as_str()))
                })
                .unwrap_or(false);
            if !exists {
                return Err(format!("当前项目找不到记忆 {memory_id}，未执行删除"));
            }
            dialogue_memory_forget(root, &memory_id)?;
            let still = dialogue_memory_list(root, Some(&project_id))?
                .get("memories")
                .and_then(|v| v.as_array())
                .map(|a| {
                    a.iter()
                        .any(|m| m.get("id").and_then(|v| v.as_str()) == Some(memory_id.as_str()))
                })
                .unwrap_or(false);
            if still {
                return Err("删除后重读仍能看到这条记忆，已停止并保留现场".to_owned());
            }
            return Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    id: memory_id.clone(),
                    work_key: format!("memory:{memory_id}"),
                    medium: "memory".to_owned(),
                    title: format!("已删除项目记忆 {memory_id}"),
                    project_id: Some(project_id.clone()),
                    target_page: "dialogue".to_owned(),
                    version_token: short_content_hash(&[&memory_id]),
                    file_path: None,
                    saved: true,
                    reopenable: false,
                    adopted: false,
                },
                message: format!("已删除项目记忆 {memory_id}，其他记忆与作品未改动。"),
                external_job_id: None,
                delivery_status: "artifact_saved".to_owned(),
            });
        }
        "render_drawing_animation" => {
            let project_id = ticket
                .args_payload
                .get("projectId")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_owned();
            let work_key = ticket
                .args_payload
                .get("workKey")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_owned();
            let drawing_id = work_key.strip_prefix("drawing:").unwrap_or("").to_owned();
            if project_id.is_empty() || drawing_id.is_empty() {
                return Err("导出参数缺少项目或绘制工程".to_owned());
            }
            let (_, detail) = verify_work_reopenable_impl(root, &project_id, &work_key)?;
            let project = crate::drawing_anim::load_project(root, &drawing_id)?;
            let width = project
                .get("canvas")
                .and_then(|c| c.get("width"))
                .and_then(|v| v.as_u64())
                .unwrap_or(0) as u32;
            let height = project
                .get("canvas")
                .and_then(|c| c.get("height"))
                .and_then(|v| v.as_u64())
                .unwrap_or(0) as u32;
            let duration = ticket
                .args_payload
                .get("durationSec")
                .and_then(|v| v.as_f64())
                .or_else(|| {
                    project
                        .get("params")
                        .and_then(|p| p.get("durationSec"))
                        .and_then(|v| v.as_f64())
                })
                .unwrap_or(6.0);
            let fps = ticket
                .args_payload
                .get("fps")
                .and_then(|v| v.as_u64())
                .or_else(|| {
                    project
                        .get("params")
                        .and_then(|p| p.get("fps"))
                        .and_then(|v| v.as_u64())
                })
                .unwrap_or(24) as u32;
            let strokes: Vec<crate::drawing_anim::BrushStroke> = project
                .get("strokes")
                .cloned()
                .map(serde_json::from_value)
                .transpose()
                .map_err(|e| format!("工程笔触格式无效：{e}"))?
                .unwrap_or_default();
            let request = crate::drawing_anim::DrawingRenderRequest {
                width,
                height,
                duration_sec: duration,
                fps,
                background: project
                    .get("background")
                    .and_then(|v| v.as_str())
                    .map(str::to_owned),
                strokes,
            };
            let rendered = crate::drawing_anim::render(root, &request, None)?;
            let out_path = rendered
                .get("path")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_owned();
            let size = std::fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0);
            if out_path.is_empty() || size == 0 {
                return Err("渲染完成但没有可读取的成片文件".to_owned());
            }
            // 把成片记回工程版本；工程保存失败时保留已生成文件并如实说明。
            let source_path = project
                .get("source")
                .and_then(|s| s.get("path"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_owned();
            let mut updated = project.clone();
            let revisions = updated.get_mut("revisions").and_then(|v| v.as_array_mut());
            let at = now_secs();
            if let Some(revisions) = revisions {
                revisions.push(json!({
                    "at": at,
                    "durationSec": duration,
                    "outputPath": out_path.clone(),
                    "sourcePath": source_path,
                }));
            } else {
                if let Some(obj) = updated.as_object_mut() {
                    obj.insert(
                        "revisions".to_owned(),
                        json!([{
                        "at": at,
                        "durationSec": duration,
                        "outputPath": out_path.clone(),
                        "sourcePath": source_path,
                        }]),
                    );
                }
            }
            if let Some(obj) = updated.as_object_mut() {
                obj.insert("updatedAt".to_owned(), json!(at));
            }
            let save_res = crate::drawing_anim::save_project(root, &updated);
            let linked = save_res.is_ok();
            let version = short_content_hash(&[&out_path, &at.to_string()]);
            return Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    id: drawing_id.clone(),
                    work_key: work_key.clone(),
                    medium: "drawing".to_owned(),
                    title: format!(
                        "{} · 导出成片",
                        project
                            .get("title")
                            .and_then(|v| v.as_str())
                            .unwrap_or("绘制动画工程")
                    ),
                    project_id: Some(project_id.clone()),
                    target_page: "drawing".to_owned(),
                    version_token: version,
                    file_path: Some(out_path.clone()),
                    saved: true,
                    reopenable: true,
                    adopted: false,
                },
                message: if linked {
                    format!(
                        "已渲染绘制动画并记回工程版本：{out_path}（{} 字节，{}）。",
                        size,
                        detail
                            .get("strokeCount")
                            .and_then(|v| v.as_u64())
                            .unwrap_or(0)
                    )
                } else {
                    format!(
                        "已渲染绘制动画并保留文件 {out_path}，但记回工程版本失败；可重试导出补齐关联。"
                    )
                },
                external_job_id: None,
                delivery_status: "artifact_verified".to_owned(),
            });
        }
        "create_character_card" => {
            let get_str = |key: &str| -> Result<String, String> {
                ticket
                    .args_payload
                    .get(key)
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_owned)
                    .ok_or_else(|| format!("角色参数缺少 {key}"))
            };
            let project_id = get_str("projectId")?;
            let character_id = get_str("characterId")?;
            if !character_id.starts_with("chr-") {
                return Err("角色 ID 不合法，已拦截写入".to_owned());
            }
            let name = get_str("name")?;
            if name.chars().count() > 40 {
                return Err("角色名过长（上限 40 字）".to_owned());
            }
            let role = get_str("role")?;
            let personality = get_str("personality")?;
            let tags: Vec<String> = ticket
                .args_payload
                .get("tags")
                .and_then(|v| v.as_array())
                .map(|a| {
                    a.iter()
                        .filter_map(|x| x.as_str().map(str::to_owned))
                        .collect()
                })
                .unwrap_or_else(|| vec!["对话创建".to_owned()]);
            if !load_projects_from_disk(root)
                .iter()
                .any(|p| p.project_id == project_id)
            {
                return Err("目标项目不存在，已拦截写入".to_owned());
            }
            // 幂等：同一 character id 已存在且内容一致 → 视为已写入，只补项目关联。
            let existing = character_list(root)
                .get("items")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|c| serde_json::from_value::<CharacterCard>(c.clone()).ok())
                        .find(|c| c.id == character_id)
                });
            if let Some(card) = existing {
                if card.name != name || card.role != role || card.personality != personality {
                    return Err("角色 ID 已被另一份内容占用，已拦截覆盖".to_owned());
                }
                let work_key = format!("character:{character_id}");
                let link_res = crate::design_db::set_work_link(
                    root,
                    &work_key,
                    Some(&project_id),
                    "character",
                );
                let (reopened, _) = verify_work_reopenable_impl(root, &project_id, &work_key)?;
                return Ok(WriteToolOutcome {
                    artifact: DialogueArtifactRef {
                        work_key: reopened.work_key,
                        project_id: Some(project_id.clone()),
                        medium: "character".to_owned(),
                        id: reopened.id,
                        title: reopened.title,
                        target_page: "character".to_owned(),
                        version_token: reopened.version_token,
                        saved: true,
                        reopenable: true,
                        file_path: None,
                        adopted: false,
                    },
                    message: if link_res.is_ok() {
                        format!("角色卡《{name}》此前已写入，本次确认未重复创建。")
                    } else {
                        format!("角色卡《{name}》此前已写入，但项目关联失败；可在角色页重新关联。")
                    },
                    external_job_id: None,
                    delivery_status: "artifact_verified".to_owned(),
                });
            }
            let card = CharacterCard {
                id: character_id.clone(),
                name: name.clone(),
                role: role.clone(),
                archetype: String::new(),
                personality: personality.clone(),
                backstory: String::new(),
                catchphrase: String::new(),
                voice_id: String::new(),
                avatar_path: None,
                turnaround_path: None,
                outfit_notes: String::new(),
                style_prompt: String::new(),
                tags,
                updated_at: now_secs(),
            };
            character_save(root, card)?;
            let work_key = format!("character:{character_id}");
            let link_res =
                crate::design_db::set_work_link(root, &work_key, Some(&project_id), "character");
            // 角色卡本身已写入；用角色存储重读核验，项目关联失败时如实说明。
            let reread = character_list(root)
                .get("items")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|c| serde_json::from_value::<CharacterCard>(c.clone()).ok())
                        .find(|c| c.id == character_id)
                })
                .ok_or_else(|| "写入后无法从角色存储重新读到角色卡".to_owned())?;
            if reread.name != name || reread.role != role || reread.personality != personality {
                return Err("写入后重读的角色内容与确认内容不一致，已停止并保留现场".to_owned());
            }
            let version = short_content_hash(&[&reread.name, &reread.role, &reread.personality]);
            let artifact = DialogueArtifactRef {
                id: reread.id.clone(),
                work_key: work_key.clone(),
                medium: "character".to_owned(),
                title: format!("角色卡《{}》", reread.name),
                project_id: Some(project_id.clone()),
                target_page: "character".to_owned(),
                version_token: version,
                file_path: None,
                saved: true,
                reopenable: true,
                adopted: false,
            };
            return Ok(WriteToolOutcome {
                artifact,
                message: if link_res.is_ok() {
                    format!("已新建角色卡《{name}》并归档到项目，可从角色页打开继续补充。")
                } else {
                    format!(
                        "已新建角色卡《{name}》，但项目关联失败；角色卡仍在角色页，可手动归档或在再次确认时补齐。"
                    )
                },
                external_job_id: None,
                delivery_status: "artifact_verified".to_owned(),
            });
        }
        "update_character_card_draft" => {
            let char_id = ticket
                .work_key
                .strip_prefix("character:")
                .unwrap_or(&ticket.work_key);
            let chars_val = character_list(root);
            let mut card = chars_val
                .get("items")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|c| serde_json::from_value::<CharacterCard>(c.clone()).ok())
                        .find(|c| c.id == char_id)
                })
                .ok_or_else(|| format!("找不到角色卡 {char_id}"))?;
            let note = ticket
                .args_payload
                .get("note")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            if card.outfit_notes.trim().is_empty() {
                card.outfit_notes = note.to_owned();
            } else {
                card.outfit_notes = format!("{}\n[草稿补充] {}", card.outfit_notes, note);
            }
            character_save(root, card)?;
            let (reopened, _) =
                verify_work_reopenable_impl(root, &ticket.project_id, &ticket.work_key)?;
            Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    work_key: reopened.work_key,
                    project_id: Some(ticket.project_id.clone()),
                    medium: "character".to_owned(),
                    id: reopened.id,
                    title: reopened.title,
                    target_page: "character".to_owned(),
                    version_token: reopened.version_token,
                    saved: true,
                    reopenable: true,
                    file_path: None,
                    adopted: false,
                },
                message: "已为角色卡追加设定草稿备注，并已核验可重新打开。".to_owned(),
                external_job_id: None,
                delivery_status: "artifact_verified".to_owned(),
            })
        }
        "create_video_from_character" => {
            let get_str = |key: &str| -> Result<String, String> {
                ticket
                    .args_payload
                    .get(key)
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_owned)
                    .ok_or_else(|| format!("交接参数缺少 {key}"))
            };
            let project_id = get_str("projectId")?;
            let character_id = get_str("characterId")?;
            let video_id = get_str("videoId")?;
            let title = get_str("title")?;
            let source_version = get_str("sourceVersion")?;
            if !video_id.starts_with("vidp-") {
                return Err("视频工程 ID 不合法，已拦截写入".to_owned());
            }
            let work_key = format!("character:{character_id}");
            let _ = verify_work_reopenable_impl(root, &project_id, &work_key)?;
            let card = character_list(root)
                .get("items")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|c| serde_json::from_value::<CharacterCard>(c.clone()).ok())
                        .find(|c| c.id == character_id)
                })
                .ok_or_else(|| "来源角色卡已不存在".to_owned())?;
            if character_version(&card) != source_version {
                return Err("版本冲突：角色卡在确认前被修改，已拦截".to_owned());
            }
            let image_path = card
                .avatar_path
                .clone()
                .or_else(|| card.turnaround_path.clone())
                .filter(|p| !p.trim().is_empty())
                .ok_or_else(|| "角色卡没有头像或三视图，无法创建视频工程".to_owned())?;
            if !std::path::Path::new(&image_path).exists() {
                return Err("角色图文件不存在，已拦截".to_owned());
            }
            if let Some(existing) = video_project_list(root)
                .get("projects")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|p| {
                            serde_json::from_value::<VideoProjectRecord>(p.clone()).ok()
                        })
                        .find(|p| p.id == video_id)
                })
            {
                if existing.source_work_key.as_deref() == Some(work_key.as_str())
                    && existing.source_hash.as_deref() == Some(source_version.as_str())
                {
                    let link_res = crate::design_db::set_work_link(
                        root,
                        &format!("video-project:{video_id}"),
                        Some(&project_id),
                        "video-project",
                    );
                    let (reopened, _) = verify_work_reopenable_impl(
                        root,
                        &project_id,
                        &format!("video-project:{video_id}"),
                    )?;
                    return Ok(WriteToolOutcome {
                        artifact: DialogueArtifactRef {
                            work_key: reopened.work_key,
                            project_id: Some(project_id.clone()),
                            medium: "video-project".to_owned(),
                            id: reopened.id,
                            title: reopened.title,
                            target_page: "video".to_owned(),
                            version_token: reopened.version_token,
                            file_path: None,
                            saved: true,
                            reopenable: true,
                            adopted: false,
                        },
                        message: if link_res.is_ok() {
                            "这份角色视频工程此前已写入，本次确认未重复创建。".to_owned()
                        } else {
                            "这份角色视频工程此前已写入，但项目关联失败；可重新确认补齐。"
                                .to_owned()
                        },
                        external_job_id: None,
                        delivery_status: "artifact_verified".to_owned(),
                    });
                }
                return Err("视频工程 ID 已被另一份内容占用，已拦截覆盖".to_owned());
            }
            let project = VideoProjectRecord {
                id: video_id.clone(),
                title: title.clone(),
                idea_input: format!("{} / {}", card.name, card.role),
                script_text: String::new(),
                ratio: "9:16".to_owned(),
                motion: "in".to_owned(),
                transition: "fade".to_owned(),
                fit: "cover".to_owned(),
                clip_duration: 3.0,
                fps: 30,
                transition_duration: 0.6,
                clips: vec![VideoClipDraft {
                    asset_path: image_path,
                    prompt: card.name.clone(),
                }],
                shots: Vec::new(),
                character_ids: vec![card.id.clone()],
                rendered_video_path: None,
                source_project_id: None,
                source_work_key: Some(work_key.clone()),
                source_hash: Some(source_version.clone()),
                updated_at: now_secs(),
                ..Default::default()
            };
            video_project_save(root, project)?;
            let link_res = crate::design_db::set_work_link(
                root,
                &format!("video-project:{video_id}"),
                Some(&project_id),
                "video-project",
            );
            let (reopened, _) = verify_work_reopenable_impl(
                root,
                &project_id,
                &format!("video-project:{video_id}"),
            )?;
            return Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    work_key: reopened.work_key,
                    project_id: Some(project_id.clone()),
                    medium: "video-project".to_owned(),
                    id: reopened.id,
                    title: reopened.title,
                    target_page: "video".to_owned(),
                    version_token: reopened.version_token,
                    file_path: None,
                    saved: true,
                    reopenable: true,
                    adopted: false,
                },
                message: if link_res.is_ok() {
                    format!(
                        "已从角色卡《{}》创建视频工程《{}》，来源与角色引用已记录。",
                        card.name, title
                    )
                } else {
                    format!(
                        "已创建角色视频工程《{}》，但项目关联失败；可在视频工作室重新归档。",
                        title
                    )
                },
                external_job_id: None,
                delivery_status: "artifact_verified".to_owned(),
            });
        }
        "create_drawing_from_image" => {
            let get_str = |key: &str| -> Result<String, String> {
                ticket
                    .args_payload
                    .get(key)
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_owned)
                    .ok_or_else(|| format!("交接参数缺少 {key}"))
            };
            let project_id = get_str("projectId")?;
            let source_work_key = get_str("sourceWorkKey")?;
            let image_id = source_work_key.strip_prefix("image:").unwrap_or("");
            let drawing_id = get_str("drawingId")?;
            let title = get_str("title")?;
            let source_hash = get_str("sourceHash")?;
            if !drawing_id.starts_with("draw-") {
                return Err("绘制工程 ID 不合法，已拦截写入".to_owned());
            }
            let entry =
                history_image(root, image_id).ok_or_else(|| "来源生图记录已不存在".to_owned())?;
            if !entry.asset_path.exists() {
                return Err("来源生图文件已不存在，已拦截".to_owned());
            }
            let expected =
                short_content_hash(&[&entry.asset_path.to_string_lossy(), &entry.created_at]);
            if expected != source_hash {
                return Err("版本冲突：来源生图在确认前变化，已拦截".to_owned());
            }
            let duration = ticket
                .args_payload
                .get("durationSec")
                .and_then(|v| v.as_f64())
                .unwrap_or(6.0);
            if !(1.0..=60.0).contains(&duration) {
                return Err("时长需在 1..=60 秒之间".to_owned());
            }
            let hold = ticket
                .args_payload
                .get("holdSec")
                .and_then(|v| v.as_f64())
                .unwrap_or(1.0);
            if !(0.0..duration - 0.4).contains(&hold) {
                return Err("停留时长不合法".to_owned());
            }
            let detail = ticket
                .args_payload
                .get("detail")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.5);
            if !(0.0..=1.0).contains(&detail) {
                return Err("细节强度需在 0..=1 之间".to_owned());
            }
            let fps = ticket
                .args_payload
                .get("fps")
                .and_then(|v| v.as_u64())
                .unwrap_or(24);
            if !(1..=60).contains(&fps) {
                return Err("帧率需在 1..=60 之间".to_owned());
            }
            let seed = ticket
                .args_payload
                .get("seed")
                .and_then(|v| v.as_u64())
                .unwrap_or(1) as u32;
            let (width, height, mut strokes) =
                analyze_image_to_drawing(&entry.asset_path, detail, seed)?;
            if strokes.is_empty() {
                return Err("参考图没有生成任何笔触".to_owned());
            }
            let drawing_sec = (duration - hold).max(0.5);
            let total = strokes.len() as f64;
            for (i, stroke) in strokes.iter_mut().enumerate() {
                if let Some(obj) = stroke.as_object_mut() {
                    obj.insert(
                        "t".to_owned(),
                        json!(drawing_sec * (i as f64 + 1.0) / total),
                    );
                }
            }
            let now = (now_secs() as u128 * 1000) as u64;
            let project = json!({
                "schemaVersion": 1,
                "id": drawing_id,
                "title": title,
                "algorithm": "brush-v1",
                "projectId": project_id,
                "source": { "path": entry.asset_path.to_string_lossy(), "width": width, "height": height },
                "canvas": { "width": width, "height": height },
                "params": { "durationSec": duration, "holdSec": hold, "detail": detail, "fps": fps, "seed": seed },
                "strokes": strokes,
                "revisions": [],
                "sourceWorkKey": source_work_key,
                "sourceVersion": source_hash,
                "createdAt": now,
                "updatedAt": now,
            });
            crate::drawing_anim::save_project(root, &project)?;
            let link_res = crate::design_db::set_work_link(
                root,
                &format!("drawing:{drawing_id}"),
                Some(&project_id),
                "drawing",
            );
            let (reopened, _) =
                verify_work_reopenable_impl(root, &project_id, &format!("drawing:{drawing_id}"))?;
            return Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    work_key: reopened.work_key,
                    project_id: Some(project_id.clone()),
                    medium: "drawing".to_owned(),
                    id: reopened.id,
                    title: reopened.title,
                    target_page: "drawing".to_owned(),
                    version_token: reopened.version_token,
                    file_path: None,
                    saved: true,
                    reopenable: true,
                    adopted: false,
                },
                message: if link_res.is_ok() {
                    format!(
                        "已从生图创建绘制动画工程《{}》，来源与参数已记录，可从绘制工作室继续编辑和导出。",
                        title
                    )
                } else {
                    format!(
                        "已创建绘制动画工程《{}》，但项目关联失败；可在绘制工作室重新归档。",
                        title
                    )
                },
                external_job_id: None,
                delivery_status: "artifact_verified".to_owned(),
            });
        }
        "create_design_from_image" => {
            let get_str = |key: &str| -> Result<String, String> {
                ticket
                    .args_payload
                    .get(key)
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_owned)
                    .ok_or_else(|| format!("交接参数缺少 {key}"))
            };
            let project_id = get_str("projectId")?;
            let source_work_key = get_str("sourceWorkKey")?;
            let image_id = source_work_key.strip_prefix("image:").unwrap_or("");
            let doc_id = get_str("docId")?;
            let title = get_str("title")?;
            let source_hash = get_str("sourceHash")?;
            if !doc_id.starts_with("doc-") {
                return Err("设计工程 ID 不合法，已拦截写入".to_owned());
            }
            let entry =
                history_image(root, image_id).ok_or_else(|| "来源生图记录已不存在".to_owned())?;
            if !entry.asset_path.exists() {
                return Err("来源生图文件已不存在，已拦截".to_owned());
            }
            let expected =
                short_content_hash(&[&entry.asset_path.to_string_lossy(), &entry.created_at]);
            if expected != source_hash {
                return Err("版本冲突：来源生图在确认前变化，已拦截".to_owned());
            }
            if design_db::load_document(root, &doc_id)?.is_some() {
                return Err("设计工程 ID 已存在，已拦截覆盖".to_owned());
            }
            let asset = design_db::import_asset_file(root, &entry.asset_path)?;
            let width = if asset.width > 0 {
                asset.width as f64
            } else {
                1024.0
            };
            let height = if asset.height > 0 {
                asset.height as f64
            } else {
                1024.0
            };
            let now = (now_secs() as u128 * 1000) as u64;
            let doc = json!({
                "schemaVersion": 1,
                "id": doc_id,
                "projectId": project_id,
                "title": title,
                "canvas": {
                    "width": width.max(64.0),
                    "height": height.max(64.0),
                    "unit": "px",
                    "background": "#FFFFFF",
                    "colorSpace": "sRGB"
                },
                "children": [{
                    "id": format!("node-{}", &sha256_hex(&format!("{doc_id}|image"))[..10]),
                    "name": "生图来源",
                    "type": "image",
                    "visible": true,
                    "locked": false,
                    "opacity": 1,
                    "blendMode": "normal",
                    "transform": { "x": 0, "y": 0, "width": width, "height": height, "rotation": 0 },
                    "assetId": asset.sha256,
                    "src": asset.file_path,
                    "aiSource": { "prompt": entry.prompt }
                }],
                "metadata": { "createdAt": now, "updatedAt": now, "revision": 1 },
                "source": { "workKey": source_work_key, "version": source_hash }
            });
            let doc_json =
                serde_json::to_string(&doc).map_err(|e| format!("序列化设计工程失败：{e}"))?;
            design_db::save_document(
                root,
                &doc_id,
                &project_id,
                &title,
                1,
                &doc_json,
                &[asset.sha256.clone()],
            )?;
            let _ = design_db::create_snapshot(root, &doc_id, "对话从生图创建", &doc_json);
            let reread = design_db::load_document(root, &doc_id)?
                .ok_or_else(|| "保存后无法重新读到设计工程".to_owned())?;
            let value: Value = serde_json::from_str(&reread.doc_json)
                .map_err(|e| format!("重读设计工程失败：{e}"))?;
            let has_image = value
                .get("children")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter().any(|n| {
                        n.get("type").and_then(|v| v.as_str()) == Some("image")
                            && n.get("assetId").and_then(|v| v.as_str())
                                == Some(asset.sha256.as_str())
                    })
                })
                .unwrap_or(false);
            if !has_image {
                return Err("保存后重读没有找到来源图片图层，已停止并保留现场".to_owned());
            }
            let link_res = crate::design_db::set_work_link(
                root,
                &format!("image-studio:{doc_id}"),
                Some(&project_id),
                "image-studio",
            );
            let (reopened, _) =
                verify_work_reopenable_impl(root, &project_id, &format!("image-studio:{doc_id}"))?;
            return Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    work_key: reopened.work_key,
                    project_id: Some(project_id.clone()),
                    medium: "image-studio".to_owned(),
                    id: reopened.id,
                    title: reopened.title,
                    target_page: "image".to_owned(),
                    version_token: reopened.version_token,
                    file_path: None,
                    saved: true,
                    reopenable: true,
                    adopted: false,
                },
                message: if link_res.is_ok() {
                    format!(
                        "已从生图创建设计工程《{}》，来源 ID/版本已记录，可从画布继续编辑。",
                        title
                    )
                } else {
                    format!(
                        "已创建设计工程《{}》，但项目关联失败；可在图像工作室重新归档。",
                        title
                    )
                },
                external_job_id: None,
                delivery_status: "artifact_verified".to_owned(),
            });
        }
        "create_video_from_image" => {
            let get_str = |key: &str| -> Result<String, String> {
                ticket
                    .args_payload
                    .get(key)
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_owned)
                    .ok_or_else(|| format!("交接参数缺少 {key}"))
            };
            let project_id = get_str("projectId")?;
            let source_work_key = get_str("sourceWorkKey")?;
            let image_id = source_work_key.strip_prefix("image:").unwrap_or("");
            let video_id = get_str("videoId")?;
            let title = get_str("title")?;
            let source_hash = get_str("sourceHash")?;
            if !video_id.starts_with("vidp-") {
                return Err("视频工程 ID 不合法，已拦截写入".to_owned());
            }
            let entry =
                history_image(root, image_id).ok_or_else(|| "来源生图记录已不存在".to_owned())?;
            if !entry.asset_path.exists() {
                return Err("来源生图文件已不存在，已拦截".to_owned());
            }
            let expected =
                short_content_hash(&[&entry.asset_path.to_string_lossy(), &entry.created_at]);
            if expected != source_hash {
                return Err("版本冲突：来源生图在确认前变化，已拦截".to_owned());
            }
            if let Some(existing) = video_project_list(root)
                .get("projects")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|p| {
                            serde_json::from_value::<VideoProjectRecord>(p.clone()).ok()
                        })
                        .find(|p| p.id == video_id)
                })
            {
                if existing.source_work_key.as_deref() == Some(source_work_key.as_str())
                    && existing.source_hash.as_deref() == Some(source_hash.as_str())
                {
                    let link_res = crate::design_db::set_work_link(
                        root,
                        &format!("video-project:{video_id}"),
                        Some(&project_id),
                        "video-project",
                    );
                    let (reopened, _) = verify_work_reopenable_impl(
                        root,
                        &project_id,
                        &format!("video-project:{video_id}"),
                    )?;
                    return Ok(WriteToolOutcome {
                        artifact: DialogueArtifactRef {
                            work_key: reopened.work_key,
                            project_id: Some(project_id.clone()),
                            medium: "video-project".to_owned(),
                            id: reopened.id,
                            title: reopened.title,
                            target_page: "video".to_owned(),
                            version_token: reopened.version_token,
                            file_path: None,
                            saved: true,
                            reopenable: true,
                            adopted: false,
                        },
                        message: if link_res.is_ok() {
                            "这份由生图派生的视频工程此前已写入，本次确认未重复创建。".to_owned()
                        } else {
                            "这份视频工程此前已写入，但项目关联失败；可重新确认补齐。".to_owned()
                        },
                        external_job_id: None,
                        delivery_status: "artifact_verified".to_owned(),
                    });
                }
                return Err("视频工程 ID 已被另一份内容占用，已拦截覆盖".to_owned());
            }
            let project = VideoProjectRecord {
                id: video_id.clone(),
                title: title.clone(),
                idea_input: entry.prompt.clone(),
                script_text: String::new(),
                ratio: "16:9".to_owned(),
                motion: "in".to_owned(),
                transition: "fade".to_owned(),
                fit: "cover".to_owned(),
                clip_duration: 3.0,
                fps: 30,
                transition_duration: 0.6,
                clips: vec![VideoClipDraft {
                    asset_path: entry.asset_path.to_string_lossy().to_string(),
                    prompt: entry.prompt.clone(),
                }],
                shots: Vec::new(),
                character_ids: Vec::new(),
                rendered_video_path: None,
                source_project_id: None,
                source_work_key: Some(source_work_key.clone()),
                source_hash: Some(source_hash.clone()),
                updated_at: now_secs(),
                ..Default::default()
            };
            video_project_save(root, project)?;
            let link_res = crate::design_db::set_work_link(
                root,
                &format!("video-project:{video_id}"),
                Some(&project_id),
                "video-project",
            );
            let (reopened, _) = verify_work_reopenable_impl(
                root,
                &project_id,
                &format!("video-project:{video_id}"),
            )?;
            return Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    work_key: reopened.work_key,
                    project_id: Some(project_id.clone()),
                    medium: "video-project".to_owned(),
                    id: reopened.id,
                    title: reopened.title,
                    target_page: "video".to_owned(),
                    version_token: reopened.version_token,
                    file_path: None,
                    saved: true,
                    reopenable: true,
                    adopted: false,
                },
                message: if link_res.is_ok() {
                    format!(
                        "已从生图创建视频工程《{}》，来源 ID/版本已记录，可从视频工作室继续编辑。",
                        title
                    )
                } else {
                    format!(
                        "已创建视频工程《{}》，但项目关联失败；可在视频工作室重新归档。",
                        title
                    )
                },
                external_job_id: None,
                delivery_status: "artifact_verified".to_owned(),
            });
        }
        "render_video_project" => {
            let get_str = |key: &str| -> Result<String, String> {
                ticket
                    .args_payload
                    .get(key)
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_owned)
                    .ok_or_else(|| format!("视频参数缺少 {key}"))
            };
            let project_id = get_str("projectId")?;
            let work_key = get_str("workKey")?;
            let video_id = work_key
                .strip_prefix("video-project:")
                .unwrap_or("")
                .to_owned();
            if video_id.is_empty() {
                return Err("目标作品不是视频工程".to_owned());
            }
            let mut project = video_project_list(root)
                .get("projects")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|p| {
                            serde_json::from_value::<VideoProjectRecord>(p.clone()).ok()
                        })
                        .find(|p| p.id == video_id)
                })
                .ok_or_else(|| format!("找不到视频工程 {video_id}"))?;
            let (width, height) = match project.ratio.as_str() {
                "9:16" => (720, 1280),
                "1:1" => (1024, 1024),
                _ => (1280, 720),
            };
            let fps = if [24, 25, 30].contains(&project.fps) {
                project.fps
            } else {
                30
            };
            let duration = project.clip_duration.clamp(1.0, 15.0);
            let motion =
                if ["none", "in", "out", "left", "right"].contains(&project.motion.as_str()) {
                project.motion.clone()
            } else {
                "none".to_owned()
            };
            let transition =
                if ["none", "fade", "slide", "up", "zoom"].contains(&project.transition.as_str()) {
                project.transition.clone()
            } else {
                "fade".to_owned()
            };
            let fit = if ["cover", "contain"].contains(&project.fit.as_str()) {
                project.fit.clone()
            } else {
                "cover".to_owned()
            };
            // 镜头级关键帧优先：对话刚替换过的镜头要能直接进入成片；
            // 没有关键帧时回落到工程原有的图片片段。
            let mut plan_clips: Vec<crate::video_tools::VideoClip> = Vec::new();
            let mut ordered_shots: Vec<&Value> = project.shots.iter().collect();
            ordered_shots.sort_by_key(|s| s.get("index").and_then(|v| v.as_u64()).unwrap_or(0));
            for shot in ordered_shots {
                let video_clip = shot
                    .get("videoPath")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|p| !p.is_empty() && Path::new(p).is_file());
                let keyframe = shot
                    .get("keyframePath")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|p| !p.is_empty() && Path::new(p).is_file());
                let Some(path) = video_clip.or(keyframe) else {
                    continue;
                };
                let shot_duration = shot
                    .get("duration")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(duration)
                    .clamp(1.0, 15.0);
                let shot_motion = shot
                    .get("cameraMotion")
                    .and_then(|v| v.as_str())
                    .filter(|m| ["none", "in", "out", "left", "right"].contains(m))
                    .map(str::to_owned)
                    .unwrap_or_else(|| motion.clone());
                let shot_caption = if project.burn_subtitles.unwrap_or(true) {
                    shot.get("dialogue")
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_owned)
                } else {
                    None
                };
                plan_clips.push(crate::video_tools::VideoClip {
                    path: path.to_owned(),
                    duration: shot_duration,
                    motion: shot_motion,
                    caption: shot_caption,
                });
            }
            if plan_clips.is_empty() {
                for clip in &project.clips {
                    plan_clips.push(crate::video_tools::VideoClip {
                        path: clip.asset_path.clone(),
                        duration,
                        motion: motion.clone(),
                        caption: None,
                    });
                }
            }
            if plan_clips.is_empty() {
                return Err(
                    "视频工程还没有可渲染的图片片段或镜头关键帧，请先在视频工作室添加素材"
                        .to_owned(),
                );
            }
            let valid_music = project
                .music_path
                .as_deref()
                .map(str::trim)
                .filter(|p| !p.is_empty() && Path::new(p).is_file())
                .map(str::to_owned);
            let plan = crate::video_tools::VideoPlan {
                clips: plan_clips,
                width,
                height,
                fps,
                transition,
                transition_duration: Some(project.transition_duration.clamp(0.1, 3.0)),
                music: valid_music,
                music_volume: project.music_volume.map(|v| v.clamp(0.0, 1.0)),
                fit: Some(fit),
                subtitle_preset: None,
                hook_text: None,
                voiceover: None,
            };
            let data = yz_kernel::UserData::at(root.to_path_buf());
            let rendered = crate::video_tools::render_tracked(&data, &plan, None)?;
            let size = std::fs::metadata(&rendered.path)
                .map(|m| m.len())
                .unwrap_or(0);
            if size == 0 {
                return Err("渲染完成但没有可读取的成片文件".to_owned());
            }
            project.rendered_video_path = Some(rendered.path.clone());
            project.updated_at = now_secs();
            let save_res = video_project_save(root, project);
            let reread = video_project_list(root)
                .get("projects")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|p| {
                            serde_json::from_value::<VideoProjectRecord>(p.clone()).ok()
                        })
                        .find(|p| p.id == video_id)
                });
            let linked = save_res.is_ok()
                && reread
                    .as_ref()
                    .and_then(|p| p.rendered_video_path.as_deref())
                    == Some(rendered.path.as_str());
            let (reopened, _) = verify_work_reopenable_impl(root, &project_id, &work_key)?;
            return Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    work_key: reopened.work_key,
                    project_id: Some(project_id.clone()),
                    medium: "video-project".to_owned(),
                    id: reopened.id,
                    title: format!("{} · 成片", reopened.title),
                    target_page: "video".to_owned(),
                    version_token: short_content_hash(&[&rendered.path]),
                    file_path: Some(rendered.path.clone()),
                    saved: true,
                    reopenable: true,
                    adopted: false,
                },
                message: if linked {
                    format!(
                        "已渲染视频工程成片：{}（{} 张图，{:.1} 秒）。",
                        rendered.path,
                        plan.clips.len(),
                        rendered.duration
                    )
                } else {
                    format!(
                        "已渲染成片 {}，但记回工程渲染路径失败；可重试导出补齐关联。",
                        rendered.path
                    )
                },
                external_job_id: None,
                delivery_status: "artifact_verified".to_owned(),
            });
        }
        "update_video_shots" => {
            let get_str = |key: &str| -> Result<String, String> {
                ticket
                    .args_payload
                    .get(key)
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_owned)
                    .ok_or_else(|| format!("镜头参数缺少 {key}"))
            };
            let project_id = get_str("projectId")?;
            let work_key = get_str("workKey")?;
            let base_version = get_str("baseVersion")?;
            let video_id = work_key
                .strip_prefix("video-project:")
                .unwrap_or("")
                .to_owned();
            if video_id.is_empty() {
                return Err("目标作品不是视频工程".to_owned());
            }
            let mut record = video_project_list(root)
                .get("projects")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|p| {
                            serde_json::from_value::<VideoProjectRecord>(p.clone()).ok()
                        })
                        .find(|p| p.id == video_id)
                })
                .ok_or_else(|| format!("找不到视频工程 {video_id}"))?;
            if video_project_version(&record) != base_version {
                return Err("版本冲突：视频工程在确认前被修改，已拦截写入。请重新预览。".to_owned());
            }
            if record.shots.is_empty() {
                return Err("这个视频工程还没有结构化分镜（shots），无法按镜调整".to_owned());
            }
            let ops = ticket
                .args_payload
                .get("ops")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            if ops.is_empty() || ops.len() > 20 {
                return Err("镜头操作数量需在 1..=20 之间".to_owned());
            }
            let before = record.shots.clone();
            let mut shots = record.shots.clone();
            let mut touched_ids: Vec<String> = Vec::new();
            for op in &ops {
                let kind = op.get("kind").and_then(|v| v.as_str()).unwrap_or("");
                let shot_id = op
                    .get("shotId")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
                    .ok_or_else(|| "镜头操作缺少 shotId".to_owned())?;
                let pos = shots
                    .iter()
                    .position(|s| s.get("id").and_then(|v| v.as_str()) == Some(shot_id.as_str()))
                    .ok_or_else(|| format!("目标镜头 {shot_id} 不存在或已被删除"))?;
                if !touched_ids.iter().any(|x| x == &shot_id) {
                    touched_ids.push(shot_id.clone());
                }
                match kind {
                    "move" => {
                        let to_index = op
                            .get("toIndex")
                            .and_then(|v| v.as_u64())
                            .ok_or_else(|| "移动镜头缺少 toIndex".to_owned())?
                            as usize;
                        if to_index >= shots.len() {
                            return Err(format!(
                                "目标位置 {} 超出范围（0..={}）",
                                to_index,
                                shots.len().saturating_sub(1)
                            ));
                        }
                        let item = shots.remove(pos);
                        shots.insert(to_index.min(shots.len()), item);
                    }
                    "setDuration" => {
                        let duration = op
                            .get("durationSec")
                            .and_then(|v| v.as_f64())
                            .ok_or_else(|| "调整时长缺少 durationSec".to_owned())?;
                        if !(1.0..=15.0).contains(&duration) {
                            return Err(format!("镜头时长需在 1–15 秒之间，收到 {duration}"));
                        }
                        if let Some(obj) = shots[pos].as_object_mut() {
                            obj.insert("duration".to_owned(), json!(duration));
                        }
                    }
                    "replaceKeyframe" => {
                        let source_key = op
                            .get("sourceWorkKey")
                            .and_then(|v| v.as_str())
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .ok_or_else(|| "替换素材缺少 sourceWorkKey".to_owned())?;
                        let scoped = scoped_works_for_project(root, &project_id);
                        let source = scoped
                            .iter()
                            .find(|w| w.work_key == source_key)
                            .ok_or_else(|| format!("素材 {source_key} 不属于当前项目或已被删除"))?;
                        if let Some(expected) = op.get("sourceVersion").and_then(|v| v.as_str()) {
                            if !expected.is_empty() && source.version_token != expected {
                                return Err(
                                    "版本冲突：所选素材在确认前发生变化，已拦截。请重新预览。"
                                        .to_owned(),
                                );
                            }
                        }
                        let path = match source.medium.as_str() {
                            "image" => {
                                let entry = history_image(root, &source.id)
                                    .ok_or_else(|| format!("找不到素材 {source_key} 的图片记录"))?;
                                if !entry.asset_path.is_file() {
                                    return Err(format!(
                                        "素材文件不存在：{}",
                                        entry.asset_path.display()
                                    ));
                                }
                                entry.asset_path.to_string_lossy().to_string()
                            }
                            "video-project" => {
                                let rendered = video_project_list(root)
                                    .get("projects")
                                    .and_then(|v| v.as_array())
                                    .and_then(|arr| {
                                        arr.iter()
                                            .filter_map(|p| {
                                                serde_json::from_value::<VideoProjectRecord>(
                                                    p.clone(),
                                                )
                                                .ok()
                                            })
                                            .find(|p| p.id == source.id)
                                    })
                                    .and_then(|p| p.rendered_video_path)
                                    .filter(|p| Path::new(p).is_file())
                                    .ok_or_else(|| {
                                        "视频素材还没有渲染成片，请先渲染视频工程".to_owned()
                                    })?;
                                rendered
                            }
                            other => {
                                return Err(format!(
                                    "目前只支持用项目内图片或已渲染视频替换镜头素材（收到 {other}）"
                                ));
                            }
                        };
                        if let Some(obj) = shots[pos].as_object_mut() {
                            obj.insert("keyframePath".to_owned(), json!(path));
                            obj.insert("keyframeSourceWorkKey".to_owned(), json!(source_key));
                        }
                    }
                    other => return Err(format!("不支持的镜头操作：{other}")),
                }
            }
            // 顺序变了以后 index 要按新顺序重排，但镜头 ID 与内容保持不变。
            for (i, shot) in shots.iter_mut().enumerate() {
                if let Some(obj) = shot.as_object_mut() {
                    obj.insert("index".to_owned(), json!(i + 1));
                }
            }
            record.shots = shots.clone();
            record.updated_at = now_secs();
            video_project_save(root, record.clone())?;
            let reread = video_project_list(root)
                .get("projects")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|p| {
                            serde_json::from_value::<VideoProjectRecord>(p.clone()).ok()
                        })
                        .find(|p| p.id == video_id)
                })
                .ok_or_else(|| "写入后无法从存储重新读到视频工程".to_owned())?;
            let ids_after: Vec<&str> = reread
                .shots
                .iter()
                .filter_map(|s| s.get("id").and_then(|v| v.as_str()))
                .collect();
            let ids_before: Vec<&str> = before
                .iter()
                .filter_map(|s| s.get("id").and_then(|v| v.as_str()))
                .collect();
            if ids_after.len() != ids_before.len() {
                return Err("写入后镜头数量变化，已停止并保留现场".to_owned());
            }
            let normalize = |shot: &Value| -> Value {
                let mut v = shot.clone();
                if let Some(obj) = v.as_object_mut() {
                    obj.remove("index");
                    obj.remove("keyframeSourceWorkKey");
                }
                v
            };
            for id in &ids_before {
                if touched_ids.iter().any(|x| x == id) {
                    continue;
                }
                let old = before
                    .iter()
                    .find(|s| s.get("id").and_then(|v| v.as_str()) == Some(&**id))
                    .map(normalize);
                let new = reread
                    .shots
                    .iter()
                    .find(|s| s.get("id").and_then(|v| v.as_str()) == Some(&**id))
                    .map(normalize);
                if old != new {
                    return Err(format!(
                        "写入后未编辑的镜头 {id} 内容发生变化，已停止并保留现场"
                    ));
                }
            }
            let (reopened, _) = verify_work_reopenable_impl(root, &project_id, &work_key)?;
            let total_sec: f64 = reread
                .shots
                .iter()
                .map(|s| s.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0))
                .sum();
            Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    work_key: reopened.work_key,
                    project_id: Some(project_id.clone()),
                    medium: "video-project".to_owned(),
                    id: reopened.id,
                    title: format!("{} · 镜头调整", reopened.title),
                    target_page: "video".to_owned(),
                    version_token: video_project_version(&reread),
                    file_path: None,
                    saved: true,
                    reopenable: true,
                    adopted: false,
                },
                message: format!(
                    "已更新视频工程《{}》的镜头：{} 个镜头，总时长 {:.1} 秒；其他镜头内容未变，可从视频工作室重开核对时间线。",
                    reread.title,
                    reread.shots.len(),
                    total_sec
                ),
                external_job_id: None,
                delivery_status: "artifact_verified".to_owned(),
            })
        }
        "update_video_project_settings" => {
            let get_str = |key: &str| -> Result<String, String> {
                ticket
                    .args_payload
                    .get(key)
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_owned)
                    .ok_or_else(|| format!("视频参数缺少 {key}"))
            };
            let project_id = get_str("projectId")?;
            let work_key = get_str("workKey")?;
            let video_id = work_key
                .strip_prefix("video-project:")
                .unwrap_or("")
                .to_owned();
            if video_id.is_empty() {
                return Err("目标作品不是视频工程".to_owned());
            }
            let mut proj = video_project_list(root)
                .get("projects")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|p| {
                            serde_json::from_value::<VideoProjectRecord>(p.clone()).ok()
                        })
                        .find(|p| p.id == video_id)
                })
                .ok_or_else(|| format!("找不到视频工程 {video_id}"))?;
            let mut changed = false;
            if let Some(ratio) = ticket.args_payload.get("ratio").and_then(|v| v.as_str()) {
                if !["16:9", "9:16", "1:1"].contains(&ratio) {
                    return Err("画幅只支持 16:9 / 9:16 / 1:1".to_owned());
                }
                proj.ratio = ratio.to_owned();
                changed = true;
            }
            if let Some(motion) = ticket.args_payload.get("motion").and_then(|v| v.as_str()) {
                if !["in", "out", "left", "right", "none"].contains(&motion) {
                    return Err("运镜参数不合法".to_owned());
                }
                proj.motion = motion.to_owned();
                changed = true;
            }
            if let Some(transition) = ticket
                .args_payload
                .get("transition")
                .and_then(|v| v.as_str())
            {
                if !["fade", "slide", "up", "zoom", "none"].contains(&transition) {
                    return Err("转场参数不合法".to_owned());
                }
                proj.transition = transition.to_owned();
                changed = true;
            }
            if let Some(fit) = ticket.args_payload.get("fit").and_then(|v| v.as_str()) {
                if !["cover", "contain"].contains(&fit) {
                    return Err("填充方式不合法".to_owned());
                }
                proj.fit = fit.to_owned();
                changed = true;
            }
            if let Some(clip) = ticket
                .args_payload
                .get("clipDuration")
                .and_then(|v| v.as_f64())
            {
                if !(0.5..=30.0).contains(&clip) {
                    return Err("镜头时长需在 0.5..=30 秒之间".to_owned());
                }
                proj.clip_duration = clip;
                changed = true;
            }
            if let Some(fps) = ticket.args_payload.get("fps").and_then(|v| v.as_u64()) {
                if ![24, 25, 30].contains(&fps) {
                    return Err("帧率只支持 24 / 25 / 30".to_owned());
                }
                proj.fps = fps as u32;
                changed = true;
            }
            if let Some(td) = ticket
                .args_payload
                .get("transitionDuration")
                .and_then(|v| v.as_f64())
            {
                if !(0.0..=3.0).contains(&td) {
                    return Err("转场时长需在 0..=3 秒之间".to_owned());
                }
                proj.transition_duration = td;
                changed = true;
            }
            if !changed {
                return Err("没有给出要修改的视频参数".to_owned());
            }
            let expected_ratio = proj.ratio.clone();
            let expected_fps = proj.fps;
            let expected_clip = proj.clip_duration;
            video_project_save(root, proj)?;
            let reread = video_project_list(root)
                .get("projects")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|p| {
                            serde_json::from_value::<VideoProjectRecord>(p.clone()).ok()
                        })
                        .find(|p| p.id == video_id)
                })
                .ok_or_else(|| "写入后无法从视频工程重新读到工程".to_owned())?;
            if reread.ratio != expected_ratio
                || reread.fps != expected_fps
                || reread.clip_duration != expected_clip
            {
                return Err("写入后重读的视频参数与确认内容不一致，已停止并保留现场".to_owned());
            }
            let (reopened, _) = verify_work_reopenable_impl(root, &project_id, &work_key)?;
            return Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    work_key: reopened.work_key,
                    project_id: Some(project_id.clone()),
                    medium: "video-project".to_owned(),
                    id: reopened.id,
                    title: format!("视频工程《{}》", reread.title),
                    target_page: "video".to_owned(),
                    version_token: reopened.version_token,
                    file_path: None,
                    saved: true,
                    reopenable: true,
                    adopted: false,
                },
                message: format!(
                    "已更新视频工程《{}》：画幅 {}，帧率 {}，镜头时长 {} 秒；分镜脚本未改。",
                    reread.title, reread.ratio, reread.fps, reread.clip_duration
                ),
                external_job_id: None,
                delivery_status: "artifact_verified".to_owned(),
            });
        }
        "create_autocut_project" => {
            let project_id = ticket
                .args_payload
                .get("projectId")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .unwrap_or(&ticket.project_id)
                .to_owned();
            let work_key = ticket
                .args_payload
                .get("workKey")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .unwrap_or(&ticket.work_key)
                .to_owned();
            let vid_id = work_key.strip_prefix("video-project:").unwrap_or(&work_key);
            let source_proj = video_project_list(root)
                .get("projects")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|p| serde_json::from_value::<VideoProjectRecord>(p.clone()).ok())
                        .find(|p| p.id == vid_id)
                })
                .ok_or_else(|| format!("找不到来源视频工程 {vid_id}"))?;
            let is_video_file = |p: &str| {
                let path = Path::new(p);
                path.is_file()
                    && path
                        .extension()
                        .and_then(|e| e.to_str())
                        .is_some_and(|e| {
                            matches!(
                                e.to_ascii_lowercase().as_str(),
                                "mp4" | "mov" | "m4v" | "mkv" | "webm"
                            )
                        })
            };
            let source_video = source_proj
                .rendered_video_path
                .as_deref()
                .filter(|p| is_video_file(p))
                .or_else(|| {
                    source_proj.shots.iter().find_map(|s| {
                        s.get("videoPath")
                            .and_then(|v| v.as_str())
                            .filter(|p| is_video_file(p))
                    })
                })
                .or_else(|| {
                    source_proj
                        .clips
                        .iter()
                        .map(|c| c.asset_path.as_str())
                        .find(|p| is_video_file(p))
                })
                .ok_or_else(|| {
                    "当前视频工程还没有可剪辑的本地视频文件：请先渲染成片或在自动剪辑工作台选择本地视频素材。"
                        .to_owned()
                })?
                .to_owned();

            let noise_db = ticket
                .args_payload
                .get("noiseDb")
                .and_then(|v| v.as_f64());
            let min_silence_sec = ticket
                .args_payload
                .get("minSilenceSec")
                .and_then(|v| v.as_f64());
            let analysis = crate::autocut::analyze_media(
                root,
                &crate::autocut::AnalyzeRequest {
                    source_path: source_video.clone(),
                    noise_db,
                    min_silence_sec,
                    target_gap_sec: None,
                    pad_sec: None,
                    detect_scenes: Some(true),
                    scene_threshold: None,
                    force_refresh: Some(false),
                },
            )?;

            let new_id = format!("vidp-ac-{}", &uuid::Uuid::new_v4().simple().to_string()[..10]);
            let new_title = format!("{} · 自动粗剪", source_proj.title);
            let default_accepted: Vec<String> = analysis
                .suggestions
                .iter()
                .filter(|s| s.default_accepted)
                .map(|s| s.id.clone())
                .collect();
            let autocut_state = json!({
                "projectId": new_id,
                "title": new_title,
                "sourcePath": source_video,
                "sourceMissing": false,
                "probe": analysis.probe,
                "cacheKey": analysis.cache_key,
                "fromCache": analysis.from_cache,
                "params": analysis.params,
                "silences": analysis.silences,
                "sceneCuts": analysis.scene_cuts,
                "suggestions": analysis.suggestions,
                "acceptedSuggestionIds": default_accepted,
                "segments": analysis.initial_segments,
                "segmentsCustomized": false,
                "transcript": [],
                "subtitleSourceName": Value::Null,
                "subtitleMode": "none",
                "ratio": "source",
                "fps": Value::Null,
                "logs": analysis.logs,
                "lastRender": Value::Null,
                "snapshots": [],
            });
            let record = VideoProjectRecord {
                id: new_id.clone(),
                title: new_title.clone(),
                idea_input: source_video.clone(),
                script_text: String::new(),
                ratio: "16:9".to_owned(),
                motion: "none".to_owned(),
                transition: "none".to_owned(),
                fit: "contain".to_owned(),
                clip_duration: 0.0,
                fps: analysis.probe.fps.unwrap_or(30.0).round() as u32,
                transition_duration: 0.0,
                clips: vec![VideoClipDraft {
                    asset_path: source_video,
                    prompt: new_title.clone(),
                }],
                shots: Vec::new(),
                character_ids: Vec::new(),
                rendered_video_path: None,
                source_project_id: Some(project_id.clone()),
                source_work_key: Some(work_key.clone()),
                source_hash: Some(analysis.cache_key.clone()),
                kind: Some("autocut".to_owned()),
                autocut_state: Some(autocut_state),
                updated_at: now_secs(),
                ..Default::default()
            };
            video_project_save(root, record)?;
            let new_work_key = format!("video-project:{new_id}");
            let _ = crate::design_db::set_work_link(
                root,
                &new_work_key,
                Some(&project_id),
                "video-project",
            );
            let (reopened, _) =
                verify_work_reopenable_impl(root, &project_id, &new_work_key)?;
            Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    work_key: reopened.work_key,
                    project_id: Some(project_id),
                    medium: "video-project".to_owned(),
                    id: reopened.id,
                    title: reopened.title,
                    target_page: "video".to_owned(),
                    version_token: reopened.version_token,
                    saved: true,
                    reopenable: true,
                    file_path: None,
                    adopted: false,
                },
                message: format!(
                    "已创建自动剪辑工程《{}》：识别 {} 处静音、{} 个镜头切点，预估保留 {} 段并精简 {:.1}s。点击下方作品卡片可直达自动剪辑工作台精修与导出。",
                    new_title,
                    analysis.silences.len(),
                    analysis.scene_cuts.len(),
                    analysis.initial_segments.len(),
                    analysis.removed_duration_sec,
                ),
                external_job_id: None,
                delivery_status: "artifact_verified".to_owned(),
            })
        }
        "create_local_motion_project" => {
            let project_id = ticket
                .args_payload
                .get("projectId")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .unwrap_or(&ticket.project_id)
                .to_owned();
            let work_key = ticket
                .args_payload
                .get("workKey")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .unwrap_or(&ticket.work_key)
                .to_owned();
            let instruction = ticket
                .args_payload
                .get("instruction")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_owned();

            let is_image_file = |p: &str| {
                let path = Path::new(p);
                path.is_file()
                    && path
                        .extension()
                        .and_then(|e| e.to_str())
                        .is_some_and(|e| {
                            matches!(
                                e.to_ascii_lowercase().as_str(),
                                "png" | "jpg" | "jpeg" | "webp" | "bmp"
                            )
                        })
            };

            let (source_image, base_title) = if let Some(explicit_src) = ticket
                .args_payload
                .get("sourcePath")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|p| is_image_file(p))
            {
                (explicit_src.to_owned(), "局部动效".to_owned())
            } else if let Some(image_id) = work_key.strip_prefix("image:") {
                let entry = history_image(root, image_id)
                    .ok_or_else(|| "来源生图记录已不存在，无法创建局部动效工程".to_owned())?;
                let p = entry.asset_path.to_string_lossy().into_owned();
                if !is_image_file(&p) {
                    return Err("来源生图文件已不存在，无法创建局部动效工程".to_owned());
                }
                let title = entry.prompt.chars().take(16).collect::<String>();
                (
                    p,
                    if title.trim().is_empty() {
                        "局部动效".to_owned()
                    } else {
                        title
                    },
                )
            } else {
                let vid_id = work_key.strip_prefix("video-project:").unwrap_or(&work_key);
                let source_proj = video_project_list(root)
                    .get("projects")
                    .and_then(|v| v.as_array())
                    .and_then(|arr| {
                        arr.iter()
                            .filter_map(|p| {
                                serde_json::from_value::<VideoProjectRecord>(p.clone()).ok()
                            })
                            .find(|p| p.id == vid_id)
                    })
                    .ok_or_else(|| format!("找不到来源视频工程 {vid_id}"))?;
                let img = source_proj
                    .shots
                    .iter()
                    .find_map(|s| {
                        s.get("imagePath")
                            .and_then(|v| v.as_str())
                            .filter(|p| is_image_file(p))
                    })
                    .or_else(|| {
                        source_proj
                            .clips
                            .iter()
                            .map(|c| c.asset_path.as_str())
                            .find(|p| is_image_file(p))
                    })
                    .ok_or_else(|| {
                        "当前视频工程里没有可用的静止源图：请先为镜头绑定图片，或在视频工作室「局部动效」中导入图片。"
                            .to_owned()
                    })?
                    .to_owned();
                (img, source_proj.title)
            };

            let explicit_layers: Option<Vec<crate::local_motion::LocalMotionLayer>> = ticket
                .args_payload
                .get("layers")
                .and_then(|v| serde_json::from_value(v.clone()).ok())
                .filter(|v: &Vec<crate::local_motion::LocalMotionLayer>| !v.is_empty());
            let layers = explicit_layers
                .unwrap_or_else(|| infer_local_motion_layers_from_instruction(&instruction));
            let duration_sec = ticket
                .args_payload
                .get("durationSec")
                .and_then(|v| v.as_f64())
                .unwrap_or(4.0)
                .clamp(1.0, 20.0);
            let fps = ticket
                .args_payload
                .get("fps")
                .and_then(|v| v.as_u64())
                .map(|n| n as u32)
                .unwrap_or(24)
                .clamp(12, 60);

            let new_id = format!("vidp-lm-{}", &uuid::Uuid::new_v4().simple().to_string()[..10]);
            let new_title = format!("{base_title} · 局部动效");
            let data = yz_kernel::UserData::at(root.to_path_buf());
            let render_res = crate::local_motion::render_local_motion(
                &data,
                &crate::local_motion::LocalMotionRenderRequest {
                    source_path: source_image.clone(),
                    layers: layers.clone(),
                    duration_sec: Some(duration_sec),
                    fps: Some(fps),
                    output_name: Some(new_title.clone()),
                },
            )?;
            let local_motion_state = json!({
                "projectId": new_id,
                "title": new_title,
                "sourcePath": source_image,
                "durationSec": duration_sec,
                "fps": fps,
                "layers": layers,
                "lastRender": render_res,
            });
            let record = VideoProjectRecord {
                id: new_id.clone(),
                title: new_title.clone(),
                idea_input: instruction,
                script_text: String::new(),
                ratio: format!("{}x{}", render_res.width, render_res.height),
                motion: "local_motion".to_owned(),
                transition: "none".to_owned(),
                fit: "contain".to_owned(),
                clip_duration: duration_sec,
                fps,
                transition_duration: 0.0,
                clips: vec![VideoClipDraft {
                    asset_path: source_image,
                    prompt: new_title.clone(),
                }],
                shots: Vec::new(),
                character_ids: Vec::new(),
                rendered_video_path: Some(render_res.output_path.clone()),
                source_project_id: Some(project_id.clone()),
                source_work_key: Some(work_key.clone()),
                source_hash: Some(short_content_hash(&[&render_res.output_path])),
                kind: Some("local_motion".to_owned()),
                autocut_state: None,
                local_motion_state: Some(local_motion_state),
                updated_at: now_secs(),
                ..Default::default()
            };
            video_project_save(root, record)?;
            let new_work_key = format!("video-project:{new_id}");
            let _ = crate::design_db::set_work_link(
                root,
                &new_work_key,
                Some(&project_id),
                "video-project",
            );
            let (reopened, _) =
                verify_work_reopenable_impl(root, &project_id, &new_work_key)?;
            Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    work_key: reopened.work_key,
                    project_id: Some(project_id),
                    medium: "video-project".to_owned(),
                    id: reopened.id,
                    title: reopened.title,
                    target_page: "video".to_owned(),
                    version_token: reopened.version_token,
                    saved: true,
                    reopenable: true,
                    file_path: Some(render_res.output_path.clone()),
                    adopted: false,
                },
                message: format!(
                    "已创建局部动效工程《{}》并完成像素锁底图渲染（{}×{}，{:.1}s，{} 个局部动效层，其余画面完全保持静止）。点击下方作品卡片可直达视频工作室「局部动效」框选微调区域、增删动效层并重新导出。",
                    new_title,
                    render_res.width,
                    render_res.height,
                    render_res.duration_sec,
                    render_res.active_layer_count,
                ),
                external_job_id: None,
                delivery_status: "artifact_verified".to_owned(),
            })
        }
        "create_video_project_draft" => {
            let vid_id = ticket
                .work_key
                .strip_prefix("video-project:")
                .unwrap_or(&ticket.work_key);
            let vids_val = video_project_list(root);
            let mut proj = vids_val
                .get("projects")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|p| {
                            serde_json::from_value::<VideoProjectRecord>(p.clone()).ok()
                        })
                        .find(|p| p.id == vid_id)
                })
                .ok_or_else(|| format!("找不到视频工程 {vid_id}"))?;
            let note = ticket
                .args_payload
                .get("scriptNote")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            if proj.script_text.trim().is_empty() {
                proj.script_text = note.to_owned();
            } else {
                proj.script_text = format!("{}\n[分镜草稿] {}", proj.script_text, note);
            }
            video_project_save(root, proj)?;
            let (reopened, _) =
                verify_work_reopenable_impl(root, &ticket.project_id, &ticket.work_key)?;
            Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    work_key: reopened.work_key,
                    project_id: Some(ticket.project_id.clone()),
                    medium: "video-project".to_owned(),
                    id: reopened.id,
                    title: reopened.title,
                    target_page: "video".to_owned(),
                    version_token: reopened.version_token,
                    saved: true,
                    reopenable: true,
                    file_path: None,
                    adopted: false,
                },
                message: "已为视频工程追加分镜脚本草稿，并已核验可重新打开。".to_owned(),
                external_job_id: None,
                delivery_status: "artifact_verified".to_owned(),
            })
        }
        "update_music_section" => {
            let get_str = |key: &str| -> Result<String, String> {
                ticket
                    .args_payload
                    .get(key)
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_owned)
                    .ok_or_else(|| format!("段落参数缺少 {key}"))
            };
            let project_id = get_str("projectId")?;
            let work_key = get_str("workKey")?;
            let notes_hash = get_str("notesHash")?;
            let track_id = work_key.strip_prefix("music:").unwrap_or("").to_owned();
            if track_id.is_empty() {
                return Err("目标作品不是音乐曲目".to_owned());
            }
            let _ = verify_work_reopenable_impl(root, &project_id, &work_key)?;
            let mut track = music_list(root)
                .get("tracks")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|t| serde_json::from_value::<MusicTrack>(t.clone()).ok())
                        .find(|t| t.id == track_id)
                })
                .ok_or_else(|| format!("找不到音乐曲目 {track_id}"))?;
            if music_notes_hash(&track.notes, track.bpm) != notes_hash {
                return Err("版本冲突：曲目音符在确认前被修改，已拦截写入。请重新预览。".to_owned());
            }
            const NOTES_PER_BAR: usize = 4;
            let start_bar = ticket
                .args_payload
                .get("startBar")
                .and_then(|v| v.as_u64())
                .ok_or_else(|| "缺少 startBar".to_owned())? as usize;
            let bar_count = ticket
                .args_payload
                .get("barCount")
                .and_then(|v| v.as_u64())
                .ok_or_else(|| "缺少 barCount".to_owned())? as usize;
            if start_bar < 1 || bar_count < 1 {
                return Err("小节范围和数量必须从 1 开始".to_owned());
            }
            let start_idx = (start_bar - 1) * NOTES_PER_BAR;
            let end_idx = ((start_bar - 1 + bar_count) * NOTES_PER_BAR).min(track.notes.len());
            if start_idx >= end_idx {
                return Err(format!("第 {start_bar} 小节不存在或已超出曲目范围"));
            }
            let new_notes: Vec<u16> = ticket
                .args_payload
                .get("notes")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|n| n.as_u64())
                        .map(|n| n as u16)
                        .collect()
                })
                .unwrap_or_default();
            if new_notes.is_empty() || new_notes.len() > 64 {
                return Err("新段落音符数量需在 1..=64 之间".to_owned());
            }
            if new_notes.iter().any(|n| *n > 127) {
                return Err("音符值必须在 0..=127".to_owned());
            }
            let before_prefix = track.notes[..start_idx].to_vec();
            let before_suffix = track.notes[end_idx..].to_vec();
            let old_notes = track.notes[start_idx..end_idx].to_vec();
            track.notes.splice(start_idx..end_idx, new_notes.clone());
            if track.notes.len() > 512 {
                return Err("改完后音符总数超过 512，已拦截".to_owned());
            }
            music_save(root, track)?;
            let reread = music_list(root)
                .get("tracks")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|t| serde_json::from_value::<MusicTrack>(t.clone()).ok())
                        .find(|t| t.id == track_id)
                })
                .ok_or_else(|| "写入后无法从曲目存储重新读到曲目".to_owned())?;
            let expected_len = before_prefix.len() + new_notes.len() + before_suffix.len();
            if reread.notes.len() != expected_len
                || reread.notes[..before_prefix.len()] != before_prefix[..]
                || reread.notes[before_prefix.len() + new_notes.len()..] != before_suffix[..]
                || reread.notes[before_prefix.len()..before_prefix.len() + new_notes.len()]
                    != new_notes[..]
            {
                return Err(
                    "写入后重读的目标段/段外音符与确认内容不一致，已停止并保留现场".to_owned(),
                );
            }
            let (reopened, _) = verify_work_reopenable_impl(root, &project_id, &work_key)?;
            let beat_sec = (30.0 / reread.bpm.max(40) as f64).max(0.18);
            let total_sec = reread.notes.len() as f64 * beat_sec;
            Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    work_key: reopened.work_key,
                    project_id: Some(project_id.clone()),
                    medium: "music".to_owned(),
                    id: reopened.id,
                    title: format!("{} · 段落编辑", reopened.title),
                    target_page: "music".to_owned(),
                    version_token: music_notes_hash(&reread.notes, reread.bpm),
                    file_path: None,
                    saved: true,
                    reopenable: true,
                    adopted: false,
                },
                message: format!(
                    "已更新曲目《{}》第 {}–{} 小节：音符 {:?} → {:?}；BPM {} 不变，段落外音符未改，演奏时长约 {:.1} 秒；可从音乐工作室重开继续编辑或导出 WAV。",
                    reread.title,
                    start_bar,
                    start_bar - 1 + bar_count,
                    old_notes,
                    new_notes,
                    reread.bpm,
                    total_sec
                ),
                external_job_id: None,
                delivery_status: "artifact_verified".to_owned(),
            })
        }
        "export_music_wav" => {
            let get_str = |key: &str| -> Result<String, String> {
                ticket
                    .args_payload
                    .get(key)
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_owned)
                    .ok_or_else(|| format!("导出参数缺少 {key}"))
            };
            let project_id = get_str("projectId")?;
            let work_key = get_str("workKey")?;
            let track_id = work_key.strip_prefix("music:").unwrap_or("").to_owned();
            if track_id.is_empty() {
                return Err("目标作品不是音乐曲目".to_owned());
            }
            let mut track = music_list(root)
                .get("tracks")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|t| serde_json::from_value::<MusicTrack>(t.clone()).ok())
                        .find(|t| t.id == track_id)
                })
                .ok_or_else(|| format!("找不到音乐曲目 {track_id}"))?;
            if track.notes.is_empty() {
                return Err("曲目还没有音符，无法导出音频".to_owned());
            }
            let dir = root.join("music-exports");
            std::fs::create_dir_all(&dir).map_err(|e| format!("创建音频目录失败：{e}"))?;
            let hash = short_content_hash(&[
                &track
                    .notes
                    .iter()
                    .map(|n| n.to_string())
                    .collect::<Vec<_>>()
                    .join(","),
                &track.bpm.to_string(),
            ]);
            let out_path = dir.join(format!("music-{track_id}-{}.wav", &hash[..8]));
            write_music_wav(&out_path, &track.notes, track.bpm)?;
            let size = std::fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0);
            if size <= 44 {
                return Err("导出的 WAV 没有有效音频数据".to_owned());
            }
            track.audio_path = Some(out_path.to_string_lossy().to_string());
            music_save(root, track)?;
            let reread = music_list(root)
                .get("tracks")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|t| serde_json::from_value::<MusicTrack>(t.clone()).ok())
                        .find(|t| t.id == track_id)
                });
            let linked = reread.as_ref().and_then(|t| t.audio_path.as_deref())
                == Some(out_path.to_string_lossy().as_ref());
            let (reopened, _) = verify_work_reopenable_impl(root, &project_id, &work_key)?;
            return Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    work_key: reopened.work_key,
                    project_id: Some(project_id.clone()),
                    medium: "music".to_owned(),
                    id: reopened.id,
                    title: format!("{} · 音频", reopened.title),
                    target_page: "music".to_owned(),
                    version_token: short_content_hash(&[out_path.to_string_lossy().as_ref()]),
                    file_path: Some(out_path.to_string_lossy().to_string()),
                    saved: true,
                    reopenable: true,
                    adopted: false,
                },
                message: if linked {
                    format!(
                        "已导出曲目音频：{}（{} 字节），并记回曲目。",
                        out_path.display(),
                        size
                    )
                } else {
                    format!(
                        "已导出曲目音频 {}，但记回曲目失败；可重试导出补齐关联。",
                        out_path.display()
                    )
                },
                external_job_id: None,
                delivery_status: "artifact_verified".to_owned(),
            });
        }
        "update_music_notes" => {
            let get_str = |key: &str| -> Result<String, String> {
                ticket
                    .args_payload
                    .get(key)
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_owned)
                    .ok_or_else(|| format!("曲目参数缺少 {key}"))
            };
            let project_id = get_str("projectId")?;
            let work_key = get_str("workKey")?;
            let track_id = work_key.strip_prefix("music:").unwrap_or("").to_owned();
            if track_id.is_empty() {
                return Err("目标作品不是音乐曲目".to_owned());
            }
            let mut track = music_list(root)
                .get("tracks")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|t| serde_json::from_value::<MusicTrack>(t.clone()).ok())
                        .find(|t| t.id == track_id)
                })
                .ok_or_else(|| format!("找不到音乐曲目 {track_id}"))?;
            let notes: Vec<u16> = ticket
                .args_payload
                .get("notes")
                .and_then(|v| v.as_array())
                .map(|a| {
                    a.iter()
                        .filter_map(|x| x.as_u64())
                        .map(|x| x.min(127) as u16)
                        .collect()
                })
                .unwrap_or_default();
            if notes.is_empty() || notes.len() > 512 {
                return Err("音符数量需在 1..=512 之间".to_owned());
            }
            if notes.iter().any(|n| *n > 127) {
                return Err("音符值必须在 0..=127".to_owned());
            }
            let bpm = ticket
                .args_payload
                .get("bpm")
                .and_then(|v| v.as_u64())
                .map(|v| v as u32)
                .unwrap_or(track.bpm);
            if !(40..=240).contains(&bpm) {
                return Err("BPM 需在 40..=240 之间".to_owned());
            }
            let duration = ticket
                .args_payload
                .get("durationSec")
                .and_then(|v| v.as_u64())
                .map(|v| v as u32)
                .unwrap_or(track.duration_sec);
            if !(5..=600).contains(&duration) {
                return Err("时长需在 5..=600 秒之间".to_owned());
            }
            track.notes = notes.clone();
            track.bpm = bpm;
            track.duration_sec = duration;
            music_save(root, track)?;
            let reread = music_list(root)
                .get("tracks")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|t| serde_json::from_value::<MusicTrack>(t.clone()).ok())
                        .find(|t| t.id == track_id)
                })
                .ok_or_else(|| "写入后无法从曲目存储重新读到曲目".to_owned())?;
            if reread.notes != notes || reread.bpm != bpm {
                return Err("写入后重读的音符/速度与确认内容不一致，已停止并保留现场".to_owned());
            }
            let (reopened, _) = verify_work_reopenable_impl(root, &project_id, &work_key)?;
            return Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    work_key: reopened.work_key,
                    project_id: Some(project_id.clone()),
                    medium: "music".to_owned(),
                    id: reopened.id,
                    title: format!("曲目《{}》", reread.title),
                    target_page: "music".to_owned(),
                    version_token: reopened.version_token,
                    file_path: None,
                    saved: true,
                    reopenable: true,
                    adopted: false,
                },
                message: format!(
                    "已更新曲目《{}》：{} 个音符，BPM {}，时长 {} 秒；可从音乐工作室继续编辑。",
                    reread.title,
                    notes.len(),
                    bpm,
                    duration
                ),
                external_job_id: None,
                delivery_status: "artifact_verified".to_owned(),
            });
        }
        "create_music_track_draft" => {
            let track_id = ticket
                .work_key
                .strip_prefix("music:")
                .unwrap_or(&ticket.work_key);
            let tracks_val = music_list(root);
            let mut track = tracks_val
                .get("tracks")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|t| serde_json::from_value::<MusicTrack>(t.clone()).ok())
                        .find(|t| t.id == track_id)
                })
                .ok_or_else(|| format!("找不到音乐曲目 {track_id}"))?;
            let note = ticket
                .args_payload
                .get("arrangementNote")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            if track.arrangement.trim().is_empty() {
                track.arrangement = note.to_owned();
            } else {
                track.arrangement = format!("{}\n[编排草稿] {}", track.arrangement, note);
            }
            music_save(root, track)?;
            let (reopened, _) =
                verify_work_reopenable_impl(root, &ticket.project_id, &ticket.work_key)?;
            Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    work_key: reopened.work_key,
                    project_id: Some(ticket.project_id.clone()),
                    medium: "music".to_owned(),
                    id: reopened.id,
                    title: reopened.title,
                    target_page: "music".to_owned(),
                    version_token: reopened.version_token,
                    saved: true,
                    reopenable: true,
                    file_path: None,
                    adopted: false,
                },
                message: "已为音乐曲目追加编排草稿备注，并已核验可重新打开。".to_owned(),
                external_job_id: None,
                delivery_status: "artifact_verified".to_owned(),
            })
        }
        "submit_image_generation_task" => {
            let app_state = app.ok_or_else(|| {
                "生图任务队列（AppState）未就绪，无法提交给后台 Worker".to_owned()
            })?;
            // 幂等双保险：若当前 run_id 已绑定 external_job_id，严禁重复向付费队列下单
            {
                let rstore: DialogueRunStore = read_json_or(&runs_path(root));
                if let Some(existing_run) = rstore.runs.iter().find(|r| r.run_id == ticket.run_id) {
                    if let Some(ref existing_job_id) = existing_run.external_job_id {
                        return Err(format!(
                            "幂等拦截：运行记录 {} 已存在外部任务 {}，禁止重复提交。",
                            ticket.run_id, existing_job_id
                        ));
                    }
                }
            }
            let doc_id = ticket
                .work_key
                .strip_prefix("image-studio:")
                .unwrap_or(&ticket.work_key);
            let doc = design_db::load_document(root, doc_id)?
                .ok_or_else(|| format!("找不到设计工程 {doc_id}"))?;
            let prompt = ticket
                .args_payload
                .get("prompt")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_owned();
            let ratio = ticket
                .args_payload
                .get("ratio")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "缺少生图比例参数 ratio".to_owned())?
                .trim()
                .to_owned();
            let count = ticket
                .args_payload
                .get("count")
                .and_then(|v| v.as_u64())
                .ok_or_else(|| "缺少生图张数参数 count".to_owned())? as u8;
            let long_edge = ticket
                .args_payload
                .get("longEdge")
                .and_then(|v| v.as_u64())
                .unwrap_or(1024) as u32;
            let negative_prompt = ticket
                .args_payload
                .get("negativePrompt")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned);
            let source_image = ticket
                .args_payload
                .get("sourceImage")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned);

            let batch = crate::submit_job_of(
                app_state,
                crate::SubmitPayload {
                    prompt,
                    ratio: ratio.clone(),
                    long_edge,
                    count,
                    source_image,
                    source_images: None,
                    mask_image: None,
                    negative_prompt,
                    provider_id: None,
                },
            )?;
            let primary_job_id = batch
                .ids
                .first()
                .cloned()
                .ok_or_else(|| format!("生图任务入队失败：{}", batch.message))?;

            Ok(WriteToolOutcome {
                artifact: DialogueArtifactRef {
                    work_key: ticket.work_key.clone(),
                    project_id: Some(ticket.project_id.clone()),
                    medium: "image-studio".to_owned(),
                    id: doc.id,
                    title: format!("{} · 生图任务 {}", doc.title, primary_job_id),
                    target_page: "image".to_owned(),
                    version_token: format!("v-{}-{}", doc.schema_version, doc.updated_at),
                    saved: false,
                    reopenable: false,
                    file_path: None,
                    adopted: false,
                },
                message: format!(
                    "已提交至应用生图 Worker 队列（{}；比例 {ratio}，{count} 张，主任务 ID：{primary_job_id}）。当前仅代表任务已创建，尚未生成成品。",
                    batch.message
                ),
                external_job_id: Some(primary_job_id),
                delivery_status: "task_created".to_owned(),
            })
        }
        other => Err(format!("不支持的写工具: {other}")),
    }
}

