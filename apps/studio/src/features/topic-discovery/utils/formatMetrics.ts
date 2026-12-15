/**
 * 指标数字格式化：1000 -> 1k，10000 -> 1w，保留 1 位小数；缺失时如实返回 "—"。
 */
export function formatMetricCount(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value < 0) {
    return "—";
  }
  if (value >= 10_000) {
    const w = value / 10_000;
    return `${Number(w.toFixed(1))}w`;
  }
  if (value >= 1_000) {
    const k = value / 1_000;
    return `${Number(k.toFixed(1))}k`;
  }
  return String(Math.round(value));
}

/**
 * 格式化藏赞比（收藏数 / 点赞数）。
 */
export function formatFavoriteRatio(ratio: number | null | undefined): string | null {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio) || ratio <= 0) {
    return null;
  }
  return ratio.toFixed(1);
}

export function formatRelativeDate(timestampMs: number): string {
  const diff = Date.now() - timestampMs;
  if (diff < 3_600_000) return "1 小时内";
  if (diff < 86_400_000) return `${Math.max(1, Math.floor(diff / 3_600_000))} 小时前`;
  const days = Math.floor(diff / 86_400_000);
  if (days <= 7) return `${days} 天前`;
  return new Date(timestampMs).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
}
