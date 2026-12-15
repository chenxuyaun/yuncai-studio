import { beforeEach, describe, expect, it } from "vitest";
import {
  assignWorkToProject,
  makeWorkKey,
  normalizeTimestampMs,
  readWorkArchiveMap,
  readWorkUnarchiveSet,
  resolveWorkProjectId,
  setWorkProjectAssignment,
} from "./project-work.model";
import { loadCrossMediaWorkspace, type WorkspaceAdapterDeps } from "./work-adapters";

function createMockDeps(overrides: Partial<WorkspaceAdapterDeps> = {}): WorkspaceAdapterDeps {
  return {
    listProjects: async () => [
      {
        schemaVersion: 1,
        projectId: "proj-1",
        name: "星海奇旅",
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_100_000,
      },
    ],
    listNovelBooks: async () => [
      {
        id: "book-1",
        title: "星海奇旅",
        genre: "科幻",
        summary: "",
        targetWords: 10000,
        updatedAt: 1_700_000_200,
        chapters: [{ id: "ch-1", title: "第一章", outline: "", content: "", words: 1200, updatedAt: 1_700_000_200 }],
      },
    ],
    listDesignDocs: async () => [
      {
        id: "doc-1",
        projectId: "proj-1",
        title: "主视觉海报",
        schemaVersion: 2,
        hasAutosave: true,
        updatedAt: 1_700_000_300_000,
      },
    ],
    listImageHistory: async () => [
      {
        id: "img-ok",
        operation: "generate",
        prompt: "赛博霓虹港湾",
        assetPath: "D:/images/ok.png",
        width: 1024,
        height: 1024,
        createdAt: "2026-11-20 09:30:00",
      },
      {
        id: "img-missing",
        operation: "generate",
        prompt: "缺失文件的图片",
        assetPath: "",
        width: 1024,
        height: 1024,
        createdAt: "2026-11-20 09:00:00",
      },
    ],
    listVideoProjects: async () => [
      {
        id: "vp-1",
        title: "星海预告片工程",
        clips: [{ assetPath: "D:/images/ok.png", prompt: "开场" }],
        renderedVideoPath: "D:/videos/linked.mp4",
        updatedAt: 1_700_000_450,
      },
    ],
    listVideos: async () => [
      {
        name: "teaser.mp4",
        path: "D:/videos/teaser.mp4",
        size: 204800,
        modifiedMs: 1_700_000_400_000,
      },
      {
        name: "linked.mp4",
        path: "D:/videos/linked.mp4",
        size: 409600,
        modifiedMs: 1_700_000_450_000,
      },
    ],
    listDrawingProjects: async () => [
      {
        id: "draw-1",
        title: "轮廓图·绘制动画",
        projectId: "proj-1",
        createdAt: 1_700_000_470_000,
        updatedAt: 1_700_000_480_000,
        durationSec: 6,
        strokeCount: 1054,
        sourcePath: "C:/refs/outline.png",
        latestOutput: "C:/videos/drawing-1.mp4",
        exportCount: 2,
        schemaVersion: 1,
      },
    ],
    listComics: async () => [
      {
        id: "comic-1",
        title: "第一话分镜",
        style: "日漫",
        updatedAt: 1_700_000_500,
        panels: [],
      },
    ],
    listMusicTracks: async () => [
      {
        id: "track-1",
        title: "夏夜微风",
        style: "轻音乐",
        mood: "治愈",
        bpm: 96,
        durationSec: 45,
        tags: [],
        lyrics: "",
        arrangement: "",
        notes: [60, 64, 67],
        createdAt: 1_700_000_600,
      },
    ],
    listCharacters: async () => [
      {
        id: "char-1",
        name: "林岚",
        role: "主角",
        archetype: "探索者",
        personality: "",
        backstory: "",
        catchphrase: "",
        voiceId: "alloy",
        avatarPath: null,
        tags: [],
        updatedAt: 1_700_000_700,
      },
    ],
    listKnowledgeDocs: async () => [
      {
        id: "k-1",
        title: "世界观设定集",
        category: "创作规范",
        summary: "",
        content: "设定正文",
        words: 320,
        tags: [],
        updatedAt: 1_700_000_750,
      },
    ],
    listDialogueThreads: async () => [
      {
        id: "dlg-1",
        title: "主角动机讨论",
        messages: [],
        updatedAt: 1_700_000_780,
      },
    ],
    listWorkLinks: async () => [
      {
        workKey: "knowledge:k-1",
        projectId: "proj-1",
        medium: "knowledge",
        updatedAt: 1_700_000_800_000,
      },
    ],
    listWechatArticles: async () => [],
    listEngineRuns: async () => ({
      running: "run-active",
      runs: [
        { dir: "run-active", goal: "生成海报三视图", outcome: "running", rounds: 2 },
        { dir: "run-done", goal: "整理章节梗概", outcome: "done", rounds: 1 },
      ],
    }),
    listImageJobs: async () => [
      {
        id: "job-ghost",
        prompt: "缺少产物的任务",
        status: "完成",
        message: null,
        resultPath: null,
        createdAt: "2026-11-20 10:00:00",
        ratio: "1:1",
        longEdge: 1024,
        count: 1,
        sourceImage: null,
      },
    ],
    readArchiveMap: () => ({}),
    ...overrides,
  };
}

describe("work-adapters", () => {
  beforeEach(() => {
    if (typeof localStorage !== "undefined") {
      localStorage.clear();
    }
  });

  it("loads all 7 media domains and preserves exact resume contexts", async () => {
    const snap = await loadCrossMediaWorkspace(createMockDeps());

    expect(snap.projects).toHaveLength(1);
    expect(snap.domains).toHaveLength(13);
    expect(snap.domains.every((d) => !d.error)).toBe(true);
    expect(snap.works).toHaveLength(12);

    const vp = snap.works.find((w) => w.medium === "video-project")!;
    expect(vp.canResume).toBe(true);
    expect(vp.resumeContext).toMatchObject({ videoProjectId: "vp-1" });
    // linked.mp4 已关联到视频工程 vp-1，不应重复作为不可恢复的裸成片出现
    expect(snap.works.filter((w) => w.medium === "video")).toHaveLength(1);

    const knowledge = snap.works.find((w) => w.medium === "knowledge")!;
    expect(knowledge.canResume).toBe(true);
    expect(knowledge.projectId).toBe("proj-1");
    expect(knowledge.resumeContext).toMatchObject({ docId: "k-1" });

    const dialogue = snap.works.find((w) => w.medium === "dialogue")!;
    expect(dialogue.canResume).toBe(true);
    expect(dialogue.resumeContext).toMatchObject({ sessionId: "dlg-1" });

    const novel = snap.works.find((w) => w.medium === "novel")!;
    expect(novel.canResume).toBe(true);
    expect(novel.targetPage).toBe("novel");
    expect(novel.resumeContext).toMatchObject({ bookId: "book-1", sourceVersion: "chapters:1" });
    // 同名小说「星海奇旅」绝不按标题自动合并到同名项目「星海奇旅」
    expect(novel.projectId).toBeNull();

    const studio = snap.works.find((w) => w.medium === "image-studio")!;
    expect(studio.canResume).toBe(true);
    expect(studio.projectId).toBe("proj-1");
    expect(studio.resumeContext).toMatchObject({ studioDocId: "doc-1" });

    const comic = snap.works.find((w) => w.medium === "comic")!;
    expect(comic.resumeContext).toMatchObject({ comicId: "comic-1" });

    const music = snap.works.find((w) => w.medium === "music")!;
    expect(music.resumeContext).toMatchObject({ trackId: "track-1" });

    const character = snap.works.find((w) => w.medium === "character")!;
    expect(character.resumeContext).toMatchObject({ characterId: "char-1" });

    const drawing = snap.works.find((w) => w.medium === "drawing")!;
    expect(drawing.canResume).toBe(true);
    expect(drawing.projectId).toBe("proj-1");
    expect(drawing.targetPage).toBe("drawing");
    expect(drawing.previewPath).toBe("C:/videos/drawing-1.mp4");
    expect(drawing.resumeContext).toMatchObject({
      drawingProjectId: "draw-1",
      workId: "draw-1",
      projectId: "proj-1",
    });
  });

  it("marks video exports and missing-file images as non-resumable with explicit reason", async () => {
    const snap = await loadCrossMediaWorkspace(createMockDeps());

    const video = snap.works.find((w) => w.medium === "video")!;
    expect(video.canResume).toBe(false);
    expect(video.unavailableReason).toContain("时间轴");

    const missingImg = snap.works.find((w) => w.id === "img-missing")!;
    expect(missingImg.canResume).toBe(false);
    expect(missingImg.unavailableReason).toContain("路径缺失");

    const okImg = snap.works.find((w) => w.id === "img-ok")!;
    expect(okImg.canResume).toBe(true);
  });

  it("reports per-domain errors honestly without breaking healthy domains", async () => {
    const snap = await loadCrossMediaWorkspace(
      createMockDeps({
        listMusicTracks: async () => {
          throw new Error("music rpc timeout");
        },
      }),
    );

    const musicDomain = snap.domains.find((d) => d.medium === "music")!;
    expect(musicDomain.error).toBe("music rpc timeout");
    expect(musicDomain.count).toBe(0);
    expect(snap.works.some((w) => w.medium === "novel")).toBe(true);
  });

  it("does not treat image job without resultPath as delivered", async () => {
    const snap = await loadCrossMediaWorkspace(createMockDeps());
    const ghostJob = snap.tasks.find((t) => t.id === "job:job-ghost")!;
    expect(ghostJob.status).toBe("unknown");
    expect(ghostJob.statusLabel).toContain("缺少交付文件");

    const activeRun = snap.tasks.find((t) => t.id === "harness:run-active")!;
    expect(activeRun.status).toBe("running");
  });

  it("supports explicit manual archiving without title guessing", async () => {
    const key = makeWorkKey("novel", "book-1");
    const manualMap = assignWorkToProject(key, "proj-1");
    expect(resolveWorkProjectId(key, null, new Set(["proj-1"]), manualMap)).toBe("proj-1");
    const snap = await loadCrossMediaWorkspace(
      createMockDeps({
        readArchiveMap: () => manualMap,
      }),
    );
    const novel = snap.works.find((w) => w.workKey === key)!;
    expect(novel.projectId).toBe("proj-1");
  });

  it("显式解除归档优先于作品自身的原生 projectId（不会被拉回原项目）", async () => {
    const key = makeWorkKey("image-studio", "doc-1");
    const tombstone = new Set([key]);
    expect(resolveWorkProjectId(key, "proj-1", new Set(["proj-1"]), {}, tombstone)).toBeNull();

    const snap = await loadCrossMediaWorkspace(
      createMockDeps({ readUnarchiveSet: () => tombstone }),
    );
    const studio = snap.works.find((w) => w.workKey === key)!;
    expect(studio.projectId).toBeNull();
  });

  it("本地最后一次选择优先于后端旧链接（后端失败也不会回滚）", async () => {
    const key = makeWorkKey("novel", "book-1");
    const local = { [key]: "proj-1" };
    const backend = [{ workKey: key, projectId: "proj-old", medium: "novel", updatedAt: 1 }];
    // 通过 loadCrossMediaWorkspace 走真实合并逻辑
    const snap = await loadCrossMediaWorkspace(
      createMockDeps({
        readArchiveMap: () => local,
        listWorkLinks: async () => backend,
      }),
    );
    expect(snap.works.find((w) => w.workKey === key)?.projectId).toBe("proj-1");
  });

  it("项目列表暂时不可读时保留既有归属，不把全部作品误判为未归档", async () => {
    const key = makeWorkKey("novel", "book-1");
    const snap = await loadCrossMediaWorkspace(
      createMockDeps({
        listProjects: async () => {
          throw new Error("project index unreadable");
        },
        readArchiveMap: () => ({ [key]: "proj-x" }),
      }),
    );
    expect(snap.projectsError).toContain("unreadable");
    expect(snap.works.find((w) => w.workKey === key)?.projectId).toBe("proj-x");
  });

  it("已删除项目的归属按未归档处理，不指向不存在的项目", async () => {
    const key = makeWorkKey("novel", "book-1");
    const snap = await loadCrossMediaWorkspace(
      createMockDeps({ readArchiveMap: () => ({ [key]: "proj-deleted" }) }),
    );
    expect(snap.works.find((w) => w.workKey === key)?.projectId).toBeNull();
  });

  it("maps presentation projects into the works list by ID (same title, different projects)", async () => {
    const snap = await loadCrossMediaWorkspace(
      createMockDeps({
        listPptProjects: async () => [
          {
            draftId: "ppt-a",
            title: "同名演示工程",
            subtitle: "3 页逐页稿",
            updatedAt: 1_700_000_900_000,
            projectId: "proj-1",
            hasDeck: true,
            slideCount: 3,
          },
          {
            draftId: "ppt-b",
            title: "同名演示工程",
            subtitle: "需求草稿",
            updatedAt: 1_700_000_910_000,
            projectId: null,
            hasDeck: false,
            slideCount: 0,
          },
        ],
      }),
    );
    const presentations = snap.works.filter((w) => w.medium === "presentation");
    expect(presentations).toHaveLength(2);
    const byId = new Map(presentations.map((work) => [work.id, work]));
    const a = byId.get("ppt-a")!;
    const b = byId.get("ppt-b")!;
    // 同名工程按 ID 各自归属：ppt-a 归 proj-1，ppt-b 未归档
    expect(a.projectId).toBe("proj-1");
    expect(b.projectId).toBeNull();
    expect(a.resumeContext).toMatchObject({ tool: "ppt", pptProjectId: "ppt-a", projectId: "proj-1" });
    expect(a.targetPage).toBe("toolkit");
    expect(a.canResume).toBe(true);
    expect(b.statusLabel).toBe("可继续编辑");
  });

  it("normalizes unix seconds, unix ms, and iso timestamps", () => {
    expect(normalizeTimestampMs(1_700_000_000)).toBe(1_700_000_000_000);
    expect(normalizeTimestampMs(1_700_000_000_000)).toBe(1_700_000_000_000);
    expect(normalizeTimestampMs("2026-11-20 10:00:00")).toBeGreaterThan(0);
    expect(normalizeTimestampMs(null)).toBe(0);
  });

  it("解除归档的墓碑落盘并在刷新后继续生效", () => {
    const backing = new Map<string, string>();
    const storage = {
      getItem: (key: string) => backing.get(key) ?? null,
      setItem: (key: string, value: string) => void backing.set(key, value),
      removeItem: (key: string) => void backing.delete(key),
      clear: () => backing.clear(),
      key: (index: number) => [...backing.keys()][index] ?? null,
      get length() {
        return backing.size;
      },
    } as Storage;
    (globalThis as { localStorage?: unknown }).localStorage = storage;
    try {
      const key = makeWorkKey("image-studio", "doc-native");
      // 旧版两个键先存在：v2 写入时必须把已有归属与墓碑一起带上。
      backing.set("yuncai.work_archive_map.v1", JSON.stringify({ "novel:book-1": "proj-1" }));
      backing.set("yuncai.work_unarchive_set.v1", JSON.stringify(["character:char-1"]));
      const result = setWorkProjectAssignment(key, null);
      expect(result.ok).toBe(true);
      expect(readWorkUnarchiveSet().has(key)).toBe(true);
      expect(readWorkUnarchiveSet().has("character:char-1")).toBe(true);
      expect(readWorkArchiveMap()["novel:book-1"]).toBe("proj-1");
      // 模拟刷新：重新读取本地状态，原生 projectId 不应把作品拉回项目。
      expect(
        resolveWorkProjectId(key, "proj-1", new Set(["proj-1"]), readWorkArchiveMap(), readWorkUnarchiveSet()),
      ).toBeNull();
    } finally {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });

  it("maps wechat articles into unified works list with reopen context", async () => {
    const snap = await loadCrossMediaWorkspace(
      createMockDeps({
        listWechatArticles: async () => [
          {
            id: "wxart-1",
            title: "公众号测试标题",
            subtitle: "",
            category: "科技",
            track: "AI",
            sourceKind: "topic",
            sourceRef: "1",
            sourceTitle: "AI选题",
            step: 3,
            candidateTitles: ["公众号测试标题"],
            outline: [],
            draft: "正文内容",
            wordCount: 1200,
            deaiApplied: true,
            deaiSummary: "已净化",
            projectId: "proj-1",
            revisions: [],
            createdAt: 1_700_000_000,
            updatedAt: 1_700_000_950,
          },
        ],
      }),
    );
    const items = snap.works.filter((w) => w.medium === "wechat-article");
    expect(items).toHaveLength(1);
    expect(items[0].projectId).toBe("proj-1");
    expect(items[0].targetPage).toBe("toolkit");
    expect(items[0].resumeContext).toMatchObject({
      tool: "wechat",
      wechatArticleId: "wxart-1",
      projectId: "proj-1",
      sourceVersion: "deai",
    });
  });
});
