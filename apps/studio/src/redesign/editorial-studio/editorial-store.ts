/**
 * 「高颜值杂志图文工坊」本地持久化（桌面端落盘 <dataDir>\editorial-decks.json，浏览器回落 localStorage）。
 */
import { getAppInfo } from "../../lib/api-jobs";
import { readText, writeText } from "../../lib/api-files";
import { inTauri } from "../../lib/api-base";
import type { EditorialDeck } from "./editorial-types";

const FALLBACK_KEY = "yuncai:editorial-decks:v1";
const MAX_DECKS = 40;

async function resolveDeckStorePath(): Promise<string> {
  if (!inTauri) return FALLBACK_KEY;
  const info = await getAppInfo();
  const root = info?.dataDir ?? "云章";
  return `${root}\\editorial-decks.json`;
}

export async function listEditorialDecks(): Promise<EditorialDeck[]> {
  try {
    const path = await resolveDeckStorePath();
    const raw = await readText(path);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return (parsed as EditorialDeck[]).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  } catch {
    return [];
  }
}

export async function saveEditorialDeck(deck: EditorialDeck): Promise<EditorialDeck[]> {
  const existing = await listEditorialDecks();
  const next: EditorialDeck[] = [
    { ...deck, updatedAt: Date.now() },
    ...existing.filter((d) => d.id !== deck.id),
  ].slice(0, MAX_DECKS);
  const path = await resolveDeckStorePath();
  await writeText(path, JSON.stringify(next, null, 2));
  return next;
}

export async function deleteEditorialDeck(id: string): Promise<EditorialDeck[]> {
  const existing = await listEditorialDecks();
  const next = existing.filter((d) => d.id !== id);
  const path = await resolveDeckStorePath();
  await writeText(path, JSON.stringify(next, null, 2));
  return next;
}
