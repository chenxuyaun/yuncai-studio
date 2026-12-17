use super::*;

// 各工作室写工具的执行体。子模块保持私有，不会经 `use write_tools::*` 漏进 dialogue_agent 命名空间。
mod character;
mod comic;
mod design;
mod drawing;
mod image_jobs;
mod music;
mod novel;
mod project_memory;
mod script;
mod video;

// ── 写工具（需单次作用域审批 + 版本冲突校验 + 可重开核验） ─────────────────

pub(super) fn current_work_version(
    root: &Path,
    project_id: &str,
    work_key: &str,
) -> Result<String, String> {
    let (work, _) = verify_work_reopenable_impl(root, project_id, work_key)?;
    Ok(work.version_token)
}

#[inline(never)]
fn arg_str(ticket: &DialogueApprovalTicket, prefix: &str, key: &str) -> Result<String, String> {
    ticket
        .args_payload
        .get(key)
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| format!("{prefix}缺少 {key}"))
}

#[inline(never)]
fn find_video_project(root: &Path, id: &str) -> Option<VideoProjectRecord> {
    video_project_list(root)
        .get("projects")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .filter_map(|p| serde_json::from_value::<VideoProjectRecord>(p.clone()).ok())
                .find(|p| p.id == id)
        })
}

#[inline(never)]
fn find_comic(root: &Path, id: &str) -> Option<ComicProject> {
    comic_list(root)
        .get("projects")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .filter_map(|c| serde_json::from_value::<ComicProject>(c.clone()).ok())
                .find(|c| c.id == id)
        })
}

#[inline(never)]
fn find_novel_book(root: &Path, id: &str) -> Option<NovelBook> {
    novel_list(root)
        .get("books")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .filter_map(|b| serde_json::from_value::<NovelBook>(b.clone()).ok())
                .find(|b| b.id == id)
        })
}

#[derive(Default)]
enum ArtifactTitle<'a> {
    #[default]
    Reopened,
    Suffix(&'a str),
    Custom(String),
}

#[derive(Default)]
struct ReopenedArtifactOpts<'a> {
    title: ArtifactTitle<'a>,
    version_token: Option<String>,
    file_path: Option<String>,
    external_job_id: Option<String>,
}

#[inline(never)]
fn reopened_outcome(
    root: &Path,
    project_id: &str,
    work_key: &str,
    message: String,
    opts: ReopenedArtifactOpts<'_>,
) -> Result<WriteToolOutcome, String> {
    let (reopened, _) = verify_work_reopenable_impl(root, project_id, work_key)?;
    let title = match opts.title {
        ArtifactTitle::Reopened => reopened.title,
        ArtifactTitle::Suffix(suffix) => format!("{} · {suffix}", reopened.title),
        ArtifactTitle::Custom(custom) => custom,
    };
    Ok(WriteToolOutcome {
        artifact: DialogueArtifactRef {
            work_key: reopened.work_key,
            project_id: Some(project_id.to_owned()),
            medium: reopened.medium,
            id: reopened.id,
            title,
            target_page: reopened.target_page,
            version_token: opts.version_token.unwrap_or(reopened.version_token),
            file_path: opts.file_path,
            saved: true,
            reopenable: true,
            adopted: false,
        },
        message,
        external_job_id: opts.external_job_id,
        delivery_status: "artifact_verified".to_owned(),
    })
}

#[inline(never)]
fn ensure_no_external_job(root: &Path, ticket: &DialogueApprovalTicket) -> Result<(), String> {
    let rstore: DialogueRunStore = read_json_or(&runs_path(root));
    if let Some(existing_run) = rstore.runs.iter().find(|r| r.run_id == ticket.run_id) {
        if let Some(ref existing_job_id) = existing_run.external_job_id {
            return Err(format!(
                "幂等拦截：运行记录 {} 已存在外部任务 {}，禁止重复提交。",
                ticket.run_id, existing_job_id
            ));
        }
    }
    Ok(())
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

/// 这些写工具不按整部作品的 `updatedAt` 版本做基线校验（各自在执行体里用更精确的内容哈希校验，
/// 或者目标是新建 / 跨作品交接）。名字必须都是已注册的写工具，由 `catalog_tests` 保证。
pub(super) const SKIP_WORK_VERSION_CHECK: &[&str] = &[
    "save_novel_revision",
    "create_character_card",
    "confirm_project_memory",
    "forget_project_memory",
    "create_comic_from_novel",
    "create_comic_from_character",
    "create_video_from_image",
    "create_design_from_image",
    "create_video_from_character",
    "create_drawing_from_image",
    "apply_completed_image_results",
];

/// 写工具名 → 执行体。**与 `tool_registry()` 里的写工具一一对应**，由 `catalog_tests` 保证。
pub(super) type WriteHandler = fn(
    Option<&crate::AppState>,
    &Path,
    &DialogueApprovalTicket,
) -> Result<WriteToolOutcome, String>;

pub(super) static WRITE_HANDLERS: &[(&str, WriteHandler)] = &[
    // 剧本
    ("save_script_revision", script::save_script_revision),
    // 小说
    ("save_novel_revision", novel::save_novel_revision),
    ("continue_novel_chapter", novel::continue_novel_chapter),
    ("rewrite_novel_selection", novel::rewrite_novel_selection),
    (
        "create_novel_outline_draft",
        novel::create_novel_outline_draft,
    ),
    (
        "create_novel_chapter_draft",
        novel::create_novel_chapter_draft,
    ),
    // 漫画
    ("export_comic_pages", comic::export_comic_pages),
    (
        "generate_comic_panel_image",
        comic::generate_comic_panel_image,
    ),
    ("export_comic_storyboard", comic::export_comic_storyboard),
    ("update_comic_panel", comic::update_comic_panel),
    (
        "create_comic_storyboard_draft",
        comic::create_comic_storyboard_draft,
    ),
    ("apply_comic_panel_result", comic::apply_comic_panel_result),
    (
        "create_comic_from_character",
        comic::create_comic_from_character,
    ),
    ("create_comic_from_novel", comic::create_comic_from_novel),
    // 角色卡
    (
        "generate_character_image",
        character::generate_character_image,
    ),
    (
        "apply_character_image_result",
        character::apply_character_image_result,
    ),
    ("create_character_card", character::create_character_card),
    (
        "update_character_card_draft",
        character::update_character_card_draft,
    ),
    // 设计画布
    ("add_design_shape_node", design::add_design_shape_node),
    ("add_design_text_node", design::add_design_text_node),
    (
        "apply_design_image_result",
        design::apply_design_image_result,
    ),
    ("edit_design_image_region", design::edit_design_image_region),
    ("export_design_png", design::export_design_png),
    ("create_design_snapshot", design::create_design_snapshot),
    ("create_design_from_image", design::create_design_from_image),
    // 跨工作室的出图任务与结果回填
    (
        "apply_completed_image_results",
        image_jobs::apply_completed_image_results,
    ),
    (
        "submit_image_generation_task",
        image_jobs::submit_image_generation_task,
    ),
    // 项目记忆
    (
        "confirm_project_memory",
        project_memory::confirm_project_memory,
    ),
    (
        "forget_project_memory",
        project_memory::forget_project_memory,
    ),
    // 绘制动画
    (
        "render_drawing_animation",
        drawing::render_drawing_animation,
    ),
    (
        "create_drawing_from_image",
        drawing::create_drawing_from_image,
    ),
    // 视频
    (
        "create_video_from_character",
        video::create_video_from_character,
    ),
    ("create_video_from_image", video::create_video_from_image),
    ("render_video_project", video::render_video_project),
    ("update_video_shots", video::update_video_shots),
    (
        "update_video_project_settings",
        video::update_video_project_settings,
    ),
    ("create_autocut_project", video::create_autocut_project),
    (
        "create_local_motion_project",
        video::create_local_motion_project,
    ),
    (
        "create_video_project_draft",
        video::create_video_project_draft,
    ),
    // 音乐
    ("update_music_section", music::update_music_section),
    ("export_music_wav", music::export_music_wav),
    ("update_music_notes", music::update_music_notes),
    ("create_music_track_draft", music::create_music_track_draft),
];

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
    if !SKIP_WORK_VERSION_CHECK.contains(&ticket.tool_name.as_str()) {
        let latest_version = current_work_version(root, &ticket.project_id, &ticket.work_key)?;
        if latest_version != ticket.base_version {
            return Err(format!(
                "版本冲突：作品 {} 已更新（审批基线 {}，当前 {}）。已保留原内容，请重新发起确认。",
                ticket.work_key, ticket.base_version, latest_version
            ));
        }
    }

    match WRITE_HANDLERS
        .iter()
        .find(|(name, _)| *name == ticket.tool_name)
    {
        Some((_, handler)) => handler(app, root, ticket),
        None => Err(format!("不支持的写工具: {}", ticket.tool_name)),
    }
}

#[cfg(test)]
mod catalog_tests {
    //! 工具清单一致性：注册表（`tool_registry()`）、写工具表（`WRITE_HANDLERS`）、
    //! 只读工具表（`READONLY_HANDLERS`）三份清单必须对得上。新增 / 删除工具时漏改任何一处，这里会直接失败。
    use super::*;
    use std::collections::BTreeSet;

    /// 已注册、但还没有执行体的只读工具。**只减不增**：补上实现或从注册表删掉后，
    /// `known_gaps_are_still_gaps` 会失败，提醒你把名字从这里移走。目前为空，新增工具请直接补执行体。
    const KNOWN_UNIMPLEMENTED_READONLY: &[&str] = &[];

    fn registered(executor: ToolExecutor) -> BTreeSet<String> {
        tool_registry()
            .into_iter()
            .filter(|t| t.executor == executor)
            .map(|t| t.name)
            .collect()
    }

    fn handler_names<T>(table: &[(&str, T)]) -> BTreeSet<String> {
        let mut seen = BTreeSet::new();
        for (name, _) in table {
            assert!(
                seen.insert((*name).to_owned()),
                "执行体表里重复登记了工具 {name}"
            );
        }
        seen
    }

    fn set(names: &[&str]) -> BTreeSet<String> {
        names.iter().map(|n| (*n).to_owned()).collect()
    }

    #[test]
    fn write_handlers_match_registered_write_tools() {
        let expected = registered(ToolExecutor::Write);
        let actual = handler_names(WRITE_HANDLERS);
        let missing: Vec<_> = expected.difference(&actual).collect();
        let extra: Vec<_> = actual.difference(&expected).collect();
        assert!(
            missing.is_empty() && extra.is_empty(),
            "写工具清单不一致：已注册但没有执行体 {missing:?}；有执行体但未注册（或 executor 非 write） {extra:?}"
        );
    }

    #[test]
    fn readonly_handlers_match_registered_readonly_tools() {
        let expected: BTreeSet<String> =
            &registered(ToolExecutor::Readonly) - &set(KNOWN_UNIMPLEMENTED_READONLY);
        let actual = handler_names(READONLY_HANDLERS);
        let missing: Vec<_> = expected.difference(&actual).collect();
        let extra: Vec<_> = actual.difference(&expected).collect();
        assert!(
            missing.is_empty() && extra.is_empty(),
            "只读工具清单不一致：已注册但没有执行体 {missing:?}；有执行体但未注册（或 executor 非 readonly） {extra:?}"
        );
    }

    #[test]
    fn known_gaps_are_still_gaps() {
        let registered_ro = registered(ToolExecutor::Readonly);
        let handled = handler_names(READONLY_HANDLERS);
        for name in KNOWN_UNIMPLEMENTED_READONLY {
            assert!(
                registered_ro.contains(*name),
                "{name} 已不在注册表的只读工具里：请把它从 KNOWN_UNIMPLEMENTED_READONLY 删掉"
            );
            assert!(
                !handled.contains(*name),
                "{name} 已经有执行体了：请把它从 KNOWN_UNIMPLEMENTED_READONLY 删掉"
            );
        }
    }

    #[test]
    fn special_write_tools_are_registered_and_not_dispatched() {
        let handoffs = registered(ToolExecutor::Handoff);
        assert!(
            !handoffs.is_empty(),
            "注册表中应至少声明一个 executor=handoff 的工具"
        );
        let write_handled = handler_names(WRITE_HANDLERS);
        let readonly_handled = handler_names(READONLY_HANDLERS);
        for name in &handoffs {
            assert!(
                !write_handled.contains(name),
                "handoff 工具 {name} 不应出现在 WRITE_HANDLERS 里"
            );
            assert!(
                !readonly_handled.contains(name),
                "handoff 工具 {name} 不应出现在 READONLY_HANDLERS 里"
            );
        }
    }

    #[test]
    fn skip_version_check_list_names_real_write_tools() {
        let handled = handler_names(WRITE_HANDLERS);
        let mut seen = BTreeSet::new();
        for name in SKIP_WORK_VERSION_CHECK {
            assert!(
                seen.insert(*name),
                "SKIP_WORK_VERSION_CHECK 里重复列了 {name}"
            );
            assert!(
                handled.contains(*name),
                "SKIP_WORK_VERSION_CHECK 里的 {name} 不是已登记的写工具（拼错或已删除？）"
            );
        }
    }
}
