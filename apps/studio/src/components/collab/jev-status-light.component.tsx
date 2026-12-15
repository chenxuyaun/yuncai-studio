/**
 * Jev 决策层状态灯（协作页）。
 *
 * 只读真实 `jev/decision` 事件（useJevStatusLight），不造假数据：
 * - 绿：最近一次是真实 Jev 判断（source=jev）
 * - 琥珀：回退（source=fallback，未配置 key / 超时 / 限流 / 关闭）
 * - 灰：还没有决策记录（没跑过带 Jev 门的任务）
 * 展开可看最近几条 reason 与耗时，如实反映「加速落点」当前状态。
 */
import { useState } from "react";
import { ChevronDown, Zap } from "lucide-react";

import { useJevStatusLight } from "./jev-status-light.hook";

export function JevStatusLight({ dirs }: { dirs: string[] }) {
  const { summary } = useJevStatusLight(dirs);
  const [open, setOpen] = useState(false);

  const tone =
    summary.lastSource === "jev"
      ? "bg-emerald-500"
      : summary.lastSource === "fallback"
        ? "bg-amber-500"
        : "bg-muted-foreground/40";
  const label =
    summary.total === 0
      ? "尚无 Jev 决策记录"
      : summary.lastSource === "jev"
        ? `Jev 已判断 · ${summary.real}/${summary.total} 次真实`
        : summary.lastSource === "fallback"
          ? `确定性回退 · ${summary.fallback}/${summary.total} 次`
          : `共 ${summary.total} 条决策`;

  return (
    <section className="rounded-lg border border-border bg-card px-3 py-2">
      <button
        type="button"
        className="flex w-full items-center gap-2 text-left"
        onClick={() => setOpen((v) => !v)}
      >
        <Zap size={13} strokeWidth={1.8} className="shrink-0 text-brand" />
        <span className={`h-2 w-2 shrink-0 rounded-full ${tone}`} />
        <span className="flex-1 text-[11px] font-medium text-foreground">
          Jev 决策层 · {label}
        </span>
        {summary.lastElapsedMs != null && (
          <span className="text-[10px] text-muted-foreground">
            {Math.round(summary.lastElapsedMs)}ms
          </span>
        )}
        <ChevronDown
          size={13}
          strokeWidth={1.8}
          className={`shrink-0 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>

      {open && (
        <div className="mt-2 border-t border-border pt-2 text-[10px] leading-relaxed text-muted-foreground">
          {summary.error && <div className="mb-1 text-amber-600">读取事件失败：{summary.error}</div>}
          {summary.total === 0 ? (
            <div>
              没有读到 <code className="rounded bg-muted px-1">jev/decision</code> 事件。
              跑一条带 Jev 门的任务后这里会出现真实判断或回退记录；未配置 key 时引擎会确定性回退，不冒充判断。
            </div>
          ) : (
            <>
              {summary.lastReason && (
                <div className="mb-1">
                  最近一次（{summary.lastPhase ?? "—"}）：{summary.lastReason}
                </div>
              )}
              <ul className="flex list-disc flex-col gap-0.5 pl-4">
                {summary.recent.map((item) => (
                  <li key={item.seq}>
                    #{item.seq} · {item.phase} ·{" "}
                    <span className={item.source === "jev" ? "text-emerald-600" : "text-amber-600"}>
                      {item.source}
                    </span>
                    {item.elapsedMs != null ? ` · ${Math.round(item.elapsedMs)}ms` : ""}
                    {item.reason ? ` · ${item.reason}` : ""}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </section>
  );
}

export default JevStatusLight;
