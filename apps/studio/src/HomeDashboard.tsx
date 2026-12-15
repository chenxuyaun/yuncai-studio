import {
  ArrowRight,
  ArrowUpRight,
  Bell,
  Bot,
  Check,
  ChevronLeft,
  Command,
  Cpu,
  Download,
  Folder,
  FolderPlus,
  LayoutGrid,
  ListChecks,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Zap,
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useNavigate, useParams } from "@tanstack/react-router";
import {
  filterWorksForBrowser,
  saveWorkProjectLink,
  WORK_MEDIUM_LABELS,
  type CrossMediaWorkspaceSnapshot,
  type WorkItem,
  type WorkMedium,
} from "./core/works/project-work.model";
import { loadCrossMediaWorkspace } from "./core/works/work-adapters";
import { canLeaveCurrentPage } from "./lib/navigation-guard";
import { createProject } from "./lib/workspace/project.model";
import "./home.css";
import "./home-chrome.css";
import "./saios/saios.css";
import "./saios/dialogue-redesign.css";
import "./saios/dialogue-source-theme.css";
import "./saios/settings-redesign.css";
import { PageErrorBoundary } from "./saios/PageErrorBoundary";
import { normalizeSaiosPageId, type SaiosPageId } from "./saios/saios-types";
import {
  type AgentOsOverview,
  type DshSkillEntry,
  type JobRecord,
  type KnowledgeDoc,
  type DialogueThread,
  type ModelRouterOverview,
  type NovelBook,
  type SystemMetrics,
  formatUnixTime,
  navigateWithContext,
  normalizeHarnessOutcomeBucket,
  saiosRpc,
  saiosAssetUrl,
  useSaiosInit,
} from "./saios/saios-api";
import { ReferenceSidebar } from "./saios/pages/dialogue/ReferenceSidebar";

const SaiosDialoguePage = lazy(() => import("./saios/pages/SaiosDialoguePage").then((m) => ({ default: m.SaiosDialoguePage })));
const WorksBrowserDialog = lazy(() => import("./components/works/works-browser-dialog.component"));
const SaiosSettingsPage = lazy(() => import("./saios/pages/SaiosSettingsPage").then((m) => ({ default: m.SaiosSettingsPage })));
const SaiosAgentPlazaPage = lazy(() => import("./saios/pages/SaiosAgentPlazaPage").then((m) => ({ default: m.SaiosAgentPlazaPage })));
const SaiosToolMarketPage = lazy(() => import("./saios/pages/SaiosToolMarketPage").then((m) => ({ default: m.SaiosToolMarketPage })));
const SaiosToolkitPage = lazy(() => import("./saios/pages/SaiosToolkitPage").then((m) => ({ default: m.SaiosToolkitPage })));
const SaiosKnowledgePage = lazy(() => import("./saios/pages/SaiosKnowledgePage").then((m) => ({ default: m.SaiosKnowledgePage })));
const SaiosTaskCenterPage = lazy(() => import("./saios/pages/SaiosTaskCenterPage").then((m) => ({ default: m.SaiosTaskCenterPage })));
const SaiosResourcePage = lazy(() => import("./saios/pages/SaiosResourcePage").then((m) => ({ default: m.SaiosResourcePage })));

// 产品收口开关：只留「对话 + 系统设置」。其余顶栏与导航保留实现但不再展示，
// 需要时可以一行改回 false 恢复（后续按需物理删除）。
const MINIMAL_SURFACE = true;

const LABEL_TO_PAGE: Record<string, SaiosPageId> = {
  首页: "home",
  对话中枢: "dialogue",
  "AI 生图": "image",
  "AI 视频": "video",
  "绘制动画": "drawing",
  "AI 音乐": "music",
  "AI 漫画": "comic",
  小说创作: "novel",
  角色卡: "character",
  智能体广场: "agents",
  智能体: "agents",
  工具集市: "tools",
  工具集: "toolkit",
  知识库: "knowledge",
  任务中心: "tasks",
  资源管理: "resources",
  系统设置: "settings",
  "AGI 运行时": "runtime",
  协同工作台: "agent-os",
  "Agent 运维": "operator",
  工作流编排: "orchestrator",
  模型路由: "model-router",
  "MCP 工具": "mcp-tools",
  知识图谱: "knowledge-graph",
  链路追踪: "trace-replay",
};

type TaskState = "running" | "completed" | "failed";
type DashboardTask = {
  id: string;
  title: string;
  kind: string;
  image: string;
  /** 真实进度（0-100）；null = 后端不报进度，显示「不确定」而不是编造百分比。 */
  progress: number | null;
  estimate: string;
  state: TaskState;
  paused?: boolean;
};



const CREATIVE_PAGE_SET = new Set<SaiosPageId>(["image", "video", "drawing", "music", "comic", "novel", "character"]);
const ROUTABLE_PAGE_SET = new Set<SaiosPageId>([
  "home", "dialogue", "image", "video", "drawing", "music", "comic", "novel", "character",
  "agents", "tools", "toolkit", "knowledge", "tasks", "resources", "settings",
]);
const ENGINE_PAGE_SET = new Set<SaiosPageId>([
  "runtime",
  "agent-os",
  "operator",
  "orchestrator",
  "model-router",
  "mcp-tools",
  "knowledge-graph",
  "trace-replay",
]);

const navSearchItems = [
  "首页", "对话中枢", "AI 生图", "AI 视频", "绘制动画", "AI 音乐", "AI 漫画",
  "小说创作", "角色卡", "工具集", "智能体广场", "工具集市", "AGI 运行时", "协同工作台",
  "Agent 运维", "工作流编排", "模型路由", "MCP 工具", "知识图谱", "链路追踪",
  "知识库", "任务中心", "资源管理", "系统设置",
];

const imageUrl = (name: string) => (name.startsWith("/") ? name : "/home/" + name);

function threadPreviewPath(thread: DialogueThread): string | null {
  for (const message of [...thread.messages].reverse()) {
    const imagePath = message.media?.find(
      (item) => item.kind === "image" && item.status === "done" && item.filePath && !item.fileMissing,
    )?.filePath;
    if (imagePath) return imagePath;
    const attachmentPath = message.attachedImages?.at(-1);
    if (attachmentPath) return attachmentPath;
  }
  return null;
}

type LiveSearchItem = { label: string; kind: string; page: SaiosPageId; ctx?: Record<string, unknown> };

const QUICK_CARDS: {
  id: SaiosPageId;
  title: string;
  subtitle: string;
  image: string;
  tone: string;
}[] = [
  { id: "image", title: "AI 生图", subtitle: "小红书/公众号贴图 · 自由生图", image: "image.webp", tone: "blue" },
  { id: "video", title: "AI 视频", subtitle: "让创意动起来", image: "video-city.webp", tone: "sky" },
  { id: "music", title: "AI 音乐", subtitle: "旋律点亮世界", image: "music.webp", tone: "violet" },
  { id: "novel", title: "小说创作", subtitle: "书写你的故事", image: "novel.webp", tone: "teal" },
  { id: "comic", title: "AI 漫画", subtitle: "一键绘出漫画", image: "comic.webp", tone: "orange" },
  { id: "character", title: "角色卡", subtitle: "角色身份锚点", image: "agent.webp", tone: "indigo" },
];

function HomeDashboard() {
  const params = useParams({ strict: false }) as { pageId?: string };
  const navigate = useNavigate();
  // 默认首页直达对话（Chat-First）；显式访问 /home 等路由仍原样可达。
  const requestedPage: SaiosPageId = params.pageId ? normalizeSaiosPageId(params.pageId) : "dialogue";
  // 对话是默认入口；真实存在的工作室路由必须可达，尤其是作品列表的“继续编辑”。
  const activePage = ROUTABLE_PAGE_SET.has(requestedPage) ? requestedPage : "dialogue";
  const [collapsed, setCollapsed] = useState(false);
  const [creativeOpen, setCreativeOpen] = useState(false);
  const [engineOpen, setEngineOpen] = useState(false);
  const [tasks, setTasks] = useState<DashboardTask[]>([]);
  const [settingsThreads, setSettingsThreads] = useState<DialogueThread[]>([]);
  const [settingsThreadsLoading, setSettingsThreadsLoading] = useState(false);
  const [settingsRouter, setSettingsRouter] = useState<ModelRouterOverview | null>(null);
  const [taskTab, setTaskTab] = useState<TaskState>("running");
  const [heroPrompt, setHeroPrompt] = useState("");
  const [workspaceSnap, setWorkspaceSnap] = useState<CrossMediaWorkspaceSnapshot | null>(null);
  const [projectFilter, setProjectFilter] = useState<string>("all");
  const [worksViewOpen, setWorksViewOpen] = useState(false);
  const [worksQuery, setWorksQuery] = useState("");
  const [worksType, setWorksType] = useState<string>("all");
  const [creatingProj, setCreatingProj] = useState(false);
  const [newProjName, setNewProjName] = useState("");
  const [pendingApprovals, setPendingApprovals] = useState(0);
  const [modelCount, setModelCount] = useState(0);
  const [liveIndex, setLiveIndex] = useState<LiveSearchItem[]>([]);
  const [search, setSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [appMenuOpen, setAppMenuOpen] = useState(false);
  const [updateOpen, setUpdateOpen] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [applyingUpdate, setApplyingUpdate] = useState(false);
  const [updateError, setUpdateError] = useState("");
  const [updateStatus, setUpdateStatus] = useState<{
    hasUpdate: boolean;
    canAutoApply: boolean;
    currentVersion: string;
    installerPath?: string | null;
    installerName?: string | null;
    installerMtimeSecs?: number | null;
    installerSizeBytes?: number | null;
    installerSha256Short?: string | null;
    reason: string;
  } | null>(null);
  const [toast, setToast] = useState("");
  const [sysMetrics, setSysMetrics] = useState<SystemMetrics | null>(null);
  const [dashboardWarning, setDashboardWarning] = useState("");
  const toastTimer = useRef<number | null>(null);
  const pollTickRef = useRef(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const topbarActionsRef = useRef<HTMLDivElement>(null);
  const sidebarNavRef = useRef<HTMLElement>(null);

  const selectPage = useCallback(
    async (target: SaiosPageId) => {
      if (!(await canLeaveCurrentPage())) return;
      if (target === "dialogue") {
        void navigate({ to: "/" });
      } else {
        void navigate({ to: "/$pageId", params: { pageId: target } });
      }
      if (CREATIVE_PAGE_SET.has(target)) setCreativeOpen(true);
      if (ENGINE_PAGE_SET.has(target)) setEngineOpen(true);
    },
    [navigate],
  );
  const setActivePage = selectPage;

  useEffect(() => {
    if (activePage !== "settings") return;
    let cancelled = false;
    setSettingsThreadsLoading(true);
    void Promise.allSettled([
      saiosRpc<{ threads: DialogueThread[] }>("saios_dialogue_list"),
      saiosRpc<ModelRouterOverview>("model_router_overview"),
    ]).then(([threadsResult, routerResult]) => {
      if (cancelled) return;
      if (threadsResult.status === "fulfilled") setSettingsThreads(threadsResult.value.threads ?? []);
      if (routerResult.status === "fulfilled") setSettingsRouter(routerResult.value);
    }).finally(() => {
      if (!cancelled) setSettingsThreadsLoading(false);
    });
    return () => { cancelled = true; };
  }, [activePage]);

  useEffect(() => {
    sidebarNavRef.current?.querySelector(".is-active")?.scrollIntoView({ block: "nearest" });
  }, [activePage, creativeOpen, engineOpen]);

  useEffect(() => {
    const onNav = (ev: Event) => {
      const target = (ev as CustomEvent<SaiosPageId>).detail;
      if (target) selectPage(target);
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "k") {
        ev.preventDefault();
        searchInputRef.current?.focus();
        setSearchOpen(true);
      } else if (ev.key === "Escape") {
        setSearchOpen(false);
        setNoticeOpen(false);
        setAppMenuOpen(false);
        setUpdateOpen(false);
      }
    };
    const onPointerDown = (ev: PointerEvent) => {
      if (
        topbarActionsRef.current &&
        ev.target instanceof Node &&
        !topbarActionsRef.current.contains(ev.target)
      ) {
        setNoticeOpen(false);
        setAppMenuOpen(false);
        setUpdateOpen(false);
      }
    };
    window.addEventListener("saios:navigate", onNav);
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("saios:navigate", onNav);
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [selectPage]);

  const refreshLocalUpdate = useCallback(async (manual = false) => {
    setCheckingUpdate(true);
    setUpdateError("");
    try {
      const res = await saiosRpc<NonNullable<typeof updateStatus>>("check_local_update");
      setUpdateStatus(res);
      if (manual) {
        setToast(res.hasUpdate ? "发现本地新版本，点击「立即静默更新并重启」即可升级！" : res.reason);
      }
    } catch (e) {
      if (manual) {
        setUpdateError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      setCheckingUpdate(false);
    }
  }, []);

  useEffect(() => {
    void refreshLocalUpdate(false);
    const onFocus = () => void refreshLocalUpdate(false);
    window.addEventListener("focus", onFocus);
    const timer = window.setInterval(() => void refreshLocalUpdate(false), 180_000);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.clearInterval(timer);
    };
  }, [refreshLocalUpdate]);

  const handleApplyLocalUpdate = useCallback(async () => {
    if (applyingUpdate) return;
    if (!(await canLeaveCurrentPage())) return;
    setApplyingUpdate(true);
    setUpdateError("");
    try {
      const res = await saiosRpc<{ launched: boolean; willExit: boolean; message: string }>("apply_local_update");
      setToast(res.message);
    } catch (e) {
      setUpdateError(e instanceof Error ? e.message : String(e));
      setApplyingUpdate(false);
    }
  }, [applyingUpdate]);

  const refreshWorks = useCallback(async () => {
    try {
      const snap = await loadCrossMediaWorkspace();
      setWorkspaceSnap(snap);
    } catch {
      // keep previous snapshot
    }
  }, []);

  /**
   * 归档/解除归档：只有本地或后端至少一处确认写入才刷新列表；
   * 两处都失败时把下拉框恢复到上一次确认值，并给出重试线索。
   */
  const assignWorkProject = useCallback(async (work: WorkItem, targetId: string | null): Promise<boolean> => {
    const result = await saveWorkProjectLink(work.workKey, targetId, work.medium);
    if (!result.persistedBackend && !result.persistedLocal) {
      setToast(`归属没有保存：${result.error ?? "本地与后端都不可用"}。已保持上一次确认结果，可稍后重试。`);
      return false;
    }
    if (!result.persistedBackend) {
      setToast(`归属已在本机保存，后端暂时不可用：${result.error ?? "后端恢复后可重试同步"}`);
    } else if (!result.persistedLocal) {
      setToast(`归属已写入后端，本机缓存失败：${result.error ?? "刷新后可能以本地缓存为准"}`);
    }
    await refreshWorks();
    return true;
  }, [refreshWorks]);

  // 回到首页时刷新作品快照；离开首页不再重复加载（避免首屏两次请求）。
  const homeWorksLoadedRef = useRef(false);
  useEffect(() => {
    if (activePage !== "home") {
      homeWorksLoadedRef.current = false;
      return;
    }
    if (homeWorksLoadedRef.current) return;
    homeWorksLoadedRef.current = true;
    void refreshWorks();
  }, [activePage, refreshWorks]);

  // 「查看全部作品」：在现有项目作品数据上按名称与类型筛选，不新增平行作品库。
  const scopedWorks = useMemo(
    () => filterWorksForBrowser(workspaceSnap?.works ?? [], { projectFilter }),
    [workspaceSnap, projectFilter],
  );

  const filteredAllWorks = useMemo(
    () => filterWorksForBrowser(workspaceSnap?.works ?? [], { projectFilter, medium: worksType as WorkMedium | "all", query: worksQuery }),
    [workspaceSnap, projectFilter, worksType, worksQuery],
  );

  const worksProjectLabel = useMemo(() => {
    if (projectFilter === "all") return "全部项目";
    if (projectFilter === "unarchived") return "未归档";
    return workspaceSnap?.projects.find((p) => p.id === projectFilter)?.name ?? "未知项目";
  }, [projectFilter, workspaceSnap]);

  const syncDashboard = useCallback(async (includeCatalog = true) => {
    // 每个面板独立结算：慢接口或单域失败不能把整页数据一起清空。
    const [sysR, jobsR, runsR, agentR, routerR, skillsR, novelsR, docsR] = await Promise.allSettled([
      saiosRpc<SystemMetrics>("system_metrics"),
      saiosRpc<JobRecord[]>("poll_jobs"),
      saiosRpc<{ runs?: { dir: string; goal?: string; task?: string; outcome?: string }[]; total?: number }>("engine_runs", { query: "limit=10" }),
      saiosRpc<AgentOsOverview>("saios_agent_os_overview"),
      includeCatalog ? saiosRpc<ModelRouterOverview>("model_router_overview") : Promise.resolve(null),
      includeCatalog ? saiosRpc<{ items?: DshSkillEntry[] }>("dsh_skills_list") : Promise.resolve({ items: [] }),
      includeCatalog ? saiosRpc<{ books?: NovelBook[] }>("saios_novel_list") : Promise.resolve({ books: [] }),
      includeCatalog ? saiosRpc<{ docs?: KnowledgeDoc[] }>("saios_knowledge_list") : Promise.resolve({ docs: [] }),
    ]);
    const warnings: string[] = [];

    if (sysR.status === "fulfilled") setSysMetrics(sysR.value);
    else warnings.push("系统指标");

    if (agentR.status === "fulfilled") setPendingApprovals(agentR.value?.pendingApprovals?.length ?? 0);
    else if (includeCatalog) warnings.push("待审批");

    const router = routerR.status === "fulfilled" ? routerR.value : null;
    if (includeCatalog && router?.models?.length) setModelCount(router.models.length);

    const jobs = jobsR.status === "fulfilled" ? (jobsR.value ?? []) : null;
    const runs = runsR.status === "fulfilled" ? runsR.value : null;
    if (jobs !== null || runs !== null) {
      const mappedJobs: DashboardTask[] = (jobs ?? []).slice(0, 6).map((j) => ({
        id: j.id,
        title: j.prompt,
        kind: "生图",
        image: "castle.webp",
        state: j.status === "排队中" || j.status === "运行中" ? "running" : j.status === "完成" ? "completed" : "failed",
        // 生图任务后端不报百分比：运行/排队一律显示「不确定」，完成才显示 100。
        progress: j.status === "完成" ? 100 : null,
        estimate: j.message || j.createdAt,
      }));
      const mappedRuns: DashboardTask[] = (runs?.runs ?? []).slice(0, 6).map((r) => {
        const bucket = normalizeHarnessOutcomeBucket(r.outcome);
        return {
          id: r.dir,
          title: r.goal || r.task || r.dir.split(/[\\/]/).pop() || "Harness Run",
          kind: "Agent",
          image: "studio-orb.webp",
          state: bucket === "running" ? "running" : bucket === "done" ? "completed" : "failed",
          // Harness Run 的 outcome 只有状态没有进度：同样不给编造的百分比。
          progress: bucket === "done" ? 100 : null,
          estimate: r.outcome || "running",
        };
      });
      setTasks([...mappedJobs, ...mappedRuns]);
    }
    if (jobs === null && runs === null) warnings.push("任务状态");

    if (includeCatalog) {
      const skills = skillsR.status === "fulfilled" ? (skillsR.value?.items ?? []) : [];
      const novels = novelsR.status === "fulfilled" ? (novelsR.value?.books ?? []) : [];
      const docs = docsR.status === "fulfilled" ? (docsR.value?.docs ?? []) : [];
      if (skillsR.status !== "fulfilled" || novelsR.status !== "fulfilled" || docsR.status !== "fulfilled" || routerR.status !== "fulfilled") {
        warnings.push("搜索目录");
      }
      const idxItems: LiveSearchItem[] = [
        ...navSearchItems.map((label) => ({ label, kind: "页面", page: LABEL_TO_PAGE[label] ?? "home" })),
        ...skills.slice(0, 20).map((s) => ({
          label: `Skill: ${s.name}`,
          kind: "DSH 技能",
          page: "agents" as SaiosPageId,
        })),
        ...(router?.models ?? []).slice(0, 20).map((m) => ({
          label: `模型: ${m.id}`,
          kind: m.providerName,
          page: "model-router" as SaiosPageId,
        })),
        ...novels.map((b) => ({
          label: `小说: 《${b.title}》`,
          kind: b.genre,
          page: "novel" as SaiosPageId,
        })),
        ...docs.slice(0, 12).map((d) => ({
          label: `知识: ${d.title}`,
          kind: d.category,
          page: "knowledge" as SaiosPageId,
        })),
      ];
      setLiveIndex(idxItems);
    }

    setDashboardWarning(
      warnings.length > 0 ? `部分数据暂不可用：${warnings.join("、")}（其余模块照常显示）` : "",
    );
  }, []);

  useSaiosInit(syncDashboard);

  // 只在首页轮询；离开首页立即清掉定时器，页面隐藏时不再发请求，回到前台补一次。
  useEffect(() => {
    if (activePage !== "home") return;
    const interval = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      pollTickRef.current += 1;
      void syncDashboard(pollTickRef.current % 4 === 3);
    }, 8000);
    return () => window.clearInterval(interval);
  }, [activePage, syncDashboard]);

  useEffect(() => {
    if (activePage !== "home") return;
    const onVisible = () => {
      if (typeof document === "undefined" || document.hidden) return;
      pollTickRef.current += 1;
      void syncDashboard(true);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [activePage, syncDashboard]);

  useEffect(() => () => {
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
  }, []);

  const searchMatches = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    if (!query) return [];
    return liveIndex
      .filter((item) => item.label.toLocaleLowerCase().includes(query) || item.kind.toLocaleLowerCase().includes(query))
      .slice(0, 8);
  }, [search, liveIndex]);

  const runningCount = tasks.filter((task) => task.state === "running").length;
  const failedCount = tasks.filter((task) => task.state === "failed").length;

  const notifications = useMemo(() => {
    const list: { title: string; detail: string; page: SaiosPageId }[] = [];
    if (runningCount > 0) {
      list.push({ title: `${runningCount} 个任务运行/排队中`, detail: "点击打开任务中心查看进度", page: "tasks" });
    }
    if (pendingApprovals > 0) {
      list.push({ title: `${pendingApprovals} 项 Agent 待审批`, detail: "Operator 策略审批队列等待处理", page: "operator" });
    }
    if (failedCount > 0) {
      list.push({ title: `${failedCount} 个历史任务失败/取消`, detail: "可在任务中心查看或恢复", page: "tasks" });
    }
    if (sysMetrics && !sysMetrics.dsh.magpieOnline) {
      list.push({ title: "Magpie 网关未检测到在线", detail: "前往系统设置检查 DSH 网关", page: "settings" });
    }
    return list;
  }, [runningCount, pendingApprovals, failedCount, sysMetrics]);

  const openModuleNotice = (label: string) => {
    const target = LABEL_TO_PAGE[label];
    if (target) {
      selectPage(target);
      return;
    }
    selectPage("tasks");
  };

  const selectSearchResult = (item: LiveSearchItem) => {
    setSearch(item.label);
    setSearchOpen(false);
    if (item.ctx) {
      navigateWithContext(item.page, item.ctx);
    } else {
      selectPage(item.page);
    }
  };

  const sidebarActive: SaiosPageId = activePage;

  return (
    <div className={`studio-shell ${collapsed ? "is-collapsed" : ""} ${activePage === "dialogue" ? "is-dialogue-redesign" : ""} ${activePage === "settings" ? "is-settings-redesign" : ""}`}>
      {activePage === "settings" && (
        <ReferenceSidebar
          threads={settingsThreads}
          loading={settingsThreadsLoading}
          selectedModel={settingsRouter?.router.primaryModel || settingsThreads[0]?.model || "自动选择模型"}
          online={settingsRouter?.magpieOnline ?? false}
          busy={false}
          isThreadBusy={() => false}
          getPreviewPath={threadPreviewPath}
          formatTime={formatUnixTime}
          assetUrl={saiosAssetUrl}
          onSelectThread={(threadId) => {
            void selectPage("dialogue").then(() => window.setTimeout(() => {
              window.dispatchEvent(new CustomEvent("saios:dialogue-select-thread", { detail: threadId }));
            }, 60));
          }}
          onNewThread={() => {
            void selectPage("dialogue").then(() => window.setTimeout(() => {
              window.dispatchEvent(new CustomEvent("saios:dialogue-new"));
            }, 60));
          }}
          onDeleteThread={(threadId) => {
            void saiosRpc("saios_dialogue_delete", { id: threadId }).then((result) => {
              const response = result as { threads?: DialogueThread[] };
              if (response.threads) setSettingsThreads(response.threads);
            }).catch(() => {});
          }}
          onOpenWorks={() => setWorksViewOpen(true)}
          onOpenInspiration={() => {
            void selectPage("dialogue").then(() => window.setTimeout(() => {
              window.dispatchEvent(new CustomEvent("saios:dialogue-inspiration-open"));
            }, 60));
          }}
          onOpenSettings={() => void selectPage("settings")}
          onOpenDialogue={() => void selectPage("dialogue")}
          settingsActive
        />
      )}
      <aside className="studio-sidebar">
        <button className="brand-lockup" type="button" onClick={() => { setActivePage("dialogue"); setSearch(""); }} aria-label="云章对话首页">
          <img className="home-brand-star" src={imageUrl("brand-star.webp")} alt="" />
          <span className="brand-copy">
            <strong>云章</strong>
            <small>对话式 AGI 创作</small>
          </span>
        </button>

        <nav ref={sidebarNavRef} className="sidebar-nav" aria-label="主导航">
          <button
            className="nav-item"
            type="button"
            onClick={() => {
              if (sidebarActive !== "dialogue") {
                void selectPage("dialogue").then(() => {
                  window.setTimeout(() => window.dispatchEvent(new CustomEvent("saios:dialogue-new")), 60);
                });
              } else {
                window.dispatchEvent(new CustomEvent("saios:dialogue-new"));
              }
            }}
            style={{
              background: "linear-gradient(135deg, rgb(37 99 235 / 32%), rgb(14 165 233 / 24%))",
              border: "1px solid rgb(56 189 248 / 38%)",
            }}
          >
            <Plus size={18} />
            <span>新对话</span>
          </button>
          <button
            className={`nav-item ${sidebarActive === "dialogue" ? "is-active" : ""}`}
            type="button"
            aria-current={sidebarActive === "dialogue" ? "page" : undefined}
            onClick={() => openModuleNotice("对话中枢")}
          >
            <MessageSquare size={18} fill="currentColor" strokeWidth={1.8} />
            <span>会话</span>
          </button>
          <button className={`nav-item ${sidebarActive === "settings" ? "is-active" : ""}`} type="button" onClick={() => openModuleNotice("系统设置")}>
            <Settings size={18} />
            <span>系统设置</span>
          </button>
        </nav>

        <div className="sidebar-mascot">
          <img src={imageUrl("whale-dock.webp")} alt="" />
          <div className="mascot-note">和我一起，<br />探索无限可能 <span>♥</span></div>
        </div>
      </aside>

      <section className="studio-main">
        <header className={MINIMAL_SURFACE ? "topbar is-minimal" : "topbar"}>
          <div className="topbar-leading">
            <button className="icon-button collapse-button" type="button" aria-label={collapsed ? "展开侧栏" : "收起侧栏"} onClick={() => setCollapsed((value) => !value)}>
              <ChevronLeft size={22} />
            </button>
          </div>

          {!MINIMAL_SURFACE && <form className="global-search" role="search" onSubmit={(event) => {
            event.preventDefault();
            setSearchOpen(false);
            if (searchMatches.length > 0) {
              selectSearchResult(searchMatches[0]);
            } else if (search.trim()) {
              navigateWithContext("dialogue", { prompt: search.trim() });
            }
          }}>
            <Search size={18} />
            <input
              ref={searchInputRef}
              aria-label="搜索功能、智能体和工具内容"
              placeholder="搜索页面、模型、DSH 技能、小说或直接提问 (Ctrl+K)…"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setSearchOpen(true);
              }}
              onFocus={() => setSearchOpen(true)}
              onBlur={() => setTimeout(() => setSearchOpen(false), 180)}
              onKeyDown={(event) => {
                if (event.key === "Escape") setSearchOpen(false);
              }}
            />
            <kbd><Command size={12} />K</kbd>
            {searchOpen && searchMatches.length > 0 && (
              <div className="search-results">
                <small>全站实时检索 ({searchMatches.length})</small>
                {searchMatches.map((item) => (
                  <button key={`${item.page}-${item.label}`} type="button" onMouseDown={() => selectSearchResult(item)}>
                    <Search size={14} />
                    <span>{item.label}</span>
                    <em style={{ marginLeft: "auto", marginRight: 6, fontStyle: "normal", fontSize: 11, color: "#7ea8ff" }}>{item.kind}</em>
                    <ArrowUpRight size={13} />
                  </button>
                ))}
              </div>
            )}
          </form>}

          <div ref={topbarActionsRef} className="topbar-actions">
            {!MINIMAL_SURFACE && (<>
            <div className="popover-anchor">
              {updateStatus?.hasUpdate ? (
                <button
                  type="button"
                  aria-label="发现新版本，点击更新"
                  aria-expanded={updateOpen}
                  onClick={() => {
                    setUpdateOpen((open) => !open);
                    setNoticeOpen(false);
                    setAppMenuOpen(false);
                  }}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    height: 34,
                    padding: "0 12px",
                    borderRadius: 999,
                    border: "1px solid rgb(56 189 248 / 55%)",
                    background: "linear-gradient(135deg, rgb(14 165 233 / 28%), rgb(16 185 129 / 26%))",
                    color: "#e0f2fe",
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: "pointer",
                  }}
                >
                  <Download size={14} />
                  <span>发现新版本 · 立即更新</span>
                </button>
              ) : (
                <button
                  className="icon-button"
                  type="button"
                  title="检查本地更新"
                  aria-label="检查本地更新"
                  aria-expanded={updateOpen}
                  onClick={() => {
                    const next = !updateOpen;
                    setUpdateOpen(next);
                    setNoticeOpen(false);
                    setAppMenuOpen(false);
                    if (next) void refreshLocalUpdate(false);
                  }}
                >
                  <Download size={18} />
                </button>
              )}
              {updateOpen && (
                <div className="top-popover" style={{ minWidth: 290 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <strong>{updateStatus?.hasUpdate ? "发现本机新版本" : "版本更新检查"}</strong>
                    <button
                      type="button"
                      className="saios-btn-ghost is-sm"
                      disabled={checkingUpdate}
                      onClick={() => void refreshLocalUpdate(true)}
                      style={{ height: 24, padding: "0 8px", fontSize: 11 }}
                    >
                      <RefreshCw size={11} /> {checkingUpdate ? "检查中…" : "重新检查"}
                    </button>
                  </div>
                  <p style={{ margin: "6px 0", fontSize: 12, color: "#cbd5e1", lineHeight: 1.5 }}>
                    {updateStatus?.reason || "点击「重新检查」探测工作区最新编译包。"}
                  </p>
                  {updateStatus?.installerName && (
                    <div
                      style={{
                        fontSize: 11,
                        color: "#94a3b8",
                        background: "rgba(15, 23, 42, 0.55)",
                        borderRadius: 8,
                        padding: "6px 8px",
                        marginBottom: 8,
                        lineHeight: 1.5,
                      }}
                    >
                      <div>安装包：{updateStatus.installerName}</div>
                      {updateStatus.installerMtimeSecs ? (
                        <div>
                          构建时间：{new Date(updateStatus.installerMtimeSecs * 1000).toLocaleString("zh-CN")}
                        </div>
                      ) : null}
                      {updateStatus.installerSizeBytes ? (
                        <div>
                          体积：{(updateStatus.installerSizeBytes / (1024 * 1024)).toFixed(1)} MB
                          {updateStatus.installerSha256Short ? ` · 指纹 ${updateStatus.installerSha256Short}` : ""}
                        </div>
                      ) : null}
                    </div>
                  )}
                  {updateError && (
                    <div style={{ fontSize: 11.5, color: "#fda4af", marginBottom: 8 }}>
                      ⚠ {updateError}
                    </div>
                  )}
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {updateStatus?.hasUpdate && updateStatus.canAutoApply && (
                      <button
                        type="button"
                        disabled={applyingUpdate}
                        onClick={() => void handleApplyLocalUpdate()}
                        className="saios-btn-primary is-sm"
                        style={{ justifyContent: "center" }}
                      >
                        <Download size={13} />
                        {applyingUpdate ? "正在静默更新并准备重启…" : "立即静默更新并重启"}
                      </button>
                    )}
                    {updateStatus?.installerPath && (
                      <button
                        type="button"
                        className="compat-entry"
                        onClick={() => {
                          const dir = updateStatus.installerPath?.replace(/[\\/][^\\/]+$/, "") || "";
                          if (dir) void saiosRpc("open_path", { path: dir }).catch(() => {});
                        }}
                      >
                        <span>打开本地安装包目录</span>
                        <ArrowUpRight size={14} />
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="popover-anchor">
              <button className="icon-button notification-button" type="button" aria-label="通知" aria-expanded={noticeOpen} onClick={() => {
                setNoticeOpen((open) => !open);
                setAppMenuOpen(false);
                setUpdateOpen(false);
              }}>
                <Bell size={19} />{notifications.length > 0 && <i />}
              </button>
              {noticeOpen && (
                <div className="top-popover" style={{ minWidth: 250 }}>
                  <strong>系统实时动态 ({notifications.length})</strong>
                  {notifications.length === 0 ? (
                    <p>全部本地服务与队列运行正常</p>
                  ) : (
                    notifications.map((n) => (
                      <button
                        key={n.title}
                        type="button"
                        className="compat-entry"
                        style={{ marginTop: 6, textAlign: "left" }}
                        onClick={() => { setNoticeOpen(false); setActivePage(n.page); }}
                      >
                        <div>
                          <div style={{ fontWeight: 700, fontSize: 12 }}>{n.title}</div>
                          <small style={{ color: "#93a3c8" }}>{n.detail}</small>
                        </div>
                        <ArrowUpRight size={14} />
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>
            <div className="popover-anchor">
              <button className="icon-button" type="button" aria-label="应用菜单" aria-expanded={appMenuOpen} onClick={() => {
                setAppMenuOpen((open) => !open);
                setNoticeOpen(false);
              }}>
                <LayoutGrid size={18} />
              </button>
              {appMenuOpen && (
                <div className="top-popover app-popover" style={{ minWidth: 260 }}>
                  <strong>saiOS 全功能导航矩阵</strong>
                  <p>创作中心 · DSH 引擎 · 路由与治理</p>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, marginTop: 8 }}>
                    {([
                      ["model-router", "模型路由"],
                      ["orchestrator", "工作流编排"],
                      ["mcp-tools", "MCP 工具"],
                      ["knowledge-graph", "知识图谱"],
                      ["runtime", "AGI 运行时"],
                      ["trace-replay", "链路追踪"],
                      ["image", "AI 生图"],
                      ["dialogue", "对话中枢"],
                    ] as [SaiosPageId, string][]).map(([pid, lbl]) => (
                      <button
                        key={pid}
                        type="button"
                        className="compat-entry"
                        onClick={() => { setAppMenuOpen(false); setActivePage(pid); }}
                      >
                        {lbl} <ArrowUpRight size={13} />
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
            </>)}
            <button className="profile-button" type="button" onClick={() => setActivePage("settings")} aria-label="系统设置">
              <img src={imageUrl("assistant-avatar.webp")} alt="" />
            </button>
          </div>
        </header>

        <main className="home-content" id="main-content">
          {activePage === "home" && <div className="home-landscape" aria-hidden="true" />}
          {activePage !== "home" ? (
            <div className="saios-subpage">
              <PageErrorBoundary pageId={activePage} onBackHome={() => selectPage("home")}>
                <Suspense fallback={<div className="p-8 text-center text-[13px] text-[#93a3c8]">正在加载页面…</div>}>
                  {activePage === "dialogue" ? (
                    <SaiosDialoguePage
                      onOpenWorks={() => setWorksViewOpen(true)}
                      onNavigate={selectPage}
                      updateStatus={updateStatus}
                      checkingUpdate={checkingUpdate}
                      applyingUpdate={applyingUpdate}
                      updateError={updateError}
                      onCheckUpdate={() => void refreshLocalUpdate(true)}
                      onApplyUpdate={() => void handleApplyLocalUpdate()}
                      onOpenInstaller={() => {
                        const dir = updateStatus?.installerPath?.replace(/[\\/][^\\/]+$/, "") || "";
                        if (dir) void saiosRpc("open_path", { path: dir }).catch(() => {});
                      }}
                    />
                  ) : activePage === "settings" ? <SaiosSettingsPage />
                    : activePage === "agents" ? <SaiosAgentPlazaPage />
                                    : activePage === "tools" ? <SaiosToolMarketPage />
                                      : activePage === "toolkit" ? <SaiosToolkitPage />
                                        : activePage === "knowledge" ? <SaiosKnowledgePage />
                                          : activePage === "tasks" ? <SaiosTaskCenterPage />
                                            : activePage === "resources" ? <SaiosResourcePage />
                                              : <SaiosDialoguePage
                                                onOpenWorks={() => setWorksViewOpen(true)}
                                                onNavigate={selectPage}
                                                updateStatus={updateStatus}
                                                checkingUpdate={checkingUpdate}
                                                applyingUpdate={applyingUpdate}
                                                updateError={updateError}
                                                onCheckUpdate={() => void refreshLocalUpdate(true)}
                                                onApplyUpdate={() => void handleApplyLocalUpdate()}
                                                onOpenInstaller={() => {
                                                  const dir = updateStatus?.installerPath?.replace(/[\\/][^\\/]+$/, "") || "";
                                                  if (dir) void saiosRpc("open_path", { path: dir }).catch(() => {});
                                                }}
                                              />}
                </Suspense>
              </PageErrorBoundary>
            </div>
          ) : (
            <>
              <section className="home-hero" aria-labelledby="hero-title">
                <img className="hero-layer-girl" src={imageUrl("hero-girl.webp")} alt="" aria-hidden="true" />
                <img className="hero-layer-whale" src={imageUrl("hero-whale.webp")} alt="" aria-hidden="true" />
                <div className="hero-layer-glow" aria-hidden="true" />
                <div className="hero-copy">
                  <div className="hero-kicker"><span /> 项目 · 创作任务 · 可继续编辑的作品</div>
                  <h1 id="hero-title">欢迎来到 <em>云章</em></h1>
                  <p>你的全能 AGI 创作伙伴，让想象力，触手可及</p>
                  <div className="hero-actions-row">
                    <button className="hero-cta" type="button" onClick={() => selectPage("image")}>
                      开始创作 <Sparkles size={16} fill="currentColor" />
                    </button>
                    <button className="hero-secondary" type="button" onClick={() => setWorksViewOpen(true)}>
                      <Folder size={15} /> 继续作品
                    </button>
                    <button className="hero-secondary" type="button" onClick={() => void selectPage("tasks")}>
                      <ListChecks size={15} /> 查看任务
                    </button>
                    <form
                      className="hero-quick-chat"
                      onSubmit={(e) => {
                        e.preventDefault();
                        const prompt = heroPrompt.trim();
                        if (!prompt) return;
                        navigateWithContext("dialogue", {
                          prompt,
                          projectId: projectFilter !== "all" && projectFilter !== "unarchived" ? projectFilter : undefined,
                        });
                        selectPage("dialogue");
                      }}
                    >
                      <input
                        type="text"
                        value={heroPrompt}
                        onChange={(e) => setHeroPrompt(e.target.value)}
                        placeholder="一句话发起跨媒介创作目标…"
                        aria-label="一句话发起跨媒介创作目标"
                      />
                      <button type="submit" aria-label="发送给导演对话">
                        <ArrowRight size={15} />
                      </button>
                    </form>
                  </div>
                </div>

                <aside className="overview-card" aria-label="创作总览">
                  <header>
                    <strong>创作总览</strong>
                    <button type="button" onClick={() => void refreshWorks()}>
                      真实记录
                    </button>
                  </header>
                  <div className="overview-metrics">
                    <div>
                      <Folder size={16} />
                      <strong>{workspaceSnap ? workspaceSnap.projects.length : "—"}</strong>
                      <small>已建项目</small>
                    </div>
                    <div>
                      <Sparkles size={16} />
                      <strong>{workspaceSnap ? workspaceSnap.works.length : "—"}</strong>
                      <small>已读作品</small>
                    </div>
                    <div>
                      <ListChecks size={16} />
                      <strong>
                        {workspaceSnap
                          ? workspaceSnap.works.filter((w) => w.projectId === null).length
                          : "—"}
                      </strong>
                      <small>未归档</small>
                    </div>
                  </div>
                  <div className="overview-chart overview-chart-empty">
                    {workspaceSnap
                      ? `已接入 ${workspaceSnap.domains.length} 类创作媒介 · 点击右侧作品可继续编辑`
                      : "正在读取各媒介真实作品…"}
                  </div>
                </aside>
              </section>

              <section className="dashboard-layout" style={{ minHeight: 0, height: "calc(100% - var(--hero-height))", paddingBottom: 12 }}>
                <div className="dashboard-primary" style={{ gridTemplateRows: "minmax(160px, 195px) minmax(0, 1fr)", gap: 12 }}>
                  {/* 快捷入口（原 6 张插画卡片） */}
                  <section className="glass-panel quick-panel" aria-label="快捷入口">
                    <div className="section-heading">
                      <div>
                        <Sparkles size={16} />
                        <h2>快捷入口</h2>
                      </div>
                      <button
                        type="button"
                        className="subtle-action"
                        onClick={() => selectPage("dialogue")}
                      >
                        打开导演对话 <ArrowRight size={12} />
                      </button>
                    </div>
                    <div className="quick-grid">
                      {QUICK_CARDS.map((card) => (
                        <button
                          key={card.id}
                          type="button"
                          className={`quick-card tone-${card.tone}`}
                          onClick={() => {
                            if (projectFilter !== "all" && projectFilter !== "unarchived") {
                              navigateWithContext(card.id, { projectId: projectFilter });
                            }
                            selectPage(card.id);
                          }}
                        >
                          <img src={imageUrl(card.image)} alt="" aria-hidden="true" />
                          <div className="quick-card-shade" />
                          <div className="quick-copy">
                            <span className="quick-icon" aria-hidden="true" />
                            <strong>{card.title}</strong>
                            <small>{card.subtitle}</small>
                          </div>
                          <span className="quick-go" aria-hidden="true"><ArrowRight size={13} /></span>
                        </button>
                      ))}
                    </div>
                  </section>

                  {/* 底部两栏：左任务中心 + 右最近作品与项目归档 */}
                  <div className="primary-bottom">
                    <section className="glass-panel task-panel" aria-label="任务中心">
                      <div className="section-heading task-heading">
                        <div>
                          <Zap size={16} className="heading-bolt" />
                          <h2>任务中心</h2>
                        </div>
                        <button type="button" className="text-link" onClick={() => selectPage("tasks")}>
                          查看全部 <ArrowRight size={12} />
                        </button>
                      </div>
                      {dashboardWarning && (
                        <p role="status" style={{ margin: 0, fontSize: 11, color: "#fbbf24" }}>{dashboardWarning}</p>
                      )}
                      <div className="task-tabs" role="tablist">
                        {(
                          [
                            ["running", "进行中", runningCount],
                            ["completed", "已完成", tasks.filter((t) => t.state === "completed").length],
                            ["failed", "已失败", failedCount],
                          ] as [TaskState, string, number][]
                        ).map(([stateKey, label, count]) => (
                          <button
                            key={stateKey}
                            type="button"
                            role="tab"
                            aria-selected={taskTab === stateKey}
                            className={taskTab === stateKey ? "is-selected" : ""}
                            onClick={() => setTaskTab(stateKey)}
                          >
                            {label} <b>{count}</b>
                          </button>
                        ))}
                      </div>
                      <div className="task-list">
                        {tasks.filter((t) => t.state === taskTab).length === 0 ? (
                          <div className="task-empty">
                            <Check size={14} /> 暂无{taskTab === "running" ? "进行中" : taskTab === "completed" ? "已完成" : "失败"}任务
                          </div>
                        ) : (
                          tasks
                            .filter((t) => t.state === taskTab)
                            .slice(0, 3)
                            .map((t) => (
                              <div key={t.id} className="task-row">
                                <img className="task-thumb" src={imageUrl(t.image)} alt="" />
                                <div className="task-info">
                                  <div className="task-title-line">
                                    <strong>{t.title}</strong>
                                    <span className="task-kind">{t.kind}</span>
                                    <span className="task-phase">{t.estimate}</span>
                                  </div>
                                  <div className="task-progress-line">
                                    <div className={`progress-track ${t.progress === null ? "progress-unknown" : ""}`}>
                                      <span style={{ width: `${t.progress ?? 100}%` }} />
                                    </div>
                                    <span>{t.progress === null ? "进行中" : `${t.progress}%`}</span>
                                  </div>
                                </div>
                              </div>
                            ))
                        )}
                      </div>
                    </section>

                    <section className="glass-panel studio-panel" aria-label="最近作品与项目">
                      <div className="section-heading" style={{ gap: 6 }}>
                        <div>
                          <Folder size={15} className="studio-heading-icon" />
                          <h2>最近作品与项目</h2>
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          <button
                            type="button"
                            className="text-link"
                            onClick={() => setWorksViewOpen(true)}
                            title="查看全部作品，可按名称与类型查找"
                          >
                            查看全部
                          </button>
                          <select
                            aria-label="按项目筛选作品"
                            value={projectFilter}
                            onChange={(e) => setProjectFilter(e.target.value)}
                            style={{
                              height: 24,
                              borderRadius: 6,
                              border: "1px solid rgb(120 160 230 / 30%)",
                              background: "rgb(10 24 58 / 85%)",
                              color: "#e6f0ff",
                              fontSize: 11,
                              padding: "0 6px",
                              maxWidth: 118,
                            }}
                          >
                            <option value="all">全部 ({workspaceSnap?.works.length ?? 0})</option>
                            <option value="unarchived">
                              未归档 ({workspaceSnap?.works.filter((w) => w.projectId === null).length ?? 0})
                            </option>
                            {(workspaceSnap?.projects ?? []).map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            className="subtle-action"
                            onClick={() => setCreatingProj((v) => !v)}
                            title="新建项目"
                          >
                            <FolderPlus size={13} />
                          </button>
                        </div>
                      </div>

                      <div style={{ overflowY: "auto", minHeight: 0, display: "flex", flexDirection: "column", gap: 6, padding: "6px 0" }}>
                        {creatingProj && (
                          <form
                            style={{ display: "flex", gap: 6 }}
                            onSubmit={async (e) => {
                              e.preventDefault();
                              if (!newProjName.trim()) return;
                              const created = await createProject(newProjName.trim());
                              setNewProjName("");
                              setCreatingProj(false);
                              setProjectFilter(created.projectId);
                              setToast(`已创建项目「${created.name}」`);
                              await refreshWorks();
                            }}
                          >
                            <input
                              value={newProjName}
                              onChange={(e) => setNewProjName(e.target.value)}
                              placeholder="输入项目名…"
                              style={{
                                flex: 1,
                                height: 26,
                                borderRadius: 6,
                                border: "1px solid rgb(120 160 230 / 35%)",
                                background: "rgb(8 20 48 / 90%)",
                                color: "#fff",
                                fontSize: 11.5,
                                padding: "0 8px",
                              }}
                            />
                            <button type="submit" className="text-link">创建</button>
                          </form>
                        )}
                        {(workspaceSnap?.works ?? [])
                          .filter((w) => {
                            if (projectFilter === "unarchived") return w.projectId === null;
                            if (projectFilter !== "all") return w.projectId === projectFilter;
                            return true;
                          })
                          .slice(0, 12)
                          .map((work: WorkItem) => (
                            <div
                              key={work.workKey}
                              style={{
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 8,
                                padding: "6px 8px",
                                borderRadius: 8,
                                border: "1px solid rgb(98 140 218 / 20%)",
                                background: "rgb(14 31 70 / 55%)",
                              }}
                            >
                              <div style={{ minWidth: 0, flex: 1 }}>
                                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                  <span className="task-kind">{WORK_MEDIUM_LABELS[work.medium]}</span>
                                  <strong
                                    style={{
                                      fontSize: 12,
                                      color: "#f1f6ff",
                                      overflow: "hidden",
                                      textOverflow: "ellipsis",
                                      whiteSpace: "nowrap",
                                    }}
                                  >
                                    {work.title}
                                  </strong>
                                </div>
                                <div style={{ fontSize: 10, color: "#9eb3d8", marginTop: 2 }}>
                                  {work.canResume ? work.statusLabel : `不可恢复：${work.unavailableReason}`}
                                </div>
                              </div>
                              <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                                <select
                                  aria-label={`归档 ${work.title}`}
                                  value={work.projectId ?? "__unarchived__"}
                                  onChange={async (e) => {
                                    const select = e.currentTarget;
                                    const targetId = select.value === "__unarchived__" ? null : select.value;
                                    const saved = await assignWorkProject(work, targetId);
                                    if (!saved) select.value = work.projectId ?? "__unarchived__";
                                  }}
                                  style={{
                                    height: 22,
                                    maxWidth: 74,
                                    borderRadius: 5,
                                    border: "1px solid rgb(110 150 220 / 25%)",
                                    background: "rgb(9 22 52 / 85%)",
                                    color: "#cbd5e1",
                                    fontSize: 10,
                                  }}
                                >
                                  <option value="__unarchived__">未归档</option>
                                  {(workspaceSnap?.projects ?? []).map((p) => (
                                    <option key={p.id} value={p.id}>{p.name}</option>
                                  ))}
                                </select>
                                {work.canResume ? (
                                  <button
                                    type="button"
                                    className="text-link"
                                    onClick={() => {
                                      navigateWithContext(work.targetPage, work.resumeContext);
                                      selectPage(work.targetPage);
                                    }}
                                  >
                                    继续 →
                                  </button>
                                ) : (
                                  <span style={{ fontSize: 10, color: "#fbbf24" }}>不可恢复</span>
                                )}
                                {work.medium === "drawing" && work.previewPath && (
                                  <button
                                    type="button"
                                    className="text-link"
                                    onClick={() => {
                                      void saiosRpc("open_path", { path: work.previewPath }).catch((cause: unknown) =>
                                        setToast(`无法播放成片：${cause instanceof Error ? cause.message : String(cause)}`),
                                      );
                                    }}
                                  >
                                    播放成片
                                  </button>
                                )}
                                {work.medium === "image" && work.previewPath && (
                                  <button
                                    type="button"
                                    className="text-link"
                                    onClick={() => {
                                      navigateWithContext("drawing", {
                                        imagePath: work.previewPath,
                                        projectId: work.projectId ?? undefined,
                                      });
                                      selectPage("drawing");
                                    }}
                                  >
                                    制作绘制动画
                                  </button>
                                )}
                              </div>
                            </div>
                          ))}
                      </div>

                      <div className="studio-capabilities">
                        <span>✦ {workspaceSnap?.domains.length ?? 10} 类媒介</span>
                        <span>❖ 待审批 {pendingApprovals}</span>
                        <span>◈ 真实持久化</span>
                      </div>
                    </section>
                  </div>
                </div>

                {/* 右侧边栏：实时助手 + 系统状态 */}
                <aside className="dashboard-rail" style={{ gridTemplateRows: "minmax(0, 1fr) minmax(0, 1fr)", gap: 12 }}>
                  <section className="glass-panel assistant-panel" aria-label="实时助手">
                    <div className="section-heading">
                      <div>
                        <Bot size={16} className="assistant-heading-icon" />
                        <h2>实时助手</h2>
                      </div>
                      <span className="online-status">
                        <i /> {sysMetrics?.dsh.magpieOnline ? "在线" : "待命"}
                      </span>
                    </div>
                    <div className="assistant-message" style={{ minHeight: 62, marginTop: 6, padding: "6px 8px" }}>
                      <img src={imageUrl("assistant-avatar.webp")} alt="云章助手" style={{ width: 42, height: 42, flex: "0 0 42px" }} />
                      <div>
                        <strong>大肥鱼 · 创作总控</strong>
                        <p>
                          已读取 {workspaceSnap?.works.length ?? 0} 项跨媒介作品，{runningCount} 个任务运行中。
                        </p>
                      </div>
                    </div>
                    <ul className="assistant-checks" style={{ margin: "6px 0", gap: 4 }}>
                      <li><Check size={11} /> 已接入 {modelCount || sysMetrics?.dsh.dshModelsCount || 0} 个模型 · 媒体桥{sysMetrics?.dsh.bridgeOnline ? "在线" : "离线"}</li>
                      <li><Check size={11} /> HITL 待人工审批：{pendingApprovals} 项</li>
                    </ul>
                    <button
                      type="button"
                      className="outline-action assistant-detail-button"
                      onClick={() => selectPage(pendingApprovals > 0 ? "operator" : "dialogue")}
                    >
                      {pendingApprovals > 0 ? "处理审批 →" : "进入对话 →"}
                    </button>
                  </section>

                  <section className="glass-panel system-panel" aria-label="系统状态">
                    <div className="section-heading system-heading">
                      <div>
                        <Cpu size={15} />
                        <h2>系统状态</h2>
                      </div>
                      <span className="online-status">
                        <i /> {sysMetrics ? "真实监测" : "读取中"}
                      </span>
                    </div>
                    <div className="system-meters">
                      {[
                        { label: "CPU", val: Math.round(sysMetrics?.cpuPercent ?? 0), color: "#36e0ca" },
                        { label: "内存", val: Math.round(sysMetrics?.memoryPercent ?? 0), color: "#4da6ff" },
                        { label: "磁盘", val: Math.round(sysMetrics?.diskPercent ?? 0), color: "#a78bfa" },
                        { label: "队列", val: Math.min(100, runningCount * 25), color: "#fbbf24" },
                      ].map((m) => (
                        <div key={m.label} className="system-meter">
                          <div
                            className="meter-ring"
                            style={{ "--meter": `${m.val}%`, "--meter-color": m.color } as CSSProperties}
                          >
                            <span>{m.val}%</span>
                          </div>
                          <strong>{m.label}</strong>
                        </div>
                      ))}
                    </div>
                    <div className="system-service-row">
                      <span>Magpie 网关</span>
                      <b>{sysMetrics?.dsh.magpieOnline ? "在线" : "未启动"}</b>
                    </div>
                    <div className="system-service-row">
                      <span>推理调用次数</span>
                      <b>{sysMetrics?.inferenceCalls ?? 0} 次</b>
                    </div>
                  </section>
                </aside>
              </section>
            </>
          )}
          {worksViewOpen && (
            <Suspense fallback={null}>
              <WorksBrowserDialog
                open
                onOpenChange={setWorksViewOpen}
                works={filteredAllWorks}
                total={scopedWorks.length}
                projects={workspaceSnap?.projects ?? []}
                scopeLabel={worksProjectLabel}
                query={worksQuery}
                medium={worksType}
                onQueryChange={setWorksQuery}
                onMediumChange={setWorksType}
                onAssign={assignWorkProject}
                onResume={(work) => {
                  navigateWithContext(work.targetPage, work.resumeContext);
                  void selectPage(work.targetPage);
                }}
                onPlayOutput={(work) => {
                  void saiosRpc("open_path", { path: work.previewPath }).catch((cause: unknown) =>
                    setToast(`无法播放成片：${cause instanceof Error ? cause.message : String(cause)}`),
                  );
                }}
                onMakeDrawing={(work) => {
                  navigateWithContext("drawing", { imagePath: work.previewPath ?? undefined, projectId: work.projectId ?? undefined });
                  void selectPage("drawing");
                }}
                onClearFilters={() => {
                  setWorksQuery("");
                  setWorksType("all");
                }}
              />
            </Suspense>
          )}
          {toast && <div className="toast-message" role="status">{toast}</div>}
        </main>

        <footer className="home-footer">
          <span><span className="footer-star">✦</span><b>云章</b> · 让 AI 融入创作，点亮每一个想法</span>
          <small>v1.0.0</small>
        </footer>
      </section>
    </div>
  );
}

export default HomeDashboard;

