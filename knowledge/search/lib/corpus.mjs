/**
 * 语料加载与切块（raw/ + wiki/ 全部 md → 可索引块）。
 *
 * 切块粒度：Markdown 一级/二级标题之间为一块，每块记录起止行号（1-based），
 * 检索命中后前端/Agent 才能跳到「文档内锚点段落」。块 id 规则：
 * - raw/xxx.md 的块 → `raw-xxx-L12`（行号锚点）
 * - wiki/xxx.md 的块 → `wiki-xxx-L12`
 * 锚点 = `#L<行号>`（云章文档页按行号定位；「云章 wiki」处的 id 兼容该格式）。
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, basename } from "node:path";

/** 递归收集目录下的 .md（返回相对 root 的路径，正斜杠）。 */
function collectMd(dir, prefix = "") {
  const out = [];
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...collectMd(join(dir, entry.name), rel));
    else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) out.push(rel);
  }
  return out;
}

/** Markdown 标题行判断（代码块里不算——简版：本文档语料无围栏内 # 标题风险，scan 时按围栏跳过）。 */
function splitBlocks(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks = [];
  let inFence = false;
  let current = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (!inFence && /^#{1,6}\s+/.test(line)) {
      if (current) blocks.push(current);
      current = {
        heading: line.replace(/^#+\s+/, "").trim(),
        headingLine: i + 1,
        lines: [],
      };
      continue;
    }
    if (current) current.lines.push(line);
  }
  if (current) blocks.push(current);
  return { blocks, lines };
}

/** 加载一个目录（raw/ 或 wiki/）为块列表；kind = "raw" | "wiki"。 */
export function loadCorpus(root, kind) {
  const dir = join(root, kind);
  const blocks = [];
  const files = collectMd(dir, kind).filter((file) => !file.includes("/meta/") && !file.includes("\\meta\\"));
  for (const file of files) {
    const full = join(root, file);
    const stat = statSync(full);
    const text = readFileSync(full, "utf8");
    const { blocks: parts, lines } = splitBlocks(text);
    const stem = basename(file).replace(/\.md$/i, "");
    const isIndex = kind === "wiki" && /^INDEX\.md$/i.test(basename(file));
    for (const part of parts) {
      const body = part.lines.join("\n").trim();
      if (!body) continue;
      const startLine = part.headingLine;
      // 块末行 = 下一块起始前的最后一个非空行；简化为 headingLine + lines.length。
      blocks.push({
        id: `${kind}-${stem}-L${startLine}`,
        docId: isIndex ? "wiki-INDEX" : `${kind}-${stem}`,
        file,
        title: stem,
        heading: part.heading,
        line: startLine,
        endLine: startLine + part.lines.length,
        anchor: `#L${startLine}`,
        mtime: stat.mtimeMs,
        text: body,
      });
    }
  }
  return { blocks, files, fileMtimes: Object.fromEntries(files.map((file) => [file, statSync(join(root, file)).mtimeMs])) };
}

/** 加载全部语料（raw + wiki）。 */
export function loadAll(root) {
  const raw = loadCorpus(root, "raw");
  const wiki = loadCorpus(root, "wiki");
  return {
    blocks: [...raw.blocks, ...wiki.blocks],
    fileMtimes: { ...raw.fileMtimes, ...wiki.fileMtimes },
  };
}

/** 整份文档原文（/doc/<id> 用）。 */
export function readDocById(root, docId) {
  if (!/^(raw|wiki)-[A-Za-z0-9._-]+$/.test(docId)) return null;
  const kind = docId.slice(0, docId.indexOf("-"));
  const stem = docId.slice(docId.indexOf("-") + 1);
  const file = join(root, kind, `${stem}.md`);
  try {
    return { docId, file, text: readFileSync(file, "utf8") };
  } catch {
    return null;
  }
}
