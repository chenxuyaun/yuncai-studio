/**
 * 把执行器的依赖接到云章真实命令（M1）。
 *
 * 已接：出图/改图（submit_job + queryJobs 对账）、视频合成（render_video）、导出（save_as）。
 * 未接：画布整理与 Harness 技能 —— 这里**如实抛错**，不假装执行；下一轮再补。
 */
import { dirExists, pathExists, saveAs } from "../api-files";
import { queryJobs as queryJobsApi, submitJob } from "../api-jobs";
import { cancelJob } from "../api-jobs";
import { renderVideo } from "../api-video";
import { renderTitleCard } from "../../components/video/video-title-card";
import { engineGet } from "../engine-api.service";
import { applyCanvasOps } from "./canvas-bridge";
import type { ExecutorDeps, QueryResultLike } from "./executors";

export function createRealDeps(): ExecutorDeps {
  return {
    submitJob: (payload) =>
      submitJob({
        prompt: payload.prompt,
        ratio: payload.ratio,
        longEdge: payload.longEdge,
        count: payload.count,
        sourceImage: payload.sourceImage ?? null,
        sourceImages: payload.sourceImages ?? null,
      }),
    queryJobs: async (ids) => {
      const results = await queryJobsApi(ids);
      return results as unknown as QueryResultLike[];
    },
    renderVideo: async (plan) => {
      const result = await renderVideo(plan as unknown as Parameters<typeof renderVideo>[0]);
      return { path: result.path };
    },
    renderTitleCard: (input) => renderTitleCard(input),
    saveAs: async (source, target) => {
      if (!target) return null;
      await saveAs(source, target);
      return target;
    },
    pathExists: (paths) => pathExists(paths),
    dirExists: (path) => dirExists(path),
    applyCanvasOps: (board, ops) => applyCanvasOps(board, ops),
    harnessStatus: async () => {
      const response = await engineGet("/api/runs?limit=5");
      const data = response.json() as { runs?: unknown[] };
      const runs = Array.isArray(data.runs) ? data.runs.length : 0;
      return { runs, source: "/api/runs" };
    },
    harnessRun: async () => {
      throw new Error("运行 Harness 任务仍请在任务页确认后提交（M1 不代跑，避免重复消费额度）");
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
    // 取消时尽力取消未完成的后台任务；失败不阻塞状态机（由任务页如实显示）。
    cancelJob: (id) => cancelJob(id),
  };
}
