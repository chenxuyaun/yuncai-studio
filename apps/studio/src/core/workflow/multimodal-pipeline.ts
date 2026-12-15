/**
 * Phase 4 · 跨模态创作管线（设计工程 → 高清合成 → 送入 AI 视频工作台）。
 */
import { navigateWithContext, saiosRpc } from "../../saios/saios-api";
import type { DesignDocument } from "../document/schema/document.schema";
import type { DesignNode } from "../document/schema/node.schema";
import { exportDesignDocument } from "../export/export-engine";

export async function handoffDocumentToVideo(
  doc: DesignDocument,
  resolveAssetSrc: (node: DesignNode) => string,
): Promise<{ savedPath: string }> {
  const { blob } = await exportDesignDocument(doc, resolveAssetSrc, { format: "png", scale: 2 });
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("编码合成图片失败"));
    reader.readAsDataURL(blob);
  });
  const savedPath = await saiosRpc<string>("upload_image_base64", {
    dataBase64: dataUrl,
    prefix: "video-handoff",
  });
  navigateWithContext("video", {
    imagePaths: [savedPath],
    title: doc.title,
    sourceDocId: doc.id,
  });
  return { savedPath };
}
