export const HANDRAW_SOURCE = "https://github.com/yang0/handraw-client";

export const HANDRAW_STYLES = [
  { id: "FB-004", label: "暖调旧书水彩", hint: "柔和透明水彩、细墨线和旧书纸纹，安静暖调，保留自然的水痕。" },
  { id: "FA-032", label: "法式即兴墨线", hint: "略带抖动的手绘墨线，轮廓简明，以少量暖色水彩点缀。" },
  { id: "FA-036", label: "极简粉彩插画", hint: "轻细铅笔线、有机几何构图、柔和粉彩、纸本颗粒与透气留白。" },
  { id: "FB-007", label: "自然水彩绘本", hint: "以细腻水彩和柔和纸纹表现自然物体，轮廓清楚，画面具有绘本质感。" },
  { id: "FB-020", label: "复古彩铅蜡笔", hint: "粗粝彩铅与蜡笔颗粒，简明几何轮廓和复古暖调，保留疏密变化。" },
  { id: "FB-023", label: "水彩模切贴纸", hint: "温润水彩与水粉，图案各自带干净白边，外形圆润，适合做手绘贴纸。" },
] as const;

export const HANDRAW_LAYOUTS = [
  { id: "free", label: "单幅插画", hint: "围绕一个画面主体组织构图，层次清楚，保留适当留白。" },
  { id: "SC-001", label: "上文下图社媒卡", hint: "上方集中标题及简短补充文字，下方放一幅完整主图。" },
  { id: "SC-002", label: "文案主导卡片", hint: "正文区域是视觉中心，底部用小幅图案辅助说明，图文之间留空。" },
  { id: "SC-004", label: "上下双格图文卡", hint: "把竖向画面划分为上下两部分，用边框区分文字区和插图区。" },
  { id: "SB-001", label: "规则网格分镜", hint: "按规则等分网格组织各个场景，阅读顺序明确，镜头风格统一。" },
] as const;

export const HANDRAW_COLORS = [
  { id: "natural", label: "由主题决定" },
  { id: "C-01", label: "克莱因蓝" },
  { id: "C-10", label: "鼠尾草绿" },
  { id: "C-15", label: "朱砂红" },
  { id: "C-22", label: "灰粉" },
  { id: "C-23", label: "薰衣草紫" },
  { id: "C-26", label: "柿子橙" },
  { id: "C-30", label: "象牙白" },
  { id: "C-31", label: "佩恩灰" },
] as const;

export function composeHanddrawPrompt(theme: string, styleId: string, layoutId: string, colorId: string) {
  const description = theme.trim();
  const style = HANDRAW_STYLES.find(({ id }) => id === styleId);
  const layout = HANDRAW_LAYOUTS.find(({ id }) => id === layoutId);
  const color = HANDRAW_COLORS.find(({ id }) => id === colorId);
  if (!description || !style || !layout || !color) return "";
  return [
    `画面主题：${description}`,
    `手绘画风：${style.hint}`,
    `排版：${layout.hint}`,
    color.id === "natural" ? "" : `配色：以${color.label}为主色，辅色保持克制，优先保证可读性。`,
    "按主题中的内容要求作画。用户没有给出文案时，用留白保留排版位置，避免自行生成文字。",
  ].filter(Boolean).join("\n");
}

export function calculateToolkitQuote(hours: number, hourlyRate: number, expense: number, feePercent: number) {
  if ([hours, hourlyRate, expense, feePercent].some((value) => !Number.isFinite(value) || value < 0) || feePercent >= 100) {
    return null;
  }
  const labor = hours * hourlyRate;
  const cost = labor + expense;
  const feeRate = feePercent / 100;
  const quoteCents = (cost / (1 - feeRate)) * 100;
  if (!Number.isFinite(quoteCents) || quoteCents > Number.MAX_SAFE_INTEGER) return null;
  const minimumQuote = Math.ceil(quoteCents - Math.min(Number.EPSILON * quoteCents * 2, 1e-7)) / 100;
  return { labor, cost, feeRate, minimumQuote };
}
