/**
 * 可断点恢复的 DAG 任务图执行器（核心 03 · 自主规划与决策系统）：
 * - 支持跨模态步骤依赖（dependsOn）；
 * - 每完成一个节点立即回调 onCheckpoint 保存状态快照；
 * - 应用重启或中断后，传入历史 TaskGraphState 可跳过已完成节点直接续跑。
 */
import type { ToolRegistry } from "./tool-registry";

export type TaskNodeStatus = "pending" | "running" | "done" | "failed" | "skipped";

export type TaskGraphNode = {
  id: string;
  title: string;
  tool: string;
  dependsOn: string[];
  input: unknown;
  status: TaskNodeStatus;
  output?: unknown;
  error?: string;
  durationMs?: number;
};

export type TaskGraphState = {
  id: string;
  goal: string;
  domain: "image" | "novel" | "video" | "multimodal";
  nodes: TaskGraphNode[];
  status: "running" | "done" | "failed" | "aborted";
  updatedAt: number;
};

export async function runTaskGraph(
  initial: TaskGraphState,
  registry: ToolRegistry,
  options?: {
    signal?: AbortSignal;
    onCheckpoint?: (state: TaskGraphState) => void | Promise<void>;
    resolveInput?: (node: TaskGraphNode, outputsById: Record<string, unknown>) => unknown;
  },
): Promise<TaskGraphState> {
  const state: TaskGraphState = {
    ...initial,
    nodes: initial.nodes.map((n) => ({ ...n })),
    status: "running",
    updatedAt: Date.now(),
  };

  const outputsById: Record<string, unknown> = {};
  for (const n of state.nodes) {
    if (n.status === "done" && n.output !== undefined) {
      outputsById[n.id] = n.output;
    }
  }

  while (true) {
    if (options?.signal?.aborted) {
      state.status = "aborted";
      state.updatedAt = Date.now();
      await options?.onCheckpoint?.(state);
      return state;
    }

    const nextNode = state.nodes.find(
      (n) =>
        n.status === "pending" &&
        n.dependsOn.every((depId) => state.nodes.find((d) => d.id === depId)?.status === "done"),
    );

    if (!nextNode) {
      const anyFailed = state.nodes.some((n) => n.status === "failed");
      const anyPending = state.nodes.some((n) => n.status === "pending");
      state.status = anyFailed || anyPending ? "failed" : "done";
      state.updatedAt = Date.now();
      await options?.onCheckpoint?.(state);
      return state;
    }

    nextNode.status = "running";
    const t0 = Date.now();
    try {
      const resolvedInput = options?.resolveInput
        ? options.resolveInput(nextNode, outputsById)
        : nextNode.input;
      const out = await registry.invoke(nextNode.tool, resolvedInput, options?.signal);
      nextNode.status = "done";
      nextNode.output = out;
      nextNode.durationMs = Date.now() - t0;
      outputsById[nextNode.id] = out;
    } catch (err) {
      nextNode.status = "failed";
      nextNode.error = err instanceof Error ? err.message : String(err);
      nextNode.durationMs = Date.now() - t0;
      state.status = options?.signal?.aborted ? "aborted" : "failed";
      state.updatedAt = Date.now();
      await options?.onCheckpoint?.(state);
      return state;
    }

    state.updatedAt = Date.now();
    await options?.onCheckpoint?.(state);
  }
}
