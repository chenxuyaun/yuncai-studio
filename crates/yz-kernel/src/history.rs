//! 历史记录：SQLite 持久化（资产路径、提示词、操作、时间、尺寸）。

use std::path::{Path, PathBuf};

use rusqlite::Connection;

use crate::ImageOperation;

#[derive(Clone, Debug)]
pub struct HistoryEntry {
    pub id: String,
    pub operation: ImageOperation,
    pub prompt: String,
    pub asset_path: PathBuf,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub created_at: String,
}

pub struct HistoryDb {
    conn: Connection,
}

impl HistoryDb {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let conn = Connection::open(path)?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS history (
                id TEXT PRIMARY KEY,
                operation TEXT NOT NULL,
                prompt TEXT NOT NULL,
                asset_path TEXT NOT NULL,
                width INTEGER,
                height INTEGER,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_history_created_at ON history(created_at DESC);
            ",
        )?;
        Ok(Self { conn })
    }

    /// 内存库：磁盘库打不开（损坏、只读、磁盘满）时的降级目标。
    /// 本次运行期内历史照常可写可读，但**不会落盘** —— 调用方必须把这件事告诉用户。
    pub fn open_in_memory() -> rusqlite::Result<Self> {
        let conn = Connection::open_in_memory()?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS history (
                id TEXT PRIMARY KEY,
                operation TEXT NOT NULL,
                prompt TEXT NOT NULL,
                asset_path TEXT NOT NULL,
                width INTEGER,
                height INTEGER,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_history_created_at ON history(created_at DESC);
            ",
        )?;
        Ok(Self { conn })
    }
    pub fn insert(&mut self, entry: &HistoryEntry) -> rusqlite::Result<()> {
        self.conn.execute(
            "INSERT OR REPLACE INTO history (id, operation, prompt, asset_path, width, height, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params![
                entry.id,
                match entry.operation {
                    ImageOperation::Generate => "generate",
                    ImageOperation::Edit => "edit",
                },
                entry.prompt,
                entry.asset_path.to_string_lossy().as_ref(),
                entry.width,
                entry.height,
                entry.created_at,
            ],
        )?;
        Ok(())
    }

    /// 按时间倒序取最近 `limit` 条。
    pub fn list(&self, limit: usize) -> rusqlite::Result<Vec<HistoryEntry>> {
        self.list_range(limit, 0)
    }

    /// 按时间倒序取一页：跳过前 `offset` 条，再取 `limit` 条（分页用）。
    ///
    /// 空页不是错误：offset 超过总数时返回空 `Vec`，调用方据此判断「没有更多了」。
    pub fn list_range(&self, limit: usize, offset: usize) -> rusqlite::Result<Vec<HistoryEntry>> {
        self.list_with_days_range(limit, offset, None)
    }

    /// 按时间倒序取最近 `limit` 条；`days` 为 Some 时只取最近 N 天
    /// （按 `created_at` 时间字符串比较，SQLite `datetime('now')` 为 UTC）。
    pub fn list_with_days(
        &self,
        limit: usize,
        days: Option<u32>,
    ) -> rusqlite::Result<Vec<HistoryEntry>> {
        self.list_with_days_range(limit, 0, days)
    }

    /// `list_with_days` 的分页版本：`days` 过滤与 `offset` 可以同时用。
    pub fn list_with_days_range(
        &self,
        limit: usize,
        offset: usize,
        days: Option<u32>,
    ) -> rusqlite::Result<Vec<HistoryEntry>> {
        let sql = "SELECT id, operation, prompt, asset_path, width, height, created_at
                   FROM history
                   WHERE (?3 IS NULL OR created_at >= datetime('now', ?3))
                   ORDER BY created_at DESC LIMIT ?1 OFFSET ?2";
        let modifier = days.map(|days| format!("-{days} days"));
        let mut stmt = self.conn.prepare(sql)?;
        let rows = stmt.query_map(
            rusqlite::params![limit as i64, offset as i64, modifier],
            |row| {
                Ok(HistoryEntry {
                    id: row.get(0)?,
                    operation: match row.get::<_, String>(1)?.as_str() {
                        "edit" => ImageOperation::Edit,
                        _ => ImageOperation::Generate,
                    },
                    prompt: row.get(2)?,
                    asset_path: PathBuf::from(row.get::<_, String>(3)?),
                    width: row.get(4)?,
                    height: row.get(5)?,
                    created_at: row.get(6)?,
                })
            },
        )?;
        rows.collect()
    }

    /// 按提示词搜索一页（`LIKE`，中文按字面匹配；`%`/`_` 当普通字符）。
    ///
    /// 与 `list_range` 一样按 `created_at` 倒序分页：搜索是在**库里**做的，不受
    /// 「客户端已加载多少条」限制。空关键词等价于普通分页（返回全部）。
    pub fn search(
        &self,
        keyword: &str,
        limit: usize,
        offset: usize,
    ) -> rusqlite::Result<Vec<HistoryEntry>> {
        let keyword = keyword.trim();
        if keyword.is_empty() {
            return self.list_range(limit, offset);
        }
        let sql = "SELECT id, operation, prompt, asset_path, width, height, created_at
                   FROM history
                   WHERE prompt LIKE ?3 ESCAPE '\\'
                   ORDER BY created_at DESC LIMIT ?1 OFFSET ?2";
        let pattern = escape_like(keyword);
        let mut stmt = self.conn.prepare(sql)?;
        let rows = stmt.query_map(
            rusqlite::params![limit as i64, offset as i64, pattern],
            |row| {
                Ok(HistoryEntry {
                    id: row.get(0)?,
                    operation: match row.get::<_, String>(1)?.as_str() {
                        "edit" => ImageOperation::Edit,
                        _ => ImageOperation::Generate,
                    },
                    prompt: row.get(2)?,
                    asset_path: PathBuf::from(row.get::<_, String>(3)?),
                    width: row.get(4)?,
                    height: row.get(5)?,
                    created_at: row.get(6)?,
                })
            },
        )?;
        rows.collect()
    }

    pub fn count(&self) -> rusqlite::Result<i64> {
        self.conn
            .query_row("SELECT COUNT(*) FROM history", [], |row| row.get(0))
    }

    /// 最近 `days` 天内每天的真实成图条数：`[(day, count), …]`，按天升序。
    ///
    /// `created_at` 落库存的是本地时间字符串，所以 `date(created_at)` 直接取
    /// 字符串前 10 位就是本地日期，**不再做时区换算**；窗口起点用
    /// `datetime('now', '-N days', 'localtime')` 把 UTC 当前时间折算成本地时间
    /// 再比较，避免 UTC/本地日界线错位。当天没有记录就没有那一行（前端按
    /// 缺行补 0），count 永远是真实计数，不给趋势图喂编造数据。
    pub fn daily_counts(&self, days: u32) -> rusqlite::Result<Vec<(String, i64)>> {
        let modifier = format!("-{days} days");
        let sql = "SELECT date(created_at) AS day, COUNT(*) AS total
                   FROM history
                   WHERE created_at >= datetime('now', ?1, 'localtime')
                   GROUP BY day ORDER BY day ASC";
        let mut stmt = self.conn.prepare(sql)?;
        let rows = stmt.query_map([modifier], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
        })?;
        rows.collect()
    }

    pub fn delete(&mut self, id: &str) -> rusqlite::Result<()> {
        self.conn
            .execute("DELETE FROM history WHERE id = ?1", [id])?;
        Ok(())
    }
}

/// 把用户输入里的 `\`、`%`、`_` 转义，避免被 LIKE 当通配符。
fn escape_like(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 2);
    out.push('%');
    for ch in input.chars() {
        match ch {
            '\\' | '%' | '_' => {
                out.push('\\');
                out.push(ch);
            }
            _ => out.push(ch),
        }
    }
    out.push('%');
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ImageOperation;

    /// 临时库目录（测试结束自己删掉）。每次调用生成独立目录，测试可并行。
    fn temp_db() -> (PathBuf, HistoryDb) {
        let dir = std::env::temp_dir().join(format!(
            "yz-kernel-history-unit-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let db = HistoryDb::open(&dir.join("history.sqlite3")).unwrap();
        (dir, db)
    }

    fn entry(id: &str, created_at: &str) -> HistoryEntry {
        HistoryEntry {
            id: id.to_owned(),
            operation: ImageOperation::Generate,
            prompt: format!("提示词 {id}"),
            asset_path: PathBuf::from(format!("assets/gen-{id}.png")),
            width: Some(1024),
            height: Some(1024),
            created_at: created_at.to_owned(),
        }
    }

    fn ids(entries: &[HistoryEntry]) -> Vec<String> {
        entries.iter().map(|entry| entry.id.clone()).collect()
    }

    /// 用 SQLite 自己的时钟生成相对当前时间的时间戳：与生产 SQL 的
    /// `datetime('now', ?3)` 同源同格式（UTC `YYYY-MM-DD HH:MM:SS`），窗口比较天然一致。
    /// kernel 不依赖 chrono，也不为测试新增依赖（Cargo.toml 不在本任务范围）；
    /// 用数据库时钟同样能根除「硬编码日期随时间过期」的时间炸弹。
    fn sql_now_offset(db: &HistoryDb, offset: &str) -> String {
        db.conn
            .query_row("SELECT datetime('now', ?1)", [offset], |row| row.get(0))
            .unwrap()
    }

    /// 搜索：按提示词匹配、倒序、可分页；`%`/`_` 当字面量不当通配符；空词=全部。
    #[test]
    fn search_matches_prompt_and_pages() {
        let (dir, mut db) = temp_db();
        // 时间戳相对 now 生成（a 最旧、c 最新），不再硬编码会过期的日期。
        let cases = [
            ("a", "雪山 庭院 黄昏", sql_now_offset(&db, "-3 seconds")),
            ("b", "现代庭院 暖光", sql_now_offset(&db, "-2 seconds")),
            ("c", "雪山 湖泊", sql_now_offset(&db, "-1 seconds")),
        ];
        for (id, prompt, at) in cases {
            let mut item = entry(id, &at);
            item.prompt = prompt.to_owned();
            db.insert(&item).unwrap();
        }

        let hits = db.search("雪山", 10, 0).unwrap();
        assert_eq!(ids(&hits), vec!["c", "a"], "倒序且只匹配含关键词的");
        let second = db.search("雪山", 1, 1).unwrap();
        assert_eq!(ids(&second), vec!["a"], "搜索页可以翻页");
        assert!(db.search("不存在的词", 10, 0).unwrap().is_empty());
        assert!(
            db.search("%", 10, 0).unwrap().is_empty(),
            "% 应被当字面量，而不是匹配所有"
        );
        assert_eq!(db.search("   ", 10, 0).unwrap().len(), 3, "空关键词 = 全部");
        let _ = dir;
    }

    /// 分页：插 5 条（created_at 递增），第 2 页（offset=2, limit=2）应为 id2、id1，
    /// 顺序与 `list` 一致（created_at 倒序），且越界页返回空而不是报错。
    #[test]
    fn list_range_pages_in_created_at_desc_order() {
        let (dir, mut db) = temp_db();
        for i in 0..5 {
            // id0 最旧、id4 最新：相对 now 生成，递增顺序不变。
            let at = sql_now_offset(&db, &format!("-{} seconds", 5 - i));
            db.insert(&entry(&format!("id{i}"), &at)).unwrap();
        }

        let page1 = db.list_range(2, 0).unwrap();
        assert_eq!(ids(&page1), vec!["id4", "id3"]);

        // 第 2 页：跳过最新两条，取接下来的两条。
        let page2 = db.list_range(2, 2).unwrap();
        assert_eq!(ids(&page2), vec!["id2", "id1"]);

        let page3 = db.list_range(2, 4).unwrap();
        assert_eq!(ids(&page3), vec!["id0"]);

        // 越界：空页，不报错（前端据此显示「没有更多了」）。
        assert!(db.list_range(2, 10).unwrap().is_empty());

        // `list` 仍是「第一页」的语义，不受 offset 改动影响。
        assert_eq!(ids(&db.list(10).unwrap()).len(), 5);
        assert_eq!(db.count().unwrap(), 5);

        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// `days` 过滤与分页可以同时用。
    /// 时间戳相对 now 生成：stale 稳落 7 天窗口外、fresh 稳落窗口内，
    /// 不再硬编码日期（旧写法 2026-11-04 超出 now-7d 窗口后必败，是时间炸弹）。
    #[test]
    fn list_with_days_range_combines_filter_and_offset() {
        let (dir, mut db) = temp_db();
        db.insert(&entry("old", &sql_now_offset(&db, "-30 days")))
            .unwrap();
        db.insert(&entry("fresh1", &sql_now_offset(&db, "-2 hours")))
            .unwrap();
        db.insert(&entry("fresh2", &sql_now_offset(&db, "-1 hours")))
            .unwrap();

        let page = db.list_with_days_range(10, 0, Some(7)).unwrap();
        assert_eq!(ids(&page), vec!["fresh2", "fresh1"]);

        let second = db.list_with_days_range(1, 1, Some(7)).unwrap();
        assert_eq!(ids(&second), vec!["fresh1"]);

        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 每日真实计数：按天分组、窗口外不统计、count 是库里真实条数。
    /// 时间戳全部相对 SQLite 自己的 now 生成，避免硬编码日期过期。
    #[test]
    fn daily_counts_groups_by_real_day_inside_window() {
        let (dir, mut db) = temp_db();
        // 昨天 2 条 + 今天 1 条（跨天），29 天前 1 条（7 天窗口外）。
        let cases = [
            ("y1", "-1 days"),
            ("y2", "-1 days"),
            ("t1", "-1 seconds"),
            ("old", "-29 days"),
        ];
        for (id, at) in cases {
            db.insert(&entry(id, &sql_now_offset(&db, at))).unwrap();
        }

        let weekly = db.daily_counts(7).unwrap();
        assert!(
            !weekly.iter().any(|(day, _)| day.contains("1970")),
            "day 必须是真实日期而不是占位符"
        );
        // 两天合计 3 条：昨天 2 条、今天 1 条；29 天前的排除在窗口外。
        let total: i64 = weekly.iter().map(|(_, c)| *c).sum();
        assert_eq!(total, 3, "只统计窗口内的记录");
        assert!(weekly.len() <= 2, "有记录的天数不应超过 2（昨天+今天）");
        assert!(weekly.windows(2).all(|w| w[0].0 < w[1].0), "按天升序返回");
        // 每一行 count 都 > 0：没有记录的天根本不会出现在结果里。
        assert!(weekly.iter().all(|(_, c)| *c > 0));

        // 跨 30 天窗口：老记录进入统计，总数变成 4。
        let monthly = db.daily_counts(30).unwrap();
        let total30: i64 = monthly.iter().map(|(_, c)| *c).sum();
        assert_eq!(total30, 4);

        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
