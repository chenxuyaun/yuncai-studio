/**
 * 语音模型（M1 拟人助理）：转写与朗读都走 Rust 可信侧。
 *
 * 为什么不在前端直接调语音服务：
 * - 密钥只存在 Rust/模型中心的密钥存储里，前端从不接触；
 * - CSP 的 connect-src 只允许 self/ipc，前端本来也连不了外部地址；
 * - 录音大小、超时、非回环 HTTPS 校验都和后端同一套口径。
 *
 * 浏览器预览没有 Tauri 运行时：这里如实返回 null，由调用方降级为文本。
 */
import { invoke, inTauri } from "./api-base";

export interface VoiceAudio {
  /** base64 音频（前端拼 data URL 播放）。 */
  base64: string;
  mime: string;
  bytes: number;
}

/**
 * 把一段录音交给语音服务转写，返回文本。
 *
 * `audioBase64` 是 MediaRecorder 录音的 base64；`mime` 与录音一致（如 audio/webm）。
 * 未配置语音服务、录音为空/过大、服务返回空文本都会抛出可读错误（不返回空串冒充成功）。
 */
export async function voiceTranscribe(
  audioBase64: string,
  mime: string,
): Promise<string | null> {
  if (!inTauri) return null;
  return invoke<string>("voice_transcribe", { audioBase64, mime });
}

/**
 * 文字转语音，返回 base64 音频。
 *
 * `voice` 可选：模型中心没有音色字段，默认交给服务端（alloy）；特定服务需要音色时再传。
 * 未配置语音服务会抛出可读错误。
 */
export async function voiceSpeak(
  text: string,
  voice?: string,
): Promise<VoiceAudio | null> {
  if (!inTauri) return null;
  return invoke<VoiceAudio>("voice_speak", { text, voice: voice ?? null });
}

/** 把 TTS 结果变成可直接赋给 <audio src> 的 data URL。 */
export function voiceAudioUrl(audio: VoiceAudio): string {
  return `data:${audio.mime};base64,${audio.base64}`;
}
