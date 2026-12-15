/**
 * 收口后界面冒烟：真实桌面壳里核对「只有对话 + 系统设置」。
 * 断言：
 *   1. 侧栏只剩 新对话 / 会话 / 系统设置 三个入口
 *   2. 对话页没有 运行面板 / 项目关联 / 传参考图 / 拆书 / 生图比例 等非对话控件
 *   3. 系统设置可达并能返回会话
 *   4. 深链 /:pageId（如 /image、/novel）回落对话
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const OUT = path.resolve(".tmp/surface-smoke");
const DATA_DIR = path.resolve("../../.tmp/surface-smoke-data2");
mkdirSync(OUT, { recursive: true });
mkdirSync(DATA_DIR, { recursive: true });

const results = [];
const record = (id, ok, detail = "") => {
  results.push({ id, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${id}${detail ? `  — ${detail}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function killByName(image) {
  try {
    execFileSync("taskkill", ["/IM", image, "/F"], { stdio: "ignore" });
  } catch {
    /* 未在运行 */
  }
}

async function waitHttp(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      if (r.ok) return true;
    } catch {
      /* 未起 */
    }
    await sleep(600);
  }
  return false;
}

function cdpConnect(url) {
  const ws = new WebSocket(url);
  let seq = 0;
  const pending = new Map();
  const ready = new Promise((res, rej) => {
    ws.addEventListener("open", () => res());
    ws.addEventListener("error", (e) => rej(new Error(String(e?.message ?? e))));
  });
  ws.addEventListener("message", (ev) => {
    let msg;
    try {
      msg = JSON.parse(String(ev.data));
    } catch {
      return;
    }
    if (typeof msg.id !== "number") return;
    const slot = pending.get(msg.id);
    if (!slot) return;
    pending.delete(msg.id);
    if (msg.error) slot.reject(new Error(msg.error.message));
    else slot.resolve(msg.result);
  });
  return {
    ready,
    send: (method, params = {}) =>
      new Promise((res, rej) => {
        const id = ++seq;
        pending.set(id, { resolve: res, reject: rej });
        ws.send(JSON.stringify({ id, method, params }));
      }),
  };
}

let cdp = null;
async function evaluate(fn, ...args) {
  const expression = `(${fn.toString()})(${args.map((a) => JSON.stringify(a)).join(",")})`;
  const r = await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text ?? "evaluate failed");
  return r.result?.value;
}

const children = [];
function spawnKeep(name, cmd, args, env = {}, shell = false) {
  const c = spawn(cmd, args, { cwd: process.cwd(), stdio: "ignore", env: { ...process.env, ...env }, shell });
  children.push({ name, c });
  console.log(`  起 ${name}（pid ${c.pid}）`);
}

try {
  killByName("yuncai-studio.exe");
  spawnKeep("tauri-dev", "npx", ["tauri", "dev"], {
    YZ_DATA_DIR: DATA_DIR,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=9223",
  }, true);

  if (!(await waitHttp("http://127.0.0.1:9223/json/version", 420000))) throw new Error("CDP 未就绪");

  let target = null;
  const started = Date.now();
  while (Date.now() - started < 60000) {
    const targets = await fetch("http://127.0.0.1:9223/json/list").then((r) => r.json()).catch(() => []);
    target = targets.find((t) => t.type === "page" && (t.url ?? "").includes("localhost"));
    if (target) break;
    await sleep(700);
  }
  if (!target) throw new Error("无页面目标");

  cdp = cdpConnect(target.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send("Runtime.enable");

  let loaded = false;
  const readyDeadline = Date.now() + 120000;
  while (Date.now() < readyDeadline) {
    const st = await evaluate(() => ({
      href: location.href,
      ready: document.readyState,
      len: document.body?.innerText?.length ?? 0,
      internals: Boolean(window.__TAURI_INTERNALS__),
    })).catch(() => null);
    if (st && st.ready === "complete" && st.len > 0 && st.internals) {
      loaded = true;
      break;
    }
    await sleep(800);
  }
  record("S0 桌面壳加载完成", loaded);

  // 等对话页懒加载完成
  let chatMounted = false;
  const chatDeadline = Date.now() + 60000;
  while (Date.now() < chatDeadline) {
    chatMounted = await evaluate(() => document.body.innerText.includes("云章对话")).catch(() => false);
    if (chatMounted) break;
    await sleep(800);
  }

  const surface = await evaluate(() => {
    const navTexts = Array.from(document.querySelectorAll('.studio-sidebar nav button')).map((b) => (b.innerText ?? "").trim()).filter(Boolean);
    const body = document.body.innerText;
    return {
      navTexts,
      hasChatTitle: body.includes("云章对话"),
      hasRunPanel: body.includes("运行面板"),
      hasAttach: body.includes("传参考图"),
      hasDeconstruct: body.includes("拆书/拆剧本"),
      hasRatio: body.includes("生图比例"),
      hasContextBind: body.includes("关联项目"),
      hasHero: body.includes("欢迎来到"),
      hasSearch: body.includes("Ctrl+K"),
      hasAnswerSettings: body.includes("回答设置"),
      hasRunDetails: body.includes("运行详情"),
      hasContinue: body.includes("继续创作"),
      hasOldGreeting: body.includes("直接告诉我想画什么"),
      hasNotify: body.includes("通知"),
    };
  });
  record("S1 侧栏只剩 新对话/会话/系统设置", JSON.stringify(surface.navTexts) === JSON.stringify(["新对话", "会话", "系统设置"]), surface.navTexts.join("/"));
  const cleanChat =
    surface.hasChatTitle &&
    !surface.hasRunPanel &&
    !surface.hasAttach &&
    !surface.hasDeconstruct &&
    !surface.hasRatio &&
    !surface.hasContextBind &&
    !surface.hasAnswerSettings &&
    !surface.hasRunDetails &&
    !surface.hasContinue &&
    !surface.hasOldGreeting;
  record("S2 对话页只剩会话流与输入框（无运行面板/传图/拆书/比例/回答设置/消息工具/旧欢迎语）", cleanChat,
    JSON.stringify({ title: surface.hasChatTitle, run: surface.hasRunPanel, attach: surface.hasAttach, decon: surface.hasDeconstruct, ratio: surface.hasRatio, ctx: surface.hasContextBind, answer: surface.hasAnswerSettings, runDetails: surface.hasRunDetails, more: surface.hasContinue, oldGreeting: surface.hasOldGreeting }));
  record("S3 首页 Hero 与全站搜索已不可见", !surface.hasHero && !surface.hasSearch);

  // 深链 /image 应回落对话（TanStack Router 监听 popstate）
  await evaluate(() => {
    history.pushState({}, "", "/image");
    window.dispatchEvent(new PopStateEvent("popstate"));
  }).catch(() => {});
  await sleep(1800);
  const afterDeep = await evaluate(() => ({ path: location.pathname, body: document.body.innerText.slice(0, 300) })).catch(() => ({ path: "", body: "" }));
  record("S4 旧页面深链（/image）回落对话", afterDeep.body.includes("云章对话"), afterDeep.path);

  // 设置可达
  const settingsOk = await evaluate(() => {
    const btn = Array.from(document.querySelectorAll('.studio-sidebar nav button')).find((b) => (b.innerText ?? "").includes("系统设置"));
    if (!btn) return false;
    btn.click();
    return true;
  });
  await sleep(2200);
  const settingsView = await evaluate(() => {
    const body = document.body.innerText;
    return { hasSettings: body.includes("系统设置") || body.includes("模型服务") || body.includes("偏好"), hasChat: body.includes("云章对话") };
  });
  record("S5 系统设置页可达", settingsOk && settingsView.hasSettings && !settingsView.hasChat, JSON.stringify(settingsView));

  // 返回会话
  await evaluate(() => {
    const btn = Array.from(document.querySelectorAll('.studio-sidebar nav button')).find((b) => (b.innerText ?? "").trim() === "会话");
    btn?.click();
  });
  await sleep(1600);
  const backToChat = await evaluate(() => document.body.innerText.includes("云章对话"));
  record("S6 从设置返回会话", backToChat);

  await cdp.send("Page.enable").catch(() => {});
  const shot = await cdp.send("Page.captureScreenshot", { format: "png" }).catch(() => null);
  if (shot?.data) {
    const { writeFileSync } = await import("node:fs");
    writeFileSync(path.join(OUT, "surface.png"), Buffer.from(shot.data, "base64"));
    console.log(`  截图 ${path.join(OUT, "surface.png")}`);
  }
} catch (e) {
  console.error(String(e?.message ?? e).slice(0, 300));
} finally {
  killByName("yuncai-studio.exe");
  for (const { name, c } of children) {
    try {
      execFileSync("taskkill", ["/PID", String(c.pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      /* 已退出 */
    }
    console.log(`  收 ${name}`);
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n════ 收口冒烟汇总 ════\n通过 ${results.filter((r) => r.ok).length}/${results.length}，失败 ${failed.length}`);
  process.exit(failed.length ? 1 : 0);
}
