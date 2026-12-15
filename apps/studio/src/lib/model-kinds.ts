/**
 * 模型类型目录（单一事实来源）。
 *
 * 一处定义「有哪些类型、叫什么、能不能被云章用上」：
 * - harness 只认 `chat`（下单/评测）；
 * - 画布与生成页目前用「设置 → 图片服务 / 火山方舟」出图，所以 image/edit/video 先登记；
 * - embedding / rerank 暂时没有消费方，标成「仅登记」，不假装能用；
 * - speech 从 M1 拟人助理起有消费方（voice_transcribe / voice_speak），标成 assistant。
 *
 * 新增一种类型 = 这里加一行 + `ModelKind` 自动跟着扩；Rust 侧 kind 是字符串，无需改。
 */

export type ModelKind =
  | "chat"
  | "image"
  | "edit"
  | "video"
  | "embedding"
  | "rerank"
  | "speech";

export type ModelKindMeta = {
  id: ModelKind;
  label: string;
  /** 一句话说明它用来干什么。 */
  hint: string;
  /** 目前云章里谁在用；none = 只登记。 */
  usedBy: "harness" | "canvas" | "assistant" | "none";
  /** 表单里的示例模型名。 */
  example: string;
};

export const MODEL_KINDS: ModelKindMeta[] = [
  {
    id: "chat",
    label: "对话模型",
    hint: "给 harness 跑任务和评测；也包含能看图的视觉理解模型。",
    usedBy: "harness",
    example: "deepseek-chat",
  },
  {
    id: "image",
    label: "文生图",
    hint: "文字出图。目前出图走「设置 → 图片服务 / 火山方舟」，这里先登记。",
    usedBy: "canvas",
    example: "doubao-seedream-4-5-251128",
  },
  {
    id: "edit",
    label: "图生图 / 编辑",
    hint: "带参考图的修改或重绘；同样先登记，实际出图仍走设置。",
    usedBy: "canvas",
    example: "doubao-seededit-3-0-i2i",
  },
  {
    id: "video",
    label: "视频生成",
    hint: "文生视频 / 图生视频。云章还没有视频产线，仅登记。",
    usedBy: "none",
    example: "doubao-seedance-1-pro",
  },
  {
    id: "embedding",
    label: "向量模型",
    hint: "把文本转成向量，给检索用。云章还没有检索功能，仅登记。",
    usedBy: "none",
    example: "text-embedding-3-large",
  },
  {
    id: "rerank",
    label: "重排模型",
    hint: "给检索结果重新排序。云章还没有检索功能，仅登记。",
    usedBy: "none",
    example: "bge-reranker-v2",
  },
  {
    id: "speech",
    label: "语音模型",
    hint: "拟人助理的耳朵和嘴：语音转写（STT）与朗读（TTS），M1 起有消费方；未配置时助理只能文本对话。",
    usedBy: "assistant",
    example: "tts-1",
  },
];

export function kindMeta(kind: ModelKind | string | undefined): ModelKindMeta {
  return MODEL_KINDS.find((item) => item.id === kind) ?? MODEL_KINDS[0];
}

/** 这个类型在云章里有没有真正的消费方（用来决定是否显示「仅登记」）。 */
export function isRegisteredOnly(kind: ModelKind | string | undefined): boolean {
  return kindMeta(kind).usedBy === "none";
}
