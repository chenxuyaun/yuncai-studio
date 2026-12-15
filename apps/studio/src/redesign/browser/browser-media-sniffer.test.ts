import { describe, expect, it } from "vitest";
import {
  BUILD_MEDIA_SNIFFER_JS,
  animeClipsToCollectorItems,
  downloadsToCollectorItems,
  formatBytesCompact,
  parseSniffedMediaPayload,
} from "./browser-media-sniffer";

describe("browser-media-sniffer 网页媒体嗅探与下载归一", () => {
  it("BUILD_MEDIA_SNIFFER_JS 为自包含 IIFE 且覆盖 Mixkit/HTML5/Sakugabooru 选择器", () => {
    expect(BUILD_MEDIA_SNIFFER_JS.startsWith("(() => {")).toBe(true);
    expect(BUILD_MEDIA_SNIFFER_JS.endsWith("})()")).toBe(true);
    expect(BUILD_MEDIA_SNIFFER_JS).toContain("data-audio-player-preview-url-value");
    expect(BUILD_MEDIA_SNIFFER_JS).toContain("data-file-url");
  });

  it("parseSniffedMediaPayload 正确归类视频/音频、去重、剥离 www 并兜底标题", () => {
    const raw = JSON.stringify({
      host: "www.sakugabooru.com",
      items: [
        {
          url: "https://www.sakugabooru.com/data/clannad_snow_scene.mp4",
          kindHint: "",
          title: "",
          thumbUrl: "https://www.sakugabooru.com/data/preview/clannad_snow_scene.jpg",
          resolutionLabel: "1920x1080",
        },
        {
          url: "https://www.sakugabooru.com/data/clannad_snow_scene.mp4",
          kindHint: "video",
          title: "duplicate",
        },
        {
          url: "https://assets.mixkit.co/music/preview/mixkit-piano-ballad.mp3",
          kindHint: "audio",
          title: "Anime Piano Ballad",
          durationLabel: "1:42",
        },
        {
          url: "javascript:alert(1)",
          kindHint: "video",
          title: "bad",
        },
      ],
    });

    const parsed = parseSniffedMediaPayload(raw);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({
      kind: "video",
      title: "clannad snow scene",
      formatLabel: "MP4",
      sourceHost: "sakugabooru.com",
      resolutionLabel: "1920x1080",
    });
    expect(parsed[1]).toMatchObject({
      kind: "audio",
      title: "Anime Piano Ballad",
      formatLabel: "MP3",
      durationLabel: "1:42",
    });
  });

  it("downloadsToCollectorItems 过滤非媒体文件并保留 localPath 与体积", () => {
    const items = downloadsToCollectorItems([
      {
        path: "C:/dl/air_op.mp3",
        fileName: "air_op.mp3",
        kind: "audio",
        sizeBytes: 3_145_728,
        modifiedMs: 2000,
      },
      {
        path: "C:/dl/readme.txt",
        fileName: "readme.txt",
        kind: "other",
        sizeBytes: 120,
        modifiedMs: 1000,
      },
      {
        path: "C:/dl/clannad_cut.mp4",
        fileName: "clannad_cut.mp4",
        kind: "video",
        sizeBytes: 524_288,
        modifiedMs: 1500,
      },
    ]);

    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      kind: "audio",
      formatLabel: "MP3",
      sourceHost: "已下载",
      localPath: "C:/dl/air_op.mp3",
    });
    expect(formatBytesCompact(items[0]!.sizeBytes)).toBe("3.0MB");
    expect(formatBytesCompact(items[1]!.sizeBytes)).toBe("512KB");
  });

  it("识别高清等级并标记 480P 以下低清警告且按分辨率排序", () => {
    const raw = JSON.stringify({
      host: "example.com",
      items: [
        {
          url: "https://cdn.example.com/preview_clip.mp4",
          kindHint: "video",
          title: "Low Preview",
          resolutionLabel: "640x360",
        },
        {
          url: "https://cdn.example.com/hd_clip.mp4",
          kindHint: "video",
          title: "Master HD",
          resolutionLabel: "1920x1080",
        },
      ],
    });
    const parsed = parseSniffedMediaPayload(raw);
    expect(parsed[0]!.title).toBe("Master HD");
    expect(parsed[0]!.qualityTier).toBe("1080P");
    expect(parsed[0]!.lowQualityWarning).toBe(false);
    expect(parsed[1]!.qualityTier).toBe("SD");
    expect(parsed[1]!.lowQualityWarning).toBe(true);

    const anime = animeClipsToCollectorItems([
      {
        id: "sb-1002",
        title: "clannad · sakura",
        videoUrl: "https://www.sakugabooru.com/data/hd.mp4",
        previewUrl: "https://www.sakugabooru.com/data/preview/hd.jpg",
        width: 1920,
        height: 1080,
        fileSize: 4200000,
        fileExt: "MP4",
        tags: ["clannad"],
        detailUrl: "https://www.sakugabooru.com/post/show/1002",
        qualityTier: "1080P+",
      },
    ]);
    expect(anime[0]).toMatchObject({
      qualityTier: "1080P",
      lowQualityWarning: false,
      resolutionLabel: "1920×1080",
      sourceHost: "sakugabooru.com",
    });
  });
});
