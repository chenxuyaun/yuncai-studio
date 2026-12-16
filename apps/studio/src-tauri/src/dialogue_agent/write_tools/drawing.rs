//! 写工具 · 绘制动画：2 个工具的执行体。
//!
//! 由 `write_tools::execute_write_tool` 在通过 Bot 授权、参数 schema 与版本基线校验后分发进来；
//! 这里只做各工具自己的业务写入。每个函数 `#[inline(never)]`，防止 LLVM 把它们内联回一个巨型函数。

use super::*;

#[inline(never)]
pub(super) fn render_drawing_animation(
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

#[inline(never)]
pub(super) fn create_drawing_from_image(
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
