//! 写工具 · 项目记忆：2 个工具的执行体。
//!
//! 由 `write_tools::execute_write_tool` 在通过 Bot 授权、参数 schema 与版本基线校验后分发进来；
//! 这里只做各工具自己的业务写入。每个函数 `#[inline(never)]`，防止 LLVM 把它们内联回一个巨型函数。

use super::*;

#[inline(never)]
pub(super) fn confirm_project_memory(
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

#[inline(never)]
pub(super) fn forget_project_memory(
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
