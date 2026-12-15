/**
 * 导出层：画布 JSON / PNG / harness 任务草稿 / 直接下单。
 *
 * 「任务草稿」和「下单」共用 `buildTaskMarkdown`，避免两处格式漂移：
 * harness 只认 `yaml acceptance` 块，格式一错它就直接拒绝。
 */
import {
  getAppInfo,
  harnessOrder,
  inTauri,
  pickSavePath,
  pickTextPath,
  writeBytes,
  writeText,
} from "../lib/api";
import { buildTaskMarkdown } from "../lib/canvas-task-markdown.service";
import type { CanvasBoard } from "../lib/canvasTypes";

type Options = {
  boardName: string;
  boardRef: React.MutableRefObject<CanvasBoard>;
  selected: Set<string>;
  setNotice: (message: string | null) => void;
};

export type CanvasExport = ReturnType<typeof useCanvasExport>;

export function useCanvasExport({ boardName, boardRef, selected, setNotice }: Options) {
  /** 导出画布 JSON（人可读）。 */
  const exportBoardJson = async () => {
    const path = await pickTextPath(`${boardName}.json`);
    if (!path) return;
    await writeText(path, JSON.stringify(boardRef.current, null, 2));
    setNotice("已导出画布 JSON");
  };

  /** 导出整张画布为 PNG（2 倍图，不带网格背景）。 */
  const exportPng = async () => {
    if (boardRef.current.nodes.length === 0) {
      setNotice("画布是空的");
      return;
    }
    try {
      // 动态 import：导出才用到 Canvas2D 绘制，进首屏没必要
      const { boardToPng } = await import("../lib/canvasExport");
      const { blob, width, height } = await boardToPng(boardRef.current, 2);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const target = await pickSavePath(`${boardName}.png`);
      if (!target) return;
      await writeBytes(target, bytes);
      setNotice(`已导出 PNG（${width}×${height}，${Math.round(bytes.length / 1024)} KB）`);
    } catch (error) {
      setNotice(`导出失败：${String(error)}`);
    }
  };

  /** Step 4：将单个可编辑画板（group）合成为高清成品 PNG。 */
  const exportGroupPng = async (groupId: string) => {
    try {
      const { groupToPng } = await import("../lib/canvasExport");
      const { blob, width, height } = await groupToPng(boardRef.current, groupId, 2);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const target = await pickSavePath(`${boardName}-画板.png`);
      if (!target) return;
      await writeBytes(target, bytes);
      setNotice(`已导出画板成品 PNG（${width}×${height}）`);
    } catch (error) {
      setNotice(`导出画板失败：${String(error)}`);
    }
  };

  /** 导出 harness 任务草稿（选中节点优先，没选中就用整张画布）。 */
  const exportHarnessTask = async () => {
    const markdown = buildTaskMarkdown(boardRef.current, selected, boardName);
    if (!markdown) {
      setNotice("没有可导出的节点");
      return;
    }
    const path = await pickTextPath(`${boardName}-task.md`);
    if (!path) return;
    await writeText(path, markdown);
    setNotice("已导出 harness 任务草稿（含 acceptance 块）");
  };

  /** 直接下单给 harness（需要桌面版；模型配在设置 → 模型服务）。 */
  const orderHarnessTask = async () => {
    if (!inTauri) {
      setNotice("下单需要桌面版（Tauri）");
      return;
    }
    const markdown = buildTaskMarkdown(boardRef.current, selected, boardName);
    if (!markdown) {
      setNotice("没有可下单的节点");
      return;
    }
    try {
      const info = await getAppInfo();
      const dataDir = info?.dataDir ?? "云章";
      const result = await harnessOrder({
        goal: markdown,
        workspace: `${dataDir}\\boards`,
        maxRounds: 3,
      });
      if (result.error) {
        setNotice(`下单失败：${result.error}`);
        return;
      }
      setNotice(result.queued ? "已下单（排队中）" : `已下单：${result.run ?? "已提交"}`);
    } catch (error) {
      setNotice(String(error));
    }
  };

  return { exportBoardJson, exportGroupPng, exportHarnessTask, exportPng, orderHarnessTask };
}
