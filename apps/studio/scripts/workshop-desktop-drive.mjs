/**
 * 工坊桌面壳验收（页面级驱动）：tauri dev（真实桌面壳，RPC 走 Tauri invoke）
 * + 原生 WebSocket 直连页面级 CDP（puppeteer 的页面级连接在 WebView2 上会挂起）。
 *
 * 校验点：桌面窗口渲染工坊首页（分类/配方/右栏）、RPC 背景数据（最近作品/运营卡）
 * 真实加载、导航到工具视图。
 * 用法：node scripts/workshop-desktop-drive.mjs [--keep]
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const OUT = path.resolve(".tmp/yk-desktop");
const DATA_DIR = path.resolve("../../.tmp/yk-acceptance-data");
const CDP_PORT = 9223;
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

/** 页面级 CDP 会话：原生 WebSocket，Runtime.evaluate + Page.captureScreenshot。 */
class PageSession {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 0;
    this.pending = new Map();
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id && this.pending.has(message.id)) {
        const resolve = this.pending.get(message.id);
        this.pending.delete(message.id);
        resolve(message);
      }
    });
  }

  static async connect(url) {
    const ws = new WebSocket(url);
    const session = new PageSession(ws);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", () => reject(new Error("WS 连接失败")), { once: true });
      setTimeout(() => reject(new Error("WS 连接超时")), 15000);
    });
    await session.send("Runtime.enable");
    return session;
  }

  send(method, params = {}, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`${method} 超时`));
        }
      }, timeoutMs);
      this.pending.set(id, (message) => {
        clearTimeout(timer);
        if (message.error) reject(new Error(`${method}: ${message.error.message ?? ""}`));
        else resolve(message.result ?? {});
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const result = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) {
      const description = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? "";
      throw new Error(`页面异常：${String(description).slice(0, 160)}`);
    }
    return result.result?.value;
  }

  async screenshot(file) {
    const capture = await this.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(file, Buffer.from(capture.data, "base64"));
    console.log(`      截图 ${file}`);
    return file;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* 已关闭 */
    }
  }
}

async function main() {
  killByName("saios_server.exe");
  killByName("yuncai-studio.exe");
  // 假上游（8787 被占用即复用）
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
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${CDP_PORT}`,
    },
    true,
  );

  const cdpUp = await waitHttp(`http://127.0.0.1:${CDP_PORT}/json/version`, 300000);
  if (!cdpUp) {
    record("D0 桌面壳 CDP 就绪", false, "300s 内未就绪");
    throw new Error("CDP 未就绪");
  }
  record("D0 桌面壳启动且 WebView2 CDP 就绪", true, "");

  // 轮询 /json/list 直到云章页面目标出现
  let pageTarget = null;
  const listStarted = Date.now();
  while (Date.now() - listStarted < 30000) {
    const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json().catch(() => []);
    pageTarget = targets.find((entry) => entry.type === "page" && entry.url.includes("localhost"));
    if (pageTarget) break;
    await sleep(600);
  }
  if (!pageTarget) {
    record("D1 找到云章页面目标", false, "30s 内未出现");
    throw new Error("未找到页面目标");
  }
  record("D1 找到云章页面目标", true, pageTarget.url.slice(0, 60));

  const session = await PageSession.connect(pageTarget.webSocketDebuggerUrl);

  // 桌面壳内导航到工具集（RPC 走 Tauri invoke）。
  // 注意：桌面应用 React 挂载可能晚于 CDP 就绪，等待窗口要覆盖编译+首屏（120s）。
  const navStarted = Date.now();
  let navigated = false;
  let lastState = "";
  while (Date.now() - navStarted < 120000) {
    const state = await session.evaluate(`(() => {
      if (document.querySelector(".yk-workshop")) return "already";
      const buttons = Array.from(document.querySelectorAll("button"));
      const toolkit = buttons.find((el) => el.innerText.trim() === "工具集");
      if (toolkit) { toolkit.click(); return "clicked"; }
      return "waiting";
    })()`).catch((error) => `eval-error:${String(error).slice(0, 60)}`);
    lastState = String(state).slice(0, 40);
    if (state === "already") { navigated = true; break; }
    await sleep(700);
  }
  if (!navigated) {
    // 再等一次工坊根节点（点击后渲染需要一两拍）
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      if (await session.evaluate(`Boolean(document.querySelector(".yk-workshop"))`).catch(() => false)) { navigated = true; break; }
      await sleep(500);
    }
  }
  record("D2 桌面壳内进入工坊首页（Tauri invoke 通道）", navigated, `last=${lastState}`);

  // 首页结构 + RPC 背景数据
  const deadline = Date.now() + 20000;
  let structure = null;
  while (Date.now() < deadline) {
    structure = await session.evaluate(`(() => ({
      hero: document.querySelector("#yk-hero-title")?.innerText ?? "",
      cats: document.querySelectorAll(".yk-cat").length,
      recipes: document.querySelectorAll(".yk-recipe").length,
      worksCards: document.querySelectorAll(".yk-work-card").length,
      opsText: (document.querySelector("#yk-ops-title")?.closest("section")?.innerText ?? "").slice(0, 120),
      transport: (window).__TAURI_INTERNALS__ ? "tauri-invoke" : "http",
    }))()`).catch(() => null);
    if (structure && structure.hero && structure.opsText.includes("生图通道")) break;
    await sleep(600);
  }
  record("D3 桌面壳内工坊首页完整渲染（分类/配方/右栏）",
    Boolean(structure?.hero?.includes("云章 · AI 创作工坊")) && structure?.cats === 6 && structure?.recipes === 3,
    JSON.stringify({ cats: structure?.cats, recipes: structure?.recipes }));
  record("D4 桌面壳 RPC 真实数据（运营卡生图通道/最近作品）",
    Boolean(structure?.opsText?.includes("生图通道")), (structure?.opsText ?? "").replace(/\n/g, " | ").slice(0, 110));

  await session.send("Page.enable").catch(() => {});
  await session.screenshot(path.join(OUT, "desktop-toolkit.png"));

  // 工具视图冒烟：打开接单报价（纯本地计算，不依赖上游）
  await session.evaluate(`(() => {
    const rows = Array.from(document.querySelectorAll(".yk-tool-row"));
    rows.find((row) => row.innerText.includes("接单报价"))?.click();
    if (!rows.some((row) => row.innerText.includes("接单报价"))) {
      const card = Array.from(document.querySelectorAll(".yk-cat")).find((el) => el.innerText.includes("效率工具"));
      card?.click();
    }
  })()`);
  await sleep(600);
  await session.evaluate(`(() => {
    const rows = Array.from(document.querySelectorAll(".yk-tool-row"));
    rows.find((row) => row.innerText.includes("接单报价"))?.click();
  })()`);
  let quoteOpen = false;
  const quoteDeadline = Date.now() + 20000;
  while (Date.now() < quoteDeadline) {
    quoteOpen = await session.evaluate(`Boolean(document.querySelector("#toolkit-quote-title"))`).catch(() => false);
    if (quoteOpen) break;
    await sleep(500);
  }
  record("D5 桌面壳内打开接单报价工具", quoteOpen, "");
  await session.screenshot(path.join(OUT, "desktop-quote.png"));

  session.close();
  record("D6 桌面调试版验收完成", results.every((item) => item.ok), "");
}

try {
  await main();
} catch (error) {
  console.error(String(error?.message ?? error).slice(0, 300));
} finally {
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
