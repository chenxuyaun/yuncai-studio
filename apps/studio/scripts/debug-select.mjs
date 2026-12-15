import fs from "node:fs";
import puppeteer from "puppeteer-core";

const RPC = "http://127.0.0.1:8796/api/saios/rpc";
const TOKEN = "D:\\software\\code\\ideas\\yuncai\\.tmp\\acceptance-data2\\saios\\.rpc-token";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function rpc(m, a = {}) {
  const token = fs.readFileSync(TOKEN, "utf8").trim();
  const res = await fetch(`${RPC}/${m}`, { method: "POST", headers: { "Content-Type": "application/json", "X-Yuncai-Token": token }, body: JSON.stringify(a) });
  const j = await res.json();
  if (j.error) throw new Error(m + ": " + JSON.stringify(j.error));
  return j.data;
}
const stamp = Date.now().toString().slice(-5);
const project = (await rpc("saios_projects_create", { name: `调试选中-${stamp}` })).project;
const video = `vp-dbg-${stamp}`;
await rpc("saios_video_project_save", { project: { id: video, title: "调试工程", scriptText: "雨夜，长安城头。\n【夹具:可修订】", ratio: "16:9", motion: "推进", transition: "淡入淡出", fit: "适应", clipDuration: 3, fps: 30, transitionDuration: 0.6, clips: [], shots: [], characterIds: [], renderedVideoPath: null } });
await rpc("project_work_link_set", { workKey: `video-project:${video}`, projectId: project.projectId, medium: "video-project" });
const thread = (await rpc("saios_dialogue_create", { title: `调试选中任务-${stamp}`, model: "fake-chat" })).createdId;
await rpc("saios_dialogue_bind_context", { threadId: thread, projectId: project.projectId, workKey: `video-project:${video}` });

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const b = await puppeteer.launch({ executablePath: EDGE, headless: "new", args: ["--no-sandbox"], defaultViewport: { width: 1440, height: 900 } });
const p = await b.newPage();
await p.goto("http://localhost:5173/dialogue", { waitUntil: "networkidle2", timeout: 60000 });
await p.waitForSelector('textarea[aria-label="输入创作问题或指令"]', { timeout: 30000 });
await sleep(1200);
const before = await p.evaluate(() => {
  const cards = Array.from(document.querySelectorAll(".saios-subcard.is-clickable"));
  return {
    cards: cards.slice(0, 5).map((c) => ({ text: c.textContent.slice(0, 40), cls: c.className })),
    select: document.querySelector('select[aria-label="选择本会话的创作项目"]')?.value ?? null,
  };
});
console.log("before", JSON.stringify(before));
await p.evaluate((needle) => {
  const cards = Array.from(document.querySelectorAll(".saios-subcard.is-clickable"));
  const hit = cards.find((c) => (c.textContent || "").includes(needle));
  hit?.click();
}, `调试选中任务-${stamp}`);
await sleep(1500);
const after = await p.evaluate(() => ({
  select: document.querySelector('select[aria-label="选择本会话的创作项目"]')?.value ?? null,
  title: Array.from(document.querySelectorAll(".saios-subcard.is-clickable")).find((c) => c.className.includes("is-active"))?.textContent?.slice(0, 40) ?? null,
  bodyHasTitle: document.body.innerText.includes("调试选中任务"),
}));
console.log("after", JSON.stringify(after));
await p.evaluate((value) => {
  const el = document.querySelector('textarea[aria-label="输入创作问题或指令"]');
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
  setter.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}, "把这场戏分成八个镜头，检查一下前后衔接，先给我看。");
await sleep(300);
await p.evaluate(() => {
  const btn = Array.from(document.querySelectorAll("button")).find((b) => b.getAttribute("aria-label") === "发送消息");
  btn?.click();
});
await sleep(4000);
const threadNow = (await rpc("saios_dialogue_list")).threads.find((t) => t.id === thread);
const newest = (await rpc("saios_dialogue_list")).threads.slice(0, 3).map((t) => `${t.id} ${t.title} msgs=${t.messages.length}`);
console.log("threadNow", threadNow.messages.length, threadNow.messages.map((m) => m.role).join(","));
console.log("newest", JSON.stringify(newest));
await p.screenshot({ path: "D:\\software\\code\\ideas\\yuncai\\.tmp\\debug-selected.png" });
await b.close();
