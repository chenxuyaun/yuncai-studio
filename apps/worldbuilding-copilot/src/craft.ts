import { charCount, clip, normalizeSpace, splitSentences } from "./text";

/* ================================ 数据结构 ================================ */

export interface HookProfile {
  /** 各类开场占比，合计 100 */
  distribution: { type: string; percent: number }[];
  /** 最多使用的开场句式描述 */
  dominant: string;
  /** 高频开场实词（去掉人名后），用于观察代入速度 */
  firstWords: { word: string; count: number }[];
  /** 平均开场长度（前两句总字数） */
  avgOpeningLength: number;
}

export interface EndingProfile {
  distribution: { type: string; percent: number }[];
  dominant: string;
  /** 章末钩密度：有钩的章节占比 */
  hookRate: number;
  /** 三个最典型的章末钩原文 */
  examples: { chapter: string; text: string }[];
}

export interface PacingProfile {
  /** 每 N 章的高能词密度（万分比）序列 */
  intensity: { start: number; end: number; value: number }[];
  mean: number;
  peak: number;
  trough: number;
  /** 谷→峰的落差倍数 */
  dynamicRange: number;
  /** 最长的“平缓段”（连续低于均值 60% 的区间） */
  longestCalm: { start: number; end: number; chapters: number };
  /** 最长的“高潮段”（连续高于均值 140% 的区间） */
  longestClimax: { start: number; end: number; chapters: number };
}

export interface UnlockProfile {
  /** 关键节点：任务/解锁/升级事件 */
  beats: { chapter: number; tag: string }[];
  /** 相邻节点平均间隔（章） */
  avgInterval: number;
  /** 最长间隔 */
  maxGap: { from: number; to: number; chapters: number };
  summary: string;
}

export interface DialogueProfile {
  /** 全书对白占比 */
  ratio: number;
  /** 对白平均长度（字） */
  avgLength: number;
  /** 对白占比最高的章（节奏快的样板） */
  fastest: { chapter: string; ratio: number };
  /** 对白占比最低的章（叙述样板） */
  slowest: { chapter: string; ratio: number };
}

export interface SuspenseProfile {
  /** 悬念手法清单：手法名 → 出现次数与示例 */
  devices: { name: string; count: number; example: { chapter: string; text: string } | null }[];
  /** 每多少章出现一次“倒计时/时限” */
  deadlineEvery: number;
  /** 每多少章出现一次“未知威胁点名的再确认” */
  threatReminderEvery: number;
}

export interface CraftReport {
  analyzedAt: string;
  chapters: number;
  hook: HookProfile;
  ending: EndingProfile;
  pacing: PacingProfile;
  unlock: UnlockProfile;
  dialogue: DialogueProfile;
  suspense: SuspenseProfile;
  /** 六维合成的一段“这本书怎么写的”摘要 */
  formula: string[];
  /** 可执行的写作建议（针对作者自己的新书） */
  playbook: string[];
}

/* ================================ 工具函数 ================================ */

const OPENING_RULES: { type: string; test: (s: string) => boolean }[] = [
  { type: "对白开场", test: (s) => /^[“”「『']|^——/.test(s) },
  { type: "悬念/设问", test: (s) => /^(深夜|凌晨|午夜|\d+点|那个|没有人|谁也)/.test(s) },
  { type: "动作开场", test: (s) => /(冲|跑|抓|推|砸|摔|冲出|窜|扑|跳|砸|撞|拔|掀|踹)/.test(s.slice(0, 30)) },
  { type: "心理/独白", test: (s) => /(觉得|心想|感觉|心里|意识|知道|明白|怀疑)/.test(s.slice(0, 40)) },
];

const ENDING_RULES: { type: string; test: (s: string) => boolean }[] = [
  { type: "危机/怪物出现", test: (s) => /(出现|袭来|逼近|亮起|闪现|站着一个|多了一个|睁开了|浮现|露出|爬出|伸手|响起一声|传来)/.test(s.slice(-70)) },
  { type: "设问/悬念句", test: (s) => /(？|\?|为什么|难道|怎么回事|怎么办|是什么)/.test(s.slice(-45)) },
  { type: "发现/转折", test: (s) => /(发现|原来|竟然|居然|突然|猛地|这才|恍然)/.test(s.slice(-70)) },
  { type: "对话收尾", test: (s) => /([”』」]|说道|问道|回答|开口)$/.test(s.trim()) },
];

const HIGH_ENERGY =
  /血|鬼|尸体|尸斑|尖叫|惨叫|死|恐怖|诡异|惊恐|阴冷|阴影|镜子|灵堂|纸人|棺|魂|诅咒|厉鬼|窒息|发凉|冷汗/;

const SUSPENSE_DEVICES: { name: string; re: RegExp }[] = [
  { name: "时限压迫", re: /(小时内|分钟之内|倒计时|时限|最后.{0,4}分钟|一小时内|天亮之前|午夜之前)/ },
  { name: "规则怪谈", re: /(规则是|游戏规则|不能|必须|禁止|违反规则|按照规则)/ },
  { name: "错误计数", re: /(数字清零|倒数|第.{1,4}次|计数|又多了一个|又少了一个)/ },
  { name: "身份存疑", re: /(他到底是谁|她是谁|你是谁|装成|伪装|假扮|混在)/ },
  { name: "熟悉中的异常", re: /(明明.*却|熟悉.*不对|似曾相识|哪里不对)/ },
  { name: "不可名状", re: /(说不清|无法形容|难以描述|不知道是什么)/ },
];

/* ================================ 主分析 ================================ */

function openingsOf(chapters: { title: string; content: string }[]): HookProfile {
  const dist = new Map<string, number>([
    ["对白开场", 0],
    ["动作开场", 0],
    ["悬念/设问", 0],
    ["心理/独白", 0],
    ["场景描写", 0],
  ]);
  const firstWords = new Map<string, number>();
  let openingLens = 0;
  for (const chapter of chapters) {
    const body = chapter.content.replace(/\s+/g, "");
    const head = body.slice(0, 140);
    const rule = OPENING_RULES.find((r) => r.test(head));
    dist.set(rule ? rule.type : "场景描写", (dist.get(rule ? rule.type : "场景描写") || 0) + 1);
    openingLens += head.slice(0, 60).length;
    const m = head.match(/^([\u4e00-\u9fa5A-Za-z]{1,6})/);
    if (m) {
      const w = m[1];
      if (!/^(陈歌|他|她|它|我|你|这|那|一个|在|但|而|于是|然后|不过|可是|因为|所以|如果|虽然|此时|这时|很快|随后|等到|下午|晚上|早上|第二天)$/.test(w)) {
        firstWords.set(w, (firstWords.get(w) || 0) + 1);
      }
    }
  }
  const total = chapters.length || 1;
  const distribution = [...dist.entries()]
    .map(([type, count]) => ({ type, percent: Math.round((count / total) * 100) }))
    .sort((a, b) => b.percent - a.percent);
  const top = distribution[0];
  return {
    distribution,
    dominant:
      top && top.percent > 0
        ? `${top.type}占 ${top.percent}%（次选 ${distribution[1]?.type ?? "—"} ${distribution[1]?.percent ?? 0}%）`
        : "样本不足",
    firstWords: [...firstWords.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([word, count]) => ({ word, count })),
    avgOpeningLength: Math.round(openingLens / total),
  };
}

function endingsOf(chapters: { title: string; content: string }[]): EndingProfile {
  const dist = new Map<string, number>([
    ["危机/怪物出现", 0],
    ["设问/悬念句", 0],
    ["发现/转折", 0],
    ["对话收尾", 0],
    ["平淡收尾", 0],
  ]);
  const examples: { chapter: string; text: string }[] = [];
  let hooks = 0;
  for (const chapter of chapters) {
    const body = chapter.content.replace(/\s+/g, "");
    const tail = body.slice(-160);
    const rule = ENDING_RULES.find((r) => r.test(tail));
    const type = rule ? rule.type : "平淡收尾";
    dist.set(type, (dist.get(type) || 0) + 1);
    if (type !== "平淡收尾") {
      hooks++;
      if (examples.length < 3 && (type === "危机/怪物出现" || type === "设问/悬念句")) {
        examples.push({ chapter: chapter.title, text: clip(tail.slice(-90), 95) });
      }
    }
  }
  const total = chapters.length || 1;
  const distribution = [...dist.entries()]
    .map(([type, count]) => ({ type, percent: Math.round((count / total) * 100) }))
    .sort((a, b) => b.percent - a.percent);
  const top = distribution[0];
  return {
    distribution,
    dominant: `${top.type}占 ${top.percent}%（次选 ${distribution[1]?.type ?? "—"} ${distribution[1]?.percent ?? 0}%）`,
    hookRate: Math.round((hooks / total) * 100),
    examples,
  };
}

function pacingOf(chapters: { title: string; content: string }[], windowSize = 10): PacingProfile {
  const intensity: PacingProfile["intensity"] = [];
  for (let i = 0; i < chapters.length; i += windowSize) {
    const seg = chapters.slice(i, i + windowSize).map((c) => c.content).join("");
    const hits = (seg.match(new RegExp(HIGH_ENERGY.source, "g")) || []).length;
    intensity.push({
      start: i + 1,
      end: Math.min(i + windowSize, chapters.length),
      value: Math.round((hits / Math.max(charCount(seg), 1)) * 10000) / 10,
    });
  }
  const values = intensity.map((x) => x.value);
  const mean = values.reduce((a, b) => a + b, 0) / Math.max(values.length, 1);
  const peak = Math.max(...values, 0);
  const trough = Math.min(...values, Infinity);
  let longestCalm = { start: 0, end: 0, chapters: 0 };
  let longestClimax = { start: 0, end: 0, chapters: 0 };
  let calmStart = -1;
  let climaxStart = -1;
  intensity.forEach((point, index) => {
    if (point.value < mean * 0.6) {
      if (calmStart < 0) calmStart = index;
    } else if (calmStart >= 0) {
      const len = index - calmStart;
      if (len > longestCalm.chapters)
        longestCalm = { start: intensity[calmStart].start, end: intensity[index - 1].end, chapters: len };
      calmStart = -1;
    }
    if (point.value > mean * 1.4) {
      if (climaxStart < 0) climaxStart = index;
    } else if (climaxStart >= 0) {
      const len = index - climaxStart;
      if (len > longestClimax.chapters)
        longestClimax = { start: intensity[climaxStart].start, end: intensity[index - 1].end, chapters: len };
      climaxStart = -1;
    }
  });
  if (calmStart >= 0) {
    const len = intensity.length - calmStart;
    if (len > longestCalm.chapters)
      longestCalm = { start: intensity[calmStart].start, end: intensity.at(-1)!.end, chapters: len };
  }
  if (climaxStart >= 0) {
    const len = intensity.length - climaxStart;
    if (len > longestClimax.chapters)
      longestClimax = { start: intensity[climaxStart].start, end: intensity.at(-1)!.end, chapters: len };
  }
  return {
    intensity,
    mean: Math.round(mean * 10) / 10,
    peak,
    trough: Number.isFinite(trough) ? trough : 0,
    dynamicRange: trough > 0 ? Math.round((peak / trough) * 10) / 10 : 0,
    longestCalm,
    longestClimax,
  };
}

function unlocksOf(chapters: { title: string; content: string }[]): UnlockProfile {
  const beatRe =
    /(一星|二星|三星|四星|五星)恐怖场景|试炼任务|解锁(了)?(一|二|三|四|五)星|(升级|扩建)(为|了)|颤栗迷宫/;
  const beats: UnlockProfile["beats"] = [];
  let last = -1;
  for (const [index, chapter] of chapters.entries()) {
    const m = chapter.content.match(beatRe);
    if (!m) continue;
    if (beats.length && index - last < 8) continue;
    beats.push({ chapter: index + 1, tag: clip(m[0], 14) });
    last = index;
  }
  const gaps: number[] = [];
  for (let i = 1; i < beats.length; i++) gaps.push(beats[i].chapter - beats[i - 1].chapter);
  const avgInterval = gaps.length ? Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length) : 0;
  let maxGap = { from: 0, to: 0, chapters: 0 };
  for (let i = 1; i < beats.length; i++) {
    const gap = beats[i].chapter - beats[i - 1].chapter;
    if (gap > maxGap.chapters) maxGap = { from: beats[i - 1].chapter, to: beats[i].chapter, chapters: gap };
  }
  return {
    beats,
    avgInterval,
    maxGap,
    summary: beats.length
      ? `全书 ${beats.length} 个关键节点，平均每 ${avgInterval} 章一个“任务/解锁”节拍；最长空窗 ${maxGap.chapters} 章（第 ${maxGap.from}–${maxGap.to} 章）。`
      : "未识别到明确的解锁节拍。",
  };
}

function dialogueOf(chapters: { title: string; content: string }[]): DialogueProfile {
  let totalChars = 0;
  let dialogueChars = 0;
  let totalLen = 0;
  let count = 0;
  const perChapter = chapters.map((chapter) => {
    const chars = Math.max(charCount(chapter.content), 1);
    const quotes = chapter.content.match(/[“][^”]{1,300}[”]/g) || [];
    const dChars = quotes.reduce((n, q) => n + charCount(q), 0);
    totalChars += chars;
    dialogueChars += dChars;
    if (quotes.length) {
      totalLen += dChars / quotes.length;
      count++;
    }
    return { chapter, ratio: dChars / chars };
  });
  const sorted = [...perChapter].sort((a, b) => b.ratio - a.ratio);
  return {
    ratio: Math.round((dialogueChars / Math.max(totalChars, 1)) * 100),
    avgLength: count ? Math.round(totalLen / count) : 0,
    fastest: sorted[0]
      ? { chapter: sorted[0].chapter.title, ratio: Math.round(sorted[0].ratio * 100) }
      : { chapter: "—", ratio: 0 },
    slowest: sorted.at(-1)
      ? { chapter: sorted.at(-1)!.chapter.title, ratio: Math.round(sorted.at(-1)!.ratio * 100) }
      : { chapter: "—", ratio: 0 },
  };
}

function suspenseOf(chapters: { title: string; content: string }[]): SuspenseProfile {
  const devices = SUSPENSE_DEVICES.map((device) => {
    let count = 0;
    let example: SuspenseProfile["devices"][number]["example"] = null;
    for (const chapter of chapters) {
      if (device.re.test(chapter.content)) {
        count++;
        if (!example) {
          const at = chapter.content.search(device.re);
          const raw = chapter.content.slice(Math.max(0, at - 40), at + 100);
          example = { chapter: chapter.title, text: clip(normalizeSpace(raw), 90) };
        }
      }
    }
    return { name: device.name, count, example };
  }).sort((a, b) => b.count - a.count);
  const withDeadline = chapters.filter((c) => SUSPENSE_DEVICES[0].re.test(c.content)).length;
  const withThreat = chapters.filter((c) => /(鬼|怪物|厉鬼|影子|诅咒)/.test(c.content.slice(-120))).length;
  return {
    devices,
    deadlineEvery: withDeadline ? Math.round(chapters.length / withDeadline) : 0,
    threatReminderEvery: withThreat ? Math.round(chapters.length / withThreat) : 0,
  };
}

/**
 * 对整本书做六维写作技法分析：开篇钩子 / 章末钩 / 节奏曲线 / 解锁节拍 /
 * 对白密度 / 悬念手法。全部本地计算，不联网、不调用模型。
 */
export function analyzeCraft(
  chapters: { title: string; content: string }[],
  sampleLimit = 1200,
): CraftReport {
  const sample = chapters.length > sampleLimit ? chapters.slice(0, sampleLimit) : chapters;
  const hook = openingsOf(sample);
  const ending = endingsOf(sample);
  const pacing = pacingOf(chapters);
  const unlock = unlocksOf(chapters);
  const dialogue = dialogueOf(sample);
  const suspense = suspenseOf(sample);

  const topHook = hook.distribution[0];
  const secondHook = hook.distribution[1];
  const topEnd = ending.distribution[0];
  const topDevice = suspense.devices[0];
  const secondDevice = suspense.devices[1];

  const formula = [
    `开篇：${topHook.type}为主（${topHook.percent}%），配合${secondHook.type}（${secondHook.percent}%）；平均开场约 ${hook.avgOpeningLength} 字，前两段内必须出现人名或具体动作。`,
    `章末：${topEnd.type}（${topEnd.percent}%）+ ${ending.distribution[1]?.type ?? "—"}（${ending.distribution[1]?.percent ?? 0}%），有钩章节占 ${ending.hookRate}%；平淡收尾越少越好。`,
    `节奏：每 10 章的高能词密度均值 ${pacing.mean}（万分比），峰 ${pacing.peak} / 谷 ${pacing.trough}，落差 ${pacing.dynamicRange} 倍；最长平缓段 ${pacing.longestCalm.chapters} 个窗口（第 ${pacing.longestCalm.start}–${pacing.longestCalm.end} 章），最长高潮段 ${pacing.longestClimax.chapters} 个窗口。`,
    `节拍：${unlock.summary}`,
    `对白：占比 ${dialogue.ratio}%，平均每句 ${dialogue.avgLength} 字；最快一章对白占 ${dialogue.fastest.ratio}%（${dialogue.fastest.chapter}），最慢 ${dialogue.slowest.ratio}%（${dialogue.slowest.chapter}）。`,
    `悬念：核心手法是「${topDevice.name}」（${topDevice.count} 章）与「${secondDevice.name}」（${secondDevice.count} 章）；平均每 ${suspense.deadlineEvery} 章出现一次时限压迫，每 ${suspense.threatReminderEvery} 章在章末再确认一次威胁。`,
  ];

  const playbook = [
    `开篇套用主公式：写${topHook.type}开场。开头 ${hook.avgOpeningLength} 字内完成“人物+异常”，不写天气和背景铺垫。`,
    `章末三选一：危机显形 / 抛出设问 / 打破预期。目标有钩率 ≥ ${Math.max(ending.hookRate, 80)}%；连续两章平淡收尾视为违规。`,
    `节奏控制：每个 10 章窗口的高能密度保持在均值的 60%–140%（即 ${Math.round(pacing.mean * 0.6 * 10) / 10}–${Math.round(pacing.mean * 1.4 * 10) / 10}）；平缓段不要超过 ${Math.max(pacing.longestCalm.chapters, 3)} 个窗口，必须用一个小高潮打断。`,
    `解锁节拍：每 ${Math.max(unlock.avgInterval, 20)} 章安排一个“任务/解锁/升级”节点；超过 ${Math.max(unlock.maxGap.chapters, 30)} 章没有新节拍，读者会流失。`,
    `对白杠杆：卡节奏的章节把对白占比拉到 ${Math.max(dialogue.fastest.ratio, 50)}% 以上；需要铺垫氛围的章节降到 ${Math.min(dialogue.slowest.ratio, 30)}% 以下，两者交替使用。`,
    topDevice.example
      ? `悬念复用：${topDevice.name} —— ${topDevice.example.text}（${topDevice.example.chapter}）。自己的新书按类似频率（每 ${suspense.deadlineEvery} 章一次）复现同型手法，换皮不换骨。`
      : `悬念手法见上表，挑使用频率最高的两种作为主手法。`,
  ];

  return {
    analyzedAt: new Date().toISOString(),
    chapters: chapters.length,
    hook,
    ending,
    pacing,
    unlock,
    dialogue,
    suspense,
    formula,
    playbook,
  };
}

/** 把技法报告压缩成 AI 提示词可用的摘要（约 1200 字内）。 */
export function craftForPrompt(report: CraftReport, maxChars = 1200): string {
  const lines = [
    `【参考书的写作技法画像（本地分析，供模仿手法，不抄内容）】`,
    `· 开篇钩子：${report.hook.distribution.map((d) => `${d.type}${d.percent}%`).join(" / ")}；平均开场 ${report.hook.avgOpeningLength} 字。`,
    `· 章末钩：${report.ending.distribution.map((d) => `${d.type}${d.percent}%`).join(" / ")}；有钩率 ${report.ending.hookRate}%。`,
    `· 节奏：每10章高能密度均值 ${report.pacing.mean}，峰 ${report.pacing.peak} 谷 ${report.pacing.trough}；最长平缓 ${report.pacing.longestCalm.chapters} 窗口。`,
    `· 节拍：${report.unlock.summary}`,
    `· 对白：占比 ${report.dialogue.ratio}%，句均 ${report.dialogue.avgLength} 字。`,
    `· 悬念手法：${report.suspense.devices.slice(0, 4).map((d) => `${d.name}(${d.count}章)`).join("、")}；时限压迫约每 ${report.suspense.deadlineEvery} 章一次。`,
    `· 给作者的建议：${report.playbook.slice(0, 3).join(" ")}`,
  ];
  return clip(lines.join("\n"), maxChars);
}

/** 技法报告的 Markdown 导出。 */
export function craftToMarkdown(report: CraftReport, bookName: string): string {
  const dist = (items: { type: string; percent: number }[]) =>
    items.map((d) => `${d.type} ${d.percent}%`).join(" / ");
  return [
    `# 写作技法画像 · ${bookName}`,
    "",
    `> 本地分析 ${report.chapters} 章生成，只描述方法，不复制内容。`,
    "",
    "## 一、开篇钩子",
    dist(report.hook.distribution),
    `- 主导：${report.hook.dominant}`,
    `- 平均开场长度：${report.hook.avgOpeningLength} 字`,
    report.hook.firstWords.length ? `- 高频开场词：${report.hook.firstWords.map((w) => `${w.word}×${w.count}`).join("、")}` : "",
    "",
    "## 二、章末钩",
    dist(report.ending.distribution),
    `- 主导：${report.ending.dominant}；有钩率 ${report.ending.hookRate}%`,
    ...report.ending.examples.map((e) => `- 示例【${e.chapter}】${e.text}`),
    "",
    "## 三、节奏曲线（每 10 章高能词密度，万分比）",
    `均值 ${report.pacing.mean} · 峰 ${report.pacing.peak} · 谷 ${report.pacing.trough} · 落差 ${report.pacing.dynamicRange} 倍`,
    `- 最长平缓段：第 ${report.pacing.longestCalm.start}–${report.pacing.longestCalm.end} 章（${report.pacing.longestCalm.chapters} 个窗口）`,
    `- 最长高潮段：第 ${report.pacing.longestClimax.start}–${report.pacing.longestClimax.end} 章（${report.pacing.longestClimax.chapters} 个窗口）`,
    "",
    "## 四、解锁节拍",
    report.unlock.summary,
    report.unlock.beats.length
      ? report.unlock.beats.map((b) => `- 第 ${b.chapter} 章：${b.tag}`).join("\n")
      : "",
    "",
    "## 五、对白密度",
    `占比 ${report.dialogue.ratio}% · 句均 ${report.dialogue.avgLength} 字`,
    `- 最快：${report.dialogue.fastest.chapter}（${report.dialogue.fastest.ratio}%）`,
    `- 最慢：${report.dialogue.slowest.chapter}（${report.dialogue.slowest.ratio}%）`,
    "",
    "## 六、悬念手法",
    ...report.suspense.devices.map(
      (d) =>
        `- ${d.name}：${d.count} 章${d.example ? ` · 示例【${d.example.chapter}】${d.example.text}` : ""}`,
    ),
    `- 时限压迫约每 ${report.suspense.deadlineEvery} 章一次；章末威胁再确认约每 ${report.suspense.threatReminderEvery} 章一次`,
    "",
    "## 七、这本书的写作公式",
    ...report.formula.map((line, i) => `${i + 1}. ${line}`),
    "",
    "## 八、迁移到新书的操作手册",
    ...report.playbook.map((line, i) => `${i + 1}. ${line}`),
    "",
    "## 使用边界",
    "- 只学习结构、节奏与手法；不复制专名、桥段与具体情节。",
    "- 手法迁移后所有产出先进入待确认项，确认后才进底稿。",
  ]
    .filter((x) => x !== "")
    .join("\n");
}
