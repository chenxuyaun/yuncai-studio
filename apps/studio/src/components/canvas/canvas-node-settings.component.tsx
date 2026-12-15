/**
 * 节点级设置 popover（对照 infinite-canvas 的节点设置弹层）。
 *
 * 图片/文本节点悬浮工具条上的「节点设置」就地弹出：比例、模型、提示词（文本节点是正文/标题），
 * 改动即时写回画布。数据与右侧属性面板是**同一份**：两边都读写 board.nodes、
 * 走同一条 applyBoard 链路，一边改另一边立刻跟着显示，不存在两份状态打架。
 *
 * 弹层渲染在舞台层（屏幕坐标）而不是画布 transform 里 —— 与图片工具菜单同一做法，
 * 缩放画布时弹层文字不会跟着缩。
 */
import { useEffect, useState } from "react";
import { X } from "lucide-react";

import { modelProviders } from "../../lib/api";
import type { CanvasNode } from "../../lib/canvasTypes";

const RATIOS: { id: string; label: string; r: number }[] = [
  { id: "1:1", label: "1:1", r: 1 },
  { id: "4:3", label: "4:3", r: 4 / 3 },
  { id: "3:2", label: "3:2", r: 3 / 2 },
  { id: "16:9", label: "16:9", r: 16 / 9 },
  { id: "2:3", label: "2:3", r: 2 / 3 },
  { id: "3:4", label: "3:4", r: 3 / 4 },
  { id: "9:16", label: "9:16", r: 9 / 16 },
];

// 与 NodeInspector 的宽高数字边界保持一致（120..1200 / 80..900）
const MIN_WIDTH = 120;
const MAX_WIDTH = 1200;
const MIN_HEIGHT = 80;
const MAX_HEIGHT = 900;

/** 改比例时保持节点面积不变，并把宽高收进面板同款边界。 */
export function sizeForRatio(node: CanvasNode, r: number): { width: number; height: number } {
  const area = node.width * node.height;
  let width = Math.round(Math.sqrt(area * r));
  let height = Math.round(width / r);
  if (width > MAX_WIDTH) {
    width = MAX_WIDTH;
    height = Math.round(width / r);
  }
  if (height > MAX_HEIGHT) {
    height = MAX_HEIGHT;
    width = Math.round(height * r);
  }
  if (width < MIN_WIDTH) {
    width = MIN_WIDTH;
    height = Math.round(width / r);
  }
  if (height < MIN_HEIGHT) {
    height = MIN_HEIGHT;
    width = Math.round(height * r);
  }
  return { width, height };
}

/** 当前宽高比命中哪个预设（chip 高亮态由节点本身推导，不另存一份状态）。 */
function activeRatioId(node: CanvasNode): string | null {
  const r = node.width / node.height;
  const hit = RATIOS.find((item) => Math.abs(r - item.r) < 0.02);
  return hit ? hit.id : null;
}

// 模型目录整个会话拉一次就够（桌面版是本地配置文件；浏览器预览返回 null）
let modelsCache: Promise<string[]> | null = null;
function loadImageModels(): Promise<string[]> {
  if (!modelsCache) {
    modelsCache = modelProviders()
      .then((state) => {
        if (!state) return [];
        const images = state.providers.filter((provider) => provider.kind === "image");
        const list = images.length > 0 ? images : state.providers;
        return Array.from(new Set(list.map((provider) => provider.model).filter(Boolean)));
      })
      .catch(() => []);
  }
  return modelsCache;
}

export function CanvasNodeSettings({
  node,
  x,
  y,
  onChange,
  onClose,
}: {
  node: CanvasNode;
  /** 舞台内屏幕坐标（左上角） */
  x: number;
  y: number;
  /** 与 NodeInspector 同一个 patch 写回函数（applyBoard → document.commit） */
  onChange: (patch: Partial<CanvasNode>) => void;
  onClose: () => void;
}) {
  const [models, setModels] = useState<string[]>([]);
  const isImage = node.kind === "image";
  const activeRatio = isImage ? activeRatioId(node) : null;

  useEffect(() => {
    let alive = true;
    void loadImageModels().then((list) => {
      if (alive) setModels(list);
    });
    return () => {
      alive = false;
    };
  }, []);

  // Esc 关弹层（画布自己的 Esc 会顺手清选择，互不冲突）
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      data-canvas-interactive
      data-node-settings
      className="pop-in absolute z-40 flex w-[264px] flex-col overflow-hidden rounded-[8px] border border-hairline bg-surface shadow-xl"
      style={{ left: x, top: y }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-hairline px-2.5">
        <span className="text-[11px] font-medium text-fg">节点设置</span>
        <span className="rounded bg-canvas px-1 text-[9px] text-fg-muted">{node.kind}</span>
        <button
          className="ml-auto text-fg-muted hover:text-fg"
          onClick={onClose}
          aria-label="关闭节点设置"
          data-action="close-node-settings"
        >
          <X size={14} />
        </button>
      </div>

      <div className="max-h-[min(420px,60vh)] min-h-0 space-y-2.5 overflow-y-auto p-2.5">
        <label className="block">
          <span className="mb-1 block text-[10px] text-fg-muted">标题</span>
          <input
            data-field="title"
            className="h-7 w-full rounded-[6px] border border-hairline bg-canvas px-2 text-[11px] text-fg outline-none focus:border-brand"
            value={node.title}
            onChange={(event) => onChange({ title: event.target.value })}
          />
        </label>

        {isImage && (
          <div>
            <span className="mb-1 block text-[10px] text-fg-muted">比例（改画框形状，保持面积）</span>
            <div className="flex flex-wrap gap-1">
              {RATIOS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  data-ratio={item.id}
                  aria-pressed={activeRatio === item.id}
                  onClick={() => onChange(sizeForRatio(node, item.r))}
                  className={`rounded-[5px] border px-1.5 py-0.5 text-[10px] ${
                    activeRatio === item.id
                      ? "border-brand bg-brand-soft text-brand"
                      : "border-hairline text-fg-muted hover:border-brand/50 hover:text-fg"
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {isImage && (
          <label className="block">
            <span className="mb-1 block text-[10px] text-fg-muted">
              模型（下单草稿与导出会带上；可自由填写）
            </span>
            <input
              data-field="model"
              list="canvas-node-model-options"
              placeholder={models.length === 0 ? "例如 flux-1.1-pro（模型中心配了会出现在下拉）" : "选择或输入模型名"}
              className="h-7 w-full rounded-[6px] border border-hairline bg-canvas px-2 font-mono text-[10px] text-fg outline-none focus:border-brand placeholder:font-sans"
              value={node.model ?? ""}
              onChange={(event) => onChange({ model: event.target.value || undefined })}
            />
            <datalist id="canvas-node-model-options">
              {models.map((model) => (
                <option key={model} value={model} />
              ))}
            </datalist>
          </label>
        )}

        {isImage && (
          <label className="block">
            <span className="mb-1 block text-[10px] text-fg-muted">提示词</span>
            <textarea
              data-field="prompt"
              className="h-16 w-full resize-none rounded-[6px] border border-hairline bg-canvas p-2 text-[11px] leading-relaxed text-fg outline-none focus:border-brand"
              value={node.prompt ?? ""}
              onChange={(event) => onChange({ prompt: event.target.value })}
            />
          </label>
        )}

        {!isImage && (
          <label className="block">
            <span className="mb-1 block text-[10px] text-fg-muted">正文</span>
            <textarea
              data-field="content"
              className="h-20 w-full resize-none rounded-[6px] border border-hairline bg-canvas p-2 text-[11px] leading-relaxed text-fg outline-none focus:border-brand"
              value={node.content ?? ""}
              onChange={(event) => onChange({ content: event.target.value })}
            />
          </label>
        )}

        <p className="text-[9px] leading-relaxed text-fg-muted">
          改动即时写回画布；右侧属性面板与本弹层共用同一份节点状态，一边改另一边跟着变。
        </p>
      </div>
    </div>
  );
}
