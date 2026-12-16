//! 小说工作室 SQLite 持久化层（`<data_root>/saios/novels.db`）。
//! 支持事务级原子保存、WAL 并发读写，以及从旧版 `novels.json` 的无损自动迁移。

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

use crate::saios_store::{
    NovelAiStats, NovelBook, NovelChapter, NovelCharacterState, NovelCollabMember, NovelForeshadow,
    NovelModelRouting, NovelRevision, NovelTimelineEvent, NovelWorldRule,
};

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct BookMetaPayload {
    world_rules: Vec<NovelWorldRule>,
    character_states: Vec<NovelCharacterState>,
    foreshadows: Vec<NovelForeshadow>,
    timeline: Vec<NovelTimelineEvent>,
    style_memory: Vec<String>,
    ignored_critic_keys: Vec<String>,
    ai_stats: NovelAiStats,
    model_routing: NovelModelRouting,
    custom_workflows: Vec<serde_json::Value>,
    collab_members: Vec<NovelCollabMember>,
}

#[derive(Deserialize)]
struct LegacyNovelStore {
    books: Vec<NovelBook>,
}

fn db_path(root: &Path) -> PathBuf {
    crate::dsh_bridge::saios_dir(root).join("novels.db")
}

fn open_db(root: &Path) -> Result<Connection, String> {
    let path = db_path(root);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建小说数据库目录失败：{e}"))?;
    }
    let conn = Connection::open(&path).map_err(|e| format!("打开 novels.db 失败：{e}"))?;
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA foreign_keys = ON;
         CREATE TABLE IF NOT EXISTS novel_meta (
             key TEXT PRIMARY KEY,
             value TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS novel_books (
             id TEXT PRIMARY KEY,
             title TEXT NOT NULL,
             genre TEXT NOT NULL,
             summary TEXT NOT NULL,
             target_words INTEGER NOT NULL,
             updated_at INTEGER NOT NULL,
             meta_json TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS novel_chapters (
             id TEXT PRIMARY KEY,
             book_id TEXT NOT NULL REFERENCES novel_books(id) ON DELETE CASCADE,
             sort_order INTEGER NOT NULL,
             title TEXT NOT NULL,
             outline TEXT NOT NULL,
             content TEXT NOT NULL,
             words INTEGER NOT NULL,
             updated_at INTEGER NOT NULL,
             volume TEXT NOT NULL,
             status TEXT NOT NULL,
             pov TEXT NOT NULL,
             summary TEXT NOT NULL,
             scene_beats_json TEXT NOT NULL,
             revisions_json TEXT NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_novel_chapters_book
             ON novel_chapters(book_id, sort_order);
         CREATE TABLE IF NOT EXISTS novel_user_words (
             word TEXT PRIMARY KEY,
             updated_at INTEGER NOT NULL
         );",
    )
    .map_err(|e| format!("初始化 novels.db 表结构失败：{e}"))?;
    Ok(conn)
}

fn write_book_in_tx(tx: &rusqlite::Transaction<'_>, book: &NovelBook) -> Result<(), String> {
    let meta = BookMetaPayload {
        world_rules: book.world_rules.clone(),
        character_states: book.character_states.clone(),
        foreshadows: book.foreshadows.clone(),
        timeline: book.timeline.clone(),
        style_memory: book.style_memory.clone(),
        ignored_critic_keys: book.ignored_critic_keys.clone(),
        ai_stats: book.ai_stats.clone(),
        model_routing: book.model_routing.clone(),
        custom_workflows: book.custom_workflows.clone(),
        collab_members: book.collab_members.clone(),
    };
    let meta_json =
        serde_json::to_string(&meta).map_err(|e| format!("序列化小说正史元数据失败：{e}"))?;

    tx.execute(
        "INSERT OR REPLACE INTO novel_books
         (id, title, genre, summary, target_words, updated_at, meta_json)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            book.id,
            book.title,
            book.genre,
            book.summary,
            book.target_words as i64,
            book.updated_at as i64,
            meta_json,
        ],
    )
    .map_err(|e| format!("写入 novel_books 失败：{e}"))?;

    tx.execute(
        "DELETE FROM novel_chapters WHERE book_id = ?1",
        params![book.id],
    )
    .map_err(|e| format!("清理旧章节记录失败：{e}"))?;

    for (idx, ch) in book.chapters.iter().enumerate() {
        let beats_json = serde_json::to_string(&ch.scene_beats)
            .map_err(|e| format!("序列化剧情节拍失败：{e}"))?;
        let revs_json =
            serde_json::to_string(&ch.revisions).map_err(|e| format!("序列化版本快照失败：{e}"))?;
        tx.execute(
            "INSERT INTO novel_chapters
             (id, book_id, sort_order, title, outline, content, words, updated_at, volume, status, pov, summary, scene_beats_json, revisions_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
            params![
                ch.id,
                book.id,
                idx as i64,
                ch.title,
                ch.outline,
                ch.content,
                ch.words as i64,
                ch.updated_at as i64,
                ch.volume,
                ch.status,
                ch.pov,
                ch.summary,
                beats_json,
                revs_json,
            ],
        )
        .map_err(|e| format!("写入 novel_chapters 失败：{e}"))?;
    }
    Ok(())
}

fn read_all_books(conn: &Connection) -> Result<Vec<NovelBook>, String> {
    let mut book_stmt = conn
        .prepare(
            "SELECT id, title, genre, summary, target_words, updated_at, meta_json
             FROM novel_books ORDER BY updated_at DESC, rowid DESC",
        )
        .map_err(|e| format!("查询 novel_books 失败：{e}"))?;

    let mut ch_stmt = conn
        .prepare(
            "SELECT id, title, outline, content, words, updated_at, volume, status, pov, summary, scene_beats_json, revisions_json
             FROM novel_chapters WHERE book_id = ?1 ORDER BY sort_order ASC",
        )
        .map_err(|e| format!("查询 novel_chapters 失败：{e}"))?;

    let rows = book_stmt
        .query_map([], |row| {
            let id: String = row.get(0)?;
            let title: String = row.get(1)?;
            let genre: String = row.get(2)?;
            let summary: String = row.get(3)?;
            let target_words: i64 = row.get(4)?;
            let updated_at: i64 = row.get(5)?;
            let meta_json: String = row.get(6)?;
            Ok((
                id,
                title,
                genre,
                summary,
                target_words,
                updated_at,
                meta_json,
            ))
        })
        .map_err(|e| format!("读取 novel_books 失败：{e}"))?;

    let mut books = Vec::new();
    for r in rows {
        let (id, title, genre, summary, target_words, updated_at, meta_json) =
            r.map_err(|e| format!("解析书目行失败：{e}"))?;
        let meta: BookMetaPayload = serde_json::from_str(&meta_json).unwrap_or_default();

        let ch_rows = ch_stmt
            .query_map(params![id], |crow| {
                let beats_raw: String = crow.get(10)?;
                let revs_raw: String = crow.get(11)?;
                Ok(NovelChapter {
                    id: crow.get(0)?,
                    title: crow.get(1)?,
                    outline: crow.get(2)?,
                    content: crow.get(3)?,
                    words: crow.get::<_, i64>(4)?.max(0) as usize,
                    updated_at: crow.get::<_, i64>(5)?.max(0) as u64,
                    volume: crow.get(6)?,
                    status: crow.get(7)?,
                    pov: crow.get(8)?,
                    summary: crow.get(9)?,
                    scene_beats: serde_json::from_str::<Vec<String>>(&beats_raw)
                        .unwrap_or_default(),
                    revisions: serde_json::from_str::<Vec<NovelRevision>>(&revs_raw)
                        .unwrap_or_default(),
                })
            })
            .map_err(|e| format!("读取章节行失败：{e}"))?;

        let mut chapters = Vec::new();
        for c in ch_rows {
            chapters.push(c.map_err(|e| format!("解析章节行失败：{e}"))?);
        }

        books.push(NovelBook {
            id,
            title,
            genre,
            summary,
            target_words: target_words.max(0) as usize,
            updated_at: updated_at.max(0) as u64,
            chapters,
            world_rules: meta.world_rules,
            character_states: meta.character_states,
            foreshadows: meta.foreshadows,
            timeline: meta.timeline,
            style_memory: meta.style_memory,
            ignored_critic_keys: meta.ignored_critic_keys,
            ai_stats: meta.ai_stats,
            model_routing: meta.model_routing,
            custom_workflows: meta.custom_workflows,
            collab_members: meta.collab_members,
        });
    }
    Ok(books)
}

pub fn ensure_and_list(
    root: &Path,
    legacy_json_path: &Path,
    seed_books: impl FnOnce() -> Vec<NovelBook>,
) -> Result<Vec<NovelBook>, String> {
    let mut conn = open_db(root)?;
    let initialized: Option<String> = conn
        .query_row(
            "SELECT value FROM novel_meta WHERE key = 'initialized'",
            [],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| format!("读取 novel_meta 失败：{e}"))?;

    if initialized.is_none() {
        let initial_books = if legacy_json_path.exists() {
            std::fs::read_to_string(legacy_json_path)
                .ok()
                .and_then(|raw| serde_json::from_str::<LegacyNovelStore>(&raw).ok())
                .map(|s| s.books)
                .unwrap_or_else(seed_books)
        } else {
            seed_books()
        };
        let tx = conn
            .transaction()
            .map_err(|e| format!("开启初始化事务失败：{e}"))?;
        for b in &initial_books {
            write_book_in_tx(&tx, b)?;
        }
        tx.execute(
            "INSERT OR REPLACE INTO novel_meta (key, value) VALUES ('initialized', '1')",
            [],
        )
        .map_err(|e| format!("标记 initialized 失败：{e}"))?;
        tx.commit()
            .map_err(|e| format!("提交初始化事务失败：{e}"))?;
    }

    read_all_books(&conn)
}

pub fn save_book(root: &Path, book: &NovelBook) -> Result<(), String> {
    let mut conn = open_db(root)?;
    let tx = conn
        .transaction()
        .map_err(|e| format!("开启保存事务失败：{e}"))?;
    tx.execute(
        "INSERT OR REPLACE INTO novel_meta (key, value) VALUES ('initialized', '1')",
        [],
    )
    .map_err(|e| format!("更新 novel_meta 失败：{e}"))?;
    write_book_in_tx(&tx, book)?;
    tx.commit().map_err(|e| format!("提交保存事务失败：{e}"))?;
    Ok(())
}

pub fn delete_book(root: &Path, book_id: &str) -> Result<(), String> {
    let mut conn = open_db(root)?;
    let tx = conn
        .transaction()
        .map_err(|e| format!("开启删除事务失败：{e}"))?;
    tx.execute(
        "INSERT OR REPLACE INTO novel_meta (key, value) VALUES ('initialized', '1')",
        [],
    )
    .map_err(|e| format!("更新 novel_meta 失败：{e}"))?;
    tx.execute("DELETE FROM novel_books WHERE id = ?1", params![book_id])
        .map_err(|e| format!("删除小说失败：{e}"))?;
    tx.commit().map_err(|e| format!("提交删除事务失败：{e}"))?;
    Ok(())
}

// ── P0-2 作者高频词库 ───────────────────────────────────────────────
// 蛙蛙写作有用户级 high-freq-words 接口；云章落在本地 novels.db，
// 续写/改写/去 AI 味时注入提示词，让输出更贴近作者本人用词习惯。

/// 读取全部高频词（按更新时间倒序）。
pub fn list_user_words(root: &Path) -> Result<Vec<String>, String> {
    let conn = open_db(root)?;
    let mut stmt = conn
        .prepare("SELECT word FROM novel_user_words ORDER BY updated_at DESC, word ASC")
        .map_err(|e| format!("读取高频词失败：{e}"))?;
    let rows = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|e| format!("遍历高频词失败：{e}"))?;
    let mut words = Vec::new();
    for row in rows {
        words.push(row.map_err(|e| format!("读取高频词行失败：{e}"))?);
    }
    Ok(words)
}

/// 新增一个高频词（去空白、去重）；返回最新词表。
pub fn add_user_word(root: &Path, word: &str) -> Result<Vec<String>, String> {
    let trimmed = word.trim();
    if trimmed.is_empty() {
        return Err("高频词不能为空".to_owned());
    }
    if trimmed.chars().count() > 32 {
        return Err("单个高频词不超过 32 字".to_owned());
    }
    let mut conn = open_db(root)?;
    conn.execute(
        "INSERT OR REPLACE INTO novel_user_words (word, updated_at) VALUES (?1, ?2)",
        params![trimmed, now_ms()],
    )
    .map_err(|e| format!("保存高频词失败：{e}"))?;
    drop(conn);
    list_user_words(root)
}

/// 删除一个高频词；返回最新词表。
pub fn remove_user_word(root: &Path, word: &str) -> Result<Vec<String>, String> {
    let mut conn = open_db(root)?;
    conn.execute(
        "DELETE FROM novel_user_words WHERE word = ?1",
        params![word.trim()],
    )
    .map_err(|e| format!("删除高频词失败：{e}"))?;
    drop(conn);
    list_user_words(root)
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp_root() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "yuncai-novel-db-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn user_words_add_list_remove_roundtrip() {
        let root = tmp_root();
        // 空库读出来是空列表，而不是报错（open_db 会自动建表）
        assert!(list_user_words(&root).unwrap().is_empty());
        let words = add_user_word(&root, " 霎时 ").unwrap();
        assert_eq!(words, vec!["霎时"], "入库前应去空白");
        add_user_word(&root, "starlight").unwrap();
        add_user_word(&root, "霎时").unwrap(); // 重复添加不报错也不产生两条
        let words = list_user_words(&root).unwrap();
        assert_eq!(words.len(), 2, "重复词应被合并：{:?}", words);
        let words = remove_user_word(&root, "霎时").unwrap();
        assert_eq!(words, vec!["starlight"]);
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn user_words_rejects_empty_and_overlong() {
        let root = tmp_root();
        assert!(add_user_word(&root, "   ").is_err(), "纯空白应拒绝");
        let long = "字".repeat(33);
        assert!(add_user_word(&root, &long).is_err(), "超 32 字应拒绝");
        let ok = "字".repeat(32);
        assert!(add_user_word(&root, &ok).is_ok(), "恰好 32 字应接受");
        std::fs::remove_dir_all(&root).ok();
    }
}
