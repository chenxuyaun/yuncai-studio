/**
 * 镜头 / 片头卡的时长规则。
 *
 * 后端 `video_tools::validate` 只认 1–15 秒，这里保持同一口径，
 * 免得界面上能敲出来的值被后端拒掉。
 */
export const CLIP_MIN_SECONDS = 1;
export const CLIP_MAX_SECONDS = 15;

/** 归一到 0.1 秒并夹在 1–15 秒内。 */
export function clampClipSeconds(value: number): number {
  if (!Number.isFinite(value)) return CLIP_MIN_SECONDS;
  return Math.min(CLIP_MAX_SECONDS, Math.max(CLIP_MIN_SECONDS, Math.round(value * 10) / 10));
}

/** 转场重叠时长允许范围（秒）；后端 `video_tools::TRANSITION_MIN/MAX` 的同一口径。 */
export const TRANSITION_MIN_SECONDS = 0.1;
export const TRANSITION_MAX_SECONDS = 3.0;
/** xfade 类转场的默认重叠时长；后端 `video_tools::XFADE_SECONDS` 的同一口径。 */
export const DEFAULT_TRANSITION_SECONDS = 0.6;

/** 归一到 0.1 秒并夹在 0.1–3.0 秒内。 */
export function clampTransitionSeconds(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_TRANSITION_SECONDS;
  return Math.min(
    TRANSITION_MAX_SECONDS,
    Math.max(TRANSITION_MIN_SECONDS, Math.round(value * 10) / 10),
  );
}

/** slide / up / zoom 是 xfade 重叠转场（会缩短总时长）；none / fade 不是。 */
export function usesXfadeTransition(transition: string): boolean {
  return transition === "slide" || transition === "up" || transition === "zoom";
}

/**
 * 前端侧的成片总时长估算，与后端 `video_tools::output_duration` 同一公式：
 * xfade 重叠转场比各段之和短 `转场时长 × (段数 - 1)`，硬切 / 淡入淡出不缩。
 * 「约 X 秒」的展示、后端校验、实际渲染三处共用这一套数学，不许各算各的。
 */
export function estimatedTotalSeconds(
  clips: { duration: number }[],
  transition: string,
  transitionSeconds: number,
): number {
  const total = clips.reduce((sum, clip) => sum + clip.duration, 0);
  if (!usesXfadeTransition(transition) || clips.length < 2) return total;
  return Math.max(0.1, total - transitionSeconds * (clips.length - 1));
}

/** 3 就显示 "3"，3.5 显示 "3.5"（输入框里不留多余的小数点）。 */
export function formatSeconds(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}
