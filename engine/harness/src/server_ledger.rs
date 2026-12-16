//! 账本增量索引与评分历史流式倒读（F6，从 server.rs 按领域抽出的第二个内聚块）。
//!
//! 保留原始只增账本不动：索引缺失/损坏时从原始账本全量重建（确定性、可离线
//! 复核）；评分历史不再 `read_to_string` 整份载入。行为与抽取前逐字节一致。

use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use serde_json::{json, Value};

use crate::server_events::count_complete_lines;
use crate::state::Run;

/// F6：按块从文件尾部倒读，最多取 `tail` 行（解析成 Value），返回**时间顺序**。
/// 不再 `read_to_string` 把整份 JSONL 载入内存；峰值只有几个 64KiB 块 + 结果行。
fn read_jsonl_tail(path: &Path, tail: usize) -> std::io::Result<Vec<String>> {
    let mut file = std::fs::File::open(path)?;
    let len = file.metadata()?.len() as usize;
    if len == 0 || tail == 0 {
        return Ok(Vec::new());
    }
    const BLOCK: usize = 64 * 1024;
    let mut pos = len;
    let mut tail_buf: Vec<u8> = Vec::new();
    while pos > 0 {
        let size = pos.min(BLOCK);
        pos -= size;
        file.seek(SeekFrom::Start(pos as u64))?;
        let mut chunk = vec![0u8; size];
        file.read_exact(&mut chunk)?;
        chunk.extend_from_slice(&tail_buf);
        tail_buf = chunk;
        // 已有足够完整行就早停（多留一行以覆盖块首半行）
        let complete = tail_buf.iter().filter(|b| **b == b'\n').count();
        if complete > tail {
            break;
        }
    }
    let text = String::from_utf8_lossy(&tail_buf);
    let lines: Vec<String> = text
        .lines()
        .map(|l| l.trim_end_matches('\r').to_owned())
        .filter(|l| !l.trim().is_empty())
        .collect();
    let start = lines.len().saturating_sub(tail);
    Ok(lines[start..].to_vec())
}

/// 流式统计 JSONL 的完整行数（用于 `total`，不载入整份文件）。
fn count_jsonl_lines(path: &Path) -> u64 {
    count_complete_lines(path).unwrap_or(0)
}

/// 读评分历史；`label` 过滤（不传 = 全部），按时间顺序返回最后 `limit` 条。
/// F6：用流式倒读替代整份 `read_to_string`；`total` 用流式计数保持原口径
/// （= 过滤后的总条数，而非文件行数），因此 label 过滤时仍需扫完全文解析，
/// 但只保留末尾 `limit` 条，峰值内存有界、不随历史增长。
pub(crate) fn scorecard_history(root: &Path, label: Option<&str>, limit: usize) -> Value {
    let path = root.join("scorecard-history.jsonl");
    if label.is_none() {
        // 无过滤：直接倒读末尾 limit 行，total 流式数行数，完全不载入整份文件。
        let lines = read_jsonl_tail(&path, limit).unwrap_or_default();
        let items: Vec<Value> = lines
            .iter()
            .filter_map(|line| serde_json::from_str::<Value>(line).ok())
            .collect();
        let total = count_jsonl_lines(&path);
        return json!({"items": items, "total": total});
    }
    // 有 label 过滤：逐行流式解析并只保留末尾 limit 条（双端队列有界）。
    // total 必须数「过滤后」的全部条数，因此不能只看尾部，但仍不载入整份文件。
    let mut kept: std::collections::VecDeque<Value> = std::collections::VecDeque::new();
    let mut total = 0usize;
    if let Ok(mut file) = std::fs::File::open(&path) {
        let mut buf = [0u8; 64 * 1024];
        let mut carry = String::new();
        loop {
            let n = file.read(&mut buf).unwrap_or(0);
            if n == 0 {
                break;
            }
            carry.push_str(&String::from_utf8_lossy(&buf[..n]));
            // 只处理完整行，最后一段半行留给下一块。
            let mut parts: Vec<&str> = carry.split('\n').collect();
            let rest = parts.pop().unwrap_or("").to_owned();
            for line in parts {
                let line = line.trim_end_matches('\r');
                let Ok(value) = serde_json::from_str::<Value>(line) else {
                    continue;
                };
                if value.get("label").and_then(|v| v.as_str()) != label {
                    continue;
                }
                total += 1;
                kept.push_back(value);
                if kept.len() > limit {
                    kept.pop_front();
                }
            }
            carry = rest;
        }
    }
    json!({"items": kept.into_iter().collect::<Vec<_>>(), "total": total})
}

/// 索引文件名（落在 runs root 下，与账本目录平级；可删可重建）。
pub(crate) const LEDGER_INDEX_FILE: &str = "ledger-index.json";

/// 一条 run 的汇总摘要（索引里缓存的内容，字段与统计口径所需一致）。
#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub(crate) struct LedgerRunEntry {
    pub(crate) dir: String,
    pub(crate) fingerprint: u64,
    pub(crate) outcome: String,
    pub(crate) labels: Vec<String>,
    pub(crate) created_at: String,
    pub(crate) engine: String,
}

#[derive(Clone, Default, serde::Serialize, serde::Deserialize)]
pub(crate) struct LedgerIndex {
    pub(crate) runs: Vec<LedgerRunEntry>,
}

fn state_fingerprint(dir: &Path) -> Option<u64> {
    let meta = std::fs::metadata(dir.join("state.json")).ok()?;
    let mtime = meta
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos() as u64;
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for b in mtime
        .to_le_bytes()
        .into_iter()
        .chain(meta.len().to_le_bytes())
    {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    Some(hash)
}

fn read_ledger_index(root: &Path) -> Option<LedgerIndex> {
    let text = std::fs::read_to_string(root.join(LEDGER_INDEX_FILE)).ok()?;
    serde_json::from_str::<LedgerIndex>(&text).ok()
}

/// 重建 / 增量更新索引，返回 `(索引, 变化的 run 数, 复用的 run 数)`。
/// 账本只增不删：索引里已存在且指纹未变的 run 直接复用，不再读 `state.json`。
pub(crate) fn rebuild_ledger_index(root: &Path) -> (LedgerIndex, usize, usize) {
    let path = root.join(LEDGER_INDEX_FILE);
    let previous = read_ledger_index(root);
    let had_index = previous.is_some();
    let prev_runs = previous.unwrap_or_default().runs;
    let prev_len = prev_runs.len();
    let by_dir: std::collections::HashMap<String, LedgerRunEntry> =
        prev_runs.into_iter().map(|e| (e.dir.clone(), e)).collect();
    let mut changed = 0usize;
    let mut reused = 0usize;
    let mut current: Vec<LedgerRunEntry> = Vec::new();
    if let Ok(entries) = std::fs::read_dir(root) {
        for entry in entries.flatten() {
            let dir = entry.path();
            if !dir.is_dir() || !dir.join("state.json").exists() {
                continue;
            }
            let key = dir.to_string_lossy().into_owned();
            let Some(fingerprint) = state_fingerprint(&dir) else {
                continue;
            };
            if let Some(cached) = by_dir.get(&key) {
                if cached.fingerprint == fingerprint {
                    reused += 1;
                    current.push(cached.clone());
                    continue;
                }
            }
            // 新增或变化：才真正读盘，取统计所需字段。
            changed += 1;
            let Ok(run) = Run::load(&dir) else { continue };
            let outcome = run
                .state
                .get("outcome")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_owned();
            let labels = run
                .state
                .get("labels")
                .and_then(|v| v.as_array())
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|v| v.as_str().map(str::to_owned))
                        .collect()
                })
                .unwrap_or_default();
            let created_at = run
                .state
                .get("created_at")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_owned();
            let engine = run
                .state
                .get("code")
                .and_then(|c| c.get("harness_rs"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_owned();
            current.push(LedgerRunEntry {
                dir: key,
                fingerprint,
                outcome,
                labels,
                created_at,
                engine,
            });
        }
    }
    let index = LedgerIndex { runs: current };
    if !had_index || changed > 0 || index.runs.len() != prev_len {
        // 原子写盘（临时文件 + rename）：写一半不会留下半个索引；无变化时跳过重写。
        let tmp = root.join(format!("{LEDGER_INDEX_FILE}.tmp"));
        if let Ok(text) = serde_json::to_string(&index) {
            if std::fs::write(&tmp, text).is_ok() {
                let _ = std::fs::rename(&tmp, &path);
            }
        }
    }
    (index, changed, reused)
}
