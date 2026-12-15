/**
 * 协作页数据 hook。
 *
 * 复用任务页的真实服务 harness-pipeline.service（listPipelines / startPipeline），
 * 每 5 秒刷新一次状态，组件卸载时清定时器。不缓存、不造假数据：
 * 连不上 / 没数据都如实反映到 error / pipelines。
 */
import { useCallback, useEffect, useRef, useState } from "react";

import {
  listPipelines,
  startPipeline,
  type PipelineView,
} from "../../lib/harness-pipeline.service";

const REFRESH_MS = 5000;

/**
 * 把「连不上引擎」翻成人话。
 * 浏览器预览 / 引擎没起时 fetch 抛的是裸 `TypeError: Failed to fetch`，
 * 直接贴到页面上只会让人以为界面坏了，也说不清该点哪里。
 */
function friendlyError(cause: unknown): string {
  const text = cause instanceof Error ? cause.message : String(cause);
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(text)) {
    return "连不上 harness 引擎（127.0.0.1:8795）：先启动本机引擎或打开任务页，再回来刷新。";
  }
  return text;
}

export function useCollabPipelines() {
  const [pipelines, setPipelines] = useState<PipelineView[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const mounted = useRef(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await listPipelines();
      if (!mounted.current) return;
      setPipelines(data);
      setError(null);
    } catch (cause) {
      if (!mounted.current) return;
      setError(friendlyError(cause));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    const initTimer = window.setTimeout(() => void load(), 0);
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => {
      mounted.current = false;
      window.clearTimeout(initTimer);
      clearInterval(timer);
    };
  }, [load]);

  /** 用一段 JSON spec 真正启动一条流水线；成功 / 失败都如实写进 notice / error。 */
  const start = useCallback(
    async (spec: unknown) => {
      setStarting(true);
      setError(null);
      setNotice(null);
      try {
        const result = await startPipeline(spec, {});
        const failed = (result.started ?? []).filter((item) => item.error);
        if (failed.length > 0) {
          setNotice(
            `已建 ${result.id}，但入队有失败：${failed
              .map((item) => `${item.node}：${item.error}`)
              .join("；")}`,
          );
        } else {
          setNotice(`已启动流水线 ${result.id}（首批入队 ${result.started?.length ?? 0} 个节点）`);
        }
        await load();
        return true;
      } catch (cause) {
        setError(friendlyError(cause));
        return false;
      } finally {
        setStarting(false);
      }
    },
    [load],
  );

  return {
    pipelines,
    loading,
    error,
    notice,
    starting,
    setError,
    setNotice,
    load,
    start,
  };
}
