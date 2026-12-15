/**
 * 语音采集与播报的最小封装（M1）。
 *
 * 采集：WebView2 里用 MediaRecorder；拿不到麦克风（权限被拒 / 没有设备）就返回 null，
 * 由面板如实提示并降级为文字输入 —— 不伪造「能听」。
 * 播报：TTS 音频由 Rust 返回 base64，这里只负责转 data URL 播放。
 *
 * 纯函数（pickMime / recordingSupported）在 node 侧可断言；采集本身依赖浏览器。
 */
import { voiceAudioUrl, voiceSpeak, voiceTranscribe } from "../api-voice";
import type { VoiceAudio } from "../api-voice";
import { canRecord, MAX_RECORD_MS, pickMime as pickMimeFrom } from "./voice-mime";

export interface Recording {
  base64: string;
  mime: string;
  /** 达到录音时长上限被自动停止（提示用，不影响转写）。 */
  limited?: boolean;
}

const MIME_CANDIDATES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/ogg;codecs=opus",
  "audio/mp4",
];

/** 选第一个浏览器支持的录音格式（都没有就交给浏览器默认）。 */
export function pickMime(candidates: readonly string[]): string {
  return pickMimeFrom(candidates, (mime) =>
    typeof MediaRecorder !== "undefined" && typeof MediaRecorder.isTypeSupported === "function"
      ? MediaRecorder.isTypeSupported(mime)
      : false,
  );
}

/** 有没有录音能力（node/浏览器预览里为 false）。 */
export function recordingSupported(): boolean {
  return canRecord({
    hasMediaDevices:
      typeof navigator !== "undefined" &&
      typeof navigator.mediaDevices?.getUserMedia === "function",
    hasMediaRecorder: typeof MediaRecorder !== "undefined",
  });
}

async function blobToBase64(blob: Blob): Promise<string> {
  const buffer = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < buffer.length; index += chunk) {
    binary += String.fromCharCode(...buffer.subarray(index, index + chunk));
  }
  return btoa(binary);
}

export interface Recorder {
  /** 结束录音并返回 base64 + mime。 */
  stop(): Promise<Recording>;
  /** 放弃这段录音（释放麦克风，不上传）。 */
  cancel(): void;
}

/**
 * 开始录音。麦克风不可用时抛错（调用方要如实提示，不要静默假装在听）。
 */
export async function beginRecording(): Promise<Recorder> {
  if (!recordingSupported()) {
    throw new Error("这个环境没有录音能力（浏览器预览或系统未授权麦克风）");
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const mime = pickMime(MIME_CANDIDATES);
  const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  const chunks: Blob[] = [];
  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  };
  const stopped = new Promise<Blob>((resolve) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: recorder.mimeType || mime || "audio/webm" }));
  });
  recorder.start();
  const release = () => stream.getTracks().forEach((track) => track.stop());
  let limited = false;
  let limitTimer: ReturnType<typeof setTimeout> | null = null;
  const stopOnce = () => {
    if (limitTimer) {
      clearTimeout(limitTimer);
      limitTimer = null;
    }
    try {
      recorder.stop();
    } catch {
      // 已经停了（例如上限已触发）就算了。
    }
  };
  limitTimer = setTimeout(() => {
    limited = true;
    stopOnce();
  }, MAX_RECORD_MS);
  return {
    async stop() {
      stopOnce();
      release();
      // onstop 理论上必到；万一没来，3 秒后用手上已有的数据，别把界面卡在「转写中」。
      const fallback = new Promise<Blob>((resolve) => {
        setTimeout(
          () => resolve(new Blob(chunks, { type: recorder.mimeType || mime || "audio/webm" })),
          3000,
        );
      });
      const blob = await Promise.race([stopped, fallback]);
      return { base64: await blobToBase64(blob), mime: blob.type || "audio/webm", limited };
    },
    cancel() {
      stopOnce();
      release();
    },
  };
}

/** 转写这段录音（走 Rust 可信侧）；失败抛错。 */
export async function transcribeRecording(recording: Recording): Promise<string> {
  const text = await voiceTranscribe(recording.base64, recording.mime);
  if (text === null) throw new Error("浏览器预览没有语音转写（需要桌面端）");
  return text;
}

/** 朗读一段文字；返回可播放的 data URL（拿不到就抛错，调用方决定是否提示）。 */
export async function speakText(text: string, voice?: string): Promise<string> {
  const audio: VoiceAudio | null = await voiceSpeak(text, voice);
  if (!audio) throw new Error("浏览器预览没有语音朗读（需要桌面端）");
  return voiceAudioUrl(audio);
}
