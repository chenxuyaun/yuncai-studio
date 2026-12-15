/**
 * 云章智能内核（AGI-ready Creative Kernel）：
 * 统一「意图理解 → 方案规划 → 工具执行 → VLM 自检 → 受控修复 → 工程交付」自主闭环。
 *
 * 设计原则：
 * 1. 不与任何单一模型绑定，通过 KernelTools 依赖注入调度底层能力；
 * 2. 严格受预算上限（maxImageCalls）与 AbortSignal 约束，用户可随时中止；
 * 3. 每一步产出结构化 ExecutionTrace，可观察、可回溯、可单测。
 */
import { createDesignDocument, type DesignDocument } from "../document/schema/document.schema";
import type { CreativeBrief, VisionCritique } from "../../lib/workspace/planner.service";
import type { BehavioralPreference } from "../ai/preference-memory";

export type KernelStepStatus = "pending" | "running" | "done" | "skipped" | "failed";

export type KernelStepTrace = {
  id: string;
  label: string;
  status: KernelStepStatus;
  detail: string;
  durationMs?: number;
};

export type KernelGoal = {
  goal: string;
  projectId?: string;
  collectionSummary?: string;
  preference?: BehavioralPreference | null;
  budget?: { maxImageCalls?: number };
  signal?: AbortSignal;
  onTrace?: (traces: KernelStepTrace[]) => void;
};

export type KernelAssetResult = {
  assetId: string;
  filePath: string;
  width: number;
  height: number;
};

export interface KernelTools {
  planBrief(goal: string, context: string): Promise<CreativeBrief | null>;
  generateImage(params: {
    prompt: string;
    negativePrompt?: string;
    ratio: string;
    sourceImage?: string | null;
  }): Promise<KernelAssetResult>;
  critiqueImage(imagePath: string, goal: string, notes?: string | null): Promise<VisionCritique | null>;
  saveDocument(doc: DesignDocument, snapshotLabel: string): Promise<void>;
}

export type KernelOutcome = {
  ok: boolean;
  aborted?: boolean;
  document: DesignDocument | null;
  traces: KernelStepTrace[];
  imageCallsUsed: number;
  error?: string;
};

export async function runCreativeKernel(
  input: KernelGoal,
  tools: KernelTools,
): Promise<KernelOutcome> {
  const maxImageCalls = Math.max(1, Math.min(3, input.budget?.maxImageCalls ?? 2));
  const traces: KernelStepTrace[] = [];
  let imageCallsUsed = 0;

  const pushTrace = (
    id: string,
    label: string,
    status: KernelStepStatus,
    detail: string,
    durationMs?: number,
  ) => {
    const idx = traces.findIndex((t) => t.id === id);
    const entry: KernelStepTrace = { id, label, status, detail, durationMs };
    if (idx >= 0) traces[idx] = entry;
    else traces.push(entry);
    input.onTrace?.([...traces]);
  };

  const checkAborted = (): boolean => Boolean(input.signal?.aborted);

  try {
    // 1. 组装上下文与偏好约束
    const t0 = Date.now();
    pushTrace("context", "意图与上下文建模", "running", "正在整合项目规范与偏好记忆…");
    const ctxParts: string[] = [];
    if (input.collectionSummary?.trim()) ctxParts.push(`资产规范：${input.collectionSummary.trim()}`);
    if (input.preference?.acceptedStyles.length) {
      ctxParts.push(`偏好风格：${input.preference.acceptedStyles.slice(0, 3).join("、")}`);
    }
    if (input.preference?.acceptedColors.length) {
      ctxParts.push(`偏好配色：${input.preference.acceptedColors.slice(0, 3).join("、")}`);
    }
    const contextStr = ctxParts.join("；");
    pushTrace("context", "意图与上下文建模", "done", contextStr || "无额外约束，按目标自由发挥", Date.now() - t0);

    if (checkAborted()) {
      return { ok: false, aborted: true, document: null, traces, imageCallsUsed, error: "用户已中止执行" };
    }

    // 2. 自主规划视觉简报
    const t1 = Date.now();
    pushTrace("plan", "自主视觉规划", "running", "正在拆解构图、配色与生成指令…");
    const brief = await tools.planBrief(input.goal, contextStr);
    const prompt = brief?.refinedPrompt?.trim() || input.goal.trim();
    const ratio = brief?.suggestedRatio || "1:1";
    pushTrace(
      "plan",
      "自主视觉规划",
      "done",
      brief ? `已生成结构化简报（比例 ${ratio}）` : "未配置规划模型，直接使用原始目标",
      Date.now() - t1,
    );

    if (checkAborted()) {
      return { ok: false, aborted: true, document: null, traces, imageCallsUsed, error: "用户已中止执行" };
    }

    // 3. 执行生图
    const t2 = Date.now();
    pushTrace("generate", "视觉生成执行", "running", "正在调度出图引擎生成底图…");
    let asset = await tools.generateImage({
      prompt,
      negativePrompt: brief?.negativePrompt ?? undefined,
      ratio,
    });
    imageCallsUsed += 1;
    pushTrace("generate", "视觉生成执行", "done", `已产出底图（${asset.width}×${asset.height}）`, Date.now() - t2);

    if (checkAborted()) {
      return { ok: false, aborted: true, document: null, traces, imageCallsUsed, error: "用户已中止执行" };
    }

    // 4. VLM 反思验证 + 受控修复（受 maxImageCalls 预算限制）
    const t3 = Date.now();
    pushTrace("critique", "VLM 质量反思", "running", "正在检查构图、文字与目标一致性…");
    const critique = await tools.critiqueImage(asset.filePath, input.goal, brief?.layoutNotes);
    if (!critique) {
      pushTrace("critique", "VLM 质量反思", "skipped", "当前环境未启用视觉评审模型，跳过自检", Date.now() - t3);
    } else if (critique.passed) {
      pushTrace("critique", "VLM 质量反思", "done", `评审通过（${critique.score} 分）`, Date.now() - t3);
    } else if (imageCallsUsed < maxImageCalls && critique.fixPrompt?.trim()) {
      pushTrace(
        "critique",
        "VLM 质量反思",
        "done",
        `发现问题（${critique.score} 分）：${critique.issues.join("、") || "细节待修正"}，触发受控修复`,
        Date.now() - t3,
      );
      if (checkAborted()) {
        return { ok: false, aborted: true, document: null, traces, imageCallsUsed, error: "用户已中止执行" };
      }
      const t4 = Date.now();
      pushTrace("repair", "定向修正重绘", "running", critique.fixPrompt.trim());
      asset = await tools.generateImage({
        prompt: critique.fixPrompt.trim(),
        negativePrompt: brief?.negativePrompt ?? undefined,
        ratio,
        sourceImage: asset.filePath,
      });
      imageCallsUsed += 1;
      pushTrace("repair", "定向修正重绘", "done", "已完成修正并更新底图", Date.now() - t4);
    } else {
      pushTrace(
        "critique",
        "VLM 质量反思",
        "done",
        `未通过（${critique.score} 分），已达预算上限（${imageCallsUsed}/${maxImageCalls}），保留当前图供人工微调`,
        Date.now() - t3,
      );
    }

    // 5. 组装可编辑 DesignDocument 工程
    const t5 = Date.now();
    pushTrace("compose", "构建可编辑工程", "running", "正在组装底图与可编辑文字图层…");
    const doc = createDesignDocument({
      projectId: input.projectId || "default",
      title: input.goal.trim().slice(0, 24) || "智能创作工程",
      width: asset.width || 1024,
      height: asset.height || 1024,
      children: [
        {
          id: `img-kernel-${Date.now().toString(36)}`,
          type: "image",
          name: "主视觉底图",
          visible: true,
          locked: false,
          opacity: 1,
          blendMode: "normal",
          assetId: asset.assetId,
          src: asset.filePath,
          transform: {
            x: 0,
            y: 0,
            width: asset.width || 1024,
            height: asset.height || 1024,
            rotation: 0,
          },
          aiSource: { prompt },
        },
        {
          id: `txt-kernel-${Date.now().toString(36)}`,
          type: "text",
          name: "主标题层",
          visible: true,
          locked: false,
          opacity: 1,
          blendMode: "normal",
          text: input.goal.trim().slice(0, 18) || "云章 Studio",
          transform: {
            x: 64,
            y: 72,
            width: Math.max(200, (asset.width || 1024) - 128),
            height: 110,
            rotation: 0,
          },
          style: {
            fontFamily: "PingFang SC, Microsoft YaHei, sans-serif",
            fontSize: 54,
            fontWeight: 700,
            color: input.preference?.acceptedColors[0] || "#FFFFFF",
            lineHeight: 1.3,
            letterSpacing: 0,
            textAlign: "left",
          },
        },
      ],
    });
    await tools.saveDocument(doc, "智能内核初始交付");
    pushTrace("compose", "构建可编辑工程", "done", `已落盘可编辑工程「${doc.title}」`, Date.now() - t5);

    return { ok: true, document: doc, traces, imageCallsUsed };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    pushTrace("error", "执行异常", "failed", msg);
    return { ok: false, document: null, traces, imageCallsUsed, error: msg };
  }
}
