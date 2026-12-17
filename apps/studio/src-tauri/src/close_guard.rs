//! P0-1 关窗未保存保护（参考蛙蛙写作桌面壳 CloseState 设计）
//!
//! 蛙蛙写作的机制：渲染层把编辑器状态（clean/dirty/saving/error）报给主进程，
//! 关窗时主进程先问渲染层「保存好了吗」，5 秒内没回音就走兜底对话框。
//! 云章 studio 改用同一思路但更简单的状态机：
//! - 首次关窗请求：拦截（prevent_close），转发 `studio:close-requested` 给前端；
//! - 前端保存完成（或用户确认放弃）后调用 `saios_window_approve_close`，再 close 一次即放行；
//! - 前端无响应/渲染层卡死时，5 秒内第二次关窗请求强制放行（不给用户留死锁）。

use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

/// 二次强制关窗的宽限窗口：第一次请求被拦截后，这么长时间内再来一次就放行。
const FORCE_WINDOW: Duration = Duration::from_secs(5);

pub struct CloseGuard {
    /// 前端批准标记：一次性消费，放行后立即复位，避免误拦下一次正常关窗。
    approved: AtomicBool,
    /// 最近一次被拦截的关窗时间，用于二次强制放行判定。
    pending: Mutex<Option<Instant>>,
}

impl CloseGuard {
    pub fn new() -> Self {
        Self {
            approved: AtomicBool::new(false),
            pending: Mutex::new(None),
        }
    }

    /// 前端保存完成（或用户确认放弃）后调用，下一次 CloseRequested 放行。
    pub fn approve(&self) {
        self.approved.store(true, Ordering::SeqCst);
    }

    /// 消费一次性批准：返回是否已批准并复位，同时清掉 pending（这次关窗已处理）。
    pub fn take_approval(&self) -> bool {
        let approved = self.approved.swap(false, Ordering::SeqCst);
        if approved {
            if let Ok(mut guard) = self.pending.lock() {
                *guard = None;
            }
        }
        approved
    }

    /// 二次强制放行判定：第一次调用记录时间并返回 false；FORCE_WINDOW 内再调用返回 true。
    pub fn force_close(&self) -> bool {
        if let Ok(mut guard) = self.pending.lock() {
            let now = Instant::now();
            if let Some(t) = *guard {
                if now.duration_since(t) < FORCE_WINDOW {
                    *guard = None;
                    return true;
                }
            }
            *guard = Some(now);
        }
        false
    }
}

impl Default for CloseGuard {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn approval_is_one_shot() {
        let guard = CloseGuard::new();
        assert!(!guard.take_approval(), "未批准时不应放行");
        guard.approve();
        assert!(guard.take_approval(), "批准后第一次应放行");
        assert!(!guard.take_approval(), "批准只能消费一次");
    }

    #[test]
    fn approval_clears_pending_force_window() {
        let guard = CloseGuard::new();
        assert!(!guard.force_close(), "首次请求应拦截");
        guard.approve();
        assert!(guard.take_approval(), "批准后放行");
        // 关窗流程结束后，下一次首请求应当再次被拦截而不是被当成二次强制。
        assert!(!guard.force_close(), "pending 已清空，新周期首次请求应拦截");
    }

    #[test]
    fn second_request_within_window_forces_close() {
        let guard = CloseGuard::new();
        assert!(!guard.force_close(), "首次请求应拦截");
        assert!(guard.force_close(), "宽限窗口内第二次请求应强制放行");
        assert!(
            !guard.force_close(),
            "强制放行后进入新周期，首次请求应再次拦截"
        );
    }
}
