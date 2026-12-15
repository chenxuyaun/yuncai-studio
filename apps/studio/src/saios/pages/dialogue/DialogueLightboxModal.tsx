import { Download, Wand2, X } from "lucide-react";
import type { DialogueMediaItem } from "../../saios-api";

export interface LightboxMediaState {
  url: string;
  label: string;
  item: DialogueMediaItem;
}

export function DialogueLightboxModal({
  lightboxMedia,
  onClose,
  onQuoteMedia,
}: {
  lightboxMedia: LightboxMediaState | null;
  onClose: () => void;
  onQuoteMedia: (item: DialogueMediaItem) => void;
}) {
  if (!lightboxMedia) return null;
  return (
    <div
      onClick={onClose}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 90,
        background: "rgba(2, 6, 18, 0.88)",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 12,
        padding: 24,
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={lightboxMedia.label}
        onClick={(e) => e.stopPropagation()}
        style={{
          position: "relative",
          maxWidth: "90vw",
          maxHeight: "82vh",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 10,
        }}
      >
        <img
          src={lightboxMedia.url}
          alt={lightboxMedia.label}
          style={{ maxWidth: "88vw", maxHeight: "74vh", borderRadius: 12, display: "block" }}
        />
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
          <button
            type="button"
            className="saios-btn-primary is-sm"
            onClick={() => onQuoteMedia(lightboxMedia.item)}
          >
            <Wand2 size={12} /> 引用第 {lightboxMedia.item.index} 张继续改图
          </button>
          <a
            href={lightboxMedia.url}
            download={`yuncai-${lightboxMedia.item.id}.png`}
            className="saios-btn-ghost is-sm"
            style={{ textDecoration: "none" }}
          >
            <Download size={12} /> 下载原图
          </a>
          <button type="button" className="saios-btn-ghost is-sm" onClick={onClose}>
            <X size={12} /> 关闭 (Esc)
          </button>
        </div>
      </div>
    </div>
  );
}
