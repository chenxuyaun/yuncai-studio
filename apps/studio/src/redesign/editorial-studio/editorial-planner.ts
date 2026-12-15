/**
 * 图文工坊智能编辑引擎（查证、去 AI 味、合规过滤均在幕后静默完成）。
 * 1. 自动识别内容类型：纪实/新闻/人物/故事（story-news）vs 干货/教程/测评（practical-guide），绝不把新闻事件套进「避坑清单」教程模板！
 * 2. 使用抗截断的结构化分块协议（=== PAGE N ===）+ JSON 兼容解析，避免大模型输出长 JSON 截断或引号转义失败导致回退假模板。
 * 3. proposeEditorialAngles：先给 3 个差异化切入角让用户拍板。
 * 4. generateEditorialDeckFromAngle：生成 6 页贴合主题语境的杂志卡片 + 小红书正文。
 * 5. rewriteSingleEditorialPage：局部精修单页，不碰其他页。
 */
import { chatComplete } from "../../lib/api-chat";
import { formatChannelRulesForPrompt, loadChannelRules } from "../creator-ade/channel-rules";
import {
  evaluateEditorialTitle,
  evaluateScriptQuality,
  type ScriptCriticReport,
} from "../creator-ade/script-critic";
import { BUILTIN_COMPLIANCE_RULES } from "../creator-flow/compliance-checker";
import {
  cleanLocalAiCliches,
  deslopArticleText,
  researchTopicFacts,
  type TopicResearchItem,
} from "../creator-flow/script-planner";
import {
  createBlankEditorialPage,
  type EditorialAngleProposal,
  type EditorialCardPage,
  type EditorialDeck,
  type EditorialLayoutId,
  type EditorialThemeId,
} from "./editorial-types";

export type EditorialContentKind = "story-news" | "practical-guide";
export type EditorialTrackKind = "story-news" | "practical-guide" | "tech-cheatsheet";

export interface EditorialTaskRoute {
  track: EditorialTrackKind;
  contentKind: EditorialContentKind;
  needsResearch: boolean;
  recommendedTheme: EditorialThemeId;
  stages: string[];
}

const PRACTICAL_GUIDE_RE =
  /如何|怎么|怎样|攻略|避坑|清单|技巧|方法|教程|测评|推荐|对比|选购|效率|工具|模板|干货|变现|副业|面试|简历|排版|穿搭|食谱|健身/;
const TECH_CHEATSHEET_RE =
  /智能体|agent|架构|模式|提示词链|路由器?|并行|编排器|评估器|harness|workflow|算法|框架|速查|源码|工程化|prompt|mcp|rag|llm|claude|api|系统设计|协议/i;

export function detectEditorialContentKind(topic: string, angleTag = ""): EditorialContentKind {
  const combined = `${topic} ${angleTag}`;
  return PRACTICAL_GUIDE_RE.test(combined) || TECH_CHEATSHEET_RE.test(combined)
    ? "practical-guide"
    : "story-news";
}

/**
 * 轻量任务路由器（图 02 + 图 03）：零额外 LLM 调用，在流程入口确定题材赛道与主题倾向。
 */
export function classifyEditorialTaskRoute(topic: string, angleTag = ""): EditorialTaskRoute {
  const combined = `${topic} ${angleTag}`;
  const isTech = TECH_CHEATSHEET_RE.test(combined);
  const contentKind = detectEditorialContentKind(topic, angleTag);
  const track: EditorialTrackKind = isTech ? "tech-cheatsheet" : contentKind;
  return {
    track,
    contentKind,
    needsResearch: topic.trim().length >= 4,
    recommendedTheme: isTech ? "tech-grid" : contentKind === "practical-guide" ? "indigo-porcelain" : "ink-classic",
    stages: ["route-classify", "research-facts", "draft-blocks", "deslop-160", "eval-opt-loop"],
  };
}

export function sanitizeEditorialText(raw: string): string {
  let out = cleanLocalAiCliches(String(raw ?? "").trim());
  for (const rule of BUILTIN_COMPLIANCE_RULES) {
    if (out.includes(rule.word)) {
      out = out.split(rule.word).join(rule.suggestion);
    }
  }
  return out;
}

function extractJsonBlock(raw: string): string | null {
  const cleaned = raw.replace(/```json\s*/gi, "").replace(/```/g, "").trim();
  const firstObj = cleaned.indexOf("{");
  const firstArr = cleaned.indexOf("[");
  const start =
    firstObj >= 0 && firstArr >= 0 ? Math.min(firstObj, firstArr) : Math.max(firstObj, firstArr);
  if (start < 0) return null;
  const openCh = cleaned[start];
  const closeCh = openCh === "[" ? "]" : "}";
  const end = cleaned.lastIndexOf(closeCh);
  if (end <= start) return null;
  return cleaned.slice(start, end + 1);
}

export function buildFallbackAngles(topic: string): EditorialAngleProposal[] {
  const clean = topic.trim() || "城市与生活观察";
  const short = clean.slice(0, 14);
  const kind = detectEditorialContentKind(clean);

  if (kind === "story-news") {
    return [
      {
        id: "angle-scene",
        tag: "现场纪实 · 细节还原",
        coverTitle: `${short}\n镜头背后的真实一幕`,
        hook: "跳过二手情绪转述，用时间线、现场细节与人物故事把这件事完整讲清。",
        summary: "适合热点纪实与人物报道：大幅场景画面 + 真实时间线 + 克制收尾。",
        recommendedTheme: "indigo-porcelain",
        pageOutline: ["专题封面", "现场还原", "事件脉络", "人物背景", "多方回声", "尾声金句"],
      },
      {
        id: "angle-depth",
        tag: "深度观察 · 时代切面",
        coverTitle: `${short}：\n为什么牵动这么多人的心`,
        hook: "从一条具体新闻跳高一层，看清楚它折射出的现实处境与共鸣。",
        summary: "适合深度观点类账号：既有事实支撑，又有克制的社会观察。",
        recommendedTheme: "ink-classic",
        pageOutline: ["专题封面", "核心现场", "关键背景", "现实对照", "真实细节", "深度收尾"],
      },
      {
        id: "angle-human",
        tag: "人物微光 · 温暖叙事",
        coverTitle: `记住这个名字与瞬间：\n${short}`,
        hook: "把宏大新闻拉回到具体的人，用平静克制的笔触记录值得记住的瞬间。",
        summary: "适合杂志感人文叙事：画面留白多、情感真挚、不煽情。",
        recommendedTheme: "kraft-paper",
        pageOutline: ["人物封面", "那一刻的画面", "他/她的日常", "被看见的瞬间", "社区与记忆", "纪念尾声"],
      },
    ];
  }

  return [
    {
      id: "angle-checklist",
      tag: "高收藏 · 实操清单",
      coverTitle: `关于「${short}」\n直接能照抄的 4 条标准`,
      hook: "把复杂选择拆成 4 个清晰判断项，不讲空话直接给抓手。",
      summary: "适合干货收藏型笔记：封面抛痛点 → 误区对比 → 4 步清单 → 数据观察 → 金句收尾。",
      recommendedTheme: "ink-classic",
      pageOutline: ["杂志封面", "误区对比", "4 条实操清单", "权重数据", "实证案例", "总结金句"],
    },
    {
      id: "angle-contrast",
      tag: "强讨论 · 反常识对比",
      coverTitle: `都在做「${short}」\n为什么效果差这么多`,
      hook: "先摆出最常见的低效做法，再给一套经过验证的替代方案。",
      summary: "适合观点讨论型笔记：强对比开场，引发评论区交流。",
      recommendedTheme: "swiss-ikb",
      pageOutline: ["强对比封面", "旧做法 vs 新做法", "关键动作", "效果占比", "真实案例", "观点收尾"],
    },
    {
      id: "angle-story",
      tag: "实测复盘 · 真实经验",
      coverTitle: `${short}：\n亲测 30 天后的真实结论`,
      hook: "克制分享真实踩坑与有效细节，用一手体验赢取信任。",
      summary: "适合测评与经验分享类账号：杂志纸墨质感，像朋友坦诚交流。",
      recommendedTheme: "forest-ink",
      pageOutline: ["杂志封面", "前后变化", "核心体验", "耗时与产出", "实拍细节", "写给读者"],
    },
  ];
}

export interface EditorialFactGroundingReport {
  hasSources: boolean;
  verifiedClaims: string[];
  ungroundedClaims: string[];
  note: string;
}

export function buildParallelResearchQueries(
  topic: string,
  track: EditorialTrackKind,
): string[] {
  const base = topic.split(/\r?\n/)[0]?.trim() || topic.trim();
  if (!base) return [];
  if (base.length < 6) return [base];
  const suffix =
    track === "tech-cheatsheet"
      ? "架构模式 最佳实践 案例"
      : track === "story-news"
        ? "时间线 最新进展 数据"
        : "实测对比 常见误区";
  return [base, `${base} ${suffix}`.slice(0, 72)];
}

export function compactResearchItems(
  items: TopicResearchItem[],
  maxItems = 8,
  maxTotalChars = 1600,
): { items: TopicResearchItem[]; factSummary: string } {
  const seen = new Set<string>();
  const deduped: TopicResearchItem[] = [];
  for (const item of items) {
    const title = item.title.trim();
    const key = (item.url?.trim() || title.toLowerCase().replace(/\s+/g, "")).slice(0, 80);
    if (!title || seen.has(key)) continue;
    seen.add(key);
    deduped.push({
      ...item,
      title: title.slice(0, 100),
      snippet: item.snippet.trim().slice(0, 180),
    });
    if (deduped.length >= maxItems) break;
  }
  const lines: string[] = [];
  let usedChars = 0;
  for (let i = 0; i < deduped.length; i += 1) {
    const it = deduped[i];
    const line = `${i + 1}. ${it.title}${it.snippet ? `：${it.snippet}` : ""}`;
    if (usedChars + line.length > maxTotalChars && lines.length > 0) break;
    lines.push(line);
    usedChars += line.length + 1;
  }
  return { items: deduped, factSummary: lines.join("\n") };
}

/**
 * 图 05 编排器-Workers 查证汇总：并发运行多视角子查询 Worker，去重并裁剪冗余片段，
 * 只向主文案规划器交付高信号紧凑摘要，防止检索原文污染主上下文。
 */
export async function runParallelResearchWorkers(topic: string): Promise<{
  items: TopicResearchItem[];
  factSummary: string;
  source: string;
  workerQueries: string[];
}> {
  const route = classifyEditorialTaskRoute(topic);
  const queries = buildParallelResearchQueries(topic, route.track);
  if (queries.length === 0) {
    return { items: [], factSummary: "", source: "none", workerQueries: [] };
  }
  const packets = await Promise.all(
    queries.map((q) =>
      researchTopicFacts(q).catch(() => ({
        query: q,
        source: "none",
        items: [] as TopicResearchItem[],
        summaryText: "",
      })),
    ),
  );
  const combined = packets.flatMap((p) => p.items);
  const { items, factSummary } = compactResearchItems(combined);
  const sources = [...new Set(packets.map((p) => p.source).filter((s) => s && s !== "none" && s !== "offline"))];
  return {
    items,
    factSummary,
    source: sources.join(" + ") || packets[0]?.source || "none",
    workerQueries: queries,
  };
}

export async function runEditorialTopicResearch(topic: string): Promise<{
  items: TopicResearchItem[];
  factSummary: string;
  source: string;
}> {
  const res = await runParallelResearchWorkers(topic);
  return {
    items: res.items,
    factSummary: res.factSummary,
    source: res.source,
  };
}

/**
 * 确定性事实锚点核验：检查生成卡片和正文中出现的具体百分比/大额数字/日期是否落在实时查证资料或用户素材中，
 * 防止未经核实的具体数据流向成稿。
 */
export function verifyDeckFactGrounding(
  deck: EditorialDeck,
  factSummary: string,
  extraContext = "",
): EditorialFactGroundingReport {
  const sourceCorpus = `${deck.topic}\n${factSummary || ""}\n${extraContext || ""}`;
  const hasSources = (factSummary || "").trim().length > 0 || extraContext.trim().length > 0;
  const draftTexts: string[] = [
    deck.postTitle,
    deck.postBody,
    ...deck.pages.flatMap((p) => [
      p.title,
      p.subtitle,
      p.body || "",
      ...(p.layout !== "comparison" && p.layout !== "data" && p.layout !== "quote"
        ? (p.items ?? []).flatMap((it) => [it.title, it.detail])
        : []),
      ...(p.layout === "comparison"
        ? (p.comparisons ?? []).flatMap((c) => [c.left, c.right])
        : []),
      ...(p.layout === "data"
        ? [
            p.bigStat || "",
            p.bigStatLabel || "",
            ...(p.metrics ?? []).flatMap((m) => [m.label, m.valueText]),
          ]
        : []),
      ...(p.layout === "tech-card"
        ? [
            ...(p.flowNodes ?? []),
            ...(p.prosItems ?? []),
            ...(p.consItems ?? []),
            p.goldenRule || "",
            p.promptExample || "",
          ]
        : []),
    ]),
  ];
  const fullDraft = draftTexts.join("\n");
  const matches =
    fullDraft.match(/\d{4}年|\d+(?:\.\d+)?(?:%|％|万|亿|元|℃|度|分钟|小时|天|人|家|例|次)/g) ?? [];
  const uniqueTokens = [...new Set(matches)].filter(
    (tok) => !/^(1天|3天|30天|4页|6页|0\d|24小时)$/.test(tok),
  );
  const verifiedClaims: string[] = [];
  const ungroundedClaims: string[] = [];
  for (const tok of uniqueTokens) {
    const coreNum = tok.replace(/[年%％万元亿℃度分钟小时天人家例次]+$/, "");
    if (sourceCorpus.includes(tok) || (coreNum.length >= 2 && sourceCorpus.includes(coreNum))) {
      verifiedClaims.push(tok);
    } else {
      ungroundedClaims.push(tok);
    }
  }
  const note = !hasSources
    ? ungroundedClaims.length > 0
      ? `暂无联网/补充信源，成稿中出现 ${ungroundedClaims.length} 处具体数值（${ungroundedClaims.slice(0, 3).join("、")}），请发版前人工核实。`
      : "未查到实时参考来源（离线/通用主题），正文未出现具体数值断言。"
    : ungroundedClaims.length === 0
      ? `核验通过：文内 ${verifiedClaims.length} 处关键数字均与查证资料或输入素材一致。`
      : `提醒：${ungroundedClaims.slice(0, 4).join("、")} 未在本次检索摘要中直接出现，建议点左侧信源对照或改写保守表达。`;

  return { hasSources, verifiedClaims, ungroundedClaims, note };
}

export async function proposeEditorialAngles(
  topic: string,
  extraContext?: string,
  options?: { opsContext?: string; useChannelRules?: boolean },
): Promise<{ angles: EditorialAngleProposal[]; factSummary: string; researchItems: TopicResearchItem[] }> {
  const cleanTopic = topic.trim();
  const kind = detectEditorialContentKind(cleanTopic);
  const research = await runEditorialTopicResearch(cleanTopic);
  const channelRulesBlock =
    options?.useChannelRules === false ? "" : formatChannelRulesForPrompt(loadChannelRules());

  const sys = [
    "你是《纽约客》/《单读》/ 顶刊级小红书视觉主编，擅长把新闻事件写成有温度的杂志专题，或把干货做成高审美信息图。",
    kind === "story-news"
      ? "【当前主题属于新闻/纪实/人物/社会事件】：严禁套用「避坑清单」「实操步骤」「教程攻略」话术！请给出 3 个有新闻深度、人文温度或现场还原感的杂志专题切入角。"
      : "【当前主题属于干货/方法/测评】：请给出 3 个差异化的实用切入角（实操清单 / 反常识对比 / 真实复盘）。",
    "任务：只输出严格 JSON 数组（3 个元素），不要解释文字。",
    "每个元素字段：",
    '{"id":"a1","tag":"4-8字定位标签","coverTitle":"封面大标题(10-18字,可用\\n换行)","hook":"1句核心看点","summary":"1句说明角度特色","recommendedTheme":"ink-classic|indigo-porcelain|forest-ink|kraft-paper|midnight-ink|swiss-ikb|swiss-lemon|swiss-orange|tech-grid","pageOutline":["页1","页2","页3","页4","页5","页6"]}',
    "严禁出现：的背后是、情绪出口、建议收藏、家人们、绝绝子、全网第一、稳赚。",
  ].join("\n");

  const user = [
    `主题：${cleanTopic}`,
    extraContext?.trim() ? `补充素材：\n${extraContext.trim().slice(0, 800)}` : "",
    research.factSummary ? `已核实的实时参考资料：\n${research.factSummary}` : "",
    channelRulesBlock,
    options?.opsContext?.trim() || "",
    "请直接输出 3 个差异化切入角的 JSON 数组：",
  ]
    .filter(Boolean)
    .join("\n\n");

  try {
    const reply = await chatComplete(user, sys, { tier: "strong", temperature: 0.4 });
    const jsonStr = reply?.text ? extractJsonBlock(reply.text) : null;
    if (jsonStr) {
      const parsed = JSON.parse(jsonStr);
      if (Array.isArray(parsed) && parsed.length >= 2) {
        const normalized: EditorialAngleProposal[] = parsed.slice(0, 3).map((item, idx) => ({
          id: String(item.id || `angle-${idx + 1}`),
          tag: sanitizeEditorialText(item.tag || `角度 ${idx + 1}`),
          coverTitle: sanitizeEditorialText(item.coverTitle || cleanTopic),
          hook: sanitizeEditorialText(item.hook || ""),
          summary: sanitizeEditorialText(item.summary || ""),
          recommendedTheme: (item.recommendedTheme || "ink-classic") as EditorialThemeId,
          pageOutline: Array.isArray(item.pageOutline)
            ? item.pageOutline.map((x: unknown) => sanitizeEditorialText(String(x))).slice(0, 6)
            : ["专题封面", "现场还原", "关键脉络", "核心一幕", "深层观察", "尾声金句"],
        }));
        return {
          angles: normalized,
          factSummary: research.factSummary,
          researchItems: research.items,
        };
      }
    }
  } catch {
    // fallback deterministically
  }

  return {
    angles: buildFallbackAngles(cleanTopic),
    factSummary: research.factSummary,
    researchItems: research.items,
  };
}

/**
 * 抗截断的结构化分块解析器（解析 === PAGE N === / === POST === 块，彻底避免长 JSON 截断或引号转义崩溃）。
 */
export function parseStructuredEditorialBlocks(
  rawText: string,
  meta: { topic: string; angle: EditorialAngleProposal },
): EditorialDeck | null {
  const text = rawText.replace(/\r\n/g, "\n").trim();
  if (!text) return null;

  const pageMatches = [...text.matchAll(/===\s*PAGE\s*(\d+)\s*===/gi)];
  if (pageMatches.length < 3) return null;

  const postIdx = text.search(/===\s*POST\s*===/i);
  const pagesRegion = postIdx > 0 ? text.slice(0, postIdx) : text;
  const postRegion = postIdx > 0 ? text.slice(postIdx) : "";

  const rawChunks = pagesRegion
    .split(/===\s*PAGE\s*\d+\s*===/i)
    .map((c) => c.trim())
    .filter(Boolean);

  const validLayouts: EditorialLayoutId[] = [
    "cover",
    "checklist",
    "comparison",
    "evidence",
    "data",
    "quote",
    "tech-card",
  ];
  const now = Date.now();
  const pages: EditorialCardPage[] = [];

  for (let i = 0; i < rawChunks.length && i < 8; i += 1) {
    const lines = rawChunks[i].split("\n").map((l) => l.trim()).filter(Boolean);
    const fields: Record<string, string> = {};
    const points: string[] = [];
    const pairs: Array<{ left: string; right: string }> = [];
    const metrics: Array<{ label: string; valueText: string; percent: number }> = [];

    for (const line of lines) {
      const m = line.match(
        /^(LAYOUT|KICKER|TITLE|SUBTITLE|BODY|SCENE|FOOTER|LEFT|RIGHT|STAT|STAT_LABEL|FLOW|PROS|CONS|RULE|PROMPT)\s*[:：]\s*(.*)$/i,
      );
      if (m) {
        fields[m[1].toUpperCase()] = m[2].trim();
        continue;
      }
      if (/^[-*•]\s+/.test(line)) {
        const cleanItem = line.replace(/^[-*•]\s+/, "").trim();
        if (cleanItem.includes("||")) {
          const [l, r] = cleanItem.split("||").map((s) => sanitizeEditorialText(s));
          if (l && r) pairs.push({ left: l, right: r });
        } else if (cleanItem.includes("%%")) {
          const [label, val, pct] = cleanItem.split("%%").map((s) => s.trim());
          if (label) {
            metrics.push({
              label: sanitizeEditorialText(label),
              valueText: sanitizeEditorialText(val || ""),
              percent: Math.max(12, Math.min(100, Number(pct) || 60)),
            });
          }
        } else if (cleanItem) {
          points.push(cleanItem);
        }
      }
    }

    const rawLayout = (fields.LAYOUT || "").toLowerCase() as EditorialLayoutId;
    const layout: EditorialLayoutId = validLayouts.includes(rawLayout)
      ? rawLayout
      : i === 0
        ? "cover"
        : i === rawChunks.length - 1
          ? "quote"
          : "evidence";

    const title = sanitizeEditorialText((fields.TITLE || "").replace(/\\n/g, "\n"));
    if (!title) continue;

    const items = points.slice(0, 4).map((p, idx) => {
      const sep = p.match(/^(.{2,16})[：:|｜]\s*(.+)$/);
      if (sep) {
        return { title: sanitizeEditorialText(sep[1]), detail: sanitizeEditorialText(sep[2]) };
      }
      return { title: `要点 0${idx + 1}`, detail: sanitizeEditorialText(p) };
    });

    const page: EditorialCardPage = {
      id: `page-${now}-${i + 1}`,
      layout,
      kicker: sanitizeEditorialText(fields.KICKER || (i === 0 ? `VOL.01 · ${meta.angle.tag}` : `PART 0${i + 1}`)),
      title,
      subtitle: sanitizeEditorialText(fields.SUBTITLE || ""),
      body: fields.BODY ? sanitizeEditorialText(fields.BODY) : undefined,
      footerNote: fields.FOOTER ? sanitizeEditorialText(fields.FOOTER) : undefined,
      imagePrompt: fields.SCENE ? fields.SCENE.trim() : undefined,
      imagePath: null,
    };

    if (layout === "tech-card") {
      page.flowNodes = (fields.FLOW || "")
        .split(/->|→|>|｜|\|/)
        .map((s) => sanitizeEditorialText(s))
        .filter(Boolean)
        .slice(0, 5);
      page.prosItems = (fields.PROS || "")
        .split(/[|｜、;；]/)
        .map((s) => sanitizeEditorialText(s))
        .filter(Boolean)
        .slice(0, 3);
      page.consItems = (fields.CONS || "")
        .split(/[|｜、;；]/)
        .map((s) => sanitizeEditorialText(s))
        .filter(Boolean)
        .slice(0, 3);
      if (fields.RULE) page.goldenRule = sanitizeEditorialText(fields.RULE);
      if (fields.PROMPT) page.promptExample = sanitizeEditorialText(fields.PROMPT);
      if (items.length > 0) page.items = items.slice(0, 3);
    } else if (layout === "comparison" && pairs.length > 0) {
      page.leftHeading = sanitizeEditorialText(fields.LEFT || "常见视角");
      page.rightHeading = sanitizeEditorialText(fields.RIGHT || "现场事实");
      page.comparisons = pairs.slice(0, 4);
    } else if (layout === "data" && metrics.length > 0) {
      page.bigStat = sanitizeEditorialText(fields.STAT || metrics[0].valueText || "");
      page.bigStatLabel = sanitizeEditorialText(fields.STAT_LABEL || page.subtitle);
      page.metrics = metrics.slice(0, 4);
    } else if (items.length > 0 && layout !== "quote") {
      // 封面只保留简短导语，除非明确给了 2-3 条摘要
      page.items = layout === "cover" ? items.slice(0, 3) : items.slice(0, 4);
    }

    pages.push(page);
  }

  if (pages.length < 3) return null;

  let postTitle = sanitizeEditorialText(meta.angle.coverTitle.replace(/\n/g, "，")).slice(0, 20);
  let postBody = "";
  let postTags: string[] = [];
  if (postRegion) {
    const titleM = postRegion.match(/POST_TITLE\s*[:：]\s*(.+)/i);
    if (titleM) postTitle = sanitizeEditorialText(titleM[1]).slice(0, 22);
    const tagsM = postRegion.match(/POST_TAGS\s*[:：]\s*(.+)/i);
    if (tagsM) {
      postTags = tagsM[1]
        .split(/[\s,，、#]+/)
        .map((t) => sanitizeEditorialText(t))
        .filter(Boolean)
        .slice(0, 8);
    }
    const bodyM = postRegion.match(/POST_BODY\s*[:：]\s*([\s\S]*?)(?=POST_TAGS\s*[:：]|$)/i);
    if (bodyM) postBody = sanitizeEditorialText(bodyM[1]);
  }
  if (!postBody) {
    postBody = pages
      .slice(0, 4)
      .map((p) => `${p.title.replace(/\n/g, " ")}。${p.subtitle}`)
      .join("\n\n");
  }
  if (postTags.length === 0) {
    postTags = ["深度观察", "杂志图文", "真实记录"];
  }

  return {
    id: `deck-${now}`,
    topic: meta.topic,
    angleTitle: meta.angle.tag,
    themeId: meta.angle.recommendedTheme || "ink-classic",
    issueLabel: `VOL.01 · ${meta.angle.tag.split("·")[0]?.trim() || "专题观察"}`,
    authorMark: "@云章编辑部",
    pages,
    postTitle,
    postBody,
    postTags,
    updatedAt: now,
  };
}

/**
 * 离线/模型不可用时的诚实兜底：严格使用真实查证资料与选题本身，绝不编造「先避坑 / 照着做的4条标准 / 堆满功能」等假教程内容！
 */
function buildFactGroundedFallbackDeck(
  topic: string,
  angle: EditorialAngleProposal,
  factSummary: string,
): EditorialDeck {
  const now = Date.now();
  const cleanTopic = topic.trim() || angle.coverTitle.replace(/\n/g, "");
  const factLines = factSummary
    .split("\n")
    .map((l) => l.replace(/^\[\d+\]\s*/, "").replace(/^\d+\.\s*/, "").trim())
    .filter((l) => l.length >= 8);
  const f1 = factLines[0] || `关于「${cleanTopic}」的最新一手现场报道与核心事实。`;
  const f2 = factLines[1] || `事件发生的时间、地点与关键人物细节，正在引发广泛共鸣。`;
  const f3 = factLines[2] || `来自各方现场与公开记录的回应，让更多细节浮出水面。`;
  const f4 = factLines[3] || `剥离情绪转述，把视线放回事件本身与真实语境。`;

  const pages: EditorialCardPage[] = [
    {
      ...createBlankEditorialPage("cover", 1),
      kicker: `VOL.01 · ${angle.tag}`,
      title: angle.coverTitle,
      subtitle: angle.hook || f1.slice(0, 56),
      items: undefined,
      footerNote: "左滑查看完整专题 →",
      imagePrompt: `杂志专题摄影与手绘叙事封面：${cleanTopic}，${angle.hook || ""}，电影级光影与留白构图`,
    },
    {
      ...createBlankEditorialPage("evidence", 2),
      kicker: "PART 02 · 现场事实",
      title: "发生了什么：核心经过还原",
      subtitle: f1.slice(0, 66),
      items: [
        { title: "关键事实", detail: f1.slice(0, 60) },
        { title: "补充脉络", detail: f2.slice(0, 60) },
      ],
      footerNote: "基于公开报道梳理",
      imagePrompt: `纪实叙事插画：${cleanTopic} 的核心现场氛围与标志性建筑/环境，克制庄重`,
    },
    {
      ...createBlankEditorialPage("checklist", 3),
      kicker: "PART 03 · 关键脉络",
      title: "读懂这件事的 3 个真实细节",
      subtitle: "回到一手公开信息，理清来龙去脉",
      items: [
        { title: "事件起点", detail: f1.slice(0, 68) },
        { title: "人物与现场", detail: f2.slice(0, 68) },
        { title: "社会回声", detail: f3.slice(0, 68) },
      ],
      footerNote: "事实梳理 · 供参考",
      imagePrompt: `编辑部手绘叙事插画：围绕「${cleanTopic}」展开的真实生活细节与群像剪影`,
    },
    {
      ...createBlankEditorialPage("evidence", 4),
      kicker: "PART 04 · 深层折射",
      title: "为什么这一幕让这么多人动容",
      subtitle: f3.slice(0, 66),
      items: [
        { title: "现场温度", detail: f3.slice(0, 60) },
        { title: "长久记忆", detail: f4.slice(0, 60) },
      ],
      footerNote: "公共记忆与现实观察",
      imagePrompt: `富有情绪张力与光影留白的杂志插画：${cleanTopic}，纪念与凝望的静谧瞬间`,
    },
    {
      ...createBlankEditorialPage("quote", 5),
      kicker: "FINALE · 写在最后",
      title: `「${(angle.hook || cleanTopic).slice(0, 28)}」`,
      subtitle: f4.slice(0, 64),
      body: `关于「${cleanTopic}」，你最触动的一点是什么？欢迎在评论区理性交流。`,
      footerNote: "云章编辑部 · 原创专题",
      imagePrompt: `极简克制的尾声意象插画：${cleanTopic}，静谧留白，温暖微光`,
    },
  ];

  return {
    id: `deck-${now}`,
    topic: cleanTopic,
    angleTitle: angle.tag,
    themeId: angle.recommendedTheme || "ink-classic",
    issueLabel: `VOL.01 · ${angle.tag.split("·")[0]?.trim() || "专题观察"}`,
    authorMark: "@云章编辑部",
    pages,
    postTitle: sanitizeEditorialText(angle.coverTitle.replace(/\n/g, "，")).slice(0, 20),
    postBody: sanitizeEditorialText(`${f1}\n\n${f2}\n\n${f3}`),
    postTags: ["专题记录", "深度观察", "真实故事"],
    updatedAt: now,
  };
}

export async function generateEditorialDeckFromAngle(input: {
  topic: string;
  angle: EditorialAngleProposal;
  extraContext?: string;
  factSummary?: string;
  opsContext?: string;
  useChannelRules?: boolean;
  autoDeslop?: boolean;
  autoOptimize?: boolean;
  researchItems?: TopicResearchItem[];
}): Promise<{
  deck: EditorialDeck;
  usedFallback: boolean;
  deslopEngine: "ronghua-160" | "llm-deslop" | "local";
  route: EditorialTaskRoute;
  qualityLoop: DeckQualityOptimizationResult;
}> {
  const cleanTopic = input.topic.trim();
  const route = classifyEditorialTaskRoute(cleanTopic, input.angle.tag);
  const kind = route.contentKind;
  const channelRulesBlock =
    input.useChannelRules === false ? "" : formatChannelRulesForPrompt(loadChannelRules());

  const layoutGuide =
    route.track === "tech-cheatsheet"
      ? [
          "【内容定位：极简技术速查卡 / 架构模式 / 系统指南】",
          "请用 6 页《技术速查单页》(LAYOUT: tech-card) 或封面 + 速查单页推进，打造像素级高收藏架构笔记：",
          "- PAGE 1 (LAYOUT: cover)：总纲封面大标题 + 1 句直击架构本质的导语 + SCENE（或写 3 个核心维度要点）。",
          "- PAGE 2 至 PAGE 5 (LAYOUT: tech-card)：每个核心模式/模块独立占 1 页（例如 02 单一智能体、03 路由、04 并行、05 评估器闭环），每页严格带上：",
          "  FLOW: 节点1 -> 节点2 -> 节点3（3–4 个简短框节点）",
          "  1–3 条 `- 步骤名：一句话动作`（作为如何运作）",
          "  PROS: 适用条件1 | 适用条件2 | 适用条件3",
          "  CONS: 避坑条件1 | 避坑条件2 | 避坑条件3",
          "  RULE: 一句硬核黄金法则",
          "  PROMPT: 一段可直接抄走的极简 Prompt 示例",
          "- PAGE 6 (LAYOUT: quote)：全系列选型金句与总结收尾。",
        ].join("\n")
      : kind === "story-news"
      ? [
          "【内容定位：新闻事件 / 人物纪实 / 杂志特稿】",
          "⚠️ 严禁写成教程、攻略、避坑指南、产品方法论！严禁出现「先避坑」「4条标准」「第一步锁定最小目标」「小步复盘迭代」「常见误区 vs 高阶做法」等教程腔！",
          "请用 6 页杂志特稿叙事推进：",
          "- PAGE 1 (LAYOUT: cover)：震撼封面大标题 + 1句核心事实副标（不要塞清单！）+ 电影感主画面 SCENE。",
          "- PAGE 2 (LAYOUT: evidence)：现场还原（具体时间、地点、发生了什么），写 2 条简短事实注记 + 现场画面 SCENE。",
          "- PAGE 3 (LAYOUT: checklist)：人物与背景（写 3 条真实人物/事件脉络，不是操作步骤！）+ 人物场景 SCENE。",
          "- PAGE 4 (LAYOUT: evidence)：关键一幕 / 各方回应（真实声音与现场细节）+ 核心画面 SCENE。",
          "- PAGE 5 (LAYOUT: comparison)：视角对照（如 LEFT: 舆论表象 / RIGHT: 现实处境，写 2-3 组有深度的现实对照）+ 画面 SCENE。",
          "- PAGE 6 (LAYOUT: quote)：克制、有温度、有余韵的杂志尾声金句 + 1段收尾寄语 + 留白意象 SCENE。",
        ].join("\n")
      : [
          "【内容定位：干货方法 / 测评对比 / 实用指南】",
          "请用 6 页高收藏小红书杂志信息图推进：",
          "- PAGE 1 (LAYOUT: cover)：抓人封面大标题 + 1句价值副标 + 主画面 SCENE。",
          "- PAGE 2 (LAYOUT: comparison)：核心对比（LEFT: 常见误区 / RIGHT: 正确做法，3 组具体对比，用 `左内容 || 右内容` 格式）。",
          "- PAGE 3 (LAYOUT: checklist)：可落地清单（3-4 条，每条用 `小标题：具体动作与结果` 格式）。",
          "- PAGE 4 (LAYOUT: data)：关键指标权重（STAT + STAT_LABEL + 3-4 条 `名称 %% 数值 %% 百分比数字`）。",
          "- PAGE 5 (LAYOUT: evidence)：真实案例/实测细节（2 条观察注记 + 实景画面 SCENE）。",
          "- PAGE 6 (LAYOUT: quote)：克制金句总结 + 互动提问收尾。",
        ].join("\n");

  const sys = [
    "你是《纽约客》与顶刊小红书视觉主编。请严格按下面的分块标记输出 6 页图文与配套正文，**不要输出 JSON，不要加 Markdown 代码块**，严格使用标记行：",
    layoutGuide,
    "",
    "【严格输出格式模板】：",
    "=== PAGE 1 ===",
    "LAYOUT: cover",
    "KICKER: VOL.01 · 简短栏目名",
    "TITLE: 封面主标题(10-18字，可用\\n换行)",
    "SUBTITLE: 一句直击核心的导语(15-32字)",
    "SCENE: 用中文写清这一页最适合画的具象手绘插画场景（人物、地点、光影、氛围，纯画面描述，绝不含文字排版指令）",
    "FOOTER: 左滑查看完整专题 →",
    "",
    "=== PAGE 2 ===",
    "LAYOUT: evidence",
    "KICKER: PART 02 · 小节名",
    "TITLE: 本页大标题(10-18字)",
    "SUBTITLE: 本页核心事实或观点(18-36字)",
    "SCENE: 这一页的具象插画场景描述",
    "- 小标题1：简短具体事实(16-32字)",
    "- 小标题2：简短具体事实(16-32字)",
    "FOOTER: 简短注脚",
    "",
    "（依次输出 PAGE 3 至 PAGE 6；若是 comparison 页用 LEFT: / RIGHT: 加 `- 左 || 右`；若是 data 页用 STAT: / STAT_LABEL: 加 `- 项 %% 数值 %% 百分比`；若是 quote 页加 BODY: 收尾寄语）",
    "",
    "=== POST ===",
    "POST_TITLE: 小红书标题(不超过20字)",
    "POST_BODY: 120-220字自然人话小红书正文（分段）",
    "POST_TAGS: 标签1 标签2 标签3 标签4 标签5",
    "",
    "硬性写作纪律：",
    "1. 只使用下面【实时查证资料】中的真实时间、地点、人物与细节，绝不编造假新闻数字。",
    "2. 每页文字必须精炼有呼吸感，拒绝作文堆砌与 AI 套话（严禁：的背后是 / 情绪出口 / 值得注意的是 / 赋能 / 闭环 / 建议收藏 / 家人们 / 绝绝子）。",
  ].join("\n");

  const user = [
    `主题：${cleanTopic}`,
    `选定切入角：${input.angle.tag} — ${input.angle.coverTitle.replace(/\n/g, " ")}（${input.angle.hook}）`,
    input.extraContext?.trim() ? `补充素材：\n${input.extraContext.trim().slice(0, 1200)}` : "",
    input.factSummary?.trim() ? `【实时查证资料（请严格基于这些事实撰写）】：\n${input.factSummary.trim()}` : "",
    channelRulesBlock,
    input.opsContext?.trim() || "",
    "请严格按 === PAGE 1 === 至 === POST === 格式直接输出：",
  ]
    .filter(Boolean)
    .join("\n\n");

  try {
    const reply = await chatComplete(user, sys, { tier: "strong", temperature: 0.4 });
    const raw = reply?.text?.trim() ?? "";
    if (raw) {
      const parsedBlocks = parseStructuredEditorialBlocks(raw, {
        topic: cleanTopic,
        angle: input.angle,
      });
      if (parsedBlocks) {
        let draftDeck = parsedBlocks;
        let deslopEngine: "ronghua-160" | "llm-deslop" | "local" = "local";
        if (input.autoDeslop !== false && parsedBlocks.postBody.trim().length >= 30) {
          const deslopped = await deslopArticleText(parsedBlocks.postBody).catch(() => ({
            text: sanitizeEditorialText(parsedBlocks.postBody),
            engine: "local" as const,
          }));
          deslopEngine = deslopped.engine;
          draftDeck = {
            ...parsedBlocks,
            postBody: sanitizeEditorialText(deslopped.text),
          };
        }
        const qualityLoop =
          input.autoOptimize === false
            ? await runDeckQualityOptimizerLoop(draftDeck, {
                factSummary: input.factSummary,
                extraContext: input.extraContext,
                researchItems: input.researchItems,
                maxRounds: 0,
              })
            : await runDeckQualityOptimizerLoop(draftDeck, {
                factSummary: input.factSummary,
                extraContext: input.extraContext,
                researchItems: input.researchItems,
                maxRounds: 2,
              });
        return {
          deck: qualityLoop.deck,
          usedFallback: false,
          deslopEngine,
          route,
          qualityLoop,
        };
      }
    }
  } catch {
    // fall through to fact-grounded fallback
  }

  const fallbackDeck = buildFactGroundedFallbackDeck(cleanTopic, input.angle, input.factSummary || "");
  const fallbackAudit = await runDeckQualityOptimizerLoop(fallbackDeck, {
    factSummary: input.factSummary,
    extraContext: input.extraContext,
    researchItems: input.researchItems,
    maxRounds: 0,
  });
  return {
    deck: fallbackDeck,
    usedFallback: true,
    deslopEngine: "local",
    route,
    qualityLoop: fallbackAudit,
  };
}

export interface DeckQualityOptimizationResult {
  deck: EditorialDeck;
  initialScore: number;
  finalScore: number;
  roundsRun: number;
  improved: boolean;
  unresolvedIssues: string[];
  initialReport: ScriptCriticReport;
  finalReport: ScriptCriticReport;
  grounding: EditorialFactGroundingReport;
}

function auditEditorialDeckDraft(
  deck: EditorialDeck,
  opts: {
    factSummary?: string;
    extraContext?: string;
    researchItems?: TopicResearchItem[];
    extraForbiddenWords: string[];
    minScore: number;
  },
) {
  const report = evaluateScriptQuality({
    article: [deck.postTitle, deck.postBody].filter(Boolean).join("\n"),
    researchFacts: opts.researchItems,
    extraForbiddenWords: opts.extraForbiddenWords,
  });
  const grounding = verifyDeckFactGrounding(deck, opts.factSummary || "", opts.extraContext || "");
  const issues: string[] = [];
  if (report.overallScore < opts.minScore) {
    issues.push(`当前总分 ${report.overallScore}/100（目标 ≥${opts.minScore}）`);
    for (const s of report.suggestions.slice(0, 3)) issues.push(s);
  }
  if (grounding.ungroundedClaims.length > 0) {
    issues.push(
      `存在未经查证核实的具体数值（${grounding.ungroundedClaims.slice(0, 4).join("、")}），请改为查证资料中的真实事实或保守表述，绝不编造数字。`,
    );
  }
  if (report.flaggedWords.length > 0) {
    issues.push(`残余敏感词/AI套话：${report.flaggedWords.slice(0, 5).join("、")}，请彻底移除。`);
  }
  const titleAudit = evaluateEditorialTitle(deck.postTitle || "");
  if (!titleAudit.passed) {
    for (const ti of titleAudit.issues.slice(0, 2)) {
      issues.push(ti);
    }
  }
  return { report, grounding, issues };
}

/**
 * 图 06 评估器-优化器有界闭环：
 * 以确定性四维体检 + 事实锚点核验充当 Evaluator，未过阈值则携具体扣分项调模型修正（最多 maxRounds 轮）。
 */
export async function runDeckQualityOptimizerLoop(
  deck: EditorialDeck,
  options?: {
    factSummary?: string;
    extraContext?: string;
    researchItems?: TopicResearchItem[];
    minScore?: number;
    maxRounds?: number;
    reviseFn?: (draft: EditorialDeck, feedbackIssues: string[]) => Promise<string | null>;
  },
): Promise<DeckQualityOptimizationResult> {
  const minScore = options?.minScore ?? 78;
  const maxRounds = Math.max(0, Math.min(3, options?.maxRounds ?? 2));
  const extraForbiddenWords = loadChannelRules().forbiddenWords;
  const auditOpts = {
    factSummary: options?.factSummary,
    extraContext: options?.extraContext,
    researchItems: options?.researchItems,
    extraForbiddenWords,
    minScore,
  };

  const initialAudit = auditEditorialDeckDraft(deck, auditOpts);
  let curDeck = deck;
  let curAudit = initialAudit;
  let roundsRun = 0;

  if (maxRounds === 0 || curAudit.issues.length === 0) {
    return {
      deck: curDeck,
      initialScore: initialAudit.report.overallScore,
      finalScore: curAudit.report.overallScore,
      roundsRun: 0,
      improved: false,
      unresolvedIssues: curAudit.issues,
      initialReport: initialAudit.report,
      finalReport: curAudit.report,
      grounding: curAudit.grounding,
    };
  }

  for (let round = 1; round <= maxRounds; round += 1) {
    if (curAudit.issues.length === 0) break;
    roundsRun = round;

    let candidate: EditorialDeck | null = null;
    try {
      const sys = [
        "你是顶刊执行主编（Evaluator-Optimizer 中的精准修订器）。",
        "任务：严格针对下方 <evaluator_feedback> 列出的具体扣分项做精准修改，保留原文真实经历、观点逻辑与已核实数字，严禁增加新套话或编造任何数值。",
        "只输出严格 JSON（不要代码块和解释）：",
        '{"postTitle":"12-20字精炼强钩子标题","postBody":"优化后的完整正文(120-260字，自然克制人话)","coverTitle":"第1页封面主标题(可\\n换行)","coverSubtitle":"第1页导语(15-30字)"}',
      ].join("\n");
      const user = [
        `主题：${curDeck.topic}`,
        `<draft>\n标题：${curDeck.postTitle}\n封面主标：${curDeck.pages[0]?.title ?? ""}\n封面导语：${curDeck.pages[0]?.subtitle ?? ""}\n正文：\n${curDeck.postBody}\n</draft>`,
        `<evaluator_feedback>\n${curAudit.issues.map((item, i) => `${i + 1}. ${item}`).join("\n")}\n</evaluator_feedback>`,
        options?.factSummary?.trim() ? `<verified_facts>\n${options.factSummary.trim().slice(0, 900)}\n</verified_facts>` : "",
      ]
        .filter(Boolean)
        .join("\n\n");
      const rawReplyText = options?.reviseFn
        ? await options.reviseFn(curDeck, curAudit.issues)
        : (await chatComplete(user, sys, { tier: "strong", temperature: 0.25 }))?.text ?? null;
      const jsonStr = rawReplyText ? extractJsonBlock(rawReplyText) : null;
      if (jsonStr) {
        const parsed = JSON.parse(jsonStr) as Record<string, unknown>;
        const nextPostBody = sanitizeEditorialText(String(parsed.postBody || curDeck.postBody));
        const nextPostTitle = sanitizeEditorialText(String(parsed.postTitle || curDeck.postTitle)).slice(0, 22);
        const nextCoverTitle = sanitizeEditorialText(String(parsed.coverTitle || curDeck.pages[0]?.title || ""));
        const nextCoverSubtitle = sanitizeEditorialText(String(parsed.coverSubtitle || curDeck.pages[0]?.subtitle || ""));
        candidate = {
          ...curDeck,
          postTitle: nextPostTitle || curDeck.postTitle,
          postBody: nextPostBody.length >= 40 ? nextPostBody : curDeck.postBody,
          pages: curDeck.pages.map((p, idx) =>
            idx === 0
              ? {
                  ...p,
                  title: nextCoverTitle || p.title,
                  subtitle: nextCoverSubtitle || p.subtitle,
                }
              : p,
          ),
          updatedAt: Date.now(),
        };
      }
    } catch {
      // fall through to deterministic local cleanup below
    }

    if (!candidate) {
      const cleanedBody = sanitizeEditorialText(curDeck.postBody);
      const cleanedTitle = sanitizeEditorialText(curDeck.postTitle).slice(0, 22);
      candidate = {
        ...curDeck,
        postTitle: cleanedTitle || curDeck.postTitle,
        postBody: cleanedBody,
        updatedAt: Date.now(),
      };
    }

    const nextAudit = auditEditorialDeckDraft(candidate, auditOpts);
    const fewerIssues = nextAudit.issues.length < curAudit.issues.length;
    const higherScore = nextAudit.report.overallScore > curAudit.report.overallScore;
    const saferGrounding =
      nextAudit.grounding.ungroundedClaims.length < curAudit.grounding.ungroundedClaims.length;
    if (higherScore || fewerIssues || saferGrounding) {
      curDeck = candidate;
      curAudit = nextAudit;
    } else {
      break;
    }
  }

  return {
    deck: curDeck,
    initialScore: initialAudit.report.overallScore,
    finalScore: curAudit.report.overallScore,
    roundsRun,
    improved: curDeck !== deck,
    unresolvedIssues: curAudit.issues,
    initialReport: initialAudit.report,
    finalReport: curAudit.report,
    grounding: curAudit.grounding,
  };
}

/**
 * 调用「160 去 AI 味 → Humanizer-zh 模型润色 → 本地反套话」整套管线对当前作品文案做深度去 AI 味精修，
 * 保留原文事实与数字，并返回前后正文以便界面对照 Diff。
 */
export async function deslopEditorialDeck(
  deck: EditorialDeck,
): Promise<{
  deck: EditorialDeck;
  beforePostBody: string;
  afterPostBody: string;
  engine: "ronghua-160" | "llm-deslop" | "local";
}> {
  const beforePostBody = deck.postBody;
  const res = await deslopArticleText(deck.postBody || deck.pages.map((p) => `${p.title}。${p.subtitle}`).join("\n\n"));
  const afterPostBody = sanitizeEditorialText(res.text || beforePostBody);
  const nextPages = deck.pages.map((p) => ({
    ...p,
    title: sanitizeEditorialText(p.title),
    subtitle: sanitizeEditorialText(p.subtitle),
    body: p.body ? sanitizeEditorialText(p.body) : p.body,
    items: p.items?.map((it) => ({
      title: sanitizeEditorialText(it.title),
      detail: sanitizeEditorialText(it.detail),
    })),
  }));
  return {
    deck: {
      ...deck,
      postTitle: sanitizeEditorialText(deck.postTitle),
      postBody: afterPostBody,
      pages: nextPages,
      updatedAt: Date.now(),
    },
    beforePostBody,
    afterPostBody,
    engine: res.engine,
  };
}

/**
 * 结合本账号真实运营战绩（高点击/高阅读标题样本），一次性生成 3 个不超过 20 字的备选爆款标题。
 */
export async function proposeTitleVariantsFromOps(
  deck: EditorialDeck,
  opsDirective = "",
): Promise<string[]> {
  const cleanTopic = deck.topic.trim() || deck.postTitle.trim() || "专题观察";
  const sys = [
    "你是资深爆款新媒体主编。基于下方主题、正文摘要和本账号历史高表现标题样本，给出 3 个不同切口的备选标题。",
    "要求：每个标题严格控制在 10–20 个汉字以内，有具体细节或反差悬念，严禁 AI 套话（的背后是/惊呆了/建议收藏/全网第一），只输出 JSON 字符串数组，不要解释。",
  ].join("\n");
  const user = [
    `当前主题：${cleanTopic}`,
    `当前标题：${deck.postTitle}`,
    deck.postBody ? `正文摘要：${deck.postBody.slice(0, 260)}` : "",
    opsDirective ? opsDirective : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  try {
    const reply = await chatComplete(user, sys, { tier: "fast", temperature: 0.5 });
    const jsonStr = reply?.text ? extractJsonBlock(reply.text) : null;
    if (jsonStr) {
      const parsed = JSON.parse(jsonStr);
      if (Array.isArray(parsed)) {
        const cleaned = parsed
          .map((x) => sanitizeEditorialText(String(x)).replace(/[\r\n]+/g, " ").trim())
          .filter((x) => x.length >= 4)
          .slice(0, 3);
        if (cleaned.length > 0) return cleaned;
      }
    }
  } catch {
    // fallback deterministically
  }
  const short = cleanTopic.slice(0, 12);
  return [
    `${short}：3 个少有人提的真实细节`.slice(0, 20),
    `看懂「${short}」后，我们漏掉了什么`.slice(0, 20),
    `关于「${short}」，一线现场是这样的`.slice(0, 20),
  ];
}

/**
 * 局部单页精修：只重写当前这一页，严格保留其他所有页面不动。
 */
export async function rewriteSingleEditorialPage(input: {
  page: EditorialCardPage;
  deckTopic: string;
  instruction: string;
}): Promise<EditorialCardPage> {
  const sys = [
    "你是顶刊级中文图文编辑。请严格按用户修改指令，只重写当前这一页卡片的内容，保持原有 layout 和字段结构不变。",
    "严禁输出 AI 套话（的背后是/情绪出口/值得注意的是/赋能/闭环/家人们/绝绝子）和平台限流极限词。",
    "只输出改写后的单页 JSON 对象，不要任何多余解释。",
  ].join("\n");

  const user = [
    `整篇主题：${input.deckTopic}`,
    `修改要求：${input.instruction}`,
    `当前页 JSON：\n${JSON.stringify(
      {
        layout: input.page.layout,
        kicker: input.page.kicker,
        title: input.page.title,
        subtitle: input.page.subtitle,
        body: input.page.body,
        footerNote: input.page.footerNote,
        items: input.page.items,
        leftHeading: input.page.leftHeading,
        rightHeading: input.page.rightHeading,
        comparisons: input.page.comparisons,
        bigStat: input.page.bigStat,
        bigStatLabel: input.page.bigStatLabel,
        metrics: input.page.metrics,
      },
      null,
      2,
    )}`,
  ].join("\n\n");

  try {
    const reply = await chatComplete(user, sys, { tier: "fast", temperature: 0.35 });
    const jsonStr = reply?.text ? extractJsonBlock(reply.text) : null;
    if (jsonStr) {
      const p = JSON.parse(jsonStr);
      return {
        ...input.page,
        kicker: p.kicker ? sanitizeEditorialText(String(p.kicker)) : input.page.kicker,
        title: p.title ? sanitizeEditorialText(String(p.title)) : input.page.title,
        subtitle: p.subtitle !== undefined ? sanitizeEditorialText(String(p.subtitle)) : input.page.subtitle,
        body: p.body !== undefined ? sanitizeEditorialText(String(p.body)) : input.page.body,
        footerNote: p.footerNote !== undefined ? sanitizeEditorialText(String(p.footerNote)) : input.page.footerNote,
        items: Array.isArray(p.items)
          ? p.items.slice(0, 5).map((it: Record<string, unknown>) => ({
              title: sanitizeEditorialText(String(it.title || "")),
              detail: sanitizeEditorialText(String(it.detail || "")),
            }))
          : input.page.items,
        leftHeading: p.leftHeading ? sanitizeEditorialText(String(p.leftHeading)) : input.page.leftHeading,
        rightHeading: p.rightHeading ? sanitizeEditorialText(String(p.rightHeading)) : input.page.rightHeading,
        comparisons: Array.isArray(p.comparisons)
          ? p.comparisons.slice(0, 4).map((c: Record<string, unknown>) => ({
              left: sanitizeEditorialText(String(c.left || "")),
              right: sanitizeEditorialText(String(c.right || "")),
            }))
          : input.page.comparisons,
        bigStat: p.bigStat ? sanitizeEditorialText(String(p.bigStat)) : input.page.bigStat,
        bigStatLabel: p.bigStatLabel ? sanitizeEditorialText(String(p.bigStatLabel)) : input.page.bigStatLabel,
        metrics: Array.isArray(p.metrics)
          ? p.metrics.slice(0, 4).map((m: Record<string, unknown>) => ({
              label: sanitizeEditorialText(String(m.label || "")),
              valueText: sanitizeEditorialText(String(m.valueText || "")),
              percent: Math.max(12, Math.min(100, Number(m.percent) || 50)),
            }))
          : input.page.metrics,
      };
    }
  } catch {
    // local deterministic polish fallback
  }

  return {
    ...input.page,
    title: sanitizeEditorialText(input.page.title),
    subtitle: sanitizeEditorialText(input.page.subtitle),
    body: input.page.body ? sanitizeEditorialText(input.page.body) : input.page.body,
  };
}
