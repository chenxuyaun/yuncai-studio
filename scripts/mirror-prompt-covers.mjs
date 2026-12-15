#!/usr/bin/env node
/**
 * 把提示词封面从 R2 镜像到夸克网盘（经本机 quark-webdav）。
 *
 * 为什么要做：封面图只在 R2 上有一份，源站一旦下线就全没了。
 * 图库那批（costume/pose/portrait/handraw/zhiguan-gallery）本来就在夸克里，不用搬。
 *
 * 用法（在服务器上跑）：
 *   WEBDAV_USER=admin WEBDAV_PASS=xxx node mirror-prompt-covers.mjs --limit 20     # 试跑
 *   WEBDAV_USER=admin WEBDAV_PASS=xxx node mirror-prompt-covers.mjs                # 全量
 * 选项：
 *   --limit N     只处理前 N 条（试跑）
 *   --concurrency 并发数（默认 6，别把网盘和 R2 打疼）
 *   --dry-run     只统计，不写网盘
 *
 * 行为：
 * - 先 MKCOL 建目录；已存在的文件跳过（可断点续跑）
 * - 源站 404 的记进 missing（这些**本来就没有图**，不是本次失败）
 * - 每 100 条打一行进度；结束时输出汇总 + 落盘清单
 */

import { createWriteStream } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const DAV = process.env.WEBDAV_URL ?? "http://127.0.0.1:8080";
const USER = process.env.WEBDAV_USER ?? "admin";
const PASS = process.env.WEBDAV_PASS ?? "";
const NDJSON = process.env.NDJSON ?? "/path/to/openmuse/.openmuse/prompt-library/prompts.ndjson";
const REMOTE_DIR = process.env.REMOTE_DIR ?? "/yuncai-resources/prompt-library/covers";
const OUT_DIR = process.env.OUT_DIR ?? "/path/to/openmuse/.openmuse/prompt-library";

const args = process.argv.slice(2);
const num = (flag, fallback) => {
  const i = args.indexOf(flag);
  const v = i >= 0 ? Number(args[i + 1]) : NaN;
  return Number.isFinite(v) && v > 0 ? v : fallback;
};
const LIMIT = num("--limit", Number.POSITIVE_INFINITY);
const CONCURRENCY = num("--concurrency", 6);
const DRY = args.includes("--dry-run");

if (!PASS) {
  console.error("缺少 WEBDAV_PASS（从 /home/ubuntu/quark-webdav/quark.env 的 WEBDAV_AUTH_PASSWORD 取）");
  process.exit(2);
}

const auth = "Basic " + Buffer.from(`${USER}:${PASS}`).toString("base64");

/** 扩展名：从 URL 路径取，认不出就 jpg（R2 上都是 jpg/png/webp）。 */
function extOf(url) {
  const match = /\.(jpe?g|png|webp|gif|avif)(?:\?|$)/i.exec(url);
  return match ? match[1].toLowerCase() : "jpg";
}

async function davRequest(method, path, body) {
  const response = await fetch(`${DAV}${path}`, {
    method,
    headers: { authorization: auth },
    body,
  });
  return response.status;
}

async function ensureDir() {
  const status = await davRequest("MKCOL", REMOTE_DIR);
  // 201 建好；405 已存在；两者都算 OK
  if (status !== 201 && status !== 405) {
    console.warn(`MKCOL ${REMOTE_DIR} → ${status}（继续尝试写入）`);
  }
}

async function exists(path) {
  const response = await fetch(`${DAV}${path}`, {
    method: "HEAD",
    headers: { authorization: auth },
  });
  return response.status === 200;
}

async function mirrorOne(row) {
  const url = row.coverUrl;
  if (!url) return { kind: "no-cover" };
  const name = `${row.id}.${extOf(url)}`;
  const remotePath = `${REMOTE_DIR}/${name}`;

  if (!DRY && (await exists(remotePath))) return { kind: "skip" };

  const source = await fetch(url);
  if (source.status === 404) return { kind: "missing" };
  if (!source.ok) return { kind: "source-error", status: source.status, id: row.id, url };
  const buffer = Buffer.from(await source.arrayBuffer());
  if (buffer.length === 0) return { kind: "source-error", status: "empty", id: row.id, url };
  if (DRY) return { kind: "would-write", bytes: buffer.length };

  const status = await davRequest("PUT", remotePath, buffer);
  if (status !== 201 && status !== 204) return { kind: "write-error", status, id: row.id };
  return { kind: "written", bytes: buffer.length };
}

async function mapPool(items, worker, concurrency) {
  const results = new Array(items.length);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      for (;;) {
        const index = cursor++;
        if (index >= items.length) return;
        try {
          results[index] = await worker(items[index], index);
        } catch (error) {
          results[index] = { kind: "exception", id: items[index]?.id, error: String(error).slice(0, 120) };
        }
      }
    }),
  );
  return results;
}

const main = async () => {
  const started = Date.now();
  const { readFile } = await import("node:fs/promises");
  const rows = [];
  for (const line of (await readFile(NDJSON, "utf8")).split("\n")) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      /* 坏行跳过 */
    }
  }
  const withCover = rows.filter((row) => row.coverUrl).slice(0, LIMIT === Infinity ? undefined : LIMIT);
  console.log(`总数 ${rows.length}，带封面 ${withCover.length}（limit=${LIMIT}，并发=${CONCURRENCY}）`);
  if (!DRY) await ensureDir();

  let done = 0;
  const results = await mapPool(
    withCover,
    async (row) => {
      const result = await mirrorOne(row);
      done += 1;
      if (done % 100 === 0) console.log(`进度 ${done}/${withCover.length}`);
      return result;
    },
    CONCURRENCY,
  );

  const summary = {};
  const missing = [];
  const errors = [];
  let bytes = 0;
  results.forEach((result, index) => {
    const kind = result?.kind ?? "unknown";
    summary[kind] = (summary[kind] ?? 0) + 1;
    if (result?.bytes) bytes += result.bytes;
    if (kind === "missing") missing.push(withCover[index].id);
    if (kind === "source-error" || kind === "write-error" || kind === "exception") {
      errors.push({ id: withCover[index]?.id, ...result });
    }
  });

  const report = {
    generatedAt: new Date().toISOString(),
    dav: DAV,
    remoteDir: REMOTE_DIR,
    total: withCover.length,
    summary,
    writtenBytes: bytes,
    elapsedSeconds: Number(((Date.now() - started) / 1000).toFixed(1)),
    missingCount: missing.length,
    errorCount: errors.length,
    missing: missing.slice(0, 20000),
    errors: errors.slice(0, 500),
  };
  await mkdir(dirname(join(OUT_DIR, "x")), { recursive: true });
  const out = join(OUT_DIR, `cover-mirror-${new Date().toISOString().slice(0, 10)}.json`);
  await writeFile(out, JSON.stringify(report, null, 2), "utf8");
  console.log(JSON.stringify({ ...report, missing: `${missing.length} 条`, errors: `${errors.length} 条` }, null, 2));
  console.log(`报告：${out}`);
};

main().catch((error) => {
  console.error(String(error));
  process.exit(1);
});
