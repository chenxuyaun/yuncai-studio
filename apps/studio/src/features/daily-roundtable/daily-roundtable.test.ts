import { describe, expect, it } from "vitest";
import { formatThreadAsMarkdown } from "./services/roundtableKnowledge";
import {
  applyComradePreset,
  buildEditorialHandoffFromThread,
  buildVideoOsProjectFromThread,
  COMRADE_PRESET_GROUPS,
  createDailyThread,
  DEFAULT_COMRADES,
  mergeBuiltinComrades,
  PHILOSOPHY_PHD_COMRADES,
} from "./services/roundtableStore";
import { runRoundtableRound, synthesizeRoundtableAngles } from "./services/roundtableEngine";
import type { DailyThinkingThread } from "./types/roundtable";

describe("daily-roundtable V2 deep organization engine & handoff", () => {
  it("injects 3-layer desk input, linked memory, and sequential comrade JSON clashes", async () => {
    const thread = createDailyThread({
      title: "保尔·柯察金牵手梗与评论区「我不配」",
      sourceKind: "video",
      discussionMode: "red_blue",
      observedFacts: "牵女朋友手被打断，保尔出现牵住他",
      commentHighlights: "满屏评论说自己不配",
      personalTrigger: "自嘲背后的真实精神羞愧",
    });
    thread.linkedMemories = [
      {
        id: "mem-1",
        title: "2026-12-14 · 世界模型与现实重量",
        excerpt: "人们总想靠宏大叙事逃避日常具体责任。",
        source: "past_thread",
      },
    ];

    const seenPrompts: string[] = [];
    const { appended, round } = await runRoundtableRound({
      thread,
      comrades: DEFAULT_COMRADES,
      llmCaller: async (prompt, sys) => {
        seenPrompts.push(`${sys}\n---\n${prompt}`);
        if (sys?.includes("陈岩")) {
          return {
            text: '{"move":"proposition","replyTo":"","coreClaim":"不配感说明价值坐标还在","body":"大家不敢认领崇高，但心里那杆秤其实还亮着。"}',
            model: "test-model",
          };
        }
        return {
          text: '{"move":"rebuttal","replyTo":"陈岩","coreClaim":"别用圣人门槛替代日常担当","body":"反驳陈岩：把保尔神圣化，反而给普通人找了躲避现实承担的借口。"}',
          model: "test-model",
        };
      },
    });

    expect(round).toBe(1);
    expect(appended).toHaveLength(DEFAULT_COMRADES.length);
    expect(appended[0]!.moveKind).toBe("proposition");
    expect(appended[0]!.coreClaim).toBe("不配感说明价值坐标还在");
    expect(appended[1]!.moveKind).toBe("rebuttal");
    expect(appended[1]!.replyTo).toBe("陈岩");
    expect(seenPrompts[1]).toContain("世界模型与现实重量");
    expect(seenPrompts[1]).toContain("陈岩");
  });

  it("supports targeted single-comrade follow-up and honest error on missing model", async () => {
    const thread = createDailyThread({
      title: "测试定向反驳与离线报错",
      observedFacts: "测试",
    });

    const { appended } = await runRoundtableRound({
      thread,
      comrades: DEFAULT_COMRADES,
      userFollowUp: "林澄，反驳上面那句。",
      targetComradeId: "comrade-skeptic",
      llmCaller: async () => ({
        text: '{"move":"rebuttal","replyTo":"陈岩","coreClaim":"现实担当更重要","body":"回到具体生活处境里才见真章。"}',
        model: "test-model",
      }),
    });
    expect(appended).toHaveLength(2);
    expect(appended[1]!.authorId).toBe("comrade-skeptic");

    await expect(
      runRoundtableRound({
        thread,
        comrades: DEFAULT_COMRADES.slice(0, 1),
        llmCaller: async () => null,
      }),
    ).rejects.toThrow("模型中心");
  });

  it("synthesizes clashes, scene drafts, markdown export, and preserves selected consensus & video brief asset", async () => {
    const thread: DailyThinkingThread = {
      ...createDailyThread({
        title: "保尔·柯察金牵手梗与评论区「我不配」",
        sourceKind: "video",
        observedFacts: "牵女朋友手被保尔打断",
        commentHighlights: "满屏说我不配",
        personalTrigger: "到底是不配还是防卫",
      }),
      videoBrief: {
        path: "d:/mock/pavel.mp4",
        fileName: "pavel.mp4",
        frames: ["d:/mock/f1.jpg"],
        vlmSummary: "暖黄室内牵手特写切换风雪黑白剪影",
        analyzedAt: 1000,
      },
      messages: [
        {
          id: "m1",
          roleType: "comrade",
          authorId: "comrade-ideal",
          authorName: "陈岩",
          authorTitle: "理想坐标观察员",
          round: 1,
          moveKind: "proposition",
          coreClaim: "不配感来自自我审视",
          content: "大家不是厌恶崇高，只是被琐碎磨钝后不敢直视。",
          starred: true,
          createdAt: 1000,
        },
      ],
    };

    const synthesis = await synthesizeRoundtableAngles({
      thread,
      llmCaller: async () => ({
        text: '{"consensus":["共识一：真诚颤动犹在","共识二：警惕娱乐消解"],"clashes":[{"topic":"是愧疚还是躺平借口","sideA":"唤醒价值坐标系","sideB":"神圣化反而推卸日常责任"}],"unresolvedQuestions":["普通人今天如何回握这只手？"],"titleCandidates":["保尔伸手的那一刻，你在说我不配什么"],"hook":"保尔伸手那秒，满屏我不配。","editorialOutline":["段落一","段落二"],"videoAngle":"从防弹衣到自我照面","videoSceneDrafts":[{"title":"第1幕 拦截","visual":"暖光牵手瞬间被风雪老手打断","narration":"这一握，没人提前排练过。","durationSec":4},{"title":"第2幕 回握","visual":"工位灯光下紧握拳头","narration":"不问配不配，问拿什么回握。","durationSec":5}]}',
        model: "strong-test",
      }),
    });

    synthesis.selectedConsensusIndices = [0]; // 仅勾选第 1 条共识带出
    const synced: DailyThinkingThread = { ...thread, synthesis, status: "synthesized" };

    const md = formatThreadAsMarkdown(synced);
    expect(md).toContain("是愧疚还是躺平借口");
    expect(md).toContain("第1幕 拦截");

    const editorial = buildEditorialHandoffFromThread(synced);
    expect(editorial.summary).toContain("共识一：真诚颤动犹在");
    expect(editorial.summary).not.toContain("共识二：警惕娱乐消解");
    expect(editorial.painPoints?.[0]).toContain("唤醒价值坐标系 vs 神圣化反而推卸日常责任");

    const nle = buildVideoOsProjectFromThread(synced);
    expect(nle.assets).toHaveLength(1);
    expect(nle.assets[0]!.sourcePath).toBe("d:/mock/pavel.mp4");
    expect(nle.videoOsMeta?.scenes).toHaveLength(2);
    expect(nle.videoOsMeta?.scenes[0]!.scriptText).toContain("这一握，没人提前排练过。");
  });

  it("distills all 8 distinct philosophical school PhDs and preserves custom comrades across preset switches", () => {
    expect(PHILOSOPHY_PHD_COMRADES).toHaveLength(8);
    const ids = new Set(PHILOSOPHY_PHD_COMRADES.map((c) => c.id));
    expect(ids.size).toBe(8);
    for (const phd of PHILOSOPHY_PHD_COMRADES) {
      expect(phd.systemDirective.length).toBeGreaterThan(60);
      expect(phd.stance.length).toBeGreaterThan(10);
      expect(phd.active).toBe(false);
    }

    const customComrade = {
      id: "custom-shen",
      name: "沈工",
      title: "产业现实观察",
      stance: "关注普通人具体生活压力",
      systemDirective: "从一线现实工作处境检验观点",
      accent: "slate" as const,
      active: true,
    };

    const mergedOnce = mergeBuiltinComrades([...DEFAULT_COMRADES, customComrade]);
    const mergedTwice = mergeBuiltinComrades(mergedOnce);
    expect(mergedOnce).toHaveLength(DEFAULT_COMRADES.length + PHILOSOPHY_PHD_COMRADES.length + 1);
    expect(mergedTwice).toHaveLength(mergedOnce.length);

    const logicTeam = applyComradePreset(mergedTwice, "phd_logic_trio");
    const activeNames = logicTeam.filter((c) => c.active).map((c) => c.name);
    expect(activeNames).toEqual(["沈工", "陆沉", "许明", "周牧"]);

    const fullPhdTeam = applyComradePreset(logicTeam, "phd_all");
    const phdPreset = COMRADE_PRESET_GROUPS.find((g) => g.key === "phd_all")!;
    expect(fullPhdTeam.filter((c) => c.active && !c.id.startsWith("custom-"))).toHaveLength(
      phdPreset.memberIds.length,
    );
    expect(fullPhdTeam.find((c) => c.id === "custom-shen")?.active).toBe(true);
  });
});
