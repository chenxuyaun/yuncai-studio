import type { DialogueMediaCandidate } from "../saios/saios-api";
import type { ChatImageReference } from "./dialogue-image-input";

export type DialogueVideoEngine = "auto" | "muse" | "scnet_wan22" | "scnet_cosmos3" | "scnet_svd";

export interface ChatVideoOptions {
  forceVideo?: boolean;
  durationSecs?: number;
  ratio?: string;
  videoEngine?: DialogueVideoEngine;
}

export interface ChatVideoRequest {
  content: string;
  attachedImages: string[];
  attachedLabel: string | null;
  attachedMessageId: string | null;
  attachedMediaId: string | null;
  durationSecs: number | null;
  ratio: string | null;
  videoEngine?: DialogueVideoEngine | null;
  forceVideo: boolean;
  idempotencyKey: string;
}

export interface PendingVideoResumeDraft {
  version: 1;
  threadId: string;
  content: string;
  refs: ChatImageReference[];
  options: ChatVideoOptions;
  kind: "config" | "approval";
  message: string;
}

const VIDEO_RESUME_STORAGE_KEY = "yuncai:dialogue-video-resume:v1";
const MAX_RESUME_DRAFT_BYTES = 32_000;

function sanitizeResumeDraft(draft: PendingVideoResumeDraft): PendingVideoResumeDraft | null {
  if (draft.version !== 1 || !draft.threadId || draft.threadId.length > 256 || draft.content.length > 12_000) return null;
  if (draft.kind !== "config" && draft.kind !== "approval") return null;
  if (!Array.isArray(draft.refs) || draft.refs.length > 4) return null;
  const refs = draft.refs.map((ref) => {
    if (!ref || typeof ref.name !== "string" || ref.name.length > 256 || typeof ref.path !== "string" || !ref.path || ref.path.length > 4096) return null;
    return {
      name: ref.name,
      path: ref.path,
      // The chat view rebuilds this URL from the persisted local asset path.
      // Never carry temporary blob URLs across routes.
      url: ref.path,
      ...(typeof ref.messageId === "string" ? { messageId: ref.messageId } : {}),
      ...(typeof ref.mediaId === "string" ? { mediaId: ref.mediaId } : {}),
    };
  });
  if (refs.some((ref) => ref === null)) return null;
  const validEngines = new Set(["auto", "muse", "scnet_wan22", "scnet_cosmos3", "scnet_svd"]);
  const options: ChatVideoOptions = {
    ...(typeof draft.options.forceVideo === "boolean" ? { forceVideo: draft.options.forceVideo } : {}),
    ...(Number.isFinite(draft.options.durationSecs) ? { durationSecs: draft.options.durationSecs } : {}),
    ...(typeof draft.options.ratio === "string" && draft.options.ratio.length <= 32 ? { ratio: draft.options.ratio } : {}),
    ...(typeof draft.options.videoEngine === "string" && validEngines.has(draft.options.videoEngine)
      ? { videoEngine: draft.options.videoEngine as DialogueVideoEngine }
      : {}),
  };
  return {
    version: 1,
    threadId: draft.threadId,
    content: draft.content,
    refs: refs as ChatImageReference[],
    options,
    kind: draft.kind,
    message: typeof draft.message === "string" ? draft.message.slice(0, 2000) : "视频请求已保留。",
  };
}

export function savePendingVideoResumeDraft(draft: PendingVideoResumeDraft): boolean {
  try {
    if (typeof window === "undefined") return false;
    const safeDraft = sanitizeResumeDraft(draft);
    if (!safeDraft) return false;
    const serialized = JSON.stringify(safeDraft);
    if (serialized.length > MAX_RESUME_DRAFT_BYTES) return false;
    window.sessionStorage.setItem(VIDEO_RESUME_STORAGE_KEY, serialized);
    return true;
  } catch {
    return false;
  }
}

export function consumePendingVideoResumeDraft(): PendingVideoResumeDraft | null {
  try {
    if (typeof window === "undefined") return null;
    const raw = window.sessionStorage.getItem(VIDEO_RESUME_STORAGE_KEY);
    if (!raw) return null;
    window.sessionStorage.removeItem(VIDEO_RESUME_STORAGE_KEY);
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const draft = parsed as Partial<PendingVideoResumeDraft>;
    if (draft.version !== 1 || typeof draft.threadId !== "string" || typeof draft.content !== "string" || !Array.isArray(draft.refs)) return null;
    if (draft.kind !== "config" && draft.kind !== "approval") return null;
    if (!draft.refs.every((ref) => ref && typeof ref === "object" && typeof ref.name === "string" && typeof ref.path === "string")) return null;
    return sanitizeResumeDraft({
      version: 1,
      threadId: draft.threadId,
      content: draft.content,
      refs: draft.refs as ChatImageReference[],
      options: draft.options && typeof draft.options === "object" ? draft.options : {},
      kind: draft.kind,
      message: typeof draft.message === "string" ? draft.message : "视频请求已保留。",
    });
  } catch {
    return null;
  }
}

export type VideoActionCardState =
  | {
      kind: "clarify";
      message: string;
      content: string;
      refs: ChatImageReference[];
      candidates: DialogueMediaCandidate[];
    }
  | {
      kind: "confirm";
      message: string;
      content: string;
      refs: ChatImageReference[];
      supportedDurations: number[];
      supportedRatios: string[];
    }
  | {
      kind: "config" | "approval" | "reconcile";
      message: string;
      content?: string;
      refs?: ChatImageReference[];
      options?: ChatVideoOptions;
    };

export function buildChatVideoRequest(
  text: string,
  refs: ChatImageReference[],
  options: ChatVideoOptions,
  idempotencyKey: string,
): ChatVideoRequest {
  const attachedImages = refs.map((ref) => ref.path).filter((path): path is string => Boolean(path));
  const onlyRef = refs.length === 1 ? refs[0] : null;
  return {
    content: text.trim() || (options.forceVideo ? "把这张参考图制作成一段短视频" : ""),
    attachedImages,
    attachedLabel: onlyRef?.name ?? null,
    attachedMessageId: onlyRef?.messageId ?? null,
    attachedMediaId: onlyRef?.mediaId ?? null,
    durationSecs: options.durationSecs ?? null,
    ratio: options.ratio ?? null,
    ...(options.videoEngine && options.videoEngine !== "auto" ? { videoEngine: options.videoEngine } : {}),
    forceVideo: options.forceVideo ?? false,
    idempotencyKey,
  };
}

export function candidateToImageReference(candidate: DialogueMediaCandidate): ChatImageReference | null {
  if (!candidate.filePath || candidate.fileMissing || candidate.status !== "done") return null;
  return {
    name: candidate.label,
    path: candidate.filePath,
    url: candidate.filePath,
    messageId: candidate.messageId,
    mediaId: candidate.mediaId,
  };
}
