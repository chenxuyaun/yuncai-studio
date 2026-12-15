/** 探针：起 tauri dev，连 CDP，报 Tauri 全局与页面基础状态。 */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const DATA_DIR = path.resolve("../../.tmp/wawa-acceptance-data");
mkdirSync(DATA_DIR, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function killByName(image) {
  try {
    execFileSync("taskkill", ["/IM", image, "/F"], { stdio: "ignore" });
  } catch {}
}

async function waitHttp(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      if (r.ok) return true;
    } catch {}
    await sleep(500);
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
    const msg = JSON.parse(String(ev.data));
    if (typeof msg.id !== "number") return;
    const s = pending.get(msg.id);
    if (!s) return;
    pending.delete(msg.id);
    if (msg.error) s.reject(new Error(msg.error.message));
    else s.resolve(msg.result);
  });
  return {
    ready,
    send(method, params = {}) {
      return new Promise((res, rej) => {
        const id = ++seq;
        pending.set(id, { resolve: res, reject: rej });
        ws.send(JSON.stringify({ id, method, params }));
      });
    },
  };
}

const children = [];
function spawnKeep(name, cmd, args, env = {}, shell = false) {
  const c = spawn(cmd, args, { cwd: process.cwd(), stdio: "ignore", env: { ...process.env, ...env }, shell });
  children.push({ name, c });
  return c;
}

async function evaluate(cdp, fn, ...args) {
  const expression = `(${fn.toString()})(${args.map((a) => JSON.stringify(a)).join(",")})`;
  const r = await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result?.value;
}

try {
  killByName("yuncai-studio.exe");
  spawnKeep("tauri-dev", "npx", ["tauri", "dev"], {
    YZ_DATA_DIR: DATA_DIR,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=9223",
  }, true);
  const up = await waitHttp("http://127.0.0.1:9223/json/version", 420000);
  if (!up) throw new Error("CDP 未就绪");

  let target = null;
  const started = Date.now();
  while (Date.now() - started < 60000) {
    const targets = await (await fetch("http://127.0.0.1:9223/json/list")).json().catch(() => []);
    console.log("targets:", targets.map((t) => `${t.type}:${t.title}:${t.url}`));
    target = targets.find((t) => t.type === "page" && t.url.includes("localhost"));
    if (target) break;
    await sleep(1000);
  }
  if (!target) throw new Error("无页面目标");

  const cdp = cdpConnect(target.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send("Runtime.enable");

  const info = await evaluate(cdp, () => ({
    globals: Object.keys(window).filter((k) => /tauri/i.test(k)),
    hasInternals: Boolean(window.__TAURI_INTERNALS__),
    hasTauriGlobal: Boolean(window.__TAURI__),
    internalsKeys: window.__TAURI_INTERNALS__ ? Object.keys(window.__TAURI_INTERNALS__).slice(0, 20) : [],
    bodyStart: document.body?.innerText?.slice(0, 160) ?? "",
    url: location.href,
  }));
  console.log(JSON.stringify(info, null, 2));
  cdp.send("Runtime.evaluate", { expression: "1" }).catch(() => {});
} catch (e) {
  console.error("PROBE ERROR:", String(e?.message ?? e));
} finally {
  killByName("yuncai-studio.exe");
  for (const { c } of children) {
    try {
      execFileSync("taskkill", ["/PID", String(c.pid), "/T", "/F"], { stdio: "ignore" });
    } catch {}
  }
  process.exit(0);
}
