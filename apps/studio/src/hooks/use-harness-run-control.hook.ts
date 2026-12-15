/**
 * 单条 run 的实时控制：取消、续跑、实时进度、事件流、某一轮 diff。
 *
 * 运行控制只在这两种状态下出现：
 * - 正在跑 → 取消（harness 杀掉执行进程，run 记为 cancelled，记录保留）；
 * - 解武装 / 失败 / 预算用尽 → 再跑几轮（清掉 halted，轮数上限 +2 后重新排队）。
 */
import { useEffect, useRef, useState } from "react";

import { invoke } from "@tauri-apps/api/core";

import { harnessLive, inTauri, type HarnessLive } from "../lib/api";
import { HARNESS_BASE } from "../lib/api-base";
import { engineGet, onEngineEvent } from "../lib/engine-api.service";
import { postHarness } from "../lib/harness-api.service";
import type { Run } from "../lib/harness-run-types";

type Options = {
  detailOutcome?: string;
  load: () => Promise<void>;
  selected: string;
  selectedLive: boolean;
  selectedRun: Run | null;
};

export type HarnessRunControl = ReturnType<typeof useHarnessRunControl>;

const EMPTY_LINES: string[] = [];

export function useHarnessRunControl({ detailOutcome, load, selected, selectedLive, selectedRun }: Options) {
  const [controlBusy, setControlBusy] = useState<"cancel" | "resume" | null>(null);
  const [runUi, setRunUi] = useState<{
    dir: string;
    controlError: string | null;
    controlNotice: string | null;
    diffRound: number | null;
    diffText: string | null;
    diffError: string | null;
  }>({
    dir: "",
    controlError: null,
    controlNotice: null,
    diffRound: null,
    diffText: null,
    diffError: null,
  });
  const activeUi = runUi.dir === selected ? runUi : null;
  const controlError = activeUi?.controlError ?? null;
  const controlNotice = activeUi?.controlNotice ?? null;
  const diffRound = activeUi?.diffRound ?? null;
  const diffText = activeUi?.diffText ?? null;
  const diffError = activeUi?.diffError ?? null;

  const patchRunUi = (patch: Partial<Omit<typeof runUi, "dir">>, dirOverride?: string) => {
    const targetDir = dirOverride ?? selected;
    setRunUi((prev) => {
      const base =
        prev.dir === targetDir
          ? prev
          : { dir: targetDir, controlError: null, controlNotice: null, diffRound: null, diffText: null, diffError: null };
      return { ...base, ...patch };
    });
  };
  const setControlError = (msg: string | null) => patchRunUi({ controlError: msg });

  /** 选中 run 的轮数上限（来自 /api/live）；续跑时用它算 max_rounds = 上限 + 2。 */
  const [capState, setCapState] = useState<{ dir: string; val: number | null } | null>(null);
  const [liveState, setLiveState] = useState<{ dir: string; val: HarnessLive | null } | null>(null);
  const [eventsOpen, setEventsOpen] = useState(false);
  const [eventState, setEventState] = useState<{ dir: string; lines: string[]; error: string | null }>({
    dir: "",
    lines: [],
    error: null,
  });
  const eventsBoxRef = useRef<HTMLDivElement | null>(null);

  const outcome = selectedRun?.outcome ?? detailOutcome ?? "";
  const canCancel = Boolean(selected) && selectedLive;
  const canResume =
    Boolean(selected) &&
    !selectedLive &&
    Boolean(selectedRun?.halted || outcome === "failed" || outcome === "budget-limited");
  const capRounds = selected && canResume && capState?.dir === selected ? capState.val : null;
  const live = selected && selectedLive && liveState?.dir === selected ? liveState.val : null;
  const eventLines = selected && eventState.dir === selected ? eventState.lines : EMPTY_LINES;
  const eventsError = selected && eventState.dir === selected ? eventState.error : null;

  // 轮数上限只能从 live 读（列表不带）；读不到就不传，由 harness 兜底
  useEffect(() => {
    if (!selected || !canResume) return;
    const ctrl = new AbortController();
    engineGet(`/api/live?dir=${encodeURIComponent(selected)}`)
      .then((res) => (res.ok ? (res.json() as { max_rounds?: number }) : null))
      .then((data) => {
        if (ctrl.signal.aborted) return;
        const max = data?.max_rounds;
        setCapState({ dir: selected, val: typeof max === "number" && max > 0 ? max : null });
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setCapState({ dir: selected, val: null });
      });
    return () => {
      ctrl.abort();
    };
  }, [selected, canResume]);

  // 实时进度：还在跑时每 3 秒取一次；一有 outcome 就停，不再假装「正在跑」
  useEffect(() => {
    if (!selected || !selectedLive) return;
    const ctrl = new AbortController();
    const timerBox: { id?: number } = {};
    const tick = async () => {
      let next: HarnessLive | null = null;
      try {
        next = await harnessLive(selected);
      } catch {
        next = null;
      }
      if (ctrl.signal.aborted) return;
      setLiveState({ dir: selected, val: next });
      if (next?.outcome) return;
      timerBox.id = window.setTimeout(() => void tick(), 3000);
    };
    timerBox.id = window.setTimeout(() => void tick(), 0);
    return () => {
      ctrl.abort();
      if (timerBox.id !== undefined) window.clearTimeout(timerBox.id);
    };
  }, [selected, selectedLive]);

  // 事件流：桌面版按 run 的进度事件驱动，增量读 events.jsonl（替代原 SSE）；
  // 浏览器预览保留 EventSource（CLI 的 HTTP 兼容模式）。只留最近 80 条。
  const eventOffset = useRef(0);
  useEffect(() => {
    eventOffset.current = 0;
    if (!selected) return;
    if (!inTauri) {
      if (typeof EventSource === "undefined") {
        const t = window.setTimeout(() => {
          setEventState({ dir: selected, lines: [], error: "实时事件流不可用（继续用轮询）" });
        }, 0);
        return () => window.clearTimeout(t);
      }
      const source = new EventSource(`${HARNESS_BASE}/api/events?dir=${encodeURIComponent(selected)}`);
      const ctrl = new AbortController();
      source.onmessage = (event) => {
        if (ctrl.signal.aborted) return;
        const raw = typeof event.data === "string" ? event.data.trim() : "";
        if (!raw) return;
        setEventState((previous) => {
          const base = previous.dir === selected ? previous.lines : [];
          const next = [...base, raw];
          return { dir: selected, lines: next.length > 80 ? next.slice(-80) : next, error: null };
        });
      };
      source.onerror = () => {
        if (ctrl.signal.aborted) return;
        ctrl.abort();
        setEventState((previous) => ({
          dir: selected,
          lines: previous.dir === selected ? previous.lines : [],
          error: "实时事件流不可用（继续用轮询）",
        }));
        source.close();
      };
      return () => {
        ctrl.abort();
        source.close();
      };
    }

    // 桌面版：先补历史（最多 80 条），再靠引擎事件把新行拉进来。
    const ctrl = new AbortController();
    const pull = async () => {
      try {
        const data = await invoke<{ lines: string[]; offset: number }>("engine_events_since", {
          dir: selected,
          offset: eventOffset.current,
        });
        if (ctrl.signal.aborted) return;
        eventOffset.current = data.offset;
        if (data.lines.length > 0) {
          setEventState((previous) => {
            const base = previous.dir === selected ? previous.lines : [];
            const next = [...base, ...data.lines];
            return { dir: selected, lines: next.length > 80 ? next.slice(-80) : next, error: null };
          });
        }
      } catch {
        if (!ctrl.signal.aborted) {
          setEventState((previous) => ({
            dir: selected,
            lines: previous.dir === selected ? previous.lines : [],
            error: "事件读取失败",
          }));
        }
      }
    };
    const initTimer = window.setTimeout(() => void pull(), 0);
    const listenBox: { fn?: () => void } = {};
    void onEngineEvent((event) => {
      // 只关心当前选中 run 的进度
      if (ctrl.signal.aborted) return;
      const dir = event.payload?.dir;
      if (typeof dir === "string" && dir !== selected) return;
      void pull();
    }).then((fn) => {
      if (!ctrl.signal.aborted) listenBox.fn = fn;
      else fn();
    });
    // run 内部一轮会写很多行，而引擎事件只在粗粒度点发；
    // 这一单还在跑时按 2 秒增量拉一次（只读这一个 run 的日志，不是全量扫描），
    // 跑完（selectedLive=false）就停表。
    const timer = selectedLive ? window.setInterval(() => void pull(), 2000) : undefined;
    return () => {
      ctrl.abort();
      window.clearTimeout(initTimer);
      listenBox.fn?.();
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, [selected, selectedLive]);

  // 事件流展开时自动滚到底部 —— 但用户上翻在看旧事件时不硬拽（与创作台时间线同一策略）
  const eventsStickRef = useRef(true);
  const onEventsScroll = () => {
    const box = eventsBoxRef.current;
    if (!box) return;
    eventsStickRef.current = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  };
  useEffect(() => {
    if (!eventsOpen) return;
    const box = eventsBoxRef.current;
    if (box && eventsStickRef.current) box.scrollTop = box.scrollHeight;
  }, [eventLines, eventsOpen]);

  /** 展开/收起某一轮的 workspace.diff。 */
  const toggleDiff = async (dir: string, round: number) => {
    if (diffRound === round) {
      patchRunUi({ diffRound: null, diffText: null, diffError: null }, dir);
      return;
    }
    patchRunUi({ diffRound: round, diffText: null, diffError: null }, dir);
    try {
      const response = await engineGet(
        `/api/diff?dir=${encodeURIComponent(dir)}&round=${round}`,
      );
      const body = response.json() as { diff?: string; error?: string };
      if (!response.ok) {
        // 引擎把「这一轮没有 diff」作为错误文本带回来；直接显示它，
        // 只有真正的 404（HTTP 兼容模式下没有这个路由）才提示版本问题。
        patchRunUi(
          {
            diffError: body?.error
              ? response.status === 404
                ? `${body.error}（重启云章让新引擎生效）`
                : body.error
              : `读取失败（HTTP ${response.status}）`,
          },
          dir,
        );
        return;
      }
      patchRunUi({ diffText: typeof body.diff === "string" ? body.diff : "" }, dir);
    } catch {
      patchRunUi({ diffError: "连不上 harness 引擎" }, dir);
    }
  };

  /** 取消正在跑的这一单（不可撤销，先确认）。 */
  const cancelRun = async () => {
    if (!selectedRun || controlBusy) return;
    const label = selectedRun.run || selectedRun.dir;
    const confirmed = window.confirm(
      `取消正在跑的「${label}」？\n\n` +
        "会终止 harness 的执行进程，这一单记为 cancelled；已经写下的轮次与验收记录都会保留。",
    );
    if (!confirmed) return;
    setControlBusy("cancel");
    patchRunUi({ controlError: null, controlNotice: null }, selectedRun.dir);
    try {
      const result = await postHarness("/api/cancel", { dir: selectedRun.dir });
      if (!result.ok) {
        patchRunUi({ controlError: result.error }, selectedRun.dir);
        return;
      }
      patchRunUi({ controlNotice: "已取消，这一单记为 cancelled。" }, selectedRun.dir);
      await load();
    } finally {
      setControlBusy(null);
    }
  };

  /** 解武装 / 失败 / 预算用尽后再跑几轮：轮数上限 +2，重新排队。 */
  const resumeRun = async () => {
    if (!selectedRun || controlBusy) return;
    const body: { dir: string; max_rounds?: number } = { dir: selectedRun.dir };
    if (capRounds !== null) body.max_rounds = capRounds + 2;
    setControlBusy("resume");
    patchRunUi({ controlError: null, controlNotice: null }, selectedRun.dir);
    try {
      const result = await postHarness("/api/resume", body);
      if (!result.ok) {
        patchRunUi({ controlError: result.error }, selectedRun.dir);
        return;
      }
      patchRunUi(
        {
          controlNotice: body.max_rounds ? `已重新排队（轮数上限 ${body.max_rounds}）。` : "已重新排队。",
        },
        selectedRun.dir,
      );
      await load();
    } finally {
      setControlBusy(null);
    }
  };

  return {
    canCancel,
    canResume,
    cancelRun,
    capRounds,
    controlBusy,
    controlError,
    controlNotice,
    diffError,
    diffRound,
    diffText,
    eventLines,
    eventsBoxRef,
    onEventsScroll,
    eventsError,
    eventsOpen,
    live,
    resumeRun,
    setControlError,
    setEventsOpen,
    toggleDiff,
  };
}
