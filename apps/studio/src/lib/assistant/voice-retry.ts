/**
 * 转写失败的本地状态（第六节：保留录音、允许重试或转为文字）。
 *
 * 纯逻辑，node 可断言；真正的转写在 voice-port.ts（要 Tauri + 语音服务）。
 * 这里只回答三件事：还能不能重试、已经试了几次、给用户看什么话。
 */
export interface VoiceFailure {
  /** 失败的那段录音（base64 + mime），重试时原样再送。 */
  recording: { base64: string; mime: string };
  /** 已尝试次数（含第一次失败）。 */
  attempts: number;
  lastError: string;
}

/** 最多允许「重试」两次，避免无限重试把上游拖死。 */
export const MAX_TRANSCRIBE_RETRIES = 2;

export function makeVoiceFailure(
  recording: { base64: string; mime: string },
  error: unknown,
): VoiceFailure {
  return {
    recording,
    attempts: 1,
    lastError: String(error).slice(0, 120),
  };
}

export function canRetry(failure: VoiceFailure): boolean {
  return failure.attempts < MAX_TRANSCRIBE_RETRIES;
}

export function describeFailure(failure: VoiceFailure): string {
  const tail = canRetry(failure)
    ? `还可以重试 ${MAX_TRANSCRIBE_RETRIES - failure.attempts} 次，或直接打字`
    : "重试次数已用完，请直接打字";
  return `转写失败（录音已保留）：${failure.lastError}；${tail}`;
}

/** 重试再失败：次数 +1、错误更新；录音不变（不重新录）。 */
export function nextVoiceFailure(failure: VoiceFailure, error: unknown): VoiceFailure {
  return {
    recording: failure.recording,
    attempts: failure.attempts + 1,
    lastError: String(error).slice(0, 120),
  };
}
