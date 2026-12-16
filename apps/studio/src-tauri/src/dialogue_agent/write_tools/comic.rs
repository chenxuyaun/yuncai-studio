//! 写工具 · 漫画：8 个工具的执行体。
//!
//! 由 `write_tools::execute_write_tool` 在通过 Bot 授权、参数 schema 与版本基线校验后分发进来；
//! 这里只做各工具自己的业务写入。每个函数 `#[inline(never)]`，防止 LLVM 把它们内联回一个巨型函数。

use super::*;

#[inline(never)]
pub(super) fn export_comic_pages(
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

#[inline(never)]
pub(super) fn generate_comic_panel_image(
    app: Option<&crate::AppState>,
    root: &Path,
    ticket: &DialogueApprovalTicket,
) -> Result<WriteToolOutcome, String> {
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

#[inline(never)]
pub(super) fn export_comic_storyboard(
    _app: Option<&crate::AppState>,
    root: &Path,
    ticket: &DialogueApprovalTicket,
) -> Result<WriteToolOutcome, String> {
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

#[inline(never)]
pub(super) fn update_comic_panel(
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

#[inline(never)]
pub(super) fn create_comic_storyboard_draft(
    _app: Option<&crate::AppState>,
    root: &Path,
    ticket: &DialogueApprovalTicket,
) -> Result<WriteToolOutcome, String> {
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

#[inline(never)]
pub(super) fn apply_comic_panel_result(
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

#[inline(never)]
pub(super) fn create_comic_from_character(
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

#[inline(never)]
pub(super) fn create_comic_from_novel(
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
