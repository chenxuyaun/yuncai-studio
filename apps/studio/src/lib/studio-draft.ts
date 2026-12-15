/**
 * 创作台草稿记忆（R0 / U02）：提示词、参数、本轮引用按画布存 localStorage。
 *
 * 为什么单独抽成纯模块：
 * - 切页会卸载 StudioPage，页面 state 里的输入会丢；去找提示词/改设置回来不该白写。
 * - 浏览器预览没有 Tauri 后端，但 localStorage 在，草稿照样能恢复。
 * - 和 gallery-prefs 一样：纯函数 + 可注入 storage，坏数据一律回退默认值，
 *   不让一份脏 JSON 卡住创作台。断言也就能在不启动应用的前提下验证。
 *
 * 只存**路径字符串**（ImageRef.path/name），绝不存图片内容或 base64 ——
 * 与 studioTurns.ts 的落盘口径一致。
 */
import type { ImageRef } from "./studioTurns";

export type StudioDraft = {
  prompt: string;
  params: { ratio: string; longEdge: number; count: number };
  /** 用户明确选中的本轮引用；null = 文生图 */
  draftRef: ImageRef | null;
};

export const EMPTY_STUDIO_DRAFT: StudioDraft = {
  prompt: "",
  params: { ratio: "3:2", longEdge: 1024, count: 1 },
  draftRef: null,
};

const KEY_PREFIX = "yuncai.studio.draft.v1.";

type StorageLike = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
};

function keyOf(board: string): string {
  // 画布名里可能有分隔符，做一次归一，避免不同画布串草稿
  return KEY_PREFIX + (board.replace(/[\\/:*?"<>|]/g, "_") || "默认");
}

/** 只接受合法形状：任何一处不对就回退到该字段的默认值，不把整份草稿扔掉。 */
export function normalizeStudioDraft(value: unknown): StudioDraft {
  const record = (value ?? {}) as Record<string, unknown>;
  const prompt = typeof record.prompt === "string" ? record.prompt.slice(0, 8000) : "";

  const rawParams = (record.params ?? {}) as Record<string, unknown>;
  const ratio = typeof rawParams.ratio === "string" && rawParams.ratio.trim()
    ? rawParams.ratio.trim().slice(0, 20)
    : EMPTY_STUDIO_DRAFT.params.ratio;
  const longEdge =
    typeof rawParams.longEdge === "number" && Number.isFinite(rawParams.longEdge)
      ? Math.min(4096, Math.max(256, Math.round(rawParams.longEdge)))
      : EMPTY_STUDIO_DRAFT.params.longEdge;
  const count =
    typeof rawParams.count === "number" && Number.isFinite(rawParams.count)
      ? Math.min(4, Math.max(1, Math.round(rawParams.count)))
      : EMPTY_STUDIO_DRAFT.params.count;

  const rawRef = record.draftRef as Record<string, unknown> | null | undefined;
  const draftRef: ImageRef | null =
    rawRef && typeof rawRef.path === "string" && rawRef.path
      ? { path: rawRef.path.slice(0, 2000), name: typeof rawRef.name === "string" ? rawRef.name.slice(0, 200) : "" }
      : null;

  return { prompt, params: { ratio, longEdge, count }, draftRef };
}

export function loadStudioDraft(
  storage: StorageLike | null | undefined,
  board: string,
): StudioDraft {
  if (!storage) return EMPTY_STUDIO_DRAFT;
  try {
    const raw = storage.getItem(keyOf(board));
    if (!raw) return EMPTY_STUDIO_DRAFT;
    return normalizeStudioDraft(JSON.parse(raw) as unknown);
  } catch {
    return EMPTY_STUDIO_DRAFT;
  }
}

/** 写失败静默（隐私模式/配额满）：草稿是锦上添花，不该弹错打断输入。 */
export function saveStudioDraft(
  storage: StorageLike | null | undefined,
  board: string,
  draft: StudioDraft,
): void {
  if (!storage) return;
  try {
    storage.setItem(keyOf(board), JSON.stringify(normalizeStudioDraft(draft)));
  } catch {
    /* 忽略 */
  }
}
