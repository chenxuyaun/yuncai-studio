import { describe, expect, it, vi } from "vitest";
import * as apiChat from "../../lib/api-chat";
import {
  createBlankEditorialPage,
  createStarterEditorialDeck,
  EDITORIAL_LAYOUTS,
  EDITORIAL_THEMES,
  getEditorialTheme,
} from "./editorial-types";
import {
  buildFallbackAngles,
  buildParallelResearchQueries,
  classifyEditorialTaskRoute,
  compactResearchItems,
  deslopEditorialDeck,
  detectEditorialContentKind,
  parseStructuredEditorialBlocks,
  proposeTitleVariantsFromOps,
  rewriteSingleEditorialPage,
  runDeckQualityOptimizerLoop,
  sanitizeEditorialText,
  verifyDeckFactGrounding,
} from "./editorial-planner";
import {
  compileEditorialPageHandrawPrompt,
  convertPageLayoutPreservingContent,
  getCuratedHandrawStyles,
  isSoftRefusalImageError,
} from "./editorial-handraw-bridge";
import {
  deriveWechatShortTitle,
  fixEditorialPostCompliance,
  scanEditorialPostCompliance,
} from "./wechat-cover-composer";
import {
  buildWechatRichTextFromDeck,
  collectWechatFootnotes,
  formatCjkSpacing,
  postProcessWechatHtml,
} from "./wechat-richtext-builder";
import {
  evaluateEditorialTitle,
  evaluateScriptQuality,
} from "../creator-ade/script-critic";
import {
  computeRewriteSimilarity,
  rewriteXhsPostForOriginality,
} from "./editorial-rewrite-guard";
import { extractThemeFromWechatHtml } from "./wechat-theme-learner";

describe("Editorial Studio — Magazine & Swiss Social Card Engine", () => {
  it("ships 9 curated Editorial + Swiss + Tech themes and 8 complete layout recipes", () => {
    expect(EDITORIAL_THEMES).toHaveLength(9);
    expect(EDITORIAL_LAYOUTS).toHaveLength(8);
    expect(getEditorialTheme("midnight-ink").dark).toBe(true);
    expect(getEditorialTheme("swiss-ikb").accent).toBe("#002FA7");
    expect(getEditorialTheme("tech-grid").name).toBe("极简网格");
  });

  it("builds a complete 6-page publication-grade starter deck with mixed layouts", () => {
    const deck = createStarterEditorialDeck();
    expect(deck.pages).toHaveLength(6);
    expect(deck.pages[0].layout).toBe("cover");
    expect(new Set(deck.pages.map((p) => p.layout)).size).toBe(6);
    expect(deck.postTitle.length).toBeLessThanOrEqual(25);
    expect(deck.postTags.length).toBeGreaterThanOrEqual(3);
  });

  it("produces 3 distinct editorial angle proposals and strips compliance & AI cliche words silently", () => {
    const angles = buildFallbackAngles("普通人如何做自媒体变现");
    expect(angles).toHaveLength(3);
    expect(new Set(angles.map((a) => a.tag)).size).toBe(3);

    const cleaned = sanitizeEditorialText("全网第一的玩法让你月入过万，加微信领取！");
    expect(cleaned).not.toContain("全网第一");
    expect(cleaned).not.toContain("月入过万");
    expect(cleaned).not.toContain("加微信");
  });

  it("creates populated defaults for every single layout type so cards never render empty", () => {
    for (const meta of EDITORIAL_LAYOUTS) {
      const page = createBlankEditorialPage(meta.id, 2);
      expect(page.layout).toBe(meta.id);
      expect(page.title.trim().length).toBeGreaterThan(0);
    }
  });

  it("compiles Handraw style-reference prompts with strict reference isolation and converts layouts without injecting dummy text", () => {
    const styles = getCuratedHandrawStyles();
    expect(styles.length).toBeGreaterThanOrEqual(6);

    const cover = createBlankEditorialPage("cover", 1);
    cover.title = "零下40℃的雾\n不是烟，是冰";
    cover.subtitle = "热词里的冒烟其实是水汽直接凝成冰晶";
    cover.items = [{ title: "冰雾形成", detail: "极寒空气让水汽瞬间凝华成微小冰晶" }];

    // Switching cover -> comparison must preserve real Mohe content, NEVER inject dummy copy
    const converted = convertPageLayoutPreservingContent(cover, "comparison");
    expect(converted.layout).toBe("comparison");
    expect(converted.comparisons?.[0].right).toContain("极寒空气");
    expect(JSON.stringify(converted)).not.toContain("一口气吐完 800 字");

    // Illustration mode includes reference isolation when style ref image is attached
    const illusPrompt = compileEditorialPageHandrawPrompt({
      page: cover,
      deckTopic: "黑龙江漠河-40℃冻冒烟了",
      styleId: styles[0].id,
      mode: "illustration",
      hasStyleReferenceImage: true,
    });
    expect(illusPrompt.prompt).toContain("漠河");
    expect(illusPrompt.prompt).toContain("仅用于参考画风");

    // Graphic-text mode includes title + graphic-text integration, AND never dumps tutorial checklist onto news cover!
    const fullCardPrompt = compileEditorialPageHandrawPrompt({
      page: cover,
      deckTopic: "黑龙江漠河-40℃冻冒烟了",
      pageIndex: 0,
      styleId: styles[0].id,
      mode: "graphic-text",
      hasStyleReferenceImage: true,
    });
    expect(fullCardPrompt.prompt).toContain("零下40℃的雾");
    expect(fullCardPrompt.prompt).toContain("图文一体");
    expect(fullCardPrompt.prompt).not.toContain("冰雾形成");
    expect(fullCardPrompt.negativePrompt).toContain("教程步骤");
  });

  it("classifies news vs practical topics and parses delimiter-based editorial blocks reliably without JSON fragility", () => {
    expect(detectEditorialContentKind("美众院议员集体为遇害中国厨师默哀")).toBe("story-news");
    expect(detectEditorialContentKind("普通人如何做好小红书图文排版攻略")).toBe("practical-guide");

    const newsAngles = buildFallbackAngles("美众院议员集体为遇害中国厨师默哀");
    expect(JSON.stringify(newsAngles)).not.toContain("照抄");
    expect(JSON.stringify(newsAngles)).not.toContain("避坑");

    const rawBlocks = `
=== PAGE 1 ===
LAYOUT: cover
KICKER: VOL.01 · 一分钟默哀
TITLE: 众议院全体起立\\n为一位中国厨师
SUBTITLE: 42岁、纽约地铁、一名普通厨师的名字被写进国会记录。
SCENE: 肃穆的国会大厅里，众人静立低头默哀，一束暖光洒在空荡的木桌上
FOOTER: 左滑阅读完整纪实 →

=== PAGE 2 ===
LAYOUT: evidence
KICKER: PART 02 · 现场一幕
TITLE: 当地时间12月8日的静默
SUBTITLE: 议员们放下手头议程，起立默哀整整一分钟。
SCENE: 国会大厅的逆光群像剪影与柔和微光
- 议程暂停：现场记录下全体起立的瞬间
- 社区回声：华裔社区与同行纷纷发声悼念
FOOTER: 据公开报道整理

=== PAGE 3 ===
LAYOUT: quote
KICKER: FINALE · 尾声
TITLE: 「一个普通劳动者的名字，值得被认真记住。」
SUBTITLE: 公共记忆的温度，在于不让任何一个无辜生命被轻描淡写。
BODY: 愿他在远方安息，也愿每一份勤恳生活都能被温柔保护。
SCENE: 纽约清晨微光中的街角小餐馆与一盏暖灯
FOOTER: 云章纪实手记

=== POST ===
POST_TITLE: 众议院全体起立，为一位42岁中国厨师默哀
POST_BODY: 放下情绪转述，用 3 页静谧手绘记下这一幕。
POST_TAGS: 真实故事 人物纪实 深度观察
`;

    const parsed = parseStructuredEditorialBlocks(rawBlocks, {
      topic: "美众院议员集体为遇害中国厨师默哀",
      angle: newsAngles[0],
    });
    expect(parsed).not.toBeNull();
    expect(parsed?.pages).toHaveLength(3);
    expect(parsed?.pages[0].title).toContain("众议院全体起立");
    expect(parsed?.pages[0].imagePrompt).toContain("国会大厅");
    expect(parsed?.postTitle).toContain("中国厨师默哀");
    expect(JSON.stringify(parsed)).not.toContain("先避坑");
    expect(JSON.stringify(parsed)).not.toContain("照着做的");
  });

  it("detects image-model soft refusals and strips dense body text on simplifyBody retry", () => {
    expect(isSoftRefusalImageError("图生图错误（HTTP 502）：模型未生成媒体，仅返回文本: 这一张我没能生成出来")).toBe(
      true,
    );
    expect(isSoftRefusalImageError("Connection refused")).toBe(false);

    const compPage = createBlankEditorialPage("comparison", 5);
    compPage.title = "热搜上的惊叹号，卷宗里的句号";
    compPage.subtitle = "同一件事，在信息流里是一个数字，在现实里是许多人的许多年。";
    compPage.comparisons = [{ left: "极刑被读作解气", right: "层层复核与漫长追赃" }];

    const fullPrompt = compileEditorialPageHandrawPrompt({
      page: compPage,
      deckTopic: "热点司法事件",
      pageIndex: 4,
      styleId: "FE-006",
      mode: "graphic-text",
      hasStyleReferenceImage: true,
    });
    expect(fullPrompt.prompt).toContain("层层复核");

    const simplifiedPrompt = compileEditorialPageHandrawPrompt({
      page: compPage,
      deckTopic: "热点司法事件",
      pageIndex: 4,
      styleId: "FE-006",
      mode: "graphic-text",
      hasStyleReferenceImage: true,
      simplifyBody: true,
    });
    expect(simplifiedPrompt.prompt).toContain("热搜上的惊叹号，卷宗里的句号");
    expect(simplifiedPrompt.prompt).not.toContain("层层复核");
    expect(simplifiedPrompt.prompt).not.toContain("极刑被读作解气");
  });

  it("derives crisp <=12 char WeChat 1:1 short titles and cleans post compliance risks", () => {
    expect(deriveWechatShortTitle("22亿之后，\n极刑落下的那一次")).toBe("22亿之后");
    expect(deriveWechatShortTitle("「为什么你的图文一眼像 AI 做的？」").length).toBeLessThanOrEqual(12);

    const dirty = {
      postTitle: "全网第一的小红书排版攻略",
      postBody: "跟着学让你月入过万，加微信领资料！",
      postTags: ["干货", "稳赚不赔"],
    };
    const hits = scanEditorialPostCompliance(dirty);
    expect(hits.length).toBeGreaterThanOrEqual(3);

    const fixed = fixEditorialPostCompliance(dirty);
    expect(scanEditorialPostCompliance(fixed)).toHaveLength(0);
    expect(fixed.postTitle).not.toContain("全网第一");
    expect(fixed.postBody).not.toContain("加微信");
  });

  it("renders WeChat OA inline-CSS rich-text HTML without <style>/class/<pre> and escapes HTML safely", () => {
    const deck = createStarterEditorialDeck();
    deck.themeId = "midnight-ink";
    deck.postTitle = "测试<script>标题";
    deck.pages[0].title = "杂志标题 & 细节";

    const richWithHints = buildWechatRichTextFromDeck(deck, { includeImagePlaceholders: true });
    expect(richWithHints.html).toContain("<section style=");
    expect(richWithHints.html).toContain("<table style=");
    expect(richWithHints.html).not.toContain("<style");
    expect(richWithHints.html).not.toContain("<pre");
    expect(richWithHints.html).not.toContain("class=");
    expect(richWithHints.html).not.toContain("<script>");
    expect(richWithHints.html).toContain("杂志标题 &amp; 细节");
    expect(richWithHints.html).toContain("配图位 P1");
    expect(richWithHints.charCount).toBeGreaterThan(50);

    const richNoHints = buildWechatRichTextFromDeck(deck, { includeImagePlaceholders: false });
    expect(richNoHints.html).not.toContain("配图位 P1");
  });

  it("verifies numeric claims against retrieved fact summary and flags ungrounded figures", () => {
    const deck = {
      ...createStarterEditorialDeck(),
      topic: "漠河零下40度极寒实拍",
      postTitle: "零下40℃的漠河",
      postBody: "今天气温降到40℃，全城共有1280家供暖站连夜运转，供水压力稳定。",
      pages: [
        { ...createBlankEditorialPage("cover", 1), title: "零下40℃的清晨", subtitle: "户外泼水30秒内结冰" },
        { ...createBlankEditorialPage("evidence", 2), title: "街头实测", subtitle: "早市摊主穿两层绒裤出摊", items: [] },
      ],
    };

    const report = verifyDeckFactGrounding(deck, "据气象台实测，漠河最低气温跌破40℃，室外热水泼洒可在短时间内迅速冻结。");
    expect(report.hasSources).toBe(true);
    expect(report.verifiedClaims).toContain("40℃");
    expect(report.ungroundedClaims).toContain("1280家");
    expect(report.note).toContain("1280家");

    const cleanReport = verifyDeckFactGrounding(
      deck,
      "漠河实测气温零下40℃，1280家供暖站全力保供。",
    );
    expect(cleanReport.ungroundedClaims).toHaveLength(0);
    expect(cleanReport.note).toContain("核验通过");
  });

  it("deslops deck copy cleanly via deslopEditorialDeck and returns deterministic ops title variants", async () => {
    const spy = vi.spyOn(apiChat, "chatComplete").mockRejectedValueOnce(new Error("offline"));
    const deck = createStarterEditorialDeck();
    deck.topic = "哈尔滨冰雪现场见闻";
    deck.postBody = "值得一提的是，这波暴雪的背后是寒潮南下，建议收藏这篇记录！";

    const res = await deslopEditorialDeck(deck);
    expect(res.engine).toBe("local");
    expect(res.afterPostBody).not.toContain("值得注意的是");
    expect(res.afterPostBody).not.toContain("的背后是");
    expect(res.afterPostBody).not.toContain("建议收藏");

    spy.mockResolvedValueOnce({
      text: '["零下20℃的早班车：松花江边谁还在清雪","大雪封路第3天，早市摊主反而多了","我在哈尔滨雪地里拍到的三个普通瞬间"]',
    } as never);
    const titles = await proposeTitleVariantsFromOps(deck, "- 公众号高阅读标题样本：早市摊主的凌晨4点");
    expect(titles).toHaveLength(3);
    expect(titles[0]).toContain("早班车");
    spy.mockRestore();
  });

  it("routes technical topics to tech-cheatsheet and parses tech-card blocks with flow/pros/cons/goldenRule", () => {
    const route = classifyEditorialTaskRoute("Claude 智能体 7 种工程架构模式速查");
    expect(route.track).toBe("tech-cheatsheet");
    expect(route.recommendedTheme).toBe("tech-grid");

    const rawBlocks = [
      "=== PAGE 1 ===",
      "LAYOUT: cover",
      "KICKER: AGENT PATTERNS · 01",
      "TITLE: 别盲目上多 Agent\\n先用好单循环",
      "SUBTITLE: 80% 的任务一个 Prompt 加少量工具就能搞定",
      "FOOTER: 左滑看工程模式速查 →",
      "",
      "=== PAGE 2 ===",
      "LAYOUT: tech-card",
      "KICKER: 模式速查 · 02",
      "TITLE: 评估器-优化器闭环",
      "SUBTITLE: 生成、打分、重写，最多 2 轮收口",
      "FLOW: 输入 -> 生成初稿 -> 评估打分 -> 输出",
      "- 初稿生成：先给结构化草案",
      "- 硬指标打分：列出具体扣分项",
      "- 有界重写：达标即停最多2轮",
      "PROS: 标准明确 | 输出可因反馈提升",
      "CONS: 无量化标准 | 简单一次任务",
      "RULE: 循环必须有停止条件与轮次上限。",
      "PROMPT: 低于 80 分列扣分点并重写，最多 2 轮。",
      "",
      "=== PAGE 3 ===",
      "LAYOUT: quote",
      "TITLE: 模型只是发动机，Harness 才是车。",
      "SUBTITLE: 工具少而精，编辑必跑验证。",
    ].join("\n");

    const angle = buildFallbackAngles("Agent 架构模式")[0];
    const parsed = parseStructuredEditorialBlocks(rawBlocks, { topic: "Agent 架构模式", angle });
    expect(parsed).not.toBeNull();
    expect(parsed!.pages[1].layout).toBe("tech-card");
    expect(parsed!.pages[1].flowNodes).toEqual(["输入", "生成初稿", "评估打分", "输出"]);
    expect(parsed!.pages[1].prosItems).toEqual(["标准明确", "输出可因反馈提升"]);
    expect(parsed!.pages[1].goldenRule).toContain("停止条件");

    const wechatTech = buildWechatRichTextFromDeck(parsed!, { includeImagePlaceholders: false });
    expect(wechatTech.html).toContain("模式示意：输入 → 生成初稿 → 评估打分 → 输出");
    expect(wechatTech.html).toContain("黄金法则");
  });

  it("runs bounded Evaluator-Optimizer loop and stops cleanly once rubric passes", async () => {
    const deck = {
      ...createStarterEditorialDeck(),
      topic: "智能体落地踩坑记录",
      postTitle: "关于智能体的一点感想",
      postBody: "随着AI发展，值得注意的是智能体正在改变工作流，令人深思。",
      pages: [createBlankEditorialPage("tech-card", 1)],
    };

    const spy = vi.spyOn(apiChat, "chatComplete").mockResolvedValueOnce({
      text: JSON.stringify({
        postTitle: "做完30个Agent后，我删掉了一半工具",
        postBody:
          "为什么接了15个工具的智能体反而更容易翻车？实测发现核心不在模型不够强，而在 Harness 封装太厚。\n\n我们把工具从15个砍到4个，并给每次改写加上最多2轮的确定性打分闸门，线上报错率从38%降到6%。真正稳定的系统，永远先把顺序和检查写进代码。",
        coverTitle: "我把 Agent 工具\n砍掉了一半",
        coverSubtitle: "少即是多，让模型只在关键节点规划",
      }),
    } as never);

    const optimized = await runDeckQualityOptimizerLoop(deck, {
      factSummary: "实测将工具数从15个精简到4个并增加最多2轮打分闸门后，报错率由38%降为6%。",
      minScore: 78,
      maxRounds: 2,
    });

    expect(optimized.roundsRun).toBe(1);
    expect(optimized.improved).toBe(true);
    expect(optimized.finalScore).toBeGreaterThan(optimized.initialScore);
    expect(optimized.finalScore).toBeGreaterThanOrEqual(78);
    expect(optimized.grounding.ungroundedClaims).toHaveLength(0);
    expect(optimized.deck.postTitle).toContain("30个");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[2]?.tier).toBe("strong");
    spy.mockRestore();
  });

  it("isolates & compacts parallel research worker results and routes fast tasks to fast tier", async () => {
    const queries = buildParallelResearchQueries("Claude 智能体工程模式拆解", "tech-cheatsheet");
    expect(queries).toHaveLength(2);
    expect(queries[1]).toContain("架构模式");

    const compacted = compactResearchItems(
      [
        { title: "Agent Patterns", snippet: "S".repeat(300), url: "https://example.com/a" },
        { title: "Agent Patterns 重复", snippet: "duplicate url", url: "https://example.com/a" },
        { title: "Evaluator Loop", snippet: "Bounded 2 rounds with clear rubric", url: "https://example.com/b" },
      ],
      6,
      500,
    );
    expect(compacted.items).toHaveLength(2);
    expect(compacted.items[0].snippet.length).toBeLessThanOrEqual(180);
    expect(compacted.factSummary.length).toBeLessThanOrEqual(500);

    const spy = vi.spyOn(apiChat, "chatComplete").mockResolvedValueOnce({
      text: JSON.stringify({
        title: "重构标题",
        subtitle: "短副标",
      }),
    } as never);
    await rewriteSingleEditorialPage({
      page: createBlankEditorialPage("tech-card", 2),
      deckTopic: "Agent 模式",
      instruction: "精简文案",
    });
    expect(spy.mock.calls[0]?.[2]?.tier).toBe("fast");
    spy.mockRestore();
  });

  it("deep-cleans WeChat rich text: CJK spacing, bold punctuation, footnote extraction, darkmode attrs", () => {
    expect(formatCjkSpacing("使用Claude3.5实现99%准确率，参考 https://example.com/a1 和 `v2_api`")).toBe(
      "使用 Claude3.5 实现 99% 准确率，参考 https://example.com/a1 和 `v2_api`",
    );

    const fnList: Array<{ label: string; url: string }> = [];
    const footnotedText = collectWechatFootnotes(
      "详见[官方指南](https://docs.example.com/guide)与裸链 https://github.com/org/repo 。",
      fnList,
    );
    expect(fnList).toHaveLength(2);
    expect(footnotedText).toContain("官方指南[1]");
    expect(footnotedText).toContain("[2]");

    const cleaned = postProcessWechatHtml(
      '<section style="background:#F8F5EE;"><p style="color:#22252A;background-color:#fff;">测试<strong>重点句。</strong>正文</p></section>',
      { darkInk: "#D8D6D0", darkSurface: "#222428" },
    );
    expect(cleaned).not.toContain("#ffffff");
    expect(cleaned).not.toContain("#fff");
    expect(cleaned).toContain("background:transparent");
    expect(cleaned).toContain("</strong>。");
    expect(cleaned).toContain("data-darkmode-color=");
    expect(cleaned).toContain("data-darkmode-bgcolor=");
  });

  it("audits editorial titles for 15-char anchor, length, rhetorical traps, and opening cold tech jargon", () => {
    const emptyClickbait = evaluateEditorialTitle("震惊！为什么AI正在悄悄改变一切？你怎么看？");
    expect(emptyClickbait.passed).toBe(false);
    expect(emptyClickbait.issues.some((i) => i.includes("标题党") || i.includes("字数") || i.includes("偏长"))).toBe(true);

    const lateAnchor = evaluateEditorialTitle("在经过半年漫长复盘思考后的终于搞定Agent");
    expect(lateAnchor.head15AnchorScore).toBeLessThan(20);

    const crispTitle = evaluateEditorialTitle("实测Claude4：把Agent报错压到6%");
    expect(crispTitle.passed).toBe(true);
    expect(crispTitle.head15AnchorScore).toBeGreaterThanOrEqual(20);

    const coldOpenReport = evaluateScriptQuality({
      article:
        "先看 RAG、MCP、AST、JSON、YAML 和 CLI 在 SDK 中的 RPC 路由表现，这里还没解释清楚为什么我们要改这套底层协议。" +
        "\n\n" +
        "这是一段超过一百零五个字的超长自然段用来触发微信公众号手机端首屏长段落提示阈值，帮助创作者在手机小屏阅读体验下主动把长块拆分成三到四行以内更清爽的自然段落结构让读者眼睛不累。" +
        "额外补充更多文字确保字符总数明显超过一百零五个汉字阈值并且保持自然通顺。",
    });
    expect(coldOpenReport.suggestions.some((w) => w.includes("前 250 字"))).toBe(true);
    expect(coldOpenReport.suggestions.some((w) => w.includes("长段落"))).toBe(true);
  });

  it("detects high 4-gram cross-platform duplication and runs differentiated LLM rewrite", async () => {
    const wechatText =
      "在黑龙江漠河零下四十度的极寒天气里，热水的蒸汽瞬间凝结成冰晶，很多人误以为是冒烟，其实这是水汽凝华的物理现象，户外拍摄一定要提前给电池做好保温贴。";
    const identicalXhs = wechatText;
    const highReport = computeRewriteSimilarity(wechatText, identicalXhs);
    expect(highReport.needsRewrite).toBe(true);
    expect(highReport.maxSimilarity).toBeGreaterThan(0.6);

    const diffReport = computeRewriteSimilarity(
      wechatText,
      "实话讲，去北方拍大片千万别只带相机！电池冻关机太尴尬，这三招保暖技巧能救命，评论区说说你见过最冷的天气是多少度？",
    );
    expect(diffReport.needsRewrite).toBe(false);
    expect(diffReport.maxSimilarity).toBeLessThanOrEqual(0.6);

    const spy = vi.spyOn(apiChat, "chatComplete").mockResolvedValueOnce({
      text: JSON.stringify({
        title: "零下40度拍照别只顾着看冰晶",
        body: "去东北玩千万把手机电池贴满暖宝宝！\n\n很多人被泼水成冰帅到，结果拍两分钟直接冻关机。记住：开机先预热、备电放内兜、进屋先密封袋防起雾。\n\n你冬天拍照掉过多少电？",
      }),
    } as never);
    const rewritten = await rewriteXhsPostForOriginality({
      wechatReferenceText: wechatText,
      currentXhsTitle: "漠河物理现象",
      currentXhsBody: identicalXhs,
      topic: "漠河极寒拍摄",
    });
    expect(rewritten.engine).toBe("llm");
    expect(rewritten.afterReport.needsRewrite).toBe(false);
    expect(rewritten.afterReport.maxSimilarity).toBeLessThan(rewritten.beforeReport.maxSimilarity);
    spy.mockRestore();
  });

  it("learns WeChat palette & typography from #js_content HTML and applies to rich-text builder", () => {
    const sampleHtml = `
      <html><head><title>极简研究手记</title></head><body>
      <div id="js_content">
        <h2 style="color: #8b3a2b; font-size: 18px;">一、为什么少做反而稳</h2>
        <p style="color: #2c2825; font-size: 16px; line-height: 1.9; margin-bottom: 20px; font-family: Georgia, serif;">核心段落。</p>
        <p style="color: #2c2825; font-size: 16px; line-height: 1.9;">第二段。</p>
        <blockquote style="background-color: #f4efe6; border-left: 3px solid #8b3a2b;">关键引语</blockquote>
      </div>
      </body></html>
    `;
    const learned = extractThemeFromWechatHtml(sampleHtml, { sourceUrl: "https://mp.weixin.qq.com/s/demo" });
    expect(learned.theme.accentColor).toBe("#8b3a2b");
    expect(learned.theme.textColor).toBe("#2c2825");
    expect(learned.theme.fontSizePx).toBe(16);
    expect(learned.theme.lineHeight).toBe(1.9);
    expect(learned.theme.surfaceBg).toBe("#f4efe6");

    const deck = {
      ...createStarterEditorialDeck("主题学习测试"),
      wechatCustomTheme: learned.theme,
      pages: [
        createBlankEditorialPage("cover", 1),
        {
          ...createBlankEditorialPage("quote", 2),
          title: "方法论",
          body: "参考[来源](https://example.com/src)整理。",
        },
      ],
    };
    const rich = buildWechatRichTextFromDeck(deck, {
      includeImagePlaceholders: false,
      customTheme: deck.wechatCustomTheme,
    });
    expect(rich.html).toContain("#8b3a2b");
    expect(rich.html).toContain("16px");
    expect(rich.footnoteCount).toBe(1);
    expect(rich.html).toContain("参考来源与引用脚注");
  });
});
