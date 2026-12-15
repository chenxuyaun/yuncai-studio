/**
 * 节点属性面板（借鉴 Toonflow 的节点检查器 / infinite-canvas 的节点设置）。
 *
 * 单选时出现在右侧：标题、提示词、内容、标签、宽高、颜色。
 * 改动即时写回画布（防抖保存由上层负责）。
 */
import { X } from "lucide-react";
import type { CanvasNode } from "../../lib/canvasTypes";

const COLORS = [
  { id: "", label: "默认", hex: "#d2d8d0" },
  { id: "brand", label: "桃红", hex: "#e87a8a" },
  { id: "blue", label: "靛蓝", hex: "#6b8afd" },
  { id: "green", label: "苔绿", hex: "#7aa87a" },
  { id: "amber", label: "琥珀", hex: "#d9a441" },
  { id: "violet", label: "紫藤", hex: "#9b7ad4" },
];

export function NodeInspector({
  node,
  onChange,
  onClose,
}: {
  node: CanvasNode;
  onChange: (patch: Partial<CanvasNode>) => void;
  onClose: () => void;
}) {
  const isImage = node.kind === "image";
  const isGroup = node.kind === "group";

  return (
    <div
      data-canvas-interactive
      data-node-inspector
      className="drawer-in-right absolute right-0 top-0 z-40 flex h-full w-[260px] flex-col border-l border-hairline bg-surface shadow-lg"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-hairline px-3">
        <span className="text-[12px] font-medium text-fg">节点属性</span>
        <span className="rounded bg-canvas px-1 text-[9px] text-fg-muted">{node.kind}</span>
        <button className="ml-auto text-fg-muted" onClick={onClose} aria-label="关闭属性面板">
          <X size={15} />
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        <label className="block">
          <span className="mb-1 block text-[10px] text-fg-muted">标题</span>
          <input
            data-field="title"
            className="h-7 w-full rounded-[6px] border border-hairline bg-canvas px-2 text-[11px] text-fg outline-none focus:border-brand"
            value={node.title}
            onChange={(e) => onChange({ title: e.target.value })}
          />
        </label>

        {(isImage || node.kind === "prompt") && (
          <label className="block">
            <span className="mb-1 block text-[10px] text-fg-muted">提示词</span>
            <textarea
              data-field="prompt"
              className="h-20 w-full resize-none rounded-[6px] border border-hairline bg-canvas p-2 text-[11px] leading-relaxed text-fg outline-none focus:border-brand"
              value={node.prompt ?? ""}
              onChange={(e) => onChange({ prompt: e.target.value })}
            />
          </label>
        )}

        {!isImage && !isGroup && (
          <label className="block">
            <span className="mb-1 block text-[10px] text-fg-muted">内容</span>
            <textarea
              data-field="content"
              className="h-28 w-full resize-none rounded-[6px] border border-hairline bg-canvas p-2 text-[11px] leading-relaxed text-fg outline-none focus:border-brand"
              value={node.content ?? ""}
              onChange={(e) => onChange({ content: e.target.value })}
            />
          </label>
        )}

        <label className="block">
          <span className="mb-1 block text-[10px] text-fg-muted">
            标签（空格分隔，可与 harness label 同名）
          </span>
          <input
            data-field="labels"
            className="h-7 w-full rounded-[6px] border border-hairline bg-canvas px-2 font-mono text-[10px] text-fg outline-none focus:border-brand"
            value={(node.labels ?? []).join(" ")}
            onChange={(e) =>
              onChange({
                labels: e.target.value.split(/\s+/).map((s) => s.trim()).filter(Boolean),
              })
            }
          />
        </label>

        <div className="flex gap-2">
          <label className="block flex-1">
            <span className="mb-1 block text-[10px] text-fg-muted">宽</span>
            <input
              data-field="width"
              type="number"
              min={120}
              max={1200}
              className="h-7 w-full rounded-[6px] border border-hairline bg-canvas px-2 text-[11px] text-fg outline-none focus:border-brand"
              value={Math.round(node.width)}
              onChange={(e) => onChange({ width: Number(e.target.value) || node.width })}
            />
          </label>
          <label className="block flex-1">
            <span className="mb-1 block text-[10px] text-fg-muted">高</span>
            <input
              data-field="height"
              type="number"
              min={80}
              max={900}
              className="h-7 w-full rounded-[6px] border border-hairline bg-canvas px-2 text-[11px] text-fg outline-none focus:border-brand"
              value={Math.round(node.height)}
              onChange={(e) => onChange({ height: Number(e.target.value) || node.height })}
            />
          </label>
        </div>

        <div>
          <span className="mb-1 block text-[10px] text-fg-muted">颜色</span>
          <div className="flex flex-wrap gap-1.5">
            {COLORS.map((c) => (
              <button
                key={c.id || "default"}
                data-color={c.id || "default"}
                aria-label={`颜色 ${c.label}`}
                title={c.label}
                className={`h-6 w-6 rounded-full border-2 ${
                  (node.color ?? "") === c.id ? "border-fg" : "border-transparent"
                }`}
                style={{ background: c.hex }}
                onClick={() => onChange({ color: c.id || undefined })}
              />
            ))}
          </div>
        </div>

        <div className="rounded-[6px] border border-hairline bg-canvas p-2 text-[9px] text-fg-muted">
          <div>id: {node.id}</div>
          <div>
            位置: {Math.round(node.x)}, {Math.round(node.y)}
          </div>
          {node.parentId && <div>分组: {node.parentId}</div>}
          {node.attachedTo && <div>挂随: {node.attachedTo}</div>}
        </div>
      </div>
    </div>
  );
}
