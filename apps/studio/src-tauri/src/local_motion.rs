//! 云章「指定对象局部动效」引擎（确定性锁底图 + 羽化透明动画层合成）。
//!
//! 解决痛点（见 docs/VIDEO-MODEL-UPGRADE-RESEARCH-2026-11-26.md）：
//! - 生成式图生视频（Wan2.2 / Cosmos3）在手绘插画、信息图和强线稿素材上仍会出现线稿重绘或纸纹漂移；
//! - 本模块将原图作为像素锁定的静态底图（`-loop 1`），仅在用户指定的 1–8 个局部对象区域或路径上，
//!   使用羽化透明遮罩与确定性 FFmpeg 滤镜叠加运动（微光呼吸 / 蒸汽上升 / 沿路径流动光点 / 轻摆 / 悬浮 / 局部流动）；
//! - 100% 本地离线可运行、0 外部推理费用、导出后自动执行 `ffprobe` 校验，且保存为 `kind: "local_motion"` 可重开编辑工程。

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use image::{GenericImageView, ImageBuffer, Rgba, RgbaImage};
use serde::{Deserialize, Serialize};
use yz_kernel::UserData;

use crate::autocut;
use crate::video_tools::ffmpeg_path;

const MAX_LAYERS: usize = 8;
const MAX_EDGE: u32 = 1920;
const RENDER_TIMEOUT: Duration = Duration::from_secs(180);

fn default_intensity() -> f64 {
    0.75
}
fn default_speed() -> f64 {
    1.0
}
fn default_feather() -> f64 {
    0.24
}
fn default_color() -> String {
    "#ffe099".to_owned()
}
fn default_enabled() -> bool {
    true
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalMotionLayer {
    pub id: String,
    pub name: String,
    /// "pulse_glow" | "steam_rise" | "path_dot" | "sway" | "float" | "pan_drift"
    pub effect: String,
    /// 归一化坐标 0.0..1.0（区域左上角或路径起点）
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    /// `path_dot` 终点归一化坐标
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_x: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_y: Option<f64>,
    #[serde(default = "default_intensity")]
    pub intensity: f64,
    #[serde(default = "default_speed")]
    pub speed: f64,
    #[serde(default = "default_feather")]
    pub feather: f64,
    #[serde(default = "default_color")]
    pub color: String,
    #[serde(default = "default_enabled")]
    pub enabled: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalMotionRenderRequest {
    pub source_path: String,
    pub layers: Vec<LocalMotionLayer>,
    #[serde(default)]
    pub duration_sec: Option<f64>,
    #[serde(default)]
    pub fps: Option<u32>,
    #[serde(default)]
    pub output_name: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalMotionRenderResult {
    pub output_path: String,
    pub width: u32,
    pub height: u32,
    pub duration_sec: f64,
    pub fps: u32,
    pub file_size: u64,
    pub active_layer_count: usize,
    pub verified: bool,
    pub background_locked: bool,
}

fn parse_hex_rgb(raw: &str) -> (u8, u8, u8) {
    let clean = raw.trim().trim_start_matches('#');
    if clean.len() == 6 {
        if let (Ok(r), Ok(g), Ok(b)) = (
            u8::from_str_radix(&clean[0..2], 16),
            u8::from_str_radix(&clean[2..4], 16),
            u8::from_str_radix(&clean[4..6], 16),
        ) {
            return (r, g, b);
        }
    }
    (255, 224, 153)
}

fn sanitize_stem(raw: Option<&str>) -> String {
    let base = raw.unwrap_or("local-motion").trim();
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
        .take(36)
        .collect();
    if cleaned.trim_matches('_').is_empty() {
        "local-motion".to_owned()
    } else {
        cleaned
    }
}

fn smoothstep(edge0: f64, edge1: f64, x: f64) -> f64 {
    if (edge1 - edge0).abs() < 1e-6 {
        return if x >= edge1 { 1.0 } else { 0.0 };
    }
    let t = ((x - edge0) / (edge1 - edge0)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// 生成柔和椭圆形羽化遮罩权重（边缘为 0，中心为 1）。
fn elliptical_weight(px: u32, py: u32, w: u32, h: u32, feather: f64) -> f64 {
    let cx = (w as f64 - 1.0) * 0.5;
    let cy = (h as f64 - 1.0) * 0.5;
    let rx = (w as f64 * 0.5).max(1.0);
    let ry = (h as f64 * 0.5).max(1.0);
    let dx = (px as f64 - cx) / rx;
    let dy = (py as f64 - cy) / ry;
    let dist = (dx * dx + dy * dy).sqrt();
    let inner = (1.0 - feather.clamp(0.08, 0.75)).clamp(0.15, 0.92);
    1.0 - smoothstep(inner, 1.0, dist)
}

/// 生成 `pulse_glow` 局部柔光叠加 PNG。
fn write_glow_sprite(
    path: &Path,
    w: u32,
    h: u32,
    rgb: (u8, u8, u8),
    feather: f64,
) -> Result<(), String> {
    let mut img: RgbaImage = ImageBuffer::new(w, h);
    for (x, y, pixel) in img.enumerate_pixels_mut() {
        let wt = elliptical_weight(x, y, w, h, feather.max(0.45));
        let alpha = (wt.powf(1.35) * 230.0).round().clamp(0.0, 255.0) as u8;
        // 中心略偏亮白，边缘保持色相，观感更接近真实光晕
        let boost = wt * 0.35;
        let r = ((rgb.0 as f64) + (255.0 - rgb.0 as f64) * boost)
            .round()
            .clamp(0.0, 255.0) as u8;
        let g = ((rgb.1 as f64) + (255.0 - rgb.1 as f64) * boost)
            .round()
            .clamp(0.0, 255.0) as u8;
        let b = ((rgb.2 as f64) + (255.0 - rgb.2 as f64) * boost)
            .round()
            .clamp(0.0, 255.0) as u8;
        *pixel = Rgba([r, g, b, alpha]);
    }
    img.save(path)
        .map_err(|e| format!("写入局部微光层失败：{e}"))
}

/// 生成 `path_dot` 流动发光光点 PNG。
fn write_dot_sprite(path: &Path, diameter: u32, rgb: (u8, u8, u8)) -> Result<(), String> {
    let d = diameter.max(12);
    let mut img: RgbaImage = ImageBuffer::new(d, d);
    let c = (d as f64 - 1.0) * 0.5;
    let rad = (d as f64 * 0.5).max(1.0);
    for (x, y, pixel) in img.enumerate_pixels_mut() {
        let dist = (((x as f64 - c).powi(2) + (y as f64 - c).powi(2)).sqrt() / rad).min(1.0);
        let core = (1.0 - smoothstep(0.0, 0.42, dist)).powf(1.2);
        let halo = (1.0 - smoothstep(0.12, 1.0, dist)).powf(2.0);
        let alpha = ((core * 0.98 + halo * 0.65).min(1.0) * 255.0).round() as u8;
        let r = ((rgb.0 as f64) + (255.0 - rgb.0 as f64) * core * 0.85)
            .round()
            .clamp(0.0, 255.0) as u8;
        let g = ((rgb.1 as f64) + (255.0 - rgb.1 as f64) * core * 0.85)
            .round()
            .clamp(0.0, 255.0) as u8;
        let b = ((rgb.2 as f64) + (255.0 - rgb.2 as f64) * core * 0.85)
            .round()
            .clamp(0.0, 255.0) as u8;
        *pixel = Rgba([r, g, b, alpha]);
    }
    img.save(path).map_err(|e| format!("写入光点贴图失败：{e}"))
}

/// 生成 `steam_rise` 可无缝循环垂直滚动的蒸汽光雾长条 PNG（高度 = 2 * h）与区域羽化遮罩。
fn write_steam_assets(
    strip_path: &Path,
    mask_path: &Path,
    w: u32,
    h: u32,
    rgb: (u8, u8, u8),
    intensity: f64,
    feather: f64,
) -> Result<(), String> {
    let strip_h = (h * 2).max(32);
    let mut strip: RgbaImage = ImageBuffer::new(w, strip_h);
    let blobs: &[(f64, f64, f64, f64)] = &[
        (0.32, 0.16, 0.28, 0.24),
        (0.66, 0.38, 0.30, 0.26),
        (0.45, 0.62, 0.34, 0.25),
        (0.58, 0.86, 0.28, 0.22),
    ];
    let peak_alpha = (165.0 * intensity.clamp(0.2, 1.0)).clamp(48.0, 210.0);

    for (x, y, pixel) in strip.enumerate_pixels_mut() {
        let nx = (x as f64 + 0.5) / (w as f64);
        // 上下半幅周期一致，确保 `mod(t*vy, h)` 无缝循环
        let ny = ((y % h) as f64 + 0.5) / (h as f64);
        let mut sum = 0.0f64;
        for &(bx, by, rx, ry) in blobs {
            let mut dy = (ny - by).abs();
            if dy > 0.5 {
                dy = 1.0 - dy;
            }
            let wave_x = bx + 0.08 * (std::f64::consts::TAU * ny).sin();
            let d = (((nx - wave_x) / rx).powi(2) + (dy / ry).powi(2)).sqrt();
            sum += (1.0 - smoothstep(0.1, 1.0, d)).powf(1.5);
        }
        let edge_x = 1.0 - smoothstep(0.65, 1.0, ((nx - 0.5) * 2.0).abs());
        let alpha = (sum.min(1.0) * edge_x * peak_alpha)
            .round()
            .clamp(0.0, 255.0) as u8;
        *pixel = Rgba([rgb.0, rgb.1, rgb.2, alpha]);
    }
    strip
        .save(strip_path)
        .map_err(|e| format!("写入蒸汽纹理层失败：{e}"))?;

    let mut mask: RgbaImage = ImageBuffer::new(w, h);
    for (x, y, pixel) in mask.enumerate_pixels_mut() {
        let wt = elliptical_weight(x, y, w, h, feather.max(0.35));
        let v = (wt * 255.0).round().clamp(0.0, 255.0) as u8;
        *pixel = Rgba([v, v, v, 255]);
    }
    mask.save(mask_path)
        .map_err(|e| format!("写入蒸汽区域遮罩失败：{e}"))
}

/// 从锁定底图中裁出羽化前景对象块，并生成柔和边缘采样的底层补片（避免摇曳/悬浮出现生硬裁框）。
fn write_object_patch_assets(
    base: &RgbaImage,
    patch_path: &Path,
    infill_path: &Path,
    px: u32,
    py: u32,
    w: u32,
    h: u32,
    feather: f64,
) -> Result<(), String> {
    let mut patch: RgbaImage = ImageBuffer::new(w, h);
    let mut infill: RgbaImage = ImageBuffer::new(w, h);

    // 采集选区四条外沿的平均色作为柔和底衬
    let mut sr = 0u64;
    let mut sg = 0u64;
    let mut sb = 0u64;
    let mut cnt = 0u64;
    let (bw, bh) = base.dimensions();
    for x in px..px.saturating_add(w).min(bw) {
        for &y in &[py, py.saturating_add(h).saturating_sub(1).min(bh - 1)] {
            let p = base.get_pixel(x, y);
            sr += p[0] as u64;
            sg += p[1] as u64;
            sb += p[2] as u64;
            cnt += 1;
        }
    }
    for y in py..py.saturating_add(h).min(bh) {
        for &x in &[px, px.saturating_add(w).saturating_sub(1).min(bw - 1)] {
            let p = base.get_pixel(x, y);
            sr += p[0] as u64;
            sg += p[1] as u64;
            sb += p[2] as u64;
            cnt += 1;
        }
    }
    let avg = if cnt > 0 {
        [(sr / cnt) as u8, (sg / cnt) as u8, (sb / cnt) as u8]
    } else {
        [240, 236, 226]
    };

    for y in 0..h {
        for x in 0..w {
            let src = base.get_pixel((px + x).min(bw - 1), (py + y).min(bh - 1));
            let wt = elliptical_weight(x, y, w, h, feather.clamp(0.15, 0.55));
            let a = (wt * 255.0).round().clamp(0.0, 255.0) as u8;
            patch.put_pixel(x, y, Rgba([src[0], src[1], src[2], a]));
            // 仅对最核心区做柔和过渡，确保背景边缘连续
            let infill_a = (wt.powf(1.4) * 190.0).round().clamp(0.0, 255.0) as u8;
            infill.put_pixel(x, y, Rgba([avg[0], avg[1], avg[2], infill_a]));
        }
    }
    patch
        .save(patch_path)
        .map_err(|e| format!("写入对象前景块失败：{e}"))?;
    infill
        .save(infill_path)
        .map_err(|e| format!("写入对象底衬失败：{e}"))
}

fn normalized_even_dims(src_w: u32, src_h: u32) -> (u32, u32) {
    let max_dim = src_w.max(src_h).max(16);
    let scale = if max_dim > MAX_EDGE {
        MAX_EDGE as f64 / max_dim as f64
    } else {
        1.0
    };
    let mut w = ((src_w as f64 * scale).round() as u32).max(64);
    let mut h = ((src_h as f64 * scale).round() as u32).max(64);
    w = (w / 2) * 2;
    h = (h / 2) * 2;
    (w.max(64), h.max(64))
}

#[inline(never)]
fn build_local_motion_filter_graph(
    active_layers: &[&LocalMotionLayer],
    base_rgba: &RgbaImage,
    tmp_dir: &Path,
    out_w: u32,
    out_h: u32,
    inputs: &mut Vec<PathBuf>,
) -> Result<String, String> {
    let mut filter_parts: Vec<String> = vec![format!("[0:v]format=rgba,setsar=1[v0]")];
    let mut cur_label = "[v0]".to_owned();

    for (idx, layer) in active_layers.iter().enumerate() {
        let effect = layer.effect.trim().to_ascii_lowercase();
        let x0 = layer.x.clamp(0.0, 0.96);
        let y0 = layer.y.clamp(0.0, 0.96);
        let w_norm = layer.w.clamp(0.04, 1.0 - x0);
        let h_norm = layer.h.clamp(0.04, 1.0 - y0);
        let px = ((x0 * out_w as f64).round() as u32).min(out_w.saturating_sub(16));
        let py = ((y0 * out_h as f64).round() as u32).min(out_h.saturating_sub(16));
        let rw = ((w_norm * out_w as f64).round() as u32)
            .max(16)
            .min(out_w.saturating_sub(px));
        let rh = ((h_norm * out_h as f64).round() as u32)
            .max(16)
            .min(out_h.saturating_sub(py));
        let intensity = layer.intensity.clamp(0.1, 1.0);
        let speed = layer.speed.clamp(0.25, 3.0);
        let feather = layer.feather.clamp(0.08, 0.65);
        let rgb = parse_hex_rgb(&layer.color);
        let next_label = format!("[v{}]", idx + 1);

        match effect.as_str() {
            "pulse_glow" => {
                let glow_png = tmp_dir.join(format!("glow_{idx}.png"));
                write_glow_sprite(&glow_png, rw, rh, rgb, feather)?;
                let in_idx = inputs.len();
                inputs.push(glow_png);
                let amp = (0.72 * intensity).clamp(0.15, 0.85);
                filter_parts.push(format!(
                    "[{in_idx}:v]format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*(0.12+{amp:.3}*(0.5+0.5*sin(2*PI*{speed:.3}*T)))'[gl{idx}]"
                ));
                filter_parts.push(format!(
                    "{cur_label}[gl{idx}]overlay=x={px}:y={py}:shortest=1{next_label}"
                ));
                cur_label = next_label;
            }
            "steam_rise" => {
                let strip_png = tmp_dir.join(format!("steam_strip_{idx}.png"));
                let mask_png = tmp_dir.join(format!("steam_mask_{idx}.png"));
                write_steam_assets(&strip_png, &mask_png, rw, rh, rgb, intensity, feather)?;
                let strip_idx = inputs.len();
                inputs.push(strip_png);
                let mask_idx = inputs.len();
                inputs.push(mask_png);
                let vy = (rh as f64 * 0.42 * speed).max(10.0);
                let sway_x = ((rw as f64) * 0.04 * intensity).clamp(1.0, 12.0);
                filter_parts.push(format!(
                    "[{strip_idx}:v]format=rgba,crop=w={rw}:h={rh}:x=0:y='mod(t*{vy:.2},{rh})'[st_c{idx}]"
                ));
                filter_parts.push(format!("[st_c{idx}][{mask_idx}:v]alphamerge[st_m{idx}]"));
                filter_parts.push(format!(
                    "{cur_label}[st_m{idx}]overlay=x='{px}+{sway_x:.2}*sin(2*PI*{:.3}*t)':y={py}:shortest=1{next_label}",
                    speed * 0.65
                ));
                cur_label = next_label;
            }
            "path_dot" => {
                let dot_d = ((out_w.min(out_h) as f64) * (0.022 + 0.024 * intensity))
                    .round()
                    .clamp(14.0, 52.0) as u32;
                let dot_png = tmp_dir.join(format!("dot_{idx}.png"));
                write_dot_sprite(&dot_png, dot_d, rgb)?;
                let dot_idx = inputs.len();
                inputs.push(dot_png);

                let x1 = (x0 * out_w as f64).round();
                let y1 = (y0 * out_h as f64).round();
                let x2 = (layer
                    .end_x
                    .unwrap_or((x0 + w_norm).min(0.98))
                    .clamp(0.0, 1.0)
                    * out_w as f64)
                    .round();
                let y2 = (layer
                    .end_y
                    .unwrap_or((y0 + h_norm).min(0.98))
                    .clamp(0.0, 1.0)
                    * out_h as f64)
                    .round();
                let rate = (0.45 * speed).clamp(0.15, 2.0);
                let mid_label = format!("[vmid_{idx}]");
                filter_parts.push(format!(
                    "[{dot_idx}:v]format=rgba,split=2[d{idx}a][d{idx}b]"
                ));
                filter_parts.push(format!(
                    "{cur_label}[d{idx}a]overlay=x='{x1:.1}+({x2:.1}-{x1:.1})*mod(t*{rate:.3},1)-w/2':y='{y1:.1}+({y2:.1}-{y1:.1})*mod(t*{rate:.3},1)-h/2':shortest=1{mid_label}"
                ));
                filter_parts.push(format!(
                    "{mid_label}[d{idx}b]overlay=x='{x1:.1}+({x2:.1}-{x1:.1})*mod(t*{rate:.3}+0.5,1)-w/2':y='{y1:.1}+({y2:.1}-{y1:.1})*mod(t*{rate:.3}+0.5,1)-h/2':shortest=1{next_label}"
                ));
                cur_label = next_label;
            }
            "sway" | "float" | "pan_drift" => {
                let patch_png = tmp_dir.join(format!("patch_{idx}.png"));
                let infill_png = tmp_dir.join(format!("infill_{idx}.png"));
                write_object_patch_assets(
                    base_rgba,
                    &patch_png,
                    &infill_png,
                    px,
                    py,
                    rw,
                    rh,
                    feather,
                )?;
                let infill_idx = inputs.len();
                inputs.push(infill_png);
                let patch_idx = inputs.len();
                inputs.push(patch_png);

                let amp_x = ((rw as f64) * 0.08 * intensity).clamp(3.0, 26.0);
                let amp_y = ((rh as f64) * 0.08 * intensity).clamp(3.0, 26.0);
                let (expr_x, expr_y) = match effect.as_str() {
                    "float" => (
                        format!("{px}+{:.2}*sin(2*PI*{:.3}*t)", amp_x * 0.28, speed * 0.5),
                        format!("{py}-{amp_y:.2}*sin(2*PI*{speed:.3}*t)"),
                    ),
                    "pan_drift" => (
                        format!("{px}+{amp_x:.2}*sin(2*PI*{speed:.3}*t)"),
                        format!("{py}"),
                    ),
                    _ => (
                        format!("{px}+{amp_x:.2}*sin(2*PI*{speed:.3}*t)"),
                        format!("{py}+{:.2}*cos(2*PI*{:.3}*t)", amp_y * 0.32, speed),
                    ),
                };

                let base_fill = format!("[vfill_{idx}]");
                filter_parts.push(format!(
                    "{cur_label}[{infill_idx}:v]overlay=x={px}:y={py}:shortest=1{base_fill}"
                ));
                filter_parts.push(format!(
                    "{base_fill}[{patch_idx}:v]overlay=x='{expr_x}':y='{expr_y}':shortest=1{next_label}"
                ));
                cur_label = next_label;
            }
            other => {
                let _ = std::fs::remove_dir_all(tmp_dir);
                return Err(format!(
                    "不支持的局部动效类型：{other}（支持 pulse_glow / steam_rise / path_dot / sway / float / pan_drift）"
                ));
            }
        }
    }

    filter_parts.push(format!("{cur_label}format=yuv420p[vout]"));
    Ok(filter_parts.join(";"))
}

#[inline(never)]
fn run_local_motion_ffmpeg(
    ffmpeg: &Path,
    inputs: &[PathBuf],
    filter_complex: &str,
    fps: u32,
    duration_sec: f64,
    tmp_dir: &Path,
    output_mp4: &Path,
) -> Result<(), String> {
    let mut cmd = Command::new(ffmpeg);
    cmd.args(["-y", "-hide_banner", "-loglevel", "error"]);
    let fps_str = fps.to_string();
    let dur_str = format!("{duration_sec:.3}");
    for input_path in inputs {
        cmd.args([
            "-loop",
            "1",
            "-framerate",
            &fps_str,
            "-t",
            &dur_str,
            "-i",
            &input_path.to_string_lossy(),
        ]);
    }
    cmd.args([
        "-filter_complex",
        filter_complex,
        "-map",
        "[vout]",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-preset",
        "veryfast",
        "-crf",
        "18",
        "-r",
        &fps_str,
        "-movflags",
        "+faststart",
    ]);
    cmd.arg(output_mp4);

    let err_path = tmp_dir.join("ffmpeg.log");
    let err_file =
        std::fs::File::create(&err_path).map_err(|e| format!("创建 ffmpeg 日志失败：{e}"))?;

    let mut child = cmd
        .stdout(Stdio::null())
        .stderr(Stdio::from(err_file))
        .spawn()
        .map_err(|e| {
            let _ = std::fs::remove_dir_all(tmp_dir);
            format!("启动 ffmpeg 局部动效合成失败：{e}")
        })?;

    let deadline = Instant::now() + RENDER_TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if Instant::now() > deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = std::fs::remove_file(output_mp4);
                    let _ = std::fs::remove_dir_all(tmp_dir);
                    return Err("局部动效合成超时，已中止并清理半成品".to_owned());
                }
                std::thread::sleep(Duration::from_millis(120));
            }
            Err(e) => {
                let _ = std::fs::remove_file(output_mp4);
                let _ = std::fs::remove_dir_all(tmp_dir);
                return Err(format!("等待 ffmpeg 失败：{e}"));
            }
        }
    };

    let stderr = std::fs::read_to_string(&err_path).unwrap_or_default();
    let _ = std::fs::remove_dir_all(tmp_dir);

    if !status.success() {
        let _ = std::fs::remove_file(output_mp4);
        return Err(format!(
            "局部动效合成失败：{}",
            stderr.lines().last().unwrap_or(stderr.trim())
        ));
    }
    Ok(())
}

/// 执行确定性局部对象动效渲染：锁定原底图，仅对启用的局部对象层施加透明/遮罩运动。
pub fn render_local_motion(
    data: &UserData,
    req: &LocalMotionRenderRequest,
) -> Result<LocalMotionRenderResult, String> {
    let source = Path::new(req.source_path.trim());
    if !source.is_file() {
        return Err(format!("找不到底图素材：{}", req.source_path));
    }
    let active_layers: Vec<&LocalMotionLayer> = req
        .layers
        .iter()
        .filter(|l| l.enabled)
        .take(MAX_LAYERS)
        .collect();
    if active_layers.is_empty() {
        return Err("请至少添加并启用 1 个局部动效对象区域后再渲染".to_owned());
    }

    let duration_sec = req.duration_sec.unwrap_or(4.0).clamp(2.0, 15.0);
    let fps = match req.fps.unwrap_or(24) {
        25 => 25,
        30 => 30,
        _ => 24,
    };

    let decoded = image::open(source).map_err(|e| format!("无法解码底图素材：{e}"))?;
    let (src_w, src_h) = decoded.dimensions();
    let (out_w, out_h) = normalized_even_dims(src_w, src_h);
    let base_rgba: RgbaImage = if src_w != out_w || src_h != out_h {
        decoded
            .resize_exact(out_w, out_h, image::imageops::FilterType::Lanczos3)
            .to_rgba8()
    } else {
        decoded.to_rgba8()
    };

    let ffmpeg = ffmpeg_path()?;
    let videos_dir = data.root().join("videos");
    std::fs::create_dir_all(&videos_dir).map_err(|e| format!("创建视频目录失败：{e}"))?;

    let uid = &uuid::Uuid::new_v4().simple().to_string()[..8];
    let tmp_dir = std::env::temp_dir().join(format!("yc-local-motion-{uid}"));
    std::fs::create_dir_all(&tmp_dir).map_err(|e| format!("创建临时工作目录失败：{e}"))?;

    let base_png = tmp_dir.join("base.png");
    base_rgba
        .save(&base_png)
        .map_err(|e| format!("写入锁定底图失败：{e}"))?;

    let mut inputs: Vec<PathBuf> = vec![base_png];
    let filter_complex = build_local_motion_filter_graph(
        &active_layers,
        &base_rgba,
        &tmp_dir,
        out_w,
        out_h,
        &mut inputs,
    )?;

    let stem = sanitize_stem(req.output_name.as_deref());
    let output_mp4 = videos_dir.join(format!("{stem}-{uid}.mp4"));

    run_local_motion_ffmpeg(
        &ffmpeg,
        &inputs,
        &filter_complex,
        fps,
        duration_sec,
        &tmp_dir,
        &output_mp4,
    )?;

    let probe = autocut::probe_media(&output_mp4)?;
    let verified = probe.has_video
        && probe.file_size > 1024
        && (probe.duration_sec - duration_sec).abs() <= 0.6;

    Ok(LocalMotionRenderResult {
        output_path: output_mp4.to_string_lossy().to_string(),
        width: probe.width.unwrap_or(out_w),
        height: probe.height.unwrap_or(out_h),
        duration_sec: probe.duration_sec,
        fps,
        file_size: probe.file_size,
        active_layer_count: active_layers.len(),
        verified,
        background_locked: true,
    })
}

#[tauri::command]
pub async fn local_motion_render(
    state: tauri::State<'_, crate::AppState>,
    request: LocalMotionRenderRequest,
) -> Result<LocalMotionRenderResult, String> {
    let data = state.user_data().clone();
    tauri::async_runtime::spawn_blocking(move || render_local_motion(&data, &request))
        .await
        .map_err(|e| format!("局部动效渲染线程失败：{e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_localized_motion_with_locked_background_and_visible_target_motion() {
        let Ok(ffmpeg) = ffmpeg_path() else {
            return;
        };
        if autocut::ffprobe_path().is_err() {
            return;
        }
        let dir = std::env::temp_dir().join(format!("yc-locmot-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let src_png = dir.join("infographic.png");

        // 构造含锐利线条与色块的静态底图（320x240）
        let mut img: RgbaImage = ImageBuffer::from_pixel(320, 240, Rgba([244, 238, 226, 255]));
        // 左上角静止参照线稿（绝不能漂移）
        for x in 12..88 {
            img.put_pixel(x, 28, Rgba([35, 29, 25, 255]));
            img.put_pixel(x, 56, Rgba([178, 53, 43, 255]));
        }
        // 中央右侧目标物体（台灯/屏幕块）
        for y in 40..100 {
            for x in 200..280 {
                img.put_pixel(x, y, Rgba([40, 68, 120, 255]));
            }
        }
        img.save(&src_png).unwrap();

        let data = UserData::at(dir.clone());
        let res = render_local_motion(
            &data,
            &LocalMotionRenderRequest {
                source_path: src_png.to_string_lossy().to_string(),
                layers: vec![
                    LocalMotionLayer {
                        id: "l1".into(),
                        name: "右上角微光".into(),
                        effect: "pulse_glow".into(),
                        x: 0.62,
                        y: 0.16,
                        w: 0.26,
                        h: 0.26,
                        end_x: None,
                        end_y: None,
                        intensity: 0.9,
                        speed: 1.0,
                        feather: 0.3,
                        color: "#ffd966".into(),
                        enabled: true,
                    },
                    LocalMotionLayer {
                        id: "l2".into(),
                        name: "底部流动光点".into(),
                        effect: "path_dot".into(),
                        x: 0.15,
                        y: 0.78,
                        w: 0.70,
                        h: 0.04,
                        end_x: Some(0.85),
                        end_y: Some(0.78),
                        intensity: 0.85,
                        speed: 1.0,
                        feather: 0.25,
                        color: "#38bdf8".into(),
                        enabled: true,
                    },
                ],
                duration_sec: Some(2.4),
                fps: Some(24),
                output_name: Some("pixel_lock_test".into()),
            },
        )
        .unwrap();

        assert!(res.verified, "输出 MP4 必须通过 ffprobe 校验");
        assert!(res.background_locked);
        assert_eq!(res.width, 320);
        assert_eq!(res.height, 240);

        // 抽取 t=0.25s 与 t=0.75s 两帧，直接做像素级验证：
        // 1) 左上未选背景区（10..90, 10..70）像素几乎零变化（严格锁底图，不漂移）；
        // 2) 右上脉冲微光区（200..280, 40..100）像素有明显变化（指定对象真实在动）。
        let f1_path = dir.join("f1.png");
        let f2_path = dir.join("f2.png");
        for (ts, out) in [("0.25", &f1_path), ("0.75", &f2_path)] {
            let st = Command::new(&ffmpeg)
                .args([
                    "-y",
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-ss",
                    ts,
                    "-i",
                    &res.output_path,
                    "-frames:v",
                    "1",
                    &out.to_string_lossy(),
                ])
                .status()
                .unwrap();
            assert!(st.success());
        }
        let f1 = image::open(&f1_path).unwrap().to_rgb8();
        let f2 = image::open(&f2_path).unwrap().to_rgb8();

        let region_mad = |x0: u32, y0: u32, x1: u32, y1: u32| -> f64 {
            let mut sum = 0.0f64;
            let mut n = 0u64;
            for y in y0..y1 {
                for x in x0..x1 {
                    let a = f1.get_pixel(x, y);
                    let b = f2.get_pixel(x, y);
                    sum += ((a[0] as f64 - b[0] as f64).abs()
                        + (a[1] as f64 - b[1] as f64).abs()
                        + (a[2] as f64 - b[2] as f64).abs())
                        / 3.0;
                    n += 1;
                }
            }
            sum / (n.max(1) as f64)
        };

        let bg_diff = region_mad(10, 10, 90, 70);
        let active_diff = region_mad(210, 50, 270, 90);
        assert!(
            bg_diff < 1.5,
            "未选中的背景区域必须保持像素锁定，实测平均差异过大：{bg_diff:.3}"
        );
        assert!(
            active_diff > 12.0,
            "选中的局部对象区域必须产生清晰可见变化，实测差异过弱：{active_diff:.3}"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}
