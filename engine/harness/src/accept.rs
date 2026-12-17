//! 验收：harness 亲自跑命令 / 看文件，判定只看退出码与字节数。
//!
//! 与 Python 版逐条对齐的行为：
//! * `command`：经 `cmd /C` 跑，超时（条目自带 `timeout`，否则 900s）按**进程树**杀，
//!   超时一律判负（被杀进程可能回报退出码 0）；
//! * `artifact`：文件存在且字节数 >= `min_bytes`；
//! * evidence 的字段名与 Python 版一致，报告与工作台不用改。

use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

const DEFAULT_TIMEOUT: f64 = 900.0;
const TAIL_CHARS: usize = 2000;

fn tail(text: &str, max: usize) -> String {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= max {
        return text.to_owned();
    }
    chars[chars.len() - max..].iter().collect()
}

#[cfg(windows)]
fn shell_command(cmd: &str) -> Command {
    let mut c = Command::new("cmd");
    c.arg("/C").arg(cmd);
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    c.creation_flags(CREATE_NO_WINDOW);
    c
}

#[cfg(not(windows))]
fn shell_command(cmd: &str) -> Command {
    let mut c = Command::new("sh");
    c.arg("-c").arg(cmd);
    c
}

/// 按进程树杀（`cmd /C` 会派生子进程；只杀 shell 会留下真正在干活的那些）。
pub fn kill_tree(pid: u32) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let _ = Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .creation_flags(CREATE_NO_WINDOW)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    #[cfg(not(windows))]
    {
        let _ = Command::new("kill").args(["-9", &pid.to_string()]).status();
    }
}

/// 跑一条命令并收集证据（验收与**确定性节点**共用；超时按进程树杀）。
pub(crate) fn run_command(cmd: &str, workspace: &Path, timeout: Duration) -> Value {
    let started = Instant::now();
    let mut child = match shell_command(cmd)
        .current_dir(workspace)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
    {
        Ok(c) => c,
        Err(err) => {
            return json!({
                "exit": Value::Null, "stdout_tail": format!("spawn failed: {err}"),
                "timed_out": false, "seconds": 0.0,
            })
        }
    };

    // 两个读线程：不读的话子进程写满管道会卡死
    let (tx, rx) = mpsc::channel::<(bool, String)>();
    let mut handles = Vec::new();
    if let Some(stdout) = child.stdout.take() {
        let tx = tx.clone();
        handles.push(std::thread::spawn(move || {
            let mut acc = String::new();
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                acc.push_str(&line);
                acc.push('\n');
            }
            let _ = tx.send((false, acc));
        }));
    }
    if let Some(stderr) = child.stderr.take() {
        let tx = tx.clone();
        handles.push(std::thread::spawn(move || {
            let mut acc = String::new();
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                acc.push_str(&line);
                acc.push('\n');
            }
            let _ = tx.send((true, acc));
        }));
    }
    drop(tx);

    let deadline = started + timeout;
    let mut timed_out = false;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) => {
                if Instant::now() >= deadline {
                    timed_out = true;
                    kill_tree(child.id());
                    break child.wait().ok();
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(_) => break None,
        }
    };

    let mut stdout = String::new();
    let mut stderr = String::new();
    for _ in 0..handles.len() {
        if let Ok((is_err, text)) = rx.recv_timeout(Duration::from_secs(5)) {
            if is_err {
                stderr = text;
            } else {
                stdout = text;
            }
        }
    }
    for h in handles {
        let _ = h.join();
    }

    let exit = status.and_then(|s| s.code());
    let mut combined = stdout;
    if !stderr.is_empty() {
        if !combined.is_empty() {
            combined.push('\n');
        }
        combined.push_str(&stderr);
    }
    json!({
        "exit": exit,
        "stdout_tail": tail(&combined, TAIL_CHARS),
        "timed_out": timed_out,
        "seconds": (started.elapsed().as_secs_f64() * 100.0).round() / 100.0,
    })
}

/// 跑一条验收，返回 evidence（字段名与 Python 版一致）。
pub fn run_one(item: &Value, workspace: &Path) -> Value {
    let id = item.get("id").and_then(|v| v.as_str()).unwrap_or("?");
    let kind = item.get("kind").and_then(|v| v.as_str()).unwrap_or("");
    let started = Instant::now();
    match kind {
        "command" => {
            let cmd = item.get("cmd").and_then(|v| v.as_str()).unwrap_or("");
            let expect = item
                .get("expect_exit")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let timeout = item
                .get("timeout")
                .and_then(|v| v.as_f64())
                .filter(|t| *t > 0.0)
                .unwrap_or(DEFAULT_TIMEOUT);
            let result = run_command(cmd, workspace, Duration::from_secs_f64(timeout));
            let exit = result.get("exit").and_then(|v| v.as_i64());
            let timed_out = result
                .get("timed_out")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            // 超时一律判负：被杀的进程可能回报 0（Python 版实测踩过）
            let ok = !timed_out && exit == Some(expect);
            json!({
                "acceptance_id": id,
                "kind": "command",
                "cmd": cmd,
                "exit": exit,
                "expect_exit": expect,
                "ok": ok,
                "timed_out": timed_out,
                "seconds": result.get("seconds").cloned().unwrap_or(json!(0.0)),
                "stdout_tail": result.get("stdout_tail").cloned().unwrap_or(json!("")),
                "by": "harness",
            })
        }
        "artifact" => {
            let path = item.get("path").and_then(|v| v.as_str()).unwrap_or("");
            let min_bytes = item.get("min_bytes").and_then(|v| v.as_u64()).unwrap_or(1);
            let full = workspace.join(path);
            let bytes = std::fs::metadata(&full).map(|m| m.len()).unwrap_or(0);
            let ok = bytes >= min_bytes;
            json!({
                "acceptance_id": id,
                "kind": "artifact",
                "path": path,
                "bytes": bytes,
                "min_bytes": min_bytes,
                "ok": ok,
                "seconds": (started.elapsed().as_secs_f64() * 100.0).round() / 100.0,
                "by": "harness",
            })
        }
        "provenance" => crate::artifacts::check_provenance(item, workspace),
        "check" => {
            // 可注册验收器（`verifiers` 模块）：spec 只声明「要什么」，怎么查在代码里。
            let name = item.get("check").and_then(|v| v.as_str()).unwrap_or("");
            let result = crate::verifiers::run(name, workspace, item);
            let ok = result.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
            let mut evidence = json!({
                "acceptance_id": id,
                "kind": "check",
                "check": name,
                "ok": ok,
                "seconds": (started.elapsed().as_secs_f64() * 100.0).round() / 100.0,
                "by": "harness",
            });
            // 验收器给的细节（path / duration / expect / tol / error …）原样带出：
            // 报告里要能看出「查到了什么」，而不是只有一句 ok。
            if let Some(object) = result.as_object() {
                for (key, value) in object {
                    if matches!(
                        key.as_str(),
                        "ok" | "acceptance_id" | "kind" | "by" | "seconds"
                    ) {
                        continue;
                    }
                    evidence[key.as_str()] = value.clone();
                }
            }
            evidence
        }
        other => json!({
            "acceptance_id": id, "kind": other, "ok": false,
            "error": "unsupported acceptance kind", "by": "harness",
        }),
    }
}

/// 阶段顺序门：按 stage 顺序逐组跑，前一阶段有失败就不再进入下一阶段。
///
/// 分组规则：
/// - 不带 `stage` 的条目算「基础验收」，最先跑；
/// - 其余按在 acceptance 里首次出现的顺序排；
/// - 某一组有失败 → 后面的组全部标 `skipped`（`ok=false`、`skipped=true`），
///   这样报告里能看出「是被前一阶段挡住的」，而不是「这一步自己没做对」。
pub fn run_staged(acceptance: &[Value], workspace: &Path) -> Vec<Value> {
    let mut order: Vec<String> = Vec::new();
    let mut groups: std::collections::HashMap<String, Vec<&Value>> =
        std::collections::HashMap::new();
    for item in acceptance {
        let stage = item
            .get("stage")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_owned();
        if !groups.contains_key(&stage) {
            order.push(stage.clone());
            groups.insert(stage.clone(), Vec::new());
        }
        groups.get_mut(&stage).unwrap().push(item);
    }
    // 基础验收优先，其余保持首次出现顺序（sort_by_key 是稳定排序）
    order.sort_by_key(|stage| if stage.is_empty() { 0 } else { 1 });

    let mut out: Vec<Value> = Vec::new();
    let mut blocked_by: Option<String> = None;
    for stage in order {
        let items = groups.get(&stage).cloned().unwrap_or_default();
        if let Some(reason) = &blocked_by {
            for item in items {
                let id = item.get("id").and_then(|v| v.as_str()).unwrap_or("?");
                let kind = item.get("kind").and_then(|v| v.as_str()).unwrap_or("");
                let mut evidence = json!({
                    "acceptance_id": id,
                    "kind": kind,
                    "ok": false,
                    "skipped": true,
                    "reason": format!("前一阶段「{reason}」未通过，本阶段未执行"),
                    "by": "harness",
                });
                // 把「本来要检查什么」也带上：界面能显示路径/字节数/要查的输入，而不是一串问号
                for key in [
                    "path",
                    "min_bytes",
                    "cmd",
                    "expect_exit",
                    "check",
                    "require",
                    "from",
                    "own",
                ] {
                    if let Some(value) = item.get(key) {
                        evidence[key] = value.clone();
                    }
                }
                if !stage.is_empty() {
                    evidence["stage"] = json!(stage);
                }
                out.push(evidence);
            }
            continue;
        }
        let mut stage_ok = true;
        for item in items {
            let mut evidence = run_one(item, workspace);
            if !stage.is_empty() {
                evidence["stage"] = json!(stage);
            }
            if !evidence
                .get("ok")
                .and_then(|v| v.as_bool())
                .unwrap_or(false)
            {
                stage_ok = false;
            }
            out.push(evidence);
        }
        // 基础验收失败也算「挡住」，但没有阶段名，用 "(基础验收)" 表示
        if !stage_ok {
            blocked_by = Some(if stage.is_empty() {
                "(基础验收)".to_owned()
            } else {
                stage
            });
        }
    }
    out
}

/// 按阶段汇总证据，给报告和事件用：`[{stage, total, passed, ok, skipped}]`。
pub fn stages_summary(evidence: &[Value]) -> Vec<Value> {
    let mut order: Vec<String> = Vec::new();
    let mut buckets: std::collections::HashMap<String, (usize, usize, bool)> =
        std::collections::HashMap::new();
    for item in evidence {
        let stage = item
            .get("stage")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_owned();
        if !buckets.contains_key(&stage) {
            order.push(stage.clone());
            buckets.insert(stage.clone(), (0, 0, false));
        }
        let entry = buckets.get_mut(&stage).unwrap();
        entry.0 += 1;
        let ok = item.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
        if ok {
            entry.1 += 1;
        }
        if item
            .get("skipped")
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
        {
            entry.2 = true;
        }
    }
    order
        .into_iter()
        .map(|stage| {
            let (total, passed, skipped) = buckets[&stage];
            json!({
                "stage": if stage.is_empty() { "(基础)" } else { stage.as_str() },
                "total": total,
                "passed": passed,
                "ok": total > 0 && passed == total,
                "skipped": skipped,
            })
        })
        .collect()
}
pub fn run_all(acceptance: &[Value], workspace: &Path) -> Vec<Value> {
    acceptance
        .iter()
        .map(|item| {
            let mut evidence = run_one(item, workspace);
            // 阶段分组（C2）：套件里的 acceptance 可带 stage，证据原样带出，便于按阶段归因。
            if let Some(stage) = item.get("stage") {
                evidence["stage"] = stage.clone();
            }
            evidence
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn run_all_preserves_stage_marker() {
        let base = std::env::temp_dir().join(format!("harness-accept-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        std::fs::write(base.join("f.txt"), "ok").unwrap();
        let acceptance = vec![json!({
            "id": "a", "kind": "artifact", "path": "f.txt", "min_bytes": 1, "stage": "s1"
        })];
        let evidence = run_all(&acceptance, &base);
        assert_eq!(evidence[0]["stage"], json!("s1"));
        assert_eq!(evidence[0]["ok"], json!(true));
    }

    /// `kind: check` 走可注册验收器表：名字对得上就调它，细节并进 evidence；
    /// 名字认不出 → 判负并把已注册名字列出来（不许静默当通过）。
    #[test]
    fn check_kind_dispatches_to_registered_verifier() {
        fn has_suffix(workspace: &Path, item: &Value) -> Value {
            let path = item.get("path").and_then(|v| v.as_str()).unwrap_or("");
            let suffix = item.get("suffix").and_then(|v| v.as_str()).unwrap_or("");
            json!({
                "ok": workspace.join(path).exists() && path.ends_with(suffix),
                "verifier": "has-suffix",
                "path": path,
                "suffix": suffix,
            })
        }
        crate::verifiers::register_verifier("has-suffix", has_suffix);
        let base = std::env::temp_dir().join(format!("harness-check-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        std::fs::write(base.join("out.mp4"), b"x").unwrap();

        let evidence = run_all(
            &[json!({
                "id": "d", "kind": "check", "check": "has-suffix",
                "path": "out.mp4", "suffix": ".mp4"
            })],
            &base,
        );
        assert_eq!(evidence[0]["ok"], json!(true), "{:?}", evidence[0]);
        assert_eq!(evidence[0]["kind"], json!("check"));
        assert_eq!(evidence[0]["check"], json!("has-suffix"));
        assert_eq!(
            evidence[0]["verifier"],
            json!("has-suffix"),
            "验收器的细节要带出来"
        );
        assert_eq!(evidence[0]["suffix"], json!(".mp4"));

        let unknown = run_all(
            &[json!({"id": "u", "kind": "check", "check": "no-such-verifier"})],
            &base,
        );
        assert_eq!(unknown[0]["ok"], json!(false));
        assert!(unknown[0]["error"]
            .as_str()
            .unwrap_or("")
            .contains("没有名为 no-such-verifier 的验收器"));
    }

    /// `kind: provenance` 由 accept 分发到 artifacts：上游清单对得上 → 过；
    /// 上游产物改一个字节 → 不过（这条是验收门要求的「反向实测」的单测版）。
    #[test]
    fn provenance_kind_fails_after_tampering_upstream_artifact() {
        let base = std::env::temp_dir().join(format!("harness-prov-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(base.join("clips")).unwrap();
        std::fs::write(base.join("clips/a.bin"), b"AAAA").unwrap();
        let inputs = vec![crate::artifacts::DeclaredInput {
            path: "clips/a.bin".to_owned(),
            producer: Some("clip-a".to_owned()),
        }];
        crate::artifacts::write_inputs_manifest(&base, "p", "clip-a", &inputs, &[]).unwrap();
        let acceptance = vec![json!({
            "id": "prov", "kind": "provenance",
            "from": "pipeline/clip-a.inputs.json",
            "require": "clips/a.bin",
        })];
        let ok = run_all(&acceptance, &base);
        assert_eq!(ok[0]["ok"], json!(true), "{:?}", ok[0]);
        assert_eq!(ok[0]["kind"], json!("provenance"));
        assert_eq!(ok[0]["entries"][0]["match"], json!(true));

        std::fs::write(base.join("clips/a.bin"), b"AAAB").unwrap();
        let bad = run_all(&acceptance, &base);
        assert_eq!(
            bad[0]["ok"],
            json!(false),
            "改一个字节就必须判负：{:?}",
            bad[0]
        );
        assert_eq!(bad[0]["entries"][0]["match"], json!(false));
        assert!(!bad[0]["errors"].as_array().unwrap().is_empty());
    }

    /// 阶段顺序门：前一段失败后，后面的阶段不执行，标 skipped。
    #[test]
    fn run_staged_stops_after_first_failing_stage() {
        let base = std::env::temp_dir().join(format!("harness-staged-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        std::fs::write(base.join("ok.txt"), "ok").unwrap();

        let acceptance = vec![
            json!({"id": "base", "kind": "artifact", "path": "ok.txt", "min_bytes": 1}),
            json!({"id": "s1", "kind": "artifact", "path": "ok.txt", "min_bytes": 1, "stage": "stage-1"}),
            json!({"id": "s2", "kind": "artifact", "path": "missing.txt", "min_bytes": 1, "stage": "stage-2"}),
            json!({"id": "s3", "kind": "artifact", "path": "ok.txt", "min_bytes": 1, "stage": "stage-3"}),
        ];
        let evidence = run_staged(&acceptance, &base);
        assert_eq!(evidence[0]["ok"], json!(true), "基础验收先跑且通过");
        assert_eq!(evidence[1]["ok"], json!(true), "stage-1 通过");
        assert_eq!(evidence[2]["ok"], json!(false), "stage-2 缺文件");
        assert_eq!(
            evidence[2].get("skipped"),
            None,
            "stage-2 是自己跑的，不是被跳过"
        );
        assert_eq!(
            evidence[3]["skipped"],
            json!(true),
            "stage-3 被前一阶段挡住"
        );
        assert_eq!(evidence[3]["ok"], json!(false));

        let summary = stages_summary(&evidence);
        assert_eq!(summary[0]["stage"], json!("(基础)"));
        assert_eq!(summary[1]["stage"], json!("stage-1"));
        assert_eq!(summary[2]["stage"], json!("stage-2"));
        assert_eq!(summary[2]["ok"], json!(false));
        assert_eq!(summary[3]["skipped"], json!(true));
    }

    /// 基础验收失败：所有阶段都不执行。
    #[test]
    fn run_staged_blocks_all_stages_when_base_fails() {
        let base = std::env::temp_dir().join(format!("harness-staged-base-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        let acceptance = vec![
            json!({"id": "base", "kind": "artifact", "path": "nope.txt", "min_bytes": 1}),
            json!({"id": "s1", "kind": "artifact", "path": "ok.txt", "min_bytes": 1, "stage": "stage-1"}),
        ];
        let evidence = run_staged(&acceptance, &base);
        assert_eq!(evidence[0]["ok"], json!(false));
        assert_eq!(evidence[1]["skipped"], json!(true));
        assert!(evidence[1]["reason"].as_str().unwrap().contains("基础验收"));
    }
}
