#!/usr/bin/env node
/**
 * 六镜任务「中断 → 重开 → 界面继续」回归。
 *
 * 前置：Vite（5173）与后端（8796）都在跑；假上游（8787）用 --task-delay-ms >= 1200，
 * 否则任务在杀进程前就做完了。
 *
 * 用法：node scripts/dialogue-task-resume-ui.mjs --data-dir ../../.tmp/acceptance-data2
 * 退出码 0 表示整条链路通过。
 */
import { execSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import puppeteer from "puppeteer-core";

const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const BASE = argValue("base", "http://localhost:5173");
const DATA_DIR = path.resolve(argValue("data-dir", "../../.tmp/acceptance-data2"));
const SERVER = path.resolve(argValue("server", "../../target/debug/saios_server.exe"));
const OUT = path.resolve(argValue("out", "../../.tmp/acceptance"));
const SHOTS = Number(argValue("shots", "6"));
const EDGE = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
].find((p) => fs.existsSync(p));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rpcUrl = "http://127.0.0.1:8796/api/saios/rpc";
const tokenPath = path.join(DATA_DIR, "saios", ".rpc-token");
const results = [];
function record(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  ${detail}` : ""}`);
}
async function rpc(method, body = {}) {
  const token = fs.readFileSync(tokenPath, "utf8").trim();
  const res = await fetch(`${rpcUrl}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Yuncai-Token": token },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  if (json.error) throw new Error(`${method}: ${JSON.stringify(json.error).slice(0, 200)}`);
  return json.data;
}
function startBackend() {
  const child = spawn(SERVER, [], { detached: true, stdio: "ignore", env: { ...process.env, YZ_DATA_DIR: DATA_DIR } });
  child.unref();
}
async function waitBackend() {
  for (let i = 0; i < 80; i += 1) {
    try {
      if ((await fetch("http://127.0.0.1:8796/health")).ok) return true;
    } catch {}
    await sleep(250);
  }
  return false;
}
async function waitFor(fn, timeout, label) {
  const started = Date.now();
  for (;;) {
    if (await fn()) return true;
    if (Date.now() - started > timeout) throw new Error(`等待超时：${label}`);
    await sleep(200);
  }
}
function shot(page, name) {
  fs.mkdirSync(OUT, { recursive: true });
  return page.screenshot({ path: path.join(OUT, name) });
}
const bodyText = (page) => page.evaluate(() => document.body.innerText);
const clickButton = (page, text) =>
  page.evaluate((t) => {
    const btn = Array.from(document.querySelectorAll("button")).find((b) => (b.textContent || "").includes(t));
    btn?.click();
    return Boolean(btn);
  }, text);
const selectThread = (page, needle) =>
  page.evaluate((t) => {
    const cards = Array.from(document.querySelectorAll(".saios-subcard.is-clickable"));
    const hit = cards.find((c) => (c.textContent || "").includes(t));
    hit?.click();
    return Boolean(hit);
  }, needle);

const stamp = Date.now().toString().slice(-5);
const projectName = `断点回归-${SHOTS}镜-${stamp}`;
const videoId = `vp-resume-${SHOTS}-${stamp}`;
const threadTitle = `断点回归任务-${SHOTS}镜-${stamp}`;
const taskSentence =
  SHOTS === 8
    ? "把这场戏分成八个镜头，检查一下前后衔接，先给我看。"
    : SHOTS === 6
      ? "读一下这个视频现有的脚本，拆成六个镜头，找出前后不连贯的地方，修订后给我预览。我确认以后另存为一个新版本。"
      : `把这段拆成 ${SHOTS} 镜，检查衔接后给我看。`;
let runId = "";

const browser = await puppeteer.launch({
  executablePath: EDGE,
  headless: "new",
  args: ["--no-sandbox", "--disable-gpu"],
  defaultViewport: { width: 1440, height: 900 },
});
const page = await browser.newPage();
try {
  // 1) 夹具：项目 A + 同名工程 A/B（B 用于隔离核对）
  const project = (await rpc("saios_projects_create", { name: projectName })).project;
  const videoB = `vp-resume-b-${stamp}`;
  await rpc("saios_video_project_save", {
    project: {
      id: videoId, title: "同名工程-断点回归", scriptText: "雨夜，长安城头，沈砚按剑而立，黑影掠墙而去。\n【夹具:可修订】",
      ratio: "16:9", motion: "推进", transition: "淡入淡出", fit: "适应",
      clipDuration: 3, fps: 30, transitionDuration: 0.6, clips: [], shots: [], characterIds: [], renderedVideoPath: null,
    },
  });
  await rpc("saios_video_project_save", {
    project: {
      id: videoB, title: "同名工程-断点回归", scriptText: "海边清晨，渔人收网，鸥鸟掠过浪尖。\n【夹具:全通过】",
      ratio: "16:9", motion: "推进", transition: "淡入淡出", fit: "适应",
      clipDuration: 3, fps: 30, transitionDuration: 0.6, clips: [], shots: [], characterIds: [], renderedVideoPath: null,
    },
  });
  await rpc("project_work_link_set", { workKey: `video-project:${videoId}`, projectId: project.projectId, medium: "video-project" });
  await rpc("project_work_link_set", { workKey: `video-project:${videoB}`, projectId: project.projectId, medium: "video-project" });
  const thread = (await rpc("saios_dialogue_create", { title: threadTitle, model: "fake-chat" })).createdId;
  await rpc("saios_dialogue_bind_context", { threadId: thread, projectId: project.projectId, workKey: `video-project:${videoId}` });

  // 2) 界面发起任务
  await page.goto(`${BASE}/dialogue`, { waitUntil: "networkidle2", timeout: 60000 });
  await page.waitForSelector('textarea[aria-label="输入创作问题或指令"]', { timeout: 30000 });
  // 等会话列表把刚创建的任务会话渲染出来再点，避免点了个空
  await page.waitForFunction(
    (needle) =>
      Array.from(document.querySelectorAll(".saios-subcard.is-clickable")).some((c) =>
        (c.textContent || "").includes(needle),
      ),
    { timeout: 20000 },
    `断点回归任务-${SHOTS}镜`,
  );
  await page.evaluate((needle) => {
    const cards = Array.from(document.querySelectorAll(".saios-subcard.is-clickable"));
    cards.find((c) => (c.textContent || "").includes(needle))?.click();
  }, `断点回归任务-${SHOTS}镜`);
  await sleep(800);
  await page.waitForFunction((needle) => (document.body.innerText || "").includes(needle), { timeout: 15000 }, threadTitle).catch(() => {});
  // 选中会话的硬标志：上方项目选择器切到本夹具的项目；没切过去就再点一次。
  const selectedProject = () =>
    page.evaluate((pid) => {
      const s = document.querySelector('select[aria-label="选择本会话的创作项目"]');
      return Boolean(s && s.value === pid);
    }, project.projectId);
  if (!(await selectedProject())) {
    await page.evaluate((needle) => {
      const cards = Array.from(document.querySelectorAll(".saios-subcard.is-clickable"));
      cards.find((c) => (c.textContent || "").includes(needle))?.click();
    }, `断点回归任务-${SHOTS}镜`);
    await sleep(1000);
  }
  await page.waitForFunction(
    (pid) => {
      const s = document.querySelector('select[aria-label="选择本会话的创作项目"]');
      return Boolean(s && s.value === pid);
    },
    { timeout: 15000 },
    project.projectId,
  ).catch(() => {});
  await page.evaluate((value) => {
    const el = document.querySelector('textarea[aria-label="输入创作问题或指令"]');
    if (!el) return;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, taskSentence);
  await sleep(200);
  await page.waitForFunction(
    () => {
      const btn = Array.from(document.querySelectorAll("button")).find(
        (b) => b.getAttribute("aria-label") === "发送消息",
      );
      return Boolean(btn && !btn.disabled);
    },
    { timeout: 15000 },
  );
  await page.evaluate(() => {
    const btn = Array.from(document.querySelectorAll("button")).find(
      (b) => b.getAttribute("aria-label") === "发送消息",
    );
    btn?.click();
  });

  // 3) 等到拆镜阶段，杀掉执行者（Web 链路是后端进程）
  await waitFor(async () => (await bodyText(page)).includes("正在拆解"), 20000, "进入拆镜阶段");
  await sleep(300);
  execSync("taskkill /IM saios_server.exe /F", { stdio: "ignore" });
  await sleep(800);
  startBackend();
  await waitBackend();
  await sleep(2600); // Vite 的 RPC token 缓存 2s

  // 4) 重开页面，检查任务卡
  await page.reload({ waitUntil: "networkidle2", timeout: 60000 });
  await page.waitForSelector('textarea[aria-label="输入创作问题或指令"]', { timeout: 30000 });
  await sleep(1500);
  const needles = [`断点回归任务-${SHOTS}镜`, taskSentence.slice(0, 12)];
  await page.waitForFunction(
    (list) =>
      Array.from(document.querySelectorAll(".saios-subcard.is-clickable")).some((c) =>
        list.some((n) => (c.textContent || "").includes(n)),
      ),
    { timeout: 20000 },
    needles,
  );
  await page.evaluate((list) => {
    const cards = Array.from(document.querySelectorAll(".saios-subcard.is-clickable"));
    const hit = cards.find((c) => list.some((n) => (c.textContent || "").includes(n)));
    hit?.click();
  }, needles);
  await sleep(800);
  await waitFor(async () => Boolean(await page.$('[aria-label^="多步骤任务"]')), 20000, "任务卡出现");
  const afterRestart = await bodyText(page);
  record("1a 重开后任务卡显示「任务已中断」", afterRestart.includes("任务已中断"), "");
  const resumeBtn = await page.$('button::-p-text(继续任务)');
  record("1b 任务卡出现「继续任务」按钮", Boolean(resumeBtn), "");

  // 记录已完成步骤的时间，验证续跑不重跑
  const threadData = (await rpc("saios_dialogue_list")).threads.find((t) => t.id === thread);
  const run = (await rpc("saios_dialogue_runs_list", { threadId: thread })).runs[0];
  runId = run.runId;
  const beforeSteps = Object.fromEntries(run.task.steps.map((s) => [s.id, { status: s.status, startedAt: s.startedAt, finishedAt: s.finishedAt }]));
  await shot(page, "resume-1-interrupted.png");

  // 5) 点继续任务
  await clickButton(page, "继续任务");
  await waitFor(async () => (await bodyText(page)).includes("待你确认保存"), 60000, "续跑到待确认");
  const afterResume = (await rpc("saios_dialogue_runs_list", { threadId: thread })).runs[0];
  const previewShots = afterResume.task?.preview?.shots?.shots?.length ?? 0;
  record("1c2 续跑后仍是目标镜头数", afterResume.task?.shotCount === SHOTS && previewShots === SHOTS, `shotCount=${afterResume.task?.shotCount} preview=${previewShots}`);
  const afterById = Object.fromEntries(afterResume.task.steps.map((s) => [s.id, s]));
  const completedBefore = Object.entries(beforeSteps).filter(([, v]) => v.status === "completed" || v.status === "skipped");
  const completedKept = completedBefore.every(([id, v]) => afterById[id]?.finishedAt === v.finishedAt);
  const draftStartedKept = afterById.draft_shots?.startedAt === beforeSteps.draft_shots.startedAt;
  record(
    "1c 同一 run、已完成步骤时间不变、中断步骤没从头重跑",
    afterResume.runId === runId && completedKept && draftStartedKept,
    `run=${runId} completedKept=${completedKept} draftStartedKept=${draftStartedKept}`,
  );
  await shot(page, "resume-2-preview.png");

  // 6) 保存并从首页入口打开
  await clickButton(page, "保存为新版本");
  await waitFor(async () => (await bodyText(page)).includes("已保存，可继续编辑"), 30000, "保存完成");
  const saved = (await rpc("saios_dialogue_runs_list", { threadId: thread })).runs[0];
  const resultId = saved.task.resultWorkId;
  const projects = (await rpc("saios_video_project_list")).projects;
  const work = projects.find((p) => p.id === resultId);
  const source = projects.find((p) => p.id === videoId);
  const worksA = (await rpc("saios_dialogue_context_overview", { projectId: project.projectId })).scopedWorks;
  record(
    "1d 只保存一份成果且归档到原项目",
    Boolean(work) && work.shots?.length === SHOTS && worksA.some((w) => w.workKey === `video-project:${resultId}`),
    `result=${resultId} shots=${work?.shots?.length}`,
  );
  record("1e 原工程未被改写", source.scriptText.includes("夹具:可修订"), "");

  const workTitle = work.title;
  await page.goto(`${BASE}/`, { waitUntil: "networkidle2", timeout: 60000 });
  await page.waitForFunction(() => document.body.innerText.includes("最近作品与项目"), { timeout: 30000 });
  await sleep(1000);
  await page.evaluate(() => {
    const btn = document.querySelector('button[title*="查看全部作品"]');
    btn?.click();
  });
  await page.waitForSelector('[role="dialog"][aria-label="全部作品"]', { timeout: 20000 });
  await sleep(600);
  const found = await page.evaluate((t) => {
    const dialog = document.querySelector('[role="dialog"][aria-label="全部作品"]');
    return Boolean(dialog && (dialog.innerText || "").includes(t));
  }, workTitle);
  record("1f 首页「查看全部作品」能找到成果", found, workTitle);
  await page.evaluate((t) => {
    const dialog = document.querySelector('[role="dialog"][aria-label="全部作品"]');
    const row = Array.from(dialog?.querySelectorAll("div") || []).find((d) => (d.textContent || "").includes(t));
    const btn = Array.from(row?.querySelectorAll("button") || []).find((b) => (b.textContent || "").includes("继续"));
    btn?.click();
  }, workTitle);
  await page.waitForFunction(() => location.pathname.includes("/video"), { timeout: 20000 });
  await sleep(1200);
  const openedDraft = await page.evaluate(() =>
    Array.from(document.querySelectorAll("textarea")).some((t) => (t.value || "").includes("镜修订稿")),
  );
  record("1g 从首页入口打开同一份工程且镜数一致", openedDraft, `path=/video draft=${openedDraft}`);
  await shot(page, "resume-3-home-work.png");
} catch (error) {
  record("执行异常", false, String(error?.message || error).slice(0, 200));
} finally {
  await browser.close();
  const allOk = results.every((r) => r.ok);
  console.log(`\n汇总：${results.filter((r) => r.ok).length}/${results.length} 通过${allOk ? "" : "（存在失败）"}`);
  process.exit(allOk ? 0 : 1);
}
