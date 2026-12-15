import { describe, expect, it } from "vitest";
import { buildDemoTopics } from "./data/demoTopics";
import { filterAndSortTopics } from "./hooks/useTopics";
import { buildTopicHandoffContext } from "./index";
import { parsePlatformShareInput } from "./services/topicService";
import { calculateTopicSignals } from "./utils/calculateTopicSignals";
import { formatFavoriteRatio, formatMetricCount } from "./utils/formatMetrics";

describe("01 Topic Discovery module", () => {
  it("formats metrics cleanly and shows dash for missing data", () => {
    expect(formatMetricCount(950)).toBe("950");
    expect(formatMetricCount(1_000)).toBe("1k");
    expect(formatMetricCount(3_400)).toBe("3.4k");
    expect(formatMetricCount(12_000)).toBe("1.2w");
    expect(formatMetricCount(158_100)).toBe("15.8w");
    expect(formatMetricCount(null)).toBe("—");
    expect(formatFavoriteRatio(2.41)).toBe("2.4");
    expect(formatFavoriteRatio(null)).toBeNull();
  });

  it("calculates favoriteRatio (favorites/likes) and strict low-follower viral signal", () => {
    const viral = calculateTopicSignals({
      likes: 12_000,
      favorites: 28_000,
      authorFollowers: 3_400,
    });
    expect(viral.favoriteRatio).toBeCloseTo(2.33, 2);
    expect(viral.isLowFollowerViral).toBe(true);

    const bigAccount = calculateTopicSignals({
      likes: 50_000,
      favorites: 100_000,
      authorFollowers: 100_000,
    });
    expect(bigAccount.isLowFollowerViral).toBe(false);

    const missing = calculateTopicSignals({
      likes: null,
      favorites: null,
      authorFollowers: null,
    });
    expect(missing.favoriteRatio).toBeNull();
    expect(missing.isLowFollowerViral).toBe(false);
  });

  it("parses Douyin and Xiaohongshu share links honestly without fabricating metrics", () => {
    const dy = parsePlatformShareInput("7.48 复制打开抖音，看看【AI效率工作流】 https://v.douyin.com/abc123/");
    expect(dy.valid).toBe(true);
    expect(dy.platform).toBe("douyin");
    expect(dy.metricsAvailable).toBe(false);
    expect(dy.extractedTitleHint).toContain("AI效率工作流");

    const xhs = parsePlatformShareInput("https://www.xiaohongshu.com/explore/65f123456");
    expect(xhs.valid).toBe(true);
    expect(xhs.platform).toBe("xiaohongshu");

    const invalid = parsePlatformShareInput("https://example.com/post/1");
    expect(invalid.valid).toBe(false);
  });

  it("combines source tabs, category filters, search, and real sorting", () => {
    const demo = buildDemoTopics();
    expect(demo).toHaveLength(12);
    expect(demo.every((t) => t.sourceType === "demo")).toBe(true);

    const xhsAi = filterAndSortTopics(demo, {
      sourceTab: "xiaohongshu",
      category: "AI效率",
      debouncedQuery: "PPT",
      sortBy: "favoriteRatio",
    });
    expect(xhsAi).toHaveLength(1);
    expect(xhsAi[0].platform).toBe("xiaohongshu");

    const byLikes = filterAndSortTopics(demo, {
      sourceTab: "all",
      category: "全部",
      debouncedQuery: "",
      sortBy: "likes",
    });
    expect((byLikes[0].likes ?? 0)).toBeGreaterThanOrEqual(byLikes[1].likes ?? 0);

    const ctx = buildTopicHandoffContext(demo[0]);
    expect(ctx.topicId).toBe(demo[0].id);
    expect(ctx.title).toBe(demo[0].title);
    expect(ctx.hook).toBe(demo[0].hook);
    expect(ctx.category).toBe(demo[0].category);
    expect(ctx.platform).toBe(demo[0].platform);
  });
});
