/**
 * Step 3：画布图片节点局部重绘遮罩（Mask）绘制弹层。
 *
 * 导出标准黑白 PNG（黑色保留，白色重绘）并落盘到应用资产目录，
 * 再交给 `inpaintNode` / `SaiosImagePage` 走 `submitJob({ sourceImage, maskImage, ... })`。
 *
 * 修复要点：
 * - 画布尺寸与容器比例严格跟随原图真实宽高比（不再写死 768×432 导致 1:1 / 3:4 图错位）；
 * - 连续笔触线段（lineTo）+ 橡皮擦 + 最多 20 步撤回 + Esc 关闭；
 * - 若调用方传入 channelWarning（例如当前渠道非专用遮罩模型），明确在弹层内提示。
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { assetUrl, getAppInfo, inTauri, writeBytes } from "../../lib/api";

type Props = {
  open: boolean;
  imagePath: string;
  initialPrompt?: string;
  resolveUrl?: (path: string) => string;
  /** 自定义遮罩上传（如走 saiosRpc upload_image_base64），避免浏览器模式下触发文件下载。 */
  saveMask?: (dataUrl: string) => Promise<string>;
  /** 通道能力提示（例如当前渠道未标明专用遮罩支持）。 */
  channelWarning?: string | null;
  onClose: () => void;
  onSubmit: (prompt: string, maskPath: string) => void | Promise<void>;
};

const MAX_MASK_EDGE = 1024;
const MAX_UNDO_STEPS = 20;

export function CanvasMaskEditor({
  open,
  imagePath,
  initialPrompt = "",
  resolveUrl = assetUrl,
  saveMask,
  channelWarning,
  onClose,
  onSubmit,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const lastPtRef = useRef<{ x: number; y: number } | null>(null);
  const undoStackRef = useRef<ImageData[]>([]);
  const [undoCount, setUndoCount] = useState(0);
  const [canvasSize, setCanvasSize] = useState<{ w: number; h: number }>({ w: 768, h: 432 });
  const [brushSize, setBrushSize] = useState(28);
  const [toolMode, setToolMode] = useState<"brush" | "eraser">("brush");
  const [prompt, setPrompt] = useState(initialPrompt);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [hasStroke, setHasStroke] = useState(false);

  const resetMaskCanvas = useCallback((w: number, h: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, w, h);
    undoStackRef.current = [];
    setUndoCount(0);
    setHasStroke(false);
  }, []);

  useEffect(() => {
    if (!open) return;
    setPrompt(initialPrompt);
    setErrorMsg("");
    setToolMode("brush");
    resetMaskCanvas(canvasSize.w, canvasSize.h);
  }, [open, initialPrompt, imagePath, resetMaskCanvas, canvasSize.w, canvasSize.h]);

  useEffect(() => {
    if (!open) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  if (!open) return null;

  const toCanvasPoint = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: ((clientX - rect.left) / rect.width) * canvas.width,
      y: ((clientY - rect.top) / rect.height) * canvas.height,
    };
  };

  const pushUndoSnapshot = () => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const snap = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const next = [...undoStackRef.current.slice(-(MAX_UNDO_STEPS - 1)), snap];
    undoStackRef.current = next;
    setUndoCount(next.length);
  };

  const drawSegment = (from: { x: number; y: number }, to: { x: number; y: number }) => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const color = toolMode === "eraser" ? "#000000" : "#ffffff";
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = brushSize;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    if (from.x === to.x && from.y === to.y) {
      ctx.beginPath();
      ctx.arc(to.x, to.y, brushSize / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
      ctx.stroke();
    }
    ctx.restore();
    if (toolMode === "brush") setHasStroke(true);
  };

  const handleUndo = () => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    const stack = undoStackRef.current;
    if (!canvas || !ctx || stack.length === 0) return;
    const prev = stack[stack.length - 1];
    undoStackRef.current = stack.slice(0, -1);
    setUndoCount(undoStackRef.current.length);
    ctx.putImageData(prev, 0, 0);
  };

  const handleClear = () => {
    pushUndoSnapshot();
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    setHasStroke(false);
  };

  const handleConfirm = async () => {
    const canvas = canvasRef.current;
    if (!canvas || !prompt.trim()) return;
    if (!hasStroke) {
      setErrorMsg("请先在图片上涂抹需要修改的白色区域");
      return;
    }
    setSaving(true);
    setErrorMsg("");
    try {
      let maskPath: string;
      if (saveMask) {
        const dataUrl = canvas.toDataURL("image/png");
        maskPath = await saveMask(dataUrl);
      } else if (inTauri) {
        const blob = await new Promise<Blob>((resolve, reject) => {
          canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("生成遮罩 PNG 失败"))), "image/png");
        });
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const info = await getAppInfo();
        const root = info?.dataDir ?? "云章";
        maskPath = `${root}\\assets\\mask-${Date.now()}.png`;
        await writeBytes(maskPath, bytes);
      } else {
        throw new Error("当前环境未提供遮罩上传通道");
      }
      await onSubmit(prompt.trim(), maskPath);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="局部重绘遮罩编辑"
      onClick={onClose}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 130,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "rgba(2, 7, 18, 0.78)",
        padding: 16,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl rounded-xl border border-border bg-card p-4 shadow-xl"
        style={{ background: "#0e172a", color: "#e5efff", borderRadius: 12, padding: 16, width: "min(720px, 100%)", maxHeight: "92vh", overflowY: "auto" }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
          <div>
            <h3 style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>局部重绘遮罩（白色涂抹区域将被重绘）</h3>
            <div style={{ fontSize: 11, color: "#98acd1", marginTop: 2 }}>
              遮罩分辨率自动对齐原图：{canvasSize.w} × {canvasSize.h}
            </div>
          </div>
          <button type="button" onClick={onClose} className="saios-btn-ghost is-sm">
            关闭
          </button>
        </div>

        {channelWarning && (
          <div
            style={{
              marginBottom: 10,
              padding: "7px 10px",
              borderRadius: 8,
              border: "1px solid rgb(255 191 82 / 45%)",
              background: "rgb(88 58 14 / 35%)",
              color: "#ffe09e",
              fontSize: 11.5,
            }}
          >
            ⚠ {channelWarning}
          </div>
        )}

        <div
          style={{
            display: "flex",
            justifyContent: "center",
            alignItems: "center",
            background: "#040914",
            borderRadius: 8,
            padding: 8,
            border: "1px solid rgb(96 138 212 / 26%)",
          }}
        >
          <div
            style={{
              position: "relative",
              aspectRatio: `${canvasSize.w} / ${canvasSize.h}`,
              width: "100%",
              maxWidth: "100%",
              maxHeight: "52vh",
              overflow: "hidden",
              borderRadius: 6,
              background: "#000",
            }}
          >
            <img
              src={resolveUrl(imagePath)}
              alt="原图参考"
              onLoad={(e) => {
                const nw = e.currentTarget.naturalWidth;
                const nh = e.currentTarget.naturalHeight;
                if (nw > 0 && nh > 0) {
                  const scale = Math.min(1, MAX_MASK_EDGE / Math.max(nw, nh));
                  const nextW = Math.max(64, Math.round(nw * scale));
                  const nextH = Math.max(64, Math.round(nh * scale));
                  if (nextW !== canvasSize.w || nextH !== canvasSize.h) {
                    setCanvasSize({ w: nextW, h: nextH });
                  }
                }
              }}
              style={{ pointerEvents: "none", width: "100%", height: "100%", objectFit: "fill", display: "block", opacity: 0.88 }}
            />
            <canvas
              ref={canvasRef}
              width={canvasSize.w}
              height={canvasSize.h}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                const pt = toCanvasPoint(e.clientX, e.clientY);
                if (!pt) return;
                pushUndoSnapshot();
                drawingRef.current = true;
                lastPtRef.current = pt;
                drawSegment(pt, pt);
              }}
              onPointerMove={(e) => {
                if (!drawingRef.current) return;
                const pt = toCanvasPoint(e.clientX, e.clientY);
                if (!pt) return;
                const prev = lastPtRef.current ?? pt;
                drawSegment(prev, pt);
                lastPtRef.current = pt;
              }}
              onPointerUp={() => {
                drawingRef.current = false;
                lastPtRef.current = null;
              }}
              onPointerCancel={() => {
                drawingRef.current = false;
                lastPtRef.current = null;
              }}
              style={{
                position: "absolute",
                inset: 0,
                width: "100%",
                height: "100%",
                cursor: "crosshair",
                opacity: 0.5,
                mixBlendMode: "screen",
                touchAction: "none",
              }}
            />
          </div>
        </div>

        <div style={{ marginTop: 10, display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <button
            type="button"
            onClick={() => setToolMode("brush")}
            className={`saios-pill ${toolMode === "brush" ? "is-active" : ""}`}
            style={{ height: 26, fontSize: 11.5 }}
          >
            画笔（涂抹重绘区）
          </button>
          <button
            type="button"
            onClick={() => setToolMode("eraser")}
            className={`saios-pill ${toolMode === "eraser" ? "is-active" : ""}`}
            style={{ height: 26, fontSize: 11.5 }}
          >
            橡皮擦
          </button>
          <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, color: "#98acd1" }}>
            粗细 {brushSize}px
            <input
              type="range"
              min={8}
              max={96}
              value={brushSize}
              onChange={(e) => setBrushSize(Number(e.target.value))}
              className="saios-range"
              style={{ width: 110 }}
            />
          </label>
          <button
            type="button"
            disabled={undoCount === 0}
            onClick={handleUndo}
            className="saios-btn-ghost is-sm"
          >
            撤回 ({undoCount})
          </button>
          <button type="button" onClick={handleClear} className="saios-btn-ghost is-sm">
            清空遮罩
          </button>
        </div>

        <div style={{ marginTop: 10, display: "flex", gap: 8 }}>
          <input
            type="text"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="描述涂抹区域要修改成什么内容…"
            className="saios-input"
            style={{ flex: 1 }}
          />
          <button
            type="button"
            disabled={saving || !prompt.trim()}
            onClick={() => void handleConfirm()}
            className="saios-btn-primary"
          >
            {saving ? "准备中…" : "下一步：确认重绘"}
          </button>
        </div>
        {errorMsg && (
          <p style={{ marginTop: 8, marginBottom: 0, fontSize: 12, color: "#ff9eb0" }}>{errorMsg}</p>
        )}
      </div>
    </div>
  );
}
