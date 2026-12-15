/**
 * Creation ADE 频道人设与规则宪法（借鉴 Traycer AGENTS.md / Paradev Workspace Rules）。
 * 一次配置频道受众、口吻、开头纪律与禁用词，自动注入所有采编撰稿与审校质检流程。
 */

export interface ChannelRulesProfile {
  id: string;
  name: string;
  audience: string;
  tone: string;
  hookRule: string;
  forbiddenWords: string[];
  extraDirective: string;
  updatedAt: number;
}

export const CHANNEL_RULES_STORAGE_KEY = "yuncai:channel-rules-profile:v1";

export const BUILTIN_CHANNEL_PRESETS: ChannelRulesProfile[] = [
  {
    id: "depth-editorial",
    name: "深度纪实 · 宏观视野",
    audience: "关注社会趋势、城市观察与产业变化的 25–40 岁读者",
    tone: "克制、冷静、有画面感，像纪录片旁白而非情绪喊麦",
    hookRule: "前 3 秒用具体时间/数字或反直觉现象切入，不问空泛反问句",
    forbiddenWords: ["家人们", "绝绝子", "情绪出口", "建议收藏", "抄作业", "闭环", "赋能"],
    extraDirective: "每段至少保留 1 个可验证的现实细节（地名、时间、具体动作），结尾留白不喊口号。",
    updatedAt: 0,
  },
  {
    id: "workplace-practical",
    name: "职场效率 · 干货拆解",
    audience: "一线打工人、产品/运营/创业者与 AI 效率工具使用者",
    tone: "干脆利落、少废话、给可落地的步骤与真实对比",
    hookRule: "开头直接抛痛点成本（省多少时间/踩什么坑），3 秒内亮结论",
    forbiddenWords: ["颠覆", "天花板", "月入过万", "躺赚", "必须点赞", "不转不是"],
    extraDirective: "避免空泛鸡汤，优先讲清楚「具体怎么做、边界在哪里、什么场景不适用」。",
    updatedAt: 0,
  },
  {
    id: "lifestyle-aesthetic",
    name: "生活美学 · 轻杂志笔记",
    audience: "小红书高审美用户，关注居家、旅行、摄影与日常质感",
    tone: "松弛真诚、像朋友分享私藏体验，拒绝硬广腔与堆砌形容词",
    hookRule: "用具体感官画面开场（光线、气味、声音或一件小事）",
    forbiddenWords: ["全网第一", "秒杀一切", "加微信", "私信领", "震撼来袭", "值得注意的是"],
    extraDirective: "多写个人真实感受与细节取舍，控制短句节奏，方便配杂志感空镜。",
    updatedAt: 0,
  },
];

export function getDefaultChannelRules(): ChannelRulesProfile {
  return { ...BUILTIN_CHANNEL_PRESETS[0], forbiddenWords: [...BUILTIN_CHANNEL_PRESETS[0].forbiddenWords] };
}

export function loadChannelRules(): ChannelRulesProfile {
  try {
    const raw = localStorage.getItem(CHANNEL_RULES_STORAGE_KEY);
    if (!raw) return getDefaultChannelRules();
    const parsed = JSON.parse(raw) as Partial<ChannelRulesProfile>;
    if (!parsed || typeof parsed.name !== "string") return getDefaultChannelRules();
    return {
      id: parsed.id || "custom",
      name: parsed.name.trim() || "自定义频道规则",
      audience: (parsed.audience ?? "").trim(),
      tone: (parsed.tone ?? "").trim(),
      hookRule: (parsed.hookRule ?? "").trim(),
      forbiddenWords: Array.isArray(parsed.forbiddenWords)
        ? parsed.forbiddenWords.map((w) => String(w).trim()).filter(Boolean)
        : [],
      extraDirective: (parsed.extraDirective ?? "").trim(),
      updatedAt: Number(parsed.updatedAt) || Date.now(),
    };
  } catch {
    return getDefaultChannelRules();
  }
}

export function saveChannelRules(profile: ChannelRulesProfile): ChannelRulesProfile {
  const normalized: ChannelRulesProfile = {
    ...profile,
    name: profile.name.trim() || "自定义频道规则",
    audience: profile.audience.trim(),
    tone: profile.tone.trim(),
    hookRule: profile.hookRule.trim(),
    forbiddenWords: Array.from(
      new Set(profile.forbiddenWords.map((w) => w.trim()).filter(Boolean)),
    ),
    extraDirective: profile.extraDirective.trim(),
    updatedAt: Date.now(),
  };
  try {
    localStorage.setItem(CHANNEL_RULES_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // ignore storage errors in headless tests
  }
  return normalized;
}

export function formatChannelRulesForPrompt(profile: ChannelRulesProfile | null | undefined): string {
  if (!profile) return "";
  const lines: string[] = [];
  if (profile.name) lines.push(`频道定位：${profile.name}`);
  if (profile.audience) lines.push(`目标受众：${profile.audience}`);
  if (profile.tone) lines.push(`口吻风格：${profile.tone}`);
  if (profile.hookRule) lines.push(`开头纪律：${profile.hookRule}`);
  if (profile.forbiddenWords.length > 0) {
    lines.push(`频道禁用词（严禁出现）：${profile.forbiddenWords.join("、")}`);
  }
  if (profile.extraDirective) lines.push(`额外写作宪法：${profile.extraDirective}`);
  return lines.length > 0 ? `【频道人设宪法（CREATOR_RULES）】：\n${lines.join("\n")}` : "";
}
