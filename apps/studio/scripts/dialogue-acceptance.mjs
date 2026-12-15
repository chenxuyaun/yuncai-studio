/**
 * 对话中枢验收脚本（Web 预览，真实后端 + 确定性假上游）。
 *
 * 前置：
 *   1. 本地后端：target/debug/saios_server.exe（YZ_DATA_DIR 指向测试数据目录）
 *   2. Web：apps/studio 的 vite dev（默认 http://localhost:5173）
 *   3. 假模型上游：node scripts/fake-chat-upstream.mjs（默认 8787），
 *      并在「模型中心」配好 http://127.0.0.1:8787/v1 + fake-chat
 *
 * 用法：
 *   node scripts/dialogue-acceptance.mjs                     # 全部场景
 *   node scripts/dialogue-acceptance.mjs --only A,B2         # 只跑指定场景
 *   node scripts/dialogue-acceptance.mjs --base http://localhost:5173 --out .tmp/acceptance
 *
 * 每个场景都会截图到 --out，并以 PASS/FAIL 打印断言结果；有 FAIL 时退出码 1。
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import puppeteer from "puppeteer-core";

const EDGE_CANDIDATES = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
];

const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const BASE = argValue("--base", "http://localhost:5173");
const OUT = argValue("--out", path.resolve(".tmp/acceptance"));
const DATA_DIR = argValue("--data-dir", path.resolve("../../.tmp/acceptance-data"));
const SERVER_BIN = argValue("--server", path.resolve("../../target/debug/saios_server.exe"));
const ONLY = argValue("--only", "")
  .split(",")
  .map((s) => s.trim().toUpperCase())
  .filter(Boolean);
const results = [];

function record(id, ok, detail) {
  results.push({ id, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${id}  ${detail}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function rpc(method, body = {}) {
  const resp = await fetch(`${BASE}/api/saios/rpc/${method}`, {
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

async function waitFor(page, fn, timeoutMs = 15000, label = "condition") {
  const started = Date.now();
  for (;;) {
    const value = await page.evaluate(fn).catch(() => null);
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`等待超时：${label}`);
    await sleep(150);
  }
}

async function openDialogue(browser) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
  await page.goto(`${BASE}/dialogue`, { waitUntil: "networkidle2", timeout: 60000 });
  await page.waitForSelector('textarea[aria-label="输入创作问题或指令"]', { timeout: 30000 });
  await sleep(500);
  return page;
}

async function shot(page, name) {
  const file = path.join(OUT, name);
  await page.screenshot({ path: file });
  console.log(`      截图 ${file}`);
  return file;
}

/** 页面内快照：消息、草稿、按钮、状态。 */
async function snapshot(page) {
  return page.evaluate(() => {
    const textarea = document.querySelector('textarea[aria-label="输入创作问题或指令"]');
    const bubbles = Array.from(document.querySelectorAll(".saios-chat-msg"));
    return {
      draft: textarea ? textarea.value : null,
      messages: bubbles.map((b) => ({
        user: b.classList.contains("is-user"),
        text: (b.textContent || "").slice(0, 120),
        hasTable: Boolean(b.querySelector("table")),
        hasQuote: Boolean(b.querySelector("blockquote")),
        hasCode: Boolean(b.querySelector("pre")),
        hasStrong: Boolean(b.querySelector("strong")),
        hasList: Boolean(b.querySelector("ol, ul")),
      })),
      failure: document.querySelector('[aria-label="发送失败提示"]')?.innerText ?? "",
      resumeNote: document.querySelector('[aria-label="流式恢复提示"]')?.innerText ?? "",
      stopLabel: document.querySelector('[aria-label="停止生成"],[aria-label="停止接收"],[aria-label="已请求停止…"],[aria-label="后端已停止"]')?.getAttribute("aria-label") ?? "",
      streaming: Boolean(document.body.innerText.includes("后端已接收，正在生成")),
    };
  });
}

async function newThread(page) {
  await page.click("button::-p-text(新建对话)");
  await sleep(700);
}

async function typeAndSend(page, text, { enter = true } = {}) {
  const ta = await page.$('textarea[aria-label="输入创作问题或指令"]');
  await ta.click({ clickCount: 1 });
  await page.evaluate((value) => {
    const el = document.querySelector('textarea[aria-label="输入创作问题或指令"]');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, text);
  await sleep(150);
  if (enter) {
    // 发送前确认按钮已就绪（页面可能还在接流或加载会话）
    await page.waitForFunction(
      () => {
        const btn = Array.from(document.querySelectorAll("button")).find(
          (b) => b.getAttribute("aria-label") === "发送消息",
        );
        return Boolean(btn && !btn.disabled);
      },
      { timeout: 15000 },
    ).catch(() => {});
    await ta.press("Enter");
    await sleep(200);
  }
}

/** 拦截 stream_start：在请求阶段伪造失败（模拟「请求被拒绝」）。 */
async function interceptStartRejected(page) {
  const cdp = await page.createCDPSession();
  await cdp.send("Fetch.enable", {
    patterns: [{ urlPattern: "*saios_dialogue_stream_start*", requestStage: "Request" }],
  });
  const handler = async (event) => {
    if (!event.request.url.includes("saios_dialogue_stream_start")) {
      await cdp.send("Fetch.continueRequest", { requestId: event.requestId });
      return;
    }
    const body = JSON.stringify({ ok: false, code: "PROJECT_NOT_FOUND", error: "项目不存在（验收注入）" });
    await cdp.send("Fetch.fulfillRequest", {
      requestId: event.requestId,
      responseCode: 400,
      responseHeaders: [{ name: "Content-Type", value: "application/json" }],
      body: Buffer.from(body).toString("base64"),
    });
  };
  cdp.on("Fetch.requestPaused", handler);
  return async () => {
    cdp.off("Fetch.requestPaused", handler);
    await cdp.send("Fetch.disable").catch(() => {});
    await cdp.detach().catch(() => {});
  };
}

/** 拦截 stream_start：服务端已处理，但响应在返回途中丢失（模拟「已接收、回执丢失」）。 */
async function interceptStartResponseLost(page) {
  const cdp = await page.createCDPSession();
  await cdp.send("Fetch.enable", {
    patterns: [{ urlPattern: "*saios_dialogue_stream_start*", requestStage: "Response" }],
  });
  const handler = async (event) => {
    await cdp
      .send("Fetch.failRequest", { requestId: event.requestId, errorReason: "ConnectionReset" })
      .catch(() => {});
  };
  cdp.on("Fetch.requestPaused", handler);
  return async () => {
    cdp.off("Fetch.requestPaused", handler);
    await cdp.send("Fetch.disable").catch(() => {});
    await cdp.detach().catch(() => {});
  };
}

// ── 场景 ────────────────────────────────────────────────────────────────

async function scenarioA(browser) {
  const page = await openDialogue(browser);
  try {
    await newThread(page);
    const question = "用列表和表格说明：分镜草稿应该包含哪些字段？";
    await typeAndSend(page, question);
    await waitFor(page, () => document.body.innerText.includes("后端已接收"), 8000, "流式开始").catch(() => {});
    await waitFor(
      page,
      (q) => {
        const nodes = Array.from(document.querySelectorAll(".saios-chat-msg"));
        return nodes.some((n) => n.classList.contains("is-user") && (n.textContent || "").includes("分镜草稿应该包含"));
      },
      15000,
      "用户消息出现在会话里",
    );
    const finished = await waitFor(
      page,
      () => {
        const nodes = Array.from(document.querySelectorAll(".saios-chat-msg"));
        const last = nodes[nodes.length - 1];
        return Boolean(last && !document.body.innerText.includes("后端已接收，正在生成"));
      },
      30000,
      "回答完成",
    ).catch(() => false);
    const snap = await snapshot(page);
    const assistant = snap.messages.filter((m) => !m.user);
    const lastAssistant = assistant[assistant.length - 1];
    record("A1 普通问答完成", Boolean(finished), `草稿="${snap.draft}" 消息数=${snap.messages.length}`);
    record(
      "A2 后端接收后清空输入框",
      snap.draft === "",
      `输入框=${JSON.stringify(snap.draft)}`,
    );
    record(
      "A3 Markdown 渲染（列表/粗体/表格/引用/代码块）",
      Boolean(lastAssistant?.hasList && lastAssistant?.hasStrong && lastAssistant?.hasTable && lastAssistant?.hasQuote && lastAssistant?.hasCode),
      JSON.stringify(lastAssistant ?? null),
    );
    await shot(page, "A-direct-chat.png");
  } finally {
    await page.close();
  }
}

async function scenarioA2(browser) {
  const page = await openDialogue(browser);
  try {
    await newThread(page);
    const before = (await rpc("saios_dialogue_list")).threads.find((t) => t.title === "新对话");
    const countBefore = before ? before.messages.length : 0;
    const ta = await page.$('textarea[aria-label="输入创作问题或指令"]');
    await ta.click();
    await page.evaluate(() => {
      const el = document.querySelector('textarea[aria-label="输入创作问题或指令"]');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
      setter.call(el, "中文输入法选字回车不应发送");
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "中文" }));
      el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing: true, keyCode: 229 }));
      el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "中文输入法选字回车不应发送" }));
    });
    await sleep(1200);
    const afterIme = await snapshot(page);
    record(
      "A4 输入法选字 Enter 不发送",
      afterIme.draft === "中文输入法选字回车不应发送" && !afterIme.streaming,
      `输入框=${JSON.stringify(afterIme.draft)}`,
    );
    // Shift+Enter 换行：用真实键盘事件（合成事件不会真的插入换行）
    await ta.focus();
    await page.keyboard.down("Shift");
    await page.keyboard.press("Enter");
    await page.keyboard.up("Shift");
    await sleep(300);
    const afterShift = await snapshot(page);
    record(
      "A5 Shift+Enter 换行不发送",
      Boolean(afterShift.draft?.includes("\n")) && afterShift.draft?.startsWith("中文输入法选字回车不应发送"),
      `输入框=${JSON.stringify(afterShift.draft)}`,
    );
    await shot(page, "A2-ime.png");
  } finally {
    await page.close();
  }
}

async function scenarioB1(browser) {
  const page = await openDialogue(browser);
  let release = null;
  try {
    await newThread(page);
    const question = "这条会先被后端拒绝，原文要留在输入框";
    release = await interceptStartRejected(page);
    await typeAndSend(page, question);
    await waitFor(page, () => Boolean(document.querySelector('[aria-label="发送失败提示"]')), 10000, "就近错误提示");
    const snap = await snapshot(page);
    record(
      "B1 请求被拒绝：草稿保留 + 就近错误",
      snap.draft === question && snap.failure.includes("被后端拒绝"),
      `草稿=${JSON.stringify(snap.draft)} 提示=${snap.failure.replace(/\n/g, " | ").slice(0, 80)}`,
    );
    await shot(page, "B1-start-rejected.png");
    await release();
    release = null;
    // 重试同一段文字：应真的发出去
    await page.click("button::-p-text(重试发送)");
    const ok = await waitFor(
      page,
      () => !document.querySelector('[aria-label="发送失败提示"]'),
      15000,
      "重试后错误消失",
    ).then(() => true).catch(() => false);
    record("B2 拒绝后重试可发送", ok, `错误已消失=${ok}`);
  } finally {
    await release?.();
    await page.close();
  }
}

async function scenarioB2(browser) {
  const page = await openDialogue(browser);
  let release = null;
  try {
    await newThread(page);
    const question = "服务端已接收但回执丢失的情况";
    release = await interceptStartResponseLost(page);
    await typeAndSend(page, question);
    await waitFor(page, () => Boolean(document.querySelector('[aria-label="发送失败提示"]')), 12000, "回执丢失提示");
    const snap1 = await snapshot(page);
    record(
      "B3 回执丢失：草稿保留 + 提示连接失败",
      snap1.draft === question,
      `草稿=${JSON.stringify(snap1.draft)} 提示=${snap1.failure.replace(/\n/g, " | ").slice(0, 100)}`,
    );
    await release();
    release = null;
    await page.click("button::-p-text(重试发送)");
    await sleep(5000);
    const data = await rpc("saios_dialogue_list");
    const thread = data.threads.find((t) => (t.messages ?? []).some((m) => (m.content ?? "").includes("回执丢失")));
    const userCount = thread ? thread.messages.filter((m) => m.role === "user" && m.content === question).length : 0;
    record("B4 重试后只有一条用户消息（幂等）", userCount === 1, `用户消息条数=${userCount}`);
    await shot(page, "B2-response-lost.png");
  } finally {
    await release?.();
    await page.close();
  }
}

async function scenarioC(browser) {
  const page = await openDialogue(browser);
  try {
    await newThread(page);
    const question = "请给出一段比较长的回答，我要在生成中停止";
    await typeAndSend(page, question);
    await waitFor(page, () => document.body.innerText.includes("后端已接收，正在生成"), 10000, "开始生成");
    // 先等到真的收到一部分正文再点停止，否则「保留部分回答」无从谈起（时序夹具，不是产品等待）
    await waitFor(
      page,
      () => document.body.innerText.includes("固定样例回答"),
      15000,
      "收到部分正文",
    ).catch(() => {});
    await sleep(200);
    await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll("button")).find((b) =>
        ["停止生成", "已请求停止…", "停止接收"].includes(b.getAttribute("aria-label") || ""),
      );
      btn?.click();
    });
    await sleep(80);
    const mid = await snapshot(page);
    const midLabel = mid.stopLabel;
    const stoppedFast = await page.evaluate(() => document.body.innerText.includes("已停止生成"));
    record(
      "C1 停止有真实状态（请求停止 / 后端已停止）",
      midLabel === "已请求停止…" || midLabel === "后端已停止" || stoppedFast,
      `按钮=${midLabel || "无"} 快速落定=${stoppedFast}`,
    );
    await waitFor(
      page,
      () => !document.body.innerText.includes("后端已接收，正在生成"),
      20000,
      "停止落定",
    ).catch(() => {});
    const data = await rpc("saios_dialogue_list");
    const thread = data.threads.find((t) => (t.messages ?? []).some((m) => (m.content ?? "") === question));
    const assistant = thread?.messages.filter((m) => m.role === "assistant").at(-1);
    record(
      "C2 停止后保留已收到的部分回答",
      Boolean(assistant && (assistant.content ?? "").length > 0),
      `助手状态=${assistant?.deliveryStatus ?? "无"} 长度=${assistant?.content?.length ?? 0}`,
    );
    await shot(page, "C1-stopped.png");

    // 生成中切换会话：新会话输入框不能被旧请求影响
    const question2 = "切换会话隔离测试的问题";
    await typeAndSend(page, question2);
    await waitFor(page, () => document.body.innerText.includes("后端已接收，正在生成"), 10000, "第二条开始");
    // 点一个「不是当前选中」的会话卡片：按 DOM 的 is-active 判定，避免同名会话误点回自己
    const switchedTo = await page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll(".saios-subcard.is-clickable"));
      const target = cards.find((c) => !c.classList.contains("is-active"));
      if (!target) return "";
      const title = (target.querySelector("div")?.textContent ?? "").trim();
      target.click();
      return title;
    });
    await sleep(1200);
    const afterSwitch = await snapshot(page);
    const activeTitle = await page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll(".saios-subcard.is-clickable.is-active"));
      return (cards[0]?.querySelector("div")?.textContent ?? "").trim();
    });
    record(
      "C3 切换会话后新会话输入框为空且不显示旧流",
      afterSwitch.draft === "" && !afterSwitch.streaming && Boolean(switchedTo) && activeTitle === switchedTo,
      `切到=${JSON.stringify(switchedTo)} 当前高亮=${JSON.stringify(activeTitle)} 草稿=${JSON.stringify(afterSwitch.draft)} 旧流显示=${afterSwitch.streaming}`,
    );
    await shot(page, "C2-switched.png");
  } finally {
    await page.close();
  }
}

async function scenarioC4(browser) {
  const page = await openDialogue(browser);
  try {
    await newThread(page);
    const question = "刷新页面时这条回答应该还在生成，并且能接上";
    await typeAndSend(page, question);
    await waitFor(page, () => document.body.innerText.includes("后端已接收，正在生成"), 10000, "开始生成");
    await sleep(600);
    await page.reload({ waitUntil: "networkidle2", timeout: 60000 });
    await page.waitForSelector('textarea[aria-label="输入创作问题或指令"]', { timeout: 30000 });
    const resumed = await waitFor(
      page,
      () =>
        document.body.innerText.includes("已接上后端仍在进行的生成") ||
        document.body.innerText.includes("后端已接收，正在生成"),
      8000,
      "重进后接上在跑的流",
    ).then(() => true).catch(() => false);
    await waitFor(page, () => !document.body.innerText.includes("后端已接收，正在生成"), 30000, "落定").catch(() => {});
    const data = await rpc("saios_dialogue_list");
    const thread = data.threads.find((t) => (t.messages ?? []).some((m) => m.content === question));
    const assistant = thread?.messages.filter((m) => m.role === "assistant").at(-1);
    record(
      "C4 刷新后接上仍在生成的流并落定",
      resumed && Boolean(assistant && (assistant.content ?? "").length > 0),
      `接上=${resumed} 助手长度=${assistant?.content?.length ?? 0}`,
    );
    await shot(page, "C4-reload-resume.png");
  } finally {
    await page.close();
  }
}

async function setupTestData() {
  const stamp = Date.now().toString(36);
  const a = await rpc("saios_projects_create", { name: `验收A-${stamp}` });
  const b = await rpc("saios_projects_create", { name: `验收B-${stamp}` });
  const projectA = a.project.projectId;
  const projectB = b.project.projectId;
  const videoA = `vp-acc-${stamp}-a`;
  const videoB = `vp-acc-${stamp}-b`;
  await rpc("saios_video_project_save", {
    project: { id: videoA, title: "同名分镜作品", scriptText: "A独有素材：长安城头一场夜戏", clips: [] },
  });
  await rpc("saios_video_project_save", {
    project: { id: videoB, title: "同名分镜作品", scriptText: "B独有素材：海边灯塔的清晨", clips: [] },
  });
  await rpc("project_work_link_set", {
    workKey: `video-project:${videoA}`,
    projectId: projectA,
    medium: "video-project",
  });
  await rpc("project_work_link_set", {
    workKey: `video-project:${videoB}`,
    projectId: projectB,
    medium: "video-project",
  });
  return {
    projectA,
    projectB,
    workA: `video-project:${videoA}`,
    workB: `video-project:${videoB}`,
    videoA,
    videoB,
    nameA: a.project.name,
    nameB: b.project.name,
  };
}

async function selectValue(page, ariaLabel, value) {
  await page.waitForSelector(`select[aria-label="${ariaLabel}"]`, { timeout: 15000 });
  // 项目/作品列表是异步加载的：等这个选项真的出现再选，避免选了个不存在的值
  await page.waitForFunction(
    (lbl, val) => Boolean(document.querySelector(`select[aria-label="${lbl}"] option[value="${val}"]`)),
    { timeout: 20000 },
    ariaLabel,
    value,
  );
  await page.select(`select[aria-label="${ariaLabel}"]`, value);
  await sleep(900);
}

async function scriptTextOf(videoId) {
  const data = await rpc("saios_video_project_list");
  const project = (data.projects ?? []).find((p) => p.id === videoId);
  return project?.scriptText ?? "";
}

async function scenarioD(browser, data) {
  const page = await openDialogue(browser);
  try {
    await newThread(page);
    await selectValue(page, "选择本会话的创作项目", data.projectA);
    const afterBind = await page.evaluate(() => {
      const projectSelect = document.querySelector('select[aria-label="选择本会话的创作项目"]');
      const workSelect = document.querySelector('select[aria-label="选择目标作品"]');
      const summary = document.querySelector('[role="region"][aria-label="本会话的创作项目上下文"]')?.innerText ?? "";
      return {
        project: projectSelect?.value ?? "",
        workOptions: workSelect ? Array.from(workSelect.options).map((o) => o.value) : [],
        summary,
      };
    });
    record(
      "D1 选择项目后明确显示「使用〈项目〉的资料」",
      afterBind.project === data.projectA && afterBind.summary.includes(`使用「${data.nameA}」的资料`),
      `项目=${afterBind.project} 摘要=${afterBind.summary.split("\n").pop()}`,
    );
    record(
      "D2 目标作品只列当前项目下的作品",
      afterBind.workOptions.includes(data.workA) && !afterBind.workOptions.includes(data.workB),
      `作品选项=${JSON.stringify(afterBind.workOptions)}`,
    );

    await selectValue(page, "选择目标作品", data.workA);
    await page.reload({ waitUntil: "networkidle2", timeout: 60000 });
    await page.waitForSelector('textarea[aria-label="输入创作问题或指令"]', { timeout: 30000 });
    await sleep(1200);
    const afterReload = await page.evaluate(() => ({
      project: document.querySelector('select[aria-label="选择本会话的创作项目"]')?.value ?? "",
      work: document.querySelector('select[aria-label="选择目标作品"]')?.value ?? "",
    }));
    record(
      "D3 刷新后项目/作品绑定恢复",
      afterReload.project === data.projectA && afterReload.work === data.workA,
      JSON.stringify(afterReload),
    );

    await selectValue(page, "选择本会话的创作项目", data.projectB);
    const afterSwitch = await page.evaluate(() => {
      const workSelect = document.querySelector('select[aria-label="选择目标作品"]');
      const summary = document.querySelector('[role="region"][aria-label="本会话的创作项目上下文"]')?.innerText ?? "";
      return {
        work: workSelect?.value ?? "",
        workOptions: workSelect ? Array.from(workSelect.options).map((o) => o.value) : [],
        summary,
      };
    });
    record(
      "D4 切到项目 B 后清掉 A 的目标作品，只列 B 的作品",
      afterSwitch.work === "" && afterSwitch.workOptions.includes(data.workB) && !afterSwitch.workOptions.includes(data.workA),
      `目标作品=${JSON.stringify(afterSwitch.work)} 选项=${JSON.stringify(afterSwitch.workOptions)}`,
    );
    record(
      "D5 切换后摘要显示 B 的项目名",
      afterSwitch.summary.includes(`使用「${data.nameB}」的资料`),
      afterSwitch.summary.split("\n").pop() ?? "",
    );
    await shot(page, "D-project-switch.png");

    await selectValue(page, "选择本会话的创作项目", "");
    const unbound = await page.evaluate(
      () => document.querySelector('[role="region"][aria-label="本会话的创作项目上下文"]')?.innerText ?? "",
    );
    record("D6 解除绑定后回到通用对话", unbound.includes("通用对话"), unbound.split("\n").pop() ?? "");

    // 后端必须自己校验项目/作品归属，而不是只靠界面限制
    const threadId = (await rpc("saios_dialogue_create", { title: "验收-跨项目", model: "fake-chat" })).createdId;
    const rejected = await rpc("saios_dialogue_stream_start", {
      threadId,
      content: "把 A 的作品写到 B 项目里",
      model: "fake-chat",
      useKnowledge: false,
      projectId: data.projectB,
      workKey: data.workA,
      idempotencyKey: `cross-${Date.now()}`,
    }).then(() => false).catch((error) => String(error?.message ?? error).includes("CROSS_PROJECT_DENIED"));
    record("D7 后端拒绝跨项目作品绑定（不只看界面）", rejected, `拒绝=${rejected}`);
  } finally {
    await page.close();
  }
}

async function scenarioE(browser, data) {
  const page = await openDialogue(browser);
  try {
    await newThread(page);
    await selectValue(page, "选择本会话的创作项目", data.projectA);
    await selectValue(page, "选择目标作品", data.workA);
    const before = await scriptTextOf(data.videoA);

    await typeAndSend(page, "为当前视频项目创建一份分镜草稿");
    await page.waitForSelector('[aria-label="操作确认审批卡"]', { timeout: 30000 });
    const card = await page.evaluate(
      () => document.querySelector('[aria-label="操作确认审批卡"]')?.innerText ?? "",
    );
    record(
      "E1 先给方案与审批卡（目标项目/作品/写入内容）",
      card.includes("同名分镜作品") && card.includes("追加分镜脚本草稿") && card.includes("待确认"),
      card.replace(/\n/g, " | ").slice(0, 140),
    );
    await shot(page, "E1-approval-card.png");

    await page.click("button::-p-text(拒绝（无副作用）)");
    await sleep(1800);
    const afterDeny = await scriptTextOf(data.videoA);
    record("E2 拒绝后不写入", afterDeny === before, `写入前=${JSON.stringify(before)} 拒绝后=${JSON.stringify(afterDeny)}`);

    await typeAndSend(page, "再为当前视频项目创建一份分镜草稿");
    // 上一张被拒绝的卡片还在历史里，必须等到新的「可确认」卡片出现
    await page.waitForSelector("button::-p-text(确认执行)", { timeout: 40000 });
    await page.click("button::-p-text(确认执行)");
    await waitFor(
      page,
      () => document.body.innerText.includes("已核验可重新打开"),
      30000,
      "写入并核验",
    ).catch(() => {});
    const afterApprove = await scriptTextOf(data.videoA);
    const cardGone = await page.evaluate(() => !document.querySelector('[aria-label="操作确认审批卡"] button'));
    record(
      "E3 确认后写入真实存储并核验可重新打开",
      afterApprove.includes("[分镜草稿]") && afterApprove !== before,
      `会话内文本=${JSON.stringify(afterApprove.slice(0, 80))}`,
    );
    record("E4 重复确认入口消失（票据已消费）", cardGone, `审批卡按钮已消失=${cardGone}`);
    const regenBtn = await page.$('button[aria-label="重新生成这条回复"]');
    record("E4b 已产生写入的回复不提供「重新生成」", !regenBtn, `入口=${Boolean(regenBtn)}`);
    await shot(page, "E3-artifact-saved.png");

    await page.click("button::-p-text(打开作品)");
    await page.waitForFunction(() => location.pathname.includes("/video"), { timeout: 20000 });
    await sleep(1500);
    const videoPage = await page.evaluate(() => ({
      path: location.pathname,
      hasTitle: document.body.innerText.includes("同名分镜作品"),
      // 脚本文本是 textarea 的 value，不在 innerText 里
      hasDraft: Array.from(document.querySelectorAll("textarea")).some((t) =>
        (t.value || "").includes("[分镜草稿]"),
      ),
    }));
    record(
      "E5 对话里的「打开作品」直达对应编辑页并显示草稿",
      videoPage.path.includes("/video") && videoPage.hasTitle && videoPage.hasDraft,
      JSON.stringify(videoPage),
    );
    await shot(page, "E5-open-draft.png");

    // 重启后仍能从存储重新打开：用同一份数据再读一次（真实磁盘读取，不是会话缓存）
    const reread = await scriptTextOf(data.videoA);
    record("E6 重新从存储读取仍是同一份草稿", reread === afterApprove, `一致=${reread === afterApprove}`);
  } finally {
    await page.close();
  }
}

async function waitBackend(timeoutMs = 15000) {
  const started = Date.now();
  for (;;) {
    try {
      const resp = await fetch("http://127.0.0.1:8796/health");
      if (resp.ok) return true;
    } catch {
      /* 还没起来 */
    }
    if (Date.now() - started > timeoutMs) return false;
    await sleep(300);
  }
}

function killBackend() {
  try {
    execFileSync("taskkill", ["/IM", "saios_server.exe", "/F"], { stdio: "ignore" });
  } catch {
    /* 已经退出 */
  }
}

function startBackend() {
  const child = spawn(SERVER_BIN, [], {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, YZ_DATA_DIR: DATA_DIR },
  });
  child.unref();
}

async function scenarioC5(browser) {
  const page = await openDialogue(browser);
  try {
    await newThread(page);
    const question = "这条回答会在生成途中被后端崩溃打断，用来核对状态未知时的提示";
    await typeAndSend(page, question);
    await waitFor(page, () => document.body.innerText.includes("后端已接收，正在生成"), 10000, "开始生成");
    await sleep(500);
    killBackend();
    const unknownShown = await waitFor(
      page,
      () => document.body.innerText.includes("生成状态未知") || document.body.innerText.includes("连接中断"),
      15000,
      "连接中断提示",
    ).then(() => true).catch(() => false);
    record("C5 后端中途退出：如实显示状态未知，不假装还在生成", unknownShown, `提示出现=${unknownShown}`);
    await shot(page, "C5-backend-lost.png");

    startBackend();
    const back = await waitBackend(20000);
    // Vite 代理对 RPC 令牌有 2s 短缓存；后端重启会换令牌，先等缓存过期再操作页面。
    await sleep(2600);
    await page.reload({ waitUntil: "networkidle2", timeout: 60000 });
    await page.waitForSelector('textarea[aria-label="输入创作问题或指令"]', { timeout: 30000 });
    await sleep(1500);
    // 重启后列表可能把默认会话排在最前：等会话列表渲染出来，再点回被打断的那条会话
    await waitFor(
      page,
      () => {
        const cards = Array.from(document.querySelectorAll(".saios-subcard.is-clickable"));
        return cards.some((c) => (c.textContent || "").includes("这条回答会在生成途中被后端崩溃打断"));
      },
      15000,
      "会话列表出现被打断的会话",
    ).catch(() => {});
    await page.evaluate((needle) => {
      const cards = Array.from(document.querySelectorAll(".saios-subcard.is-clickable"));
      const hit = cards.find((c) => (c.textContent || "").includes(needle));
      hit?.click();
    }, "这条回答会在生成途中被后端崩溃打断");
    await waitFor(
      page,
      () => Boolean(document.querySelector('[aria-label="上一条提问未留下回复"]')),
      15000,
      "恢复卡出现",
    ).catch(() => {});
    await sleep(300);
    const recovered = await page.evaluate(() => ({
      dangling: Boolean(document.querySelector('[aria-label="上一条提问未留下回复"]')),
      text: document.body.innerText.includes("上一条提问没有留下回复"),
    }));
    record(
      "C6 重启后只展示可确认的已保存状态，并给出恢复办法",
      back && recovered.dangling,
      `后端恢复=${back} 恢复卡=${recovered.dangling}`,
    );
    await shot(page, "C6-restarted-recovery.png");
  } finally {
    await page.close();
  }
}

async function scenarioF(browser) {
  const page = await browser.newPage();
  await page.setViewport({ width: 900, height: 700, deviceScaleFactor: 1 });
  await page.goto(`${BASE}/dialogue`, { waitUntil: "networkidle2", timeout: 60000 });
  await page.waitForSelector('textarea[aria-label="输入创作问题或指令"]', { timeout: 30000 });
  await sleep(800);
  // 先开新会话：避免默认选中的会话正好有在跑的流，发送按钮变成「停止生成」
  await newThread(page);
  const layout = await page.evaluate(() => {
    const ta = document.querySelector('textarea[aria-label="输入创作问题或指令"]');
    const btn = Array.from(document.querySelectorAll("button")).find((b) => b.getAttribute("aria-label") === "发送消息");
    const r = ta?.getBoundingClientRect();
    const br = btn?.getBoundingClientRect();
    return {
      vw: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      textareaBottom: r ? Math.round(r.bottom) : null,
      sendBottom: br ? Math.round(br.bottom) : null,
      vh: window.innerHeight,
    };
  });
  record(
    "F1 窄窗口无横向溢出，输入与发送都在可视区",
    layout.scrollWidth <= layout.vw + 1 &&
      layout.textareaBottom !== null &&
      layout.textareaBottom <= layout.vh &&
      layout.sendBottom !== null &&
      layout.sendBottom <= layout.vh,
    JSON.stringify(layout),
  );

  await newThread(page);
  const longText = `请用列表总结这段很长的需求：${"我们需要为当前视频项目准备一份分镜草稿，包含镜头、时长、运镜、角色一致性与转场；".repeat(8)}`;
  await typeAndSend(page, longText);
  await waitFor(page, () => document.body.innerText.includes("后端已接收"), 10000, "长消息开始生成").catch(() => {});
  await waitFor(page, () => !document.body.innerText.includes("后端已接收，正在生成"), 30000, "长消息完成").catch(() => {});
  const after = await page.evaluate(() => {
    const nodes = Array.from(document.querySelectorAll(".saios-chat-msg"));
    const user = nodes.find((n) => n.classList.contains("is-user"));
    return {
      userChars: (user?.textContent || "").length,
      scrollWidth: document.documentElement.scrollWidth,
      vw: window.innerWidth,
      hasTable: Boolean(document.querySelector(".saios-chat-msg table")),
      draftCleared: (document.querySelector('textarea[aria-label="输入创作问题或指令"]')?.value ?? null) === "",
    };
  });
  record(
    "F2 长消息在不换行内容下不撑破布局，且正常完成",
    after.userChars > 300 && after.scrollWidth <= after.vw + 1 && after.hasTable && after.draftCleared,
    JSON.stringify(after),
  );
  await shot(page, "F-narrow-long.png");
  await page.close();
}

async function scenarioG(browser) {
  const page = await openDialogue(browser);
  try {
    await newThread(page);
    const question = "这条回答会被重新生成一次，用户消息不能变多";
    await typeAndSend(page, question);
    await waitFor(page, () => document.body.innerText.includes("后端已接收"), 10000, "生成开始").catch(() => {});
    await waitFor(page, () => !document.body.innerText.includes("后端已接收，正在生成"), 30000, "生成完成").catch(() => {});
    const before = await rpc("saios_dialogue_list");
    const threadBefore = before.threads.find((t) => (t.messages ?? []).some((m) => m.content === question));
    const countsBefore = {
      user: threadBefore?.messages.filter((m) => m.role === "user" && m.content === question).length ?? 0,
      assistant: threadBefore?.messages.filter((m) => m.role === "assistant").length ?? 0,
    };
    const btn = await page.$('button[aria-label="重新生成这条回复"]');
    record("G1 纯文本回复出现「重新生成」入口", Boolean(btn), `按钮=${Boolean(btn)}`);
    await page.click('button[aria-label="重新生成这条回复"]');
    await waitFor(page, () => document.body.innerText.includes("后端已接收，正在生成"), 10000, "重新生成开始").catch(() => {});
    await waitFor(page, () => !document.body.innerText.includes("后端已接收，正在生成"), 30000, "重新生成完成").catch(() => {});
    const after = await rpc("saios_dialogue_list");
    const threadAfter = after.threads.find((t) => t.id === threadBefore?.id);
    const countsAfter = {
      user: threadAfter?.messages.filter((m) => m.role === "user" && m.content === question).length ?? 0,
      assistant: threadAfter?.messages.filter((m) => m.role === "assistant").length ?? 0,
      lastContent: threadAfter?.messages.filter((m) => m.role === "assistant").at(-1)?.content?.length ?? 0,
    };
    record(
      "G2 重新生成不新增用户消息，只替换这条回复",
      countsAfter.user === 1 && countsAfter.assistant === 1 && countsAfter.lastContent > 0,
      `之前=${JSON.stringify(countsBefore)} 之后=${JSON.stringify(countsAfter)}`,
    );
    await shot(page, "G-regenerated.png");
  } finally {
    await page.close();
  }
}

// ── 主流程 ──────────────────────────────────────────────────────────────

const executablePath = EDGE_CANDIDATES.find((p) => existsSync(p));
if (!executablePath) {
  console.error("没找到 Edge/Chrome");
  process.exit(1);
}
mkdirSync(OUT, { recursive: true });

const browser = await puppeteer.launch({
  executablePath,
  headless: true,
  args: ["--disable-gpu", "--window-size=1440,900"],
});

const scenarios = [
  ["A", scenarioA, false],
  ["A2", scenarioA2, false],
  ["B1", scenarioB1, false],
  ["B2", scenarioB2, false],
  ["C", scenarioC, false],
  ["C4", scenarioC4, false],
  ["C5", scenarioC5, false],
  ["D", scenarioD, true],
  ["E", scenarioE, true],
  ["F", scenarioF, false],
  ["G", scenarioG, false],
];

let testData = null;
try {
  const needsData = scenarios.some(([id, , wantsData]) => wantsData && (!ONLY.length || ONLY.includes(id)));
  if (needsData) {
    console.log("\n=== 准备测试项目数据（A/B 各一份同名作品）===");
    testData = await setupTestData();
    console.log(`项目 A=${testData.projectA} 项目 B=${testData.projectB} 作品 A=${testData.workA} 作品 B=${testData.workB}`);
  }
  for (const [id, run, wantsData] of scenarios) {
    if (ONLY.length && !ONLY.includes(id)) continue;
    console.log(`\n=== 场景 ${id} ===`);
    try {
      await run(browser, wantsData ? testData : undefined);
    } catch (error) {
      record(`${id} 执行异常`, false, String(error?.message ?? error).slice(0, 200));
    }
  }
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n汇总：${results.length - failed.length}/${results.length} 通过`);
if (failed.length) {
  for (const f of failed) console.log(`  FAIL ${f.id}: ${f.detail}`);
  process.exit(1);
}
