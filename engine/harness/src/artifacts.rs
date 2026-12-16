//! 产物输入清单（`<workspace>/pipeline/<node>.inputs.json`）与 `kind: provenance` 验收。
//!
//! 治的是 `docs/TOOLS-MULTIAGENT.md` 自己写下的那个验收盲区：
//! **「验收看不出 out.mp4 是不是由这两段拼的」**。以前 `stitch` 通过验收只说明
//! 「有个 out.mp4 且字节数够」，上游交付的 `a.mp4` / `b.mp4` 就算被换成一个完全不同的
//! 文件，也照样通过 —— 放到真实业务里等于「上游改过的版本根本进不了成片」。
//!
//! 这里把交接事实落成可比的字节：
//!
//! * 节点跑完（合并门通过 / 确定性节点执行前 / 模型节点收工）→ 写
//!   `<workspace>/pipeline/<node>.inputs.json`，每个输入带 **相对路径 + sha256 + 字节数**，
//!   视频再带 ffprobe 时长；
//! * 下游 acceptance 用 `kind: provenance` 声明「本节点输出必须由这些上游输入拼成」，
//!   harness 拿**上游清单里的 sha256** 和**现在磁盘上的字节**比 —— 差一个字节就判负。
//!
//! 诚实的边界（文档里也写了）：这套东西证明的是「下游验的字节 == 上游清单记下的字节」，
//! 而不是「ffmpeg 真的读了那两个文件」。后者要么让命令可复现（重跑比输出哈希），
//! 要么看输出的可检属性（时长 ≈ 输入之和）。别把前者说成后者。

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::time::Instant;

use serde_json::{json, Value};

use crate::sha256;

/// 清单目录名（相对节点工作区）；与 `<node>.log` 放在一起。
pub const MANIFEST_DIR: &str = "pipeline";
/// 清单 schema 标识：下游/脚本可以据此判断格式，以后改格式要换版本号。
pub const MANIFEST_SCHEMA: &str = "yuncai.pipeline.inputs/v1";

/// 会去问 ffprobe 的扩展名。不在表里的文件不探测（免得给每个 txt 都开一次进程）。
const MEDIA_EXTS: &[&str] = &[
    "mp4", "m4v", "mov", "mkv", "webm", "avi", "flv", "ts", "mpg", "mpeg", "mp3", "wav", "m4a",
    "aac", "flac", "ogg", "opus",
];

/// 一个被声明的输入：相对工作区的路径 + 它该是谁的产物（便于报告里归因）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DeclaredInput {
    pub path: String,
    pub producer: Option<String>,
}

fn spec_node<'a>(spec: &'a Value, node_id: &str) -> Option<&'a Value> {
    spec.get("nodes")
        .and_then(|v| v.as_array())?
        .iter()
        .find(|item| item.get("id").and_then(|v| v.as_str()) == Some(node_id))
}

fn node_deps(spec: &Value, node_id: &str) -> Vec<String> {
    spec_node(spec, node_id)
        .and_then(|node| node.get("depends_on"))
        .and_then(|v| v.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str())
                .map(str::trim)
                .filter(|item| !item.is_empty())
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

fn node_is_merge_gate(spec: &Value, node_id: &str) -> bool {
    spec_node(spec, node_id)
        .map(|node| node.get("gate").and_then(|v| v.as_str()) == Some("merge"))
        .unwrap_or(false)
}

/// 规范化清单/声明里的路径：统一 `/`，去掉开头的 `./`（Windows 上手写 spec 容易混用）。
pub fn normalize(path: &str) -> String {
    let trimmed = path.trim().replace('\\', "/");
    let trimmed = trimmed.strip_prefix("./").unwrap_or(&trimmed).to_owned();
    trimmed.trim_end_matches('/').to_owned()
}

fn split_list(text: &str) -> Vec<String> {
    text.split(',')
        .map(normalize)
        .filter(|item| !item.is_empty())
        .collect()
}

/// 读一个节点上 `key`（`inputs` / `outputs`）的声明。
///
/// 两种写法都认：**JSON 数组**（spec 是 JSON，脚本生成时常用）和**逗号分隔字符串**
/// （手写 spec 时省事）；单条也按一种处理。
pub fn node_list(spec: &Value, node_id: &str, key: &str) -> Vec<String> {
    let Some(node) = spec_node(spec, node_id) else {
        return Vec::new();
    };
    match node.get(key) {
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(|item| item.as_str())
            .map(normalize)
            .filter(|item| !item.is_empty())
            .collect(),
        Some(Value::String(text)) => split_list(text),
        _ => Vec::new(),
    }
}

/// 某个相对路径是谁的产物（扫所有节点的 `outputs`）。只用于报告归因，找不到就 None。
pub fn producer_of(spec: &Value, path: &str) -> Option<String> {
    let wanted = normalize(path);
    spec.get("nodes")?.as_array()?.iter().find_map(|node| {
        let id = node.get("id").and_then(|v| v.as_str())?;
        let outputs = node_list(spec, id, "outputs");
        if outputs.iter().any(|item| item == &wanted) {
            Some(id.to_owned())
        } else {
            None
        }
    })
}

/// 解析某节点的输入清单。
///
/// 优先级：
/// 1. 节点自己声明了 `inputs` → 就用它（显式胜过推断）；
/// 2. 否则取**直接依赖**的 `outputs`；
/// 3. 依赖是**合并门**（`gate: merge`，它自己没有产物）→ 透传合并门解析出来的输入。
///
/// 这样 `clip-a/clip-b --(outputs)--> merge(gate) --> stitch` 这条链上，stitch 的输入
/// 自然就是那两个片段，不需要在 stitch 上再抄一遍路径。
pub fn resolve_inputs(spec: &Value, node_id: &str) -> Vec<DeclaredInput> {
    let mut seen: BTreeSet<String> = BTreeSet::new();
    resolve_inputs_inner(spec, node_id, &mut seen)
}

fn resolve_inputs_inner(
    spec: &Value,
    node_id: &str,
    seen: &mut BTreeSet<String>,
) -> Vec<DeclaredInput> {
    // 防环：spec 解析时已经挡过，这里再兜一层，别让一个坏 spec 把服务挂死。
    if !seen.insert(node_id.to_owned()) {
        return Vec::new();
    }
    let explicit = node_list(spec, node_id, "inputs");
    if !explicit.is_empty() {
        return explicit
            .into_iter()
            .map(|path| DeclaredInput {
                producer: producer_of(spec, &path),
                path,
            })
            .collect();
    }
    let mut out: Vec<DeclaredInput> = Vec::new();
    let mut paths: BTreeSet<String> = BTreeSet::new();
    for dep in node_deps(spec, node_id) {
        let dep_outputs = node_list(spec, &dep, "outputs");
        if !dep_outputs.is_empty() {
            for path in dep_outputs {
                if paths.insert(path.clone()) {
                    out.push(DeclaredInput {
                        path,
                        producer: Some(dep.clone()),
                    });
                }
            }
        } else if node_is_merge_gate(spec, &dep) {
            for item in resolve_inputs_inner(spec, &dep, seen) {
                if paths.insert(item.path.clone()) {
                    out.push(item);
                }
            }
        }
        // 普通节点没声明 outputs：不猜（猜出来的清单比没有清单更危险）
    }
    out
}

pub fn manifest_path(workspace: &Path, node_id: &str) -> PathBuf {
    workspace
        .join(MANIFEST_DIR)
        .join(format!("{node_id}.inputs.json"))
}

/// 写 `<workspace>/pipeline/<node>.inputs.json`，返回写下的 manifest（含 `missing`）。
///
/// `missing` 非空 = 声明了却没找到的输入。调用方必须**响亮处理**它（合并门判失败、
/// 确定性节点拒绝开跑）：清单里写着「这个输入不在」却继续通过，等于把盲区又糊回去。
pub fn write_inputs_manifest(
    workspace: &Path,
    pipeline_id: &str,
    node_id: &str,
    inputs: &[DeclaredInput],
    outputs: &[String],
) -> Result<Value, String> {
    let dir = workspace.join(MANIFEST_DIR);
    std::fs::create_dir_all(&dir).map_err(|error| format!("建 pipeline 目录失败：{error}"))?;
    let mut entries: Vec<Value> = Vec::new();
    let mut missing: Vec<String> = Vec::new();
    for input in inputs {
        let full = workspace.join(&input.path);
        let bytes = std::fs::metadata(&full).ok().map(|meta| meta.len());
        let hash = sha256::file_hex(&full).ok();
        if hash.is_none() {
            missing.push(input.path.clone());
        }
        let duration = if hash.is_some() {
            media_duration(&full)
        } else {
            None
        };
        entries.push(json!({
            "path": input.path,
            "producer": input.producer,
            "bytes": bytes,
            "sha256": hash,
            "duration": duration,
        }));
    }
    let manifest = json!({
        "schema": MANIFEST_SCHEMA,
        "pipeline": pipeline_id,
        "node": node_id,
        "writtenAt": crate::state::now_iso(),
        "workspace": workspace.display().to_string(),
        "outputs": outputs,
        "inputs": entries,
        "missing": missing,
    });
    let path = manifest_path(workspace, node_id);
    let text = serde_json::to_string_pretty(&manifest)
        .map_err(|error| format!("序列化输入清单失败：{error}"))?;
    std::fs::write(&path, text)
        .map_err(|error| format!("写输入清单失败（{}）：{error}", path.display()))?;
    Ok(manifest)
}

/// 读一份清单；不存在/不是 JSON 都返回可读的错误（验收里要能说清为什么没过）。
pub fn load_manifest(path: &Path) -> Result<Value, String> {
    let text = std::fs::read_to_string(path)
        .map_err(|error| format!("读不到清单 {}：{error}", path.display()))?;
    let value: Value = serde_json::from_str(&text)
        .map_err(|error| format!("清单 {} 不是合法 JSON：{error}", path.display()))?;
    if value.get("inputs").and_then(|v| v.as_array()).is_none() {
        return Err(format!(
            "清单 {} 没有 inputs 数组（不是本模块写的格式？）",
            path.display()
        ));
    }
    Ok(value)
}

fn extent(path: &Path) -> String {
    path.extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

pub fn is_media(path: &Path) -> bool {
    MEDIA_EXTS.contains(&extent(path).as_str())
}

/// 问 ffprobe 要时长（秒）。失败返回可读原因 —— 静默返回 0 会让「时长对不对」变成假证据。
pub fn ffprobe_duration(path: &Path) -> Result<f64, String> {
    if !path.exists() {
        return Err(format!("文件不存在：{}", path.display()));
    }
    let mut command = std::process::Command::new("ffprobe");
    command
        .arg("-v")
        .arg("error")
        .arg("-show_entries")
        .arg("format=duration")
        .arg("-of")
        .arg("csv=p=0")
        .arg(path);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let output = command
        .output()
        .map_err(|error| format!("跑不了 ffprobe（没装/不在 PATH？）：{error}"))?;
    if !output.status.success() {
        let tail = String::from_utf8_lossy(&output.stderr);
        let tail: String = tail.chars().take(300).collect();
        return Err(format!(
            "ffprobe 退出码 {:?}：{}",
            output.status.code(),
            tail.trim()
        ));
    }
    let text = String::from_utf8_lossy(&output.stdout);
    text.trim()
        .parse::<f64>()
        .map_err(|_| format!("ffprobe 没给出时长（输出 {:?}）", text.trim()))
}

/// 清单里的可选时长：只对媒体扩展名问 ffprobe，拿不到就不写（不编一个 0）。
pub fn media_duration(path: &Path) -> Option<f64> {
    if !is_media(path) {
        return None;
    }
    ffprobe_duration(path).ok()
}

fn item_list(item: &Value, key: &str) -> Vec<String> {
    match item.get(key) {
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(|value| value.as_str())
            .map(normalize)
            .filter(|value| !value.is_empty())
            .collect(),
        Some(Value::String(text)) => split_list(text),
        _ => Vec::new(),
    }
}

/// `kind: provenance` 的判定：**本节点输出必须由这些上游输入拼成**。
///
/// 参数（acceptance 条目）：
/// * `require`（必填）：输入相对路径，逗号分隔或 JSON 数组；
/// * `from`（可选）：上游清单路径（相对工作区），逗号分隔；省略则扫 `<workspace>/pipeline/*.inputs.json`；
/// * `own`（可选）：本节点自己的清单路径；给了就再核一遍「本节点记下的输入哈希 == 上游声明的哈希」。
///
/// 判负的三种情况都单独给证据：上游清单里没有这个路径 / 多份清单对同一路径记了不同的 sha256 /
/// 现在磁盘上的 sha256 与上游清单不符（**上游产物被改过一个字节就落在这一条**）。
pub fn check_provenance(item: &Value, workspace: &Path) -> Value {
    let started = Instant::now();
    let id = item.get("id").and_then(|v| v.as_str()).unwrap_or("?");
    let require = item_list(item, "require");
    let mut errors: Vec<String> = Vec::new();
    let mut entries: Vec<Value> = Vec::new();

    if require.is_empty() {
        return json!({
            "acceptance_id": id, "kind": "provenance", "ok": false,
            "error": "provenance 需要 require（本节点输出必须由这些输入拼成）",
            "by": "harness",
        });
    }

    // 1) 上游清单：显式 `from`，或扫 pipeline 目录
    let explicit = item_list(item, "from");
    let mut manifests: Vec<(String, Value)> = Vec::new();
    if !explicit.is_empty() {
        for label in &explicit {
            match load_manifest(&workspace.join(label)) {
                Ok(value) => manifests.push((label.clone(), value)),
                Err(error) => errors.push(error),
            }
        }
    } else {
        let dir = workspace.join(MANIFEST_DIR);
        let mut found: Vec<PathBuf> = std::fs::read_dir(&dir)
            .map(|entries| {
                entries
                    .flatten()
                    .map(|entry| entry.path())
                    .filter(|path| {
                        path.file_name()
                            .and_then(|name| name.to_str())
                            .map(|name| name.ends_with(".inputs.json"))
                            .unwrap_or(false)
                    })
                    .collect()
            })
            .unwrap_or_default();
        found.sort();
        for path in found {
            let label = path
                .strip_prefix(workspace)
                .unwrap_or(&path)
                .to_string_lossy()
                .replace('\\', "/");
            match load_manifest(&path) {
                Ok(value) => manifests.push((label, value)),
                Err(error) => errors.push(error),
            }
        }
        if manifests.is_empty() {
            errors.push("工作区里没有任何上游输入清单（pipeline/*.inputs.json）".to_owned());
        }
    }

    // 2) 汇总上游声明：path -> (sha256, bytes, producer, 清单名)
    let mut declared: BTreeMap<String, (String, Option<u64>, Option<String>, String)> =
        BTreeMap::new();
    for (label, manifest) in &manifests {
        let Some(items) = manifest.get("inputs").and_then(|v| v.as_array()) else {
            continue;
        };
        for entry in items {
            let path = entry
                .get("path")
                .and_then(|v| v.as_str())
                .map(normalize)
                .unwrap_or_default();
            if path.is_empty() {
                continue;
            }
            let Some(hash) = entry.get("sha256").and_then(|v| v.as_str()) else {
                // 清单里记了「这个输入当时不存在」：对下游来说就是没有交付物
                continue;
            };
            let bytes = entry.get("bytes").and_then(|v| v.as_u64());
            let producer = entry
                .get("producer")
                .and_then(|v| v.as_str())
                .map(str::to_owned);
            match declared.get(&path) {
                None => {
                    declared.insert(path, (hash.to_owned(), bytes, producer, label.clone()));
                }
                Some((known, ..)) if known == hash => {}
                Some((known, ..)) => errors.push(format!(
                    "上游清单互相矛盾：{path} 在 {label} 里是 {hash}，在别的清单里是 {known}"
                )),
            }
        }
    }

    // 3) 现在磁盘上的字节 vs 上游声明
    for path in &require {
        let Some((expected, expected_bytes, producer, label)) = declared.get(path) else {
            errors.push(format!(
                "上游清单里没有 {path}（没有任何上游节点声明产出过它）"
            ));
            entries.push(json!({
                "path": path, "match": false, "expected": Value::Null, "actual": Value::Null,
            }));
            continue;
        };
        let full = workspace.join(path);
        match sha256::file_hex(&full) {
            Err(error) => {
                errors.push(format!("{path} 现在读不到：{error}"));
                entries.push(json!({
                    "path": path, "producer": producer, "manifest": label,
                    "expected": expected, "actual": Value::Null, "match": false,
                }));
            }
            Ok(actual) => {
                let matched = &actual == expected;
                if !matched {
                    errors.push(format!(
                        "{path} 的 sha256 与上游清单不符：上游 {expected}，现在 {actual}"
                    ));
                }
                let now_bytes = std::fs::metadata(&full).ok().map(|meta| meta.len());
                entries.push(json!({
                    "path": path,
                    "producer": producer,
                    "manifest": label,
                    "expected": expected,
                    "actual": actual,
                    "bytes": now_bytes,
                    "expected_bytes": expected_bytes,
                    "duration": media_duration(&full),
                    "match": matched,
                }));
            }
        }
    }

    // 4) 可选：本节点自己的清单也要与上游一致（证明「我消费的就是我验的」）
    if let Some(own_label) = item.get("own").and_then(|v| v.as_str()) {
        let own_label = normalize(own_label);
        match load_manifest(&workspace.join(&own_label)) {
            Err(error) => errors.push(format!("本节点清单读不到：{error}")),
            Ok(manifest) => {
                for path in &require {
                    let own_hash = manifest
                        .get("inputs")
                        .and_then(|v| v.as_array())
                        .and_then(|items| {
                            items.iter().find(|entry| {
                                entry
                                    .get("path")
                                    .and_then(|v| v.as_str())
                                    .map(normalize)
                                    .as_deref()
                                    == Some(path.as_str())
                            })
                        })
                        .and_then(|entry| entry.get("sha256"))
                        .and_then(|v| v.as_str());
                    let expected = declared.get(path).map(|item| item.0.as_str());
                    match (own_hash, expected) {
                        (Some(own), Some(expected)) if own == expected => {}
                        (Some(own), Some(expected)) => errors.push(format!(
                            "本节点清单 {own_label} 记的 {path} 是 {own}，上游清单是 {expected}"
                        )),
                        (None, _) => errors.push(format!(
                            "本节点清单 {own_label} 里没有 {path}（没声明成输入？）"
                        )),
                        (_, None) => {}
                    }
                }
            }
        }
    }

    json!({
        "acceptance_id": id,
        "kind": "provenance",
        "ok": errors.is_empty(),
        "require": require,
        "manifests": manifests.iter().map(|(label, _)| label.clone()).collect::<Vec<_>>(),
        "entries": entries,
        "errors": errors,
        "seconds": (started.elapsed().as_secs_f64() * 100.0).round() / 100.0,
        "by": "harness",
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("yz-prov-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn chain_spec() -> Value {
        json!({
            "id": "p1",
            "nodes": [
                {"id": "clip-a", "role": "deterministic", "worktree": "clips",
                 "outputs": ["clips/a.bin"], "cmd": "x"},
                {"id": "clip-b", "role": "deterministic", "worktree": "clips",
                 "outputs": "clips/b.bin", "cmd": "x"},
                {"id": "merge", "kind": "gate", "gate": "merge", "depends_on": ["clip-a", "clip-b"]},
                {"id": "stitch", "role": "deterministic", "worktree": "clips", "depends_on": ["merge"], "cmd": "x"}
            ]
        })
    }

    /// 合并门透传：stitch 的直接依赖是门，但输入是门上游那两个片段。
    #[test]
    fn resolve_inputs_passes_through_merge_gate() {
        let spec = chain_spec();
        let inputs = resolve_inputs(&spec, "stitch");
        let paths: Vec<&str> = inputs.iter().map(|item| item.path.as_str()).collect();
        assert_eq!(paths, vec!["clips/a.bin", "clips/b.bin"], "{inputs:?}");
        assert_eq!(inputs[0].producer.as_deref(), Some("clip-a"));
        assert_eq!(inputs[1].producer.as_deref(), Some("clip-b"));
        // 合并门自己的输入也是这两个（它就是汇合点）
        let gate = resolve_inputs(&spec, "merge");
        assert_eq!(gate.len(), 2, "{gate:?}");
    }

    /// 显式 `inputs` 胜过推断；JSON 数组与逗号串都认；路径分隔符统一。
    #[test]
    fn explicit_inputs_win_and_both_notations_parse() {
        let mut spec = chain_spec();
        spec["nodes"][3]["inputs"] = json!(["clips\\b.bin", "./clips/a.bin"]);
        let inputs = resolve_inputs(&spec, "stitch");
        assert_eq!(
            inputs
                .iter()
                .map(|item| item.path.as_str())
                .collect::<Vec<_>>(),
            vec!["clips/b.bin", "clips/a.bin"]
        );
        assert_eq!(
            inputs[0].producer.as_deref(),
            Some("clip-b"),
            "归因仍要指回产出它的节点"
        );

        spec["nodes"][3]["inputs"] = json!("clips/a.bin");
        assert_eq!(resolve_inputs(&spec, "stitch").len(), 1);
    }

    /// 没声明 inputs/outputs 的普通节点：不猜（返回空），别凭空造清单。
    #[test]
    fn undeclared_nodes_resolve_to_nothing() {
        let spec = json!({"nodes": [
            {"id": "a", "role": "executor"},
            {"id": "b", "role": "executor", "depends_on": ["a"]}
        ]});
        assert!(resolve_inputs(&spec, "b").is_empty());
    }

    /// 清单本体：路径 / sha256 / 字节数 / missing 都要对得上。
    #[test]
    fn manifest_records_hash_bytes_and_missing() {
        let root = temp("manifest");
        std::fs::create_dir_all(root.join("clips")).unwrap();
        std::fs::write(root.join("clips/a.bin"), b"hello-a").unwrap();
        let inputs = vec![
            DeclaredInput {
                path: "clips/a.bin".to_owned(),
                producer: Some("clip-a".to_owned()),
            },
            DeclaredInput {
                path: "clips/b.bin".to_owned(),
                producer: Some("clip-b".to_owned()),
            },
        ];
        let manifest = write_inputs_manifest(&root, "p1", "merge", &inputs, &[]).unwrap();
        assert_eq!(manifest["missing"], json!(["clips/b.bin"]));
        let a = &manifest["inputs"][0];
        assert_eq!(a["path"], json!("clips/a.bin"));
        assert_eq!(a["bytes"], json!(7));
        assert_eq!(a["sha256"], json!(sha256::hex_digest(b"hello-a")));
        assert_eq!(a["duration"], Value::Null, "非媒体扩展名不问 ffprobe");
        assert_eq!(a["producer"], json!("clip-a"));
        let on_disk = load_manifest(&manifest_path(&root, "merge")).expect("清单要能读回来");
        assert_eq!(on_disk["node"], json!("merge"));
        assert_eq!(on_disk["schema"], json!(MANIFEST_SCHEMA));
    }

    /// 正向：上下游哈希一致 → 过；反向：上游产物被改一个字节 → 必须判负。
    #[test]
    fn provenance_passes_then_fails_after_one_byte_change() {
        let root = temp("provenance");
        std::fs::create_dir_all(root.join("clips")).unwrap();
        std::fs::write(root.join("clips/a.bin"), b"AAAA").unwrap();
        std::fs::write(root.join("clips/b.bin"), b"BBBB").unwrap();
        let inputs = vec![
            DeclaredInput {
                path: "clips/a.bin".to_owned(),
                producer: Some("clip-a".to_owned()),
            },
            DeclaredInput {
                path: "clips/b.bin".to_owned(),
                producer: Some("clip-b".to_owned()),
            },
        ];
        write_inputs_manifest(&root, "p1", "merge", &inputs, &[]).unwrap();
        // 下游自己的清单：先记下它消费的字节
        write_inputs_manifest(&root, "p1", "stitch", &inputs, &[]).unwrap();

        let item = json!({
            "id": "from-upstream", "kind": "provenance",
            "from": "pipeline/merge.inputs.json",
            "require": "clips/a.bin, clips/b.bin",
            "own": "pipeline/stitch.inputs.json",
        });
        let ok = check_provenance(&item, &root);
        assert_eq!(ok["ok"], json!(true), "{ok}");
        assert_eq!(ok["entries"].as_array().unwrap().len(), 2);
        assert_eq!(ok["entries"][0]["match"], json!(true));

        // 改上游产物一个字节（追加），下游验收必须炸
        let mut bytes = std::fs::read(root.join("clips/a.bin")).unwrap();
        bytes.push(b'X');
        std::fs::write(root.join("clips/a.bin"), &bytes).unwrap();
        let bad = check_provenance(&item, &root);
        assert_eq!(bad["ok"], json!(false), "上游产物被改过就必须判负：{bad}");
        let errors = bad["errors"].as_array().unwrap();
        assert!(
            errors
                .iter()
                .any(|e| e.as_str().unwrap_or("").contains("sha256 与上游清单不符")),
            "{errors:?}"
        );
        assert_eq!(bad["entries"][0]["match"], json!(false));
        assert_eq!(
            bad["entries"][1]["match"],
            json!(true),
            "没被改的那条不跟着背锅"
        );
    }

    /// 上游清单里根本没有这个路径 → 判负（不能因为「找不到就跳过」而放行）。
    #[test]
    fn provenance_fails_when_upstream_never_declared_the_path() {
        let root = temp("provenance-absent");
        std::fs::create_dir_all(root.join("clips")).unwrap();
        std::fs::write(root.join("clips/a.bin"), b"AAAA").unwrap();
        write_inputs_manifest(
            &root,
            "p1",
            "merge",
            &[DeclaredInput {
                path: "clips/a.bin".to_owned(),
                producer: None,
            }],
            &[],
        )
        .unwrap();
        let item = json!({
            "id": "p", "kind": "provenance",
            "from": "pipeline/merge.inputs.json",
            "require": "clips/a.bin,clips/ghost.mp4",
        });
        let evidence = check_provenance(&item, &root);
        assert_eq!(evidence["ok"], json!(false), "{evidence}");
        assert!(evidence["errors"]
            .as_array()
            .unwrap()
            .iter()
            .any(|error| error
                .as_str()
                .unwrap_or("")
                .contains("上游清单里没有 clips/ghost.mp4")));
    }

    /// 两段清单对同一路径记了不同哈希 → 直接矛盾，判负并说清是哪两份。
    #[test]
    fn provenance_detects_contradicting_manifests() {
        let root = temp("provenance-conflict");
        std::fs::create_dir_all(root.join("clips")).unwrap();
        std::fs::write(root.join("clips/a.bin"), b"AAAA").unwrap();
        let input = vec![DeclaredInput {
            path: "clips/a.bin".to_owned(),
            producer: Some("clip-a".to_owned()),
        }];
        write_inputs_manifest(&root, "p1", "clip-a", &input, &[]).unwrap();
        // 另一个节点对同一路径记了一个截然不同的哈希（模拟两条分支各造了一份同名产物）
        let mut second = load_manifest(&manifest_path(&root, "clip-a")).unwrap();
        second["node"] = json!("clip-b");
        second["inputs"][0]["sha256"] = json!(sha256::hex_digest(b"BBBB"));
        std::fs::write(
            manifest_path(&root, "clip-b"),
            serde_json::to_string_pretty(&second).unwrap(),
        )
        .unwrap();

        let item = json!({"id": "p", "kind": "provenance", "require": "clips/a.bin"});
        let evidence = check_provenance(&item, &root);
        assert_eq!(evidence["ok"], json!(false), "{evidence}");
        assert!(evidence["errors"]
            .as_array()
            .unwrap()
            .iter()
            .any(|error| error.as_str().unwrap_or("").contains("互相矛盾")));
    }
}
