// 从 explame/handraw-style 本地仓库抽取画风/图型/配色全量目录：
//   STYLES.md/LAYOUTS.md/COLORS.md（中文）+ *_en.md（英文）→ handraw-resources.gen.ts
//   images/{individual,layouts,colors} → public/handraw/v1/images/（静态资源，按需加载）
// 并复制 LICENSE/ATTRIBUTION 到 public/handraw/v1/（MIT + 署名要求，见 https://github.com/yang0/handraw-style）。
// 用法：node scripts/extract-handraw.mjs [--skip-images]
import { cpSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(here, "../../..");
const SOURCE = join(REPO_ROOT, "explame/handraw-style");
const DEST_SRC = resolve(here, "../src/saios/pages/toolkit/handraw");
const DEST_PUBLIC = resolve(here, "../public/handraw/v1");
const SKIP_IMAGES = process.argv.includes("--skip-images");

if (!existsSync(SOURCE)) {
  console.error(`找不到 handraw-style 参考仓库：${SOURCE}`);
  process.exit(1);
}

const read = (name) => readFileSync(join(SOURCE, name), "utf8");

/** 版本锚点：优先 git 提交，退回文件修改日期。 */
function gitVersion() {
  try {
    const out = execSync('git log -1 --format="%H %ad" --date=short', { cwd: SOURCE, encoding: "utf8" }).trim();
    const [commit, date] = out.split(/\s+/);
    if (commit && date) return { commit, date, kind: "git" };
  } catch {
    // 非 git 检出
  }
  const mtime = statSync(join(SOURCE, "STYLES.md")).mtime;
  return { commit: "", date: mtime.toISOString().slice(0, 10), kind: "snapshot" };
}

const STYLE_PREFIX_CATEGORY = {
  FA: { zh: "国际社论幽默", en: "Editorial Humor" },
  FB: { zh: "经典绘本叙事", en: "Picture-Book Narrative" },
  FC: { zh: "现代平面艺术", en: "Modern Graphic Arts" },
  FD: { zh: "日本当代插画", en: "Contemporary Japanese Illustration" },
  FE: { zh: "新国风与传统工艺", en: "Neo-Chinese & Traditional Craft" },
  FF: { zh: "3D黏土毛毡与纸雕", en: "Clay, Felt & Paper Craft" },
  FG: { zh: "动漫和赛璐璐", en: "Anime & Cel Shading" },
  FH: { zh: "先锋实验与综合媒介", en: "Experimental & Mixed Media" },
  FI: { zh: "写实摄影与视觉大片", en: "Realistic & Cinematic" },
};
const LAYOUT_PREFIX_CATEGORY = {
  SC: { zh: "社媒卡", en: "Social Cards" },
  IG: { info: true, zh: "信息图", en: "Infographics" },
  SB: { zh: "漫画分镜", en: "Comic Storyboards" },
  IP: { zh: "IP设计", en: "IP Design" },
  EC: { zh: "电商", en: "E-commerce" },
};

function stripTags(text) {
  return text
    .replace(/<br\s*\/?>(\s*)?/g, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/`/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 逐行扫描图鉴表：标题行更新当前分类，图片单元格解析成条目。
 * 单元格自包含（img → 编号 → 名称 → 参考 → details），跨行不拼接。
 */
function scanGallery(content, cellRegex, mapCell) {
  const entries = [];
  let category = "";
  for (const line of content.split(/\r?\n/)) {
    const heading = line.match(/^#{2,3}\s+(.*)$/);
    if (heading) {
      category = heading[1].trim();
      continue;
    }
    if (!line.includes("<img src='images/")) continue;
    for (const match of line.matchAll(cellRegex)) {
      entries.push(mapCell(match, category));
    }
  }
  return entries;
}

function parseStyles() {
  const cellRegex = /<img src='(images\/individual\/[^']+\.webp)'[^>]*alt='([^']+)'[\s\S]*?\*\*([A-Z]{2}-\d{3})\*\*(?:\s*<small>\(#(\d+)\)<\/small>)?\s*·\s*([^<]+)<br>(?:<sub>[^<]*?[:：]\s*([^<]*)<\/sub><br>)?(?:<details><summary>[^<]*<\/summary><br>([\s\S]*?)<\/details>)?/g;
  const mapZh = (m, category) => ({
    id: m[3],
    num: m[4] ? Number(m[4]) : 0,
    enName: (m[5] || "").trim(),
    reference: (m[6] || "").trim(),
    image: m[1],
    featuresZh: stripTags(m[7] || ""),
    _categoryCell: category,
  });
  const zhEntries = scanGallery(read("STYLES.md"), cellRegex, mapZh);
  const enEntries = new Map(
    scanGallery(read("STYLES_en.md"), cellRegex, (m) => ({
      id: m[3],
      featuresEn: stripTags(m[7] || ""),
    })).map((entry) => [entry.id, entry.featuresEn]),
  );
  return zhEntries.map((entry) => {
    const prefix = entry.id.slice(0, 2);
    const meta = STYLE_PREFIX_CATEGORY[prefix];
    if (!meta) throw new Error(`未知画风前缀：${entry.id}`);
    const categoryMatch = entry._categoryCell.match(/^[A-Z]{2}\s*·\s*([^(（]+)/);
    return {
      id: entry.id,
      num: entry.num,
      category: meta.zh,
      categoryEn: meta.en,
      enName: entry.enName,
      reference: entry.reference,
      image: entry.image,
      featuresZh: entry.featuresZh,
      featuresEn: enEntries.get(entry.id) ?? "",
    };
  });
}

function parseLayouts() {
  const cellRegex = /<img src='(images\/layouts\/[^']+\.webp)'[^>]*alt='([^']+)'[\s\S]*?\*\*([A-Z]{2}-\d{3})\*\*\s*·\s*([^<]+)<br><details><summary>[^<]*<\/summary><br>([\s\S]*?)<\/details>/g;
  const mapZh = (m) => ({
    id: m[3],
    zhName: (m[4] || "").trim(),
    image: m[1],
    promptZh: stripTags(m[5] || ""),
  });
  const zhEntries = scanGallery(read("LAYOUTS.md"), cellRegex, mapZh);
  const enEntries = new Map(
    scanGallery(read("LAYOUTS_en.md"), cellRegex, (m) => ({
      id: m[3],
      promptEn: stripTags(m[5] || ""),
    })).map((entry) => [entry.id, entry.promptEn]),
  );
  return zhEntries.map((entry) => {
    const prefix = entry.id.slice(0, 2);
    const meta = LAYOUT_PREFIX_CATEGORY[prefix];
    if (!meta) throw new Error(`未知图型前缀：${entry.id}`);
    return {
      id: entry.id,
      category: meta.zh,
      categoryEn: meta.en,
      zhName: entry.zhName,
      image: entry.image,
      promptZh: entry.promptZh,
      promptEn: enEntries.get(entry.id) ?? "",
    };
  });
}

function parseColors() {
  const cellRegex = /<img src='(images\/colors\/[^']+\.webp)'[^>]*alt='([^']+)'[\s\S]*?\*\*([A-Z]{1,2}-\d{2})\*\*\s*·\s*([^<]+)<br><small>([^<]*)<\/small><br><details><summary>[^<]*<\/summary><br>([\s\S]*?)<\/details>/g;
  const mapZh = (m, category) => ({
    id: m[3],
    zhName: (m[4] || "").trim(),
    tagline: (m[5] || "").trim(),
    image: m[1],
    promptZh: stripTags(m[6] || ""),
    _categoryCell: category,
  });
  const zhEntries = scanGallery(read("COLORS.md"), cellRegex, mapZh);
  const enEntries = new Map(
    scanGallery(read("COLORS_en.md"), cellRegex, (m) => ({
      id: m[3],
      promptEn: stripTags(m[6] || ""),
    })).map((entry) => [entry.id, entry.promptEn]),
  );
  const sheetCategory = (cell) => {
    const match = cell.match(/^\d+\.\s*([^(（]+)/);
    return match ? match[1].trim() : "";
  };
  return zhEntries.map((entry) => {
    const enNameMatch = entry.promptZh.match(/[（(]([^）)]+)[）)]/);
    return {
      id: entry.id,
      category: sheetCategory(entry._categoryCell),
      zhName: entry.zhName,
      enName: enNameMatch ? enNameMatch[1].trim() : entry.zhName,
      tagline: entry.tagline,
      image: entry.image,
      promptZh: entry.promptZh,
      promptEn: enEntries.get(entry.id) ?? "",
    };
  });
}

function main() {
  const version = gitVersion();
  const styles = parseStyles();
  const layouts = parseLayouts();
  const colors = parseColors();

  const expect = (list, count, label) => {
    if (list.length !== count) {
      console.error(`${label} 抽取数量不符：得到 ${list.length}，应为 ${count}`);
      process.exit(1);
    }
    const ids = new Set(list.map((entry) => entry.id));
    if (ids.size !== list.length) {
      console.error(`${label} 存在重复编号`);
      process.exit(1);
    }
    for (const entry of list) {
      if (!entry.image || !(entry.featuresZh || entry.promptZh || entry.featuresZh === "")) {
        console.error(`${label} 条目缺字段：${entry.id}`);
        process.exit(1);
      }
    }
  };
  expect(styles, 372, "画风");
  expect(layouts, 170, "图型");
  expect(colors, 36, "配色");
  for (const style of styles) {
    if (!style.enName) {
      console.error(`画风条目缺英文名：${style.id}`);
      process.exit(1);
    }
  }
  const noFeatures = styles.filter((style) => !style.featuresZh).length;
  if (noFeatures > 0) console.log(`提示：${noFeatures} 条画风在源图鉴中没有核心特征文本，将以英文名+参考来源兜底。`);

  const generatedAt = new Date().toISOString().slice(0, 10);
  const banner = `// 由 scripts/extract-handraw.mjs 生成：来源 explame/handraw-style（MIT + 署名要求，作者 yang0）
// 版本：git ${version.commit || version.date}（${version.date}）；生成日期 ${generatedAt}。请勿手改，重跑脚本再生成。
export const HANDRAW_SOURCE_VERSION = {
  kind: ${JSON.stringify(version.kind)},
  commit: ${JSON.stringify(version.commit)},
  date: ${JSON.stringify(version.date)},
  generatedAt: ${JSON.stringify(generatedAt)},
} as const;

export interface HandrawStyleResource {
  id: string;
  num: number;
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
  category: string;
  categoryEn: string;
  zhName: string;
  image: string;
  promptZh: string;
  promptEn: string;
}

export interface HandrawColorResource {
  id: string;
  category: string;
  zhName: string;
  enName: string;
  tagline: string;
  image: string;
  promptZh: string;
  promptEn: string;
}

export const HANDRAW_STYLES: HandrawStyleResource[] = ${JSON.stringify(styles, null, 1)};

export const HANDRAW_LAYOUTS: HandrawLayoutResource[] = ${JSON.stringify(layouts, null, 1)};

export const HANDRAW_COLORS: HandrawColorResource[] = ${JSON.stringify(colors, null, 1)};
`;

  mkdirSync(DEST_SRC, { recursive: true });
  writeFileSync(join(DEST_SRC, "handraw-resources.gen.ts"), banner, "utf8");

  if (!SKIP_IMAGES) {
    mkdirSync(join(DEST_PUBLIC, "images"), { recursive: true });
    for (const dir of ["individual", "layouts", "colors"]) {
      cpSync(join(SOURCE, "images", dir), join(DEST_PUBLIC, "images", dir), { recursive: true });
    }
    cpSync(join(SOURCE, "LICENSE"), join(DEST_PUBLIC, "LICENSE"));
    writeFileSync(
      join(DEST_PUBLIC, "ATTRIBUTION.md"),
      [
        "# 手绘资源来源与署名",
        "",
        `- 来源仓库：https://github.com/yang0/handraw-style（原作者 yang0）`,
        `- 版本：git ${version.commit || version.date}（${version.date}），抽取日期 ${generatedAt}`,
        `- 许可：MIT License（含署名要求）：保留原作者署名与仓库链接（详见同目录 LICENSE）`,
        `- 目录内容：styles（372）/ layouts（170）/ colors（36）条目样图，仅作画风参考样图使用`,
      ].join("\n"),
      "utf8",
    );
  }

  const sizeOf = (path) => {
    try {
      return `${(statSync(path).size / 1024 / 1024).toFixed(1)}MB`;
    } catch {
      return "n/a";
    }
  };
  console.log(`画风 ${styles.length} / 图型 ${layouts.length} / 配色 ${colors.length}，版本 git ${version.commit || version.date}（${version.date}）`);
  console.log(`生成 gen.ts：${join(DEST_SRC, "handraw-resources.gen.ts")}`);
  if (!SKIP_IMAGES) console.log(`静态样图：${DEST_PUBLIC} (${sizeOf(join(DEST_PUBLIC, "images"))})`);
}

main();
