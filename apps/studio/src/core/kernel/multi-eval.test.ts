import { describe, expect, it } from "vitest";
import { evaluateVisionCritique } from "./multi-eval";

describe("evaluateVisionCritique", () => {
  it("passes cleanly when score is high and no issues are reported", () => {
    const res = evaluateVisionCritique({ score: 88, passed: true, issues: [] }, true);
    expect(res.passed).toBe(true);
    expect(res.rootCause).toBe("none");
    expect(res.overall).toBeGreaterThanOrEqual(85);
  });

  it("attributes typography root cause when watermark or garbled text is flagged", () => {
    const res = evaluateVisionCritique({
      score: 72,
      passed: false,
      issues: ["画面右下角存在文字水印与乱码"],
    });
    expect(res.passed).toBe(false);
    expect(res.rootCause).toBe("typography");
    expect(res.scores.typographyClarity).toBeLessThan(res.scores.aesthetics);
  });

  it("clamps extreme scores safely within [20, 100]", () => {
    const low = evaluateVisionCritique({ score: -10, passed: false, issues: ["构图杂乱", "手指畸形"] });
    expect(low.passed).toBe(false);
    expect(low.scores.aesthetics).toBe(20);
    expect(low.scores.deliverableIntegrity).toBe(20);

    const high = evaluateVisionCritique({ score: 150, passed: true, issues: [] }, false);
    expect(high.passed).toBe(true);
    expect(high.overall).toBe(100);

    const highAnchored = evaluateVisionCritique({ score: 100, passed: true, issues: [] }, true);
    expect(highAnchored.scores.consistency).toBe(100);
    expect(highAnchored.overall).toBe(100);
  });
});
