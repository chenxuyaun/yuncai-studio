#!/usr/bin/env node
/**
 * 提示词封面巡检：把提示词库逐页拉下来，对每条 coverUrl 发 HEAD，统计 404/失败，
 * 并导出缺失清单（CSV + JSON）。只读，不改任何东西。
 *
 * 用法（令牌不写进脚本、不进日志）：
 *   YZ_PROMPT_TOKEN=<令牌> node scripts/audit-prompt-covers.mjs
 *   YZ_PROMPT_TOKEN=<令牌> node scripts/audit-prompt-covers.mjs --limit 500 --out docs/data
 *
 * 选项：
 *   --limit N     只扫前 N 条（抽查用；默认全量）
 *   --page N      每页多少条（默认 100，与服务端上限一致）
 *   --concurrency 并发 HEAD 数（默认 12，别把对方 CDN 打疼）
 *   --out DIR     输出目录（默认 docs/data）
 */

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const API = (process.env.YZ_PROMPT_API ?? "https://yuncai.site/muse-api").replace(/\/+$/, "");
const TOKEN = process.env.YZ_PROMPT_TOKEN ?? "";

const args = process.argv.slice(2);
const pick = (flag, fallback) => {
  const index = args.indexOf(flag);
  if (index < 0) return fallback;
  const value = Number(args[index + 1]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};
const LIMIT = pick("--limit", Number.POSITIVE_INFINITY);
const PAGE = Math.min(pick("--page", 100), 100);
const CONCURRENCY = pick("--concurrency", 12);
const OUT_DIR = (() => {
  const index = args.indexOf("--out");
  return index >= 0 && args[index + 1] ? args[index + 1] : "docs/data";
})();

if (!TOKEN) {
  console.error("缺少 YZ_PROMPT_TOKEN：请用环境变量传令牌（脚本不落盘）");
  process.exit(2);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchPage(offset) {
  const url = `${API}/api/library/prompts?offset=${offset}&limit=${PAGE}`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  if (!response.ok) throw new Error(`拉取第 ${offset} 页失败：HTTP ${response.status}`);
  return response.json();
}

async function headOk(url) {
  try {
    const response = await fetch(url, { method: "HEAD" });
    return response.status === 200;
  } catch {
    return false;
  }
}

/** 简单并发池：不引入依赖，避免把项目脚本搞复杂。 */
async function mapPool(items, worker, concurrency) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

const main = async () => {
  const started = Date.now();
  const items = [];
  let total = 0;
  for (let offset = 0; offset < LIMIT; offset += PAGE) {
    const page = await fetchPage(offset);
    total = page.total ?? total;
    const batch = page.items ?? [];
    items.push(...batch);
    console.log(`已拉取 ${items.length}/${Math.min(total || 0, LIMIT)} 条`);
    if (batch.length < PAGE) break;
    await sleep(120); // 对 API 客气一点
  }

  const withCover = items.filter((item) => item.coverUrl);
  const missingField = items.filter((item) => !item.coverUrl).length;
  console.log(`待检查封面 ${withCover.length} 条（另有 ${missingField} 条没有 coverUrl 字段）`);

  let checked = 0;
  const verdicts = await mapPool(
    withCover,
    async (item) => {
      const ok = await headOk(item.coverUrl);
      checked += 1;
      if (checked % 500 === 0) console.log(`已检查 ${checked}/${withCover.length}`);
      return { item, ok };
    },
    CONCURRENCY,
  );

  const failed = verdicts.filter((entry) => !entry.ok).map((entry) => entry.item);
  const okCount = verdicts.length - failed.length;
  const summary = {
    generatedAt: new Date().toISOString(),
    api: API,
    totalOnServer: total,
    scanned: items.length,
    withCover: withCover.length,
    coverOk: okCount,
    coverFailed: failed.length,
    missingCoverField: missingField,
    failedRate: withCover.length ? Number(((failed.length / withCover.length) * 100).toFixed(1)) : 0,
    elapsedSeconds: Number(((Date.now() - started) / 1000).toFixed(1)),
  };

  const escape = (value) => `"${String(value ?? "").replaceAll('"', '""')}"`;
  const csv = [
    "id,category,title,coverUrl",
    ...failed.map((item) =>
      [escape(item.id), escape(item.category), escape(item.title), escape(item.coverUrl)].join(","),
    ),
  ].join("\n");

  await mkdir(OUT_DIR, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 10);
  const csvPath = path.join(OUT_DIR, `prompt-covers-missing-${stamp}.csv`);
  const jsonPath = path.join(OUT_DIR, `prompt-covers-audit-${stamp}.json`);
  await writeFile(csvPath, csv, "utf8");
  await writeFile(jsonPath, JSON.stringify({ summary, failed }, null, 2), "utf8");

  console.log(JSON.stringify(summary, null, 2));
  console.log(`缺失清单：${csvPath}`);
  console.log(`完整结果：${jsonPath}`);
};

main().catch((error) => {
  console.error(String(error));
  process.exit(1);
});
