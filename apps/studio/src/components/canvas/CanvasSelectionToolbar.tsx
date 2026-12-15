/**
 * 多选浮动工具条（借鉴 infinite-canvas `canvas-selection-toolbar.tsx`）。
 *
 * 选中 ≥2 个节点时出现在画布顶部中间：对齐（左/中/右、上/中/下）、等距分布、复制、删除。
 * 位置用屏幕坐标（fixed 在画布容器内），不随缩放。
 */
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignStartVertical,
  Clapperboard,
  Copy,
  Trash2,
  X,
} from "lucide-react";

export type AlignKind =
  | "left"
  | "hcenter"
  | "right"
  | "top"
  | "vcenter"
  | "bottom";

function Btn({
  title,
  onClick,
  children,
  danger,
}: {
  title: string;
  onClick: () => void;
  children: React.ReactNode;
  danger?: boolean;
}) {
  return (
    <button
      data-canvas-interactive
      title={title}
      aria-label={title}
      className={`rounded px-1 py-1 ${
        danger ? "text-destructive hover:bg-destructive/10" : "text-fg-muted hover:bg-canvas hover:text-fg"
      }`}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
    >
      {children}
    </button>
  );
}

export function CanvasSelectionToolbar({
  count,
  onAlign,
  onDistribute,
  onDuplicate,
  onDelete,
  onClear,
  onAddToVideo,
}: {
  count: number;
  onAlign: (kind: AlignKind) => void;
  onDistribute: (axis: "h" | "v") => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onClear: () => void;
  /** 「加入视频」：把选中图片节点送去视频工作台（可选；不传则不渲染该按钮） */
  onAddToVideo?: () => void;
}) {
  if (count < 2) return null;

  return (
    <div
      data-canvas-interactive
      data-selection-toolbar
      className="absolute left-1/2 top-2 z-40 flex -translate-x-1/2 items-center gap-0.5 rounded-[6px] border border-hairline bg-surface px-1.5 py-1 shadow"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <span className="px-1.5 text-[10px] text-fg-muted">已选 {count}</span>
      <span className="mx-1 h-4 w-px bg-hairline" />
      <Btn title="左对齐" onClick={() => onAlign("left")}>
        <AlignStartVertical size={13} />
      </Btn>
      <Btn title="水平居中" onClick={() => onAlign("hcenter")}>
        <AlignCenterVertical size={13} />
      </Btn>
      <Btn title="右对齐" onClick={() => onAlign("right")}>
        <AlignEndVertical size={13} />
      </Btn>
      <Btn title="上对齐" onClick={() => onAlign("top")}>
        <AlignStartHorizontal size={13} />
      </Btn>
      <Btn title="垂直居中" onClick={() => onAlign("vcenter")}>
        <AlignCenterHorizontal size={13} />
      </Btn>
      <Btn title="下对齐" onClick={() => onAlign("bottom")}>
        <AlignEndHorizontal size={13} />
      </Btn>
      <span className="mx-1 h-4 w-px bg-hairline" />
      <Btn title="水平等距" onClick={() => onDistribute("h")}>
        <span className="px-1 text-[10px]">H↔</span>
      </Btn>
      <Btn title="垂直等距" onClick={() => onDistribute("v")}>
        <span className="px-1 text-[10px]">V↕</span>
      </Btn>
      <span className="mx-1 h-4 w-px bg-hairline" />
      <Btn title="复制选中" onClick={onDuplicate}>
        <Copy size={13} />
      </Btn>
      {onAddToVideo && (
        <Btn title="加入视频" onClick={onAddToVideo}>
          <Clapperboard size={13} />
        </Btn>
      )}
      <Btn title="删除选中" onClick={onDelete} danger>
        <Trash2 size={13} />
      </Btn>
      <Btn title="取消选择" onClick={onClear}>
        <X size={13} />
      </Btn>
    </div>
  );
}
