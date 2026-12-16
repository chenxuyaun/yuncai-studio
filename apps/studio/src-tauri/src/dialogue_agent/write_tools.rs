use super::*;

// 各工作室写工具的执行体。子模块保持私有，不会经 `use write_tools::*` 漏进 dialogue_agent 命名空间。
mod script;
mod novel;
mod comic;
mod character;
mod design;
mod image_jobs;
mod project_memory;
mod drawing;
mod video;
mod music;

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
        // 剧本
        "save_script_revision" => script::save_script_revision(app, root, ticket),
        // 小说
        "save_novel_revision" => novel::save_novel_revision(app, root, ticket),
        "continue_novel_chapter" => novel::continue_novel_chapter(app, root, ticket),
        "rewrite_novel_selection" => novel::rewrite_novel_selection(app, root, ticket),
        "create_novel_outline_draft" => novel::create_novel_outline_draft(app, root, ticket),
        "create_novel_chapter_draft" => novel::create_novel_chapter_draft(app, root, ticket),
        // 漫画
        "export_comic_pages" => comic::export_comic_pages(app, root, ticket),
        "generate_comic_panel_image" => comic::generate_comic_panel_image(app, root, ticket),
        "export_comic_storyboard" => comic::export_comic_storyboard(app, root, ticket),
        "update_comic_panel" => comic::update_comic_panel(app, root, ticket),
        "create_comic_storyboard_draft" => comic::create_comic_storyboard_draft(app, root, ticket),
        "apply_comic_panel_result" => comic::apply_comic_panel_result(app, root, ticket),
        "create_comic_from_character" => comic::create_comic_from_character(app, root, ticket),
        "create_comic_from_novel" => comic::create_comic_from_novel(app, root, ticket),
        // 角色卡
        "generate_character_image" => character::generate_character_image(app, root, ticket),
        "apply_character_image_result" => character::apply_character_image_result(app, root, ticket),
        "create_character_card" => character::create_character_card(app, root, ticket),
        "update_character_card_draft" => character::update_character_card_draft(app, root, ticket),
        // 设计画布
        "add_design_shape_node" => design::add_design_shape_node(app, root, ticket),
        "add_design_text_node" => design::add_design_text_node(app, root, ticket),
        "apply_design_image_result" => design::apply_design_image_result(app, root, ticket),
        "edit_design_image_region" => design::edit_design_image_region(app, root, ticket),
        "export_design_png" => design::export_design_png(app, root, ticket),
        "create_design_snapshot" => design::create_design_snapshot(app, root, ticket),
        "create_design_from_image" => design::create_design_from_image(app, root, ticket),
        // 跨工作室的出图任务与结果回填
        "apply_completed_image_results" => image_jobs::apply_completed_image_results(app, root, ticket),
        "submit_image_generation_task" => image_jobs::submit_image_generation_task(app, root, ticket),
        // 项目记忆
        "confirm_project_memory" => project_memory::confirm_project_memory(app, root, ticket),
        "forget_project_memory" => project_memory::forget_project_memory(app, root, ticket),
        // 绘制动画
        "render_drawing_animation" => drawing::render_drawing_animation(app, root, ticket),
        "create_drawing_from_image" => drawing::create_drawing_from_image(app, root, ticket),
        // 视频
        "create_video_from_character" => video::create_video_from_character(app, root, ticket),
        "create_video_from_image" => video::create_video_from_image(app, root, ticket),
        "render_video_project" => video::render_video_project(app, root, ticket),
        "update_video_shots" => video::update_video_shots(app, root, ticket),
        "update_video_project_settings" => video::update_video_project_settings(app, root, ticket),
        "create_autocut_project" => video::create_autocut_project(app, root, ticket),
        "create_local_motion_project" => video::create_local_motion_project(app, root, ticket),
        "create_video_project_draft" => video::create_video_project_draft(app, root, ticket),
        // 音乐
        "update_music_section" => music::update_music_section(app, root, ticket),
        "export_music_wav" => music::export_music_wav(app, root, ticket),
        "update_music_notes" => music::update_music_notes(app, root, ticket),
        "create_music_track_draft" => music::create_music_track_draft(app, root, ticket),
        other => Err(format!("不支持的写工具: {other}")),
    }
}

