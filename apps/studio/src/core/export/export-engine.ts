/**
 * Export Engine（M4）：将 Canonical DesignDocument 渲染导出为 PNG / JPEG / WebP / SVG。
 * 导出前校验图片素材可加载性，不静默丢图层。
 */
import type { DesignDocument } from "../document/schema/document.schema";
import type { DesignNode } from "../document/schema/node.schema";
import { buildStoreZip, type ZipEntry } from "./zip-store";

export type ExportFormat = "png" | "jpeg" | "webp" | "svg" | "ora";

export type ExportOptions = {
  format: ExportFormat;
  scale?: number;
  transparentBackground?: boolean;
  quality?: number;
};

const BLEND_TO_GCO: Record<string, GlobalCompositeOperation> = {
  normal: "source-over",
  multiply: "multiply",
  screen: "screen",
  overlay: "overlay",
  darken: "darken",
  lighten: "lighten",
};

export function loadExportImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    if (/^(https?:|asset:)/i.test(src)) {
      img.crossOrigin = "anonymous";
    }
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const para of text.split("\n")) {
    let cur = "";
    for (const ch of para) {
      const next = cur + ch;
      if (ctx.measureText(next).width > maxWidth && cur) {
        lines.push(cur);
        cur = ch;
      } else {
        cur = next;
      }
    }
    lines.push(cur);
  }
  return lines;
}

export async function exportDesignDocument(
  doc: DesignDocument,
  resolveAssetSrc: (node: DesignNode) => string,
  options: ExportOptions,
): Promise<{ blob: Blob; filename: string; width: number; height: number }> {
  const scale = options.scale ?? 1;
  const w = doc.canvas.width;
  const h = doc.canvas.height;
  const safeTitle = (doc.title || "yuncai-design").replace(/[\\/:*?"<>|]/g, "_");

  if (options.format === "svg") {
    const svgParts: string[] = [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`,
    ];
    if (!options.transparentBackground) {
      svgParts.push(`<rect width="${w}" height="${h}" fill="${escapeXml(doc.canvas.background)}" />`);
    }
    const emitNode = (node: DesignNode) => {
      if (!node.visible) return;
      const { x, y, width, height, rotation } = node.transform;
      const tf = rotation ? ` transform="rotate(${rotation} ${x + width / 2} ${y + height / 2})"` : "";
      const op = node.opacity < 1 ? ` opacity="${node.opacity}"` : "";
      if (node.type === "group") {
        svgParts.push(`<g${tf}${op}>`);
        node.children.forEach(emitNode);
        svgParts.push(`</g>`);
      } else if (node.type === "shape") {
        if (node.shapeKind === "rect") {
          svgParts.push(
            `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${node.cornerRadius}" fill="${escapeXml(node.fill)}"${node.stroke ? ` stroke="${escapeXml(node.stroke)}" stroke-width="${node.strokeWidth}"` : ""}${tf}${op} />`,
          );
        } else if (node.shapeKind === "ellipse") {
          svgParts.push(
            `<ellipse cx="${x + width / 2}" cy="${y + height / 2}" rx="${width / 2}" ry="${height / 2}" fill="${escapeXml(node.fill)}"${tf}${op} />`,
          );
        } else {
          svgParts.push(
            `<line x1="${x}" y1="${y}" x2="${x + width}" y2="${y + height}" stroke="${escapeXml(node.stroke || node.fill)}" stroke-width="${Math.max(1, node.strokeWidth || 2)}"${tf}${op} />`,
          );
        }
      } else if (node.type === "text") {
        const anchor = node.style.textAlign === "center" ? "middle" : node.style.textAlign === "right" ? "end" : "start";
        const tx = node.style.textAlign === "center" ? x + width / 2 : node.style.textAlign === "right" ? x + width : x;
        svgParts.push(
          `<text x="${tx}" y="${y + node.style.fontSize}" font-family="${escapeXml(node.style.fontFamily)}" font-size="${node.style.fontSize}" font-weight="${node.style.fontWeight}" fill="${escapeXml(node.style.color)}" text-anchor="${anchor}"${tf}${op}>${escapeXml(node.text)}</text>`,
        );
      } else if (node.type === "image") {
        const href = resolveAssetSrc(node);
        svgParts.push(
          `<image href="${escapeXml(href)}" x="${x}" y="${y}" width="${width}" height="${height}" preserveAspectRatio="none"${tf}${op} />`,
        );
      }
    };
    doc.children.forEach(emitNode);
    svgParts.push("</svg>");
    return {
      blob: new Blob([svgParts.join("\n")], { type: "image/svg+xml;charset=utf-8" }),
      filename: `${safeTitle}.svg`,
      width: w,
      height: h,
    };
  }

  if (options.format === "ora") {
    const encoder = new TextEncoder();
    const entries: ZipEntry[] = [
      { name: "mimetype", data: encoder.encode("image/openraster") },
    ];
    const layerXml: string[] = [];

    const renderSingleNodePng = async (node: DesignNode): Promise<Uint8Array> => {
      const lc = document.createElement("canvas");
      lc.width = Math.max(1, Math.round(node.transform.width));
      lc.height = Math.max(1, Math.round(node.transform.height));
      const lctx = lc.getContext("2d");
      if (!lctx) throw new Error("无法创建图层导出画布");
      if (node.type === "image") {
        const src = resolveAssetSrc(node);
        const img = src ? await loadExportImage(src) : null;
        if (!img) throw new Error(`导出校验失败：图片图层「${node.name}」素材无法加载`);
        lctx.drawImage(img, 0, 0, lc.width, lc.height);
      } else if (node.type === "shape") {
        lctx.beginPath();
        if (node.shapeKind === "rect") {
          lctx.roundRect(0, 0, lc.width, lc.height, Math.min(node.cornerRadius, lc.width / 2, lc.height / 2));
        } else if (node.shapeKind === "ellipse") {
          lctx.ellipse(lc.width / 2, lc.height / 2, lc.width / 2, lc.height / 2, 0, 0, Math.PI * 2);
        } else {
          lctx.moveTo(0, 0);
          lctx.lineTo(lc.width, lc.height);
        }
        if (node.shapeKind !== "line") {
          lctx.fillStyle = node.fill;
          lctx.fill();
        }
      } else if (node.type === "text") {
        lctx.font = `${node.style.fontWeight} ${node.style.fontSize}px ${node.style.fontFamily}`;
        lctx.fillStyle = node.style.color;
        lctx.textAlign = node.style.textAlign;
        const lines = wrapText(lctx, node.text, Math.max(20, lc.width));
        const lineH = node.style.fontSize * node.style.lineHeight;
        const tx = node.style.textAlign === "center" ? lc.width / 2 : node.style.textAlign === "right" ? lc.width : 0;
        let ty = node.style.fontSize;
        for (const line of lines) {
          lctx.fillText(line, tx, ty);
          ty += lineH;
        }
      }
      const b = await new Promise<Blob>((resolve, reject) => {
        lc.toBlob((res) => (res ? resolve(res) : reject(new Error("图层编码失败"))), "image/png");
      });
      return new Uint8Array(await b.arrayBuffer());
    };

    // OpenRaster stack 顺序为从上到下，因此反向遍历 children
    const flatNodes = [...doc.children].reverse();
    for (let i = 0; i < flatNodes.length; i++) {
      const node = flatNodes[i];
      if (node.type === "group" || node.type === "mask") continue;
      const layerPath = `data/layer-${i}.png`;
      const pngBytes = await renderSingleNodePng(node);
      entries.push({ name: layerPath, data: pngBytes });
      layerXml.push(
        `    <layer name="${escapeXml(node.name)}" src="${layerPath}" x="${Math.round(node.transform.x)}" y="${Math.round(node.transform.y)}" opacity="${node.opacity}" visibility="${node.visible ? "visible" : "hidden"}" />`,
      );
    }

    const merged = await exportDesignDocument(doc, resolveAssetSrc, { format: "png", scale: 1 });
    entries.push({ name: "mergedimage.png", data: new Uint8Array(await merged.blob.arrayBuffer()) });

    const stackXml = [
      `<?xml version="1.0" encoding="UTF-8"?>`,
      `<image version="0.0.6" w="${w}" h="${h}">`,
      `  <stack>`,
      ...layerXml,
      `  </stack>`,
      `</image>`,
    ].join("\n");
    entries.splice(1, 0, { name: "stack.xml", data: encoder.encode(stackXml) });

    const zipBytes = buildStoreZip(entries);
    return {
      blob: new Blob([zipBytes as unknown as BlobPart], { type: "image/openraster" }),
      filename: `${safeTitle}.ora`,
      width: w,
      height: h,
    };
  }

  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法创建 2D 导出画布");
  ctx.scale(scale, scale);

  if (!options.transparentBackground || options.format === "jpeg") {
    ctx.fillStyle = doc.canvas.background || "#FFFFFF";
    ctx.fillRect(0, 0, w, h);
  }

  const drawNode = async (node: DesignNode): Promise<void> => {
    if (!node.visible) return;
    ctx.save();
    ctx.globalAlpha = node.opacity;
    ctx.globalCompositeOperation = BLEND_TO_GCO[node.blendMode] ?? "source-over";
    const { x, y, width, height, rotation } = node.transform;
    if (rotation) {
      ctx.translate(x + width / 2, y + height / 2);
      ctx.rotate((rotation * Math.PI) / 180);
      ctx.translate(-(x + width / 2), -(y + height / 2));
    }

    if (node.type === "group") {
      for (const child of node.children) {
        await drawNode(child);
      }
    } else if (node.type === "image") {
      const src = resolveAssetSrc(node);
      const img = src ? await loadExportImage(src) : null;
      if (!img) {
        ctx.restore();
        throw new Error(`导出校验失败：图片图层「${node.name}」素材无法加载`);
      }
      ctx.drawImage(img, x, y, width, height);
    } else if (node.type === "shape") {
      ctx.beginPath();
      if (node.shapeKind === "rect") {
        const r = Math.min(node.cornerRadius, width / 2, height / 2);
        ctx.roundRect(x, y, width, height, r);
      } else if (node.shapeKind === "ellipse") {
        ctx.ellipse(x + width / 2, y + height / 2, width / 2, height / 2, 0, 0, Math.PI * 2);
      } else {
        ctx.moveTo(x, y);
        ctx.lineTo(x + width, y + height);
      }
      if (node.shapeKind !== "line") {
        ctx.fillStyle = node.fill;
        ctx.fill();
      }
      if (node.stroke && (node.strokeWidth > 0 || node.shapeKind === "line")) {
        ctx.strokeStyle = node.stroke || node.fill;
        ctx.lineWidth = Math.max(1, node.strokeWidth);
        ctx.stroke();
      }
    } else if (node.type === "text") {
      ctx.font = `${node.style.fontWeight} ${node.style.fontSize}px ${node.style.fontFamily}`;
      ctx.fillStyle = node.style.color;
      ctx.textAlign = node.style.textAlign;
      const lines = wrapText(ctx, node.text, Math.max(20, width));
      const lineH = node.style.fontSize * node.style.lineHeight;
      const tx =
        node.style.textAlign === "center"
          ? x + width / 2
          : node.style.textAlign === "right"
            ? x + width
            : x;
      let ty = y + node.style.fontSize;
      for (const line of lines) {
        ctx.fillText(line, tx, ty);
        ty += lineH;
      }
    }
    ctx.restore();
  };

  for (const child of doc.children) {
    await drawNode(child);
  }

  const mime =
    options.format === "jpeg"
      ? "image/jpeg"
      : options.format === "webp"
        ? "image/webp"
        : "image/png";
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("导出图片编码失败"))),
      mime,
      options.quality ?? 0.92,
    );
  });
  return {
    blob,
    filename: `${safeTitle}.${options.format}`,
    width: canvas.width,
    height: canvas.height,
  };
}
