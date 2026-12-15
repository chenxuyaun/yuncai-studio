/**
 * 单个画布节点（借鉴 infinite-canvas `canvas-node.tsx` + Toonflow `nodeSkeleton.vue`）。
 *
 * - 节点本体在 transform 容器里（世界坐标），所以线宽/边框用 1/k 保持视觉恒定；
 * - 标题栏用 onPointerDownCapture 选中，内容区表单 stopPropagation 防止拖动画布；
 * - 连接点 hover/选中才出现，从右侧拖出连线。
 */
import { useState } from "react";
import {
  ArrowDownToLine,
  ArrowUpToLine,
  Box,
  Copy,
  Image as ImageIcon,
  LayoutGrid,
  Link2,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  StickyNote,
  Trash2,
  Type,
} from "lucide-react";
import { assetUrl } from "../../lib/api";
import type { CanvasNode } from "../../lib/canvasTypes";
import { imgFallback } from "../../lib/img-fallback";

export function CanvasNodeView({
  node,
  scale,
  selected,
  connecting,
  connectFrom,
  onSelect,
  onDragStart,
  onStartConnect,
  onFinishConnect,
  onContentChange,
  onDuplicate,
  onDelete,
  onFront,
  onBack,
  onMenu,
  onImageTools,
  onOpenSettings,
  onResizeStart,
  onPreview,
  onGenerate,
  generating,
  isBase,
}: {
  node: CanvasNode;
  scale: number;
  selected: boolean;
  connecting: boolean;
  connectFrom: string | null;
  onSelect: (additive: boolean) => void;
  onDragStart: (e: React.PointerEvent) => void;
  onStartConnect: () => void;
  onFinishConnect: () => void;
  onContentChange: (content: string) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onFront: () => void;
  onBack: () => void;
  onMenu: (e: React.MouseEvent) => void;
  /** 打开图片工具菜单（裁剪/旋转/拆分/放大）；坐标用屏幕坐标 */
  onImageTools: (e: React.MouseEvent) => void;
  /** 就地弹出节点设置（比例/模型/提示词…）；图片与文本节点有 */
  onOpenSettings: (e: React.MouseEvent) => void;
  onResizeStart: (e: React.PointerEvent) => void;
  onPreview: () => void;
  onGenerate: () => void;
  generating?: boolean;
  /** 这张图是创作台的「固定基准」：标题栏挂角标，与时间线的引用 chip 呼应 */
  isBase?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [hover, setHover] = useState(false);
  const isGroup = node.kind === "group";
  // 走 CSS 变量而不是硬编码 hex：换主题预设（中性/锌灰/云章）时节点色跟着走
  const colorVar: Record<string, string> = {
    brand: "var(--color-brand)",
    blue: "#6b8afd",
    green: "#7aa87a",
    amber: "#d9a441",
    violet: "#9b7ad4",
  };
  const accent = node.color ? colorVar[node.color] : undefined;
  const KindIcon =
    node.kind === "image"
      ? ImageIcon
      : node.kind === "text"
        ? Type
        : node.kind === "prompt"
          ? StickyNote
          : node.kind === "group"
            ? Box
            : LayoutGrid;
  const border = 1 / scale;
  const radius = 6;

  return (
    <div
      data-canvas-interactive
      data-node-id={node.id}
      className={`absolute flex flex-col overflow-hidden bg-surface shadow-sm ${
        selected ? "z-30 ring-2 ring-brand" : connecting ? "z-30 ring-2 ring-brand/60" : "z-10"
      }`}
      style={{
        left: node.x,
        top: node.y,
        width: node.width,
        height: node.height,
        border: `${border}px solid ${selected ? "var(--color-brand)" : accent ?? "var(--color-hairline)"}`,
        borderStyle: isGroup ? "dashed" : "solid",
        background: isGroup ? "color-mix(in oklch, var(--color-brand) 5%, transparent)" : undefined,
        borderRadius: radius,
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onMenu(e);
      }}
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
      onPointerDownCapture={(e) => {
        onSelect(e.shiftKey);
      }}
      onPointerDown={(e) => onDragStart(e)}
      onPointerUp={() => {
        if (connectFrom && connectFrom !== node.id) onFinishConnect();
      }}
    >
      {/* 标题栏：拖拽把手 + 连接点 */}
      <div
        className="flex h-7 shrink-0 items-center gap-1.5 border-b border-hairline bg-canvas px-2 text-[11px] text-fg"
        style={{ borderBottomWidth: border, borderBottomColor: accent }}
      >
        <span className="truncate font-medium">{node.title}</span>
        {isBase && (
          <span className="shrink-0 rounded bg-brand-soft px-1 text-[9px] text-brand" title="创作台的固定基准：后续修改默认引用这张">
            基准
          </span>
        )}
        {node.attachedTo && (
          <span className="shrink-0 rounded bg-brand-soft px-1 text-[9px] text-brand">挂随</span>
        )}
        <span className="flex shrink-0 items-center gap-0.5 text-[9px] text-fg-muted" data-node-kind-icon>
          <KindIcon size={9} />
          {node.kind}
        </span>
        {(hover || selected) && (
          <span className="ml-auto flex items-center gap-0.5">
            {(node.kind === "image" || node.kind === "text") && (
              <button
                data-canvas-interactive
                className="rounded px-0.5 text-fg-muted hover:bg-brand-soft hover:text-brand"
                title="节点设置（比例/模型/提示词…）"
                aria-label="节点设置"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenSettings(e);
                }}
              >
                <SlidersHorizontal size={11} />
              </button>
            )}
            {node.kind === "image" && node.content && (
              <button
                data-canvas-interactive
                className="rounded px-0.5 text-fg-muted hover:bg-brand-soft hover:text-brand"
                title="图片工具（裁剪/旋转/拆分/放大）"
                aria-label="图片工具"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onImageTools(e);
                }}
              >
                <Scissors size={11} />
              </button>
            )}
            {(node.kind === "image" || node.kind === "prompt") && (
              <button
                data-canvas-interactive
                className={`rounded px-0.5 hover:bg-brand-soft hover:text-brand ${
                  generating ? "animate-pulse text-brand" : "text-fg-muted"
                }`}
                title={generating ? "生成中…" : "生成图片"}
                aria-label="生成图片"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onGenerate();
                }}
              >
                <Sparkles size={11} />
              </button>
            )}
            <button
              data-canvas-interactive
              className="rounded px-0.5 text-fg-muted hover:bg-brand-soft hover:text-brand"
              title="复制节点"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onDuplicate();
              }}
            >
              <Copy size={11} />
            </button>
            <button
              data-canvas-interactive
              className="rounded px-0.5 text-fg-muted hover:bg-brand-soft hover:text-brand"
              title="置顶"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onFront();
              }}
            >
              <ArrowUpToLine size={11} />
            </button>
            <button
              data-canvas-interactive
              className="rounded px-0.5 text-fg-muted hover:bg-brand-soft hover:text-brand"
              title="置底"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onBack();
              }}
            >
              <ArrowDownToLine size={11} />
            </button>
            <button
              data-canvas-interactive
              className="rounded px-0.5 text-fg-muted hover:bg-destructive/10 hover:text-destructive"
              title="删除节点"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onDelete();
              }}
            >
              <Trash2 size={11} />
            </button>
          </span>
        )}
        <button
          data-canvas-interactive
          data-connect-handle
          className={`rounded px-1 hover:bg-brand-soft ${connecting ? "text-brand" : "text-fg-muted"}`}
          title="从此处拖出连线（也可点一下再点目标节点）"
          onPointerDown={(e) => {
            e.stopPropagation();
            onStartConnect();
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <Link2 size={12} />
        </button>
      </div>

      {/* 内容 */}
      <div
        className="min-h-0 flex-1 overflow-hidden p-2"
        onPointerDown={(e) => e.stopPropagation()}
      >
        {isGroup ? (
          <div className="flex h-full items-end justify-center p-2 text-[10px] text-fg-muted">
            分组容器 · 拖动整体移动
          </div>
        ) : node.kind === "image" && node.content ? (
          // 重绘进行中：旧图留着 + 扫光遮罩，90 秒里节点不能毫无动静（之前只有 hover 才见的小图标）
          <div className="relative h-full w-full">
            <img
              key={node.content}
              src={assetUrl(node.content)}
              onError={imgFallback}
              alt={node.title}
              className="chat-img-in h-full w-full cursor-zoom-in object-contain"
              draggable={false}
              onDoubleClick={(e) => {
                e.stopPropagation();
                onPreview();
              }}
            />
            {generating && (
              <span className="ws-skeleton absolute inset-0 flex items-center justify-center rounded-[4px] opacity-70">
                <span className="rounded-full bg-surface/90 px-2 py-0.5 text-[9px] text-fg-muted">
                  生成中…
                </span>
              </span>
            )}
          </div>
        ) : node.kind === "image" ? (
          generating ? (
            <div className="ws-skeleton h-full w-full rounded-[4px]" aria-label="生成中" />
          ) : (
            <div className="flex h-full items-center justify-center text-[10px] text-fg-muted">
              图片节点（无资产）
            </div>
          )
        ) : editing ? (
          <textarea
            data-canvas-interactive
            className="h-full w-full resize-none rounded border border-hairline bg-canvas p-1 text-[11px] leading-relaxed text-fg outline-none"
            value={node.content ?? ""}
            onChange={(e) => onContentChange(e.target.value)}
            onBlur={() => setEditing(false)}
            onPointerDown={(e) => e.stopPropagation()}
            autoFocus
          />
        ) : (
          <div
            data-canvas-interactive
            className="relative h-full w-full cursor-text overflow-auto whitespace-pre-wrap text-[11px] leading-relaxed text-fg"
            onDoubleClick={(e) => {
              e.stopPropagation();
              setEditing(true);
            }}
            onPointerDown={(e) => e.stopPropagation()}
            title="双击编辑"
          >
            {node.content || "（双击输入内容）"}
            {/* 提示词节点出图中：底部一条进度微光（新图节点要等 job 完成才出现，期间总得有个动静） */}
            {generating && (
              <span className="absolute inset-x-1 bottom-0.5 h-[3px] overflow-hidden rounded-full bg-hairline">
                <span className="ws-progress block h-full w-1/3 rounded-full bg-brand" />
              </span>
            )}
          </div>
        )}
      </div>

      {/* 底部提示词（图片节点） */}
      {node.kind === "image" && node.prompt && (
        <div className="shrink-0 truncate border-t border-hairline px-2 py-1 text-[9px] text-fg-muted" style={{ borderTopWidth: border }}>
          {node.prompt}
        </div>
      )}

      {/* 缩放手柄（右下角，1/k 保持视觉恒定） */}
      <div
        data-canvas-interactive
        data-resize-handle
        className="absolute z-20 cursor-nwse-resize"
        style={{
          right: 0,
          bottom: 0,
          width: 14 / scale,
          height: 14 / scale,
        }}
        title="拖拽缩放"
        onPointerDown={(e) => {
          e.stopPropagation();
          onResizeStart(e);
        }}
      >
        <svg
          width={14 / scale}
          height={14 / scale}
          viewBox="0 0 14 14"
          style={{ pointerEvents: "none" }}
        >
          <path
            d="M13 5 L5 13 M13 9 L9 13"
            stroke="var(--color-fg-muted)"
            strokeWidth={1 / scale}
            fill="none"
            opacity={0.75}
          />
        </svg>
      </div>

      {/* 连接目标热区：连线时整卡可点 */}
      {connectFrom && connectFrom !== node.id && (
        <button
          data-canvas-interactive
          className="absolute inset-0 z-20 cursor-crosshair bg-brand/5"
          title="连到这个节点"
          onPointerDown={(e) => {
            e.stopPropagation();
            onFinishConnect();
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <span className="sr-only">连到 {node.title}</span>
        </button>
      )}
    </div>
  );
}










