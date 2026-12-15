import { describe, expect, it } from "vitest";
import {
  applyNleSnapshot,
  computeVideoOsWorldStatus,
  createEmptyNleProject,
  createTextOverlayClip,
  ensureVideoOsMeta,
  pushNleHistory,
  reorderVideoClips,
  splitSubtitleCueAtTimelineTime,
  splitV1ClipAtTimelineTime,
  takeNleSnapshot,
  withVideoOsVersion,
} from "../nle/nle-engine";
import { createMaedaAnimeFlashProject, MAEDA_TRIBUTE_BEATS } from "./video-os-presets";
import { DEFAULT_VIDEO_OS_DRAFT, VIDEO_OS_NAV_ITEMS } from "./video-os-types";

describe("AI Video OS v2.2 导航契约与 WorldState 状态计算", () => {
  it("不包含原版原型中的假团队成员(#team)与假设置(#settings)路由", () => {
    const ids = VIDEO_OS_NAV_ITEMS.map((item) => item.id);
    expect(ids).toHaveLength(11);
    expect(ids).toContain("dashboard");
    expect(ids).toContain("director");
    expect(ids).toContain("world");
    expect(ids).toContain("review");
    expect(ids).not.toContain("team");
    expect(ids).not.toContain("settings");
  });

  it("新建草稿默认值符合暖纸工作流初始设置", () => {
    expect(DEFAULT_VIDEO_OS_DRAFT.ratio).toBe("16:9");
    expect(DEFAULT_VIDEO_OS_DRAFT.plan).toEqual([true, true, true, false]);
    expect(DEFAULT_VIDEO_OS_DRAFT.quality).toBe("4K");
  });

  it("ensureVideoOsMeta / withVideoOsVersion / computeVideoOsWorldStatus 联动更新", () => {
    const base = createEmptyNleProject("测试视频项目");
    const meta = ensureVideoOsMeta(base);
    expect(meta.scenes.length).toBeGreaterThanOrEqual(3);
    expect(meta.versions[0]?.name).toBe("v1.0");

    const updated = withVideoOsVersion(
      {
        ...base,
        videoTrack: [
          {
            id: "v1-test",
            assetId: "a1",
            sourcePath: "D:/demo/shot1.mp4",
            mediaType: "video",
            label: "开场",
            sourceStart: 0,
            sourceEnd: 5,
            sourceDuration: 5,
            speed: 1,
            volume: 1,
            fit: "cover",
            motionPreset: "zoom_in",
            colorPreset: "warm_film",
            transitionAfter: "none",
            transitionDuration: 0.4,
            hasAudio: true,
            thumbs: [],
          },
        ],
      },
      "添加开场镜头",
    );

    expect(updated.videoOsMeta?.versions[0]?.text).toBe("添加开场镜头");
    const world = computeVideoOsWorldStatus(updated);
    expect(world.totalDurationSec).toBeCloseTo(5, 2);
    expect(world.visualScore).toBeGreaterThanOrEqual(90);
    expect(world.storyScore).toBe(100);
  });

  it("支持 V1 切分、拖拽重排及撤销/重做双向快照回滚", () => {
    const base = createEmptyNleProject("撤销与时间线测试");
    const initial = {
      ...base,
      videoTrack: [
        {
          id: "clip-1",
          assetId: "a1",
          sourcePath: "D:/demo/a.mp4",
          mediaType: "video" as const,
          label: "第一镜",
          sourceStart: 0,
          sourceEnd: 6,
          sourceDuration: 6,
          speed: 1,
          volume: 1,
          fit: "cover" as const,
          transitionAfter: "none" as const,
          transitionDuration: 0,
          hasAudio: true,
          thumbs: [],
        },
      ],
    };

    const h1 = pushNleHistory({ past: [], future: [] }, initial);
    const splitTrack = splitV1ClipAtTimelineTime(initial.videoTrack, 2.5);
    expect(splitTrack).not.toBeNull();
    expect(splitTrack).toHaveLength(2);

    const reordered = reorderVideoClips(splitTrack!, 0, 1);
    expect(reordered[0]?.id).not.toBe(splitTrack![0]?.id);

    const afterSplit = { ...initial, videoTrack: reordered };
    const snapBefore = h1.past[0]!;
    const futureSnap = takeNleSnapshot(afterSplit);
    const restored = applyNleSnapshot(afterSplit, snapBefore);
    expect(restored.videoTrack).toHaveLength(1);

    const redone = applyNleSnapshot(restored, futureSnap);
    expect(redone.videoTrack).toHaveLength(2);
  });

  it("麻枝准纯爱快闪模板初始化 8 幕场次、8 条左上作品角标与 8 条底部单层台词字幕", () => {
    const tribute = createMaedaAnimeFlashProject();
    expect(tribute.title).toContain("麻枝准");
    expect(tribute.ratio).toBe("16:9");
    expect(tribute.videoOsMeta?.scenes).toHaveLength(MAEDA_TRIBUTE_BEATS.length);
    expect(tribute.overlayTrack).toHaveLength(MAEDA_TRIBUTE_BEATS.length);
    expect(tribute.subtitleTrack).toHaveLength(MAEDA_TRIBUTE_BEATS.length);

    const badge = createTextOverlayClip("badge", 1.5, 2.0);
    expect(badge.mediaType).toBe("text");
    const splitSubs = splitSubtitleCueAtTimelineTime(tribute.subtitleTrack, 1.2);
    expect(splitSubs?.length).toBe(MAEDA_TRIBUTE_BEATS.length + 1);
  });
});
