/**
 * 委派工作台：把 listPipelines() 的真实流水线渲染成「主导 → 子智能体」卡片。
 *
 * 一条流水线 = 一个主导智能体胶囊 + 一条节点时间线（每个节点是一条委派行）。
 * 数据全部来自 PipelineView / PipelineNodeView，不造节点、不猜状态：
 *   - 节点没有「任务文本」字段（spec 里的 goal 不在 view 里），
 *     所以标题行如实展示依赖关系，结果首行取 outcome / verdict。
 *   - 节点有 dir 时，「查看会话」回调 onOpenRun(dir) 交给 lead 接详情。
 */
import { GitBranch, Layers, Users } from "lucide-react";

import type { PipelineNodeView, PipelineView } from "../../lib/harness-pipeline.service";
import { cn } from "../../lib/utils";
import { ActivityTimeline, type TimelineStep } from "./activity-timeline.component";
import { AgentCapsule } from "./agent-capsule.component";
import { DelegationRow } from "./delegation-row.component";
import { nodeStatusToCollab, pipelineStatus, totalElapsed } from "./collab-model";

/** 节点没存 goal，标题行如实显示它的依赖关系。 */
function nodeTaskLine(node: PipelineNodeView): string {
  if (node.deps?.length) return `等待 ${node.deps.join(" / ")} 交付后启动`;
  return "可立即启动（无上游依赖）";
}

function nodeResult(node: PipelineNodeView): string | null {
  return node.outcome ?? node.verdict ?? null;
}

function PipelineCard({
  pipeline,
  onOpenRun,
}: {
  pipeline: PipelineView;
  onOpenRun?: (dir: string) => void;
}) {
  const nodes = pipeline.nodes ?? [];
  const lead = pipelineStatus(nodes);
  const passed = nodes.filter((node) => node.status === "passed").length;
  const bad = nodes.filter(
    (node) => node.status === "failed" || node.status === "blocked",
  ).length;

  const steps: TimelineStep[] = nodes.map((node) => ({
    key: node.id,
    status: nodeStatusToCollab(node.status),
    content: (
      <DelegationRow
        agentName={node.id}
        agentId={node.id}
        task={nodeTaskLine(node)}
        status={nodeStatusToCollab(node.status)}
        statusLabel={node.status}
        elapsedSeconds={node.elapsedSeconds}
        result={nodeResult(node)}
        onOpenSession={node.dir && onOpenRun ? () => onOpenRun(node.dir as string) : undefined}
        sessionLabel="查看会话"
      />
    ),
  }));

  return (
    <article className="rounded-xl border border-border bg-card/60 p-3">
      <div className="mb-2.5 flex flex-wrap items-center gap-2">
        <span className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          <Layers size={12} aria-hidden="true" />
          流水线
        </span>
        <span className="font-mono text-xs font-semibold text-foreground">{pipeline.id}</span>
        <span className="text-[10px] text-muted-foreground">
          {passed}/{nodes.length} 通过{bad > 0 ? ` · ${bad} 失败/阻塞` : ""}
        </span>
        {pipeline.workspaceRoot ? (
          <span
            className="truncate font-mono text-[10px] text-muted-foreground/70"
            title={pipeline.workspaceRoot}
          >
            {pipeline.workspaceRoot}
          </span>
        ) : null}
      </div>

      {/* 主导智能体 */}
      <div className="mb-3">
        <div className="mb-1 flex items-center gap-1 text-[10px] font-medium text-muted-foreground">
          <Users size={11} aria-hidden="true" /> 主导智能体
        </div>
        <AgentCapsule
          name="主导智能体"
          task={`把 ${pipeline.id} 拆成 ${nodes.length} 个自成一体的子任务并逐个交接`}
          status={lead}
          agentId={pipeline.id}
          elapsedSeconds={totalElapsed(nodes)}
          result={null}
        />
      </div>

      {/* 子智能体委派时间线 */}
      <div className="mb-1 flex items-center gap-1 text-[10px] font-medium text-muted-foreground">
        <GitBranch size={11} aria-hidden="true" /> 子智能体 · 委派与结果
      </div>
      {steps.length > 0 ? (
        <ActivityTimeline steps={steps} className="mt-2" />
      ) : (
        <div className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-[11px] text-muted-foreground">
          这条流水线还没有节点
        </div>
      )}
    </article>
  );
}

export function CollabDashboard({
  pipelines,
  loading,
  onOpenRun,
  className,
}: {
  pipelines: PipelineView[];
  loading?: boolean;
  onOpenRun?: (dir: string) => void;
  className?: string;
}) {
  const isEmpty = !loading && pipelines.length === 0;
  return (
    <div className={cn("flex flex-col gap-3", className)}>
      <div className="flex items-center gap-2">
        <h2 className="text-xs font-semibold text-foreground">真实流水线（来自任务页）</h2>
        <span className="text-[10px] text-muted-foreground">
          共 {pipelines.length} 条{loading ? " · 刷新中" : ""} · 每 5 秒自动刷新
        </span>
      </div>
      {isEmpty ? (
        <div className="rounded-xl border border-dashed border-border bg-card/50 px-4 py-8 text-center">
          <div className="text-[12px] font-medium text-foreground">还没有流水线，先去任务页建一条</div>
          <div className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
            下方选一个协作模式、点「填入 spec」再「启动」，就会调用 startPipeline 真正建一条。
            节点状态由 harness 推进，这里只读、跟着看。
          </div>
        </div>
      ) : (
        pipelines.map((pipeline) => (
          <PipelineCard key={pipeline.id} pipeline={pipeline} onOpenRun={onOpenRun} />
        ))
      )}
    </div>
  );
}

export default CollabDashboard;
