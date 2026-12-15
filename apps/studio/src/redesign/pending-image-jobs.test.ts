import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { DialoguePendingImageJobsResponse } from "../saios/saios-api";
import { PendingImageJobsBanner } from "./components/PendingImageJobsBanner";
import {
  buildPendingImageApplyPrompt,
  buildPendingImageJobWorkspaceNav,
  hasActivePendingImageJobs,
  pendingImageJobKindLabel,
} from "./pending-image-jobs";

const SAMPLE_RESPONSE: DialoguePendingImageJobsResponse = {
  threadId: "dlg-1",
  projectId: "wsp-1",
  workKey: null,
  total: 2,
  returned: 2,
  truncated: false,
  readyCount: 1,
  failedCount: 0,
  writeRequiresApproval: true,
  jobs: [
    {
      jobId: "job-1",
      threadId: "dlg-1",
      runId: "run-1",
      projectId: "wsp-1",
      workKey: "image-studio:doc-42",
      kind: "design-layer",
      targetId: "layer-bg",
      outputType: "image",
      createdAt: 1_700_000_000,
      status: "完成",
      readyToApply: true,
      message: null,
    },
    {
      jobId: "job-2",
      threadId: "dlg-1",
      runId: "run-2",
      projectId: "wsp-1",
      workKey: "comic:cmc-7",
      kind: "comic-panel",
      targetId: "panel-3",
      outputType: "image",
      createdAt: 1_700_000_010,
      status: "运行中",
      readyToApply: false,
      message: "正在渲染",
    },
  ],
};

describe("pending image jobs helpers and banner", () => {
  it("maps known pending image job kinds to Chinese labels", () => {
    expect(pendingImageJobKindLabel("design-layer")).toBe("设计图层");
    expect(pendingImageJobKindLabel("comic-panel")).toBe("漫画分格");
    expect(pendingImageJobKindLabel("character-image")).toBe("角色图像");
    expect(pendingImageJobKindLabel(null)).toBe("生图任务");
  });

  it("detects active polling only while jobs are still running or queued", () => {
    expect(hasActivePendingImageJobs(SAMPLE_RESPONSE)).toBe(true);
    expect(hasActivePendingImageJobs({
      ...SAMPLE_RESPONSE,
      jobs: [SAMPLE_RESPONSE.jobs[0]],
    })).toBe(false);
    expect(hasActivePendingImageJobs({
      ...SAMPLE_RESPONSE,
      readyCount: 0,
      failedCount: 1,
      jobs: [{ ...SAMPLE_RESPONSE.jobs[1], status: "失败" }],
    })).toBe(false);
    expect(hasActivePendingImageJobs({
      ...SAMPLE_RESPONSE,
      readyCount: 0,
      jobs: [{ ...SAMPLE_RESPONSE.jobs[1], status: "未知（账本暂无记录）" }],
    })).toBe(false);
  });

  it("maps job kinds to embedded workspace routes with deep-link context", () => {
    expect(buildPendingImageJobWorkspaceNav(SAMPLE_RESPONSE.jobs[0])).toEqual({
      page: "image",
      context: {
        projectId: "wsp-1",
        workKey: "image-studio:doc-42",
        pendingJobId: "job-1",
        studioDocId: "doc-42",
        layerId: "layer-bg",
      },
    });
    expect(buildPendingImageJobWorkspaceNav(SAMPLE_RESPONSE.jobs[1])).toEqual({
      page: "comic",
      context: {
        projectId: "wsp-1",
        workKey: "comic:cmc-7",
        pendingJobId: "job-2",
        comicId: "cmc-7",
        panelId: "panel-3",
      },
    });
    expect(buildPendingImageJobWorkspaceNav({
      ...SAMPLE_RESPONSE.jobs[0],
      kind: "character-image",
      workKey: "character:char-9",
      targetId: "char-9",
    })).toEqual({
      page: "character",
      context: {
        projectId: "wsp-1",
        workKey: "character:char-9",
        pendingJobId: "job-1",
        characterId: "char-9",
      },
    });
  });

  it("builds approval-safe apply prompt and renders banner summary", () => {
    expect(buildPendingImageApplyPrompt(SAMPLE_RESPONSE)).toBe("把生成结果回填");
    expect(buildPendingImageApplyPrompt({ ...SAMPLE_RESPONSE, readyCount: 3 })).toBe("把已完成的 3 个生图结果回填");

    const html = renderToStaticMarkup(createElement(PendingImageJobsBanner, {
      data: SAMPLE_RESPONSE,
      onRefresh: () => {},
      onPrefillApply: () => {},
      onOpenWorkspace: () => {},
    }));
    expect(html).toContain("待回填生图任务（2）");
    expect(html).toContain("可回填 1 · 进行中 1 · 失败 0");
    expect(html).toContain("写回作品需先确认审批");
    expect(html).toContain("填入回填指令（需审批）");
  });
});
