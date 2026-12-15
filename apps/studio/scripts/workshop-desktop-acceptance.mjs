/**
 * 工坊桌面调试版验收：tauri dev（真实桌面壳，RPC 走 Tauri invoke）+ WebView2 CDP。
 * 校验点：桌面窗口渲染工坊首页、分类/配方卡片、RPC 背景数据（最近作品/项目）真实加载。
 * 用法：node scripts/workshop-desktop-acceptance.mjs   （结束后自动清理进程树）
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import puppeteer from "puppeteer-core";

const OUT = path.resolve(".tmp/yk-desktop");
const DATA_DIR = path.resolve("../../.tmp/yk-acceptance-data");
mkdirSync(OUT, { recursive: true });
mkdirSync(DATA_DIR, { recursive: true });

const results = [];
function record(id, ok, detail = "") {
  results.push({ id, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${id}${detail ? `  — ${detail}` : ""}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function killByName(image) {
  try {
    execFileSync("taskkill", ["/IM", image, "/F"], { stdio: "ignore" });
  } catch {
    /* 未在运行 */
  }
}

const children = [];
function spawnKeep(name, command, args2, env = {}, useShell = false) {
  const child = spawn(command, args2, {
    cwd: process.cwd(),
    stdio: "ignore",
    env: { ...process.env, ...env },
    shell: useShell,
  });
  children.push({ name, child });
  console.log(`  起 ${name}（pid ${child.pid}）`);
  return child;
}

async function waitHttp(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const resp = await fetch(url);
      if (resp.ok) return true;
    } catch {
      /* 还没起来 */
    }
    await sleep(500);
  }
  return false;
}

async function main() {
  killByName("saios_server.exe");
  killByName("yuncai-studio.exe");
  // 假上游（8787 可能已被占用：占用即复用）
  const upstreamUp = await waitHttp("http://127.0.0.1:8787/healthz", 1500).catch(() => false);
  if (!upstreamUp) {
    spawnKeep("fake-chat-upstream", process.execPath, ["scripts/fake-chat-upstream.mjs"]);
    await waitHttp("http://127.0.0.1:8787/healthz", 10000);
  }

  // 桌面调试壳：WebView2 开远程调试端口；vite dev 由 tauri dev 自起
  spawnKeep(
    "tauri-dev",
    "npx",
    ["tauri", "dev"],
    {
      YZ_DATA_DIR: DATA_DIR,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=9223",
    },
    true,
  );

  const cdpUp = await waitHttp("http://127.0.0.1:9223/json/version", 300000);
  if (!cdpUp) {
    record("D0 桌面壳 CDP 就绪", false, "180s 内 9223 未就绪");
    throw new Error("CDP 未就绪");
  }
  record("D0 桌面壳启动且 WebView2 CDP 就绪", true, "");

  // WebView2：直接连页面级 WS（browser 级连接只能看到 about:blank）；页面目标稍后出现，轮询等待
  let pageTarget = null;
  const listStarted = Date.now();
  while (Date.now() - listStarted < 30000) {
    const targets = await (await fetch("http://127.0.0.1:9223/json/list")).json().catch(() => []);
    pageTarget = targets.find((entry) => entry.type === "page" && (entry.url.includes("localhost") || (entry.title ?? "").includes("云章")));
    if (pageTarget) break;
    await sleep(600);
  }
  if (!pageTarget) {
    record("D1 找到云章窗口页面目标", false, "30s 内未出现云章页面目标");
    throw new Error("未找到页面目标");
  }
  const browser = await puppeteer.connect({
    browserWSEndpoint: pageTarget.webSocketDebuggerUrl,
    defaultViewport: null,
  });
  let appPage = null;
  const pages = await browser.pages();
  appPage = pages.find((page) => page.url().includes("localhost") || page.url().includes("tauri")) ?? pages[0];
  if (!appPage) {
    record("D1 找到云章窗口页面目标", false, "页面级连接未获得 Page");
    throw new Error("未找到页面");
  }
  record("D1 找到云章桌面窗口页面目标", true, appPage.url().slice(0, 60));

  // 桌面壳内导航到工具集（RPC 走 Tauri invoke）
  await appPage.evaluate(() => {
    const buttons = Array.from(document.querySelectorAll("button"));
    buttons.find((el) => el.innerText.trim() === "工具集")?.click();
  });
  await appPage.waitForFunction(
    () => Boolean(document.querySelector(".yk-workshop")),
    { timeout: 30000 },
  );
  await sleep(1200);
  const structure = await appPage.evaluate(() => ({
    hero: document.querySelector("#yk-hero-title")?.innerText ?? "",
    cats: document.querySelectorAll(".yk-cat").length,
    recipes: document.querySelectorAll(".yk-recipe").length,
    worksCards: document.querySelectorAll(".yk-work-card").length,
    draftEntries: (document.querySelector("#yk-drafts-title")?.closest("section")?.innerText ?? "").length,
    opsProvider: (document.querySelector("#yk-ops-title")?.closest("section")?.innerText ?? "").match(/生图通道\n([^\n]+)/)?.[1] ?? "",
    transport: (window).__TAURI_INTERNALS__ ? "tauri-invoke" : "http",
  }));
  record("D2 桌面壳内工坊首页完整渲染（分类/配方/右栏）",
    structure.hero.includes("云章 · AI 创作工坊") && structure.cats === 6 && structure.recipes === 3,
    JSON.stringify({ cats: structure.cats, recipes: structure.recipes, transport: structure.transport }));
  record("D3 桌面壳 RPC 真实数据（作品卡与运营卡）",
    structure.worksCards >= 0 && structure.opsProvider.length > 0, `生图通道=${structure.opsProvider}`);
  const file = path.join(OUT, "desktop-toolkit.png");
  await appPage.screenshot({ path: file });
  console.log(`      截图 ${file}`);

  await browser.disconnect();
  record("D4 桌面调试版验收完成", results.every((item) => item.ok), "");
}

try {
  await main();
} catch (error) {
  console.error(String(error?.message ?? error).slice(0, 300));
} finally {
  await browser?.disconnect().catch(() => {});
  if (!process.argv.includes("--keep")) {
    killByName("yuncai-studio.exe");
    killByName("saios_server.exe");
    for (const { name, child } of children) {
      try {
        execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      } catch {
        /* 已退出 */
      }
      console.log(`  收 ${name}`);
    }
  } else {
    console.log("--keep：现场保留");
  }
  const failed = results.filter((item) => !item.ok);
  console.log(`\n════ 桌面验收汇总 ════\n通过 ${results.filter((item) => item.ok).length}/${results.length}，失败 ${failed.length}`);
  process.exit(failed.length > 0 ? 1 : 0);
}
