//! 可注册验收器：acceptance `kind: check` + `check: <名字>` 背后的那张表。
//!
//! 为什么要有它：`ffprobe -show_entries format=duration …` 这种检查以前只能写成
//! `kind: command` 抄进每条 spec —— 抄错一个参数就变成「命令退出码 0，其实是空输出」，
//! 而且同一个检查在 N 个模板里各有一份，改不动。这里把「怎么查」收进代码，
//! spec 只声明**要什么**：
//!
//! ```yaml
//! - id: out-duration
//!   kind: check
//!   check: duration     # 验收器名字
//!   path: out.mp4
//!   expect: 20          # 秒
//!   tol: 0.5            # 可选，默认 0.5
//! ```
//!
//! 注册一个新验收器 = 写一个 `fn(&Path, &Value) -> Value` + 调一次
//! [`register_verifier`]（不认识的模板字段照样能读，`item` 是整条 acceptance 条目）：
//!
//! ```ignore
//! fn audio_loudness(workspace: &Path, item: &Value) -> Value {
//!     // …跑一遍检查，返回 {"ok": bool, ...细节}
//!     json!({"ok": true, "verifier": "loudness"})
//! }
//! accept::verifiers::register_verifier("loudness", audio_loudness);
//! ```
//!
//! 验收器的返回值只要带 `ok`，其余字段会原样并进 evidence（报告里能看出查到了什么）。

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::{Mutex, OnceLock};

use serde_json::{json, Value};

/// 验收器签名：拿到节点工作区 + 整条 acceptance 条目，返回 `{"ok": bool, …}`。
pub type Verifier = fn(&Path, &Value) -> Value;

fn custom() -> &'static Mutex<BTreeMap<String, Verifier>> {
    static REGISTRY: OnceLock<Mutex<BTreeMap<String, Verifier>>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(BTreeMap::new()))
}

/// 注册（或覆盖）一个验收器。名字就是 acceptance 里 `check:` 要写的那个。
pub fn register_verifier(name: &str, verifier: Verifier) {
    let name = name.trim();
    if name.is_empty() {
        return;
    }
    custom().lock().unwrap().insert(name.to_owned(), verifier);
}

/// 已注册的验收器名字（内置 + 自定义），出错时列给用户看。
pub fn names() -> Vec<String> {
    let mut out: Vec<String> = builtin_names()
        .iter()
        .map(|name| (*name).to_owned())
        .collect();
    for name in custom().lock().unwrap().keys() {
        if !out.contains(name) {
            out.push(name.clone());
        }
    }
    out
}

fn builtin_names() -> &'static [&'static str] {
    &["duration", "sha256", "changed"]
}

fn builtin(name: &str) -> Option<Verifier> {
    match name {
        "duration" => Some(duration_verifier),
        "sha256" => Some(sha256_verifier),
        "changed" => Some(changed_verifier),
        _ => None,
    }
}

/// 跑一个验收器。自定义优先（测试可以覆盖内置的，便于构造反例）。
pub fn run(name: &str, workspace: &Path, item: &Value) -> Value {
    let name = name.trim();
    if name.is_empty() {
        return json!({"ok": false, "error": "check 验收缺少 check（验收器名字）"});
    }
    if let Some(verifier) = custom().lock().unwrap().get(name).copied() {
        return verifier(workspace, item);
    }
    match builtin(name) {
        Some(verifier) => verifier(workspace, item),
        None => json!({
            "ok": false,
            "verifier": name,
            "error": format!("没有名为 {name} 的验收器；已注册：{}", names().join(", ")),
        }),
    }
}

fn number(item: &Value, key: &str) -> Option<f64> {
    // YAML 子集只把整数切成数字，`tol: 0.5` 会以字符串进来 —— 两种都认
    item.get(key).and_then(|value| {
        value.as_f64().or_else(|| {
            value
                .as_str()
                .and_then(|text| text.trim().parse::<f64>().ok())
        })
    })
}

fn text<'a>(item: &'a Value, key: &str) -> &'a str {
    item.get(key)
        .and_then(|value| value.as_str())
        .unwrap_or("")
        .trim()
}

/// `duration`：ffprobe 量时长，和 `expect`（秒）比，容差 `tol`（默认 0.5s）。
fn duration_verifier(workspace: &Path, item: &Value) -> Value {
    let path = text(item, "path");
    if path.is_empty() {
        return json!({"ok": false, "verifier": "duration", "error": "duration 验收器需要 path"});
    }
    let Some(expect) = number(item, "expect") else {
        return json!({
            "ok": false, "verifier": "duration", "path": path,
            "error": "duration 验收器需要 expect（期望秒数）",
        });
    };
    let tol = number(item, "tol").unwrap_or(0.5).abs();
    let full = workspace.join(path);
    match crate::artifacts::ffprobe_duration(&full) {
        Ok(duration) => {
            let delta = (duration - expect).abs();
            json!({
                "ok": delta <= tol,
                "verifier": "duration",
                "path": path,
                "expect": expect,
                "tol": tol,
                "duration": (duration * 1000.0).round() / 1000.0,
                "delta": (delta * 1000.0).round() / 1000.0,
            })
        }
        Err(error) => json!({
            "ok": false, "verifier": "duration", "path": path, "expect": expect, "error": error,
        }),
    }
}

/// `sha256`：文件哈希等于 `expect`（大小写不敏感）。
fn sha256_verifier(workspace: &Path, item: &Value) -> Value {
    let path = text(item, "path");
    let expect = text(item, "expect").to_ascii_lowercase();
    if path.is_empty() {
        return json!({"ok": false, "verifier": "sha256", "error": "sha256 验收器需要 path"});
    }
    if expect.is_empty() {
        return json!({
            "ok": false, "verifier": "sha256", "path": path,
            "error": "sha256 验收器需要 expect（十六进制哈希）",
        });
    }
    match crate::sha256::file_hex(&workspace.join(path)) {
        Ok(actual) => json!({
            "ok": actual == expect,
            "verifier": "sha256",
            "path": path,
            "expect": expect,
            "actual": actual,
        }),
        Err(error) => json!({
            "ok": false, "verifier": "sha256", "path": path, "expect": expect,
            "error": format!("读不到文件：{error}"),
        }),
    }
}

/// `changed`：文件**现在的哈希必须与清单里记下的不同** —— 「这一步确实改过它」。
///
/// 存在的理由很具体：反向验收（「改上游产物一个字节 → 下游必须失败」）里，如果那个
/// 「改动」步骤悄悄没生效，整条反向测试就会**空转通过**。这不是假想 —— 2026-11-13 第一次写
/// 这条 spec 时，powershell 的引号被 `cmd /C` 吃掉，`tamper` 节点「成功」了但一个字节都没改，
/// 下游 provenance 当然照样过。所以要能声明「我确实改了」，并且真去比。
///
/// 字段：`path`（必填）、`manifest`（可选，清单路径；省略则扫 `pipeline/*.inputs.json`）。
fn changed_verifier(workspace: &Path, item: &Value) -> Value {
    let path = text(item, "path");
    if path.is_empty() {
        return json!({"ok": false, "verifier": "changed", "error": "changed 验收器需要 path"});
    }
    let wanted = crate::artifacts::normalize(path);
    let mut candidates: Vec<std::path::PathBuf> = Vec::new();
    let explicit = text(item, "manifest");
    if !explicit.is_empty() {
        candidates.push(workspace.join(crate::artifacts::normalize(explicit)));
    } else if let Ok(entries) = std::fs::read_dir(workspace.join(crate::artifacts::MANIFEST_DIR)) {
        let mut found: Vec<std::path::PathBuf> = entries
            .flatten()
            .map(|entry| entry.path())
            .filter(|candidate| {
                candidate
                    .file_name()
                    .and_then(|name| name.to_str())
                    .map(|name| name.ends_with(".inputs.json"))
                    .unwrap_or(false)
            })
            .collect();
        found.sort();
        candidates.extend(found);
    }

    let mut recorded: Option<(String, String)> = None;
    for candidate in &candidates {
        let Ok(manifest) = crate::artifacts::load_manifest(candidate) else {
            continue;
        };
        let label = candidate
            .strip_prefix(workspace)
            .unwrap_or(candidate)
            .to_string_lossy()
            .replace('\\', "/");
        let hit = manifest
            .get("inputs")
            .and_then(|value| value.as_array())
            .and_then(|items| {
                items.iter().find(|entry| {
                    entry
                        .get("path")
                        .and_then(|value| value.as_str())
                        .map(crate::artifacts::normalize)
                        .as_deref()
                        == Some(wanted.as_str())
                })
            });
        if let Some(hash) = hit
            .and_then(|entry| entry.get("sha256"))
            .and_then(|value| value.as_str())
        {
            recorded = Some((hash.to_owned(), label));
            break;
        }
    }

    let Some((recorded_hash, manifest_label)) = recorded else {
        return json!({
            "ok": false, "verifier": "changed", "path": path,
            "error": format!("清单里没有 {path} 的哈希记录（changed 要靠它记下改之前的字节）"),
        });
    };
    match crate::sha256::file_hex(&workspace.join(&wanted)) {
        Ok(actual) => json!({
            "ok": actual != recorded_hash,
            "verifier": "changed",
            "path": path,
            "manifest": manifest_label,
            "recorded": recorded_hash,
            "actual": actual,
        }),
        Err(error) => json!({
            "ok": false, "verifier": "changed", "path": path,
            "error": format!("读不到文件：{error}"),
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn temp(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("yz-verifier-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// 内置 `sha256`：对得上给 ok，对不上给实际哈希（不是一句「失败」）。
    #[test]
    fn builtin_sha256_compares_hex() {
        let root = temp("sha256");
        std::fs::write(root.join("f.bin"), b"abc").unwrap();
        let digest = crate::sha256::hex_digest(b"abc");
        let ok = run("sha256", &root, &json!({"path": "f.bin", "expect": digest}));
        assert_eq!(ok["ok"], json!(true), "{ok}");
        let bad = run(
            "sha256",
            &root,
            &json!({"path": "f.bin", "expect": digest.to_uppercase()}),
        );
        assert_eq!(bad["ok"], json!(true), "十六进制大小写不敏感：{bad}");
        let wrong = run(
            "sha256",
            &root,
            &json!({"path": "f.bin", "expect": "deadbeef"}),
        );
        assert_eq!(wrong["ok"], json!(false), "{wrong}");
        assert_eq!(wrong["actual"], json!(digest));
        let missing = run("sha256", &root, &json!({"path": "nope.bin", "expect": "x"}));
        assert_eq!(missing["ok"], json!(false));
        assert!(missing["error"]
            .as_str()
            .unwrap_or("")
            .contains("读不到文件"));
    }

    /// 认不出的名字 → 判负 + 列出已注册的，别静默当通过。
    #[test]
    fn unknown_verifier_fails_with_the_registry_listed() {
        let root = temp("unknown");
        let evidence = run("no-such-check", &root, &json!({}));
        assert_eq!(evidence["ok"], json!(false));
        let error = evidence["error"].as_str().unwrap_or("");
        assert!(error.contains("没有名为 no-such-check 的验收器"), "{error}");
        assert!(
            error.contains("duration"),
            "要把已注册的名字列出来：{error}"
        );
    }

    /// 可注册性本身要被验证：自定义验收器能注册、能被 `check` 调到。
    ///
    /// 注意：这里不覆盖内置名字 —— 注册表是进程级全局的，测试并行跑，覆盖 `duration`
    /// 会让同时进行的用例随机失败（同一个坑在 pipeline 注册表那边踩过一次）。
    #[test]
    fn custom_verifier_is_registerable_and_runs() {
        fn exists(workspace: &Path, item: &Value) -> Value {
            let path = item.get("path").and_then(|v| v.as_str()).unwrap_or("");
            json!({"ok": workspace.join(path).exists(), "verifier": "exists", "path": path})
        }
        register_verifier("exists", exists);
        let root = temp("custom");
        std::fs::write(root.join("f.txt"), "x").unwrap();
        let ok = run("exists", &root, &json!({"path": "f.txt"}));
        assert_eq!(ok["ok"], json!(true), "{ok}");
        assert_eq!(ok["verifier"], json!("exists"));
        assert_eq!(
            run("exists", &root, &json!({"path": "nope.txt"}))["ok"],
            json!(false)
        );
        assert!(names().contains(&"exists".to_owned()));
    }

    /// `changed`：清单里记的哈希 vs 现在的哈希 —— 没改就是 false，改了一个字节才是 true。
    ///
    /// 这条验收器的用途就是防「反向测试空转」：改动步骤悄悄没生效时，它必须炸。
    #[test]
    fn changed_requires_the_bytes_to_actually_change() {
        let root = temp("changed");
        std::fs::write(root.join("a.bin"), b"AAAA").unwrap();
        let inputs = vec![crate::artifacts::DeclaredInput {
            path: "a.bin".to_owned(),
            producer: None,
        }];
        crate::artifacts::write_inputs_manifest(&root, "p", "tamper", &inputs, &[]).unwrap();
        let item = json!({
            "path": "a.bin", "manifest": "pipeline/tamper.inputs.json"
        });
        let unchanged = run("changed", &root, &item);
        assert_eq!(
            unchanged["ok"],
            json!(false),
            "一个字节都没改就说过，那是在骗自己：{unchanged}"
        );
        assert_eq!(unchanged["recorded"], unchanged["actual"]);

        std::fs::write(root.join("a.bin"), b"AAAB").unwrap();
        let changed = run("changed", &root, &item);
        assert_eq!(changed["ok"], json!(true), "{changed}");
        assert_ne!(changed["recorded"], changed["actual"]);

        // 省略 manifest：自己扫 pipeline/*.inputs.json
        let scanned = run("changed", &root, &json!({"path": "a.bin"}));
        assert_eq!(scanned["ok"], json!(true), "{scanned}");
        // 清单里根本没记过这个路径 → 判负并说清原因
        let unknown = run("changed", &root, &json!({"path": "ghost.bin"}));
        assert_eq!(unknown["ok"], json!(false));
        assert!(unknown["error"]
            .as_str()
            .unwrap_or("")
            .contains("没有 ghost.bin 的哈希记录"));
    }

    /// `kind: check` 的入口在 accept 里；这里只测「缺 check / 缺字段」这类口径。
    #[test]
    fn missing_fields_are_loud() {
        let root = temp("missing-fields");
        let no_path = run("duration", &root, &json!({"expect": 1}));
        assert_eq!(no_path["ok"], json!(false));
        assert!(no_path["error"]
            .as_str()
            .unwrap_or("")
            .contains("需要 path"));
        let no_expect = run("duration", &root, &json!({"path": "f.mp4"}));
        assert_eq!(no_expect["ok"], json!(false));
        assert!(no_expect["error"]
            .as_str()
            .unwrap_or("")
            .contains("需要 expect"));
    }
}
