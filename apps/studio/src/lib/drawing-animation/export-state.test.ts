import { describe, expect, it } from "vitest";
import { retryLinkNotice, retrySaveNotice, saveResultNotice } from "./export-state";

const OUTPUT = "D:\\fixtures\\yuncai\\videos\\drawing-test.mp4";

describe("drawing export/link state", () => {
  it("导出成功且关联成功：显示关联已保存并保留成片", () => {
    const notice = saveResultNotice({ mode: "export", outputPath: OUTPUT, linkOk: true });
    expect(notice.kind).toBe("ok");
    expect(notice.title).toContain("视频已生成");
    expect(notice.outputPath).toBe(OUTPUT);
    expect(notice.retry).toBeUndefined();
  });

  it("工程保存成功但关联失败：保留可播放成片并给出重试关联", () => {
    const notice = saveResultNotice({ mode: "export", outputPath: OUTPUT, linkOk: false, linkError: "db locked" });
    expect(notice.kind).toBe("warn");
    expect(notice.title).toBe("视频已生成，工程关联失败");
    expect(notice.outputPath).toBe(OUTPUT);
    expect(notice.retry).toBe("link");
    expect(notice.detail).toContain("重试不会重新渲染");
  });

  it("重试关联成功：仍保留原成片路径", () => {
    const notice = retryLinkNotice({ outputPath: OUTPUT, ok: true });
    expect(notice.kind).toBe("ok");
    expect(notice.outputPath).toBe(OUTPUT);
    expect(notice.title).toContain("关联已修复");
  });

  it("重试关联仍失败：保留成片与重试入口", () => {
    const notice = retryLinkNotice({ outputPath: OUTPUT, ok: false, error: "still down" });
    expect(notice.kind).toBe("warn");
    expect(notice.outputPath).toBe(OUTPUT);
    expect(notice.retry).toBe("link");
  });

  it("重试保存成功但关联再次失败：不能显示「关联完成」", () => {
    const notice = retrySaveNotice({ outputPath: OUTPUT, saveOk: true, linkOk: false, linkError: "link down" });
    expect(notice).not.toBeNull();
    expect(notice!.kind).toBe("warn");
    expect(notice!.title).toBe("视频已生成，工程关联失败");
    expect(notice!.retry).toBe("link");
    expect(notice!.outputPath).toBe(OUTPUT);
    expect(notice!.title).not.toContain("关联完成");
  });

  it("重试保存成功且关联成功：完成状态保留成片", () => {
    const notice = retrySaveNotice({ outputPath: OUTPUT, saveOk: true, linkOk: true });
    expect(notice!.kind).toBe("ok");
    expect(notice!.title).toContain("成片关联完成");
    expect(notice!.outputPath).toBe(OUTPUT);
  });

  it("重试保存仍失败：不覆盖原错误（返回 null）", () => {
    expect(retrySaveNotice({ outputPath: OUTPUT, saveOk: false })).toBeNull();
  });
});
