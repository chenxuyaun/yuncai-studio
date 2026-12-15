/**
 * 画布小地图（借鉴 infinite-canvas `canvas-mini-map.tsx`）。
 *
 * world → minimap 线性映射：先算所有节点的包围盒与当前视口，取并集作为「内容范围」，
 * 再等比缩放进 176×112 的框里。点击小地图把视口中心移到该世界点。
 */
import type { CanvasNode, Viewport } from "../../lib/canvasTypes";

const W = 176;
const H = 112;
const PAD = 24;

export function CanvasMiniMap({
  nodes,
  viewport,
  size,
  generatingNodes,
  onJump,
}: {
  nodes: CanvasNode[];
  viewport: Viewport;
  size: { w: number; h: number };
  /** 正在出图的节点：小地图上呼吸提示（大画布里跑图时不用找半天） */
  generatingNodes?: Set<string>;
  onJump: (world: { x: number; y: number }) => void;
}) {
  // 当前视口在世界坐标里的矩形
  const vx = -viewport.x / viewport.k;
  const vy = -viewport.y / viewport.k;
  const vw = size.w / viewport.k;
  const vh = size.h / viewport.k;

  let minX = vx;
  let minY = vy;
  let maxX = vx + vw;
  let maxY = vy + vh;
  for (const n of nodes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + n.width);
    maxY = Math.max(maxY, n.y + n.height);
  }
  const spanX = Math.max(maxX - minX, 1);
  const spanY = Math.max(maxY - minY, 1);
  const scale = Math.min((W - PAD * 2) / spanX, (H - PAD * 2) / spanY);
  const tx = (x: number) => (x - minX) * scale + PAD;
  const ty = (y: number) => (y - minY) * scale + PAD;

  return (
    <div
      data-canvas-interactive
      data-canvas-minimap
      className="absolute bottom-3 right-3 z-30 overflow-hidden rounded-[6px] border border-hairline bg-surface/95 shadow"
      style={{ width: W, height: H }}
      onPointerDown={(e) => e.stopPropagation()}
      title="小地图：点击跳到该位置"
    >
      <svg
        width={W}
        height={H}
        onPointerDown={(e) => {
          e.stopPropagation();
          const rect = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
          const mx = e.clientX - rect.left;
          const my = e.clientY - rect.top;
          onJump({ x: (mx - PAD) / scale + minX, y: (my - PAD) / scale + minY });
        }}
        style={{ cursor: "crosshair" }}
      >
        {nodes.map((n) => (
          <rect
            key={n.id}
            x={tx(n.x)}
            y={ty(n.y)}
            width={Math.max(2, n.width * scale)}
            height={Math.max(2, n.height * scale)}
            rx={1}
            fill={n.kind === "image" ? "var(--color-brand)" : "var(--color-fg-muted)"}
            opacity={0.8}
            className={generatingNodes?.has(n.id) ? "ws-pulse" : undefined}
          />
        ))}
        <rect
          x={tx(vx)}
          y={ty(vy)}
          width={Math.max(4, vw * scale)}
          height={Math.max(4, vh * scale)}
          fill="none"
          stroke="var(--color-fg)"
          strokeWidth={1}
          strokeDasharray="3 2"
        />
      </svg>
    </div>
  );
}

