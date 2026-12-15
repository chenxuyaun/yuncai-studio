import { describe, expect, it } from "vitest";
import {
  canRegenerate,
  canReuseRequestId,
  classifySendError,
  shouldSubmitOnEnter,
  stableRequestId,
  stopUiText,
} from "./dialogue-input";

describe("对话输入与发送规则", () => {
  it("中文输入法选字时 Enter 不发送，Shift+Enter 不发送", () => {
    expect(shouldSubmitOnEnter({ key: "Enter", shiftKey: false }, true)).toBe(false);
    expect(
      shouldSubmitOnEnter({ key: "Enter", shiftKey: false, nativeEvent: { isComposing: true } }, false),
    ).toBe(false);
    expect(shouldSubmitOnEnter({ key: "Enter", shiftKey: false, keyCode: 229 }, false)).toBe(false);
    expect(shouldSubmitOnEnter({ key: "Enter", shiftKey: true }, false)).toBe(false);
    expect(shouldSubmitOnEnter({ key: "a", shiftKey: false }, false)).toBe(false);
    expect(shouldSubmitOnEnter({ key: "Enter", shiftKey: false }, false)).toBe(true);
  });

  it("同一会话同一段文字得到同一个请求 ID，内容或会话变了才换", () => {
    const a = stableRequestId("dlg-1", "帮我做分镜草稿");
    expect(stableRequestId("dlg-1", "帮我做分镜草稿")).toBe(a);
    expect(stableRequestId("dlg-1", "帮我做另一件事")).not.toBe(a);
    expect(stableRequestId("dlg-2", "帮我做分镜草稿")).not.toBe(a);
  });

  it("重试复用请求 ID，但已确认成功或换了内容就不再复用", () => {
    const previous = { threadId: "dlg-1", text: "同一句话", key: "k1", accepted: false };
    expect(canReuseRequestId(previous, "dlg-1", "同一句话")).toBe(true);
    expect(canReuseRequestId(previous, "dlg-1", "同一句话 ")).toBe(true);
    expect(canReuseRequestId({ ...previous, accepted: true }, "dlg-1", "同一句话")).toBe(false);
    expect(canReuseRequestId(previous, "dlg-2", "同一句话")).toBe(false);
    expect(canReuseRequestId(previous, "dlg-1", "改了内容")).toBe(false);
    expect(canReuseRequestId(null, "dlg-1", "同一句话")).toBe(false);
  });

  it("把失败分成请求被拒绝、连接失败、模型失败和接收中断", () => {
    expect(classifySendError({ message: "Failed to fetch", isNetwork: true }).kind).toBe("connect");
    expect(classifySendError({ message: "", code: "PROJECT_NOT_FOUND" }).kind).toBe("rejected");
    expect(classifySendError({ message: "", code: "CROSS_PROJECT_DENIED" }).kind).toBe("rejected");
    expect(classifySendError({ message: "", code: "TICKET_CONSUMED" }).kind).toBe("rejected");
    expect(classifySendError({ message: "对话请求失败（本地Mock对话）：HTTP 500" }).kind).toBe("model");
    expect(classifySendError({ message: "读取流式响应中断：connection reset" }).kind).toBe("interrupted");
    expect(classifySendError({ message: "" }).kind).toBe("unknown");
    // 每个失败都必须给出可行动的下一步，而不是只有一句「失败」
    for (const input of [{ message: "Failed to fetch" }, { message: "", code: "PROJECT_NOT_FOUND" }, { message: "对话请求失败" }]) {
      const failure = classifySendError(input);
      expect(failure.title.length).toBeGreaterThan(0);
      expect(failure.detail.length).toBeGreaterThan(0);
    }
  });

  it("只有没有副作用的纯文本回复可以重新生成", () => {
    expect(canRegenerate({ role: "assistant", deliveryStatus: "reply_only" })).toBe(true);
    expect(canRegenerate({ role: "assistant", deliveryStatus: "stopped" })).toBe(true);
    expect(canRegenerate({ role: "assistant", deliveryStatus: "" })).toBe(true);
    expect(canRegenerate({ role: "assistant", deliveryStatus: "artifact_verified" })).toBe(false);
    expect(canRegenerate({ role: "assistant", deliveryStatus: "awaiting_approval", pendingApproval: {} })).toBe(false);
    expect(canRegenerate({ role: "assistant", deliveryStatus: "reply_only", artifacts: [{}] })).toBe(false);
    expect(canRegenerate({ role: "user", deliveryStatus: "reply_only" })).toBe(false);
  });

  it("停止能力分三档：只会请求后端 / 只能停止接收 / 后端已停止", () => {
    expect(stopUiText("backend-request", "streaming").button).toBe("停止生成");
    expect(stopUiText("backend-request", "streaming").hint).toContain("保留");
    expect(stopUiText("backend-request", "stopping").button).toBe("已请求停止…");
    expect(stopUiText("client-only", "stopped").button).toBe("停止接收");
    expect(stopUiText("client-only", "stopped").status).toContain("后端可能还在生成");
    expect(stopUiText("backend-stopped", "stopped").button).toBe("后端已停止");
    expect(stopUiText("backend-stopped", "stopped").status).toContain("保留收到的内容");
  });
});
