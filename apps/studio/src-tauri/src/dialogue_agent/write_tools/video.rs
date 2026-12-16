//! 写工具 · 视频：8 个工具的执行体。
//!
//! 由 `write_tools::execute_write_tool` 在通过 Bot 授权、参数 schema 与版本基线校验后分发进来；
//! 这里只做各工具自己的业务写入。每个函数 `#[inline(never)]`，防止 LLVM 把它们内联回一个巨型函数。

use super::*;

#[inline(never)]
pub(super) fn create_video_from_character(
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

#[inline(never)]
pub(super) fn create_video_from_image(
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

#[inline(never)]
pub(super) fn render_video_project(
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

#[inline(never)]
pub(super) fn update_video_shots(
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

#[inline(never)]
pub(super) fn update_video_project_settings(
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

#[inline(never)]
pub(super) fn create_autocut_project(
    _app: Option<&crate::AppState>,
    root: &Path,
    ticket: &DialogueApprovalTicket,
) -> Result<WriteToolOutcome, String> {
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

#[inline(never)]
pub(super) fn create_local_motion_project(
    _app: Option<&crate::AppState>,
    root: &Path,
    ticket: &DialogueApprovalTicket,
) -> Result<WriteToolOutcome, String> {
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

#[inline(never)]
pub(super) fn create_video_project_draft(
    _app: Option<&crate::AppState>,
    root: &Path,
    ticket: &DialogueApprovalTicket,
) -> Result<WriteToolOutcome, String> {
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
