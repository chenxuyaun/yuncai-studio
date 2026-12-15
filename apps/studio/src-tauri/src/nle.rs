//! 云章「多轨 NLE 智能视频剪辑引擎」（P0）。
//!
//! 能力边界：
//! - **多素材混剪与精准合成（`nle_render`）**：支持多段视频 + 图片混合入轨、片段级入出点裁剪、
//!   倍速（0.5x–2.0x）、独立跨镜转场（`xfade` + `acrossfade` / `concat`）、强制恒定帧率
//!   （`-vsync cfr`）与 48kHz 统一采样率防音画漂移、独立口播轨（A1）+ BGM 轨（A2）
//!   基于 `sidechaincompress` 的口播自动压低（Ducking），以及支持词级 `\k` 高亮的样式化 `.ass` 字幕烧录；
//! - **片段缩略条提取（`nle_extract_clip_thumbs`）**：按内容指纹缓存抽帧 JPEG 条带供时间线展示；
//! - **精准配音 + 字幕生成（`nle_narrate_tts`）**：优先用 `edge-tts --write-subtitles` 直出毫秒级原生 VTT，
//!   或调已配置语音服务 + STT 反向对齐；
//! - **多模态高光挑镜（`nle_vision_highlight_scan`）**：抽关键帧交给已配置视觉模型（VLM）打分与标注高光区间，
//!   未配 VLM 时透明降级为镜头切点/均匀采样分段。

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use yz_kernel::UserData;

use crate::autocut::{ffprobe_path, probe_media};
use crate::dsh_bridge::{chat_complete_v2_blocking_with_images_and_tier, ChatMessageInput};
use crate::video_tools::{self, ffmpeg_path};
use crate::voice::{
    resolve_config, speak_blocking, speak_edge_tts_with_subtitles_blocking,
    transcribe_segments_blocking, VoiceWord,
};

const NLE_RENDER_TIMEOUT: Duration = Duration::from_secs(600);
const MAX_NLE_CLIPS: usize = 120;
const MAX_NLE_SECONDS: f64 = 1800.0;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NleClipThumbsResult {
    pub source_path: String,
    pub duration_sec: f64,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub has_audio: bool,
    pub thumbs: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NleNarrateCue {
    pub start: f64,
    pub end: f64,
    pub text: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub words: Vec<VoiceWord>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NleNarrateResult {
    pub audio_path: String,
    pub duration_sec: f64,
    pub cues: Vec<NleNarrateCue>,
    pub estimated_timing: bool,
    pub engine: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleVisionScanRequest {
    pub source_paths: Vec<String>,
    #[serde(default)]
    pub goal: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NleHighlightCandidate {
    pub source_path: String,
    pub in_sec: f64,
    pub out_sec: f64,
    pub label: String,
    pub score: f64,
    pub summary: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NleVisionScanResponse {
    pub source: String,
    pub model: Option<String>,
    pub highlights: Vec<NleHighlightCandidate>,
    pub note: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleSmartCutScanRequest {
    pub source_paths: Vec<String>,
    #[serde(default)]
    pub goal: String,
    #[serde(default = "default_true")]
    pub use_vlm: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleFocalPoint {
    pub x: f64,
    pub y: f64,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NleShotSegment {
    pub source_path: String,
    pub in_sec: f64,
    pub out_sec: f64,
    pub duration_sec: f64,
    pub score: f64,
    /// "calm" | "medium" | "intense"
    pub energy: String,
    pub label: String,
    pub summary: String,
    pub thumb_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_work: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(default)]
    pub score_source: String,
    /// 景别："WS" | "MS" | "CU" | "ECU"（仅来自 VLM 或调用方显式标注，禁止规则猜测伪造）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shot_scale: Option<String>,
    /// 主体视觉焦点（0..1 归一化坐标，来自缩略图像素梯度显著性或 VLM 校准）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub focal_point: Option<NleFocalPoint>,
    /// 镜头运动趋势："left" | "right" | "push" | "pull" | "static"（来自 VLM 或显式标注）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub motion_direction: Option<String>,
    /// 缩略图平均感知亮度（0.0–1.0，来自像素实测）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avg_luma: Option<f64>,
    /// 叙事/季节阶段："opening" | "rising" | "climax" | "ending"（来自 VLM 对照创作目标的真实判定）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phase: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NleSmartCutScanResponse {
    /// "vision+jev" | "vision" | "jev+scene_detect" | "scene_detect"
    pub source: String,
    pub model: Option<String>,
    pub jev_used: bool,
    pub shots: Vec<NleShotSegment>,
    pub note: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleVideoClipInput {
    pub source_path: String,
    /// "video" | "image"
    #[serde(default = "default_media_type")]
    pub media_type: String,
    pub source_start: f64,
    pub source_end: f64,
    #[serde(default = "default_one")]
    pub speed: f64,
    #[serde(default = "default_one")]
    pub volume: f64,
    /// "cover" | "contain" | "blur_fill"
    #[serde(default = "default_cover")]
    pub fit: String,
    #[serde(default)]
    pub scale: Option<f64>,
    #[serde(default)]
    pub offset_x: Option<f64>,
    #[serde(default)]
    pub offset_y: Option<f64>,
    /// 静态图运镜："none" | "zoom_in" | "zoom_out" | "pan_left" | "pan_right"
    #[serde(default)]
    pub motion_preset: Option<String>,
    /// 转场至下一片段："none" | "fade" | "slide" | "up" | "zoom" | "wipe" | "dissolve" | "flash"
    #[serde(default = "default_none")]
    pub transition_after: String,
    #[serde(default = "default_trans_dur")]
    pub transition_duration: f64,
    #[serde(default)]
    pub color_preset: Option<String>,
    #[serde(default)]
    pub brightness: Option<f64>,
    #[serde(default)]
    pub contrast: Option<f64>,
    #[serde(default)]
    pub saturation: Option<f64>,
    /// 同屏炫技分屏模式："none" | "split_tb" | "split_tb_merge" | "split_lr" | "diag_slash" | "triptych_3"
    #[serde(default)]
    pub split_mode: Option<String>,
    #[serde(default)]
    pub companion_source_path: Option<String>,
    #[serde(default)]
    pub companion_source_start: Option<f64>,
    #[serde(default)]
    pub companion_source_end: Option<f64>,
    #[serde(default)]
    pub companion_color_preset: Option<String>,
    #[serde(default)]
    pub third_source_path: Option<String>,
    #[serde(default)]
    pub third_source_start: Option<f64>,
    #[serde(default)]
    pub third_source_end: Option<f64>,
    #[serde(default)]
    pub third_color_preset: Option<String>,
    /// 节拍冲击动效："none" | "zoom_punch" | "rgb_punch" | "cinema_open"
    #[serde(default)]
    pub impact_fx: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleOverlayInput {
    #[serde(default)]
    pub source_path: String,
    /// "image" | "video" | "text"
    #[serde(default = "default_image")]
    pub media_type: String,
    pub timeline_start: f64,
    pub duration_sec: f64,
    #[serde(default = "default_half")]
    pub x: f64,
    #[serde(default = "default_half")]
    pub y: f64,
    #[serde(default = "default_overlay_scale")]
    pub scale: f64,
    #[serde(default = "default_one")]
    pub opacity: f64,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub text_style: Option<String>,
    #[serde(default)]
    pub text_color: Option<String>,
    #[serde(default)]
    pub bg_color: Option<String>,
    #[serde(default)]
    pub font_size: Option<f64>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleAudioClipInput {
    pub source_path: String,
    pub timeline_start: f64,
    pub source_start: f64,
    pub source_end: f64,
    #[serde(default = "default_one")]
    pub volume: f64,
    #[serde(default)]
    pub fade_in: f64,
    #[serde(default)]
    pub fade_out: f64,
    #[serde(default = "default_true")]
    pub duck_on_speech: bool,
    /// "music" | "sfx" | "voiceover"；仅非 sfx 的音乐轨受 silence_drop_ranges 抽真空压低
    #[serde(default)]
    pub role: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleSubtitleCueInput {
    pub start: f64,
    pub end: f64,
    pub text: String,
    #[serde(default)]
    pub speaker: Option<String>,
    #[serde(default)]
    pub words: Vec<VoiceWord>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleTimeRangeInput {
    pub start_sec: f64,
    pub end_sec: f64,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleRenderRequest {
    pub clips: Vec<NleVideoClipInput>,
    #[serde(default)]
    pub subtitles: Vec<NleSubtitleCueInput>,
    /// "none" | "sidecar" | "burn"
    #[serde(default = "default_burn")]
    pub subtitle_mode: String,
    /// "douyin" | "xhs" | "cinema" | "classic"
    #[serde(default = "default_douyin")]
    pub subtitle_preset: String,
    #[serde(default)]
    pub voiceover_clips: Vec<NleAudioClipInput>,
    #[serde(default)]
    pub bgm_clips: Vec<NleAudioClipInput>,
    #[serde(default)]
    pub overlays: Vec<NleOverlayInput>,
    /// "source" | "16:9" | "9:16" | "1:1"
    #[serde(default = "default_ratio")]
    pub ratio: String,
    #[serde(default)]
    pub fps: Option<u32>,
    #[serde(default)]
    pub output_name: Option<String>,
    #[serde(default)]
    pub target_duration_sec: Option<f64>,
    #[serde(default)]
    pub protected_voiceover_end_sec: Option<f64>,
    #[serde(default)]
    pub allow_draft: bool,
    #[serde(default)]
    pub exempt_static_ranges: Vec<NleTimeRangeInput>,
    /// Drop 前抽真空区间（对非 SFX 的 BGM 音乐轨压低至 -28dB / 0.04，凸显 J-Cut Riser）
    #[serde(default)]
    pub silence_drop_ranges: Vec<NleTimeRangeInput>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NleRenderResult {
    pub output_path: String,
    pub subtitle_path: Option<String>,
    pub file_size: u64,
    pub expected_duration_sec: f64,
    pub actual_duration_sec: f64,
    pub width: u32,
    pub height: u32,
    pub verified: bool,
    pub warnings: Vec<String>,
    #[serde(default)]
    pub output_hash: Option<String>,
    #[serde(default)]
    pub blocking_defects: Vec<String>,
    #[serde(default)]
    pub decode_ok: bool,
    #[serde(default)]
    pub has_audio: bool,
    #[serde(default)]
    pub video_duration_sec: Option<f64>,
    #[serde(default)]
    pub audio_duration_sec: Option<f64>,
    #[serde(default)]
    pub checkup_summary: Option<serde_json::Value>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleReviewVideoRequest {
    pub output_path: String,
    #[serde(default)]
    pub goal: String,
    #[serde(default)]
    pub clip_summaries: Vec<String>,
    #[serde(default)]
    pub max_frames: Option<usize>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NleReviewFinding {
    pub severity: String,
    pub title: String,
    pub detail: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time_sec: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fix_prompt: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NleReviewVideoResponse {
    /// "vision" | "unavailable"
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    pub inspected_frames: Vec<String>,
    pub timestamps_sec: Vec<f64>,
    pub findings: Vec<NleReviewFinding>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

fn default_media_type() -> String {
    "video".to_owned()
}
fn default_image() -> String {
    "image".to_owned()
}
fn default_half() -> f64 {
    0.5
}
fn default_overlay_scale() -> f64 {
    0.32
}
fn default_one() -> f64 {
    1.0
}
fn default_cover() -> String {
    "cover".to_owned()
}
fn default_none() -> String {
    "none".to_owned()
}
fn default_trans_dur() -> f64 {
    0.5
}
fn default_true() -> bool {
    true
}
fn default_burn() -> String {
    "burn".to_owned()
}
fn default_douyin() -> String {
    "douyin".to_owned()
}
fn default_ratio() -> String {
    "16:9".to_owned()
}

fn is_image_ext(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ext| {
            matches!(
                ext.to_ascii_lowercase().as_str(),
                "png" | "jpg" | "jpeg" | "webp" | "bmp"
            )
        })
}

fn has_image_motion(clip: &NleVideoClipInput) -> bool {
    clip.media_type == "image"
        && matches!(
            clip.motion_preset.as_deref(),
            Some("zoom_in" | "zoom_out" | "pan_left" | "pan_right")
        )
}

fn has_split_companion(clip: &NleVideoClipInput) -> bool {
    clip.media_type != "image"
        && matches!(
            clip.split_mode.as_deref(),
            Some("split_tb" | "split_tb_merge" | "split_lr" | "diag_slash" | "triptych_3")
        )
        && clip
            .companion_source_path
            .as_deref()
            .map(str::trim)
            .is_some_and(|s| !s.is_empty())
}

fn has_third_split_clip(clip: &NleVideoClipInput) -> bool {
    has_split_companion(clip)
        && clip.split_mode.as_deref() == Some("triptych_3")
        && clip
            .third_source_path
            .as_deref()
            .map(str::trim)
            .is_some_and(|s| !s.is_empty())
}

fn apply_clip_impact_fx(
    in_tag: &str,
    idx: usize,
    clip: &NleVideoClipInput,
    out_dur: f64,
    width: u32,
    height: u32,
    fps: u32,
    parts: &mut Vec<String>,
) {
    match clip.impact_fx.as_deref().unwrap_or("none") {
        "zoom_punch" => {
            parts.push(format!(
                "{in_tag}scale=w='trunc(({width}*(1+0.16*pow(1-min(1,t/0.26),3)))/2)*2':h='trunc(({height}*(1+0.16*pow(1-min(1,t/0.26),3)))/2)*2':eval=frame:flags=lanczos,crop={width}:{height},setsar=1,settb=1/90000,format=yuv420p[v{idx}]"
            ));
        }
        "rgb_punch" => {
            parts.push(format!(
                "{in_tag}scale=w='trunc(({width}*(1+0.16*pow(1-min(1,t/0.26),3)))/2)*2':h='trunc(({height}*(1+0.16*pow(1-min(1,t/0.26),3)))/2)*2':eval=frame:flags=lanczos,crop={width}:{height},rgbashift=rh=11:bh=-11:enable='lt(t,0.18)',setsar=1,settb=1/90000,format=yuv420p[v{idx}]"
            ));
        }
        "cinema_open" => {
            let bar_h = ((height as f64 * 0.15).round() as u32) & !1;
            let open_start = (out_dur * 0.36).clamp(0.5, 1.2);
            let open_dur = 0.42;
            let bot_y0 = height.saturating_sub(bar_h);
            parts.push(format!(
                "color=c=#050608:s={width}x{bar_h}:r={fps}:d={out_dur:.3},split=2[cbt{idx}][cbb{idx}]"
            ));
            parts.push(format!(
                "{in_tag}[cbt{idx}]overlay=x=0:y='if(lt(t,{open_start:.3}),0,-{bar_h}*pow(min(1,(t-{open_start:.3})/{open_dur:.3}),2))'[cin1_{idx}]"
            ));
            parts.push(format!(
                "[cin1_{idx}][cbb{idx}]overlay=x=0:y='if(lt(t,{open_start:.3}),{bot_y0},{bot_y0}+{bar_h}*pow(min(1,(t-{open_start:.3})/{open_dur:.3}),2))',setsar=1,settb=1/90000,format=yuv420p[v{idx}]"
            ));
        }
        _ => {
            parts.push(format!("{in_tag}settb=1/90000,format=yuv420p[v{idx}]"));
        }
    }
}

pub fn nle_xfade_name(transition: &str) -> Option<&'static str> {
    match transition.trim() {
        "fade" => Some("fade"),
        "slide" => Some("slideleft"),
        "smooth" => Some("smoothleft"),
        "up" => Some("slideup"),
        "zoom" => Some("zoomin"),
        "wipe" => Some("wipeleft"),
        "dissolve" => Some("dissolve"),
        "flash" => Some("fadewhite"),
        "diag_tl" => Some("diagtl"),
        "diag_tr" => Some("diagtr"),
        "diag_bl" => Some("diagbl"),
        "diag_br" => Some("diagbr"),
        "split_v" => Some("vertclose"),
        "split_h" => Some("horzopen"),
        "slice" => Some("hlslice"),
        "squeeze" => Some("squeezeh"),
        _ => None,
    }
}

fn run_hidden_cmd(program: &Path) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    cmd
}

/// 追加 NLE 运行与渲染结构化日志到 `<dataRoot>/nle.log`（用于快速排查破图、配音或 FFmpeg 异常）。
pub fn append_nle_log(root: &Path, level: &str, op: &str, msg: &str) {
    use std::io::Write;
    let log_path = root.join("nle.log");
    if let Ok(meta) = std::fs::metadata(&log_path) {
        if meta.len() > 2 * 1024 * 1024 {
            let _ = std::fs::rename(&log_path, root.join("nle.log.old"));
        }
    }
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&log_path) {
        let single_line = msg.replace(['\r', '\n'], " ");
        let _ = writeln!(f, "[{ts}] [{level}] [{op}] {single_line}");
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NleBgmPresetResult {
    pub source_path: String,
    pub duration_sec: f64,
    pub label: String,
    pub waveform_peaks: Vec<f32>,
}

/// 通过 FFmpeg 解码单声道 4kHz PCM 快速提取波形振幅包络（带内容指纹磁盘缓存）。
pub fn extract_audio_peaks(
    root: &Path,
    source_path: &str,
    samples: Option<usize>,
) -> Result<Vec<f32>, String> {
    let p = Path::new(source_path.trim());
    if !p.is_file() {
        return Err(format!("找不到音频文件：{}", p.display()));
    }
    let count = samples.unwrap_or(96).clamp(24, 240);
    let meta = std::fs::metadata(p).map_err(|e| format!("读取音频文件信息失败：{e}"))?;
    let mut hasher = Sha256::new();
    hasher.update(source_path.trim().as_bytes());
    hasher.update(meta.len().to_le_bytes());
    let key = format!("{:x}", hasher.finalize());
    let cache_dir = root.join("thumbs").join("nle");
    std::fs::create_dir_all(&cache_dir).map_err(|e| format!("建波形缓存目录失败：{e}"))?;
    let cache_file = cache_dir.join(format!("{}-peaks-{count}.json", &key[..16]));
    if cache_file.is_file() {
        if let Ok(raw) = std::fs::read_to_string(&cache_file) {
            if let Ok(parsed) = serde_json::from_str::<Vec<f32>>(&raw) {
                if !parsed.is_empty() {
                    return Ok(parsed);
                }
            }
        }
    }

    let ffmpeg = ffmpeg_path()?;
    let output = run_hidden_cmd(&ffmpeg)
        .args(["-v", "error", "-i"])
        .arg(p)
        .args(["-vn", "-ac", "1", "-ar", "4000", "-f", "s16le", "pipe:1"])
        .output()
        .map_err(|e| format!("提取音频波形失败：{e}"))?;
    if !output.status.success() || output.stdout.len() < 4 {
        return Ok(vec![0.35; count]);
    }

    let sample_count = output.stdout.len() / 2;
    let bucket_len = (sample_count / count).max(1);
    let mut raw_peaks = Vec::with_capacity(count);
    for idx in 0..count {
        let start = idx * bucket_len;
        if start >= sample_count {
            raw_peaks.push(0.0);
            continue;
        }
        let end = ((idx + 1) * bucket_len).min(sample_count);
        let mut max_abs = 0i32;
        for s_i in start..end {
            let b0 = output.stdout[s_i * 2];
            let b1 = output.stdout[s_i * 2 + 1];
            let v = i16::from_le_bytes([b0, b1]) as i32;
            max_abs = max_abs.max(v.abs());
        }
        raw_peaks.push(max_abs as f32 / 32768.0);
    }

    let global_max = raw_peaks.iter().copied().fold(0.001f32, f32::max);
    let normalized: Vec<f32> = raw_peaks
        .into_iter()
        .map(|v| {
            let n = (v / global_max).clamp(0.08, 1.0);
            (n * 1000.0).round() / 1000.0
        })
        .collect();

    if let Ok(json) = serde_json::to_string(&normalized) {
        let _ = std::fs::write(&cache_file, json);
    }
    Ok(normalized)
}

/// 生成内置免版权氛围配乐与转场短音效 SFX MP3 到 `<dataRoot>/music-exports/`。
pub fn generate_bgm_preset(
    root: &Path,
    preset: &str,
    duration_sec: Option<f64>,
) -> Result<NleBgmPresetResult, String> {
    let clean_preset = preset.trim();
    let is_sfx = clean_preset.starts_with("sfx_");
    let dur = duration_sec
        .unwrap_or(if is_sfx { 0.9 } else { 24.0 })
        .clamp(if is_sfx { 0.4 } else { 6.0 }, 120.0);
    let dur_tag = if is_sfx {
        format!("{}ms", (dur * 1000.0).round() as u32)
    } else {
        format!("{}s", dur.round() as u32)
    };
    let (code, label, filter_src) = match clean_preset {
        "sfx_whoosh" => (
            "sfx_whoosh",
            "嗖 · 切镜音效",
            format!(
                "anoisesrc=d={dur:.2}:c=pink:a=0.45,lowpass=f=1800,highpass=f=240,afade=t=in:d=0.16,afade=t=out:st={:.2}:d={:.2}",
                (dur * 0.35).max(0.1),
                (dur * 0.65).max(0.15)
            ),
        ),
        "sfx_pop" => (
            "sfx_pop",
            "气泡弹窗音效",
            format!(
                "aevalsrc=0.48*sin(2*PI*(520+900*t)*t)*exp(-14*t):s=44100:d={dur:.2},lowpass=f=3600"
            ),
        ),
        "sfx_ding" => (
            "sfx_ding",
            "清脆提示音",
            format!(
                "aevalsrc=(0.35*sin(2*PI*1046.5*t)+0.18*sin(2*PI*2093*t))*exp(-4.2*t):s=44100:d={dur:.2}"
            ),
        ),
        "sfx_boom" => (
            "sfx_boom",
            "低音转场重击",
            format!(
                "aevalsrc=0.55*sin(2*PI*(140-75*min(t\\,0.6))*t)*exp(-3.0*t):s=44100:d={dur:.2},lowpass=f=260"
            ),
        ),
        "rain_ambient" => (
            "rain_ambient",
            "雨夜柔和白噪",
            format!(
                "anoisesrc=d={dur:.2}:c=pink:a=0.11,lowpass=f=680,highpass=f=110,afade=t=in:d=1.0,afade=t=out:st={:.2}:d=1.5",
                (dur - 1.5).max(1.0)
            ),
        ),
        "tense_pad" => (
            "tense_pad",
            "深沉大提琴氛围",
            format!(
                "sine=frequency=110:sample_rate=44100:duration={dur:.2},asetpts=PTS-STARTPTS,lowpass=f=280,tremolo=f=1.6:d=0.35,afade=t=in:d=1.0,afade=t=out:st={:.2}:d=1.5",
                (dur - 1.5).max(1.0)
            ),
        ),
        "lofi_pulse" => (
            "lofi_pulse",
            "轻快四和弦律动（合成预览，建议替换为真实歌曲）",
            format!(
                "aevalsrc=(\
                0.24*sin(2*PI*if(lt(mod(t\\,8.0)\\,2.0)\\,130.81\\,if(lt(mod(t\\,8.0)\\,4.0)\\,98.00\\,if(lt(mod(t\\,8.0)\\,6.0)\\,110.00\\,87.31)))*t)*exp(-4.5*mod(t\\,0.50))\
                +0.16*sin(2*PI*if(lt(mod(t\\,8.0)\\,2.0)\\,329.63\\,if(lt(mod(t\\,8.0)\\,4.0)\\,293.66\\,if(lt(mod(t\\,8.0)\\,6.0)\\,329.63\\,261.63)))*t)*exp(-6.0*mod(t\\,0.50))\
                +0.12*sin(2*PI*if(lt(mod(t\\,2.0)\\,0.5)\\,523.25\\,if(lt(mod(t\\,2.0)\\,1.0)\\,659.25\\,if(lt(mod(t\\,2.0)\\,1.5)\\,783.99\\,659.25)))*t)*exp(-7.5*mod(t\\,0.50))\
                +0.28*sin(2*PI*(110-72*min(mod(t\\,0.50)\\,0.11)/0.11)*mod(t\\,0.50))*exp(-18*mod(t\\,0.50))*gte(t\\,2.0)\
                )*(0.55+0.45*between(t\\,6.0\\,{:.2})):s=44100:d={dur:.2},lowpass=f=4200,afade=t=in:d=0.4,afade=t=out:st={:.2}:d=1.0",
                (dur - 2.0).max(6.5),
                (dur - 1.0).max(0.8)
            ),
        ),
        "flash_groove" => (
            "flash_groove",
            "日漫快闪 124BPM 节拍骨架（合成预览，建议替换为真实歌曲）",
            format!(
                "aevalsrc=(\
                0.26*sin(2*PI*if(lt(mod(t\\,7.74)\\,1.935)\\,130.81\\,if(lt(mod(t\\,7.74)\\,3.87)\\,98.00\\,if(lt(mod(t\\,7.74)\\,5.805)\\,110.00\\,87.31)))*t)*exp(-3.8*mod(t\\,0.968))\
                +0.18*(sin(2*PI*if(lt(mod(t\\,7.74)\\,1.935)\\,392.00\\,if(lt(mod(t\\,7.74)\\,3.87)\\,392.00\\,if(lt(mod(t\\,7.74)\\,5.805)\\,440.00\\,349.23)))*t)+0.35*sin(4*PI*if(lt(mod(t\\,7.74)\\,1.935)\\,392.00\\,if(lt(mod(t\\,7.74)\\,3.87)\\,392.00\\,if(lt(mod(t\\,7.74)\\,5.805)\\,440.00\\,349.23)))*t))*exp(-6.5*mod(t\\,0.484))\
                +0.15*sin(2*PI*if(lt(mod(t\\,1.935)\\,0.484)\\,523.25\\,if(lt(mod(t\\,1.935)\\,0.968)\\,659.25\\,if(lt(mod(t\\,1.935)\\,1.452)\\,783.99\\,1046.50)))*t)*exp(-8.0*mod(t\\,0.484))*gte(t\\,3.87)\
                +0.36*sin(2*PI*(120-80*min(mod(t\\,0.484)\\,0.10)/0.10)*mod(t\\,0.484))*exp(-17*mod(t\\,0.484))*gte(t\\,5.80)\
                )*(0.48+0.52*between(t\\,7.74\\,{:.2})):s=44100:d={dur:.2},lowpass=f=5600,afade=t=in:d=0.35,afade=t=out:st={:.2}:d=0.9",
                (dur - 2.4).max(8.0),
                (dur - 0.9).max(0.8)
            ),
        ),
        _ => (
            "warm_piano",
            "暖调钢琴和弦分解预览（合成，建议替换为真实歌曲）",
            format!(
                "aevalsrc=(\
                0.22*sin(2*PI*if(lt(mod(t\\,9.6)\\,2.4)\\,130.81\\,if(lt(mod(t\\,9.6)\\,4.8)\\,98.00\\,if(lt(mod(t\\,9.6)\\,7.2)\\,110.00\\,87.31)))*t)*exp(-2.2*mod(t\\,2.4))\
                +0.16*(sin(2*PI*if(lt(mod(t\\,9.6)\\,2.4)\\,261.63\\,if(lt(mod(t\\,9.6)\\,4.8)\\,246.94\\,if(lt(mod(t\\,9.6)\\,7.2)\\,220.00\\,174.61)))*t)+0.28*sin(4*PI*if(lt(mod(t\\,9.6)\\,2.4)\\,261.63\\,if(lt(mod(t\\,9.6)\\,4.8)\\,246.94\\,if(lt(mod(t\\,9.6)\\,7.2)\\,220.00\\,174.61)))*t))*exp(-3.4*mod(t\\,1.2))\
                +0.14*(sin(2*PI*if(lt(mod(t\\,2.4)\\,0.6)\\,523.25\\,if(lt(mod(t\\,2.4)\\,1.2)\\,659.25\\,if(lt(mod(t\\,2.4)\\,1.8)\\,783.99\\,659.25)))*t)+0.22*sin(4*PI*if(lt(mod(t\\,2.4)\\,0.6)\\,523.25\\,if(lt(mod(t\\,2.4)\\,1.2)\\,659.25\\,if(lt(mod(t\\,2.4)\\,1.8)\\,783.99\\,659.25)))*t))*exp(-5.0*mod(t\\,0.60))\
                )*(0.62+0.38*between(t\\,4.8\\,{:.2})):s=44100:d={dur:.2},lowpass=f=3200,afade=t=in:d=0.6,afade=t=out:st={:.2}:d=1.2",
                (dur - 2.4).max(5.0),
                (dur - 1.2).max(0.8)
            ),
        ),
    };

    let dir = root.join("music-exports");
    std::fs::create_dir_all(&dir).map_err(|e| format!("建配乐输出目录失败：{e}"))?;
    let out_mp3 = dir.join(format!("nle-bgm-{code}-v2-{dur_tag}.mp3"));
    if !out_mp3.is_file() {
        let ffmpeg = ffmpeg_path()?;
        let st = run_hidden_cmd(&ffmpeg)
            .args([
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                &filter_src,
                "-ac",
                "2",
                "-ar",
                "48000",
                "-c:a",
                "libmp3lame",
                "-b:a",
                "192k",
            ])
            .arg(&out_mp3)
            .status()
            .map_err(|e| format!("生成氛围配乐失败：{e}"))?;
        if !st.success() {
            return Err("FFmpeg 合成内置氛围配乐失败".to_owned());
        }
        append_nle_log(
            root,
            "INFO",
            "generate_bgm",
            &format!("preset={code} dur={dur:.1}s path={}", out_mp3.display()),
        );
    }

    let source_path = out_mp3.to_string_lossy().to_string();
    let waveform_peaks = extract_audio_peaks(root, &source_path, Some(96)).unwrap_or_default();
    Ok(NleBgmPresetResult {
        source_path,
        duration_sec: dur,
        label: label.to_owned(),
        waveform_peaks,
    })
}

/// 提取时间线片段缩略图带（按指纹缓存到 `<dataRoot>/thumbs/nle/<fp>/`）。
pub fn extract_clip_thumbs(
    root: &Path,
    source_path: &str,
    count: Option<usize>,
) -> Result<NleClipThumbsResult, String> {
    let source = Path::new(source_path.trim());
    if !source.is_file() {
        return Err(format!("找不到素材文件：{}", source.display()));
    }
    if is_image_ext(source) {
        return Ok(NleClipThumbsResult {
            source_path: source.to_string_lossy().to_string(),
            duration_sec: 4.0,
            width: None,
            height: None,
            has_audio: false,
            thumbs: vec![source.to_string_lossy().to_string()],
        });
    }

    let probe = probe_media(source)?;
    let n = count.unwrap_or(6).clamp(1, 16);
    let mut hasher = Sha256::new();
    hasher.update(probe.fingerprint.as_bytes());
    let key = format!("{:x}", hasher.finalize());
    let short_key = &key[..16];
    let dir = root.join("thumbs").join("nle").join(short_key);
    std::fs::create_dir_all(&dir).map_err(|e| format!("建缩略图目录失败：{e}"))?;

    let ffmpeg = ffmpeg_path()?;
    let mut thumbs = Vec::with_capacity(n);
    for i in 0..n {
        let out_file = dir.join(format!("thumb-{i:02}.jpg"));
        if !out_file.is_file() {
            let ratio = (i as f64 + 0.5) / n as f64;
            let ts = (probe.duration_sec * ratio).max(0.0);
            let out = run_hidden_cmd(&ffmpeg)
                .args([
                    "-y",
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-ss",
                    &format!("{ts:.3}"),
                    "-i",
                    &probe.path,
                    "-frames:v",
                    "1",
                    "-vf",
                    "scale=240:-2",
                    "-q:v",
                    "4",
                ])
                .arg(&out_file)
                .output();
            if let Ok(o) = out {
                if !o.status.success() {
                    continue;
                }
            } else {
                continue;
            }
        }
        if out_file.is_file() {
            thumbs.push(out_file.to_string_lossy().to_string());
        }
    }

    Ok(NleClipThumbsResult {
        source_path: probe.path,
        duration_sec: probe.duration_sec,
        width: probe.width,
        height: probe.height,
        has_audio: probe.has_audio,
        thumbs,
    })
}

/// 生成口播配音并返回毫秒级同步台词时间轴。
pub fn narrate_tts(
    root: &Path,
    text: &str,
    voice: Option<&str>,
) -> Result<NleNarrateResult, String> {
    let clean_text = text.trim();
    if clean_text.is_empty() {
        return Err("配音文案不能为空".to_owned());
    }
    let out_dir = root.join("videos");
    std::fs::create_dir_all(&out_dir).map_err(|e| format!("建配音输出目录失败：{e}"))?;
    let ffprobe = ffprobe_path().ok();

    let requested = voice.unwrap_or("").trim();
    let force_edge = requested.starts_with("edge:");
    if !force_edge {
        if let Ok(config) = resolve_config(root) {
            if let Ok((bytes, mime)) = speak_blocking(&config, clean_text, voice) {
                let ext = if mime.contains("wav") { "wav" } else { "mp3" };
                let audio_path = out_dir.join(format!("tts-{}.{ext}", uuid::Uuid::new_v4().simple()));
                std::fs::write(&audio_path, &bytes)
                    .map_err(|e| format!("写入配音文件失败：{e}"))?;
                let dur = probe_audio_duration(ffprobe.as_deref(), &audio_path).unwrap_or(2.0);
                let (cues, estimated_timing) = match transcribe_segments_blocking(
                    &config,
                    &bytes,
                    &format!("tts.{ext}"),
                    &mime,
                    dur,
                ) {
                    Ok(tr) if !tr.segments.is_empty() => (
                        tr.segments
                            .into_iter()
                            .map(|s| NleNarrateCue {
                                start: s.start,
                                end: s.end,
                                text: s.text,
                                words: s.words,
                            })
                            .collect(),
                        tr.estimated_timing,
                    ),
                    _ => (build_sentence_fallback_cues(clean_text, dur), true),
                };
                append_nle_log(
                    root,
                    "INFO",
                    "narrate_tts",
                    &format!(
                        "cloud-speech({}) dur={dur:.2}s cues={} path={}",
                        config.label,
                        cues.len(),
                        audio_path.display()
                    ),
                );
                return Ok(NleNarrateResult {
                    audio_path: audio_path.to_string_lossy().to_string(),
                    duration_sec: dur,
                    cues,
                    estimated_timing,
                    engine: config.label,
                });
            }
        }
    }

    let edge_voice = requested.strip_prefix("edge:").unwrap_or(requested);
    if let Ok((mp3_path, segs)) = speak_edge_tts_with_subtitles_blocking(clean_text, edge_voice, &out_dir) {
        let dur = probe_audio_duration(ffprobe.as_deref(), &mp3_path)
            .unwrap_or_else(|| segs.last().map(|s| s.end).unwrap_or(1.5));
        append_nle_log(
            root,
            "INFO",
            "narrate_tts",
            &format!(
                "edge-tts dur={dur:.2}s cues={} path={}",
                segs.len(),
                mp3_path.display()
            ),
        );
        let estimated = segs.is_empty();
        let cues = if segs.is_empty() {
            build_sentence_fallback_cues(clean_text, dur)
        } else {
            segs.into_iter()
                .map(|s| NleNarrateCue {
                    start: s.start,
                    end: s.end,
                    text: s.text,
                    words: s.words,
                })
                .collect()
        };
        return Ok(NleNarrateResult {
            audio_path: mp3_path.to_string_lossy().to_string(),
            duration_sec: dur,
            cues,
            estimated_timing: estimated,
            engine: "edge-tts".to_owned(),
        });
    }

    let config = resolve_config(root)?;
    let (bytes, mime) = speak_blocking(&config, clean_text, voice)?;
    let ext = if mime.contains("wav") { "wav" } else { "mp3" };
    let audio_path = out_dir.join(format!("tts-{}.{ext}", uuid::Uuid::new_v4().simple()));
    std::fs::write(&audio_path, &bytes).map_err(|e| format!("写入配音文件失败：{e}"))?;
    let dur = probe_audio_duration(ffprobe.as_deref(), &audio_path).unwrap_or(2.0);

    // 若同一模型中心支持 STT，立刻反向校准出真实句/词时间轴，确保 0 错位
    let (cues, estimated_timing) = match transcribe_segments_blocking(
        &config,
        &bytes,
        &format!("tts.{ext}"),
        &mime,
        dur,
    ) {
        Ok(tr) if !tr.segments.is_empty() => (
            tr.segments
                .into_iter()
                .map(|s| NleNarrateCue {
                    start: s.start,
                    end: s.end,
                    text: s.text,
                    words: s.words,
                })
                .collect(),
            tr.estimated_timing,
        ),
        _ => (build_sentence_fallback_cues(clean_text, dur), true),
    };

    Ok(NleNarrateResult {
        audio_path: audio_path.to_string_lossy().to_string(),
        duration_sec: dur,
        cues,
        estimated_timing,
        engine: config.label,
    })
}

fn probe_audio_duration(ffprobe: Option<&Path>, path: &Path) -> Option<f64> {
    if let Some(p) = ffprobe {
        let out = run_hidden_cmd(p)
            .args([
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
            ])
            .arg(path)
            .output()
            .ok()?;
        let s = String::from_utf8_lossy(&out.stdout);
        return s.trim().parse::<f64>().ok().filter(|d| *d > 0.05);
    }
    None
}

fn build_sentence_fallback_cues(text: &str, total_dur: f64) -> Vec<NleNarrateCue> {
    let raw_parts: Vec<String> = text
        .split(['。', '！', '？', '\n', '!', '?'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect();
    let parts = if raw_parts.is_empty() {
        vec![text.trim().to_owned()]
    } else {
        raw_parts
    };
    let total_chars: usize = parts.iter().map(|p| p.chars().count().max(1)).sum();
    let mut cursor = 0.0;
    let mut out = Vec::with_capacity(parts.len());
    for (idx, p) in parts.iter().enumerate() {
        let weight = p.chars().count().max(1) as f64 / total_chars.max(1) as f64;
        let span = if idx + 1 == parts.len() {
            (total_dur - cursor).max(0.25)
        } else {
            (total_dur * weight).max(0.25)
        };
        let end = (cursor + span).min(total_dur);
        out.push(NleNarrateCue {
            start: (cursor * 1000.0).round() / 1000.0,
            end: (end * 1000.0).round() / 1000.0,
            text: p.clone(),
            words: Vec::new(),
        });
        cursor = end;
    }
    out
}

/// 多模态 VLM 看画面挑选高光区间（未配视觉模型时平滑降级为基于镜头切点/均分采样）。
pub fn vision_highlight_scan(root: &Path, req: &NleVisionScanRequest) -> NleVisionScanResponse {
    let mut frames: Vec<PathBuf> = Vec::new();
    let mut manifest_lines: Vec<String> = Vec::new();
    let mut fallback: Vec<NleHighlightCandidate> = Vec::new();

    for (idx, sp) in req.source_paths.iter().take(6).enumerate() {
        let p = Path::new(sp.trim());
        if !p.is_file() {
            continue;
        }
        if is_image_ext(p) {
            // 仅将位于 root 内的缩略/拷贝传给 VLM，避免安全校验拦截外部路径
            if let Ok(canon_root) = root.canonicalize() {
                if let Ok(canon_p) = p.canonicalize() {
                    if canon_p.starts_with(&canon_root) && frames.len() < 4 {
                        frames.push(canon_p);
                    }
                }
            }
            manifest_lines.push(format!("素材#{}（图片）：{}", idx + 1, p.display()));
            fallback.push(NleHighlightCandidate {
                source_path: p.to_string_lossy().to_string(),
                in_sec: 0.0,
                out_sec: 3.0,
                label: format!("画面 #{}", idx + 1),
                score: 0.85,
                summary: "静态图片素材（可自由拖拉时长）".to_owned(),
            });
            continue;
        }
        let Ok(thumbs) = extract_clip_thumbs(root, sp, Some(4)) else {
            continue;
        };
        let dur = thumbs.duration_sec.max(1.0);
        let clip_win = dur.min(4.0);
        fallback.push(NleHighlightCandidate {
            source_path: thumbs.source_path.clone(),
            in_sec: 0.0,
            out_sec: (clip_win * 100.0).round() / 100.0,
            label: p
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("片段")
                .to_owned(),
            score: 0.8,
            summary: format!("本地采样前 {:.1}s（全长 {:.1}s）", clip_win, dur),
        });
        for t in thumbs.thumbs.iter().take(2) {
            if frames.len() >= 4 {
                break;
            }
            frames.push(PathBuf::from(t));
        }
        manifest_lines.push(format!(
            "素材#{}（视频，全长 {:.1}s）：{}",
            idx + 1,
            dur,
            thumbs.source_path
        ));
    }

    if frames.is_empty() {
        return NleVisionScanResponse {
            source: "fallback".to_owned(),
            model: None,
            highlights: fallback,
            note: Some("未找到可抽帧的有效本地视频或图片文件".to_owned()),
        };
    }

    let prompt = format!(
        "你是视频剪辑导演。请结合附带的素材关键帧和以下素材信息，按用户要求挑选最值得保留的精彩片段（给出建议入出点 inSec/outSec，不要超过素材总时长）。\n用户目标：{}\n素材清单：\n{}\n\n请只返回 JSON 数组：[ {{\"sourcePath\":\"原路径\",\"inSec\":0.0,\"outSec\":3.5,\"label\":\"短标签\",\"score\":0.92,\"summary\":\"画面内容说明\"}} ]",
        if req.goal.trim().is_empty() {
            "挑出画面清晰、主体突出的高光镜头"
        } else {
            req.goal.trim()
        },
        manifest_lines.join("\n")
    );
    let msgs = vec![ChatMessageInput {
        role: "user".to_owned(),
        content: prompt,
    }];
    match chat_complete_v2_blocking_with_images_and_tier(
        root,
        &msgs,
        None,
        None,
        Some("balanced"),
        Some(1200),
        Some(0.2),
        &frames,
    ) {
        Ok(resp) => {
            if let Some(parsed) = parse_vision_highlights(&resp.content) {
                if !parsed.is_empty() {
                    return NleVisionScanResponse {
                        source: "vision".to_owned(),
                        model: Some(resp.model),
                        highlights: parsed,
                        note: None,
                    };
                }
            }
            NleVisionScanResponse {
                source: "fallback".to_owned(),
                model: Some(resp.model),
                highlights: fallback,
                note: Some("视觉模型返回格式未解析，已自动采用本地切点候选".to_owned()),
            }
        }
        Err(err) => NleVisionScanResponse {
            source: "fallback".to_owned(),
            model: None,
            highlights: fallback,
            note: Some(format!("当前未启用多模态视觉模型（{err}），已改用本地画面采样分段")),
        },
    }
}

fn parse_vision_highlights(raw: &str) -> Option<Vec<NleHighlightCandidate>> {
    let cleaned = raw.trim();
    let start = cleaned.find('[')?;
    let end = cleaned.rfind(']')?;
    if end <= start {
        return None;
    }
    let arr: serde_json::Value = serde_json::from_str(&cleaned[start..=end]).ok()?;
    let items = arr.as_array()?;
    let mut out = Vec::new();
    for item in items {
        let sp = item.get("sourcePath").and_then(|v| v.as_str())?.trim();
        let in_sec = item.get("inSec").and_then(|v| v.as_f64()).unwrap_or(0.0).max(0.0);
        let out_sec = item.get("outSec").and_then(|v| v.as_f64()).unwrap_or(in_sec + 3.0);
        if sp.is_empty() || out_sec <= in_sec + 0.1 {
            continue;
        }
        out.push(NleHighlightCandidate {
            source_path: sp.to_owned(),
            in_sec: (in_sec * 100.0).round() / 100.0,
            out_sec: (out_sec * 100.0).round() / 100.0,
            label: item
                .get("label")
                .and_then(|v| v.as_str())
                .unwrap_or("精选镜头")
                .trim()
                .to_owned(),
            score: item
                .get("score")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.85)
                .clamp(0.0, 1.0),
            summary: item
                .get("summary")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_owned(),
        });
    }
    Some(out)
}

/// 合并过短碎片镜（< 0.65s）到相邻自然镜；若整条视频无硬切且大于 9s，按 ~4.2s 均分平稳采样段。
pub(crate) fn normalize_natural_shots(raw: &[(f64, f64)], total_dur: f64) -> Vec<(f64, f64)> {
    const MIN_KEEP_SEC: f64 = 0.65;
    let mut merged: Vec<(f64, f64)> = Vec::new();
    for &(s0, s1) in raw {
        let a = s0.max(0.0);
        let b = s1.min(total_dur);
        if b <= a + 0.05 {
            continue;
        }
        if let Some(prev) = merged.last_mut() {
            if prev.1 - prev.0 < MIN_KEEP_SEC || b - a < MIN_KEEP_SEC {
                prev.1 = b;
                continue;
            }
        }
        merged.push((a, b));
    }
    if merged.len() > 1 {
        if let Some(last) = merged.last().copied() {
            if last.1 - last.0 < MIN_KEEP_SEC {
                merged.pop();
                if let Some(prev) = merged.last_mut() {
                    prev.1 = last.1;
                }
            }
        }
    }
    // 整片完全无切点且超过 9 秒时，均分为 ~4.2s 平稳段落避免单镜吃满全片
    if merged.len() == 1 && total_dur > 9.0 {
        let segs = ((total_dur / 4.2).round() as usize).clamp(2, 12);
        let step = total_dur / segs as f64;
        return (0..segs)
            .map(|i| (
                (i as f64 * step * 100.0).round() / 100.0,
                (((i + 1) as f64 * step).min(total_dur) * 100.0).round() / 100.0,
            ))
            .collect();
    }
    if merged.is_empty() && total_dur > 0.4 {
        merged.push((0.0, (total_dur * 100.0).round() / 100.0));
    }
    merged
        .into_iter()
        .map(|(a, b)| ((a * 100.0).round() / 100.0, (b * 100.0).round() / 100.0))
        .collect()
}

/// 从已抽取的关键帧或图片中零成本计算真实像素平均亮度与梯度显著性视觉焦点（Eye-Trace 基础）。
/// 绝不猜测/伪造 shotScale 或 motionDirection。
pub(crate) fn compute_thumb_visual_metrics(thumb_path: &Path) -> Option<(f64, NleFocalPoint)> {
    let img = image::open(thumb_path).ok()?;
    let small = img.resize_exact(96, 54, image::imageops::FilterType::Triangle).to_luma8();
    let (w, h) = small.dimensions();
    if w < 4 || h < 4 {
        return None;
    }

    let mut sum_luma = 0.0_f64;
    let total_px = (w * h) as f64;
    for p in small.pixels() {
        sum_luma += (p[0] as f64) / 255.0;
    }
    let avg_luma = ((sum_luma / total_px).clamp(0.0, 1.0) * 1000.0).round() / 1000.0;

    let mut sum_w = 0.0_f64;
    let mut sum_x = 0.0_f64;
    let mut sum_y = 0.0_f64;
    for y in 1..(h - 1) {
        for x in 1..(w - 1) {
            let l = small.get_pixel(x - 1, y)[0] as f64;
            let r = small.get_pixel(x + 1, y)[0] as f64;
            let u = small.get_pixel(x, y - 1)[0] as f64;
            let d = small.get_pixel(x, y + 1)[0] as f64;
            let grad = (r - l).abs() + (d - u).abs();
            // 平方加权抑制作画平涂背景噪点，突出人物轮廓与高对比视觉重心
            let wt = grad * grad;
            if wt > 36.0 {
                sum_w += wt;
                sum_x += wt * ((x as f64) / ((w - 1) as f64));
                sum_y += wt * ((y as f64) / ((h - 1) as f64));
            }
        }
    }

    let focal = if sum_w > 1e-3 {
        NleFocalPoint {
            x: (((sum_x / sum_w).clamp(0.08, 0.92)) * 1000.0).round() / 1000.0,
            y: (((sum_y / sum_w).clamp(0.08, 0.92)) * 1000.0).round() / 1000.0,
        }
    } else {
        NleFocalPoint { x: 0.5, y: 0.5 }
    };
    Some((avg_luma, focal))
}

fn normalize_shot_scale(raw: &str) -> Option<String> {
    match raw.trim().to_ascii_uppercase().as_str() {
        "WS" | "WIDE" | "LS" | "ELS" | "远景" | "全景" => Some("WS".to_owned()),
        "MS" | "MEDIUM" | "MLS" | "MCU" | "中景" => Some("MS".to_owned()),
        "CU" | "CLOSE" | "CLOSEUP" | "特写" => Some("CU".to_owned()),
        "ECU" | "EXTREME" | "大特写" => Some("ECU".to_owned()),
        _ => None,
    }
}

fn normalize_motion_direction(raw: &str) -> Option<String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "left" | "pan_left" | "左" | "向左" => Some("left".to_owned()),
        "right" | "pan_right" | "右" | "向右" => Some("right".to_owned()),
        "push" | "zoom_in" | "in" | "forward" | "推" | "推镜" => Some("push".to_owned()),
        "pull" | "zoom_out" | "out" | "backward" | "拉" | "拉镜" => Some("pull".to_owned()),
        "static" | "still" | "none" | "静止" => Some("static".to_owned()),
        _ => None,
    }
}

fn normalize_shot_phase(raw: &str) -> Option<String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "opening" | "intro" | "开篇" | "铺垫" => Some("opening".to_owned()),
        "rising" | "buildup" | "build_up" | "过渡" | "蓄势" => Some("rising".to_owned()),
        "climax" | "drop" | "burst" | "高潮" | "爆发" => Some("climax".to_owned()),
        "ending" | "outro" | "尾声" | "收尾" => Some("ending".to_owned()),
        _ => None,
    }
}

pub(crate) fn apply_vlm_shot_scores(raw: &str, shots: &mut [NleShotSegment]) -> bool {
    apply_vlm_shot_scores_batch(raw, shots, None)
}

fn extract_json_array_items(raw: &str) -> Option<Vec<serde_json::Value>> {
    let cleaned = raw
        .trim()
        .trim_start_matches("```json")
        .trim_start_matches("```")
        .trim_end_matches("```")
        .trim();
    let arr_start = cleaned.find("[{").or_else(|| cleaned.find('['))?;
    if let Some(arr_end) = cleaned.rfind(']') {
        if arr_end > arr_start {
            if let Ok(serde_json::Value::Array(items)) =
                serde_json::from_str::<serde_json::Value>(&cleaned[arr_start..=arr_end])
            {
                return Some(items);
            }
        }
    }
    // 若尾段被截断，尽量回收所有完整 {...} 对象，避免整批丢失
    let slice = &cleaned[arr_start..];
    let mut recovered: Vec<serde_json::Value> = Vec::new();
    let mut depth = 0i32;
    let mut in_str = false;
    let mut escaped = false;
    let mut obj_start: Option<usize> = None;
    for (idx, ch) in slice.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if ch == '\\' && in_str {
            escaped = true;
            continue;
        }
        if ch == '"' {
            in_str = !in_str;
            continue;
        }
        if in_str {
            continue;
        }
        if ch == '{' {
            if depth == 0 {
                obj_start = Some(idx);
            }
            depth += 1;
        } else if ch == '}' && depth > 0 {
            depth -= 1;
            if depth == 0 {
                if let Some(st) = obj_start.take() {
                    if let Ok(v) = serde_json::from_str::<serde_json::Value>(&slice[st..=idx]) {
                        if v.is_object() {
                            recovered.push(v);
                        }
                    }
                }
            }
        }
    }
    if recovered.is_empty() {
        None
    } else {
        Some(recovered)
    }
}

/// 将单批 VLM 返回的 JSON 数组回填到 `shots`；当提供 `batch_indices` 时同时兼容批次局部 `0..N-1` 索引与全局索引。
pub(crate) fn apply_vlm_shot_scores_batch(
    raw: &str,
    shots: &mut [NleShotSegment],
    batch_indices: Option<&[usize]>,
) -> bool {
    let Some(items) = extract_json_array_items(raw) else {
        return false;
    };
    let mut updated = 0usize;
    for (pos, item) in items.iter().enumerate() {
        let raw_idx = item.get("idx").and_then(|v| v.as_u64()).map(|n| n as usize);
        let idx = if let Some(indices) = batch_indices {
            match raw_idx {
                Some(ri) if indices.contains(&ri) => ri,
                Some(ri) if ri < indices.len() => indices[ri],
                _ if pos < indices.len() => indices[pos],
                _ => continue,
            }
        } else {
            let Some(ri) = raw_idx else {
                continue;
            };
            ri
        };
        if idx >= shots.len() {
            continue;
        }
        if let Some(sc) = item.get("score").and_then(|v| v.as_f64()) {
            shots[idx].score = sc.clamp(0.05, 1.0);
        }
        if let Some(en) = item.get("energy").and_then(|v| v.as_str()) {
            let norm = match en.trim().to_ascii_lowercase().as_str() {
                "calm" | "low" => "calm",
                "intense" | "high" => "intense",
                _ => "medium",
            };
            shots[idx].energy = norm.to_owned();
        }
        if let Some(lbl) = item.get("label").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) {
            shots[idx].label = lbl.chars().take(18).collect();
        }
        if let Some(sum) = item.get("summary").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) {
            shots[idx].summary = sum.chars().take(48).collect();
        }
        if let Some(scale_raw) = item.get("shotScale").and_then(|v| v.as_str()) {
            if let Some(scale) = normalize_shot_scale(scale_raw) {
                shots[idx].shot_scale = Some(scale);
            }
        }
        if let Some(dir_raw) = item.get("motionDirection").and_then(|v| v.as_str()) {
            if let Some(dir) = normalize_motion_direction(dir_raw) {
                shots[idx].motion_direction = Some(dir);
            }
        }
        if let Some(phase_raw) = item.get("phase").and_then(|v| v.as_str()) {
            if let Some(phase) = normalize_shot_phase(phase_raw) {
                shots[idx].phase = Some(phase);
            }
        }
        if let Some(fp) = item.get("focalPoint").and_then(|v| v.as_object()) {
            if let (Some(x), Some(y)) = (
                fp.get("x").and_then(|v| v.as_f64()),
                fp.get("y").and_then(|v| v.as_f64()),
            ) {
                if x.is_finite() && y.is_finite() {
                    shots[idx].focal_point = Some(NleFocalPoint {
                        x: (x.clamp(0.05, 0.95) * 1000.0).round() / 1000.0,
                        y: (y.clamp(0.05, 0.95) * 1000.0).round() / 1000.0,
                    });
                }
            }
        }
        updated += 1;
    }
    updated > 0
}

/// 基于 FFmpeg 镜头自然边界检测 + 每镜关键帧抽取 + 可选 VLM 看图打分 + 可选 JEV 节奏复核。
pub fn smart_cut_scan_blocking(root: &Path, req: &NleSmartCutScanRequest) -> Result<NleSmartCutScanResponse, String> {
    let ffmpeg = ffmpeg_path()?;
    let thumbs_dir = root.join("thumbs");
    std::fs::create_dir_all(&thumbs_dir).map_err(|e| format!("创建镜头缩略图目录失败：{e}"))?;

    let mut unique_paths: Vec<String> = Vec::new();
    for sp in &req.source_paths {
        let clean = sp.trim().to_owned();
        if !clean.is_empty() && !unique_paths.contains(&clean) {
            unique_paths.push(clean);
        }
    }

    let per_file_cap = (24 / unique_paths.len().max(1)).clamp(5, 10);
    let mut shots: Vec<NleShotSegment> = Vec::new();
    for sp in unique_paths.into_iter().take(12) {
        let p = Path::new(&sp);
        if !p.is_file() {
            continue;
        }
        let stem = p
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("片段")
            .chars()
            .take(18)
            .collect::<String>();

        let src_work = p
            .file_name()
            .and_then(|s| s.to_str())
            .map(str::to_owned);
        let probed_dims = probe_media(p).ok();
        let src_w = probed_dims.as_ref().and_then(|m| m.width);
        let src_h = probed_dims.as_ref().and_then(|m| m.height);

        if is_image_ext(p) {
            let img_metrics = compute_thumb_visual_metrics(p);
            shots.push(NleShotSegment {
                source_path: sp.clone(),
                in_sec: 0.0,
                out_sec: 4.0,
                duration_sec: 4.0,
                score: 0.72,
                energy: "calm".to_owned(),
                label: stem,
                summary: "静态图像镜头（适合抒情留白段）".to_owned(),
                thumb_path: Some(sp),
                source_work: src_work,
                width: src_w,
                height: src_h,
                score_source: "scene_detect_rule".to_owned(),
                shot_scale: None,
                focal_point: img_metrics.as_ref().map(|(_, fp)| fp.clone()),
                motion_direction: None,
                avg_luma: img_metrics.as_ref().map(|(luma, _)| *luma),
                phase: None,
            });
            continue;
        }

        let Ok((dur, _fps)) = crate::lapian_analyze::probe(&ffmpeg, p) else {
            continue;
        };
        let cuts = crate::lapian_analyze::detect_cuts(&ffmpeg, p, 0.25).unwrap_or_default();
        let raw_shots = crate::lapian_analyze::shots_from_cuts(&cuts, dur);
        let natural = normalize_natural_shots(&raw_shots, dur);
        if natural.is_empty() {
            continue;
        }

        let mut hasher = Sha256::new();
        hasher.update(sp.as_bytes());
        let file_hash = format!("{:x}", hasher.finalize());

        // 均摊每部素材候选配额，确保多素材混剪时每份素材都能进入 VLM 实景扫描
        let stride = if natural.len() > per_file_cap {
            (natural.len() as f64 / (per_file_cap as f64)).ceil() as usize
        } else {
            1
        };

        for (i, &(in_s, out_s)) in natural.iter().step_by(stride.max(1)).take(per_file_cap).enumerate() {
            if shots.len() >= 24 {
                break;
            }
            let overlaps_existing = shots.iter().any(|ex| {
                if ex.source_path != sp {
                    return false;
                }
                let inter = (ex.out_sec.min(out_s) - ex.in_sec.max(in_s)).max(0.0);
                let min_span = (ex.out_sec - ex.in_sec).min(out_s - in_s).max(0.01);
                inter / min_span > 0.6
            });
            if overlaps_existing {
                continue;
            }
            let span = (out_s - in_s).max(0.5);
            let mid = (in_s + span * 0.5).min((dur - 0.1).max(0.0));
            let thumb_file = thumbs_dir.join(format!("shot-{}-{}.jpg", &file_hash[..10], i));
            let thumb_ok = if thumb_file.is_file() {
                true
            } else {
                crate::lapian_analyze::grab_frame(&ffmpeg, p, mid, &thumb_file)
            };
            let thumb_bytes = if thumb_ok {
                std::fs::metadata(&thumb_file).map(|m| m.len()).unwrap_or(0)
            } else {
                0
            };
            let likely_black = thumb_ok && thumb_bytes < 1800;

            let energy = if span < 1.6 {
                "intense"
            } else if span < 3.2 {
                "medium"
            } else {
                "calm"
            };
            let base_score: f64 = if likely_black {
                0.22
            } else if (1.0..=4.5).contains(&span) {
                0.80
            } else {
                0.73
            };
            let detail_bonus = ((thumb_bytes as f64 / 65000.0).min(0.12) * 100.0).round() / 100.0;

            let thumb_metrics = if thumb_ok {
                compute_thumb_visual_metrics(&thumb_file)
            } else {
                None
            };

            shots.push(NleShotSegment {
                source_path: sp.clone(),
                in_sec: in_s,
                out_sec: out_s,
                duration_sec: (span * 100.0).round() / 100.0,
                score: (base_score + if likely_black { 0.0 } else { detail_bonus }).clamp(0.1, 0.99),
                energy: energy.to_owned(),
                label: format!("{stem} · 镜{}", i + 1),
                summary: if likely_black {
                    "疑似暗场/黑屏过场帧".to_owned()
                } else {
                    format!("自然镜 {in_s:.2}s–{out_s:.2}s（{span:.2}s）")
                },
                thumb_path: thumb_ok.then(|| thumb_file.to_string_lossy().into_owned()),
                source_work: src_work.clone(),
                width: src_w,
                height: src_h,
                score_source: "scene_detect_rule".to_owned(),
                shot_scale: None,
                focal_point: thumb_metrics.as_ref().map(|(_, fp)| fp.clone()),
                motion_direction: None,
                avg_luma: thumb_metrics.as_ref().map(|(luma, _)| *luma),
                phase: None,
            });
        }
    }

    if shots.is_empty() {
        return Err("未能从所选素材中检测到有效视频或图像镜头".to_owned());
    }

    let mut vlm_used = false;
    let mut vlm_model: Option<String> = None;
    let mut notes: Vec<String> = Vec::new();

    if req.use_vlm {
        let mut frame_paths: Vec<PathBuf> = Vec::new();
        let mut frame_shot_indices: Vec<usize> = Vec::new();
        let canonical_root = root.canonicalize().ok();
        for (idx, sh) in shots.iter().enumerate() {
            if frame_paths.len() >= 24 {
                break;
            }
            if sh.score < 0.3 {
                continue;
            }
            if let Some(tp) = sh.thumb_path.as_deref() {
                let path = PathBuf::from(tp);
                if path.is_file() {
                    // chat_wire_messages 出于安全策略仅允许读取 root 内图片；若静图来自外部路径，先缩放转存进 thumbs_dir
                    let vlm_path = if canonical_root
                        .as_ref()
                        .and_then(|cr| path.canonicalize().ok().map(|cp| cp.starts_with(cr)))
                        .unwrap_or(false)
                    {
                        path
                    } else if let Ok(img) = image::open(&path) {
                        let resized = img.resize(640, 360, image::imageops::FilterType::Triangle);
                        let cached = thumbs_dir.join(format!("vlm-img-{idx}.jpg"));
                        if resized.save(&cached).is_ok() {
                            cached
                        } else {
                            continue;
                        }
                    } else {
                        continue;
                    };
                    frame_paths.push(vlm_path);
                    frame_shot_indices.push(idx);
                }
            }
        }

        if !frame_paths.is_empty() {
            const VLM_BATCH_SIZE: usize = 4;
            let goal_text = if req.goal.trim().is_empty() {
                "挑选主体突出、情绪连贯的高光镜头用于音乐混剪"
            } else {
                req.goal.trim()
            };
            let mut batch_errors: Vec<String> = Vec::new();
            for (batch_idx, (paths_chunk, idx_chunk)) in frame_paths
                .chunks(VLM_BATCH_SIZE)
                .zip(frame_shot_indices.chunks(VLM_BATCH_SIZE))
                .enumerate()
            {
                if batch_idx > 0 {
                    std::thread::sleep(std::time::Duration::from_millis(350));
                }
                let man_lines: Vec<String> = idx_chunk
                    .iter()
                    .enumerate()
                    .map(|(pos, &shot_idx)| {
                        let sh = &shots[shot_idx];
                        format!(
                            "图{} (idx={}) | {:.2}s–{:.2}s ({:.2}s)",
                            pos, pos, sh.in_sec, sh.out_sec, sh.duration_sec
                        )
                    })
                    .collect();
                let max_local_idx = paths_chunk.len().saturating_sub(1);
                let prompt = format!(
                    "你是动漫/视频混剪导演。下方第 {} 批共 {} 张附图按顺序严格对应下述本批候选自然镜（idx 仅填本批序号 0..{}）。\n创作目标：{}\n本批候选：\n{}\n\n请只依据画面真实内容逐镜评分并标注景别、运动趋势、叙事/季节阶段与焦点。\n⚠️ 仅淘汰明确违和/废镜（满足任一必须给 score <= 0.25）：\n1) 角色摔倒/趴地/躺地/惊恐夸张颜艺，或玄关木地板/客厅行李箱旁的滑稽搞笑打闹（必须 <= 0.20，绝不允许臆想成浪漫或季节场景）；\n2) 纯无人的白墙空门框/纯黑场/无主体的模糊过渡帧（必须 <= 0.25）。\n✨ 核心保留规则：凡人物在室外雪景、盛夏绿意/栏杆树影、阳光街道/樱花/海风中的深情凝视、低眉沉默、侧颜特写或背影（哪怕神情克制平静），均属纯爱高光镜头，请打 0.80~0.95 高分，并按 冬季冷调雪景=opening、过渡蓄势/深情特写=rising、盛夏绿荫/明亮晴空高潮=climax、夕阳或背影余韵=ending 标注 phase！\n只返回长度 {} 的标准 JSON 数组（idx 逐一填 0..{}，严禁照抄示例文字，不要夹带解释文本）：[ {{\"idx\":0,\"score\":0.91,\"energy\":\"intense\",\"phase\":\"opening\",\"shotScale\":\"CU\",\"motionDirection\":\"push\",\"focalPoint\":{{\"x\":0.46,\"y\":0.36}},\"label\":\"雪夜回眸\",\"summary\":\"具体画面主体与氛围\"}} ]，其中 energy 仅填 calm/medium/intense；phase 仅填 opening/rising/climax/ending；shotScale 仅填 WS/MS/CU/ECU；motionDirection 仅填 left/right/push/pull/static；focalPoint 为 0~1 主体中心坐标。",
                    batch_idx + 1,
                    paths_chunk.len(),
                    max_local_idx,
                    goal_text,
                    man_lines.join("\n"),
                    paths_chunk.len(),
                    max_local_idx
                );
                let msgs = vec![ChatMessageInput {
                    role: "user".to_owned(),
                    content: prompt,
                }];
                let mut last_err: Option<String> = None;
                let mut batch_ok = false;
                for attempt in 0..2 {
                    if attempt > 0 {
                        std::thread::sleep(std::time::Duration::from_millis(850));
                    }
                    match chat_complete_v2_blocking_with_images_and_tier(
                        root,
                        &msgs,
                        None,
                        None,
                        Some("balanced"),
                        Some(1600),
                        Some(0.2),
                        paths_chunk,
                    ) {
                        Ok(resp) => {
                            vlm_model = Some(resp.model);
                            if apply_vlm_shot_scores_batch(&resp.content, &mut shots, Some(idx_chunk)) {
                                vlm_used = true;
                                batch_ok = true;
                                last_err = None;
                                break;
                            }
                            last_err = Some(format!("第{}批 VLM 返回 JSON 未解析", batch_idx + 1));
                        }
                        Err(e) => {
                            last_err = Some(format!("第{}批 {}", batch_idx + 1, e));
                        }
                    }
                }
                if !batch_ok {
                    if let Some(err) = last_err {
                        append_nle_log(root, "WARN", "smart_cut_vlm", &err);
                        batch_errors.push(err);
                    }
                }
            }
            if !batch_errors.is_empty() {
                let prefix = if vlm_used {
                    "部分批次视觉打分未完成"
                } else {
                    "视觉模型回退（已用 FFmpeg 自然镜与像素评分）"
                };
                notes.push(format!("{prefix}：{}", batch_errors.join("；")));
            }
        }
    }

    // 可选 JEV 100ms 级结构化排序/去冗复核（仅送自然镜摘要事实，绝不传原始音视频）
    let mut jev_used = false;
    let jev_items: Vec<crate::autocut::JevReviewItemInput> = shots
        .iter()
        .enumerate()
        .take(12)
        .map(|(idx, s)| crate::autocut::JevReviewItemInput {
            id: format!("shot-{idx}"),
            kind: "shot_candidate".to_owned(),
            start: s.in_sec,
            end: s.out_sec,
            reason: format!("{} · 能量={} · 评分={:.2}", s.label, s.energy, s.score),
            nearby_text: s.summary.clone(),
        })
        .collect();
    if !jev_items.is_empty() {
        let jev_res = crate::autocut::jev_review_suggestions(
            root,
            &crate::autocut::JevReviewRequest { items: jev_items },
        );
        if jev_res.source == "jev" {
            jev_used = true;
            for d in jev_res.decisions {
                if let Some(idx) = d.id.strip_prefix("shot-").and_then(|s| s.parse::<usize>().ok()) {
                    if let Some(sh) = shots.get_mut(idx) {
                        match d.decision.as_str() {
                            "keep" => sh.score = (sh.score + 0.08).clamp(0.1, 1.0),
                            "needs_review" => sh.score = (sh.score - 0.14).clamp(0.05, 1.0),
                            _ => {}
                        }
                    }
                }
            }
        }
    }

    let source = match (vlm_used, jev_used) {
        (true, true) => "vision+jev",
        (true, false) => "vision",
        (false, true) => "jev+scene_detect",
        (false, false) => "scene_detect_rule",
    }
    .to_owned();
    for sh in &mut shots {
        sh.score_source = source.clone();
    }

    Ok(NleSmartCutScanResponse {
        source,
        model: vlm_model,
        jev_used,
        shots,
        note: (!notes.is_empty()).then(|| notes.join("；")),
    })
}

pub(crate) fn parse_vlm_review_json(raw: &str) -> Option<(Option<String>, Vec<NleReviewFinding>)> {
    let cleaned = raw.trim();
    let start = cleaned.find('{')?;
    let end = cleaned.rfind('}')?;
    if end <= start {
        return None;
    }
    let val = serde_json::from_str::<serde_json::Value>(&cleaned[start..=end]).ok()?;
    let summary = val
        .get("summary")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(120).collect());
    let mut findings = Vec::new();
    if let Some(arr) = val.get("findings").and_then(|v| v.as_array()) {
        for item in arr.iter().take(5) {
            let Some(title) = item
                .get("title")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            else {
                continue;
            };
            let sev_raw = item
                .get("severity")
                .and_then(|v| v.as_str())
                .unwrap_or("warn")
                .trim()
                .to_ascii_lowercase();
            let severity = match sev_raw.as_str() {
                "blocker" => "blocker",
                "info" => "info",
                _ => "warn",
            }
            .to_owned();
            let detail = item
                .get("detail")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .unwrap_or("")
                .chars()
                .take(160)
                .collect();
            let time_sec = item
                .get("timeSec")
                .and_then(|v| v.as_f64())
                .filter(|t| t.is_finite() && *t >= 0.0)
                .map(|t| (t * 100.0).round() / 100.0);
            let fix_prompt = item
                .get("fixPrompt")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.chars().take(120).collect());
            findings.push(NleReviewFinding {
                severity,
                title: title.chars().take(48).collect(),
                detail,
                time_sec,
                fix_prompt,
            });
        }
    }
    Some((summary, findings))
}

/// 从已渲染的成片 MP4 按叙事节点抽取最多 4 帧实景关键帧交给 VLM 进行画风一致性、主体与节奏实审。
pub fn review_rendered_video_blocking(
    root: &Path,
    req: &NleReviewVideoRequest,
) -> Result<NleReviewVideoResponse, String> {
    let mp4_path = Path::new(req.output_path.trim());
    if !mp4_path.is_file() {
        return Err(format!("找不到待审看成片：{}", mp4_path.display()));
    }
    let ffmpeg = ffmpeg_path()?;
    let probe = probe_media(mp4_path)?;
    let dur = probe.duration_sec.max(0.4);
    let max_frames = req.max_frames.unwrap_or(4).clamp(1, 4);

    let ratios: Vec<f64> = match max_frames {
        1 => vec![0.35],
        2 => vec![0.20, 0.72],
        3 => vec![0.12, 0.52, 0.86],
        _ => vec![0.10, 0.36, 0.58, 0.86],
    };
    let thumbs_dir = root.join("thumbs");
    std::fs::create_dir_all(&thumbs_dir).map_err(|e| format!("建审片抽帧目录失败：{e}"))?;

    let mut hasher = Sha256::new();
    hasher.update(req.output_path.as_bytes());
    if let Ok(meta) = std::fs::metadata(mp4_path) {
        hasher.update(meta.len().to_le_bytes());
    }
    let sig = format!("{:x}", hasher.finalize());

    let mut frame_paths = Vec::new();
    let mut frame_strs = Vec::new();
    let mut timestamps_sec = Vec::new();
    for (idx, r) in ratios.into_iter().enumerate() {
        let ts = ((dur * r).clamp(0.12, (dur - 0.12).max(0.12)) * 100.0).round() / 100.0;
        let out_jpg = thumbs_dir.join(format!("review-{}-{idx}.jpg", &sig[..10]));
        if crate::lapian_analyze::grab_frame(&ffmpeg, mp4_path, ts, &out_jpg) {
            timestamps_sec.push(ts);
            frame_strs.push(out_jpg.to_string_lossy().into_owned());
            frame_paths.push(out_jpg);
        }
    }

    if frame_paths.is_empty() {
        return Ok(NleReviewVideoResponse {
            source: "unavailable".to_owned(),
            model: None,
            inspected_frames: Vec::new(),
            timestamps_sec: Vec::new(),
            findings: Vec::new(),
            summary: None,
            note: Some("成片抽帧失败，无法进行视觉模型实审".to_owned()),
        });
    }

    let ts_desc = timestamps_sec
        .iter()
        .enumerate()
        .map(|(i, ts)| format!("图{}={:.2}s", i + 1, ts))
        .collect::<Vec<_>>()
        .join("，");
    let clip_ctx = if req.clip_summaries.is_empty() {
        "无附加分镜摘要".to_owned()
    } else {
        req.clip_summaries.iter().take(12).cloned().collect::<Vec<_>>().join("；")
    };
    let goal_text = if req.goal.trim().is_empty() {
        "检查成片画风一致性、主体构图、字幕无重叠与画面流畅度"
    } else {
        req.goal.trim()
    };

    let prompt = format!(
        "你是云章资深成片视觉审片官。下方 {} 张图是从最终导出 MP4 实拍截取的关键帧（时间点：{}；全长 {:.2}s）。\n创作目标：{}\n分镜线索：{}\n\n请只依据你**亲眼看到的图片内容**严格审片：\n1. 画风与人物/年代氛围是否连贯（是否存在明显跳戏、乱入搞笑风格或画风突变片段）；\n2. 是否存在黑边、截断、字幕与花字遮挡重叠、严重暗场/过曝、构图失衡；\n3. 整体视觉完成度如何。\n只返回 JSON 对象：{{\"summary\":\"一句话客观评价成片画风与视觉完成度\",\"findings\":[{{\"severity\":\"warn\",\"title\":\"具体视觉问题\",\"detail\":\"在哪一帧观察到什么缺陷\",\"timeSec\":13.9,\"fixPrompt\":\"可直接交由AI导演修正的指令\"}}]}}（若画面干净连贯无缺陷，findings 返回空数组 []，绝不捏造问题）。",
        frame_paths.len(),
        ts_desc,
        dur,
        goal_text,
        clip_ctx,
    );
    let msgs = vec![ChatMessageInput {
        role: "user".to_owned(),
        content: prompt,
    }];

    match chat_complete_v2_blocking_with_images_and_tier(
        root,
        &msgs,
        None,
        None,
        Some("balanced"),
        Some(1000),
        Some(0.2),
        &frame_paths,
    ) {
        Ok(resp) => {
            if let Some((summary, findings)) = parse_vlm_review_json(&resp.content) {
                Ok(NleReviewVideoResponse {
                    source: "vision".to_owned(),
                    model: Some(resp.model),
                    inspected_frames: frame_strs,
                    timestamps_sec,
                    findings,
                    summary,
                    note: None,
                })
            } else {
                Ok(NleReviewVideoResponse {
                    source: "unavailable".to_owned(),
                    model: Some(resp.model),
                    inspected_frames: frame_strs,
                    timestamps_sec,
                    findings: Vec::new(),
                    summary: None,
                    note: Some("视觉模型返回 JSON 未通过结构校验，内容审片维持未知".to_owned()),
                })
            }
        }
        Err(e) => Ok(NleReviewVideoResponse {
            source: "unavailable".to_owned(),
            model: None,
            inspected_frames: frame_strs,
            timestamps_sec,
            findings: Vec::new(),
            summary: None,
            note: Some(format!("视觉模型审片暂不可用（状态未知）：{e}")),
        }),
    }
}

pub fn nle_target_dimensions(
    ratio: &str,
    first_probe_w: Option<u32>,
    first_probe_h: Option<u32>,
) -> (u32, u32) {
    let even = |v: u32| (v.max(320).min(1920)) & !1;
    match ratio.trim() {
        "9:16" => (720, 1280),
        "1:1" => (1080, 1080),
        "16:9" => (1280, 720),
        _ => match (first_probe_w, first_probe_h) {
            (Some(w), Some(h)) if w > 0 && h > 0 => (even(w), even(h)),
            _ => (1280, 720),
        },
    }
}

fn ass_time(sec: f64) -> String {
    let clamped = sec.max(0.0);
    let total_cs = (clamped * 100.0).round() as u64;
    let h = total_cs / 360_000;
    let m = (total_cs / 6_000) % 60;
    let s = (total_cs / 100) % 60;
    let cs = total_cs % 100;
    format!("{h}:{m:02}:{s:02}.{cs:02}")
}

fn escape_ass_text(raw: &str) -> String {
    raw.replace('\r', "")
        .replace('\n', "\\N")
        .replace('{', "｛")
        .replace('}', "｝")
}

/// 生成支持样式预设与词级 `\k` 动态卡拉OK高亮的 ASS 字幕。
pub fn hex_to_ass_color(raw: Option<&str>, default_hex: &str) -> String {
    let s = raw.unwrap_or(default_hex).trim().trim_start_matches('#');
    if s.len() == 6 && s.chars().all(|c| c.is_ascii_hexdigit()) {
        let r = &s[0..2];
        let g = &s[2..4];
        let b = &s[4..6];
        return format!("&H00{b}{g}{r}");
    }
    let d = default_hex.trim().trim_start_matches('#');
    format!("&H00{}{}{}", &d[4..6], &d[2..4], &d[0..2])
}

fn build_nle_ass_subtitles_and_texts(
    cues: &[NleSubtitleCueInput],
    include_subtitles: bool,
    preset: &str,
    overlays: &[NleOverlayInput],
    width: u32,
    height: u32,
) -> Option<String> {
    let mut text_events: Vec<String> = Vec::new();
    for ov in overlays {
        if ov.media_type != "text" {
            continue;
        }
        let body_raw = ov.text.as_deref().unwrap_or("").trim();
        if body_raw.is_empty() || ov.duration_sec <= 0.05 {
            continue;
        }
        let st = ov.timeline_start.max(0.0);
        let en = st + ov.duration_sec.max(0.2);
        let px = ((width as f64) * ov.x.clamp(0.05, 0.95)).round() as u32;
        let py = ((height as f64) * ov.y.clamp(0.05, 0.95)).round() as u32;
        let fs = (ov.font_size.unwrap_or(28.0) * (width.min(height) as f64 / 720.0))
            .round()
            .clamp(16.0, 64.0) as u32;
        let tc = hex_to_ass_color(ov.text_color.as_deref(), "FFFFFF");
        let bc = hex_to_ass_color(ov.bg_color.as_deref(), "17191D");
        let alpha_val = ((1.0 - ov.opacity.clamp(0.05, 1.0)) * 255.0).round() as u8;
        let body = escape_ass_text(body_raw);
        let style_kind = ov.text_style.as_deref().unwrap_or("headline");
        let is_float = matches!(style_kind, "headline" | "clean" | "kinetic");
        let (style_name, tag) = if is_float {
            (
                "TextFloat",
                format!(
                    "{{\\an5\\pos({px},{py})\\fs{fs}\\fsp3\\1c{tc}\\3c&H000F141E&\\4c&H00080B10&\\bord2.2\\shad2.5\\alpha&H{alpha_val:02X}&\\fad(90,120)}}"
                ),
            )
        } else {
            (
                "TextBox",
                format!(
                    "{{\\an5\\pos({px},{py})\\fs{fs}\\1c{tc}\\3c{bc}\\4c{bc}\\3a&H28&\\alpha&H{alpha_val:02X}&\\fad(50,70)}}"
                ),
            )
        };
        text_events.push(format!(
            "Dialogue: 1,{},{},{style_name},,0,0,0,,{tag}{body}",
            ass_time(st),
            ass_time(en),
        ));
    }

    let base_subs = if include_subtitles {
        build_nle_ass_subtitles(cues, preset, width, height)
    } else {
        None
    };

    if text_events.is_empty() {
        return base_subs;
    }

    let overlay_styles = concat!(
        "Style: TextBox,Microsoft YaHei,28,&H00FFFFFF,&H00FFFFFF,&H0017191D,&H0017191D,-1,0,0,0,100,100,2,0,3,6,0,5,20,20,20,1\n",
        "Style: TextFloat,Microsoft YaHei,36,&H00FFFFFF,&H00FFFFFF,&H000F141E,&H88080B10,-1,0,0,0,100,100,3,0,1,2.2,2.5,5,24,24,24,1\n"
    );

    if let Some(mut ass) = base_subs {
        ass = ass.replace(
            "Style: Default,",
            &format!("{overlay_styles}Style: Default,"),
        );
        ass.push_str(&text_events.join("\n"));
        ass.push('\n');
        Some(ass)
    } else {
        Some(format!(
            "[Script Info]\nScriptType: v4.00+\nPlayResX: {width}\nPlayResY: {height}\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n{overlay_styles}\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n{}\n",
            text_events.join("\n")
        ))
    }
}

fn build_nle_ass_subtitles(
    cues: &[NleSubtitleCueInput],
    preset: &str,
    width: u32,
    height: u32,
) -> Option<String> {
    if cues.is_empty() || preset == "none" {
        return None;
    }
    let is_portrait = height > width;
    let min_edge = width.min(height) as f64;
    let font_size = match preset {
        "douyin" => (min_edge * 0.052).round().clamp(24.0, 58.0) as u32,
        "xhs" => (min_edge * 0.046).round().clamp(22.0, 52.0) as u32,
        "editorial" => (min_edge * 0.036).round().clamp(18.0, 38.0) as u32,
        _ => (min_edge * 0.042).round().clamp(20.0, 48.0) as u32,
    };
    let margin_v = match (preset, is_portrait) {
        ("douyin", true) => ((height as f64) * 0.20).round() as u32,
        ("xhs", true) => ((height as f64) * 0.16).round() as u32,
        ("editorial", true) => ((height as f64) * 0.042).round() as u32,
        ("editorial", false) => ((height as f64) * 0.05).round() as u32,
        (_, true) => ((height as f64) * 0.14).round() as u32,
        (_, false) => ((height as f64) * 0.08).round() as u32,
    };
    let margin_h = ((width as f64) * 0.08).round() as u32;
    let usable_w = ((width as f64) - (margin_h as f64) * 2.0).max(200.0);
    let max_line_units = (usable_w / ((font_size as f64) * 1.12)).floor().clamp(11.0, 26.0);

    let char_units = |ch: char| -> f64 {
        if ch.is_ascii() { 0.55 } else { 1.0 }
    };
    let str_units = |s: &str| -> f64 { s.chars().map(char_units).sum() };
    let wrap_plain_cjk = |raw: &str| -> String {
        let chars: Vec<char> = raw.chars().collect();
        let mut out = String::with_capacity(raw.len() + 16);
        let mut line_u = 0.0_f64;
        for (i, &ch) in chars.iter().enumerate() {
            if ch == '\n' {
                out.push_str("\\N");
                line_u = 0.0;
                continue;
            }
            if ch == '\r' {
                continue;
            }
            let u = char_units(ch);
            if line_u > 0.0 && line_u + u > max_line_units {
                out.push_str("\\N");
                line_u = 0.0;
            }
            out.push_str(&escape_ass_text(&ch.to_string()));
            line_u += u;
            let is_pause_punct = matches!(ch, '，' | '、' | '。' | '！' | '？' | '；' | '：');
            if is_pause_punct && line_u >= max_line_units * 0.65 && i + 1 < chars.len() {
                out.push_str("\\N");
                line_u = 0.0;
            }
        }
        out
    };

    // 词级卡拉OK：PrimaryColour 为已读亮色，SecondaryColour 为待读底色
    let (primary, secondary, outline, outline_w, shadow, anim_tag) = match preset {
        "xhs" => (
            "&H006BB8FF",
            "&H00FFFFFF",
            "&H5016181C",
            2,
            3,
            "{\\fad(100,80)}",
        ),
        "cinema" => (
            "&H008CE0FF",
            "&H00F0F4F7",
            "&H40101216",
            2,
            2,
            "{\\fad(140,120)}",
        ),
        "editorial" => (
            "&H008CD2FF",
            "&H00FFFFFF",
            "&H35121418",
            2,
            2,
            "{\\fad(90,80)}",
        ),
        "classic" => (
            "&H00FFFFFF",
            "&H00FFFFFF",
            "&H00111318",
            2,
            1,
            "",
        ),
        _ => (
            "&H004CD4FF",
            "&H00FFFFFF",
            "&H20121418",
            3,
            3,
            "{\\fad(60,60)\\fscx96\\fscy96\\t(0,100,\\fscx100\\fscy100)}",
        ),
    };

    let mut events = Vec::with_capacity(cues.len());
    for cue in cues {
        let text = cue.text.trim();
        if text.is_empty() || cue.end <= cue.start + 0.02 {
            continue;
        }
        let body = if !cue.words.is_empty() {
            let mut k_buf = String::new();
            let mut cursor = cue.start;
            let mut line_u = 0.0_f64;
            for (wi, w) in cue.words.iter().enumerate() {
                let ws = w.start.max(cursor);
                let gap_cs = ((ws - cursor).max(0.0) * 100.0).round() as u32;
                if gap_cs > 0 {
                    k_buf.push_str(&format!("{{\\k{gap_cs}}}"));
                }
                let dur_cs = ((w.end - ws).max(0.04) * 100.0).round() as u32;
                let w_units = str_units(&w.word);
                if line_u > 0.0 && line_u + w_units > max_line_units {
                    k_buf.push_str("\\N");
                    line_u = 0.0;
                }
                if w_units > max_line_units {
                    k_buf.push_str(&format!("{{\\kf{dur_cs}}}{}", wrap_plain_cjk(&w.word)));
                    line_u = str_units(&w.word) % max_line_units;
                } else {
                    k_buf.push_str(&format!("{{\\kf{dur_cs}}}{}", escape_ass_text(&w.word)));
                    line_u += w_units;
                    if let Some(last_ch) = w.word.chars().last() {
                        let is_pause = matches!(last_ch, '，' | '、' | '。' | '！' | '？' | '；' | '：');
                        if is_pause && line_u >= max_line_units * 0.65 && wi + 1 < cue.words.len() {
                            k_buf.push_str("\\N");
                            line_u = 0.0;
                        }
                    }
                }
                cursor = w.end.max(ws);
            }
            if !anim_tag.is_empty() {
                format!("{anim_tag}{k_buf}")
            } else {
                k_buf
            }
        } else {
            let escaped = wrap_plain_cjk(text);
            if !anim_tag.is_empty() {
                format!("{anim_tag}{{\\c{secondary}}}{escaped}")
            } else {
                escaped
            }
        };
        events.push(format!(
            "Dialogue: 0,{},{},Default,,0,0,0,,{body}",
            ass_time(cue.start),
            ass_time(cue.end),
        ));
    }

    if events.is_empty() {
        return None;
    }

    Some(format!(
        "[Script Info]\nScriptType: v4.00+\nPlayResX: {width}\nPlayResY: {height}\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,Microsoft YaHei,{font_size},{primary},{secondary},{outline},&H60000000,-1,0,0,0,100,100,1,0,1,{outline_w},{shadow},2,{margin_h},{margin_h},{margin_v},1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n{}\n",
        events.join("\n")
    ))
}

fn atempo_chain(speed: f64) -> String {
    let s = speed.clamp(0.5, 2.0);
    if (s - 1.0).abs() < 0.01 {
        return String::new();
    }
    format!(",atempo={s:.3}")
}

fn clip_color_filter_chain(clip: &NleVideoClipInput) -> String {
    let b = clip.brightness.unwrap_or(0.0).clamp(-0.35, 0.35);
    let mut c = clip.contrast.unwrap_or(1.0).clamp(0.5, 1.8);
    let mut s = clip.saturation.unwrap_or(1.0).clamp(0.0, 2.2);
    let mut balance = "";
    match clip.color_preset.as_deref().unwrap_or("none") {
        "warm_film" => {
            s *= 1.1;
            c *= 1.06;
            balance = ",colorbalance=rs=0.06:gs=0.02:bs=-0.05";
        }
        "cool_tech" => {
            c *= 1.1;
            s *= 0.92;
            balance = ",colorbalance=rs=-0.04:gs=0.0:bs=0.06";
        }
        "vivid" => {
            s *= 1.28;
            c *= 1.08;
        }
        "bw" => {
            s = 0.0;
            c *= 1.15;
        }
        _ => {}
    }
    let eq_changed = b.abs() > 0.005 || (c - 1.0).abs() > 0.005 || (s - 1.0).abs() > 0.005;
    if !eq_changed && balance.is_empty() {
        String::new()
    } else {
        format!(",eq=brightness={b:.3}:contrast={c:.3}:saturation={s:.3}{balance}")
    }
}

fn build_clip_spatial_stage(
    in_tag: &str,
    idx: usize,
    clip: &NleVideoClipInput,
    width: u32,
    height: u32,
    parts: &mut Vec<String>,
) -> String {
    let scale_fac = clip.scale.unwrap_or(1.0).clamp(0.5, 2.5);
    let ox_pct = clip.offset_x.unwrap_or(0.0).clamp(-0.5, 0.5);
    let oy_pct = clip.offset_y.unwrap_or(0.0).clamp(-0.5, 0.5);
    let has_transform =
        (scale_fac - 1.0).abs() > 0.01 || ox_pct.abs() > 0.005 || oy_pct.abs() > 0.005;

    let is_blur = clip.fit == "blur_fill";
    let is_contain = clip.fit == "contain";

    if !is_blur && !has_transform {
        let ratio_mode = if is_contain { "decrease" } else { "increase" };
        let fit_chain = if is_contain {
            format!("pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:color=0x111318")
        } else {
            format!("crop={width}:{height}")
        };
        let out_tag = format!("[fit{idx}]");
        parts.push(format!(
            "{in_tag}scale={width}:{height}:force_original_aspect_ratio={ratio_mode}:flags=lanczos,{fit_chain},setsar=1{out_tag}"
        ));
        return out_tag;
    }

    let bg_tag = format!("[bgraw{idx}]");
    let fg_tag = format!("[fgraw{idx}]");
    parts.push(format!("{in_tag}split=2{bg_tag}{fg_tag}"));

    let bg_ready = format!("[bgb{idx}]");
    if is_blur {
        let blur_r = (width.min(height) / 18).clamp(4, 24);
        parts.push(format!(
            "{bg_tag}scale={width}:{height}:force_original_aspect_ratio=increase:flags=lanczos,crop={width}:{height},boxblur={blur_r}:3,eq=brightness=-0.08,setsar=1{bg_ready}"
        ));
    } else {
        parts.push(format!(
            "{bg_tag}scale={width}:{height}:force_original_aspect_ratio=increase:flags=lanczos,crop={width}:{height},drawbox=x=0:y=0:w=iw:h=ih:color=0x111318:t=fill,setsar=1{bg_ready}"
        ));
    }

    let fg_w = (((width as f64 * scale_fac).round() as u32).max(16).min(width * 3)) & !1;
    let fg_h = (((height as f64 * scale_fac).round() as u32).max(16).min(height * 3)) & !1;
    let fg_ratio_mode = if is_blur || is_contain {
        "decrease"
    } else {
        "increase"
    };
    let fg_ready = format!("[fgs{idx}]");
    parts.push(format!(
        "{fg_tag}scale={fg_w}:{fg_h}:force_original_aspect_ratio={fg_ratio_mode}:flags=lanczos,setsar=1{fg_ready}"
    ));

    let ox_px = (ox_pct * width as f64).round();
    let oy_px = (oy_pct * height as f64).round();
    let out_tag = format!("[fit{idx}]");
    parts.push(format!(
        "{bg_ready}{fg_ready}overlay=(W-w)/2+({ox_px:.0}):(H-h)/2+({oy_px:.0}){out_tag}"
    ));
    out_tag
}

/// 生成多轨 NLE FFmpeg `filter_complex` 与预期成片总时长。
pub fn build_nle_filter_graph(
    req: &NleRenderRequest,
    clip_has_audio: &[bool],
    width: u32,
    height: u32,
    fps: u32,
    ass_path: Option<&Path>,
) -> Result<(String, f64, String, String), String> {
    if req.clips.is_empty() {
        return Err("主视频轨道 V1 至少需要 1 个片段".to_owned());
    }
    let mut parts: Vec<String> = Vec::new();
    let mut out_durations: Vec<f64> = Vec::with_capacity(req.clips.len());
    let mut input_idx: usize = 0;

    for (idx, clip) in req.clips.iter().enumerate() {
        let main_in = input_idx;
        let is_img = clip.media_type == "image";
        let speed = clip.speed.clamp(0.5, 2.0);
        let raw_span = (clip.source_end - clip.source_start).max(0.1);
        let out_dur = if is_img { raw_span } else { raw_span / speed };
        out_durations.push(out_dur);

        let eq_chain = clip_color_filter_chain(clip);

        if is_img {
            let frames = ((out_dur * fps as f64).round() as u32).max(1);
            if has_image_motion(clip) {
                // 等比 2x 过采样空间再做 zoompan 下采样，保持目标画幅比例同时彻底消除先缩再放发糊
                let os_scale = (3840.0_f64 / width.max(height).max(1) as f64)
                    .min(2.0)
                    .max(1.0);
                let os_w = ((width as f64 * os_scale).round() as u32).max(width) & !1;
                let os_h = ((height as f64 * os_scale).round() as u32).max(height) & !1;
                let fit_tag = build_clip_spatial_stage(
                    &format!("[{main_in}:v]"),
                    idx,
                    clip,
                    os_w,
                    os_h,
                    &mut parts,
                );
                let motion_filter = match clip.motion_preset.as_deref().unwrap_or("none") {
                    "zoom_in" => format!(
                        "zoompan=z='min(1.16,1+0.16*on/{frames})':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d={frames}:s={width}x{height}:fps={fps}"
                    ),
                    "zoom_out" => format!(
                        "zoompan=z='max(1.0,1.16-0.16*on/{frames})':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d={frames}:s={width}x{height}:fps={fps}"
                    ),
                    "pan_left" => format!(
                        "zoompan=z='1.12':x='(iw-iw/zoom)*(1-min(1,on/{frames}))':y='ih/2-(ih/zoom/2)':d={frames}:s={width}x{height}:fps={fps}"
                    ),
                    _ => format!(
                        "zoompan=z='1.12':x='(iw-iw/zoom)*min(1,on/{frames})':y='ih/2-(ih/zoom/2)':d={frames}:s={width}x{height}:fps={fps}"
                    ),
                };
                parts.push(format!(
                    "{fit_tag}{motion_filter},unsharp=3:3:0.30:3:3:0.0{eq_chain},setsar=1,settb=1/90000,format=yuv420p[v{idx}]"
                ));
            } else {
                let fit_tag = build_clip_spatial_stage(
                    &format!("[{main_in}:v]"),
                    idx,
                    clip,
                    width,
                    height,
                    &mut parts,
                );
                parts.push(format!(
                    "{fit_tag}fps={fps},unsharp=3:3:0.30:3:3:0.0{eq_chain},setsar=1,settb=1/90000,format=yuv420p[v{idx}]"
                ));
            }
            parts.push(format!(
                "anullsrc=channel_layout=stereo:sample_rate=48000,atrim=duration={out_dur:.3}[a{idx}]"
            ));
        } else {
            let trim_tag = format!("[vtrim{idx}]");
            parts.push(format!(
                "[{main_in}:v]trim=start={:.3}:end={:.3},setpts=(PTS-STARTPTS)/{speed:.4}{trim_tag}",
                clip.source_start.max(0.0),
                clip.source_end.max(clip.source_start + 0.1),
            ));
            let fit_tag = build_clip_spatial_stage(
                &trim_tag,
                idx,
                clip,
                width,
                height,
                &mut parts,
            );
            let pre_impact_tag = format!("[vpre{idx}]");
            if has_split_companion(clip) {
                let comp_in = main_in + 1;
                input_idx += 1;
                let third_in_opt = if has_third_split_clip(clip) {
                    let ti = comp_in + 1;
                    input_idx += 1;
                    Some(ti)
                } else {
                    None
                };
                let comp_start = clip.companion_source_start.unwrap_or(0.0).max(0.0);
                let comp_end = clip
                    .companion_source_end
                    .unwrap_or(comp_start + out_dur)
                    .max(comp_start + 0.1);
                let comp_span = (comp_end - comp_start).max(0.1);
                let comp_speed = (comp_span / out_dur).clamp(0.5, 2.0);
                let comp_eq = clip_color_filter_chain(&NleVideoClipInput {
                    color_preset: clip.companion_color_preset.clone(),
                    ..Default::default()
                });
                let main_sp = format!("[spmain{idx}]");
                let comp_sp = format!("[spcomp{idx}]");
                parts.push(format!(
                    "{fit_tag}fps={fps},tpad=stop_mode=clone:stop_duration=1.0,trim=duration={out_dur:.3},setpts=PTS-STARTPTS,unsharp=3:3:0.30:3:3:0.0{eq_chain},setsar=1{main_sp}"
                ));
                parts.push(format!(
                    "[{comp_in}:v]trim=start={comp_start:.3}:end={comp_end:.3},setpts=(PTS-STARTPTS)/{comp_speed:.4},scale={width}:{height}:force_original_aspect_ratio=increase:flags=lanczos,crop={width}:{height},fps={fps},tpad=stop_mode=clone:stop_duration=1.0,trim=duration={out_dur:.3},setpts=PTS-STARTPTS{comp_eq},setsar=1{comp_sp}"
                ));
                let slide_d = (out_dur * 0.35).clamp(0.22, 0.42);
                match clip.split_mode.as_deref().unwrap_or("diag_slash") {
                    "split_tb" => {
                        let gap = 8_u32;
                        let h_half = ((height.saturating_sub(gap)) / 2) & !1;
                        let bot_y = height.saturating_sub(h_half);
                        let bar_y = h_half;
                        let line_y = h_half + gap / 2 - 1;
                        parts.push(format!(
                            "color=c=#0B0E14:s={width}x{height}:r={fps}:d={out_dur:.3}[spbg{idx}]"
                        ));
                        parts.push(format!(
                            "{main_sp}crop={width}:{h_half}:0:trunc((ih-{h_half})*0.30)[spt{idx}]"
                        ));
                        parts.push(format!(
                            "{comp_sp}crop={width}:{h_half}:0:trunc((ih-{h_half})*0.34)[spb{idx}]"
                        ));
                        parts.push(format!(
                            "[spbg{idx}][spt{idx}]overlay=x='if(lt(t,{slide_d:.3}),-{width}*pow(1-t/{slide_d:.3},3),0)':y=0[spst{idx}]"
                        ));
                        parts.push(format!(
                            "[spst{idx}][spb{idx}]overlay=x='if(lt(t,{slide_d:.3}),{width}*pow(1-t/{slide_d:.3},3),0)':y={bot_y},drawbox=x=0:y={bar_y}:w={width}:h={gap}:color=#0B0E14:t=fill,drawbox=x=0:y={line_y}:w={width}:h=2:color=white@0.95:t=fill,setsar=1{pre_impact_tag}"
                        ));
                    }
                    "split_tb_merge" => {
                        let hold_t = (out_dur * 0.48).clamp(0.42, 0.85);
                        let merge_d = (out_dur * 0.34).clamp(0.26, 0.46);
                        let merge_end = hold_t + merge_d;
                        let lift_y = (height / 6) & !1;
                        parts.push(format!(
                            "color=c=#0B0E14:s={width}x{height}:r={fps}:d={out_dur:.3}[tmbg{idx}]"
                        ));
                        parts.push(format!(
                            "[tmbg{idx}]{main_sp}overlay=x=0:y=-{lift_y},format=gbrp[dga{idx}]"
                        ));
                        parts.push(format!("{comp_sp}format=gbrp[dgb{idx}]"));
                        parts.push(format!(
                            "[dga{idx}][dgb{idx}]blend=all_expr='if(lt(T,{hold_t:.3}),if(lt(abs(Y-H/2),2.5),255,if(gt(Y,H/2),B,A)),if(lt(T,{merge_end:.3}),if(lt(abs(Y-H/2*(1-pow((T-{hold_t:.3})/{merge_d:.3},2))),2.5),255,if(gt(Y,H/2*(1-pow((T-{hold_t:.3})/{merge_d:.3},2))),B,A)),B))',setsar=1,format=yuv420p{pre_impact_tag}"
                        ));
                    }
                    "triptych_3" => {
                        let gap = 10_u32;
                        let panel_w = ((width.saturating_sub(gap * 2)) / 3) & !1;
                        let x2 = panel_w + gap;
                        let x3 = width.saturating_sub(panel_w);
                        let drop_d = 0.24_f64;
                        let s2 = 0.16_f64;
                        let s3 = 0.34_f64;
                        parts.push(format!(
                            "color=c=#0A0D14:s={width}x{height}:r={fps}:d={out_dur:.3}[trbg{idx}]"
                        ));
                        if let Some(ti) = third_in_opt {
                            let t_start = clip.third_source_start.unwrap_or(0.0).max(0.0);
                            let t_end = clip
                                .third_source_end
                                .unwrap_or(t_start + out_dur)
                                .max(t_start + 0.1);
                            let t_span = (t_end - t_start).max(0.1);
                            let t_speed = (t_span / out_dur).clamp(0.5, 2.0);
                            let t_eq = clip_color_filter_chain(&NleVideoClipInput {
                                color_preset: clip.third_color_preset.clone(),
                                ..Default::default()
                            });
                            parts.push(format!(
                                "{main_sp}crop={panel_w}:{height}:trunc((iw-{panel_w})*0.50):0[tp1_{idx}]"
                            ));
                            parts.push(format!(
                                "[{ti}:v]trim=start={t_start:.3}:end={t_end:.3},setpts=(PTS-STARTPTS)/{t_speed:.4},scale={width}:{height}:force_original_aspect_ratio=increase:flags=lanczos,crop={width}:{height},fps={fps},tpad=stop_mode=clone:stop_duration=1.0,trim=duration={out_dur:.3},setpts=PTS-STARTPTS{t_eq},setsar=1,crop={panel_w}:{height}:trunc((iw-{panel_w})*0.50):0[tp3_{idx}]"
                            ));
                        } else {
                            parts.push(format!(
                                "{main_sp}split=2[tm1_{idx}][tm3_{idx}]"
                            ));
                            parts.push(format!(
                                "[tm1_{idx}]crop={panel_w}:{height}:trunc((iw-{panel_w})*0.35):0[tp1_{idx}]"
                            ));
                            parts.push(format!(
                                "[tm3_{idx}]crop={panel_w}:{height}:trunc((iw-{panel_w})*0.65):0[tp3_{idx}]"
                            ));
                        }
                        parts.push(format!(
                            "{comp_sp}crop={panel_w}:{height}:trunc((iw-{panel_w})*0.50):0[tp2_{idx}]"
                        ));
                        parts.push(format!(
                            "[trbg{idx}][tp1_{idx}]overlay=x=0:y='if(lt(t,{drop_d:.3}),-{height}*pow(1-t/{drop_d:.3},3),0)'[tro1_{idx}]"
                        ));
                        parts.push(format!(
                            "[tro1_{idx}][tp2_{idx}]overlay=x={x2}:y='if(lt(t,{s2:.3}),{height},if(lt(t,{s2_end:.3}),{height}*pow(1-(t-{s2:.3})/{drop_d:.3},3),0))'[tro2_{idx}]",
                            s2_end = s2 + drop_d
                        ));
                        parts.push(format!(
                            "[tro2_{idx}][tp3_{idx}]overlay=x={x3}:y='if(lt(t,{s3:.3}),-{height},if(lt(t,{s3_end:.3}),-{height}*pow(1-(t-{s3:.3})/{drop_d:.3},3),0))',setsar=1{pre_impact_tag}",
                            s3_end = s3 + drop_d
                        ));
                    }
                    "split_lr" => {
                        let gap = 8_u32;
                        let w_half = ((width.saturating_sub(gap)) / 2) & !1;
                        let right_x = width.saturating_sub(w_half);
                        let bar_x = w_half;
                        let line_x = w_half + gap / 2 - 1;
                        parts.push(format!(
                            "color=c=#0B0E14:s={width}x{height}:r={fps}:d={out_dur:.3}[spbg{idx}]"
                        ));
                        parts.push(format!(
                            "{main_sp}crop={w_half}:{height}:trunc((iw-{w_half})*0.50):0[spl{idx}]"
                        ));
                        parts.push(format!(
                            "{comp_sp}crop={w_half}:{height}:trunc((iw-{w_half})*0.50):0[spr{idx}]"
                        ));
                        parts.push(format!(
                            "[spbg{idx}][spl{idx}]overlay=x=0:y='if(lt(t,{slide_d:.3}),-{height}*pow(1-t/{slide_d:.3},3),0)'[spsl{idx}]"
                        ));
                        parts.push(format!(
                            "[spsl{idx}][spr{idx}]overlay=x={right_x}:y='if(lt(t,{slide_d:.3}),{height}*pow(1-t/{slide_d:.3},3),0)',drawbox=x={bar_x}:y=0:w={gap}:h={height}:color=#0B0E14:t=fill,drawbox=x={line_x}:y=0:w=2:h={height}:color=white@0.95:t=fill,setsar=1{pre_impact_tag}"
                        ));
                    }
                    _ => {
                        let sweep_d = (out_dur * 0.45).clamp(0.28, 0.55);
                        parts.push(format!("{main_sp}format=gbrp[dga{idx}]"));
                        parts.push(format!("{comp_sp}format=gbrp[dgb{idx}]"));
                        parts.push(format!(
                            "[dga{idx}][dgb{idx}]blend=all_expr='if(lt(abs(X-(W*(0.86-0.28*min(1,T/{sweep_d:.3}))-Y*0.44)),2.5),255,if(lt(abs(X-(W*(0.86-0.28*min(1,T/{sweep_d:.3}))-Y*0.44)),7),min(255,if(gt(X,W*(0.86-0.28*min(1,T/{sweep_d:.3}))-Y*0.44),B,A)+75),if(gt(X,W*(0.86-0.28*min(1,T/{sweep_d:.3}))-Y*0.44),B,A)))',setsar=1,format=yuv420p{pre_impact_tag}"
                        ));
                    }
                }
            } else {
                parts.push(format!(
                    "{fit_tag}fps={fps},setpts=PTS-STARTPTS,unsharp=3:3:0.30:3:3:0.0{eq_chain},setsar=1{pre_impact_tag}"
                ));
            }
            apply_clip_impact_fx(&pre_impact_tag, idx, clip, out_dur, width, height, fps, &mut parts);
            if clip_has_audio.get(idx).copied().unwrap_or(false) && clip.volume > 0.005 {
                let vol = clip.volume.clamp(0.0, 2.0);
                let tempo = atempo_chain(speed);
                parts.push(format!(
                    "[{main_in}:a]atrim=start={:.3}:end={:.3},asetpts=PTS-STARTPTS{tempo},aformat=sample_rates=48000:channel_layouts=stereo,volume={vol:.3},apad=whole_dur={out_dur:.3},atrim=duration={out_dur:.3}[a{idx}]",
                    clip.source_start.max(0.0),
                    clip.source_end.max(clip.source_start + 0.1),
                ));
            } else {
                parts.push(format!(
                    "anullsrc=channel_layout=stereo:sample_rate=48000,atrim=duration={out_dur:.3}[a{idx}]"
                ));
            }
        }
        input_idx += 1;
    }

    // 串联 V1（含独立跨镜转场 xfade + acrossfade，或硬切 concat）
    let mut prev_v = "[v0]".to_owned();
    let mut prev_a = "[a0]".to_owned();
    let mut total_dur = out_durations[0];

    for idx in 1..req.clips.len() {
        let prev_clip = &req.clips[idx - 1];
        let curr_dur = out_durations[idx];
        let xfade_opt = nle_xfade_name(&prev_clip.transition_after);
        let req_td = prev_clip.transition_duration.clamp(0.15, 2.0);
        let max_safe = (total_dur * 0.45).min(curr_dur * 0.45);
        if let (Some(xf), true) = (xfade_opt, max_safe >= 0.15) {
            let td = req_td.min(max_safe);
            let offset = (total_dur - td).max(0.0);
            let next_v = format!("[vx{idx}]");
            let next_a = format!("[ax{idx}]");
            parts.push(format!(
                "{prev_v}[v{idx}]xfade=transition={xf}:duration={td:.3}:offset={offset:.3},settb=1/90000{next_v}"
            ));
            parts.push(format!(
                "{prev_a}[a{idx}]acrossfade=d={td:.3}{next_a}"
            ));
            total_dur = total_dur + curr_dur - td;
            prev_v = next_v;
            prev_a = next_a;
        } else {
            let raw_vc = format!("[vraw{idx}]");
            let next_v = format!("[vx{idx}]");
            let next_a = format!("[ax{idx}]");
            parts.push(format!(
                "{prev_v}{prev_a}[v{idx}][a{idx}]concat=n=2:v=1:a=1{raw_vc}{next_a}"
            ));
            parts.push(format!("{raw_vc}settb=1/90000{next_v}"));
            total_dur += curr_dur;
            prev_v = next_v;
            prev_a = next_a;
        }
    }

    if total_dur > MAX_NLE_SECONDS {
        return Err(format!("成片总时长 {total_dur:.1}s 超过上限 {MAX_NLE_SECONDS:.0}s"));
    }

    // A1 独立口播轨混入人声层 [speech_mix]：先填充/定长 V1 音轨并使用 duration=longest，避免短流截断后续口播
    parts.push(format!(
        "{prev_a}apad=whole_dur={total_dur:.3},atrim=duration={total_dur:.3}[va_pad]"
    ));
    let mut speech_inputs: Vec<String> = vec!["[va_pad]".to_owned()];
    for (j, vo) in req.voiceover_clips.iter().enumerate() {
        let delay_ms = (vo.timeline_start.max(0.0) * 1000.0).round() as u64;
        let span = (vo.source_end - vo.source_start).max(0.1);
        let vol = vo.volume.clamp(0.0, 2.5);
        let mut chain = format!(
            "[{input_idx}:a]atrim=start={:.3}:end={:.3},asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo,volume={vol:.3}",
            vo.source_start.max(0.0),
            vo.source_end.max(vo.source_start + 0.1),
        );
        if vo.fade_in > 0.02 {
            chain.push_str(&format!(",afade=t=in:st=0:d={:.3}", vo.fade_in.min(span * 0.4)));
        }
        if vo.fade_out > 0.02 {
            let st = (span - vo.fade_out.min(span * 0.4)).max(0.0);
            chain.push_str(&format!(",afade=t=out:st={st:.3}:d={:.3}", vo.fade_out.min(span * 0.4)));
        }
        if delay_ms > 0 {
            chain.push_str(&format!(",adelay={delay_ms}|{delay_ms}"));
        }
        let lbl = format!("[vo{j}]");
        chain.push_str(&lbl);
        parts.push(chain);
        speech_inputs.push(lbl);
        input_idx += 1;
    }

    let speech_label = if speech_inputs.len() > 1 {
        parts.push(format!(
            "{}amix=inputs={}:duration=longest:normalize=0,apad=whole_dur={total_dur:.3},atrim=duration={total_dur:.3}[speech_mix]",
            speech_inputs.join(""),
            speech_inputs.len(),
        ));
        "[speech_mix]".to_owned()
    } else {
        speech_inputs.into_iter().next().unwrap()
    };

    // A2 BGM 配乐轨 + Drop 前抽真空（silence_drop_ranges 仅压低非 SFX 音乐）+ 口播自动压低（Ducking）
    let final_audio_label = if req.bgm_clips.is_empty() {
        speech_label
    } else {
        let mut music_inputs = Vec::new();
        let mut sfx_inputs = Vec::new();
        let mut any_duck = false;
        for (k, bgm) in req.bgm_clips.iter().enumerate() {
            let is_sfx = bgm
                .role
                .as_deref()
                .map(|r| r.eq_ignore_ascii_case("sfx"))
                .unwrap_or(false);
            if !is_sfx && bgm.duck_on_speech {
                any_duck = true;
            }
            let delay_ms = (bgm.timeline_start.max(0.0) * 1000.0).round() as u64;
            let span = (bgm.source_end - bgm.source_start).max(0.1);
            let vol = bgm.volume.clamp(0.0, 2.0);
            let mut chain = format!(
                "[{input_idx}:a]atrim=start={:.3}:end={:.3},asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo,volume={vol:.3}",
                bgm.source_start.max(0.0),
                bgm.source_end.max(bgm.source_start + 0.1),
            );
            if bgm.fade_in > 0.02 {
                chain.push_str(&format!(",afade=t=in:st=0:d={:.3}", bgm.fade_in.min(span * 0.4)));
            }
            if bgm.fade_out > 0.02 {
                let st = (span - bgm.fade_out.min(span * 0.4)).max(0.0);
                chain.push_str(&format!(",afade=t=out:st={st:.3}:d={:.3}", bgm.fade_out.min(span * 0.4)));
            }
            if delay_ms > 0 {
                chain.push_str(&format!(",adelay={delay_ms}|{delay_ms}"));
            }
            let lbl = format!("[bgm{k}]");
            chain.push_str(&lbl);
            parts.push(chain);
            if is_sfx {
                sfx_inputs.push(lbl);
            } else {
                music_inputs.push(lbl);
            }
            input_idx += 1;
        }

        let silence_expr_terms: Vec<String> = req
            .silence_drop_ranges
            .iter()
            .filter(|r| r.start_sec.is_finite() && r.end_sec.is_finite() && r.end_sec > r.start_sec + 0.02)
            .map(|r| format!("between(t,{:.3},{:.3})", r.start_sec.max(0.0), r.end_sec.max(0.0)))
            .collect();

        let music_label = if music_inputs.is_empty() {
            None
        } else {
            let base_lbl = if music_inputs.len() > 1 {
                parts.push(format!(
                    "{}amix=inputs={}:duration=longest:normalize=0,apad=whole_dur={total_dur:.3},atrim=duration={total_dur:.3}[bgm_music_raw]",
                    music_inputs.join(""),
                    music_inputs.len(),
                ));
                "[bgm_music_raw]".to_owned()
            } else {
                let lbl = music_inputs.into_iter().next().unwrap();
                parts.push(format!("{lbl}apad=whole_dur={total_dur:.3},atrim=duration={total_dur:.3}[bgm_music_raw]"));
                "[bgm_music_raw]".to_owned()
            };
            if silence_expr_terms.is_empty() {
                Some(base_lbl)
            } else {
                parts.push(format!(
                    "{base_lbl}volume='if(gt({},0),0.04,1)':eval=frame[bgm_music_drop]",
                    silence_expr_terms.join("+"),
                ));
                Some("[bgm_music_drop]".to_owned())
            }
        };

        let sfx_label = if sfx_inputs.is_empty() {
            None
        } else if sfx_inputs.len() > 1 {
            parts.push(format!(
                "{}amix=inputs={}:duration=longest:normalize=0,apad=whole_dur={total_dur:.3},atrim=duration={total_dur:.3}[sfx_mix]",
                sfx_inputs.join(""),
                sfx_inputs.len(),
            ));
            Some("[sfx_mix]".to_owned())
        } else {
            let lbl = sfx_inputs.into_iter().next().unwrap();
            parts.push(format!("{lbl}apad=whole_dur={total_dur:.3},atrim=duration={total_dur:.3}[sfx_pad]"));
            Some("[sfx_pad]".to_owned())
        };

        let has_any_speech = !req.voiceover_clips.is_empty()
            || clip_has_audio.iter().zip(req.clips.iter()).any(|(has, c)| *has && c.volume > 0.05);

        let bgm_label = match (music_label, sfx_label) {
            (Some(m_lbl), Some(s_lbl)) => {
                let ducked_m = if any_duck && has_any_speech {
                    parts.push(format!("{speech_label}asplit=2[sp_ctrl][sp_main_pre]"));
                    parts.push(format!(
                        "{m_lbl}[sp_ctrl]sidechaincompress=threshold=0.08:ratio=4.5:attack=25:release=320[bgm_duck]"
                    ));
                    "[bgm_duck]".to_owned()
                } else {
                    m_lbl
                };
                parts.push(format!(
                    "{ducked_m}{s_lbl}amix=inputs=2:duration=longest:normalize=0,apad=whole_dur={total_dur:.3},atrim=duration={total_dur:.3}[bgm_all]"
                ));
                if any_duck && has_any_speech {
                    parts.push(format!(
                        "[sp_main_pre][bgm_all]amix=inputs=2:duration=longest:normalize=0,apad=whole_dur={total_dur:.3},atrim=duration={total_dur:.3}[aout]"
                    ));
                    "[aout]".to_owned()
                } else {
                    parts.push(format!(
                        "{speech_label}[bgm_all]amix=inputs=2:duration=longest:normalize=0,apad=whole_dur={total_dur:.3},atrim=duration={total_dur:.3}[aout]"
                    ));
                    "[aout]".to_owned()
                }
            }
            (Some(m_lbl), None) => {
                if any_duck && has_any_speech {
                    parts.push(format!("{speech_label}asplit=2[sp_ctrl][sp_main]"));
                    parts.push(format!(
                        "{m_lbl}[sp_ctrl]sidechaincompress=threshold=0.08:ratio=4.5:attack=25:release=320[bgm_duck]"
                    ));
                    parts.push(format!(
                        "[sp_main][bgm_duck]amix=inputs=2:duration=longest:normalize=0,apad=whole_dur={total_dur:.3},atrim=duration={total_dur:.3}[aout]"
                    ));
                } else {
                    parts.push(format!(
                        "{speech_label}{m_lbl}amix=inputs=2:duration=longest:normalize=0,apad=whole_dur={total_dur:.3},atrim=duration={total_dur:.3}[aout]"
                    ));
                }
                "[aout]".to_owned()
            }
            (None, Some(s_lbl)) => {
                parts.push(format!(
                    "{speech_label}{s_lbl}amix=inputs=2:duration=longest:normalize=0,apad=whole_dur={total_dur:.3},atrim=duration={total_dur:.3}[aout]"
                ));
                "[aout]".to_owned()
            }
            (None, None) => speech_label,
        };
        bgm_label
    };

    // 音频母带 EBU R128 响度归一化（确保口播、BGM、原片音频混音后响度均衡不爆音）
    let has_real_audio = !req.bgm_clips.is_empty()
        || !req.voiceover_clips.is_empty()
        || clip_has_audio
            .iter()
            .zip(req.clips.iter())
            .any(|(has, c)| *has && c.volume > 0.005);
    let final_audio_label = if has_real_audio {
        parts.push(format!(
            "{final_audio_label}loudnorm=I=-16:TP=-1.5:LRA=11[amaster]"
        ));
        "[amaster]".to_owned()
    } else {
        final_audio_label
    };

    // V2 贴纸 / 画中画叠加层（置于 T1 字幕与花字 ASS 烧录下方；text 类型走 ASS 渲染不占 -i）
    let mut video_after_overlays = prev_v;
    for (m, ov) in req.overlays.iter().enumerate() {
        if ov.media_type == "text" {
            continue;
        }
        let st = ov.timeline_start.max(0.0);
        let dur = ov.duration_sec.max(0.2);
        let en = st + dur;
        let ov_w = ((width as f64 * ov.scale.clamp(0.1, 1.0)).round() as u32).max(32) & !1;
        let alpha = ov.opacity.clamp(0.05, 1.0);
        let x_n = ov.x.clamp(0.0, 1.0);
        let y_n = ov.y.clamp(0.0, 1.0);
        parts.push(format!(
            "[{input_idx}:v]trim=start=0:end={dur:.3},setpts=PTS-STARTPTS+{st:.3}/TB,scale={ov_w}:-2:flags=lanczos,format=rgba,colorchannelmixer=aa={alpha:.3}[ov{m}]"
        ));
        let next_v = format!("[vov{m}]");
        parts.push(format!(
            "{video_after_overlays}[ov{m}]overlay=x='round({width}*{x_n:.4}-w/2)':y='round({height}*{y_n:.4}-h/2)':enable='between(t,{st:.3},{en:.3})':eof_action=pass{next_v}"
        ));
        video_after_overlays = next_v;
        input_idx += 1;
    }

    // T1 字幕硬烧（ASS）
    let final_video_label = if let Some(ass) = ass_path {
        let escaped = ass.to_string_lossy().replace('\\', "/").replace(':', "\\:");
        parts.push(format!("{video_after_overlays}ass='{escaped}'[outv]"));
        "[outv]".to_owned()
    } else {
        video_after_overlays
    };

    Ok((parts.join(";"), total_dur, final_video_label, final_audio_label))
}

fn build_srt_text(cues: &[NleSubtitleCueInput]) -> String {
    let fmt = |sec: f64| {
        let ms = (sec.max(0.0) * 1000.0).round() as u64;
        let h = ms / 3_600_000;
        let m = (ms / 60_000) % 60;
        let s = (ms / 1000) % 60;
        let rem = ms % 1000;
        format!("{h:02}:{m:02}:{s:02},{rem:03}")
    };
    let mut lines = Vec::new();
    let mut idx = 1usize;
    for c in cues {
        let txt = c.text.trim();
        if txt.is_empty() || c.end <= c.start + 0.02 {
            continue;
        }
        let body = if let Some(sp) = c.speaker.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            format!("[{sp}] {txt}")
        } else {
            txt.to_owned()
        };
        lines.push(format!("{idx}\n{} --> {}\n{body}\n", fmt(c.start), fmt(c.end)));
        idx += 1;
    }
    lines.join("\n")
}

/// 执行多轨 NLE 成片渲染（带真实进度文件、取消保护与导出后 `ffprobe` 校验）。
pub fn nle_render_video(
    data: &UserData,
    req: &NleRenderRequest,
    render_id: Option<&str>,
) -> Result<NleRenderResult, String> {
    if req.clips.is_empty() {
        return Err("主视频轨道 V1 至少需要 1 个片段".to_owned());
    }
    if req.clips.len() > MAX_NLE_CLIPS {
        return Err(format!("片段数量超过上限（最多 {MAX_NLE_CLIPS} 段）"));
    }

    let mut first_w = None;
    let mut first_h = None;
    let mut clip_has_audio = Vec::with_capacity(req.clips.len());
    for (idx, clip) in req.clips.iter().enumerate() {
        let p = Path::new(clip.source_path.trim());
        if !p.is_file() {
            return Err(format!("第 {} 段找不到素材文件：{}", idx + 1, p.display()));
        }
        if clip.media_type == "image" {
            clip_has_audio.push(false);
        } else {
            let probe = probe_media(p)?;
            if idx == 0 {
                first_w = probe.width;
                first_h = probe.height;
            }
            clip_has_audio.push(probe.has_audio);
        }
        if has_split_companion(clip) {
            let cp = Path::new(clip.companion_source_path.as_deref().unwrap_or("").trim());
            if !cp.is_file() {
                return Err(format!("第 {} 段找不到分屏副画面素材：{}", idx + 1, cp.display()));
            }
            if has_third_split_clip(clip) {
                let tp = Path::new(clip.third_source_path.as_deref().unwrap_or("").trim());
                if !tp.is_file() {
                    return Err(format!("第 {} 段找不到三联分屏第3路素材：{}", idx + 1, tp.display()));
                }
            }
        }
    }
    for vo in &req.voiceover_clips {
        if !Path::new(vo.source_path.trim()).is_file() {
            return Err(format!("找不到口播音频文件：{}", vo.source_path));
        }
    }
    for bgm in &req.bgm_clips {
        if !Path::new(bgm.source_path.trim()).is_file() {
            return Err(format!("找不到配乐音频文件：{}", bgm.source_path));
        }
    }
    for (idx, ov) in req.overlays.iter().enumerate() {
        if ov.media_type == "text" {
            continue;
        }
        if !Path::new(ov.source_path.trim()).is_file() {
            return Err(format!("第 {} 个叠加层找不到素材文件：{}", idx + 1, ov.source_path));
        }
    }

    let (width, height) = nle_target_dimensions(&req.ratio, first_w, first_h);
    let fps = req.fps.unwrap_or(30).clamp(15, 60);
    let ffmpeg = ffmpeg_path()?;

    let videos_dir = data.root().join("videos");
    std::fs::create_dir_all(&videos_dir).map_err(|e| format!("建输出目录失败：{e}"))?;
    let stem = req
        .output_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| {
            s.chars()
                .map(|c| {
                    if c.is_alphanumeric() || ('\u{4e00}'..='\u{9fff}').contains(&c) || c == '-' {
                        c
                    } else {
                        '-'
                    }
                })
                .collect::<String>()
        })
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "nle-edit".to_owned());
    let uid = &uuid::Uuid::new_v4().simple().to_string()[..8];
    let tmp_mp4 = videos_dir.join(format!(".{stem}-{uid}.tmp.mp4"));
    let out_mp4 = videos_dir.join(format!("{stem}-{uid}.mp4"));

    let mut subtitle_sidecar: Option<PathBuf> = None;
    let mut temp_ass: Option<PathBuf> = None;

    if let Some(ass_content) = build_nle_ass_subtitles_and_texts(
        &req.subtitles,
        req.subtitle_mode == "burn",
        &req.subtitle_preset,
        &req.overlays,
        width,
        height,
    ) {
        let ass_file = videos_dir.join(format!("{stem}-{uid}.ass"));
        std::fs::write(&ass_file, ass_content).map_err(|e| format!("写 ASS 字幕失败：{e}"))?;
        temp_ass = Some(ass_file);
    }
    if req.subtitle_mode == "sidecar" && !req.subtitles.is_empty() {
        let srt = build_srt_text(&req.subtitles);
        if !srt.trim().is_empty() {
            let srt_file = videos_dir.join(format!("{stem}-{uid}.srt"));
            std::fs::write(&srt_file, srt).map_err(|e| format!("写 SRT 字幕失败：{e}"))?;
            subtitle_sidecar = Some(srt_file);
        }
    }

    let (filter_graph, expected_dur, v_label, a_label) = build_nle_filter_graph(
        req,
        &clip_has_audio,
        width,
        height,
        fps,
        temp_ass.as_deref(),
    )?;

    let vo_end_max = req
        .voiceover_clips
        .iter()
        .map(|v| v.timeline_start.max(0.0) + (v.source_end - v.source_start).max(0.0))
        .fold(0.0_f64, f64::max)
        .max(req.protected_voiceover_end_sec.unwrap_or(0.0));
    if vo_end_max > expected_dur + 0.15 && !req.allow_draft {
        if let Some(ass) = &temp_ass {
            let _ = std::fs::remove_file(ass);
        }
        if let Some(srt) = &subtitle_sidecar {
            let _ = std::fs::remove_file(srt);
        }
        return Err(format!(
            "主画面总长 {expected_dur:.2}s 短于必保口播结尾 {vo_end_max:.2}s，拒绝截断人声导出；请先补镜或延展时间线（若仅作草稿预览可开启 allowDraft）"
        ));
    }
    let has_expected_audio = !req.voiceover_clips.is_empty()
        || !req.bgm_clips.is_empty()
        || clip_has_audio
            .iter()
            .zip(req.clips.iter())
            .any(|(has, c)| *has && c.volume > 0.005);

    let clean_rid = render_id.map(str::trim).filter(|s| !s.is_empty());
    let progress_path = clean_rid.map(|id| videos_dir.join(format!("progress-{id}.txt")));
    let cancel_flag = if let (Some(id), Some(pp)) = (clean_rid, progress_path.as_ref()) {
        Some(video_tools::register_tracked_render(
            id,
            pp.clone(),
            (expected_dur * 1000.0).round() as u64,
        )?)
    } else {
        None
    };

    let mut cmd = run_hidden_cmd(&ffmpeg);
    cmd.args(["-y", "-hide_banner", "-loglevel", "error"]);
    if let Some(pp) = &progress_path {
        cmd.arg("-progress").arg(pp);
    }
    for clip in &req.clips {
        if clip.media_type == "image" {
            if has_image_motion(clip) {
                // 单帧输入直接由 zoompan d={frames} 精确生成所需帧数，避免 image2 默认 25fps 与 xfade 偏移错位
                cmd.arg("-i").arg(clip.source_path.trim());
            } else {
                let dur = (clip.source_end - clip.source_start).max(0.2);
                cmd.args([
                    "-framerate",
                    &fps.to_string(),
                    "-loop",
                    "1",
                    "-t",
                    &format!("{dur:.3}"),
                    "-i",
                ])
                .arg(clip.source_path.trim());
            }
        } else {
            cmd.arg("-i").arg(clip.source_path.trim());
        }
        if has_split_companion(clip) {
            cmd.arg("-i")
                .arg(clip.companion_source_path.as_deref().unwrap_or("").trim());
            if has_third_split_clip(clip) {
                cmd.arg("-i")
                    .arg(clip.third_source_path.as_deref().unwrap_or("").trim());
            }
        }
    }
    for vo in &req.voiceover_clips {
        cmd.arg("-i").arg(vo.source_path.trim());
    }
    for bgm in &req.bgm_clips {
        cmd.arg("-i").arg(bgm.source_path.trim());
    }
    for ov in &req.overlays {
        if ov.media_type == "text" {
            continue;
        }
        let dur = ov.duration_sec.max(0.2);
        if ov.media_type == "image" {
            cmd.args([
                "-framerate",
                &fps.to_string(),
                "-loop",
                "1",
                "-t",
                &format!("{dur:.3}"),
                "-i",
            ])
            .arg(ov.source_path.trim());
        } else {
            cmd.args(["-stream_loop", "-1", "-t", &format!("{dur:.3}"), "-i"])
                .arg(ov.source_path.trim());
        }
    }
    cmd.args([
        "-filter_complex",
        &filter_graph,
        "-map",
        &v_label,
        "-map",
        &a_label,
        "-c:v",
        "libx264",
        "-preset",
        "medium",
        "-crf",
        "18",
        "-pix_fmt",
        "yuv420p",
        "-vsync",
        "cfr",
        "-r",
        &fps.to_string(),
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-ar",
        "48000",
        "-movflags",
        "+faststart",
    ])
    .arg(&tmp_mp4)
    .stdout(Stdio::null())
    .stderr(Stdio::piped());

    let mut child = cmd.spawn().map_err(|e| {
        if let Some(id) = clean_rid {
            video_tools::unregister_tracked_render(id);
        }
        format!("启动 FFmpeg 多轨合成失败：{e}")
    })?;

    let start_wait = Instant::now();
    let status = loop {
        if cancel_flag.as_ref().is_some_and(|c| c.load(Ordering::Acquire)) {
            let _ = child.kill();
            let _ = child.wait();
            if let Some(id) = clean_rid {
                video_tools::unregister_tracked_render(id);
            }
            if let Some(pp) = &progress_path {
                let _ = std::fs::remove_file(pp);
            }
            let _ = std::fs::remove_file(&tmp_mp4);
            if let Some(srt) = &subtitle_sidecar {
                let _ = std::fs::remove_file(srt);
            }
            if let Some(ass) = &temp_ass {
                let _ = std::fs::remove_file(ass);
            }
            return Err("已取消多轨导出并清理半成品文件".to_owned());
        }
        if start_wait.elapsed() > NLE_RENDER_TIMEOUT {
            let _ = child.kill();
            let _ = child.wait();
            if let Some(id) = clean_rid {
                video_tools::unregister_tracked_render(id);
            }
            let _ = std::fs::remove_file(&tmp_mp4);
            if let Some(srt) = &subtitle_sidecar {
                let _ = std::fs::remove_file(srt);
            }
            return Err("FFmpeg 多轨渲染超时（10 分钟）已终止".to_owned());
        }
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => std::thread::sleep(Duration::from_millis(120)),
            Err(e) => {
                if let Some(id) = clean_rid {
                    video_tools::unregister_tracked_render(id);
                }
                let _ = std::fs::remove_file(&tmp_mp4);
                return Err(format!("等待 FFmpeg 进程失败：{e}"));
            }
        }
    };

    if let Some(id) = clean_rid {
        video_tools::unregister_tracked_render(id);
    }
    if let Some(pp) = &progress_path {
        let _ = std::fs::remove_file(pp);
    }
    if let Some(ass) = &temp_ass {
        let _ = std::fs::remove_file(ass);
    }

    if !status.success() {
        let mut stderr_buf = String::new();
        if let Some(mut se) = child.stderr.take() {
            use std::io::Read;
            let _ = se.read_to_string(&mut stderr_buf);
        }
        let _ = std::fs::remove_file(&tmp_mp4);
        if let Some(srt) = &subtitle_sidecar {
            let _ = std::fs::remove_file(srt);
        }
        let tail = stderr_buf.lines().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join(" | ");
        append_nle_log(data.root(), "ERROR", "nle_render", &format!("ffmpeg failed: {tail}"));
        return Err(format!("FFmpeg 多轨合成失败：{tail}"));
    }

    let verify = verify_rendered_mp4_for_delivery(
        &tmp_mp4,
        req,
        expected_dur,
        width,
        height,
        has_expected_audio,
        vo_end_max,
    )?;

    if !verify.blocking_defects.is_empty() && !req.allow_draft {
        let _ = std::fs::remove_file(&tmp_mp4);
        if let Some(srt) = &subtitle_sidecar {
            let _ = std::fs::remove_file(srt);
        }
        append_nle_log(
            data.root(),
            "ERROR",
            "nle_render",
            &format!("post-render verification failed: {}", verify.blocking_defects.join(" | ")),
        );
        return Err(format!(
            "成片核验未通过（已拒绝发布并清理临时文件）：{}",
            verify.blocking_defects.join("；")
        ));
    }

    std::fs::rename(&tmp_mp4, &out_mp4).map_err(|e| {
        let _ = std::fs::remove_file(&tmp_mp4);
        format!("原子落盘最终成品失败：{e}")
    })?;
    let meta = std::fs::metadata(&out_mp4).map_err(|e| format!("读取成品文件信息失败：{e}"))?;
    append_nle_log(
        data.root(),
        "INFO",
        "nle_render",
        &format!(
            "clips={} vo={} bgm={} ratio={} verified={} size={}B path={}",
            req.clips.len(),
            req.voiceover_clips.len(),
            req.bgm_clips.len(),
            req.ratio,
            verify.blocking_defects.is_empty(),
            meta.len(),
            out_mp4.display()
        ),
    );

    Ok(NleRenderResult {
        output_path: out_mp4.to_string_lossy().to_string(),
        subtitle_path: subtitle_sidecar.map(|p| p.to_string_lossy().to_string()),
        file_size: meta.len(),
        expected_duration_sec: (expected_dur * 1000.0).round() / 1000.0,
        actual_duration_sec: (verify.actual_duration_sec * 1000.0).round() / 1000.0,
        width: verify.width.unwrap_or(width),
        height: verify.height.unwrap_or(height),
        verified: verify.blocking_defects.is_empty(),
        warnings: verify.warnings,
        output_hash: verify.output_hash,
        blocking_defects: verify.blocking_defects,
        decode_ok: verify.decode_ok,
        has_audio: verify.has_audio,
        video_duration_sec: verify.video_duration_sec,
        audio_duration_sec: verify.audio_duration_sec,
        checkup_summary: verify.checkup_summary,
    })
}

struct DeliveryVerificationOutcome {
    actual_duration_sec: f64,
    width: Option<u32>,
    height: Option<u32>,
    has_audio: bool,
    decode_ok: bool,
    video_duration_sec: Option<f64>,
    audio_duration_sec: Option<f64>,
    output_hash: Option<String>,
    blocking_defects: Vec<String>,
    warnings: Vec<String>,
    checkup_summary: Option<serde_json::Value>,
}

fn compute_file_sha256_hex(path: &Path) -> Option<String> {
    use std::io::Read;
    let mut file = std::fs::File::open(path).ok()?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 65536];
    loop {
        let n = file.read(&mut buf).ok()?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Some(format!("sha256:{:x}", hasher.finalize()))
}

fn probe_stream_durations(path: &Path) -> (Option<f64>, Option<f64>) {
    let Ok(ffprobe) = ffprobe_path() else {
        return (None, None);
    };
    let Ok(out) = run_hidden_cmd(&ffprobe)
        .args([
            "-v",
            "error",
            "-print_format",
            "json",
            "-show_entries",
            "stream=codec_type,duration",
        ])
        .arg(path)
        .output()
    else {
        return (None, None);
    };
    if !out.status.success() {
        return (None, None);
    }
    let Ok(val) = serde_json::from_slice::<serde_json::Value>(&out.stdout) else {
        return (None, None);
    };
    let mut v_dur: Option<f64> = None;
    let mut a_dur: Option<f64> = None;
    if let Some(streams) = val.get("streams").and_then(|v| v.as_array()) {
        for s in streams {
            let kind = s.get("codec_type").and_then(|v| v.as_str()).unwrap_or("");
            let dur = s
                .get("duration")
                .and_then(|v| v.as_str())
                .and_then(|t| t.parse::<f64>().ok())
                .or_else(|| s.get("duration").and_then(|v| v.as_f64()));
            if let Some(d) = dur.filter(|d| d.is_finite() && *d > 0.0) {
                match kind {
                    "video" => v_dur = Some(v_dur.map_or(d, |cur| cur.max(d))),
                    "audio" => a_dur = Some(a_dur.map_or(d, |cur| cur.max(d))),
                    _ => {}
                }
            }
        }
    }
    (v_dur, a_dur)
}

fn collect_static_image_exempt_ranges(req: &NleRenderRequest) -> Vec<(f64, f64)> {
    let mut ranges: Vec<(f64, f64)> = req
        .exempt_static_ranges
        .iter()
        .filter(|r| r.end_sec > r.start_sec)
        .map(|r| (r.start_sec, r.end_sec))
        .collect();
    let mut cursor = 0.0_f64;
    for (idx, clip) in req.clips.iter().enumerate() {
        let is_img = clip.media_type == "image";
        let speed = clip.speed.clamp(0.5, 2.0);
        let raw_span = (clip.source_end - clip.source_start).max(0.1);
        let dur = if is_img { raw_span } else { raw_span / speed };
        if is_img && !has_image_motion(clip) {
            ranges.push((cursor, cursor + dur));
        }
        let overlap = if idx + 1 < req.clips.len() && nle_xfade_name(&clip.transition_after).is_some() {
            clip.transition_duration.clamp(0.15, 2.0).min(dur * 0.45)
        } else {
            0.0
        };
        cursor = (cursor + dur - overlap).max(0.0);
    }
    ranges
}

fn range_covered_by_exempt(start: f64, end: f64, exempt: &[(f64, f64)]) -> bool {
    exempt
        .iter()
        .any(|(es, ee)| start >= *es - 0.35 && end <= *ee + 0.35)
}

fn verify_rendered_mp4_for_delivery(
    path: &Path,
    req: &NleRenderRequest,
    expected_dur: f64,
    expected_width: u32,
    expected_height: u32,
    has_expected_audio: bool,
    vo_end_max: f64,
) -> Result<DeliveryVerificationOutcome, String> {
    let probe = match probe_media(path) {
        Ok(p) => p,
        Err(err) => {
            return Ok(DeliveryVerificationOutcome {
                actual_duration_sec: 0.0,
                width: None,
                height: None,
                has_audio: false,
                decode_ok: false,
                video_duration_sec: None,
                audio_duration_sec: None,
                output_hash: compute_file_sha256_hex(path),
                blocking_defects: vec![format!("输出文件 FFprobe 探测失败：{err}")],
                warnings: vec![],
                checkup_summary: None,
            });
        }
    };

    let (video_dur, audio_dur) = probe_stream_durations(path);
    let mut blocking_defects = Vec::new();
    let mut warnings = Vec::new();

    if !probe.has_video || probe.duration_sec <= 0.05 {
        blocking_defects.push("成片缺少有效视频流或时长为 0".to_owned());
    }
    if (probe.duration_sec - expected_dur).abs() > 0.8 {
        blocking_defects.push(format!(
            "成片总时长 {:.2}s 与时间线预期 {:.2}s 偏差超过 0.8s",
            probe.duration_sec, expected_dur
        ));
    }
    if vo_end_max > expected_dur + 0.15 {
        blocking_defects.push(format!(
            "主画面仅 {:.2}s，口播结尾在 {:.2}s，存在截断风险",
            expected_dur, vo_end_max
        ));
    }
    if let Some(target_sec) = req.target_duration_sec.filter(|d| *d > 0.5) {
        if (probe.duration_sec - target_sec).abs() > 1.5 {
            warnings.push(format!(
                "成片时长 {:.2}s 与工程目标时长 {:.2}s 存在偏差",
                probe.duration_sec, target_sec
            ));
        }
    }
    if let (Some(w), Some(h)) = (probe.width, probe.height) {
        if w != expected_width || h != expected_height {
            blocking_defects.push(format!(
                "成片分辨率 {w}x{h} 与目标规格 {expected_width}x{expected_height} 不一致"
            ));
        }
    }
    if has_expected_audio {
        if !probe.has_audio {
            blocking_defects.push("工程包含音频轨道，但成片缺少音频流".to_owned());
        } else if let Some(adur) = audio_dur {
            if adur + 0.8 < expected_dur {
                blocking_defects.push(format!(
                    "成片音频流仅 {adur:.2}s，早于视频流 ({expected_dur:.2}s) 截断"
                ));
            }
        }
    } else if !probe.has_audio {
        warnings.push("工程为纯画面静音渲染，输出未包含音频流".to_owned());
    }
    if let Some(vdur) = video_dur {
        if vdur + 0.8 < expected_dur {
            blocking_defects.push(format!(
                "成片视频流仅 {vdur:.2}s，低于预期时长 {expected_dur:.2}s"
            ));
        }
    }

    let exempt = collect_static_image_exempt_ranges(req);
    let mut decode_ok = false;
    let mut checkup_summary = None;
    match crate::video_checkup::scan_media_for_delivery(path) {
        Ok(report) => {
            decode_ok = !report
                .findings
                .iter()
                .any(|f| f.code == "DECODE_ERROR" || f.code == "NO_VIDEO_STREAM");
            let mut exempted_static_count = 0usize;
            let mut non_exempt_count = 0usize;
            for f in &report.findings {
                let in_exempt = match (f.start_sec, f.end_sec) {
                    (Some(s), Some(e)) => range_covered_by_exempt(s, e, &exempt),
                    _ => false,
                };
                if (f.code == "FROZEN_FRAMES" || f.code == "FREEZE_FRAME") && in_exempt {
                    exempted_static_count += 1;
                    continue;
                }
                non_exempt_count += 1;
                if f.severity == "blocker" {
                    blocking_defects.push(format!("{}: {}", f.code, f.summary));
                } else if f.severity == "warn" {
                    warnings.push(format!("{}: {}", f.code, f.summary));
                }
            }
            let effective_verdict = if !blocking_defects.is_empty() {
                "REPAIR_REQUIRED".to_owned()
            } else if !warnings.is_empty() {
                "PASS_WITH_WARNINGS".to_owned()
            } else {
                "PASS".to_owned()
            };
            let effective_score = if exempted_static_count > 0 && blocking_defects.is_empty() {
                (100.0 - (non_exempt_count as f64) * 6.0).clamp(70.0, 100.0)
            } else {
                report.score
            };
            checkup_summary = Some(serde_json::json!({
                "verdict": effective_verdict,
                "score": effective_score,
                "findingCount": non_exempt_count,
                "rawVerdict": report.verdict,
                "rawFindingCount": report.findings.len(),
                "exemptedStaticFreezeCount": exempted_static_count,
                "engine": report.engine,
            }));
        }
        Err(err) => {
            blocking_defects.push(format!("成片全流解码与画质复检失败：{err}"));
        }
    }

    Ok(DeliveryVerificationOutcome {
        actual_duration_sec: probe.duration_sec,
        width: probe.width,
        height: probe.height,
        has_audio: probe.has_audio,
        decode_ok,
        video_duration_sec: video_dur,
        audio_duration_sec: audio_dur,
        output_hash: compute_file_sha256_hex(path),
        blocking_defects,
        warnings,
        checkup_summary,
    })
}

#[tauri::command]
pub async fn nle_allow_media_paths(
    app: tauri::AppHandle,
    paths: Vec<String>,
) -> Result<usize, String> {
    let mut allowed = 0usize;
    #[cfg(feature = "protocol-asset")]
    {
        use tauri::Manager;
        let scope = app.asset_protocol_scope();
        for raw in paths {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                continue;
            }
            let p = Path::new(trimmed);
            if p.is_file() && scope.allow_file(p).is_ok() {
                allowed += 1;
            }
        }
    }
    #[cfg(not(feature = "protocol-asset"))]
    let _ = (app, paths);
    Ok(allowed)
}

#[tauri::command]
pub async fn nle_extract_clip_thumbs(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    source_path: String,
    count: Option<usize>,
) -> Result<NleClipThumbsResult, String> {
    let root = state.data_root().to_path_buf();
    let res = tauri::async_runtime::spawn_blocking(move || extract_clip_thumbs(&root, &source_path, count))
        .await
        .map_err(|e| format!("提取缩略图线程失败：{e}"))??;
    #[cfg(feature = "protocol-asset")]
    {
        use tauri::Manager;
        let scope = app.asset_protocol_scope();
        let _ = scope.allow_file(Path::new(&res.source_path));
        for t in &res.thumbs {
            let _ = scope.allow_file(Path::new(t));
        }
    }
    Ok(res)
}

#[tauri::command]
pub async fn nle_extract_audio_peaks(
    state: tauri::State<'_, crate::AppState>,
    source_path: String,
    samples: Option<usize>,
) -> Result<Vec<f32>, String> {
    let root = state.data_root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || extract_audio_peaks(&root, &source_path, samples))
        .await
        .map_err(|e| format!("提取波形线程失败：{e}"))?
}

#[tauri::command]
pub async fn nle_generate_bgm_preset(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    preset: String,
    duration_sec: Option<f64>,
) -> Result<NleBgmPresetResult, String> {
    let root = state.data_root().to_path_buf();
    let res = tauri::async_runtime::spawn_blocking(move || generate_bgm_preset(&root, &preset, duration_sec))
        .await
        .map_err(|e| format!("生成配乐线程失败：{e}"))??;
    #[cfg(feature = "protocol-asset")]
    {
        use tauri::Manager;
        let _ = app.asset_protocol_scope().allow_file(Path::new(&res.source_path));
    }
    Ok(res)
}

#[tauri::command]
pub async fn nle_narrate_tts(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    text: String,
    voice: Option<String>,
) -> Result<NleNarrateResult, String> {
    let root = state.data_root().to_path_buf();
    let res = tauri::async_runtime::spawn_blocking(move || narrate_tts(&root, &text, voice.as_deref()))
        .await
        .map_err(|e| format!("配音生成线程失败：{e}"))??;
    #[cfg(feature = "protocol-asset")]
    {
        use tauri::Manager;
        let _ = app.asset_protocol_scope().allow_file(Path::new(&res.audio_path));
    }
    Ok(res)
}

#[tauri::command]
pub async fn nle_vision_highlight_scan(
    state: tauri::State<'_, crate::AppState>,
    request: NleVisionScanRequest,
) -> Result<NleVisionScanResponse, String> {
    let root = state.data_root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || vision_highlight_scan(&root, &request))
        .await
        .map_err(|e| format!("视觉分析线程失败：{e}"))
}

#[tauri::command]
pub async fn nle_smart_cut_scan(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    request: NleSmartCutScanRequest,
) -> Result<NleSmartCutScanResponse, String> {
    let root = state.data_root().to_path_buf();
    let res = tauri::async_runtime::spawn_blocking(move || smart_cut_scan_blocking(&root, &request))
        .await
        .map_err(|e| format!("智能切镜扫描线程失败：{e}"))??;
    #[cfg(feature = "protocol-asset")]
    {
        use tauri::Manager;
        let scope = app.asset_protocol_scope();
        for sh in &res.shots {
            if let Some(tp) = sh.thumb_path.as_deref() {
                let _ = scope.allow_file(Path::new(tp));
            }
        }
    }
    Ok(res)
}

#[tauri::command]
pub async fn nle_review_rendered_video(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    request: NleReviewVideoRequest,
) -> Result<NleReviewVideoResponse, String> {
    let root = state.data_root().to_path_buf();
    let res = tauri::async_runtime::spawn_blocking(move || review_rendered_video_blocking(&root, &request))
        .await
        .map_err(|e| format!("成片视觉审片线程失败：{e}"))??;
    #[cfg(feature = "protocol-asset")]
    {
        use tauri::Manager;
        let scope = app.asset_protocol_scope();
        for fp in &res.inspected_frames {
            let _ = scope.allow_file(Path::new(fp));
        }
    }
    Ok(res)
}

#[tauri::command]
pub async fn nle_render(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    request: NleRenderRequest,
    render_id: Option<String>,
) -> Result<NleRenderResult, String> {
    let data = state.user_data().clone();
    let res = tauri::async_runtime::spawn_blocking(move || {
        nle_render_video(&data, &request, render_id.as_deref())
    })
    .await
    .map_err(|e| format!("多轨合成线程失败：{e}"))??;
    #[cfg(feature = "protocol-asset")]
    {
        use tauri::Manager;
        let _ = app.asset_protocol_scope().allow_file(Path::new(&res.output_path));
    }
    Ok(res)
}

// ── 免版权在线音乐库检索与一键下载入轨（Openverse + Internet Archive） ──────

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleMusicLibraryTrack {
    pub id: String,
    pub title: String,
    pub creator: String,
    pub duration_sec: Option<f64>,
    pub license: String,
    pub source: String,
    pub stream_url: String,
    pub detail_url: String,
    pub filetype: String,
    #[serde(default)]
    pub tags: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleMusicSearchResponse {
    pub tracks: Vec<NleMusicLibraryTrack>,
    pub effective_query: String,
    pub warnings: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleDownloadedMusicResult {
    pub source_path: String,
    pub label: String,
    pub duration_sec: f64,
    pub waveform_peaks: Vec<f32>,
}

fn percent_encode_uri(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for b in input.as_bytes() {
        let ch = *b as char;
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '~') {
            out.push(ch);
        } else if ch == ' ' {
            out.push_str("%20");
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

pub fn expand_music_search_query(raw: &str) -> String {
    let clean = raw.trim();
    if clean.is_empty() {
        return "emotional piano".to_owned();
    }
    if clean.is_ascii() {
        return clean.to_owned();
    }
    let low = clean.to_ascii_lowercase();
    let mut tokens: Vec<&str> = Vec::new();
    let mappings: &[(&[&str], &[&str])] = &[
        (&["鸟之诗"], &["Tori", "no", "Uta"]),
        (&["麻枝准"], &["visual", "novel", "piano"]),
        (&["八音盒", "音乐盒", "风铃"], &["music", "box"]),
        (&["悲伤", "催泪", "虐", "伤感"], &["sad", "piano"]),
        (&["弦乐", "小提琴"], &["sad", "violin"]),
        (&["治愈", "温柔", "温暖", "日常"], &["warm", "gentle", "piano"]),
        (&["日漫", "动漫", "二次元", "番剧"], &["anime", "piano"]),
        (&["纯爱", "恋", "浪漫", "甜蜜"], &["emotional", "piano"]),
        (&["鼓点", "踩点", "燃", "节奏", "快闪", "轻快"], &["upbeat", "beat"]),
        (&["钢琴"], &["piano"]),
        (&["雨"], &["ambient", "rain"]),
    ];
    for (kws, en_words) in mappings {
        if kws.iter().any(|k| low.contains(k) || clean.contains(k)) {
            for w in *en_words {
                if !tokens.contains(w) {
                    tokens.push(w);
                }
            }
            break;
        }
    }
    if tokens.is_empty() {
        clean.to_owned()
    } else {
        tokens.truncate(3);
        tokens.join(" ")
    }
}

fn parse_archive_length_secs(raw: &str) -> Option<f64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(sec) = trimmed.parse::<f64>() {
        return Some(sec).filter(|s| *s > 0.5 && *s < 7200.0);
    }
    let parts: Vec<f64> = trimmed
        .split(':')
        .filter_map(|p| p.trim().parse::<f64>().ok())
        .collect();
    match parts.as_slice() {
        [m, s] => Some(m * 60.0 + s).filter(|v| *v > 0.5),
        [h, m, s] => Some(h * 3600.0 + m * 60.0 + s).filter(|v| *v > 0.5),
        _ => None,
    }
}

pub fn parse_openverse_audio_response(body: &serde_json::Value) -> Vec<NleMusicLibraryTrack> {
    let Some(arr) = body.get("results").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in arr {
        let stream_url = item.get("url").and_then(|v| v.as_str()).unwrap_or("").trim();
        if !stream_url.starts_with("http") {
            continue;
        }
        let id = item
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or(stream_url)
            .to_owned();
        let title = item
            .get("title")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("未命名曲目")
            .to_owned();
        let creator = item
            .get("creator")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Openverse 创作者")
            .to_owned();
        let duration_sec = item
            .get("duration")
            .and_then(|v| v.as_f64())
            .map(|ms| (ms / 1000.0 * 10.0).round() / 10.0)
            .filter(|d| *d > 1.0);
        let license = item
            .get("license")
            .and_then(|v| v.as_str())
            .map(|l| format!("CC {}", l.to_ascii_uppercase()))
            .unwrap_or_else(|| "CC".to_owned());
        let src_tag = item
            .get("source")
            .and_then(|v| v.as_str())
            .unwrap_or("openverse");
        let filetype = item
            .get("filetype")
            .and_then(|v| v.as_str())
            .unwrap_or("mp3")
            .to_owned();
        let detail_url = item
            .get("foreign_landing_url")
            .and_then(|v| v.as_str())
            .unwrap_or(stream_url)
            .to_owned();
        let tags = item
            .get("tags")
            .and_then(|v| v.as_array())
            .map(|ts| {
                ts.iter()
                    .filter_map(|t| t.get("name").and_then(|n| n.as_str()).map(str::to_owned))
                    .take(4)
                    .collect()
            })
            .unwrap_or_default();

        out.push(NleMusicLibraryTrack {
            id: format!("ov-{id}"),
            title,
            creator,
            duration_sec,
            license,
            source: format!("openverse:{src_tag}"),
            stream_url: stream_url.to_owned(),
            detail_url,
            filetype,
            tags,
        });
    }
    out
}

fn search_openverse_music(query: &str, page: u32) -> Result<Vec<NleMusicLibraryTrack>, String> {
    let url = format!(
        "https://api.openverse.org/v1/audio/?q={}&page_size=24&page={}",
        percent_encode_uri(query),
        page.max(1)
    );
    let resp = ureq::get(&url)
        .set("User-Agent", "YunCaiStudio/0.1 (https://yuncai.site)")
        .set("Accept", "application/json")
        .timeout(Duration::from_secs(8))
        .call()
        .map_err(|e| format!("Openverse 检索失败：{e}"))?;
    let body: serde_json::Value = resp
        .into_json()
        .map_err(|e| format!("解析 Openverse 响应失败：{e}"))?;
    Ok(parse_openverse_audio_response(&body))
}

fn wants_sfx_query(raw: &str) -> bool {
    let low = raw.trim().to_ascii_lowercase();
    ["sfx", "音效", "sound effect", "foley", "whoosh", "boom", "ding", "pop"]
        .iter()
        .any(|k| low.contains(k) || raw.contains(k))
}

fn is_low_quality_sfx_track(track: &NleMusicLibraryTrack) -> bool {
    let low_title = track.title.to_ascii_lowercase();
    let junk_words = [
        "sound effect",
        "foley",
        "doorbell",
        "alarm",
        "beep",
        "click",
        "siren",
        "footstep",
        "gunshot",
        "explosion",
        "white noise",
        "sfx",
    ];
    if junk_words.iter().any(|w| low_title.contains(w)) {
        return true;
    }
    track
        .tags
        .iter()
        .any(|t| {
            let lt = t.to_ascii_lowercase();
            lt == "sfx" || lt == "sound-effect" || lt == "foley" || lt == "noise"
        })
}

pub fn filter_and_rank_music_tracks(
    tracks: Vec<NleMusicLibraryTrack>,
    wants_sfx: bool,
) -> Vec<NleMusicLibraryTrack> {
    let mut filtered: Vec<NleMusicLibraryTrack> = if wants_sfx {
        tracks
    } else {
        tracks
            .into_iter()
            .filter(|t| {
                if is_low_quality_sfx_track(t) {
                    return false;
                }
                match t.duration_sec {
                    Some(d) => d >= 18.0,
                    None => !t.source.contains("freesound"),
                }
            })
            .collect()
    };

    let mut seen = std::collections::HashSet::new();
    filtered.retain(|t| seen.insert(t.stream_url.clone()));

    let score_of = |t: &NleMusicLibraryTrack| -> i32 {
        let mut s = 0i32;
        if t.source.contains("jamendo") {
            s += 40;
        } else if t.source == "archive.org" {
            s += 22;
        }
        if let Some(d) = t.duration_sec {
            if d >= 60.0 {
                s += 30;
            } else if d >= 30.0 {
                s += 20;
            } else if d >= 18.0 {
                s += 8;
            }
        }
        if t.source.contains("freesound") && !wants_sfx {
            s -= 12;
        }
        s
    };

    filtered.sort_by(|a, b| score_of(b).cmp(&score_of(a)));
    filtered
}

fn search_archive_music(query: &str, page: u32) -> Result<Vec<NleMusicLibraryTrack>, String> {
    let lucene_q = format!(
        "mediatype:audio AND format:\"VBR MP3\" AND licenseurl:*creativecommons* AND ({})",
        query
    );
    let url = format!(
        "https://archive.org/advancedsearch.php?q={}&fl[]=identifier&fl[]=title&fl[]=creator&fl[]=licenseurl&rows=5&page={}&output=json",
        percent_encode_uri(&lucene_q),
        page.max(1)
    );
    let resp = ureq::get(&url)
        .set("User-Agent", "YunCaiStudio/0.1 (https://yuncai.site)")
        .set("Accept", "application/json")
        .timeout(Duration::from_secs(8))
        .call()
        .map_err(|e| format!("Archive 检索失败：{e}"))?;
    let body: serde_json::Value = resp
        .into_json()
        .map_err(|e| format!("解析 Archive 响应失败：{e}"))?;
    let Some(docs) = body.pointer("/response/docs").and_then(|v| v.as_array()) else {
        return Ok(Vec::new());
    };

    let mut out = Vec::new();
    for doc in docs.iter().take(4) {
        let Some(ident) = doc.get("identifier").and_then(|v| v.as_str()) else {
            continue;
        };
        let album_title = doc
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or(ident)
            .trim();
        let creator = doc
            .get("creator")
            .and_then(|v| {
                v.as_str()
                    .or_else(|| v.as_array().and_then(|a| a.first()).and_then(|x| x.as_str()))
            })
            .unwrap_or("Internet Archive")
            .trim()
            .to_owned();
        let meta_url = format!(
            "https://archive.org/metadata/{}/files",
            percent_encode_uri(ident)
        );
        let Ok(meta_resp) = ureq::get(&meta_url)
            .set("User-Agent", "YunCaiStudio/0.1 (https://yuncai.site)")
            .timeout(Duration::from_secs(5))
            .call()
        else {
            continue;
        };
        let Ok(meta_val) = meta_resp.into_json::<serde_json::Value>() else {
            continue;
        };
        let Some(files) = meta_val.get("result").and_then(|v| v.as_array()) else {
            continue;
        };
        let mut per_item = 0usize;
        for f in files {
            if per_item >= 3 || out.len() >= 12 {
                break;
            }
            let name = f.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let low_name = name.to_ascii_lowercase();
            let fmt = f.get("format").and_then(|v| v.as_str()).unwrap_or("");
            if !low_name.ends_with(".mp3") || low_name.ends_with("_64kb.mp3") {
                continue;
            }
            if !fmt.is_empty() && !fmt.to_ascii_uppercase().contains("MP3") {
                continue;
            }
            let encoded_file = name
                .split('/')
                .map(percent_encode_uri)
                .collect::<Vec<_>>()
                .join("/");
            let stream_url = format!("https://archive.org/download/{ident}/{encoded_file}");
            let track_title = f
                .get("title")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|t| format!("{t} · {album_title}"))
                .unwrap_or_else(|| {
                    let stem = name.rsplit('/').next().unwrap_or(name).trim_end_matches(".mp3");
                    format!("{stem} · {album_title}")
                });
            let duration_sec = f
                .get("length")
                .and_then(|v| v.as_str())
                .and_then(parse_archive_length_secs);
            out.push(NleMusicLibraryTrack {
                id: format!("ia-{ident}-{per_item}"),
                title: track_title.chars().take(72).collect(),
                creator: creator.clone(),
                duration_sec,
                license: "CC".to_owned(),
                source: "archive.org".to_owned(),
                stream_url,
                detail_url: format!("https://archive.org/details/{ident}"),
                filetype: "mp3".to_owned(),
                tags: vec!["archive".to_owned()],
            });
            per_item += 1;
        }
    }
    Ok(out)
}

pub fn search_music_library_blocking(
    query: &str,
    source: Option<&str>,
    page: Option<u32>,
) -> Result<NleMusicSearchResponse, String> {
    let mut effective_query = expand_music_search_query(query);
    let pg = page.unwrap_or(1).max(1);
    let src_mode = source.unwrap_or("all").trim().to_ascii_lowercase();

    let run_query = |q: &str| -> (Vec<NleMusicLibraryTrack>, Vec<String>) {
        let mut found: Vec<NleMusicLibraryTrack> = Vec::new();
        let mut warns: Vec<String> = Vec::new();
        if src_mode == "all" || src_mode == "openverse" {
            match search_openverse_music(q, pg) {
                Ok(items) => found.extend(items),
                Err(err) => warns.push(err),
            }
        }
        if src_mode == "all" || src_mode == "archive" {
            match search_archive_music(q, pg) {
                Ok(items) => found.extend(items),
                Err(err) => warns.push(err),
            }
        }
        (found, warns)
    };

    let (mut tracks, mut warnings) = run_query(&effective_query);

    // Broaden generic mood/instrument queries when overly narrow, without distorting song titles.
    if tracks.is_empty() {
        let words: Vec<&str> = effective_query.split_whitespace().collect();
        if words.len() > 1
            && matches!(words.last().copied(), Some("piano" | "violin" | "beat" | "rain"))
        {
            let fallback_q = words.last().copied().unwrap_or("piano");
            let (fb_tracks, fb_warns) = run_query(fallback_q);
            if !fb_tracks.is_empty() {
                tracks = fb_tracks;
                effective_query = fallback_q.to_owned();
            }
            warnings.extend(fb_warns);
        }
    }

    let wants_sfx = wants_sfx_query(query);
    let tracks = filter_and_rank_music_tracks(tracks, wants_sfx);

    if tracks.is_empty() && !warnings.is_empty() {
        return Err(warnings.join("；"));
    }

    Ok(NleMusicSearchResponse {
        tracks,
        effective_query,
        warnings,
    })
}

pub fn download_music_track_blocking(
    root: &Path,
    url: &str,
    title: Option<&str>,
) -> Result<NleDownloadedMusicResult, String> {
    use std::io::Read as _;
    let clean_url = url.trim();
    yz_kernel::validate_credential_url(clean_url, false)?;

    let low_url = clean_url.to_ascii_lowercase();
    let guess_ext = if low_url.contains(".wav") {
        "wav"
    } else if low_url.contains(".ogg") {
        "ogg"
    } else if low_url.contains(".m4a") {
        "m4a"
    } else {
        "mp3"
    };

    let mut hasher = Sha256::new();
    hasher.update(clean_url.as_bytes());
    let key = format!("{:x}", hasher.finalize());

    let dir = root.join("music-exports");
    std::fs::create_dir_all(&dir).map_err(|e| format!("建配乐输出目录失败：{e}"))?;

    // Reuse cached file on disk when already downloaded for this URL.
    let cached_path = ["mp3", "wav", "ogg", "m4a"]
        .iter()
        .map(|e| dir.join(format!("lib-{}.{e}", &key[..12])))
        .find(|p| p.metadata().map(|m| m.len() >= 1024).unwrap_or(false));

    let out_path = if let Some(existing) = cached_path {
        existing
    } else {
        let resp = ureq::get(clean_url)
            .set("User-Agent", "YunCaiStudio/0.1 (https://yuncai.site)")
            .timeout(Duration::from_secs(45))
            .call()
            .map_err(|e| format!("下载在线配乐失败：{e}"))?;

        let ctype = resp.header("Content-Type").unwrap_or("").to_ascii_lowercase();
        let ext = if guess_ext != "mp3" {
            guess_ext
        } else if ctype.contains("wav") {
            "wav"
        } else if ctype.contains("ogg") {
            "ogg"
        } else if ctype.contains("mp4") || ctype.contains("aac") {
            "m4a"
        } else {
            "mp3"
        };

        const MAX_AUDIO_BYTES: usize = 32 * 1024 * 1024;
        let mut buf = Vec::new();
        let mut reader = resp.into_reader().take((MAX_AUDIO_BYTES + 1) as u64);
        reader
            .read_to_end(&mut buf)
            .map_err(|e| format!("读取在线音频流失败：{e}"))?;
        if buf.len() > MAX_AUDIO_BYTES {
            return Err("在线音频超过 32MB 上限，请选择更短的配乐片段".to_owned());
        }
        if buf.len() < 1024 {
            return Err("下载到的音频文件过小或无效，请换一首重试".to_owned());
        }

        let target = dir.join(format!("lib-{}.{ext}", &key[..12]));
        std::fs::write(&target, &buf).map_err(|e| format!("保存配乐文件失败：{e}"))?;
        target
    };

    let path_str = out_path.to_string_lossy().into_owned();
    let ffprobe_bin = ffprobe_path().ok();
    let duration_sec = probe_audio_duration(ffprobe_bin.as_deref(), &out_path).unwrap_or(24.0);
    let waveform_peaks = extract_audio_peaks(root, &path_str, Some(96)).unwrap_or_default();
    let label = title
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("在线配乐")
        .chars()
        .take(36)
        .collect();

    Ok(NleDownloadedMusicResult {
        source_path: path_str,
        label,
        duration_sec,
        waveform_peaks,
    })
}

#[tauri::command]
pub async fn nle_search_music_library(
    query: String,
    source: Option<String>,
    page: Option<u32>,
) -> Result<NleMusicSearchResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        search_music_library_blocking(&query, source.as_deref(), page)
    })
    .await
    .map_err(|e| format!("在线音乐搜索线程失败：{e}"))?
}

#[tauri::command]
pub async fn nle_download_music_track(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    url: String,
    title: Option<String>,
) -> Result<NleDownloadedMusicResult, String> {
    let root = state.data_root().to_path_buf();
    let res = tauri::async_runtime::spawn_blocking(move || {
        download_music_track_blocking(&root, &url, title.as_deref())
    })
    .await
    .map_err(|e| format!("在线音乐下载线程失败：{e}"))??;
    #[cfg(feature = "protocol-asset")]
    {
        use tauri::Manager;
        let _ = app.asset_protocol_scope().allow_file(Path::new(&res.source_path));
    }
    Ok(res)
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NleVideoServiceStatus {
    pub configured: bool,
    pub provider_label: String,
    pub protocol: String,
    pub model: String,
    pub mock_mode: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleGenerateI2vRequest {
    pub prompt: String,
    #[serde(default)]
    pub first_frame_path: Option<String>,
    #[serde(default)]
    pub last_frame_path: Option<String>,
    #[serde(default)]
    pub ratio: Option<String>,
    #[serde(default)]
    pub duration_sec: Option<u32>,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub shot_id: Option<String>,
    #[serde(default)]
    pub timeout_sec: Option<u64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NleGenerateI2vResult {
    pub video_path: String,
    pub provider_label: String,
    pub model: String,
    pub protocol: String,
    pub duration_sec: f64,
    pub width: Option<u32>,
    pub height: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub job_id: Option<String>,
    #[serde(default)]
    pub reused_checkpoint: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleVideoJobRecord {
    pub job_id: String,
    pub params_hash: String,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub shot_id: Option<String>,
    pub provider_label: String,
    pub protocol: String,
    pub model: String,
    pub upstream_job_id: String,
    /// "submitted" | "polling" | "succeeded" | "failed" | "reconcile_pending"
    pub status: String,
    #[serde(default)]
    pub video_path: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub retries: u32,
    pub created_at: u64,
    pub updated_at: u64,
}

fn now_unix_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn nle_video_jobs_path(root: &Path) -> PathBuf {
    root.join("saios").join("nle-video-jobs.json")
}

pub fn load_nle_video_jobs(root: &Path) -> Vec<NleVideoJobRecord> {
    let p = nle_video_jobs_path(root);
    let Ok(raw) = std::fs::read_to_string(&p) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<NleVideoJobRecord>>(&raw).unwrap_or_default()
}

fn save_nle_video_jobs(root: &Path, jobs: &[NleVideoJobRecord]) -> Result<(), String> {
    let p = nle_video_jobs_path(root);
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("建任务台账目录失败：{e}"))?;
    }
    let tmp = p.with_extension("json.tmp");
    let body = serde_json::to_string_pretty(jobs).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, body).map_err(|e| format!("写任务台账失败：{e}"))?;
    std::fs::rename(&tmp, &p).map_err(|e| format!("原子落盘任务台账失败：{e}"))
}

fn upsert_nle_video_job(root: &Path, rec: NleVideoJobRecord) -> Result<(), String> {
    let mut jobs = load_nle_video_jobs(root);
    if let Some(pos) = jobs.iter().position(|j| j.job_id == rec.job_id) {
        jobs[pos] = rec;
    } else {
        jobs.insert(0, rec);
    }
    jobs.truncate(120);
    save_nle_video_jobs(root, &jobs)
}

fn compute_i2v_params_hash(
    prompt: &str,
    ratio: &str,
    duration_sec: u32,
    first_frame: Option<&str>,
    last_frame: Option<&str>,
    model: &str,
) -> String {
    let mut hasher = Sha256::new();
    hasher.update(prompt.as_bytes());
    hasher.update(b"|");
    hasher.update(ratio.as_bytes());
    hasher.update(b"|");
    hasher.update(duration_sec.to_string().as_bytes());
    hasher.update(b"|");
    hasher.update(first_frame.unwrap_or("").as_bytes());
    hasher.update(b"|");
    hasher.update(last_frame.unwrap_or("").as_bytes());
    hasher.update(b"|");
    hasher.update(model.as_bytes());
    format!("{:x}", hasher.finalize())
}

enum NleVideoTarget {
    Seedance(crate::models::VideoServiceRecord),
    SiliconFlow(crate::models::VideoServiceRecord),
    Muse(crate::muse_video::MuseVideoConfig),
}

fn resolve_nle_video_target(root: &Path) -> Option<NleVideoTarget> {
    use yz_story_video::providers::{
        detect_video_protocol, DEFAULT_SILICONFLOW_WAN_I2V_MODEL, DEFAULT_VOLCENGINE_SEEDANCE_MODEL,
        PROTOCOL_SILICONFLOW_WAN, PROTOCOL_VOLCENGINE_SEEDANCE,
    };
    if let Some(m) = crate::resolve_muse_video_config(root) {
        match detect_video_protocol(&m.base_url, &m.model) {
            Some(PROTOCOL_VOLCENGINE_SEEDANCE) => {
                return Some(NleVideoTarget::Seedance(crate::models::VideoServiceRecord {
                    id: m.provider_id.unwrap_or_else(|| "ark".to_owned()),
                    label: m.label,
                    base_url: m.base_url,
                    model: m.model,
                    key: m.key,
                }));
            }
            Some(PROTOCOL_SILICONFLOW_WAN) => {
                return Some(NleVideoTarget::SiliconFlow(crate::models::VideoServiceRecord {
                    id: m.provider_id.unwrap_or_else(|| "siliconflow".to_owned()),
                    label: m.label,
                    base_url: m.base_url,
                    model: m.model,
                    key: m.key,
                }));
            }
            _ => return Some(NleVideoTarget::Muse(m)),
        }
    }
    if let Some(s) = crate::models::provider_by_host_with_key(
        root,
        "volces.com",
        DEFAULT_VOLCENGINE_SEEDANCE_MODEL,
    ) {
        return Some(NleVideoTarget::Seedance(s));
    }
    if let Some(sf) = crate::models::provider_by_host_with_key(
        root,
        "siliconflow",
        DEFAULT_SILICONFLOW_WAN_I2V_MODEL,
    ) {
        return Some(NleVideoTarget::SiliconFlow(sf));
    }
    None
}

pub fn probe_video_service_blocking(root: &Path) -> NleVideoServiceStatus {
    use yz_story_video::providers::{
        PROTOCOL_MUSE_VIDEO, PROTOCOL_SILICONFLOW_WAN, PROTOCOL_VOLCENGINE_SEEDANCE,
    };
    let mock_mode = matches!(
        std::env::var("YZ_FORCE_MOCK").as_deref(),
        Ok("1") | Ok("true")
    ) || crate::provider_mode::is_mock(root);
    match resolve_nle_video_target(root) {
        Some(NleVideoTarget::Seedance(rec)) => NleVideoServiceStatus {
            configured: true,
            provider_label: rec.label,
            protocol: PROTOCOL_VOLCENGINE_SEEDANCE.to_owned(),
            model: rec.model,
            mock_mode,
            reason: None,
        },
        Some(NleVideoTarget::SiliconFlow(rec)) => NleVideoServiceStatus {
            configured: true,
            provider_label: rec.label,
            protocol: PROTOCOL_SILICONFLOW_WAN.to_owned(),
            model: rec.model,
            mock_mode,
            reason: None,
        },
        Some(NleVideoTarget::Muse(cfg)) => NleVideoServiceStatus {
            configured: true,
            provider_label: cfg.label,
            protocol: PROTOCOL_MUSE_VIDEO.to_owned(),
            model: cfg.model,
            mock_mode,
            reason: None,
        },
        None => NleVideoServiceStatus {
            configured: mock_mode,
            provider_label: if mock_mode {
                "本地演练视频通道 (Mock H.264)".to_owned()
            } else {
                "未配置外部视频模型".to_owned()
            },
            protocol: if mock_mode { "mock" } else { "none" }.to_owned(),
            model: if mock_mode {
                "mock-moving-bar-h264".to_owned()
            } else {
                String::new()
            },
            mock_mode,
            reason: (!mock_mode).then(|| "未配置可用 Seedance / Wan2.2 / Muse 视频接口".to_owned()),
        },
    }
}

pub fn generate_i2v_clip_blocking(
    root: &Path,
    req: &NleGenerateI2vRequest,
) -> Result<NleGenerateI2vResult, String> {
    use yz_story_video::providers::{
        download_video_verified, encode_image_file_as_data_uri, seedance_poll, seedance_submit,
        siliconflow_poll, siliconflow_submit, SiliconFlowWanConfig, VideoGenerateRequest,
        VideoPollOutcome, VideoReferenceInput, VolcengineSeedanceConfig, PROTOCOL_MUSE_VIDEO,
        PROTOCOL_SILICONFLOW_WAN, PROTOCOL_VOLCENGINE_SEEDANCE,
    };

    let clean_prompt = req.prompt.trim();
    if clean_prompt.is_empty() {
        return Err("视频生成提示词不能为空".to_owned());
    }
    let ratio = req
        .ratio
        .as_deref()
        .map(str::trim)
        .filter(|s| matches!(*s, "16:9" | "9:16" | "1:1"))
        .unwrap_or("16:9")
        .to_owned();
    let duration_sec = req.duration_sec.unwrap_or(5).clamp(4, 10);

    let out_dir = root.join("videos");
    std::fs::create_dir_all(&out_dir).map_err(|e| format!("建生成视频目录失败：{e}"))?;
    let out_mp4 = out_dir.join(format!("gen-i2v-{}.mp4", &uuid::Uuid::new_v4().simple().to_string()[..10]));

    let mock_mode = matches!(
        std::env::var("YZ_FORCE_MOCK").as_deref(),
        Ok("1") | Ok("true")
    ) || crate::provider_mode::is_mock(root);

    if mock_mode {
        let ffmpeg = ffmpeg_path()?;
        let st = run_hidden_cmd(&ffmpeg)
            .args([
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=640x360:rate=24:duration=2",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
                "-movflags",
                "+faststart",
            ])
            .arg(&out_mp4)
            .status()
            .map_err(|e| format!("演练视频生成失败：{e}"))?;
        if !st.success() || !out_mp4.is_file() {
            return Err("演练视频生成未成功".to_owned());
        }
        let probe = probe_media(&out_mp4)?;
        return Ok(NleGenerateI2vResult {
            video_path: out_mp4.to_string_lossy().into_owned(),
            provider_label: "本地演练视频通道 (Mock H.264)".to_owned(),
            model: "mock-moving-bar-h264".to_owned(),
            protocol: "mock".to_owned(),
            duration_sec: probe.duration_sec,
            width: probe.width,
            height: probe.height,
            job_id: None,
            reused_checkpoint: false,
        });
    }

    let target = resolve_nle_video_target(root).ok_or_else(|| {
        "尚未配置可用 AI 视频生成服务，请先在「系统设置 → 模型中心」配置火山方舟 Seedance、硅基流动 Wan2.2 或 Muse 视频服务。".to_owned()
    })?;

    let mut references = Vec::new();
    let first_frame = req
        .first_frame_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && Path::new(s).is_file())
        .map(str::to_owned);
    let last_frame = req
        .last_frame_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && Path::new(s).is_file())
        .map(str::to_owned);
    if let Some(ref fp) = first_frame {
        references.push(VideoReferenceInput {
            role: "first_frame".to_owned(),
            image_data_uri_or_url: encode_image_file_as_data_uri(Path::new(fp))?,
        });
    }
    if let Some(ref lp) = last_frame {
        references.push(VideoReferenceInput {
            role: "last_frame".to_owned(),
            image_data_uri_or_url: encode_image_file_as_data_uri(Path::new(lp))?,
        });
    }

    let target_model = match &target {
        NleVideoTarget::Seedance(rec) => rec.model.clone(),
        NleVideoTarget::SiliconFlow(rec) => rec.model.clone(),
        NleVideoTarget::Muse(cfg) => cfg.model.clone(),
    };
    let params_hash = compute_i2v_params_hash(
        clean_prompt,
        &ratio,
        duration_sec,
        first_frame.as_deref(),
        last_frame.as_deref(),
        &target_model,
    );

    // 优先检查异步任务台账：已完成则直接复用产物；超时挂起/进行中则按原 upstream_job_id 续查，严禁重复提交计费任务
    let existing_jobs = load_nle_video_jobs(root);
    if let Some(done_job) = existing_jobs.iter().find(|j| {
        j.params_hash == params_hash
            && j.status == "succeeded"
            && j.video_path
                .as_deref()
                .map(|vp| Path::new(vp).is_file())
                .unwrap_or(false)
    }) {
        let vp = done_job.video_path.clone().unwrap();
        if let Ok(probe) = probe_media(Path::new(&vp)) {
            return Ok(NleGenerateI2vResult {
                video_path: vp,
                provider_label: done_job.provider_label.clone(),
                model: done_job.model.clone(),
                protocol: done_job.protocol.clone(),
                duration_sec: probe.duration_sec,
                width: probe.width,
                height: probe.height,
                job_id: Some(done_job.job_id.clone()),
                reused_checkpoint: true,
            });
        }
    }

    let pending_checkpoint = existing_jobs.into_iter().find(|j| {
        j.params_hash == params_hash
            && matches!(j.status.as_str(), "submitted" | "polling" | "reconcile_pending")
            && !j.upstream_job_id.trim().is_empty()
    });

    let (local_job_id, provider_label, model, protocol, job_id, retries, reused_checkpoint) =
        if let Some(prev_job) = pending_checkpoint {
            (
                prev_job.job_id,
                prev_job.provider_label,
                prev_job.model,
                prev_job.protocol,
                prev_job.upstream_job_id,
                prev_job.retries + 1,
                true,
            )
        } else {
            let (pl, md, pr, up_id) = match &target {
                NleVideoTarget::Seedance(rec) => {
                    let cfg = VolcengineSeedanceConfig {
                        base_url: rec.base_url.clone(),
                        api_key: rec.key.clone(),
                    };
                    let vreq = VideoGenerateRequest {
                        model: rec.model.clone(),
                        prompt: clean_prompt.to_owned(),
                        negative_prompt: Some("blurry, low quality, distorted face, static freeze, watermark, text".to_owned()),
                        ratio: ratio.clone(),
                        duration_sec,
                        generate_audio: false,
                        references,
                    };
                    let res = seedance_submit(&cfg, &vreq)?;
                    (
                        rec.label.clone(),
                        rec.model.clone(),
                        PROTOCOL_VOLCENGINE_SEEDANCE.to_owned(),
                        res.upstream_job_id,
                    )
                }
                NleVideoTarget::SiliconFlow(rec) => {
                    let cfg = SiliconFlowWanConfig {
                        base_url: rec.base_url.clone(),
                        api_key: rec.key.clone(),
                    };
                    let vreq = VideoGenerateRequest {
                        model: rec.model.clone(),
                        prompt: clean_prompt.to_owned(),
                        negative_prompt: Some("blurry, low quality, distorted face, static freeze, watermark, text".to_owned()),
                        ratio: ratio.clone(),
                        duration_sec,
                        generate_audio: false,
                        references,
                    };
                    let res = siliconflow_submit(&cfg, &vreq)?;
                    (
                        rec.label.clone(),
                        rec.model.clone(),
                        PROTOCOL_SILICONFLOW_WAN.to_owned(),
                        res.upstream_job_id,
                    )
                }
                NleVideoTarget::Muse(cfg) => {
                    let landscape = ratio != "9:16";
                    let res = crate::muse_video::submit(
                        cfg,
                        clean_prompt,
                        duration_sec,
                        landscape,
                        first_frame.as_deref().map(Path::new),
                    )?;
                    (
                        cfg.label.clone(),
                        cfg.model.clone(),
                        PROTOCOL_MUSE_VIDEO.to_owned(),
                        res.id,
                    )
                }
            };
            let lid = format!("vjob-{}", &uuid::Uuid::new_v4().simple().to_string()[..10]);
            (lid, pl, md, pr, up_id, 0, false)
        };

    let now_ts = now_unix_secs();
    let mut job_rec = NleVideoJobRecord {
        job_id: local_job_id.clone(),
        params_hash,
        project_id: req.project_id.clone(),
        shot_id: req.shot_id.clone(),
        provider_label: provider_label.clone(),
        protocol: protocol.clone(),
        model: model.clone(),
        upstream_job_id: job_id.clone(),
        status: "polling".to_owned(),
        video_path: None,
        error: None,
        retries,
        created_at: now_ts,
        updated_at: now_ts,
    };
    let _ = upsert_nle_video_job(root, job_rec.clone());

    let started = Instant::now();
    let max_wait = Duration::from_secs(req.timeout_sec.unwrap_or(240).clamp(10, 600));
    let download_url = loop {
        if started.elapsed() > max_wait {
            job_rec.status = "reconcile_pending".to_owned();
            job_rec.error = Some("轮询超时，已保留上游任务单号待后续核账恢复".to_owned());
            job_rec.updated_at = now_unix_secs();
            let _ = upsert_nle_video_job(root, job_rec);
            return Err(format!("{provider_label} 生成超时（超过 {}s），已保留任务单号 {job_id} 供后续续查恢复，不会重复提交计费请求", max_wait.as_secs()));
        }
        std::thread::sleep(Duration::from_secs(2));
        let outcome = match &target {
            NleVideoTarget::Seedance(rec) => seedance_poll(
                &VolcengineSeedanceConfig {
                    base_url: rec.base_url.clone(),
                    api_key: rec.key.clone(),
                },
                &job_id,
            )?,
            NleVideoTarget::SiliconFlow(rec) => siliconflow_poll(
                &SiliconFlowWanConfig {
                    base_url: rec.base_url.clone(),
                    api_key: rec.key.clone(),
                },
                &job_id,
            )?,
            NleVideoTarget::Muse(cfg) => match crate::muse_video::poll_detailed(cfg, &out_dir, &job_id)? {
                crate::muse_video::MusePollOutcome::Queued => VideoPollOutcome::Pending { progress: None },
                crate::muse_video::MusePollOutcome::Running(p) => VideoPollOutcome::Running { progress: p },
                crate::muse_video::MusePollOutcome::Succeeded { path } => VideoPollOutcome::Succeeded {
                    download_url: format!("local://{path}"),
                },
                crate::muse_video::MusePollOutcome::Failed(e)
                | crate::muse_video::MusePollOutcome::DownloadFailed { error: e, .. } => {
                    VideoPollOutcome::Failed { error: e }
                }
                crate::muse_video::MusePollOutcome::Cancelled => VideoPollOutcome::Cancelled,
            },
        };
        match outcome {
            VideoPollOutcome::Pending { .. } | VideoPollOutcome::Running { .. } => continue,
            VideoPollOutcome::Succeeded { download_url } => break download_url,
            VideoPollOutcome::Failed { error } => {
                job_rec.status = "failed".to_owned();
                job_rec.error = Some(error.clone());
                job_rec.updated_at = now_unix_secs();
                let _ = upsert_nle_video_job(root, job_rec);
                return Err(format!("{provider_label} 生成失败：{error}"));
            }
            VideoPollOutcome::Cancelled => {
                job_rec.status = "failed".to_owned();
                job_rec.error = Some("用户或上游已取消".to_owned());
                job_rec.updated_at = now_unix_secs();
                let _ = upsert_nle_video_job(root, job_rec);
                return Err(format!("{provider_label} 已取消生成任务"));
            }
        }
    };

    let final_path = if let Some(local) = download_url.strip_prefix("local://") {
        PathBuf::from(local)
    } else {
        download_video_verified(&download_url, None, &out_mp4)?;
        out_mp4
    };
    let probe = probe_media(&final_path)?;
    job_rec.status = "succeeded".to_owned();
    job_rec.video_path = Some(final_path.to_string_lossy().into_owned());
    job_rec.error = None;
    job_rec.updated_at = now_unix_secs();
    let _ = upsert_nle_video_job(root, job_rec);

    Ok(NleGenerateI2vResult {
        video_path: final_path.to_string_lossy().into_owned(),
        provider_label,
        model,
        protocol,
        duration_sec: probe.duration_sec,
        width: probe.width,
        height: probe.height,
        job_id: Some(local_job_id),
        reused_checkpoint,
    })
}

#[tauri::command]
pub async fn nle_list_video_jobs(
    state: tauri::State<'_, crate::AppState>,
) -> Result<Vec<NleVideoJobRecord>, String> {
    let root = state.data_root().to_path_buf();
    Ok(load_nle_video_jobs(&root))
}

#[tauri::command]
pub async fn nle_probe_video_service(
    state: tauri::State<'_, crate::AppState>,
) -> Result<NleVideoServiceStatus, String> {
    let root = state.data_root().to_path_buf();
    Ok(probe_video_service_blocking(&root))
}

#[tauri::command]
pub async fn nle_generate_i2v_clip(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    request: NleGenerateI2vRequest,
) -> Result<NleGenerateI2vResult, String> {
    let root = state.data_root().to_path_buf();
    let res = tauri::async_runtime::spawn_blocking(move || generate_i2v_clip_blocking(&root, &request))
        .await
        .map_err(|e| format!("AI 视频生成线程失败：{e}"))??;
    #[cfg(feature = "protocol-asset")]
    {
        use tauri::Manager;
        let _ = app.asset_protocol_scope().allow_file(Path::new(&res.video_path));
    }
    Ok(res)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleAnimeClipResult {
    pub id: String,
    pub title: String,
    pub video_url: String,
    pub preview_url: String,
    pub width: u32,
    pub height: u32,
    pub file_size: u64,
    pub file_ext: String,
    pub tags: Vec<String>,
    pub detail_url: String,
    pub quality_tier: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleAnimeClipSearchResponse {
    pub clips: Vec<NleAnimeClipResult>,
    pub effective_tags: String,
    pub filtered_low_res_count: usize,
}

pub fn expand_anime_search_tags(raw: &str) -> String {
    let clean = raw.trim();
    if clean.is_empty() {
        return "character_acting rating:s".to_owned();
    }
    let mappings: &[(&[&str], &str)] = &[
        (&["麻枝准", "clannad", "团子"], "clannad"),
        (&["京阿尼", "京都动画", "紫罗兰"], "violet_evergarden"),
        (&["新海诚", "你的名字"], "makoto_shinkai"),
        (&["吹响", "上低音号"], "hibike!_euphonium"),
        (&["轻音"], "k-on!"),
        (&["背景", "风景", "空镜", "樱花", "雪", "初雪"], "background_animation"),
        (&["烟花"], "fireworks"),
        (&["打斗", "战斗", "名场面"], "fighting"),
        (&["特效", "作画"], "effects"),
        (&["哭", "泪", "纯爱", "虐", "特写", "人物"], "character_acting"),
        (&["奔跑", "跑步"], "running"),
        (&["kanon"], "kanon"),
        (&["air"], "air"),
    ];
    let low = clean.to_ascii_lowercase();
    let mut tags: Vec<String> = Vec::new();
    for (kws, tag) in mappings {
        if kws.iter().any(|k| low.contains(k) || clean.contains(k)) && !tags.iter().any(|t| t == tag) {
            tags.push((*tag).to_owned());
        }
    }
    if tags.is_empty() {
        if clean.is_ascii() {
            for tok in clean.split_whitespace().take(1) {
                let t = tok.trim();
                if !t.is_empty() && !t.starts_with("rating:") {
                    tags.push(t.to_owned());
                }
            }
        } else {
            tags.push("character_acting".to_owned());
        }
    }
    if !tags.iter().any(|t| t.starts_with("rating:")) {
        tags.push("rating:s".to_owned());
    }
    tags.join(" ")
}

pub fn parse_sakugabooru_posts(
    val: &serde_json::Value,
    min_height: u32,
) -> (Vec<NleAnimeClipResult>, usize) {
    let Some(arr) = val.as_array() else {
        return (Vec::new(), 0);
    };
    let mut clips = Vec::new();
    let mut filtered_low_res_count = 0usize;

    for item in arr {
        let rating = item.get("rating").and_then(|v| v.as_str()).unwrap_or("");
        if rating != "s" {
            continue;
        }
        let ext = item
            .get("file_ext")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        if !matches!(ext.as_str(), "mp4" | "webm" | "mov") {
            continue;
        }
        let video_url = item
            .get("file_url")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        if !video_url.starts_with("https://") {
            continue;
        }
        let width = item.get("width").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
        let height = item.get("height").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
        if width < 480 || height < min_height {
            filtered_low_res_count += 1;
            continue;
        }
        let id_num = item.get("id").and_then(|v| v.as_u64()).unwrap_or(0);
        let preview_url = item
            .get("preview_url")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_owned();
        let file_size = item.get("file_size").and_then(|v| v.as_u64()).unwrap_or(0);
        let raw_tags = item
            .get("tags")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .split_whitespace()
            .take(6)
            .map(str::to_owned)
            .collect::<Vec<_>>();
        let title = if raw_tags.is_empty() {
            format!("Sakuga #{id_num}")
        } else {
            raw_tags.iter().take(3).cloned().collect::<Vec<_>>().join(" · ")
        };
        let quality_tier = if height >= 2160 {
            "4K"
        } else if height >= 1080 {
            "1080P+"
        } else if height >= 720 {
            "720P"
        } else if height >= 480 {
            "480P"
        } else {
            "SD"
        }
        .to_owned();

        clips.push(NleAnimeClipResult {
            id: format!("sb-{id_num}"),
            title,
            video_url: video_url.to_owned(),
            preview_url,
            width,
            height,
            file_size,
            file_ext: ext.to_ascii_uppercase(),
            tags: raw_tags,
            detail_url: format!("https://www.sakugabooru.com/post/show/{id_num}"),
            quality_tier,
        });
    }

    clips.sort_by(|a, b| (b.height, b.width, b.file_size).cmp(&(a.height, a.width, a.file_size)));
    (clips, filtered_low_res_count)
}

pub fn search_anime_clips_blocking(
    query: &str,
    min_height: Option<u32>,
    page: Option<u32>,
) -> Result<NleAnimeClipSearchResponse, String> {
    let effective_tags = expand_anime_search_tags(query);
    let min_h = min_height.unwrap_or(480).clamp(360, 2160);
    let pg = page.unwrap_or(1).max(1);
    let url = format!(
        "https://www.sakugabooru.com/post.json?tags={}&limit=24&page={}",
        percent_encode_uri(&effective_tags),
        pg
    );
    let resp = ureq::get(&url)
        .set("User-Agent", "YunCaiStudio/0.1 (https://yuncai.site)")
        .set("Accept", "application/json")
        .timeout(Duration::from_secs(10))
        .call()
        .map_err(|e| format!("Sakugabooru 原画切片检索失败：{e}"))?;
    let body: serde_json::Value = resp
        .into_json()
        .map_err(|e| format!("解析 Sakugabooru 响应失败：{e}"))?;
    let (mut clips, mut filtered_low_res_count) = parse_sakugabooru_posts(&body, min_h);
    if clips.is_empty() && min_h > 480 {
        let (fb_clips, fb_filtered) = parse_sakugabooru_posts(&body, 480);
        if !fb_clips.is_empty() {
            clips = fb_clips;
            filtered_low_res_count = fb_filtered;
        }
    }
    Ok(NleAnimeClipSearchResponse {
        clips,
        effective_tags,
        filtered_low_res_count,
    })
}

#[tauri::command]
pub async fn nle_search_anime_clips(
    query: String,
    min_height: Option<u32>,
    page: Option<u32>,
) -> Result<NleAnimeClipSearchResponse, String> {
    tauri::async_runtime::spawn_blocking(move || search_anime_clips_blocking(&query, min_height, page))
        .await
        .map_err(|e| format!("动画原画检索线程失败：{e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_word_level_karaoke_ass_subtitles() {
        let cues = vec![NleSubtitleCueInput {
            start: 1.0,
            end: 2.2,
            text: "你好世界".to_owned(),
            speaker: None,
            words: vec![
                VoiceWord { start: 1.0, end: 1.5, word: "你好".to_owned() },
                VoiceWord { start: 1.5, end: 2.2, word: "世界".to_owned() },
            ],
        }];
        let ass = build_nle_ass_subtitles(&cues, "douyin", 720, 1280).expect("ass generated");
        assert!(ass.contains("{\\kf50}你好{\\kf70}世界"), "{ass}");
        assert!(ass.contains("PlayResX: 720"));

        let long_cues = vec![
            NleSubtitleCueInput {
                start: 0.0,
                end: 4.0,
                text: "可正是这些提前造好的假街和样板段让出发更从容".to_owned(),
                speaker: None,
                words: vec![
                    VoiceWord { start: 0.0, end: 1.5, word: "可正是这些提前造好的".to_owned() },
                    VoiceWord { start: 1.5, end: 2.8, word: "「假街」、提前试过的".to_owned() },
                    VoiceWord { start: 2.8, end: 4.0, word: "样板段，让出发变得从容。".to_owned() },
                ],
            },
            NleSubtitleCueInput {
                start: 4.2,
                end: 7.0,
                text: "这是一句超过二十二个汉字的长纯文本字幕确保在竖屏安全框内自动换行".to_owned(),
                speaker: None,
                words: vec![],
            },
        ];
        let wrapped_ass = build_nle_ass_subtitles(&long_cues, "douyin", 720, 1280).expect("wrapped ass");
        assert!(wrapped_ass.contains("\\N"), "expected explicit \\N wrap in:\n{wrapped_ass}");
    }

    #[test]
    fn builds_multiclip_xfade_and_sidechain_ducking_filter_graph() {
        let req = NleRenderRequest {
            clips: vec![
                NleVideoClipInput {
                    source_path: "a.mp4".to_owned(),
                    media_type: "video".to_owned(),
                    source_start: 0.0,
                    source_end: 4.0,
                    speed: 1.0,
                    volume: 1.0,
                    fit: "cover".to_owned(),
                    motion_preset: None,
                    transition_after: "fade".to_owned(),
                    transition_duration: 0.5,
                    ..Default::default()
                },
                NleVideoClipInput {
                    source_path: "b.png".to_owned(),
                    media_type: "image".to_owned(),
                    source_start: 0.0,
                    source_end: 3.0,
                    speed: 1.0,
                    volume: 1.0,
                    fit: "cover".to_owned(),
                    motion_preset: Some("zoom_in".to_owned()),
                    transition_after: "none".to_owned(),
                    transition_duration: 0.0,
                    ..Default::default()
                },
            ],
            subtitles: vec![],
            subtitle_mode: "none".to_owned(),
            subtitle_preset: "douyin".to_owned(),
            voiceover_clips: vec![NleAudioClipInput {
                source_path: "vo.mp3".to_owned(),
                timeline_start: 0.5,
                source_start: 0.0,
                source_end: 5.0,
                volume: 1.0,
                fade_in: 0.1,
                fade_out: 0.1,
                duck_on_speech: true,
                ..Default::default()
            }],
            bgm_clips: vec![NleAudioClipInput {
                source_path: "bgm.mp3".to_owned(),
                timeline_start: 0.0,
                source_start: 0.0,
                source_end: 6.5,
                volume: 0.45,
                fade_in: 0.5,
                fade_out: 0.8,
                duck_on_speech: true,
                ..Default::default()
            }],
            overlays: vec![],
            ratio: "9:16".to_owned(),
            fps: Some(30),
            output_name: None,
            ..Default::default()
        };
        let (graph, dur, v_lbl, a_lbl) =
            build_nle_filter_graph(&req, &[true, false], 720, 1280, 30, None).expect("graph ok");
        assert!((dur - 6.5).abs() < 0.01, "expected 6.5 got {dur}");
        assert!(graph.contains("scale=1440:2560"), "expected 2x oversampled spatial stage before zoompan:\n{graph}");
        assert!(graph.contains("unsharp=3:3:0.30"), "expected subtle sharpening:\n{graph}");
        assert!(graph.contains("loudnorm=I=-16:TP=-1.5:LRA=11"), "expected EBU R128 loudness mastering:\n{graph}");
        assert!(graph.contains("xfade=transition=fade:duration=0.500:offset=3.500"));
        assert!(graph.contains("acrossfade=d=0.500"));
        assert!(graph.contains("sidechaincompress"));
        assert_eq!(v_lbl, "[vx1]");
        assert_eq!(a_lbl, "[amaster]");
    }

    #[test]
    fn probes_and_generates_mock_i2v_clip() {
        let Ok(_ffmpeg) = ffmpeg_path() else {
            return;
        };
        let tmp = std::env::temp_dir().join(format!("yc-nle-i2v-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&tmp).unwrap();
        crate::provider_mode::set(&tmp, crate::provider_mode::ProviderMode::Mock).unwrap();

        let status = probe_video_service_blocking(&tmp);
        assert!(status.configured);
        assert!(status.mock_mode);
        assert_eq!(status.protocol, "mock");

        let res = generate_i2v_clip_blocking(
            &tmp,
            &NleGenerateI2vRequest {
                prompt: "雪夜樱花树下缓慢推进特写，光影柔焦".to_owned(),
                first_frame_path: None,
                last_frame_path: None,
                ratio: Some("16:9".to_owned()),
                duration_sec: Some(5),
                ..Default::default()
            },
        )
        .expect("mock i2v clip ok");
        assert!(Path::new(&res.video_path).is_file());
        assert_eq!(res.width, Some(640));
        assert_eq!(res.height, Some(360));
        assert!(res.duration_sec >= 1.5);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn renders_real_multiclip_nle_composition_with_ffmpeg() {
        let Ok(ffmpeg) = ffmpeg_path() else {
            return;
        };
        let tmp = std::env::temp_dir().join(format!("yc-nle-test-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&tmp).unwrap();
        let data = UserData::at(tmp.clone());

        let clip1 = tmp.join("c1.mp4");
        let clip2 = tmp.join("c2.mp4");
        let bgm = tmp.join("bgm.mp3");
        for (p, color, freq) in [(&clip1, "blue", 330), (&clip2, "red", 440)] {
            let st = run_hidden_cmd(&ffmpeg)
                .args([
                    "-y", "-hide_banner", "-loglevel", "error",
                    "-f", "lavfi", "-i", &format!("color=c={color}:s=320x240:r=24:d=2.2"),
                    "-f", "lavfi", "-i", &format!("sine=frequency={freq}:sample_rate=44100:duration=2.2"),
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
                ])
                .arg(p)
                .status()
                .unwrap();
            assert!(st.success());
        }
        let st_bgm = run_hidden_cmd(&ffmpeg)
            .args([
                "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "sine=frequency=220:sample_rate=44100:duration=4.5",
                "-c:a", "libmp3lame",
            ])
            .arg(&bgm)
            .status()
            .unwrap();
        assert!(st_bgm.success());

        let req = NleRenderRequest {
            clips: vec![
                NleVideoClipInput {
                    source_path: clip1.to_string_lossy().to_string(),
                    media_type: "video".to_owned(),
                    source_start: 0.0,
                    source_end: 2.0,
                    speed: 1.0,
                    volume: 1.0,
                    fit: "cover".to_owned(),
                    motion_preset: None,
                    transition_after: "fade".to_owned(),
                    transition_duration: 0.4,
                    ..Default::default()
                },
                NleVideoClipInput {
                    source_path: clip2.to_string_lossy().to_string(),
                    media_type: "video".to_owned(),
                    source_start: 0.0,
                    source_end: 2.0,
                    speed: 1.0,
                    volume: 1.0,
                    fit: "cover".to_owned(),
                    motion_preset: None,
                    transition_after: "none".to_owned(),
                    transition_duration: 0.0,
                    ..Default::default()
                },
            ],
            subtitles: vec![NleSubtitleCueInput {
                start: 0.2,
                end: 2.8,
                text: "多轨合成测试".to_owned(),
                speaker: None,
                words: vec![
                    VoiceWord { start: 0.2, end: 1.2, word: "多轨".to_owned() },
                    VoiceWord { start: 1.2, end: 2.8, word: "合成测试".to_owned() },
                ],
            }],
            subtitle_mode: "burn".to_owned(),
            subtitle_preset: "douyin".to_owned(),
            voiceover_clips: vec![],
            bgm_clips: vec![NleAudioClipInput {
                source_path: bgm.to_string_lossy().to_string(),
                timeline_start: 0.0,
                source_start: 0.0,
                source_end: 3.6,
                volume: 0.35,
                fade_in: 0.2,
                fade_out: 0.3,
                duck_on_speech: true,
                ..Default::default()
            }],
            overlays: vec![],
            ratio: "16:9".to_owned(),
            fps: Some(24),
            output_name: Some("test-mix".to_owned()),
            ..Default::default()
        };

        let result = nle_render_video(&data, &req, None).expect("nle render ok");
        assert!(result.verified);
        assert!(Path::new(&result.output_path).is_file());
        assert!((result.actual_duration_sec - 3.6).abs() < 0.5, "got {}", result.actual_duration_sec);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn extracts_peaks_generates_bgm_and_renders_image_motion_plus_overlay_with_ffmpeg() {
        let Ok(ffmpeg) = ffmpeg_path() else {
            return;
        };
        let tmp = std::env::temp_dir().join(format!("yc-nle-p2-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&tmp).unwrap();
        let data = UserData::at(tmp.clone());

        let bg_img = tmp.join("bg.png");
        let ov_img = tmp.join("badge.png");
        for (p, color, sz) in [(&bg_img, "steelblue", "480x640"), (&ov_img, "orange", "120x120")] {
            let st = run_hidden_cmd(&ffmpeg)
                .args([
                    "-y", "-hide_banner", "-loglevel", "error",
                    "-f", "lavfi", "-i", &format!("color=c={color}:s={sz}:d=1"),
                    "-frames:v", "1",
                ])
                .arg(p)
                .status()
                .unwrap();
            assert!(st.success());
        }

        let bgm = generate_bgm_preset(&tmp, "warm_piano", Some(6.0)).expect("bgm preset ok");
        assert!(Path::new(&bgm.source_path).is_file());
        assert!(!bgm.waveform_peaks.is_empty());

        let sfx = generate_bgm_preset(&tmp, "sfx_whoosh", Some(0.8)).expect("sfx preset ok");
        assert!(Path::new(&sfx.source_path).is_file());

        let peaks = extract_audio_peaks(&tmp, &bgm.source_path, Some(48)).expect("peaks ok");
        assert_eq!(peaks.len(), 48);
        assert!(peaks.iter().all(|v| *v >= 0.08 && *v <= 1.0));

        let req = NleRenderRequest {
            clips: vec![
                NleVideoClipInput {
                    source_path: bg_img.to_string_lossy().to_string(),
                    media_type: "image".to_owned(),
                    source_start: 0.0,
                    source_end: 2.2,
                    speed: 1.0,
                    volume: 1.0,
                    fit: "contain".to_owned(),
                    motion_preset: Some("zoom_in".to_owned()),
                    transition_after: "none".to_owned(),
                    transition_duration: 0.0,
                    color_preset: Some("warm_film".to_owned()),
                    ..Default::default()
                },
                NleVideoClipInput {
                    source_path: bg_img.to_string_lossy().to_string(),
                    media_type: "image".to_owned(),
                    source_start: 0.0,
                    source_end: 2.3,
                    speed: 1.0,
                    volume: 1.0,
                    fit: "contain".to_owned(),
                    motion_preset: None,
                    transition_after: "flash".to_owned(),
                    transition_duration: 0.4,
                    color_preset: Some("bw".to_owned()),
                    ..Default::default()
                },
                NleVideoClipInput {
                    source_path: bg_img.to_string_lossy().to_string(),
                    media_type: "image".to_owned(),
                    source_start: 0.0,
                    source_end: 2.0,
                    speed: 1.0,
                    volume: 1.0,
                    fit: "contain".to_owned(),
                    motion_preset: None,
                    transition_after: "none".to_owned(),
                    transition_duration: 0.0,
                    color_preset: Some("vivid".to_owned()),
                    ..Default::default()
                },
            ],
            subtitles: vec![],
            subtitle_mode: "none".to_owned(),
            subtitle_preset: "xhs".to_owned(),
            voiceover_clips: vec![],
            bgm_clips: vec![
                NleAudioClipInput {
                    source_path: bgm.source_path,
                    timeline_start: 0.0,
                    source_start: 0.0,
                    source_end: 6.0,
                    volume: 0.55,
                    fade_in: 0.1,
                    fade_out: 0.2,
                    duck_on_speech: true,
                    ..Default::default()
                },
                NleAudioClipInput {
                    source_path: sfx.source_path,
                    timeline_start: 2.0,
                    source_start: 0.0,
                    source_end: 0.8,
                    volume: 0.78,
                    fade_in: 0.02,
                    fade_out: 0.08,
                    duck_on_speech: false,
                    role: Some("sfx".to_owned()),
                },
            ],
            overlays: vec![
                NleOverlayInput {
                    source_path: ov_img.to_string_lossy().to_string(),
                    media_type: "image".to_owned(),
                    timeline_start: 0.2,
                    duration_sec: 1.8,
                    x: 0.72,
                    y: 0.24,
                    scale: 0.3,
                    opacity: 0.9,
                    ..Default::default()
                },
                NleOverlayInput {
                    media_type: "text".to_owned(),
                    timeline_start: 0.4,
                    duration_sec: 2.5,
                    x: 0.5,
                    y: 0.16,
                    scale: 0.8,
                    opacity: 0.95,
                    text: Some("顶部重点花字测试".to_owned()),
                    text_style: Some("headline".to_owned()),
                    text_color: Some("#FFFFFF".to_owned()),
                    bg_color: Some("#FF7545".to_owned()),
                    font_size: Some(32.0),
                    ..Default::default()
                },
            ],
            ratio: "9:16".to_owned(),
            fps: Some(24),
            output_name: Some("test-p2-overlay".to_owned()),
            ..Default::default()
        };

        let result = nle_render_video(&data, &req, None).expect("p2 render ok");
        assert!(result.verified);
        assert_eq!(result.width, 720);
        assert_eq!(result.height, 1280);
        assert!((result.actual_duration_sec - 6.1).abs() < 0.45, "got {}", result.actual_duration_sec);
        let ffprobe = ffprobe_path().expect("ffprobe available");
        let v_out = run_hidden_cmd(&ffprobe)
            .args([
                "-v", "error", "-select_streams", "v:0",
                "-show_entries", "stream=duration", "-of", "csv=p=0",
            ])
            .arg(&result.output_path)
            .output()
            .unwrap();
        let v_dur: f64 = String::from_utf8_lossy(&v_out.stdout).trim().parse().unwrap_or(0.0);
        assert!((v_dur - 6.1).abs() < 0.45, "video stream truncated! got {v_dur}s");
        assert!(tmp.join("nle.log").is_file());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn renders_blur_fill_and_canvas_transform_with_ffmpeg() {
        let Ok(ffmpeg) = ffmpeg_path() else {
            return;
        };
        let tmp = std::env::temp_dir().join(format!("yc-nle-blur-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&tmp).unwrap();
        let data = UserData::at(tmp.clone());

        let land_vid = tmp.join("land.mp4");
        let land_img = tmp.join("land.png");
        let st_v = run_hidden_cmd(&ffmpeg)
            .args([
                "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "color=c=teal:s=640x360:r=24:d=2.0",
                "-c:v", "libx264", "-pix_fmt", "yuv420p",
            ])
            .arg(&land_vid)
            .status()
            .unwrap();
        assert!(st_v.success());

        let st_i = run_hidden_cmd(&ffmpeg)
            .args([
                "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "color=c=coral:s=640x360:d=1",
                "-frames:v", "1",
            ])
            .arg(&land_img)
            .status()
            .unwrap();
        assert!(st_i.success());

        let req = NleRenderRequest {
            clips: vec![
                NleVideoClipInput {
                    source_path: land_vid.to_string_lossy().to_string(),
                    media_type: "video".to_owned(),
                    source_start: 0.0,
                    source_end: 1.8,
                    speed: 1.0,
                    volume: 1.0,
                    fit: "blur_fill".to_owned(),
                    scale: Some(0.92),
                    offset_x: Some(0.04),
                    offset_y: Some(-0.03),
                    transition_after: "dissolve".to_owned(),
                    transition_duration: 0.4,
                    ..Default::default()
                },
                NleVideoClipInput {
                    source_path: land_img.to_string_lossy().to_string(),
                    media_type: "image".to_owned(),
                    source_start: 0.0,
                    source_end: 1.8,
                    speed: 1.0,
                    volume: 1.0,
                    fit: "blur_fill".to_owned(),
                    motion_preset: Some("zoom_in".to_owned()),
                    transition_after: "none".to_owned(),
                    transition_duration: 0.0,
                    ..Default::default()
                },
            ],
            subtitles: vec![],
            subtitle_mode: "none".to_owned(),
            subtitle_preset: "douyin".to_owned(),
            voiceover_clips: vec![],
            bgm_clips: vec![],
            overlays: vec![],
            ratio: "9:16".to_owned(),
            fps: Some(24),
            output_name: Some("test-blur-fill".to_owned()),
            ..Default::default()
        };

        let result = nle_render_video(&data, &req, None).expect("blur_fill render ok");
        assert!(result.verified);
        assert_eq!(result.width, 720);
        assert_eq!(result.height, 1280);
        assert!((result.actual_duration_sec - 3.2).abs() < 0.45, "got {}", result.actual_duration_sec);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn normalizes_natural_shots_and_applies_vlm_scores() {
        // 合并 < 0.65s 碎片镜，保留真实大跨度自然镜
        let raw = vec![(0.0, 2.09), (2.09, 2.40), (2.40, 6.72), (6.72, 15.35), (15.35, 15.60)];
        let norm = normalize_natural_shots(&raw, 15.60);
        assert_eq!(norm.len(), 3);
        assert!(norm[0].1 >= 2.09);
        assert_eq!(norm.last().unwrap().1, 15.60);

        let mut segs = vec![
            NleShotSegment {
                source_path: "a.mp4".to_owned(),
                in_sec: 0.0,
                out_sec: 2.09,
                duration_sec: 2.09,
                score: 0.7,
                energy: "medium".to_owned(),
                label: "old".to_owned(),
                summary: "".to_owned(),
                thumb_path: None,
                ..Default::default()
            },
        ];
        let applied = apply_vlm_shot_scores(
            r#"[{"idx":0,"score":0.95,"energy":"intense","label":"泪目转身","summary":"高光特写"}]"#,
            &mut segs,
        );
        assert!(applied);
        assert_eq!(segs[0].score, 0.95);
        assert_eq!(segs[0].energy, "intense");
        assert_eq!(segs[0].label, "泪目转身");
    }

    #[test]
    fn expands_music_queries_and_parses_openverse_json() {
        assert_eq!(expand_music_search_query("日漫纯爱钢琴"), "anime piano");
        assert_eq!(expand_music_search_query("鸟之诗"), "Tori no Uta");
        assert_eq!(expand_music_search_query("八音盒纯音乐"), "music box");
        assert_eq!(expand_music_search_query("悲伤催泪钢琴"), "sad piano");
        assert_eq!(expand_music_search_query("治愈温柔钢琴"), "warm gentle piano");
        assert_eq!(expand_music_search_query("轻快鼓点"), "upbeat beat");

        let sample = serde_json::json!({
            "results": [
                {
                    "id": "track-1",
                    "title": "Sakura Memories",
                    "creator": "Kana",
                    "url": "https://cdn.example.com/sakura.mp3",
                    "duration": 24500,
                    "license": "by",
                    "source": "jamendo",
                    "filetype": "mp3",
                    "tags": [{ "name": "piano" }]
                },
                {
                    "id": "bad",
                    "title": "No URL",
                    "url": "javascript:alert(1)"
                }
            ]
        });
        let tracks = parse_openverse_audio_response(&sample);
        assert_eq!(tracks.len(), 1);
        assert_eq!(tracks[0].title, "Sakura Memories");
        assert_eq!(tracks[0].duration_sec, Some(24.5));
        assert_eq!(tracks[0].license, "CC BY");
        assert_eq!(tracks[0].source, "openverse:jamendo");

        assert_eq!(parse_archive_length_secs("03:25"), Some(205.0));
        assert!(download_music_track_blocking(Path::new("."), "http://127.0.0.1:8080/a.mp3", None).is_err());
    }

    #[test]
    fn filters_openverse_short_sfx_and_prioritizes_full_tracks() {
        let raw = vec![
            NleMusicLibraryTrack {
                id: "sfx-short".to_owned(),
                title: "Doorbell Click SFX".to_owned(),
                creator: "u1".to_owned(),
                duration_sec: Some(4.2),
                license: "CC0".to_owned(),
                source: "openverse:freesound".to_owned(),
                stream_url: "https://ex/1.mp3".to_owned(),
                detail_url: "https://ex/1".to_owned(),
                filetype: "mp3".to_owned(),
                tags: vec!["sfx".to_owned()],
            },
            NleMusicLibraryTrack {
                id: "fs-long".to_owned(),
                title: "Ambient Piano Pad".to_owned(),
                creator: "u2".to_owned(),
                duration_sec: Some(36.0),
                license: "CC BY".to_owned(),
                source: "openverse:freesound".to_owned(),
                stream_url: "https://ex/2.mp3".to_owned(),
                detail_url: "https://ex/2".to_owned(),
                filetype: "mp3".to_owned(),
                tags: vec!["piano".to_owned()],
            },
            NleMusicLibraryTrack {
                id: "jam-full".to_owned(),
                title: "Winter Snow Ballad".to_owned(),
                creator: "u3".to_owned(),
                duration_sec: Some(110.0),
                license: "CC BY".to_owned(),
                source: "openverse:jamendo".to_owned(),
                stream_url: "https://ex/3.mp3".to_owned(),
                detail_url: "https://ex/3".to_owned(),
                filetype: "mp3".to_owned(),
                tags: vec!["piano".to_owned()],
            },
        ];

        let music_only = filter_and_rank_music_tracks(raw.clone(), false);
        assert_eq!(music_only.len(), 2);
        assert_eq!(music_only[0].id, "jam-full");
        assert_eq!(music_only[1].id, "fs-long");

        let sfx_allowed = filter_and_rank_music_tracks(raw, true);
        assert_eq!(sfx_allowed.len(), 3);
    }

    #[test]
    fn parses_sakugabooru_posts_and_filters_safe_hd_videos() {
        assert_eq!(expand_anime_search_tags("麻枝准 风景"), "clannad background_animation rating:s");
        let payload = serde_json::json!([
            {
                "id": 1001,
                "tags": "clannad snow kyoto_animation",
                "file_url": "https://www.sakugabooru.com/data/low.mp4",
                "preview_url": "https://www.sakugabooru.com/data/preview/low.jpg",
                "width": 640,
                "height": 360,
                "file_size": 500000,
                "file_ext": "mp4",
                "rating": "s"
            },
            {
                "id": 1002,
                "tags": "clannad sakura character_acting",
                "file_url": "https://www.sakugabooru.com/data/hd.mp4",
                "preview_url": "https://www.sakugabooru.com/data/preview/hd.jpg",
                "width": 1920,
                "height": 1080,
                "file_size": 4200000,
                "file_ext": "mp4",
                "rating": "s"
            },
            {
                "id": 1003,
                "tags": "explicit",
                "file_url": "https://www.sakugabooru.com/data/q.mp4",
                "preview_url": "https://www.sakugabooru.com/data/preview/q.jpg",
                "width": 1920,
                "height": 1080,
                "file_size": 3000000,
                "file_ext": "mp4",
                "rating": "q"
            }
        ]);

        let (clips, filtered_low) = parse_sakugabooru_posts(&payload, 720);
        assert_eq!(filtered_low, 1);
        assert_eq!(clips.len(), 1);
        assert_eq!(clips[0].id, "sb-1002");
        assert_eq!(clips[0].quality_tier, "1080P+");
        assert_eq!(clips[0].width, 1920);
    }

    #[test]
    fn rejects_formal_render_when_voiceover_exceeds_video_and_marks_draft_unverified() {
        let tmp = std::env::temp_dir().join(format!("yuncai-nle-vo-guard-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let data = UserData::at(tmp.clone());
        let ff = ffmpeg_path().expect("ffmpeg available");

        let img = tmp.join("frame.png");
        let vo = tmp.join("long_vo.wav");
        assert!(run_hidden_cmd(&ff)
            .args(["-y", "-f", "lavfi", "-i", "color=c=navy:s=640x360:d=1", "-frames:v", "1"])
            .arg(&img)
            .status()
            .unwrap()
            .success());
        assert!(run_hidden_cmd(&ff)
            .args(["-y", "-f", "lavfi", "-i", "sine=frequency=520:duration=4.5"])
            .arg(&vo)
            .status()
            .unwrap()
            .success());

        let base_req = NleRenderRequest {
            clips: vec![NleVideoClipInput {
                source_path: img.to_string_lossy().to_string(),
                media_type: "image".to_owned(),
                source_start: 0.0,
                source_end: 1.8,
                speed: 1.0,
                volume: 0.0,
                fit: "cover".to_owned(),
                transition_after: "none".to_owned(),
                transition_duration: 0.0,
                ..Default::default()
            }],
            voiceover_clips: vec![NleAudioClipInput {
                source_path: vo.to_string_lossy().to_string(),
                timeline_start: 0.0,
                source_start: 0.0,
                source_end: 4.5,
                volume: 1.0,
                fade_in: 0.05,
                fade_out: 0.05,
                duck_on_speech: false,
                ..Default::default()
            }],
            subtitle_mode: "none".to_owned(),
            ratio: "16:9".to_owned(),
            fps: Some(24),
            output_name: Some("vo-truncated".to_owned()),
            allow_draft: false,
            ..Default::default()
        };

        let formal_err = nle_render_video(&data, &base_req, None).expect_err("must block truncated voiceover");
        assert!(formal_err.contains("拒绝截断人声导出"), "unexpected err: {formal_err}");
        assert!(
            !tmp.join("videos").exists()
                || std::fs::read_dir(tmp.join("videos")).unwrap().count() == 0,
            "rejected formal render must not leave published files"
        );

        let mut draft_req = base_req;
        draft_req.allow_draft = true;
        let draft_res = nle_render_video(&data, &draft_req, None).expect("draft export allowed");
        assert!(!draft_res.verified, "draft with truncated voiceover must not report verified=true");
        assert!(!draft_res.blocking_defects.is_empty());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn verifies_multitrack_audio_stream_durations_and_detects_corrupt_or_silent_outputs() {
        let tmp = std::env::temp_dir().join(format!("yuncai-nle-verify-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let data = UserData::at(tmp.clone());
        let ff = ffmpeg_path().expect("ffmpeg available");

        let vid = tmp.join("clip.mp4");
        let vo1 = tmp.join("vo1.wav");
        let vo2 = tmp.join("vo2.wav");
        let bgm = tmp.join("bgm.wav");
        assert!(run_hidden_cmd(&ff)
            .args([
                "-y", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=24:duration=2.5",
                "-c:v", "libx264", "-pix_fmt", "yuv420p"
            ])
            .arg(&vid)
            .status()
            .unwrap()
            .success());
        assert!(run_hidden_cmd(&ff)
            .args(["-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=2.0"])
            .arg(&vo1)
            .status()
            .unwrap()
            .success());
        assert!(run_hidden_cmd(&ff)
            .args(["-y", "-f", "lavfi", "-i", "sine=frequency=660:duration=2.2"])
            .arg(&vo2)
            .status()
            .unwrap()
            .success());
        assert!(run_hidden_cmd(&ff)
            .args(["-y", "-f", "lavfi", "-i", "sine=frequency=220:duration=5.0"])
            .arg(&bgm)
            .status()
            .unwrap()
            .success());

        // 2 段 2.5s 视频 + 0.4s 转场 => 4.6s 画面，延迟到 2.2s 的第二段口播结束后为 4.4s（过去 amix=duration=first 易险些截断）
        let req = NleRenderRequest {
            clips: vec![
                NleVideoClipInput {
                    source_path: vid.to_string_lossy().to_string(),
                    media_type: "video".to_owned(),
                    source_start: 0.0,
                    source_end: 2.5,
                    speed: 1.0,
                    volume: 0.0,
                    fit: "cover".to_owned(),
                    transition_after: "dissolve".to_owned(),
                    transition_duration: 0.4,
                    ..Default::default()
                },
                NleVideoClipInput {
                    source_path: vid.to_string_lossy().to_string(),
                    media_type: "video".to_owned(),
                    source_start: 0.0,
                    source_end: 2.5,
                    speed: 1.0,
                    volume: 0.0,
                    fit: "cover".to_owned(),
                    transition_after: "none".to_owned(),
                    transition_duration: 0.0,
                    ..Default::default()
                },
            ],
            voiceover_clips: vec![
                NleAudioClipInput {
                    source_path: vo1.to_string_lossy().to_string(),
                    timeline_start: 0.0,
                    source_start: 0.0,
                    source_end: 2.0,
                    volume: 1.0,
                    fade_in: 0.03,
                    fade_out: 0.03,
                    duck_on_speech: false,
                    ..Default::default()
                },
                NleAudioClipInput {
                    source_path: vo2.to_string_lossy().to_string(),
                    timeline_start: 2.2,
                    source_start: 0.0,
                    source_end: 2.2,
                    volume: 1.0,
                    fade_in: 0.03,
                    fade_out: 0.03,
                    duck_on_speech: false,
                    ..Default::default()
                },
            ],
            bgm_clips: vec![NleAudioClipInput {
                source_path: bgm.to_string_lossy().to_string(),
                timeline_start: 0.0,
                source_start: 0.0,
                source_end: 4.6,
                volume: 0.35,
                fade_in: 0.1,
                fade_out: 0.2,
                duck_on_speech: true,
                ..Default::default()
            }],
            subtitle_mode: "none".to_owned(),
            ratio: "16:9".to_owned(),
            fps: Some(24),
            output_name: Some("verified-atomic".to_owned()),
            ..Default::default()
        };

        let res = nle_render_video(&data, &req, None).expect("multitrack render verified");
        assert!(res.verified, "defects: {:?}", res.blocking_defects);
        assert!(res.decode_ok);
        assert!(res.has_audio);
        assert!(res.output_hash.as_deref().unwrap_or("").starts_with("sha256:"));
        assert!(res.audio_duration_sec.unwrap_or(0.0) >= 3.8);
        assert!(!res.output_path.contains(".tmp.mp4"));

        // 负向用例 1：无音频流但声明有口播的假成片必须拦截
        let no_audio_mp4 = tmp.join("no_audio.mp4");
        assert!(run_hidden_cmd(&ff)
            .args([
                "-y", "-f", "lavfi", "-i", "testsrc=size=1280x720:rate=24:duration=4.6",
                "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p"
            ])
            .arg(&no_audio_mp4)
            .status()
            .unwrap()
            .success());
        let no_audio_v = verify_rendered_mp4_for_delivery(&no_audio_mp4, &req, 4.6, 1280, 720, true, 4.4)
            .expect("verify runs");
        assert!(!no_audio_v.blocking_defects.is_empty());
        assert!(no_audio_v.blocking_defects.iter().any(|d| d.contains("缺少音频流")));

        // 负向用例 2：损坏文件必须拦截
        let corrupt = tmp.join("corrupt.mp4");
        std::fs::write(&corrupt, b"not-a-valid-mp4").unwrap();
        let corrupt_v = verify_rendered_mp4_for_delivery(&corrupt, &req, 4.6, 1280, 720, true, 4.4)
            .expect("verify returns structured error");
        assert!(!corrupt_v.decode_ok);
        assert!(!corrupt_v.blocking_defects.is_empty());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn i2v_job_ledger_persists_checkpoint_and_prevents_duplicate_submit() {
        let tmp = std::env::temp_dir().join(format!("yuncai-nle-i2v-ledger-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let p_hash = compute_i2v_params_hash("少女在雪夜转身看信封", "16:9", 4, Some("kf1.png"), None, "seedance");
        let rec = NleVideoJobRecord {
            job_id: "vjob-test-1".to_owned(),
            params_hash: p_hash.clone(),
            project_id: Some("vidp-story-1".to_owned()),
            shot_id: Some("shot-1".to_owned()),
            provider_label: "Seedance".to_owned(),
            protocol: "volcengine_seedance".to_owned(),
            model: "seedance".to_owned(),
            upstream_job_id: "upstream-123".to_owned(),
            status: "reconcile_pending".to_owned(),
            video_path: None,
            error: Some("轮询超时".to_owned()),
            retries: 0,
            created_at: 100,
            updated_at: 120,
        };
        upsert_nle_video_job(&tmp, rec).expect("save checkpoint ok");
        let loaded = load_nle_video_jobs(&tmp);
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].params_hash, p_hash);
        assert_eq!(loaded[0].upstream_job_id, "upstream-123");
        assert_eq!(loaded[0].status, "reconcile_pending");

        // 模拟重启后核账完成：原 job_id 更新为 succeeded 而非新建重复任务
        let mut completed = loaded[0].clone();
        completed.status = "succeeded".to_owned();
        completed.video_path = Some("videos/shot-1.mp4".to_owned());
        completed.retries = 1;
        upsert_nle_video_job(&tmp, completed).expect("update checkpoint ok");
        let loaded2 = load_nle_video_jobs(&tmp);
        assert_eq!(loaded2.len(), 1);
        assert_eq!(loaded2[0].status, "succeeded");
        assert_eq!(loaded2[0].retries, 1);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn renders_and_verifies_isolated_cases_a_b_c_when_present() {
        let verify_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../.tmp-test/verify-2026-12-14");
        let req_dir = verify_root.join("requests");
        if !req_dir.is_dir() {
            return;
        }
        let out_root = verify_root.join("outputs");
        std::fs::create_dir_all(&out_root).unwrap();
        let data = UserData::at(out_root.clone());

        // 确保隔离媒体池具备新版 v2 节奏合成预览配乐，不把旧单频正弦长鸣当钢琴音乐
        if let Ok(flash_bgm) = generate_bgm_preset(&verify_root.join("isolated-data"), "flash_groove", Some(24.0)) {
            let dst_media = verify_root.join("isolated-data/media/nle-bgm-flash_groove-v2-24s.mp3");
            let _ = std::fs::copy(&flash_bgm.source_path, &dst_media);
        }
        if let Ok(sfx_w) = generate_bgm_preset(&verify_root.join("isolated-data"), "sfx_whoosh", Some(0.8)) {
            let _ = std::fs::copy(&sfx_w.source_path, verify_root.join("isolated-data/media/nle-sfx-whoosh-v2.mp3"));
        }
        if let Ok(sfx_b) = generate_bgm_preset(&verify_root.join("isolated-data"), "sfx_boom", Some(1.2)) {
            let _ = std::fs::copy(&sfx_b.source_path, verify_root.join("isolated-data/media/nle-sfx-boom-v2.mp3"));
        }

        let mut cases = vec![
            ("caseA1_voiceover", "render-req-A1-voiceover.json", true),
            ("caseA2_flash24s", "render-req-A2-flash24s.json", true),
            ("caseB_story12s", "render-req-B-story12s.json", true),
            ("caseC_shortcut25s", "render-req-C-shortcut25s.json", true),
            ("caseC_truncated_negative", "render-req-C-truncated-negative.json", false),
        ];
        if req_dir.join("render-req-A2-film-v2.json").is_file() {
            cases.insert(2, ("caseA2_film_v2", "render-req-A2-film-v2.json", true));
        }
        if req_dir.join("render-req-C-full118s.json").is_file() {
            cases.insert(4, ("caseC_full118s", "render-req-C-full118s.json", true));
        }

        let mut report_rows = Vec::new();
        for (name, file, expect_ok) in cases {
            let p = req_dir.join(file);
            assert!(p.is_file(), "missing request spec {}", p.display());
            let raw = std::fs::read_to_string(&p).unwrap();
            let req: NleRenderRequest = serde_json::from_str(&raw).expect("valid render request json");
            let res = nle_render_video(&data, &req, None);
            if expect_ok {
                let ok = res.unwrap_or_else(|e| panic!("{name} failed: {e}"));
                assert!(ok.verified, "{name} expected verified=true, defects={:?}", ok.blocking_defects);
                assert!(ok.decode_ok, "{name} decode_ok");
                assert!(ok.has_audio, "{name} has_audio");
                assert!(Path::new(&ok.output_path).is_file());
                report_rows.push(serde_json::json!({
                    "case": name,
                    "status": "VERIFIED",
                    "result": ok,
                }));
            } else {
                let err = res.expect_err(&format!("{name} must be rejected cleanly"));
                report_rows.push(serde_json::json!({
                    "case": name,
                    "status": "REJECTED_AS_EXPECTED",
                    "error": err,
                }));
            }
        }

        let report_path = verify_root.join("verification-report.json");
        std::fs::write(&report_path, serde_json::to_string_pretty(&report_rows).unwrap()).unwrap();
    }

    #[test]
    fn renders_split_tb_and_diag_slash_with_showoff_xfade() {
        let Ok(ffmpeg) = ffmpeg_path() else {
            return;
        };
        let temp_dir = std::env::temp_dir().join(format!(
            "yuncai-nle-split-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&temp_dir).unwrap();
        let clip_a = temp_dir.join("clip_a.mp4");
        let clip_b = temp_dir.join("clip_b.mp4");
        let make_clip = |dst: &Path, src: &str| {
            let st = run_hidden_cmd(&ffmpeg)
                .args([
                    "-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", src,
                    "-c:v", "libx264", "-pix_fmt", "yuv420p",
                ])
                .arg(dst)
                .status()
                .unwrap();
            assert!(st.success());
        };
        make_clip(&clip_a, "color=c=#2B4C7E:s=640x360:r=24:d=3.0");
        make_clip(&clip_b, "color=c=#E67E22:s=640x360:r=24:d=3.0");

        let data = UserData::at(temp_dir.join("out"));
        let res = nle_render_video(
            &data,
            &NleRenderRequest {
                clips: vec![
                    NleVideoClipInput {
                        source_path: clip_a.to_string_lossy().into_owned(),
                        media_type: "video".to_owned(),
                        source_start: 0.0,
                        source_end: 2.0,
                        speed: 1.0,
                        volume: 0.0,
                        fit: "cover".to_owned(),
                        transition_after: "split_v".to_owned(),
                        transition_duration: 0.4,
                        split_mode: Some("split_tb_merge".to_owned()),
                        companion_source_path: Some(clip_b.to_string_lossy().into_owned()),
                        companion_source_start: Some(0.0),
                        companion_source_end: Some(2.0),
                        impact_fx: Some("cinema_open".to_owned()),
                        ..Default::default()
                    },
                    NleVideoClipInput {
                        source_path: clip_b.to_string_lossy().into_owned(),
                        media_type: "video".to_owned(),
                        source_start: 0.0,
                        source_end: 2.0,
                        speed: 1.0,
                        volume: 0.0,
                        fit: "cover".to_owned(),
                        transition_after: "diag_tl".to_owned(),
                        transition_duration: 0.4,
                        split_mode: Some("triptych_3".to_owned()),
                        companion_source_path: Some(clip_a.to_string_lossy().into_owned()),
                        companion_source_start: Some(0.0),
                        companion_source_end: Some(2.0),
                        third_source_path: Some(clip_b.to_string_lossy().into_owned()),
                        third_source_start: Some(0.2),
                        third_source_end: Some(2.2),
                        impact_fx: Some("rgb_punch".to_owned()),
                        ..Default::default()
                    },
                    NleVideoClipInput {
                        source_path: clip_b.to_string_lossy().into_owned(),
                        media_type: "video".to_owned(),
                        source_start: 0.0,
                        source_end: 2.0,
                        speed: 1.0,
                        volume: 0.0,
                        fit: "cover".to_owned(),
                        transition_after: "none".to_owned(),
                        transition_duration: 0.0,
                        impact_fx: Some("zoom_punch".to_owned()),
                        ..Default::default()
                    },
                ],
                subtitles: vec![],
                subtitle_mode: "none".to_owned(),
                subtitle_preset: "classic".to_owned(),
                voiceover_clips: vec![],
                bgm_clips: vec![],
                overlays: vec![],
                ratio: "16:9".to_owned(),
                fps: Some(24),
                output_name: Some("test-split-showoff".to_owned()),
                allow_draft: true,
                target_duration_sec: None,
                protected_voiceover_end_sec: None,
                exempt_static_ranges: vec![],
                ..Default::default()
            },
            None,
        )
        .expect("split_tb + diag_slash + split_v + diag_tl render");
        assert!(res.verified && res.decode_ok);
        assert!(Path::new(&res.output_path).is_file());
        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn computes_thumb_visual_metrics_and_parses_vlm_shot_metadata() {
        let tmp = std::env::temp_dir().join(format!("yc-nle-metrics-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&tmp).unwrap();

        // 左侧强对比高光方块（应测得 focal_point.x < 0.35）
        let left_img_path = tmp.join("left_focus.png");
        let mut left_img = image::RgbImage::from_pixel(96, 54, image::Rgb([30, 30, 34]));
        for y in 10..44 {
            for x in 8..28 {
                left_img.put_pixel(x, y, image::Rgb([235, 240, 248]));
            }
        }
        left_img.save(&left_img_path).unwrap();

        // 右侧亮场（应测得更高 avg_luma 与 focal_point.x > 0.65）
        let right_img_path = tmp.join("right_bright.png");
        let mut right_img = image::RgbImage::from_pixel(96, 54, image::Rgb([195, 200, 210]));
        for y in 12..42 {
            for x in 68..88 {
                right_img.put_pixel(x, y, image::Rgb([25, 28, 35]));
            }
        }
        right_img.save(&right_img_path).unwrap();

        let (luma_l, fp_l) = compute_thumb_visual_metrics(&left_img_path).expect("left metrics");
        let (luma_r, fp_r) = compute_thumb_visual_metrics(&right_img_path).expect("right metrics");
        assert!(fp_l.x < 0.35, "expected left focal x < 0.35, got {}", fp_l.x);
        assert!(fp_r.x > 0.65, "expected right focal x > 0.65, got {}", fp_r.x);
        assert!(luma_r > luma_l + 0.3, "expected right luma ({luma_r}) > left ({luma_l})");

        let mut segs = vec![NleShotSegment {
            source_path: "a.mp4".to_owned(),
            in_sec: 0.0,
            out_sec: 2.0,
            duration_sec: 2.0,
            score: 0.7,
            energy: "medium".to_owned(),
            label: "old".to_owned(),
            summary: String::new(),
            thumb_path: None,
            ..Default::default()
        }];
        let ok = apply_vlm_shot_scores(
            r#"[{"idx":0,"score":0.93,"energy":"intense","phase":"opening","shotScale":"CU","motionDirection":"push","focalPoint":{"x":0.41,"y":0.33},"label":"雪地回眸","summary":"近景特写人物回眸"}]"#,
            &mut segs,
        );
        assert!(ok);
        assert_eq!(segs[0].shot_scale.as_deref(), Some("CU"));
        assert_eq!(segs[0].motion_direction.as_deref(), Some("push"));
        assert_eq!(segs[0].phase.as_deref(), Some("opening"));
        let fp = segs[0].focal_point.as_ref().expect("vlm focalPoint parsed");
        assert!((fp.x - 0.41).abs() < 0.005);
        assert!((fp.y - 0.33).abs() < 0.005);

        // 验证批次局部 idx (0..N-1) 与全局 idx 均能正确映射到 batch_indices，绝不覆盖前批 shots[0]
        let mut batch_segs = vec![
            segs[0].clone(),
            NleShotSegment {
                source_path: "b.mp4".to_owned(),
                in_sec: 0.0,
                out_sec: 2.0,
                duration_sec: 2.0,
                score: 0.6,
                energy: "medium".to_owned(),
                label: "rule-b1".to_owned(),
                ..Default::default()
            },
            NleShotSegment {
                source_path: "b.mp4".to_owned(),
                in_sec: 2.0,
                out_sec: 4.0,
                duration_sec: 2.0,
                score: 0.6,
                energy: "medium".to_owned(),
                label: "rule-b2".to_owned(),
                ..Default::default()
            },
        ];
        let batch_ok = apply_vlm_shot_scores_batch(
            r#"[{"idx":0,"score":0.95,"energy":"intense","phase":"climax","label":"盛夏向日葵"},{"idx":2,"score":0.22,"energy":"calm","phase":"ending","label":"走廊跌倒违和"}]"#,
            &mut batch_segs,
            Some(&[1, 2]),
        );
        assert!(batch_ok);
        assert_eq!(batch_segs[0].label, "雪地回眸");
        assert_eq!(batch_segs[1].label, "盛夏向日葵");
        assert_eq!(batch_segs[1].phase.as_deref(), Some("climax"));
        assert_eq!(batch_segs[2].label, "走廊跌倒违和");
        assert!(batch_segs[2].score <= 0.30);

        // 验证带前言 [图0] 及尾部截断 JSON 仍可安全回收已完整闭合的对象
        let salvaged_ok = apply_vlm_shot_scores_batch(
            "关于[图0]评估：\n```json\n[{\"idx\":0,\"score\":0.89,\"label\":\"雪原微风\",\"phase\":\"opening\"},{\"idx\":1,\"score\":0.18,\"label\":\"未完截断",
            &mut batch_segs,
            Some(&[1, 2]),
        );
        assert!(salvaged_ok);
        assert_eq!(batch_segs[1].label, "雪原微风");
        assert_eq!(batch_segs[1].phase.as_deref(), Some("opening"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn builds_and_renders_silence_drop_with_sfx_preserved() {
        let Ok(ffmpeg) = ffmpeg_path() else {
            return;
        };
        let tmp = std::env::temp_dir().join(format!("yc-nle-silencedrop-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&tmp).unwrap();
        let data = UserData::at(tmp.join("out"));

        let vid = tmp.join("clip.mp4");
        let bgm = tmp.join("bgm.wav");
        let sfx = tmp.join("riser.wav");
        assert!(run_hidden_cmd(&ffmpeg)
            .args([
                "-y", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=24:duration=4.2",
                "-c:v", "libx264", "-pix_fmt", "yuv420p"
            ])
            .arg(&vid)
            .status()
            .unwrap()
            .success());
        assert!(run_hidden_cmd(&ffmpeg)
            .args(["-y", "-f", "lavfi", "-i", "sine=frequency=220:duration=4.5"])
            .arg(&bgm)
            .status()
            .unwrap()
            .success());
        assert!(run_hidden_cmd(&ffmpeg)
            .args(["-y", "-f", "lavfi", "-i", "sine=frequency=880:duration=0.9"])
            .arg(&sfx)
            .status()
            .unwrap()
            .success());

        let req = NleRenderRequest {
            clips: vec![NleVideoClipInput {
                source_path: vid.to_string_lossy().into_owned(),
                media_type: "video".to_owned(),
                source_start: 0.0,
                source_end: 4.0,
                speed: 1.0,
                volume: 0.0,
                fit: "cover".to_owned(),
                transition_after: "none".to_owned(),
                transition_duration: 0.0,
                ..Default::default()
            }],
            bgm_clips: vec![
                NleAudioClipInput {
                    source_path: bgm.to_string_lossy().into_owned(),
                    timeline_start: 0.0,
                    source_start: 0.0,
                    source_end: 4.0,
                    volume: 0.8,
                    fade_in: 0.1,
                    fade_out: 0.2,
                    duck_on_speech: false,
                    role: Some("music".to_owned()),
                },
                NleAudioClipInput {
                    source_path: sfx.to_string_lossy().into_owned(),
                    timeline_start: 1.9,
                    source_start: 0.0,
                    source_end: 0.9,
                    volume: 0.85,
                    fade_in: 0.05,
                    fade_out: 0.05,
                    duck_on_speech: false,
                    role: Some("sfx".to_owned()),
                },
            ],
            silence_drop_ranges: vec![NleTimeRangeInput {
                start_sec: 1.8,
                end_sec: 2.6,
            }],
            subtitle_mode: "none".to_owned(),
            ratio: "16:9".to_owned(),
            fps: Some(24),
            output_name: Some("test-silence-drop".to_owned()),
            allow_draft: true,
            ..Default::default()
        };

        let (graph, _dur, _v, _a) =
            build_nle_filter_graph(&req, &[false], 1280, 720, 24, None).expect("graph ok");
        assert!(
            graph.contains("between(t,1.800,2.600)") && graph.contains("[bgm_music_drop]"),
            "expected silence drop filter on music:\n{graph}"
        );
        assert!(graph.contains("[sfx_pad]"), "expected preserved SFX lane:\n{graph}");

        let res = nle_render_video(&data, &req, None).expect("silence drop render ok");
        assert!(res.verified && res.decode_ok && res.has_audio);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    #[ignore = "仅在明确注入环境变量密钥并验证真实线上免费 VLM 识镜时手动运行"]
    fn live_vlm_scan_and_register_providers_from_env() {
        let local_app = std::env::var("LOCALAPPDATA").expect("LOCALAPPDATA set");
        let base_root = PathBuf::from(&local_app).join("云章");
        let saios_root = base_root.join("saios");
        let verify_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../.tmp-test/verify-2026-12-14");
        let iso_root = verify_root.join("isolated-data");
        std::fs::create_dir_all(&iso_root).unwrap();

        let sf_key = std::env::var("YC_LIVE_SF_KEY").ok().map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());
        let bm_key = std::env::var("YC_LIVE_BM_KEY").ok().map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());

        for root_dir in [&saios_root, &base_root, &iso_root] {
            if let Some(ref k) = sf_key {
                crate::models::save(
                    root_dir,
                    Some("m-vlm-siliconflow".to_owned()),
                    "硅基流动 VLM (Qwen3-VL)".to_owned(),
                    "https://api.siliconflow.cn/v1".to_owned(),
                    "Qwen/Qwen3-VL-8B-Instruct".to_owned(),
                    String::new(),
                    "chat".to_owned(),
                    Some(k.clone()),
                    false,
                    None,
                )
                .expect("save siliconflow vlm provider");
            }
            if let Some(ref k) = bm_key {
                crate::models::save(
                    root_dir,
                    Some("m-vlm-bigmodel".to_owned()),
                    "智谱免费 VLM (GLM-4V-Flash)".to_owned(),
                    "https://open.bigmodel.cn/api/paas/v4".to_owned(),
                    "glm-4v-flash".to_owned(),
                    String::new(),
                    "chat".to_owned(),
                    Some(k.clone()),
                    false,
                    None,
                )
                .expect("save bigmodel vlm provider");
            }
        }

        let vlms = crate::models::vision_chat_models(&iso_root);
        assert!(!vlms.is_empty(), "expected at least one vision model configured");

        let media_dir = iso_root.join("media");
        let mut sources: Vec<String> = std::fs::read_dir(&media_dir)
            .expect("isolated media dir")
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .filter(|p| {
                p.is_file()
                    && p.extension()
                        .and_then(|s| s.to_str())
                        .map(|s| matches!(s.to_ascii_lowercase().as_str(), "mp4" | "mov" | "mkv" | "webm"))
                        .unwrap_or(false)
            })
            .map(|p| p.to_string_lossy().into_owned())
            .collect();
        sources.sort();
        assert!(!sources.is_empty(), "expected anime mp4 clips in isolated media dir");

        let scan = smart_cut_scan_blocking(
            &iso_root,
            &NleSmartCutScanRequest {
                source_paths: sources,
                goal: "初雪到盛夏的纯爱快闪：前半雪夜冬日、孤独蓄势与人物对望，中段屏息转折，后半盛夏重逢高潮与海风余韵".to_owned(),
                use_vlm: true,
            },
        )
        .expect("smart cut scan with live VLM");

        eprintln!(
            "VLM scan source={} model={:?} shots={} note={:?}",
            scan.source,
            scan.model,
            scan.shots.len(),
            scan.note
        );
        assert!(
            scan.source.contains("vision"),
            "expected VLM vision scan to succeed cleanly, got source={} note={:?}",
            scan.source,
            scan.note
        );
        assert!(
            scan.shots.iter().any(|s| s.shot_scale.is_some() && s.motion_direction.is_some()),
            "expected VLM to populate shotScale and motionDirection"
        );

        let out_json = verify_root.join("shots-vlm-live.json");
        std::fs::write(&out_json, serde_json::to_string_pretty(&scan).unwrap()).unwrap();
    }

    #[test]
    fn parses_vlm_review_json_and_extracts_review_frames_honestly() {
        let raw = r#"```json
{"summary":"整体冬夏过渡自然，人物特写清晰","findings":[{"severity":"warn","title":"中段节奏略快","detail":"13.9s 附近切换略紧","timeSec":13.91,"fixPrompt":"微调第7镜长度"}]}
```"#;
        let (summary, findings) = parse_vlm_review_json(raw).expect("valid review json");
        assert_eq!(summary.as_deref(), Some("整体冬夏过渡自然，人物特写清晰"));
        assert_eq!(findings.len(), 1);
        assert_eq!(findings[0].severity, "warn");
        assert_eq!(findings[0].time_sec, Some(13.91));

        let Ok(ffmpeg) = ffmpeg_path() else {
            return;
        };
        let tmp = std::env::temp_dir().join(format!("yc-nle-review-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&tmp).unwrap();
        let vid = tmp.join("sample.mp4");
        assert!(run_hidden_cmd(&ffmpeg)
            .args([
                "-y", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=24:duration=3.0",
                "-c:v", "libx264", "-pix_fmt", "yuv420p"
            ])
            .arg(&vid)
            .status()
            .unwrap()
            .success());

        // 配置孤立的不可达本地端口与单节点路由，验证无 VLM 服务时必须诚实抽帧并标注 source="unavailable"
        let offline_pid = format!("t-off-{}", uuid::Uuid::new_v4().simple());
        crate::models::save(
            &tmp,
            Some(offline_pid.clone()),
            "Offline VLM".to_owned(),
            "http://127.0.0.1:1/v1".to_owned(),
            "offline-test-vl".to_owned(),
            String::new(),
            "chat".to_owned(),
            Some("sk-off".to_owned()),
            true,
            None,
        )
        .unwrap();
        let router_json = r#"{"strategy":"balanced","primaryModel":"offline-test-vl","fallbackChain":["offline-test-vl"]}"#;
        std::fs::create_dir_all(tmp.join("saios")).unwrap();
        std::fs::write(tmp.join("saios/model-router.json"), router_json).unwrap();
        std::fs::write(tmp.join("model-router.json"), router_json).unwrap();

        let res = review_rendered_video_blocking(
            &tmp,
            &NleReviewVideoRequest {
                output_path: vid.to_string_lossy().into_owned(),
                goal: "验证抽帧与诚实回退".to_owned(),
                clip_summaries: vec!["测试镜1".to_owned()],
                max_frames: Some(3),
            },
        )
        .expect("review runs cleanly");
        let _ = crate::models::delete(&tmp, &offline_pid);
        assert_eq!(res.source, "unavailable");
        assert!(res.note.is_some());
        assert_eq!(res.inspected_frames.len(), 3);
        assert!(res.inspected_frames.iter().all(|p| Path::new(p).is_file()));
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    #[ignore = "仅在明确联网验证云端 VLM 实看成片关键帧审片时手动运行"]
    fn live_vlm_review_rendered_film_v2_mp4() {
        let local_app = std::env::var("LOCALAPPDATA").expect("LOCALAPPDATA set");
        let base_root = PathBuf::from(&local_app).join("云章");
        let verify_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../.tmp-test/verify-2026-12-14");
        let iso_root = verify_root.join("isolated-data");
        let videos_dir = verify_root.join("outputs/videos");
        let target_mp4 = std::fs::read_dir(&videos_dir)
            .expect("videos dir")
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .filter(|p| {
                p.file_name()
                    .and_then(|s| s.to_str())
                    .map(|n| n.starts_with("初雪到盛夏的纯爱快闪-电影语法V2版-") && n.ends_with(".mp4"))
                    .unwrap_or(false)
            })
            .max_by_key(|p| std::fs::metadata(p).and_then(|m| m.modified()).ok())
            .expect("Film V2 MP4 exists");

        // 沿用真实云章的 model-providers.json 声明（密钥自动走 Windows 凭据管理器，不写任何密钥到隔离目录）
        let src_providers = base_root.join("model-providers.json");
        if src_providers.is_file() {
            let _ = std::fs::copy(&src_providers, iso_root.join("model-providers.json"));
        }

        let res = review_rendered_video_blocking(
            &iso_root,
            &NleReviewVideoRequest {
                output_path: target_mp4.to_string_lossy().into_owned(),
                goal: "《初雪到盛夏的纯爱快闪》24秒纯爱剪辑：雪夜冬景铺垫，中间屏息转折，盛夏重逢高潮，无杂乱文字和画风跳戏".to_owned(),
                clip_summaries: vec![
                    "前段冬雪凝望".to_owned(),
                    "中段静谧留白与J-Cut".to_owned(),
                    "后段盛夏重逢高潮".to_owned(),
                ],
                max_frames: Some(4),
            },
        )
        .expect("live vlm review executes");

        eprintln!(
            "VLM review source={} model={:?} frames={} summary={:?} findings={:?} note={:?}",
            res.source,
            res.model,
            res.inspected_frames.len(),
            res.summary,
            res.findings,
            res.note
        );
        assert_eq!(res.source, "vision", "expected real vision review, note={:?}", res.note);
        assert_eq!(res.inspected_frames.len(), 4);
        std::fs::write(
            verify_root.join("vlm-review-film-v2.json"),
            serde_json::to_string_pretty(&res).unwrap(),
        )
        .unwrap();
    }
}
