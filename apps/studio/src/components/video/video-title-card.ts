/**
 * 片头 / 片尾卡模板：用浏览器 Canvas 画一张标题图，落进 `<dataDir>/videos/`。
 *
 * 为什么不用 ffmpeg drawtext：中文文本在 filtergraph 里的转义（引号、冒号、逗号、路径）
 * 非常容易炸，而且 drawtext 依赖字体文件路径；前端 Canvas 直接画好 PNG，
 * 后端只当普通图片合成，稳且可预览。
 *
 * 版式（template）与主色（accent）都可改；尺寸跟着输出分辨率走，所以同一套版式
 * 在 16:9 / 9:16 / 1:1 下都不会溢出（字号与留白都按宽度比例算）。
 */
import { getAppInfo, writeBytes } from "../../lib/api";

const FONT_STACK = '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif';

export type TitleCardTemplate = "graphite" | "band" | "frame";

export const TITLE_CARD_TEMPLATES: { value: TitleCardTemplate; label: string; hint: string }[] = [
  { value: "graphite", label: "石墨网格", hint: "深底细网格 + 居中标题 + 短横线" },
  { value: "band", label: "侧色带", hint: "左侧竖向色带 + 左对齐标题" },
  { value: "frame", label: "细边框", hint: "居中标题 + 细边框与四角角标" },
];

export const TITLE_CARD_ACCENTS: { value: string; label: string }[] = [
  { value: "#e8734a", label: "朱橙" },
  { value: "#d9c27a", label: "米金" },
  { value: "#4aa8e8", label: "青蓝" },
  { value: "#3fae9a", label: "青绿" },
];

export const DEFAULT_TITLE_ACCENT = "#e8734a";

const BACKGROUND = "#15191d";
const FOREGROUND = "#f2efe8";

function accentOf(value?: string): string {
  return TITLE_CARD_ACCENTS.some((item) => item.value === value) ? (value as string) : DEFAULT_TITLE_ACCENT;
}

function wrapLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const chars = Array.from(text);
  const lines: string[] = [];
  let line = "";
  for (const char of chars) {
    const next = line + char;
    if (line && ctx.measureText(next).width > maxWidth) {
      lines.push(line);
      line = char;
      if (lines.length === maxLines) break;
    } else {
      line = next;
    }
  }
  if (line && lines.length < maxLines) lines.push(line);
  return lines;
}

/** 石墨网格底：现款片头卡的语言，深底 + 极淡细线。 */
function paintGrid(ctx: CanvasRenderingContext2D, width: number, height: number) {
  ctx.strokeStyle = "rgba(230, 227, 220, 0.06)";
  ctx.lineWidth = Math.max(1, width / 1600);
  const step = Math.round(width / 18);
  for (let x = step; x < width; x += step) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }
  for (let y = step; y < height; y += step) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }
}

function drawGraphite(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  title: string,
  subtitle: string,
  accent: string,
) {
  paintGrid(ctx, width, height);
  const titleSize = Math.round(width * 0.058);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `600 ${titleSize}px ${FONT_STACK}`;
  ctx.fillStyle = FOREGROUND;
  const titleLines = wrapLines(ctx, title || "云章", width * 0.78, 3);
  const lineHeight = titleSize * 1.35;
  const block = titleLines.length * lineHeight + (subtitle ? titleSize * 1.1 : 0);
  let cursor = height / 2 - block / 2 + lineHeight / 2;

  ctx.fillStyle = accent;
  const accentWidth = Math.round(width * 0.05);
  ctx.fillRect(width / 2 - accentWidth / 2, cursor - lineHeight * 0.72, accentWidth, Math.max(2, width / 500));
  for (const line of titleLines) {
    ctx.fillText(line, width / 2, cursor);
    cursor += lineHeight;
  }
  if (subtitle) {
    const subtitleSize = Math.round(width * 0.022);
    ctx.font = `400 ${subtitleSize}px ${FONT_STACK}`;
    ctx.fillStyle = "rgba(242, 239, 232, 0.62)";
    ctx.fillText(subtitle, width / 2, cursor + titleSize * 0.15);
  }
}

function drawBand(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  title: string,
  subtitle: string,
  accent: string,
) {
  // 左侧竖向色带：整张卡的重心靠左，适合「标题 + 副标题」两行以内
  const bandX = Math.round(width * 0.07);
  const bandWidth = Math.max(3, Math.round(width * 0.012));
  const bandTop = Math.round(height * 0.18);
  const bandHeight = Math.round(height * 0.64);
  ctx.fillStyle = accent;
  ctx.fillRect(bandX, bandTop, bandWidth, bandHeight);
  ctx.fillStyle = "rgba(230, 227, 220, 0.10)";
  ctx.fillRect(bandX + bandWidth + Math.round(width * 0.012), bandTop, Math.max(1, width / 1400), bandHeight);

  const textLeft = bandX + bandWidth + Math.round(width * 0.05);
  const maxWidth = width - textLeft - Math.round(width * 0.08);
  const titleSize = Math.round(width * 0.06);
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.font = `600 ${titleSize}px ${FONT_STACK}`;
  ctx.fillStyle = FOREGROUND;
  const titleLines = wrapLines(ctx, title || "云章", maxWidth, 3);
  const lineHeight = titleSize * 1.32;
  const block = titleLines.length * lineHeight + (subtitle ? titleSize * 1.05 : 0);
  let cursor = height / 2 - block / 2 + lineHeight / 2;
  for (const line of titleLines) {
    ctx.fillText(line, textLeft, cursor);
    cursor += lineHeight;
  }
  if (subtitle) {
    const subtitleSize = Math.round(width * 0.022);
    ctx.font = `400 ${subtitleSize}px ${FONT_STACK}`;
    ctx.fillStyle = "rgba(242, 239, 232, 0.62)";
    ctx.fillText(subtitle, textLeft, cursor + titleSize * 0.12);
  }
}

function drawFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  title: string,
  subtitle: string,
  accent: string,
) {
  const inset = Math.round(width * 0.055);
  const lineWidth = Math.max(1, width / 900);
  ctx.strokeStyle = accent;
  ctx.globalAlpha = 0.55;
  ctx.lineWidth = lineWidth;
  ctx.strokeRect(inset, inset, width - inset * 2, height - inset * 2);
  ctx.globalAlpha = 1;

  // 四角加粗角标，让细边框不至于太素
  const tick = Math.round(width * 0.035);
  ctx.lineWidth = Math.max(2, width / 420);
  const corners: [number, number, number, number][] = [
    [inset, inset, tick, 0],
    [inset, inset, 0, tick],
    [width - inset, inset, -tick, 0],
    [width - inset, inset, 0, tick],
    [inset, height - inset, tick, 0],
    [inset, height - inset, 0, -tick],
    [width - inset, height - inset, -tick, 0],
    [width - inset, height - inset, 0, -tick],
  ];
  for (const [x, y, dx, dy] of corners) {
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + dx, y + dy);
    ctx.stroke();
  }

  const titleSize = Math.round(width * 0.055);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `600 ${titleSize}px ${FONT_STACK}`;
  ctx.fillStyle = FOREGROUND;
  const titleLines = wrapLines(ctx, title || "云章", width * 0.7, 3);
  const lineHeight = titleSize * 1.35;
  const block = titleLines.length * lineHeight + (subtitle ? titleSize * 1.05 : 0);
  let cursor = height / 2 - block / 2 + lineHeight / 2;
  for (const line of titleLines) {
    ctx.fillText(line, width / 2, cursor);
    cursor += lineHeight;
  }
  if (subtitle) {
    const subtitleSize = Math.round(width * 0.022);
    ctx.font = `400 ${subtitleSize}px ${FONT_STACK}`;
    ctx.fillStyle = accent;
    ctx.globalAlpha = 0.85;
    ctx.fillText(subtitle, width / 2, cursor + titleSize * 0.12);
    ctx.globalAlpha = 1;
  }
}

export interface TitleCardInput {
  width: number;
  height: number;
  title: string;
  subtitle?: string;
  template?: TitleCardTemplate;
  /** 主色，取 `TITLE_CARD_ACCENTS` 里的值；不认识的值回落到朱橙 */
  accent?: string;
  /** 落盘文件名；片头 / 片尾各一份，避免互相覆盖 */
  fileName?: string;
}

/** 画一张片头 / 片尾卡并落盘，返回绝对路径（后端当普通图片合成）。 */
export async function renderTitleCard(input: TitleCardInput): Promise<string> {
  const { width, height } = input;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法创建片头画布");

  ctx.fillStyle = BACKGROUND;
  ctx.fillRect(0, 0, width, height);

  const title = input.title.trim().slice(0, 60);
  const subtitle = (input.subtitle ?? "").trim().slice(0, 80);
  const accent = accentOf(input.accent);
  switch (input.template) {
    case "band":
      drawBand(ctx, width, height, title, subtitle, accent);
      break;
    case "frame":
      drawFrame(ctx, width, height, title, subtitle, accent);
      break;
    default:
      drawGraphite(ctx, width, height, title, subtitle, accent);
  }

  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((value) => (value ? resolve(value) : reject(new Error("片头图导出失败"))), "image/png"),
  );
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const info = await getAppInfo();
  const root = info?.dataDir ?? "云章";
  const path = `${root}\\videos\\${input.fileName ?? "title-card.png"}`;
  await writeBytes(path, bytes);
  return path;
}
