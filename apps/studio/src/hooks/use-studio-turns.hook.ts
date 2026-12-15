/**
 * 创作台轮次状态机（React 绑定层）。
 *
 * 轮次、轮询、对账、持久化都在应用级单例 studioJobTracker 里（切页不中断）；
 * 这个 hook 只做三件事：
 * 1. 把单例状态绑进 React（useSyncExternalStore），页面卸载不销毁单例；
 * 2. 持有输入草稿（提示词/参数/引用），按画布存 localStorage —— 切页、重启可恢复；
 * 3. 计算**唯一的有效引用** effectiveRef：界面显示和提交 payload 都从它取值，
 *    不再各算各的（R0/U01：以前画布选中被显示却没提交）。
 *
 * 规则（对齐需求）：
 * - 只按 **job ID** 关联轮询/对账结果，绝不按提示词文本匹配。
 * - 引用必须显式：本轮提交时把 effectiveRef 定死进 turn.source。
 * - 超时 = 停止跟踪（trackingStopped），不是失败；「继续跟踪」按 job ID 对账。
 * - 上一轮未落定时拒绝新轮（含 Ctrl+Enter）；重试先对账，防重复下单。
 * - 持久化写失败由单例如实报 UI。
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { assetUrl } from "../lib/api";
import {
  studioJobTracker,
  type PlaceResult,
} from "../lib/studio-job-tracker.service";
import {
  emptyDoc,
  refOf,
  type ImageRef,
  type StudioTurn,
  type TurnJob,
} from "../lib/studioTurns";
import {
  EMPTY_STUDIO_DRAFT,
  loadStudioDraft,
  saveStudioDraft,
} from "../lib/studio-draft";

export type StudioParams = { ratio: string; longEdge: number; count: number };

/** 界面与提交共用的唯一引用：ref 是本轮真正会送进 payload 的图。 */
export type EffectiveRef = { ref: ImageRef; fromBase: boolean };

/**
 * 引用优先级的**唯一实现**（R0/U01）：临时引用 > 画布单选 > 固定基准。
 * 展示（StudioPage→composer）和 submit 都调这个函数，不再各算各的 ——
 * 以前画布选中被显示却没提交，根因就是两份逻辑。
 */
export function resolveEffectiveRef(
  draftRef: ImageRef | null,
  canvasPick: ImageRef | null,
  base: ImageRef | null,
): EffectiveRef | null {
  if (draftRef) return { ref: draftRef, fromBase: false };
  if (canvasPick) return { ref: canvasPick, fromBase: false };
  if (base) return { ref: base, fromBase: true };
  return null;
}

type Options = {
  /** 当前画布名：轮次文件与草稿键都跟着它 */
  boardName: string;
  /** 画布就绪后才允许加载/保存轮次（避免双读） */
  ready: boolean;
  /** 结果落画布节点，返回节点 id；页面负责 commit（nodeId 幂等由页面保证） */
  placeResult: PlaceResult;
  /** 画布上单选的图片节点（R0/U01）：它是显式引用候选，必须和展示、提交同源 */
  canvasPick?: ImageRef | null;
};

/** localStorage 在浏览器预览里也可用；SSR/测试环境没有就回退空草稿。 */
function storage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function useStudioTurns({ boardName, ready, placeResult, canvasPick = null }: Options) {
  const snap = useSyncExternalStore(studioJobTracker.subscribe, studioJobTracker.getSnapshot);

  // 草稿：挂载时按画布恢复（切页/重启不丢），变更时防抖前就地写入 localStorage。
  // ready 之前不加载、不写，避免用「默认画布」的键覆盖真实画布的草稿。
  const [draft, setDraft] = useState(() =>
    ready ? loadStudioDraft(storage(), boardName) : EMPTY_STUDIO_DRAFT,
  );
  const loadedBoardRef = useRef<string | null>(ready ? boardName : null);
  useEffect(() => {
    if (!ready || loadedBoardRef.current === boardName) return;
    loadedBoardRef.current = boardName;
    setDraft(loadStudioDraft(storage(), boardName));
  }, [ready, boardName]);
  useEffect(() => {
    if (!ready) return;
    saveStudioDraft(storage(), boardName, draft);
  }, [ready, boardName, draft]);

  // 三个 setter 保持原有调用签名，页面不用改写法。
  const setPrompt = useCallback((value: string) => {
    setDraft((prev) => ({ ...prev, prompt: value }));
  }, []);
  const setParams = useCallback((next: StudioParams) => {
    setDraft((prev) => ({ ...prev, params: next }));
  }, []);
  const setDraftRef = useCallback((value: ImageRef | null) => {
    setDraft((prev) => ({ ...prev, draftRef: value }));
  }, []);
  const { prompt, params, draftRef } = draft;

  // 展示（StudioPage→composer）从这里取；submit 用同一个 resolveEffectiveRef 计算。
  const effectiveRef = resolveEffectiveRef(draftRef, canvasPick, snap.base);

  // sink 用 ref 转发最新的 placeResult，自身保持稳定（避免反复 attach/detach）
  const placeRef = useRef(placeResult);
  useEffect(() => {
    placeRef.current = placeResult;
  }, [placeResult]);
  const sink = useCallback<PlaceResult>(
    (turn, job, path) => placeRef.current(turn, job, path),
    [],
  );

  // 画布就绪：绑定单例（同一画布重复绑定只换 sink，不重载）。
  // 卸载只 detach sink —— 单例继续轮询/落盘，切页不中断。
  useEffect(() => {
    if (!ready) return;
    void studioJobTracker.attach(boardName, sink);
    return () => studioJobTracker.detach(sink);
  }, [ready, boardName, sink]);

  /** 提交一轮：防重复/数量上限/费用提示都在单例里把关。
   *  source 与界面显示走同一个 resolveEffectiveRef（R0/U01 同源）。
   *  依赖刻意拆成原始值：effectiveRef 是每渲染新建的对象，直接进 deps 会让
   *  这个 callback 每次都重建（无功能问题，但白白失效）。 */
  const submit = useCallback(async (): Promise<boolean> => {
    const source = resolveEffectiveRef(draftRef, canvasPick, snap.base)?.ref ?? null;
    const ok = await studioJobTracker.submit({
      prompt,
      ratio: params.ratio,
      longEdge: params.longEdge,
      count: params.count,
      source,
    });
    if (ok) {
      setPrompt("");
      setDraftRef(null);
    }
    return ok;
  }, [draftRef, canvasPick, snap.base, params, prompt, setDraftRef, setPrompt]);

  const retry = useCallback((turnId: string) => studioJobTracker.retry(turnId), []);
  const resumeTracking = useCallback(
    (turnId: string) => studioJobTracker.resumeTracking(turnId),
    [],
  );
  const cancel = useCallback(
    (turnId: string, jobId: string) => studioJobTracker.cancel(turnId, jobId),
    [],
  );
  const pinBase = useCallback((ref: ImageRef | null) => studioJobTracker.pinBase(ref), []);
  const clearTurns = useCallback(() => studioJobTracker.clearTurns(), []);
  const ackNotice = useCallback(() => studioJobTracker.ackNotice(), []);
  const flushSave = useCallback(() => studioJobTracker.flushSave(), []);

  return {
    turns: snap.turns,
    base: snap.base,
    /** 单例消息（保存失败/对账失败/防重复拦截…）：页面取走后 ackNotice */
    notice: snap.notice,
    ackNotice,
    capabilities: snap.capabilities,
    submitting: snap.submitting,
    pinBase,
    prompt,
    setPrompt,
    params,
    setParams,
    draftRef,
    setDraftRef,
    /** 界面与提交共用的唯一引用（R0/U01）：StudioPage 不再自己另算一遍 */
    effectiveRef,
    submit,
    retry,
    resumeTracking,
    cancel,
    clearTurns,
    flushSave,
  };
}

export { emptyDoc, refOf };
export type { ImageRef, StudioTurn, TurnJob };
export { assetUrl };