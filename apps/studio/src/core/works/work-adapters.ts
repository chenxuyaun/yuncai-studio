import { listProjects, type ProjectManifest } from "../../lib/workspace/project.model";
import { wechatArticleList, type WechatArticleRecord } from "../../lib/api-creator";
import { creativeRuntime, type DesignDocSummary } from "../../runtime/contracts/creative-runtime";
import { listPptProjects, toPptProjectSummary, type PptProjectSummary } from "../../saios/pages/toolkit/toolkit-storage";
import {
  fetchVerifiedImageHistory,
  normalizeHarnessOutcomeBucket,
  saiosRpc,
  type CharacterCard,
  type ComicProject,
  type DialogueThread,
  type HistoryRecord,
  type JobRecord,
  type KnowledgeDoc,
  type MusicTrack,
  type NovelBook,
  type VideoRecord,
} from "../../saios/saios-api";
import {
  makeWorkKey,
  mergeArchiveMaps,
  normalizeTimestampMs,
  readWorkArchiveMap,
  readWorkUnarchiveSet,
  resolveWorkProjectId,
  WORK_MEDIUM_LABELS,
  type CrossMediaWorkspaceSnapshot,
  type DomainLoadStatus,
  type PendingApprovalSummary,
  type ProjectItem,
  type ProjectWorkLinkRecord,
  type TaskSummaryItem,
  type WorkItem,
} from "./project-work.model";

export interface VideoClipDraft {
  assetPath: string;
  prompt?: string;
}

export interface VideoProjectRecord {
  id: string;
  title: string;
  ideaInput?: string;
  scriptText?: string;
  ratio?: string;
  motion?: string;
  transition?: string;
  fit?: "cover" | "contain" | string;
  clipDuration?: number;
  fps?: number;
  transitionDuration?: number;
  clips: VideoClipDraft[];
  shots?: unknown[];
  characterIds?: string[];
  renderedVideoPath?: string | null;
  musicPath?: string | null;
  musicTitle?: string | null;
  musicTrackId?: string | null;
  musicVolume?: number | null;
  burnSubtitles?: boolean | null;
  sourceProjectId?: string | null;
  sourceWorkKey?: string | null;
  sourceHash?: string | null;
  kind?: "storyboard" | "autocut" | "local_motion" | string | null;
  autocutState?: unknown;
  localMotionState?: unknown;
  revision?: number;
  updatedAt: number;
}

/** 绘制动画工程摘要（Rust `drawing_project_list` 返回，工程文件是事实源）。 */
export interface DrawingProjectSummary {
  id: string;
  title: string;
  projectId: string | null;
  createdAt: number;
  updatedAt: number;
  durationSec: number;
  strokeCount: number;
  sourcePath: string;
  latestOutput: string | null;
  exportCount: number;
  schemaVersion: number;
}

export interface EngineRunSummaryRaw {
  dir: string;
  task?: string;
  goal?: string;
  outcome?: string;
  rounds?: number;
  label?: string;
  model?: string;
}

export interface WorkspaceAdapterDeps {
  listProjects: () => Promise<ProjectManifest[]>;
  listNovelBooks: () => Promise<NovelBook[]>;
  listDesignDocs: () => Promise<DesignDocSummary[]>;
  listImageHistory: () => Promise<HistoryRecord[]>;
  listVideoProjects?: () => Promise<VideoProjectRecord[]>;
  listVideos: () => Promise<VideoRecord[]>;
  listDrawingProjects?: () => Promise<DrawingProjectSummary[]>;
  listComics: () => Promise<ComicProject[]>;
  listMusicTracks: () => Promise<MusicTrack[]>;
  listCharacters: () => Promise<CharacterCard[]>;
  listKnowledgeDocs?: () => Promise<KnowledgeDoc[]>;
  listDialogueThreads?: () => Promise<DialogueThread[]>;
  listPptProjects?: () => Promise<PptProjectSummary[]>;
  listWechatArticles?: () => Promise<WechatArticleRecord[]>;
  listWorkLinks?: () => Promise<ProjectWorkLinkRecord[]>;
  listPendingApprovals?: () => Promise<PendingApprovalSummary[]>;
  listEngineRuns: () => Promise<{ runs?: EngineRunSummaryRaw[]; running?: string | null }>;
  listImageJobs: () => Promise<JobRecord[]>;
  readArchiveMap: () => Record<string, string>;
  /** 显式「移回未归档」的墓碑集合；缺省时读取本地存储。 */
  readUnarchiveSet?: () => ReadonlySet<string>;
}

const defaultDeps: WorkspaceAdapterDeps = {
  listProjects,
  async listNovelBooks() {
    const res = await saiosRpc<{ books?: NovelBook[] }>("saios_novel_list");
    return res.books ?? [];
  },
  listDesignDocs: () => creativeRuntime.documents.list(),
  listImageHistory: () => fetchVerifiedImageHistory(50),
  async listVideoProjects() {
    const res = await saiosRpc<{ projects?: VideoProjectRecord[] }>("saios_video_project_list");
    return res.projects ?? [];
  },
  listVideos: () => saiosRpc<VideoRecord[]>("list_videos"),
  async listDrawingProjects() {
    const res = await saiosRpc<{ projects?: DrawingProjectSummary[] }>("drawing_project_list");
    return res.projects ?? [];
  },
  async listComics() {
    const res = await saiosRpc<{ projects?: ComicProject[] }>("saios_comic_list");
    return res.projects ?? [];
  },
  async listMusicTracks() {
    const res = await saiosRpc<{ tracks?: MusicTrack[] }>("saios_music_list");
    return res.tracks ?? [];
  },
  async listCharacters() {
    const res = await saiosRpc<{ items?: CharacterCard[] }>("saios_character_list");
    return res.items ?? [];
  },
  async listKnowledgeDocs() {
    const res = await saiosRpc<{ docs?: KnowledgeDoc[] }>("saios_knowledge_list");
    return res.docs ?? [];
  },
  async listDialogueThreads() {
    const res = await saiosRpc<{ threads?: DialogueThread[] }>("saios_dialogue_list");
    return res.threads ?? [];
  },
  listPptProjects: () => Promise.resolve(listPptProjects().map(toPptProjectSummary)),
  async listWechatArticles() {
    const res = await wechatArticleList();
    return res.articles ?? [];
  },
  listWorkLinks: () => saiosRpc<ProjectWorkLinkRecord[]>("project_work_link_list"),
  async listPendingApprovals() {
    const res = await saiosRpc<{
      pendingApprovals?: { id?: string; tool?: string; title?: string; reason?: string; summary?: string }[];
    }>("saios_agent_os_overview");
    return (res.pendingApprovals ?? []).map((a, idx) => ({
      id: a.id || `apr-${idx}`,
      title: a.title || a.tool || "待审批动作",
      reason: a.reason || a.summary || "需要人工确认后放行",
      kind: a.tool || "operator",
    }));
  },
  listEngineRuns: () =>
    saiosRpc<{ runs?: EngineRunSummaryRaw[]; running?: string | null }>("engine_runs", {
      query: "limit=12",
    }),
  listImageJobs: () => saiosRpc<JobRecord[]>("poll_jobs"),
  readArchiveMap: readWorkArchiveMap,
  readUnarchiveSet: readWorkUnarchiveSet,
};

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function mapProject(m: ProjectManifest): ProjectItem {
  return {
    id: m.projectId,
    name: m.name || "未命名项目",
    description: "",
    createdAt: normalizeTimestampMs(m.createdAt),
    updatedAt: normalizeTimestampMs(m.updatedAt),
  };
}

function mapJobStatus(job: JobRecord): { status: TaskSummaryItem["status"]; label: string } {
  if (job.status === "完成") {
    if (job.resultPath) return { status: "done", label: "已完成" };
    return { status: "unknown", label: "状态未知（缺少交付文件）" };
  }
  if (job.status === "失败" || job.status === "已取消") {
    return { status: "failed", label: job.status };
  }
  if (job.status === "排队中" || job.status === "生成中" || job.status === "运行中") {
    return { status: "running", label: job.status };
  }
  return { status: "unknown", label: job.status || "状态未知" };
}

export async function loadCrossMediaWorkspace(
  deps: WorkspaceAdapterDeps = defaultDeps,
): Promise<CrossMediaWorkspaceSnapshot> {
  // 首屏度量：记录跨媒介作品聚合的真实耗时（Performance 面板可读同名 measure）。
  const aggregateStart = typeof performance !== "undefined" ? performance.now() : 0;
  const localArchiveMap = deps.readArchiveMap();
  let backendLinks: ProjectWorkLinkRecord[] = [];
  if (deps.listWorkLinks) {
    try {
      backendLinks = (await deps.listWorkLinks()) ?? [];
    } catch {
      backendLinks = [];
    }
  }
  const archiveMap = mergeArchiveMaps(backendLinks, localArchiveMap);
  const unarchivedSet = deps.readUnarchiveSet
    ? deps.readUnarchiveSet()
    : readWorkUnarchiveSet();

  let projects: ProjectItem[] = [];
  let projectsError: string | undefined;
  try {
    const manifests = await deps.listProjects();
    projects = manifests.map(mapProject).sort((a, b) => b.updatedAt - a.updatedAt);
  } catch (e) {
    projectsError = errMsg(e);
  }
  // 项目列表本次不可读时不做 ID 校验：保留既有归属，而不是把所有作品误判成未归档。
  const knownProjectIds: ReadonlySet<string> | null = projectsError
    ? null
    : new Set(projects.map((p) => p.id));

  const [
    novelRes,
    studioRes,
    imageRes,
    videoProjectRes,
    videoRes,
    drawingRes,
    comicRes,
    musicRes,
    charRes,
    knowledgeRes,
    dialogueRes,
    pptRes,
    wechatRes,
    runsRes,
    jobsRes,
  ] = await Promise.allSettled([
    deps.listNovelBooks(),
    deps.listDesignDocs(),
    deps.listImageHistory(),
    deps.listVideoProjects ? deps.listVideoProjects() : Promise.resolve([] as VideoProjectRecord[]),
    deps.listVideos(),
    deps.listDrawingProjects ? deps.listDrawingProjects() : Promise.resolve([] as DrawingProjectSummary[]),
    deps.listComics(),
    deps.listMusicTracks(),
    deps.listCharacters(),
    deps.listKnowledgeDocs ? deps.listKnowledgeDocs() : Promise.resolve([] as KnowledgeDoc[]),
    deps.listDialogueThreads ? deps.listDialogueThreads() : Promise.resolve([] as DialogueThread[]),
    deps.listPptProjects ? deps.listPptProjects() : Promise.resolve([] as PptProjectSummary[]),
    deps.listWechatArticles ? deps.listWechatArticles() : Promise.resolve([] as WechatArticleRecord[]),
    deps.listEngineRuns(),
    deps.listImageJobs(),
  ]);

  const works: WorkItem[] = [];
  const domains: DomainLoadStatus[] = [];

  // 1. 小说
  if (novelRes.status === "fulfilled") {
    const list = novelRes.value ?? [];
    for (const b of list) {
      const workKey = makeWorkKey("novel", b.id);
      const projectId = resolveWorkProjectId(workKey, null, knownProjectIds, archiveMap, unarchivedSet);
      const chapterCount = b.chapters?.length ?? 0;
      const version = `chapters:${chapterCount}`;
      works.push({
        workKey,
        id: b.id,
        projectId,
        medium: "novel",
        title: b.title || "未命名小说",
        subtitle: `${b.genre || "小说"} · ${chapterCount} 章`,
        updatedAt: normalizeTimestampMs(b.updatedAt),
        statusLabel: chapterCount > 0 ? "可继续编辑" : "空书目 · 可继续编辑",
        canResume: true,
        sourceVersion: version,
        targetPage: "novel",
        resumeContext: {
          bookId: b.id,
          projectId,
          sourceVersion: version,
        },
      });
    }
    domains.push({ medium: "novel", label: WORK_MEDIUM_LABELS.novel, count: list.length });
  } else {
    domains.push({
      medium: "novel",
      label: WORK_MEDIUM_LABELS.novel,
      count: 0,
      error: errMsg(novelRes.reason),
    });
  }

  // 2. 图像工程 (Design Studio)
  if (studioRes.status === "fulfilled") {
    const list = studioRes.value ?? [];
    for (const d of list) {
      const workKey = makeWorkKey("image-studio", d.id);
      const projectId = resolveWorkProjectId(workKey, d.projectId, knownProjectIds, archiveMap, unarchivedSet);
      const version = `schema:v${d.schemaVersion}${d.hasAutosave ? "+autosave" : ""}`;
      works.push({
        workKey,
        id: d.id,
        projectId,
        medium: "image-studio",
        title: d.title || "未命名图像工程",
        subtitle: d.hasAutosave ? "含自动保存草稿" : "已保存工程",
        updatedAt: normalizeTimestampMs(d.updatedAt),
        statusLabel: d.hasAutosave ? "有自动草稿 · 可继续编辑" : "可继续编辑",
        canResume: true,
        sourceVersion: version,
        targetPage: "image",
        resumeContext: {
          studioDocId: d.id,
          workId: d.id,
          projectId,
          sourceVersion: version,
        },
      });
    }
    domains.push({
      medium: "image-studio",
      label: WORK_MEDIUM_LABELS["image-studio"],
      count: list.length,
    });
  } else {
    domains.push({
      medium: "image-studio",
      label: WORK_MEDIUM_LABELS["image-studio"],
      count: 0,
      error: errMsg(studioRes.reason),
    });
  }

  // 3. 生图结果 (已核验图片历史)
  if (imageRes.status === "fulfilled") {
    const list = imageRes.value ?? [];
    for (const r of list) {
      const workKey = makeWorkKey("image", r.id);
      const projectId = resolveWorkProjectId(workKey, null, knownProjectIds, archiveMap, unarchivedSet);
      const hasFile = Boolean(r.assetPath && r.assetPath.trim());
      works.push({
        workKey,
        id: r.id,
        projectId,
        medium: "image",
        title: (r.prompt || "").trim().slice(0, 36) || `成图 ${r.id.slice(0, 8)}`,
        subtitle: `${r.width}×${r.height} · ${r.operation || "generate"}`,
        updatedAt: normalizeTimestampMs(r.createdAt),
        statusLabel: hasFile ? "成图可复用 · 可继续创作" : "文件缺失",
        canResume: hasFile,
        unavailableReason: hasFile ? undefined : "成图文件路径缺失，无法作为参考恢复",
        sourceVersion: r.operation || "generate",
        targetPage: "image",
        resumeContext: {
          workId: r.id,
          projectId,
          prompt: r.prompt,
          sourceImagePath: r.assetPath,
          sourceVersion: r.operation || "generate",
        },
        previewPath: hasFile ? r.assetPath : null,
      });
    }
    domains.push({ medium: "image", label: WORK_MEDIUM_LABELS.image, count: list.length });
  } else {
    domains.push({
      medium: "image",
      label: WORK_MEDIUM_LABELS.image,
      count: 0,
      error: errMsg(imageRes.reason),
    });
  }

  // 4a. 视频工程（有时间轴与字幕脚本，可恢复编辑）
  const linkedVideoPaths = new Set<string>();
  if (videoProjectRes.status === "fulfilled") {
    const list = videoProjectRes.value ?? [];
    for (const vp of list) {
      if (vp.renderedVideoPath) linkedVideoPaths.add(vp.renderedVideoPath);
      const workKey = makeWorkKey("video-project", vp.id);
      const projectId = resolveWorkProjectId(workKey, null, knownProjectIds, archiveMap, unarchivedSet);
      const isAutoCut = vp.kind === "autocut";
      const isLocalMotion = vp.kind === "local_motion";
      const autocutSegs = isAutoCut && vp.autocutState && typeof vp.autocutState === "object"
        ? ((vp.autocutState as { segments?: unknown[] }).segments?.length ?? 0)
        : 0;
      const localMotionLayers = isLocalMotion && vp.localMotionState && typeof vp.localMotionState === "object"
        ? ((vp.localMotionState as { layers?: unknown[] }).layers?.length ?? 0)
        : 0;
      const clipCount = isAutoCut
        ? autocutSegs
        : isLocalMotion
          ? localMotionLayers
          : (vp.shots?.length || vp.clips?.length || 0);
      const version = isAutoCut
        ? `autocut:${autocutSegs}`
        : isLocalMotion
          ? `local_motion:${localMotionLayers}`
          : `clips:${clipCount}`;
      works.push({
        workKey,
        id: vp.id,
        projectId,
        medium: "video-project",
        title: vp.title || (isAutoCut ? "未命名自动剪辑工程" : isLocalMotion ? "未命名局部动效工程" : "未命名视频工程"),
        subtitle: isAutoCut
          ? `自动剪辑 · ${autocutSegs} 段保留 · ${vp.ratio || "原画幅"}`
          : isLocalMotion
            ? `局部动效 · ${localMotionLayers} 层锁底图 · ${vp.ratio || "原画幅"}`
            : `${clipCount} 个分镜 · ${vp.ratio || "16:9"}`,
        updatedAt: normalizeTimestampMs(vp.updatedAt),
        statusLabel: vp.renderedVideoPath ? "已渲染成片 · 可继续编辑" : "草稿工程 · 可继续编辑",
        canResume: true,
        sourceVersion: version,
        targetPage: "video",
        resumeContext: {
          videoProjectId: vp.id,
          ...(isAutoCut ? { videoMode: "autocut" } : isLocalMotion ? { videoMode: "local_motion" } : {}),
          workId: vp.id,
          projectId,
          sourceVersion: version,
        },
      });
    }
    domains.push({
      medium: "video-project",
      label: WORK_MEDIUM_LABELS["video-project"],
      count: list.length,
    });
  } else {
    domains.push({
      medium: "video-project",
      label: WORK_MEDIUM_LABELS["video-project"],
      count: 0,
      error: errMsg(videoProjectRes.reason),
    });
  }

  // 4b. 独立视频成片（无对应工程时间轴，仅导出 MP4）
  if (videoRes.status === "fulfilled") {
    const rawList = (videoRes.value ?? []).filter((v) => !linkedVideoPaths.has(v.path));
    for (const v of rawList) {
      const id = v.path || v.name;
      const workKey = makeWorkKey("video", id);
      const projectId = resolveWorkProjectId(workKey, null, knownProjectIds, archiveMap, unarchivedSet);
      const sizeKb = v.size ? `${Math.max(1, Math.round(v.size / 1024))} KB` : "成片文件";
      works.push({
        workKey,
        id,
        projectId,
        medium: "video",
        title: v.name || "未命名视频",
        subtitle: `${sizeKb} · 成片 MP4`,
        updatedAt: normalizeTimestampMs(v.modifiedMs),
        statusLabel: "成片已导出 · 不可恢复工程",
        canResume: false,
        unavailableReason: "仅保存了成片文件，暂不支持恢复工程时间轴编辑",
        sourceVersion: "mp4",
        targetPage: "video",
        resumeContext: {
          workId: id,
          projectId,
          videoPath: v.path,
        },
      });
    }
    domains.push({ medium: "video", label: WORK_MEDIUM_LABELS.video, count: rawList.length });
  } else {
    domains.push({
      medium: "video",
      label: WORK_MEDIUM_LABELS.video,
      count: 0,
      error: errMsg(videoRes.reason),
    });
  }

  // 4c. 绘制动画工程（可继续编辑；工程文件是事实源，成片只按记录关联）
  if (drawingRes.status === "fulfilled") {
    const list = drawingRes.value ?? [];
    for (const dp of list) {
      const workKey = makeWorkKey("drawing", dp.id);
      const projectId = resolveWorkProjectId(workKey, dp.projectId, knownProjectIds, archiveMap, unarchivedSet);
      const hasOutput = Boolean(dp.latestOutput && dp.latestOutput.trim());
      works.push({
        workKey,
        id: dp.id,
        projectId,
        medium: "drawing",
        title: dp.title || "绘制动画工程",
        subtitle: `${dp.durationSec.toFixed(1)}s · ${dp.strokeCount} 笔${dp.exportCount > 0 ? ` · 成片 ${dp.exportCount}` : ""}`,
        updatedAt: normalizeTimestampMs(dp.updatedAt),
        statusLabel: hasOutput ? "可继续编辑 · 有导出成片" : "可继续编辑",
        canResume: true,
        sourceVersion: `strokes:${dp.strokeCount}`,
        targetPage: "drawing",
        resumeContext: {
          drawingProjectId: dp.id,
          workId: dp.id,
          projectId,
          sourceVersion: `strokes:${dp.strokeCount}`,
        },
        previewPath: hasOutput ? dp.latestOutput : null,
      });
    }
    domains.push({ medium: "drawing", label: WORK_MEDIUM_LABELS.drawing, count: list.length });
  } else {
    domains.push({
      medium: "drawing",
      label: WORK_MEDIUM_LABELS.drawing,
      count: 0,
      error: errMsg(drawingRes.reason),
    });
  }

  // 5. 漫画
  if (comicRes.status === "fulfilled") {
    const list = comicRes.value ?? [];
    for (const c of list) {
      const workKey = makeWorkKey("comic", c.id);
      const projectId = resolveWorkProjectId(workKey, null, knownProjectIds, archiveMap, unarchivedSet);
      const panelCount = c.panels?.length ?? 0;
      const version = `panels:${panelCount}`;
      works.push({
        workKey,
        id: c.id,
        projectId,
        medium: "comic",
        title: c.title || "未命名漫画",
        subtitle: `${c.style || "漫画"} · ${panelCount} 格分镜`,
        updatedAt: normalizeTimestampMs(c.updatedAt),
        statusLabel: "可继续编辑",
        canResume: true,
        sourceVersion: version,
        targetPage: "comic",
        resumeContext: {
          comicId: c.id,
          workId: c.id,
          projectId,
          sourceVersion: version,
        },
      });
    }
    domains.push({ medium: "comic", label: WORK_MEDIUM_LABELS.comic, count: list.length });
  } else {
    domains.push({
      medium: "comic",
      label: WORK_MEDIUM_LABELS.comic,
      count: 0,
      error: errMsg(comicRes.reason),
    });
  }

  // 6. 音乐
  if (musicRes.status === "fulfilled") {
    const list = musicRes.value ?? [];
    for (const t of list) {
      const workKey = makeWorkKey("music", t.id);
      const projectId = resolveWorkProjectId(workKey, null, knownProjectIds, archiveMap, unarchivedSet);
      const version = `bpm:${t.bpm || 100}`;
      works.push({
        workKey,
        id: t.id,
        projectId,
        medium: "music",
        title: t.title || "未命名曲目",
        subtitle: `${t.style || "音乐"} · ${t.mood || ""} · ${t.bpm || 100} BPM`,
        updatedAt: normalizeTimestampMs(t.createdAt),
        statusLabel: "可继续编辑",
        canResume: true,
        sourceVersion: version,
        targetPage: "music",
        resumeContext: {
          trackId: t.id,
          workId: t.id,
          projectId,
          sourceVersion: version,
        },
      });
    }
    domains.push({ medium: "music", label: WORK_MEDIUM_LABELS.music, count: list.length });
  } else {
    domains.push({
      medium: "music",
      label: WORK_MEDIUM_LABELS.music,
      count: 0,
      error: errMsg(musicRes.reason),
    });
  }

  // 7. 角色
  if (charRes.status === "fulfilled") {
    const list = charRes.value ?? [];
    for (const ch of list) {
      const workKey = makeWorkKey("character", ch.id);
      const projectId = resolveWorkProjectId(workKey, null, knownProjectIds, archiveMap, unarchivedSet);
      works.push({
        workKey,
        id: ch.id,
        projectId,
        medium: "character",
        title: ch.name || "未命名角色",
        subtitle: [ch.role, ch.archetype].filter(Boolean).join(" · ") || "角色设定卡",
        updatedAt: normalizeTimestampMs(ch.updatedAt),
        statusLabel: "可继续编辑",
        canResume: true,
        sourceVersion: "card",
        targetPage: "character",
        resumeContext: {
          characterId: ch.id,
          workId: ch.id,
          projectId,
          sourceVersion: "card",
        },
        previewPath: ch.avatarPath ?? null,
      });
    }
    domains.push({ medium: "character", label: WORK_MEDIUM_LABELS.character, count: list.length });
  } else {
    domains.push({
      medium: "character",
      label: WORK_MEDIUM_LABELS.character,
      count: 0,
      error: errMsg(charRes.reason),
    });
  }

  // 8. 知识与素材
  if (knowledgeRes.status === "fulfilled") {
    const list = knowledgeRes.value ?? [];
    for (const k of list) {
      const workKey = makeWorkKey("knowledge", k.id);
      const projectId = resolveWorkProjectId(workKey, null, knownProjectIds, archiveMap, unarchivedSet);
      works.push({
        workKey,
        id: k.id,
        projectId,
        medium: "knowledge",
        title: k.title || "未命名设定文档",
        subtitle: `${k.category || "设定"} · ${k.words ?? 0} 字`,
        updatedAt: normalizeTimestampMs(k.updatedAt),
        statusLabel: "可继续编辑",
        canResume: true,
        sourceVersion: "doc",
        targetPage: "knowledge",
        resumeContext: {
          docId: k.id,
          workId: k.id,
          projectId,
          sourceVersion: "doc",
        },
      });
    }
    domains.push({ medium: "knowledge", label: WORK_MEDIUM_LABELS.knowledge, count: list.length });
  } else {
    domains.push({
      medium: "knowledge",
      label: WORK_MEDIUM_LABELS.knowledge,
      count: 0,
      error: errMsg(knowledgeRes.reason),
    });
  }

  // 9. 对话会话
  if (dialogueRes.status === "fulfilled") {
    const list = dialogueRes.value ?? [];
    for (const th of list) {
      const workKey = makeWorkKey("dialogue", th.id);
      const projectId = resolveWorkProjectId(workKey, null, knownProjectIds, archiveMap, unarchivedSet);
      const msgCount = th.messages?.length ?? 0;
      works.push({
        workKey,
        id: th.id,
        projectId,
        medium: "dialogue",
        title: th.title || "未命名对话",
        subtitle: `${msgCount} 条对话记录`,
        updatedAt: normalizeTimestampMs(th.updatedAt),
        statusLabel: "可继续对话",
        canResume: true,
        sourceVersion: `msgs:${msgCount}`,
        targetPage: "dialogue",
        resumeContext: {
          sessionId: th.id,
          workId: th.id,
          projectId,
          sourceVersion: `msgs:${msgCount}`,
        },
      });
    }
    domains.push({ medium: "dialogue", label: WORK_MEDIUM_LABELS.dialogue, count: list.length });
  } else {
    domains.push({
      medium: "dialogue",
      label: WORK_MEDIUM_LABELS.dialogue,
      count: 0,
      error: errMsg(dialogueRes.reason),
    });
  }

  // 12. 演示文稿（PPT 多工程，本地工程库）
  if (pptRes.status === "fulfilled") {
    const list = pptRes.value ?? [];
    for (const summary of list) {
      const workKey = makeWorkKey("presentation", summary.draftId);
      const projectId = resolveWorkProjectId(workKey, summary.projectId, knownProjectIds, archiveMap, unarchivedSet);
      works.push({
        workKey,
        id: summary.draftId,
        projectId,
        medium: "presentation",
        title: summary.title || "未命名演示工程",
        subtitle: summary.subtitle,
        updatedAt: normalizeTimestampMs(summary.updatedAt),
        statusLabel: summary.hasDeck ? `${summary.slideCount} 页逐页稿 · 可继续编辑` : "可继续编辑",
        canResume: true,
        targetPage: "toolkit",
        resumeContext: { tool: "ppt", pptProjectId: summary.draftId, projectId },
      });
    }
    domains.push({ medium: "presentation", label: WORK_MEDIUM_LABELS.presentation, count: list.length });
  } else {
    domains.push({
      medium: "presentation",
      label: WORK_MEDIUM_LABELS.presentation,
      count: 0,
      error: errMsg(pptRes.reason),
    });
  }

  // 13. 公众号爆文共创
  if (wechatRes.status === "fulfilled") {
    const list = wechatRes.value ?? [];
    for (const art of list) {
      const workKey = makeWorkKey("wechat-article", art.id);
      const projectId = resolveWorkProjectId(
        workKey,
        art.projectId ?? null,
        knownProjectIds,
        archiveMap,
        unarchivedSet,
      );
      const version = art.deaiApplied ? "deai" : `step:${art.step || 1}`;
      works.push({
        workKey,
        id: art.id,
        projectId,
        medium: "wechat-article",
        title: art.title || art.sourceTitle || "未命名公众号文章",
        subtitle: `${art.category || "公众号"} · ${art.wordCount || 0} 字${art.deaiApplied ? " · 已去AI味" : ""}`,
        updatedAt: normalizeTimestampMs(art.updatedAt || art.createdAt),
        statusLabel: art.draft?.trim() ? "可继续编辑" : "选题/大纲草稿",
        canResume: true,
        sourceVersion: version,
        targetPage: "toolkit",
        resumeContext: {
          tool: "wechat",
          wechatArticleId: art.id,
          projectId,
          sourceVersion: version,
        },
      });
    }
    domains.push({
      medium: "wechat-article",
      label: WORK_MEDIUM_LABELS["wechat-article"],
      count: list.length,
    });
  } else {
    domains.push({
      medium: "wechat-article",
      label: WORK_MEDIUM_LABELS["wechat-article"],
      count: 0,
      error: errMsg(wechatRes.reason),
    });
  }

  works.sort((a, b) => b.updatedAt - a.updatedAt);

  // 真实任务状态：仅复用 Harness engine_runs + 生图队列 poll_jobs，不新建并行账本
  const tasks: TaskSummaryItem[] = [];
  const taskErrors: string[] = [];

  if (jobsRes.status === "fulfilled") {
    for (const j of jobsRes.value ?? []) {
      const mapped = mapJobStatus(j);
      tasks.push({
        id: `job:${j.id}`,
        title: (j.prompt || "").trim().slice(0, 42) || `生图任务 ${j.id.slice(0, 8)}`,
        kind: "image-job",
        status: mapped.status,
        statusLabel: mapped.label,
        updatedAt: normalizeTimestampMs(j.createdAt),
        detail: j.message || `${j.ratio} · ${j.count} 张`,
      });
    }
  } else {
    taskErrors.push(`生图队列：${errMsg(jobsRes.reason)}`);
  }

  if (runsRes.status === "fulfilled") {
    const runs = runsRes.value?.runs ?? [];
    const activeDir = runsRes.value?.running ?? null;
    for (const r of runs) {
      const bucket = activeDir === r.dir ? "running" : normalizeHarnessOutcomeBucket(r.outcome);
      const status: TaskSummaryItem["status"] =
        bucket === "running"
          ? "running"
          : bucket === "done"
            ? "done"
            : bucket === "failed"
              ? "failed"
              : "unknown";
      const statusLabel =
        status === "running"
          ? "进行中"
          : status === "done"
            ? "已完成"
            : status === "failed"
              ? "已失败"
              : r.outcome || "状态未知";
      tasks.push({
        id: `harness:${r.dir}`,
        title: (r.goal || r.task || r.dir).slice(0, 48),
        kind: "harness",
        status,
        statusLabel,
        updatedAt: 0,
        detail: [r.label, r.model, r.rounds ? `${r.rounds} 轮` : ""].filter(Boolean).join(" · "),
      });
    }
  } else {
    taskErrors.push(`引擎任务：${errMsg(runsRes.reason)}`);
  }

  tasks.sort((a, b) => b.updatedAt - a.updatedAt);

  let pendingApprovals: PendingApprovalSummary[] = [];
  if (deps.listPendingApprovals) {
    try {
      pendingApprovals = await deps.listPendingApprovals();
    } catch {
      pendingApprovals = [];
    }
  }

  if (aggregateStart > 0 && typeof performance !== "undefined") {
    const durationMs = performance.now() - aggregateStart;
    performance.mark("yuncai:works:aggregate", {
      detail: { durationMs, works: works.length },
      startTime: aggregateStart,
    });
    void performance.measure("yuncai:works:aggregate", {
      start: aggregateStart,
      end: performance.now(),
    });
  }

  return {
    projects,
    projectsError,
    works,
    domains,
    tasks,
    tasksError: taskErrors.length > 0 ? taskErrors.join("；") : undefined,
    pendingApprovals,
    loadedAt: Date.now(),
  };
}
