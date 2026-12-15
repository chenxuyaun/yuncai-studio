import { saiosAssetUrl, saiosRpc } from "../saios/saios-api";

export interface ImageInspiration {
  id: string;
  title: string;
  category: string;
  sourceUrl: string;
  notes: string;
  tags: string[];
  imagePath: string;
  createdAt: number;
  updatedAt: number;
}

interface ImageInspirationState {
  items: ImageInspiration[];
}

export async function listImageInspirations(): Promise<ImageInspiration[]> {
  const state = await saiosRpc<ImageInspirationState>("image_inspirations");
  return state.items ?? [];
}

export async function saveImageInspiration(entry: ImageInspiration): Promise<ImageInspiration[]> {
  const state = await saiosRpc<ImageInspirationState>("save_image_inspiration", { entry });
  return state.items ?? [];
}

export async function deleteImageInspiration(id: string): Promise<ImageInspiration[]> {
  const state = await saiosRpc<ImageInspirationState>("delete_image_inspiration", { id });
  return state.items ?? [];
}

export async function reverseImageInspirationPrompt(id: string): Promise<ImageInspiration[]> {
  const state = await saiosRpc<ImageInspirationState>("reverse_image_inspiration_prompt", { id });
  return state.items ?? [];
}

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.readAsDataURL(blob);
  });
}

/** Upload a local or bundled image into the app data directory and return its durable path. */
export async function saveImageInspirationAsset(blob: Blob): Promise<{ imagePath: string; previewUrl: string }> {
  const dataUrl = await readAsDataUrl(blob);
  const dataBase64 = dataUrl.includes(",") ? dataUrl.slice(dataUrl.indexOf(",") + 1) : dataUrl;
  const result = await saiosRpc<string | { path?: string; filePath?: string }>("upload_image_base64", {
    dataBase64,
    prefix: "inspiration",
  });
  const imagePath = typeof result === "string" ? result : result.filePath || result.path || "";
  if (!imagePath) throw new Error("图片未能保存到云章数据目录");
  return { imagePath, previewUrl: saiosAssetUrl(imagePath) };
}

export function imageInspirationPreview(imagePath: string): string {
  return saiosAssetUrl(imagePath);
}
