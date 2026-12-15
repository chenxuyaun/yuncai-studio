/** 工作区主输入：显式引用、描述和常用参数集中在一张悬浮创作卡里。 */
import { useEffect, useId } from "react";
import { ArrowUp, ChevronDown, ChevronUp, ImagePlus, Loader2, SlidersHorizontal, Sparkles, X } from "lucide-react";
import { assetUrl, inTauri } from "../../lib/api";
import type { ImageRef } from "../../lib/studioTurns";
import { imgFallback } from "../../lib/img-fallback";
import { costSummary, primaryLabel, type GenerationIntent, type GenParams } from "../../lib/workspace/intent.model";
import type { CreativeBrief } from "../../lib/workspace/planner.service";
import "./workspace-composer.css";

const RATIOS = ["1:1", "3:2", "2:3"] as const;
const SIZES = [1024, 1536, 2048] as const;

export function WorkspaceComposer({
  prompt, onPrompt, params, onParams, refs, maxRefs, onRemoveRef, onPickImage,
  onOpenPrompts, onOpenWorks, onClearRefs, busy, submitting = false, providerLabel, intent, maxCount,
  onSend, inputRef, projectSwitching = false, editParentLabel, expanded = false, onExpandedChange,
  onPlan, planning = false, brief, autoCritique = false, onAutoCritiqueChange, routeReason, onOpenMemory, memoryActive = false,
}: {
  prompt: string;
  onPrompt: (value: string) => void;
  params: GenParams;
  onParams: (next: GenParams) => void;
  refs: ImageRef[];
  maxRefs: number;
  onRemoveRef: (path: string) => void;
  onPickImage: () => void;
  onOpenPrompts?: () => void;
  onOpenWorks?: () => void;
  onClearRefs?: () => void;
  busy: boolean;
  submitting?: boolean;
  providerLabel: string;
  /** 界面与提交共用的意图；不在输入组件另存生成/修改模式。 */
  intent: GenerationIntent | null;
  maxCount: number;
  onSend: () => void;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  projectSwitching?: boolean;
  editParentLabel?: string | null;
  expanded?: boolean;
  onExpandedChange?: (next: boolean) => void;
  onPlan?: () => void;
  planning?: boolean;
  brief?: CreativeBrief | null;
  autoCritique?: boolean;
  onAutoCritiqueChange?: (next: boolean) => void;
  routeReason?: string;
  onOpenMemory?: () => void;
  memoryActive?: boolean;
}) {
  const summaryId = useId();
  const moreId = useId();
  useEffect(() => {
    const element = inputRef.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = Math.min(element.scrollHeight, 180) + "px";
  }, [prompt, inputRef]);

  const editing = intent?.mode === "edit";
  const primary = primaryLabel(intent?.mode ?? "generate");
  const provider = intent?.provider?.provider ?? "";
  const rehearsal = provider === "demo" || provider === "mock" || /^(演示|演练)模式/.test(providerLabel);
  const summary = projectSwitching
    ? "正在切换项目，完成后即可继续编辑当前草稿。"
    : submitting
      ? "正在提交到图片服务，请稍候。"
      : busy
        ? "当前任务完成后，可以继续提交下一次创作。"
        : !inTauri
          ? "浏览器演示预览 · 不会提交真实生成任务"
          : !intent
            ? "工作区准备中…"
            : rehearsal
              ? "演练模式 · 只生成本地占位图，不调用付费上游"
              : costSummary(intent, providerLabel || "服务未知", maxCount);
  const submitLabel = projectSwitching ? "切换中" : submitting ? "提交中" : busy ? "等待完成" : primary;
  const canSend = Boolean(intent && prompt.trim() && !busy && !projectSwitching);
  const counts = Array.from({ length: Math.max(1, Math.min(4, maxCount)) }, (_, index) => index + 1);
  const sizes: number[] = SIZES.includes(params.longEdge as (typeof SIZES)[number])
    ? [...SIZES] : [...SIZES, params.longEdge].sort((a, b) => a - b);

  return (
    <div className={`creative-composer-wrap ${expanded ? "is-expanded" : "is-collapsed"}`} data-field="workspace-composer">
      <div className={`creative-composer ${expanded ? "is-expanded" : "is-collapsed"}`}>
        <div className="creative-composer-heading">
          <div className="creative-composer-context">
            <span className={`creative-composer-mode ${editing ? "is-edit" : ""}`}>
              <span className="creative-composer-mode-dot" />{editing ? "图片修改" : "文生图"}
            </span>
            {editing && refs[0] && <span className="creative-composer-parent">修改对象：{refs[0].name || "参考图片"}</span>}
            {editing && editParentLabel && <span className="creative-composer-parent">改自{editParentLabel}</span>}
            {editing && onClearRefs && <button type="button" className="creative-composer-exit-edit" onClick={onClearRefs} disabled={projectSwitching} title="清除全部参考并切回文生图">退出修改</button>}
          </div>
          <div className="creative-composer-heading-actions">
            {!expanded && refs.length > 0 && <span className="creative-composer-ref-summary">{refs.length} 张参考图</span>}
            {expanded && <span className="creative-composer-shortcut"><kbd>Ctrl</kbd>/<kbd>⌘</kbd> + <kbd>Enter</kbd> 提交</span>}
            <button type="button" className="creative-composer-expand" onClick={() => onExpandedChange?.(!expanded)} aria-expanded={expanded}
              aria-label={expanded ? "收起创作设置" : "展开创作设置"} title={expanded ? "收起创作设置" : "展开创作设置"}>
              {expanded ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
              <span>{expanded ? "收起" : "展开"}</span>
            </button>
          </div>
        </div>

        {expanded && refs.length > 0 && (
          <div className="creative-composer-refs" role="group" data-field="workspace-refs" aria-label={editing ? "本次修改对象与辅助参考" : "本次使用的参考图"}>
            {refs.map((ref, index) => (
              <div key={ref.path} className={`creative-composer-ref ${editing && index === 0 ? "is-primary-reference" : ""}`} data-reference-role={editing ? (index === 0 ? "primary" : "supporting") : "reference"}>
                {inTauri || /^(https?:|data:|blob:)/i.test(ref.path) ? (
                  <img src={assetUrl(ref.path)} onError={imgFallback} alt={ref.name} />
                ) : (
                  <span className="creative-composer-ref-placeholder"><ImagePlus size={20} strokeWidth={1.5} /></span>
                )}
                <span className="creative-composer-ref-copy">
                  {editing && <small>{index === 0 ? "修改对象" : "辅助参考"}</small>}
                  <span className="creative-composer-ref-name" title={ref.name}>{ref.name || "参考图片"}</span>
                </span>
                <button type="button" disabled={projectSwitching} onClick={() => onRemoveRef(ref.path)} className="creative-composer-ref-remove" title="移除这张参考图" aria-label={`移除参考图 ${ref.name || "未命名图片"}`}><X size={13} strokeWidth={2} /></button>
              </div>
            ))}
            {refs.length < maxRefs && (
              <button type="button" disabled={projectSwitching} onClick={onPickImage} className="creative-composer-ref-add" aria-label="再引用一张本地图片" title={"最多引用 " + maxRefs + " 张图片"}>
                <ImagePlus size={20} strokeWidth={1.5} /><span>加参考</span>
              </button>
            )}
          </div>
        )}

        <textarea
          ref={inputRef} value={prompt} onChange={(event) => onPrompt(event.target.value)}
          disabled={projectSwitching}
          onKeyDown={(event) => {
            if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (canSend) onSend();
            }
          }}
          rows={expanded ? 2 : 1} spellCheck={false}
          placeholder={editing ? "想怎么改变这张图？试试「保留构图，把光线改成温暖的傍晚」…" : "想象一个画面，说说它的主体、场景和光线…"}
          aria-label="画面描述或修改要求" aria-describedby={summaryId} className="creative-composer-input"
        />

        <div className="creative-composer-controls">
          <div className="creative-composer-tools">
            <button type="button" onClick={onPickImage} disabled={projectSwitching || refs.length >= maxRefs} className="creative-composer-tool" title={"添加本地参考图，最多 " + maxRefs + " 张"} aria-label={refs.length ? "添加参考图" : "引用一张本地图片"}>
              <ImagePlus size={18} strokeWidth={1.7} /><span>{refs.length ? "参考" : "参考图"}</span>
            </button>
            {onOpenPrompts && <button type="button" disabled={projectSwitching} onClick={onOpenPrompts} className="creative-composer-tool" aria-label="打开提示词库找灵感"><Sparkles size={17} strokeWidth={1.7} /><span>灵感</span></button>}
            {onOpenWorks && <button type="button" disabled={projectSwitching} onClick={onOpenWorks} className="creative-composer-tool" aria-label="从我的作品和素材中选择参考"><ImagePlus size={17} strokeWidth={1.7} /><span>作品/素材</span></button>}
            {onPlan && (
              <button
                type="button"
                disabled={projectSwitching || planning || !prompt.trim()}
                onClick={onPlan}
                className="creative-composer-tool"
                aria-label="先由 AI 策划视觉方案"
              >
                {planning ? <Loader2 size={15} className="creative-composer-spinner" /> : <Sparkles size={15} strokeWidth={1.7} />}
                <span>{planning ? "策划中…" : "先策划"}</span>
              </button>
            )}
            {onOpenMemory && (
              <button
                type="button"
                disabled={projectSwitching}
                onClick={onOpenMemory}
                className="creative-composer-tool"
                aria-pressed={memoryActive}
                aria-label="设置项目创作记忆"
              >
                <span>{memoryActive ? "记忆已启用" : "项目记忆"}</span>
              </button>
            )}
          </div>

          <div className="creative-composer-parameters">
            <div className="creative-composer-ratios" role="group" aria-label="图片比例">
              {RATIOS.map((ratio) => (
                <button key={ratio} type="button" disabled={busy || projectSwitching} aria-pressed={params.ratio === ratio} onClick={() => onParams({ ...params, ratio })} title={"图片比例 " + ratio} className="creative-composer-ratio">
                  <span className={"creative-ratio-icon creative-ratio-icon--" + (ratio === "1:1" ? "square" : ratio === "3:2" ? "landscape" : "portrait")} />{ratio}
                </button>
              ))}
            </div>
            <label className="creative-composer-count">
              <span className="creative-composer-sr-only">生成数量</span>
              <select value={params.count} disabled={busy || projectSwitching} onChange={(event) => onParams({ ...params, count: Number(event.target.value) })} aria-label="生成数量">
                {counts.map((count) => <option key={count} value={count}>{count} 张</option>)}
              </select>
              <ChevronDown size={12} aria-hidden="true" />
            </label>
            <details className="creative-composer-more">
              <summary aria-controls={moreId} title="尺寸与更多参数"><SlidersHorizontal size={17} strokeWidth={1.7} /><span className="creative-composer-more-label">更多</span></summary>
              <div id={moreId} className="creative-composer-more-panel">
                <label htmlFor={moreId + "-size"}>图片尺寸<span>长边像素</span></label>
                <select id={moreId + "-size"} value={params.longEdge} disabled={busy || projectSwitching} onChange={(event) => onParams({ ...params, longEdge: Number(event.target.value) })}>
                  {sizes.map((size) => <option key={size} value={size}>{size} px</option>)}
                </select>
                {onAutoCritiqueChange && (
                  <label className="mt-2 flex items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={autoCritique}
                      onChange={(e) => onAutoCritiqueChange(e.target.checked)}
                    />
                    <span>出图后启用 VLM 视觉自检（不合格自动修正 1 轮）</span>
                  </label>
                )}
                {routeReason && <p className="mt-1 text-xs opacity-80">路由：{routeReason}</p>}
                {brief?.layoutNotes && <p className="mt-1 text-xs opacity-80">策划建议：{brief.layoutNotes}</p>}
                <p>选择更大尺寸时，生成时间和上游费用可能增加。</p>
              </div>
            </details>
          </div>

          <button type="button" disabled={!canSend} onClick={onSend} data-field="workspace-submit" aria-label={editing ? "修改这张图" : "生成图片"} className="creative-composer-submit">
            {submitting ? <Loader2 size={18} strokeWidth={1.8} className="creative-composer-spinner" /> : <ArrowUp size={19} strokeWidth={2} />}
            <span>{submitLabel}</span>
          </button>
        </div>
      </div>
      <p id={summaryId} className="creative-composer-summary" aria-live="polite">{busy ? "任务仍在进行，完成后可继续创作。" : summary}</p>
    </div>
  );
}
