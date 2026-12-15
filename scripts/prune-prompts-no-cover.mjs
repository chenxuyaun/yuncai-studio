#!/usr/bin/env node
/**
 * 按「有没有图」清理提示词库。
 *
 * 判据（严格）：保留 = 有 coverUrl **且** 不在 missing 清单里。
 * missing 清单来自 2026-11-16 的全量 HEAD 巡检（源站 404），共 9,852 条；
 * 另有 680 条根本没有 coverUrl 字段 → 同样清理。
 *
 * 安全措施：
 * - 默认 dry-run，只打印统计；加 --apply 才替换文件
 * - 替换前把原文件备份到 prompts.ndjson.bak-<时间戳>
 * - 写临时文件再原子 mv，避免写到一半留半份库
 * - 服务端对文件有 60 秒缓存，替换后最多 1 分钟生效，无需重启
 *
 * 用法：
 *   node prune-prompts-no-cover.mjs                 # 试运行
 *   node prune-prompts-no-cover.mjs --apply         # 真删
 */

import { copyFile, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

const DIR = process.env.PROMPT_DIR ?? "/home/ubuntu/openmuse/.openmuse/prompt-library";
const NDJSON = join(DIR, "prompts.ndjson");
const MISSING = process.env.MISSING_IDS ?? "/home/ubuntu/missing-ids.txt";
const APPLY = process.argv.includes("--apply");

const main = async () => {
  const missing = new Set(
    (await readFile(MISSING, "utf8"))
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean),
  );
  const raw = await readFile(NDJSON, "utf8");
  const keep = [];
  let total = 0;
  let noCover = 0;
  let missingCover = 0;
  let bad = 0;

  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    total += 1;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      bad += 1;
      continue;
    }
    if (!row.coverUrl) {
      noCover += 1;
      continue;
    }
    if (missing.has(row.id)) {
      missingCover += 1;
      continue;
    }
    keep.push(line);
  }

  const dropped = total - keep.length;
  console.log(
    JSON.stringify(
      {
        总条数: total,
        保留有图的: keep.length,
        清理掉_没有coverUrl字段: noCover,
        清理掉_封面源站404: missingCover,
        清理掉_坏行: bad,
        合计清理: dropped,
        missing清单条数: missing.size,
        模式: APPLY ? "apply" : "dry-run",
      },
      null,
      2,
    ),
  );

  if (!APPLY) {
    console.log("（试运行，未改动文件；加 --apply 执行）");
    return;
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const backup = `${NDJSON}.bak-${stamp}`;
  await copyFile(NDJSON, backup);
  const tmp = `${NDJSON}.tmp-${stamp}`;
  await writeFile(tmp, keep.join("\n") + "\n", "utf8");
  await rename(tmp, NDJSON);
  console.log(`已备份原文件：${backup}`);
  console.log(`已写入：${NDJSON}（${keep.length} 行）`);
};

main().catch((error) => {
  console.error(String(error));
  process.exit(1);
});
