export type TopicPlatform = "douyin" | "xiaohongshu";

export type TopicSourceType = "platform" | "manual" | "demo";

export type TopicCategory =
  | "AI效率"
  | "职场成长"
  | "生活美学"
  | "干货科普"
  | "好物测评"
  | "热点观点";

export type TopicSourceTab =
  | "all"
  | "douyin"
  | "xiaohongshu"
  | "low-follower"
  | "hotspot"
  | "favorites";

export type TopicSortBy = "popularity" | "favoriteRatio" | "likes" | "latest";

export type TopicAnalysisStatus = "idle" | "analyzing" | "done" | "error";

export interface TopicAnalysis {
  titleAnalysis: string;
  hookAnalysis: string;
  audiencePainPoints: string[];
  contentStructure: string[];
  engagementReasons: string[];
  creativeAngles: string[];
  originalitySuggestions: string[];
  /** 明确标记来源：real-ai = 真实调用对话模型；fallback = 离线结构化拆解（非真实模型） */
  source: "real-ai";
  model?: string;
  analyzedAt: number;
}

export interface Topic {
  id: string;
  title: string;
  summary: string;
  hook: string;
  category: TopicCategory;
  platform: TopicPlatform;
  sourceType: TopicSourceType;
  originalUrl?: string;
  coverUrl?: string;
  authorName?: string;
  authorFollowers: number | null;
  likes: number | null;
  favorites: number | null;
  comments: number | null;
  publishedAt: number;
  collected: boolean;
  /** 仅当基于真实数据满足低粉高爆条件时才为 true */
  isLowFollowerViral: boolean;
  /** 明确口径：收藏数 / 点赞数（数据缺失时为 null） */
  favoriteRatio: number | null;
  /** 综合热度分（用于排序） */
  popularityScore: number;
  isHotspot?: boolean;
  notes?: string;
  analysisStatus: TopicAnalysisStatus;
  analysis?: TopicAnalysis | null;
  analysisError?: string | null;
  createdAt: number;
  updatedAt: number;
}

/** 传递给 02 创作工坊的完整选题上下文（不只传一个标题） */
export interface TopicHandoffContext {
  topicId: string;
  title: string;
  summary: string;
  hook: string;
  category: TopicCategory;
  platform: TopicPlatform;
  originalUrl?: string;
  painPoints?: string[];
  contentStructure?: string[];
  creativeAngles?: string[];
  notes?: string;
  sourceLabel: string;
  nonce: string;
}

export const TOPIC_CATEGORIES: TopicCategory[] = [
  "AI效率",
  "职场成长",
  "生活美学",
  "干货科普",
  "好物测评",
  "热点观点",
];
