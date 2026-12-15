import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Clock,
  FolderPlus,
  LoaderCircle,
  PauseCircle,
  Play,
  Plus,
  RotateCcw,
  Send,
  ShieldAlert,
  Sparkles,
  Square,
  Trash2,
} from "lucide-react";
import { saiosAssetUrl } from "../../saios/saios-api";
import { readHandrawWorks } from "../handraw/handraw-store";
import type { BrowserPageSnapshot } from "./browser-types";
import {
  PLATFORM_META,
  approveAndClickXiaohongshuPublish,
  createPublishQueueItem,
  enqueuePublishItems,
  executeXiaohongshuQueueItem,
  generateSmartSchedule,
  pickCooldownSeconds,
  readPublishQueue,
  readQueueSettings,
  savePublishQueue,
  saveQueueSettings,
  sliceUnicodeSafe,
  validatePublishItem,
  type PublishQueueItem,
  type PublishQueueMode,
  type PublishQueueSettings,
} from "./publish-queue";

interface Props {
  isDesktop: boolean;
  currentDraft: {
    title: string;
    body: string;
    files: string[];
    sourceLabel?: string;
  };
  queueSyncNonce?: number;
  onQueueCountChange?: (count: number) => void;
  onLoadIntoAgent: (item: PublishQueueItem) => void;
  onSnapshotUpdated?: (snap: BrowserPageSnapshot) => void;
  onScreenshotUpdated?: (dataUrl: string) => void;
}

const MODE_LABELS: Record<PublishQueueMode, string> = {
  draft: "存草稿箱",
  scheduled: "定时发布",
  review_only: "仅填表预览",
};

const STATUS_BADGES: Record<PublishQueueItem["status"], { label: string; cls: string }> = {
  queued: { label: "待执行", cls: "bg-paper-2 text-ink-2 border-line" },
  running: { label: "执行中", cls: "bg-indigo-ink/12 text-indigo-ink border-indigo-ink/30" },
  awaiting_approval: { label: "待人工确认", cls: "bg-cinnabar/12 text-cinnabar border-cinnabar/35" },
  drafted: { label: "已存草稿", cls: "bg-jade/12 text-jade border-jade/30" },
  done: { label: "已提交", cls: "bg-jade/18 text-jade border-jade/40" },
  paused: { label: "已暂停", cls: "bg-amber-500/12 text-amber-800 border-amber-500/30" },
  failed: { label: "失败", cls: "bg-cinnabar/12 text-cinnabar border-cinnabar/35" },
};

export function BrowserPublishQueuePanel({
  isDesktop,
  currentDraft,
  queueSyncNonce = 0,
  onQueueCountChange,
  onLoadIntoAgent,
  onSnapshotUpdated,
  onScreenshotUpdated,
}: Props) {
  const [items, setItems] = useState<PublishQueueItem[]>(() => readPublishQueue());
  const [settings, setSettings] = useState<PublishQueueSettings>(() => readQueueSettings());
  const [runningQueue, setRunningQueue] = useState(false);
  const [activeItemId, setActiveItemId] = useState<string | null>(null);
  const [progressMsg, setProgressMsg] = useState("");
  const [cooldownLeftSec, setCooldownLeftSec] = useState(0);
  const [feedbackMsg, setFeedbackMsg] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [approvalGate, setApprovalGate] = useState<{
    itemId: string;
    reason: "approval" | "captcha_or_verify" | "login";
    summary: string;
    detail: string;
  } | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const itemsRef = useRef<PublishQueueItem[]>(items);

  useEffect(() => {
    itemsRef.current = items;
    onQueueCountChange?.(items.filter((i) => i.status === "queued" || i.status === "awaiting_approval").length);
  }, [items, onQueueCountChange]);

  // 当「画册」或「剧集」外部向队列新增条目时即时刷新
  useEffect(() => {
    if (queueSyncNonce <= 0) return;
    setItems(readPublishQueue());
  }, [queueSyncNonce]);

  const commitItems = (updater: (prev: PublishQueueItem[]) => PublishQueueItem[]) => {
    setItems((prev) => {
      const next = savePublishQueue(updater(prev));
      itemsRef.current = next;
      return next;
    });
  };

  const updateSettings = (patch: Partial<PublishQueueSettings>) => {
    setSettings((prev) => saveQueueSettings({ ...prev, ...patch }));
  };

  const stats = useMemo(() => {
    let queued = 0;
    let drafted = 0;
    let done = 0;
    for (const it of items) {
      if (it.status === "queued" || it.status === "paused" || it.status === "awaiting_approval") queued++;
      else if (it.status === "drafted") drafted++;
      else if (it.status === "done") done++;
    }
    return { queued, drafted, done };
  }, [items]);

  const handleAddCurrentDraft = () => {
    setErrorMsg("");
    setFeedbackMsg("");
    const title = currentDraft.title.trim() || "未命名图文作品";
    if (currentDraft.files.length === 0) {
      setErrorMsg("请先在「AI 直接执行台」挂载图片/视频，或从「画册」一键送入后再加入队列。");
      return;
    }
    const existingQueued = items.filter((i) => i.status === "queued").length;
    const slots = generateSmartSchedule(existingQueued + 1, {
      dailyCap: settings.dailyCap,
      staggerOffHour: settings.staggerOffHour,
    });
    const item = createPublishQueueItem({
      title,
      body: currentDraft.body,
      files: currentDraft.files,
      platform: "xiaohongshu",
      mode: settings.defaultMode,
      scheduledAt: slots[slots.length - 1],
      sourceLabel: currentDraft.sourceLabel || "当前草稿",
    });
    const next = enqueuePublishItems([item]);
    setItems(next);
    setFeedbackMsg(`已加入排期队列：「${title.slice(0, 16)}」（默认模式：${MODE_LABELS[settings.defaultMode]}）`);
  };

  const handleImportFromHandraw = () => {
    setErrorMsg("");
    setFeedbackMsg("");
    const works = readHandrawWorks();
    if (works.length === 0) {
      setErrorMsg("「画册」里还没有已生成的成图作品，请先在画册生成图片后再批量导入。");
      return;
    }
    const slots = generateSmartSchedule(works.length, {
      dailyCap: settings.dailyCap,
      staggerOffHour: settings.staggerOffHour,
    });
    const toAdd = works.slice(0, 30).map((w, idx) => {
      const latest = w.versions[w.versions.length - 1];
      return createPublishQueueItem({
        title: sliceUnicodeSafe(w.title, 20),
        body: w.theme,
        files: latest?.imagePath ? [latest.imagePath] : [],
        platform: "xiaohongshu",
        mode: settings.defaultMode,
        scheduledAt: slots[idx],
        sourceLabel: "手绘画册",
      });
    });
    const before = readPublishQueue().length;
    const after = enqueuePublishItems(toAdd);
    setItems(after);
    const added = Math.max(0, after.length - before);
    setFeedbackMsg(
      added > 0
        ? `已从「画册」批量导入 ${added} 条原创图文并自动错峰排期（自动跳过重复项）`
        : "画册中的作品已在当前队列中，无需重复导入。",
    );
  };

  const handleAutoSmartSchedule = () => {
    setErrorMsg("");
    const pendingIndices = items
      .map((it, idx) => (it.status === "queued" || it.status === "paused" || it.status === "failed" ? idx : -1))
      .filter((idx) => idx >= 0);
    if (pendingIndices.length === 0) {
      setFeedbackMsg("当前没有待排期的条目。");
      return;
    }
    const slots = generateSmartSchedule(pendingIndices.length, {
      dailyCap: settings.dailyCap,
      staggerOffHour: settings.staggerOffHour,
      seedOffset: Math.floor(Date.now() / 60000) % 11,
    });
    commitItems((prev) => {
      const next = [...prev];
      pendingIndices.forEach((itemIdx, slotIdx) => {
        next[itemIdx] = {
          ...next[itemIdx],
          scheduledAt: slots[slotIdx],
          updatedAt: Date.now(),
        };
      });
      return next;
    });
    setFeedbackMsg(
      `已为 ${pendingIndices.length} 条待发作品智能错峰排期（每日上限 ${settings.dailyCap} 篇，避开凌晨与整点）。`,
    );
  };

  const executeOneItem = async (item: PublishQueueItem, signal?: AbortSignal) => {
    const check = validatePublishItem(item);
    if (!check.valid) {
      commitItems((prev) =>
        prev.map((x) =>
          x.id === item.id
            ? { ...x, status: "failed", error: check.errors.join("；"), updatedAt: Date.now() }
            : x,
        ),
      );
      setErrorMsg(`「${item.title}」未通过发前预检：${check.errors.join("；")}`);
      return { status: "failed" as const };
    }

    if (item.platform !== "xiaohongshu") {
      onLoadIntoAgent(item);
      setFeedbackMsg(`「${PLATFORM_META[item.platform].name}」已载入「AI 直接执行台」，请点击开始 AI 执行。`);
      return { status: "paused" as const };
    }

    setActiveItemId(item.id);
    commitItems((prev) =>
      prev.map((x) =>
        x.id === item.id
          ? { ...x, status: "running", error: undefined, lastStepSummary: "开始执行…", updatedAt: Date.now() }
          : x,
      ),
    );

    const res = await executeXiaohongshuQueueItem({
      item,
      signal,
      onProgress: (msg) => {
        setProgressMsg(msg);
        commitItems((prev) =>
          prev.map((x) => (x.id === item.id ? { ...x, lastStepSummary: msg, updatedAt: Date.now() } : x)),
        );
      },
    });

    if (res.snapshot) onSnapshotUpdated?.(res.snapshot);
    if (res.screenshotUrl) onScreenshotUpdated?.(res.screenshotUrl);

    commitItems((prev) =>
      prev.map((x) =>
        x.id === item.id
          ? {
              ...x,
              status: res.status,
              lastStepSummary: res.summary,
              error: res.status === "failed" ? res.detail : undefined,
              screenshotUrl: res.screenshotUrl ?? x.screenshotUrl,
              updatedAt: Date.now(),
            }
          : x,
      ),
    );

    if (res.status === "awaiting_approval" || res.status === "paused") {
      setApprovalGate({
        itemId: item.id,
        reason: res.pauseReason ?? "approval",
        summary: res.summary,
        detail: res.detail,
      });
    } else if (res.status === "failed") {
      setErrorMsg(res.detail);
    } else {
      setFeedbackMsg(res.summary);
    }

    setActiveItemId(null);
    return res;
  };

  const handleRunSingle = async (item: PublishQueueItem) => {
    if (!isDesktop || runningQueue) return;
    setErrorMsg("");
    setFeedbackMsg("");
    setApprovalGate(null);
    const ac = new AbortController();
    abortRef.current = ac;
    setRunningQueue(true);
    try {
      await executeOneItem(item, ac.signal);
    } finally {
      setRunningQueue(false);
      setProgressMsg("");
      setCooldownLeftSec(0);
      abortRef.current = null;
    }
  };

  const handleRunQueue = async () => {
    if (!isDesktop || runningQueue) return;
    const queuedList = itemsRef.current.filter((i) => i.status === "queued" || i.status === "paused");
    if (queuedList.length === 0) {
      setErrorMsg("队列中没有待执行的条目。请先加入当前草稿或从画册导入。");
      return;
    }

    setErrorMsg("");
    setFeedbackMsg("");
    setApprovalGate(null);
    const ac = new AbortController();
    abortRef.current = ac;
    setRunningQueue(true);

    try {
      let processedInRun = 0;
      for (const candidate of queuedList) {
        if (ac.signal.aborted) break;
        const latest = itemsRef.current.find((x) => x.id === candidate.id);
        if (!latest || (latest.status !== "queued" && latest.status !== "paused")) continue;

        if (processedInRun > 0) {
          const waitSec = pickCooldownSeconds(settings);
          setProgressMsg(`安全频控冷却中，防止触发平台风控…`);
          for (let left = waitSec; left > 0; left--) {
            if (ac.signal.aborted) break;
            setCooldownLeftSec(left);
            await new Promise((r) => setTimeout(r, 1000));
          }
          setCooldownLeftSec(0);
          if (ac.signal.aborted) break;
        }

        const res = await executeOneItem(latest, ac.signal);
        processedInRun += 1;

        // 若触发人工确认卡 / 登录 / 验证码 / 失败，立刻暂停整条队列等待用户处理
        if (res.status === "awaiting_approval" || res.status === "paused" || res.status === "failed") {
          break;
        }
      }
    } finally {
      setRunningQueue(false);
      setProgressMsg("");
      setCooldownLeftSec(0);
      abortRef.current = null;
    }
  };

  const handleApprovePublishGate = async () => {
    if (!approvalGate || runningQueue) return;
    setErrorMsg("");
    setRunningQueue(true);
    setProgressMsg("正在执行你批准的发布 / 定时发布提交…");
    try {
      const res = await approveAndClickXiaohongshuPublish();
      if (res.screenshotUrl) onScreenshotUpdated?.(res.screenshotUrl);
      commitItems((prev) =>
        prev.map((x) =>
          x.id === approvalGate.itemId
            ? {
                ...x,
                status: res.ok ? "done" : "awaiting_approval",
                lastStepSummary: res.message,
                screenshotUrl: res.screenshotUrl ?? x.screenshotUrl,
                updatedAt: Date.now(),
              }
            : x,
        ),
      );
      if (res.ok) {
        setFeedbackMsg(res.message);
        setApprovalGate(null);
      } else {
        setErrorMsg(res.message);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setRunningQueue(false);
      setProgressMsg("");
    }
  };

  return (
    <div className="space-y-3">
      {/* 1. 顶部频控与安全模式配置 */}
      <section className="rounded-xl border border-line bg-paper-2/60 p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[12px] font-semibold text-ink">
            <CalendarClock className="h-3.5 w-3.5 text-cinnabar" />
            发版排期队列
          </div>
          <div className="flex items-center gap-2 text-[10.5px] text-ink-3">
            <span>待发 {stats.queued}</span>
            <span className="text-jade">草稿 {stats.drafted}</span>
            <span className="text-indigo-ink">已交 {stats.done}</span>
          </div>
        </div>

        <div className="mt-2 grid grid-cols-3 gap-1.5">
          <label className="space-y-0.5 text-[10.5px] text-ink-3">
            <span>默认模式</span>
            <select
              value={settings.defaultMode}
              onChange={(e) => updateSettings({ defaultMode: e.target.value as PublishQueueMode })}
              className="w-full rounded-lg border border-line bg-paper px-1.5 py-1 text-[11px] text-ink outline-none"
            >
              <option value="draft">存草稿箱</option>
              <option value="scheduled">定时发布</option>
              <option value="review_only">仅填表</option>
            </select>
          </label>
          <label className="space-y-0.5 text-[10.5px] text-ink-3">
            <span>每日限额</span>
            <select
              value={settings.dailyCap}
              onChange={(e) => updateSettings({ dailyCap: Number(e.target.value) })}
              className="w-full rounded-lg border border-line bg-paper px-1.5 py-1 text-[11px] text-ink outline-none"
            >
              <option value={2}>2 篇/天</option>
              <option value={3}>3 篇/天</option>
              <option value={4}>4 篇/天</option>
              <option value={6}>6 篇/天</option>
            </select>
          </label>
          <label className="space-y-0.5 text-[10.5px] text-ink-3">
            <span>条间冷却</span>
            <select
              value={`${settings.cooldownMinSec}-${settings.cooldownMaxSec}`}
              onChange={(e) => {
                const [mn, mx] = e.target.value.split("-").map(Number);
                updateSettings({ cooldownMinSec: mn, cooldownMaxSec: mx });
              }}
              className="w-full rounded-lg border border-line bg-paper px-1.5 py-1 text-[11px] text-ink outline-none"
            >
              <option value="30-60">30~60 秒</option>
              <option value="45-90">45~90 秒</option>
              <option value="60-120">60~120 秒</option>
            </select>
          </label>
        </div>

        <div className="mt-2.5 flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={handleAddCurrentDraft}
            className="inline-flex items-center gap-1 rounded-lg border border-line bg-paper px-2 py-1 text-[11px] font-medium text-ink hover:bg-paper-3"
          >
            <Plus className="h-3 w-3" />
            加入当前草稿
          </button>
          <button
            type="button"
            onClick={handleImportFromHandraw}
            className="inline-flex items-center gap-1 rounded-lg border border-line bg-paper px-2 py-1 text-[11px] font-medium text-ink hover:bg-paper-3"
          >
            <FolderPlus className="h-3 w-3" />
            从画册导入
          </button>
          <button
            type="button"
            onClick={handleAutoSmartSchedule}
            className="inline-flex items-center gap-1 rounded-lg border border-indigo-ink/30 bg-indigo-ink/8 px-2 py-1 text-[11px] font-medium text-indigo-ink hover:bg-indigo-ink/15"
            title="自动按每日限额错峰排布，避开凌晨 02:00~06:00 与整点拥堵"
          >
            <Sparkles className="h-3 w-3" />
            智能错峰排期
          </button>
        </div>

        <div className="mt-2.5 flex items-center gap-2">
          {runningQueue ? (
            <button
              type="button"
              onClick={() => abortRef.current?.abort()}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-cinnabar px-3 py-2 text-[12px] font-semibold text-paper"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
              暂停队列
            </button>
          ) : (
            <button
              type="button"
              disabled={!isDesktop || stats.queued === 0}
              onClick={() => void handleRunQueue()}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-jade px-3 py-2 text-[12px] font-semibold text-paper hover:bg-jade/90 disabled:opacity-45"
            >
              <Play className="h-3.5 w-3.5" />
              开始安全跑队列（{stats.queued}）
            </button>
          )}
          {items.some((i) => i.status === "drafted" || i.status === "done") && (
            <button
              type="button"
              onClick={() =>
                commitItems((prev) => prev.filter((i) => i.status !== "drafted" && i.status !== "done"))
              }
              className="rounded-xl border border-line bg-paper px-2.5 py-2 text-[11px] text-ink-2 hover:bg-paper-3"
              title="清理已存草稿和已完成条目"
            >
              清已完
            </button>
          )}
        </div>
      </section>

      {/* 冷却倒计时 / 进度条 */}
      {(progressMsg || cooldownLeftSec > 0) && (
        <div className="flex items-center gap-2 rounded-xl border border-indigo-ink/30 bg-indigo-ink/8 px-3 py-2 text-[11.5px] text-indigo-ink">
          {cooldownLeftSec > 0 ? (
            <Clock className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <LoaderCircle className="h-3.5 w-3.5 shrink-0 animate-spin" />
          )}
          <span className="min-w-0 flex-1">
            {cooldownLeftSec > 0
              ? `安全冷却倒计时：${cooldownLeftSec}s 后执行下一条（防频控风控）`
              : progressMsg}
          </span>
        </div>
      )}

      {feedbackMsg && (
        <div className="flex items-start gap-1.5 rounded-xl border border-jade/35 bg-jade/10 px-3 py-2 text-[11.5px] text-jade">
          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{feedbackMsg}</span>
        </div>
      )}

      {errorMsg && (
        <div className="rounded-xl border border-cinnabar/40 bg-cinnabar/10 px-3 py-2 text-[11.5px] text-cinnabar">
          {errorMsg}
        </div>
      )}

      {/* 人工确认 / 验证码 / 登录门禁卡 */}
      {approvalGate && (
        <section className="rounded-xl border-2 border-cinnabar/55 bg-cinnabar/8 p-3">
          <div className="flex items-start gap-2">
            {approvalGate.reason === "approval" ? (
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-cinnabar" />
            ) : (
              <PauseCircle className="mt-0.5 h-4 w-4 shrink-0 text-cinnabar" />
            )}
            <div className="min-w-0 flex-1">
              <div className="text-[12.5px] font-semibold text-cinnabar">{approvalGate.summary}</div>
              <p className="mt-1 text-[11.5px] leading-relaxed text-ink-2">{approvalGate.detail}</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {approvalGate.reason === "approval" ? (
                  <button
                    type="button"
                    disabled={runningQueue}
                    onClick={() => void handleApprovePublishGate()}
                    className="inline-flex items-center gap-1 rounded-lg bg-cinnabar px-3 py-1.5 text-[11.5px] font-medium text-paper hover:bg-cinnabar/90 disabled:opacity-45"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    批准执行此步
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={runningQueue}
                    onClick={() => {
                      setApprovalGate(null);
                      void handleRunQueue();
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-ink px-3 py-1.5 text-[11.5px] font-medium text-paper"
                  >
                    <Play className="h-3.5 w-3.5" />
                    我已处理，继续队列
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setApprovalGate(null)}
                  className="rounded-lg border border-line bg-paper px-2.5 py-1.5 text-[11.5px] text-ink-2"
                >
                  稍后处理
                </button>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* 2. 队列条目列表 */}
      {items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-line bg-paper-2/35 p-4 text-center text-[11.5px] text-ink-3">
          队列为空。可点上方「从画册导入」或在「画册 · 系列图批量」点击「全部加入排期队列」，默认安全存入小红书草稿箱或错峰定时发布。
        </div>
      ) : (
        <div className="space-y-2">
          {items.map((item, idx) => {
            const check = validatePublishItem(item);
            const badge = STATUS_BADGES[item.status];
            const titleChars = Array.from(item.title.trim()).length;
            const titleMax = PLATFORM_META[item.platform]?.titleMax ?? 20;
            const isRunningThis = activeItemId === item.id;
            return (
              <div
                key={item.id}
                className={`rounded-xl border p-2.5 transition ${
                  isRunningThis ? "border-indigo-ink/50 bg-indigo-ink/5" : "border-line bg-paper-2/40"
                }`}
              >
                <div className="flex items-start gap-2">
                  {item.files[0] && (
                    <img
                      src={saiosAssetUrl(item.files[0])}
                      alt={item.title}
                      className="h-12 w-10 shrink-0 rounded-lg border border-line bg-paper object-cover"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="truncate text-[12px] font-medium text-ink" title={item.title}>
                        #{idx + 1} {item.title}
                      </span>
                      <span className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${badge.cls}`}>
                        {badge.label}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10.5px] text-ink-3">
                      <span className={titleChars > titleMax ? "font-medium text-cinnabar" : ""}>
                        {titleChars}/{titleMax}字
                      </span>
                      <span>· {item.files.length}图</span>
                      <select
                        value={item.mode}
                        disabled={runningQueue}
                        onChange={(e) =>
                          commitItems((prev) =>
                            prev.map((x) =>
                              x.id === item.id
                                ? { ...x, mode: e.target.value as PublishQueueMode, updatedAt: Date.now() }
                                : x,
                            ),
                          )
                        }
                        className="rounded border border-line bg-paper px-1 py-0.5 text-[10.5px] text-ink outline-none"
                      >
                        <option value="draft">存草稿箱</option>
                        <option value="scheduled">定时发布</option>
                        <option value="review_only">仅填表</option>
                      </select>
                    </div>
                    <div className="mt-1.5 flex items-center gap-1">
                      <input
                        value={item.scheduledAt ?? ""}
                        disabled={runningQueue}
                        onChange={(e) =>
                          commitItems((prev) =>
                            prev.map((x) =>
                              x.id === item.id ? { ...x, scheduledAt: e.target.value, updatedAt: Date.now() } : x,
                            ),
                          )
                        }
                        placeholder="YYYY-MM-DD HH:mm"
                        className="mono w-full rounded border border-line bg-paper px-1.5 py-0.5 text-[10.5px] text-ink-2 outline-none focus:border-cinnabar/50"
                      />
                    </div>
                  </div>
                </div>

                {/* 发前规范预检警告/报错 */}
                {(check.errors.length > 0 || check.warnings.length > 0) && (
                  <div className="mt-1.5 space-y-0.5 text-[10.5px]">
                    {check.errors.map((err) => (
                      <div key={err} className="flex items-center gap-1 text-cinnabar">
                        <AlertTriangle className="h-3 w-3 shrink-0" />
                        <span>{err}</span>
                      </div>
                    ))}
                    {check.warnings.map((w) => (
                      <div key={w} className="flex items-center gap-1 text-amber-700">
                        <AlertTriangle className="h-3 w-3 shrink-0" />
                        <span>{w}</span>
                      </div>
                    ))}
                  </div>
                )}

                {item.lastStepSummary && (
                  <div className="mt-1 truncate text-[10.5px] text-ink-3" title={item.lastStepSummary}>
                    {item.lastStepSummary}
                  </div>
                )}

                <div className="mt-2 flex items-center justify-between gap-1 border-t border-line/60 pt-1.5">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={!isDesktop || runningQueue}
                      onClick={() => void handleRunSingle(item)}
                      className="inline-flex items-center gap-1 rounded-md bg-ink px-2 py-0.5 text-[10.5px] font-medium text-paper hover:bg-ink/90 disabled:opacity-45"
                    >
                      <Play className="h-2.5 w-2.5" />
                      单条执行
                    </button>
                    <button
                      type="button"
                      disabled={runningQueue}
                      onClick={() => onLoadIntoAgent(item)}
                      className="inline-flex items-center gap-1 rounded-md border border-line bg-paper px-2 py-0.5 text-[10.5px] text-ink-2 hover:bg-paper-3"
                      title="载入到 AI 直接执行台自由微调"
                    >
                      <Send className="h-2.5 w-2.5" />
                      载入AI台
                    </button>
                  </div>
                  <div className="flex items-center gap-1">
                    {item.status !== "queued" && (
                      <button
                        type="button"
                        disabled={runningQueue}
                        onClick={() =>
                          commitItems((prev) =>
                            prev.map((x) =>
                              x.id === item.id
                                ? { ...x, status: "queued", error: undefined, updatedAt: Date.now() }
                                : x,
                            ),
                          )
                        }
                        className="rounded p-1 text-ink-3 hover:text-ink"
                        title="重置为待执行"
                      >
                        <RotateCcw className="h-3 w-3" />
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={runningQueue}
                      onClick={() => commitItems((prev) => prev.filter((x) => x.id !== item.id))}
                      className="rounded p-1 text-ink-3 hover:text-cinnabar"
                      title="从队列移除"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
