/**
 * 实验（非产品路径）：按差异补笔 —— Hertzmann 1998 painterly rendering 的简化版。
 *
 * 思路（对照 brush-v1 的静态三轮笔触）：
 * 1. 先用 brush-v1 的「大笔触铺色 + 中笔触轮廓」作为底稿（不含静态 detail 笔触）；
 * 2. 在低分辨率画布缓冲上重放底稿，逐格计算「参考图平均色 - 画布平均色」的误差；
 * 3. 每轮挑误差最大的格子补笔：颜色取参考图该格平均色，方向取局部灰度 Sobel 边缘，
 *    笔触画到缓冲后立刻降低该区域误差，下一轮继续补，直到笔触预算用完。
 *
 * 该模块只被 `.tmp` 对照实验脚本引用，不接入绘制页 UI；Rust 渲染器照常复用。
 */
import { analyzePixels, applyTiming, type StrokeSpec } from "./drawing-engine";

export interface DiffPixels {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface DiffResult {
  strokes: StrokeSpec[];
  baseCount: number;
  refineCount: number;
  passes: number;
}

interface Rgb {
  r: number;
  g: number;
  b: number;
}

const rgbaCell = 4;

function pixelAt(pixels: DiffPixels, x: number, y: number): Rgb {
  const px = Math.max(0, Math.min(pixels.width - 1, Math.round(x)));
  const py = Math.max(0, Math.min(pixels.height - 1, Math.round(y)));
  const offset = (py * pixels.width + px) * 4;
  return { r: pixels.data[offset], g: pixels.data[offset + 1], b: pixels.data[offset + 2] };
}

function cellAverage(pixels: DiffPixels, cx: number, cy: number, box: number): Rgb {
  let r = 0;
  let g = 0;
  let b = 0;
  let count = 0;
  const half = Math.max(1, Math.round(box / 2));
  for (let y = cy - half; y <= cy + half; y += 2) {
    for (let x = cx - half; x <= cx + half; x += 2) {
      const color = pixelAt(pixels, x, y);
      r += color.r;
      g += color.g;
      b += color.b;
      count += 1;
    }
  }
  return count ? { r: r / count, g: g / count, b: b / count } : { r: 255, g: 255, b: 255 };
}

function toHex({ r, g, b }: Rgb): string {
  const clamp = (value: number) => Math.max(0, Math.min(255, Math.round(value)));
  return `#${[clamp(r), clamp(g), clamp(b)].map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

function gray(pixels: DiffPixels, x: number, y: number): number {
  const color = pixelAt(pixels, x, y);
  return 0.299 * color.r + 0.587 * color.g + 0.114 * color.b;
}

function edgeAngle(pixels: DiffPixels, x: number, y: number): number {
  const step = 2;
  const gx = gray(pixels, x + step, y) - gray(pixels, x - step, y);
  const gy = gray(pixels, x, y + step) - gray(pixels, x, y - step);
  if (Math.abs(gx) + Math.abs(gy) < 1) return 0;
  return Math.atan2(gy, gx) + Math.PI / 2;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface CellBuffer {
  cols: number;
  rows: number;
  cell: number;
  data: Float32Array;
}

function createBuffer(width: number, height: number): CellBuffer {
  const cols = Math.ceil(width / rgbaCell);
  const rows = Math.ceil(height / rgbaCell);
  const data = new Float32Array(cols * rows * 3);
  data.fill(255);
  return { cols, rows, cell: rgbaCell, data };
}

function paintDab(buffer: CellBuffer, x: number, y: number, radius: number, color: Rgb): void {
  const cx = x / buffer.cell;
  const cy = y / buffer.cell;
  const rx = Math.max(1, radius / buffer.cell);
  const ry = rx * 0.7;
  const minX = Math.max(0, Math.floor(cx - rx));
  const maxX = Math.min(buffer.cols - 1, Math.ceil(cx + rx));
  const minY = Math.max(0, Math.floor(cy - ry));
  const maxY = Math.min(buffer.rows - 1, Math.ceil(cy + ry));
  for (let gy = minY; gy <= maxY; gy += 1) {
    for (let gx = minX; gx <= maxX; gx += 1) {
      const dx = (gx - cx) / rx;
      const dy = (gy - cy) / ry;
      const distance = Math.sqrt(dx * dx + dy * dy);
      if (distance > 1) continue;
      const alpha = Math.pow(1 - distance, 0.65) * 0.92;
      const index = (gy * buffer.cols + gx) * 3;
      buffer.data[index] = buffer.data[index] * (1 - alpha) + color.r * alpha;
      buffer.data[index + 1] = buffer.data[index + 1] * (1 - alpha) + color.g * alpha;
      buffer.data[index + 2] = buffer.data[index + 2] * (1 - alpha) + color.b * alpha;
    }
  }
}

function bufferColor(buffer: CellBuffer, gx: number, gy: number): Rgb {
  const index = (Math.max(0, Math.min(buffer.rows - 1, gy)) * buffer.cols + Math.max(0, Math.min(buffer.cols - 1, gx))) * 3;
  return { r: buffer.data[index], g: buffer.data[index + 1], b: buffer.data[index + 2] };
}

function errorAt(pixels: DiffPixels, buffer: CellBuffer, x: number, y: number): number {
  const reference = cellAverage(pixels, x, y, 6);
  const painted = bufferColor(buffer, Math.round(x / buffer.cell), Math.round(y / buffer.cell));
  const dr = reference.r - painted.r;
  const dg = reference.g - painted.g;
  const db = reference.b - painted.b;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function baseStrokes(pixels: DiffPixels, seed: number): StrokeSpec[] {
  // 用 brush-v1 的铺色 + 轮廓作底稿（detail=0 时仍有少量 detail，按 phase 过滤掉）。
  const base = analyzePixels(pixels, { detail: 0, seed });
  return base.strokes.filter((stroke) => stroke.phase !== "detail");
}

/**
 * 差异补笔：在 brush-v1 底稿上按像素误差补笔。
 * @param budget 最多补多少笔（用于和 brush-v1 的笔触预算对齐）
 */
export function analyzePixelsDifferenced(
  pixels: DiffPixels,
  opts: { seed: number; budget: number; passes?: number },
): DiffResult {
  const random = mulberry32(opts.seed + 9973);
  const base = baseStrokes(pixels, opts.seed);
  const buffer = createBuffer(pixels.width, pixels.height);
  for (const stroke of base) {
    paintDab(buffer, stroke.x, stroke.y, stroke.r, {
      r: parseInt(stroke.color.slice(1, 3), 16),
      g: parseInt(stroke.color.slice(3, 5), 16),
      b: parseInt(stroke.color.slice(5, 7), 16),
    });
  }

  const passes = opts.passes ?? 3;
  const radii = [7, 4.5, 2.8];
  const refine: StrokeSpec[] = [];
  const perPass = Math.max(1, Math.floor(opts.budget / passes));

  for (let pass = 0; pass < passes && refine.length < opts.budget; pass += 1) {
    const radius = radii[Math.min(radii.length - 1, pass)];
    const stride = pass === 0 ? 8 : pass === 1 ? 5 : 4;
    const cells: { x: number; y: number; error: number }[] = [];
    for (let y = stride; y < pixels.height - stride; y += stride) {
      for (let x = stride; x < pixels.width - stride; x += stride) {
        const error = errorAt(pixels, buffer, x, y);
        if (error > 12) cells.push({ x, y, error });
      }
    }
    cells.sort((a, b) => b.error - a.error);
    const take = Math.min(perPass, cells.length, opts.budget - refine.length);
    let placed = 0;
    for (const cell of cells) {
      if (placed >= take) break;
      // 在同一格附近做一点确定性抖动，避免所有补笔落在规则网格点。
      const jitter = stride * 0.45;
      const x = cell.x + (random() - 0.5) * jitter;
      const y = cell.y + (random() - 0.5) * jitter;
      const color = cellAverage(pixels, x, y, radius * 1.4);
      const angle = edgeAngle(pixels, x, y) + (random() - 0.5) * 0.35;
      paintDab(buffer, x, y, radius, color);
      refine.push({ x, y, r: radius * (0.9 + random() * 0.15), color: toHex(color), angle, phase: "detail" });
      placed += 1;
    }
  }

  const all = [...base, ...refine];
  return {
    strokes: applyTiming(all, 6, 1),
    baseCount: base.length,
    refineCount: refine.length,
    passes,
  };
}
