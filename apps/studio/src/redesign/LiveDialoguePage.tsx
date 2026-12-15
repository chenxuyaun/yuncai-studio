import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { listen } from "@tauri-apps/api/event";
import { Database, PanelRight, Sparkles, X } from "lucide-react";
import { ChatView } from "./components/ChatView";
import { BotHandoffCard } from "./components/BotHandoffCard";
import { CommandPalette, type Command } from "./components/CommandPalette";
import { PendingImageJobsBanner } from "./components/PendingImageJobsBanner";
import { Sidebar } from "./components/Sidebar";
import { LiveWorksPage } from "./LiveWorksPage";
import { LiveCreatorFlowPage } from "./LiveCreatorFlowPage";
import { LiveEditorialStudioPage } from "./LiveEditorialStudioPage";
import { VideoOsWorkspace } from "./video-os/VideoOsWorkspace";
import { TopicDiscoveryPage } from "../features/topic-discovery";
import type { TopicHandoffContext } from "../features/topic-discovery/types/topic";
import { DailyRoundtablePage } from "../features/daily-roundtable";
import { LiveImageInspirationPage } from "./LiveImageInspirationPage";
import { LiveStoryVideoPage, type StoryStylePresetHandoff } from "./LiveStoryVideoPage";
import { LiveHandrawPage, type HandrawIncomingFocus } from "./LiveHandrawPage";
import { LiveBrowserPage } from "./LiveBrowserPage";
import {
  BUILTIN_BROWSER_BOOKMARKS,
  detectDialogueBrowserIntent,
  getAnalyticsSyncPreset,
} from "./browser/browser-agent";
import type { BrowserHandoffPayload } from "./browser/browser-types";
import { HandrawQuickShotModal } from "./handraw/HandrawQuickShotModal";
import { listAllRecipes } from "./handraw/handraw-store";
import {
  HANDRAW_COLORS,
  HANDRAW_LAYOUTS,
  HANDRAW_STYLES,
  HANDRAW_TONES,
} from "../saios/pages/toolkit/handraw/handraw-resources";
import { LiveWorkspaceView } from "./LiveWorkspaceView";
import { isEmbeddedShellPage, isRemovedStudioPage, type EmbeddedShellPage } from "./workspace-routes";
import { normalizeDialogueHandoff } from "./dialogue-handoff";
import { modelSelectionForThread, reconcileChatModelSelection, type ChatModelSelectionSource } from "./model-selection";
import { buildPendingImageApplyPrompt, buildPendingImageJobWorkspaceNav, hasActivePendingImageJobs } from "./pending-image-jobs";
import { resolveThreadCoverPreview } from "./thread-preview";
import type { Msg, Project, ViewKey } from "./types";
import type { NleProjectState } from "./nle/nle-types";
import { canLeaveCurrentPage } from "../lib/navigation-guard";
import {
  type DialogueApprovalTicket,
  type DialogueContextOverview,
  type DialogueMediaCandidate,
  type DialogueMediaItem,
  type DialoguePendingImageJob,
  type DialoguePendingImageJobsResponse,
  type DialogueRunRecord,
  type DialogueThread,
  type AgentBotProfile,
  type ModelRouterOverview,
  type DshSkillEntry,
  formatUnixTime,
  isTauriEnv,
  saiosAssetUrl,
  saiosRpc,
  consumePageContext,
  storePageContext,
} from "../saios/saios-api";
import { stableRequestId } from "../saios/pages/dialogue/dialogue-input";
import { DialogueMessageExtras, buildTaskNavigation } from "../saios/pages/dialogue/DialogueMessageCards";
import { buildChatImageRequest, buildChatVisionRequest } from "./dialogue-image-input";
import type { ChatImageReference } from "./dialogue-image-input";
import { buildChatVideoRequest, consumePendingVideoResumeDraft, type ChatVideoOptions, type VideoActionCardState } from "./dialogue-video-input";

const SaiosSettingsPage = lazy(async () => ({
  default: (await import("../saios/pages/SaiosSettingsPage")).SaiosSettingsPage,
}));

interface StreamEvent {
  seq: number;
  streamId: string;
  runId: string;
  threadId: string;
  messageId: string;
  eventType: "started" | "stage" | "delta" | "completed" | "stopped" | "error";
  delta?: string;
  reasoningDelta?: string;
  stage?: string;
  error?: string;
  payload?: { threads?: DialogueThread[] };
}

interface ActiveStream {
  streamId: string;
  runId: string;
  threadId: string;
  messageId: string;
  seq: number;
  content: string;
  timer?: number;
  polling: boolean;
}

type LiveStreamSnapshot = Pick<ActiveStream, "streamId" | "runId" | "threadId" | "messageId" | "content">;

function toProject(thread: DialogueThread, live?: LiveStreamSnapshot | null, botLabel?: string, bots: AgentBotProfile[] = []): Project {
  const preview = resolveThreadCoverPreview(thread);
  const messages: Msg[] = thread.messages.map((message) => {
    const streaming = live?.threadId === thread.id && live.messageId === message.id;
    return {
      id: message.id,
      role: message.role === "user" ? "user" as const : "agent" as const,
      text: streaming ? live.content : message.content,
      status: streaming ? "running" as const : "done" as const,
      botLabel: message.botId ? bots.find((bot) => bot.id === message.botId)?.name : undefined,
      sourceMessage: message,
    };
  });
  if (live?.threadId === thread.id && !messages.some((message) => message.id === live.messageId)) {
    messages.push({
      id: live.messageId,
      role: "agent",
      text: live.content,
      status: "running",
      botLabel: thread.routedBotId ? bots.find((bot) => bot.id === thread.routedBotId)?.name : undefined,
      sourceMessage: {
        id: live.messageId,
        role: "assistant",
        content: live.content,
        model: thread.model,
        botId: thread.routedBotId,
        latencyMs: 0,
        totalTokens: 0,
        createdAt: Date.now(),
        runId: live.runId,
      },
    });
  }
  return {
    id: thread.id,
    title: botLabel ? `${botLabel} · ${thread.title || "新对话"}` : thread.title || "新对话",
    canon: null,
    canonOn: false,
    cover: preview?.cover,
    coverKind: preview?.kind,
    coverVideoSrc: preview?.videoSrc,
    coverRunning: preview?.running,
    msgs: messages,
    updated: thread.updatedAt ? formatUnixTime(thread.updatedAt) : "刚刚",
    contextLabel: thread.projectId ? "已绑定创作项目" : "通用对话 · 可选绑定项目",
    activeVersion: undefined,
  };
}

function modelSelectionForDialogueThread(
  thread: DialogueThread | undefined,
  bots: AgentBotProfile[],
  availableModelIds: string[],
  primaryModel: string,
) {
  if (thread?.agentId === "auto") {
    const routedBot = bots.find((bot) => bot.id === thread.routedBotId && bot.enabled);
    const routedModel = routedBot?.model;
    return {
      model: routedModel && availableModelIds.includes(routedModel) ? routedModel : primaryModel,
      source: "default" as const,
    };
  }
  return modelSelectionForThread(thread?.model, availableModelIds, primaryModel);
}

function LiveInspector({
  open,
  onClose,
  thread,
  overview,
  models,
  skills,
  online,
  busy,
  model,
  skill,
  knowledge,
  onModel,
  onSkill,
  onKnowledge,
  onBind,
  binding,
}: {
  open: boolean;
  onClose: () => void;
  thread?: DialogueThread;
  overview: DialogueContextOverview | null;
  models: ModelRouterOverview["models"];
  skills: DshSkillEntry[];
  online: boolean;
  busy: boolean;
  model: string;
  skill: string;
  knowledge: boolean;
  onModel: (value: string) => void;
  onSkill: (value: string) => void;
  onKnowledge: (value: boolean) => void;
  onBind: (projectId: string, workKey: string) => void;
  binding: boolean;
}) {
  if (!open) return null;
  const projectId = thread?.projectId ?? "";
  const workKey = thread?.workKey ?? "";
  const visibleWorks = (overview?.scopedWorks ?? []).filter((work) => work.projectId === projectId);
  return (
    <aside className="glass flex h-full w-[320px] shrink-0 flex-col border-l border-line max-xl:fixed max-xl:inset-y-0 max-xl:right-0 max-xl:z-30 max-xl:max-w-[90vw] max-xl:shadow-2xl">
      <div className="flex items-center justify-between px-5 pt-5">
        <div>
          <div className="mono text-[10px] uppercase text-ink-3">Dialogue Runtime</div>
          <div className="text-[17px] font-semibold tracking-wide">对话设置</div>
        </div>
        <button onClick={onClose} className="grid h-8 w-8 place-items-center rounded-full text-ink-2 hover:bg-paper-3" title="收起">
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="mx-5 mt-4 rounded-xl border border-line bg-paper/70 p-3.5">
        <div className="flex items-center gap-2.5">
          <span className={`h-2.5 w-2.5 rounded-full ${online ? "bg-jade orb" : "bg-cinnabar"}`} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[14px]">云章 · {model.split("/").pop() || "自动选择模型"}</div>
            <div className="mono text-[10px] text-ink-3">
              {busy ? "正在生成" : models.length === 0 ? "尚无可选模型配置" : online ? "模型服务可用" : "模型服务未连接"}
            </div>
          </div>
          <Sparkles className="h-4 w-4 text-indigo-ink" />
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
        <label className="block space-y-2">
          <span className="mono text-[10px] uppercase text-ink-3">本轮回答模型</span>
          <select className="w-full rounded-lg border border-line bg-paper/80 px-3 py-2 text-[13px] text-ink" value={model} onChange={(event) => onModel(event.target.value)}>
            {models.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.providerName}</option>)}
            {!models.some((item) => item.id === model) && model && <option value={model}>{model}</option>}
          </select>
        </label>

        <label className="block space-y-2">
          <span className="mono text-[10px] uppercase text-ink-3">当前项目</span>
          <select
            aria-label="选择本会话的创作项目"
            className="w-full rounded-lg border border-line bg-paper/80 px-3 py-2 text-[13px] text-ink"
            value={projectId}
            disabled={!thread || binding}
            onChange={(event) => onBind(event.target.value, "")}
          >
            <option value="">通用对话（不绑定项目）</option>
            {(overview?.projects ?? []).map((project) => <option key={project.projectId} value={project.projectId}>{project.name}</option>)}
          </select>
        </label>

        <label className="block space-y-2">
          <span className="mono text-[10px] uppercase text-ink-3">目标作品</span>
          <select
            aria-label="选择本会话的目标作品"
            className="w-full rounded-lg border border-line bg-paper/80 px-3 py-2 text-[13px] text-ink"
            value={workKey}
            disabled={!thread || !projectId || binding}
            onChange={(event) => onBind(projectId, event.target.value)}
          >
            <option value="">不指定作品</option>
            {visibleWorks.map((work) => <option key={work.workKey} value={work.workKey}>{work.title} · {work.medium}</option>)}
          </select>
        </label>

        <label className="block space-y-2">
          <span className="mono text-[10px] uppercase text-ink-3">辅助 Skill</span>
          <select className="w-full rounded-lg border border-line bg-paper/80 px-3 py-2 text-[13px] text-ink" value={skill} onChange={(event) => onSkill(event.target.value)}>
            <option value="">不挂载特定 Skill</option>
            {skills.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>

        <button
          type="button"
          aria-pressed={knowledge}
          onClick={() => onKnowledge(!knowledge)}
          className={`flex w-full items-center gap-2 rounded-lg border px-3 py-2.5 text-left text-[13px] ${knowledge ? "border-jade/40 bg-jade/10 text-ink" : "border-line text-ink-2"}`}
        >
          <Database className="h-4 w-4" />
          <span className="flex-1">知识库检索</span>
          <strong>{knowledge ? "开启" : "关闭"}</strong>
        </button>

        <p className="border-t border-line pt-4 text-[12px] leading-relaxed text-ink-3">
          直接描述你想完成或修改的作品。云章会结合已绑定项目调度可用能力；图片和视频生成依赖服务配置，修改既有作品或写入草稿前会展示变更并等待确认，已保存成果可从对话中重新打开。
        </p>
      </div>
    </aside>
  );
}

export default function LiveDialoguePage({ initialBotId }: { initialBotId?: string } = {}) {
  const navigate = useNavigate();
  const [threads, setThreads] = useState<DialogueThread[]>([]);
  const [bots, setBots] = useState<AgentBotProfile[]>([]);
  const [selectedThreadId, setSelectedThreadId] = useState("");
  const [models, setModels] = useState<ModelRouterOverview["models"]>([]);
  const [skills, setSkills] = useState<DshSkillEntry[]>([]);
  const [overview, setOverview] = useState<DialogueContextOverview | null>(null);
  const [magpieOnline, setMagpieOnline] = useState(false);
  const [model, setModel] = useState("auto/glm-5.3-flash");
  const [primaryChatModel, setPrimaryChatModel] = useState("auto/glm-5.3-flash");
  const [modelSelectionSource, setModelSelectionSource] = useState<ChatModelSelectionSource>("default");
  const [skill, setSkill] = useState("");
  const [knowledge, setKnowledge] = useState(true);
  const [inspectorOpen, setInspectorOpen] = useState(() => typeof window !== "undefined" && window.innerWidth >= 1280);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [activeView, setActiveView] = useState<ViewKey>("creator-flow");
  const [worksMounted, setWorksMounted] = useState(false);
  const [storyVideoMounted, setStoryVideoMounted] = useState(false);
  const [creatorFlowMounted, setCreatorFlowMounted] = useState(true);
  const [autoCutMounted, setAutoCutMounted] = useState(false);
  const [autoCutIncomingProject, setAutoCutIncomingProject] = useState<{ id: string; nonce: string } | null>(null);
  const [autoCutIncomingVideo, setAutoCutIncomingVideo] = useState<{ path: string; title?: string; nonce: string } | null>(null);
  const [autoCutIncomingBatch, setAutoCutIncomingBatch] = useState<{
    items: Array<{ path: string; name: string }>;
    autoMashup: boolean;
    nonce: string;
  } | null>(null);
  const [autoCutIncomingNle, setAutoCutIncomingNle] = useState<{ project: NleProjectState; nonce: string } | null>(null);
  const [studioMode, setStudioMode] = useState<"editorial" | "legacy-video">("editorial");
  const [editorialIncomingDeck, setEditorialIncomingDeck] = useState<{ id: string; nonce: string } | null>(null);
  const [creatorIncomingTopic, setCreatorIncomingTopic] = useState<TopicHandoffContext | null>(null);
  const [creatorIncomingDraft, setCreatorIncomingDraft] = useState<{ id: string; nonce: string } | null>(null);
  const [creatorDraftsNonce, setCreatorDraftsNonce] = useState(0);
  const [handrawMounted, setHandrawMounted] = useState(false);
  const [browserMounted, setBrowserMounted] = useState(false);
  const [inspireMounted, setInspireMounted] = useState(true);
  const [roundtableMounted, setRoundtableMounted] = useState(false);
  const [imageInspirationMounted, setImageInspirationMounted] = useState(false);
  const [settingsMounted, setSettingsMounted] = useState(false);
  const [handrawFocus, setHandrawFocus] = useState<HandrawIncomingFocus | null>(null);
  const [browserHandoff, setBrowserHandoff] = useState<BrowserHandoffPayload | null>(null);
  const [browserQueueSyncNonce, setBrowserQueueSyncNonce] = useState(0);
  const [handrawWorksSyncNonce, setHandrawWorksSyncNonce] = useState(0);
  const [storyStylePreset, setStoryStylePreset] = useState<StoryStylePresetHandoff | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [quickShotOpen, setQuickShotOpen] = useState(false);
  const [quickShotTheme, setQuickShotTheme] = useState("");
  const [workspaceTarget, setWorkspaceTarget] = useState<EmbeddedShellPage | null>(null);
  const [workspaceSessionKey, setWorkspaceSessionKey] = useState(0);
  const [workspaceReturnView, setWorkspaceReturnView] = useState<Exclude<ViewKey, "workspace">>("works");
  const [promptPrefill, setPromptPrefill] = useState<{ id: string; text: string } | null>(null);
  const [referencePrefill, setReferencePrefill] = useState<{ id: string; path: string; label: string; messageId: string; mediaId: string } | null>(null);
  const [referenceSetPrefill, setReferenceSetPrefill] = useState<{ id: string; refs: ChatImageReference[] } | null>(null);
  const [clearReferences, setClearReferences] = useState<{ id: string } | null>(null);
  const [videoActionCard, setVideoActionCard] = useState<VideoActionCardState | null>(null);
  const [checkupRequestNonce, setCheckupRequestNonce] = useState(0);
  const [worksCount, setWorksCount] = useState<number | null>(null);
  const [sending, setSending] = useState(false);
  const [binding, setBinding] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [liveStream, setLiveStream] = useState<LiveStreamSnapshot | null>(null);
  const [runs, setRuns] = useState<DialogueRunRecord[]>([]);
  const [pendingImageJobs, setPendingImageJobs] = useState<DialoguePendingImageJobsResponse | null>(null);
  const [refreshingPendingJobs, setRefreshingPendingJobs] = useState(false);
  const [busyTicketId, setBusyTicketId] = useState("");
  const [previewPath, setPreviewPath] = useState("");
  const [previewKind, setPreviewKind] = useState<"image" | "video">("image");
  const activeStreamRef = useRef<ActiveStream | null>(null);
  const selectedThreadRef = useRef("");
  const pendingDialogueBindingRef = useRef<{ projectId: string; workKey: string } | null>(null);
  const pendingImageSendRef = useRef<{ threadId: string; fingerprint: string; key: string; accepted: boolean } | null>(null);
  const pendingVideoSendRef = useRef<{ threadId: string; fingerprint: string; key: string; accepted: boolean } | null>(null);
  const contextRequestRef = useRef(0);
  const pendingJobsRequestRef = useRef(0);

  const refreshModelsAfterSettings = useCallback(async () => {
    try {
      const result = await saiosRpc<ModelRouterOverview>("model_router_overview");
      const nextModels = (result.models ?? []).filter((item) => item.kind === "chat" || !item.kind);
      const nextSelection = reconcileChatModelSelection(
        { model, source: modelSelectionSource },
        nextModels.map((item) => item.id),
        result.router?.primaryModel,
      );
      setModels(nextModels);
      setPrimaryChatModel(result.router?.primaryModel?.trim() || "auto/glm-5.3-flash");
      setModel(nextSelection.model);
      setModelSelectionSource(nextSelection.source);
      setMagpieOnline(result.magpieOnline);
    } catch (cause) {
      setError(cause instanceof Error ? `模型配置已保存，但模型选择器刷新失败：${cause.message}` : "模型配置已保存，但模型选择器刷新失败。");
    }
  }, [model, modelSelectionSource]);

  const activeThread = threads.find((thread) => thread.id === selectedThreadId) ?? null;
  const botById = useMemo(() => new Map(bots.map((bot) => [bot.id, bot])), [bots]);
  const handoffByParentRun = useMemo(() => new Map(threads.flatMap((thread) =>
    thread.handoffParentRunId ? [[thread.handoffParentRunId, thread] as const] : [],
  )), [threads]);
  const sourceThread = activeThread?.handoffParentRunId
    ? threads.find((thread) => thread.messages.some((message) =>
      message.role === "assistant" && message.runId === activeThread.handoffParentRunId))
    : undefined;
  const currentBot = activeThread
    ? botById.get(activeThread.routedBotId || activeThread.agentId || "")
    : undefined;
  const botLabel = activeThread?.agentId === "auto"
    ? currentBot ? `自动匹配 → ${currentBot.name}` : "自动匹配"
    : currentBot?.name;
  const currentProject: Project = useMemo(
    () => activeThread ? toProject(activeThread, liveStream, botLabel, bots) : {
      id: "",
      title: "新对话",
      canon: null,
      canonOn: false,
      cover: undefined,
      msgs: [],
      updated: "",
      contextLabel: "通用对话 · 可选绑定项目",
    },
    [activeThread, botLabel, bots, liveStream],
  );

  useEffect(() => { selectedThreadRef.current = selectedThreadId; }, [selectedThreadId]);

  const loadThreads = useCallback(async (preferredThreadId?: string) => {
    const response = await saiosRpc<{ threads: DialogueThread[] }>("saios_dialogue_list");
    const next = response.threads ?? [];
    setThreads(next);
    setSelectedThreadId((current) => preferredThreadId && next.some((thread) => thread.id === preferredThreadId)
      ? preferredThreadId
      : next.some((thread) => thread.id === current) ? current : (next[0]?.id ?? ""));
    return next;
  }, []);

  const loadRuns = useCallback(async (threadId: string) => {
    if (!threadId) { setRuns([]); return; }
    const result = await saiosRpc<{ runs: DialogueRunRecord[] }>("saios_dialogue_runs_list", { threadId }).catch(() => ({ runs: [] }));
    setRuns(result.runs ?? []);
  }, []);

  const changeView = useCallback(async (view: ViewKey): Promise<boolean> => {
    if (activeView === "workspace" && !(await canLeaveCurrentPage())) return false;
    if (view === "works") setWorksMounted(true);
    if (view === "creator-flow") setCreatorFlowMounted(true);
    if (view === "autocut") setAutoCutMounted(true);
    if (view === "story-video") setStoryVideoMounted(true);
    if (view === "handraw") setHandrawMounted(true);
    if (view === "browser") setBrowserMounted(true);
    if (view === "inspire") setInspireMounted(true);
    if (view === "roundtable") setRoundtableMounted(true);
    if (view === "image-inspiration") setImageInspirationMounted(true);
    if (view === "settings") setSettingsMounted(true);
    setActiveView(view);
    setDrawerOpen(false);
    return true;
  }, [activeView]);

  const jumpToHandraw = useCallback((focus: Omit<HandrawIncomingFocus, "nonce">) => {
    setHandrawMounted(true);
    setHandrawFocus({ ...focus, nonce: crypto.randomUUID() });
    void changeView("handraw");
  }, [changeView]);

  const sendProjectToNle = useCallback((project: NleProjectState) => {
    setAutoCutMounted(true);
    setAutoCutIncomingNle({ project, nonce: crypto.randomUUID() });
    void changeView("autocut");
  }, [changeView]);

  const applyHandrawStyleToStory = useCallback((styleText: string, label: string) => {
    setStoryVideoMounted(true);
    setStoryStylePreset({ style: styleText, label, nonce: crypto.randomUUID() });
    void changeView("story-video");
  }, [changeView]);

  const openInBrowser = useCallback((payload: Omit<BrowserHandoffPayload, "nonce">) => {
    setBrowserMounted(true);
    setBrowserHandoff({ ...payload, nonce: crypto.randomUUID() });
    void changeView("browser");
  }, [changeView]);

  const handleBrowserQueueUpdated = useCallback((openQueueTab = false) => {
    setBrowserQueueSyncNonce((n) => n + 1);
    if (openQueueTab) {
      setBrowserMounted(true);
      setBrowserHandoff({
        targetUrl: "https://creator.xiaohongshu.com/publish/publish",
        openTab: "queue",
        nonce: crypto.randomUUID(),
      });
      void changeView("browser");
    }
  }, [changeView]);

  // 全局快捷键：Ctrl/⌘+K 唤起命令面板；Alt+Space 唤起手绘快门（并监听 Tauri 系统级全局热键事件）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((open) => !open);
      } else if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === "Space") {
        e.preventDefault();
        setQuickShotOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (!isTauriEnv()) return;
    let unlisten: (() => void) | null = null;
    let active = true;
    void listen("handraw:quickshot", () => {
      setQuickShotOpen(true);
    })
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      })
      .catch(() => {});
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  const openWorkspace = useCallback(async (
    page: string,
    context: Record<string, unknown> | undefined,
    returnView: Exclude<ViewKey, "workspace">,
  ) => {
    if (isRemovedStudioPage(page)) {
      await changeView("chat");
      return;
    }
    if (!isEmbeddedShellPage(page)) {
      if (activeView === "workspace" && !(await canLeaveCurrentPage())) return;
      if (context) storePageContext(page, context);
      void navigate({ to: "/$pageId", params: { pageId: page } });
      return;
    }
    if (activeView === "workspace" && !(await canLeaveCurrentPage())) return;
    if (context) storePageContext(page, context);
    setWorkspaceTarget(page);
    setWorkspaceSessionKey((n) => n + 1);
    setWorkspaceReturnView(returnView);
    if (returnView === "works") setWorksMounted(true);
    if (returnView === "inspire") setInspireMounted(true);
    if (returnView === "settings") setSettingsMounted(true);
    setActiveView("workspace");
    setDrawerOpen(false);
  }, [activeView, changeView, navigate]);

  const loadInitial = useCallback(async () => {
    try {
      const [threadResult, routerResult, skillResult, contextResult, botResult] = await Promise.allSettled([
        saiosRpc<{ threads: DialogueThread[] }>("saios_dialogue_list"),
        saiosRpc<ModelRouterOverview>("model_router_overview"),
        saiosRpc<{ items: DshSkillEntry[] }>("dsh_skills_list"),
        saiosRpc<DialogueContextOverview>("saios_dialogue_context_overview"),
        saiosRpc<{ items: AgentBotProfile[] }>("saios_agent_bots_list"),
      ]);
      if (threadResult.status === "rejected") throw threadResult.reason;
      let next = threadResult.value.threads ?? [];
      const configuredBots = botResult.status === "fulfilled" ? (botResult.value.items ?? []) : [];
      setBots(configuredBots);
      const videoResume = consumePendingVideoResumeDraft();
      let resumeThread = videoResume && next.some((thread) => thread.id === videoResume.threadId)
        ? videoResume.threadId
        : next[0]?.id ?? "";
      if (initialBotId) {
        const requestedBot = initialBotId === "auto"
          ? null
          : configuredBots.find((bot) => bot.id === initialBotId && bot.enabled);
        if (initialBotId !== "auto" && !requestedBot) {
          setError("这个 Bot 不存在或已停用，请回到 Bot 团队管理页检查配置。");
          resumeThread = "";
        } else {
          let botThread = next.find((thread) => thread.agentId === initialBotId);
          if (!botThread) {
            const created = await saiosRpc<{ createdId: string; threads: DialogueThread[] }>("saios_dialogue_create", {
              title: initialBotId === "auto" ? "自动匹配 · 新对话" : `${requestedBot?.name ?? "Bot"} · 新对话`,
              model: requestedBot?.model || (routerResult.status === "fulfilled" ? routerResult.value.router?.primaryModel : undefined) || null,
              agentId: initialBotId,
            });
            next = created.threads ?? next;
            botThread = next.find((thread) => thread.id === created.createdId);
          }
          if (botThread) resumeThread = botThread.id;
        }
      }
      setThreads(next);
      setSelectedThreadId(resumeThread);
      setSkill(next.find((thread) => thread.id === resumeThread)?.skillId ?? "");
      if (videoResume && resumeThread === videoResume.threadId) {
        setPromptPrefill({ id: crypto.randomUUID(), text: videoResume.content });
        setReferenceSetPrefill({ id: crypto.randomUUID(), refs: videoResume.refs });
        setVideoActionCard({
          kind: videoResume.kind,
          message: `${videoResume.message} 请求已保留；配置后回到这里，点发送继续。`,
          content: videoResume.content,
          refs: videoResume.refs,
          options: videoResume.options,
        });
      }
      if (routerResult.status === "fulfilled") {
        const nextModels = (routerResult.value.models ?? []).filter((item) => item.kind === "chat" || !item.kind);
        const primaryModel = routerResult.value.router?.primaryModel || "auto/glm-5.3-flash";
        const selectedThread = next.find((thread) => thread.id === resumeThread);
        const selection = modelSelectionForDialogueThread(selectedThread, configuredBots, nextModels.map((item) => item.id), primaryModel);
        setModels(nextModels);
        setPrimaryChatModel(primaryModel);
        setModel(selection.model);
        setModelSelectionSource(selection.source);
        setMagpieOnline(routerResult.value.magpieOnline);
      }
      if (skillResult.status === "fulfilled") setSkills((skillResult.value.items ?? []).filter((item) => item.enabled));
      if (contextResult.status === "fulfilled") setOverview(contextResult.value);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, [initialBotId]);

  useEffect(() => { void loadInitial(); }, [loadInitial]);
  useEffect(() => { void loadRuns(selectedThreadId); }, [selectedThreadId, loadRuns]);
  const hasPendingMedia = useMemo(() => threads.some((thread) => thread.messages.some((message) =>
    (message.media ?? []).some((item) => item.status === "pending" || item.status === "running" || item.status === "reconcile_pending"))), [threads]);
  const syncThreadMedia = useCallback(async (threadId?: string) => {
    const result = await saiosRpc<{ changed?: boolean; pendingCount?: number; threads?: DialogueThread[] }>(
      "saios_dialogue_sync_media",
      { threadId: threadId ?? null },
    );
    if (result.changed && result.threads) setThreads(result.threads);
    return result.pendingCount ?? 0;
  }, []);
  useEffect(() => {
    if (!selectedThreadId) return;
    void syncThreadMedia(selectedThreadId).catch(() => {});
  }, [selectedThreadId, syncThreadMedia]);
  useEffect(() => {
    if (!hasPendingMedia) return;
    const timer = window.setInterval(() => { void syncThreadMedia().catch(() => {}); }, 1200);
    return () => window.clearInterval(timer);
  }, [hasPendingMedia, syncThreadMedia]);
  useEffect(() => {
    const requestId = ++contextRequestRef.current;
    void saiosRpc<DialogueContextOverview>("saios_dialogue_context_overview", {
      projectId: activeThread?.projectId || undefined,
    }).then((result) => {
      if (contextRequestRef.current === requestId) setOverview(result);
    }).catch(() => {});
  }, [activeThread?.projectId]);

  const activeThreadId = activeThread?.id ?? "";
  const activeThreadProjectId = activeThread?.projectId ?? "";
  const activeThreadWorkKey = activeThread?.workKey ?? "";

  const loadPendingImageJobs = useCallback(async (
    threadId: string,
    projectId: string,
    workKey?: string | null,
    showSpinner = false,
  ) => {
    if (!threadId || !projectId) return;
    const requestId = ++pendingJobsRequestRef.current;
    if (showSpinner) setRefreshingPendingJobs(true);
    try {
      const result = await saiosRpc<DialoguePendingImageJobsResponse>("saios_dialogue_pending_image_jobs", {
        threadId,
        projectId,
        workKey: workKey || undefined,
      });
      if (pendingJobsRequestRef.current === requestId) setPendingImageJobs(result);
    } catch {
      if (pendingJobsRequestRef.current === requestId) setPendingImageJobs(null);
    } finally {
      if (showSpinner && pendingJobsRequestRef.current === requestId) setRefreshingPendingJobs(false);
    }
  }, []);

  const visiblePendingImageJobs = useMemo(() => {
    if (!pendingImageJobs || !activeThreadId || !activeThreadProjectId) return null;
    if (pendingImageJobs.threadId !== activeThreadId || pendingImageJobs.projectId !== activeThreadProjectId) return null;
    if ((pendingImageJobs.workKey ?? "") !== activeThreadWorkKey) return null;
    return pendingImageJobs.total > 0 ? pendingImageJobs : null;
  }, [activeThreadId, activeThreadProjectId, activeThreadWorkKey, pendingImageJobs]);

  useEffect(() => {
    if (activeView !== "chat" || !activeThreadId || !activeThreadProjectId) return;
    void loadPendingImageJobs(activeThreadId, activeThreadProjectId, activeThreadWorkKey);
  }, [activeThreadId, activeThreadProjectId, activeThreadWorkKey, activeView, loadPendingImageJobs]);

  const shouldPollPendingImageJobs = activeView === "chat" && hasActivePendingImageJobs(visiblePendingImageJobs);
  useEffect(() => {
    if (!shouldPollPendingImageJobs || !activeThreadId || !activeThreadProjectId) return;
    const timer = window.setInterval(() => {
      void loadPendingImageJobs(activeThreadId, activeThreadProjectId, activeThreadWorkKey);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [activeThreadId, activeThreadProjectId, activeThreadWorkKey, loadPendingImageJobs, shouldPollPendingImageJobs]);

  const clearActiveStream = useCallback((streamId?: string) => {
    const active = activeStreamRef.current;
    if (!active || (streamId && active.streamId !== streamId)) return;
    if (active.timer) window.clearInterval(active.timer);
    activeStreamRef.current = null;
    setLiveStream(null);
  }, []);

  const finishStream = useCallback(async (event?: StreamEvent) => {
    const active = activeStreamRef.current;
    if (!active) return;
    clearActiveStream(active.streamId);
    setSending(false);
    if (event?.eventType === "error") setError(event.error || "生成回复失败");
    if (event?.payload?.threads) setThreads(event.payload.threads);
    else await loadThreads().catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)));
    await loadRuns(active.threadId);
  }, [clearActiveStream, loadRuns, loadThreads]);

  const applyStreamEvent = useCallback((event: StreamEvent) => {
    const active = activeStreamRef.current;
    if (!active || event.streamId !== active.streamId || event.threadId !== active.threadId || event.runId !== active.runId || event.seq <= active.seq) return;
    active.seq = event.seq;
    if (event.eventType === "delta") {
      active.content += event.delta ?? "";
      setLiveStream({ streamId: active.streamId, runId: active.runId, threadId: active.threadId, messageId: active.messageId, content: active.content });
    } else if (event.eventType === "completed" || event.eventType === "stopped" || event.eventType === "error") {
      void finishStream(event);
    }
  }, [finishStream]);

  const attachStream = useCallback((input: Omit<ActiveStream, "seq" | "content" | "polling"> & { sinceSeq?: number }) => {
    clearActiveStream();
    const active: ActiveStream = {
      streamId: input.streamId,
      runId: input.runId,
      threadId: input.threadId,
      messageId: input.messageId,
      seq: input.sinceSeq ?? 0,
      content: "",
      polling: false,
    };
    activeStreamRef.current = active;
    setLiveStream({ streamId: active.streamId, runId: active.runId, threadId: active.threadId, messageId: active.messageId, content: "" });
    setSending(true);
    active.timer = window.setInterval(() => {
      if (active.polling || activeStreamRef.current?.streamId !== active.streamId) return;
      active.polling = true;
      void saiosRpc<{ events: StreamEvent[]; done: boolean; missing?: boolean }>("saios_dialogue_stream_poll", {
        streamId: active.streamId,
        sinceSeq: active.seq,
      }).then((result) => {
        (result.events ?? []).forEach(applyStreamEvent);
        if (result.missing) {
          setError("这条生成流已不可恢复，请刷新会话查看后端保存的结果。");
          void finishStream();
        } else if (result.done && !(result.events ?? []).some((event) => ["completed", "stopped", "error"].includes(event.eventType))) {
          void finishStream();
        }
      }).catch(() => {
        // 保留已收到的正文；短暂轮询失败不判定生成失败。
      }).finally(() => { active.polling = false; });
    }, 140);
  }, [applyStreamEvent, clearActiveStream, finishStream]);

  useEffect(() => {
    if (!selectedThreadId) return;
    const cancellation = new AbortController();
    const timer = window.setTimeout(() => {
      void saiosRpc<{ streams: { streamId: string; threadId: string; runId: string; messageId: string; lastSeq?: number }[] }>("saios_dialogue_streams_active", { threadId: selectedThreadId })
        .then((result) => {
          if (cancellation.signal.aborted || activeStreamRef.current) return;
          const stream = (result.streams ?? []).find((item) => item.threadId === selectedThreadId);
          if (stream) attachStream({ ...stream, sinceSeq: 0 });
        })
        .catch(() => {});
    }, 250);
    return () => { cancellation.abort(); window.clearTimeout(timer); };
  }, [selectedThreadId, attachStream]);

  useEffect(() => () => clearActiveStream(), [clearActiveStream]);

  const bindPendingDialogueContext = useCallback(async (threadId: string) => {
    const pendingBinding = pendingDialogueBindingRef.current;
    if (!pendingBinding || !threadId) return null;
    const result = await saiosRpc<{ threads?: DialogueThread[] }>("saios_dialogue_bind_context", {
      threadId,
      projectId: pendingBinding.projectId || null,
      workKey: pendingBinding.workKey || null,
    });
    pendingDialogueBindingRef.current = null;
    if (result.threads) setThreads(result.threads);
    return result.threads ?? null;
  }, []);

  const conversationBotId = initialBotId && (initialBotId === "auto" || bots.some((bot) => bot.id === initialBotId && bot.enabled))
    ? initialBotId
    : undefined;
  const createThread = useCallback(async () => {
    const result = await saiosRpc<{ createdId: string; threads: DialogueThread[] }>("saios_dialogue_create", {
      title: "新对话",
      model,
      agentId: conversationBotId,
    });
    setThreads(result.threads ?? []);
    setSkill(result.threads?.find((thread) => thread.id === result.createdId)?.skillId ?? "");
    selectedThreadRef.current = result.createdId;
    setSelectedThreadId(result.createdId);
    if (pendingDialogueBindingRef.current && result.createdId) await bindPendingDialogueContext(result.createdId);
    return result.createdId;
  }, [bindPendingDialogueContext, conversationBotId, model]);

  const sendMessage = useCallback(async (text: string, refs: ChatImageReference[], options: ChatVideoOptions = {}) => {
    if (sending) return false;
    if (!loading && initialBotId && initialBotId !== "auto" && !bots.some((bot) => bot.id === initialBotId && bot.enabled)) {
      setError("这个 Bot 不存在或已停用，请回到 Bot 团队管理页检查配置。");
      return false;
    }
    // 明确指向内置浏览器的指令直接打开内置浏览器并带入目标与本地附件，零中转
    if (!options.forceVideo) {
      const browserIntent = detectDialogueBrowserIntent(text);
      if (browserIntent) {
        const refFiles = refs.map((r) => r.path).filter((p): p is string => Boolean(p));
        openInBrowser({
          targetUrl: browserIntent.url,
          goal: browserIntent.goal || `打开 ${browserIntent.platformName}`,
          files: refFiles.length ? refFiles : undefined,
          sourceLabel: "对话指令",
        });
        return true;
      }
    }
    setError("");
    setSending(true);
    let threadId = selectedThreadRef.current;
    try {
      if (!threadId) threadId = await createThread();
      let thread = threads.find((item) => item.id === threadId);
      if (!thread && threadId) {
        const latestThreads = await loadThreads(threadId);
        thread = latestThreads.find((item) => item.id === threadId);
      }
      const boundThreads = await bindPendingDialogueContext(threadId);
      if (boundThreads) thread = boundThreads.find((item) => item.id === threadId) ?? thread;
      if (refs.length > 0 && refs.some((ref) => !ref.path)) {
        setError("参考图尚未完成本地保存，请等待上传完成后再发送。");
        setSending(false);
        return false;
      }

      // 视频任务先走已有服务端路由；普通文字与图片创作仍分别落到原有路径。
      const videoContent = text.trim() || (options.forceVideo ? "把这张参考图制作成一段短视频" : "");
      const videoFingerprint = JSON.stringify({
        content: videoContent,
        refs: refs.map((ref) => [ref.path, ref.messageId, ref.mediaId]),
        durationSecs: options.durationSecs ?? null,
        ratio: options.ratio ?? null,
        forceVideo: Boolean(options.forceVideo),
      });
      const previousVideoSend = pendingVideoSendRef.current;
      const reuseVideoKey = previousVideoSend
        && !previousVideoSend.accepted
        && previousVideoSend.threadId === threadId
        && previousVideoSend.fingerprint === videoFingerprint;
      const videoIdempotencyKey = reuseVideoKey
        ? previousVideoSend.key
        : stableRequestId(threadId, `${videoFingerprint}::${crypto.randomUUID()}`);
      pendingVideoSendRef.current = {
        threadId,
        fingerprint: videoFingerprint,
        key: videoIdempotencyKey,
        accepted: false,
      };
      const videoRequest = buildChatVideoRequest(text, refs, options, videoIdempotencyKey);
      const videoTry = await saiosRpc<{
        handled: boolean;
        deduped?: boolean;
        inFlight?: boolean;
        needsConfig?: boolean;
        needsConfirmation?: boolean;
        needsApproval?: boolean;
        needsClarification?: boolean;
        reconcilePending?: boolean;
        supportedDurations?: number[];
        supportedRatios?: string[];
        sourceImagePath?: string | null;
        sourceLabel?: string | null;
        sourceMessageId?: string | null;
        sourceMediaId?: string | null;
        candidates?: DialogueMediaCandidate[];
        message?: string;
        threads?: DialogueThread[];
      }>("saios_dialogue_try_video", { args: { threadId, ...videoRequest } });
      if (videoTry.threads) setThreads(videoTry.threads);
      if (videoTry.handled) {
        if (videoTry.needsConfig) {
          setVideoActionCard({
            kind: "config",
            message: videoTry.message || "请先在系统设置中配置视频生成服务。",
            content: videoContent,
            refs,
            options,
          });
          setSending(false);
          return false;
        }
        if (videoTry.needsApproval) {
          setVideoActionCard({
            kind: "approval",
            message: videoTry.message || "当前监督策略要求先处理审批后再提交视频任务。",
            content: videoContent,
            refs,
            options,
          });
          setSending(false);
          return false;
        }
        if (videoTry.needsConfirmation) {
          const sourceRef = videoTry.sourceImagePath ? [{
            name: videoTry.sourceLabel || "所选源图",
            path: videoTry.sourceImagePath,
            url: saiosAssetUrl(videoTry.sourceImagePath),
            messageId: videoTry.sourceMessageId || undefined,
            mediaId: videoTry.sourceMediaId || undefined,
          }] : refs;
          setVideoActionCard({
            kind: "confirm",
            message: videoTry.message || "请确认视频生成参数后再提交。",
            content: videoContent,
            refs: sourceRef,
            supportedDurations: videoTry.supportedDurations ?? [],
            supportedRatios: videoTry.supportedRatios ?? [],
          });
          setSending(false);
          return false;
        }
        if (videoTry.needsClarification) {
          setVideoActionCard({
            kind: "clarify",
            message: videoTry.message || "请先选择一张可用图片作为视频起始画面。",
            content: videoContent,
            refs,
            candidates: videoTry.candidates ?? [],
          });
          setSending(false);
          return false;
        }
        if (videoTry.reconcilePending || videoTry.inFlight) {
          setVideoActionCard({
            kind: "reconcile",
            message: videoTry.message || "视频任务提交状态正在核对，请检查任务状态，避免重复提交。",
          });
          setSending(false);
          return false;
        }
        if (pendingVideoSendRef.current?.key === videoIdempotencyKey) {
          pendingVideoSendRef.current = { ...pendingVideoSendRef.current, accepted: true };
        }
        setVideoActionCard(null);
        setSending(false);
        await loadRuns(threadId);
        return true;
      }
      pendingVideoSendRef.current = null;

      const imageRequest = buildChatImageRequest(threadId, text, refs);
      const imageFingerprint = `${imageRequest.content}::${imageRequest.attachedImages.join("|")}`;
      const previousImageSend = pendingImageSendRef.current;
      const reuseImageKey = previousImageSend
        && !previousImageSend.accepted
        && previousImageSend.threadId === threadId
        && previousImageSend.fingerprint === imageFingerprint;
      const imageIdempotencyKey = reuseImageKey
        ? previousImageSend.key
        : stableRequestId(threadId, `${imageFingerprint}::${crypto.randomUUID()}`);
      pendingImageSendRef.current = {
        threadId,
        fingerprint: imageFingerprint,
        key: imageIdempotencyKey,
        accepted: false,
      };

      const imageTry = text.trim() ? await saiosRpc<{
        handled: boolean;
        deduped?: boolean;
        inFlight?: boolean;
        needsClarification?: boolean;
        reconcilePending?: boolean;
        message?: string;
        threads?: DialogueThread[];
      }>("saios_dialogue_try_image", {
        args: {
          threadId,
          ...imageRequest,
          idempotencyKey: imageIdempotencyKey,
          ratio: null,
          count: null,
          longEdge: 1024,
          forceImage: false,
        },
      }) : { handled: false as const };
      if (imageTry.threads) setThreads(imageTry.threads);
      if (imageTry.handled) {
        if (imageTry.needsClarification || imageTry.reconcilePending || imageTry.inFlight) {
          setError(imageTry.message || (imageTry.inFlight
            ? "图片任务正在核对中，请稍后查看会话记录，避免重复提交。"
            : "请先选择要继续修改的图片，或补充更明确的描述。"));
          setSending(false);
          return false;
        }
        if (pendingImageSendRef.current?.key === imageIdempotencyKey) {
          pendingImageSendRef.current = { ...pendingImageSendRef.current, accepted: true };
        }
        setSending(false);
        await loadRuns(threadId);
        return true;
      }
      pendingImageSendRef.current = null;
      const visionRequest = buildChatVisionRequest(threadId, text, refs);
      const streamContent = text.trim() || (refs.length > 0 ? visionRequest.content : "");
      const response = await saiosRpc<{
        idempotentHit?: boolean;
        streamId?: string;
        runId?: string;
        messageId?: string;
        threads: DialogueThread[];
      }>("saios_dialogue_stream_start", {
        threadId,
        content: streamContent,
        attachedImages: visionRequest.attachedImages,
        ...(thread?.agentId === "auto" && modelSelectionSource !== "explicit" ? {} : { model }),
        ...(skill ? { skillId: skill } : thread?.agentId ? {} : { clearSkill: true }),
        useKnowledge: knowledge,
        projectId: thread?.projectId ?? null,
        workKey: thread?.workKey ?? null,
        idempotencyKey: visionRequest.idempotencyKey,
      });
      setThreads(response.threads ?? []);
      if (thread?.agentId === "auto" && modelSelectionSource !== "explicit") {
        const routedThread = response.threads?.find((item) => item.id === threadId);
        const routedModel = routedThread?.model;
        setModel(routedModel && models.some((item) => item.id === routedModel) ? routedModel : primaryChatModel);
      }
      if (response.idempotentHit || !response.streamId || !response.runId || !response.messageId) {
        setSending(false);
        await loadRuns(threadId);
        return true;
      }
      attachStream({
        threadId,
        streamId: response.streamId,
        runId: response.runId,
        messageId: response.messageId,
      });
      return true;
    } catch (cause) {
      setSending(false);
      setError(cause instanceof Error ? cause.message : String(cause));
      await loadThreads().catch(() => {});
      return false;
    }
  }, [attachStream, bindPendingDialogueContext, bots, createThread, initialBotId, knowledge, loadRuns, loadThreads, loading, model, modelSelectionSource, models, primaryChatModel, sending, skill, threads]);

  const stopStream = useCallback(async () => {
    const active = activeStreamRef.current;
    if (!active) return;
    try {
      await saiosRpc("saios_dialogue_stream_stop", { streamId: active.streamId });
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? `停止请求失败：${cause.message}` : "停止请求失败");
    }
  }, []);

  const openThread = useCallback((threadId: string) => {
    if (sending) {
      setError("当前对话仍在生成，请先等待回复完成或停止生成，再切换对话。");
      return;
    }
    clearActiveStream();
    selectedThreadRef.current = threadId;
    setSelectedThreadId(threadId);
    setDrawerOpen(false);
    const applyThreadModel = (thread?: DialogueThread) => {
      const selection = modelSelectionForDialogueThread(thread, bots, models.map((item) => item.id), primaryChatModel);
      setModel(selection.model);
      setModelSelectionSource(selection.source);
      setSkill(thread?.skillId ?? "");
    };
    applyThreadModel(threads.find((thread) => thread.id === threadId));
    void Promise.all([
      loadThreads(threadId).then((next) => applyThreadModel(next.find((thread) => thread.id === threadId))),
      loadRuns(threadId),
    ]).catch((cause) => {
      setError(cause instanceof Error ? cause.message : String(cause));
    });
  }, [bots, clearActiveStream, loadRuns, loadThreads, models, primaryChatModel, sending, threads]);

  const bindContext = useCallback(async (projectId: string, workKey: string) => {
    if (!activeThread || binding) return;
    setBinding(true);
    setError("");
    try {
      const response = await saiosRpc<{ threads: DialogueThread[] }>("saios_dialogue_bind_context", {
        threadId: activeThread.id,
        projectId: projectId || null,
        workKey: workKey || null,
      });
      setThreads(response.threads ?? []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBinding(false);
    }
  }, [activeThread, binding]);

  const selectView = (view: ViewKey) => { void changeView(view); };
  const usePromptInChat = useCallback((text: string) => {
    void changeView("chat").then((allowed) => {
      if (allowed) setPromptPrefill({ id: crypto.randomUUID(), text });
    });
  }, [changeView]);
  const acknowledgePromptPrefill = useCallback((id: string) => {
    setPromptPrefill((current) => current?.id === id ? null : current);
  }, []);
  const acknowledgeReferencePrefill = useCallback((id: string) => {
    setReferencePrefill((current) => current?.id === id ? null : current);
  }, []);
  const acknowledgeReferenceSetPrefill = useCallback((id: string) => {
    setReferenceSetPrefill((current) => current?.id === id ? null : current);
  }, []);
  const useImageInspirationInChat = useCallback((refs: ChatImageReference[], prompt: string) => {
    setReferenceSetPrefill({ id: crypto.randomUUID(), refs });
    setPromptPrefill({ id: crypto.randomUUID(), text: prompt });
    void changeView("chat");
  }, [changeView]);

  const handleShellNavigate = useCallback((page: string) => {
    if (isEmbeddedShellPage(page)) {
      const returnView = activeView === "workspace"
        ? workspaceReturnView
        : activeView === "works" || activeView === "inspire" || activeView === "roundtable" || activeView === "image-inspiration" || activeView === "settings"
          ? activeView
          : "chat";
      void openWorkspace(page, undefined, returnView);
      return;
    }
    if (page === "home") {
      void changeView("chat");
      return;
    }
    if (page === "handraw") {
      const ctx = consumePageContext<{ tab?: string }>("handraw");
      jumpToHandraw({
        tab: ctx?.tab === "article" || ctx?.tab === "studio" || ctx?.tab === "series" || ctx?.tab === "annotate"
          ? ctx.tab
          : "atlas",
      });
      return;
    }
    if (page === "dialogue") {
      void changeView("chat").then(async (allowed) => {
        if (!allowed) return;
        const rawContext = consumePageContext<Record<string, unknown>>("dialogue");
        const context = normalizeDialogueHandoff(rawContext);
        if (!context) return;
        const threadId = context.threadId;
        if (threadId) {
          if (sending && threadId !== selectedThreadRef.current) {
            storePageContext("dialogue", rawContext ?? {});
            setError("当前对话仍在生成，请等回复完成后再切换到指定会话。");
            return;
          }
          const latestThreads = await loadThreads(threadId);
          if (!latestThreads.some((thread) => thread.id === threadId)) {
            setError("要返回的对话已不存在；来源页面提供的提示词和项目上下文仍可重新发送。");
            if (context.prompt) setPromptPrefill({ id: crypto.randomUUID(), text: context.prompt });
            return;
          }
          selectedThreadRef.current = threadId;
          setSelectedThreadId(threadId);
          await loadRuns(threadId);
        }
        const activeId = threadId ?? selectedThreadRef.current;
        const binding = context.projectId || context.workKey
          ? { projectId: context.projectId ?? "", workKey: context.workKey ?? "" }
          : null;
        if (binding && activeId) {
          const result = await saiosRpc<{ threads?: DialogueThread[] }>("saios_dialogue_bind_context", {
            threadId: activeId,
            projectId: binding.projectId || null,
            workKey: binding.workKey || null,
          });
          if (result.threads) setThreads(result.threads);
        } else if (binding) {
          pendingDialogueBindingRef.current = binding;
        }
        if (context.prompt) setPromptPrefill({ id: crypto.randomUUID(), text: context.prompt });
        if (context.skillId) setSkill(context.skillId);
      }).catch((cause) => {
        setError(cause instanceof Error ? `返回对话时恢复上下文失败：${cause.message}` : "返回对话时恢复上下文失败。请重试。");
      });
      return;
    }
    if (page === "browser") {
      const ctx = consumePageContext<Omit<BrowserHandoffPayload, "nonce">>("browser");
      if (ctx) {
        openInBrowser(ctx);
      } else {
        setBrowserMounted(true);
        void changeView("browser");
      }
      return;
    }
    if (page === "works" || page === "inspire" || page === "roundtable" || page === "image-inspiration" || page === "settings") {
      void changeView(page);
      return;
    }
    void (async () => {
      if (activeView === "workspace" && !(await canLeaveCurrentPage())) return;
      void navigate({ to: "/$pageId", params: { pageId: page } });
    })();
  }, [activeView, changeView, loadRuns, loadThreads, navigate, openInBrowser, openWorkspace, sending, workspaceReturnView]);

  useEffect(() => {
    const onNavigate = (event: Event) => {
      const page = (event as CustomEvent<string>).detail;
      if (page) handleShellNavigate(page);
    };
    window.addEventListener("saios:navigate", onNavigate);
    return () => window.removeEventListener("saios:navigate", onNavigate);
  }, [handleShellNavigate]);
  const quoteMediaForEdit = useCallback(async (item: DialogueMediaItem, messageId: string) => {
    const thread = activeThread;
    if (!thread?.id || (item.kind !== "image" && item.kind !== "video") || !item.filePath) return;
    try {
      const result = await saiosRpc<{ threads?: DialogueThread[] }>("saios_dialogue_set_active_target", {
        threadId: thread.id,
        messageId,
        mediaId: item.id,
      });
      if (result.threads) setThreads(result.threads);
      if (selectedThreadRef.current !== thread.id) return;
      if (item.kind === "image") {
        const label = item.batchNo && item.batchNo > 1 ? `第 ${item.index} 张 · v${item.batchNo}` : `第 ${item.index} 张`;
        setReferencePrefill({ id: crypto.randomUUID(), path: item.filePath, label, messageId, mediaId: item.id });
      } else {
        setClearReferences({ id: crypto.randomUUID() });
        setPromptPrefill({ id: crypto.randomUUID(), text: "镜头再慢一点" });
      }
      setActiveView("chat");
      setDrawerOpen(false);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? `无法引用这张图片：${cause.message}` : "无法引用这张图片，请刷新会话后重试。");
    }
  }, [activeThread]);
  const generateVideoFromImage = useCallback(async (item: DialogueMediaItem, messageId: string) => {
    const thread = activeThread;
    if (!thread?.id || item.kind !== "image" || !item.filePath) return;
    try {
      const result = await saiosRpc<{ threads?: DialogueThread[] }>("saios_dialogue_set_active_target", {
        threadId: thread.id,
        messageId,
        mediaId: item.id,
      });
      if (result.threads) setThreads(result.threads);
      if (selectedThreadRef.current !== thread.id) return;
      setReferencePrefill({
        id: crypto.randomUUID(),
        path: item.filePath,
        label: `第 ${item.index} 张`,
        messageId,
        mediaId: item.id,
      });
      setPromptPrefill({ id: crypto.randomUUID(), text: "把这张做成 5 秒视频，镜头慢慢推进" });
      setVideoActionCard(null);
      setActiveView("chat");
      setDrawerOpen(false);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? `无法选择视频源图：${cause.message}` : "无法选择视频源图，请刷新会话后重试。");
    }
  }, [activeThread]);
  const selectVideoCandidate = useCallback(async (reference: ChatImageReference) => {
    const thread = activeThread;
    if (!thread?.id || !reference.messageId || !reference.mediaId) return true;
    try {
      const result = await saiosRpc<{ threads?: DialogueThread[] }>("saios_dialogue_set_active_target", {
        threadId: thread.id,
        messageId: reference.messageId,
        mediaId: reference.mediaId,
      });
      if (result.threads) setThreads(result.threads);
      return selectedThreadRef.current === thread.id;
    } catch (cause) {
      setError(cause instanceof Error ? `无法锁定视频源图：${cause.message}` : "无法锁定视频源图，请刷新会话后重试。");
      return false;
    }
  }, [activeThread]);
  const openSystemSettings = () => {
    void changeView("settings");
  };
  const navigateFromVideoCard = useCallback((pageId: "settings" | "operator") => {
    if (pageId === "settings") {
      void changeView("settings");
      return;
    }
    handleShellNavigate(pageId);
  }, [changeView, handleShellNavigate]);
  const openVideoSettings = useCallback(() => navigateFromVideoCard("settings"), [navigateFromVideoCard]);
  const openVideoApproval = useCallback(() => navigateFromVideoCard("operator"), [navigateFromVideoCard]);
  const reconcileVideoSubmission = useCallback(async () => {
    if (!activeThread) return;
    try {
      const pendingCount = await syncThreadMedia(activeThread.id);
      await loadThreads(activeThread.id);
      if (!pendingCount) setVideoActionCard(null);
      else setError("仍有媒体任务待对账，请稍后再检查；不要重复提交同一请求。");
    } catch (cause) {
      setError(cause instanceof Error ? `检查视频任务失败：${cause.message}` : "检查视频任务失败，请稍后重试。");
    }
  }, [activeThread, loadThreads, syncThreadMedia]);

  const resolveApprovalTicket = useCallback(async (ticket: DialogueApprovalTicket, approved: boolean) => {
    if (busyTicketId) return;
    setBusyTicketId(ticket.ticketId);
    setError("");
    try {
      const response = await saiosRpc<{ threads: DialogueThread[] }>("saios_dialogue_resolve_approval", {
        ticketId: ticket.ticketId,
        approved,
      });
      setThreads(response.threads ?? []);
      if (activeThreadId) {
        await loadRuns(activeThreadId);
        if (activeThreadProjectId) {
          void loadPendingImageJobs(activeThreadId, activeThreadProjectId, activeThreadWorkKey);
        }
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusyTicketId("");
    }
  }, [activeThreadId, activeThreadProjectId, activeThreadWorkKey, busyTicketId, loadPendingImageJobs, loadRuns]);

  const retryVideoDownload = useCallback(async (item: DialogueMediaItem) => {
    if (!activeThreadId) return;
    setError("");
    try {
      const response = await saiosRpc<{ threads?: DialogueThread[] }>("saios_dialogue_retry_video_download", {
        threadId: activeThreadId,
        mediaId: item.id,
      });
      if (response.threads) setThreads(response.threads);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [activeThreadId]);

  const retryMediaItem = useCallback(async (item: DialogueMediaItem) => {
    if (!activeThreadId || sending) return;
    setSending(true);
    setError("");
    try {
      if (item.kind === "video") {
        const response = await saiosRpc<{ threads?: DialogueThread[] }>("saios_dialogue_try_video", {
          args: {
            threadId: activeThreadId,
            content: item.editInstruction || item.prompt,
            attachedImages: item.sourceImagePath ? [item.sourceImagePath] : [],
            attachedLabel: item.sourceLabel ?? null,
            durationSecs: item.durationSecs ?? 5,
            ratio: item.ratio || null,
            forceVideo: true,
            idempotencyKey: `retry-vid-${item.id}-${Date.now()}`,
          },
        });
        if (response.threads) setThreads(response.threads);
      } else {
        const response = await saiosRpc<{ threads?: DialogueThread[] }>("saios_dialogue_try_image", {
          args: {
            threadId: activeThreadId,
            content: item.prompt,
            attachedImages: item.sourceImagePath ? [item.sourceImagePath] : [],
            attachedLabel: item.sourceLabel ?? null,
            ratio: item.ratio,
            count: 1,
            longEdge: item.longEdge,
            forceImage: true,
            idempotencyKey: `retry-${item.id}-${Date.now()}`,
          },
        });
        if (response.threads) setThreads(response.threads);
      }
      await loadRuns(activeThreadId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSending(false);
    }
  }, [activeThreadId, loadRuns, sending]);

  const openPendingImageWorkspace = useCallback((job: DialoguePendingImageJob) => {
    const target = buildPendingImageJobWorkspaceNav(job);
    void openWorkspace(target.page, target.context, "chat");
  }, [openWorkspace]);

  const paletteCommands = useMemo<Command[]>(() => {
    const navCommands: Command[] = [
      {
        id: "quickshot-open",
        label: "⚡ 打开手绘快门（Quick Shot）",
        hint: "Alt+Space",
        icon: "zap",
        run: () => {
          setQuickShotTheme("");
          setQuickShotOpen(true);
        },
      },
      { id: "nav-chat", label: "切换到「对话」", hint: "主入口", icon: "chat", run: () => { void changeView("chat"); } },
      { id: "nav-autocut", label: "打开「视频剪辑」", hint: "去静音/时间线/AI受控剪辑", icon: "scissors", run: () => { void changeView("autocut"); } },
      { id: "nav-story", label: "切换到「剧集」", hint: "故事转视频", icon: "film", run: () => { void changeView("story-video"); } },
      { id: "nav-checkup", label: "给剧集做体检", hint: "黑帧/冻帧/响度/内容质检", icon: "check", run: () => { setCheckupRequestNonce((value) => value + 1); void changeView("story-video"); } },
      { id: "nav-handraw-atlas", label: "画册 · 风格画册（221 画风 / 骰子 / 对比台）", hint: "画册", icon: "palette", run: () => jumpToHandraw({ tab: "atlas" }) },
      { id: "nav-handraw-studio", label: "画册 · 配方创作台（双风融合 / 一键生图）", hint: "画册", icon: "sparkle", run: () => jumpToHandraw({ tab: "studio" }) },
      { id: "nav-handraw-series", label: "画册 · 系列图批量工厂", hint: "画册", icon: "layers", run: () => jumpToHandraw({ tab: "series" }) },
      { id: "nav-handraw-article", label: "画册 · 文章配图流水线", hint: "画册", icon: "edit", run: () => jumpToHandraw({ tab: "article" }) },
      { id: "nav-handraw-annotate", label: "画册 · 批注改图与版本时间线", hint: "画册", icon: "history", run: () => jumpToHandraw({ tab: "annotate" }) },
      { id: "nav-browser", label: "打开「内置浏览器」（持久登录态 / AI 直接执行）", hint: "浏览器", icon: "globe", run: () => { void changeView("browser"); } },
      ...BUILTIN_BROWSER_BOOKMARKS.map((bm) => ({
        id: `browser-${bm.id}`,
        label: `内置浏览器 · 打开 ${bm.name}`,
        hint: bm.category,
        icon: "globe",
        run: () => openInBrowser({ targetUrl: bm.url, sourceLabel: bm.name }),
      })),
      { id: "nav-works", label: "切换到「作品」", hint: "作品集", icon: "image", run: () => { void changeView("works"); } },
      { id: "nav-roundtable", label: "打开「每日探讨 · 组织圆桌」", hint: "每日思考", icon: "users", run: () => { void changeView("roundtable"); } },
      { id: "nav-inspire", label: "切换到「灵感」", hint: "灵感库", icon: "leaf", run: () => { void changeView("inspire"); } },
      { id: "nav-image-inspiration", label: "打开「美图收藏」", hint: "视觉参考", icon: "sparkle", run: () => { void changeView("image-inspiration"); } },
      { id: "nav-settings", label: "打开系统与模型设置", hint: "设置", icon: "sliders", run: () => { openSystemSettings(); } },
    ];
    const recipeCommands: Command[] = listAllRecipes().map((r) => ({
      id: `recipe-${r.id}`,
      label: `配方 · ${r.name}`,
      hint: `${r.config.styleId} · ${r.config.ratio}`,
      icon: "star",
      run: () => jumpToHandraw({ tab: "studio", recipeId: r.id }),
    }));
    const styleCommands: Command[] = HANDRAW_STYLES.map((s) => ({
      id: `style-${s.id}`,
      label: `画风 ${s.id} · ${s.enName}`,
      hint: s.reference || s.category,
      icon: "palette",
      run: () => jumpToHandraw({ tab: "studio", styleId: s.id }),
    }));
    const layoutCommands: Command[] = HANDRAW_LAYOUTS.map((l) => ({
      id: `layout-${l.id}`,
      label: `图型 ${l.id} · ${l.zhName}`,
      hint: l.category,
      icon: "layers",
      run: () => jumpToHandraw({ tab: "studio", layoutId: l.id }),
    }));
    const colorCommands: Command[] = HANDRAW_COLORS.map((c) => ({
      id: `color-${c.id}`,
      label: `配色 ${c.id} · ${c.zhName}`,
      hint: c.category,
      icon: "sparkle",
      run: () => jumpToHandraw({ tab: "studio", colorId: c.id }),
    }));
    const toneCommands: Command[] = HANDRAW_TONES.map((t) => ({
      id: `tone-${t.id}`,
      label: `影调 ${t.id} · ${t.zhName}`,
      hint: t.category,
      icon: "eye",
      run: () => jumpToHandraw({ tab: "studio", toneId: t.id }),
    }));
    return [
      ...navCommands,
      ...recipeCommands,
      ...styleCommands,
      ...layoutCommands,
      ...colorCommands,
      ...toneCommands,
    ];
  }, [changeView, jumpToHandraw, openInBrowser, openSystemSettings]);

  const resolvePaletteQueryCommand = useCallback((query: string): Command | null => {
    const bm = query.match(/^\/(?:打开|浏览|网址|open|web)\s+(.+)$/i);
    if (bm) {
      const target = bm[1].trim();
      if (target) {
        return {
          id: "dynamic-browser-open",
          label: `🌐 在内置浏览器中打开：「${target}」`,
          hint: "Enter 立即打开",
          icon: "globe",
          run: () => openInBrowser({ targetUrl: target, sourceLabel: "命令面板" }),
        };
      }
    }
    const m = query.match(/^\/(?:封面|快门|画|handraw)\s+(.+)$/i);
    if (!m) return null;
    const topic = m[1].trim();
    if (!topic) return null;
    return {
      id: "dynamic-quickshot",
      label: `⚡ 用手绘快门立即生成：「${topic}」`,
      hint: "Enter 立即打开快门",
      icon: "zap",
      run: () => {
        setQuickShotTheme(topic);
        setQuickShotOpen(true);
      },
    };
  }, [openInBrowser]);

  const selectedModel = models.find((item) => item.id === model);
  const runtimeLabel = selectedModel?.name || model.split("/").pop() || "自动选择模型";
  const runtimeOnline = selectedModel?.online ?? false;
  const runtimeStatus = sending
    ? "生成中"
    : selectedModel
      ? runtimeOnline ? "模型已连接" : "模型未连接"
      : magpieOnline ? "网关在线，暂无可选模型" : "暂无可选模型";
  if (loading) {
    return <div className="paper-bg flex h-screen items-center justify-center text-ink-2">正在连接云章对话…</div>;
  }

  return (
    <div className="paper-bg yuncai-live-dialogue flex h-screen w-full overflow-hidden text-ink">
      <div className="hidden md:flex md:h-full md:shrink-0">
        <Sidebar view={activeView} setView={selectView} projects={[]} currentId={selectedThreadId} onOpen={(id) => { void changeView("chat").then((allowed) => { if (allowed) openThread(id); }); }} onNew={() => { void changeView("creator-flow"); }} onOpenSettings={openSystemSettings} busy={sending} worksCount={worksCount} availableViews={["roundtable", "inspire", "creator-flow", "autocut", "works", "browser"]} runtimeLabel={runtimeLabel} runtimeStatus={runtimeStatus} runtimeOnline={runtimeOnline} />
      </div>
      {drawerOpen && <div className="fixed inset-0 z-40 md:hidden"><div className="absolute inset-0 bg-ink/30 backdrop-blur-sm" onClick={() => setDrawerOpen(false)} /><div className="rise relative h-full w-[256px]"><Sidebar view={activeView} setView={selectView} projects={[]} currentId={selectedThreadId} onOpen={(id) => { void changeView("chat").then((allowed) => { if (allowed) openThread(id); }); }} onNew={() => { void changeView("creator-flow"); }} onOpenSettings={openSystemSettings} busy={sending} worksCount={worksCount} availableViews={["roundtable", "inspire", "creator-flow", "autocut", "works", "browser"]} runtimeLabel={runtimeLabel} runtimeStatus={runtimeStatus} runtimeOnline={runtimeOnline} /></div></div>}
      <main className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
        {worksMounted && <div className={`h-full min-h-0 min-w-0 flex-1 ${activeView === "works" ? "flex" : "hidden"}`}><LiveWorksPage active={activeView === "works"} onReturnToChat={() => { void changeView("creator-flow"); }} onCountChange={setWorksCount} creatorDraftsNonce={creatorDraftsNonce} onOpenEditorialDeck={(id) => {
          setCreatorFlowMounted(true);
          setStudioMode("editorial");
          setEditorialIncomingDeck({ id, nonce: crypto.randomUUID() });
          void changeView("creator-flow");
        }} onOpenCreatorDraft={(id) => {
          setCreatorFlowMounted(true);
          setStudioMode("legacy-video");
          setCreatorIncomingDraft({ id, nonce: crypto.randomUUID() });
          void changeView("creator-flow");
        }} onPublishCreatorDraft={(draft) => {
          const isDouyin = draft.primaryPlatform === "douyin";
          const targetUrl = isDouyin
            ? "https://creator.douyin.com/creator-micro/content/upload"
            : "https://creator.xiaohongshu.com/publish/publish";
          const title = isDouyin ? draft.plan.platformCopy.douyin.title : draft.plan.platformCopy.xhs.title;
          const body = isDouyin
            ? `${draft.plan.platformCopy.douyin.caption}\n\n${draft.plan.platformCopy.douyin.tags.map((t) => `#${t}`).join(" ")}`
            : `${draft.plan.platformCopy.xhs.body}\n\n${draft.plan.platformCopy.xhs.tags.map((t) => `#${t}`).join(" ")}`;
          const files = [
            ...(draft.lastVideoPath ? [draft.lastVideoPath] : []),
            ...(draft.lastCoverPath ? [draft.lastCoverPath] : []),
          ];
          openInBrowser({
            title,
            body,
            files,
            targetUrl,
            goal: "将创作工坊成品填入发布草稿箱（请人工核对后再发布）",
            autoRun: false,
            sourceLabel: "作品资产 · 创作工坊成片",
            openTab: "agent",
          });
        }} onAutoSyncAnalytics={(platform) => {
          const preset = getAnalyticsSyncPreset(platform);
          openInBrowser({
            targetUrl: preset.targetUrl,
            goal: preset.goal,
            autoRun: true,
            sourceLabel: preset.sourceLabel,
            openTab: "agent",
          });
        }} onResume={(work) => {
          const videoPath = typeof work.resumeContext?.videoPath === "string" ? work.resumeContext.videoPath : "";
          if (work.medium === "video" && videoPath) {
            setPreviewKind("video");
            setPreviewPath(saiosAssetUrl(videoPath));
            return;
          }
          if (work.medium === "image" && work.previewPath) {
            setReferenceSetPrefill({
              id: crypto.randomUUID(),
              refs: [{
                name: work.title || "已保存图片",
                path: work.previewPath,
                url: saiosAssetUrl(work.previewPath),
              }],
            });
            void changeView("chat");
            return;
          }
          if (work.medium === "dialogue" && typeof work.resumeContext?.sessionId === "string") {
            setSelectedThreadId(work.resumeContext.sessionId);
            void changeView("chat");
            return;
          }
          if (
            work.medium === "video-project" &&
            work.resumeContext?.videoMode === "autocut" &&
            typeof work.resumeContext?.videoProjectId === "string"
          ) {
            setAutoCutMounted(true);
            setAutoCutIncomingProject({
              id: work.resumeContext.videoProjectId,
              nonce: crypto.randomUUID(),
            });
            void changeView("autocut");
            return;
          }
          if (isEmbeddedShellPage(work.targetPage)) {
            void openWorkspace(work.targetPage, work.resumeContext, "works");
            return;
          }
          if (work.projectId || work.workKey) {
            void bindContext(work.projectId ?? "", work.workKey);
          }
          void changeView("chat");
        }} /></div>}
        {creatorFlowMounted && (
          <div className={`h-full min-h-0 min-w-0 flex-1 ${activeView === "creator-flow" ? "flex" : "hidden"}`}>
            {studioMode === "editorial" ? (
              <LiveEditorialStudioPage
                active={activeView === "creator-flow"}
                incomingTopic={creatorIncomingTopic}
                incomingDeckId={editorialIncomingDeck}
                onSendToBrowser={openInBrowser}
                onSendToNleProject={sendProjectToNle}
                onSwitchToLegacyVideo={() => setStudioMode("legacy-video")}
                onDecksChanged={() => setCreatorDraftsNonce((n) => n + 1)}
              />
            ) : (
              <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
                <div className="flex h-9 shrink-0 items-center justify-between border-b border-[#E5E1D8] bg-[#FAF8F4] px-4 text-[11.5px]">
                  <span className="text-[#777B83]">当前处于旧版短视频分镜工坊（备用）</span>
                  <button
                    type="button"
                    onClick={() => setStudioMode("editorial")}
                    className="rounded-md bg-[#17191D] px-2.5 py-0.5 text-[11px] font-medium text-white hover:opacity-90"
                  >
                    返回新版杂志图文工坊 →
                  </button>
                </div>
                <div className="min-h-0 flex-1 overflow-hidden">
                  <LiveCreatorFlowPage
                    active={activeView === "creator-flow"}
                    onOpenSettings={openSystemSettings}
                    onSendToBrowser={openInBrowser}
                    incomingTopic={creatorIncomingTopic}
                    incomingDraftId={creatorIncomingDraft}
                    onDraftsChanged={() => setCreatorDraftsNonce((n) => n + 1)}
                  />
                </div>
              </div>
            )}
          </div>
        )}
        {autoCutMounted && (
          <div className={`h-full min-h-0 min-w-0 flex-1 ${activeView === "autocut" ? "flex" : "hidden"}`}>
            <VideoOsWorkspace
              active={activeView === "autocut"}
              incomingProjectId={autoCutIncomingProject}
              incomingVideoPath={autoCutIncomingVideo}
              incomingMediaBatch={autoCutIncomingBatch}
              incomingNleProject={autoCutIncomingNle}
              onProjectsChanged={() => setCreatorDraftsNonce((n) => n + 1)}
              onOpenSettings={openSystemSettings}
              onSendToBrowser={openInBrowser}
            />
          </div>
        )}
        {storyVideoMounted && <div className={`h-full min-h-0 min-w-0 flex-1 ${activeView === "story-video" ? "flex" : "hidden"}`}><LiveStoryVideoPage active={activeView === "story-video"} onOpenSettings={openSystemSettings} incomingStylePreset={storyStylePreset} openCheckupNonce={checkupRequestNonce} onSendToBrowser={openInBrowser} onSendToNleProject={sendProjectToNle} /></div>}
        {handrawMounted && <div className={`h-full min-h-0 min-w-0 flex-1 ${activeView === "handraw" ? "flex" : "hidden"}`}><LiveHandrawPage incomingFocus={handrawFocus} worksSyncNonce={handrawWorksSyncNonce} onOpenQuickShot={() => { setQuickShotTheme(""); setQuickShotOpen(true); }} onOpenPalette={() => setPaletteOpen(true)} onUsePromptInChat={usePromptInChat} onApplyStoryStyle={applyHandrawStyleToStory} onSendToBrowser={openInBrowser} onQueueUpdated={handleBrowserQueueUpdated} /></div>}
        {browserMounted && <div className={`h-full min-h-0 min-w-0 flex-1 ${activeView === "browser" ? "flex" : "hidden"}`}><LiveBrowserPage active={activeView === "browser"} obscured={paletteOpen || quickShotOpen || drawerOpen || Boolean(previewPath)} incomingHandoff={browserHandoff} queueSyncNonce={browserQueueSyncNonce} onImportMediaToVideoOs={(filePath, fileName) => {
          setAutoCutMounted(true);
          setAutoCutIncomingVideo({ path: filePath, title: fileName, nonce: crypto.randomUUID() });
          void changeView("autocut");
        }} onBatchImportToVideoOs={(items, autoMashup) => {
          setAutoCutMounted(true);
          setAutoCutIncomingBatch({ items, autoMashup, nonce: crypto.randomUUID() });
          void changeView("autocut");
        }} onSendSummaryToChat={(summary) => {
          setCreatorFlowMounted(true);
          setCreatorIncomingTopic({
            topicId: `browser-${Date.now()}`,
            title: summary.slice(0, 60),
            summary,
            hook: summary.slice(0, 30),
            category: "热点观点",
            platform: "douyin",
            sourceLabel: "04 平台发布浏览器",
            nonce: crypto.randomUUID(),
          });
          void changeView("creator-flow");
        }} /></div>}
        {roundtableMounted && (
          <div className={`h-full min-h-0 min-w-0 flex-1 ${activeView === "roundtable" ? "flex" : "hidden"}`}>
            <DailyRoundtablePage
              onHandoffToEditorial={(context) => {
                setCreatorFlowMounted(true);
                setStudioMode("editorial");
                setCreatorIncomingTopic(context);
                void changeView("creator-flow");
              }}
              onHandoffToVideoOs={sendProjectToNle}
              onOpenSettings={openSystemSettings}
            />
          </div>
        )}
        {inspireMounted && (
          <div className={`h-full min-h-0 min-w-0 flex-1 ${activeView === "inspire" ? "flex" : "hidden"}`}>
            <TopicDiscoveryPage
              onStartShortVideo={(context) => {
                setCreatorFlowMounted(true);
                setStudioMode("editorial");
                setCreatorIncomingTopic(context);
                void changeView("creator-flow");
              }}
              onOpenSettings={openSystemSettings}
            />
          </div>
        )}
        {imageInspirationMounted && <div className={`h-full min-h-0 min-w-0 flex-1 ${activeView === "image-inspiration" ? "flex" : "hidden"}`}><LiveImageInspirationPage onReturnToChat={() => { void changeView("chat"); }} onUseImages={useImageInspirationInChat} /></div>}
        {workspaceTarget && activeView === "workspace" && <div className="flex h-full min-h-0 min-w-0 flex-1"><LiveWorkspaceView key={`${workspaceTarget}-${workspaceSessionKey}`} page={workspaceTarget} returnLabel={workspaceReturnView === "works" ? "作品" : workspaceReturnView === "inspire" ? "灵感" : workspaceReturnView === "image-inspiration" ? "美图" : workspaceReturnView === "settings" ? "设置" : "对话"} onBack={() => { void changeView(workspaceReturnView); }} /></div>}
        {settingsMounted && (
          <div className={`yuncai-live-settings h-full min-h-0 min-w-0 flex-1 overflow-y-auto px-3 py-4 md:px-6 md:py-5 ${activeView === "settings" ? "flex" : "hidden"}`}>
            <Suspense fallback={<div className="grid min-h-64 flex-1 place-items-center text-[13px] text-ink-2">正在打开系统设置…</div>}>
              <SaiosSettingsPage
                onModelsChanged={refreshModelsAfterSettings}
                onNavigate={handleShellNavigate}
              />
            </Suspense>
          </div>
        )}
        <div className={`h-full min-h-0 min-w-0 flex-1 ${activeView === "chat" ? "flex" : "hidden"}`}>
        <ChatView
          project={currentProject}
          locks={[]}
          params={{ variation: 0, light: 0, consistency: 0 }}
          busy={sending}
          inspectorOpen={inspectorOpen}
          onToggleInspector={() => setInspectorOpen((open) => !open)}
          onOpenPalette={() => setPaletteOpen(true)}
          onOpenDrawer={() => setDrawerOpen(true)}
          onOpenInspirations={() => { void changeView("inspire"); }}
          prefill={promptPrefill}
          onPrefillApplied={acknowledgePromptPrefill}
          referencePrefill={referencePrefill}
          onReferencePrefillApplied={acknowledgeReferencePrefill}
          referenceSetPrefill={referenceSetPrefill}
          onReferenceSetPrefillApplied={acknowledgeReferenceSetPrefill}
          clearReferences={clearReferences}
          pendingImageJobsBanner={<>
            {sourceThread && (
              <div className="mb-3 rounded-xl border border-line bg-paper-2 px-4 py-2 text-xs text-ink-2">
                来自 {botById.get(activeThread?.handoffFromBotId ?? "")?.name ?? "其他 Bot"} 的交接
                <button type="button" className="ml-2 underline underline-offset-4 hover:text-ink" onClick={() => openThread(sourceThread.id)}>
                  返回来源对话
                </button>
              </div>
            )}
            {visiblePendingImageJobs ? (
            <PendingImageJobsBanner
              data={visiblePendingImageJobs}
              refreshing={refreshingPendingJobs}
              onRefresh={() => {
                if (activeThreadId && activeThreadProjectId) {
                  void loadPendingImageJobs(activeThreadId, activeThreadProjectId, activeThreadWorkKey, true);
                }
              }}
              onPrefillApply={() => {
                setPromptPrefill({ id: crypto.randomUUID(), text: buildPendingImageApplyPrompt(visiblePendingImageJobs) });
              }}
              onOpenWorkspace={openPendingImageWorkspace}
            />
          ) : null}</>}
          videoActionCard={videoActionCard}
          onVideoCandidateSelected={selectVideoCandidate}
          onOpenVideoSettings={openVideoSettings}
          onOpenVideoApproval={openVideoApproval}
          onReconcileVideo={() => void reconcileVideoSubmission()}
          onDismissVideoCard={() => setVideoActionCard(null)}
          onSend={sendMessage}
          onStop={() => void stopStream()}
          error={error}
          liveMode
          allowAttachments
          persistAttachments
          onToggleSave={() => {}}
          onToggleCanon={() => {}}
          onSetActive={() => {}}
          renderMessageExtras={(message) => {
            const run = runs.find((item) => item.runId === message.runId && item.threadId === activeThread?.id);
            const handoff = message.runId ? handoffByParentRun.get(message.runId) : undefined;
            const source = run?.botId ? botById.get(run.botId) : undefined;
            const targets = source?.enabled && !run?.handoffDepth && !activeThread?.handoffDepth
              && (source.allowedDialogueTools == null || source.allowedDialogueTools.includes("handoff_to_bot"))
              ? bots.filter((bot) => bot.enabled && bot.id !== source.id
                && (!bot.allowedWorkflows?.length || bot.allowedWorkflows.includes("text")))
              : [];
            return <><DialogueMessageExtras
              key={`${message.id}-extras`}
              msg={message}
              threadId={activeThread?.id}
              busyTicketId={busyTicketId}
              task={run?.task}
              onPickProject={() => setInspectorOpen(true)}
              onResolveApproval={(ticket, approved) => { void resolveApprovalTicket(ticket, approved); }}
              onAdoptArtifact={(messageId, adopted) => {
                if (!activeThread) return;
                void saiosRpc<{ threads: DialogueThread[] }>("saios_dialogue_adopt_artifact", { threadId: activeThread.id, messageId, adopted })
                  .then((response) => setThreads(response.threads ?? []))
                  .catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)));
              }}
              onTaskResume={() => { if (message.runId) void saiosRpc("saios_dialogue_task_resume", { runId: message.runId }).then(async () => { await loadThreads(); await loadRuns(activeThread?.id ?? ""); }).catch((cause) => setError(cause instanceof Error ? cause.message : String(cause))); }}
              onTaskCancel={() => { if (message.runId) void saiosRpc("saios_dialogue_task_cancel", { runId: message.runId }).then(async () => { await loadThreads(); await loadRuns(activeThread?.id ?? ""); }).catch((cause) => setError(cause instanceof Error ? cause.message : String(cause))); }}
              onTaskSave={() => { if (message.pendingApproval) void resolveApprovalTicket(message.pendingApproval, true); }}
              onOpenTaskWork={() => {
                if (!run?.task) return;
                const target = buildTaskNavigation(run.task);
                void openWorkspace(target.page, target.context, "chat");
              }}
              activeTargetMediaId={activeThread?.activeEditTarget?.mediaId}
              onQuoteMedia={(item, messageId) => { void quoteMediaForEdit(item, messageId); }}
              onGenerateVideoFromImage={(item, messageId) => { void generateVideoFromImage(item, messageId); }}
              onRetryMedia={(item) => { void retryMediaItem(item); }}
              onRetryVideoDownload={(item) => { void retryVideoDownload(item); }}
              onReconcileMedia={() => { if (activeThread) void syncThreadMedia(activeThread.id).catch(() => {}); }}
              onCancelMedia={(item) => { if (activeThread) void saiosRpc<{ threads: DialogueThread[] }>("saios_dialogue_cancel_media", { threadId: activeThread.id, mediaId: item.id }).then((response) => setThreads(response.threads ?? [])).catch((cause) => setError(cause instanceof Error ? cause.message : String(cause))); }}
              onPreviewMedia={(item) => { if (item.filePath) { setPreviewKind(item.kind === "video" ? "video" : "image"); setPreviewPath(saiosAssetUrl(item.filePath)); } }}
            />
            {message.runId && (handoff || targets.length > 0) && (
              <BotHandoffCard
                key={message.runId}
                parentRunId={message.runId}
                targetThreadId={handoff?.id}
                targetBotId={handoff?.agentId}
                bots={botById}
                targets={targets}
                onDispatched={() => { void loadThreads().catch(() => {}); }}
                onOpen={openThread}
              />
            )}
            </>;
          }}
        />
        </div>
        <LiveInspector
          open={activeView === "chat" && inspectorOpen}
          onClose={() => setInspectorOpen(false)}
          thread={activeThread ?? undefined}
          overview={overview}
          models={models}
          skills={skills}
          online={runtimeOnline}
          busy={sending}
          model={model}
          skill={skill || (activeThread?.agentId ? currentBot?.skillId ?? "" : "")}
          knowledge={knowledge}
          onModel={(value) => { setModel(value); setModelSelectionSource("explicit"); }}
          onSkill={setSkill}
          onKnowledge={setKnowledge}
          onBind={(projectId, workKey) => void bindContext(projectId, workKey)}
          binding={binding}
        />
      </main>
      {activeView === "chat" && !inspectorOpen && <button type="button" className="fixed right-4 top-4 z-20 grid h-10 w-10 place-items-center rounded-full border border-line bg-paper/90 text-ink shadow" onClick={() => setInspectorOpen(true)} title="打开对话设置"><PanelRight className="h-4 w-4" /></button>}
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        commands={paletteCommands}
        resolveQueryCommand={resolvePaletteQueryCommand}
      />
      <HandrawQuickShotModal
        open={quickShotOpen}
        initialTheme={quickShotTheme}
        onClose={() => setQuickShotOpen(false)}
        onWorkCreated={() => setHandrawWorksSyncNonce((n) => n + 1)}
        onOpenInAnnotate={(workId) => jumpToHandraw({ tab: "annotate", workId })}
        onUsePromptInChat={usePromptInChat}
        onApplyStoryStyle={applyHandrawStyleToStory}
      />
      {previewPath && <div className="fixed inset-0 z-50 grid place-items-center bg-ink/80 p-6" onClick={() => setPreviewPath("")}><button type="button" aria-label="关闭预览" className="absolute right-5 top-5 rounded-full bg-paper p-2 text-ink"><X className="h-5 w-5" /></button>{previewKind === "video" ? <video src={previewPath} controls autoPlay className="max-h-full max-w-full rounded-xl" onClick={(event) => event.stopPropagation()} /> : <img src={previewPath} alt="对话生成的图片" className="max-h-full max-w-full rounded-xl object-contain" onClick={(event) => event.stopPropagation()} />}</div>}
    </div>
  );
}
