export type GoalTargetPage =
  | "character"
  | "novel"
  | "image"
  | "comic"
  | "video"
  | "music"
  | "knowledge";

export interface GoalStep {
  id: string;
  step: number;
  title: string;
  targetPage: GoalTargetPage;
  mediumLabel: string;
  rationale: string;
  prompt: string;
  enabled: boolean;
}

const TARGET_LABELS: Record<GoalTargetPage, string> = {
  character: "角色锚点",
  novel: "小说设定/正文",
  image: "生图关键帧",
  comic: "漫画分镜",
  video: "视频导演台",
  music: "音乐配乐",
  knowledge: "知识与设定",
};

function normalizeTargetPage(raw: unknown): GoalTargetPage {
  if (
    raw === "character" ||
    raw === "novel" ||
    raw === "image" ||
    raw === "comic" ||
    raw === "video" ||
    raw === "music" ||
    raw === "knowledge"
  ) {
    return raw;
  }
  return "image";
}

export function buildFallbackGoalPlan(goal: string): GoalStep[] {
  const clean = goal.trim() || "新创作企划";
  return [
    {
      id: "step-1",
      step: 1,
      title: "锁定主角身份与三视图锚点",
      targetPage: "character",
      mediumLabel: TARGET_LABELS.character,
      rationale: "先固定主角外貌、服装与画风锚点，防止后续生图/视频跨镜漂移",
      prompt: clean,
      enabled: true,
    },
    {
      id: "step-2",
      step: 2,
      title: "梳理世界观与剧情大纲",
      targetPage: "novel",
      mediumLabel: TARGET_LABELS.novel,
      rationale: "确立故事主线、关键场景与对白节奏",
      prompt: `围绕「${clean}」构思核心剧情大纲与开篇场景`,
      enabled: true,
    },
    {
      id: "step-3",
      step: 3,
      title: "生成核心视觉概念图",
      targetPage: "image",
      mediumLabel: TARGET_LABELS.image,
      rationale: "锁定整体光影色调与关键帧构图参考",
      prompt: `${clean}，电影级光影构图，高细节概念视觉`,
      enabled: true,
    },
    {
      id: "step-4",
      step: 4,
      title: "拆解分镜并合成动态短片",
      targetPage: "video",
      mediumLabel: TARGET_LABELS.video,
      rationale: "将概念图与剧本串联为分镜时间轴并渲染输出",
      prompt: clean,
      enabled: true,
    },
  ];
}

/**
 * 解析 AI 返回的跨媒介执行计划 JSON；格式无效时返回 null（由调用方决定是否显式降级）。
 */
export function parseGoalPlan(raw: string): GoalStep[] | null {
  const match = raw.match(/\[[\s\S]*\]/);
  if (!match) return null;
  try {
    const arr = JSON.parse(match[0]) as unknown[];
    if (!Array.isArray(arr) || arr.length === 0) return null;
    const steps: GoalStep[] = arr.slice(0, 6).map((item, idx) => {
      const obj = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
      const targetPage = normalizeTargetPage(obj.targetPage);
      const title =
        typeof obj.title === "string" && obj.title.trim()
          ? obj.title.trim()
          : `步骤 ${idx + 1}：${TARGET_LABELS[targetPage]}`;
      const rationale =
        typeof obj.rationale === "string" && obj.rationale.trim()
          ? obj.rationale.trim()
          : "衔接项目上下游产物";
      const prompt =
        typeof obj.prompt === "string" && obj.prompt.trim() ? obj.prompt.trim() : title;
      return {
        id: `ai-step-${idx + 1}`,
        step: idx + 1,
        title,
        targetPage,
        mediumLabel: TARGET_LABELS[targetPage],
        rationale,
        prompt,
        enabled: true,
      };
    });
    return steps.length > 0 ? steps : null;
  } catch {
    return null;
  }
}

export function buildStepResumeContext(
  step: GoalStep,
  projectId?: string,
): Record<string, unknown> {
  return {
    projectId,
    prompt: step.prompt,
    title: step.title.slice(0, 24),
    storyIdea: step.prompt,
  };
}
