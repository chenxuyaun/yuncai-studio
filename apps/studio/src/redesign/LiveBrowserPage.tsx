import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import {
  ArrowLeft,
  ArrowRight,
  BarChart3,
  Bookmark,
  Camera,
  CheckCircle2,
  Download,
  ExternalLink,
  FileUp,
  Film,
  Globe,
  LoaderCircle,
  Maximize2,
  Minimize2,
  PauseCircle,
  Play,
  Plus,
  RefreshCw,
  ScanSearch,
  ShieldAlert,
  Sparkles,
  Square,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { openDialog } from "../lib/api-base";
import { listEditorialDecks } from "./editorial-studio/editorial-store";
import { OpsAnalyticsDrawer } from "./ops-analytics/OpsAnalyticsDrawer";
import { extractAnalyticsFromPageOrPaste } from "./ops-analytics/ops-analytics-parser";
import type { OpsParsePreviewItem } from "./ops-analytics/ops-analytics-types";
import { TACTILE_SPRING } from "./utils/tactile-motion";
import { browserApi } from "./browser/browser-api";
import { BrowserMediaCollectorPanel } from "./browser/BrowserMediaCollectorPanel";
import { BrowserPublishQueuePanel } from "./browser/BrowserPublishQueuePanel";
import { DesktopControlPanel } from "./browser/DesktopControlPanel";
import { readPublishQueue, type PublishQueueItem } from "./browser/publish-queue";
import {
  addCustomBookmark,
  appendBrowserAgentLog,
  captureSetOfMarkScreenshot,
  deleteCustomBookmark,
  executePlannedBrowserAction,
  getAnalyticsSyncPreset,
  planNextBrowserActions,
  readBrowserBookmarks,
} from "./browser/browser-agent";
import type {
  BrowserAgentAction,
  BrowserAgentStepRecord,
  BrowserBookmark,
  BrowserDownloadInfo,
  BrowserHandoffPayload,
  BrowserPageSnapshot,
  BrowserPauseReason,
  BrowserStateSnapshot,
  GeminiSafetyAckPayload,
} from "./browser/browser-types";

const MEDIA_DOWNLOAD_EXT_RE = /\.(mp3|wav|ogg|m4a|flac|aac|mp4|mov|mkv|webm|avi|png|jpe?g|webp)$/i;

interface Props {
  active: boolean;
  /** 当外层存在 Ctrl+K 命令面板、⚡快门弹窗或全屏预览时置为 true，自动隐藏原生子 WebView 避免 HWND 遮挡弹层 */
  obscured?: boolean;
  incomingHandoff?: BrowserHandoffPayload | null;
  queueSyncNonce?: number;
  onSendSummaryToChat?: (text: string) => void;
  onImportMediaToVideoOs?: (filePath: string, fileName: string) => void;
  onBatchImportToVideoOs?: (items: Array<{ path: string; name: string }>, autoMashup: boolean) => void;
}

const DEFAULT_EMPTY_STATE: BrowserStateSnapshot = {
  available: false,
  visible: false,
  detached: false,
  activeTabId: null,
  profileDir: "",
  tabs: [],
  bounds: { x: 280, y: 112, width: 720, height: 600 },
};

const MAX_AGENT_STEPS = 12;

export function LiveBrowserPage({
  active,
  obscured = false,
  incomingHandoff,
  queueSyncNonce = 0,
  onSendSummaryToChat,
  onImportMediaToVideoOs,
  onBatchImportToVideoOs,
}: Props) {
  const [browserState, setBrowserState] = useState<BrowserStateSnapshot>(DEFAULT_EMPTY_STATE);
  const [capturedMediaDownload, setCapturedMediaDownload] = useState<BrowserDownloadInfo | null>(null);
  const [urlInput, setUrlInput] = useState("https://creator.xiaohongshu.com/publish/publish");
  const [bookmarks, setBookmarks] = useState<BrowserBookmark[]>(() => readBrowserBookmarks());
  const [rightTab, setRightTab] = useState<"agent" | "collector" | "desktop" | "queue" | "elements">("agent");
  const [queuePendingCount, setQueuePendingCount] = useState<number>(
    () => readPublishQueue().filter((i) => i.status === "queued" || i.status === "awaiting_approval").length,
  );

  // 云章作品交接与待上传素材
  const [draftTitle, setDraftTitle] = useState("");
  const [draftBody, setDraftBody] = useState("");
  const [attachedFiles, setAttachedFiles] = useState<string[]>([]);
  const [sourceLabel, setSourceLabel] = useState("");

  // 运营数据零风险读页抽屉（只读当前可见页面文字，绝不后台爬取）
  const [opsDrawerOpen, setOpsDrawerOpen] = useState(false);
  const [opsReadingPage, setOpsReadingPage] = useState(false);
  const [opsIncomingPreview, setOpsIncomingPreview] = useState<{
    items: OpsParsePreviewItem[];
    sourceUrl?: string;
    method: "deterministic" | "llm" | "none";
    rawText?: string;
  } | null>(null);
  const effectiveObscured = obscured || opsDrawerOpen;

  // AI 浏览器自主执行状态
  const [goal, setGoal] = useState("");
  const [visionMode, setVisionMode] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem("yuncai:browser-vision-mode:v1");
      return saved === null ? true : saved === "1";
    } catch {
      return true;
    }
  });
  const [showRuler, setShowRuler] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem("yuncai:browser-vision-ruler:v1");
      return saved === null ? true : saved === "1";
    } catch {
      return true;
    }
  });
  const [visionNote, setVisionNote] = useState("");
  const [running, setRunning] = useState(false);
  const [busyMsg, setBusyMsg] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [snapshot, setSnapshot] = useState<BrowserPageSnapshot | null>(null);
  const [latestShot, setLatestShot] = useState<string>("");
  const [steps, setSteps] = useState<BrowserAgentStepRecord[]>([]);
  const lastViewportRef = useRef<{ width: number; height: number } | undefined>(undefined);
  const [pausedState, setPausedState] = useState<{
    reason: BrowserPauseReason;
    message: string;
    pendingAction?: BrowserAgentAction;
    snapshot?: BrowserPageSnapshot;
  } | null>(null);

  const viewportHostRef = useRef<HTMLDivElement>(null);
  const urlInputFocusedRef = useRef(false);
  const stopFlagRef = useRef(false);
  const initializedRef = useRef(false);
  const lastHandoffNonceRef = useRef<string>("");
  const activeRef = useRef(active);
  const obscuredRef = useRef(obscured);
  activeRef.current = active;
  obscuredRef.current = obscured;

  const isDesktop = browserApi.isDesktopSupported();

  const measureHostBounds = useCallback(() => {
    const el = viewportHostRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width < 80 || rect.height < 80) return null;
    return {
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    };
  }, []);

  const syncBoundsToNative = useCallback(async () => {
    if (!isDesktop) return;
    const b = measureHostBounds();
    if (!b) return;
    try {
      const next = await browserApi.setBounds(b);
      setBrowserState(next);
    } catch {
      // ignore transient resize error
    }
  }, [isDesktop, measureHostBounds]);

  // 订阅后端浏览器实时状态事件与媒体下载捕获事件
  useEffect(() => {
    if (!isDesktop) return;
    let unlisten: (() => void) | null = null;
    let unlistenDl: (() => void) | null = null;
    let mounted = true;
    const maybeCaptureDownload = (dl?: BrowserDownloadInfo | null) => {
      if (!dl || !dl.success || !dl.path || !MEDIA_DOWNLOAD_EXT_RE.test(dl.fileName || dl.path)) {
        return;
      }
      setCapturedMediaDownload((prev) =>
        prev && prev.path === dl.path && prev.finishedAt === dl.finishedAt ? prev : dl,
      );
    };
    void browserApi
      .state()
      .then((s) => {
        if (!mounted) return;
        setBrowserState(s);
        maybeCaptureDownload(s.lastDownload);
      })
      .catch(() => {});
    void browserApi
      .listenState((s) => {
        if (!mounted) return;
        setBrowserState(s);
        maybeCaptureDownload(s.lastDownload);
        const activeTab = s.tabs.find((t) => t.id === s.activeTabId);
        if (activeTab?.url && !urlInputFocusedRef.current) {
          setUrlInput(activeTab.url);
        }
      })
      .then((fn) => {
        if (mounted) unlisten = fn;
        else fn();
      })
      .catch(() => {});
    void browserApi
      .listenDownload((dl) => {
        if (!mounted) return;
        maybeCaptureDownload(dl);
      })
      .then((fn) => {
        if (mounted) unlistenDl = fn;
        else fn();
      })
      .catch(() => {});
    return () => {
      mounted = false;
      unlisten?.();
      unlistenDl?.();
    };
  }, [isDesktop]);

  // 首次切入「浏览器」页时自动创建首个标签页（若尚未打开且没有待处理 handoff）
  useEffect(() => {
    if (!active || !isDesktop || initializedRef.current) return;
    initializedRef.current = true;
    const timer = window.setTimeout(() => {
      void browserApi
        .state()
        .then(async (st) => {
          setBrowserState(st);
          if (st.tabs.length === 0 && !incomingHandoff) {
            const b = measureHostBounds();
            const opened = await browserApi.openTab({
              url: "https://creator.xiaohongshu.com/publish/publish",
              bounds: b ?? undefined,
              show: !effectiveObscured,
            });
            setBrowserState(opened);
          }
        })
        .catch((err) => setErrorMsg(err instanceof Error ? err.message : String(err)));
    }, 120);
    return () => window.clearTimeout(timer);
  }, [active, isDesktop, incomingHandoff, measureHostBounds, effectiveObscured]);

  // 视图显隐与弹层避让：切走页面或打开 Ctrl+K / 运营复盘抽屉时立即隐藏原生子 WebView2
  useEffect(() => {
    if (!isDesktop) return;
    const shouldShow = active && !effectiveObscured && !browserState.detached;
    void browserApi
      .setVisible(shouldShow)
      .then((st) => {
        setBrowserState(st);
        if (shouldShow) {
          void syncBoundsToNative();
        }
      })
      .catch(() => {});
  }, [active, effectiveObscured, browserState.detached, isDesktop, syncBoundsToNative]);

  // 监听内嵌容器尺寸变化，实时同步原生 WebView2 位置与大小
  useEffect(() => {
    if (!active || !isDesktop || browserState.detached) return;
    const el = viewportHostRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      void syncBoundsToNative();
    });
    ro.observe(el);
    const onResize = () => {
      void syncBoundsToNative();
    };
    window.addEventListener("resize", onResize);
    void syncBoundsToNative();
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", onResize);
    };
  }, [active, isDesktop, browserState.detached, syncBoundsToNative]);

  const runAgentLoopRef = useRef<
    ((options?: {
      maxSteps?: number;
      approvedAction?: BrowserAgentAction;
      overrideGoal?: string;
    }) => Promise<void>) | null
  >(null);

  // 处理来自「对话 / 画册 / 剧集 / 作品」的一键交接
  useEffect(() => {
    if (!incomingHandoff || incomingHandoff.nonce === lastHandoffNonceRef.current) return;
    lastHandoffNonceRef.current = incomingHandoff.nonce;
    initializedRef.current = true;

    if (incomingHandoff.title !== undefined) setDraftTitle(incomingHandoff.title);
    if (incomingHandoff.body !== undefined) setDraftBody(incomingHandoff.body);
    if (incomingHandoff.files) setAttachedFiles(incomingHandoff.files.filter(Boolean));
    if (incomingHandoff.sourceLabel) setSourceLabel(incomingHandoff.sourceLabel);
    if (incomingHandoff.goal) setGoal(incomingHandoff.goal);
    if (incomingHandoff.targetUrl) setUrlInput(incomingHandoff.targetUrl);
    if (incomingHandoff.openTab) setRightTab(incomingHandoff.openTab);

    const autoRunRequested = Boolean(incomingHandoff.autoRun);
    if (isDesktop && incomingHandoff.targetUrl) {
      const targetUrl = incomingHandoff.targetUrl;
      window.setTimeout(() => {
        void (async () => {
          try {
            const st = await browserApi.state();
            const b = measureHostBounds();
            const shouldShow = activeRef.current && !obscuredRef.current;
            const curTab = st.tabs.find((t) => t.id === st.activeTabId);
            const curUrl = (curTab?.url || "").toLowerCase();
            // 自动拉取公众号数据时若当前已在公众号后台，保留 ?token= 登录态不硬跳
            const alreadyAtTarget =
              curUrl.startsWith(targetUrl.toLowerCase()) ||
              (autoRunRequested &&
                targetUrl === "https://mp.weixin.qq.com/" &&
                curUrl.includes("mp.weixin.qq.com"));
            let navigated = false;
            if (st.tabs.length === 0) {
              const opened = await browserApi.openTab({
                url: targetUrl,
                bounds: b ?? undefined,
                show: shouldShow,
              });
              setBrowserState(opened);
              navigated = true;
            } else if (!alreadyAtTarget) {
              const nav = await browserApi.navigate(targetUrl);
              setBrowserState(nav);
              navigated = true;
            }
            if (b && shouldShow) {
              await browserApi.setBounds(b);
              await browserApi.setVisible(true);
            }
            if (autoRunRequested && !stopFlagRef.current) {
              await new Promise((r) => setTimeout(r, navigated ? 2200 : 250));
              if (!stopFlagRef.current) {
                void runAgentLoopRef.current?.({
                  maxSteps: MAX_AGENT_STEPS,
                  overrideGoal: incomingHandoff.goal,
                });
              }
            }
          } catch (err) {
            setErrorMsg(err instanceof Error ? err.message : String(err));
          }
        })();
      }, 120);
    } else if (isDesktop && autoRunRequested) {
      window.setTimeout(() => {
        if (!stopFlagRef.current) {
          void runAgentLoopRef.current?.({
            maxSteps: MAX_AGENT_STEPS,
            overrideGoal: incomingHandoff.goal,
          });
        }
      }, 240);
    }
  }, [incomingHandoff, isDesktop, active, obscured, measureHostBounds]);

  const activeTab = useMemo(
    () => browserState.tabs.find((t) => t.id === browserState.activeTabId) ?? null,
    [browserState.tabs, browserState.activeTabId],
  );

  const handleOpenOrNavigate = async (targetUrl: string, newTab = false) => {
    if (!isDesktop) {
      setErrorMsg("内置浏览器依赖桌面端原生 WebView2，请在安装版桌面端使用。");
      return;
    }
    setErrorMsg("");
    try {
      const b = measureHostBounds();
      const next =
        newTab || browserState.tabs.length === 0
          ? await browserApi.openTab({ url: targetUrl, bounds: b ?? undefined, show: true })
          : await browserApi.navigate(targetUrl);
      setBrowserState(next);
      const cur = next.tabs.find((t) => t.id === next.activeTabId);
      if (cur?.url) setUrlInput(cur.url);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRefreshSnapshot = async () => {
    if (!isDesktop) return;
    setErrorMsg("");
    setBusyMsg("正在读取页面 @e1 交互元素索引…");
    try {
      const snap = await browserApi.snapshot();
      setSnapshot(snap);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      void appendBrowserAgentLog("ERROR", msg);
      setErrorMsg(msg);
    } finally {
      setBusyMsg("");
    }
  };

  const handleCaptureScreenshot = async () => {
    if (!isDesktop) return;
    setErrorMsg("");
    setBusyMsg("正在截取内置浏览器高清画面…");
    try {
      const shot = await browserApi.screenshot();
      setLatestShot(shot.dataUrl);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      void appendBrowserAgentLog("ERROR", msg);
      setErrorMsg(msg);
    } finally {
      setBusyMsg("");
    }
  };

  // 一键被动读取当前已打开页面的可见运营数据（不发任何额外平台请求、不抓 Cookie）
  const handleReadCurrentPageAnalytics = async () => {
    setErrorMsg("");
    if (!isDesktop) {
      setOpsIncomingPreview(null);
      setOpsDrawerOpen(true);
      return;
    }
    setOpsReadingPage(true);
    setBusyMsg("正在读取当前可见页面的运营指标（零额外请求）…");
    try {
      const [snap, decks] = await Promise.all([browserApi.snapshot(), listEditorialDecks()]);
      setSnapshot(snap);
      const parsed = await extractAnalyticsFromPageOrPaste({
        rawText: snap.textSummary,
        platformHint: "auto",
        source: "browser-page",
        sourceUrl: snap.url,
        decks,
        allowLlmFallback: true,
      });
      setOpsIncomingPreview({
        items: parsed.items,
        sourceUrl: snap.url,
        method: parsed.method,
        rawText: snap.textSummary,
      });
      setOpsDrawerOpen(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      void appendBrowserAgentLog("ERROR", msg);
      setErrorMsg(msg);
    } finally {
      setOpsReadingPage(false);
      setBusyMsg("");
    }
  };

  const handlePickLocalFiles = async () => {
    try {
      const picked = await openDialog({
        multiple: true,
        title: "选择要直传到网页的本地作品（图片 / 视频 / 文档）",
      });
      if (!picked) return;
      const list = Array.isArray(picked) ? picked : [picked];
      setAttachedFiles((prev) => [...new Set([...prev, ...list.map(String)])]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDirectUploadFiles = async (refId?: string) => {
    if (attachedFiles.length === 0) {
      setErrorMsg("请先挂载云章作品或选择本地文件");
      return;
    }
    setErrorMsg("");
    setBusyMsg(`正在直传 ${attachedFiles.length} 个本地文件到当前页上传框…`);
    try {
      const res = await browserApi.uploadFiles({ files: attachedFiles, refId });
      setSteps((prev) => [
        ...prev,
        {
          id: `st-${Date.now().toString(36)}`,
          stepNo: prev.length + 1,
          action: "upload_files",
          summary: `手动直传 ${res.uploadedCount} 个本地文件`,
          thought: "通过 WebView2 原生 CDP DOM.setFileInputFiles 直接注入",
          status: "done",
          detail: res.files.map((f) => f.split(/[\\/]/).pop()).join("、"),
          url: activeTab?.url || urlInput,
          createdAt: Date.now(),
        },
      ]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      void appendBrowserAgentLog("ERROR", msg);
      setErrorMsg(msg);
    } finally {
      setBusyMsg("");
    }
  };

  // 核心 AI 浏览器执行循环（支持自动多步、单步试跑、批准高危动作后继续）
  const runAgentLoop = async (options?: {
    maxSteps?: number;
    approvedAction?: BrowserAgentAction;
    overrideGoal?: string;
  }) => {
    if (!isDesktop) {
      setErrorMsg("AI 浏览器直接执行需要在云章桌面端运行。");
      return;
    }
    const effectiveGoalInput =
      options?.overrideGoal?.trim() ||
      goal.trim() ||
      (draftTitle.trim() || draftBody.trim() || attachedFiles.length > 0
        ? "将云章带入的标题、正文与本地图片填入当前已打开平台的创作/草稿区（请人工核对后再发布）"
        : "");
    if (!effectiveGoalInput) {
      setErrorMsg("请先输入想让 AI 在浏览器中执行的目标任务。");
      return;
    }
    if (options?.overrideGoal?.trim() || !goal.trim()) setGoal(effectiveGoalInput);
    stopFlagRef.current = false;
    setRunning(true);
    setErrorMsg("");
    setVisionNote("");
    setPausedState(null);

    const limit = options?.maxSteps ?? MAX_AGENT_STEPS;
    const runStartedAt = Date.now();
    let localHistory = [...steps];
    let pendingApproved = options?.approvedAction ?? null;
    let pendingSafetyAck: GeminiSafetyAckPayload | undefined = options?.approvedAction?.geminiFunctionCall
      ? {
          callName: options.approvedAction.geminiFunctionCall.name,
          callArgs: options.approvedAction.geminiFunctionCall.args,
          url: pausedState?.snapshot?.url || urlInput || "",
          acknowledged: true,
        }
      : undefined;

    try {
      // 确保至少有一个激活标签页，并同步当前实际激活页
      const st0 = await browserApi.state();
      setBrowserState(st0);
      if (st0.tabs.length === 0) {
        const b = measureHostBounds();
        const opened = await browserApi.openTab({
          url: urlInput || "https://www.bing.com/",
          bounds: b ?? undefined,
          show: true,
        });
        setBrowserState(opened);
        await new Promise((r) => setTimeout(r, 1400));
      }

      for (let i = 0; i < limit; i++) {
        if (stopFlagRef.current) break;

        setBusyMsg(`第 ${localHistory.length + 1} 步：正在感知当前页面元素…`);
        const snap = await browserApi.snapshot();
        setSnapshot(snap);
        if (snap.url) setUrlInput(snap.url);

        let plannedActions: BrowserAgentAction[];
        let approved = false;
        let stepViewport: { width: number; height: number } | undefined = lastViewportRef.current;
        if (pendingApproved) {
          plannedActions = [pendingApproved];
          approved = true;
          pendingApproved = null;
        } else {
          // 若未批准先检查人机验证，避免无谓消耗模型
          if (snap.hasCaptchaOrVerify) {
            setPausedState({
              reason: "captcha_or_verify",
              message: "检测到人机验证 / 验证码，已自动暂停。请在左侧内置浏览器中亲自完成验证后点击「我已完成，继续执行」。",
              snapshot: snap,
            });
            break;
          }
          let somDataUrl: string | undefined;
          if (visionMode) {
            setBusyMsg(`第 ${localHistory.length + 1} 步：正在采集 Set-of-Mark${showRuler ? " + 10×10 标尺" : ""}视觉截屏…`);
            try {
              const som = await captureSetOfMarkScreenshot(snap, undefined, { showRuler });
              somDataUrl = som.dataUrl;
              stepViewport = som.viewport;
              lastViewportRef.current = som.viewport;
              setLatestShot(som.dataUrl);
            } catch {
              // 视觉截屏失败时回落纯 DOM 规划
            }
          }
          setBusyMsg(`第 ${localHistory.length + 1} 步：AI 正在规划下一步网页动作${somDataUrl ? "（视觉 + DOM）" : ""}…`);
          const latestState = await browserApi.state().catch(() => null);
          if (latestState) setBrowserState(latestState);
          const nextSafetyAck = pendingSafetyAck;
          pendingSafetyAck = undefined;
          plannedActions = await planNextBrowserActions({
            goal: effectiveGoalInput,
            snapshot: snap,
            attachedFiles,
            draftTitle: draftTitle.trim() || undefined,
            draftBody: draftBody.trim() || undefined,
            history: localHistory,
            lastDownload: latestState?.lastDownload ?? null,
            runStartedAt,
            visionMode: Boolean(somDataUrl),
            screenshotDataUrl: somDataUrl,
            safetyAck: nextSafetyAck,
            onVisionFallback: (note) => setVisionNote(note),
          });
        }

        let lastExecutedAction: BrowserAgentAction | null = null;
        let shouldBreakOuter = false;
        for (let k = 0; k < plannedActions.length; k++) {
          if (stopFlagRef.current) {
            shouldBreakOuter = true;
            break;
          }
          let action = plannedActions[k];
          // 若模型规划 upload_files 时未回传 files，自动补全当前挂载的本地素材
          if (action.action === "upload_files" && (!action.files || action.files.length === 0) && attachedFiles.length > 0) {
            action = { ...action, files: [...attachedFiles] };
          }

          setBusyMsg(
            plannedActions.length > 1
              ? `第 ${localHistory.length + 1} 步（连招 ${k + 1}/${plannedActions.length}）：${action.summary}`
              : `第 ${localHistory.length + 1} 步：${action.summary}`,
          );
          const outcome = await executePlannedBrowserAction({
            action,
            snapshot: snap,
            approved,
            viewport: stepViewport,
          });
          lastExecutedAction = action;
          void appendBrowserAgentLog(
            "STEP",
            `#${localHistory.length + 1} [${action.action}] ${action.summary} -> ${outcome.status}: ${outcome.detail}`,
          );

          let shotUrl: string | undefined;
          const isTerminalOrLastInBatch =
            outcome.status !== "executed" || k === plannedActions.length - 1;
          if (isTerminalOrLastInBatch) {
            try {
              const shot = await browserApi.screenshot(undefined, 68);
              shotUrl = shot.dataUrl;
              setLatestShot(shot.dataUrl);
            } catch {
              // 截图失败不阻断步骤记录
            }
          }

          const record: BrowserAgentStepRecord = {
            id: `step-${Date.now().toString(36)}-${i}-${k}`,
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
            url: snap.url,
            screenshotUrl: shotUrl,
            createdAt: Date.now(),
          };
          localHistory = [...localHistory, record];
          setSteps(localHistory);

          if (outcome.status === "done") {
            shouldBreakOuter = true;
            break;
          }
          if (outcome.status === "paused") {
            setPausedState({
              reason: outcome.pauseReason ?? "approval",
              message: outcome.pauseMessage || outcome.detail,
              pendingAction: outcome.pendingAction,
              snapshot: snap,
            });
            shouldBreakOuter = true;
            break;
          }
          if (outcome.status === "failed") {
            setErrorMsg(outcome.detail);
            shouldBreakOuter = true;
            break;
          }

          if (k + 1 < plannedActions.length) {
            if (
              action.action === "navigate" ||
              action.action === "go_back" ||
              action.action === "upload_files"
            ) {
              break;
            }
            const curState = await browserApi.state().catch(() => null);
            const curTab = curState?.tabs.find((t) => t.id === curState.activeTabId);
            if (curTab?.url && curTab.url.split("#")[0] !== snap.url.split("#")[0]) {
              break;
            }
            await new Promise((r) => setTimeout(r, 220));
          }
        }

        if (shouldBreakOuter || !lastExecutedAction) {
          break;
        }

        // 等页面 DOM / 上传 / 导出下载与路由稳定后再进入下一轮观察
        const clickedExport =
          lastExecutedAction.action === "click" &&
          /(导出|下载|export|download)/i.test(
            `${lastExecutedAction.summary} ${snap.elements.find((e) => e.refId === lastExecutedAction.refId)?.label ?? ""}`,
          );
        const settleMs =
          lastExecutedAction.action === "upload_files"
            ? 3500
            : clickedExport
              ? 3000
              : lastExecutedAction.action === "navigate" || lastExecutedAction.action === "go_back"
                ? 1800
                : lastExecutedAction.action === "extract_ops_analytics" || lastExecutedAction.action === "import_downloaded_sheet"
                  ? 1200
                  : 1100;
        await new Promise((r) => setTimeout(r, settleMs));
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      void appendBrowserAgentLog("ERROR", msg);
      setErrorMsg(msg);
    } finally {
      setRunning(false);
      setBusyMsg("");
    }
  };
  runAgentLoopRef.current = runAgentLoop;

  const handleOneClickAnalyticsSync = async (platform: "xhs" | "wechat") => {
    if (!isDesktop) {
      setErrorMsg("AI 自动同步运营数据需要在云章桌面端运行。");
      return;
    }
    const preset = getAnalyticsSyncPreset(platform);
    setGoal(preset.goal);
    setSourceLabel(preset.sourceLabel);
    setRightTab("agent");
    setErrorMsg("");

    try {
      const st = await browserApi.state();
      const b = measureHostBounds();
      const shouldShow = activeRef.current && !obscuredRef.current;
      const curTab = st.tabs.find((t) => t.id === st.activeTabId);
      const curUrl = (curTab?.url || "").toLowerCase();
      const alreadyOnTarget =
        platform === "wechat"
          ? curUrl.includes("mp.weixin.qq.com")
          : curUrl.includes("creator.xiaohongshu.com/statistics/data-analysis");

      let navigated = false;
      if (st.tabs.length === 0) {
        const opened = await browserApi.openTab({
          url: preset.targetUrl,
          bounds: b ?? undefined,
          show: shouldShow,
        });
        setBrowserState(opened);
        setUrlInput(preset.targetUrl);
        navigated = true;
      } else if (!alreadyOnTarget) {
        const nav = await browserApi.navigate(preset.targetUrl);
        setBrowserState(nav);
        setUrlInput(preset.targetUrl);
        navigated = true;
      }
      if (b && shouldShow) {
        await browserApi.setBounds(b);
        await browserApi.setVisible(true);
      }
      await new Promise((r) => setTimeout(r, navigated ? 2200 : 120));
      await runAgentLoopRef.current?.({
        maxSteps: MAX_AGENT_STEPS,
        overrideGoal: preset.goal,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-paper">
      {/* 顶栏：多标签 + 导航控制 + 独立弹出开关 */}
      <header className="shrink-0 border-b border-line bg-paper-2/85 px-4 pt-2.5 pb-2">
        {/* 多标签栏 */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1.5">
          <span className="mr-1.5 inline-flex shrink-0 items-center gap-1.5 text-[14px] font-bold text-[#17191D]">
            <span className="text-[16px] font-black leading-none text-[#FF7545]" aria-hidden="true">/</span>
            <span>平台发布</span>
          </span>

          {browserState.tabs.map((tab) => {
            const isCur = tab.id === browserState.activeTabId;
            return (
              <div
                key={tab.id}
                onClick={() => void browserApi.selectTab(tab.id).then(setBrowserState)}
                className={`group flex max-w-[200px] shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12px] transition ${
                  isCur
                    ? "border-cinnabar/45 bg-paper text-ink font-medium shadow-2xs"
                    : "border-line bg-paper-2/60 text-ink-2 hover:bg-paper"
                }`}
              >
                {tab.loading && <LoaderCircle className="h-3 w-3 shrink-0 animate-spin text-cinnabar" />}
                <span className="truncate">{tab.title || tab.url}</span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void browserApi.closeTab(tab.id).then(setBrowserState);
                  }}
                  className="ml-0.5 rounded p-0.5 text-ink-3 hover:bg-paper-3 hover:text-cinnabar"
                  title="关闭标签页"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}

          <button
            type="button"
            onClick={() => void handleOpenOrNavigate("https://www.bing.com/", true)}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-line bg-paper text-ink-2 hover:bg-paper-3"
            title="新建标签页"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>

          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleRefreshSnapshot()}
              className="inline-flex items-center gap-1 rounded-lg border border-line bg-paper px-2.5 py-1 text-[11.5px] text-ink-2 hover:bg-paper-3"
              title="抓取页面 @e1..@eN 可交互元素索引"
            >
              <ScanSearch className="h-3.5 w-3.5" />
              元素快照
            </button>
            <button
              type="button"
              onClick={() => void handleCaptureScreenshot()}
              className="inline-flex items-center gap-1 rounded-lg border border-line bg-paper px-2.5 py-1 text-[11.5px] text-ink-2 hover:bg-paper-3"
              title="通过 WebView2 原生 CDP 截取当前页面"
            >
              <Camera className="h-3.5 w-3.5" />
              截屏
            </button>
            <button
              type="button"
              disabled={!isDesktop || browserState.tabs.length === 0}
              onClick={() => {
                setErrorMsg("");
                void browserApi
                  .toggleDetach()
                  .then(setBrowserState)
                  .catch((err) => setErrorMsg(err instanceof Error ? err.message : String(err)));
              }}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition disabled:opacity-45 ${
                browserState.detached
                  ? "bg-cinnabar text-paper"
                  : "bg-ink text-paper hover:bg-ink/90"
              }`}
              title="无缝在主窗口内嵌与独立大窗口之间切换，登录态和表单不丢失"
            >
              {browserState.detached ? (
                <>
                  <Minimize2 className="h-3.5 w-3.5" />
                  收回主窗口
                </>
              ) : (
                <>
                  <Maximize2 className="h-3.5 w-3.5" />
                  弹出独立窗
                </>
              )}
            </button>
          </div>
        </div>

        {/* 地址栏 + 常用平台书签 */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void browserApi.historyAction("back")}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-line bg-paper text-ink-2 hover:bg-paper-3"
            title="后退"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void browserApi.historyAction("forward")}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-line bg-paper text-ink-2 hover:bg-paper-3"
            title="前进"
          >
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void browserApi.historyAction("reload")}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-line bg-paper text-ink-2 hover:bg-paper-3"
            title="刷新"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>

          <form
            className="flex flex-1 items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              void handleOpenOrNavigate(urlInput, false);
            }}
          >
            <input
              value={urlInput}
              onFocus={() => {
                urlInputFocusedRef.current = true;
              }}
              onBlur={() => {
                urlInputFocusedRef.current = false;
              }}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="输入网址（如 creator.xiaohongshu.com）或关键词直接搜索…"
              className="tactile-input h-8 flex-1 rounded-[10px] border border-line bg-paper px-3 font-mono text-[12px] text-ink"
            />
            <button
              type="submit"
              className="tactile-press h-8 rounded-[10px] bg-ink px-3 text-[12px] font-medium text-paper hover:bg-ink/90"
            >
              前往
            </button>
          </form>

          <button
            type="button"
            onClick={() => {
              const title = activeTab?.title || urlInput;
              if (urlInput.trim()) {
                setBookmarks(addCustomBookmark(title.slice(0, 16), urlInput.trim()));
              }
            }}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-line bg-paper text-ink-2 hover:text-cinnabar"
            title="收藏当前网址到书签栏"
          >
            <Star className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              const target = (activeTab?.url || urlInput || "https://creator.xiaohongshu.com/publish/publish").trim();
              if (!target) return;
              if (isDesktop) {
                void browserApi
                  .openExternal(target)
                  .catch((err) => setErrorMsg(err instanceof Error ? err.message : String(err)));
              } else {
                window.open(target, "_blank", "noopener,noreferrer");
              }
            }}
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-line bg-paper px-2.5 text-[11.5px] font-medium text-ink-2 hover:border-cinnabar/45 hover:text-ink"
            title="用系统默认浏览器打开当前页（代理/证书异常或需要插件时一键切出）"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            <span>系统浏览器</span>
          </button>
          <button
            type="button"
            disabled={opsReadingPage}
            onClick={() => void handleReadCurrentPageAnalytics()}
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-[#FF7545]/45 bg-[#FFF6F2] px-2.5 text-[11.5px] font-medium text-[#C84A1E] transition hover:bg-[#FFECE4] disabled:opacity-50"
            title="打开公众号「内容分析」或小红书「笔记分析」页面后点击：只读当前可见页面，0 封号风险"
          >
            {opsReadingPage ? (
              <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <BarChart3 className="h-3.5 w-3.5" />
            )}
            <span>读取当前页数据</span>
          </button>
        </div>

        {/* 快捷创作/发版平台书签栏 */}
        <div className="mt-2 flex items-center gap-1.5 overflow-x-auto pb-0.5">
          <Bookmark className="h-3.5 w-3.5 shrink-0 text-ink-3" />
          {bookmarks.map((bm) => (
            <div
              key={bm.id}
              className="group inline-flex shrink-0 items-center gap-1 rounded-full border border-line bg-paper/90 px-2.5 py-0.5 text-[11.5px] text-ink-2 transition hover:border-cinnabar/45 hover:text-ink"
            >
              <button
                type="button"
                onClick={() => void handleOpenOrNavigate(bm.url, false)}
                title={`${bm.category} · ${bm.url}`}
              >
                {bm.name}
              </button>
              {!bm.builtin && (
                <button
                  type="button"
                  onClick={() => setBookmarks(deleteCustomBookmark(bm.id))}
                  className="text-ink-3 opacity-0 hover:text-cinnabar group-hover:opacity-100"
                  title="移除自定义书签"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          ))}
        </div>
        {/* 媒体下载完成快捷入轨条（放于 header 内避免被原生 WebView2 HWND 遮挡） */}
        {capturedMediaDownload && onImportMediaToVideoOs && (
          <div className="mt-2 flex items-center justify-between gap-2 rounded-xl border border-[#FF7545]/35 bg-[#FFF6F2] px-3 py-1.5 text-[12px]">
            <div className="flex min-w-0 items-center gap-2">
              <Download className="h-3.5 w-3.5 shrink-0 text-[#FF7545]" />
              <span className="truncate font-medium text-ink">
                已捕获下载「{capturedMediaDownload.fileName}」
              </span>
              <span className="hidden truncate text-[11px] text-ink-3 sm:inline">
                （自动落盘云章下载目录，可直接导入 A2 配乐或 V1 剪辑）
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  const dl = capturedMediaDownload;
                  setCapturedMediaDownload(null);
                  onImportMediaToVideoOs(dl.path, dl.fileName);
                }}
                className="tactile-press inline-flex items-center gap-1 rounded-lg bg-[#FF7545] px-2.5 py-1 text-[11.5px] font-semibold text-white"
              >
                <Film className="h-3.5 w-3.5" />
                一键导入视频剪辑
              </button>
              <button
                type="button"
                onClick={() => setCapturedMediaDownload(null)}
                className="rounded-lg p-1 text-ink-3 hover:text-ink"
                title="关闭提示"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </header>

      {/* 主体：左侧原生内嵌 WebView2 容器 + 右侧 AI 执行与作品直传控制台 */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* 左侧：原生内嵌 WebView2 宿主区域 */}
        <div className="relative flex min-w-0 flex-1 flex-col bg-paper-2/45">
          <div
            ref={viewportHostRef}
            className="relative flex flex-1 items-center justify-center overflow-hidden"
          >
            {!isDesktop ? (
              <div className="max-w-md rounded-2xl border border-line bg-paper p-6 text-center shadow-xs">
                <Globe className="mx-auto h-9 w-9 text-cinnabar" />
                <h3 className="mt-3 text-[15px] font-semibold text-ink">
                  原生内置浏览器仅在云章桌面端运行
                </h3>
                <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-2">
                  安装版桌面端使用 Windows Evergreen WebView2 与进程内原生 CDP，免装 Chrome/Playwright，登录态独立持久化在本地数据目录。
                </p>
              </div>
            ) : browserState.detached ? (
              <div className="flex max-w-lg flex-col items-center gap-3 rounded-2xl border border-line bg-paper p-6 text-center shadow-xs">
                <ExternalLink className="h-8 w-8 text-indigo-ink" />
                <div className="text-[14.5px] font-semibold text-ink">
                  内置浏览器已弹出为独立窗口
                </div>
                <p className="text-[12px] text-ink-2">
                  右侧 AI 执行器与素材直传依然实时控制该独立窗口；直接关闭独立窗或点下方按钮可无缝收回主窗口。
                </p>
                {latestShot && (
                  <img
                    src={latestShot}
                    alt="独立窗口最新截屏"
                    className="max-h-[240px] rounded-xl border border-line object-contain"
                  />
                )}
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg("");
                    void browserApi
                      .toggleDetach(false)
                      .then(setBrowserState)
                      .catch((err) => setErrorMsg(err instanceof Error ? err.message : String(err)));
                  }}
                  className="rounded-xl bg-ink px-4 py-2 text-[12.5px] font-medium text-paper"
                >
                  收回主窗口内嵌
                </button>
              </div>
            ) : browserState.tabs.length === 0 ? (
              <div className="max-w-md rounded-2xl border border-line bg-paper p-6 text-center">
                <Globe className="mx-auto h-8 w-8 text-cinnabar" />
                <div className="mt-2 text-[14px] font-semibold text-ink">点击上方书签或输入网址即可打开</div>
                <p className="mt-1 text-[12px] text-ink-3">
                  登录态持久化保存，一次扫码登录即可长期供云章 AI 直接执行。
                </p>
                <button
                  type="button"
                  onClick={() => void handleOpenOrNavigate("https://creator.xiaohongshu.com/publish/publish", true)}
                  className="mt-3 rounded-xl bg-[#17191D] px-4 py-2 text-[12.5px] font-medium text-white hover:opacity-90"
                >
                  立即打开小红书创作平台
                </button>
              </div>
            ) : (
              <div className="pointer-events-none text-[12px] text-ink-3">
                {effectiveObscured ? "弹窗显示中，内置浏览器已自动避让层级…" : "正在加载内置浏览器视图…"}
              </div>
            )}
          </div>

          <div className="flex shrink-0 items-center justify-between border-t border-line bg-paper-2/75 px-3 py-1 text-[10.5px] text-ink-3">
            <span>
              持久登录态目录：<span className="mono text-ink-2">{browserState.profileDir || "%LOCALAPPDATA%\\云章\\browser-profile"}</span>
            </span>
            <span className="mono">WebView2 原生进程内 CDP · 零暴露端口</span>
          </div>
        </div>

        {/* 右侧：AI 网页执行器 + 发版排期队列 + 元素索引（共享 layoutId 滑块） */}
        <aside className="flex w-[370px] shrink-0 flex-col border-l border-line bg-paper">
          <div className="flex flex-wrap items-center gap-1 border-b border-line px-2.5 py-2">
            {(
              [
                { id: "agent", label: "AI 执行台", accent: false },
                {
                  id: "collector",
                  label: "素材拾取",
                  accent: false,
                  title: "自动嗅探当前网页视频/配乐与已下载目录，视觉卡片试听并批量入轨",
                },
                {
                  id: "desktop",
                  label: "桌面接管",
                  accent: true,
                  title: "Windows 全桌面 Computer-Use（跨软件操作剪映/微信等）",
                },
                { id: "queue", label: `排期 (${queuePendingCount})`, accent: false },
                {
                  id: "elements",
                  label: `元素 (${snapshot?.elements.length ?? 0}${
                    (snapshot?.axCount ?? 0) > 0 ? `·AX+${snapshot?.axCount}` : ""
                  })`,
                  accent: false,
                },
              ] as const
            ).map((item) => {
              const activeTab = rightTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  title={"title" in item ? item.title : undefined}
                  onClick={() => {
                    setRightTab(item.id);
                    if (item.id === "elements" && !snapshot) {
                      void handleRefreshSnapshot();
                    }
                  }}
                  className={`tactile-press relative rounded-[9px] px-2 py-1 text-[11px] font-medium ${
                    activeTab ? "text-white" : "text-ink-2 hover:bg-paper-2"
                  }`}
                >
                  {activeTab && (
                    <motion.span
                      layoutId="browser-right-tab"
                      transition={TACTILE_SPRING}
                      aria-hidden="true"
                      className={`pointer-events-none absolute inset-0 rounded-[9px] shadow-xs ${
                        item.accent ? "bg-[#FF7545]" : "bg-[#17191D]"
                      }`}
                    />
                  )}
                  <span className="tabular-nums-strict relative z-10">{item.label}</span>
                </button>
              );
            })}
            {rightTab === "agent" && steps.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setSteps([]);
                  setPausedState(null);
                }}
                className="tactile-press ml-auto text-[11px] text-ink-3 hover:text-cinnabar"
              >
                清空
              </button>
            )}
          </div>

          {rightTab === "agent" ? (
            <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-3.5">
              {/* 1. 云章作品/素材直传卡 */}
              <section className="rounded-xl border border-line bg-paper-2/55 p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[12.5px] font-semibold text-ink">
                    待发布素材与稿件 {sourceLabel ? `· ${sourceLabel}` : ""}
                  </div>
                  <button
                    type="button"
                    onClick={() => void handlePickLocalFiles()}
                    className="inline-flex items-center gap-1 rounded-lg border border-line bg-paper px-2 py-1 text-[11px] text-ink-2 hover:bg-paper-3"
                  >
                    <FileUp className="h-3 w-3" />
                    选本地文件
                  </button>
                </div>

                <div className="mt-2 space-y-1.5">
                  <input
                    value={draftTitle}
                    onChange={(e) => setDraftTitle(e.target.value)}
                    placeholder="待填标题（可选，画册/剧集送入时自动填充）"
                    className="tactile-input w-full rounded-[10px] border border-line bg-paper px-2.5 py-1.5 text-[12px]"
                  />
                  <textarea
                    rows={2}
                    value={draftBody}
                    onChange={(e) => setDraftBody(e.target.value)}
                    placeholder="待填正文 / 简介 / 标签（可选）"
                    className="tactile-input w-full rounded-[10px] border border-line bg-paper px-2.5 py-1.5 text-[12px]"
                  />
                </div>

                {attachedFiles.length > 0 && (
                  <div className="mt-2 space-y-1">
                    {attachedFiles.map((f) => (
                      <div
                        key={f}
                        className="flex items-center justify-between gap-1.5 rounded-lg border border-line bg-paper px-2 py-1 text-[11px]"
                      >
                        <span className="mono truncate text-ink-2" title={f}>
                          {f.split(/[\\/]/).pop()}
                        </span>
                        <button
                          type="button"
                          onClick={() => setAttachedFiles((prev) => prev.filter((x) => x !== f))}
                          className="text-ink-3 hover:text-cinnabar"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                    <button
                      type="button"
                      disabled={!isDesktop}
                      onClick={() => void handleDirectUploadFiles()}
                      className="mt-1 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-jade px-3 py-1.5 text-[11.5px] font-medium text-paper hover:bg-jade/90 disabled:opacity-45"
                    >
                      <FileUp className="h-3.5 w-3.5" />
                      一键直传到当前页上传框（免系统弹窗）
                    </button>
                  </div>
                )}
              </section>

              {/* 2. AI 执行目标与快捷预设 */}
              <section className="space-y-2">
                <label className="text-[12.5px] font-semibold text-ink">AI 网页执行目标</label>
                <textarea
                  rows={3}
                  value={goal}
                  onChange={(e) => setGoal(e.target.value)}
                  placeholder="例如：帮我把挂载的封面图上传到当前发布页，填入标题和正文，到「发布」按钮前停下让我确认…"
                  className="tactile-input w-full rounded-[12px] border border-line bg-paper-2/45 p-2.5 text-[12.5px] leading-relaxed"
                />
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    disabled={!isDesktop || running}
                    onClick={() => void handleOneClickAnalyticsSync("xhs")}
                    className="tactile-press inline-flex items-center gap-1 rounded-full border border-[#FF7545]/35 bg-[#FF7545]/10 px-2.5 py-0.5 text-[11px] font-medium text-[#C84A20] hover:bg-[#FF7545]/15 disabled:opacity-45"
                  >
                    <Sparkles className="h-3 w-3" />
                    AI 一键同步小红书数据
                  </button>
                  <button
                    type="button"
                    disabled={!isDesktop || running}
                    onClick={() => void handleOneClickAnalyticsSync("wechat")}
                    className="tactile-press inline-flex items-center gap-1 rounded-full border border-emerald-600/30 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 hover:bg-emerald-100/70 disabled:opacity-45"
                  >
                    <Sparkles className="h-3 w-3" />
                    AI 一键同步公众号数据
                  </button>
                  {[
                    "若在上传视频先切到上传图文，上传全部素材并填好标题正文，到发布按钮前停下让我确认",
                    "把已挂载素材上传并填好标题正文草稿，发布前停下确认",
                    "提取当前页面正文要点并整理摘要",
                  ].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setGoal(preset)}
                      className="rounded-full border border-line bg-paper-2/70 px-2.5 py-0.5 text-[11px] text-ink-2 hover:bg-paper-3"
                    >
                      {preset.slice(0, 18)}…
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line/80 bg-paper-2/60 px-2.5 py-1.5 text-[11px]">
                  <label className="flex cursor-pointer items-center gap-2 text-ink-2">
                    <input
                      type="checkbox"
                      checked={visionMode}
                      onChange={(e) => {
                        const next = e.target.checked;
                        setVisionMode(next);
                        setVisionNote("");
                        try {
                          localStorage.setItem("yuncai:browser-vision-mode:v1", next ? "1" : "0");
                        } catch {
                          // ignore storage errors
                        }
                      }}
                      className="h-3.5 w-3.5 accent-[#FF7545]"
                    />
                    <span className="font-medium text-ink">视觉看图增强（SoM + 坐标动作）</span>
                  </label>
                  {visionMode ? (
                    <label className="flex cursor-pointer items-center gap-1.5 text-[10.5px] text-ink-2">
                      <input
                        type="checkbox"
                        checked={showRuler}
                        onChange={(e) => {
                          const next = e.target.checked;
                          setShowRuler(next);
                          try {
                            localStorage.setItem("yuncai:browser-vision-ruler:v1", next ? "1" : "0");
                          } catch {
                            // ignore storage errors
                          }
                        }}
                        className="h-3 w-3 accent-[#FF7545]"
                      />
                      <span>10×10 标尺</span>
                    </label>
                  ) : (
                    <span className="text-[10px] text-ink-3">需视觉模型，纯文本自动回落</span>
                  )}
                </div>

                {visionNote && (
                  <div className="rounded-lg border border-amber-300/60 bg-amber-50/80 px-2.5 py-1.5 text-[11px] text-amber-800">
                    {visionNote}
                  </div>
                )}

                <div className="flex items-center gap-2 pt-1">
                  {running ? (
                    <button
                      type="button"
                      onClick={() => {
                        stopFlagRef.current = true;
                      }}
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-cinnabar px-3.5 py-2 text-[12.5px] font-semibold text-paper"
                    >
                      <Square className="h-3.5 w-3.5 fill-current" />
                      停止执行
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={!isDesktop || !goal.trim()}
                        onClick={() => void runAgentLoop({ maxSteps: MAX_AGENT_STEPS })}
                        className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-cinnabar px-3.5 py-2 text-[12.5px] font-semibold text-paper hover:bg-cinnabar/90 disabled:opacity-45"
                      >
                        <Sparkles className="h-3.5 w-3.5" />
                        开始 AI 执行
                      </button>
                      <button
                        type="button"
                        disabled={!isDesktop || !goal.trim()}
                        onClick={() => void runAgentLoop({ maxSteps: 1 })}
                        className="rounded-xl border border-line bg-paper-2 px-3 py-2 text-[12px] text-ink-2 hover:bg-paper-3 disabled:opacity-45"
                        title="只规划并执行 1 步，方便观察"
                      >
                        单步
                      </button>
                    </>
                  )}
                </div>

                {busyMsg && (
                  <div className="flex items-center gap-1.5 text-[11.5px] text-indigo-ink">
                    <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                    <span>{busyMsg}</span>
                  </div>
                )}
                {errorMsg && (
                  <div className="rounded-lg border border-cinnabar/40 bg-cinnabar/10 px-2.5 py-1.5 text-[11.5px] text-cinnabar">
                    {errorMsg}
                  </div>
                )}
              </section>

              {/* 3. 安全门禁 / 人工确认 / 验证码接管卡片 */}
              {pausedState && (
                <section className="rounded-xl border-2 border-amber-600/45 bg-amber-500/10 p-3">
                  <div className="flex items-start gap-2">
                    {pausedState.reason === "approval" ? (
                      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-cinnabar" />
                    ) : (
                      <PauseCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-800" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="text-[12.5px] font-semibold text-ink">
                        {pausedState.reason === "approval"
                          ? "高危外发操作 · 等待你的确认"
                          : pausedState.reason === "captcha_or_verify"
                            ? "检测到人机验证 · 请在左侧亲自完成"
                            : "需要人工登录或接管"}
                      </div>
                      <p className="mt-1 text-[11.5px] leading-relaxed text-ink-2">
                        {pausedState.message}
                      </p>
                      {pausedState.pendingAction?.safetyDecision &&
                        pausedState.pendingAction.safetyDecision.decision !== "regular" &&
                        pausedState.pendingAction.safetyDecision.decision !== "allowed" && (
                          <div className="mt-1.5 rounded-md border border-amber-500/35 bg-paper/75 px-2 py-1 text-[11px] text-amber-900">
                            <span className="font-semibold">
                              模型安全决策 ({pausedState.pendingAction.safetyDecision.decision})：
                            </span>
                            {pausedState.pendingAction.safetyDecision.explanation ||
                              "触发模型内置安全确认策略"}
                          </div>
                        )}
                      <div className="mt-2.5 flex items-center gap-2">
                        {pausedState.reason === "approval" && pausedState.pendingAction ? (
                          <button
                            type="button"
                            onClick={() =>
                              void runAgentLoop({
                                maxSteps: MAX_AGENT_STEPS,
                                approvedAction: pausedState.pendingAction,
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-lg bg-cinnabar px-3 py-1.5 text-[11.5px] font-semibold text-paper"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            批准执行此步
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void runAgentLoop({ maxSteps: MAX_AGENT_STEPS })}
                            className="inline-flex items-center gap-1 rounded-lg bg-ink px-3 py-1.5 text-[11.5px] font-medium text-paper"
                          >
                            <Play className="h-3.5 w-3.5 fill-current" />
                            我已完成，继续执行
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setPausedState(null)}
                          className="rounded-lg border border-line bg-paper px-2.5 py-1.5 text-[11.5px] text-ink-2"
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  </div>
                </section>
              )}

              {/* 4. 最新截屏取证与步骤日志 */}
              {latestShot && (
                <div className="overflow-hidden rounded-xl border border-line bg-paper-2/50">
                  <div className="flex items-center justify-between border-b border-line px-2.5 py-1 text-[11px] text-ink-3">
                    <span>最新页面截屏取证</span>
                    {onSendSummaryToChat && snapshot && (
                      <button
                        type="button"
                        onClick={() =>
                          onSendSummaryToChat(
                            `内置浏览器当前页「${snapshot.title}」（${snapshot.url}）内容摘录：\n${snapshot.textSummary.slice(0, 1000)}`,
                          )
                        }
                        className="text-indigo-ink hover:underline"
                      >
                        送回「对话」→
                      </button>
                    )}
                  </div>
                  <img src={latestShot} alt="内置浏览器截屏" className="max-h-[140px] w-full object-contain" />
                </div>
              )}

              {steps.length > 0 && (
                <div className="space-y-2">
                  <div className="text-[11.5px] font-medium text-ink-3">执行轨迹 ({steps.length})</div>
                  {steps.map((st) => (
                    <div
                      key={st.id}
                      className="rounded-xl border border-line bg-paper-2/45 p-2.5 text-[11.5px]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-ink">
                          #{st.stepNo} · {st.summary}
                        </span>
                        <span
                          className={`mono rounded px-1.5 py-0.5 text-[10px] ${
                            st.status === "done"
                              ? "bg-jade/12 text-jade"
                              : st.status === "paused"
                                ? "bg-amber-500/15 text-amber-900"
                                : "bg-cinnabar/12 text-cinnabar"
                          }`}
                        >
                          {st.status}
                        </span>
                      </div>
                      <div className="mt-1 text-ink-2">{st.detail}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : rightTab === "collector" ? (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <BrowserMediaCollectorPanel
                isDesktop={isDesktop}
                currentPageUrl={activeTab?.url || urlInput}
                lastDownload={capturedMediaDownload ?? browserState.lastDownload ?? null}
                onBatchImportToVideoOs={(items, autoMashup) => {
                  if (onBatchImportToVideoOs) {
                    onBatchImportToVideoOs(items, autoMashup);
                  } else if (items[0]) {
                    onImportMediaToVideoOs?.(items[0].path, items[0].name);
                  }
                }}
              />
            </div>
          ) : rightTab === "desktop" ? (
            <div className="flex-1 overflow-y-auto">
              <DesktopControlPanel
                attachedFiles={attachedFiles}
                draftTitle={draftTitle}
                draftBody={draftBody}
              />
            </div>
          ) : rightTab === "queue" ? (
            <div className="flex-1 overflow-y-auto p-3.5">
              <BrowserPublishQueuePanel
                isDesktop={isDesktop}
                currentDraft={{
                  title: draftTitle,
                  body: draftBody,
                  files: attachedFiles,
                  sourceLabel: sourceLabel || undefined,
                }}
                queueSyncNonce={queueSyncNonce}
                onQueueCountChange={setQueuePendingCount}
                onLoadIntoAgent={(item: PublishQueueItem) => {
                  setDraftTitle(item.title);
                  setDraftBody(item.body);
                  setAttachedFiles(item.files);
                  setSourceLabel(item.sourceLabel || "排期队列");
                  setUrlInput(item.targetUrl);
                  setGoal(
                    item.mode === "draft"
                      ? `若当前在上传视频先点击上传图文，上传素材并填入标题与正文，最后点击「暂存离开」存入草稿箱`
                      : `若当前在上传视频先点击上传图文，上传素材并填入标题与正文，最后点击发布按钮（发布前弹出人工确认卡）`,
                  );
                  setRightTab("agent");
                  if (isDesktop && item.targetUrl) {
                    void handleOpenOrNavigate(item.targetUrl, false);
                  }
                }}
                onSnapshotUpdated={setSnapshot}
                onScreenshotUpdated={setLatestShot}
              />
            </div>
          ) : (
            /* 元素索引透视面板（@e1..@eN 可直接手动点/直传） */
            <div className="flex flex-1 flex-col overflow-hidden">
              <div className="flex items-center justify-between border-b border-line px-3.5 py-2 text-[11.5px] text-ink-3">
                <span className="truncate">{snapshot?.title || "尚未抓取页面元素"}</span>
                <button
                  type="button"
                  onClick={() => void handleRefreshSnapshot()}
                  className="shrink-0 text-cinnabar hover:underline"
                >
                  重新扫描
                </button>
              </div>
              <div className="flex-1 space-y-1.5 overflow-y-auto p-3">
                {!snapshot || snapshot.elements.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-line p-5 text-center text-[12px] text-ink-3">
                    点击「元素快照」提取当前页所有可交互按钮、输入框与文件上传控件编号（@e1..@eN）。
                  </div>
                ) : (
                  snapshot.elements.map((el) => (
                    <div
                      key={el.refId}
                      className="flex items-center justify-between gap-2 rounded-lg border border-line bg-paper-2/45 px-2.5 py-1.5 text-[11.5px]"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="mono rounded bg-ink px-1.5 py-0.5 text-[10px] font-semibold text-paper">
                            @{el.refId}
                          </span>
                          <span className="mono text-[10.5px] text-ink-3">
                            {el.tag}
                            {el.inputType ? `[${el.inputType}]` : ""}
                          </span>
                          {el.isFileInput && (
                            <span className="rounded bg-jade/15 px-1 text-[10px] font-medium text-jade">
                              上传框
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 truncate text-ink">
                          {el.label || el.placeholder || el.href || "（无文案控件）"}
                        </div>
                      </div>
                      {el.isFileInput ? (
                        <button
                          type="button"
                          onClick={() => void handleDirectUploadFiles(el.refId)}
                          className="shrink-0 rounded-md bg-jade px-2 py-1 text-[10.5px] text-paper"
                        >
                          传文件
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void browserApi.click({ refId: el.refId })}
                          className="shrink-0 rounded-md border border-line bg-paper px-2 py-1 text-[10.5px] text-ink-2 hover:bg-paper-3"
                        >
                          点击
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </aside>
      </div>
      <OpsAnalyticsDrawer
        open={opsDrawerOpen}
        onClose={() => setOpsDrawerOpen(false)}
        initialTab="import"
        incomingPreview={opsIncomingPreview}
        onAutoSyncPlatform={(platform) => {
          void handleOneClickAnalyticsSync(platform);
        }}
      />
    </div>
  );
}
