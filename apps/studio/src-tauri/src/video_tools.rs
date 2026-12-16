//! 本地视频合成（标题卡式 slideshow）：图片序列 + 缓慢推拉 + 淡入淡出 + 配乐 → mp4。
//!
//! 为什么是「本地合成」而不是「AI 文生视频」：
//! - 当前没有接任何视频模型（模型中心只有类型登记），接了就按条计费；
//! - 本机已装 ffmpeg，本地合成 0 元、不联网，能立刻把已有图片变成可发布的片子。
//!
//! 入参全部是用户本地文件；输出落 `<dataDir>/videos/`，不覆盖任何素材。

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use yz_kernel::UserData;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoClip {
    /// 图片绝对路径
    pub path: String,
    /// 每张停留秒数（1–15）
    pub duration: f64,
    /// none / in / out / left / right
    pub motion: String,
    /// 烧进画面的字幕（可空）
    #[serde(default)]
    pub caption: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoPlan {
    pub clips: Vec<VideoClip>,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    /// none = 硬切；fade = 每段淡入淡出；slide / up / zoom = xfade 转场（左滑 / 上滑 / 推近）
    pub transition: String,
    /// 转场重叠时长（秒，0.1–3.0）；缺省 0.6。
    ///
    /// 只对 slide / up / zoom（xfade 重叠）有意义：它是**同一份**时长数学的唯一定义处，
    /// filter 的 xfade duration/offset、成片总时长、SRT 时间轴三处都必须读它。
    /// 硬切没有转场；淡入淡出是每段自身淡入淡出 0.35s（不重叠，总时长不缩），不受它影响。
    #[serde(default)]
    pub transition_duration: Option<f64>,
    /// 配乐（可空）；缺省 = 无配乐。助手合成不带配乐，缺省必须能反序列化。
    #[serde(default)]
    pub music: Option<String>,
    /// 配乐音量（0–1.5，1 = 原声）；缺省按 1 处理
    #[serde(default)]
    pub music_volume: Option<f64>,
    /// cover = 铺满裁切；contain = 完整显示留黑边（默认 cover）
    #[serde(default)]
    pub fit: Option<String>,
    /// 字幕预设：classic（默认 SRT 白字）| douyin（抖音安全区高亮弹出）| xhs（小红书杂志底框）| cinema（电影质感）
    #[serde(default)]
    pub subtitle_preset: Option<String>,
    /// 前 3 秒钩子标题条（非空时自动走 ASS 顶栏动效渲染）
    #[serde(default)]
    pub hook_text: Option<String>,
    /// 口播配音文件路径（可空）；与 music 同时存在时自动压低 BGM 音量混音
    #[serde(default)]
    pub voiceover: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoResult {
    pub path: String,
    pub width: u32,
    pub height: u32,
    pub duration: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoEntry {
    pub path: String,
    pub name: String,
    pub size: u64,
    /// 修改时间（Unix 毫秒）；拿不到时为 0
    pub modified_ms: u64,
}

/// 列出 `<dataDir>/videos/` 下的 mp4（新的在前，最多 30 条）。
pub fn list_videos_in(dir: &Path) -> Vec<VideoEntry> {
    let mut entries = Vec::new();
    let Ok(read) = std::fs::read_dir(dir) else {
        return entries;
    };
    for item in read.flatten() {
        let path = item.path();
        let is_mp4 = path
            .extension()
            .and_then(|value| value.to_str())
            .is_some_and(|value| value.eq_ignore_ascii_case("mp4"));
        if !is_mp4 {
            continue;
        }
        let Ok(meta) = item.metadata() else {
            continue;
        };
        let modified_ms = meta
            .modified()
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis() as u64)
            .unwrap_or(0);
        entries.push(VideoEntry {
            path: path.to_string_lossy().to_string(),
            name: item.file_name().to_string_lossy().to_string(),
            size: meta.len(),
            modified_ms,
        });
    }
    entries.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms));
    entries.truncate(30);
    entries
}

pub fn list_videos(data: &UserData) -> Vec<VideoEntry> {
    list_videos_in(&data.root().join("videos"))
}

const MAX_CLIPS: usize = 50;
/// 成片总时长上限（秒）：50 段 × 15 秒 = 750 秒，渲染时间和临时文件都吃不消（P2-12）。
const MAX_TOTAL_SECONDS: f64 = 180.0;
/// 单次渲染超时：ffmpeg 卡住时不能无限等，超时就杀掉并清半成品（P2-12）。
const RENDER_TIMEOUT: Duration = Duration::from_secs(600);
const MAX_EDGE: u32 = 1920;
const FADE_SECONDS: f64 = 0.35;
/// xfade 类转场的默认重叠时长（xfade duration）；用户在界面上可改，见 `transition_seconds`
const XFADE_SECONDS: f64 = 0.6;
/// 转场重叠时长允许范围（秒）
const TRANSITION_MIN: f64 = 0.1;
const TRANSITION_MAX: f64 = 3.0;
/// 配乐收尾淡出（秒）：不让音乐在成片末尾被硬切
const MUSIC_FADE_SECONDS: f64 = 1.2;

/// 转场名 → ffmpeg `xfade` 的 transition 名；硬切与淡入淡出不走 xfade。
fn xfade_name(transition: &str) -> Option<&'static str> {
    match transition {
        "slide" => Some("slideleft"),
        "up" => Some("slideup"),
        "zoom" => Some("zoomin"),
        "flash" => Some("fadewhite"),
        "wipe" => Some("wipeleft"),
        "dissolve" => Some("dissolve"),
        _ => None,
    }
}

fn uses_ass_subtitles(plan: &VideoPlan) -> bool {
    let preset = plan.subtitle_preset.as_deref().unwrap_or("classic").trim();
    let has_hook = plan
        .hook_text
        .as_deref()
        .map(str::trim)
        .is_some_and(|s| !s.is_empty());
    has_hook || matches!(preset, "douyin" | "xhs" | "cinema")
}

/// 至少两段才谈得上转场。
fn uses_xfade(plan: &VideoPlan) -> bool {
    xfade_name(&plan.transition).is_some() && plan.clips.len() > 1
}

/// 转场重叠时长（秒）：用户设了就照用，没设就是 0.6。
///
/// 这是转场时长的**唯一**来源 —— filter 的 xfade duration/offset、`output_duration`
/// 的总时长、`build_srt` 的时间轴都必须从这里取值，三处不许各写一份。
pub fn transition_seconds(plan: &VideoPlan) -> f64 {
    plan.transition_duration.unwrap_or(XFADE_SECONDS)
}

/// 成片时长：xfade 会重叠，比各段时长之和短 `转场时长 × (段数 - 1)`。
pub fn output_duration(plan: &VideoPlan) -> f64 {
    let total: f64 = plan.clips.iter().map(|clip| clip.duration).sum();
    if uses_xfade(plan) {
        (total - transition_seconds(plan) * (plan.clips.len() - 1) as f64).max(0.1)
    } else {
        total
    }
}

/// 配乐滤镜：音量 + 收尾淡出。
pub fn audio_filter(volume: f64, fade_start: f64) -> String {
    format!("volume={volume:.2},afade=t=out:st={fade_start:.3}:d={MUSIC_FADE_SECONDS}")
}

/// 只允许操作 `<dataDir>/videos/` 下的 mp4：规范化后比较，杜绝 `..\` 绕过。
pub fn within_videos(data: &UserData, path: &str) -> Result<PathBuf, String> {
    let root = data
        .root()
        .join("videos")
        .canonicalize()
        .map_err(|error| format!("视频目录不可用：{error}"))?;
    let target = Path::new(path)
        .canonicalize()
        .map_err(|error| format!("找不到这个文件：{error}"))?;
    if !target.starts_with(&root) {
        return Err("只能操作视频目录里的成片".to_owned());
    }
    let is_mp4 = target
        .extension()
        .and_then(|value| value.to_str())
        .is_some_and(|value| value.eq_ignore_ascii_case("mp4"));
    if !is_mp4 {
        return Err("只能操作 mp4 成片".to_owned());
    }
    Ok(target)
}

fn validate(plan: &VideoPlan) -> Result<(), String> {
    if plan.clips.is_empty() {
        return Err("至少放一张图片".to_owned());
    }
    if plan.clips.len() > MAX_CLIPS {
        return Err(format!("一次最多 {MAX_CLIPS} 张图片"));
    }
    // 总量校验：单张 ≤15 秒是段级限制，50 段叠起来能到 12 分钟，
    // 渲染耗时与临时文件都会失控。这里给成片一个总时长上限。
    let total: f64 = plan.clips.iter().map(|clip| clip.duration.max(0.0)).sum();
    if total > MAX_TOTAL_SECONDS {
        return Err(format!(
            "成片总时长 {} 秒超过上限 {} 秒：减少图片数量或缩短每张停留时间",
            total.round(),
            MAX_TOTAL_SECONDS
        ));
    }
    if plan.width < 160 || plan.height < 160 || plan.width > MAX_EDGE || plan.height > MAX_EDGE {
        return Err(format!("输出尺寸要在 160–{MAX_EDGE}px 之间"));
    }
    if plan.width % 2 != 0 || plan.height % 2 != 0 {
        return Err("输出宽高必须是偶数（H.264 要求）".to_owned());
    }
    if !matches!(plan.fps, 24 | 25 | 30) {
        return Err("帧率只支持 24 / 25 / 30".to_owned());
    }
    if plan.transition != "fade"
        && plan.transition != "none"
        && xfade_name(&plan.transition).is_none()
    {
        return Err(
            "转场只支持 none / fade / slide / up / zoom / flash / wipe / dissolve".to_owned(),
        );
    }
    if let Some(preset) = &plan.subtitle_preset {
        if !matches!(
            preset.as_str(),
            "" | "classic" | "douyin" | "xhs" | "cinema"
        ) {
            return Err(format!("字幕预设不认识：{preset}"));
        }
    }
    if let Some(hook) = &plan.hook_text {
        if hook.trim().chars().count() > 60 {
            return Err("前 3 秒钩子文字不能超过 60 字".to_owned());
        }
    }
    if let Some(voiceover) = &plan.voiceover {
        if !voiceover.is_empty() && !Path::new(voiceover).is_file() {
            return Err(format!("找不到配音文件：{voiceover}"));
        }
    }
    if let Some(volume) = plan.music_volume {
        if !(0.0..=1.5).contains(&volume) {
            return Err("配乐音量要在 0–1.5 之间（1 = 原声）".to_owned());
        }
    }
    if let Some(fit) = &plan.fit {
        if fit != "cover" && fit != "contain" {
            return Err("画面适配只支持 cover / contain".to_owned());
        }
    }
    for (index, clip) in plan.clips.iter().enumerate() {
        if !(0.8..=15.0).contains(&clip.duration) {
            return Err(format!("第 {} 张的时长要在 0.8–15 秒之间", index + 1));
        }
        if !matches!(
            clip.motion.as_str(),
            "none" | "in" | "out" | "left" | "right" | "punch" | "kenburns"
        ) {
            return Err(format!(
                "第 {} 张的运镜参数不认识：{}",
                index + 1,
                clip.motion
            ));
        }
        if clip.caption.as_deref().unwrap_or("").chars().count() > 120 {
            return Err(format!("第 {} 张的字幕超过 120 字", index + 1));
        }
        if !Path::new(&clip.path).is_file() {
            return Err(format!("找不到第 {} 段素材：{}", index + 1, clip.path));
        }
    }
    if let Some(duration) = plan.transition_duration {
        if !(TRANSITION_MIN..=TRANSITION_MAX).contains(&duration) {
            return Err(format!(
                "转场时长要在 {TRANSITION_MIN}–{TRANSITION_MAX} 秒之间（现在是 {duration:.2}s）"
            ));
        }
    }
    if uses_xfade(plan) {
        // xfade 的重叠不能吃掉整段：转场时长必须比最短的那一段短，否则时间轴会倒退
        let shortest = plan
            .clips
            .iter()
            .map(|clip| clip.duration)
            .fold(f64::INFINITY, f64::min);
        if transition_seconds(plan) > shortest - 0.05 {
            return Err(format!(
                "转场时长要比最短的镜头短（最短 {shortest:.2}s，转场 {:.2}s），否则转场会吃掉整段",
                transition_seconds(plan)
            ));
        }
    }
    if let Some(music) = &plan.music {
        if !music.is_empty() && !Path::new(music).is_file() {
            return Err(format!("找不到配乐文件：{music}"));
        }
    }
    Ok(())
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

/// 根据镜头时长生成 SRT（只包含写了字幕的镜头）。时间轴与 concat/xfade 后的视频一致。
pub fn build_srt(plan: &VideoPlan) -> Option<String> {
    let mut cues: Vec<String> = Vec::new();
    let overlap = uses_xfade(plan);
    // 和 filter / output_duration 读同一份转场时长，不许在这里另写一个常数
    let overlap_seconds = transition_seconds(plan);
    let mut start = 0.0;
    for (index, clip) in plan.clips.iter().enumerate() {
        let caption = clip.caption.as_deref().unwrap_or("").trim();
        if !caption.is_empty() {
            // xfade 转场时，后一段开头和前一秒尾巴都在转场里，字幕避开重叠区
            let from = start
                + if overlap && index > 0 {
                    overlap_seconds
                } else {
                    0.10
                };
            let to = if overlap && index + 1 < plan.clips.len() {
                start + clip.duration - overlap_seconds
            } else {
                start + clip.duration - 0.10
            };
            if to > from + 0.2 {
                cues.push(format!(
                    "{}\n{} --> {}\n{}\n",
                    cues.len() + 1,
                    srt_timestamp(from),
                    srt_timestamp(to),
                    caption
                ));
            }
        }
        start += clip.duration;
        if overlap {
            start -= overlap_seconds;
        }
    }
    if cues.is_empty() {
        None
    } else {
        Some(cues.join("\n"))
    }
}

fn ass_timestamp(seconds: f64) -> String {
    let cs = (seconds.max(0.0) * 100.0).round() as u64;
    let hours = cs / 360_000;
    let mins = (cs / 6_000) % 60;
    let secs = (cs / 100) % 60;
    let centis = cs % 100;
    format!("{hours}:{mins:02}:{secs:02}.{centis:02}")
}

/// 将字幕文本转义为 ASS 内容，并把 `【关键词】` 自动高亮放大（抖音/小红书爆款常见视觉锚点）。
fn format_ass_caption(raw: &str, highlight_color_bgr: &str, base_color_bgr: &str) -> String {
    let sanitized = raw
        .replace('\\', "")
        .replace('{', "")
        .replace('}', "")
        .replace("\r\n", "\n")
        .replace('\n', "\\N");
    let mut out = String::with_capacity(sanitized.len() + 32);
    let mut chars = sanitized.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '【' {
            let mut kw = String::new();
            let mut closed = false;
            while let Some(inner) = chars.next() {
                if inner == '】' {
                    closed = true;
                    break;
                }
                kw.push(inner);
            }
            if closed && !kw.is_empty() {
                out.push_str(&format!(
                    "{{\\c&H{highlight_color_bgr}&\\fscx112\\fscy112}}{kw}{{\\c&H{base_color_bgr}&\\fscx100\\fscy100}}"
                ));
            } else {
                out.push('【');
                out.push_str(&kw);
            }
        } else {
            out.push(ch);
        }
    }
    out
}

fn cjk_half_units(s: &str) -> usize {
    s.chars()
        .filter(|&c| c != '【' && c != '】')
        .map(|c| if c.is_ascii() { 1 } else { 2 })
        .sum()
}

/// 将单镜长口播按标点与最大单行宽度拆成剪映/抖音风格的短字幕序列（每句约 8–13 个汉字），
/// 既彻底杜绝中文超屏截断，又能配合口播节奏每 2–3 秒自然滚动切句。
fn split_caption_cues(raw: &str, max_half_units: usize) -> Vec<String> {
    let cleaned = raw.replace("\r\n", "\n").replace('\n', "，");
    let mut raw_segments: Vec<String> = Vec::new();
    let mut buf = String::new();
    let mut in_bracket = false;
    for ch in cleaned.chars() {
        if ch == '【' {
            in_bracket = true;
            buf.push(ch);
            continue;
        }
        if ch == '】' {
            in_bracket = false;
            buf.push(ch);
            continue;
        }
        if !in_bracket
            && matches!(
                ch,
                '。' | '！' | '？' | '!' | '?' | '；' | ';' | '，' | ',' | '、'
            )
        {
            let trimmed = buf.trim().to_owned();
            if !trimmed.is_empty() {
                raw_segments.push(trimmed);
            }
            buf.clear();
        } else {
            buf.push(ch);
        }
    }
    let tail = buf.trim().to_owned();
    if !tail.is_empty() {
        raw_segments.push(tail);
    }
    if raw_segments.is_empty() {
        return Vec::new();
    }

    // 合并过短的相邻短句（避免闪现 2–3 个字），同时保证合并后不超过 max_half_units
    let mut merged: Vec<String> = Vec::new();
    for seg in raw_segments {
        if let Some(last) = merged.last_mut() {
            let last_u = cjk_half_units(last);
            let seg_u = cjk_half_units(&seg);
            if (last_u <= 10 || seg_u <= 8) && last_u + seg_u + 1 <= max_half_units {
                last.push(' ');
                last.push_str(&seg);
                continue;
            }
        }
        merged.push(seg);
    }

    // 对无标点的超长段按安全宽度硬切，绝不把【关键词】拦腰斩断
    let mut out: Vec<String> = Vec::new();
    for seg in merged {
        if cjk_half_units(&seg) <= max_half_units {
            out.push(seg);
            continue;
        }
        let mut cur = String::new();
        let mut cur_u = 0usize;
        let mut chars = seg.chars().peekable();
        while let Some(ch) = chars.next() {
            if ch == '【' {
                let mut token = String::from("【");
                while let Some(inner) = chars.next() {
                    token.push(inner);
                    if inner == '】' {
                        break;
                    }
                }
                let tu = cjk_half_units(&token);
                if cur_u > 0 && cur_u + tu > max_half_units {
                    out.push(cur.trim().to_owned());
                    cur.clear();
                    cur_u = 0;
                }
                cur.push_str(&token);
                cur_u += tu;
            } else {
                let cu = if ch.is_ascii() { 1 } else { 2 };
                if cur_u > 0 && cur_u + cu > max_half_units {
                    out.push(cur.trim().to_owned());
                    cur.clear();
                    cur_u = 0;
                }
                cur.push(ch);
                cur_u += cu;
            }
        }
        if !cur.trim().is_empty() {
            out.push(cur.trim().to_owned());
        }
    }
    out
}

/// 强制按中文字符宽度插入换行符（`\n` -> ASS `\N`），防止 libass `WrapStyle` 不识别无空格中文导致超屏。
fn wrap_cjk_lines(raw: &str, max_half_units: usize) -> String {
    let cues = split_caption_cues(raw, max_half_units);
    if cues.is_empty() {
        return raw.trim().to_owned();
    }
    cues.join("\n")
}

/// 生成 ASS 动态字幕（含平台安全区、粗体描边/底框、关键词高亮、弹出动效、逐句切分短字幕、自动换行钩子条）。
pub fn build_ass(plan: &VideoPlan) -> Option<String> {
    let preset = plan.subtitle_preset.as_deref().unwrap_or("douyin").trim();
    let is_portrait = plan.height > plan.width;
    let play_x = plan.width;
    let play_y = plan.height;
    let min_edge = play_x.min(play_y) as f64;
    let font_size = match preset {
        "douyin" => (min_edge * 0.052).round().clamp(24.0, 58.0) as u32,
        "xhs" => (min_edge * 0.046).round().clamp(22.0, 52.0) as u32,
        _ => (min_edge * 0.042).round().clamp(20.0, 48.0) as u32,
    };
    let hook_size = (min_edge * 0.048).round().clamp(24.0, 54.0) as u32;
    let body_max_half_units = if is_portrait { 26 } else { 40 }; // 竖屏每句最多 13 个汉字
    let hook_max_half_units = if is_portrait { 24 } else { 36 }; // 竖屏钩子每行最多 12 个汉字
    // 竖屏 9:16 时抖音/小红书底部有 20%-25% 的文案/进度条遮挡区，抬高 MarginV 保安全区
    let margin_v = match (preset, is_portrait) {
        ("douyin", true) => ((play_y as f64) * 0.22).round() as u32,
        ("xhs", true) => ((play_y as f64) * 0.16).round() as u32,
        (_, true) => ((play_y as f64) * 0.14).round() as u32,
        (_, false) => ((play_y as f64) * 0.08).round() as u32,
    };
    let hook_margin_v = if is_portrait {
        ((play_y as f64) * 0.12).round() as u32
    } else {
        ((play_y as f64) * 0.08).round() as u32
    };
    let margin_h = ((play_x as f64) * 0.09).round() as u32;

    // ASS 颜色为 BGR 顺序（&HAABBGGRR）
    let (
        primary,
        outline,
        back,
        border_style,
        outline_w,
        shadow,
        highlight_bgr,
        base_bgr,
        anim_tag,
    ) = match preset {
        "xhs" => (
            // 小红书杂志感：干净纯白细描边 + 柔阴影 + 暖杏橙关键词高亮
            "&H00FFFFFF",
            "&H6016181C",
            "&H50000000",
            1,
            2,
            3,
            "6BB8FF", // 暖琥珀金 (RGB #FFB86B -> BGR 6BB8FF)
            "FFFFFF",
            "{\\fad(120,100)\\fscx97\\fscy97\\t(0,140,\\fscx100\\fscy100)}",
        ),
        "cinema" => (
            "&H00F0F4F7",
            "&H40101216",
            "&H60000000",
            1,
            2,
            2,
            "8CE0FF",
            "F0F4F7",
            "{\\fad(150,130)}",
        ),
        _ => (
            // 抖音高质感口播：纯白加粗 + 克制深炭描边与柔影 + 暖金关键词高亮（告别廉价厚黑框）
            "&H00FFFFFF",
            "&H20121418",
            "&H70000000",
            1,
            3,
            3,
            "4CD4FF", // 暖亮金 (RGB #FFD44C -> BGR 4CD4FF)
            "FFFFFF",
            "{\\fad(80,70)\\fscx94\\fscy94\\t(0,110,\\fscx102\\fscy102)\\t(110,190,\\fscx100\\fscy100)}",
        ),
    };

    let mut events: Vec<String> = Vec::new();
    let total = output_duration(plan);

    if let Some(hook) = plan
        .hook_text
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let hook_end = total.min(2.8).max(0.6);
        let wrapped_hook = wrap_cjk_lines(hook, hook_max_half_units);
        let formatted_hook = format_ass_caption(&wrapped_hook, "FFFFFF", "00E1FF");
        events.push(format!(
            "Dialogue: 2,{},{},Hook,,0,0,0,,{{\\fscx88\\fscy88\\t(0,120,\\fscx103\\fscy103)\\t(120,210,\\fscx100\\fscy100)\\fad(60,180)}}{formatted_hook}",
            ass_timestamp(0.05),
            ass_timestamp(hook_end),
        ));
    }

    let overlap = uses_xfade(plan);
    let overlap_seconds = transition_seconds(plan);
    let mut start = 0.0;
    for (index, clip) in plan.clips.iter().enumerate() {
        let caption = clip.caption.as_deref().unwrap_or("").trim();
        if !caption.is_empty() {
            let from = start
                + if overlap && index > 0 {
                    overlap_seconds
                } else {
                    0.08
                };
            let to = if overlap && index + 1 < plan.clips.len() {
                start + clip.duration - overlap_seconds
            } else {
                start + clip.duration - 0.08
            };
            if to > from + 0.15 {
                let cues = split_caption_cues(caption, body_max_half_units);
                if cues.len() <= 1 {
                    let line = cues
                        .into_iter()
                        .next()
                        .unwrap_or_else(|| caption.to_owned());
                    let formatted = format_ass_caption(&line, highlight_bgr, base_bgr);
                    events.push(format!(
                        "Dialogue: 1,{},{},Body,,0,0,0,,{anim_tag}{formatted}",
                        ass_timestamp(from),
                        ass_timestamp(to),
                    ));
                } else {
                    let weights: Vec<usize> =
                        cues.iter().map(|c| cjk_half_units(c).max(4)).collect();
                    let total_w: usize = weights.iter().sum::<usize>().max(1);
                    let span = to - from;
                    let mut cursor = from;
                    for (ci, cue) in cues.iter().enumerate() {
                        let seg_end = if ci + 1 == cues.len() {
                            to
                        } else {
                            (cursor + span * (weights[ci] as f64 / total_w as f64)).min(to)
                        };
                        if seg_end > cursor + 0.12 {
                            let formatted = format_ass_caption(cue, highlight_bgr, base_bgr);
                            events.push(format!(
                                "Dialogue: 1,{},{},Body,,0,0,0,,{anim_tag}{formatted}",
                                ass_timestamp(cursor),
                                ass_timestamp(seg_end),
                            ));
                        }
                        cursor = seg_end;
                    }
                }
            }
        }
        start += clip.duration;
        if overlap {
            start -= overlap_seconds;
        }
    }

    if events.is_empty() {
        return None;
    }

    let mut doc = String::new();
    doc.push_str("[Script Info]\n");
    doc.push_str("ScriptType: v4.00+\n");
    doc.push_str("WrapStyle: 0\n");
    doc.push_str("ScaledBorderAndShadow: yes\n");
    doc.push_str(&format!("PlayResX: {play_x}\n"));
    doc.push_str(&format!("PlayResY: {play_y}\n\n"));
    doc.push_str("[V4+ Styles]\n");
    doc.push_str("Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n");
    doc.push_str(&format!(
        "Style: Body,Microsoft YaHei,{font_size},{primary},&H0000E1FF,{outline},{back},-1,0,0,0,100,100,1,0,{border_style},{outline_w},{shadow},2,{margin_h},{margin_h},{margin_v},1\n"
    ));
    doc.push_str(&format!(
        "Style: Hook,Microsoft YaHei,{hook_size},&H00FFFDF8,&H004CD4FF,&H30101216,&H88000000,-1,0,0,0,100,100,2,0,1,3,4,8,{margin_h},{margin_h},{hook_margin_v},1\n\n"
    ));
    doc.push_str("[Events]\n");
    doc.push_str(
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n",
    );
    for line in events {
        doc.push_str(&line);
        doc.push('\n');
    }
    Some(doc)
}

/// 素材是视频还是图片：按扩展名判断，视频段渲染时不做 zoompan 静帧运镜。
pub(crate) fn is_video_path(path: &str) -> bool {
    let lower = path.to_lowercase();
    [".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v"]
        .iter()
        .any(|ext| lower.ends_with(ext))
}

fn probe_video_duration_secs(ffmpeg: &Path, clip_path: &str) -> Option<f64> {
    let ffprobe = ffmpeg
        .parent()
        .map(|dir| dir.join("ffprobe.exe"))
        .filter(|p| p.is_file());
    let bin = ffprobe.as_deref().unwrap_or_else(|| Path::new("ffprobe"));
    let mut cmd = Command::new(bin);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let output = cmd
        .args([
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            clip_path,
        ])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let secs = text.trim().parse::<f64>().ok()?;
    if secs.is_finite() && secs > 0.2 {
        Some(secs)
    } else {
        None
    }
}

/// 纯函数：拼 ffmpeg filter_complex，便于单测（不跑进程）。
/// 返回 (filtergraph, 最终视频标签)。
#[cfg_attr(
    not(test),
    expect(
        dead_code,
        reason = "pure filter-graph entry point exercised by video_tools::tests"
    )
)]
pub fn build_filter(plan: &VideoPlan, subtitle: Option<&Path>) -> Result<(String, String), String> {
    build_filter_with_clip_durations(plan, subtitle, &[])
}

fn build_filter_with_clip_durations(
    plan: &VideoPlan,
    subtitle: Option<&Path>,
    probed_durations: &[Option<f64>],
) -> Result<(String, String), String> {
    validate(plan)?;
    let width = plan.width;
    let height = plan.height;
    let fps = plan.fps;
    let mut parts: Vec<String> = Vec::new();
    for (index, clip) in plan.clips.iter().enumerate() {
        let frames = ((clip.duration * fps as f64).round() as u32).max(1);
        let (z, x, y) = match clip.motion.as_str() {
            "in" => (
                format!("1+0.07*on/{frames}"),
                "iw/2-(iw/zoom/2)".to_owned(),
                "ih/2-(ih/zoom/2)".to_owned(),
            ),
            "out" => (
                format!("1.07-0.07*on/{frames}"),
                "iw/2-(iw/zoom/2)".to_owned(),
                "ih/2-(ih/zoom/2)".to_owned(),
            ),
            "left" => (
                "1.05".to_owned(),
                format!("(iw-iw/zoom)*on/{frames}"),
                "ih/2-(ih/zoom/2)".to_owned(),
            ),
            "right" => (
                "1.05".to_owned(),
                format!("(iw-iw/zoom)*(1-on/{frames})"),
                "ih/2-(ih/zoom/2)".to_owned(),
            ),
            "punch" => {
                // 克制的电影开头缓推（告别生硬急冲），0.4s 柔和定焦后持续呼吸微推
                let burst = ((fps as f64) * 0.4).round().max(5.0) as u32;
                (
                    format!(
                        "'if(lte(on,{burst}),1+0.05*on/{burst},1.05+0.03*(on-{burst})/{frames})'"
                    ),
                    "iw/2-(iw/zoom/2)".to_owned(),
                    "ih/2-(ih/zoom/2)".to_owned(),
                )
            }
            "kenburns" => (
                format!("1.02+0.07*on/{frames}"),
                format!("(iw-iw/zoom)*(0.28+0.44*on/{frames})"),
                format!("(ih-ih/zoom)*(0.44+0.12*on/{frames})"),
            ),
            _ => (
                "1".to_owned(),
                "iw/2-(iw/zoom/2)".to_owned(),
                "ih/2-(ih/zoom/2)".to_owned(),
            ),
        };
        let ratio = if plan.fit.as_deref() == Some("contain") {
            "decrease"
        } else {
            "increase"
        };
        // 静态图采用 1.25× 偶数 Lanczos 超采样画布做 zoompan（比 2× 4K 省 61% 内存，避免多镜并发 OOM），
        // 再下采样回目标分辨率 + 轻度锐化，消除 zoompan 整数像素步进抖动。
        let sw = ((width.saturating_mul(5)) / 4) & !1;
        let sh = ((height.saturating_mul(5)) / 4) & !1;
        let fit_chain = if plan.fit.as_deref() == Some("contain") {
            format!("pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:color=0x15191d")
        } else {
            format!("crop={width}:{height}")
        };
        let fit_chain_2x = if plan.fit.as_deref() == Some("contain") {
            format!("pad={sw}:{sh}:(ow-iw)/2:(oh-ih)/2:color=0x15191d")
        } else {
            format!("crop={sw}:{sh}")
        };
        let mut chain = if is_video_path(&clip.path) {
            // 若真实 I2V 视频（如 5.0s）短于本镜口播时长（如 8.5s），优先用电影级缓放（最高 2.0×）丝滑铺满整镜，
            // 彻底消除硬循环在 5.0s 处瞬间跳回第 0 帧的卡顿感；末尾再叠 tpad 兜底保证严丝合缝。
            let src_dur = probed_durations.get(index).copied().flatten();
            let slow_factor = match src_dur {
                Some(sd)
                    if sd > 0.5 && sd < clip.duration - 0.08 && (clip.duration / sd) <= 2.2 =>
                {
                    (clip.duration / sd).clamp(1.0, 2.0)
                }
                _ => 1.0,
            };
            let pts_expr = if slow_factor > 1.01 {
                format!("setpts=(PTS-STARTPTS)*{slow_factor:.4}")
            } else {
                "setpts=PTS-STARTPTS".to_owned()
            };
            let pad_dur = if slow_factor > 1.01 {
                0.8
            } else {
                clip.duration.min(2.0)
            };
            format!(
                "[{index}:v]{pts_expr},tpad=stop_mode=clone:stop_duration={pad_dur:.3},trim=duration={dur:.3},scale={width}:{height}:force_original_aspect_ratio={ratio}:flags=lanczos,{fit_chain},unsharp=3:3:0.35:3:3:0.0,setsar=1,fps={fps}",
                dur = clip.duration
            )
        } else {
            format!(
                "[{index}:v]scale={sw}:{sh}:force_original_aspect_ratio={ratio}:flags=lanczos,{fit_chain_2x},\
                 setsar=1,zoompan=z={z}:x={x}:y={y}:d={frames}:s={width}x{height}:fps={fps},vignette=PI/7,unsharp=3:3:0.35:3:3:0.0"
            )
        };
        if plan.transition == "fade" {
            let fade_out_at = (clip.duration - FADE_SECONDS).max(0.0);
            chain.push_str(&format!(
                ",fade=t=in:st=0:d={FADE_SECONDS},fade=t=out:st={fade_out_at:.3}:d={FADE_SECONDS}"
            ));
        }
        chain.push_str(",format=yuv420p");
        chain.push_str(&format!("[v{index}]"));
        parts.push(chain);
    }
    let mut graph;
    let mut video_label: String;
    if let Some(transition) = xfade_name(&plan.transition).filter(|_| plan.clips.len() > 1) {
        graph = parts.join(";");
        // 和 SRT / output_duration 同一份重叠时长
        let overlap_seconds = transition_seconds(plan);
        let mut previous = "[v0]".to_string();
        let mut accumulated = plan.clips[0].duration;
        for index in 1..plan.clips.len() {
            let offset = (accumulated - overlap_seconds).max(0.0);
            let label = format!("[x{index}]");
            graph.push_str(&format!(
                ";{previous}[v{index}]xfade=transition={transition}:duration={overlap_seconds:.3}:offset={offset:.3}{label}"
            ));
            accumulated += plan.clips[index].duration - overlap_seconds;
            previous = label;
        }
        video_label = previous;
    } else if xfade_name(&plan.transition).is_some() {
        // 只有一段：没有可拼的对象，直接用它自己
        graph = parts.join(";");
        video_label = "[v0]".to_owned();
    } else {
        let inputs: String = (0..plan.clips.len())
            .map(|index| format!("[v{index}]"))
            .collect();
        parts.push(format!(
            "{inputs}concat=n={}:v=1:a=0[vout]",
            plan.clips.len()
        ));
        graph = parts.join(";");
        video_label = "[vout]".to_owned();
    }
    if let Some(path) = subtitle {
        // Windows 路径进 filtergraph：反斜杠换正斜杠，冒号转义；值用单引号包住
        let escaped = path
            .to_string_lossy()
            .replace('\\', "/")
            .replace(':', "\\:");
        let is_ass = path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("ass"));
        if is_ass {
            graph.push_str(&format!(";{video_label}ass='{escaped}'[outv]"));
        } else {
            let font_size = ((plan.height as f64) / 22.0).round().clamp(14.0, 60.0) as u32;
            graph.push_str(&format!(
                ";{video_label}subtitles='{escaped}':force_style='FontName=Microsoft YaHei,FontSize={font_size},PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,Outline=1,Shadow=0,MarginV=18'[outv]"
            ));
        }
        video_label = "[outv]".to_owned();
    }
    Ok((graph, video_label))
}

pub(crate) fn ffmpeg_path() -> Result<PathBuf, String> {
    if let Ok(custom) = std::env::var("YC_FFMPEG") {
        let path = PathBuf::from(&custom);
        if path.is_file() {
            return Ok(path);
        }
    }
    if let Ok(paths) = std::env::var("PATH") {
        for dir in paths.split(';') {
            let candidate = Path::new(dir).join("ffmpeg.exe");
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
    }
    // 常见 WinGet 安装位置（用户机器上就是这里）
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        let packages = Path::new(&local)
            .join("Microsoft")
            .join("WinGet")
            .join("Packages");
        if let Ok(entries) = std::fs::read_dir(&packages) {
            for entry in entries.flatten() {
                let dir = entry.path();
                if !dir
                    .file_name()
                    .and_then(|name| name.to_str())
                    .unwrap_or("")
                    .contains("FFmpeg")
                {
                    continue;
                }
                let candidates = [
                    dir.join("bin").join("ffmpeg.exe"),
                    dir.join("ffmpeg-8.0.1-full_build")
                        .join("bin")
                        .join("ffmpeg.exe"),
                ];
                for candidate in candidates {
                    if candidate.is_file() {
                        return Ok(candidate);
                    }
                }
            }
        }
    }
    Err("找不到 ffmpeg.exe：装一个（winget install Gyan.FFmpeg），或把 YC_FFMPEG 指向它".to_owned())
}

/// 本地合成：输入图片 → mp4。调用 ffmpeg，不联网、不调用任何付费服务。
/// 渲染句柄：取消标志、编码进度文件和导出类型对应的进度来源。
#[derive(Clone)]
pub(crate) struct RenderHandle {
    pub(crate) cancel: Arc<AtomicBool>,
    pub(crate) progress: PathBuf,
    pub(crate) total_ms: u64,
    drawing: Option<Arc<DrawingFrames>>,
}

/// 正在跑的渲染：id → 句柄。进程内单例，命令层据此取消 / 读进度。
fn renders() -> &'static std::sync::Mutex<std::collections::HashMap<String, RenderHandle>> {
    static CELL: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, RenderHandle>>,
    > = std::sync::OnceLock::new();
    CELL.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

pub(crate) fn register_tracked_render(
    id: &str,
    progress: PathBuf,
    total_ms: u64,
) -> Result<Arc<AtomicBool>, String> {
    let cancel = Arc::new(AtomicBool::new(false));
    register_render(
        id,
        RenderHandle {
            cancel: cancel.clone(),
            progress,
            total_ms,
            drawing: None,
        },
    )?;
    Ok(cancel)
}

pub(crate) fn unregister_tracked_render(id: &str) {
    if let Ok(mut map) = renders().lock() {
        map.remove(id);
    }
}

fn register_render(id: &str, handle: RenderHandle) -> Result<(), String> {
    let mut map = renders()
        .lock()
        .map_err(|_| "无法登记渲染任务".to_owned())?;
    match map.entry(id.to_owned()) {
        std::collections::hash_map::Entry::Occupied(_) => Err("渲染任务已在运行".to_owned()),
        std::collections::hash_map::Entry::Vacant(entry) => {
            entry.insert(handle);
            Ok(())
        }
    }
}

/// 取消一次渲染：只置标志，真正的 kill 与清理在渲染循环里做（避免锁里杀进程）。
pub(crate) fn cancel_render(id: &str) -> bool {
    let Ok(map) = renders().lock() else {
        return false;
    };
    match map.get(id) {
        Some(handle) => {
            handle
                .cancel
                .store(true, std::sync::atomic::Ordering::SeqCst);
            true
        }
        None => false,
    }
}

/// 读一次进度：返回（已渲染毫秒，总毫秒）。读不到就返回 None（UI 显示"进行中"而不是瞎编百分比）。
pub(crate) fn render_progress(id: &str) -> Option<(u64, u64)> {
    let handle = renders().lock().ok()?.get(id)?.clone();
    if handle.drawing.is_some() {
        return None;
    }
    let total = handle.total_ms;
    let text = std::fs::read_to_string(&handle.progress).ok()?;
    let mut out_ms = 0u64;
    for line in text.lines() {
        if let Some(value) = line.strip_prefix("out_time_ms=") {
            if let Ok(parsed) = value.trim().parse::<u64>() {
                // ffmpeg 的 out_time_ms 实际是微秒（历史包袱），换算成毫秒。
                out_ms = parsed / 1000;
            }
        }
    }
    Some((out_ms, total))
}

struct DrawingFrames {
    written: AtomicU32,
    total: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DrawingRenderProgress {
    stage: &'static str,
    rendered_frames: u32,
    total_frames: u32,
    encoded_frames: Option<u32>,
    cancel_requested: bool,
}

pub(crate) fn drawing_render_progress(id: &str) -> Option<DrawingRenderProgress> {
    let handle = renders().lock().ok()?.get(id)?.clone();
    let frames = handle.drawing?;
    let written = frames.written.load(Ordering::Acquire);
    let encoding = written == frames.total;
    let encoded_frames = if encoding {
        std::fs::read_to_string(&handle.progress)
            .ok()
            .and_then(|text| {
                text.lines().rev().find_map(|line| {
                    line.strip_prefix("frame=")?
                        .trim()
                        .parse::<u32>()
                        .ok()
                        .map(|count| count.min(frames.total))
                })
            })
    } else {
        None
    };
    Some(DrawingRenderProgress {
        stage: if encoding { "encoding" } else { "drawing" },
        rendered_frames: written,
        total_frames: frames.total,
        encoded_frames,
        cancel_requested: handle.cancel.load(Ordering::Acquire),
    })
}

pub(crate) struct DrawingRenderTicket {
    id: Option<String>,
    cancel: Arc<AtomicBool>,
    frames: Arc<DrawingFrames>,
}

impl DrawingRenderTicket {
    pub(crate) fn start(id: Option<&str>, progress: &Path, total: u32) -> Result<Self, String> {
        let cancel = Arc::new(AtomicBool::new(false));
        let frames = Arc::new(DrawingFrames {
            written: AtomicU32::new(0),
            total,
        });
        if let Some(id) = id {
            register_render(
                id,
                RenderHandle {
                    cancel: cancel.clone(),
                    progress: progress.to_owned(),
                    total_ms: 0,
                    drawing: Some(frames.clone()),
                },
            )?;
        }
        Ok(Self {
            id: id.map(str::to_owned),
            cancel,
            frames,
        })
    }

    pub(crate) fn is_cancelled(&self) -> bool {
        self.cancel.load(Ordering::Acquire)
    }

    pub(crate) fn frame_written(&self, count: u32) {
        self.frames.written.store(count, Ordering::Release);
    }

    /// 先撤销句柄的取消入口，再读取最后一次取消状态，确定是否发布成片。
    pub(crate) fn finish(mut self) -> bool {
        self.unregister();
        !self.is_cancelled()
    }

    fn unregister(&mut self) {
        if let Some(id) = self.id.take() {
            if let Ok(mut map) = renders().lock() {
                map.remove(&id);
            }
        }
    }
}

impl Drop for DrawingRenderTicket {
    fn drop(&mut self) {
        self.unregister();
    }
}

/// 带 id 的渲染入口：注册句柄 → 渲染 → 注销。前端用 id 取消或读进度。
pub fn render_tracked(
    data: &UserData,
    plan: &VideoPlan,
    render_id: Option<&str>,
) -> Result<VideoResult, String> {
    let Some(id) = render_id.filter(|value| !value.trim().is_empty()) else {
        return render(data, plan);
    };
    validate(plan)?;
    let total_ms = {
        let raw: f64 = plan.clips.iter().map(|clip| clip.duration.max(0.0)).sum();
        (raw * 1000.0).round() as u64
    };
    let progress = data
        .root()
        .join("videos")
        .join(format!("progress-{id}.txt"));
    let handle = RenderHandle {
        cancel: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),
        progress: progress.clone(),
        total_ms,
        drawing: None,
    };
    let cancel = handle.cancel.clone();
    register_render(id, handle)?;
    let result = render_with(data, plan, Some((id, progress.as_path(), cancel)));
    if let Ok(mut map) = renders().lock() {
        map.remove(id);
    }
    let _ = std::fs::remove_file(&progress);
    result
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConcatVoiceoverResult {
    pub path: String,
    pub total_duration_sec: f64,
    pub segment_durations_sec: Vec<f64>,
}

/// 将分镜级独立口播音频按顺序无损拼接为单条口播轨，并返回每镜真实 ffprobe 毫秒级时长，
/// 彻底根治长视频「字幕与声音越播越漂移」的问题。
pub fn concat_voiceover_segments(
    data: &UserData,
    segments: &[String],
) -> Result<ConcatVoiceoverResult, String> {
    if segments.is_empty() {
        return Err("没有可拼接的分镜口播音频".to_owned());
    }
    let ffmpeg = ffmpeg_path()?;
    let output_dir = data.root().join("videos");
    std::fs::create_dir_all(&output_dir).map_err(|e| format!("建输出目录失败：{e}"))?;

    let mut durations = Vec::with_capacity(segments.len());
    for seg in segments {
        if !Path::new(seg).is_file() {
            return Err(format!("找不到分镜口播文件：{seg}"));
        }
        let dur = probe_video_duration_secs(&ffmpeg, seg)
            .ok_or_else(|| format!("无法测量口播片段时长：{seg}"))?;
        durations.push((dur * 1000.0).round() / 1000.0);
    }

    let id = uuid::Uuid::new_v4().simple().to_string();
    let output = output_dir.join(format!("vo-aligned-{id}.mp3"));

    let mut cmd = Command::new(&ffmpeg);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    cmd.args(["-y", "-hide_banner", "-loglevel", "error"]);
    for seg in segments {
        cmd.args(["-i", seg]);
    }
    let mut filter = String::new();
    for i in 0..segments.len() {
        filter.push_str(&format!(
            "[{i}:a]aformat=sample_rates=44100:channel_layouts=stereo[a{i}];"
        ));
    }
    for i in 0..segments.len() {
        filter.push_str(&format!("[a{i}]"));
    }
    filter.push_str(&format!("concat=n={}:v=0:a=1[aout]", segments.len()));

    cmd.args([
        "-filter_complex",
        &filter,
        "-map",
        "[aout]",
        "-c:a",
        "libmp3lame",
        "-b:a",
        "192k",
    ]);
    cmd.arg(&output);

    let out = cmd
        .output()
        .map_err(|e| format!("启动 ffmpeg 拼接口播失败：{e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!("ffmpeg 拼接分镜口播失败：{}", stderr.trim()));
    }

    let total_duration_sec = probe_video_duration_secs(&ffmpeg, &output.to_string_lossy())
        .unwrap_or_else(|| durations.iter().sum());

    // 拼接成功后顺手清理临时分镜片段文件
    for seg in segments {
        let _ = std::fs::remove_file(seg);
    }

    Ok(ConcatVoiceoverResult {
        path: output.to_string_lossy().to_string(),
        total_duration_sec: (total_duration_sec * 1000.0).round() / 1000.0,
        segment_durations_sec: durations,
    })
}

pub fn render(data: &UserData, plan: &VideoPlan) -> Result<VideoResult, String> {
    render_with(data, plan, None)
}

/// 真正的实现。`track` 非空时附带：进度文件 + 取消标志。
fn render_with(
    data: &UserData,
    plan: &VideoPlan,
    track: Option<(&str, &Path, std::sync::Arc<std::sync::atomic::AtomicBool>)>,
) -> Result<VideoResult, String> {
    validate(plan)?;
    let ffmpeg = ffmpeg_path()?;
    let output_dir = data.root().join("videos");
    std::fs::create_dir_all(&output_dir).map_err(|error| format!("创建视频目录失败：{error}"))?;
    let id = uuid::Uuid::new_v4().simple().to_string();
    let output = output_dir.join(format!("render-{id}.mp4"));
    let subtitle = if uses_ass_subtitles(plan) {
        match build_ass(plan) {
            Some(content) => {
                let path = output_dir.join(format!("subs-{id}.ass"));
                std::fs::write(&path, content)
                    .map_err(|error| format!("写 ASS 字幕文件失败：{error}"))?;
                Some(path)
            }
            None => None,
        }
    } else {
        match build_srt(plan) {
            Some(content) => {
                let path = output_dir.join(format!("subs-{id}.srt"));
                std::fs::write(&path, content)
                    .map_err(|error| format!("写字幕文件失败：{error}"))?;
                Some(path)
            }
            None => None,
        }
    };
    let probed_durations: Vec<Option<f64>> = plan
        .clips
        .iter()
        .map(|clip| {
            if is_video_path(&clip.path) {
                probe_video_duration_secs(&ffmpeg, &clip.path)
            } else {
                None
            }
        })
        .collect();
    let (mut graph, video_label) =
        build_filter_with_clip_durations(plan, subtitle.as_deref(), &probed_durations)?;
    // xfade 转场会重叠，成片比时长总和短；duration 要给真实值（界面/最近列表都看它）
    let output_total = output_duration(plan);
    let music = plan.music.as_deref().filter(|value| !value.is_empty());
    let voiceover = plan.voiceover.as_deref().filter(|value| !value.is_empty());
    let has_audio = music.is_some() || voiceover.is_some();
    match (music, voiceover) {
        (Some(_), Some(_)) => {
            let music_index = plan.clips.len();
            let voice_index = plan.clips.len() + 1;
            // 有口播时自动压低 BGM（默认 0.22），避免配乐盖住人声
            let bgm_volume = plan.music_volume.unwrap_or(0.22).clamp(0.0, 1.5);
            let fade_start = (output_total - MUSIC_FADE_SECONDS).max(0.0);
            graph.push_str(&format!(
                ";[{music_index}:a]{}[bgm];[{voice_index}:a]volume=1.00[vo];[bgm][vo]amix=inputs=2:duration=longest:dropout_transition=2:normalize=0,loudnorm=I=-14:TP=-1.5:LRA=11[aout]",
                audio_filter(bgm_volume, fade_start)
            ));
        }
        (Some(_), None) => {
            // 音量、收尾淡出与 -14 LUFS 响度归一写进同一个 filter_complex，输出 [aout]
            let audio_index = plan.clips.len();
            let volume = plan.music_volume.unwrap_or(1.0).clamp(0.0, 1.5);
            let fade_start = (output_total - MUSIC_FADE_SECONDS).max(0.0);
            graph.push_str(&format!(
                ";[{audio_index}:a]{},loudnorm=I=-14:TP=-1.5:LRA=11[aout]",
                audio_filter(volume, fade_start)
            ));
        }
        (None, Some(_)) => {
            let voice_index = plan.clips.len();
            graph.push_str(&format!(
                ";[{voice_index}:a]volume=1.00,loudnorm=I=-14:TP=-1.5:LRA=11[aout]"
            ));
        }
        (None, None) => {}
    }

    let mut command = Command::new(&ffmpeg);
    // 限制滤镜线程数，防止 8~12 镜长视频并发 xfade 在低可用提交内存的 Windows 上触发 x264 malloc OOM
    command.args([
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-filter_threads",
        "2",
        "-filter_complex_threads",
        "2",
    ]);
    // 有 track 就把进度写文件：UI 轮询 `render_progress` 得到真实进度，
    // 而不是拿"转了多久"骗人。
    if let Some((_, progress_path, _)) = &track {
        // 先落到 String：`["-progress", &Cow<str>]` 数组元素类型不一致，编译不过。
        let progress_arg = progress_path.to_string_lossy().to_string();
        command.args(["-progress", progress_arg.as_str()]);
    }
    for (idx, clip) in plan.clips.iter().enumerate() {
        if is_video_path(&clip.path) {
            let src_dur = probed_durations.get(idx).copied().flatten();
            let needs_loop = match src_dur {
                Some(sd) => clip.duration / sd > 2.2,
                None => true,
            };
            if needs_loop {
                command.args(["-stream_loop", "-1", "-t", &format!("{:.3}", clip.duration)]);
            } else {
                command.args(["-t", &format!("{:.3}", clip.duration)]);
            }
        }
        command.args(["-i", &clip.path]);
    }
    if let Some(music) = music {
        command.args(["-stream_loop", "-1", "-i", music]);
    }
    if let Some(voiceover) = voiceover {
        command.args(["-i", voiceover]);
    }
    command.args(["-filter_complex", &graph, "-map", &video_label]);
    if has_audio {
        command.args(["-map", "[aout]", "-c:a", "aac", "-b:a", "256k", "-shortest"]);
    } else {
        command.arg("-an");
    }
    command.args([
        "-c:v",
        "libx264",
        "-profile:v",
        "high",
        "-level",
        "4.1",
        "-pix_fmt",
        "yuv420p",
        "-preset",
        "faster",
        "-crf",
        "17",
        "-threads",
        "4",
        "-x264-params",
        "rc-lookahead=16:sync-lookahead=0:threads=4",
        "-colorspace",
        "bt709",
        "-color_primaries",
        "bt709",
        "-color_trc",
        "bt709",
        "-movflags",
        "+faststart",
        "-r",
        &plan.fps.to_string(),
        "-t",
        &format!("{output_total:.3}"),
    ]);
    command.arg(&output);

    // 不用 `.output()`：它在 ffmpeg 卡住时会一直阻塞，且 stderr 全进内存。
    // 这里把 stderr 落到临时文件（避免管道写满死锁），并轮询等待 + 超时杀进程。
    let err_path = output.with_extension("ffmpeg.log");
    let err_file =
        std::fs::File::create(&err_path).map_err(|error| format!("建 ffmpeg 日志失败：{error}"))?;
    let mut child = command
        .stdout(Stdio::null())
        .stderr(Stdio::from(err_file))
        .spawn()
        .map_err(|error| format!("启动 ffmpeg 失败：{error}"))?;

    let deadline = Instant::now() + RENDER_TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if let Some((_, _, cancel)) = &track {
                    if cancel.load(std::sync::atomic::Ordering::SeqCst) {
                        let _ = child.kill();
                        let _ = child.wait();
                        let _ = std::fs::remove_file(&err_path);
                        let _ = std::fs::remove_file(&output);
                        if let Some(path) = &subtitle {
                            let _ = std::fs::remove_file(path);
                        }
                        return Err("已取消合成".to_owned());
                    }
                }
                if Instant::now() > deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = std::fs::remove_file(&err_path);
                    let _ = std::fs::remove_file(&output);
                    if let Some(path) = &subtitle {
                        let _ = std::fs::remove_file(path);
                    }
                    return Err(format!(
                        "合成超过 {} 分钟仍未完成，已中止并清理半成品（图片太多或机器太慢）",
                        RENDER_TIMEOUT.as_secs() / 60
                    ));
                }
                std::thread::sleep(Duration::from_millis(200));
            }
            Err(error) => {
                let _ = std::fs::remove_file(&err_path);
                return Err(format!("等待 ffmpeg 失败：{error}"));
            }
        }
    };
    let stderr = std::fs::read_to_string(&err_path).unwrap_or_default();
    let _ = std::fs::remove_file(&err_path);

    if let Some(path) = &subtitle {
        let _ = std::fs::remove_file(path);
    }
    if !status.success() {
        // 失败时清掉 ffmpeg 可能已经写了一半的输出，避免被"最近合成"当成成片列出。
        let _ = std::fs::remove_file(&output);
        return Err(format!("ffmpeg 合成失败：{}", stderr.trim()));
    }
    if !output.is_file() {
        return Err("ffmpeg 没有生成输出文件".to_owned());
    }
    Ok(VideoResult {
        path: output.to_string_lossy().to_string(),
        width: plan.width,
        height: plan.height,
        duration: output_total,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_assistant_plan_without_music_or_fit() {
        // 助手执行器发的就是这个形状（无 music/fit，只有 5 个必填字段 + 转场时长）。
        let json = r#"{
            "clips":[{"path":"C:\\in.png","duration":2.5,"motion":"in"},
                     {"path":"C:\\in2.png","duration":2.5,"motion":"in"}],
            "width":1280,"height":720,"fps":30,
            "transition":"fade","transitionDuration":0.6
        }"#;
        let parsed: VideoPlan =
            serde_json::from_str(json).expect("assistant plan must deserialize");
        assert_eq!(parsed.width, 1280);
        assert_eq!(parsed.height, 720);
        assert_eq!(parsed.fps, 30);
        assert_eq!(parsed.transition, "fade");
        assert!(parsed.music.is_none());
        assert!(parsed.fit.is_none());
    }

    fn plan() -> VideoPlan {
        VideoPlan {
            clips: vec![
                VideoClip {
                    path: "a.png".to_owned(),
                    duration: 3.0,
                    motion: "in".to_owned(),
                    caption: None,
                },
                VideoClip {
                    path: "b.png".to_owned(),
                    duration: 2.0,
                    motion: "left".to_owned(),
                    caption: None,
                },
            ],
            width: 1280,
            height: 720,
            fps: 30,
            transition: "fade".to_owned(),
            transition_duration: None,
            music: None,
            music_volume: None,
            fit: None,
            subtitle_preset: None,
            hook_text: None,
            voiceover: None,
        }
    }

    #[test]
    fn video_clip_filter_uses_trim_instead_of_zoompan() {
        let path =
            std::env::temp_dir().join(format!("yuncai-video-clip-{}.mp4", std::process::id()));
        std::fs::write(&path, b"not-a-real-video").unwrap();
        let plan = VideoPlan {
            clips: vec![VideoClip {
                path: path.to_string_lossy().to_string(),
                duration: 2.0,
                motion: "in".to_owned(),
                caption: None,
            }],
            width: 640,
            height: 360,
            fps: 24,
            transition: "none".to_owned(),
            transition_duration: Some(0.6),
            music: None,
            music_volume: None,
            fit: Some("cover".to_owned()),
            subtitle_preset: None,
            hook_text: None,
            voiceover: None,
        };
        let (graph, label) = build_filter(&plan, None).unwrap();
        assert_eq!(label, "[vout]");
        assert!(graph.contains("trim=duration=2.000"), "graph={graph}");
        assert!(graph.contains("setpts=PTS-STARTPTS"), "graph={graph}");
        assert!(!graph.contains("zoompan"), "graph={graph}");
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn filter_graph_has_each_clip_and_concat() {
        // 用临时文件满足「路径必须存在」的校验
        let dir =
            std::env::temp_dir().join(format!("yc-video-test-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let a = dir.join("a.png");
        let b = dir.join("b.png");
        std::fs::write(&a, b"x").unwrap();
        std::fs::write(&b, b"x").unwrap();
        let mut value = plan();
        value.clips[0].path = a.to_string_lossy().to_string();
        value.clips[1].path = b.to_string_lossy().to_string();
        let graph = build_filter(&value, None).unwrap().0;
        assert!(graph.contains("zoompan=z=1+0.07*on/90"));
        assert!(graph.contains("concat=n=2:v=1:a=0[vout]"));
        assert!(graph.contains("fade=t=in"));
        assert!(graph.contains("format=yuv420p"));

        // contain：改为 1.25× 超采样缩放后 pad，不裁切，并启用 Lanczos + 轻度锐化
        value.fit = Some("contain".to_owned());
        let (padded, _) = build_filter(&value, None).unwrap();
        assert!(padded.contains("force_original_aspect_ratio=decrease:flags=lanczos"));
        assert!(padded.contains("pad=1600:900"));
        assert!(padded.contains("unsharp=3:3:0.35:3:3:0.0"));

        // slide：xfade 链，不再用 concat；offset = 前一段累计 - 默认转场 0.6
        value.fit = None;
        value.transition = "slide".to_owned();
        let (slid, label) = build_filter(&value, None).unwrap();
        assert_eq!(label, "[x1]");
        assert!(slid.contains("xfade=transition=slideleft:duration=0.600:offset=2.400"));
        assert!(!slid.contains("concat=n=2"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn validation_rejects_bad_input() {
        let mut value = plan();
        assert!(validate(&value).is_err()); // 文件不存在
        value.clips.clear();
        assert!(validate(&value).is_err()); // 空
        value.clips.push(VideoClip {
            path: "x".to_owned(),
            duration: 0.2,
            motion: "in".to_owned(),
            caption: None,
        });
        assert!(validate(&value).is_err()); // 时长越界
        value.clips[0].duration = 2.0;
        value.fit = Some("stretch".to_owned());
        assert!(validate(&value).is_err()); // 不认识的适配模式
    }

    #[test]
    fn srt_uses_cumulative_timings_and_skips_empty_captions() {
        let mut value = plan();
        value.clips[0].caption = Some("第一张".to_owned());
        value.clips[1].caption = Some("第二张".to_owned());
        let srt = build_srt(&value).unwrap();
        assert!(srt.contains("00:00:00,100 --> 00:00:02,900"));
        assert!(srt.contains("00:00:03,100 --> 00:00:04,900"));
        assert!(srt.contains("第一张"));
        value.clips[0].caption = None;
        let only_second = build_srt(&value).unwrap();
        assert!(!only_second.contains("第一张"));
        assert!(only_second.contains("第二张"));
        value.clips[1].caption = Some("   ".to_owned());
        assert!(build_srt(&value).is_none());
    }

    #[test]
    fn srt_avoids_slide_overlap_edges() {
        let mut value = plan();
        value.transition = "slide".to_owned();
        value.clips[0].caption = Some("第一张".to_owned());
        value.clips[1].caption = Some("第二张".to_owned());
        let srt = build_srt(&value).unwrap();
        // 第一段 0.1–2.4；第二段从 2.4+0.6=3.0 开始，到 4.3
        assert!(srt.contains("00:00:00,100 --> 00:00:02,400"));
        assert!(srt.contains("00:00:03,000 --> 00:00:04,300"));
    }

    #[test]
    fn subtitle_filter_escapes_windows_path_and_adds_style() {
        let dir =
            std::env::temp_dir().join(format!("yc-video-subs-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let a = dir.join("a.png");
        let b = dir.join("b.png");
        std::fs::write(&a, b"x").unwrap();
        std::fs::write(&b, b"x").unwrap();
        let mut value = plan();
        value.clips[0].path = a.to_string_lossy().to_string();
        value.clips[1].path = b.to_string_lossy().to_string();
        let subtitle = Path::new("C:\\Users\\me\\subs.srt");
        let (graph, label) = build_filter(&value, Some(subtitle)).unwrap();
        assert_eq!(label, "[outv]");
        assert!(graph.contains("subtitles='C\\:/Users/me/subs.srt'"));
        assert!(graph.contains("FontName=Microsoft YaHei"));
        let (plain, plain_label) = build_filter(&value, None).unwrap();
        assert_eq!(plain_label, "[vout]");
        assert!(!plain.contains("subtitles="));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn lists_only_mp4_newest_first() {
        let dir =
            std::env::temp_dir().join(format!("yc-video-list-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.mp4"), b"a").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(15));
        std::fs::write(dir.join("b.mp4"), b"bb").unwrap();
        std::fs::write(dir.join("note.txt"), b"x").unwrap();
        let entries = list_videos_in(&dir);
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].name, "b.mp4");
        assert_eq!(entries[0].size, 2);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn xfade_transitions_share_timing_rules() {
        let dir =
            std::env::temp_dir().join(format!("yc-video-xfade-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let a = dir.join("a.png");
        let b = dir.join("b.png");
        std::fs::write(&a, b"x").unwrap();
        std::fs::write(&b, b"x").unwrap();
        let mut value = plan();
        value.clips[0].path = a.to_string_lossy().to_string();
        value.clips[1].path = b.to_string_lossy().to_string();

        // 上滑 / 推近与左滑共用同一套重叠与偏移规则
        value.transition = "up".to_owned();
        let (up, up_label) = build_filter(&value, None).unwrap();
        assert_eq!(up_label, "[x1]");
        assert!(up.contains("xfade=transition=slideup:duration=0.600:offset=2.400"));
        assert!((output_duration(&value) - 4.4).abs() < 0.001);

        value.transition = "zoom".to_owned();
        let (zoom, _) = build_filter(&value, None).unwrap();
        assert!(zoom.contains("xfade=transition=zoomin"));
        assert!(!zoom.contains("concat=n=2"));

        // 只有一段：没有可拼的对象，不加 xfade，也不缩时长
        value.clips.truncate(1);
        let (single, single_label) = build_filter(&value, None).unwrap();
        assert_eq!(single_label, "[v0]");
        assert!(!single.contains("xfade="));
        assert!((output_duration(&value) - 3.0).abs() < 0.001);

        // 硬切 / 淡入淡出仍旧 concat，时长不缩
        value.clips[0].duration = 2.0;
        value.clips.push(VideoClip {
            path: b.to_string_lossy().to_string(),
            duration: 2.0,
            motion: "none".to_owned(),
            caption: None,
        });
        value.transition = "fade".to_owned();
        let (faded, faded_label) = build_filter(&value, None).unwrap();
        assert_eq!(faded_label, "[vout]");
        assert!(faded.contains("concat=n=2:v=1:a=0[vout]"));
        assert!((output_duration(&value) - 4.0).abs() < 0.001);

        // 不认识的转场名直接拒绝
        value.transition = "spin".to_owned();
        assert!(validate(&value).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 转场时长：一处定义（`transition_seconds`），三处一致（filter / 成片总时长 / SRT 时间轴）。
    #[test]
    fn custom_transition_duration_flows_into_filter_total_and_srt() {
        let dir =
            std::env::temp_dir().join(format!("yc-video-tdur-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let a = dir.join("a.png");
        let b = dir.join("b.png");
        std::fs::write(&a, b"x").unwrap();
        std::fs::write(&b, b"x").unwrap();
        let mut value = plan(); // 3.0 + 2.0
        value.clips[0].path = a.to_string_lossy().to_string();
        value.clips[1].path = b.to_string_lossy().to_string();
        value.clips[0].caption = Some("第一张".to_owned());
        value.clips[1].caption = Some("第二张".to_owned());
        value.transition = "slide".to_owned();

        // 不传 = 老行为（0.6s），旧成片不会被改口径
        assert!((transition_seconds(&value) - 0.6).abs() < 0.001);
        assert!((output_duration(&value) - 4.4).abs() < 0.001);

        // 设成 1.2s：filter 的 duration/offset、总时长、SRT 必须一起变
        value.transition_duration = Some(1.2);
        let (graph, label) = build_filter(&value, None).unwrap();
        assert_eq!(label, "[x1]");
        assert!(
            graph.contains("xfade=transition=slideleft:duration=1.200:offset=1.800"),
            "filter 没吃到自定义转场时长：{graph}"
        );
        let total = output_duration(&value);
        assert!(
            (total - 3.8).abs() < 0.001,
            "总时长应为 5.0 - 1.2 = 3.8，实际 {total}"
        );

        let srt = build_srt(&value).unwrap();
        // 第一段 0.1 → 3.0-1.2 = 1.8；第二段 3.0-1.2+1.2 = 3.0 → 1.8+2.0-0.1 = 3.7
        assert!(srt.contains("00:00:00,100 --> 00:00:01,800"), "{srt}");
        assert!(srt.contains("00:00:03,000 --> 00:00:03,700"), "{srt}");
        // 最后一条字幕收尾 + 0.1 正好落在成片末尾：SRT 与总时长不许各算一套
        assert!((total - 3.7 - 0.1).abs() < 0.001);

        // 硬切 / 淡入淡出没有重叠：设了转场时长也不缩总时长，也不进 filter
        for hard in ["none", "fade"] {
            value.transition = hard.to_owned();
            assert!(
                (output_duration(&value) - 5.0).abs() < 0.001,
                "{hard} 不该缩时长"
            );
            let (graph, _) = build_filter(&value, None).unwrap();
            assert!(!graph.contains("xfade="), "{hard} 不该出现 xfade");
        }

        // 越界与「转场比镜头还长」都拒掉（后者会让时间轴倒退）
        value.transition = "slide".to_owned();
        for bad in [0.05, 3.5, 2.0] {
            value.transition_duration = Some(bad);
            assert!(validate(&value).is_err(), "{bad}s 应该被拒");
        }
        value.transition_duration = Some(1.5);
        assert!(validate(&value).is_ok());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn music_volume_is_validated_and_faded() {
        let dir =
            std::env::temp_dir().join(format!("yc-video-audio-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let a = dir.join("a.png");
        let b = dir.join("b.png");
        std::fs::write(&a, b"x").unwrap();
        std::fs::write(&b, b"x").unwrap();
        let mut value = plan();
        value.clips[0].path = a.to_string_lossy().to_string();
        value.clips[1].path = b.to_string_lossy().to_string();
        value.music_volume = Some(1.8);
        assert!(validate(&value).is_err());
        value.music_volume = Some(0.6);
        assert!(validate(&value).is_ok());

        let filter = audio_filter(0.6, 3.2);
        assert!(filter.contains("volume=0.60"));
        assert!(filter.contains("afade=t=out:st=3.200:d=1.2"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn within_videos_guards_paths() {
        let dir =
            std::env::temp_dir().join(format!("yc-video-guard-{}", uuid::Uuid::new_v4().simple()));
        let data = UserData::at(dir.join("data"));
        let videos = data.root().join("videos");
        std::fs::create_dir_all(&videos).unwrap();
        let inside = videos.join("render-a.mp4");
        std::fs::write(&inside, b"x").unwrap();
        let outside = dir.join("outside.mp4");
        std::fs::write(&outside, b"x").unwrap();
        let note = videos.join("note.txt");
        std::fs::write(&note, b"x").unwrap();

        assert!(within_videos(&data, &inside.to_string_lossy()).is_ok());
        assert!(within_videos(&data, &outside.to_string_lossy()).is_err());
        assert!(within_videos(&data, &note.to_string_lossy()).is_err());
        assert!(within_videos(&data, "not-a-file.mp4").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 真跑一次 ffmpeg（忽略的集成测试，手动 `--ignored` 跑）。
    #[test]
    #[ignore]
    fn renders_two_clips_to_mp4() {
        use image::{Rgba, RgbaImage};
        let dir =
            std::env::temp_dir().join(format!("yc-video-render-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut a = RgbaImage::new(320, 180);
        for pixel in a.pixels_mut() {
            *pixel = Rgba([200, 120, 60, 255]);
        }
        let mut b = RgbaImage::new(320, 180);
        for pixel in b.pixels_mut() {
            *pixel = Rgba([60, 120, 200, 255]);
        }
        let pa = dir.join("a.png");
        let pb = dir.join("b.png");
        a.save(&pa).unwrap();
        b.save(&pb).unwrap();
        let data = UserData::at(dir.join("data"));
        let plan = VideoPlan {
            clips: vec![
                VideoClip {
                    path: pa.to_string_lossy().to_string(),
                    duration: 1.0,
                    motion: "in".to_owned(),
                    caption: Some("第一张字幕".to_owned()),
                },
                VideoClip {
                    path: pb.to_string_lossy().to_string(),
                    duration: 1.0,
                    motion: "left".to_owned(),
                    caption: None,
                },
            ],
            width: 320,
            height: 180,
            fps: 24,
            transition: "slide".to_owned(),
            transition_duration: None,
            music: None,
            music_volume: None,
            fit: None,
            subtitle_preset: None,
            hook_text: None,
            voiceover: None,
        };
        let result = render(&data, &plan).unwrap();
        assert!(
            (result.duration - 1.4).abs() < 0.01,
            "slide 成片时长应为 1.4s"
        );
        let size = std::fs::metadata(&result.path).unwrap().len();
        assert!(size > 1000, "输出太小：{size} bytes");

        // 上滑转场 + 配乐音量：走 [N:a] → volume/afade → [aout] 这条支路
        let music = dir.join("music.wav");
        let generated = std::process::Command::new(ffmpeg_path().unwrap())
            .args([
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=3",
                "-c:a",
                "pcm_s16le",
            ])
            .arg(&music)
            .status()
            .unwrap();
        assert!(generated.success(), "生成测试配乐失败");
        let music_plan = VideoPlan {
            clips: vec![
                VideoClip {
                    path: pa.to_string_lossy().to_string(),
                    duration: 1.0,
                    motion: "in".to_owned(),
                    caption: None,
                },
                VideoClip {
                    path: pb.to_string_lossy().to_string(),
                    duration: 1.0,
                    motion: "left".to_owned(),
                    caption: None,
                },
            ],
            width: 320,
            height: 180,
            fps: 24,
            transition: "up".to_owned(),
            transition_duration: None,
            music: Some(music.to_string_lossy().to_string()),
            music_volume: Some(0.4),
            fit: None,
            subtitle_preset: None,
            hook_text: None,
            voiceover: None,
        };
        let mixed = render(&data, &music_plan).unwrap();
        assert!((mixed.duration - 1.4).abs() < 0.01, "上滑成片时长应为 1.4s");
        let mixed_size = std::fs::metadata(&mixed.path).unwrap().len();
        assert!(mixed_size > 1000, "带配乐输出太小：{mixed_size} bytes");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 有 ffprobe 就量一下真实成片长度；机器上没装 ffprobe 时返回 None，
    /// 不把「装没装 ffprobe」算成失败。
    fn probe_duration(path: &str) -> Option<f64> {
        let ffmpeg = ffmpeg_path().ok()?;
        let ffprobe = ffmpeg.parent()?.join("ffprobe.exe");
        if !ffprobe.is_file() {
            return None;
        }
        let output = std::process::Command::new(ffprobe)
            .args([
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=nw=1:nk=1",
            ])
            .arg(path)
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        String::from_utf8_lossy(&output.stdout)
            .trim()
            .parse::<f64>()
            .ok()
    }

    /// 真跑 ffmpeg：自定义转场时长 + 片头卡的支路。
    ///
    /// 片头卡在应用里是前端 Canvas 画出来的 PNG，后端只当普通图片用；
    /// 这里用生成的图代替，验证「片头卡 + 自定义转场」拼起来时长数学与 SRT 都对得上。
    #[test]
    #[ignore]
    fn renders_custom_transition_duration_with_title_card() {
        use image::{Rgba, RgbaImage};
        let dir =
            std::env::temp_dir().join(format!("yc-video-card-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut card = RgbaImage::new(320, 180);
        for (x, _y, pixel) in card.enumerate_pixels_mut() {
            *pixel = if x % 40 < 20 {
                Rgba([21, 25, 29, 255])
            } else {
                Rgba([232, 115, 74, 255])
            };
        }
        let card_path = dir.join("title-card.png");
        card.save(&card_path).unwrap();
        let mut a = RgbaImage::new(320, 180);
        for pixel in a.pixels_mut() {
            *pixel = Rgba([200, 120, 60, 255]);
        }
        let mut b = RgbaImage::new(320, 180);
        for pixel in b.pixels_mut() {
            *pixel = Rgba([60, 120, 200, 255]);
        }
        let pa = dir.join("a.png");
        let pb = dir.join("b.png");
        a.save(&pa).unwrap();
        b.save(&pb).unwrap();
        let data = UserData::at(dir.join("data"));
        let plan = VideoPlan {
            clips: vec![
                // 片头卡（静止、无字幕）
                VideoClip {
                    path: card_path.to_string_lossy().to_string(),
                    duration: 1.5,
                    motion: "none".to_owned(),
                    caption: None,
                },
                VideoClip {
                    path: pa.to_string_lossy().to_string(),
                    // 中间镜头要长于「转场 × 2 + 缓冲」，否则字幕窗口整个落进转场重叠区
                    duration: 3.0,
                    motion: "in".to_owned(),
                    caption: Some("第一张字幕".to_owned()),
                },
                VideoClip {
                    path: pb.to_string_lossy().to_string(),
                    duration: 2.0,
                    motion: "left".to_owned(),
                    caption: None,
                },
            ],
            width: 320,
            height: 180,
            fps: 24,
            transition: "slide".to_owned(),
            transition_duration: Some(1.2),
            music: None,
            music_volume: None,
            fit: None,
            subtitle_preset: None,
            hook_text: None,
            voiceover: None,
        };
        // 1.5 + 3.0 + 2.0 = 6.5，减去转场重叠 1.2 × 2 = 4.1
        assert!((output_duration(&plan) - 4.1).abs() < 0.001);
        let srt = build_srt(&plan).unwrap();
        // 片头卡占 0 → 1.5-1.2=0.3；素材段从 0.3+1.2=1.5 起，
        // 到 0.3+3.0-1.2=2.1（后面 1.2s 是它与下一张的转场重叠）
        assert!(srt.contains("00:00:01,500 --> 00:00:02,100"), "{srt}");

        let result = render(&data, &plan).unwrap();
        assert!((result.duration - 4.1).abs() < 0.01, "成片时长应为 4.1s");
        let size = std::fs::metadata(&result.path).unwrap().len();
        assert!(size > 1000, "输出太小：{size} bytes");
        if let Some(actual) = probe_duration(&result.path) {
            assert!(
                (actual - 4.1).abs() < 0.3,
                "ffprobe 实测 {actual}s，应约 4.1s（转场重叠没算对就会偏）"
            );
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn ass_builder_supports_douyin_safe_zone_keywords_and_hook() {
        let mut value = plan();
        value.width = 1080;
        value.height = 1920;
        value.subtitle_preset = Some("douyin".to_owned());
        value.hook_text = Some("别再用【老办法】做短视频了".to_owned());
        value.clips[0].caption = Some("第一秒就抓人【完播率翻倍】".to_owned());
        value.clips[1].caption = Some("节奏卡点才像爆款".to_owned());

        let ass = build_ass(&value).expect("ass must be generated");
        assert!(ass.contains("PlayResX: 1080"), "{ass}");
        assert!(ass.contains("PlayResY: 1920"), "{ass}");
        // 抖音竖屏 1920 * 0.22 = 422 安全区
        assert!(ass.contains(",422,1"), "{ass}");
        // 关键词高亮标签（暖亮金 4CD4FF）
        assert!(
            ass.contains("\\c&H4CD4FF&\\fscx112\\fscy112}完播率翻倍{"),
            "{ass}"
        );
        // 顶栏钩子事件
        assert!(
            ass.contains("Dialogue: 2,0:00:00.05,0:00:02.80,Hook"),
            "{ass}"
        );
    }

    #[test]
    fn filter_graph_supports_punch_kenburns_flash_and_ass() {
        let dir =
            std::env::temp_dir().join(format!("yc-video-ass-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let a = dir.join("a.png");
        let b = dir.join("b.png");
        std::fs::write(&a, b"x").unwrap();
        std::fs::write(&b, b"x").unwrap();

        let mut value = plan();
        value.transition = "flash".to_owned();
        value.subtitle_preset = Some("xhs".to_owned());
        value.clips[0].path = a.to_string_lossy().to_string();
        value.clips[0].motion = "punch".to_owned();
        value.clips[1].path = b.to_string_lossy().to_string();
        value.clips[1].motion = "kenburns".to_owned();

        let ass_path = Path::new("C:\\Users\\me\\subs.ass");
        let (graph, label) = build_filter(&value, Some(ass_path)).unwrap();
        assert_eq!(label, "[outv]");
        assert!(
            graph.contains("xfade=transition=fadewhite"),
            "graph={graph}"
        );
        assert!(graph.contains("if(lte(on,"), "graph={graph}");
        assert!(
            graph.contains("ass='C\\:/Users/me/subs.ass'[outv]"),
            "graph={graph}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
