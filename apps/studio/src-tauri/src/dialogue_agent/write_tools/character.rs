//! 写工具 · 角色卡：4 个工具的执行体。
//!
//! 由 `write_tools::execute_write_tool` 在通过 Bot 授权、参数 schema 与版本基线校验后分发进来；
//! 这里只做各工具自己的业务写入。每个函数 `#[inline(never)]`，防止 LLVM 把它们内联回一个巨型函数。

use super::*;

#[inline(never)]
pub(super) fn generate_character_image(
    app: Option<&crate::AppState>,
    root: &Path,
    ticket: &DialogueApprovalTicket,
) -> Result<WriteToolOutcome, String> {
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

#[inline(never)]
pub(super) fn apply_character_image_result(
    app: Option<&crate::AppState>,
    root: &Path,
    ticket: &DialogueApprovalTicket,
) -> Result<WriteToolOutcome, String> {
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

#[inline(never)]
pub(super) fn create_character_card(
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

#[inline(never)]
pub(super) fn update_character_card_draft(
    _app: Option<&crate::AppState>,
    root: &Path,
    ticket: &DialogueApprovalTicket,
) -> Result<WriteToolOutcome, String> {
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
