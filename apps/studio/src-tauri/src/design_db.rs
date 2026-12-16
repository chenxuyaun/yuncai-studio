//! 云章 Creative Document Engine 存储层（Phase 1 · M2）：
//! - SQLite（WAL 模式）保存项目、DesignDocument 工程、版本快照与素材引用关系；
//! - 文件系统采用 SHA-256 内容寻址（CAS）存储图片/媒体大文件，自动去重；
//! - 删除工程只清理引用记录，引用计数归零后才允许回收物理文件。

use std::path::{Path, PathBuf};

use base64::Engine as _;
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignAssetMeta {
    pub sha256: String,
    pub file_path: String,
    pub original_name: String,
    pub mime: String,
    pub bytes: u64,
    pub width: u32,
    pub height: u32,
    pub created_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignDocSummary {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub schema_version: i64,
    pub has_autosave: bool,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignDocRecord {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub schema_version: i64,
    pub doc_json: String,
    pub autosave_json: Option<String>,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignVersionRecord {
    pub id: String,
    pub doc_id: String,
    pub label: String,
    pub doc_json: String,
    pub created_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetCollectionRecord {
    pub id: String,
    pub kind: String,
    pub name: String,
    pub spec_json: String,
    pub asset_ids: Vec<String>,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KernelMemoryRecord {
    pub id: String,
    pub domain: String,
    pub kind: String,
    pub key: String,
    pub value: String,
    pub confidence: f64,
    pub source: String,
    pub expires_at: Option<i64>,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KernelRunRecord {
    pub id: String,
    pub goal: String,
    pub domain: String,
    pub status: String,
    pub state_json: String,
    pub updated_at: i64,
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn open_db(root: &Path) -> Result<Connection, String> {
    std::fs::create_dir_all(root).map_err(|e| format!("创建数据目录失败：{e}"))?;
    let db_path = root.join("design_studio.sqlite");
    let conn = Connection::open(&db_path).map_err(|e| format!("打开工程数据库失败：{e}"))?;
    conn.execute_batch(
        "PRAGMA journal_mode=WAL;
         PRAGMA foreign_keys=ON;
         CREATE TABLE IF NOT EXISTS design_projects (
           id TEXT PRIMARY KEY,
           name TEXT NOT NULL,
           created_at INTEGER NOT NULL,
           updated_at INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS design_documents (
           id TEXT PRIMARY KEY,
           project_id TEXT NOT NULL,
           title TEXT NOT NULL,
           schema_version INTEGER NOT NULL,
           doc_json TEXT NOT NULL,
           autosave_json TEXT,
           updated_at INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS design_assets (
           sha256 TEXT PRIMARY KEY,
           file_path TEXT NOT NULL,
           original_name TEXT NOT NULL,
           mime TEXT NOT NULL,
           bytes INTEGER NOT NULL,
           width INTEGER NOT NULL,
           height INTEGER NOT NULL,
           created_at INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS design_asset_refs (
           doc_id TEXT NOT NULL,
           asset_sha256 TEXT NOT NULL,
           PRIMARY KEY (doc_id, asset_sha256)
         );
         CREATE TABLE IF NOT EXISTS design_versions (
           id TEXT PRIMARY KEY,
           doc_id TEXT NOT NULL,
           label TEXT NOT NULL,
           doc_json TEXT NOT NULL,
           created_at INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS asset_collections (
           id TEXT PRIMARY KEY,
           kind TEXT NOT NULL,
           name TEXT NOT NULL,
           spec_json TEXT NOT NULL,
           asset_ids_json TEXT NOT NULL,
           updated_at INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS kernel_memories (
           id TEXT PRIMARY KEY,
           domain TEXT NOT NULL,
           kind TEXT NOT NULL,
           key TEXT NOT NULL,
           value TEXT NOT NULL,
           confidence REAL NOT NULL,
           source TEXT NOT NULL,
           expires_at INTEGER,
           updated_at INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS kernel_runs (
           id TEXT PRIMARY KEY,
           goal TEXT NOT NULL,
           domain TEXT NOT NULL,
           status TEXT NOT NULL,
           state_json TEXT NOT NULL,
           updated_at INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS project_work_links (
           work_key TEXT PRIMARY KEY,
           project_id TEXT NOT NULL,
           medium TEXT NOT NULL,
           updated_at INTEGER NOT NULL
         );",
    )
    .map_err(|e| format!("初始化工程表结构失败：{e}"))?;
    Ok(conn)
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

/// 按文件内容识别图片格式，扩展名只作为 SVG 的辅助线索。
/// 识别不了就返回 `None`，由调用方明确拒绝——不再把未知字节默认命名成 `.png`。
pub(crate) fn detect_image_format(
    name: &str,
    bytes: &[u8],
) -> Option<(&'static str, &'static str)> {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Some(("png", "image/png"));
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some(("jpg", "image/jpeg"));
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some(("gif", "image/gif"));
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some(("webp", "image/webp"));
    }
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(".svg") && bytes.windows(4).take(512).any(|window| window == b"<svg") {
        return Some(("svg", "image/svg+xml"));
    }
    None
}

fn ext_and_mime(name: &str, bytes: &[u8]) -> Result<(&'static str, &'static str), String> {
    detect_image_format(name, bytes).ok_or_else(|| {
        "不是受支持的图片格式（仅 PNG、JPEG、WebP、GIF、SVG），请重新导出后再试".to_owned()
    })
}

/// 将字节写入 SHA-256 CAS 存储并入库（同内容自动去重）。
pub fn import_asset_bytes(
    root: &Path,
    bytes: &[u8],
    original_name: &str,
) -> Result<DesignAssetMeta, String> {
    if bytes.is_empty() {
        return Err("素材内容为空".to_owned());
    }
    if bytes.len() as u64 > yz_kernel::MAX_SOURCE_IMAGE_BYTES {
        return Err(format!(
            "素材超过 {}MB 上限",
            yz_kernel::MAX_SOURCE_IMAGE_BYTES / 1024 / 1024
        ));
    }
    let hash = sha256_hex(bytes);
    let (ext, mime) = ext_and_mime(original_name, bytes)?;
    let shard = &hash[..2];
    let cas_dir = root.join("assets").join("cas").join(shard);
    std::fs::create_dir_all(&cas_dir).map_err(|e| format!("创建 CAS 目录失败：{e}"))?;
    let cas_path = cas_dir.join(format!("{hash}.{ext}"));
    if !cas_path.exists() {
        std::fs::write(&cas_path, bytes).map_err(|e| format!("写入 CAS 文件失败：{e}"))?;
    }
    let (width, height) = image::image_dimensions(&cas_path).unwrap_or((0, 0));
    let file_path = cas_path.to_string_lossy().into_owned();
    let ts = now_ms();
    let conn = open_db(root)?;
    conn.execute(
        "INSERT INTO design_assets (sha256, file_path, original_name, mime, bytes, width, height, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(sha256) DO NOTHING",
        params![
            hash,
            file_path,
            original_name,
            mime,
            bytes.len() as i64,
            width as i64,
            height as i64,
            ts
        ],
    )
    .map_err(|e| format!("写入素材元数据失败：{e}"))?;
    get_asset(root, &hash)?.ok_or_else(|| "写入素材后读取失败".to_owned())
}

pub fn import_asset_base64(
    root: &Path,
    data_base64: &str,
    original_name: &str,
) -> Result<DesignAssetMeta, String> {
    let raw = data_base64
        .trim()
        .split_once("base64,")
        .map(|(_, b)| b)
        .unwrap_or_else(|| data_base64.trim());
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(raw)
        .map_err(|e| format!("素材 base64 解码失败：{e}"))?;
    import_asset_bytes(root, &bytes, original_name)
}

pub fn import_asset_file(root: &Path, path: &Path) -> Result<DesignAssetMeta, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("读取本地素材失败：{e}"))?;
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("asset.png");
    import_asset_bytes(root, &bytes, name)
}

pub fn get_asset(root: &Path, sha256: &str) -> Result<Option<DesignAssetMeta>, String> {
    let conn = open_db(root)?;
    let mut stmt = conn
        .prepare(
            "SELECT sha256, file_path, original_name, mime, bytes, width, height, created_at
             FROM design_assets WHERE sha256 = ?1",
        )
        .map_err(|e| format!("查询素材失败：{e}"))?;
    let mut rows = stmt
        .query_map(params![sha256], |row| {
            Ok(DesignAssetMeta {
                sha256: row.get(0)?,
                file_path: row.get(1)?,
                original_name: row.get(2)?,
                mime: row.get(3)?,
                bytes: row.get::<_, i64>(4)?.max(0) as u64,
                width: row.get::<_, i64>(5)?.max(0) as u32,
                height: row.get::<_, i64>(6)?.max(0) as u32,
                created_at: row.get(7)?,
            })
        })
        .map_err(|e| format!("读取素材失败：{e}"))?;
    Ok(rows.next().transpose().map_err(|e| e.to_string())?)
}

pub fn list_assets(root: &Path, query: Option<&str>) -> Result<Vec<DesignAssetMeta>, String> {
    let conn = open_db(root)?;
    let q = query.unwrap_or("").trim().to_ascii_lowercase();
    let mut stmt = conn
        .prepare(
            "SELECT sha256, file_path, original_name, mime, bytes, width, height, created_at
             FROM design_assets ORDER BY created_at DESC LIMIT 200",
        )
        .map_err(|e| format!("列出素材失败：{e}"))?;
    let rows = stmt
        .query_map([], |row| {
            Ok(DesignAssetMeta {
                sha256: row.get(0)?,
                file_path: row.get(1)?,
                original_name: row.get(2)?,
                mime: row.get(3)?,
                bytes: row.get::<_, i64>(4)?.max(0) as u64,
                width: row.get::<_, i64>(5)?.max(0) as u32,
                height: row.get::<_, i64>(6)?.max(0) as u32,
                created_at: row.get(7)?,
            })
        })
        .map_err(|e| format!("读取素材列表失败：{e}"))?;
    let mut out = Vec::new();
    for item in rows {
        let meta = item.map_err(|e| e.to_string())?;
        if q.is_empty() || meta.original_name.to_ascii_lowercase().contains(&q) {
            out.push(meta);
        }
    }
    Ok(out)
}

/// 原子保存 DesignDocument 并刷新素材引用计数表；同时清除未确认的 autosave。
pub fn save_document(
    root: &Path,
    id: &str,
    project_id: &str,
    title: &str,
    schema_version: i64,
    doc_json: &str,
    asset_ids: &[String],
) -> Result<DesignDocSummary, String> {
    let mut conn = open_db(root)?;
    let tx = conn
        .transaction()
        .map_err(|e| format!("开启事务失败：{e}"))?;
    let ts = now_ms();
    tx.execute(
        "INSERT INTO design_documents (id, project_id, title, schema_version, doc_json, autosave_json, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, NULL, ?6)
         ON CONFLICT(id) DO UPDATE SET
           project_id = excluded.project_id,
           title = excluded.title,
           schema_version = excluded.schema_version,
           doc_json = excluded.doc_json,
           autosave_json = NULL,
           updated_at = excluded.updated_at",
        params![id, project_id, title, schema_version, doc_json, ts],
    )
    .map_err(|e| format!("保存工程失败：{e}"))?;

    tx.execute(
        "DELETE FROM design_asset_refs WHERE doc_id = ?1",
        params![id],
    )
    .map_err(|e| format!("更新素材引用失败：{e}"))?;
    for sha in asset_ids {
        let s = sha.trim();
        if !s.is_empty() && !s.starts_with("legacy:") {
            tx.execute(
                "INSERT OR IGNORE INTO design_asset_refs (doc_id, asset_sha256) VALUES (?1, ?2)",
                params![id, s],
            )
            .map_err(|e| format!("写入素材引用失败：{e}"))?;
        }
    }
    tx.commit().map_err(|e| format!("提交工程事务失败：{e}"))?;
    Ok(DesignDocSummary {
        id: id.to_owned(),
        project_id: project_id.to_owned(),
        title: title.to_owned(),
        schema_version,
        has_autosave: false,
        updated_at: ts,
    })
}

/// 写入自动保存检查点（崩溃恢复用，不覆盖已确认的 doc_json）。
/// 若该工程尚未做过首次手动保存（UPDATE 命中 0 行），自动补建可恢复锚点行，避免首次编辑丢稿。
pub fn autosave_document(root: &Path, id: &str, autosave_json: &str) -> Result<(), String> {
    let conn = open_db(root)?;
    let changed = conn
        .execute(
            "UPDATE design_documents SET autosave_json = ?2 WHERE id = ?1",
            params![id, autosave_json],
        )
        .map_err(|e| format!("自动保存失败：{e}"))?;
    if changed == 0 {
        let parsed = serde_json::from_str::<serde_json::Value>(autosave_json).ok();
        let project_id = parsed
            .as_ref()
            .and_then(|v| v.get("projectId"))
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("default");
        let title = parsed
            .as_ref()
            .and_then(|v| v.get("title"))
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("未命名设计工程");
        let schema_version = parsed
            .as_ref()
            .and_then(|v| v.get("schemaVersion"))
            .and_then(|v| v.as_i64())
            .unwrap_or(1);
        let ts = now_ms();
        conn.execute(
            "INSERT INTO design_documents (id, project_id, title, schema_version, doc_json, autosave_json, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6)",
            params![id, project_id, title, schema_version, autosave_json, ts],
        )
        .map_err(|e| format!("初始化自动保存锚点失败：{e}"))?;
    }
    Ok(())
}

pub fn load_document(root: &Path, id: &str) -> Result<Option<DesignDocRecord>, String> {
    let conn = open_db(root)?;
    let mut stmt = conn
        .prepare(
            "SELECT id, project_id, title, schema_version, doc_json, autosave_json, updated_at
             FROM design_documents WHERE id = ?1",
        )
        .map_err(|e| format!("查询工程失败：{e}"))?;
    let mut rows = stmt
        .query_map(params![id], |row| {
            Ok(DesignDocRecord {
                id: row.get(0)?,
                project_id: row.get(1)?,
                title: row.get(2)?,
                schema_version: row.get(3)?,
                doc_json: row.get(4)?,
                autosave_json: row.get(5)?,
                updated_at: row.get(6)?,
            })
        })
        .map_err(|e| format!("读取工程失败：{e}"))?;
    Ok(rows.next().transpose().map_err(|e| e.to_string())?)
}

pub fn list_documents(
    root: &Path,
    project_id: Option<&str>,
) -> Result<Vec<DesignDocSummary>, String> {
    let conn = open_db(root)?;
    let mut stmt = conn
        .prepare(
            "SELECT id, project_id, title, schema_version, autosave_json IS NOT NULL, updated_at
             FROM design_documents ORDER BY updated_at DESC LIMIT 100",
        )
        .map_err(|e| format!("列出工程失败：{e}"))?;
    let rows = stmt
        .query_map([], |row| {
            Ok(DesignDocSummary {
                id: row.get(0)?,
                project_id: row.get(1)?,
                title: row.get(2)?,
                schema_version: row.get(3)?,
                has_autosave: row.get(4)?,
                updated_at: row.get(5)?,
            })
        })
        .map_err(|e| format!("读取工程列表失败：{e}"))?;
    let mut out = Vec::new();
    for item in rows {
        let doc = item.map_err(|e| e.to_string())?;
        if project_id.is_none_or(|pid| doc.project_id == pid) {
            out.push(doc);
        }
    }
    Ok(out)
}

pub fn delete_document(root: &Path, id: &str) -> Result<(), String> {
    let mut conn = open_db(root)?;
    let tx = conn
        .transaction()
        .map_err(|e| format!("开启事务失败：{e}"))?;
    tx.execute(
        "DELETE FROM design_asset_refs WHERE doc_id = ?1",
        params![id],
    )
    .map_err(|e| format!("清理素材引用失败：{e}"))?;
    tx.execute("DELETE FROM design_versions WHERE doc_id = ?1", params![id])
        .map_err(|e| format!("清理版本快照失败：{e}"))?;
    tx.execute("DELETE FROM design_documents WHERE id = ?1", params![id])
        .map_err(|e| format!("删除工程失败：{e}"))?;
    tx.commit().map_err(|e| format!("提交删除事务失败：{e}"))?;
    Ok(())
}

/// 垃圾回收：仅清理没有任何工程引用的孤立素材文件与记录。
pub fn gc_orphan_assets(root: &Path) -> Result<u32, String> {
    let conn = open_db(root)?;
    let mut stmt = conn
        .prepare(
            "SELECT a.sha256, a.file_path FROM design_assets a
             LEFT JOIN design_asset_refs r ON a.sha256 = r.asset_sha256
             WHERE r.asset_sha256 IS NULL",
        )
        .map_err(|e| format!("扫描孤立素材失败：{e}"))?;
    let orphans: Vec<(String, String)> = stmt
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(|e| format!("读取孤立素材失败：{e}"))?
        .filter_map(Result::ok)
        .collect();
    drop(stmt);

    let mut removed = 0u32;
    for (sha, path_str) in orphans {
        let path = PathBuf::from(&path_str);
        if path.exists() {
            let _ = std::fs::remove_file(&path);
        }
        if conn
            .execute("DELETE FROM design_assets WHERE sha256 = ?1", params![sha])
            .is_ok()
        {
            removed += 1;
        }
    }
    Ok(removed)
}

pub fn create_snapshot(
    root: &Path,
    doc_id: &str,
    label: &str,
    doc_json: &str,
) -> Result<DesignVersionRecord, String> {
    let conn = open_db(root)?;
    let id = format!("ver-{}", uuid::Uuid::new_v4().simple());
    let ts = now_ms();
    conn.execute(
        "INSERT INTO design_versions (id, doc_id, label, doc_json, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![id, doc_id, label, doc_json, ts],
    )
    .map_err(|e| format!("创建版本快照失败：{e}"))?;
    Ok(DesignVersionRecord {
        id,
        doc_id: doc_id.to_owned(),
        label: label.to_owned(),
        doc_json: doc_json.to_owned(),
        created_at: ts,
    })
}

pub fn list_snapshots(root: &Path, doc_id: &str) -> Result<Vec<DesignVersionRecord>, String> {
    let conn = open_db(root)?;
    let mut stmt = conn
        .prepare(
            "SELECT id, doc_id, label, doc_json, created_at FROM design_versions
             WHERE doc_id = ?1 ORDER BY created_at DESC LIMIT 50",
        )
        .map_err(|e| format!("查询版本快照失败：{e}"))?;
    let rows = stmt
        .query_map(params![doc_id], |row| {
            Ok(DesignVersionRecord {
                id: row.get(0)?,
                doc_id: row.get(1)?,
                label: row.get(2)?,
                doc_json: row.get(3)?,
                created_at: row.get(4)?,
            })
        })
        .map_err(|e| format!("读取版本快照失败：{e}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

pub fn save_collection(
    root: &Path,
    id: &str,
    kind: &str,
    name: &str,
    spec_json: &str,
    asset_ids: &[String],
) -> Result<AssetCollectionRecord, String> {
    let conn = open_db(root)?;
    let ts = now_ms();
    let ids_json = serde_json::to_string(asset_ids).unwrap_or_else(|_| "[]".to_owned());
    conn.execute(
        "INSERT INTO asset_collections (id, kind, name, spec_json, asset_ids_json, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(id) DO UPDATE SET
           kind = excluded.kind,
           name = excluded.name,
           spec_json = excluded.spec_json,
           asset_ids_json = excluded.asset_ids_json,
           updated_at = excluded.updated_at",
        params![id, kind, name, spec_json, ids_json, ts],
    )
    .map_err(|e| format!("保存资产集失败：{e}"))?;
    Ok(AssetCollectionRecord {
        id: id.to_owned(),
        kind: kind.to_owned(),
        name: name.to_owned(),
        spec_json: spec_json.to_owned(),
        asset_ids: asset_ids.to_vec(),
        updated_at: ts,
    })
}

pub fn list_collections(
    root: &Path,
    kind: Option<&str>,
) -> Result<Vec<AssetCollectionRecord>, String> {
    let conn = open_db(root)?;
    let mut stmt = conn
        .prepare(
            "SELECT id, kind, name, spec_json, asset_ids_json, updated_at
             FROM asset_collections ORDER BY updated_at DESC LIMIT 100",
        )
        .map_err(|e| format!("列出资产集失败：{e}"))?;
    let rows = stmt
        .query_map([], |row| {
            let ids_raw: String = row.get(4)?;
            let asset_ids: Vec<String> = serde_json::from_str(&ids_raw).unwrap_or_default();
            Ok(AssetCollectionRecord {
                id: row.get(0)?,
                kind: row.get(1)?,
                name: row.get(2)?,
                spec_json: row.get(3)?,
                asset_ids,
                updated_at: row.get(5)?,
            })
        })
        .map_err(|e| format!("读取资产集失败：{e}"))?;
    let mut out = Vec::new();
    for item in rows {
        let rec = item.map_err(|e| e.to_string())?;
        if kind.is_none_or(|k| rec.kind == k) {
            out.push(rec);
        }
    }
    Ok(out)
}

pub fn delete_collection(root: &Path, id: &str) -> Result<(), String> {
    let conn = open_db(root)?;
    conn.execute("DELETE FROM asset_collections WHERE id = ?1", params![id])
        .map_err(|e| format!("删除资产集失败：{e}"))?;
    Ok(())
}

/// 长期记忆写入/更新：用户显式确认（user_confirmed）优先级高于 AI 推断（ai_inferred）。
pub fn upsert_kernel_memory(
    root: &Path,
    id: &str,
    domain: &str,
    kind: &str,
    key: &str,
    value: &str,
    confidence: f64,
    source: &str,
    expires_at: Option<i64>,
) -> Result<KernelMemoryRecord, String> {
    let conn = open_db(root)?;
    let ts = now_ms();
    let conf = confidence.clamp(0.0, 1.0);
    // 若已有 user_confirmed 记录而本次是 ai_inferred，则拒绝静默覆盖用户确认事实
    if source == "ai_inferred" {
        let existing_source: Option<String> = conn
            .query_row(
                "SELECT source FROM kernel_memories WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .ok();
        if existing_source.as_deref() == Some("user_confirmed") {
            return query_kernel_memories(root, Some(domain), None)?
                .into_iter()
                .find(|m| m.id == id)
                .ok_or_else(|| "记忆记录不存在".to_owned());
        }
    }
    conn.execute(
        "INSERT INTO kernel_memories (id, domain, kind, key, value, confidence, source, expires_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT(id) DO UPDATE SET
           domain = excluded.domain,
           kind = excluded.kind,
           key = excluded.key,
           value = excluded.value,
           confidence = excluded.confidence,
           source = excluded.source,
           expires_at = excluded.expires_at,
           updated_at = excluded.updated_at",
        params![id, domain, kind, key, value, conf, source, expires_at, ts],
    )
    .map_err(|e| format!("写入长期记忆失败：{e}"))?;
    Ok(KernelMemoryRecord {
        id: id.to_owned(),
        domain: domain.to_owned(),
        kind: kind.to_owned(),
        key: key.to_owned(),
        value: value.to_owned(),
        confidence: conf,
        source: source.to_owned(),
        expires_at,
        updated_at: ts,
    })
}

pub fn query_kernel_memories(
    root: &Path,
    domain: Option<&str>,
    query: Option<&str>,
) -> Result<Vec<KernelMemoryRecord>, String> {
    let conn = open_db(root)?;
    let now = now_ms();
    let q = query.unwrap_or("").trim().to_ascii_lowercase();
    let mut stmt = conn
        .prepare(
            "SELECT id, domain, kind, key, value, confidence, source, expires_at, updated_at
             FROM kernel_memories
             WHERE expires_at IS NULL OR expires_at > ?1
             ORDER BY CASE WHEN source = 'user_confirmed' THEN 0 ELSE 1 END, confidence DESC, updated_at DESC
             LIMIT 100",
        )
        .map_err(|e| format!("查询长期记忆失败：{e}"))?;
    let rows = stmt
        .query_map(params![now], |row| {
            Ok(KernelMemoryRecord {
                id: row.get(0)?,
                domain: row.get(1)?,
                kind: row.get(2)?,
                key: row.get(3)?,
                value: row.get(4)?,
                confidence: row.get(5)?,
                source: row.get(6)?,
                expires_at: row.get(7)?,
                updated_at: row.get(8)?,
            })
        })
        .map_err(|e| format!("读取长期记忆失败：{e}"))?;
    let mut out = Vec::new();
    for item in rows {
        let rec = item.map_err(|e| e.to_string())?;
        if domain.is_some_and(|d| !d.is_empty() && rec.domain != d && rec.domain != "global") {
            continue;
        }
        if !q.is_empty()
            && !rec.key.to_ascii_lowercase().contains(&q)
            && !rec.value.to_ascii_lowercase().contains(&q)
        {
            continue;
        }
        out.push(rec);
    }
    Ok(out)
}

pub fn forget_kernel_memory(root: &Path, id: &str) -> Result<(), String> {
    let conn = open_db(root)?;
    conn.execute("DELETE FROM kernel_memories WHERE id = ?1", params![id])
        .map_err(|e| format!("遗忘记忆失败：{e}"))?;
    Ok(())
}

pub fn prune_expired_memories(root: &Path) -> Result<u32, String> {
    let conn = open_db(root)?;
    let affected = conn
        .execute(
            "DELETE FROM kernel_memories WHERE expires_at IS NOT NULL AND expires_at <= ?1",
            params![now_ms()],
        )
        .map_err(|e| format!("清理过期记忆失败：{e}"))?;
    Ok(affected as u32)
}

pub fn save_kernel_run(
    root: &Path,
    id: &str,
    goal: &str,
    domain: &str,
    status: &str,
    state_json: &str,
) -> Result<KernelRunRecord, String> {
    let conn = open_db(root)?;
    let ts = now_ms();
    conn.execute(
        "INSERT INTO kernel_runs (id, goal, domain, status, state_json, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(id) DO UPDATE SET
           goal = excluded.goal,
           domain = excluded.domain,
           status = excluded.status,
           state_json = excluded.state_json,
           updated_at = excluded.updated_at",
        params![id, goal, domain, status, state_json, ts],
    )
    .map_err(|e| format!("保存智能内核检查点失败：{e}"))?;
    Ok(KernelRunRecord {
        id: id.to_owned(),
        goal: goal.to_owned(),
        domain: domain.to_owned(),
        status: status.to_owned(),
        state_json: state_json.to_owned(),
        updated_at: ts,
    })
}

pub fn list_kernel_runs(root: &Path) -> Result<Vec<KernelRunRecord>, String> {
    let conn = open_db(root)?;
    let mut stmt = conn
        .prepare(
            "SELECT id, goal, domain, status, state_json, updated_at
             FROM kernel_runs ORDER BY updated_at DESC LIMIT 30",
        )
        .map_err(|e| format!("列出内核任务失败：{e}"))?;
    let rows = stmt
        .query_map([], |row| {
            Ok(KernelRunRecord {
                id: row.get(0)?,
                goal: row.get(1)?,
                domain: row.get(2)?,
                status: row.get(3)?,
                state_json: row.get(4)?,
                updated_at: row.get(5)?,
            })
        })
        .map_err(|e| format!("读取内核任务失败：{e}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectWorkLinkRecord {
    pub work_key: String,
    pub project_id: String,
    pub medium: String,
    pub updated_at: i64,
}

pub fn list_work_links(root: &Path) -> Result<Vec<ProjectWorkLinkRecord>, String> {
    let conn = open_db(root)?;
    let mut stmt = conn
        .prepare(
            "SELECT work_key, project_id, medium, updated_at
             FROM project_work_links ORDER BY updated_at DESC",
        )
        .map_err(|e| format!("查询作品归属失败：{e}"))?;
    let rows = stmt
        .query_map([], |row| {
            Ok(ProjectWorkLinkRecord {
                work_key: row.get(0)?,
                project_id: row.get(1)?,
                medium: row.get(2)?,
                updated_at: row.get(3)?,
            })
        })
        .map_err(|e| format!("读取作品归属失败：{e}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

pub fn set_work_link(
    root: &Path,
    work_key: &str,
    project_id: Option<&str>,
    medium: &str,
) -> Result<Vec<ProjectWorkLinkRecord>, String> {
    let key = work_key.trim();
    if key.is_empty() {
        return Err("作品标识不能为空".to_owned());
    }
    let conn = open_db(root)?;
    let pid = project_id.map(str::trim).filter(|s| !s.is_empty());
    match pid {
        Some(project_id) => {
            let ts = now_ms();
            conn.execute(
                "INSERT INTO project_work_links (work_key, project_id, medium, updated_at)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(work_key) DO UPDATE SET
                   project_id = excluded.project_id,
                   medium = excluded.medium,
                   updated_at = excluded.updated_at",
                params![key, project_id, medium, ts],
            )
            .map_err(|e| format!("保存作品归属失败：{e}"))?;
        }
        None => {
            conn.execute(
                "DELETE FROM project_work_links WHERE work_key = ?1",
                params![key],
            )
            .map_err(|e| format!("移除作品归属失败：{e}"))?;
        }
    }
    drop(conn);
    list_work_links(root)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_real_image_formats_and_rejects_unknown_bytes() {
        let png = b"\x89PNG\r\n\x1a\nrest";
        let jpeg = b"\xFF\xD8\xFF\xE0rest";
        let gif = b"GIF89arest";
        let webp = b"RIFF\x00\x00\x00\x00WEBPrest";
        let svg = b"<?xml version=\"1.0\"?><svg></svg>";
        assert_eq!(
            detect_image_format("x.png", png),
            Some(("png", "image/png"))
        );
        assert_eq!(
            detect_image_format("x.jpg", jpeg),
            Some(("jpg", "image/jpeg"))
        );
        assert_eq!(
            detect_image_format("x.gif", gif),
            Some(("gif", "image/gif"))
        );
        assert_eq!(
            detect_image_format("x.webp", webp),
            Some(("webp", "image/webp"))
        );
        assert_eq!(
            detect_image_format("x.svg", svg),
            Some(("svg", "image/svg+xml"))
        );
        // 改扩展名/文本内容不能冒充图片；未知格式明确拒绝，不再默认 .png。
        assert_eq!(detect_image_format("fake.png", b"not an image"), None);
        assert_eq!(detect_image_format("fake.svg", b"<html></html>"), None);
    }

    #[test]
    fn cas_dedups_identical_assets_and_respects_ref_counting() {
        let root =
            std::env::temp_dir().join(format!("yuncai-designdb-{}", uuid::Uuid::new_v4().simple()));
        let bytes = b"\x89PNG\r\n\x1a\nfake-png-content";
        let a1 = import_asset_bytes(&root, bytes, "perfume.png").expect("import 1");
        let a2 = import_asset_bytes(&root, bytes, "perfume-copy.png").expect("import 2");
        assert_eq!(a1.sha256, a2.sha256);
        assert_eq!(a1.file_path, a2.file_path);

        save_document(&root, "d1", "p1", "海报1", 1, "{}", &[a1.sha256.clone()]).expect("save d1");
        save_document(&root, "d2", "p1", "海报2", 1, "{}", &[a1.sha256.clone()]).expect("save d2");

        // 删掉 d1 后，d2 仍在引用该素材 → GC 不能删除
        delete_document(&root, "d1").expect("del d1");
        assert_eq!(gc_orphan_assets(&root).expect("gc1"), 0);
        assert!(Path::new(&a1.file_path).exists());

        // 删掉 d2 后，引用归零 → GC 清理文件
        delete_document(&root, "d2").expect("del d2");
        assert_eq!(gc_orphan_assets(&root).expect("gc2"), 1);
        assert!(!Path::new(&a1.file_path).exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn autosave_and_snapshot_roundtrip() {
        let root =
            std::env::temp_dir().join(format!("yuncai-designdb-{}", uuid::Uuid::new_v4().simple()));
        save_document(&root, "d1", "p1", "初版", 1, "{\"v\":1}", &[]).expect("save");
        autosave_document(&root, "d1", "{\"v\":2}").expect("autosave");
        let loaded = load_document(&root, "d1").expect("load").expect("exists");
        assert_eq!(loaded.doc_json, "{\"v\":1}");
        assert_eq!(loaded.autosave_json.as_deref(), Some("{\"v\":2}"));

        let snap = create_snapshot(&root, "d1", "定稿", "{\"v\":1}").expect("snap");
        let snaps = list_snapshots(&root, "d1").expect("list snaps");
        assert_eq!(snaps.len(), 1);
        assert_eq!(snaps[0].id, snap.id);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn autosave_creates_recoverable_anchor_for_new_unsaved_doc() {
        let root = std::env::temp_dir().join(format!(
            "yuncai-designdb-auto-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let draft = r#"{"id":"d-new","projectId":"proj-x","title":"首改草稿","schemaVersion":1,"children":[]}"#;
        autosave_document(&root, "d-new", draft).expect("autosave new doc");
        let loaded = load_document(&root, "d-new")
            .expect("load")
            .expect("anchor exists");
        assert_eq!(loaded.project_id, "proj-x");
        assert_eq!(loaded.title, "首改草稿");
        assert_eq!(loaded.autosave_json.as_deref(), Some(draft));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn kernel_memory_respects_user_authority_and_expiration() {
        let root =
            std::env::temp_dir().join(format!("yuncai-kmem-{}", uuid::Uuid::new_v4().simple()));
        upsert_kernel_memory(
            &root,
            "m1",
            "image",
            "preference",
            "主色调",
            "暖纸灰",
            1.0,
            "user_confirmed",
            None,
        )
        .expect("user set");
        // AI 推断不能覆盖用户确认事实
        let after = upsert_kernel_memory(
            &root,
            "m1",
            "image",
            "preference",
            "主色调",
            "霓虹紫",
            0.9,
            "ai_inferred",
            None,
        )
        .expect("ai try");
        assert_eq!(after.value, "暖纸灰");
        assert_eq!(after.source, "user_confirmed");

        // 过期记忆可被清理
        upsert_kernel_memory(
            &root,
            "m-exp",
            "global",
            "fact",
            "临时",
            "旧值",
            0.5,
            "ai_inferred",
            Some(1),
        )
        .expect("exp");
        assert_eq!(prune_expired_memories(&root).expect("prune"), 1);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn project_work_links_roundtrip() {
        let root = std::env::temp_dir().join(format!(
            "yuncai-worklinks-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let after_set =
            set_work_link(&root, "novel:book-1", Some("proj-1"), "novel").expect("set link");
        assert_eq!(after_set.len(), 1);
        assert_eq!(after_set[0].work_key, "novel:book-1");
        assert_eq!(after_set[0].project_id, "proj-1");

        let after_clear = set_work_link(&root, "novel:book-1", None, "novel").expect("clear link");
        assert!(after_clear.is_empty());
        let _ = std::fs::remove_dir_all(&root);
    }
}
