//! 事件日志的有界读取（F5，从 server.rs 按领域抽出的第一个内聚块）。
//!
//! 后端不再对 `offset → EOF` 做无界 `read_to_end`：长时间 run 的事件文件
//! 不会一次进内存，也不会一次塞进响应 / SSE。行为与抽取前逐字节一致，
//! 只是搬到这里；`read_new_lines` 原函数仍留在 server.rs（既有 5 条 SSE
//! 单测依赖它的语义）。

use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

/// 单次事件读取的字节上限（256 KiB）。
pub(crate) const MAX_EVENT_BATCH_BYTES: usize = 256 * 1024;
/// 单次事件读取的行数上限（500 行）。
pub(crate) const MAX_EVENT_BATCH_LINES: usize = 500;
/// SSE 初次重放最多补发的历史行数（默认 2000 行，前端 UI 上限一致）。
#[cfg(feature = "http")]
pub(crate) const SSE_TAIL_LINES: usize = 2000;

/// 有界增量读：从 `offset` 起最多读 [`MAX_EVENT_BATCH_BYTES`] 字节、
/// 最多 [`MAX_EVENT_BATCH_LINES`] 行。末尾半行不发、offset 不前进；
/// 文件被截短时从头再来。返回 `(完整行, 新 offset, 本次是否未追到 EOF)`。
///
/// 与 `read_new_lines` 的分工：后者保留给既有 5 条 SSE 单测与不关心上限的
/// 内部调用；`events_since` / `stream_events` 走这里，保证单次内存与传输有界。
pub(crate) fn read_new_lines_bounded(
    path: &Path,
    offset: u64,
) -> std::io::Result<(Vec<String>, u64, bool)> {
    let mut file = std::fs::File::open(path)?;
    let len = file.metadata()?.len() as usize;
    let start = if len < offset as usize {
        0
    } else {
        offset as usize
    };
    file.seek(SeekFrom::Start(start as u64))?;
    // 只读到「本次允许的最大字节」与 EOF 的较小者，绝不 read_to_end。
    let want = (len - start).min(MAX_EVENT_BATCH_BYTES);
    let mut buf = vec![0u8; want];
    file.read_exact(&mut buf)?;
    let Some(last_newline) = buf.iter().rposition(|b| *b == b'\n') else {
        return Ok((Vec::new(), start as u64, start + want < len));
    };
    let chunk = &buf[..=last_newline];
    let text = String::from_utf8_lossy(chunk);
    let mut lines: Vec<String> = text
        .lines()
        .map(|l| l.trim_end_matches('\r'))
        .filter(|l| !l.trim().is_empty())
        .map(|l| l.to_owned())
        .collect();
    // 行数上限：超出的留给下一批，offset 只前进到实际发出的那部分。
    let line_cap_hit = lines.len() > MAX_EVENT_BATCH_LINES;
    if line_cap_hit {
        lines.truncate(MAX_EVENT_BATCH_LINES);
    }
    // 重新计算这批「实际消费」的字节：按被保留的行拼回去（含换行），
    // 这样下一批从正确位置继续，不丢行也不重发。
    let consumed: usize = lines.iter().map(|l| l.len() + 1).sum();
    let next = start as u64 + consumed as u64;
    let truncated = line_cap_hit || start + want < len;
    Ok((lines, next, truncated))
}

/// 流式统计文件里的完整行数（按块读，不载入整份文件）。
pub(crate) fn count_complete_lines(path: &Path) -> std::io::Result<u64> {
    let mut file = std::fs::File::open(path)?;
    let mut buf = [0u8; 64 * 1024];
    let mut count = 0u64;
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        count += buf[..n].iter().filter(|b| **b == b'\n').count() as u64;
    }
    Ok(count)
}

/// 从文件末尾取最多 `tail` 行的起始字节 offset（按块倒读，不载入整份文件）。
/// 返回 `(start_offset, omitted)`：`omitted` 是被省略的最早完整行数，供 SSE
/// 首帧如实标注，前端不编数字。
#[cfg(feature = "http")]
pub(crate) fn tail_lines_start(path: &Path, tail: usize) -> std::io::Result<(u64, u64)> {
    let mut file = std::fs::File::open(path)?;
    let len = file.metadata()?.len();
    if len == 0 {
        return Ok((0, 0));
    }
    let total_lines = count_complete_lines(path)?;
    if total_lines <= tail as u64 {
        return Ok((0, 0));
    }
    // 找「倒数第 tail 行」的起点：从末尾按块反向读，累计遇到的换行，
    // 第 tail 个换行（从尾数）之后那个字节就是 start（其后正好 tail 行）。
    const BLOCK: usize = 64 * 1024;
    let mut pos = len as usize;
    let mut seen = 0u64; // 从尾向头遇到的换行数
    let mut start = 0u64;
    'outer: while pos > 0 {
        let size = pos.min(BLOCK);
        pos -= size;
        file.seek(SeekFrom::Start(pos as u64))?;
        let mut chunk = vec![0u8; size];
        file.read_exact(&mut chunk)?;
        // 从块尾向块头扫换行（绝对位置越大越新）
        for i in (0..chunk.len()).rev() {
            if chunk[i] == b'\n' {
                let abs = (pos + i + 1) as u64;
                if abs < len {
                    seen += 1;
                    if seen == tail as u64 {
                        start = abs;
                        break 'outer;
                    }
                }
            }
        }
    }
    // 没找够（异常短的尾块）就从 0 开始，omitted 按实际补发量算。
    let omitted = total_lines.saturating_sub(tail as u64).max(0);
    Ok((start, omitted))
}
