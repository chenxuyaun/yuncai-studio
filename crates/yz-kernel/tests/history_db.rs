use std::path::PathBuf;

use yz_kernel::{HistoryDb, HistoryEntry, ImageOperation};

fn temp_db_dir() -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "yz-kernel-test-{}",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn sample_entry(id: &str) -> HistoryEntry {
    HistoryEntry {
        id: id.to_owned(),
        operation: ImageOperation::Generate,
        prompt: "测试画面".to_owned(),
        asset_path: PathBuf::from(format!("assets/gen-{id}.png")),
        width: Some(1024),
        height: Some(1024),
        created_at: "2026-11-04T00:00:00+08:00".to_owned(),
    }
}

#[test]
fn insert_list_count_delete_roundtrip() {
    let dir = temp_db_dir();
    let db_path = dir.join("history.sqlite3");
    let mut db = HistoryDb::open(&db_path).expect("open db");

    assert_eq!(db.count().unwrap(), 0);
    db.insert(&sample_entry("a")).unwrap();
    db.insert(&sample_entry("b")).unwrap();
    assert_eq!(db.count().unwrap(), 2);

    let entries = db.list(10).unwrap();
    assert_eq!(entries.len(), 2);
    // created_at 相同：顺序按 id 无关，仅断言包含
    assert!(entries.iter().any(|entry| entry.id == "a"));
    assert!(entries.iter().any(|entry| entry.id == "b"));
    assert_eq!(entries[0].width, Some(1024));
    assert_eq!(entries[0].prompt, "测试画面");

    db.delete("a").unwrap();
    assert_eq!(db.count().unwrap(), 1);
    let remaining = db.list(10).unwrap();
    assert!(remaining.iter().all(|entry| entry.id != "a"));

    // 同一 id 重复插入为覆盖
    db.insert(&sample_entry("b")).unwrap();
    assert_eq!(db.count().unwrap(), 1);

    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn list_respects_limit() {
    let dir = temp_db_dir();
    let db_path = dir.join("history.sqlite3");
    let mut db = HistoryDb::open(&db_path).unwrap();
    for i in 0..5 {
        db.insert(&sample_entry(&format!("id{i}"))).unwrap();
    }
    let entries = db.list(2).unwrap();
    assert_eq!(entries.len(), 2);
    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn list_with_days_filters_old_entries() {
    let dir = temp_db_dir();
    let db_path = dir.join("history.sqlite3");
    let mut db = HistoryDb::open(&db_path).unwrap();

    // 时间必须是「相对现在」算出来的：以前这里写死 2026-11-04，等到 11-15 就成了 11 天前，
    // 这条本该稳定通过的断言自己烂掉了（真实的时间炸弹，不是被测代码的问题）。
    let mut old = sample_entry("old");
    old.created_at = "2020-01-01 00:00:00".to_owned();
    db.insert(&old).unwrap();

    let mut fresh = sample_entry("fresh");
    fresh.created_at = sqlite_now("-2 days");
    db.insert(&fresh).unwrap();

    let recent = db.list_with_days(50, Some(7)).unwrap();
    assert!(recent.iter().any(|entry| entry.id == "fresh"));
    assert!(!recent.iter().any(|entry| entry.id == "old"));

    let all = db.list(50).unwrap();
    assert_eq!(all.len(), 2);
    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

/// 用 SQLite 自己的时间格式算「相对现在」的时间串（与 `datetime('now', …)` 同格式，可直接比较）。
fn sqlite_now(modifier: &str) -> String {
    let conn = rusqlite::Connection::open_in_memory().unwrap();
    conn.query_row(
        "SELECT strftime('%Y-%m-%d %H:%M:%S', 'now', ?1)",
        [modifier],
        |row| row.get::<_, String>(0),
    )
    .unwrap()
}

#[test]
fn user_data_allocate_unique_paths() {
    use yz_kernel::UserData;
    let dir = temp_db_dir();
    let data = UserData::at(dir.clone());
    data.ensure_assets_dir().unwrap();
    let a = data.allocate_asset_path(ImageOperation::Generate, "png");
    let b = data.allocate_asset_path(ImageOperation::Generate, "png");
    let c = data.allocate_asset_path(ImageOperation::Edit, "png");
    assert_ne!(a, b);
    assert_ne!(a, c);
    assert_eq!(a.extension().and_then(|e| e.to_str()), Some("png"));
    assert!(a.starts_with(&dir));
    let _ = std::fs::remove_dir_all(&dir);
}
