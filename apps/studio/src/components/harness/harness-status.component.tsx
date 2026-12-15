/**
 * harness 的状态小标签：结论徽章、「已解武装」、实时进度条。
 *
 * 纯展示，不请求数据 —— 数字由页面传进来。
 */
import { TimerReset } from "lucide-react";

import type { HarnessLive } from "../../lib/api";
import { liveLine, outcomeLabel, type Round } from "../../lib/harness-format.service";

/** 结论徽章（完成 / 失败 / 阻塞 / 预算用尽 …）。 */
export function OutcomeBadge({ outcome }: { outcome: string }) {
  const style = outcomeLabel[outcome] ?? { text: outcome, cls: "text-fg-muted bg-surface" };
  return (
    <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${style.cls}`}>
      {style.text} · {outcome}
    </span>
  );
}

/**
 * 「已解武装」：harness 在某一轮遇到 turn error 后把 run 停下来了（state.json 里的
 * `halted`），既不是完成也不是失败。它后面还能「再跑几轮」，所以单独标出来。
 */
export function HaltedTag() {
  return (
    <span
      title="harness 因 turn error 停了这一单；记录都在，可以再跑几轮"
      className="rounded-full bg-amber-50 dark:bg-amber-950/45 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300"
    >
      已解武装
    </span>
  );
}

/** 实时面板：每 3 秒由页面刷新，这里只算文案。 */
export function LivePanel({ live, rounds }: { live: HarnessLive; rounds: Round[] }) {
  const ended = Boolean(live.outcome);
  return (
    <div className="rounded-lg border border-hairline bg-surface p-3">
      <div className="flex items-center gap-1.5 text-[11px]">
        <TimerReset size={13} strokeWidth={1.6} className="text-brand" />
        <span className="font-medium text-fg">实时</span>
        {ended ? (
          <span className="rounded-full bg-emerald-50 dark:bg-emerald-950/45 px-1.5 py-0.5 text-[10px] text-emerald-700 dark:text-emerald-300">已结束</span>
        ) : (
          <span className="text-[10px] text-brand">● 正在跑 · 每 3 秒刷新</span>
        )}
      </div>
      <div className="mt-1.5 text-[11px] leading-relaxed text-fg-muted">{liveLine(live, rounds)}</div>
    </div>
  );
}
