/**
 * 微信公众号个人订阅号「杂志级内联富文本 HTML」排版引擎。
 * 遵循微信公众平台编辑器白名单与 doocs/md 最佳实践：
 * 1. 100% 内联 style="..."，绝不使用 <style> 标签、CSS class 或外部字体；
 * 2. 统一使用 <section> / <p> / <table>，避免移动端 flex/grid 折叠与 <pre> 截断；
 * 3. 嵌套层级克制（<= 4 层），防止被微信编辑器裁剪；
 * 4. 剪贴板写入优先使用 ClipboardItem('text/html' + 'text/plain')，自动降级到 Range + execCommand('copy')。
 */
import {
  EDITORIAL_THEMES,
  type EditorialCardPage,
  type EditorialDeck,
  type EditorialTheme,
  type WechatLearnedTheme,
} from "./editorial-types";

export interface WechatRichTextOptions {
  /** 是否在每页含图区域插入柔和的「建议插入 P# 配图」占位提示框，方便在公众号编辑器里对照贴图 */
  includeImagePlaceholders?: boolean;
  /** 是否在文末附上互动提问与关注引导尾注 */
  includeClosingPrompt?: boolean;
  /** 从对标公众号文章学到的自定义皮肤（优先于当前卡面配色） */
  customTheme?: WechatLearnedTheme | null;
}

export interface WechatRichTextResult {
  title: string;
  html: string;
  plainText: string;
  /** 仅卡片页正文（不含 postTitle/postBody），用于对比小红书文案防重复度 */
  cardPagesPlainText: string;
  charCount: number;
  footnoteCount: number;
}

export interface WechatFootnoteItem {
  label: string;
  url: string;
}

function escapeHtml(raw: string): string {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * 中英文与数字之间自动补齐半角呼吸空格（跳过 URL 与反引号内片段），对齐现代中文排版规范。
 */
export function formatCjkSpacing(raw: string): string {
  const input = String(raw ?? "");
  if (!input) return "";
  // 切分出 URL 与反引号代码块以免误插空格
  const tokens = input.split(/(https?:\/\/[^\s)）\]>]+|`[^`]+`)/g);
  return tokens
    .map((tok, idx) => {
      if (idx % 2 === 1) return tok;
      return tok
        .replace(/([\u4e00-\u9fff])([A-Za-z0-9])/g, "$1 $2")
        .replace(/([A-Za-z0-9%℃])([\u4e00-\u9fff])/g, "$1 $2");
    })
    .join("");
}

/**
 * 将正文中误写的 Markdown 链接 `[标题](https://...)` 或裸外链抽成文末参考脚注（避免公众号编辑器吞链或破坏版式）。
 */
export function collectWechatFootnotes(
  raw: string,
  footnotes: WechatFootnoteItem[] = [],
): string {
  const pushUrl = (url: string, label: string): number => {
    const cleanUrl = url.trim();
    const existing = footnotes.findIndex((f) => f.url === cleanUrl);
    if (existing >= 0) return existing + 1;
    footnotes.push({ label: label.trim() || "参考资料", url: cleanUrl });
    return footnotes.length;
  };

  let out = String(raw ?? "").replace(
    /\[([^\]]{1,40})\]\((https?:\/\/[^\s)]+)\)/g,
    (_, lbl: string, url: string) => {
      const idx = pushUrl(url, lbl);
      return `${lbl}[${idx}]`;
    },
  );
  out = out.replace(/(^|\s)(https?:\/\/[^\s<>"')）\]]+)/g, (_, lead: string, url: string) => {
    const idx = pushUrl(url, "原文链接");
    return `${lead}[${idx}]`;
  });
  return out;
}

function formatRichInlineText(
  raw: string,
  footnotes: WechatFootnoteItem[],
  preserveNewlines = true,
): string {
  const withNotes = collectWechatFootnotes(raw, footnotes);
  const spaced = formatCjkSpacing(withNotes);
  const escaped = escapeHtml(spaced);
  return preserveNewlines ? escaped.replace(/\r?\n/g, "<br/>") : escaped;
}

function nl2brHtml(raw: string): string {
  return escapeHtml(formatCjkSpacing(raw)).replace(/\r?\n/g, "<br/>");
}

/**
 * 对最终生成的微信 HTML 做深度兼容清洗：
 * 1) 将误包在 <strong> 尾端的标点符号（。，！？；：、）移到标签外；
 * 2) 注入微信夜间模式兼容属性 data-darkmode-color / data-darkmode-bgcolor；
 * 3) 移除写死的纯白 #FFFFFF 背景，避免夜间模式刺眼白块。
 */
export function postProcessWechatHtml(
  html: string,
  opts?: { darkInk?: string; darkSurface?: string },
): string {
  const darkInk = opts?.darkInk ?? "#D8D6D0";
  const darkSurface = opts?.darkSurface ?? "#222428";

  // 1) 标点外移：<strong>重要结论。</strong> -> <strong>重要结论</strong>。
  let cleaned = html.replace(
    /(<strong\b[^>]*>)([\s\S]*?)([。，！？；：、,.!?;:]+)(<\/strong>)/g,
    "$1$2$4$3",
  );

  // 2) 移除硬编码纯白背景避免夜间模式白块
  cleaned = cleaned.replace(/background(?:-color)?\s*:\s*#(?:fff|ffffff)\b\s*;?/gi, "background:transparent;");

  // 3) 注入微信深色模式适配 data-darkmode-* 属性
  cleaned = cleaned.replace(/style="([^"]*)"/g, (full, styleStr: string) => {
    const attrs: string[] = [full];
    if (!/data-darkmode-color/i.test(styleStr) && /(?:^|;)\s*color\s*:/i.test(styleStr)) {
      attrs.push(`data-darkmode-color="${darkInk}"`);
    }
    if (
      !(/background\s*:\s*transparent/i.test(styleStr)) &&
      /(?:^|;)\s*background(?:-color)?\s*:/i.test(styleStr)
    ) {
      attrs.push(`data-darkmode-bgcolor="${darkSurface}"`);
    }
    return attrs.join(" ");
  });

  return cleaned;
}

interface ResolvedWechatPalette {
  accent: string;
  surface: string;
  border: string;
  ink: string;
  muted: string;
  badgeBg: string;
  badgeText: string;
  fontSizePx: number;
  lineHeight: number;
  letterSpacingPx: number;
}

function resolvePalette(
  theme: EditorialTheme,
  custom?: WechatLearnedTheme | null,
): ResolvedWechatPalette {
  if (custom) {
    return {
      accent: custom.accentColor || theme.accent,
      surface: custom.surfaceBg || "#F7F8F4",
      border: custom.borderColor || theme.accentSoft,
      ink: custom.textColor || "#22252A",
      muted: custom.mutedColor || "#666B75",
      badgeBg: custom.accentColor || theme.accent,
      badgeText: "#FFFFFF",
      fontSizePx: custom.fontSizePx || 15.5,
      lineHeight: custom.lineHeight || 1.85,
      letterSpacingPx: custom.letterSpacingPx ?? 0.4,
    };
  }
  // 微信公众号阅读底色以白色/夜间自适应为主，暗色卡片主题转为稳重深墨高亮配色，确保白底/暗黑模式均清晰可读
  if (theme.dark) {
    return {
      accent: "#B8862B",
      surface: "#F8F5EE",
      border: "#E6D9BE",
      ink: "#1E1D1B",
      muted: "#6B655B",
      badgeBg: "#1E1D1B",
      badgeText: "#F3E6CC",
      fontSizePx: 15.5,
      lineHeight: 1.85,
      letterSpacingPx: 0.3,
    };
  }
  return {
    accent: theme.accent,
    surface: theme.paper,
    border: theme.accentSoft,
    ink: "#22252A",
    muted: "#666B75",
    badgeBg: theme.accent,
    badgeText: theme.accentOn,
    fontSizePx: 15.5,
    lineHeight: 1.85,
    letterSpacingPx: 0.3,
  };
}

function renderImagePlaceholder(pageIdx: number, page: EditorialCardPage, border: string, muted: string): string {
  const hint = page.imagePrompt?.trim()
    ? `配图位 P${pageIdx + 1}：建议上传已导出的第 ${pageIdx + 1} 张图（${formatCjkSpacing(page.imagePrompt.trim().slice(0, 34))}）`
    : `配图位 P${pageIdx + 1}：建议上传已导出的第 ${pageIdx + 1} 张杂志配图`;
  return `<section style="margin:14px 0;padding:12px 14px;border:1px dashed ${border};border-radius:8px;background:rgba(128,128,128,0.06);text-align:center;font-size:12px;line-height:1.6;color:${muted};">${escapeHtml(hint)}</section>`;
}

function renderPageSection(
  page: EditorialCardPage,
  index: number,
  palette: ResolvedWechatPalette,
  includeImagePlaceholders: boolean,
  footnotes: WechatFootnoteItem[],
): string {
  const num = String(index + 1).padStart(2, "0");
  const titleText = page.title.replace(/\r?\n/g, " ").trim();
  const blocks: string[] = [];

  if (index === 0 || page.layout === "cover") {
    blocks.push(
      `<section style="margin:0 0 24px 0;padding:18px 18px 16px 18px;background:${palette.surface};border-left:4px solid ${palette.accent};border-radius:6px;">` +
        `<p style="margin:0 0 8px 0;font-size:11px;letter-spacing:1.4px;color:${palette.accent};font-weight:bold;">${escapeHtml(page.kicker || `ISSUE ${num}`)}</p>` +
        `<p style="margin:0 0 10px 0;font-size:20px;line-height:1.45;font-weight:bold;color:${palette.ink};">${nl2brHtml(page.title)}</p>` +
        (page.subtitle
          ? `<p style="margin:0;font-size:15px;line-height:1.75;color:${palette.muted};">${nl2brHtml(page.subtitle)}</p>`
          : "") +
        `</section>`,
    );
    if (includeImagePlaceholders) {
      blocks.push(renderImagePlaceholder(index, page, palette.border, palette.muted));
    }
    return blocks.join("\n");
  }

  // 非封面页通用小节头
  blocks.push(
    `<section style="margin:28px 0 12px 0;padding-bottom:8px;border-bottom:1px solid ${palette.border};">` +
      `<p style="margin:0 0 4px 0;font-size:11px;letter-spacing:1.2px;color:${palette.accent};font-weight:bold;">${escapeHtml(page.kicker || `PART ${num}`)}</p>` +
      `<p style="margin:0;font-size:18px;line-height:1.45;font-weight:bold;color:${palette.ink};">${escapeHtml(titleText)}</p>` +
      `</section>`,
  );

  if (page.subtitle?.trim()) {
    blocks.push(
      `<p style="margin:0 0 14px 0;font-size:${palette.fontSizePx}px;line-height:${palette.lineHeight};color:${palette.ink};letter-spacing:${palette.letterSpacingPx}px;">${formatRichInlineText(page.subtitle.trim(), footnotes)}</p>`,
    );
  }

  if (includeImagePlaceholders && (page.imagePath || page.imagePrompt || page.layout === "handraw-full")) {
    blocks.push(renderImagePlaceholder(index, page, palette.border, palette.muted));
  }

  if (page.layout === "checklist" && page.items && page.items.length > 0) {
    const cards = page.items.map((item, idx) => {
      const idxLabel = String(idx + 1).padStart(2, "0");
      return (
        `<section style="margin:0 0 10px 0;padding:12px 14px;background:${palette.surface};border-radius:8px;border:1px solid ${palette.border};">` +
        `<p style="margin:0 0 4px 0;font-size:15px;line-height:1.6;font-weight:bold;color:${palette.ink};">` +
        `<span style="display:inline-block;margin-right:8px;padding:1px 6px;border-radius:4px;background:${palette.badgeBg};color:${palette.badgeText};font-size:11px;vertical-align:middle;">${idxLabel}</span>` +
        `${escapeHtml(item.title)}</p>` +
        (item.detail
          ? `<p style="margin:0;font-size:14px;line-height:1.75;color:${palette.muted};">${nl2brHtml(item.detail)}</p>`
          : "") +
        `</section>`
      );
    });
    blocks.push(cards.join("\n"));
  } else if (page.layout === "comparison" && page.comparisons && page.comparisons.length > 0) {
    const leftHead = escapeHtml(page.leftHeading || "常见误区");
    const rightHead = escapeHtml(page.rightHeading || "更优做法");
    const rows = page.comparisons
      .map(
        (pair) =>
          `<tr>` +
          `<td style="width:50%;padding:10px 12px;vertical-align:top;border-top:1px solid ${palette.border};font-size:14px;line-height:1.7;color:${palette.muted};background:transparent;">${formatRichInlineText(pair.left, footnotes)}</td>` +
          `<td style="width:50%;padding:10px 12px;vertical-align:top;border-top:1px solid ${palette.border};border-left:1px solid ${palette.border};font-size:14px;line-height:1.7;color:${palette.ink};font-weight:500;background:${palette.surface};">${formatRichInlineText(pair.right, footnotes)}</td>` +
          `</tr>`,
      )
      .join("");
    blocks.push(
      `<table style="width:100%;border-collapse:collapse;margin:12px 0;border:1px solid ${palette.border};">` +
        `<thead><tr>` +
        `<th style="width:50%;padding:9px 12px;text-align:left;font-size:13px;color:${palette.muted};background:#F6F6F6;">${leftHead}</th>` +
        `<th style="width:50%;padding:9px 12px;text-align:left;font-size:13px;color:${palette.badgeText};background:${palette.badgeBg};">${rightHead}</th>` +
        `</tr></thead>` +
        `<tbody>${rows}</tbody>` +
        `</table>`,
    );
  } else if (page.layout === "data") {
    if (page.bigStat) {
      blocks.push(
        `<section style="margin:12px 0;padding:14px 16px;background:${palette.surface};border-radius:8px;border-left:4px solid ${palette.accent};">` +
          `<p style="margin:0;font-size:28px;line-height:1.2;font-weight:bold;color:${palette.accent};">${escapeHtml(page.bigStat)}</p>` +
          (page.bigStatLabel
            ? `<p style="margin:6px 0 0 0;font-size:14px;line-height:1.65;color:${palette.ink};">${escapeHtml(page.bigStatLabel)}</p>`
            : "") +
          `</section>`,
      );
    }
    if (page.metrics && page.metrics.length > 0) {
      const bars = page.metrics
        .map((m) => {
          const pct = Math.max(8, Math.min(100, Math.round(m.percent || 50)));
          return (
            `<section style="margin:0 0 10px 0;">` +
            `<p style="margin:0 0 4px 0;font-size:13.5px;line-height:1.5;color:${palette.ink};"><strong>${escapeHtml(m.label)}</strong> · <span style="color:${palette.accent};font-weight:bold;">${escapeHtml(m.valueText)}</span></p>` +
            `<section style="width:100%;height:7px;background:#EFECE6;border-radius:4px;overflow:hidden;"><section style="width:${pct}%;height:7px;background:${palette.accent};border-radius:4px;"></section></section>` +
            `</section>`
          );
        })
        .join("\n");
      blocks.push(`<section style="margin:12px 0;">${bars}</section>`);
    }
  } else if (page.layout === "tech-card") {
    if (page.flowNodes?.length) {
      blocks.push(
        `<section style="margin:12px 0;padding:10px 12px;background:${palette.surface};border:1px solid ${palette.border};border-radius:6px;font-size:13.5px;color:${palette.ink};font-weight:bold;">模式示意：${escapeHtml(page.flowNodes.join(" → "))}</section>`,
      );
    }
    if (page.items?.length) {
      const steps = page.items
        .map(
          (item, i) =>
            `<p style="margin:0 0 8px 0;font-size:14.5px;line-height:1.75;color:${palette.ink};"><strong>${i + 1}. ${escapeHtml(item.title)}</strong>${item.detail ? `：${nl2brHtml(item.detail)}` : ""}</p>`,
        )
        .join("\n");
      blocks.push(`<section style="margin:10px 0;">${steps}</section>`);
    }
    if (page.prosItems?.length || page.consItems?.length) {
      const pros = (page.prosItems ?? []).map((p) => `✓ ${escapeHtml(p)}`).join("<br/>");
      const cons = (page.consItems ?? []).map((c) => `× ${escapeHtml(c)}`).join("<br/>");
      blocks.push(
        `<table style="width:100%;border-collapse:collapse;margin:10px 0;border:1px solid ${palette.border};">` +
          `<tr><td style="width:50%;padding:8px 10px;border-right:1px solid ${palette.border};font-size:13px;line-height:1.6;color:${palette.ink};vertical-align:top;"><strong>适用场景</strong><br/>${pros}</td>` +
          `<td style="width:50%;padding:8px 10px;font-size:13px;line-height:1.6;color:${palette.muted};vertical-align:top;"><strong>避免使用</strong><br/>${cons}</td></tr>` +
          `</table>`,
      );
    }
    if (page.goldenRule?.trim()) {
      blocks.push(
        `<section style="margin:10px 0;padding:10px 14px;background:${palette.surface};border-left:4px solid ${palette.accent};font-size:13.5px;line-height:1.7;color:${palette.ink};"><strong>黄金法则：</strong>${nl2brHtml(page.goldenRule.trim())}</section>`,
      );
    }
    if (page.promptExample?.trim()) {
      blocks.push(
        `<section style="margin:10px 0;padding:10px 14px;background:${palette.surface};border:1px solid ${palette.border};border-radius:6px;font-size:12.5px;line-height:1.65;color:${palette.muted};"><strong>试试这个 Prompt：</strong><br/>${nl2brHtml(page.promptExample.trim())}</section>`,
      );
    }
  } else if (page.layout === "quote") {
    blocks.push(
      `<section style="margin:14px 0;padding:16px 18px;background:${palette.surface};border-left:4px solid ${palette.accent};border-radius:6px;">` +
        `<p style="margin:0;font-size:16px;line-height:1.8;font-weight:bold;color:${palette.ink};">“${nl2brHtml(page.subtitle || titleText)}”</p>` +
        (page.body
          ? `<p style="margin:10px 0 0 0;font-size:14.5px;line-height:1.85;color:${palette.muted};">${formatRichInlineText(page.body, footnotes)}</p>`
          : "") +
        `</section>`,
    );
  } else {
    // evidence / handraw-full / 通用补充段落与要点
    if (page.body?.trim()) {
      blocks.push(
        `<p style="margin:0 0 12px 0;font-size:${palette.fontSizePx}px;line-height:${palette.lineHeight};color:${palette.ink};letter-spacing:${palette.letterSpacingPx}px;">${formatRichInlineText(page.body.trim(), footnotes)}</p>`,
      );
    }
    if (page.items && page.items.length > 0) {
      const notes = page.items
        .map(
          (item) =>
            `<p style="margin:0 0 8px 0;padding-left:10px;border-left:3px solid ${palette.border};font-size:${Math.max(14, palette.fontSizePx - 0.5)}px;line-height:1.75;color:${palette.ink};"><strong>${formatRichInlineText(item.title, footnotes, false)}</strong>${item.detail ? `：${formatRichInlineText(item.detail, footnotes)}` : ""}</p>`,
        )
        .join("\n");
      blocks.push(`<section style="margin:10px 0;">${notes}</section>`);
    }
  }

  if (page.footerNote?.trim()) {
    blocks.push(
      `<p style="margin:8px 0 0 0;font-size:12.5px;line-height:1.6;color:${palette.muted};">— ${escapeHtml(page.footerNote.trim())}</p>`,
    );
  }

  return blocks.join("\n");
}

function buildPlainTextFromDeck(deck: EditorialDeck, includePostHeader = true): string {
  const lines: string[] = [];
  if (includePostHeader && deck.postTitle?.trim()) {
    lines.push(deck.postTitle.trim(), "");
  }
  if (includePostHeader && deck.postBody?.trim()) {
    lines.push(deck.postBody.trim(), "");
  }
  deck.pages.forEach((p, i) => {
    lines.push(`【${String(i + 1).padStart(2, "0")}】${p.title.replace(/\r?\n/g, " ").trim()}`);
    if (p.subtitle?.trim()) lines.push(p.subtitle.trim());
    if (p.body?.trim()) lines.push(p.body.trim());
    if (p.items?.length) {
      p.items.forEach((it, idx) => lines.push(`${idx + 1}. ${it.title}${it.detail ? `：${it.detail}` : ""}`));
    }
    if (p.comparisons?.length) {
      p.comparisons.forEach((c) => lines.push(`- ${c.left}  =>  ${c.right}`));
    }
    if (p.metrics?.length) {
      p.metrics.forEach((m) => lines.push(`- ${m.label}：${m.valueText}`));
    }
    lines.push("");
  });
  return lines.join("\n").trim();
}

/**
 * 将云章 6 页杂志图文一键转换为微信公众号编辑器原生兼容的内联富文本 HTML。
 */
export function buildWechatRichTextFromDeck(
  deck: EditorialDeck,
  options?: WechatRichTextOptions,
): WechatRichTextResult {
  const theme = EDITORIAL_THEMES.find((t) => t.id === deck.themeId) ?? EDITORIAL_THEMES[0];
  const palette = resolvePalette(theme, options?.customTheme ?? deck.wechatCustomTheme ?? null);
  const includeImagePlaceholders = options?.includeImagePlaceholders ?? true;
  const includeClosingPrompt = options?.includeClosingPrompt ?? true;
  const footnotes: WechatFootnoteItem[] = [];

  const sections: string[] = [];

  // 如果用户编辑了导语正文，放到封面后作为开篇引子（避免与页面重复空段落）
  deck.pages.forEach((page, idx) => {
    sections.push(renderPageSection(page, idx, palette, includeImagePlaceholders, footnotes));
    if (idx === 0 && deck.postBody?.trim()) {
      const leadParagraphs = deck.postBody
        .split(/\n{2,}/)
        .map((p) => p.trim())
        .filter(Boolean)
        .slice(0, 4);
      if (leadParagraphs.length > 0) {
        sections.push(
          `<section style="margin:18px 0 22px 0;">` +
            leadParagraphs
              .map(
                (para) =>
                  `<p style="margin:0 0 14px 0;font-size:${palette.fontSizePx}px;line-height:${palette.lineHeight};color:${palette.ink};letter-spacing:${palette.letterSpacingPx}px;">${formatRichInlineText(para, footnotes)}</p>`,
              )
              .join("") +
            `</section>`,
        );
      }
    }
  });

  if (footnotes.length > 0) {
    const noteItems = footnotes
      .map(
        (fn, i) =>
          `<p style="margin:0 0 4px 0;font-size:12px;line-height:1.65;color:${palette.muted};word-break:break-all;">[${i + 1}] ${escapeHtml(fn.label)}：${escapeHtml(fn.url)}</p>`,
      )
      .join("\n");
    sections.push(
      `<section style="margin:24px 0 10px 0;padding:12px 14px;background:${palette.surface};border-radius:6px;border-left:3px solid ${palette.border};">` +
        `<p style="margin:0 0 6px 0;font-size:12px;font-weight:bold;color:${palette.ink};">参考来源与引用脚注</p>` +
        noteItems +
        `</section>`,
    );
  }

  if (includeClosingPrompt) {
    const authorLine = deck.authorMark?.trim() || "云章";
    sections.push(
      `<section style="margin:30px 0 6px 0;padding-top:14px;border-top:1px solid ${palette.border};text-align:center;">` +
        `<p style="margin:0;font-size:13px;line-height:1.7;color:${palette.muted};">${escapeHtml(formatCjkSpacing(authorLine))} · 实测观察与创作手记</p>` +
        `</section>`,
    );
  }

  const rawHtml =
    `<section style="font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Hiragino Sans GB','Microsoft YaHei',sans-serif;font-size:${palette.fontSizePx}px;line-height:${palette.lineHeight};color:${palette.ink};background:transparent;padding:4px 2px;word-break:break-word;">` +
    sections.join("\n") +
    `</section>`;
  const html = postProcessWechatHtml(rawHtml);

  const plainText = buildPlainTextFromDeck(deck, true);
  const cardPagesPlainText = buildPlainTextFromDeck(deck, false);
  return {
    title: (deck.postTitle || deck.topic || "未命名图文").trim(),
    html,
    plainText,
    cardPagesPlainText,
    charCount: plainText.replace(/\s+/g, "").length,
    footnoteCount: footnotes.length,
  };
}

/**
 * 将带内联样式的微信公众号富文本写入系统剪贴板（可直接 Ctrl+V 粘贴到 mp.weixin.qq.com 编辑器不丢样式）。
 * 优先使用 ClipboardItem(text/html + text/plain)，环境不支持时自动降级到 Range + execCommand('copy')。
 */
export async function copyWechatRichTextToClipboard(
  html: string,
  plainText: string,
): Promise<"clipboard-item" | "exec-command" | "plain-fallback"> {
  if (
    typeof navigator !== "undefined" &&
    navigator.clipboard &&
    typeof navigator.clipboard.write === "function" &&
    typeof ClipboardItem !== "undefined"
  ) {
    try {
      const item = new ClipboardItem({
        "text/html": new Blob([html], { type: "text/html" }),
        "text/plain": new Blob([plainText], { type: "text/plain" }),
      });
      await navigator.clipboard.write([item]);
      return "clipboard-item";
    } catch {
      // fall through to DOM selection copy
    }
  }

  if (typeof document !== "undefined" && document.body) {
    const container = document.createElement("div");
    container.innerHTML = html;
    container.style.position = "fixed";
    container.style.left = "-9999px";
    container.style.top = "0";
    container.style.opacity = "0";
    container.style.pointerEvents = "none";
    document.body.appendChild(container);
    try {
      const range = document.createRange();
      range.selectNodeContents(container);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      const ok = document.execCommand("copy");
      selection?.removeAllRanges();
      if (ok) return "exec-command";
    } catch {
      // fall through
    } finally {
      document.body.removeChild(container);
    }
  }

  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(plainText);
  }
  return "plain-fallback";
}
