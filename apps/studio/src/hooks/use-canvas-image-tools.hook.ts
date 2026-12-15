/**
 * 画布图片工具：裁剪 / 旋转 / 拆分 / 放大。
 *
 * 分工：
 * - 本 hook 管状态与落板（替换内容、派生节点、选中、提示）；
 * - 真正的像素变换在 Rust（`image_transform`），前端不碰文件，见 `api-image-tools`。
 *
 * 所有操作都走 `commit`，所以天然进撤销栈（`use-canvas-document` 会在提交前压快照）。
 */
import { useCallback, useRef, useState } from "react";

import { imageTransform, type ImageOp, type ImagePiece } from "../lib/api-image-tools";
import { createNode, type CanvasBoard, type CanvasNode } from "../lib/canvasTypes";

export type ImageToolId = "crop" | "split" | "upscale";

type Deps = {
  boardRef: React.MutableRefObject<CanvasBoard>;
  commit: (next: CanvasBoard, immediate?: boolean) => void;
  setNotice: (message: string | null) => void;
  setSelected: (ids: Set<string>) => void;
};

/** 让节点长宽比跟新图一致（既不改得太大，也不把内容压扁）。 */
function fitSize(width: number, height: number, max = 360): { width: number; height: number } {
  const scale = max / Math.max(width, height, 1);
  return {
    width: Math.max(40, Math.round(width * scale)),
    height: Math.max(40, Math.round(height * scale)),
  };
}

export function useCanvasImageTools({ boardRef, commit, setNotice, setSelected }: Deps) {
  const [dialog, setDialog] = useState<ImageToolId | null>(null);
  const [target, setTarget] = useState<CanvasNode | null>(null);
  const targetIdRef = useRef<string | null>(null);
  const [busy, setBusy] = useState(false);

  const findTarget = useCallback(
    (nodeId: string | null): CanvasNode | null => {
      if (!nodeId) return null;
      const node = boardRef.current.nodes.find((item) => item.id === nodeId);
      return node && node.kind === "image" && node.content ? node : null;
    },
    [boardRef],
  );

  const begin = useCallback(
    (nodeId: string, tool: ImageToolId) => {
      const node = findTarget(nodeId);
      if (!node) {
        setNotice("这个节点还没有图片");
        return;
      }
      setTarget(node);
      targetIdRef.current = nodeId;
      setDialog(tool);
    },
    [findTarget, setNotice],
  );

  const close = useCallback(() => {
    setDialog(null);
    setTarget(null);
    targetIdRef.current = null;
  }, []);

  /** 用变换结果替换原节点内容，并把节点尺寸调成新图比例。 */
  const replaceWith = useCallback(
    (node: CanvasNode, piece: ImagePiece, tag: string) => {
      const size = fitSize(piece.width, piece.height);
      const next = boardRef.current.nodes.map((item) =>
        item.id === node.id
          ? {
              ...item,
              content: piece.path,
              width: size.width,
              height: size.height,
              labels: [...(item.labels ?? []).filter((label) => !label.startsWith("image-tool:")), `image-tool:${tag}`],
            }
          : item,
      );
      commit({ ...boardRef.current, nodes: next });
    },
    [boardRef, commit],
  );

  const run = useCallback(
    async (op: ImageOp) => {
      const node = findTarget(targetIdRef.current);
      if (!node?.content) return;
      setBusy(true);
      try {
        const pieces = await imageTransform(node.content, op);
        if (pieces.length === 0) {
          setNotice("变换没有返回结果");
          return;
        }
        const tag = op.kind;
        if (pieces.length === 1) {
          replaceWith(node, pieces[0], tag);
          setNotice(
            tag === "rotate"
              ? "已旋转 90°（可撤销）"
              : tag === "crop"
                ? "已裁剪（可撤销）"
                : "已放大（本地插值，可撤销）",
          );
        } else {
          // 拆分：每块各成一个图片节点，排在源节点右侧，并从源节点连一条「拆分」边
          const gap = 20;
          const cell = 200;
          const columns = op.kind === "split" ? op.columns : 2;
          const sizes = pieces.map((piece) => fitSize(piece.width, piece.height, cell));
          const originX = node.x + node.width + 56;
          const originY = node.y;
          const cellW = Math.max(...sizes.map((size) => size.width)) + gap;
          const cellH = Math.max(...sizes.map((size) => size.height)) + gap;
          const nodes = pieces.map((piece, index) =>
            createNode(
              "image",
              originX + (index % columns) * cellW,
              originY + Math.floor(index / columns) * cellH,
              {
                content: piece.path,
                prompt: node.prompt,
                title: `${node.title} · ${index + 1}`,
                width: sizes[index].width,
                height: sizes[index].height,
                labels: [`image-tool:split`, ...(node.labels ?? [])],
              },
            ),
          );
          const edges = nodes.map((created) => ({
            id: `edge-${node.id}-${created.id}`,
            from: node.id,
            to: created.id,
            label: "拆分",
          }));
          commit(
            {
              ...boardRef.current,
              nodes: [...boardRef.current.nodes, ...nodes],
              edges: [...boardRef.current.edges, ...edges],
            },
            true,
          );
          setSelected(new Set(nodes.map((created) => created.id)));
          setNotice(`已拆成 ${nodes.length} 块（可撤销）`);
        }
        close();
      } catch (error) {
        setNotice(String(error));
      } finally {
        setBusy(false);
      }
    },
    [boardRef, close, commit, findTarget, replaceWith, setNotice, setSelected],
  );

  const rotate = useCallback(
    (nodeId: string, degrees: number) => {
      const node = findTarget(nodeId);
      if (!node) return;
      targetIdRef.current = nodeId;
      setTarget(node);
      void run({ kind: "rotate", degrees });
    },
    [findTarget, run],
  );

  const crop = useCallback(
    (rect: { x: number; y: number; width: number; height: number }) =>
      run({ kind: "crop", ...rect }),
    [run],
  );

  const split = useCallback(
    (rows: number, columns: number) => run({ kind: "split", rows, columns }),
    [run],
  );

  const upscale = useCallback((factor: number) => run({ kind: "upscale", factor }), [run]);

  return { begin, busy, close, crop, dialog, rotate, run, split, target, upscale };
}

export type CanvasImageTools = ReturnType<typeof useCanvasImageTools>;
