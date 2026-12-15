import { saiosRpc } from "../../saios/saios-api";
import type { SaiosPageId } from "../../saios/saios-types";

export type WorkMedium =
  | "novel"
  | "image-studio"
  | "image"
  | "video-project"
  | "video"
  | "drawing"
  | "comic"
  | "music"
  | "character"
  | "knowledge"
  | "dialogue"
  | "presentation"
  | "wechat-article";

export const ALL_WORK_MEDIA: WorkMedium[] = [
  "novel",
  "image-studio",
  "image",
  "video-project",
  "video",
  "drawing",
  "comic",
  "music",
  "character",
  "knowledge",
  "dialogue",
  "presentation",
  "wechat-article",
];

export const WORK_MEDIUM_LABELS: Record<WorkMedium, string> = {
  novel: "小说",
  "image-studio": "图像工程",
  image: "生图结果",
  "video-project": "视频工程",
  video: "视频成片",
  drawing: "绘制动画",
  comic: "漫画",
  music: "音乐",
  character: "角色",
  knowledge: "知识与素材",
  dialogue: "对话",
  presentation: "演示文稿",
  "wechat-article": "公众号文章",
};

export interface ProjectWorkLinkRecord {
  workKey: string;
  projectId: string;
  medium: string;
  updatedAt: number;
}

export interface ProjectItem {
  id: string;
  name: string;
  description: string;
  createdAt: number;
  updatedAt: number;
}

export interface WorkItem {
  workKey: string;
  id: string;
  projectId: string | null;
  medium: WorkMedium;
  title: string;
  subtitle?: string;
  updatedAt: number;
  statusLabel: string;
  canResume: boolean;
  unavailableReason?: string;
  sourceVersion?: string;
  targetPage: SaiosPageId;
  resumeContext: Record<string, unknown>;
  previewPath?: string | null;
}

export interface DomainLoadStatus {
  medium: WorkMedium;
  label: string;
  count: number;
  error?: string;
}

export interface TaskSummaryItem {
  id: string;
  title: string;
  kind: "harness" | "image-job";
  status: "running" | "done" | "failed" | "unknown";
  statusLabel: string;
  updatedAt: number;
  detail?: string;
}

export interface PendingApprovalSummary {
  id: string;
  title: string;
  reason: string;
  kind: string;
}

export interface CrossMediaWorkspaceSnapshot {
  projects: ProjectItem[];
  projectsError?: string;
  works: WorkItem[];
  domains: DomainLoadStatus[];
  tasks: TaskSummaryItem[];
  tasksError?: string;
  pendingApprovals?: PendingApprovalSummary[];
  loadedAt: number;
}

const ARCHIVE_MAP_STORAGE_KEY = "yuncai.work_archive_map.v1";
/** 显式「移回未归档」的墓碑集合：与「未设置归属」区分，避免原生项目绑定把作品拉回去。 */
const UNARCHIVE_SET_STORAGE_KEY = "yuncai.work_unarchive_set.v1";
/** v2 把归属与墓碑合并成一次原子写入，避免两次 setItem 只成功一半。 */
const PROJECT_STATE_STORAGE_KEY = "yuncai.work_project_state.v2";

export function makeWorkKey(medium: WorkMedium, id: string): string {
  return `${medium}:${id}`;
}

/**
 * 「查看全部作品」的筛选：在现有作品快照上按项目范围、作品类型与名称搜索过滤。
 * 纯函数，供首页弹层与测试共用；不改变作品顺序。
 */
export function filterWorksForBrowser(
  works: WorkItem[],
  options: { query?: string; medium?: WorkMedium | "all"; projectFilter?: string } = {},
): WorkItem[] {
  const query = (options.query ?? "").trim().toLowerCase();
  const medium = options.medium ?? "all";
  const projectFilter = options.projectFilter ?? "all";
  return works.filter((work) => {
    if (projectFilter === "unarchived" && work.projectId !== null) return false;
    if (projectFilter !== "all" && projectFilter !== "unarchived" && work.projectId !== projectFilter) return false;
    if (medium !== "all" && work.medium !== medium) return false;
    if (!query) return true;
    const haystack = `${work.title} ${work.subtitle ?? ""} ${WORK_MEDIUM_LABELS[work.medium]}`.toLowerCase();
    return haystack.includes(query);
  });
}

/**
 * 规范化不同领域的时间戳（Unix 秒 / Unix 毫秒 / ISO 字符串）为毫秒时间戳。
 * 无法解析时返回 0，不伪造当前时间。
 */
export function normalizeTimestampMs(value: number | string | null | undefined): number {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value < 1_000_000_000_000 ? Math.round(value * 1000) : Math.round(value);
  }
  if (typeof value === "string" && value.trim()) {
    const trimmed = value.trim();
    const numeric = Number(trimmed);
    if (Number.isFinite(numeric) && numeric > 0) {
      return numeric < 1_000_000_000_000 ? Math.round(numeric * 1000) : Math.round(numeric);
    }
    const parsed = Date.parse(trimmed.includes("T") ? trimmed : trimmed.replace(" ", "T"));
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return 0;
}

export function formatWorkTimestamp(ms: number): string {
  if (!ms || !Number.isFinite(ms)) return "时间未知";
  try {
    const d = new Date(ms);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  } catch {
    return "时间未知";
  }
}

function readProjectStateV2(): { assignments: Record<string, string>; unarchived: Set<string> } | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(PROJECT_STATE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const record = parsed as { assignments?: unknown; unarchived?: unknown };
    const assignments: Record<string, string> = {};
    if (record.assignments && typeof record.assignments === "object" && !Array.isArray(record.assignments)) {
      for (const [key, value] of Object.entries(record.assignments)) {
        if (typeof value === "string" && value.trim()) assignments[key] = value.trim();
      }
    }
    const unarchived = new Set<string>(
      Array.isArray(record.unarchived)
        ? record.unarchived.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
        : [],
    );
    return { assignments, unarchived };
  } catch {
    return null;
  }
}

export function readWorkArchiveMap(): Record<string, string> {
  const v2 = readProjectStateV2();
  if (v2) return v2.assignments;
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(ARCHIVE_MAP_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string" && v.trim()) out[k] = v.trim();
    }
    return out;
  } catch {
    return {};
  }
}

export function readWorkUnarchiveSet(): Set<string> {
  const v2 = readProjectStateV2();
  if (v2) return v2.unarchived;
  const empty = new Set<string>();
  if (typeof localStorage === "undefined") return empty;
  try {
    const raw = localStorage.getItem(UNARCHIVE_SET_STORAGE_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return empty;
    return new Set(parsed.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0));
  } catch {
    return empty;
  }
}

function persistWorkProjectState(
  archiveMap: Record<string, string>,
  unarchiveSet: Set<string>,
): { ok: boolean; error?: string } {
  if (typeof localStorage === "undefined") {
    return { ok: false, error: "当前环境无法使用本地存储，作品归属无法保存。" };
  }
  const serialized = JSON.stringify({
    assignments: archiveMap,
    unarchived: [...unarchiveSet],
  });
  try {
    localStorage.setItem(PROJECT_STATE_STORAGE_KEY, serialized);
    if (localStorage.getItem(PROJECT_STATE_STORAGE_KEY) !== serialized) {
      return { ok: false, error: "作品归属写入后回读核验失败，界面会保持上一次确认结果。" };
    }
    return { ok: true };
  } catch (cause) {
    return {
      ok: false,
      error: `作品归属保存失败：${cause instanceof Error ? cause.message : String(cause)}`,
    };
  }
}

/**
 * 显式设置作品归属：
 * - `projectId` 有值 = 归档到该项目；
 * - `null` = 显式未归档（写入墓碑，优先于作品自身的原生 projectId）。
 * 同步维护互斥的两份本地状态，并回读核验。
 */
export function setWorkProjectAssignment(
  workKey: string,
  projectId: string | null,
): { ok: boolean; archiveMap: Record<string, string>; unarchiveSet: Set<string>; error?: string } {
  const archiveMap = readWorkArchiveMap();
  const unarchiveSet = readWorkUnarchiveSet();
  const trimmed = projectId?.trim() ?? "";
  if (trimmed) {
    archiveMap[workKey] = trimmed;
    unarchiveSet.delete(workKey);
  } else {
    delete archiveMap[workKey];
    unarchiveSet.add(workKey);
  }
  const persisted = persistWorkProjectState(archiveMap, unarchiveSet);
  return { ...persisted, archiveMap, unarchiveSet };
}

/**
 * 显式将作品归档到指定项目，或传入 null 移回「未归档作品」。
 * 绝不按标题自动猜测或合并归属。
 */
export function assignWorkToProject(workKey: string, projectId: string | null): Record<string, string> {
  return setWorkProjectAssignment(workKey, projectId).archiveMap;
}

/**
 * 后端链接与本地状态合并：本地记录代表本机「最后一次有效选择」，优先于后端旧链接。
 * 这样即使后端写入失败或暂时不可读，刷新后也不会把用户刚解除归档的作品拉回原项目。
 */
export function mergeArchiveMaps(
  backendLinks: ProjectWorkLinkRecord[],
  localMap: Record<string, string>,
): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const link of backendLinks) {
    if (link.workKey && link.projectId) merged[link.workKey] = link.projectId;
  }
  for (const [workKey, projectId] of Object.entries(localMap)) {
    if (projectId) merged[workKey] = projectId;
  }
  return merged;
}

/**
 * 显式将作品归档到指定项目，或传入 null 移回「未归档作品」。
 * 本地状态先落盘（保证刷新后仍是最后一次选择），再同步后端；
 * 后端失败时返回错误供界面提示与重试，但不会把界面/本地状态回滚成旧归属。
 */
export async function saveWorkProjectLink(
  workKey: string,
  projectId: string | null,
  medium: WorkMedium,
): Promise<{ persistedBackend: boolean; persistedLocal: boolean; error?: string }> {
  const local = setWorkProjectAssignment(workKey, projectId);
  try {
    await saiosRpc<ProjectWorkLinkRecord[]>("project_work_link_set", {
      workKey,
      projectId,
      medium,
    });
    return {
      persistedBackend: true,
      persistedLocal: local.ok,
      error: local.ok ? undefined : local.error,
    };
  } catch (e) {
    return {
      persistedBackend: false,
      persistedLocal: local.ok,
      error: [local.error, e instanceof Error ? e.message : String(e)]
        .filter(Boolean)
        .join("；"),
    };
  }
}

/**
 * 若当前编辑器是从首页某项目上下文进入，新建/保存作品后自动绑定到该项目。
 */
export async function bindWorkToPendingProject(
  medium: WorkMedium,
  workId: string | null | undefined,
  projectId: string | null | undefined,
): Promise<{ ok: boolean; error?: string }> {
  if (!workId || !projectId || projectId === "default") return { ok: true };
  const result = await saveWorkProjectLink(makeWorkKey(medium, workId), projectId, medium);
  return {
    ok: result.persistedBackend || result.persistedLocal,
    error: result.error,
  };
}

/**
 * 解析作品的项目归属。
 *
 * - `explicitlyUnarchived` 命中时直接返回 null：用户明确移回未归档，
 *   不能被作品自身的原生 projectId 拉回旧项目；
 * - `knownProjectIds === null` 表示项目列表本次不可读，此时保留既有链接，
 *   不因为校验不到项目就把所有作品显示成未归档；
 * - 已删除项目（ID 不在集合内）按未归档处理。
 */
export function resolveWorkProjectId(
  workKey: string,
  nativeProjectId: string | null | undefined,
  knownProjectIds: ReadonlySet<string> | null,
  archiveMap: Record<string, string>,
  explicitlyUnarchived: ReadonlySet<string> = new Set(),
): string | null {
  if (explicitlyUnarchived.has(workKey)) return null;
  const mapped = archiveMap[workKey];
  if (mapped) {
    if (!knownProjectIds || knownProjectIds.has(mapped)) return mapped;
    return null;
  }
  if (nativeProjectId && nativeProjectId !== "default") {
    if (!knownProjectIds || knownProjectIds.has(nativeProjectId)) return nativeProjectId;
  }
  return null;
}
