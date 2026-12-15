/**
 * 手绘风 Handraw 本地状态库：12 套官方开箱配方 + 用户自定义配方（含导入导出）
 * + 自定义画风/图型（MY-S-* / MY-L-*）+ 作品与版本时间线（含批注历史）。
 */
import { FREE_LAYOUT_ID, HANDRAW_STYLES } from "../../saios/pages/toolkit/handraw/handraw-resources";
import type {
  CustomHandrawLayout,
  CustomHandrawStyle,
  HandrawAnnotationPin,
  HandrawCustomResources,
  HandrawRecipe,
  HandrawRecipeConfig,
  HandrawWork,
  HandrawWorkVersion,
} from "./handraw-types";

const RECIPES_KEY = "yuncai.handraw.recipes.v2";
const CUSTOM_RES_KEY = "yuncai.handraw.custom-resources.v2";
const WORKS_KEY = "yuncai.handraw.works.v2";
const DRAFT_KEY = "yuncai.handraw.active-draft.v2";

export function defaultRecipeConfig(): HandrawRecipeConfig {
  return {
    styleId: HANDRAW_STYLES[0]?.id ?? "FA-002",
    style2Id: "",
    layoutId: FREE_LAYOUT_ID,
    colorIds: [],
    toneId: "",
    ratio: "3:4",
    mode: "pure-image",
    mood: "",
    whitespace: "",
    redraw: false,
    useReferenceIsolation: false,
    subject: "",
    text: "",
    extra: "",
    language: "auto",
  };
}

/** 12 套经过 v2.0.0 目录核验的开箱常用配方。 */
export const OFFICIAL_RECIPES: HandrawRecipe[] = [
  {
    id: "official-wechat-cover",
    name: "公众号头条封面",
    description: "法式社论线条 + 柔灰暖纸调，2.35:1 宽画幅自带留白呼吸感",
    category: "自媒体封面",
    official: true,
    createdAt: 1,
    config: {
      ...defaultRecipeConfig(),
      styleId: "FA-002",
      layoutId: FREE_LAYOUT_ID,
      colorIds: ["C-10", "C-30"],
      toneId: "T-04",
      ratio: "2.35:1",
      mode: "pure-image",
      mood: "诗意克制",
      whitespace: "大面积留白",
    },
  },
  {
    id: "official-xhs-card",
    name: "小红书知识卡片",
    description: "上文下图社媒卡 + 颗粒感蓝橙中国社论风，适合干货首图",
    category: "社媒图文",
    official: true,
    createdAt: 2,
    config: {
      ...defaultRecipeConfig(),
      styleId: "FE-006",
      layoutId: "SC-001",
      colorIds: ["C-01", "C-26"],
      toneId: "T-13",
      ratio: "3:4",
      mode: "graphic-text",
      mood: "松弛疗愈",
      whitespace: "均衡透气",
    },
  },
  {
    id: "official-four-panel-comic",
    name: "四格轻幽默漫画",
    description: "极简冷面吐槽线条 + 四格起承转合分镜，讲清一个生活段子",
    category: "漫画分镜",
    official: true,
    createdAt: 3,
    config: {
      ...defaultRecipeConfig(),
      styleId: "FA-018",
      layoutId: "SB-002",
      colorIds: ["C-30", "C-31"],
      toneId: "T-01",
      ratio: "1:1",
      mode: "graphic-text",
      mood: "轻幽默吐槽",
      whitespace: "均衡透气",
    },
  },
  {
    id: "official-storybook-watercolor",
    name: "古典童话水彩绘本",
    description: "细腻博物水彩 + 鼠尾草暖绿，适合故事插图与儿童绘本",
    category: "绘本插画",
    official: true,
    createdAt: 4,
    config: {
      ...defaultRecipeConfig(),
      styleId: "FB-007",
      layoutId: FREE_LAYOUT_ID,
      colorIds: ["C-10"],
      toneId: "T-04",
      ratio: "4:3",
      mode: "pure-image",
      mood: "怀旧温暖",
      whitespace: "均衡透气",
    },
  },
  {
    id: "official-drama-dark-cel",
    name: "短剧暗调赛璐珞分镜",
    description: "80 年代复古赛璐珞 + 电影戏剧光影，直接可设为云章剧集视觉风格",
    category: "影视短剧",
    official: true,
    createdAt: 5,
    config: {
      ...defaultRecipeConfig(),
      styleId: "FG-001",
      style2Id: "FE-007",
      layoutId: FREE_LAYOUT_ID,
      colorIds: ["C-31", "C-15"],
      toneId: "T-11",
      ratio: "16:9",
      mode: "pure-image",
      mood: "冷峻悬疑",
    },
  },
  {
    id: "official-fantasy-anime-drama",
    name: "史诗奇幻手绘动画",
    description: "经典 80-90 年代手绘奇幻赛璐珞 + 胶片颗粒，适合异世界重生剧集",
    category: "影视短剧",
    official: true,
    createdAt: 6,
    config: {
      ...defaultRecipeConfig(),
      styleId: "FG-003",
      layoutId: FREE_LAYOUT_ID,
      colorIds: ["C-01", "C-15"],
      toneId: "T-14",
      ratio: "16:9",
      mode: "pure-image",
      mood: "沉静孤寂",
    },
  },
  {
    id: "official-infographic-pyramid",
    name: "信息图科普金字塔",
    description: "现代主义拼贴手绘 + 金字塔图标信息图，一图讲清复杂概念",
    category: "信息图表",
    official: true,
    createdAt: 7,
    config: {
      ...defaultRecipeConfig(),
      styleId: "FC-010",
      layoutId: "IG-001",
      colorIds: ["C-01", "C-26"],
      toneId: "T-07",
      ratio: "3:4",
      mode: "graphic-text",
      whitespace: "均衡透气",
    },
  },
  {
    id: "official-jp-quiet-essay",
    name: "日系低饱和散文插画",
    description: "低饱和安静日系社论笔触 + 柔灰调，适合书评、播客与长文插图",
    category: "文章配图",
    official: true,
    createdAt: 8,
    config: {
      ...defaultRecipeConfig(),
      styleId: "FD-002",
      layoutId: FREE_LAYOUT_ID,
      colorIds: ["C-30", "C-31"],
      toneId: "T-16",
      ratio: "3:2",
      mode: "pure-image",
      mood: "诗意克制",
      whitespace: "大面积留白",
    },
  },
  {
    id: "official-gothic-crosshatch",
    name: "维多利亚钢笔暗黑童话",
    description: "精密交叉排线版画感 + 高反差，适合悬疑/怪谈/黑色幽默主题",
    category: "绘本插画",
    official: true,
    createdAt: 9,
    config: {
      ...defaultRecipeConfig(),
      styleId: "FA-006",
      layoutId: FREE_LAYOUT_ID,
      colorIds: ["C-31"],
      toneId: "T-06",
      ratio: "2:3",
      mode: "pure-image",
      mood: "冷峻悬疑",
    },
  },
  {
    id: "official-felt-puppet",
    name: "毛毡织物定格微缩",
    description: "触感毛毡针织偶人 + 柔和暖光，治愈系情绪壁纸与头像首选",
    category: "治愈立体",
    official: true,
    createdAt: 10,
    config: {
      ...defaultRecipeConfig(),
      styleId: "FF-003",
      layoutId: FREE_LAYOUT_ID,
      colorIds: ["C-22", "C-30"],
      toneId: "T-04",
      ratio: "1:1",
      mode: "pure-image",
      mood: "童趣奇幻",
    },
  },
  {
    id: "official-ip-turnaround",
    name: "原创 IP 三视图基准",
    description: "鲜明 2D 动画角色设定 + 角色三视图布局，建立统一形象资产",
    category: "IP 设定",
    official: true,
    createdAt: 11,
    config: {
      ...defaultRecipeConfig(),
      styleId: "FF-002",
      layoutId: "IP-002",
      colorIds: [],
      toneId: "T-02",
      ratio: "16:9",
      mode: "graphic-text",
    },
  },
  {
    id: "official-loose-ink-poster",
    name: "自由水墨海报",
    description: "松弛飞白墨线 + 朱砂点缀 + 海报主视觉留白构图",
    category: "海报视觉",
    official: true,
    createdAt: 12,
    config: {
      ...defaultRecipeConfig(),
      styleId: "FH-002",
      layoutId: FREE_LAYOUT_ID,
      colorIds: ["C-15", "C-30"],
      toneId: "T-05",
      ratio: "3:4",
      mode: "poster",
      mood: "诗意克制",
      whitespace: "大面积留白",
    },
  },
];

function safeReadJson<T>(key: string, fallback: T): T {
  if (typeof localStorage === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function safeWriteJson(key: string, value: unknown): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 写入配额满时不阻断交互
  }
}

// ── 配方存取与 JSON 导入导出 ─────────────────────────────────────────────

export function readUserRecipes(): HandrawRecipe[] {
  const list = safeReadJson<HandrawRecipe[]>(RECIPES_KEY, []);
  if (!Array.isArray(list)) return [];
  return list
    .filter((item) => item && typeof item.id === "string" && typeof item.name === "string" && item.config)
    .map((item) => ({
      ...item,
      official: false,
      config: { ...defaultRecipeConfig(), ...item.config },
    }))
    .sort((a, b) => b.createdAt - a.createdAt);
}

export function listAllRecipes(): HandrawRecipe[] {
  return [...readUserRecipes(), ...OFFICIAL_RECIPES];
}

export function saveUserRecipe(input: {
  id?: string;
  name: string;
  description?: string;
  category?: string;
  config: HandrawRecipeConfig;
}): HandrawRecipe[] {
  const name = input.name.trim();
  if (!name) return readUserRecipes();
  const next: HandrawRecipe = {
    id: input.id ?? `recipe-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name,
    description: (input.description ?? "").trim() || "我的自定义手绘配方",
    category: (input.category ?? "").trim() || "我的配方",
    official: false,
    createdAt: Date.now(),
    config: { ...defaultRecipeConfig(), ...input.config },
  };
  const rest = readUserRecipes().filter((r) => r.id !== next.id);
  const updated = [next, ...rest].slice(0, 80);
  safeWriteJson(RECIPES_KEY, updated);
  return updated;
}

export function deleteUserRecipe(id: string): HandrawRecipe[] {
  const updated = readUserRecipes().filter((r) => r.id !== id);
  safeWriteJson(RECIPES_KEY, updated);
  return updated;
}

export function exportRecipesJson(recipes: HandrawRecipe[]): string {
  return JSON.stringify(
    {
      schema: "yuncai-handraw-recipes/v1",
      exportedAt: new Date().toISOString(),
      recipes: recipes.map((r) => ({
        name: r.name,
        description: r.description,
        category: r.category,
        config: r.config,
      })),
    },
    null,
    2,
  );
}

export function importRecipesJson(raw: string): { added: number; recipes: HandrawRecipe[] } {
  const parsed = JSON.parse(raw) as unknown;
  const items: unknown[] = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as { recipes?: unknown[] }).recipes)
      ? (parsed as { recipes: unknown[] }).recipes
      : [];
  let added = 0;
  let current = readUserRecipes();
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Partial<HandrawRecipe>;
    if (typeof obj.name !== "string" || !obj.name.trim() || !obj.config || typeof obj.config !== "object") {
      continue;
    }
    current = saveUserRecipe({
      name: obj.name.trim(),
      description: typeof obj.description === "string" ? obj.description : "导入的配方",
      category: typeof obj.category === "string" ? obj.category : "导入配方",
      config: { ...defaultRecipeConfig(), ...obj.config },
    });
    added++;
  }
  return { added, recipes: current };
}

// ── 自定义画风 MY-S-* 与自定义图型 MY-L-* ─────────────────────────────────

export function readCustomResources(): HandrawCustomResources {
  const data = safeReadJson<Partial<HandrawCustomResources>>(CUSTOM_RES_KEY, {});
  return {
    styles: Array.isArray(data.styles) ? data.styles : [],
    layouts: Array.isArray(data.layouts) ? data.layouts : [],
  };
}

function nextCustomId(prefix: "MY-S-" | "MY-L-", existingIds: string[]): string {
  let max = 0;
  for (const id of existingIds) {
    const m = id.match(new RegExp(`^${prefix}(\\d+)$`, "i"));
    if (m) max = Math.max(max, Number.parseInt(m[1], 10));
  }
  return `${prefix}${String(max + 1).padStart(3, "0")}`;
}

export function upsertCustomStyle(
  input: Omit<CustomHandrawStyle, "id" | "createdAt"> & { id?: string },
): { saved: CustomHandrawStyle; all: HandrawCustomResources } {
  const all = readCustomResources();
  const id = input.id?.trim() || nextCustomId("MY-S-", all.styles.map((s) => s.id));
  const saved: CustomHandrawStyle = {
    id,
    name: input.name.trim() || id,
    category: input.category.trim() || "我的自定义",
    reference: input.reference.trim() || "个人风格库",
    traitsZh: input.traitsZh.trim(),
    traitsEn: (input.traitsEn || "").trim(),
    previewImage: input.previewImage,
    createdAt: Date.now(),
  };
  const next: HandrawCustomResources = {
    ...all,
    styles: [saved, ...all.styles.filter((s) => s.id !== id)],
  };
  safeWriteJson(CUSTOM_RES_KEY, next);
  return { saved, all: next };
}

export function deleteCustomStyle(id: string): HandrawCustomResources {
  const all = readCustomResources();
  const next: HandrawCustomResources = {
    ...all,
    styles: all.styles.filter((s) => s.id !== id),
  };
  safeWriteJson(CUSTOM_RES_KEY, next);
  return next;
}

export function upsertCustomLayout(
  input: Omit<CustomHandrawLayout, "id" | "createdAt"> & { id?: string },
): { saved: CustomHandrawLayout; all: HandrawCustomResources } {
  const all = readCustomResources();
  const id = input.id?.trim() || nextCustomId("MY-L-", all.layouts.map((l) => l.id));
  const saved: CustomHandrawLayout = {
    id,
    name: input.name.trim() || id,
    category: input.category.trim() || "我的图型",
    promptZh: input.promptZh.trim(),
    promptEn: (input.promptEn || "").trim(),
    createdAt: Date.now(),
  };
  const next: HandrawCustomResources = {
    ...all,
    layouts: [saved, ...all.layouts.filter((l) => l.id !== id)],
  };
  safeWriteJson(CUSTOM_RES_KEY, next);
  return { saved, all: next };
}

export function deleteCustomLayout(id: string): HandrawCustomResources {
  const all = readCustomResources();
  const next: HandrawCustomResources = {
    ...all,
    layouts: all.layouts.filter((l) => l.id !== id),
  };
  safeWriteJson(CUSTOM_RES_KEY, next);
  return next;
}

// ── 作品与版本时间线（v1 / v2 / v3 + 批注记录） ───────────────────────────

export function readHandrawWorks(): HandrawWork[] {
  const list = safeReadJson<HandrawWork[]>(WORKS_KEY, []);
  if (!Array.isArray(list)) return [];
  return list
    .filter((w) => w && typeof w.id === "string" && Array.isArray(w.versions) && w.versions.length > 0)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function createHandrawWork(input: {
  title: string;
  theme: string;
  sourceTab: HandrawWork["sourceTab"];
  recipe: HandrawRecipeConfig;
  tags: string;
  jobId: string;
  imagePath: string;
  prompt: string;
}): { work: HandrawWork; works: HandrawWork[] } {
  const now = Date.now();
  const work: HandrawWork = {
    id: `hw-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    title: input.title.trim() || input.theme.trim().slice(0, 24) || "手绘作品",
    theme: input.theme.trim(),
    sourceTab: input.sourceTab,
    recipe: { ...defaultRecipeConfig(), ...input.recipe },
    tags: input.tags,
    starred: false,
    createdAt: now,
    updatedAt: now,
    versions: [
      {
        version: 1,
        jobId: input.jobId,
        imagePath: input.imagePath,
        prompt: input.prompt,
        note: "初版生成",
        createdAt: now,
      },
    ],
  };
  const works = [work, ...readHandrawWorks()].slice(0, 120);
  safeWriteJson(WORKS_KEY, works);
  return { work, works };
}

export function appendHandrawWorkVersion(
  workId: string,
  versionInput: {
    jobId: string;
    imagePath: string;
    prompt: string;
    note: string;
    annotations?: HandrawAnnotationPin[];
  },
): { work?: HandrawWork; works: HandrawWork[] } {
  const now = Date.now();
  let updatedWork: HandrawWork | undefined;
  const works = readHandrawWorks().map((w) => {
    if (w.id !== workId) return w;
    const nextVersionNum = w.versions.reduce((max, v) => Math.max(max, v.version), 0) + 1;
    const nextVer: HandrawWorkVersion = {
      version: nextVersionNum,
      jobId: versionInput.jobId,
      imagePath: versionInput.imagePath,
      prompt: versionInput.prompt,
      note: versionInput.note.trim() || `批注改图 v${nextVersionNum}`,
      annotations: versionInput.annotations,
      createdAt: now,
    };
    updatedWork = {
      ...w,
      updatedAt: now,
      versions: [...w.versions, nextVer],
    };
    return updatedWork;
  });
  safeWriteJson(WORKS_KEY, works);
  return { work: updatedWork, works };
}

export function toggleHandrawWorkStar(workId: string): HandrawWork[] {
  const works = readHandrawWorks().map((w) => (w.id === workId ? { ...w, starred: !w.starred } : w));
  safeWriteJson(WORKS_KEY, works);
  return works;
}

export function deleteHandrawWork(workId: string): HandrawWork[] {
  const works = readHandrawWorks().filter((w) => w.id !== workId);
  safeWriteJson(WORKS_KEY, works);
  return works;
}

// ── 活动草稿持久化 ────────────────────────────────────────────────────────

export interface HandrawActiveDraft {
  theme: string;
  config: HandrawRecipeConfig;
}

export function readActiveHandrawDraft(): HandrawActiveDraft {
  const saved = safeReadJson<Partial<HandrawActiveDraft>>(DRAFT_KEY, {});
  return {
    theme: typeof saved.theme === "string" ? saved.theme : "",
    config: { ...defaultRecipeConfig(), ...(saved.config ?? {}) },
  };
}

export function saveActiveHandrawDraft(draft: HandrawActiveDraft): void {
  safeWriteJson(DRAFT_KEY, draft);
}
