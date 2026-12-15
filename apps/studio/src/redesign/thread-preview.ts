import { saiosAssetUrl, type DialogueMediaItem, type DialogueThread } from "../saios/saios-api";

export interface ThreadCoverPreview {
  kind: "image" | "video";
  /** Static image URL (generated image or video's source image poster). */
  cover?: string;
  /** Video asset URL used only when no static poster image is available. */
  videoSrc?: string;
  /** True while the latest media item is still queued or running. */
  running?: boolean;
}

function isRunningStatus(status: string): boolean {
  return status === "pending" || status === "running" || status === "reconcile_pending";
}

function mediaToPreview(item: DialogueMediaItem): ThreadCoverPreview | null {
  const filePath = item.filePath?.trim() || "";
  const sourceImagePath = item.sourceImagePath?.trim() || "";
  const fileMissing = Boolean(item.fileMissing);

  if (item.kind === "video") {
    if (item.status === "done" && filePath && !fileMissing) {
      return {
        kind: "video",
        cover: sourceImagePath ? saiosAssetUrl(sourceImagePath) : undefined,
        videoSrc: saiosAssetUrl(filePath),
      };
    }
    if (isRunningStatus(item.status)) {
      return {
        kind: "video",
        cover: sourceImagePath ? saiosAssetUrl(sourceImagePath) : undefined,
        running: true,
      };
    }
    return null;
  }

  if (item.kind === "image") {
    if (item.status === "done" && filePath && !fileMissing) {
      return {
        kind: "image",
        cover: saiosAssetUrl(filePath),
      };
    }
    if (isRunningStatus(item.status)) {
      return {
        kind: "image",
        running: true,
      };
    }
  }

  return null;
}

/**
 * Derive a real sidebar thumbnail from persisted DialogueMessage.media entries.
 * Pure text conversations or failed/missing media return undefined so the UI
 * displays a neutral chat placeholder rather than fabricating a cover image.
 */
export function resolveThreadCoverPreview(thread: DialogueThread): ThreadCoverPreview | undefined {
  let fallbackRunning: ThreadCoverPreview | undefined;
  for (let i = thread.messages.length - 1; i >= 0; i -= 1) {
    const media = thread.messages[i]?.media;
    if (!media?.length) continue;
    for (let j = media.length - 1; j >= 0; j -= 1) {
      const preview = mediaToPreview(media[j]);
      if (!preview) continue;
      if (!preview.running) return preview;
      if (!fallbackRunning) fallbackRunning = preview;
    }
  }
  return fallbackRunning;
}
