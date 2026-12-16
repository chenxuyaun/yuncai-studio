use super::*;

// ── 项目与作品上下文加载（严格隔离） ──────────────────────────────────────

pub fn load_projects_from_disk_checked(root: &Path) -> Result<Vec<ProjectManifestDisk>, String> {
    let path = root.join("workspace").join("projects.json");
    if !path.exists() {
        return Ok(Vec::new());
    }
    let raw = std::fs::read_to_string(&path)
        .map_err(|e| format!("PROJECT_INDEX_UNREADABLE::读取项目索引失败：{e}"))?;
    if raw.trim().is_empty() {
        return Ok(Vec::new());
    }
    serde_json::from_str::<Vec<ProjectManifestDisk>>(&raw).map_err(|e| {
        format!("PROJECT_INDEX_CORRUPT::项目索引格式损坏，请检查 workspace/projects.json：{e}")
    })
}

pub fn load_projects_from_disk(root: &Path) -> Vec<ProjectManifestDisk> {
    load_projects_from_disk_checked(root).unwrap_or_default()
}

pub fn projects_list(root: &Path) -> Result<Value, String> {
    let projects = load_projects_from_disk_checked(root)?;
    Ok(json!({ "projects": projects }))
}

pub fn projects_create(root: &Path, name: Option<&str>) -> Result<Value, String> {
    let path = root.join("workspace").join("projects.json");
    let _guard = store_mutex().lock();
    let _file = crate::store_lock::FileLock::acquire(&path)?;
    let mut projects = load_projects_from_disk_checked(root)?;
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or_else(|_| now_secs() * 1000);
    let clean_name = name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(80).collect::<String>())
        .unwrap_or_else(|| {
            let dt = chrono::Local::now();
            format!("创作 {}", dt.format("%Y-%m-%d %H:%M"))
        });
    let manifest = ProjectManifestDisk {
        schema_version: 1,
        project_id: format!("wsp-{}", &new_id("p")[2..]),
        name: clean_name,
        created_at: now_ms,
        updated_at: now_ms,
    };
    projects.push(manifest.clone());
    write_json_atomic(&path, &projects)?;
    Ok(json!({ "project": manifest, "projects": projects }))
}

pub fn projects_rename(root: &Path, project_id: &str, name: &str) -> Result<Value, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("INVALID_INPUT::项目名称不能为空".to_owned());
    }
    let path = root.join("workspace").join("projects.json");
    let _guard = store_mutex().lock();
    let _file = crate::store_lock::FileLock::acquire(&path)?;
    let mut projects = load_projects_from_disk_checked(root)?;
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or_else(|_| now_secs() * 1000);
    let Some(target) = projects.iter_mut().find(|p| p.project_id == project_id) else {
        return Err("PROJECT_NOT_FOUND::找不到指定项目".to_owned());
    };
    target.name = trimmed.chars().take(80).collect();
    target.updated_at = now_ms;
    write_json_atomic(&path, &projects)?;
    Ok(json!({ "projects": projects }))
}

pub fn projects_migrate_local(
    root: &Path,
    items: Vec<ProjectManifestDisk>,
) -> Result<Value, String> {
    if items.is_empty() {
        return projects_list(root);
    }
    let path = root.join("workspace").join("projects.json");
    let _guard = store_mutex().lock();
    let _file = crate::store_lock::FileLock::acquire(&path)?;
    let mut projects = load_projects_from_disk_checked(root)?;
    let mut migrated = 0usize;
    for item in items {
        let pid = item.project_id.trim();
        if pid.is_empty() || projects.iter().any(|p| p.project_id == pid) {
            continue;
        }
        let now_ms = now_secs() * 1000;
        projects.push(ProjectManifestDisk {
            schema_version: 1,
            project_id: pid.to_owned(),
            name: if item.name.trim().is_empty() {
                "未命名创作".to_owned()
            } else {
                item.name.trim().chars().take(80).collect()
            },
            created_at: if item.created_at > 0 {
                item.created_at
            } else {
                now_ms
            },
            updated_at: if item.updated_at > 0 {
                item.updated_at
            } else {
                now_ms
            },
        });
        migrated += 1;
    }
    if migrated > 0 {
        write_json_atomic(&path, &projects)?;
    }
    Ok(json!({ "projects": projects, "migrated": migrated }))
}

pub(super) fn work_link_map(root: &Path) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    if let Ok(links) = design_db::list_work_links(root) {
        for l in links {
            if !l.work_key.is_empty() && !l.project_id.is_empty() {
                map.insert(l.work_key, l.project_id);
            }
        }
    }
    map
}

pub(super) fn history_images(root: &Path) -> Vec<yz_kernel::HistoryEntry> {
    yz_kernel::HistoryDb::open(&root.join("history.sqlite3"))
        .and_then(|db| db.list(200))
        .unwrap_or_default()
}

pub(super) fn history_image(root: &Path, id: &str) -> Option<yz_kernel::HistoryEntry> {
    history_images(root).into_iter().find(|e| e.id == id)
}

#[inline(never)]
fn collect_text_and_visual_works(
    root: &Path,
    links: &BTreeMap<String, String>,
    works: &mut Vec<ScopedWorkSummary>,
) {
    // 1. 小说
    if let Some(books) = novel_list(root).get("books").and_then(|v| v.as_array()) {
        for b in books {
            if let Ok(book) = serde_json::from_value::<NovelBook>(b.clone()) {
                let wk = format!("novel:{}", book.id);
                let total_words: usize = book.chapters.iter().map(|c| c.words).sum();
                let state_sig = sha256_hex(&format!(
                    "{}:{}:{}:{}",
                    book.title,
                    book.summary,
                    book.chapters.len(),
                    total_words
                ));
                works.push(ScopedWorkSummary {
                    project_id: links.get(&wk).cloned(),
                    work_key: wk,
                    id: book.id,
                    medium: "novel".to_owned(),
                    title: book.title,
                    subtitle: format!("{} 章 · {} 字", book.chapters.len(), total_words),
                    target_page: "novel".to_owned(),
                    updated_at: book.updated_at,
                    version_token: format!("v-{}-{}", book.updated_at, &state_sig[..8]),
                    reopenable: true,
                });
            }
        }
    }

    // 2. 绘制动画工程（工程文件是事实源，索引只是缓存）
    let drawing_projects =
        crate::drawing_anim::list_projects(root).unwrap_or_else(|_| json!({ "projects": [] }));
    if let Some(projects) = drawing_projects
        .get("projects")
        .and_then(|x| x.as_array())
        .cloned()
    {
        for p in projects.iter() {
            let id = p.get("id").and_then(|v| v.as_str()).unwrap_or("");
            if id.is_empty() {
                continue;
            }
            let wk = format!("drawing:{id}");
            let pid = p
                .get("projectId")
                .and_then(|v| v.as_str())
                .map(str::to_owned)
                .or_else(|| links.get(&wk).cloned());
            works.push(ScopedWorkSummary {
                project_id: pid,
                work_key: wk,
                id: id.to_owned(),
                medium: "drawing".to_owned(),
                title: p
                    .get("title")
                    .and_then(|v| v.as_str())
                    .unwrap_or("绘制动画工程")
                    .to_owned(),
                subtitle: format!(
                    "{} 笔 · {:.1}s · {} 次导出",
                    p.get("strokeCount").and_then(|v| v.as_u64()).unwrap_or(0),
                    p.get("durationSec").and_then(|v| v.as_f64()).unwrap_or(0.0),
                    p.get("exportCount").and_then(|v| v.as_u64()).unwrap_or(0)
                ),
                target_page: "drawing".to_owned(),
                updated_at: p.get("updatedAt").and_then(|v| v.as_u64()).unwrap_or(0),
                version_token: format!(
                    "v-{}-{}",
                    p.get("updatedAt").and_then(|v| v.as_u64()).unwrap_or(0),
                    p.get("strokeCount").and_then(|v| v.as_u64()).unwrap_or(0)
                ),
                reopenable: true,
            });
        }
    }

    // 3. 生图历史（后端 history.sqlite3，图片类交接的来源）
    for entry in history_images(root) {
        let wk = format!("image:{}", entry.id);
        if !entry.asset_path.exists() {
            continue;
        }
        works.push(ScopedWorkSummary {
            project_id: links.get(&wk).cloned(),
            work_key: wk,
            id: entry.id.clone(),
            medium: "image".to_owned(),
            title: {
                let prompt = entry.prompt.trim();
                if prompt.is_empty() {
                    format!("成图 {}", &entry.id[..entry.id.len().min(8)])
                } else {
                    prompt.chars().take(36).collect()
                }
            },
            subtitle: format!(
                "{}×{} · {}",
                entry.width.unwrap_or(0),
                entry.height.unwrap_or(0),
                if entry.operation == yz_kernel::ImageOperation::Edit {
                    "edit"
                } else {
                    "generate"
                }
            ),
            target_page: "image".to_owned(),
            updated_at: 0,
            version_token: short_content_hash(&[
                &entry.asset_path.to_string_lossy(),
                &entry.created_at,
            ]),
            reopenable: true,
        });
    }

    // 4. 图像/设计工程
    if let Ok(docs) = design_db::list_documents(root, None) {
        for doc in docs {
            let wk = format!("image-studio:{}", doc.id);
            let pid = if doc.project_id.trim().is_empty() {
                links.get(&wk).cloned()
            } else {
                Some(doc.project_id.clone())
            };
            works.push(ScopedWorkSummary {
                project_id: pid,
                work_key: wk,
                id: doc.id,
                medium: "image-studio".to_owned(),
                title: doc.title,
                subtitle: format!("schema v{}", doc.schema_version),
                target_page: "image".to_owned(),
                updated_at: doc.updated_at.max(0) as u64,
                version_token: format!("v-{}-{}", doc.schema_version, doc.updated_at),
                reopenable: true,
            });
        }
    }
}

#[inline(never)]
fn collect_comic_and_video_works(
    root: &Path,
    links: &BTreeMap<String, String>,
    works: &mut Vec<ScopedWorkSummary>,
) {
    // 3. 漫画
    if let Some(comics) = comic_list(root).get("projects").and_then(|v| v.as_array()) {
        for c in comics {
            if let Ok(comic) = serde_json::from_value::<ComicProject>(c.clone()) {
                let wk = format!("comic:{}", comic.id);
                let done_panels = comic
                    .panels
                    .iter()
                    .filter(|p| {
                        p.image_path
                            .as_deref()
                            .map(|s| !s.trim().is_empty())
                            .unwrap_or(false)
                    })
                    .count();
                works.push(ScopedWorkSummary {
                    project_id: links.get(&wk).cloned(),
                    work_key: wk,
                    id: comic.id,
                    medium: "comic".to_owned(),
                    title: comic.title,
                    subtitle: format!("{} 格（{} 格已出图）", comic.panels.len(), done_panels),
                    target_page: "comic".to_owned(),
                    updated_at: comic.updated_at,
                    version_token: format!("v-{}", comic.updated_at),
                    reopenable: true,
                });
            }
        }
    }

    // 4. 视频工程
    if let Some(vids) = video_project_list(root)
        .get("projects")
        .and_then(|v| v.as_array())
    {
        for v in vids {
            let id = v
                .get("id")
                .and_then(|x| x.as_str())
                .unwrap_or_default()
                .to_owned();
            if id.is_empty() {
                continue;
            }
            let title = v
                .get("title")
                .and_then(|x| x.as_str())
                .unwrap_or("未命名视频")
                .to_owned();
            let clips = v
                .get("clips")
                .and_then(|x| x.as_array())
                .map(|a| a.len())
                .unwrap_or(0);
            let updated_at = v.get("updatedAt").and_then(|x| x.as_u64()).unwrap_or(0);
            let version_token = serde_json::from_value::<VideoProjectRecord>(v.clone())
                .map(|rec| video_project_version(&rec))
                .unwrap_or_else(|_| format!("v-{updated_at}"));
            let wk = format!("video-project:{id}");
            works.push(ScopedWorkSummary {
                project_id: links.get(&wk).cloned(),
                work_key: wk,
                id,
                medium: "video-project".to_owned(),
                title,
                subtitle: format!("{clips} 个镜头片段"),
                target_page: "video".to_owned(),
                updated_at,
                version_token,
                reopenable: true,
            });
        }
    }
}

#[inline(never)]
fn collect_music_character_knowledge_works(
    root: &Path,
    links: &BTreeMap<String, String>,
    works: &mut Vec<ScopedWorkSummary>,
) {
    // 5. 音乐
    if let Some(tracks) = music_list(root).get("tracks").and_then(|v| v.as_array()) {
        for t in tracks {
            let id = t
                .get("id")
                .and_then(|x| x.as_str())
                .unwrap_or_default()
                .to_owned();
            if id.is_empty() {
                continue;
            }
            let title = t
                .get("title")
                .and_then(|x| x.as_str())
                .unwrap_or("未命名曲目")
                .to_owned();
            let style = t
                .get("style")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_owned();
            let created_at = t.get("createdAt").and_then(|x| x.as_u64()).unwrap_or(0);
            let wk = format!("music:{id}");
            works.push(ScopedWorkSummary {
                project_id: links.get(&wk).cloned(),
                work_key: wk,
                id,
                medium: "music".to_owned(),
                title,
                subtitle: if style.is_empty() {
                    "音乐作品".to_owned()
                } else {
                    style
                },
                target_page: "music".to_owned(),
                updated_at: created_at,
                version_token: format!("v-{created_at}"),
                reopenable: true,
            });
        }
    }

    // 6. 角色卡
    if let Some(chars) = character_list(root).get("items").and_then(|v| v.as_array()) {
        for ch in chars {
            if let Ok(card) = serde_json::from_value::<CharacterCard>(ch.clone()) {
                let wk = format!("character:{}", card.id);
                works.push(ScopedWorkSummary {
                    project_id: links.get(&wk).cloned(),
                    work_key: wk,
                    id: card.id,
                    medium: "character".to_owned(),
                    title: card.name,
                    subtitle: format!("{} · {}", card.role, card.archetype),
                    target_page: "character".to_owned(),
                    updated_at: card.updated_at,
                    version_token: format!("v-{}", card.updated_at),
                    reopenable: true,
                });
            }
        }
    }

    // 7. 知识文档
    if let Some(docs) = knowledge_list(root).get("docs").and_then(|v| v.as_array()) {
        for d in docs {
            let id = d
                .get("id")
                .and_then(|x| x.as_str())
                .unwrap_or_default()
                .to_owned();
            if id.is_empty() {
                continue;
            }
            let title = d
                .get("title")
                .and_then(|x| x.as_str())
                .unwrap_or("未命名知识")
                .to_owned();
            let category = d
                .get("category")
                .and_then(|x| x.as_str())
                .unwrap_or("知识")
                .to_owned();
            let updated_at = d.get("updatedAt").and_then(|x| x.as_u64()).unwrap_or(0);
            let wk = format!("knowledge:{id}");
            works.push(ScopedWorkSummary {
                project_id: links.get(&wk).cloned(),
                work_key: wk,
                id,
                medium: "knowledge".to_owned(),
                title,
                subtitle: category,
                target_page: "knowledge".to_owned(),
                updated_at,
                version_token: format!("v-{updated_at}"),
                reopenable: true,
            });
        }
    }
}

pub(super) fn list_all_works_internal(root: &Path) -> Vec<ScopedWorkSummary> {
    let links = work_link_map(root);
    let mut works = Vec::new();
    collect_text_and_visual_works(root, &links, &mut works);
    collect_comic_and_video_works(root, &links, &mut works);
    collect_music_character_knowledge_works(root, &links, &mut works);
    works
}

pub fn scoped_works_for_project(root: &Path, project_id: &str) -> Vec<ScopedWorkSummary> {
    list_all_works_internal(root)
        .into_iter()
        .filter(|w| w.project_id.as_deref() == Some(project_id))
        .collect()
}

pub fn dialogue_context_overview_checked(
    root: &Path,
    project_id: Option<&str>,
) -> Result<Value, String> {
    let projects = load_projects_from_disk_checked(root)?;
    let all_works = list_all_works_internal(root);
    let scoped_works: Vec<ScopedWorkSummary> =
        match project_id.map(str::trim).filter(|s| !s.is_empty()) {
            Some(pid) => all_works
                .into_iter()
                .filter(|w| w.project_id.as_deref() == Some(pid))
                .collect(),
            None => Vec::new(),
        };
    Ok(json!({
        "projects": projects,
        "scopedWorks": scoped_works,
        "tools": tool_registry(),
    }))
}

pub fn dialogue_context_overview(root: &Path, project_id: Option<&str>) -> Value {
    dialogue_context_overview_checked(root, project_id).unwrap_or_else(|_| {
        json!({
            "projects": [],
            "scopedWorks": [],
            "tools": tool_registry(),
        })
    })
}

pub fn dialogue_bind_context(
    root: &Path,
    thread_id: &str,
    project_id: Option<&str>,
    work_key: Option<&str>,
) -> Result<Value, String> {
    let clean_pid = project_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let clean_wk = work_key
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);

    // 校验：如果同时传了 project_id 与 work_key，必须验证 work_key 确实属于 project_id
    if let (Some(pid), Some(wk)) = (&clean_pid, &clean_wk) {
        let all = list_all_works_internal(root);
        if let Some(work) = all.iter().find(|w| &w.work_key == wk) {
            if work.project_id.as_deref() != Some(pid.as_str()) {
                return Err(format!("作品 {wk} 不属于当前项目 {pid}，已拒绝跨项目绑定"));
            }
        }
    }

    let _guard = store_mutex().lock();
    let path = saios_store::dialogue_path(root);
    let _file = crate::store_lock::FileLock::acquire(&path)?;
    let mut store = ensure_dialogue_store(root);
    let thread = store
        .threads
        .iter_mut()
        .find(|t| t.id == thread_id)
        .ok_or_else(|| "对话线程不存在".to_owned())?;
    thread.project_id = clean_pid.clone();
    thread.work_key = clean_wk.clone();
    thread.updated_at = now_secs();
    write_json_atomic(&path, &store)?;
    Ok(json!({
        "threads": store.threads,
        "boundProjectId": clean_pid,
        "boundWorkKey": clean_wk,
    }))
}
