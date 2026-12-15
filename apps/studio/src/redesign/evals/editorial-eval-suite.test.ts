import { describe, expect, it } from "vitest";
import {
  compareEvalRuns,
  EDITORIAL_EVAL_CASES,
  formatEvalReport,
  runEditorialEvalSuite,
  type EvalRunSummary,
} from "./editorial-eval-suite";

describe("Chapter 8 Agent & Editorial Eval Suite", () => {
  it("contains 12 balanced evaluation cases across story-news, tech-cheatsheet, practical-guide, and ops-parse", () => {
    expect(EDITORIAL_EVAL_CASES).toHaveLength(12);
    const categories = new Set(EDITORIAL_EVAL_CASES.map((c) => c.category));
    expect(categories).toEqual(new Set(["story-news", "tech-cheatsheet", "practical-guide", "ops-parse"]));
  });

  it("passes all 12 deterministic benchmark cases cleanly with zero AI cliches or ungrounded numbers", async () => {
    const summary = await runEditorialEvalSuite({ versionTag: "v1-test" });
    expect(summary.totalCases).toBe(12);
    expect(summary.passedCases).toBe(12);
    expect(summary.passRatePct).toBe(100);
    expect(summary.clicheFreeRatePct).toBe(100);
    expect(summary.groundedFactRatePct).toBe(100);
    expect(summary.avgQualityScore).toBeGreaterThanOrEqual(85);
    expect(summary.results.every((r) => r.routeMatched && r.structuralOk)).toBe(true);
  });

  it("enforces Chapter 8 Keep vs Reject regression gate accurately", async () => {
    const baseline = await runEditorialEvalSuite({ versionTag: "v1" });
    const improved: EvalRunSummary = {
      ...baseline,
      versionTag: "v2-win",
      avgQualityScore: Math.min(100, baseline.avgQualityScore + 2.5),
    };
    const keepReport = compareEvalRuns(baseline, improved);
    expect(keepReport.verdict).toBe("keep");
    expect(keepReport.regressionReasons).toHaveLength(0);

    const regressed: EvalRunSummary = {
      ...baseline,
      versionTag: "v2-bad",
      passedCases: baseline.passedCases - 1,
      passRatePct: 91.7,
      avgQualityScore: baseline.avgQualityScore - 4,
      results: baseline.results.map((r, i) => (i === 0 ? { ...r, passed: false, qualityScore: 60 } : r)),
    };
    const rejectReport = compareEvalRuns(baseline, regressed);
    expect(rejectReport.verdict).toBe("reject");
    expect(rejectReport.newlyFailedCases).toEqual([baseline.results[0].id]);
    expect(rejectReport.regressionReasons.length).toBeGreaterThanOrEqual(2);

    const formatted = formatEvalReport(regressed, rejectReport);
    expect(formatted).toContain("REJECT（触发回归闸门拦截）");
    expect(formatted).toContain(baseline.results[0].id);
  });
});
