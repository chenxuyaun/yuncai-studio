/**
 * 无限画布纯视图层（借鉴 infinite-canvas `components/canvas/infinite-canvas.tsx`）。
 *
 * 只做三件事：单一 transform 容器、CSS 取模网格、wheel 缩放 + pan。
 * 交互状态（节点拖拽/框选/连线）由编排层 CanvasPage 通过回调接管。
 *
 * 关键点：
 * - 缩放锚点保持鼠标下的世界点不动（调研里的公式）；
 * - 网格用 background-position 取模，不生成任何 DOM 网格线；
 * - setPointerCapture + window 级 pointermove，指针移出画布仍能 pan。
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { Viewport } from "../../lib/canvasTypes";

const MIN_K = 0.2;
const MAX_K = 4;
const GRID = 24;

export function screenToWorld(clientX: number, clientY: number, rect: DOMRect, vp: Viewport) {
  return {
    x: (clientX - rect.left - vp.x) / vp.k,
    y: (clientY - rect.top - vp.y) / vp.k,
  };
}

export function InfiniteCanvas({
  viewport,
  onViewport,
  onBackgroundPointerDown,
  onBackgroundPointerMove,
  onBackgroundPointerUp,
  onWheelAt,
  children,
}: {
  viewport: Viewport;
  onViewport: (vp: Viewport) => void;
  onBackgroundPointerDown?: (e: React.PointerEvent<HTMLDivElement>) => void;
  onBackgroundPointerMove?: (e: React.PointerEvent<HTMLDivElement>) => void;
  onBackgroundPointerUp?: (e: React.PointerEvent<HTMLDivElement>) => void;
  onWheelAt?: (worldX: number, worldY: number, nextK: number) => void;
  children: ReactNode;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const vpRef = useRef(viewport);
  useEffect(() => {
    vpRef.current = viewport;
  }, [viewport]);
  const [panning, setPanning] = useState(false);
  const panRef = useRef<{ startX: number; startY: number; originX: number; originY: number } | null>(
    null,
  );
  const rafRef = useRef<number | null>(null);
  const nextVpRef = useRef<Viewport | null>(null);

  const flushViewport = useCallback(() => {
    rafRef.current = null;
    if (nextVpRef.current) {
      onViewport(nextVpRef.current);
      nextVpRef.current = null;
    }
  }, [onViewport]);

  // wheel：非侵入式监听（passive:false 才能 preventDefault，React 的 onWheel 是 passive 的）
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const handler = (event: WheelEvent) => {
      event.preventDefault();
      const rect = el.getBoundingClientRect();
      const v = vpRef.current;
      const factor = Math.pow(1.1, -event.deltaY / 100);
      const nextK = Math.min(MAX_K, Math.max(MIN_K, v.k * factor));
      if (nextK === v.k) return;
      const mouseX = event.clientX - rect.left;
      const mouseY = event.clientY - rect.top;
      const worldX = (mouseX - v.x) / v.k;
      const worldY = (mouseY - v.y) / v.k;
      const next: Viewport = {
        x: mouseX - worldX * nextK,
        y: mouseY - worldY * nextK,
        k: nextK,
      };
      onWheelAt?.(worldX, worldY, nextK);
      nextVpRef.current = next;
      if (rafRef.current === null) rafRef.current = requestAnimationFrame(flushViewport);
    };
    el.addEventListener("wheel", handler, { passive: false });
    return () => {
      el.removeEventListener("wheel", handler);
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [flushViewport, onWheelAt]);

  // window 级 pointermove/up：pan 时指针移出画布也跟着走
  useEffect(() => {
    // 注意：不能只在 pan 时才回调 —— 节点拖拽 / 缩放手柄 / 框选也靠这两个回调推进。
    const asPointerEvent = (type: string, event: PointerEvent) =>
      new PointerEvent(type, {
        clientX: event.clientX,
        clientY: event.clientY,
        bubbles: true,
      }) as unknown as React.PointerEvent<HTMLDivElement>;

    const move = (event: PointerEvent) => {
      const p = panRef.current;
      if (p) {
        const next: Viewport = {
          ...vpRef.current,
          x: p.originX + (event.clientX - p.startX),
          y: p.originY + (event.clientY - p.startY),
        };
        nextVpRef.current = next;
        if (rafRef.current === null) rafRef.current = requestAnimationFrame(flushViewport);
      }
      onBackgroundPointerMove?.(asPointerEvent("pointermove", event));
    };
    const up = (event: PointerEvent) => {
      if (panRef.current) setPanning(false);
      panRef.current = null;
      onBackgroundPointerUp?.(asPointerEvent("pointerup", event));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
  }, [flushViewport, onBackgroundPointerMove, onBackgroundPointerUp]);

  const gridSize = GRID * viewport.k;
  const gx = viewport.x % gridSize;
  const gy = viewport.y % gridSize;

  return (
    <div
      ref={containerRef}
      data-canvas-surface
      className="absolute inset-0 overflow-hidden bg-canvas"
      style={{
        backgroundImage:
          // 用主题 token（见 index.css 的 --canvas-grid-dot）：深色主题下也看得见。
          "radial-gradient(circle, var(--canvas-grid-dot) 1px, transparent 1px)",
        backgroundSize: `${gridSize}px ${gridSize}px`,
        backgroundPosition: `${gx}px ${gy}px`,
        touchAction: "none",
        cursor: panning ? "grabbing" : "default",
      }}
      onPointerDown={(event) => {
        // 只在背景（不是节点/浮层）上启动 pan；编排层可覆盖这个判断
        if (event.button !== 0 && event.button !== 1) return;
        const target = event.target as HTMLElement;
        if (target.closest("[data-canvas-interactive]")) return;
        onBackgroundPointerDown?.(event);
        panRef.current = {
          startX: event.clientX,
          startY: event.clientY,
          originX: viewport.x,
          originY: viewport.y,
        };
        setPanning(true);
        (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
      }}
    >
      <div
        className="absolute left-0 top-0 origin-top-left"
        style={{
          transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.k})`,
          width: 1,
          height: 1,
        }}
      >
        {children}
      </div>
    </div>
  );
}


