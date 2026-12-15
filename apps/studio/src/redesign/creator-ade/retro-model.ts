export interface PublishRetroRecord {
  views: number;
  likes: number;
  favorites: number;
  /** 完播率（0–100） */
  completionRate?: number;
  note: string;
  recordedAt: number;
}

export interface RetroAggregateSummary {
  publishedCount: number;
  totalViews: number;
  totalLikes: number;
  totalFavorites: number;
  avgSaveRatePct: number;
}

/**
 * 汇总已发布作品的真实复盘数据（零虚假编造，用于驱动下一轮选题与导演迭代）。
 */
export function computeRetroSummary(retros: Array<PublishRetroRecord | null | undefined>): RetroAggregateSummary {
  const valid = retros.filter((r): r is PublishRetroRecord => Boolean(r));
  let totalViews = 0;
  let totalLikes = 0;
  let totalFavorites = 0;
  for (const r of valid) {
    totalViews += Math.max(0, Number(r.views) || 0);
    totalLikes += Math.max(0, Number(r.likes) || 0);
    totalFavorites += Math.max(0, Number(r.favorites) || 0);
  }
  const avgSaveRatePct =
    totalViews > 0 ? Math.round((totalFavorites / totalViews) * 1000) / 10 : 0;
  return {
    publishedCount: valid.length,
    totalViews,
    totalLikes,
    totalFavorites,
    avgSaveRatePct,
  };
}
