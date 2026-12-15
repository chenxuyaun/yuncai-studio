import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  BarChart3,
  BookOpen,
  Clapperboard,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Layers3,
  LibraryBig,
  LoaderCircle,
  MessageSquare,
  Music2,
  PanelsTopLeft,
  Plus,
  Presentation,
  RefreshCw,
  Search,
  Trash2,
  UserRound,
  Video,
  type LucideIcon,
} from "lucide-react";
import { revealVideo } from "../lib/api-video";
import {
  filterWorksForBrowser,
  formatWorkTimestamp,
  WORK_MEDIUM_LABELS,
  type CrossMediaWorkspaceSnapshot,
  type WorkItem as CoreWorkItem,
  type WorkMedium,
} from "../core/works/project-work.model";
import { loadCrossMediaWorkspace } from "../core/works/work-adapters";
import { saiosAssetUrl } from "../saios/saios-api";
import { CreationKanbanBoard } from "./creator-ade/CreationKanbanBoard";
import { EditorialCardPoster } from "./editorial-studio/EditorialCardPoster";
import { deleteEditorialDeck, listEditorialDecks } from "./editorial-studio/editorial-store";
import { EDITORIAL_THEMES, type EditorialDeck } from "./editorial-studio/editorial-types";
import { OpsAnalyticsDrawer } from "./ops-analytics/OpsAnalyticsDrawer";
import { listOpsRecords, OPS_ANALYTICS_UPDATED_EVENT } from "./ops-analytics/ops-analytics-store";
import { formatRecordInlineBadge, type OpsAnalyticsRecord } from "./ops-analytics/ops-analytics-types";
import { runBacklogBatchPlan, type BatchPlanProgress } from "./creator-ade/batch-planner";
import {
  deleteCreatorFlowDraft,
  listCreatorFlowDrafts,
  saveCreatorFlowDraft,
  type CreatorFlowDraftRecord,
} from "./creator-flow/creator-flow-store";

const MEDIUM_ICONS: Record<WorkMedium, LucideIcon> = {
  novel: BookOpen,
  "image-studio": Layers3,
  image: ImageIcon,
  "video-project": Clapperboard,
  video: Video,
  drawing: Clapperboard,
  comic: PanelsTopLeft,
  music: Music2,
  character: UserRound,
  knowledge: LibraryBig,
  dialogue: MessageSquare,
  presentation: Presentation,
  "wechat-article": FileText,
};

interface WorkCardProps {
  work: CoreWorkItem;
  projectName: string;
  onResume: (work: CoreWorkItem) => void;
}

function WorkCard({ work, projectName, onResume }: WorkCardProps) {
  const [previewFailed, setPreviewFailed] = useState(false);
  const MediumIcon = MEDIUM_ICONS[work.medium] ?? FileText;
  const previewUrl = work.previewPath ? saiosAssetUrl(work.previewPath) : "";

  return (
    <article className="group flex min-w-0 flex-col overflow-hidden rounded-2xl border border-line bg-paper/75 shadow-[0_5px_20px_rgba(74,53,26,0.035)] transition duration-200 hover:-translate-y-0.5 hover:shadow-[0_14px_34px_rgba(74,53,26,0.09)]">
      <div className="relative aspect-[16/10] overflow-hidden bg-paper-3/70">
        {previewUrl && !previewFailed ? (
          <img
            src={previewUrl}
            alt=""
            loading="lazy"
            className="h-full w-full object-cover transition duration-500 group-hover:scale-[1.025]"
            onError={() => setPreviewFailed(true)}
          />
        ) : (
          <div className="flex h-full w-full flex-col justify-between bg-gradient-to-br from-paper/90 via-paper-2/70 to-paper-3/60 px-4 pb-4 pt-11 text-left">
            <div className="min-w-0 space-y-2">
              <p className="line-clamp-3 text-[13.5px] font-medium leading-relaxed text-ink/90">
                {work.title || "未命名作品"}
              </p>
              {work.subtitle ? (
                <p className="line-clamp-2 border-l-2 border-cinnabar/35 pl-2.5 text-[11.5px] leading-relaxed text-ink-2">
                  {work.subtitle}
                </p>
              ) : null}
            </div>
            <div className="flex items-center justify-between border-t border-line/60 pt-2 text-ink-3">
              <span className="mono text-[10px] tracking-[0.1em]">{WORK_MEDIUM_LABELS[work.medium]}</span>
              <MediumIcon className="h-4 w-4 text-cinnabar/65" strokeWidth={1.5} aria-hidden="true" />
            </div>
          </div>
        )}
        <span className="absolute left-3 top-3 rounded-full border border-paper/70 bg-paper/90 px-2.5 py-1 text-[11px] text-ink-2 shadow-sm backdrop-blur">
          {WORK_MEDIUM_LABELS[work.medium]}
        </span>
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-3 p-4">
        <div className="min-w-0">
          <h2 className="truncate text-[16px] font-semibold text-ink" title={work.title}>{work.title || "未命名作品"}</h2>
          <p className="mt-1 truncate text-[12px] text-ink-3" title={work.subtitle || projectName}>
            {work.subtitle || projectName}
          </p>
        </div>

        <div className="mt-auto flex min-w-0 items-center justify-between gap-3 border-t border-line/75 pt-3 text-[11px] text-ink-3">
          <span className="flex min-w-0 items-center gap-1.5 truncate" title={projectName}>
            <FolderOpen className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
            <span className="truncate">{projectName}</span>
          </span>
          <time className="mono shrink-0 text-[10px]" dateTime={work.updatedAt ? new Date(work.updatedAt).toISOString() : undefined}>
            {formatWorkTimestamp(work.updatedAt)}
          </time>
        </div>

        <div className="flex items-center justify-between gap-3">
          <span className={`truncate text-[11px] ${work.canResume ? "text-jade" : "text-ink-3"}`} title={work.canResume ? work.statusLabel : work.unavailableReason}>
            {work.canResume ? work.statusLabel : (work.unavailableReason || "仅查看存档")}
          </span>
          <button
            type="button"
            onClick={() => onResume(work)}
            disabled={!work.canResume}
            title={!work.canResume ? (work.unavailableReason || "该作品暂不支持打开") : `打开：${work.title}`}
            className="inline-flex shrink-0 items-center gap-1 rounded-full px-3 py-1.5 text-[12px] text-indigo-ink transition hover:bg-indigo-ink/8 disabled:cursor-not-allowed disabled:text-ink-3 disabled:hover:bg-transparent"
          >
            {work.medium === "image"
              ? "发到对话"
              : work.medium === "video"
                ? "预览视频"
                : work.medium === "dialogue"
                  ? "打开对话"
                  : "在对话继续"}{" "}
            <ArrowUpRight className="h-3.5 w-3.5" strokeWidth={1.6} aria-hidden="true" />
          </button>
        </div>
      </div>
    </article>
  );
}

interface Props {
  active?: boolean;
  onReturnToChat: () => void;
  onResume: (work: CoreWorkItem) => void;
  onCountChange?: (count: number | null) => void;
  creatorDraftsNonce?: number;
  onOpenEditorialDeck?: (deckId: string) => void;
  onOpenCreatorDraft?: (draftId: string) => void;
  onPublishCreatorDraft?: (draft: CreatorFlowDraftRecord) => void;
  onAutoSyncAnalytics?: (platform: "xhs" | "wechat") => void;
}

export function LiveWorksPage({
  active = true,
  onReturnToChat,
  onResume,
  onCountChange,
  creatorDraftsNonce = 0,
  onOpenEditorialDeck,
  onOpenCreatorDraft,
  onPublishCreatorDraft,
  onAutoSyncAnalytics,
}: Props) {
  const [snapshot, setSnapshot] = useState<CrossMediaWorkspaceSnapshot | null>(null);
  const [editorialDecks, setEditorialDecks] = useState<EditorialDeck[]>([]);
  const [opsRecords, setOpsRecords] = useState<OpsAnalyticsRecord[]>([]);
  const [opsDrawerOpen, setOpsDrawerOpen] = useState(false);
  const [opsDrawerTab, setOpsDrawerTab] = useState<"overview" | "import" | "manual">("overview");
  const [opsPreselectedDeck, setOpsPreselectedDeck] = useState<EditorialDeck | null>(null);
  const [creatorDrafts, setCreatorDrafts] = useState<CreatorFlowDraftRecord[]>([]);
  const [draftViewMode, setDraftViewMode] = useState<"kanban" | "grid">("kanban");
  const [batchPlanning, setBatchPlanning] = useState(false);
  const [batchPlanProgress, setBatchPlanProgress] = useState<BatchPlanProgress | null>(null);
  const cancelBatchPlanRef = useRef(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [medium, setMedium] = useState<WorkMedium | "all">("all");
  const [projectFilter, setProjectFilter] = useState("all");

  const load = useCallback(async () => {
    try {
      const [next, drafts, decks, ops] = await Promise.all([
        loadCrossMediaWorkspace(),
        listCreatorFlowDrafts(),
        listEditorialDecks(),
        listOpsRecords(),
      ]);
      setSnapshot(next);
      setCreatorDrafts(drafts);
      setEditorialDecks(decks);
      setOpsRecords(ops);
      onCountChange?.(next.works.length + drafts.length + decks.length);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      onCountChange?.(null);
    } finally {
      setLoading(false);
    }
  }, [onCountChange]);

  const refresh = useCallback(() => {
    setLoading(true);
    setError("");
    void load();
  }, [load]);

  useEffect(() => {
    const syncOps = () => {
      void listOpsRecords().then(setOpsRecords);
    };
    window.addEventListener(OPS_ANALYTICS_UPDATED_EVENT, syncOps);
    return () => window.removeEventListener(OPS_ANALYTICS_UPDATED_EVENT, syncOps);
  }, []);

  useEffect(() => {
    if (!active) return;
    let alive = true;
    Promise.all([
      loadCrossMediaWorkspace(),
      listCreatorFlowDrafts(),
      listEditorialDecks(),
      listOpsRecords(),
    ])
      .then(([next, drafts, decks, ops]) => {
        if (!alive) return;
        setSnapshot(next);
        setCreatorDrafts(drafts);
        setEditorialDecks(decks);
        setOpsRecords(ops);
        setError("");
        onCountChange?.(next.works.length + drafts.length + decks.length);
      })
      .catch((cause: unknown) => {
        if (!alive) return;
        setError(cause instanceof Error ? cause.message : String(cause));
        onCountChange?.(null);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => { alive = false; };
  }, [active, creatorDraftsNonce, onCountChange]);

  const works = useMemo(
    () => filterWorksForBrowser(snapshot?.works ?? [], { query, medium, projectFilter }),
    [snapshot, query, medium, projectFilter],
  );
  const unavailableDomains = snapshot?.domains.filter((domain) => domain.error) ?? [];
  const projectName = (projectId: string | null) => {
    if (!projectId) return "未归档";
    return snapshot?.projects.find((project) => project.id === projectId)?.name ?? "项目已不可用";
  };

  const clearFilters = () => {
    setQuery("");
    setMedium("all");
    setProjectFilter("all");
  };

  return (
    <section
      className="flex h-full min-w-0 flex-1 flex-col bg-[#F7F5F1] text-[#17191D]"
      style={{ fontFamily: '"Inter", "Noto Sans SC", "PingFang SC", "Segoe UI", sans-serif' }}
    >
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E9E6E0] bg-[#F7F5F1] px-6 py-5 md:px-10">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <span className="text-[24px] font-black leading-none text-[#FF7545]" aria-hidden="true">/</span>
            <h1 className="text-[24px] font-bold tracking-tight text-[#17191D]">作品资产</h1>
            <span className="rounded-full bg-white px-2.5 py-0.5 text-[11.5px] font-medium text-[#777B83] ring-1 ring-[#E9E6E0]">
              {loading && !snapshot
                ? "正在整理…"
                : `${editorialDecks.length} 套杂志图文 · ${snapshot?.works.length ?? 0} 件历史素材`}
            </span>
          </div>
          <p className="mt-1 text-[13px] text-[#777B83]">
            统一管理杂志图文作品、运营复盘数据与历史素材，支持继续编辑、一键发布或记录真实战绩
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setOpsPreselectedDeck(null);
              setOpsDrawerTab("overview");
              setOpsDrawerOpen(true);
            }}
            className="tactile-press inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#FF7545]/45 bg-[#FFF6F2] px-3.5 text-[12.5px] font-medium text-[#C84A1E] hover:bg-[#FFECE4]"
          >
            <BarChart3 className="h-3.5 w-3.5" />
            运营复盘
            {opsRecords.length > 0 && (
              <span className="tabular-nums-strict rounded-full bg-[#FF7545] px-1.5 py-0.2 text-[10px] font-bold text-white">
                {opsRecords.length}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={loading}
            aria-label="刷新作品列表"
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#E5E2DB] bg-white px-3 text-[12.5px] font-medium text-[#525866] transition hover:border-[#D4CFC5] hover:text-[#17191D] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            刷新
          </button>
          <button
            type="button"
            onClick={onReturnToChat}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#17191D] px-4 text-[12.5px] font-medium text-white transition hover:opacity-90"
          >
            <Plus className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
            新建图文
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-6 md:px-10">
        <div className="mx-auto flex w-full max-w-[1320px] flex-col gap-5">
          <div className="flex flex-wrap items-center gap-2.5 rounded-2xl border border-[#E9E6E0] bg-white p-3 shadow-[0_1px_4px_rgba(23,25,29,0.02)]">
            <label className="flex min-w-[220px] flex-1 items-center gap-2 rounded-xl border border-[#E9E6E0] bg-[#FAF8F4] px-3.5 py-2 focus-within:border-[#FF7545]">
              <Search className="h-4 w-4 shrink-0 text-[#8C93A4]" strokeWidth={1.6} aria-hidden="true" />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索作品名称、选题或内容…"
                aria-label="搜索作品名称或内容"
                className="min-w-0 flex-1 bg-transparent text-[13px] text-[#17191D] outline-none placeholder:text-[#9AA0AC]"
              />
            </label>
            <select
              value={medium}
              onChange={(event) => setMedium(event.target.value as WorkMedium | "all")}
              aria-label="按创作类型筛选作品"
              className="h-9 min-w-[140px] rounded-xl border border-[#E9E6E0] bg-[#FAF8F4] px-3 text-[12px] text-[#525866] outline-none focus:border-[#FF7545]"
            >
              <option value="all">所有创作类型</option>
              {Object.entries(WORK_MEDIUM_LABELS).map(([key, label]) => (
                <option key={key} value={key}>{label}</option>
              ))}
            </select>
            <select
              value={projectFilter}
              onChange={(event) => setProjectFilter(event.target.value)}
              aria-label="按所属项目筛选作品"
              className="h-9 min-w-[150px] max-w-full rounded-xl border border-[#E9E6E0] bg-[#FAF8F4] px-3 text-[12px] text-[#525866] outline-none focus:border-[#FF7545]"
            >
              <option value="all">所有项目</option>
              <option value="unarchived">未归档</option>
              {(snapshot?.projects ?? []).map((project) => (
                <option key={project.id} value={project.id}>{project.name}</option>
              ))}
            </select>
          </div>

          {editorialDecks.length > 0 && (
            <div className="space-y-3">
              <div>
                <h2 className="text-[15px] font-semibold text-[#17191D]">
                  高颜值杂志图文作品（{editorialDecks.length}）
                </h2>
                <p className="text-[11.5px] text-[#777B83]">
                  点击任意封面直接回到图文工坊继续修改或重新导出 1080×1440 高清 PNG
                </p>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {editorialDecks
                  .filter((d) => {
                    const q = query.trim().toLowerCase();
                    if (!q) return true;
                    return (
                      d.topic.toLowerCase().includes(q) ||
                      d.postTitle.toLowerCase().includes(q) ||
                      d.postTags.some((t) => t.toLowerCase().includes(q))
                    );
                  })
                  .map((deckItem) => (
                    <article
                      key={deckItem.id}
                      onClick={() => onOpenEditorialDeck?.(deckItem.id)}
                      className="tactile-card tactile-press group flex cursor-pointer flex-col overflow-hidden rounded-[20px] p-3.5 hover:-translate-y-0.5"
                    >
                      <div className="flex items-start gap-3">
                        <div className="pointer-events-none shrink-0 overflow-hidden rounded-md">
                          {deckItem.pages[0] && (
                            <EditorialCardPoster
                              page={deckItem.pages[0]}
                              themeId={deckItem.themeId}
                              pageIndex={0}
                              totalPages={deckItem.pages.length}
                              authorMark={deckItem.authorMark}
                              width={88}
                            />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <h3 className="line-clamp-2 text-[13px] font-semibold text-[#17191D]">
                            {deckItem.postTitle || deckItem.topic}
                          </h3>
                          <div className="mt-1 text-[11px] text-[#777B83]">
                            {deckItem.pages.length} 页 ·{" "}
                            {EDITORIAL_THEMES.find((t) => t.id === deckItem.themeId)?.name}
                          </div>
                          {deckItem.lastExportedFiles?.length ? (
                            <span className="mt-1.5 inline-block rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700">
                              已导出 {deckItem.lastExportedFiles.length} 张 PNG
                            </span>
                          ) : null}
                          {opsRecords
                            .filter((r) => r.deckId === deckItem.id)
                            .slice(0, 2)
                            .map((rec) => (
                              <div
                                key={rec.id}
                                className="mt-1 truncate rounded-md bg-[#FAF8F4] px-1.5 py-0.5 text-[10.5px] font-medium text-[#525866]"
                                title={formatRecordInlineBadge(rec)}
                              >
                                {formatRecordInlineBadge(rec)}
                              </div>
                            ))}
                        </div>
                      </div>
                      <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-[#F0ECE4] pt-2 text-[11px] text-[#8C93A4]">
                        <span className="shrink-0 whitespace-nowrap">{new Date(deckItem.updatedAt).toLocaleDateString()}</span>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setOpsPreselectedDeck(deckItem);
                              setOpsDrawerTab("manual");
                              setOpsDrawerOpen(true);
                            }}
                            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[#E7E3DA] bg-[#FAF8F4] px-2 py-0.5 text-[10.5px] font-medium text-[#525866] hover:border-[#FF7545]/50 hover:text-[#C84A1E]"
                            title="记录这套图文在公众号或小红书的真实运营数据"
                          >
                            <BarChart3 className="h-3 w-3 shrink-0" />
                            记数据
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void deleteEditorialDeck(deckItem.id).then(setEditorialDecks);
                            }}
                            className="shrink-0 rounded p-1 hover:bg-rose-50 hover:text-rose-600"
                            title="删除图文作品"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                          <span className="shrink-0 whitespace-nowrap font-medium text-[#17191D]">继续编辑 →</span>
                        </div>
                      </div>
                    </article>
                  ))}
              </div>
            </div>
          )}

          {creatorDrafts.length > 0 && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-[15px] font-semibold text-[#17191D]">
                    创作 ADE 生产看板与草稿（{creatorDrafts.length}）
                  </h2>
                  <p className="text-[11.5px] text-[#777B83]">
                    按「待采编 → 待审文稿 → 画面制作 → 待发版」管理多条选题，随时回到对应闸门继续推进
                  </p>
                </div>
                <div className="inline-flex items-center rounded-xl border border-[#E5E2DB] bg-[#FAF8F4] p-0.5 text-[11.5px]">
                  <button
                    type="button"
                    onClick={() => setDraftViewMode("kanban")}
                    className={`rounded-lg px-2.5 py-1 font-medium transition ${
                      draftViewMode === "kanban"
                        ? "bg-white text-[#17191D] shadow-xs"
                        : "text-[#777B83] hover:text-[#17191D]"
                    }`}
                  >
                    看板视图
                  </button>
                  <button
                    type="button"
                    onClick={() => setDraftViewMode("grid")}
                    className={`rounded-lg px-2.5 py-1 font-medium transition ${
                      draftViewMode === "grid"
                        ? "bg-white text-[#17191D] shadow-xs"
                        : "text-[#777B83] hover:text-[#17191D]"
                    }`}
                  >
                    卡片视图
                  </button>
                </div>
              </div>
              {draftViewMode === "kanban" ? (
                <CreationKanbanBoard
                  drafts={creatorDrafts}
                  query={query}
                  batchPlanning={batchPlanning}
                  batchPlanProgress={batchPlanProgress}
                  onStartBatchPlan={() => {
                    if (batchPlanning) return;
                    cancelBatchPlanRef.current = false;
                    setBatchPlanning(true);
                    void runBacklogBatchPlan(creatorDrafts, {
                      saveDraft: async (updated) => {
                        const next = await saveCreatorFlowDraft(updated);
                        setCreatorDrafts(next);
                        return next;
                      },
                      shouldCancel: () => cancelBatchPlanRef.current,
                      onProgress: (p) => setBatchPlanProgress(p),
                    }).finally(() => {
                      setBatchPlanning(false);
                      setBatchPlanProgress(null);
                    });
                  }}
                  onStopBatchPlan={() => {
                    cancelBatchPlanRef.current = true;
                  }}
                  onOpenDraft={onOpenCreatorDraft}
                  onPublishDraft={onPublishCreatorDraft}
                  onDeleteDraft={(id) => {
                    void deleteCreatorFlowDraft(id).then(setCreatorDrafts);
                  }}
                  onChangeStage={(draft, nextStage) => {
                    void saveCreatorFlowDraft({ ...draft, adeStage: nextStage }).then(setCreatorDrafts);
                  }}
                  onSaveRetro={(draft, retro) => {
                    void saveCreatorFlowDraft({ ...draft, adeStage: "published", retro }).then(setCreatorDrafts);
                  }}
                />
              ) : (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
                {creatorDrafts.map((draft) => {
                  const firstImg = draft.lastCoverPath || Object.values(draft.shotImages ?? {})[0] || "";
                  return (
                    <article
                      key={draft.id}
                      className="flex flex-col overflow-hidden rounded-[18px] border border-[#E9E6E0] bg-white shadow-[0_2px_10px_rgba(23,25,29,0.03)] transition hover:border-[#D7D2C8]"
                    >
                      <div className="relative aspect-[16/9] overflow-hidden bg-[#14161C]">
                        {draft.lastVideoPath ? (
                          <video
                            src={saiosAssetUrl(draft.lastVideoPath)}
                            poster={firstImg ? saiosAssetUrl(firstImg) : undefined}
                            controls
                            playsInline
                            className="h-full w-full object-contain"
                          />
                        ) : firstImg ? (
                          <img
                            src={saiosAssetUrl(firstImg)}
                            alt={draft.topic}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="grid h-full w-full place-items-center text-[12px] text-slate-400">
                            草稿尚未出图
                          </div>
                        )}
                        <div className="pointer-events-none absolute left-2.5 top-2.5 flex items-center gap-1.5">
                          <span className="rounded-full bg-black/65 px-2.5 py-0.5 text-[10.5px] font-medium text-white backdrop-blur">
                            {draft.lastVideoPath
                              ? `短视频成片${draft.lastVideoDuration ? ` · ${draft.lastVideoDuration.toFixed(1)}s` : ""}`
                              : `草稿 · ${draft.plan.shots.length} 镜`}
                          </span>
                          {draft.viralScore ? (
                            <span className="rounded-full bg-[#FF7545] px-2.5 py-0.5 text-[10.5px] font-semibold text-white">
                              爆款分 {draft.viralScore}
                            </span>
                          ) : null}
                        </div>
                      </div>
                      <div className="flex flex-1 flex-col justify-between gap-3 p-4">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="line-clamp-1 text-[14.5px] font-semibold text-[#17191D]">{draft.topic}</div>
                            <div className="mt-1 text-[11.5px] text-[#8C93A4]">
                              更新于 {new Date(draft.updatedAt).toLocaleString()}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            {draft.lastVideoPath && (
                              <button
                                type="button"
                                onClick={() => { void revealVideo(draft.lastVideoPath!); }}
                                title="在文件夹中显示成片"
                                className="grid h-7 w-7 place-items-center rounded-lg text-[#777B83] hover:bg-[#F5F2EC] hover:text-[#17191D]"
                              >
                                <FolderOpen className="h-3.5 w-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                void deleteCreatorFlowDraft(draft.id).then(setCreatorDrafts);
                              }}
                              title="删除此草稿"
                              className="grid h-7 w-7 place-items-center rounded-lg text-[#9AA0AC] hover:bg-rose-50 hover:text-rose-600"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          {onOpenCreatorDraft && (
                            <button
                              type="button"
                              onClick={() => onOpenCreatorDraft(draft.id)}
                              className="flex-1 rounded-xl border border-[#E5E2DB] bg-[#FAF8F4] px-3 py-2 text-[12px] font-medium text-[#17191D] transition hover:bg-[#F1EDE4]"
                            >
                              继续编辑
                            </button>
                          )}
                          {onPublishCreatorDraft && (
                            <button
                              type="button"
                              onClick={() => onPublishCreatorDraft(draft)}
                              className="flex-1 rounded-xl bg-[#17191D] px-3 py-2 text-[12px] font-medium text-white transition hover:opacity-90"
                            >
                              去平台发布 →
                            </button>
                          )}
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
              )}
            </div>
          )}

          {unavailableDomains.length > 0 && (
            <p role="status" className="rounded-xl border border-[#d6b782]/55 bg-[#fbf0dc]/75 px-4 py-2.5 text-[12px] text-ink-2">
              有 {unavailableDomains.length} 个创作类型暂时无法读取，其余作品仍可查看。刷新后会重新尝试。
            </p>
          )}

          {error && (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-cinnabar/25 bg-cinnabar/5 px-4 py-3 text-[12px] text-cinnabar">
              <span>作品列表读取失败：{error}</span>
              <button type="button" onClick={() => void refresh()} className="rounded-full border border-cinnabar/30 px-3 py-1.5 hover:bg-cinnabar/5">重试</button>
            </div>
          )}

          {loading && !snapshot ? (
            <div className="flex min-h-56 items-center justify-center gap-3 text-[13px] text-ink-3" role="status">
              <LoaderCircle className="h-5 w-5 animate-spin" strokeWidth={1.5} aria-hidden="true" />
              正在读取作品
            </div>
          ) : works.length > 0 ? (
            <>
              <div className="flex items-center justify-between text-[12px] text-ink-3">
                <span>显示 {works.length} 件{works.length !== snapshot?.works.length ? ` / ${snapshot?.works.length ?? 0} 件` : ""}</span>
                {loading && <span>正在更新…</span>}
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                {works.map((work, index) => (
                  <div key={work.workKey} className="rise" style={{ animationDelay: `${Math.min(index, 8) * 35}ms` }}>
                    <WorkCard work={work} projectName={projectName(work.projectId)} onResume={onResume} />
                  </div>
                ))}
              </div>
            </>
          ) : !error ? (
            <div className="rise grid min-h-64 place-items-center rounded-2xl border border-dashed border-line bg-paper/35 px-6 text-center">
              <div>
                <span className="mx-auto grid h-14 w-14 place-items-center rounded-2xl border border-line bg-paper/80 text-ink-3">
                  <ImageIcon className="h-7 w-7" strokeWidth={1.3} aria-hidden="true" />
                </span>
                <h2 className="mt-4 text-[16px] font-medium text-ink">{snapshot?.works.length ? "没有找到符合条件的作品" : "你的作品会在这里慢慢聚起来"}</h2>
                <p className="mt-1.5 text-[12px] text-ink-3">
                  {snapshot?.works.length ? "换个关键词，或清除筛选条件。" : "完成并保存的创作会从各自的工作空间汇集到这里。"}
                </p>
                {!snapshot?.works.length && (
                  <button
                    type="button"
                    onClick={onReturnToChat}
                    className="mt-4 inline-flex items-center gap-2 rounded-xl bg-[#17191D] px-4 py-2 text-[12px] font-medium text-white transition hover:opacity-90"
                  >
                    <Plus className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
                    去 02 图文工坊创作新作品
                  </button>
                )}
                {snapshot?.works.length ? (
                  <button type="button" onClick={clearFilters} className="mt-4 rounded-full border border-line bg-paper/75 px-4 py-2 text-[12px] text-ink-2 hover:text-cinnabar">清除筛选</button>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      </div>
      <OpsAnalyticsDrawer
        open={opsDrawerOpen}
        onClose={() => setOpsDrawerOpen(false)}
        initialTab={opsDrawerTab}
        preselectedDeck={opsPreselectedDeck}
        onRecordsChanged={setOpsRecords}
        onAutoSyncPlatform={onAutoSyncAnalytics}
      />
    </section>
  );
}
