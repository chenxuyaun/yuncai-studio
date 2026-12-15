// 一次性探针：浏览器页面上下文里的 chat RPC 延迟（诊断用，可随时删除）。
import { spawn } from "node:child_process";
import puppeteer from "puppeteer-core";
process.env.YZ_DATA_DIR = "D:/software/code/ideas/yuncai/.tmp/yk-acceptance-data";
const server = spawn("D:/software/code/ideas/yuncai/target/debug/saios_server.exe", [], { stdio: "ignore" });
const upstream = spawn(process.execPath, ["scripts/fake-chat-upstream.mjs"], { stdio: "ignore" });
const preview = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "preview", "--port", "4199", "--strictPort"], { stdio: "ignore" });
await new Promise((resolve) => setTimeout(resolve, 4000));
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const browser = await puppeteer.launch({ executablePath: EDGE, headless: true });
const page = await browser.newPage();
await page.goto("http://localhost:4199/toolkit", { waitUntil: "networkidle2", timeout: 30000 }).catch(() => {});
const body = { messages: [
  { role: "system", content: "你为云章做中文手绘封面策划。只输出 JSON 对象。" },
  { role: "user", content: JSON.stringify({ goal: "旧书交换日", locked: {}, catalog: { styles: ["FA-001|a|x"], layouts: ["SC-001|a|x"], colors: ["C-01|a"] } }) },
], maxTokens: 100, temperature: 0.3 };
for (let i = 1; i <= 3; i += 1) {
  const result = await page.evaluate(async (payload) => {
    const startedAt = Date.now();
    try {
      const resp = await fetch("/api/saios/rpc/chat_complete_v2", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await resp.json().catch(() => ({}));
      return { ms: Date.now() - startedAt, http: resp.status, ok: json.ok, head: String(json.data?.content ?? json.error ?? "").slice(0, 60) };
    } catch (error) {
      return { ms: Date.now() - startedAt, error: String(error).slice(0, 80) };
    }
  }, body);
  console.log(`browser-fetch#${i}:`, JSON.stringify(result));
}
await browser.close();
server.kill();
upstream.kill();
preview.kill();
process.exit(0);
