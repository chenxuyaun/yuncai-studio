/**
 * 任务页右栏：单条 run 的详情。
 *
 * 只负责渲染：实时面板、结论/解武装、取消/续跑、完整报告、体检、事件流、每轮证据与 diff。
 * 数据与操作都由页面传进来。
 */
import { Archive, Ban, ChevronDown, ChevronRight, ExternalLink, ImagePlus, RotateCcw } from "lucide-react";
import type { RefObject } from "react";

import type { HarnessLive } from "../../lib/api";
import { eventFromRaw, formatTokens, type Detail } from "../../lib/harness-format.service";
import { HaltedTag, LivePanel, OutcomeBadge } from "./harness-status.component";

type Props = {
  canCancel: boolean;
  canResume: boolean;
  canCollect: boolean;
  collectBusy: "assets" | "canvas" | null;
  collectNotice: string | null;
  collectError: string | null;
  inputNote?: { text: string; ok: boolean } | null;
  onCollectToAssets: () => void;
  onCollectToCanvas: () => void;
  capRounds: number | null;
  controlBusy: "cancel" | "resume" | null;
  controlError: string | null;
  controlNotice: string | null;
  detail: Detail | null;
  diffError: string | null;
  diffRound: number | null;
  diffText: string | null;
  eventLines: string[];
  eventsBoxRef: RefObject<HTMLDivElement | null>;
  onEventsScroll: () => void;
  eventsError: string | null;
  eventsOpen: boolean;
  halted: boolean;
  live: HarnessLive | null;
  onCancel: () => void;
  onFilterWorkspace: (workspace: string) => void;
  /** 这一单属于哪条流水线的哪个节点（不在流水线里就是 null）。 */
  pipelineLink?: { pipeline: string; node: string } | null;
  /** 点「所属流水线」时切到流水线视图。 */
  onOpenPipeline?: (id: string) => void;
  onResume: () => void;
  onToggleDiff: (dir: string, round: number) => void;
  onToggleEvents: () => void;
  openReport: (runDir: string) => void;
  selected: string;
  selectedLive: boolean;
  workspacePath?: string;
};

export function HarnessRunDetail(props: Props) {
  const {
    canCancel,
    canResume,
    canCollect,
    collectBusy,
    collectNotice,
    collectError,
    inputNote,
    onCollectToAssets,
    onCollectToCanvas,
    capRounds,
    controlBusy,
    controlError,
    controlNotice,
    detail,
    diffError,
    diffRound,
    diffText,
    eventLines,
    eventsBoxRef,
    onEventsScroll,
    eventsError,
    eventsOpen,
    halted,
    live,
    onCancel,
    onFilterWorkspace,
    pipelineLink,
    onOpenPipeline,
    onResume,
    onToggleDiff,
    onToggleEvents,
    openReport,
    selected,
    selectedLive,
    workspacePath,
  } = props;

  return (
    <div className="flex-1 overflow-auto p-4">
      {!detail && <div className="text-xs text-fg-muted">左边选一个任务看每一轮。</div>}
      {detail?.error && <div className="text-xs text-red-600">{detail.error}</div>}
      {detail && !detail.error && (
        <div className="flex flex-col gap-3">
          {selectedLive && live && <LivePanel live={live} rounds={detail.rounds ?? []} />}

          <div className="flex items-center gap-2">
            <span className="text-sm font-medium text-fg">{detail.run_id}</span>
            <OutcomeBadge outcome={detail.outcome ?? "?"} />
            {halted && <HaltedTag />}
            {pipelineLink && (
              <button
                type="button"
                onClick={() => onOpenPipeline?.(pipelineLink.pipeline)}
                className="flex items-center gap-1.5 rounded-[6px] border border-hairline bg-surface px-2 py-0.5 text-[10px] text-fg-muted hover:text-fg"
                title="回到流水线视图"
              >
                所属流水线
                <span className="font-mono text-fg">{pipelineLink.pipeline}</span>
                <span className="opacity-60">/ {pipelineLink.node}</span>
              </button>
            )}
            <div className="ml-auto flex items-center gap-2">
              {canCancel && (
                <button
                  type="button"
                  disabled={controlBusy !== null}
                  title="终止这一单的执行进程；记录会保留，run 标为 cancelled"
                  onClick={onCancel}
                  className="flex items-center gap-1 rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/45 px-2 py-0.5 text-[11px] font-medium text-red-600 hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Ban size={12} strokeWidth={1.8} />
                  {controlBusy === "cancel" ? "取消中…" : "取消这单"}
                </button>
              )}
              {canResume && (
                <button
                  type="button"
                  disabled={controlBusy !== null}
                  title={
                    capRounds !== null
                      ? `解除解武装并重新排队，轮数上限提到 ${capRounds + 2}`
                      : "解除解武装并重新排队"
                  }
                  onClick={onResume}
                  className="flex items-center gap-1 rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/45 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <RotateCcw size={12} strokeWidth={1.8} />
                  {controlBusy === "resume" ? "排队中…" : "再跑几轮"}
                </button>
              )}
              <button
                type="button"
                className="flex items-center gap-1 text-[11px] text-fg-muted hover:text-fg"
                title="用系统默认程序打开 report.html"
                onClick={() => detail.run_dir && openReport(detail.run_dir)}
              >
                <ExternalLink size={12} strokeWidth={1.5} /> 完整报告
              </button>
            </div>
          </div>
          {controlError && <div className="text-xs text-red-600">{controlError}</div>}
          {controlNotice && <div className="text-xs text-emerald-700 dark:text-emerald-300">{controlNotice}</div>}
          <div className="text-[11px] text-fg-muted">
            模式 {detail.mode} · {detail.events} 个事件
            {detail.tokens && (detail.tokens.total ?? 0) > 0
              ? ` · token ${formatTokens(detail.tokens.total ?? 0)}`
              : ""}
          </div>
          {detail.halted && (
            <div className="mt-1 rounded-md border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/45 px-2 py-1 text-[11px] text-amber-800">
              已解武装：{detail.halted.reason ?? "halted"}
              {typeof detail.halted.tokens === "number" && typeof detail.halted.cap === "number"
                ? `（token ${formatTokens(detail.halted.tokens)} / 上限 ${formatTokens(detail.halted.cap)}，第 ${detail.halted.round ?? "?"} 轮）`
                : ""}
            </div>
          )}
          {workspacePath && (
            <div className="flex items-center gap-2 text-[11px] text-fg-muted">
              <span className="truncate font-mono" title={workspacePath}>
                工作区 {workspacePath}
              </span>
              <button
                type="button"
                className="shrink-0 underline-offset-2 hover:text-fg hover:underline"
                title="把搜索框设为这个工作区，只列同一工作区的 run"
                onClick={() => onFilterWorkspace(workspacePath)}
              >
                只看这个工作区
              </button>
            </div>
          )}

          {inputNote && (
            <div
              className={`text-[11px] ${inputNote.ok ? "text-emerald-700 dark:text-emerald-300" : "text-red-600"}`}
            >
              {inputNote.text}
            </div>
          )}

          {canCollect && (
            <div className="rounded-lg border border-hairline bg-surface p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-medium text-fg">出图结果回收</span>
                <span className="text-[10px] text-fg-muted">
                  把 out.webp 收进资产库或画布（按源路径 / run 去重，不重复落）
                </span>
              </div>
              <div className="mt-2 flex items-center gap-2">
                <button
                  type="button"
                  disabled={collectBusy !== null}
                  onClick={onCollectToAssets}
                  className="flex items-center gap-1 rounded-lg border border-hairline bg-canvas px-2 py-0.5 text-[11px] text-fg hover:border-brand disabled:cursor-not-allowed disabled:opacity-50"
                  title="复制 out.webp 进资产库 assets/ 并入索引"
                >
                  <Archive size={12} strokeWidth={1.8} />
                  {collectBusy === "assets" ? "回收中…" : "回收到资产库"}
                </button>
                <button
                  type="button"
                  disabled={collectBusy !== null}
                  onClick={onCollectToCanvas}
                  className="flex items-center gap-1 rounded-lg border border-hairline bg-canvas px-2 py-0.5 text-[11px] text-fg hover:border-brand disabled:cursor-not-allowed disabled:opacity-50"
                  title="在画布「Harness 回收」新建图片节点引用 out.webp"
                >
                  <ImagePlus size={12} strokeWidth={1.8} />
                  {collectBusy === "canvas" ? "回收中…" : "回收到画布"}
                </button>
              </div>
              {collectNotice && (
                <div className="mt-2 text-[11px] text-emerald-700 dark:text-emerald-300">{collectNotice}</div>
              )}
              {collectError && <div className="mt-2 text-[11px] text-red-600">{collectError}</div>}
            </div>
          )}

          {detail.diagnose?.problems?.length ? (
            <div className="rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/45 p-2 text-[11px] text-amber-800">
              <div className="font-medium">体检：{detail.diagnose.problems.length} 个问题</div>
              {detail.diagnose.problems.map((problem) => (
                <div key={problem.code}>
                  [{problem.severity}] {problem.code}：{problem.detail}
                </div>
              ))}
            </div>
          ) : detail.diagnose?.ok ? (
            <div className="text-[11px] text-emerald-700 dark:text-emerald-300">体检：没有发现问题</div>
          ) : null}

          <div className="rounded-lg border border-hairline bg-surface p-3">
            <button
              type="button"
              onClick={onToggleEvents}
              className="flex w-full items-center gap-1.5 text-[11px]"
            >
              {eventsOpen ? (
                <ChevronDown size={12} strokeWidth={1.8} className="text-fg-muted" />
              ) : (
                <ChevronRight size={12} strokeWidth={1.8} className="text-fg-muted" />
              )}
              <span className="font-medium text-fg">事件流</span>
              <span className="text-[10px] text-fg-muted">
                {eventLines.length > 0 ? `最近 ${eventLines.length} 条（最多 80）` : "events.jsonl"}
              </span>
              {eventsError && <span className="ml-auto text-[10px] text-amber-700 dark:text-amber-300">{eventsError}</span>}
            </button>
            {eventsOpen && (
              <div
                ref={eventsBoxRef}
                onScroll={onEventsScroll}
                className="mt-2 max-h-52 overflow-auto rounded bg-canvas p-2 font-mono text-[10px] leading-relaxed"
              >
                {eventLines.length === 0 ? (
                  <div className="text-fg-muted">还没有收到事件（这一单刚开始，或账本里确实没有事件）</div>
                ) : (
                  eventLines.map((raw, index) => {
                    const event = eventFromRaw(raw, index);
                    return (
                      <div key={`${index}-${event.key}`} className="flex gap-2">
                        <span className="shrink-0 text-brand">{event.type}</span>
                        <span className="min-w-0 truncate text-fg-muted" title={raw.slice(0, 400)}>
                          {event.summary}
                        </span>
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </div>

          {(detail.rounds ?? []).map((round) => (
            <div key={round.n} className="rounded-lg border border-hairline p-3">
              <div className="flex items-center gap-2">
                <OutcomeBadge outcome={round.verdict} />
                <span className="text-[11px] text-fg-muted">
                  第 {round.n} 轮 · {round.seconds ?? "?"}s
                </span>
                <button
                  type="button"
                  className="ml-auto text-[10px] text-fg-muted underline-offset-2 hover:text-fg hover:underline"
                  onClick={() => onToggleDiff(detail.run_dir ?? selected, round.n)}
                >
                  {diffRound === round.n ? "收起改动" : "看这轮改了什么"}
                </button>
              </div>
              {/* 阶段门：这一段是「按 stage 顺序跑、前一段失败后面跳过」的结果 */}
              {(() => {
                const stages = new Map<string, { ok: boolean; skipped: boolean; total: number }>();
                for (const evidence of round.evidence ?? []) {
                  const stage = evidence.stage;
                  if (!stage) continue;
                  const entry = stages.get(stage) ?? { ok: true, skipped: false, total: 0 };
                  entry.total += 1;
                  if (!evidence.ok) entry.ok = false;
                  if (evidence.skipped) entry.skipped = true;
                  stages.set(stage, entry);
                }
                if (stages.size === 0) return null;
                return (
                  <div className="mt-1.5 flex flex-wrap items-center gap-1">
                    <span className="text-[10px] text-fg-muted">阶段</span>
                    {[...stages.entries()].map(([stage, entry]) => (
                      <span
                        key={stage}
                        className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                          entry.skipped
                            ? "bg-canvas text-fg-muted"
                            : entry.ok
                              ? "bg-emerald-50 dark:bg-emerald-950/45 text-emerald-700 dark:text-emerald-300"
                              : "bg-red-50 dark:bg-red-950/45 text-red-600"
                        }`}
                        title={entry.skipped ? "前一阶段未通过，本阶段未执行" : `${entry.total} 条验收`}
                      >
                        {stage}
                        {entry.skipped ? " · 跳过" : entry.ok ? " ✓" : " ✗"}
                      </span>
                    ))}
                  </div>
                );
              })()}
              {(round.evidence ?? []).map((evidence) => (
                <div key={evidence.acceptance_id} className="mt-2">
                  <div className="text-[11px] text-fg-muted">
                    <code className="rounded bg-surface px-1">{evidence.acceptance_id}</code>{" "}
                    {evidence.kind === "artifact" ? (
                      <>
                        {evidence.path} · {String(evidence.bytes ?? "?")} 字节（要求 ≥{" "}
                        {String(evidence.min_bytes ?? "?")}）
                      </>
                    ) : (
                      <>
                        {evidence.cmd ?? evidence.kind} · exit={String(evidence.exit)} 期望{" "}
                        {String(evidence.expect_exit)}
                      </>
                    )}{" "}
                    {evidence.skipped ? "⏭ 跳过（前一阶段未通过）" : evidence.ok ? "✅" : "❌"}
                    {evidence.timed_out ? " · 超时" : ""}
                  </div>
                  {evidence.stdout_tail?.trim() ? (
                    <pre className="mt-1 max-h-40 overflow-auto rounded bg-surface p-2 text-[10px] leading-relaxed text-fg-muted">
                      {evidence.stdout_tail.trim().slice(-800)}
                    </pre>
                  ) : null}
                </div>
              ))}
              {diffRound === round.n && (
                <div className="mt-2">
                  {diffError ? (
                    <div className="text-[10px] text-red-600">{diffError}</div>
                  ) : diffText === null ? (
                    <div className="text-[10px] text-fg-muted">读取中…</div>
                  ) : (
                    <pre className="max-h-60 overflow-auto rounded bg-surface p-2 text-[10px] leading-relaxed text-fg-muted">
                      {diffText.trim() || "（这一轮没有文件改动）"}
                    </pre>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}


