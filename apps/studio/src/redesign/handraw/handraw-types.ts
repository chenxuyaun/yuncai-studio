/**
 * 手绘风 Handraw 工作台共享类型定义。
 * 归属声明：画风/图型/配色/影调资源与提示词规范源自「手绘风 Handraw」（作者 yang0，MIT + 署名要求）
 * 仓库：https://github.com/yang0/handraw-client
 */

export type HandrawMode = "pure-image" | "graphic-text" | "poster";

export type HandrawRatio = "1:1" | "3:4" | "4:3" | "2:3" | "3:2" | "16:9" | "9:16" | "2.35:1";

export type HandrawLanguage = "auto" | "zh" | "en";

export type HandrawWhitespace = "" | "紧致饱满" | "均衡透气" | "大面积留白";

export interface HandrawRecipeConfig {
  styleId: string;
  /** 双画风融合（可选第二画风） */
  style2Id: string;
  /** 空字符串或 "free" 表示自由构图 */
  layoutId: string;
  /** 支持单色或最多 3 色混搭（例如 ["C-01", "C-15"]），空数组表示由主题自然决定 */
  colorIds: string[];
  /** 16 套影调之一（T-01..T-16），空串表示不限定 */
  toneId: string;
  ratio: HandrawRatio;
  mode: HandrawMode;
  mood: string;
  whitespace: HandrawWhitespace;
  redraw: boolean;
  /** 是否在纯图模式注入参考图隔离句 */
  useReferenceIsolation: boolean;
  subject: string;
  text: string;
  extra: string;
  language: HandrawLanguage;
}

export interface HandrawRecipe {
  id: string;
  name: string;
  description: string;
  category: string;
  official?: boolean;
  createdAt: number;
  config: HandrawRecipeConfig;
}

export interface CustomHandrawStyle {
  id: string; // MY-S-001 ...
  name: string;
  category: string;
  reference: string;
  traitsZh: string;
  traitsEn: string;
  previewImage?: string;
  createdAt: number;
}

export interface CustomHandrawLayout {
  id: string; // MY-L-001 ...
  name: string;
  category: string;
  promptZh: string;
  promptEn: string;
  createdAt: number;
}

export interface HandrawCustomResources {
  styles: CustomHandrawStyle[];
  layouts: CustomHandrawLayout[];
}

export interface HandrawAnnotationPin {
  id: string;
  index: number;
  /** 相对画布左侧的百分比 0..100 */
  xPct: number;
  /** 相对画布顶部的百分比 0..100 */
  yPct: number;
  note: string;
}

export interface HandrawAnnotationBox {
  xPct: number;
  yPct: number;
  wPct: number;
  hPct: number;
  note: string;
}

export interface HandrawWorkVersion {
  version: number;
  jobId: string;
  imagePath: string;
  prompt: string;
  note: string;
  annotations?: HandrawAnnotationPin[];
  createdAt: number;
}

export interface HandrawWork {
  id: string;
  title: string;
  theme: string;
  sourceTab: "studio" | "compare" | "series" | "article" | "annotate" | "quickshot";
  recipe: HandrawRecipeConfig;
  tags: string;
  starred: boolean;
  createdAt: number;
  updatedAt: number;
  versions: HandrawWorkVersion[];
}

export interface HandrawArticleSlot {
  id: string;
  kind: "cover" | "inline";
  title: string;
  /** 紧跟在正文第几段之后（cover 为 0） */
  afterParagraph: number;
  excerpt: string;
  theme: string;
  layoutId: string;
  ratio: HandrawRatio;
  status: "idle" | "running" | "done" | "failed";
  imagePath?: string;
  jobId?: string;
  error?: string;
}

export interface HandrawArticleRecommendation {
  id: string;
  label: string;
  reason: string;
  styleId: string;
  colorIds: string[];
  toneId: string;
}
