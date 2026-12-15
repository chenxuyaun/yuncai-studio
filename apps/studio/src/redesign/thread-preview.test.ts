import { describe, expect, it } from "vitest";
import type { DialogueThread } from "../saios/saios-api";
import { resolveThreadCoverPreview } from "./thread-preview";

function makeThread(messages: DialogueThread["messages"]): DialogueThread {
  return {
    id: "dlg-test",
    title: "测试会话",
    model: "auto/glm-5.3-flash",
    updatedAt: 1_700_000_000,
    messages,
  };
}

describe("resolveThreadCoverPreview", () => {
  it("returns undefined for pure text threads without fabricating covers", () => {
    const thread = makeThread([
      {
        id: "m1",
        role: "user",
        content: "你好",
        model: "auto/glm-5.3-flash",
        latencyMs: 0,
        totalTokens: 0,
        createdAt: 1,
      },
      {
        id: "m2",
        role: "assistant",
        content: "你好，有什么可以帮你？",
        model: "auto/glm-5.3-flash",
        latencyMs: 120,
        totalTokens: 20,
        createdAt: 2,
      },
    ]);

    expect(resolveThreadCoverPreview(thread)).toBeUndefined();
  });

  it("ignores failed or missing image media", () => {
    const thread = makeThread([
      {
        id: "m1",
        role: "assistant",
        content: "出图",
        model: "auto/glm-5.3-flash",
        latencyMs: 100,
        totalTokens: 10,
        createdAt: 1,
        media: [
          {
            id: "img-fail",
            index: 1,
            kind: "image",
            status: "failed",
            filePath: "images/failed.png",
            prompt: "x",
            ratio: "1:1",
            longEdge: 1024,
          },
          {
            id: "img-missing",
            index: 2,
            kind: "image",
            status: "done",
            filePath: "images/deleted.png",
            fileMissing: true,
            prompt: "x",
            ratio: "1:1",
            longEdge: 1024,
          },
        ],
      },
    ]);

    expect(resolveThreadCoverPreview(thread)).toBeUndefined();
  });

  it("returns static poster and videoSrc for done I2V video media", () => {
    const thread = makeThread([
      {
        id: "m1",
        role: "assistant",
        content: "已生成视频",
        model: "auto/glm-5.3-flash",
        latencyMs: 100,
        totalTokens: 10,
        createdAt: 1,
        media: [
          {
            id: "vid-1",
            index: 1,
            kind: "video",
            status: "done",
            filePath: "videos/shot1.mp4",
            sourceImagePath: "images/source1.png",
            prompt: "推进镜头",
            ratio: "16:9",
            longEdge: 1024,
          },
        ],
      },
    ]);

    const preview = resolveThreadCoverPreview(thread);
    expect(preview).toEqual({
      kind: "video",
      cover: "/api/saios/asset?path=images%2Fsource1.png",
      videoSrc: "/api/saios/asset?path=videos%2Fshot1.mp4",
    });
  });

  it("falls back to videoSrc without poster when done video has no sourceImagePath", () => {
    const thread = makeThread([
      {
        id: "m1",
        role: "assistant",
        content: "视频",
        model: "auto/glm-5.3-flash",
        latencyMs: 100,
        totalTokens: 10,
        createdAt: 1,
        media: [
          {
            id: "vid-2",
            index: 1,
            kind: "video",
            status: "done",
            filePath: "videos/direct.mp4",
            prompt: "直接生成视频",
            ratio: "16:9",
            longEdge: 1024,
          },
        ],
      },
    ]);

    const preview = resolveThreadCoverPreview(thread);
    expect(preview).toEqual({
      kind: "video",
      cover: undefined,
      videoSrc: "/api/saios/asset?path=videos%2Fdirect.mp4",
    });
  });

  it("returns running video preview when only an in-flight video exists", () => {
    const thread = makeThread([
      {
        id: "m1",
        role: "assistant",
        content: "生成中",
        model: "auto/glm-5.3-flash",
        latencyMs: 100,
        totalTokens: 10,
        createdAt: 1,
        media: [
          {
            id: "vid-run",
            index: 1,
            kind: "video",
            status: "running",
            sourceImagePath: "images/keyframe.png",
            prompt: "生成视频",
            ratio: "16:9",
            longEdge: 1024,
          },
        ],
      },
    ]);

    expect(resolveThreadCoverPreview(thread)).toEqual({
      kind: "video",
      cover: "/api/saios/asset?path=images%2Fkeyframe.png",
      running: true,
    });
  });

  it("prefers completed media over a newer running placeholder when an older result exists", () => {
    const thread = makeThread([
      {
        id: "m1",
        role: "assistant",
        content: "第一版",
        model: "auto/glm-5.3-flash",
        latencyMs: 100,
        totalTokens: 10,
        createdAt: 1,
        media: [
          {
            id: "img-done",
            index: 1,
            kind: "image",
            status: "done",
            filePath: "images/v1.png",
            prompt: "v1",
            ratio: "1:1",
            longEdge: 1024,
          },
        ],
      },
      {
        id: "m2",
        role: "assistant",
        content: "第二版生成中",
        model: "auto/glm-5.3-flash",
        latencyMs: 100,
        totalTokens: 10,
        createdAt: 2,
        media: [
          {
            id: "img-run",
            index: 1,
            kind: "image",
            status: "running",
            prompt: "v2",
            ratio: "1:1",
            longEdge: 1024,
          },
        ],
      },
    ]);

    expect(resolveThreadCoverPreview(thread)).toEqual({
      kind: "image",
      cover: "/api/saios/asset?path=images%2Fv1.png",
    });
  });
});
