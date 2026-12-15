/**
 * 拟人形象的状态映射（第六节）：形象必须由真实会话阶段驱动，不是循环动画。
 * 纯函数、不 import 浏览器依赖，node 可直接断言每个阶段都有对应表情。
 */
import type { AssistantPhase } from "./session";

export const AVATAR_MOODS = [
  "idle",
  "listening",
  "busy",
  "waiting",
  "executing",
  "paused",
  "done",
  "failed",
] as const;

export type AvatarMood = (typeof AVATAR_MOODS)[number];

export function avatarMood(phase: AssistantPhase | string): AvatarMood {
  switch (phase) {
    case "listening":
      return "listening";
    case "transcribing":
    case "understanding":
    case "thinking":
    case "planning":
      return "busy";
    case "clarification":
    case "awaiting-confirm":
    case "selecting":
      return "waiting";
    case "executing":
    case "verifying":
      return "executing";
    case "paused":
      return "paused";
    case "cancelling":
    case "cancelled":
      return "paused";
    case "done":
      return "done";
    case "error":
    case "recoverable":
      return "failed";
    default:
      return "idle";
  }
}
