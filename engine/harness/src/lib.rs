//! harness_rs —— 云章 harness 的库形态：磁盘账本 + 任务引擎。
//!
//! 这个库是**唯一实现**：
//! - CLI（`harness-rs` bin）：`init / run / status / serve …` 子命令；
//! - Tauri 桌面应用：直接链接本库，用 [`core::Engine`] 在进程内跑同样的逻辑，
//!   不再启动 `harness-rs serve` 子进程，也不经过 HTTP。
//!
//! 磁盘格式与 Python 版一致（`state.json` / `events.jsonl` / `rounds/round_N/*`），
//! 所以两边可以读同一批 run 记录、互相作为对照。

pub mod accept;
pub mod artifacts;
pub mod checkpoint;
pub mod checks;
pub mod core;
pub mod dsh;
pub mod fingerprint;
pub mod gates;
pub mod jev;
pub mod merge;
pub mod pipeline;
pub mod pipeline_run;
pub mod policy;
pub mod prompt;
pub mod rollback;
pub mod server;
pub mod server_events;
pub mod server_ledger;
pub mod sha256;
pub mod state;
pub mod verifiers;
