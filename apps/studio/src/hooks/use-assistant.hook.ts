/**
 * 助理状态订阅：运行时是应用级单例，组件只订阅并渲染（切页/重挂载都不丢这一轮）。
 */
import { useSyncExternalStore } from "react";

import { assistantRuntime } from "../lib/assistant/runtime";

export function useAssistant() {
  const state = useSyncExternalStore(
    (listener) => assistantRuntime.subscribe(listener),
    () => assistantRuntime.getState(),
    () => assistantRuntime.getState(),
  );
  return { state, runtime: assistantRuntime };
}
