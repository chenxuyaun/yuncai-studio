/**
 * 技能执行器（M1）：把「计划项」落到云章已有命令上，并在每步之后检查真实产物。
 *
 * 为什么用依赖注入：执行会碰 Tauri 命令（submit_job/render_video/save_as/harness），
 * 但这里只写编排逻辑（参数映射、轮询、产物检查、失败如实返回）。依赖从参数传进来，
 * node 侧用假依赖就能断言「提交了什么、等到了什么、失败怎么报」，不碰真实服务。
 *
 * 口径：不重试（失败即停，交给用户决定）；不伪造成功（没有产物路径就是失败）；
 * 不把密钥/令牌放进 args 或 detail。
 */
import type { PlanItem } from "./types";
import { explainUpstreamError } from "./error-hints";
import { critiqueGeneratedImage, MAX_AUTO_CRITIQUE_RETRIES } from "../workspace/planner.service";

export interface ExecContext {
  /** 已完成步骤的产物路径，按 step-id 索引（如 step-1 → [a.png,...]）。 */
  outputs: Record<string, string[]>;
  /** 用户挑选结果（按产物步骤 id）。没有就不许静默挑片，见 requiresSelection。 */
  selections?: Record<string, string[]>;
}

export interface JobLike {
  id: string;
  status: string;
  resultPath: string | null;
  message: string | null;
}

export interface QueryResultLike {
  id: string;
  found: boolean;
  job: JobLike | null;
  note: string | null;
}

export interface VideoPlanLike {
  clips: Array<{ path: string; duration: number; motion: string; caption?: string }>;
  width: number;
  height: number;
  fps: number;
  transition: string;
  transitionDuration: number;
}

export interface ExecutorDeps {
  submitJob(payload: {
    prompt: string;
    ratio: string;
    longEdge: number;
    count: number;
    sourceImage?: string | null;
    /** 多参考图（M2-4 步骤 B）：完整列表（按序）；kernel 侧数组语义由步骤 A 提供。 */
    sourceImages?: string[] | null;
  }): Promise<string[] | null>;
  queryJobs(ids: string[]): Promise<QueryResultLike[]>;
  /**
   * 出图任务提交成功后立刻回调（把 jobId 交给运行时记进快照）。
   * 有了它，应用重启后才能按 job ID 对账，而不是一律让用户去任务页盲查。
   */
  onJobsSubmitted?(stepId: string, jobIds: string[]): void;
  renderVideo(plan: VideoPlanLike): Promise<{ path: string }>;
  /** 画一张片头标题卡并落盘（复用现有前端 canvas 实现）；不提供就不能声称加了标题。 */
  renderTitleCard?(input: {
    width: number;
    height: number;
    title: string;
    subtitle?: string;
    fileName?: string;
  }): Promise<string>;
  saveAs(source: string, suggested?: string): Promise<string | null>;
  applyCanvasOps(board: string, ops: unknown[]): Promise<string | void>;
  harnessStatus(): Promise<unknown>;
  harnessRun(template: string): Promise<unknown>;
  /** 产物核验（只读）：路径是否真实存在。不提供就跳过核验（浏览器/测试）。 */
  pathExists?(paths: string[]): Promise<boolean[]>;
  /** 导出前置检查：目标目录是否存在。 */
  dirExists?(path: string): Promise<boolean>;
  sleep(ms: number): Promise<void>;
  now(): number;
  /** 出图轮询总时限（毫秒），默认 10 分钟；超时如实失败，提示去任务页继续跟踪。 */
  timeoutMs?: number;
  /** 取消信号：轮询到一半用户取消时停止等待（不删已完成产物、不重新下单）。 */
  shouldAbort?: () => boolean;
  /** 用户取消时尽力取消尚未完成的后台任务（避免排队任务继续消耗额度）。 */
  cancelJob?(id: string): Promise<void>;
}

export interface ExecResult {
  ok: boolean;
  /** 人话结果（成功给产物路径/数量，失败给原因）。 */
  detail: string;
  /** 真实产物路径（成功时非空；供下一步/导出使用）。 */
  outputs?: string[];
  /** 结构化失败码：conflict = 目标已存在，需用户单独确认覆盖。 */
  code?: "conflict";
  conflictPath?: string;
}

/** job 的落定状态（重试/对账判断用，与 job_store 的状态文案一致）。 */
export const SETTLED = new Set(["完成", "失败", "已取消"]);

/** 核验产物确实存在；返回缺失的路径（deps 没提供核验能力时返回空，不假装校验过）。 */
async function missingOutputs(paths: string[], deps: ExecutorDeps): Promise<string[]> {
  if (!deps.pathExists || paths.length === 0) return [];
  const flags = await deps.pathExists(paths);
  return paths.filter((_, index) => !flags[index]);
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** 轮询 till settled；返回完成任务的产物路径，失败/超时抛可读错误。 */
async function waitForJobs(ids: string[], deps: ExecutorDeps): Promise<string[]> {
  const deadline = deps.now() + (deps.timeoutMs ?? 10 * 60_000);
  let sawAnyJob = false;
  for (;;) {
    if (deps.shouldAbort?.()) {
      throw new Error("已取消：停止等待任务（已完成产物保留，不会重新下单）");
    }
    const results = await deps.queryJobs(ids);
    const byId = new Map<string, JobLike>();
    for (const result of results) {
      if (result.found && result.job) byId.set(result.id, result.job);
    }
    if (byId.size > 0) sawAnyJob = true;
    if (!sawAnyJob && results.length > 0 && results.every((item) => !item.found)) {
      throw new Error("任务队列里找不到这些 job（服务可能重启过），请去任务页确认");
    }
    const pending = ids.filter((id) => {
      const job = byId.get(id);
      return !job || !SETTLED.has(job.status);
    });
    if (pending.length === 0) {
      const failed = ids
        .map((id) => byId.get(id))
        .filter((job): job is JobLike => !!job && job.status !== "完成");
      if (failed.length > 0) {
        const first = failed[0];
        // 上游英文报错要翻译成「原因 + 下一步」，否则用户只会看到一串看不懂的句子。
        const hint = explainUpstreamError(String(first.message ?? first.status ?? ""));
        throw new Error(
          `${failed.length} 个任务失败/取消：${hint.message}（去任务页看详情）`,
        );
      }
      return ids
        .map((id) => byId.get(id)?.resultPath ?? null)
        .filter((path): path is string => !!path);
    }
    if (deps.now() > deadline) {
      throw new Error("等待出图超时（任务可能还在后端跑：去创作台点「继续跟踪」，不要重新下单）");
    }
    await deps.sleep(400);
  }
}

async function runImage(item: PlanItem, deps: ExecutorDeps): Promise<ExecResult> {
  const args = item.args ?? {};
  // 多参考图（M2-4 步骤 B）：sourceImages 数组优先，sourceImage 单值兜底；合并去重保序（顺序=第 1/2 张）。
  const sources: string[] = [];
  for (const raw of [
    ...(Array.isArray(args.sourceImages) ? args.sourceImages : []),
    typeof args.sourceImage === "string" ? args.sourceImage : "",
  ]) {
    const value = typeof raw === "string" ? raw.trim() : "";
    if (value && !sources.includes(value)) sources.push(value);
  }
  let ids: string[] | null;
  try {
    ids = await deps.submitJob({
      prompt: text(args.prompt),
      ratio: text(args.ratio) || "3:2",
      longEdge: Number(args.longEdge ?? 1024),
      count: Number(args.count ?? 1),
      sourceImage: sources[0] ?? null,
      ...(sources.length > 1 ? { sourceImages: sources } : {}),
    });
  } catch (error) {
    // 提交可能已在后端生效、只是响应没回来：不能让人直接重试（会重复计费）。
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `提交出图任务时出错：${reason}。任务可能已经进了后端：先去任务页核对，确认没有这一单再重试。`,
    );
  }
  if (!ids || ids.length === 0) {
    throw new Error("没有后端（浏览器预览）或提交被拒绝，未产生任务");
  }
  // 提交成功立刻把 jobId 交出去（运行时记进快照）：重启后才能按 ID 对账，不重复下单。
  deps.onJobsSubmitted?.(item.id, ids);
  const outputs = await waitForJobs(ids, deps);
  const missing = await missingOutputs(outputs, deps);
  if (missing.length > 0) {
    throw new Error(`产物核验失败：${missing.length} 个文件不存在（${missing[0]}）`);
  }

  let finalOutputs = outputs;
  let critiqueNote = "";
  const wantCritique = args.autoCritique === true || args.critique === true;
  const maxRetries = Math.max(
    0,
    Math.min(MAX_AUTO_CRITIQUE_RETRIES, Number(args.maxAutoRetries ?? 1) || 0),
  );
  if (wantCritique && finalOutputs.length > 0) {
    let attempt = 0;
    while (attempt <= maxRetries) {
      const { critique, error } = await critiqueGeneratedImage({
        imagePath: finalOutputs[0],
        goal: text(args.prompt),
        briefNotes: typeof args.briefNotes === "string" ? args.briefNotes : null,
      });
      if (!critique) {
        if (error) critiqueNote = `（视觉自检已跳过：${error}）`;
        break;
      }
      if (critique.passed || attempt >= maxRetries || !critique.fixPrompt?.trim()) {
        const issues = critique.issues.length ? `；问题：${critique.issues.join("、")}` : "";
        critiqueNote = `（视觉自检 ${critique.score} 分${critique.passed ? "通过" : "未通过"}${issues}）`;
        break;
      }
      attempt += 1;
      const retryIds = await deps.submitJob({
        prompt: critique.fixPrompt.trim(),
        ratio: text(args.ratio) || "3:2",
        longEdge: Number(args.longEdge ?? 1024),
        count: 1,
        sourceImage: finalOutputs[0],
      });
      if (!retryIds?.length) break;
      deps.onJobsSubmitted?.(item.id, retryIds);
      const retryOutputs = await waitForJobs(retryIds, deps);
      const retryMissing = await missingOutputs(retryOutputs, deps);
      if (retryMissing.length === 0 && retryOutputs.length > 0) {
        finalOutputs = retryOutputs;
      } else {
        break;
      }
    }
  }

  const cite =
    sources.length > 1
      ? `（引用 ${sources.length} 张：${sources.map((path) => path.split(/[\\/]/).pop()).join("、")}，按此顺序；比例 ${text(args.ratio) || "3:2"}）`
      : sources[0]
        ? `（引用：${sources[0].split(/[\\/]/).pop()}，比例 ${text(args.ratio) || "3:2"}）`
        : `（比例 ${text(args.ratio) || "3:2"}）`;
  return {
    ok: true,
    detail: `已生成 ${finalOutputs.length} 张：${finalOutputs.map((path) => path.split(/[\\/]/).pop()).join("、")}${cite}${critiqueNote}`,
    outputs: finalOutputs,
  };
}

/** 这一步是否依赖「用户先挑候选」；是就返回来源步骤与可选上限。 */
export function requiresSelection(
  item: PlanItem,
): { fromStep: number; limit: number } | null {
  if (item.skill === "video.compose") {
    const fromStep = Number(item.args?.clipsFromStep);
    if (!Number.isFinite(fromStep)) return null;
    return { fromStep, limit: Number(item.args?.pick ?? 3) };
  }
  // 导出也可以走挑选门（「变体→挑一张导出」形状）：pickFromStep 表示从该步产物里挑 1 张，
  // 不许静默取第一张（多产物静默切片违反 4.2）。
  if (item.skill === "file.export" && item.args?.pickFromStep === true) {
    const fromStep = Number(item.args?.fromStep);
    if (!Number.isFinite(fromStep)) return null;
    return { fromStep, limit: 1 };
  }
  return null;
}

async function runVideo(item: PlanItem, ctx: ExecContext, deps: ExecutorDeps): Promise<ExecResult> {
  const args = item.args ?? {};
  const fromStep = Number(args.clipsFromStep);
  const pick = Number(args.pick ?? 3);
  let clips: string[];
  if (Number.isFinite(fromStep)) {
    const selected = ctx.selections?.[`step-${fromStep}`];
    if (!selected || selected.length === 0) {
      throw new Error(
        `第 ${fromStep} 步的产物还没挑：请先选 1–${pick} 张（我不会替你静默挑）`,
      );
    }
    clips = selected.slice(0, pick);
  } else {
    clips = Array.isArray(args.clips) ? (args.clips as string[]) : [];
  }
  if (clips.length === 0) {
    throw new Error("没有可用的镜头素材（上一步没有产物，或素材清单为空）");
  }
  const seconds = Number(args.seconds ?? 15);
  const title = text(args.title);

  // 标题卡：复用现有 canvas 片头卡实现；没有这个能力就如实失败，不假装加了标题。
  let titlePath = "";
  if (title) {
    if (!deps.renderTitleCard) {
      throw new Error("当前环境没有标题卡能力，不能假装加了标题（请去掉标题或换桌面端）");
    }
    titlePath = await deps.renderTitleCard({
      width: 1280,
      height: 720,
      title,
      fileName: `assistant-title-${Date.now()}.png`,
    });
    const missingTitle = await missingOutputs([titlePath], deps);
    if (missingTitle.length > 0) {
      throw new Error(`标题卡核验失败：文件不存在（${titlePath}）`);
    }
  }

  // 总时长仍按用户要的 seconds：标题卡占一段（≤总长 1/4），其余均分给镜头。
  const titleSeconds = titlePath ? Math.min(2, Math.max(1, seconds / 4)) : 0;
  const perClip = Math.max(1, Math.min(15, (seconds - titleSeconds) / clips.length));
  const plan: VideoPlanLike = {
    clips: [
      ...(titlePath
        ? [{ path: titlePath, duration: Number(titleSeconds.toFixed(2)), motion: "none" }]
        : []),
      ...clips.map((path) => ({
        path,
        duration: Number(perClip.toFixed(2)),
        motion: "in",
      })),
    ],
    width: 1280,
    height: 720,
    fps: 30,
    transition: "fade",
    transitionDuration: 0.6,
  };
  let result: { path: string };
  try {
    result = await deps.renderVideo(plan);
  } catch (error) {
    // 合成中途失败可能已经写了半成品：如实说明，不自动删。
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `合成失败：${reason}。已生成的片段或半成品可能还在视频目录里（不会自动删除），可去视频页核对后再重试。`,
    );
  }
  const missing = await missingOutputs([result.path], deps);
  if (missing.length > 0) {
    throw new Error(`成片核验失败：文件不存在（${result.path}）`);
  }
  const actualSeconds = Number(
    (titleSeconds + perClip * clips.length).toFixed(2),
  );
  const asked = Number(args.seconds ?? 15);
  const durationNote =
    Math.abs(actualSeconds - asked) > 0.5
      ? `实际 ${actualSeconds} 秒（每个镜头最少 1 秒，${clips.length} 个镜头${titlePath ? "＋标题卡" : ""}，凑不到 ${asked} 秒）`
      : `时长 ${actualSeconds} 秒`;
  return {
    ok: true,
    detail: `成片已生成${title ? "（含标题卡）" : ""}：${result.path}（${durationNote}，${clips.length} 个镜头）`,
    outputs: [result.path],
  };
}

async function runExport(item: PlanItem, ctx: ExecContext, deps: ExecutorDeps): Promise<ExecResult> {
  const args = item.args ?? {};
  const fromStep = Number(args.fromStep);
  const stepKey = `step-${fromStep}`;
  // pickFromStep：导出哪一张由用户挑（selection 门）；没挑就是没导出的资格，不静默取第一张。
  let source: string | undefined;
  if (args.pickFromStep === true) {
    const chosen = ctx.selections?.[stepKey];
    if (!chosen || chosen.length !== 1) {
      throw new Error(`第 ${fromStep} 步的产物还没挑：请先选 1 张（我不会替你静默挑）`);
    }
    source = chosen[0];
  } else {
    source = ctx.outputs[stepKey]?.[0];
  }
  if (!source) {
    throw new Error(`第 ${fromStep} 步还没有产物，不能导出（先确认前一步成功）`);
  }
  const target = text(args.path);
  // 目标就是来源文件：复制到自身会截断源文件（Windows fs::copy 语义），直接拒绝。
  const norm = (value: string) => value.replace(/\//g, "\\").trim().toLowerCase();
  if (target && norm(target) === norm(source)) {
    throw new Error(`导出目标就是来源文件本身（${target}）：换一个文件名或位置，别把它覆盖掉`);
  }
  const dir = target.replace(/[\\/][^\\/]*$/, "");
  if (deps.dirExists && dir && !(await deps.dirExists(dir))) {
    throw new Error(`导出目录不存在：${dir}（先建好目录或换个位置，我不会替你建目录）`);
  }
  // 同名覆盖必须单步确认：没带 overwrite 就返回结构化 conflict，不落盘。
  if (deps.pathExists && target) {
    const [exists] = await deps.pathExists([target]);
    if (exists && args.overwrite !== true) {
      return {
        ok: false,
        code: "conflict",
        conflictPath: target,
        detail: `目标已存在：${target}（要覆盖得你单独确认；我不会直接覆盖）`,
      };
    }
  }
  let saved: string | null;
  try {
    saved = await deps.saveAs(source, target);
  } catch (error) {
    // 复制失败可能留下部分目标文件：不谎称「什么都没写」。
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `导出失败：${reason}。目标文件可能已写入一部分，请先核对再决定是否重试（覆盖仍需再次确认）。`,
    );
  }
  if (!saved) throw new Error("导出被取消（没有选择目标位置）");
  return {
    ok: true,
    detail: `已导出到 ${saved}（来源：第 ${Number.isFinite(fromStep) ? fromStep : "?"} 步产物）`,
    outputs: [saved],
  };
}

async function runCanvas(item: PlanItem, deps: ExecutorDeps): Promise<ExecResult> {
  const args = item.args ?? {};
  const board = text(args.board);
  const ops = Array.isArray(args.ops) ? (args.ops as unknown[]) : [];
  // handler 返回真实执行摘要（动了什么）；没给就退回计数（旧实现兼容）。
  const summary = await deps.applyCanvasOps(board, ops);
  return { ok: true, detail: summary || `已整理画布「${board}」：${ops.length} 个操作` };
}

async function runHarness(item: PlanItem, deps: ExecutorDeps): Promise<ExecResult> {
  const args = item.args ?? {};
  if (text(args.action) === "run") {
    const result = await deps.harnessRun(text(args.template));
    return { ok: true, detail: `已提交 Harness 任务：${JSON.stringify(result).slice(0, 160)}` };
  }
  const status = await deps.harnessStatus();
  return { ok: true, detail: `Harness 状态：${JSON.stringify(status).slice(0, 200)}` };
}

/**
 * 执行一个计划项。参数有问题直接失败（不静默跳过）；任何异常都转成可读的失败结果，
 * 由会话状态机决定停止或询问用户。
 */
export async function executeItem(
  item: PlanItem,
  ctx: ExecContext,
  deps: ExecutorDeps,
): Promise<ExecResult> {
  if (item.problems.length > 0) {
    return { ok: false, detail: `参数有问题：${item.problems.join("；")}` };
  }
  try {
    switch (item.skill) {
      case "image.generate":
      case "image.edit":
        return await runImage(item, deps);
      case "video.compose":
        return await runVideo(item, ctx, deps);
      case "file.export":
        return await runExport(item, ctx, deps);
      case "canvas.organize":
        return await runCanvas(item, deps);
      case "harness.task":
        return await runHarness(item, deps);
      default:
        return { ok: false, detail: `未知技能：${String(item.skill)}` };
    }
  } catch (error) {
    return { ok: false, detail: String(error instanceof Error ? error.message : error) };
  }
}

/** 顺序执行整个计划；某步失败立即停止（不自动重试），并返回已完成步骤的产物。 */
export async function executePlan(
  plan: { items: PlanItem[] },
  deps: ExecutorDeps,
  context: { selections?: Record<string, string[]> } = {},
): Promise<{
  ok: boolean;
  outputs: Record<string, string[]>;
  results: Array<{ stepId: string; ok: boolean; detail: string }>;
  stoppedAt: string | null;
}> {
  const outputs: Record<string, string[]> = {};
  const results: Array<{ stepId: string; ok: boolean; detail: string }> = [];
  for (const item of plan.items) {
    const result = await executeItem(
      item,
      { outputs, selections: context.selections },
      deps,
    );
    results.push({ stepId: item.id, ok: result.ok, detail: result.detail });
    if (!result.ok) {
      return { ok: false, outputs, results, stoppedAt: item.id };
    }
    if (result.outputs && result.outputs.length > 0) outputs[item.id] = result.outputs;
  }
  return { ok: true, outputs, results, stoppedAt: null };
}
