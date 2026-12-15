import { z } from "zod";
import {
  HANDRAW_COLORS,
  HANDRAW_LAYOUTS,
  HANDRAW_SOURCE_VERSION,
  HANDRAW_STYLE_ALIASES,
  HANDRAW_STYLES,
  HANDRAW_TONES,
  type HandrawColorResource,
  type HandrawLayoutResource,
  type HandrawStyleResource,
  type HandrawToneResource,
} from "./handraw-resources.gen";

/**
 * 手绘风 Handraw（handraw-client）资源层：固定版本快照（见 handraw-resources.gen.ts 头注释）。
 * 原编号与署名保留；样图走 public/handraw/v1 静态资源按需加载，缺图不影响检索与应用。
 * 来源与许可：https://github.com/yang0/handraw-client（MIT + 署名要求，原作者 yang0）。
 */

export const HANDRAW_BASE_URL = "/handraw/v1/";
export const HANDRAW_SOURCE_URL = "https://github.com/yang0/handraw-client";
export const HANDRAW_AUTHOR_NAME = "yang0";
export const HANDRAW_PROJECT_NAME = "手绘风 Handraw";
export const HANDRAW_RESOURCE_VERSION = `handraw@v${HANDRAW_SOURCE_VERSION.packVersion}-${HANDRAW_SOURCE_VERSION.commit.slice(0, 12)} (${HANDRAW_SOURCE_VERSION.date})`;

/** 伪编号：单幅插画（无固定版式）与由主题决定配色。 */
export const FREE_LAYOUT_ID = "free";
export const NATURAL_COLOR_ID = "natural";

export type HandrawKind = "style" | "layout" | "color";
export type HandrawExtendedKind = HandrawKind | "tone";

export { HANDRAW_STYLES, HANDRAW_LAYOUTS, HANDRAW_COLORS, HANDRAW_TONES, HANDRAW_STYLE_ALIASES, HANDRAW_SOURCE_VERSION };
export type { HandrawStyleResource, HandrawLayoutResource, HandrawColorResource, HandrawToneResource };

const styleIndex = new Map(HANDRAW_STYLES.map((style) => [style.id, style]));
const layoutIndex = new Map(HANDRAW_LAYOUTS.map((layout) => [layout.id, layout]));
const colorIndex = new Map(HANDRAW_COLORS.map((color) => [color.id, color]));
const toneIndex = new Map(HANDRAW_TONES.map((tone) => [tone.id, tone]));

export function resolveStyleAlias(id: string): string {
  const trimmed = id.trim();
  if (!trimmed) return "";
  if (styleIndex.has(trimmed)) return trimmed;
  const upper = trimmed.toUpperCase();
  if (styleIndex.has(upper)) return upper;
  const mapped = HANDRAW_STYLE_ALIASES[trimmed] ?? HANDRAW_STYLE_ALIASES[trimmed.padStart(3, "0")];
  return mapped && styleIndex.has(mapped) ? mapped : trimmed;
}

export const getStyleResource = (id: string): HandrawStyleResource | undefined =>
  styleIndex.get(id) ?? styleIndex.get(resolveStyleAlias(id));
export const getLayoutResource = (id: string): HandrawLayoutResource | undefined =>
  layoutIndex.get(id) ?? layoutIndex.get(id.trim().toUpperCase());
export const getColorResource = (id: string): HandrawColorResource | undefined =>
  colorIndex.get(id) ?? colorIndex.get(id.trim().toUpperCase());
export const getToneResource = (id: string): HandrawToneResource | undefined =>
  toneIndex.get(id) ?? toneIndex.get(id.trim().toUpperCase());

export const isValidStyleId = (id: string): boolean => styleIndex.has(id) || styleIndex.has(resolveStyleAlias(id));
export const isValidLayoutId = (id: string): boolean => id === FREE_LAYOUT_ID || layoutIndex.has(id);
export const isValidColorId = (id: string): boolean => id === NATURAL_COLOR_ID || colorIndex.has(id);
export const isValidToneId = (id: string): boolean => toneIndex.has(id);

export function handrawImageSrc(image: string): string {
  return image.startsWith("/") ? image : HANDRAW_BASE_URL + image;
}

export function handrawStyleCategories(): string[] {
  return [...new Set(HANDRAW_STYLES.map((style) => style.category))];
}

export function handrawLayoutCategories(): string[] {
  return [...new Set(HANDRAW_LAYOUTS.map((layout) => layout.category))];
}

export function handrawColorCategories(): string[] {
  return [...new Set(HANDRAW_COLORS.map((color) => color.category))];
}

export function handrawToneCategories(): string[] {
  return [...new Set(HANDRAW_TONES.map((tone) => tone.category))];
}

type SearchOptions = { query?: string; category?: string; favoritesOnly?: boolean; limit?: number };

function searchList<T extends { id: string; category: string }>(
  list: T[],
  fieldsOf: (entry: T) => string,
  options: SearchOptions,
  favorites: string[],
): T[] {
  const query = (options.query ?? "").trim().toLocaleLowerCase();
  let result = list;
  if (options.favoritesOnly) {
    const favoriteSet = new Set(favorites);
    result = result.filter((entry) => favoriteSet.has(entry.id));
  }
  if (options.category) result = result.filter((entry) => entry.category === options.category);
  if (query) result = result.filter((entry) => fieldsOf(entry).toLocaleLowerCase().includes(query));
  return options.limit ? result.slice(0, options.limit) : result;
}

export function searchHandrawStyles(options: SearchOptions = {}, favorites: string[] = []): HandrawStyleResource[] {
  return searchList(
    HANDRAW_STYLES,
    (style) => `${style.id} ${style.num} ${style.enName} ${style.reference} ${style.category} ${style.featuresZh}`,
    options,
    favorites,
  );
}

export function searchHandrawLayouts(options: SearchOptions = {}, favorites: string[] = []): HandrawLayoutResource[] {
  return searchList(
    HANDRAW_LAYOUTS,
    (layout) => `${layout.id} ${layout.zhName} ${layout.category} ${layout.promptZh}`,
    options,
    favorites,
  );
}

export function searchHandrawColors(options: SearchOptions = {}, favorites: string[] = []): HandrawColorResource[] {
  return searchList(
    HANDRAW_COLORS,
    (color) => `${color.id} ${color.zhName} ${color.enName} ${color.tagline} ${color.category}`,
    options,
    favorites,
  );
}

export function searchHandrawTones(options: SearchOptions = {}, favorites: string[] = []): HandrawToneResource[] {
  return searchList(
    HANDRAW_TONES,
    (tone) => `${tone.id} ${tone.zhName} ${tone.enName} ${tone.descZh} ${tone.descEn} ${tone.category}`,
    options,
    favorites,
  );
}

// —— 收藏（本机真实记录） ——
const FAVORITES_KEY = "yuncai.handraw.favorites.v1";

export interface HandrawFavorites {
  style: string[];
  layout: string[];
  color: string[];
}

function readFavorites(): HandrawFavorites {
  const empty: HandrawFavorites = { style: [], layout: [], color: [] };
  if (typeof localStorage === "undefined") return empty;
  try {
    const parsed = JSON.parse(localStorage.getItem(FAVORITES_KEY) ?? "null") as Partial<HandrawFavorites> | null;
    if (!parsed || typeof parsed !== "object") return empty;
    const validIds = (ids: unknown, check: (id: string) => boolean) =>
      Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string" && check(id)) : [];
    return {
      style: validIds(parsed.style, isValidStyleId),
      layout: validIds(parsed.layout, isValidLayoutId),
      color: validIds(parsed.color, isValidColorId),
    };
  } catch {
    return empty;
  }
}

function writeFavorites(favorites: HandrawFavorites): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify(favorites));
  } catch {
    // 收藏写失败不影响创作。
  }
}

export function toggleHandrawFavorite(kind: HandrawKind, id: string): HandrawFavorites {
  const favorites = readFavorites();
  const check = kind === "style" ? isValidStyleId : kind === "layout" ? isValidLayoutId : isValidColorId;
  if (!check(id)) return favorites;
  const list = favorites[kind];
  favorites[kind] = list.includes(id) ? list.filter((entry) => entry !== id) : [...list, id];
  writeFavorites(favorites);
  return favorites;
}

export const readHandrawFavorites = readFavorites;

// —— 保存组合（画风+图型+配色+用途+比例） ——
const COMBOS_KEY = "yuncai.handraw.combos.v1";
const COMBOS_LIMIT = 20;

export const handrawComboSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1).max(40),
  createdAt: z.number(),
  styleId: z.string(),
  layoutId: z.string(),
  colorId: z.string(),
  usage: z.enum(["illustration", "titled-cover", "poster"]),
  ratio: z.enum(["1:1", "3:4", "2:3", "3:2", "16:9"]),
});

export type HandrawCombo = z.infer<typeof handrawComboSchema>;

export function readHandrawCombos(): HandrawCombo[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const parsed = JSON.parse(localStorage.getItem(COMBOS_KEY) ?? "[]") as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((entry) => handrawComboSchema.safeParse(entry))
      .filter((result) => result.success)
      .map((result) => result.data)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, COMBOS_LIMIT);
  } catch {
    return [];
  }
}

export function saveHandrawCombo(
  combo: Omit<HandrawCombo, "id" | "createdAt"> & { id?: string },
): HandrawCombo[] {
  if (typeof localStorage === "undefined") return readHandrawCombos();
  try {
    const next: HandrawCombo = {
      ...combo,
      id: combo.id ?? `combo-${Date.now().toString(36)}`,
      createdAt: Date.now(),
    };
    const previous = readHandrawCombos().filter((entry) => entry.id !== next.id);
    localStorage.setItem(COMBOS_KEY, JSON.stringify([next, ...previous].slice(0, COMBOS_LIMIT)));
  } catch {
    // 保存失败保留现有组合。
  }
  return readHandrawCombos();
}

export function deleteHandrawCombo(id: string): HandrawCombo[] {
  if (typeof localStorage === "undefined") return readHandrawCombos();
  try {
    localStorage.setItem(COMBOS_KEY, JSON.stringify(readHandrawCombos().filter((entry) => entry.id !== id)));
  } catch {
    // 删除失败保留现状。
  }
  return readHandrawCombos();
}

// —— 提示词组合（中文 / 英文分别可编辑、可复制） ——
export type HandrawUsage = "illustration" | "titled-cover" | "poster";
export const HANDRAW_USAGE_LABELS: Record<HandrawUsage, string> = {
  illustration: "纯插画",
  "titled-cover": "带标题封面",
  poster: "海报",
};

const USAGE_RULES: Record<HandrawUsage, { zh: string; en: string }> = {
  illustration: {
    zh: "仅绘制插画主体，画面中不要出现任何文字、数字或标志。",
    en: "Illustration only: do not draw any readable text, numbers or logos in the image.",
  },
  "titled-cover": {
    zh: "画面上部留出约三成排标题的位置，主体尽量放在下部；整张图里不要画可读文字、数字、标志或水印，标题文字将由画布另行排版。",
    en: "Reserve roughly the top third of the canvas for a title area and keep the main subject in the lower part. Do not draw readable text, numbers, logos or watermarks; the title text will be typeset on a separate canvas layer.",
  },
  poster: {
    zh: "按海报构图组织画面，主体醒目、层次分明；不要画出可读文字，海报标题与文案由画布另行排版为可编辑图层。",
    en: "Compose the image as a poster with a clear focal hierarchy. Do not draw readable text; the poster title and copy will be typeset as editable canvas layers.",
  },
};

const FREE_LAYOUT_PROMPTS = {
  zh: "排版：单幅插画，围绕一个画面主体组织构图，层次清楚，保留适当留白。",
  en: "Layout: a single illustration organised around one clear subject, with distinct layers and generous negative space.",
};

export interface HandrawPromptInput {
  themeZh: string;
  /** 英文主题；未提供时英文提示词标注中文原文状态，允许后续手工补充。 */
  themeEn?: string;
  styleId?: string;
  layoutId?: string;
  colorId?: string;
  usage: HandrawUsage;
}

export interface HandrawPromptResult {
  promptZh: string;
  promptEn: string;
  /** 失效编号等非致命问题：提示用户，但不阻断组合与检索。 */
  warnings: string[];
}

function styleLine(style: HandrawStyleResource, lang: "zh" | "en"): string {
  const features = lang === "zh" ? style.featuresZh : style.featuresEn;
  const body = features || (lang === "zh"
    ? `${style.enName}${style.reference ? `（参考：${style.reference}）` : ""}`
    : `${style.enName}${style.reference ? ` (reference: ${style.reference})` : ""}`);
  return lang === "zh" ? `手绘画风：${body}` : `Hand-drawn style: ${body}`;
}

/** 组合中英文提示词；失效编号给 warning 并跳过该段，检索与手工组合不依赖模型。 */
export function composeHanddrawPrompts(input: HandrawPromptInput): HandrawPromptResult {
  const warnings: string[] = [];
  const theme = input.themeZh.trim();
  if (!theme) throw new Error("请先填写画面主题。");
  const partsZh: string[] = [`画面主题：${theme}`];
  const partsEn: string[] = [
    input.themeEn?.trim()
      ? `Theme: ${input.themeEn.trim()}`
      : `Theme: ${theme}（中文原文，尚未翻译）`,
  ];

  const styleId = input.styleId?.trim();
  if (styleId) {
    const style = styleIndex.get(styleId);
    if (style) {
      partsZh.push(styleLine(style, "zh"));
      partsEn.push(styleLine(style, "en"));
    } else {
      warnings.push(`画风编号 ${styleId} 不在当前资源版本中，已忽略。`);
    }
  }

  const layoutId = input.layoutId?.trim();
  if (layoutId && layoutId !== FREE_LAYOUT_ID) {
    const layout = layoutIndex.get(layoutId);
    if (layout) {
      partsZh.push(`排版：${layout.promptZh}`);
      partsEn.push(`Layout: ${layout.promptEn || layout.zhName}`);
    } else {
      warnings.push(`图型编号 ${layoutId} 不在当前资源版本中，已忽略。`);
    }
  } else if (layoutId === FREE_LAYOUT_ID) {
    partsZh.push(FREE_LAYOUT_PROMPTS.zh);
    partsEn.push(FREE_LAYOUT_PROMPTS.en);
  }

  const colorId = input.colorId?.trim();
  if (colorId && colorId !== NATURAL_COLOR_ID) {
    const color = colorIndex.get(colorId);
    if (color) {
      partsZh.push(`配色：${color.promptZh}`);
      partsEn.push(color.promptEn ? `Color: ${color.promptEn}` : `Color: ${color.enName}.`);
    } else {
      warnings.push(`配色编号 ${colorId} 不在当前资源版本中，已忽略。`);
    }
  }

  partsZh.push(USAGE_RULES[input.usage].zh);
  partsEn.push(USAGE_RULES[input.usage].en);
  return { promptZh: partsZh.join("\n"), promptEn: partsEn.join("\n"), warnings };
}
