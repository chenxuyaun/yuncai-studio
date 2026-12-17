//! 生成默认品牌/模块图标/空态插画占位资源（符合 docs/ASSETS-REQUIRED.md 规范）。
//!
//! 运行：`cargo run -p yz-kernel --example gen_default_assets`
//! 产出：仓库根 `assets/`（branding/modules/illustrations）。均为程序化几何图形，
//! 后续美术交付后按同路径直接替换即可。

use std::path::PathBuf;

use image::{Rgba, RgbaImage};

const INK: [u8; 4] = [23, 27, 31, 255];
const PAPER: [u8; 4] = [230, 227, 220, 255];
const PANEL: [u8; 4] = [244, 242, 237, 255];
const LINE: [u8; 4] = [211, 208, 200, 255];
const ACCENT: [u8; 4] = [240, 90, 54, 255];
const SIDEBAR_TEXT: [u8; 4] = [235, 234, 229, 255];

fn px(rgba: [u8; 4]) -> Rgba<u8> {
    Rgba(rgba)
}

fn fill_rect(img: &mut RgbaImage, x0: u32, y0: u32, w: u32, h: u32, color: [u8; 4]) {
    for y in y0..(y0 + h).min(img.height()) {
        for x in x0..(x0 + w).min(img.width()) {
            img.put_pixel(x, y, px(color));
        }
    }
}

fn stroke_rect(
    img: &mut RgbaImage,
    x0: u32,
    y0: u32,
    w: u32,
    h: u32,
    thickness: u32,
    color: [u8; 4],
) {
    fill_rect(img, x0, y0, w, thickness, color);
    fill_rect(img, x0, y0 + h - thickness, w, thickness, color);
    fill_rect(img, x0, y0, thickness, h, color);
    fill_rect(img, x0 + w - thickness, y0, thickness, h, color);
}

fn stroke_line_45(img: &mut RgbaImage, x0: u32, y0: u32, len: u32, thickness: u32, color: [u8; 4]) {
    for i in 0..len {
        let x = x0 + i;
        let y = y0 + i;
        if x < img.width() && y < img.height() {
            let half = thickness / 2;
            for dy in 0..thickness {
                let yy = y + dy;
                if yy < img.height() {
                    img.put_pixel(x, yy, px(color));
                }
            }
            let _ = half;
        }
    }
}

fn save(path: &PathBuf, img: &RgbaImage) {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).unwrap();
    }
    img.save(path).expect("写入资源失败");
    println!("生成 {}", path.display());
}

fn logo_horizontal() -> RgbaImage {
    let (w, h) = (320u32, 96u32);
    let mut img = RgbaImage::from_pixel(w, h, px([0, 0, 0, 0]));
    // 石墨黑圆角基调（简化：直方）
    fill_rect(&mut img, 0, 0, 320, 96, INK);
    // 朱橙榫卯方 P
    fill_rect(&mut img, 24, 24, 40, 40, ACCENT);
    fill_rect(&mut img, 64, 24, 12, 40, SIDEBAR_TEXT);
    fill_rect(&mut img, 24, 64, 52, 12, SIDEBAR_TEXT);
    // 两个次级占位块（未来放字标）
    fill_rect(&mut img, 108, 30, 128, 14, SIDEBAR_TEXT);
    fill_rect(&mut img, 108, 52, 92, 10, [255, 255, 255, 120]);
    img
}

fn app_icon_256() -> RgbaImage {
    let size = 256u32;
    let mut img = RgbaImage::from_pixel(size, size, px(INK));
    let inset = 32;
    fill_rect(&mut img, inset, inset, 60, 60, ACCENT);
    fill_rect(&mut img, inset + 60, inset, 20, 60, SIDEBAR_TEXT);
    fill_rect(&mut img, inset, inset + 60, 80, 20, SIDEBAR_TEXT);
    fill_rect(&mut img, inset + 108, inset, 84, 84, [0, 0, 0, 0]);
    stroke_rect(&mut img, inset + 108, inset, 84, 84, 8, SIDEBAR_TEXT);
    fill_rect(&mut img, inset + 108 + 22, inset + 22, 40, 40, ACCENT);
    img
}

fn nav_icon_generate() -> RgbaImage {
    let mut img = RgbaImage::from_pixel(24, 24, px([0, 0, 0, 0]));
    stroke_rect(&mut img, 5, 5, 14, 14, 3, SIDEBAR_TEXT);
    fill_rect(&mut img, 5, 11, 14, 3, SIDEBAR_TEXT);
    fill_rect(&mut img, 11, 5, 3, 14, SIDEBAR_TEXT);
    img
}

fn nav_icon_edit() -> RgbaImage {
    let mut img = RgbaImage::from_pixel(24, 24, px([0, 0, 0, 0]));
    stroke_line_45(&mut img, 6, 14, 8, 3, SIDEBAR_TEXT);
    stroke_rect(&mut img, 4, 4, 16, 16, 3, SIDEBAR_TEXT);
    fill_rect(&mut img, 6, 17, 12, 3, SIDEBAR_TEXT);
    img
}

fn nav_icon_history() -> RgbaImage {
    let mut img = RgbaImage::from_pixel(24, 24, px([0, 0, 0, 0]));
    stroke_rect(&mut img, 4, 4, 16, 16, 3, SIDEBAR_TEXT);
    fill_rect(&mut img, 11, 7, 3, 7, SIDEBAR_TEXT);
    fill_rect(&mut img, 11, 14, 6, 3, SIDEBAR_TEXT);
    img
}

fn illustration_empty(kind: &str) -> RgbaImage {
    let (w, h) = (480u32, 360u32);
    let mut img = RgbaImage::from_pixel(w, h, px(PAPER));
    fill_rect(&mut img, 0, 0, w, h, PANEL);
    stroke_rect(&mut img, 40, 40, w - 80, h - 80, 2, LINE);
    match kind {
        "canvas" => {
            // 大画布占位：内框 + 中央交叉线
            stroke_rect(&mut img, 90, 80, w - 180, h - 160, 2, LINE);
            stroke_line_45(&mut img, 90, 80, (h - 160).min(w - 180), 2, LINE);
            fill_rect(&mut img, 90, h - 100, w - 180, 3, LINE);
        }
        "edit" => {
            stroke_rect(&mut img, 100, 90, 160, 120, 3, LINE);
            stroke_rect(&mut img, 320, 150, 40, 60, 3, ACCENT);
            stroke_line_45(&mut img, 150, 120, 60, 3, ACCENT);
        }
        "history" => {
            stroke_rect(&mut img, 120, 90, 240, 46, 3, LINE);
            stroke_rect(&mut img, 120, 156, 240, 46, 3, LINE);
            stroke_rect(&mut img, 120, 222, 200, 46, 3, LINE);
            fill_rect(&mut img, 380, 90, 20, 20, ACCENT);
        }
        _ => {}
    }
    img
}

fn main() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .join("assets");

    save(
        &root.join("branding/app-logo-horizontal.png"),
        &logo_horizontal(),
    );
    save(&root.join("branding/app-icon-256.png"), &app_icon_256());
    save(
        &root.join("modules/generate/nav-icon.png"),
        &nav_icon_generate(),
    );
    save(&root.join("modules/edit/nav-icon.png"), &nav_icon_edit());
    save(
        &root.join("modules/history/nav-icon.png"),
        &nav_icon_history(),
    );
    save(
        &root.join("illustrations/empty-canvas.png"),
        &illustration_empty("canvas"),
    );
    save(
        &root.join("illustrations/empty-edit.png"),
        &illustration_empty("edit"),
    );
    save(
        &root.join("illustrations/empty-history.png"),
        &illustration_empty("history"),
    );
    println!("默认资源生成完成。交付美术时可直接替换同路径文件。");
}
