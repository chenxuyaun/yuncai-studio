//! 轮次检查点（C2）：每轮结束把工作区做一份**有上限的**快照，供人工回看/恢复。
//!
//! 与 `rollback.rs` 的区别：
//! * rollback 是「失败轮自动回滚」，必须完整，默认关闭；
//! * checkpoint 是「每轮留档」，允许截断（大目录/大文件跳过），默认开启，给断点续跑用。

use std::path::{Path, PathBuf};

use serde_json::{json, Value};

const SKIP_DIRS: [&str; 8] = [
    ".git",
    ".harness",
    "__pycache__",
    ".pytest_cache",
    "node_modules",
    "target",
    "dist",
    ".venv",
];

fn walk(dir: &Path, root: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if path.is_dir() {
            if SKIP_DIRS.contains(&name.as_ref()) {
                continue;
            }
            walk(&path, root, out);
            continue;
        }
        if let Ok(rel) = path.strip_prefix(root) {
            out.push(rel.to_path_buf());
        }
    }
}

fn relative_files(root: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    walk(root, root, &mut out);
    out.sort();
    out
}

/// 快照结果（写进 `checkpoint/manifest.json`）。
pub fn snapshot_capped(
    workspace: &Path,
    dest: &Path,
    max_files: usize,
    max_bytes: u64,
) -> Result<Value, String> {
    std::fs::create_dir_all(dest).map_err(|e| e.to_string())?;
    let files = relative_files(workspace);
    let mut copied = 0usize;
    let mut bytes = 0u64;
    let mut skipped: Vec<String> = Vec::new();
    for rel in &files {
        let src = workspace.join(rel);
        let size = std::fs::metadata(&src).map(|m| m.len()).unwrap_or(0);
        if copied >= max_files || bytes + size > max_bytes {
            if skipped.len() < 50 {
                skipped.push(rel.display().to_string());
            }
            continue;
        }
        let target = dest.join(rel);
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        std::fs::copy(&src, &target).map_err(|e| format!("{}: {e}", rel.display()))?;
        copied += 1;
        bytes += size;
    }
    let manifest = json!({
        "files": copied,
        "bytes": bytes,
        "skipped": skipped,
        "skippedTruncated": skipped.len() >= 50,
        "truncated": !skipped.is_empty(),
    });
    std::fs::write(dest.join("manifest.json"), manifest.to_string()).map_err(|e| e.to_string())?;
    Ok(manifest)
}

/// 把检查点恢复回工作区：快照里的文件覆盖回去，工作区多出来的文件挪进 `discarded`。
/// `manifest.json` 是检查点的元数据，不能写回工作区，所以先复制到临时目录再复用 rollback。
pub fn restore_from_checkpoint(
    workspace: &Path,
    checkpoint: &Path,
    discarded: &Path,
) -> crate::rollback::RestoreRecord {
    let tmp = std::env::temp_dir().join(format!(
        "harness-ckpt-restore-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    if std::fs::create_dir_all(&tmp).is_err() {
        return crate::rollback::RestoreRecord {
            complete: false,
            errors: vec!["create temp dir failed".to_owned()],
            ..Default::default()
        };
    }
    for rel in relative_files(checkpoint) {
        if rel == Path::new("manifest.json") {
            continue;
        }
        let target = tmp.join(&rel);
        if let Some(parent) = target.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = std::fs::copy(checkpoint.join(&rel), &target);
    }
    let rec = crate::rollback::restore(workspace, &tmp, discarded);
    let _ = std::fs::remove_dir_all(&tmp);
    rec
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snapshot_copies_files_and_records_manifest() {
        let base = std::env::temp_dir().join(format!("harness-ckpt-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let ws = base.join("ws");
        std::fs::create_dir_all(ws.join("sub")).unwrap();
        std::fs::write(ws.join("a.txt"), "hello").unwrap();
        std::fs::write(ws.join("sub").join("b.txt"), "world").unwrap();
        let dest = base.join("ckpt");
        let manifest = snapshot_capped(&ws, &dest, 100, 1024 * 1024).unwrap();
        assert_eq!(manifest["files"], json!(2));
        assert_eq!(manifest["truncated"], json!(false));
        assert_eq!(
            std::fs::read_to_string(dest.join("a.txt")).unwrap(),
            "hello"
        );
        assert!(dest.join("manifest.json").exists());
    }

    #[test]
    fn restore_skips_manifest_and_brings_back_files() {
        let base =
            std::env::temp_dir().join(format!("harness-ckpt-restore-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let ws = base.join("ws");
        std::fs::create_dir_all(&ws).unwrap();
        std::fs::write(ws.join("a.txt"), "v1").unwrap();
        let dest = base.join("ckpt");
        snapshot_capped(&ws, &dest, 100, 1024 * 1024).unwrap();
        std::fs::write(ws.join("a.txt"), "v2").unwrap();
        std::fs::write(ws.join("new.txt"), "x").unwrap();
        let rec = restore_from_checkpoint(&ws, &dest, &base.join("discarded"));
        assert!(rec.complete, "{:?}", rec.errors);
        assert_eq!(std::fs::read_to_string(ws.join("a.txt")).unwrap(), "v1");
        assert!(
            !ws.join("manifest.json").exists(),
            "manifest leaked into workspace"
        );
        assert!(
            !ws.join("new.txt").exists(),
            "new file should be moved aside"
        );
    }

    #[test]
    fn snapshot_truncates_when_over_budget() {
        let base = std::env::temp_dir().join(format!("harness-ckpt-cap-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let ws = base.join("ws");
        std::fs::create_dir_all(&ws).unwrap();
        for i in 0..5 {
            std::fs::write(ws.join(format!("f{i}.txt")), "x".repeat(100)).unwrap();
        }
        let dest = base.join("ckpt");
        let manifest = snapshot_capped(&ws, &dest, 2, 1024 * 1024).unwrap();
        assert_eq!(manifest["files"], json!(2));
        assert_eq!(manifest["truncated"], json!(true));
        assert!(manifest["skipped"].as_array().unwrap().len() >= 3);
    }
}
