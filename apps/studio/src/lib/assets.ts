/**
 * 资产库：文本/图片素材的本地目录。
 *
 * 存储与画布文档同一套规则：`<dataDir>/assets/library.json`，浏览器预览落到 localStorage。
 * 图片二进制仍然单独放在 `<dataDir>/assets/`（文档只存路径），和生成结果共用目录，
 * 画布/历史/资产库引用的是同一个文件，不复制第二份。
 */
import { getAppInfo, invoke, inTauri, readText, writeText } from "./api";

export type AssetKind = "image" | "text";

export interface Asset {
  id: string;
  kind: AssetKind;
  title: string;
  /** image: 资产绝对路径；text: 正文 */
  content: string;
  /** 提示词（图片素材常用；文本素材可空） */
  prompt?: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  width?: number | null;
  height?: number | null;
}

const LIBRARY_VERSION = 1;

function newId(): string {
  const random = Math.random().toString(36).slice(2, 9);
  return `asset-${Date.now().toString(36)}-${random}`;
}

async function libraryPath(): Promise<string> {
  const info = await getAppInfo();
  const root = info?.dataDir ?? "云章";
  return `${root}\\assets\\library.json`;
}

function normalize(raw: unknown): Asset | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  if (record.kind !== "image" && record.kind !== "text") return null;
  if (typeof record.content !== "string" || !record.content) return null;
  return {
    id: typeof record.id === "string" ? record.id : newId(),
    kind: record.kind,
    title: typeof record.title === "string" ? record.title : "未命名素材",
    content: record.content,
    prompt: typeof record.prompt === "string" ? record.prompt : undefined,
    tags: Array.isArray(record.tags) ? record.tags.filter((tag): tag is string => typeof tag === "string") : [],
    createdAt: typeof record.createdAt === "string" ? record.createdAt : new Date().toISOString(),
    updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : new Date().toISOString(),
    width: typeof record.width === "number" ? record.width : null,
    height: typeof record.height === "number" ? record.height : null,
  };
}

/** 读资产库；文件不存在 / 损坏时返回空数组（不假装读到了旧数据）。 */
export async function loadAssets(): Promise<Asset[]> {
  const raw = await readText(await libraryPath());
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as { version?: number; assets?: unknown[] };
    if (!Array.isArray(parsed.assets)) return [];
    return parsed.assets.map(normalize).filter((asset): asset is Asset => asset !== null);
  } catch (cause) {
    console.warn("[assets] library.json 解析失败", cause);
    return [];
  }
}

export async function saveAssets(assets: Asset[]): Promise<void> {
  const payload = { version: LIBRARY_VERSION, assets };
  await writeText(await libraryPath(), JSON.stringify(payload, null, 2));
}

/** 新建一条文本素材。 */
export function createTextAsset(input: { title: string; content: string; prompt?: string; tags: string[] }): Asset {
  const now = new Date().toISOString();
  return {
    id: newId(),
    kind: "text",
    title: input.title.trim() || "未命名素材",
    content: input.content,
    prompt: input.prompt,
    tags: input.tags,
    createdAt: now,
    updatedAt: now,
  };
}

/** 从本地选中的图片导入资产库（Rust 负责复制进 assets/）。 */
export async function importImageAsset(sourcePath: string): Promise<Asset> {
  if (!inTauri) {
    throw new Error("导入图片需要桌面版（浏览器预览没有本地文件写权限）");
  }
  const imported = await invoke<{ path: string; width: number | null; height: number | null }>(
    "import_asset",
    { source: sourcePath },
  );
  const now = new Date().toISOString();
  return {
    id: newId(),
    kind: "image",
    title: sourcePath.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, "") || "导入图片",
    content: imported.path,
    tags: [],
    createdAt: now,
    updatedAt: now,
    width: imported.width,
    height: imported.height,
  };
}

/** 过滤：类型 + 关键词（标题/正文/提示词/标签都参与）。 */
export function filterAssets(assets: Asset[], kind: AssetKind | "all", query: string): Asset[] {
  const keyword = query.trim().toLowerCase();
  return assets.filter((asset) => {
    if (kind !== "all" && asset.kind !== kind) return false;
    if (!keyword) return true;
    const haystack = [asset.title, asset.content, asset.prompt ?? "", ...asset.tags].join(" ").toLowerCase();
    return haystack.includes(keyword);
  });
}

/**
 * 把历史记录里的图片归档到资产库。
 *
 * 只加索引、不复制文件（历史与资产引用同一个 assets/ 文件）；按内容路径去重，
 * 重复归档不会产生第二份。返回 added/skipped 供界面如实提示。
 */
export async function archiveImages(
  items: { path: string; prompt?: string; width?: number | null; height?: number | null }[],
  tags: string[] = [],
): Promise<{ added: number; skipped: number }> {
  const existing = await loadAssets();
  const seen = new Set(
    existing
      .filter((asset) => asset.kind === "image")
      .map((asset) => asset.content.replace(/\\/g, "/").toLowerCase()),
  );
  const fresh: Asset[] = [];
  for (const item of items) {
    const key = item.path.replace(/\\/g, "/").toLowerCase();
    if (!item.path || seen.has(key)) continue;
    seen.add(key);
    const now = new Date().toISOString();
    const title = (item.prompt ?? "").trim().slice(0, 24) || "历史图片";
    fresh.push({
      id: newId(),
      kind: "image",
      title,
      content: item.path,
      prompt: item.prompt,
      tags,
      createdAt: now,
      updatedAt: now,
      width: item.width ?? null,
      height: item.height ?? null,
    });
  }
  if (fresh.length > 0) await saveAssets([...fresh, ...existing]);
  return { added: fresh.length, skipped: items.length - fresh.length };
}

