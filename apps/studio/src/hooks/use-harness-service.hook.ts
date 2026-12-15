/**
 * 内置引擎的生命周期：状态读取、启动/停止。
 *
 * 引擎不再是「一个本地 HTTP 服务进程」：它直接跑在云章进程里（engine.rs），
 * 所以这里没有端口轮询、也没有「由云章启动 harness」——只有：
 * - `engine_status`：是否停止、正在跑哪单、队列深度；
 * - 「重新启动」/「停止」：清/设停止标记（停止会杀掉正在跑的 run 进程树）；
 * - 桌面版靠引擎事件（engine/started、engine/stopped、queue/updated、run/settled）
 *   即时刷新，不再固定 4 秒轮询；浏览器预览保持原样（连的是 CLI 的 HTTP）。
 *
 * 只在桌面壳里生效（浏览器没有 Tauri 命令）。
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { invoke } from "@tauri-apps/api/core";

import { inTauri } from "../lib/api";
import { onEngineEvent } from "../lib/engine-api.service";

export type EngineStatus = {
  embedded: boolean;
  stopped: boolean;
  runs_root: string;
  exe: string;
  running: string | null;
  queued: number;
  last_error: string | null;
};

export type GatewayStatus = {
  running: boolean;
  owned: boolean;
  url: string;
  message: string;
};

export type HarnessService = ReturnType<typeof useHarnessService>;

export function useHarnessService(onChanged?: () => void) {
  const [status, setStatus] = useState<EngineStatus | null>(null);
  const [gateway, setGateway] = useState<GatewayStatus | null>(null);
  const [busy, setBusy] = useState(false);
  // 回调放 ref：调用方传内联箭头函数时每次渲染都是新引用，
  // 直接进 deps 会让事件订阅每帧重挂（重挂的空隙可能漏事件）。
  const onChangedRef = useRef(onChanged);
  useEffect(() => {
    onChangedRef.current = onChanged;
  }, [onChanged]);

  const reload = useCallback(async () => {
    if (!inTauri) return;
    try {
      setStatus(await invoke<EngineStatus>("engine_status"));
    } catch {
      /* 引擎建不起来时页面显示「连不上」；这里不弹窗轰炸 */
    }
  }, []);

  // 打开任务页就确保模型网关代理在跑（老版本里由 harness_start 顺带做）。
  // 失败不挡住页面：message 会如实说明「下单会以 TRANSPORT 失败」。
  useEffect(() => {
    if (!inTauri) return;
    invoke<GatewayStatus>("gateway_ensure")
      .then(setGateway)
      .catch(() => setGateway(null));
  }, []);

  useEffect(() => {
    if (!inTauri) return;
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      void reload();
    }, 0);
    let unlisten: (() => void) | undefined;
    // 生命周期事件即时刷新；顺带通知调用方（列表也要跟着重读）
    void onEngineEvent((event) => {
      if (ctrl.signal.aborted) return;
      if (
        event.kind === "engine/started" ||
        event.kind === "engine/stopped" ||
        event.kind === "run/started" ||
        event.kind === "run/settled" ||
        event.kind === "queue/updated"
      ) {
        void reload();
        onChangedRef.current?.();
      }
    }).then((fn) => {
      if (!ctrl.signal.aborted) unlisten = fn;
      else fn();
    });
    return () => {
      ctrl.abort();
      window.clearTimeout(timer);
      unlisten?.();
    };
  }, [reload]);

  /** start=true 恢复接收任务；false 停止引擎（杀掉正在跑的 run）。 */
  const toggleService = async (start: boolean) => {
    setBusy(true);
    try {
      if (start) {
        setStatus(await invoke<EngineStatus>("engine_start_engine"));
      } else {
        await invoke("engine_shutdown");
        await reload();
      }
      onChanged?.();
    } finally {
      setBusy(false);
    }
  };

  return { busy, service: status, gateway, toggleService };
}
