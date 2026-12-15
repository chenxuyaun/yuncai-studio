import type { VideoSubtitlePreset } from "../../lib/api-video";

export type CreatorPlatformId = "xhs" | "douyin" | "wechat" | "toutiao";

export interface CreatorPlatformPreset {
  id: CreatorPlatformId;
  name: string;
  shortName: string;
  deliverableType: "carousel" | "short-video" | "article";
  /** 生图比例（传给 submitJob） */
  imageRatio: "3:4" | "9:16" | "16:9";
  imageLongEdge: number;
  /** 封面与视频输出分辨率 */
  width: number;
  height: number;
  recommendedShotCount: number;
  defaultSubtitlePreset: VideoSubtitlePreset;
  copyHint: string;
}

export const CREATOR_PLATFORM_PRESETS: CreatorPlatformPreset[] = [
  {
    id: "xhs",
    name: "小红书图文 / 封面",
    shortName: "小红书",
    deliverableType: "carousel",
    imageRatio: "3:4",
    imageLongEdge: 1440,
    width: 1080,
    height: 1440,
    recommendedShotCount: 4,
    defaultSubtitlePreset: "xhs",
    copyHint: "痛点/反差标题 + 3:4 大字首图 + 清单干货正文 + 精准标签",
  },
  {
    id: "douyin",
    name: "抖音短视频",
    shortName: "抖音",
    deliverableType: "short-video",
    imageRatio: "9:16",
    imageLongEdge: 1920,
    width: 1080,
    height: 1920,
    recommendedShotCount: 5,
    defaultSubtitlePreset: "douyin",
    copyHint: "前 3 秒强钩子 + 1.8–2.8s 快节奏切镜 + 安全区高亮动态字幕",
  },
  {
    id: "wechat",
    name: "公众号图文",
    shortName: "公众号",
    deliverableType: "article",
    imageRatio: "16:9",
    imageLongEdge: 1280,
    width: 1280,
    height: 720,
    recommendedShotCount: 4,
    defaultSubtitlePreset: "cinema",
    copyHint: "情绪共鸣/信息增量标题 + 横版高级感头图 + 统一画风内文插图",
  },
  {
    id: "toutiao",
    name: "今日头条 / 百家号",
    shortName: "头条·百家号",
    deliverableType: "article",
    imageRatio: "16:9",
    imageLongEdge: 1280,
    width: 1280,
    height: 720,
    recommendedShotCount: 4,
    defaultSubtitlePreset: "douyin",
    copyHint: "强冲突/悬念标题 + 高对比 16:9 信息流首图 + 观点清晰分段正文",
  },
];

export function getPlatformPreset(id: CreatorPlatformId): CreatorPlatformPreset {
  return CREATOR_PLATFORM_PRESETS.find((item) => item.id === id) ?? CREATOR_PLATFORM_PRESETS[0];
}
