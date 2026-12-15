/**
 * 协作启动台：选模式 → 填 spec → 真正 startPipeline。
 *
 * 模式来自 Codeg 多智能体文档（扇出 / 接力 / 第二意见 / 评审团 / 专才）。
 * 「填入 spec」把模板放进可编辑 JSON 文本框；「启动」解析后调
 * startPipeline(spec, {})，成功/失败如实提示（由父组件的 notice/error 展示）。
 */
import { useState } from "react";
import { Braces, Play, WandSparkles } from "lucide-react";

import { cn } from "../../lib/utils";
import {
  COLLAB_MODES,
  specToText,
  type ModeId,
} from "./collab-presets";

/** 内置示例：plan → impl → review 三节点，带 depends_on（接力）。 */
const EXAMPLE_SPEC = {
  id: "collab-demo",
  goal: "把一个自成一体的子任务接力派出去",
  max_rounds: 2,
  nodes: [
    { id: "plan", role: "planner", goal: "写 3 行计划到 collab/plan.md" },
    { id: "impl", role: "executor", depends_on: ["plan"], goal: "按计划实现，写进 collab/impl.md" },
    { id: "review", role: "reviewer", depends_on: ["impl"], goal: "只读复核，写结论到 collab/review.md" },
  ],
};

export function CollabLaunch({
  onStart,
  starting,
  className,
}: {
  /** 解析好的 spec 交给父组件真正启动；返回是否启动成功 */
  onStart: (spec: unknown) => Promise<boolean>;
  starting?: boolean;
  className?: string;
}) {
  const [active, setActive] = useState<ModeId | null>(null);
  const [specText, setSpecText] = useState(() => specToText(EXAMPLE_SPEC));
  const [jsonError, setJsonError] = useState<string | null>(null);

  const fill = (id: ModeId) => {
    const mode = COLLAB_MODES.find((item) => item.id === id);
    if (!mode) return;
    setActive(id);
    setSpecText(specToText(mode.spec));
    setJsonError(null);
  };

  const run = async () => {
    let spec: unknown;
    try {
      spec = JSON.parse(specText);
    } catch (cause) {
      setJsonError(`spec 不是合法 JSON：${String(cause)}`);
      return;
    }
    setJsonError(null);
    await onStart(spec);
  };

  const current = COLLAB_MODES.find((mode) => mode.id === active);

  return (
    <section className={cn("rounded-xl border border-border bg-card p-3", className)}>
      <div className="mb-2 flex items-center gap-2">
        <WandSparkles size={14} className="text-brand" aria-hidden="true" />
        <h2 className="text-xs font-semibold text-foreground">协作模式模板</h2>
        <span className="text-[10px] text-muted-foreground">点选后把 spec 填进下面的 JSON 框</span>
      </div>

      {/* 模式卡 */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
        {COLLAB_MODES.map((mode) => {
          const selected = active === mode.id;
          return (
            <button
              key={mode.id}
              type="button"
              onClick={() => fill(mode.id)}
              className={cn(
                "rounded-lg border px-2.5 py-2 text-left transition-colors",
                selected
                  ? "border-brand bg-brand-soft"
                  : "border-border bg-canvas hover:border-brand/50",
              )}
            >
              <div className={cn("text-xs font-semibold", selected ? "text-brand" : "text-foreground")}>
                {mode.label}
              </div>
              <div className="mt-0.5 text-[10px] leading-snug text-muted-foreground">
                {mode.summary}
              </div>
            </button>
          );
        })}
      </div>

      {current ? (
        <div className="mt-2 rounded-[6px] border border-brand/20 bg-brand-soft/60 px-2.5 py-2 text-[11px] leading-relaxed text-muted-foreground">
          <span className="font-medium text-brand">{current.label}：</span>
          {current.detail}
        </div>
      ) : (
        <div className="mt-2 rounded-[6px] border border-border bg-canvas px-2.5 py-2 text-[11px] leading-relaxed text-muted-foreground">
          内置示例是一条 plan → impl → review 三节点接力（带 depends_on）。点上面的模式卡可换成扇出 / 第二意见 / 评审团 / 专才。
        </div>
      )}

      {/* 可编辑 JSON spec */}
      <div className="mt-3 flex items-center gap-1.5">
        <Braces size={13} className="text-muted-foreground" aria-hidden="true" />
        <span className="text-[11px] font-medium text-foreground">Pipeline spec</span>
        <span className="text-[10px] text-muted-foreground">
          节点用 role（planner / executor / reviewer），依赖写 depends_on
        </span>
      </div>
      <textarea
        value={specText}
        onChange={(event) => setSpecText(event.target.value)}
        rows={9}
        spellCheck={false}
        className="mt-1.5 w-full resize-y rounded-[6px] border border-border bg-canvas px-2.5 py-2 font-mono text-[11px] leading-relaxed text-foreground outline-none focus:border-brand"
      />
      {jsonError ? (
        <div className="mt-1.5 rounded-[6px] border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/45 px-2.5 py-1.5 text-[11px] text-red-700 dark:text-red-300">
          {jsonError}
        </div>
      ) : null}

      <div className="mt-2 flex items-center gap-2">
        <button
          type="button"
          onClick={() => void run()}
          disabled={starting}
          className="flex items-center gap-1.5 rounded-[6px] bg-brand px-3 py-1.5 text-[11px] font-medium text-white transition-colors hover:bg-brand-hover disabled:opacity-50"
        >
          {starting ? (
            <span className="size-3 animate-spin rounded-full border-2 border-white/40 border-t-white" />
          ) : (
            <Play size={12} aria-hidden="true" />
          )}
          {starting ? "启动中…" : "启动流水线"}
        </button>
        <button
          type="button"
          onClick={() => {
            setActive(null);
            setSpecText(specToText(EXAMPLE_SPEC));
            setJsonError(null);
          }}
          className="rounded-[6px] border border-border px-2.5 py-1.5 text-[11px] text-muted-foreground hover:text-foreground"
        >
          重置为示例
        </button>
        <span className="text-[10px] text-muted-foreground">启动会真正调用 startPipeline(spec, {'{}'})</span>
      </div>
    </section>
  );
}

export default CollabLaunch;
