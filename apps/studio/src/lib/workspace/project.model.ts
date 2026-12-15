/**
 * 图片工作区的项目身份与索引（R2 最小稳定 ProjectId）。
 *
 * 对齐 REFACTOR-IMAGE-WORKFLOW-2026-11-17.md §6：
 * - ProjectId/DocumentId 不可变，显示名称可改；名称绝不充当存储身份
 *   （旧创作台用画布名当轮次文件名的坑，这里从第一天就不犯）。
 * - manifest 带 schemaVersion，损坏时备份重建（与 studioTurns 同口径）。
 * - 只存元数据：名称/时间戳。图片路径、提示词在 draft/revision 各自的文件里。
 *
 * 落盘：`<dataDir>/workspace/projects.json`（manifest 数组）。
 * 浏览器预览没有后端，readText/writeText 自动回落 localStorage（api-files 已做），
 * 所以同一套代码在预览里也能建项目、改名。
 */
import { getAppInfo, inTauri, readText } from "../api";
import { saiosRpc } from "../../saios/saios-api";

export type ProjectManifest = {
  schemaVersion: 1;
  projectId: string;
  /** 显示名，可随时改；不参与任何存储寻址 */
  name: string;
  createdAt: number;
  updatedAt: number;
};

const PROJECTS_SCHEMA_VERSION = 1;
/** 最近使用项目的 localStorage 键（浏览器与桌面共用；只存 projectId 字符串）。 */
export const LAST_PROJECT_KEY = "yuncai.workspace.lastProject.v1";

let nextProjectSeq = 0;

/** 新建项目 id：`wsp-<时间36进制>-<序号>`，进程内唯一、跨重启靠时间戳区分。 */
export function newProjectId(): string {
  nextProjectSeq += 1;
  return `wsp-${Date.now().toString(36)}-${nextProjectSeq}`;
}

/** projects.json 的落盘路径：`<dataDir>/workspace/projects.json`。 */
export async function projectsIndexPath(): Promise<string> {
  const info = await getAppInfo();
  const root = info?.dataDir ?? "云章";
  return `${root}\\workspace\\projects.json`;
}

function isManifest(value: unknown): value is ProjectManifest {
  const manifest = value as Partial<ProjectManifest>;
  return (
    !!manifest &&
    typeof manifest.projectId === "string" &&
    manifest.projectId.length > 0 &&
    typeof manifest.name === "string"
  );
}

/** 宽松解析：坏条目跳过、字段缺省补默认，不让一份脏 JSON 卡住工作区。 */
export function parseProjectIndex(text: string | null): ProjectManifest[] {
  if (!text) return [];
  try {
    const raw = JSON.parse(text) as unknown;
    if (!Array.isArray(raw)) return [];
    const now = Date.now();
    return raw.filter(isManifest).map((manifest) => ({
      schemaVersion: PROJECTS_SCHEMA_VERSION,
      projectId: manifest.projectId,
      name: manifest.name || "未命名创作",
      createdAt: Number.isFinite(manifest.createdAt) ? (manifest.createdAt as number) : now,
      updatedAt: Number.isFinite(manifest.updatedAt) ? (manifest.updatedAt as number) : now,
    }));
  } catch {
    return [];
  }
}

const MIGRATED_KEY = "yuncai.workspace.projectsMigrated.v1";

function collectLegacyLocalProjects(): ProjectManifest[] {
  if (typeof window === "undefined" || !window.localStorage) return [];
  const collected: ProjectManifest[] = [];
  try {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i);
      if (!k || !k.startsWith("canvas:") || !k.endsWith("workspace\\projects.json")) continue;
      const parsed = parseProjectIndex(window.localStorage.getItem(k));
      for (const item of parsed) {
        if (!collected.some((c) => c.projectId === item.projectId)) {
          collected.push(item);
        }
      }
    }
  } catch {
    // 隐私模式或只读 localStorage 忽略
  }
  return collected;
}

export async function migrateLocalProjectsIfNeeded(): Promise<void> {
  if (inTauri || typeof window === "undefined" || !window.localStorage) return;
  try {
    if (window.localStorage.getItem(MIGRATED_KEY) === "done") return;
  } catch {
    return;
  }
  const localItems = collectLegacyLocalProjects();
  if (localItems.length === 0) {
    try {
      window.localStorage.setItem(MIGRATED_KEY, "done");
    } catch {
      /* ignore */
    }
    return;
  }
  // 迁移失败时抛出错误且不删除/不标记完成，保留旧 localStorage 数据
  await saiosRpc("saios_projects_migrate_local", { items: localItems });
  try {
    window.localStorage.setItem(MIGRATED_KEY, "done");
  } catch {
    /* ignore */
  }
}

/** 读项目索引；桌面端与浏览器预览统一从后端 workspace/projects.json 读取。 */
export async function listProjects(): Promise<ProjectManifest[]> {
  try {
    await migrateLocalProjectsIfNeeded();
    const res = await saiosRpc<{ projects: ProjectManifest[] }>("saios_projects_list");
    return res.projects ?? [];
  } catch (err) {
    // 若在无后端的纯前端单元测试中，回落只读本地索引；有明确后端索引错误时向上抛出
    if (err instanceof Error && (err.message.includes("PROJECT_INDEX_") || err.message.includes("格式损坏"))) {
      throw err;
    }
    const text = await readText(await projectsIndexPath());
    return parseProjectIndex(text);
  }
}

/** 新建项目并写入后端统一索引；名称缺省用「创作 + 本地时间」。 */
export async function createProject(name?: string): Promise<ProjectManifest> {
  const res = await saiosRpc<{ project: ProjectManifest }>("saios_projects_create", {
    name: name ?? undefined,
  });
  return res.project;
}

/** 改显示名：统一由后端原子更新 workspace/projects.json。 */
export async function renameProject(projectId: string, name: string): Promise<ProjectManifest[]> {
  const res = await saiosRpc<{ projects: ProjectManifest[] }>("saios_projects_rename", {
    projectId,
    name,
  });
  return res.projects ?? [];
}

/** 记录最近使用（workspace 打开时调用；失败静默 —— 它只是便利标记）。 */
export function rememberLastProject(projectId: string): void {
  try {
    window.localStorage.setItem(LAST_PROJECT_KEY, projectId);
  } catch {
    /* 隐私模式/配额满：便利标记丢就丢 */
  }
}

/** 读最近使用的项目 id；没有返回 null。 */
export function readLastProjectId(): string | null {
  try {
    return window.localStorage.getItem(LAST_PROJECT_KEY);
  } catch {
    return null;
  }
}

/** 找一个项目：按 id 在索引里查，找不到返回 null（深链/清库后的兜底）。 */
export async function findProject(projectId: string): Promise<ProjectManifest | null> {
  const manifests = await listProjects();
  return manifests.find((manifest) => manifest.projectId === projectId) ?? null;
}

/** 解析「当前应该打开的项目」：最近使用的 → 索引里最新的 → 新建一个。 */
export async function resolveCurrentProject(): Promise<ProjectManifest> {
  const manifests = await listProjects();
  const lastId = readLastProjectId();
  const last = lastId ? manifests.find((manifest) => manifest.projectId === lastId) : undefined;
  if (last) return last;
  const newest = [...manifests].sort((a, b) => b.updatedAt - a.updatedAt)[0];
  if (newest) return newest;
  return createProject();
}
