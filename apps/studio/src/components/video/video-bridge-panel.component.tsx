/**
 * AI 生成视频面板：双服务自动路由（2026-11-18 接入 muse2api）。
 *
 * 优先级：模型中心里配了「视频生成」服务（如 muse2api 免费通道）→ 走它；
 * 没配 → 回落本地媒体桥（你自己机器上的 worker）。两条链的任务用 id 前缀区分
 * （`muse-` / 原生 id），轮询与状态词各自映射，互不混用。
 *
 * 为什么不做「提交完就完事」：两条链都是异步的（建任务立刻返回 id），
 * 所以提交后每 5 秒轮询一次，直到 succeeded/completed / failed，并如实显示排队与失败原因。
 * 服务离线时任务会一直停在排队 —— 界面照实说，不假装在生成。
 */
import { useEffect, useRef, useState } from "react";
import { Loader2, Sparkles, Wand2 } from "lucide-react";

import { bridgeStatus, type BridgeDiagnostics } from "../../lib/api-models";
import {
  pollBridgeVideo,
  pollMuseVideo,
  submitBridgeVideo,
  submitMuseVideo,
  type BridgeVideoStatus,
} from "../../lib/api-video";

/** 媒体桥按 `ceil(seconds / 10)` 折算 clips，所以时长用 10 秒一档。 */
const DURATIONS: [number, string][] = [
  [1, "10 秒"],
  [2, "20 秒"],
  [3, "30 秒"],
  [4, "40 秒"],
  [5, "50 秒"],
  [6, "60 秒"],
];

/** muse2api 的时长档（上游限制 5/6/8/10 秒；实际成片以 Muse 输出为准）。 */
const MUSE_DURATIONS: [number, string][] = [
  [5, "5 秒"],
  [6, "6 秒"],
  [8, "8 秒"],
  [10, "10 秒"],
];

const BRIDGE_STATUS_TEXT: Record<string, string> = {
  queued: "排队中（等 worker 领取）",
  in_progress: "生成中",
  completed: "已完成",
  failed: "失败",
};

const MUSE_STATUS_TEXT: Record<string, string> = {
  queued: "排队中（muse.ai 队列）",
  running: "生成中",
  succeeded: "已完成",
  failed: "失败",
};

/** 面板内统一的任务视图：把两条链的状态归一。 */
type PanelJob = {
  id: string;
  /** 原始状态词（双协议） */
  status: string;
  error: string | null;
  path: string | null;
  progress: number | null;
  /** 这条任务走的是哪条链 */
  kind: "muse" | "bridge";
};

function toPanelJob(kind: PanelJob["kind"], raw: BridgeVideoStatus & { progress?: number | null }): PanelJob {
  return {
    id: raw.id,
    status: raw.status,
    error: raw.error ?? null,
    path: raw.path ?? null,
    progress: raw.progress ?? null,
    kind,
  };
}

export function VideoBridgePanel({ onResult }: { onResult: (path: string) => void }) {
  const [prompt, setPrompt] = useState("");
  const [clips, setClips] = useState(2);
  const [museDuration, setMuseDuration] = useState(5);
  const [museLandscape, setMuseLandscape] = useState(true);
  const [job, setJob] = useState<PanelJob | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [bridge, setBridge] = useState<BridgeDiagnostics | null>(null);

  useEffect(() => {
    void bridgeStatus()
      .then(setBridge)
      .catch(() => setBridge(null));
  }, []);

  const statusText = (value: string, kind: PanelJob["kind"]): string =>
    kind === "muse" ? (MUSE_STATUS_TEXT[value] ?? value) : (BRIDGE_STATUS_TEXT[value] ?? value);

  const isRunning = (value: string, kind: PanelJob["kind"]): boolean =>
    kind === "muse"
      ? value === "queued" || value === "running"
      : value === "queued" || value === "in_progress";
  const isDone = (value: string, kind: PanelJob["kind"]): boolean =>
    kind === "muse" ? value === "succeeded" : value === "completed";

  const running = job ? isRunning(job.status, job.kind) : false;
  const jobId = job?.id ?? null;
  const jobKind = job?.kind ?? null;
  // 用 ref 拿回调：它每次渲染都是新函数，放进依赖会让轮询定时器被无关重渲染重置。
  const resultRef = useRef(onResult);
  useEffect(() => {
    resultRef.current = onResult;
  }, [onResult]);

  useEffect(() => {
    if (!jobId || !running || !jobKind) return;
    const ctrl = new AbortController();
    const timer = window.setInterval(() => {
      const query =
        jobKind === "muse"
          ? pollMuseVideo(jobId)
          : pollBridgeVideo(jobId);
      void query
        .then((next) => {
          if (ctrl.signal.aborted) return;
          setJob(toPanelJob(jobKind, next));
          if (
            isDone(next.status, jobKind) &&
            next.path
          ) {
            resultRef.current(next.path);
          }
        })
        .catch((cause) => {
          if (!ctrl.signal.aborted) setNotice(String(cause));
        });
    }, 5000);
    return () => {
      ctrl.abort();
      window.clearInterval(timer);
    };
  }, [jobId, running, jobKind]);

  const start = async () => {
    if (busy) return;
    if (!prompt.trim()) {
      setNotice("先写下这条视频要拍什么");
      return;
    }
    setBusy(true);
    setNotice(null);
    setJob(null);
    try {
      // 先试模型中心里的视频服务（muse2api 免费通道）；
      // 未配置（后端返回「没有配置视频服务」）再回落本地媒体桥。
      try {
        const created = await submitMuseVideo(prompt.trim(), museDuration, museLandscape, null);
        setJob(
          toPanelJob("muse", {
            id: created.id,
            status: created.status || "queued",
            error: null,
            path: null,
          }),
        );
        setNotice(`已提交给视频服务（任务 ${created.id}）；成片完成后自动落盘`);
      } catch (museError) {
        const message = String(museError);
        if (!message.includes("没有配置视频服务")) throw museError;
        const created = await submitBridgeVideo(prompt, clips);
        setJob(
          toPanelJob("bridge", {
            id: created.id,
            status: created.status || "queued",
            error: null,
            path: null,
          }),
        );
        setNotice(`模型中心没有视频服务，已回落本地媒体桥（任务 ${created.id}）`);
      }
    } catch (cause) {
      setNotice(String(cause));
    } finally {
      setBusy(false);
    }
  };

  const activeMuse = job?.kind === "muse";

  return (
    <>
      <div className="flex items-start gap-2 rounded-[6px] border border-hairline bg-surface px-2.5 py-2 text-[10px] leading-relaxed text-fg-muted">
        <Sparkles size={12} className="mt-0.5 shrink-0 text-brand" />
        <span>
          模型中心配了「视频生成」服务（如 muse2api）就走它——免费、支持首帧图与 5–10 秒档；
          没配则回落本地媒体桥（需要 worker 在线，10 秒一档，不做图生视频）。
        </span>
      </div>

      {!activeMuse && (
        <div className="rounded-[6px] border border-hairline px-2.5 py-1.5 text-[10px] text-fg-muted">
          {bridge
            ? `媒体桥：${bridge.reachable ? "在线" : "不可达"} · 排队 ${bridge.jobsPending} · 完成 ${bridge.jobsDone} · 失败 ${bridge.jobsError}`
            : "媒体桥状态未知（浏览器预览没有该信息）"}
          {bridge?.message ? <span className="ml-1">{bridge.message}</span> : null}
        </div>
      )}

      <div>
        <div className="mb-1 text-[10px] uppercase tracking-wide text-fg-muted">提示词</div>
        <textarea
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          rows={4}
          placeholder="例：清晨薄雾里的青石庭院，一盏铜灯，镜头缓慢推进"
          className="w-full resize-none rounded-[6px] border border-hairline bg-canvas px-2.5 py-2 text-[12px] text-fg outline-none focus:border-brand"
        />
      </div>

      {activeMuse ? (
        <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-fg-muted">
          <span className="uppercase tracking-wide">时长</span>
          {MUSE_DURATIONS.map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => setMuseDuration(value)}
              className={`rounded-full px-2 py-0.5 ${
                museDuration === value ? "bg-brand-soft text-brand" : "border border-hairline hover:text-fg"
              }`}
            >
              {label}
            </button>
          ))}
          <span className="uppercase tracking-wide ml-1">画幅</span>
          <button
            type="button"
            onClick={() => setMuseLandscape(true)}
            className={`rounded-full px-2 py-0.5 ${
              museLandscape ? "bg-brand-soft text-brand" : "border border-hairline hover:text-fg"
            }`}
          >
            16:9
          </button>
          <button
            type="button"
            onClick={() => setMuseLandscape(false)}
            className={`rounded-full px-2 py-0.5 ${
              !museLandscape ? "bg-brand-soft text-brand" : "border border-hairline hover:text-fg"
            }`}
          >
            9:16
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-fg-muted">
          <span className="uppercase tracking-wide">时长</span>
          {DURATIONS.map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => setClips(value)}
              className={`rounded-full px-2 py-0.5 ${
                clips === value ? "bg-brand-soft text-brand" : "border border-hairline hover:text-fg"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {notice && (
        <div className="rounded-[6px] border border-hairline bg-surface px-2.5 py-1.5 text-[11px] leading-relaxed text-fg-muted">
          {notice}
        </div>
      )}

      {job && (
        <div className="rounded-[6px] border border-hairline bg-surface px-2.5 py-2 text-[10px] text-fg-muted">
          <div className="flex items-center gap-1.5">
            {running ? <Loader2 size={11} className="animate-spin" /> : null}
            <span className="text-fg">{statusText(job.status, job.kind)}</span>
            {job.kind === "muse" && job.progress != null && (
              <span>{job.progress}%</span>
            )}
            <span className="ml-auto truncate" title={job.id}>
              {job.id}
            </span>
          </div>
          {job.error && <p className="mt-1 text-red-600 dark:text-red-400">失败原因：{job.error}</p>}
          {isDone(job.status, job.kind) && job.path && (
            <p className="mt-1 truncate" title={job.path}>
              已落盘：{job.path}
            </p>
          )}
          {job.status === "queued" && (
            <p className="mt-1">
              {job.kind === "muse"
                ? "一直排队通常是 muse.ai 队列繁忙或账号额度用完：在管理页看看账号状态。"
                : "一直排队通常是 worker 离线：确认 Tailscale 已连、Muse 醒着。"}
            </p>
          )}
        </div>
      )}

      <button
        type="button"
        disabled={busy || running}
        onClick={() => void start()}
        className="flex w-full items-center justify-center gap-1.5 rounded-[6px] bg-brand px-3 py-2 text-[12px] text-white hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50"
      >
        {busy ? <Loader2 size={13} className="animate-spin" /> : <Wand2 size={13} />}
        {busy ? "提交中…" : running ? "生成中…" : "AI 生成视频"}
      </button>
    </>
  );
}
