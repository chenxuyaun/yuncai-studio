import { chatComplete } from "../../lib/api-chat";
import type { VideoMotion } from "../../lib/api-video";
import { saiosRpc } from "../../saios/saios-api";
import { executeProviderChain } from "../creator-ade/provider-registry";
import { formatChannelRulesForPrompt, loadChannelRules } from "../creator-ade/channel-rules";
import type { AiDirectorProfile } from "./ai-directors";
import type { CreatorPlatformId } from "./platform-presets";
import { getPlatformPreset } from "./platform-presets";
import { SHOT_SCALE_META, type CreatorStylePack, type ShotScale } from "./style-packs";

export interface TopicResearchItem {
  title: string;
  snippet: string;
  url?: string;
  source?: string;
}

export interface TopicResearchPacket {
  query: string;
  source: string;
  items: TopicResearchItem[];
  summaryText: string;
}

export interface CreatorShotPlan {
  id: string;
  /** 用于生图的画面描述（具体景别+主体动作+环境，拒绝抽象词） */
  visualPrompt: string;
  /** 口播字幕/图文卡片金句（可用【关键词】触发高亮） */
  caption: string;
  /** 图文页小标题（小红书/公众号配图用） */
  cardHeading: string;
  /** 短视频单镜时长（秒，推荐 1.8–3.2） */
  durationSec: number;
  /** 短视频动感运镜 */
  motion: VideoMotion;
  /** 景别尺度：航拍远景 / 城市全景 / 环境群像 / 意象空镜 / 人物近景 */
  shotScale?: ShotScale;
  /** 该镜是否需要主角出镜（仅人物近景为 true，宏观/群像/空镜为 false，彻底告别全片大头照） */
  includeSubject?: boolean;
}

export interface PlatformCopyPack {
  xhs: { title: string; body: string; tags: string[] };
  douyin: { title: string; caption: string; tags: string[] };
  article: { title: string; body: string; tags: string[] };
}

export interface CreatorContentPlan {
  topic: string;
  selectedTitleIndex: number;
  titles: string[];
  hookText: string;
  coverTitle: string;
  coverSubtitle: string;
  coverBadge: string;
  subjectLock: string;
  /** 发布后立刻自评置顶的互动钩子话术 */
  pinnedComment: string;
  shots: CreatorShotPlan[];
  platformCopy: PlatformCopyPack;
  source: "llm" | "fallback";
  /** 第 1 步联网查证到的真实事实条目（供核对，防编造） */
  researchFacts?: TopicResearchItem[];
  /** 第 2 步大模型初稿（去 AI 味之前，供 Diff 审校面板高亮对比） */
  rawArticleDraft?: string;
  /** 第 2/3 步生成的完整口播原稿/去 AI 味定稿（用户可先改文章再拆镜） */
  articleDraft?: string;
  /** 去 AI 味改写引擎标识（ronghua-160 | llm-deslop | local） */
  deslopEngine?: string;
}

export type VideoDurationTierId = "fast15" | "standard40" | "deep55";

export interface VideoDurationTier {
  id: VideoDurationTierId;
  label: string;
  rangeLabel: string;
  shotCount: number;
  targetTotalSec: number;
  perShotSec: number;
  captionCharRange: string;
}

export const VIDEO_DURATION_TIERS: VideoDurationTier[] = [
  {
    id: "fast15",
    label: "快节奏",
    rangeLabel: "15-20s",
    shotCount: 5,
    targetTotalSec: 18,
    perShotSec: 3.6,
    captionCharRange: "14-22",
  },
  {
    id: "standard40",
    label: "爆款快切",
    rangeLabel: "30-45s",
    shotCount: 10,
    targetTotalSec: 38,
    perShotSec: 3.8,
    captionCharRange: "16-26",
  },
  {
    id: "deep55",
    label: "深度图文",
    rangeLabel: "45-60s",
    shotCount: 12,
    targetTotalSec: 50,
    perShotSec: 4.2,
    captionCharRange: "20-30",
  },
];

export function getVideoDurationTier(id: VideoDurationTierId): VideoDurationTier {
  return VIDEO_DURATION_TIERS.find((t) => t.id === id) ?? VIDEO_DURATION_TIERS[1];
}

const DEFAULT_MOTIONS: VideoMotion[] = ["punch", "in", "kenburns", "out", "left", "right"];

/** 全片宏观景别弧线：航拍开篇 → 城市全景 → 环境群像 → 人物情绪 → 意象空镜 → 宏大收尾 */
const DEFAULT_SHOT_SCALES: ShotScale[] = [
  "aerial-wide",
  "city-wide",
  "env-medium",
  "character-close",
  "symbolic-detail",
  "env-medium",
  "symbolic-detail",
  "character-close",
  "city-wide",
  "aerial-wide",
  "env-medium",
  "aerial-wide",
];

function normalizeShotScale(value: unknown, index: number): ShotScale {
  const raw = typeof value === "string" ? value.trim() : "";
  if (
    raw === "aerial-wide" ||
    raw === "city-wide" ||
    raw === "env-medium" ||
    raw === "symbolic-detail" ||
    raw === "character-close"
  ) {
    return raw;
  }
  return DEFAULT_SHOT_SCALES[index % DEFAULT_SHOT_SCALES.length];
}

function clampDuration(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.min(9.0, Math.max(1.8, n)) * 10) / 10;
}

function normalizeMotion(value: unknown, index: number): VideoMotion {
  const raw = typeof value === "string" ? value.trim() : "";
  if (raw === "none" || raw === "in" || raw === "out" || raw === "left" || raw === "right" || raw === "punch" || raw === "kenburns") {
    return raw;
  }
  return DEFAULT_MOTIONS[index % DEFAULT_MOTIONS.length];
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)(?:```|$)/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf("{");
  if (start < 0) return null;
  const end = candidate.lastIndexOf("}");
  if (end > start) {
    try {
      const parsed = JSON.parse(candidate.slice(start, end + 1));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // fall through to truncated repair
    }
  }
  const slice = candidate.slice(start);
  const suffixes = ["}", "]}", "}]}", '"}]}', '"]}}'];
  for (let i = slice.length; i > 20; i -= 1) {
    const ch = slice[i - 1];
    if (ch === "}" || ch === "]" || ch === '"') {
      const prefix = slice.slice(0, i).replace(/,\s*$/, "");
      for (const sfx of suffixes) {
        try {
          const parsed = JSON.parse(prefix + sfx);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>;
          }
        } catch {
          // continue
        }
      }
    }
  }
  return null;
}

/**
 * 解析大模型返回的 JSON 策划稿，缺项自动补齐安全默认值，保证前端随时可编辑可渲染。
 */
export function parseCreatorPlanResponse(
  rawText: string,
  topic: string,
  shotCount: number,
  subjectLock = "",
): CreatorContentPlan | null {
  const obj = extractJsonObject(rawText);
  if (!obj) return null;

  const rawTitles = Array.isArray(obj.titles)
    ? obj.titles.map((item) => String(item ?? "").trim()).filter(Boolean)
    : [];
  const titles = rawTitles.length >= 1
    ? rawTitles.slice(0, 3)
    : [
        `别再用老办法了！${topic.slice(0, 14)}的3个关键真相`,
        `普通人做${topic.slice(0, 12)}，为什么越努力越没效果？`,
        `建议收藏：${topic.slice(0, 14)}直接抄作业版`,
      ];

  const hookText = String(obj.hookText ?? "").trim().slice(0, 36) || `先别划走！【${topic.slice(0, 10)}】真相`;
  const coverTitle = String(obj.coverTitle ?? "").trim().slice(0, 16) || topic.slice(0, 10);
  const coverSubtitle = String(obj.coverSubtitle ?? "").trim().slice(0, 24) || "看懂这几步，效率直接翻倍";
  const coverBadge = String(obj.coverBadge ?? "").trim().slice(0, 10) || "干货拆解";
  const resolvedSubject = String(obj.subjectLock ?? subjectLock).trim().slice(0, 80);
  const pinnedComment =
    String(obj.pinnedComment ?? "").trim().slice(0, 120) ||
    `你在做「${topic.slice(0, 12)}」时最卡壳的是哪一步？评论区说说，我挑大家问得最多的再出一条拆解！`;

  const rawShots = Array.isArray(obj.shots) ? obj.shots : [];
  const shots: CreatorShotPlan[] = rawShots
    .slice(0, 12)
    .map((item, index) => {
      const row = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
      const shotScale = normalizeShotScale(row.shotScale, index);
      const includeSubject =
        typeof row.includeSubject === "boolean"
          ? row.includeSubject
          : SHOT_SCALE_META[shotScale].defaultIncludeSubject;
      return {
        id: `shot-${index + 1}`,
        visualPrompt: String(row.visualPrompt ?? "").trim() || `${topic} 的第 ${index + 1} 个具体视觉画面，主体清晰，景别明确`,
        caption: String(row.caption ?? "").trim().slice(0, 80) || `第${index + 1}步：抓住【核心重点】`,
        cardHeading: String(row.cardHeading ?? "").trim().slice(0, 18) || `要点 0${index + 1}`,
        durationSec: clampDuration(row.durationSec, index === 0 ? 4.0 : 4.6),
        motion: normalizeMotion(row.motion, index),
        shotScale,
        includeSubject,
      };
    })
    .filter((shot) => Boolean(shot.visualPrompt));

  if (shots.length < 2) return null;

  const copyObj = (obj.platformCopy && typeof obj.platformCopy === "object"
    ? obj.platformCopy
    : {}) as Record<string, Record<string, unknown> | undefined>;

  const toTags = (value: unknown, fallback: string[]): string[] => {
    if (!Array.isArray(value)) return fallback;
    const list = value
      .map((item) => String(item ?? "").trim().replace(/^#/, ""))
      .filter(Boolean)
      .slice(0, 8);
    return list.length ? list : fallback;
  };

  const defaultBody = shots.map((s, i) => `${i + 1}. ${s.cardHeading}：${s.caption.replace(/[【】]/g, "")}`).join("\n");

  return {
    topic,
    selectedTitleIndex: 0,
    titles,
    hookText,
    coverTitle,
    coverSubtitle,
    coverBadge,
    subjectLock: resolvedSubject,
    pinnedComment,
    shots: shots.slice(0, Math.max(3, Math.min(12, shotCount))),
    platformCopy: {
      xhs: {
        title: String(copyObj.xhs?.title ?? titles[0]).trim(),
        body: String(copyObj.xhs?.body ?? `姐妹们/朋友们，今天把【${topic}】拆成一眼看懂的实操版：\n\n${defaultBody}\n\n建议先收藏，用的时候直接对照！`).trim(),
        tags: toTags(copyObj.xhs?.tags, ["干货分享", "实用技巧", "效率提升", "新手必看"]),
      },
      douyin: {
        title: String(copyObj.douyin?.title ?? titles[1] ?? titles[0]).trim(),
        caption: String(copyObj.douyin?.caption ?? `${hookText.replace(/[【】]/g, "")}！看完这 ${shots.length} 步你就懂了，记得点赞收藏。`).trim(),
        tags: toTags(copyObj.douyin?.tags, ["干货", "涨知识", "实用技巧", "热点"]),
      },
      article: {
        title: String(copyObj.article?.title ?? titles[2] ?? titles[0]).trim(),
        body: String(copyObj.article?.body ?? `关于「${topic}」，很多人做了很久却一直没起色，问题往往出在下面这 ${shots.length} 个细节：\n\n${defaultBody}\n\n把每一步落到具体动作上，效果会明显不同。你怎么看？欢迎在评论区聊聊。`).trim(),
        tags: toTags(copyObj.article?.tags, ["深度解读", "实操指南", "经验总结"]),
      },
    },
    source: "llm",
  };
}

/**
 * 离线/无模型时的确定性兜底方案，确保即使未配置对话模型也能走通整条成品流。
 */
export function buildFallbackCreatorPlan(input: {
  topic: string;
  shotCount: number;
  subjectLock?: string;
}): CreatorContentPlan {
  const topic = input.topic.trim() || "高效内容创作方法";
  const shortTopic = topic.slice(0, 14);
  const count = Math.min(12, Math.max(3, input.shotCount));

  const templates: Array<{ visual: string; caption: string; heading: string; dur: number; motion: VideoMotion }> = [
    {
      visual: `Close-up dramatic opening scene illustrating the core pain point of "${topic}", strong foreground focus, clear emotional contrast`,
      caption: `90%的人做${shortTopic}，其实在第一步就已经【踩坑了】，今天一条讲透底层逻辑`,
      heading: "为什么一直没效果",
      dur: 4.5,
      motion: "punch",
    },
    {
      visual: `Medium shot showing a clean visual comparison of wrong chaotic workflow versus structured method for "${topic}", crisp visual hierarchy`,
      caption: `别再凭感觉瞎堆素材，高手都是先锁住【核心结构】，把信息密度拉满`,
      heading: "先定结构再动手",
      dur: 4.6,
      motion: "in",
    },
    {
      visual: `Over-the-shoulder action shot demonstrating the key practical step of "${topic}", warm focused spotlight, tactile details`,
      caption: `开头前3秒必须抛一个强反差【视觉钩子】，让刷到的人手指停下来`,
      heading: "前 3 秒决定生死",
      dur: 4.8,
      motion: "kenburns",
    },
    {
      visual: `Clean stylized scene illustrating consistent visual aesthetic and organized checklist for "${topic}", balanced framing`,
      caption: `整套画面保持【风格统一】，算法才会把你识别成垂直专业号持续推流`,
      heading: "统一风格建辨识度",
      dur: 4.8,
      motion: "out",
    },
    {
      visual: `Close-up hands-on demonstration of real workflow execution and key detail check for "${topic}", natural rim lighting`,
      caption: `中段一定要给一个具体可抄的【实操动作】，观众觉得马上能用才会点收藏`,
      heading: "给可抄的实操动作",
      dur: 4.8,
      motion: "left",
    },
    {
      visual: `Wide editorial shot showing dramatic before-and-after transformation of "${topic}", clean composition, cinematic depth`,
      caption: `把前后对比直接摆上屏幕，用真实【数据与画面】说话，比空讲道理强十倍`,
      heading: "用前后对比建信任",
      dur: 4.8,
      motion: "right",
    },
    {
      visual: `Dynamic medium close-up highlighting common pitfall avoidance checklist for "${topic}", crisp contrast, modern aesthetic`,
      caption: `最容易翻车的细节是节奏拖沓，删掉所有【废话铺垫】，每四五秒切换一个新画面`,
      heading: "删废话保完播率",
      dur: 5.0,
      motion: "in",
    },
    {
      visual: `Atmospheric studio shot showing refined final outcome and confident creator reviewing work on "${topic}", warm golden hour light`,
      caption: `照着这套模板跑一遍，你会发现出片效率和【完播数据】完全不是一个量级`,
      heading: "跑通闭环看反馈",
      dur: 4.8,
      motion: "kenburns",
    },
    {
      visual: `Clean minimalist summary card environment with subtle motion cues for "${topic}", high-clarity typography space`,
      caption: `建议先把这条【点赞收藏】存起来，下一次动笔前直接对照着一条条打勾`,
      heading: "收藏对照模板",
      dur: 4.6,
      motion: "out",
    },
    {
      visual: `Uplifting finale shot showing finished results and satisfied creator outcome for "${topic}", bright hopeful lighting`,
      caption: `你在做${shortTopic}时最卡哪一步？打在【评论区】，我挑高频问题下期直接拆解`,
      heading: "评论区互动钩子",
      dur: 4.6,
      motion: "left",
    },
  ];

  const shots: CreatorShotPlan[] = Array.from({ length: count }, (_, idx) => {
    const item = templates[idx % templates.length];
    return {
      id: `shot-${idx + 1}`,
      visualPrompt: item.visual,
      caption: item.caption,
      cardHeading: item.heading,
      durationSec: item.dur,
      motion: item.motion,
    };
  });

  const summaryBody = shots.map((s, i) => `${i + 1}. ${s.cardHeading}：${s.caption.replace(/[【】]/g, "")}`).join("\n");

  return {
    topic,
    selectedTitleIndex: 0,
    titles: [
      `别再瞎忙了！${shortTopic}做到这${count}步直接起量`,
      `为什么你的${shortTopic}总没人看？真相就这${count}点`,
      `建议收藏：${shortTopic}高点击实操模板（可直接套用）`,
    ],
    hookText: `做【${shortTopic}】千万别这样！`,
    coverTitle: shortTopic.slice(0, 10),
    coverSubtitle: `${count} 步实操拆解 · 直接抄作业`,
    coverBadge: "爆款拆解",
    subjectLock: (input.subjectLock ?? "").trim(),
    pinnedComment: `你做「${shortTopic}」时最头疼的是选题、画风还是剪辑？评论区留个关键词，我下期直接出保姆级模板！`,
    shots,
    platformCopy: {
      xhs: {
        title: `别再瞎忙了！${shortTopic}做到这${count}步直接起量`,
        body: `整理了这份【${topic}】避坑实操清单，每一条都是踩坑总结出来的👇\n\n${summaryBody}\n\n觉得有用记得点赞收藏，发下一条前对照一遍！`,
        tags: ["自媒体干货", "爆款思路", "实操技巧", "流量密码"],
      },
      douyin: {
        title: `为什么你的${shortTopic}总没人看？`,
        caption: `很多人做${shortTopic}越努力越没流量，看完这${count}步马上明白问题出在哪！`,
        tags: ["干货分享", "短视频运营", "涨知识", "实用技巧"],
      },
      article: {
        title: `深度拆解：${shortTopic}为什么总做不出效果？这${count}个细节决定成败`,
        body: `最近很多人都在做「${topic}」，但发出去往往石沉大海。拆解完高流量案例后会发现，拉开差距的不是工具多复杂，而是下面这 ${count} 个关键动作：\n\n${summaryBody}\n\n把流程收口成固定模板，持续复盘优化，数据自然会起来。你在实操中卡在哪一步？欢迎评论区交流。`,
        tags: ["内容创作", "实操拆解", "经验分享"],
      },
    },
    source: "fallback",
  };
}

const LOCAL_AI_CLICHE_PATTERNS: Array<[RegExp, string]> = [
  [/你以为[^，。！？]{2,18}？其实/g, "其实"],
  [/的背后，?是/g, "说白了就是"],
  [/真正改变的(?:不是[^，。]+，)?是/g, "真正让人有感触的是"],
  [/值得注意的是[，,]?/g, ""],
  [/不得不说[，,]?/g, ""],
  [/总而言之[，,]?/g, ""],
  [/综上所述[，,]?/g, ""],
  [/归根结底[，,]?/g, ""],
  [/情绪出口/g, "放松的机会"],
  [/赶紧抄作业[！!]?/g, ""],
  [/建议收藏[，,！!]?/g, ""],
];

export function cleanLocalAiCliches(raw: string): string {
  let text = raw.trim();
  for (const [re, rep] of LOCAL_AI_CLICHE_PATTERNS) {
    text = text.replace(re, rep);
  }
  return text.replace(/[，,]{2,}/g, "，").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * 第 1 步：联网查资料与事实核验（调用云章内置多源检索 web_search_creator）。
 */
export async function researchTopicFacts(topic: string): Promise<TopicResearchPacket> {
  const query = topic.split(/\r?\n/)[0]?.trim() || topic.trim();
  if (!query || typeof window === "undefined") {
    return { query, source: "offline", items: [], summaryText: "" };
  }
  try {
    const res = await Promise.race([
      saiosRpc<{
        ok?: boolean;
        source?: string;
        items?: Array<{ title?: string; snippet?: string; url?: string; source?: string }>;
      }>("web_search_creator", { query }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 8000)),
    ]);
    if (!res) {
      return { query, source: "timeout", items: [], summaryText: "" };
    }
    const items: TopicResearchItem[] = (res?.items ?? [])
      .map((row) => ({
        title: String(row.title ?? "").trim(),
        snippet: String(row.snippet ?? "").trim(),
        url: row.url ? String(row.url).trim() : undefined,
        source: row.source ? String(row.source).trim() : undefined,
      }))
      .filter((row) => row.title || row.snippet)
      .slice(0, 6);
    const summaryText = items
      .map((item, idx) => `${idx + 1}. ${item.title}${item.snippet ? `：${item.snippet}` : ""}`)
      .join("\n");
    return {
      query,
      source: res?.source || "实时联网检索",
      items,
      summaryText,
    };
  } catch {
    return { query, source: "unavailable", items: [], summaryText: "" };
  }
}

/**
 * 第 2 步：严格基于查证事实，先写一篇完整、自然、有细节的口播文稿（不是直接吐碎片分镜）。
 */
export async function draftGroundedArticle(input: {
  topic: string;
  research: TopicResearchPacket;
  director?: AiDirectorProfile;
  durationTier?: VideoDurationTierId;
  primaryPlatform: CreatorPlatformId;
}): Promise<string | null> {
  const tier = getVideoDurationTier(input.durationTier ?? "standard40");
  const targetChars =
    tier.id === "fast15" ? "100–140 字" : tier.id === "deep55" ? "260–340 字" : "180–250 字";
  const director = input.director;
  const channelRulesBlock = formatChannelRulesForPrompt(loadChannelRules());
  const systemPrompt = [
    director ? director.scriptSystemDirective : "你是具备宏观视野与纪实深度的纪录片/专题片总撰稿。",
    channelRulesBlock,
    "任务：先写一篇完整的中文口播文稿（纯正文段落，不要输出 JSON、不要写镜头编号、不要写【】标记、不要加小标题）。",
    `篇幅严格控制在 ${targetChars}（按 4.5 字/秒折合 ${tier.rangeLabel}）。`,
    "硬性采编与宏观立意纪律：",
    "1. 【绝不偏题】紧扣选题核心事实，先交代发生了什么，再跳高一层讲清楚它背后的城市/行业/时代/普通人生活变化，拒绝写成肤浅的“拍照打卡攻略”或东拉西扯。",
    "2. 【事实核验】只使用下面【查证事实】中真实存在的时间、地点、数字和细节；资料里没有的数字（如几千万人、百分之多少）严禁编造。",
    "3. 【宏观到微观的叙事纵深】开头从大视野切入，中段落到2–3个真实具体的时代/生活细节，结尾克制留白，不要喊口号。",
    "4. 【彻底去 AI 味】严禁出现“的背后是 / 情绪出口 / 真正改变的是 / 值得注意的是 / 不得不说 / 归根结底 / 赋能 / 闭环 / 建议收藏 / 赶紧抄作业 / 你以为…其实…”。",
    director?.bannedCliches?.length ? `5. 导演额外禁词：${director.bannedCliches.join("、")}。` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const userPrompt = [
    `选题：${input.topic}`,
    `目标平台：${getPlatformPreset(input.primaryPlatform).name}`,
    input.research.summaryText
      ? `【已查证的实时资料（请严格基于这些事实来写，不要胡编数据）】：\n${input.research.summaryText}`
      : "【提示】：未检索到额外网页条目，请基于常识写具体可感知的生活细节，严禁编造任何具体统计数字或假新闻。",
    "请直接输出完整口播正文：",
  ].join("\n\n");

  try {
    const reply = await chatComplete(userPrompt, systemPrompt, { tier: "strong", temperature: 0.4 });
    const clean = reply?.text?.replace(/^```[\s\S]*?\n|```$/g, "").trim();
    return clean && clean.length >= 40 ? clean : null;
  } catch {
    return null;
  }
}

export const DEFAULT_DESLOP_ENDPOINT = "http://172.168.10.160:18760/v1/deslop";
export const BYOS_DESLOP_STORAGE_KEY = "yuncai:byos-deslop-url:v1";

export function getConfiguredDeslopEndpoint(): string {
  try {
    const saved = localStorage.getItem(BYOS_DESLOP_STORAGE_KEY)?.trim();
    if (saved) return saved;
  } catch {
    // ignore storage access errors in non-browser tests
  }
  return DEFAULT_DESLOP_ENDPOINT;
}

/**
 * 第 3 步：去 AI 味精修——通过 BYOS `executeProviderChain` 依次尝试：
 * 1) 160 服务器去 AI 味接口（支持用户在顶部 ADE 槽位栏实时自定义地址）；
 * 2) 模型中心对话模型去 AI 味润色；
 * 3) 本地确定性反套话清理。
 */
export async function deslopArticleText(
  article: string,
  director?: AiDirectorProfile,
  overrideEndpoint?: string,
): Promise<{ text: string; engine: "ronghua-160" | "llm-deslop" | "local"; fallbackReason?: string }> {
  const cleanIn = article.trim();
  if (!cleanIn) return { text: "", engine: "local" };

  const endpoint = overrideEndpoint?.trim() || getConfiguredDeslopEndpoint();
  const res = await executeProviderChain<string, { text: string; engine: "ronghua-160" | "llm-deslop" | "local" }>(
    "deslop",
    cleanIn,
    [
      {
        id: "ronghua-160",
        label: "160 去 AI 味服务",
        timeoutMs: 48_000,
        run: async (text) => {
          if (typeof window === "undefined") throw new Error("Node 单测跳过内网 160 槽位");
          const resp = await saiosRpc<{ ok?: boolean; rewritten?: string }>("creator_deslop_text", {
            text,
            mode: "short_video",
            endpoint,
          });
          const rewritten = String(resp?.rewritten ?? "").trim();
          if (!resp?.ok || rewritten.length < Math.max(20, Math.floor(text.length * 0.45))) {
            throw new Error("160 返回内容过短或失败");
          }
          return { text: cleanLocalAiCliches(rewritten), engine: "ronghua-160" };
        },
      },
      {
        id: "llm-deslop",
        label: "模型中心去 AI 味润色",
        timeoutMs: 28_000,
        run: async (text) => {
          const sys = [
            "你是资深中文编辑，专门负责给文章【去 AI 味】。",
            "规则：只保留事实、具体场景和观点；删掉所有套话（的背后是、情绪出口、真正改变的是、值得注意的是、归根结底、建议收藏、抄作业、刻意排比、强行升华）；把书面腔改成自然、克制、有呼吸感的人话。",
            director?.bannedCliches?.length ? `严禁出现：${director.bannedCliches.join("、")}。` : "",
            "保持原文事实与篇幅基本一致，直接输出改写后的正文，不要解释。",
          ]
            .filter(Boolean)
            .join("\n");
          const reply = await chatComplete(`请对下面这段口播稿做去 AI 味改写：\n\n${text}`, sys, {
            tier: "fast",
            temperature: 0.3,
          });
          const out = reply?.text?.replace(/^```[\s\S]*?\n|```$/g, "").trim();
          if (!out || out.length < Math.max(20, Math.floor(text.length * 0.45))) {
            throw new Error("对话模型未返回有效精修稿");
          }
          return { text: cleanLocalAiCliches(out), engine: "llm-deslop" };
        },
      },
      {
        id: "local",
        label: "本地反套话规则",
        timeoutMs: 1000,
        run: async (text) => ({ text: cleanLocalAiCliches(text), engine: "local" }),
      },
    ],
  );

  if (res.ok && res.data) {
    return {
      text: res.data.text,
      engine: res.data.engine,
      fallbackReason: res.fallbackReason,
    };
  }
  return { text: cleanLocalAiCliches(cleanIn), engine: "local", fallbackReason: res.fallbackReason };
}

/**
 * Reactions 自愈专用改稿函数：把质检器发现的具体扣分项与禁词精准喂给模型定向修复；
 * 若对话模型不可用，自动降级调用 160 去 AI 味与本地禁词替换。
 */
export async function repairArticleWithCriticFeedback(input: {
  article: string;
  suggestions: string[];
  flaggedWords: string[];
  director?: AiDirectorProfile;
}): Promise<{ text: string; providerId: string }> {
  const cleanIn = input.article.trim();
  if (!cleanIn) return { text: cleanIn, providerId: "empty" };
  const channelRulesBlock = formatChannelRulesForPrompt(loadChannelRules());
  const sys = [
    "你是短视频口播质检自愈编辑。请严格按以下质检问题定向改写正文，输出纯中文口播段落，不要 JSON、不要解释。",
    channelRulesBlock,
    input.flaggedWords.length > 0
      ? `【必须彻底删除或替换为自然人话的禁词/套话】：${input.flaggedWords.join("、")}`
      : "",
    input.suggestions.length > 0
      ? `【必须解决的质检问题】：\n${input.suggestions.map((s, i) => `${i + 1}. ${s}`).join("\n")}`
      : "",
    "要求：保留原文核心事实与时间/数字细节，不编造假数据，开头前 30 字用具体事实或反差直接切入。",
  ]
    .filter(Boolean)
    .join("\n");

  try {
    const reply = await chatComplete(`请按质检要求定向精修下面这段口播稿：\n\n${cleanIn}`, sys, {
      tier: "strong",
      temperature: 0.25,
    });
    let out = reply?.text?.replace(/^```[\s\S]*?\n|```$/g, "").trim() ?? "";
    if (out.length >= Math.max(20, Math.floor(cleanIn.length * 0.45))) {
      for (const word of input.flaggedWords) {
        if (word) out = out.split(word).join("");
      }
      return { text: cleanLocalAiCliches(out), providerId: "llm-critic-heal" };
    }
  } catch {
    // fall through to deslopArticleText
  }

  const fallback = await deslopArticleText(cleanIn, input.director);
  let cleaned = fallback.text;
  for (const word of input.flaggedWords) {
    if (word) cleaned = cleaned.split(word).join("");
  }
  return { text: cleaned, providerId: `fallback-${fallback.engine}` };
}

/**
 * 第 4 步：严格基于已经去 AI 味并定稿的完整文章，按句拆分为快切分镜与写实画面提示词。
 */
export async function splitArticleIntoCreatorPlan(input: {
  topic: string;
  article: string;
  rawArticle?: string;
  research?: TopicResearchPacket;
  primaryPlatform: CreatorPlatformId;
  platforms: CreatorPlatformId[];
  stylePack: CreatorStylePack;
  shotCount: number;
  subjectLock?: string;
  director?: AiDirectorProfile;
  durationTier?: VideoDurationTierId;
  deslopEngine?: string;
}): Promise<CreatorContentPlan> {
  const preset = getPlatformPreset(input.primaryPlatform);
  const platformNames = input.platforms.map((id) => getPlatformPreset(id).shortName).join("、");
  const director = input.director;
  const tier = getVideoDurationTier(input.durationTier ?? "standard40");
  const effectiveShotCount = input.shotCount || tier.shotCount;
  const perShotSec = Math.round((tier.targetTotalSec / Math.max(1, effectiveShotCount)) * 10) / 10;

  const systemPrompt = [
    "你是具备电影级宏观视觉调度能力的纪录片/视觉总导演。",
    "任务：把用户已经定稿的【口播正文】严格按语义拆分成指定数量的短视频分镜，并为每一镜设计具备宏观景别起伏与视觉隐喻的英文画面描述（visualPrompt）。",
    "硬性要求：",
    "1. 【忠于定稿】每镜 caption 必须忠实来自定稿正文（只在极少数核心词上加 1 个【】高亮），严禁把干净人话改回 AI 套话、严禁编造原文没有的数字！",
    "2. 【宏观视觉统筹（核心！）】严禁全片都画同一个人物大头照或呆板“看字画画”！必须为每镜指定 shotScale 和 includeSubject：",
    "   - shotScale 只能取：aerial-wide（航拍大远景）/ city-wide（城市全景）/ env-medium（环境群像）/ symbolic-detail（意象空镜）/ character-close（人物近景）",
    "   - 第 1 镜和最后 1 镜必须是宏大建立镜（aerial-wide 或 city-wide，includeSubject=false），交代城市/时代/空间尺度；",
    "   - 全片 character-close（includeSubject=true）最多只占 2–3 镜，其余镜头必须是广阔城景、真实人群、建筑空间或富有诗意的视觉隐喻空镜（includeSubject=false），visualPrompt 中绝不要硬塞同一个主角！",
    `3. shots 必须正好输出 ${effectiveShotCount} 条，单镜推荐时长约 ${perShotSec} 秒，首镜 motion 为 ${director?.defaultMotion ?? "punch"}，其余从 in/out/kenburns/left/right 中选。`,
    "4. 只输出一个紧凑合法 JSON（不要 Markdown 代码块和多余解释）：",
    `{"titles":["自然克制标题1","反常识标题2","实拍感标题3"],"hookText":"简短开篇主题(≤14字)","subjectLock":"仅在人物近景镜使用的克制人物形象","shots":[{"visualPrompt":"cinematic English scene matching this shotScale and documentary metaphor (15-26 words)","caption":"忠于定稿正文的这一句口播","cardHeading":"小标题(≤8字)","durationSec":${perShotSec},"motion":"punch","shotScale":"aerial-wide","includeSubject":false}]}`,
  ].join("\n");

  const userPrompt = [
    `选题：${input.topic}`,
    `目标平台：${preset.name}（${platformNames}）`,
    `视觉风格：${input.stylePack.name}（${input.stylePack.summary}）`,
    director?.visualBonusPrompt ? `镜头语言：${director.visualBonusPrompt}` : "",
    input.subjectLock?.trim() ? `固定主角/主体：${input.subjectLock.trim()}` : "",
    `目标分镜数：${effectiveShotCount} 镜（总时长约 ${tier.targetTotalSec} 秒）`,
    `【已去 AI 味的定稿正文（请严格按顺序拆分，不要改写回 AI 腔）】：\n${input.article.trim()}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  try {
    const reply = await chatComplete(userPrompt, systemPrompt, { tier: "strong", temperature: 0.3 });
    if (reply?.text) {
      const parsed = parseCreatorPlanResponse(reply.text, input.topic, effectiveShotCount, input.subjectLock);
      if (parsed) {
        return {
          ...parsed,
          researchFacts: input.research?.items ?? [],
          rawArticleDraft: input.rawArticle?.trim() || input.article.trim(),
          articleDraft: input.article.trim(),
          deslopEngine: input.deslopEngine,
        };
      }
    }
  } catch {
    // 降级为按句确定性切分，保证定稿文字绝不丢失
  }

  const sentences = input.article
    .trim()
    .split(/(?<=[。！？!?])/)
    .map((s) => s.trim())
    .filter(Boolean);
  const fallback = buildFallbackCreatorPlan({
    topic: input.topic,
    shotCount: effectiveShotCount,
    subjectLock: input.subjectLock,
  });
  if (sentences.length >= 2) {
    const chunked: string[] = [];
    const per = Math.max(1, Math.ceil(sentences.length / effectiveShotCount));
    for (let i = 0; i < sentences.length; i += per) {
      chunked.push(sentences.slice(i, i + per).join(""));
    }
    fallback.shots = chunked.slice(0, effectiveShotCount).map((line, idx) => ({
      id: `shot-${idx + 1}`,
      visualPrompt: `${input.topic} — realistic candid scene ${idx + 1}, natural light, editorial photography`,
      caption: line.slice(0, 80),
      cardHeading: `画面 ${String(idx + 1).padStart(2, "0")}`,
      durationSec: perShotSec,
      motion: DEFAULT_MOTIONS[idx % DEFAULT_MOTIONS.length],
    }));
  }
  return {
    ...fallback,
    researchFacts: input.research?.items ?? [],
    rawArticleDraft: input.rawArticle?.trim() || input.article.trim(),
    articleDraft: input.article.trim(),
    deslopEngine: input.deslopEngine,
  };
}

export async function generateCreatorContentPlan(input: {
  topic: string;
  primaryPlatform: CreatorPlatformId;
  platforms: CreatorPlatformId[];
  stylePack: CreatorStylePack;
  shotCount: number;
  subjectLock?: string;
  director?: AiDirectorProfile;
  durationTier?: VideoDurationTierId;
  onStageProgress?: (stage: string) => void;
}): Promise<CreatorContentPlan> {
  const tier = getVideoDurationTier(input.durationTier ?? "standard40");
  const effectiveShotCount = input.shotCount || tier.shotCount;

  // ① 联网查证真实资料
  input.onStageProgress?.("① 正在联网查证选题事实与背景资料…");
  const research = await researchTopicFacts(input.topic);

  // ② 基于查证事实写完整口播原稿
  input.onStageProgress?.(
    research.items.length > 0
      ? `② 已核实 ${research.items.length} 条实时资料，正在撰写完整口播原稿…`
      : "② 正在基于选题撰写克制写实的完整口播原稿…",
  );
  const rawArticle = await draftGroundedArticle({
    topic: input.topic,
    research,
    director: input.director,
    durationTier: input.durationTier,
    primaryPlatform: input.primaryPlatform,
  });

  if (rawArticle) {
    // ③ 去 AI 味精修（优先调用 160 服务器 ronghua 微调模型）
    input.onStageProgress?.("③ 正在调用 160 服务器 ronghua 模型做去 AI 味精修…");
    const deslopped = await deslopArticleText(rawArticle, input.director);

    // ④ 按去 AI 味定稿拆解分镜
    const engineLabel =
      deslopped.engine === "ronghua-160"
        ? "160 ronghua 去 AI 味完成"
        : deslopped.engine === "llm-deslop"
          ? "去 AI 味润色完成"
          : "本地反套话清理完成";
    input.onStageProgress?.(`④ ${engineLabel}，正在严格按定稿拆解 ${effectiveShotCount} 镜分镜…`);

    return splitArticleIntoCreatorPlan({
      topic: input.topic,
      article: deslopped.text,
      rawArticle: rawArticle,
      research,
      primaryPlatform: input.primaryPlatform,
      platforms: input.platforms,
      stylePack: input.stylePack,
      shotCount: effectiveShotCount,
      subjectLock: input.subjectLock,
      director: input.director,
      durationTier: input.durationTier,
      deslopEngine: deslopped.engine,
    });
  }

  return {
    ...buildFallbackCreatorPlan({
      topic: input.topic,
      shotCount: effectiveShotCount,
      subjectLock: input.subjectLock,
    }),
    researchFacts: research.items,
  };
}
