/**
 * 项目级创作记忆（ProjectVisualMemory · Step 2）。
 *
 * 沿用 project.model.ts / revision.model.ts 的纯函数 + `<dataDir>/workspace/<projectId>.memory.json` 口径，
 * 记录跨轮次共享的品牌色、风格指令、禁用元素、默认画幅与常驻参考图。
 */
import { getAppInfo, readText, writeText } from "../api";
import type { ImageRef } from "../studioTurns";
import { MAX_WORKSPACE_REFS, type IntentInput } from "./intent.model";

export type ProjectVisualMemory = {
  schemaVersion: 1;
  projectId: string;
  /** 品牌或项目核心风格描述，例如 "极简科技、暖纸灰底色、无衬线几何感" */
  styleDirectives: string;
  /** 主色 / 辅色 Hex 列表 */
  palette: string[];
  /** 固定负向约束，例如 "禁止霓虹渐变、禁止杂乱文字" */
  bannedElements: string;
  /** 默认画幅（取代画布里写死的 3:2） */
  defaultRatio: string;
  /** 默认长边分辨率（取代画布里写死的 1024） */
  defaultLongEdge: number;
  /** 项目级常驻参考图（如品牌 Logo、角色三视图） */
  pinnedRefs: ImageRef[];
  updatedAt: number;
};

export const MEMORY_SCHEMA_VERSION = 1;

export function createEmptyMemory(projectId: string): ProjectVisualMemory {
  return {
    schemaVersion: MEMORY_SCHEMA_VERSION,
    projectId,
    styleDirectives: "",
    palette: [],
    bannedElements: "",
    defaultRatio: "3:2",
    defaultLongEdge: 1024,
    pinnedRefs: [],
    updatedAt: Date.now(),
  };
}

export async function memoryFilePath(projectId: string): Promise<string> {
  const info = await getAppInfo();
  const root = info?.dataDir ?? "云章";
  return `${root}\\workspace\\${projectId}.memory.json`;
}

export function parseProjectMemory(
  projectId: string,
  text: string | null,
): ProjectVisualMemory | null {
  if (!text) return null;
  try {
    const raw = JSON.parse(text) as Partial<ProjectVisualMemory>;
    if (!raw || typeof raw !== "object") return null;
    const palette = Array.isArray(raw.palette)
      ? raw.palette.filter((c): c is string => typeof c === "string" && c.trim().length > 0).slice(0, 8)
      : [];
    const pinnedRefs = Array.isArray(raw.pinnedRefs)
      ? raw.pinnedRefs
          .filter(
            (r): r is ImageRef =>
              !!r && typeof r === "object" && typeof r.path === "string" && typeof r.name === "string",
          )
          .slice(0, MAX_WORKSPACE_REFS)
      : [];
    return {
      schemaVersion: MEMORY_SCHEMA_VERSION,
      projectId,
      styleDirectives: typeof raw.styleDirectives === "string" ? raw.styleDirectives : "",
      palette,
      bannedElements: typeof raw.bannedElements === "string" ? raw.bannedElements : "",
      defaultRatio:
        typeof raw.defaultRatio === "string" && raw.defaultRatio.trim() ? raw.defaultRatio : "3:2",
      defaultLongEdge:
        typeof raw.defaultLongEdge === "number" && Number.isFinite(raw.defaultLongEdge)
          ? Math.max(512, Math.min(4096, Math.round(raw.defaultLongEdge)))
          : 1024,
      pinnedRefs,
      updatedAt:
        typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt)
          ? raw.updatedAt
          : Date.now(),
    };
  } catch {
    return null;
  }
}

export async function loadProjectMemory(projectId: string): Promise<ProjectVisualMemory> {
  const text = await readText(await memoryFilePath(projectId));
  return parseProjectMemory(projectId, text) ?? createEmptyMemory(projectId);
}

export async function saveProjectMemory(memory: ProjectVisualMemory): Promise<ProjectVisualMemory> {
  const next: ProjectVisualMemory = {
    ...memory,
    schemaVersion: MEMORY_SCHEMA_VERSION,
    pinnedRefs: memory.pinnedRefs.slice(0, MAX_WORKSPACE_REFS),
    updatedAt: Date.now(),
  };
  await writeText(await memoryFilePath(memory.projectId), JSON.stringify(next, null, 2));
  return next;
}

/** 提炼成可读的一行摘要，供 Planner 对话上下文与 UI 展示。 */
export function memoryContextSummary(memory: ProjectVisualMemory | null): string {
  if (!memory) return "";
  const parts: string[] = [];
  if (memory.styleDirectives.trim()) parts.push(`风格：${memory.styleDirectives.trim()}`);
  if (memory.palette.length > 0) parts.push(`主色：${memory.palette.join("、")}`);
  if (memory.bannedElements.trim()) parts.push(`禁用：${memory.bannedElements.trim()}`);
  return parts.join("；");
}

/**
 * 将项目记忆注入 IntentInput（纯函数）：
 * - 合并常驻参考图（用户本轮显式选图优先，常驻图补位，去重封顶 4 张）；
 * - 拼接风格指令与主色到提示词尾部（仅当尚未包含时）；
 * - 合并禁用元素到 negativePrompt。
 */
export function applyMemoryToIntent(
  input: IntentInput,
  memory: ProjectVisualMemory | null,
): IntentInput {
  if (!memory) return input;

  const mergedRefs: ImageRef[] = [...input.refs];
  for (const pinned of memory.pinnedRefs) {
    if (mergedRefs.length >= MAX_WORKSPACE_REFS) break;
    if (!mergedRefs.some((r) => r.path === pinned.path)) {
      mergedRefs.push(pinned);
    }
  }

  let prompt = input.prompt.trim();
  const additions: string[] = [];
  const style = memory.styleDirectives.trim();
  if (style && !prompt.includes(style)) {
    additions.push(`风格要求：${style}`);
  }
  if (memory.palette.length > 0) {
    const colors = memory.palette.join(", ");
    if (!prompt.includes(colors)) {
      additions.push(`配色：${colors}`);
    }
  }
  if (additions.length > 0 && prompt.length > 0) {
    prompt = `${prompt}（${additions.join("；")}）`;
  }

  const banned = memory.bannedElements.trim();
  const prevNeg = (input.negativePrompt ?? "").trim();
  const negativePrompt =
    banned && prevNeg
      ? prevNeg.includes(banned)
        ? prevNeg
        : `${prevNeg}, ${banned}`
      : prevNeg || banned || undefined;

  return {
    ...input,
    prompt,
    refs: mergedRefs,
    negativePrompt,
  };
}
