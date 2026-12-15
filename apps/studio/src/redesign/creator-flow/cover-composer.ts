/**
 * 高点击率自媒体封面 / 图文卡片合成器（Canvas 2D → PNG 落盘）。
 * 复用 title-card.ts 的稳定策略：中文大字排版在浏览器 Canvas 完成，
 * 避免 FFmpeg drawtext 在 Windows 下的转义与字体路径踩坑。
 */
import { getAppInfo, writeBytes } from "../../lib/api";
import { inTauri } from "../../lib/api-base";
import { saiosAssetUrl } from "../../saios/saios-api";
import type { CreatorStylePack } from "./style-packs";

const FONT_STACK = '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif';

export interface CoverComposeInput {
  backgroundPath?: string | null;
  width: number;
  height: number;
  title: string;
  subtitle?: string;
  badge?: string;
  pageLabel?: string;
  stylePack: CreatorStylePack;
  fileName: string;
}

export interface CoverComposeResult {
  dataUrl: string;
  savedPath: string | null;
}

function wrapChineseLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const chars = Array.from(text.trim());
  const lines: string[] = [];
  let line = "";
  for (const ch of chars) {
    if (ch === "\n") {
      if (line) lines.push(line);
      line = "";
      if (lines.length === maxLines) break;
      continue;
    }
    const next = line + ch;
    if (line && ctx.measureText(next).width > maxWidth) {
      lines.push(line);
      line = ch;
      if (lines.length === maxLines) break;
    } else {
      line = next;
    }
  }
  if (line && lines.length < maxLines) lines.push(line);
  return lines;
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export async function composeCoverCard(input: CoverComposeInput): Promise<CoverComposeResult> {
  const { width, height, stylePack } = input;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法创建封面画布");

  // 1. 底色与背景图（铺满裁切，类似 object-cover）
  ctx.fillStyle = stylePack.palette.bg;
  ctx.fillRect(0, 0, width, height);

  if (input.backgroundPath) {
    const url = saiosAssetUrl(input.backgroundPath);
    if (url) {
      const img = await loadImage(url);
      if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
        const scale = Math.max(width / img.naturalWidth, height / img.naturalHeight);
        const drawW = img.naturalWidth * scale;
        const drawH = img.naturalHeight * scale;
        const dx = (width - drawW) / 2;
        const dy = (height - drawH) / 2;
        ctx.drawImage(img, dx, dy, drawW, drawH);
      }
    }
  }

  // 2. 上下双层渐变遮罩，保证任何底图上的大字都有高对比度与可读性
  const topGrad = ctx.createLinearGradient(0, 0, 0, height * 0.34);
  topGrad.addColorStop(0, "rgba(12, 15, 20, 0.58)");
  topGrad.addColorStop(1, "rgba(12, 15, 20, 0)");
  ctx.fillStyle = topGrad;
  ctx.fillRect(0, 0, width, height * 0.34);

  const bottomGrad = ctx.createLinearGradient(0, height * 0.42, 0, height);
  bottomGrad.addColorStop(0, "rgba(12, 15, 20, 0)");
  bottomGrad.addColorStop(0.55, "rgba(12, 15, 20, 0.72)");
  bottomGrad.addColorStop(1, "rgba(12, 15, 20, 0.92)");
  ctx.fillStyle = bottomGrad;
  ctx.fillRect(0, height * 0.42, width, height * 0.58);

  const padX = Math.round(width * 0.075);
  const padTop = Math.round(height * 0.065);
  const isPortrait = height > width;

  // 3. 左上角醒目分类角标（小红书/头条高点击锚点）
  const badgeText = (input.badge ?? "").trim();
  if (badgeText) {
    const badgeFontSize = Math.round(Math.min(width, height) * 0.032);
    ctx.font = `700 ${badgeFontSize}px ${FONT_STACK}`;
    const textW = ctx.measureText(badgeText).width;
    const pillPadX = Math.round(badgeFontSize * 0.85);
    const pillH = Math.round(badgeFontSize * 1.9);
    const pillW = Math.round(textW + pillPadX * 2);

    ctx.fillStyle = stylePack.palette.accent;
    drawRoundedRect(ctx, padX, padTop, pillW, pillH, pillH / 2);
    ctx.fill();

    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(badgeText, padX + pillPadX, padTop + pillH / 2 + 1);
  }

  // 右上角页码（多图笔记卡片用）
  if (input.pageLabel) {
    const pageSize = Math.round(Math.min(width, height) * 0.028);
    ctx.font = `600 ${pageSize}px ${FONT_STACK}`;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "rgba(255, 255, 255, 0.85)";
    ctx.fillText(input.pageLabel, width - padX, padTop + Math.round(pageSize * 1.1));
  }

  // 4. 底部高点击大字主标题 + 撞色装饰条 + 副标题
  const titleSize = Math.round(
    isPortrait ? width * 0.092 : Math.min(width * 0.062, height * 0.115),
  );
  const subSize = Math.round(titleSize * 0.42);
  ctx.font = `800 ${titleSize}px ${FONT_STACK}`;
  const titleLines = wrapChineseLines(ctx, input.title || "云章爆款封面", width - padX * 2, 3);
  const lineHeight = Math.round(titleSize * 1.24);
  const subtitle = (input.subtitle ?? "").trim();
  const bottomSafe = Math.round(height * (isPortrait ? 0.085 : 0.1));
  const subBlockH = subtitle ? Math.round(subSize * 1.8) : 0;
  const totalTextH = titleLines.length * lineHeight + subBlockH;
  let cursorY = height - bottomSafe - totalTextH;

  // 撞色短强调条
  const barW = Math.round(width * 0.12);
  const barH = Math.max(6, Math.round(titleSize * 0.11));
  ctx.fillStyle = stylePack.palette.accent;
  drawRoundedRect(ctx, padX, cursorY - barH - Math.round(titleSize * 0.25), barW, barH, barH / 2);
  ctx.fill();

  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.font = `800 ${titleSize}px ${FONT_STACK}`;
  for (const line of titleLines) {
    // 厚重描边 + 阴影，提升信息流缩略图辨识度
    ctx.lineJoin = "round";
    ctx.lineWidth = Math.max(4, Math.round(titleSize * 0.09));
    ctx.strokeStyle = "rgba(10, 12, 16, 0.78)";
    ctx.strokeText(line, padX, cursorY);
    ctx.fillStyle = stylePack.palette.text;
    ctx.fillText(line, padX, cursorY);
    cursorY += lineHeight;
  }

  if (subtitle) {
    ctx.font = `600 ${subSize}px ${FONT_STACK}`;
    ctx.fillStyle = stylePack.palette.subtext;
    ctx.fillText(subtitle, padX, cursorY + Math.round(subSize * 0.28));
  }

  const dataUrl = canvas.toDataURL("image/png");
  let savedPath: string | null = null;
  if (inTauri) {
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((value) => (value ? resolve(value) : reject(new Error("封面导出失败"))), "image/png"),
    );
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const info = await getAppInfo();
    const root = info?.dataDir ?? "云章";
    const safeName = input.fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
    const target = `${root}\\videos\\${safeName}`;
    await writeBytes(target, bytes);
    savedPath = target;
  }

  return { dataUrl, savedPath };
}

export interface CarouselSlideComposeInput {
  backgroundPath?: string | null;
  width: number;
  height: number;
  heading: string;
  caption: string;
  pageIndex: number;
  totalPages: number;
  stylePack: CreatorStylePack;
  cleanImageOnly?: boolean;
  fileName: string;
}

/**
 * 渲染第 2–N 张小红书/公众号图文内页卡：保留清晰背景主视觉，底部叠加质感信息卡与页码。
 */
export async function composeCarouselSlide(input: CarouselSlideComposeInput): Promise<CoverComposeResult> {
  const { width, height, stylePack } = input;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法创建内页卡片画布");

  ctx.fillStyle = stylePack.palette.bg;
  ctx.fillRect(0, 0, width, height);

  if (input.backgroundPath) {
    const url = saiosAssetUrl(input.backgroundPath);
    if (url) {
      const img = await loadImage(url);
      if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
        const scale = Math.max(width / img.naturalWidth, height / img.naturalHeight);
        const drawW = img.naturalWidth * scale;
        const drawH = img.naturalHeight * scale;
        ctx.drawImage(img, (width - drawW) / 2, (height - drawH) / 2, drawW, drawH);
      }
    }
  }

  if (!input.cleanImageOnly) {
    const padX = Math.round(width * 0.065);
    const padTop = Math.round(height * 0.055);
    const isPortrait = height > width;
    const pageLabel = `${String(input.pageIndex + 1).padStart(2, "0")} / ${String(input.totalPages).padStart(2, "0")}`;

    // 右上角半透明页码胶囊
    const pageFont = Math.round(Math.min(width, height) * 0.028);
    ctx.font = `700 ${pageFont}px ${FONT_STACK}`;
    const pageW = ctx.measureText(pageLabel).width + pageFont * 1.4;
    const pageH = Math.round(pageFont * 1.85);
    ctx.fillStyle = "rgba(14, 17, 22, 0.62)";
    drawRoundedRect(ctx, width - padX - pageW, padTop, pageW, pageH, pageH / 2);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(pageLabel, width - padX - pageW / 2, padTop + pageH / 2 + 1);

    // 底部质感半透明信息卡（不遮挡上方 68% 视觉主体）
    const cardH = Math.round(height * (isPortrait ? 0.27 : 0.34));
    const cardY = height - cardH - Math.round(height * 0.045);
    const cardW = width - padX * 2;
    ctx.fillStyle = "rgba(15, 18, 24, 0.84)";
    drawRoundedRect(ctx, padX, cardY, cardW, cardH, Math.round(width * 0.03));
    ctx.fill();

    // 左侧强调竖条
    const innerPad = Math.round(width * 0.05);
    const barW = Math.max(6, Math.round(width * 0.01));
    ctx.fillStyle = stylePack.palette.accent;
    drawRoundedRect(ctx, padX + innerPad, cardY + innerPad, barW, cardH - innerPad * 2, barW / 2);
    ctx.fill();

    const textX = padX + innerPad + barW + Math.round(width * 0.032);
    const textMaxW = cardW - innerPad * 2 - barW - Math.round(width * 0.032);

    const headingSize = Math.round(Math.min(width, height) * 0.044);
    ctx.font = `800 ${headingSize}px ${FONT_STACK}`;
    ctx.fillStyle = stylePack.palette.accent;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(input.heading.trim() || `要点 0${input.pageIndex + 1}`, textX, cardY + innerPad);

    const bodySize = Math.round(Math.min(width, height) * 0.042);
    ctx.font = `600 ${bodySize}px ${FONT_STACK}`;
    ctx.fillStyle = "#ffffff";
    const cleanCaption = input.caption.replace(/[【】]/g, "").trim();
    const lines = wrapChineseLines(ctx, cleanCaption, textMaxW, 3);
    let cy = cardY + innerPad + Math.round(headingSize * 1.48);
    const lh = Math.round(bodySize * 1.38);
    for (const line of lines) {
      ctx.fillText(line, textX, cy);
      cy += lh;
    }
  }

  const dataUrl = canvas.toDataURL("image/png");
  let savedPath: string | null = null;
  if (inTauri) {
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((value) => (value ? resolve(value) : reject(new Error("内页卡片导出失败"))), "image/png"),
    );
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const info = await getAppInfo();
    const root = info?.dataDir ?? "云章";
    const safeName = input.fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
    const target = `${root}\\videos\\${safeName}`;
    await writeBytes(target, bytes);
    savedPath = target;
  }

  return { dataUrl, savedPath };
}

export interface FullDeckSlideItem {
  index: number;
  label: string;
  dataUrl: string;
  savedPath: string | null;
}

/**
 * 一键合成全套图文卡片：第 1 张高点击大字封面 + 第 2–N 张统一风格内页卡。
 */
export async function composeFullCardDeck(input: {
  width: number;
  height: number;
  coverTitle: string;
  coverSubtitle: string;
  coverBadge: string;
  stylePack: CreatorStylePack;
  cleanImageOnly?: boolean;
  platformId: string;
  shots: Array<{
    heading: string;
    caption: string;
    imagePath?: string | null;
  }>;
}): Promise<FullDeckSlideItem[]> {
  const stamp = Date.now();
  const total = input.shots.length;
  const results: FullDeckSlideItem[] = [];

  for (let i = 0; i < total; i += 1) {
    const shot = input.shots[i];
    if (i === 0 && !input.cleanImageOnly) {
      const cover = await composeCoverCard({
        backgroundPath: shot.imagePath,
        width: input.width,
        height: input.height,
        title: input.coverTitle,
        subtitle: input.coverSubtitle,
        badge: input.coverBadge,
        pageLabel: `01 / ${String(total).padStart(2, "0")}`,
        stylePack: input.stylePack,
        fileName: `deck-${input.platformId}-${stamp}-01-cover.png`,
      });
      results.push({
        index: 0,
        label: "01 封面卡",
        dataUrl: cover.dataUrl,
        savedPath: cover.savedPath,
      });
    } else {
      const slide = await composeCarouselSlide({
        backgroundPath: shot.imagePath,
        width: input.width,
        height: input.height,
        heading: shot.heading,
        caption: shot.caption,
        pageIndex: i,
        totalPages: total,
        stylePack: input.stylePack,
        cleanImageOnly: input.cleanImageOnly,
        fileName: `deck-${input.platformId}-${stamp}-${String(i + 1).padStart(2, "0")}.png`,
      });
      results.push({
        index: i,
        label: `${String(i + 1).padStart(2, "0")} ${shot.heading || "内页"}`,
        dataUrl: slide.dataUrl,
        savedPath: slide.savedPath,
      });
    }
  }

  return results;
}

