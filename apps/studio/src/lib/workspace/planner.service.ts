/**
 * Step 1：生图前意图策划（Creative Planner）+ 生图后多模态视觉自检（VLM Critique）。
 *
 * 严格遵循「辅助理解失败不阻塞出图」原则：
 * 浏览器预览、未配置对话服务或模型不支持视觉输入时，优雅降级并如实返回原因。
 */
import { invoke, inTauri } from "../api-base";
import { saiosRpc } from "../../saios/saios-api";

export type CreativeBrief = {
  refinedPrompt: string;
  negativePrompt?: string | null;
  suggestedRatio?: string | null;
  layoutNotes?: string | null;
  variants: string[];
  model: string;
};

export type VisionCritique = {
  passed: boolean;
  score: number;
  issues: string[];
  fixPrompt?: string | null;
  model: string;
};

/** 建议的视觉自检上限（防止无限重试烧额度）。 */
export const MAX_AUTO_CRITIQUE_RETRIES = 2;

export async function planVisualBrief(params: {
  prompt: string;
  memoryContext?: string;
  refNames?: string[];
}): Promise<CreativeBrief | null> {
  const prompt = params.prompt.trim();
  if (!prompt || !inTauri) return null;
  try {
    return await invoke<CreativeBrief>("plan_visual_brief", {
      prompt,
      memoryContext: params.memoryContext || null,
      refNames: params.refNames?.length ? params.refNames : null,
    });
  } catch {
    return null;
  }
}

export async function critiqueGeneratedImage(params: {
  imagePath: string;
  goal: string;
  briefNotes?: string | null;
}): Promise<{ critique: VisionCritique | null; error: string | null }> {
  if (!params.imagePath.trim()) {
    return { critique: null, error: "缺少待检图片路径" };
  }
  try {
    const critique = inTauri
      ? await invoke<VisionCritique>("critique_generated_image", {
          imagePath: params.imagePath,
          goal: params.goal,
          briefNotes: params.briefNotes ?? null,
        })
      : await saiosRpc<VisionCritique>("critique_generated_image", {
          imagePath: params.imagePath,
          goal: params.goal,
          briefNotes: params.briefNotes ?? null,
        });
    return { critique, error: null };
  } catch (error) {
    return {
      critique: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
