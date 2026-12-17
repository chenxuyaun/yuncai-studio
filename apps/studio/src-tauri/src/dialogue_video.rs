//! 对话内图生视频、状态跨重启恢复、取消口径与续改（Chat-First Batch 2）：
//! - 复用 `muse_video.rs` 提交/轮询/流式落盘下载，不平行造视频后端；
//! - 复用 `dialogue_media.rs` 的会话目标解析、会话隔离与付费路径写前幂等账本；
//! - 独立持久化 `saios/dialogue-video-jobs.json` 保存 local_job_id、upstream_job_id、源图引用、冻结参数与所属会话/消息，
//!   切会话、刷新或进程重启后继续轮询同一上游任务，成片只回填原会话；
//! - 参数按真实能力校验（超长秒数/不支持比例先给可选值确认；无配置给简短设置入口；受控监督模式走 `agent_os_gate`）；
//! - 区分取消状态（已请求取消 / 服务不支持取消 / 已取消）与下载失败（支持断点重下载不重新下单）；
//! - 续改支持对已有视频说「镜头再慢一点」，在 i2v 通道下明确基于原图+新指令重做一版，原视频完好保留。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::AppState;
use crate::dialogue_media::{
    IdempotencyClaim, TargetLookup, claim_media_idempotency, collect_thread_candidates,
    finish_media_idempotency_failed, finish_media_idempotency_submitted, format_media_label,
    looks_like_pure_question_or_discussion, looks_like_video_domain, new_msg_id, next_batch_no,
    now_secs, parse_ordinal_reference, parse_requested_ratio, resolve_image_target_in_thread,
    validate_attached_images_for_thread, wait_for_inflight_idempotency,
};
use crate::muse_video::{self, MusePollOutcome, MuseVideoCancelOutcome, MuseVideoConfig};
use crate::saios_store::{
    DialogueEditTarget, DialogueMediaItem, DialogueMessage, DialogueThread, update_dialogue_store,
};
use crate::scnet_video::{self, ScnetCancelOutcome, ScnetPollOutcome};

const PROTOCOL_MUSE: &str = "muse";
const PROTOCOL_VOLCENGINE_SEEDANCE: &str = yz_story_video::providers::PROTOCOL_VOLCENGINE_SEEDANCE;
const PROTOCOL_SILICONFLOW_WAN: &str = yz_story_video::providers::PROTOCOL_SILICONFLOW_WAN;
const PROTOCOL_SCNET_WAN22: &str = "scnet_wan22";
const PROTOCOL_SCNET_COSMOS3: &str = "scnet_cosmos3";
const PROTOCOL_SCNET_SVD: &str = "scnet_svd";
const DEFAULT_SCNET_NEGATIVE_PROMPT: &str =
    "whole-image zoom, camera shake, blur, text distortion, flicker, static freeze frame";

fn default_protocol() -> String {
    PROTOCOL_MUSE.to_owned()
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DialogueVideoJobRecord {
    pub local_job_id: String,
    pub upstream_job_id: String,
    pub thread_id: String,
    pub message_id: String,
    pub media_id: String,
    pub source_image_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_message_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_media_id: Option<String>,
    pub prompt: String,
    pub duration_secs: u32,
    pub ratio: String,
    pub landscape: bool,
    pub provider_label: String,
    /// 持久绑定的原视频服务 ID（如模型中心 provider.id / "env:muse" / "bridge:scnet"）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider_id: Option<String>,
    /// 持久绑定的上游协议（"muse" | "scnet_wan22" | "scnet_cosmos3" | "scnet_svd"）
    #[serde(default = "default_protocol")]
    pub protocol: String,
    /// 提交时锁定的模型 ID（如 "muse-video" / "wan2.2-ti2v-5b" / "cosmos3-nano" / "svd-xt"）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// 提交时的上游基址快照（用于防误查被改址或切换后的其它服务）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider_base_url: Option<String>,
    /// "i2v" | "i2v_redo"
    pub generation_mode: String,
    /// "pending" | "running" | "done" | "failed" | "cancelled" | "download_failed" | "reconcile_pending"
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub progress: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cancel_state: Option<String>,
    #[serde(default)]
    pub initiated_target_revision: u64,
    #[serde(default)]
    pub batch_no: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub idempotency_key: Option<String>,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct DialogueVideoLedger {
    jobs: Vec<DialogueVideoJobRecord>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatVideoSubmitArgs {
    pub thread_id: String,
    pub content: String,
    #[serde(default)]
    pub attached_images: Vec<String>,
    #[serde(default)]
    pub attached_label: Option<String>,
    #[serde(default)]
    pub attached_message_id: Option<String>,
    #[serde(default)]
    pub attached_media_id: Option<String>,
    /// 用户点击「按 5 秒 / 按 10 秒确认生成」时传入明确覆盖值
    #[serde(default)]
    pub duration_secs: Option<u32>,
    #[serde(default)]
    pub ratio: Option<String>,
    /// 可选显式视频引擎："auto" | "muse" | "scnet_wan22" | "scnet_cosmos3" | "scnet_svd"
    #[serde(default)]
    pub video_engine: Option<String>,
    #[serde(default)]
    pub idempotency_key: Option<String>,
    #[serde(default)]
    pub force_video: bool,
}

#[derive(Debug, Clone)]
enum ResolvedVideoBackend {
    Muse(MuseVideoConfig),
    VolcengineSeedance {
        provider_id: String,
        label: String,
        base_url: String,
        model: String,
        key: String,
    },
    SiliconFlowWan {
        provider_id: String,
        label: String,
        base_url: String,
        model: String,
        key: String,
    },
    Scnet {
        protocol: String,
        provider_id: String,
        label: String,
        model: String,
        bridge: yz_kernel::BridgeConfig,
    },
}

impl ResolvedVideoBackend {
    fn label(&self) -> &str {
        match self {
            Self::Muse(cfg) => &cfg.label,
            Self::VolcengineSeedance { label, .. }
            | Self::SiliconFlowWan { label, .. }
            | Self::Scnet { label, .. } => label,
        }
    }

    fn protocol(&self) -> &str {
        match self {
            Self::Muse(_) => PROTOCOL_MUSE,
            Self::VolcengineSeedance { .. } => PROTOCOL_VOLCENGINE_SEEDANCE,
            Self::SiliconFlowWan { .. } => PROTOCOL_SILICONFLOW_WAN,
            Self::Scnet { protocol, .. } => protocol,
        }
    }

    fn provider_id(&self) -> Option<String> {
        match self {
            Self::Muse(cfg) => cfg.provider_id.clone(),
            Self::VolcengineSeedance { provider_id, .. }
            | Self::SiliconFlowWan { provider_id, .. }
            | Self::Scnet { provider_id, .. } => Some(provider_id.clone()),
        }
    }

    fn model(&self) -> Option<String> {
        match self {
            Self::Muse(cfg) => {
                let m = cfg.model.trim();
                if m.is_empty() {
                    None
                } else {
                    Some(m.to_owned())
                }
            }
            Self::VolcengineSeedance { model, .. }
            | Self::SiliconFlowWan { model, .. }
            | Self::Scnet { model, .. } => Some(model.clone()),
        }
    }

    fn base_url(&self) -> String {
        match self {
            Self::Muse(cfg) => cfg.base_url.clone(),
            Self::VolcengineSeedance { base_url, .. } | Self::SiliconFlowWan { base_url, .. } => {
                base_url.clone()
            }
            Self::Scnet { bridge, .. } => bridge.url.clone(),
        }
    }

    fn is_scnet(&self) -> bool {
        matches!(self, Self::Scnet { .. })
    }
}

fn resolve_seedance_backend(root: &Path) -> Option<ResolvedVideoBackend> {
    let rec = crate::models::provider_by_host_with_key(
        root,
        "volces.com",
        yz_story_video::providers::DEFAULT_VOLCENGINE_SEEDANCE_MODEL,
    )?;
    Some(ResolvedVideoBackend::VolcengineSeedance {
        provider_id: rec.id,
        label: if rec.label.contains("Seedance") {
            rec.label
        } else {
            format!("{} · Seedance", rec.label)
        },
        base_url: rec.base_url,
        model: rec.model,
        key: rec.key,
    })
}

fn resolve_siliconflow_wan_backend(root: &Path) -> Option<ResolvedVideoBackend> {
    let rec = crate::models::provider_by_host_with_key(
        root,
        "siliconflow",
        yz_story_video::providers::DEFAULT_SILICONFLOW_WAN_I2V_MODEL,
    )?;
    Some(ResolvedVideoBackend::SiliconFlowWan {
        provider_id: rec.id,
        label: if rec.label.contains("Wan2.2") {
            rec.label
        } else {
            format!("{} · Wan2.2-14B", rec.label)
        },
        base_url: rec.base_url,
        model: rec.model,
        key: rec.key,
    })
}

fn infer_commercial_video_protocol_from_text(raw: &str) -> Option<&'static str> {
    let lower = raw.to_ascii_lowercase();
    if lower.contains("seedance") || lower.contains("即梦") || lower.contains("火山视频") {
        return Some(PROTOCOL_VOLCENGINE_SEEDANCE);
    }
    if lower.contains("siliconflow") || lower.contains("硅基流动") || lower.contains("wan2.2-i2v")
    {
        return Some(PROTOCOL_SILICONFLOW_WAN);
    }
    None
}

fn infer_scnet_protocol_from_text_or_model(raw: &str) -> Option<&'static str> {
    let lower = raw.to_ascii_lowercase();
    if lower.contains("cosmos3") || lower.contains("cosmos-3") || lower.contains("cosmos 3") {
        return Some(PROTOCOL_SCNET_COSMOS3);
    }
    if lower.contains("wan2.2")
        || lower.contains("wan22")
        || lower.contains("wan 2.2")
        || lower.contains("ti2v")
        || lower.contains("万相")
    {
        return Some(PROTOCOL_SCNET_WAN22);
    }
    if lower.contains("svd-xt") || lower.contains("svd_xt") || lower.contains("svd 快速") {
        return Some(PROTOCOL_SCNET_SVD);
    }
    None
}

fn scnet_display_meta(protocol: &str) -> (&'static str, &'static str) {
    match protocol {
        PROTOCOL_SCNET_COSMOS3 => ("SCNet Cosmos3 试验", "cosmos3-nano"),
        PROTOCOL_SCNET_SVD => ("SCNet SVD-XT 快速预览", "svd-xt"),
        _ => ("SCNet Wan2.2 TI2V-5B", "wan2.2-ti2v-5b"),
    }
}

fn resolve_scnet_backend(
    protocol: &str,
    custom_label: Option<&str>,
    custom_model: Option<&str>,
) -> Option<ResolvedVideoBackend> {
    let bridge = yz_kernel::resolve_bridge_config();
    if bridge.url.trim().is_empty() || bridge.token.trim().is_empty() {
        return None;
    }
    let (default_label, default_model) = scnet_display_meta(protocol);
    Some(ResolvedVideoBackend::Scnet {
        protocol: protocol.to_owned(),
        provider_id: format!("bridge:{protocol}"),
        label: custom_label
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(default_label)
            .to_owned(),
        model: custom_model
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(default_model)
            .to_owned(),
        bridge,
    })
}

/// 根据显式引擎、自然语言意图与模型中心配置解析本次提交目标后端。
fn resolve_submit_backend(
    root: &Path,
    prompt_text: &str,
    explicit_engine: Option<&str>,
) -> Result<ResolvedVideoBackend, String> {
    let explicit = explicit_engine
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "auto");

    if let Some(eng) = explicit {
        return match eng {
            PROTOCOL_VOLCENGINE_SEEDANCE | "seedance" => resolve_seedance_backend(root)
                .ok_or_else(|| "已指定火山方舟 Seedance，但尚未配置火山方舟密钥（请在系统设置 → 模型中心配置 volces.com 服务）。".to_owned()),
            PROTOCOL_SILICONFLOW_WAN | "siliconflow" => resolve_siliconflow_wan_backend(root)
                .ok_or_else(|| "已指定硅基流动 Wan2.2-14B，但尚未配置硅基流动密钥（请在系统设置 → 模型中心配置 siliconflow.cn 服务）。".to_owned()),
            PROTOCOL_SCNET_WAN22 | "wan22" => resolve_scnet_backend(PROTOCOL_SCNET_WAN22, None, None)
                .ok_or_else(|| "已指定 SCNet Wan2.2，但尚未配置 SCNet 媒体桥地址与令牌（请在系统设置 → 媒体桥中填写）。".to_owned()),
            PROTOCOL_SCNET_COSMOS3 | "cosmos3" => resolve_scnet_backend(PROTOCOL_SCNET_COSMOS3, None, None)
                .ok_or_else(|| "已指定 SCNet Cosmos3 试验路线，但尚未配置 SCNet 媒体桥地址与令牌。".to_owned()),
            PROTOCOL_SCNET_SVD | "svd" => resolve_scnet_backend(PROTOCOL_SCNET_SVD, None, None)
                .ok_or_else(|| "已指定 SCNet SVD-XT 快速预览，但尚未配置 SCNet 媒体桥地址与令牌。".to_owned()),
            PROTOCOL_MUSE => crate::resolve_muse_video_config(root)
                .map(ResolvedVideoBackend::Muse)
                .ok_or_else(|| "还没有配置 Muse / OpenAI 兼容视频服务，请先在系统设置 → 模型中心添加。".to_owned()),
            other => Err(format!("不支持的视频引擎标识：{other}")),
        };
    }

    // 自然语言明确要求火山方舟 Seedance 或硅基流动 Wan2.2-14B
    if let Some(commercial_proto) = infer_commercial_video_protocol_from_text(prompt_text) {
        return match commercial_proto {
            PROTOCOL_VOLCENGINE_SEEDANCE => resolve_seedance_backend(root)
                .ok_or_else(|| "你指定了火山方舟 Seedance，但尚未配置火山方舟密钥（请在系统设置 → 模型中心添加）。".to_owned()),
            _ => resolve_siliconflow_wan_backend(root)
                .ok_or_else(|| "你指定了硅基流动 Wan2.2-14B，但尚未配置硅基流动密钥（请在系统设置 → 模型中心添加）。".to_owned()),
        };
    }

    // 自然语言明确要求 Wan2.2 / Cosmos3 / SVD-XT
    if let Some(proto) = infer_scnet_protocol_from_text_or_model(prompt_text) {
        return resolve_scnet_backend(proto, None, None).ok_or_else(|| {
            format!(
                "你指定了 {}，但本机尚未配置 SCNet 媒体桥地址与令牌（请在系统设置 → 媒体桥填写后再试）。",
                scnet_display_meta(proto).0
            )
        });
    }

    // 检查模型中心当前选中的视频服务（自动按 base_url / model 路由到 Seedance / 硅基流动 / SCNet / Muse）
    if let Some(muse_cfg) = crate::resolve_muse_video_config(root) {
        if let Some(commercial_proto) =
            yz_story_video::providers::detect_video_protocol(&muse_cfg.base_url, &muse_cfg.model)
        {
            let pid = muse_cfg
                .provider_id
                .clone()
                .unwrap_or_else(|| commercial_proto.to_owned());
            return match commercial_proto {
                PROTOCOL_VOLCENGINE_SEEDANCE => Ok(ResolvedVideoBackend::VolcengineSeedance {
                    provider_id: pid,
                    label: muse_cfg.label,
                    base_url: muse_cfg.base_url,
                    model: if muse_cfg.model.trim().is_empty() {
                        yz_story_video::providers::DEFAULT_VOLCENGINE_SEEDANCE_MODEL.to_owned()
                    } else {
                        muse_cfg.model
                    },
                    key: muse_cfg.key,
                }),
                _ => Ok(ResolvedVideoBackend::SiliconFlowWan {
                    provider_id: pid,
                    label: muse_cfg.label,
                    base_url: muse_cfg.base_url,
                    model: if muse_cfg.model.trim().is_empty() {
                        yz_story_video::providers::DEFAULT_SILICONFLOW_WAN_I2V_MODEL.to_owned()
                    } else {
                        muse_cfg.model
                    },
                    key: muse_cfg.key,
                }),
            };
        }
        // 如果用户在模型中心选中了声明为 Wan2.2 / Cosmos3 / SVD 的 SCNet 服务且指向当前桥接或显式标了 scnet
        let bridge = yz_kernel::resolve_bridge_config();
        let same_bridge_host = !bridge.url.trim().is_empty()
            && muse_cfg.base_url.trim_end_matches('/') == bridge.url.trim_end_matches('/');
        if let Some(proto) = infer_scnet_protocol_from_text_or_model(&muse_cfg.model) {
            if same_bridge_host || muse_cfg.label.to_ascii_lowercase().contains("scnet") {
                if let Some(scnet) =
                    resolve_scnet_backend(proto, Some(&muse_cfg.label), Some(&muse_cfg.model))
                {
                    return Ok(scnet);
                }
            }
        }
        return Ok(ResolvedVideoBackend::Muse(muse_cfg));
    }

    // 模型中心未配 Muse 视频服务时，仅当本工作区或环境变量显式配置了 SCNet 媒体桥地址时自动回退到 Wan2.2；
    // 避免在隔离测试或未开启隧道的新数据目录里误撞默认 127.0.0.1:8792 端口。
    let has_explicit_bridge_url = std::env::var("PC_BRIDGE_URL")
        .ok()
        .is_some_and(|v| !v.trim().is_empty())
        || std::fs::read_to_string(root.join("settings.json"))
            .ok()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .and_then(|v| {
                v.get("bridgeUrl")
                    .or_else(|| v.get("bridge_url"))
                    .and_then(|u| u.as_str())
                    .map(|u| !u.trim().is_empty())
            })
            .unwrap_or(false);
    if has_explicit_bridge_url {
        if let Some(scnet) = resolve_scnet_backend(PROTOCOL_SCNET_WAN22, None, None) {
            return Ok(scnet);
        }
    }

    Err("还没有配置图生视频服务。请前往「系统设置 → 模型中心」添加视频服务，或在「媒体桥」配置 SCNet（Wan2.2 / Cosmos3）后再继续。".to_owned())
}

/// 严格按任务账本中持久绑定的 `protocol` + `provider_id` + `provider_base_url` 解析回查上游，
/// 杜绝切换默认视频服务后旧任务误查另一上游。
fn resolve_bound_backend(
    root: &Path,
    rec: &DialogueVideoJobRecord,
) -> Result<ResolvedVideoBackend, String> {
    let proto = rec.protocol.trim();
    if proto == PROTOCOL_VOLCENGINE_SEEDANCE || proto == PROTOCOL_SILICONFLOW_WAN {
        let pid = rec
            .provider_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                format!(
                    "任务 {} 缺少原始 provider_id，无法安全回查。",
                    rec.local_job_id
                )
            })?;
        let found = crate::models::provider_by_id_with_key(root, pid).ok_or_else(|| {
            format!(
                "原视频服务「{}」（ID: {pid}）已删除或缺少密钥；为避免跨上游误查，已暂停同步。",
                rec.provider_label
            )
        })?;
        if let Some(expected_url) = rec
            .provider_base_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            if found.base_url.trim_end_matches('/') != expected_url.trim_end_matches('/') {
                return Err(format!(
                    "原视频服务「{}」地址已由 {} 变更为 {}；已拒绝跨端点误查。",
                    rec.provider_label, expected_url, found.base_url
                ));
            }
        }
        let locked_model = rec.model.clone().unwrap_or_else(|| found.model.clone());
        return if proto == PROTOCOL_VOLCENGINE_SEEDANCE {
            Ok(ResolvedVideoBackend::VolcengineSeedance {
                provider_id: found.id,
                label: rec.provider_label.clone(),
                base_url: found.base_url,
                model: locked_model,
                key: found.key,
            })
        } else {
            Ok(ResolvedVideoBackend::SiliconFlowWan {
                provider_id: found.id,
                label: rec.provider_label.clone(),
                base_url: found.base_url,
                model: locked_model,
                key: found.key,
            })
        };
    }

    if matches!(
        proto,
        PROTOCOL_SCNET_WAN22 | PROTOCOL_SCNET_COSMOS3 | PROTOCOL_SCNET_SVD
    ) {
        let bridge = yz_kernel::resolve_bridge_config();
        if bridge.url.trim().is_empty() || bridge.token.trim().is_empty() {
            return Err(format!(
                "原任务所属的 SCNet 媒体桥（{}）当前未配置地址或令牌，恢复后可继续对账。",
                rec.provider_label
            ));
        }
        if let Some(expected_url) = rec
            .provider_base_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            if bridge.url.trim_end_matches('/') != expected_url.trim_end_matches('/') {
                return Err(format!(
                    "原任务提交于 SCNet 桥 {}，当前桥地址已改为 {}；已拒绝跨上游误查，恢复原地址后可继续同步。",
                    expected_url, bridge.url
                ));
            }
        }
        return Ok(ResolvedVideoBackend::Scnet {
            protocol: proto.to_owned(),
            provider_id: rec
                .provider_id
                .clone()
                .unwrap_or_else(|| format!("bridge:{proto}")),
            label: rec.provider_label.clone(),
            model: rec
                .model
                .clone()
                .unwrap_or_else(|| scnet_display_meta(proto).1.to_owned()),
            bridge,
        });
    }

    // Muse 协议：优先按持久绑定的 provider_id 精确查找原服务，绝不回退到切换后的其他服务
    if let Some(pid) = rec
        .provider_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let cfg = crate::resolve_muse_video_config_by_id(root, pid).ok_or_else(|| {
            format!(
                "原视频服务「{}」（ID: {pid}）已删除或缺少密钥；为避免误查切换后的其他服务，已暂停同步。",
                rec.provider_label
            )
        })?;
        if let Some(expected_url) = rec
            .provider_base_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            if cfg.base_url.trim_end_matches('/') != expected_url.trim_end_matches('/') {
                return Err(format!(
                    "原视频服务「{}」地址已由 {} 变更为 {}；已拒绝跨端点误查。",
                    rec.provider_label, expected_url, cfg.base_url
                ));
            }
        }
        return Ok(ResolvedVideoBackend::Muse(cfg));
    }

    // 仅对升级前未记录 provider_id 的旧账本记录兼容回退一次
    crate::resolve_muse_video_config(root)
        .map(ResolvedVideoBackend::Muse)
        .ok_or_else(|| {
            "当前未检测到视频服务配置，恢复配置后可继续查询此任务，请勿重复提交。".to_owned()
        })
}

fn video_ledger_mutex() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

fn video_ledger_path(root: &Path) -> PathBuf {
    crate::dsh_bridge::saios_dir(root).join("dialogue-video-jobs.json")
}

fn load_video_ledger(path: &Path) -> DialogueVideoLedger {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<DialogueVideoLedger>(&s).ok())
        .unwrap_or_default()
}

fn save_video_ledger(path: &Path, ledger: &DialogueVideoLedger) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建视频任务账本目录失败：{e}"))?;
    }
    let text =
        serde_json::to_string_pretty(ledger).map_err(|e| format!("序列化视频任务账本失败：{e}"))?;
    crate::write_text_atomic(path, &text).map_err(|e| format!("写入视频任务账本失败：{e}"))
}

fn update_video_ledger<R>(
    root: &Path,
    mutator: impl FnOnce(&mut DialogueVideoLedger) -> Result<R, String>,
) -> Result<R, String> {
    let _guard = video_ledger_mutex()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let path = video_ledger_path(root);
    let _file_lock = crate::store_lock::FileLock::acquire(&path)?;
    let mut ledger = load_video_ledger(&path);
    let out = mutator(&mut ledger)?;
    save_video_ledger(&path, &ledger)?;
    Ok(out)
}

// ── 参数与意图解析 ──────────────────────────────────────────────────────────

/// 解析用户请求的秒数（优先显式参数，其次阿拉伯数字「5秒/15秒/30s」，其次中文数字「五秒/十秒」）。
/// 返回 `(requested_secs, explicit_from_user)`；未指定时默认 `(5, false)`。
pub fn parse_requested_video_duration(text: &str, explicit_override: Option<u32>) -> (u32, bool) {
    if let Some(d) = explicit_override {
        return (d, true);
    }
    let lower = text.to_lowercase();
    let chars: Vec<char> = lower.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i].is_ascii_digit() {
            let start = i;
            while i < chars.len() && chars[i].is_ascii_digit() {
                i += 1;
            }
            let num_str: String = chars[start..i].iter().collect();
            let mut j = i;
            while j < chars.len() && chars[j].is_whitespace() {
                j += 1;
            }
            if j < chars.len() && (chars[j] == '秒' || chars[j] == 's') {
                if let Ok(val) = num_str.parse::<u32>() {
                    return (val, true);
                }
            }
        } else {
            i += 1;
        }
    }
    let zh_pairs: &[(&str, u32)] = &[
        ("三十秒", 30),
        ("二十秒", 20),
        ("十五秒", 15),
        ("十二秒", 12),
        ("十秒", 10),
        ("八秒", 8),
        ("六秒", 6),
        ("五秒", 5),
        ("四秒", 4),
        ("三秒", 3),
    ];
    for (kw, secs) in zh_pairs {
        if text.contains(kw) {
            return (*secs, true);
        }
    }
    (5, false)
}

/// 检查用户是否明确提出了当前服务不支持的比例（如 21:9 / 4:3 / 1:1 强制视频比例）。
fn detect_unsupported_video_ratio(text: &str, explicit_override: Option<&str>) -> Option<String> {
    if let Some(r) = explicit_override {
        if !r.trim().is_empty() && !matches!(r.trim(), "16:9" | "9:16") {
            return Some(r.trim().to_owned());
        }
        return None;
    }
    for unsupported in ["21:9", "4:3", "3:2", "2:3"] {
        if text.contains(unsupported) {
            return Some(unsupported.to_owned());
        }
    }
    None
}

/// 推断视频输出比例（`16:9` 或 `9:16`）。
fn resolve_video_ratio(
    text: &str,
    explicit_override: Option<&str>,
    source_ratio: Option<&str>,
) -> (String, bool) {
    if let Some(r) = explicit_override.map(str::trim).filter(|s| !s.is_empty()) {
        let is_land = r != "9:16";
        return (if is_land { "16:9" } else { "9:16" }.to_owned(), is_land);
    }
    let parsed = parse_requested_ratio(text, None);
    if text.contains("竖屏")
        || text.contains("竖版")
        || text.contains("9:16")
        || text.contains("小红书")
        || text.contains("抖音")
    {
        return ("9:16".to_owned(), false);
    }
    if text.contains("横屏")
        || text.contains("横版")
        || text.contains("宽屏")
        || text.contains("16:9")
    {
        return ("16:9".to_owned(), true);
    }
    if parsed == "9:16" || matches!(source_ratio, Some("3:4" | "2:3" | "9:16")) {
        return ("9:16".to_owned(), false);
    }
    ("16:9".to_owned(), true)
}

/// 当当前编辑目标是视频时，识别对视频的短句追改（「镜头再慢一点」「再慢一点」「换成拉远镜头」「节奏慢些」「把刚才的视频重做一版」）。
pub fn looks_like_video_followup(text: &str, thread: &DialogueThread) -> bool {
    let t = text.trim();
    if t.is_empty() || looks_like_pure_question_or_discussion(t) {
        return false;
    }
    let active_is_video = thread
        .active_edit_target
        .as_ref()
        .is_some_and(|tgt| tgt.kind == "video");
    let has_any_video = thread
        .messages
        .iter()
        .any(|m| m.media.iter().any(|it| it.kind == "video"));
    if !active_is_video && !has_any_video {
        return false;
    }

    let motion_words = [
        "镜头",
        "慢一点",
        "快一点",
        "更慢",
        "更快",
        "拉远",
        "推近",
        "推进",
        "运镜",
        "摇镜",
        "环绕",
        "平移",
        "节奏",
        "动作",
        "动态",
        "视频",
        "这段",
    ];
    if active_is_video && motion_words.iter().any(|k| t.contains(k)) {
        return true;
    }
    // 即使 active 不是 video，用户明确提到「刚才的视频 / 这个视频 / 镜头再慢一点」
    (t.contains("视频") || t.contains("镜头") || t.contains("运镜"))
        && ["慢", "快", "换", "改", "重做", "再", "拉远", "推近", "调整"]
            .iter()
            .any(|k| t.contains(k))
}

fn find_latest_video_in_thread(
    thread: &DialogueThread,
) -> Option<(&DialogueMessage, &DialogueMediaItem)> {
    if let Some(ref active) = thread.active_edit_target {
        if active.kind == "video" {
            if let Some(msg) = thread.messages.iter().find(|m| m.id == active.message_id) {
                if let Some(it) = msg
                    .media
                    .iter()
                    .find(|i| i.id == active.media_id && i.kind == "video")
                {
                    return Some((msg, it));
                }
            }
        }
    }
    for msg in thread.messages.iter().rev() {
        if let Some(it) = msg.media.iter().rev().find(|i| i.kind == "video") {
            return Some((msg, it));
        }
    }
    None
}

// ── 对话图生视频提交入口 ────────────────────────────────────────────────────

struct VideoSubmitSource {
    generation_mode: String,
    effective_prompt: String,
    source_image_path: String,
    source_label: String,
    source_message_id: Option<String>,
    source_media_id: Option<String>,
    source_ratio_hint: Option<String>,
}

enum VideoSubmitSourceOutcome {
    EarlyReturn(Value),
    Ready(VideoSubmitSource),
}

enum VideoBackendOutcome {
    EarlyReturn(Value),
    Ready {
        backend: ResolvedVideoBackend,
        requested_duration: u32,
        ratio: String,
        landscape: bool,
    },
}

#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn resolve_video_submit_source(
    root: &Path,
    all_threads: &[crate::saios_store::DialogueThread],
    thread: &crate::saios_store::DialogueThread,
    args: &ChatVideoSubmitArgs,
    trimmed: &str,
    is_video_followup: bool,
    selected_bot: Option<&crate::saios_store::AgentBotProfile>,
) -> Result<VideoSubmitSourceOutcome, String> {
    // 1. 校验显式附带图片的会话隔离
    if !args.attached_images.is_empty() {
        if let Err(err) =
            validate_attached_images_for_thread(root, all_threads, thread, &args.attached_images)
        {
            if err.starts_with("FILE_MISSING::") {
                return Ok(VideoSubmitSourceOutcome::EarlyReturn(json!({
                    "handled": true,
                    "needsClarification": true,
                    "fileMissing": true,
                    "message": err.trim_start_matches("FILE_MISSING::"),
                    "candidates": collect_thread_candidates(thread, "image", true)
                        .into_iter()
                        .filter(|c| !c.file_missing && c.status == "done")
                        .collect::<Vec<_>>(),
                    "threads": all_threads,
                })));
            }
            return Err(err);
        }
    }

    // 2. 锁定源图（区分「从图片做视频 i2v」与「基于已有视频继续修改 i2v_redo」）
    let mut generation_mode = "i2v".to_owned();
    let mut effective_prompt = trimmed.to_owned();
    let source_image_path: String;
    let source_label: String;
    let source_message_id: Option<String>;
    let source_media_id: Option<String>;
    let mut source_ratio_hint: Option<String> = None;

    let ordinal = parse_ordinal_reference(trimmed);
    let wants_explicit_image = ordinal.is_some_and(|o| o >= 1) || !args.attached_images.is_empty();

    if is_video_followup && !wants_explicit_image {
        if let Some((prev_msg, prev_vid)) = find_latest_video_in_thread(thread) {
            let Some(ref orig_img) = prev_vid.source_image_path else {
                return Ok(VideoSubmitSourceOutcome::EarlyReturn(json!({
                    "handled": true,
                    "needsClarification": true,
                    "message": "原视频未记录源图路径，请先点选一张图片再重新生成视频。",
                    "candidates": collect_thread_candidates(thread, "image", true),
                    "threads": all_threads,
                })));
            };
            if !Path::new(orig_img).is_file() {
                return Ok(VideoSubmitSourceOutcome::EarlyReturn(json!({
                    "handled": true,
                    "needsClarification": true,
                    "fileMissing": true,
                    "message": "原视频引用的源图文件已不在本地磁盘，请重新选择一张可用图片再生成新版本。",
                    "candidates": collect_thread_candidates(thread, "image", true)
                        .into_iter()
                        .filter(|c| !c.file_missing && c.status == "done")
                        .collect::<Vec<_>>(),
                    "threads": all_threads,
                })));
            }
            generation_mode = "i2v_redo".to_owned();
            source_image_path = orig_img.clone();
            let prev_lbl = prev_vid
                .source_label
                .clone()
                .unwrap_or_else(|| format_media_label(prev_msg, prev_vid, prev_vid.batch_no));
            source_label = format!("原图重做（{}）", prev_lbl);
            source_message_id = Some(prev_msg.id.clone());
            source_media_id = Some(prev_vid.id.clone());
            source_ratio_hint = Some(prev_vid.ratio.clone());
            // 保留上一版运镜上下文并叠加本轮新指令
            effective_prompt = format!("{}；本轮修改：{}", prev_vid.prompt, trimmed);
        } else {
            return Ok(VideoSubmitSourceOutcome::EarlyReturn(
                json!({ "handled": false }),
            ));
        }
    } else if !args.attached_images.is_empty() && ordinal.filter(|&o| o >= 1).is_none() {
        source_image_path = args.attached_images[0].clone();
        source_label = args
            .attached_label
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "所选参考图".to_owned());
        source_message_id = args.attached_message_id.clone();
        source_media_id = args.attached_media_id.clone();
    } else {
        match resolve_image_target_in_thread(thread, trimmed, ordinal, true) {
            TargetLookup::Found(tgt) => {
                source_image_path = tgt.file_path;
                source_label = tgt.label;
                source_message_id = Some(tgt.message_id);
                source_media_id = Some(tgt.media_id);
                source_ratio_hint = Some(tgt.ratio);
            }
            TargetLookup::Ambiguous {
                reason,
                candidates,
                file_missing,
            } => {
                return Ok(VideoSubmitSourceOutcome::EarlyReturn(json!({
                    "handled": true,
                    "needsClarification": true,
                    "fileMissing": file_missing,
                    "pendingVideo": true,
                    "message": reason,
                    "candidates": candidates,
                    "threads": all_threads,
                })));
            }
            TargetLookup::Missing => {
                return Ok(VideoSubmitSourceOutcome::EarlyReturn(json!({
                    "handled": true,
                    "needsClarification": true,
                    "pendingVideo": true,
                    "message": "当前对话里还没有可转成视频的图片。请先让我画一张图，或左下角传一张参考图，再说「把这张做成 5 秒视频」。",
                    "candidates": [],
                    "threads": all_threads,
                })));
            }
        }
    }

    if let Some(bot) = selected_bot {
        effective_prompt =
            crate::saios_store::agent_bot_apply_media_guidance(bot, "video", &effective_prompt);
    }

    Ok(VideoSubmitSourceOutcome::Ready(VideoSubmitSource {
        generation_mode,
        effective_prompt,
        source_image_path,
        source_label,
        source_message_id,
        source_media_id,
        source_ratio_hint,
    }))
}

#[inline(never)]
fn validate_video_backend_and_params(
    root: &Path,
    all_threads: &[crate::saios_store::DialogueThread],
    args: &ChatVideoSubmitArgs,
    trimmed: &str,
    src: &VideoSubmitSource,
) -> VideoBackendOutcome {
    // 3. 核对视频服务配置（支持 Muse 与 SCNet Wan2.2 / Cosmos3 / SVD-XT；未配置时给明确入口）
    let backend = match resolve_submit_backend(root, trimmed, args.video_engine.as_deref()) {
        Ok(b) => b,
        Err(msg) => {
            return VideoBackendOutcome::EarlyReturn(json!({
                "handled": true,
                "needsConfig": true,
                "configTarget": "settings",
                "sourceImagePath": src.source_image_path,
                "sourceLabel": src.source_label,
                "message": msg,
                "threads": all_threads,
            }));
        }
    };

    // 4. 按真实能力核对时长与比例（超范围先返回可选值等用户确认，绝不静默截断扣费）
    let (mut requested_duration, explicit_duration) =
        parse_requested_video_duration(trimmed, args.duration_secs);
    if !backend.is_scnet() {
        if requested_duration == 0 || requested_duration > muse_video::MAX_DURATION_SECS {
            return VideoBackendOutcome::EarlyReturn(json!({
                "handled": true,
                "needsConfirmation": true,
                "unsupportedParam": "duration",
                "requestedDuration": requested_duration,
                "maxDuration": muse_video::MAX_DURATION_SECS,
                "supportedDurations": [5, 10],
                "providerLabel": backend.label(),
                "sourceImagePath": src.source_image_path,
                "sourceLabel": src.source_label,
                "sourceMessageId": src.source_message_id,
                "sourceMediaId": src.source_media_id,
                "message": format!(
                    "当前视频服务（{}）支持 1–{} 秒，暂不支持 {} 秒。请确认改为 5 秒或 {} 秒后再提交。",
                    backend.label(),
                    muse_video::MAX_DURATION_SECS,
                    requested_duration,
                    muse_video::MAX_DURATION_SECS
                ),
                "threads": all_threads,
            }));
        }

        if let Some(bad_ratio) = detect_unsupported_video_ratio(trimmed, args.ratio.as_deref()) {
            return VideoBackendOutcome::EarlyReturn(json!({
                "handled": true,
                "needsConfirmation": true,
                "unsupportedParam": "ratio",
                "requestedRatio": bad_ratio,
                "supportedRatios": ["16:9", "9:16"],
                "providerLabel": backend.label(),
                "sourceImagePath": src.source_image_path,
                "sourceLabel": src.source_label,
                "sourceMessageId": src.source_message_id,
                "sourceMediaId": src.source_media_id,
                "message": format!(
                    "当前视频服务（{}）仅支持 16:9 横屏与 9:16 竖屏，暂不支持 {}。请选择 16:9 或 9:16 后确认提交。",
                    backend.label(), bad_ratio
                ),
                "threads": all_threads,
            }));
        }
    } else if !explicit_duration {
        requested_duration = match backend.protocol() {
            PROTOCOL_SCNET_COSMOS3 => 5,
            PROTOCOL_SCNET_SVD => 2,
            _ => 2, // Wan2.2 TI2V-5B 49f@24fps ≈ 2.04s
        };
    }

    let (ratio, landscape) =
        resolve_video_ratio(trimmed, args.ratio.as_deref(), src.source_ratio_hint.as_deref());

    // 5. 遵循已启用的 Agent OS 监督/暂停/审批闸门（默认 Monitored 放行；Supervised/Manual 或已暂停时拦住并提示）
    if let Err(gate_err) =
        crate::saios_store::agent_os_gate(root, "video-agent", "dialogue_video_submit", true)
    {
        return VideoBackendOutcome::EarlyReturn(json!({
            "handled": true,
            "needsApproval": true,
            "providerLabel": backend.label(),
            "sourceImagePath": src.source_image_path,
            "sourceLabel": src.source_label,
            "durationSecs": requested_duration,
            "ratio": ratio,
            "message": format!("视频生成已受监督策略保护：{gate_err}"),
            "threads": all_threads,
        }));
    }

    VideoBackendOutcome::Ready {
        backend,
        requested_duration,
        ratio,
        landscape,
    }
}

#[inline(never)]
fn claim_or_dedupe_video_idempotency(
    root: &Path,
    all_threads: &[crate::saios_store::DialogueThread],
    thread: &crate::saios_store::DialogueThread,
    thread_id: &str,
    idem: &str,
) -> Result<Option<Value>, String> {
    if let Some(existing_msg) = thread
        .messages
        .iter()
        .find(|m| m.role == "assistant" && m.idempotency_key.as_deref() == Some(idem))
    {
        return Ok(Some(json!({
            "handled": true,
            "deduped": true,
            "threadId": thread_id,
            "messageId": existing_msg.id,
            "jobIds": existing_msg.media.iter().map(|it| it.id.clone()).collect::<Vec<_>>(),
            "upstreamJobIds": existing_msg.media.iter().filter_map(|it| it.upstream_job_id.clone()).collect::<Vec<_>>(),
            "threads": all_threads,
        })));
    }

    match claim_media_idempotency(root, thread_id, idem, "video")? {
        IdempotencyClaim::Claimed => Ok(None),
        IdempotencyClaim::AlreadySubmitted(entry) => {
            let latest = crate::saios_store::dialogue_list(root).threads;
            Ok(Some(json!({
                "handled": true,
                "deduped": true,
                "threadId": thread_id,
                "messageId": entry.message_id,
                "jobIds": entry.job_ids,
                "upstreamJobIds": entry.upstream_job_ids,
                "threads": latest,
            })))
        }
        IdempotencyClaim::InFlight(_) => {
            let waited =
                wait_for_inflight_idempotency(root, thread_id, idem, Duration::from_millis(2000));
            let latest = crate::saios_store::dialogue_list(root).threads;
            Ok(Some(json!({
                "handled": true,
                "deduped": true,
                "inFlight": waited.as_ref().map(|e| e.status == "claiming").unwrap_or(true),
                "threadId": thread_id,
                "messageId": waited.as_ref().and_then(|e| e.message_id.clone()),
                "jobIds": waited.as_ref().map(|e| e.job_ids.clone()).unwrap_or_default(),
                "upstreamJobIds": waited.map(|e| e.upstream_job_ids).unwrap_or_default(),
                "threads": latest,
            })))
        }
        IdempotencyClaim::ReconcileNeeded(entry) => {
            // 提交中途断线/崩溃：先查视频任务账本与会话，绝不重复提交
            let ledger = load_video_ledger(&video_ledger_path(root));
            if let Some(rec) = ledger
                .jobs
                .iter()
                .find(|j| j.thread_id == thread_id && j.idempotency_key.as_deref() == Some(idem))
            {
                let _ = finish_media_idempotency_submitted(
                    root,
                    thread_id,
                    idem,
                    &rec.message_id,
                    &[rec.local_job_id.clone()],
                    &[rec.upstream_job_id.clone()],
                );
                let latest = crate::saios_store::dialogue_list(root).threads;
                return Ok(Some(json!({
                    "handled": true,
                    "deduped": true,
                    "reconciled": true,
                    "threadId": thread_id,
                    "messageId": rec.message_id,
                    "jobIds": [rec.local_job_id],
                    "upstreamJobIds": [rec.upstream_job_id],
                    "threads": latest,
                })));
            }
            let latest = crate::saios_store::dialogue_list(root).threads;
            Ok(Some(json!({
                "handled": true,
                "reconcilePending": true,
                "deduped": true,
                "threadId": thread_id,
                "message": format!(
                    "检测到上次视频提交（{}）在等待上游回执时发生中断，已拦截自动重发以防重复计费。请先刷新/对账确认后再决定是否发起新任务。",
                    entry.idempotency_key
                ),
                "threads": latest,
            })))
        }
    }
}

#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn dispatch_video_backend_submit(
    root: &Path,
    thread_id: &str,
    idem_clean: Option<&str>,
    backend: &ResolvedVideoBackend,
    source_image_path: &str,
    effective_prompt: &str,
    requested_duration: u32,
    ratio: &str,
    landscape: bool,
    now: u64,
) -> Result<(String, String), String> {
    let seed_val = (now % 1_000_000) as u32;
    let submit_result: Result<(String, String), String> = match backend {
        ResolvedVideoBackend::Muse(cfg) => muse_video::submit(
            cfg,
            effective_prompt,
            requested_duration,
            landscape,
            Some(Path::new(source_image_path)),
        )
        .map(|j| (j.id, j.status)),
        ResolvedVideoBackend::VolcengineSeedance {
            base_url,
            model,
            key,
            ..
        } => {
            let data_uri = yz_story_video::providers::encode_image_file_as_data_uri(Path::new(
                source_image_path,
            ))?;
            let req = yz_story_video::providers::VideoGenerateRequest {
                model: model.clone(),
                prompt: effective_prompt.to_owned(),
                negative_prompt: None,
                ratio: ratio.to_owned(),
                duration_sec: requested_duration,
                generate_audio: false,
                references: vec![yz_story_video::providers::VideoReferenceInput {
                    role: "first_frame".to_owned(),
                    image_data_uri_or_url: data_uri,
                }],
            };
            let cfg = yz_story_video::providers::VolcengineSeedanceConfig {
                base_url: base_url.clone(),
                api_key: key.clone(),
            };
            yz_story_video::providers::seedance_submit(&cfg, &req)
                .map(|r| (r.upstream_job_id, r.raw_status))
        }
        ResolvedVideoBackend::SiliconFlowWan {
            base_url,
            model,
            key,
            ..
        } => {
            let data_uri = yz_story_video::providers::encode_image_file_as_data_uri(Path::new(
                source_image_path,
            ))?;
            let req = yz_story_video::providers::VideoGenerateRequest {
                model: model.clone(),
                prompt: effective_prompt.to_owned(),
                negative_prompt: Some(DEFAULT_SCNET_NEGATIVE_PROMPT.to_owned()),
                ratio: ratio.to_owned(),
                duration_sec: requested_duration,
                generate_audio: false,
                references: vec![yz_story_video::providers::VideoReferenceInput {
                    role: "first_frame".to_owned(),
                    image_data_uri_or_url: data_uri,
                }],
            };
            let cfg = yz_story_video::providers::SiliconFlowWanConfig {
                base_url: base_url.clone(),
                api_key: key.clone(),
            };
            yz_story_video::providers::siliconflow_submit(&cfg, &req)
                .map(|r| (r.upstream_job_id, r.raw_status))
        }
        ResolvedVideoBackend::Scnet {
            protocol, bridge, ..
        } => match protocol.as_str() {
            PROTOCOL_SCNET_COSMOS3 => scnet_video::submit_cosmos3(
                bridge,
                Path::new(source_image_path),
                effective_prompt,
                DEFAULT_SCNET_NEGATIVE_PROMPT,
                seed_val,
            )
            .map(|j| (j.id, j.status)),
            PROTOCOL_SCNET_SVD => {
                scnet_video::submit(bridge, Path::new(source_image_path), effective_prompt)
                    .map(|j| (j.id, j.status))
            }
            _ => scnet_video::submit_wan22(
                bridge,
                Path::new(source_image_path),
                effective_prompt,
                DEFAULT_SCNET_NEGATIVE_PROMPT,
                seed_val,
            )
            .map(|j| (j.id, j.status)),
        },
    };
    match submit_result {
        Ok(pair) => Ok(pair),
        Err(err) => {
            if let Some(idem) = idem_clean {
                finish_media_idempotency_failed(root, thread_id, idem, &err);
            }
            if err.contains("HTTP 401") || err.contains("HTTP 403") {
                return Err(format!("PERMISSION_DENIED::{err}"));
            }
            Err(err)
        }
    }
}

#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn persist_chat_video_submission(
    root: &Path,
    thread: &crate::saios_store::DialogueThread,
    thread_id: &str,
    trimmed: &str,
    src: VideoSubmitSource,
    backend: &ResolvedVideoBackend,
    requested_duration: u32,
    ratio: String,
    landscape: bool,
    routed_bot_id: Option<String>,
    handoff_from_bot_id: Option<String>,
    idem_clean: Option<String>,
    upstream_id: String,
    upstream_status: &str,
    now: u64,
) -> Result<Value, String> {
    let local_job_id = new_msg_id("vid");
    let assistant_msg_id = new_msg_id("msg-v");
    let batch_no = next_batch_no(thread, "video");
    let initiated_rev = thread.target_revision;
    let initial_status = if matches!(upstream_status, "running" | "in_progress") {
        "running"
    } else {
        "pending"
    };
    let provider_display = match backend.model() {
        Some(ref m) if !backend.label().contains(m) => format!("{} ({m})", backend.label()),
        _ => backend.label().to_owned(),
    };

    // 先持久化视频任务账本（完整绑定 provider_id + protocol + model + base_url）+ 幂等账本，再写入对话
    let job_record = DialogueVideoJobRecord {
        local_job_id: local_job_id.clone(),
        upstream_job_id: upstream_id.clone(),
        thread_id: thread_id.to_owned(),
        message_id: assistant_msg_id.clone(),
        media_id: local_job_id.clone(),
        source_image_path: src.source_image_path.clone(),
        source_label: Some(src.source_label.clone()),
        source_message_id: src.source_message_id.clone(),
        source_media_id: src.source_media_id.clone(),
        prompt: src.effective_prompt.clone(),
        duration_secs: requested_duration,
        ratio: ratio.clone(),
        landscape,
        provider_label: provider_display.clone(),
        provider_id: backend.provider_id(),
        protocol: backend.protocol().to_owned(),
        model: backend.model(),
        provider_base_url: Some(backend.base_url()),
        generation_mode: src.generation_mode.clone(),
        status: initial_status.to_owned(),
        file_path: None,
        progress: None,
        error: None,
        cancel_state: None,
        initiated_target_revision: initiated_rev,
        batch_no,
        idempotency_key: idem_clean.clone(),
        created_at: now,
        updated_at: now,
    };

    update_video_ledger(root, |ledger| {
        ledger.jobs.insert(0, job_record.clone());
        if ledger.jobs.len() > 300 {
            ledger.jobs.truncate(300);
        }
        Ok(())
    })?;

    if let Some(ref idem) = idem_clean {
        let _ = finish_media_idempotency_submitted(
            root,
            thread_id,
            idem,
            &assistant_msg_id,
            &[local_job_id.clone()],
            &[upstream_id.clone()],
        );
    }

    let user_msg = DialogueMessage {
        id: new_msg_id("msg-u"),
        role: "user".to_owned(),
        content: trimmed.to_owned(),
        created_at: now,
        idempotency_key: idem_clean.clone(),
        attached_images: vec![src.source_image_path.clone()],
        ..Default::default()
    };

    let media_item = DialogueMediaItem {
        id: local_job_id.clone(),
        index: 1,
        kind: "video".to_owned(),
        status: initial_status.to_owned(),
        file_path: None,
        prompt: src.effective_prompt.clone(),
        ratio: ratio.clone(),
        long_edge: if landscape { 1280 } else { 720 },
        source_image_path: Some(src.source_image_path.clone()),
        source_label: Some(src.source_label.clone()),
        source_message_id: src.source_message_id.clone(),
        source_media_id: src.source_media_id.clone(),
        edit_instruction: Some(trimmed.to_owned()),
        batch_no,
        initiated_target_revision: initiated_rev,
        upstream_job_id: Some(upstream_id.clone()),
        provider_label: Some(provider_display.clone()),
        duration_secs: Some(requested_duration),
        progress: None,
        mime_type: Some("video/mp4".to_owned()),
        cancel_state: None,
        generation_mode: Some(src.generation_mode.clone()),
        file_missing: false,
        error: None,
    };

    let scnet_note = match backend.protocol() {
        PROTOCOL_VOLCENGINE_SEEDANCE => "（火山方舟 Seedance 商业协议，支持首帧锚定与运动提示词）",
        PROTOCOL_SILICONFLOW_WAN => "（硅基流动 Wan2.2-14B 高稳图生视频协议）",
        PROTOCOL_SCNET_COSMOS3 => {
            "（Cosmos3 试验路线：动作较明显但细线与纸纹可能漂移，需按成片观感核验）"
        }
        PROTOCOL_SCNET_WAN22 => {
            "（SCNet Wan2.2 试验路线：约 2 秒 49 帧，推荐改用火山 Seedance 或硅基流动 Wan2.2-14B 获取完整成片）"
        }
        PROTOCOL_SCNET_SVD => "（SVD-XT 快速预览：不读取文字动作提示词，仅作基础动态预览）",
        _ => "",
    };
    let reply_text = if src.generation_mode == "i2v_redo" {
        format!(
            "已通过 {} 基于{}按新指令重做一版（{} 秒 · {}）{}，原视频已保留；生成完成后会直接出现在下方播放。",
            provider_display, src.source_label, requested_duration, ratio, scnet_note
        )
    } else {
        format!(
            "已使用{}通过 {} 发起 {} 秒视频生成（{}）{}，完成后会直接在这里播放。",
            src.source_label, provider_display, requested_duration, ratio, scnet_note
        )
    };

    let assistant_msg = DialogueMessage {
        id: assistant_msg_id.clone(),
        role: "assistant".to_owned(),
        content: reply_text,
        model: provider_display,
        bot_id: routed_bot_id.clone(),
        handoff_from_bot_id,
        created_at: now,
        intent: Some("chat_video_gen".to_owned()),
        delivery_status: Some("running".to_owned()),
        idempotency_key: idem_clean,
        media: vec![media_item],
        ..Default::default()
    };

    let updated_threads = update_dialogue_store(root, |store| {
        let Some(t) = store.threads.iter_mut().find(|t| t.id == thread_id) else {
            return Err(format!("THREAD_NOT_FOUND::找不到会话：{}", thread_id));
        };
        if t.title == "新对话" || t.title.contains("默认工作会话") {
            let short: String = trimmed.chars().take(22).collect();
            if !short.is_empty() {
                t.title = short;
            }
        }
        t.routed_bot_id = routed_bot_id;
        t.messages.push(user_msg);
        t.messages.push(assistant_msg);
        t.updated_at = now;
        Ok(store.threads.clone())
    })?;

    Ok(json!({
        "handled": true,
        "threadId": thread_id,
        "messageId": assistant_msg_id,
        "jobIds": [local_job_id],
        "upstreamJobIds": [upstream_id],
        "protocol": backend.protocol(),
        "providerId": backend.provider_id(),
        "model": backend.model(),
        "generationMode": src.generation_mode,
        "durationSecs": requested_duration,
        "ratio": ratio,
        "sourceLabel": src.source_label,
        "sourceImagePath": src.source_image_path,
        "threads": updated_threads,
    }))
}

pub fn try_submit_chat_video(app: &AppState, args: ChatVideoSubmitArgs) -> Result<Value, String> {
    let root = app.data.root();

    // 提交前先同步一次会话媒体，确保刚生成的图片可被立刻用来出视频
    let _ = crate::dialogue_media::sync_dialogue_media(app, Some(&args.thread_id));

    let all_threads = crate::saios_store::dialogue_list(root).threads;
    let thread = all_threads
        .iter()
        .find(|t| t.id == args.thread_id)
        .ok_or_else(|| format!("THREAD_NOT_FOUND::找不到会话：{}", args.thread_id))?
        .clone();

    let trimmed = args.content.trim();
    if !args.force_video && looks_like_pure_question_or_discussion(trimmed) {
        return Ok(json!({ "handled": false }));
    }

    let explicit_scnet_mention = infer_scnet_protocol_from_text_or_model(trimmed).is_some();
    let explicit_engine_selected = args
        .video_engine
        .as_deref()
        .map(str::trim)
        .is_some_and(|e| !e.is_empty() && e != "auto");
    // 当用户明确要求确定性「局部动效 / 只让指定对象动、保留其他画面」且未显式指定扩散视频引擎时，
    // 交由 dialogue_agent 的 L1 受控工具 `create_local_motion_project` 走锁底图渲染与可重开工程。
    let wants_deterministic_local_motion = !args.force_video
        && !explicit_engine_selected
        && !explicit_scnet_mention
        && thread.work_key.is_some()
        && ([
            "局部动效",
            "局部动画",
            "局部运动",
            "背景不动",
            "保留其他画面",
            "其他画面不动",
            "锁底图",
        ]
        .iter()
        .any(|k| trimmed.contains(k))
            || (trimmed.contains("只让")
                && ["动", "发光", "呼吸", "飘", "升", "摇", "摆", "流动"]
                    .iter()
                    .any(|k| trimmed.contains(k))));
    if wants_deterministic_local_motion {
        return Ok(json!({ "handled": false }));
    }

    let is_video_followup = looks_like_video_followup(trimmed, &thread);
    let is_explicit_video = args.force_video
        || explicit_engine_selected
        || explicit_scnet_mention
        || looks_like_video_domain(trimmed);
    if !is_explicit_video && !is_video_followup {
        return Ok(json!({ "handled": false }));
    }

    let previous_bot_id = thread.routed_bot_id.clone().or_else(|| {
        thread
            .agent_id
            .as_deref()
            .filter(|id| *id != "auto")
            .map(str::to_owned)
    });
    let selected_bot = crate::saios_store::agent_bot_select_for_workflow(
        root,
        trimmed,
        thread.agent_id.as_deref(),
        "video",
    )?;
    let handoff_from_bot_id = selected_bot.as_ref().and_then(|bot| {
        crate::saios_store::agent_bot_prompt_mentions_bot(trimmed, bot)
            .then(|| previous_bot_id.clone())
            .flatten()
            .filter(|previous| previous != &bot.id)
    });
    let routed_bot_id = selected_bot.as_ref().map(|bot| bot.id.clone());

    let src = match resolve_video_submit_source(
        root,
        &all_threads,
        &thread,
        &args,
        trimmed,
        is_video_followup,
        selected_bot.as_ref(),
    )? {
        VideoSubmitSourceOutcome::EarlyReturn(val) => return Ok(val),
        VideoSubmitSourceOutcome::Ready(src) => src,
    };

    let (backend, requested_duration, ratio, landscape) =
        match validate_video_backend_and_params(root, &all_threads, &args, trimmed, &src) {
            VideoBackendOutcome::EarlyReturn(val) => return Ok(val),
            VideoBackendOutcome::Ready {
                backend,
                requested_duration,
                ratio,
                landscape,
            } => (backend, requested_duration, ratio, landscape),
        };

    // 6. 权威写前幂等占位（防并发、回执丢失、重启重复下单）
    let idem_clean = args
        .idempotency_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);

    if let Some(ref idem) = idem_clean {
        if let Some(early) =
            claim_or_dedupe_video_idempotency(root, &all_threads, &thread, &args.thread_id, idem)?
        {
            return Ok(early);
        }
    }

    // 7. 按解析结果调用 Muse 或 SCNet（Wan2.2 / Cosmos3 / SVD-XT）提交图生视频任务
    let now = now_secs();
    let (upstream_id, upstream_status) = dispatch_video_backend_submit(
        root,
        &args.thread_id,
        idem_clean.as_deref(),
        &backend,
        &src.source_image_path,
        &src.effective_prompt,
        requested_duration,
        &ratio,
        landscape,
        now,
    )?;

    persist_chat_video_submission(
        root,
        &thread,
        &args.thread_id,
        trimmed,
        src,
        &backend,
        requested_duration,
        ratio,
        landscape,
        routed_bot_id,
        handoff_from_bot_id,
        idem_clean,
        upstream_id,
        &upstream_status,
        now,
    )
}

// ── 轮询同步、跨重启恢复、取消与断点重新下载 ────────────────────────────────

fn poll_commercial_backend(
    bound: &ResolvedVideoBackend,
    videos_dir: &Path,
    upstream_job_id: &str,
) -> Result<MusePollOutcome, String> {
    let poll = match bound {
        ResolvedVideoBackend::VolcengineSeedance { base_url, key, .. } => {
            let cfg = yz_story_video::providers::VolcengineSeedanceConfig {
                base_url: base_url.clone(),
                api_key: key.clone(),
            };
            yz_story_video::providers::seedance_poll(&cfg, upstream_job_id)?
        }
        ResolvedVideoBackend::SiliconFlowWan { base_url, key, .. } => {
            let cfg = yz_story_video::providers::SiliconFlowWanConfig {
                base_url: base_url.clone(),
                api_key: key.clone(),
            };
            yz_story_video::providers::siliconflow_poll(&cfg, upstream_job_id)?
        }
        _ => return Err("非商业视频后端".to_owned()),
    };
    match poll {
        yz_story_video::providers::VideoPollOutcome::Pending { .. } => Ok(MusePollOutcome::Queued),
        yz_story_video::providers::VideoPollOutcome::Running { progress } => {
            Ok(MusePollOutcome::Running(progress))
        }
        yz_story_video::providers::VideoPollOutcome::Succeeded { download_url } => {
            let safe_id: String = upstream_job_id
                .chars()
                .map(|c| {
                    if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                        c
                    } else {
                        '_'
                    }
                })
                .take(48)
                .collect();
            let prefix = if matches!(bound, ResolvedVideoBackend::VolcengineSeedance { .. }) {
                "seedance"
            } else {
                "wan22"
            };
            let dest = videos_dir.join(format!("{prefix}-{safe_id}.mp4"));
            match yz_story_video::providers::download_video_verified(&download_url, None, &dest) {
                Ok(_) => Ok(MusePollOutcome::Succeeded {
                    path: dest.to_string_lossy().into_owned(),
                }),
                Err(error) => Ok(MusePollOutcome::DownloadFailed {
                    url: download_url,
                    error,
                }),
            }
        }
        yz_story_video::providers::VideoPollOutcome::Failed { error } => {
            Ok(MusePollOutcome::Failed(error))
        }
        yz_story_video::providers::VideoPollOutcome::Cancelled => Ok(MusePollOutcome::Cancelled),
    }
}

/// 轮询所有未落定的对话视频任务（严格按 `rec.thread_id` 回填原会话，切会话/重启不串线）。
pub fn sync_dialogue_videos(root: &Path, thread_id: Option<&str>) -> Result<Value, String> {
    let ledger = load_video_ledger(&video_ledger_path(root));
    let active_jobs: Vec<DialogueVideoJobRecord> = ledger
        .jobs
        .iter()
        .filter(|j| {
            let in_scope = thread_id.map(|tid| j.thread_id == tid).unwrap_or(true);
            in_scope
                && matches!(
                    j.status.as_str(),
                    "pending" | "running" | "reconcile_pending"
                )
        })
        .cloned()
        .collect();

    if active_jobs.is_empty() {
        return Ok(json!({
            "changed": false,
            "pendingCount": 0,
        }));
    }

    let videos_dir = root.join("videos");
    let now = now_secs();
    let mut updates: HashMap<String, DialogueVideoJobRecord> = HashMap::new();
    let mut pending_count: usize = 0;

    for mut rec in active_jobs {
        let bound = match resolve_bound_backend(root, &rec) {
            Ok(b) => b,
            Err(reason) => {
                rec.status = "reconcile_pending".to_owned();
                rec.error = Some(reason);
                rec.updated_at = now;
                pending_count += 1;
                updates.insert(rec.local_job_id.clone(), rec);
                continue;
            }
        };

        let poll_res: Result<MusePollOutcome, String> = match &bound {
            ResolvedVideoBackend::Muse(cfg) => {
                muse_video::poll_detailed(cfg, &videos_dir, &rec.upstream_job_id)
            }
            ResolvedVideoBackend::VolcengineSeedance { .. }
            | ResolvedVideoBackend::SiliconFlowWan { .. } => {
                poll_commercial_backend(&bound, &videos_dir, &rec.upstream_job_id)
            }
            ResolvedVideoBackend::Scnet { bridge, .. } => {
                scnet_video::poll_detailed(bridge, &videos_dir, &rec.upstream_job_id).map(|out| {
                    match out {
                        ScnetPollOutcome::Queued => MusePollOutcome::Queued,
                        ScnetPollOutcome::Running => MusePollOutcome::Running(None),
                        ScnetPollOutcome::Succeeded { path } => MusePollOutcome::Succeeded { path },
                        ScnetPollOutcome::DownloadFailed { error } => {
                            MusePollOutcome::DownloadFailed {
                                url: String::new(),
                                error,
                            }
                        }
                        ScnetPollOutcome::Failed(reason) => MusePollOutcome::Failed(reason),
                        ScnetPollOutcome::Cancelled => MusePollOutcome::Cancelled,
                    }
                })
            }
        };

        match poll_res {
            Ok(MusePollOutcome::Queued) => {
                rec.status = "pending".to_owned();
                rec.error = None;
                rec.updated_at = now;
                pending_count += 1;
            }
            Ok(MusePollOutcome::Running(prog)) => {
                rec.status = "running".to_owned();
                rec.progress = prog;
                rec.error = None;
                rec.updated_at = now;
                pending_count += 1;
            }
            Ok(MusePollOutcome::Succeeded { path }) => {
                if Path::new(&path).is_file() {
                    rec.status = "done".to_owned();
                    rec.file_path = Some(path);
                    rec.progress = Some(100);
                    rec.error = None;
                } else {
                    rec.status = "download_failed".to_owned();
                    rec.file_path = None;
                    rec.error = Some("上游已完成但本地视频文件未就绪，请点击重新下载。".to_owned());
                }
                rec.updated_at = now;
            }
            Ok(MusePollOutcome::DownloadFailed { error, .. }) => {
                rec.status = "download_failed".to_owned();
                rec.file_path = None;
                rec.error = Some(format!(
                    "成片下载失败（任务已在上游生成，可重试下载而无需重算）：{error}"
                ));
                rec.updated_at = now;
            }
            Ok(MusePollOutcome::Failed(reason)) => {
                rec.status = "failed".to_owned();
                rec.error = Some(reason);
                rec.updated_at = now;
            }
            Ok(MusePollOutcome::Cancelled) => {
                rec.status = "cancelled".to_owned();
                rec.cancel_state = Some("cancelled".to_owned());
                rec.error = None;
                rec.updated_at = now;
            }
            Err(err) => {
                if err.contains("HTTP 401") || err.contains("HTTP 403") {
                    rec.status = "reconcile_pending".to_owned();
                    rec.error = Some(format!("权限校验失败，暂无法查询上游状态：{err}"));
                } else {
                    rec.status = "reconcile_pending".to_owned();
                    rec.error = Some(format!(
                        "暂时无法查询上游状态（将稍后对账，请勿重复提交）：{err}"
                    ));
                }
                rec.updated_at = now;
                pending_count += 1;
            }
        }
        updates.insert(rec.local_job_id.clone(), rec);
    }

    // 写回视频任务账本
    update_video_ledger(root, |l| {
        for slot in &mut l.jobs {
            if let Some(updated) = updates.get(&slot.local_job_id) {
                *slot = updated.clone();
            }
        }
        Ok(())
    })?;

    // 严格按每个 rec.thread_id + rec.message_id + rec.media_id 回填 dialogues.json
    let mut changed = false;
    let threads = update_dialogue_store(root, |store| {
        for thread in &mut store.threads {
            let current_rev = thread.target_revision;
            let mut auto_target: Option<DialogueEditTarget> = None;

            for msg in &mut thread.messages {
                let mut touched_msg = false;
                for item in &mut msg.media {
                    if item.kind != "video" {
                        continue;
                    }
                    if let Some(rec) = updates.get(&item.id) {
                        if rec.thread_id != thread.id {
                            continue;
                        }
                        let prev_status = item.status.clone();
                        if item.status != rec.status {
                            item.status = rec.status.clone();
                            changed = true;
                            touched_msg = true;
                        }
                        if item.file_path != rec.file_path {
                            item.file_path = rec.file_path.clone();
                            changed = true;
                            touched_msg = true;
                        }
                        if item.progress != rec.progress {
                            item.progress = rec.progress;
                            changed = true;
                        }
                        if item.error != rec.error {
                            item.error = rec.error.clone();
                            changed = true;
                            touched_msg = true;
                        }
                        if item.cancel_state != rec.cancel_state {
                            item.cancel_state = rec.cancel_state.clone();
                            changed = true;
                        }
                        if rec.status == "done" {
                            item.file_missing = item
                                .file_path
                                .as_deref()
                                .map(|p| !Path::new(p).is_file())
                                .unwrap_or(true);
                            if prev_status != "done"
                                && !item.file_missing
                                && item.initiated_target_revision == current_rev
                            {
                                auto_target = Some(DialogueEditTarget {
                                    message_id: msg.id.clone(),
                                    media_id: item.id.clone(),
                                    kind: "video".to_owned(),
                                    index: item.index,
                                    label: format!("视频 v{}", item.batch_no.max(1)),
                                    file_path: item.file_path.clone(),
                                    revision: current_rev,
                                    updated_at: now,
                                });
                            }
                        }
                    }
                }
                if touched_msg {
                    let has_pending = msg
                        .media
                        .iter()
                        .any(|it| matches!(it.status.as_str(), "pending" | "running"));
                    let has_reconcile = msg.media.iter().any(|it| it.status == "reconcile_pending");
                    let has_done = msg.media.iter().any(|it| {
                        it.status == "done" && it.file_path.is_some() && !it.file_missing
                    });
                    let next_delivery = if has_pending {
                        "running"
                    } else if has_reconcile {
                        "reconcile_pending"
                    } else if has_done {
                        "artifact_saved"
                    } else {
                        "failed"
                    };
                    if msg.delivery_status.as_deref() != Some(next_delivery) {
                        msg.delivery_status = Some(next_delivery.to_owned());
                        changed = true;
                    }
                }
            }

            if let Some(next_tgt) = auto_target {
                if thread.target_revision == next_tgt.revision {
                    thread.active_edit_target = Some(next_tgt);
                    changed = true;
                }
            }
        }
        Ok(store.threads.clone())
    })?;

    Ok(json!({
        "changed": changed,
        "pendingCount": pending_count,
        "threads": threads,
    }))
}

/// 统一取消对话内的图片或视频任务，并诚实区分：
/// - `cancelled`（已取消）
/// - `cancel_requested`（已请求取消，等待上游落定）
/// - `unsupported`（当前视频服务不支持取消）
pub fn cancel_dialogue_media(
    app: &AppState,
    thread_id: &str,
    media_id: &str,
) -> Result<Value, String> {
    let root = app.data.root();
    let threads = crate::saios_store::dialogue_list(root).threads;
    let thread = threads
        .iter()
        .find(|t| t.id == thread_id)
        .ok_or_else(|| format!("THREAD_NOT_FOUND::找不到会话：{thread_id}"))?;

    let item = thread
        .messages
        .iter()
        .flat_map(|m| m.media.iter())
        .find(|it| it.id == media_id)
        .ok_or_else(|| "MEDIA_NOT_FOUND::当前会话中找不到该媒体任务。".to_owned())?
        .clone();

    if item.kind != "video" {
        crate::cancel_job_of(app, media_id)?;
        let synced = crate::dialogue_media::sync_dialogue_media(app, Some(thread_id))?;
        return Ok(json!({
            "cancelState": "cancelled",
            "message": "已取消生图任务",
            "threads": synced["threads"],
        }));
    }

    let Some(upstream_id) = item.upstream_job_id.as_deref() else {
        return Err("缺少上游视频任务 ID，无法发起取消。".to_owned());
    };
    let ledger = load_video_ledger(&video_ledger_path(root));
    let bound = if let Some(rec) = ledger
        .jobs
        .iter()
        .find(|j| j.local_job_id == media_id && j.thread_id == thread_id)
    {
        resolve_bound_backend(root, rec)?
    } else {
        crate::resolve_muse_video_config(root)
            .map(ResolvedVideoBackend::Muse)
            .ok_or_else(|| "还没有配置视频服务，无法联系上游取消任务。".to_owned())?
    };

    let outcome = match &bound {
        ResolvedVideoBackend::Muse(cfg) => muse_video::cancel(cfg, upstream_id)?,
        ResolvedVideoBackend::VolcengineSeedance { base_url, key, .. } => {
            let cfg = yz_story_video::providers::VolcengineSeedanceConfig {
                base_url: base_url.clone(),
                api_key: key.clone(),
            };
            match yz_story_video::providers::seedance_cancel(&cfg, upstream_id)? {
                yz_story_video::providers::VideoCancelOutcome::Cancelled => {
                    MuseVideoCancelOutcome::Cancelled
                }
                yz_story_video::providers::VideoCancelOutcome::Requested { .. } => {
                    MuseVideoCancelOutcome::CancelRequested
                }
                yz_story_video::providers::VideoCancelOutcome::Unsupported { note } => {
                    MuseVideoCancelOutcome::Unsupported(note)
                }
            }
        }
        ResolvedVideoBackend::SiliconFlowWan { .. } => {
            let yz_story_video::providers::VideoCancelOutcome::Unsupported { note } =
                yz_story_video::providers::siliconflow_cancel_unsupported()
            else {
                unreachable!()
            };
            MuseVideoCancelOutcome::Unsupported(note)
        }
        ResolvedVideoBackend::Scnet { bridge, .. } => {
            match scnet_video::cancel(bridge, upstream_id)? {
                ScnetCancelOutcome::Cancelled => MuseVideoCancelOutcome::Cancelled,
                ScnetCancelOutcome::Unsupported(reason) => {
                    MuseVideoCancelOutcome::Unsupported(reason)
                }
            }
        }
    };
    let (cancel_state, new_status, msg_text) = match outcome {
        MuseVideoCancelOutcome::Cancelled => {
            ("cancelled", Some("cancelled"), "已取消视频任务".to_owned())
        }
        MuseVideoCancelOutcome::CancelRequested => (
            "cancel_requested",
            None,
            "已向上游请求取消，等待上游确认。".to_owned(),
        ),
        MuseVideoCancelOutcome::Unsupported(reason) => ("unsupported", None, reason),
    };

    let _ = update_video_ledger(root, |ledger| {
        if let Some(rec) = ledger
            .jobs
            .iter_mut()
            .find(|j| j.local_job_id == media_id && j.thread_id == thread_id)
        {
            rec.cancel_state = Some(cancel_state.to_owned());
            if let Some(st) = new_status {
                rec.status = st.to_owned();
            }
            rec.updated_at = now_secs();
        }
        Ok(())
    });

    let updated_threads = update_dialogue_store(root, |store| {
        if let Some(t) = store.threads.iter_mut().find(|t| t.id == thread_id) {
            for m in &mut t.messages {
                for it in &mut m.media {
                    if it.id == media_id {
                        it.cancel_state = Some(cancel_state.to_owned());
                        if let Some(st) = new_status {
                            it.status = st.to_owned();
                            m.delivery_status = Some("cancelled".to_owned());
                        } else if cancel_state == "cancel_requested" {
                            m.delivery_status = Some("cancel_requested".to_owned());
                        }
                    }
                }
            }
        }
        Ok(store.threads.clone())
    })?;

    Ok(json!({
        "cancelState": cancel_state,
        "message": msg_text,
        "threads": updated_threads,
    }))
}

/// 当视频已在上游生成成功但下载失败或本地文件丢失时，沿用原 `upstream_job_id` 重新下载，绝不重发新任务。
pub fn retry_dialogue_video_download(
    root: &Path,
    thread_id: &str,
    media_id: &str,
) -> Result<Value, String> {
    let threads = crate::saios_store::dialogue_list(root).threads;
    let thread = threads
        .iter()
        .find(|t| t.id == thread_id)
        .ok_or_else(|| format!("THREAD_NOT_FOUND::找不到会话：{thread_id}"))?;
    let item = thread
        .messages
        .iter()
        .flat_map(|m| m.media.iter())
        .find(|it| it.id == media_id && it.kind == "video")
        .ok_or_else(|| "MEDIA_NOT_FOUND::当前会话中找不到该视频记录。".to_owned())?
        .clone();

    let Some(upstream_id) = item.upstream_job_id.as_deref() else {
        return Err("缺少上游视频任务 ID，无法断点重新下载。".to_owned());
    };
    let ledger = load_video_ledger(&video_ledger_path(root));
    let bound = if let Some(rec) = ledger
        .jobs
        .iter()
        .find(|j| j.local_job_id == media_id && j.thread_id == thread_id)
    {
        resolve_bound_backend(root, rec)?
    } else {
        crate::resolve_muse_video_config(root)
            .map(ResolvedVideoBackend::Muse)
            .ok_or_else(|| "还没有配置视频服务，无法重新下载成片。".to_owned())?
    };
    let videos_dir = root.join("videos");

    let poll_outcome = match &bound {
        ResolvedVideoBackend::Muse(cfg) => {
            muse_video::poll_detailed(cfg, &videos_dir, upstream_id)?
        }
        ResolvedVideoBackend::VolcengineSeedance { .. }
        | ResolvedVideoBackend::SiliconFlowWan { .. } => {
            poll_commercial_backend(&bound, &videos_dir, upstream_id)?
        }
        ResolvedVideoBackend::Scnet { bridge, .. } => {
            match scnet_video::poll_detailed(bridge, &videos_dir, upstream_id)? {
                ScnetPollOutcome::Queued => MusePollOutcome::Queued,
                ScnetPollOutcome::Running => MusePollOutcome::Running(None),
                ScnetPollOutcome::Succeeded { path } => MusePollOutcome::Succeeded { path },
                ScnetPollOutcome::DownloadFailed { error } => MusePollOutcome::DownloadFailed {
                    url: String::new(),
                    error,
                },
                ScnetPollOutcome::Failed(reason) => MusePollOutcome::Failed(reason),
                ScnetPollOutcome::Cancelled => MusePollOutcome::Cancelled,
            }
        }
    };

    match poll_outcome {
        MusePollOutcome::Succeeded { path } if Path::new(&path).is_file() => {
            let now = now_secs();
            let _ = update_video_ledger(root, |ledger| {
                if let Some(rec) = ledger
                    .jobs
                    .iter_mut()
                    .find(|j| j.local_job_id == media_id && j.thread_id == thread_id)
                {
                    rec.status = "done".to_owned();
                    rec.file_path = Some(path.clone());
                    rec.error = None;
                    rec.progress = Some(100);
                    rec.updated_at = now;
                }
                Ok(())
            });
            let updated_threads = update_dialogue_store(root, |store| {
                if let Some(t) = store.threads.iter_mut().find(|t| t.id == thread_id) {
                    for m in &mut t.messages {
                        for it in &mut m.media {
                            if it.id == media_id {
                                it.status = "done".to_owned();
                                it.file_path = Some(path.clone());
                                it.file_missing = false;
                                it.error = None;
                                it.progress = Some(100);
                                m.delivery_status = Some("artifact_saved".to_owned());
                            }
                        }
                    }
                }
                Ok(store.threads.clone())
            })?;
            Ok(json!({
                "ok": true,
                "status": "done",
                "filePath": path,
                "threads": updated_threads,
            }))
        }
        MusePollOutcome::DownloadFailed { error, .. } => Err(format!("重新下载成片失败：{error}")),
        MusePollOutcome::Failed(reason) => Err(format!("上游任务已失败：{reason}")),
        MusePollOutcome::Cancelled => Err("上游任务已取消，无成片可下载。".to_owned()),
        MusePollOutcome::Queued | MusePollOutcome::Running(_) => {
            Err("上游仍在生成中，尚未出片，请稍候自动同步。".to_owned())
        }
        MusePollOutcome::Succeeded { .. } => Err("下载后本地文件校验失败。".to_owned()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_video_durations_and_detects_unsupported_ratios() {
        assert_eq!(
            parse_requested_video_duration("把这张做成 5 秒视频，镜头慢慢推进", None),
            (5, true)
        );
        assert_eq!(
            parse_requested_video_duration("做成十秒竖屏短视频", None),
            (10, true)
        );
        assert_eq!(
            parse_requested_video_duration("做成 30 秒视频", None),
            (30, true)
        );
        assert_eq!(
            parse_requested_video_duration("让它动起来", None),
            (5, false)
        );
        assert_eq!(
            detect_unsupported_video_ratio("做成 21:9 电影宽屏视频", None).as_deref(),
            Some("21:9")
        );
        assert_eq!(
            detect_unsupported_video_ratio("做成 16:9 横屏视频", None),
            None
        );
    }

    #[test]
    fn video_followup_triggers_only_when_video_exists_and_skips_qa() {
        let mut thread = DialogueThread {
            id: "dlg-v".to_owned(),
            active_edit_target: Some(DialogueEditTarget {
                message_id: "msg-v1".to_owned(),
                media_id: "vid-1".to_owned(),
                kind: "video".to_owned(),
                index: 1,
                label: "视频 v1".to_owned(),
                file_path: Some("/tmp/v1.mp4".to_owned()),
                revision: 1,
                updated_at: 100,
            }),
            ..Default::default()
        };
        assert!(looks_like_video_followup("镜头再慢一点", &thread));
        assert!(looks_like_video_followup("换成拉远镜头", &thread));
        assert!(!looks_like_video_followup("慢镜头是什么原理？", &thread));

        thread.active_edit_target = None;
        assert!(!looks_like_video_followup("再暖一点", &thread));
    }

    #[test]
    fn infers_scnet_protocols_from_natural_language_and_model_names() {
        assert_eq!(
            infer_scnet_protocol_from_text_or_model("用 Wan2.2 把这张图做成视频"),
            Some(PROTOCOL_SCNET_WAN22)
        );
        assert_eq!(
            infer_scnet_protocol_from_text_or_model("用 Cosmos3 试验让蒸汽上升"),
            Some(PROTOCOL_SCNET_COSMOS3)
        );
        assert_eq!(
            infer_scnet_protocol_from_text_or_model("svd-xt"),
            Some(PROTOCOL_SCNET_SVD)
        );
        assert_eq!(
            infer_scnet_protocol_from_text_or_model("把这张图做成 5 秒视频"),
            None
        );
    }

    #[test]
    fn switching_default_video_provider_never_polls_wrong_upstream() {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        use std::sync::Arc;
        use std::sync::atomic::{AtomicUsize, Ordering};

        let dir =
            std::env::temp_dir().join(format!("yc-vid-bind-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();

        let hits_a = Arc::new(AtomicUsize::new(0));
        let hits_b = Arc::new(AtomicUsize::new(0));
        let listener_a = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr_a = listener_a.local_addr().unwrap();
        let listener_b = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr_b = listener_b.local_addr().unwrap();
        let _ = listener_b.set_nonblocking(true);

        let hits_a_srv = hits_a.clone();
        let srv_a = std::thread::spawn(move || {
            let (mut stream, _) = listener_a.accept().unwrap();
            hits_a_srv.fetch_add(1, Ordering::SeqCst);
            let mut buf = [0u8; 4096];
            let _ = stream.read(&mut buf);
            let body = r#"{"id":"job_from_a","status":"running","progress":42}"#;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(resp.as_bytes());
        });

        let id_a = format!("vid-bind-a-{}", uuid::Uuid::new_v4().simple());
        let id_b = format!("vid-bind-b-{}", uuid::Uuid::new_v4().simple());
        crate::models::save(
            &dir,
            Some(id_a.clone()),
            "视频服务 A".to_owned(),
            format!("http://{addr_a}/v1"),
            "model-a-pro".to_owned(),
            String::new(),
            "video".to_owned(),
            Some("sk-video-a".to_owned()),
            false,
            None,
        )
        .unwrap();
        crate::models::save(
            &dir,
            Some(id_b.clone()),
            "视频服务 B".to_owned(),
            format!("http://{addr_b}/v1"),
            "model-b-fast".to_owned(),
            String::new(),
            "video".to_owned(),
            Some("sk-video-b".to_owned()),
            false,
            None,
        )
        .unwrap();
        // 任务提交后，用户将默认视频服务切换到了 B
        crate::models::set_video_provider(&dir, &id_b).unwrap();

        let rec = DialogueVideoJobRecord {
            local_job_id: "vid-1".to_owned(),
            upstream_job_id: "job_from_a".to_owned(),
            thread_id: "dlg-1".to_owned(),
            message_id: "msg-1".to_owned(),
            media_id: "vid-1".to_owned(),
            source_image_path: "frame.png".to_owned(),
            source_label: None,
            source_message_id: None,
            source_media_id: None,
            prompt: "test".to_owned(),
            duration_secs: 5,
            ratio: "16:9".to_owned(),
            landscape: true,
            provider_label: "视频服务 A".to_owned(),
            provider_id: Some(id_a.clone()),
            protocol: PROTOCOL_MUSE.to_owned(),
            model: Some("model-a-pro".to_owned()),
            provider_base_url: Some(format!("http://{addr_a}/v1")),
            generation_mode: "i2v".to_owned(),
            status: "pending".to_owned(),
            file_path: None,
            progress: None,
            error: None,
            cancel_state: None,
            initiated_target_revision: 0,
            batch_no: 1,
            idempotency_key: None,
            created_at: 1,
            updated_at: 1,
        };
        update_video_ledger(&dir, |l| {
            l.jobs.push(rec);
            Ok(())
        })
        .unwrap();

        // 轮询必须继续命中 A，且 B 收到 0 次请求
        let res = sync_dialogue_videos(&dir, Some("dlg-1")).unwrap();
        assert_eq!(res["pendingCount"], 1);
        srv_a.join().unwrap();
        if listener_b.accept().is_ok() {
            hits_b.fetch_add(1, Ordering::SeqCst);
        }
        assert_eq!(
            hits_a.load(Ordering::SeqCst),
            1,
            "旧任务必须继续轮询原服务 A"
        );
        assert_eq!(
            hits_b.load(Ordering::SeqCst),
            0,
            "切换后的新默认服务 B 绝不能收到旧任务轮询"
        );

        // 删除服务 A 后，轮询应诚实进入 reconcile_pending，绝不回退查服务 B
        crate::models::delete(&dir, &id_a).unwrap();
        let _ = sync_dialogue_videos(&dir, Some("dlg-1")).unwrap();
        let ledger = load_video_ledger(&video_ledger_path(&dir));
        assert_eq!(ledger.jobs[0].status, "reconcile_pending");
        assert!(
            ledger.jobs[0]
                .error
                .as_deref()
                .unwrap_or("")
                .contains("避免误查"),
            "unexpected error: {:?}",
            ledger.jobs[0].error
        );

        let _ = crate::models::delete(&dir, &id_b);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
