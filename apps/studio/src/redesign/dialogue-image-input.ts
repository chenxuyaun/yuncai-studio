import { stableRequestId } from "../saios/pages/dialogue/dialogue-input";

export interface ChatImageReference {
  name: string;
  url: string;
  path?: string;
  messageId?: string;
  mediaId?: string;
}

export interface ChatImageRequest {
  content: string;
  attachedImages: string[];
  attachedLabel: string | null;
  attachedMessageId: string | null;
  attachedMediaId: string | null;
  idempotencyKey: string;
}

export interface ChatVisionRequest {
  content: string;
  attachedImages: string[];
  idempotencyKey: string;
}

export function buildChatImageRequest(
  threadId: string,
  text: string,
  refs: ChatImageReference[],
): ChatImageRequest {
  const attachedImages = refs.map((ref) => ref.path).filter((path): path is string => Boolean(path));
  const content = text.trim() || (refs.some((ref) => ref.mediaId)
    ? "基于这张参考图优化细节并重新生成"
    : "基于这张参考图创作一张新图");
  const refSignature = attachedImages.join("|");
  const fingerprint = `${content}::${refSignature}`;
  const onlyRef = refs.length === 1 ? refs[0] : null;

  return {
    content,
    attachedImages,
    attachedLabel: onlyRef?.name ?? null,
    attachedMessageId: onlyRef?.messageId ?? null,
    attachedMediaId: onlyRef?.mediaId ?? null,
    idempotencyKey: stableRequestId(threadId, fingerprint),
  };
}

export function buildChatVisionRequest(
  threadId: string,
  text: string,
  refs: ChatImageReference[],
): ChatVisionRequest {
  const attachedImages = refs.map((ref) => ref.path).filter((path): path is string => Boolean(path));
  const content = text.trim() || "请描述图片中的主要内容，并指出你不确定的地方。";
  return {
    content,
    attachedImages,
    idempotencyKey: stableRequestId(threadId, `${content}::${attachedImages.join("|")}`),
  };
}
