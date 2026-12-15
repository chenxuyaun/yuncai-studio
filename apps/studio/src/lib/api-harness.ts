/** harness 引擎：下单、实时事件、模板目录。
 *
 * 桌面版走进程内引擎 commands（`engine-api.service` 分发）；
 * 浏览器预览回落 CLI 的 HTTP。服务启停/端口那套已删除 —— 引擎不再是独立进程。
 */
import { invoke, HARNESS_BASE, inTauri } from "./api-base";
import { engineFetch } from "./engine-api.service";

export interface HarnessOrderResult {
  run?: string;
  dir?: string;
  queued?: boolean;
  error?: string;
}

/**
 * 下单：把任务正文与工作区交给 harness。
 *
 * 任务正文里必须有 ```yaml acceptance 围栏块，否则 harness 会拒单；
 * 页面在提交前先校验一次，错误信息也是后端原样回来的那一句。
 */
export async function harnessOrder(params: {
  goal: string;
  workspace: string;
  maxRounds: number;
}): Promise<HarnessOrderResult> {
  if (!inTauri) {
    return { error: "浏览器预览里不能下单：请在云章桌面版里提交订单。" };
  }
  return invoke<HarnessOrderResult>("harness_order", {
    goal: params.goal,
    workspace: params.workspace,
    maxRounds: params.maxRounds,
  });
}

/** `/api/live` 实际返回的形状（Rust 版 harness，字段可空）。 */
export interface HarnessLiveRound {
  n?: number | null;
  verdict?: string | null;
  seconds?: number | null;
  summary?: string | null;
}

export interface HarnessLive {
  run_id?: string | null;
  rounds_started?: number | null;
  max_rounds?: number | null;
  last_round?: HarnessLiveRound | null;
  outcome?: string | null;
  executing?: number | null;
}

/**
 * 实时进度：Tauri 走 `harness_live` 命令（进程内读账本），浏览器预览回落 fetch。
 * 两者返回的是同一个对象（后端原样透传 harness 的 JSON）。
 */
export async function harnessLive(dir: string): Promise<HarnessLive | null> {
  if (inTauri) return invoke<HarnessLive>("harness_live", { dir });
  const res = await fetch(`${HARNESS_BASE}/api/live?dir=${encodeURIComponent(dir)}`);
  if (!res.ok) return null;
  return (await res.json()) as HarnessLive;
}

/** 模板库的一条模板（category 是服务端给的字符串）。 */
export interface HarnessTemplate {
  id: string;
  category: string;
  title: string;
  summary: string;
  body: string;
}

export interface HarnessTemplateCatalog {
  categories: string[];
  templates: HarnessTemplate[];
}

/**
 * 任务模板库。
 *
 * 拿不到（浏览器预览没起 CLI、形状不对、模板为空）一律返回 null ——
 * 调用方据此回退内置的 ORDER_TEMPLATES，并在面板里注明「本地模板（服务端不可用）」。
 */
export async function harnessTemplates(): Promise<HarnessTemplateCatalog | null> {
  try {
    const res = await engineFetch("/api/templates");
    if (!res.ok) return null;
    const data = (await res.json()) as { categories?: unknown; templates?: unknown };
    if (!Array.isArray(data.templates)) return null;
    const templates: HarnessTemplate[] = [];
    for (const raw of data.templates) {
      const item = raw as Record<string, unknown>;
      if (typeof item.id !== "string" || typeof item.body !== "string") continue;
      templates.push({
        id: item.id,
        category: typeof item.category === "string" ? item.category : "",
        title: typeof item.title === "string" && item.title ? item.title : item.id,
        summary: typeof item.summary === "string" ? item.summary : "",
        body: item.body,
      });
    }
    if (templates.length === 0) return null;
    const categories: string[] = [];
    const seen = new Set<string>();
    const declared = Array.isArray(data.categories)
      ? data.categories.filter((value): value is string => typeof value === "string")
      : [];
    for (const category of [...declared, ...templates.map((template) => template.category)]) {
      if (!category || seen.has(category)) continue;
      seen.add(category);
      categories.push(category);
    }
    return { categories, templates };
  } catch {
    return null;
  }
}
