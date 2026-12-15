import { describe, expect, it } from "vitest";
import {
  analyzePixels,
  applyTiming,
  ensureEvenDimension,
  mulberry32,
  type StrokeSpec,
} from "./drawing-engine";

/** 造一张 64x64 的测试图：左半红色、右半蓝色，斜向明暗带 + 一块高对比黑色矩形。 */
function makePixels(width = 64, height = 64) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4;
      const band = Math.abs(x - y) < 4 ? 0 : 255;
      const base = x < width / 2 ? [200, 40, 40] : [30, 60, 210];
      // 左上角一块纯黑矩形，制造强边缘（轮廓阶段应能采样到）
      const inBlack = x >= 6 && x <= 22 && y >= 6 && y <= 22;
      data[offset] = inBlack ? 0 : base[0];
      data[offset + 1] = inBlack ? 0 : base[1];
      data[offset + 2] = band === 0 ? 240 : base[2];
      data[offset + 3] = 255;
    }
  }
  return { width, height, data };
}

describe("drawing engine", () => {
  it("同种子同结果（确定性）", () => {
    const pixels = makePixels();
    const a = analyzePixels(pixels, { detail: 0.5, seed: 7 });
    const b = analyzePixels(pixels, { detail: 0.5, seed: 7 });
    expect(a.strokes.length).toBeGreaterThan(0);
    expect(a.strokes.length).toBe(b.strokes.length);
    expect(a.strokes.map((s) => [s.x, s.y, s.r, s.color, s.angle])).toEqual(
      b.strokes.map((s) => [s.x, s.y, s.r, s.color, s.angle]),
    );
  });

  it("不同种子得到不同笔触序列", () => {
    const pixels = makePixels();
    const a = analyzePixels(pixels, { detail: 0.5, seed: 1 });
    const b = analyzePixels(pixels, { detail: 0.5, seed: 2 });
    expect(a.strokes.length).toBeGreaterThan(0);
    expect(a.strokes.map((s) => s.color).join()).not.toBe(b.strokes.map((s) => s.color).join());
  });

  it("细节强度越高，笔触越多", () => {
    const pixels = makePixels();
    const low = analyzePixels(pixels, { detail: 0.1, seed: 3 });
    const high = analyzePixels(pixels, { detail: 0.9, seed: 3 });
    expect(high.strokes.length).toBeGreaterThan(low.strokes.length);
  });

  it("三轮笔触：铺色 / 轮廓 / 细节都存在", () => {
    const pixels = makePixels();
    const result = analyzePixels(pixels, { detail: 0.8, seed: 5 });
    const phases = new Set(result.strokes.map((stroke) => stroke.phase));
    expect(phases.has("block")).toBe(true);
    expect(phases.has("contour")).toBe(true);
    expect(phases.has("detail")).toBe(true);
  });

  it("时间轴：单调递增、按绘制期结束、保持笔触顺序", () => {
    const strokes: StrokeSpec[] = Array.from({ length: 10 }, (_, index) => ({
      x: index * 4,
      y: index * 3,
      r: 4,
      color: "#336699",
      angle: index * 0.2,
      phase: "block" as const,
    }));
    const timed = applyTiming(strokes, 6, 1);
    expect(timed).toHaveLength(10);
    for (let i = 1; i < timed.length; i += 1) {
      expect(timed[i].t).toBeGreaterThanOrEqual(timed[i - 1].t);
      expect(timed[i].x).toBe(strokes[i].x);
    }
    expect(timed[timed.length - 1].t).toBeCloseTo(5, 5);
    // 改时长只改变时间，不改变最终画面顺序
    const longer = applyTiming(strokes, 8, 1);
    expect(longer[longer.length - 1].t).toBeCloseTo(7, 5);
    expect(longer.map((s) => [s.x, s.y])).toEqual(timed.map((s) => [s.x, s.y]));
  });

  it("PRNG 可复现且落在 [0,1)", () => {
    const first = mulberry32(42);
    const second = mulberry32(42);
    for (let i = 0; i < 20; i += 1) {
      const value = first();
      expect(value).toBe(second());
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });

  it("偶数像素对齐：防止奇数宽高导致 FFmpeg yuv420p 崩溃", () => {
    expect(ensureEvenDimension(541)).toBe(540);
    expect(ensureEvenDimension(960)).toBe(960);
    expect(ensureEvenDimension(65)).toBe(64);
    expect(ensureEvenDimension(33)).toBe(64);
  });

  it("细节笔触全图覆盖：顶部大片纯彩色区域不会吞掉下半张图细节", () => {
    const width = 200;
    const height = 200;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const offset = (y * width + x) * 4;
        if (y < 100) {
          // 上半部纯蓝天空（自身 RGB 通道差大，但局部无纹理差异）
          data[offset] = 30;
          data[offset + 1] = 120;
          data[offset + 2] = 240;
        } else {
          // 下半部高对比棋盘格纹理（12px 格）
          const bright = ((Math.floor(x / 12) + Math.floor(y / 12)) % 2) === 0;
          data[offset] = bright ? 240 : 20;
          data[offset + 1] = bright ? 230 : 25;
          data[offset + 2] = bright ? 210 : 30;
        }
        data[offset + 3] = 255;
      }
    }
    const result = analyzePixels({ width, height, data }, { detail: 0.5, seed: 11 });
    const detailStrokes = result.strokes.filter((s) => s.phase === "detail");
    const lowerHalfDetails = detailStrokes.filter((s) => s.y >= 100);
    expect(detailStrokes.length).toBeGreaterThan(20);
    expect(lowerHalfDetails.length / detailStrokes.length).toBeGreaterThan(0.75);
  });
});
