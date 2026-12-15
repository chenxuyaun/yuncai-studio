#!/usr/bin/env node
/**
 * 从固定本地参考仓库 explame/handraw-client（MIT + 署名要求，作者 yang0）
 * 同步 v2.0.0 资源包（221 版权清理后免费画风 + 170 含完整 .md 规约图型 + 36 配色 + 16 影调）
 * 生成 TypeScript 快照 apps/studio/src/saios/pages/toolkit/handraw/handraw-resources.gen.ts。
 */
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";

const ROOT = path.resolve(import.meta.dirname, "..");
const srcArgIdx = process.argv.indexOf("--src");
const SRC_REPO =
  srcArgIdx >= 0 && process.argv[srcArgIdx + 1]
    ? path.resolve(process.argv[srcArgIdx + 1])
    : fs.existsSync(path.join(ROOT, "..", "handraw-style"))
      ? path.join(ROOT, "..", "handraw-style")
      : path.join(ROOT, "explame", "handraw-client");
const REF_DIR = fs.existsSync(path.join(SRC_REPO, "skills", "handdraw-style-prompter", "references"))
  ? path.join(SRC_REPO, "skills", "handdraw-style-prompter", "references")
  : path.join(SRC_REPO, "internal", "resources", "builtin", "references");
const SRC_IMAGES_DIR = path.join(SRC_REPO, "images");
const PUBLIC_HANDRAW_IMAGES = path.join(ROOT, "apps", "studio", "public", "handraw", "v1", "images");
const OUT_FILE = path.join(
  ROOT,
  "apps",
  "studio",
  "src",
  "saios",
  "pages",
  "toolkit",
  "handraw",
  "handraw-resources.gen.ts",
);

function normImage(raw) {
  if (!raw || typeof raw !== "string") return "";
  return raw
    .replaceAll("\\", "/")
    .replace(/^(\.\.\/)+/, "")
    .replace(/^\.\//, "");
}

function parseGroup(groupRaw) {
  const s = String(groupRaw || "").trim();
  const m = s.match(/^([A-Z]{2})\s+(.+?)\s*\/\s*(.+)$/);
  if (m) return { code: m[1], zh: m[2].trim(), en: m[3].trim() };
  const code = s.slice(0, 2).toUpperCase();
  return { code, zh: s || "其他", en: s || "Other" };
}

function parseLayoutMarkdown(mdText) {
  const raw = String(mdText || "").trim();
  if (!raw) return { zh: "", en: "" };
  const zhIdx = raw.search(/<!--\s*zh\s*-->/i);
  const enIdx = raw.search(/<!--\s*en\s*-->/i);
  if (zhIdx !== -1 && enIdx !== -1) {
    if (zhIdx < enIdx) {
      const zh = raw.slice(zhIdx).replace(/^<!--\s*zh\s*-->/i, "").slice(0, enIdx - zhIdx).replace(/<!--\s*en\s*-->[\s\S]*$/i, "").trim();
      const en = raw.slice(enIdx).replace(/^<!--\s*en\s*-->/i, "").trim();
      return { zh, en };
    } else {
      const en = raw.slice(enIdx).replace(/^<!--\s*en\s*-->/i, "").slice(0, zhIdx - enIdx).replace(/<!--\s*zh\s*-->[\s\S]*$/i, "").trim();
      const zh = raw.slice(zhIdx).replace(/^<!--\s*zh\s*-->/i, "").trim();
      return { zh, en };
    }
  }
  return { zh: raw, en: raw };
}

function copyDirRecursive(src, dst) {
  if (!fs.existsSync(src)) return 0;
  fs.mkdirSync(dst, { recursive: true });
  let count = 0;
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      count += copyDirRecursive(s, d);
    } else if (entry.isFile()) {
      fs.copyFileSync(s, d);
      count += 1;
    }
  }
  return count;
}

function main() {
  // 同步最新样图目录（individual / layouts / colors / tones）到 public/handraw/v1/images
  let copiedImages = 0;
  for (const sub of ["individual", "layouts", "colors", "tones"]) {
    copiedImages += copyDirRecursive(
      path.join(SRC_IMAGES_DIR, sub),
      path.join(PUBLIC_HANDRAW_IMAGES, sub),
    );
  }
  const commit = execSync("git rev-parse HEAD", { cwd: SRC_REPO, encoding: "utf8" }).trim();
  const commitDate = execSync("git show -s --format=%cs HEAD", { cwd: SRC_REPO, encoding: "utf8" }).trim();
  const versionObj = JSON.parse(fs.readFileSync(path.join(REF_DIR, "version.json"), "utf8"));
  const packVersion = versionObj.version || "2.0.0";

  const rawStyles = JSON.parse(fs.readFileSync(path.join(REF_DIR, "styles.json"), "utf8"));
  const rawLayouts = JSON.parse(fs.readFileSync(path.join(REF_DIR, "layouts.json"), "utf8"));
  const rawColors = JSON.parse(fs.readFileSync(path.join(REF_DIR, "colors.json"), "utf8"));
  const rawTones = JSON.parse(fs.readFileSync(path.join(REF_DIR, "tones.json"), "utf8"));
  const rawAliasesObj = JSON.parse(fs.readFileSync(path.join(REF_DIR, "style_alias_map.json"), "utf8"));
  const rawAliases =
    rawAliasesObj && typeof rawAliasesObj === "object" && rawAliasesObj.legacy_to_new && typeof rawAliasesObj.legacy_to_new === "object"
      ? rawAliasesObj.legacy_to_new
      : rawAliasesObj;

  const styles = rawStyles.map((item, idx) => {
    const id = String(item.number || "").trim();
    const grp = parseGroup(item.group);
    const groupDir = id.split("-")[0] || grp.code;
    const guessedImage = `images/individual/${groupDir}/${id}.webp`;
    const image = normImage(item.image) || guessedImage;
    const traits = String(item.traits || "").trim();
    return {
      id,
      num: idx + 1,
      groupCode: grp.code,
      category: grp.zh,
      categoryEn: grp.en,
      enName: String(item.generation_name || "").trim(),
      reference: String(item.reference || "").trim(),
      image,
      featuresZh: traits,
      featuresEn: String(item.traitsEn || traits).trim(),
    };
  });

  const LAYOUT_CAT_LABELS = {
    "comic-storyboard": { zh: "漫画分镜", en: "Comic Storyboard" },
    infographic: { zh: "信息图表", en: "Infographic" },
    "social-card": { zh: "社媒卡片", en: "Social Card" },
    ecommerce: { zh: "电商视觉", en: "E-Commerce" },
    "ip-character": { zh: "IP 角色", en: "IP Character" },
    "ip-design": { zh: "IP 设定", en: "IP Design" },
  };

  const layouts = rawLayouts.map((item) => {
    const catKey = String(item.category || "").trim();
    const catMeta = LAYOUT_CAT_LABELS[catKey] || { zh: catKey || "其他", en: catKey || "Other" };
    let promptZh = String(item.prompt_zh || "").trim();
    let promptEn = String(item.prompt_en || "").trim();
    if ((!promptZh || !promptEn) && item.prompt_file) {
      const mdPath = path.join(REF_DIR, item.prompt_file);
      if (fs.existsSync(mdPath)) {
        const parsed = parseLayoutMarkdown(fs.readFileSync(mdPath, "utf8"));
        if (!promptZh) promptZh = parsed.zh;
        if (!promptEn) promptEn = parsed.en;
      }
    }
    return {
      id: String(item.id || "").trim(),
      categoryKey: catKey,
      category: catMeta.zh,
      categoryEn: catMeta.en,
      zhName: String(item.name || "").trim(),
      enName: String(item.name_en || item.name || "").trim(),
      image: normImage(item.image),
      keywords: Array.isArray(item.keywords) ? item.keywords.map(String) : [],
      promptZh,
      promptEn: promptEn || promptZh,
    };
  });

  const colors = rawColors.map((item) => ({
    id: String(item.id || "").trim(),
    category: String(item.category_zh || item.category || "").trim(),
    categoryEn: String(item.category_en || item.category || "").trim(),
    zhName: String(item.name_zh || "").trim(),
    enName: String(item.name_en || "").trim(),
    tagline: String(item.quote_zh || "").trim(),
    image: normImage(item.image),
    promptZh: String(item.prompt_zh || "").trim(),
    promptEn: String(item.prompt_en || "").trim(),
  }));

  const tones = rawTones.map((item) => ({
    id: String(item.id || "").trim(),
    category: String(item.category_zh || item.category || "").trim(),
    categoryEn: String(item.category_en || item.category || "").trim(),
    zhName: String(item.name_zh || "").trim(),
    enName: String(item.name_en || "").trim(),
    descZh: String(item.desc_zh || "").trim(),
    descEn: String(item.desc_en || "").trim(),
    image: normImage(item.image),
  }));

  // Audit local sample image availability
  let styleImgHit = 0;
  for (const s of styles) {
    const rel = s.image.replace(/^images\//, "");
    if (fs.existsSync(path.join(PUBLIC_HANDRAW_IMAGES, rel))) styleImgHit++;
  }
  let layoutImgHit = 0;
  for (const l of layouts) {
    const rel = l.image.replace(/^images\//, "");
    if (fs.existsSync(path.join(PUBLIC_HANDRAW_IMAGES, rel))) layoutImgHit++;
  }
  let colorImgHit = 0;
  for (const c of colors) {
    const rel = c.image.replace(/^images\//, "");
    if (fs.existsSync(path.join(PUBLIC_HANDRAW_IMAGES, rel))) colorImgHit++;
  }

  const today = new Date().toISOString().slice(0, 10);
  const content = `// 由 scripts/sync-handraw-client-pack.mjs 生成：来源 explame/handraw-client（MIT + 署名要求，作者 yang0）
// 仓库：https://github.com/yang0/handraw-client （镜像：https://gitee.com/yang02010/handraw-client）
// 版本：pack v${packVersion} · git ${commit}（${commitDate}）；生成日期 ${today}。请勿手改，重跑脚本再生成。
export const HANDRAW_SOURCE_VERSION = {
  kind: "git",
  packVersion: ${JSON.stringify(packVersion)},
  commit: ${JSON.stringify(commit)},
  date: ${JSON.stringify(commitDate)},
  generatedAt: ${JSON.stringify(today)},
} as const;

export interface HandrawStyleResource {
  id: string;
  num: number;
  groupCode: string;
  category: string;
  categoryEn: string;
  enName: string;
  reference: string;
  image: string;
  featuresZh: string;
  featuresEn: string;
}

export interface HandrawLayoutResource {
  id: string;
  categoryKey: string;
  category: string;
  categoryEn: string;
  zhName: string;
  enName: string;
  image: string;
  keywords: string[];
  promptZh: string;
  promptEn: string;
}

export interface HandrawColorResource {
  id: string;
  category: string;
  categoryEn: string;
  zhName: string;
  enName: string;
  tagline: string;
  image: string;
  promptZh: string;
  promptEn: string;
}

export interface HandrawToneResource {
  id: string;
  category: string;
  categoryEn: string;
  zhName: string;
  enName: string;
  descZh: string;
  descEn: string;
  image: string;
}

export const HANDRAW_STYLE_ALIASES: Record<string, string> = ${JSON.stringify(rawAliases, null, 1)};

export const HANDRAW_STYLES: HandrawStyleResource[] = ${JSON.stringify(styles, null, 1)};

export const HANDRAW_LAYOUTS: HandrawLayoutResource[] = ${JSON.stringify(layouts, null, 1)};

export const HANDRAW_COLORS: HandrawColorResource[] = ${JSON.stringify(colors, null, 1)};

export const HANDRAW_TONES: HandrawToneResource[] = ${JSON.stringify(tones, null, 1)};
`;

  fs.writeFileSync(OUT_FILE, content, "utf8");
  console.log(
    JSON.stringify(
      {
        outFile: OUT_FILE,
        packVersion,
        commit: commit.slice(0, 12),
        copiedImages,
        styles: styles.length,
        styleLocalImages: `${styleImgHit}/${styles.length}`,
        layouts: layouts.length,
        layoutLocalImages: `${layoutImgHit}/${layouts.length}`,
        colors: colors.length,
        colorLocalImages: `${colorImgHit}/${colors.length}`,
        tones: tones.length,
      },
      null,
      2,
    ),
  );
}

main();
