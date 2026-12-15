import { presentationSchema, type ToolkitPresentation } from "./toolkit-creative";

export type PresentationImage = { data: string; width: number; height: number };

export async function buildNativePresentation(
  presentation: ToolkitPresentation,
  loadImage: (path: string) => Promise<PresentationImage>,
): Promise<Blob> {
  const draft = presentationSchema.parse(presentation);
  const { default: PptxGenJS } = await import("pptxgenjs");
  const pptx = new PptxGenJS();
  pptx.layout = "LAYOUT_WIDE";
  pptx.title = draft.title;
  const fontFace = "Microsoft YaHei";

  for (const [index, { title, points, imagePath }] of draft.slides.entries()) {
    const slide = pptx.addSlide();
    const isCover = index === 0;
    const image = imagePath ? await loadImage(imagePath) : null;
    slide.background = { color: isCover ? "12213A" : "F9FAFD" };
    slide.addShape(pptx.ShapeType.rect, {
      x: 0.63, y: isCover ? 1.05 : 0.54, w: 0.64, h: 0.08, line: { transparency: 100 }, fill: { color: "3B82F6" },
    });
    slide.addText(title, {
      x: 0.63, y: isCover ? 1.33 : 0.77, w: image && isCover ? 6.4 : 11.9, h: isCover ? 1.5 : 0.92,
      fontFace, fontSize: isCover ? 36 : 27, bold: true, color: isCover ? "FFFFFF" : "15233C", margin: 0, fit: "shrink",
      valign: "middle",
    });
    for (const [i, point] of points.entries()) {
      slide.addText(point, {
        x: 0.69, y: (isCover ? 3.0 : 1.95) + i * 0.85, w: image ? 6.1 : 11.6, h: 0.78,
        fontFace, fontSize: 18, color: isCover ? "CBD5E1" : "334155", margin: 0, fit: "shrink",
        breakLine: false, valign: "middle",
      });
    }
    if (image) {
      if (!(image.width > 0 && image.height > 0)) throw new Error(`第 ${index + 1} 页配图尺寸无效。`);
      const scale = Math.min(5.15 / image.width, 4.8 / image.height);
      const w = image.width * scale;
      const h = image.height * scale;
      slide.addImage({ data: image.data, x: 7 + (5.15 - w) / 2, y: 1.9 + (4.8 - h) / 2, w, h });
    }
    if (!isCover) {
      slide.addText(String(index + 1), {
        x: 11.9, y: 6.85, w: 0.7, h: 0.28, fontFace, fontSize: 10, color: "64748B", align: "right", margin: 0,
      });
    }
  }
  const output = await pptx.write({ outputType: "blob", compression: true });
  if (!(output instanceof Blob) || output.size === 0) throw new Error("PPT 文件未生成。");
  return output;
}
