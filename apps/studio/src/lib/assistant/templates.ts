/**
 * 流程模板（第七节 + M2-6：明确、可解释、可删的用户记忆）。
 *
 * 一条模板 = 用户起名的计划参数集（秒数/张数/挑几张/标题），面板可保存当前参数为模板、
 * 按名字应用、删除。每条带来源与更新时间；删除模板只删记忆本身，
 * 不碰历史作品、审计账本与任何产物文件。
 *
 * 口径：按名字应用只做**精确同名**匹配——含糊的输入不猜，直接问用户选哪个。
 * 纯格式层不 import Tauri，node 可直接断言；读写盘在 templates-store.ts。
 */
export const TEMPLATES_VERSION = 1;
/** 模板条数上限：够用且有界（§9 事件/列表有界），超过提示删旧再存。 */
export const TEMPLATES_LIMIT = 20;

export interface FlowTemplate {
  /** 模板 id：tpl-<base36 时间戳>-<序号>；改名不变 id。 */
  id: string;
  /** 模板名（≤20 字，作为「精确同名」应用的依据）。 */
  name: string;
  /** 成片秒数（1–60）。 */
  seconds: number;
  /** 变体张数（1–4）。 */
  variants: number;
  /** 合成时挑几张（1–variants）。 */
  pick: number;
  /** 标题（可空 = 不加片头卡）。 */
  title?: string;
  /** 来源（v1 只有用户保存；留好扩展位，不做不透明记忆）。 */
  source: "user";
  createdAt: number;
  updatedAt: number;
}

export interface FlowTemplateStore {
  version: number;
  updatedAt: number;
  templates: FlowTemplate[];
}

let templateSequence = 0;

/** 新模板 id（node/浏览器都有；不为美观引入依赖）。 */
export function newTemplateId(): string {
  templateSequence += 1;
  return `tpl-${Date.now().toString(36)}-${templateSequence}`;
}

function clamp(value: unknown, min: number, max: number): number | undefined {
  const number = typeof value === "number" && Number.isFinite(value) ? Math.round(value) : NaN;
  if (Number.isNaN(number)) return undefined;
  return Math.max(min, Math.min(max, number));
}

function templateName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.trim().slice(0, 20);
  return name || undefined;
}

/** 单条模板的宽松清洗：字段坏就丢字段，id/名/数字不成形就丢整条（不猜）。 */
function parseTemplate(value: unknown): FlowTemplate | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const id = typeof raw.id === "string" && raw.id.startsWith("tpl-") ? raw.id : undefined;
  const name = templateName(raw.name);
  if (!id || !name) return null;
  const seconds = clamp(raw.seconds, 1, 60);
  const variants = clamp(raw.variants, 1, 4);
  if (seconds === undefined || variants === undefined) return null;
  const pick = clamp(raw.pick, 1, variants) ?? 1;
  const title = templateName(raw.title);
  const createdAt = typeof raw.createdAt === "number" ? raw.createdAt : Date.now();
  const updatedAt = typeof raw.updatedAt === "number" ? raw.updatedAt : createdAt;
  return {
    id,
    name,
    seconds,
    variants,
    pick,
    ...(title ? { title } : {}),
    source: "user",
    createdAt,
    updatedAt,
  };
}

/** 解析；版本不符/坏 JSON 一律 null；坏条目丢掉，好条目保留（不猜、不迁移未知版本）。 */
export function parseTemplates(text: string | null): FlowTemplateStore | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text) as Partial<FlowTemplateStore>;
    if (value.version !== TEMPLATES_VERSION) return null;
    const templates = Array.isArray(value.templates)
      ? value.templates
          .map(parseTemplate)
          .filter((item): item is FlowTemplate => item !== null)
          .slice(0, TEMPLATES_LIMIT)
      : [];
    return {
      version: TEMPLATES_VERSION,
      updatedAt: typeof value.updatedAt === "number" ? value.updatedAt : Date.now(),
      templates,
    };
  } catch {
    return null;
  }
}

export function serializeTemplates(store: FlowTemplateStore): string {
  return JSON.stringify({ ...store, version: TEMPLATES_VERSION });
}

export function emptyTemplateStore(): FlowTemplateStore {
  return { version: TEMPLATES_VERSION, updatedAt: Date.now(), templates: [] };
}

/** 精确同名查找（不 trim 大小写把戏、不做模糊匹配——含糊就交给用户选）。 */
export function findTemplateByName(
  store: FlowTemplateStore,
  name: string,
): FlowTemplate | undefined {
  const key = name.trim();
  return store.templates.find((item) => item.name === key);
}

export interface TemplateInput {
  name: string;
  seconds: number;
  variants: number;
  pick: number;
  title?: string;
}

/**
 * 保存/更新：同名（精确）→ 原地更新（保留 id/createdAt，更新时间刷新）；
 * 新名 → 追加；超上限 → 拒绝并说明（让用户删旧，不静默挤掉）。
 */
export function upsertTemplate(
  store: FlowTemplateStore,
  input: TemplateInput,
): { store: FlowTemplateStore; ok: boolean; reason?: string } {
  const name = templateName(input.name);
  if (!name) return { store, ok: false, reason: "模板名不能为空（≤20 字）" };
  const seconds = clamp(input.seconds, 1, 60);
  const variants = clamp(input.variants, 1, 4);
  if (seconds === undefined || variants === undefined) {
    return { store, ok: false, reason: "秒数要在 1–60、张数要在 1–4" };
  }
  const pick = clamp(input.pick, 1, variants) ?? 1;
  const title = templateName(input.title);
  const existing = findTemplateByName(store, name);
  const now = Date.now();
  if (existing) {
    // 更新 = 整份快照替换（没带的字段就清掉，面板「保存模板」存的是什么就是什么）；
    // 只有 id/createdAt/来源保留（身份不变）。
    const templates = store.templates.map((item) =>
      item.id === existing.id
        ? {
            id: item.id,
            name,
            seconds,
            variants,
            pick,
            ...(title ? { title } : {}),
            source: item.source,
            createdAt: item.createdAt,
            updatedAt: now,
          }
        : item,
    );
    return { store: { ...store, updatedAt: now, templates }, ok: true };
  }
  if (store.templates.length >= TEMPLATES_LIMIT) {
    return {
      store,
      ok: false,
      reason: `模板已有 ${TEMPLATES_LIMIT} 条（上限）：先删一条不用的再存`,
    };
  }
  const next: FlowTemplate = {
    id: newTemplateId(),
    name,
    seconds,
    variants,
    pick,
    ...(title ? { title } : {}),
    source: "user",
    createdAt: now,
    updatedAt: now,
  };
  return {
    store: { ...store, updatedAt: now, templates: [...store.templates, next] },
    ok: true,
  };
}

/** 删除模板：只删这条记忆；历史作品、审计、产物一概不碰。id 不存在时原样返回（幂等）。 */
export function deleteTemplate(
  store: FlowTemplateStore,
  id: string,
): FlowTemplateStore {
  const now = Date.now();
  return {
    ...store,
    updatedAt: now,
    templates: store.templates.filter((item) => item.id !== id),
  };
}

/**
 * 计划输入里没写的字段用模板补；写了的以用户当次输入为准（与偏好同语义）。
 * 模板里的 title 只有在用户没给标题时才生效；模板 title 为空也允许（= 不加片头卡）。
 */
export function applyTemplate<T extends { seconds?: number; variants?: number; pick?: number; title?: string }>(
  input: T,
  template: FlowTemplate | null | undefined,
): T {
  if (!template) return input;
  const next = { ...input };
  if (next.seconds === undefined) next.seconds = template.seconds;
  if (next.variants === undefined) next.variants = template.variants;
  if (next.pick === undefined) next.pick = template.pick;
  if (next.title === undefined && template.title !== undefined) next.title = template.title;
  return next;
}

/**
 * 从一句话里取「名字」并**精确**匹配模板（如「用『我的30秒』做一张」）。
 * 没有引号或没命中都返回 null——含糊的输入不猜，交给澄清流程。
 * （只用「」引号：产品语言是中文，契约写死在这里，不搞多引号启发式。）
 */
export function findTemplateMention(
  text: string,
  templates: FlowTemplate[],
): FlowTemplate | null {
  const match = text.match(/[「]([^」]{1,20})[」]/);
  if (!match) return null;
  const name = match[1].trim();
  if (!name) return null;
  return templates.find((item) => item.name === name) ?? null;
}
