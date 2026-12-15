/**
 * 源图大小（Q6-b 的纯逻辑层）：面板选完图就能量大小、当场说清楚，
 * 不必等执行时让 kernel 报「超过上限」。
 *
 * 口径：
 * - 上限与 kernel 的 `MAX_SOURCE_IMAGE_BYTES` 保持一致（`crates/yz-kernel/src/provider.rs`），
 *   改一处必须改两处；这里只负责「显示与判断」，真正的硬拦截在 kernel。
 * - 大小未知（浏览器预览、读不到）时不拦、也不编数字——返回 null，由调用方按未知处理。
 */

/** 20 MB：与 kernel 的源图上限一致。 */
export const MAX_SOURCE_IMAGE_BYTES = 20 * 1024 * 1024;

/** 人类可读的 MB（一位小数）。 */
export function formatMegaBytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** 超没超限；未知大小（null/NaN/负数）一律不算超限（不猜）。 */
export function isSourceImageTooLarge(bytes: number | null | undefined): boolean {
  return typeof bytes === "number" && Number.isFinite(bytes) && bytes > MAX_SOURCE_IMAGE_BYTES;
}

/**
 * 选图后的提示文案。
 * - 超限：说清实际大小、上限、怎么办；
 * - 正好卡在「四舍五入后一样大」时补中文字节数，避免出现「20.0 MB 超过上限 20.0 MB」这种读不通的话；
 * - 未超限：返回 null（不打扰）。
 */
export function describeSourceImageSize(bytes: number | null | undefined): string | null {
  if (!isSourceImageTooLarge(bytes)) return null;
  const size = bytes as number;
  const sizeText = formatMegaBytes(size);
  const limitText = formatMegaBytes(MAX_SOURCE_IMAGE_BYTES);
  const detail =
    sizeText === limitText ? `${sizeText}（${size.toLocaleString("en-US")} 字节）` : sizeText;
  return `这张图 ${detail}，超过上限 ${limitText}：请换一张小一点的图，或先压缩再试`;
}
