import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FileVideo,
  LoaderCircle,
  RefreshCw,
  ScanEye,
  ShieldCheck,
  Wrench,
  XCircle,
} from "lucide-react";

import { saiosRpc } from "../saios/saios-api";
import {
  storyVideoApi,
  type CheckupCapabilitiesView,
  type CheckupContentSummaryView,
  type CheckupJobView,
  type CheckupReportView,
  type CheckupRepairOptionView,
  type StoryShotView,
} from "./story-video-api";
import {
  contentReviewCandidates,
  formatCheckupRange,
  repairDisabledReason,
  sortFindings,
  summarizeFindings,
  verdictLabel,
} from "./video-checkup";

interface VideoCheckupPanelProps {
  storyId: string;
  currentShot: StoryShotView | null;
  shots: StoryShotView[];
  onBusy?: (label: string | null) => void;
  onNotice?: (message: string) => void;
  onOpenShots?: () => void;
}

type Scope = "current" | "all" | "episode";

function verdictTone(verdict: string): string {
  if (verdict === "PASS") return "bg-jade/12 text-jade";
  if (verdict === "REPAIR_REQUIRED") return "bg-cinnabar/12 text-cinnabar";
  if (verdict === "HUMAN_REVIEW_REQUIRED") return "bg-indigo-ink/10 text-indigo-ink";
  return "bg-amber-500/12 text-amber-800";
}

function severityTone(severity: string): string {
  if (severity === "blocker") return "bg-cinnabar/12 text-cinnabar";
  if (severity === "warn") return "bg-amber-500/12 text-amber-800";
  return "bg-paper-3/70 text-ink-3";
}

export function VideoCheckupPanel({
  storyId,
  currentShot,
  shots,
  onBusy,
  onNotice,
  onOpenShots,
}: VideoCheckupPanelProps) {
  const [scope, setScope] = useState<Scope>("current");
  const [caps, setCaps] = useState<CheckupCapabilitiesView | null>(null);
  const [content, setContent] = useState<CheckupContentSummaryView | null>(null);
  const [job, setJob] = useState<CheckupJobView | null>(null);
  const [reports, setReports] = useState<CheckupReportView[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    reportId: string;
    repairId: string;
    outputPath: string;
    verify: CheckupReportView["verify"];
  } | null>(null);

  const selected = useMemo(
    () => reports.find((report) => report.reportId === selectedId) ?? reports[0] ?? null,
    [reports, selectedId],
  );

  const loadReports = useCallback(
    async (preferId?: string) => {
      const response = await storyVideoApi.checkupReports(storyId);
      setReports(response.reports);
      const nextId =
        preferId && response.reports.some((item) => item.reportId === preferId)
          ? preferId
          : response.reports[0]?.reportId ?? null;
      setSelectedId(nextId);
    },
    [storyId],
  );

  const loadContent = useCallback(async () => {
    const summary = await storyVideoApi.checkupContentSummary(storyId);
    setContent(summary);
  }, [storyId]);

  useEffect(() => {
    let alive = true;
    Promise.all([
      storyVideoApi.checkupCapabilities(),
      storyVideoApi.checkupReports(storyId),
      storyVideoApi.checkupContentSummary(storyId),
    ])
      .then(([nextCaps, response, summary]) => {
        if (!alive) return;
        setCaps(nextCaps);
        setReports(response.reports);
        setContent(summary);
        setSelectedId(response.reports[0]?.reportId ?? null);
      })
      .catch((err) => {
        if (alive) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      alive = false;
    };
  }, [storyId]);

  useEffect(() => {
    if (!job || job.status !== "running") return;
    let alive = true;
    const timer = window.setInterval(() => {
      void storyVideoApi
        .checkupJob(job.jobId)
        .then((next) => {
          if (!alive) return;
          setJob(next);
          if (next.status === "running") return;
          window.clearInterval(timer);
          setBusy(null);
          onBusy?.(null);
          if (next.status === "failed") {
            setError(next.errors.join("；") || "体检失败，请查看任务错误。");
          } else if (next.status === "cancelled") {
            onNotice?.("体检已取消。");
          } else {
            onNotice?.(`体检完成：${next.reportIds.length} 条报告。`);
          }
          void Promise.all([loadReports(next.reportIds[0]), loadContent()]).catch((err) => {
            setError(err instanceof Error ? err.message : String(err));
          });
        })
        .catch((err) => {
          if (!alive) return;
          window.clearInterval(timer);
          setBusy(null);
          onBusy?.(null);
          setError(err instanceof Error ? err.message : String(err));
        });
    }, 1000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
    // 只在 jobId / status 变化时重建轮询；job.done 的更新不能重启 interval。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job?.jobId, job?.status, loadReports, loadContent, onBusy, onNotice]);

  const startScan = async () => {
    if (scope === "current" && !currentShot) {
      setError("先在分镜里选中一个镜头，或切到「全部镜头」。");
      return;
    }
    setError(null);
    setResult(null);
    setJob(null);
    const label =
      scope === "current"
        ? "正在体检当前镜头…"
        : scope === "episode"
          ? "正在体检整集成片…"
          : "正在体检全部镜头…";
    setBusy(label);
    onBusy?.(label);
    try {
      const started = await storyVideoApi.checkupStart(
        storyId,
        scope === "current" ? currentShot?.shotId : undefined,
        scope,
      );
      setJob({
        jobId: started.jobId,
        storyId,
        status: "running",
        done: 0,
        total: started.total,
        reportIds: [],
        errors: [],
        startedAt: Math.floor(Date.now() / 1000),
      });
    } catch (err) {
      setBusy(null);
      onBusy?.(null);
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const cancelScan = async () => {
    if (!job) return;
    try {
      const ok = await storyVideoApi.checkupCancel(job.jobId);
      onNotice?.(ok ? "已请求取消，当前 ffmpeg 检查结束后停止。" : "任务已经结束，无需取消。");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const applyRepair = async (option: CheckupRepairOptionView) => {
    if (!selected) return;
    setError(null);
    setResult(null);
    const label = `正在应用修复：${option.label}…`;
    setBusy(label);
    onBusy?.(label);
    try {
      const applied = await storyVideoApi.checkupApply(selected.reportId, option.id);
      setResult(applied);
      onNotice?.(applied.verify?.passed ? "修复完成，复检通过。" : "修复完成，但复检有警告，请打开视频确认。");
      await loadReports(selected.reportId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
      onBusy?.(null);
    }
  };

  const openOutput = async () => {
    if (!result?.outputPath) return;
    try {
      await saiosRpc("open_path", { path: result.outputPath });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const exportRedrawJob = async () => {
    if (!selected) return;
    setError(null);
    const label = "正在离线导出局部重画任务包（0 费用）…";
    setBusy(label);
    onBusy?.(label);
    try {
      const exported = await storyVideoApi.checkupExportRedraw(selected.reportId);
      onNotice?.(`已离线导出重画任务包（${exported.segmentCount} 段，0 费用）：${exported.jobPath}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
      onBusy?.(null);
    }
  };

  const contentCandidates = useMemo(
    () => contentReviewCandidates(shots),
    [shots],
  );

  const runContentReview = async () => {
    if (contentCandidates.length === 0) return;
    setError(null);
    try {
      for (let index = 0; index < contentCandidates.length; index++) {
        const shot = contentCandidates[index];
        const label = `内容质检 ${index + 1}/${contentCandidates.length}（镜头 #${shot.episodeShotOrder}）…`;
        setBusy(label);
        onBusy?.(label);
        await storyVideoApi.deepReviewShot(storyId, shot.shotId, undefined, true);
      }
      await loadContent();
      onNotice?.(`内容质检完成：${contentCandidates.length} 个镜头。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
      onBusy?.(null);
    }
  };

  const findings = useMemo(
    () => sortFindings(selected?.findings ?? []),
    [selected],
  );
  const counts = useMemo(() => summarizeFindings(findings), [findings]);

  return (
    <div className="space-y-4 p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="flex items-center gap-2 text-[15px] font-medium text-ink">
            <ShieldCheck className="h-4 w-4 text-jade" aria-hidden="true" />
            视频体检
          </h2>
          <p className="max-w-[720px] text-[12px] leading-relaxed text-ink-3">
            技术层：解码错误、黑帧、冻帧、重复帧、响度。免费修复用本机 FFmpeg；
            修复会重新编码，不承诺逐帧字节一致；不含手指、脸、文字、口型判断。
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={Boolean(busy)}
            onClick={() => setScope("current")}
            className={`rounded-full border px-3 py-1.5 text-[12px] transition disabled:opacity-50 ${
              scope === "current"
                ? "border-cinnabar/45 bg-cinnabar/10 text-cinnabar"
                : "border-line bg-paper text-ink-2 hover:border-cinnabar/35"
            }`}
          >
            当前镜头{currentShot ? ` #${currentShot.episodeShotOrder}` : ""}
          </button>
          <button
            type="button"
            disabled={Boolean(busy)}
            onClick={() => setScope("all")}
            className={`rounded-full border px-3 py-1.5 text-[12px] transition disabled:opacity-50 ${
              scope === "all"
                ? "border-cinnabar/45 bg-cinnabar/10 text-cinnabar"
                : "border-line bg-paper text-ink-2 hover:border-cinnabar/35"
            }`}
          >
            全部镜头
          </button>
          <button
            type="button"
            disabled={Boolean(busy)}
            onClick={() => setScope("episode")}
            className={`rounded-full border px-3 py-1.5 text-[12px] transition disabled:opacity-50 ${
              scope === "episode"
                ? "border-cinnabar/45 bg-cinnabar/10 text-cinnabar"
                : "border-line bg-paper text-ink-2 hover:border-cinnabar/35"
            }`}
          >
            整集成片
          </button>
        </div>
      </header>

      {caps && !caps.ffmpeg && (
        <div className="rounded-xl border border-cinnabar/40 bg-cinnabar/8 px-4 py-2.5 text-[12px] text-cinnabar">
          找不到 ffmpeg：{caps.ffmpegError || "请先安装 FFmpeg 并确认在 PATH 里。"}
        </div>
      )}
      {caps && caps.ffmpeg && !caps.ffprobe && (
        <div className="rounded-xl border border-amber-500/35 bg-amber-500/8 px-4 py-2.5 text-[12px] text-amber-800">
          找不到 ffprobe：仍会用 ffmpeg 基础探测，但媒体告警不完整；报告里会标「降级」。
          {caps.ffprobeError ? `（${caps.ffprobeError}）` : ""}
        </div>
      )}
      {error && (
        <div className="rounded-xl border border-cinnabar/40 bg-cinnabar/8 px-4 py-2.5 text-[12px] text-cinnabar">
          {error}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={Boolean(busy) || Boolean(caps && !caps.ffmpeg)}
          onClick={() => void startScan()}
          className="inline-flex items-center gap-1.5 rounded-full bg-ink px-3.5 py-1.5 text-[12px] font-medium !text-[#FAF6EE] transition hover:opacity-90 disabled:opacity-50"
        >
          {busy ? (
            <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <ScanEye className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          开始体检
        </button>
        {job?.status === "running" && (
          <button
            type="button"
            onClick={() => void cancelScan()}
            className="rounded-full border border-line bg-paper px-3 py-1.5 text-[12px] text-ink-2 hover:border-cinnabar/35"
          >
            取消
          </button>
        )}
        <button
          type="button"
          disabled={Boolean(busy)}
          onClick={() => void loadReports(selected?.reportId)}
          className="inline-flex items-center gap-1 rounded-full border border-line bg-paper px-3 py-1.5 text-[12px] text-ink-2 hover:border-indigo-ink/40 disabled:opacity-50"
        >
          <RefreshCw className="h-3 w-3" aria-hidden="true" />
          刷新报告
        </button>
        {busy && <span className="text-[12px] text-cinnabar">{busy}</span>}
      </div>

      {job && (
        <div className="rounded-xl border border-line bg-paper/80 px-4 py-3">
          <div className="flex items-center justify-between gap-3 text-[12px] text-ink-2">
            <span>
              {job.status === "running" ? "体检进行中" : job.status === "done" ? "体检完成" : job.status === "cancelled" ? "已取消" : "体检失败"}
              ：{job.done}/{job.total}
            </span>
            <span className="text-ink-3">{job.reportIds.length} 条报告</span>
          </div>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-paper-3">
            <div
              className="h-full rounded-full bg-cinnabar transition-all"
              style={{ width: `${job.total > 0 ? Math.min(100, (job.done / job.total) * 100) : 0}%` }}
            />
          </div>
          {job.errors.length > 0 && (
            <p className="mt-2 text-[11px] text-amber-800">{job.errors.join("；")}</p>
          )}
        </div>
      )}

      {content && (
        <div className="rounded-2xl border border-line bg-paper/85 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ScanEye className="h-4 w-4 text-indigo-ink" aria-hidden="true" />
              <h3 className="text-[13px] font-medium text-ink">内容质检（已有 JEV 报告）</h3>
            </div>
            <span className="text-[11px] text-ink-3">
              {content.shotsWithReports}/{content.shotsTotal} 镜头 · {content.blockers} blocker ·{" "}
              {content.warns} warn
            </span>
          </div>
          {content.shotsWithReports === 0 ? (
            <p className="mt-2 text-[12px] text-ink-3">
              还没有内容质检报告。到「分镜生产」选中镜头，点「深度质检 (L1+L2+L3)」后再回来。
            </p>
          ) : (
            <ul className="mt-2 space-y-1.5">
              {content.shots
                .filter((shot) => Boolean(shot.verdict))
                .map((shot) => (
                  <li
                    key={shot.shotId}
                    className="flex flex-wrap items-start justify-between gap-2 text-[12px]"
                  >
                    <div className="min-w-0">
                      <span className="text-ink-2">镜头 #{shot.shotNo}</span>
                      <span
                        className={`ml-1.5 rounded px-1.5 py-0.5 text-[10px] ${verdictTone(shot.verdict)}`}
                      >
                        {verdictLabel(shot.verdict)} · {Math.round(shot.score * 100)}分
                      </span>
                      {shot.findings.length > 0 && (
                        <p className="mt-0.5 text-[11px] text-ink-3">
                          {shot.findings
                            .slice(0, 2)
                            .map((finding) => `${finding.code}: ${finding.summary}`)
                            .join("；")}
                          {shot.findings.length > 2
                            ? `；另 ${shot.findings.length - 2} 项`
                            : ""}
                        </p>
                      )}
                    </div>
                  </li>
                ))}
            </ul>
          )}
          {contentCandidates.length > 0 && (
            <button
              type="button"
              disabled={Boolean(busy)}
              title="会调用现有 L1+L2+L3 内容质检，可能产生模型费用"
              onClick={() => void runContentReview()}
              className="mt-2 mr-1.5 rounded-full border border-cinnabar/40 bg-cinnabar/8 px-3 py-1 text-[11px] text-cinnabar hover:bg-cinnabar/12 disabled:opacity-50"
            >
              补跑内容质检（缺报告 {contentCandidates.length} 个镜头）
            </button>
          )}
          {onOpenShots && (
            <button
              type="button"
              onClick={onOpenShots}
              className="mt-2 rounded-full border border-indigo-ink/35 bg-indigo-ink/8 px-3 py-1 text-[11px] text-indigo-ink hover:bg-indigo-ink/12"
            >
              去分镜生产处理
            </button>
          )}
        </div>
      )}

      {reports.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-line bg-paper/60 px-6 py-10 text-center text-[12px] text-ink-3">
          <FileVideo className="mx-auto mb-2 h-8 w-8 opacity-40" aria-hidden="true" />
          还没有体检报告。先生成视频 take，再点「开始体检」。
        </div>
      ) : (
        <div className="grid gap-4 xl:grid-cols-[240px_minmax(0,1fr)]">
          <aside className="space-y-1.5">
            {reports.map((report) => {
              const active = report.reportId === selected?.reportId;
              const shotLabel = report.target.shotId
                ? `镜头 ${report.target.shotId.slice(-6)}`
                : "整集成片";
              return (
                <button
                  key={report.reportId}
                  type="button"
                  onClick={() => {
                    setSelectedId(report.reportId);
                    setResult(null);
                  }}
                  className={`w-full rounded-xl border px-3 py-2 text-left transition ${
                    active
                      ? "border-cinnabar/45 bg-cinnabar/8"
                      : "border-line bg-paper/70 hover:border-cinnabar/30"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[12px] font-medium text-ink">{shotLabel}</span>
                    <span className={`rounded-full px-1.5 py-0.5 text-[10px] ${verdictTone(report.verdict)}`}>
                      {verdictLabel(report.verdict)}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between text-[11px] text-ink-3">
                    <span>{Math.round(report.score)} 分</span>
                    <span>{report.findings.length} 项</span>
                  </div>
                </button>
              );
            })}
          </aside>

          {selected && (
            <section className="space-y-3">
              <div className="rounded-2xl border border-line bg-paper/85 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`rounded-full px-2 py-0.5 text-[11px] ${verdictTone(selected.verdict)}`}>
                      {verdictLabel(selected.verdict)}
                    </span>
                    <span className="text-[13px] font-medium text-ink">{Math.round(selected.score)} 分</span>
                    <span className="text-[11px] text-ink-3">
                      {selected.target.durationSec.toFixed(2)}s · {selected.target.width}×{selected.target.height}
                      {selected.target.hasAudio ? " · 有音轨" : " · 无音轨"}
                    </span>
                  </div>
                  <span className="text-[10px] text-ink-3">{selected.engine}</span>
                </div>
                <p className="mt-2 truncate text-[11px] text-ink-3" title={selected.target.path}>
                  {selected.target.path}
                </p>
                {selected.mediaWarnings.length > 0 && (
                  <ul className="mt-2 space-y-1 text-[11px] text-amber-800">
                    {selected.mediaWarnings.map((warning, index) => (
                      <li key={`${warning.code}-${index}`}>
                        <span className="font-medium">{warning.code}</span>：{warning.message}
                        {warning.remediation ? `（${warning.remediation}）` : ""}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="rounded-2xl border border-line bg-paper/85 p-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-[13px] font-medium text-ink">发现</h3>
                  <span className="text-[11px] text-ink-3">
                    {counts.blockers} blocker · {counts.warns} warn · {counts.infos} info
                  </span>
                </div>
                {findings.length === 0 ? (
                  <p className="mt-2 flex items-center gap-1.5 text-[12px] text-jade">
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    技术层没有发现问题。
                  </p>
                ) : (
                  <ul className="mt-2 space-y-2">
                    {findings.map((item) => (
                      <li key={item.id} className="flex items-start gap-2 text-[12px]">
                        <span className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[10px] ${severityTone(item.severity)}`}>
                          {item.code}
                        </span>
                        <div className="min-w-0">
                          <p className="text-ink-2">{item.summary}</p>
                          <p className="mt-0.5 text-[11px] text-ink-3">
                            {formatCheckupRange(item.startSec, item.endSec)}
                            {item.startFrame != null && item.endFrame != null
                              ? ` · 帧 ${item.startFrame}–${item.endFrame}`
                              : ""}
                            {item.remediation ? ` · ${item.remediation}` : ""}
                          </p>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="rounded-2xl border border-line bg-paper/85 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="flex items-center gap-1.5 text-[13px] font-medium text-ink">
                    <Wrench className="h-3.5 w-3.5 text-cinnabar" aria-hidden="true" />
                    免费修复与任务导出
                  </h3>
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => void exportRedrawJob()}
                    className="rounded-full border border-line bg-paper-2/60 px-2.5 py-1 text-[11px] text-ink-2 hover:bg-paper-2 disabled:opacity-50"
                  >
                    导出重画任务包（0 费用）
                  </button>
                </div>
                {selected.repairOptions.length === 0 ? (
                  <p className="mt-2 text-[12px] text-ink-3">这份报告没有可自动应用的免费修复。</p>
                ) : (
                  <div className="mt-2 space-y-2">
                    {selected.repairOptions.map((option) => (
                      <div
                        key={option.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-paper-2/40 px-3 py-2"
                      >
                        <div className="min-w-0">
                          <p className="text-[12px] text-ink">
                            {option.label}
                            <span className="ml-1.5 rounded bg-jade/12 px-1.5 py-0.5 text-[10px] text-jade">
                              {option.free ? "免费" : "付费"}
                            </span>
                            {option.changesDuration && (
                              <span className="ml-1.5 rounded bg-amber-500/12 px-1.5 py-0.5 text-[10px] text-amber-800">
                                会改变时长
                              </span>
                            )}
                          </p>
                          <p className="mt-0.5 text-[11px] text-ink-3">{option.description}</p>
                        </div>
                        <button
                          type="button"
                          disabled={Boolean(repairDisabledReason(option, Boolean(busy)))}
                          title={repairDisabledReason(option, Boolean(busy)) ?? ""}
                          onClick={() => void applyRepair(option)}
                          className="rounded-full border border-cinnabar/40 bg-cinnabar/8 px-3 py-1 text-[11px] text-cinnabar hover:bg-cinnabar/12 disabled:opacity-50"
                        >
                          应用
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                {result && (
                  <div className="mt-3 rounded-xl border border-jade/35 bg-jade/8 px-3 py-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 text-[12px] text-jade">
                        {result.verify?.passed ? (
                          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        修复完成 · {result.verify?.passed ? "复检通过" : "复检有警告"}
                      </span>
                      <button
                        type="button"
                        onClick={() => void openOutput()}
                        className="rounded-full border border-jade/40 px-2.5 py-1 text-[11px] text-jade hover:bg-jade/12"
                      >
                        打开修复视频
                      </button>
                    </div>
                    {result.verify?.checks?.length ? (
                      <ul className="mt-1.5 space-y-0.5 text-[11px] text-ink-2">
                        {result.verify.checks.map((check, index) => (
                          <li key={`check-${index}`}>{check}</li>
                        ))}
                      </ul>
                    ) : null}
                    {result.verify?.warnings?.length ? (
                      <ul className="mt-1 space-y-0.5 text-[11px] text-amber-800">
                        {result.verify.warnings.map((warning, index) => (
                          <li key={`warn-${index}`}>{warning}</li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                )}
              </div>

              {selected.verify && !result && (
                <div className="rounded-2xl border border-line bg-paper/85 p-4 text-[12px]">
                  <span className={selected.verify.passed ? "text-jade" : "text-amber-800"}>
                    上次修复复检：{selected.verify.passed ? "通过" : "有警告"}
                  </span>
                  <ul className="mt-1 space-y-0.5 text-[11px] text-ink-3">
                    {selected.verify.checks.map((check, index) => (
                      <li key={`saved-${index}`}>{check}</li>
                    ))}
                  </ul>
                </div>
              )}

              <p className="text-[11px] leading-relaxed text-ink-3">
                说明：{selected.guarantee}
                本页只做技术层；黑帧/冻帧剪除会缩短成片，重复帧只报告不自动删。
              </p>
            </section>
          )}
        </div>
      )}

      {reports.length > 0 && (
        <div className="flex items-center gap-1.5 text-[11px] text-ink-3">
          <XCircle className="h-3 w-3" aria-hidden="true" />
          不调用任何付费生成服务；修复只在本机跑 FFmpeg。
        </div>
      )}
    </div>
  );
}
