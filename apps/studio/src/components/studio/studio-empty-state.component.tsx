/**
 * 创作台空时间线的引导区：说明 + 三个可点的示例。
 * 点示例只是把话填进输入框并聚焦，不自动发送 —— 降的是「第一句从哪来」的门槛。
 */
import { Sparkles } from "lucide-react";

const STARTER_PROMPTS = [
  "黄昏的旧书店橱窗，暖光，雨后地面反光",
  "雪山脚下的孤灯木屋，星空，长曝光",
  "赛博雨夜街角面馆，霓虹倒影，蒸汽",
] as const;

export function StudioEmptyState({ onPick }: { onPick: (text: string) => void }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 text-center text-[11px] text-fg-muted">
      <Sparkles size={20} strokeWidth={1.5} className="text-brand/60" />
      <div>
        <p>写下画面描述直接出图；选中画布上的图片或拖入图片，</p>
        <p>再写「改成暴雨」这类要求 —— 引用会明确带在输入框上方。</p>
      </div>
      <div className="mt-1 flex max-w-[300px] flex-col gap-1.5">
        {STARTER_PROMPTS.map((text) => (
          <button
            key={text}
            type="button"
            onClick={() => onPick(text)}
            className="ws-fade-in rounded-full border border-dashed border-hairline px-3 py-1 text-[10px] text-fg-muted transition-colors hover:border-brand hover:text-brand"
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}
