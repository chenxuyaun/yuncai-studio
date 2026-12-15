/**
 * 创作台输入区：引用 chip + 参数 chip + 文本框 + 动作列。
 *
 * 状态都在 StudioPage（studio.* 是 useStudioTurns 的透传），这里只画与转发；
 * `chat-motion-scope` 由父级挂，引用 chip 的入场动画在作用域内受动效开关控制。
 */
import { useEffect } from "react";

import { ListChecks, Loader2, Paperclip, Send, Sparkles } from "lucide-react";

import type { StudioParams } from "../../hooks/use-studio-turns.hook";
import { MAX_TURN_COUNT } from "../../lib/studio-job-tracker.service";
import type { ImageRef } from "../../lib/studioTurns";
import { assetRefFromImageRef, type StudioHandoff } from "../../lib/asset-ref";
import { StudioParamChips } from "./studio-param-chips.component";
import { StudioRefChip } from "./studio-ref-chip.component";

export function StudioComposer({
  prompt,
  onPrompt,
  params,
  onParams,
  busy,
  providerLabel,
  effectiveRef,
  onRemoveRef,
  onPickImage,
  onOpenPrompts,
  onSendToHarness,
  onSend,
  inputRef,
}: {
  prompt: string;
  onPrompt: (value: string) => void;
  params: StudioParams;
  onParams: (next: StudioParams) => void;
  busy: boolean;
  /** 图片服务/模型的如实标签（费用提示用） */
  providerLabel: string;
  effectiveRef: { ref: ImageRef; fromBase: boolean } | null;
  onRemoveRef: (fromBase: boolean) => void;
  onPickImage: () => void;
  onOpenPrompts?: () => void;
  onSendToHarness?: (handoff: StudioHandoff) => void;
  onSend: () => void;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
}) {
  // 自适应高度：长描述不用在小框里滚动（上限 ~10 行，再长内部滚）
  useEffect(() => {
    const element = inputRef.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 240)}px`;
  }, [prompt, inputRef]);

  return (
    <div className="shrink-0 space-y-2 border-t border-hairline bg-surface px-3 py-2.5">
      {effectiveRef && (
        <StudioRefChip
          image={effectiveRef.ref}
          fromBase={effectiveRef.fromBase}
          onRemove={() => onRemoveRef(effectiveRef.fromBase)}
        />
      )}
      <StudioParamChips params={params} onChange={onParams} busy={busy} />
      {/* 下单前如实提示：模型 / 数量 / 上限。估算不了金额就不报假价格。
          R0/U07：从 10px 提到 12px，说明文字要能读，不与主操作抢层级。 */}
      <p className="text-[12px] leading-relaxed text-fg-muted">
        {providerLabel} · 本次 {params.count} 张（单次上限 {MAX_TURN_COUNT} 张）·
        费用按所选模型实际计费，无法在此估算金额
        {busy && "；上一轮未落定，暂不能提交新轮"}
      </p>
      <textarea
        ref={inputRef}
        value={prompt}
        onChange={(event) => onPrompt(event.target.value)}
        onKeyDown={(event) => {
          if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
            event.preventDefault();
            onSend();
          }
        }}
        rows={2}
        spellCheck={false}
        placeholder="描述画面，或引用一张图后写修改要求…（Ctrl+Enter 发送）"
        aria-label="画面描述或修改要求"
        className="min-h-[44px] w-full resize-none rounded-[6px] border border-hairline bg-canvas px-3 py-2 text-[14px] leading-relaxed text-fg placeholder:text-fg-muted focus:border-brand focus:outline-none"
      />
      {/* R0/U07：主操作 44px 且视觉最重；次级操作 ≥36px 触控区、与主按钮分开。
          以前引图/提示词是 20px 高的小字竖排、出图只有 24px，核心操作难点又难找。 */}
      <div className="flex items-center gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={onPickImage}
            className="flex h-[36px] items-center gap-1.5 rounded-[6px] px-2 text-[12px] text-fg-muted transition-colors hover:bg-canvas hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand"
            title="引用一张本地图片"
            aria-label="引用一张本地图片"
          >
            <Paperclip size={14} strokeWidth={2} />
            引图
          </button>
          {onOpenPrompts && (
            <button
              type="button"
              onClick={onOpenPrompts}
              className="flex h-[36px] items-center gap-1.5 rounded-[6px] px-2 text-[12px] text-fg-muted transition-colors hover:bg-canvas hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand"
              aria-label="打开提示词库"
            >
              <Sparkles size={14} strokeWidth={2} />
              提示词
            </button>
          )}
          {onSendToHarness && (
            <button
              type="button"
              disabled={!prompt.trim()}
              onClick={() =>
                onSendToHarness({
                  prompt: prompt.trim(),
                  ratio: params.ratio,
                  longEdge: params.longEdge,
                  count: params.count,
                  refs: effectiveRef ? [assetRefFromImageRef(effectiveRef.ref, "studio")] : [],
                })
              }
              className="flex h-[36px] items-center gap-1.5 rounded-[6px] px-2 text-[12px] text-fg-muted transition-colors hover:bg-canvas hover:text-fg disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand"
              title="由 harness 调媒体桥出图，并把这一单记进任务账本（高级）"
              aria-label="交给 harness 执行（高级）"
            >
              <ListChecks size={14} strokeWidth={2} />
              交给 harness
            </button>
          )}
        </div>
        <button
          type="button"
          disabled={!prompt.trim() || busy}
          onClick={onSend}
          data-field="studio-submit"
          aria-label="生成图片"
          className="flex h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-[8px] bg-brand px-4 text-[14px] font-medium text-white transition-colors hover:bg-brand-hover disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        >
          {busy ? (
            <Loader2 size={16} strokeWidth={2} className="animate-spin" />
          ) : (
            <Send size={16} strokeWidth={2} />
          )}
          出图
        </button>
      </div>
    </div>
  );
}
