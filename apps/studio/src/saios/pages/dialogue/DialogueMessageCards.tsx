import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  FileCheck2,
  Film,
  FolderOpen,
  Layers,
  ListChecks,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Wand2,
  XCircle,
} from "lucide-react";
import {
  type DialogueApprovalTicket,
  type DialogueArtifactRef,
  type DialogueCitation,
  type DialogueMediaItem,
  type DialogueMessage,
  type DialogueTask,
  navigateWithContext,
  saiosAssetUrl,
} from "../../saios-api";
import type { SaiosPageId } from "../../saios-types";
import { DialogueNovelCardView, type DialogueNovelCardProps } from "./DialogueNovelCard";
import { DialogueTaskCard } from "./DialogueTaskCard";

export const STATUS_META: Record<string, { label: string; color: string; bg: string }> = {
  reply_only: { label: "对话回复完成", color: "#9fd2ff", bg: "rgb(36 82 145 / 35%)" },
  task_created: { label: "任务已创建", color: "#7dd3fc", bg: "rgb(14 116 144 / 35%)" },
  running: { label: "正在执行", color: "#67e8f9", bg: "rgb(8 145 178 / 35%)" },
  awaiting_approval: { label: "等待确认", color: "#fcd34d", bg: "rgb(146 64 14 / 40%)" },
  cancel_requested: { label: "取消请求中", color: "#fdba74", bg: "rgb(154 52 18 / 45%)" },
  failed: { label: "执行失败", color: "#fda4af", bg: "rgb(136 19 55 / 45%)" },
  reconcile_pending: { label: "等待状态对账", color: "#fdba74", bg: "rgb(154 52 18 / 45%)" },
  artifact_saved: { label: "产物已保存", color: "#86efac", bg: "rgb(22 101 52 / 40%)" },
  artifact_verified: { label: "产物已验证可重新打开", color: "#4ade80", bg: "rgb(20 83 45 / 50%)" },
  adopted: { label: "用户已采纳", color: "#34d399", bg: "rgb(6 95 70 / 50%)" },
  awaiting_confirmation: { label: "待你确认保存", color: "#fbbf24", bg: "rgb(251 191 36 / 16%)" },
  needs_attention: { label: "需要补充", color: "#fb923c", bg: "rgb(251 146 60 / 16%)" },
  rejected: { label: "已驳回结果", color: "#cbd5e1", bg: "rgb(51 65 85 / 45%)" },
  stopped: { label: "已停止生成", color: "#cbd5e1", bg: "rgb(51 65 85 / 45%)" },
  cancelled: { label: "已取消", color: "#cbd5e1", bg: "rgb(51 65 85 / 45%)" },
};

const INTENT_LABELS: Record<string, string> = {
  direct_qa: "直接问答",
  project_query: "项目资料查询",
  creative_plan: "创作规划",
  execute_task: "创作任务执行",
  result_check: "结果核验",
  chat_image_gen: "对话生图",
  chat_image_edit: "对话改图",
  chat_video_gen: "对话视频",
  chat_novel: "对话小说",
  chat_novel_deconstruct: "智能拆书",
  chat_novel_script: "漫剧剧本",
  clarify_needed: "待补充信息",
};

const TICKET_STATUS_LABELS: Record<string, string> = {
  pending: "待确认",
  consumed: "已确认执行",
  denied: "已拒绝",
  expired: "已过期",
};

const STEP_STATUS_LABELS: Record<string, string> = {
  pending: "待执行",
  completed: "已完成",
  awaiting_approval: "等待确认",
  failed: "失败",
  running: "正在执行",
};

export interface DialogueNavTarget {
  page: SaiosPageId;
  context: Record<string, unknown>;
}

/**
 * 构建对话引用卡片打开目标：按媒介映射工作台专用深链 ID，
 * 确保同一作品从对话、首页、工作台任一入口都能落到准确对象位置。
 */
export function buildCitationNavigation(cit: DialogueCitation): DialogueNavTarget {
  const rawPage = cit.targetPage || "knowledge";
  const page = (rawPage === "image-studio" ? "image" : rawPage) as SaiosPageId;
  let objectContext: Record<string, unknown> = {};
  if (page === "novel") {
    if (cit.objectKind === "revision") {
      objectContext = {
        bookId: cit.sourceId,
        chapterId: cit.objectParentId ?? undefined,
        revisionId: cit.objectId ?? undefined,
      };
    } else {
      objectContext = { bookId: cit.sourceId, chapterId: cit.objectId ?? undefined };
    }
  } else if (page === "comic") {
    objectContext = { comicId: cit.sourceId, panelId: cit.objectId ?? undefined };
  } else if (page === "video") {
    objectContext = { videoProjectId: cit.sourceId, shotId: cit.objectId ?? undefined };
  } else if (page === "image") {
    objectContext =
      cit.objectKind === "layer" || rawPage === "image-studio"
        ? { studioDocId: cit.sourceId, layerId: cit.objectId ?? undefined }
        : { workId: cit.sourceId };
  } else if (page === "music") {
    objectContext = { trackId: cit.sourceId, barId: cit.objectId ?? undefined };
  } else if (page === "character") {
    objectContext = { characterId: cit.sourceId };
  } else if (page === "drawing") {
    objectContext = { drawingProjectId: cit.sourceId };
  } else if (page === "knowledge") {
    objectContext = { docId: cit.sourceId };
  }
  return {
    page,
    context: {
      projectId: cit.projectId ?? undefined,
      workId: cit.sourceId,
      workKey: cit.workKey ?? undefined,
      ...objectContext,
    },
  };
}

/** 构建对话产物卡片打开目标：兼容全部七个创作工作台与知识库。 */
export function buildArtifactNavigation(art: DialogueArtifactRef): DialogueNavTarget {
  const page = (art.medium === "image-studio" ? "image" : art.targetPage || "novel") as SaiosPageId;
  let context: Record<string, unknown>;
  if (art.medium === "image-studio") {
    context = { studioDocId: art.id, workId: art.id, workKey: art.workKey };
  } else if (art.medium === "image") {
    context = { sourceImagePath: art.filePath ?? undefined, workId: art.id, workKey: art.workKey };
  } else if (art.medium === "drawing") {
    context = { drawingProjectId: art.id, workId: art.id, workKey: art.workKey };
  } else if (art.medium === "novel") {
    context = { bookId: art.id, workId: art.id, workKey: art.workKey };
  } else if (art.medium === "video" || art.medium === "video-project") {
    context = { videoProjectId: art.id, workId: art.id, workKey: art.workKey };
  } else if (art.medium === "comic") {
    context = { comicId: art.id, workId: art.id, workKey: art.workKey };
  } else if (art.medium === "music") {
    context = { trackId: art.id, workId: art.id, workKey: art.workKey };
  } else if (art.medium === "character") {
    context = { characterId: art.id, workId: art.id, workKey: art.workKey };
  } else if (art.medium === "knowledge") {
    context = { docId: art.id, workId: art.id, workKey: art.workKey };
  } else {
    context = { workId: art.id, workKey: art.workKey };
  }
  return {
    page,
    context: {
      projectId: art.projectId ?? undefined,
      ...context,
    },
  };
}

/** 构建对话任务卡片「打开作品」目标，支持小说、视频、漫画、音乐、角色、图像、绘制动画。 */
export function buildTaskNavigation(task: DialogueTask): DialogueNavTarget {
  const kind = (task.kind ?? "").toLowerCase();
  const workId = task.resultWorkId ?? undefined;
  if (kind.includes("novel")) {
    return {
      page: "novel",
      context: {
        projectId: task.projectId,
        bookId: task.bookId ?? workId,
        chapterId: task.chapterId,
        revisionId: task.bookId ? workId : undefined,
      },
    };
  }
  if (kind.includes("comic")) {
    return {
      page: "comic",
      context: { projectId: task.projectId, comicId: workId, workId },
    };
  }
  if (kind.includes("music")) {
    return {
      page: "music",
      context: { projectId: task.projectId, trackId: workId, workId },
    };
  }
  if (kind.includes("character")) {
    return {
      page: "character",
      context: { projectId: task.projectId, characterId: workId, workId },
    };
  }
  if (kind.includes("drawing")) {
    return {
      page: "drawing",
      context: { projectId: task.projectId, drawingProjectId: workId, workId },
    };
  }
  if (kind.includes("image")) {
    return {
      page: "image",
      context: {
        projectId: task.projectId,
        studioDocId: workId?.startsWith("doc-") ? workId : undefined,
        workId,
      },
    };
  }
  return {
    page: "video",
    context: {
      projectId: task.projectId,
      videoProjectId: workId,
      workId,
      workKey: workId ? `video-project:${workId}` : undefined,
    },
  };
}

function openCitationTarget(cit: DialogueCitation) {
  const nav = buildCitationNavigation(cit);
  navigateWithContext(nav.page, nav.context);
}

function openArtifactTarget(art: DialogueArtifactRef) {
  const nav = buildArtifactNavigation(art);
  navigateWithContext(nav.page, nav.context);
}

export function DialogueMessageExtras({
  msg,
  threadId,
  activeTargetMediaId,
  busyTicketId,
  onResolveApproval,
  onAdoptArtifact,
  onPickProject,
  task,
  taskBusy,
  onTaskResume,
  onTaskCancel,
  onTaskSave,
  onOpenTaskWork,
  onQuoteMedia,
  onGenerateVideoFromImage,
  onPreviewMedia,
  onRetryMedia,
  onRetryVideoDownload,
  onReconcileMedia,
  onCancelMedia,
  novelBusy,
  onCommitNovelAction,
  onQuickNovelFollowup,
  onGenerateShotImage,
  onCreateBookFromTemplate,
}: {
  msg: DialogueMessage;
  threadId?: string;
  activeTargetMediaId?: string;
  busyTicketId: string;
  onResolveApproval: (ticket: DialogueApprovalTicket, approved: boolean) => void;
  onAdoptArtifact: (messageId: string, adopted: boolean) => void;
  /** 需要项目才能回答时，把用户直接带到项目选择器（不代替用户做选择）。 */
  onPickProject?: () => void;
  task?: DialogueTask | null;
  taskBusy?: boolean;
  onTaskResume?: () => void;
  onTaskCancel?: () => void;
  onTaskSave?: () => void;
  onOpenTaskWork?: () => void;
  onQuoteMedia?: (item: DialogueMediaItem, messageId: string) => void;
  onGenerateVideoFromImage?: (item: DialogueMediaItem, messageId: string) => void;
  onPreviewMedia?: (item: DialogueMediaItem) => void;
  onRetryMedia?: (item: DialogueMediaItem) => void;
  onRetryVideoDownload?: (item: DialogueMediaItem) => void;
  onReconcileMedia?: () => void;
  onCancelMedia?: (item: DialogueMediaItem) => void;
  novelBusy?: boolean;
  onCommitNovelAction?: DialogueNovelCardProps["onCommitAction"];
  onQuickNovelFollowup?: DialogueNovelCardProps["onQuickFollowup"];
  onGenerateShotImage?: DialogueNovelCardProps["onGenerateShotImage"];
  onCreateBookFromTemplate?: DialogueNovelCardProps["onCreateBookFromTemplate"];
}) {
  const statusInfo = task?.status === "interrupted"
    ? { label: "任务已中断", color: "#fbbf24", bg: "rgb(251 191 36 / 16%)" }
    : msg.deliveryStatus
      ? STATUS_META[msg.deliveryStatus]
      : null;
  const citations = msg.citations ?? [];
  const plan = msg.plan;
  const ticket = msg.pendingApproval;
  const artifacts = msg.artifacts ?? [];
  const toolCalls = msg.toolCalls ?? [];
  const media = msg.media ?? [];
  const novelCard = msg.novelCard ?? null;

  if (!statusInfo && !citations.length && !plan && !ticket && !artifacts.length && !toolCalls.length && !task && !media.length && !novelCard) {
    return null;
  }

  return (
    <div className="yuncai-message-extras" style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 10 }}>
      {novelCard && (
        <DialogueNovelCardView
          card={novelCard}
          messageId={msg.id}
          threadId={threadId}
          busy={novelBusy}
          onCommitAction={onCommitNovelAction}
          onQuickFollowup={onQuickNovelFollowup}
          onGenerateShotImage={onGenerateShotImage}
          onCreateBookFromTemplate={onCreateBookFromTemplate}
        />
      )}
      {media.length > 0 && (
        <div
          aria-label="对话生成的媒体结果"
          style={{
            display: "grid",
            gridTemplateColumns:
              media.length === 1
                ? "minmax(0, 1fr)"
                : "repeat(auto-fit, minmax(220px, 1fr))",
            gap: 10,
            width: "100%",
          }}
        >
          {media.map((item) => {
            const isVideo = item.kind === "video";
            const fileMissing = Boolean(item.fileMissing);
            const done = item.status === "done" && Boolean(item.filePath) && !fileMissing;
            const running = item.status === "pending" || item.status === "running";
            const reconcilePending = item.status === "reconcile_pending";
            const downloadFailed = item.status === "download_failed";
            const isActiveTarget = Boolean(activeTargetMediaId && activeTargetMediaId === item.id);
            const mediaUrl = item.filePath ? saiosAssetUrl(item.filePath) : "";
            const aspect =
              item.ratio === "16:9"
                ? "16 / 9"
                : item.ratio === "9:16"
                  ? "9 / 16"
                  : item.ratio === "1:1"
                    ? "1 / 1"
                    : "3 / 4";
            const cancelNote =
              item.cancelState === "cancel_requested"
                ? "已请求取消，等待上游确认"
                : item.cancelState === "unsupported"
                  ? "当前服务不支持取消运行中的任务"
                  : item.cancelState === "cancelled"
                    ? "已取消"
                    : "";

            return (
              <div
                key={item.id}
                data-media-id={item.id}
                data-media-kind={item.kind}
                data-active-target={isActiveTarget ? "true" : "false"}
                style={{
                  borderRadius: 12,
                  overflow: "hidden",
                  border: isActiveTarget
                    ? "1.5px solid #38bdf8"
                    : "1px solid rgb(125 211 252 / 26%)",
                  boxShadow: isActiveTarget ? "0 0 0 2px rgb(56 189 248 / 24%)" : undefined,
                  background: "rgb(6 14 34 / 82%)",
                  display: "flex",
                  flexDirection: "column",
                }}
              >
                <div
                  style={{
                    position: "relative",
                    aspectRatio: isVideo && item.ratio === "9:16" ? "9 / 14" : aspect,
                    maxHeight: isVideo ? 360 : undefined,
                    background: "rgb(10 21 48 / 90%)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    overflow: "hidden",
                  }}
                >
                  <span
                    style={{
                      position: "absolute",
                      top: 8,
                      left: 8,
                      zIndex: 2,
                      padding: "2px 8px",
                      borderRadius: 999,
                      background: "rgba(3, 8, 22, 0.8)",
                      border: "1px solid rgba(255,255,255,0.22)",
                      color: "#fff",
                      fontSize: 11,
                      fontWeight: 700,
                      pointerEvents: "none",
                    }}
                  >
                    {isVideo
                      ? `视频${item.batchNo ? ` v${item.batchNo}` : ""}${item.durationSecs ? ` · ${item.durationSecs}s` : ""}`
                      : `#${item.index}${item.batchNo && item.batchNo > 1 ? ` · v${item.batchNo}` : ""}`}
                  </span>
                  <div
                    style={{
                      position: "absolute",
                      top: 8,
                      right: 8,
                      zIndex: 2,
                      display: "flex",
                      gap: 4,
                      flexWrap: "wrap",
                      justifyContent: "flex-end",
                      pointerEvents: "none",
                    }}
                  >
                    {isActiveTarget && (
                      <span
                        style={{
                          padding: "2px 7px",
                          borderRadius: 999,
                          background: "rgba(16, 185, 129, 0.9)",
                          color: "#fff",
                          fontSize: 10,
                          fontWeight: 700,
                        }}
                      >
                        当前修改对象
                      </span>
                    )}
                    {item.sourceLabel && (
                      <span
                        style={{
                          padding: "2px 8px",
                          borderRadius: 999,
                          background: "rgba(14, 165, 233, 0.85)",
                          color: "#fff",
                          fontSize: 10.5,
                          fontWeight: 600,
                        }}
                      >
                        {item.generationMode === "i2v_redo" ? item.sourceLabel : `基于 ${item.sourceLabel}`}
                      </span>
                    )}
                  </div>

                  {done ? (
                    isVideo ? (
                      <video
                        controls
                        preload="metadata"
                        playsInline
                        src={mediaUrl}
                        aria-label={`视频播放器 ${item.prompt.slice(0, 36)}`}
                        style={{
                          width: "100%",
                          height: "100%",
                          objectFit: "contain",
                          display: "block",
                          background: "#020617",
                        }}
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() => onPreviewMedia?.(item)}
                        aria-label={`预览第 ${item.index} 张图`}
                        style={{
                          width: "100%",
                          height: "100%",
                          padding: 0,
                          border: 0,
                          background: "transparent",
                          cursor: "zoom-in",
                        }}
                      >
                        <img
                          src={mediaUrl}
                          alt={`#${item.index} ${item.prompt.slice(0, 40)}`}
                          style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                        />
                      </button>
                    )
                  ) : running ? (
                    <div
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "center",
                        gap: 8,
                        padding: 16,
                        textAlign: "center",
                        color: "#bae6fd",
                        fontSize: 12,
                      }}
                    >
                      <Loader2 size={22} className="animate-spin" />
                      <span>
                        {isVideo
                          ? item.status === "running"
                            ? `视频生成中${typeof item.progress === "number" ? `（${item.progress}%）` : "…"}`
                            : "视频任务排队中…"
                          : item.status === "running"
                            ? `正在生成第 ${item.index} 张…`
                            : `第 ${item.index} 张排队中…`}
                      </span>
                      {cancelNote && (
                        <span style={{ fontSize: 11, color: "#fcd34d" }}>{cancelNote}</span>
                      )}
                      {onCancelMedia && item.cancelState !== "unsupported" && (
                        <button
                          type="button"
                          className="saios-btn-ghost is-sm"
                          style={{ height: 24, fontSize: 10.5 }}
                          onClick={() => onCancelMedia(item)}
                        >
                          {item.cancelState === "cancel_requested" ? "已请求取消" : "取消"}
                        </button>
                      )}
                    </div>
                  ) : reconcilePending ? (
                    <div
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "center",
                        gap: 8,
                        padding: 16,
                        textAlign: "center",
                        color: "#fdba74",
                        fontSize: 11.5,
                      }}
                    >
                      <AlertTriangle size={18} />
                      <span>{item.error || "外部任务状态待对账，请勿重复提交"}</span>
                      {onReconcileMedia && (
                        <button
                          type="button"
                          className="saios-btn-ghost is-sm"
                          style={{ height: 24, fontSize: 10.5 }}
                          onClick={() => onReconcileMedia()}
                        >
                          <RefreshCw size={11} /> 立即对账
                        </button>
                      )}
                    </div>
                  ) : downloadFailed || fileMissing ? (
                    <div
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "center",
                        gap: 8,
                        padding: 16,
                        textAlign: "center",
                        color: "#fda4af",
                        fontSize: 11.5,
                      }}
                    >
                      <AlertTriangle size={18} />
                      <span>
                        {fileMissing
                          ? isVideo
                            ? "本地视频文件已缺失或被移除，已隐藏播放器"
                            : "本地图片文件已缺失或被移除"
                          : item.error || "成片下载失败（上游已生成，可重试下载）"}
                      </span>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "center" }}>
                        {isVideo && item.upstreamJobId && onRetryVideoDownload && (
                          <button
                            type="button"
                            className="saios-btn-primary is-sm"
                            style={{ height: 24, fontSize: 10.5 }}
                            onClick={() => onRetryVideoDownload(item)}
                          >
                            <Download size={11} /> 重新下载成片
                          </button>
                        )}
                        {onRetryMedia && (
                          <button
                            type="button"
                            className="saios-btn-ghost is-sm"
                            style={{ height: 24, fontSize: 10.5 }}
                            onClick={() => onRetryMedia(item)}
                          >
                            <RefreshCw size={11} /> 重新生成
                          </button>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "center",
                        gap: 8,
                        padding: 16,
                        textAlign: "center",
                        color: "#fda4af",
                        fontSize: 11.5,
                      }}
                    >
                      <AlertTriangle size={18} />
                      <span>{item.error || (item.status === "cancelled" ? "已取消" : "生成失败")}</span>
                      {onRetryMedia && (
                        <button
                          type="button"
                          className="saios-btn-ghost is-sm"
                          style={{ height: 24, fontSize: 10.5 }}
                          onClick={() => onRetryMedia(item)}
                        >
                          <RefreshCw size={11} /> 手动重试
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {done && item.filePath && (
                  <div
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      alignItems: "center",
                      gap: 5,
                      padding: "7px 8px",
                      borderTop: "1px solid rgb(92 135 209 / 18%)",
                      background: "rgb(4 10 26 / 88%)",
                    }}
                  >
                    {onQuoteMedia && (
                      <button
                        type="button"
                        onClick={() => onQuoteMedia(item, msg.id)}
                        className="saios-btn-primary is-sm"
                        style={{ height: 24, padding: "0 8px", fontSize: 11 }}
                        title={
                          isVideo
                            ? "选中此视频继续在对话里调整运镜或重做一版"
                            : `选中第 ${item.index} 张图继续对话修改`
                        }
                      >
                        <Wand2 size={11} /> 继续修改
                      </button>
                    )}
                    <a
                      href={mediaUrl}
                      download={isVideo ? `yuncai-${item.id}.mp4` : `yuncai-${item.id}.png`}
                      className="saios-btn-ghost is-sm"
                      style={{ height: 24, padding: "0 7px", fontSize: 10.5, textDecoration: "none" }}
                      title={isVideo ? "下载视频成片" : "下载原图"}
                    >
                      <Download size={11} /> 下载
                    </a>

                    {isVideo ? (
                      <button
                        type="button"
                        className="saios-btn-ghost is-sm"
                        style={{ height: 24, padding: "0 7px", fontSize: 10.5, marginLeft: "auto" }}
                        onClick={() =>
                          navigateWithContext("video", {
                            videoPath: item.filePath,
                            imagePaths: item.sourceImagePath ? [item.sourceImagePath] : [],
                            title: item.prompt.slice(0, 20) || "对话生成短片",
                            returnThreadId: threadId,
                          })
                        }
                        title="在视频编辑器中精剪、调整分镜或配乐"
                      >
                        <Film size={11} /> 打开视频编辑器
                      </button>
                    ) : (
                      <details style={{ marginLeft: "auto", position: "relative" }}>
                        <summary
                          className="saios-btn-ghost is-sm"
                          style={{
                            height: 24,
                            padding: "0 7px",
                            fontSize: 10.5,
                            cursor: "pointer",
                            listStyle: "none",
                            display: "inline-flex",
                            alignItems: "center",
                          }}
                        >
                          更多 ▾
                        </summary>
                        <div
                          style={{
                            display: "flex",
                            gap: 4,
                            flexWrap: "wrap",
                            marginTop: 5,
                            justifyContent: "flex-end",
                          }}
                        >
                          {onGenerateVideoFromImage && (
                            <button
                              type="button"
                              className="saios-btn-ghost is-sm"
                              style={{ height: 23, padding: "0 7px", fontSize: 10.5 }}
                              onClick={() => onGenerateVideoFromImage(item, msg.id)}
                              title="在当前对话中把这张图做成 5 秒短视频"
                            >
                              <Film size={11} /> 做成视频
                            </button>
                          )}
                          <button
                            type="button"
                            className="saios-btn-ghost is-sm"
                            style={{ height: 23, padding: "0 7px", fontSize: 10.5 }}
                            onClick={() =>
                              navigateWithContext("image", {
                                sourceImagePath: item.filePath,
                                mode: "social",
                              })
                            }
                            title="带入小红书/公众号图文贴图排版"
                          >
                            <Sparkles size={11} /> 做贴图
                          </button>
                          <button
                            type="button"
                            className="saios-btn-ghost is-sm"
                            style={{ height: 23, padding: "0 7px", fontSize: 10.5 }}
                            onClick={() =>
                              navigateWithContext("image", {
                                sourceImagePath: item.filePath,
                                mode: "studio",
                              })
                            }
                            title="在专业编辑器中局部重绘或进设计画布"
                          >
                            <Layers size={11} /> 精修
                          </button>
                        </div>
                      </details>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {task && (
        <DialogueTaskCard
          task={task}
          ticket={ticket}
          busy={taskBusy}
          onResume={() => onTaskResume?.()}
          onCancel={() => onTaskCancel?.()}
          onSave={() => onTaskSave?.()}
          onOpenWork={() => onOpenTaskWork?.()}
        />
      )}
      {statusInfo && (
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <span
            aria-label={`执行状态：${statusInfo.label}`}
            style={{
              fontSize: 10.5,
              fontWeight: 600,
              padding: "2px 8px",
              borderRadius: 999,
              color: statusInfo.color,
              background: statusInfo.bg,
              border: `1px solid ${statusInfo.color}44`,
            }}
          >
            {statusInfo.label}
          </span>
          {msg.intent && (
            <span className="saios-tag" style={{ fontSize: 10 }}>
              {INTENT_LABELS[msg.intent] ?? msg.intent}
            </span>
          )}
        </div>
      )}

      {msg.intent === "clarify_needed" && onPickProject && (
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 11.5 }}>
          <span style={{ color: "#fcd34d" }}>这条需要先选定项目才能查资料或写作品。</span>
          <button
            type="button"
            onClick={onPickProject}
            className="saios-btn-primary is-sm"
            style={{ height: 24, fontSize: 11 }}
          >
            <FolderOpen size={11} /> 去选项目
          </button>
        </div>
      )}

      {plan && (
        <details
          className="yuncai-plan-card"
          style={{
            background: "rgb(7 17 38 / 72%)",
            border: "1px solid var(--saios-line)",
            borderRadius: 8,
            padding: "7px 10px",
            fontSize: 11.5,
          }}
        >
          <summary
            aria-label={`展开创作计划，共 ${plan.steps.length} 个步骤`}
            style={{ cursor: "pointer", display: "flex", alignItems: "center", gap: 6, fontWeight: 600, color: "#cfe4ff" }}
          >
            <ListChecks size={13} /> 创作计划与步骤 ({plan.steps.length}) · {plan.estimatedImpact}
          </summary>
          <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
            {plan.steps.map((st, idx) => (
              <div
                key={st.stepId}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  gap: 8,
                  padding: "4px 6px",
                  borderRadius: 6,
                  background: "rgb(12 26 54 / 65%)",
                }}
              >
                <span>
                  {idx + 1}. {st.title}
                </span>
                <span className="saios-tag" style={{ fontSize: 10 }}>
                  {STEP_STATUS_LABELS[st.status] ?? st.status}
                </span>
              </div>
            ))}
          </div>
        </details>
      )}

      {toolCalls.length > 0 && (
        <details style={{ fontSize: 10.5, color: "var(--saios-muted)" }}>
          <summary style={{ cursor: "pointer" }} aria-label="展开工具执行详情">
            执行详情 ({toolCalls.length} 项调用记录)
          </summary>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 5 }}>
            {toolCalls.map((tc) => (
              <span
                key={tc.callId}
                className="saios-tag"
                title={tc.error || tc.summary}
                style={{
                  fontSize: 10.5,
                  color: tc.status === "completed" ? "#86efac" : "#fda4af",
                }}
              >
                {tc.toolName}: {tc.status === "completed" ? "完成" : "失败"} ({tc.durationMs}ms)
              </span>
            ))}
          </div>
        </details>
      )}

      {citations.length > 0 && (
        <div
          className="yuncai-citation-card"
          style={{
            background: "rgb(8 20 44 / 68%)",
            border: "1px solid rgb(92 135 209 / 25%)",
            borderRadius: 8,
            padding: "7px 10px",
            display: "flex",
            flexDirection: "column",
            gap: 5,
          }}
        >
          <div style={{ fontSize: 11, fontWeight: 600, color: "#9fd2ff" }}>
            引用来源 ({citations.length})
          </div>
          {citations.map((cit, i) => (
            <div
              key={`${cit.sourceId}-${i}`}
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 8,
                fontSize: 11,
                padding: "4px 6px",
                borderRadius: 6,
                background: "rgb(5 13 30 / 65%)",
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600, color: "#e6f0ff" }}>
                  《{cit.title}》 <span style={{ color: "var(--saios-muted)", fontWeight: 400 }}>({cit.location})</span>
                </div>
                {cit.excerpt && (
                  <div style={{ color: "var(--saios-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {cit.excerpt}
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => openCitationTarget(cit)}
                className="saios-btn-ghost is-sm"
                style={{ height: 22, fontSize: 10.5, whiteSpace: "nowrap" }}
              >
                <ExternalLink size={11} /> 打开来源
              </button>
            </div>
          ))}
        </div>
      )}

      {ticket && (
        <div
          className="yuncai-approval-card"
          role="region"
          aria-label="操作确认审批卡"
          style={{
            background: "rgb(56 34 10 / 45%)",
            border: "1px solid rgb(251 191 36 / 45%)",
            borderRadius: 9,
            padding: "10px 12px",
            display: "flex",
            flexDirection: "column",
            gap: 6,
            fontSize: 11.5,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <span style={{ fontWeight: 700, color: "#fde68a", display: "flex", alignItems: "center", gap: 6 }}>
              <ShieldAlert size={14} /> 需要确认：{ticket.targetSummary}
            </span>
            <span className="saios-tag" style={{ fontSize: 10 }}>
              {TICKET_STATUS_LABELS[ticket.status] ?? ticket.status}
            </span>
          </div>
          <div style={{ color: "#fef3c7" }}>{ticket.diffPreview}</div>
          <div style={{ fontSize: 10.5, color: "#fcd34d" }}>
            预计影响与费用：{ticket.estimatedCost}
          </div>
          <details style={{ fontSize: 10, color: "rgb(253 230 138 / 75%)" }}>
            <summary style={{ cursor: "pointer" }}>核验基线详情</summary>
            <div style={{ marginTop: 3 }}>
              能力标识: {ticket.toolName} · 基线版本: {ticket.baseVersion}
            </div>
          </details>
          {ticket.status === "pending" && (
            <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
              <button
                type="button"
                disabled={busyTicketId === ticket.ticketId}
                onClick={() => onResolveApproval(ticket, true)}
                className="saios-btn-primary is-sm"
              >
                <CheckCircle2 size={12} /> {busyTicketId === ticket.ticketId ? "执行中…" : "确认执行"}
              </button>
              <button
                type="button"
                disabled={busyTicketId === ticket.ticketId}
                onClick={() => onResolveApproval(ticket, false)}
                className="saios-btn-ghost is-sm"
              >
                <XCircle size={12} /> 拒绝（无副作用）
              </button>
            </div>
          )}
        </div>
      )}

      {artifacts.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {artifacts.map((art) => (
            <div
              className="yuncai-artifact-card"
              key={art.workKey + art.versionToken}
              style={{
                background: "rgb(11 46 33 / 45%)",
                border: "1px solid rgb(52 211 153 / 40%)",
                borderRadius: 8,
                padding: "8px 10px",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                fontSize: 11.5,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                <FileCheck2 size={14} style={{ color: "#4ade80" }} />
                <div>
                  <div style={{ fontWeight: 600, color: "#dcfce7" }}>{art.title}</div>
                  <div style={{ fontSize: 10.5, color: "#86efac" }}>
                    {art.reopenable ? "已核验可重新打开" : art.saved ? "已保存（待核验）" : "任务待完成"} · 版本 {art.versionToken}
                  </div>
                  {art.filePath && (
                    <details style={{ fontSize: 10, color: "rgb(134 239 172 / 80%)", marginTop: 2 }}>
                      <summary style={{ cursor: "pointer" }}>存储详情</summary>
                      <div style={{ wordBreak: "break-all", marginTop: 2 }}>{art.filePath}</div>
                    </details>
                  )}
                </div>
              </div>
              <div style={{ display: "flex", gap: 6 }}>
                {art.reopenable && (
                  <button
                    type="button"
                    onClick={() => openArtifactTarget(art)}
                    className="saios-btn-ghost is-sm"
                    style={{ height: 24, fontSize: 10.5 }}
                  >
                    <ExternalLink size={11} /> 打开作品
                  </button>
                )}
                {!art.adopted && msg.deliveryStatus !== "adopted" && (
                  <button
                    type="button"
                    onClick={() => onAdoptArtifact(msg.id, true)}
                    className="saios-btn-primary is-sm"
                    style={{ height: 24, fontSize: 10.5 }}
                  >
                    采纳结果
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {msg.deliveryStatus === "reconcile_pending" && (
        <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, color: "#fdba74" }}>
          <AlertTriangle size={13} /> 外部任务状态未知，请在右侧「运行追踪」中执行状态对账，切勿重复提交付费任务。
        </div>
      )}
    </div>
  );
}
