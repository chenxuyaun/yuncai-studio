/** 问题 21：把任意抛出的值转成可读的一句话摘要（不把对象直接渲染给用户）。 */
export function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message || error.name || "未知错误";
  }
  if (typeof error === "string") {
    return error.trim() || "未知错误";
  }
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    // 循环引用等无法 JSON 序列化的值：退回 String()。
    return String(error);
  }
}

/**
 * 懒加载 chunk 加载失败（网络中断、应用更新后旧 chunk 404 等）。
 * 这类错误 React lazy 会缓存失败结果，原地重试必然复现，只能整页刷新。
 */
export function isChunkLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const text = `${error.name} ${error.message}`;
  return /ChunkLoadError|Loading chunk|importing a module|Failed to fetch dynamically/i.test(text);
}
