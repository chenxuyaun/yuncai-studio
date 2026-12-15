/**
 * AKOS D5 健康检查（部署闸门：非全绿不放行）。
 *
 * 检查项（方案 §2-D5 / §3）：
 * 1. raw 完整性：6 篇原文在、非空、UTF-8 可解码
 * 2. wiki 结构：INDEX.md 在；每个 wiki 主题页都被 INDEX 收录；文件名 ASCII
 * 3. 溯源完整性：wiki 每个内容块带 [[source: raw/xxx.md#Lnn]]；被引行号必须存在
 * 4. 死链：wiki 里的相对链接（../raw/... 等）必须能解析
 * 5. 新鲜度：raw 文档 mtime > 90 天 → warn（提示复核，不挡部署）
 * 6. 检索评测：20 个标注查询 Top-3 命中率 ≥ 90%（标注集 tools/queries.json）
 *
 * 用法：node knowledge/tools/check.mjs [--quiet]
 * 退出码：0 = 全绿（freshness warn 不算红）；1 = 有红项。
 * 产物：knowledge/meta/health.json。
 */
import { readFileSync, writeFileSync, mkdirSync, statSync, existsSync, readdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadCorpus } from "../search/lib/corpus.mjs";
import { buildIndex, search } from "../search/lib/bm25.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const KNOWLEDGE = resolve(HERE, "..");
const REPO = resolve(KNOWLEDGE, "..");
const RAW = join(KNOWLEDGE, "raw");
const WIKI = join(KNOWLEDGE, "wiki");
const EXPECTED_RAW = ["DEMO.md", "EXPERIENCE.md", "FEATURES.md", "README.md", "RESOURCES-ROADMAP.md", "SCENE-STUDIO.md"];

const health = {
  generatedAt: new Date().toISOString(),
  green: false,
  sections: { raw: [], wiki: [], provenance: [], links: [], freshness: [], eval: [] },
  stats: {},
};

function fail(section, message) {
  health.sections[section].push({ level: "fail", message });
}
function warn(section, message) {
  health.sections[section].push({ level: "warn", message });
}
function pass(section, message) {
  health.sections[section].push({ level: "pass", message });
}

// ── 1. raw 完整性 ───────────────────────────────────────────────────────
const rawInfo = {};
for (const name of EXPECTED_RAW) {
  const path = join(RAW, name);
  if (!existsSync(path)) {
    fail("raw", `raw/${name} 缺失（服务器原始记录必须先入 git）`);
    continue;
  }
  try {
    const text = readFileSync(path, "utf8");
    if (text.trim().length === 0) {
      fail("raw", `raw/${name} 是空文件`);
      continue;
    }
    rawInfo[name] = { text, lineCount: text.replace(/\r\n/g, "\n").split("\n").length };
    pass("raw", `raw/${name}（${rawInfo[name].lineCount} 行）`);
  } catch (error) {
    fail("raw", `raw/${name} 不是合法 UTF-8：${error.message}`);
  }
}
const otherRaw = existsSync(RAW) ? readdirSync(RAW).filter((n) => n.toLowerCase().endsWith(".md") && !EXPECTED_RAW.includes(n)) : [];
for (const extra of otherRaw) warn("raw", `raw/ 里有清单外文件 ${extra}（确认后请更新 EXPECTED_RAW）`);

function readdirSafe(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

// ── 2. wiki 结构 ────────────────────────────────────────────────────────
const wikiFiles = readdirSafe(WIKI).filter((n) => n.toLowerCase().endsWith(".md"));
if (!wikiFiles.includes("INDEX.md")) fail("wiki", "wiki/INDEX.md 缺失（知识地图必须有）");
for (const name of wikiFiles) {
  if (!/^[A-Za-z0-9._-]+\.md$/.test(name)) {
    fail("wiki", `wiki/${name} 文件名不是 ASCII（云章桌面端会拒绝读取，见 knowledge/README.md 约束）`);
  }
}
const indexText = wikiFiles.includes("INDEX.md") ? readFileSync(join(WIKI, "INDEX.md"), "utf8") : "";
const topics = wikiFiles.filter((n) => n !== "INDEX.md");
for (const topic of topics) {
  if (!indexText.includes(topic)) fail("wiki", `wiki/${topic} 没有被 INDEX.md 收录（知识地图断链）`);
  else pass("wiki", `wiki/${topic} 已入地图`);
}
if (topics.length === 0) fail("wiki", "wiki/ 没有任何主题页");

// ── 3. 溯源完整性 ───────────────────────────────────────────────────────
// 内容块 = 非标题、非空、非引用行；块里必须出现至少一个 [[source: …]]。
// [[source: raw/xxx.md#Lnn]] 的行号必须落在该 raw 文件行数内。
let blocksTotal = 0;
let blocksWithSource = 0;
for (const name of topics) {
  const text = readFileSync(join(WIKI, name), "utf8");
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let currentHeading = "(头部)";
  let blockHasSource = false;
  let blockFirstLine = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^#{1,6}\s+/.test(line)) {
      if (blockFirstLine > 0 && !blockHasSource) {
        fail("provenance", `wiki/${name}#L${blockFirstLine}（${currentHeading} 下的块）缺 [[source:]] 溯源标记`);
      }
      currentHeading = line.replace(/^#+\s+/, "").trim();
      blockFirstLine = 0;
      blockHasSource = false;
      continue;
    }
    if (!line.trim() || /^>\s*⚠️/.test(line)) continue; // 冲突标注行本身不算内容块
    for (const m of line.matchAll(/\[\[source:\s*(raw\/[A-Za-z0-9._-]+\.md)#L(\d+)\]\]/g)) {
      const target = m[1];
      const lineNo = Number(m[2]);
      const info = rawInfo[basenameName(target)];
      if (!info) {
        fail("provenance", `wiki/${name}#L${i + 1} 溯源指向不存在的文件 ${target}`);
        continue;
      }
      if (lineNo < 1 || lineNo > info.lineCount) {
        fail("provenance", `wiki/${name}#L${i + 1} 溯源 ${target}#L${lineNo} 超出范围（该文件只有 ${info.lineCount} 行）`);
        continue;
      }
      blockHasSource = true;
    }
    if (blockFirstLine === 0) blockFirstLine = i + 1;
  }
  if (blockFirstLine > 0 && !blockHasSource) {
    fail("provenance", `wiki/${name}#L${blockFirstLine}（${currentHeading} 下的块）缺 [[source:]] 溯源标记`);
  }
}
for (const name of topics) {
  const text = readFileSync(join(WIKI, name), "utf8");
  const chunks = text.replace(/\r\n/g, "\n").split(/\n(?=#{1,6}\s)/);
  for (const chunk of chunks) {
    const contentLines = chunk.split("\n").filter((l) => l.trim() && !/^#{1,6}\s/.test(l) && !/^>\s*⚠️/.test(l) && !/^\|/.test(l) && !/^```/.test(l) && !/^-\s*\[source/.test(l));
    if (contentLines.length === 0) continue;
    blocksTotal += 1;
    if (/\[\[source:/.test(chunk)) blocksWithSource += 1;
  }
}
if (blocksTotal > 0 && blocksWithSource < blocksTotal) {
  fail("provenance", `溯源覆盖率 ${blocksWithSource}/${blocksTotal} 块（每块都必须有 [[source:]]）`);
} else if (blocksTotal > 0) {
  pass("provenance", `溯源覆盖 ${blocksWithSource}/${blocksTotal} 块`);
}

function basenameName(pathLike) {
  return pathLike.replace(/^raw\//, "");
}

// ── 4. 死链（wiki 内相对链接）─────────────────────────────────────────
for (const name of wikiFiles) {
  const text = readFileSync(join(WIKI, name), "utf8");
  for (const m of text.matchAll(/\]\(([^)#\s]+)(#[^)]*)?\)/g)) {
    const target = m[1];
    if (/^(https?:|mailto:|#)/.test(target)) continue;
    const resolved = resolve(WIKI, decodeURIComponent(target));
    if (!existsSync(resolved)) fail("links", `wiki/${name} 死链：(${target})`);
  }
  for (const m of text.matchAll(/\[\[source:\s*raw\/([A-Za-z0-9._-]+\.md)#L(\d+)\]\]/g)) {
    const resolved = join(RAW, m[1]);
    if (!existsSync(resolved)) fail("links", `wiki/${name} 溯源文件缺失：raw/${m[1]}`);
  }
}
pass("links", "wiki 相对链接与溯源文件全部可解析（无 fail 项时）");

// ── 5. 新鲜度（warn 级）───────────────────────────────────────────────
const NINETY_DAYS_MS = 90 * 24 * 3600 * 1000;
for (const name of EXPECTED_RAW) {
  const path = join(RAW, name);
  if (!existsSync(path)) continue;
  const ageDays = Math.floor((Date.now() - statSync(path).mtimeMs) / 86400000);
  if (ageDays > 90) warn("freshness", `raw/${name} 已 ${ageDays} 天未更新，建议人工复核内容时效`);
  else pass("freshness", `raw/${name} ${ageDays} 天前更新`);
}

// ── 6. 检索评测（20 个标注查询，Top-3 ≥ 90%）──────────────────────────
const evalSection = [];
try {
  const queries = JSON.parse(readFileSync(join(HERE, "queries.json"), "utf8"));
  const corpus = { blocks: [...loadCorpus(KNOWLEDGE, "raw").blocks, ...loadCorpus(KNOWLEDGE, "wiki").blocks] };
  const index = buildIndex(corpus.blocks);
  let hitCount = 0;
  for (const item of queries.queries) {
    const top3 = search(index, item.q, 3).map((hit) => hit.block.docId);
    const ok = item.expect.some((doc) => top3.includes(doc));
    evalSection.push({
      level: ok ? "pass" : "fail",
      message: ok ? `「${item.q}」Top3 命中（${top3.join(", ")}）` : `「${item.q}」Top3 未命中（期望 ${item.expect.join("|")}，实际 ${top3.join(", ") || "无结果"}）`,
      q: item.q,
      expect: item.expect,
      top3,
    });
    if (ok) hitCount += 1;
  }
  const rate = hitCount / queries.queries.length;
  health.stats.eval = { total: queries.queries.length, hit: hitCount, rate: Math.round(rate * 1000) / 1000 };
  health.sections.eval = evalSection;
  if (rate < 0.9) fail("eval", `Top-3 命中率 ${(rate * 100).toFixed(1)}% < 90%（${hitCount}/${queries.queries.length}）`);
  else pass("eval", `Top-3 命中率 ${(rate * 100).toFixed(1)}%（${hitCount}/${queries.queries.length}）`);
} catch (error) {
  fail("eval", `评测执行失败：${error.message}`);
}

// ── 汇总 ───────────────────────────────────────────────────────────────
const sections = Object.values(health.sections);
health.green = sections.every((items) => items.every((item) => item.level !== "fail"));
mkdirSync(join(KNOWLEDGE, "meta"), { recursive: true });
writeFileSync(join(KNOWLEDGE, "meta", "health.json"), `${JSON.stringify(health, null, 2)}\n`, "utf8");

if (!process.argv.includes("--quiet")) {
  for (const [name, items] of Object.entries(health.sections)) {
    for (const item of items) {
      if (item.level !== "pass" || process.argv.includes("--verbose")) {
        console.log(`[${item.level.toUpperCase()}] ${name}: ${item.message}`);
      }
    }
  }
  console.log(health.green ? "check: 全绿（meta/health.json 已写入）" : "check: 存在红项，不允许部署");
}
process.exit(health.green ? 0 : 1);
