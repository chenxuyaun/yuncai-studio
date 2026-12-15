import { z } from "zod";

export const TransformSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().min(1),
  height: z.number().finite().min(1),
  rotation: z.number().finite().default(0),
});

export const BlendModeSchema = z.enum([
  "normal",
  "multiply",
  "screen",
  "overlay",
  "darken",
  "lighten",
]);

const BaseNodeFields = {
  id: z.string().min(1),
  name: z.string().min(1),
  visible: z.boolean().default(true),
  locked: z.boolean().default(false),
  opacity: z.number().min(0).max(1).default(1),
  blendMode: BlendModeSchema.default("normal"),
  transform: TransformSchema,
  maskAssetId: z.string().optional(),
};

export const ImageNodeSchema = z.object({
  ...BaseNodeFields,
  type: z.literal("image"),
  assetId: z.string().min(1),
  /** 可选直接路径（兼容尚未入 CAS 的本地过渡路径） */
  src: z.string().optional(),
  crop: z
    .object({
      x: z.number().finite(),
      y: z.number().finite(),
      width: z.number().finite().min(1),
      height: z.number().finite().min(1),
    })
    .optional(),
  aiSource: z
    .object({
      prompt: z.string().optional(),
      model: z.string().optional(),
      jobId: z.string().optional(),
      /** 英文提示词与资源版本：手绘工作台记录生成时的完整配方（Phase 3）。 */
      promptEn: z.string().optional(),
      resourceVersion: z.string().optional(),
      styleId: z.string().optional(),
      layoutId: z.string().optional(),
      colorId: z.string().optional(),
      usage: z.string().optional(),
    })
    .optional(),
});

export const TextNodeSchema = z.object({
  ...BaseNodeFields,
  type: z.literal("text"),
  text: z.string(),
  style: z.object({
    fontFamily: z.string().default("PingFang SC, Microsoft YaHei, sans-serif"),
    fontSize: z.number().min(6).max(512).default(36),
    fontWeight: z.union([z.number(), z.string()]).default(600),
    color: z.string().default("#171B1F"),
    lineHeight: z.number().min(0.8).max(4).default(1.35),
    letterSpacing: z.number().finite().default(0),
    textAlign: z.enum(["left", "center", "right"]).default("left"),
  }),
});

export const ShapeNodeSchema = z.object({
  ...BaseNodeFields,
  type: z.literal("shape"),
  shapeKind: z.enum(["rect", "ellipse", "line"]).default("rect"),
  fill: z.string().default("#F05A36"),
  stroke: z.string().optional(),
  strokeWidth: z.number().min(0).default(0),
  cornerRadius: z.number().min(0).default(0),
});

export const MaskNodeSchema = z.object({
  ...BaseNodeFields,
  type: z.literal("mask"),
  assetId: z.string().min(1),
  inverted: z.boolean().default(false),
});

export type ImageNode = z.infer<typeof ImageNodeSchema>;
export type TextNode = z.infer<typeof TextNodeSchema>;
export type ShapeNode = z.infer<typeof ShapeNodeSchema>;
export type MaskNode = z.infer<typeof MaskNodeSchema>;

export type GroupNode = z.infer<typeof BaseGroupSchema> & {
  children: DesignNode[];
};

const BaseGroupSchema = z.object({
  ...BaseNodeFields,
  type: z.literal("group"),
});

export type DesignNode = ImageNode | TextNode | ShapeNode | MaskNode | GroupNode;

export const DesignNodeSchema: z.ZodType<DesignNode> = z.lazy(() =>
  z.discriminatedUnion("type", [
    ImageNodeSchema,
    TextNodeSchema,
    ShapeNodeSchema,
    MaskNodeSchema,
    BaseGroupSchema.extend({
      children: z.array(DesignNodeSchema).default([]),
    }),
  ]),
);
