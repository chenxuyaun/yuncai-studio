/**
 * 把 AKOS 一期 5 篇 wiki 导入云章本地知识库（数据面操作，不碰代码）。
 *
 * 存储格式与 apps/studio/src-tauri/src/saios_store.rs 的 ensure_knowledge/knowledge_add_doc
 * 完全一致：docs[] 每项 { id, title, category, summary, content, words, tags, updatedAt }。
 * - id: doc-<12位hex>（同 new_id）
 * - summary: 正文前 120 字符（同 knowledge_add_doc）
 * - words: 非空白字符数（同 knowledge_add_doc）
 * - md 快照: saios/knowledge/<clean_filename(title)>.md（同 write_knowledge_md）
 *
 * 幂等：按标题去重，已存在则跳过。原子写（临时文件 + rename）。
 * 源：knowledge/wiki/*.md（git 唯一事实源，与服务器部署内容一致，部署时已逐文件 sha256 比对）。
 */
import { readFileSync, writeFileSync, renameSync, copyFileSync, existsSync, readdirSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
const WIKI_DIR = join(REPO, "knowledge", "wiki");
const DATA_ROOT = process.env.YZ_SAIOS_DIR || join(homedir(), "AppData", "Local", "云章", "saios");
const STORE = join(DATA_ROOT, "knowledge.json");
const MD_DIR = join(DATA_ROOT, "knowledge");

const BACKUP = STORE + ".bak-akos-import";
copyFileSync(STORE, BACKUP);
console.log(`备份：${BACKUP}`);

const store = JSON.parse(readFileSync(STORE, "utf8"));
const docs = Array.isArray(store.docs) ? store.docs : [];

function cleanFilename(raw) {
  return raw
    .split("")
    .map((c) => (/[A-Za-z0-9_-]/.test(c) || (c >= "一" && c <= "鿿") ? c : "_"))
    .join("")
    .replace(/^_+|_+$/g, "");
}

const now = Math.floor(Date.now() / 1000);
const wikiFiles = readdirSync(WIKI_DIR).filter((f) => f.toLowerCase().endsWith(".md"));
let added = 0;
let skipped = 0;

for (const file of wikiFiles.sort()) {
  const body = readFileSync(join(WIKI_DIR, file), "utf8").replace(/^\uFEFF/, "").trim();
  const stem = file.replace(/\.md$/i, "");
  const headMatch = /^#\s+(.+)$/m.exec(body);
  const title = headMatch ? headMatch[1].trim() : stem;
  if (docs.some((d) => d.title === title)) {
    console.log(`跳过（已存在）：${title}`);
    skipped += 1;
    continue;
  }
  const summary = [...body].slice(0, 120).join("");
  const words = [...body].filter((c) => !/\s/.test(c)).length;
  const id = `doc-${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  docs.push({
    id,
    title,
    category: "知识库·AKOS",
    summary,
    content: body,
    words,
    tags: ["AKOS", "wiki", stem],
    updatedAt: now,
  });
  mkdirSync(MD_DIR, { recursive: true });
  writeFileSync(join(MD_DIR, `${cleanFilename(title)}.md`), body, "utf8");
  console.log(`导入：${title}（${words} 字，id=${id}）`);
  added += 1;
}

store.docs = docs;
const tmp = STORE + ".tmp-akos";
writeFileSync(tmp, JSON.stringify(store, null, 2), "utf8");
renameSync(tmp, STORE);
console.log(`\n完成：新增 ${added} 篇，跳过 ${skipped} 篇，知识库现有 ${docs.length} 篇。`);
