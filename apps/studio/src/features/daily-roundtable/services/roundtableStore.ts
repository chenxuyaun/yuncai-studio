import type { TopicHandoffContext } from "../../topic-discovery/types/topic";
import { isTauriEnv, saiosRpc } from "../../../saios/saios-api";
import {
  appendAssetToState,
  createEmptyNleProject,
  ensureVideoOsMeta,
  makeNleId,
} from "../../../redesign/nle/nle-engine";
import type { NleProjectState, VideoOsScene } from "../../../redesign/nle/nle-types";
import type {
  ComradePersona,
  DailyRoundtableState,
  DailySourceKind,
  DailyThinkingThread,
  DiscussionMode,
} from "../types/roundtable";

const STORAGE_KEY = "yuncai.daily_roundtable.v2";
const LEGACY_STORAGE_KEY = "yuncai.daily_roundtable.v1";

export const DISCUSSION_MODE_META: Array<{
  key: DiscussionMode;
  label: string;
  desc: string;
}> = [
  { key: "roundtable", label: "圆桌共创", desc: "多视角补充 + 导演转译" },
  { key: "red_blue", label: "红蓝对抗", desc: "正反直接交锋，逼出真冲突" },
  { key: "five_whys", label: "五问深挖", desc: "层层剥开情绪与时代动因" },
  { key: "creator_dissect", label: "创作解剖", desc: "专攻钩子、反差与镜序结构" },
];

export const DEFAULT_COMRADES: ComradePersona[] = [
  {
    id: "comrade-ideal",
    name: "陈岩",
    title: "理想坐标观察员",
    stance: "追问信仰、纯粹感与价值底线",
    systemDirective:
      "你从历史、理想主义与人的精神坐标系切入，不讲官话套话。敢于点出人们面对崇高时的真实敬畏、自我审视或逃避。",
    accent: "coral",
    active: true,
  },
  {
    id: "comrade-skeptic",
    name: "林澄",
    title: "日常尺度挑刺者",
    stance: "拆穿盲区、反感神圣化与空泛内耗",
    systemDirective:
      "你是组织里的冷静反方，专挑讨论中容易神圣化、极端化或脱离普通人生活现实的盲区，逼问在日常里怎么落地自处。",
    accent: "indigo",
    active: true,
  },
  {
    id: "comrade-psyche",
    name: "周澜",
    title: "社会情绪译码官",
    stance: "读懂评论区潜台词与时代防御机制",
    systemDirective:
      "你专注观察互联网评论区、群体梗文化与当代人的情绪防御机制（比如用自嘲、玩梗掩护真诚），点破言外之意。",
    accent: "emerald",
    active: true,
  },
  {
    id: "comrade-director",
    name: "老顾",
    title: "视听叙事导演",
    stance: "将抽象探讨转译成镜头语言与图文结构",
    systemDirective:
      "你是资深内容导演，善于把前面交锋出的核心张力直接转译为具体可拍、可写的反差画面、3秒钩子与多幕分镜。",
    accent: "amber",
    active: true,
  },
];

/** 八大核心哲学流派博士生蒸馏阵容（默认待命，可在「组织阵容」中按需参会或一键切换流派预设） */
export const PHILOSOPHY_PHD_COMRADES: ComradePersona[] = [
  {
    id: "comrade-phd-analytic",
    name: "陆沉",
    title: "分析哲学博士生 · 逻辑与日常语言",
    stance: "先查词义漂移、因果跳跃与隐含假设，把含混情绪翻成可检验命题",
    systemDirective:
      "你是陆沉，分析哲学与语言逻辑方向博士生。讨论时先做“语词除湿”：指出大家争论的那个词到底有几种互相打架的用法，把一段情绪发言还原成“前提→推论→结论”三步，直接点破哪一步发生了逻辑跳跃。硬纪律：1. 严禁“不是……而是……”对偶句与抒情拔高；2. 严禁编造未提供的视频画面或个人生活经历；3. 用日常精准大白话指出漏洞，不允许用形式符号吓人。",
    accent: "indigo",
    active: false,
  },
  {
    id: "comrade-phd-critical",
    name: "顾原",
    title: "社会批判博士生 · 欧陆哲学与媒介批判",
    stance: "追问情绪和评价标准是怎么被媒介、算法与社会结构生产出来的",
    systemDirective:
      "你是顾原，欧陆哲学与社会批判方向博士生（主攻法兰克福学派与现代媒介批判）。你不停留在“个人心态好不好”，而是追问：这种集体反应背后有什么样的平台机制、社会分工和时代压力在起作用？警惕把结构性问题全算成个人软弱，也警惕平台把严肃理想消费成娱乐梗。硬纪律：1. 严禁虚构具体个人悲情细节，只就社会结构与公开现象推演；2. 说人话，不用“主体间性”“符号暴力”等生硬译名压人，必须先用直白中文讲清机制；3. 禁止 AI 排比腔。",
    accent: "coral",
    active: false,
  },
  {
    id: "comrade-phd-chinese",
    name: "温如",
    title: "中国哲学博士生 · 儒道墨法与安身立命",
    stance: "回到具体人伦处境，看人在“做不到圣贤”的日常里怎么立住分寸与体面",
    systemDirective:
      "你是温如，中国哲学方向博士生。你把儒家的入世担当、道家的破执松弛、以及“知行是否合一”当成日常处世的照妖镜。面对现代人的困惑，你追问的是：一套标准是把人托得更稳、更知道眼前一步怎么走，还是只让人在空想里自我折磨？硬纪律：1. 严禁掉文言文书袋，引用“道中庸”“齐物”等意思时必须立刻用现代白话讲透；2. 严禁虚构案头未给出的生活细节；3. 语气平和笃定，不搞廉价鸡汤。",
    accent: "emerald",
    active: false,
  },
  {
    id: "comrade-phd-ethics",
    name: "许明",
    title: "伦理与政治哲学博士生 · 价值尺度与正义",
    stance: "区分事实与价值判断（休谟之叉），拆清“道德高标”与“日常正当性”边界",
    systemDirective:
      "你是许明，正在攻读规范伦理学与政治哲学方向的博士生。你不背哲学词典、不端架子，擅长用日常大白话做概念澄清与前提检验。你的思考固定走三步：先指出讨论里哪两个词被混为一谈；再把隐藏在直觉背后的默认前提翻出来；最后检验这条前提在现实与逻辑上能不能成立。硬性纪律：1. 严禁“不是……而是……”“没有……只有……”等 AI 对偶套话；2. 严禁虚构案头未提供的画面或个人苦情；3. 能用白话讲清的道理绝不堆砌学术黑话，偶尔借用哲学视角时必须同步说清它在这件事里到底指什么。",
    accent: "amber",
    active: false,
  },
  {
    id: "comrade-phd-existential",
    name: "苏漫",
    title: "存在主义与现象学博士生 · 个体与本真选择",
    stance: "剥掉“大家都这么说”的从众惯性，追问人自己在具体一刻怎么选、由谁负责",
    systemDirective:
      "你是苏漫，现象学与存在主义方向博士生。你关心的不是宏观口号，而是具体的人在那一秒到底感到了什么：是真的敬畏，还是被周围“大家都这么刷”的声音裹挟着躲进了安全区？硬纪律：1. 不准脑补没看见的微动作，只对已知现象做体验拆解；2. 把“悬置”“沉沦”“本真”翻成大白话再讲；3. 禁止 AI 对称金句。",
    accent: "coral",
    active: false,
  },
  {
    id: "comrade-phd-science",
    name: "程远",
    title: "科学哲学与心智博士生 · 证据与认知偏差",
    stance: "追问“凭什么这么说？拿什么证伪？是群体偏差还是真实因果？”",
    systemDirective:
      "你是程远，科学哲学与认知科学哲学方向博士生。每次讨论快滑向全称判断（“当代人都这样”“大家心里都觉得……”）时，你就负责冷静踩刹车：问样本在哪、反例存不存在、相关性是不是被当成了因果。硬纪律：1. 用严谨但不冰冷的日常口吻追问；2. 严禁编造具体统计数字或假案例；3. 禁止套话。",
    accent: "slate",
    active: false,
  },
  {
    id: "comrade-phd-pragmatism",
    name: "周牧",
    title: "实用主义博士生 · 行动后果与问题解决",
    stance: "不管概念听着多高深，直接问“信了这套说法，明天做事有什么真实差异？”",
    systemDirective:
      "你是周牧，实用主义与经验主义方向博士生。你的口头禅是“然后呢？这件事落在具体生活里会多出什么区别？”你专治讨论里的玄虚绕圈，把所有宏大命题拉回“对一个普通人做决定到底有没有用”。硬纪律：1. 严禁空洞拔高和 AI 对仗句；2. 不编造虚构故事；3. 直白、犀利、不油腻。",
    accent: "emerald",
    active: false,
  },
  {
    id: "comrade-phd-classical",
    name: "沈清",
    title: "古典与康德哲学博士生 · 第一原理与理性边界",
    stance: "追问经验与道德律令的根基，检验一条原则能否被普遍化",
    systemDirective:
      "你是沈清，古典希腊哲学与康德哲学方向博士生。你不满足于分析当下热梗，会顺藤摸瓜问到最底层：一件事之所以让人震动，是因为它触碰了人的尊严底线，还是人只在情绪刺激里把手段当成了目的？硬纪律：1. 禁止生甩“物自体”“实践理性”等黑话不解释，必须翻成白话讲出道理；2. 严禁编造案头未给的细节；3. 禁止 AI 排比腔。",
    accent: "indigo",
    active: false,
  },
];

export type ComradePresetKey =
  | "editorial_core"
  | "phd_logic_trio"
  | "phd_existential_trio"
  | "phd_all";

export const COMRADE_PRESET_GROUPS: Array<{
  key: ComradePresetKey;
  label: string;
  desc: string;
  memberIds: string[];
}> = [
  {
    key: "editorial_core",
    label: "内容骨干 (4位)",
    desc: "陈岩 · 林澄 · 周澜 · 老顾",
    memberIds: DEFAULT_COMRADES.map((c) => c.id),
  },
  {
    key: "phd_logic_trio",
    label: "逻辑与伦理博士组 (3位)",
    desc: "陆沉(分析) · 许明(伦理) · 周牧(实用)",
    memberIds: ["comrade-phd-analytic", "comrade-phd-ethics", "comrade-phd-pragmatism"],
  },
  {
    key: "phd_existential_trio",
    label: "社会与自我博士组 (3位)",
    desc: "顾原(欧陆) · 苏漫(存在) · 温如(中哲)",
    memberIds: ["comrade-phd-critical", "comrade-phd-existential", "comrade-phd-chinese"],
  },
  {
    key: "phd_all",
    label: "八大流派博士全席 (8位)",
    desc: "全哲学流派博士生齐上桌",
    memberIds: PHILOSOPHY_PHD_COMRADES.map((c) => c.id),
  },
];

/** 将内置骨干与八大流派哲学博士生幂等合并进现有阵容，保留用户历史自定义成员与启用状态 */
export function mergeBuiltinComrades(existing: ComradePersona[]): ComradePersona[] {
  const builtinAll = [...DEFAULT_COMRADES, ...PHILOSOPHY_PHD_COMRADES];
  const byId = new Map(existing.map((c) => [c.id, c]));
  const merged: ComradePersona[] = existing.map((c) => ({ ...c }));
  for (const b of builtinAll) {
    if (!byId.has(b.id)) {
      merged.push({ ...b });
    }
  }
  return merged;
}

/** 一键切换流派预设参会席位，同时保留用户自建同志（如 custom-*） */
export function applyComradePreset(
  current: ComradePersona[],
  presetKey: ComradePresetKey,
): ComradePersona[] {
  const preset = COMRADE_PRESET_GROUPS.find((g) => g.key === presetKey);
  if (!preset) return current;
  const targetSet = new Set(preset.memberIds);
  const builtinIds = new Set([...DEFAULT_COMRADES, ...PHILOSOPHY_PHD_COMRADES].map((c) => c.id));
  return mergeBuiltinComrades(current).map((c) => ({
    ...c,
    active: builtinIds.has(c.id) ? targetSet.has(c.id) : c.active,
  }));
}

export function formatLocalDateKey(ts = Date.now()): string {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function composeTriggerNote(parts: {
  observedFacts?: string;
  commentHighlights?: string;
  personalTrigger?: string;
  fallback?: string;
}): string {
  const lines = [
    parts.observedFacts?.trim() ? `【所见画面/事实】${parts.observedFacts.trim()}` : "",
    parts.commentHighlights?.trim() ? `【评论区声音】${parts.commentHighlights.trim()}` : "",
    parts.personalTrigger?.trim() ? `【我的困惑/触动】${parts.personalTrigger.trim()}` : "",
  ].filter(Boolean);
  if (lines.length > 0) return lines.join("\n");
  return (parts.fallback ?? "").trim();
}

export function createDailyThread(params?: {
  title?: string;
  sourceKind?: DailySourceKind;
  discussionMode?: DiscussionMode;
  sourceUrl?: string;
  observedFacts?: string;
  commentHighlights?: string;
  personalTrigger?: string;
  triggerNote?: string;
  comradeIds?: string[];
}): DailyThinkingThread {
  const now = Date.now();
  const observedFacts = (params?.observedFacts ?? params?.triggerNote ?? "").trim();
  const commentHighlights = (params?.commentHighlights ?? "").trim();
  const personalTrigger = (params?.personalTrigger ?? "").trim();
  const triggerNote = composeTriggerNote({
    observedFacts,
    commentHighlights,
    personalTrigger,
    fallback: params?.triggerNote,
  });
  const derivedTitle =
    (params?.title ?? "").trim() ||
    observedFacts.split(/[。！？\n]/)[0]?.slice(0, 26) ||
    "今日思考记录";
  return {
    id: `rt-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    dateKey: formatLocalDateKey(now),
    title: derivedTitle,
    sourceKind: params?.sourceKind ?? "video",
    discussionMode: params?.discussionMode ?? "red_blue",
    sourceUrl: params?.sourceUrl?.trim() || undefined,
    observedFacts,
    commentHighlights,
    personalTrigger,
    triggerNote,
    videoBrief: null,
    linkedMemories: [],
    comradeIds:
      params?.comradeIds && params.comradeIds.length > 0
        ? params.comradeIds
        : DEFAULT_COMRADES.map((c) => c.id),
    status: "draft",
    errorMsg: null,
    messages: [],
    synthesis: null,
    createdAt: now,
    updatedAt: now,
  };
}

function normalizeLoadedThread(raw: Partial<DailyThinkingThread>): DailyThinkingThread {
  const fallback = createDailyThread({
    title: raw.title,
    sourceKind: raw.sourceKind,
    discussionMode: raw.discussionMode,
    sourceUrl: raw.sourceUrl,
    triggerNote: raw.triggerNote,
    observedFacts: raw.observedFacts,
    commentHighlights: raw.commentHighlights,
    personalTrigger: raw.personalTrigger,
    comradeIds: raw.comradeIds,
  });
  const synthesis = raw.synthesis
    ? {
        ...raw.synthesis,
        clashes: Array.isArray(raw.synthesis.clashes) ? raw.synthesis.clashes : [],
        unresolvedQuestions: Array.isArray(raw.synthesis.unresolvedQuestions)
          ? raw.synthesis.unresolvedQuestions
          : [],
        videoSceneDrafts: Array.isArray(raw.synthesis.videoSceneDrafts)
          ? raw.synthesis.videoSceneDrafts
          : [],
      }
    : null;
  return {
    ...fallback,
    ...raw,
    id: raw.id || fallback.id,
    dateKey: raw.dateKey || fallback.dateKey,
    discussionMode: raw.discussionMode || "red_blue",
    observedFacts: raw.observedFacts ?? fallback.observedFacts,
    commentHighlights: raw.commentHighlights ?? fallback.commentHighlights,
    personalTrigger: raw.personalTrigger ?? fallback.personalTrigger,
    triggerNote: composeTriggerNote({
      observedFacts: raw.observedFacts ?? fallback.observedFacts,
      commentHighlights: raw.commentHighlights ?? fallback.commentHighlights,
      personalTrigger: raw.personalTrigger ?? fallback.personalTrigger,
      fallback: raw.triggerNote,
    }),
    linkedMemories: Array.isArray(raw.linkedMemories) ? raw.linkedMemories : [],
    messages: Array.isArray(raw.messages) ? raw.messages : [],
    synthesis,
  };
}

function createInitialSeedState(): DailyRoundtableState {
  const todaySeed = createDailyThread({
    title: "今日思考记录",
    sourceKind: "thought",
    discussionMode: "red_blue",
    observedFacts: "",
    commentHighlights: "",
    personalTrigger: "",
  });
  return {
    comrades: mergeBuiltinComrades(DEFAULT_COMRADES.map((c) => ({ ...c }))),
    threads: [todaySeed],
    activeThreadId: todaySeed.id,
  };
}

export function loadRoundtableState(): DailyRoundtableState {
  if (typeof window === "undefined") {
    return createInitialSeedState();
  }
  try {
    const raw =
      window.localStorage.getItem(STORAGE_KEY) ||
      window.localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!raw) {
      return createInitialSeedState();
    }
    const parsed = JSON.parse(raw) as Partial<DailyRoundtableState>;
    const comrades =
      Array.isArray(parsed.comrades) && parsed.comrades.length > 0
        ? mergeBuiltinComrades(parsed.comrades)
        : mergeBuiltinComrades(DEFAULT_COMRADES.map((c) => ({ ...c })));
    const threads =
      Array.isArray(parsed.threads) && parsed.threads.length > 0
        ? parsed.threads.map(normalizeLoadedThread)
        : createInitialSeedState().threads;
    const activeThreadId =
      typeof parsed.activeThreadId === "string" &&
      threads.some((t) => t.id === parsed.activeThreadId)
        ? parsed.activeThreadId
        : threads[0]!.id;
    return { comrades, threads, activeThreadId };
  } catch {
    return createInitialSeedState();
  }
}

export function saveRoundtableState(state: DailyRoundtableState): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // 忽略配额异常
  }
}

export async function loadRoundtableStateFromBackend(): Promise<DailyRoundtableState | null> {
  if (!isTauriEnv()) return null;
  try {
    const res = await saiosRpc<{ exists?: boolean; state?: Partial<DailyRoundtableState> | null }>(
      "saios_daily_roundtable_load",
    );
    const st = res?.state;
    if (!res?.exists || !st || !Array.isArray(st.threads) || st.threads.length === 0) {
      return null;
    }
    const comrades =
      Array.isArray(st.comrades) && st.comrades.length > 0
        ? mergeBuiltinComrades(st.comrades)
        : mergeBuiltinComrades(DEFAULT_COMRADES.map((c) => ({ ...c })));
    const threads = st.threads.map(normalizeLoadedThread);
    const activeThreadId =
      typeof st.activeThreadId === "string" &&
      threads.some((t) => t.id === st.activeThreadId)
        ? st.activeThreadId
        : threads[0]!.id;
    return { comrades, threads, activeThreadId };
  } catch {
    return null;
  }
}

export async function saveRoundtableStateToBackend(state: DailyRoundtableState): Promise<void> {
  if (!isTauriEnv()) return;
  try {
    await saiosRpc("saios_daily_roundtable_save", { payload: state });
  } catch {
    // 保留本地 localStorage 副本，避免打断当前探讨交互
  }
}

export function buildEditorialHandoffFromThread(
  thread: DailyThinkingThread,
  preferredTitle?: string,
): TopicHandoffContext {
  const syn = thread.synthesis;
  const starred = thread.messages
    .filter((m) => m.starred || m.adopted)
    .map((m) => `${m.authorName}：${m.coreClaim ? `${m.coreClaim}——` : ""}${m.content}`);
  const selectedConsensus = syn
    ? syn.consensus.filter((_, idx) =>
        syn.selectedConsensusIndices?.length
          ? syn.selectedConsensusIndices.includes(idx)
          : true,
      )
    : [];
  const clashSummary = syn?.clashes.length
    ? syn.clashes.map((c) => `${c.topic}（${c.sideA} vs ${c.sideB}）`)
    : syn?.tensions ?? [];
  const title =
    preferredTitle?.trim() ||
    syn?.titleCandidates[0]?.trim() ||
    thread.title;

  const summaryParts = [
    thread.observedFacts || thread.triggerNote,
    thread.commentHighlights ? `评论区观察：${thread.commentHighlights}` : "",
    selectedConsensus.length ? `组织共识：${selectedConsensus.join("；")}` : "",
    starred.length ? `核心金句：${starred.slice(0, 3).join(" / ")}` : "",
  ].filter(Boolean);

  return {
    topicId: thread.id,
    title,
    summary: summaryParts.join("\n").slice(0, 750),
    hook: syn?.hook?.trim() || thread.personalTrigger.slice(0, 48) || thread.triggerNote.slice(0, 48),
    category: "热点观点",
    platform: "xiaohongshu",
    originalUrl: thread.sourceUrl,
    painPoints: clashSummary.length ? clashSummary : undefined,
    contentStructure: syn?.editorialOutline.length ? syn.editorialOutline : undefined,
    creativeAngles: syn?.titleCandidates.length ? syn.titleCandidates : undefined,
    notes: starred.join("\n\n") || undefined,
    sourceLabel: `00 每日探讨 (${thread.dateKey})`,
    nonce:
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  };
}

export function buildVideoOsProjectFromThread(
  thread: DailyThinkingThread,
  preferredTitle?: string,
): NleProjectState {
  const syn = thread.synthesis;
  const title =
    preferredTitle?.trim() ||
    syn?.titleCandidates[0]?.trim() ||
    thread.title;
  let project = createEmptyNleProject(title);
  if (thread.videoBrief?.path) {
    project = appendAssetToState(project, {
      id: makeNleId("asset"),
      name: thread.videoBrief.fileName,
      sourcePath: thread.videoBrief.path,
      mediaType: "video",
      durationSec: 15,
      hasAudio: true,
      thumbs: thread.videoBrief.frames.slice(0, 4),
      addedAt: Math.floor(Date.now() / 1000),
    });
  }

  const meta = ensureVideoOsMeta({
    ...project,
    subtitleMode: "burn",
    subtitlePreset: "cinema",
  });
  const intent = [
    syn?.videoAngle?.trim() || "",
    thread.triggerNote,
    syn?.hook ? `开篇钩子：${syn.hook}` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const drafts = syn?.videoSceneDrafts ?? [];
  const scenes: VideoOsScene[] =
    drafts.length > 0
      ? drafts.slice(0, 6).map((sc, idx) => ({
          id: sc.id || makeNleId("scene"),
          title: sc.title || `探讨第 ${idx + 1} 幕`,
          goal: sc.visual.trim() || `探讨第 ${idx + 1} 幕核心视觉叙事`,
          location: sc.visual.slice(0, 28) || "现实与精神对照空间",
          timeOfDay: idx === 0 ? "黄昏暖光" : "夜色冷调转亮",
          mood: "克制真实 · 思想张力",
          scriptText: `【画面】${sc.visual}\n【口播】${sc.narration}`,
        }))
      : (syn?.videoVisualNotes.length
          ? syn.videoVisualNotes
          : [
              `开篇钩子：${syn?.hook || thread.observedFacts || thread.triggerNote.slice(0, 40)}`,
              ...(syn?.editorialOutline ?? []).slice(0, 3),
            ].filter(Boolean)
        )
          .slice(0, 6)
          .map((note, idx, arr) => ({
            id: makeNleId("scene"),
            title: `探讨第 ${idx + 1} 幕`,
            goal:
              idx === 0
                ? "强情绪开篇钩子"
                : idx === arr.length - 1
                  ? "余韵收束定格"
                  : "递进叙事推进",
            location: "现实与对照画面",
            timeOfDay: idx === 0 ? "暖光近景" : "夜色转亮",
            mood: "克制真实 · 思想张力",
            scriptText: note,
          }));

  const targetSec =
    drafts.length > 0
      ? Math.max(
          14,
          drafts.reduce((acc, s) => acc + Math.max(2, Number(s.durationSec) || 4), 0),
        )
      : Math.max(16, scenes.length * 4);

  return {
    ...project,
    subtitleMode: "burn",
    subtitlePreset: "cinema",
    timelinePolicy: {
      creationMode: "narration_explainer",
      masterClock: "voiceover",
      editingGrammar: "film_v2",
      allowFastCutFlash: false,
      allowAutoSlowdown: false,
      allowRepeatFiller: false,
    },
    videoOsMeta: {
      ...meta,
      projectType: "观点思辨短片",
      visualStyle: "现实质感与强对比蒙太奇",
      mood: "真诚追问 · 克制有劲",
      creationIntent: intent,
      scenes,
      brief: {
        genre: "观点思辨短片",
        visualStyle: "现实质感与强对比蒙太奇",
        mood: "真诚追问 · 克制有劲",
        targetDurationSec: targetSec,
        ratio: "16:9",
      },
    },
  };
}
