/**
 * 一轮创作的 assistant 结果卡片：状态、并排结果、定位画布、重试、取消、固定基准、改这张。
 *
 * 取消按钮如实反映后端能力：排队中可取消；运行中只有 job_capabilities.cancelRunning
 * 为 true 才显示取消，否则明说任务仍在后端运行（不显示假按钮）。
 * 「停止跟踪」（超时）与「已落定」分开：停止跟踪的轮次显示继续跟踪入口，
 * 按 job ID 重新对账，不谎报失败，也不诱导重复下单。
 * 动效（chat-motion-scope 内）：排队/出图中的格子是骨架屏 + 扫光，成图淡入；
 * 「对话动效」关掉或系统 reduced-motion 时全部停用（CSS 侧兜底）。
 */
import {
  Crosshair,
  ImagePlus,
  Loader2,
  Pin,
  RefreshCw,
  Save,
  X,
} from "lucide-react";

import { assetUrl, fileNameOf, inTauri, pickSavePath, saveAs } from "../../lib/api";
import type { StudioTurn, TurnJob } from "../../lib/studioTurns";
import { imgFallback } from "../../lib/img-fallback";

const STATUS_STYLE: Record<string, string> = {
  排队中: "bg-status-review text-[#9a7a3d] dark:text-[#d3bc85]",
  运行中: "bg-brand-soft text-brand",
  完成: "bg-status-done text-[#5c7a5c] dark:text-[#9dbb9d]",
  失败: "bg-destructive/10 text-destructive",
  已取消: "bg-canvas text-fg-muted",
};

export function StudioTurnCard({
  turn,
  pinnedPath,
  cancelRunning,
  onLocate,
  onRetry,
  onResume,
  onCancel,
  onPinBase,
  onEditThis,
  onError,
}: {
  turn: StudioTurn;
  /** 当前固定基准的路径（按钮态用） */
  pinnedPath: string | null;
  /** 后端能力：运行中的任务能否取消（t1 job_capabilities，未知按不支持） */
  cancelRunning: boolean;
  onLocate: (nodeId: string) => void;
  onRetry: () => void;
  /** 停止跟踪后：按 job ID 重新对账并恢复轮询 */
  onResume: () => void;
  onCancel: (jobId: string) => void;
  onPinBase: (path: string | null) => void;
  onEditThis: (path: string) => void;
  onError: (message: string) => void;
}) {
  const done = turn.jobs.filter((job) => job.status === "完成" && job.path);
  const running = turn.jobs.some((job) => !["完成", "失败", "已取消"].includes(job.status));
  const stopped = turn.trackingStopped === true && !turn.settled;

  const save = async (path: string) => {
    const target = await pickSavePath(fileNameOf(path));
    if (!target) return;
    try {
      await saveAs(path, target);
    } catch (cause) {
      onError(String(cause));
    }
  };

  return (
    <div
      className="rounded-lg border border-hairline bg-surface px-3 py-2.5"
      data-field={`turn-${turn.id}`}
    >
      {/* 头：参数摘要 + 整批状态 */}
      <div className="flex flex-wrap items-center gap-2 text-[10px] text-fg-muted">
        <span className="font-mono text-fg">{turn.ratio}</span>
        <span>· {turn.longEdge}px</span>
        <span>· {turn.count} 张</span>
        {turn.source && (
          <span className="flex min-w-0 items-center gap-1 rounded-full bg-canvas px-1.5 py-0.5">
            <ImagePlus size={9} strokeWidth={2} />
            <span className="max-w-[120px] truncate">{turn.source.name}</span>
          </span>
        )}
        <span className="ml-auto">{new Date(turn.ts).toLocaleTimeString()}</span>
      </div>

      {turn.error && (
        <div className="mt-2 rounded-[6px] border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/45 px-2 py-1.5 text-[11px] text-red-700 dark:text-red-300">
          {turn.error}
        </div>
      )}

      {/* 停止跟踪 ≠ 失败：超时只是前端不再轮询，后端可能仍在跑。
          给「继续跟踪」按 job ID 对账，不给「重试」诱导重复下单。 */}
      {stopped && (
        <div className="mt-2 rounded-[6px] border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/45 px-2 py-1.5 text-[11px] text-amber-700 dark:text-amber-300">
          <p className="leading-relaxed">
            超过 10 分钟未落定，已停止跟踪（不是失败）。后端可能仍在运行
            {cancelRunning ? "，可取消运行中的任务。" : "；运行中的任务无法取消（当前模型不支持），会继续在后端跑。"}
          </p>
          <button
            type="button"
            onClick={onResume}
            className="mt-1.5 flex items-center gap-1 rounded-[6px] border border-amber-300 dark:border-amber-800 px-2 py-0.5 text-[10px] hover:bg-amber-100 dark:hover:bg-amber-900/40"
            title="按 job ID 向后端账本重新对账：已完成就显示结果，仍在跑就恢复轮询"
          >
            <RefreshCw size={10} strokeWidth={2} />
            继续跟踪（按 job ID 对账）
          </button>
        </div>
      )}

      {/* 结果组：并排；一格一 job */}
      <div
        className={`mt-2 grid gap-2 ${turn.jobs.length > 1 ? "grid-cols-2" : "grid-cols-1"}`}
      >
        {turn.jobs.length === 0 && !turn.error && (
          <div className="text-[11px] text-fg-muted">提交中…</div>
        )}
        {turn.jobs.map((job, index) => (
          <StudioJobCell
            key={job.jobId}
            job={job}
            index={index}
            pinned={!!job.path && job.path === pinnedPath}
            onLocate={job.nodeId ? () => onLocate(job.nodeId!) : undefined}
            onPin={job.path ? () => onPinBase(job.path === pinnedPath ? null : job.path) : undefined}
            onEdit={job.path ? () => onEditThis(job.path!) : undefined}
            onSave={job.path ? () => void save(job.path!) : undefined}
            // 取消如实反映能力：排队中可取消；运行中仅当后端支持（cancelRunning）
            onCancel={
              job.status === "排队中" || (job.status === "运行中" && cancelRunning)
                ? () => onCancel(job.jobId)
                : undefined
            }
          />
        ))}
      </div>

      {/* 运行中但不可取消：如实说明，不显示假按钮；停止跟踪的横幅里已说过就不重复 */}
      {running && !cancelRunning && !stopped && (
        <p className="mt-1.5 text-[10px] leading-relaxed text-fg-muted">
          运行中的任务暂不支持取消（当前模型），仍在后端正常生成，完成后会自动落到画布。
        </p>
      )}

      {turn.settled && (done.length > 0 || turn.error) && (
        <div className="mt-2 flex items-center justify-end">
          <button
            type="button"
            onClick={onRetry}
            disabled={running}
            className="flex items-center gap-1 rounded-[6px] border border-hairline px-2 py-1 text-[10px] text-fg-muted hover:text-fg disabled:opacity-40"
            title="用同样的提示词、参数和引用再出一批（新的一轮，新的 job）"
          >
            <RefreshCw size={10} strokeWidth={2} />
            重试这一轮
          </button>
        </div>
      )}
    </div>
  );
}

function StudioJobCell({
  job,
  index,
  pinned,
  onLocate,
  onPin,
  onEdit,
  onSave,
  onCancel,
}: {
  job: TurnJob;
  index: number;
  pinned: boolean;
  onLocate?: () => void;
  onPin?: () => void;
  onEdit?: () => void;
  onSave?: () => void;
  onCancel?: () => void;
}) {
  const style = STATUS_STYLE[job.status] ?? "bg-canvas text-fg-muted";
  return (
    <div className="flex flex-col gap-1.5">
      <div
        className={`relative flex min-h-[120px] items-center justify-center overflow-hidden rounded-[6px] border ${
          pinned ? "border-brand" : "border-hairline"
        } bg-canvas`}
      >
        {job.status === "完成" && job.path ? (
          <button
            type="button"
            onClick={onLocate}
            className="block h-full w-full"
            title={
              job.message
                ? // 完成但有附加问题（如历史未入库）：图照常显示，说明挂在悬停里
                  `出图完成，但：${job.message}`
                : onLocate
                  ? "在画布上定位这个结果"
                  : undefined
            }
          >
            <img
              src={inTauri ? assetUrl(job.path) : job.path}
              onError={imgFallback}
              alt={`第 ${index + 1} 张`}
              className="chat-img-in max-h-[240px] w-full object-contain"
            />
            {job.message && (
              <span className="absolute right-1.5 top-1.5 rounded-[4px] bg-amber-500/90 px-1.5 py-0.5 text-[9px] font-medium text-white">
                完成但有警告
              </span>
            )}
          </button>
        ) : job.status === "失败" ? (
          <span className="px-3 text-center text-[11px] leading-relaxed text-destructive">
            {job.message ?? "失败"}
          </span>
        ) : job.status === "已取消" ? (
          <span className={`flex items-center gap-1.5 rounded-full px-2 py-1 text-[10px] ${style}`}>
            {job.status}
          </span>
        ) : (
          // 排队中 / 运行中：骨架屏扫光 + 状态角标，比孤零零一个药丸更像「正在生成」
          <div className="ws-skeleton absolute inset-0" aria-hidden>
            <span className="absolute inset-0 flex items-center justify-center">
              <span className={`flex items-center gap-1.5 rounded-full px-2 py-1 text-[10px] ${style}`}>
                <Loader2 size={11} strokeWidth={2} className="animate-spin" />
                {job.status === "运行中" ? "出图中…" : "排队中…"}
              </span>
            </span>
          </div>
        )}
        <span className="absolute left-1.5 top-1.5 rounded-[4px] border border-hairline bg-surface/85 px-1.5 py-0.5 text-[9px] text-fg-muted backdrop-blur-sm">
          {index + 1}
          {pinned ? " · 基准" : ""}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-[10px]">
        {onPin && (
          <button
            type="button"
            onClick={onPin}
            className={`flex items-center gap-1 hover:underline ${pinned ? "text-brand" : "text-fg-muted hover:text-fg"}`}
            title={pinned ? "解除固定基准" : "固定为基准：后续修改默认以这张为引用"}
          >
            <Pin size={10} strokeWidth={2} />
            {pinned ? "已固定" : "固定为基准"}
          </button>
        )}
        {onEdit && (
          <button
            type="button"
            onClick={onEdit}
            className="flex items-center gap-1 text-fg-muted hover:text-fg"
            title="以这张为引用，改一句话重出"
          >
            <ImagePlus size={10} strokeWidth={2} />
            改这张
          </button>
        )}
        {onLocate && (
          <button
            type="button"
            onClick={onLocate}
            className="flex items-center gap-1 text-fg-muted hover:text-fg"
            title="跳到画布上的节点"
          >
            <Crosshair size={10} strokeWidth={2} />
            定位
          </button>
        )}
        {onSave && (
          <button
            type="button"
            onClick={onSave}
            className="flex items-center gap-1 text-fg-muted hover:text-fg"
          >
            <Save size={10} strokeWidth={2} />
            另存
          </button>
        )}
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="ml-auto flex items-center gap-1 text-destructive hover:opacity-80"
            title="取消排队中的任务"
          >
            <X size={10} strokeWidth={2} />
            取消
          </button>
        )}
      </div>
    </div>
  );
}
