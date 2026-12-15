import { chatComplete, type ChatCompleteOptions, type ChatReply } from "../../../lib/api-chat";
import type {
  ComradePersona,
  DailyThinkingThread,
  DiscussionMode,
  RoundtableMessage,
  RoundtableSynthesis,
  SpeechMoveKind,
  TensionClashItem,
  VideoSceneDraftItem,
} from "../types/roundtable";

export type RoundtableLlmCaller = (
  prompt: string,
  system?: string,
  options?: ChatCompleteOptions,
) => Promise<ChatReply | null>;

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)(?:```|$)/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf("{");
  if (start < 0) return null;
  const end = candidate.lastIndexOf("}");
  if (end > start) {
    try {
      const obj = JSON.parse(candidate.slice(start, end + 1));
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        return obj as Record<string, unknown>;
      }
    } catch {
      // fall through
    }
  }
  const slice = candidate.slice(start);
  for (let i = slice.length; i > 20; i -= 1) {
    const ch = slice[i - 1];
    if (ch === "]" || ch === '"' || ch === "}") {
      const prefix = slice.slice(0, i).replace(/,\s*$/, "");
      for (const suffix of ["}", "]}"]) {
        try {
          const obj = JSON.parse(`${prefix}${suffix}`);
          if (obj && typeof obj === "object" && !Array.isArray(obj)) {
            return obj as Record<string, unknown>;
          }
        } catch {
          // continue
        }
      }
    }
  }
  return null;
}

function toStringList(value: unknown, max = 6): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((v) => String(v ?? "").trim())
    .filter(Boolean)
    .slice(0, max);
}

function normalizeMoveKind(raw: unknown): SpeechMoveKind {
  const s = String(raw ?? "").trim().toLowerCase();
  if (s === "rebuttal") return "rebuttal";
  if (s === "evidence") return "evidence";
  if (s === "translation") return "translation";
  if (s === "question") return "question";
  return "proposition";
}

function modeInstructions(mode: DiscussionMode): string {
  switch (mode) {
    case "red_blue":
      return "【议程模式：红蓝对抗辩论】立场必须锋利交锋：后一位同志必须直指前一位观点里的漏洞或代价，绝不温和打圆场，在真冲突里逼出核心命题。";
    case "five_whys":
      return "【议程模式：五问深挖】不能停在表面现象，每一棒都要顺着前一人追问更深一层的“为什么”（时代情绪、生存压力或人格防卫）。";
    case "creator_dissect":
      return "【议程模式：创作解剖会】重点拆解情绪钩子、受众心理反差与视觉转场结构，把抽象思想变成可写可拍的爆款骨架。";
    default:
      return "【议程模式：圆桌共创】多角度相互补位与校准，先破题再拆台最后导演转译。";
  }
}

function formatTranscript(messages: RoundtableMessage[]): string {
  if (messages.length === 0) return "（尚无发言，本轮由你率先破题）";
  return messages
    .slice(-16)
    .map((m) => {
      if (m.roleType === "user") return `【主持人/用户】${m.content}`;
      const tag = m.coreClaim ? `[核心判断: ${m.coreClaim}] ` : "";
      return `【${m.authorName} · ${m.authorTitle}（第${m.round}轮）】${tag}${m.content}`;
    })
    .join("\n\n");
}

function nextRoundNumber(messages: RoundtableMessage[]): number {
  let maxRound = 0;
  for (const m of messages) {
    if (m.round > maxRound) maxRound = m.round;
  }
  return maxRound + 1;
}

/**
 * 发起组织圆桌一轮探讨（或对某条单句发起针对性反驳 / 举证 / 分歧加赛）。
 * 真实接入：三层案头输入 + 视频 VLM 视觉简报 + 挂载的组织知识库/历史思考记忆。
 */
export async function runRoundtableRound(params: {
  thread: DailyThinkingThread;
  comrades: ComradePersona[];
  userFollowUp?: string;
  targetComradeId?: string;
  onActiveSpeaker?: (comradeId: string | null) => void;
  onMessage?: (msg: RoundtableMessage) => void;
  llmCaller?: RoundtableLlmCaller;
}): Promise<{
  appended: RoundtableMessage[];
  round: number;
}> {
  const caller = params.llmCaller ?? chatComplete;
  const activeComrades = params.targetComradeId
    ? params.comrades.filter((c) => c.id === params.targetComradeId)
    : params.comrades.filter(
        (c) =>
          c.active &&
          (params.thread.comradeIds.length === 0 || params.thread.comradeIds.includes(c.id)),
      );

  if (activeComrades.length === 0) {
    throw new Error("请至少开启一位参会同志后再发起探讨");
  }

  const workingMessages: RoundtableMessage[] = [...params.thread.messages];
  const appended: RoundtableMessage[] = [];
  const round = nextRoundNumber(workingMessages);

  const cleanFollowUp = params.userFollowUp?.trim();
  if (cleanFollowUp) {
    const userMsg: RoundtableMessage = {
      id: `rtm-${Date.now().toString(36)}-u`,
      roleType: "user",
      authorId: "user-host",
      authorName: "主持人（我）",
      authorTitle: "发起者",
      round,
      content: cleanFollowUp,
      createdAt: Date.now(),
    };
    workingMessages.push(userMsg);
    appended.push(userMsg);
    params.onMessage?.(userMsg);
  }

  const memoryBlock =
    params.thread.linkedMemories.length > 0
      ? `组织长期记忆 / 参考知识库（可点名引用并与今天话题互文）：\n${params.thread.linkedMemories
          .map((m) => `- 《${m.title}》：${m.excerpt}`)
          .join("\n")}`
      : "";

  const videoBlock = params.thread.videoBrief?.vlmSummary
    ? `实看参考视频画面简报（${params.thread.videoBrief.fileName}）：${params.thread.videoBrief.vlmSummary}`
    : "";

  try {
    for (const comrade of activeComrades) {
      params.onActiveSpeaker?.(comrade.id);
      const sys = [
        `你是云章“每日思考智能组织”成员：${comrade.name}（${comrade.title}）。`,
        `核心立场：${comrade.stance}。`,
        comrade.systemDirective,
        modeInstructions(params.thread.discussionMode),
        "事实边界与去 AI 味硬要求（违反则无效）：",
        "1. 【零编造红线】严格以用户案头材料和（如有）实看参考视频简报为事实边界！绝对禁止假装看过原视频或脑补未提及的画面细节（如虚构弹幕压在某秒、人物没躲、指甲长短等），绝对禁止捏造未给出的个人苦情桥段（如房贷短信、凌晨改表格、鼠标茧、加班地铁）；",
        "2. 探讨应聚焦在「为什么会产生这种现象、背后的心理机制、文化语境与逻辑盲区」上。可用公认常识或原著设定（如《钢铁是怎样炼成的》中保尔的背景）做对照推演，但必须区分「已知事实」与「个人分析判断」；",
        "3. 严禁 AI 味与播音腔：绝对禁止“不是……而是……”“没有……只有……”“从没……缺的是……”“不仅……更……”对称排比，禁止自造学术黑话（如“防御性预降格”“重量伦理”“自我豁免”），用真实坦诚、有一说一的大白话正面回应前人观点。",
        '严格输出 JSON 对象（不要 Markdown 代码块）：{"move":"proposition|rebuttal|evidence|translation|question","replyTo":"回应或反驳的人名（可空）","coreClaim":"一句大白话判断（<=20字）","body":"100~170字口语化真实探讨，聚焦道理与观察"}',
      ].join("\n");

      const prompt = [
        `探讨主题：${params.thread.title}`,
        `案头材料：\n${params.thread.triggerNote}`,
        videoBlock,
        memoryBlock,
        params.thread.sourceUrl ? `参考链接：${params.thread.sourceUrl}` : "",
        `当前圆桌实录：\n${formatTranscript(workingMessages)}`,
        params.targetComradeId
          ? `请直接回应主持人刚刚点名向你提出的追问/挑刺。`
          : `现在是第 ${round} 轮，请以 ${comrade.name} 的立场发言。`,
      ]
        .filter(Boolean)
        .join("\n\n");

      const reply = await caller(prompt, sys, { tier: "balanced", temperature: 0.45 });
      const rawText = reply?.text.trim();
      if (!rawText) {
        throw new Error(
          `「${comrade.name}」未能收到可用模型响应，请先前往「系统设置 → 模型中心」配置默认对话模型后重试`,
        );
      }

      const obj = extractJsonObject(rawText);
      const body = obj && String(obj.body ?? "").trim() ? String(obj.body).trim() : rawText;
      const coreClaim = obj ? String(obj.coreClaim ?? "").trim() || undefined : undefined;
      const replyTo = obj ? String(obj.replyTo ?? "").trim() || undefined : undefined;
      const moveKind = obj ? normalizeMoveKind(obj.move) : "proposition";

      const msg: RoundtableMessage = {
        id: `rtm-${Date.now().toString(36)}-${comrade.id.slice(-4)}-${Math.random().toString(36).slice(2, 5)}`,
        roleType: "comrade",
        authorId: comrade.id,
        authorName: comrade.name,
        authorTitle: comrade.title,
        accent: comrade.accent,
        round,
        moveKind,
        replyTo,
        coreClaim,
        content: body,
        model: reply?.model || undefined,
        createdAt: Date.now(),
      };
      workingMessages.push(msg);
      appended.push(msg);
      params.onMessage?.(msg);
    }
  } finally {
    params.onActiveSpeaker?.(null);
  }

  return { appended, round };
}

/**
 * 主持收敛 V2：提炼结构化对峙分歧卡、未解之问、图文骨架与可直接剪辑的逐幕分镜/口播初稿。
 */
export async function synthesizeRoundtableAngles(params: {
  thread: DailyThinkingThread;
  llmCaller?: RoundtableLlmCaller;
}): Promise<RoundtableSynthesis> {
  if (params.thread.messages.length === 0) {
    throw new Error("请先开展至少一轮组织探讨，再提炼创作出发点");
  }
  const caller = params.llmCaller ?? chatComplete;
  const starred = params.thread.messages.filter((m) => m.starred || m.adopted);

  const sys = [
    "你是云章智能组织总编兼观点拆解型视频编导。请把下述圆桌探讨实录收敛成「思维张力图谱 + 诚实拆解“为什么会这样”的 4 幕观点探讨口播稿」。",
    "零编造与深度探讨硬标准（编故事直接打回）：",
    "1. 【严禁编造事实】口播只能复述用户案头明确提到的现象，绝对禁止脑补用户没说过的画面、弹幕位置、人物表情或苦情生活桥段（如房贷短信、凌晨改表格、鼠标茧、加班拎外卖等）；没看过的原片一律不得假装亲眼所见；",
    "2. 【聚焦“为啥会这样”的探讨】全片 4 幕合计口播 170~250 字（35~48 秒），不写假大空抒情小品，而是带着观众一层层想明白背后的真原因：①第1幕 摆出真问题（35~50字：只用用户给出的事实引出反差，直接问“为什么大家会刷不配/会这样？”）；②第2幕 第一层原因（45~65字：从公认人物设定与世俗日常的反差拆开讲清）；③第3幕 深一层心理与语境（50~75字：点破评论区自嘲、跟风玩梗或安全退场的心理机制）；④第4幕 留给观众的思考落点（35~55字：不喊空洞正能量口号，客观把留下的问题或观察收住）；",
    "3. 彻底去 AI 味：严禁“不是……而是……”“没有……只有……”“不仅……更……”对称排比与生造学术黑话，用像朋友一起复盘讨论一样的平实口语讲述；",
    "4. 分镜画面（visual）必须诚实定位为「观点拆解辅助意象画面」（如古典文学书籍特写、象征性的双人对峙或极简光影隐喻、手写笔记分析框等），不要冒充原视频实拍切片。",
    "严格只输出合法 JSON 对象（不要 Markdown 代码块与多余文字）：",
    '{"consensus":["共识1","共识2"],"clashes":[{"topic":"核心交锋命题","sideA":"一方大白话主张","sideB":"对峙方大白话理由"}],"unresolvedQuestions":["还值得继续追问的事1"],"titleCandidates":["直击问题本质的标题1","标题2","标题3"],"hook":"一句直接抛出疑问的探讨开场（<=35字）","editorialOutline":["段落1","段落2","段落3","段落4"],"videoAngle":"全片最值得跟大家掰开揉碎探讨的真问题","videoSceneDrafts":[{"title":"第1幕 摆出真问题","visual":"紧扣主题的辅助意象画面（非虚构原片细节）","narration":"35~50字只基于已知事实引出疑问的开场","durationSec":9},{"title":"第2幕 拆第一层反差","visual":"人物意象或文学对照辅助画面","narration":"45~65字拆解反差从何而来","durationSec":11},{"title":"第3幕 剥开评论区心理","visual":"象征评论与思考情绪的极简意象画面","narration":"50~75字讲清自嘲/退场/玩梗等真实机制","durationSec":12},{"title":"第4幕 把问题留给大家","visual":"安静留白收尾意象画面","narration":"35~55字克制、坦诚、不喊口号的收束","durationSec":10}]}',
  ].join("\n");

  const prompt = [
    `思考主题：${params.thread.title}`,
    `原始案头：\n${params.thread.triggerNote}`,
    params.thread.videoBrief?.vlmSummary
      ? `实看视频画面简报：${params.thread.videoBrief.vlmSummary}`
      : "",
    starred.length
      ? `主持人重点标星/采纳观点：\n${starred.map((s) => `- ${s.authorName}: ${s.content}`).join("\n")}`
      : "",
    `完整圆桌实录：\n${formatTranscript(params.thread.messages)}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  const reply = await caller(prompt, sys, { tier: "strong", temperature: 0.3 });
  const text = reply?.text.trim();
  if (!text) {
    throw new Error("未检测到可用的对话模型服务，请先在「系统设置 → 模型中心」配置对话模型后重试");
  }
  const obj = extractJsonObject(text);
  if (!obj) {
    throw new Error("主持人提炼结果未能解析为结构化 JSON，请再试一次");
  }

  const clashes: TensionClashItem[] = Array.isArray(obj.clashes)
    ? obj.clashes
        .map((c, idx) => {
          const item = (c && typeof c === "object" ? c : {}) as Record<string, unknown>;
          return {
            id: `clash-${idx}`,
            topic: String(item.topic ?? "").trim(),
            sideA: String(item.sideA ?? "").trim(),
            sideB: String(item.sideB ?? "").trim(),
          };
        })
        .filter((c) => c.topic && (c.sideA || c.sideB))
        .slice(0, 4)
    : [];

  const tensions = clashes.length > 0
    ? clashes.map((c) => `${c.topic}：${c.sideA} vs ${c.sideB}`)
    : toStringList(obj.tensions, 4);

  const videoSceneDrafts: VideoSceneDraftItem[] = Array.isArray(obj.videoSceneDrafts)
    ? obj.videoSceneDrafts
        .map((s, idx) => {
          const item = (s && typeof s === "object" ? s : {}) as Record<string, unknown>;
          return {
            id: `vscene-${idx}`,
            title: String(item.title ?? `第 ${idx + 1} 幕`).trim(),
            visual: String(item.visual ?? "").trim(),
            narration: String(item.narration ?? "").trim(),
            durationSec: Math.max(2, Math.min(15, Number(item.durationSec) || 4)),
          };
        })
        .filter((s) => s.visual || s.narration)
        .slice(0, 6)
    : [];

  const videoVisualNotes =
    videoSceneDrafts.length > 0
      ? videoSceneDrafts.map((s) => `${s.title}（${s.durationSec}s）：${s.visual}｜${s.narration}`)
      : toStringList(obj.videoVisualNotes, 5);

  const consensus = toStringList(obj.consensus, 5);
  return {
    consensus,
    selectedConsensusIndices: consensus.map((_, i) => i),
    clashes,
    tensions,
    unresolvedQuestions: toStringList(obj.unresolvedQuestions, 4),
    titleCandidates: toStringList(obj.titleCandidates, 3),
    hook: String(obj.hook ?? "").trim() || params.thread.title,
    editorialOutline: toStringList(obj.editorialOutline, 6),
    videoAngle: String(obj.videoAngle ?? "").trim() || params.thread.triggerNote.slice(0, 60),
    videoSceneDrafts,
    videoVisualNotes,
    synthesizedAt: Date.now(),
    model: reply?.model || undefined,
  };
}
