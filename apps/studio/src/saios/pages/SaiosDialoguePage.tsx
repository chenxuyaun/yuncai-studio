import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  ArrowDown,
  ArrowRight,
  BookOpen,
  Check,
  Copy,
  Database,
  Download,
  FileText,
  ImagePlus,
  Leaf,
  MoreHorizontal,
  PanelRight,
  Pencil,
  RefreshCw,
  Send,
  Sparkles,
  Square,
  Wrench,
  X,
} from "lucide-react";
import { inspectImageFile } from "../../lib/asset-upload";
import {
  type DialogueApprovalTicket,
  type DialogueContextOverview,
  type DialogueMediaCandidate,
  type DialogueMediaItem,
  type DialogueMemoryItem,
  type DialogueRunRecord,
  type DialogueThread,
  type DshSkillEntry,
  type ModelRouterOverview,
  type SystemMetrics,
  SaiosRpcError,
  consumePageContext,
  downloadTextFile,
  formatUnixTime,
  navigateSaios,
  navigateWithContext,
  saiosAssetUrl,
  saiosRpc,
  useSaiosInit,
} from "../saios-api";
import { clearDraft, readDraft, writeDraft } from "../draft-store";
import { bindWorkToPendingProject } from "../../core/works/project-work.model";
import { PromptDrawer } from "../../components/PromptDrawer";
import { createProject, migrateLocalProjectsIfNeeded } from "../../lib/workspace/project.model";
import type { SaiosPageId } from "../saios-types";
import { type ContextLoadStatus, DialogueContextBar } from "./dialogue/DialogueContextBar";
import { DialogueMarkdown } from "./dialogue/DialogueMarkdown";
import { buildTaskNavigation, DialogueMessageExtras } from "./dialogue/DialogueMessageCards";
import { DialogueMemoryTab, DialogueRunTraceTab } from "./dialogue/DialogueSidebarPanel";
import { ReferenceSidebar } from "./dialogue/ReferenceSidebar";
import {
  type SendFailure,
  type SendPhase,
  type StopCapability,
  canRegenerate,
  canReuseRequestId,
  classifySendError,
  shouldSubmitOnEnter,
  stableRequestId,
  stopUiText,
} from "./dialogue/dialogue-input";
import {
  type ActiveStreamView,
  DIALOGUE_DRAFT_PREFIX,
  type DialogueStreamEventPayload,
  type LocalUpdateStatus,
  threadPreviewPath,
} from "./dialogue/dialogue-page-types";
import { DialogueLightboxModal } from "./dialogue/DialogueLightboxModal";

// Keep the validated creation, project, media, task, and trace capabilities visible in the dialogue surface.
const MINIMAL_CHAT = false;

export function SaiosDialoguePage({
  onOpenWorks,
  onNavigate,
  updateStatus,
  checkingUpdate = false,
  applyingUpdate = false,
  updateError = "",
  onCheckUpdate,
  onApplyUpdate,
  onOpenInstaller,
}: {
  onOpenWorks?: () => void;
  onNavigate?: (page: SaiosPageId) => void;
  updateStatus?: LocalUpdateStatus | null;
  checkingUpdate?: boolean;
  applyingUpdate?: boolean;
  updateError?: string;
  onCheckUpdate?: () => void;
  onApplyUpdate?: () => void;
  onOpenInstaller?: () => void;
}) {
  const [threads, setThreads] = useState<DialogueThread[]>([]);
  const [selectedThreadId, setSelectedThreadId] = useState<string>("");
  const [models, setModels] = useState<ModelRouterOverview["models"]>([]);
  const [selectedModel, setSelectedModel] = useState<string>("auto/glm-5.3-flash");
  const [skills, setSkills] = useState<DshSkillEntry[]>([]);
  const [selectedSkill, setSelectedSkill] = useState<string>("");
  const [useKnowledge, setUseKnowledge] = useState<boolean>(true);
  const [metrics, setMetrics] = useState<SystemMetrics | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [pendingUserText, setPendingUserText] = useState("");
  const [elapsedSec, setElapsedSec] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [errorCode, setErrorCode] = useState("");
  const [copiedId, setCopiedId] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [renameText, setRenameText] = useState("");
  const [ctxOverview, setCtxOverview] = useState<DialogueContextOverview | null>(null);
  const [ctxStatus, setCtxStatus] = useState<ContextLoadStatus>("loading");
  const [ctxError, setCtxError] = useState("");
  const [switchingCtx, setSwitchingCtx] = useState(false);
  const [sidebarError, setSidebarError] = useState("");
  const [selectedProjectId, setSelectedProjectId] = useState<string>("");
  const [selectedWorkKey, setSelectedWorkKey] = useState<string>("");
  const [runs, setRuns] = useState<DialogueRunRecord[]>([]);
  const [memories, setMemories] = useState<DialogueMemoryItem[]>([]);
  const [sidebarTab, setSidebarTab] = useState<"context" | "status" | "runs" | "memory">("context");
  const [busyTicketId, setBusyTicketId] = useState("");
  const [busyRunId, setBusyRunId] = useState("");
  const [streamView, setStreamView] = useState<ActiveStreamView | null>(null);
  const [stoppingStream, setStoppingStream] = useState(false);
  // The supplied reference keeps the creative inspector visible on desktop.
  const [showRightPanel, setShowRightPanel] = useState(
    () => typeof window !== "undefined" && window.innerWidth >= 1280,
  );
  const [inspirationOpen, setInspirationOpen] = useState(false);
  const [updatePanelOpen, setUpdatePanelOpen] = useState(false);
  const contextDetailsRef = useRef<HTMLDetailsElement>(null);
  const [contextExpanded, setContextExpanded] = useState(false);
  const [attachedRefs, setAttachedRefs] = useState<
    Array<{ path: string; label: string; messageId?: string; mediaId?: string }>
  >([]);
  const [imgRatio, setImgRatio] = useState<"" | "3:4" | "1:1" | "16:9">("");
  const [imgCount, setImgCount] = useState<"" | "1" | "2" | "4">("");
  const [uploadingRef, setUploadingRef] = useState(false);
  const [dragOverComposer, setDragOverComposer] = useState(false);
  const [lightboxMedia, setLightboxMedia] = useState<{ url: string; label: string; item: DialogueMediaItem } | null>(null);
  const [mediaPromptCard, setMediaPromptCard] = useState<
    | null
    | {
        kind: "clarify";
        message: string;
        pendingText: string;
        pendingVideo?: boolean;
        fileMissing?: boolean;
        candidates: DialogueMediaCandidate[];
      }
    | {
        kind: "video_confirm";
        message: string;
        pendingText: string;
        unsupportedParam: "duration" | "ratio" | string;
        supportedDurations?: number[];
        supportedRatios?: string[];
        sourceImagePath?: string;
        sourceLabel?: string;
        sourceMessageId?: string | null;
        sourceMediaId?: string | null;
      }
    | {
        kind: "video_config";
        message: string;
      }
    | {
        kind: "video_approval";
        message: string;
      }
  >(null);
  const threadScrollTopRef = useRef<Record<string, number>>({});
  const composerInputRef = useRef<HTMLTextAreaElement>(null);
  const composerFileRef = useRef<HTMLInputElement>(null);
  const composerTextFileRef = useRef<HTMLInputElement>(null);
  const [novelBusy, setNovelBusy] = useState(false);
  const [sendPhase, setSendPhase] = useState<SendPhase>("idle");
  const [stopCapability, setStopCapability] = useState<StopCapability>("backend-request");
  const [inputFailure, setInputFailure] = useState<SendFailure | null>(null);
  const [resumeNote, setResumeNote] = useState("");
  const [isAtBottom, setIsAtBottom] = useState(true);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const messagesBoxRef = useRef<HTMLDivElement | null>(null);
  const isAtBottomRef = useRef(true);
  const copyTimerRef = useRef<number | null>(null);
  const pendingProjectIdRef = useRef<string | null>(null);
  const streamCleanupRef = useRef<(() => void) | null>(null);
  const activeStreamKeyRef = useRef<{ streamId: string; threadId: string; runId: string } | null>(null);
  const seenSeqRef = useRef<number>(0);
  const ctxReqSeqRef = useRef<number>(0);
  const selectedThreadIdRef = useRef<string>("");
  const selectedProjectIdRef = useRef<string>("");
  const composingRef = useRef(false);
  const pendingSendRef = useRef<{ threadId: string; text: string; key: string; accepted: boolean } | null>(null);

  useEffect(() => {
    selectedProjectIdRef.current = selectedProjectId;
  }, [selectedProjectId]);

  const loadContextAndSidebar = useCallback(async (threadId?: string, projectId?: string) => {
    const reqSeq = ++ctxReqSeqRef.current;
    setCtxStatus((prev) => (prev === "ready" ? "ready" : "loading"));
    setCtxError("");
    setSidebarError("");

    try {
      await migrateLocalProjectsIfNeeded();
    } catch (e) {
      if (reqSeq !== ctxReqSeqRef.current) return;
      setCtxError(e instanceof Error ? e.message : "本地项目迁移失败，已保留原数据");
    }

    const [ctxRes, runsRes, memRes] = await Promise.allSettled([
      saiosRpc<DialogueContextOverview>("saios_dialogue_context_overview", {
        projectId: projectId || undefined,
      }),
      saiosRpc<{ runs: DialogueRunRecord[] }>("saios_dialogue_runs_list", {
        threadId: threadId || undefined,
      }),
      projectId
        ? saiosRpc<{ memories: DialogueMemoryItem[] }>("saios_dialogue_memory_list", {
            projectId,
          })
        : Promise.resolve({ memories: [] as DialogueMemoryItem[] }),
    ]);

    if (reqSeq !== ctxReqSeqRef.current) return;

    if (ctxRes.status === "fulfilled") {
      setCtxOverview(ctxRes.value);
      setCtxStatus("ready");
      setCtxError("");
    } else {
      const msg = ctxRes.reason instanceof Error ? ctxRes.reason.message : String(ctxRes.reason);
      setCtxStatus("error");
      setCtxError(msg);
    }

    const sideErrs: string[] = [];
    if (runsRes.status === "fulfilled") {
      setRuns(runsRes.value.runs ?? []);
    } else {
      sideErrs.push("运行记录加载失败");
    }
    if (memRes.status === "fulfilled") {
      setMemories(memRes.value.memories ?? []);
    } else {
      sideErrs.push("项目记忆加载失败");
    }
    setSidebarError(sideErrs.join(" · "));
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const ctx = consumePageContext<{ skillId?: string; prompt?: string; sessionId?: string; workId?: string; projectId?: string }>("dialogue");
      if (ctx?.projectId) pendingProjectIdRef.current = ctx.projectId;
      const targetSessionId = ctx?.sessionId || ctx?.workId;
      if (ctx?.skillId) setSelectedSkill(ctx.skillId);
      if (ctx?.prompt) {
        pendingCtxDraftRef.current = ctx.prompt;
        setDraft(ctx.prompt);
      }
      const [dlgData, routerData, skillData, sysData] = await Promise.all([
        saiosRpc<{ threads: DialogueThread[] }>("saios_dialogue_list"),
        saiosRpc<ModelRouterOverview>("model_router_overview"),
        saiosRpc<{ items: DshSkillEntry[] }>("dsh_skills_list"),
        saiosRpc<SystemMetrics>("system_metrics"),
      ]);
      setError("");
      const nextThreads = dlgData.threads ?? [];
      setThreads(nextThreads);
      let activeId = "";
      if (nextThreads.length) {
        setSelectedThreadId((prev) => {
          if (targetSessionId && nextThreads.some((t) => t.id === targetSessionId)) {
            activeId = targetSessionId;
            return targetSessionId;
          }
          const chosen = nextThreads.some((t) => t.id === prev) ? prev : nextThreads[0].id;
          activeId = chosen;
          return chosen;
        });
      }
      const matched = nextThreads.find((t) => t.id === (activeId || nextThreads[0]?.id));
      const initialPid = ctx?.projectId || matched?.projectId || "";
      const initialWk = matched?.workKey || "";
      setSelectedProjectId(initialPid);
      setSelectedWorkKey(initialWk);
      void loadContextAndSidebar(matched?.id, initialPid);
      const chatModels = (routerData.models ?? []).filter((m) => m.kind === "chat" || !m.kind);
      setModels(chatModels);
      if (routerData.router?.primaryModel) {
        setSelectedModel((prev) => prev || routerData.router.primaryModel);
      }
      setSkills((skillData.items ?? []).filter((s) => s.enabled));
      setMetrics(sysData);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [loadContextAndSidebar]);

  useSaiosInit(loadAll);

  const activeThread = threads.find((t) => t.id === selectedThreadId) ?? threads[0];

  useEffect(() => {
    if (!activeThread) return;
    const pid = activeThread.projectId ?? "";
    const wk = activeThread.workKey ?? "";
    setSelectedProjectId(pid);
    setSelectedWorkKey(wk);
    void loadContextAndSidebar(activeThread.id, pid);
  }, [activeThread?.id, activeThread?.projectId, activeThread?.workKey, loadContextAndSidebar]);

  // 只滚消息框，不用 scrollIntoView：后者会把整页（含页头、项目栏、左侧会话列表）
  // 一起滚下去，桌面端窗口小时会看不到自己正在说什么。
  const scrollToBottom = useCallback((instant = false) => {
    const box = messagesBoxRef.current;
    if (!box) return;
    const reduced = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    box.scrollTo({ top: box.scrollHeight, behavior: instant || reduced ? "auto" : "smooth" });
    isAtBottomRef.current = true;
    setIsAtBottom(true);
  }, []);

  useEffect(() => {
    if (!isAtBottomRef.current) return;
    scrollToBottom(Boolean(streamView));
  }, [activeThread?.messages.length, sending, streamView?.content, scrollToBottom, streamView]);

  // 切换会话或卸载时，清理旧流的事件监听与轮询器，防止旧流写入新会话。
  // 解除的是「这个页面还在盯着它」，不是请求本身：后端仍在跑的流会在切回会话时
  // 通过 saios_dialogue_streams_active 重新接上（见下方 resume 效果）。
  // 切回会话时从后端刷新一次：任务可能在别的会话/窗口里推进了，
  // 不能拿本地的旧消息列表判断「没有回复」。
  useEffect(() => {
    if (!selectedThreadId) return;
    const timer = window.setTimeout(() => {
      if (sending) return;
      void Promise.allSettled([
        saiosRpc<{ threads: DialogueThread[] }>("saios_dialogue_list"),
        saiosRpc<{ runs: DialogueRunRecord[] }>("saios_dialogue_runs_list", {
          threadId: selectedThreadId,
        }),
      ]).then(([threadsRes, runsRes]) => {
        if (threadsRes.status === "fulfilled") setThreads(threadsRes.value.threads ?? []);
        if (runsRes.status === "fulfilled") setRuns(runsRes.value.runs ?? []);
      });
    }, 200);
    return () => window.clearTimeout(timer);
  }, [selectedThreadId, sending]);

  useEffect(() => {
    selectedThreadIdRef.current = selectedThreadId;
    setMediaPromptCard(null);
    setAttachedRefs([]);
    // 恢复该会话上次阅读滚动位置（无记录则滚到底部最新消息）
    const box = messagesBoxRef.current;
    if (box && selectedThreadId) {
      const savedTop = threadScrollTopRef.current[selectedThreadId];
      if (typeof savedTop === "number") {
        window.requestAnimationFrame(() => {
          if (messagesBoxRef.current) {
            messagesBoxRef.current.scrollTop = savedTop;
          }
        });
      }
    }
    return () => {
      if (messagesBoxRef.current && selectedThreadId) {
        threadScrollTopRef.current[selectedThreadId] = messagesBoxRef.current.scrollTop;
      }
      streamCleanupRef.current?.();
      streamCleanupRef.current = null;
      activeStreamKeyRef.current = null;
      setStreamView(null);
      setSending(false);
      setStoppingStream(false);
      setSendPhase("idle");
      setInputFailure(null);
    };
  }, [selectedThreadId]);

  // 问题 6：输入草稿按会话持久化——选中会话变化时恢复，编辑时防抖写入。
  // ctx.prompt（跨页带入）优先于本地草稿一次；切换会话前把当前草稿同步落盘。
  const draftRef = useRef("");
  const pendingCtxDraftRef = useRef<string | null>(null);
  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);
  useEffect(() => {
    if (!selectedThreadId) return;
    const ctxDraft = pendingCtxDraftRef.current;
    pendingCtxDraftRef.current = null;
    setDraft(ctxDraft ?? (readDraft<string>(DIALOGUE_DRAFT_PREFIX + selectedThreadId) ?? ""));
    return () => {
      // 卸载/切会话时同步把当前输入落盘（不依赖防抖计时器）。
      const text = draftRef.current;
      if (text.trim()) writeDraft(DIALOGUE_DRAFT_PREFIX + selectedThreadId, text);
      else clearDraft(DIALOGUE_DRAFT_PREFIX + selectedThreadId);
    };
  }, [selectedThreadId]);

  useEffect(() => {
    if (!selectedThreadId) return;
    const timer = window.setTimeout(() => {
      if (draft.trim()) writeDraft(DIALOGUE_DRAFT_PREFIX + selectedThreadId, draft);
      else clearDraft(DIALOGUE_DRAFT_PREFIX + selectedThreadId);
    }, 400);
    return () => window.clearTimeout(timer);
  }, [draft, selectedThreadId]);


  useEffect(() => {
    if (!sending) return;
    const t = window.setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => window.clearInterval(t);
  }, [sending]);

  // 会话切换或重启恢复后同步后台生图任务结果回对话气泡
  const syncThreadMedia = useCallback(async (tid?: string) => {
    try {
      const res = await saiosRpc<{
        changed?: boolean;
        pendingCount?: number;
        threads?: DialogueThread[];
      }>("saios_dialogue_sync_media", { threadId: tid || null });
      if (res.changed && Array.isArray(res.threads)) {
        setThreads(res.threads);
      }
      return res.pendingCount ?? 0;
    } catch {
      return 0;
    }
  }, []);

  useEffect(() => {
    if (!selectedThreadId) return;
    void syncThreadMedia(selectedThreadId);
  }, [selectedThreadId, syncThreadMedia]);

  const hasPendingMediaAny = Boolean(
    threads.some((t) =>
      t.messages.some((m) =>
        (m.media ?? []).some(
          (it) =>
            it.status === "pending" ||
            it.status === "running" ||
            it.status === "reconcile_pending",
        ),
      ),
    ),
  );

  useEffect(() => {
    if (!hasPendingMediaAny) return;
    let alive = true;
    const timer = window.setInterval(() => {
      if (!alive) return;
      void syncThreadMedia();
    }, 1200);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [hasPendingMediaAny, syncThreadMedia]);

  useEffect(() => {
    if (!lightboxMedia) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.stopPropagation();
        setLightboxMedia(null);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [lightboxMedia]);

  const uploadAttachedFiles = useCallback(async (files: FileList | File[]) => {
    const list = Array.from(files).filter((f) => f.type.startsWith("image/"));
    if (list.length === 0) return;
    setUploadingRef(true);
    setError("");
    try {
      const remaining = Math.max(0, 4 - attachedRefs.length);
      if (remaining === 0) {
        setError("一次最多引用 4 张参考图，请先移除一张。");
        return;
      }
      for (const file of list.slice(0, remaining)) {
        const inspected = await inspectImageFile(file);
        if (!inspected.ok) throw new Error(inspected.error);
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ""));
          reader.onerror = () => reject(new Error(`读取图片失败：${file.name}`));
          reader.readAsDataURL(file);
        });
        const savedPath = await saiosRpc<string>("upload_image_base64", {
          dataBase64: dataUrl,
          prefix: "chat-ref",
        });
        setAttachedRefs((prev) =>
          prev.some((r) => r.path === savedPath)
            ? prev
            : [...prev, { path: savedPath, label: file.name.slice(0, 18) }].slice(0, 4),
        );
      }
      composerInputRef.current?.focus();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setUploadingRef(false);
    }
  }, [attachedRefs.length]);

  const handleSelectActiveTarget = useCallback(
    async (messageId: string | null, mediaId: string | null) => {
      if (!selectedThreadId) return;
      try {
        const res = await saiosRpc<{ threads?: DialogueThread[] }>(
          "saios_dialogue_set_active_target",
          {
            threadId: selectedThreadId,
            messageId,
            mediaId,
          },
        );
        if (res.threads) setThreads(res.threads);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [selectedThreadId],
  );

  const handleSelectActiveNovel = useCallback(
    async (bookId: string | null, chapterId: string | null) => {
      if (!selectedThreadId) return;
      try {
        const res = await saiosRpc<{ threads?: DialogueThread[] }>(
          "saios_dialogue_set_active_novel",
          {
            threadId: selectedThreadId,
            bookId,
            chapterId,
          },
        );
        if (res.threads) setThreads(res.threads);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [selectedThreadId],
  );

  const handleCommitNovelAction = useCallback(
    async (payload: {
      messageId: string;
      action: "create_book_only" | "create_book_and_draft_ch1" | "adopt_chapter_draft" | "adopt_branch";
      applyMode?: "replace" | "append";
      branchId?: string;
    }) => {
      if (!selectedThreadId || novelBusy) return;
      setNovelBusy(true);
      setError("");
      try {
        const res = await saiosRpc<{
          threads?: DialogueThread[];
          book?: { title?: string };
        }>("saios_dialogue_novel_commit", {
          args: {
            threadId: selectedThreadId,
            messageId: payload.messageId,
            action: payload.action,
            applyMode: payload.applyMode ?? null,
            branchId: payload.branchId ?? null,
            model: selectedModel || null,
          },
        });
        if (res.threads) setThreads(res.threads);
        if (payload.action === "create_book_and_draft_ch1") {
          setResumeNote(`已建书《${res.book?.title ?? "新书"}》并写好第 1 章，可直接在对话里继续追改。`);
        } else if (payload.action === "create_book_only") {
          setResumeNote(`已建书《${res.book?.title ?? "新书"}》，后续一句话即可续写或打开编辑器。`);
        } else {
          setResumeNote("已采纳写入章节，修改前原稿已自动存为历史版本快照。");
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setNovelBusy(false);
      }
    },
    [novelBusy, selectedModel, selectedThreadId],
  );

  const handleCreateBookFromTemplate = useCallback(
    async (templateId: string, newTitle: string, newPremise: string) => {
      if (!selectedThreadId || novelBusy) return;
      setNovelBusy(true);
      setError("");
      try {
        const res = await saiosRpc<{
          book?: { id: string; title: string };
          chapterId?: string;
          threads?: DialogueThread[] | null;
        }>("saios_novel_template_create_book", {
          templateId,
          newTitle,
          newPremise,
          threadId: selectedThreadId,
          model: selectedModel || null,
        });
        if (res.threads) setThreads(res.threads);
        setResumeNote(
          `已按拆书骨架生成 100% 原创新书《${res.book?.title ?? newTitle}》，现在可以直接对话续写第 1 章！`,
        );
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setNovelBusy(false);
      }
    },
    [novelBusy, selectedModel, selectedThreadId],
  );

  const handleDeconstructTextFile = useCallback(
    async (file: File) => {
      if (!selectedThreadId || sending || novelBusy) return;
      setNovelBusy(true);
      setSending(true);
      setError("");
      try {
        const text = await file.text();
        if (text.trim().length < 40) {
          setError("上传的文本不足 40 字，无法拆解结构骨架。");
          return;
        }
        const sourceKind = file.name.includes("剧本") ? "script" : "novel";
        const res = await saiosRpc<{ handled: boolean; threads?: DialogueThread[] }>(
          "saios_dialogue_try_novel",
          {
            args: {
              threadId: selectedThreadId,
              content: `帮我拆书提取结构骨架：《${file.name}》`,
              rawText: text,
              sourceTitle: file.name.replace(/\.(txt|md)$/i, ""),
              sourceKind,
              model: selectedModel || null,
              forceNovel: true,
            },
          },
        );
        if (res?.threads) setThreads(res.threads);
        setResumeNote(`已完成《${file.name}》的结构拆解并存入模板库，可直接按骨架开原创新书。`);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setNovelBusy(false);
        setSending(false);
      }
    },
    [novelBusy, selectedModel, selectedThreadId, sending],
  );

  const handleQuoteMedia = useCallback(
    (item: DialogueMediaItem, messageId?: string) => {
      if (!item.filePath) return;
      const path = item.filePath;
      const label =
        item.kind === "video"
          ? `视频 v${item.batchNo ?? 1}`
          : item.batchNo && item.batchNo > 1
            ? `第 ${item.batchNo} 轮 · 第 ${item.index} 张`
            : `第 ${item.index} 张`;
      if (messageId) {
        void handleSelectActiveTarget(messageId, item.id);
      }
      if (item.kind === "image") {
        setAttachedRefs([{ path, label, messageId, mediaId: item.id }]);
      } else {
        setAttachedRefs([]);
      }
      setMediaPromptCard(null);
      setInputFailure(null);
      setError("");
      setLightboxMedia(null);
      window.setTimeout(() => composerInputRef.current?.focus(), 30);
    },
    [handleSelectActiveTarget],
  );

  const handleGenerateVideoFromImage = useCallback(
    (item: DialogueMediaItem, messageId: string) => {
      if (!item.filePath) return;
      void handleSelectActiveTarget(messageId, item.id);
      setAttachedRefs([
        {
          path: item.filePath,
          label: `第 ${item.index} 张`,
          messageId,
          mediaId: item.id,
        },
      ]);
      setMediaPromptCard(null);
      setDraft("把这张做成 5 秒视频，镜头慢慢推进");
      window.setTimeout(() => composerInputRef.current?.focus(), 30);
    },
    [handleSelectActiveTarget],
  );

  const handleCancelMedia = useCallback(
    async (item: DialogueMediaItem) => {
      if (!selectedThreadId) return;
      try {
        const res = await saiosRpc<{
          cancelState?: string;
          message?: string;
          threads?: DialogueThread[];
        }>("saios_dialogue_cancel_media", {
          threadId: selectedThreadId,
          mediaId: item.id,
        });
        if (res.threads) setThreads(res.threads);
        if (res.message) setResumeNote(res.message);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [selectedThreadId],
  );

  const handleRetryVideoDownload = useCallback(
    async (item: DialogueMediaItem) => {
      if (!selectedThreadId) return;
      setError("");
      setResumeNote("正在从上游重新下载视频成片（不重新扣费）…");
      try {
        const res = await saiosRpc<{ threads?: DialogueThread[] }>(
          "saios_dialogue_retry_video_download",
          {
            threadId: selectedThreadId,
            mediaId: item.id,
          },
        );
        if (res.threads) setThreads(res.threads);
        setResumeNote("视频成片已重新下载并验证可播放。");
      } catch (e) {
        setResumeNote("");
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [selectedThreadId],
  );

  const handleRetryMedia = useCallback(
    async (item: DialogueMediaItem) => {
      if (!selectedThreadId || sending) return;
      setSending(true);
      setError("");
      try {
        if (item.kind === "video") {
          const res = await saiosRpc<{ handled?: boolean; threads?: DialogueThread[] }>(
            "saios_dialogue_try_video",
            {
              args: {
                threadId: selectedThreadId,
                content: item.editInstruction || item.prompt,
                attachedImages: item.sourceImagePath ? [item.sourceImagePath] : [],
                attachedLabel: item.sourceLabel ?? null,
                durationSecs: item.durationSecs ?? 5,
                ratio: item.ratio || null,
                forceVideo: true,
                idempotencyKey: `retry-vid-${item.id}-${Date.now()}`,
              },
            },
          );
          if (res.threads) setThreads(res.threads);
        } else {
          const res = await saiosRpc<{ handled?: boolean; threads?: DialogueThread[] }>(
            "saios_dialogue_try_image",
            {
              args: {
                threadId: selectedThreadId,
                content: item.prompt,
                attachedImages: item.sourceImagePath ? [item.sourceImagePath] : [],
                attachedLabel: item.sourceLabel ?? null,
                ratio: item.ratio,
                count: 1,
                longEdge: item.longEdge,
                forceImage: true,
                idempotencyKey: `retry-${item.id}-${Date.now()}`,
              },
            },
          );
          if (res.threads) setThreads(res.threads);
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setSending(false);
      }
    },
    [selectedThreadId, sending],
  );

  const handleNewThread = useCallback(async () => {
    try {
      setError("");
      setMediaPromptCard(null);
      setAttachedRefs([]);
      const res = await saiosRpc<{ createdId: string; threads: DialogueThread[] }>(
        "saios_dialogue_create",
        { title: "新对话", model: selectedModel },
      );
      setThreads(res.threads);
      setSelectedThreadId(res.createdId);
      if (res.createdId && pendingProjectIdRef.current) {
        await bindWorkToPendingProject("dialogue", res.createdId, pendingProjectIdRef.current);
      }
      window.setTimeout(() => composerInputRef.current?.focus(), 40);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [selectedModel]);

  useEffect(() => {
    const onNew = () => {
      void handleNewThread();
    };
    const onSelectThread = (event: Event) => {
      const threadId = (event as CustomEvent<string>).detail;
      if (threadId) setSelectedThreadId(threadId);
    };
    const onOpenInspiration = () => setInspirationOpen(true);
    window.addEventListener("saios:dialogue-new", onNew);
    window.addEventListener("saios:dialogue-select-thread", onSelectThread);
    window.addEventListener("saios:dialogue-inspiration-open", onOpenInspiration);
    return () => {
      window.removeEventListener("saios:dialogue-new", onNew);
      window.removeEventListener("saios:dialogue-select-thread", onSelectThread);
      window.removeEventListener("saios:dialogue-inspiration-open", onOpenInspiration);
    };
  }, [handleNewThread]);

  const handleDeleteThread = async (id: string) => {
    try {
      const res = await saiosRpc<{ threads: DialogueThread[] }>("saios_dialogue_delete", { id });
      setThreads(res.threads);
      if (selectedThreadId === id) {
        if (res.threads.length) {
          setSelectedThreadId(res.threads[0].id);
        } else {
          setSelectedThreadId("");
          setSelectedProjectId("");
          setSelectedWorkKey("");
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleBindContext = async (nextPid: string, nextWk: string) => {
    if (!activeThread) return;
    const prevPid = selectedProjectId;
    const prevWk = selectedWorkKey;
    setSwitchingCtx(true);
    try {
      setError("");
      setErrorCode("");
      const res = await saiosRpc<{ threads: DialogueThread[]; boundProjectId?: string | null; boundWorkKey?: string | null }>(
        "saios_dialogue_bind_context",
        {
          threadId: activeThread.id,
          projectId: nextPid || null,
          workKey: nextWk || null,
        },
      );
      setThreads(res.threads);
      setSelectedProjectId(res.boundProjectId ?? "");
      setSelectedWorkKey(res.boundWorkKey ?? "");
      await loadContextAndSidebar(activeThread.id, res.boundProjectId ?? "");
    } catch (e) {
      setSelectedProjectId(prevPid);
      setSelectedWorkKey(prevWk);
      setError(e instanceof Error ? e.message : String(e));
      setErrorCode(e instanceof SaiosRpcError ? e.code : "RPC_ERROR");
    } finally {
      setSwitchingCtx(false);
    }
  };

  const handleCreateProject = async (name: string) => {
    const created = await createProject(name);
    await handleBindContext(created.projectId, "");
  };

  const taskPollRef = useRef<number | null>(null);
  const refreshRunsAndThreads = useCallback(async () => {
    const [runsRes, threadsRes] = await Promise.allSettled([
      saiosRpc<{ runs: DialogueRunRecord[] }>("saios_dialogue_runs_list", {
        threadId: selectedThreadIdRef.current || undefined,
      }),
      saiosRpc<{ threads: DialogueThread[] }>("saios_dialogue_list"),
    ]);
    if (runsRes.status === "fulfilled") setRuns(runsRes.value.runs ?? []);
    if (threadsRes.status === "fulfilled") setThreads(threadsRes.value.threads ?? []);
  }, []);

  const startTaskPolling = useCallback(() => {
    if (taskPollRef.current) return;
    let ticks = 0;
    taskPollRef.current = window.setInterval(() => {
      ticks += 1;
      void refreshRunsAndThreads();
      if (ticks > 120 && taskPollRef.current) {
        window.clearInterval(taskPollRef.current);
        taskPollRef.current = null;
      }
    }, 1500);
  }, [refreshRunsAndThreads]);

  useEffect(() => {
    return () => {
      if (taskPollRef.current) {
        window.clearInterval(taskPollRef.current);
        taskPollRef.current = null;
      }
    };
  }, []);

  // 任务在后台推进时，定时从运行账本刷新任务卡（不是在本地猜进度）。
  const hasRunningTask = runs.some((run) => run.task?.status === "running");
  useEffect(() => {
    if (!hasRunningTask || sending) return;
    const timer = window.setInterval(() => {
      void refreshRunsAndThreads();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [hasRunningTask, sending, refreshRunsAndThreads]);

  const handleTaskResume = async (runId: string) => {
    setBusyRunId(runId);
    setError("");
    try {
      const res = await saiosRpc<{ resumed?: boolean; reconciled?: boolean; alreadyRunning?: boolean }>(
        "saios_dialogue_task_resume",
        { runId },
      );
      if (res.alreadyRunning) {
        setResumeNote("这条任务已经在执行中，本次续跑请求没有重复启动。");
        startTaskPolling();
      } else if (res.resumed) {
        setResumeNote("任务已继续；已完成步骤不会重跑，完成或待确认时会更新任务卡。");
        startTaskPolling();
      } else if (res.reconciled) {
        setResumeNote("已从存储核对到上次写入的结果，任务状态已补齐。");
      } else {
        setResumeNote("已回到同一份预览，确认后才会写入。");
      }
      await refreshRunsAndThreads();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "继续任务失败");
      await refreshRunsAndThreads().catch(() => undefined);
    } finally {
      setBusyRunId("");
    }
  };

  const handleTaskCancel = async (runId: string) => {
    setBusyRunId(runId);
    setError("");
    try {
      await saiosRpc("saios_dialogue_task_cancel", { runId });
      setResumeNote("已停止任务：没有写入任何作品，已完成的步骤保留。");
      await refreshRunsAndThreads();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "停止任务失败");
    } finally {
      setBusyRunId("");
    }
  };

  const handleTaskOpen = (task: NonNullable<DialogueRunRecord["task"]>) => {
    const nav = buildTaskNavigation(task);
    navigateWithContext(nav.page, nav.context);
  };

  const handleResolveApproval = async (ticket: DialogueApprovalTicket, approved: boolean) => {
    setBusyTicketId(ticket.ticketId);
    setError("");
    try {
      const res = await saiosRpc<{ threads: DialogueThread[] }>("saios_dialogue_resolve_approval", {
        ticketId: ticket.ticketId,
        approved,
      });
      setThreads(res.threads);
      await loadContextAndSidebar(activeThread?.id, selectedProjectId);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      const latest = await saiosRpc<{ threads: DialogueThread[] }>("saios_dialogue_list").catch(() => null);
      if (latest?.threads) setThreads(latest.threads);
      await loadContextAndSidebar(activeThread?.id, selectedProjectId);
    } finally {
      setBusyTicketId("");
    }
  };

  const handleAdoptArtifact = async (messageId: string, adopted: boolean) => {
    if (!activeThread) return;
    try {
      const res = await saiosRpc<{ threads: DialogueThread[] }>("saios_dialogue_adopt_artifact", {
        threadId: activeThread.id,
        messageId,
        adopted,
      });
      setThreads(res.threads);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleReconcileRuns = async () => {
    if (!activeThread) return;
    try {
      const res = await saiosRpc<{ runs: DialogueRunRecord[] }>("saios_dialogue_reconcile_runs", {
        threadId: activeThread.id,
      });
      setRuns(res.runs ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleCancelRun = async (runId: string) => {
    setBusyRunId(runId);
    try {
      await saiosRpc("saios_dialogue_cancel_run", { runId });
      const dlgData = await saiosRpc<{ threads: DialogueThread[] }>("saios_dialogue_list");
      setThreads(dlgData.threads ?? []);
      await loadContextAndSidebar(activeThread?.id, selectedProjectId);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyRunId("");
    }
  };

  const handleResumeRun = async (runId: string) => {
    setBusyRunId(runId);
    try {
      const res = await saiosRpc<{ threads?: DialogueThread[] }>("saios_dialogue_resume_run", { runId });
      if (res.threads) setThreads(res.threads);
      await loadContextAndSidebar(activeThread?.id, selectedProjectId);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyRunId("");
    }
  };

  /** 接上一条后端流：正常发送后立刻接，重进页面/切回会话时用同一个函数续接。 */
  const attachStream = useCallback(
    (target: {
      threadId: string;
      streamId: string;
      runId: string;
      messageId: string;
      sinceSeq?: number;
      resumed?: boolean;
    }) => {
      const { threadId, streamId, runId, messageId } = target;
      streamCleanupRef.current?.();
      activeStreamKeyRef.current = { streamId, threadId, runId };
      seenSeqRef.current = target.sinceSeq ?? 0;
      setStreamView({
        streamId,
        runId,
        threadId,
        messageId,
        content: "",
        reasoning: "",
        stage: target.resumed ? "已接上后端仍在进行的生成" : "正在准备…",
        usedStreaming: false,
      });
      setPendingUserText("");
      setSending(true);
      setSendPhase("streaming");
      setStoppingStream(false);
      setStopCapability("backend-request");
      setResumeNote(
        target.resumed ? "已接上后端仍在进行的生成；切走再回来也能接上，已收到的内容不会丢。" : "",
      );

      let finished = false;
      let pollTimer: number | null = null;
      let unlistenFn: (() => void) | null = null;
      let pollFailures = 0;

      const cleanup = () => {
        finished = true;
        if (pollTimer !== null) {
          window.clearInterval(pollTimer);
          pollTimer = null;
        }
        if (unlistenFn) {
          unlistenFn();
          unlistenFn = null;
        }
        if (activeStreamKeyRef.current?.streamId === streamId) {
          activeStreamKeyRef.current = null;
        }
      };
      streamCleanupRef.current = cleanup;

      const applyEvent = (ev: DialogueStreamEventPayload) => {
        if (finished) return;
        const cur = activeStreamKeyRef.current;
        if (!cur || ev.streamId !== cur.streamId || ev.threadId !== cur.threadId || ev.runId !== cur.runId) {
          return; // 忽略过期或错线程事件
        }
        if (ev.seq <= seenSeqRef.current) return; // 幂等去重
        seenSeqRef.current = ev.seq;
        const isCurrentThread = selectedThreadIdRef.current === threadId;

        if (ev.eventType === "started" || ev.eventType === "stage") {
          if (isCurrentThread) {
            setStreamView((prev) =>
              prev && prev.streamId === streamId ? { ...prev, stage: ev.stage || prev.stage } : prev,
            );
          }
        } else if (ev.eventType === "delta") {
          if (isCurrentThread) {
            setStreamView((prev) =>
              prev && prev.streamId === streamId
                ? {
                    ...prev,
                    content: prev.content + (ev.delta ?? ""),
                    reasoning: prev.reasoning + (ev.reasoningDelta ?? ""),
                    usedStreaming: Boolean(ev.usedStreaming ?? true),
                  }
                : prev,
            );
          }
        } else if (ev.eventType === "completed" || ev.eventType === "stopped") {
          cleanup();
          setStreamView(null);
          setSending(false);
          setStoppingStream(false);
          setSendPhase(ev.eventType === "stopped" ? "stopped" : "completed");
          if (ev.eventType === "stopped") setStopCapability("backend-stopped");
          if (pendingSendRef.current?.threadId === threadId) {
            pendingSendRef.current = { ...pendingSendRef.current, accepted: true };
          }
          if (ev.payload?.threads) setThreads(ev.payload.threads);
          if (ev.payload?.effectiveSkill !== undefined) {
            setSelectedSkill(ev.payload.effectiveSkill ?? "");
          }
          void loadContextAndSidebar(threadId, selectedProjectIdRef.current);
          void saiosRpc<SystemMetrics>("system_metrics").then(setMetrics).catch(() => {});
        } else if (ev.eventType === "error") {
          cleanup();
          setStreamView(null);
          setSending(false);
          setStoppingStream(false);
          setSendPhase("failed");
          const failure = classifySendError({ message: ev.error || "生成回复失败" });
          setInputFailure(failure);
          if (isCurrentThread) {
            const text = pendingSendRef.current?.text ?? "";
            if (text) {
              setDraft(text);
              writeDraft(DIALOGUE_DRAFT_PREFIX + threadId, text);
            }
          }
          void saiosRpc<{ threads: DialogueThread[] }>("saios_dialogue_list")
            .then((latest) => latest?.threads && setThreads(latest.threads))
            .catch(() => {});
        }
      };

      const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
      if (isTauri) {
        listen<DialogueStreamEventPayload>("dialogue-stream", (e) => {
          applyEvent(e.payload);
        })
          .then((un) => {
            if (finished) un();
            else unlistenFn = un;
          })
          .catch(() => {});
      }

      pollTimer = window.setInterval(() => {
        if (finished) return;
        void saiosRpc<{ events: DialogueStreamEventPayload[]; done: boolean; missing?: boolean }>(
          "saios_dialogue_stream_poll",
          { streamId, sinceSeq: seenSeqRef.current },
        )
          .then((res) => {
            for (const ev of res.events ?? []) {
              applyEvent(ev);
            }
            if (res.missing && !finished) {
              cleanup();
              setStreamView(null);
              setSending(false);
              setStoppingStream(false);
              setSendPhase("idle");
            }
          })
          .catch(() => {
            /* 单次轮询失败不改变已收到的内容：下一拍继续按 seq 补，避免把网络抖动当失败。
               连续失败（约 2.4s）才判定「收不到后端结果」，如实说明状态未知，不假装还在生成。 */
            pollFailures += 1;
            if (pollFailures >= 20 && !finished) {
              cleanup();
              setStreamView(null);
              setSending(false);
              setStoppingStream(false);
              setSendPhase("failed");
              setInputFailure({
                kind: "interrupted",
                title: "与后端的连接中断，生成状态未知",
                detail:
                  "已经收到的内容不会再更新。请先刷新会话，核对后端是否已经保存这条回复，再决定要不要重发。",
                retryable: true,
              });
            }
          });
      }, 120);
    },
    [loadContextAndSidebar],
  );

  // 重进页面 / 切回会话：先问后端还有没有这条会话在跑的流，有就续上，而不是重发一轮。
  useEffect(() => {
    if (!selectedThreadId) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void saiosRpc<{
        streams: { streamId: string; threadId: string; runId: string; messageId: string; lastSeq?: number }[];
      }>("saios_dialogue_streams_active", { threadId: selectedThreadId })
        .then((res) => {
          if (cancelled || activeStreamKeyRef.current) return;
          const live = (res.streams ?? []).find((s) => s.threadId === selectedThreadId);
          if (!live) return;
          attachStream({
            threadId: live.threadId,
            streamId: live.streamId,
            runId: live.runId,
            messageId: live.messageId,
            sinceSeq: 0,
            resumed: true,
          });
        })
        .catch(() => {
          /* 旧后端没有这个接口时保持「已保存状态」，不假装还在生成 */
        });
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [selectedThreadId, attachStream]);

  const handleStopStream = async () => {
    const active = activeStreamKeyRef.current;
    if (!active || stoppingStream) return;
    setStoppingStream(true);
    setSendPhase("stopping");
    try {
      await saiosRpc("saios_dialogue_stream_stop", { streamId: active.streamId });
      setStopCapability("backend-request");
    } catch {
      // 后端查不到这条流（已结束 / 进程重启过）：真实能力只剩「不再接收」。
      streamCleanupRef.current?.();
      streamCleanupRef.current = null;
      activeStreamKeyRef.current = null;
      setStreamView(null);
      setSending(false);
      setStoppingStream(false);
      setSendPhase("stopped");
      setStopCapability("client-only");
      setResumeNote("已停止接收；后端可能仍在生成，刷新会话可看到后端最终保存的版本。");
    }
  };

  const handleSend = async (
    overrideText?: string,
    opts?: {
      durationSecs?: number;
      videoRatio?: string;
      forceVideo?: boolean;
      overrideRefs?: Array<{ path: string; label: string; messageId?: string; mediaId?: string }>;
    },
  ) => {
    const refsToUse = opts?.overrideRefs ?? attachedRefs;
    const text = (overrideText ?? draft).trim();
    if ((!text && refsToUse.length === 0) || sending || !activeThread) return;
    const targetThreadId = activeThread.id;
    const effectiveText = text || "基于这张参考图优化细节并重新生成";
    const refSignature = `${refsToUse.map((r) => r.path).join("|")}::${opts?.durationSecs ?? ""}::${opts?.videoRatio ?? ""}`;
    // 稳定请求 ID：同一会话同一段原文重试沿用同一个 key，后端据此去重；
    // 内容变了或上一轮已确认成功才换新的 key（「重新生成」不在这里）。
    const previous = pendingSendRef.current;
    const reuse = canReuseRequestId(previous, targetThreadId, `${effectiveText}::${refSignature}`);
    const idempotencyKey =
      reuse && previous ? previous.key : stableRequestId(targetThreadId, `${effectiveText}::${refSignature}`);
    pendingSendRef.current = {
      threadId: targetThreadId,
      text: `${effectiveText}::${refSignature}`,
      key: idempotencyKey,
      accepted: false,
    };

    streamCleanupRef.current?.();
    streamCleanupRef.current = null;
    setElapsedSec(0);
    setPendingUserText(effectiveText);
    setSending(true);
    setSendPhase("submitting");
    setStoppingStream(false);
    setStopCapability("backend-request");
    setInputFailure(null);
    setMediaPromptCard(null);
    setError("");
    setErrorCode("");
    setResumeNote("");
    isAtBottomRef.current = true;
    setIsAtBottom(true);

    try {
      // 第一步：优先尝试对话内图生视频 / 视频续改（冻结源图与参数，超能力范围先给确认卡片）
      const videoTry = await saiosRpc<{
        handled: boolean;
        needsConfig?: boolean;
        needsConfirmation?: boolean;
        needsApproval?: boolean;
        needsClarification?: boolean;
        fileMissing?: boolean;
        reconcilePending?: boolean;
        unsupportedParam?: string;
        supportedDurations?: number[];
        supportedRatios?: string[];
        sourceImagePath?: string;
        sourceLabel?: string;
        sourceMessageId?: string | null;
        sourceMediaId?: string | null;
        candidates?: DialogueMediaCandidate[];
        message?: string;
        threads?: DialogueThread[];
      }>("saios_dialogue_try_video", {
        args: {
          threadId: targetThreadId,
          content: effectiveText,
          attachedImages: refsToUse.map((r) => r.path),
          attachedLabel: refsToUse.length === 1 ? refsToUse[0].label : null,
          attachedMessageId: refsToUse.length === 1 ? refsToUse[0].messageId ?? null : null,
          attachedMediaId: refsToUse.length === 1 ? refsToUse[0].mediaId ?? null : null,
          durationSecs: opts?.durationSecs ?? null,
          ratio: opts?.videoRatio ?? null,
          forceVideo: Boolean(opts?.forceVideo),
          idempotencyKey,
        },
      });
      if (videoTry?.handled) {
        if (videoTry.threads) setThreads(videoTry.threads);
        setPendingUserText("");
        setSending(false);
        if (videoTry.needsConfig) {
          setMediaPromptCard({
            kind: "video_config",
            message: videoTry.message || "还没有配置图生视频服务，请先前往系统设置配置。",
          });
          setSendPhase("idle");
          return;
        }
        if (videoTry.needsApproval) {
          setMediaPromptCard({
            kind: "video_approval",
            message: videoTry.message || "当前监督策略要求先批准后再提交视频生成。",
          });
          setSendPhase("idle");
          return;
        }
        if (videoTry.needsConfirmation) {
          setMediaPromptCard({
            kind: "video_confirm",
            message: videoTry.message || "请确认视频生成参数后提交。",
            pendingText: effectiveText,
            unsupportedParam: videoTry.unsupportedParam || "duration",
            supportedDurations: videoTry.supportedDurations,
            supportedRatios: videoTry.supportedRatios,
            sourceImagePath: videoTry.sourceImagePath,
            sourceLabel: videoTry.sourceLabel,
            sourceMessageId: videoTry.sourceMessageId,
            sourceMediaId: videoTry.sourceMediaId,
          });
          setSendPhase("idle");
          return;
        }
        if (videoTry.needsClarification) {
          setMediaPromptCard({
            kind: "clarify",
            message: videoTry.message || "请先选择要生成视频的图片。",
            pendingText: effectiveText,
            pendingVideo: true,
            fileMissing: videoTry.fileMissing,
            candidates: videoTry.candidates ?? [],
          });
          setSendPhase("idle");
          return;
        }
        if (videoTry.reconcilePending) {
          setResumeNote(videoTry.message || "上次提交状态待对账，请先刷新核对，勿重复提交。");
          setSendPhase("idle");
          return;
        }
        setDraft("");
        setAttachedRefs([]);
        clearDraft(DIALOGUE_DRAFT_PREFIX + targetThreadId);
        if (pendingSendRef.current) pendingSendRef.current = { ...pendingSendRef.current, accepted: true };
        setSendPhase("completed");
        return;
      }

      // 第二步：尝试对话原生生图 / 状态化连续追改（「画两张…」「改第二张」「再暖一点」）
      const imageTry = await saiosRpc<{
        handled: boolean;
        needsClarification?: boolean;
        fileMissing?: boolean;
        reconcilePending?: boolean;
        message?: string;
        candidates?: DialogueMediaCandidate[];
        threads?: DialogueThread[];
      }>("saios_dialogue_try_image", {
        args: {
          threadId: targetThreadId,
          content: effectiveText,
          attachedImages: refsToUse.map((r) => r.path),
          attachedLabel: refsToUse.length === 1 ? refsToUse[0].label : null,
          attachedMessageId: refsToUse.length === 1 ? refsToUse[0].messageId ?? null : null,
          attachedMediaId: refsToUse.length === 1 ? refsToUse[0].mediaId ?? null : null,
          ratio: imgRatio || null,
          count: imgCount ? Number(imgCount) : null,
          longEdge: 1024,
          idempotencyKey,
        },
      });
      if (imageTry?.handled) {
        if (imageTry.threads) setThreads(imageTry.threads);
        setPendingUserText("");
        setSending(false);
        if (imageTry.needsClarification) {
          setMediaPromptCard({
            kind: "clarify",
            message: imageTry.message || "请先点选要修改的图片。",
            pendingText: effectiveText,
            pendingVideo: false,
            fileMissing: imageTry.fileMissing,
            candidates: imageTry.candidates ?? [],
          });
          setSendPhase("idle");
          return;
        }
        if (imageTry.reconcilePending) {
          setResumeNote(imageTry.message || "上次提交状态待对账，已拦截重复下单。");
          setSendPhase("idle");
          return;
        }
        setDraft("");
        setAttachedRefs([]);
        clearDraft(DIALOGUE_DRAFT_PREFIX + targetThreadId);
        if (pendingSendRef.current) pendingSendRef.current = { ...pendingSendRef.current, accepted: true };
        setSendPhase("completed");
        return;
      }

      // 第三步：无附带参考图时，尝试对话优先小说引擎（开书 / 追改 / 去 AI 味 / 3 走向 / 转漫剧剧本 / 拆书）
      if (refsToUse.length === 0) {
        const novelTry = await saiosRpc<{
          handled: boolean;
          threads?: DialogueThread[];
        }>("saios_dialogue_try_novel", {
          args: {
            threadId: targetThreadId,
            content: effectiveText,
            model: selectedModel || null,
            forceNovel: false,
          },
        });
        if (novelTry?.handled) {
          if (novelTry.threads) setThreads(novelTry.threads);
          setPendingUserText("");
          setSending(false);
          setDraft("");
          clearDraft(DIALOGUE_DRAFT_PREFIX + targetThreadId);
          if (pendingSendRef.current) pendingSendRef.current = { ...pendingSendRef.current, accepted: true };
          setSendPhase("completed");
          return;
        }
      }

      const startRes = await saiosRpc<{
        idempotentHit?: boolean;
        streamId?: string;
        runId?: string;
        messageId?: string;
        threads: DialogueThread[];
      }>("saios_dialogue_stream_start", {
        threadId: targetThreadId,
        content: effectiveText,
        model: selectedModel,
        ...(selectedSkill ? { skillId: selectedSkill } : { clearSkill: true }),
        useKnowledge,
        projectId: selectedProjectId || null,
        workKey: selectedWorkKey || null,
        idempotencyKey,
      });
      setThreads(startRes.threads);
      setPendingUserText("");
      // 后端已接收（或命中幂等回执）才清草稿：request 前就清会把原文弄丢。
      setDraft("");
      clearDraft(DIALOGUE_DRAFT_PREFIX + targetThreadId);
      if (pendingSendRef.current) pendingSendRef.current = { ...pendingSendRef.current, accepted: true };

      if (startRes.idempotentHit || !startRes.streamId || !startRes.runId || !startRes.messageId) {
        setSendPhase("completed");
        await loadContextAndSidebar(targetThreadId, selectedProjectId);
        setSending(false);
        return;
      }

      attachStream({
        threadId: targetThreadId,
        streamId: startRes.streamId,
        runId: startRes.runId,
        messageId: startRes.messageId,
      });
    } catch (e) {
      const failure = classifySendError({
        message: e instanceof Error ? e.message : String(e),
        code: e instanceof SaiosRpcError ? e.code : "",
        isNetwork: !(e instanceof SaiosRpcError),
      });
      setInputFailure(failure);
      setSendPhase("failed");
      setPendingUserText("");
      setSending(false);
      setStoppingStream(false);
      // 草稿没有被清过；原文原样留在输入框，并再写一次按会话草稿。
      setDraft(text);
      writeDraft(DIALOGUE_DRAFT_PREFIX + targetThreadId, text);
      const latest = await saiosRpc<{ threads: DialogueThread[] }>("saios_dialogue_list").catch(() => null);
      if (latest?.threads) setThreads(latest.threads);
    }
  };

  /** 用户明确点「重新生成」：删掉这条没有副作用的回复，用同一段提问重跑（不新增用户消息）。 */
  const handleRegenerate = async () => {
    if (!activeThread || sending) return;
    setSending(true);
    setSendPhase("submitting");
    setInputFailure(null);
    setError("");
    setResumeNote("");
    try {
      const res = await saiosRpc<{
        streamId?: string;
        runId?: string;
        messageId?: string;
        threads: DialogueThread[];
      }>("saios_dialogue_regenerate", {
        threadId: activeThread.id,
        model: selectedModel,
        ...(selectedSkill ? { skillId: selectedSkill } : { clearSkill: true }),
        useKnowledge,
        projectId: selectedProjectId || null,
        workKey: selectedWorkKey || null,
        idempotencyKey: `regen-${activeThread.id}-${Date.now()}`,
      });
      setThreads(res.threads);
      if (!res.streamId || !res.runId || !res.messageId) {
        setSending(false);
        setSendPhase("completed");
        return;
      }
      attachStream({
        threadId: activeThread.id,
        streamId: res.streamId,
        runId: res.runId,
        messageId: res.messageId,
      });
    } catch (e) {
      setSending(false);
      setSendPhase("failed");
      setInputFailure(
        classifySendError({
          message: e instanceof Error ? e.message : String(e),
          code: e instanceof SaiosRpcError ? e.code : "",
          isNetwork: !(e instanceof SaiosRpcError),
        }),
      );
    }
  };

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const copyText = async (id: string, txt: string) => {
    try {
      await navigator.clipboard.writeText(txt);
      setCopiedId(id);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedId(""), 1400);
    } catch {
      /* ignore clipboard refusal */
    }
  };

  const dshOnline = Boolean(metrics?.dsh.magpieOnline);
  const selectedProjectName = ctxOverview?.projects.find((project) => project.projectId === selectedProjectId)?.name;
  const stopUi = stopUiText(stopCapability, sendPhase);
  // 最后一条只有用户消息、且当前没有在发送：说明上一条提问没留下回复（进程退出/连接中断）。
  const lastMessage = activeThread?.messages[activeThread.messages.length - 1];
  // 任务型会话的中间态由任务卡承载，不能因为「最后一条是用户」就误报没有回复。
  const threadTaskRun = activeThread
    ? runs.find((run) => run.threadId === activeThread.id && run.task)
    : undefined;
  const taskStillActionable = Boolean(
    threadTaskRun?.task &&
      ["running", "interrupted", "awaiting_confirmation", "needs_attention"].includes(threadTaskRun.task.status),
  );
  const danglingUserMessage =
    lastMessage && lastMessage.role === "user" && !sending && !taskStillActionable
      ? lastMessage.content
      : "";
  // 真实状态文案：请求已发出 / 后端已接收 / 生成中 / 已请求停止 / 后端已停止。
  const liveStatusLabel =
    sendPhase === "submitting"
      ? "已发出，等待后端接收"
      : sendPhase === "stopping"
        ? "已请求后端停止"
        : sendPhase === "streaming"
          ? "后端已接收，正在生成"
          : "正在请求";

  return (
    <div className="saios-dialogue-page">
      <ReferenceSidebar
        threads={threads}
        activeThreadId={activeThread?.id}
        loading={loading}
        selectedModel={selectedModel}
        online={dshOnline}
        busy={sending}
        isThreadBusy={(threadId) =>
          (sending && activeThread?.id === threadId) ||
          runs.some((run) => run.threadId === threadId && run.task?.status === "running")
        }
        getPreviewPath={threadPreviewPath}
        formatTime={formatUnixTime}
        assetUrl={saiosAssetUrl}
        onSelectThread={(threadId) => {
          setSelectedThreadId(threadId);
          const selectedThread = threads.find((thread) => thread.id === threadId);
          if (selectedThread?.model) setSelectedModel(selectedThread.model);
        }}
        onNewThread={handleNewThread}
        onDeleteThread={(threadId) => void handleDeleteThread(threadId)}
        onOpenWorks={onOpenWorks}
        onOpenInspiration={() => setInspirationOpen(true)}
        onOpenSettings={() => onNavigate?.("settings")}
      />

      <div className="yuncai-dialogue-main">

      {error && (
        <div role="alert" className="yuncai-page-alert">
          <span>⚠ {error}</span>
          <div className="yuncai-page-alert-actions">
            {errorCode === "SKILL_UNAVAILABLE" && (
              <button
                type="button"
                onClick={() => {
                  setSelectedSkill("");
                  setError("");
                  setErrorCode("");
                }}
                className="saios-btn-primary is-sm"
                style={{ height: 24, fontSize: 11 }}
              >
                清除失效技能
              </button>
            )}
            {errorCode === "THREAD_NOT_FOUND" && (
              <button
                type="button"
                onClick={() => {
                  setError("");
                  setErrorCode("");
                  void loadAll();
                }}
                className="saios-btn-primary is-sm"
                style={{ height: 24, fontSize: 11 }}
              >
                重新加载会话
              </button>
            )}
            {draft.trim() && errorCode !== "THREAD_NOT_FOUND" && (
              <button
                type="button"
                disabled={sending}
                onClick={() => void handleSend()}
                className="saios-btn-primary is-sm"
                style={{ height: 24, fontSize: 11 }}
              >
                重试发送
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setError("");
                setErrorCode("");
              }}
              className="saios-btn-ghost is-sm"
              style={{ height: 24, fontSize: 11 }}
            >
              关闭
            </button>
          </div>
        </div>
      )}

      <div
        className={`saios-cols-3 saios-dialogue-shell ${showRightPanel ? "has-right-panel" : ""}`}
      >
        {/* 中栏：主对话窗口 */}
        <section
          className="saios-panel yuncai-chat-surface"
          style={{
            justifyContent: "space-between",
            minWidth: 0,
            position: "relative",
          }}
        >
          <div
            className="saios-panel-head"
            style={{ paddingBottom: 10, borderBottom: "1px solid var(--saios-line)" }}
          >
            <div className="yuncai-dialogue-heading">
              <div className="yuncai-dialogue-title-row">
                <div className="yuncai-dialogue-title-block">
                  {renaming && activeThread ? (
                    <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <input
                        value={renameText}
                        onChange={(e) => setRenameText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && renameText.trim()) {
                            void saiosRpc<{ threads: DialogueThread[] }>("saios_dialogue_rename", { id: activeThread.id, title: renameText.trim() })
                              .then((res) => { setThreads(res.threads); setRenaming(false); });
                          } else if (e.key === "Escape") {
                            setRenaming(false);
                          }
                        }}
                        className="saios-input"
                        style={{ height: 30, fontSize: 18, width: 260 }}
                      />
                      <button
                        type="button"
                        onClick={() =>
                          renameText.trim() &&
                          void saiosRpc<{ threads: DialogueThread[] }>("saios_dialogue_rename", { id: activeThread.id, title: renameText.trim() })
                            .then((res) => { setThreads(res.threads); setRenaming(false); })
                        }
                        className="saios-btn-primary is-sm"
                        style={{ height: 30 }}
                      >
                        确定
                      </button>
                    </div>
                  ) : (
                    <h1 className="yuncai-dialogue-title">
                      {activeThread?.title ?? "新对话"}
                    </h1>
                  )}
                  <div className="yuncai-chat-subtitle">
                    <span>{selectedProjectName || "通用创作"}</span>
                    {selectedWorkKey && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{ctxOverview?.scopedWorks.find((work) => work.workKey === selectedWorkKey)?.title || "当前作品"}</span>
                      </>
                    )}
                    {!selectedProjectId && <span className="yuncai-unbound-context">未绑定项目</span>}
                  </div>
                </div>
              </div>
            </div>
            <div className="yuncai-dialogue-head-actions">
              <span className={`yuncai-ready-indicator ${sending ? "is-busy" : dshOnline ? "is-ready" : "is-offline"}`}>
                <span aria-hidden="true" />
                {sending ? "处理中" : dshOnline ? "READY" : "未连接"}
              </span>
              <div className="yuncai-update-anchor">
                <button
                  type="button"
                  className={`yuncai-update-trigger ${updateStatus?.hasUpdate ? "is-available" : ""}`}
                  aria-expanded={updatePanelOpen}
                  aria-label={updateStatus?.hasUpdate ? "发现本机新版本" : "检查更新"}
                  title={updateStatus?.hasUpdate ? "发现本机新版本" : "检查云章更新"}
                  onClick={() => {
                    setUpdatePanelOpen((open) => !open);
                    if (!updatePanelOpen) onCheckUpdate?.();
                  }}
                >
                  {updateStatus?.hasUpdate ? <Download size={14} /> : <RefreshCw size={14} className={checkingUpdate ? "is-spinning" : ""} />}
                </button>
                {updatePanelOpen && (
                  <div className="yuncai-update-popover" role="dialog" aria-label="版本更新">
                    <div className="yuncai-update-popover-head">
                      <strong>{updateStatus?.hasUpdate ? "发现本机新版本" : "版本更新检查"}</strong>
                      <button type="button" aria-label="关闭更新详情" onClick={() => setUpdatePanelOpen(false)}><X size={14} /></button>
                    </div>
                    <p>{updateStatus?.reason || (checkingUpdate ? "正在检查本机安装包…" : "尚未获取更新状态。")}</p>
                    {updateStatus?.installerName && (
                      <div className="yuncai-update-meta">
                        <span>{updateStatus.installerName}</span>
                        {updateStatus.installerSizeBytes ? <span>{(updateStatus.installerSizeBytes / (1024 * 1024)).toFixed(1)} MB</span> : null}
                        {updateStatus.installerSha256Short ? <code>SHA {updateStatus.installerSha256Short}</code> : null}
                      </div>
                    )}
                    {updateError && <div className="yuncai-update-error">{updateError}</div>}
                    <div className="yuncai-update-actions">
                      <button type="button" className="yuncai-update-check" onClick={() => onCheckUpdate?.()} disabled={checkingUpdate}>
                        <RefreshCw size={12} className={checkingUpdate ? "is-spinning" : ""} />
                        {checkingUpdate ? "检查中…" : "重新检查"}
                      </button>
                      {updateStatus?.hasUpdate && updateStatus.canAutoApply && (
                        <button type="button" className="yuncai-update-apply" onClick={() => onApplyUpdate?.()} disabled={applyingUpdate}>
                          <Download size={13} /> {applyingUpdate ? "正在准备更新…" : "立即更新并重启"}
                        </button>
                      )}
                      {updateStatus?.installerPath && !updateStatus.canAutoApply && onOpenInstaller && (
                        <button type="button" className="yuncai-update-check" onClick={onOpenInstaller}>打开安装包位置 <ArrowRight size={12} /></button>
                      )}
                    </div>
                  </div>
                )}
              </div>
              {activeThread && (
                <details className="yuncai-header-menu">
                  <summary aria-label="会话更多操作" title="会话更多操作">
                    <MoreHorizontal size={17} />
                  </summary>
                  <div className="yuncai-header-menu-items">
                    <button
                      type="button"
                      onClick={() => { setRenameText(activeThread.title); setRenaming((v) => !v); }}
                    >
                      <Pencil size={14} /> 重命名对话
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const md = `# ${activeThread.title}\n\n${activeThread.messages.map((m) => `### ${m.role === "user" ? "用户" : "助手"} (${m.model})\n\n${m.content}`).join("\n\n---\n\n")}`;
                        downloadTextFile(`${activeThread.title}.md`, md, "text/markdown;charset=utf-8");
                      }}
                    >
                      <Download size={14} /> 导出对话
                    </button>
                  </div>
                </details>
              )}
              <button
                type="button"
                aria-label="刷新"
                onClick={() => void loadAll()}
                className="saios-btn-ghost is-icon"
              >
                <RefreshCw size={14} />
              </button>
              <button
                type="button"
                aria-label={showRightPanel ? "收起创作信息" : "打开创作信息"}
                aria-pressed={showRightPanel}
                title={showRightPanel ? "收起创作信息" : "创作信息"}
                onClick={() => setShowRightPanel((value) => !value)}
                className={`saios-btn-ghost is-icon ${showRightPanel ? "is-active" : ""}`}
              >
                <PanelRight size={14} />
              </button>
            </div>
          </div>

          <div
            ref={messagesBoxRef}
            className="yuncai-message-stream"
            onScroll={(e) => {
              const el = e.currentTarget;
              const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
              isAtBottomRef.current = atBottom;
              setIsAtBottom(atBottom);
            }}
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 14,
              overflowY: "auto",
              flex: 1,
              minHeight: 0,
              paddingRight: 6,
            }}
          >
            {!loading && (activeThread?.messages.length ?? 0) === 0 && !sending && (
              <div className="yuncai-empty-state">
                <span className="yuncai-empty-kicker">云章 · 创作对话</span>
                <h2>把脑海里的想法，慢慢变成作品。</h2>
                <p>直接描述你想写、想画或想修改的内容，也可以先加一张参考图。</p>
                <div className="yuncai-empty-actions">
                  <button type="button" onClick={() => setInspirationOpen(true)}>
                    <Leaf size={17} /> 从灵感开始
                  </button>
                  <button type="button" onClick={() => composerFileRef.current?.click()} disabled={uploadingRef}>
                    <ImagePlus size={17} /> {uploadingRef ? "正在添加…" : "添加参考图"}
                  </button>
                </div>
              </div>
            )}
            {(activeThread?.messages ?? []).map((msg) => (
              <div key={msg.id} className={`saios-chat-msg ${msg.role === "user" ? "is-user" : ""}`}>
                {msg.role !== "user" && <span className="yuncai-assistant-seal" aria-hidden="true">章</span>}
                <div className="saios-chat-bubble" style={{ maxWidth: "min(760px, 90%)", minWidth: 0 }}>
                  {msg.reasoning && (
                    <details className="yuncai-reasoning" style={{ marginBottom: 8, fontSize: 11.5, color: "#9eb6e6" }}>
                      <summary style={{ cursor: "pointer" }}>查看思考过程 ({msg.reasoning.length} 字)</summary>
                      <div className="yuncai-reasoning-content" style={{ whiteSpace: "pre-wrap", marginTop: 6, padding: 8, background: "rgb(4 10 24 / 65%)", borderRadius: 7 }}>
                        {msg.reasoning}
                      </div>
                    </details>
                  )}
                  {msg.role === "user" ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      {Array.isArray(msg.attachedImages) && msg.attachedImages.length > 0 && (
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                          {msg.attachedImages.map((imgPath, i) => (
                            <img
                              key={`${msg.id}-att-${i}`}
                              src={saiosAssetUrl(imgPath)}
                              alt={`引用图 ${i + 1}`}
                              style={{
                                width: 64,
                                height: 64,
                                borderRadius: 8,
                                objectFit: "cover",
                                border: "1px solid rgba(255,255,255,0.28)",
                              }}
                            />
                          ))}
                        </div>
                      )}
                      <div style={{ whiteSpace: "pre-wrap", lineHeight: 1.65 }}>{msg.content}</div>
                    </div>
                  ) : (
                    <DialogueMarkdown content={msg.content} />
                  )}
                  {!MINIMAL_CHAT && msg.role !== "user" && (
                    <DialogueMessageExtras
                      msg={msg}
                      threadId={activeThread?.id}
                      activeTargetMediaId={activeThread?.activeEditTarget?.mediaId}
                      busyTicketId={busyTicketId}
                      task={runs.find((run) => run.runId === msg.runId)?.task ?? null}
                      taskBusy={busyRunId === (msg.runId ?? "")}
                      onQuoteMedia={(item, msgId) => handleQuoteMedia(item, msgId)}
                      onGenerateVideoFromImage={(item, msgId) => handleGenerateVideoFromImage(item, msgId)}
                      onPreviewMedia={(item) => {
                        if (item.filePath && item.kind !== "video") {
                          setLightboxMedia({
                            url: saiosAssetUrl(item.filePath),
                            label: `#${item.index} ${item.prompt.slice(0, 32)}`,
                            item,
                          });
                        }
                      }}
                      onRetryMedia={(item) => void handleRetryMedia(item)}
                      onRetryVideoDownload={(item) => void handleRetryVideoDownload(item)}
                      onReconcileMedia={() => void syncThreadMedia(activeThread?.id)}
                      onCancelMedia={(item) => void handleCancelMedia(item)}
                      novelBusy={novelBusy || sending}
                      onCommitNovelAction={(payload) => void handleCommitNovelAction(payload)}
                      onQuickNovelFollowup={(prompt) => void handleSend(prompt)}
                      onGenerateShotImage={(imagePrompt) => void handleSend(imagePrompt)}
                      onCreateBookFromTemplate={(tplId, title, premise) =>
                        void handleCreateBookFromTemplate(tplId, title, premise)
                      }
                      onTaskResume={() => {
                        if (msg.runId) void handleTaskResume(msg.runId);
                      }}
                      onTaskCancel={() => {
                        if (msg.runId) void handleTaskCancel(msg.runId);
                      }}
                      onTaskSave={() => {
                        if (msg.pendingApproval) void handleResolveApproval(msg.pendingApproval, true);
                      }}
                      onOpenTaskWork={() => {
                        const task = runs.find((run) => run.runId === msg.runId)?.task;
                        if (task) handleTaskOpen(task);
                      }}
                      onResolveApproval={(ticket, approved) => void handleResolveApproval(ticket, approved)}
                      onAdoptArtifact={(messageId, adopted) => void handleAdoptArtifact(messageId, adopted)}
                      onPickProject={() => {
                        setShowRightPanel(true);
                        setSidebarTab("context");
                        setContextExpanded(true);
                        window.setTimeout(() => {
                          const selector = contextDetailsRef.current?.querySelector<HTMLSelectElement>(
                            'select[aria-label="选择本会话的创作项目"]',
                          );
                          selector?.scrollIntoView({ block: "center", behavior: "smooth" });
                          selector?.focus();
                        }, 0);
                        setResumeNote("先在创作控制台绑定项目，再发送同一句话。");
                      }}
                    />
                  )}
                  {!MINIMAL_CHAT && msg.role !== "user" && (
                    <div
                      className="yuncai-message-actions"
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        marginTop: 8,
                        paddingTop: 6,
                        borderTop: "1px solid rgb(92 135 209 / 16%)",
                        fontSize: 10.5,
                        color: "var(--saios-muted)",
                        flexWrap: "wrap",
                      }}
                    >
                      <details style={{ fontSize: 10.5 }}>
                        <summary style={{ cursor: "pointer", color: "var(--saios-muted)" }}>
                          运行详情
                        </summary>
                        <div style={{ marginTop: 3 }}>
                          模型: {msg.model}
                          {msg.latencyMs > 0 ? ` · 耗时 ${msg.latencyMs}ms` : ""}
                          {msg.totalTokens > 0 ? ` · ${msg.totalTokens} tokens` : ""}
                        </div>
                      </details>
                      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                        {canRegenerate(msg) && msg.id === activeThread?.messages[activeThread.messages.length - 1]?.id && (
                          <button
                            type="button"
                            aria-label="重新生成这条回复"
                            title="删掉这条纯文本回复并用同一段提问重跑；不会新增一条用户消息"
                            disabled={sending}
                            onClick={() => void handleRegenerate()}
                            className="saios-btn-ghost is-sm"
                            style={{ height: 24, fontSize: 10.5 }}
                          >
                            <RefreshCw size={11} /> 重新生成
                          </button>
                        )}
                        <button
                          type="button"
                          aria-label="复制回复原文"
                          onClick={() => void copyText(msg.id, msg.content)}
                          className="saios-btn-ghost is-sm"
                          style={{ height: 24, fontSize: 10.5 }}
                        >
                          {copiedId === msg.id ? <Check size={11} /> : <Copy size={11} />}
                          {copiedId === msg.id ? "已复制" : "复制"}
                        </button>
                        {msg.content.trim().length > 0 && (
                          <details style={{ position: "relative" }}>
                            <summary
                              aria-label="更多创作操作"
                              style={{ cursor: "pointer", fontSize: 10.5, listStyle: "none", padding: "2px 6px" }}
                              className="saios-btn-ghost is-sm"
                            >
                              继续创作 ▾
                            </summary>
                            <div
                              style={{
                                display: "flex",
                                gap: 5,
                                marginTop: 4,
                                flexWrap: "wrap",
                              }}
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  navigateWithContext("image", {
                                    prompt: msg.content.slice(0, 180),
                                    projectId: selectedProjectId || undefined,
                                  });
                                }}
                                className="saios-btn-ghost is-sm"
                                style={{ height: 24, fontSize: 10.5 }}
                              >
                                送入生图
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  navigateWithContext("comic", {
                                    storyIdea: msg.content.slice(0, 300),
                                    projectId: selectedProjectId || undefined,
                                  });
                                }}
                                className="saios-btn-ghost is-sm"
                                style={{ height: 24, fontSize: 10.5 }}
                              >
                                拆漫画分镜
                              </button>
                            </div>
                          </details>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            ))}
            {sending && pendingUserText && (
              <div className="saios-chat-msg is-user">
                <div className="saios-chat-bubble" style={{ maxWidth: "min(760px, 90%)" }}>
                  <div style={{ whiteSpace: "pre-wrap", lineHeight: 1.65 }}>{pendingUserText}</div>
                </div>
              </div>
            )}
            {sending && (
              <div className="saios-chat-msg" aria-live="polite">
                <span className="yuncai-assistant-seal" aria-hidden="true">章</span>
                <div className="saios-chat-bubble" style={{ maxWidth: "min(760px, 90%)", minWidth: 0 }}>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                      marginBottom: streamView?.content ? 8 : 0,
                      color: "var(--saios-cyan)",
                      fontSize: 12,
                    }}
                  >
                    <span>
                      <Sparkles size={13} style={{ display: "inline", marginRight: 6 }} />
                      {liveStatusLabel}
                      {streamView?.stage ? ` · ${streamView.stage}` : ""}
                      {elapsedSec > 0 ? `（${elapsedSec}s）` : "…"}
                    </span>
                    {streamView && (
                      <button
                        type="button"
                        aria-label={stopUi.button}
                        title={stopUi.hint}
                        disabled={stoppingStream}
                        onClick={() => void handleStopStream()}
                        className="saios-btn-ghost is-sm"
                        style={{ height: 24, fontSize: 11, color: "#fda4af" }}
                      >
                        <Square size={10} /> {stopUi.button}
                      </button>
                    )}
                  </div>
                  {streamView?.reasoning && (
                    <details style={{ marginBottom: 8, fontSize: 11.5, color: "#9eb6e6" }}>
                      <summary style={{ cursor: "pointer" }}>思考中 ({streamView.reasoning.length} 字)</summary>
                      <div style={{ whiteSpace: "pre-wrap", marginTop: 6, padding: 8, background: "rgb(4 10 24 / 65%)", borderRadius: 7 }}>
                        {streamView.reasoning}
                      </div>
                    </details>
                  )}
                  {streamView?.content && (
                    <DialogueMarkdown content={streamView.content} isStreaming />
                  )}
                </div>
              </div>
            )}
            {danglingUserMessage && (
              <div
                aria-label="上一条提问未留下回复"
                className="saios-subcard"
                style={{
                  borderColor: "rgb(251 191 36 / 40%)",
                  background: "rgb(56 34 10 / 35%)",
                  color: "#fde68a",
                  fontSize: 11.5,
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                }}
              >
                <strong>上一条提问没有留下回复</strong>
                <span>
                  可能是后端在生成中退出或连接中断。已保存的会话内容仍然在；刷新可核对后端实际保存的状态。
                </span>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    onClick={() => {
                      void loadAll();
                      void loadContextAndSidebar(activeThread?.id, selectedProjectId);
                    }}
                    className="saios-btn-primary is-sm"
                    style={{ height: 24, fontSize: 11 }}
                  >
                    <RefreshCw size={11} /> 刷新会话
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDraft(danglingUserMessage);
                      setInputFailure(null);
                    }}
                    className="saios-btn-ghost is-sm"
                    style={{ height: 24, fontSize: 11 }}
                  >
                    把这条提问放回输入框
                  </button>
                </div>
              </div>
            )}
            <div ref={chatEndRef} />
          </div>

          {!isAtBottom && (activeThread?.messages.length ?? 0) > 0 && (
            <button
              type="button"
              aria-label="回到底部最新消息"
              onClick={() => scrollToBottom(false)}
              className="saios-btn-primary is-sm"
              style={{
                position: "absolute",
                right: 22,
                bottom: 108,
                zIndex: 10,
                boxShadow: "0 4px 14px rgb(0 0 0 / 45%)",
              }}
            >
              <ArrowDown size={12} /> 回到最新
            </button>
          )}

          <div className="yuncai-composer-area" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {!MINIMAL_CHAT && (activeThread?.messages?.length ?? 0) <= 1 && !sending && (
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", padding: "2px 0" }}>
                {[
                  "画两张雨天书店的海报",
                  "画一张 3:4 奶油手绘风格的小红书干货封面",
                  "帮我把今天的工作复盘改写成公众号和小红书文案",
                ].map((sample) => (
                  <button
                    key={sample}
                    type="button"
                    className="saios-btn-ghost is-sm"
                    style={{ height: 26, fontSize: 11 }}
                    onClick={() => {
                      setDraft(sample);
                      composerInputRef.current?.focus();
                    }}
                  >
                    <Sparkles size={11} /> {sample}
                  </button>
                ))}
              </div>
            )}

            {mediaPromptCard && (
              <div
                className="yuncai-media-prompt"
                role="region"
                aria-label="需要选择或确认"
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                  padding: "9px 11px",
                  borderRadius: 10,
                  border: "1px solid rgb(251 191 36 / 45%)",
                  background: "rgb(48 31 10 / 48%)",
                  color: "#fef3c7",
                  fontSize: 12,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <span style={{ fontWeight: 600 }}>{mediaPromptCard.message}</span>
                  <button
                    type="button"
                    aria-label="关闭提示"
                    className="saios-btn-ghost is-icon"
                    style={{ width: 22, height: 22 }}
                    onClick={() => setMediaPromptCard(null)}
                  >
                    <X size={12} />
                  </button>
                </div>

                {mediaPromptCard.kind === "clarify" && mediaPromptCard.candidates.length > 0 && (
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    {mediaPromptCard.candidates
                      .filter((c) => c.status === "done" && c.filePath && !c.fileMissing)
                      .map((cand) => (
                        <button
                          key={`${cand.messageId}-${cand.mediaId}`}
                          type="button"
                          onClick={() => {
                            if (!cand.filePath) return;
                            void handleSelectActiveTarget(cand.messageId, cand.mediaId);
                            const refObj = {
                              path: cand.filePath,
                              label: cand.label,
                              messageId: cand.messageId,
                              mediaId: cand.mediaId,
                            };
                            setMediaPromptCard(null);
                            void handleSend(mediaPromptCard.pendingText, {
                              forceVideo: Boolean(mediaPromptCard.pendingVideo),
                              overrideRefs: [refObj],
                            });
                          }}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 6,
                            padding: "4px 8px 4px 4px",
                            borderRadius: 8,
                            border: "1px solid rgb(56 189 248 / 45%)",
                            background: "rgb(7 18 42 / 86%)",
                            color: "#e0f2fe",
                            fontSize: 11.5,
                            cursor: "pointer",
                          }}
                        >
                          {cand.filePath && (
                            <img
                              src={saiosAssetUrl(cand.filePath)}
                              alt={cand.label}
                              style={{ width: 32, height: 32, borderRadius: 5, objectFit: "cover" }}
                            />
                          )}
                          <span>选用 {cand.label}</span>
                        </button>
                      ))}
                  </div>
                )}

                {mediaPromptCard.kind === "video_confirm" && (
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {(mediaPromptCard.supportedDurations ?? []).map((sec) => (
                      <button
                        key={sec}
                        type="button"
                        className="saios-btn-primary is-sm"
                        style={{ height: 26, fontSize: 11.5 }}
                        onClick={() => {
                          const card = mediaPromptCard;
                          setMediaPromptCard(null);
                          void handleSend(card.pendingText, {
                            durationSecs: sec,
                            forceVideo: true,
                            overrideRefs: card.sourceImagePath
                              ? [
                                  {
                                    path: card.sourceImagePath,
                                    label: card.sourceLabel || "所选图片",
                                    messageId: card.sourceMessageId ?? undefined,
                                    mediaId: card.sourceMediaId ?? undefined,
                                  },
                                ]
                              : undefined,
                          });
                        }}
                      >
                        按 {sec} 秒确认生成
                      </button>
                    ))}
                    {(mediaPromptCard.supportedRatios ?? []).map((r) => (
                      <button
                        key={r}
                        type="button"
                        className="saios-btn-primary is-sm"
                        style={{ height: 26, fontSize: 11.5 }}
                        onClick={() => {
                          const card = mediaPromptCard;
                          setMediaPromptCard(null);
                          void handleSend(card.pendingText, {
                            videoRatio: r,
                            forceVideo: true,
                            overrideRefs: card.sourceImagePath
                              ? [
                                  {
                                    path: card.sourceImagePath,
                                    label: card.sourceLabel || "所选图片",
                                    messageId: card.sourceMessageId ?? undefined,
                                    mediaId: card.sourceMediaId ?? undefined,
                                  },
                                ]
                              : undefined,
                          });
                        }}
                      >
                        改为 {r} 确认生成
                      </button>
                    ))}
                    <button
                      type="button"
                      className="saios-btn-ghost is-sm"
                      style={{ height: 26, fontSize: 11.5 }}
                      onClick={() => setMediaPromptCard(null)}
                    >
                      取消
                    </button>
                  </div>
                )}

                {mediaPromptCard.kind === "video_config" && (
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="saios-btn-primary is-sm"
                      style={{ height: 26, fontSize: 11.5 }}
                      onClick={() => navigateSaios("settings")}
                    >
                      前往系统设置配置视频服务
                    </button>
                  </div>
                )}

                {mediaPromptCard.kind === "video_approval" && (
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="saios-btn-primary is-sm"
                      style={{ height: 26, fontSize: 11.5 }}
                      onClick={() => navigateSaios("operator")}
                    >
                      前往审批/运维中心查看
                    </button>
                  </div>
                )}
              </div>
            )}

            {activeThread?.activeNovelTarget && (
              <div
                aria-label="当前正在创作的小说"
                className="yuncai-active-target"
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  flexWrap: "wrap",
                  padding: "5px 9px",
                  borderRadius: 9,
                  background: "rgb(16 185 129 / 14%)",
                  border: "1px solid rgb(52 211 153 / 36%)",
                  fontSize: 11.5,
                  color: "#d1fae5",
                }}
              >
                <BookOpen size={13} color="#34d399" />
                <span>
                  正在创作：<strong>《{activeThread.activeNovelTarget.bookTitle}》</strong> ·{" "}
                  {activeThread.activeNovelTarget.chapterTitle}
                </span>
                <span style={{ fontSize: 11, color: "#6ee7b7" }}>
                  可直说「把主角对白写狠一点」「这一章去 AI 味」「给三个后续走向」「改成漫剧剧本」
                </span>
                <div style={{ display: "flex", gap: 5, marginLeft: "auto" }}>
                  <button
                    type="button"
                    onClick={() =>
                      navigateWithContext("novel", {
                        bookId: activeThread.activeNovelTarget?.bookId,
                        chapterId: activeThread.activeNovelTarget?.chapterId,
                        returnThreadId: activeThread.id,
                      })
                    }
                    className="saios-btn-ghost is-sm"
                    style={{ height: 22, padding: "0 7px", fontSize: 10.5 }}
                  >
                    打开小说编辑器
                  </button>
                  <button
                    type="button"
                    aria-label="清除当前小说目标"
                    onClick={() => void handleSelectActiveNovel(null, null)}
                    className="saios-btn-ghost is-sm"
                    style={{ height: 22, padding: "0 7px", fontSize: 10.5 }}
                  >
                    <X size={11} /> 清除
                  </button>
                </div>
              </div>
            )}

            {attachedRefs.length === 0 && activeThread?.activeEditTarget && (
              <div
                aria-label="当前正在修改的目标"
                className="yuncai-active-target"
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  flexWrap: "wrap",
                  padding: "5px 9px",
                  borderRadius: 9,
                  background: "rgb(14 116 144 / 16%)",
                  border: "1px solid rgb(56 189 248 / 34%)",
                  fontSize: 11.5,
                  color: "#e0f2fe",
                }}
              >
                {activeThread.activeEditTarget.filePath &&
                  activeThread.activeEditTarget.kind === "image" && (
                    <img
                      src={saiosAssetUrl(activeThread.activeEditTarget.filePath)}
                      alt={activeThread.activeEditTarget.label}
                      style={{ width: 28, height: 28, borderRadius: 5, objectFit: "cover" }}
                    />
                  )}
                <span>
                  正在修改：<strong>{activeThread.activeEditTarget.label}</strong>
                </span>
                <span style={{ fontSize: 11, color: "#7dd3fc" }}>
                  {activeThread.activeEditTarget.kind === "video"
                    ? "直接说「镜头再慢一点」「换成拉远镜头」即可继续迭代"
                    : "直接说「再暖一点」「文字小一点」或「把这张做成 5 秒视频」"}
                </span>
                <button
                  type="button"
                  aria-label="清除当前修改目标"
                  onClick={() => void handleSelectActiveTarget(null, null)}
                  className="saios-btn-ghost is-sm"
                  style={{ height: 22, padding: "0 7px", fontSize: 10.5, marginLeft: "auto" }}
                >
                  <X size={11} /> 清除引用
                </button>
              </div>
            )}

            {attachedRefs.length > 0 && (
              <div
                aria-label="已引用的图片"
                className="yuncai-active-target"
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  flexWrap: "wrap",
                  padding: "6px 8px",
                  borderRadius: 9,
                  background: "rgb(14 116 144 / 22%)",
                  border: "1px solid rgb(56 189 248 / 40%)",
                }}
              >
                {attachedRefs.map((refItem) => (
                  <div
                    key={refItem.path}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                      padding: "3px 6px 3px 3px",
                      borderRadius: 7,
                      background: "rgb(6 15 37 / 85%)",
                      border: "1px solid rgb(125 211 252 / 35%)",
                      fontSize: 11,
                      color: "#e0f2fe",
                    }}
                  >
                    <img
                      src={saiosAssetUrl(refItem.path)}
                      alt={refItem.label}
                      style={{ width: 32, height: 32, borderRadius: 5, objectFit: "cover" }}
                    />
                    <span>引用 {refItem.label}</span>
                    <button
                      type="button"
                      aria-label={`移除引用 ${refItem.label}`}
                      onClick={() => setAttachedRefs((prev) => prev.filter((r) => r.path !== refItem.path))}
                      className="saios-btn-ghost is-icon"
                      style={{ width: 20, height: 20 }}
                    >
                      <X size={11} />
                    </button>
                  </div>
                ))}
                <span style={{ fontSize: 11, color: "#7dd3fc" }}>
                  输入修改要求后直接发送，原图会保留在上方
                </span>
              </div>
            )}

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragOverComposer(true);
              }}
              onDragLeave={() => setDragOverComposer(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOverComposer(false);
                if (MINIMAL_CHAT) return;
                if (e.dataTransfer.files?.length) {
                  const files = Array.from(e.dataTransfer.files);
                  const txtFile = files.find((f) => /\.(txt|md)$/i.test(f.name));
                  if (txtFile) {
                    void handleDeconstructTextFile(txtFile);
                  } else {
                    void uploadAttachedFiles(files);
                  }
                }
              }}
              className="yuncai-composer"
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 6,
                padding: "8px 10px",
                borderRadius: 11,
                border: dragOverComposer
                  ? "1px dashed #38bdf8"
                  : "1px solid var(--saios-line)",
                background: dragOverComposer ? "rgb(14 48 84 / 75%)" : "rgb(6 15 37 / 85%)",
              }}
            >
              <div style={{ display: "flex", alignItems: "flex-end", gap: 8 }}>
                <textarea
                  ref={composerInputRef}
                  aria-label="输入创作问题或指令"
                  rows={2}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onPaste={(e) => {
                    if (MINIMAL_CHAT) return;
                    const imgFiles = Array.from(e.clipboardData?.files ?? []).filter((f) =>
                      f.type.startsWith("image/"),
                    );
                    if (imgFiles.length > 0) {
                      e.preventDefault();
                      void uploadAttachedFiles(imgFiles);
                    }
                  }}
                  onCompositionStart={() => {
                    composingRef.current = true;
                  }}
                  onCompositionEnd={() => {
                    composingRef.current = false;
                  }}
                  onKeyDown={(e) => {
                    // 中文输入法选字时按 Enter 是「上屏」，不能当发送；Shift+Enter 始终换行。
                    if (!shouldSubmitOnEnter(e, composingRef.current)) return;
                    e.preventDefault();
                    void handleSend();
                  }}
                  placeholder={
                    MINIMAL_CHAT
                      ? "输入消息，Enter 发送，Shift+Enter 换行…"
                      : attachedRefs.length > 0
                        ? "说你想怎么改这张图（如：把招牌改成「旧书交换日」，或做成 5 秒视频）…"
                        : activeThread?.activeEditTarget?.kind === "video"
                          ? "继续调整这段视频（如：镜头再慢一点、换成拉远镜头）…"
                          : activeThread?.activeEditTarget
                            ? `继续修改「${activeThread.activeEditTarget.label}」（如：再暖一点、文字小一点、做成 5 秒视频）…`
                            : "直接说你要画什么、改什么或做什么短视频（可拖入图片；Enter 发送，Shift+Enter 换行）…"
                  }
                  style={{
                    flex: 1,
                    background: "transparent",
                    border: 0,
                    outline: 0,
                    color: "#fff",
                    fontSize: 13,
                    lineHeight: 1.5,
                    resize: "none",
                  }}
                />
                {sending && streamView ? (
                  <button
                    type="button"
                    aria-label={stopUi.button}
                    title={stopUi.hint}
                    disabled={stoppingStream}
                    onClick={() => void handleStopStream()}
                    className="saios-btn-ghost is-sm"
                    style={{ height: 32, color: "#fda4af" }}
                  >
                    <Square size={11} /> {stopUi.button}
                  </button>
                ) : (
                  <button
                    type="button"
                    aria-label="发送消息"
                    disabled={sending || (!draft.trim() && attachedRefs.length === 0)}
                    onClick={() => void handleSend()}
                    className="saios-btn-primary yuncai-send-button"
                    title={sending ? "正在发送" : "发送消息"}
                  >
                    <Send size={18} />
                  </button>
                )}
              </div>

              {!MINIMAL_CHAT && (<div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", paddingTop: 4, borderTop: "1px solid rgb(92 135 209 / 14%)" }}>
                <input
                  ref={composerFileRef}
                  type="file"
                  accept="image/*"
                  multiple
                  style={{ display: "none" }}
                  onChange={(e) => {
                    if (e.target.files?.length) void uploadAttachedFiles(e.target.files);
                    e.target.value = "";
                  }}
                />
                <button
                  type="button"
                  disabled={uploadingRef}
                  onClick={() => composerFileRef.current?.click()}
                  className="saios-btn-ghost is-sm"
                  style={{ height: 24, fontSize: 11 }}
                  title="上传或拖入参考图，发一句话即可改图"
                >
                  <ImagePlus size={12} /> {uploadingRef ? "上传中…" : "传参考图"}
                </button>
                <input
                  ref={composerTextFileRef}
                  type="file"
                  accept=".txt,.md,text/plain,text/markdown"
                  style={{ display: "none" }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleDeconstructTextFile(f);
                    e.target.value = "";
                  }}
                />
                <button
                  type="button"
                  disabled={novelBusy || sending}
                  onClick={() => composerTextFileRef.current?.click()}
                  className="saios-btn-ghost is-sm"
                  style={{ height: 24, fontSize: 11 }}
                  title="上传 .txt/.md 参考小说或剧本，提取可复用爆款骨架模板（不复制原文）"
                >
                  <FileText size={12} /> 拆书/拆剧本
                </button>
                <select
                  aria-label="生图比例"
                  value={imgRatio}
                  onChange={(e) => setImgRatio(e.target.value as typeof imgRatio)}
                  className="saios-select"
                  style={{ width: 92, height: 24, fontSize: 11 }}
                >
                  <option value="">比例：自动</option>
                  <option value="3:4">3:4 竖版</option>
                  <option value="1:1">1:1 方图</option>
                  <option value="16:9">16:9 横版</option>
                </select>
                <select
                  aria-label="生图张数"
                  value={imgCount}
                  onChange={(e) => setImgCount(e.target.value as typeof imgCount)}
                  className="saios-select"
                  style={{ width: 88, height: 24, fontSize: 11 }}
                >
                  <option value="">张数：自动</option>
                  <option value="1">1 张</option>
                  <option value="2">2 张</option>
                  <option value="4">4 张</option>
                </select>
                <span style={{ marginLeft: "auto", fontSize: 10.5, color: "var(--saios-muted)" }}>
                  支持「画两张…」「做成 5 秒视频」「帮我开一本…小说」「拆书」
                </span>
              </div>)}
            </div>

            {inputFailure && (
              <div
                role="alert"
                className="yuncai-input-failure"
                aria-label="发送失败提示"
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  justifyContent: "space-between",
                  gap: 10,
                  flexWrap: "wrap",
                  padding: "8px 11px",
                  borderRadius: 9,
                  border: "1px solid rgb(255 91 121 / 55%)",
                  background: "rgb(110 22 44 / 40%)",
                  color: "#ffd1dc",
                  fontSize: 11.5,
                }}
              >
                <div style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 3 }}>
                  <strong>⚠ {inputFailure.title}</strong>
                  <span style={{ color: "#fecdd3" }}>{inputFailure.detail}</span>
                  <span style={{ color: "rgb(255 205 211 / 70%)" }}>
                    {inputFailure.kind === "connect"
                      ? "下一步：确认后端已启动（桌面端看「运行状态」，Web 预览需先跑后端），再点「重试发送」。"
                      : inputFailure.kind === "rejected"
                        ? "下一步：按提示改项目/作品或刷新会话，再发送。"
                        : inputFailure.kind === "model"
                          ? "下一步：换一个可用模型，或点「重试发送」；已收到的内容不会被清掉。"
                          : "下一步：先刷新会话确认后端是否已经收到，再决定是否重试，避免重复提交。"}
                  </span>
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    onClick={() => void handleSend()}
                    disabled={sending || !draft.trim()}
                    className="saios-btn-primary is-sm"
                    style={{ height: 26, fontSize: 11 }}
                    title="用同一段原文重发；同一个请求 ID 会由后端去重"
                  >
                    重试发送
                  </button>
                  <button
                    type="button"
                    onClick={() => setInputFailure(null)}
                    className="saios-btn-ghost is-sm"
                    style={{ height: 26, fontSize: 11 }}
                  >
                    收起
                  </button>
                </div>
              </div>
            )}

            {resumeNote && (
              <div
                aria-label="流式恢复提示"
                style={{ fontSize: 11, color: "#7dd3fc", display: "flex", alignItems: "center", gap: 6 }}
              >
                <RefreshCw size={11} /> {resumeNote}
              </div>
            )}
          </div>
        </section>

        {/* 右栏：真实的运行状态、执行记录与项目记忆 */}
        {!MINIMAL_CHAT && showRightPanel && (
        <aside className="saios-panel yuncai-inspector">
          <div className="yuncai-inspector-heading">
            <div>
              <span>AGENT CONSOLE</span>
              <h2>创作控制台</h2>
            </div>
            <button
              type="button"
              aria-label="收起创作控制台"
              title="收起创作控制台"
              onClick={() => setShowRightPanel(false)}
            >
              <X size={16} />
            </button>
          </div>
          <div className="yuncai-agent-card">
            <span className={`yuncai-runtime-dot ${dshOnline ? "is-online" : ""}`} />
            <div>
              <strong>云章 · {selectedModel.split("/").pop() || "自动选择模型"}</strong>
              <span>{dshOnline ? "模型服务可用" : "模型服务未连接"} · {skills.length} 项技能可选</span>
            </div>
          </div>
          <div className="saios-panel-head yuncai-inspector-tabs">
            <div>
              {[
                { id: "context" as const, label: "沿用" },
                { id: "status" as const, label: "参数" },
                { id: "runs" as const, label: "执行" },
                { id: "memory" as const, label: "记忆" },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setSidebarTab(tab.id)}
                  className={`saios-pill ${sidebarTab === tab.id ? "is-active" : ""}`}
                  style={{ height: 24, fontSize: 11 }}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {sidebarError && (
            <div className="saios-subcard" style={{ fontSize: 11, color: "#fda4af", borderColor: "rgb(255 91 121 / 40%)" }}>
              {sidebarError}
            </div>
          )}

          {sidebarTab === "context" && (
            <div className="yuncai-inspector-context">
              <div>
                <span className="yuncai-inspector-label">当前项目</span>
                <strong>{selectedProjectName || "通用对话"}</strong>
                <p>{selectedProjectId ? "本次回答可结合此项目中的资料。" : "未绑定项目；普通问答与创作照常可用。"}</p>
              </div>
              <div>
                <span className="yuncai-inspector-label">目标作品</span>
                <strong>
                  {selectedWorkKey
                    ? ctxOverview?.scopedWorks.find((work) => work.workKey === selectedWorkKey)?.title || "已选择作品"
                    : "未指定"}
                </strong>
                <p>{selectedWorkKey ? "后续修改会围绕这个作品继续。" : "需要修改已有作品时再选择即可。"}</p>
              </div>
              <button
                type="button"
                className="yuncai-context-edit"
                onClick={() => {
                  if (!contextDetailsRef.current) return;
                  setContextExpanded(true);
                  contextDetailsRef.current.scrollIntoView({ block: "nearest", behavior: "smooth" });
                  contextDetailsRef.current.open = true;
                  contextDetailsRef.current.querySelector("summary")?.focus();
                }}
              >
                更改项目或作品
              </button>
              <details
                ref={contextDetailsRef}
                className="yuncai-context-disclosure yuncai-inspector-context-disclosure"
                open={Boolean(ctxError) || contextExpanded}
                onToggle={(event) => setContextExpanded(event.currentTarget.open)}
              >
                <summary>{selectedProjectId ? "项目与作品范围" : "绑定项目或作品"}</summary>
                <DialogueContextBar
                  status={ctxStatus}
                  error={ctxError}
                  switching={switchingCtx}
                  ctxOverview={ctxOverview}
                  selectedProjectId={selectedProjectId}
                  selectedWorkKey={selectedWorkKey}
                  useKnowledge={useKnowledge}
                  disabled={sending}
                  onRetry={() => void loadContextAndSidebar(activeThread?.id, selectedProjectId)}
                  onBindContext={handleBindContext}
                  onCreateProject={handleCreateProject}
                />
              </details>
              <button
                type="button"
                className={`yuncai-knowledge-toggle ${useKnowledge ? "is-enabled" : ""}`}
                aria-pressed={useKnowledge}
                onClick={() => setUseKnowledge((enabled) => !enabled)}
              >
                <Database size={14} />
                <span>知识库检索</span>
                <strong>{useKnowledge ? "开启" : "关闭"}</strong>
              </button>
              <button type="button" className="yuncai-works-shortcut" onClick={onOpenWorks} disabled={!onOpenWorks}>
                查看我的作品 <ArrowRight size={14} />
              </button>
            </div>
          )}

          {sidebarTab === "runs" && (
            <DialogueRunTraceTab
              runs={runs}
              busyRunId={busyRunId}
              onReconcile={() => void handleReconcileRuns()}
              onCancelRun={(runId) => void handleCancelRun(runId)}
              onResumeRun={(runId) => void handleResumeRun(runId)}
            />
          )}

          {sidebarTab === "memory" && (
            <DialogueMemoryTab
              projectId={selectedProjectId}
              memories={memories}
              onConfirmMemory={async (scope, category, content) => {
                const res = await saiosRpc<{ memories: DialogueMemoryItem[] }>("saios_dialogue_memory_confirm", {
                  projectId: selectedProjectId,
                  scope,
                  category,
                  content,
                });
                setMemories(res.memories ?? []);
              }}
              onForgetMemory={async (memoryId) => {
                await saiosRpc("saios_dialogue_memory_forget", { memoryId });
                setMemories((prev) => prev.filter((m) => m.id !== memoryId));
              }}
            />
          )}

          {sidebarTab === "status" && (
            <>
              <div className="yuncai-agent-settings">
                <label>
                  <span>回答模型</span>
                  <select
                    aria-label="选择回答使用的模型"
                    value={selectedModel}
                    onChange={(e) => setSelectedModel(e.target.value)}
                    className="saios-select"
                    title="模型只影响这一轮回答；与项目或作品绑定无关"
                  >
                    {models.map((model) => (
                      <option key={model.id} value={model.id}>
                        {model.id} · {model.providerName}
                      </option>
                    ))}
                    {models.length === 0 && <option value={selectedModel}>{selectedModel}</option>}
                  </select>
                </label>
                <label>
                  <span>辅助技能</span>
                  <select
                    aria-label="挂载 DSH 技能"
                    value={selectedSkill}
                    onChange={(e) => setSelectedSkill(e.target.value)}
                    className="saios-select"
                  >
                    <option value="">不挂载特定 Skill</option>
                    {skills.map((skill) => (
                      <option key={skill.id} value={skill.id}>
                        {skill.name} · {skill.source}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div style={{ fontSize: 11, color: dshOnline ? "var(--saios-emerald)" : "var(--saios-amber)" }}>
                ● {metrics?.dsh.dshModelsCount ?? 0} 个模型已加载
              </div>

          <details style={{ fontSize: 11.5 }}>
            <summary
              aria-label="展开技术信息：网关状态与资源占用"
              style={{ cursor: "pointer", color: "var(--saios-muted)", display: "inline-flex", alignItems: "center", gap: 6 }}
            >
              <Wrench size={12} /> 技术信息（网关 / 资源占用）
            </summary>
            <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
            {[
              { label: "Magpie 网关 (3425)", ok: Boolean(metrics?.dsh.magpieOnline) },
              { label: "媒体桥 (8792)", ok: Boolean(metrics?.dsh.bridgeOnline) },
              { label: "DSH 运行时", ok: Boolean(metrics?.dsh.runtimeExe) },
              { label: "DSH 知识与技能库", ok: (metrics?.dsh.skillsCount ?? 0) > 0 },
            ].map((row) => (
              <div
                key={row.label}
                className="saios-subcard"
                style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", padding: "8px 11px", fontSize: 12 }}
              >
                <span>{row.label}</span>
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: "50%",
                    background: row.ok ? "var(--saios-emerald)" : "var(--saios-amber)",
                  }}
                />
              </div>
            ))}
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: "var(--saios-muted)" }}>真实系统资源</div>
            <div>
              <div className="saios-field-label">
                <span>CPU 占用</span>
                <strong>{metrics ? `${Math.round(metrics.cpuPercent)}%` : "—"}</strong>
              </div>
              <div className="saios-progress-track">
                <div className="saios-progress-fill" style={{ width: `${Math.min(100, metrics?.cpuPercent ?? 0)}%` }} />
              </div>
            </div>
            <div>
              <div className="saios-field-label">
                <span>内存占用</span>
                <strong>{metrics ? `${metrics.memoryPercent}%` : "—"}</strong>
              </div>
              <div className="saios-progress-track">
                <div className="saios-progress-fill" style={{ width: `${Math.min(100, metrics?.memoryPercent ?? 0)}%` }} />
              </div>
            </div>
          </div>

            </div>
          </details>

          <div>
            <div style={{ fontSize: 12, fontWeight: 600, color: "var(--saios-muted)", marginBottom: 8 }}>
              已挂载 DSH 技能 ({skills.length})
            </div>
            <div className="saios-grid-2" style={{ gap: 7 }}>
              {skills.slice(0, 4).map((sk) => (
                <button
                  key={sk.id}
                  type="button"
                  title={sk.description ? `${sk.name} · ${sk.description}` : sk.name}
                  onClick={() => setSelectedSkill((prev) => (prev === sk.id ? "" : sk.id))}
                  className={`saios-subcard is-clickable ${selectedSkill === sk.id ? "is-active" : ""}`}
                  style={{ display: "block", padding: "8px 8px", fontSize: 11, textAlign: "center", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}
                >
                  {sk.name}
                </button>
              ))}
            </div>
          </div>

          <div
            className="saios-subcard"
            style={{ marginTop: "auto", background: "linear-gradient(135deg, rgb(42 74 162 / 42%), rgb(20 55 110 / 50%))" }}
          >
            <div style={{ fontSize: 12.5, fontWeight: 700, color: "#9fd2ff" }}>✦ DSH 累积统计</div>
            <p style={{ margin: 0, fontSize: 11.5, lineHeight: 1.55, color: "#c4d6f8" }}>
              会话共调用模型 {metrics?.inferenceCalls ?? 0} 次，消耗 {metrics?.inferenceTokens ?? 0} tokens；
              本地共发现 {metrics?.dsh.sessionsCount ?? 0} 个历史 DSH 工作会话。
            </p>
            <button
              type="button"
              onClick={() => navigateSaios("tasks")}
              className="saios-btn-primary is-sm"
              style={{ marginTop: 4, width: "100%" }}
            >
              前往任务中心 →
            </button>
          </div>
            </>
          )}
        </aside>
        )}
      </div>
      </div>

      <DialogueLightboxModal
        lightboxMedia={lightboxMedia}
        onClose={() => setLightboxMedia(null)}
        onQuoteMedia={handleQuoteMedia}
      />
      <PromptDrawer
        open={inspirationOpen}
        onOpenChange={setInspirationOpen}
        onPick={(prompt) => {
          setDraft((current) => current.trim() ? `${current.trimEnd()}\n${prompt}` : prompt);
          window.requestAnimationFrame(() => composerInputRef.current?.focus());
        }}
      />
    </div>
  );
}
