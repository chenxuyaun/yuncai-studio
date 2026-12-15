/**
 * 对话视图动效：能不能动、怎么动。
 * 移植自 explame/codeg 的 lib/chat-motion.ts 契约（只取动效语义，不含其运行时）。
 *
 * 两个开关关掉它：外观设置里「对话动效」关 → <html data-chat-animations="off">
 * （index.css 的 .chat-motion-scope 里所有 CSS 动画/过渡随之停用）；
 * 系统 reduced-motion 偏好同样停用。脚本驱动的动画够不着样式表，
 * 所以它动手之前先问 chatMotionAllowed()；组件里用 useChatMotion()。
 */

import { useSyncExternalStore } from "react";

export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
export const CHAT_MOTIONS_KEY = "yuncai-chat-animations";

/** 怎么动。时长以「跟得上、又不至于回复本身滞后自己」为准；曲线一律减速收尾。 */
export const CHAT_MOTION = {
  /** 挪了位置的东西：从旧位置滑到新位置。 */
  move: { duration: 300, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
  /** 新出现的东西：淡入并上升这么多像素。 */
  enter: { duration: 240, easing: "cubic-bezier(0.22, 1, 0.36, 1)", rise: 4 },
} as const;

/** 用户开关（localStorage）；缺省 = 开。 */
export function readChatAnimationsEnabled(): boolean {
  if (typeof window === "undefined") return true;
  try {
    return window.localStorage.getItem(CHAT_MOTIONS_KEY) !== "off";
  } catch {
    return true;
  }
}

export function persistChatAnimations(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(CHAT_MOTIONS_KEY, enabled ? "on" : "off");
  } catch {
    /* 存储被禁用：仅本次会话生效 */
  }
}

/** 把开关状态落到 <html>（CSS 侧靠它停用 scope 内所有动画）。 */
export function applyChatAnimations(enabled: boolean): void {
  if (typeof document === "undefined") return;
  if (enabled) {
    document.documentElement.removeAttribute("data-chat-animations");
  } else {
    document.documentElement.setAttribute("data-chat-animations", "off");
  }
}

/** 脚本驱动动画此刻是否可播（开关 + 系统偏好双重判定）。 */
export function chatMotionAllowed(): boolean {
  if (typeof document === "undefined" || typeof window === "undefined") {
    return false;
  }
  if (document.documentElement.getAttribute("data-chat-animations") === "off") {
    return false;
  }
  return !window.matchMedia?.(REDUCED_MOTION_QUERY).matches;
}

// 一个 matchMedia 查询 + 一个监听器供全体读者共用：时间线里每个块都要读它。
let reducedMotionQuery: MediaQueryList | null | undefined;
const reducedMotionReaders = new Set<() => void>();

function reducedMotionList(): MediaQueryList | null {
  if (reducedMotionQuery === undefined) {
    reducedMotionQuery = window.matchMedia?.(REDUCED_MOTION_QUERY) ?? null;
    reducedMotionQuery?.addEventListener?.("change", () => {
      for (const reader of reducedMotionReaders) reader();
    });
  }
  return reducedMotionQuery;
}

function subscribeReducedMotion(onChange: () => void): () => void {
  reducedMotionList()?.addEventListener?.("change", onChange);
  reducedMotionReaders.add(onChange);
  return () => {
    reducedMotionReaders.delete(onChange);
    reducedMotionList()?.removeEventListener?.("change", onChange);
  };
}

/** 系统 reduced-motion 偏好（随改随生效）。 */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribeReducedMotion,
    () => reducedMotionList()?.matches ?? false,
    () => false,
  );
}
