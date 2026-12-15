/** 画布图片工具弹窗的挂载点：按当前 dialog 状态渲染对应编辑器。 */
import { assetUrl } from "../../lib/api";
import type { CanvasImageTools } from "../../hooks/use-canvas-image-tools.hook";
import { CanvasImageCropDialog } from "./canvas-image-crop-dialog.component";
import { CanvasImageSplitDialog } from "./canvas-image-split-dialog.component";
import { CanvasImageUpscaleDialog } from "./canvas-image-upscale-dialog.component";

export function CanvasImageDialogs({ tools }: { tools: CanvasImageTools }) {
  const node = tools.target;
  if (!tools.dialog || !node?.content) return null;
  const src = assetUrl(node.content);

  if (tools.dialog === "crop") {
    return (
      <CanvasImageCropDialog
        src={src}
        busy={tools.busy}
        onClose={tools.close}
        onConfirm={(rect) => void tools.crop(rect)}
      />
    );
  }
  if (tools.dialog === "split") {
    return (
      <CanvasImageSplitDialog
        src={src}
        busy={tools.busy}
        onClose={tools.close}
        onConfirm={(rows, columns) => void tools.split(rows, columns)}
      />
    );
  }
  return (
    <CanvasImageUpscaleDialog
      src={src}
      busy={tools.busy}
      onClose={tools.close}
      onConfirm={(factor) => void tools.upscale(factor)}
    />
  );
}
