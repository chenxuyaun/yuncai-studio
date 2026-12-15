/**
 * Konva Canvas Renderer Adapter（M3）：
 * - 将 Canonical DesignDocument.children 同步到 Konva.Stage / Konva.Layer；
 * - 支持选中、拖拽、缩放、旋转（Konva.Transformer）、画布缩放/平移；
 * - 双击 TextNode 弹出原生 HTML <textarea> 覆盖层，完美兼容中文输入法（IME）。
 */
import { useEffect, useRef, useState } from "react";
import Konva from "konva";
import type { DesignDocument } from "../../../core/document/schema/document.schema";
import type { DesignNode, TextNode } from "../../../core/document/schema/node.schema";

type Props = {
  document: DesignDocument;
  selectedId: string | null;
  zoom: number;
  resolveAssetSrc: (node: DesignNode) => string;
  onSelect: (id: string | null) => void;
  onCommitNode: (prev: DesignNode, next: DesignNode, label?: string) => void;
};

export function KonvaDesignStage({
  document: doc,
  selectedId,
  zoom,
  resolveAssetSrc,
  onSelect,
  onCommitNode,
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<Konva.Stage | null>(null);
  const layerRef = useRef<Konva.Layer | null>(null);
  const transformerRef = useRef<Konva.Transformer | null>(null);
  const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const docRef = useRef(doc);
  docRef.current = doc;

  const [editingText, setEditingText] = useState<{
    node: TextNode;
    value: string;
  } | null>(null);

  // 初始化 Stage + Layer + Transformer
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const stage = new Konva.Stage({
      container,
      width: Math.max(320, container.clientWidth),
      height: Math.max(320, container.clientHeight),
    });
    const layer = new Konva.Layer();
    const tr = new Konva.Transformer({
      rotateEnabled: true,
      keepRatio: false,
      borderStroke: "#6b8afd",
      anchorStroke: "#6b8afd",
      anchorFill: "#ffffff",
      anchorSize: 8,
    });
    layer.add(tr);
    stage.add(layer);

    stage.on("click tap", (e) => {
      if (e.target === stage || e.target.id() === "__canvas_bg__") {
        onSelect(null);
      }
    });

    stageRef.current = stage;
    layerRef.current = layer;
    transformerRef.current = tr;

    const ro = new ResizeObserver(() => {
      if (!containerRef.current || !stageRef.current) return;
      stageRef.current.width(Math.max(320, containerRef.current.clientWidth));
      stageRef.current.height(Math.max(320, containerRef.current.clientHeight));
    });
    ro.observe(container);

    return () => {
      ro.disconnect();
      stage.destroy();
      stageRef.current = null;
      layerRef.current = null;
      transformerRef.current = null;
    };
  }, [onSelect]);

  // 同步 DesignDocument → Konva 节点树
  useEffect(() => {
    const stage = stageRef.current;
    const layer = layerRef.current;
    const tr = transformerRef.current;
    if (!stage || !layer || !tr) return;

    // 居中画板
    const padX = Math.max(24, (stage.width() - doc.canvas.width * zoom) / 2);
    const padY = Math.max(24, (stage.height() - doc.canvas.height * zoom) / 2);
    layer.position({ x: padX, y: padY });
    layer.scale({ x: zoom, y: zoom });

    // 清掉除 Transformer 外的旧节点
    for (const child of [...layer.getChildren()]) {
      if (child !== tr) child.destroy();
    }

    // 画板背景
    const bg = new Konva.Rect({
      id: "__canvas_bg__",
      x: 0,
      y: 0,
      width: doc.canvas.width,
      height: doc.canvas.height,
      fill: doc.canvas.background || "#FFFFFF",
      shadowColor: "rgba(0,0,0,0.35)",
      shadowBlur: 20,
      shadowOffsetY: 6,
    });
    layer.add(bg);

    const bindInteraction = (kNode: Konva.Node, dNode: DesignNode) => {
      kNode.on("click tap", (e) => {
        e.cancelBubble = true;
        onSelect(dNode.id);
      });
      kNode.on("dragend", () => {
        const next: DesignNode = {
          ...dNode,
          transform: {
            ...dNode.transform,
            x: Math.round(kNode.x()),
            y: Math.round(kNode.y()),
          },
        };
        onCommitNode(dNode, next, `移动「${dNode.name}」`);
      });
      kNode.on("transformend", () => {
        const scaleX = kNode.scaleX();
        const scaleY = kNode.scaleY();
        kNode.scaleX(1);
        kNode.scaleY(1);
        const next: DesignNode = {
          ...dNode,
          transform: {
            x: Math.round(kNode.x()),
            y: Math.round(kNode.y()),
            width: Math.max(4, Math.round(dNode.transform.width * scaleX)),
            height: Math.max(4, Math.round(dNode.transform.height * scaleY)),
            rotation: Math.round(kNode.rotation()),
          },
        };
        onCommitNode(dNode, next, `变换「${dNode.name}」`);
      });
    };

    const renderNode = (dNode: DesignNode): Konva.Node | null => {
      if (!dNode.visible) return null;
      const common = {
        id: dNode.id,
        x: dNode.transform.x,
        y: dNode.transform.y,
        width: dNode.transform.width,
        height: dNode.transform.height,
        rotation: dNode.transform.rotation,
        opacity: dNode.opacity,
        draggable: !dNode.locked,
      };

      if (dNode.type === "shape") {
        let shape: Konva.Shape;
        if (dNode.shapeKind === "ellipse") {
          shape = new Konva.Ellipse({
            ...common,
            x: dNode.transform.x + dNode.transform.width / 2,
            y: dNode.transform.y + dNode.transform.height / 2,
            radiusX: dNode.transform.width / 2,
            radiusY: dNode.transform.height / 2,
            fill: dNode.fill,
            stroke: dNode.stroke,
            strokeWidth: dNode.strokeWidth,
          });
        } else {
          shape = new Konva.Rect({
            ...common,
            fill: dNode.fill,
            stroke: dNode.stroke,
            strokeWidth: dNode.strokeWidth,
            cornerRadius: dNode.cornerRadius,
          });
        }
        bindInteraction(shape, dNode);
        return shape;
      }

      if (dNode.type === "text") {
        const txt = new Konva.Text({
          ...common,
          text: dNode.text,
          fontSize: dNode.style.fontSize,
          fontFamily: dNode.style.fontFamily,
          fontStyle: String(dNode.style.fontWeight) === "bold" || Number(dNode.style.fontWeight) >= 600 ? "bold" : "normal",
          fill: dNode.style.color,
          align: dNode.style.textAlign,
          lineHeight: dNode.style.lineHeight,
        });
        bindInteraction(txt, dNode);
        txt.on("dblclick dbltap", () => {
          if (!dNode.locked) {
            setEditingText({ node: dNode, value: dNode.text });
          }
        });
        return txt;
      }

      if (dNode.type === "image") {
        const src = resolveAssetSrc(dNode);
        const cached = src ? imageCacheRef.current.get(src) : undefined;
        const kImg = new Konva.Image({
          ...common,
          image: cached,
        });
        if (src && !cached) {
          const img = new Image();
          if (/^(https?:|asset:)/i.test(src)) img.crossOrigin = "anonymous";
          img.onload = () => {
            imageCacheRef.current.set(src, img);
            kImg.image(img);
            layer.batchDraw();
          };
          img.src = src;
        }
        bindInteraction(kImg, dNode);
        return kImg;
      }

      if (dNode.type === "group") {
        const grp = new Konva.Group(common);
        for (const child of dNode.children) {
          const rendered = renderNode(child);
          if (rendered) grp.add(rendered as Konva.Group | Konva.Shape);
        }
        bindInteraction(grp, dNode);
        return grp;
      }

      return null;
    };

    for (const node of doc.children) {
      const kNode = renderNode(node);
      if (kNode) layer.add(kNode as Konva.Group | Konva.Shape);
    }

    const selectedKonva = selectedId ? layer.findOne(`#${selectedId}`) : null;
    if (selectedKonva) {
      const targetDocNode = doc.children.find((n) => n.id === selectedId);
      tr.nodes(targetDocNode?.locked ? [] : [selectedKonva]);
    } else {
      tr.nodes([]);
    }
    tr.moveToTop();
    layer.batchDraw();
  }, [doc, selectedId, zoom, resolveAssetSrc, onSelect, onCommitNode]);

  const commitTextEdit = () => {
    if (!editingText) return;
    if (editingText.value !== editingText.node.text) {
      onCommitNode(
        editingText.node,
        { ...editingText.node, text: editingText.value },
        `编辑文字「${editingText.node.name}」`,
      );
    }
    setEditingText(null);
  };

  return (
    <div style={{ position: "relative", width: "100%", height: "100%", overflow: "hidden", background: "#090f1d" }}>
      <div ref={containerRef} style={{ width: "100%", height: "100%" }} />
      {editingText && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            zIndex: 40,
            display: "grid",
            placeItems: "center",
            background: "rgba(2, 7, 18, 0.55)",
          }}
          onClick={commitTextEdit}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "min(460px, 90%)",
              background: "#0e172a",
              border: "1px solid rgba(124, 168, 255, 0.4)",
              borderRadius: 12,
              padding: 14,
              display: "flex",
              flexDirection: "column",
              gap: 10,
            }}
          >
            <div style={{ fontSize: 12.5, fontWeight: 600, color: "#e5efff" }}>
              编辑文字图层：{editingText.node.name}（支持中文输入法直接换行）
            </div>
            <textarea
              autoFocus
              rows={4}
              value={editingText.value}
              onChange={(e) => setEditingText({ ...editingText, value: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Escape") setEditingText(null);
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) commitTextEdit();
              }}
              style={{
                width: "100%",
                padding: 10,
                borderRadius: 8,
                background: "#070c17",
                color: "#fff",
                border: "1px solid rgba(255,255,255,0.16)",
                fontSize: 14,
              }}
            />
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button type="button" onClick={() => setEditingText(null)} className="saios-btn-ghost is-sm">
                取消
              </button>
              <button type="button" onClick={commitTextEdit} className="saios-btn-primary is-sm">
                确认修改 (Ctrl+Enter)
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
