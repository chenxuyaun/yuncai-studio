/**
 * 双平台运营数据本地持久化（桌面端落盘 <dataDir>\ops-analytics.json，浏览器/单测回落 localStorage）。
 * 与 editorial-store.ts 保持同一数据目录与零外部依赖原则，不引入并行任务账本。
 */
import { inTauri } from "../../lib/api-base";
import { readText, writeText } from "../../lib/api-files";
import { getAppInfo } from "../../lib/api-jobs";
import type { EditorialDeck } from "../editorial-studio/editorial-types";
import type { OpsAnalyticsRecord } from "./ops-analytics-types";

const FALLBACK_KEY = "yuncai:ops-analytics:v1";
const MAX_RECORDS = 400;
export const OPS_ANALYTICS_UPDATED_EVENT = "yuncai:ops-analytics-updated";

function emitOpsAnalyticsUpdated(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(OPS_ANALYTICS_UPDATED_EVENT));
  }
}

async function resolveStorePath(): Promise<string> {
  if (!inTauri) return FALLBACK_KEY;
  const info = await getAppInfo();
  const root = info?.dataDir ?? "云章";
  return `${root}\\ops-analytics.json`;
}

function normalizeMatchTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "")
    .trim();
}

function samePostIdentity(
  a: Pick<OpsAnalyticsRecord, "platform" | "title" | "publishedDate">,
  b: Pick<OpsAnalyticsRecord, "platform" | "title" | "publishedDate">,
): boolean {
  if (a.platform !== b.platform) return false;
  const ta = normalizeMatchTitle(a.title);
  const tb = normalizeMatchTitle(b.title);
  if (!ta || !tb || ta !== tb) return false;
  if (a.publishedDate && b.publishedDate) {
    return a.publishedDate === b.publishedDate;
  }
  return true;
}

function generateOpsId(): string {
  return `ops-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

async function persistRecords(records: OpsAnalyticsRecord[]): Promise<OpsAnalyticsRecord[]> {
  const sorted = [...records]
    .sort((a, b) => (b.publishedDate || "").localeCompare(a.publishedDate || "") || b.updatedAt - a.updatedAt)
    .slice(0, MAX_RECORDS);
  const path = await resolveStorePath();
  await writeText(path, JSON.stringify(sorted, null, 2));
  emitOpsAnalyticsUpdated();
  return sorted;
}

export async function listOpsRecords(): Promise<OpsAnalyticsRecord[]> {
  try {
    const path = await resolveStorePath();
    const raw = await readText(path);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return (parsed as OpsAnalyticsRecord[]).sort(
      (a, b) => (b.publishedDate || "").localeCompare(a.publishedDate || "") || (b.updatedAt ?? 0) - (a.updatedAt ?? 0),
    );
  } catch {
    return [];
  }
}

export type OpsUpsertInput = Omit<OpsAnalyticsRecord, "id" | "recordedAt" | "updatedAt"> & {
  id?: string;
};

/**
 * 批量新增或刷新运营数据：
 * - 若匹配到同一平台+同标题(+同发布日)的已有记录，仅刷新新导入中存在数值的指标字段；
 * - 严格保留已有的显式作品绑定（deckId）与人工复盘备注，除非本次显式传入。
 */
export async function upsertOpsRecords(inputs: OpsUpsertInput[]): Promise<{
  records: OpsAnalyticsRecord[];
  addedCount: number;
  updatedCount: number;
}> {
  const existing = await listOpsRecords();
  const next = [...existing];
  const now = Date.now();
  let addedCount = 0;
  let updatedCount = 0;

  for (const input of inputs) {
    const cleanTitle = (input.title || "").trim();
    if (!cleanTitle) continue;

    const matchIdx = next.findIndex(
      (item) => (input.id && item.id === input.id) || samePostIdentity(item, { ...input, title: cleanTitle }),
    );

    if (matchIdx >= 0) {
      const prev = next[matchIdx];
      next[matchIdx] = {
        ...prev,
        title: cleanTitle,
        publishedDate: input.publishedDate || prev.publishedDate,
        source: input.source || prev.source,
        sourceUrl: input.sourceUrl || prev.sourceUrl,
        deckId: input.deckId !== undefined ? input.deckId : prev.deckId,
        handrawStyleId: input.handrawStyleId || prev.handrawStyleId,
        contentKind: input.contentKind || prev.contentKind,
        views: input.views !== undefined ? input.views : prev.views,
        likes: input.likes !== undefined ? input.likes : prev.likes,
        favorites: input.favorites !== undefined ? input.favorites : prev.favorites,
        comments: input.comments !== undefined ? input.comments : prev.comments,
        shares: input.shares !== undefined ? input.shares : prev.shares,
        newFollowers: input.newFollowers !== undefined ? input.newFollowers : prev.newFollowers,
        deliveries: input.deliveries !== undefined ? input.deliveries : prev.deliveries,
        readCompleteRatePct:
          input.readCompleteRatePct !== undefined ? input.readCompleteRatePct : prev.readCompleteRatePct,
        wowReads: input.wowReads !== undefined ? input.wowReads : prev.wowReads,
        highlights: input.highlights !== undefined ? input.highlights : prev.highlights,
        impressions: input.impressions !== undefined ? input.impressions : prev.impressions,
        coverCtrPct: input.coverCtrPct !== undefined ? input.coverCtrPct : prev.coverCtrPct,
        avgWatchSec: input.avgWatchSec !== undefined ? input.avgWatchSec : prev.avgWatchSec,
        readerFeedbackNote:
          input.readerFeedbackNote !== undefined ? input.readerFeedbackNote : prev.readerFeedbackNote,
        updatedAt: now,
      };
      updatedCount += 1;
    } else {
      next.unshift({
        ...input,
        id: input.id || generateOpsId(),
        title: cleanTitle,
        deckId: input.deckId ?? null,
        recordedAt: now,
        updatedAt: now,
      });
      addedCount += 1;
    }
  }

  const saved = await persistRecords(next);
  return { records: saved, addedCount, updatedCount };
}

/**
 * 显式将一条运营记录绑定（或解绑）到某套云章图文作品；
 * 绑定后自动继承该作品使用的 Handraw 画风编号（若记录未手填）。
 */
export async function bindOpsRecordToDeck(
  recordId: string,
  deck: EditorialDeck | null,
): Promise<OpsAnalyticsRecord[]> {
  const existing = await listOpsRecords();
  const now = Date.now();
  const next = existing.map((item) => {
    if (item.id !== recordId) return item;
    if (!deck) {
      return { ...item, deckId: null, updatedAt: now };
    }
    return {
      ...item,
      deckId: deck.id,
      handrawStyleId: item.handrawStyleId || deck.handrawStyleId || undefined,
      updatedAt: now,
    };
  });
  return persistRecords(next);
}

export async function deleteOpsRecord(recordId: string): Promise<OpsAnalyticsRecord[]> {
  const existing = await listOpsRecords();
  return persistRecords(existing.filter((item) => item.id !== recordId));
}

export async function clearAllOpsRecords(): Promise<OpsAnalyticsRecord[]> {
  return persistRecords([]);
}
