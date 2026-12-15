/**
 * yuncai-knowledge 检索服务（AKOS 第一期 D3）。
 *
 * 运行形态：裸机 systemd（yuncai-knowledge.service），127.0.0.1:18700，
 * nginx `location ^~ /knowledge/` 反代到 http://127.0.0.1:18700/knowledge/。
 *
 * 端点（全部 GET）：
 * - /health                    → {ok, docs, blocks, uptimeS}
 * - /knowledge/health          → 同上（nginx 剥前缀前的形态也直接支持）
 * - /knowledge/search?q=…&limit=10 → BM25 Top-K：{id, docId, file, heading, line, anchor, snippet, score, url}
 * - /knowledge/doc/<id>        → 整篇文档原文（text/plain; charset=utf-8）
 * - /knowledge/graph           → {nodes:[], edges:[]}（第一期占位，方案 §1：图谱层不做）
 *
 * 热重载：每次请求前检查 raw/ 与 wiki/ 的文件 mtime（缓存 3s），
 * 变了就重建索引——不需要重启服务，也不需要文件 watcher。
 */
import { createServer } from "node:http";
import { resolve } from "node:path";
import { loadAll, readDocById } from "./lib/corpus.mjs";
import { buildIndex, search, snippet } from "./lib/bm25.mjs";

const PORT = Number(process.env.PORT || 18700);
const HOST = process.env.HOST || "127.0.0.1";
/** 语料根：raw/ 与 wiki/ 所在目录（服务器上是 /opt/yuncai-knowledge）。 */
const ROOT = resolve(process.argv[2] || process.env.KNOWLEDGE_ROOT || ".");

let index = null;
let corpusMeta = { blocks: 0, docs: 0, mtimeMap: null };
let lastScanAt = 0;
const startedAt = Date.now();

/** mtime 快照变化 → 重建索引（≤3s 内只扫一次）。 */
function refresh() {
  const now = Date.now();
  if (now - lastScanAt < 3000 && index) return;
  lastScanAt = now;
  const corpus = loadAll(ROOT);
  if (corpusMeta.mtimeMap && JSON.stringify(corpus.fileMtimes) !== JSON.stringify(corpusMeta.mtimeMap)) {
    console.log(`[knowledge] 语料变更，重建索引：${corpus.blocks.length} 块`);
  }
  index = buildIndex(corpus.blocks);
  const docIds = new Set(corpus.blocks.map((block) => block.docId));
  corpusMeta = { blocks: corpus.blocks.length, docs: docIds.size, mtimeMap: corpus.fileMtimes };
}

function docUrl(block) {
  if (block.docId.startsWith("raw-")) {
    return `/muse/assets/resources/docs/${block.docId.slice(4)}.md${block.anchor}`;
  }
  if (block.docId === "wiki-INDEX") return `/muse/assets/resources/wiki/INDEX.md`;
  return `/muse/assets/resources/wiki/${block.docId.slice(5)}.md${block.anchor}`;
}

function json(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-cache",
  });
  res.end(text);
}

const server = createServer((req, res) => {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  const path = url.pathname.replace(/^\/knowledge(?=\/|$)/, ""); // 兼容 nginx 剥前缀/不剥两种形态
  refresh();
  try {
    if (path === "/health") {
      json(res, 200, {
        ok: true,
        service: "yuncai-knowledge",
        blocks: corpusMeta.blocks,
        docs: corpusMeta.docs,
        corpusRoot: ROOT,
        uptimeS: Math.round((Date.now() - startedAt) / 1000),
      });
      return;
    }
    if (path === "/search") {
      const q = (url.searchParams.get("q") || "").trim();
      const limit = Math.min(Number(url.searchParams.get("limit") || 10) || 10, 50);
      if (!q) {
        json(res, 400, { error: "缺参数 q" });
        return;
      }
      const hits = search(index, q, limit).map(({ block, score }) => ({
        id: block.id,
        docId: block.docId,
        file: block.file,
        heading: block.heading,
        line: block.line,
        anchor: block.anchor,
        snippet: snippet(block.text),
        score,
        url: docUrl(block),
      }));
      json(res, 200, { q, total: hits.length, results: hits });
      return;
    }
    const docMatch = /^\/doc\/([^/]+)$/.exec(path);
    if (docMatch) {
      const doc = readDocById(ROOT, decodeURIComponent(docMatch[1]));
      if (!doc) {
        json(res, 404, { error: "没有这篇文档" });
        return;
      }
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-cache" });
      res.end(doc.text);
      return;
    }
    if (path === "/graph") {
      // 第一期占位（方案 §1 L04 留接口）：图谱层二期再建。
      json(res, 200, { nodes: [], edges: [], note: "graph layer deferred (AKOS phase 2)" });
      return;
    }
    json(res, 404, { error: "unknown path", path });
  } catch (error) {
    console.error(`[knowledge] ${req.method} ${req.url} 失败：${error}`);
    json(res, 500, { error: String(error && error.message ? error.message : error) });
  }
});

server.listen(PORT, HOST, () => {
  refresh();
  console.log(`[knowledge] listening on http://${HOST}:${PORT}  corpus=${ROOT}  blocks=${corpusMeta.blocks} docs=${corpusMeta.docs}`);
});
