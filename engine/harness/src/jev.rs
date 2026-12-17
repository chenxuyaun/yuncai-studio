//! Jev（TypeSafe AI System-One）引擎内决策层。
//!
//! 定位：**慢模型调用前的快速门 + 审计**，不是替身裁判。
//! - Jev 不生成文本、只做判断；一次请求并行问多个 question，70–500ms 级。
//! - 项目铁律：验收永远由 harness 亲自跑（`accept::run_staged`），Jev 只提供
//!   完成度信号 / 模型档建议 / 风险提示，**不擅自跳过验收、不改 verdict**。
//! - 未配置 key / 关闭 / 超时 / 429/529 重试耗尽 / 解析失败 → 一律确定性回退
//!   （`source: "fallback"`，保守：needs_full_llm=true、risk=medium、task_class=unknown），
//!   并在事件里如实写明原因，绝不冒充真实 Jev 判断，绝不阻断任务。
//! - 默认不实现 fast-path 跳过：`JEV_FAST_PATH=1` 只是被记录下来作为「加速落点」的
//!   建议开关，慢模型仍照跑。这样不破坏既有 111+ 项单测与 verdict/outcome 逻辑。
//!
//! 安全：`JEV_API_KEY` 只存在于本模块内存与 Authorization 请求头里。
//! `JevConfig` 的 `Debug` 会把 key 打码；所有写进事件/账本/日志的字符串都经过
//! [`redact`] 过滤，源码与事件 payload 里都不会出现 Bearer 凭据。

use std::collections::BTreeMap;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

// —— 默认配置（供宿主/前端接线文档引用）——
pub const DEFAULT_BASE_URL: &str = "https://api.typesafe.ai/v1/systemone";
/// 另一个可用网关：`https://jevaimodel.dev/v1/systemone`（用 `JEV_BASE_URL` 覆盖）。
pub const ALT_BASE_URL: &str = "https://jevaimodel.dev/v1/systemone";
pub const DEFAULT_MODEL: &str = "jev-latest";
pub const DEFAULT_TIMEOUT_MS: u64 = 1500;
/// 送给 Jev 的 state 文本字段上限，避免整篇 prompt 把「快」拖慢。
pub const MAX_STATE_CHARS: usize = 2000;
/// 429 / 5xx 最多重试次数（官方建议指数退避）。
pub const MAX_RETRIES: u32 = 2;
pub const RETRY_BASE_MS: u64 = 40;

// ——————————————————————————————————————————————————————————————
// 配置
// ——————————————————————————————————————————————————————————————

#[derive(Clone)]
pub struct JevConfig {
    /// 仅用于 Authorization 头；从不序列化、从不写进事件/日志。
    pub api_key: String,
    pub base_url: String,
    pub model: String,
    pub timeout_ms: u64,
    pub enabled: bool,
    /// 仅作「加速落点」建议记录，默认 false；本版不据此跳过慢模型。
    pub fast_path: bool,
}

/// 手动打码，杜绝 `#[derive(Debug)]` 把 key 带进日志。
impl std::fmt::Debug for JevConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("JevConfig")
            .field("api_key", &"<redacted>")
            .field("base_url", &self.base_url)
            .field("model", &self.model)
            .field("timeout_ms", &self.timeout_ms)
            .field("enabled", &self.enabled)
            .field("fast_path", &self.fast_path)
            .finish()
    }
}

const ENV_KEYS: [&str; 7] = [
    "JEV_API_KEY",
    "TYPESAFE_API_KEY",
    "JEV_BASE_URL",
    "JEV_MODEL",
    "JEV_ENABLED",
    "JEV_TIMEOUT_MS",
    "JEV_FAST_PATH",
];

fn env_pairs() -> BTreeMap<String, String> {
    let mut m = BTreeMap::new();
    for k in ENV_KEYS {
        if let Ok(v) = std::env::var(k) {
            m.insert(k.to_owned(), v);
        }
    }
    m
}

fn flag(v: Option<&String>, default: bool) -> bool {
    let Some(s) = v else { return default };
    match s.trim().to_ascii_lowercase().as_str() {
        "" => default,
        "0" | "false" | "off" | "no" | "disable" | "disabled" => false,
        "1" | "true" | "on" | "yes" | "enable" | "enabled" => true,
        _ => default,
    }
}

/// 纯函数：从「环境变量名→值」映射解析配置。抽出来是为了单测不碰进程级 env（避免并发串扰）。
fn config_from_pairs(p: &BTreeMap<String, String>) -> Result<JevConfig, String> {
    if !flag(p.get("JEV_ENABLED"), true) {
        return Err("JEV_ENABLED 总开关关闭".to_owned());
    }
    let api_key = p
        .get("JEV_API_KEY")
        .filter(|s| !s.trim().is_empty())
        .or_else(|| p.get("TYPESAFE_API_KEY").filter(|s| !s.trim().is_empty()))
        .ok_or_else(|| "未配置 JEV_API_KEY / TYPESAFE_API_KEY".to_owned())?
        .trim()
        .to_owned();
    let base_url = p
        .get("JEV_BASE_URL")
        .map(|s| s.trim().trim_end_matches('/').to_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_BASE_URL.to_owned());
    let model = p
        .get("JEV_MODEL")
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_MODEL.to_owned());
    let timeout_ms = p
        .get("JEV_TIMEOUT_MS")
        .and_then(|s| s.trim().parse::<u64>().ok())
        .unwrap_or(DEFAULT_TIMEOUT_MS)
        .clamp(100, 30_000);
    let fast_path = flag(p.get("JEV_FAST_PATH"), false);
    Ok(JevConfig {
        api_key,
        base_url,
        model,
        timeout_ms,
        enabled: true,
        fast_path,
    })
}

impl JevConfig {
    /// 带原因的解析：失败原因会原样写进回退决策的 `reason`（已打码）。
    pub fn resolve_with_reason() -> Result<JevConfig, String> {
        config_from_pairs(&env_pairs())
    }

    /// 宿主在启动引擎前 `std::env::set_var("JEV_API_KEY", ...)` 一次即可；
    /// `harness-rs run` 子进程默认继承父进程环境变量，本机无需改 spawn_run。
    /// 没有 key / `JEV_ENABLED=0` → `None`（表示确定性回退）。
    pub fn resolve() -> Option<JevConfig> {
        Self::resolve_with_reason().ok()
    }
}

// ——————————————————————————————————————————————————————————————
// 传输层（可注入，单测不发真实网络请求）
// ——————————————————————————————————————————————————————————————

#[derive(Debug, Clone)]
pub enum TransportError {
    /// 非 2xx：状态码 + 响应体（响应体不会被写进 reason）。
    Status(u16, String),
    /// 连接/超时。
    Transport(String),
    /// 响应体读取/请求体序列化失败。
    Body(String),
}

pub trait Transport: Send + Sync {
    fn post(
        &self,
        url: &str,
        api_key: &str,
        body: &Value,
        timeout_ms: u64,
    ) -> Result<String, TransportError>;
}

/// 生产用：ureq 2 + std，无 tokio / reqwest。
pub struct UreqTransport;

impl Transport for UreqTransport {
    fn post(
        &self,
        url: &str,
        api_key: &str,
        body: &Value,
        timeout_ms: u64,
    ) -> Result<String, TransportError> {
        let body_text =
            serde_json::to_string(body).map_err(|e| TransportError::Body(e.to_string()))?;
        let result = ureq::post(url)
            .timeout(Duration::from_millis(timeout_ms))
            .set("Authorization", &format!("Bearer {api_key}"))
            .set("Content-Type", "application/json")
            .send_string(&body_text);
        match result {
            Ok(resp) => resp
                .into_string()
                .map_err(|e| TransportError::Body(e.to_string())),
            Err(ureq::Error::Status(code, resp)) => Err(TransportError::Status(
                code,
                resp.into_string().unwrap_or_default(),
            )),
            Err(ureq::Error::Transport(err)) => Err(TransportError::Transport(err.to_string())),
        }
    }
}

fn is_retryable(code: u16) -> bool {
    // 429 限流；529 站点过载（落在 5xx 段里，顺带覆盖其它临时 5xx）。
    code == 429 || (500..=599).contains(&code)
}

fn backoff_ms(attempt: u32) -> u64 {
    let shift = attempt.saturating_sub(1).min(6);
    RETRY_BASE_MS.saturating_mul(1u64 << shift)
}

// ——————————————————————————————————————————————————————————————
// 响应解析（纯函数，单测直接喂 JSON 字符串）
// ——————————————————————————————————————————————————————————————

#[derive(Debug, Clone, PartialEq)]
pub enum JevAnswer {
    Noul {
        noul: f64,
    },
    Choice {
        choice: String,
        probabilities: Value,
        confidence: f64,
    },
    Score {
        score: f64,
        legend: Value,
        probabilities: Value,
        confidence: f64,
    },
}

fn noul_confidence(noul: f64) -> f64 {
    // noul 答案本身没有 confidence 字段；用「离 0.5 的距离」当确定性代理。
    ((noul - 0.5).abs() * 2.0).clamp(0.0, 1.0)
}

impl JevAnswer {
    fn as_choice(&self) -> Option<&str> {
        match self {
            JevAnswer::Choice { choice, .. } => Some(choice.as_str()),
            _ => None,
        }
    }
    fn as_noul(&self) -> Option<f64> {
        match self {
            JevAnswer::Noul { noul } => Some(*noul),
            _ => None,
        }
    }
    fn as_score(&self) -> Option<f64> {
        match self {
            JevAnswer::Score { score, .. } => Some(*score),
            _ => None,
        }
    }
    fn confidence(&self) -> f64 {
        match *self {
            JevAnswer::Noul { noul } => noul_confidence(noul),
            JevAnswer::Choice { confidence, .. } => confidence.clamp(0.0, 1.0),
            JevAnswer::Score { confidence, .. } => confidence.clamp(0.0, 1.0),
        }
    }
}

#[derive(Debug, Clone)]
pub struct JevResponse {
    pub model: String,
    pub answers: BTreeMap<String, JevAnswer>,
    /// 原始 answers，原样进 `JevDecision.answers` 供审计（不含 key）。
    pub raw_answers: Value,
    pub usage: Value,
    pub elapsed_ms: f64,
}

fn parse_answer(v: &Value) -> Result<JevAnswer, String> {
    let t = v
        .get("type")
        .and_then(|x| x.as_str())
        .ok_or_else(|| "missing 'type'".to_owned())?;
    let num = |k: &str| v.get(k).and_then(|x| x.as_f64()).unwrap_or(0.0);
    let obj = |k: &str| {
        v.get(k)
            .cloned()
            .filter(|x| x.is_object())
            .unwrap_or_else(|| json!({}))
    };
    match t {
        "noul" => Ok(JevAnswer::Noul { noul: num("noul") }),
        "choice" => Ok(JevAnswer::Choice {
            choice: v
                .get("choice")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_owned(),
            probabilities: obj("probabilities"),
            confidence: num("confidence"),
        }),
        "score" => Ok(JevAnswer::Score {
            score: num("score"),
            legend: obj("legend"),
            probabilities: obj("probabilities"),
            confidence: num("confidence"),
        }),
        other => Err(format!("unknown answer type '{other}'")),
    }
}

/// 解析整份 Jev 响应。坏 JSON / 缺 answers / 未知答案类型 → Err（决策层据此回退）。
pub fn parse_response(text: &str) -> Result<JevResponse, String> {
    let v: Value = serde_json::from_str(text).map_err(|e| format!("invalid Jev JSON: {e}"))?;
    let model = v
        .get("model")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .to_owned();
    let usage = v.get("usage").cloned().unwrap_or_else(|| json!({}));
    let elapsed_ms = v.get("elapsed").and_then(|x| x.as_f64()).unwrap_or(0.0);
    let raw_answers = v
        .get("answers")
        .cloned()
        .ok_or_else(|| "missing 'answers' in Jev response".to_owned())?;
    let answers_obj = raw_answers
        .as_object()
        .ok_or_else(|| "'answers' is not an object".to_owned())?;
    let mut answers = BTreeMap::new();
    for (id, av) in answers_obj {
        let a = parse_answer(av).map_err(|e| format!("answer '{id}': {e}"))?;
        answers.insert(id.clone(), a);
    }
    Ok(JevResponse {
        model,
        answers,
        raw_answers,
        usage,
        elapsed_ms,
    })
}

/// 构造请求体：`{ model, state, questions }`（state 可为 string/object/array）。
pub fn build_request_body(state: &Value, questions: &Value, model: &str) -> Value {
    json!({ "model": model, "state": state, "questions": questions })
}

// ——————————————————————————————————————————————————————————————
// 决策门
// ——————————————————————————————————————————————————————————————

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DecisionKind {
    PreRound,
    Completion,
}

/// 一次慢模型调用前的快速门：并行问 3 个 question。
fn build_pre_round_questions() -> Value {
    json!({
        "task_class": {
            "type": "choice",
            "instructions": "Classify the primary nature of this harness round; pick the single best label.",
            "criteria": {
                "trivial_generation": "short boilerplate / text / formatting only, no repo modification",
                "code_change": "editing or adding source code in a repository",
                "doc_or_data": "writing docs, data files, configs, or structured content",
                "research": "searching, reading, summarizing or analyzing information",
                "unknown": "cannot tell / mixed / does not fit the above"
            }
        },
        "needs_full_llm": {
            "type": "noul",
            "instructions": "Does THIS round genuinely require a full slow-model (LLM) call to make progress, given the goal and the previous round's report?",
            "criteria": {
                "yes": "the round needs open-ended reasoning/generation a fast decision cannot replace",
                "no": "the round could be handled by a deterministic/fast path without a slow model"
            }
        },
        "risk": {
            "type": "score",
            "instructions": "Estimate the risk of this round's changes on a 0..2 scale; used only to flag for human approval.",
            "criteria": {
                "0": "low: reversible, local, no external side effects",
                "1": "medium: normal code/doc edits within the workspace",
                "2": "high: destructive, external, credentials, or irreversible actions"
            }
        }
    })
}

/// 验收跑完后的完成度信号：单个 noul question（只记事件/账本）。
fn build_completion_questions() -> Value {
    json!({
        "completed": {
            "type": "noul",
            "instructions": "Given the task goal, the round report, and whether harness-run acceptance checks passed, is the deliverable actually complete?",
            "criteria": {
                "yes": "the goal is met and the reported work is done",
                "no": "the work is partial, off-target, or still missing acceptance"
            }
        }
    })
}

fn clip(s: &str, max: usize) -> String {
    let chars: Vec<char> = s.chars().collect();
    if chars.len() <= max {
        return s.to_owned();
    }
    let mut out: String = chars[..max].iter().collect();
    out.push('…');
    out
}

fn clip_value(v: Option<&Value>, max: usize) -> Value {
    match v {
        None | Some(Value::Null) => Value::Null,
        Some(x) => {
            let s = match x {
                Value::String(s) => s.clone(),
                _ => serde_json::to_string(x).unwrap_or_default(),
            };
            Value::String(clip(&s, max))
        }
    }
}

fn build_pre_round_state(
    task_goal: &str,
    previous_report: Option<&Value>,
    round: u32,
    acceptance_summary: &Value,
) -> Value {
    json!({
        "task_goal": clip(task_goal, MAX_STATE_CHARS),
        "previous_report": clip_value(previous_report, MAX_STATE_CHARS),
        "round": round,
        "acceptance_summary": acceptance_summary,
    })
}

fn build_completion_state(goal: &str, report: &str, evidence_ok: bool) -> Value {
    json!({
        "task_goal": clip(goal, MAX_STATE_CHARS),
        "round_report": clip(report, MAX_STATE_CHARS),
        "acceptance_ok": evidence_ok,
    })
}

/// 验收条目的紧凑摘要（有上限），供 Jev 判断 & 前端展示，不把整份任务文件塞进去。
pub fn acceptance_summary(acceptance: &[Value]) -> Value {
    let items: Vec<Value> = acceptance
        .iter()
        .take(20)
        .map(|a| {
            json!({
                "id": a.get("id").and_then(|v| v.as_str()).unwrap_or(""),
                "kind": a.get("kind").and_then(|v| v.as_str()).unwrap_or(""),
            })
        })
        .collect();
    json!({ "count": acceptance.len(), "items": items })
}

fn normalize_task_class(s: &str) -> String {
    match s.trim().to_ascii_lowercase().as_str() {
        "trivial_generation" | "code_change" | "doc_or_data" | "research" | "unknown" => {
            s.trim().to_ascii_lowercase()
        }
        _ => "unknown".to_owned(),
    }
}

fn risk_label(score: f64) -> &'static str {
    if score < 0.67 {
        "low"
    } else if score < 1.34 {
        "medium"
    } else {
        "high"
    }
}

fn aggregate_confidence(answers: &[&JevAnswer]) -> f64 {
    if answers.is_empty() {
        return 0.0;
    }
    let sum: f64 = answers.iter().map(|a| a.confidence()).sum();
    (sum / answers.len() as f64).clamp(0.0, 1.0)
}

/// 统一的决策结果。`source` 只能是 `"jev"` 或 `"fallback"`。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct JevDecision {
    pub source: String,
    /// 回退原因（jev 成功时为 "ok"）；已过打码，绝不含 key。
    pub reason: String,
    pub confidence: f64,
    /// 原始 Jev answers（fallback 为 `{}`）。
    pub answers: Value,
    /// 本地墙钟耗时（含网络+重试），毫秒。
    pub elapsed_ms: f64,
    /// 实际使用的 Jev 模型；fallback 为 "none"。
    pub model: String,
    /// 上游响应里的 elapsed（ms），透明留档。
    pub upstream_elapsed_ms: f64,
    pub usage: Value,
    // —— pre_round 语义决策 ——
    pub task_class: String,
    pub needs_full_llm: bool,
    pub risk: String,
    pub risk_score: f64,
    // —— completion 语义决策 ——
    pub completed: Option<bool>,
    pub completion_confidence: f64,
    /// 「加速」落点的**文档化建议字段**：只建议、不执行，skip_applied 恒为 false。
    pub acceleration: Value,
}

impl JevDecision {
    pub fn as_value(&self) -> Value {
        serde_json::to_value(self).unwrap_or_else(|_| json!({}))
    }
}

/// 绝不把 Bearer 凭据带进任何写盘/事件字符串。
fn redact(s: &str) -> String {
    let mut out = s.to_owned();
    if let Some(pos) = out.to_ascii_lowercase().find("bearer ") {
        let start = pos + "bearer ".len();
        let end = out[start..]
            .find(char::is_whitespace)
            .map(|i| start + i)
            .unwrap_or(out.len());
        if end > start {
            out.replace_range(start..end, "<redacted>");
        }
    }
    if out.chars().count() > 200 {
        out = out.chars().take(200).collect();
        out.push('…');
    }
    out
}

/// 确定性、保守、不冒充的回退决策。可单测：两次调用完全相等。
pub fn fallback_decision(reason: impl Into<String>) -> JevDecision {
    JevDecision {
        source: "fallback".to_owned(),
        reason: redact(&reason.into()),
        confidence: 0.0,
        answers: json!({}),
        elapsed_ms: 0.0,
        model: "none".to_owned(),
        upstream_elapsed_ms: 0.0,
        usage: json!({}),
        task_class: "unknown".to_owned(),
        needs_full_llm: true,
        risk: "medium".to_owned(),
        risk_score: 1.0,
        completed: None,
        completion_confidence: 0.0,
        acceleration: json!({
            "mode": "advisory_only",
            "skip_applied": false,
            "fast_path_enabled": false,
            "hint": "回退：保守执行，慢模型照跑，不冒充 Jev 判断",
        }),
    }
}

/// 把一份成功响应映射成决策（纯函数，单测直接喂 `parse_response` 的产物）。
fn decision_from_response(
    resp: &JevResponse,
    kind: DecisionKind,
    model: &str,
    fast_path: bool,
) -> Result<JevDecision, String> {
    let mut d = JevDecision {
        source: "jev".to_owned(),
        reason: "ok".to_owned(),
        confidence: 0.0,
        answers: resp.raw_answers.clone(),
        elapsed_ms: 0.0,
        model: model.to_owned(),
        upstream_elapsed_ms: resp.elapsed_ms,
        usage: resp.usage.clone(),
        task_class: "unknown".to_owned(),
        needs_full_llm: true,
        risk: "medium".to_owned(),
        risk_score: 1.0,
        completed: None,
        completion_confidence: 0.0,
        acceleration: json!({
            "mode": "advisory_only",
            "skip_applied": false,
            "hint": "Jev 仅做快速门/建议/审计；不跳过慢模型",
        }),
    };

    match kind {
        DecisionKind::PreRound => {
            let tc = resp
                .answers
                .get("task_class")
                .ok_or_else(|| "missing answer: task_class".to_owned())?;
            let nf = resp
                .answers
                .get("needs_full_llm")
                .ok_or_else(|| "missing answer: needs_full_llm".to_owned())?;
            let rk = resp
                .answers
                .get("risk")
                .ok_or_else(|| "missing answer: risk".to_owned())?;
            let choice = tc
                .as_choice()
                .ok_or_else(|| "task_class is not a choice answer".to_owned())?;
            let noul = nf
                .as_noul()
                .ok_or_else(|| "needs_full_llm is not a noul answer".to_owned())?;
            let score = rk
                .as_score()
                .ok_or_else(|| "risk is not a score answer".to_owned())?;

            d.task_class = normalize_task_class(choice);
            d.needs_full_llm = noul >= 0.5;
            d.risk_score = score.clamp(0.0, 2.0);
            d.risk = risk_label(d.risk_score).to_owned();
            d.confidence = aggregate_confidence(&[tc, nf, rk]);

            let tier = match d.task_class.as_str() {
                "trivial_generation" => "light",
                "doc_or_data" => "standard",
                _ => "full", // code_change / research / unknown 一律保守用满档
            };
            d.acceleration = json!({
                "mode": "advisory_only",
                "skip_applied": false,
                "fast_path_enabled": fast_path,
                "needs_full_llm": d.needs_full_llm,
                "suggested_model_tier": tier,
                "hint": format!(
                    "task_class={}；needs_full_llm={}；本版不跳过慢模型，仅提供快速门/建议/审计",
                    d.task_class, d.needs_full_llm
                ),
                "opt_in_note": "JEV_FAST_PATH=1 且 confidence>=0.9 且第 1 轮且验收本应跳过时才可考虑跳过（未实现，默认关闭）",
            });
        }
        DecisionKind::Completion => {
            let c = resp
                .answers
                .get("completed")
                .ok_or_else(|| "missing answer: completed".to_owned())?;
            let noul = c
                .as_noul()
                .ok_or_else(|| "completed is not a noul answer".to_owned())?;
            d.completed = Some(noul >= 0.5);
            d.completion_confidence = noul_confidence(noul);
            d.confidence = d.completion_confidence;
            d.acceleration = json!({
                "mode": "advisory_only",
                "skip_applied": false,
                "hint": "完成度信号仅记事件/账本；验收仍由 harness 亲自跑（项目铁律）",
            });
        }
    }
    Ok(d)
}

// ——————————————————————————————————————————————————————————————
// 客户端（带指数退避）
// ——————————————————————————————————————————————————————————————

pub struct JevClient<T: Transport = UreqTransport> {
    config: JevConfig,
    transport: T,
    /// 可注入的 sleep：单测换成 no-op，避免真等、也保持确定性。
    sleep: fn(Duration),
}

impl<T: Transport> JevClient<T> {
    pub fn new(config: JevConfig, transport: T) -> Self {
        Self {
            config,
            transport,
            sleep: std::thread::sleep as fn(Duration),
        }
    }

    pub fn with_sleeper(config: JevConfig, transport: T, sleep: fn(Duration)) -> Self {
        Self {
            config,
            transport,
            sleep,
        }
    }

    pub fn config(&self) -> &JevConfig {
        &self.config
    }

    /// 发一次 POST、按 429/5xx 指数退避（最多 MAX_RETRIES 次），解析 JSON。
    pub fn evaluate(&self, state: &Value, questions: &Value) -> Result<JevResponse, String> {
        if !self.config.enabled {
            return Err("jev disabled".to_owned());
        }
        let body = build_request_body(state, questions, &self.config.model);
        let mut attempt = 0u32;
        loop {
            match self.transport.post(
                &self.config.base_url,
                &self.config.api_key,
                &body,
                self.config.timeout_ms,
            ) {
                Ok(text) => return parse_response(&text),
                Err(TransportError::Status(code, _))
                    if is_retryable(code) && attempt < MAX_RETRIES =>
                {
                    attempt += 1;
                    let ms = backoff_ms(attempt);
                    (self.sleep)(Duration::from_millis(ms));
                }
                Err(TransportError::Status(code, _)) => return Err(format!("HTTP {code}")),
                // 不把 ureq 的原始错误文本带出去，避免任何头部信息外泄。
                Err(TransportError::Transport(_)) => {
                    return Err("transport error (timeout or connection)".to_owned())
                }
                Err(TransportError::Body(_)) => return Err("response body unreadable".to_owned()),
            }
        }
    }
}

/// 决策核心：拿不到 client / 调用失败 / 答案不可用 → 一律保守回退。
fn decide<T: Transport>(
    client: Option<&JevClient<T>>,
    state: &Value,
    questions: &Value,
    kind: DecisionKind,
) -> JevDecision {
    let fast_path = client.map(|c| c.config.fast_path).unwrap_or(false);
    match client {
        None => fallback_decision(
            "no Jev client configured (no API key / JEV_ENABLED=0); deterministic fallback, slow model still runs",
        ),
        Some(c) => match c.evaluate(state, questions) {
            Ok(resp) => match decision_from_response(&resp, kind, &c.config.model, fast_path) {
                Ok(d) => d,
                Err(e) => fallback_decision(format!("jev answers unusable: {e}")),
            },
            Err(e) => fallback_decision(format!("jev evaluation failed: {e}")),
        },
    }
}

/// 可测试接线缝：入参是「已解析的配置」，测试传 Err 即可覆盖回退而不碰真实 env/网络。
fn run_decision_with_resolved(
    state: &Value,
    questions: &Value,
    kind: DecisionKind,
    resolved: Result<JevConfig, String>,
) -> JevDecision {
    let started = Instant::now();
    let mut d = match resolved {
        Ok(cfg) => {
            let c = JevClient::new(cfg, UreqTransport);
            decide(Some(&c), state, questions, kind)
        }
        Err(reason) => fallback_decision(reason),
    };
    d.elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
    d
}

// ——————————————————————————————————————————————————————————————
// 对外语义函数（main.rs 调用）
// ——————————————————————————————————————————————————————————————

/// 每轮慢模型调用**之前**：一次请求并行问 3 个 question。
/// 只返回判断/建议；`source`/`reason` 如实标注 jev 还是回退。
pub fn pre_round_decision(
    task_goal: &str,
    previous_report: Option<&Value>,
    round: u32,
    acceptance_summary: &Value,
) -> JevDecision {
    let state = build_pre_round_state(task_goal, previous_report, round, acceptance_summary);
    let questions = build_pre_round_questions();
    run_decision_with_resolved(
        &state,
        &questions,
        DecisionKind::PreRound,
        JevConfig::resolve_with_reason(),
    )
}

/// 验收跑完**之后**：noul 判断「产出是否真的完成」。
/// 铁律：只记事件/账本，不擅自跳过验收（验收仍由 harness 亲自跑）。
pub fn completion_check(goal: &str, report: &str, evidence_ok: bool) -> JevDecision {
    let state = build_completion_state(goal, report, evidence_ok);
    let questions = build_completion_questions();
    run_decision_with_resolved(
        &state,
        &questions,
        DecisionKind::Completion,
        JevConfig::resolve_with_reason(),
    )
}

/// `jev/decision` 事件 payload。固定含 round / source / reason / decisions /
/// elapsed_ms / model，前端/CLI 据此渲染「Jev 决策 / 回退」状态灯。
pub fn decision_event_payload(phase: &str, round: u32, d: &JevDecision) -> Value {
    json!({
        "phase": phase,                 // "pre_round" | "completion"
        "round": round,
        "source": &d.source,            // "jev" | "fallback"
        "reason": &d.reason,
        "model": &d.model,
        "confidence": d.confidence,
        "decisions": {
            "task_class": &d.task_class,
            "needs_full_llm": d.needs_full_llm,
            "risk": &d.risk,
            "risk_score": d.risk_score,
            "completed": d.completed,
            "completion_confidence": d.completion_confidence,
            "acceleration": &d.acceleration,
        },
        "answers": &d.answers,
        "elapsed_ms": d.elapsed_ms,
        "upstream_elapsed_ms": d.upstream_elapsed_ms,
        "usage": &d.usage,
    })
}

/// 写进 `rounds/round_N/jev.json` 的审计内容：两阶段决策 + 扁平化的关键字段。
pub fn decision_bundle_json(pre: Option<&JevDecision>, completion: Option<&JevDecision>) -> String {
    let mut v = json!({
        "source": pre.map(|d| d.source.as_str()).unwrap_or("fallback"),
        "pre_round": pre.map(|d| d.as_value()).unwrap_or(Value::Null),
        "completion": completion.map(|d| d.as_value()).unwrap_or(Value::Null),
    });
    if let Some(d) = pre {
        v["needs_full_llm"] = json!(d.needs_full_llm);
        v["task_class"] = json!(d.task_class);
        v["risk"] = json!(d.risk);
        v["risk_score"] = json!(d.risk_score);
    }
    serde_json::to_string_pretty(&v).unwrap_or_else(|_| "{}".to_owned())
}

// ——————————————————————————————————————————————————————————————
// 单测：全部离线（纯函数 / 注入的 FakeTransport），绝不联网。
// ——————————————————————————————————————————————————————————————

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::collections::VecDeque;
    use std::sync::{Arc, Mutex};

    #[derive(Clone)]
    struct FakeTransport {
        responses: Arc<Mutex<VecDeque<Result<String, TransportError>>>>,
        calls: Arc<Mutex<Vec<(String, Value)>>>,
    }

    impl FakeTransport {
        fn new(responses: Vec<Result<String, TransportError>>) -> Self {
            Self {
                responses: Arc::new(Mutex::new(responses.into())),
                calls: Arc::new(Mutex::new(Vec::new())),
            }
        }
        fn call_count(&self) -> usize {
            self.calls.lock().unwrap().len()
        }
        fn last_body(&self) -> Value {
            self.calls
                .lock()
                .unwrap()
                .last()
                .map(|(_, b)| b.clone())
                .unwrap_or(Value::Null)
        }
    }

    impl Transport for FakeTransport {
        fn post(
            &self,
            url: &str,
            _api_key: &str,
            body: &Value,
            _timeout_ms: u64,
        ) -> Result<String, TransportError> {
            self.calls
                .lock()
                .unwrap()
                .push((url.to_owned(), body.clone()));
            self.responses
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or_else(|| Err(TransportError::Transport("no queued response".into())))
        }
    }

    fn ok(text: &str) -> Result<String, TransportError> {
        Ok(text.to_owned())
    }
    fn status(code: u16) -> Result<String, TransportError> {
        Err(TransportError::Status(code, String::new()))
    }
    fn pairs(entries: &[(&str, &str)]) -> BTreeMap<String, String> {
        entries
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }
    fn cfg() -> JevConfig {
        config_from_pairs(&pairs(&[("JEV_API_KEY", "k")])).unwrap()
    }
    fn no_sleep(_: Duration) {}

    // 1) 解析三种答案 + usage / elapsed / model
    #[test]
    fn parses_three_answer_types() {
        let text = r#"{
            "model": "jev-latest",
            "answers": {
                "task_class": {"type":"choice","choice":"code_change","probabilities":{"code_change":0.8},"confidence":0.81},
                "needs_full_llm": {"type":"noul","noul":0.95},
                "risk": {"type":"score","score":1.05,"legend":{"1":"medium"},"probabilities":{},"confidence":0.92}
            },
            "usage": {"input_tokens": 12, "output_tokens": 0},
            "elapsed": 73
        }"#;
        let r = parse_response(text).expect("valid Jev response");
        assert_eq!(r.model, "jev-latest");
        assert_eq!(r.elapsed_ms, 73.0);
        assert_eq!(r.usage["input_tokens"], 12);
        assert_eq!(r.answers.len(), 3);
        assert_eq!(r.answers["task_class"].as_choice(), Some("code_change"));
        assert!((r.answers["needs_full_llm"].as_noul().unwrap() - 0.95).abs() < 1e-9);
        assert!((r.answers["risk"].as_score().unwrap() - 1.05).abs() < 1e-9);
        assert_eq!(r.raw_answers["risk"]["type"], "score");
    }

    // 2) 坏 JSON / 未知类型 / 缺 answers → 解析失败（决策层据此回退）
    #[test]
    fn parse_response_rejects_bad_inputs() {
        assert!(parse_response("not json").is_err());
        assert!(parse_response(r#"{"answers":{"x":{"type":"mystery"}}}"#).is_err());
        assert!(
            parse_response(r#"{"model":"m"}"#).is_err(),
            "缺 answers 视为解析失败"
        );
        assert!(
            parse_response(r#"{"answers":[]}"#).is_err(),
            "answers 必须是对象"
        );
        assert!(
            parse_response(r#"{"answers":{}}"#).is_ok(),
            "空 answers 合法，映射时再回退"
        );
    }

    // 3) 请求体形状：{model, state, questions} + 三个 question 的 type/instructions/criteria
    #[test]
    fn request_body_shape() {
        let state = json!({"task_goal": "do x", "round": 1});
        let q = build_pre_round_questions();
        let body = build_request_body(&state, &q, "jev-latest");
        assert_eq!(body["model"], "jev-latest");
        assert_eq!(body["state"], state);
        assert_eq!(body["questions"]["task_class"]["type"], "choice");
        assert_eq!(body["questions"]["needs_full_llm"]["type"], "noul");
        assert_eq!(body["questions"]["risk"]["type"], "score");
        for id in ["task_class", "needs_full_llm", "risk"] {
            assert!(
                body["questions"][id]["instructions"].is_string(),
                "{id} instructions"
            );
            assert!(
                body["questions"][id].get("criteria").is_some(),
                "{id} criteria"
            );
        }
        assert_eq!(build_completion_questions()["completed"]["type"], "noul");
    }

    // 4) 配置矩阵：无 key / 主副 key / 覆盖项 / 超时钳制 / fast-path 默认关
    #[test]
    fn config_resolution_matrix() {
        assert!(config_from_pairs(&pairs(&[])).is_err(), "无 key 必须回退");
        let c = config_from_pairs(&pairs(&[("JEV_API_KEY", "k1")])).unwrap();
        assert_eq!(c.api_key, "k1");
        assert_eq!(c.base_url, DEFAULT_BASE_URL);
        assert_eq!(c.model, DEFAULT_MODEL);
        assert_eq!(c.timeout_ms, 1500);
        assert!(c.enabled);
        assert!(!c.fast_path, "fast-path 默认关闭");

        let c2 = config_from_pairs(&pairs(&[
            ("TYPESAFE_API_KEY", "k2"),
            ("JEV_BASE_URL", ALT_BASE_URL),
            ("JEV_MODEL", "jev-x"),
            ("JEV_TIMEOUT_MS", "800"),
            ("JEV_FAST_PATH", "1"),
        ]))
        .unwrap();
        assert_eq!(c2.api_key, "k2", "主 key 缺失时读副 key");
        assert_eq!(c2.base_url, ALT_BASE_URL);
        assert_eq!(c2.model, "jev-x");
        assert_eq!(c2.timeout_ms, 800);
        assert!(c2.fast_path);

        let c3 = config_from_pairs(&pairs(&[
            ("JEV_API_KEY", "k"),
            ("JEV_TIMEOUT_MS", "999999"),
        ]))
        .unwrap();
        assert_eq!(c3.timeout_ms, 30_000, "超时上限钳制");
    }

    // 5) 总开关 JEV_ENABLED
    #[test]
    fn enabled_master_switch() {
        assert!(config_from_pairs(&pairs(&[("JEV_API_KEY", "k"), ("JEV_ENABLED", "0")])).is_err());
        assert!(
            config_from_pairs(&pairs(&[("JEV_API_KEY", "k"), ("JEV_ENABLED", "false")])).is_err()
        );
        assert!(config_from_pairs(&pairs(&[("JEV_API_KEY", "k"), ("JEV_ENABLED", "1")])).is_ok());
    }

    // 6) 禁用 / 无 key 时绝不发请求（FakeTransport 记录为 0 次）
    #[test]
    fn disabled_or_keyless_makes_no_request() {
        let mut c = cfg();
        c.enabled = false;
        let t = FakeTransport::new(vec![]);
        let client = JevClient::new(c, t.clone());
        assert!(client.evaluate(&json!({}), &json!({})).is_err());
        assert_eq!(t.call_count(), 0, "禁用时一次请求都不发");

        let a = decide(
            None::<&JevClient<FakeTransport>>,
            &json!({}),
            &json!({}),
            DecisionKind::PreRound,
        );
        let b = decide(
            None::<&JevClient<FakeTransport>>,
            &json!({}),
            &json!({}),
            DecisionKind::PreRound,
        );
        assert_eq!(a, b, "回退必须确定性");
        assert_eq!(a.source, "fallback");
        assert!(!a.reason.is_empty());
        assert!(a.needs_full_llm, "保守：仍跑慢模型");
        assert_eq!(a.risk, "medium");
        assert_eq!(a.risk_score, 1.0);
        assert_eq!(a.task_class, "unknown");
        assert_eq!(a.confidence, 0.0);
        assert_eq!(a.completed, None);
        assert_eq!(a.model, "none");
    }

    // 7) 401 / 422 / 400 不重试，直接失败 → 回退
    #[test]
    fn http_401_422_400_are_not_retried() {
        for code in [401u16, 422, 400] {
            let t = FakeTransport::new(vec![status(code)]);
            let client = JevClient::with_sleeper(cfg(), t.clone(), no_sleep);
            assert!(
                client.evaluate(&json!({}), &json!({})).is_err(),
                "HTTP {code}"
            );
            assert_eq!(t.call_count(), 1, "HTTP {code} 不重试");
        }
    }

    // 8) 429 指数退避后成功
    #[test]
    fn http_429_retries_then_succeeds() {
        let ok_text = r#"{"model":"jev-latest","answers":{},"usage":{},"elapsed":5}"#;
        let t = FakeTransport::new(vec![status(429), ok(ok_text)]);
        let client = JevClient::with_sleeper(cfg(), t.clone(), no_sleep);
        assert!(client.evaluate(&json!({}), &json!({})).is_ok());
        assert_eq!(t.call_count(), 2);
        // 请求体形状在客户端层也成立
        assert_eq!(t.last_body()["model"], "jev-latest");
    }

    // 9) 529 重试耗尽 → 失败 → 回退
    #[test]
    fn http_529_exhausts_retries() {
        let t = FakeTransport::new(vec![status(529), status(529), status(529)]);
        let client = JevClient::with_sleeper(cfg(), t.clone(), no_sleep);
        assert!(client.evaluate(&json!({}), &json!({})).is_err());
        assert_eq!(t.call_count(), 3, "最多 2 次重试 → 共 3 次请求");
    }

    // 10) 超时 / 连接错误 → 保守回退，reason 说明原因
    #[test]
    fn timeout_falls_back() {
        let t = FakeTransport::new(vec![Err(TransportError::Transport("timed out".into()))]);
        let client = JevClient::new(cfg(), t.clone());
        let d = decide(
            Some(&client),
            &json!({}),
            &json!({}),
            DecisionKind::PreRound,
        );
        assert_eq!(d.source, "fallback");
        assert!(d.reason.contains("transport"), "reason: {}", d.reason);
        assert!(d.needs_full_llm);
        assert_eq!(t.call_count(), 1);
    }

    // 11) pre_round 决策映射（含未知 choice 兜底、模型档建议）
    #[test]
    fn pre_round_decision_mapping() {
        let text = r#"{"model":"jev-latest","answers":{
            "task_class":{"type":"choice","choice":"code_change","probabilities":{},"confidence":0.9},
            "needs_full_llm":{"type":"noul","noul":0.8},
            "risk":{"type":"score","score":1.6,"legend":{},"probabilities":{},"confidence":0.85}
        },"usage":{"input_tokens":10},"elapsed":42}"#;
        let resp = parse_response(text).unwrap();
        let d = decision_from_response(&resp, DecisionKind::PreRound, "jev-latest", false).unwrap();
        assert_eq!(d.source, "jev");
        assert_eq!(d.task_class, "code_change");
        assert!(d.needs_full_llm);
        assert_eq!(d.risk, "high");
        assert!((d.risk_score - 1.6).abs() < 1e-9);
        assert!(d.confidence > 0.0);
        assert_eq!(d.completed, None);
        assert_eq!(d.acceleration["skip_applied"], false, "绝不擅自跳过");
        assert_eq!(d.acceleration["fast_path_enabled"], false);
        assert_eq!(d.acceleration["suggested_model_tier"], "full");

        let bad = r#"{"model":"m","answers":{
            "task_class":{"type":"choice","choice":"gibberish","probabilities":{},"confidence":0.4},
            "needs_full_llm":{"type":"noul","noul":0.2},
            "risk":{"type":"score","score":0.1,"legend":{},"probabilities":{},"confidence":0.4}
        },"usage":{},"elapsed":1}"#;
        let r2 = parse_response(bad).unwrap();
        let d2 = decision_from_response(&r2, DecisionKind::PreRound, "m", true).unwrap();
        assert_eq!(d2.task_class, "unknown", "未知 choice 兜底为 unknown");
        assert!(!d2.needs_full_llm);
        assert_eq!(d2.risk, "low");
        assert_eq!(d2.acceleration["fast_path_enabled"], true);
    }

    // 12) 答案不可用（缺 id / 类型错）→ 回退而非伪造 jev 判断
    #[test]
    fn unusable_answers_fall_back() {
        let resp = parse_response(r#"{"model":"m","answers":{},"usage":{},"elapsed":1}"#).unwrap();
        assert!(decision_from_response(&resp, DecisionKind::PreRound, "m", false).is_err());
        let t = FakeTransport::new(vec![ok(
            r#"{"model":"m","answers":{},"usage":{},"elapsed":1}"#,
        )]);
        let client = JevClient::new(cfg(), t);
        let d = decide(
            Some(&client),
            &json!({}),
            &json!({}),
            DecisionKind::PreRound,
        );
        assert_eq!(d.source, "fallback");
        assert!(d.reason.contains("unusable"), "reason: {}", d.reason);
    }

    // 13) completion 映射：noul → completed，其余维度保持保守默认
    #[test]
    fn completion_decision_mapping() {
        let yes = parse_response(
            r#"{"model":"m","answers":{"completed":{"type":"noul","noul":0.9}},"usage":{},"elapsed":3}"#,
        )
        .unwrap();
        let d = decision_from_response(&yes, DecisionKind::Completion, "m", false).unwrap();
        assert_eq!(d.source, "jev");
        assert_eq!(d.completed, Some(true));
        assert!(d.completion_confidence > 0.0);
        assert!(d.needs_full_llm, "其余维度保守默认");
        assert_eq!(d.acceleration["skip_applied"], false);

        let no = parse_response(
            r#"{"model":"m","answers":{"completed":{"type":"noul","noul":0.2}},"usage":{},"elapsed":3}"#,
        )
        .unwrap();
        let d2 = decision_from_response(&no, DecisionKind::Completion, "m", false).unwrap();
        assert_eq!(d2.completed, Some(false));
    }

    // 14) 事件 payload 形状 + 绝不含 key
    #[test]
    fn event_payload_shape_and_no_secret() {
        let d = fallback_decision("未配置 JEV_API_KEY");
        let p = decision_event_payload("pre_round", 3, &d);
        assert_eq!(p["phase"], "pre_round");
        assert_eq!(p["round"], 3);
        assert_eq!(p["source"], "fallback");
        assert!(!p["reason"].as_str().unwrap().is_empty());
        assert!(p["decisions"].is_object());
        assert_eq!(p["decisions"]["needs_full_llm"], true);
        assert!(p.get("elapsed_ms").is_some());
        assert_eq!(p["model"], "none");
        let s = serde_json::to_string(&p).unwrap();
        assert!(!s.contains("Bearer"), "事件 payload 不得含 Bearer 凭据");
        assert!(!s.to_ascii_lowercase().contains("authorization"));
    }

    // 15) 回退原因里的 Bearer 凭据被打码
    #[test]
    fn fallback_reason_redacts_bearer() {
        let d = fallback_decision("upstream echoed Authorization: Bearer SECRET_KEY_123 done");
        assert!(!d.reason.contains("SECRET_KEY_123"));
        assert!(d.reason.contains("<redacted>"));
    }

    // 16) 验收摘要有上限
    #[test]
    fn acceptance_summary_is_bounded() {
        let a: Vec<Value> = (0..50)
            .map(|i| json!({"id": format!("a{i}"), "kind": "artifact"}))
            .collect();
        let s = acceptance_summary(&a);
        assert_eq!(s["count"], 50);
        assert_eq!(s["items"].as_array().unwrap().len(), 20);
    }

    // 17) 退避指数增长 + 重试码判定
    #[test]
    fn backoff_is_exponential() {
        assert_eq!(backoff_ms(1), RETRY_BASE_MS);
        assert_eq!(backoff_ms(2), RETRY_BASE_MS * 2);
        assert_eq!(backoff_ms(3), RETRY_BASE_MS * 4);
        assert!(is_retryable(429));
        assert!(is_retryable(529));
        assert!(!is_retryable(401));
        assert!(!is_retryable(422));
    }

    // 18) 接线缝：配置解析失败 → 回退，且不触发任何网络/环境依赖
    #[test]
    fn resolved_fallback_is_conservative() {
        let d = run_decision_with_resolved(
            &json!({}),
            &json!({}),
            DecisionKind::PreRound,
            Err("no key in this test".to_owned()),
        );
        assert_eq!(d.source, "fallback");
        assert!(d.reason.contains("no key"));
        assert!(d.needs_full_llm);
        assert_eq!(d.risk, "medium");
        assert_eq!(d.task_class, "unknown");
    }

    // 19) 审计文件包含扁平化的 needs_full_llm / task_class / risk
    #[test]
    fn decision_bundle_has_flat_audit_fields() {
        let d = fallback_decision("test");
        let text = decision_bundle_json(Some(&d), None);
        let v: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(v["needs_full_llm"], true);
        assert_eq!(v["task_class"], "unknown");
        assert_eq!(v["risk"], "medium");
        assert!(v["pre_round"].is_object());
        assert!(v["completion"].is_null());
    }
}
