/**
 * 录音能力探测（纯函数，不 import 任何浏览器/Tauri 依赖）：
 * node 侧可直接断言「没有录音能力时如实返回 false」，避免环境缺失被当成能用。
 */

/**
 * 单段录音上限：2 分钟。超过自动停止并如实提示（Rust 侧另有 12MB 上限；
 * 先在这里截住，避免用户录了十分钟才发现被拒）。
 */
export const MAX_RECORD_MS = 120_000;

export function pickMime(
  candidates: readonly string[],
  hasSupport: (mime: string) => boolean,
): string {
  return candidates.find((mime) => hasSupport(mime)) ?? "";
}

export interface RecordingEnvironment {
  hasMediaDevices: boolean;
  hasMediaRecorder: boolean;
}

/** 依据环境能力判断能不能录音（调用方传入探测结果，便于测试）。 */
export function canRecord(environment: RecordingEnvironment): boolean {
  return environment.hasMediaDevices && environment.hasMediaRecorder;
}

/** 麦克风能力/权限状态（只读探测，不触发录音）。 */
export type MicAvailability = "unsupported" | "granted" | "prompt" | "denied" | "unknown";

export function micFromEnvironment(
  hasApi: boolean,
  permission?: string,
): MicAvailability {
  if (!hasApi) return "unsupported";
  if (permission === "granted" || permission === "denied" || permission === "prompt") {
    return permission;
  }
  return "unknown";
}

/** 给面板看的一句话：只描述能力状态，不冒充「已测通录音」。 */
export function describeMic(availability: MicAvailability): string {
  switch (availability) {
    case "unsupported":
      return "麦克风：不可用（环境没有录音接口）";
    case "granted":
      return "麦克风：已授权（可录音）";
    case "prompt":
      return "麦克风：未授权（点「说话」时请求）";
    case "denied":
      return "麦克风：权限被拒绝（去系统/浏览器设置里允许）";
    default:
      return "麦克风：状态未知（点「说话」时才知道）";
  }
}
