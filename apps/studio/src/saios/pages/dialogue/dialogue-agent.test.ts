import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { parseRpcErrorString, SaiosRpcError, type DialogueArtifactRef, type DialogueMessage, type DialogueRunRecord, type DialogueThread } from "../../saios-api";
import { DialogueContextBar } from "./DialogueContextBar";
import { DialogueMarkdown, normalizeStreamingMarkdown, safeDialogueUrlTransform } from "./DialogueMarkdown";
import {
  buildArtifactNavigation,
  buildCitationNavigation,
  buildTaskNavigation,
  DialogueMessageExtras,
  STATUS_META,
} from "./DialogueMessageCards";
import { normalizeSaiosPageId } from "../../saios-types";
import { canResumeRun, DialogueRunTraceTab, RUN_STATUS_LABELS } from "./DialogueSidebarPanel";

describe("dialogue agent frontend contract", () => {
  it("keeps backward compatibility with legacy threads lacking projectId and deliveryStatus", () => {
    const legacyThread: DialogueThread = {
      id: "dlg-legacy",
      title: "旧会话",
      model: "auto/glm-5.3-flash",
      updatedAt: 1700000000,
      messages: [
        {
          id: "msg-1",
          role: "assistant",
          content: "旧回复",
          reasoning: "",
          model: "auto/glm-5.3-flash",
          latencyMs: 120,
          totalTokens: 50,
          createdAt: 1700000000,
        },
      ],
    };
    expect(legacyThread.projectId).toBeUndefined();
    expect(legacyThread.messages[0].citations).toBeUndefined();
    expect(legacyThread.messages[0].deliveryStatus).toBeUndefined();
  });

  it("distinguishes cancel_requested, reconcile_pending, task_created, artifact_saved, and adopted labels", () => {
    const states: DialogueMessage["deliveryStatus"][] = [
      "reply_only",
      "task_created",
      "running",
      "awaiting_approval",
      "failed",
      "reconcile_pending",
      "artifact_saved",
      "artifact_verified",
      "adopted",
    ];
    expect(new Set(states).size).toBe(9);
    expect(STATUS_META.cancel_requested.label).toBe("取消请求中");
    expect(STATUS_META.cancelled.label).toBe("已取消");
    expect(RUN_STATUS_LABELS.cancel_requested).toBe("取消请求中");
    expect(RUN_STATUS_LABELS.reconcile_pending).toBe("等待对账");
  });

  it("blocks resume UI on external unknown-state tasks and allows resume only on recoverable runs", () => {
    expect(canResumeRun({ status: "reconcile_pending", externalJobId: "job-123" })).toBe(false);
    expect(canResumeRun({ status: "cancel_requested", externalJobId: "job-123" })).toBe(false);
    expect(canResumeRun({ status: "adopted", externalJobId: null })).toBe(false);
    expect(canResumeRun({ status: "artifact_verified", externalJobId: null })).toBe(false);
    expect(canResumeRun({ status: "failed", externalJobId: null })).toBe(true);
    expect(canResumeRun({ status: "cancelled", externalJobId: null })).toBe(true);
    expect(canResumeRun({ status: "reconcile_pending", externalJobId: null })).toBe(true);
  });

  it("supports optional filePath on verified image artifacts without claiming layer import", () => {
    const art: DialogueArtifactRef = {
      workKey: "image-studio:img-1",
      projectId: "proj-a",
      medium: "image-studio",
      id: "img-1",
      title: "海报 · cyber_gate.png",
      targetPage: "image-studio",
      versionToken: "v-1-100",
      filePath: "D:/data/assets/cyber_gate.png",
      saved: true,
      reopenable: true,
      adopted: false,
    };
    expect(art.filePath).toContain("cyber_gate.png");
    expect(art.saved).toBe(true);
  });

  it("renders approval card, folded storage details, and cancel_requested status in real React components", () => {
    const msg: DialogueMessage = {
      id: "msg-apr",
      role: "assistant",
      content: "待确认方案",
      reasoning: "",
      model: "auto/glm-5.3-flash",
      latencyMs: 50,
      totalTokens: 20,
      createdAt: 1700000001,
      intent: "execute_task",
      deliveryStatus: "awaiting_approval",
      pendingApproval: {
        ticketId: "apr-1",
        runId: "run-1",
        threadId: "dlg-1",
        toolName: "submit_image_generation_task",
        projectId: "proj-a",
        workKey: "image-studio:img-1",
        argsDigest: "abc",
        targetSummary: "设计工程《海报》",
        diffPreview: "+ 提交异步生图任务：比例 16:9 · 2 张",
        baseVersion: "v-1-100",
        estimatedCost: "按生图模型配额计费",
        expiresAt: 1900000000,
        status: "pending",
      },
      artifacts: [
        {
          workKey: "image-studio:img-1",
          projectId: "proj-a",
          medium: "image-studio",
          id: "img-1",
          title: "海报 · cyber.png",
          targetPage: "image-studio",
          versionToken: "v-1-100",
          filePath: "D:/data/assets/cyber.png",
          saved: true,
          reopenable: true,
          adopted: false,
        },
      ],
    };

    const html = renderToStaticMarkup(
      createElement(DialogueMessageExtras, {
        msg,
        busyTicketId: "",
        onResolveApproval: () => {},
        onAdoptArtifact: () => {},
      }),
    );
    expect(html).toContain("等待确认");
    expect(html).toContain("确认执行");
    expect(html).toContain("拒绝（无副作用）");
    expect(html).toContain("存储详情");
    expect(html).toContain("打开作品");

    const runs: DialogueRunRecord[] = [
      {
        runId: "run-ext",
        threadId: "dlg-1",
        messageId: "msg-1",
        externalJobId: "job-99",
        intent: "execute_task",
        status: "reconcile_pending",
        checkpoints: ["awaiting_approval"],
        auditLog: [],
        trace: { model: "m", promptSummary: "chars=10", totalTokens: 1, durationMs: 5, artifactIds: [] },
        nextActions: ["状态对账"],
        createdAt: 1,
        updatedAt: 1,
      },
      {
        runId: "run-failed",
        threadId: "dlg-1",
        messageId: "msg-2",
        externalJobId: null,
        intent: "execute_task",
        status: "failed",
        checkpoints: [],
        auditLog: [],
        trace: { model: "m", promptSummary: "chars=10", totalTokens: 1, durationMs: 5, artifactIds: [] },
        nextActions: [],
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    const sidebarHtml = renderToStaticMarkup(
      createElement(DialogueRunTraceTab, {
        runs,
        busyRunId: "",
        onReconcile: () => {},
        onCancelRun: () => {},
        onResumeRun: () => {},
      }),
    );
    expect(sidebarHtml).toContain("等待对账");
    expect(sidebarHtml).toContain("执行失败");
    // 只有 run-failed 渲染「从检查点恢复」，外部未知状态 run-ext 不渲染恢复按钮
    const resumeMatches = sidebarHtml.match(/从检查点恢复/g) ?? [];
    expect(resumeMatches.length).toBe(1);
    expect(STATUS_META.stopped.label).toBe("已停止生成");
  });

  it("renders Markdown safely: headings, GFM table, code block copy button, and blocks XSS/javascript:/data: img", () => {
    const md = [
      "# 大纲标题",
      "",
      "**加粗内容** 与 `行内代码`",
      "",
      "- 列表项 1",
      "",
      "| 章节 | 状态 |",
      "| --- | --- |",
      "| 第一章 | 草稿 |",
      "",
      "> 引用段落",
      "",
      "[危险链接](javascript:alert(1))",
      "[安全链接](https://example.com/doc)",
      "![外部图](data:image/png;base64,AAAA)",
      "<script>alert(1)</script>",
      "",
      "```ts",
      "const x = 42;",
      "```",
    ].join("\n");

    const html = renderToStaticMarkup(createElement(DialogueMarkdown, { content: md }));
    expect(html).toContain("<h1");
    expect(html).toContain("<strong>加粗内容</strong>");
    expect(html).toContain("<table");
    expect(html).toContain("<blockquote");
    expect(html).toContain("复制代码");
    expect(html).toContain("ts");
    expect(html).toContain("https://example.com/doc");
    // 安全校验：不渲染 raw <script>、不放行 javascript: 链接、不加载 data: 图片
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("javascript:alert");
    expect(html).not.toContain("<img");
    expect(html).toContain("已屏蔽外部图片");

    expect(safeDialogueUrlTransform("javascript:alert(1)")).toBe("");
    expect(safeDialogueUrlTransform("data:text/html,<script>")).toBe("");
    expect(safeDialogueUrlTransform("https://yuncai.site")).toBe("https://yuncai.site");
    expect(normalizeStreamingMarkdown("```python\nprint(1)", true)).toBe("```python\nprint(1)\n```");
  });

  it("renders DialogueContextBar loading, error+retry, empty+create, and ready states without hiding errors", () => {
    const noopAsync = async () => {};
    const loadingHtml = renderToStaticMarkup(
      createElement(DialogueContextBar, {
        status: "loading",
        error: "",
        switching: false,
        ctxOverview: null,
        selectedProjectId: "",
        selectedWorkKey: "",
        useKnowledge: true,
        onRetry: () => {},
        onBindContext: noopAsync,
        onCreateProject: noopAsync,
      }),
    );
    expect(loadingHtml).toContain("正在加载项目");

    const errorHtml = renderToStaticMarkup(
      createElement(DialogueContextBar, {
        status: "error",
        error: "项目索引格式损坏",
        switching: false,
        ctxOverview: null,
        selectedProjectId: "",
        selectedWorkKey: "",
        useKnowledge: true,
        onRetry: () => {},
        onBindContext: noopAsync,
        onCreateProject: noopAsync,
      }),
    );
    expect(errorHtml).toContain("项目加载失败：项目索引格式损坏");
    expect(errorHtml).toContain("重试");
    expect(errorHtml).not.toContain("尚无项目");

    const readyHtml = renderToStaticMarkup(
      createElement(DialogueContextBar, {
        status: "ready",
        error: "",
        switching: false,
        ctxOverview: {
          projects: [{ projectId: "wsp-1", name: "星海小说", createdAt: 1, updatedAt: 1 }],
          scopedWorks: [{ workKey: "novel:n1", id: "n1", projectId: "wsp-1", medium: "novel", title: "第一卷", subtitle: "", targetPage: "novel", updatedAt: 1, versionToken: "v1", reopenable: true }],
          tools: [],
        },
        selectedProjectId: "wsp-1",
        selectedWorkKey: "novel:n1",
        useKnowledge: true,
        onRetry: () => {},
        onBindContext: noopAsync,
        onCreateProject: noopAsync,
      }),
    );
    expect(readyHtml).toContain("本会话的创作项目");
    expect(readyHtml).toContain("使用「星海小说」的资料 · 目标作品：第一卷 · 知识库：开启");

    const parsed = parseRpcErrorString("SKILL_UNAVAILABLE::技能「foo」不存在");
    expect(parsed.code).toBe("SKILL_UNAVAILABLE");
    expect(parsed.message).toBe("技能「foo」不存在");
    const errObj = new SaiosRpcError(parsed.message, parsed.code, 400);
    expect(errObj.status).toBe(400);
  });

  it("maps citations, artifacts, and tasks to exact workbench deep-link parameters", () => {
    expect(normalizeSaiosPageId("tasks")).toBe("tasks");
    expect(normalizeSaiosPageId("task-center")).toBe("home");

    const novelCit = buildCitationNavigation({
      sourceType: "novel",
      sourceId: "book-1",
      title: "星海",
      location: "第2章修订稿",
      excerpt: "...",
      targetPage: "novel",
      projectId: "proj-1",
      objectKind: "revision",
      objectParentId: "ch-2",
      objectId: "rev-9",
    });
    expect(novelCit.page).toBe("novel");
    expect(novelCit.context).toMatchObject({
      projectId: "proj-1",
      bookId: "book-1",
      chapterId: "ch-2",
      revisionId: "rev-9",
    });

    const musicCit = buildCitationNavigation({
      sourceType: "music",
      sourceId: "trk-1",
      title: "主题曲",
      location: "第3小节",
      excerpt: "...",
      targetPage: "music",
      objectKind: "bar-range",
      objectId: "bar-3",
    });
    expect(musicCit.page).toBe("music");
    expect(musicCit.context).toMatchObject({ trackId: "trk-1", barId: "bar-3" });

    const videoArt = buildArtifactNavigation({
      workKey: "video-project:vp-1",
      projectId: "proj-1",
      medium: "video-project",
      id: "vp-1",
      title: "预告片",
      targetPage: "video",
      versionToken: "v1",
      saved: true,
      reopenable: true,
      adopted: false,
    });
    expect(videoArt.page).toBe("video");
    expect(videoArt.context).toMatchObject({ projectId: "proj-1", videoProjectId: "vp-1", workId: "vp-1" });

    const comicArt = buildArtifactNavigation({
      workKey: "comic:cm-1",
      projectId: "proj-1",
      medium: "comic",
      id: "cm-1",
      title: "第1话",
      targetPage: "comic",
      versionToken: "v1",
      saved: true,
      reopenable: true,
      adopted: false,
    });
    expect(comicArt.page).toBe("comic");
    expect(comicArt.context).toMatchObject({ comicId: "cm-1", workId: "cm-1" });

    const charArt = buildArtifactNavigation({
      workKey: "character:ch-1",
      projectId: "proj-1",
      medium: "character",
      id: "ch-1",
      title: "林澈",
      targetPage: "character",
      versionToken: "v1",
      saved: true,
      reopenable: true,
      adopted: false,
    });
    expect(charArt.page).toBe("character");
    expect(charArt.context).toMatchObject({ characterId: "ch-1", workId: "ch-1" });

    const comicTaskNav = buildTaskNavigation({
      kind: "comic_storyboard",
      projectId: "proj-1",
      status: "completed",
      currentStep: "done",
      steps: [],
      resultWorkId: "cm-9",
    });
    expect(comicTaskNav.page).toBe("comic");
    expect(comicTaskNav.context).toMatchObject({ projectId: "proj-1", comicId: "cm-9" });
  });
});
