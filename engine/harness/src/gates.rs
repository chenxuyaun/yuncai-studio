//! 上下文闸门（Python 版 D11 ③ 的移植）。
//!
//! 为什么需要：实测（C95）`turn/end {kind: error, code: CONTEXT_WINDOW_EXCEEDED}` 之后，
//! 因为验收文件碰巧存在，那一轮仍被记成 PASS。越窗口的轮**不得**报绿。
//!
//! 判定只依赖 provider 自己报的数（`usage.inputTokens + cacheReadTokens`）——本地的字符估算
//! 在 CJK 上会低 2 倍以上（C93），恰好是发现不了问题的那把尺子。

use serde_json::Value;

/// 一轮的事件投影：`(type, data)`。
pub fn project(notifications: &[Value]) -> Vec<(String, Value)> {
    notifications
        .iter()
        .map(|n| {
            let kind = crate::dsh::notification_kind(n);
            let data = crate::dsh::event_data(n);
            (kind, data)
        })
        .collect()
}

/// provider 实际收到的最大输入（input + cacheRead）。
pub fn provider_pressure(events: &[(String, Value)]) -> Option<u64> {
    let mut best: Option<u64> = None;
    for (kind, data) in events {
        if kind != "assistant/message" {
            continue;
        }
        let usage = data
            .get("message")
            .and_then(|m| m.get("usage"))
            .cloned()
            .unwrap_or(Value::Null);
        let input = usage
            .get("inputTokens")
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        let cached = usage
            .get("cacheReadTokens")
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        let total = input + cached;
        if total > 0 && best.map(|b| total > b).unwrap_or(true) {
            best = Some(total);
        }
    }
    best
}

pub fn compaction_events(events: &[(String, Value)]) -> u64 {
    events
        .iter()
        .filter(|(kind, _)| kind.starts_with("compaction/"))
        .count() as u64
}

/// 运行时自己报的窗口（`request/context` 事件），取最后一条。
pub fn declared_window(events: &[(String, Value)]) -> Option<u64> {
    events
        .iter()
        .rev()
        .find(|(kind, _)| kind == "request/context")
        .and_then(|(_, data)| data.get("contextWindow").and_then(|v| v.as_u64()))
}

#[derive(Debug, Clone, Default)]
pub struct Gates {
    pub pressure_tokens: Option<u64>,
    pub declared_window: Option<u64>,
    pub overflow: bool,
    pub turn_end_kind: Option<String>,
    pub turn_end_code: Option<String>,
    pub dead_turn: bool,
    pub compaction_events: u64,
}

pub fn read(events: &[(String, Value)]) -> Gates {
    let end = events.iter().rev().find(|(kind, _)| kind == "turn/end");
    let reason = end
        .and_then(|(_, data)| data.get("reason").cloned())
        .unwrap_or(Value::Null);
    let kind = reason
        .get("kind")
        .and_then(|v| v.as_str())
        .map(|s| s.to_owned());
    let code = reason
        .get("code")
        .or_else(|| reason.get("error"))
        .map(|v| match v {
            Value::String(s) => s.clone(),
            other => other.to_string(),
        })
        .unwrap_or_default();

    let window = declared_window(events);
    let pressure = provider_pressure(events);
    let overflow = match (window, pressure) {
        (Some(w), Some(p)) => p > w,
        _ => false,
    };
    let dead = kind.as_deref() == Some("error")
        && (code.contains("CONTEXT_WINDOW_EXCEEDED") || code.to_lowercase().contains("context"));

    Gates {
        pressure_tokens: pressure,
        declared_window: window,
        overflow,
        turn_end_kind: kind,
        turn_end_code: if code.is_empty() { None } else { Some(code) },
        dead_turn: dead,
        compaction_events: compaction_events(events),
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct GateDecision {
    pub forced: Option<String>,
    pub observation: Option<String>,
    pub reason: String,
}

/// 把读数变成决定。优先级与 Python 版一致：overflow > dead > clamped > 静默观测。
pub fn decide(gates: &Gates, threshold_tokens: Option<u64>, seconds: f64) -> GateDecision {
    let mut forced = None;
    let mut reason = String::new();
    if gates.overflow {
        forced = Some("context/overflow".to_owned());
        reason = format!(
            "provider pressure {:?} exceeds declared window {:?}",
            gates.pressure_tokens, gates.declared_window
        );
    } else if gates.dead_turn {
        forced = Some("context/dead_turn".to_owned());
        reason = format!(
            "turn ended in a context error ({})",
            gates
                .turn_end_code
                .clone()
                .unwrap_or_else(|| "unknown".to_owned())
        );
    } else if gates.turn_end_kind.as_deref() == Some("max-tokens") && seconds < 2.0 {
        forced = Some("context/clamped_turn".to_owned());
        reason = format!(
            "turn ended max-tokens after {seconds}s (< 2.0s): the completion budget was clamped"
        );
    }

    let mut observation = None;
    if forced.is_none() {
        if let (Some(pressure), Some(threshold)) = (gates.pressure_tokens, threshold_tokens) {
            if pressure > threshold && gates.compaction_events == 0 {
                observation = Some("context/silent_compaction_skip".to_owned());
                reason = format!(
                    "pressure {pressure} crossed threshold {threshold} with 0 compaction events"
                );
            }
        }
    }

    GateDecision {
        forced,
        observation,
        reason,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn ev(kind: &str, data: Value) -> (String, Value) {
        (kind.to_owned(), data)
    }

    #[test]
    fn overflow_beats_everything_and_forces_a_fail() {
        let events = vec![
            ev("request/context", json!({"contextWindow": 24000})),
            ev(
                "assistant/message",
                json!({"message": {"usage": {"inputTokens": 30000, "cacheReadTokens": 274}}}),
            ),
            ev("turn/end", json!({"reason": {"kind": "completed"}})),
        ];
        let gates = read(&events);
        assert!(gates.overflow, "pressure 30274 > window 24000");
        let d = decide(&gates, Some(800_000), 5.0);
        assert_eq!(d.forced.as_deref(), Some("context/overflow"));
        assert!(d.observation.is_none());
    }

    #[test]
    fn clamped_turn_needs_max_tokens_and_under_two_seconds() {
        let events = vec![ev("turn/end", json!({"reason": {"kind": "max-tokens"}}))];
        let gates = read(&events);
        assert_eq!(
            decide(&gates, None, 1.2).forced.as_deref(),
            Some("context/clamped_turn")
        );
        assert_eq!(decide(&gates, None, 40.0).forced, None, "慢不等于被截断");
    }

    #[test]
    fn silent_compaction_skip_is_an_observation_only() {
        let events = vec![
            ev("request/context", json!({"contextWindow": 2_000_000})),
            ev(
                "assistant/message",
                json!({"message": {"usage": {"inputTokens": 900_000}}}),
            ),
            ev("turn/end", json!({"reason": {"kind": "completed"}})),
        ];
        let gates = read(&events);
        let d = decide(&gates, Some(800_000), 40.0);
        assert_eq!(d.forced, None, "观测项不许改判定");
        assert_eq!(
            d.observation.as_deref(),
            Some("context/silent_compaction_skip")
        );
    }

    #[test]
    fn a_normal_round_stays_quiet() {
        let events = vec![
            ev("request/context", json!({"contextWindow": 24000})),
            ev(
                "assistant/message",
                json!({"message": {"usage": {"inputTokens": 1000}}}),
            ),
            ev("turn/end", json!({"reason": {"kind": "completed"}})),
        ];
        let d = decide(&read(&events), Some(800_000), 40.0);
        assert_eq!(d.forced, None);
        assert_eq!(d.observation, None);
    }
}
