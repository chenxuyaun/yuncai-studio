/** 画布图片工具：把像素级变换交给 Rust（`image_transform`），前端只负责交互。 */
import { invoke, inTauri } from "./api-base";

export type ImageOp =
  | { kind: "crop"; x: number; y: number; width: number; height: number }
  | { kind: "rotate"; degrees: number }
  | { kind: "split"; rows: number; columns: number }
  | { kind: "upscale"; factor: number };

export interface ImagePiece {
  path: string;
  width: number;
  height: number;
}

/**
 * 执行一次变换，返回落盘后的资产（裁剪/旋转/放大 1 张，拆分 N 张）。
 * 浏览器预览里没有本地写权限，直接抛一句人话，让调用方显示提示。
 */
export async function imageTransform(source: string, op: ImageOp): Promise<ImagePiece[]> {
  if (!inTauri) {
    throw new Error("图片编辑需要桌面版（浏览器预览没有本地文件写权限）");
  }
  return invoke<ImagePiece[]>("image_transform", { source, op });
}
