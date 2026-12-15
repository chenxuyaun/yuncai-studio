import { describe, expect, it } from "vitest";
import {
  inspectImageFile,
  MAX_ASSET_UPLOAD_BYTES,
  MAX_ASSET_UPLOAD_REQUEST_BYTES,
  MAX_ASSET_UPLOAD_BASE64_BYTES,
} from "./asset-upload";

const PNG_HEADER = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

function fileOf(bytes: Uint8Array, name: string, type = ""): File {
  return new File([bytes], name, { type });
}

describe("inspectImageFile", () => {
  it("按文件头接受 PNG，并报告 Base64 传输体积", async () => {
    const result = await inspectImageFile(fileOf(PNG_HEADER, "cover.bin", "application/octet-stream"));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.format).toBe("png");
      expect(result.mime).toBe("image/png");
      expect(result.base64Bytes).toBe(Math.ceil(PNG_HEADER.byteLength / 3) * 4);
    }
  });

  it("改扩展名但内容不是图片会被拒绝", async () => {
    const result = await inspectImageFile(fileOf(new TextEncoder().encode("not an image"), "fake.png", "image/png"));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("不是受支持的图片内容");
  });

  it("超过 20 MB 原文件上限时明确拒绝", async () => {
    const big = new Uint8Array(MAX_ASSET_UPLOAD_BYTES + 1);
    big.set(PNG_HEADER);
    const result = await inspectImageFile(fileOf(big, "huge.png", "image/png"));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("超过单张");
  });

  it("Base64 传输上限与后端 32 MB 请求体保护一致", () => {
    expect(MAX_ASSET_UPLOAD_BASE64_BYTES).toBeLessThan(MAX_ASSET_UPLOAD_REQUEST_BYTES);
    expect(MAX_ASSET_UPLOAD_REQUEST_BYTES).toBe(32 * 1024 * 1024);
  });

  it("接受 SVG 设计素材", async () => {
    const svg = new TextEncoder().encode('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>');
    const result = await inspectImageFile(fileOf(svg, "logo.svg", "image/svg+xml"));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.format).toBe("svg");
  });
});
