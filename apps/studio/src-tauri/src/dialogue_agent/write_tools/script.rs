//! 写工具 · 剧本：1 个工具的执行体。
//!
//! 由 `write_tools::execute_write_tool` 在通过 Bot 授权、参数 schema 与版本基线校验后分发进来；
//! 这里只做各工具自己的业务写入。每个函数 `#[inline(never)]`，防止 LLVM 把它们内联回一个巨型函数。

use super::*;

#[inline(never)]
pub(super) fn save_script_revision(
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
