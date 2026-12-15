import { describe, expect, it } from "vitest";
import { buildFallbackCreatorPlan } from "../creator-flow/script-planner";
import type { CreatorFlowDraftRecord } from "../creator-flow/creator-flow-store";
import {
  approveTaskScript,
  canTransitionStage,
  createBacklogTaskDraft,
  DEFAULT_DEMO_TOPIC,
  deriveActivityState,
  isBlankDemoDraft,
  migrateLegacyDraftToTask,
  transitionTaskStage,
} from "./task-machine";
import { canAutomationActOnActivity } from "./contracts";
import { runScriptHealReaction } from "./reactions-engine";
import {
  createStoryAssetCard,
  extractInitialAssetBible,
  resolveShotVisualInput,
} from "./asset-bible";
import { applyCanvasAgentCommand } from "./canvas-agent";
import { buildPlanFromStoryText, buildProductMarketingBundle } from "./story-marketing-importer";
import { CREATOR_STYLE_PACKS } from "../creator-flow/style-packs";
import { computeChineseTextDiff } from "./text-diff";
import { executeProviderChain } from "./provider-registry";
import { buildCreationKanbanColumns } from "./kanban-model";
import { runBacklogBatchPlan } from "./batch-planner";
import { computeRetroSummary } from "./retro-model";
import { appendCheckpoint, createCheckpoint, restoreCheckpointToPlan } from "./checkpoint-store";
import { appendTraceEvent, createTraceEvent, summarizeTraceEvents } from "./trace-log";
import { BUILTIN_CHANNEL_PRESETS, formatChannelRulesForPrompt } from "./channel-rules";
import { evaluateScriptQuality } from "./script-critic";
import { computeExactAlignedDurations } from "../creator-flow/tts-voiceover";

function makeLegacyDraft(overrides: Partial<CreatorFlowDraftRecord> = {}): CreatorFlowDraftRecord {
  const topic = overrides.topic ?? "大雪过后北京实现雪人自由";
  return {
    id: "project-1",
    updatedAt: 1700000000000,
    topic,
    primaryPlatform: "douyin",
    selectedPlatforms: ["douyin"],
    stylePackId: "film-35mm",
    subjectLock: "",
    anchorFirstImage: true,
    plan: buildFallbackCreatorPlan({ topic, shotCount: 6 }),
    shotImages: {},
    ...overrides,
  };
}

describe("Creation ADE Foundation — Milestone 1 (task-machine & text-diff)", () => {
  it("enforces Plan/Build gate: blocks review_script -> producing until script is approved", () => {
    const draft = makeLegacyDraft();
    const task = migrateLegacyDraftToTask(draft);
    expect(task.stage).toBe("review_script");
    expect(task.scriptReview?.approvedAt).toBeNull();

    const blocked = transitionTaskStage(task, "producing");
    expect(blocked.ok).toBe(false);

    const approved = approveTaskScript(task, "北京这场雪下完，胡同和写字楼下突然冒出一排排雪人。", 1700000001000);
    expect(approved.scriptReview?.approvedAt).toBe(1700000001000);

    const allowed = transitionTaskStage(approved, "producing", 1700000002000);
    expect(allowed.ok).toBe(true);
    if (allowed.ok) {
      expect(allowed.task.stage).toBe("producing");
    }
  });

  it("blocks illegal jumps (backlog -> published) and permits safe rollbacks", () => {
    expect(canTransitionStage("backlog", "published")).toBe(false);
    expect(canTransitionStage("review_media", "review_script")).toBe(true);
    expect(canTransitionStage("ready_to_publish", "published")).toBe(true);
  });

  it("migrates legacy drafts to exact ADE stages and filters untouched blank demo drafts", () => {
    const withVideo = migrateLegacyDraftToTask(
      makeLegacyDraft({ lastVideoPath: "C:\\videos\\out.mp4", lastVideoDuration: 42.5 }),
    );
    expect(withVideo.stage).toBe("ready_to_publish");
    expect(withVideo.hasFinalVideo).toBe(true);

    const withImgs = migrateLegacyDraftToTask(
      makeLegacyDraft({ shotImages: { "shot-1": "a.jpg", "shot-2": "b.jpg" } }),
    );
    expect(withImgs.stage).toBe("review_media");
    expect(withImgs.readyImageCount).toBe(2);

    const blankDemo = makeLegacyDraft({ topic: DEFAULT_DEMO_TOPIC, shotImages: {}, lastVideoPath: null });
    expect(isBlankDemoDraft(blankDemo)).toBe(true);

    const backlogDraft = createBacklogTaskDraft({ topic: "2026开源ADE格局", primaryPlatform: "xhs" });
    const backlogTask = migrateLegacyDraftToTask(backlogDraft);
    expect(backlogTask.stage).toBe("backlog");
    expect(isBlankDemoDraft(backlogDraft)).toBe(false);
  });

  it("computes accurate Chinese de-slop diff and detects cleared AI cliches", () => {
    const before = "雪人自由的背后，是北京人憋了三年的情绪出口。建议收藏，赶紧抄作业！";
    const after = "这场雪下完，很多北京人在楼下堆起了雪人，难得放松了一回。";

    const diff = computeChineseTextDiff(before, after);
    expect(diff.changed).toBe(true);
    expect(diff.clearedCliches).toContain("的背后，是");
    expect(diff.clearedCliches).toContain("情绪出口");
    expect(diff.clearedCliches).toContain("建议收藏");
    expect(diff.clearedCliches).toContain("赶紧抄作业");

    const reconstructedBefore = diff.segments
      .filter((s) => s.kind !== "added")
      .map((s) => s.text)
      .join("");
    const reconstructedAfter = diff.segments
      .filter((s) => s.kind !== "removed")
      .map((s) => s.text)
      .join("");
    expect(reconstructedBefore).toBe(before);
    expect(reconstructedAfter).toBe(after);
  });

  it("degrades deterministically when primary BYOS provider times out or fails", async () => {
    const res = await executeProviderChain<string, string>("deslop", "原始文案", [
      {
        id: "ronghua-160",
        label: "160 服务器去 AI 味",
        timeoutMs: 30,
        run: () => new Promise<string>(() => {}), // never resolves -> triggers timeout
      },
      {
        id: "local-rules",
        label: "本地反套话清理",
        timeoutMs: 100,
        run: async (text) => `${text}-已清理`,
      },
    ]);
    expect(res.ok).toBe(true);
    expect(res.degraded).toBe(true);
    expect(res.providerId).toBe("local-rules");
    expect(res.data).toBe("原始文案-已清理");
    expect(res.fallbackReason).toContain("超时");
  });

  it("groups drafts into 4 Creation Kanban columns, filters blank demos, and sorts newest first", () => {
    const backlog = createBacklogTaskDraft({ topic: "选题A：待采编", now: 1000 });
    const reviewScript = makeLegacyDraft({ id: "p-script", topic: "选题B：待审稿", updatedAt: 2000 });
    const producing = makeLegacyDraft({
      id: "p-media",
      topic: "选题C：制作中",
      updatedAt: 3000,
      shotImages: { "shot-1": "a.jpg" },
    });
    const readyOld = makeLegacyDraft({
      id: "p-ready-1",
      topic: "选题D1：旧成品",
      updatedAt: 4000,
      lastVideoPath: "v1.mp4",
    });
    const readyNew = makeLegacyDraft({
      id: "p-ready-2",
      topic: "选题D2：新成品",
      updatedAt: 5000,
      lastVideoPath: "v2.mp4",
    });
    const blankDemo = makeLegacyDraft({ id: "p-blank", topic: DEFAULT_DEMO_TOPIC, updatedAt: 9999 });

    const cols = buildCreationKanbanColumns([backlog, reviewScript, producing, readyOld, readyNew, blankDemo]);
    expect(cols.map((c) => c.id)).toEqual(["backlog", "review_script", "producing", "ready"]);
    expect(cols[0].tasks.map((t) => t.topic)).toEqual(["选题A：待采编"]);
    expect(cols[1].tasks.map((t) => t.topic)).toEqual(["选题B：待审稿"]);
    expect(cols[2].tasks.map((t) => t.topic)).toEqual(["选题C：制作中"]);
    expect(cols[3].tasks.map((t) => t.topic)).toEqual(["选题D2：新成品", "选题D1：旧成品"]);

    const filtered = buildCreationKanbanColumns([backlog, reviewScript, producing, readyOld, readyNew], "新成品");
    expect(filtered.flatMap((c) => c.tasks).map((t) => t.topic)).toEqual(["选题D2：新成品"]);
  });

  it("computes exact xfade-compensated shot durations with zero cumulative audio/subtitle drift", () => {
    const audioSegs = [3.42, 4.18, 2.95, 5.11, 3.84, 4.02, 3.33, 4.65];
    const overlap = 0.4;
    const shotDurs = computeExactAlignedDurations(audioSegs, overlap);
    expect(shotDurs).toHaveLength(audioSegs.length);

    let videoStart = 0;
    let audioStart = 0;
    for (let i = 0; i < audioSegs.length; i += 1) {
      expect(Math.abs(videoStart - audioStart)).toBeLessThan(0.015);
      audioStart += audioSegs[i];
      videoStart += shotDurs[i] - overlap;
    }
  });

  it("batch-plans backlog tasks into review_script with per-item error isolation", async () => {
    const t1 = createBacklogTaskDraft({ topic: "选题1：正常完成", now: 1000 });
    const t2 = createBacklogTaskDraft({ topic: "选题2：模拟失败", now: 2000 });
    const saved: CreatorFlowDraftRecord[] = [];
    const res = await runBacklogBatchPlan([t1, t2], {
      generatePlan: async (inp) => {
        if (inp.topic.includes("失败")) throw new Error("upstream error");
        return buildFallbackCreatorPlan({ topic: inp.topic, shotCount: 5 });
      },
      saveDraft: async (d) => {
        saved.push(d);
        return saved;
      },
    });
    expect(res.succeeded).toBe(1);
    expect(res.failed).toBe(1);
    expect(saved).toHaveLength(1);
    expect(saved[0].adeStage).toBe("review_script");
  });

  it("aggregates real publish retro metrics accurately", () => {
    const summary = computeRetroSummary([
      { views: 10000, likes: 420, favorites: 250, note: "开头钩子强", recordedAt: 1 },
      { views: 5000, likes: 180, favorites: 50, note: "中段偏长", recordedAt: 2 },
      null,
    ]);
    expect(summary.publishedCount).toBe(2);
    expect(summary.totalViews).toBe(15000);
    expect(summary.totalFavorites).toBe(300);
    expect(summary.avgSaveRatePct).toBe(2.0);
  });

  it("creates, deduplicates, and restores immutable creation checkpoints", () => {
    const plan = makeLegacyDraft({ topic: "测试快照" }).plan;
    plan.articleDraft = "第一版口播正文，保留关键细节。";
    const originalShotCount = plan.shots.length;
    const cp1 = createCheckpoint({ plan, stage: "review_script", trigger: "plan_generated", now: 1000 });
    const list1 = appendCheckpoint([], cp1);
    const dup = createCheckpoint({ plan, stage: "review_script", trigger: "plan_generated", now: 2000 });
    expect(appendCheckpoint(list1, dup)).toHaveLength(1);

    const edited = { ...plan, articleDraft: "改坏了的第二版", shots: plan.shots.slice(0, 1) };
    const restored = restoreCheckpointToPlan(edited, cp1);
    expect(restored.articleDraft).toBe("第一版口播正文，保留关键细节。");
    expect(restored.shots).toHaveLength(originalShotCount);
  });

  it("tracks structured execution trace events and computes latency/fallback summary", () => {
    let events = appendTraceEvent(
      [],
      createTraceEvent({
        phase: "事实查证",
        slot: "search",
        providerId: "web_search_creator",
        status: "ok",
        durationMs: 1200,
        summary: "命中 4 条实时资料",
      }),
    );
    events = appendTraceEvent(
      events,
      createTraceEvent({
        phase: "去 AI 味精修",
        slot: "deslop",
        providerId: "local-rules",
        status: "fallback",
        durationMs: 85,
        summary: "160 超时，自动降级规则清理",
      }),
    );
    const summary = summarizeTraceEvents(events);
    expect(summary.totalEvents).toBe(2);
    expect(summary.okCount).toBe(1);
    expect(summary.fallbackCount).toBe(1);
    expect(summary.totalDurationMs).toBe(1285);
  });

  it("formats channel rules profile into a structured prompt block", () => {
    const promptBlock = formatChannelRulesForPrompt(BUILTIN_CHANNEL_PRESETS[0]);
    expect(promptBlock).toContain("CREATOR_RULES");
    expect(promptBlock).toContain("深度纪实");
    expect(promptBlock).toContain("情绪出口");
  });

  it("evaluates script quality across hook, deslop, density, and compliance including channel forbidden words", () => {
    const cleanScript =
      "凌晨 4 点，北京五环外的菜市场已经亮起 300 盏白炽灯。没有网红滤镜，只有摊主手里沾满泥土的冬笋和一笔笔现金账。很多人觉得实体菜场正在消失，但连续 6 个月蹲点记录后，我发现这里的复购率反而比线上生鲜高出两成。";
    const goodReport = evaluateScriptQuality({
      article: cleanScript,
      researchFacts: [{ title: "北京菜市场清晨纪实", snippet: "复购率上升", source: "news" }],
      extraForbiddenWords: ["绝绝子"],
    });
    expect(goodReport.overallScore).toBeGreaterThanOrEqual(85);
    expect(goodReport.flaggedWords).toHaveLength(0);

    const badScript =
      "大家好，今天我们来聊聊这件事。这件事情的背后是情绪出口，值得注意的是，全网第一的玩法让你月入过万，绝绝子，赶紧抄作业，加微信领取！";
    const badReport = evaluateScriptQuality({
      article: badScript,
      extraForbiddenWords: ["绝绝子"],
    });
    expect(badReport.overallScore).toBeLessThan(55);
    expect(badReport.flaggedWords).toEqual(expect.arrayContaining(["的背后是", "全网第一", "加微信", "绝绝子"]));
    expect(badReport.suggestions.length).toBeGreaterThan(0);
  });

  it("auto-heals low-scoring script via Reactions engine and escalates to blocked on maxRetries", async () => {
    const weakDraft = "大家好，今天我们来聊聊这件事。这件事情的背后是情绪出口，全网第一，加微信领取！";
    const healedDraft =
      "凌晨 4 点，北京五环外的菜市场已经亮起 300 盏白炽灯。没有网红滤镜，只有摊主手里沾满泥土的冬笋和一笔笔现金账。很多人觉得实体菜场正在消失，但连续 6 个月蹲点记录后，我发现这里的复购率反而比线上生鲜高出两成。";

    // Case 1: heals on attempt 1
    const okRes = await runScriptHealReaction({
      article: weakDraft,
      activity: "active",
      researchFacts: [{ title: "菜市场纪实", snippet: "复购率上升", source: "news" }],
      healAttempt: async () => ({ text: healedDraft, providerId: "llm-heal" }),
    });
    expect(okRes.outcome).toBe("healed");
    expect(okRes.attempts).toHaveLength(1);
    expect(okRes.finalReport.overallScore).toBeGreaterThanOrEqual(85);
    expect(okRes.blockedReason).toBeNull();

    // Case 2: fails to improve -> circuit-breaker escalates to blocked after maxRetries=2
    let calls = 0;
    const escRes = await runScriptHealReaction({
      article: weakDraft,
      activity: "active",
      policy: { autoHealScript: true, minPassingScore: 80, maxRetries: 2, lockHumanPublishGate: true },
      healAttempt: async () => {
        calls += 1;
        return { text: weakDraft, providerId: "stub" };
      },
    });
    expect(calls).toBe(2);
    expect(escRes.outcome).toBe("escalated_blocked");
    expect(escRes.blockedReason).toContain("已自动精修 2 次");

    // Case 3: strictly refuses to act on blocked / waiting_input activity states
    expect(canAutomationActOnActivity("blocked")).toBe(false);
    expect(canAutomationActOnActivity("waiting_input")).toBe(false);
    expect(canAutomationActOnActivity("active")).toBe(true);
    let touched = false;
    const guardRes = await runScriptHealReaction({
      article: weakDraft,
      activity: "blocked",
      healAttempt: async () => {
        touched = true;
        return { text: healedDraft, providerId: "should-not-run" };
      },
    });
    expect(touched).toBe(false);
    expect(guardRes.outcome).toBe("skipped_blocked");
    expect(deriveActivityState({ stage: "review_script", blockedReason: "质检未过" })).toBe("blocked");
    expect(deriveActivityState({ stage: "review_script", blockedReason: null })).toBe("waiting_input");
  });

  it("extracts asset bible cards and resolves upstream shot-chaining & asset reference priority", () => {
    const draft = makeLegacyDraft({ topic: "冬日手冲咖啡馆纪实" });
    const bible = extractInitialAssetBible({ plan: draft.plan, subjectLock: "穿驼色大衣的咖啡师" });
    expect(bible.some((c) => c.kind === "character")).toBe(true);
    expect(bible.some((c) => c.kind === "scene")).toBe(true);

    const propCard = createStoryAssetCard({
      kind: "prop",
      name: "铜制手冲壶",
      visualPrompt: "复古锤纹铜壶特写",
      refImagePath: "C:/assets/kettle.png",
    });
    const allAssets = [...bible, propCard];
    const [shot1, shot2] = draft.plan.shots;

    // Priority 1: explicit upstream refShotId with generated image
    const chained = resolveShotVisualInput({
      shot: shot2,
      shotIndex: 1,
      allShots: draft.plan.shots,
      shotImageMap: { [shot1.id]: "C:/out/shot1.png" },
      assetBible: allAssets,
      binding: { refShotId: shot1.id, assetIds: [propCard.id] },
      fallbackAnchorPath: "C:/out/anchor.png",
      allowFallbackAnchor: true,
    });
    expect(chained.referenceSource).toBe("upstream_shot");
    expect(chained.sourceImage).toBe("C:/out/shot1.png");
    expect(chained.composedScenePrompt).toContain("复古锤纹铜壶特写");

    // Priority 2: asset card refImagePath when no upstream shot is bound
    const byAsset = resolveShotVisualInput({
      shot: shot2,
      shotIndex: 1,
      allShots: draft.plan.shots,
      shotImageMap: {},
      assetBible: allAssets,
      binding: { refShotId: null, assetIds: [propCard.id] },
      fallbackAnchorPath: "C:/out/anchor.png",
      allowFallbackAnchor: true,
    });
    expect(byAsset.referenceSource).toBe("asset_card");
    expect(byAsset.sourceImage).toBe("C:/assets/kettle.png");
    expect(byAsset.referenceLabel).toContain("铜制手冲壶");
  });

  it("executes Canvas Agent node commands (chain all, swap, bind asset, speed up)", () => {
    const draft = makeLegacyDraft({ topic: "测试画布指令" });
    const prop = createStoryAssetCard({ kind: "prop", name: "保温杯", visualPrompt: "白色磨砂保温杯" });
    const baseState = { shots: draft.plan.shots, assetBible: [prop], shotBindings: {} };

    const chained = applyCanvasAgentCommand("全片连镜", baseState);
    expect(chained.matched).toBe(true);
    expect(chained.shotBindings[draft.plan.shots[1].id].refShotId).toBe(draft.plan.shots[0].id);

    const bound = applyCanvasAgentCommand("把道具卡绑定到第2、3镜", {
      ...baseState,
      shotBindings: chained.shotBindings,
    });
    expect(bound.matched).toBe(true);
    expect(bound.shotBindings[draft.plan.shots[1].id].assetIds).toContain(prop.id);
    expect(bound.shotBindings[draft.plan.shots[2].id].assetIds).toContain(prop.id);

    const swapped = applyCanvasAgentCommand("交换第1和第2镜", baseState);
    expect(swapped.matched).toBe(true);
    expect(swapped.shots[0].id).toBe(draft.plan.shots[1].id);
  });

  it("imports story text and builds product marketing bundle with auto-bound product ref image", () => {
    const storyRes = buildPlanFromStoryText({
      title: "雨夜旧书店",
      storyText: "暴雨夜里，老陈在旧书店角落翻出一本夹着车票的日记。泛黄纸页上写着十年前的一场约定。他合上书，推门走进雨里。",
      primaryPlatform: "douyin",
      stylePack: CREATOR_STYLE_PACKS[0],
      shotCount: 4,
    });
    expect(storyRes.assetBible).toHaveLength(3);
    expect(storyRes.plan.shots).toHaveLength(4);
    expect(storyRes.shotBindings[storyRes.plan.shots[1].id].refShotId).toBe(storyRes.plan.shots[0].id);

    const marketingRes = buildProductMarketingBundle({
      productName: "钛金属手冲咖啡杯",
      sellingPoints: "轻至85克、不串味、保温6小时",
      productImagePath: "C:/shop/cup.jpg",
      primaryPlatform: "xhs",
      stylePack: CREATOR_STYLE_PACKS[0],
    });
    expect(marketingRes.assetBible[0].refImagePath).toBe("C:/shop/cup.jpg");
    expect(marketingRes.plan.shots.length).toBe(5);
    expect(marketingRes.shotBindings[marketingRes.plan.shots[1].id].assetIds).toContain(
      marketingRes.assetBible[0].id,
    );
  });
});
