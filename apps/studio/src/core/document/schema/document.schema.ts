import { z } from "zod";
import { DesignNodeSchema, type DesignNode } from "./node.schema";

export const DESIGN_DOCUMENT_SCHEMA_VERSION = 1;

export const DesignCanvasSchema = z.object({
  width: z.number().int().min(64).max(16384).default(1024),
  height: z.number().int().min(64).max(16384).default(1024),
  unit: z.literal("px").default("px"),
  background: z.string().default("#FFFFFF"),
  colorSpace: z.literal("sRGB").default("sRGB"),
});

export const DesignDocumentMetadataSchema = z.object({
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  revision: z.number().int().min(1).default(1),
});

export const DesignDocumentSchema = z.object({
  schemaVersion: z.number().int().min(1),
  id: z.string().min(1),
  projectId: z.string().min(1),
  title: z.string().min(1),
  canvas: DesignCanvasSchema,
  children: z.array(DesignNodeSchema).default([]),
  metadata: DesignDocumentMetadataSchema,
  /** 跨媒介来源（对话从生图创建时写入；普通工程没有该字段） */
  source: z
    .object({
      workKey: z.string().min(1),
      version: z.string().min(1),
    })
    .optional(),
});

export type DesignDocument = z.infer<typeof DesignDocumentSchema>;

export function createDesignDocument(params: {
  id?: string;
  projectId?: string;
  title?: string;
  width?: number;
  height?: number;
  background?: string;
  children?: DesignNode[];
}): DesignDocument {
  const now = Date.now();
  return DesignDocumentSchema.parse({
    schemaVersion: DESIGN_DOCUMENT_SCHEMA_VERSION,
    id: params.id || `doc-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    projectId: params.projectId || "default",
    title: (params.title || "未命名设计工程").trim(),
    canvas: {
      width: params.width ?? 1024,
      height: params.height ?? 1024,
      unit: "px",
      background: params.background ?? "#FFFFFF",
      colorSpace: "sRGB",
    },
    children: params.children ?? [],
    metadata: {
      createdAt: now,
      updatedAt: now,
      revision: 1,
    },
  });
}
