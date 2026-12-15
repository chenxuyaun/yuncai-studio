/**
 * 图片上传的统一前端校验（P1-3）。
 *
 * 与后端保持同一口径：
 * - 原文件上限 20 MB（`yz_kernel::MAX_SOURCE_IMAGE_BYTES`）；
 * - Base64 传输约放大 4/3，HTTP Bridge 对两个上传入口单独放宽到 32 MB；
 * - 以真实文件头判断格式，不信任扩展名或 `File.type`。
 *
 * 这里只做「选完就能当场说清楚」的拦截；真正的硬校验仍在 Rust。
 */

export const MAX_ASSET_UPLOAD_BYTES = 20 * 1024 * 1024;
/** 20 MB 原文件经 Base64 后的字节数（向上取整）。 */
export const MAX_ASSET_UPLOAD_BASE64_BYTES = Math.ceil(MAX_ASSET_UPLOAD_BYTES / 3) * 4;
/** HTTP Bridge 图片上传入口的请求体上限。 */
export const MAX_ASSET_UPLOAD_REQUEST_BYTES = 32 * 1024 * 1024;

export const ACCEPTED_IMAGE_MIME = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/svg+xml",
] as const;

export const ACCEPTED_IMAGE_ACCEPT = "image/png,image/jpeg,image/webp,image/gif,image/svg+xml";

export type ImageFormat = "png" | "jpeg" | "webp" | "gif" | "svg";

export type ImageFileInspection =
  | { ok: true; format: ImageFormat; mime: string; size: number; base64Bytes: number }
  | { ok: false; error: string };

function formatMB(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function sniffImageFormat(head: Uint8Array, name: string): { format: ImageFormat; mime: string } | null {
  const starts = (...signature: number[]) => signature.every((byte, index) => head[index] === byte);
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) {
    return { format: "png", mime: "image/png" };
  }
  if (starts(0xff, 0xd8, 0xff)) return { format: "jpeg", mime: "image/jpeg" };
  if (head.length >= 6) {
    const gif = String.fromCharCode(...head.slice(0, 6));
    if (gif === "GIF87a" || gif === "GIF89a") return { format: "gif", mime: "image/gif" };
  }
  if (head.length >= 12) {
    const riff = String.fromCharCode(...head.slice(0, 4));
    const webp = String.fromCharCode(...head.slice(8, 12));
    if (riff === "RIFF" && webp === "WEBP") return { format: "webp", mime: "image/webp" };
  }
  if (name.toLowerCase().endsWith(".svg")) {
    const text = new TextDecoder("utf-8", { fatal: false }).decode(head.slice(0, 512));
    if (text.includes("<svg")) return { format: "svg", mime: "image/svg+xml" };
  }
  return null;
}

/**
 * 读取文件头并校验大小/格式。任何失败都返回可直接展示的中文原因。
 */
export async function inspectImageFile(file: File): Promise<ImageFileInspection> {
  if (!file.size) {
    return { ok: false, error: `“${file.name}”是空文件，无法作为参考图。` };
  }
  if (file.size > MAX_ASSET_UPLOAD_BYTES) {
    return {
      ok: false,
      error: `“${file.name}”${formatMB(file.size)}，超过单张 ${formatMB(MAX_ASSET_UPLOAD_BYTES)} 上限；请先压缩或缩小后再试。`,
    };
  }
  const base64Bytes = Math.ceil(file.size / 3) * 4;
  if (base64Bytes + 1024 > MAX_ASSET_UPLOAD_REQUEST_BYTES) {
    return {
      ok: false,
      error: `“${file.name}”经 Base64 传输约 ${formatMB(base64Bytes)}，超过上传通道 ${formatMB(MAX_ASSET_UPLOAD_REQUEST_BYTES)} 上限；请先压缩。`,
    };
  }
  let head: Uint8Array;
  try {
    head = new Uint8Array(await file.slice(0, 512).arrayBuffer());
  } catch {
    return { ok: false, error: `读取“${file.name}”的文件头失败，请重新选择。` };
  }
  const sniffed = sniffImageFormat(head, file.name);
  if (!sniffed) {
    return {
      ok: false,
      error: `“${file.name}”不是受支持的图片内容（仅 PNG/JPEG/WebP/GIF/SVG）。改扩展名不会通过校验，请重新导出。`,
    };
  }
  return { ok: true, ...sniffed, size: file.size, base64Bytes };
}
