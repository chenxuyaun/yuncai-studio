/**
 * 协作页（装配层）。
 *
 * 把任务页的**真实**流水线数据（harness-pipeline.service，5 秒刷新）
 * 用 Codeg 的视觉语言呈现：主导 → 子智能体的委派卡片、状态徽章、耗时。
 * 不新造一套假的「智能体团队」状态：空态就说空，连不上就说连不上。
 *
 * 模式模板（扇出/接力/第二意见/评审团/专才）→ 可编辑 JSON → 真启动。
 * 详见 docs/COLLAB-JEV-INTEGRATION.md 第五节。
 */
import { AlertTriangle, CheckCircle2, Info } from "lucide-react";
import { useMemo } from "react";

import "../components/collab/collab.css";
import { CollabDashboard } from "../components/collab/collab-dashboard.component";
import { CollabLaunch } from "../components/collab/collab-launch.component";
import { CollaborationSettings } from "../components/collab/collaboration-settings.component";
import { JevStatusLight } from "../components/collab/jev-status-light.component";
import { useCollabPipelines } from "../components/collab/use-collab-pipelines.hook";

export function CollabPage({ onOpenRun }: { onOpenRun?: (dir: string) => void }) {
  const collab = useCollabPipelines();
  // Jev 状态灯读这些节点 run 目录里的真实 jev/decision 事件（没跑过就是空态）
  const runDirs = useMemo(
    () =>
      collab.pipelines
        .flatMap((p) => p.nodes.map((node) => node.dir))
        .filter((dir): dir is string => typeof dir === "string" && dir.length > 0),
    [collab.pipelines],
  );

  return (
    <div className="collab-scroll flex-1 overflow-auto">
      <div className="mx-auto flex w-full max-w-[880px] flex-col gap-4 px-5 py-5">
        <header className="flex items-start justify-between gap-3">
          <div>
            <h1 className="text-[16px] font-semibold text-foreground">多智能体协作</h1>
            <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
              主导智能体把<b>自成一体的</b>子任务委派出去，交接不阻塞、可并行扇出。
              这里列出的是任务页里真实跑过的流水线，不是示意图。
            </p>
          </div>
          <span className="flex shrink-0 items-center gap-1 rounded-full border border-border bg-card px-2 py-1 text-[10px] text-muted-foreground">
            <Info size={11} strokeWidth={2} /> 数据来自 harness 流水线
          </span>
        </header>

        {/* 反馈条：成功绿 / 失败红；都手动关，不自动消失 */}
        {collab.notice && (
          <div className="flex items-start justify-between gap-2 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/45 px-3 py-2 text-[11px] leading-relaxed text-emerald-700 dark:text-emerald-300">
            <span className="flex items-start gap-1.5">
              <CheckCircle2 size={13} strokeWidth={2} className="mt-0.5 shrink-0" />
              {collab.notice}
            </span>
            <button className="shrink-0 underline" onClick={() => collab.setNotice(null)}>
              知道了
            </button>
          </div>
        )}
        {collab.error && (
          <div className="flex items-start justify-between gap-2 rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/45 px-3 py-2 text-[11px] leading-relaxed text-red-700 dark:text-red-300">
            <span className="flex items-start gap-1.5">
              <AlertTriangle size={13} strokeWidth={2} className="mt-0.5 shrink-0" />
              {collab.error}
            </span>
            <button className="shrink-0 underline" onClick={() => collab.setError(null)}>
              关闭
            </button>
          </div>
        )}

        <CollabDashboard
          pipelines={collab.pipelines}
          loading={collab.loading}
          onOpenRun={onOpenRun}
        />

        <JevStatusLight dirs={runDirs} />

        <CollabLaunch
          starting={collab.starting}
          onStart={collab.start}
        />

        <CollaborationSettings />
      </div>
    </div>
  );
}
