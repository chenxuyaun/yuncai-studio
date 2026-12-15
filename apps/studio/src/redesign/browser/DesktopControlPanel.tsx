import { useCallback, useEffect, useRef, useState } from "react";
import {
  Camera,
  CheckCircle2,
  LoaderCircle,
  Monitor,
  PauseCircle,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Square,
  Trash2,
} from "lucide-react";
import {
  desktopApi,
  executePlannedDesktopAction,
  planNextDesktopActions,
  resolveDesktopActionTarget,
  type DesktopAgentAction,
  type DesktopCaptureScope,
  type DesktopStepRecord,
  type DesktopWindowInfo,
} from "./desktop-agent";

interface DesktopControlPanelProps {
  attachedFiles: string[];
  draftTitle: string;
  draftBody: string;
}

const MAX_DESKTOP_STEPS = 12;

export function DesktopControlPanel({
  attachedFiles,
  draftTitle,
  draftBody,
}: DesktopControlPanelProps) {
  const isSupported = desktopApi.isSupported();
  const [windows, setWindows] = useState<DesktopWindowInfo[]>([]);
  const [goal, setGoal] = useState("");
  const [running, setRunning] = useState(false);
  const [busyMsg, setBusyMsg] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [latestShot, setLatestShot] = useState("");
  const [captureScope, setCaptureScope] = useState<DesktopCaptureScope>("auto");
  const [uiaCount, setUiaCount] = useState(0);
  const [effectiveScopeLabel, setEffectiveScopeLabel] = useState("");
  const [lastClick, setLastClick] = useState<{ x: number; y: number } | null>(null);
  const [steps, setSteps] = useState<DesktopStepRecord[]>([]);
  const [paused, setPaused] = useState<{
    reason: "approval" | "human";
    message: string;
    pendingAction?: DesktopAgentAction;
  } | null>(null);

  const stopRef = useRef(false);

  const refreshWindows = useCallback(async () => {
    if (!isSupported) return;
    try {
      const list = await desktopApi.listWindows();
      setWindows(list);
    } catch {
      // ignore
    }
  }, [isSupported]);

  useEffect(() => {
    void refreshWindows();
  }, [refreshWindows]);

  const handleCaptureDesktop = async () => {
    if (!isSupported) return;
    setErrorMsg("");
    setBusyMsg("正在捕获桌面画面与 UIA 控件树…");
    try {
      const shot = await desktopApi.screenshot(1600, 76, true, captureScope, true);
      setLatestShot(shot.dataUrl);
      setUiaCount(shot.elements?.length ?? 0);
      setEffectiveScopeLabel(
        shot.scope === "active_window"
          ? `聚焦窗口：${shot.activeWindow || "当前前台"}`
          : "双屏全景",
      );
      await refreshWindows();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMsg("");
    }
  };

  const runDesktopLoop = async (options?: { maxSteps?: number; approvedAction?: DesktopAgentAction }) => {
    if (!isSupported) {
      setErrorMsg("Windows 桌面接管仅在云章桌面端可用。");
      return;
    }
    if (!goal.trim()) {
      setErrorMsg("请先输入想让 AI 在 Windows 桌面上完成的任务目标。");
      return;
    }
    stopRef.current = false;
    setRunning(true);
    setErrorMsg("");
    setPaused(null);

    const limit = options?.maxSteps ?? MAX_DESKTOP_STEPS;
    let localHistory = [...steps];
    let pendingApproved = options?.approvedAction ?? null;

    try {
      for (let i = 0; i < limit; i += 1) {
        if (stopRef.current) break;

        setBusyMsg(`第 ${localHistory.length + 1} 步：正在捕获桌面画面与 UIA 控件树…`);
        const [shot, wins] = await Promise.all([
          desktopApi.screenshot(1600, 76, true, captureScope, true),
          desktopApi.listWindows().catch(() => [] as DesktopWindowInfo[]),
        ]);
        setLatestShot(shot.dataUrl);
        setUiaCount(shot.elements?.length ?? 0);
        setEffectiveScopeLabel(
          shot.scope === "active_window"
            ? `聚焦窗口：${shot.activeWindow || "当前前台"}`
            : "双屏全景",
        );
        setWindows(wins);

        let batch: DesktopAgentAction[];
        let approvedFirst = false;
        if (pendingApproved) {
          batch = [pendingApproved];
          approvedFirst = true;
          pendingApproved = null;
        } else {
          setBusyMsg(`第 ${localHistory.length + 1} 步：多模态模型正在结合 UIA 控件规划动作…`);
          batch = await planNextDesktopActions({
            goal: goal.trim(),
            screenshot: shot,
            windows: wins,
            attachedFiles,
            draftTitle: draftTitle.trim() || undefined,
            draftBody: draftBody.trim() || undefined,
            history: localHistory,
          });
        }

        let stopLoop = false;
        for (let bi = 0; bi < batch.length; bi += 1) {
          if (stopRef.current) {
            stopLoop = true;
            break;
          }
          const action = batch[bi];
          const approved = bi === 0 && approvedFirst;
          const target = resolveDesktopActionTarget(action, shot);
          if (target.displayX !== undefined && target.displayY !== undefined) {
            setLastClick({ x: target.displayX, y: target.displayY });
          }

          setBusyMsg(
            batch.length > 1
              ? `第 ${localHistory.length + 1} 步（连招 ${bi + 1}/${batch.length}）：${action.summary}`
              : `第 ${localHistory.length + 1} 步：${action.summary}`,
          );
          const outcome = await executePlannedDesktopAction({
            action,
            approved,
            windows: wins,
            screenshot: shot,
          });

          const record: DesktopStepRecord = {
            id: `desk-${Date.now().toString(36)}-${i}-${bi}`,
            stepNo: localHistory.length + 1,
            action: action.action,
            summary: action.summary,
            thought: action.thought,
            status:
              outcome.status === "executed" || outcome.status === "done"
                ? "done"
                : outcome.status === "paused"
                  ? "paused"
                  : "failed",
            detail: outcome.detail,
            clickPoint:
              target.displayX !== undefined && target.displayY !== undefined
                ? { x: target.displayX, y: target.displayY }
                : undefined,
            createdAt: Date.now(),
          };
          localHistory = [...localHistory, record];
          setSteps(localHistory);

          if (outcome.status === "done") {
            stopLoop = true;
            break;
          }
          if (outcome.status === "paused") {
            setPaused({
              reason: outcome.pauseReason ?? "human",
              message: outcome.pauseMessage || outcome.detail,
              pendingAction: outcome.pendingAction,
            });
            stopLoop = true;
            break;
          }
          if (outcome.status === "failed") {
            setErrorMsg(outcome.detail);
            stopLoop = true;
            break;
          }
          if (bi + 1 < batch.length) {
            await new Promise((r) => setTimeout(r, 260));
          }
        }

        if (stopLoop) break;
        await new Promise((r) => setTimeout(r, 850));
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
      setBusyMsg("");
    }
  };

  return (
    <div className="space-y-3 p-3 text-[12px]">
      {/* 安全急停提示 */}
      <div className="rounded-xl border border-amber-300/70 bg-amber-50/85 px-3 py-2 text-[11px] leading-relaxed text-amber-900">
        <div className="flex items-center gap-1.5 font-semibold">
          <Monitor className="h-3.5 w-3.5 text-[#FF7545]" />
          <span>Windows 全桌面 Computer-Use（方案 B）</span>
        </div>
        <p className="mt-1">
          可跨软件操作剪映、微信客户端、外部浏览器等任意桌面应用。<strong>急停方式</strong>：随时将鼠标甩到屏幕最左上角 (0,0) 或点击红色停止按钮立即中止。
        </p>
      </div>

      {/* 可见桌面窗口快捷切换 */}
      <div className="rounded-xl border border-line bg-paper p-2.5">
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5">
          <span className="text-[11.5px] font-semibold text-ink">已打开窗口（点击切到前台）</span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setCaptureScope((prev) => (prev === "auto" ? "full" : "auto"))}
              disabled={!isSupported || running}
              className={`rounded-md border px-2 py-0.5 text-[10.5px] transition disabled:opacity-45 ${
                captureScope === "auto"
                  ? "border-[#FF7545]/60 bg-[#FFF0E8] font-medium text-[#17191D]"
                  : "border-line bg-paper-2 text-ink-2 hover:text-ink"
              }`}
              title="智能单窗高清：切到微信/剪映等外部软件后自动只截该窗口高清画面并标注 UIA 控件；双屏全景：始终截取全部显示器"
            >
              {captureScope === "auto" ? "智能单窗高清" : "双屏全景"}
            </button>
            <button
              type="button"
              onClick={() => void handleCaptureDesktop()}
              disabled={!isSupported || running}
              className="inline-flex items-center gap-1 rounded-md border border-line bg-paper-2 px-2 py-0.5 text-[10.5px] text-ink-2 hover:text-ink disabled:opacity-45"
            >
              <Camera className="h-3 w-3" /> 截屏
            </button>
            <button
              type="button"
              onClick={() => void refreshWindows()}
              disabled={!isSupported || running}
              className="inline-flex items-center gap-1 rounded-md border border-line bg-paper-2 px-2 py-0.5 text-[10.5px] text-ink-2 hover:text-ink disabled:opacity-45"
            >
              <RefreshCw className="h-3 w-3" /> 刷新
            </button>
          </div>
        </div>
        {(effectiveScopeLabel || uiaCount > 0) && (
          <div className="mb-1.5 flex items-center justify-between text-[10.5px] text-ink-3">
            <span>当前视野：{effectiveScopeLabel || "双屏全景"}</span>
            <span className="rounded bg-rose-50 px-1.5 py-0.5 font-medium text-rose-700">
              UIA 控件：{uiaCount} 个
            </span>
          </div>
        )}
        {windows.length === 0 ? (
          <div className="text-[11px] text-ink-3">点击「刷新」读取当前 Windows 桌面窗口</div>
        ) : (
          <div className="flex max-h-24 flex-wrap gap-1 overflow-y-auto">
            {windows.slice(0, 10).map((w) => (
              <button
                key={w.hwnd}
                type="button"
                onClick={() => void desktopApi.focusWindow(w.title).then(refreshWindows)}
                className={`max-w-[165px] truncate rounded-md border px-2 py-0.5 text-[10.5px] transition ${
                  w.isForeground
                    ? "border-[#FF7545] bg-[#FFF0E8] font-medium text-[#17191D]"
                    : "border-line bg-paper-2/70 text-ink-2 hover:border-ink/40"
                }`}
                title={w.title}
              >
                {w.title}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* 目标与快捷指令 */}
      <div className="space-y-2 rounded-xl border border-line bg-paper p-2.5">
        <div className="text-[11.5px] font-semibold text-ink">桌面接管任务目标</div>
        <textarea
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
          rows={3}
          placeholder="例如：切换到剪映专业版，点击开始创作并导入刚才生成的 MP4 视频…"
          className="w-full resize-none rounded-lg border border-line bg-paper-2/50 p-2 text-[12px] text-ink outline-none focus:border-[#FF7545]"
        />
        <div className="flex flex-wrap gap-1.5">
          {[
            "切换到剪映专业版，打开新草稿并准备导入云章 MP4 成片",
            "切换到微信客户端，找到文件传输助手并把标题文案发过去",
            "截图观察当前前台窗口并告诉我下一步该点哪里",
          ].map((preset) => (
            <button
              key={preset}
              type="button"
              onClick={() => setGoal(preset)}
              className="rounded-md border border-line bg-paper-2/70 px-2 py-1 text-left text-[10.5px] text-ink-2 hover:border-[#FF7545]/50 hover:text-ink"
            >
              {preset.slice(0, 18)}…
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 pt-1">
          {running ? (
            <button
              type="button"
              onClick={() => { stopRef.current = true; }}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-rose-600 px-3.5 py-2 text-[12px] font-semibold text-white"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
              停止接管
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={!isSupported || !goal.trim()}
                onClick={() => void runDesktopLoop({ maxSteps: MAX_DESKTOP_STEPS })}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#17191D] px-3.5 py-2 text-[12px] font-semibold text-white hover:opacity-90 disabled:opacity-45"
              >
                <Sparkles className="h-3.5 w-3.5" />
                开始桌面接管
              </button>
              <button
                type="button"
                disabled={!isSupported || !goal.trim()}
                onClick={() => void runDesktopLoop({ maxSteps: 1 })}
                className="rounded-xl border border-line bg-paper-2 px-3 py-2 text-[12px] text-ink-2 hover:bg-paper-3 disabled:opacity-45"
              >
                单步
              </button>
            </>
          )}
        </div>

        {busyMsg && (
          <div className="flex items-center gap-1.5 text-[11px] text-indigo-ink">
            <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
            <span>{busyMsg}</span>
          </div>
        )}
        {errorMsg && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-700">
            {errorMsg}
          </div>
        )}
      </div>

      {/* 高危确认 / 人工接管卡片 */}
      {paused && (
        <div className="rounded-xl border-2 border-amber-500/50 bg-amber-50 p-3">
          <div className="flex items-start gap-2">
            {paused.reason === "approval" ? (
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
            ) : (
              <PauseCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
            )}
            <div className="min-w-0 flex-1">
              <div className="font-semibold text-ink">
                {paused.reason === "approval" ? "高危桌面操作 · 等待确认" : "需要人工接管"}
              </div>
              <p className="mt-1 text-[11px] text-ink-2">{paused.message}</p>
              <div className="mt-2 flex items-center gap-2">
                {paused.reason === "approval" && paused.pendingAction ? (
                  <button
                    type="button"
                    onClick={() =>
                      void runDesktopLoop({
                        maxSteps: MAX_DESKTOP_STEPS,
                        approvedAction: paused.pendingAction,
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-lg bg-[#17191D] px-3 py-1.5 text-[11px] font-medium text-white"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" /> 批准执行此步
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void runDesktopLoop({ maxSteps: MAX_DESKTOP_STEPS })}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#17191D] px-3 py-1.5 text-[11px] font-medium text-white"
                  >
                    我已完成，继续执行
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 实时桌面缩略图（带点击准星） */}
      {latestShot && (
        <div className="relative overflow-hidden rounded-xl border border-line bg-black">
          <img src={latestShot} alt="最新桌面截屏" className="block w-full object-contain" />
          {lastClick && (
            <span
              className="pointer-events-none absolute h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-[#FF5533]/85 shadow"
              style={{ left: `${lastClick.x / 10}%`, top: `${lastClick.y / 10}%` }}
              title={`上次目标坐标 (${lastClick.x}, ${lastClick.y})`}
            />
          )}
        </div>
      )}

      {/* 执行轨迹 */}
      {steps.length > 0 && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px] text-ink-3">
            <span>桌面执行轨迹（{steps.length}）</span>
            <button
              type="button"
              onClick={() => {
                setSteps([]);
                setLastClick(null);
              }}
              className="inline-flex items-center gap-1 hover:text-rose-600"
            >
              <Trash2 className="h-3 w-3" /> 清空
            </button>
          </div>
          {steps.map((st) => (
            <div key={st.id} className="rounded-lg border border-line bg-paper px-2.5 py-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-medium text-ink">#{st.stepNo} · {st.summary}</span>
                <span
                  className={`rounded px-1.5 py-0.5 text-[10px] ${
                    st.status === "done"
                      ? "bg-emerald-50 text-emerald-700"
                      : st.status === "paused"
                        ? "bg-amber-50 text-amber-700"
                        : "bg-rose-50 text-rose-700"
                  }`}
                >
                  {st.status}
                </span>
              </div>
              <div className="mt-0.5 text-[10.5px] text-ink-3">{st.detail}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
