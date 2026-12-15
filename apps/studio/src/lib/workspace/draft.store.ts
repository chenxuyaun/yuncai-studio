/**
 * 工作区草稿（R2 / U02 的项目级版本）：提示词、参数、引用列表、修改父版本
 * 按 projectId 存 localStorage —— 切页、开抽屉、重启均可恢复。
 *
 * 与 studio-draft.ts 同一套规矩：纯函数 + 可注入 storage + 坏数据逐字段回退；
 * 只存路径字符串，绝不存图片内容或 base64。
 *
 * refs 是**唯一权威引用列表**（方案 §4：删除参考后即恢复生成模式）；
 * 没有「固定基准」这种第二优先级 —— 那是 R0 之前多层隐式引用的祸根。
 */
import type { ImageRef } from "../studioTurns";
import type { GenParams } from "./intent.model";

export type WorkspaceDraft = {
  prompt: string;
  params: GenParams;
  /** 显式引用列表（空 = 文生图）；顺序即提交顺序 */
  refs: ImageRef[];
  /**
   * 「继续修改」锚定的父版本 id：下一次提交的 Revision 指回它。
   * 一次性：提交后由服务层清空。引用清空时同步清空（无引用不存在修改链）。
   */
  parentRevisionId: string | null;
};

export const EMPTY_WORKSPACE_DRAFT: WorkspaceDraft = {
  prompt: "",
  params: { ratio: "3:2", longEdge: 1024, count: 1 },
  refs: [],
  parentRevisionId: null,
};

/** 成功提交只清已提交的旧快照；提交期间新输入的草稿必须原样保留。 */
export function clearSubmittedDraftIfUnchanged(
  current: WorkspaceDraft,
  submitted: WorkspaceDraft,
): WorkspaceDraft {
  return current === submitted
    ? { ...current, prompt: "", refs: [], parentRevisionId: null }
    : current;
}

const KEY_PREFIX = "yuncai.workspace.draft.v1.";

type StorageLike = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
};

/** projectId 已是 wsp-* 安全字符，这里仍归一一次，防手改出花活。 */
function keyOf(projectId: string): string {
  return KEY_PREFIX + (projectId.replace(/[\\/:*?"<>|]/g, "_") || "默认");
}

/** 只接受合法形状：任何一处不对就回退到该字段的默认值，不把整份草稿扔掉。 */
export function normalizeWorkspaceDraft(value: unknown): WorkspaceDraft {
  const record = (value ?? {}) as Record<string, unknown>;
  const prompt = typeof record.prompt === "string" ? record.prompt.slice(0, 8000) : "";

  const rawParams = (record.params ?? {}) as Record<string, unknown>;
  const ratio =
    typeof rawParams.ratio === "string" && rawParams.ratio.trim()
      ? rawParams.ratio.trim().slice(0, 20)
      : EMPTY_WORKSPACE_DRAFT.params.ratio;
  const longEdge =
    typeof rawParams.longEdge === "number" && Number.isFinite(rawParams.longEdge)
      ? Math.min(4096, Math.max(256, Math.round(rawParams.longEdge)))
      : EMPTY_WORKSPACE_DRAFT.params.longEdge;
  const count =
    typeof rawParams.count === "number" && Number.isFinite(rawParams.count)
      ? Math.min(4, Math.max(1, Math.round(rawParams.count)))
      : EMPTY_WORKSPACE_DRAFT.params.count;

  const rawRefs = Array.isArray(record.refs) ? record.refs : [];
  const refs: ImageRef[] = rawRefs
    .filter((ref): ref is Record<string, unknown> => !!ref && typeof (ref as { path?: unknown }).path === "string")
    .slice(0, 4)
    .map((ref) => ({
      path: (ref.path as string).slice(0, 2000),
      name: typeof ref.name === "string" ? ref.name.slice(0, 200) : "",
    }));

  const parentRevisionId =
    typeof record.parentRevisionId === "string" && record.parentRevisionId
      ? record.parentRevisionId.slice(0, 120)
      : null;

  return { prompt, params: { ratio, longEdge, count }, refs, parentRevisionId };
}

export function loadWorkspaceDraft(
  storage: StorageLike | null | undefined,
  projectId: string,
): WorkspaceDraft {
  if (!storage) return EMPTY_WORKSPACE_DRAFT;
  try {
    const raw = storage.getItem(keyOf(projectId));
    if (!raw) return EMPTY_WORKSPACE_DRAFT;
    return normalizeWorkspaceDraft(JSON.parse(raw) as unknown);
  } catch {
    return EMPTY_WORKSPACE_DRAFT;
  }
}

/** 写失败静默（隐私模式/配额满）：草稿是锦上添花，不该弹错打断输入。 */
export function saveWorkspaceDraft(
  storage: StorageLike | null | undefined,
  projectId: string,
  draft: WorkspaceDraft,
): void {
  if (!storage) return;
  try {
    storage.setItem(keyOf(projectId), JSON.stringify(normalizeWorkspaceDraft(draft)));
  } catch {
    /* 忽略 */
  }
}
