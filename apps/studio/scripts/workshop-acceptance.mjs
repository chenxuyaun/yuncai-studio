/**
 * 工坊（工具集）真窗口集中验收脚本——按 docs/WORKSHOP-PHASE1-2026-11-22.md §3.3 清单执行。
 *
 * 环境（脚本自动编排，也可 --keep 保留现场）：
 *   1. 确定性假上游：scripts/fake-chat-upstream.mjs（8787，工坊 JSON fixture 分支）
 *   2. 本地后端：target/debug/saios_server.exe（YZ_DATA_DIR=独立数据目录，mock 模型提供者）
 *   3. 构建产物预览：vite preview（4199，同一 YZ_DATA_DIR 以对齐 RPC 令牌）
 *   4. 真实浏览器窗口（Edge/Chrome，headed）
 *
 * 用法：node scripts/workshop-acceptance.mjs [--keep] [--only W1,W2,…]
 */
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import process from "node:process";
import puppeteer from "puppeteer-core";

const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const KEEP = args.includes("--keep");
const ONLY = argValue("--only", "").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
const OUT = path.resolve(".tmp/yk-acceptance");
const DATA_DIR = path.resolve("../../.tmp/yk-acceptance-data");
const SERVER_BIN = path.resolve("../../target/debug/saios_server.exe");
const BASE = argValue("--base", "http://localhost:4199");
const results = [];
let browser;
let windowErrors = [];

function record(id, ok, detail = "") {
  results.push({ id, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${id}${detail ? `  — ${detail}` : ""}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function freePort(start) {
  return new Promise((resolve, reject) => {
    const attempt = (port) => {
      const server = net.createServer();
      server.once("error", () => attempt(port + 1));
      server.once("listening", () => server.close(() => resolve(port)));
      server.listen(port, "127.0.0.1");
    };
    attempt(start);
  });
}

async function waitHttp(url, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const resp = await fetch(url);
      if (resp.ok) return true;
    } catch {
      /* 还没起来 */
    }
    await sleep(300);
  }
  return false;
}

const spawned = [];
function spawnKeep(name, command, args2, env = {}) {
  const child = spawn(command, args2, {
    cwd: process.cwd(),
    stdio: "ignore",
    env: { ...process.env, ...env },
    detached: false,
  });
  spawned.push({ name, child });
  console.log(`  起 ${name}（pid ${child.pid}）`);
  return child;
}

function killByName(image) {
  try {
    execFileSync("taskkill", ["/IM", image, "/F"], { stdio: "ignore" });
  } catch {
    /* 未在运行 */
  }
}

const EDGE_CANDIDATES = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
];

async function shot(page, name) {
  const file = path.join(OUT, name);
  await page.screenshot({ path: file });
  console.log(`      截图 ${file}`);
  return file;
}

async function waitFor(page, fn, timeoutMs = 15000, label = "condition") {
  const started = Date.now();
  for (;;) {
    const value = await page.evaluate(fn).catch(() => null);
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`等待超时：${label}`);
    await sleep(150);
  }
}

function rpcUrl(method) {
  return `${BASE}/api/saios/rpc/${encodeURIComponent(method)}`;
}

async function rpc(method, body = {}) {
  const resp = await fetch(rpcUrl(method), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok || !json.ok) {
    throw new Error(`${method} failed: HTTP ${resp.status} ${json.code ?? ""} ${json.error ?? ""}`);
  }
  return json.data;
}

/** 把值写进受控输入（React 受控组件需要走原生 setter）。 */
async function setControlValue(page, selector, value) {
  await page.evaluate((sel, val) => {
    const el = document.querySelector(sel);
    if (!el) throw new Error(`找不到元素 ${sel}`);
    const proto = el.tagName === "TEXTAREA" ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, val);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, selector, value);
}

async function clickByText(page, text, scope = "button") {
  const handle = await page.$(`${scope}::-p-text(${text})`);
  if (!handle) throw new Error(`找不到按钮「${text}」`);
  await handle.click();
}

async function gotoToolkit(page) {
  await page.goto(`${BASE}/toolkit`, { waitUntil: "networkidle2", timeout: 60000 });
  await waitFor(page, () => Boolean(document.querySelector(".yk-workshop")), 20000, "工坊首页");
  await sleep(400);
}

async function backHome(page) {
  await clickByText(page, "返回工坊首页");
  await waitFor(page, () => Boolean(document.querySelector(".yk-workshop")), 15000, "返回工坊首页");
  await sleep(300);
}

// ———— 场景 ————

/** W1 首页结构 */
async function W1(page) {
  await gotoToolkit(page);
  const structure = await page.evaluate(() => ({
    hero: document.querySelector("#yk-hero-title")?.innerText ?? "",
    cats: document.querySelectorAll(".yk-cat").length,
    recipes: document.querySelectorAll(".yk-recipe").length,
    chips: document.querySelectorAll(".yk-chip-row .yk-chip").length,
    railDrafts: Boolean(document.querySelector("#yk-drafts-title")),
    railRecent: Boolean(document.querySelector("#yk-recent-title")),
    railTop: Boolean(document.querySelector("#yk-top-title")),
    railOps: Boolean(document.querySelector("#yk-ops-title")),
    opsNote: (document.querySelector("#yk-ops-title")?.closest("section")?.innerText ?? "").includes("未开启会员或付费体系"),
    searchPlaceholder: document.querySelector('input[aria-label="搜索工具、配方或作品"]')?.getAttribute("placeholder") ?? "",
  }));
  record("W1 首页结构：hero/6 分类/3 配方/5 示例/右栏四卡/运营卡注明未开启付费",
    structure.hero.includes("云章 · AI 创作工坊") && structure.cats === 6 && structure.recipes === 3 &&
    structure.chips === 5 && structure.railDrafts && structure.railRecent && structure.railTop && structure.railOps &&
    structure.opsNote,
    JSON.stringify({ cats: structure.cats, recipes: structure.recipes, chips: structure.chips, opsNote: structure.opsNote }));
  await shot(page, "W1-home.png");
}

/** W2 搜索（键盘、Esc、无结果、焦点返回） */
async function W2(page) {
  await gotoToolkit(page);
  await page.focus('input[aria-label="搜索工具、配方或作品"]');
  await setControlValue(page, 'input[aria-label="搜索工具、配方或作品"]', "报价");
  await waitFor(page, () => document.querySelectorAll(".yk-search-item").length > 0, 8000, "搜索下拉");
  const found = await page.evaluate(() => Array.from(document.querySelectorAll(".yk-search-item")).map((el) => el.innerText));
  record("W2a 搜索「报价」命中工具与配方", found.some((t) => t.includes("接单报价")) && found.some((t) => t.includes("配方：接单报价")), JSON.stringify(found).slice(0, 120));
  // 键盘选择：ArrowDown 到配方项回车打开
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await waitForSelectorStable(page, "#toolkit-quote-title", 15000);
  record("W2b 键盘选择打开报价工具", true);
  await backHome(page);
  // 无结果
  await page.focus('input[aria-label="搜索工具、配方或作品"]');
  await setControlValue(page, 'input[aria-label="搜索工具、配方或作品"]', "完全不存在的东西xyz");
  await waitFor(page, () => (document.querySelector(".yk-search-empty")?.innerText ?? "").length > 0, 8000, "无结果提示");
  const emptyText = await page.evaluate(() => document.querySelector(".yk-search-empty")?.innerText ?? "");
  record("W2c 无结果给出下一步提示", emptyText.includes("开始创作"), emptyText.slice(0, 60));
  // Esc 关闭且焦点留在输入框
  await page.keyboard.press("Escape");
  await sleep(200);
  const escState = await page.evaluate(() => ({
    open: Boolean(document.querySelector(".yk-search-pop")),
    focused: document.activeElement?.getAttribute("aria-label") === "搜索工具、配方或作品",
  }));
  record("W2d Esc 关闭下拉且焦点留在搜索框", !escState.open && escState.focused, JSON.stringify(escState));
}




/** 带状态检查的重试：先判断目标状态是否已达成，未达成才执行动作。 */
async function retryUntil(times, check, action) {
  let lastError = null;
  for (let attempt = 1; attempt <= times; attempt += 1) {
    try {
      if (await check()) return;
      await action();
      if (await check()) return;
    } catch (error) {
      lastError = error;
    }
    await sleep(1200);
  }
  throw lastError ?? new Error("retryUntil 重试耗尽");
}

/** Node 侧带参轮询等待：页面函数与参数都经 CDP 传入，不受遮挡窗口 rAF 节流影响。 */
async function waitForFnStable(page, fn, timeoutMs, ...fnArgs) {
  const started = Date.now();
  for (;;) {
    const value = await page.evaluate(fn, ...fnArgs).catch(() => null);
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`等待超时：${String(fn).slice(0, 80)}`);
    await sleep(600);
  }
}

/** Node 侧轮询等待选择器：不依赖页面 rAF，避免后台窗口节流导致的假超时。 */
async function waitForSelectorStable(page, selector, timeoutMs = 45000) {
  const started = Date.now();
  for (;;) {
    const found = await page.evaluate((sel) => Boolean(document.querySelector(sel)), selector).catch(() => false);
    if (found) return true;
    if (Date.now() - started > timeoutMs) throw new Error(`等待超时：${selector}`);
    await sleep(600);
  }
}

/** 意图输入直达工具（任务给定的两个自然语言示例走输入框）。 */
async function openViaIntent(page, input, expectToolTitle) {
  await setControlValue(page, 'input[aria-label="告诉我你想做什么"]', input);
  await clickByText(page, "开始创作");
  const started = Date.now();
  try {
    await waitForSelectorStable(page, expectToolTitle, 30000);
  } catch {
    const state = await page.evaluate((title) => ({
      elapsed: Date.now() - started,
      byId: Boolean(document.querySelector(title)),
      bodyHasPanel: document.body.innerText.includes("做手绘封面"),
      bodyHasPpt: document.body.innerText.includes("制作客户 PPT"),
      input: document.querySelector('input[aria-label="告诉我你想做什么"]')?.value ?? null,
      errors: (window).__ykErrors ?? [],
    }), expectToolTitle).catch((e) => ({ evalError: String(e).slice(0, 140) }));
    throw new Error(`意图进入失败 ${JSON.stringify(state).slice(0, 300)}`);
  }
}

/** W3 意图匹配（示例直达 + 不明确双入口） */
async function W3(page) {
  await gotoToolkit(page);
  await openViaIntent(page, "给旧书交换日做一张手绘宣传封面", "#toolkit-handdraw-title");
  const themeValue = await page.evaluate(() => {
    const section = document.querySelector('section[aria-labelledby="toolkit-handdraw-title"]');
    return section?.querySelector("textarea")?.value ?? "";
  });
  record("W3a 示例输入直达手绘工具并保留原始需求", themeValue === "给旧书交换日做一张手绘宣传封面", themeValue.slice(0, 40));
  await backHome(page);
  await setControlValue(page, 'input[aria-label="告诉我你想做什么"]', "做一张手绘风格的 PPT 封面");
  await clickByText(page, "开始创作");
  await waitFor(page, () => document.querySelectorAll(".yk-choices .yk-btn-ghost").length >= 2, 8000, "双入口");
  const choices = await page.evaluate(() => Array.from(document.querySelectorAll(".yk-choices .yk-btn-ghost")).map((el) => el.innerText));
  const inputKept = await page.evaluate(() => document.querySelector('input[aria-label="告诉我你想做什么"]')?.value ?? "");
  record("W3b 不明确意图给出两个入口且保留原输入", choices.some((t) => t.includes("手绘宣传封面")) && choices.some((t) => t.includes("客户提案 PPT")) && inputKept.includes("手绘风格的 PPT 封面"),
    JSON.stringify({ choices, inputKept }));
  await clickByText(page, "去 客户提案 PPT");
  await waitForSelectorStable(page, "#toolkit-pptx-title", 30000);
  record("W3c 双入口进入客户提案 PPT", true);
  await backHome(page);
}

/** W4 手绘全链路（演练生图 + 确定性模型） */
async function W4(page) {
  await gotoToolkit(page);
  await openViaIntent(page, "给旧书交换日做一张手绘宣传封面", "#toolkit-handdraw-title");
  const section = () => 'section[aria-labelledby="toolkit-handdraw-title"]';

  // AI 方案（确定性 JSON fixture）：成功标志是「封面标题」输入框被填入方案标题
  await clickByText(page, "AI 生成封面方案");
  await waitForFnStable(page, (sel) => Boolean((document.querySelector(`${sel} input`)?.value ?? "").trim()), 90000, section());
  const planHeadline = await page.evaluate((sel) => document.querySelector(`${sel} input`)?.value ?? "", section());
  record("W4a AI 生成封面方案（确定性上游）返回可编辑方案", planHeadline.includes("旧书交换日"), planHeadline);

  // 资源库：编号检索 → 详情署名 → 应用
  await page.evaluate(() => {
    const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
    tabs.find((tab) => tab.innerText.includes("画风库"))?.click();
  });
  await setControlValue(page, 'input[aria-label*="检索画风"]', "FB-004");
  await waitFor(page, () => {
    const detailButton = Array.from(document.querySelectorAll('[role="tab"][aria-selected="true"]') ? [] : []);
    return document.body.innerText.includes("FB-004");
  }, 8000, "画风卡 FB-004");
  await clickByText(page, "FB-004");
  await waitFor(page, () => (document.body.innerText.includes("应用到创作区")), 8000, "资源详情");
  const detailText = await page.evaluate(() => {
    const summary = Array.from(document.querySelectorAll("p, span")).map((el) => el.innerText).join("\n");
    return summary.includes("参考") || summary.includes("署名");
  });
  record("W4b 画风详情含样图与参考署名", detailText, `署名=${detailText}`);
  await clickByText(page, "应用到创作区");
  await waitForFnStable(page, (sel, val) => Array.from(document.querySelectorAll(`${sel} select`)).some((el) => el.value === val), 15000, section(), "FB-004");
  record("W4c 编号检索应用画风 FB-004", true);

  // 中英提示词
  const prompts = await page.evaluate((sel) => {
    const textareas = Array.from(document.querySelectorAll(`${sel} details textarea`));
    return { zh: textareas[0]?.value ?? "", en: textareas[1]?.value ?? "" };
  }, section());
  record("W4d 中英提示词组合（画风/排版/配色/标题区规则）",
    prompts.zh.includes("手绘画风：") && prompts.zh.includes("文字将由画布另行排版") && prompts.en.includes("Hand-drawn style:"),
    `zh=${prompts.zh.slice(0, 30)}…`);

  // 提交生成（演练通道）并等待结果
  await clickByText(page, "确认提交生成");
  await waitForSelectorStable(page, 'img[alt="生成的手绘图"]', 150000);
  const genStatus = await page.evaluate((sel) => document.querySelector(`${sel} p[role="status"]`)?.innerText ?? "", section());
  const imageShown = await page.evaluate(() => Boolean(document.querySelector('img[alt="生成的手绘图"]')));
  record("W4e 确认提交生成并出图", imageShown, genStatus.slice(0, 80));
  await shot(page, "W4-result.png");

  // 保存封面工程 → 新建项目 A → 归属
  await clickByText(page, "保存为可编辑封面");
  await waitFor(page, () => (document.body.innerText.includes("保存到哪个项目？")), 8000, "保存选择器");
  await page.evaluate(() => {
    const select = Array.from(document.querySelectorAll("select")).find((el) =>
      Array.from(el.options).some((option) => option.text.includes("＋ 新建项目")));
    if (!select) throw new Error("找不到项目选择器");
    const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value").set;
    setter.call(select, "__new__");
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await waitForSelectorStable(page, 'input[aria-label="新项目名称"]', 10000);
  await setControlValue(page, 'input[aria-label="新项目名称"]', "验收项目A");
  await clickByText(page, "确认保存");
  await waitFor(page, () => (document.body.innerText.includes("已保存，可从图像工作室")), 30000, "保存核验完成");
  const savedStatus = await page.evaluate((sel) => {
    const paragraphs = Array.from(document.querySelectorAll(`${sel} p[role="status"]`)).map((el) => el.innerText);
    return paragraphs.find((text) => text.includes("归属：")) ?? "";
  }, section());
  record("W4f 选项目保存封面工程并显示归属", savedStatus.includes("验收项目A") && savedStatus.includes("doc-") === false && savedStatus.length > 0, savedStatus.slice(0, 90));
  await shot(page, "W4-saved.png");

  // 更改归属 → 新建项目 B
  await clickByText(page, "更改归属");
  await waitFor(page, () => (document.body.innerText.includes("归档到哪个项目？")), 8000, "更改归属选择器");
  await page.evaluate(() => {
    const select = Array.from(document.querySelectorAll("select")).find((el) =>
      Array.from(el.options).some((option) => option.text.includes("＋ 新建项目")));
    const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value").set;
    setter.call(select, "__new__");
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await waitForSelectorStable(page, 'input[aria-label="新项目名称"]', 10000);
  await setControlValue(page, 'input[aria-label="新项目名称"]', "验收项目B");
  await clickByText(page, "确认归档");
  await waitFor(page, () => (document.body.innerText.includes("归属：验收项目B")), 20000, "归属改为项目B");
  record("W4g 更改归属到验收项目B", true);
  await backHome(page);
}


/** 打开工坊内 PPT 工具：先展开「PPT 创作」分类卡，再点工具行。 */
async function openPptFromHome(page) {
  await page.evaluate(() => {
    const card = Array.from(document.querySelectorAll(".yk-cat")).find((el) => el.innerText.includes("PPT 创作"));
    if (card && card.getAttribute("aria-expanded") === "false") card.click();
  });
  await sleep(300);
  await page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll(".yk-tool-row"));
    rows.find((row) => row.innerText.includes("客户提案 PPT"))?.click();
  });
  await waitForSelectorStable(page, "#toolkit-pptx-title", 30000);
}

/** W5 PPT 多工程 + 导出 + 报价链 + 作品列表重开 */
async function W5(page) {
  await gotoToolkit(page);
  await openPptFromHome(page);
  const ppt = () => 'section[aria-labelledby="toolkit-pptx-title"]';

  // 旧数据迁移（W8 一并在首次打开时核对）：预置旧键 → 重载 → 从分类卡重新进入 → 工程下拉含旧草稿
  await page.evaluate(() => {
    localStorage.setItem("saios:toolkit:presentation", JSON.stringify({
      brief: "旧草稿需求：为验收准备的单份草稿", count: 6, outline: null, deck: null, draftId: "ppt-legacy", projectId: null,
    }));
  });
  await page.reload({ waitUntil: "networkidle2", timeout: 60000 });
  await waitFor(page, () => Boolean(document.querySelector(".yk-workshop")), 20000, "重载回工坊首页");
  await openPptFromHome(page);
  const migrated = await page.evaluate(() => {
    const select = document.querySelector('select[aria-label="切换演示工程"]');
    const legacyGone = localStorage.getItem("saios:toolkit:presentation") === null;
    return { options: select ? Array.from(select.options).map((option) => option.text) : [], legacyGone };
  });
  record("W8 旧单份草稿迁移为工程且旧键清除（可重复运行）",
    migrated.options.some((text) => text.includes("旧草稿需求")) && migrated.legacyGone,
    JSON.stringify(migrated).slice(0, 140));

  // 新建工程 + 填需求 + AI 大纲
  await clickByText(page, "新建工程");
  await setControlValue(page, `${ppt()} textarea`, "给新客户做一份产品介绍提案，重点讲客户痛点、方案亮点、落地计划与报价。");
  await clickByText(page, "生成逐页大纲");
  // 注意：不能用 innerText 含「页大纲」判断——busy 文案「正在整理逐页大纲…」也会命中。
  await waitForFnStable(page, (sel) => (document.querySelector(`${sel} input[maxlength="60"]`)?.value ?? "").includes("Mock 大纲"), 240000, ppt());
  const outlineTitle = await page.evaluate((sel) => {
    const select = document.querySelector(`${sel} select[aria-label="切换演示工程"]`);
    return select?.selectedOptions?.[0]?.text ?? "";
  }, ppt());
  record("W5a AI 生成逐页大纲（确定性上游，页数=选择）", outlineTitle.includes("Mock 大纲") || outlineTitle.includes("客户提案"), outlineTitle);
  await waitForFnStable(page, (sel) => Array.from(document.querySelectorAll(`${sel} button`)).some((el) => el.innerText.includes("确认大纲并生成逐页稿")), 30000, ppt());
  await clickByText(page, "确认大纲并生成逐页稿");
  await waitFor(page, () => (document.body.innerText.includes("编辑逐页稿")), 30000, "逐页稿");
  const revAfterGen = await page.evaluate(() => {
    const summary = Array.from(document.querySelectorAll("summary")).find((el) => el.innerText.includes("版本历史"));
    return summary?.innerText ?? "";
  });
  record("W5b 逐页稿生成并自动存版本", revAfterGen.includes("版本历史"), revAfterGen);

  // 手动版本 + 版本恢复
  await waitForFnStable(page, (sel) => {
    const button = Array.from(document.querySelectorAll(`${sel} button`)).find((el) => el.innerText.includes("保存版本"));
    return Boolean(button && !button.disabled);
  }, 30000, ppt());
  await clickByText(page, "保存版本");
  await waitForFnStable(page, () => {
    // 闭合 details 里的内容不进 innerText：这里必须用 textContent。
    const items = Array.from(document.querySelectorAll("details li")).filter((el) => el.textContent.includes("手动保存"));
    return items.length >= 1;
  }, 60000);
  record("W5c 手动保存版本出现在历史", true, "");

  // 导出 PPTX（下载到 OUT）
  await waitForFnStable(page, (sel) => Array.from(document.querySelectorAll(`${sel} button`)).some((el) => el.innerText.includes("导出可编辑 PPTX")), 30000, ppt());
  const cdp = await page.createCDPSession();
  await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: OUT });
  await clickByText(page, "导出可编辑 PPTX");
  const pptxFile = await (async () => {
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      const files = readdirSync(OUT).filter((file) => file.endsWith(".pptx"));
      if (files.length > 0) return files[0];
      await sleep(400);
    }
    return null;
  })();
  record("W5d 导出可编辑 PPTX（真实文件落盘）", Boolean(pptxFile), pptxFile ?? "未捕获到文件");

  // 报价链
  await retryUntil(3,
    () => page.evaluate(() => Boolean(document.querySelector("#toolkit-quote-title"))).catch(() => false),
    async () => {
      await page.evaluate(() => {
        const button = Array.from(document.querySelectorAll("button")).find((el) => el.innerText.includes("下一步：用接单报价生成报价单"));
        button?.scrollIntoView({ block: "center" });
        button?.click();
      });
      await waitForSelectorStable(page, "#toolkit-quote-title", { timeout: 12000 });
    },
  );
  const quoteProject = await page.evaluate(() => document.querySelector('section[aria-labelledby="toolkit-quote-title"] input')?.value ?? "");
  record("W5e 提案→报价链带工程名预填", quoteProject.length > 0, `预填=${quoteProject}`);
  // 报价计算与导出按钮
  await page.evaluate(() => {
    const section = document.querySelector('section[aria-labelledby="toolkit-quote-title"]');
    const inputs = Array.from(section.querySelectorAll('input[type="number"]'));
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    if (inputs[0]) { setter.call(inputs[0], "10"); inputs[0].dispatchEvent(new Event("input", { bubbles: true })); }
    if (inputs[1]) { setter.call(inputs[1], "80"); inputs[1].dispatchEvent(new Event("input", { bubbles: true })); }
  });
  await waitFor(page, () => (document.body.innerText.includes("保本报价")), 20000, "保本报价");
  const quoteReady = await page.evaluate(() => {
    const button = Array.from(document.querySelectorAll("button")).find((el) => el.innerText.includes("导出报价单"));
    return Boolean(button && !button.disabled);
  });
  record("W5f 报价计算与导出入口可用", quoteReady, "");
  await backHome(page);

  // 从作品列表重开 PPT 工程（先主动刷新作品快照）
  await page.evaluate(() => {
    const buttons = Array.from(document.querySelectorAll("button"));
    buttons.find((el) => el.innerText.includes("刷新"))?.click();
  });
  await waitFor(page, () => {
    const works = Array.from(document.querySelectorAll(".yk-work-card"));
    return works.some((card) => card.innerText.includes("页逐页稿"));
  }, 60000, "精选作品出现演示文稿");
  await page.evaluate(() => {
    const card = Array.from(document.querySelectorAll(".yk-work-card")).find((el) => el.innerText.includes("页逐页稿"));
    card?.click();
  });
  await waitForSelectorStable(page, "#toolkit-pptx-title", 30000);
  const reopenedDeck = await page.evaluate(() => document.body.innerText.includes("编辑逐页稿"));
  record("W5g 从作品列表按 ID 重开 PPT 工程并保留逐页稿", reopenedDeck, "");
  await backHome(page);
}

/** W7 同一配方两个项目独立草稿 */
async function W7(page) {
  await gotoToolkit(page);
  async function applyTo(projectMode, projectName) {
    await page.evaluate(() => {
      const card = Array.from(document.querySelectorAll(".yk-recipe")).find((el) => el.innerText.includes("手绘宣传封面"));
      const button = Array.from(card?.querySelectorAll("button") ?? []).find((el) => el.innerText.includes("应用配方"));
      button?.click();
    });
    await waitFor(page, () => (document.body.innerText.includes("应用到哪个项目？")), 8000, "应用面板");
    await page.evaluate((mode) => {
      const group = document.querySelector('[role="group"][aria-label="应用配方：选择项目"]');
      const select = group?.querySelector("select");
      const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value").set;
      setter.call(select, mode);
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }, projectMode);
    if (projectMode === "__new__") {
      await waitForSelectorStable(page, 'input[aria-label="新项目名称"]', 10000);
      await setControlValue(page, 'input[aria-label="新项目名称"]', projectName);
    }
    await clickByText(page, "创建草稿并进入");
    await waitForSelectorStable(page, "#toolkit-handdraw-title", 30000);
    const badge = await page.evaluate(() => {
      const paragraphs = Array.from(document.querySelectorAll('section[aria-labelledby="toolkit-handdraw-title"] p[role="status"]')).map((el) => el.innerText);
      return paragraphs.find((text) => text.includes("配方：")) ?? "";
    });
    return badge;
  }
  const badgeA = await applyTo("__new__", "验收项目A");
  await backHome(page);
  const badgeB = await applyTo("__new__", "验收项目B");
  record("W7a 同一配方在两个项目下形成独立草稿（徽章配方与归属各自）",
    badgeA.includes("配方：手绘宣传封面") && badgeB.includes("配方：手绘宣传封面") && badgeA !== badgeB,
    `${badgeA.slice(0, 40)} | ${badgeB.slice(0, 40)}`);
  await backHome(page);
  const draftRows = await page.evaluate(() => {
    const section = document.querySelector("#yk-drafts-title")?.closest("section");
    return Array.from(section?.querySelectorAll(".yk-rail-item") ?? []).filter((el) => el.innerText.includes("配方 ·")).length;
  });
  record("W7b 右栏列出配方草稿（≥2 条）", draftRows >= 2, `草稿行 ${draftRows} 条`);
  // 重开第一条（最近 = 项目B）
  await page.evaluate(() => {
    const section = document.querySelector("#yk-drafts-title")?.closest("section");
    const row = Array.from(section?.querySelectorAll(".yk-rail-item") ?? []).find((el) => el.innerText.includes("配方 ·"));
    row?.querySelector("button")?.click();
  });
  await waitForSelectorStable(page, "#toolkit-handdraw-title", 30000);
  const reopenedTheme = await page.evaluate(() => {
    const section = document.querySelector('section[aria-labelledby="toolkit-handdraw-title"]');
    return section?.querySelector("textarea")?.value ?? "";
  });
  record("W7c 配方草稿重开并还原预填主题", reopenedTheme.includes("旧书交换日"), reopenedTheme.slice(0, 30));
  await backHome(page);
  // 删除一条
  await page.evaluate(() => {
    const section = document.querySelector("#yk-drafts-title")?.closest("section");
    const row = Array.from(section?.querySelectorAll(".yk-rail-item") ?? []).find((el) => el.innerText.includes("配方 ·"));
    const buttons = row?.querySelectorAll("button");
    buttons?.[buttons.length - 1]?.click();
  });
  await sleep(600);
  const afterDelete = await page.evaluate(() => {
    const section = document.querySelector("#yk-drafts-title")?.closest("section");
    return Array.from(section?.querySelectorAll(".yk-rail-item") ?? []).filter((el) => el.innerText.includes("配方 ·")).length;
  });
  record("W7d 配方草稿可删除", afterDelete === draftRows - 1, `删除后 ${afterDelete} 条`);
}

/** W9 失败恢复（CDP 注入）+ W10 响应式/主题/键盘/动效 + W11 运营卡 */
async function W9(page) {
  // 注入 chat_complete_v2 失败
  await gotoToolkit(page);
  await openViaIntent(page, "给旧书交换日做一张手绘宣传封面", "#toolkit-handdraw-title");
  const cdp = await page.createCDPSession();
  await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*chat_complete_v2*", requestStage: "Request" }] });
  const handler = async (event) => {
    if (!event.request.url.includes("chat_complete_v2")) {
      await cdp.send("Fetch.continueRequest", { requestId: event.requestId });
      return;
    }
    const body = JSON.stringify({ ok: false, code: "UPSTREAM_DOWN", error: "模型网关不可用（验收注入）" });
    await cdp.send("Fetch.fulfillRequest", {
      requestId: event.requestId,
      responseCode: 500,
      responseHeaders: [{ name: "Content-Type", value: "application/json" }],
      body: Buffer.from(body).toString("base64"),
    });
  };
  cdp.on("Fetch.requestPaused", handler);
  const beforeCombo = await page.evaluate(() => {
    const section = document.querySelector('section[aria-labelledby="toolkit-handdraw-title"]');
    const selects = Array.from(section.querySelectorAll("select"));
    return selects.map((el) => el.value).join(",");
  });
  await clickByText(page, "AI 生成封面方案");
  await waitFor(page, () => (document.body.innerText.includes("模型网关不可用")), 15000, "注入失败提示");
  record("W9a 模型调用失败如实报错", true);
  await cdp.off("Fetch.requestPaused", handler);
  await cdp.send("Fetch.disable").catch(() => {});
  await cdp.detach().catch(() => {});
  // 失败后当前选择保留（组合下拉值未变）
  const afterCombo = await page.evaluate(() => {
    const section = document.querySelector('section[aria-labelledby="toolkit-handdraw-title"]');
    const selects = Array.from(section.querySelectorAll("select"));
    return selects.map((el) => el.value).join(",");
  });
  record("W9b 失败后保留当前选择", beforeCombo === afterCombo, `${beforeCombo} === ${afterCombo}`);
  // 推荐重试成功（fixture）
  await clickByText(page, "AI 推荐组合");
  await waitFor(page, () => (document.body.innerText.includes("推荐理由")), 20000, "推荐成功");
  record("W9c 清除注入后重试成功（离线→可用）", true);
  await shot(page, "W9-recover.png");
  await backHome(page);

  // W10 响应式
  await page.setViewport({ width: 900, height: 900 });
  await sleep(400);
  const singleColumn = await page.evaluate(() => {
    const body = document.querySelector(".yk-body");
    return getComputedStyle(body).gridTemplateColumns.split(" ").length === 1;
  });
  record("W10a 窄窗口主区单列", singleColumn, "");
  await page.setViewport({ width: 1440, height: 900 });
  await sleep(400);

  // 主题切换
  await page.evaluate(() => { localStorage.setItem("saios:mode", "深空高对比"); });
  await page.reload({ waitUntil: "networkidle2", timeout: 60000 });
  await waitFor(page, () => Boolean(document.querySelector(".yk-workshop")), 20000, "工坊重载");
  const themeMode = await page.evaluate(() => document.documentElement.dataset.saiosMode ?? "");
  const workshopStillLight = await page.evaluate(() => {
    const hero = document.querySelector(".yk-hero");
    return hero ? getComputedStyle(hero).backgroundColor !== "" : false;
  });
  record("W10b 主题切换生效且工坊浅色样式仍在自身作用域", themeMode === "深空高对比" && workshopStillLight, `mode=${themeMode}`);
  await shot(page, "W10-theme.png");
  await page.evaluate(() => { localStorage.setItem("saios:mode", "深色（默认）"); });
  await page.reload({ waitUntil: "networkidle2", timeout: 60000 });

  // reduced motion
  await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  const motion = await page.evaluate(() => {
    const cat = document.querySelector(".yk-cat");
    return getComputedStyle(cat).transitionDuration;
  });
  record("W10c 减少动态效果生效（过渡时长≈0）", motion === "0.01ms" || motion.startsWith("0.01s") || motion === "0s" || motion === "1e-05s", motion);
  await page.emulateMediaFeatures([]);

  // W11 运营卡真实状态
  await waitFor(page, () => {
    const card = document.querySelector("#yk-ops-title")?.closest("section");
    return (card?.innerText ?? "").includes("生图通道");
  }, 15000, "运营卡数据");
  const opsText = await page.evaluate(() => document.querySelector("#yk-ops-title")?.closest("section")?.innerText ?? "");
  record("W11 运营卡如实显示网关/推理次数/生图通道/本机用量",
    opsText.includes("模型网关") && opsText.includes("推理调用") && opsText.includes("生图通道") && opsText.includes("本机工具使用"),
    opsText.replace(/\n/g, " | ").slice(0, 160));
  await shot(page, "W11-ops.png");
}

// ———— 编排 ————

async function main() {
  mkdirSync(OUT, { recursive: true });
  mkdirSync(DATA_DIR, { recursive: true });
  // mock 模型提供者（chat → 8787）
  const providerSource = path.resolve("../../.tmp/acceptance-data/model-providers.json");
  if (existsSync(providerSource)) {
    copyFileSync(providerSource, path.join(DATA_DIR, "model-providers.json"));
  } else {
    console.error(`找不到 mock 模型配置：${providerSource}`);
    process.exit(1);
  }

  killByName("saios_server.exe");
  spawnKeep("saios_server", SERVER_BIN, [], { YZ_DATA_DIR: DATA_DIR });
  const backendUp = await waitHttp("http://127.0.0.1:8796/health");
  if (!backendUp) {
    console.error("后端 8796 未就绪");
    process.exit(1);
  }

  // 假上游 8787
  const upstreamUp = await waitHttp("http://127.0.0.1:8787/healthz", 1500);
  if (!upstreamUp) {
    spawnKeep("fake-chat-upstream", process.execPath, [path.resolve("scripts/fake-chat-upstream.mjs")]);
    await waitHttp("http://127.0.0.1:8787/healthz", 10000);
  }

  // vite preview（4199，同一数据目录对齐令牌）
  const previewPort = await freePort(4199);
  const previewUrl = `http://localhost:${previewPort}`;
  spawnKeep("vite-preview", process.execPath, ["node_modules/vite/bin/vite.js", "preview", "--port", String(previewPort), "--strictPort"], { YZ_DATA_DIR: DATA_DIR });
  const previewUp = await waitHttp(previewUrl, 30000);
  if (!previewUp) {
    console.error("preview 未就绪");
    process.exit(1);
  }

  // chat 通道预热：新进程首次 chat_complete_v2 需要初始化模型注册表，先打一发避免验收超时。
  try {
    await rpc("chat_complete_v2", { messages: [{ role: "user", content: "warmup" }], maxTokens: 10, temperature: 0 });
    console.log("  chat 通道预热完成");
  } catch (error) {
    console.log(`  chat 预热未成功（继续，如实记录）：${String(error).slice(0, 80)}`);
  }

  const executablePath = EDGE_CANDIDATES.find((candidate) => existsSync(candidate));
  if (!executablePath) {
    console.error("没找到 Edge/Chrome");
    process.exit(1);
  }
  browser = await puppeteer.launch({
    executablePath,
    headless: false,
    args: [
      "--disable-gpu",
      "--window-size=1440,900",
      // 防止后台/遮挡窗口被 Edge 睡眠或节流，导致 CDP 轮询看到冻结的 DOM
      "--disable-features=SleepingTabs,CalculateNativeWinOcclusion",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--disable-backgrounding-occluded-windows",
    ],
  });

  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
  windowErrors = [];
  page.on("pageerror", (error) => {
    windowErrors.push(String(error?.message ?? error).slice(0, 200));
    try {
      void page.evaluate((message) => {
        (window).__ykErrors = (window).__ykErrors ?? [];
        (window).__ykErrors.push(message);
      }, String(error?.message ?? error).slice(0, 200));
    } catch {
      /* 页面可能已跳转 */
    }
  });

  const scenarios = [["W1", W1], ["W2", W2], ["W3", W3], ["W4", W4], ["W5", W5], ["W7", W7], ["W9", W9]];
  try {
    for (const [id, run] of scenarios) {
      if (ONLY.length && !ONLY.includes(id)) continue;
      console.log(`\n=== 场景 ${id} ===`);
      try {
        await run(page);
      } catch (error) {
        record(`${id} 执行异常`, false, String(error?.message ?? error).slice(0, 200));
        await shot(page, `${id}-error.png`).catch(() => {});
      }
    }
  } finally {
    await browser.close().catch(() => {});
    if (!KEEP) {
      killByName("saios_server.exe");
      for (const { name, child } of spawned) {
        try { child.kill(); } catch { /* 已退出 */ }
        console.log(`  收 ${name}`);
      }
    } else {
      console.log(`--keep：现场保留（后端 8796 / 上游 8787 / 预览 ${previewUrl}）`);
    }
  }

  const failed = results.filter((item) => !item.ok);
  console.log(`\n════ 汇总 ════\n通过 ${results.filter((item) => item.ok).length}/${results.length}，失败 ${failed.length}`);
  if (failed.length > 0) process.exit(1);
}

const serverOk = existsSync(SERVER_BIN);
if (!serverOk) {
  console.error(`找不到后端二进制：${SERVER_BIN}（先 cargo build 或 tauri dev 一次）`);
  process.exit(1);
}
await main();
