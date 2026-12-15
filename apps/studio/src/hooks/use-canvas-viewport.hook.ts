/**
 * 视口层：缩放、适应窗口、容器尺寸。
 *
 * 视口跟着画布文档走（`board.viewport`），所以这里只做「算新值 + 交给 commit」。
 * 容器尺寸单独存 state：小地图和框选都按真实像素算，不读 DOM。
 */
import { useCallback, useEffect, useRef, useState } from "react";

import type { CanvasBoard, CanvasNode, Viewport } from "../lib/canvasTypes";

export type CanvasViewport = ReturnType<typeof useCanvasViewport>;

const MIN_SCALE = 0.2;
const MAX_SCALE = 4;
const VIEWPORT_PADDING = 80;

export function useCanvasViewport(
  board: CanvasBoard,
  commit: (next: CanvasBoard, immediate?: boolean) => void,
) {
  const [canvasSize, setCanvasSize] = useState({ w: 800, h: 600 });
  const containerRef = useRef<HTMLDivElement>(null);
  const boardRef = useRef(board);
  useEffect(() => {
    boardRef.current = board;
  }, [board]);

  // 容器尺寸：ResizeObserver 比监听 window.resize 准（侧栏折叠也算）
  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const apply = () => setCanvasSize({ w: element.clientWidth, h: element.clientHeight });
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const setViewport = useCallback(
    (viewport: Viewport) => commit({ ...boardRef.current, viewport }),
    [commit],
  );

  /** 以容器中心为锚点缩放。 */
  const zoomBy = (factor: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    const centerX = (rect?.width ?? 800) / 2;
    const centerY = (rect?.height ?? 600) / 2;
    const viewport = boardRef.current.viewport;
    const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, viewport.k * factor));
    const worldX = (centerX - viewport.x) / viewport.k;
    const worldY = (centerY - viewport.y) / viewport.k;
    setViewport({ x: centerX - worldX * scale, y: centerY - worldY * scale, k: scale });
  };

  /** 适应窗口：把所有节点包进视口（留 80px 边距）。 */
  const fitView = () => {
    const nodes = boardRef.current.nodes;
    if (nodes.length === 0) {
      setViewport({ x: 0, y: 0, k: 1 });
      return;
    }
    const rect = containerRef.current?.getBoundingClientRect();
    const width = rect?.width ?? 800;
    const height = rect?.height ?? 600;
    const minX = Math.min(...nodes.map((node) => node.x));
    const minY = Math.min(...nodes.map((node) => node.y));
    const maxX = Math.max(...nodes.map((node) => node.x + node.width));
    const maxY = Math.max(...nodes.map((node) => node.y + node.height));
    const scale = Math.min(
      1,
      Math.max(
        MIN_SCALE,
        Math.min(width / (maxX - minX + VIEWPORT_PADDING), height / (maxY - minY + VIEWPORT_PADDING)),
      ),
    );
    setViewport({
      x: width / 2 - ((minX + maxX) / 2) * scale,
      y: height / 2 - ((minY + maxY) / 2) * scale,
      k: scale,
    });
  };

  /** 把某个节点居中显示（搜索结果跳转用）。 */
  const centerOn = (node: CanvasNode) => {
    const viewport = boardRef.current.viewport;
    setViewport({
      x: canvasSize.w / 2 - (node.x + node.width / 2) * viewport.k,
      y: canvasSize.h / 2 - (node.y + node.height / 2) * viewport.k,
      k: viewport.k,
    });
  };

  /** 屏幕坐标 → 世界坐标（节点落点、框选、右键菜单位置共用）。 */
  const toWorld = (clientX: number, clientY: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    const viewport = boardRef.current.viewport;
    if (!rect) return { x: clientX, y: clientY };
    return {
      x: (clientX - rect.left - viewport.x) / viewport.k,
      y: (clientY - rect.top - viewport.y) / viewport.k,
    };
  };

  return {
    canvasSize,
    centerOn,
    containerRef,
    fitView,
    setViewport,
    toWorld,
    viewport: board.viewport,
    zoomBy,
  };
}
