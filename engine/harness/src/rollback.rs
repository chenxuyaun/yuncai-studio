//! 失败回滚：把工作区恢复到这一轮开始前的样子。
//!
//! 两个原则（与 Python 版一致）：
//! * 被这一轮**改过**的文件恢复原内容；
//! * 被这一轮**新建**的文件挪进 `discarded/`，**不删除**——失败轮的工作常常正是下一轮的
//!   输入，静默删掉等于把线索扔了。

use std::path::{Path, PathBuf};

const SKIP_DIRS: [&str; 4] = [".git", ".harness", "__pycache__", ".pytest_cache"];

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

/// 把工作区整份复制到 `dest`（保留相对路径）。
pub fn snapshot(workspace: &Path, dest: &Path) -> Result<usize, String> {
    std::fs::create_dir_all(dest).map_err(|e| e.to_string())?;
    let files = relative_files(workspace);
    for rel in &files {
        let target = dest.join(rel);
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        std::fs::copy(workspace.join(rel), &target).map_err(|e| e.to_string())?;
    }
    Ok(files.len())
}

#[derive(Debug, Default)]
pub struct RestoreRecord {
    pub restored: usize,
    pub archived: usize,
    pub complete: bool,
    pub errors: Vec<String>,
}

/// 把工作区恢复成快照状态；快照里没有的文件挪进 `discarded`。
pub fn restore(workspace: &Path, snapshot_dir: &Path, discarded_dir: &Path) -> RestoreRecord {
    let mut rec = RestoreRecord {
        complete: true,
        ..Default::default()
    };
    let snapshot_files = relative_files(snapshot_dir);
    let current_files = relative_files(workspace);

    for rel in &snapshot_files {
        let target = workspace.join(rel);
        if let Some(parent) = target.parent() {
            if let Err(e) = std::fs::create_dir_all(parent) {
                rec.errors.push(format!("{}: {e}", target.display()));
                rec.complete = false;
                continue;
            }
        }
        match std::fs::copy(snapshot_dir.join(rel), &target) {
            Ok(_) => rec.restored += 1,
            Err(e) => {
                rec.errors.push(format!("{}: {e}", target.display()));
                rec.complete = false;
            }
        }
    }

    for rel in &current_files {
        if snapshot_files.contains(rel) {
            continue;
        }
        let from = workspace.join(rel);
        let to = discarded_dir.join(rel);
        if let Some(parent) = to.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        match std::fs::rename(&from, &to).or_else(|_| std::fs::copy(&from, &to).map(|_| ())) {
            Ok(_) => {
                let _ = std::fs::remove_file(&from);
                rec.archived += 1;
            }
            Err(e) => {
                rec.errors.push(format!("{}: {e}", from.display()));
                rec.complete = false;
            }
        }
    }
    rec
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restores_edits_and_sets_aside_new_files() {
        let base = std::env::temp_dir().join(format!("rb-test-{}", std::process::id()));
        let ws = base.join("ws");
        let snap = base.join("snap");
        let disc = base.join("disc");
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&ws).unwrap();
        std::fs::write(ws.join("keep.txt"), "original").unwrap();
        std::fs::write(ws.join("edit.txt"), "before").unwrap();

        snapshot(&ws, &snap).unwrap();

        // 一轮跑完：改一个、建一个
        std::fs::write(ws.join("edit.txt"), "after").unwrap();
        std::fs::write(ws.join("new.txt"), "created").unwrap();

        let rec = restore(&ws, &snap, &disc);
        assert_eq!(
            std::fs::read_to_string(ws.join("keep.txt")).unwrap(),
            "original"
        );
        assert_eq!(
            std::fs::read_to_string(ws.join("edit.txt")).unwrap(),
            "before"
        );
        assert!(!ws.join("new.txt").exists(), "新建的文件要离开工作区");
        assert_eq!(
            std::fs::read_to_string(disc.join("new.txt")).unwrap(),
            "created",
            "是挪走，不是删除"
        );
        assert_eq!(rec.restored, 2);
        assert_eq!(rec.archived, 1);
        let _ = std::fs::remove_dir_all(&base);
    }
}
