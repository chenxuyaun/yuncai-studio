/**
 * 参考图绘制动画 · 受控算法（版本 brush-v1）
 *
 * 职责：读参考图像素 → 分析颜色/明暗/边缘 → 生成三轮笔触（大笔触铺色、
 * 中笔触轮廓、小笔触细节）。输出「笔触规格」（不含时间），时间轴由
 * `applyTiming` 按时长统一计算，预览与导出共用同一份数据与公式。
 *
 * 确定性：所有随机取样走 mulberry32(seed)，同一张图 + 同一 seed + 同一参数
 * 得到完全相同的笔触顺序与颜色（Rust 端只按 t 回放，不再取样）。
 */

export type DrawingPhase = "block" | "contour" | "detail";

/** 不含时间的笔触规格（生成阶段）。 */
export interface StrokeSpec {
  x: number;
  y: number;
  r: number;
  /** "#rrggbb" */
  color: string;
  /** 椭圆长轴方向（弧度） */
  angle: number;
  phase: DrawingPhase;
}

/** 带出现时间的笔触（导出与预览用）。 */
export interface BrushStroke extends StrokeSpec {
  /** 出现时间（秒） */
  t: number;
}

export interface AnalyzeOptions {
  /** 细节强度 0..1（默认 0.5） */
  detail: number;
  seed: number;
}

export interface AnalyzeResult {
  width: number;
  height: number;
  strokes: StrokeSpec[];
}

export const DRAWING_ALGORITHM_VERSION = "brush-v1";

/** 确定性 PRNG（mulberry32）——同种子同序列。 */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function toHex(r: number, g: number, b: number): string {
  const clamp = (value: number) => Math.max(0, Math.min(255, Math.round(value)));
  return `#${clamp(r).toString(16).padStart(2, "0")}${clamp(g).toString(16).padStart(2, "0")}${clamp(b).toString(16).padStart(2, "0")}`;
}

/** 兼容取色：来自 ImageData 的 RGB。 */
type Rgb = [number, number, number];

interface Pixels {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

function pixelAt(pixels: Pixels, x: number, y: number): Rgb {
  const px = Math.max(0, Math.min(pixels.width - 1, Math.round(x)));
  const py = Math.max(0, Math.min(pixels.height - 1, Math.round(y)));
  const offset = (py * pixels.width + px) * 4;
  return [pixels.data[offset], pixels.data[offset + 1], pixels.data[offset + 2]];
}

/** 区域平均色（步长 2 采样，够用且快）。 */
function averageColor(pixels: Pixels, cx: number, cy: number, size: number): Rgb {
  const half = Math.max(1, Math.round(size / 2));
  let r = 0;
  let g = 0;
  let b = 0;
  let count = 0;
  for (let y = cy - half; y <= cy + half; y += 2) {
    for (let x = cx - half; x <= cx + half; x += 2) {
      const [pr, pg, pb] = pixelAt(pixels, x, y);
      r += pr;
      g += pg;
      b += pb;
      count += 1;
    }
  }
  if (count === 0) return [255, 255, 255];
  return [r / count, g / count, b / count];
}

/** 灰度图（降采样 step 倍），用于边缘分析。 */
function gray(pixels: Pixels, step: number): { width: number; height: number; data: Float32Array } {
  const width = Math.max(1, Math.floor(pixels.width / step));
  const height = Math.max(1, Math.floor(pixels.height / step));
  const data = new Float32Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = pixelAt(pixels, x * step, y * step);
      data[y * width + x] = 0.299 * r + 0.587 * g + 0.114 * b;
    }
  }
  return { width, height, data };
}

/** 对齐偶数像素（libx264 + yuv420p 要求宽高均为偶数），下限 64。 */
export function ensureEvenDimension(value: number, min = 64): number {
  const clamped = Math.max(min, Math.round(value));
  return clamped % 2 === 0 ? clamped : clamped - 1;
}

/** 读取图片像素：保持原图比例，长边缩到目标值（不放大），且宽高强制对齐偶数防导出崩 FFmpeg。 */
export function readImagePixels(image: CanvasImageSource, srcWidth: number, srcHeight: number, maxEdge = 960): Pixels {
  const scale = Math.min(1, maxEdge / Math.max(srcWidth, srcHeight));
  const width = ensureEvenDimension(srcWidth * scale, 64);
  const height = ensureEvenDimension(srcHeight * scale, 64);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("无法创建画布上下文（浏览器环境不支持 Canvas 2D）");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);
  const imageData = context.getImageData(0, 0, width, height);
  return { width, height, data: imageData.data };
}

/** 由像素生成三轮笔触（不含时间）。 */
export function analyzePixels(pixels: Pixels, options: AnalyzeOptions): AnalyzeResult {
  const random = mulberry32(options.seed);
  const detail = Math.max(0, Math.min(1, options.detail));
  const { width, height } = pixels;
  const strokes: StrokeSpec[] = [];

  // ── 第一轮：大笔触铺色（低分辨率网格取色，半径大，覆盖整张画布）──
  const blockCell = Math.max(40, Math.round(Math.max(width, height) / 14));
  const blockCols = Math.ceil(width / blockCell) + 1;
  const blockRows = Math.ceil(height / blockCell) + 1;
  const blockStrokes: StrokeSpec[] = [];
  for (let row = 0; row < blockRows; row += 1) {
    for (let col = 0; col < blockCols; col += 1) {
      const cx = Math.min(width - 1, col * blockCell + blockCell / 2 + (random() - 0.5) * blockCell * 0.25);
      const cy = Math.min(height - 1, row * blockCell + blockCell / 2 + (random() - 0.5) * blockCell * 0.25);
      const [r, g, b] = averageColor(pixels, cx, cy, blockCell * 1.6);
      blockStrokes.push({
        x: cx,
        y: cy,
        r: blockCell * (0.9 + random() * 0.12),
        color: toHex(r, g, b),
        angle: random() * Math.PI,
        phase: "block",
      });
    }
  }
  // 打散铺色顺序，避免从上到下"刷墙"的机械感（顺序仍由同一 seed 决定）。
  for (let i = blockStrokes.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const tmp = blockStrokes[i];
    blockStrokes[i] = blockStrokes[j];
    blockStrokes[j] = tmp;
  }
  strokes.push(...blockStrokes);

  // ── 第二轮：中笔触建立轮廓（Sobel 边缘方向 + 沿边走向，打散绘制顺序）──
  const edgeStep = 4;
  const edges = gray(pixels, edgeStep);
  const ew = edges.width;
  const eh = edges.height;
  let sum = 0;
  for (let i = 0; i < edges.data.length; i += 1) sum += edges.data[i];
  const mean = sum / Math.max(1, edges.data.length);
  const sampleStep = 12;
  const contourChance = 0.35 + detail * 0.6;
  const contourStrokes: StrokeSpec[] = [];
  for (let y = sampleStep; y < height - sampleStep; y += sampleStep) {
    for (let x = sampleStep; x < width - sampleStep; x += sampleStep) {
      const ex = Math.min(ew - 1, Math.max(0, Math.round(x / edgeStep)));
      const ey = Math.min(eh - 1, Math.max(0, Math.round(y / edgeStep)));
      const idx = ey * ew + ex;
      const last = ew * eh - 1;
      const gx =
        edges.data[Math.min(last, idx + 1)] - edges.data[Math.max(0, idx - 1)];
      const gy =
        edges.data[Math.min(last, idx + ew)] - edges.data[Math.max(0, idx - ew)];
      const magnitude = Math.hypot(gx, gy);
      if (magnitude < mean * 0.35 + 4) continue;
      if (random() > contourChance) continue;
      const [r, g, b] = averageColor(pixels, x, y, 10);
      contourStrokes.push({
        x: x + (random() - 0.5) * 8,
        y: y + (random() - 0.5) * 8,
        r: 8 + random() * 5,
        color: toHex(r, g, b),
        // 沿边缘方向（垂直于梯度）落笔
        angle: Math.atan2(gy, gx) + Math.PI / 2,
        phase: "contour",
      });
    }
  }
  for (let i = contourStrokes.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const tmp = contourStrokes[i];
    contourStrokes[i] = contourStrokes[j];
    contourStrokes[j] = tmp;
  }

  // ── 第三轮：小笔触补细节（全图均匀采集真实邻域色差，避免顶部耗尽配额导致下半图零细节）──
  const detailStep = 8;
  const maxDetail = 260 + Math.round(detail * 1200);
  const detailCandidates: StrokeSpec[] = [];
  for (let y = detailStep; y < height - detailStep; y += detailStep) {
    for (let x = detailStep; x < width - detailStep; x += detailStep) {
      const [r, g, b] = averageColor(pixels, x, y, 4);
      const [rx, gx, bx] = averageColor(pixels, x + detailStep, y, 4);
      const [ry, gy, by] = averageColor(pixels, x, y + detailStep, 4);
      const spreadX = Math.abs(r - rx) + Math.abs(g - gx) + Math.abs(b - bx);
      const spreadY = Math.abs(r - ry) + Math.abs(g - gy) + Math.abs(b - by);
      const spread = Math.max(spreadX, spreadY);
      if (spread < 18) continue;
      detailCandidates.push({
        x: x + (random() - 0.5) * 6,
        y: y + (random() - 0.5) * 6,
        r: 3 + random() * 3,
        color: toHex(r, g, b),
        angle: random() * Math.PI,
        phase: "detail",
      });
    }
  }
  for (let i = detailCandidates.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const tmp = detailCandidates[i];
    detailCandidates[i] = detailCandidates[j];
    detailCandidates[j] = tmp;
  }
  const detailTarget = Math.min(maxDetail, Math.max(0, Math.round(detailCandidates.length * (0.25 + detail * 0.75))));
  const remainingForContour = Math.max(0, 4000 - blockStrokes.length - detailTarget);
  strokes.push(...contourStrokes.slice(0, remainingForContour));
  strokes.push(...detailCandidates.slice(0, detailTarget));

  return { width, height, strokes: strokes.slice(0, 4000) };
}

/**
 * 给笔触分配出现时间：绘制期 = 总时长 - 停留；保持顺序不变，
 * 只重新排布播放时间（改时长不改变最终画面与笔触顺序）。
 */
export function applyTiming(
  strokes: StrokeSpec[],
  durationSec: number,
  holdSec: number,
): BrushStroke[] {
  const hold = Math.max(0, Math.min(holdSec, durationSec - 0.5));
  const drawingSec = Math.max(0.5, durationSec - hold);
  const total = strokes.length;
  return strokes.map((stroke, index) => ({
    ...stroke,
    t: total === 0 ? 0 : (drawingSec * (index + 1)) / total,
  }));
}

/** 与 Rust 端 paint_stroke 对应的软笔刷绘制（预览用）。 */
export function paintStroke(
  context: CanvasRenderingContext2D,
  stroke: BrushStroke | StrokeSpec,
  scale = 1,
): void {
  const major = stroke.r * 1.5 * scale;
  const minor = stroke.r * 0.7 * scale;
  if (major <= 0.2) return;
  context.save();
  context.translate(stroke.x * scale, stroke.y * scale);
  context.rotate(stroke.angle);
  context.scale(major, minor);
  const gradient = context.createRadialGradient(0.3, 0, 0, 0, 0, 1);
  gradient.addColorStop(0, stroke.color);
  gradient.addColorStop(0.75, stroke.color);
  gradient.addColorStop(1, "rgba(0,0,0,0)");
  context.globalAlpha = 0.92;
  context.fillStyle = gradient;
  context.beginPath();
  context.arc(0, 0, 1, 0, Math.PI * 2);
  context.fill();
  context.restore();
}
