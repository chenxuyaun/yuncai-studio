import { useMemo, useState } from "react";
import { ArrowRight, BarChart3, CheckCircle2, FolderOpen, Loader2, Sparkles, Square, Trash2 } from "lucide-react";
import type { CreatorFlowDraftRecord } from "../creator-flow/creator-flow-store";
import { revealVideo } from "../../lib/api-video";
import { saiosAssetUrl } from "../../saios/saios-api";
import type { BatchPlanProgress } from "./batch-planner";
import { ACTIVITY_STATE_META, CREATION_STAGE_META, type CreationStage } from "./contracts";
import { buildCreationKanbanColumns } from "./kanban-model";
import { computeRetroSummary, type PublishRetroRecord } from "./retro-model";

interface CreationKanbanBoardProps {
  drafts: CreatorFlowDraftRecord[];
  query?: string;
  batchPlanning?: boolean;
  batchPlanProgress?: BatchPlanProgress | null;
  onStartBatchPlan?: () => void;
  onStopBatchPlan?: () => void;
  onOpenDraft?: (draftId: string) => void;
  onPublishDraft?: (draft: CreatorFlowDraftRecord) => void;
  onDeleteDraft?: (draftId: string) => void;
  onChangeStage?: (draft: CreatorFlowDraftRecord, nextStage: CreationStage) => void;
  onSaveRetro?: (draft: CreatorFlowDraftRecord, retro: PublishRetroRecord) => void;
}

/**
 * Creation ADE 4 列生产看板（借鉴 Vibe Kanban 状态机 + 批处理调度 + 发布复盘闭环）：
 * 待采编（支持一键批量采编）-> 待审文稿（Plan 闸门）-> 画面制作（Build）-> 待发版 / 已发布复盘。
 */
export function CreationKanbanBoard({
  drafts,
  query = "",
  batchPlanning = false,
  batchPlanProgress = null,
  onStartBatchPlan,
  onStopBatchPlan,
  onOpenDraft,
  onPublishDraft,
  onDeleteDraft,
  onChangeStage,
  onSaveRetro,
}: CreationKanbanBoardProps) {
  const columns = useMemo(() => buildCreationKanbanColumns(drafts, query), [drafts, query]);
  const retroSummary = useMemo(
    () => computeRetroSummary(drafts.map((d) => d.retro)),
    [drafts],
  );
  const [retroEditingId, setRetroEditingId] = useState<string | null>(null);
  const [retroViews, setRetroViews] = useState("");
  const [retroLikes, setRetroLikes] = useState("");
  const [retroFavs, setRetroFavs] = useState("");
  const [retroNote, setRetroNote] = useState("");

  const openRetroEditor = (draft: CreatorFlowDraftRecord) => {
    setRetroEditingId(draft.id);
    setRetroViews(String(draft.retro?.views ?? ""));
    setRetroLikes(String(draft.retro?.likes ?? ""));
    setRetroFavs(String(draft.retro?.favorites ?? ""));
    setRetroNote(draft.retro?.note ?? "");
  };

  return (
    <div className="space-y-3">
      {retroSummary.publishedCount > 0 && (
        <div className="flex flex-wrap items-center gap-4 rounded-xl border border-emerald-200/80 bg-emerald-50/55 px-3.5 py-2 text-[11.5px] text-emerald-900">
          <span className="inline-flex items-center gap-1.5 font-semibold">
            <BarChart3 className="h-3.5 w-3.5 text-emerald-700" />
            复盘看板（已记录 {retroSummary.publishedCount} 条）
          </span>
          <span>累计播放 <b className="font-mono">{retroSummary.totalViews.toLocaleString()}</b></span>
          <span>点赞 <b className="font-mono">{retroSummary.totalLikes.toLocaleString()}</b></span>
          <span>收藏 <b className="font-mono">{retroSummary.totalFavorites.toLocaleString()}</b></span>
          <span>平均收藏率 <b className="font-mono">{retroSummary.avgSaveRatePct}%</b></span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
        {columns.map((col) => (
          <div
            key={col.id}
            className="flex min-h-[260px] flex-col rounded-2xl border border-[#E9E6E0] bg-[#FAF8F4]/85 p-3"
          >
            <div className="mb-3 flex items-start justify-between gap-2 px-0.5">
              <div className="flex items-center gap-2">
                <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${col.accentClass}`} />
                <div>
                  <div className="text-[13px] font-semibold text-[#17191D]">
                    {col.title}
                    <span className="ml-1.5 rounded-full bg-white px-1.5 py-0.5 font-mono text-[10.5px] text-[#777B83] ring-1 ring-[#E9E6E0]">
                      {col.tasks.length}
                    </span>
                  </div>
                  <div className="text-[10.5px] text-[#8C93A4]">{col.subtitle}</div>
                </div>
              </div>

              {col.id === "backlog" && col.tasks.length > 0 && (onStartBatchPlan || onStopBatchPlan) && (
                batchPlanning ? (
                  <button
                    type="button"
                    onClick={onStopBatchPlan}
                    className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-rose-600 px-2 text-[10.5px] font-medium text-white hover:bg-rose-700"
                  >
                    <Square className="h-2.5 w-2.5 fill-current" />
                    <span>
                      停止 ({batchPlanProgress?.done ?? 0}/{batchPlanProgress?.total ?? col.tasks.length})
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={onStartBatchPlan}
                    title="对本列所有待采编选题依次执行：联网查证 → 撰写原稿 → 160去AI味，并自动推入「待审文稿」"
                    className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-[#17191D] px-2 text-[10.5px] font-medium text-white hover:opacity-90"
                  >
                    <Sparkles className="h-3 w-3 text-[#FF7545]" />
                    <span>批量采编</span>
                  </button>
                )
              )}
            </div>

            {col.id === "backlog" && batchPlanning && batchPlanProgress && (
              <div className="mb-2 flex items-center gap-1.5 rounded-lg bg-[#FFF0E8] px-2.5 py-1.5 text-[10.5px] text-[#C24A1F]">
                <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                <span className="truncate">
                  采编中 ({batchPlanProgress.done}/{batchPlanProgress.total})：{batchPlanProgress.currentTopic}
                </span>
              </div>
            )}

            {col.tasks.length === 0 ? (
              <div className="grid flex-1 place-items-center rounded-xl border border-dashed border-[#E2DDD3] bg-white/50 p-4 text-center text-[11.5px] text-[#9AA0AC]">
                暂无处于「{col.title}」的选题
              </div>
            ) : (
              <div className="space-y-2.5">
                {col.tasks.map((task) => {
                  const meta = CREATION_STAGE_META[task.stage];
                  const draft = task.sourceDraft;
                  const editingThisRetro = retroEditingId === task.id && draft;
                  return (
                    <article
                      key={task.id}
                      className="flex flex-col gap-2 rounded-xl border border-[#EAE6DE] bg-white p-3 shadow-[0_1px_4px_rgba(23,25,29,0.03)] transition hover:border-[#D4CFC4]"
                    >
                      <div className="flex items-start gap-2.5">
                        {task.coverPath && (
                          <img
                            src={saiosAssetUrl(task.coverPath)}
                            alt={task.topic}
                            className="h-12 w-12 shrink-0 rounded-lg object-cover ring-1 ring-black/5"
                          />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="line-clamp-2 text-[12.5px] font-semibold leading-snug text-[#17191D]">
                            {task.topic}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-[#8C93A4]">
                            <span className="rounded bg-[#F5F2EC] px-1.5 py-0.5 font-medium text-[#525866]">
                              {meta.shortLabel}
                            </span>
                            <span>{task.primaryPlatform === "xhs" ? "小红书" : "抖音"}</span>
                            {task.shotCount > 0 && (
                              <span>
                                图 {task.readyImageCount}/{task.shotCount}
                              </span>
                            )}
                            {task.finalVideoDuration ? (
                              <span className="font-mono text-emerald-700">
                                {task.finalVideoDuration.toFixed(0)}s
                              </span>
                            ) : null}
                            {(() => {
                              const act =
                                batchPlanning && batchPlanProgress?.currentTopic === task.topic
                                  ? "active"
                                  : task.activity ?? "idle";
                              const meta = ACTIVITY_STATE_META[act];
                              const cls =
                                meta.tone === "rose"
                                  ? "bg-rose-50 text-rose-700 ring-1 ring-rose-200"
                                  : meta.tone === "amber"
                                    ? "bg-amber-50 text-amber-800"
                                    : meta.tone === "blue"
                                      ? "bg-sky-50 text-sky-700 animate-pulse"
                                      : meta.tone === "emerald"
                                        ? "bg-emerald-50 text-emerald-700"
                                        : "bg-slate-100 text-slate-600";
                              return (
                                <span className={`rounded-full px-1.5 py-0.5 text-[9.5px] font-medium ${cls}`}>
                                  {meta.label}
                                </span>
                              );
                            })()}
                          </div>
                        </div>
                      </div>

                      {task.blockedReason && (
                        <div className="rounded-lg border border-rose-200 bg-rose-50/80 px-2 py-1 text-[10.5px] text-rose-700">
                          熔断：{task.blockedReason}
                        </div>
                      )}

                      {draft?.retro && !editingThisRetro && (
                        <div className="rounded-lg bg-emerald-50/70 px-2 py-1 text-[10.5px] text-emerald-800">
                          播放 {draft.retro.views} · 赞 {draft.retro.likes} · 藏 {draft.retro.favorites}
                          {draft.retro.note ? ` · ${draft.retro.note}` : ""}
                        </div>
                      )}

                      {editingThisRetro && onSaveRetro && (
                        <div className="space-y-1.5 rounded-lg border border-[#E5E2DB] bg-[#FAF8F4] p-2 text-[11px]">
                          <div className="grid grid-cols-3 gap-1.5">
                            <input
                              type="number"
                              min={0}
                              placeholder="播放"
                              value={retroViews}
                              onChange={(e) => setRetroViews(e.target.value)}
                              className="h-7 rounded border border-[#E5E2DB] bg-white px-1.5 text-[11px] outline-none focus:border-[#FF7545]"
                            />
                            <input
                              type="number"
                              min={0}
                              placeholder="点赞"
                              value={retroLikes}
                              onChange={(e) => setRetroLikes(e.target.value)}
                              className="h-7 rounded border border-[#E5E2DB] bg-white px-1.5 text-[11px] outline-none focus:border-[#FF7545]"
                            />
                            <input
                              type="number"
                              min={0}
                              placeholder="收藏"
                              value={retroFavs}
                              onChange={(e) => setRetroFavs(e.target.value)}
                              className="h-7 rounded border border-[#E5E2DB] bg-white px-1.5 text-[11px] outline-none focus:border-[#FF7545]"
                            />
                          </div>
                          <input
                            placeholder="复盘一句（如：前3秒留存好/标题不够戳痛点）"
                            value={retroNote}
                            onChange={(e) => setRetroNote(e.target.value)}
                            className="h-7 w-full rounded border border-[#E5E2DB] bg-white px-2 text-[11px] outline-none focus:border-[#FF7545]"
                          />
                          <div className="flex justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => setRetroEditingId(null)}
                              className="rounded px-2 py-0.5 text-[10.5px] text-[#777B83] hover:text-[#17191D]"
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                onSaveRetro(draft, {
                                  views: Math.max(0, Number(retroViews) || 0),
                                  likes: Math.max(0, Number(retroLikes) || 0),
                                  favorites: Math.max(0, Number(retroFavs) || 0),
                                  note: retroNote.trim(),
                                  recordedAt: Date.now(),
                                });
                                setRetroEditingId(null);
                              }}
                              className="rounded bg-[#17191D] px-2.5 py-0.5 text-[10.5px] font-medium text-white"
                            >
                              保存复盘
                            </button>
                          </div>
                        </div>
                      )}

                      <div className="flex items-center justify-between gap-1.5 border-t border-[#F3F0EA] pt-2">
                        <div className="flex items-center gap-1">
                          {task.finalVideoPath && (
                            <button
                              type="button"
                              onClick={() => { void revealVideo(task.finalVideoPath!); }}
                              title="在文件夹中打开本地成品"
                              className="grid h-7 w-7 place-items-center rounded-lg text-[#777B83] hover:bg-[#F5F2EC] hover:text-[#17191D]"
                            >
                              <FolderOpen className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {onDeleteDraft && (
                            <button
                              type="button"
                              onClick={() => onDeleteDraft(task.id)}
                              title="删除草稿"
                              className="grid h-7 w-7 place-items-center rounded-lg text-[#9AA0AC] hover:bg-rose-50 hover:text-rose-600"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5">
                          {onChangeStage && draft && task.stage === "ready_to_publish" && (
                            <button
                              type="button"
                              onClick={() => onChangeStage(draft, "published")}
                              title="标记为已发布复盘"
                              className="inline-flex h-7 items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 text-[10.5px] font-medium text-emerald-700 hover:bg-emerald-100"
                            >
                              <CheckCircle2 className="h-3 w-3" />
                              <span>已发布</span>
                            </button>
                          )}
                          {onSaveRetro && draft && task.stage === "published" && (
                            <button
                              type="button"
                              onClick={() => openRetroEditor(draft)}
                              className="inline-flex h-7 items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 text-[10.5px] font-medium text-emerald-800 hover:bg-emerald-100"
                            >
                              <BarChart3 className="h-3 w-3" />
                              <span>{draft.retro ? "改复盘" : "记复盘"}</span>
                            </button>
                          )}
                          {onOpenDraft && (
                            <button
                              type="button"
                              onClick={() => onOpenDraft(task.id)}
                              className="inline-flex h-7 items-center gap-1 rounded-lg border border-[#E5E2DB] bg-[#FAF8F4] px-2.5 text-[11px] font-medium text-[#17191D] hover:bg-[#EFECE5]"
                            >
                              <span>进入处理</span>
                              <ArrowRight className="h-3 w-3" />
                            </button>
                          )}
                          {task.hasFinalVideo && onPublishDraft && draft && (
                            <button
                              type="button"
                              onClick={() => onPublishDraft(draft)}
                              className="inline-flex h-7 items-center rounded-lg bg-[#17191D] px-2.5 text-[11px] font-medium text-white hover:opacity-90"
                            >
                              发布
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
        ))}
      </div>
    </div>
  );
}
