//! 数据根级「单执行者」租约。
//!
//! 桌面端与独立 `saios-server` 可能同时指向同一个数据根。任务账本、对话运行记录和
//! 外部任务 ID 都按单写者设计，两个进程同时改写会互相覆盖。这里用一个进程生命周期
//! 的租约文件把「谁可以执行」定下来：
//!
//! - 文件路径 `<data_root>/saios/.executor.lock`，`create_new` 原子创建；
//! - 内容是 `pid:unix_secs`；持有进程仍存活时，后到者必须明确失败；
//! - 持有进程崩溃后，下一次启动检测到 pid 不存在即可抢占；
//! - 正常退出由 `Drop` 删除租约文件。
//!
//! 租约只保护「执行/写账本」这一侧；读取作品列表不依赖它。

use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// 持有进程 pid 已被复用时，超过这个时长视为陈旧。正常退出会立刻删文件，
/// 因此这个上限只影响「崩溃 + pid 复用」的极端情况。
const STALE_SECS: u64 = 3600;
const RETRY_INTERVAL: Duration = Duration::from_millis(25);

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn read_owner(path: &Path) -> Option<(u32, u64)> {
    let raw = std::fs::read_to_string(path).ok()?;
    let mut parts = raw.trim().split(':');
    let pid = parts.next()?.parse().ok()?;
    let ts = parts.next()?.parse().ok()?;
    Some((pid, ts))
}

fn write_marker(file: &mut File) -> std::io::Result<()> {
    let marker = format!("{}:{}\n", std::process::id(), now_secs());
    file.write_all(marker.as_bytes())?;
    file.sync_all()
}

/// 进程生命周期内持有的执行者租约；`Drop` 时释放。
pub struct ExecutorLease {
    path: PathBuf,
    /// 保持句柄打开：Windows 上避免文件被其他进程在持有期间替换。
    file: Option<File>,
}

impl ExecutorLease {
    /// 取得数据根的执行权。后到者返回可读的冲突说明。
    pub fn acquire(data_root: &Path) -> Result<Self, String> {
        Self::acquire_with_timeout(data_root, Duration::from_millis(250))
    }

    pub fn acquire_with_timeout(data_root: &Path, timeout: Duration) -> Result<Self, String> {
        let path = data_root.join("saios").join(".executor.lock");
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("创建执行者锁目录失败（{}）：{e}", parent.display()))?;
        }
        let started = Instant::now();
        loop {
            match std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)
            {
                Ok(mut file) => {
                    write_marker(&mut file)
                        .map_err(|e| format!("写入执行者租约失败（{}）：{e}", path.display()))?;
                    return Ok(Self {
                        path,
                        file: Some(file),
                    });
                }
                Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                    if let Some((pid, ts)) = read_owner(&path) {
                        let stale = now_secs().saturating_sub(ts) > STALE_SECS;
                        if !crate::store_lock::pid_is_yuncai_process(pid) || stale {
                            // 崩溃/未 Drop 残留或系统已把该 PID 复用给其他程序：删掉后重试。
                            let _ = std::fs::remove_file(&path);
                            if started.elapsed() >= timeout {
                                return Err(conflict_message(&path, pid));
                            }
                            std::thread::sleep(RETRY_INTERVAL);
                            continue;
                        }
                        return Err(conflict_message(&path, pid));
                    }
                    // 内容还没写完的瞬间：短暂重试，避免把正常启动误判成冲突。
                    if started.elapsed() >= timeout {
                        return Err(format!(
                            "数据根正被另一个云章进程初始化（{}）。请稍后重试。",
                            path.display()
                        ));
                    }
                    std::thread::sleep(RETRY_INTERVAL);
                }
                Err(err) => {
                    return Err(format!("创建执行者租约失败（{}）：{err}", path.display()));
                }
            }
        }
    }
}

fn conflict_message(path: &Path, pid: u32) -> String {
    format!(
        "同一数据根已有另一个云章执行者正在运行（pid {pid}，锁文件 {}）。\
         为避免两个进程同时改写任务账本，本次启动已停止执行。请关闭另一个桌面端或后端后重试。",
        path.display()
    )
}

impl Drop for ExecutorLease {
    fn drop(&mut self) {
        // 先关闭句柄，Windows 才允许删除。
        self.file.take();
        let _ = std::fs::remove_file(&self.path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture_root(tag: &str) -> PathBuf {
        let base = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../.tmp/test-fixtures");
        std::fs::create_dir_all(&base).unwrap();
        let base = std::fs::canonicalize(&base).unwrap();
        let root = base.join(format!("lease-{tag}-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&root).unwrap();
        root
    }

    #[test]
    fn second_process_is_rejected_while_owner_alive() {
        let root = fixture_root("busy");
        let first = ExecutorLease::acquire(&root).unwrap();
        let err = match ExecutorLease::acquire(&root) {
            Ok(_) => panic!("第二个执行者必须被拒绝"),
            Err(err) => err,
        };
        assert!(err.contains("已有另一个云章执行者"), "err={err}");
        drop(first);
        // 正常释放后可重新取得。
        let again = ExecutorLease::acquire(&root).unwrap();
        drop(again);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn stale_owner_pid_can_be_taken_over() {
        let root = fixture_root("stale");
        std::fs::create_dir_all(root.join("saios")).unwrap();
        let lock = root.join("saios").join(".executor.lock");
        // 伪造一个几乎不可能存在的 pid；pid_alive 为 false，应被抢占。
        std::fs::write(&lock, format!("4294967290:{}\n", now_secs())).unwrap();
        let lease = ExecutorLease::acquire_with_timeout(&root, Duration::from_millis(500));
        expect_acquired(lease);
        let _ = std::fs::remove_dir_all(&root);
    }

    fn expect_acquired(result: Result<ExecutorLease, String>) {
        assert!(result.is_ok(), "lease err={:?}", result.err());
    }
}
