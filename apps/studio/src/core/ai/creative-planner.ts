/**
 * Phase 2 · 智能多方案策划（3 套差异化视觉方向生成）。
 */
import { saiosRpc } from "../../saios/saios-api";

export type VisualScheme = {
  id: string;
  name: string;
  style: string;
  palette: string[];
  bgPrompt: string;
  headline: string;
  subheadline: string;
};

export function parseSchemesJson(raw: string): VisualScheme[] {
  let text = raw.trim();
  const thinkEnd = text.lastIndexOf("</think>");
  if (thinkEnd !== -1) text = text.slice(thinkEnd + "</think>".length).trim();
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start === -1 || end <= start) return [];
  try {
    const parsed = JSON.parse(text.slice(start, end + 1)) as unknown[];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
      .slice(0, 3)
      .map((item, idx) => ({
        id: `scheme-${idx + 1}`,
        name: String(item.name || `方案 ${idx + 1}`),
        style: String(item.style || ""),
        palette: Array.isArray(item.palette) ? item.palette.map(String).slice(0, 4) : ["#171B1F", "#F05A36"],
        bgPrompt: String(item.bgPrompt || ""),
        headline: String(item.headline || ""),
        subheadline: String(item.subheadline || ""),
      }))
      .filter((s) => s.bgPrompt.trim().length > 0);
  } catch {
    return [];
  }
}

export async function generateThreeSchemes(
  goal: string,
  collectionContext?: string,
): Promise<VisualScheme[]> {
  const system =
    '你是资深创意总监。请针对用户需求输出 3 套差异化的视觉设计方案，严格只返回 JSON 数组（不要解释或思考过程）：\n[{"name":"方案名","style":"风格关键词","palette":["#171B1F","#E6E3DC"],"bgPrompt":"用于AI生成留白底图的中文提示词（不含文字）","headline":"主标题文案","subheadline":"副标题文案"}]';
  const user = collectionContext
    ? `创作目标：${goal}\n品牌/角色规范：${collectionContext}`
    : `创作目标：${goal}`;
  const res = await saiosRpc<{ content: string }>("chat_complete_v2", {
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    maxTokens: 1600,
    temperature: 0.7,
  });
  return parseSchemesJson(res.content || "");
}
