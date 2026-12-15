import { z } from "zod";
import type { SaiosPageId } from "../../../saios-types";
import { readHanddrawRun, readPptDraft } from "../toolkit-storage";

/**
 * 工坊目录：首页、搜索、分类、配方与「开始创作」共用的工具元数据。
 * Phase 2 会把它升级为带稳定 ID、输入产物类型与可用条件的共用注册表，
 * 因此这里只放纯数据与纯函数，不依赖 React 与后端。
 */

/** 工坊分类，与首页设计稿的 PPT / 文档 / 图像 / 视频 / 音频 / 效率 对齐。 */
export type WorkshopCategoryId = "ppt" | "document" | "image" | "video" | "audio" | "efficiency";

export const WORKSHOP_CATEGORIES: { id: WorkshopCategoryId; label: string }[] = [
  { id: "ppt", label: "PPT" },
  { id: "document", label: "文档" },
  { id: "image", label: "图像" },
  { id: "video", label: "视频" },
  { id: "audio", label: "音频" },
  { id: "efficiency", label: "效率" },
];

/** 分类卡片的展示名、描述与配色 tone（tone 对应 workshop.css 的 .yk-cat.tone-*）。 */
export const WORKSHOP_CATEGORY_META: Record<
  WorkshopCategoryId,
  { cardTitle: string; description: string; tone: "ppt" | "document" | "image" | "video" | "audio" | "efficiency" }
> = {
  ppt: { cardTitle: "PPT 创作", description: "从需求到可编辑演示稿", tone: "ppt" },
  document: { cardTitle: "文档写作", description: "长文、故事与知识写作", tone: "document" },
  image: { cardTitle: "图像创作", description: "封面、插画与漫画创作", tone: "image" },
  video: { cardTitle: "视频创作", description: "分镜脚本与视频工作台", tone: "video" },
  audio: { cardTitle: "音频创作", description: "生成音乐与配乐", tone: "audio" },
  efficiency: { cardTitle: "效率工具", description: "报价、任务与交付管理", tone: "efficiency" },
};

/** 工坊内部工具视图：与 SaiosToolkitPage 的同页切换对应，不新增路由。 */
export type WorkshopToolViewId = "ppt" | "handdraw" | "quote" | "wechat";

/** 预填字段：与三个工具的输入框一一对应，只预填草稿、不自动提交。 */
export type PrefillField = "theme" | "brief" | "project";

export type WorkshopToolRoute =
  | { kind: "toolkit-view"; tool: WorkshopToolViewId; prefillField: PrefillField }
  | { kind: "page"; page: SaiosPageId; contextField?: "prompt" | "storyIdea" };

/** 工具的主输入形态（Phase 2 注册表字段）。 */
export const WORKSHOP_INPUT_TYPES = [
  "theme-text",
  "brief-text",
  "quote-fields",
  "prompt-text",
  "story-text",
  "native-studio",
  "none",
] as const;
export type WorkshopInputType = (typeof WORKSHOP_INPUT_TYPES)[number];

/** 工具的主产物形态（Phase 2 注册表字段）。 */
export const WORKSHOP_ARTIFACT_TYPES = [
  "pptx-file",
  "design-doc",
  "quote-file",
  "image",
  "video",
  "music",
  "comic",
  "novel",
  "wechat-article",
  "task-view",
] as const;
export type WorkshopArtifactType = (typeof WORKSHOP_ARTIFACT_TYPES)[number];

/** 工具的成本来源（Phase 6 前置盘点）：本地无调用 / 生图通道 / 模型网关 / 工作台既有通道。 */
export const WORKSHOP_COST_KINDS = ["local", "image-jobs", "model-calls", "workspace-native"] as const;
export type WorkshopCostKind = (typeof WORKSHOP_COST_KINDS)[number];

export const WORKSHOP_COST_LABELS: Record<WorkshopCostKind, string> = {
  local: "本地计算",
  "image-jobs": "生图调用",
  "model-calls": "模型调用",
  "workspace-native": "工作台通道",
};

export interface WorkshopTool {
  id: string;
  title: string;
  category: WorkshopCategoryId;
  description: string;
  /** 搜索与「开始创作」匹配用的关键词（空格分隔小写）。 */
  keywords: string;
  /** 「开始创作」的匹配词；缺省表示不参与意图匹配（如任务中心）。 */
  intentKeywords?: string[];
  inputType: WorkshopInputType;
  artifactType: WorkshopArtifactType;
  /** 可用条件（真实约束）；kind=ready 表示当前即可用，其余描述受限条件。 */
  availability: { kind: "ready" } | { kind: "requires-backend"; note: string };
  /** 成本来源与说明（如实盘点，不虚构计费）。 */
  cost: { kind: WorkshopCostKind; note: string };
  route: WorkshopToolRoute;
}

/** 注册表 schema：类型 + zod 双重校验；assertWorkshopCatalogValid 在测试与启动检查里调用。 */
export const workshopToolSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/, "工具 ID 必须是小写字母数字短横线"),
  title: z.string().min(1),
  category: z.enum(["ppt", "document", "image", "video", "audio", "efficiency"]),
  description: z.string().min(1),
  keywords: z.string().min(1),
  intentKeywords: z.array(z.string().min(1)).optional(),
  inputType: z.enum(WORKSHOP_INPUT_TYPES),
  artifactType: z.enum(WORKSHOP_ARTIFACT_TYPES),
  availability: z.union([
    z.object({ kind: z.literal("ready") }),
    z.object({ kind: z.literal("requires-backend"), note: z.string().min(1) }),
  ]),
  cost: z.object({ kind: z.enum(WORKSHOP_COST_KINDS), note: z.string().min(1) }),
  route: z.union([
    z.object({
      kind: z.literal("toolkit-view"),
      tool: z.enum(["ppt", "handdraw", "quote", "wechat"]),
      prefillField: z.enum(["theme", "brief", "project"]),
    }),
    z.object({
      kind: z.literal("page"),
      page: z.custom<SaiosPageId>((value) => typeof value === "string" && value.length > 0),
      contextField: z.enum(["prompt", "storyIdea"]).optional(),
    }),
  ]),
});

export const workshopPlannedToolSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  title: z.string().min(1),
  category: z.enum(["ppt", "document", "image", "video", "audio", "efficiency"]),
  note: z.string().min(1),
});

export const workshopRecipeSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  title: z.string().min(1),
  summary: z.string().min(1),
  steps: z.array(z.string().min(1)).min(2),
  deliverable: z.string().min(1),
  tags: z.array(z.string().min(1)).min(1),
  toolId: z.string().min(1),
  templateInput: z.string(),
  source: z.object({ label: z.string().min(1), url: z.string().url() }),
  requirements: z.object({
    materials: z.array(z.string().min(1)).min(1),
    inputs: z.array(z.string().min(1)).min(1),
  }),
  checks: z.array(z.string().min(1)).min(1),
  audience: z.string().min(1),
  authorization: z.string().min(1),
  chain: z.array(z.object({ toolId: z.string().min(1), hint: z.string().min(1) })).optional(),
});

/** 一次性校验整个目录；注册表条目写错会在测试与启动检查里立即暴露。 */
export function assertWorkshopCatalogValid(): void {
  z.array(workshopToolSchema).parse(WORKSHOP_TOOLS);
  z.array(workshopPlannedToolSchema).parse(WORKSHOP_PLANNED_TOOLS);
  z.array(workshopRecipeSchema).parse(WORKSHOP_RECIPES);
}

/** 准备中的能力：以真实状态呈现，不进入搜索与意图匹配，也不可点击进入。 */
export interface WorkshopPlannedTool {
  id: string;
  title: string;
  category: WorkshopCategoryId;
  note: string;
}

export interface WorkshopRecipeSource {
  label: string;
  url: string;
}

export interface WorkshopRecipe {
  id: string;
  title: string;
  summary: string;
  steps: string[];
  deliverable: string;
  /** 配方卡的分类标签（展示用，取值来自真实能力域）。 */
  tags: string[];
  toolId: string;
  /** 从配方卡进入时预填的可编辑草稿；空串表示工具内自行填写。 */
  templateInput: string;
  source: WorkshopRecipeSource;
  /** 所需素材与输入项（应用前核对）。 */
  requirements: { materials: string[]; inputs: string[] };
  /** 执行过程中的检查项。 */
  checks: string[];
  /** 业务适用范围。 */
  audience: string;
  /** 授权边界：对外发布、发送与付费由用户在对应工具确认执行。 */
  authorization: string;
  /** 工具链：本配方主工具之后的后续步骤。 */
  chain?: { toolId: string; hint: string }[];
}

const FEISHU_SOURCE: WorkshopRecipeSource = {
  label: "AI 实战变现专题 · 飞书",
  url: "https://ecmn3m3i17.feishu.cn/wiki/SZZrwdsjYiNcybkrX3vcwhJOnjg",
};
const HANDRAW_SOURCE: WorkshopRecipeSource = {
  label: "yang0 / handraw-style",
  url: "https://github.com/yang0/handraw-style",
};

export const WORKSHOP_TOOLS: WorkshopTool[] = [
  {
    id: "proposal-ppt",
    title: "客户提案 PPT",
    category: "ppt",
    description: "客户需求 → 确认大纲 → 修改逐页稿 → 导出可编辑 PPTX",
    keywords: "ppt 提案 演示 幻灯片 汇报 产品介绍 大纲 逐页稿 keynote slides 方案",
    intentKeywords: ["ppt", "演示", "幻灯", "提案", "汇报", "keynote", "slides", "产品介绍", "演讲", "方案"],
    inputType: "brief-text",
    artifactType: "pptx-file",
    availability: { kind: "ready" },
    cost: { kind: "model-calls", note: "大纲与逐页稿经已配置的模型网关生成（chat_complete_v2）" },
    route: { kind: "toolkit-view", tool: "ppt", prefillField: "brief" },
  },
  {
    id: "handdraw-cover",
    title: "手绘宣传封面",
    category: "image",
    description: "主题 → 封面方案 → 生成手绘底图 → 保存分层封面工程",
    keywords: "手绘 封面 插画 宣传图 贴纸 配图 画一张 画一幅",
    intentKeywords: ["手绘", "封面", "插画", "贴纸", "画一张", "画一幅", "宣传图", "简笔画"],
    inputType: "theme-text",
    artifactType: "design-doc",
    availability: { kind: "ready" },
    cost: { kind: "image-jobs", note: "底图走当前生图通道，按所配服务商计费或配额；方案/推荐/翻译为模型调用" },
    route: { kind: "toolkit-view", tool: "handdraw", prefillField: "theme" },
  },
  {
    id: "quote",
    title: "接单报价",
    category: "efficiency",
    description: "工时、成本与平台费率 → 保本报价 → 导出报价单",
    keywords: "报价 工时 成本 接单 费率 盈亏 报价单",
    intentKeywords: ["报价", "工时", "成本", "接单", "费率", "盈亏", "报价单"],
    inputType: "quote-fields",
    artifactType: "quote-file",
    availability: { kind: "ready" },
    cost: { kind: "local", note: "纯本地计算，无调用成本" },
    route: { kind: "toolkit-view", tool: "quote", prefillField: "project" },
  },
  {
    id: "image-gen",
    title: "AI 生图",
    category: "image",
    description: "进入 AI 生图工作台，从提示词生成图片",
    keywords: "生图 出图 文生图 图片 生成图片 海报 产品图",
    intentKeywords: ["生图", "文生图", "出图", "生成图片", "图片", "海报", "产品图"],
    inputType: "prompt-text",
    artifactType: "image",
    availability: { kind: "ready" },
    cost: { kind: "workspace-native", note: "由 AI 生图工作台的既有通道承担" },
    route: { kind: "page", page: "image", contextField: "prompt" },
  },
  {
    id: "comic",
    title: "AI 漫画",
    category: "image",
    description: "进入 AI 漫画工作台，从故事想法到分格漫画",
    keywords: "漫画 条漫 分格 分镜",
    intentKeywords: ["漫画", "条漫", "分格"],
    inputType: "story-text",
    artifactType: "comic",
    availability: { kind: "ready" },
    cost: { kind: "workspace-native", note: "由 AI 漫画工作台的既有通道承担" },
    route: { kind: "page", page: "comic", contextField: "storyIdea" },
  },
  {
    id: "novel",
    title: "小说创作",
    category: "document",
    description: "进入小说工作台，从想法到大纲到成稿",
    keywords: "小说 文章 长文 写作 故事 章节",
    intentKeywords: ["小说", "长文", "文章", "故事", "写作"],
    inputType: "prompt-text",
    artifactType: "novel",
    availability: { kind: "ready" },
    cost: { kind: "workspace-native", note: "由小说工作台的既有通道承担" },
    route: { kind: "page", page: "novel", contextField: "prompt" },
  },
  {
    id: "video",
    title: "AI 视频",
    category: "video",
    description: "进入 AI 视频工作台，生成与整理视频片段",
    keywords: "视频 短片 分镜 剪辑 vlog 脚本",
    intentKeywords: ["视频", "短片", "剪辑", "vlog", "短视频", "脚本"],
    inputType: "native-studio",
    artifactType: "video",
    availability: { kind: "ready" },
    cost: { kind: "workspace-native", note: "由 AI 视频工作台的既有通道承担" },
    route: { kind: "page", page: "video" },
  },
  {
    id: "music",
    title: "AI 音乐",
    category: "audio",
    description: "进入 AI 音乐工作台，生成歌曲与配乐",
    keywords: "音乐 歌曲 配乐 写歌 编曲",
    intentKeywords: ["音乐", "歌曲", "配乐", "写歌"],
    inputType: "native-studio",
    artifactType: "music",
    availability: { kind: "ready" },
    cost: { kind: "workspace-native", note: "由 AI 音乐工作台的既有通道承担" },
    route: { kind: "page", page: "music" },
  },
  {
    id: "wechat-article",
    title: "公众号爆文共创",
    category: "document",
    description: "选题定调 → 3阶段大纲 → 长文写作与高仁去AI味 → 配图/Markdown导出",
    keywords: "公众号 微信 推文 爆文 长文 共创 去ai味 排版 标题 大纲",
    intentKeywords: ["公众号", "推文", "爆文", "去ai味", "共创"],
    inputType: "brief-text",
    artifactType: "wechat-article",
    availability: { kind: "ready" },
    cost: { kind: "model-calls", note: "选题/大纲/正文走已配置模型网关，高仁规则净化可纯本地执行" },
    route: { kind: "toolkit-view", tool: "wechat", prefillField: "brief" },
  },
  {
    id: "tasks",
    title: "任务中心",
    category: "efficiency",
    description: "查看生图与 Agent 任务的进度、结果和失败原因",
    keywords: "任务 进度 队列 记录 失败",
    inputType: "none",
    artifactType: "task-view",
    availability: { kind: "ready" },
    cost: { kind: "local", note: "仅读取任务记录，无调用成本" },
    route: { kind: "page", page: "tasks" },
  },
];

export const WORKSHOP_PLANNED_TOOLS: WorkshopPlannedTool[] = [
  { id: "xiaohongshu-note", title: "小红书笔记", category: "document", note: "规划中，复用封面与图文能力" },
  { id: "tts-dubbing", title: "配音 / TTS", category: "audio", note: "语音合成接入评估中" },
];

export const WORKSHOP_RECIPES: WorkshopRecipe[] = [
  {
    id: "recipe-client-proposal",
    title: "客户提案与报价",
    summary: "从客户需求到可编辑 PPTX 与报价单：确认大纲、修改逐页稿，再算清工时成本出报价。",
    steps: [
      "整理客户需求与资料",
      "确认逐页大纲",
      "生成并修改逐页稿",
      "导出可编辑 PPTX",
      "用接单报价算保本价并导出报价单",
    ],
    deliverable: "可编辑 PPTX + 报价单（文本）",
    tags: ["PPT", "商务"],
    toolId: "proposal-ppt",
    templateInput: "给新客户做一份产品介绍提案：受众是客户方决策人，重点讲客户痛点、方案亮点、落地计划与报价。",
    source: FEISHU_SOURCE,
    requirements: {
      materials: ["客户需求说明或沟通记录", "品牌/产品资料（TXT 或 Markdown，12,000 字符内）", "工时与成本数字"],
      inputs: ["客户需求 brief", "页数（4–12）", "工时/目标时薪/成本/平台费率"],
    },
    checks: [
      "页数与确认的大纲一致",
      "材料中的事实未被编造，缺项标为待补充",
      "逐页稿每页 1–4 条、单行 90 字内",
      "工时、成本与费率已核对，报价单抬头与交付范围完整",
    ],
    audience: "适用于新客提案、续约汇报与自由接单报价。",
    authorization: "报价单与 PPTX 由你在本地确认后再对外发送；案例中的收入与平台数据仅作研究材料。",
    chain: [{ toolId: "quote", hint: "导出 PPTX 后，用接单报价工具计算保本价并导出报价单" }],
  },
  {
    id: "recipe-handdraw-cover",
    title: "手绘宣传封面",
    summary: "编号检索或 AI 推荐组合，生成手绘底图，标题保留为可编辑图层，保存分层封面工程。",
    steps: [
      "写下封面主题",
      "用编号检索或 AI 推荐确定画风、图型与配色",
      "确认中英提示词并生成手绘底图",
      "选择项目并保存可编辑封面工程",
    ],
    deliverable: "可编辑分层封面工程",
    tags: ["图像", "设计"],
    toolId: "handdraw-cover",
    templateInput: "旧书交换日，两个人在窗边交换书本，上方留标题区",
    source: HANDRAW_SOURCE,
    requirements: {
      materials: ["封面主题与场景描述", "标题文案（可后期在画布修改）", "可选参考图（真实生图通道）"],
      inputs: ["主题", "画风/图型/配色编号或 AI 推荐", "用途（纯插画/带标题封面/海报）", "比例"],
    },
    checks: [
      "画面上部留出标题区，底图无可读文字",
      "风格与样图相符（可用「检查画面」复核）",
      "标题/副标题为画布可编辑图层",
      "归属项目已按预期写入",
    ],
    audience: "适用于活动宣传、社媒封面、读书会与节气海报等主题。",
    authorization: "生成调用按当前生图通道计费/配额，确认提交即代表本次调用授权；对外发布前自行确认内容。",
    chain: [],
  },
  {
    id: "recipe-quote",
    title: "接单报价",
    summary: "算清工时、成本和平台费率，生成可直接发给客户的保本报价单。",
    steps: ["填写工时与目标时薪", "加入工具与素材成本", "核对保本报价与盈亏", "导出报价单"],
    deliverable: "报价单（文本）",
    toolId: "quote",
    tags: ["效率", "商务"],
    templateInput: "",
    source: FEISHU_SOURCE,
    requirements: {
      materials: ["工时记录", "工具与素材成本清单", "平台费率"],
      inputs: ["工时/目标时薪/成本/费率", "预计或实际成交额（选填）"],
    },
    checks: ["数字均为非负数且费率低于 100%", "保本报价与盈亏核对无误", "报价单抬头与交付范围完整"],
    audience: "适用于自由接单与外包议价。",
    authorization: "报价单由你确认后再发送给客户；案例中的收入与平台数据仅作研究材料。",
    chain: [],
  },
  {
    id: "recipe-wechat-cocreate",
    title: "公众号三节点爆文共创",
    summary: "从 10.4w 选题/低粉爆文或热点切入，经 4 选 1 标题、可编辑 3 阶段大纲、正文生成与高仁去 AI 味净化后导出配图推草稿。",
    steps: [
      "确定主题与 4 选 1 候选标题",
      "审校并调整 3 阶段结构大纲",
      "生成长文并执行高仁去 AI 味与风险核查",
      "送入文章配图排版或导出 Markdown 对接 baoyu 草稿箱",
    ],
    deliverable: "去 AI 味公众号长文 + 版本快照 + 可导出 Markdown",
    tags: ["公众号", "文档"],
    toolId: "wechat-article",
    templateInput: "AI 一天能写 100 篇，为什么爆款还是少数人的？聊聊普通创作者如何挑选题与保住真实感。",
    source: FEISHU_SOURCE,
    requirements: {
      materials: ["创作主题、灵感选题或对标爆文线索（可选）"],
      inputs: ["目标字数（1200–2500 字）", "标题与 3 阶段大纲"],
    },
    checks: [
      "大纲经过人工确认后再展开正文",
      "高仁 20 词黑话表与机械破折号已清除",
      "GR04/GR06 经历与承诺语句已由作者核查",
    ],
    audience: "适用于公众号长文日更、热点解读与对标洗稿重构。",
    authorization: "本流程只落盘草稿与本地 Markdown；写入公众号草稿箱或正式群发需由你二次确认。",
    chain: [{ toolId: "handdraw-cover", hint: "为成稿生成封面图与文章插图" }],
  },
];

/** 首页「开始创作」的示例输入（任务给定的两个自然语言样例）。 */
export const WORKSHOP_EXAMPLE_INPUTS = [
  "给旧书交换日做一张手绘宣传封面",
  "做一份给新客户的产品介绍 PPT",
] as const;

/** 设计稿热荐位的场景短句：每句都必须能被 matchWorkshopIntent 明确路由。 */
export const WORKSHOP_SCENE_CHIPS = [
  "制作客户 PPT",
  "生成海报设计",
  "写一篇活动方案",
  "设计一张产品图",
  "创作短视频脚本",
] as const;

export function resolveWorkshopTool(toolId: string): WorkshopTool | undefined {
  return WORKSHOP_TOOLS.find((tool) => tool.id === toolId);
}

export function resolveWorkshopRecipe(recipeId: string): WorkshopRecipe | undefined {
  return WORKSHOP_RECIPES.find((recipe) => recipe.id === recipeId);
}

export function countToolsByCategory(category: WorkshopCategoryId): number {
  return WORKSHOP_TOOLS.filter((tool) => tool.category === category).length;
}

export interface WorkshopIntentOption {
  toolId: string;
  title: string;
  /** 命中的关键词，供用户核对匹配理由。 */
  reason: string;
  route: WorkshopToolRoute;
  /** 原始输入，只做预填，用户可在工具里继续修改。 */
  prefillValue: string;
}

export interface WorkshopIntentResult {
  input: string;
  /** 明确命中唯一工具时为 true，此时 choices 为空。 */
  direct: WorkshopIntentOption | null;
  /** 判断不明确或没有命中时给出两个可选入口，原始输入保留在输入框。 */
  choices: WorkshopIntentOption[];
}

function toIntentOption(tool: WorkshopTool, input: string, hits: string[]): WorkshopIntentOption {
  return {
    toolId: tool.id,
    title: tool.title,
    reason: `匹配：${hits.join("、")}`,
    route: tool.route,
    prefillValue: input,
  };
}

/**
 * 「开始创作」意图匹配：按命中关键词给工具打分。
 * 唯一命中 → direct；多个并列 → 取前两个作 choices；零命中 → 给两个常用入口。
 */
export function matchWorkshopIntent(input: string): WorkshopIntentResult {
  const query = input.trim();
  if (!query) return { input: query, direct: null, choices: [] };
  const lower = query.toLocaleLowerCase();
  const scored = WORKSHOP_TOOLS.flatMap((tool) => {
    if (!tool.intentKeywords) return [];
    const hits = tool.intentKeywords.filter((keyword) => lower.includes(keyword.toLowerCase()));
    return hits.length > 0 ? [{ tool, hits }] : [];
  }).sort((a, b) => b.hits.length - a.hits.length);
  if (scored.length === 1) {
    return { input: query, direct: toIntentOption(scored[0].tool, query, scored[0].hits), choices: [] };
  }
  if (scored.length > 1) {
    return {
      input: query,
      direct: null,
      choices: scored.slice(0, 2).map(({ tool, hits }) => toIntentOption(tool, query, hits)),
    };
  }
  const fallbackIds = ["handdraw-cover", "proposal-ppt"];
  const choices = fallbackIds
    .map((id) => resolveWorkshopTool(id))
    .filter((tool): tool is WorkshopTool => Boolean(tool))
    .map((tool) => ({ ...toIntentOption(tool, query, []), reason: "未识别目标，试试这两个入口" }));
  return { input: query, direct: null, choices };
}

export interface WorkshopSearchResult {
  tools: WorkshopTool[];
  recipes: WorkshopRecipe[];
}

function matchesQuery(query: string, haystack: string): boolean {
  return haystack.toLocaleLowerCase().includes(query);
}

/** 工坊内搜索：只搜目录里的工具与配方；作品由页面用 filterWorksForBrowser 另行过滤。 */
export function searchWorkshopCatalog(query: string): WorkshopSearchResult {
  const trimmed = query.trim();
  if (!trimmed) return { tools: [], recipes: [] };
  const lower = trimmed.toLocaleLowerCase();
  return {
    tools: WORKSHOP_TOOLS.filter((tool) =>
      matchesQuery(lower, `${tool.title} ${tool.description} ${tool.keywords}`),
    ),
    recipes: WORKSHOP_RECIPES.filter((recipe) =>
      matchesQuery(lower, `${recipe.title} ${recipe.summary} ${recipe.deliverable}`),
    ),
  };
}

/**
 * 本机真实使用记录：打开工具时计数 +1。
 * 同时支撑右栏「最近使用」（按 lastAt 排序）与「常用工具」榜（按 count 排序），
 * 数据只来自本机实际打开行为，不编造使用量。
 */
const TOOL_USAGE_KEY = "yuncai.workshop.tool-usage.v1";
const LEGACY_RECENT_TOOLS_KEY = "yuncai.workshop.recent-tools.v1";

export interface WorkshopToolUsageRecord {
  count: number;
  lastAt: number;
}

export interface WorkshopToolUsageEntry extends WorkshopToolUsageRecord {
  toolId: string;
}

function normalizeUsage(raw: Record<string, unknown>): Record<string, WorkshopToolUsageRecord> {
  const out: Record<string, WorkshopToolUsageRecord> = {};
  for (const [toolId, value] of Object.entries(raw)) {
    if (resolveWorkshopTool(toolId) === undefined || typeof value !== "object" || value === null) continue;
    const record = value as { count?: unknown; lastAt?: unknown };
    if (typeof record.count !== "number" || typeof record.lastAt !== "number") continue;
    out[toolId] = { count: record.count, lastAt: record.lastAt };
  }
  return out;
}

function readUsageMap(): Record<string, WorkshopToolUsageRecord> {
  if (typeof localStorage === "undefined") return {};
  try {
    // 旧版「最近打开列表」迁移为计数记录后移除，迁移可重复运行。
    const legacyRaw = localStorage.getItem(LEGACY_RECENT_TOOLS_KEY);
    if (legacyRaw) {
      const legacy = JSON.parse(legacyRaw) as { toolId?: unknown; at?: unknown }[];
      localStorage.removeItem(LEGACY_RECENT_TOOLS_KEY);
      if (Array.isArray(legacy)) {
        const merged = readUsageMap();
        for (const entry of legacy) {
          if (typeof entry?.toolId !== "string" || typeof entry?.at !== "number") continue;
          const existing = merged[entry.toolId];
          merged[entry.toolId] = {
            count: (existing?.count ?? 0) + 1,
            lastAt: Math.max(existing?.lastAt ?? 0, entry.at),
          };
        }
        localStorage.setItem(TOOL_USAGE_KEY, JSON.stringify(merged));
      }
    }
    const raw = localStorage.getItem(TOOL_USAGE_KEY);
    const parsed = raw ? JSON.parse(raw) as unknown : null;
    return normalizeUsage(typeof parsed === "object" && parsed !== null ? parsed as Record<string, unknown> : {});
  } catch {
    return {};
  }
}

/** 按使用次数排序的常用工具（真实本机计数，可能为空）。 */
export function readToolUsage(): WorkshopToolUsageEntry[] {
  return Object.entries(readUsageMap())
    .map(([toolId, record]) => ({ toolId, ...record }))
    .sort((a, b) => b.count - a.count || b.lastAt - a.lastAt);
}

/** 按最近打开时间排序的工具（真实本机记录，可能为空）。 */
export function readRecentlyUsedTools(): WorkshopToolUsageEntry[] {
  return readToolUsage().sort((a, b) => b.lastAt - a.lastAt);
}

export function recordToolUsage(toolId: string): void {
  if (typeof localStorage === "undefined" || resolveWorkshopTool(toolId) === undefined) return;
  try {
    const usage = readUsageMap();
    const existing = usage[toolId];
    usage[toolId] = { count: (existing?.count ?? 0) + 1, lastAt: Date.now() };
    localStorage.setItem(TOOL_USAGE_KEY, JSON.stringify(usage));
  } catch {
    // 记录失败不影响进入工具。
  }
}

export function clearToolUsage(): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.removeItem(TOOL_USAGE_KEY);
    localStorage.removeItem(LEGACY_RECENT_TOOLS_KEY);
  } catch {
    // 清空失败保留现状。
  }
}

/** 相对时间文案；now 可注入以便测试。 */
export function formatTimeAgo(timestamp: number, now: number = Date.now()): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0 || timestamp > now) return "刚刚";
  const minutes = Math.floor((now - timestamp) / 60_000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes}分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}小时前`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}天前`;
  const weeks = Math.floor(days / 7);
  if (weeks < 5) return `${weeks}周前`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}个月前`;
  return `${Math.floor(days / 365)}年前`;
}

/** 右栏「可继续的草稿」：来自两个工具的真实本地草稿，读取失败按无草稿处理。 */
export interface WorkshopDraftEntry {
  id: string;
  label: string;
  detail: string;
  toolId: string;
  /** 归属项目 ID；null = 未归档（可后续归档）。 */
  projectId: string | null;
}

function readPptDraftEntry(): WorkshopDraftEntry | null {
  const stored = readPptDraft();
  const hasOutline = Boolean(stored.outline && stored.outline.pages.length > 0);
  const hasDeck = Boolean(stored.deck && stored.deck.slides.length > 0);
  if (!hasOutline && !hasDeck && !stored.brief.trim()) return null;
  const label = stored.deck?.title || stored.outline?.title || "客户 PPT 草稿";
  const detail = hasDeck
    ? `${stored.deck?.slides.length} 页逐页稿，可继续编辑`
    : hasOutline
      ? `${stored.outline?.pages.length} 页大纲待确认`
      : "已填客户需求，可继续";
  return { id: "ppt-draft", label, detail, toolId: "proposal-ppt", projectId: stored.projectId ?? null };
}

function readHanddrawDraftEntry(): WorkshopDraftEntry | null {
  const run = readHanddrawRun();
  if (!run) return null;
  const label = run.plan?.headline || "手绘封面任务";
  const detail = run.documentId
    ? "已保存封面工程，可继续编辑"
    : "有生图任务记录，可查看结果";
  return { id: "handdraw-draft", label, detail, toolId: "handdraw-cover", projectId: run.projectId ?? null };
}

export function readWorkshopDrafts(): WorkshopDraftEntry[] {
  return [readPptDraftEntry(), readHanddrawDraftEntry()].filter(
    (entry): entry is WorkshopDraftEntry => entry !== null,
  );
}
