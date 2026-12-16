use super::*;

pub(super) const NLE_RENDER_TIMEOUT: Duration = Duration::from_secs(600);
pub(super) const MAX_NLE_CLIPS: usize = 120;
pub(super) const MAX_NLE_SECONDS: f64 = 1800.0;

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

pub(super) fn default_media_type() -> String {
    "video".to_owned()
}
pub(super) fn default_image() -> String {
    "image".to_owned()
}
pub(super) fn default_half() -> f64 {
    0.5
}
pub(super) fn default_overlay_scale() -> f64 {
    0.32
}
pub(super) fn default_one() -> f64 {
    1.0
}
pub(super) fn default_cover() -> String {
    "cover".to_owned()
}
pub(super) fn default_none() -> String {
    "none".to_owned()
}
pub(super) fn default_trans_dur() -> f64 {
    0.5
}
pub(super) fn default_true() -> bool {
    true
}
pub(super) fn default_burn() -> String {
    "burn".to_owned()
}
pub(super) fn default_douyin() -> String {
    "douyin".to_owned()
}
pub(super) fn default_ratio() -> String {
    "16:9".to_owned()
}

pub(super) fn is_image_ext(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ext| {
            matches!(
                ext.to_ascii_lowercase().as_str(),
                "png" | "jpg" | "jpeg" | "webp" | "bmp"
            )
        })
}

pub(super) fn has_image_motion(clip: &NleVideoClipInput) -> bool {
    clip.media_type == "image"
        && matches!(
            clip.motion_preset.as_deref(),
            Some("zoom_in" | "zoom_out" | "pan_left" | "pan_right")
        )
}

pub(super) fn has_split_companion(clip: &NleVideoClipInput) -> bool {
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

pub(super) fn has_third_split_clip(clip: &NleVideoClipInput) -> bool {
    has_split_companion(clip)
        && clip.split_mode.as_deref() == Some("triptych_3")
        && clip
            .third_source_path
            .as_deref()
            .map(str::trim)
            .is_some_and(|s| !s.is_empty())
}

pub(super) fn apply_clip_impact_fx(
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

pub(super) fn run_hidden_cmd(program: &Path) -> Command {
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
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
    {
        let single_line = msg.replace(['\r', '\n'], " ");
        let _ = writeln!(f, "[{ts}] [{level}] [{op}] {single_line}");
    }
}
