/**
 * 受控技能注册表 + dry-run 计划（M1）。
 *
 * 这里只做「把请求变成可审阅的计划」：参数校验、影响面、风险级、是否需要确认。
 * 真正的执行在 assistant/session 层调现有 Tauri/Harness 命令，不在这里重复实现业务。
 *
 * 为什么把校验写成纯函数：node 侧可以直接 import 断言（scripts/regression.mjs），
 * 不用起浏览器、不消耗上游额度。
 */
import type { Plan, PlanItem, SkillId, SkillRequest, SkillRisk } from "./types";

const RATIOS = new Set(["1:1", "3:2", "2:3"]);

/** 参考图上限（M2-4）：与火山 seedream 系列的 2–14 张兼容，取 4 与「一次生成 4 张变体」对称。 */
export const MAX_REFERENCE_IMAGES = 4;

/**
 * 从计划参数里合并出有效引用图列表：`sourceImages` 数组优先，`sourceImage` 单值兜底；
 * 去重、去空、保持顺序（顺序即 prompt 里的「第 1/2 张」，可追溯）。
 */
export function effectiveSources(args: Record<string, unknown>): string[] {
  const list = Array.isArray(args.sourceImages) ? args.sourceImages : [];
  const merged: string[] = [];
  for (const raw of [...list, typeof args.sourceImage === "string" ? args.sourceImage : ""]) {
    const value = typeof raw === "string" ? raw.trim() : "";
    if (value && !merged.includes(value)) merged.push(value);
  }
  return merged;
}
// 画布整理只支持这三种：group 需要选中集合，执行层没有可靠语义，M1 在计划阶段就拒绝。
const CANVAS_OPS = new Set(["addText", "addPrompt", "layout"]);

interface SkillMeta {
  label: string;
  risk: SkillRisk;
  /** 这一步默认是否要用户确认（destructive 恒 true）。 */
  confirm: boolean;
}

const META: Record<SkillId, SkillMeta> = {
  "image.generate": { label: "生成图片", risk: "write", confirm: false },
  "image.edit": { label: "按图生图（改图）", risk: "write", confirm: false },
  "canvas.organize": { label: "整理画布", risk: "write", confirm: false },
  "video.compose": { label: "合成视频", risk: "write", confirm: false },
  "harness.task": { label: "Harness 任务", risk: "read", confirm: false },
  "file.export": { label: "导出文件", risk: "destructive", confirm: true },
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function isAbsolutePath(value: string): boolean {
  // Windows 盘符 / UNC / POSIX 绝对路径；相对路径一律拒绝（导出落到哪里必须明确）。
  return /^[a-zA-Z]:[\\/]/.test(value) || /^\\\\/.test(value) || /^\//.test(value);
}

function within(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

/** 风险级随参数变化：harness 的 run 是写（会消耗额度），status 是只读。 */
function riskFor(request: SkillRequest): SkillRisk {
  if (request.skill === "harness.task") {
    return text(request.args?.action) === "run" ? "write" : "read";
  }
  return META[request.skill]?.risk ?? "write";
}

function needsConfirmFor(request: SkillRequest): boolean {
  if (request.skill === "harness.task") {
    // 运行任务会消耗额度且可能改工作区；查看状态不打扰用户。
    return text(request.args?.action) === "run";
  }
  return riskFor(request) === "destructive" || (META[request.skill]?.confirm ?? true);
}

/** 参数问题列表（空 = 可执行）。每条都是给人看的原因，不抛异常。 */
export function validateRequest(request: SkillRequest): string[] {
  const problems: string[] = [];
  const args = request.args ?? {};

  switch (request.skill) {
    case "image.generate": {
      if (!text(args.prompt)) problems.push("缺少画面描述（prompt）");
      if (!within(args.count ?? 1, 1, 4)) problems.push("图片数量需在 1–4 之间");
      const genSources = effectiveSources(args);
      if (genSources.length > MAX_REFERENCE_IMAGES) {
        problems.push(`参考图最多 ${MAX_REFERENCE_IMAGES} 张（收到 ${genSources.length} 张），删掉几张再试`);
      }
      const ratio = text(args.ratio ?? "3:2");
      if (!RATIOS.has(ratio)) problems.push("比例只支持 1:1 / 3:2 / 2:3");
      if (args.longEdge !== undefined && !within(args.longEdge, 256, 4096)) {
        problems.push("长边需在 256–4096 像素之间");
      }
      break;
    }
    case "image.edit": {
      // 多参考图（M2-4 步骤 B）：sourceImages 数组优先，sourceImage 单值兜底；0 张不行、>4 张拒绝。
      const sources = effectiveSources(args);
      if (sources.length === 0) problems.push("改图必须带显式引用图（sourceImage）");
      if (sources.length > MAX_REFERENCE_IMAGES) {
        problems.push(`参考图最多 ${MAX_REFERENCE_IMAGES} 张（收到 ${sources.length} 张），删掉几张再试`);
      }
      if (!text(args.prompt)) problems.push("缺少改图要求（prompt）");
      if (!within(args.count ?? 1, 1, 4)) problems.push("图片数量需在 1–4 之间");
      break;
    }
    case "canvas.organize": {
      // board 留空 = 当前画布（画布页 handler 语义：空名不校验切板）。
      if (!Array.isArray(args.ops) || args.ops.length === 0) {
        problems.push("没有要做的画布操作（ops 为空）");
      } else {
        const invalid = args.ops.filter(
          (op) => !op || typeof op !== "object" || !CANVAS_OPS.has(String((op as { type?: unknown }).type)),
        );
        if (invalid.length > 0) problems.push("存在不支持的操作类型（只支持 addText/addPrompt/group/layout）");
      }
      break;
    }
    case "video.compose": {
      const hasStep = within(args.clipsFromStep, 1, 99);
      const clips = Array.isArray(args.clips) ? args.clips : null;
      if (!hasStep) {
        if (!clips || clips.length === 0) {
          problems.push("没有素材：需要镜头列表或被挑中的上一步产物");
        } else if (clips.some((clip) => !text(clip))) {
          problems.push("镜头列表里存在空路径");
        }
      }
      if (!within(args.seconds ?? 15, 1, 60)) problems.push("成片时长需在 1–60 秒之间");
      if (text(args.title).length > 80) problems.push("标题最长 80 字");
      break;
    }
    case "harness.task": {
      const action = text(args.action ?? "status");
      if (action !== "status" && action !== "run") problems.push("动作只支持 status / run");
      if (action === "run" && !text(args.template)) problems.push("运行任务必须指定模板（template）");
      break;
    }
    case "file.export": {
      const path = text(args.path);
      if (!path) problems.push("缺少导出路径（path）");
      else if (!isAbsolutePath(path)) problems.push("导出路径必须是绝对路径（相对路径不知道落到哪里）");
      if (!within(args.fromStep, 1, 99)) problems.push("必须指明导出的是哪一步的产物（fromStep）");
      break;
    }
    default: {
      problems.push(`未知技能：${String(request.skill)}`);
    }
  }
  return problems;
}

/** 人话摘要：标题 + 关键参数（不展开长文本，避免计划列表爆掉）。 */
export function describeRequest(request: SkillRequest): { title: string; summary: string; affects: string[] } {
  const args = request.args ?? {};
  const meta = META[request.skill];
  switch (request.skill) {
    case "image.generate":
      return {
        title: `生成 ${Number(args.count ?? 1)} 张图`,
        summary: `比例 ${text(args.ratio ?? "3:2")}，长边 ${Number(args.longEdge ?? 1024)}；描述「${text(args.prompt).slice(0, 40)}」`,
        affects: ["资产目录新增图片", "历史记录新增一条"],
      };
      case "image.edit": {
        const sources = effectiveSources(args);
        const cite =
          sources.length > 1
            ? `引用 ${sources.length} 张：${sources.map((path) => path.split(/[\\/]/).pop()).join("、")}（按此顺序）`
            : `引用 ${sources[0] ?? "（未选）"}`;
        return {
          title: `按引用图生成 ${Number(args.count ?? 4)} 张变体`,
          // prompt 可能带「；参考图顺序：…」：摘要里已写引用顺序，再拼一遍会重复且被截断。
          affects: ["资产目录新增图片", "历史记录新增一条"],
          summary: `${cite}；要求「${text(args.prompt).split("；参考图顺序")[0].slice(0, 40)}」`,
        };
      }
    case "canvas.organize":
      return {
        title: `整理画布（${Array.isArray(args.ops) ? args.ops.length : 0} 个操作）`,
        summary: `目标画布 ${text(args.board) || "当前画布"}；操作可撤销`,
        affects: [`画布「${text(args.board) || "当前"}」的节点`],
      };
    case "video.compose":
      return {
        title: `合成 ${Number(args.seconds ?? 15)} 秒短片`,
        summary: within(args.clipsFromStep, 1, 99)
          ? `素材来自第 ${Number(args.clipsFromStep)} 步，挑 ${Number(args.pick ?? 3)} 张${
              typeof args.rule === "string" && args.rule.trim()
                ? `（规则：${args.rule.trim()}，确认计划即授权按它自动挑）`
                : "（需你手挑）"
            }`
          : `素材 ${Array.isArray(args.clips) ? args.clips.length : 0} 个镜头`,
        affects: ["视频目录新增 mp4"],
      };
    case "harness.task": {
      const action = text(args.action ?? "status");
      return {
        title: action === "run" ? `运行 Harness 任务` : `查看 Harness 任务`,
        summary: action === "run" ? `模板 ${text(args.template)}` : "只读：任务/流水线状态与产物",
        affects: action === "run" ? ["引擎账本新增一条 run", "会消耗模型额度"] : [],
      };
    }
    case "file.export":
      return {
        title: "导出文件到指定位置",
        summary: `导出到 ${text(args.path)}（同名文件会被覆盖）${
          args.pickFromStep === true
            ? `；从第 ${Number(args.fromStep)} 步产物里挑 1 张（不静默取第一张）`
            : ""
        }`,
        affects: [`写入 ${text(args.path)}`, "同名文件将被覆盖"],
      };
    default:
      return { title: meta.label, summary: "", affects: [] };
  }
}

let idSequence = 0;

/** 生成稳定可读的身份（node 与浏览器都有，不依赖 crypto 可用性）。 */
function newId(prefix: string): string {
  idSequence += 1;
  return `${prefix}-${Date.now().toString(36)}-${idSequence}`;
}

/** 技能契约（P1-1）：每个技能声明输入、前置、成功判据、幂等与取消语义。 */
export interface SkillContract {
  id: SkillId;
  version: number;
  title: string;
  /** 基础风险级（harness 的 run 由参数升级为 write）。 */
  risk: SkillRisk;
  /** 必填参数（配合 validateRequest 使用；缺了就是 problems）。 */
  requiredArgs: string[];
  /** 执行前必须成立的条件（不成立就不许执行，也不许假装执行）。 */
  preconditions: string[];
  /** 成功判据（执行后核验，不是模型说完成就算）。 */
  successCriteria: string[];
  /** 幂等性：no=每次都产新产物；task-keyed=同一任务不重复提交。 */
  idempotent: "no" | "task-keyed";
  /** 能否安全重试（false=重试可能重复计费）。 */
  retryable: boolean;
  /** 取消粒度：只能在步骤之间（正在跑的单步不会被强行打断）。 */
  cancelable: "between-steps";
  /** 执行后怎么核验真实状态。 */
  verify: string;
}

export const SKILL_CONTRACTS: Record<SkillId, SkillContract> = {
  "image.generate": {
    id: "image.generate",
    version: 1,
    title: "生成图片",
    risk: "write",
    requiredArgs: ["prompt"],
    preconditions: ["模型中心有可用的图片服务，或本机媒体桥在线"],
    successCriteria: ["任务落定后的产物路径非空", "每个产物文件真实存在"],
    idempotent: "no",
    retryable: false,
    cancelable: "between-steps",
    verify: "queryJobs 落定为「完成」+ path_exists 核验文件",
  },
  "image.edit": {
    id: "image.edit",
    version: 1,
    title: "按引用图生成变体",
    risk: "write",
    requiredArgs: ["sourceImage", "prompt"],
    preconditions: ["引用图由用户显式选择（不靠上下文猜）", "模型中心或媒体桥可用"],
    successCriteria: ["产物路径非空", "每个产物文件真实存在"],
    idempotent: "no",
    retryable: false,
    cancelable: "between-steps",
    verify: "queryJobs 落定 + path_exists 核验文件",
  },
  "canvas.organize": {
    id: "canvas.organize",
    version: 1,
    title: "整理画布",
    risk: "write",
    requiredArgs: ["board", "ops"],
    preconditions: ["画布页已打开", "board 名与当前画布一致"],
    successCriteria: ["画布文档已提交（可撤销）"],
    idempotent: "no",
    retryable: true,
    cancelable: "between-steps",
    verify: "画布 bridge 返回成功；用户可用撤销回退",
  },
  "video.compose": {
    id: "video.compose",
    version: 1,
    title: "合成视频",
    risk: "write",
    requiredArgs: ["seconds"],
    preconditions: ["用户已挑选候选（或显式提供 clips）"],
    successCriteria: ["mp4 文件真实存在"],
    idempotent: "no",
    retryable: true,
    cancelable: "between-steps",
    verify: "render_video 返回路径 + path_exists 核验",
  },
  "harness.task": {
    id: "harness.task",
    version: 1,
    title: "Harness 任务",
    risk: "read",
    requiredArgs: ["action"],
    preconditions: ["内置引擎可用"],
    successCriteria: ["只读：返回真实状态；运行：返回 run 标识"],
    idempotent: "task-keyed",
    retryable: false,
    cancelable: "between-steps",
    verify: "读取真实账本/状态；不伪造",
  },
  "file.export": {
    id: "file.export",
    version: 1,
    title: "导出文件",
    risk: "destructive",
    requiredArgs: ["path", "fromStep"],
    preconditions: ["上一步有产物", "目标目录存在", "用户已确认覆盖风险"],
    successCriteria: ["目标文件按给定路径真实存在"],
    idempotent: "task-keyed",
    retryable: false,
    cancelable: "between-steps",
    verify: "save_as 返回 + path_exists 核验目标",
  },
};

export function skillContract(id: SkillId): SkillContract | undefined {
  return SKILL_CONTRACTS[id];
}

/** 每步的预计耗时/费用：能算的写范围，算不出就明确「未知」（不编数字）。 */
export function estimateFor(skill: SkillId): string {
  switch (skill) {
    case "image.generate":
    case "image.edit":
      return "耗时/费用未知（取决于所配图片服务）";
    case "video.compose":
      return "本地合成，约数秒到 30 秒（取决于片长与机器）";
    case "canvas.organize":
      return "本地操作，通常 1 秒内";
    case "file.export":
      return "本地复制，通常 1 秒内";
    case "harness.task":
      return "只读查询，通常 1 秒内";
    default:
      return "未知";
  }
}

/** 把一串技能请求变成可审阅计划：连续 step-id、聚合风险与确认需求。 */
export function buildPlan(requests: SkillRequest[], meta: { taskId?: string } = {}): Plan {
  const items: PlanItem[] = requests.map((request, index) => {
    const described = describeRequest(request);
    const problems = validateRequest(request);
    const risk = riskFor(request);
    const needsConfirm = needsConfirmFor(request);
    return {
      id: `step-${index + 1}`,
      skill: request.skill,
      title: described.title,
      summary: described.summary,
      affects: described.affects,
      risk,
      needsConfirm,
      args: request.args ?? {},
      estimate: estimateFor(request.skill),
      problems,
    };
  });
  return {
    planId: newId("plan"),
    taskId: meta.taskId ?? newId("task"),
    version: 1,
    createdAt: Date.now(),
    items,
    executable: items.length > 0 && items.every((item) => item.problems.length === 0),
    needsConfirm: items.some((item) => item.needsConfirm),
    destructive: items.some((item) => item.risk === "destructive"),
  };
}

/**
 * 用户改计划参数（4.3「用户可以修改计划中的数量、时长、标题、选图和导出路径」）。
 * 纯函数：合并参数 → 重新校验 → 重算 executable/needsConfirm/destructive → 版本 +1。
 * 不在这里执行，也不改动画布/文件。
 */
export function updatePlanArgs(
  plan: Plan,
  stepId: string,
  patch: Record<string, unknown>,
): Plan {
  const items = plan.items.map((item) => {
    if (item.id !== stepId) return item;
    const args = { ...item.args, ...patch };
    // 换参考图的两种写法统一（M2-4 步骤 B）：
    // - 只 patch sourceImage（旧「换参考图」）= 整表替换成 [新图]（换，不是追加）；
    // - patch sourceImages（多选编辑）= 同步 sourceImage 为第一张，保持旧展示/审计兼容。
    if (typeof args.sourceImage === "string" && !Array.isArray(patch.sourceImages)) {
      args.sourceImages = [args.sourceImage];
    } else if (Array.isArray(args.sourceImages) && args.sourceImages.length > 0) {
      args.sourceImage = args.sourceImages[0];
    }
    const request: SkillRequest = { skill: item.skill, args };
    const described = describeRequest(request);
    const problems = validateRequest(request);
    return {
      ...item,
      args,
      problems,
      estimate: estimateFor(item.skill),
      title: described.title,
      summary: described.summary,
      affects: described.affects,
      needsConfirm: needsConfirmFor(request),
      risk: riskFor(request),
    };
  });
  return {
    ...plan,
    version: plan.version + 1,
    items,
    executable: items.length > 0 && items.every((item) => item.problems.length === 0),
    needsConfirm: items.some((item) => item.needsConfirm),
    destructive: items.some((item) => item.risk === "destructive"),
  };
}

export interface CreativeShortInput {
  /** 引用图（用户选的那张）。 */
  sourceImage: string;
  /** 多参考图（M2-4，可选）：完整列表（含第一张）；与 sourceImage 同时给时以合并去重为准。 */
  sourceImages?: string[];
  /** 生成几张变体（1–8，默认 4）。 */
  variants?: number;
  /** 挑几张进片子（1–5，默认 3）。 */
  pick?: number;
  /** 成片秒数（1–60，默认 15）。 */
  seconds?: number;
  /** 片头标题（可选）。 */
  title?: string;
  /**
   * 挑选规则（可选，M2-3 计划级）：确认计划即授权按它自动挑（命中写审计）。
   * 只支持程序可判定的说法（前N张/文件名含x）；认不出/没命中回落手挑。
   */
  pickRule?: string;
  /**
   * 用户原话（可选，M2-4 指代消歧）：只用来解析「第2张」这类**显式**指代；
   * 不解析「那个更好看的」这类需要主观判断的说法。
   */
  referenceHint?: string;
  /** 导出到哪（必须绝对路径）。 */
  exportPath: string;
}

/**
 * M1 主线：一张图做变体 → 挑几张合成短片 → 加标题 → 导出到桌面。
 * 只产出计划，不执行。
 */
/**
 * 显式指代解析（M2-4 指代消歧 v1）：只认用户**明说**的第 N 张，绝不从上下文猜。
 * 支持：第1张 / 第一张 / 第 2 幅 / 第三图 / 最后一张。
 * 返回 0 基下标与原文片段；没提到返回 null。
 */
export function parseExplicitReference(text: string): { index: number; raw: string } | null {
  const value = (text ?? "").trim();
  if (!value) return null;
  const digits: Record<string, number> = {
    一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
  };
  const match = value.match(/第\s*([0-9]+|[一二三四五六七八九十])\s*[张幅图]/);
  if (match) {
    const token = match[1];
    const number = /^[0-9]+$/.test(token) ? Number(token) : (digits[token] ?? 0);
    if (number >= 1) return { index: number - 1, raw: match[0] };
    return null;
  }
  const last = value.match(/最后\s*(?:一\s*)?[张幅图]/);
  if (last) {
    // 「最后一张」的下标取决于参考图张数，这里用 -1 表示「末尾」，由调用方换算。
    return { index: -1, raw: last[0] };
  }
  return null;
}

/** 把参考图顺序写成可读句子（顺序即第 1/2/3 张，供 prompt 与审计共用）。 */
export function describeSourceOrder(sources: string[]): string {
  return sources
    .map((path, position) => `第${position + 1}张=${path.split(/[\\/]/).pop() ?? path}`)
    .join("、");
}
/**
 * 变体步骤的提示词。多图时才追加顺序说明；用户**显式**指定了第 N 张就把这句写进去，
 * 否则不加任何主观描述（不替用户判断「哪张更好看」）。
 */
export function variantPrompt(sources: string[], referenceHint?: string): string {
  const base = "保持主体与构图，做风格变体";
  if (sources.length <= 1) return base;
  const order = `参考图顺序：${describeSourceOrder(sources)}`;
  const ref = parseExplicitReference(referenceHint ?? "");
  if (!ref) return `${base}；${order}`;
  const resolved = ref.index < 0 ? sources.length - 1 : ref.index;
  if (resolved >= sources.length) return `${base}；${order}`;
  return `${base}；${order}；按你的要求重点参考第${resolved + 1}张`;
}
export function planCreativeShort(input: CreativeShortInput): Plan {
  // 变体张数上限跟 Rust `submit_job` 一致（1–4）：超了会被后端静默夹，计划里应先夹好并如实展示。
  const variants = Math.max(1, Math.min(4, input.variants ?? 4));
  const pick = Math.max(1, Math.min(variants, input.pick ?? 3));
  const seconds = Math.max(1, Math.min(60, input.seconds ?? 15));
  // 多参考图（M2-4 步骤 B）：sourceImages 数组优先（首张与 sourceImage 同步，兼容旧展示/审计）。
  const sources = effectiveSources({
    sourceImages: input.sourceImages ?? [],
    sourceImage: input.sourceImage,
  });
  return buildPlan([
    {
      skill: "image.edit",
      args: {
        sourceImage: sources[0] ?? "",
        ...(sources.length > 1 ? { sourceImages: sources } : {}),
        prompt: variantPrompt(sources, input.referenceHint),
        // 把原话留在计划里：之后「再加一张」时还能按它判断「第N张」，否则这句就丢了。
        ...(input.referenceHint?.trim() ? { referenceHint: input.referenceHint.trim() } : {}),
        count: variants,
        pick,
      },
    },
    {
      skill: "video.compose",
      args: {
        clipsFromStep: 1,
        pick,
        seconds,
        title: input.title ?? "",
        ...(input.pickRule?.trim() ? { rule: input.pickRule.trim() } : {}),
      },
    },
    {
      skill: "file.export",
      args: { fromStep: 2, path: input.exportPath },
    },
  ]);
}

/** 计划里需要用户确认的步骤（给 UI/语音用）。 */
export function confirmSteps(plan: Plan): PlanItem[] {
  return plan.items.filter((item) => item.needsConfirm);
}

/**
 * 画布整理计划（M2-5 可达性）：单步 canvas.organize，board 留空 = 当前画布。
 * ops 必须在白名单内（validateRequest 会拦 group 等复杂操作）。
 */
export function planCanvasOrganize(
  ops: Array<{ type: "layout" } | { type: "addText" | "addPrompt"; text: string }>,
): Plan {
  return buildPlan([{ skill: "canvas.organize", args: { board: "", ops } }]);
}

/**
 * 「变体→挑一张导出」流程形状（M2-6b）：生成 N 张变体 → 用户挑 1 张（挑选门，不静默取第一张）
 * → 导出。与主线（变体→合成→导出）共享同一套挑选门与导出确认。
 */
export function planVariantsExport(input: {
  sourceImage: string;
  sourceImages?: string[];
  count?: number;
  exportPath: string;
  /** 用户原话（可选）：只解析「第2张」这类显式指代。 */
  referenceHint?: string;
}): Plan {
  const count = Math.max(1, Math.min(4, input.count ?? 4));
  const sources = effectiveSources({
    sourceImages: input.sourceImages ?? [],
    sourceImage: input.sourceImage,
  });
  return buildPlan([
    {
      skill: "image.edit",
      args: {
        sourceImage: sources[0] ?? "",
        ...(sources.length > 1 ? { sourceImages: sources } : {}),
        prompt: variantPrompt(sources, input.referenceHint),
        count,
      },
    },
    {
      skill: "file.export",
      args: { fromStep: 1, pickFromStep: true, path: input.exportPath },
    },
  ]);
}

/** 计划是否卡在参数问题上（有问题的步骤全部列出，不静默跳过）。 */
export function blockingProblems(plan: Plan): Array<{ id: string; title: string; problems: string[] }> {
  return plan.items
    .filter((item) => item.problems.length > 0)
    .map((item) => ({ id: item.id, title: item.title, problems: item.problems }));
}
