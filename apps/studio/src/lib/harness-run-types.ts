/**
 * 任务页的数据类型（与 harness `/api/runs`、`/api/scorecard` 的形状一一对应）。
 */

/** `/api/runs` 里的一单。 */
export type Run = {
  run: string;
  workspace: string;
  /** state.json 里真正的 workspace 路径（老版本 harness 没有这个字段） */
  workspace_path?: string;
  goal: string;
  rounds: number;
  outcome: string;
  purpose?: string;
  dir: string;
  live?: boolean;
  /** state.json 里有 `halted`（解武装）：harness 停止了这一单，但记录都留着。 */
  halted?: boolean;
};

/** `/api/runs` 返回的排队项。 */
export type QueueItem = {
  run?: string;
  dir?: string;
};

/** 评估层 v0.1：harness 的 /api/scorecard 汇总（口径由后端写死）。 */
export type CategoryScore = {
  category: string;
  total: number;
  complete: number;
  finished: number;
  passRate: number;
  avgRounds: number;
  avgSeconds: number;
  firstPass: number;
  recovered: number;
  tokensTotal: number;
};

export type Scorecard = {
  total: number;
  complete: number;
  failed: number;
  blocked: number;
  budgetLimited: number;
  cancelled: number;
  unfinished: number;
  finished: number;
  halted: number;
  firstPass: number;
  recovered: number;
  passRate: number;
  avgRounds: number;
  avgSeconds: number;
  totalSeconds: number;
  tokensIn: number;
  tokensOut: number;
  tokensTotal: number;
  categories: CategoryScore[];
  workspaces: { workspace: string; runs: number }[];
};

/** 评分历史的一条（/api/scorecard/history）。 */
export type HistoryEntry = {
  ts: number;
  label: string | null;
  total: number;
  passRate: number;
  avgRounds: number;
  avgSeconds: number;
  tokensTotal: number;
};

/** 评估套件（/api/benchmarks）。 */
export type Suite = {
  id: string;
  name: string;
  description: string;
  tasks: number;
  stats?: {
    total: number;
    finished: number;
    complete: number;
    passRate: number;
    medianSeconds: number;
    tokensTotal: number;
    lastTs: number;
    firstPass?: number;
    recovered?: number;
  } | null;
};

/** 「有问题」的判定：没在跑，且解武装/失败/预算用尽/阻塞/已取消。 */
export const PROBLEM_OUTCOMES = ["failed", "budget-limited", "blocked", "cancelled"];

export function isProblemRun(run: Run): boolean {
  return !run.live && Boolean(run.halted || PROBLEM_OUTCOMES.includes(run.outcome));
}
