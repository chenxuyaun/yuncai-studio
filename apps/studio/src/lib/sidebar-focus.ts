/**
 * 侧栏极简模式偏好（Chat-First Batch 3）：
 * - 新用户或尚未主动保存偏好的用户默认启用极简对话模式（仅呈现「新对话」「对话」「我的作品」「系统设置」）；
 * - 一旦用户显式切换，持久化 "0" 或 "1"，跨重启忠实恢复个人偏好。
 */
export const SIDEBAR_FOCUS_KEY = "yuncai:sidebar:focus";

export function resolveSidebarFocusMode(raw: string | null | undefined): boolean {
  if (raw === null || raw === undefined || raw === "") {
    return true;
  }
  return raw !== "0";
}

export function readSidebarFocusMode(storage?: Pick<Storage, "getItem"> | null): boolean {
  try {
    const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
    return resolveSidebarFocusMode(store?.getItem(SIDEBAR_FOCUS_KEY) ?? null);
  } catch {
    return true;
  }
}

export function writeSidebarFocusMode(
  enabled: boolean,
  storage?: Pick<Storage, "setItem"> | null,
): void {
  try {
    const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
    store?.setItem(SIDEBAR_FOCUS_KEY, enabled ? "1" : "0");
  } catch {
    /* ignore storage quota / private mode */
  }
}
