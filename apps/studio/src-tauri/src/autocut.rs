//! 云章「自动剪辑工作台」本地媒体引擎（P0：预检 / 静音与切点分析 / 指纹缓存 / 片段剪辑导出 / 导出后核验）。
//!
//! 职责边界（与《自动剪辑工作台》需求草案及云章规范对齐）：
//! - 离线核心（预检、静音检测、镜头切点、片段剪辑与 SRT 字幕导出）全部由本机 FFmpeg / FFprobe 完成，
//!   不依赖云端付费接口，也不覆盖原素材；
//! - 镜头切点直接复用 `lapian_analyze::detect_cuts`，取消与实时进度直接复用 `video_tools` 渲染句柄；
//! - 分析缓存严格绑定 `(文件内容指纹, 分析参数)`，原素材改动后自动失效，绝不返回过期分析结果；
//! - 语音转写依赖模型中心显式配置的语音服务（否则明确告知，不伪造转录）；
//! - JEV 状态按 FR-10 如实汇报边界（不原生接收音视频，需显式版本号，未启用时平滑降级）。

use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use yz_kernel::UserData;

use crate::lapian_analyze;
use crate::video_tools::{self, ffmpeg_path};

const MAX_SEGMENTS: usize = 200;
const MAX_OUTPUT_SECONDS: f64 = 1800.0;
const RENDER_TIMEOUT: Duration = Duration::from_secs(600);
const MIN_SEGMENT_SECONDS: f64 = 0.05;
const MIN_EFFECTIVE_CUT_SECONDS: f64 = 0.08;

/// 查找 `ffprobe`：优先 `YC_FFPROBE` → 与 `ffmpeg` 同目录 → PATH。
pub(crate) fn ffprobe_path() -> Result<PathBuf, String> {
    if let Ok(custom) = std::env::var("YC_FFPROBE") {
        let p = PathBuf::from(custom);
        if p.is_file() {
            return Ok(p);
        }
    }
    if let Ok(ffmpeg) = ffmpeg_path() {
        if let Some(dir) = ffmpeg.parent() {
            let sibling_exe = dir.join("ffprobe.exe");
            if sibling_exe.is_file() {
                return Ok(sibling_exe);
            }
            let sibling = dir.join("ffprobe");
            if sibling.is_file() {
                return Ok(sibling);
            }
        }
    }
    if let Ok(paths) = std::env::var("PATH") {
        for dir in paths.split(if cfg!(windows) { ';' } else { ':' }) {
            let name = if cfg!(windows) {
                "ffprobe.exe"
            } else {
                "ffprobe"
            };
            let candidate = Path::new(dir).join(name);
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
    }
    Err("找不到 ffprobe：请确认 FFmpeg 套件已完整安装，或设置 YC_FFPROBE".to_owned())
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaWarning {
    pub code: String,
    pub severity: String, // "error" | "warn" | "info"
    pub message: String,
    pub remediation: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaProbeResult {
    pub path: String,
    pub file_name: String,
    pub file_size: u64,
    pub fingerprint: String,
    pub duration_sec: f64,
    pub format_name: String,
    pub has_video: bool,
    pub has_audio: bool,
    pub video_codec: Option<String>,
    pub audio_codec: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub fps: Option<f64>,
    pub avg_fps: Option<f64>,
    pub is_vfr: bool,
    pub rotation_deg: i32,
    pub audio_sample_rate: Option<u32>,
    pub audio_channels: Option<u32>,
    pub warnings: Vec<MediaWarning>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SilenceInterval {
    pub start: f64,
    pub end: f64,
    pub duration: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoCutSuggestion {
    pub id: String,
    /// "remove_silence" | "shorten_pause" | "scene_cut"
    pub kind: String,
    pub start: f64,
    pub end: f64,
    /// 建议实际裁掉的区间（仅对静音/停顿类建议有效）
    pub cut_start: Option<f64>,
    pub cut_end: Option<f64>,
    pub source: String,
    pub confidence: f64,
    pub reason: String,
    pub needs_review: bool,
    pub default_accepted: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RetainedSegment {
    pub id: String,
    pub start: f64,
    pub end: f64,
    #[serde(default)]
    pub label: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutionLogEntry {
    pub step: String,
    pub status: String,
    pub duration_ms: u64,
    pub detail: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyzeRequest {
    pub source_path: String,
    #[serde(default)]
    pub noise_db: Option<f64>,
    #[serde(default)]
    pub min_silence_sec: Option<f64>,
    #[serde(default)]
    pub target_gap_sec: Option<f64>,
    #[serde(default)]
    pub pad_sec: Option<f64>,
    #[serde(default)]
    pub detect_scenes: Option<bool>,
    #[serde(default)]
    pub scene_threshold: Option<f64>,
    #[serde(default)]
    pub force_refresh: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NormalizedAnalyzeParams {
    pub noise_db: f64,
    pub min_silence_sec: f64,
    pub target_gap_sec: f64,
    pub pad_sec: f64,
    pub detect_scenes: bool,
    pub scene_threshold: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyzeResponse {
    pub cache_key: String,
    pub from_cache: bool,
    pub probe: MediaProbeResult,
    pub params: NormalizedAnalyzeParams,
    pub silences: Vec<SilenceInterval>,
    pub scene_cuts: Vec<f64>,
    pub suggestions: Vec<AutoCutSuggestion>,
    pub initial_segments: Vec<RetainedSegment>,
    pub removed_duration_sec: f64,
    pub logs: Vec<ExecutionLogEntry>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoCutSubtitleCue {
    pub start: f64,
    pub end: f64,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub speaker: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub words: Vec<crate::voice::VoiceWord>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoCutRenderRequest {
    pub source_path: String,
    pub segments: Vec<RetainedSegment>,
    #[serde(default)]
    pub subtitles: Vec<AutoCutSubtitleCue>,
    /// "none" | "sidecar" | "burn"
    #[serde(default)]
    pub subtitle_mode: Option<String>,
    /// "source" | "16:9" | "9:16" | "1:1"
    #[serde(default)]
    pub ratio: Option<String>,
    #[serde(default)]
    pub fps: Option<u32>,
    #[serde(default)]
    pub output_name: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoCutRenderResult {
    pub output_path: String,
    pub subtitle_path: Option<String>,
    pub file_size: u64,
    pub expected_duration_sec: f64,
    pub actual_duration_sec: f64,
    pub width: u32,
    pub height: u32,
    pub segment_count: usize,
    pub verified: bool,
    pub warnings: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoCutCapabilities {
    pub ffmpeg_available: bool,
    pub ffprobe_available: bool,
    pub speech_configured: bool,
    pub speech_model: Option<String>,
    pub jev_configured: bool,
    pub jev_enabled: bool,
    pub jev_model: String,
    pub jev_version_pinned: bool,
    pub jev_accepts_raw_media: bool,
    pub jev_image_experimental: bool,
}

fn round3(v: f64) -> f64 {
    (v * 1000.0).round() / 1000.0
}

/// 快速内容指纹：文件大小 + 修改时间 + 首尾各 64KB 内容的 SHA-256。
/// 素材被替换、裁剪或覆盖后指纹立即变化，确保分析缓存不会张冠李戴（FR-02）。
pub fn fingerprint_file(path: &Path) -> Result<(u64, String), String> {
    let meta = std::fs::metadata(path)
        .map_err(|e| format!("读取素材元信息失败（{}）：{e}", path.display()))?;
    if !meta.is_file() {
        return Err(format!("素材路径不是普通文件：{}", path.display()));
    }
    let size = meta.len();
    let mtime_nanos = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let mut file = std::fs::File::open(path)
        .map_err(|e| format!("打开素材失败（{}）：{e}", path.display()))?;
    let mut hasher = Sha256::new();
    hasher.update(size.to_le_bytes());
    hasher.update(mtime_nanos.to_le_bytes());

    let chunk = 65_536usize;
    let mut buf = vec![0u8; chunk];
    let n1 = file
        .read(&mut buf)
        .map_err(|e| format!("读取素材头部失败：{e}"))?;
    hasher.update(&buf[..n1]);
    if size > chunk as u64 {
        let tail_offset = size.saturating_sub(chunk as u64);
        if file.seek(SeekFrom::Start(tail_offset)).is_ok() {
            if let Ok(n2) = file.read(&mut buf) {
                hasher.update(&buf[..n2]);
            }
        }
    }
    let digest = format!("{:x}", hasher.finalize());
    Ok((size, digest))
}

fn parse_ratio_fps(raw: Option<&str>) -> Option<f64> {
    let s = raw?.trim();
    if s.is_empty() || s == "0/0" {
        return None;
    }
    if let Some((num, den)) = s.split_once('/') {
        let n = num.parse::<f64>().ok()?;
        let d = den.parse::<f64>().ok()?;
        if d > 0.0 && n > 0.0 {
            let v = n / d;
            if v.is_finite() && v > 0.0 && v < 1000.0 {
                return Some(round3(v));
            }
        }
        return None;
    }
    let v = s.parse::<f64>().ok()?;
    if v.is_finite() && v > 0.0 && v < 1000.0 {
        Some(round3(v))
    } else {
        None
    }
}

fn extract_rotation(stream: &Value) -> i32 {
    if let Some(rot) = stream
        .get("tags")
        .and_then(|t| t.get("rotate"))
        .and_then(|v| v.as_str())
        .and_then(|s| s.parse::<i32>().ok())
    {
        return rot.rem_euclid(360);
    }
    if let Some(side_data) = stream.get("side_data_list").and_then(|v| v.as_array()) {
        for item in side_data {
            if let Some(rot) = item.get("rotation").and_then(|v| v.as_i64()) {
                return (rot as i32).rem_euclid(360);
            }
        }
    }
    0
}

/// 解析 `ffprobe -print_format json -show_format -show_streams` 输出。
pub(crate) fn parse_ffprobe_json(
    path: &Path,
    file_size: u64,
    fingerprint: String,
    json_text: &str,
) -> Result<MediaProbeResult, String> {
    let root: Value =
        serde_json::from_str(json_text).map_err(|e| format!("解析 ffprobe 媒体信息失败：{e}"))?;
    let format = root.get("format").cloned().unwrap_or(Value::Null);
    let streams = root
        .get("streams")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let format_name = format
        .get("format_name")
        .and_then(|v| v.as_str())
        .unwrap_or("unknown")
        .to_owned();
    let mut duration_sec = format
        .get("duration")
        .and_then(|v| {
            v.as_str()
                .and_then(|s| s.parse::<f64>().ok())
                .or_else(|| v.as_f64())
        })
        .unwrap_or(0.0);

    let mut has_video = false;
    let mut has_audio = false;
    let mut video_codec = None;
    let mut audio_codec = None;
    let mut width = None;
    let mut height = None;
    let mut fps = None;
    let mut avg_fps = None;
    let mut rotation_deg = 0i32;
    let mut audio_sample_rate = None;
    let mut audio_channels = None;

    for s in &streams {
        let kind = s.get("codec_type").and_then(|v| v.as_str()).unwrap_or("");
        if duration_sec <= 0.0 {
            if let Some(sd) = s.get("duration").and_then(|v| {
                v.as_str()
                    .and_then(|t| t.parse::<f64>().ok())
                    .or_else(|| v.as_f64())
            }) {
                if sd > duration_sec {
                    duration_sec = sd;
                }
            }
        }
        if kind == "video" && !has_video {
            has_video = true;
            video_codec = s
                .get("codec_name")
                .and_then(|v| v.as_str())
                .map(str::to_owned);
            width = s.get("width").and_then(|v| v.as_u64()).map(|n| n as u32);
            height = s.get("height").and_then(|v| v.as_u64()).map(|n| n as u32);
            fps = parse_ratio_fps(s.get("r_frame_rate").and_then(|v| v.as_str()));
            avg_fps = parse_ratio_fps(s.get("avg_frame_rate").and_then(|v| v.as_str()));
            rotation_deg = extract_rotation(s);
        } else if kind == "audio" && !has_audio {
            has_audio = true;
            audio_codec = s
                .get("codec_name")
                .and_then(|v| v.as_str())
                .map(str::to_owned);
            audio_sample_rate = s.get("sample_rate").and_then(|v| {
                v.as_str()
                    .and_then(|t| t.parse::<u32>().ok())
                    .or_else(|| v.as_u64().map(|n| n as u32))
            });
            audio_channels = s.get("channels").and_then(|v| v.as_u64()).map(|n| n as u32);
        }
    }

    let is_vfr = match (fps, avg_fps) {
        (Some(r), Some(a)) => (r - a).abs() > 0.5 && a > 0.0,
        _ => false,
    };

    let mut warnings = Vec::new();
    if !has_video && !has_audio {
        warnings.push(MediaWarning {
            code: "UNREADABLE_MEDIA".to_owned(),
            severity: "error".to_owned(),
            message: "未检测到可用视频或音频流，素材可能已损坏或编码不受支持。".to_owned(),
            remediation: "请确认文件完整，或先用常见 MP4(H.264/AAC) 格式转码后再导入。".to_owned(),
        });
    } else if !has_video {
        warnings.push(MediaWarning {
            code: "AUDIO_ONLY".to_owned(),
            severity: "warn".to_owned(),
            message: "该素材仅含音频轨，不包含画面流。".to_owned(),
            remediation: "可进行静音检测与切分，若需成片画面请先导入含视频轨素材。".to_owned(),
        });
    }
    if has_video && !has_audio {
        warnings.push(MediaWarning {
            code: "NO_AUDIO_STREAM".to_owned(),
            severity: "warn".to_owned(),
            message: "素材没有音轨，无法执行静音检测或语音转写。".to_owned(),
            remediation: "可使用镜头切点检测、外挂 SRT 字幕或手工片段裁剪完成剪辑。".to_owned(),
        });
    }
    if duration_sec <= 0.05 {
        warnings.push(MediaWarning {
            code: "INVALID_DURATION".to_owned(),
            severity: "error".to_owned(),
            message: "素材时长过短或无法读取有效时长。".to_owned(),
            remediation: "请检查视频是否损坏或重新导出标准 MP4 文件。".to_owned(),
        });
    }
    if is_vfr {
        warnings.push(MediaWarning {
            code: "VARIABLE_FRAME_RATE".to_owned(),
            severity: "warn".to_owned(),
            message: format!(
                "检测到可变帧率（标称 {:.2} fps / 平均 {:.2} fps），直接拼接容易音画不同步。",
                fps.unwrap_or(0.0),
                avg_fps.unwrap_or(0.0)
            ),
            remediation: "导出时将自动统一重采样至恒定帧率以保持音画同步。".to_owned(),
        });
    }
    if rotation_deg != 0 {
        warnings.push(MediaWarning {
            code: "ROTATION_METADATA".to_owned(),
            severity: "info".to_owned(),
            message: format!("素材包含 {rotation_deg}° 旋转元数据（常见于手机竖拍）。"),
            remediation: "预览与 FFmpeg 导出会自动按旋转标记扶正画面。".to_owned(),
        });
    }

    let file_name = path
        .file_name()
        .and_then(|v| v.to_str())
        .unwrap_or("media")
        .to_owned();

    Ok(MediaProbeResult {
        path: path.to_string_lossy().to_string(),
        file_name,
        file_size,
        fingerprint,
        duration_sec: round3(duration_sec),
        format_name,
        has_video,
        has_audio,
        video_codec,
        audio_codec,
        width,
        height,
        fps,
        avg_fps,
        is_vfr,
        rotation_deg,
        audio_sample_rate,
        audio_channels,
        warnings,
    })
}

/// 预检单个音视频素材（FR-02）。
pub fn probe_media(path: &Path) -> Result<MediaProbeResult, String> {
    if !path.is_file() {
        return Err(format!("找不到素材文件：{}", path.display()));
    }
    let (file_size, fingerprint) = fingerprint_file(path)?;
    let ffprobe = ffprobe_path()?;
    let output = Command::new(&ffprobe)
        .args([
            "-v",
            "error",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            &path.to_string_lossy(),
        ])
        .output()
        .map_err(|e| format!("启动 ffprobe 失败：{e}"))?;
    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "素材无法解码或已损坏（ffprobe）：{}",
            err.lines().next().unwrap_or("未知格式").trim()
        ));
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    parse_ffprobe_json(path, file_size, fingerprint, &stdout)
}

/// 解析 FFmpeg `silencedetect` 的 stderr 日志，返回有序静音区间。
pub(crate) fn parse_silencedetect_stderr(
    stderr: &str,
    total_duration: f64,
) -> Vec<SilenceInterval> {
    let mut intervals: Vec<SilenceInterval> = Vec::new();
    let mut open_start: Option<f64> = None;

    for line in stderr.lines() {
        if let Some(rest) = line.split("silence_start:").nth(1) {
            let num: String = rest
                .trim()
                .chars()
                .take_while(|c| c.is_ascii_digit() || *c == '.' || *c == '-')
                .collect();
            if let Ok(v) = num.parse::<f64>() {
                if v.is_finite() && v >= 0.0 {
                    open_start = Some(v.min(total_duration));
                }
            }
        }
        if let Some(rest) = line.split("silence_end:").nth(1) {
            let num: String = rest
                .trim()
                .chars()
                .take_while(|c| c.is_ascii_digit() || *c == '.' || *c == '-')
                .collect();
            if let Ok(end_val) = num.parse::<f64>() {
                if end_val.is_finite() {
                    let end = end_val.min(total_duration).max(0.0);
                    let start = open_start.take().unwrap_or_else(|| {
                        // 某些流里只给了 silence_end + silence_duration
                        let dur = line
                            .split("silence_duration:")
                            .nth(1)
                            .and_then(|s| s.trim().split_whitespace().next())
                            .and_then(|s| s.parse::<f64>().ok())
                            .unwrap_or(0.0);
                        (end - dur).max(0.0)
                    });
                    if end > start + 0.01 {
                        intervals.push(SilenceInterval {
                            start: round3(start),
                            end: round3(end),
                            duration: round3(end - start),
                        });
                    }
                }
            }
        }
    }

    // 尾部持续静音直至视频结束时，FFmpeg 只会打 silence_start
    if let Some(start) = open_start {
        if total_duration > start + 0.05 {
            intervals.push(SilenceInterval {
                start: round3(start),
                end: round3(total_duration),
                duration: round3(total_duration - start),
            });
        }
    }

    intervals.sort_by(|a, b| {
        a.start
            .partial_cmp(&b.start)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    intervals
}

fn detect_silences(
    ffmpeg: &Path,
    source: &Path,
    noise_db: f64,
    min_silence_sec: f64,
    total_duration: f64,
) -> Result<Vec<SilenceInterval>, String> {
    let af = format!("silencedetect=noise={noise_db:.1}dB:d={min_silence_sec:.2}");
    let output = Command::new(ffmpeg)
        .args([
            "-hide_banner",
            "-nostats",
            "-i",
            &source.to_string_lossy(),
            "-vn",
            "-af",
            &af,
            "-f",
            "null",
            "-",
        ])
        .output()
        .map_err(|e| format!("启动 ffmpeg 静音检测失败：{e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "静音检测失败：{}",
            stderr.lines().last().unwrap_or("").trim()
        ));
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    Ok(parse_silencedetect_stderr(&stderr, total_duration))
}

/// 根据待删除的静音区间计算非破坏性保留区间列表。
pub(crate) fn build_retained_segments(
    total_duration: f64,
    cut_ranges: &[(f64, f64)],
) -> Vec<RetainedSegment> {
    if total_duration <= MIN_SEGMENT_SECONDS {
        return Vec::new();
    }
    let mut normalized: Vec<(f64, f64)> = cut_ranges
        .iter()
        .filter_map(|&(s, e)| {
            let cs = s.clamp(0.0, total_duration);
            let ce = e.clamp(0.0, total_duration);
            if ce > cs + 0.01 { Some((cs, ce)) } else { None }
        })
        .collect();
    normalized.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));

    // 合并重叠裁切区间
    let mut merged: Vec<(f64, f64)> = Vec::new();
    for (s, e) in normalized {
        if let Some(last) = merged.last_mut() {
            if s <= last.1 + 0.02 {
                last.1 = last.1.max(e);
                continue;
            }
        }
        merged.push((s, e));
    }

    let mut retained: Vec<RetainedSegment> = Vec::new();
    let mut cursor = 0.0;
    for (cs, ce) in merged {
        if cs - cursor >= MIN_SEGMENT_SECONDS {
            retained.push(RetainedSegment {
                id: format!("seg-{}", retained.len() + 1),
                start: round3(cursor),
                end: round3(cs),
                label: format!("片段 {}", retained.len() + 1),
            });
        }
        cursor = cursor.max(ce);
    }
    if total_duration - cursor >= MIN_SEGMENT_SECONDS {
        retained.push(RetainedSegment {
            id: format!("seg-{}", retained.len() + 1),
            start: round3(cursor),
            end: round3(total_duration),
            label: format!("片段 {}", retained.len() + 1),
        });
    }
    retained
}

fn build_suggestions(
    silences: &[SilenceInterval],
    scene_cuts: &[f64],
    params: &NormalizedAnalyzeParams,
) -> Vec<AutoCutSuggestion> {
    let mut out = Vec::new();
    for (idx, s) in silences.iter().enumerate() {
        // 留出前后保护时长（pad）与目标剩余间隙（target_gap）
        let keep_total = (params.pad_sec * 2.0) + params.target_gap_sec;
        let cut_start = round3(s.start + params.pad_sec);
        let cut_end = round3(s.end - params.pad_sec - params.target_gap_sec);
        if cut_end - cut_start < MIN_EFFECTIVE_CUT_SECONDS {
            continue;
        }
        let is_remove = params.target_gap_sec <= 0.01;
        let kind = if is_remove {
            "remove_silence".to_owned()
        } else {
            "shorten_pause".to_owned()
        };
        let short_boundary = s.duration < (params.min_silence_sec + 0.25) || s.start < 0.05;
        let confidence = if short_boundary { 0.68 } else { 0.92 };
        let cut_len = round3(cut_end - cut_start);
        let reason = if is_remove {
            format!(
                "检测到 {:.2}s 静音（低于 {:.0}dB），留 {:.2}s 保护后建议删去 {:.2}s",
                s.duration, params.noise_db, params.pad_sec, cut_len
            )
        } else {
            format!(
                "检测到 {:.2}s 停顿（低于 {:.0}dB），建议缩短 {:.2}s 并保留 {:.2}s 自然呼吸间隙",
                s.duration,
                params.noise_db,
                cut_len,
                keep_total.min(s.duration)
            )
        };
        out.push(AutoCutSuggestion {
            id: format!("sil-{}", idx + 1),
            kind,
            start: s.start,
            end: s.end,
            cut_start: Some(cut_start),
            cut_end: Some(cut_end),
            source: "ffmpeg_silencedetect".to_owned(),
            confidence,
            reason,
            needs_review: confidence < 0.75,
            default_accepted: true,
        });
    }

    for (idx, &cut_sec) in scene_cuts.iter().enumerate() {
        out.push(AutoCutSuggestion {
            id: format!("scene-{}", idx + 1),
            kind: "scene_cut".to_owned(),
            start: round3(cut_sec),
            end: round3(cut_sec),
            cut_start: None,
            cut_end: None,
            source: "ffmpeg_scene_detect".to_owned(),
            confidence: 0.85,
            reason: format!(
                "画面切点标记（scene 阈值 {:.2}），仅标记位置，不自动删除内容",
                params.scene_threshold
            ),
            needs_review: false,
            default_accepted: false,
        });
    }
    out
}

fn cache_key_for(fingerprint: &str, params: &NormalizedAnalyzeParams) -> String {
    let mut h = Sha256::new();
    h.update(fingerprint.as_bytes());
    h.update(format!(
        "|{:.1}|{:.2}|{:.2}|{:.2}|{}|{:.2}",
        params.noise_db,
        params.min_silence_sec,
        params.target_gap_sec,
        params.pad_sec,
        params.detect_scenes,
        params.scene_threshold
    ));
    format!("{:x}", h.finalize())[..24].to_owned()
}

/// 分析入口：预检 → 缓存命中检查 → FFmpeg 静音检测 → 复用拉片切点检测 → 生成初剪建议。
pub fn analyze_media(data_root: &Path, req: &AnalyzeRequest) -> Result<AnalyzeResponse, String> {
    let source = Path::new(req.source_path.trim());
    if !source.is_file() {
        return Err(format!("找不到视频素材：{}", req.source_path));
    }
    let params = NormalizedAnalyzeParams {
        noise_db: req.noise_db.unwrap_or(-32.0).clamp(-60.0, -10.0),
        min_silence_sec: req.min_silence_sec.unwrap_or(0.6).clamp(0.15, 10.0),
        target_gap_sec: req.target_gap_sec.unwrap_or(0.18).clamp(0.0, 2.0),
        pad_sec: req.pad_sec.unwrap_or(0.08).clamp(0.0, 0.5),
        detect_scenes: req.detect_scenes.unwrap_or(true),
        scene_threshold: req.scene_threshold.unwrap_or(0.30).clamp(0.05, 0.90),
    };

    let t_probe = Instant::now();
    let probe = probe_media(source)?;
    let probe_ms = t_probe.elapsed().as_millis() as u64;
    if probe.duration_sec <= 0.05 {
        return Err("素材时长无效或文件损坏，无法分析".to_owned());
    }

    let cache_key = cache_key_for(&probe.fingerprint, &params);
    let cache_dir = data_root.join("autocut_cache");
    let cache_path = cache_dir.join(format!("{cache_key}.json"));
    if !req.force_refresh.unwrap_or(false) {
        if let Ok(raw) = std::fs::read_to_string(&cache_path) {
            if let Ok(mut cached) = serde_json::from_str::<AnalyzeResponse>(&raw) {
                if cached.probe.fingerprint == probe.fingerprint {
                    cached.from_cache = true;
                    cached.probe.path = probe.path.clone();
                    return Ok(cached);
                }
            }
        }
    }

    let ffmpeg = ffmpeg_path()?;
    let mut logs = vec![ExecutionLogEntry {
        step: "probe".to_owned(),
        status: "done".to_owned(),
        duration_ms: probe_ms,
        detail: format!(
            "时长 {:.2}s · {}×{} · 音轨：{}",
            probe.duration_sec,
            probe.width.unwrap_or(0),
            probe.height.unwrap_or(0),
            if probe.has_audio { "有" } else { "无" }
        ),
    }];

    // 1. 静音检测（局部失败降级记录日志，不拖垮整个流程）
    let silences = if probe.has_audio {
        let t0 = Instant::now();
        match detect_silences(
            &ffmpeg,
            source,
            params.noise_db,
            params.min_silence_sec,
            probe.duration_sec,
        ) {
            Ok(list) => {
                logs.push(ExecutionLogEntry {
                    step: "silence_detect".to_owned(),
                    status: "done".to_owned(),
                    duration_ms: t0.elapsed().as_millis() as u64,
                    detail: format!(
                        "发现 {} 处静音/停顿（阈值 {:.0}dB，最短 {:.2}s）",
                        list.len(),
                        params.noise_db,
                        params.min_silence_sec
                    ),
                });
                list
            }
            Err(err) => {
                logs.push(ExecutionLogEntry {
                    step: "silence_detect".to_owned(),
                    status: "warn".to_owned(),
                    duration_ms: t0.elapsed().as_millis() as u64,
                    detail: format!("静音检测未完成（可重跑）：{err}"),
                });
                Vec::new()
            }
        }
    } else {
        logs.push(ExecutionLogEntry {
            step: "silence_detect".to_owned(),
            status: "skipped".to_owned(),
            duration_ms: 0,
            detail: "素材无音轨，已跳过静音检测".to_owned(),
        });
        Vec::new()
    };

    // 2. 镜头切点检测（直接复用 lapian_analyze::detect_cuts）
    let scene_cuts = if params.detect_scenes && probe.has_video {
        let t0 = Instant::now();
        match lapian_analyze::detect_cuts(&ffmpeg, source, params.scene_threshold) {
            Ok(cuts) => {
                let filtered: Vec<f64> = cuts
                    .into_iter()
                    .filter(|&c| c > 0.2 && c < probe.duration_sec - 0.2)
                    .map(round3)
                    .collect();
                logs.push(ExecutionLogEntry {
                    step: "scene_detect".to_owned(),
                    status: "done".to_owned(),
                    duration_ms: t0.elapsed().as_millis() as u64,
                    detail: format!(
                        "识别 {} 个镜头切点标记（阈值 {:.2}）",
                        filtered.len(),
                        params.scene_threshold
                    ),
                });
                filtered
            }
            Err(err) => {
                logs.push(ExecutionLogEntry {
                    step: "scene_detect".to_owned(),
                    status: "warn".to_owned(),
                    duration_ms: t0.elapsed().as_millis() as u64,
                    detail: format!("镜头切点检测失败（可重跑）：{err}"),
                });
                Vec::new()
            }
        }
    } else {
        logs.push(ExecutionLogEntry {
            step: "scene_detect".to_owned(),
            status: "skipped".to_owned(),
            duration_ms: 0,
            detail: if !params.detect_scenes {
                "已关闭镜头切点检测".to_owned()
            } else {
                "素材无视频流，已跳过镜头切点检测".to_owned()
            },
        });
        Vec::new()
    };

    let suggestions = build_suggestions(&silences, &scene_cuts, &params);
    let default_cuts: Vec<(f64, f64)> = suggestions
        .iter()
        .filter(|s| s.default_accepted)
        .filter_map(|s| Some((s.cut_start?, s.cut_end?)))
        .collect();
    let initial_segments = build_retained_segments(probe.duration_sec, &default_cuts);
    let kept: f64 = initial_segments.iter().map(|s| s.end - s.start).sum();
    let removed_duration_sec = round3((probe.duration_sec - kept).max(0.0));

    logs.push(ExecutionLogEntry {
        step: "plan_rough_cut".to_owned(),
        status: "done".to_owned(),
        duration_ms: 0,
        detail: format!(
            "生成 {} 条建议；预估保留 {} 段（共 {:.2}s，精简 {:.2}s）",
            suggestions.len(),
            initial_segments.len(),
            kept,
            removed_duration_sec
        ),
    });

    let response = AnalyzeResponse {
        cache_key,
        from_cache: false,
        probe,
        params,
        silences,
        scene_cuts,
        suggestions,
        initial_segments,
        removed_duration_sec,
        logs,
    };

    if std::fs::create_dir_all(&cache_dir).is_ok() {
        if let Ok(serialized) = serde_json::to_string_pretty(&response) {
            let _ = crate::write_text_atomic(&cache_path, &serialized);
        }
    }
    Ok(response)
}

fn srt_timestamp(seconds: f64) -> String {
    let ms = (seconds.max(0.0) * 1000.0).round() as u64;
    format!(
        "{:02}:{:02}:{:02},{:03}",
        ms / 3_600_000,
        (ms / 60_000) % 60,
        (ms / 1000) % 60,
        ms % 1000
    )
}

pub(crate) fn build_autocut_srt(cues: &[AutoCutSubtitleCue]) -> Option<String> {
    let mut blocks = Vec::new();
    for cue in cues {
        let text = cue.text.trim();
        if text.is_empty() || cue.end <= cue.start + 0.05 {
            continue;
        }
        let line = match cue
            .speaker
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(sp) if !text.starts_with(sp) => format!("{sp}: {text}"),
            _ => text.to_owned(),
        };
        blocks.push(format!(
            "{}\n{} --> {}\n{}\n",
            blocks.len() + 1,
            srt_timestamp(cue.start),
            srt_timestamp(cue.end),
            line
        ));
    }
    if blocks.is_empty() {
        None
    } else {
        Some(blocks.join("\n"))
    }
}

fn target_dimensions(ratio: &str, src_w: u32, src_h: u32) -> Option<(u32, u32)> {
    match ratio {
        "16:9" => Some((1920, 1080)),
        "9:16" => Some((1080, 1920)),
        "1:1" => Some((1080, 1080)),
        _ => {
            if src_w >= 2 && src_h >= 2 {
                // H.264 yuv420p 要求宽高为偶数
                let even_w = (src_w / 2) * 2;
                let even_h = (src_h / 2) * 2;
                if even_w != src_w || even_h != src_h {
                    Some((even_w.max(2), even_h.max(2)))
                } else {
                    None
                }
            } else {
                None
            }
        }
    }
}

/// 构造 `trim/atrim + concat` 滤镜图（可纯函数单测验证）。
pub(crate) fn build_autocut_filter_graph(
    segments: &[RetainedSegment],
    has_audio: bool,
    target_dims: Option<(u32, u32)>,
    burn_srt_path: Option<&Path>,
    out_height: u32,
) -> (String, String, Option<String>) {
    let mut parts: Vec<String> = Vec::new();
    let mut concat_inputs = String::new();

    for (idx, seg) in segments.iter().enumerate() {
        parts.push(format!(
            "[0:v]trim=start={:.3}:end={:.3},setpts=PTS-STARTPTS[v{idx}]",
            seg.start, seg.end
        ));
        concat_inputs.push_str(&format!("[v{idx}]"));
        if has_audio {
            parts.push(format!(
                "[0:a]atrim=start={:.3}:end={:.3},asetpts=PTS-STARTPTS[a{idx}]",
                seg.start, seg.end
            ));
            concat_inputs.push_str(&format!("[a{idx}]"));
        }
    }

    let mut v_label = if segments.len() == 1 {
        "[v0]".to_owned()
    } else if has_audio {
        parts.push(format!(
            "{concat_inputs}concat=n={}:v=1:a=1[vcat][acat]",
            segments.len()
        ));
        "[vcat]".to_owned()
    } else {
        parts.push(format!(
            "{concat_inputs}concat=n={}:v=1:a=0[vcat]",
            segments.len()
        ));
        "[vcat]".to_owned()
    };

    let a_label = if !has_audio {
        None
    } else if segments.len() == 1 {
        Some("[a0]".to_owned())
    } else {
        Some("[acat]".to_owned())
    };

    if let Some((w, h)) = target_dims {
        parts.push(format!(
            "{v_label}scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1[vscaled]"
        ));
        v_label = "[vscaled]".to_owned();
    }

    if let Some(srt) = burn_srt_path {
        let escaped = srt.to_string_lossy().replace('\\', "/").replace(':', "\\:");
        let font_size = ((out_height as f64) / 22.0).round().clamp(16.0, 56.0) as u32;
        parts.push(format!(
            "{v_label}subtitles='{escaped}':force_style='FontName=Microsoft YaHei,FontSize={font_size},PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,Outline=1,Shadow=0,MarginV=24'[vsub]"
        ));
        v_label = "[vsub]".to_owned();
    }

    (parts.join(";"), v_label, a_label)
}

fn sanitize_output_stem(raw: Option<&str>) -> String {
    let base = raw.unwrap_or("autocut").trim();
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' || c == '_' || ('\u{4e00}'..='\u{9fff}').contains(&c)
            {
                c
            } else {
                '_'
            }
        })
        .take(40)
        .collect();
    if cleaned.trim_matches('_').is_empty() {
        "autocut".to_owned()
    } else {
        cleaned
    }
}

/// 按时间线保留区间渲染导出成片，并执行导出后 `ffprobe` 校验（FR-08）。
pub fn render_autocut(
    data: &UserData,
    req: &AutoCutRenderRequest,
    render_id: Option<&str>,
) -> Result<AutoCutRenderResult, String> {
    let source = Path::new(req.source_path.trim());
    let probe = probe_media(source)?;
    if !probe.has_video {
        return Err("当前源素材没有视频流，无法导出视频成片".to_owned());
    }
    if req.segments.is_empty() {
        return Err("时间线没有任何保留片段，请至少保留一段内容后再导出".to_owned());
    }
    if req.segments.len() > MAX_SEGMENTS {
        return Err(format!(
            "保留片段过多（上限 {MAX_SEGMENTS} 段），请适当合并相邻片段"
        ));
    }

    let mut clean_segments: Vec<RetainedSegment> = Vec::with_capacity(req.segments.len());
    let mut expected_total = 0.0f64;
    for (idx, seg) in req.segments.iter().enumerate() {
        let start = seg.start.clamp(0.0, probe.duration_sec);
        let end = seg.end.clamp(0.0, probe.duration_sec);
        if end <= start + MIN_SEGMENT_SECONDS {
            return Err(format!("第 {} 个保留片段时长过短或起止无效", idx + 1));
        }
        expected_total += end - start;
        clean_segments.push(RetainedSegment {
            id: seg.id.clone(),
            start: round3(start),
            end: round3(end),
            label: seg.label.clone(),
        });
    }
    if expected_total > MAX_OUTPUT_SECONDS {
        return Err(format!(
            "成片总时长 {:.1}s 超过单次导出上限 {:.0}s",
            expected_total, MAX_OUTPUT_SECONDS
        ));
    }

    let subtitle_mode = req.subtitle_mode.as_deref().unwrap_or("none");
    if !matches!(subtitle_mode, "none" | "sidecar" | "burn") {
        return Err("字幕模式仅支持 none / sidecar / burn".to_owned());
    }
    let ratio = req.ratio.as_deref().unwrap_or("source");
    let src_w = probe.width.unwrap_or(1920);
    let src_h = probe.height.unwrap_or(1080);
    let dims = target_dimensions(ratio, src_w, src_h);
    let (out_w, out_h) = dims.unwrap_or((src_w, src_h));
    let target_fps = req.fps.or_else(|| {
        if probe.is_vfr {
            Some(
                probe
                    .avg_fps
                    .or(probe.fps)
                    .unwrap_or(30.0)
                    .round()
                    .clamp(24.0, 60.0) as u32,
            )
        } else {
            None
        }
    });

    let ffmpeg = ffmpeg_path()?;
    let output_dir = data.root().join("videos");
    std::fs::create_dir_all(&output_dir).map_err(|e| format!("创建视频目录失败：{e}"))?;

    let stem = sanitize_output_stem(req.output_name.as_deref());
    let uid = &uuid::Uuid::new_v4().simple().to_string()[..8];
    let output_mp4 = output_dir.join(format!("{stem}-{uid}.mp4"));

    let srt_text = build_autocut_srt(&req.subtitles);
    let mut temp_burn_srt: Option<PathBuf> = None;
    let mut sidecar_srt_path: Option<PathBuf> = None;

    if let Some(content) = &srt_text {
        match subtitle_mode {
            "burn" => {
                let p = output_dir.join(format!("autocut-subs-{uid}.srt"));
                std::fs::write(&p, content).map_err(|e| format!("写入临时字幕失败：{e}"))?;
                temp_burn_srt = Some(p);
            }
            "sidecar" => {
                let p = output_mp4.with_extension("srt");
                std::fs::write(&p, content).map_err(|e| format!("写入外挂 SRT 字幕失败：{e}"))?;
                sidecar_srt_path = Some(p);
            }
            _ => {}
        }
    }

    let (graph, v_label, a_label) = build_autocut_filter_graph(
        &clean_segments,
        probe.has_audio,
        dims,
        temp_burn_srt.as_deref(),
        out_h,
    );

    let track_id = render_id.filter(|v| !v.trim().is_empty());
    let progress_path = track_id.map(|id| output_dir.join(format!("progress-{id}.txt")));
    let cancel_flag = match (track_id, &progress_path) {
        (Some(id), Some(pp)) => Some(video_tools::register_tracked_render(
            id,
            pp.clone(),
            (expected_total * 1000.0).round() as u64,
        )?),
        _ => None,
    };

    let mut command = Command::new(&ffmpeg);
    command.args(["-y", "-hide_banner", "-loglevel", "error"]);
    if let Some(pp) = &progress_path {
        let p_arg = pp.to_string_lossy().to_string();
        command.args(["-progress", p_arg.as_str()]);
    }
    command.args(["-i", &source.to_string_lossy()]);
    command.args(["-filter_complex", &graph, "-map", &v_label]);
    if let Some(al) = &a_label {
        command.args(["-map", al, "-c:a", "aac", "-b:a", "192k"]);
    } else {
        command.arg("-an");
    }
    command.args([
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-preset",
        "veryfast",
        "-crf",
        "20",
        "-movflags",
        "+faststart",
    ]);
    if let Some(fps) = target_fps {
        command.args(["-r", &fps.to_string()]);
    }
    command.arg(&output_mp4);

    let err_path = output_mp4.with_extension("ffmpeg.log");
    let err_file =
        std::fs::File::create(&err_path).map_err(|e| format!("创建 ffmpeg 日志失败：{e}"))?;

    let cleanup = |keep_output: bool| {
        if let Some(id) = track_id {
            video_tools::unregister_tracked_render(id);
        }
        if let Some(pp) = &progress_path {
            let _ = std::fs::remove_file(pp);
        }
        if let Some(ts) = &temp_burn_srt {
            let _ = std::fs::remove_file(ts);
        }
        let _ = std::fs::remove_file(&err_path);
        if !keep_output {
            let _ = std::fs::remove_file(&output_mp4);
            if let Some(sc) = &sidecar_srt_path {
                let _ = std::fs::remove_file(sc);
            }
        }
    };

    let mut child = match command
        .stdout(Stdio::null())
        .stderr(Stdio::from(err_file))
        .spawn()
    {
        Ok(c) => c,
        Err(e) => {
            cleanup(false);
            return Err(format!("启动 ffmpeg 导出失败：{e}"));
        }
    };

    let deadline = Instant::now() + RENDER_TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if let Some(flag) = &cancel_flag {
                    if flag.load(Ordering::SeqCst) {
                        let _ = child.kill();
                        let _ = child.wait();
                        cleanup(false);
                        return Err("已取消自动剪辑导出并清理临时文件".to_owned());
                    }
                }
                if Instant::now() > deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    cleanup(false);
                    return Err("导出超时，已中止并清理半成品".to_owned());
                }
                std::thread::sleep(Duration::from_millis(180));
            }
            Err(e) => {
                cleanup(false);
                return Err(format!("等待 ffmpeg 导出失败：{e}"));
            }
        }
    };

    let stderr = std::fs::read_to_string(&err_path).unwrap_or_default();
    if !status.success() {
        cleanup(false);
        return Err(format!(
            "ffmpeg 自动剪辑导出失败：{}",
            stderr.lines().last().unwrap_or(stderr.trim())
        ));
    }
    cleanup(true);

    // 导出后核验（FR-08）：真实 ffprobe 检查文件可解码且时长一致
    let out_probe = probe_media(&output_mp4)?;
    let mut warnings = Vec::new();
    let tol = (expected_total * 0.04).max(0.55);
    let diff = (out_probe.duration_sec - expected_total).abs();
    let verified = out_probe.has_video && out_probe.file_size > 0 && diff <= tol;
    if diff > tol {
        warnings.push(format!(
            "成片实测时长 {:.2}s 与时间线预计 {:.2}s 存在 {:.2}s 偏差（可能受关键帧/可变帧率影响）。",
            out_probe.duration_sec, expected_total, diff
        ));
    }

    Ok(AutoCutRenderResult {
        output_path: output_mp4.to_string_lossy().to_string(),
        subtitle_path: sidecar_srt_path.map(|p| p.to_string_lossy().to_string()),
        file_size: out_probe.file_size,
        expected_duration_sec: round3(expected_total),
        actual_duration_sec: out_probe.duration_sec,
        width: out_probe.width.unwrap_or(out_w),
        height: out_probe.height.unwrap_or(out_h),
        segment_count: clean_segments.len(),
        verified,
        warnings,
    })
}

/// 汇报本机自动剪辑能力与 JEV/语音边界（绝不夸大或编造能力）。
pub fn capabilities(root: &Path) -> AutoCutCapabilities {
    let ffmpeg_available = ffmpeg_path().is_ok();
    let ffprobe_available = ffprobe_path().is_ok();
    let speech = crate::voice::resolve_config(root).ok();
    let jev = crate::jev::state_of(root);
    let jev_version_pinned = !jev.model.trim().is_empty() && !jev.model.contains("latest");
    AutoCutCapabilities {
        ffmpeg_available,
        ffprobe_available,
        speech_configured: speech.is_some(),
        speech_model: speech.map(|c| c.model),
        jev_configured: jev.configured,
        jev_enabled: jev.enabled,
        jev_model: jev.model,
        jev_version_pinned,
        jev_accepts_raw_media: false,
        jev_image_experimental: true,
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoCutTranscribeResponse {
    pub cues: Vec<AutoCutSubtitleCue>,
    pub estimated_timing: bool,
    pub model: String,
    pub latency_ms: u64,
    pub audio_bytes: usize,
}

/// 可选语音转写（FR-03）：从源视频抽单声道 16kHz MP3 → 复用 `voice.rs` 已配置的语音服务。
/// 未配置语音服务或音频超限时如实报错，绝不编造台词。
pub fn transcribe_media(
    root: &Path,
    source_path: &str,
) -> Result<AutoCutTranscribeResponse, String> {
    let config = crate::voice::resolve_config(root)?;
    let source = Path::new(source_path.trim());
    let probe = probe_media(source)?;
    if !probe.has_audio {
        return Err("该素材没有音轨，无法执行语音转写（可手动导入 .srt/.vtt 字幕）".to_owned());
    }
    let ffmpeg = ffmpeg_path()?;
    let tmp_audio = std::env::temp_dir().join(format!(
        "yc-autocut-stt-{}.mp3",
        uuid::Uuid::new_v4().simple()
    ));
    let output = Command::new(&ffmpeg)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            &source.to_string_lossy(),
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-b:a",
            "48k",
            "-f",
            "mp3",
            &tmp_audio.to_string_lossy(),
        ])
        .output()
        .map_err(|e| format!("启动 ffmpeg 提取音频失败：{e}"))?;
    if !output.status.success() {
        let _ = std::fs::remove_file(&tmp_audio);
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "提取音频失败：{}",
            stderr.lines().last().unwrap_or("").trim()
        ));
    }
    let bytes = std::fs::read(&tmp_audio).map_err(|e| {
        let _ = std::fs::remove_file(&tmp_audio);
        format!("读取提取音频失败：{e}")
    })?;
    let _ = std::fs::remove_file(&tmp_audio);

    let tr = crate::voice::transcribe_segments_blocking(
        &config,
        &bytes,
        "autocut-audio.mp3",
        "audio/mpeg",
        probe.duration_sec,
    )?;
    let cues = tr
        .segments
        .into_iter()
        .map(|s| AutoCutSubtitleCue {
            start: s.start,
            end: s.end,
            text: s.text,
            speaker: s.speaker,
            words: s.words,
        })
        .collect();
    Ok(AutoCutTranscribeResponse {
        cues,
        estimated_timing: tr.estimated_timing,
        model: tr.model,
        latency_ms: tr.latency_ms,
        audio_bytes: bytes.len(),
    })
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JevReviewItemInput {
    pub id: String,
    pub kind: String,
    pub start: f64,
    pub end: f64,
    pub reason: String,
    #[serde(default)]
    pub nearby_text: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JevReviewRequest {
    pub items: Vec<JevReviewItemInput>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JevReviewItemDecision {
    pub id: String,
    /// "safe_cut" | "needs_review" | "keep"
    pub decision: String,
    pub confidence: f64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JevReviewResponse {
    /// "jev" | "fallback"
    pub source: String,
    pub requested_model: String,
    pub returned_model: Option<String>,
    pub latency_ms: u64,
    pub degraded_reason: Option<String>,
    pub decisions: Vec<JevReviewItemDecision>,
}

/// 可选 JEV 结构化剪辑建议复核（FR-10）：
/// - 仅发送已提取的静音/文本结构化事实（绝不传原始音视频）；
/// - 复用 `harness_rs::jev` 的请求体构造与响应解析；
/// - 未启用、无 Key、超时或上游失败时透明降级为 `source: "fallback"`，绝不阻断剪辑流程。
pub fn jev_review_suggestions(root: &Path, req: &JevReviewRequest) -> JevReviewResponse {
    let state = crate::jev::state_of(root);
    let requested_model = state.model.clone();
    let fallback = |reason: String, latency_ms: u64| JevReviewResponse {
        source: "fallback".to_owned(),
        requested_model: requested_model.clone(),
        returned_model: None,
        latency_ms,
        degraded_reason: Some(reason),
        decisions: Vec::new(),
    };

    if !state.enabled {
        return fallback("JEV 决策层开关未开启，已保留本地规则建议。".to_owned(), 0);
    }
    let Some((api_key, _)) = crate::jev::resolve_key() else {
        return fallback("未配置 JEV API Key，已降级为本地规则引擎。".to_owned(), 0);
    };
    if let Err(err) = yz_kernel::validate_credential_url(&state.base_url, false) {
        return fallback(format!("JEV 地址校验未通过：{err}"), 0);
    }
    let capped: Vec<&JevReviewItemInput> = req.items.iter().take(12).collect();
    if capped.is_empty() {
        return fallback("当前没有待复核的剪辑建议。".to_owned(), 0);
    }

    let state_payload = serde_json::json!({
        "task": "Review candidate video silence/pause edit suggestions using extracted facts only (no raw audio/video).",
        "candidates": capped.iter().map(|it| serde_json::json!({
            "id": it.id,
            "kind": it.kind,
            "startSec": round3(it.start),
            "endSec": round3(it.end),
            "durationSec": round3((it.end - it.start).max(0.0)),
            "reason": it.reason.chars().take(120).collect::<String>(),
            "nearbyTranscript": it.nearby_text.chars().take(120).collect::<String>(),
        })).collect::<Vec<_>>(),
    });
    let mut questions = serde_json::Map::new();
    for it in &capped {
        questions.insert(
            it.id.clone(),
            serde_json::json!({
                "type": "choice",
                "instructions": format!(
                    "Review candidate {} ({:.2}s-{:.2}s) using the extracted silence/transcript facts and pick the single safest editorial decision.",
                    it.id, it.start, it.end
                ),
                "criteria": {
                    "safe_cut": "clearly dead silence or long pause with low risk of clipping speech; safe to remove automatically",
                    "needs_review": "ambiguous pause, short boundary, or close to spoken words; flag for human audition before cutting",
                    "keep": "meaningful dramatic pause or likely overlaps active speech; keep intact"
                }
            }),
        );
    }
    let body = harness_rs::jev::build_request_body(
        &state_payload,
        &Value::Object(questions),
        &requested_model,
    );

    let started = Instant::now();
    let resp = ureq::post(&state.base_url)
        .set("Authorization", &format!("Bearer {api_key}"))
        .set("Content-Type", "application/json")
        .timeout(Duration::from_secs(6))
        .send_string(&body.to_string());
    let latency_ms = started.elapsed().as_millis() as u64;

    let response = match resp {
        Ok(r) => r,
        Err(ureq::Error::Status(code, resp_err)) => {
            let err_body = resp_err.into_string().unwrap_or_default();
            let detail = yz_kernel::error_reason(&err_body);
            let reason = if detail.is_empty() {
                format!("JEV 服务返回 HTTP {code}，已平滑降级为本地规则建议。")
            } else {
                format!("JEV 服务返回 HTTP {code}（{detail}），已平滑降级为本地规则建议。")
            };
            return fallback(reason, latency_ms);
        }
        Err(ureq::Error::Transport(t)) => {
            return fallback(
                format!(
                    "无法连接 JEV 服务（{}），已平滑降级为本地规则建议。",
                    t.kind()
                ),
                latency_ms,
            );
        }
    };

    let raw = match response.into_string() {
        Ok(s) => s,
        Err(e) => return fallback(format!("读取 JEV 响应失败：{e}"), latency_ms),
    };
    let parsed = match harness_rs::jev::parse_response(&raw) {
        Ok(p) => p,
        Err(e) => return fallback(format!("解析 JEV 结构化响应失败：{e}"), latency_ms),
    };

    let mut decisions = Vec::new();
    for it in &capped {
        if let Some(ans) = parsed.answers.get(&it.id) {
            let (decision, confidence) = match ans {
                harness_rs::jev::JevAnswer::Choice {
                    choice, confidence, ..
                } => {
                    let normalized = match choice.as_str() {
                        "safe_cut" | "needs_review" | "keep" => choice.clone(),
                        _ => "needs_review".to_owned(),
                    };
                    (normalized, confidence.clamp(0.0, 1.0))
                }
                harness_rs::jev::JevAnswer::Noul { noul } => (
                    if *noul >= 0.7 {
                        "safe_cut"
                    } else {
                        "needs_review"
                    }
                    .to_owned(),
                    ((*noul - 0.5).abs() * 2.0).clamp(0.0, 1.0),
                ),
                harness_rs::jev::JevAnswer::Score {
                    score, confidence, ..
                } => (
                    if *score >= 0.7 {
                        "safe_cut"
                    } else {
                        "needs_review"
                    }
                    .to_owned(),
                    confidence.clamp(0.0, 1.0),
                ),
            };
            decisions.push(JevReviewItemDecision {
                id: it.id.clone(),
                decision,
                confidence: round3(confidence),
            });
        }
    }

    JevReviewResponse {
        source: "jev".to_owned(),
        requested_model,
        returned_model: if parsed.model.trim().is_empty() {
            None
        } else {
            Some(parsed.model)
        },
        latency_ms,
        degraded_reason: None,
        decisions,
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoCutBatchRenderRequest {
    pub source_path: String,
    pub segments: Vec<RetainedSegment>,
    #[serde(default)]
    pub subtitles: Vec<AutoCutSubtitleCue>,
    #[serde(default)]
    pub subtitle_mode: Option<String>,
    pub ratios: Vec<String>,
    #[serde(default)]
    pub fps: Option<u32>,
    #[serde(default)]
    pub output_name: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoCutBatchRenderItem {
    pub ratio: String,
    pub ok: bool,
    pub result: Option<AutoCutRenderResult>,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoCutBatchRenderResult {
    pub items: Vec<AutoCutBatchRenderItem>,
    pub succeeded: usize,
    pub failed: usize,
}

/// P1：多画幅一键批量派生（如 16:9 / 9:16 / 1:1），单项容错隔离且逐一执行 ffprobe 核验。
pub fn batch_render_autocut(
    data: &UserData,
    req: &AutoCutBatchRenderRequest,
) -> Result<AutoCutBatchRenderResult, String> {
    let mut unique_ratios: Vec<String> = Vec::new();
    for raw in &req.ratios {
        let norm = raw.trim().to_owned();
        if !matches!(norm.as_str(), "source" | "16:9" | "9:16" | "1:1") {
            return Err(format!(
                "不支持的导出画幅：{norm}（仅支持 source / 16:9 / 9:16 / 1:1）"
            ));
        }
        if !unique_ratios.contains(&norm) {
            unique_ratios.push(norm);
        }
    }
    if unique_ratios.is_empty() {
        return Err("请至少选择一个导出画幅".to_owned());
    }
    let base_stem = sanitize_output_stem(req.output_name.as_deref());
    let mut items = Vec::with_capacity(unique_ratios.len());
    let mut succeeded = 0usize;
    let mut failed = 0usize;

    for ratio in unique_ratios {
        let suffix = ratio.replace(':', "x");
        let single_req = AutoCutRenderRequest {
            source_path: req.source_path.clone(),
            segments: req.segments.clone(),
            subtitles: req.subtitles.clone(),
            subtitle_mode: req.subtitle_mode.clone(),
            ratio: Some(ratio.clone()),
            fps: req.fps,
            output_name: Some(format!("{base_stem}_{suffix}")),
        };
        match render_autocut(data, &single_req, None) {
            Ok(result) => {
                succeeded += 1;
                items.push(AutoCutBatchRenderItem {
                    ratio,
                    ok: true,
                    result: Some(result),
                    error: None,
                });
            }
            Err(err) => {
                failed += 1;
                items.push(AutoCutBatchRenderItem {
                    ratio,
                    ok: false,
                    result: None,
                    error: Some(err),
                });
            }
        }
    }

    Ok(AutoCutBatchRenderResult {
        items,
        succeeded,
        failed,
    })
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineExportRequest {
    pub source_path: String,
    #[serde(default)]
    pub title: String,
    /// "otio" | "premiere_xml"
    pub format: String,
    pub segments: Vec<RetainedSegment>,
    #[serde(default)]
    pub scene_cuts: Vec<f64>,
    #[serde(default)]
    pub subtitles: Vec<AutoCutSubtitleCue>,
    #[serde(default)]
    pub fps: Option<f64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineExportResult {
    pub path: String,
    pub format: String,
    pub clip_count: usize,
    pub marker_count: usize,
    pub duration_sec: f64,
    pub fps: f64,
    pub limitations: Vec<String>,
}

fn xml_escape(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

fn file_path_to_uri(path: &Path, include_localhost: bool) -> String {
    let normalized = path.to_string_lossy().replace('\\', "/");
    let mut encoded = String::with_capacity(normalized.len() + 16);
    for byte in normalized.as_bytes() {
        let ch = *byte as char;
        if ch.is_ascii_alphanumeric() || matches!(ch, '/' | ':' | '-' | '_' | '.' | '~') {
            encoded.push(ch);
        } else {
            encoded.push_str(&format!("%{:02X}", byte));
        }
    }
    let trimmed = encoded.trim_start_matches('/');
    if include_localhost {
        format!("file://localhost/{trimmed}")
    } else {
        format!("file:///{trimmed}")
    }
}

fn rational_time_json(value: f64, rate: f64) -> Value {
    serde_json::json!({
        "OTIO_SCHEMA": "RationalTime.1",
        "rate": rate,
        "value": value
    })
}

fn time_range_json(start_val: f64, dur_val: f64, rate: f64) -> Value {
    serde_json::json!({
        "OTIO_SCHEMA": "TimeRange.1",
        "start_time": rational_time_json(start_val, rate),
        "duration": rational_time_json(dur_val, rate)
    })
}

/// 构造符合 OpenTimelineIO 规范（Timeline.1 / Stack.1 / Track.1 / Clip.2 / Marker.2）的 JSON 文档。
pub(crate) fn build_otio_json(
    title: &str,
    probe: &MediaProbeResult,
    segments: &[RetainedSegment],
    scene_cuts: &[f64],
    subtitles: &[AutoCutSubtitleCue],
    fps: f64,
) -> (Value, usize) {
    let safe_fps = if fps.is_finite() && fps >= 1.0 && fps <= 240.0 {
        round3(fps)
    } else {
        30.0
    };
    let total_src_frames = (probe.duration_sec * safe_fps).round().max(1.0);
    let media_uri = file_path_to_uri(Path::new(&probe.path), false);
    let mut marker_count = 0usize;

    let make_media_ref = || {
        serde_json::json!({
            "OTIO_SCHEMA": "ExternalReference.1",
            "available_range": time_range_json(0.0, total_src_frames, safe_fps),
            "metadata": {},
            "name": probe.file_name,
            "target_url": media_uri
        })
    };

    let mut video_clips: Vec<Value> = Vec::with_capacity(segments.len());
    let mut audio_clips: Vec<Value> = Vec::with_capacity(segments.len());

    for (idx, seg) in segments.iter().enumerate() {
        let start_frame = (seg.start * safe_fps).round().max(0.0);
        let dur_frames = ((seg.end - seg.start) * safe_fps).round().max(1.0);
        let mut clip_markers: Vec<Value> = Vec::new();

        for &cut in scene_cuts {
            if cut > seg.start + 0.02 && cut < seg.end - 0.02 {
                let cut_frame = (cut * safe_fps).round();
                marker_count += 1;
                clip_markers.push(serde_json::json!({
                    "OTIO_SCHEMA": "Marker.2",
                    "color": "ORANGE",
                    "marked_range": time_range_json(cut_frame, 0.0, safe_fps),
                    "metadata": { "source": "ffmpeg_scene_detect" },
                    "name": format!("Scene Cut {:.2}s", cut)
                }));
            }
        }
        for cue in subtitles {
            if cue.start >= seg.start - 0.02 && cue.start < seg.end - 0.02 {
                let cue_frame = (cue.start * safe_fps).round();
                let cue_dur = ((cue.end.min(seg.end) - cue.start).max(0.0) * safe_fps).round();
                let label = match cue
                    .speaker
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    Some(sp) => format!("[{sp}] {}", cue.text.chars().take(48).collect::<String>()),
                    None => cue.text.chars().take(48).collect::<String>(),
                };
                marker_count += 1;
                clip_markers.push(serde_json::json!({
                    "OTIO_SCHEMA": "Marker.2",
                    "color": "CYAN",
                    "marked_range": time_range_json(cue_frame, cue_dur, safe_fps),
                    "metadata": {
                        "speaker": cue.speaker.clone().unwrap_or_default(),
                        "text": cue.text
                    },
                    "name": label
                }));
            }
        }

        let clip_name = if seg.label.trim().is_empty() {
            format!("Clip {}", idx + 1)
        } else {
            seg.label.clone()
        };
        let range = time_range_json(start_frame, dur_frames, safe_fps);

        video_clips.push(serde_json::json!({
            "OTIO_SCHEMA": "Clip.2",
            "active_media_reference_key": "DEFAULT_MEDIA",
            "effects": [],
            "markers": clip_markers,
            "media_references": { "DEFAULT_MEDIA": make_media_ref() },
            "metadata": { "segmentId": seg.id },
            "name": clip_name,
            "source_range": range
        }));

        if probe.has_audio {
            audio_clips.push(serde_json::json!({
                "OTIO_SCHEMA": "Clip.2",
                "active_media_reference_key": "DEFAULT_MEDIA",
                "effects": [],
                "markers": [],
                "media_references": { "DEFAULT_MEDIA": make_media_ref() },
                "metadata": { "segmentId": seg.id },
                "name": clip_name,
                "source_range": range
            }));
        }
    }

    let mut tracks: Vec<Value> = vec![serde_json::json!({
        "OTIO_SCHEMA": "Track.1",
        "children": video_clips,
        "effects": [],
        "kind": "Video",
        "markers": [],
        "metadata": {},
        "name": "V1"
    })];
    if probe.has_audio {
        tracks.push(serde_json::json!({
            "OTIO_SCHEMA": "Track.1",
            "children": audio_clips,
            "effects": [],
            "kind": "Audio",
            "markers": [],
            "metadata": {},
            "name": "A1"
        }));
    }

    let doc = serde_json::json!({
        "OTIO_SCHEMA": "Timeline.1",
        "global_start_time": rational_time_json(0.0, safe_fps),
        "metadata": {
            "yuncai": {
                "generator": "yuncai-autocut",
                "sourceFingerprint": probe.fingerprint,
                "nonDestructive": true
            }
        },
        "name": title,
        "tracks": {
            "OTIO_SCHEMA": "Stack.1",
            "children": tracks,
            "effects": [],
            "markers": [],
            "metadata": {},
            "name": "tracks"
        }
    });
    (doc, marker_count)
}

/// 构造符合 Adobe Premiere Pro / Final Cut Pro 7 XML（XMEML version 5）规范的工程文件。
/// 严格遵循 0-based `<start>`/`<in>` 与 1-based non-inclusive `<end>`/`<out>` 帧边界约定。
pub(crate) fn build_premiere_xmeml_v5(
    title: &str,
    probe: &MediaProbeResult,
    segments: &[RetainedSegment],
    scene_cuts: &[f64],
    subtitles: &[AutoCutSubtitleCue],
    fps: f64,
) -> (String, usize) {
    let safe_fps = if fps.is_finite() && fps >= 1.0 && fps <= 240.0 {
        fps
    } else {
        30.0
    };
    let timebase = safe_fps.round().max(1.0) as u32;
    let is_ntsc = ((safe_fps - 23.976).abs() < 0.05)
        || ((safe_fps - 29.97).abs() < 0.05)
        || ((safe_fps - 59.94).abs() < 0.05);
    let ntsc_str = if is_ntsc { "TRUE" } else { "FALSE" };
    let width = probe.width.unwrap_or(1920);
    let height = probe.height.unwrap_or(1080);
    let sample_rate = probe.audio_sample_rate.unwrap_or(48_000);
    let audio_channels = probe.audio_channels.unwrap_or(2).clamp(1, 8);
    let total_src_frames = (probe.duration_sec * safe_fps).round().max(1.0) as u64;
    let path_url = file_path_to_uri(Path::new(&probe.path), true);

    struct MappedClip {
        idx: usize,
        name: String,
        tl_start: u64,
        tl_end: u64,
        src_in: u64,
        src_out: u64,
        seg_start: f64,
        seg_end: f64,
    }

    let mut mapped_clips = Vec::with_capacity(segments.len());
    let mut cursor: u64 = 0;
    for (idx, seg) in segments.iter().enumerate() {
        let src_in = (seg.start * safe_fps).round().max(0.0) as u64;
        let dur_frames = ((seg.end - seg.start) * safe_fps).round().max(1.0) as u64;
        let src_out = (src_in + dur_frames).min(total_src_frames.max(src_in + 1));
        let eff_dur = src_out.saturating_sub(src_in).max(1);
        let tl_start = cursor;
        let tl_end = cursor + eff_dur;
        cursor = tl_end;
        mapped_clips.push(MappedClip {
            idx: idx + 1,
            name: if seg.label.trim().is_empty() {
                format!("Clip {}", idx + 1)
            } else {
                seg.label.clone()
            },
            tl_start,
            tl_end,
            src_in,
            src_out: src_in + eff_dur,
            seg_start: seg.start,
            seg_end: seg.end,
        });
    }

    let mut xml = String::with_capacity(4096);
    xml.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
    xml.push_str("<!DOCTYPE xmeml>\n");
    xml.push_str("<xmeml version=\"5\">\n");
    xml.push_str("  <sequence id=\"seq-1\">\n");
    xml.push_str(&format!("    <name>{}</name>\n", xml_escape(title)));
    xml.push_str(&format!("    <duration>{cursor}</duration>\n"));
    xml.push_str("    <rate>\n");
    xml.push_str(&format!("      <timebase>{timebase}</timebase>\n"));
    xml.push_str(&format!("      <ntsc>{ntsc_str}</ntsc>\n"));
    xml.push_str("    </rate>\n");
    xml.push_str("    <timecode>\n");
    xml.push_str(&format!(
        "      <rate><timebase>{timebase}</timebase><ntsc>{ntsc_str}</ntsc></rate>\n"
    ));
    xml.push_str("      <string>00:00:00:00</string>\n");
    xml.push_str("      <frame>0</frame>\n");
    xml.push_str("      <displayformat>NDF</displayformat>\n");
    xml.push_str("    </timecode>\n");
    xml.push_str("    <media>\n");
    xml.push_str("      <video>\n");
    xml.push_str("        <format>\n");
    xml.push_str("          <samplecharacteristics>\n");
    xml.push_str(&format!(
        "            <rate><timebase>{timebase}</timebase><ntsc>{ntsc_str}</ntsc></rate>\n"
    ));
    xml.push_str(&format!("            <width>{width}</width>\n"));
    xml.push_str(&format!("            <height>{height}</height>\n"));
    xml.push_str("            <pixelaspectratio>square</pixelaspectratio>\n");
    xml.push_str("          </samplecharacteristics>\n");
    xml.push_str("        </format>\n");
    xml.push_str("        <track>\n");

    let mut file_defined = false;
    for clip in &mapped_clips {
        xml.push_str(&format!(
            "          <clipitem id=\"clip-v-{}\">\n",
            clip.idx
        ));
        xml.push_str(&format!(
            "            <name>{}</name>\n",
            xml_escape(&clip.name)
        ));
        xml.push_str("            <enabled>TRUE</enabled>\n");
        xml.push_str(&format!(
            "            <duration>{total_src_frames}</duration>\n"
        ));
        xml.push_str(&format!(
            "            <rate><timebase>{timebase}</timebase><ntsc>{ntsc_str}</ntsc></rate>\n"
        ));
        xml.push_str(&format!("            <start>{}</start>\n", clip.tl_start));
        xml.push_str(&format!("            <end>{}</end>\n", clip.tl_end));
        xml.push_str(&format!("            <in>{}</in>\n", clip.src_in));
        xml.push_str(&format!("            <out>{}</out>\n", clip.src_out));
        if !file_defined {
            file_defined = true;
            xml.push_str("            <file id=\"file-1\">\n");
            xml.push_str(&format!(
                "              <name>{}</name>\n",
                xml_escape(&probe.file_name)
            ));
            xml.push_str(&format!(
                "              <pathurl>{}</pathurl>\n",
                xml_escape(&path_url)
            ));
            xml.push_str(&format!(
                "              <rate><timebase>{timebase}</timebase><ntsc>{ntsc_str}</ntsc></rate>\n"
            ));
            xml.push_str(&format!(
                "              <duration>{total_src_frames}</duration>\n"
            ));
            xml.push_str("              <media>\n");
            xml.push_str("                <video><samplecharacteristics>");
            xml.push_str(&format!("<width>{width}</width><height>{height}</height>"));
            xml.push_str("</samplecharacteristics></video>\n");
            if probe.has_audio {
                xml.push_str("                <audio><samplecharacteristics>");
                xml.push_str(&format!(
                    "<depth>16</depth><samplerate>{sample_rate}</samplerate></samplecharacteristics><channelcount>{audio_channels}</channelcount></audio>\n"
                ));
            }
            xml.push_str("              </media>\n");
            xml.push_str("            </file>\n");
        } else {
            xml.push_str("            <file id=\"file-1\"/>\n");
        }
        xml.push_str("          </clipitem>\n");
    }

    xml.push_str("        </track>\n");
    xml.push_str("      </video>\n");

    if probe.has_audio {
        xml.push_str("      <audio>\n");
        xml.push_str("        <format>\n");
        xml.push_str(&format!(
            "          <samplecharacteristics><depth>16</depth><samplerate>{sample_rate}</samplerate></samplecharacteristics>\n"
        ));
        xml.push_str("        </format>\n");
        xml.push_str("        <track>\n");
        for clip in &mapped_clips {
            xml.push_str(&format!(
                "          <clipitem id=\"clip-a-{}\">\n",
                clip.idx
            ));
            xml.push_str(&format!(
                "            <name>{}</name>\n",
                xml_escape(&clip.name)
            ));
            xml.push_str("            <enabled>TRUE</enabled>\n");
            xml.push_str(&format!(
                "            <duration>{total_src_frames}</duration>\n"
            ));
            xml.push_str(&format!(
                "            <rate><timebase>{timebase}</timebase><ntsc>{ntsc_str}</ntsc></rate>\n"
            ));
            xml.push_str(&format!("            <start>{}</start>\n", clip.tl_start));
            xml.push_str(&format!("            <end>{}</end>\n", clip.tl_end));
            xml.push_str(&format!("            <in>{}</in>\n", clip.src_in));
            xml.push_str(&format!("            <out>{}</out>\n", clip.src_out));
            xml.push_str("            <file id=\"file-1\"/>\n");
            xml.push_str("            <sourcetrack><mediatype>audio</mediatype><trackindex>1</trackindex></sourcetrack>\n");
            xml.push_str("          </clipitem>\n");
        }
        xml.push_str("        </track>\n");
        xml.push_str("      </audio>\n");
    }

    xml.push_str("    </media>\n");

    let mut marker_count = 0usize;
    for clip in &mapped_clips {
        for &cut in scene_cuts {
            if cut > clip.seg_start + 0.02 && cut < clip.seg_end - 0.02 {
                let offset_frames = ((cut - clip.seg_start) * safe_fps).round() as u64;
                let tl_frame = clip.tl_start + offset_frames;
                marker_count += 1;
                xml.push_str("    <marker>\n");
                xml.push_str(&format!("      <name>Scene Cut {:.2}s</name>\n", cut));
                xml.push_str("      <comment>Detected by Yuncai Auto-Cut</comment>\n");
                xml.push_str(&format!("      <in>{tl_frame}</in>\n"));
                xml.push_str("      <out>-1</out>\n");
                xml.push_str("    </marker>\n");
            }
        }
        for cue in subtitles {
            if cue.start >= clip.seg_start - 0.02 && cue.start < clip.seg_end - 0.02 {
                let offset_frames =
                    ((cue.start.max(clip.seg_start) - clip.seg_start) * safe_fps).round() as u64;
                let tl_frame = clip.tl_start + offset_frames;
                let name = match cue
                    .speaker
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    Some(sp) => format!("[{sp}] {}", cue.text.chars().take(36).collect::<String>()),
                    None => cue.text.chars().take(36).collect::<String>(),
                };
                marker_count += 1;
                xml.push_str("    <marker>\n");
                xml.push_str(&format!("      <name>{}</name>\n", xml_escape(&name)));
                xml.push_str(&format!(
                    "      <comment>{}</comment>\n",
                    xml_escape(&cue.text)
                ));
                xml.push_str(&format!("      <in>{tl_frame}</in>\n"));
                xml.push_str("      <out>-1</out>\n");
                xml.push_str("    </marker>\n");
            }
        }
    }

    xml.push_str("  </sequence>\n");
    xml.push_str("</xmeml>\n");
    (xml, marker_count)
}

/// P2：导出标准剪辑交换工程（OpenTimelineIO `.otio` 或 Premiere Pro / FCP7 XMEML v5 `.xml`）。
pub fn export_timeline_nle(
    data: &UserData,
    req: &TimelineExportRequest,
) -> Result<TimelineExportResult, String> {
    let format = req.format.trim().to_ascii_lowercase();
    if !matches!(format.as_str(), "otio" | "premiere_xml") {
        return Err("不支持的工程导出格式：仅支持 otio 或 premiere_xml".to_owned());
    }
    if req.segments.is_empty() {
        return Err("时间线为空，至少需要 1 个保留片段才能导出剪辑工程".to_owned());
    }
    let source = Path::new(req.source_path.trim());
    let probe = probe_media(source)?;
    let fps = req
        .fps
        .or(probe.fps)
        .or(probe.avg_fps)
        .unwrap_or(30.0)
        .clamp(12.0, 120.0);
    let title = if req.title.trim().is_empty() {
        probe.file_name.clone()
    } else {
        req.title.trim().to_owned()
    };

    let mut clean_segments: Vec<RetainedSegment> = Vec::with_capacity(req.segments.len());
    let mut total_dur = 0.0f64;
    for seg in &req.segments {
        let s = seg.start.clamp(0.0, probe.duration_sec);
        let e = seg.end.clamp(0.0, probe.duration_sec);
        if e > s + MIN_SEGMENT_SECONDS {
            total_dur += e - s;
            clean_segments.push(RetainedSegment {
                id: seg.id.clone(),
                start: round3(s),
                end: round3(e),
                label: seg.label.clone(),
            });
        }
    }
    if clean_segments.is_empty() {
        return Err("有效保留片段为空，无法导出工程".to_owned());
    }

    let exports_dir = data.root().join("exports");
    std::fs::create_dir_all(&exports_dir).map_err(|e| format!("创建工程导出目录失败：{e}"))?;
    let stem = sanitize_output_stem(Some(&title));
    let uid = &uuid::Uuid::new_v4().simple().to_string()[..6];

    let (out_path, content, marker_count, limitations) = if format == "otio" {
        let (doc, markers) = build_otio_json(
            &title,
            &probe,
            &clean_segments,
            &req.scene_cuts,
            &req.subtitles,
            fps,
        );
        let text = serde_json::to_string_pretty(&doc)
            .map_err(|e| format!("序列化 OpenTimelineIO JSON 失败：{e}"))?;
        let p = exports_dir.join(format!("{stem}-{uid}.otio"));
        (
            p,
            text,
            markers,
            vec![
                "导出包含主轨道剪辑区间、外部媒体路径引用及镜头/台词标记，不含原素材拷贝。".to_owned(),
                "专业软件专有转场与调色效果需在目标剪辑软件（DaVinci Resolve / Premiere / Kdenlive 等）中继续精修。".to_owned(),
            ],
        )
    } else {
        let (xml, markers) = build_premiere_xmeml_v5(
            &title,
            &probe,
            &clean_segments,
            &req.scene_cuts,
            &req.subtitles,
            fps,
        );
        let p = exports_dir.join(format!("{stem}-{uid}.xml"));
        (
            p,
            xml,
            markers,
            vec![
                "采用 Final Cut Pro 7 / Adobe Premiere Pro XMEML v5 规范（兼容 Premiere Pro、DaVinci Resolve 等）。".to_owned(),
                "工程通过本地绝对路径引用原视频，若移动原素材请在剪辑软件中重新链接媒体；字幕已作为序列标记附带。".to_owned(),
            ],
        )
    };

    crate::write_text_atomic(&out_path, &content)
        .map_err(|e| format!("写入剪辑交换工程失败：{e}"))?;

    Ok(TimelineExportResult {
        path: out_path.to_string_lossy().to_string(),
        format,
        clip_count: clean_segments.len(),
        marker_count,
        duration_sec: round3(total_dur),
        fps: round3(fps),
        limitations,
    })
}

#[tauri::command]
pub async fn autocut_batch_render(
    state: tauri::State<'_, crate::AppState>,
    request: AutoCutBatchRenderRequest,
) -> Result<AutoCutBatchRenderResult, String> {
    let data = state.user_data().clone();
    tauri::async_runtime::spawn_blocking(move || batch_render_autocut(&data, &request))
        .await
        .map_err(|e| format!("多画幅批量导出线程失败：{e}"))?
}

#[tauri::command]
pub async fn autocut_export_timeline(
    state: tauri::State<'_, crate::AppState>,
    request: TimelineExportRequest,
) -> Result<TimelineExportResult, String> {
    let data = state.user_data().clone();
    tauri::async_runtime::spawn_blocking(move || export_timeline_nle(&data, &request))
        .await
        .map_err(|e| format!("剪辑工程导出线程失败：{e}"))?
}

#[tauri::command]
pub fn autocut_capabilities(state: tauri::State<'_, crate::AppState>) -> AutoCutCapabilities {
    capabilities(state.data_root())
}

#[tauri::command]
pub async fn autocut_probe_media(
    app: tauri::AppHandle,
    path: String,
) -> Result<MediaProbeResult, String> {
    let probe_path = path.clone();
    let result = tauri::async_runtime::spawn_blocking(move || probe_media(Path::new(&probe_path)))
        .await
        .map_err(|e| format!("预检线程失败：{e}"))??;
    #[cfg(feature = "protocol-asset")]
    if result.has_video || result.has_audio {
        use tauri::Manager;
        let _ = app
            .asset_protocol_scope()
            .allow_file(Path::new(&result.path));
    }
    Ok(result)
}

#[tauri::command]
pub async fn autocut_analyze(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    request: AnalyzeRequest,
) -> Result<AnalyzeResponse, String> {
    let root = state.data_root().to_path_buf();
    let result = tauri::async_runtime::spawn_blocking(move || analyze_media(&root, &request))
        .await
        .map_err(|e| format!("分析线程失败：{e}"))??;
    #[cfg(feature = "protocol-asset")]
    if result.probe.has_video || result.probe.has_audio {
        use tauri::Manager;
        let _ = app
            .asset_protocol_scope()
            .allow_file(Path::new(&result.probe.path));
    }
    Ok(result)
}

#[tauri::command]
pub async fn autocut_render(
    state: tauri::State<'_, crate::AppState>,
    request: AutoCutRenderRequest,
    render_id: Option<String>,
) -> Result<AutoCutRenderResult, String> {
    let data = state.user_data().clone();
    tauri::async_runtime::spawn_blocking(move || {
        render_autocut(&data, &request, render_id.as_deref())
    })
    .await
    .map_err(|e| format!("导出线程失败：{e}"))?
}

#[tauri::command]
pub async fn autocut_transcribe(
    state: tauri::State<'_, crate::AppState>,
    source_path: String,
) -> Result<AutoCutTranscribeResponse, String> {
    let root = state.data_root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || transcribe_media(&root, &source_path))
        .await
        .map_err(|e| format!("语音转写线程失败：{e}"))?
}

#[tauri::command]
pub async fn autocut_jev_review(
    state: tauri::State<'_, crate::AppState>,
    request: JevReviewRequest,
) -> Result<JevReviewResponse, String> {
    let root = state.data_root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || jev_review_suggestions(&root, &request))
        .await
        .map_err(|e| format!("JEV 复核线程失败：{e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_silencedetect_intervals_including_trailing_silence() {
        let stderr = "\
[silencedetect @ 0x1] silence_start: 1.250
[silencedetect @ 0x1] silence_end: 2.850 | silence_duration: 1.600
[silencedetect @ 0x1] silence_start: 6.400
";
        let list = parse_silencedetect_stderr(stderr, 8.0);
        assert_eq!(list.len(), 2);
        assert!((list[0].start - 1.25).abs() < 1e-6);
        assert!((list[0].end - 2.85).abs() < 1e-6);
        assert!((list[0].duration - 1.6).abs() < 1e-6);
        assert!((list[1].start - 6.4).abs() < 1e-6);
        assert!((list[1].end - 8.0).abs() < 1e-6);
    }

    #[test]
    fn builds_non_overlapping_retained_segments() {
        let segs = build_retained_segments(10.0, &[(2.0, 4.0), (3.9, 5.0), (8.0, 9.0)]);
        assert_eq!(segs.len(), 3);
        assert_eq!((segs[0].start, segs[0].end), (0.0, 2.0));
        assert_eq!((segs[1].start, segs[1].end), (5.0, 8.0));
        assert_eq!((segs[2].start, segs[2].end), (9.0, 10.0));
    }

    #[test]
    fn parses_ffprobe_json_and_detects_vfr_and_missing_audio() {
        let json = r#"{
            "format": { "duration": "12.500", "format_name": "mov,mp4" },
            "streams": [
                {
                    "codec_type": "video",
                    "codec_name": "h264",
                    "width": 1280,
                    "height": 720,
                    "r_frame_rate": "30/1",
                    "avg_frame_rate": "24/1",
                    "tags": { "rotate": "90" }
                }
            ]
        }"#;
        let p = parse_ffprobe_json(Path::new("demo.mp4"), 1024, "fp1".to_owned(), json).unwrap();
        assert!(p.has_video);
        assert!(!p.has_audio);
        assert!(p.is_vfr);
        assert_eq!(p.rotation_deg, 90);
        assert!(p.warnings.iter().any(|w| w.code == "NO_AUDIO_STREAM"));
        assert!(p.warnings.iter().any(|w| w.code == "VARIABLE_FRAME_RATE"));
        assert!(p.warnings.iter().any(|w| w.code == "ROTATION_METADATA"));
    }

    #[test]
    fn builds_valid_trim_and_concat_filter_graph() {
        let segs = vec![
            RetainedSegment {
                id: "1".into(),
                start: 0.0,
                end: 2.0,
                label: "A".into(),
            },
            RetainedSegment {
                id: "2".into(),
                start: 4.0,
                end: 6.0,
                label: "B".into(),
            },
        ];
        let (graph, v, a) = build_autocut_filter_graph(&segs, true, Some((1280, 720)), None, 720);
        assert!(graph.contains("trim=start=0.000:end=2.000"));
        assert!(graph.contains("atrim=start=4.000:end=6.000"));
        assert!(graph.contains("concat=n=2:v=1:a=1[vcat][acat]"));
        assert_eq!(v, "[vscaled]");
        assert_eq!(a.as_deref(), Some("[acat]"));
    }

    #[test]
    fn end_to_end_probe_analyze_cache_invalidation_and_render_with_real_ffmpeg() {
        let Ok(ffmpeg) = ffmpeg_path() else {
            return;
        };
        if ffprobe_path().is_err() {
            return;
        }
        let dir =
            std::env::temp_dir().join(format!("yc-autocut-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("sample.mp4");

        // 合成 6 秒测试视频：0-2s 440Hz 声音 + 蓝屏；2-4s 静音 + 红屏；4-6s 660Hz 声音 + 绿屏
        let status = Command::new(&ffmpeg)
            .args([
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=blue:s=320x240:d=2:r=24",
                "-f",
                "lavfi",
                "-i",
                "color=c=red:s=320x240:d=2:r=24",
                "-f",
                "lavfi",
                "-i",
                "color=c=green:s=320x240:d=2:r=24",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=2",
                "-f",
                "lavfi",
                "-i",
                "anullsrc=r=44100:cl=stereo:d=2",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=660:duration=2",
                "-filter_complex",
                "[0:v][3:a][1:v][4:a][2:v][5:a]concat=n=3:v=1:a=1[v][a]",
                "-map",
                "[v]",
                "-map",
                "[a]",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                &src.to_string_lossy(),
            ])
            .status()
            .unwrap();
        assert!(status.success(), "合成测试素材失败");

        let req = AnalyzeRequest {
            source_path: src.to_string_lossy().to_string(),
            noise_db: Some(-30.0),
            min_silence_sec: Some(0.5),
            target_gap_sec: Some(0.0),
            pad_sec: Some(0.05),
            detect_scenes: Some(true),
            scene_threshold: Some(0.3),
            force_refresh: Some(false),
        };
        let first = analyze_media(&dir, &req).unwrap();
        assert!(!first.from_cache);
        assert!(first.probe.has_video && first.probe.has_audio);
        assert!(!first.silences.is_empty(), "应当检测到 2-4s 的静音区间");
        assert!(
            !first.scene_cuts.is_empty(),
            "应当检测到红/绿切换的镜头切点"
        );
        assert!(first.removed_duration_sec > 1.0, "应建议裁剪超过 1 秒静音");

        // 二次同参分析应命中指纹缓存
        let second = analyze_media(&dir, &req).unwrap();
        assert!(second.from_cache);
        assert_eq!(second.cache_key, first.cache_key);

        // 执行片段导出与 sidecar SRT 字幕，并验证 ffprobe 核验通过
        let data = UserData::at(dir.clone());
        let rendered = render_autocut(
            &data,
            &AutoCutRenderRequest {
                source_path: src.to_string_lossy().to_string(),
                segments: first.initial_segments.clone(),
                subtitles: vec![AutoCutSubtitleCue {
                    start: 0.1,
                    end: 1.5,
                    text: "第一段语音".to_owned(),
                    speaker: Some("主讲人".to_owned()),
                    words: vec![],
                }],
                subtitle_mode: Some("sidecar".to_owned()),
                ratio: Some("source".to_owned()),
                fps: Some(24),
                output_name: Some("test_cut".to_owned()),
            },
            None,
        )
        .unwrap();
        assert!(rendered.verified, "导出成片必须通过 ffprobe 核验");
        assert!(Path::new(&rendered.output_path).is_file());
        let srt_file = Path::new(rendered.subtitle_path.as_deref().unwrap());
        assert!(srt_file.is_file());
        let srt_body = std::fs::read_to_string(srt_file).unwrap();
        assert!(srt_body.contains("主讲人: 第一段语音"));
        assert!(rendered.actual_duration_sec < first.probe.duration_sec - 1.0);

        // P1 多画幅批量派生：同时生成 16:9 与 1:1 并各自通过 ffprobe 校验
        let batch = batch_render_autocut(
            &data,
            &AutoCutBatchRenderRequest {
                source_path: src.to_string_lossy().to_string(),
                segments: first.initial_segments.clone(),
                subtitles: vec![],
                subtitle_mode: Some("none".to_owned()),
                ratios: vec!["16:9".to_owned(), "1:1".to_owned()],
                fps: Some(24),
                output_name: Some("batch_demo".to_owned()),
            },
        )
        .unwrap();
        assert_eq!(batch.succeeded, 2);
        assert_eq!(batch.failed, 0);
        assert_eq!(batch.items[0].result.as_ref().unwrap().width, 1920);
        assert_eq!(batch.items[0].result.as_ref().unwrap().height, 1080);
        assert_eq!(batch.items[1].result.as_ref().unwrap().width, 1080);
        assert_eq!(batch.items[1].result.as_ref().unwrap().height, 1080);

        // P2 OpenTimelineIO (.otio) 与 Premiere Pro XMEML v5 (.xml) 工程导出校验
        let otio = export_timeline_nle(
            &data,
            &TimelineExportRequest {
                source_path: src.to_string_lossy().to_string(),
                title: "演示粗剪".to_owned(),
                format: "otio".to_owned(),
                segments: first.initial_segments.clone(),
                scene_cuts: first.scene_cuts.clone(),
                subtitles: vec![AutoCutSubtitleCue {
                    start: 0.2,
                    end: 1.4,
                    text: "测试台词".to_owned(),
                    speaker: Some("A".to_owned()),
                    words: vec![],
                }],
                fps: Some(24.0),
            },
        )
        .unwrap();
        assert!(Path::new(&otio.path).is_file());
        let otio_json: Value =
            serde_json::from_str(&std::fs::read_to_string(&otio.path).unwrap()).unwrap();
        assert_eq!(otio_json["OTIO_SCHEMA"], "Timeline.1");
        assert_eq!(otio_json["tracks"]["OTIO_SCHEMA"], "Stack.1");
        assert_eq!(otio_json["tracks"]["children"][0]["kind"], "Video");
        assert_eq!(otio_json["tracks"]["children"][1]["kind"], "Audio");

        let xml_res = export_timeline_nle(
            &data,
            &TimelineExportRequest {
                source_path: src.to_string_lossy().to_string(),
                title: "演示 & 粗剪".to_owned(),
                format: "premiere_xml".to_owned(),
                segments: first.initial_segments.clone(),
                scene_cuts: first.scene_cuts.clone(),
                subtitles: vec![AutoCutSubtitleCue {
                    start: 0.2,
                    end: 1.4,
                    text: "A & B <台词>".to_owned(),
                    speaker: Some("主讲人".to_owned()),
                    words: vec![],
                }],
                fps: Some(24.0),
            },
        )
        .unwrap();
        assert!(Path::new(&xml_res.path).is_file());
        let xml_body = std::fs::read_to_string(&xml_res.path).unwrap();
        assert!(xml_body.contains("<xmeml version=\"5\">"));
        assert!(xml_body.contains("<name>演示 &amp; 粗剪</name>"));
        assert!(xml_body.contains("A &amp; B &lt;台词&gt;"));
        assert!(xml_body.contains("<file id=\"file-1\">"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn builds_valid_otio_and_premiere_xml_with_exact_frame_boundaries() {
        let probe = MediaProbeResult {
            path: "D:/clips/interview demo.mp4".to_owned(),
            file_name: "interview demo.mp4".to_owned(),
            file_size: 4096,
            fingerprint: "fp-xyz".to_owned(),
            duration_sec: 10.0,
            format_name: "mp4".to_owned(),
            has_video: true,
            has_audio: true,
            video_codec: Some("h264".to_owned()),
            audio_codec: Some("aac".to_owned()),
            width: Some(1920),
            height: Some(1080),
            fps: Some(30.0),
            avg_fps: Some(30.0),
            is_vfr: false,
            rotation_deg: 0,
            audio_sample_rate: Some(48_000),
            audio_channels: Some(2),
            warnings: vec![],
        };
        let segs = vec![
            RetainedSegment {
                id: "seg-1".into(),
                start: 0.0,
                end: 2.0,
                label: "开场".into(),
            },
            RetainedSegment {
                id: "seg-2".into(),
                start: 4.0,
                end: 7.0,
                label: "主体".into(),
            },
        ];
        let subs = vec![AutoCutSubtitleCue {
            start: 0.5,
            end: 1.5,
            text: "欢迎收看".to_owned(),
            speaker: Some("主持人".to_owned()),
            words: vec![],
        }];

        let (otio, otio_markers) = build_otio_json("访谈", &probe, &segs, &[5.0], &subs, 30.0);
        assert_eq!(otio["OTIO_SCHEMA"], "Timeline.1");
        assert_eq!(
            otio["tracks"]["children"][0]["children"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        assert_eq!(otio_markers, 2);
        assert_eq!(
            otio["tracks"]["children"][0]["children"][0]["media_references"]["DEFAULT_MEDIA"]["target_url"],
            "file:///D:/clips/interview%20demo.mp4"
        );

        let (xml, xml_markers) =
            build_premiere_xmeml_v5("访谈", &probe, &segs, &[5.0], &subs, 30.0);
        assert_eq!(xml_markers, 2);
        // 第 1 段 0..2s @30fps => start=0, end=60, in=0, out=60
        assert!(xml.contains("<start>0</start>\n            <end>60</end>\n            <in>0</in>\n            <out>60</out>"));
        // 第 2 段 4..7s @30fps => start=60, end=150, in=120, out=210
        assert!(xml.contains("<start>60</start>\n            <end>150</end>\n            <in>120</in>\n            <out>210</out>"));
        assert!(xml.contains("<duration>150</duration>"));
        assert!(xml.contains("<file id=\"file-1\"/>"));
    }

    #[test]
    fn jev_review_degrades_cleanly_to_fallback_when_disabled() {
        let dir = std::env::temp_dir().join(format!("yc-ac-jev-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let res = jev_review_suggestions(
            &dir,
            &JevReviewRequest {
                items: vec![JevReviewItemInput {
                    id: "sil-1".into(),
                    kind: "remove_silence".into(),
                    start: 1.0,
                    end: 2.2,
                    reason: "1.2s silence".into(),
                    nearby_text: String::new(),
                }],
            },
        );
        assert_eq!(res.source, "fallback");
        assert!(res.degraded_reason.is_some());
        assert!(res.decisions.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
