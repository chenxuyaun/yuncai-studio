/**
 * 片头卡：用浏览器 Canvas 画一张标题图，落进 `<dataDir>/videos/title-card.png`。
 *
 * 为什么不用 ffmpeg drawtext：中文文本在 filtergraph 里的转义（引号、冒号、逗号、路径）
 * 非常容易炸，而且 drawtext 依赖字体文件路径；前端 Canvas 直接画好 PNG，
 * 后端只当普通图片合成，稳且可预览。
 */
import { getAppInfo, writeBytes } from "./api";

const FONT_STACK = '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif';

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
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

export async function writeTitleCard(input: {
  width: number;
  height: number;
  title: string;
  subtitle?: string;
  /** 落盘文件名；片头/片尾各一份，避免互相覆盖 */
  fileName?: string;
}): Promise<string> {
  const { width, height } = input;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法创建片头画布");

  // 石墨底 + 细网格，和云章的制图语言一致
  ctx.fillStyle = "#15191d";
  ctx.fillRect(0, 0, width, height);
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

  const titleText = input.title.trim().slice(0, 60);
  const subtitleText = (input.subtitle ?? "").trim().slice(0, 80);
  const titleSize = Math.round(width * 0.058);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `600 ${titleSize}px ${FONT_STACK}`;
  ctx.fillStyle = "#f2efe8";
  const titleLines = wrapLines(ctx, titleText || "云章", width * 0.78, 3);
  const titleLineHeight = titleSize * 1.35;
  const blockHeight = titleLines.length * titleLineHeight + (subtitleText ? titleSize * 1.1 : 0);
  let cursor = height / 2 - blockHeight / 2 + titleLineHeight / 2;

  // 朱橙短横线
  ctx.fillStyle = "#e8734a";
  const accentWidth = Math.round(width * 0.05);
  ctx.fillRect(width / 2 - accentWidth / 2, cursor - titleLineHeight * 0.72, accentWidth, Math.max(2, width / 500));

  for (const line of titleLines) {
    ctx.fillText(line, width / 2, cursor);
    cursor += titleLineHeight;
  }

  if (subtitleText) {
    const subtitleSize = Math.round(width * 0.022);
    ctx.font = `400 ${subtitleSize}px ${FONT_STACK}`;
    ctx.fillStyle = "rgba(242, 239, 232, 0.62)";
    ctx.fillText(subtitleText, width / 2, cursor + titleSize * 0.15);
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
