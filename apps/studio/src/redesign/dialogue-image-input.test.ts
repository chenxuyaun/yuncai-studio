import { describe, expect, it } from "vitest";
import { buildChatImageRequest, buildChatVisionRequest } from "./dialogue-image-input";

describe("新对话图片任务输入", () => {
  it("保留上传图路径并为新会话生成安全的默认描述", () => {
    expect(buildChatImageRequest("thread-a", "  ", [{
      name: "reference.png",
      url: "/asset/reference.png",
      path: "C:/data/reference.png",
    }])).toMatchObject({
      content: "基于这张参考图创作一张新图",
      attachedImages: ["C:/data/reference.png"],
      attachedLabel: "reference.png",
      attachedMessageId: null,
      attachedMediaId: null,
    });
  });

  it("引用已有生成图时生成改图描述并携带来源消息和媒体 ID", () => {
    expect(buildChatImageRequest("thread-a", "再暖一点", [{
      name: "第 1 张",
      url: "/asset/image.png",
      path: "C:/data/image.png",
      messageId: "message-a",
      mediaId: "media-a",
    }])).toMatchObject({
      content: "再暖一点",
      attachedImages: ["C:/data/image.png"],
      attachedLabel: "第 1 张",
      attachedMessageId: "message-a",
      attachedMediaId: "media-a",
    });
  });

  it("请求 ID 会随参考图路径变化，并兼容多图但不伪造单图来源", () => {
    const first = buildChatImageRequest("thread-a", "生成一个新版本", [
      { name: "A", url: "a", path: "C:/a.png" },
      { name: "B", url: "b", path: "C:/b.png" },
    ]);
    const second = buildChatImageRequest("thread-a", "生成一个新版本", [
      { name: "A", url: "a", path: "C:/a.png" },
      { name: "C", url: "c", path: "C:/c.png" },
    ]);

    expect(first.attachedImages).toEqual(["C:/a.png", "C:/b.png"]);
    expect(first.attachedLabel).toBeNull();
    expect(first.attachedMessageId).toBeNull();
    expect(first.idempotencyKey).not.toBe(second.idempotencyKey);
  });
});

describe("新对话图片理解输入", () => {
  it("图片单独发送时提供明确的描述请求并绑定附件路径", () => {
    expect(buildChatVisionRequest("thread-a", "  ", [{
      name: "reference.png",
      url: "/asset/reference.png",
      path: "C:/data/reference.png",
    }])).toMatchObject({
      content: "请描述图片中的主要内容，并指出你不确定的地方。",
      attachedImages: ["C:/data/reference.png"],
    });
  });

  it("幂等键同时包含提问与图片集合，避免两张不同的图互相去重", () => {
    const first = buildChatVisionRequest("thread-a", "这张图里有什么？", [{ name: "A", url: "a", path: "C:/a.png" }]);
    const second = buildChatVisionRequest("thread-a", "这张图里有什么？", [{ name: "B", url: "b", path: "C:/b.png" }]);
    expect(first.idempotencyKey).not.toBe(second.idempotencyKey);
  });
});
