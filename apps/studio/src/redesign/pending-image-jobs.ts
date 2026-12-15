import type { DialoguePendingImageJob, DialoguePendingImageJobsResponse } from "../saios/saios-api";
import type { SaiosPageId } from "../saios/saios-types";

export function pendingImageJobKindLabel(kind?: string | null): string {
  switch (kind) {
    case "design-layer":
      return "设计图层";
    case "comic-panel":
      return "漫画分格";
    case "character-image":
      return "角色图像";
    default:
      return kind?.trim() || "生图任务";
  }
}

export function hasActivePendingImageJobs(
  response: DialoguePendingImageJobsResponse | null | undefined,
): boolean {
  if (!response || response.jobs.length === 0) return false;
  return response.jobs.some((job) => {
    if (job.readyToApply) return false;
    const status = job.status.trim();
    if (!status) return false;
    if (status === "失败" || status === "已取消" || status === "完成") return false;
    if (status.startsWith("未知")) return false;
    return true;
  });
}

function workKeyBody(workKey: string | null | undefined, prefix: string): string | undefined {
  if (!workKey || !workKey.startsWith(prefix)) return undefined;
  const id = workKey.slice(prefix.length).trim();
  return id || undefined;
}

export function buildPendingImageJobWorkspaceNav(job: DialoguePendingImageJob): {
  page: SaiosPageId;
  context: Record<string, unknown>;
} {
  const baseContext: Record<string, unknown> = {
    projectId: job.projectId,
    workKey: job.workKey ?? undefined,
    pendingJobId: job.jobId,
  };
  if (job.kind === "comic-panel") {
    return {
      page: "comic",
      context: {
        ...baseContext,
        comicId: workKeyBody(job.workKey, "comic:"),
        panelId: job.targetId ?? undefined,
      },
    };
  }
  if (job.kind === "character-image") {
    return {
      page: "character",
      context: {
        ...baseContext,
        characterId: job.targetId ?? workKeyBody(job.workKey, "character:"),
      },
    };
  }
  return {
    page: "image",
    context: {
      ...baseContext,
      studioDocId: workKeyBody(job.workKey, "image-studio:"),
      layerId: job.targetId ?? undefined,
    },
  };
}

export function buildPendingImageApplyPrompt(response: DialoguePendingImageJobsResponse): string {
  if (response.readyCount <= 1) {
    return "把生成结果回填";
  }
  return `把已完成的 ${response.readyCount} 个生图结果回填`;
}
