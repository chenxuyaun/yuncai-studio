//! 参考图绘制动画：按笔触时间轴逐帧回放 + 本地 FFmpeg 编码。
//!
//! 职责边界：
//! - 前端受控算法负责读参考图像素、生成笔触（顺序/位置/颜色/大小/阶段/时间）；
//! - 本模块只做两件事：按笔触时间戳逐帧绘制（与预览同一份数据、同一套时间），
//!   以及调用本机 ffmpeg 把帧序列编码成 MP4。
//! - 不联网、不调用任何付费服务；输出落 `<dataDir>/videos/drawing-*.mp4`。

use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::{Value, json};

const MAX_EDGE: u32 = 1920;
const MIN_EDGE: u32 = 64;
const MAX_STROKES: usize = 40_000;
const MAX_DURATION: f64 = 60.0;
const MAX_FPS: u32 = 60;
const RENDER_TIMEOUT: Duration = Duration::from_secs(600);
const CANCELLED: &str = "DRAWING_RENDER_CANCELLED::已取消导出";

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrushStroke {
    pub x: f64,
    pub y: f64,
    pub r: f64,
    /// "#rrggbb"；非法值按白色处理。
    pub color: String,
    /// 笔触椭圆长轴方向（弧度）。
    pub angle: f64,
    /// 出现时间（秒），由前端按时长计算；本模块不改写。
    pub t: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DrawingRenderRequest {
    pub width: u32,
    pub height: u32,
    pub duration_sec: f64,
    pub fps: u32,
    #[serde(default)]
    pub background: Option<String>,
    pub strokes: Vec<BrushStroke>,
}

fn parse_hex_color(raw: &str, fallback: [u8; 3]) -> [u8; 3] {
    let trimmed = raw.trim().trim_start_matches('#');
    if trimmed.len() != 6 {
        return fallback;
    }
    let mut out = [0u8; 3];
    for (index, chunk) in trimmed.as_bytes().chunks(2).enumerate() {
        let Ok(text) = std::str::from_utf8(chunk) else {
            return fallback;
        };
        let Ok(value) = u8::from_str_radix(text, 16) else {
            return fallback;
        };
        out[index] = value;
    }
    out
}

fn validate(request: &DrawingRenderRequest) -> Result<(), String> {
    if request.width < MIN_EDGE
        || request.height < MIN_EDGE
        || request.width > MAX_EDGE
        || request.height > MAX_EDGE
    {
        return Err(format!(
            "画布尺寸超出范围（{}x{}）：需要 {MIN_EDGE}..={MAX_EDGE} 像素",
            request.width, request.height
        ));
    }
    if !(1.0..=MAX_DURATION).contains(&request.duration_sec) {
        return Err(format!(
            "时长超出范围：{:.2}s（支持 1..={:.0}s）",
            request.duration_sec, MAX_DURATION
        ));
    }
    if request.fps == 0 || request.fps > MAX_FPS {
        return Err(format!(
            "帧率超出范围：{}（支持 1..={MAX_FPS}）",
            request.fps
        ));
    }
    if request.strokes.is_empty() {
        return Err("没有可回放的笔触：请先生成绘制方案".to_owned());
    }
    if request.strokes.len() > MAX_STROKES {
        return Err(format!(
            "笔触过多（{}）：上限 {MAX_STROKES}，请降低细节强度",
            request.strokes.len()
        ));
    }
    for stroke in &request.strokes {
        if !stroke.x.is_finite()
            || !stroke.y.is_finite()
            || !stroke.r.is_finite()
            || !stroke.t.is_finite()
            || !stroke.angle.is_finite()
        {
            return Err("笔触数据包含非法数值（NaN/Inf），请重新生成方案".to_owned());
        }
        if stroke.r <= 0.0 || stroke.r > 400.0 {
            return Err(format!("笔触半径非法：{:.2}", stroke.r));
        }
        if stroke.t < -0.001 {
            return Err(format!("笔触时间非法：{:.3}s", stroke.t));
        }
    }
    Ok(())
}

/// 画一笔：旋转椭圆 + 由中心向边缘的透明度衰减（与前端预览的软笔刷一致）。
fn paint_stroke(canvas: &mut [u8], width: u32, height: u32, stroke: &BrushStroke) {
    let color = parse_hex_color(&stroke.color, [255, 255, 255]);
    let (sin, cos) = stroke.angle.sin_cos();
    let major = stroke.r * 1.5;
    let minor = stroke.r * 0.7;
    if major <= 0.01 {
        return;
    }
    let reach = major.ceil();
    let min_x = ((stroke.x - reach).floor().max(0.0)) as i64;
    let max_x = ((stroke.x + reach).ceil().min(width as f64 - 1.0)) as i64;
    let min_y = ((stroke.y - reach).floor().max(0.0)) as i64;
    let max_y = ((stroke.y + reach).ceil().min(height as f64 - 1.0)) as i64;
    if min_x > max_x || min_y > max_y {
        return;
    }
    for py in min_y..=max_y {
        for px in min_x..=max_x {
            let dx = px as f64 - stroke.x;
            let dy = py as f64 - stroke.y;
            let local_x = dx * cos + dy * sin;
            let local_y = -dx * sin + dy * cos;
            let norm = ((local_x / major).powi(2) + (local_y / minor).powi(2)).sqrt();
            if norm >= 1.0 {
                continue;
            }
            // 软边：中心 1.0，边缘 0.0；smoothstep 让笔触过渡更自然。
            let alpha = (1.0 - norm).powf(0.65);
            if alpha <= 0.002 {
                continue;
            }
            let offset = ((py as u32 * width + px as u32) * 3) as usize;
            for channel in 0..3 {
                let base = canvas[offset + channel] as f64;
                let mixed = base * (1.0 - alpha) + color[channel] as f64 * alpha;
                canvas[offset + channel] = mixed.round().clamp(0.0, 255.0) as u8;
            }
        }
    }
}

struct RenderDirectory(PathBuf);

impl Drop for RenderDirectory {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn stop_encoder(child: &mut Child) -> std::io::Result<()> {
    if let Err(error) = child.kill() {
        // 进程可能恰好在取消与 kill 之间自行退出。
        if child.try_wait()?.is_none() {
            return Err(error);
        }
    }
    child.wait().map(|_| ())
}

/// 确保宽高为偶数（H.264 yuv420p 硬性要求，防止奇数参考图导致 FFmpeg 编码崩溃）。
pub fn align_even_edge(edge: u32) -> u32 {
    let clamped = edge.clamp(MIN_EDGE, MAX_EDGE);
    if clamped.is_multiple_of(2) {
        clamped
    } else {
        (clamped - 1).max(MIN_EDGE)
    }
}

/// 渲染一次绘制动画。仅把完成编码且未取消的成片发布到视频目录。
pub fn render(
    root: &Path,
    request: &DrawingRenderRequest,
    render_id: Option<&str>,
) -> Result<Value, String> {
    validate(request)?;
    let ffmpeg = super::video_tools::ffmpeg_path()?;
    let width = align_even_edge(request.width);
    let height = align_even_edge(request.height);
    let fps = request.fps;
    let duration = request.duration_sec;
    let frames = ((duration * fps as f64).round() as u32).max(1);

    let work_root = root.join("drawing-animations");
    let frames_dir = work_root.join(format!("frames-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&frames_dir).map_err(|error| format!("创建帧目录失败：{error}"))?;
    let temp = RenderDirectory(frames_dir);
    let frames_dir = &temp.0;
    let progress = frames_dir.join("progress.txt");
    let ticket = super::video_tools::DrawingRenderTicket::start(render_id, &progress, frames)?;

    let mut strokes: Vec<&BrushStroke> = request.strokes.iter().collect();
    strokes.sort_by(|a, b| a.t.partial_cmp(&b.t).unwrap_or(std::cmp::Ordering::Equal));

    let bg = parse_hex_color(
        request.background.as_deref().unwrap_or("#ffffff"),
        [255, 255, 255],
    );
    let mut canvas = vec![0u8; (width * height * 3) as usize];
    for pixel in canvas.chunks_exact_mut(3) {
        pixel.copy_from_slice(&bg);
    }

    let mut next = 0usize;
    for frame in 0..frames {
        if ticket.is_cancelled() {
            return Err(CANCELLED.to_owned());
        }
        let time = frame as f64 / fps as f64;
        while next < strokes.len() && strokes[next].t <= time + 0.0001 {
            if ticket.is_cancelled() {
                return Err(CANCELLED.to_owned());
            }
            paint_stroke(&mut canvas, width, height, strokes[next]);
            next += 1;
        }
        let image = image::RgbImage::from_raw(width, height, canvas.clone())
            .ok_or_else(|| "帧缓冲尺寸不一致".to_owned())?;
        let path = frames_dir.join(format!("frame-{frame:05}.png"));
        image
            .save(&path)
            .map_err(|error| format!("写帧失败（{frame}）：{error}"))?;
        ticket.frame_written(frame + 1);
    }
    if ticket.is_cancelled() {
        return Err(CANCELLED.to_owned());
    }

    let output_dir = root.join("videos");
    std::fs::create_dir_all(&output_dir).map_err(|error| format!("创建视频目录失败：{error}"))?;
    let output = output_dir.join(format!("drawing-{}.mp4", uuid::Uuid::new_v4().simple()));
    let staged_output = frames_dir.join("encoded.mp4");
    let frame_pattern = frames_dir.join("frame-%05d.png");
    let log_path = frames_dir.join("ffmpeg.log");
    let log_file =
        std::fs::File::create(&log_path).map_err(|error| format!("建日志失败：{error}"))?;

    let mut command = Command::new(&ffmpeg);
    command.args(["-y", "-nostdin", "-hide_banner", "-loglevel", "error"]);
    if render_id.is_some() {
        command.arg("-progress").arg(&progress);
    }
    command.args(["-framerate", &fps.to_string()]);
    command.args(["-i", frame_pattern.to_string_lossy().as_ref()]);
    command.args([
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-preset",
        "veryfast",
        "-crf",
        "18",
        "-movflags",
        "+faststart",
        "-r",
        &fps.to_string(),
        "-t",
        &format!("{duration:.3}"),
    ]);
    command.arg(&staged_output);
    let mut child = command
        .stdout(Stdio::null())
        .stderr(Stdio::from(log_file))
        .spawn()
        .map_err(|error| format!("启动 ffmpeg 失败：{error}"))?;

    let deadline = Instant::now() + RENDER_TIMEOUT;
    loop {
        if ticket.is_cancelled() {
            stop_encoder(&mut child).map_err(|error| format!("停止 ffmpeg 失败：{error}"))?;
            return Err(CANCELLED.to_owned());
        }
        match child.try_wait() {
            Ok(Some(status)) => {
                if status.success() {
                    break;
                }
                let log = std::fs::read_to_string(&log_path).unwrap_or_default();
                return Err(format!("ffmpeg 编码失败（{status}）：{}", log.trim()));
            }
            Ok(None) => {
                if Instant::now() > deadline {
                    stop_encoder(&mut child)
                        .map_err(|error| format!("渲染超时，停止 ffmpeg 失败：{error}"))?;
                    return Err("渲染超时（超过 10 分钟），已中止".to_owned());
                }
                std::thread::sleep(Duration::from_millis(150));
            }
            Err(error) => {
                let _ = stop_encoder(&mut child);
                return Err(format!("等待 ffmpeg 失败：{error}"));
            }
        }
    }

    let size = std::fs::metadata(&staged_output)
        .map_err(|error| format!("无法读取编码结果：{error}"))?
        .len();
    if size == 0 {
        return Err("导出文件为空：请检查 ffmpeg 与笔触数据".to_owned());
    }
    if !ticket.finish() {
        return Err(CANCELLED.to_owned());
    }
    std::fs::rename(&staged_output, &output).map_err(|error| format!("发布成片失败：{error}"))?;
    Ok(json!({
        "path": output.to_string_lossy(),
        "duration": duration,
        "frames": frames,
        "width": width,
        "height": height,
        "fps": fps,
        "size": size,
        "strokeCount": request.strokes.len(),
    }))
}

/// 导出环境探测：FFmpeg 是否可用（供界面在导出按钮旁如实说明）。
pub fn environment() -> Value {
    match super::video_tools::ffmpeg_path() {
        Ok(path) => json!({ "ffmpeg": true, "path": path.to_string_lossy() }),
        Err(error) => json!({ "ffmpeg": false, "error": error }),
    }
}

// ── 绘制工程存储（`<dataDir>/drawing-animations/`）────────────────────────
//
// 工程文件是唯一事实源：`draw-<id>.json`（schemaVersion 1，含笔触与成片记录）。
// `index.json` 只是列表缓存：损坏/缺失/写入失败时由目录扫描自动修复，
// 保证「工程文件已写入但索引更新失败」时工程仍可打开、成片仍可用。

pub fn projects_dir(root: &Path) -> PathBuf {
    root.join("drawing-animations")
}

fn index_path(root: &Path) -> PathBuf {
    projects_dir(root).join("index.json")
}

fn validate_project_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > 64 {
        return Err("工程 ID 长度非法（1..=64）".to_owned());
    }
    if !id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(format!("工程 ID 含非法字符：{id}"));
    }
    Ok(())
}

fn summarize_project(project: &Value) -> Option<Value> {
    let id = project.get("id")?.as_str()?.trim();
    if validate_project_id(id).is_err() {
        return None;
    }
    if project.get("schemaVersion").and_then(|v| v.as_u64()) != Some(1) {
        return None;
    }
    let strokes = project
        .get("strokes")
        .and_then(|v| v.as_array())
        .map(|list| list.len())
        .unwrap_or(0);
    if strokes == 0 {
        return None;
    }
    let revisions = project
        .get("revisions")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let latest_output = revisions
        .iter()
        .rev()
        .find_map(|r| r.get("outputPath").and_then(|v| v.as_str()))
        .filter(|s| !s.trim().is_empty())
        .map(str::to_owned);
    let export_count = revisions
        .iter()
        .filter(|r| {
            r.get("outputPath")
                .and_then(|v| v.as_str())
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false)
        })
        .count();
    Some(json!({
        "id": id,
        "title": project.get("title").and_then(|v| v.as_str()).unwrap_or("绘制动画工程"),
        "projectId": project.get("projectId").and_then(|v| v.as_str()),
        "createdAt": project.get("createdAt").and_then(|v| v.as_u64()).unwrap_or(0),
        "updatedAt": project.get("updatedAt").and_then(|v| v.as_u64()).unwrap_or(0),
        "durationSec": project
            .get("params")
            .and_then(|v| v.get("durationSec"))
            .and_then(|v| v.as_f64())
            .unwrap_or(6.0),
        "strokeCount": strokes,
        "sourcePath": project
            .get("source")
            .and_then(|v| v.get("path"))
            .and_then(|v| v.as_str())
            .unwrap_or(""),
        "latestOutput": latest_output,
        "exportCount": export_count,
        "schemaVersion": 1,
    }))
}

fn scan_projects(root: &Path) -> (Vec<Value>, usize) {
    let dir = projects_dir(root);
    let mut summaries = Vec::new();
    let mut corrupt = 0usize;
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return (summaries, corrupt);
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.starts_with("draw-") || !name.ends_with(".json") {
            continue;
        }
        let Ok(raw) = std::fs::read_to_string(entry.path()) else {
            corrupt += 1;
            continue;
        };
        match serde_json::from_str::<Value>(&raw) {
            Ok(project) => match summarize_project(&project) {
                Some(summary) => summaries.push(summary),
                None => corrupt += 1,
            },
            Err(_) => corrupt += 1,
        }
    }
    (summaries, corrupt)
}

fn write_index(root: &Path, projects: &[Value]) -> Result<(), String> {
    let dir = projects_dir(root);
    std::fs::create_dir_all(&dir).map_err(|error| format!("创建工程目录失败：{error}"))?;
    let path = index_path(root);
    let tmp = dir.join(format!("index-{}.tmp", uuid::Uuid::new_v4().simple()));
    let body = serde_json::to_string_pretty(&json!({ "projects": projects }))
        .map_err(|error| format!("序列化工程索引失败：{error}"))?;
    std::fs::write(&tmp, body).map_err(|error| format!("写工程索引失败：{error}"))?;
    std::fs::rename(&tmp, &path).map_err(|error| {
        let _ = std::fs::remove_file(&tmp);
        format!("更新工程索引失败：{error}")
    })
}

/// 列出全部绘制工程。索引缺失/损坏/落后时从工程文件扫描修复，并报告恢复情况。
pub fn list_projects(root: &Path) -> Result<Value, String> {
    let (mut summaries, corrupt) = scan_projects(root);
    summaries.sort_by(|a, b| {
        let ta = a.get("updatedAt").and_then(|v| v.as_u64()).unwrap_or(0);
        let tb = b.get("updatedAt").and_then(|v| v.as_u64()).unwrap_or(0);
        tb.cmp(&ta)
    });

    // 索引里存在但文件缺失的条目：如实报告，不冒充可用工程。
    let indexed: Vec<Value> = std::fs::read_to_string(index_path(root))
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|value| value.get("projects").and_then(|v| v.as_array()).cloned())
        .unwrap_or_default();
    let file_ids: std::collections::HashSet<String> = summaries
        .iter()
        .filter_map(|s| s.get("id").and_then(|v| v.as_str()).map(str::to_owned))
        .collect();
    let missing: Vec<Value> = indexed
        .iter()
        .filter(|entry| {
            entry
                .get("id")
                .and_then(|v| v.as_str())
                .map(|id| !file_ids.contains(id))
                .unwrap_or(true)
        })
        .cloned()
        .collect();
    let indexed_ids: std::collections::HashSet<String> = indexed
        .iter()
        .filter_map(|entry| entry.get("id").and_then(|v| v.as_str()).map(str::to_owned))
        .collect();
    let recovered = summaries
        .iter()
        .filter(|s| {
            s.get("id")
                .and_then(|v| v.as_str())
                .map(|id| !indexed_ids.contains(id))
                .unwrap_or(false)
        })
        .count();

    let repaired = write_index(root, &summaries).is_ok();
    Ok(json!({
        "projects": summaries,
        "recovered": recovered,
        "missing": missing,
        "corrupt": corrupt,
        "indexRepaired": repaired,
    }))
}

/// 保存工程：先原子写工程文件，再更新索引。索引失败不算保存失败（返回 indexWarning）。
pub fn save_project(root: &Path, project: &Value) -> Result<Value, String> {
    let id = project
        .get("id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "工程缺少 id".to_owned())?;
    validate_project_id(id)?;
    if project.get("schemaVersion").and_then(|v| v.as_u64()) != Some(1) {
        return Err("工程 schemaVersion 必须为 1".to_owned());
    }
    let strokes = project
        .get("strokes")
        .and_then(|v| v.as_array())
        .map(|list| list.len())
        .unwrap_or(0);
    if strokes == 0 {
        return Err("工程没有笔触数据，拒绝保存空工程".to_owned());
    }
    let dir = projects_dir(root);
    std::fs::create_dir_all(&dir).map_err(|error| format!("创建工程目录失败：{error}"))?;
    let file = dir.join(format!("{id}.json"));
    let tmp = dir.join(format!("{id}.json.tmp-{}", uuid::Uuid::new_v4().simple()));
    let body = serde_json::to_string_pretty(project)
        .map_err(|error| format!("序列化工程失败：{error}"))?;
    std::fs::write(&tmp, body).map_err(|error| format!("写工程文件失败：{error}"))?;
    std::fs::rename(&tmp, &file).map_err(|error| {
        let _ = std::fs::remove_file(&tmp);
        format!("落盘工程文件失败：{error}")
    })?;

    let (mut summaries, _) = scan_projects(root);
    summaries.sort_by(|a, b| {
        let ta = a.get("updatedAt").and_then(|v| v.as_u64()).unwrap_or(0);
        let tb = b.get("updatedAt").and_then(|v| v.as_u64()).unwrap_or(0);
        tb.cmp(&ta)
    });
    let index_error = write_index(root, &summaries).err();
    let summary = summarize_project(project).ok_or_else(|| "工程摘要生成失败".to_owned())?;
    Ok(json!({
        "id": id,
        "file": file.to_string_lossy(),
        "summary": summary,
        "indexWarning": index_error,
    }))
}

/// 读取工程全文（旧 schemaVersion 1 工程直接可用）。
pub fn load_project(root: &Path, id: &str) -> Result<Value, String> {
    validate_project_id(id)?;
    let file = projects_dir(root).join(format!("{id}.json"));
    let raw = std::fs::read_to_string(&file)
        .map_err(|error| format!("工程不存在或无法读取（{id}）：{error}"))?;
    let project: Value =
        serde_json::from_str(&raw).map_err(|error| format!("工程文件格式损坏（{id}）：{error}"))?;
    if project.get("schemaVersion").and_then(|v| v.as_u64()) != Some(1) {
        return Err(format!("不支持的工程版本（{id}）：需要 schemaVersion 1"));
    }
    Ok(project)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stroke() -> BrushStroke {
        BrushStroke {
            x: 10.0,
            y: 12.0,
            r: 4.0,
            color: "#ff0000".to_owned(),
            angle: 0.3,
            t: 0.5,
        }
    }

    #[test]
    fn parses_hex_colors() {
        assert_eq!(parse_hex_color("#112233", [0, 0, 0]), [0x11, 0x22, 0x33]);
        assert_eq!(parse_hex_color("abcdef", [0, 0, 0]), [0xab, 0xcd, 0xef]);
        assert_eq!(parse_hex_color("bad", [9, 9, 9]), [9, 9, 9]);
        assert_eq!(parse_hex_color("#zzzzzz", [1, 2, 3]), [1, 2, 3]);
    }

    #[test]
    fn rejects_invalid_requests() {
        let base = DrawingRenderRequest {
            width: 320,
            height: 240,
            duration_sec: 6.0,
            fps: 30,
            background: None,
            strokes: vec![stroke()],
        };
        validate(&base).expect("合法请求应通过");
        let mut too_small = base.clone();
        too_small.width = 10;
        assert!(validate(&too_small).is_err());
        let mut too_long = base.clone();
        too_long.duration_sec = 120.0;
        assert!(validate(&too_long).is_err());
        let mut no_strokes = base.clone();
        no_strokes.strokes.clear();
        assert!(validate(&no_strokes).is_err());
        let mut nan = base.clone();
        nan.strokes[0].x = f64::NAN;
        assert!(validate(&nan).is_err());
    }

    #[test]
    fn paints_a_visible_stroke() {
        let mut canvas = vec![255u8; 64 * 64 * 3];
        paint_stroke(&mut canvas, 64, 64, &stroke());
        let offset = ((12u32 * 64 + 10u32) * 3) as usize;
        assert!(canvas[offset] > 200, "中心应接近笔触颜色红通道");
        assert!(canvas[offset + 1] < 200, "绿通道应被覆盖");
        let corner = 0usize;
        assert_eq!(canvas[corner], 255, "角落不应被笔触污染");
    }

    /// 真实链路：笔触 → 帧序列 → ffmpeg → MP4。需要本机 ffmpeg，手动验收时运行。
    #[test]
    #[ignore = "需要本机 ffmpeg；端到端渲染验收手动运行"]
    fn renders_from_strokes_file() {
        let Ok(request_path) = std::env::var("YC_STROKES_JSON") else {
            return;
        };
        let root = std::env::var("YC_RENDER_ROOT")
            .map(PathBuf::from)
            .unwrap_or_else(|_| std::env::temp_dir().join("yuncai-drawing-cli"));
        std::fs::create_dir_all(&root).expect("建输出根目录");
        let raw = std::fs::read_to_string(&request_path).expect("读笔触请求");
        let request: DrawingRenderRequest = serde_json::from_str(&raw).expect("解析笔触请求");
        let result = super::render(&root, &request, None).expect("渲染应成功");
        println!("RENDERED={}", result["path"].as_str().unwrap_or(""));
        println!("RESULT={}", result);
    }

    /// 真实链路：笔触 → 帧序列 → ffmpeg → MP4。需要本机 ffmpeg，手动验收时运行。
    #[test]
    #[ignore = "需要本机 ffmpeg；端到端渲染验收手动运行"]
    fn renders_mp4_with_ffmpeg() {
        let root = std::env::temp_dir().join(format!(
            "yuncai-drawing-test-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&root).expect("建临时目录");
        let strokes: Vec<BrushStroke> = (0..240)
            .map(|index| BrushStroke {
                x: 20.0 + (index % 20) as f64 * 14.0,
                y: 20.0 + (index / 20) as f64 * 14.0,
                r: 7.0,
                color: "#3366cc".to_owned(),
                angle: 0.4,
                t: 5.0 * (index as f64 + 1.0) / 240.0,
            })
            .collect();
        let request = DrawingRenderRequest {
            width: 320,
            height: 240,
            duration_sec: 6.0,
            fps: 30,
            background: None,
            strokes,
        };
        let id = uuid::Uuid::new_v4().simple().to_string();
        let result = super::render(&root, &request, Some(&id)).expect("渲染应成功");
        assert!(super::super::video_tools::drawing_render_progress(&id).is_none());
        let path = result["path"].as_str().expect("返回路径").to_string();
        let meta = std::fs::metadata(&path).expect("mp4 应存在");
        assert!(meta.len() > 10_000, "mp4 过小：{} 字节", meta.len());
        assert_eq!(result["frames"].as_u64(), Some(180));

        let ffmpeg = super::super::video_tools::ffmpeg_path().expect("ffmpeg 可用");
        let ffprobe = ffmpeg.with_file_name("ffprobe.exe");
        if ffprobe.is_file() {
            let output = Command::new(ffprobe)
                .args([
                    "-v",
                    "error",
                    "-show_entries",
                    "format=duration",
                    "-of",
                    "default=nw=1:nk=1",
                    &path,
                ])
                .output()
                .expect("运行 ffprobe");
            let duration: f64 = String::from_utf8_lossy(&output.stdout)
                .trim()
                .parse()
                .unwrap_or(0.0);
            assert!(
                (duration - 6.0).abs() < 0.5,
                "时长应约 6 秒，实际 {duration}"
            );
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    #[ignore = "需要本机 ffmpeg；手动验证取消后不发布成片"]
    fn tracked_render_cancels_and_cleans_up() {
        let id = uuid::Uuid::new_v4().simple().to_string();
        let root = std::env::temp_dir().join(format!("yuncai-drawing-cancel-{id}"));
        std::fs::create_dir(&root).expect("建临时目录");
        let temp = super::RenderDirectory(root);
        let request = DrawingRenderRequest {
            width: 640,
            height: 480,
            duration_sec: 60.0,
            fps: 30,
            background: None,
            strokes: vec![stroke()],
        };
        let worker_root = temp.0.clone();
        let worker_id = id.clone();
        let worker =
            std::thread::spawn(move || super::render(&worker_root, &request, Some(&worker_id)));
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        let mut saw_frame = false;
        while std::time::Instant::now() < deadline && !worker.is_finished() {
            let progress = super::super::video_tools::drawing_render_progress(&id)
                .and_then(|value| serde_json::to_value(value).ok());
            if progress
                .as_ref()
                .and_then(|value| value["renderedFrames"].as_u64())
                .unwrap_or(0)
                > 0
            {
                saw_frame = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        let accepted = super::super::video_tools::cancel_render(&id);
        let result = worker.join().expect("渲染线程应结束");
        assert!(saw_frame && accepted, "应观察到真实写帧且请求取消成功");
        assert_eq!(result.unwrap_err(), super::CANCELLED);
        assert!(super::super::video_tools::drawing_render_progress(&id).is_none());
        assert!(
            std::fs::read_dir(temp.0.join("drawing-animations"))
                .unwrap()
                .next()
                .is_none()
        );
        assert!(!temp.0.join("videos").exists());
    }

    // ── 工程存储 ──────────────────────────────────────────────────────────

    fn project_json(
        id: &str,
        title: &str,
        project_id: Option<&str>,
        output: Option<&str>,
        updated: u64,
    ) -> Value {
        json!({
            "schemaVersion": 1,
            "id": id,
            "title": title,
            "algorithm": "brush-v1",
            "projectId": project_id,
            "source": { "path": "C:\\refs\\a.png", "width": 900, "height": 640 },
            "canvas": { "width": 900, "height": 640 },
            "params": { "durationSec": 6.0, "holdSec": 1.0, "detail": 0.5, "fps": 30, "seed": 42 },
            "strokes": [{ "x": 1.0, "y": 2.0, "r": 3.0, "color": "#112233", "angle": 0.1, "phase": "block", "t": 0.5 }],
            "revisions": [{ "at": 1, "durationSec": 6.0, "outputPath": output }],
            "createdAt": 1,
            "updatedAt": updated,
        })
    }

    fn temp_root(tag: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "yuncai-drawing-proj-{tag}-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&root).expect("建临时根目录");
        root
    }

    #[test]
    fn project_save_list_and_load_roundtrip() {
        let root = temp_root("roundtrip");
        save_project(
            &root,
            &project_json("draw-a", "工程 A", Some("proj-1"), None, 100),
        )
        .expect("保存 A");
        save_project(
            &root,
            &project_json("draw-b", "工程 A", None, Some("out-1.mp4"), 200),
        )
        .expect("保存 B（同名）");
        let listed = list_projects(&root).expect("列表");
        let projects = listed["projects"].as_array().expect("数组");
        assert_eq!(projects.len(), 2, "同名工程应各自保留独立 ID");
        assert_eq!(projects[0]["id"], "draw-b", "按更新时间倒序");
        assert_eq!(projects[0]["latestOutput"], "out-1.mp4");
        assert_eq!(projects[0]["exportCount"], 1);
        assert_eq!(listed["recovered"], 0, "索引完整时无需恢复");
        let loaded = load_project(&root, "draw-a").expect("读取 A");
        assert_eq!(loaded["title"], "工程 A");
        assert_eq!(loaded["strokes"].as_array().unwrap().len(), 1);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn list_recovers_when_index_is_missing_or_corrupt() {
        let root = temp_root("recover");
        save_project(&root, &project_json("draw-a", "A", None, None, 100)).expect("保存");
        let index = super::index_path(&root);
        assert!(index.is_file(), "索引应存在");
        std::fs::remove_file(&index).expect("删索引");
        let listed = list_projects(&root).expect("列表");
        assert_eq!(listed["projects"].as_array().unwrap().len(), 1);
        assert_eq!(listed["recovered"], 1, "应报告从工程文件恢复 1 条");
        // 索引写成目录（模拟索引写入失败）
        std::fs::remove_file(super::index_path(&root)).expect("删索引文件");
        std::fs::create_dir_all(super::index_path(&root)).expect("建同名目录");
        let saved = save_project(&root, &project_json("draw-c", "C", None, None, 300))
            .expect("工程文件应保存成功");
        assert!(
            saved["indexWarning"].is_string(),
            "索引写入失败应作为告警返回，而非保存失败"
        );
        std::fs::remove_dir_all(super::index_path(&root)).expect("清目录");
        let listed = list_projects(&root).expect("列表");
        assert_eq!(
            listed["projects"].as_array().unwrap().len(),
            2,
            "C 应可列出"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn list_reports_missing_files_instead_of_faking_projects() {
        let root = temp_root("missing");
        save_project(&root, &project_json("draw-a", "A", None, None, 100)).expect("保存");
        // 索引文件保持存在，但工程文件被删：应报告 missing，而不是返回幽灵工程。
        std::fs::remove_file(super::projects_dir(&root).join("draw-a.json")).expect("删工程文件");
        let listed = list_projects(&root).expect("列表");
        assert_eq!(listed["projects"].as_array().unwrap().len(), 0);
        assert_eq!(
            listed["missing"].as_array().unwrap().len(),
            1,
            "索引中的幽灵条目应单独报告"
        );
        assert_eq!(listed["missing"][0]["id"], "draw-a");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_invalid_project_payloads() {
        let root = temp_root("invalid");
        let mut no_strokes = project_json("draw-a", "A", None, None, 1);
        no_strokes["strokes"] = json!([]);
        assert!(save_project(&root, &no_strokes).is_err());
        let mut bad_id = project_json("draw/../a", "A", None, None, 1);
        bad_id["id"] = json!("draw/../a");
        assert!(save_project(&root, &bad_id).is_err());
        let mut bad_schema = project_json("draw-b", "B", None, None, 1);
        bad_schema["schemaVersion"] = json!(2);
        assert!(save_project(&root, &bad_schema).is_err());
        assert!(load_project(&root, "../evil").is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn align_even_edge_always_returns_positive_even_u32() {
        assert_eq!(super::align_even_edge(0), 64);
        assert_eq!(super::align_even_edge(1), 64);
        assert_eq!(super::align_even_edge(65), 64);
        assert_eq!(super::align_even_edge(513), 512);
        assert_eq!(super::align_even_edge(1080), 1080);
        assert_eq!(super::align_even_edge(1279), 1278);
    }
}
