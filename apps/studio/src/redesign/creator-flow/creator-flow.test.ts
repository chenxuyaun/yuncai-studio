import { describe, expect, it } from "vitest";
import { AI_DIRECTORS, getAiDirectorById } from "./ai-directors";
import { buildStyleLockedPrompt, CREATOR_STYLE_PACKS, getStylePackById } from "./style-packs";
import { buildFallbackCreatorPlan, getVideoDurationTier, parseCreatorPlanResponse, VIDEO_DURATION_TIERS } from "./script-planner";
import { CREATOR_PLATFORM_PRESETS, getPlatformPreset } from "./platform-presets";
import { replaceAllComplianceIssues, scanCreatorPlanCompliance } from "./compliance-checker";
import { buildNarrationScript, computePacedShotDurations } from "./tts-voiceover";
import { scoreCreatorPlan } from "./viral-scorer";

describe("creator-flow style packs & script planner", () => {
  it("locks global style prompt, subject, and anchor instruction across shots", () => {
    const pack = getStylePackById("xhs-editorial");
    const first = buildStyleLockedPrompt({
      scenePrompt: "Morning coffee on wooden desk",
      stylePack: pack,
      subjectLock: "28岁短发女生穿米色针织衫",
      shotIndex: 0,
      totalShots: 4,
      hasAnchorImage: false,
    });
    expect(first.prompt).toContain("28岁短发女生穿米色针织衫");
    expect(first.prompt).toContain(pack.stylePrompt);
    expect(first.prompt).not.toContain("reference image");
    expect(first.negativePrompt).toBe(pack.negativePrompt);

    const second = buildStyleLockedPrompt({
      scenePrompt: "Notebook open beside laptop",
      stylePack: pack,
      subjectLock: "28岁短发女生穿米色针织衫",
      shotIndex: 1,
      totalShots: 4,
      hasAnchorImage: true,
      shotScale: "character-close",
      includeSubject: true,
    });
    expect(second.prompt).toContain("reference image");
    expect(second.prompt).toContain("Scene (2/4)");
    expect(second.prompt).toContain("28岁短发女生穿米色针织衫");

    const macro = buildStyleLockedPrompt({
      scenePrompt: "Sweeping aerial sunrise over snow-covered Beijing avenues",
      stylePack: pack,
      subjectLock: "28岁短发女生穿米色针织衫",
      shotIndex: 0,
      totalShots: 10,
      hasAnchorImage: false,
      shotScale: "aerial-wide",
      includeSubject: false,
    });
    expect(macro.prompt).toContain("aerial drone wide-angle");
    expect(macro.prompt).not.toContain("28岁短发女生穿米色针织衫");
  });

  it("parses fenced LLM JSON and normalizes durations and motions", () => {
    const raw = [
      "```json",
      JSON.stringify({
        titles: ["标题A", "标题B", "标题C"],
        hookText: "别再【瞎拍】了",
        coverTitle: "三步出爆款",
        coverSubtitle: "新手也能直接抄",
        coverBadge: "实操",
        subjectLock: "穿白衬衫的年轻设计师",
        shots: [
          { visualPrompt: "Shot 1 close up", caption: "第一步【锁风格】", cardHeading: "锁风格", durationSec: 0.2, motion: "invalid" },
          { visualPrompt: "Shot 2 desk", caption: "第二步【快节奏】", cardHeading: "快节奏", durationSec: 2.5, motion: "kenburns" },
          { visualPrompt: "Shot 3 export", caption: "第三步【一键发】", cardHeading: "一键发", durationSec: 99, motion: "out" },
        ],
        platformCopy: {
          xhs: { title: "小红书标", body: "小红书正文", tags: ["#干货", "爆款"] },
          douyin: { title: "抖音标", caption: "抖音文案", tags: ["短视频"] },
          article: { title: "头条标", body: "头条正文", tags: ["深度"] },
        },
      }),
      "```",
    ].join("\n");

    const parsed = parseCreatorPlanResponse(raw, "短视频起号", 4);
    expect(parsed).not.toBeNull();
    expect(parsed?.source).toBe("llm");
    expect(parsed?.shots).toHaveLength(3);
    expect(parsed?.shots[0].durationSec).toBe(1.8); // clamped min
    expect(parsed?.shots[0].motion).toBe("punch"); // fallback to index 0 motion
    expect(parsed?.shots[2].durationSec).toBe(9); // clamped max
    expect(parsed?.platformCopy.xhs.tags).toEqual(["干货", "爆款"]);
  });

  it("produces deterministic fallback plan and covers all target platforms", () => {
    const plan = buildFallbackCreatorPlan({ topic: "小红书起号方法", shotCount: 5 });
    expect(plan.source).toBe("fallback");
    expect(plan.shots).toHaveLength(5);
    expect(plan.shots[0].motion).toBe("punch");
    expect(CREATOR_STYLE_PACKS.length).toBeGreaterThanOrEqual(6);
    expect(CREATOR_PLATFORM_PRESETS.map((p) => p.id)).toEqual(["xhs", "douyin", "wechat", "toutiao"]);
    expect(getPlatformPreset("douyin").height).toBe(1920);
    expect(plan.pinnedComment.length).toBeGreaterThan(8);
  });

  it("detects banned/throttled words across categories and clears them with one-click replace", () => {
    const plan = buildFallbackCreatorPlan({ topic: "副业起号", shotCount: 4 });
    plan.titles[0] = "全网第一副业方法，绝对有效让你躺赚";
    plan.hookText = "加微信领资料，不转不是中国人";
    plan.shots[0].caption = "100%【稳赚不赔】必须点赞";

    const report = scanCreatorPlanCompliance(plan);
    expect(report.clean).toBe(false);
    expect(report.totalIssues).toBeGreaterThanOrEqual(6);
    expect(report.highRiskCount).toBeGreaterThanOrEqual(4);

    const cleaned = replaceAllComplianceIssues(plan, report.issues);
    const after = scanCreatorPlanCompliance(cleaned);
    expect(after.clean).toBe(true);
    expect(after.totalIssues).toBe(0);
  });

  it("scores viral readiness higher when hook, pacing, subject lock, and compliance are strong", () => {
    const weak = buildFallbackCreatorPlan({ topic: "测试", shotCount: 3 });
    weak.hookText = "普通开头";
    weak.titles[0] = "全网第一加微信";
    weak.pinnedComment = "";
    weak.shots.forEach((s) => {
      s.motion = "none";
      s.durationSec = 6;
      s.caption = "普通字幕";
    });
    const weakCompliance = scanCreatorPlanCompliance(weak);
    const weakScore = scoreCreatorPlan(weak, weakCompliance, { anchorFirstImage: false, subjectLock: "" });

    const strong = buildFallbackCreatorPlan({ topic: "小红书起号避坑指南", shotCount: 5, subjectLock: "28岁短发女生穿米色风衣" });
    const strongCompliance = scanCreatorPlanCompliance(strong);
    const strongScore = scoreCreatorPlan(strong, strongCompliance, {
      anchorFirstImage: true,
      subjectLock: "28岁短发女生穿米色风衣",
    });

    expect(strongScore.totalScore).toBeGreaterThan(weakScore.totalScore + 20);
    expect(strongScore.dimensions).toHaveLength(5);
    expect(["S", "A"]).toContain(strongScore.grade);
  });

  it("distills 5 distinct AI directors with anti-slop rules and valid defaults", () => {
    expect(AI_DIRECTORS.length).toBe(5);
    for (const dir of AI_DIRECTORS) {
      expect(dir.scriptSystemDirective.length).toBeGreaterThan(20);
      expect(dir.distilledFrom.length).toBeGreaterThanOrEqual(2);
      expect(dir.bannedCliches.length).toBeGreaterThanOrEqual(3);
    }
    expect(getAiDirectorById("xhs-editorial").defaultSubtitlePreset).toBe("xhs");
    expect(getAiDirectorById("non-existent").id).toBe(AI_DIRECTORS[0].id);
  });

  it("builds clean narration script and paces shot durations to match total voiceover audio", () => {
    const plan = buildFallbackCreatorPlan({ topic: "小红书起号", shotCount: 4 });
    const script = buildNarrationScript(plan.shots);
    expect(script).not.toContain("【");
    expect(script).not.toContain("】");
    expect(script.endsWith("。")).toBe(true);

    const paced = computePacedShotDurations(plan.shots, 10.0);
    expect(paced).toHaveLength(4);
    paced.forEach((sec) => {
      expect(sec).toBeGreaterThanOrEqual(1.4);
      expect(sec).toBeLessThanOrEqual(5.0);
    });
    const sum = paced.reduce((a, b) => a + b, 0);
    expect(sum).toBeGreaterThan(8.5);
    expect(sum).toBeLessThan(11.5);
  });

  it("recovers valid shots even when LLM JSON output is truncated mid-response", () => {
    const truncated = [
      '{"titles":["为什么年轻人都在工位养绿植？"],"hookText":"花19块买盆绿植，居然治好了【周一焦虑】","shots":[',
      '{"visualPrompt":"Close-up of a small green plant on a sunlit office desk","caption":"花19块买盆绿植，【去班味】立竿见影","cardHeading":"去班味","durationSec":2.2,"motion":"punch"},',
      '{"visualPrompt":"Office worker misting pothos leaves by window","caption":"新手首选【绿萝】和白掌，怎么养都不死","cardHeading":"养不死","durationSec":2.5,"motion":"in"},',
      '{"visualPrompt":"Truncated third shot without closing',
    ].join("");

    const parsed = parseCreatorPlanResponse(truncated, "工位养植物", 5);
    expect(parsed).not.toBeNull();
    expect(parsed?.source).toBe("llm");
    expect(parsed?.shots.length).toBeGreaterThanOrEqual(2);
    expect(parsed?.shots[0].caption).toContain("去班味");
  });

  it("supports 30-60s duration tiers and paces 48s voiceover across 10 shots without clipping", () => {
    expect(VIDEO_DURATION_TIERS).toHaveLength(3);
    const std = getVideoDurationTier("standard40");
    expect(std.shotCount).toBe(10);
    const plan10 = buildFallbackCreatorPlan({ topic: "AI 短视频实操", shotCount: std.shotCount });
    expect(plan10.shots).toHaveLength(10);
    const totalSec = plan10.shots.reduce((sum, s) => sum + s.durationSec, 0);
    expect(totalSec).toBeGreaterThanOrEqual(34);
    expect(totalSec).toBeLessThanOrEqual(52);

    const deep = getVideoDurationTier("deep55");
    const plan12 = buildFallbackCreatorPlan({ topic: "AI 短视频实操", shotCount: deep.shotCount });
    expect(plan12.shots).toHaveLength(12);
    const totalDeep = plan12.shots.reduce((sum, s) => sum + s.durationSec, 0);
    expect(totalDeep).toBeGreaterThanOrEqual(45);
    expect(totalDeep).toBeLessThanOrEqual(62);

    const paced48 = computePacedShotDurations(plan10.shots, 48.0);
    expect(paced48).toHaveLength(10);
    const pacedSum = paced48.reduce((a, b) => a + b, 0);
    expect(pacedSum).toBeGreaterThanOrEqual(46.0);
    expect(pacedSum).toBeLessThanOrEqual(50.0);
  });
});
