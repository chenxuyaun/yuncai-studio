/**
 * 手绘风 Handraw 提示词组合引擎、画风纯净度守卫、相似画风推荐、画风骰子、批注改图编译与文章导出。
 * 忠实移植自 explame/handraw-client/internal/prompt/{prompt.go,purity.go}（MIT + 署名要求，原作者 yang0）。
 * 仓库：https://github.com/yang0/handraw-client
 */
import {
  FREE_LAYOUT_ID,
  HANDRAW_COLORS,
  HANDRAW_LAYOUTS,
  HANDRAW_STYLES,
  HANDRAW_TONES,
  NATURAL_COLOR_ID,
  getColorResource,
  getLayoutResource,
  getStyleResource,
  getToneResource,
  resolveStyleAlias,
  type HandrawStyleResource,
} from "../../saios/pages/toolkit/handraw/handraw-resources";
import type {
  HandrawAnnotationBox,
  HandrawAnnotationPin,
  HandrawArticleSlot,
  HandrawCustomResources,
  HandrawMode,
  HandrawRatio,
  HandrawRecipeConfig,
  HandrawWhitespace,
} from "./handraw-types";

export interface HandrawPromptRules {
  referenceIsolationZh: string;
  referenceIsolationEn: string;
  graphicTextSuffix: string;
  redrawZh: string;
  redrawEn: string;
  negativeWords: string[];
  negativeRegex: RegExp;
  keepRawStyles: string[];
  placeholderZh: string;
  placeholderEn: string;
}

export const DEFAULT_HANDRAW_RULES: HandrawPromptRules = {
  referenceIsolationZh:
    "所附图片仅用于参考画风。只提取参考图的风格特征，例如线条、笔触、媒介、材质、色彩倾向和整体视觉语言；" +
    "不要使用、复制或延续参考图中的任何主体、人物、动物、服装、道具、动作、姿态、场景、背景、构图、布局、文字或故事。" +
    "最终画面内容完全以用户提供的主题为准。",
  referenceIsolationEn:
    "Use the attached image only as a style reference. Extract only its stylistic qualities, such as linework, brushwork, medium, " +
    "material texture, color tendencies, and overall visual language. Do not use, copy, or carry over any subject, person, animal, " +
    "clothing, prop, action, pose, setting, background, composition, layout, text, or story from the reference image. " +
    "The user's written theme is the sole source for the image content.",
  graphicTextSuffix:
    "【如果主题直白包含画面元素那就按主题出图，文案由你来升华，但是不要直接描述画面。如果主题比较概念化，那么文案和主题尽量保持一致，如果文案较长由你提炼，由你先设计画面隐喻（人类和非人类都行）再出图。文字参与构图，图文一体】",
  redrawZh:
    "【请只提取人物的五官特征和姿态，场景轮廓，在画风上严格按选择的风格重新画，不要在原照片上加质感。】",
  redrawEn:
    "[Extract only the character's facial features and posture, and the scene contours. Strictly redraw from scratch according to the selected style; do not add texture or filters onto the original photo.]",
  negativeWords: ["避免", "不要", "不准", "禁止"],
  negativeRegex: /无(?:写实纹理|精细材质|真实纹理)/,
  keepRawStyles: ["FE-048", "FE-049", "FE-051", "FH-050", "FD-042", "240", "242", "257", "259", "260"],
  placeholderZh: "【请在此输入画面主题，或在生图模型中垫入你的照片】",
  placeholderEn: "[Enter theme here, or attach your photo in the image AI]",
};

export const HANDRAW_RATIOS: { value: HandrawRatio; label: string; hint: string }[] = [
  { value: "3:4", label: "3:4", hint: "小红书 / 竖版封面" },
  { value: "1:1", label: "1:1", hint: "方图 / 头像 / 卡片" },
  { value: "16:9", label: "16:9", hint: "横屏视频 / 剧集" },
  { value: "2.35:1", label: "2.35:1", hint: "公众号头条封面" },
  { value: "9:16", label: "9:16", hint: "竖屏海报 / 短剧" },
  { value: "4:3", label: "4:3", hint: "PPT / 绘本跨页" },
  { value: "3:2", label: "3:2", hint: "经典横幅插画" },
  { value: "2:3", label: "2:3", hint: "竖版图书插画" },
];

export const HANDRAW_MODES: { value: HandrawMode; label: string; desc: string }[] = [
  { value: "pure-image", label: "纯插画", desc: "纯画面叙事，画面不塞杂乱文字" },
  { value: "graphic-text", label: "图文一体", desc: "文字参与构图，适合社媒卡片与信息图" },
  { value: "poster", label: "海报版式", desc: "强主视觉层次，预留海报主标题与副标位" },
];

export const HANDRAW_MOODS: string[] = [
  "",
  "松弛疗愈",
  "轻幽默吐槽",
  "诗意克制",
  "怀旧温暖",
  "冷峻悬疑",
  "热烈明快",
  "沉静孤寂",
  "童趣奇幻",
];

export const HANDRAW_WHITESPACE_OPTIONS: { value: HandrawWhitespace; label: string }[] = [
  { value: "", label: "自然留白" },
  { value: "紧致饱满", label: "紧致饱满" },
  { value: "均衡透气", label: "均衡透气" },
  { value: "大面积留白", label: "大面积留白" },
];

/** 16 套影调离线渐变预览色板（无外部网图也能直观分辨明暗阶调与反差）。 */
export const TONE_SWATCH_STYLES: Record<string, { gradient: string; badgeBg: string; badgeFg: string }> = {
  "T-01": { gradient: "linear-gradient(135deg, #fbfaf7 0%, #f1eee5 55%, #dfdbd0 100%)", badgeBg: "#f5f3ed", badgeFg: "#454038" },
  "T-02": { gradient: "linear-gradient(135deg, #e7e1d6 0%, #b5ada0 52%, #6d665b 100%)", badgeBg: "#ded8cc", badgeFg: "#2e2a25" },
  "T-03": { gradient: "linear-gradient(135deg, #3c3a37 0%, #201f1e 60%, #111010 100%)", badgeBg: "#252422", badgeFg: "#ebe6dc" },
  "T-04": { gradient: "linear-gradient(135deg, #eee7dc 0%, #d3cabf 55%, #b5aca2 100%)", badgeBg: "#e9e2d8", badgeFg: "#4a443c" },
  "T-05": { gradient: "linear-gradient(135deg, #f7f5f0 0%, #f7f5f0 46%, #1f1e1c 54%, #141312 100%)", badgeBg: "#272522", badgeFg: "#f5f2eb" },
  "T-06": { gradient: "linear-gradient(135deg, #ffffff 0%, #c8c4bc 42%, #191817 72%, #080808 100%)", badgeBg: "#181716", badgeFg: "#faf8f4" },
  "T-07": { gradient: "linear-gradient(135deg, #ece8df 0%, #9b958a 52%, #4a463f 100%)", badgeBg: "#d9d3c8", badgeFg: "#2b2824" },
  "T-08": { gradient: "linear-gradient(135deg, #d7d2c8 0%, #bdb7ad 50%, #9f9a91 100%)", badgeBg: "#cdc7bd", badgeFg: "#3d3933" },
  "T-09": { gradient: "linear-gradient(135deg, #cfccc7 0%, #9d9b97 50%, #6d6c69 100%)", badgeBg: "#b9b7b2", badgeFg: "#262523" },
  "T-10": { gradient: "linear-gradient(135deg, #eef0ef 0%, #d4dad9 50%, #adb7b8 100%)", badgeBg: "#dfe5e4", badgeFg: "#3c4547" },
  "T-11": { gradient: "linear-gradient(135deg, #f0c27b 0%, #5b3c2c 45%, #161314 100%)", badgeBg: "#2e201b", badgeFg: "#f7dfb6" },
  "T-12": { gradient: "linear-gradient(135deg, #f3d6a2 0%, #c78b56 48%, #151415 62%, #0d0c0d 100%)", badgeBg: "#1f1814", badgeFg: "#f5ddb4" },
  "T-13": { gradient: "linear-gradient(135deg, #f4fbff 0%, #d9eef7 52%, #9dc7db 100%)", badgeBg: "#e0f2fa", badgeFg: "#1f4759" },
  "T-14": { gradient: "linear-gradient(135deg, #e7d1ae 0%, #b78e67 52%, #4f463d 100%)", badgeBg: "#d8be98", badgeFg: "#2e241b" },
  "T-15": { gradient: "linear-gradient(135deg, #4b5055 0%, #2c3138 55%, #171a1f 100%)", badgeBg: "#252a30", badgeFg: "#d5dce3" },
  "T-16": { gradient: "linear-gradient(135deg, #e4e1dc 0%, #c5c2bc 52%, #9a9791 100%)", badgeBg: "#d7d4ce", badgeFg: "#3c3a37" },
};

// ── 1. 画风纯净度守卫（1:1 移植自 purity.go） ────────────────────────────

const SUBJECT_TERMS_ZH = [
  "女孩", "女生", "少女", "女性", "女人", "男生", "男孩", "少年", "男性", "男人",
  "老人", "老奶奶", "老爷爷", "小孩", "婴儿", "宇航员", "模特", "人物穿搭",
  "长裙", "短裙", "连衣裙", "旗袍", "西装", "牛仔裤", "卫衣", "风衣", "帽子", "眼镜",
  "短发", "长发", "马尾", "卷发", "回眸", "微笑", "奔跑", "站立", "坐着",
  "咖啡杯", "雨伞", "书包", "手机", "自行车", "猫咪", "小狗", "小猫", "兔子",
  "花田", "向日葵", "樱花树", "咖啡馆", "教室", "办公室", "海边", "雪山", "湖泊", "森林",
];

const SUBJECT_TERMS_EN = [
  "girl", "woman", "women", "female", "boy", "man", "men", "male", "teenager", "elderly",
  "astronaut", "dress", "skirt", "qipao", "suit", "jeans", "hoodie", "umbrella",
  "coffee cup", "short hair", "long hair", "ponytail", "cat", "dog", "bunny",
  "flower field", "sunflower", "cafe", "coffee shop", "classroom", "office", "beach", "mountain",
];

const SUBJECT_EN_REGEXES = SUBJECT_TERMS_EN.map((term) => ({
  term,
  re: new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i"),
}));

/**
 * 检测自定义画风特征中是否混入了具体主体/穿搭/动物/场景（与 handraw-client purity.go 一致）。
 * 返回空数组表示特征纯粹描述视觉语言（线条/材质/媒介/笔触），可安全跨主题复用。
 */
export function checkStyleTraitPurity(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const seen = new Set<string>();
  const hits: string[] = [];
  const add = (tok: string) => {
    const k = tok.toLowerCase();
    if (!seen.has(k)) {
      seen.add(k);
      hits.push(tok);
    }
  };
  for (const w of SUBJECT_TERMS_ZH) {
    if (trimmed.includes(w)) add(w);
  }
  for (const { term, re } of SUBJECT_EN_REGEXES) {
    if (re.test(trimmed)) add(term);
  }
  return hits;
}

// ── 2. 正向特征过滤与语言判定（移植自 prompt.go） ────────────────────────

export function detectHandrawLanguage(text: string): "zh" | "en" {
  return /[\u3400-\u9fff]/.test(text) ? "zh" : "en";
}

export function positiveTraits(
  traits: string,
  styleId = "",
  rules: HandrawPromptRules = DEFAULT_HANDRAW_RULES,
): string {
  if (!traits.trim()) return "";
  if (styleId && rules.keepRawStyles.includes(styleId)) return traits.trim();
  const kept: string[] = [];
  for (const rawPart of traits.split(/[；;。\n]+/)) {
    const part = rawPart.replace(/^[ ，,、：:。；;\t]+|[ ，,、：:。；;\t]+$/g, "");
    if (!part) continue;
    if (rules.negativeWords.some((w) => part.includes(w))) continue;
    if (rules.negativeRegex.test(part)) continue;
    kept.push(part);
  }
  return kept.join("；");
}

// ── 3. 资源解析（含内置 221+170+36+16 与自定义 MY-S / MY-L） ─────────────

export interface ResolvedStyleLike {
  id: string;
  enName: string;
  reference: string;
  category: string;
  featuresZh: string;
  featuresEn: string;
  image: string;
  isCustom: boolean;
}

export interface ResolvedLayoutLike {
  id: string;
  categoryKey: string;
  category: string;
  zhName: string;
  enName: string;
  promptZh: string;
  promptEn: string;
  image: string;
  isCustom: boolean;
}

export function resolveAnyStyle(
  id: string,
  custom?: HandrawCustomResources,
): ResolvedStyleLike | undefined {
  const trimmed = id.trim();
  if (!trimmed) return undefined;
  const customHit = custom?.styles.find((s) => s.id.toUpperCase() === trimmed.toUpperCase());
  if (customHit) {
    return {
      id: customHit.id,
      enName: customHit.name,
      reference: customHit.reference || "自定义画风",
      category: customHit.category || "我的自定义",
      featuresZh: customHit.traitsZh,
      featuresEn: customHit.traitsEn || customHit.traitsZh,
      image: customHit.previewImage || "",
      isCustom: true,
    };
  }
  const canonical = resolveStyleAlias(trimmed);
  const builtin = getStyleResource(canonical);
  if (!builtin) return undefined;
  return {
    id: builtin.id,
    enName: builtin.enName,
    reference: builtin.reference,
    category: builtin.category,
    featuresZh: builtin.featuresZh,
    featuresEn: builtin.featuresEn,
    image: builtin.image,
    isCustom: false,
  };
}

export function resolveAnyLayout(
  id: string,
  custom?: HandrawCustomResources,
): ResolvedLayoutLike | undefined {
  const trimmed = id.trim();
  if (!trimmed || trimmed === FREE_LAYOUT_ID) return undefined;
  const customHit = custom?.layouts.find((l) => l.id.toUpperCase() === trimmed.toUpperCase());
  if (customHit) {
    return {
      id: customHit.id,
      categoryKey: "custom",
      category: customHit.category || "我的自定义",
      zhName: customHit.name,
      enName: customHit.name,
      promptZh: customHit.promptZh,
      promptEn: customHit.promptEn || customHit.promptZh,
      image: "",
      isCustom: true,
    };
  }
  const builtin = getLayoutResource(trimmed);
  if (!builtin) return undefined;
  return {
    id: builtin.id,
    categoryKey: builtin.categoryKey,
    category: builtin.category,
    zhName: builtin.zhName,
    enName: builtin.enName,
    promptZh: builtin.promptZh,
    promptEn: builtin.promptEn,
    image: builtin.image,
    isCustom: false,
  };
}

interface ColorPromptBundle {
  ids: string[];
  label: string;
  promptZh: string;
  promptEn: string;
}

function resolveColorBundle(colorIds: string[], warnings: string[]): ColorPromptBundle | null {
  const cleaned = colorIds
    .map((c) => c.trim())
    .filter((c) => c && c !== NATURAL_COLOR_ID);
  if (cleaned.length === 0) return null;
  const found = cleaned
    .map((id) => {
      const hit = getColorResource(id);
      if (!hit) {
        warnings.push(`配色编号 ${id} 不在当前 v2.0.0 目录中，已跳过。`);
        return null;
      }
      return hit;
    })
    .filter((c): c is NonNullable<typeof c> => Boolean(c));
  if (found.length === 0) return null;
  if (found.length === 1) {
    const c = found[0];
    return {
      ids: [c.id],
      label: `${c.id} ${c.zhName}`,
      promptZh: c.promptZh || `主题色：${c.zhName}（${c.enName}）。`,
      promptEn: c.promptEn || `Theme color: ${c.enName}.`,
    };
  }
  if (found.length === 2) {
    const [a, b] = found;
    return {
      ids: [a.id, b.id],
      label: `${a.id}+${b.id} ${a.zhName}配${b.zhName}`,
      promptZh: `主题色：主色为${a.zhName}（${a.enName}），点缀色为${b.zhName}（${b.enName}）。`,
      promptEn: `Theme color: ${a.enName} as primary tone, accented with ${b.enName}.`,
    };
  }
  return {
    ids: found.map((c) => c.id),
    label: found.map((c) => c.zhName).join(" + "),
    promptZh: `主题色：${found.map((c) => `${c.zhName}（${c.enName}）`).join(" 搭配 ")}。`,
    promptEn: `Theme color: ${found.map((c) => c.enName).join(" paired with ")}.`,
  };
}

// ── 4. 完整双语提示词编译（忠实对齐 prompt.go Build + ForGeneration） ────

export interface HandrawBuildInput {
  theme: string;
  config: HandrawRecipeConfig;
  hasUploadedRef?: boolean;
}

export interface HandrawBuildResult {
  zh: string;
  en: string;
  primary: string;
  forGeneration: string;
  language: "zh" | "en";
  styleId: string;
  style2Id: string;
  layoutId: string;
  colorIds: string[];
  toneId: string;
  graphicText: boolean;
  labels: string[];
  tags: string;
  warnings: string[];
}

export function buildHandrawPrompt(
  input: HandrawBuildInput,
  custom?: HandrawCustomResources,
  rules: HandrawPromptRules = DEFAULT_HANDRAW_RULES,
): HandrawBuildResult {
  const warnings: string[] = [];
  const labels: string[] = [];
  const cfg = input.config;
  const rawTheme = input.theme.trim();
  const lang: "zh" | "en" =
    cfg.language === "zh" || cfg.language === "en"
      ? cfg.language
      : detectHandrawLanguage(rawTheme || "中文");
  const theme = rawTheme || (lang === "en" ? rules.placeholderEn : rules.placeholderZh);

  const style = cfg.styleId ? resolveAnyStyle(cfg.styleId, custom) : undefined;
  if (cfg.styleId && !style) {
    warnings.push(`画风编号 ${cfg.styleId} 不在当前目录中，已忽略。`);
  }
  const style2 =
    cfg.style2Id && cfg.style2Id !== cfg.styleId ? resolveAnyStyle(cfg.style2Id, custom) : undefined;
  if (cfg.style2Id && cfg.style2Id !== cfg.styleId && !style2) {
    warnings.push(`融合第二画风 ${cfg.style2Id} 不在当前目录中，已忽略。`);
  }
  const layout =
    cfg.layoutId && cfg.layoutId !== FREE_LAYOUT_ID ? resolveAnyLayout(cfg.layoutId, custom) : undefined;
  if (cfg.layoutId && cfg.layoutId !== FREE_LAYOUT_ID && !layout) {
    warnings.push(`图型编号 ${cfg.layoutId} 不在当前目录中，已忽略。`);
  }
  const color = resolveColorBundle(cfg.colorIds, warnings);
  const tone = cfg.toneId ? getToneResource(cfg.toneId) : undefined;
  if (cfg.toneId && !tone) {
    warnings.push(`影调编号 ${cfg.toneId} 不在当前目录中，已忽略。`);
  }

  if (style) labels.push(`画风 ${style.id} ${style.enName}`);
  if (style2) labels.push(`融合 ${style2.id} ${style2.enName}`);
  if (layout) labels.push(`图型 ${layout.id} ${layout.zhName}`);
  if (color) labels.push(`配色 ${color.label}`);
  if (tone) labels.push(`影调 ${tone.id} ${tone.zhName}`);

  // 附加参数（画幅 / 主体 / 文字 / 留白）
  const zhExtraParts: string[] = [];
  const enExtraParts: string[] = [];
  if (cfg.ratio) {
    zhExtraParts.push(`画幅：${cfg.ratio}`);
    enExtraParts.push(`aspect ratio: ${cfg.ratio}`);
  }
  if (cfg.subject.trim()) {
    zhExtraParts.push(`主体限制：${cfg.subject.trim()}`);
    enExtraParts.push(`subject constraints: ${cfg.subject.trim()}`);
  }
  if (cfg.text.trim()) {
    zhExtraParts.push(`文字要求：${cfg.text.trim()}`);
    enExtraParts.push(`text requirement: ${cfg.text.trim()}`);
  }
  if (cfg.whitespace) {
    zhExtraParts.push(`留白节奏：${cfg.whitespace}`);
    const wsEn =
      cfg.whitespace === "紧致饱满"
        ? "dense and richly filled composition"
        : cfg.whitespace === "均衡透气"
          ? "balanced breathing negative space"
          : "generous open negative space";
    enExtraParts.push(`whitespace: ${wsEn}`);
  }
  if (cfg.mode === "poster") {
    zhExtraParts.push("海报构图：主视觉醒目、层级清晰、预留主标题与副标题呼吸区");
    enExtraParts.push("poster composition: strong focal hierarchy with clean headline and subheadline breathing room");
  }

  // 客户端扩展（双画风融合、影调、情绪、额外补充）
  const extZhParts: string[] = [];
  const extEnParts: string[] = [];
  if (style2) {
    extZhParts.push(
      `融合第二画风：${style2.enName}（${style2.reference}），两种画风的笔触与材质有机融合，不要拼贴。`,
    );
    extEnParts.push(
      `Fuse with a second style: ${style2.enName} (${style2.reference}); blend linework and materials organically, no collage.`,
    );
  }
  if (tone) {
    extZhParts.push(`影调：${tone.zhName}，${tone.descZh}。`);
    extEnParts.push(`Tone: ${tone.enName}, ${tone.descEn.toLowerCase()}.`);
  }
  if (cfg.mood.trim()) {
    extZhParts.push(`情绪：${cfg.mood.trim()}。`);
    extEnParts.push(`Mood: ${cfg.mood.trim()}.`);
  }
  if (cfg.extra.trim()) {
    extZhParts.push(cfg.extra.trim());
    extEnParts.push(cfg.extra.trim());
  }
  const extZh = extZhParts.join("");
  const extEn = extEnParts.length ? ` ${extEnParts.join(" ")}` : "";

  const effectiveMode: "pure-image" | "graphic-text" =
    cfg.mode === "poster" ? "graphic-text" : cfg.mode;

  const traitsZh = style ? positiveTraits(style.featuresZh, style.id, rules) : "";
  const traitsEn = style ? positiveTraits(style.featuresEn || style.featuresZh, style.id, rules) : "";

  let zh = "";
  let en = "";
  let graphicText = false;

  if (layout) {
    const isEcom = layout.categoryKey === "ecommerce" || layout.id.startsWith("EC-");
    const zhParts = [`图型：${layout.zhName}。`];
    const enParts = [`Layout: ${layout.enName || layout.zhName}.`];
    if (color) {
      zhParts.push(color.promptZh);
      enParts.push(color.promptEn);
    }
    zhParts.push(`主题：${theme}。`, `排版要求：${layout.promptZh}`);
    enParts.push(`Theme: ${theme}.`, `Layout instructions: ${layout.promptEn || layout.promptZh}`);
    if (style) {
      zhParts.push(`风格名称：${style.enName}。参考作者/风格名称：${style.reference}。`);
      if (traitsZh) zhParts.push(`核心风格特征：${traitsZh}。`);
      enParts.push(`Style name: ${style.enName}. Reference author/style name: ${style.reference}.`);
      if (traitsEn) enParts.push(`Core style traits: ${traitsEn}.`);
    }
    if (cfg.redraw) {
      zhParts.push(rules.redrawZh);
      enParts.push(rules.redrawEn);
    }
    if (zhExtraParts.length) zhParts.push(`；${zhExtraParts.join("；")}`);
    if (enExtraParts.length) enParts.push(`${enExtraParts.join("; ")}.`);
    if (!isEcom) {
      zhParts.push(rules.graphicTextSuffix);
      enParts.push(rules.graphicTextSuffix);
      graphicText = true;
    }
    zh = zhParts.join("") + extZh;
    en = enParts.join(" ") + extEn;
  } else {
    const suffix = effectiveMode === "graphic-text" ? rules.graphicTextSuffix : "";
    graphicText = effectiveMode === "graphic-text";
    const zhX = zhExtraParts.length ? `；${zhExtraParts.join("；")}` : "";
    const enX = enExtraParts.length ? ` ${enExtraParts.join("; ")}.` : "";
    const redZh = cfg.redraw ? rules.redrawZh : "";
    const redEn = cfg.redraw ? ` ${rules.redrawEn}` : "";
    const colZh = color ? color.promptZh : "";
    const colEn = color ? ` ${color.promptEn}` : "";

    if (!style) {
      zh = `${colZh}主题：${theme}。${zhX}${redZh}${suffix}${extZh}`;
      en = `${color ? `${color.promptEn} ` : ""}Theme: ${theme}.${enX}${redEn}${suffix}${extEn}`;
    } else {
      const styleTraitsZh = traitsZh ? `核心风格特征：${traitsZh}。` : "";
      const styleTraitsEn = traitsEn ? ` Core style traits: ${traitsEn}.` : "";
      const wantRefIso = (cfg.useReferenceIsolation || Boolean(input.hasUploadedRef)) && effectiveMode === "pure-image";
      const refZh = wantRefIso ? `参考图：${rules.referenceIsolationZh}` : "";
      const refEn = wantRefIso ? ` Reference image: ${rules.referenceIsolationEn}` : "";
      zh = `风格名称：${style.enName}。${colZh}主题：${theme}。参考作者/风格名称：${style.reference}。${styleTraitsZh}${refZh}${zhX}${redZh}${suffix}${extZh}`;
      en = `Style name: ${style.enName}.${colEn} Theme: ${theme}. Reference author/style name: ${style.reference}.${styleTraitsEn}${refEn}${enX}${redEn}${suffix}${extEn}`;
    }
  }

  const primary = lang === "en" ? en : zh;
  const tagParts: string[] = [];
  if (style) tagParts.push(`【画风：${style.id}】`);
  if (style2) tagParts.push(`【融合：${style2.id}】`);
  if (layout) tagParts.push(`【图型：${layout.id}】`);
  if (color) tagParts.push(`【配色：${color.ids.join("+")}】`);
  if (tone) tagParts.push(`【影调：${tone.id}】`);

  // ForGeneration：若没有真实附带参考图，去掉参考图隔离句避免生图模型误判
  let forGeneration = primary;
  if (!input.hasUploadedRef) {
    forGeneration = forGeneration
      .replace(`参考图：${rules.referenceIsolationZh}`, "")
      .replace(` Reference image: ${rules.referenceIsolationEn}`, "");
  }

  return {
    zh,
    en,
    primary,
    forGeneration: forGeneration.trim(),
    language: lang,
    styleId: style?.id ?? "",
    style2Id: style2?.id ?? "",
    layoutId: layout?.id ?? "",
    colorIds: color?.ids ?? [],
    toneId: tone?.id ?? "",
    graphicText,
    labels,
    tags: tagParts.join(""),
    warnings,
  };
}

// ── 5. 找相似画风（基于分组 + 视觉特征 N-gram 相似度，纯离线零成本） ──────

function extractBigrams(text: string): Set<string> {
  const norm = text
    .toLowerCase()
    .replace(/[\s，,。；;、：:（）()\-_/]+/g, " ")
    .trim();
  const out = new Set<string>();
  const words = norm.split(" ").filter(Boolean);
  for (const w of words) {
    if (/^[a-z0-9]+$/.test(w)) {
      if (w.length >= 3) out.add(w);
    } else {
      for (let i = 0; i < w.length - 1; i++) {
        out.add(w.slice(i, i + 2));
      }
    }
  }
  return out;
}

export interface SimilarStyleMatch {
  style: HandrawStyleResource;
  score: number;
  reason: string;
}

export function findSimilarStyles(
  targetId: string,
  limit = 12,
): SimilarStyleMatch[] {
  const target = getStyleResource(targetId);
  if (!target) return [];
  const targetTokens = extractBigrams(`${target.featuresZh} ${target.enName} ${target.category}`);
  const scored: SimilarStyleMatch[] = [];

  for (const candidate of HANDRAW_STYLES) {
    if (candidate.id === target.id) continue;
    const candTokens = extractBigrams(`${candidate.featuresZh} ${candidate.enName} ${candidate.category}`);
    let inter = 0;
    for (const tok of targetTokens) {
      if (candTokens.has(tok)) inter++;
    }
    const union = targetTokens.size + candTokens.size - inter;
    const jaccard = union > 0 ? inter / union : 0;
    const sameGroup = candidate.groupCode === target.groupCode;
    const score = (sameGroup ? 0.32 : 0) + jaccard * 0.68;
    const reason = sameGroup
      ? jaccard > 0.14
        ? "同流派 · 笔触与质感高度接近"
        : "同流派画风"
      : "跨流派 · 材质或线条语言相近";
    scored.push({ style: candidate, score, reason });
  }

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, limit));
}

// ── 6. 画风骰子（支持单槽锁定随机组合） ───────────────────────────────────

export interface StyleDiceLocks {
  style: boolean;
  layout: boolean;
  color: boolean;
  tone: boolean;
}

export interface StyleDiceSnapshot {
  styleId: string;
  layoutId: string;
  colorId: string;
  toneId: string;
}

function pickDifferent<T extends { id: string }>(
  list: T[],
  currentId: string,
  rng: () => number,
): string {
  if (list.length === 0) return currentId;
  if (list.length === 1) return list[0].id;
  const pool = list.filter((item) => item.id !== currentId);
  const src = pool.length ? pool : list;
  return src[Math.floor(rng() * src.length)]!.id;
}

export function rollStyleDice(
  current: StyleDiceSnapshot,
  locks: StyleDiceLocks,
  rng: () => number = Math.random,
): StyleDiceSnapshot {
  return {
    styleId: locks.style ? current.styleId : pickDifferent(HANDRAW_STYLES, current.styleId, rng),
    layoutId: locks.layout
      ? current.layoutId
      : rng() < 0.25
        ? FREE_LAYOUT_ID
        : pickDifferent(HANDRAW_LAYOUTS, current.layoutId, rng),
    colorId: locks.color
      ? current.colorId
      : rng() < 0.2
        ? NATURAL_COLOR_ID
        : pickDifferent(HANDRAW_COLORS, current.colorId, rng),
    toneId: locks.tone ? current.toneId : pickDifferent(HANDRAW_TONES, current.toneId, rng),
  };
}

// ── 7. 批注改图空间坐标编译（点击落点 #1/#2 + 区域框 -> 精准 I2I 指令） ─

export function describePinRegion(xPct: number, yPct: number): string {
  const col = xPct < 33 ? "左" : xPct > 67 ? "右" : "中";
  const row = yPct < 33 ? "上" : yPct > 67 ? "下" : "中";
  if (col === "中" && row === "中") return "画面中央";
  if (col === "中") return `画面中${row}部`;
  if (row === "中") return `画面${col}侧中部`;
  return `画面${col}${row}角`;
}

export function buildAnnotationEditPrompt(
  baseStyleHint: string,
  pins: HandrawAnnotationPin[],
  box?: HandrawAnnotationBox | null,
): string {
  const validPins = pins.filter((p) => p.note.trim().length > 0);
  const lines: string[] = [
    "基于参考原图进行精准局部修改，保持未提及区域的构图、人物特征、笔触材质与整体画风高度一致，不要整张推倒重画。",
  ];
  if (baseStyleHint.trim()) {
    lines.push(`原画风约束：${baseStyleHint.trim()}`);
  }
  if (validPins.length > 0) {
    lines.push("按以下编号坐标逐项修改：");
    for (const pin of validPins) {
      const region = describePinRegion(pin.xPct, pin.yPct);
      lines.push(
        `#${pin.index}（${region}，坐标 X=${Math.round(pin.xPct)}% / Y=${Math.round(pin.yPct)}%）：${pin.note.trim()}`,
      );
    }
  }
  if (box && box.note.trim()) {
    lines.push(
      `框选区域（左上 X=${Math.round(box.xPct)}% Y=${Math.round(box.yPct)}%，宽 ${Math.round(box.wPct)}% 高 ${Math.round(box.hPct)}%）：${box.note.trim()}`,
    );
  }
  lines.push("修改完成后自然融合光影、边缘笔触与纸张纹理，不留生硬修补痕迹。");
  return lines.join("\n");
}

// ── 8. 文章配图导出（Markdown + 微信公众号排版 HTML） ─────────────────────

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function splitArticleParagraphs(article: string): string[] {
  return article
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
}

export function buildArticleMarkdownExport(
  title: string,
  article: string,
  slots: HandrawArticleSlot[],
  resolveImageRef: (slot: HandrawArticleSlot) => string = (s) => s.imagePath || "",
): string {
  const paragraphs = splitArticleParagraphs(article);
  const cover = slots.find((s) => s.kind === "cover");
  const inlinesByPara = new Map<number, HandrawArticleSlot[]>();
  for (const s of slots) {
    if (s.kind !== "inline") continue;
    const idx = Math.max(1, Math.min(paragraphs.length || 1, s.afterParagraph));
    const list = inlinesByPara.get(idx) ?? [];
    list.push(s);
    inlinesByPara.set(idx, list);
  }

  const out: string[] = [];
  if (title.trim()) out.push(`# ${title.trim()}`, "");
  if (cover) {
    const src = resolveImageRef(cover);
    out.push(src ? `![${cover.title}](${src})` : `> [待生封面图：${cover.title} — ${cover.theme}]`, "");
  }
  paragraphs.forEach((para, idx) => {
    out.push(para, "");
    const attached = inlinesByPara.get(idx + 1) ?? [];
    for (const slot of attached) {
      const src = resolveImageRef(slot);
      out.push(
        src ? `![${slot.title}](${src})\n*${slot.title}*` : `> [待生配图：${slot.title} — ${slot.theme}]`,
        "",
      );
    }
  });
  return out.join("\n").trim() + "\n";
}

export function buildArticleWechatHtmlExport(
  title: string,
  article: string,
  slots: HandrawArticleSlot[],
  resolveImageSrc: (slot: HandrawArticleSlot) => string = (s) => s.imagePath || "",
): string {
  const paragraphs = splitArticleParagraphs(article);
  const cover = slots.find((s) => s.kind === "cover");
  const inlinesByPara = new Map<number, HandrawArticleSlot[]>();
  for (const s of slots) {
    if (s.kind !== "inline") continue;
    const idx = Math.max(1, Math.min(paragraphs.length || 1, s.afterParagraph));
    const list = inlinesByPara.get(idx) ?? [];
    list.push(s);
    inlinesByPara.set(idx, list);
  }

  const blocks: string[] = [];
  if (title.trim()) {
    blocks.push(
      `<h1 style="font-size:22px;line-height:1.45;font-weight:700;color:#221f1a;margin:0 0 18px 0;">${escapeHtml(title.trim())}</h1>`,
    );
  }
  if (cover) {
    const src = resolveImageSrc(cover);
    if (src) {
      blocks.push(
        `<figure style="margin:0 0 20px 0;text-align:center;"><img src="${escapeHtml(src)}" alt="${escapeHtml(cover.title)}" style="width:100%;border-radius:10px;display:block;" /><figcaption style="font-size:12px;color:#7a7265;margin-top:8px;">${escapeHtml(cover.title)}</figcaption></figure>`,
      );
    }
  }
  paragraphs.forEach((para, idx) => {
    blocks.push(
      `<p style="font-size:15px;line-height:1.85;color:#332e27;margin:0 0 16px 0;letter-spacing:0.3px;">${escapeHtml(para).replaceAll("\n", "<br/>")}</p>`,
    );
    const attached = inlinesByPara.get(idx + 1) ?? [];
    for (const slot of attached) {
      const src = resolveImageSrc(slot);
      if (src) {
        blocks.push(
          `<figure style="margin:20px 0;text-align:center;"><img src="${escapeHtml(src)}" alt="${escapeHtml(slot.title)}" style="width:100%;border-radius:10px;display:block;" /><figcaption style="font-size:12px;color:#7a7265;margin-top:8px;">${escapeHtml(slot.title)}</figcaption></figure>`,
        );
      } else {
        blocks.push(
          `<blockquote style="margin:16px 0;padding:10px 14px;border-left:3px solid #a84232;background:#f7f4ee;color:#5c5347;font-size:13px;">[配图位] ${escapeHtml(slot.title)}：${escapeHtml(slot.theme)}</blockquote>`,
        );
      }
    }
  });
  return `<section style="max-width:680px;margin:0 auto;padding:8px 4px;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Hiragino Sans GB','Microsoft YaHei',sans-serif;">\n${blocks.join("\n")}\n</section>`;
}

// ── 9. 生成「剧集」视觉风格预设文本（打通 LiveStoryVideoPage） ───────────

export function buildStoryStyleSummary(
  config: HandrawRecipeConfig,
  custom?: HandrawCustomResources,
): { styleText: string; label: string } {
  const style = config.styleId ? resolveAnyStyle(config.styleId, custom) : undefined;
  const style2 =
    config.style2Id && config.style2Id !== config.styleId
      ? resolveAnyStyle(config.style2Id, custom)
      : undefined;
  const tone = config.toneId ? getToneResource(config.toneId) : undefined;
  const colors = config.colorIds
    .map((id) => getColorResource(id))
    .filter((c): c is NonNullable<typeof c> => Boolean(c));

  const parts: string[] = [];
  if (style) {
    const clean = positiveTraits(style.featuresZh, style.id);
    parts.push(`${style.enName}（${style.id}，参考 ${style.reference}）`);
    if (clean) parts.push(clean);
  }
  if (style2) {
    parts.push(`融合 ${style2.enName}（${style2.id}）笔触质感`);
  }
  if (colors.length > 0) {
    parts.push(`配色以${colors.map((c) => c.zhName).join("、")}为主`);
  }
  if (tone) {
    parts.push(`${tone.zhName}影调（${tone.descZh}）`);
  }
  if (config.mood.trim()) {
    parts.push(`情绪氛围：${config.mood.trim()}`);
  }
  parts.push("保留真实手绘纸纹与笔触质感，拒绝塑料平滑 3D 光泽与 AI 油腻感");

  const label = [style?.id, style2?.id ? `+${style2.id}` : "", tone?.zhName]
    .filter(Boolean)
    .join(" · ");

  return {
    styleText: parts.join("，"),
    label: label || "手绘风画册预设",
  };
}
