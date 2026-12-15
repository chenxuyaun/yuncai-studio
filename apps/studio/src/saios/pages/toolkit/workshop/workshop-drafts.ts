import { z } from "zod";
import { resolveWorkshopRecipe, resolveWorkshopTool } from "./workshop-catalog";

/**
 * 配方草稿：应用配方 = 在指定项目下创建一条独立草稿记录。
 * 记录贯穿「应用 → 修改 → 执行 → 归档 → 重开」：
 * - prefill 是应用时带入工具的可编辑内容；
 * - 执行后把任务 ID / 作品 workKey 回填到 refs（按 ID，绝不按标题猜测）；
 * - 同一配方在不同项目下是彼此独立的记录，互不覆盖。
 * PPT 受单份本地草稿限制（Phase 5 升级多工程），记录先锚定归属与重开入口。
 */

export const RECIPE_DRAFTS_KEY = "yuncai.workshop.recipe-drafts.v1";
const RECIPE_DRAFTS_LIMIT = 50;

export const recipeDraftSchema = z.object({
  id: z.string().min(1),
  recipeId: z.string().min(1),
  toolId: z.string().min(1),
  /** 应用时明确选择的项目；null = 未归档。 */
  projectId: z.string().nullable(),
  createdAt: z.number(),
  prefill: z.object({
    theme: z.string().max(1800).optional(),
    brief: z.string().max(12_000).optional(),
    project: z.string().max(80).optional(),
  }),
  status: z.enum(["draft", "submitted", "archived"]).default("draft"),
  /** 执行后回填：任务 ID / 作品 workKey / PPT 草稿 ID（Phase 5 多工程前的锚点）。 */
  refs: z.object({
    taskId: z.string().optional(),
    workKey: z.string().optional(),
    pptDraftId: z.string().optional(),
  }).optional(),
});

export type RecipeDraft = z.infer<typeof recipeDraftSchema>;
export type RecipeDraftStatus = RecipeDraft["status"];

export const RECIPE_DRAFT_STATUS_LABELS: Record<RecipeDraftStatus, string> = {
  draft: "草稿",
  submitted: "已执行",
  archived: "已归档",
};

function readAll(): RecipeDraft[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const parsed = JSON.parse(localStorage.getItem(RECIPE_DRAFTS_KEY) ?? "[]") as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((entry) => recipeDraftSchema.safeParse(entry))
      .filter((result) => result.success)
      .map((result) => result.data)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, RECIPE_DRAFTS_LIMIT);
  } catch {
    return [];
  }
}

function writeAll(drafts: RecipeDraft[]): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(RECIPE_DRAFTS_KEY, JSON.stringify(drafts.slice(0, RECIPE_DRAFTS_LIMIT)));
  } catch {
    // 写失败保留内存态，本次会话仍可继续。
  }
}

export function createRecipeDraft(input: {
  recipeId: string;
  projectId: string | null;
  prefill: RecipeDraft["prefill"];
}): RecipeDraft | null {
  const recipe = resolveWorkshopRecipe(input.recipeId);
  const tool = recipe ? resolveWorkshopTool(recipe.toolId) : undefined;
  if (!recipe || !tool) return null;
  const draft: RecipeDraft = {
    id: `rdraft-${Date.now().toString(36)}`,
    recipeId: recipe.id,
    toolId: tool.id,
    projectId: input.projectId,
    createdAt: Date.now(),
    prefill: input.prefill,
    status: "draft",
  };
  const parsed = recipeDraftSchema.safeParse(draft);
  if (!parsed.success) return null;
  writeAll([parsed.data, ...readAll()]);
  return parsed.data;
}

export type RecipeDraftFilter = { recipeId?: string; toolId?: string; projectId?: "all" | "unarchived" | string };

export function listRecipeDrafts(filter: RecipeDraftFilter = {}): RecipeDraft[] {
  return readAll().filter((draft) => {
    if (filter.recipeId && draft.recipeId !== filter.recipeId) return false;
    if (filter.toolId && draft.toolId !== filter.toolId) return false;
    if (filter.projectId === "unarchived" && draft.projectId !== null) return false;
    if (filter.projectId && filter.projectId !== "all" && filter.projectId !== "unarchived" && draft.projectId !== filter.projectId) return false;
    return true;
  });
}

export function resolveRecipeDraft(id: string): RecipeDraft | undefined {
  return readAll().find((draft) => draft.id === id);
}

export function updateRecipeDraft(
  id: string,
  patch: { status?: RecipeDraftStatus; refs?: RecipeDraft["refs"] },
): RecipeDraft | undefined {
  const drafts = readAll();
  const index = drafts.findIndex((draft) => draft.id === id);
  if (index === -1) return undefined;
  const next: RecipeDraft = {
    ...drafts[index],
    ...(patch.status ? { status: patch.status } : {}),
    ...(patch.refs ? { refs: { ...drafts[index].refs, ...patch.refs } } : {}),
  };
  const parsed = recipeDraftSchema.safeParse(next);
  if (!parsed.success) return undefined;
  drafts[index] = parsed.data;
  writeAll(drafts);
  return parsed.data;
}

export function deleteRecipeDraft(id: string): RecipeDraft[] {
  const next = readAll().filter((draft) => draft.id !== id);
  writeAll(next);
  return next;
}
