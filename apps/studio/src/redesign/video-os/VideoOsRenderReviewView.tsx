/**
 * AI Video OS 「制作与渲染」（#render）&「质量审查与交付」（#review）共用视图：
 * - 渲染中心：真实调用 Rust `renderNleProject` + 轮询 `pollAutoCutProgress` + `cancelAutoCutRender` + 6 步管线状态；
 * - 质量审查与交付：真实调用 `runNleDirectorCritic`（AI 导演 + JEV + WorldState 体检）、A/B 对比审片、评审批注、核准锁版、
 *   以及真实导出单/多比例 MP4（`batchRenderNleRatios`）和标准 `.otio` / `premiere_xml` 时间线工程（`exportNleTimelinePackage`）。
 */
import { useEffect, useState } from "react";
import { motion } from "motion/react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Download,
  FileCode2,
  Film,
  FolderOpen,
  LoaderCircle,
  MessageSquare,
  Play,
  ShieldCheck,
  Sparkles,
  Square,
  Wand2,
} from "lucide-react";
import { isTauriEnv, saiosAssetUrl } from "../../saios/saios-api";
import {
  cancelAutoCutRender,
  pollAutoCutProgress,
  revealAutoCutOutput,
} from "../autocut/autocut-api";
import {
  listNleVideoJobs,
  probeNleVideoService,
  renderNleProject,
  type NleVideoJobRecord,
  type NleVideoServiceStatus,
} from "../nle/nle-api";
import {
  batchRenderNleRatios,
  exportNleTimelinePackage,
  runNleDirectorCritic,
  type NleCriticReport,
} from "../nle/nle-critic";
import { runAiDirectorTurn } from "../nle/nle-director-tools";
import {
  approveNleProject,
  auditNleTimelineHealth,
  computeNleDeliverySummary,
  computeTotalProjectDuration,
  ensureVideoOsMeta,
  formatNleTimecode,
  makeNleId,
  revokeNleApproval,
} from "../nle/nle-engine";
import type { NleRatio, VideoOsRenderJob } from "../nle/nle-types";
import { TACTILE_SPRING } from "../utils/tactile-motion";
import type { VideoOsViewContext } from "./video-os-types";

interface Props {
  ctx: VideoOsViewContext;
  viewMode: "render" | "review";
}

const PIPELINE_STEPS = [
  "工程时间线校验",
  "多轨素材解码与画幅裁剪",
  "字幕烧录渲染",
  "人声闪避与混音处理",
  "H.264 / AAC 封装输出",
  "FFprobe 时长与音画核验",
] as const;

export function VideoOsRenderReviewView({ ctx, viewMode }: Props) {
  const { state, shotIndex } = ctx;
  const meta = ensureVideoOsMeta(state);
  const totalDur = computeTotalProjectDuration(state);

  const [rendering, setRendering] = useState(false);
  const [renderId, setRenderId] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ cur: number; total: number }>({ cur: 0, total: 100 });
  const [renderLogs, setRenderLogs] = useState<string[]>([
    "就绪：渲染引擎待命中（后端基于本地 FFmpeg + FFprobe 实测校验）。",
  ]);
  const [batchBusy, setBatchBusy] = useState(false);

  const [criticReport, setCriticReport] = useState<NleCriticReport | null>(null);
  const [criticBusy, setCriticBusy] = useState(false);
  const [fixingId, setFixingId] = useState<string | null>(null);

  const [compareSplit, setCompareSplit] = useState(50);
  const [commentDraft, setCommentDraft] = useState("");
  const [allowDraftExport, setAllowDraftExport] = useState(false);
  const [diagSvc, setDiagSvc] = useState<NleVideoServiceStatus | null>(null);
  const [diagJobs, setDiagJobs] = useState<NleVideoJobRecord[]>([]);

  useEffect(() => {
    if (!isTauriEnv()) return;
    let alive = true;
    void Promise.all([
      probeNleVideoService().catch(() => null),
      listNleVideoJobs().catch(() => [] as NleVideoJobRecord[]),
    ]).then(([svc, jobs]) => {
      if (!alive) return;
      setDiagSvc(svc);
      setDiagJobs(jobs);
    });
    return () => {
      alive = false;
    };
  }, [viewMode]);

  const preflightFindings = auditNleTimelineHealth(state);
  const preflightBlockers = preflightFindings.filter((f) => f.severity === "blocker");
  const deliverySummary = computeNleDeliverySummary(state);

  useEffect(() => {
    if (!rendering || !renderId) return;
    const timer = window.setInterval(async () => {
      try {
        const tuple = await pollAutoCutProgress(renderId);
        if (tuple) {
          setProgress({ cur: tuple[0], total: Math.max(1, tuple[1]) });
        }
      } catch {
        // ignore polling error
      }
    }, 450);
    return () => window.clearInterval(timer);
  }, [renderId, rendering]);

  const appendLog = (msg: string) => {
    const t = new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    setRenderLogs((prev) => [`[${t}] ${msg}`, ...prev].slice(0, 30));
  };

  const handleRenderMp4 = async (targetRatio: NleRatio = state.ratio) => {
    if (state.videoTrack.length === 0) {
      ctx.onError("时间线主轨 V1 暂无任何镜头，无法渲染输出。");
      return;
    }
    if (rendering) return;

    const targetState = targetRatio === state.ratio ? state : { ...state, ratio: targetRatio };
    const findings = auditNleTimelineHealth(targetState);
    const blockers = findings.filter((f) => f.severity === "blocker");
    if (blockers.length > 0 && !allowDraftExport) {
      const msg = `渲染前体检发现 ${blockers.length} 项阻断缺陷：${blockers.map((b) => b.title).join("；")}。请先修复或勾选「导出含缺陷草稿」。`;
      appendLog(`渲染被拦截：${msg}`);
      ctx.onError(msg);
      return;
    }

    const jobId = makeNleId("rjob");
    const newJob: VideoOsRenderJob = {
      id: jobId,
      name: `${allowDraftExport && blockers.length > 0 ? "[草稿] " : ""}${state.title} (${targetRatio})`,
      ratio: targetRatio,
      status: "渲染中",
      createdAt: new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }),
    };

    ctx.onCommitState((prev) => {
      const m = ensureVideoOsMeta(prev);
      return {
        ...prev,
        videoOsMeta: { ...m, jobs: [newJob, ...m.jobs].slice(0, 12) },
      };
    });

    setRendering(true);
    setRenderId(jobId);
    setProgress({ cur: 5, total: 100 });
    appendLog(`开始本地 FFmpeg 合成「${newJob.name}」，总时长 ${formatNleTimecode(totalDur)}`);

    try {
      const result = await renderNleProject(
        {
          ...targetState,
          title:
            allowDraftExport && blockers.length > 0
              ? `${targetState.title}-草稿`
              : targetState.title,
        },
        jobId,
        { allowDraft: allowDraftExport },
      );
      const resultBlockers = result.blockingDefects ?? [];
      const isCleanVerified = Boolean(result.verified) && resultBlockers.length === 0 && blockers.length === 0;
      const isDraftResult = allowDraftExport && (blockers.length > 0 || resultBlockers.length > 0 || !result.verified);
      setProgress({ cur: 100, total: 100 });
      appendLog(
        `${isCleanVerified ? "渲染并核验通过" : isDraftResult ? "已生成草稿导出（含待修问题）" : "渲染未通过核验"}：${result.outputPath}（${result.width}x${result.height} · ${result.actualDurationSec.toFixed(2)}s · ${Math.round(result.fileSize / 1024)} KB）`,
      );
      for (const w of [...resultBlockers, ...(result.warnings ?? [])]) {
        appendLog(`告警：${w}`);
      }
      ctx.onCommitState((prev) => {
        const m = ensureVideoOsMeta(prev);
        return {
          ...prev,
          lastRender:
            targetRatio === prev.ratio && !isDraftResult
              ? result
              : prev.lastRender,
          videoOsMeta: {
            ...m,
            jobs: m.jobs.map((j) =>
              j.id === jobId
                ? {
                    ...j,
                    status: isCleanVerified ? "已完成" : isDraftResult ? "已完成" : "失败",
                    outputPath: result.outputPath,
                  }
                : j,
            ),
          },
        };
      }, `渲染 ${targetRatio} MP4 (${isCleanVerified ? "已核验" : "草稿/待修"})`);
      if (!isCleanVerified && !isDraftResult) {
        ctx.onError(`成片未通过 FFprobe/解码核验：${resultBlockers[0] || result.warnings[0] || "请查看运行日志"}`);
      } else if (isDraftResult) {
        ctx.onNotify(`已导出含缺陷草稿（不计入正式可交付版本）：${result.outputPath}`);
      } else {
        ctx.onNotify(`成片已导出并通过核验：${result.outputPath}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      appendLog(`渲染失败：${msg}`);
      ctx.onCommitState((prev) => {
        const m = ensureVideoOsMeta(prev);
        return {
          ...prev,
          videoOsMeta: {
            ...m,
            jobs: m.jobs.map((j) => (j.id === jobId ? { ...j, status: "失败" } : j)),
          },
        };
      });
      ctx.onError(msg);
    } finally {
      setRendering(false);
      setRenderId(null);
    }
  };

  const handleCancelRender = async () => {
    if (!renderId) return;
    await cancelAutoCutRender(renderId).catch(() => false);
    setRendering(false);
    appendLog("已请求取消当前渲染任务。");
  };

  const handleRunCritic = async () => {
    if (criticBusy) return;
    setCriticBusy(true);
    try {
      const report = await runNleDirectorCritic(state);
      setCriticReport(report);
      ctx.onNotify(`AI 审片完成：综合得分 ${report.score} 分（${report.verdict}）`);
    } catch (err) {
      ctx.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setCriticBusy(false);
    }
  };

  const handleFixFinding = async (findingId: string, fixPrompt: string) => {
    setFixingId(findingId);
    try {
      const res = await runAiDirectorTurn({ userPrompt: fixPrompt, state });
      ctx.onCommitState(() => res.nextState, `审片修复：${fixPrompt.slice(0, 16)}`);
      ctx.onNotify(res.reply);
      const refreshed = await runNleDirectorCritic(res.nextState, { skipRemote: true });
      setCriticReport(refreshed);
    } catch (err) {
      ctx.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setFixingId(null);
    }
  };

  const handleBatchRatios = async () => {
    if (batchBusy || state.videoTrack.length === 0) return;
    setBatchBusy(true);
    appendLog("启动多比例（9:16 + 16:9 + 1:1）批量生产...");
    try {
      const items = await batchRenderNleRatios(state, ["9:16", "16:9", "1:1"], {
        onProgress: (ratio, idx, total) => {
          appendLog(`正在批量导出 (${idx}/${total})：${ratio}`);
        },
      });
      ctx.onCommitState((prev) => {
        const m = ensureVideoOsMeta(prev);
        const batchJobs: VideoOsRenderJob[] = items.map((it) => ({
          id: makeNleId("bjob"),
          name: `${prev.title} (${it.ratio})`,
          ratio: it.ratio,
          status: "已完成",
          outputPath: it.result.outputPath,
          createdAt: new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }),
        }));
        return {
          ...prev,
          lastRender: items[0]?.result ?? prev.lastRender,
          videoOsMeta: { ...m, jobs: [...batchJobs, ...m.jobs].slice(0, 15) },
        };
      }, "完成 9:16 / 16:9 / 1:1 三比例批产");
      ctx.onNotify(`已完成 ${items.length} 个画幅版本 MP4 导出`);
    } catch (err) {
      ctx.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBatchBusy(false);
    }
  };

  const handleExportPackage = async (format: "otio" | "premiere_xml") => {
    try {
      const res = await exportNleTimelinePackage(state, format);
      ctx.onNotify(`已导出交换工程：${res.path}`);
    } catch (err) {
      ctx.onError(err instanceof Error ? err.message : String(err));
    }
  };

  const pct = Math.min(100, Math.round((progress.cur / Math.max(1, progress.total)) * 100));
  const stepDoneCount = rendering ? Math.max(1, Math.floor((pct / 100) * 6)) : state.lastRender ? 6 : 0;

  const shotA = state.videoTrack[shotIndex] ?? state.videoTrack[0] ?? null;
  const shotB = state.videoTrack[shotIndex + 1] ?? state.videoTrack[1] ?? shotA;

  return (
    <div className="flex flex-col gap-3">
      {/* 顶栏 */}
      <section className="tactile-card flex flex-wrap items-center justify-between gap-3 rounded-[20px] bg-white p-4">
        <div>
          <h2 className="text-[16px] font-semibold text-ink">
            {viewMode === "render" ? "制作与本地渲染中心" : "AI 质量审查与多平台成片交付"}
          </h2>
          <p className="mt-0.5 text-[12px] text-ink-2">
            全部视频合成均由云章本地 FFmpeg 渲染并自动通过 FFprobe 核验真实音画流与时长。
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 rounded-full bg-paper-2 p-1 ring-1 ring-black/6">
            {[
              { id: "render" as const, label: "渲染队列" },
              { id: "review" as const, label: "审片与交付" },
            ].map((t) => {
              const active = viewMode === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => ctx.onNavigate(t.id)}
                  className={`relative rounded-full px-3 py-1 text-[12px] font-medium ${
                    active ? "text-ink" : "text-ink-2 hover:text-ink"
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="renderReviewTabPill"
                      transition={TACTILE_SPRING}
                      className="absolute inset-0 rounded-full bg-white shadow-sm"
                    />
                  )}
                  <span className="relative z-10">{t.label}</span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            disabled={rendering}
            onClick={() => void handleRenderMp4(state.ratio)}
            className="tactile-press flex items-center gap-1.5 rounded-xl bg-[#FF7545] px-3.5 py-1.5 text-[12px] font-semibold text-white shadow-sm disabled:opacity-50"
          >
            {rendering ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
            导出 {state.ratio} MP4
          </button>
        </div>
      </section>

      {viewMode === "render" ? (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
          {/* 左：任务控制与 6 步管线 */}
          <section className="tactile-card flex flex-col gap-3 rounded-[20px] bg-white p-4 lg:col-span-6">
            <div className="flex items-center justify-between">
              <h3 className="text-[13px] font-semibold text-ink">6 步本地渲染管线</h3>
              {rendering ? (
                <button
                  type="button"
                  onClick={() => void handleCancelRender()}
                  className="tactile-press flex items-center gap-1 rounded-lg bg-rose-50 px-2.5 py-1 text-[11px] font-medium text-rose-600"
                >
                  <Square className="h-3 w-3" />
                  中断渲染
                </button>
              ) : (
                <span className="text-[11px] text-ink-3 tabular-nums-strict">
                  当前画幅 {state.ratio} · {state.fps}fps
                </span>
              )}
            </div>

            {rendering && (
              <div className="rounded-2xl bg-paper-2 p-3">
                <div className="mb-1 flex justify-between text-[12px] font-medium text-ink">
                  <span>正在合成 MP4...</span>
                  <span className="tabular-nums-strict">{pct}%</span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-white">
                  <div className="h-full rounded-full bg-[#FF7545] transition-all" style={{ width: `${pct}%` }} />
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {PIPELINE_STEPS.map((st, idx) => {
                const done = idx < stepDoneCount;
                const active = rendering && idx === stepDoneCount;
                return (
                  <div
                    key={st}
                    className={`flex items-center gap-2 rounded-2xl p-2.5 text-[12px] ring-1 ${
                      done
                        ? "bg-emerald-50/70 ring-emerald-200 text-emerald-800"
                        : active
                          ? "bg-[#FF7545]/10 ring-[#FF7545]/40 text-ink"
                          : "bg-paper-2/65 ring-black/5 text-ink-2"
                    }`}
                  >
                    {done ? (
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                    ) : active ? (
                      <LoaderCircle className="h-4 w-4 shrink-0 animate-spin text-[#FF7545]" />
                    ) : (
                      <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-white text-[10px] font-semibold">
                        {idx + 1}
                      </span>
                    )}
                    <span className="font-medium">{st}</span>
                  </div>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-paper-2/85 p-2.5 text-[11px] ring-1 ring-black/6">
              <div>
                <span className="font-semibold text-ink">当前交付阶段：{deliverySummary.label}</span>
                <span className="ml-2 text-ink-2">{deliverySummary.nextAction}</span>
                {preflightBlockers.length > 0 && (
                  <div className="mt-0.5 text-rose-700">
                    阻断项（{preflightBlockers.length}）：{preflightBlockers.map((b) => b.title).join(" · ")}
                  </div>
                )}
              </div>
              <label className="flex cursor-pointer items-center gap-1.5 text-ink-2">
                <input
                  type="checkbox"
                  checked={allowDraftExport}
                  onChange={(e) => setAllowDraftExport(e.target.checked)}
                  className="accent-[#FF7545]"
                />
                <span>导出含缺陷草稿</span>
              </label>
            </div>

            <div className="flex flex-wrap gap-2 pt-1">
              {(["9:16", "16:9", "1:1"] as NleRatio[]).map((r) => (
                <button
                  key={r}
                  type="button"
                  disabled={rendering}
                  onClick={() => void handleRenderMp4(r)}
                  className="tactile-press rounded-xl bg-paper-2 px-3 py-1.5 text-[11px] font-medium text-ink hover:text-[#FF7545]"
                >
                  渲染 {r} 版本
                </button>
              ))}
              <button
                type="button"
                disabled={batchBusy || rendering}
                onClick={() => void handleBatchRatios()}
                className="tactile-press rounded-xl bg-[#17191D] px-3 py-1.5 text-[11px] font-medium text-white disabled:opacity-50"
              >
                {batchBusy ? "三比例批产中..." : "三比例全套批量导出"}
              </button>
            </div>

            <div className="rounded-2xl bg-[#17191D] p-3 font-mono text-[11px] text-white/80">
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-white/45">
                FFmpeg / FFprobe 运行日志
              </div>
              <div className="max-h-32 space-y-1 overflow-y-auto">
                {renderLogs.map((l, i) => (
                  <div key={i} className="break-all">{l}</div>
                ))}
              </div>
            </div>
          </section>

          {/* 右：任务队列与本地打开 */}
          <section className="tactile-card flex flex-col gap-3 rounded-[20px] bg-white p-4 lg:col-span-6">
            <h3 className="text-[13px] font-semibold text-ink">渲染产出记录（{meta.jobs.length}）</h3>
            {meta.jobs.length === 0 && !state.lastRender ? (
              <div className="flex flex-1 items-center justify-center rounded-2xl border border-dashed border-black/10 p-8 text-[12px] text-ink-3">
                点击左侧任意「渲染版本」按钮即可启动真实本地 MP4 导出。
              </div>
            ) : (
              <div className="space-y-2">
                {meta.jobs.map((job) => (
                  <div
                    key={job.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-paper-2/75 p-3 ring-1 ring-black/5"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <Film className="h-3.5 w-3.5 text-[#FF7545]" />
                        <span className="truncate text-[12px] font-semibold text-ink">{job.name}</span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            job.status === "已完成"
                              ? "bg-emerald-100 text-emerald-700"
                              : job.status === "失败"
                                ? "bg-rose-100 text-rose-700"
                                : "bg-amber-100 text-amber-700"
                          }`}
                        >
                          {job.status}
                        </span>
                      </div>
                      {job.outputPath && (
                        <div className="mt-1 truncate text-[11px] text-ink-3">{job.outputPath}</div>
                      )}
                    </div>
                    {job.outputPath && (
                      <button
                        type="button"
                        onClick={() => void revealAutoCutOutput(job.outputPath!)}
                        className="tactile-press flex items-center gap-1 rounded-xl bg-white px-2.5 py-1 text-[11px] font-medium text-ink ring-1 ring-black/8"
                      >
                        <FolderOpen className="h-3.5 w-3.5 text-[#FF7545]" />
                        打开位置
                      </button>
                    )}
                  </div>
                ))}
                {state.lastRender && (
                  <div className="rounded-2xl bg-emerald-50/70 p-3 ring-1 ring-emerald-200 text-[12px]">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-emerald-800">最近一次 FFprobe 核验成品</span>
                      <button
                        type="button"
                        onClick={() => void revealAutoCutOutput(state.lastRender!.outputPath)}
                        className="text-[11px] font-semibold text-emerald-700 hover:underline"
                      >
                        定位文件 →
                      </button>
                    </div>
                    <div className="mt-1 text-[11px] text-emerald-700 tabular-nums-strict">
                      {state.lastRender.width}×{state.lastRender.height} ·{" "}
                      {state.lastRender.actualDurationSec.toFixed(2)}s ·{" "}
                      {Math.round(state.lastRender.fileSize / 1024)} KB
                    </div>
                    {state.lastRender.outputPath && (
                      <video
                        key={state.lastRender.outputPath}
                        src={saiosAssetUrl(state.lastRender.outputPath)}
                        controls
                        playsInline
                        preload="metadata"
                        className="mt-2 aspect-video w-full rounded-xl bg-black"
                      />
                    )}
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      ) : (
        /* 质量审查与交付模式 */
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
          {/* 左：AI 审片体检 + 修复建议 */}
          <section className="tactile-card flex flex-col gap-3 rounded-[20px] bg-white p-4 lg:col-span-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-[#7959F5]" />
                <h3 className="text-[13px] font-semibold text-ink">AI 导演深度体检报告</h3>
              </div>
              <button
                type="button"
                disabled={criticBusy}
                onClick={() => void handleRunCritic()}
                className="tactile-press flex items-center gap-1 rounded-xl bg-[#7959F5] px-3 py-1.5 text-[11px] font-semibold text-white disabled:opacity-50"
              >
                {criticBusy ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                {criticReport ? "重新体检" : "开始审片体检"}
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-paper-2/60 px-2.5 py-1.5 text-[10.5px] text-ink-2">
              <span>
                视频引擎：
                {diagSvc
                  ? diagSvc.configured
                    ? `${diagSvc.providerLabel} (${diagSvc.model})`
                    : `未配置 (${diagSvc.reason || "仅支持既有素材/关键帧"})`
                  : "非桌面模式 / 探测中"}
              </span>
              <span className="tabular-nums-strict">
                I2V 任务账本：{diagJobs.length} 条（待续查{" "}
                {diagJobs.filter((j) => j.status === "reconcile_pending" || j.status === "polling").length}）
              </span>
            </div>

            {criticReport ? (
              <>
                <div className="flex items-center justify-between rounded-2xl bg-paper-2 p-3">
                  <div>
                    <div className="text-[11px] text-ink-3">连续性与音画健康总评</div>
                    <div className="mt-0.5 text-[24px] font-semibold text-ink tabular-nums-strict">
                      {criticReport.score} 分
                    </div>
                  </div>
                  <span
                    className={`rounded-full px-3 py-1 text-[12px] font-semibold ${
                      criticReport.verdict === "PASS"
                        ? "bg-emerald-100 text-emerald-700"
                        : criticReport.verdict === "WARN"
                          ? "bg-amber-100 text-amber-700"
                          : "bg-rose-100 text-rose-700"
                    }`}
                  >
                    {criticReport.verdict}
                  </span>
                </div>

                {criticReport.layers && (
                  <div className="grid grid-cols-2 gap-1.5 text-[10.5px]">
                    <div className="rounded-xl bg-paper-2/75 px-2.5 py-1.5">
                      <span className="text-ink-3">1. 时间线：</span>
                      <span className="font-semibold text-ink">
                        {criticReport.layers.timelineHealth.status === "pass"
                          ? "通过"
                          : `阻塞 ${criticReport.layers.timelineHealth.blockers} / 告警 ${criticReport.layers.timelineHealth.warns}`}
                      </span>
                    </div>
                    <div className="rounded-xl bg-paper-2/75 px-2.5 py-1.5">
                      <span className="text-ink-3">2. 成品核验：</span>
                      <span className="font-semibold text-ink">
                        {criticReport.layers.fileVerification.status === "verified"
                          ? "已核验"
                          : criticReport.layers.fileVerification.status === "failed"
                            ? "未通过"
                            : "尚未导出"}
                      </span>
                    </div>
                    <div className="col-span-2 rounded-xl bg-paper-2/75 px-2.5 py-1.5">
                      <span className="text-ink-3">3. 内容审片：</span>
                      <span className="font-semibold text-ink">
                        {criticReport.visualReviewed ? "VLM 已实看成片帧" : criticReport.layers.contentReview.status === "evaluated" ? "仅文字/节拍核查" : "未知（未实看成片帧）"}
                      </span>
                      <span className="ml-1.5 text-ink-2">{criticReport.layers.contentReview.detail}</span>
                    </div>
                    {criticReport.inspectedFrames && criticReport.inspectedFrames.length > 0 && (
                      <div className="col-span-2 grid grid-cols-4 gap-1.5 pt-0.5">
                        {criticReport.inspectedFrames.map((fp, idx) => (
                          <img
                            key={`${fp}-${idx}`}
                            src={saiosAssetUrl(fp)}
                            alt={`成片审看帧 ${idx + 1}`}
                            className="aspect-video w-full rounded-lg object-cover ring-1 ring-black/10"
                          />
                        ))}
                      </div>
                    )}
                    <div className="col-span-2 rounded-xl bg-paper-2/75 px-2.5 py-1.5">
                      <span className="text-ink-3">4. 人工核准：</span>
                      <span className="font-semibold text-ink">
                        {criticReport.layers.humanApproval.approved ? "已锁版" : "待签署"}
                      </span>
                    </div>
                  </div>
                )}

                {criticReport.findings.length === 0 ? (
                  <div className="rounded-2xl bg-emerald-50 p-3 text-[12px] text-emerald-700">
                    全部镜头连贯、转场节奏与音画边界均处于健康状态，可直接交付导出！
                  </div>
                ) : (
                  <div className="max-h-[260px] space-y-2 overflow-y-auto pr-1">
                    {criticReport.findings.map((f) => (
                      <div key={f.id} className="rounded-2xl bg-paper-2/75 p-3 ring-1 ring-black/6 text-[12px]">
                        <div className="flex items-start gap-1.5">
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                          <div className="flex-1">
                            <div className="font-semibold text-ink">{f.title}</div>
                            <p className="mt-0.5 text-[11px] text-ink-2">{f.detail}</p>
                            {f.fixPrompt && (
                              <button
                                type="button"
                                disabled={fixingId === f.id}
                                onClick={() => void handleFixFinding(f.id, f.fixPrompt!)}
                                className="tactile-press mt-2 inline-flex items-center gap-1 rounded-lg bg-[#FF7545]/12 px-2.5 py-1 text-[11px] font-medium text-[#FF7545]"
                              >
                                {fixingId === f.id ? (
                                  <LoaderCircle className="h-3 w-3 animate-spin" />
                                ) : (
                                  <Wand2 className="h-3 w-3" />
                                )}
                                交由 AI 导演一键修复
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <div className="rounded-2xl border border-dashed border-black/10 p-6 text-center text-[12px] text-ink-3">
                点击右上角「开始审片体检」，系统将自动核查空画面、黑边比例、音频溢出及角色一致状态。
              </div>
            )}

            {/* 多格式交付 */}
            <div className="mt-auto border-t border-black/6 pt-3">
              <div className="mb-2 text-[12px] font-semibold text-ink">成片与专业交换格式交付</div>
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  disabled={batchBusy}
                  onClick={() => void handleBatchRatios()}
                  className="tactile-press flex items-center justify-center gap-1 rounded-xl bg-[#17191D] py-2 text-[11px] font-semibold text-white"
                >
                  <Download className="h-3.5 w-3.5 text-[#FF7545]" />
                  {batchBusy ? "批产中..." : "三比例 MP4"}
                </button>
                <button
                  type="button"
                  onClick={() => void handleExportPackage("otio")}
                  className="tactile-press flex items-center justify-center gap-1 rounded-xl bg-paper-2 py-2 text-[11px] font-medium text-ink"
                >
                  <FileCode2 className="h-3.5 w-3.5" />
                  导出 .otio
                </button>
                <button
                  type="button"
                  onClick={() => void handleExportPackage("premiere_xml")}
                  className="tactile-press flex items-center justify-center gap-1 rounded-xl bg-paper-2 py-2 text-[11px] font-medium text-ink"
                >
                  <FileCode2 className="h-3.5 w-3.5" />
                  Premiere XML
                </button>
              </div>

              {meta.jobs.filter((j) => j.status === "已完成" && j.outputPath).length > 0 && (
                <div className="mt-2.5 space-y-1">
                  {meta.jobs
                    .filter((j) => j.status === "已完成" && j.outputPath)
                    .slice(0, 4)
                    .map((j) => (
                      <div
                        key={j.id}
                        className="flex items-center justify-between rounded-xl bg-paper-2/75 px-2.5 py-1.5 text-[11px]"
                      >
                        <span className="truncate font-medium text-ink">{j.name}</span>
                        <button
                          type="button"
                          onClick={() => void revealAutoCutOutput(j.outputPath!)}
                          className="shrink-0 font-semibold text-[#FF7545] hover:underline"
                        >
                          打开位置 →
                        </button>
                      </div>
                    ))}
                </div>
              )}
            </div>
          </section>

          {/* 右：A/B 镜头对照 + 审核批注 + 最终核准 */}
          <section className="tactile-card flex flex-col gap-3 rounded-[20px] bg-white p-4 lg:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-[13px] font-semibold text-ink">A/B 镜头视觉连贯对比 & 审核签署</h3>
                <p className="text-[11px] text-ink-3">
                  {deliverySummary.label} · {deliverySummary.nextAction}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {ctx.onCreateSnapshot && (
                  <button
                    type="button"
                    onClick={() => ctx.onCreateSnapshot?.("picture_lock")}
                    className="tactile-press rounded-full bg-paper-2 px-2.5 py-1 text-[10.5px] font-medium text-ink-2 ring-1 ring-black/8 hover:text-ink"
                  >
                    保存定剪快照
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    if (meta.approved) {
                      ctx.onCommitState(
                        (prev) => revokeNleApproval(prev),
                        "取消核准锁版",
                      );
                      return;
                    }
                    const approvalRes = approveNleProject(
                      state,
                      "主创审核",
                      undefined,
                      criticReport?.checkedAt,
                    );
                    if (!approvalRes.ok) {
                      ctx.onError(approvalRes.error);
                      return;
                    }
                    ctx.onCommitState(() => approvalRes.state, "审片核准通过");
                    ctx.onNotify("已完成内容哈希与实测成品绑定的交付核准");
                  }}
                  className={`tactile-press flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-semibold ${
                    meta.approved
                      ? "bg-emerald-600 text-white"
                      : "bg-paper-2 text-ink-2 ring-1 ring-black/8"
                  }`}
                >
                  <Check className="h-3.5 w-3.5" />
                  {meta.approved ? "已核准通过 · 可交付" : "点击核准成片"}
                </button>
              </div>
            </div>

            {(meta.snapshots?.length ?? 0) > 0 && ctx.onRestoreNamedSnapshot && (
              <div className="flex flex-wrap items-center gap-1.5 rounded-xl bg-paper-2/70 px-2.5 py-1.5 text-[10.5px]">
                <span className="font-medium text-ink-2">关键节点快照：</span>
                {meta.snapshots!.slice(0, 4).map((snap) => (
                  <button
                    key={snap.id}
                    type="button"
                    onClick={() => ctx.onRestoreNamedSnapshot?.(snap.id)}
                    className="tactile-press rounded-lg bg-white px-2 py-0.5 text-ink ring-1 ring-black/8 hover:text-[#FF7545]"
                  >
                    恢复 {snap.name}
                  </button>
                ))}
              </div>
            )}

            {/* A/B 分屏对照盒 */}
            <div className="relative aspect-video overflow-hidden rounded-2xl bg-[#17191D]">
              {shotA ? (
                <>
                  {shotA.mediaType === "video" && !shotA.thumbs[0] ? (
                    <video
                      src={saiosAssetUrl(shotA.sourcePath)}
                      muted
                      playsInline
                      preload="metadata"
                      className="absolute inset-0 h-full w-full object-cover"
                    />
                  ) : (
                    <img
                      src={saiosAssetUrl(shotA.thumbs[0] || shotA.sourcePath)}
                      alt={shotA.label}
                      className="absolute inset-0 h-full w-full object-cover"
                    />
                  )}
                  {shotB && (
                    <div
                      className="absolute inset-0 overflow-hidden"
                      style={{ clipPath: `inset(0 0 0 ${compareSplit}%)` }}
                    >
                      {shotB.mediaType === "video" && !shotB.thumbs[0] ? (
                        <video
                          src={saiosAssetUrl(shotB.sourcePath)}
                          muted
                          playsInline
                          preload="metadata"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <img
                          src={saiosAssetUrl(shotB.thumbs[0] || shotB.sourcePath)}
                          alt={shotB.label}
                          className="h-full w-full object-cover"
                        />
                      )}
                    </div>
                  )}
                  <div
                    className="pointer-events-none absolute inset-y-0 w-0.5 bg-white shadow"
                    style={{ left: `${compareSplit}%` }}
                  />
                  <span className="absolute left-3 top-3 rounded-full bg-black/70 px-2.5 py-0.5 text-[10px] text-white">
                    A · {shotA.label}
                  </span>
                  {shotB && (
                    <span className="absolute right-3 top-3 rounded-full bg-black/70 px-2.5 py-0.5 text-[10px] text-white">
                      B · {shotB.label}
                    </span>
                  )}
                </>
              ) : (
                <div className="flex h-full items-center justify-center text-[12px] text-white/60">
                  时间线暂无可对照镜头
                </div>
              )}
            </div>
            <div className="flex items-center gap-2 text-[11px] text-ink-2">
              <span>A/B 分屏滑块</span>
              <input
                type="range"
                min={5}
                max={95}
                value={compareSplit}
                onChange={(e) => setCompareSplit(Number(e.target.value))}
                className="flex-1 accent-[#FF7545]"
              />
              <span className="tabular-nums-strict">{compareSplit}%</span>
            </div>

            {/* 审核批注区 */}
            <div className="border-t border-black/6 pt-2.5">
              <div className="mb-2 flex items-center gap-1.5 text-[12px] font-semibold text-ink">
                <MessageSquare className="h-3.5 w-3.5 text-[#FF7545]" />
                审核修订意见 ({meta.comments.length})
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const clean = commentDraft.trim();
                  if (!clean) return;
                  ctx.onCommitState((prev) => {
                    const m = ensureVideoOsMeta(prev);
                    return {
                      ...prev,
                      videoOsMeta: {
                        ...m,
                        comments: [
                          {
                            id: makeNleId("cmt"),
                            author: "主创审核",
                            text: clean,
                            time: new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }),
                          },
                          ...m.comments,
                        ],
                      },
                    };
                  }, "添加审片意见");
                  setCommentDraft("");
                }}
                className="mb-2 flex gap-2"
              >
                <input
                  type="text"
                  value={commentDraft}
                  onChange={(e) => setCommentDraft(e.target.value)}
                  placeholder="记录修改意见（例如：第 2 镜景别再拉近一点）..."
                  className="tactile-input flex-1 rounded-xl bg-paper-2 px-3 py-1.5 text-[12px]"
                />
                <button
                  type="submit"
                  className="tactile-press rounded-xl bg-[#17191D] px-3 py-1.5 text-[11px] font-semibold text-white"
                >
                  提交批注
                </button>
              </form>
              <div className="max-h-28 space-y-1.5 overflow-y-auto">
                {meta.comments.map((c) => (
                  <div key={c.id} className="flex items-center justify-between rounded-xl bg-paper-2/75 px-3 py-1.5 text-[11px]">
                    <span className="text-ink">
                      <strong className="mr-1.5">{c.author}：</strong>
                      {c.text}
                    </span>
                    <span className="shrink-0 text-ink-3 tabular-nums-strict">{c.time}</span>
                  </div>
                ))}
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
