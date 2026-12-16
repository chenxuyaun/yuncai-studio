use super::*;

// ── 阶段 5：可治理记忆（作用域隔离 + 用户确认 + 遗忘） ─────────────────────

pub fn dialogue_memory_list(root: &Path, project_id: Option<&str>) -> Result<Value, String> {
    let pid = project_id.map(str::trim).filter(|s| !s.is_empty());
    let rows = design_db::query_kernel_memories(root, pid, None)?;
    let items: Vec<Value> = rows
        .into_iter()
        .filter(|m| pid.map(|p| m.domain == p).unwrap_or(true))
        .map(|m| {
            json!({
                "id": m.id,
                "projectId": m.domain,
                "scope": m.kind,
                "category": m.key,
                "content": m.value,
                "confidence": m.confidence,
                "confirmed": m.source == "user_confirmed",
                "updatedAt": m.updated_at,
            })
        })
        .collect();
    Ok(json!({ "memories": items }))
}

pub fn dialogue_memory_confirm(
    root: &Path,
    project_id: &str,
    scope: &str,
    category: &str,
    content: &str,
) -> Result<Value, String> {
    let pid = project_id.trim();
    let text = content.trim();
    if pid.is_empty() || text.is_empty() {
        return Err("项目 ID 与记忆内容不能为空".to_owned());
    }
    let normalized_scope = match scope.trim() {
        "project_fact" | "brand_rule" | "user_preference" | "thread_context" => scope.trim(),
        _ => "project_fact",
    };
    let (confidence, source) = if normalized_scope == "user_preference" {
        (0.55, "ai_inferred")
    } else {
        (1.0, "user_confirmed")
    };
    let id = format!(
        "mem-{}",
        &sha256_hex(&format!("{pid}:{normalized_scope}:{text}"))[..12]
    );
    design_db::upsert_kernel_memory(
        root,
        &id,
        pid,
        normalized_scope,
        if category.trim().is_empty() {
            "general"
        } else {
            category.trim()
        },
        text,
        confidence,
        source,
        None,
    )?;
    dialogue_memory_list(root, Some(pid))
}

pub fn dialogue_memory_forget(root: &Path, memory_id: &str) -> Result<Value, String> {
    design_db::forget_kernel_memory(root, memory_id)?;
    Ok(json!({ "forgotten": memory_id }))
}

