import { AlertTriangle, Film, RefreshCw, Settings2, X } from "lucide-react";
import { saiosAssetUrl } from "../../saios/saios-api";
import {
  candidateToImageReference,
  type DialogueVideoEngine,
  type VideoActionCardState,
} from "../dialogue-video-input";
import type { ChatImageReference } from "../dialogue-image-input";

const QUICK_VIDEO_ENGINES: Array<{ id: DialogueVideoEngine; label: string }> = [
  { id: "scnet_wan22", label: "改用 Wan2.2" },
  { id: "scnet_cosmos3", label: "改用 Cosmos3（试验）" },
];

export function VideoActionCard({
  card,
  onChooseCandidate,
  onChooseDuration,
  onChooseRatio,
  onChooseEngine,
  onOpenSettings,
  onOpenApproval,
  onReconcile,
  onDismiss,
}: {
  card: VideoActionCardState;
  onChooseCandidate: (content: string, ref: ChatImageReference) => void;
  onChooseDuration: (content: string, refs: ChatImageReference[], seconds: number) => void;
  onChooseRatio: (content: string, refs: ChatImageReference[], ratio: string) => void;
  onChooseEngine?: (content: string, refs: ChatImageReference[], engine: DialogueVideoEngine) => void;
  onOpenSettings: () => void;
  onOpenApproval: () => void;
  onReconcile: () => void;
  onDismiss: () => void;
}) {
  const refs = card.kind === "confirm" ? card.refs : [];
  return (
    <section className="rounded-xl border border-cinnabar/20 bg-paper/90 px-4 py-3 text-[13px] text-ink shadow-sm" aria-label="视频任务处理提示" role="region">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full bg-cinnabar/10 text-cinnabar">
          {card.kind === "reconcile" ? <AlertTriangle className="h-4 w-4" /> : <Film className="h-4 w-4" />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="leading-relaxed">{card.message}</p>
          {card.kind === "clarify" && card.candidates.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2" aria-label="选择视频源图">
              {card.candidates.map((candidate) => {
                const reference = candidateToImageReference(candidate);
                if (!reference) return null;
                return (
                  <button
                    key={`${candidate.messageId}:${candidate.mediaId}`}
                    type="button"
                    onClick={() => onChooseCandidate(card.content, reference)}
                    className="inline-flex items-center gap-2 rounded-lg border border-line bg-paper px-2 py-1.5 text-left transition hover:border-cinnabar/40 hover:bg-paper-3"
                  >
                    <img src={saiosAssetUrl(reference.path!)} alt="" className="h-10 w-10 rounded-md object-cover" />
                    <span className="max-w-48 truncate">使用 {candidate.label}</span>
                  </button>
                );
              })}
            </div>
          )}
          {card.kind === "confirm" && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {card.supportedDurations.map((seconds) => (
                <button key={`duration-${seconds}`} type="button" onClick={() => onChooseDuration(card.content, refs, seconds)} className="rounded-full bg-indigo-ink px-3 py-1.5 text-[12px] text-paper transition hover:opacity-90">
                  确认 {seconds} 秒
                </button>
              ))}
              {card.supportedRatios.map((ratio) => (
                <button key={`ratio-${ratio}`} type="button" onClick={() => onChooseRatio(card.content, refs, ratio)} className="rounded-full border border-line px-3 py-1.5 text-[12px] text-ink-2 transition hover:border-cinnabar/40 hover:text-ink">
                  确认 {ratio}
                </button>
              ))}
              {onChooseEngine && QUICK_VIDEO_ENGINES.map((eng) => (
                <button key={`eng-${eng.id}`} type="button" onClick={() => onChooseEngine(card.content, refs, eng.id)} className="rounded-full border border-line bg-paper px-3 py-1.5 text-[12px] text-ink-2 transition hover:border-indigo-ink/40 hover:text-indigo-ink">
                  {eng.label}
                </button>
              ))}
            </div>
          )}
          {card.kind === "config" && (
            <button type="button" onClick={onOpenSettings} className="mt-3 inline-flex items-center gap-2 rounded-full border border-line px-3 py-1.5 text-[12px] text-ink-2 hover:bg-paper-3">
              <Settings2 className="h-3.5 w-3.5" />前往设置视频服务
            </button>
          )}
          {card.kind === "approval" && (
            <button type="button" onClick={onOpenApproval} className="mt-3 inline-flex items-center gap-2 rounded-full border border-line px-3 py-1.5 text-[12px] text-ink-2 hover:bg-paper-3">
              <Settings2 className="h-3.5 w-3.5" />查看监督与审批设置
            </button>
          )}
          {card.kind === "reconcile" && (
            <button type="button" onClick={onReconcile} className="mt-3 inline-flex items-center gap-2 rounded-full border border-line px-3 py-1.5 text-[12px] text-ink-2 hover:bg-paper-3">
              <RefreshCw className="h-3.5 w-3.5" />检查任务状态
            </button>
          )}
        </div>
        <button type="button" aria-label="关闭视频提示" onClick={onDismiss} className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-ink-3 hover:bg-paper-3 hover:text-ink">
          <X className="h-4 w-4" />
        </button>
      </div>
    </section>
  );
}
