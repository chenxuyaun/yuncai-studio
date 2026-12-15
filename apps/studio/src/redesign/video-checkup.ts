import type {
  CheckupFindingView,
  CheckupRepairOptionView,
  StoryShotView,
} from "./story-video-api";

const SEVERITY_ORDER: Record<string, number> = { blocker: 0, warn: 1, info: 2 };

export function sortFindings(findings: CheckupFindingView[]): CheckupFindingView[] {
  return [...findings].sort(
    (a, b) => (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9),
  );
}

export function summarizeFindings(findings: CheckupFindingView[]): {
  blockers: number;
  warns: number;
  infos: number;
} {
  return {
    blockers: findings.filter((item) => item.severity === "blocker").length,
    warns: findings.filter((item) => item.severity === "warn").length,
    infos: findings.filter((item) => item.severity === "info").length,
  };
}

export function formatCheckupRange(
  start?: number | null,
  end?: number | null,
): string {
  if (start == null && end == null) return "";
  if (start != null && end != null) return `${start.toFixed(2)}–${end.toFixed(2)}s`;
  if (start != null) return `${start.toFixed(2)}s 起`;
  return `到 ${end?.toFixed(2)}s`;
}

export function verdictLabel(verdict: string): string {
  if (verdict === "PASS") return "通过";
  if (verdict === "PASS_WITH_WARNINGS") return "有警告";
  if (verdict === "REPAIR_REQUIRED") return "需要修复";
  if (verdict === "HUMAN_REVIEW_REQUIRED") return "需要人工确认";
  return verdict;
}

export function repairDisabledReason(
  option: CheckupRepairOptionView,
  busy: boolean,
): string | null {
  if (busy) return "正在执行其他操作";
  if (!option.free) return "付费修复尚未接入，先导出任务或用现有生成工具处理";
  return null;
}

/** 有视频 take、但还没有 JEV 内容报告的镜头：用于「补跑内容质检」。 */
export function contentReviewCandidates(shots: StoryShotView[]): StoryShotView[] {
  return shots.filter((shot) => {
    const hasVideo =
      Boolean(shot.previewVideoPath) ||
      (shot.takes ?? []).some((take) => Boolean(take.videoPath));
    return hasVideo && !shot.latestJevReport;
  });
}
