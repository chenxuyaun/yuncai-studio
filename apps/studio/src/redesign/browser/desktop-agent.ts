/**
 * 云章 Windows 全桌面 Computer-Use 规划器与安全门禁（方案 B）。
 * 复用方案 A 的多模态 `chat_complete_v2`，驱动 Rust 原生 Win32 `desktop_*` 引擎，
 * 支持跨软件操作剪映、微信客户端、外部浏览器等任意 Windows 桌面窗口。
 */
import { isTauriEnv, saiosRpc } from "../../saios/saios-api";

export interface DesktopWindowInfo {
  hwnd: number;
  title: string;
  isForeground: boolean;
  width: number;
  height: number;
}

export type DesktopCaptureScope = "auto" | "active_window" | "full";

export interface DesktopRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface DesktopUiaElement {
  refId: string;
  name: string;
  controlType: string;
  xNorm: number;
  yNorm: number;
  widthNorm: number;
  heightNorm: number;
  globalXNorm: number;
  globalYNorm: number;
}

export interface DesktopScreenshotResult {
  dataUrl: string;
  screenWidth: number;
  screenHeight: number;
  activeWindow: string;
  scope?: string;
  captureRect?: DesktopRect;
  virtualRect?: DesktopRect;
  elements?: DesktopUiaElement[];
}

export type DesktopActionType =
  | "click"
  | "drag"
  | "move_window"
  | "type"
  | "paste"
  | "hotkey"
  | "scroll"
  | "focus_window"
  | "wait"
  | "done"
  | "ask_human";

export interface DesktopAgentAction {
  action: DesktopActionType;
  /** Windows UIA 交互控件编号（如 "u12"），命中后自动精准点击控件物理中心 */
  refId?: string;
  /** 0-1000 归一化截屏坐标（左上 0,0，右下 1000,1000），免疫 DPI 缩放 */
  x?: number;
  y?: number;
  toX?: number;
  toY?: number;
  button?: "left" | "right";
  doubleClick?: boolean;
  text?: string;
  pressEnter?: boolean;
  keys?: string[];
  deltaY?: number;
  windowTitle?: string;
  thought: string;
  summary: string;
}

export interface DesktopStepRecord {
  id: string;
  stepNo: number;
  action: DesktopActionType;
  summary: string;
  thought: string;
  status: "done" | "paused" | "failed";
  detail: string;
  clickPoint?: { x: number; y: number };
  createdAt: number;
}

export const desktopApi = {
  isSupported(): boolean {
    return isTauriEnv();
  },
  listWindows(): Promise<DesktopWindowInfo[]> {
    return saiosRpc<DesktopWindowInfo[]>("desktop_list_windows");
  },
  screenshot(
    maxWidth = 1600,
    quality = 76,
    showGrid = true,
    scope: DesktopCaptureScope = "auto",
    includeUia = true,
  ): Promise<DesktopScreenshotResult> {
    return saiosRpc<DesktopScreenshotResult>("desktop_screenshot", {
      maxWidth,
      quality,
      showGrid,
      scope,
      includeUia,
    });
  },
  focusWindow(titleQuery: string): Promise<string> {
    return saiosRpc<string>("desktop_focus_window", { titleQuery });
  },
  click(params: { xNorm: number; yNorm: number; button?: "left" | "right"; doubleClick?: boolean }): Promise<{ ok: boolean }> {
    return saiosRpc<{ ok: boolean }>("desktop_click", {
      xNorm: params.xNorm,
      yNorm: params.yNorm,
      button: params.button ?? "left",
      doubleClick: params.doubleClick ?? false,
    });
  },
  type(text: string, pressEnter = false): Promise<{ ok: boolean; chars: number }> {
    return saiosRpc<{ ok: boolean; chars: number }>("desktop_type", { text, pressEnter });
  },
  hotkey(keys: string[]): Promise<{ ok: boolean }> {
    return saiosRpc<{ ok: boolean }>("desktop_hotkey", { keys });
  },
  scroll(xNorm: number, yNorm: number, deltaY: number): Promise<{ ok: boolean }> {
    return saiosRpc<{ ok: boolean }>("desktop_scroll", { xNorm, yNorm, deltaY });
  },
  drag(fromX: number, fromY: number, toX: number, toY: number): Promise<{ ok: boolean }> {
    return saiosRpc<{ ok: boolean }>("desktop_drag", { fromX, fromY, toX, toY });
  },
  paste(text: string, pressEnter = false): Promise<{ ok: boolean; chars: number }> {
    return saiosRpc<{ ok: boolean; chars: number }>("desktop_paste", { text, pressEnter });
  },
  moveWindow(params: {
    titleQuery?: string;
    xNorm: number;
    yNorm: number;
    widthNorm?: number;
    heightNorm?: number;
  }): Promise<string> {
    return saiosRpc<string>("desktop_move_window", {
      titleQuery: params.titleQuery ?? null,
      xNorm: params.xNorm,
      yNorm: params.yNorm,
      widthNorm: params.widthNorm ?? null,
      heightNorm: params.heightNorm ?? null,
    });
  },
};

export function classifyDesktopActionRisk(action: DesktopAgentAction): {
  requiresApproval: boolean;
  reason: string;
} {
  const combined = `${action.summary} ${action.thought} ${action.text ?? ""} ${(action.keys ?? []).join("+")}`.toLowerCase();
  if (/发布|发表|投稿|发送消息|确认发送|群发/.test(combined)) {
    return { requiresApproval: true, reason: "即将触发对外发布或发送操作，请人工确认后放行" };
  }
  if (/删除|清空|格式化|卸载|付款|支付|转账|确认下单|shutdown|rm -rf|del /.test(combined)) {
    return { requiresApproval: true, reason: "检测到高危删除/支付/系统操作，必须人工确认" };
  }
  if (action.action === "hotkey") {
    const combo = (action.keys ?? []).map((k) => k.toLowerCase()).join("+");
    if (combo === "alt+f4" || combo.includes("delete")) {
      return { requiresApproval: true, reason: `即将执行高危快捷键（${combo}），请人工确认` };
    }
  }
  return { requiresApproval: false, reason: "" };
}

export function projectCaptureNormToGlobal(
  xNorm: number,
  yNorm: number,
  captureRect?: DesktopRect,
  virtualRect?: DesktopRect,
): { x: number; y: number } {
  const cx = Math.max(0, Math.min(1000, xNorm));
  const cy = Math.max(0, Math.min(1000, yNorm));
  if (!captureRect || !virtualRect || virtualRect.width <= 0 || virtualRect.height <= 0) {
    return { x: cx, y: cy };
  }
  const px = captureRect.left + (cx / 1000) * Math.max(1, captureRect.width);
  const py = captureRect.top + (cy / 1000) * Math.max(1, captureRect.height);
  const gx = Math.max(0, Math.min(1000, ((px - virtualRect.left) / virtualRect.width) * 1000));
  const gy = Math.max(0, Math.min(1000, ((py - virtualRect.top) / virtualRect.height) * 1000));
  return { x: gx, y: gy };
}

export function resolveDesktopActionTarget(
  action: DesktopAgentAction,
  screenshot?: DesktopScreenshotResult,
): {
  globalX?: number;
  globalY?: number;
  displayX?: number;
  displayY?: number;
  matchedElement?: DesktopUiaElement;
} {
  if (action.refId && screenshot?.elements?.length) {
    const cleanRef = action.refId.trim().replace(/^@/, "").toLowerCase();
    const matched = screenshot.elements.find((e) => e.refId.toLowerCase() === cleanRef);
    if (matched) {
      return {
        globalX: matched.globalXNorm,
        globalY: matched.globalYNorm,
        displayX: matched.xNorm,
        displayY: matched.yNorm,
        matchedElement: matched,
      };
    }
  }
  if (action.x !== undefined && action.y !== undefined) {
    const projected = projectCaptureNormToGlobal(
      action.x,
      action.y,
      screenshot?.captureRect,
      screenshot?.virtualRect,
    );
    return {
      globalX: projected.x,
      globalY: projected.y,
      displayX: action.x,
      displayY: action.y,
    };
  }
  return {};
}

const ALLOWED_DESKTOP_ACTIONS: DesktopActionType[] = [
  "click",
  "drag",
  "move_window",
  "type",
  "paste",
  "hotkey",
  "scroll",
  "focus_window",
  "wait",
  "done",
  "ask_human",
];

function normalizeDesktopAction(
  parsed: Partial<DesktopAgentAction>,
  fallbackThought = "",
): DesktopAgentAction {
  const action = ALLOWED_DESKTOP_ACTIONS.includes(parsed.action as DesktopActionType)
    ? (parsed.action as DesktopActionType)
    : "ask_human";

  const x =
    typeof parsed.x === "number" && Number.isFinite(parsed.x)
      ? Math.max(0, Math.min(1000, Math.round(parsed.x)))
      : undefined;
  const y =
    typeof parsed.y === "number" && Number.isFinite(parsed.y)
      ? Math.max(0, Math.min(1000, Math.round(parsed.y)))
      : undefined;
  const toX =
    typeof parsed.toX === "number" && Number.isFinite(parsed.toX)
      ? Math.max(0, Math.min(1000, Math.round(parsed.toX)))
      : undefined;
  const toY =
    typeof parsed.toY === "number" && Number.isFinite(parsed.toY)
      ? Math.max(0, Math.min(1000, Math.round(parsed.toY)))
      : undefined;
  const refId =
    typeof parsed.refId === "string" && parsed.refId.trim()
      ? parsed.refId.trim().replace(/^@/, "")
      : undefined;

  return {
    action,
    refId,
    x,
    y,
    toX,
    toY,
    button: parsed.button === "right" ? "right" : "left",
    doubleClick: Boolean(parsed.doubleClick),
    text: typeof parsed.text === "string" ? parsed.text : undefined,
    pressEnter: Boolean(parsed.pressEnter),
    keys: Array.isArray(parsed.keys) ? parsed.keys.map(String).filter(Boolean) : undefined,
    deltaY:
      typeof parsed.deltaY === "number" && Number.isFinite(parsed.deltaY)
        ? parsed.deltaY
        : undefined,
    windowTitle: typeof parsed.windowTitle === "string" ? parsed.windowTitle.trim() : undefined,
    thought: typeof parsed.thought === "string" ? parsed.thought.trim() : fallbackThought,
    summary:
      typeof parsed.summary === "string" && parsed.summary.trim()
        ? parsed.summary.trim()
        : `执行桌面 ${action}`,
  };
}

export function parsePlannedDesktopActions(raw: string): DesktopAgentAction[] {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)(?:```|$)/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf("{");
  if (start < 0) {
    throw new Error(`模型未返回合法的 JSON 桌面指令（原始回复：${trimmed.slice(0, 80) || "空"}）`);
  }
  const end = candidate.lastIndexOf("}");
  const rawSlice = end > start ? candidate.slice(start, end + 1) : `${candidate.slice(start)}}`;
  const repaired = rawSlice
    .replace(/,\s*([}\]])/g, "$1")
    .replace(/\r?\n/g, " ");

  let parsed: Partial<DesktopAgentAction> & { actions?: Partial<DesktopAgentAction>[] };
  try {
    parsed = JSON.parse(rawSlice) as Partial<DesktopAgentAction> & {
      actions?: Partial<DesktopAgentAction>[];
    };
  } catch {
    try {
      parsed = JSON.parse(repaired) as Partial<DesktopAgentAction> & {
        actions?: Partial<DesktopAgentAction>[];
      };
    } catch {
      throw new Error(`模型未返回合法的 JSON 桌面指令（原始回复：${trimmed.slice(0, 80) || "空"}）`);
    }
  }

  const rootThought = typeof parsed.thought === "string" ? parsed.thought.trim() : "";
  if (Array.isArray(parsed.actions) && parsed.actions.length > 0) {
    return parsed.actions
      .slice(0, 4)
      .map((item) => normalizeDesktopAction(item ?? {}, rootThought));
  }
  return [normalizeDesktopAction(parsed, rootThought)];
}

export function parsePlannedDesktopAction(raw: string): DesktopAgentAction {
  return parsePlannedDesktopActions(raw)[0];
}

const WINDOW_TITLE_ALIASES: Record<string, string[]> = {
  wechat: ["微信", "wechat", "weixin"],
  weixin: ["微信", "weixin", "wechat"],
  "微信": ["微信", "weixin", "wechat"],
  capcut: ["剪映", "capcut"],
  jianying: ["剪映", "capcut"],
  "剪映": ["剪映", "capcut"],
  notepad: ["记事本", "notepad"],
  "记事本": ["记事本", "notepad"],
  chrome: ["google chrome", "chrome"],
  edge: ["microsoft edge", "edge"],
  explorer: ["文件资源管理器", "explorer"],
  dingtalk: ["钉钉", "dingtalk"],
  feishu: ["飞书", "lark", "feishu"],
};

export function resolveDesktopWindowQuery(
  rawQuery: string,
  windows: DesktopWindowInfo[],
): string {
  const clean = rawQuery.trim();
  if (!clean) return clean;
  const lower = clean.toLowerCase();
  const direct = windows.find((w) => w.title.toLowerCase().includes(lower));
  if (direct) return direct.title;

  const aliases = WINDOW_TITLE_ALIASES[lower] ?? [];
  for (const alias of aliases) {
    const found = windows.find((w) => w.title.toLowerCase().includes(alias.toLowerCase()));
    if (found) return found.title;
  }
  return clean;
}

export async function planNextDesktopActions(params: {
  goal: string;
  screenshot: DesktopScreenshotResult;
  windows: DesktopWindowInfo[];
  attachedFiles: string[];
  draftTitle?: string;
  draftBody?: string;
  history: DesktopStepRecord[];
}): Promise<DesktopAgentAction[]> {
  let defaultProviderId: string | undefined;
  let defaultProviderModel: string | undefined;
  try {
    const mp = await saiosRpc<{
      defaultId?: string;
      providers?: { id: string; model: string; kind?: string }[];
    }>("model_providers");
    const list = mp?.providers ?? [];
    const chosen =
      (mp?.defaultId ? list.find((p) => p.id === mp.defaultId) : undefined) ??
      list.find((p) => (p.kind || "chat") === "chat");
    if (chosen?.id && chosen?.model) {
      defaultProviderId = chosen.id;
      defaultProviderModel = chosen.model;
    }
  } catch {
    // fallback to backend default
  }

  const winLines = params.windows
    .slice(0, 14)
    .map((w) => `- ${w.isForeground ? "[当前前台] " : ""}${w.title} (${w.width}x${w.height})`)
    .join("\n");
  const uiaLines = (params.screenshot.elements ?? [])
    .slice(0, 45)
    .map((el) => `[${el.refId}] ${el.controlType} "${el.name || "无标题"}" (${el.xNorm},${el.yNorm})`)
    .join("\n");
  const historyLines = params.history
    .slice(-8)
    .map((h) => `第${h.stepNo}步 [${h.action}/${h.status}] ${h.summary} -> ${h.detail}`)
    .join("\n");
  const assetHints = [
    params.draftTitle ? `云章标题：${params.draftTitle}` : "",
    params.draftBody ? `云章文案：${params.draftBody.slice(0, 240)}` : "",
    params.attachedFiles.length ? `云章本地作品路径：${params.attachedFiles.join(" ; ")}` : "",
  ].filter(Boolean);

  const scopeLabel =
    params.screenshot.scope === "active_window"
      ? `单窗口高清聚焦（${params.screenshot.activeWindow || "当前前台"}）`
      : "双屏全景";

  const messages = [
    {
      role: "system",
      content: `你是云章 Windows 全桌面 Computer-Use 智能体（UIA 控件树 + 视觉坐标混合引擎）。
截屏已叠加：① 前台窗口的 Windows UIA 交互控件红框（标有 u1..uN 编号）；② 10x10 橙色坐标标尺网格（100..900）。
只输出一行纯 JSON（不要 Markdown 代码块、不要多余解释），支持单步或确定性连招（最多 4 步）：
单步格式：{"thought":"观察与推理","summary":"一句话说明","action":"click|drag|move_window|type|paste|hotkey|scroll|focus_window|wait|done|ask_human","refId":"u12","x":500,"y":300,"toX":600,"toY":400,"button":"left","doubleClick":false,"text":"","pressEnter":false,"keys":["ctrl","v"],"deltaY":360,"windowTitle":"微信"}
连招格式：{"thought":"点击输入框并粘贴发送","actions":[{"summary":"点击输入框","action":"click","refId":"u8"},{"summary":"粘贴文本","action":"paste","text":"你好","pressEnter":true}]}
硬性规则：
1. 【优先使用 refId】点击目标若已被红框标注 u1..uN，必须优先传 "refId":"uN"（直接命中系统控件中心，100% 精准）；仅当目标在自绘区域（如剪映时间轴、无红框覆盖）时才用橙色标尺读取 (x, y)（0..1000）。
2. 【窗口切换与移动】切换已打开/最小化/托盘窗口优先用 action="focus_window"（windowTitle 原样复制真实窗口名如 "微信"、"剪映"）。如需把窗口拖到另一块屏幕或指定位置，既可用 action="drag"（从标题栏 (x,y) 拖到 (toX,toY)），也可用 action="move_window"（传 windowTitle 及目标左上角坐标 x,y，支持跨双屏瞬间精准移窗）。
3. 【高效连招】确定性连续动作（如点击输入框 → 粘贴文本 → 回车）可用 actions 数组一次返回（最多 4 步），减少等待；但切换窗口或打开新弹窗后必须停止连招，等待下次重新截图。
4. 【零丢字输入】输入长中文或本地文件路径优先用 action="paste"（剪贴板 Ctrl+V 粘贴）。
5. 【安全门禁】遇到扫码登录、验证码、支付密码、系统 UAC 弹窗时必须立刻返回 action="ask_human"；目标已完成返回 action="done"。`,
    },
    {
      role: "user",
      content: [
        `用户目标：${params.goal}`,
        `截屏模式：${scopeLabel}，图像分辨率：${params.screenshot.screenWidth}x${params.screenshot.screenHeight}，前台窗口：${params.screenshot.activeWindow || "未知"}`,
        uiaLines ? `\n当前前台窗口已识别的 UIA 交互控件（可直接用 refId 点击）：\n${uiaLines}` : "",
        winLines ? `\n当前已打开的桌面窗口：\n${winLines}` : "",
        assetHints.length ? `\n云章带入的作品上下文：\n${assetHints.join("\n")}` : "",
        historyLines ? `\n已执行步骤：\n${historyLines}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
    },
  ];

  let lastRaw = "";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const reqMessages =
      attempt === 0
        ? messages
        : [
            ...messages,
            { role: "assistant", content: lastRaw.slice(0, 300) },
            {
              role: "user",
              content:
                '上一次输出不是合法 JSON。请立刻只输出一行纯 JSON（以 { 开头以 } 结尾，不要解释、不要代码块），例如：{"thought":"点击搜索框","summary":"点击搜索框","action":"click","refId":"u3"}',
            },
          ];
    const resp = await saiosRpc<{ content?: string }>("chat_complete_v2", {
      messages: reqMessages,
      providerId: defaultProviderId ?? null,
      model: defaultProviderModel ?? null,
      maxTokens: null,
      temperature: 0.1,
      imageDataUrls: [params.screenshot.dataUrl],
    });
    lastRaw = resp?.content || "";
    try {
      return parsePlannedDesktopActions(lastRaw);
    } catch (err) {
      if (attempt === 1) throw err;
    }
  }
  return parsePlannedDesktopActions(lastRaw);
}

export async function planNextDesktopAction(params: {
  goal: string;
  screenshot: DesktopScreenshotResult;
  windows: DesktopWindowInfo[];
  attachedFiles: string[];
  draftTitle?: string;
  draftBody?: string;
  history: DesktopStepRecord[];
}): Promise<DesktopAgentAction> {
  const batch = await planNextDesktopActions(params);
  return batch[0];
}

export interface DesktopStepOutcome {
  status: "executed" | "done" | "paused" | "failed";
  pauseReason?: "approval" | "human";
  pauseMessage?: string;
  pendingAction?: DesktopAgentAction;
  detail: string;
}

export async function executePlannedDesktopAction(params: {
  action: DesktopAgentAction;
  approved?: boolean;
  windows?: DesktopWindowInfo[];
  screenshot?: DesktopScreenshotResult;
}): Promise<DesktopStepOutcome> {
  const { action, approved = false, windows = [], screenshot } = params;
  if (action.action === "done") {
    return { status: "done", detail: action.summary };
  }
  if (action.action === "ask_human") {
    return {
      status: "paused",
      pauseReason: "human",
      pauseMessage: action.summary || "当前步骤需要你亲自操作桌面，完成后点击「继续执行」。",
      pendingAction: action,
      detail: action.summary,
    };
  }
  const risk = classifyDesktopActionRisk(action);
  if (risk.requiresApproval && !approved) {
    return {
      status: "paused",
      pauseReason: "approval",
      pauseMessage: `${risk.reason}（动作：${action.summary}）`,
      pendingAction: action,
      detail: risk.reason,
    };
  }

  try {
    switch (action.action) {
      case "focus_window": {
        if (!action.windowTitle) return { status: "failed", detail: "缺少窗口名称关键词" };
        const resolved = resolveDesktopWindowQuery(action.windowTitle, windows);
        const matched = await desktopApi.focusWindow(resolved);
        return { status: "executed", detail: `已切换至窗口「${matched}」` };
      }
      case "click": {
        const target = resolveDesktopActionTarget(action, screenshot);
        if (target.globalX === undefined || target.globalY === undefined) {
          return { status: "failed", detail: "缺少有效的控件编号 (refId) 或归一化坐标 (x, y)" };
        }
        await desktopApi.click({
          xNorm: target.globalX,
          yNorm: target.globalY,
          button: action.button,
          doubleClick: action.doubleClick,
        });
        const verb = action.doubleClick ? "双击" : action.button === "right" ? "右键" : "点击";
        const targetLabel = target.matchedElement
          ? `控件 [${target.matchedElement.refId}] ${target.matchedElement.name || target.matchedElement.controlType}`
          : `坐标 (${action.x}, ${action.y})`;
        return {
          status: "executed",
          detail: `已${verb}${targetLabel}`,
        };
      }
      case "drag": {
        if (action.x === undefined || action.y === undefined || action.toX === undefined || action.toY === undefined) {
          return { status: "failed", detail: "拖拽缺少起点或终点坐标 (x, y, toX, toY)" };
        }
        const startPt = projectCaptureNormToGlobal(
          action.x,
          action.y,
          screenshot?.captureRect,
          screenshot?.virtualRect,
        );
        const endPt = projectCaptureNormToGlobal(
          action.toX,
          action.toY,
          screenshot?.captureRect,
          screenshot?.virtualRect,
        );
        await desktopApi.drag(startPt.x, startPt.y, endPt.x, endPt.y);
        return {
          status: "executed",
          detail: `已从 (${action.x}, ${action.y}) 拖拽至 (${action.toX}, ${action.toY})`,
        };
      }
      case "move_window": {
        if (action.x === undefined || action.y === undefined) {
          return { status: "failed", detail: "移动窗口缺少目标坐标 (x, y)" };
        }
        const resolvedTitle = action.windowTitle
          ? resolveDesktopWindowQuery(action.windowTitle, windows)
          : undefined;
        const moved = await desktopApi.moveWindow({
          titleQuery: resolvedTitle,
          xNorm: action.x,
          yNorm: action.y,
        });
        return {
          status: "executed",
          detail: `已将窗口「${moved}」移动至全屏坐标 (${action.x}, ${action.y})`,
        };
      }
      case "paste": {
        if (!action.text) return { status: "failed", detail: "缺少粘贴文本" };
        const res = await desktopApi.paste(action.text, action.pressEnter);
        return { status: "executed", detail: `已通过剪贴板粘贴 ${res.chars} 字${action.pressEnter ? "并回车" : ""}` };
      }
      case "type": {
        if (!action.text) return { status: "failed", detail: "缺少输入文本" };
        const res = await desktopApi.type(action.text, action.pressEnter);
        return { status: "executed", detail: `已输入 ${res.chars} 字${action.pressEnter ? "并回车" : ""}` };
      }
      case "hotkey": {
        if (!action.keys?.length) return { status: "failed", detail: "缺少快捷键组合" };
        await desktopApi.hotkey(action.keys);
        return { status: "executed", detail: `已按下快捷键 ${action.keys.join("+")}` };
      }
      case "scroll": {
        const sx = action.x ?? 500;
        const sy = action.y ?? 500;
        const dy = action.deltaY ?? 360;
        const projected = projectCaptureNormToGlobal(
          sx,
          sy,
          screenshot?.captureRect,
          screenshot?.virtualRect,
        );
        await desktopApi.scroll(projected.x, projected.y, dy);
        return { status: "executed", detail: `已在 (${sx}, ${sy}) 滚动 ${dy}` };
      }
      case "wait": {
        await new Promise((r) => setTimeout(r, 1500));
        return { status: "executed", detail: "已等待 1.5 秒" };
      }
      default:
        return { status: "failed", detail: `不支持的桌面动作：${action.action}` };
    }
  } catch (err) {
    return { status: "failed", detail: err instanceof Error ? err.message : String(err) };
  }
}
