//! 写工具 · 设计画布：7 个工具的执行体。
//!
//! 由 `write_tools::execute_write_tool` 在通过 Bot 授权、参数 schema 与版本基线校验后分发进来；
//! 这里只做各工具自己的业务写入。每个函数 `#[inline(never)]`，防止 LLVM 把它们内联回一个巨型函数。

use super::*;

#[inline(never)]
pub(super) fn add_design_shape_node(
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

#[inline(never)]
pub(super) fn add_design_text_node(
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

#[inline(never)]
pub(super) fn apply_design_image_result(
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

#[inline(never)]
pub(super) fn edit_design_image_region(
    app: Option<&crate::AppState>,
    root: &Path,
    ticket: &DialogueApprovalTicket,
) -> Result<WriteToolOutcome, String> {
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

#[inline(never)]
pub(super) fn export_design_png(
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

#[inline(never)]
pub(super) fn create_design_snapshot(
    _app: Option<&crate::AppState>,
    root: &Path,
    ticket: &DialogueApprovalTicket,
) -> Result<WriteToolOutcome, String> {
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

#[inline(never)]
pub(super) fn create_design_from_image(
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
