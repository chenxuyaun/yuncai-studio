/**
 * 微信公众号 21:9 头条主图 + 1:1 分享方图 配套双封面渲染器 + 小红书正文合规检查。
 * 视觉规范严格对齐 Editorial Magazine × Swiss International（guizang-social-card-skill）：
 * - 21:9 (1175×500)：完整大标题 + 副标题 + 封面视觉图，杂志报头质感；
 * - 1:1 (900×900)：提炼 ≤12 字大号居中短标题 + 刊头/署名锚点，手机信息流一眼清晰。
 */
import { getAppInfo, writeBytes } from "../../lib/api";
import { inTauri } from "../../lib/api-base";
import { saiosAssetUrl } from "../../saios/saios-api";
import { BUILTIN_COMPLIANCE_RULES } from "../creator-flow/compliance-checker";
import { getEditorialTheme, type EditorialDeck } from "./editorial-types";

export interface PostComplianceHit {
  word: string;
  suggestion: string;
  reason: string;
  field: "title" | "body" | "tags";
}

export function scanEditorialPostCompliance(deck: Pick<EditorialDeck, "postTitle" | "postBody" | "postTags">): PostComplianceHit[] {
  const hits: PostComplianceHit[] = [];
  const seen = new Set<string>();
  const check = (text: string, field: PostComplianceHit["field"]) => {
    for (const rule of BUILTIN_COMPLIANCE_RULES) {
      if (text.includes(rule.word)) {
        const key = `${field}:${rule.word}`;
        if (!seen.has(key)) {
          seen.add(key);
          hits.push({
            word: rule.word,
            suggestion: rule.suggestion,
            reason: rule.reason,
            field,
          });
        }
      }
    }
  };
  check(deck.postTitle || "", "title");
  check(deck.postBody || "", "body");
  check((deck.postTags || []).join(" "), "tags");
  return hits;
}

export function fixEditorialPostCompliance<T extends Pick<EditorialDeck, "postTitle" | "postBody" | "postTags">>(
  deck: T,
): T {
  const replaceAll = (text: string): string => {
    let out = text;
    for (const rule of BUILTIN_COMPLIANCE_RULES) {
      if (out.includes(rule.word)) {
        out = out.split(rule.word).join(rule.suggestion);
      }
    }
    return out;
  };
  return {
    ...deck,
    postTitle: replaceAll(deck.postTitle || ""),
    postBody: replaceAll(deck.postBody || ""),
    postTags: (deck.postTags || []).map((t) => replaceAll(t)),
  };
}

/**
 * 从长标题提炼适合 1:1 公众号方形小图的大字短标题（≤12 字，手机信息流一眼看清）。
 */
export function deriveWechatShortTitle(longTitle: string): string {
  const clean = String(longTitle || "")
    .replace(/[「」『』《》【】""'']/g, "")
    .trim();
  if (!clean) return "专题观察";
  const segments = clean
    .split(/[\n：:，,。！？!?｜|—–-]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
  if (segments.length === 0) return clean.slice(0, 12);
  // 优先挑 4–12 字之间信息量最饱满的片段
  const ideal = segments.find((s) => s.length >= 4 && s.length <= 12);
  if (ideal) return ideal;
  const first = segments[0];
  return first.length <= 12 ? first : first.slice(0, 12);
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

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxW: number, maxLines: number): string[] {
  const paras = String(text || "").split("\n");
  const out: string[] = [];
  for (const para of paras) {
    let cur = "";
    for (const ch of Array.from(para.trim())) {
      const next = cur + ch;
      if (cur && ctx.measureText(next).width > maxW) {
        out.push(cur);
        cur = ch;
        if (out.length >= maxLines) return out;
      } else {
        cur = next;
      }
    }
    if (cur) {
      out.push(cur);
      if (out.length >= maxLines) return out;
    }
  }
  return out;
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
  const dw = img.naturalWidth * scale;
  const dh = img.naturalHeight * scale;
  ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
  ctx.restore();
}

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const b64 = dataUrl.split(",")[1] ?? "";
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export interface WechatCoverPairResult {
  wideDataUrl: string;   // 1175×500 (2.35:1)
  squareDataUrl: string; // 900×900 (1:1)
  shortTitle: string;
}

export async function renderWechatCoverPair(input: {
  deck: EditorialDeck;
  shortTitleOverride?: string;
}): Promise<WechatCoverPairResult> {
  const { deck } = input;
  const theme = getEditorialTheme(deck.themeId);
  const isSwiss = theme.mode === "swiss";
  const displayFont = isSwiss
    ? '"Microsoft YaHei", "PingFang SC", sans-serif'
    : '"STSong", "SimSun", "Noto Serif SC", Georgia, serif';
  const bodyFont = '"Microsoft YaHei", "PingFang SC", sans-serif';
  const monoFont = 'Consolas, "SF Mono", monospace';

  const coverPage = deck.pages[0];
  const fullTitle = (coverPage?.title || deck.postTitle || deck.topic).trim();
  const subtitle = (coverPage?.subtitle || "").trim();
  const shortTitle = (input.shortTitleOverride?.trim() || deriveWechatShortTitle(fullTitle)).slice(0, 14);
  const kicker = (coverPage?.kicker || deck.issueLabel || "VOL.01 · 专题观察").toUpperCase();
  const author = deck.authorMark || "@云章编辑部";

  let heroImg: HTMLImageElement | null = null;
  const imgPath = coverPage?.imagePath || deck.pages.find((p) => p.imagePath)?.imagePath;
  if (imgPath) {
    const url = saiosAssetUrl(imgPath);
    if (url) heroImg = await loadImage(url);
  }

  // ── 1. 21:9 头条主封面（1175 × 500） ──
  const W = 1175;
  const H = 500;
  const cWide = document.createElement("canvas");
  cWide.width = W;
  cWide.height = H;
  const ctx = cWide.getContext("2d");
  if (!ctx) throw new Error("无法创建公众号主封面画布");

  ctx.fillStyle = theme.paper;
  ctx.fillRect(0, 0, W, H);

  const leftW = heroImg ? 690 : W - 128;
  // 顶部刊头线
  ctx.fillStyle = theme.accent;
  ctx.fillRect(64, 48, 12, 12);
  ctx.font = `600 18px ${monoFont}`;
  ctx.fillStyle = theme.muted;
  ctx.textBaseline = "top";
  ctx.fillText(kicker.slice(0, 28), 88, 45);

  ctx.strokeStyle = theme.line;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(64, 82);
  ctx.lineTo(64 + leftW, 82);
  ctx.stroke();

  // 大标题
  ctx.font = `700 ${heroImg ? 56 : 64}px ${displayFont}`;
  ctx.fillStyle = theme.ink;
  const tLines = wrapLines(ctx, fullTitle, leftW - 12, 2);
  let y = 122;
  for (const line of tLines) {
    ctx.fillText(line, 64, y);
    y += heroImg ? 74 : 84;
  }
  ctx.fillStyle = theme.accent;
  ctx.fillRect(64, y + 8, 86, 5);

  if (subtitle) {
    ctx.font = `400 24px ${bodyFont}`;
    ctx.fillStyle = theme.muted;
    const sLines = wrapLines(ctx, subtitle, leftW - 16, 2);
    sLines.forEach((l, li) => ctx.fillText(l, 64, y + 36 + li * 36));
  }

  // 底部署名
  ctx.strokeStyle = theme.line;
  ctx.beginPath();
  ctx.moveTo(64, H - 68);
  ctx.lineTo(64 + leftW, H - 68);
  ctx.stroke();
  ctx.font = `600 18px ${monoFont}`;
  ctx.fillStyle = theme.muted;
  ctx.fillText(author, 64, H - 48);
  ctx.fillText("2.35 : 1 EDITORIAL", 64 + leftW - 196, H - 48);

  // 右侧视觉图框（如封面已有 Handraw / 实拍图）
  if (heroImg) {
    const rx = 790;
    const ry = 44;
    const rw = W - rx - 48;
    const rh = H - 88;
    drawCoverImage(ctx, heroImg, rx, ry, rw, rh);
    ctx.strokeStyle = theme.line;
    ctx.lineWidth = 2;
    ctx.strokeRect(rx, ry, rw, rh);
  }

  const wideDataUrl = cWide.toDataURL("image/png");

  // ── 2. 1:1 分享方形封面（900 × 900，纯大字居中排版，极高辨识度） ──
  const S = 900;
  const cSq = document.createElement("canvas");
  cSq.width = S;
  cSq.height = S;
  const sctx = cSq.getContext("2d");
  if (!sctx) throw new Error("无法创建公众号方图画布");

  sctx.fillStyle = theme.paper;
  sctx.fillRect(0, 0, S, S);

  // 顶部刊头线
  sctx.fillStyle = theme.accent;
  sctx.fillRect(72, 68, 16, 16);
  sctx.font = `600 22px ${monoFont}`;
  sctx.fillStyle = theme.muted;
  sctx.textBaseline = "top";
  sctx.fillText(kicker.slice(0, 22), 102, 64);

  sctx.strokeStyle = theme.line;
  sctx.lineWidth = 2;
  sctx.beginPath();
  sctx.moveTo(72, 114);
  sctx.lineTo(S - 72, 114);
  sctx.stroke();

  // 中央超大短标题（2 行内居中，手机小图一目了然）
  const fontSize = shortTitle.length <= 6 ? 116 : shortTitle.length <= 10 ? 96 : 82;
  sctx.font = `700 ${fontSize}px ${displayFont}`;
  sctx.fillStyle = theme.ink;
  const sqLines = wrapLines(sctx, shortTitle, S - 160, 2);
  const lineH = Math.round(fontSize * 1.28);
  const totalTextH = sqLines.length * lineH;
  const startY = Math.round((S - totalTextH) / 2) - 18;
  sqLines.forEach((line, i) => {
    const lw = sctx.measureText(line).width;
    sctx.fillText(line, (S - lw) / 2, startY + i * lineH);
  });

  // 中央短强调线
  sctx.fillStyle = theme.accent;
  sctx.fillRect((S - 110) / 2, startY + totalTextH + 24, 110, 6);

  // 底部署名线
  sctx.strokeStyle = theme.line;
  sctx.beginPath();
  sctx.moveTo(72, S - 110);
  sctx.lineTo(S - 72, S - 110);
  sctx.stroke();
  sctx.font = `600 22px ${monoFont}`;
  sctx.fillStyle = theme.muted;
  const aw = sctx.measureText(author).width;
  sctx.fillText(author, (S - aw) / 2, S - 78);

  const squareDataUrl = cSq.toDataURL("image/png");
  return { wideDataUrl, squareDataUrl, shortTitle };
}

export async function exportWechatCoverPairToPngs(input: {
  deck: EditorialDeck;
  shortTitleOverride?: string;
}): Promise<{ folderPath: string | null; filePaths: string[]; preview: WechatCoverPairResult }> {
  const preview = await renderWechatCoverPair(input);
  const slug =
    input.deck.topic
      .replace(/[\\/:*?"<>|\s]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 24) || `wechat-${Date.now()}`;
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");

  if (inTauri) {
    const info = await getAppInfo();
    const root = info?.dataDir ?? "云章";
    const folderPath = `${root}\\cards\\${stamp}-${slug}`;
    const widePath = `${folderPath}\\wechat-21x9-cover.png`;
    const sqPath = `${folderPath}\\wechat-1x1-cover.png`;
    await writeBytes(widePath, dataUrlToBytes(preview.wideDataUrl));
    await writeBytes(sqPath, dataUrlToBytes(preview.squareDataUrl));
    return { folderPath, filePaths: [widePath, sqPath], preview };
  }

  for (const [name, url] of [
    ["wechat-21x9-cover.png", preview.wideDataUrl],
    ["wechat-1x1-cover.png", preview.squareDataUrl],
  ] as const) {
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
  }
  return { folderPath: null, filePaths: ["wechat-21x9-cover.png", "wechat-1x1-cover.png"], preview };
}
