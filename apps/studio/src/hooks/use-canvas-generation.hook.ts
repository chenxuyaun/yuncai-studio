/**
 * 出图层：画布内生成图片 + 媒体桥状态。
 *
 * 走本地媒体桥（8792）提交任务再轮询结果：桥只是队列，真正出图的是
 * 远端 worker（Tailscale 里的 muse）。worker 离线时任务会一直排队，
 * 所以这里最多等 90 秒就给出可操作的提示，而不是让用户干等。
 */
import { useCallback, useEffect, useState } from "react";

import {
  bridgeStatus,
  inTauri,
  pickSavePath,
  pollJobs,
  saveAs,
  submitJob,
  type BridgeDiagnostics,
} from "../lib/api";
import { createNode, type CanvasBoard, type CanvasNode } from "../lib/canvasTypes";

const GENERATE_TIMEOUT_MS = 90_000;
const POLL_INTERVAL_MS = 1_200;
const BRIDGE_REFRESH_MS = 60_000;
const nowMs = () => Date.now();

type Options = {
  boardRef: React.MutableRefObject<CanvasBoard>;
  commit: (next: CanvasBoard, immediate?: boolean) => void;
  setNotice: (message: string | null) => void;
  setSelected: (ids: Set<string>) => void;
  defaults?: { ratio?: string; longEdge?: number };
};

export type CanvasGeneration = ReturnType<typeof useCanvasGeneration>;

export function useCanvasGeneration({ boardRef, commit, setNotice, setSelected, defaults }: Options) {
  const [bridge, setBridge] = useState<BridgeDiagnostics | null>(null);
  const [generating, setGenerating] = useState<Set<string>>(new Set());

  const refreshBridge = useCallback(async () => {
    try {
      setBridge(await bridgeStatus());
    } catch {
      setBridge(null);
    }
  }, []);

  useEffect(() => {
    const initTimer = window.setTimeout(() => void refreshBridge(), 0);
    const timer = setInterval(() => void refreshBridge(), BRIDGE_REFRESH_MS);
    return () => {
      window.clearTimeout(initTimer);
      clearInterval(timer);
    };
  }, [refreshBridge]);

  const markGenerating = (nodeId: string, on: boolean) => {
    setGenerating((previous) => {
      const next = new Set(previous);
      if (on) next.add(nodeId);
      else next.delete(nodeId);
      return next;
    });
  };

  const pollJobResult = async (jobId: string): Promise<string | null> => {
    const startedAt = nowMs();
    while (nowMs() - startedAt < GENERATE_TIMEOUT_MS) {
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
      const jobs = (await pollJobs()) ?? [];
      const job = jobs.find((item) => item.id === jobId);
      if (!job) continue;
      if (job.status === "完成" && job.resultPath) {
        return job.resultPath;
      }
      if (job.status === "失败") {
        setNotice(`生成失败：${job.message ?? "未知原因"}（媒体桥 worker 离线时会这样）`);
        return null;
      }
      if (job.status === "已取消") {
        setNotice("任务已取消");
        return null;
      }
    }
    setNotice("生成超时（90 秒）——多半是媒体桥 worker 离线，跑 scripts/check-bridge.ps1 看看");
    return null;
  };

  /**
   * 给节点出图。
   *
   * - image 节点：用它的提示词重绘，替换 content
   * - prompt 节点：生成一张新图片节点，并从提示词连一条边
   */
  const generateForNode = async (nodeId: string) => {
    if (!inTauri) {
      setNotice("生成需要桌面版（Tauri）");
      return;
    }
    const node = boardRef.current.nodes.find((item) => item.id === nodeId);
    if (!node) return;
    const prompt = (node.prompt || (node.kind === "prompt" ? node.content : "") || "").trim();
    if (!prompt) {
      setNotice("这个节点没有提示词");
      return;
    }
    markGenerating(nodeId, true);
    try {
      const ratio = defaults?.ratio || "3:2";
      const longEdge = defaults?.longEdge ?? 1024;
      const ids = await submitJob({ prompt, ratio, longEdge, count: 1 });
      if (!ids || ids.length === 0) {
        setNotice("提交失败：没有返回任务 id");
        return;
      }
      const resultPath = await pollJobResult(ids[0]);
      if (resultPath) {
        applyGeneratedImage(nodeId, node, resultPath, prompt);
      }
    } catch (error) {
      setNotice(String(error));
    } finally {
      markGenerating(nodeId, false);
    }
  };

  /** Step 3：对图片节点执行局部遮罩（Mask）重绘，派生新节点并连线。 */
  const inpaintNode = async (nodeId: string, prompt: string, maskImage: string) => {
    if (!inTauri) {
      setNotice("局部重绘需要桌面版（Tauri）");
      return;
    }
    const node = boardRef.current.nodes.find((item) => item.id === nodeId);
    if (!node || node.kind !== "image" || !node.content) {
      setNotice("该节点没有可重绘的图片");
      return;
    }
    markGenerating(nodeId, true);
    try {
      const ratio = defaults?.ratio || "3:2";
      const longEdge = defaults?.longEdge ?? 1024;
      const ids = await submitJob({
        prompt,
        ratio,
        longEdge,
        count: 1,
        sourceImage: node.content,
        maskImage,
      });
      if (!ids || ids.length === 0) {
        setNotice("提交失败：没有返回任务 id");
        return;
      }
      const resultPath = await pollJobResult(ids[0]);
      if (resultPath) {
        const current = boardRef.current;
        const edited = createNode("image", node.x + node.width + 40, node.y, {
          content: resultPath,
          prompt,
          title: `局部重绘：${prompt.slice(0, 16)}`,
        });
        commit(
          {
            ...current,
            nodes: [...current.nodes, edited],
            edges: [
              ...current.edges,
              { id: `edge-${node.id}-${edited.id}`, from: node.id, to: edited.id, label: "局部重绘" },
            ],
          },
          true,
        );
        setSelected(new Set([edited.id]));
        setNotice("局部重绘完成并写入画布");
      }
    } catch (error) {
      setNotice(String(error));
    } finally {
      markGenerating(nodeId, false);
    }
  };

  /** 把出图结果写回画布：image 节点替换内容，prompt 节点派生出新图片节点 + 连线。 */
  const applyGeneratedImage = (nodeId: string, node: CanvasNode, path: string, prompt: string) => {
    const current = boardRef.current;
    if (node.kind === "image") {
      commit({
        ...current,
        nodes: current.nodes.map((item) => (item.id === nodeId ? { ...item, content: path } : item)),
      });
    } else {
      const host = current.nodes.find((item) => item.id === nodeId);
      if (!host) return;
      const image = createNode("image", host.x + host.width + 40, host.y, {
        content: path,
        prompt,
        title: prompt.slice(0, 20),
      });
      commit(
        {
          ...current,
          nodes: [...current.nodes, image],
          edges: [...current.edges, { id: `edge-${host.id}-${image.id}`, from: host.id, to: image.id }],
        },
        true,
      );
      setSelected(new Set([image.id]));
    }
    setNotice("已生成并写入画布");
  };

  /** 图片节点另存为本地文件。 */
  const saveImageNode = async (nodeId: string) => {
    const node = boardRef.current.nodes.find((item) => item.id === nodeId);
    if (!node || node.kind !== "image" || !node.content) {
      setNotice("该节点没有可保存的图片");
      return;
    }
    const target = await pickSavePath(`${node.title || "画布节点"}.png`);
    if (!target) return;
    try {
      await saveAs(node.content, target);
      setNotice("已另存为图片");
    } catch (error) {
      setNotice(String(error));
    }
  };

  return { bridge, generateForNode, generating, inpaintNode, refreshBridge, saveImageNode };
}
