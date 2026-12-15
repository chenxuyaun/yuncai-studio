/**
 * 意图解析（M1 规则版）：把一句中文请求识别成「做短片」的输入参数。
 *
 * 诚实边界：这是**规则匹配**，不是自然语言理解。只认「短片/视频/片」这类意图，
 * 参数靠数字与量词提取；认不出来就明确说不会（不猜、不假装听懂）。
 * 之所以先做规则：它能被 node 断言、不会消耗模型额度，也便于下一轮换成模型时对照。
 */
import type { CreativeShortInput } from "./skills";

const CHINESE_NUMBERS: Record<string, number> = {
  两: 2,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
};

function toNumber(token: string | undefined): number | null {
  if (!token) return null;
  const digits = token.match(/\d+/)?.[0];
  if (digits) return Number(digits);
  const chinese = token.match(/[两二三四五六七八]/)?.[0];
  if (chinese) return CHINESE_NUMBERS[chinese] ?? null;
  return null;
}

export interface ShortIntentInput {
  text: string;
  /** 用户已经选好的引用图（语音/文字里没有「这张图」也能用）。 */
  sourceImage?: string | null;
  /** 桌面目录；用户说「导出到桌面」时用它拼路径。 */
  desktopDir?: string | null;
}

export interface ShortIntent {
  kind: "creative-short";
  input: CreativeShortInput;
  /** 解析出的要点（给计划预览与语音复述）。 */
  understood: string[];
}

/** 画布整理意图（M2-5 可达性）：「整理画布」→ 自动布局；「加文本/提示词节点写x」→ 加节点。 */
export interface CanvasOrganizeIntent {
  kind: "canvas-organize";
  /** 只含白名单操作（layout/addText/addPrompt）；board 留空 = 当前画布。 */
  ops: Array<{ type: "layout" } | { type: "addText" | "addPrompt"; text: string }>;
  understood: string[];
}

export interface IntentFailure {
  kind: "unknown" | "incomplete";
  /** 缺什么（incomplete 时）。 */
  missing: string[];
  reason: string;
}

export type AssistantIntent = ShortIntent | CanvasOrganizeIntent | IntentFailure;

/** 从一句话提取画布整理 ops；不是画布整理请求返回 null（不猜）。 */
export function extractCanvasOrganizeOps(
  text: string,
): Array<{ type: "layout" } | { type: "addText" | "addPrompt"; text: string }> | null {
  if (!/(整理|收拾|归置|布局).{0,6}画布|画布.{0,16}(整理|收拾|归置)/.test(text)) return null;
  const ops: Array<{ type: "layout" } | { type: "addText" | "addPrompt"; text: string }> = [];
  const addNodes = text.matchAll(
    /加[一个]*((?:文本|提示词|文字))节点?[，,]?(?:写|内容)?[「"]([^」"]{1,40})[」"]/g,
  );
  for (const add of addNodes) {
    const kind = add[1] === "提示词" ? "addPrompt" : "addText";
    ops.push({ type: kind, text: add[2].trim() });
  }
  if (ops.length === 0 || /布局|整理|排(列|整齐)/.test(text)) ops.push({ type: "layout" });
  return ops;
}

/**
 * 解析一句请求。能解析就返回完整 input（含导出路径），否则返回可读的失败原因。
 */
export function parseAssistantIntent(request: ShortIntentInput): AssistantIntent {
  const raw = request.text.trim();
  const text = raw.replace(/\s+/g, "");
  if (!text) {
    return { kind: "incomplete", missing: [], reason: "没有听到内容" };
  }
  // 画布整理（M2-5 可达性）：在「做短片」意图判定之前识别，否则会被 unknown 拦掉。
  const canvasOps = extractCanvasOrganizeOps(text);
  if (canvasOps) {
    return {
      kind: "canvas-organize",
      ops: canvasOps,
      understood: [
        canvasOps.some((op) => op.type === "layout") ? "自动布局" : "",
        ...canvasOps
          .filter((op) => op.type !== "layout")
          .map((op) => `加${op.type === "addPrompt" ? "提示词" : "文本"}节点「${op.text}」`),
      ].filter(Boolean),
    };
  }
  if (!/(短片|视频|片子|成片)/.test(text)) {
    return {
      kind: "unknown",
      missing: [],
      reason: "M1 只认「做短片」这类请求（生成/改图/整理画布请在创作台或画布页操作）",
    };
  }

  const understood: string[] = [];
  const missing: string[] = [];

  const secondsToken = text.match(/(\d{1,2}|[两二三四五六七八])\s*秒/)?.[1];
  let seconds = toNumber(secondsToken) ?? 15;
  if (seconds > 60) {
    seconds = 60;
    understood.push("时长按 60 秒上限");
  }
  if (seconds < 1) seconds = 1;
  understood.push(`时长 ${seconds} 秒`);

  const variantsToken = text.match(/(\d+|[两二三四五六七八])\s*张/)?.[1];
  let variants = toNumber(variantsToken) ?? 4;
  variants = Math.max(1, Math.min(4, variants));
  const pickToken = text.match(/挑(?:选)?(\d+|[两二三四五六七八])/)?.[1];
  let pick = toNumber(pickToken) ?? Math.min(3, variants);
  pick = Math.max(1, Math.min(5, Math.min(pick, variants)));
  understood.push(`生成 ${variants} 张，挑 ${pick} 张进片子`);

  const title = text.match(/标题[「"']([^」"']+)[」"']/)?.[1] ?? "";
  if (title) understood.push(`标题「${title}」`);

  // 挑选规则（M2-3 计划级）：显式说出规则 → 计划带 rule（确认计划即授权按它自动挑）。
  // 诚实边界：只认引号关键字/ASCII 关键字/按顺序/前N张；中文裸关键字怕吞字，不猜。
  let pickRule: string | undefined;
  const orderedPick = /按顺序挑|按顺序取|按顺序/.test(text);
  const firstPick = text.match(/挑前(\d{1,2})张/)?.[1];
  const quotedKeyword = text.match(/文件名(?:含|带|包含)[「"]([^」"]{1,20})[」"]/)?.[1];
  const asciiKeyword = text.match(/文件名(?:含|带|包含)([a-zA-Z0-9_.-]{1,20})/)?.[1];
  if (orderedPick) {
    pickRule = "按顺序";
  } else if (firstPick) {
    pickRule = `前${firstPick}张`;
  } else if (quotedKeyword || asciiKeyword) {
    pickRule = `文件名含「${quotedKeyword ?? asciiKeyword}」`;
  }
  if (pickRule) understood.push(`挑选规则「${pickRule}」（确认计划即授权自动挑）`);

  const sourceImage = request.sourceImage?.trim() ?? "";
  if (!sourceImage) missing.push("引用图（先说「这张图」或先选一张图）");

  const wantsDesktop = /导出到(?:电脑)?桌面|存到桌面|放桌面/.test(text);
  let exportPath = "";
  if (wantsDesktop && request.desktopDir) {
    exportPath = `${request.desktopDir.replace(/[\\/]+$/, "")}\\云章短片.mp4`;
    understood.push(`导出到桌面：${exportPath}`);
  } else if (!wantsDesktop) {
    missing.push("导出位置（说「导出到桌面」，或稍后选保存位置）");
  } else {
    missing.push("桌面目录不可用（拿不到桌面路径）");
  }

  if (missing.length > 0) {
    return {
      kind: "incomplete",
      missing,
      reason: `还差：${missing.join("；")}`,
    };
  }

  return {
    kind: "creative-short",
    input: {
      sourceImage,
      exportPath,
      seconds,
      variants,
      pick,
      ...(title ? { title } : {}),
      ...(pickRule ? { pickRule } : {}),
    },
    understood,
  };
}
