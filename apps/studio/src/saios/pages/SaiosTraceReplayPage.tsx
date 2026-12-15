import { useCallback, useEffect, useRef, useState } from "react";
import { Pause, Play, RefreshCw, SkipBack, SkipForward } from "lucide-react";
import {
  type McpGovernanceData,
  consumePageContext,
  formatUnixTime,
  saiosRpc,
  useSaiosInit,
} from "../saios-api";

interface HarnessEvidence {
  acceptance_id?: string;
  by?: string;
  bytes?: number;
  kind?: string;
  ok?: boolean;
  path?: string;
  seconds?: number;
}

interface HarnessRound {
  n?: number;
  round?: number;
  seconds?: number;
  duration_secs?: number;
  verdict?: string;
  outcome?: string;
  verified?: boolean;
  summary?: string;
  evidence?: HarnessEvidence[];
}

interface HarnessTraceData {
  outcome?: string;
  goal?: string;
  workspace?: string;
  duration_seconds?: number;
  tokens?: unknown;
  rounds?: HarnessRound[];
}

interface TimelineStep {
  id: string;
  time: number;
  toolName: string;
  category: string;
  wasHealed: boolean;
  status: string;
  seconds?: number;
  meta?: Record<string, unknown>;
}

export function SaiosTraceReplayPage() {
  const [runs, setRuns] = useState<{ dir: string; goal?: string; task?: string; outcome?: string; rounds?: number }[]>([]);
  const [selectedDir, setSelectedDir] = useState("");
  const selectedDirRef = useRef("");
  const [detail, setDetail] = useState<HarnessTraceData | null>(null);
  const [rawTrace, setRawTrace] = useState<HarnessTraceData | null>(null);
  const [mcpEvents, setMcpEvents] = useState<McpGovernanceData["recentEvents"]>([]);
  const [traceSource, setTraceSource] = useState<"harness" | "dsh">("harness");
  const [eventFilter, setEventFilter] = useState<"all" | "passed" | "healed" | "failed">("all");
  const [stepIdx, setStepIdx] = useState(0);
  const [speed, setSpeed] = useState<0.5 | 1 | 2>(1);
  const [playing, setPlaying] = useState(false);

  const loadRunTrace = useCallback(async (dir: string) => {
    const [d, tr] = await Promise.all([
      saiosRpc<HarnessTraceData>("engine_run_detail", { dir }).catch(() => null),
      saiosRpc<HarnessTraceData>("engine_run_trace", { dir }).catch(() => null),
    ]);
    setDetail(d);
    setRawTrace(tr);
    setStepIdx(0);
  }, []);

  const loadAll = useCallback(async () => {
    const ctx = consumePageContext<{ dir?: string }>("trace-replay");
    if (ctx?.dir) {
      selectedDirRef.current = ctx.dir;
      setTraceSource("harness");
    }
    const [rRes, mcpRes] = await Promise.all([
      saiosRpc<{ runs?: typeof runs }>("engine_runs", { query: "limit=12" }),
      saiosRpc<McpGovernanceData>("dsh_mcp_governance"),
    ]);
    const list = rRes.runs ?? [];
    setRuns(list);
    setMcpEvents(mcpRes.recentEvents ?? []);
    if (list.length || selectedDirRef.current) {
      const first = selectedDirRef.current || list[0].dir;
      selectedDirRef.current = first;
      setSelectedDir(first);
      await loadRunTrace(first);
    }
  }, [loadRunTrace]);

  useSaiosInit(loadAll);

  const roundsSource = rawTrace?.rounds?.length ? rawTrace.rounds : detail?.rounds ?? [];
  const harnessSteps: TimelineStep[] = roundsSource.flatMap((r, i) => {
    const rNum = r.n ?? r.round ?? i + 1;
    const rawVerdict = (r.verdict || r.outcome || detail?.outcome || "ok").toLowerCase();
    const status = rawVerdict === "pass" || rawVerdict === "complete" ? "passed" : rawVerdict === "fail" ? "failed" : rawVerdict;
    const secs = r.seconds ?? r.duration_secs;
    const roundStep: TimelineStep = {
      id: `round-${rNum}`,
      time: 0,
      toolName: `Round ${rNum}`,
      category: "harness-round",
      wasHealed: false,
      status,
      seconds: secs,
      meta: {
        verified: r.verified,
        outcome: rawTrace?.outcome ?? detail?.outcome,
        workspace: rawTrace?.workspace,
        tokens: rawTrace?.tokens,
      },
    };
    const evSteps: TimelineStep[] = (r.evidence ?? []).map((ev, j) => ({
      id: `round-${rNum}-ev-${j}`,
      time: 0,
      toolName: ev.acceptance_id || ev.path || ev.kind || `check-${j + 1}`,
      category: ev.kind || "acceptance",
      wasHealed: false,
      status: ev.ok === false ? "failed" : "passed",
      seconds: ev.seconds,
      meta: {
        by: ev.by,
        path: ev.path,
        bytes: ev.bytes,
      },
    }));
    return [roundStep, ...evSteps];
  });

  const dshSteps: TimelineStep[] = mcpEvents.map((ev) => ({
    ...ev,
    meta: { source: "dsh-mcp" },
  }));

  const activeSource: "harness" | "dsh" =
    traceSource === "harness" && harnessSteps.length === 0 && dshSteps.length > 0 ? "dsh" : traceSource;
  const rawItems = activeSource === "harness" ? harnessSteps : dshSteps;

  const timelineItems = rawItems.filter((ev) => {
    if (eventFilter === "passed") return ev.status === "passed" || ev.status === "ok";
    if (eventFilter === "healed") return ev.wasHealed;
    if (eventFilter === "failed") return ev.status === "failed" || ev.status === "error";
    return true;
  });

  useEffect(() => {
    if (!playing || timelineItems.length === 0) return;
    const ms = Math.round(900 / speed);
    const t = setInterval(() => {
      setStepIdx((prev) => (prev + 1) % timelineItems.length);
    }, ms);
    return () => clearInterval(t);
  }, [playing, timelineItems.length, speed]);

  const safeIdx = timelineItems.length > 0 ? stepIdx % timelineItems.length : 0;
  const currentEvent = timelineItems[safeIdx];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div className="saios-page-head">
        <div>
          <h1 className="saios-page-title">链路追踪与回放 · Trace & Replay</h1>
          <p className="saios-page-subtitle">
            真实解析 DSH Tool Normalizer 事件流与 Embedded Harness 轮次轨迹
          </p>
        </div>
        <div className="saios-head-actions">
          <div style={{ display: "flex", gap: 5 }}>
            <button
              type="button"
              onClick={() => { setTraceSource("harness"); setEventFilter("all"); setStepIdx(0); }}
              className={`saios-pill ${activeSource === "harness" ? "is-active" : ""}`}
            >
              Harness 轨迹 ({harnessSteps.length})
            </button>
            <button
              type="button"
              onClick={() => { setTraceSource("dsh"); setEventFilter("all"); setStepIdx(0); }}
              className={`saios-pill ${activeSource === "dsh" ? "is-active" : ""}`}
            >
              DSH 工具流 ({dshSteps.length})
            </button>
          </div>
          <div style={{ display: "flex", gap: 5 }}>
            {([["all", "全部"], ["passed", "通过"], ["healed", "自愈"], ["failed", "失败"]] as const).map(([k, lbl]) => (
              <button key={k} type="button" onClick={() => { setEventFilter(k); setStepIdx(0); }} className={`saios-pill ${eventFilter === k ? "is-active" : ""}`}>
                {lbl}
              </button>
            ))}
          </div>
          <span className="saios-tag is-cyan">
            Step {timelineItems.length > 0 ? safeIdx + 1 : 0} / {timelineItems.length}
          </span>
          <button type="button" onClick={() => void loadAll()} className="saios-btn-ghost is-sm">
            <RefreshCw size={12} /> 刷新轨迹
          </button>
        </div>
      </div>

      <div className="saios-cols-2-rail" style={{ gridTemplateColumns: "minmax(0, 1.75fr) 340px" }}>
        <section className="saios-panel">
          <div className="saios-panel-head">
            <h2 className="saios-panel-title">
              {activeSource === "harness" ? "Harness 轮次与验收轨迹" : "Tool & Span Timeline"} (当前 {timelineItems.length} 步)
            </h2>
            <select
              aria-label="选择 Harness Run"
              value={selectedDir}
              onChange={(e) => {
                const dir = e.target.value;
                selectedDirRef.current = dir;
                setSelectedDir(dir);
                setTraceSource("harness");
                void loadRunTrace(dir);
              }}
              className="saios-select"
              style={{ width: 240, height: 28, fontSize: 11 }}
            >
              {runs.map((r) => (
                <option key={r.dir} value={r.dir}>
                  {`${r.dir.split(/[\\/]/).pop()?.slice(-8) ?? "run"} · ${r.goal || "任务"}`}
                </option>
              ))}
            </select>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: 330, overflowY: "auto" }}>
            {timelineItems.length === 0 ? (
              <div className="saios-subcard" style={{ fontSize: 12.5, color: "var(--saios-muted)", flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: "14px 16px" }}>
                <span>当前筛选或模式暂无轨迹事件</span>
                {eventFilter !== "all" && (
                  <button type="button" onClick={() => setEventFilter("all")} className="saios-btn-ghost is-sm">
                    查看全部
                  </button>
                )}
              </div>
            ) : timelineItems.slice(0, 14).map((ev, i) => {
              const isCur = i === safeIdx;
              const maxSecs = Math.max(1, ...timelineItems.map((x) => x.seconds ?? 0));
              const widthPct =
                typeof ev.seconds === "number" && ev.seconds > 0
                  ? Math.min(92, Math.max(20, Math.round((ev.seconds / maxSecs) * 86)))
                  : Math.min(92, Math.max(18, 22 + ((ev.toolName.length * 9) % 68)));
              const leftPct = activeSource === "harness" ? (i * 5) % 12 : (i * 8) % 24;
              const barColor =
                ev.status === "failed" || ev.status === "error"
                  ? "#f43f5e"
                  : ev.wasHealed
                    ? "#f59e0b"
                    : ev.status === "passed" || ev.status === "ok"
                      ? "#34d399"
                      : isCur
                        ? "#22d3ee"
                        : "#3b82f6";
              return (
                <div
                  key={ev.id}
                  onClick={() => setStepIdx(i)}
                  style={{ display: "grid", gridTemplateColumns: "175px minmax(0, 1fr)", alignItems: "center", gap: 10, cursor: "pointer" }}
                >
                  <div className={`saios-subcard ${isCur ? "is-active" : ""}`} style={{ padding: "5px 9px", fontSize: 11, fontFamily: "var(--font-mono)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {ev.toolName}
                  </div>
                  <div style={{ position: "relative", height: 24, borderRadius: 7, background: "rgb(6 15 37 / 80%)", border: "1px solid rgb(92 135 209 / 16%)" }}>
                    <div
                      style={{
                        position: "absolute",
                        top: 4,
                        bottom: 4,
                        left: `${leftPct}%`,
                        width: `${widthPct}%`,
                        borderRadius: 5,
                        background: barColor,
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
          {activeSource === "harness" && (rawTrace || detail) && (
            <div className="saios-subcard" style={{ marginTop: 6, gap: 6, padding: "12px 14px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, fontSize: 11.5 }}>
                <strong style={{ color: "#fff" }}>运行上下文摘要</strong>
                <span style={{ color: "var(--saios-muted)", fontFamily: "var(--font-mono)" }}>
                  {(rawTrace?.duration_seconds ?? 0) > 0 ? `${rawTrace!.duration_seconds!.toFixed(2)}s` : `${roundsSource.length} rounds`}
                  {rawTrace?.outcome ? ` · ${rawTrace.outcome}` : ""}
                </span>
              </div>
              {rawTrace?.workspace && (
                <div style={{ fontSize: 11, color: "var(--saios-muted)", fontFamily: "var(--font-mono)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  工作区：{rawTrace.workspace}
                </div>
              )}
              {rawTrace?.goal && (
                <div style={{ fontSize: 11.5, color: "#cbd8f6", lineHeight: 1.5, display: "-webkit-box", WebkitLineClamp: 3, WebkitBoxOrient: "vertical", overflow: "hidden" }}>
                  {rawTrace.goal.split("```")[0].replace(/[#*`]/g, "").replace(/\s+/g, " ").trim()}
                </div>
              )}
            </div>
          )}
        </section>

        <section className="saios-panel" style={{ justifyContent: "space-between", gap: 10 }}>
          <div className="saios-panel-head">
            <h2 className="saios-panel-title">步进回放器</h2>
            <span
              className={`saios-tag ${
                currentEvent?.status === "failed" || currentEvent?.status === "error"
                  ? "is-rose"
                  : currentEvent?.wasHealed
                    ? "is-amber"
                    : "is-green"
              }`}
            >
              {currentEvent?.status || "ready"}
            </span>
          </div>
          <pre className="saios-code-box" style={{ margin: 0, fontSize: 11, whiteSpace: "pre-wrap", maxHeight: 220, overflowY: "auto" }}>
            {currentEvent
              ? JSON.stringify(
                  {
                    tool: currentEvent.toolName,
                    category: currentEvent.category,
                    status: currentEvent.status,
                    healed: currentEvent.wasHealed,
                    ...(typeof currentEvent.seconds === "number" ? { seconds: currentEvent.seconds } : {}),
                    ...(currentEvent.time ? { time: formatUnixTime(currentEvent.time) } : {}),
                    ...(currentEvent.meta ?? {}),
                    runRounds: roundsSource.length,
                    traceLoaded: Boolean(rawTrace),
                  },
                  null,
                  2,
                )
              : "暂无轨迹事件"}
          </pre>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <div style={{ display: "flex", gap: 8 }}>
              <button
                type="button"
                aria-label="上一步"
                onClick={() => setStepIdx((p) => (p - 1 + Math.max(1, timelineItems.length)) % Math.max(1, timelineItems.length))}
                className="saios-btn-ghost is-icon"
              >
                <SkipBack size={13} />
              </button>
              <button type="button" aria-label="播放回放" onClick={() => setPlaying((v) => !v)} className="saios-btn-primary is-icon">
                {playing ? <Pause size={13} /> : <Play size={13} />}
              </button>
              <button
                type="button"
                aria-label="下一步"
                onClick={() => setStepIdx((p) => (p + 1) % Math.max(1, timelineItems.length))}
                className="saios-btn-ghost is-icon"
              >
                <SkipForward size={13} />
              </button>
            </div>
            <button
              type="button"
              onClick={() => setSpeed((s) => (s === 1 ? 2 : s === 2 ? 0.5 : 1))}
              className="saios-pill is-active"
              style={{ height: 26, fontSize: 11 }}
            >
              {speed}x 倍速
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
