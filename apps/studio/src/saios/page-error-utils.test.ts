import { describe, expect, it } from "vitest";
import { describeError, isChunkLoadError } from "./page-error-utils";

describe("describeError", () => {
  it("extracts message from Error instances", () => {
    expect(describeError(new Error("加载失败"))).toBe("加载失败");
  });

  it("falls back to error name for empty messages", () => {
    const empty = new Error("");
    expect(describeError(empty)).toBe("Error");
  });

  it("trims plain strings", () => {
    expect(describeError("  网络超时  ")).toBe("网络超时");
    expect(describeError("   ")).toBe("未知错误");
  });

  it("serializes plain objects and primitives", () => {
    expect(describeError({ code: 42 })).toBe('{"code":42}');
    expect(describeError(404)).toBe("404");
    expect(describeError(null)).toBe("null");
  });

  it("handles circular references without throwing", () => {
    const a: Record<string, unknown> = { name: "loop" };
    a.self = a;
    expect(describeError(a)).toBe("[object Object]");
  });
});

describe("isChunkLoadError", () => {
  it("detects vite dynamic import failures", () => {
    const err = new TypeError(
      'Failed to fetch dynamically imported module: http://127.0.0.1:5173/src/saios/pages/SaiosVideoPage.tsx',
    );
    expect(isChunkLoadError(err)).toBe(true);
  });

  it("detects webpack-style chunk load messages", () => {
    expect(isChunkLoadError(new Error("Loading chunk 5 failed."))).toBe(true);
    expect(isChunkLoadError(new Error("ChunkLoadError: Loading chunk 7 failed."))).toBe(true);
  });

  it("does not classify ordinary render errors as chunk load", () => {
    expect(isChunkLoadError(new Error("Cannot read properties of undefined"))).toBe(false);
    expect(isChunkLoadError("Loading chunk 5 failed.")).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
  });
});
