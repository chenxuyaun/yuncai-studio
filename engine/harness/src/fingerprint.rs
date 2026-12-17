//! 工作区指纹与 diff。
//!
//! 为什么不能只看文件大小：同尺寸改写会让 `workspace.diff` 变成空的，而那一轮明明改过
//! 文件（Python 版 review O7 就是这条）。所以内容要参与比较。
//!
//! 不引 sha2：用 FNV-1a 64 位做内容指纹，语义足够（判断"变没变"），而依赖可以为零。

use std::collections::BTreeMap;
use std::path::Path;

const SKIP_DIRS: [&str; 4] = [".git", ".harness", "__pycache__", ".pytest_cache"];

pub struct FilePrint {
    pub size: u64,
    pub hash: u64,
}

pub type Fingerprint = BTreeMap<String, FilePrint>;

fn fnv1a(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in bytes {
        h ^= *b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

fn walk(dir: &Path, root: &Path, out: &mut Fingerprint) {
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
        let rel = path
            .strip_prefix(root)
            .map(|p: &Path| p.display().to_string().replace('\\', "/"))
            .unwrap_or_else(|_| path.display().to_string());
        let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
        let hash = std::fs::read(&path).map(|b| fnv1a(&b)).unwrap_or(0);
        out.insert(rel, FilePrint { size, hash });
    }
}

pub fn workspace_fingerprint(root: &Path) -> Fingerprint {
    let mut out = Fingerprint::new();
    walk(root, root, &mut out);
    out
}

/// 生成与 Python 版同格式的 diff 行。
pub fn fingerprint_diff(before: &Fingerprint, after: &Fingerprint) -> Vec<String> {
    let mut lines = Vec::new();
    for (path, a) in after {
        match before.get(path) {
            None => lines.push(format!("+ {path} ({} B)", a.size)),
            Some(b) => {
                if a.hash != b.hash {
                    if a.size == b.size {
                        lines.push(format!("~ {path} (same size, content changed)"));
                    } else {
                        lines.push(format!("~ {path} ({} -> {} B)", b.size, a.size));
                    }
                }
            }
        }
    }
    for (path, b) in before {
        if !after.contains_key(path) {
            lines.push(format!("- {path} (was {} B)", b.size));
        }
    }
    lines.sort();
    lines
}

/// 把 diff 行还原成路径列表（prompt 里按名字点出上一轮改了哪些文件）。
#[allow(dead_code)] // 保留：给后续「按路径归因」用的工具函数
pub fn changed_paths(diff: &[String]) -> Vec<String> {
    diff.iter()
        .filter_map(|line| {
            line.split_once(' ')
                .map(|(_, rest)| rest.split(' ').next().unwrap_or("").to_owned())
        })
        .filter(|p| !p.is_empty())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fp(entries: &[(&str, u64, u64)]) -> Fingerprint {
        let mut out = Fingerprint::new();
        for (path, size, hash) in entries {
            out.insert(
                path.to_string(),
                FilePrint {
                    size: *size,
                    hash: *hash,
                },
            );
        }
        out
    }

    #[test]
    fn same_size_rewrite_is_visible() {
        // 只比大小时这条 diff 会是空的，而那一轮明明改过文件（review O7）
        let before = fp(&[("a.txt", 5, 1)]);
        let after = fp(&[("a.txt", 5, 2)]);
        assert_eq!(
            fingerprint_diff(&before, &after),
            vec!["~ a.txt (same size, content changed)".to_string()]
        );
    }

    #[test]
    fn add_and_delete_are_reported() {
        let before = fp(&[("gone.txt", 3, 1)]);
        let after = fp(&[("new.txt", 4, 2)]);
        let diff = fingerprint_diff(&before, &after);
        assert!(diff.contains(&"+ new.txt (4 B)".to_string()));
        assert!(diff.contains(&"- gone.txt (was 3 B)".to_string()));
        // 行按字母序排（"+" < "-"），所以 new.txt 在前
        assert_eq!(
            changed_paths(&diff),
            vec!["new.txt".to_string(), "gone.txt".to_string()]
        );
    }
}
