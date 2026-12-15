import { z } from "zod";
import { parseAiJson, saiosAssetUrl, saiosRpc } from "../../saios-api";

export type NewspicTemplateId =
  | "handraw-sketch"
  | "editorial-warm"
  | "cinnabar-impact"
  | "checklist-clean"
  | "midnight-tech"
  | "notebook-story";

export type NewspicRatioId = "3:4" | "1:1" | "4:3" | "16:9";

export interface NewspicTemplateMeta {
  id: NewspicTemplateId;
  name: string;
  desc: string;
  bg: string;
  surface: string;
  ink: string;
  muted: string;
  accent: string;
  border: string;
  dark?: boolean;
  handDrawn?: boolean;
}

export const NEWSPIC_TEMPLATES: NewspicTemplateMeta[] = [
  {
    id: "handraw-sketch",
    name: "手绘手账 · 涂鸦便签",
    desc: "手绘墨线框、和纸胶带、荧光笔批注与点阵手账纸感",
    bg: "#f4ecdc",
    surface: "#fffdf6",
    ink: "#231f20",
    muted: "#635a50",
    accent: "#c94a38",
    border: "#3b332c",
    handDrawn: true,
  },
  {
    id: "editorial-warm",
    name: "暖纸墨蓝 · 商业评析",
    desc: "适合商业判断、深度长评、行业观察",
    bg: "#f7f2e7",
    surface: "#fffdf8",
    ink: "#1c2742",
    muted: "#5b6478",
    accent: "#b84a39",
    border: "#dfd4bf",
  },
  {
    id: "cinnabar-impact",
    name: "朱砂冲击 · 热点锐评",
    desc: "适合热点拆解、反常识观点、态度发声",
    bg: "#fbf7f2",
    surface: "#ffffff",
    ink: "#1f1a17",
    muted: "#6b5e55",
    accent: "#c23b2b",
    border: "#ead7ce",
  },
  {
    id: "checklist-clean",
    name: "极简清单 · 干货划重点",
    desc: "适合方法论、步骤清单、工具教程",
    bg: "#f8fafc",
    surface: "#ffffff",
    ink: "#0f172a",
    muted: "#475569",
    accent: "#15803d",
    border: "#dbe4ee",
  },
  {
    id: "midnight-tech",
    name: "极夜靛蓝 · AI 硬核",
    desc: "适合 AI 产品、前沿架构、数据评测",
    bg: "#0f172a",
    surface: "#17233c",
    ink: "#f1f5f9",
    muted: "#94a3b8",
    accent: "#38bdf8",
    border: "#293956",
    dark: true,
  },
  {
    id: "notebook-story",
    name: "留白手账 · 故事人物",
    desc: "适合人物故事、情绪共鸣、随笔复盘",
    bg: "#f5efe6",
    surface: "#fcf9f4",
    ink: "#3b2c20",
    muted: "#7c6756",
    accent: "#b45309",
    border: "#e3d6c4",
  },
];

export const NEWSPIC_RATIOS: { id: NewspicRatioId; label: string; width: number; height: number }[] = [
  { id: "3:4", label: "3:4 竖版（推荐）", width: 1080, height: 1440 },
  { id: "1:1", label: "1:1 正方", width: 1080, height: 1080 },
  { id: "4:3", label: "4:3 横版", width: 1200, height: 900 },
  { id: "16:9", label: "16:9 宽屏", width: 1280, height: 720 },
];

export interface NewspicCardSpec {
  kind: "cover" | "point";
  tag: string;
  title: string;
  points: string[];
  quote?: string;
}

export interface NewspicPlanResult {
  templateId: NewspicTemplateId;
  templateReason: string;
  cards: NewspicCardSpec[];
}

const templateIdSchema = z.enum([
  "handraw-sketch",
  "editorial-warm",
  "cinnabar-impact",
  "checklist-clean",
  "midnight-tech",
  "notebook-story",
]);

const planSchema = z.object({
  templateId: templateIdSchema,
  templateReason: z.string().trim().max(160).optional(),
  cards: z
    .array(
      z.object({
        kind: z.enum(["cover", "point"]),
        tag: z.string().trim().min(1).max(24),
        title: z.string().trim().min(1).max(48),
        points: z.array(z.string().trim().min(1).max(120)).min(1).max(4),
        quote: z.string().trim().max(80).optional(),
      }),
    )
    .min(2)
    .max(8),
});

export function inferTemplateHeuristic(title: string, body: string): {
  templateId: NewspicTemplateId;
  reason: string;
} {
  const text = `${title}\n${body.slice(0, 600)}`.toLowerCase();
  if (/清单|步骤|教程|指南|方法|第一|第二|第三|如何|技巧/.test(text) && !/大模型|算力|芯片|架构/.test(text)) {
    return { templateId: "checklist-clean", reason: "偏实操步骤与方法清单，匹配高对比清单模板" };
  }
  if (/ai|大模型|算力|gpu|开源|代码|算法|芯片|模型/.test(text) && /评测|技术|架构|基准|token/.test(text)) {
    return { templateId: "midnight-tech", reason: "偏技术与 AI 硬核拆解，匹配极夜靛蓝模板" };
  }
  if (/热榜|爆了|争议|刷屏|反转|别再|揭秘|警惕/.test(text)) {
    return { templateId: "cinnabar-impact", reason: "带明显观点冲突与热点讨论，匹配朱砂冲击模板" };
  }
  if (/故事|回忆|那年|深夜|妈妈|父亲|辞职|城市|生活/.test(text)) {
    return { templateId: "notebook-story", reason: "偏叙事与人物观察，匹配留白手账模板" };
  }
  return { templateId: "handraw-sketch", reason: "默认采用手绘手账涂鸦风，兼具手写质感与高辨识度" };
}

export function buildFallbackCards(title: string, summary: string, body: string, cardCount: number): NewspicCardSpec[] {
  const cleanTitle = title.trim() || "今日观点卡片";
  const paragraphs = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("![") && !l.startsWith("---"));

  const headings: { title: string; bullets: string[] }[] = [];
  let current: { title: string; bullets: string[] } | null = null;
  for (const p of paragraphs) {
    if (p.startsWith("#")) {
      const h = p.replace(/^#+\s*/, "").trim();
      if (h && h !== cleanTitle) {
        if (current) headings.push(current);
        current = { title: h.slice(0, 34), bullets: [] };
      }
      continue;
    }
    const cleanLine = p.replace(/\*\*/g, "").slice(0, 88);
    if (!current) {
      current = { title: "核心观察", bullets: [cleanLine] };
    } else if (current.bullets.length < 3) {
      current.bullets.push(cleanLine);
    }
  }
  if (current) headings.push(current);

  const cards: NewspicCardSpec[] = [
    {
      kind: "cover",
      tag: "今日精读",
      title: cleanTitle.slice(0, 36),
      points: [
        (summary.trim() || paragraphs.find((p) => !p.startsWith("#")) || "把长文浓缩成几张一眼看懂的核心卡片").slice(0, 88),
      ],
      quote: "向左滑动查看要点拆解 →",
    },
  ];

  const needPoints = Math.max(1, cardCount - 1);
  for (let i = 0; i < needPoints; i++) {
    const sec = headings[i];
    if (sec && sec.bullets.length > 0) {
      cards.push({
        kind: "point",
        tag: `卡片 ${String(i + 1).padStart(2, "0")}`,
        title: sec.title,
        points: sec.bullets.slice(0, 3),
      });
    } else {
      const sliceIdx = Math.min(paragraphs.length - 1, i * 2);
      const fallbackText = (paragraphs[sliceIdx] || cleanTitle).replace(/^#+\s*/, "").replace(/\*\*/g, "").slice(0, 88);
      cards.push({
        kind: "point",
        tag: `卡片 ${String(i + 1).padStart(2, "0")}`,
        title: `核心判断 #${i + 1}`,
        points: [fallbackText],
      });
    }
  }
  return cards;
}

export async function planNewspicCardsFromArticle(input: {
  title: string;
  summary?: string;
  body: string;
  preferredTemplate: "auto" | NewspicTemplateId;
  cardCount?: number;
}): Promise<NewspicPlanResult> {
  const count = Math.min(8, Math.max(3, input.cardCount ?? 4));
  const templateList = NEWSPIC_TEMPLATES.map((t) => `${t.id}（${t.name}：${t.desc}）`).join("；");
  const sys =
    `你是公众号贴图视觉策划师。请根据文章标题和正文：\n` +
    `1. 从以下 5 套模板中选择最贴合文章气质的一套：${templateList}。\n` +
    `2. 将文章浓缩成 ${count} 张公众号贴图卡片：第 1 张 kind="cover"（封面大字卡），其余 ${count - 1} 张 kind="point"（观点/清单卡，每张 2-3 条短要点，每条 15-42 字，禁止废话套话）。\n` +
    `严格输出 JSON：{"templateId":"...","templateReason":"一句话说明匹配原因","cards":[{"kind":"cover","tag":"短标签","title":"封面标题","points":["一句话导语"],"quote":"底部金句"},{"kind":"point","tag":"01 · 焦点","title":"小节标题","points":["要点1","要点2"],"quote":"可选金句"}]}。`;

  const user = [
    `标题：${input.title.trim()}`,
    input.summary?.trim() ? `摘要：${input.summary.trim()}` : "",
    `正文：\n${input.body.trim().slice(0, 4500)}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  try {
    const res = await saiosRpc<{ content: string }>("chat_complete_v2", {
      messages: [
        { role: "system", content: sys },
        { role: "user", content: user },
      ],
      maxTokens: 1600,
      temperature: 0.45,
    });
    const parsed = planSchema.parse(parseAiJson<unknown>(res.content));
    const finalTemplate = input.preferredTemplate === "auto" ? parsed.templateId : input.preferredTemplate;
    return {
      templateId: finalTemplate,
      templateReason:
        input.preferredTemplate === "auto"
          ? parsed.templateReason || inferTemplateHeuristic(input.title, input.body).reason
          : `已按指定模板「${NEWSPIC_TEMPLATES.find((t) => t.id === finalTemplate)?.name ?? finalTemplate}」生成`,
      cards: parsed.cards.slice(0, count),
    };
  } catch {
    const heuristic = inferTemplateHeuristic(input.title, input.body);
    const finalTemplate = input.preferredTemplate === "auto" ? heuristic.templateId : input.preferredTemplate;
    return {
      templateId: finalTemplate,
      templateReason:
        input.preferredTemplate === "auto"
          ? `${heuristic.reason}（本地结构提炼）`
          : `已按指定模板「${NEWSPIC_TEMPLATES.find((t) => t.id === finalTemplate)?.name ?? finalTemplate}」生成`,
      cards: buildFallbackCards(input.title, input.summary || "", input.body, count),
    };
  }
}

function wrapTextLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const lines: string[] = [];
  let line = "";
  for (const ch of clean) {
    const next = line + ch;
    if (ctx.measureText(next).width > maxWidth && line.length > 0) {
      lines.push(line);
      line = ch;
      if (lines.length >= maxLines) {
        const last = lines[lines.length - 1] ?? "";
        lines[lines.length - 1] = last.slice(0, Math.max(1, last.length - 1)) + "…";
        return lines;
      }
    } else {
      line = next;
    }
  }
  if (line && lines.length < maxLines) lines.push(line);
  return lines;
}

function drawRoundedRect(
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

function drawSketchLine(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  seed: number,
  amp = 2.2,
) {
  const steps = Math.max(4, Math.round(Math.hypot(x2 - x1, y2 - y1) / 48));
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const bx = x1 + (x2 - x1) * t;
    const by = y1 + (y2 - y1) * t;
    const jitter = i === steps ? 0 : Math.sin(seed * 13.7 + i * 2.9) * amp;
    const nx = -(y2 - y1) / (Math.hypot(x2 - x1, y2 - y1) || 1);
    const ny = (x2 - x1) / (Math.hypot(x2 - x1, y2 - y1) || 1);
    ctx.lineTo(bx + nx * jitter, by + ny * jitter);
  }
  ctx.stroke();
}

function drawSketchRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  seed = 1,
) {
  // 手绘双线墨水外框
  for (let pass = 0; pass < 2; pass++) {
    const ox = pass === 0 ? 0 : 2.5;
    const oy = pass === 0 ? 0 : -2;
    ctx.lineWidth = pass === 0 ? 3 : 1.6;
    ctx.strokeStyle = pass === 0 ? "#3b332c" : "rgba(59, 51, 44, 0.45)";
    drawSketchLine(ctx, x + ox, y + oy, x + w + ox, y + oy, seed + pass * 3);
    drawSketchLine(ctx, x + w + ox, y + oy, x + w + ox, y + h + oy, seed + 7 + pass * 3);
    drawSketchLine(ctx, x + w + ox, y + h + oy, x + ox, y + h + oy, seed + 13 + pass * 3);
    drawSketchLine(ctx, x + ox, y + h + oy, x + ox, y + oy, seed + 19 + pass * 3);
  }
}

function drawWashiTape(ctx: CanvasRenderingContext2D, cx: number, cy: number, angleRad: number, color: string) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angleRad);
  ctx.fillStyle = color;
  ctx.fillRect(-58, -15, 116, 30);
  ctx.strokeStyle = "rgba(59, 51, 44, 0.22)";
  ctx.lineWidth = 1.2;
  ctx.strokeRect(-58, -15, 116, 30);
  ctx.restore();
}

function drawHandDoodle(ctx: CanvasRenderingContext2D, cx: number, cy: number, accent: string, kind: "cover" | "point") {
  ctx.save();
  ctx.strokeStyle = "#3b332c";
  ctx.lineWidth = 2.6;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (kind === "cover") {
    // 手绘小灯泡 / 灵感星芒涂鸦
    ctx.fillStyle = "rgba(251, 191, 36, 0.26)";
    ctx.beginPath();
    ctx.arc(cx, cy, 26, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - 10, cy + 26);
    ctx.lineTo(cx + 10, cy + 26);
    ctx.moveTo(cx - 7, cy + 34);
    ctx.lineTo(cx + 7, cy + 34);
    ctx.stroke();
    ctx.strokeStyle = accent;
    for (const ang of [-2.4, -1.57, -0.7, 0.1, 3.04]) {
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * 34, cy + Math.sin(ang) * 34);
      ctx.lineTo(cx + Math.cos(ang) * 44, cy + Math.sin(ang) * 44);
      ctx.stroke();
    }
  } else {
    // 手绘四角星 + 铅笔折线涂鸦
    ctx.strokeStyle = accent;
    ctx.beginPath();
    ctx.moveTo(cx, cy - 20);
    ctx.quadraticCurveTo(cx + 3, cy - 3, cx + 20, cy);
    ctx.quadraticCurveTo(cx + 3, cy + 3, cx, cy + 20);
    ctx.quadraticCurveTo(cx - 3, cy + 3, cx - 20, cy);
    ctx.quadraticCurveTo(cx - 3, cy - 3, cx, cy - 20);
    ctx.stroke();
  }
  ctx.restore();
}

function loadImageSafe(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

export function extractMarkdownImagePaths(markdown: string): string[] {
  const matches = [...markdown.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)];
  return matches.map((m) => m[1] || "").filter(Boolean);
}

export function renderNewspicCardToDataUrl(params: {
  card: NewspicCardSpec;
  index: number;
  total: number;
  templateId: NewspicTemplateId;
  ratio: NewspicRatioId;
  footerTitle: string;
  illustrationImg?: HTMLImageElement | null;
}): string {
  const tpl = NEWSPIC_TEMPLATES.find((t) => t.id === params.templateId) ?? NEWSPIC_TEMPLATES[0]!;
  const dim = NEWSPIC_RATIOS.find((r) => r.id === params.ratio) ?? NEWSPIC_RATIOS[0]!;
  const { width, height } = dim;

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法创建贴图画布上下文");

  const fontSans = tpl.handDrawn
    ? '"LXGW WenKai", "KaiTi", "STKaiti", "PingFang SC", "Microsoft YaHei", sans-serif'
    : '"PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif';
  const fontSerif = tpl.handDrawn
    ? '"LXGW WenKai", "KaiTi", "STKaiti", "FangSong", serif'
    : '"Source Han Serif SC", "Noto Serif SC", "Songti SC", "SimSun", serif';
  const pad = Math.round(width * 0.075);
  const compact = height <= 920;

  // 背景与纸张肌理
  ctx.fillStyle = tpl.bg;
  ctx.fillRect(0, 0, width, height);

  if (tpl.handDrawn) {
    // 手账点阵底纹
    ctx.fillStyle = "rgba(92, 74, 56, 0.16)";
    const dotStep = 36;
    for (let gx = dotStep; gx < width; gx += dotStep) {
      for (let gy = dotStep; gy < height; gy += dotStep) {
        ctx.beginPath();
        ctx.arc(gx, gy, 1.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else {
    ctx.strokeStyle = tpl.dark ? "rgba(255,255,255,0.035)" : "rgba(30,41,59,0.04)";
    ctx.lineWidth = 1;
    const gridStep = 48;
    for (let gx = gridStep; gx < width; gx += gridStep) {
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, height);
      ctx.stroke();
    }
    for (let gy = gridStep; gy < height; gy += gridStep) {
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(width, gy);
      ctx.stroke();
    }
  }

  // 主卡片面板
  const panelX = Math.round(pad * 0.65);
  const panelY = Math.round(pad * 0.65);
  const panelW = width - panelX * 2;
  const panelH = height - panelY * 2;
  if (tpl.handDrawn) {
    // 轻微手绘阴影偏移纸片
    ctx.fillStyle = "rgba(59, 51, 44, 0.09)";
    ctx.fillRect(panelX + 10, panelY + 12, panelW, panelH);
    ctx.fillStyle = tpl.surface;
    ctx.fillRect(panelX, panelY, panelW, panelH);
    drawSketchRect(ctx, panelX, panelY, panelW, panelH, params.index + 1);
    drawWashiTape(ctx, panelX + 76, panelY + 4, -0.22, "rgba(201, 74, 56, 0.28)");
    drawWashiTape(ctx, panelX + panelW - 76, panelY + 4, 0.2, "rgba(88, 138, 122, 0.28)");
  } else {
    drawRoundedRect(ctx, panelX, panelY, panelW, panelH, 28);
    ctx.fillStyle = tpl.surface;
    ctx.fill();
    ctx.strokeStyle = tpl.border;
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  // 朱砂冲击模板顶部色条
  if (tpl.id === "cinnabar-impact") {
    ctx.save();
    drawRoundedRect(ctx, panelX, panelY, panelW, 18, 12);
    ctx.fillStyle = tpl.accent;
    ctx.fill();
    ctx.restore();
  }

  const innerX = panelX + Math.round(pad * 0.72);
  const innerW = panelW - Math.round(pad * 1.44);
  let cursorY = panelY + (compact ? 58 : 78);

  // 顶部标签 + 页码
  ctx.font = `600 ${compact ? 24 : 26}px ${fontSans}`;
  const tagText = params.card.tag;
  const tagW = Math.min(innerW * 0.65, ctx.measureText(tagText).width + 40);
  if (tpl.handDrawn) {
    // 荧光笔涂抹底色
    ctx.fillStyle = "rgba(250, 204, 21, 0.36)";
    ctx.fillRect(innerX - 4, cursorY - 26, tagW, 34);
    ctx.fillStyle = tpl.accent;
    ctx.fillText(`✎ ${tagText}`, innerX + 8, cursorY);
  } else {
    drawRoundedRect(ctx, innerX, cursorY - 30, tagW, 44, 22);
    ctx.fillStyle = tpl.dark ? "rgba(56,189,248,0.16)" : "rgba(184,74,57,0.10)";
    if (tpl.id === "checklist-clean") ctx.fillStyle = "rgba(21,128,61,0.10)";
    ctx.fill();
    ctx.fillStyle = tpl.accent;
    ctx.fillText(tagText, innerX + 20, cursorY);
  }

  const pageLabel = `${String(params.index + 1).padStart(2, "0")} / ${String(params.total).padStart(2, "0")}`;
  ctx.font = `600 ${compact ? 22 : 24}px monospace`;
  ctx.fillStyle = tpl.muted;
  const pageW = ctx.measureText(pageLabel).width;
  ctx.fillText(pageLabel, innerX + innerW - pageW, cursorY);

  cursorY += compact ? 62 : 84;

  if (params.card.kind === "cover") {
    const titleSize = compact ? 56 : tpl.handDrawn ? 74 : 66;
    ctx.font = `700 ${titleSize}px ${fontSerif}`;
    ctx.fillStyle = tpl.ink;
    const titleLines = wrapTextLines(ctx, params.card.title, innerW, 4);
    for (const line of titleLines) {
      ctx.fillText(line, innerX, cursorY);
      cursorY += Math.round(titleSize * 1.32);
    }

    // 强调分割线
    cursorY += compact ? 10 : 20;
    if (tpl.handDrawn) {
      ctx.strokeStyle = tpl.accent;
      ctx.lineWidth = 4.5;
      drawSketchLine(ctx, innerX, cursorY, innerX + 180, cursorY, 9, 3.2);
      drawHandDoodle(ctx, innerX + innerW - 44, cursorY + 16, tpl.accent, "cover");
    } else {
      ctx.fillStyle = tpl.accent;
      ctx.fillRect(innerX, cursorY, 84, 6);
    }
    cursorY += compact ? 46 : 72;

    // 导语摘要（手绘风加手账便签底框，避免中部大面积留白）
    const leadSize = compact ? 30 : tpl.handDrawn ? 36 : 34;
    ctx.font = `400 ${leadSize}px ${fontSans}`;
    const leadLines = wrapTextLines(ctx, params.card.points.join(" "), innerW - (tpl.handDrawn ? 56 : 0), compact ? 3 : 6);
    if (tpl.handDrawn && !compact) {
      const boxH = Math.max(220, leadLines.length * Math.round(leadSize * 1.65) + 92);
      ctx.fillStyle = "rgba(255, 246, 224, 0.85)";
      ctx.fillRect(innerX, cursorY - 22, innerW, boxH);
      ctx.strokeStyle = "rgba(59, 51, 44, 0.5)";
      ctx.lineWidth = 2;
      drawSketchLine(ctx, innerX, cursorY - 22, innerX + innerW, cursorY - 22, 41, 1.8);
      drawSketchLine(ctx, innerX, cursorY - 22 + boxH, innerX + innerW, cursorY - 22 + boxH, 43, 1.8);
      ctx.font = `700 24px ${fontSans}`;
      ctx.fillStyle = tpl.accent;
      ctx.fillText("☞ 核心看点", innerX + 28, cursorY + 18);
      cursorY += 68;
      ctx.font = `400 ${leadSize}px ${fontSans}`;
      ctx.fillStyle = tpl.ink;
      for (const line of leadLines) {
        ctx.fillText(line, innerX + 28, cursorY);
        cursorY += Math.round(leadSize * 1.65);
      }
    } else {
      ctx.fillStyle = tpl.muted;
      for (const line of leadLines) {
        ctx.fillText(line, innerX, cursorY);
        cursorY += Math.round(leadSize * 1.55);
      }
    }
  } else {
    const titleSize = compact ? 42 : tpl.handDrawn ? 52 : 48;
    ctx.font = `700 ${titleSize}px ${fontSerif}`;
    ctx.fillStyle = tpl.ink;
    const titleLines = wrapTextLines(ctx, params.card.title, innerW - (tpl.handDrawn ? 56 : 0), 2);
    for (const line of titleLines) {
      ctx.fillText(line, innerX, cursorY);
      cursorY += Math.round(titleSize * 1.32);
    }
    if (tpl.handDrawn) {
      drawHandDoodle(ctx, innerX + innerW - 24, cursorY - titleSize, tpl.accent, "point");
    }

    cursorY += compact ? 20 : 38;
    const bodySize = compact ? 27 : tpl.handDrawn ? 35 : 31;
    const lineH = Math.round(bodySize * (tpl.handDrawn ? 1.62 : 1.5));
    for (let i = 0; i < params.card.points.length; i++) {
      const pt = params.card.points[i] ?? "";
      ctx.font = `400 ${bodySize}px ${fontSans}`;
      const lines = wrapTextLines(ctx, pt, innerW - (tpl.handDrawn ? 80 : 44), compact ? 2 : 4);
      if (tpl.handDrawn && !compact) {
        const blockH = lines.length * lineH + 34;
        ctx.fillStyle = i % 2 === 0 ? "rgba(255, 248, 232, 0.9)" : "rgba(246, 242, 231, 0.72)";
        ctx.fillRect(innerX, cursorY - 36, innerW, blockH);
        ctx.strokeStyle = "rgba(59, 51, 44, 0.22)";
        ctx.lineWidth = 1.5;
        drawSketchLine(ctx, innerX + 12, cursorY - 36 + blockH, innerX + innerW - 12, cursorY - 36 + blockH, 50 + i * 7, 1.5);
      }
      // 序号圆点 / 手绘墨圈
      if (tpl.handDrawn) {
        ctx.save();
        ctx.strokeStyle = tpl.accent;
        ctx.lineWidth = 2.8;
        ctx.beginPath();
        ctx.ellipse(innerX + 26, cursorY - 10, 18, 16, -0.15, 0, Math.PI * 2);
        ctx.stroke();
        ctx.font = `700 22px ${fontSans}`;
        ctx.fillStyle = tpl.accent;
        const numStr = String(i + 1);
        ctx.fillText(numStr, innerX + 26 - ctx.measureText(numStr).width / 2, cursorY - 2);
        ctx.restore();
      } else {
        ctx.beginPath();
        ctx.arc(innerX + 14, cursorY - 10, 14, 0, Math.PI * 2);
        ctx.fillStyle = tpl.accent;
        ctx.fill();
        ctx.font = `700 18px monospace`;
        ctx.fillStyle = "#ffffff";
        const numStr = String(i + 1);
        ctx.fillText(numStr, innerX + 14 - ctx.measureText(numStr).width / 2, cursorY - 4);
      }

      ctx.font = `400 ${bodySize}px ${fontSans}`;
      ctx.fillStyle = tpl.ink;
      for (const line of lines) {
        ctx.fillText(line, innerX + (tpl.handDrawn ? 58 : 44), cursorY);
        cursorY += lineH;
      }
      cursorY += compact ? 14 : tpl.handDrawn ? 34 : 20;
    }
  }

  // 底部金句条（若空间允许）
  const footerY = panelY + panelH - (compact ? 42 : 52);
  const hasQuote = Boolean(params.card.quote?.trim());
  const quoteBoxH = compact ? 64 : 84;
  const quoteY = footerY - quoteBoxH - (compact ? 26 : 36);
  const availBottom = hasQuote ? quoteY - 24 : footerY - 46;

  // 若有手绘插图且中部空间充足，在手绘墨框内居中嵌入手绘插图
  if (params.illustrationImg && availBottom - cursorY >= 190) {
    const imgW = Math.min(innerW, Math.round((availBottom - cursorY) * 1.45));
    const imgH = Math.min(availBottom - cursorY - 12, Math.round(imgW * 0.68));
    const imgX = innerX + Math.round((innerW - imgW) / 2);
    const imgY = cursorY + Math.round((availBottom - cursorY - imgH) / 2);

    ctx.save();
    if (tpl.handDrawn) {
      ctx.fillStyle = "rgba(59, 51, 44, 0.08)";
      ctx.fillRect(imgX + 8, imgY + 8, imgW, imgH);
    }
    const iw = params.illustrationImg.naturalWidth || imgW;
    const ih = params.illustrationImg.naturalHeight || imgH;
    const scale = Math.max(imgW / iw, imgH / ih);
    const sw = imgW / scale;
    const sh = imgH / scale;
    const sx = (iw - sw) / 2;
    const sy = (ih - sh) / 2;
    ctx.beginPath();
    if (tpl.handDrawn) {
      ctx.rect(imgX, imgY, imgW, imgH);
    } else {
      drawRoundedRect(ctx, imgX, imgY, imgW, imgH, 16);
    }
    ctx.clip();
    ctx.drawImage(params.illustrationImg, sx, sy, sw, sh, imgX, imgY, imgW, imgH);
    ctx.restore();

    if (tpl.handDrawn) {
      drawSketchRect(ctx, imgX, imgY, imgW, imgH, 71 + params.index);
    } else {
      ctx.strokeStyle = tpl.border;
      ctx.lineWidth = 2;
      drawRoundedRect(ctx, imgX, imgY, imgW, imgH, 16);
      ctx.stroke();
    }
  }

  if (hasQuote && cursorY < footerY - (compact ? 70 : 100)) {
    if (tpl.handDrawn) {
      ctx.fillStyle = "rgba(250, 204, 21, 0.22)";
      ctx.fillRect(innerX, quoteY, innerW, quoteBoxH);
      ctx.strokeStyle = tpl.border;
      ctx.lineWidth = 2;
      drawSketchLine(ctx, innerX, quoteY + quoteBoxH, innerX + innerW, quoteY + quoteBoxH, 21, 1.8);
    } else {
      drawRoundedRect(ctx, innerX, quoteY, innerW, quoteBoxH, 16);
      ctx.fillStyle = tpl.dark ? "rgba(255,255,255,0.05)" : "rgba(0,0,0,0.035)";
      ctx.fill();
      ctx.fillStyle = tpl.accent;
      ctx.fillRect(innerX, quoteY + 14, 6, quoteBoxH - 28);
    }
    ctx.font = `600 ${compact ? 24 : 26}px ${fontSans}`;
    ctx.fillStyle = tpl.ink;
    const qLines = wrapTextLines(ctx, params.card.quote?.trim() || "", innerW - 42, 2);
    qLines.forEach((ql, qi) => {
      ctx.fillText(ql, innerX + 24, quoteY + (compact ? 38 : 44) + qi * 32);
    });
  }

  // 页脚水印
  ctx.strokeStyle = tpl.border;
  ctx.lineWidth = tpl.handDrawn ? 1.5 : 1;
  if (tpl.handDrawn) {
    drawSketchLine(ctx, innerX, footerY - 26, innerX + innerW, footerY - 26, 31, 1.4);
  } else {
    ctx.beginPath();
    ctx.moveTo(innerX, footerY - 26);
    ctx.lineTo(innerX + innerW, footerY - 26);
    ctx.stroke();
  }

  ctx.font = `400 20px ${fontSans}`;
  ctx.fillStyle = tpl.muted;
  const foot = wrapTextLines(ctx, params.footerTitle || "云章 · 公众号贴图", innerW * 0.72, 1)[0] ?? "";
  ctx.fillText(foot, innerX, footerY + 4);
  const brand = tpl.handDrawn ? "云章 · 手绘手账" : "云章共创";
  ctx.fillText(brand, innerX + innerW - ctx.measureText(brand).width, footerY + 4);

  return canvas.toDataURL("image/png");
}

export async function generateAndUploadNewspicCards(params: {
  title: string;
  summary?: string;
  body: string;
  preferredTemplate: "auto" | NewspicTemplateId;
  ratio: NewspicRatioId;
  cardCount?: number;
  illustrationPaths?: string[];
}): Promise<{
  templateId: NewspicTemplateId;
  templateName: string;
  templateReason: string;
  imagePaths: string[];
}> {
  const plan = await planNewspicCardsFromArticle({
    title: params.title,
    summary: params.summary,
    body: params.body,
    preferredTemplate: params.preferredTemplate,
    cardCount: params.cardCount,
  });

  const rawPaths = [
    ...(params.illustrationPaths ?? []),
    ...extractMarkdownImagePaths(params.body),
  ].filter(Boolean);
  const uniquePaths = Array.from(new Set(rawPaths));
  const loadedIllustrations = await Promise.all(
    uniquePaths.map((p) => loadImageSafe(p.startsWith("http") || p.startsWith("data:") ? p : saiosAssetUrl(p))),
  );
  const validIllustrations = loadedIllustrations.filter((img): img is HTMLImageElement => Boolean(img));

  const imagePaths: string[] = [];
  for (let i = 0; i < plan.cards.length; i++) {
    const illustrationImg =
      validIllustrations.length > 0 ? validIllustrations[i % validIllustrations.length] : null;
    const dataUrl = renderNewspicCardToDataUrl({
      card: plan.cards[i]!,
      index: i,
      total: plan.cards.length,
      templateId: plan.templateId,
      ratio: params.ratio,
      footerTitle: params.title,
      illustrationImg,
    });
    const saved = await saiosRpc<string | { path?: string; filePath?: string }>("upload_image_base64", {
      dataBase64: dataUrl,
      prefix: `wx-newspic-${i + 1}`,
    });
    const resolved = typeof saved === "string" ? saved : (saved.path ?? saved.filePath ?? "");
    if (resolved) imagePaths.push(resolved);
  }

  const meta = NEWSPIC_TEMPLATES.find((t) => t.id === plan.templateId);
  return {
    templateId: plan.templateId,
    templateName: meta?.name ?? plan.templateId,
    templateReason: plan.templateReason,
    imagePaths,
  };
}
