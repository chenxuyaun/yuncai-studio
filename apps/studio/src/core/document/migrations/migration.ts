import { parseBoard, type CanvasBoard } from "../../../lib/canvasTypes";
import {
  createDesignDocument,
  DESIGN_DOCUMENT_SCHEMA_VERSION,
  DesignDocumentSchema,
  type DesignDocument,
} from "../schema/document.schema";
import type { DesignNode } from "../schema/node.schema";

export type ParseResult =
  | { ok: true; document: DesignDocument; migratedFrom?: "legacy-canvas" }
  | { ok: false; error: string };

/**
 * 解析并校验 DesignDocument：
 * - 拒绝静默覆盖高于当前支持的 schemaVersion；
 * - 兼容把旧版 CanvasBoard 迁移为标准 DesignDocument。
 */
export function parseDesignDocument(rawText: string): ParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(rawText);
  } catch (err) {
    return { ok: false, error: `工程文件不是有效 JSON：${err instanceof Error ? err.message : String(err)}` };
  }

  if (!raw || typeof raw !== "object") {
    return { ok: false, error: "工程文件内容为空或格式无效" };
  }

  const obj = raw as Record<string, unknown>;
  if (obj.yuncaiCanvas === true) {
    const legacy = parseBoard(rawText);
    if (!legacy) return { ok: false, error: "旧版画布文件已损坏，无法迁移" };
    return {
      ok: true,
      document: migrateLegacyCanvasBoard(legacy),
      migratedFrom: "legacy-canvas",
    };
  }

  const version = typeof obj.schemaVersion === "number" ? obj.schemaVersion : 0;
  if (version > DESIGN_DOCUMENT_SCHEMA_VERSION) {
    return {
      ok: false,
      error: `工程版本 v${version} 高于当前支持的 v${DESIGN_DOCUMENT_SCHEMA_VERSION}，已拒绝打开以防覆盖丢失数据`,
    };
  }
  if (version < 1) {
    return { ok: false, error: "缺少有效的 schemaVersion 字段" };
  }

  const parsed = DesignDocumentSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error: `工程结构校验失败：${parsed.error.issues[0]?.message ?? "未知字段错误"}`,
    };
  }
  return { ok: true, document: parsed.data };
}

export function serializeDesignDocument(doc: DesignDocument): string {
  return JSON.stringify(doc, null, 2);
}

export function migrateLegacyCanvasBoard(board: CanvasBoard, projectId = "legacy"): DesignDocument {
  const sorted = [...board.nodes].sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));
  const children: DesignNode[] = [];

  for (const n of sorted) {
    if (n.kind === "image" && n.content) {
      children.push({
        id: n.id,
        type: "image",
        name: n.title || "图片图层",
        visible: true,
        locked: false,
        opacity: 1,
        blendMode: "normal",
        assetId: `legacy:${n.id}`,
        src: n.content,
        transform: { x: n.x, y: n.y, width: Math.max(1, n.width), height: Math.max(1, n.height), rotation: 0 },
        aiSource: n.prompt ? { prompt: n.prompt, model: n.model } : undefined,
      });
    } else if (n.kind === "text") {
      children.push({
        id: n.id,
        type: "text",
        name: n.title || "文字图层",
        visible: true,
        locked: false,
        opacity: 1,
        blendMode: "normal",
        text: n.content ?? "",
        transform: { x: n.x, y: n.y, width: Math.max(1, n.width), height: Math.max(1, n.height), rotation: 0 },
        style: {
          fontFamily: n.textStyle?.fontFamily ?? "PingFang SC, Microsoft YaHei, sans-serif",
          fontSize: n.textStyle?.fontSize ?? 28,
          fontWeight: n.textStyle?.fontWeight ?? 600,
          color: n.textStyle?.color ?? "#171B1F",
          lineHeight: 1.35,
          letterSpacing: 0,
          textAlign: n.textStyle?.align ?? "left",
        },
      });
    }
  }

  return createDesignDocument({
    id: board.id,
    projectId,
    title: board.title || "迁移工程",
    width: 1024,
    height: 1024,
    children,
  });
}
