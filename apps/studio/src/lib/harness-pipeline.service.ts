/**
 * 流水线的调用封装（任务页「流水线」视图用）。
 *
 * 桌面版走进程内引擎 commands，浏览器预览回落 CLI 的 HTTP。
 * 都是本地能力，失败要如实抛给界面。
 */
import { HARNESS_BASE, inTauri } from "./api-base";
import { engineGet, engineRequest } from "./engine-api.service";

export type PipelineNodeView = {
  id: string;
  status: "pending" | "running" | "passed" | "failed" | "blocked" | "repairing" | string;
  dir?: string | null;
  outcome?: string | null;
  verdict?: string | null;
  deps?: string[];
  /** 这一轮跑了多少秒（跑着时实时，结束后是各轮之和）。 */
  elapsedSeconds?: number | null;
};

export type PipelineView = {
  id: string;
  nodes: PipelineNodeView[];
  ready?: string[];
  passed?: string[];
  failed?: string[];
  workspaceRoot?: string;
};

/** 流水线列表（最近更新的在前）。 */
export async function listPipelines(): Promise<PipelineView[]> {
  if (inTauri) {
    const response = await engineGet("/api/pipelines");
    if (!response.ok) {
      const data = response.json() as { error?: string };
      throw new Error(data.error ?? `读取流水线失败（HTTP ${response.status}）`);
    }
    const data = response.json() as { pipelines?: PipelineView[] };
    return Array.isArray(data.pipelines) ? data.pipelines : [];
  }
  const response = await fetch(`${HARNESS_BASE}/api/pipelines`);
  if (!response.ok) throw new Error(`读取流水线失败（HTTP ${response.status}）`);
  const data = await response.json();
  return Array.isArray(data?.pipelines) ? data.pipelines : [];
}

export async function pipelineStatus(id: string): Promise<PipelineView | null> {
  if (inTauri) {
    const response = await engineGet(`/api/pipeline/status?id=${encodeURIComponent(id)}`);
    if (!response.ok) return null;
    return response.json() as PipelineView;
  }
  const response = await fetch(
    `${HARNESS_BASE}/api/pipeline/status?id=${encodeURIComponent(id)}`,
  );
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`读取流水线失败（HTTP ${response.status}）`);
  return (await response.json()) as PipelineView;
}

/** 启动一条流水线；返回第一次入队的节点。 */
export async function startPipeline(
  spec: unknown,
  overrides: { model?: string; gateway?: string; provider?: string } = {},
): Promise<{ id: string; started: { node: string; dir?: string; error?: string }[] }> {
  const response = await engineRequest("POST", "/api/pipeline/run", { spec, ...overrides });
  const data = response.json() as Record<string, unknown>;
  if (!response.ok) {
    const message =
      typeof data.error === "string" ? data.error : `启动失败（HTTP ${response.status}）`;
    throw new Error(message);
  }
  return data as { id: string; started: { node: string; dir?: string; error?: string }[] };
}

/** 某个 run 属于哪条流水线的哪个节点（不在流水线里就返回 null）。 */
export async function pipelineForRun(
  dir: string,
): Promise<{ pipeline: string; node: string } | null> {
  if (!dir) return null;
  if (inTauri) {
    const response = await engineGet(
      `/api/pipeline/for-run?dir=${encodeURIComponent(dir)}`,
    );
    return response.ok ? (response.json() as { pipeline: string; node: string }) : null;
  }
  const response = await fetch(
    `${HARNESS_BASE}/api/pipeline/for-run?dir=${encodeURIComponent(dir)}`,
  );
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`查询流水线归属失败（HTTP ${response.status}）`);
  return (await response.json()) as { pipeline: string; node: string };
}

/** 拿原 spec 再跑一遍；返回新流水线 id 与首批入队节点。 */
export async function rerunPipeline(
  id: string,
): Promise<{ id: string; from: string; started: { node: string; error?: string }[] }> {
  const response = await engineRequest("POST", "/api/pipeline/rerun", { id });
  const data = response.json() as Record<string, unknown>;
  if (!response.ok) {
    const message =
      typeof data.error === "string" ? data.error : `重跑失败（HTTP ${response.status}）`;
    throw new Error(message);
  }
  return data as { id: string; from: string; started: { node: string; error?: string }[] };
}
