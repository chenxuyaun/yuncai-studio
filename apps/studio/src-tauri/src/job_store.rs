//! 出图任务的持久账本（独立 JSON 文件，落在应用数据目录）。
//!
//! 为什么需要它：`AppState.jobs` 只是内存表，应用一重启就没了 —— 前端拿着
//! 上一会话的 job ID 来对账时，后端只能两手一摊。这里把每条任务记录
//! （id/prompt/status/message/result_path/创建时间/比例/长边/数量/源图引用）
//! 同步写盘，重启后仍可按 ID 查到真实状态。
//!
//! 与内存表的分工：
//! - 内存表（`prune_jobs`）只留最近 50 个落定任务，供 `poll_jobs` 高频轮询；
//! - 持久账本留**全部未落定 + 最近 [`LEDGER_SETTLED_KEEP`] 条落定**，供跨重启对账。
//!   `prune_jobs` 裁内存表时绝不碰这里。
//!
//! 重启对账的诚实口径：上一会话没落定的任务（排队中/运行中），worker 已随进程
//! 消失，永远不会有结果回来 —— 载入时统一落定为「失败」，消息写明是重启中断，
//! 而不是假装还在运行，也不是无声删掉记录。
//!
//! 写盘是原子的（临时文件 + rename）：写一半断电也不会留下半个 JSON。
//! 账本损坏时不静默吞掉：原文件改名 `.corrupt` 留证，再从空账本开始。

use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::JobView;

/// 持久账本保留的落定任务上限（未落定的全留，不受这个数限制）。
pub const LEDGER_SETTLED_KEEP: usize = 200;

/// 重启中断的统一说明：如实告诉用户这一单为什么没有结果。
pub const INTERRUPTED_MESSAGE: &str =
    "应用重启，任务被中断：后端没有拿到结果。如仍需要这张图，请重新提交。";

/// 任务是否已落定（与前端/内存裁剪共用的口径）。
pub fn is_settled(status: &str) -> bool {
    matches!(status, "完成" | "失败" | "已取消")
}

/// 只裁落定的：保留全部未落定 + 最靠前的 `settled_keep` 条落定。
/// 列表约定越靠前越新（submit 用 insert(0)）。内存表与持久账本共用这一份实现，
/// 只是上限不同（内存 50 / 账本 200）。
pub fn retain_recent_settled(jobs: &mut Vec<JobView>, settled_keep: usize) {
    let mut settled_seen = 0usize;
    jobs.retain(|job| {
        if !is_settled(&job.status) {
            return true;
        }
        settled_seen += 1;
        settled_seen <= settled_keep
    });
}

/// 重启对账：把上一会话遗留的未落定任务落定为「失败（重启中断）」。
/// 返回被改写的条数。纯函数，方便单测。
pub fn reconcile_interrupted(records: &mut [JobView]) -> usize {
    let mut changed = 0usize;
    for record in records.iter_mut() {
        if !is_settled(&record.status) {
            record.status = "失败".to_owned();
            record.message = Some(INTERRUPTED_MESSAGE.to_owned());
            changed += 1;
        }
    }
    changed
}

/// 账本文件的磁盘形状（带版本号，将来改结构时有据可依）。
#[derive(Serialize, Deserialize)]
struct LedgerFile {
    version: u32,
    jobs: Vec<JobView>,
}

/// 持久任务账本：内存里持有全量记录，每次变更同步原子写盘。
///
/// 打不开磁盘（目录建不了等）时降级为纯内存并如实标记 `is_persistent() == false`，
/// 应用照常可用 —— 能力查询会把这个状态暴露给前端，不假装持久化了。
pub struct JobStore {
    path: PathBuf,
    records: Vec<JobView>,
    persistent: bool,
}

impl JobStore {
    /// 打开（或新建）账本：载入 → 重启对账 → 有改写就落盘。任何一步失败都不 panic。
    pub fn open(path: PathBuf) -> Self {
        let mut store = Self {
            path,
            records: Vec::new(),
            persistent: true,
        };
        if let Some(parent) = store.path.parent() {
            if let Err(error) = std::fs::create_dir_all(parent) {
                eprintln!("[job-store] 无法创建账本目录，降级为纯内存：{error}");
                store.persistent = false;
                return store;
            }
        }
        match std::fs::read_to_string(&store.path) {
            Ok(text) => match serde_json::from_str::<LedgerFile>(&text) {
                Ok(file) if file.version == 1 => store.records = file.jobs,
                Ok(file) => {
                    eprintln!(
                        "[job-store] 账本版本 {} 不认识，留证后从空账本开始",
                        file.version
                    );
                    store.backup_corrupt();
                }
                Err(error) => {
                    eprintln!("[job-store] 账本解析失败（{error}），留证后从空账本开始");
                    store.backup_corrupt();
                }
            },
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                eprintln!("[job-store] 账本读不了（{error}），降级为纯内存");
                store.persistent = false;
                return store;
            }
        }
        // 上一会话没落定的任务：worker 已随进程消失，如实落定为「失败（重启中断）」。
        let changed = reconcile_interrupted(&mut store.records);
        if changed > 0 && store.persistent {
            if let Err(error) = store.flush() {
                eprintln!("[job-store] 重启对账落盘失败：{error}");
            }
        }
        store
    }

    /// 磁盘持久化是否可用（能力查询如实暴露给前端）。
    pub fn is_persistent(&self) -> bool {
        self.persistent
    }

    /// 全量记录的只读视图（单测与将来的对账界面用；命令路径目前走 get）。
    #[allow(dead_code)]
    pub fn records(&self) -> &[JobView] {
        &self.records
    }

    pub fn get(&self, id: &str) -> Option<&JobView> {
        self.records.iter().find(|job| job.id == id)
    }

    /// 插入或更新一条记录，随后按上限裁剪并**同步写盘**。
    /// 已存在的记录原位更新（保持新旧顺序），新记录插到最前。
    pub fn upsert(&mut self, job: &JobView) -> Result<(), String> {
        if let Some(slot) = self.records.iter_mut().find(|item| item.id == job.id) {
            *slot = job.clone();
        } else {
            self.records.insert(0, job.clone());
        }
        retain_recent_settled(&mut self.records, LEDGER_SETTLED_KEEP);
        if self.persistent {
            self.flush()?;
        }
        Ok(())
    }

    /// 原子写盘：先写临时文件，再 rename 覆盖（Windows 上 rename 可替换已存在文件）。
    fn flush(&self) -> Result<(), String> {
        let file = LedgerFile {
            version: 1,
            jobs: self.records.clone(),
        };
        let text =
            serde_json::to_string(&file).map_err(|error| format!("账本序列化失败：{error}"))?;
        let tmp = PathBuf::from(format!("{}.tmp", self.path.display()));
        std::fs::write(&tmp, text).map_err(|error| format!("账本写入失败：{error}"))?;
        std::fs::rename(&tmp, &self.path).map_err(|error| format!("账本替换失败：{error}"))?;
        Ok(())
    }

    /// 损坏/不认识的账本不静默丢：改名 `.corrupt` 留证。
    fn backup_corrupt(&self) {
        let backup = PathBuf::from(format!("{}.corrupt", self.path.display()));
        if let Err(error) = std::fs::rename(&self.path, &backup) {
            eprintln!("[job-store] 损坏账本留证失败：{error}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "yc-job-store-{name}-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn record(id: &str, status: &str) -> JobView {
        JobView {
            id: id.to_owned(),
            prompt: format!("提示词 {id}"),
            status: status.to_owned(),
            message: None,
            result_path: None,
            created_at: "2026-11-13 10:00:00".to_owned(),
            ratio: "3:2".to_owned(),
            long_edge: 1536,
            count: 2,
            source_image: None,
        }
    }

    /// 持久化往返：全字段写盘 → 模拟重启（新实例读同一文件）→ 一字不差。
    #[test]
    fn roundtrip_preserves_all_fields_across_restart() {
        let dir = temp_dir("roundtrip");
        let path = dir.join("jobs-ledger.json");
        let mut store = JobStore::open(path.clone());
        assert!(store.is_persistent());

        let mut done = record("a", "完成");
        done.result_path = Some("C:/data/assets/gen-a.png".to_owned());
        done.message = Some("历史写入失败：database is locked".to_owned());
        let mut edit = record("b", "失败");
        edit.source_image = Some("C:/data/assets/src.png".to_owned());
        edit.ratio = "1:1".to_owned();
        edit.long_edge = 2048;
        edit.count = 4;
        edit.message = Some("上游 502".to_owned());
        store.upsert(&done).unwrap();
        store.upsert(&edit).unwrap();
        assert!(path.is_file(), "账本必须真实落盘");
        drop(store);

        // 「重启」：新实例从同一文件载入
        let reopened = JobStore::open(path);
        let a = reopened.get("a").expect("重启后仍可按 ID 查到");
        assert_eq!(a.prompt, done.prompt);
        assert_eq!(a.status, "完成");
        assert_eq!(a.result_path, done.result_path);
        assert_eq!(a.message, done.message);
        assert_eq!(a.created_at, done.created_at);
        assert_eq!(a.ratio, done.ratio);
        assert_eq!(a.long_edge, done.long_edge);
        assert_eq!(a.count, done.count);
        let b = reopened.get("b").unwrap();
        assert_eq!(b.source_image, edit.source_image);
        assert_eq!(b.status, "失败");
        assert_eq!(b.message, edit.message);
        assert!(reopened.get("不存在").is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 重启对账：上一会话未落定的如实落定为「失败（重启中断）」，且写回磁盘；
    /// 已落定的原样保留。
    #[test]
    fn restart_reconciles_unsettled_and_persists() {
        let dir = temp_dir("restart");
        let path = dir.join("jobs-ledger.json");
        let mut store = JobStore::open(path.clone());
        store.upsert(&record("queued", "排队中")).unwrap();
        store.upsert(&record("running", "运行中")).unwrap();
        store.upsert(&record("done", "完成")).unwrap();
        store.upsert(&record("cancelled", "已取消")).unwrap();
        drop(store);

        let reopened = JobStore::open(path.clone());
        for id in ["queued", "running"] {
            let job = reopened.get(id).unwrap();
            assert_eq!(job.status, "失败", "{id} 应被对账为失败");
            assert_eq!(job.message.as_deref(), Some(INTERRUPTED_MESSAGE));
        }
        assert_eq!(reopened.get("done").unwrap().status, "完成");
        assert_eq!(reopened.get("cancelled").unwrap().status, "已取消");

        // 对账结果必须写回磁盘：再「重启」一次不会反复改写，也读得到最终态
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains(INTERRUPTED_MESSAGE), "对账结果要落盘");
        let again = JobStore::open(path);
        assert_eq!(again.get("queued").unwrap().status, "失败");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 上限裁剪：未落定全留 + 最近 N 条落定（纯函数）。
    #[test]
    fn trim_keeps_all_unsettled_and_recent_settled() {
        // 交错排列：越靠前越新
        let mut jobs: Vec<JobView> = (0..260)
            .map(|i| {
                let status = if i % 40 == 0 { "运行中" } else { "完成" };
                record(&format!("j{i:03}"), status)
            })
            .collect();
        retain_recent_settled(&mut jobs, LEDGER_SETTLED_KEEP);
        let unsettled = jobs.iter().filter(|j| !is_settled(&j.status)).count();
        let settled = jobs.iter().filter(|j| is_settled(&j.status)).count();
        assert_eq!(unsettled, 7, "未落定一个都不能裁");
        assert_eq!(settled, LEDGER_SETTLED_KEEP, "落定只留最近 N 条");
        // 留下的是最靠前的落定（j001 是最新的落定；j259 最老，应被裁）
        assert!(jobs.iter().any(|j| j.id == "j001"));
        assert!(!jobs.iter().any(|j| j.id == "j259"));
        // 内存表的小上限走同一份实现
        let mut memory: Vec<JobView> = (0..80).map(|i| record(&format!("m{i}"), "完成")).collect();
        retain_recent_settled(&mut memory, 50);
        assert_eq!(memory.len(), 50);
        assert_eq!(memory[0].id, "m0");
    }

    /// upsert：已有记录原位更新（不重复、不换序），新记录插最前。
    #[test]
    fn upsert_updates_in_place_and_prepends_new() {
        let dir = temp_dir("upsert");
        let mut store = JobStore::open(dir.join("jobs-ledger.json"));
        store.upsert(&record("a", "排队中")).unwrap();
        store.upsert(&record("b", "排队中")).unwrap();
        assert_eq!(store.records()[0].id, "b", "新记录在最前");

        let mut started = record("a", "运行中");
        started.message = Some("开始".to_owned());
        store.upsert(&started).unwrap();
        assert_eq!(store.records().len(), 2, "更新不产生重复记录");
        assert_eq!(store.records()[1].id, "a", "原位更新，顺序不变");
        assert_eq!(store.get("a").unwrap().status, "运行中");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 账本损坏：不静默吞掉 —— 原文件留证为 `.corrupt`，从空账本开始。
    #[test]
    fn corrupt_ledger_is_backed_up_not_silently_dropped() {
        let dir = temp_dir("corrupt");
        let path = dir.join("jobs-ledger.json");
        std::fs::write(&path, "{ 这不是 JSON ]").unwrap();
        let store = JobStore::open(path.clone());
        assert!(store.records().is_empty());
        assert!(store.is_persistent(), "损坏不该让持久化降级");
        let backup = PathBuf::from(format!("{}.corrupt", path.display()));
        assert!(backup.is_file(), "损坏文件要留证");
        assert_eq!(std::fs::read_to_string(&backup).unwrap(), "{ 这不是 JSON ]");
        // 新账本可以正常继续写
        drop(store);
        let mut store = JobStore::open(path);
        store.upsert(&record("new", "排队中")).unwrap();
        assert_eq!(store.get("new").unwrap().status, "排队中");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 文件不存在 = 空账本（首次启动），不报错。
    #[test]
    fn missing_file_opens_empty() {
        let dir = temp_dir("missing");
        let store = JobStore::open(dir.join("nested").join("jobs-ledger.json"));
        assert!(store.records().is_empty());
        assert!(store.is_persistent());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 纯函数对账：只动未落定的，已落定（含带消息的失败）一字不改。
    #[test]
    fn reconcile_only_touches_unsettled() {
        let mut records = vec![
            record("q", "排队中"),
            record("r", "运行中"),
            record("ok", "完成"),
            record("c", "已取消"),
        ];
        let mut failed = record("f", "失败");
        failed.message = Some("上游 502".to_owned());
        records.push(failed);
        let changed = reconcile_interrupted(&mut records);
        assert_eq!(changed, 2);
        assert_eq!(records[2].status, "完成");
        assert_eq!(records[3].status, "已取消");
        assert_eq!(records[4].message.as_deref(), Some("上游 502"));
        // 再来一遍：没有可改的了
        assert_eq!(reconcile_interrupted(&mut records), 0);
    }
}
