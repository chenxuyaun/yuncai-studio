/**
 * 模型版意图理解（M1）：让配置的对话模型把一句话解析成结构化参数。
 *
 * 三条硬口径：
 * 1. **失败必须回落规则解析**（没配模型 / 超时 / 返回不是 JSON），并如实标注「按规则理解」；
 * 2. 模型也不能替用户编参数：缺引用图或导出位置，照样返回 incomplete 让用户补；
 * 3. 只认「做短片」类意图，其它返回 unknown 并说明。
 *
 * 依赖注入 `complete`，node 侧可用假模型断言（不耗额度）。
 */
import type { AssistantIntent, ShortIntentInput } from "./intents";
import { parseAssistantIntent } from "./intents";

const SYSTEM_PROMPT = [
  "你是云章创作助理的意图解析器。只输出一行 JSON，不要解释、不要 Markdown。",
  '字段：{"kind":"creative-short"|"unknown","seconds":数字,"variants":数字,"pick":数字,"title":"字符串","wantsDesktop":true|false}',
  "只解析「用图做短片/视频」这类请求；其它请求 kind=\"unknown\"。",
  "不清楚的字段不要编，宁可省略。",
].join("\n");

export interface IntentModelDeps {
  complete(
    prompt: string,
    system?: string,
  ): Promise<{ text: string } | null>;
}

export interface IntentModelResult {
  intent: AssistantIntent;
  /** 这次走的是模型还是规则（UI/日志要如实展示）。 */
  via: "model" | "rules";
  /** 回落原因（via=rules 且有值时展示给用户）。 */
  note?: string;
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const number = typeof value === "number" && Number.isFinite(value) ? value : fallback;
  return Math.max(min, Math.min(max, Math.round(number)));
}

/** 从模型回复里抠出第一个 JSON 对象（容忍 ```json 围栏与前后废话）。 */
export function extractJson(raw: string): Record<string, unknown> | null {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const value = JSON.parse(raw.slice(start, end + 1)) as unknown;
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** 模型解析的硬超时：只等这么久，等不到就走规则。 */
export const MODEL_TIMEOUT_MS = 12_000;

/**
 * 给 promise 加超时。为什么必须有：`complete` 走的是本机网关 HTTP，
 * 网关卡住时既不返回也不报错 —— 纯 try/catch 挡不住「永不 resolve」，
 * 表现就是面板一直停在「助理 · 理解中」（真机复现过两次）。
 */
function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`模型 ${Math.round(ms / 1000)} 秒没响应`)), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
export async function parseIntentWithModel(
  request: ShortIntentInput,
  deps: IntentModelDeps,
): Promise<IntentModelResult> {
  const fallback = (note?: string): IntentModelResult => ({
    intent: parseAssistantIntent(request),
    via: "rules",
    ...(note ? { note } : {}),
  });

  let raw: string;
  try {
      const reply = await withTimeout(
        deps.complete(`用户说：${request.text}`, SYSTEM_PROMPT),
        MODEL_TIMEOUT_MS,
      );
    if (!reply) return fallback("没有配置对话模型，按规则理解");
    raw = reply.text;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return fallback(`模型调用失败，按规则理解：${reason.slice(0, 60)}`);
  }

  const parsed = extractJson(raw);
  if (!parsed) return fallback("模型没给出可解析的 JSON，按规则理解");

  if (parsed.kind === "unknown") {
    // 模型只认「做短片」；画布整理这类**规则能识别**的请求不能被它吞掉（M2-5 可达性）。
    // 真机踩过：magpie 开着时模型回 {"kind":"unknown"} → 面板走 unknown 分支直接 clarify，
    // 永远到不了 panel 里的 canvas-organize 分支。
    const ruled = parseAssistantIntent(request);
    if (ruled.kind === "canvas-organize") {
      return {
        intent: ruled,
        via: "rules",
        note: "模型只认短片请求，画布整理按规则识别",
      };
    }
    return {
      intent: {
        kind: "unknown",
        missing: [],
        reason: "模型判断这不是「做短片」的请求",
      },
      via: "model",
    };
  }
  if (parsed.kind !== "creative-short") {
    return fallback("模型返回了未知意图，按规则理解");
  }

  const missing: string[] = [];
  const sourceImage = request.sourceImage?.trim() ?? "";
  if (!sourceImage) missing.push("引用图（先说「这张图」或先选一张图）");

  let exportPath = "";
  if (parsed.wantsDesktop === true && request.desktopDir) {
    exportPath = `${request.desktopDir.replace(/[\\/]+$/, "")}\\云章短片.mp4`;
  } else if (parsed.wantsDesktop === true) {
    missing.push("导出位置（拿不到桌面路径，稍后选保存位置）");
  } else {
    missing.push("导出位置（说「导出到桌面」，或稍后选保存位置）");
  }

  if (missing.length > 0) {
    return {
      intent: { kind: "incomplete", missing, reason: `还差：${missing.join("；")}` },
      via: "model",
    };
  }

  const variants = clampNumber(parsed.variants, 1, 4, 4);
  const pick = clampNumber(parsed.pick, 1, Math.min(5, variants), Math.min(3, variants));
  const seconds = clampNumber(parsed.seconds, 1, 60, 15);
  const title = typeof parsed.title === "string" ? parsed.title.slice(0, 80) : "";

  return {
    intent: {
      kind: "creative-short",
      input: { sourceImage, exportPath, seconds, variants, pick, title },
      understood: [`模型解析：${seconds} 秒 / ${variants} 张挑 ${pick} 张`],
    },
    via: "model",
  };
}
