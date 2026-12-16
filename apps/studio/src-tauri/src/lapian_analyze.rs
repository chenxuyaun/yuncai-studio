//! 把一条真实视频变成拉片数据：**自动切镜（场景变化检测）+ 按镜取帧**。
//!
//! 为什么只做这两件：PRD 里「自动」一侧本来就只有算法测量，分析文案（六项、场次、全片）是
//! **人工看图复核**的产物。所以这里只产出**可测量**的部分——镜号、入出点、时长、帧图——
//! 其余字段一律留空并标注「待看图复核」，不编文案（与项目一贯的「不骗人」一致）。
//!
//! 产出结构与前端 `LapianData` 一致（camelCase），前端拿到直接替换数据即可。
//! 帧图落 `<dataDir>/lapian/<视频名>/frames/`，通过云章的 `asset://` 显示。

use std::path::Path;
use std::process::Command;

use serde_json::{Value, json};

use crate::video_tools::ffmpeg_path;

/// 一次最多切出多少镜（防止把一条长片切出几千镜把界面拖死）。
const MAX_SHOTS: usize = 400;
/// 比这还短的镜并入前一镜（场景检测在抖动/闪白上会误切）。
const MIN_SHOT_SECONDS: f64 = 0.25;
/// 每镜取几帧（PRD 的详情卡是 3 张）。
const FRAMES_PER_SHOT: u32 = 3;

/// 从 `ffmpeg -i` 的 stderr 里读时长与帧率。
pub(crate) fn parse_probe(stderr: &str) -> (Option<f64>, Option<f64>) {
    let duration = stderr
        .split("Duration:")
        .nth(1)
        .and_then(|rest| rest.split(',').next())
        .and_then(parse_hhmmss);
    let fps = stderr
        .split(" fps")
        .next()
        .and_then(|head| head.rsplit(' ').next())
        .and_then(|value| value.parse::<f64>().ok())
        .filter(|value| *value > 0.0 && *value < 1000.0);
    (duration, fps)
}

fn parse_hhmmss(value: &str) -> Option<f64> {
    let parts: Vec<&str> = value.trim().split(':').collect();
    if parts.len() != 3 {
        return None;
    }
    let hours = parts[0].parse::<f64>().ok()?;
    let minutes = parts[1].parse::<f64>().ok()?;
    let seconds = parts[2].parse::<f64>().ok()?;
    Some(hours * 3600.0 + minutes * 60.0 + seconds)
}

/// 从 `showinfo` 的输出里取每个切点的秒数（`pts_time:12.345`）。
pub(crate) fn parse_pts_times(text: &str) -> Vec<f64> {
    let mut times: Vec<f64> = Vec::new();
    for chunk in text.split("pts_time:").skip(1) {
        let raw: String = chunk
            .chars()
            .take_while(|c| c.is_ascii_digit() || *c == '.')
            .collect();
        if let Ok(value) = raw.parse::<f64>() {
            if value.is_finite() && value >= 0.0 {
                times.push(value);
            }
        }
    }
    times.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    times
}

/// 切点 → 镜区间：过短的镜并入前一镜，首尾补 0 与总时长。
pub(crate) fn shots_from_cuts(cuts: &[f64], duration: f64) -> Vec<(f64, f64)> {
    let mut bounds: Vec<f64> = vec![0.0];
    for cut in cuts {
        if *cut <= 0.0 || *cut >= duration {
            continue;
        }
        let last = *bounds.last().unwrap_or(&0.0);
        if cut - last >= MIN_SHOT_SECONDS {
            bounds.push(*cut);
        }
    }
    bounds.push(duration);
    let mut shots: Vec<(f64, f64)> = Vec::new();
    for window in bounds.windows(2) {
        let (start, end) = (window[0], window[1]);
        if end - start < MIN_SHOT_SECONDS {
            // 太短：并进前一镜（保持时间轴连续）
            if let Some(previous) = shots.last_mut() {
                previous.1 = end;
                continue;
            }
        }
        shots.push((start, end));
    }
    shots.truncate(MAX_SHOTS);
    shots
}

/// 场景检测一个切点都没测到时的兜底：按固定间隔等距切分。
///
/// 屏幕录制（IDE 界面、滚动、光标移动）这类素材帧间差异太小，`scene` 分数一直上不去，
/// 实测阈值降到 0.10 仍然 0 切点。这时按固定间隔切，并在数据说明里**如实写明是兜底**。
fn equal_split(duration: f64, step: f64) -> Vec<(f64, f64)> {
    let count = ((duration / step).ceil() as usize).max(1).min(MAX_SHOTS);
    let width = duration / count as f64;
    (0..count)
        .map(|index| {
            (
                index as f64 * width,
                ((index + 1) as f64 * width).min(duration),
            )
        })
        .collect()
}

fn run(ffmpeg: &Path, args: &[String]) -> Result<String, String> {
    let output = Command::new(ffmpeg)
        .args(args)
        .output()
        .map_err(|error| format!("启动 ffmpeg 失败：{error}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "ffmpeg 失败：{}",
            stderr.lines().last().unwrap_or("").trim()
        ));
    }
    Ok(String::from_utf8_lossy(&output.stderr).to_string())
}

/// 读时长与帧率。
pub(crate) fn probe(ffmpeg: &Path, video: &Path) -> Result<(f64, f64), String> {
    // 故意让它「失败」：`ffmpeg -i` 没有输出文件时返回非 0，但已经把流信息打到 stderr 了。
    let output = Command::new(ffmpeg)
        .args(["-hide_banner", "-i", &video.to_string_lossy()])
        .output()
        .map_err(|error| format!("启动 ffmpeg 失败：{error}"))?;
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    let (duration, fps) = parse_probe(&stderr);
    let duration = duration.ok_or_else(|| "读不出视频时长：确认这是个能播的视频文件".to_owned())?;
    Ok((duration, fps.unwrap_or(30.0)))
}

/// 场景变化检测：`select='gt(scene,阈值)'` + `showinfo` 打印每个切点。
pub(crate) fn detect_cuts(ffmpeg: &Path, video: &Path, threshold: f64) -> Result<Vec<f64>, String> {
    let filter = format!("select='gt(scene,{threshold:.2})',showinfo");
    let stderr = run(
        ffmpeg,
        &[
            "-hide_banner".into(),
            "-nostats".into(),
            "-i".into(),
            video.to_string_lossy().to_string(),
            "-filter:v".into(),
            filter,
            "-an".into(),
            "-f".into(),
            "null".into(),
            "-".into(),
        ],
    )?;
    Ok(parse_pts_times(&stderr))
}

/// 取一帧到目标文件（成功返回 true）。
pub(crate) fn grab_frame(ffmpeg: &Path, video: &Path, at: f64, target: &Path) -> bool {
    Command::new(ffmpeg)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            &format!("{at:.3}"),
            "-i",
            &video.to_string_lossy(),
            "-frames:v",
            "1",
            "-q:v",
            "4",
            "-y",
            &target.to_string_lossy(),
        ])
        .output()
        .map(|output| output.status.success() && target.is_file())
        .unwrap_or(false)
}

fn timecode(seconds: f64, fps: f64) -> String {
    let total = (seconds.max(0.0) * fps).round() as u64;
    let frames = if fps > 0.0 {
        total % fps.round() as u64
    } else {
        0
    };
    let seconds_total = if fps > 0.0 {
        total / fps.round() as u64
    } else {
        0
    };
    format!(
        "{:02}:{:02}:{:02}:{:02}",
        seconds_total / 3600,
        (seconds_total / 60) % 60,
        seconds_total % 60,
        frames
    )
}

/// 主入口：分析视频 → 写帧图 → 返回与前端 `LapianData` 同构的 JSON。
///
/// 阈值策略：显式给了就用它；没给就自适应 —— 屏幕录制这类画面变化细的素材，
/// 0.30 常常一个切点都测不到（实测一条 25 秒录屏只切出 1 镜），所以依次降到
/// 0.18、0.10 直到切出 ≥2 镜。实际用的阈值会写进 `meta.note` 与每镜的测量依据。
pub fn analyze(video: &Path, out_root: &Path, threshold: Option<f64>) -> Result<Value, String> {
    if !video.is_file() {
        return Err(format!("找不到视频：{}", video.display()));
    }
    let ffmpeg = ffmpeg_path()?;
    let (duration, fps) = probe(&ffmpeg, video)?;
    let mut used_threshold = threshold.unwrap_or(0.30).clamp(0.05, 0.9);
    let mut cuts = detect_cuts(&ffmpeg, video, used_threshold)?;
    if threshold.is_none() {
        for candidate in [0.18_f64, 0.10, 0.06] {
            if shots_from_cuts(&cuts, duration).len() >= 2 {
                break;
            }
            cuts = detect_cuts(&ffmpeg, video, candidate)?;
            used_threshold = candidate;
        }
    }
    let mut windows = shots_from_cuts(&cuts, duration);
    // 场景检测完全测不到切点（屏幕录制很常见）→ 等距切分兜底，并在说明里写清楚
    let fallback = windows.len() < 2 && duration > 12.0 && threshold.is_none();
    if fallback {
        windows = equal_split(duration, 5.0);
    }
    if windows.is_empty() {
        return Err("没有切出任何镜头（视频可能太短）".to_owned());
    }

    let stem = video
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("video")
        .to_string();
    let frames_dir = out_root.join(&stem).join("frames");
    std::fs::create_dir_all(&frames_dir).map_err(|error| format!("建帧目录失败：{error}"))?;

    let mut shots: Vec<Value> = Vec::new();
    for (index, (start, end)) in windows.iter().enumerate() {
        let id = index + 1;
        let mut thumbs: Vec<String> = Vec::new();
        for slot in 0..FRAMES_PER_SHOT {
            // 均匀取 3 帧：首、中、尾（各留 5% 余量，避开转场瞬间）
            let ratio = (slot as f64 + 0.5) / FRAMES_PER_SHOT as f64;
            let at = start + (end - start) * ratio;
            let target = frames_dir.join(format!("shot-{id:03}-{}.jpg", slot + 1));
            if grab_frame(&ffmpeg, video, at, &target) {
                thumbs.push(target.to_string_lossy().to_string());
            }
        }
        let wait = "待看图复核";
        shots.push(json!({
            "id": id,
            "sceneId": 1,
            "in": (start * 1000.0).round() / 1000.0,
            "out": (end * 1000.0).round() / 1000.0,
            "durationAuto": true,
            "size": wait,
            "angle": wait,
            "movement": wait,
            "movementAuto": "未测量",
            "lines": [],
            "narrative": wait,
            "cut": if id == 1 { "开场".to_owned() } else if fallback { "等距切分（兜底）".to_owned() } else { "自动切镜（场景变化检测）".to_owned() },
            "analysis": {
                "镜头语言": wait, "构图分析": wait, "剪辑分析": wait,
                "台词分析": wait, "声画关系": wait, "叙事分析": wait
            },
            "extra": {
                "构图": { "v": wait, "reviewed": false },
                "焦段感": { "v": wait, "reviewed": false },
                "调度": { "v": wait, "reviewed": false },
                "光和色": { "v": wait, "reviewed": false },
                "声音": { "v": wait, "reviewed": false },
                "剪辑点": { "v": "自动切镜（场景变化检测）", "reviewed": false, "auto": "场景变化检测" }
            },
            "measure": format!(
                "入点 {}；切点来源：{}；时长与帧图由本机 ffmpeg 实测。",
                timecode(*start, fps),
                if fallback {
                    "场景检测无切点，按 5 秒等距切分（兜底，非检测结果）".to_owned()
                } else {
                    format!("ffmpeg 场景变化检测（实际阈值 {used_threshold}）")
                }
            ),
            "thumbs": thumbs,
            "characters": []
        }));
    }

    let title = video
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("video")
        .to_string();
    Ok(json!({
        "meta": {
            "title": title,
            "fps": fps.round(),
            "totalDuration": (duration * 1000.0).round() / 1000.0,
            "featureDuration": (duration * 1000.0).round() / 1000.0,
            "subtitleSource": "—",
            "reviewedCount": 0,
            "note": format!(
                "真实数据：{} 镜（{}），每镜 {} 张帧图为真实截帧；景别/运镜/分析六项等需要看图复核的字段一律留空\
                 （显示「待看图复核」），没有编文案。",
                shots.len(),
                if fallback {
                    "场景检测在阈值 0.06 仍无切点，按 5 秒等距切分兜底 —— 屏幕录制这类静态画面常见，\
                     要精确切镜得接源码那套分析流水线（rea-video）".to_owned()
                } else {
                    format!("本机 ffmpeg 场景变化检测，实际阈值 {used_threshold}")
                },
                FRAMES_PER_SHOT
            )
        },
        "scenes": [{
            "id": 1,
            "title": "未分场（自动切镜）",
            "start": 0.0,
            "end": (duration * 1000.0).round() / 1000.0,
            "notInFilm": false,
            "tags": "—",
            "summary": "自动切镜结果，尚未人工分场。",
            "valueChange": "—",
            "turningPoint": "—",
            "goal": "—",
            "obstacle": "—",
            "beats": [],
            "strategy": "—",
            "role": "—"
        }],
        "shots": shots,
        "tracks": { "voice": [], "music": [], "sfx": [] },
        "fullAnalysis": {
            "结构": "待填写", "节奏": "待填写", "视听风格": "待填写", "母题": "待填写",
            "叙述方式": "待填写", "可借鉴": "待填写", "可改进": "待填写"
        },
        "characters": []
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_duration_and_fps_from_ffmpeg_stderr() {
        let sample = "  Duration: 00:03:07.50, start: 0.000000, bitrate: 1234 kb/s\n\
                      Stream #0:0: Video: h264 (High), yuv420p, 1920x1080, 30 fps, 30 tbr, 15360 tbn";
        let (duration, fps) = parse_probe(sample);
        assert!((duration.unwrap() - 187.5).abs() < 0.01);
        assert!((fps.unwrap() - 30.0).abs() < 0.01);
        assert!(parse_probe("no stream info").0.is_none());
    }

    #[test]
    fn parses_showinfo_pts_times_in_order() {
        let text = "[Parsed_showinfo_1 @ 0x1] n:0 pts:1234 pts_time:12.345 duration:1\n\
                    [Parsed_showinfo_1 @ 0x1] n:1 pts:456 pts_time:4.560 duration:1\n\
                    [Parsed_showinfo_1 @ 0x1] n:2 pts:0 pts_time:0.000 duration:1";
        assert_eq!(parse_pts_times(text), vec![0.0, 4.56, 12.345]);
    }

    #[test]
    fn builds_shots_and_merges_tiny_ones() {
        // 正常切点
        let shots = shots_from_cuts(&[10.0, 20.0], 30.0);
        assert_eq!(shots, vec![(0.0, 10.0), (10.0, 20.0), (20.0, 30.0)]);
        // 过短的镜并入前一镜（10.1 距 10.0 只有 0.1s）
        let merged = shots_from_cuts(&[10.0, 10.1, 20.0], 30.0);
        assert_eq!(merged, vec![(0.0, 10.0), (10.0, 20.0), (20.0, 30.0)]);
        // 边界切点（0 与总长）被忽略；没有切点就是一整镜
        assert_eq!(shots_from_cuts(&[0.0, 30.0], 30.0), vec![(0.0, 30.0)]);
        assert_eq!(shots_from_cuts(&[], 12.5), vec![(0.0, 12.5)]);
    }

    #[test]
    fn equal_split_covers_whole_video() {
        let split = equal_split(25.4, 5.0);
        assert_eq!(split.len(), 6);
        assert!((split[0].0 - 0.0).abs() < 1e-9);
        assert!((split.last().unwrap().1 - 25.4).abs() < 1e-6);
        // 首尾相接、覆盖全片
        for pair in split.windows(2) {
            assert!((pair[0].1 - pair[1].0).abs() < 1e-9);
        }
        assert_eq!(equal_split(3.0, 5.0).len(), 1);
    }

    #[test]
    fn timecode_formats_frame_accurate() {
        assert_eq!(timecode(3.6, 30.0), "00:00:03:18");
        assert_eq!(timecode(0.0, 30.0), "00:00:00:00");
        assert_eq!(timecode(90.9, 30.0), "00:01:30:27");
    }

    /// 拿一条真实视频验（路径由 `YC_LAPIAN_TEST_VIDEO` 给，未设置就跳过；ignored）。
    #[test]
    #[ignore]
    fn analyzes_real_video_when_env_set() {
        let Ok(path) = std::env::var("YC_LAPIAN_TEST_VIDEO") else {
            return;
        };
        let dir =
            std::env::temp_dir().join(format!("yc-lapian-real-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let data = analyze(std::path::Path::new(&path), &dir, None).unwrap();
        let shots = data["shots"].as_array().unwrap();
        let frames: usize = shots
            .iter()
            .map(|shot| {
                shot["thumbs"]
                    .as_array()
                    .map(|list| list.len())
                    .unwrap_or(0)
            })
            .sum();
        eprintln!(
            "真实视频：{} 镜 / {} 张帧图 / 总长 {:.1}s / fps {}",
            shots.len(),
            frames,
            data["meta"]["totalDuration"].as_f64().unwrap_or(0.0),
            data["meta"]["fps"]
        );
        assert!(!shots.is_empty(), "至少要切出一镜");
        assert!(frames > 0, "要有真实帧图落盘");
        // 时间轴必须连续且落在视频时长内
        let duration = data["meta"]["totalDuration"].as_f64().unwrap();
        let mut cursor = 0.0;
        for shot in shots {
            let start = shot["in"].as_f64().unwrap();
            let end = shot["out"].as_f64().unwrap();
            assert!(
                (start - cursor).abs() < 0.05,
                "镜区间要首尾相接：{start} vs {cursor}"
            );
            assert!(end > start && end <= duration + 0.05, "出点越界：{end}");
            cursor = end;
        }
        assert!(
            (cursor - duration).abs() < 0.5,
            "最后一镜要落到片尾：{cursor} vs {duration}"
        );
        // 真实链验证（docs/LAPIAN.md）：把分析结果写盘，配 YC_LAPIAN_KEEP=1 时保留目录，
        // 供 node 侧用**真实前端代码**（src/lib/lapian/import.ts 的 parseSrt/applySrt）
        // 在这份真实数据上验证「SRT 台词按字幕中点落镜」。
        std::fs::write(
            dir.join("lapian.json"),
            serde_json::to_string_pretty(&data).unwrap(),
        )
        .unwrap();
        let keep = std::env::var("YC_LAPIAN_KEEP")
            .map(|value| !value.is_empty())
            .unwrap_or(false);
        if keep {
            eprintln!("拉片分析数据目录（已保留）：{}", dir.display());
        } else {
            let _ = std::fs::remove_dir_all(&dir);
        }
    }

    /// 真跑 ffmpeg：造一条 6 秒测试片（3 段纯色），切镜 + 取帧都要成功（ignored）。
    #[test]
    #[ignore]
    fn analyzes_generated_video() {
        let ffmpeg = ffmpeg_path().unwrap();
        let dir = std::env::temp_dir().join(format!("yc-lapian-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let video = dir.join("clip.mp4");
        let generated = Command::new(&ffmpeg)
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc=size=320x180:rate=30:duration=2",
                "-f",
                "lavfi",
                "-i",
                "color=c=red:size=320x180:rate=30:duration=2",
                "-f",
                "lavfi",
                "-i",
                "color=c=blue:size=320x180:rate=30:duration=2",
                "-filter_complex",
                "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]",
                "-map",
                "[v]",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
                "-y",
            ])
            .arg(&video)
            .output()
            .unwrap();
        assert!(generated.status.success(), "造测试视频失败");

        let data = analyze(&video, &dir.join("out"), Some(0.2)).unwrap();
        let shots = data["shots"].as_array().unwrap();
        assert!(!shots.is_empty(), "至少要切出一镜");
        assert!(data["meta"]["totalDuration"].as_f64().unwrap() > 5.0);
        // 帧图真的落盘了
        let first_thumbs = shots[0]["thumbs"].as_array().unwrap();
        assert!(!first_thumbs.is_empty(), "第一镜要有帧图");
        assert!(std::path::Path::new(first_thumbs[0].as_str().unwrap()).is_file());
        // 需要复核的字段留空而不是编文案
        assert_eq!(shots[0]["size"], "待看图复核");
        assert_eq!(data["meta"]["reviewedCount"], 0);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
