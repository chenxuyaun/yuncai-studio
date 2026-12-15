import { invoke, inTauri } from "./api-base";
import { saiosRpc } from "../saios/saios-api";

/** 图库条目（与服务器 `/muse/assets/resources/index.json` 字段一致）。 */
export type ResourceEntry = {
  id: string;
  title: string;
  cat: string;
  kind: string;
  /** 相对地址：`/api/resources/file?source=…&variant=thumb&path=…` */
  thumb: string;
  /** 相对地址：同上，variant=full */
  full: string;
};

/** 拉索引（6000+ 条）。浏览器预览里没有 Tauri 命令，如实返回空数组。 */
export async function resourceIndex(): Promise<ResourceEntry[]> {
  if (!inTauri) return [];
  return invoke<ResourceEntry[]>("resource_index");
}

/**
 * 下载一张资源图到本地资产目录，返回本地绝对路径。
 * 为什么要下载：前端 CSP 不允许外链图片，且创作台把参考图当本地文件用。
 */
export async function resourceFetchImage(relative: string): Promise<string> {
  if (!inTauri) throw new Error("浏览器预览不能下载图库图片");
  return invoke<string>("resource_fetch_image", { relative });
}

/** 图库里有哪些分类（按出现顺序去重，保持服务器顺序）。 */
export function resourceCategories(entries: ResourceEntry[]): { cat: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    const cat = entry.cat || "未分类";
    counts.set(cat, (counts.get(cat) ?? 0) + 1);
  }
  return [...counts.entries()].map(([cat, count]) => ({ cat, count }));
}

/** 按分类过滤 + 关键字搜索（标题/编号，大小写不敏感）。 */
export function filterResources(
  entries: ResourceEntry[],
  options: { cat?: string | null; text?: string } = {},
): ResourceEntry[] {
  const text = (options.text ?? "").trim().toLowerCase();
  return entries.filter((entry) => {
    if (options.cat && (entry.cat || "未分类") !== options.cat) return false;
    if (!text) return true;
    return (
      entry.title.toLowerCase().includes(text) || entry.id.toLowerCase().includes(text)
    );
  });
}

/** 站点根：图库缩略图直连它（CSP 的 img-src 已限定到该域名）。 */
export const RESOURCE_SITE = "https://yuncai.site";

/**
 * 相对地址 → 绝对地址。
 *
 * 索引里**混着三种形态**，前缀各不相同（真机踩过：创作资料 278 张全白）：
 * - `/api/resources/file?...` → 走 API 基址 `{site}/muse-api`（nginx 剥前缀转 openmuse）
 * - `/handraw/001.webp`       → 走静态根 `{site}/muse/assets`（与索引 `…/muse/assets/resources/index.json` 同根）
 * - `/resources/docs/x.md`    → 同样走 `{site}/muse/assets`
 *
 * 判据只有一条：以 `/api/` 开头才算 API 路径，其余一律按静态资源。
 */
export function absoluteResourceUrl(relative: string): string {
  if (!relative) return "";
  if (/^https?:\/\//i.test(relative)) return relative;
  const path = relative.startsWith("/") ? relative : `/${relative}`;
  const base = path.startsWith("/api/") ? `${RESOURCE_SITE}/muse-api` : `${RESOURCE_SITE}/muse/assets`;
  return `${base}${path}`;
}

/** 读一份项目文档（.md）的原文；界面按纯文本展示。 */
export async function resourceFetchText(relative: string): Promise<string> {
  if (!inTauri) throw new Error("浏览器预览不能读取图库文档");
  return invoke<string>("resource_fetch_text", { relative });
}

/** 知识库检索命中条目（与检索服务 /knowledge/search 的 results 字段一致）。 */
export type KnowledgeHit = {
  id: string;
  docId: string;
  file: string;
  heading: string;
  line: number;
  anchor: string;
  snippet: string;
  score: number;
  url: string;
};

/**
 * 知识库检索（AKOS 一期）：桌面端走 Tauri 命令，Web 走回环 HTTP RPC
 * （两端共用 Rust 的 `fetch_knowledge_search`）。服务不可用时抛出可展示的错误，
 * 由调用方保留输入并提供「本地资料仍可查阅」的独立状态。
 */
export async function knowledgeSearch(query: string, limit = 10): Promise<KnowledgeHit[]> {
  if (!query.trim()) return [];
  return saiosRpc<KnowledgeHit[]>("knowledge_search", { query: query.trim(), limit });
}

/** 检索命中 → 文档页要打开的资源路径：raw 文档走 /resources/docs/，wiki 走 /resources/wiki/。 */
export function knowledgeHitResourcePath(hit: Pick<KnowledgeHit, "docId">): string | null {
  if (hit.docId.startsWith("raw-")) return `/resources/docs/${hit.docId.slice(4)}.md`;
  if (hit.docId === "wiki-INDEX") return "/resources/wiki/INDEX.md";
  if (hit.docId.startsWith("wiki-")) return `/resources/wiki/${hit.docId.slice(5)}.md`;
  return null;
}