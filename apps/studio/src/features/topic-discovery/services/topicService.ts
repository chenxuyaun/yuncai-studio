import { inTauri } from "../../../lib/api-base";
import { readText, writeText } from "../../../lib/api-files";
import { getAppInfo } from "../../../lib/api-jobs";
import { saiosRpc } from "../../../saios/saios-api";
import { buildDemoTopics } from "../data/demoTopics";
import type {
  Topic,
  TopicAnalysis,
  TopicCategory,
  TopicPlatform,
} from "../types/topic";
import { calculateTopicSignals } from "../utils/calculateTopicSignals";

export interface HotSourceStatus {
  name: string;
  count: number;
  ok: boolean;
  error?: string | null;
}

export interface LiveHotTopicDto {
  id: string;
  title: string;
  summary: string;
  hook: string;
  category: TopicCategory;
  platform: TopicPlatform;
  sourceType: "platform";
  sourceLabel: string;
  originalUrl: string;
  coverUrl?: string | null;
  authorName: string;
  likes: number | null;
  favorites: number | null;
  comments: number | null;
  hotValue: number | null;
  publishedAt: number;
  isHotspot: boolean;
  popularityScore: number;
}

export interface LiveHotTopicsResponse {
  fetchedAt: number;
  complianceNote: string;
  sources: HotSourceStatus[];
  items: LiveHotTopicDto[];
}

export interface TopicDiscoveryPersistedState {
  version: number;
  favoriteIds: string[];
  manualTopics: Topic[];
  liveTopics?: Topic[];
  liveFetchedAt?: number;
  liveSources?: HotSourceStatus[];
  deletedIds: string[];
  analysisCache: Record<string, TopicAnalysis>;
}

const STORAGE_KEY = "topic-discovery-state.json";

const EMPTY_STATE: TopicDiscoveryPersistedState = {
  version: 1,
  favoriteIds: [],
  manualTopics: [],
  deletedIds: [],
  analysisCache: {},
};

async function resolveStoragePath(): Promise<string> {
  if (!inTauri) return STORAGE_KEY;
  const info = await getAppInfo();
  const root = info?.dataDir ?? "云章";
  return `${root}\\${STORAGE_KEY}`;
}

export async function loadTopicDiscoveryState(): Promise<TopicDiscoveryPersistedState> {
  try {
    const path = await resolveStoragePath();
    const raw = await readText(path);
    if (!raw) return { ...EMPTY_STATE };
    const parsed = JSON.parse(raw) as Partial<TopicDiscoveryPersistedState>;
    return {
      version: 1,
      favoriteIds: Array.isArray(parsed.favoriteIds) ? parsed.favoriteIds.map(String) : [],
      manualTopics: Array.isArray(parsed.manualTopics) ? parsed.manualTopics : [],
      liveTopics: Array.isArray(parsed.liveTopics) ? parsed.liveTopics : [],
      liveFetchedAt: typeof parsed.liveFetchedAt === "number" ? parsed.liveFetchedAt : 0,
      liveSources: Array.isArray(parsed.liveSources) ? parsed.liveSources : [],
      deletedIds: Array.isArray(parsed.deletedIds) ? parsed.deletedIds.map(String) : [],
      analysisCache:
        parsed.analysisCache && typeof parsed.analysisCache === "object"
          ? parsed.analysisCache
          : {},
    };
  } catch {
    return { ...EMPTY_STATE };
  }
}

export async function saveTopicDiscoveryState(
  state: TopicDiscoveryPersistedState,
): Promise<void> {
  const path = await resolveStoragePath();
  await writeText(path, JSON.stringify(state, null, 2));
}

export function mapLiveDtoToTopic(dto: LiveHotTopicDto): Topic {
  const signals = calculateTopicSignals({
    likes: dto.likes,
    favorites: dto.favorites,
    comments: dto.comments,
    authorFollowers: null,
  });
  return {
    id: dto.id,
    title: dto.title,
    summary: dto.summary,
    hook: dto.hook,
    category: dto.category,
    platform: dto.platform,
    sourceType: "platform",
    originalUrl: dto.originalUrl,
    coverUrl: dto.coverUrl || undefined,
    authorName: dto.authorName,
    authorFollowers: null,
    likes: dto.likes,
    favorites: dto.favorites,
    comments: dto.comments,
    publishedAt: dto.publishedAt,
    collected: false,
    isLowFollowerViral: signals.isLowFollowerViral,
    favoriteRatio: signals.favoriteRatio,
    popularityScore: dto.popularityScore || signals.popularityScore,
    isHotspot: dto.isHotspot,
    notes: `${dto.sourceLabel}（免登录官方公开源）`,
    analysisStatus: "idle",
    analysis: null,
    createdAt: dto.publishedAt,
    updatedAt: dto.publishedAt,
  };
}

/** 调用 Rust 后端免登录公开热榜接口（抖音公开热榜 / B站全站热门 / 微博公开热搜，0 Cookie 0 封号风险） */
export async function fetchLiveHotTopics(perSource = 8): Promise<LiveHotTopicsResponse> {
  return saiosRpc<LiveHotTopicsResponse>("fetch_live_hot_topics_cmd", { perSource });
}

export async function loadAllTopics(): Promise<{
  topics: Topic[];
  state: TopicDiscoveryPersistedState;
  hasLiveData: boolean;
}> {
  const state = await loadTopicDiscoveryState();
  const favSet = new Set(state.favoriteIds);
  const deletedSet = new Set(state.deletedIds);

  const manualTopics = state.manualTopics.filter((t) => !deletedSet.has(t.id));
  const liveTopics = (state.liveTopics ?? []).filter((t) => !deletedSet.has(t.id));
  const hasLiveData = liveTopics.length > 0;
  // 有真实公开热榜数据时不再混入假样例；仅在完全离线且无缓存时用样例兜底
  const baseTopics = hasLiveData
    ? liveTopics
    : buildDemoTopics().filter((t) => !deletedSet.has(t.id));

  const merged = [...manualTopics, ...baseTopics].map((topic) => {
    const cached = state.analysisCache[topic.id] ?? topic.analysis ?? null;
    return {
      ...topic,
      collected: favSet.has(topic.id),
      analysis: cached,
      analysisStatus: cached ? ("done" as const) : ("idle" as const),
    };
  });

  return { topics: merged, state, hasLiveData };
}

export interface CreateManualTopicInput {
  title: string;
  summary?: string;
  hook?: string;
  category: TopicCategory;
  platform: TopicPlatform;
  originalUrl?: string;
  notes?: string;
}

export function buildManualTopic(input: CreateManualTopicInput): Topic {
  const now = Date.now();
  const signals = calculateTopicSignals({
    likes: null,
    favorites: null,
    comments: null,
    authorFollowers: null,
  });
  return {
    id: `manual-${now}-${Math.random().toString(36).slice(2, 6)}`,
    title: input.title.trim(),
    summary: (input.summary ?? "").trim() || "手动创建的原创选题",
    hook: (input.hook ?? "").trim() || input.title.trim(),
    category: input.category,
    platform: input.platform,
    sourceType: "manual",
    originalUrl: input.originalUrl?.trim() || undefined,
    authorName: "我的选题",
    authorFollowers: null,
    likes: null,
    favorites: null,
    comments: null,
    publishedAt: now,
    collected: true,
    isLowFollowerViral: signals.isLowFollowerViral,
    favoriteRatio: signals.favoriteRatio,
    popularityScore: signals.popularityScore,
    notes: input.notes?.trim() || undefined,
    analysisStatus: "idle",
    analysis: null,
    createdAt: now,
    updatedAt: now,
  };
}

export interface ParsedLinkPreview {
  valid: boolean;
  platform?: TopicPlatform;
  normalizedUrl?: string;
  extractedTitleHint?: string;
  metricsAvailable: boolean;
  notice: string;
  error?: string;
}

const DOUYIN_HOST_RE = /(?:^|\.)(?:douyin\.com|iesdouyin\.com)$/i;
const XHS_HOST_RE = /(?:^|\.)(?:xiaohongshu\.com|xhslink\.com)$/i;

/**
 * 校验并提取抖音/小红书分享口令或链接。
 * 诚实原则：不伪造平台抓取到的点赞/收藏/粉丝数据；无法免登录直采时如实标记不可获取。
 */
export function parsePlatformShareInput(rawInput: string): ParsedLinkPreview {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      valid: false,
      metricsAvailable: false,
      notice: "",
      error: "请粘贴抖音或小红书作品链接（支持直接粘贴手机端分享口令）",
    };
  }

  const urlMatch = trimmed.match(/https?:\/\/[^\s"'<>]+/i);
  if (!urlMatch) {
    return {
      valid: false,
      metricsAvailable: false,
      notice: "",
      error: "未识别到有效的 http/https 链接，请检查粘贴内容",
    };
  }

  const rawUrl = urlMatch[0].replace(/[，。！？、,.;!?]+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      valid: false,
      metricsAvailable: false,
      notice: "",
      error: "链接格式不合法，请粘贴完整的抖音或小红书作品链接",
    };
  }

  let platform: TopicPlatform | null = null;
  if (DOUYIN_HOST_RE.test(parsed.hostname)) {
    platform = "douyin";
  } else if (XHS_HOST_RE.test(parsed.hostname)) {
    platform = "xiaohongshu";
  }

  if (!platform) {
    return {
      valid: false,
      metricsAvailable: false,
      notice: "",
      error: "目前仅支持抖音（douyin.com）与小红书（xiaohongshu.com / xhslink.com）链接",
    };
  }

  // 从手机端分享口令里提取附带的标题文本（例如「7.48 复制打开抖音，看看【xxx】 https://...」）
  const textWithoutUrl = trimmed
    .replace(urlMatch[0], "")
    .replace(/^\d+\.\d+\s+/, "")
    .replace(/复制此链接.*?打开(?:抖音|小红书)[^，。:\n]*/g, "")
    .replace(/[【】\[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const extractedTitleHint = textWithoutUrl.length >= 4 ? textWithoutUrl.slice(0, 60) : "";

  return {
    valid: true,
    platform,
    normalizedUrl: parsed.toString(),
    extractedTitleHint: extractedTitleHint || undefined,
    metricsAvailable: false,
    notice:
      "已识别链接来源。因平台权限与风控限制，当前未绕过登录抓取实时点赞/收藏/粉丝数据（将如实显示为「暂无数据」）；请核对或补充标题与内容要点后，再进行 AI 结构化拆解或保存为我的选题。",
  };
}
