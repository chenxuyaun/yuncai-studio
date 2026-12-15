/**
 * 画布连线（借鉴 infinite-canvas `canvas-connections.tsx`）。
 *
 * 双 path：透明宽 16px 命中层承接点击，细可见层 pointerEvents:none。
 * 曲率随水平距离自适应，线宽用 1/k 保持视觉恒定。
 * SVG 层整层 pointerEvents:none，只在命中层上放开。
 * 选中边与「目标节点正在生成」的入边走蚂蚁线流动（edge-flow，受动效开关控制）。
 */
import type { CanvasEdge, CanvasNode } from "../../lib/canvasTypes";

export function CanvasEdges({
  edges,
  nodes,
  scale,
  selectedEdge,
  generatingNodes,
  onSelect,
}: {
  edges: CanvasEdge[];
  nodes: CanvasNode[];
  scale: number;
  selectedEdge: string | null;
  /** 正在出图的节点 id：它们的入边流动，表示「活在这条线上跑」 */
  generatingNodes?: Set<string>;
  onSelect: (id: string) => void;
}) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  return (
    <svg
      className="absolute left-0 top-0 overflow-visible"
      style={{ width: 1, height: 1, pointerEvents: "none" }}
    >
      {edges.map((edge) => {
        const from = byId.get(edge.from);
        const to = byId.get(edge.to);
        if (!from || !to) return null;
        const sx = from.x + from.width;
        const sy = from.y + from.height / 2;
        const ex = to.x;
        const ey = to.y + to.height / 2;
        const curvature = Math.max(Math.abs(ex - sx) * 0.5, 40);
        const d = `M ${sx} ${sy} C ${sx + curvature} ${sy}, ${ex - curvature} ${ey}, ${ex} ${ey}`;
        const active = selectedEdge === edge.id;
        // 目标节点在出图 = 这条线在「干活」：蚂蚁线流动（选中也流动，两者共用样式）
        const flowing = active || (generatingNodes?.has(edge.to) ?? false);
        return (
          <g key={edge.id}>
            <path
              data-canvas-interactive
              d={d}
              fill="none"
              stroke="transparent"
              strokeWidth={16 / scale}
              style={{ pointerEvents: "stroke", cursor: "pointer" }}
              onPointerDown={(e) => {
                e.stopPropagation();
                onSelect(edge.id);
              }}
            />
            <path
              d={d}
              fill="none"
              stroke={active ? "var(--color-brand)" : "var(--color-fg-muted)"}
              strokeWidth={(active ? 2.5 : 1.5) / scale}
              strokeDasharray={flowing ? `${4 / scale} ${3 / scale}` : undefined}
              className={flowing ? "edge-flow" : undefined}
              // 流动一圈 = 一个虚线周期（7/scale 世界单位）：固定像素值在缩放下会跳
              style={
                flowing
                  ? ({ pointerEvents: "none", "--edge-flow-offset": `${-7 / scale}` } as React.CSSProperties)
                  : { pointerEvents: "none" }
              }
            />
            {edge.label && (
              <g style={{ pointerEvents: "none" }}>
                <rect
                  x={(sx + ex) / 2 - (edge.label.length * 5.2 + 6) / 2}
                  y={(sy + ey) / 2 - 9 / 2}
                  width={edge.label.length * 5.2 + 6}
                  height={9}
                  rx={2}
                  fill="var(--color-surface)"
                  stroke="var(--color-hairline)"
                  strokeWidth={1 / scale}
                />
                <text
                  x={(sx + ex) / 2}
                  y={(sy + ey) / 2 + 3}
                  textAnchor="middle"
                  fontSize={7}
                  fill="var(--color-fg)"
                >
                  {edge.label}
                </text>
              </g>
            )}
            {/* 箭头 */}
            <circle
              cx={ex}
              cy={ey}
              r={3 / scale}
              fill={active ? "var(--color-brand)" : "var(--color-fg-muted)"}
              style={{ pointerEvents: "none" }}
            />
          </g>
        );
      })}
    </svg>
  );
}

