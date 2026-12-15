import { describe, expect, it } from "vitest";
import { createEmptyNleProject } from "./nle-engine";
import { batchRenderNleRatios, runNleDirectorCritic } from "./nle-critic";
import type { NleVideoClip } from "./nle-types";

function makeClip(partial: Partial<NleVideoClip> & { id: string }): NleVideoClip {
  return {
    assetId: "a1",
    sourcePath: "D:/clips/a.mp4",
    mediaType: "video",
    label: "主镜",
    sourceStart: 0,
    sourceEnd: 3,
    sourceDuration: 10,
    speed: 1,
    volume: 1,
    fit: "cover",
    transitionAfter: "none",
    transitionDuration: 0.5,
    hasAudio: true,
    thumbs: [],
    ...partial,
  };
}

describe("nle-critic & multi-ratio batch delivery", () => {
  it("combines deterministic health checks and LLM continuity critic findings", async () => {
    const st = createEmptyNleProject("审片工程");
    st.ratio = "9:16";
    st.videoTrack = [makeClip({ id: "v1", fit: "contain", sourceStart: 0, sourceEnd: 3 })];

    const report = await runNleDirectorCritic(st, {
      customLlm: async () =>
        JSON.stringify({
          findings: [
            {
              severity: "warn",
              title: "开场缺少情绪钩子花字",
              detail: "前 2 秒画面无文本引导，竖屏完播易流失。",
              timeSec: 0,
              fixPrompt: "在 0 秒加个标题花字：三秒看懂核心反转",
            },
          ],
        }),
    });

    expect(report.llmUsed).toBe(true);
    expect(report.verdict).toBe("WARN");
    expect(report.findings.some((f) => f.code === "contain_black_bars")).toBe(true);
    expect(report.findings.some((f) => f.title.includes("情绪钩子"))).toBe(true);
  });

  it("batch renders multiple ratios and adapts aspect mismatch clips to blur_fill", async () => {
    const st = createEmptyNleProject("多端批产");
    st.assets = [
      {
        id: "a-land",
        name: "land.mp4",
        sourcePath: "D:/land.mp4",
        mediaType: "video",
        durationSec: 10,
        width: 1920,
        height: 1080,
        hasAudio: true,
        thumbs: [],
        addedAt: 1,
      },
    ];
    st.videoTrack = [makeClip({ id: "v1", assetId: "a-land", fit: "cover" })];

    const renderedStates: Array<{ ratio: string; fit: string; title: string }> = [];
    const results = await batchRenderNleRatios(st, ["16:9", "9:16"], {
      renderFn: async (next) => {
        renderedStates.push({
          ratio: next.ratio,
          fit: next.videoTrack[0].fit,
          title: next.title,
        });
        return {
          outputPath: `D:/out/${next.title}.mp4`,
          fileSize: 1024,
          expectedDurationSec: 3,
          actualDurationSec: 3,
          width: next.ratio === "9:16" ? 720 : 1280,
          height: next.ratio === "9:16" ? 1280 : 720,
          verified: true,
          warnings: [],
        };
      },
    });

    expect(results).toHaveLength(2);
    expect(renderedStates[0]).toMatchObject({ ratio: "16:9", fit: "cover" });
    expect(renderedStates[1]).toMatchObject({ ratio: "9:16", fit: "blur_fill" });
  });

  it("reports layered critic status with unknown contentReview and fails on failed lastRender", async () => {
    const st = createEmptyNleProject("分层审片");
    st.ratio = "16:9";
    st.videoTrack = [makeClip({ id: "v1", fit: "cover", sourceStart: 0, sourceEnd: 3 })];
    st.lastRender = {
      outputPath: "D:/out/bad.mp4",
      fileSize: 512,
      expectedDurationSec: 3,
      actualDurationSec: 1.1,
      width: 1280,
      height: 720,
      verified: false,
      warnings: [],
      blockingDefects: ["时长偏差超过 0.8s"],
    };

    const report = await runNleDirectorCritic(st, { skipRemote: true });
    expect(report.layers.contentReview.status).toBe("unknown");
    expect(report.layers.fileVerification.status).toBe("failed");
    expect(report.verdict).toBe("NEEDS_FIX");
  });

  it("distinguishes real VLM frame inspection from text-only critic evaluation", async () => {
    const st = createEmptyNleProject("视觉实审分层测试");
    st.ratio = "16:9";
    st.videoTrack = [makeClip({ id: "v1", fit: "cover", sourceStart: 0, sourceEnd: 3 })];
    st.lastRender = {
      outputPath: "D:/out/v2.mp4",
      fileSize: 2048,
      expectedDurationSec: 3,
      actualDurationSec: 3,
      width: 1280,
      height: 720,
      verified: true,
      warnings: [],
    };

    const textOnly = await runNleDirectorCritic(st, {
      customVisualReview: async () => ({
        source: "unavailable",
        inspectedFrames: [],
        timestampsSec: [],
        findings: [],
        note: "未配置 VLM",
      }),
      customLlm: async () => JSON.stringify({ findings: [] }),
    });
    expect(textOnly.visualReviewed).toBe(false);
    expect(textOnly.layers.contentReview.status).toBe("unknown");
    expect(textOnly.layers.contentReview.detail).toContain("未实看成片画面");

    const vlmOk = await runNleDirectorCritic(st, {
      customVisualReview: async () => ({
        source: "vision",
        model: "Qwen/Qwen3-VL-8B-Instruct",
        inspectedFrames: ["D:/thumbs/r0.jpg", "D:/thumbs/r1.jpg"],
        timestampsSec: [0.3, 1.8],
        summary: "雪夜与盛夏色调连贯，无明显黑边",
        findings: [
          {
            severity: "warn",
            title: "中段存在轻微画风差异",
            detail: "1.8s 处混入偏搞笑走廊镜",
            timeSec: 1.8,
            fixPrompt: "替换为同作画风格特写",
          },
        ],
      }),
      customLlm: async () => JSON.stringify({ findings: [] }),
    });
    expect(vlmOk.visualReviewed).toBe(true);
    expect(vlmOk.visualModel).toBe("Qwen/Qwen3-VL-8B-Instruct");
    expect(vlmOk.inspectedFrames).toHaveLength(2);
    expect(vlmOk.layers.contentReview.status).toBe("evaluated");
    expect(vlmOk.findings.some((f) => f.title.includes("[VLM 实看成片]"))).toBe(true);
  });
});
