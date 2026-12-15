import { describe, expect, it } from "vitest";
import {
  addNodeCommand,
  CommandHistory,
  reorderNodeCommand,
  updateNodeCommand,
} from "../../commands/command-stack";
import { parseDesignDocument, serializeDesignDocument } from "../migrations/migration";
import { parseSchemesJson } from "../../ai/creative-planner";
import { buildStoreZip } from "../../export/zip-store";
import { createDesignDocument } from "../schema/document.schema";
import type { TextNode } from "../schema/node.schema";

describe("DesignDocument Core", () => {
  it("roundtrips serialization without data drift", () => {
    const doc = createDesignDocument({
      id: "doc-perfume",
      projectId: "proj-1",
      title: "香水新品海报",
      width: 1080,
      height: 1440,
      children: [
        {
          id: "layer-title",
          type: "text",
          name: "主标题",
          visible: true,
          locked: false,
          opacity: 1,
          blendMode: "normal",
          text: "鎏金之境 · 新品发布",
          transform: { x: 80, y: 120, width: 800, height: 120, rotation: 0 },
          style: {
            fontFamily: "PingFang SC",
            fontSize: 64,
            fontWeight: 700,
            color: "#171B1F",
            lineHeight: 1.3,
            letterSpacing: 2,
            textAlign: "left",
          },
        },
      ],
    });

    const json1 = serializeDesignDocument(doc);
    const parsed = parseDesignDocument(json1);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(serializeDesignDocument(parsed.document)).toBe(json1);
    }
  });

  it("refuses unknown higher schemaVersion to prevent silent overwrite", () => {
    const future = JSON.stringify({
      schemaVersion: 99,
      id: "doc-future",
      projectId: "proj-1",
      title: "未来工程",
      canvas: { width: 1024, height: 1024, unit: "px", background: "#fff", colorSpace: "sRGB" },
      children: [],
      metadata: { createdAt: 1, updatedAt: 1, revision: 1 },
    });
    const res = parseDesignDocument(future);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain("v99");
    }
  });

  it("supports CommandHistory add, update, reorder, undo and redo", () => {
    let doc = createDesignDocument({ title: "撤销测试" });
    const history = new CommandHistory();

    const t1: TextNode = {
      id: "t1",
      type: "text",
      name: "标题1",
      visible: true,
      locked: false,
      opacity: 1,
      blendMode: "normal",
      text: "初版",
      transform: { x: 10, y: 20, width: 200, height: 60, rotation: 0 },
      style: {
        fontFamily: "PingFang SC",
        fontSize: 32,
        fontWeight: 600,
        color: "#000000",
        lineHeight: 1.35,
        letterSpacing: 0,
        textAlign: "left",
      },
    };
    const t2: TextNode = { ...t1, id: "t2", name: "标题2", text: "副标题" };

    doc = history.execute(doc, addNodeCommand(t1));
    doc = history.execute(doc, addNodeCommand(t2));
    expect(doc.children.map((c) => c.id)).toEqual(["t1", "t2"]);

    doc = history.execute(doc, reorderNodeCommand(0, 1));
    expect(doc.children.map((c) => c.id)).toEqual(["t2", "t1"]);

    doc = history.execute(doc, updateNodeCommand("t1", t1, { ...t1, text: "已修改" }));
    expect((doc.children[1] as TextNode).text).toBe("已修改");

    doc = history.undo(doc);
    expect((doc.children[1] as TextNode).text).toBe("初版");

    doc = history.undo(doc);
    expect(doc.children.map((c) => c.id)).toEqual(["t1", "t2"]);

    doc = history.redo(doc);
    expect(doc.children.map((c) => c.id)).toEqual(["t2", "t1"]);
  });

  it("builds valid uncompressed OpenRaster-compatible STORE zip", () => {
    const enc = new TextEncoder();
    const zip = buildStoreZip([
      { name: "mimetype", data: enc.encode("image/openraster") },
      { name: "stack.xml", data: enc.encode("<image />") },
    ]);
    // Local file header PK\x03\x04
    expect(zip[0]).toBe(0x50);
    expect(zip[1]).toBe(0x4b);
    expect(zip[2]).toBe(0x03);
    expect(zip[3]).toBe(0x04);
    const asText = new TextDecoder().decode(zip);
    expect(asText).toContain("mimetypeimage/openraster");
    expect(asText).toContain("stack.xml");
  });

  it("parses 3 visual schemes while stripping thinking blocks", () => {
    const raw = `<think>先分析受众</think>
    [{"name":"极简奢华","style":"极简艺术摄影","palette":["#171B1F","#E6E3DC"],"bgPrompt":"香水瓶极简留白","headline":"鎏金之境","subheadline":"2026 限定"}]`;
    const schemes = parseSchemesJson(raw);
    expect(schemes).toHaveLength(1);
    expect(schemes[0].name).toBe("极简奢华");
    expect(schemes[0].headline).toBe("鎏金之境");
  });

  it("keeps cross-media source metadata through parse and serialize", () => {
    const doc = createDesignDocument({ id: "doc-handoff", projectId: "proj-1", title: "来源图" });
    doc.source = { workKey: "image:img-1", version: "h-abc123" };
    const roundtrip = parseDesignDocument(serializeDesignDocument(doc));
    expect(roundtrip.ok).toBe(true);
    if (roundtrip.ok) {
      expect(roundtrip.document.source).toEqual({ workKey: "image:img-1", version: "h-abc123" });
    }
  });
});
