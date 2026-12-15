export interface TopicSignalInput {
  likes: number | null;
  favorites: number | null;
  comments?: number | null;
  authorFollowers: number | null;
}

export interface TopicSignalMetrics {
  /** 明确口径：收藏数 / 点赞数 */
  favoriteRatio: number | null;
  /**
   * 低粉高爆严格判定规则（基于实际数据，不随意贴标）：
   * 1. 作者粉丝数明确存在且 <= 15,000（低粉门槛）；
   * 2. 点赞数 >= 3,000；
   * 3. 互动总量 (点赞 + 收藏) >= 粉丝数 * 3（互动显著高于粉丝规模）。
   */
  isLowFollowerViral: boolean;
  /** 综合热度分，用于「综合热度」排序 */
  popularityScore: number;
}

export function calculateTopicSignals(input: TopicSignalInput): TopicSignalMetrics {
  const likes = input.likes !== null && Number.isFinite(input.likes) && input.likes >= 0 ? input.likes : null;
  const favorites =
    input.favorites !== null && Number.isFinite(input.favorites) && input.favorites >= 0
      ? input.favorites
      : null;
  const comments =
    input.comments !== null && input.comments !== undefined && Number.isFinite(input.comments) && input.comments >= 0
      ? input.comments
      : 0;
  const followers =
    input.authorFollowers !== null && Number.isFinite(input.authorFollowers) && input.authorFollowers >= 0
      ? input.authorFollowers
      : null;

  const favoriteRatio =
    likes !== null && likes > 0 && favorites !== null
      ? Math.round((favorites / likes) * 100) / 100
      : null;

  const totalEngagement = (likes ?? 0) + (favorites ?? 0);
  const isLowFollowerViral =
    followers !== null &&
    followers > 0 &&
    followers <= 15_000 &&
    likes !== null &&
    likes >= 3_000 &&
    totalEngagement >= followers * 3;

  // 综合热度分：互动加权 + 藏赞比加成 + 低粉高爆权重
  const baseScore = (likes ?? 0) * 1.0 + (favorites ?? 0) * 1.6 + comments * 2.5;
  const ratioBoost = favoriteRatio !== null ? 1 + Math.min(favoriteRatio, 4) * 0.15 : 1;
  const viralBoost = isLowFollowerViral ? 1.25 : 1;
  const popularityScore = Math.round(baseScore * ratioBoost * viralBoost);

  return {
    favoriteRatio,
    isLowFollowerViral,
    popularityScore,
  };
}
