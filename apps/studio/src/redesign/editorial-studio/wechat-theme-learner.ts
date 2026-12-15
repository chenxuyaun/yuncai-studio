/**
 * 公众号对标文章皮肤学习器（learn_theme）。
 * 借鉴自 lukaizj/gzh-article-pipeline (`learn_theme.py`)：
 * 解析参考公众号文章 HTML（重点解析 `#js_content` 内的 inline style 与 `<style>` 色彩字体），
 * 提取主题主色、正文色、字体、字号、行高、段间距及引用块样式，
 * 沉淀为 `WechatLearnedTheme` 并直接作用于 `buildWechatRichTextFromDeck`。
 *
 * 全纯 TS 实现，同时兼容浏览器 WebView 与 Node/Vitest 无 DOM 环境。
 */

import { invoke, inTauri } from "../../lib/api-base";
import type { WechatLearnedTheme } from "./editorial-types";

export interface ThemeLearnResult {
  theme: WechatLearnedTheme;
  extractedCount: number;
  summary: string;
}

function normalizeCssColor(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/!important/gi, "").trim();
  if (!trimmed || trimmed === "inherit" || trimmed === "initial" || trimmed === "transparent") {
    return null;
  }
  const hexMatch = trimmed.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hexMatch) {
    const hex = hexMatch[1];
    if (hex.length === 3) {
      return `#${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}`.toLowerCase();
    }
    return `#${hex.toLowerCase()}`;
  }
  const rgbMatch = trimmed.match(/^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*[\d.]+)?\s*\)$/i);
  if (rgbMatch) {
    const toHex = (n: string) =>
      Math.max(0, Math.min(255, Number.parseInt(n, 10)))
        .toString(16)
        .padStart(2, "0");
    return `#${toHex(rgbMatch[1])}${toHex(rgbMatch[2])}${toHex(rgbMatch[3])}`;
  }
  return null;
}

function parseInlineDeclarations(styleText: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of styleText.split(";")) {
    const colon = part.indexOf(":");
    if (colon <= 0) continue;
    const key = part.slice(0, colon).trim().toLowerCase();
    const val = part.slice(colon + 1).trim();
    if (key && val) out[key] = val;
  }
  return out;
}

function extractBalancedElementInner(html: string, idAttr: string): string {
  const idRegex = new RegExp(`<([a-z0-9]+)\\b[^>]*\\bid=["']${idAttr}["'][^>]*>`, "i");
  const match = idRegex.exec(html);
  if (!match) return html;
  const tagName = match[1].toLowerCase();
  const contentStart = match.index + match[0].length;
  const openRe = new RegExp(`<${tagName}\\b[^>]*>`, "gi");
  const closeRe = new RegExp(`</${tagName}>`, "gi");
  let depth = 1;
  let cursor = contentStart;
  while (depth > 0 && cursor < html.length) {
    openRe.lastIndex = cursor;
    closeRe.lastIndex = cursor;
    const nextOpen = openRe.exec(html);
    const nextClose = closeRe.exec(html);
    if (!nextClose) break;
    if (nextOpen && nextOpen.index < nextClose.index) {
      depth += 1;
      cursor = nextOpen.index + nextOpen[0].length;
    } else {
      depth -= 1;
      if (depth === 0) {
        return html.slice(contentStart, nextClose.index);
      }
      cursor = nextClose.index + nextClose[0].length;
    }
  }
  return html.slice(contentStart);
}

function extractMetaTitle(html: string): string {
  const ogTitle = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)?.[1];
  if (ogTitle?.trim()) return ogTitle.trim();
  const titleTag = html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1];
  if (titleTag?.trim()) return titleTag.trim();
  const h1Tag = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1]?.replace(/<[^>]+>/g, "").trim();
  return h1Tag || "自定义学习皮肤";
}

function isNearNeutralGray(hex: string): boolean {
  const r = Number.parseInt(hex.slice(1, 3), 16);
  const g = Number.parseInt(hex.slice(3, 5), 16);
  const b = Number.parseInt(hex.slice(5, 7), 16);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  // 饱和度低且过亮/过暗视为中性灰/黑白，不当作强调色
  return max - min < 26 || (r > 238 && g > 238 && b > 238) || (r < 24 && g < 24 && b < 24);
}

function pickMostFrequent(counts: Map<string, number>): string | null {
  let bestKey: string | null = null;
  let bestCount = 0;
  for (const [k, c] of counts.entries()) {
    if (c > bestCount) {
      bestKey = k;
      bestCount = c;
    }
  }
  return bestKey;
}

function pickPositiveNumber(val: string | undefined, unit: "px" | "ratio"): number | null {
  if (!val) return null;
  const clean = val.trim().toLowerCase();
  const num = Number.parseFloat(clean);
  if (!Number.isFinite(num) || num <= 0) return null;
  if (unit === "px") {
    if (clean.endsWith("rem") || clean.endsWith("em")) return Math.round(num * 16);
    if (num >= 10 && num <= 36) return Math.round(num);
    return null;
  }
  // ratio line-height
  if (clean.endsWith("px") && num >= 18) return Number((num / 15.5).toFixed(2));
  if (num >= 1.2 && num <= 2.6) return Number(num.toFixed(2));
  return null;
}

/**
 * 纯 TS 从微信公众号/富文本 HTML 中学习排版主题风格。
 */
export function extractThemeFromWechatHtml(
  html: string,
  options?: { sourceUrl?: string; name?: string },
): ThemeLearnResult {
  const rawHtml = String(html || "").trim();
  if (!rawHtml) {
    throw new Error("HTML 内容为空，请粘贴文章源代码或提供有效的公众号链接。");
  }

  const scopeHtml = extractBalancedElementInner(rawHtml, "js_content");
  const titleHint = extractMetaTitle(rawHtml).slice(0, 28);

  const bodyColors = new Map<string, number>();
  const accentColors = new Map<string, number>();
  const fontFamilies = new Map<string, number>();
  const fontSizes = new Map<string, number>();
  const lineHeights = new Map<string, number>();
  const margins = new Map<string, number>();
  let quoteBg: string | null = null;
  let quoteBorderColor: string | null = null;
  let styleHitCount = 0;

  const tagRe = /<(p|span|strong|h1|h2|h3|blockquote|section)\b([^>]*?)>/gi;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(scopeHtml)) !== null) {
    const tag = m[1].toLowerCase();
    const attrs = m[2] || "";
    const styleMatch = attrs.match(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const styleStr = styleMatch?.[1] ?? styleMatch?.[2] ?? "";
    if (!styleStr) continue;

    styleHitCount += 1;
    const decl = parseInlineDeclarations(styleStr);

    const color = normalizeCssColor(decl["color"]);
    const bg = normalizeCssColor(decl["background-color"] || decl["background"]);

    if (tag === "p" || tag === "section" || tag === "span") {
      if (color && (isNearNeutralGray(color) || color === "#333333" || color === "#222222")) {
        bodyColors.set(color, (bodyColors.get(color) ?? 0) + 1);
      } else if (color && tag === "span") {
        accentColors.set(color, (accentColors.get(color) ?? 0) + 1);
      }
      if (decl["font-family"]) {
        const ff = decl["font-family"].replace(/["']/g, "").trim();
        if (ff) fontFamilies.set(ff, (fontFamilies.get(ff) ?? 0) + 1);
      }
      const fs = pickPositiveNumber(decl["font-size"], "px");
      if (fs && fs >= 13 && fs <= 19) {
        const key = `${fs}px`;
        fontSizes.set(key, (fontSizes.get(key) ?? 0) + 1);
      }
      const lh = pickPositiveNumber(decl["line-height"], "ratio");
      if (lh) {
        const key = String(lh);
        lineHeights.set(key, (lineHeights.get(key) ?? 0) + 1);
      }
      const mb = pickPositiveNumber(decl["margin-bottom"], "px");
      if (mb && mb >= 8 && mb <= 32) {
        const key = `${mb}px`;
        margins.set(key, (margins.get(key) ?? 0) + 1);
      }
    }

    if (tag === "h1" || tag === "h2" || tag === "h3" || tag === "strong") {
      if (color && !isNearNeutralGray(color)) {
        accentColors.set(color, (accentColors.get(color) ?? 0) + 3);
      }
      if (bg && !isNearNeutralGray(bg)) {
        accentColors.set(bg, (accentColors.get(bg) ?? 0) + 2);
      }
    }

    if (tag === "blockquote" || (decl["border-left"] && (tag === "section" || tag === "p"))) {
      if (bg && bg !== "#ffffff") quoteBg = quoteBg || bg;
      const borderLeft = decl["border-left"] || decl["border-left-color"] || "";
      const borderColorMatch = borderLeft.match(/#[0-9a-f]{3,6}|rgba?\([^)]+\)/i);
      const bColor = normalizeCssColor(borderColorMatch?.[0]);
      if (bColor) {
        quoteBorderColor = quoteBorderColor || bColor;
        if (!isNearNeutralGray(bColor)) {
          accentColors.set(bColor, (accentColors.get(bColor) ?? 0) + 3);
        }
      }
    }
  }

  // Fallback scan `<style>` for accent colors if inline styles had none
  if (accentColors.size === 0) {
    const styleBlocks = rawHtml.match(/<style[\s\S]*?<\/style>/gi) ?? [];
    for (const block of styleBlocks) {
      const colorHits = block.match(/#[0-9a-f]{6}\b/gi) ?? [];
      for (const hit of colorHits) {
        const norm = hit.toLowerCase();
        if (!isNearNeutralGray(norm)) {
          accentColors.set(norm, (accentColors.get(norm) ?? 0) + 1);
        }
      }
    }
  }

  const bodySizesNum = new Map<string, number>();
  const lineHeightsNum = new Map<string, number>();
  for (const [k, c] of fontSizes.entries()) bodySizesNum.set(k.replace(/px$/i, ""), c);
  for (const [k, c] of lineHeights.entries()) lineHeightsNum.set(k, c);
  const accentColor = pickMostFrequent(accentColors) || quoteBorderColor || "#2f5d50";
  const textColor = pickMostFrequent(bodyColors) || "#2c2a29";
  const fontSizePx = Number.parseFloat(pickMostFrequent(bodySizesNum) || "15.5") || 15.5;
  const lineHeight = Number.parseFloat(pickMostFrequent(lineHeightsNum) || "1.82") || 1.82;
  const surfaceBg = quoteBg || "#f7f5f0";
  const borderColor = quoteBorderColor || accentColor;

  const theme: WechatLearnedTheme = {
    id: `learned-${Date.now()}`,
    name: options?.name?.trim() || `${titleHint} · 风格`,
    sourceUrl: options?.sourceUrl?.trim() || undefined,
    textColor,
    mutedColor: "#78736c",
    accentColor,
    surfaceBg,
    borderColor,
    fontSizePx,
    lineHeight,
    letterSpacingPx: 0.35,
    learnedAt: Date.now(),
  };

  return {
    theme,
    extractedCount: styleHitCount,
    summary: `已提取皮肤「${theme.name}」（主色 ${accentColor} · 字号 ${fontSizePx}px · 行高 ${lineHeight}，命中 ${styleHitCount} 处样式）`,
  };
}

/**
 * 传入公网 URL（通过 Tauri 侧 SSRF 安全抓取）或直接传入文章 HTML 源码，完成对标皮肤学习。
 */
export async function fetchAndLearnWechatTheme(input: {
  urlOrHtml: string;
  customName?: string;
}): Promise<ThemeLearnResult> {
  const raw = input.urlOrHtml.trim();
  if (!raw) {
    throw new Error("请粘贴公众号文章链接（https://...）或直接粘贴文章 HTML 源码。");
  }
  const looksLikeUrl = /^https?:\/\/\S+$/i.test(raw);
  if (!looksLikeUrl) {
    return extractThemeFromWechatHtml(raw, { name: input.customName });
  }
  if (!inTauri) {
    throw new Error("纯浏览器预览模式受 CORS 限制无法直接抓取外网 HTML，请在桌面端使用 URL 抓取，或直接粘贴文章 HTML 源码。");
  }
  const html = await invoke<string>("editorial_fetch_article_html", { url: raw });
  return extractThemeFromWechatHtml(html, {
    sourceUrl: raw,
    name: input.customName,
  });
}
