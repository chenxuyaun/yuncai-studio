/**
 * 对话中枢输入/发送的纯逻辑：输入法判定、请求 ID、错误归类与状态文案。
 *
 * 抽成纯函数是为了能在 Node 单测里直接验证（不渲染页面、不连后端），
 * 页面上只负责把结果接到状态和按钮上。
 */

/** 一次发送在界面上的相位。 */
export type SendPhase =
  | "idle"
  | "submitting" // 请求已发出，后端还没回执
  | "streaming" // 后端已接收并在生成
  | "stopping" // 已请求后端停止，等确认
  | "stopped" // 后端已停止
  | "completed" // 正常完成
  | "failed"; // 请求被拒/连接失败/模型失败，草稿保留

/** 停止能力的三档：真实能力不同，文案必须不同。 */
export type StopCapability = "backend-request" | "client-only" | "backend-stopped";

export interface KeyLike {
  key: string;
  shiftKey: boolean;
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: { isComposing?: boolean; keyCode?: number };
}

/**
 * Enter 是否应当发送。
 *
 * 中文/日文输入法选字时浏览器给的 Enter 也是 `Enter`，此时 `isComposing` 为真
 * （部分浏览器只给 `keyCode === 229`）。两种情况都不能发送。
 */
export function shouldSubmitOnEnter(event: KeyLike, compositionActive: boolean): boolean {
  if (event.key !== "Enter" || event.shiftKey) return false;
  const native = event.nativeEvent ?? {};
  if (compositionActive) return false;
  if (event.isComposing || native.isComposing) return false;
  if (event.keyCode === 229 || native.keyCode === 229) return false;
  return true;
}

/** 稳定请求 ID：同一会话 + 同一段文字 = 同一个 ID，重试复用，内容变了才换。 */
export function stableRequestId(threadId: string, text: string): string {
  const trimmed = text.trim();
  let hash = 5381;
  for (let i = 0; i < trimmed.length; i += 1) {
    hash = ((hash << 5) + hash + trimmed.charCodeAt(i)) | 0;
  }
  return `dlg-${threadId}-${(hash >>> 0).toString(36)}-${trimmed.length}`;
}

/** 这次发送可否复用上一次的请求 ID（只有「同一会话、同一原文、上次未确认成功」才复用）。 */
export function canReuseRequestId(
  previous: { threadId: string; text: string; key: string; accepted: boolean } | null,
  threadId: string,
  text: string,
): boolean {
  if (!previous || previous.accepted) return false;
  return previous.threadId === threadId && previous.text === text.trim();
}

/** 失败类型：决定按钮与恢复办法。 */
export type SendFailureKind = "rejected" | "connect" | "model" | "interrupted" | "unknown";

export interface SendFailure {
  kind: SendFailureKind;
  title: string;
  detail: string;
  retryable: boolean;
}

/**
 * 把 RPC/网络错误归类成用户能行动的四类：
 * 请求被拒绝、连接失败、模型执行失败、接收结果中断。
 */
export function classifySendError(
  input: { message?: string; code?: string; isNetwork?: boolean } | null | undefined,
): SendFailure {
  const message = (input?.message ?? "").trim();
  const code = (input?.code ?? "").trim();
  if (input?.isNetwork || /fetch|network|Failed to fetch|NetworkError|连不上|dns|ECONN/i.test(message)) {
    return {
      kind: "connect",
      title: "连接失败：没有拿到后端回执",
      detail:
        message ||
        "浏览器预览需要先启动本地后端（默认 127.0.0.1:8796）；桌面端请看下方「运行状态」里的后端指示。",
      retryable: true,
    };
  }
  if (code === "PROJECT_NOT_FOUND" || code === "THREAD_NOT_FOUND") {
    return {
      kind: "rejected",
      title: "这次发送被后端拒绝：会话或项目已不存在",
      detail: message || "项目可能已被删除。请重新选择项目或新建会话后再发。",
      retryable: false,
    };
  }
  if (code === "CROSS_PROJECT_DENIED") {
    return {
      kind: "rejected",
      title: "目标作品不属于当前项目",
      detail: message || "请在「目标作品」里重新选择属于当前项目的作品。",
      retryable: false,
    };
  }
  if (code === "VERSION_CONFLICT" || code === "TICKET_CONSUMED") {
    return {
      kind: "rejected",
      title: "审批状态已变化，需要重新确认",
      detail: message || "目标版本在你确认前变了。请刷新后重新发起，避免覆盖别人的改动。",
      retryable: false,
    };
  }
  if (/对话请求失败|连不上|HTTP \d{3}|模型|上游|超时/.test(message)) {
    return {
      kind: "model",
      title: "模型执行失败，草稿已留在输入框",
      detail: message,
      retryable: true,
    };
  }
  if (/中断|断开|取消|aborted/i.test(message)) {
    return {
      kind: "interrupted",
      title: "接收结果中断，已保留收到的部分",
      detail: message || "可以刷新会话查看后端是否已保存；不要重复提交付费任务。",
      retryable: true,
    };
  }
  return {
    kind: "unknown",
    title: "发送没有完成",
    detail: message || "错误信息为空；可先刷新会话确认后端是否已经收到，再决定是否重试。",
    retryable: true,
  };
}

/** 停止按钮与状态文案：能力不同就不写同一句话。 */
export function stopUiText(
  capability: StopCapability,
  phase: SendPhase,
): { button: string; status: string; hint: string } {
  // 只能停止接收时，绝不写成「后端已停止」——后端可能还在生成。
  if (capability === "client-only") {
    return {
      button: "停止接收",
      status: "已停止接收（后端可能还在生成）",
      hint: "只是不再接收增量；刷新会话可看到后端最终保存的版本。",
    };
  }
  if (capability === "backend-stopped" || phase === "stopped") {
    return {
      button: "后端已停止",
      status: "后端已停止，已保留收到的内容",
      hint: "后端确认停止；这条回答不会再增长。",
    };
  }
  if (phase === "stopping") {
    return {
      button: "已请求停止…",
      status: "已请求后端停止",
      hint: "等后端确认；确认前收到的内容都会保留。",
    };
  }
  return {
    button: "停止生成",
    status: "生成中",
    hint: "会请求后端停止，并保留已经收到的内容。",
  };
}

/** 这条回复能否「重新生成」：只有纯文本回复可以；带审批/产物/任务的回复不行。 */
export function canRegenerate(msg: {
  role: string;
  deliveryStatus?: string | null;
  pendingApproval?: unknown;
  artifacts?: unknown[] | null;
}): boolean {
  if (msg.role !== "assistant") return false;
  if (msg.pendingApproval) return false;
  if ((msg.artifacts?.length ?? 0) > 0) return false;
  const status = msg.deliveryStatus ?? "";
  return ["", "reply_only", "stopped", "failed", "cancelled", "rejected"].includes(status);
}
