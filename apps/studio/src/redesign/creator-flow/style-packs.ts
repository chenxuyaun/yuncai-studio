import loginHero from "../../assets/login-hero.jpg";
import style3dMiniature from "../../assets/style-3d-miniature.jpg";
import styleKnowledgeFlat from "../../assets/style-knowledge-flat.jpg";
import styleMinimalArch from "../../assets/style-minimal-arch.jpg";
import styleXhsMagazine from "../../assets/style-xhs-magazine.jpg";
import cityV2 from "../assets/city-v2.jpg";
import inkPeaks from "../assets/ink-peaks.jpg";
import type { VideoSubtitlePreset, VideoTransition } from "../../lib/api-video";

export interface StyleProfile {
  styleId: string;
  styleName: string;
  visualDescription: string;
  colorPalette: string;
  lighting: string;
  composition: string;
  cameraLanguage: string;
  texture: string;
  characterRules: string;
  negativePrompt: string;
}

export interface CreatorStylePack {
  id: string;
  name: string;
  shortName: string;
  badge: string;
  coverUrl: string;
  summary: string;
  bestFor: string;
  /** 全局强注入的视觉 DNA，确保同一作品所有图一眼统一 */
  stylePrompt: string;
  /** 防止画风漂移、AI 塑料感与乱码文字 */
  negativePrompt: string;
  /** 结构化 StyleProfile，供分镜批量出图与单镜重绘统一锁定 */
  profile: StyleProfile;
  palette: {
    bg: string;
    surface: string;
    accent: string;
    text: string;
    subtext: string;
  };
  defaultSubtitlePreset: VideoSubtitlePreset;
  defaultTransition: VideoTransition;
}

export const CREATOR_STYLE_PACKS: CreatorStylePack[] = [
  {
    id: "film-story",
    name: "35mm 胶片",
    shortName: "35mm 胶片",
    badge: "短视频高完播",
    coverUrl: loginHero,
    summary: "柯达胶片颗粒 + 电影冷暖对比光，情绪张力强，非常适合故事与观点口播",
    bestFor: "抖音短视频、情感故事、人物叙事",
    stylePrompt:
      "cinematic 35mm Kodak Portra film still, dramatic warm key light and cool shadows, natural subtle film grain, expressive storytelling framing, consistent movie color grading",
    negativePrompt:
      "flat lighting, cartoon, stock photo look, plastic face, garbled text, watermark, blurry, overexposed",
    profile: {
      styleId: "film-story",
      styleName: "35mm 胶片",
      visualDescription: "35mm Kodak Portra 电影胶片静帧质感，层次细腻",
      colorPalette: "暖琥珀高光 + 沉稳冷灰暗部",
      lighting: "自然侧逆光与柔和电影主光",
      composition: "三分法叙事构图，主体突出",
      cameraLanguage: "35mm / 50mm 定焦浅景深",
      texture: "自然细微胶片颗粒，拒绝塑料磨皮",
      characterRules: "保持统一人物面容、发色与穿搭色系",
      negativePrompt: "flat lighting, cartoon, plastic face, garbled text, watermark",
    },
    palette: {
      bg: "#12161c",
      surface: "#1d242d",
      accent: "#FF7545",
      text: "#ffffff",
      subtext: "#d6dce5",
    },
    defaultSubtitlePreset: "douyin",
    defaultTransition: "flash",
  },
  {
    id: "xhs-editorial",
    name: "小红书杂志",
    shortName: "小红书杂志",
    badge: "图文高点击",
    coverUrl: styleXhsMagazine,
    summary: "暖白奶油光、高级浅景深、低饱和莫兰迪色板，像杂志实拍不显 AI 塑料感",
    bestFor: "小红书图文、生活方式、好物与经验分享",
    stylePrompt:
      "editorial lifestyle photography, warm natural window light, soft cream and muted earth palette, 50mm lens shallow depth of field, clean uncluttered composition, realistic film grain, high aesthetic magazine cover quality",
    negativePrompt:
      "plastic skin, oversaturated neon, cheap 3d render, messy background, garbled text, watermark, logo, distorted hands, extra fingers, lowres",
    profile: {
      styleId: "xhs-editorial",
      styleName: "小红书杂志",
      visualDescription: "Kinfolk 杂志风自然光生活美学实拍",
      colorPalette: "奶油白 + 燕麦米 + 低饱和大地色",
      lighting: "午后窗边柔光，干净无杂色",
      composition: "留白充裕，视觉中心干净克制",
      cameraLanguage: "50mm 柔和景深",
      texture: "真实布艺、木纹与纸张触感",
      characterRules: "自然日常穿搭，情绪松弛真实",
      negativePrompt: "plastic skin, oversaturated neon, messy background, garbled text, watermark",
    },
    palette: {
      bg: "#1f1b18",
      surface: "#f5efe6",
      accent: "#FF7545",
      text: "#ffffff",
      subtext: "#f3e5d8",
    },
    defaultSubtitlePreset: "xhs",
    defaultTransition: "slide",
  },
  {
    id: "flat-knowledge",
    name: "知识插画",
    shortName: "知识插画",
    badge: "干货收藏率高",
    coverUrl: styleKnowledgeFlat,
    summary: "统一暖色插画线稿 + 清晰视觉隐喻，天然适合干货科普与职场拆解",
    bestFor: "小红书干货、抖音知识科普、职场方法论",
    stylePrompt:
      "modern editorial flat illustration, consistent clean warm ink outlines, soft off-white paper backdrop, cohesive terracotta sage and slate palette, clear visual metaphor, refined studio graphic design",
    negativePrompt:
      "photorealistic, messy sketch, random text, misspelled letters, watermark, muddy colors, 3d glossy",
    profile: {
      styleId: "flat-knowledge",
      styleName: "知识插画",
      visualDescription: "现代编辑式扁平插画，信息传达清晰",
      colorPalette: "暖白底 + 珊瑚橙 + 鼠尾草绿 + 炭灰",
      lighting: "均匀柔和平面光效",
      composition: "中心视觉隐喻，四周适度留白",
      cameraLanguage: "正视或微俯视平面视角",
      texture: "细腻纸纹与干净矢量色块",
      characterRules: "统一比例与简洁五官风格",
      negativePrompt: "photorealistic, messy sketch, random text, watermark, 3d glossy",
    },
    palette: {
      bg: "#1a2232",
      surface: "#faf6ee",
      accent: "#FF7545",
      text: "#ffffff",
      subtext: "#e6dfd3",
    },
    defaultSubtitlePreset: "xhs",
    defaultTransition: "wipe",
  },
  {
    id: "minimal-arch",
    name: "极简风格",
    shortName: "极简风格",
    badge: "高级克制",
    coverUrl: styleMinimalArch,
    summary: "极简几何建筑光影 + 大面积留白，自带高级冷静氛围感",
    bestFor: "极简生活、深度观点、高端品牌与审美号",
    stylePrompt:
      "minimalist architectural editorial photography, clean geometric light and shadow, serene matte plaster and stone tones, abundant calm negative space, museum gallery atmosphere, medium format sharpness",
    negativePrompt:
      "cluttered, busy crowd, neon lights, cartoon, oversaturated, garbled text, watermark",
    profile: {
      styleId: "minimal-arch",
      styleName: "极简风格",
      visualDescription: "极简建筑与光影美学，克制纯粹",
      colorPalette: "浅灰白 + 暖米石 + 清透日光影",
      lighting: "利落斜射自然光与柔和阴影",
      composition: "对称或黄金分割大留白",
      cameraLanguage: "中画幅广角至标准焦段",
      texture: "微水泥、洞石与哑光质感",
      characterRules: "人物作为尺度点缀，衣着纯色极简",
      negativePrompt: "cluttered, neon lights, cartoon, garbled text, watermark",
    },
    palette: {
      bg: "#181a1f",
      surface: "#f4f3ef",
      accent: "#FF7545",
      text: "#ffffff",
      subtext: "#e2e0da",
    },
    defaultSubtitlePreset: "cinema",
    defaultTransition: "dissolve",
  },
  {
    id: "3d-miniature",
    name: "3D 微缩",
    shortName: "3D 微缩",
    badge: "强吸睛停留",
    coverUrl: style3dMiniature,
    summary: "粘土微缩模型 + 柔和棚拍顶光，前 3 秒视觉抓力极强",
    bestFor: "抖音短视频、科技/财经/生活科普",
    stylePrompt:
      "isometric 3D clay miniature diorama, soft studio global illumination, tactile matte ceramic and felt materials, playful clean composition, cohesive pastel and warm coral accent palette, Cinema4D Octane render look",
    negativePrompt:
      "uncanny human face, harsh specular glare, cluttered mess, garbled text, watermark, noisy artifacts",
    profile: {
      styleId: "3d-miniature",
      styleName: "3D 微缩",
      visualDescription: "精细微缩粘土与毛毡立体模型场景",
      colorPalette: "柔和马卡龙底色 + 暖橙点缀",
      lighting: "棚拍全局柔光与微弱轮廓光",
      composition: "等距微缩立体视角，主体居中",
      cameraLanguage: "微距移轴浅景深",
      texture: "哑光陶瓷、软泥与细毛毡触感",
      characterRules: "圆润可爱比例一致的微缩角色",
      negativePrompt: "uncanny human face, harsh glare, garbled text, watermark",
    },
    palette: {
      bg: "#181d26",
      surface: "#eef2f7",
      accent: "#FF7545",
      text: "#ffffff",
      subtext: "#d8e1ec",
    },
    defaultSubtitlePreset: "douyin",
    defaultTransition: "zoom",
  },
  {
    id: "healing-watercolor",
    name: "治愈手绘",
    shortName: "治愈手绘",
    badge: "情绪共鸣",
    coverUrl: inkPeaks,
    summary: "细水彩纸纹 + 柔和暖阳留白，适合成长感悟、书评与治愈文案",
    bestFor: "小红书、抖音治愈系短视频、情感成长",
    stylePrompt:
      "delicate hand-painted watercolor illustration on cold-press textured paper, soft sunlit pastel washes, gentle ink linework, generous breathing space, warm nostalgic healing mood, consistent storybook art direction",
    negativePrompt:
      "harsh neon, photorealistic, dark horror, metallic 3d, garbled text, watermark, cluttered details",
    profile: {
      styleId: "healing-watercolor",
      styleName: "治愈手绘",
      visualDescription: "冷压水彩纸手绘插画，温柔治愈",
      colorPalette: "淡暖阳黄 + 浅青灰 + 柔和粉橙",
      lighting: "通透漫射自然光",
      composition: "绘本式舒展留白构图",
      cameraLanguage: "平视温柔叙事视角",
      texture: "真实水彩晕染与细纸纹",
      characterRules: "温柔手绘线条，统一绘本角色形象",
      negativePrompt: "harsh neon, photorealistic, dark horror, garbled text, watermark",
    },
    palette: {
      bg: "#26221e",
      surface: "#fbf7f0",
      accent: "#FF7545",
      text: "#ffffff",
      subtext: "#f2e7d9",
    },
    defaultSubtitlePreset: "cinema",
    defaultTransition: "dissolve",
  },
  {
    id: "news-impact",
    name: "电影质感",
    shortName: "电影质感",
    badge: "观点冲击",
    coverUrl: cityV2,
    summary: "高对比暗调主视觉 + 醒目重点光，一眼传达冲突感与观点锐度",
    bestFor: "抖音观点评论、深度故事、热点拆解",
    stylePrompt:
      "high-contrast cinematic editorial photography, moody dark slate shadows with dramatic warm rim lighting, sharp focus on central subject, magazine feature visual impact, consistent anamorphic movie tone",
    negativePrompt:
      "cute cartoon, pastel kawaii, washed out colors, garbled text, watermark, cluttered collage",
    profile: {
      styleId: "news-impact",
      styleName: "电影质感",
      visualDescription: "高对比度院线级暗调叙事摄影",
      colorPalette: "深炭黑 + 暖金轮廓光",
      lighting: "强戏剧性轮廓光与清晰明暗对比",
      composition: "强焦点特写与纵深透视",
      cameraLanguage: "变形宽银幕电影镜头感",
      texture: "锐利主体细节与细腻暗部层次",
      characterRules: "情绪克制有力，光线与服装色调统一",
      negativePrompt: "cute cartoon, pastel kawaii, washed out colors, garbled text, watermark",
    },
    palette: {
      bg: "#101216",
      surface: "#1a1e24",
      accent: "#FF7545",
      text: "#ffffff",
      subtext: "#d7dde6",
    },
    defaultSubtitlePreset: "douyin",
    defaultTransition: "flash",
  },
];

export function getStylePackById(id: string): CreatorStylePack {
  return CREATOR_STYLE_PACKS.find((item) => item.id === id) ?? CREATOR_STYLE_PACKS[0];
}

export type ShotScale =
  | "aerial-wide"
  | "city-wide"
  | "env-medium"
  | "symbolic-detail"
  | "character-close";

export const SHOT_SCALE_META: Record<
  ShotScale,
  { label: string; cameraDirective: string; defaultIncludeSubject: boolean }
> = {
  "aerial-wide": {
    label: "航拍远景",
    cameraDirective:
      "sweeping aerial drone wide-angle establishing shot, vast spatial scale, monumental cityscape or landscape horizon, deep atmospheric perspective, no single close-up face",
    defaultIncludeSubject: false,
  },
  "city-wide": {
    label: "城市全景",
    cameraDirective:
      "expansive 24mm wide-angle panoramic scene, rich environmental depth, authentic architecture and bustling public space, documentary wide framing",
    defaultIncludeSubject: false,
  },
  "env-medium": {
    label: "环境群像",
    cameraDirective:
      "candid 35mm documentary environmental medium-wide shot, real-life atmosphere, layered foreground and background activity, natural human scale in context",
    defaultIncludeSubject: false,
  },
  "symbolic-detail": {
    label: "意象空镜",
    cameraDirective:
      "poetic visual metaphor still-life or architectural detail shot, dramatic light and shadow interplay, strong symbolic composition, clean negative space, no portrait",
    defaultIncludeSubject: false,
  },
  "character-close": {
    label: "人物近景",
    cameraDirective:
      "intimate 50mm candid medium close-up capturing authentic human emotion and natural gesture in real surroundings",
    defaultIncludeSubject: true,
  },
};

export interface StyleLockedPromptResult {
  prompt: string;
  negativePrompt: string;
}

/**
 * 将单镜画面描述与全局 StyleProfile、景别尺度（宏观/群像/空镜/人物）精准结合：
 * - 仅当 includeSubject=true（人物近景）时强绑定主角外观与人脸参考；
 * - 宏观大远景、城市全景、环境群像、意象空镜解绑人物锁定，只锁色调与胶片质感，彻底释放大场景构图能力。
 */
export function buildStyleLockedPrompt(input: {
  scenePrompt: string;
  stylePack: CreatorStylePack;
  subjectLock?: string;
  shotIndex: number;
  totalShots: number;
  hasAnchorImage?: boolean;
  shotScale?: ShotScale;
  includeSubject?: boolean;
}): StyleLockedPromptResult {
  const parts: string[] = [];
  const cleanScene = input.scenePrompt.trim();
  const cleanSubject = (input.subjectLock ?? "").trim();
  const scaleMeta = input.shotScale ? SHOT_SCALE_META[input.shotScale] : null;
  const shouldBindSubject =
    input.includeSubject ?? (scaleMeta ? scaleMeta.defaultIncludeSubject : true);

  if (scaleMeta) {
    parts.push(`Camera scale & framing: ${scaleMeta.cameraDirective}`);
  }
  if (cleanSubject && shouldBindSubject) {
    parts.push(`Consistent main subject: ${cleanSubject}`);
  }
  if (cleanScene) {
    parts.push(`Scene (${input.shotIndex + 1}/${Math.max(1, input.totalShots)}): ${cleanScene}`);
  }
  parts.push(`Locked visual style (${input.stylePack.profile.styleName}): ${input.stylePack.stylePrompt}`);
  if (input.hasAnchorImage && input.shotIndex > 0) {
    if (shouldBindSubject) {
      parts.push(
        "Strictly maintain the exact same color palette, lighting mood, brushwork/lens texture, and character appearance as the reference image.",
      );
    } else {
      parts.push(
        `Maintain cohesive color palette (${input.stylePack.profile.colorPalette}) and film texture with the series, while keeping full wide/macro compositional freedom.`,
      );
    }
  }
  parts.push("No embedded text, no letters, no watermark in the image.");

  return {
    prompt: parts.join(". "),
    negativePrompt: input.stylePack.negativePrompt,
  };
}
