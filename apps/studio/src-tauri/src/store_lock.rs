//! 跨进程文件锁：同一份 JSON 账本被桌面端、独立 `saios-server` 与浏览器端并发读写时的闸门。
//!
//! 语义：
//! - 锁文件为 `<目标>.lock`，用 `create_new` 原子创建，谁建到谁持有；
//! - 锁内容写 `pid+时间戳`，持有超过 [`STALE_SECS`] 或 pid 已不存在视为死锁残留，允许抢夺；
//! - **线程内可重入**：同一线程对同一目标重复加锁直接放行（避免 `add_doc` 结尾调
//!   `list` 之类的自死锁）；不同线程 / 不同进程仍互斥；
//! - 拿不到锁在 [`DEFAULT_TIMEOUT`] 内退避重试，超时如实报错，不静默继续写。

use std::path::{Path, PathBuf};
#[cfg(test)]
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const STALE_SECS: u64 = 30;
const DEFAULT_TIMEOUT: Duration = Duration::from_secs(10);
const RETRY_INTERVAL: Duration = Duration::from_millis(25);

thread_local! {
    static HELD: std::cell::RefCell<Vec<PathBuf>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// 当前线程是否已持有 `target` 的锁（重入判断）。
fn held_by_this_thread(target: &Path) -> bool {
    HELD.with(|held| held.borrow().iter().any(|p| p == target))
}

fn push_held(target: &Path) {
    HELD.with(|held| held.borrow_mut().push(target.to_path_buf()));
}

fn pop_held(target: &Path) {
    HELD.with(|held| {
        let mut list = held.borrow_mut();
        if let Some(pos) = list.iter().rposition(|p| p == target) {
            list.remove(pos);
        }
    });
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

#[cfg(windows)]
pub(crate) fn pid_alive(pid: u32) -> bool {
    // Windows 下已退出进程在句柄未完全回收前仍可被 OpenProcess 打开，
    // 必须用 GetExitCodeProcess 核对 STILL_ACTIVE (259)，避免重启/更新时被误判为双实例冲突。
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    const STILL_ACTIVE: u32 = 259;
    if pid == 0 {
        return false;
    }
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return false;
        }
        let mut exit_code: u32 = 0;
        let ok = GetExitCodeProcess(handle, &mut exit_code);
        windows_sys::Win32::Foundation::CloseHandle(handle);
        ok != 0 && exit_code == STILL_ACTIVE
    }
}

/// Windows 下进一步核对存活 PID 是否确实属于云章/saios 进程（防止系统快速复用 PID 给浏览器/系统服务导致误锁死）。
/// 查询不到映像名时保守返回 true，不误伤跨权限的真实云章实例。
#[cfg(windows)]
pub(crate) fn pid_is_yuncai_process(pid: u32) -> bool {
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
        QueryFullProcessImageNameW,
    };
    const STILL_ACTIVE: u32 = 259;
    if pid == 0 {
        return false;
    }
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return false;
        }
        let mut exit_code: u32 = 0;
        let alive = GetExitCodeProcess(handle, &mut exit_code) != 0 && exit_code == STILL_ACTIVE;
        if !alive {
            windows_sys::Win32::Foundation::CloseHandle(handle);
            return false;
        }
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let got_name = QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut len) != 0;
        windows_sys::Win32::Foundation::CloseHandle(handle);
        if !got_name || len == 0 {
            return true;
        }
        let path_lower = String::from_utf16_lossy(&buf[..len as usize]).to_ascii_lowercase();
        let file_name = path_lower.rsplit(['\\', '/']).next().unwrap_or(&path_lower);
        file_name.contains("yuncai") || file_name.contains("saios") || file_name.contains("云章")
    }
}

#[cfg(not(windows))]
pub(crate) fn pid_is_yuncai_process(pid: u32) -> bool {
    pid_alive(pid)
}

#[cfg(not(windows))]
pub(crate) fn pid_alive(_pid: u32) -> bool {
    true // 非 Windows 平台不做 pid 探活，仅按时间戳抢夺陈旧锁。
}

fn read_lock_owner(path: &Path) -> Option<(u32, u64)> {
    let raw = std::fs::read_to_string(path).ok()?;
    let mut parts = raw.trim().split(':');
    let pid = parts.next()?.parse().ok()?;
    let ts = parts.next()?.parse().ok()?;
    Some((pid, ts))
}

/// 一次跨进程文件锁的持有凭证；Drop 时释放（本线程最后一个时删除锁文件）。
pub struct FileLock {
    target: PathBuf,
    lock_path: PathBuf,
    reentrant: bool,
}

impl FileLock {
    /// 对 `target`（真实数据文件）加锁，最长等待 `timeout`。
    pub fn acquire(target: &Path) -> Result<Self, String> {
        Self::acquire_with_timeout(target, DEFAULT_TIMEOUT)
    }

    pub fn acquire_with_timeout(target: &Path, timeout: Duration) -> Result<Self, String> {
        if held_by_this_thread(target) {
            push_held(target);
            return Ok(Self {
                target: target.to_path_buf(),
                lock_path: PathBuf::new(),
                reentrant: true,
            });
        }
        let lock_path = lock_path_for(target);
        if let Some(parent) = lock_path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建锁目录失败：{e}"))?;
        }
        let marker = format!("{}:{}\n", std::process::id(), now_secs());
        let started = Instant::now();
        loop {
            match std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&lock_path)
            {
                Ok(mut file) => {
                    let _ = std::io::Write::write_all(&mut file, marker.as_bytes());
                    let _ = file.sync_all();
                    push_held(target);
                    return Ok(Self {
                        target: target.to_path_buf(),
                        lock_path,
                        reentrant: false,
                    });
                }
                Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                    // 陈旧锁抢夺：持有超时或持有进程已死。
                    if let Some((pid, ts)) = read_lock_owner(&lock_path) {
                        let stale = now_secs().saturating_sub(ts) > STALE_SECS;
                        if stale || !pid_alive(pid) {
                            let _ = std::fs::remove_file(&lock_path);
                            continue;
                        }
                    }
                    if started.elapsed() >= timeout {
                        return Err(format!(
                            "获取文件锁超时（{}）：可能存在并发写入冲突",
                            lock_path.display()
                        ));
                    }
                    std::thread::sleep(RETRY_INTERVAL);
                }
                Err(err) => return Err(format!("创建文件锁失败：{err}")),
            }
        }
    }
}

impl Drop for FileLock {
    fn drop(&mut self) {
        pop_held(&self.target);
        if !self.reentrant {
            let _ = std::fs::remove_file(&self.lock_path);
        }
    }
}

/// 数据文件对应的锁文件路径：`<name>.<ext>.lock`。
pub fn lock_path_for(target: &Path) -> PathBuf {
    let ext = target
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("json");
    let stem = target
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("store");
    target.with_file_name(format!("{stem}.{ext}.lock"))
}

/// 供测试验证跨线程互斥时串行化（仅测试编译，避免 dead_code 警告）。
#[cfg(test)]
static PROCESS_LOCK_SANITY: Mutex<()> = Mutex::new(());

/// 供测试验证：锁互斥、可重入、陈旧锁可抢夺。
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lock_is_reentrant_within_thread_and_mutex_across_threads() {
        let root = std::env::temp_dir().join(format!("yz-lock-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&root).unwrap();
        let data = root.join("store.json");

        let outer = FileLock::acquire(&data).unwrap();
        // 同线程重入立即放行
        let inner = FileLock::acquire(&data).unwrap();
        drop(inner);
        drop(outer);
        // 释放后锁文件应消失
        assert!(!lock_path_for(&data).exists(), "锁释放后应删除锁文件");

        // 跨线程互斥：子线程拿锁期间主线程短超时必须失败
        let _guard = PROCESS_LOCK_SANITY.lock();
        let holder = FileLock::acquire(&data).unwrap();
        let d2 = data.clone();
        let handle = std::thread::spawn(move || {
            FileLock::acquire_with_timeout(&d2, Duration::from_millis(120))
        });
        let result = handle.join().unwrap();
        assert!(result.is_err(), "另一线程持有期间必须拿不到锁");
        drop(holder);
        let again = FileLock::acquire(&data);
        assert!(again.is_ok(), "释放后应能重新拿锁");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn stale_lock_is_stolen() {
        let root = std::env::temp_dir().join(format!("yz-lock-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&root).unwrap();
        let data = root.join("store.json");
        let lock = lock_path_for(&data);
        // 伪造一个 31 秒前的陈旧锁
        std::fs::write(
            &lock,
            format!("{}:{}\n", std::process::id(), now_secs() - STALE_SECS - 1),
        )
        .unwrap();
        let acquired = FileLock::acquire_with_timeout(&data, Duration::from_millis(500));
        assert!(acquired.is_ok(), "陈旧锁必须能被抢夺");
        drop(acquired);
        let _ = std::fs::remove_dir_all(&root);
    }
}
