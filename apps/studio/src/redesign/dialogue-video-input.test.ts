import { afterEach, describe, expect, it, vi } from "vitest";
import { buildChatVideoRequest, candidateToImageReference, consumePendingVideoResumeDraft, savePendingVideoResumeDraft } from "./dialogue-video-input";

const storage = new Map<string, string>();
const sessionStorageMock = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); },
  removeItem: (key: string) => { storage.delete(key); },
};

afterEach(() => {
  storage.clear();
  vi.unstubAllGlobals();
});

describe("新对话视频任务输入", () => {
  it("把选中图片来源、参数和单次幂等键传给既有视频路由", () => {
    expect(buildChatVideoRequest("把这张做成视频", [{
      name: "第 2 张",
      path: "C:/data/source.png",
      url: "/asset/source.png",
      messageId: "message-2",
      mediaId: "media-2",
    }], { forceVideo: true, durationSecs: 5, ratio: "16:9" }, "video-request-1")).toEqual({
      content: "把这张做成视频",
      attachedImages: ["C:/data/source.png"],
      attachedLabel: "第 2 张",
      attachedMessageId: "message-2",
      attachedMediaId: "media-2",
      durationSecs: 5,
      ratio: "16:9",
      forceVideo: true,
      idempotencyKey: "video-request-1",
    });
  });

  it("空白的普通参考图发送不自动变成视频任务", () => {
    expect(buildChatVideoRequest("", [{ name: "source.png", path: "C:/data/source.png", url: "/asset/source.png" }], {}, "key").content).toBe("");
    expect(buildChatVideoRequest("", [{ name: "source.png", path: "C:/data/source.png", url: "/asset/source.png" }], { forceVideo: true }, "key").content).toContain("短视频");
  });

  it("只允许使用已完成且文件存在的候选图", () => {
    expect(candidateToImageReference({ messageId: "m1", mediaId: "i1", kind: "image", index: 1, batchNo: 1, label: "第 1 张", filePath: "C:/i1.png", status: "done", fileMissing: false })).toMatchObject({
      path: "C:/i1.png",
      messageId: "m1",
      mediaId: "i1",
    });
    expect(candidateToImageReference({ messageId: "m2", mediaId: "i2", kind: "image", index: 2, batchNo: 1, label: "第 2 张", filePath: "C:/i2.png", status: "running", fileMissing: false })).toBeNull();
    expect(candidateToImageReference({ messageId: "m3", mediaId: "i3", kind: "image", index: 3, batchNo: 1, label: "第 3 张", filePath: "C:/i3.png", status: "done", fileMissing: true })).toBeNull();
  });

  it("跨设置页往返仅暂存安全的提示词和持久图片路径，并且只消费一次", () => {
    vi.stubGlobal("window", { sessionStorage: sessionStorageMock });
    const saved = savePendingVideoResumeDraft({
      version: 1,
      threadId: "thread-1",
      content: "把这张图做成 5 秒视频",
      refs: [{ name: "源图", path: "C:/assets/source.png", url: "blob:temporary", messageId: "message-1", mediaId: "media-1" }],
      options: { forceVideo: true, durationSecs: 5, ratio: "16:9" },
      kind: "config",
      message: "请先配置视频服务。",
    });

    expect(saved).toBe(true);
    const restored = consumePendingVideoResumeDraft();
    expect(restored).toMatchObject({
      threadId: "thread-1",
      content: "把这张图做成 5 秒视频",
      refs: [{ name: "源图", path: "C:/assets/source.png", url: "C:/assets/source.png", messageId: "message-1", mediaId: "media-1" }],
      options: { forceVideo: true, durationSecs: 5, ratio: "16:9" },
      kind: "config",
    });
    expect(consumePendingVideoResumeDraft()).toBeNull();
  });

  it("不暂存没有持久路径、超限或损坏的恢复数据", () => {
    vi.stubGlobal("window", { sessionStorage: sessionStorageMock });
    const invalid = savePendingVideoResumeDraft({
      version: 1,
      threadId: "thread-1",
      content: "继续生成",
      refs: [{ name: "临时图", url: "blob:temporary" }],
      options: {},
      kind: "approval",
      message: "审批",
    });
    expect(invalid).toBe(false);
    storage.set("yuncai:dialogue-video-resume:v1", "not-json");
    expect(consumePendingVideoResumeDraft()).toBeNull();
  });

  it("显式选择 Wan2.2 / Cosmos3 视频引擎时透传 videoEngine，自动模式不注入多余字段", () => {
    const wanReq = buildChatVideoRequest(
      "蒸汽上升",
      [{ name: "源图", path: "C:/data/source.png", url: "/asset/source.png" }],
      { forceVideo: true, videoEngine: "scnet_wan22" },
      "video-wan-1",
    );
    expect(wanReq.videoEngine).toBe("scnet_wan22");

    const autoReq = buildChatVideoRequest(
      "蒸汽上升",
      [{ name: "源图", path: "C:/data/source.png", url: "/asset/source.png" }],
      { forceVideo: true, videoEngine: "auto" },
      "video-auto-1",
    );
    expect("videoEngine" in autoReq).toBe(false);
  });
});
