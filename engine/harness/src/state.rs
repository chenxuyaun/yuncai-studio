//! 运行记录的状态与磁盘布局。
//!
//! **磁盘格式必须和 Python 版一致**（`state.json` / `events.jsonl` / `rounds/round_N/*`），
//! 这样已有的 40+ 个 run 记录继续可读，Python 版的 149 项测试也能当对照。
//! 字段名一个都不能改 —— 改了就只是"另一个看起来差不多的东西"。

use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

pub const SCHEMA_VERSION: u64 = 1;

/// 一个 run 目录。所有写盘都从这里过，便于统一路径与原子性。
pub struct Run {
    pub dir: PathBuf,
    pub state: Value,
    seq: u64,
}

#[cfg(windows)]
pub(crate) fn now_iso() -> String {
    // 与 Python 版一致：写**本地时间**（不带 Z）。用 UTC 会让报告在本地看起来差 8 小时。
    #[repr(C)]
    #[derive(Default)]
    struct SystemTime {
        year: u16,
        month: u16,
        day_of_week: u16,
        day: u16,
        hour: u16,
        minute: u16,
        second: u16,
        milliseconds: u16,
    }
    extern "system" {
        fn GetLocalTime(lp_system_time: *mut SystemTime);
    }
    let mut t = SystemTime::default();
    unsafe { GetLocalTime(&mut t) };
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}",
        t.year, t.month, t.day, t.hour, t.minute, t.second
    )
}

#[cfg(not(windows))]
pub(crate) fn now_iso() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("{}", secs)
}
/// 从任务文件里抠出 `yaml acceptance` 块并解析成条目。
///
/// 这套子集和 Python 版逐条对齐（键值、`- ` 起项、引号、整数），因为它读的是**同一批**
/// 任务文件；任何宽容或严格程度的差异都会让两个实现对同一任务给出不同验收。
pub fn parse_acceptance(text: &str) -> Result<Vec<Value>, String> {
    let mut block: Vec<&str> = Vec::new();
    let mut in_block = false;
    for line in text.lines() {
        let stripped = line.trim();
        if !in_block {
            if stripped.starts_with("```") && stripped.contains("acceptance") {
                in_block = true;
            }
            continue;
        }
        if stripped.starts_with("```") {
            break;
        }
        block.push(line);
    }
    if !in_block {
        return Err("task file has no ```yaml acceptance block".to_owned());
    }

    let mut items: Vec<Map<String, Value>> = Vec::new();
    let mut cur: Option<Map<String, Value>> = None;
    for (lineno, raw) in block.iter().enumerate() {
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let line = raw.trim_end();
        let mut body = line.trim_start();
        if body.starts_with("- ") {
            if let Some(done) = cur.take() {
                items.push(done);
            }
            body = &body[2..];
            cur = Some(Map::new());
        } else if cur.is_none() {
            return Err(format!(
                "acceptance line {}: content before the first '- ': {raw:?}",
                lineno + 1
            ));
        }
        let Some((key, val)) = body.split_once(':') else {
            return Err(format!(
                "acceptance line {}: not 'key: value': {raw:?}",
                lineno + 1
            ));
        };
        let mut value = val.trim();
        if value.len() >= 2 {
            let first = value.chars().next().unwrap();
            let last = value.chars().last().unwrap();
            if first == last && (first == '"' || first == '\'') {
                value = &value[1..value.len() - 1];
            }
        }
        // 整数（含负号，崩溃码 -1073741510 必须是数字，否则验收永远过不了）
        let parsed = if !value.is_empty()
            && (value.parse::<i64>().is_ok())
            && value
                .chars()
                .enumerate()
                .all(|(i, c)| c.is_ascii_digit() || (i == 0 && (c == '-' || c == '+')))
        {
            json!(value.parse::<i64>().unwrap())
        } else {
            json!(value)
        };
        cur.as_mut().unwrap().insert(key.trim().to_owned(), parsed);
    }
    if let Some(done) = cur.take() {
        items.push(done);
    }
    if items.is_empty() {
        return Err("acceptance block is empty".to_owned());
    }

    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for mut item in items {
        let id = item
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_owned();
        if id.is_empty() {
            return Err(format!("acceptance entry without an id: {item:?}"));
        }
        if !seen.insert(id.clone()) {
            return Err(format!(
                "duplicate acceptance id {id:?} -- ids must be stable across rounds (5.2)"
            ));
        }
        match item.get("kind").and_then(|v| v.as_str()).unwrap_or("") {
            "command" => {
                if !item.contains_key("cmd") {
                    return Err(format!("acceptance {id}: command needs 'cmd'"));
                }
                item.entry("expect_exit".to_owned()).or_insert(json!(0));
            }
            "artifact" => {
                if !item.contains_key("path") {
                    return Err(format!("acceptance {id}: artifact needs 'path'"));
                }
                item.entry("min_bytes".to_owned()).or_insert(json!(1));
            }
            // 产物来源：本节点输出必须由这些上游输入拼成（见 `artifacts` 模块）
            "provenance" => {
                if !item.contains_key("require") {
                    return Err(format!(
                        "acceptance {id}: provenance needs 'require'（本节点输出必须由这些输入拼成）"
                    ));
                }
            }
            // 可注册验收器：`check` 是验收器名字（见 `verifiers` 模块）
            "check" => {
                if !item.contains_key("check") {
                    return Err(format!(
                        "acceptance {id}: check needs 'check'（验收器名字，如 duration / sha256）"
                    ));
                }
            }
            other => {
                return Err(format!(
                    "acceptance {id:?}: kind must be 'command' / 'artifact' / 'provenance' / 'check', got {other:?}"
                ))
            }
        }
        out.push(Value::Object(item));
    }
    Ok(out)
}

/// 当前可执行文件的指纹（16 位十六进制）。run 把它记在 `state.code.harness_rs`，
/// 验收审计据此可以只挑「同一份引擎产出的 run」（按引擎版本切的第二种口径）。
///
/// 不引 sha2：只是一个「同一份二进制」的判断，FNV-1a 采样每隔 4KB 取一个字节够用，
/// 而且必须和旧 run 里已有的值同算法 —— 改了就等于把所有历史指纹作废。
pub(crate) fn exe_fingerprint() -> String {
    let exe = std::env::current_exe().unwrap_or_else(|_| std::path::PathBuf::from("harness-rs"));
    fs::read(&exe)
        .map(|bytes| {
            let mut h: u64 = 0xcbf2_9ce4_8422_2325;
            for b in bytes.iter().step_by(4096) {
                h ^= *b as u64;
                h = h.wrapping_mul(0x100_0000_01b3);
            }
            format!("{h:016x}")
        })
        .unwrap_or_else(|_| "unknown".to_owned())
}

impl Run {
    /// 新建一个 run 目录并把初始 state 落盘。
    pub fn create(
        run_dir: &Path,
        task_path: &Path,
        workspace: &Path,
        mode: &str,
        max_rounds: u32,
        purpose: &str,
    ) -> Result<Self, String> {
        let text = fs::read_to_string(task_path).map_err(|e| format!("读任务文件失败: {e}"))?;
        let acceptance = parse_acceptance(&text)?;
        fs::create_dir_all(run_dir).map_err(|e| format!("建 run 目录失败: {e}"))?;
        fs::create_dir_all(run_dir.join("rounds")).map_err(|e| e.to_string())?;

        // 代码指纹：Python 版记 goal.py 的 sha256；Rust 版记二进制自身，语义相同
        let exe_hash = exe_fingerprint();

        let state = json!({
            "schema_version": SCHEMA_VERSION,
            "run_id": run_dir.file_name().and_then(|n| n.to_str()).unwrap_or("run"),
            "goal": text,
            "purpose": purpose,
            "code": {
                "harness_rs": exe_hash,
                "at": now_iso(),
            },
            "task_file": task_path.display().to_string(),
            "workspace": workspace.display().to_string(),
            "mode": mode,
            "created_at": now_iso(),
            "budget": {"max_rounds": max_rounds, "rounds_started": 0, "retries_used": 0},
            "acceptance": acceptance,
            "rounds": [],
            "rollback_on_fail": false,
            "outcome": Value::Null,
        });

        let mut run = Self {
            dir: run_dir.to_path_buf(),
            state,
            seq: 0,
        };
        run.save_state()?;
        run.event(
            "run/init",
            json!({"task_file": task_path.display().to_string(),
                                     "workspace": workspace.display().to_string(),
                                     "mode": mode, "max_rounds": max_rounds}),
        );
        run.event(
            "run/code",
            run.state.get("code").cloned().unwrap_or(Value::Null),
        );
        Ok(run)
    }

    pub fn load(run_dir: &Path) -> Result<Self, String> {
        let path = run_dir.join("state.json");
        let text = fs::read_to_string(&path).map_err(|e| format!("读 state.json 失败: {e}"))?;
        let state: Value =
            serde_json::from_str(&text).map_err(|e| format!("state.json 解析失败: {e}"))?;
        let version = state
            .get("schema_version")
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        if version != SCHEMA_VERSION {
            return Err(format!(
                "schema_version {version} is not {SCHEMA_VERSION}; refusing to load (no migration by design)"
            ));
        }
        // 已有事件数决定 seq 起点，保证序号单调
        let seq = Self::count_events(run_dir);
        Ok(Self {
            dir: run_dir.to_path_buf(),
            state,
            seq,
        })
    }

    fn count_events(dir: &Path) -> u64 {
        let path = dir.join("events.jsonl");
        let Ok(file) = fs::File::open(path) else {
            return 0;
        };
        BufReader::new(file).lines().map_while(Result::ok).count() as u64
    }

    pub fn save_state(&self) -> Result<(), String> {
        let path = self.dir.join("state.json");
        let text = serde_json::to_string_pretty(&self.state).map_err(|e| e.to_string())?;
        let tmp = self.dir.join("state.json.tmp");
        fs::write(&tmp, text).map_err(|e| e.to_string())?;
        fs::rename(&tmp, &path).map_err(|e| format!("写 state.json 失败: {e}"))
    }

    /// 追加一条事件（`events.jsonl`，一行一个 JSON）。
    pub fn event(&mut self, type_: &str, data: Value) {
        self.seq += 1;
        let rec = json!({
            "seq": self.seq,
            "time": now_iso(),
            "type": type_,
            "data": data,
        });
        if let Ok(mut line) = serde_json::to_string(&rec) {
            line.push('\n');
            let path = self.dir.join("events.jsonl");
            if let Ok(mut file) = fs::OpenOptions::new().create(true).append(true).open(path) {
                let _ = file.write_all(line.as_bytes());
                let _ = file.flush();
            }
        }
    }

    pub fn round_dir(&self, n: u32) -> PathBuf {
        self.dir.join("rounds").join(format!("round_{n}"))
    }

    /// 写某一轮的附带文件（audit.json / handoff.json / workspace.diff ...）。
    pub fn write_round_file(&self, n: u32, name: &str, content: &str) -> Result<(), String> {
        let dir = self.round_dir(n);
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        fs::write(dir.join(name), content).map_err(|e| format!("写 {name} 失败: {e}"))
    }

    pub fn checkpoint(&mut self) -> Result<(), String> {
        self.save_state()?;
        let started = self
            .state
            .pointer("/budget/rounds_started")
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        self.event("run/checkpoint", json!({"rounds_started": started}));
        Ok(())
    }

    pub fn acceptance(&self) -> Vec<Value> {
        self.state
            .get("acceptance")
            .and_then(|a| a.as_array())
            .cloned()
            .unwrap_or_default()
    }

    pub fn rounds(&self) -> Vec<Value> {
        self.state
            .get("rounds")
            .and_then(|r| r.as_array())
            .cloned()
            .unwrap_or_default()
    }

    pub fn budget(&self) -> HashMap<String, u64> {
        let mut out = HashMap::new();
        if let Some(b) = self.state.get("budget").and_then(|b| b.as_object()) {
            for (k, v) in b {
                if let Some(n) = v.as_u64() {
                    out.insert(k.clone(), n);
                }
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TASK: &str = "# t\n\n```yaml acceptance\n- id: A1\n  kind: command\n  cmd: \"echo hi\"\n  expect_exit: 0\n- id: A2\n  kind: artifact\n  path: out.txt\n  min_bytes: 3\n```\n";

    #[test]
    fn parses_the_same_subset_as_the_python_parser() {
        let items = parse_acceptance(TASK).expect("should parse");
        assert_eq!(items.len(), 2);
        assert_eq!(items[0]["id"], json!("A1"));
        assert_eq!(items[0]["cmd"], json!("echo hi"));
        assert_eq!(items[0]["expect_exit"], json!(0));
        // artifact 默认 min_bytes = 1（与 Python 版一致）
        assert_eq!(items[1]["path"], json!("out.txt"));
        assert_eq!(items[1]["min_bytes"], json!(3));
    }

    #[test]
    fn artifact_defaults_min_bytes_like_the_python_version() {
        let text = "```yaml acceptance\n- id: A1\n  kind: artifact\n  path: x\n```\n";
        let items = parse_acceptance(text).unwrap();
        assert_eq!(items[0]["min_bytes"], json!(1));
    }

    #[test]
    fn a_negative_exit_code_stays_a_number() {
        // 崩溃码 -1073741510 必须是数字，否则「期望进程崩掉」的验收永远过不了（review O8）
        let text = "```yaml acceptance\n- id: A1\n  kind: command\n  cmd: x\n  expect_exit: -1073741510\n```\n";
        let items = parse_acceptance(text).unwrap();
        assert_eq!(items[0]["expect_exit"], json!(-1073741510i64));
    }

    #[test]
    fn refuses_the_same_malformed_inputs_as_python() {
        assert!(parse_acceptance("# no block").is_err());
        assert!(
            parse_acceptance("```yaml acceptance\n```\n").is_err(),
            "空块要拒"
        );
        assert!(
            parse_acceptance("```yaml acceptance\n- id: A1\n  kind: artifact\n```\n").is_err(),
            "artifact 缺 path 要拒"
        );
        assert!(
            parse_acceptance("```yaml acceptance\n- id: A1\n  kind: command\n```\n").is_err(),
            "command 缺 cmd 要拒"
        );
        let dup = "```yaml acceptance\n- id: A1\n  kind: command\n  cmd: x\n- id: A1\n  kind: command\n  cmd: y\n```\n";
        assert!(parse_acceptance(dup).is_err(), "重复 id 要拒");
    }

    /// 新的两种验收原语也要能过解析器（否则手写 spec 会在解析这一步就被拒掉）。
    #[test]
    fn parses_provenance_and_check_kinds() {
        let text = "```yaml acceptance\n\
- id: from-upstream\n  kind: provenance\n  from: pipeline/merge.inputs.json\n  require: clips/a.mp4,clips/b.mp4\n\
- id: dur\n  kind: check\n  check: duration\n  path: out.mp4\n  expect: 20\n  tol: 0.5\n```\n";
        let items = parse_acceptance(text).expect("两种新写法都该认");
        assert_eq!(items[0]["kind"], json!("provenance"));
        assert_eq!(items[0]["require"], json!("clips/a.mp4,clips/b.mp4"));
        assert_eq!(items[1]["check"], json!("duration"));
        assert_eq!(items[1]["expect"], json!(20));
        assert_eq!(items[1]["tol"], json!("0.5"), "小数在 YAML 子集里是字符串");

        assert!(
            parse_acceptance("```yaml acceptance\n- id: p\n  kind: provenance\n```\n").is_err(),
            "provenance 缺 require 要拒"
        );
        assert!(
            parse_acceptance("```yaml acceptance\n- id: c\n  kind: check\n```\n").is_err(),
            "check 缺验收器名字要拒"
        );
    }
}
