// 一次性探针：reload 之后浏览器页面里的 chat RPC 是否会挂起（诊断用，可删除）。
import { spawn } from "node:child_process";
import puppeteer from "puppeteer-core";
process.env.YZ_DATA_DIR = "D:/software/code/ideas/yuncai/.tmp/yk-acceptance-data";
const server = spawn("D:/software/code/ideas/yuncai/target/debug/saios_server.exe", [], { stdio: ["ignore", "ignore", "pipe"] });
server.stderr?.on("data", (chunk) => {
  const text = String(chunk);
  if (text.includes("chat_complete") || text.includes("model")) console.log("[server]", text.trim().slice(0, 160));
});
const upstream = spawn(process.execPath, ["scripts/fake-chat-upstream.mjs"], { stdio: "ignore" });
const preview = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "preview", "--port", "4199", "--strictPort"], { stdio: "ignore" });
await new Promise((resolve) => setTimeout(resolve, 4000));
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const browser = await puppeteer.launch({ executablePath: EDGE, headless: true });
const page = await browser.newPage();
await page.goto("http://localhost:4199/toolkit", { waitUntil: "networkidle2", timeout: 30000 }).catch(() => {});
await page.reload({ waitUntil: "networkidle2", timeout: 30000 }).catch(() => {});
await new Promise((resolve) => setTimeout(resolve, 1000));
const smallBody = { messages: [
  { role: "system", content: "你为客户简报规划 PPT。只返回 JSON 对象 {title,pages:[{title,focus}]}。pages 必须恰好等于 pageCount。" },
  { role: "user", content: JSON.stringify({ brief: "给新客户的提案", pageCount: 6 }) } ], maxTokens: 2200, temperature: 0.3 };
for (let i = 1; i <= 2; i += 1) {
  const result = await page.evaluate(async (payload) => {
    const startedAt = Date.now();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30000);
      const resp = await fetch("/api/saios/rpc/chat_complete_v2", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      clearTimeout(timer);
      const json = await resp.json().catch(() => ({}));
      return { ms: Date.now() - startedAt, http: resp.status, ok: json.ok, head: String(json.data?.content ?? json.error ?? "").slice(0, 80) };
    } catch (error) {
      return { ms: Date.now() - startedAt, error: String(error).slice(0, 80) };
    }
  }, smallBody);
  console.log(`post-reload chat#${i}:`, JSON.stringify(result));
}
await browser.close();
server.kill();
upstream.kill();
preview.kill();
process.exit(0);
