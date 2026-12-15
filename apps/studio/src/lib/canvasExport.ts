/**
 * 画布导出 PNG（借鉴 infinite-canvas 的 canvas-export）。
 *
 * 不用 html2canvas：节点结构简单，直接用 Canvas2D 按世界坐标重绘一遍，
 * 输出可控（背景、连线、标题栏、正文、图片），也不引额外依赖。
 *
 * 注意：图片走 assetUrl（Tauri 里是 convertFileSrc，浏览器里是原始路径），
 * 加载失败时画占位框而不是让整张导出失败。
 */
import { assetUrl } from "./api";
import type { CanvasBoard, CanvasNode } from "./canvasTypes";

const PADDING = 40;
const TITLE_H = 28;
const FONT = '"PingFang SC", "Microsoft YaHei", sans-serif';

const COLOR_BG = "#f8faf6";
const COLOR_NODE = "#f4f7f3";
const COLOR_TITLE = "#e8ede4";
const COLOR_LINE = "#d2d8d0";
const COLOR_FG = "#333038";
const COLOR_MUTED = "#726e76";

const ACCENTS: Record<string, string> = {
  brand: "#e87a8a",
  blue: "#6b8afd",
  green: "#7aa87a",
  amber: "#d9a441",
  violet: "#9b7ad4",
};

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    if (/^(https?:|asset:)/i.test(src)) {
      img.crossOrigin = "anonymous";
    }
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  const lines: string[] = [];
  for (const raw of text.split("\n")) {
    let cur = "";
    for (const ch of raw) {
      const next = cur + ch;
      if (ctx.measureText(next).width > maxWidth && cur) {
        lines.push(cur);
        cur = ch;
      } else {
        cur = next;
      }
    }
    lines.push(cur);
  }
  return lines;
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export type ExportResult = { blob: Blob; width: number; height: number };

/** 把整块画布渲染成 PNG。返回 Blob 与像素尺寸。 */
export async function boardToPng(board: CanvasBoard, scale = 1): Promise<ExportResult> {
  const nodes = board.nodes;
  const minX = nodes.length ? Math.min(...nodes.map((n) => n.x)) : 0;
  const minY = nodes.length ? Math.min(...nodes.map((n) => n.y)) : 0;
  const maxX = nodes.length ? Math.max(...nodes.map((n) => n.x + n.width)) : 400;
  const maxY = nodes.length ? Math.max(...nodes.map((n) => n.y + n.height)) : 300;
  const w = Math.max(200, maxX - minX + PADDING * 2);
  const h = Math.max(150, maxY - minY + PADDING * 2);

  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法创建 2D 画布");
  ctx.scale(scale, scale);
  // 世界坐标 → 画布坐标（平移掉 bbox 原点）
  const ox = PADDING - minX;
  const oy = PADDING - minY;

  ctx.fillStyle = COLOR_BG;
  ctx.fillRect(0, 0, w, h);

  const byId = new Map(nodes.map((n) => [n.id, n]));

  // 连线
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = COLOR_MUTED;
  for (const e of board.edges) {
    const from = byId.get(e.from);
    const to = byId.get(e.to);
    if (!from || !to) continue;
    const sx = from.x + from.width + ox;
    const sy = from.y + from.height / 2 + oy;
    const ex = to.x + ox;
    const ey = to.y + to.height / 2 + oy;
    const curvature = Math.max(Math.abs(ex - sx) * 0.5, 40);
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.bezierCurveTo(sx + curvature, sy, ex - curvature, ey, ex, ey);
    ctx.stroke();
    if (e.label) {
      ctx.font = `10px ${FONT}`;
      const tw = ctx.measureText(e.label).width;
      const mx = (sx + ex) / 2;
      const my = (sy + ey) / 2;
      ctx.fillStyle = COLOR_NODE;
      ctx.fillRect(mx - tw / 2 - 3, my - 7, tw + 6, 14);
      ctx.strokeStyle = COLOR_LINE;
      ctx.lineWidth = 1;
      ctx.strokeRect(mx - tw / 2 - 3, my - 7, tw + 6, 14);
      ctx.fillStyle = COLOR_FG;
      ctx.fillText(e.label, mx - tw / 2, my + 3);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = COLOR_MUTED;
    }
  }

  // 节点（按数组顺序绘制，group 在前）
  const images = new Map<string, HTMLImageElement | null>();
  for (const n of nodes) {
    if (n.kind === "image" && n.content) {
      images.set(n.id, await loadImage(assetUrl(n.content)));
    }
  }

  const sorted = [...nodes].sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));
  for (const n of sorted) {
    drawNode(ctx, n, ox, oy, images.get(n.id) ?? null);
  }

  const blob: Blob = await new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("toBlob 失败"))), "image/png");
  });
  return { blob, width: canvas.width, height: canvas.height };
}

/**
 * Step 4：将单个画板（group）合成为无节点边框的高清成品 PNG。
 * 按 zIndex 从低到高依次绘制底图与可编辑文字层。
 */
export async function groupToPng(
  board: CanvasBoard,
  groupId: string,
  scale = 2,
  resolveUrl: (path: string) => string = assetUrl,
): Promise<ExportResult> {
  const group = board.nodes.find((n) => n.id === groupId && n.kind === "group");
  if (!group) throw new Error("未找到对应画板分组");

  const children = board.nodes
    .filter((n) => n.parentId === groupId)
    .sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));

  const w = Math.max(100, Math.round(group.width));
  const h = Math.max(100, Math.round(group.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法创建 2D 画布");
  ctx.scale(scale, scale);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);

  const ox = -group.x;
  const oy = -group.y;

  for (const n of children) {
    const x = n.x + ox;
    const y = n.y + oy;
    if (n.kind === "image" && n.content) {
      const img = await loadImage(resolveUrl(n.content));
      if (img) ctx.drawImage(img, x, y, n.width, n.height);
    } else if (n.kind === "text" && n.content) {
      const style = n.textStyle;
      if (style?.background) {
        ctx.fillStyle = style.background;
        roundRect(ctx, x, y, n.width, n.height, 8);
        ctx.fill();
      }
      const fontSize = style?.fontSize ?? 24;
      const weight = style?.fontWeight ?? "600";
      ctx.font = `${weight} ${fontSize}px ${style?.fontFamily ?? FONT}`;
      ctx.fillStyle = style?.color ?? COLOR_FG;
      ctx.textAlign = style?.align ?? "left";
      const lines = wrapText(ctx, n.content, Math.max(40, n.width - 16));
      const lineHeight = Math.round(fontSize * 1.35);
      const tx =
        ctx.textAlign === "center"
          ? x + n.width / 2
          : ctx.textAlign === "right"
            ? x + n.width - 8
            : x + 8;
      let ty = y + fontSize + 6;
      for (const line of lines) {
        ctx.fillText(line, tx, ty);
        ty += lineHeight;
      }
      ctx.textAlign = "left";
    }
  }

  const blob: Blob = await new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("toBlob 失败"))), "image/png");
  });
  return { blob, width: canvas.width, height: canvas.height };
}

function drawNode(
  ctx: CanvasRenderingContext2D,
  n: CanvasNode,
  ox: number,
  oy: number,
  img: HTMLImageElement | null,
) {
  const x = n.x + ox;
  const y = n.y + oy;
  const accent = n.color ? ACCENTS[n.color] : undefined;
  const isGroup = n.kind === "group";

  ctx.save();
  roundRect(ctx, x, y, n.width, n.height, 6);
  ctx.fillStyle = isGroup ? "rgba(232,122,138,0.06)" : COLOR_NODE;
  ctx.fill();
  ctx.strokeStyle = accent ?? COLOR_LINE;
  ctx.lineWidth = isGroup ? 1.5 : 1;
  if (isGroup) ctx.setLineDash([5, 4]);
  ctx.stroke();
  ctx.setLineDash([]);

  // 标题栏
  if (!isGroup) {
    ctx.save();
    roundRect(ctx, x, y, n.width, TITLE_H, 6);
    ctx.clip();
    ctx.fillStyle = COLOR_TITLE;
    ctx.fillRect(x, y, n.width, TITLE_H);
    if (accent) {
      ctx.fillStyle = accent;
      ctx.fillRect(x, y, n.width, 2);
    }
    ctx.restore();
    ctx.fillStyle = COLOR_FG;
    ctx.font = `12px ${FONT}`;
    ctx.textBaseline = "middle";
    const title = n.title.length > 26 ? `${n.title.slice(0, 26)}…` : n.title;
    ctx.fillText(title, x + 8, y + TITLE_H / 2);
    ctx.fillStyle = COLOR_MUTED;
    ctx.font = `9px ${FONT}`;
    ctx.fillText(n.kind, x + n.width - 8 - ctx.measureText(n.kind).width, y + TITLE_H / 2);
    // 分隔线
    ctx.strokeStyle = COLOR_LINE;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, y + TITLE_H);
    ctx.lineTo(x + n.width, y + TITLE_H);
    ctx.stroke();
  }

  // 内容
  const cx = x + 8;
  const cy = y + (isGroup ? 8 : TITLE_H + 8);
  const cw = n.width - 16;
  const ch = n.height - (isGroup ? 16 : TITLE_H + 16);

  if (isGroup) {
    ctx.fillStyle = COLOR_MUTED;
    ctx.font = `11px ${FONT}`;
    ctx.textBaseline = "bottom";
    ctx.fillText("分组容器", cx, y + n.height - 8);
  } else if (n.kind === "image" && img) {
    const ratio = Math.min(cw / img.width, ch / img.height);
    const dw = img.width * ratio;
    const dh = img.height * ratio;
    ctx.drawImage(img, cx + (cw - dw) / 2, cy + (ch - dh) / 2, dw, dh);
  } else if (n.kind === "image") {
    ctx.strokeStyle = COLOR_LINE;
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(cx, cy, cw, ch);
    ctx.setLineDash([]);
    ctx.fillStyle = COLOR_MUTED;
    ctx.font = `10px ${FONT}`;
    ctx.textBaseline = "middle";
    ctx.fillText("图片未加载", cx + 6, cy + ch / 2);
  } else {
    ctx.fillStyle = COLOR_FG;
    ctx.font = `11px ${FONT}`;
    ctx.textBaseline = "top";
    const body = (n.content || "").slice(0, 600);
    const lines = wrapText(ctx, body, cw);
    const lineH = 15;
    const maxLines = Math.max(1, Math.floor(ch / lineH));
    lines.slice(0, maxLines).forEach((line, i) => ctx.fillText(line, cx, cy + i * lineH));
  }
  ctx.restore();
}

