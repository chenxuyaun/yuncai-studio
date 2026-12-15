import { describe, expect, it } from "vitest";

import {
  contentReviewCandidates,
  formatCheckupRange,
  repairDisabledReason,
  sortFindings,
  summarizeFindings,
  verdictLabel,
} from "./video-checkup";
import type { CheckupFindingView, CheckupRepairOptionView, StoryShotView } from "./story-video-api";

function finding(severity: CheckupFindingView["severity"], id: string): CheckupFindingView {
  return {
    id,
    category: "visual",
    severity,
    code: id.toUpperCase(),
    summary: id,
    remediation: "",
  };
}

const freeRepair: CheckupRepairOptionView = {
  id: "loudnorm",
  level: "L2",
  label: "响度归一",
  free: true,
  changesDuration: false,
  description: "",
};

describe("video checkup helpers", () => {
  it("sorts blockers before warns and infos", () => {
    const sorted = sortFindings([finding("info", "i"), finding("blocker", "b"), finding("warn", "w")]);
    expect(sorted.map((item) => item.severity)).toEqual(["blocker", "warn", "info"]);
  });

  it("summarizes severity counts", () => {
    expect(
      summarizeFindings([finding("blocker", "b"), finding("warn", "w1"), finding("warn", "w2")]),
    ).toEqual({ blockers: 1, warns: 2, infos: 0 });
  });

  it("formats ranges with graceful partial values", () => {
    expect(formatCheckupRange(1.234, 2.5)).toBe("1.23–2.50s");
    expect(formatCheckupRange(1.2, null)).toBe("1.20s 起");
    expect(formatCheckupRange(null, 2)).toBe("到 2.00s");
    expect(formatCheckupRange(null, null)).toBe("");
  });

  it("labels verdicts in user language", () => {
    expect(verdictLabel("PASS")).toBe("通过");
    expect(verdictLabel("PASS_WITH_WARNINGS")).toBe("有警告");
    expect(verdictLabel("REPAIR_REQUIRED")).toBe("需要修复");
    expect(verdictLabel("HUMAN_REVIEW_REQUIRED")).toBe("需要人工确认");
    expect(verdictLabel("SOMETHING_ELSE")).toBe("SOMETHING_ELSE");
  });

  it("disables repairs while busy or when paid", () => {
    expect(repairDisabledReason(freeRepair, false)).toBeNull();
    expect(repairDisabledReason(freeRepair, true)).toContain("正在执行");
    expect(repairDisabledReason({ ...freeRepair, free: false }, false)).toContain("付费");
  });

  it("only suggests content review for shots that have video but no JEV report", () => {
    const shot = (
      id: string,
      hasVideo: boolean,
      hasReport: boolean,
    ) =>
      ({
        shotId: id,
        episodeShotOrder: 1,
        previewVideoPath: hasVideo ? "x.mp4" : null,
        takes: [],
        latestJevReport: hasReport ? { verdict: "PASS" } : null,
      }) as unknown as StoryShotView;
    const candidates = contentReviewCandidates([
      shot("a", true, false),
      shot("b", true, true),
      shot("c", false, false),
    ]);
    expect(candidates.map((item) => item.shotId)).toEqual(["a"]);
  });
});
