//! 画布图片工具：裁剪 / 旋转 / 拆分 / 放大。
//!
//! 为什么放在 Rust 而不是浏览器 Canvas：
//! - 资产图走 `asset://` 协议，跨源画进 canvas 会被 taint，`toBlob()` 直接抛 SecurityError；
//! - 桌面端本来就把 `image` crate 当依赖（生成链路已在用），这里不新增依赖；
//! - 变换完写回 `<dataDir>/assets/`，与生成结果同一套路径规则，历史/画布都能直接引用。
//!
//! 纯变换函数（[`transform`]）不碰磁盘，便于单测；落盘由命令层做。

use std::path::Path;

use image::{DynamicImage, GenericImageView, ImageFormat, imageops::FilterType};
use serde::{Deserialize, Serialize};
use yz_kernel::{ImageOperation, UserData};

/// 一次图片变换。前端按 `{ "kind": "crop", ... }` 传。
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ImageOp {
    /// 源图像素坐标（不是屏幕坐标）
    Crop {
        x: u32,
        y: u32,
        width: u32,
        height: u32,
    },
    /// 只接受 90 / 180 / 270（负角度按顺时针折算）
    Rotate { degrees: i32 },
    /// 等分切块，最多 12 × 12 = 144 块
    Split { rows: u32, columns: u32 },
    /// 本地插值放大：2 / 3 / 4 倍
    Upscale { factor: u32 },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImagePiece {
    pub path: String,
    pub width: u32,
    pub height: u32,
}

/// 输出边长上限：再大就不是图片工具，是内存炸弹。
const MAX_EDGE: u32 = 8192;
const MAX_GRID: u32 = 12;

/// 纯变换：不读写磁盘，单测直接调它。
pub fn transform(source: &DynamicImage, op: &ImageOp) -> Result<Vec<DynamicImage>, String> {
    let (width, height) = source.dimensions();
    match op {
        ImageOp::Crop {
            x,
            y,
            width: crop_width,
            height: crop_height,
        } => {
            if *crop_width == 0 || *crop_height == 0 {
                return Err("裁剪区域不能是 0".to_owned());
            }
            // 允许前端带一点浮点误差，越界就夹到图内，而不是直接失败
            let left = (*x).min(width.saturating_sub(1));
            let top = (*y).min(height.saturating_sub(1));
            let right = left.saturating_add(*crop_width).min(width);
            let bottom = top.saturating_add(*crop_height).min(height);
            let (w, h) = (right - left, bottom - top);
            if w < 2 || h < 2 {
                return Err("裁剪区域太小".to_owned());
            }
            Ok(vec![source.crop_imm(left, top, w, h)])
        }
        ImageOp::Rotate { degrees } => {
            let normalized = degrees.rem_euclid(360);
            let rotated = match normalized {
                90 => source.rotate90(),
                180 => source.rotate180(),
                270 => source.rotate270(),
                _ => return Err(format!("旋转角度必须是 90 的倍数，收到 {degrees}")),
            };
            Ok(vec![rotated])
        }
        ImageOp::Split { rows, columns } => {
            if *rows == 0 || *columns == 0 {
                return Err("拆分行列数至少为 1".to_owned());
            }
            if *rows > MAX_GRID || *columns > MAX_GRID {
                return Err(format!("拆分最多 {MAX_GRID}×{MAX_GRID}"));
            }
            let cell_w = width / columns;
            let cell_h = height / rows;
            if cell_w < 2 || cell_h < 2 {
                return Err("图片太小，拆不出这么多块".to_owned());
            }
            let mut pieces = Vec::with_capacity((rows * columns) as usize);
            for row in 0..*rows {
                for column in 0..*columns {
                    let left = column * cell_w;
                    let top = row * cell_h;
                    // 最后一行/列吃掉余数，保证拼回去不缺边
                    let w = if column + 1 == *columns {
                        width - left
                    } else {
                        cell_w
                    };
                    let h = if row + 1 == *rows {
                        height - top
                    } else {
                        cell_h
                    };
                    pieces.push(source.crop_imm(left, top, w, h));
                }
            }
            Ok(pieces)
        }
        ImageOp::Upscale { factor } => {
            if !(2..=4).contains(factor) {
                return Err(format!("放大倍数只支持 2–4，收到 {factor}"));
            }
            let next_w = width.saturating_mul(*factor);
            let next_h = height.saturating_mul(*factor);
            if next_w > MAX_EDGE || next_h > MAX_EDGE {
                return Err(format!("放大后超过 {MAX_EDGE}px，请先裁剪"));
            }
            Ok(vec![source.resize_exact(
                next_w,
                next_h,
                FilterType::Lanczos3,
            )])
        }
    }
}

/// 把变换结果落成资产文件，返回画布可用的路径与尺寸。
pub fn save_pieces(data: &UserData, pieces: Vec<DynamicImage>) -> Result<Vec<ImagePiece>, String> {
    data.ensure_assets_dir()
        .map_err(|error| format!("无法创建资产目录：{error}"))?;
    let mut out = Vec::with_capacity(pieces.len());
    for piece in pieces {
        let (width, height) = piece.dimensions();
        let path = data.allocate_asset_path(ImageOperation::Edit, "png");
        piece
            .save_with_format(&path, ImageFormat::Png)
            .map_err(|error| format!("写入图片失败：{error}"))?;
        out.push(ImagePiece {
            path: path.to_string_lossy().to_string(),
            width,
            height,
        });
    }
    Ok(out)
}

/// 命令层入口：读源图 → 变换 → 落盘。
pub fn apply(data: &UserData, source: &Path, op: ImageOp) -> Result<Vec<ImagePiece>, String> {
    if !source.is_file() {
        return Err(format!("找不到源图片：{}", source.display()));
    }
    let image = image::open(source).map_err(|error| format!("读不了这张图：{error}"))?;
    let pieces = transform(&image, &op)?;
    save_pieces(data, pieces)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgba, RgbaImage};

    fn sample(width: u32, height: u32) -> DynamicImage {
        let mut image = RgbaImage::new(width, height);
        for (x, y, pixel) in image.enumerate_pixels_mut() {
            *pixel = Rgba([(x % 256) as u8, (y % 256) as u8, 128, 255]);
        }
        DynamicImage::ImageRgba8(image)
    }

    #[test]
    fn crop_keeps_requested_size_and_clamps_edges() {
        let source = sample(100, 80);
        let pieces = transform(
            &source,
            &ImageOp::Crop {
                x: 10,
                y: 20,
                width: 30,
                height: 40,
            },
        )
        .unwrap();
        assert_eq!(pieces[0].dimensions(), (30, 40));

        // 越界请求被夹到图内，而不是 panic 或生成空图
        let clamped = transform(
            &source,
            &ImageOp::Crop {
                x: 90,
                y: 70,
                width: 50,
                height: 50,
            },
        )
        .unwrap();
        assert_eq!(clamped[0].dimensions(), (10, 10));
    }

    #[test]
    fn rotate_swaps_dimensions_and_rejects_bad_angle() {
        let source = sample(100, 80);
        let rotated = transform(&source, &ImageOp::Rotate { degrees: 90 }).unwrap();
        assert_eq!(rotated[0].dimensions(), (80, 100));
        let negative = transform(&source, &ImageOp::Rotate { degrees: -90 }).unwrap();
        assert_eq!(negative[0].dimensions(), (80, 100));
        assert!(transform(&source, &ImageOp::Rotate { degrees: 45 }).is_err());
    }

    #[test]
    fn split_produces_rows_times_columns_and_keeps_remainder() {
        let source = sample(100, 80);
        let pieces = transform(
            &source,
            &ImageOp::Split {
                rows: 2,
                columns: 2,
            },
        )
        .unwrap();
        assert_eq!(pieces.len(), 4);
        assert_eq!(pieces[0].dimensions(), (50, 40));
        // 奇数尺寸：最后一行/列吃掉余数
        let odd = transform(
            &sample(101, 81),
            &ImageOp::Split {
                rows: 3,
                columns: 2,
            },
        )
        .unwrap();
        let total_w: u32 = (0..2).map(|c| odd[c].width()).sum();
        assert_eq!(total_w, 101);
        assert_eq!(odd[0].height() * 2 + odd[4].height(), 81);
    }

    #[test]
    fn upscale_doubles_and_guards_limits() {
        let source = sample(100, 80);
        let up = transform(&source, &ImageOp::Upscale { factor: 2 }).unwrap();
        assert_eq!(up[0].dimensions(), (200, 160));
        assert!(transform(&source, &ImageOp::Upscale { factor: 5 }).is_err());
        // 4096 × 2 = 8192 允许；4097 × 2 拒绝
        assert!(transform(&sample(4097, 10), &ImageOp::Upscale { factor: 2 }).is_err());
    }
}
