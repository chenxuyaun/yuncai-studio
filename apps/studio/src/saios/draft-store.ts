/**
 * 创作页草稿的本地暂存（审查问题 6）。
 *
 * 页面切换即卸载、组件 state 全部丢失。各创作页把「未保存的编辑」按 key
 * 存进 localStorage，切页或重启后能恢复。读写全部吞异常：隐私模式 /
 * 配额满时静默失败，绝不因为草稿暂存把页面搞崩。
 *
 * 存储形状：`{ savedAt: number, data: T }`；旧版小说页写过 `{ savedAt, book }`，
 * 由小说页自己兼容。
 */

export function readDraftEnvelope<T>(key: string): { savedAt: number; data: T } | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt?: number; data?: T };
    if (parsed && parsed.data !== undefined) {
      return { savedAt: parsed.savedAt ?? 0, data: parsed.data };
    }
    return null;
  } catch {
    return null;
  }
}

export function readDraft<T>(key: string): T | null {
  return readDraftEnvelope<T>(key)?.data ?? null;
}

export function writeDraft<T>(key: string, data: T): boolean {
  try {
    window.localStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), data }));
    return true;
  } catch {
    return false;
  }
}

export function clearDraft(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // ignore
  }
}
