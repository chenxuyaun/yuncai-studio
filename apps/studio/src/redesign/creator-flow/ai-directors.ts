import type { VideoMotion, VideoSubtitlePreset, VideoTransition } from "../../lib/api-video";
import type { CreatorPlatformId } from "./platform-presets";

/**
 * 从 100+ 本地/生态 Skill（open-montage、xhs-note-creator、baoyu-comic、open-design、
 * huashu-design、brag、hypit、story-short-write、story-deslop、humanizer-zh、
 * lieflat-less-ai-tone、generative-media-skills 等）沉淀出的 5 位「AI 导演」。
 *
 * 支持“本地内置默认 + 可选云端热更新配置（GET <directorHubUrl>/api/directors）”，
 * 云端只下发 KB 级 JSON 策略，零视频/图片落盘。
 */
export interface AiDirectorProfile {
  id: string;
  name: string;
  badge: string;
  tagline: string;
  distilledFrom: string[];
  recommendedPlatform: CreatorPlatformId;
  defaultStylePackId: string;
  defaultSubtitlePreset: VideoSubtitlePreset;
  defaultTransition: VideoTransition;
  defaultMotion: VideoMotion;
  pacingSec: number;
  preferFirstShotI2V: boolean;
  /** 注入到编剧系统提示词中的硬性执导方法论与去 AI 味规则 */
  scriptSystemDirective: string;
  /** 本导演严禁出现的 AI 套话词 */
  bannedCliches: string[];
  /** 画面提示词附加导演镜头语言 */
  visualBonusPrompt: string;
}

export const AI_DIRECTORS: AiDirectorProfile[] = [
  {
    id: "viral-rhythm",
    name: "爆款节奏导演",
    badge: "抖音高完播",
    tagline: "反常识前3秒钩子 · 1.8-2.2s 快切 · 强制口语去AI味",
    distilledFrom: ["open-montage", "humanizer-zh", "lieflat-less-ai-tone"],
    recommendedPlatform: "douyin",
    defaultStylePackId: "film-story",
    defaultSubtitlePreset: "douyin",
    defaultTransition: "flash",
    defaultMotion: "punch",
    pacingSec: 2.0,
    preferFirstShotI2V: true,
    scriptSystemDirective:
      "你是抖音爆款节奏导演：第1镜必须用反常识结论或具体数字打穿前3秒（绝不寒暄）；每句口播说人话、像跟朋友聊天，短句断拍；严禁使用“总而言之/值得注意的是/不仅如此/赋能/闭环”等AI公文腔；建议首镜升级为 I2V 真动态视频。",
    bannedCliches: ["总而言之", "值得注意的是", "不仅如此", "不可否认", "赋能", "全链路"],
    visualBonusPrompt: "high-impact close-up framing, punchy rim lighting, dynamic editorial rhythm",
  },
  {
    id: "xhs-editorial",
    name: "杂志美学导演",
    badge: "小红书高藏赞",
    tagline: "暖白奶油光 · 呼吸感慢推 · 收藏级清单结构",
    distilledFrom: ["xhs-note-creator", "open-design", "huashu-design", "baoyu-cover-image"],
    recommendedPlatform: "xhs",
    defaultStylePackId: "xhs-editorial",
    defaultSubtitlePreset: "xhs",
    defaultTransition: "dissolve",
    defaultMotion: "kenburns",
    pacingSec: 2.6,
    preferFirstShotI2V: false,
    scriptSystemDirective:
      "你是小红书杂志美学导演：口播与图文标题要克制有质感、给具体可抄作业的步骤/避坑点，制造“不收藏就亏了”的价值感；拒绝浮夸震惊体与生硬推销感，保留真实生活细节与个人体感。",
    bannedCliches: ["家人们谁懂啊", "绝绝子", "天花板", "赶紧冲", "值得拥有"],
    visualBonusPrompt: "warm editorial magazine photography, soft natural window light, low-saturation Morandi palette, tactile depth of field",
  },
  {
    id: "knowledge-comic",
    name: "知识科普导演",
    badge: "干货 / AI 教程",
    tagline: "痛点→类比→3步实操→金句 · 知识插画扁平分镜",
    distilledFrom: ["baoyu-comic", "baoyu-article-illustrator", "open-montage"],
    recommendedPlatform: "douyin",
    defaultStylePackId: "knowledge-flat",
    defaultSubtitlePreset: "douyin",
    defaultTransition: "slide",
    defaultMotion: "in",
    pacingSec: 2.4,
    preferFirstShotI2V: false,
    scriptSystemDirective:
      "你是知识漫画与硬核科普导演：用“生活痛点 → 极简比喻 → 3步实操 → 一句金句”四段结构讲透复杂概念；每镜只讲清一个核心知识点，画面强调清晰对比与可视化信息层级。",
    bannedCliches: ["众所周知", "显而易见", "综上所述", "让我们一起来看看"],
    visualBonusPrompt: "clean editorial knowledge illustration, crisp visual hierarchy, clear diagram-like storytelling composition",
  },
  {
    id: "cinema-narrative",
    name: "电影叙事导演",
    badge: "故事 / 悬疑短剧",
    tagline: "35mm胶片冷暖光 · 三幕悬念递进 · 沉浸电影字幕",
    distilledFrom: ["story-short-write", "story-deslop", "generative-media-skills"],
    recommendedPlatform: "douyin",
    defaultStylePackId: "film-story",
    defaultSubtitlePreset: "cinema",
    defaultTransition: "fade",
    defaultMotion: "kenburns",
    pacingSec: 2.8,
    preferFirstShotI2V: true,
    scriptSystemDirective:
      "你是电影级悬疑与情绪短剧导演：用“异常细节入场 → 冲突拉扯升级 → 意料之外情理之中的反转/留钩”推进叙事；用具体动作、声音和物件表达情绪，绝不直接说“我很害怕/他很愤怒”；强烈建议首镜与反转镜走 I2V 真动态。",
    bannedCliches: ["头痛欲裂", "静得可怕", "脊背发凉", "空气瞬间凝固", "诡异的微笑"],
    visualBonusPrompt: "35mm Kodak Portra anamorphic film frame, moody volumetric lighting, shallow depth of field, cinematic storytelling",
  },
  {
    id: "tech-launch",
    name: "科技发布导演",
    badge: "产品 / 工具测评",
    tagline: "极简高对比科技风 · 痛点对比→3秒高光演示",
    distilledFrom: ["brag", "hypit", "awesome-design-md", "open-montage"],
    recommendedPlatform: "douyin",
    defaultStylePackId: "minimal-arch",
    defaultSubtitlePreset: "douyin",
    defaultTransition: "zoom",
    defaultMotion: "punch",
    pacingSec: 2.1,
    preferFirstShotI2V: true,
    scriptSystemDirective:
      "你是科技产品发布与 AI 工具实测导演：前3秒直接抛前后对比或省时数据，中段只展示最震撼的真实演示瞬间与踩坑边界，尾镜给明确行动号召；语言极简克制、有数据支撑，杜绝空洞吹捧。",
    bannedCliches: ["颠覆行业", "史诗级更新", "重磅来袭", "最强没有之一"],
    visualBonusPrompt: "Apple and Linear inspired minimalist studio product photography, sharp rim light, high-contrast clean tech aesthetic",
  },
];

export function getAiDirectorById(id: string | null | undefined, list: AiDirectorProfile[] = AI_DIRECTORS): AiDirectorProfile {
  return list.find((item) => item.id === id) ?? list[0] ?? AI_DIRECTORS[0];
}

/**
 * 可选云端热更新拉取：从轻量云端导演服务拉取最新导演配置，3 秒超时，失败静默回退内置 5 位导演。
 */
export async function loadDirectorsWithCloudSync(cloudBaseUrl?: string | null): Promise<{
  directors: AiDirectorProfile[];
  fromCloud: boolean;
}> {
  const base = (cloudBaseUrl ?? "").trim().replace(/\/+$/, "");
  if (!base) return { directors: AI_DIRECTORS, fromCloud: false };
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 3000);
  try {
    const res = await fetch(`${base}/api/directors`, {
      headers: { Accept: "application/json" },
      signal: ctrl.signal,
    });
    if (!res.ok) return { directors: AI_DIRECTORS, fromCloud: false };
    const data = (await res.json()) as { ok?: boolean; directors?: AiDirectorProfile[] };
    if (data?.ok && Array.isArray(data.directors) && data.directors.length > 0) {
      return { directors: data.directors, fromCloud: true };
    }
  } catch {
    // 离线或超时时静默使用本地内置导演
  } finally {
    window.clearTimeout(timer);
  }
  return { directors: AI_DIRECTORS, fromCloud: false };
}
