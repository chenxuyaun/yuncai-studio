//! 写作参考知识库：分词、BM25 索引、三源构建（方法论文档 / 云章作品 / 语料库 JSONL）。

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::config::KbConfig;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Chunk {
    pub source: String,
    pub title: String,
    pub text: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct IndexFile {
    #[serde(default)]
    pub chunks: Vec<Chunk>,
    #[serde(default)]
    pub df: HashMap<String, u32>,
    #[serde(default)]
    pub avg_len: f64,
    #[serde(default)]
    pub built_at: i64,
    /// 各来源块数，便于界面展示。
    #[serde(default)]
    pub source_counts: HashMap<String, u32>,
}

pub struct Index {
    pub file: IndexFile,
    tokens: Vec<Vec<String>>,
}

pub const K1: f64 = 1.2;
pub const B: f64 = 0.75;

fn is_cjk(c: char) -> bool {
    matches!(c as u32, 0x3400..=0x4DBF | 0x4E00..=0x9FFF | 0xF900..=0xFAFF)
}

/// 中文按「单字 + 二元组」，英文按词（小写）。标点与空白丢弃。
pub fn tokenize(text: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut prev_cjk: Option<char> = None;
    let mut ascii = String::new();
    for ch in text.chars() {
        if ch.is_ascii_alphanumeric() {
            if prev_cjk.is_some() {
                prev_cjk = None;
            }
            ascii.push(ch.to_ascii_lowercase());
            continue;
        }
        if !ascii.is_empty() {
            if ascii.len() >= 2 {
                tokens.push(std::mem::take(&mut ascii));
            } else {
                ascii.clear();
            }
        }
        if is_cjk(ch) {
            tokens.push(ch.to_string());
            if let Some(prev) = prev_cjk {
                let mut pair = String::with_capacity(6);
                pair.push(prev);
                pair.push(ch);
                tokens.push(pair);
            }
            prev_cjk = Some(ch);
        } else {
            prev_cjk = None;
        }
    }
    if ascii.len() >= 2 {
        tokens.push(ascii);
    }
    tokens
}

pub fn chunk_text(text: &str, max_chars: usize, overlap: usize) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    if chars.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut start = 0usize;
    while start < chars.len() {
        let end = (start + max_chars).min(chars.len());
        let slice: String = chars[start..end].iter().collect();
        let trimmed = slice.trim();
        if trimmed.chars().count() >= 40 {
            out.push(trimmed.to_owned());
        }
        if end == chars.len() {
            break;
        }
        start = end.saturating_sub(overlap).max(start + 1);
    }
    out
}

impl Index {
    pub fn build(chunks: Vec<Chunk>) -> Self {
        let mut df: HashMap<String, u32> = HashMap::new();
        let mut tokens = Vec::with_capacity(chunks.len());
        let mut total_len = 0usize;
        for chunk in &chunks {
            let toks = tokenize(&format!("{} {}", chunk.title, chunk.text));
            let mut seen = std::collections::HashSet::new();
            for t in &toks {
                if seen.insert(t.clone()) {
                    *df.entry(t.clone()).or_insert(0) += 1;
                }
            }
            total_len += toks.len();
            tokens.push(toks);
        }
        let avg_len = if chunks.is_empty() {
            0.0
        } else {
            total_len as f64 / chunks.len() as f64
        };
        let mut source_counts: HashMap<String, u32> = HashMap::new();
        for chunk in &chunks {
            *source_counts.entry(chunk.source.clone()).or_insert(0) += 1;
        }
        Self {
            file: IndexFile {
                chunks,
                df,
                avg_len,
                built_at: crate::responses::now_secs(),
                source_counts,
            },
            tokens,
        }
    }

    pub fn search(&self, query: &str, k: usize) -> Vec<(usize, f64)> {
        let query_tokens = tokenize(query);
        if query_tokens.is_empty() || self.file.chunks.is_empty() {
            return Vec::new();
        }
        let n = self.file.chunks.len() as f64;
        let mut scored: Vec<(usize, f64)> = Vec::new();
        for (idx, chunk_tokens) in self.tokens.iter().enumerate() {
            let mut tf: HashMap<&str, u32> = HashMap::new();
            for t in chunk_tokens {
                *tf.entry(t.as_str()).or_insert(0) += 1;
            }
            let dl = chunk_tokens.len() as f64;
            let mut score = 0.0;
            for q in &query_tokens {
                let Some(&freq) = tf.get(q.as_str()) else {
                    continue;
                };
                let df = self.file.df.get(q).copied().unwrap_or(0) as f64;
                if df == 0.0 {
                    continue;
                }
                let idf = ((n - df + 0.5) / (df + 0.5) + 1.0).ln();
                let denom = freq as f64 + K1 * (1.0 - B + B * (dl / self.file.avg_len.max(1.0)));
                score += idf * (freq as f64 * (K1 + 1.0)) / denom.max(1e-9);
            }
            if score > 0.0 {
                scored.push((idx, score));
            }
        }
        scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
        scored.truncate(k);
        scored
    }
}

pub fn index_path(root: &Path) -> PathBuf {
    root.join("kb").join("index.json")
}

pub fn load_index(root: &Path) -> Option<Index> {
    let raw = std::fs::read_to_string(index_path(root)).ok()?;
    let file: IndexFile = serde_json::from_str(&raw).ok()?;
    let index = Index::build(file.chunks.clone());
    // 保留原构建时间与计数（build 会刷新这些字段）
    let mut index = index;
    index.file = file;
    Some(index)
}

pub fn save_index(root: &Path, index: &Index) -> Result<(), String> {
    let text = serde_json::to_string(&index.file).map_err(|e| format!("序列化索引失败：{e}"))?;
    crate::util::write_atomic(&index_path(root), text.as_bytes())
        .map_err(|e| format!("写入索引失败：{e}"))
}

fn resolve_dir(raw: &str) -> Option<PathBuf> {
    let path = PathBuf::from(raw);
    if path.is_absolute() && path.is_dir() {
        return Some(path);
    }
    let cwd = std::env::current_dir().ok()?.join(&path);
    if cwd.is_dir() {
        return Some(cwd);
    }
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    for ancestor in manifest.ancestors().skip(1).take(4) {
        let candidate = ancestor.join(&path);
        if candidate.is_dir() {
            return Some(candidate);
        }
    }
    None
}

fn collect_doc_chunks(dirs: &[String], out: &mut Vec<Chunk>, log: &mut Vec<String>) {
    for raw in dirs {
        let Some(dir) = resolve_dir(raw) else {
            log.push(format!("目录不存在，已跳过：{raw}"));
            continue;
        };
        let mut files = Vec::new();
        collect_files(&dir, &mut files, 0);
        for file in files {
            let Ok(meta) = std::fs::metadata(&file) else {
                continue;
            };
            if meta.len() > 2 * 1024 * 1024 {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(&file) else {
                continue;
            };
            let title = file
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("文档")
                .to_owned();
            for (i, piece) in chunk_text(&text, 600, 80).into_iter().enumerate() {
                out.push(Chunk {
                    source: "方法论".to_owned(),
                    title: format!("{title}#{i}"),
                    text: piece,
                });
            }
        }
    }
}

fn collect_files(dir: &Path, out: &mut Vec<PathBuf>, depth: usize) {
    if depth > 4 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_files(&path, out, depth + 1);
            continue;
        }
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
        if matches!(ext, "md" | "txt") {
            out.push(path);
        }
    }
}

fn studio_data_dir() -> Option<PathBuf> {
    if let Ok(custom) = std::env::var("YZ_DATA_DIR") {
        if !custom.trim().is_empty() {
            return Some(PathBuf::from(custom));
        }
    }
    Some(dirs::data_local_dir()?.join("云章"))
}

fn collect_work_chunks(out: &mut Vec<Chunk>, log: &mut Vec<String>) {
    let Some(data_dir) = studio_data_dir() else {
        return;
    };
    let db_path = data_dir.join("saios").join("novels.db");
    if !db_path.is_file() {
        log.push("未找到云章作品库（saios/novels.db），跳过".to_owned());
        return;
    }
    let flags =
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let Ok(conn) = rusqlite::Connection::open_with_flags(&db_path, flags) else {
        log.push("作品库打开失败（忽略）".to_owned());
        return;
    };
    if let Ok(mut stmt) = conn.prepare("select title, genre, summary, meta_json from novel_books") {
        if let Ok(rows) = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1).unwrap_or_default(),
                row.get::<_, String>(2).unwrap_or_default(),
                row.get::<_, String>(3).unwrap_or_default(),
            ))
        }) {
            for (title, genre, summary, meta) in rows.flatten() {
                let mut text = format!("《{title}》 {genre}\n{summary}");
                if let Ok(meta_value) = serde_json::from_str::<serde_json::Value>(&meta) {
                    for key in [
                        "worldRules",
                        "characterStates",
                        "styleMemory",
                        "foreshadows",
                    ] {
                        if let Some(value) = meta_value.get(key) {
                            text.push_str(&format!("\n{key}：{value}"));
                        }
                    }
                }
                for (i, piece) in chunk_text(&text, 600, 80).into_iter().enumerate() {
                    out.push(Chunk {
                        source: "我的作品".to_owned(),
                        title: format!("{title}·设定#{i}"),
                        text: piece,
                    });
                }
            }
        }
    }
    if let Ok(mut stmt) = conn.prepare("select book_id, title, content from novel_chapters") {
        if let Ok(rows) = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1).unwrap_or_default(),
                row.get::<_, String>(2).unwrap_or_default(),
            ))
        }) {
            for (book_id, title, content) in rows.flatten() {
                if content.trim().is_empty() {
                    continue;
                }
                for (i, piece) in chunk_text(&content, 600, 80).into_iter().enumerate() {
                    out.push(Chunk {
                        source: "我的作品".to_owned(),
                        title: format!("{book_id}·{title}#{i}"),
                        text: piece,
                    });
                }
            }
        }
    }
}

fn collect_corpus_chunks(
    root: &Path,
    config: &KbConfig,
    out: &mut Vec<Chunk>,
    log: &mut Vec<String>,
) {
    let path = if config.corpus_jsonl.trim().is_empty() {
        root.join("kb").join("corpus.jsonl")
    } else {
        PathBuf::from(&config.corpus_jsonl)
    };
    if !path.is_file() {
        log.push(format!("未找到语料库 JSONL（{}），跳过", path.display()));
        return;
    }
    let Ok(raw) = std::fs::read_to_string(&path) else {
        log.push("语料库文件读取失败，跳过".to_owned());
        return;
    };
    let mut count = 0usize;
    for line in raw.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        let title = value
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("语料");
        let text = value.get("text").and_then(|v| v.as_str()).unwrap_or("");
        if text.chars().count() < 100 {
            continue;
        }
        for (i, piece) in chunk_text(text, 600, 80).into_iter().enumerate() {
            out.push(Chunk {
                source: "小说语料".to_owned(),
                title: format!("{title}#{i}"),
                text: piece,
            });
            count += 1;
        }
    }
    log.push(format!("语料库导入 {count} 块"));
}

pub struct BuildReport {
    pub source_counts: HashMap<String, u32>,
    pub log: Vec<String>,
    pub chunks: usize,
}

pub fn build_index(root: &Path, config: &KbConfig) -> (Index, BuildReport) {
    let mut chunks = Vec::new();
    let mut log = Vec::new();
    collect_doc_chunks(&config.effective_doc_dirs(), &mut chunks, &mut log);
    if config.include_works {
        collect_work_chunks(&mut chunks, &mut log);
    } else {
        log.push("按配置跳过云章作品库".to_owned());
    }
    collect_corpus_chunks(root, config, &mut chunks, &mut log);
    let index = Index::build(chunks);
    let report = BuildReport {
        source_counts: index.file.source_counts.clone(),
        chunks: index.file.chunks.len(),
        log,
    };
    (index, report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokenizer_emits_unigrams_and_bigrams() {
        let toks = tokenize("雨天书店 rain Book");
        assert!(toks.contains(&"雨".to_owned()));
        assert!(toks.contains(&"雨天".to_owned()));
        assert!(toks.contains(&"rain".to_owned()));
        assert!(toks.contains(&"book".to_owned()));
    }

    #[test]
    fn bm25_ranks_matching_chunk_first() {
        let chunks = vec![
            Chunk {
                source: "s".into(),
                title: "a".into(),
                text: "雨天书店的招牌被风吹得作响".into(),
            },
            Chunk {
                source: "s".into(),
                title: "b".into(),
                text: "机甲驾驶员在废墟中醒来".into(),
            },
            Chunk {
                source: "s".into(),
                title: "c".into(),
                text: "雨夜巷口的敲门声".into(),
            },
        ];
        let index = Index::build(chunks);
        let hits = index.search("雨夜书店", 2);
        assert!(!hits.is_empty());
        let first = &index.file.chunks[hits[0].0];
        assert!(first.text.contains("雨天书店"));
    }

    #[test]
    fn chunking_keeps_overlap_and_min_length() {
        let text = "甲".repeat(1500);
        let pieces = chunk_text(&text, 600, 80);
        assert!(pieces.len() >= 2);
        assert!(pieces.iter().all(|p| p.chars().count() >= 40));
    }
}
