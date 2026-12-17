//! 生成应用商店/发布用截图素材（程序化绘制，符合品牌色板）。
//!
//! 运行：`cargo run -p yz-kernel --example gen_store_shots`
//! 产出：`docs/appstore-windows/` 下 1280×800 PNG。

use std::path::PathBuf;

use image::{Rgba, RgbaImage};

const INK: [u8; 4] = [23, 27, 31, 255];
const PAPER: [u8; 4] = [230, 227, 220, 255];
const PANEL: [u8; 4] = [244, 242, 237, 255];
const CANVAS: [u8; 4] = [237, 234, 227, 255];
const LINE: [u8; 4] = [211, 208, 200, 255];
const ACCENT: [u8; 4] = [240, 90, 54, 255];
const TEXT: [u8; 4] = [32, 36, 41, 255];
const MUTED: [u8; 4] = [119, 118, 111, 255];
const SIDEBAR_TEXT: [u8; 4] = [235, 234, 229, 255];
const WHITE: [u8; 4] = [255, 255, 255, 255];

const W: u32 = 1280;
const H: u32 = 800;

fn fill(img: &mut RgbaImage, x0: u32, y0: u32, w: u32, h: u32, c: [u8; 4]) {
    for y in y0..(y0 + h).min(img.height()) {
        for x in x0..(x0 + w).min(img.width()) {
            img.put_pixel(x, y, Rgba(c));
        }
    }
}

fn bar(img: &mut RgbaImage, x0: u32, y0: u32, w: u32, h: u32, c: [u8; 4]) {
    fill(img, x0, y0, w, h, c);
}

/// 横向渐变
fn gradient_row(img: &mut RgbaImage, x0: u32, y0: u32, w: u32, h: u32, from: [u8; 4], to: [u8; 4]) {
    for y in y0..(y0 + h).min(img.height()) {
        for x in x0..(x0 + w).min(img.width()) {
            let t = (x - x0) as f32 / w.max(1) as f32;
            let r = (from[0] as f32 * (1.0 - t) + to[0] as f32 * t) as u8;
            let g = (from[1] as f32 * (1.0 - t) + to[1] as f32 * t) as u8;
            let b = (from[2] as f32 * (1.0 - t) + to[2] as f32 * t) as u8;
            img.put_pixel(x, y, Rgba([r, g, b, 255]));
        }
    }
}

fn frame_window(img: &mut RgbaImage) {
    // 整体背景（桌面），窗口区域留白边
    fill(img, 0, 0, W, H, [216, 211, 202, 255]);
    fill(img, 24, 24, W - 48, H - 48, PAPER);
    // 左侧导航（石墨黑）
    fill(img, 24, 24, 90, H - 48, INK);
    bar(img, 40, 50, 58, 34, ACCENT);
    bar(img, 40, 96, 58, 10, SIDEBAR_TEXT);
    // 导航项
    for i in 0..3 {
        let y = 150 + i * 56;
        fill(
            img,
            36,
            y,
            66,
            40,
            if i == 0 { [49, 54, 59, 255] } else { INK },
        );
        bar(img, 48, y + 16, 30, 8, SIDEBAR_TEXT);
    }
    // 右侧设置面板
    fill(img, W - 24 - 330, 24, 330, H - 48, PANEL);
    bar(img, W - 24 - 300, 64, 240, 16, TEXT);
    bar(img, W - 24 - 300, 110, 240, 120, WHITE);
    bar(img, W - 24 - 300, 260, 120, 16, TEXT);
    // 选中比例（朱橙）
    bar(img, W - 24 - 300, 300, 70, 32, ACCENT);
    bar(img, W - 24 - 210, 300, 70, 32, WHITE);
    bar(img, W - 24 - 120, 300, 70, 32, WHITE);
    // 主按钮
    bar(img, W - 24 - 300, 420, 240, 46, ACCENT);
    // 右侧底部任务状态
    bar(img, W - 24 - 300, 600, 240, 8, MUTED);
    bar(img, W - 24 - 300, 626, 160, 8, MUTED);
}

fn shot_generate() -> RgbaImage {
    let mut img = RgbaImage::from_pixel(W, H, Rgba([216, 211, 202, 255]));
    frame_window(&mut img);

    // 中央画布
    fill(&mut img, 130, 44, W - 130 - 350 - 24, H - 88, CANVAS);
    // 示例画面：渐变天空 + 山 + 红顶小屋（示意）
    let canvas_x = 150;
    let canvas_y = 64;
    let cw = W - 150 - 350 - 44;
    let ch = H - 108;
    gradient_row(
        &mut img,
        canvas_x,
        canvas_y,
        cw,
        ch / 2,
        [186, 208, 222, 255],
        [232, 226, 210, 255],
    );
    fill(
        &mut img,
        canvas_x,
        canvas_y + ch / 2,
        cw,
        ch / 2,
        [205, 196, 180, 255],
    );
    // 山
    for i in 0..(cw / 2) {
        let x = canvas_x + i;
        let y = canvas_y + ch / 2 - i / 3;
        if y < canvas_y + ch {
            bar(&mut img, x, y, 2, canvas_y + ch - y, [143, 136, 124, 255]);
        }
    }
    // 小屋
    let hx = canvas_x + cw * 2 / 3;
    let hy = canvas_y + ch * 3 / 4 - 44;
    fill(&mut img, hx, hy, 72, 44, [196, 186, 170, 255]);
    fill(&mut img, hx + 8, hy + 12, 22, 32, TEXT);
    // 屋顶
    for i in 0..80 {
        let y = hy.saturating_sub(i);
        let half = i / 2;
        if y >= canvas_y && hx + half < canvas_x + cw && hx + 72 - half >= canvas_x {
            bar(
                &mut img,
                hx + half - 2,
                y,
                72u32.saturating_sub(half * 2),
                3,
                ACCENT,
            );
        }
    }
    img
}

fn shot_history() -> RgbaImage {
    let mut img = RgbaImage::from_pixel(W, H, Rgba([216, 211, 202, 255]));
    frame_window(&mut img);
    // 中央区域：网格卡片
    let start_x = 150;
    let start_y = 64;
    let cw = W - 150 - 350 - 44;
    let ch = H - 108;
    fill(&mut img, start_x, start_y, cw, ch, CANVAS);
    let cols = 4;
    let gap = 18;
    let card_w = (cw - gap * (cols as u32 + 1)) / cols as u32;
    let card_h = (ch - gap * 3) / 2;
    let tints: [[u8; 4]; 4] = [
        [200, 186, 160, 255],
        [182, 198, 208, 255],
        [212, 170, 150, 255],
        [188, 178, 168, 255],
    ];
    for row in 0..2 {
        for col in 0..cols {
            let x = start_x + gap + col as u32 * (card_w + gap);
            let y = start_y + gap + row as u32 * (card_h + gap);
            fill(
                &mut img,
                x,
                y,
                card_w,
                card_h,
                tints[(row * cols + col) as usize % 4],
            );
            // 模拟缩略图差异
            bar(
                &mut img,
                x + card_w / 4,
                y + card_h / 4,
                card_w / 2,
                card_h / 2,
                [217, 211, 201, 255],
            );
        }
    }
    img
}

fn save(path: &PathBuf, img: &RgbaImage) {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).unwrap();
    }
    img.save(path).expect("写入截图失败");
    println!("生成 {}", path.display());
}

fn main() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .join("docs/appstore-windows");
    save(&root.join("screenshot-generate.png"), &shot_generate());
    save(&root.join("screenshot-history.png"), &shot_history());
    println!("商店截图素材生成完成。");
}
