/**
 * 创作台：左边对话时间线 + 输入区，右边并列无限画布。
 *
 * 设计规则（对齐需求笔记）：
 * - 一轮对话 = 一次 submitJob（一批 job 归到同一轮结果组）。
 * - 引用必须显式：选中画布图片 / 拖图 / 「改这张」都会产生引用 chip；
 *   没有引用就是文生图，不靠聊天上下文猜图。
 * - 「固定为基准」后，后续轮默认带该图引用，可随时解除。
 * - 画布不是聊天消息：两个面板平级并列，共享同一套画布文档
 *   （use-canvas-workspace 与全屏画布页是互斥挂载的，App 路由保证）。
 * - 移动端（<lg）：对话/画布切换显示，输入区常驻底部。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ImagePlus, X } from "lucide-react";

import { assetUrl, getAppInfo, inTauri, pickImage } from "../lib/api";
import { chatMotionAllowed } from "../lib/motion";
import { refOf, type ImageRef, type StudioTurn, type TurnJob } from "../lib/studioTurns";
import type { StudioHandoff } from "../lib/asset-ref";
import { CanvasOverlays } from "../components/canvas/canvas-overlays.component";
import { CanvasPreview } from "../components/canvas/CanvasPreview";
import { CanvasStage } from "../components/canvas/canvas-stage.component";
import { StudioCanvasBar } from "../components/studio/studio-canvas-bar.component";
import { StudioComposer } from "../components/studio/studio-composer.component";
import { StudioEmptyState } from "../components/studio/studio-empty-state.component";
import { StudioTurnCard } from "../components/studio/studio-turn-card.component";
import { useCanvasWorkspace } from "../hooks/use-canvas-workspace.hook";
import { useStudioTurns } from "../hooks/use-studio-turns.hook";

export function StudioPage({
  initialPrompt,
  onConsumeInitial,
  initialSource,
  onConsumeSource,
  onOpenPrompts,
  onSendToHarness,
}: {
  initialPrompt?: string | null;
  onConsumeInitial?: () => void;
  /** 拖进窗口的图片：进创作台并作为显式引用 */
  initialSource?: string | null;
  onConsumeSource?: () => void;
  onOpenPrompts?: () => void;
  /** 「交给 harness」：把当前轮完整状态（提示词/比例/长边/数量/引用）变成订单带去任务页 */
  onSendToHarness?: (handoff: StudioHandoff) => void;
}) {
  const [mobilePane, setMobilePane] = useState<"chat" | "canvas">("chat");
  const [provider, setProvider] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const timelineRef = useRef<HTMLDivElement | null>(null);
  const timelineEndRef = useRef<HTMLDivElement | null>(null);
  // 只有用户本来就贴着底部时才自动跟随新消息；在读上文时不被强行拽到底
  const stickToBottomRef = useRef(true);

  // 画布工作区：单选图片节点 → 自动作为本轮引用候选（chip 可移除）
  const [canvasPick, setCanvasPick] = useState<ImageRef | null>(null);
  const workspace = useCanvasWorkspace({
    onImageSelect: (node) => {
      setCanvasPick(node && node.content ? refOf(node.content) : null);
    },
  });

  const placeResult = useCallback(
    (turn: StudioTurn, job: TurnJob, path: string) => {
      // nodeId 幂等：画布上已有这个 job 的节点（比如轮次记录丢过 nodeId）就复用，
      // 绝不重复建节点。正常路径由 tracker 的 job.nodeId 把关，这里是第二道闸。
      const existing = workspace.document.boardRef.current.nodes.find(
        (node) => node.kind === "image" && node.labels?.includes(`job:${job.jobId}`),
      );
      if (existing) return existing.id;
      return workspace.addGeneratedImage({
        path,
        prompt: turn.prompt,
        jobId: job.jobId,
        turnId: turn.id,
        sourcePath: turn.source?.path ?? null,
        ratio: turn.ratio,
        longEdge: turn.longEdge,
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [workspace.addGeneratedImage],
  );

  const studio = useStudioTurns({
    boardName: workspace.document.boardName,
    ready: workspace.document.ready,
    placeResult,
    // 画布单选是显式引用候选，交给 hook 与提交同源（R0/U01）
    canvasPick,
  });

  // 应用级跟踪器的消息（保存失败/对账失败/防重复拦截…）转到本页提示条：
  // 切页期间产生的消息也会留在跟踪器里，回页后照样看得到。
  useEffect(() => {
    if (studio.notice) {
      setNotice(studio.notice);
      studio.ackNotice();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [studio.notice]);

  // 引用不再在页面里另算一遍：effectiveRef 由 useStudioTurns 统一产出，
  // 界面显示与 submit payload 都读它（R0/U01）。
  const effectiveRef = studio.effectiveRef;

  // 历史/提示词/拖图入口带进来的内容
  useEffect(() => {
    if (initialPrompt) {
      studio.setPrompt(initialPrompt);
      onConsumeInitial?.();
    }
  }, [initialPrompt, onConsumeInitial, studio]);
  useEffect(() => {
    if (initialSource) {
      studio.setDraftRef(refOf(initialSource));
      onConsumeSource?.();
    }
  }, [initialSource, onConsumeSource, studio]);

  useEffect(() => {
    void getAppInfo().then((info) => {
      if (!info) return;
      // 内核回的是机器名（bridge/volcengine/…），界面说人话
      const friendly: Record<string, string> = {
        "model-center": "模型中心",
        bridge: "本地媒体桥",
        volcengine: "火山方舟",
        demo: "演示模式",
        disconnected: "未连接",
      };
      const label = friendly[info.provider] ?? info.provider;
      setProvider(info.providerConnected ? label : `${label}（未连接）`);
    });
  }, []);

  // 智能跟随：离底部 80px 内才算「贴着底部」。用户上翻读旧轮时不打断（Codeg 同款策略）。
  const onTimelineScroll = useCallback(() => {
    const box = timelineRef.current;
    if (!box) return;
    stickToBottomRef.current = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  }, []);

  useEffect(() => {
    if (stickToBottomRef.current) {
      // 脚本驱动的滚动够不着样式表开关：动手之前先问 chatMotionAllowed()
      timelineEndRef.current?.scrollIntoView({
        behavior: chatMotionAllowed() ? "smooth" : "auto",
        block: "end",
      });
    }
  }, [studio.turns]);

  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const send = async () => {
    const ok = await studio.submit();
    if (ok) {
      setCanvasPick(null);
      // 发送后焦点回输入框：连着写下一轮不用先点一下
      inputRef.current?.focus();
    }
  };

  const chooseImage = async () => {
    try {
      const picked = await pickImage();
      if (picked) studio.setDraftRef(refOf(picked));
      else if (!inTauri) setNotice("选择图片需要桌面版（浏览器预览无文件访问权限）");
    } catch (cause) {
      setNotice(`打开文件对话框失败：${cause}`);
    }
  };

  const busy = studio.turns.some((turn) => !turn.settled);
  // 运行中能否取消由后端能力如实决定（t1 job_capabilities；未知按不支持）
  const cancelRunning = studio.capabilities?.cancelRunning ?? false;
  const providerLabel = provider || (inTauri ? "读取中…" : "演示模式（浏览器预览）");
  /**
   * 费用提示（P1-5 的界面那一半）：无法估价时也不能装作免费。
   * 判据很保守——只把"明确是本地/演示"的排除掉，其余一律提示可能计费。
   */
  const paidHint = (() => {
    const label = providerLabel;
    const local = /演示|Mock|mock|本地媒体桥|本机|127\.0\.0\.1|localhost/.test(label);
    if (!label || local || label.includes("未连接") || label.includes("读取中")) return "";
    return " · 按上游计费（费用由该服务商结算，本应用不计费）";
  })();

  const chat = (
    <div className="chat-motion-scope flex min-h-0 flex-1 flex-col" data-pane="chat">
      {/* 头部：服务状态 */}
      <div className="flex shrink-0 items-center gap-2 border-b border-hairline bg-surface px-3 py-2 text-[10px] text-fg-muted">
        <span className="text-brand">创作台</span>
        <span title={paidHint || undefined}>图片服务 {providerLabel}{paidHint}</span>
        <button
          type="button"
          onClick={studio.clearTurns}
          className="ml-auto rounded px-1.5 py-0.5 hover:bg-canvas hover:text-fg"
          title="清空时间线（画布结果与历史记录保留）"
        >
          清空
        </button>
      </div>

      {notice && (
        <div className="chat-enter mx-3 mt-2 flex items-start justify-between gap-2 rounded-[6px] border border-hairline bg-surface px-2.5 py-1.5 text-[11px] text-fg-muted">
          <span className="leading-relaxed">{notice}</span>
          <button onClick={() => setNotice(null)} className="shrink-0 hover:text-fg">
            <X size={11} strokeWidth={2} />
          </button>
        </div>
      )}

      {/* 时间线 */}
      <div
        ref={timelineRef}
        onScroll={onTimelineScroll}
        className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3"
      >
        {studio.turns.length === 0 && (
          <StudioEmptyState
            onPick={(text) => {
              studio.setPrompt(text);
              inputRef.current?.focus();
            }}
          />
        )}
        {studio.turns.map((turn, index) => (
          <div
            key={turn.id}
            className={`space-y-1.5 ${
              // 最新一轮入场动效：只给「刚出现的那条」，翻历史时不全体闪一遍
              index === studio.turns.length - 1 ? "chat-enter" : ""
            }`}
          >
            <div className="flex justify-end">
              <div className="max-w-[85%] rounded-lg rounded-br-sm bg-brand-soft px-3 py-2">
                <p className="whitespace-pre-wrap break-words text-[11px] leading-relaxed text-fg">
                  {turn.prompt}
                </p>
                {turn.source && (
                  <p className="mt-1 flex items-center gap-1 text-[10px] text-brand">
                    <ImagePlus size={9} strokeWidth={2} />
                    引用：{turn.source.name}
                  </p>
                )}
              </div>
            </div>
            <div className={index === studio.turns.length - 1 ? "chat-enter-late" : ""}>
              <StudioTurnCard
                turn={turn}
                pinnedPath={studio.base?.path ?? null}
                cancelRunning={cancelRunning}
                onLocate={(nodeId) => {
                  workspace.locateNode(nodeId);
                  if (window.innerWidth < 1024) setMobilePane("canvas");
                }}
                onRetry={() => void studio.retry(turn.id)}
                onResume={() => void studio.resumeTracking(turn.id)}
                onCancel={(jobId) => void studio.cancel(turn.id, jobId)}
                onPinBase={(path) => studio.pinBase(path ? refOf(path) : null)}
                onEditThis={(path) => {
                  studio.setDraftRef(refOf(path));
                  setCanvasPick(null);
                  setMobilePane("chat");
                  inputRef.current?.focus();
                }}
                onError={setNotice}
              />
            </div>
          </div>
        ))}
        <div ref={timelineEndRef} />
      </div>

      {/* 输入区：引用 chip + 参数 chip + 文本框（composer 组件） */}
      <StudioComposer
        prompt={studio.prompt}
        onPrompt={studio.setPrompt}
        params={studio.params}
        onParams={studio.setParams}
        busy={busy}
        providerLabel={providerLabel}
        effectiveRef={effectiveRef}
        onRemoveRef={(fromBase) => {
          if (fromBase) studio.pinBase(null);
          else {
            studio.setDraftRef(null);
            setCanvasPick(null);
          }
        }}
        onPickImage={() => void chooseImage()}
        onOpenPrompts={onOpenPrompts}
        onSendToHarness={onSendToHarness}
        onSend={() => void send()}
        inputRef={inputRef}
      />
    </div>
  );

  const canvas = (
    <div className="flex min-h-0 flex-1 flex-col" data-pane="canvas">
      {/* 右栏自己的抬头条：没有它，「从历史加图 / 新建节点」在创作台里无处可点 */}
      <StudioCanvasBar
        boardName={workspace.document.boardName}
        nodeCount={workspace.document.board.nodes.length}
        edgeCount={workspace.document.board.edges.length}
        onBoardList={() => workspace.setBoardListOpen(true)}
        onHistory={() => workspace.setHistoryOpen(true)}
        onRuns={() => workspace.setRunsOpen(true)}
        onAddText={() => workspace.actions.addNodeAtCenter("text")}
        onAddPrompt={() => workspace.actions.addNodeAtCenter("prompt")}
      />
      <div className="relative flex min-h-0 flex-1 flex-col">
        {workspace.previewNode && (
          <CanvasPreview node={workspace.previewNode} onClose={() => workspace.setPreviewId(null)} />
        )}
        <CanvasOverlays
          setNotice={workspace.document.setNotice}
          boardListOpen={workspace.boardListOpen}
          setBoardListOpen={workspace.setBoardListOpen}
          historyOpen={workspace.historyOpen}
          setHistoryOpen={workspace.setHistoryOpen}
          runsOpen={workspace.runsOpen}
          setRunsOpen={workspace.setRunsOpen}
          nextImportOrigin={workspace.nextImportOrigin}
          document={workspace.document}
          interaction={workspace.interaction}
          actions={workspace.actions}
        />
        <CanvasStage
          board={workspace.document.board}
          viewport={workspace.viewport}
          interaction={workspace.interaction}
          actions={workspace.actions}
          generation={workspace.generation}
          imageTools={workspace.imageTools}
          document={workspace.document}
          applyBoard={workspace.applyBoard}
          menuItems={workspace.menuItems}
          searchOpen={workspace.searchOpen}
          setSearchOpen={workspace.setSearchOpen}
          inspectorOpen={workspace.inspectorOpen}
          setInspectorOpen={workspace.setInspectorOpen}
          setPreviewId={workspace.setPreviewId}
          singleSelectedId={workspace.singleSelectedId}
          basePath={studio.base?.path ?? null}
          viewportDock
        />
      </div>
    </div>
  );

  if (!workspace.document.ready) {
    return (
      <div className="flex h-full items-center justify-center text-[12px] text-fg-muted">
        正在打开创作台…
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
      {/* 移动端切换条 */}
      <div className="flex shrink-0 gap-1 border-b border-hairline bg-surface px-3 py-1.5 lg:hidden">
        {(
          [
            ["chat", "对话"],
            ["canvas", "画布"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            onClick={() => setMobilePane(value)}
            className={`rounded-full px-3 py-1 text-[11px] ${
              mobilePane === value ? "bg-brand-soft text-brand" : "text-fg-muted"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div
        className={`min-h-0 flex-col ${
          mobilePane === "chat" ? "flex flex-1 lg:flex lg:w-[380px] lg:flex-none" : "hidden lg:flex lg:w-[380px] lg:flex-none"
        } border-r-0 lg:border-r lg:border-hairline`}
      >
        {chat}
      </div>
      <div
        className={`min-h-0 flex-1 flex-col ${mobilePane === "canvas" ? "flex" : "hidden lg:flex"}`}
      >
        {canvas}
      </div>
    </div>
  );
}

export { assetUrl };
