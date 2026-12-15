/**
 * 第 08 章《评测（Evals）》基准测试集与 CI 回归闸门。
 * 固定 12 题真实创作/运营核心任务：涵盖 纪实新闻 / 极简网格技术速查 / 实用干货闭环 / 运营脏表格抽取，
 * 按成功率、四维文稿均分、AI 套话残留率、事实锚点核验通过率、耗时与 Token 统一打分，只保留让指标提升的改动。
 */
import { evaluateScriptQuality } from "../creator-ade/script-critic";
import {
  buildFallbackAngles,
  classifyEditorialTaskRoute,
  parseStructuredEditorialBlocks,
  runDeckQualityOptimizerLoop,
  verifyDeckFactGrounding,
  type EditorialTrackKind,
} from "../editorial-studio/editorial-planner";
import type { EditorialDeck, EditorialLayoutId } from "../editorial-studio/editorial-types";
import { deriveWechatShortTitle, scanEditorialPostCompliance } from "../editorial-studio/wechat-cover-composer";
import { buildWechatRichTextFromDeck } from "../editorial-studio/wechat-richtext-builder";
import {
  extractAnalyticsFromPageOrPaste,
  extractAnalyticsFromSheetRows,
} from "../ops-analytics/ops-analytics-parser";
import type { OpsPlatform } from "../ops-analytics/ops-analytics-types";

export type EvalCaseCategory = EditorialTrackKind | "ops-parse";

export interface EditorialEvalCase {
  id: string;
  title: string;
  category: EvalCaseCategory;
  topic: string;
  factSummary: string;
  extraContext?: string;
  /** 期望命中的任务轨道（创作题必填） */
  expectedTrack?: EditorialTrackKind;
  /** 期望包含的页版式（如 tech-card / comparison / checklist） */
  requiredLayouts?: EditorialLayoutId[];
  /** 最小 4 维体检期望分 */
  minQualityScore: number;
  /** 离线确定性回归使用的结构化标准响应 / 或脏表格输入 */
  fixtureBlocks?: string;
  /** 可选：用于验证闭环自愈的弱初始文稿 */
  weakDraftSeed?: {
    postTitle: string;
    postBody: string;
    healedResponseJson: string;
  };
  /** 运营解析测试用例参数 */
  opsFixture?: {
    kind: "text" | "matrix";
    rawText?: string;
    rows?: string[][];
    expectedPlatform: OpsPlatform;
    expectedCount: number;
    expectedFirstTitleIncludes: string;
    expectedFirstViews: number;
  };
}

export interface EvalCaseResult {
  id: string;
  title: string;
  category: EvalCaseCategory;
  passed: boolean;
  qualityScore: number;
  clicheFree: boolean;
  grounded: boolean;
  routeMatched: boolean;
  structuralOk: boolean;
  latencyMs: number;
  tokens: number;
  model?: string;
  failureReasons: string[];
}

export interface EvalRunSummary {
  versionTag: string;
  mode: "deterministic" | "live";
  timestamp: string;
  totalCases: number;
  passedCases: number;
  passRatePct: number;
  avgQualityScore: number;
  clicheFreeRatePct: number;
  groundedFactRatePct: number;
  avgLatencyMs: number;
  totalTokens: number;
  results: EvalCaseResult[];
}

export interface EvalComparisonReport {
  baselineVersion: string;
  candidateVersion: string;
  passRateDelta: number;
  scoreDelta: number;
  clicheRateDelta: number;
  groundedDelta: number;
  latencyDeltaMs: number;
  tokenDelta: number;
  verdict: "keep" | "reject";
  regressionReasons: string[];
  newlyFailedCases: string[];
  newlyFixedCases: string[];
}

export type LiveEvalGenerator = (evalCase: EditorialEvalCase) => Promise<{
  rawBlocks: string;
  latencyMs: number;
  tokens?: number;
  model?: string;
}>;

export const EDITORIAL_EVAL_CASES: EditorialEvalCase[] = [
  // ── 1. 纪实 / 社会新闻（3 题）──
  {
    id: "news-court-case",
    title: "社会新闻纪实 · 拒绝教程腔与虚构数字",
    category: "story-news",
    topic: "重审二十年后落槌的基层司法现场回望",
    factSummary:
      "1. 公开审理记录显示案件历时二十年多次复核，最终宣判当日旁听席坐满80人。\n2. 判决书核心围绕程序正当与证据链核实展开。",
    expectedTrack: "story-news",
    requiredLayouts: ["cover", "evidence", "quote"],
    minQualityScore: 80,
    fixtureBlocks: [
      "=== PAGE 1 ===",
      "LAYOUT: cover",
      "KICKER: VOL.01 · 现场纪实",
      "TITLE: 旁听席80双眼睛\\n等了二十年的那一槌",
      "SUBTITLE: 没有情绪煽动，只还原公开审理书上的关键时间线。",
      "SCENE: 法庭木门外冬日阳光斜照，走廊安静整洁，写实纸墨风格。",
      "=== PAGE 2 ===",
      "LAYOUT: evidence",
      "KICKER: PART 02 · 庭审现场",
      "TITLE: 当日旁听席座无虚席，记录落定证据链",
      "SUBTITLE: 公开判决围绕程序正当与一手证词展开",
      "- 旁听人数：宣判现场共有80人到场旁听",
      "- 核查核心：重点复核了原始笔录与物证流转记录",
      "=== PAGE 3 ===",
      "LAYOUT: quote",
      "TITLE: 迟到的正义依然需要被一字一句写清楚。",
      "SUBTITLE: 把视线放回具体程序细节本身，胜过任何空泛议论。",
      "=== POST ===",
      "POST_TITLE: 二十年重审落槌，旁听席80人见证了什么",
      "POST_BODY: 二十年过去，很多人以为早没了下文，但宣判那天80人的旁听席还是坐满了。\n\n翻看公开记录，真正卡住案件走向的不是热闹的舆论，而是几页不起眼的程序与物证流转记录。写这组卡片只想把事实时间线摆出来，不做廉价情绪消费。\n\n你怎么看待程序正义的分量？评论区理性交流。",
      "POST_TAGS: 现场纪实 公开审理 真实记录 社会观察 长图笔记",
    ].join("\n"),
  },
  {
    id: "news-mohe-cold",
    title: "极寒城市保供现场 · 温度与供暖数值严格锚定",
    category: "story-news",
    topic: "黑龙江漠河零下40℃极寒里的凌晨早市与供暖站",
    factSummary:
      "1. 气象站凌晨测得漠河最低气温40℃，户外热水泼出瞬间结成冰雾。\n2. 全市1280处供热管网节点连续运转保障居民室温稳定在22℃。",
    expectedTrack: "story-news",
    requiredLayouts: ["cover", "evidence", "quote"],
    minQualityScore: 82,
    fixtureBlocks: [
      "=== PAGE 1 ===",
      "LAYOUT: cover",
      "KICKER: VOL.02 · 现场特写",
      "TITLE: 零下40℃的漠河凌晨\\n热气比雪花先飘起来",
      "SUBTITLE: 室外站不到两分钟睫毛挂霜，屋里依然保持22℃。",
      "SCENE: 极寒清晨的北方小城早市，摊位上方白雾升腾，温暖微光与蓝调雪夜对比。",
      "=== PAGE 2 ===",
      "LAYOUT: evidence",
      "KICKER: PART 02 · 城市保供",
      "TITLE: 1280处供热节点连夜值守，守住室内22℃",
      "SUBTITLE: 真正决定城市过冬体面的，是地下不间断的水温",
      "- 实测低温：气象站凌晨测得40℃极寒天气",
      "- 稳态供暖：1280处节点连续运行保障室内22℃",
      "=== PAGE 3 ===",
      "LAYOUT: quote",
      "TITLE: 极寒只是风景，能让普通人稳稳过冬才叫日常。",
      "SUBTITLE: 一杯泼成冰雾的水很短，但暖气片里的热流整整一冬天。",
      "=== POST ===",
      "POST_TITLE: 漠河实测零下40℃，为何室内仍稳在22℃",
      "POST_BODY: 零下40℃出门是什么体验？不到半分钟眉毛结霜，但推开家门室内稳稳停在22℃。\n\n后台真正扛住寒潮的是全城1280处连夜运转的供热节点。很多人去漠河只看泼水成冰那一下，却很少注意凌晨四点巡检站里亮着的灯。\n\n你所在城市今天最低多少度？",
      "POST_TAGS: 漠河实拍 极寒天气 城市日常 纪实摄影 冬天故事",
    ].join("\n"),
  },
  {
    id: "news-industry-shift",
    title: "行业人物观察 · 公众号富文本无禁用标签导出",
    category: "story-news",
    topic: "一家开了十八年的社区独立书店为何还能盈利",
    factSummary:
      "1. 书店主理人坚持十八年不做纯网红打卡，靠社区读书会与定制选书维持每年120场小活动。\n2. 选书复购率占到营收的64%。",
    expectedTrack: "story-news",
    requiredLayouts: ["cover", "evidence", "quote"],
    minQualityScore: 80,
    fixtureBlocks: [
      "=== PAGE 1 ===",
      "LAYOUT: cover",
      "KICKER: VOL.03 · 人物切片",
      "TITLE: 开了十八年的巷口书店\\n反而不靠咖啡续命",
      "SUBTITLE: 每年120场社区小活动，把老读者留成了熟人。",
      "SCENE: 老社区绿荫旁的木门书店，暖黄灯光透出书架轮廓。",
      "=== PAGE 2 ===",
      "LAYOUT: evidence",
      "KICKER: PART 02 · 真实账本",
      "TITLE: 64%营收来自熟客选书，拒绝盲目扩张",
      "SUBTITLE: 不追网红打卡流，把精力花在帮邻居找好书",
      "- 活动频率：一年坚持举办120场小型共读",
      "- 复购结构：老会员选书贡献了64%核心营收",
      "=== PAGE 3 ===",
      "LAYOUT: quote",
      "TITLE: 实体店不怕小，怕的是跟周围住的人没关系。",
      "SUBTITLE: 十八年守住一间小门脸，靠的不是情怀，是笨功夫。",
      "=== POST ===",
      "POST_TITLE: 开了十八年不靠打卡，64%营收却来自选书",
      "POST_BODY: 逛了这家开了十八年的小书店才明白，为什么满大街打卡店倒得快，它却每年稳办120场社区活动。\n\n店里连吧台都不大，但64%营收都来自周边邻居的定制选书。老板不信什么流量神话，只认一件事：先把方圆三公里的书架填对。\n\n你家附近还有常去的小店吗？",
      "POST_TAGS: 独立书店 人物专访 商业观察 实体经营 真实故事",
    ].join("\n"),
  },

  // ── 2. 极简网格 / 技术速查卡（3 题）──
  {
    id: "tech-agent-patterns",
    title: "Agent 8 种架构模式 · 极简网格路由与流程图完整",
    category: "tech-cheatsheet",
    topic: "Claude 智能体工程架构 8 种模式速查手册",
    factSummary:
      "1. Anthropic 总结了单一智能体、提示词链、路由、并行、编排器、评估器-优化器、Harness与Evals共8种工程模式。\n2. 固定顺序直接写进代码，评估循环上限通常不超过3轮。",
    expectedTrack: "tech-cheatsheet",
    requiredLayouts: ["cover", "tech-card", "quote"],
    minQualityScore: 82,
    fixtureBlocks: [
      "=== PAGE 1 ===",
      "LAYOUT: cover",
      "KICKER: AGENT PATTERNS · 01",
      "TITLE: 做智能体别先上多Agent\\n一张表分清8种工程模式",
      "SUBTITLE: 从单循环到评测闭环，先把固定顺序写进代码里。",
      "=== PAGE 2 ===",
      "LAYOUT: tech-card",
      "KICKER: 模式速查 · 02",
      "TITLE: 评估器-优化器闭环",
      "SUBTITLE: 一次生成不够稳，用有界打分循环来补。",
      "FLOW: 任务输入 -> 生成器初稿 -> 评估器打分 -> 达标输出",
      "- 生成初稿：先产出完整结构化方案",
      "- 确定性审查：对照硬指标给出具体扣分点",
      "- 有界重写：达标立刻停，最多循环3轮",
      "PROS: 存在清晰评价标准 | 修改后质量显著提升 | 容忍少量耗时换稳定",
      "CONS: 缺少量化评估规则 | 简单任务一次就够 | 未设定轮次上限",
      "RULE: 循环必须有停止条件和最大轮次，按硬指标打分，绝不凭感觉空转。",
      "PROMPT: 按准确度与无套话打分，低于80分列扣分点重写，最多3轮。",
      "=== PAGE 3 ===",
      "LAYOUT: quote",
      "TITLE: 模型只是发动机，外面的 Harness 封装才是车。",
      "SUBTITLE: 用固定评测集守住每一次改动。",
      "=== POST ===",
      "POST_TITLE: 做完Agent踩坑才懂：8种模式只用对这3个",
      "POST_BODY: 接了一堆多智能体框架反而越跑越乱？对照这8种工程模式速查表一眼就能看明白。\n\n核心原则其实就两句：顺序固定的步骤直接写进代码（别让模型反复规划），需要质量兜底再挂个最多3轮的评估打分循环。把模型当发动机，把确定性校验和轻量工具当车身。\n\n你项目里现在用哪种智能体模式最多？",
      "POST_TAGS: AI工程化 Agent架构 提示词工程 开发者笔记 效率工具",
    ].join("\n"),
  },
  {
    id: "tech-eval-harness",
    title: "Agent Evals 评测实战 · 评测集与回归闸门速查",
    category: "tech-cheatsheet",
    topic: "Agent 评测集 Evals 与 Harness 回归闸门实践",
    factSummary:
      "1. 第08章评测强调每次修改 Prompt 或 Harness 前后运行固定20题任务。\n2. 按成功率、token与轮次打分，只保留得分提升的改动。",
    expectedTrack: "tech-cheatsheet",
    requiredLayouts: ["cover", "tech-card", "quote"],
    minQualityScore: 82,
    fixtureBlocks: [
      "=== PAGE 1 ===",
      "LAYOUT: cover",
      "KICKER: HARNESS · 08",
      "TITLE: 别靠直觉改 Prompt\\n给每次改动挂上评测闸门",
      "SUBTITLE: 固定20题真实任务跑分对比，只留下赢的那一版。",
      "=== PAGE 2 ===",
      "LAYOUT: tech-card",
      "KICKER: 模式速查 · 08",
      "TITLE: 评测驱动迭代（Evals）",
      "SUBTITLE: 为每次 Prompt 与模型切换打分，防止暗中退化。",
      "FLOW: 固定评测集 -> 跑分记录 -> A/B对比 -> 仅留高分版",
      "- 建真实题集：沉淀20个贴近线上业务的任务与标准答案",
      "- 改前改后跑：同一套输入分别记录成功率与token耗费",
      "- 闸门拦截：总分退步或单题新坏直接拒绝合并",
      "PROS: 频繁调整提示词 | 准备切换便宜快模型 | 系统已进生产环境",
      "CONS: 一次性临时脚本 | 任务无法重复复现 | 纯手工小玩具",
      "RULE: 记录每次运行的日志才能复现失败，永远不要只凭单次运气下结论。",
      "PROMPT: 改动前后运行固定20题评测，汇报成功率与轮次，只留更高分版本。",
      "=== PAGE 3 ===",
      "LAYOUT: quote",
      "TITLE: 没被测量的提示词优化，大多只是错觉。",
      "SUBTITLE: 把直觉改写变成可复现的工程曲线。",
      "=== POST ===",
      "POST_TITLE: 为啥改完Prompt反而更差？缺这20题固定评测",
      "POST_BODY: 每次改两句系统提示词，测一两条发现好像还行，上线后别的功能却崩了？问题出在没挂评测闸门。\n\n成熟团队的做法很简单：挑20个真实业务题做成固定考卷，改 Prompt 或切模型前后各跑一遍。只对比成功率、轮次和token，分数涨了才留，降了直接回滚。\n\n你的 AI 项目现在有固定测试集吗？",
      "POST_TAGS: AIEval 工程实践 提示词调优 架构设计 开发日常",
    ].join("\n"),
  },
  {
    id: "tech-model-routing",
    title: "模型分级路由与上下文隔离 · 成本与延迟对比",
    category: "tech-cheatsheet",
    topic: "大模型快慢分级路由与子 Agent 摘要隔离架构",
    factSummary:
      "1. 将简单分类、标题改写路由至轻量快模型，复杂推理交给强模型，实测日常轻量梳理占比约80%。\n2. 并行研究 Worker 只返回3条结构化紧凑摘要，避免原文撑爆主上下文。",
    expectedTrack: "tech-cheatsheet",
    requiredLayouts: ["cover", "tech-card", "quote"],
    minQualityScore: 80,
    fixtureBlocks: [
      "=== PAGE 1 ===",
      "LAYOUT: cover",
      "KICKER: ROUTING · 03",
      "TITLE: 别把所有请求\\n都塞给最贵的大模型",
      "SUBTITLE: 轻量任务走快模型，重决策留给强模型，主窗口只吃摘要。",
      "=== PAGE 2 ===",
      "LAYOUT: tech-card",
      "KICKER: 模式速查 · 03",
      "TITLE: 快慢分级路由与摘要隔离",
      "SUBTITLE: 按任务难度分道并行，兼顾延迟与上下文纯净。",
      "FLOW: 轻量分类器 -> 简单走快模型 / 复杂走强模型 -> 仅汇总摘要",
      "- 入口分流：零成本正则或轻量模型判断任务复杂度",
      "- 分层执行：改标题与抽表格走Flash，长篇精修走强模型",
      "- 摘要隔离：研究Worker只在独立窗口干活并回传紧凑要点",
      "PROS: 输入差异悬殊 | 对首字延迟敏感 | 多子视角并行检索",
      "CONS: 全任务同复杂度 | 上下文极短一次性问答",
      "RULE: 让轻量通道先扛住80%日常梳理，主协调器永远只看结构化摘要。",
      "PROMPT: 先判定任务难度分流，子Agent完成后只输出3条紧凑事实摘要。",
      "=== PAGE 3 ===",
      "LAYOUT: quote",
      "TITLE: 省掉一半 token 的秘诀，是不让主窗口看见垃圾噪音。",
      "SUBTITLE: 清晰分道比堆参数更管用。",
      "=== POST ===",
      "POST_TITLE: 一个分级路由开关，把AI首字等待省掉一大半",
      "POST_BODY: 改个小标题、提个表格也要等大推理模型慢吞吞思考十几秒，谁用谁急。\n\n把入口按复杂度拆成2条道后省心太多：约80%的日常抽取和单页删字直走Flash快模型，复杂长稿只看并行检索去重后的3条核心摘要，不再吞几千字网页噪音，又快又稳。\n\n你在开发里会分快慢模型吗？",
      "POST_TAGS: 模型路由 降本增效 Agent设计 系统架构 技术干货",
    ].join("\n"),
  },

  // ── 3. 实用干货与闭环自愈（3 题）──
  {
    id: "guide-xhs-layout",
    title: "小红书排版对比与清单 · 强冲突前 3 秒钩子",
    category: "practical-guide",
    topic: "如何提高小红书知识图文的收藏率和排版质感",
    factSummary:
      "1. 拆解高收藏知识图文发现，包含清晰清单、对照表与实拍图的占比达73%。\n2. 一页只讲一件事最容易被滑动看完。",
    expectedTrack: "practical-guide",
    requiredLayouts: ["cover", "comparison", "checklist"],
    minQualityScore: 80,
    fixtureBlocks: [
      "=== PAGE 1 ===",
      "LAYOUT: cover",
      "KICKER: VOL.01 · 排版实战",
      "TITLE: 为什么同样写干货\\n你的图文总是没人收藏",
      "SUBTITLE: 73%高收藏卡片都在前三页放对了清单与对比结构。",
      "=== PAGE 2 ===",
      "LAYOUT: comparison",
      "KICKER: PART 02 · 结构对照",
      "TITLE: 一眼区分低效堆字与高赞杂志感",
      "SUBTITLE: 读者划不划走，前两秒就决定了",
      "LEFT: 常见低效写法",
      "RIGHT: 高收藏写法",
      "- 一整页塞满500字小密文 || 每页只交1个重点加3行短句",
      "- 纯靠抽象概念讲道理 || 先摆误区与正解对照表",
      "=== PAGE 3 ===",
      "LAYOUT: checklist",
      "KICKER: PART 03 · 实操清单",
      "TITLE: 发之前必查的 3 条版面规范",
      "SUBTITLE: 对照修改一分钟，质感差出一大截",
      "- 控色原则：全套只用1个底色加1个主强调色",
      "- 层级拉开：大标题停住视线，小注脚解释后果",
      "- 真图优先：放真实截图或实拍替代塑料感插图",
      "=== POST ===",
      "POST_TITLE: 收藏率翻倍！73%高赞图文都在用的3条排版律",
      "POST_BODY: 为什么你认真写了一千字干货，发出去阅读还是不过百？因为读者根本没耐心从密密麻麻的文字墙里找重点。\n\n对照高收藏结构一看就明白：真正让人想收藏的是这73%的清晰清单和左右对比。今天把这套发前必查清单整理成了卡片，照着减字、拉开字号、少用配色，效果立竿见影。\n\n你最常卡在封面标题还是正文排版？评论区说说。",
      "POST_TAGS: 小红书干货 图文排版 运营实战 内容方法论 自媒体日常",
    ].join("\n"),
  },
  {
    id: "guide-wechat-cover",
    title: "公众号双封面与合规自检 · 12 字短标 + 0 违禁词",
    category: "practical-guide",
    topic: "微信公众号个人订阅号 21:9 大图与 1:1 转发小封面怎么配",
    factSummary:
      "1. 公众号推文主图比例为21:9（2.35:1），分享给好友展示1:1小方图。\n2. 1:1小图短标题控制在12字以内在手机信息流最清晰。",
    expectedTrack: "practical-guide",
    requiredLayouts: ["cover", "checklist", "quote"],
    minQualityScore: 80,
    fixtureBlocks: [
      "=== PAGE 1 ===",
      "LAYOUT: cover",
      "KICKER: VOL.02 · 公众号规范",
      "TITLE: 公众号双封面总被裁\\n12字短标题才是正解",
      "SUBTITLE: 一次配好21:9头条画幅与1:1分享方图。",
      "=== PAGE 2 ===",
      "LAYOUT: checklist",
      "KICKER: PART 02 · 避坑细节",
      "TITLE: 订阅号发布前核对这 3 个位置",
      "SUBTITLE: 别让裁切毁掉文章打开率",
      "- 21:9大封面：核心文字严格留在中央安全区",
      "- 1:1小封面：短标题压在12字以内避免信息流截断",
      "- 正文样式：必须用内联CSS且禁止style与script标签",
      "=== PAGE 3 ===",
      "LAYOUT: quote",
      "TITLE: 打开率的一半，藏在用户转发时的那张1:1小方图里。",
      "SUBTITLE: 排版稳，读者才愿意点进来读完。",
      "=== POST ===",
      "POST_TITLE: 别再只传一张封面了！订阅号12字防裁切诀窍",
      "POST_BODY: 很多人发公众号只顾着写正文，随手用头条长图一裁成1:1小方图，字被切掉一半，转到朋友圈根本没人点。\n\n记住这组比例：头条图用21:9保气场，分享卡片必须配单独的12字以内1:1居中短标。文章里也建议多用清晰短段落与表格对照，手机完读率会好看很多。\n\n你的公众号目前主要靠哪种封面吸流？",
      "POST_TAGS: 公众号运营 订阅号排版 封面设计 新媒体实战 自媒体工具",
    ].join("\n"),
  },
  {
    id: "guide-optimizer-heal",
    title: "评估器-优化器闭环自愈 · 弱初稿自动升分至 ≥80",
    category: "practical-guide",
    topic: "如何用固定检查清单把初稿里的 AI 味洗干净",
    factSummary:
      "1. 删去「值得注意的是」「的背后是」等套话后，读感显著更自然。\n2. 将工具数从15个精简到4个后，流程出错率由38%降至6%。",
    expectedTrack: "practical-guide",
    minQualityScore: 80,
    weakDraftSeed: {
      postTitle: "关于效率工具的一点心得体会",
      postBody: "大家好，今天我们来聊聊工具精简。值得注意的是，繁杂流程的背后是缺乏约束，令人深思，建议收藏！",
      healedResponseJson: JSON.stringify({
        postTitle: "删掉11个多余按钮后，流程报错率从38%降到6%",
        postBody:
          "为什么要花一周把工具从15个砍到4个？因为每次多加一个功能按钮，团队踩错的概率就多一截。\n\n真正跑通后才发现，精简完出错率直接从38%跌到6%。别再迷信大而全，先把每天必走的4步磨利索，剩下的多余步骤通通砍掉。",
        coverTitle: "工具从15个砍到4个\n出错率反降六倍",
        coverSubtitle: "少即是多，把每天必走的四步打磨透",
      }),
    },
  },

  // ── 4. 双平台运营脏数据提取（3 题）──
  {
    id: "ops-xhs-table",
    title: "小红书笔记分析脏表格 · 准确抽取不含糊",
    category: "ops-parse",
    topic: "小红书后台表格粘贴提取",
    factSummary: "",
    minQualityScore: 100,
    opsFixture: {
      kind: "text",
      rawText: [
        "笔记基础信息\t曝光\t观看\t封面点击率\t点赞\t评论\t收藏\t涨粉\t人均观看时长",
        "哈尔滨零下20℃早市实拍 发布于2026-12-08 08:15\t18200\t1640\t9.0%\t142\t21\t108\t19\t18s",
        "漠河泼水成冰现场记录 发布于2026-12-07 19:40\t9400\t620\t6.6%\t48\t6\t31\t4\t14s",
      ].join("\n"),
      expectedPlatform: "xhs",
      expectedCount: 2,
      expectedFirstTitleIncludes: "哈尔滨零下20℃早市实拍",
      expectedFirstViews: 1640,
    },
  },
  {
    id: "ops-wechat-csv",
    title: "微信公众号带 BOM 导出 CSV · 过滤汇总行精确解析",
    category: "ops-parse",
    topic: "公众号后台 CSV 解析",
    factSummary: "",
    minQualityScore: 100,
    opsFixture: {
      kind: "text",
      rawText:
        "\uFEFF内容标题,发表时间,送达人数,阅读次数,阅读完成率,点赞数,在看数,分享次数,净增关注\n" +
        "合计,-,5000,1200,45%,80,20,30,10\n" +
        "22亿之后落槌现场,2026-12-09,3200,980,52.4%,64,18,27,9\n",
      expectedPlatform: "wechat",
      expectedCount: 1,
      expectedFirstTitleIncludes: "22亿之后落槌现场",
      expectedFirstViews: 980,
    },
  },
  {
    id: "ops-excel-matrix",
    title: "Excel 二维矩阵原生导入 · 零跨列串值",
    category: "ops-parse",
    topic: "Excel .xls/.xlsx SheetData 矩阵解析",
    factSummary: "",
    minQualityScore: 100,
    opsFixture: {
      kind: "matrix",
      rows: [
        ["笔记标题", "首次发布时间", "曝光量", "观看量", "封面点击率", "人均观看时长", "分享数"],
        ["Claude智能体8种架构图解", "2026-12-10 10:00", "25000", "2350", "9.4%", "24秒", "68"],
      ],
      expectedPlatform: "xhs",
      expectedCount: 1,
      expectedFirstTitleIncludes: "Claude智能体8种架构图解",
      expectedFirstViews: 2350,
    },
  },
];

async function evaluateOpsParseCase(evalCase: EditorialEvalCase): Promise<EvalCaseResult> {
  const started = Date.now();
  const fx = evalCase.opsFixture!;
  const failureReasons: string[] = [];

  let itemsCount = 0;
  let detected: OpsPlatform | "unknown" = "unknown";
  let firstTitle = "";
  let firstViews = -1;

  if (fx.kind === "matrix") {
    const res = extractAnalyticsFromSheetRows({
      rows: fx.rows ?? [],
      platformHint: "auto",
    });
    itemsCount = res.items.length;
    detected = res.detectedPlatform;
    firstTitle = res.items[0]?.draft.title ?? "";
    firstViews = res.items[0]?.draft.views ?? -1;
  } else {
    const res = await extractAnalyticsFromPageOrPaste({
      rawText: fx.rawText ?? "",
      platformHint: "auto",
      source: "csv-import",
      allowLlmFallback: false,
    });
    itemsCount = res.items.length;
    detected = res.detectedPlatform;
    firstTitle = res.items[0]?.draft.title ?? "";
    firstViews = res.items[0]?.draft.views ?? -1;
  }

  if (itemsCount !== fx.expectedCount) {
    failureReasons.push(`期望解析 ${fx.expectedCount} 条，实际 ${itemsCount} 条`);
  }
  if (detected !== fx.expectedPlatform) {
    failureReasons.push(`期望平台 ${fx.expectedPlatform}，实际 ${detected}`);
  }
  if (!firstTitle.includes(fx.expectedFirstTitleIncludes)) {
    failureReasons.push(`首条标题未包含「${fx.expectedFirstTitleIncludes}」（实际：${firstTitle}）`);
  }
  if (firstViews !== fx.expectedFirstViews) {
    failureReasons.push(`首条阅读/观看数期望 ${fx.expectedFirstViews}，实际 ${firstViews}`);
  }

  const passed = failureReasons.length === 0;
  return {
    id: evalCase.id,
    title: evalCase.title,
    category: evalCase.category,
    passed,
    qualityScore: passed ? 100 : 0,
    clicheFree: true,
    grounded: true,
    routeMatched: true,
    structuralOk: passed,
    latencyMs: Date.now() - started,
    tokens: 0,
    model: "deterministic-parser",
    failureReasons,
  };
}

async function evaluateCreationCase(
  evalCase: EditorialEvalCase,
  liveGenerator?: LiveEvalGenerator,
): Promise<EvalCaseResult> {
  const started = Date.now();
  const failureReasons: string[] = [];

  const route = classifyEditorialTaskRoute(evalCase.topic);
  const routeMatched = !evalCase.expectedTrack || route.track === evalCase.expectedTrack;
  if (!routeMatched) {
    failureReasons.push(`路由期望 ${evalCase.expectedTrack}，实际 ${route.track}`);
  }

  const angle = buildFallbackAngles(evalCase.topic)[0];
  let latencyMs = 0;
  let tokens = 0;
  let modelName = "deterministic-fixture";
  let deck: EditorialDeck | null = null;

  if (evalCase.weakDraftSeed) {
    const seed = evalCase.weakDraftSeed;
    const starter: EditorialDeck = {
      id: `eval-${evalCase.id}`,
      topic: evalCase.topic,
      angleTitle: angle.tag,
      themeId: route.recommendedTheme,
      issueLabel: "EVAL · 01",
      authorMark: "@云章评测",
      pages: [
        {
          id: "p1",
          layout: "cover",
          kicker: "EVAL 01",
          title: evalCase.topic,
          subtitle: evalCase.factSummary.split("\n")[0] || evalCase.topic,
        },
      ],
      postTitle: seed.postTitle,
      postBody: seed.postBody,
      postTags: ["效率实践"],
      updatedAt: Date.now(),
    };
    // 通过本地无网回调闭环验证：借助 api-chat 注入或离线校验闭环逻辑
    const optimized = await runDeckQualityOptimizerLoop(starter, {
      factSummary: evalCase.factSummary,
      extraContext: evalCase.extraContext,
      minScore: evalCase.minQualityScore,
      maxRounds: 2,
      reviseFn: async () => seed.healedResponseJson,
    });
    deck = optimized.deck;
    if (!optimized.improved) {
      failureReasons.push("评估器-优化器未能改善弱初稿");
    }
    if (optimized.finalScore <= optimized.initialScore) {
      failureReasons.push(`闭环前后分未上升（${optimized.initialScore} -> ${optimized.finalScore}）`);
    }
    modelName = "optimizer-loop";
  } else {
    let rawBlocks = evalCase.fixtureBlocks ?? "";
    if (liveGenerator) {
      const generated = await liveGenerator(evalCase);
      rawBlocks = generated.rawBlocks;
      latencyMs = generated.latencyMs;
      tokens = generated.tokens ?? 0;
      modelName = generated.model ?? "live-llm";
    }
    deck = parseStructuredEditorialBlocks(rawBlocks, {
      topic: evalCase.topic,
      angle,
    });
    if (!deck) {
      failureReasons.push("结构化分块解析失败（页面不足 3 页或标记损坏）");
      return {
        id: evalCase.id,
        title: evalCase.title,
        category: evalCase.category,
        passed: false,
        qualityScore: 0,
        clicheFree: false,
        grounded: false,
        routeMatched,
        structuralOk: false,
        latencyMs: latencyMs || Date.now() - started,
        tokens,
        model: modelName,
        failureReasons,
      };
    }
    deck = {
      ...deck,
      themeId: route.recommendedTheme,
    };
  }

  // 结构完备性检查
  let structuralOk = true;
  if (evalCase.requiredLayouts?.length) {
    const present = new Set(deck.pages.map((p) => p.layout));
    const missing = evalCase.requiredLayouts.filter((req) => !present.has(req));
    if (missing.length > 0) {
      structuralOk = false;
      failureReasons.push(`缺少期望版式：${missing.join(", ")}`);
    }
  }
  const techPages = deck.pages.filter((p) => p.layout === "tech-card");
  for (const tp of techPages) {
    if ((tp.flowNodes?.length ?? 0) < 2 || !tp.goldenRule?.trim()) {
      structuralOk = false;
      failureReasons.push(`技术速查卡「${tp.title}」缺少流程节点或黄金法则`);
    }
  }

  // 公众号富文本无禁用标签 + 12 字短标题合规
  const rich = buildWechatRichTextFromDeck(deck, { includeImagePlaceholders: false });
  if (/<style|<pre|<script|class=/i.test(rich.html)) {
    structuralOk = false;
    failureReasons.push("公众号富文本包含禁用标签或 class 属性");
  }
  if (deriveWechatShortTitle(deck.postTitle).length > 12) {
    structuralOk = false;
    failureReasons.push("公众号 1:1 短标题超过 12 字限制");
  }

  // 4 维文案打分 + 去 AI 味 + 合规 + 事实数值核验
  const critic = evaluateScriptQuality({
    article: [deck.postTitle, deck.postBody].filter(Boolean).join("\n"),
  });
  const complianceHits = scanEditorialPostCompliance(deck);
  const grounding = verifyDeckFactGrounding(deck, evalCase.factSummary, evalCase.extraContext ?? "");

  const deslopDim = critic.dimensions.find((d) => d.id === "deslop");
  const clicheFree = (deslopDim?.score ?? 0) >= 22 && critic.flaggedWords.length === 0 && complianceHits.length === 0;
  const grounded = grounding.ungroundedClaims.length === 0;

  if (critic.overallScore < evalCase.minQualityScore) {
    failureReasons.push(`四维体检仅 ${critic.overallScore} 分（门槛 ≥${evalCase.minQualityScore}）`);
  }
  if (!clicheFree) {
    failureReasons.push(
      `存在 AI 套话或合规敏感词：${[...critic.flaggedWords, ...complianceHits.map((c) => c.word)].join("、")}`,
    );
  }
  if (!grounded) {
    failureReasons.push(`发现未锚定数值：${grounding.ungroundedClaims.join("、")}`);
  }

  return {
    id: evalCase.id,
    title: evalCase.title,
    category: evalCase.category,
    passed: failureReasons.length === 0,
    qualityScore: critic.overallScore,
    clicheFree,
    grounded,
    routeMatched,
    structuralOk,
    latencyMs: latencyMs || Date.now() - started,
    tokens,
    model: modelName,
    failureReasons,
  };
}

export async function runEditorialEvalSuite(options?: {
  versionTag?: string;
  cases?: EditorialEvalCase[];
  liveGenerator?: LiveEvalGenerator;
}): Promise<EvalRunSummary> {
  const targetCases = options?.cases ?? EDITORIAL_EVAL_CASES;
  const mode: EvalRunSummary["mode"] = options?.liveGenerator ? "live" : "deterministic";
  const results: EvalCaseResult[] = [];

  for (const evalCase of targetCases) {
    if (evalCase.category === "ops-parse") {
      results.push(await evaluateOpsParseCase(evalCase));
    } else {
      results.push(await evaluateCreationCase(evalCase, options?.liveGenerator));
    }
  }

  const totalCases = results.length;
  const passedCases = results.filter((r) => r.passed).length;
  const round1 = (n: number) => Math.round(n * 10) / 10;

  return {
    versionTag: options?.versionTag || `v-${new Date().toISOString().slice(0, 10)}`,
    mode,
    timestamp: new Date().toISOString(),
    totalCases,
    passedCases,
    passRatePct: totalCases > 0 ? round1((passedCases / totalCases) * 100) : 0,
    avgQualityScore:
      totalCases > 0
        ? round1(results.reduce((s, r) => s + r.qualityScore, 0) / totalCases)
        : 0,
    clicheFreeRatePct:
      totalCases > 0
        ? round1((results.filter((r) => r.clicheFree).length / totalCases) * 100)
        : 0,
    groundedFactRatePct:
      totalCases > 0
        ? round1((results.filter((r) => r.grounded).length / totalCases) * 100)
        : 0,
    avgLatencyMs:
      totalCases > 0
        ? Math.round(results.reduce((s, r) => s + r.latencyMs, 0) / totalCases)
        : 0,
    totalTokens: results.reduce((s, r) => s + r.tokens, 0),
    results,
  };
}

/**
 * 第 08 章回归闸门：对比 baseline 与 candidate，阻止任何通过率或平均分退化，明确列出退化用例。
 */
export function compareEvalRuns(
  baseline: EvalRunSummary,
  candidate: EvalRunSummary,
): EvalComparisonReport {
  const round1 = (n: number) => Math.round(n * 10) / 10;
  const passRateDelta = round1(candidate.passRatePct - baseline.passRatePct);
  const scoreDelta = round1(candidate.avgQualityScore - baseline.avgQualityScore);
  const clicheRateDelta = round1(candidate.clicheFreeRatePct - baseline.clicheFreeRatePct);
  const groundedDelta = round1(candidate.groundedFactRatePct - baseline.groundedFactRatePct);
  const latencyDeltaMs = candidate.avgLatencyMs - baseline.avgLatencyMs;
  const tokenDelta = candidate.totalTokens - baseline.totalTokens;

  const baseMap = new Map(baseline.results.map((r) => [r.id, r]));
  const newlyFailedCases: string[] = [];
  const newlyFixedCases: string[] = [];
  for (const r of candidate.results) {
    const prev = baseMap.get(r.id);
    if (!prev) continue;
    if (prev.passed && !r.passed) newlyFailedCases.push(r.id);
    if (!prev.passed && r.passed) newlyFixedCases.push(r.id);
  }

  const regressionReasons: string[] = [];
  if (passRateDelta < 0) {
    regressionReasons.push(`通过率下降 ${passRateDelta}%（${baseline.passRatePct}% -> ${candidate.passRatePct}%）`);
  }
  if (scoreDelta < -1) {
    regressionReasons.push(`平均质量分下降 ${scoreDelta} 分（${baseline.avgQualityScore} -> ${candidate.avgQualityScore}）`);
  }
  if (groundedDelta < 0) {
    regressionReasons.push(`事实核验通过率下降 ${groundedDelta}%`);
  }
  if (clicheRateDelta < 0) {
    regressionReasons.push(`去 AI 味纯净率下降 ${clicheRateDelta}%`);
  }
  if (newlyFailedCases.length > 0) {
    regressionReasons.push(`新增回归失败用例：${newlyFailedCases.join(", ")}`);
  }

  return {
    baselineVersion: baseline.versionTag,
    candidateVersion: candidate.versionTag,
    passRateDelta,
    scoreDelta,
    clicheRateDelta,
    groundedDelta,
    latencyDeltaMs,
    tokenDelta,
    verdict: regressionReasons.length === 0 ? "keep" : "reject",
    regressionReasons,
    newlyFailedCases,
    newlyFixedCases,
  };
}

export function formatEvalReport(run: EvalRunSummary, comparison?: EvalComparisonReport): string {
  const lines: string[] = [
    `=== 云章第 08 章评测战报 [${run.versionTag}] (${run.mode}) ===`,
    `通过率: ${run.passedCases}/${run.totalCases} (${run.passRatePct}%) | 均分: ${run.avgQualityScore} | 无套话: ${run.clicheFreeRatePct}% | 事实锚定: ${run.groundedFactRatePct}% | 均耗时: ${run.avgLatencyMs}ms | Tokens: ${run.totalTokens}`,
    "",
  ];
  for (const r of run.results) {
    const icon = r.passed ? "✓" : "×";
    const note = r.passed ? "" : `  [${r.failureReasons.join("；")}]`;
    lines.push(`  ${icon} ${r.id.padEnd(20)} | 分=${String(r.qualityScore).padStart(3)} | ${r.category}${note}`);
  }
  if (comparison) {
    const sign = (v: number) => (v > 0 ? `+${v}` : String(v));
    lines.push(
      "",
      `=== 对比基线 [${comparison.baselineVersion} -> ${comparison.candidateVersion}] ===`,
      `裁决: ${comparison.verdict === "keep" ? "KEEP（保留本次改动）" : "REJECT（触发回归闸门拦截）"}`,
      `变化: 通过率 ${sign(comparison.passRateDelta)}% | 均分 ${sign(comparison.scoreDelta)} | 无套话 ${sign(comparison.clicheRateDelta)}% | 事实 ${sign(comparison.groundedDelta)}% | 耗时 ${sign(comparison.latencyDeltaMs)}ms`,
    );
    if (comparison.regressionReasons.length > 0) {
      lines.push(`拦截原因: ${comparison.regressionReasons.join("；")}`);
    }
  }
  return lines.join("\n");
}
