/**
 * 图库 → 助手 的一次性交接。
 *
 * 为什么需要它：创作台的「参考图」是单张模型（`draftRef`），而助手已经支持多参考图计划
 * （`planCreativeShort({ sourceImages })`）。图库多选后要落到**能真正用起来的地方**，
 * 最短路径就是把本地文件列表交给助理面板，由它按多参考图出计划。
 *
 * 约定：
 * - 只交接**一次**（`takeOffered` 取走即清空），避免重复触发；
 * - 最多 4 张（与 `MAX_REFERENCE_IMAGES` 对齐），超出的截断并报告；
 * - 纯内存，不落盘、不跨进程。
 */

export const MAX_OFFERED_SOURCES = 4;

let offered: string[] | null = null;
const listeners = new Set<(paths: string[]) => void>();

/** 规整：去空白、去重、保序、截断到上限。 */
export function normalizeOfferedSources(paths: string[]): { paths: string[]; dropped: number } {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const raw of paths) {
    const path = String(raw ?? "").trim();
    if (!path || seen.has(path)) continue;
    seen.add(path);
    kept.push(path);
  }
  const dropped = Math.max(0, kept.length - MAX_OFFERED_SOURCES);
  return { paths: kept.slice(0, MAX_OFFERED_SOURCES), dropped };
}

/** 图库调用：把已下载到本地的参考图交给助手。返回实际交接的张数与被丢弃的张数。 */
export function offerSources(paths: string[]): { accepted: number; dropped: number } {
  const { paths: clean, dropped } = normalizeOfferedSources(paths);
  if (clean.length === 0) return { accepted: 0, dropped };
  offered = clean;
  for (const listener of listeners) listener(clean);
  return { accepted: clean.length, dropped };
}

/** 助手调用：取走待用参考图（取走即清空）。 */
export function takeOfferedSources(): string[] | null {
  const current = offered;
  offered = null;
  return current;
}

/** 订阅交接事件（返回退订函数）。 */
export function subscribeOfferedSources(listener: (paths: string[]) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 仅测试用：清空内部状态。 */
export function resetOfferedSourcesForTest(): void {
  offered = null;
  listeners.clear();
}
