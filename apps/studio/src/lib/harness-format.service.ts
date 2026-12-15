/**
 * harness 页面的展示层类型与格式化（纯函数）。
 *
 * 这些函数只回答「这个数字怎么显示」，不碰网络与状态：
 * token/秒数/时长格式化、首轮通过率口径、另存失败分类、事件行摘要、实时进度文案。
 */

import type { HarnessLive } from "./api";

/** 一条验收证据（来自 round 的 acceptance 结果）。 */
export type Evidence = {
  acceptance_id: string;
  cmd?: string;
  path?: string;
  bytes?: number | null;
  min_bytes?: number | null;
  kind?: string;
  exit?: number | null;
  expect_exit?: number | null;
  ok?: boolean;
  stdout_tail?: string;
  timed_out?: boolean;
  /** 阶段门：这条证据属于哪个阶段（套件 stages 的 id）。 */
  stage?: string;
  /** 阶段门：被前一阶段挡住、没有执行。 */
  skipped?: boolean;
  reason?: string;
};

/** 一轮的结论。 */
export type Round = {
  n: number;
  verdict: string;
  seconds?: number;
  evidence?: Evidence[];
  summary?: string;
};

/** `/api/run` 返回的详情。 */
export type Detail = {
  run_id?: string;
  outcome?: string;
  mode?: string;
  events?: number;
  rounds?: Round[];
  diagnose?: { ok?: boolean | null; problems?: { code: string; severity: string; detail: string }[] };
  tokens?: { input?: number; output?: number; total?: number };
  halted?: { reason?: string; tokens?: number; cap?: number; round?: number } | null;
  run_dir?: string;
  error?: string;
};

/** outcome → 中文 + 配色。 */
export const outcomeLabel: Record<string, { text: string; cls: string }> = {
  complete: { text: "完成", cls: "text-emerald-600 bg-emerald-50" },
  failed: { text: "失败", cls: "text-red-600 bg-red-50" },
  blocked: { text: "阻塞", cls: "text-amber-700 bg-amber-50" },
  "budget-limited": { text: "预算用尽", cls: "text-amber-700 bg-amber-50" },
  aborted: { text: "未开始", cls: "text-fg-muted bg-surface" },
  cancelled: { text: "已移除", cls: "text-fg-muted bg-surface" },
};

/** 大数字缩写（1.2M / 34.5k）。 */
export function formatTokens(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return `${Math.round(value)}`;
}

/** 套件首轮通过率 + 难度判定（与报告/校准快照同一口径）。 */
export function formatFirstPass(stats: { finished: number; firstPass?: number }): string {
  if (!stats.finished) return "首轮 -";
  if (stats.finished < 3) {
    return `首轮 ${stats.firstPass ?? 0}/${stats.finished}（样本不足）`;
  }
  const rate = Math.round(((stats.firstPass ?? 0) / stats.finished) * 100);
  const verdict = rate >= 90 ? "太简单" : rate < 40 ? "偏难" : "可接受";
  return `首轮 ${rate}%（${verdict}）`;
}

/** 秒 → 紧凑格式（45s / 2m30s）。 */
export function formatSeconds(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0s";
  if (value < 60) return `${Math.round(value)}s`;
  const minutes = Math.floor(value / 60);
  const seconds = Math.round(value % 60);
  return seconds ? `${minutes}m${seconds}s` : `${minutes}m`;
}

/** 秒 → 人话（进到分钟就不显示小数）。 */
export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `约 ${total} 秒`;
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return rest > 0 ? `约 ${minutes} 分 ${rest} 秒` : `约 ${minutes} 分`;
}

/** Tauri 命令抛出来的错误可能是字符串、Error 或别的东西：统一成一句话。 */
export function errorMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * 另存失败的原因分类（只用来决定「跳过」还是「算失败」还是「换扁平布局」）：
 * - missing-source：源文件不存在（report.html/diff 可能没生成）→ 跳过，不算失败；
 * - no-dir：目标父目录不存在（save_as 只 copy、不建目录）→ 换扁平文件名重试；
 * - other：真失败（权限、磁盘…）→ 算失败并把原文带回去。
 */
export function copyErrorKind(message: string): "missing-source" | "no-dir" | "other" {
  const text = message.toLowerCase();
  if (/os error 3\b/.test(text) || text.includes("找不到指定的路径") || text.includes("cannot find the path")) {
    return "no-dir";
  }
  if (/os error 2\b/.test(text) || text.includes("找不到指定的文件") || text.includes("cannot find the file")) {
    return "missing-source";
  }
  return "other";
}

/** events.jsonl 的一行 → 事件类型 + 一小段摘要。解析不了就原样当一行文本，不吞掉。 */
export function eventFromRaw(raw: string, index: number): { key: string; type: string; summary: string } {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const type = typeof parsed.type === "string" ? parsed.type : "event";
    const seq = typeof parsed.seq === "number" ? `#${parsed.seq}` : `#${index}`;
    const bits: string[] = [];
    if (typeof parsed.time === "string" && parsed.time) bits.push(parsed.time.replace("T", " "));
    const data = (parsed.data ?? {}) as Record<string, unknown>;
    for (const [key, value] of Object.entries(data)) {
      if (bits.length >= 5) break;
      if (value === null || value === undefined) continue;
      const text =
        typeof value === "string"
          ? value
          : typeof value === "number" || typeof value === "boolean"
            ? String(value)
            : JSON.stringify(value);
      // 路径之类太长的值不塞进这一行摘要，鼠标悬停看原文。
      if (!text || text.length > 80) continue;
      bits.push(`${key}=${text}`);
    }
    return { key: seq, type, summary: bits.join(" · ") };
  } catch {
    return { key: `#${index}`, type: "line", summary: raw.slice(0, 240) };
  }
}

/**
 * 实时那一行：第 x/y 轮 · 已完成 n 轮 · 平均 x s/轮 · 预计还需 …
 *
 * 没有任何已完成的轮次时不编数字 —— 只写「还没有完成的轮次，时长未知」。
 * 轮数上限 / 已开始轮次来自 `/api/live`，每轮耗时来自 `/api/run` 的 rounds。
 */
export function liveLine(
  live: HarnessLive,
  rounds: Round[],
): string {
  const started = typeof live.rounds_started === "number" ? live.rounds_started : null;
  const max = typeof live.max_rounds === "number" ? live.max_rounds : null;
  const completed = rounds.length;
  const roundText = started === null ? "轮次未知" : max ? `第 ${started}/${max} 轮` : `第 ${started} 轮`;
  const doneText = `已完成 ${completed} 轮`;

  const seconds = rounds
    .map((round) => round.seconds)
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value) && value > 0);
  if (completed === 0 || seconds.length === 0) {
    return `${roundText} · ${doneText} · 还没有完成的轮次，时长未知`;
  }

  const avg = seconds.reduce((sum, value) => sum + value, 0) / seconds.length;
  const avgText = `平均 ${avg >= 10 ? Math.round(avg) : avg.toFixed(1)} s/轮`;

  if (live.outcome) {
    return `${roundText} · ${doneText} · ${avgText} · 已结束（${live.outcome}）`;
  }
  if (started === null || max === null) {
    return `${roundText} · ${doneText} · ${avgText} · 预计还需：轮数上限未知`;
  }
  const remaining = max - started;
  if (remaining <= 0) {
    return `${roundText} · ${doneText} · ${avgText} · 预计还需：最后一轮进行中`;
  }
  return `${roundText} · ${doneText} · ${avgText} · 预计还需 ${formatDuration(remaining * avg)}`;
}


