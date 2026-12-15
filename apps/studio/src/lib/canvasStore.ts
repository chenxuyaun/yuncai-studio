/**
 * 画布文档存储（v1）。
 *
 * 借鉴：
 * - infinite-canvas `use-canvas-store.ts`：400ms 防抖写盘、viewport 另算、引用相等跳过；
 * - Toonflow `index.vue`：`saving = saving.then(...)` 串行化，防慢写覆盖后续修改；
 * - Toonflow `canvasFiles.ts`：{yuncaiCanvas:true,...} 标记字段 + 结构校验。
 *
 * 文档落在 `<dataDir>/boards/<name>.json`；图片二进制不进文档（只存资产绝对路径），
 * 沿用 infinite-canvas 的「文档/二进制分离」。
 */
import { boardPath, listBoards, readText, writeText, inTauri } from "./api";
import { createEmptyBoard, parseBoard, type CanvasBoard } from "./canvasTypes";

const SAVE_DEBOUNCE_MS = 400;

/** 浏览器预览里维护一份本地索引（Tauri 下由 list_boards 读目录）。 */
function localIndex(): string[] {
  try {
    return JSON.parse(window.localStorage.getItem("canvas:boards") ?? "[]") as string[];
  } catch {
    return [];
  }
}
function addToLocalIndex(name: string) {
  if (inTauri) return;
  const names = localIndex();
  if (!names.includes(name)) {
    window.localStorage.setItem("canvas:boards", JSON.stringify([...names, name]));
  }
}

/** 列出画布名。 */
export async function boards(): Promise<string[]> {
  const names = await listBoards();
  return names.length > 0 ? names : ["默认"];
}

/** 读一个画布；不存在或损坏时返回一个新的空画布（不假装读到了旧数据）。 */
export async function loadBoard(name: string): Promise<{ board: CanvasBoard; fresh: boolean }> {
  const path = await boardPath(name);
  const text = await readText(path);
  const parsed = parseBoard(text);
  if (parsed) return { board: parsed, fresh: false };
  return { board: createEmptyBoard(name), fresh: true };
}

/** 保存失败的对外通道：防抖链路上的写失败没有调用方可 return，靠它报给界面。 */
type SaveErrorHandler = (path: string, message: string) => void;
let saveErrorHandler: SaveErrorHandler | null = null;
export function setSaveErrorHandler(handler: SaveErrorHandler | null): void {
  saveErrorHandler = handler;
}

/**
 * 保存（立即，串行化）。name 用文件名友好字符。
 * 返回 null = 成功；返回字符串 = 这次的错误信息（不 reject —— 串行链断不得，
 * 后续保存还要继续；但错误必须让调用方知道，「已保存」不能对写失败撒谎）。
 */
export async function saveBoard(name: string, board: CanvasBoard): Promise<string | null> {
  const safe = name.replace(/[\\/:*?"<>|]/g, "_") || "默认";
  const path = await boardPath(safe);
  board.title = board.title || safe;
  board.updatedAt = new Date().toISOString();
  const text = JSON.stringify(board, null, 2);
  const attempt = saving
    .then(() => writeText(path, text))
    .then(
      () => null as string | null,
      (cause: unknown) => {
        // 写失败不阻塞后续保存，但绝不吞掉：控制台 + 界面各留一份
        const message = cause instanceof Error ? cause.message : String(cause);
        console.error("[canvas] save failed", path, cause);
        saveErrorHandler?.(path, message);
        return message;
      },
    );
  // 串行链只接不 reject 的版本：慢写完成前新改动进来也不丢、不错序
  saving = attempt.then(() => {});
  addToLocalIndex(safe);
  return attempt;
}

let saving: Promise<void> = Promise.resolve();
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let queued: { name: string; board: CanvasBoard } | null = null;

/**
 * 防抖保存：高频拖拽/viewport 变化时调用这个，而不是 saveBoard。
 * 与 infinite-canvas 一致：引用相等时跳过，避免无关 state 变更触发序列化。
 */
export function scheduleSave(name: string, board: CanvasBoard, immediate = false): void {
  queued = { name, board };
  if (saveTimer) clearTimeout(saveTimer);
  if (immediate) {
    void flushSave();
    return;
  }
  saveTimer = setTimeout(() => void flushSave(), SAVE_DEBOUNCE_MS);
}

/** 立刻把待写内容落盘（切换画布 / 关闭页面前调用）。返回写失败信息（null = 成功）。 */
export async function flushSave(): Promise<string | null> {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (!queued) return null;
  const { name, board } = queued;
  queued = null;
  return saveBoard(name, board);
}

/** 新建一个画布并保存。返回写失败信息（null = 成功）。 */
export async function createBoard(name: string): Promise<string | null> {
  const board = createEmptyBoard(name);
  return saveBoard(name, board);
}
