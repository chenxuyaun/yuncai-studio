/**
 * 日志页左栏：run 列表（与任务页同一份 /api/runs 数据）。
 *
 * 纯展示：点一条选中；「正在跑」的带绿点；结果徽章复用任务页的 OutcomeBadge。
 * 没有任何编造：没数据就显示空态，徽章文字直接来自引擎。
 */
import { ScrollText } from "lucide-react";

import { OutcomeBadge, HaltedTag } from "../harness/harness-status.component";
import type { Run } from "../../lib/harness-run-types";

function goalFirstLine(goal: string): string {
  const line = goal.split("\n").map((value) => value.trim()).find((value) => value.length > 0);
  return line ?? "（goal 为空）";
}

export function LogsRunList({
  runs,
  selected,
  onSelect,
}: {
  runs: Run[];
  selected: string;
  onSelect: (dir: string) => void;
}) {
  if (runs.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 p-6 text-center text-[11px] text-fg-muted">
        <ScrollText size={18} className="opacity-60" />
        <p>harness 还没有跑过任务：runs 目录里没有记录。</p>
        <p>先在「任务」页下一单，跑完这里就会出现它的运行日志。</p>
      </div>
    );
  }
  return (
    <div className="min-h-0 flex-1 overflow-auto" data-logs-run-list>
      {runs.map((run) => {
        const active = run.dir === selected;
        const runName = run.dir.split(/[\\/]/).pop() ?? run.dir;
        return (
          <button
            key={run.dir}
            type="button"
            onClick={() => onSelect(run.dir)}
            className={`block w-full border-b border-hairline px-3 py-2 text-left ${
              active ? "bg-canvas" : "hover:bg-canvas/60"
            }`}
          >
            <div className="flex items-center gap-2 text-[11px]">
              <span className={`font-medium ${active ? "text-brand" : "text-fg"}`}>{runName}</span>
              {run.live && (
                <span className="shrink-0 rounded-full bg-emerald-50 px-1.5 py-0.5 text-[10px] text-emerald-700 dark:bg-emerald-950/45 dark:text-emerald-300">
                  ● 正在跑
                </span>
              )}
              {run.halted && <HaltedTag />}
              <span className="ml-auto shrink-0 text-[10px] text-fg-muted">{run.rounds} 轮</span>
            </div>
            <div className="mt-0.5 truncate text-[10px] text-fg-muted" title={run.goal}>
              {goalFirstLine(run.goal)}
            </div>
            <div className="mt-1 flex items-center gap-1.5">
              <OutcomeBadge outcome={run.outcome} />
              <span className="truncate text-[10px] text-fg-muted" title={run.workspace}>
                {run.workspace}
              </span>
            </div>
          </button>
        );
      })}
    </div>
  );
}
