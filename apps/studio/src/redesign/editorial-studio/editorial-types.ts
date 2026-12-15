/**
 * 云章「高颜值杂志图文工坊」核心领域模型与设计系统。
 * 视觉体系严格对齐 Editorial Magazine × E-ink（5 套纸墨杂志）与 Swiss International（3 套瑞士国际主义）。
 */

export type EditorialThemeId =
  | "ink-classic"
  | "indigo-porcelain"
  | "forest-ink"
  | "kraft-paper"
  | "midnight-ink"
  | "swiss-ikb"
  | "swiss-lemon"
  | "swiss-orange"
  | "tech-grid";

export type EditorialLayoutId =
  | "cover"
  | "checklist"
  | "comparison"
  | "evidence"
  | "data"
  | "quote"
  | "handraw-full"
  | "tech-card";

export interface EditorialTheme {
  id: EditorialThemeId;
  name: string;
  mode: "editorial" | "swiss";
  dark: boolean;
  paper: string;
  paperAlt: string;
  ink: string;
  muted: string;
  line: string;
  accent: string;
  accentSoft: string;
  accentOn: string;
  swatch: string;
}

export const EDITORIAL_THEMES: EditorialTheme[] = [
  {
    id: "ink-classic",
    name: "墨经典",
    mode: "editorial",
    dark: false,
    paper: "#F3F0E8",
    paperAlt: "#EBE6DA",
    ink: "#0A0A0B",
    muted: "#68625A",
    line: "rgba(10,10,11,0.20)",
    accent: "#111111",
    accentSoft: "#D8D2C6",
    accentOn: "#F3F0E8",
    swatch: "#1C1B18",
  },
  {
    id: "indigo-porcelain",
    name: "青瓷靛",
    mode: "editorial",
    dark: false,
    paper: "#F2F4F5",
    paperAlt: "#E5EBEF",
    ink: "#0A1F3D",
    muted: "#5F6D78",
    line: "rgba(10,31,61,0.18)",
    accent: "#315D93",
    accentSoft: "#D7E1EC",
    accentOn: "#FFFFFF",
    swatch: "#315D93",
  },
  {
    id: "forest-ink",
    name: "森墨",
    mode: "editorial",
    dark: false,
    paper: "#F5F1E8",
    paperAlt: "#E8DFCF",
    ink: "#16251B",
    muted: "#5D665D",
    line: "rgba(22,37,27,0.20)",
    accent: "#2E6B4F",
    accentSoft: "#D4DFD2",
    accentOn: "#FFFFFF",
    swatch: "#2E6B4F",
  },
  {
    id: "kraft-paper",
    name: "牛皮纸",
    mode: "editorial",
    dark: false,
    paper: "#EEDFC7",
    paperAlt: "#DFC9A8",
    ink: "#2A1E13",
    muted: "#755F49",
    line: "rgba(42,30,19,0.22)",
    accent: "#9B5A2E",
    accentSoft: "#D5B58F",
    accentOn: "#FFF9F0",
    swatch: "#9B5A2E",
  },
  {
    id: "midnight-ink",
    name: "暗夜鎏金",
    mode: "editorial",
    dark: true,
    paper: "#0E0D0C",
    paperAlt: "#1A1714",
    ink: "#ECE2CF",
    muted: "#9A8C75",
    line: "rgba(236,226,207,0.20)",
    accent: "#D4A04A",
    accentSoft: "#3A2A14",
    accentOn: "#0E0D0C",
    swatch: "#D4A04A",
  },
  {
    id: "swiss-ikb",
    name: "克莱因蓝",
    mode: "swiss",
    dark: false,
    paper: "#FAFAFA",
    paperAlt: "#F0F0EE",
    ink: "#0A0A0A",
    muted: "#6B6B6B",
    line: "#D4D4D2",
    accent: "#002FA7",
    accentSoft: "#E6ECF9",
    accentOn: "#FFFFFF",
    swatch: "#002FA7",
  },
  {
    id: "swiss-lemon",
    name: "柠檬黄",
    mode: "swiss",
    dark: false,
    paper: "#FAFAFA",
    paperAlt: "#F0F0EE",
    ink: "#0A0A0A",
    muted: "#6B6B6B",
    line: "#D4D4D2",
    accent: "#F2C700",
    accentSoft: "#FFF6CC",
    accentOn: "#0A0A0A",
    swatch: "#F2C700",
  },
  {
    id: "swiss-orange",
    name: "安全橙",
    mode: "swiss",
    dark: false,
    paper: "#FAFAFA",
    paperAlt: "#F0F0EE",
    ink: "#0A0A0A",
    muted: "#6B6B6B",
    line: "#D4D4D2",
    accent: "#FF4D00",
    accentSoft: "#FFEAE0",
    accentOn: "#FFFFFF",
    swatch: "#FF4D00",
  },
  {
    id: "tech-grid",
    name: "极简网格",
    mode: "swiss",
    dark: false,
    paper: "#F7F7F5",
    paperAlt: "#EEEEEC",
    ink: "#16171A",
    muted: "#5B606B",
    line: "#D7D8D6",
    accent: "#272A30",
    accentSoft: "#E6E7E4",
    accentOn: "#FFFFFF",
    swatch: "#2F3238",
  },
];

export function getEditorialTheme(id: EditorialThemeId): EditorialTheme {
  return EDITORIAL_THEMES.find((t) => t.id === id) ?? EDITORIAL_THEMES[0];
}

export interface EditorialLayoutMeta {
  id: EditorialLayoutId;
  label: string;
  desc: string;
}

export const EDITORIAL_LAYOUTS: EditorialLayoutMeta[] = [
  { id: "cover", label: "杂志封面", desc: "刊头大字 + 配图框 + 要点条" },
  { id: "checklist", label: "干货清单", desc: "编号账本行，高收藏干货" },
  { id: "comparison", label: "双栏对比", desc: "误区 vs 真相，强冲突易讨论" },
  { id: "evidence", label: "实拍/插画", desc: "大图视觉框 + 核心解读" },
  { id: "data", label: "数据柱图", desc: "大字指标 + 瑞士比例条" },
  { id: "quote", label: "留白金句", desc: "核心观点收尾 + 出处栏" },
  { id: "tech-card", label: "技术速查", desc: "流程图 + 1-2-3 运作 + 黄金法则" },
  { id: "handraw-full", label: "手绘整图", desc: "Handraw 画风直出 3:4 整页图文" },
];

export interface ChecklistItem {
  title: string;
  detail: string;
}

export interface ComparisonRow {
  left: string;
  right: string;
}

export interface DataMetricBar {
  label: string;
  valueText: string;
  percent: number; // 10..100
}

export interface EditorialCardPage {
  id: string;
  layout: EditorialLayoutId;
  /** 顶部刊头小标（如 VOL.01 · 效率观察 / PART 02） */
  kicker: string;
  /** 主标题 */
  title: string;
  /** 副标题 / 导语 */
  subtitle: string;
  /** 正文补充段落（用于金句解释或封面要点） */
  body?: string;
  /** 底部出处/收尾提示条 */
  footerNote?: string;
  /** 清单行（用于 checklist / cover 底部要点 / evidence 底部批注） */
  items?: ChecklistItem[];
  /** 双栏对比（用于 comparison） */
  leftHeading?: string;
  rightHeading?: string;
  comparisons?: ComparisonRow[];
  /** 数据指标（用于 data） */
  bigStat?: string;
  bigStatLabel?: string;
  metrics?: DataMetricBar[];
  /** 本地实拍图 / 截图 / AI 配图路径（用于 cover / evidence） */
  imagePath?: string | null;
  /** AI 配图提示词（按需生成时使用） */
  imagePrompt?: string;
  /** 技术速查卡专用：轻量流程图节点（用 -> 串联 3–5 个节点） */
  flowNodes?: string[];
  /** 技术速查卡专用：适用场景（✓） */
  prosItems?: string[];
  /** 技术速查卡专用：避免使用（×） */
  consItems?: string[];
  /** 技术速查卡专用：底部黄金法则灰底重点栏 */
  goldenRule?: string;
  /** 技术速查卡专用：底部示范 Prompt / 命令代码块 */
  promptExample?: string;
}

export interface EditorialAngleProposal {
  id: string;
  tag: string;
  coverTitle: string;
  hook: string;
  summary: string;
  recommendedTheme: EditorialThemeId;
  pageOutline: string[];
}

export interface WechatLearnedTheme {
  id: string;
  name: string;
  sourceUrl?: string;
  textColor: string;
  mutedColor: string;
  accentColor: string;
  surfaceBg: string;
  borderColor: string;
  fontSizePx: number;
  lineHeight: number;
  letterSpacingPx: number;
  learnedAt: number;
}

export interface EditorialDeck {
  id: string;
  topic: string;
  angleTitle: string;
  themeId: EditorialThemeId;
  /** 可选：从对标公众号文章中学习到的排版皮肤，覆盖公众号富文本输出的字体/配色/行距 */
  wechatCustomTheme?: WechatLearnedTheme | null;
  /** 选中的 Handraw 参考画风编号（如 FE-006 / FA-002），生图时直接把其样图作为视觉参考 */
  handrawStyleId?: string;
  /** 可选：选中的 Handraw 图型编号（170 套 SC/IG/SB/EC/IP 版式） */
  handrawLayoutId?: string;
  /** 可选：选中的 Handraw 经典单色主题（36 套 C-01..C-36） */
  handrawColorId?: string;
  issueLabel: string;
  authorMark: string;
  pages: EditorialCardPage[];
  postTitle: string;
  postBody: string;
  postTags: string[];
  updatedAt: number;
  lastExportDir?: string | null;
  lastExportedFiles?: string[];
}

export function createBlankEditorialPage(
  layout: EditorialLayoutId,
  index = 1,
): EditorialCardPage {
  const num = String(index).padStart(2, "0");
  const id = `page-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  if (layout === "cover") {
    return {
      id,
      layout,
      kicker: `ISSUE ${num} · 专题封面`,
      title: "把一件事讲透的\n杂志感图文结构",
      subtitle: "少说空话，一页只交付一个让人想收藏的判断。",
      items: [
        { title: "先给结论", detail: "3 秒看懂这篇笔记替你省了什么" },
        { title: "多用对比", detail: "普通做法 vs 高阶做法一眼分高下" },
        { title: "真图证据", detail: "放实拍或截图，比纯 AI 图可信十倍" },
      ],
      footerNote: "左滑查看完整拆解 →",
      imagePath: null,
    };
  }
  if (layout === "comparison") {
    return {
      id,
      layout,
      kicker: `PART ${num} · 关键对比`,
      title: "同样花 1 小时，为什么差距拉开了 5 倍",
      subtitle: "拉开差距的不是工具多贵，而是处理任务的顺序。",
      leftHeading: "多数人的低效做法",
      rightHeading: "高赞创作者的做法",
      comparisons: [
        { left: "想到哪写到哪，一口气吐完 800 字", right: "先定 3 个切入角，选最尖锐的 1 个展开" },
        { left: "整篇贴满文字，读者 2 秒直接划走", right: "每页只讲 1 个观点，用序号与对比控节奏" },
        { left: "纯靠 AI 堆砌风景图，满屏廉价塑料感", right: "克制版式排版 + 真实截图/照片当证据" },
      ],
      footerNote: "先换结构，再谈文笔",
    };
  }
  if (layout === "data") {
    return {
      id,
      layout,
      kicker: `PART ${num} · 数据实测`,
      title: "什么样的图文最容易被收藏",
      subtitle: "复盘 200 篇高赞知识类笔记后的信息结构分布",
      bigStat: "73%",
      bigStatLabel: "高收藏笔记在 3 秒内给出了「清单 / 对比 / 实测图」",
      metrics: [
        { label: "清晰编号清单 + 可直接照抄步骤", valueText: "42%", percent: 88 },
        { label: "前后对比 / 避坑对照表", valueText: "31%", percent: 68 },
        { label: "真实截图 / 现场实拍证据", valueText: "19%", percent: 45 },
        { label: "纯情绪抒发 / 无结构长文", valueText: "8%", percent: 18 },
      ],
      footerNote: "数据来源：自媒体高赞图文结构观察",
    };
  }
  if (layout === "evidence") {
    return {
      id,
      layout,
      kicker: `PART ${num} · 实证画面`,
      title: "一张真实截图或实拍，胜过五百字形容",
      subtitle: "点击右侧「传自己照片/截图」，自动套杂志级留白画框。",
      items: [
        { title: "视觉焦点清晰", detail: "主体占画幅 50% 以上，拒绝杂乱贴纸" },
        { title: "一句话点题", detail: "上方给判断，下方只放 2 条关键观察" },
      ],
      footerNote: "建议优先放入你自己的实拍、商品图或操作截图",
      imagePath: null,
    };
  }
  if (layout === "quote") {
    return {
      id,
      layout,
      kicker: `FINALE · 写在最后`,
      title: "「好作品不是功能堆出来的，是克制地把一个问题讲透。」",
      subtitle: "少做 10 个半吊子模板，不如打磨 1 套真正拿得出手的视觉表达。",
      body: "如果这组卡片对你有启发，可以先收藏备用；也可以在评论区写下你最想拆解的主题，下一期直接做给你看。",
      footerNote: "云章编辑部 · 原创图文笔记",
    };
  }
  if (layout === "tech-card") {
    return {
      id,
      layout,
      kicker: `模式速查 · ${num}`,
      title: "评估器-优化器闭环",
      subtitle: "生成、打分、修正，用有界循环把初稿稳进优等线。",
      flowNodes: ["输入任务", "生成器初稿", "评估器打分", "达标输出"],
      items: [
        { title: "生成初稿", detail: "先快速产出一版完整结构化草稿" },
        { title: "确定性审查", detail: "按评分标准与事实锚点输出具体扣分项" },
        { title: "有界重写", detail: "达标立刻停，未达标携反馈修改（最多 2 轮）" },
      ],
      prosItems: ["有清晰评分标准", "一次过不了的质量", "输出会因反馈显著提升"],
      consItems: ["没有可衡量标准", "简单任务一次就够", "严禁无上限空转"],
      goldenRule: "循环必须设明确的停止条件和轮次上限，按硬指标打分，别凭感觉改。",
      promptExample: "按‘清晰度/事实密度/去AI味’打分，低于 80 分列出扣分项并重写，最多 2 轮。",
      footerNote: "云章工程模式指南 · 速查单页",
    };
  }
  if (layout === "handraw-full") {
    return {
      id,
      layout,
      kicker: `PART ${num} · 手绘整图`,
      title: "手绘风整页信息图",
      subtitle: "点击右侧「按 Handraw 画风整图直出」，生成 3:4 图文一体手绘卡片。",
      items: [
        { title: "要点 1", detail: "提炼画面核心信息" },
        { title: "要点 2", detail: "手绘线条与文字一体构图" },
      ],
      footerNote: "Handraw 手绘风格直出",
      imagePath: null,
    };
  }
  return {
    id,
    layout: "checklist",
    kicker: `PART ${num} · 核心清单`,
    title: "发之前必查的 4 条版面铁律",
    subtitle: "做到这 4 条，零设计基础也能做出杂志质感",
    items: [
      { title: "一页只讲一件事", detail: "宁可拆成 6 页清爽卡片，也别把 3 个观点挤在同一张图里。" },
      { title: "字号层级必须拉开", detail: "大标题负责停住视线，小副注负责解释后果，绝不平铺直叙。" },
      { title: "克制用色，全套统一", detail: "一套笔记只用 1 种底色 + 1 种主墨色 + 1 种强调色，高级感立刻出来。" },
      { title: "正文留给细节与标签", detail: "图片只放钩子、框架和干货清单，补充故事和长解释放小红书正文里。" },
    ],
    footerNote: "建议截图保存，每次发笔记前对照一遍",
  };
}

export function createStarterEditorialDeck(): EditorialDeck {
  const now = Date.now();
  return {
    id: `deck-starter-${now}`,
    topic: "为什么你发的小红书没人看？4 个拉开质感差距的排版铁律",
    angleTitle: "避坑对照 + 杂志级版式拆解",
    themeId: "ink-classic",
    issueLabel: "VOL.01 · 创作手记",
    authorMark: "@云章编辑部",
    pages: [
      {
        ...createBlankEditorialPage("cover", 1),
        kicker: "VOL.01 · 视觉表达拆解",
        title: "为什么你的图文\n一眼像 AI 做的？",
        subtitle: "不是内容不够干货，是这 4 个版面细节正在偷偷拉低信任感。",
        items: [
          { title: "01 别堆砌廉价插图", detail: "实拍、截图与克制排版，比满屏 AI 图更有说服力" },
          { title: "02 先给对比再讲理", detail: "左右对照让读者 2 秒看清差距，收藏率翻倍" },
          { title: "03 每页只留一个重点", detail: "学会做减法，卡片才有杂志级的呼吸感" },
        ],
        footerNote: "左滑看完整 6 页避坑清单 →",
      },
      createBlankEditorialPage("comparison", 2),
      createBlankEditorialPage("checklist", 3),
      createBlankEditorialPage("data", 4),
      createBlankEditorialPage("evidence", 5),
      createBlankEditorialPage("quote", 6),
    ],
    postTitle: "别再发廉价感AI图文了！4个让收藏翻倍的排版铁律",
    postBody:
      "很多人内容其实写得很认真，但发出来总是几百浏览就没下文，问题往往不在文笔，而在第一眼的「质感」。\n\n把最近复盘高赞图文总结出来的 4 条版面原则做成了一套杂志卡片，尤其是第 2 页的对比和第 3 页的检查清单，建议发笔记前对照一遍。\n\n你平时做图文最头疼哪一步？是找选题、写开头，还是排版配图？评论区聊聊，下期我直接拿真实案例拆解。",
    postTags: ["小红书运营", "图文排版", "自媒体干货", "内容创作", "效率工具"],
    updatedAt: now,
  };
}
