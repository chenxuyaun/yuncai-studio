import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertCircle, BarChart3, CheckCircle2, Inbox, Loader2, RefreshCw } from "lucide-react";
import { computeOpsDiagnostics } from "../../redesign/ops-analytics/ops-analytics-analyzer";
import {
  listOpsRecords,
  OPS_ANALYTICS_UPDATED_EVENT,
} from "../../redesign/ops-analytics/ops-analytics-store";
import {
  formatCompactCount,
  type OpsAnalyticsRecord,
} from "../../redesign/ops-analytics/ops-analytics-types";
import { CategoryFilters } from "./components/CategoryFilters";
import { CommentSequelDialog } from "./components/CommentSequelDialog";
import { CreateTopicDialog } from "./components/CreateTopicDialog";
import { PasteLinkDialog } from "./components/PasteLinkDialog";
import { SourceTabs } from "./components/SourceTabs";
import { TopicCard } from "./components/TopicCard";
import { TopicDetailDrawer } from "./components/TopicDetailDrawer";
import { TopicHeader } from "./components/TopicHeader";
import { TopicSearch } from "./components/TopicSearch";
import { useTopics } from "./hooks/useTopics";
import type { Topic, TopicHandoffContext } from "./types/topic";

export interface TopicDiscoveryPageProps {
  onStartShortVideo: (context: TopicHandoffContext) => void;
  onOpenSettings?: () => void;
}

export function buildTopicHandoffContext(topic: Topic): TopicHandoffContext {
  return {
    topicId: topic.id,
    title: topic.title,
    summary: topic.summary,
    hook: topic.hook,
    category: topic.category,
    platform: topic.platform,
    originalUrl: topic.originalUrl,
    painPoints: topic.analysis?.audiencePainPoints,
    contentStructure: topic.analysis?.contentStructure,
    creativeAngles: topic.analysis?.creativeAngles,
    notes: topic.notes,
    sourceLabel: `01 选题发现 · ${topic.platform === "douyin" ? "抖音" : "小红书"}`,
    nonce: crypto.randomUUID(),
  };
}

export function TopicDiscoveryPage({
  onStartShortVideo,
  onOpenSettings,
}: TopicDiscoveryPageProps) {
  const {
    topics,
    visibleTopics,
    loading,
    liveRefreshing,
    liveStatusText,
    refreshLiveTopics,
    error,
    reload,
    sourceTab,
    setSourceTab,
    category,
    setCategory,
    searchInput,
    setSearchInput,
    sortBy,
    setSortBy,
    favoriteCount,
    toggleFavorite,
    createTopic,
    deleteTopic,
    runAnalysis,
    clearAllFilters,
  } = useTopics();

  const [detailTopicId, setDetailTopicId] = useState<string | null>(null);
  const [pasteLinkOpen, setPasteLinkOpen] = useState(false);
  const [commentSequelOpen, setCommentSequelOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [opsRecords, setOpsRecords] = useState<OpsAnalyticsRecord[]>([]);

  useEffect(() => {
    const sync = () => {
      void listOpsRecords().then(setOpsRecords);
    };
    sync();
    window.addEventListener(OPS_ANALYTICS_UPDATED_EVENT, sync);
    return () => window.removeEventListener(OPS_ANALYTICS_UPDATED_EVENT, sync);
  }, []);

  const opsDiagnostics = useMemo(() => computeOpsDiagnostics(opsRecords), [opsRecords]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((prev) => (prev === msg ? null : prev)), 2600);
  }, []);

  const activeDetailTopic = useMemo(
    () => (detailTopicId ? topics.find((t) => t.id === detailTopicId) ?? null : null),
    [detailTopicId, topics],
  );

  const handleToggleFavorite = useCallback(
    async (topicId: string) => {
      const nowCollected = await toggleFavorite(topicId);
      showToast(nowCollected ? "已收藏到「我的收藏」" : "已取消收藏");
    },
    [showToast, toggleFavorite],
  );

  const handleAnalyzePainPoints = useCallback(
    (topic: Topic) => {
      setDetailTopicId(topic.id);
      if (topic.analysisStatus === "idle") {
        void runAnalysis(topic.id);
      }
    },
    [runAnalysis],
  );

  const handleMakeShortVideo = useCallback(
    (topic: Topic) => {
      try {
        onStartShortVideo(buildTopicHandoffContext(topic));
      } catch (err) {
        showToast(`跳转创作工坊失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [onStartShortVideo, showToast],
  );

  const hasActiveFilter = sourceTab !== "all" || category !== "全部" || searchInput.trim().length > 0;

  return (
    <div
      className="relative flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-[#F7F5F1] text-[#17191D]"
      style={{ fontFamily: '"Inter", "Noto Sans SC", "PingFang SC", "Segoe UI", sans-serif' }}
    >
      {/* 顶部右侧柔和暖橙编辑式光影（还原设计图氛围，零赛博霓虹） */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute right-0 top-0 h-44 w-[420px] opacity-45"
        style={{
          background:
            "radial-gradient(ellipse at 92% 12%, rgba(255, 138, 84, 0.32) 0%, rgba(255, 185, 145, 0.14) 48%, transparent 74%)",
        }}
      />

      {/* 主内容滚动区 */}
      <div className="relative min-h-0 flex-1 overflow-y-auto px-6 py-6 md:px-9 md:py-7">
        <div className="mx-auto w-full max-w-[1560px] space-y-5 pb-10">
          {/* 4.1 顶部 */}
          <TopicHeader
            liveRefreshing={liveRefreshing}
            onRefreshLive={() => {
              void refreshLiveTopics(false).then((res) => {
                if (res.count > 0) showToast(`已刷新 ${res.count} 条实时公开热榜选题（0 封号风险）`);
                else showToast(res.error || "刷新实时热榜失败，请检查网络或桌面服务");
              });
            }}
            onOpenCommentSequel={() => setCommentSequelOpen(true)}
            onOpenPasteLink={() => setPasteLinkOpen(true)}
            onOpenCreateTopic={() => setCreateOpen(true)}
          />

          {/* 本号实战风向标（有真实运营复盘数据时浮现，帮你在挑热榜前先看清自己账号吃什么题材） */}
          {opsDiagnostics.totalRecords > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#FFD9C7] bg-[#FFF8F4] px-4 py-2.5 text-[12px]">
              <div className="flex flex-wrap items-center gap-2 text-[#17191D]">
                <BarChart3 className="h-4 w-4 shrink-0 text-[#FF7545]" />
                <span className="font-semibold">本号实战风向标：</span>
                {opsDiagnostics.wechat.count > 0 && (
                  <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-medium text-emerald-700 ring-1 ring-emerald-200">
                    公众号均阅 {formatCompactCount(opsDiagnostics.wechat.avgViews)}
                  </span>
                )}
                {opsDiagnostics.xhs.count > 0 && (
                  <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-medium text-rose-700 ring-1 ring-rose-200">
                    小红书均看 {formatCompactCount(opsDiagnostics.xhs.avgViews)}
                    {opsDiagnostics.xhs.primaryRatePct !== null
                      ? ` · 点击 ${opsDiagnostics.xhs.primaryRatePct}%`
                      : ""}
                  </span>
                )}
                {opsDiagnostics.kindComparison[0] && (
                  <span className="text-[#525866]">
                    优先挑「<strong>{opsDiagnostics.kindComparison[0].label}</strong>」类选题
                  </span>
                )}
              </div>
              {opsDiagnostics.keyTakeaways[0] && (
                <span className="text-[11.5px] text-[#C84A1E]">
                  {opsDiagnostics.keyTakeaways[0]}
                </span>
              )}
            </div>
          )}

          {/* 4.2 来源导航 Tab */}
          <SourceTabs
            activeTab={sourceTab}
            favoriteCount={favoriteCount}
            onChange={setSourceTab}
          />

          {/* 4.3 搜索与真实排序 */}
          <TopicSearch
            value={searchInput}
            sortBy={sortBy}
            onChange={setSearchInput}
            onSortChange={setSortBy}
          />

          {/* 4.4 领域快捷筛选 */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CategoryFilters selected={category} onChange={setCategory} />
            <span className="text-[12px] text-[#8C93A4]">
              共 {visibleTopics.length} 条选题 · {liveStatusText}
            </span>
          </div>

          {/* 异常与空态处理 */}
          {loading ? (
            <div className="flex min-h-[260px] flex-col items-center justify-center gap-2 text-[13px] text-[#777B83]">
              <Loader2 className="h-6 w-6 animate-spin text-[#FF7545]" />
              <span>正在加载选题工作台…</span>
            </div>
          ) : error ? (
            <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-rose-200 bg-white px-6 py-12 text-center">
              <AlertCircle className="h-7 w-7 text-rose-500" />
              <div className="text-[14px] font-semibold text-[#17191D]">选题数据加载失败</div>
              <p className="text-[12px] text-[#777B83]">{error}</p>
              <button
                type="button"
                onClick={() => { void reload(); }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#17191D] px-4 py-2 text-[12px] font-medium text-white"
              >
                <RefreshCw className="h-3.5 w-3.5" /> 重新加载
              </button>
            </div>
          ) : visibleTopics.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2.5 rounded-2xl border border-[#E9E6E0] bg-white px-6 py-14 text-center">
              <Inbox className="h-8 w-8 text-[#B5B9C3]" />
              <div className="text-[14px] font-semibold text-[#17191D]">
                {sourceTab === "favorites"
                  ? "还没有收藏的选题"
                  : searchInput.trim()
                    ? `没有找到与「${searchInput.trim()}」相关的选题`
                    : "当前筛选条件下暂无选题"}
              </div>
              <p className="text-[12px] text-[#777B83]">
                {sourceTab === "favorites"
                  ? "点击任意选题卡片右上角的星标即可收藏到这里"
                  : "你可以清除筛选条件，或者点击右上角「新建我的选题」"}
              </p>
              {hasActiveFilter && (
                <button
                  type="button"
                  onClick={clearAllFilters}
                  className="mt-1 rounded-xl border border-[#E5E2DB] bg-[#FAF8F4] px-4 py-1.5 text-[12px] font-medium text-[#17191D] hover:bg-[#F1ECE3]"
                >
                  清除全部筛选
                </button>
              )}
            </div>
          ) : (
            /* 5. 三列自适应选题卡片网格 */
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
              {visibleTopics.map((topic) => (
                <TopicCard
                  key={topic.id}
                  topic={topic}
                  onToggleFavorite={(id) => { void handleToggleFavorite(id); }}
                  onOpenDetail={(t) => setDetailTopicId(t.id)}
                  onAnalyzePainPoints={handleAnalyzePainPoints}
                  onMakeShortVideo={handleMakeShortVideo}
                />
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 右侧选题详情 & AI 拆解抽屉 */}
      <TopicDetailDrawer
        topic={activeDetailTopic}
        onClose={() => setDetailTopicId(null)}
        onToggleFavorite={(id) => { void handleToggleFavorite(id); }}
        onRunAnalysis={(id, force) => { void runAnalysis(id, force); }}
        onDeleteTopic={(id) => {
          void deleteTopic(id);
          showToast("已删除该自建选题");
        }}
        onMakeShortVideo={handleMakeShortVideo}
        onOpenSettings={onOpenSettings}
      />

      {/* 评论区痛点挖续篇弹窗 */}
      <CommentSequelDialog
        open={commentSequelOpen}
        onClose={() => setCommentSequelOpen(false)}
        onStartEditorial={(context) => {
          onStartShortVideo(context);
        }}
      />

      {/* 粘贴链接拆解弹窗 */}
      <PasteLinkDialog
        open={pasteLinkOpen}
        onClose={() => setPasteLinkOpen(false)}
        onSaveTopic={async (input, startAnalysis) => {
          const res = await createTopic(input);
          if (res.ok && res.topic) {
            showToast("已保存为我的选题");
            if (startAnalysis) {
              setDetailTopicId(res.topic.id);
              void runAnalysis(res.topic.id);
            }
          }
          return res;
        }}
      />

      {/* 新建我的选题弹窗 */}
      <CreateTopicDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreate={async (input, startCreating) => {
          const res = await createTopic(input);
          if (res.ok && res.topic) {
            showToast("新选题已保存到本地");
            if (startCreating) {
              handleMakeShortVideo(res.topic);
            }
          }
          return res;
        }}
      />

      {/* Toast 反馈 */}
      {toast && (
        <div className="pointer-events-none fixed bottom-6 right-6 z-50 inline-flex items-center gap-2 rounded-xl bg-[#17191D] px-4 py-2.5 text-[12px] font-medium text-white shadow-lg">
          <CheckCircle2 className="h-4 w-4 text-[#FF7545]" />
          <span>{toast}</span>
        </div>
      )}
    </div>
  );
}
