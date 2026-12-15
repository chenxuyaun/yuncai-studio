import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Sidebar } from "./components/Sidebar";
import { StoryExperiencePanel } from "./components/StoryExperiencePanel";
import { StoryNkgPanel } from "./components/StoryNkgPanel";
import { StoryReferencePackEditor } from "./components/StoryReferencePackEditor";
import { LiveStoryVideoPage } from "./LiveStoryVideoPage";
import type { StoryAssetView, StoryShotView } from "./story-video-api";

describe("Story-to-Video frontend integration (P1 + P2)", () => {
  it("exposes the 剧集 entry in the redesigned sidebar when enabled", () => {
    const html = renderToStaticMarkup(createElement(Sidebar, {
      view: "story-video",
      setView: () => {},
      projects: [],
      currentId: "",
      onOpen: () => {},
      onNew: () => {},
      busy: false,
      availableViews: ["chat", "story-video", "works", "inspire"],
    }));

    expect(html).toContain("剧集");
    expect(html).toContain("bg-[#FF7545]");
  });

  it("renders the clean warm-paper Story-to-Video studio shell", () => {
    const html = renderToStaticMarkup(createElement(LiveStoryVideoPage, { active: false }));
    expect(html).toContain("剧集生产");
    expect(html).toContain("载入 12 镜演示剧");
    expect(html).toContain("小说转视频");
  });

  it("renders P2 ReferencePack editor with bound slots and director override controls", () => {
    const asset: StoryAssetView = {
      assetId: "ast_lin",
      entityId: "ent_lin",
      assetFamily: "character",
      scope: "story_global",
      name: "林砚",
      canonicalSpec: { identityLockPrompt: "深蓝大衣" },
      activeVersionId: "asv_1",
      activeVersionNo: 1,
      lockStatus: "locked",
      versions: [
        {
          versionId: "asv_1",
          versionNo: 1,
          approvalStatus: "approved",
          specDeltaNote: "初始定妆",
          isActive: true,
          createdAt: 1,
        },
      ],
      storyStates: [],
    };
    const shot: StoryShotView = {
      shotId: "shot_01",
      storyId: "story_demo",
      episodeId: "ep_01",
      episodeShotOrder: 2,
      storyClock: { dayIndex: 1, orderIndex: 2, displayTime: "第一夜" },
      shotPurpose: "林砚拾起银戒",
      durationSec: 5,
      filmDsl: {
        cast: [{ assetId: "ast_lin", action: "伸手拾起", screenPosition: "center", emotion: "震惊" }],
        location: { assetId: "ast_study", viewAngle: "wide" },
        props: [],
        camera: { framing: "medium", angle: "eye", motion: "slow_push_in", motionSpeed: "slow" },
        audio: { dialogue: [] },
        transitionOut: { inheritsPrevTailFrame: true },
      },
      referencePack: {
        packId: "rfp_test",
        stage: "keyframe",
        maxSlotsBudget: 4,
        items: [
          {
            slotIndex: 0,
            role: "character_identity",
            assetId: "ast_lin",
            assetVersionId: "asv_1",
            promptAlias: "图1",
          },
        ],
        degradedSlots: [],
      },
      lifecycleState: "planned",
      takes: [],
    };

    const html = renderToStaticMarkup(
      createElement(StoryReferencePackEditor, {
        shot,
        assets: [asset],
        busy: false,
        onRecompile: () => {},
      }),
    );

    expect(html).toContain("ReferencePack 多图参考编排");
    expect(html).toContain("图1");
    expect(html).toContain("林砚");
    expect(html).toContain("尾帧接戏已启用");
    expect(html).toContain("导演槽位编排");
  });

  it("renders P2 3-layer NKG panel with time-slice controls and epistemic matrix header", () => {
    const html = renderToStaticMarkup(
      createElement(StoryNkgPanel, {
        storyId: "story_demo",
        shots: [],
        clues: [
          {
            clueId: "clue_ring",
            description: "银戒内圈刻有苏沈合纹",
            status: "planned",
          },
        ],
        refreshNonce: 0,
      }),
    );

    expect(html).toContain("三层叙事知识图谱");
    expect(html).toContain("全部开放态");
    expect(html).toContain("Layer 3 · 角色认知防剧透矩阵");
    expect(html).toContain("Layer 1 · 实体与时态关系");
    expect(html).toContain("Layer 2 · 事件因果链");
  });

  it("renders P3 Production Experience Memory panel with candidate/confirmed badges", () => {
    const html = renderToStaticMarkup(
      createElement(StoryExperiencePanel, {
        experiences: [
          {
            experienceId: "exp_01",
            scope: "story",
            storyId: "story_demo",
            providerProtocol: "any",
            modelId: "any",
            category: "motion_control",
            patternSummary: "近景拾物需明确手腕与手指轨迹",
            recommendedRule: {
              motionHint: "右手自然捏起银戒并抬至胸前",
              negativeHint: "手部冻结不动",
            },
            status: "candidate",
            authorConfirmed: false,
            createdAt: 1,
            updatedAt: 1,
          },
        ],
        busy: false,
        onCreate: () => {},
        onUpdateStatus: () => {},
        onDelete: () => {},
      }),
    );

    expect(html).toContain("生产经验记忆");
    expect(html).toContain("候选待确认");
    expect(html).toContain("确认生效");
    expect(html).toContain("手部冻结不动");
  });
});
