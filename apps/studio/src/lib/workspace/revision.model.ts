/**
 * 版本记录（Revision）的数据模型与持久化（R2）。
 *
 * 对齐 REFACTOR-IMAGE-WORKFLOW-2026-11-17.md §6：
 * - Revision = 父版本 + 所用意图 + 产生的素材（job 结果路径）。
 *   修改产生的版本指回父版本，原图始终可访问（验收场景 5）。
 * - 只存元数据：意图快照、job id、状态、结果**路径** —— 不存图片内容。
 * - 文档按 projectId 落盘：`<dataDir>/workspace/<projectId>.revisions.json`，
 *   与旧创作台的 `<board>.turns.json` 互不相干（一个文件只允许一个权威写入方）。
 *
 * TurnJob 形状直接复用 studioTurns 的定义（jobId/status/path/message/nodeId）：
 * nodeId 在工作区暂时恒为 null，留给 R3/R4 把画布节点作为素材视图引用接入。
 */
import { getAppInfo, readText, writeText, fileNameOf } from "../api";
import {
  jobIsUncertain,
  refOf,
  TERMINAL_STATUSES,
  type ImageRef,
  type TurnJob,
} from "../studioTurns";
import type { GenerationIntent } from "./intent.model";

export type WorkspaceRevision = {
  id: string;
  /** 创建时间（毫秒），排序用 */
  ts: number;
  /** 这一轮用的完整意图快照（提交后不可变） */
  intent: GenerationIntent;
  /** 修改链上的父版本；文生图根版本为 null */
  parentRevisionId: string | null;
  jobs: TurnJob[];
  /** 整批是否已落定（以后端事实为准） */
  settled: boolean;
  /** 提交失败时的错误（没有 jobs 也留一轮，方便重试） */
  error: string | null;
  /** 前端停止跟踪（超时上限）；与 settled 分离，任务后端可能仍在跑 */
  trackingStopped: boolean;
  /** 本轮跟踪（重新）启动的时间；超时从它起算 */
  trackedAt: number;
};

export const REVISIONS_SCHEMA_VERSION = 1;
/** 版本保留上限：超出只丢最老的**已落定**轮（进行中的永不丢）。 */
export const REVISIONS_LIMIT = 200;

let nextRevisionSeq = 0;

export function newRevisionId(): string {
  nextRevisionSeq += 1;
  return `rev-${Date.now().toString(36)}-${nextRevisionSeq}`;
}

export { TERMINAL_STATUSES, jobIsUncertain, refOf };
export type { ImageRef, TurnJob };

export function isTerminalStatus(status: string): boolean {
  return TERMINAL_STATUSES.includes(status);
}

/** 路径转引用：文件名做显示名（与创作台 refOf 同义，再导出一份免跨层 import）。 */
export function refFromPath(path: string): ImageRef {
  return { path, name: fileNameOf(path) };
}

function revisionsPath(projectId: string): Promise<string> {
  return getAppInfo().then((info) => {
    const root = info?.dataDir ?? "云章";
    return `${root}\\workspace\\${projectId}.revisions.json`;
  });
}

function isIntent(value: unknown): value is GenerationIntent {
  const intent = value as Partial<GenerationIntent>;
  return (
    !!intent &&
    typeof intent.requestId === "string" &&
    typeof intent.projectId === "string" &&
    (intent.mode === "generate" || intent.mode === "edit") &&
    typeof intent.prompt === "string" &&
    Array.isArray(intent.refs) &&
    !!intent.params &&
    typeof intent.params.ratio === "string" &&
    Number.isFinite(intent.params.longEdge) &&
    Number.isFinite(intent.params.count)
  );
}

function isRevision(value: unknown): value is WorkspaceRevision {
  const revision = value as Partial<WorkspaceRevision>;
  return (
    !!revision &&
    typeof revision.id === "string" &&
    isIntent(revision.intent) &&
    Array.isArray(revision.jobs) &&
    revision.jobs.every(
      (job) =>
        job &&
        typeof (job as TurnJob).jobId === "string" &&
        typeof (job as TurnJob).status === "string",
    )
  );
}

/** 宽松解析：字段缺省补默认，不让坏数据炸页面（与 studioTurns.parseDoc 同口径）。 */
export function parseRevisions(text: string | null): WorkspaceRevision[] {
  if (!text) return [];
  try {
    const raw = JSON.parse(text) as { schemaVersion?: unknown; revisions?: unknown };
    if (raw.schemaVersion !== REVISIONS_SCHEMA_VERSION || !Array.isArray(raw.revisions)) return [];
    return raw.revisions.filter(isRevision).map((revision) => ({
      id: revision.id,
      ts: Number.isFinite(revision.ts) ? (revision.ts as number) : 0,
      intent: {
        ...revision.intent,
        refs: revision.intent.refs.filter(
          (ref): ref is ImageRef => !!ref && typeof ref.path === "string",
        ),
        provider: revision.intent.provider ?? null,
        createdAt: Number.isFinite(revision.intent.createdAt)
          ? (revision.intent.createdAt as number)
          : 0,
      },
      parentRevisionId:
        typeof revision.parentRevisionId === "string" ? revision.parentRevisionId : null,
      jobs: revision.jobs.map((job) => ({
        jobId: job.jobId,
        status: job.status,
        path: typeof job.path === "string" ? job.path : null,
        message: typeof job.message === "string" ? job.message : null,
        nodeId: typeof job.nodeId === "string" ? job.nodeId : null,
      })),
      settled: revision.settled === true,
      error: typeof revision.error === "string" ? revision.error : null,
      trackingStopped: revision.trackingStopped === true,
      trackedAt: Number.isFinite(revision.trackedAt) ? (revision.trackedAt as number) : 0,
    }));
  } catch {
    return [];
  }
}

/** 文件内容是否是**结构合法**的版本文档（含空列表）；不合法才算损坏。 */
function isWellFormed(text: string): boolean {
  try {
    const raw = JSON.parse(text) as { schemaVersion?: unknown; revisions?: unknown };
    return raw.schemaVersion === REVISIONS_SCHEMA_VERSION && Array.isArray(raw.revisions);
  } catch {
    return false;
  }
}

export async function loadRevisions(
  projectId: string,
): Promise<{ revisions: WorkspaceRevision[]; note: string | null }> {
  const path = await revisionsPath(projectId);
  const text = await readText(path);
  if (text === null) return { revisions: [], note: null };
  if (isWellFormed(text)) {
    return { revisions: parseRevisions(text), note: null };
  }
  // 结构不合法：留证据再重建，不静默覆盖
  try {
    await writeText(`${path}.bak`, text);
  } catch {
    /* 备份失败也继续重建，下面的 note 会说明 */
  }
  return {
    revisions: [],
    note: "版本文件损坏，已备份为 .bak 并从空版本链重建（历史库与产物不受影响）。",
  };
}

/** 裁剪：超过上限时从最老的一端丢已落定的版本。 */
export function trimRevisions(revisions: WorkspaceRevision[]): WorkspaceRevision[] {
  if (revisions.length <= REVISIONS_LIMIT) return revisions;
  const cut = revisions.length - REVISIONS_LIMIT;
  const dropped = new Set<number>();
  for (let index = 0; index < revisions.length && dropped.size < cut; index += 1) {
    if (revisions[index].settled) dropped.add(index);
  }
  return revisions.filter((_, index) => !dropped.has(index));
}

/**
 * 保存版本链。写失败会抛出 —— 服务层必须把「保存失败」显示给用户。
 */
export async function saveRevisions(
  projectId: string,
  revisions: WorkspaceRevision[],
): Promise<void> {
  const path = await revisionsPath(projectId);
  await writeText(
    path,
    JSON.stringify(
      { schemaVersion: REVISIONS_SCHEMA_VERSION, projectId, revisions: trimRevisions(revisions) },
      null,
      2,
    ),
  );
}
