import { z } from "zod";
import { coverPlanSchema } from "./toolkit-creative";

/**
 * 工具运行/草稿记录的共用存储层：schema 与读写集中在这里，
 * 让「任务 ID → 作品 ID → 项目归属」的贯穿可以在 node 测试里验证。
 *
 * PPT 多工程这一层把「读」与「写」都变成可失败、可核验的操作：
 * - 读取失败（配额、隐私模式、JSON 损坏）不再当成空库继续覆盖；
 * - 每次写入都回读核验，失败原样保留上一份有效数据；
 * - 旧单份草稿迁移按「读取 → 校验 → 持久化 → 重读核验 → 清理旧键」执行；
 * - 工程数超过上限时拒绝新增，不挤掉任何旧工程。
 */

// —— 手绘封面：任务运行记录 ——
export const handdrawRunSchema = z.object({
  /** 生图任务 ID（submit_job 返回），重开与对账都按它走。 */
  id: z.string().min(1),
  demo: z.boolean(),
  /** 本次生成的参数快照；重试保存沿用同一快照，不重新生图。 */
  plan: coverPlanSchema.nullish(),
  /** 保存后的封面工程 ID（doc-cover-<jobId>），作品列表与重开按它走。 */
  documentId: z.string().optional(),
  /** 用户明确选择的项目；null/缺省 = 未归档。 */
  projectId: z.string().nullable().optional(),
  /** 归档链接写入失败的原因；有值时显示「重试归档」。 */
  linkError: z.string().optional(),
  /** 提交时的最终提示词快照（可能被用户手改过）。 */
  prompts: z.object({ zh: z.string(), en: z.string() }).optional(),
  /** 提交参数与资源版本，重开/复现按这里走。 */
  count: z.number().int().min(1).max(6).optional(),
  resourceVersion: z.string().optional(),
  model: z.string().optional(),
  themeEn: z.string().optional(),
});

export type HanddrawRun = z.infer<typeof handdrawRunSchema>;

const HANDDRAW_RUN_KEY = "saios:toolkit:handdraw-job";

export function readHanddrawRun(): HanddrawRun | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(HANDDRAW_RUN_KEY);
    const parsed = handdrawRunSchema.safeParse(raw ? JSON.parse(raw) : null);
    if (!parsed.success || typeof parsed.data.id !== "string") return null;
    return parsed.data;
  } catch {
    return null;
  }
}

/**
 * 保存最近一次生图运行。返回是否真正落盘，调用方据此决定是否提示
 * 「记录未保存」——后端任务与已存工程不受影响。
 */
export function saveHanddrawRun(run: HanddrawRun): boolean {
  if (typeof localStorage === "undefined") return false;
  try {
    localStorage.setItem(HANDDRAW_RUN_KEY, JSON.stringify(handdrawRunSchema.parse(run)));
    return true;
  } catch {
    return false;
  }
}

// —— 客户提案 PPT：多工程管理（Phase 5） ——
// 单份草稿键 saios:toolkit:presentation 保留为「旧数据迁移源」：首次访问时导入为
// 一份工程，核验成功后清除旧键。迁移可重复运行（旧键不存在即无事发生）。
// readPptDraft/savePptDraft 是「活动工程」的视图，所有既有调用无需改动。

export const PPT_BRIEF_LIMIT = 12_000;

export const pptOutlineSchema = z.object({
  title: z.string(),
  pages: z.array(z.object({ title: z.string(), focus: z.string() })).min(3).max(12),
});
export const pptDeckSchema = z.object({
  title: z.string(),
  slides: z.array(z.object({
    title: z.string(), points: z.array(z.string()), imagePath: z.string().min(1).optional(),
  })).min(3).max(12),
});

export const pptDraftSchema = z.object({
  brief: z.string().max(PPT_BRIEF_LIMIT),
  count: z.number().int().min(3).max(12),
  outline: pptOutlineSchema.nullable(),
  deck: pptDeckSchema.nullable(),
  /** 工程稳定 ID：首次写入时生成，重开与归属都按它走。 */
  draftId: z.string().optional(),
  /** 用户明确选择的项目；null/缺省 = 未归档（可后续归档）。 */
  projectId: z.string().nullable().optional(),
});

export type PptDraft = z.infer<typeof pptDraftSchema>;

export interface PptProject extends Omit<PptDraft, "draftId"> {
  /** 工程稳定 ID（多工程下必填）。 */
  draftId: string;
  createdAt: number;
  updatedAt: number;
  revisions: PptRevision[];
}

export interface PptRevision {
  rev: number;
  at: number;
  label: string;
  /** 该版本的工程内容快照（不含版本列表本身）。 */
  snapshot: Pick<PptDraft, "brief" | "count" | "outline" | "deck">;
}

const PPT_LEGACY_DRAFT_KEY = "saios:toolkit:presentation";
const PPT_PROJECTS_KEY = "yuncai.presentation.projects.v1";
const PPT_ACTIVE_KEY = "yuncai.presentation.active.v1";
/** 损坏记录的只读备份键：只写一次，避免后续损坏覆盖更早的恢复线索。 */
export const PPT_RECOVERY_KEY = "yuncai.presentation.recovery.v1";

/** 本地工程上限。达到上限时拒绝新增，不淘汰旧工程。 */
export const PPT_PROJECTS_LIMIT = 40;
/** 每份工程保留的最近版本数（超出丢最旧，最近版本优先保留）。 */
export const PPT_REVISIONS_LIMIT = 12;

export type PptIssueKind =
  | "unavailable"
  | "unreadable"
  | "corrupt"
  | "partial"
  | "legacy-invalid"
  | "legacy-write-failed"
  | "legacy-conflict"
  | "pointer-invalid";

export interface PptStoreIssue {
  kind: PptIssueKind;
  message: string;
  /** 可导出的恢复备份所在的本地存储键。 */
  backupKey?: string;
}

export type PptWriteCode =
  | "STORAGE_UNAVAILABLE"
  | "STORAGE_QUOTA"
  | "STORAGE_WRITE_FAILED"
  | "STORAGE_UNREADABLE"
  | "PROJECT_LIMIT"
  | "VALIDATION_FAILED"
  | "NOT_FOUND";

export type PptWriteResult =
  | { ok: true; project: PptProject; issue?: PptStoreIssue }
  | { ok: false; code: PptWriteCode; error: string; issue?: PptStoreIssue };

export interface PptStoreSnapshot {
  projects: PptProject[];
  issue: PptStoreIssue | null;
}

export function emptyPptDraft(): PptDraft {
  return { brief: "", count: 6, outline: null, deck: null };
}

function randomSuffix(): string {
  try {
    return Math.random().toString(36).slice(2, 6);
  } catch {
    return "0000";
  }
}

export function newPptDraftId(now: number = Date.now()): string {
  // 时间戳保证可读，随机后缀避免同一毫秒内新建两份工程时撞 ID。
  return `ppt-draft-${now.toString(36)}-${randomSuffix()}`;
}

const pptRevisionSchema = z.object({
  rev: z.number().int().min(1),
  at: z.number(),
  label: z.string().max(40),
  snapshot: z.object({
    brief: z.string().max(PPT_BRIEF_LIMIT),
    count: z.number().int().min(3).max(12),
    outline: pptOutlineSchema.nullable(),
    deck: pptDeckSchema.nullable(),
  }),
});

const pptProjectSchema = pptDraftSchema.extend({
  draftId: z.string().min(1),
  createdAt: z.number(),
  updatedAt: z.number(),
  // 旧数据可能比当前保留上限多；读取时宽容，写入时按 PPT_REVISIONS_LIMIT 收敛。
  revisions: z.array(pptRevisionSchema).max(200),
});

function getStorage(): Storage | null {
  try {
    if (typeof localStorage === "undefined" || !localStorage) return null;
    return localStorage;
  } catch {
    return null;
  }
}

function storageUnavailableIssue(): PptStoreIssue {
  return {
    kind: "unavailable",
    message: "当前环境无法使用本地存储，演示工程只能暂存在内存中；请先导出备份，再检查浏览器隐私设置。",
  };
}

function isQuotaError(cause: unknown): boolean {
  if (!cause || typeof cause !== "object") return false;
  const name = (cause as { name?: unknown }).name;
  const code = (cause as { code?: unknown }).code;
  return name === "QuotaExceededError"
    || name === "NS_ERROR_DOM_QUOTA_REACHED"
    || code === 22
    || code === 1014;
}

function writeFailure(cause: unknown): { code: PptWriteCode; error: string } {
  if (isQuotaError(cause)) {
    return {
      code: "STORAGE_QUOTA",
      error: `本地存储空间不足，本次没有写入（原有工程保持原样）。请先导出备份或删除旧工程后重试。`,
    };
  }
  const detail = cause instanceof Error ? cause.message : String(cause ?? "未知错误");
  return {
    code: "STORAGE_WRITE_FAILED",
    error: `本地存储写入失败：${detail}。本次没有覆盖原有工程，可重试或先导出备份。`,
  };
}

/** 保存一份损坏数据的只读备份。已存在备份时不覆盖（更早的快照更有价值）。 */
function backupCorruptRaw(raw: string): { ok: boolean; backupKey?: string } {
  const storage = getStorage();
  if (!storage) return { ok: false };
  try {
    if (storage.getItem(PPT_RECOVERY_KEY) === null) {
      storage.setItem(PPT_RECOVERY_KEY, raw);
    }
    return { ok: true, backupKey: PPT_RECOVERY_KEY };
  } catch {
    return { ok: false };
  }
}

interface PptRawStore {
  projects: PptProject[];
  issue: PptStoreIssue | null;
  /** 当前读取结果是否允许继续写入（损坏且无法备份时为 false）。 */
  writable: boolean;
  raw: string | null;
}

function readPptProjectsRaw(): PptRawStore {
  const storage = getStorage();
  if (!storage) {
    return { projects: [], issue: storageUnavailableIssue(), writable: false, raw: null };
  }
  let raw: string | null;
  try {
    raw = storage.getItem(PPT_PROJECTS_KEY);
  } catch (cause) {
    return {
      projects: [],
      issue: {
        kind: "unreadable",
        message: `本地工程库读取失败：${cause instanceof Error ? cause.message : String(cause)}。为避免覆盖已有数据，本次不会写入。`,
      },
      writable: false,
      raw: null,
    };
  }
  if (!raw) return { projects: [], issue: null, writable: true, raw: null };

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    const backup = backupCorruptRaw(raw);
    return {
      projects: [],
      issue: {
        kind: "corrupt",
        message: backup.ok
          ? `本地工程库 JSON 已损坏，已保留原始数据备份（键 ${backup.backupKey}），本轮不会覆盖它。可先导出恢复文件。`
          : "本地工程库 JSON 已损坏，且备份也写不进去。为避免数据丢失，本轮不会自动写入。",
        backupKey: backup.backupKey,
      },
      writable: false,
      raw,
    };
  }
  if (!Array.isArray(parsed)) {
    const backup = backupCorruptRaw(raw);
    return {
      projects: [],
      issue: {
        kind: "corrupt",
        message: backup.ok
          ? `本地工程库结构不是数组，已保留原始数据备份（键 ${backup.backupKey}），本轮不会覆盖它。`
          : "本地工程库结构异常，且备份写不进去；本轮不会自动写入。",
        backupKey: backup.backupKey,
      },
      writable: false,
      raw,
    };
  }

  const valid: PptProject[] = [];
  const invalid: unknown[] = [];
  for (const entry of parsed) {
    const result = pptProjectSchema.safeParse(entry);
    if (result.success) valid.push(result.data);
    else invalid.push(entry);
  }

  let issue: PptStoreIssue | null = null;
  let writable = true;
  if (invalid.length > 0) {
    const backup = backupCorruptRaw(raw);
    writable = backup.ok;
    issue = {
      kind: "partial",
      message: backup.ok
        ? `有 ${invalid.length} 条工程记录无法识别，已隔离并保留原始备份（键 ${backup.backupKey}）；其余工程可正常使用。`
        : `有 ${invalid.length} 条工程记录无法识别，且备份写入失败；为避免丢数据，本轮不会自动写入。`,
      backupKey: backup.backupKey,
    };
  }

  // 同一 draftId 的重复记录按最近更新保留一份；不按标题合并。
  const byId = new Map<string, PptProject>();
  for (const project of valid) {
    const previous = byId.get(project.draftId);
    if (!previous || project.updatedAt >= previous.updatedAt) byId.set(project.draftId, project);
  }
  const projects = [...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  return { projects, issue, writable, raw };
}

/** 写入并回读核验；任何一步失败都保持上一份有效数据不动。 */
function writePptProjects(projects: PptProject[]): { ok: true } | { ok: false; code: PptWriteCode; error: string } {
  const storage = getStorage();
  if (!storage) {
    return { ok: false, code: "STORAGE_UNAVAILABLE", error: storageUnavailableIssue().message };
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(projects);
  } catch (cause) {
    return { ok: false, code: "VALIDATION_FAILED", error: `工程数据无法序列化：${cause instanceof Error ? cause.message : String(cause)}` };
  }
  try {
    storage.setItem(PPT_PROJECTS_KEY, serialized);
  } catch (cause) {
    return { ok: false, ...writeFailure(cause) };
  }
  let verified: string | null;
  try {
    verified = storage.getItem(PPT_PROJECTS_KEY);
  } catch (cause) {
    return {
      ok: false,
      code: "STORAGE_WRITE_FAILED",
      error: `写入后无法回读核验：${cause instanceof Error ? cause.message : String(cause)}。请重试并留意工程列表是否完整。`,
    };
  }
  if (verified !== serialized) {
    return {
      ok: false,
      code: "STORAGE_WRITE_FAILED",
      error: "写入后回读内容与预期不一致，本次保存视为失败。原有工程未被删除，可重试或导出备份。",
    };
  }
  return { ok: true };
}

function projectContentSignature(project: Pick<PptDraft, "brief" | "count" | "outline" | "deck">): string {
  return JSON.stringify({
    brief: project.brief,
    count: project.count,
    outline: project.outline,
    deck: project.deck,
  });
}

function removeLegacyKey(): boolean {
  const storage = getStorage();
  if (!storage) return false;
  try {
    storage.removeItem(PPT_LEGACY_DRAFT_KEY);
    return storage.getItem(PPT_LEGACY_DRAFT_KEY) === null;
  } catch {
    return false;
  }
}

/**
 * 旧单份草稿迁移：读取 → 校验 → 写入新记录 → 重读核验 → 删除旧键。
 * 中途任何失败都保留旧键，用户可以再次尝试；成功后重复运行无副作用。
 */
function migrateLegacyPptDraft(): PptStoreIssue | null {
  const storage = getStorage();
  if (!storage) return null; // 无存储时由 readPptProjectsRaw 给出统一提示。
  let legacyRaw: string | null;
  try {
    legacyRaw = storage.getItem(PPT_LEGACY_DRAFT_KEY);
  } catch (cause) {
    return {
      kind: "unreadable",
      message: `旧版草稿读取失败：${cause instanceof Error ? cause.message : String(cause)}。旧稿仍在原键中，未做迁移。`,
    };
  }
  if (!legacyRaw) return null;

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(legacyRaw);
  } catch {
    const backup = backupCorruptRaw(legacyRaw);
    return {
      kind: "legacy-invalid",
      message: backup.ok
        ? `旧版单份草稿 JSON 已损坏，已保留原始备份（键 ${backup.backupKey}），可从恢复文件导出后手工修复。`
        : "旧版单份草稿 JSON 已损坏，且备份写入失败；旧键保持原样，不会被删除。",
      backupKey: backup.backupKey,
    };
  }
  const parsedDraft = pptDraftSchema.safeParse(parsedJson);
  if (!parsedDraft.success) {
    return {
      kind: "legacy-invalid",
      message: "旧版单份草稿结构不完整，已保留旧键原样；请先导出恢复文件再手工处理。",
    };
  }
  const draft = parsedDraft.data;
  const hasContent = Boolean(draft.outline || draft.deck || draft.brief.trim());
  if (!hasContent) {
    removeLegacyKey();
    return null;
  }

  const store = readPptProjectsRaw();
  if (!store.writable) {
    return store.issue ?? {
      kind: "legacy-write-failed",
      message: "本地工程库当前不可写，旧草稿尚未迁移；旧键保持原样。",
    };
  }

  const now = Date.now();
  const draftId = draft.draftId ?? newPptDraftId(now);
  const existing = store.projects.find((project) => project.draftId === draftId);
  if (existing) {
    if (projectContentSignature(existing) === projectContentSignature(draft)) {
      removeLegacyKey();
      return null;
    }
    return {
      kind: "legacy-conflict",
      message: `旧草稿与已有工程 ${draftId} 内容不同，无法判定哪份更新；旧键保持原样，请从恢复文件核对后再清理。`,
    };
  }

  const candidate: PptProject = {
    ...draft,
    draftId,
    createdAt: now,
    updatedAt: now,
    revisions: [],
  };
  const next = pptProjectSchema.safeParse(candidate);
  if (!next.success) {
    return {
      kind: "legacy-invalid",
      message: "旧版单份草稿未通过校验，旧键保持原样；可导出恢复文件后手工处理。",
    };
  }

  const written = writePptProjects([next.data, ...store.projects]);
  if (!written.ok) {
    return {
      kind: "legacy-write-failed",
      message: `旧草稿迁移写入失败：${written.error} 旧稿仍在原键中，可重试迁移。`,
    };
  }

  // 重读核验：确认新记录真实存在且内容一致。
  const after = readPptProjectsRaw();
  const saved = after.projects.find((project) => project.draftId === draftId);
  if (!saved || projectContentSignature(saved) !== projectContentSignature(draft)) {
    return {
      kind: "legacy-write-failed",
      message: "旧草稿写入后核验失败，旧键仍保留；请重试或先导出备份。",
    };
  }

  try {
    storage.setItem(PPT_ACTIVE_KEY, JSON.stringify(draftId));
  } catch {
    // 指针失败不影响已核验的工程；读取时会回退到最近工程。
  }
  if (!removeLegacyKey()) {
    return {
      kind: "legacy-write-failed",
      message: "旧草稿已成功迁移并核验，但旧键清理失败；下次会检测到重复迁移源，不影响新工程使用。",
    };
  }
  return null;
}

function readActivePointer(): { id: string | null; issue: PptStoreIssue | null } {
  const storage = getStorage();
  if (!storage) return { id: null, issue: null };
  let raw: string | null;
  try {
    raw = storage.getItem(PPT_ACTIVE_KEY);
  } catch {
    return { id: null, issue: null };
  }
  if (!raw) return { id: null, issue: null };
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed === "string" && parsed.trim()) return { id: parsed, issue: null };
    return {
      id: null,
      issue: { kind: "pointer-invalid", message: "上次打开的工程指针格式异常，已回退到最近的工程。" },
    };
  } catch {
    return {
      id: null,
      issue: { kind: "pointer-invalid", message: "上次打开的工程指针无法解析，已回退到最近的工程。" },
    };
  }
}

function repairActivePointer(id: string | null): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    if (id) storage.setItem(PPT_ACTIVE_KEY, JSON.stringify(id));
    else storage.removeItem(PPT_ACTIVE_KEY);
  } catch {
    // 指针修复失败只影响下次打开哪份工程，不影响工程数据。
  }
}

/**
 * 读取完整工程库状态：工程列表 + 迁移/损坏/指针问题。
 * 只读接口不会因为读取失败而清空或覆盖已有键。
 */
export function readPptStore(): PptStoreSnapshot {
  const migrationIssue = migrateLegacyPptDraft();
  const store = readPptProjectsRaw();
  let issue = migrationIssue ?? store.issue;

  if (store.writable) {
    const pointer = readActivePointer();
    if (pointer.issue) {
      issue = issue ?? pointer.issue;
      repairActivePointer(store.projects[0]?.draftId ?? null);
    } else if (pointer.id && !store.projects.some((project) => project.draftId === pointer.id)) {
      issue = issue ?? {
        kind: "pointer-invalid",
        message: "上次打开的演示工程已不存在（可能已被删除），已回退到最近的工程。",
      };
      repairActivePointer(store.projects[0]?.draftId ?? null);
    }
  }

  return { projects: store.projects, issue };
}

export function listPptProjects(): PptProject[] {
  return readPptStore().projects;
}

export function getPptProject(id: string): PptProject | undefined {
  return listPptProjects().find((project) => project.draftId === id);
}

/**
 * 新增或更新一份工程。
 * - 新增超过 `PPT_PROJECTS_LIMIT` 时返回 PROJECT_LIMIT，旧工程全部保留；
 * - 读取/写入失败返回明确错误，不把内存态当成已保存。
 */
export function upsertPptProject(draft: PptDraft): PptWriteResult {
  const migrationIssue = migrateLegacyPptDraft();
  const store = readPptProjectsRaw();
  if (!store.writable) {
    return {
      ok: false,
      code: store.issue?.kind === "unavailable" ? "STORAGE_UNAVAILABLE" : "STORAGE_UNREADABLE",
      error: store.issue?.message ?? "本地工程库当前不可写。",
      issue: store.issue ?? migrationIssue ?? undefined,
    };
  }

  const now = Date.now();
  const existing = draft.draftId
    ? store.projects.find((project) => project.draftId === draft.draftId)
    : undefined;
  if (!existing && store.projects.length >= PPT_PROJECTS_LIMIT) {
    return {
      ok: false,
      code: "PROJECT_LIMIT",
      error: `本地已保存 ${PPT_PROJECTS_LIMIT} 份演示工程（上限），本次未新增，所有旧工程保持原样。请先导出备份并删除不再需要的工程，或把工程移动到其他设备。`,
      issue: migrationIssue ?? undefined,
    };
  }

  const next: PptProject = {
    ...draft,
    draftId: draft.draftId ?? newPptDraftId(now),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    revisions: existing?.revisions ?? [],
  };
  const parsed = pptProjectSchema.safeParse(next);
  if (!parsed.success) {
    return {
      ok: false,
      code: "VALIDATION_FAILED",
      error: `工程内容校验失败，未写入：${parsed.error.issues.map((issue) => issue.message).join("；")}`,
      issue: migrationIssue ?? undefined,
    };
  }

  const projects = [parsed.data, ...store.projects.filter((project) => project.draftId !== parsed.data.draftId)];
  const written = writePptProjects(projects);
  if (!written.ok) {
    return { ok: false, code: written.code, error: written.error, issue: migrationIssue ?? undefined };
  }
  return { ok: true, project: parsed.data, issue: migrationIssue ?? undefined };
}

export function deletePptProject(id: string): { ok: boolean; error?: string } {
  const store = readPptProjectsRaw();
  if (!store.writable) {
    return { ok: false, error: store.issue?.message ?? "本地工程库当前不可写，未删除任何工程。" };
  }
  const remaining = store.projects.filter((project) => project.draftId !== id);
  const written = writePptProjects(remaining);
  if (!written.ok) return { ok: false, error: written.error };
  if (readActivePointer().id === id) {
    try {
      getStorage()?.removeItem(PPT_ACTIVE_KEY);
    } catch {
      // 指针清理失败：读取时会检测到失效 ID 并自动回退。
    }
  }
  return { ok: true };
}

export function readActivePptProjectId(): string | null {
  migrateLegacyPptDraft();
  return readActivePointer().id;
}

export function setActivePptProject(id: string): { ok: boolean; error?: string } {
  const storage = getStorage();
  if (!storage) return { ok: false, error: storageUnavailableIssue().message };
  try {
    storage.setItem(PPT_ACTIVE_KEY, JSON.stringify(id));
    if (storage.getItem(PPT_ACTIVE_KEY) !== JSON.stringify(id)) {
      return { ok: false, error: "活动工程指针写入后核验失败，下次打开可能回退到最近的工程。" };
    }
    return { ok: true };
  } catch (cause) {
    return { ok: false, error: `活动工程指针保存失败：${cause instanceof Error ? cause.message : String(cause)}` };
  }
}

export function readActivePptProject(): PptProject | null {
  const snapshot = readPptStore();
  const id = readActivePointer().id;
  if (id) {
    const active = snapshot.projects.find((project) => project.draftId === id);
    if (active) return active;
  }
  const fallback = snapshot.projects[0] ?? null;
  // 指针失效时顺手修好，避免每次打开都走回退分支。
  if (fallback && id !== fallback.draftId) {
    repairActivePointer(fallback.draftId);
  }
  return fallback;
}

/** 保存一个版本快照（rev 递增，超过上限丢最旧；写入失败明确返回）。 */
export function addPptRevision(id: string, label: string): PptWriteResult {
  const store = readPptProjectsRaw();
  if (!store.writable) {
    return {
      ok: false,
      code: store.issue?.kind === "unavailable" ? "STORAGE_UNAVAILABLE" : "STORAGE_UNREADABLE",
      error: store.issue?.message ?? "本地工程库当前不可写。",
      issue: store.issue ?? undefined,
    };
  }
  const project = store.projects.find((entry) => entry.draftId === id);
  if (!project) {
    return { ok: false, code: "NOT_FOUND", error: `要保存版本的工程不存在：${id}` };
  }
  const nextRev = (project.revisions[project.revisions.length - 1]?.rev ?? 0) + 1;
  const revisions = [
    ...project.revisions,
    {
      rev: nextRev,
      at: Date.now(),
      label: label.slice(0, 40) || "手动保存",
      snapshot: { brief: project.brief, count: project.count, outline: project.outline, deck: project.deck },
    },
  ].slice(-PPT_REVISIONS_LIMIT);
  const parsed = pptProjectSchema.safeParse({ ...project, revisions });
  if (!parsed.success) {
    return { ok: false, code: "VALIDATION_FAILED", error: "版本快照未通过校验，未写入。" };
  }
  const projects = store.projects.map((entry) => (entry.draftId === id ? parsed.data : entry));
  const written = writePptProjects(projects);
  if (!written.ok) return { ok: false, code: written.code, error: written.error };
  return { ok: true, project: parsed.data };
}

/** 旧接口（活动工程视图）：读当前活动工程内容。 */
export function readPptDraft(): PptDraft {
  const active = readActivePptProject();
  if (!active) return emptyPptDraft();
  const parsed = pptDraftSchema.safeParse(active);
  return parsed.success ? parsed.data : emptyPptDraft();
}

/** 旧接口（活动工程视图）：按 draftId 落库并设为活动工程。 */
export function savePptDraft(draft: PptDraft): PptWriteResult {
  const withId = { ...draft, draftId: draft.draftId ?? newPptDraftId() };
  const saved = upsertPptProject(withId);
  if (!saved.ok) return saved;
  const pointer = setActivePptProject(saved.project.draftId);
  if (!pointer.ok) {
    return {
      ok: true,
      project: saved.project,
      issue: saved.issue ?? { kind: "pointer-invalid", message: `工程已保存，但${pointer.error ?? "活动工程指针写入失败"}。` },
    };
  }
  return saved;
}

/**
 * 生成一份可下载的恢复文件：包含当前工程库、活动指针、旧草稿与损坏备份的原始文本。
 * 只读，不修改任何键。
 */
export function buildPptRecoveryDump(now: Date = new Date()): string {
  const storage = getStorage();
  const readKey = (key: string): string | null => {
    if (!storage) return null;
    try {
      return storage.getItem(key);
    } catch {
      return null;
    }
  };
  return JSON.stringify({
    app: "云章",
    kind: "presentation-recovery",
    exportedAt: now.toISOString(),
    keys: {
      projects: PPT_PROJECTS_KEY,
      active: PPT_ACTIVE_KEY,
      legacyDraft: PPT_LEGACY_DRAFT_KEY,
      recoveryBackup: PPT_RECOVERY_KEY,
    },
    raw: {
      projects: readKey(PPT_PROJECTS_KEY),
      active: readKey(PPT_ACTIVE_KEY),
      legacyDraft: readKey(PPT_LEGACY_DRAFT_KEY),
      recoveryBackup: readKey(PPT_RECOVERY_KEY),
    },
  }, null, 2);
}

/** 统一作品列表的 PPT 工程摘要（作品适配器消费）。 */
export interface PptProjectSummary {
  draftId: string;
  title: string;
  subtitle: string;
  updatedAt: number;
  projectId: string | null;
  hasDeck: boolean;
  slideCount: number;
}

export function toPptProjectSummary(project: PptProject): PptProjectSummary {
  const title = project.deck?.title || project.outline?.title || (project.brief.trim() ? project.brief.trim().slice(0, 24) : "");
  const hasDeck = Boolean(project.deck && project.deck.slides.length > 0);
  const hasOutline = Boolean(project.outline && project.outline.pages.length > 0);
  return {
    draftId: project.draftId,
    title,
    subtitle: hasDeck
      ? `${project.deck?.slides.length} 页逐页稿`
      : hasOutline
        ? `${project.outline?.pages.length} 页大纲`
        : "需求草稿",
    updatedAt: project.updatedAt,
    projectId: project.projectId ?? null,
    hasDeck,
    slideCount: project.deck?.slides.length ?? 0,
  };
}
