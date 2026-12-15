import type { DialogueThread } from "../../saios-api";

export interface DialogueStreamEventPayload {
  seq: number;
  streamId: string;
  runId: string;
  threadId: string;
  messageId: string;
  eventType: "started" | "stage" | "delta" | "completed" | "stopped" | "error";
  delta?: string;
  reasoningDelta?: string;
  stage?: string;
  usedStreaming?: boolean;
  error?: string;
  payload?: {
    threads?: DialogueThread[];
    effectiveSkill?: string | null;
    usedStreaming?: boolean;
  };
}

export interface ActiveStreamView {
  streamId: string;
  runId: string;
  threadId: string;
  messageId: string;
  content: string;
  reasoning: string;
  stage: string;
  usedStreaming: boolean;
}

export interface LocalUpdateStatus {
  hasUpdate: boolean;
  canAutoApply: boolean;
  currentVersion: string;
  installerPath?: string | null;
  installerName?: string | null;
  installerMtimeSecs?: number | null;
  installerSizeBytes?: number | null;
  installerSha256Short?: string | null;
  reason: string;
}

/** 对话输入草稿按会话持久化（问题 6）：切页/重启不丢正在输入的内容。 */
export const DIALOGUE_DRAFT_PREFIX = "yuncai:dialogue:draft:";

export function threadPreviewPath(thread: DialogueThread): string | null {
  for (const message of [...thread.messages].reverse()) {
    const mediaPath = message.media?.find(
      (item) => item.kind === "image" && item.status === "done" && item.filePath && !item.fileMissing,
    )?.filePath;
    if (mediaPath) return mediaPath;
    const attachments = message.attachedImages;
    const attachmentPath = attachments?.[attachments.length - 1];
    if (attachmentPath) return attachmentPath;
  }
  return null;
}
