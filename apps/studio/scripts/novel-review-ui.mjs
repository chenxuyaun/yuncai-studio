import fs from "node:fs";
import puppeteer from "puppeteer-core";

const RPC = "http://127.0.0.1:8796/api/saios/rpc";
const TOKEN = "D:\\software\\code\\ideas\\yuncai\\.tmp\\acceptance-data2\\saios\\.rpc-token";
const OUT = "D:\\software\\code\\ideas\\yuncai\\.tmp\\acceptance";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = Date.now().toString().slice(-5);
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";

async function rpc(m, a = {}) {
  const token = fs.readFileSync(TOKEN, "utf8").trim();
  const res = await fetch(`${RPC}/${m}`, { method: "POST", headers: { "Content-Type": "application/json", "X-Yuncai-Token": token }, body: JSON.stringify(a) });
  const j = await res.json();
  if (j.error) throw new Error(m + ": " + JSON.stringify(j.error));
  return j.data;
}
const results = [];
function record(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  ${detail}` : ""}`);
}
const project = (await rpc("saios_projects_create", { name: `小说界面-${stamp}` })).project;
const bookId = `novel-ui-${stamp}`;
const chapterId = `ch-ui-${stamp}`;
const chapterText = "深夜，沈砚站在城头。沈砚早已知道黑影就是师兄，却仍装作不知。三更刚过，天已经亮了，他才回房。\n【夹具:两处冲突】";
await rpc("saios_novel_save", {
  book: {
    id: bookId,
    title: "界面同名小说",
    genre: "悬疑",
    chapters: [{ id: chapterId, title: "第一章 雨夜", content: chapterText, outline: "", volume: "第一卷", status: "draft", pov: "第三人称", summary: "", sceneBeats: [], revisions: [] }],
    characterStates: [{ id: `c-${stamp}`, name: "沈砚", role: "主角", currentState: "在城头追查黑影", knowledgeBoundary: "此时不知道黑影是师兄", canonStatus: "confirmed", sourceChapter: "第一章", sourceExcerpt: "沈砚按剑而立" }],
    timeline: [{ id: `t-${stamp}`, timeLabel: "三更", chapterTitle: "第一章", event: "三更仍是后半夜，天不会亮", consequence: "天亮至少还有一个时辰", canonStatus: "confirmed", sourceChapter: "第一章", sourceExcerpt: "远处更鼓声起" }],
    worldRules: [],
    foreshadows: [],
  },
});
await rpc("project_work_link_set", { workKey: `novel:${bookId}`, projectId: project.projectId, medium: "novel" });
const thread = (await rpc("saios_dialogue_create", { title: `小说界面任务-${stamp}`, model: "fake-chat" })).createdId;
await rpc("saios_dialogue_bind_context", { threadId: thread, projectId: project.projectId, workKey: `novel:${bookId}` });

const browser = await puppeteer.launch({ executablePath: EDGE, headless: "new", args: ["--no-sandbox"], defaultViewport: { width: 1440, height: 900 } });
const page = await browser.newPage();
try {
  await page.goto("http://localhost:5173/dialogue", { waitUntil: "networkidle2", timeout: 60000 });
  await page.waitForSelector('textarea[aria-label="输入创作问题或指令"]', { timeout: 30000 });
  await page.waitForFunction((needle) => Array.from(document.querySelectorAll(".saios-subcard.is-clickable")).some((c) => (c.textContent || "").includes(needle)), { timeout: 20000 }, `小说界面任务-${stamp}`);
  await page.evaluate((needle) => {
    const cards = Array.from(document.querySelectorAll(".saios-subcard.is-clickable"));
    cards.find((c) => (c.textContent || "").includes(needle))?.click();
  }, `小说界面任务-${stamp}`);
  await sleep(800);
  await page.evaluate((value) => {
    const el = document.querySelector('textarea[aria-label="输入创作问题或指令"]');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, "检查这一章的人物行为和时间线有没有违背已确认的设定。有冲突就修，先把修改前后给我看。我确认后再保存修订稿。");
  await sleep(200);
  await page.waitForFunction(() => {
    const btn = Array.from(document.querySelectorAll("button")).find((b) => b.getAttribute("aria-label") === "发送消息");
    return Boolean(btn && !btn.disabled);
  }, { timeout: 15000 });
  await page.evaluate(() => {
    Array.from(document.querySelectorAll("button")).find((b) => b.getAttribute("aria-label") === "发送消息")?.click();
  });
  await page.waitForFunction(() => document.body.innerText.includes("待你确认保存"), { timeout: 90000 });
  await page.waitForFunction(() => document.body.innerText.includes("冲突依据"), { timeout: 15000 }).catch(() => {});
  await sleep(300);
  const card = await page.evaluate(() => document.body.innerText);
  record("界面：任务卡显示修改前后与冲突依据", card.includes("修改前后") && card.includes("冲突依据") && card.includes("character_knowledge"), card.includes("修改前后") ? "ok" : "missing");
  await page.screenshot({ path: `${OUT}\\novel-task-preview.png` });
  await page.evaluate(() => {
    const btn = Array.from(document.querySelectorAll("button")).find((b) => (b.textContent || "").includes("保存修订稿"));
    btn?.click();
  });
  await page.waitForFunction(() => document.body.innerText.includes("已保存，可继续编辑"), { timeout: 40000 });
  record("界面：确认后显示已保存", true, "");
  await sleep(500);
  await page.evaluate(() => {
    const btn = Array.from(document.querySelectorAll("button")).find((b) => (b.textContent || "").includes("打开作品"));
    btn?.click();
  });
  await page.waitForFunction(() => location.pathname.includes("/novel"), { timeout: 20000 });
  await page.waitForSelector('textarea[aria-label="修订稿正文"]', { timeout: 20000 });
  const beforeEdit = await page.$eval('textarea[aria-label="修订稿正文"]', (el) => el.value);
  record("界面：从对话卡直达小说章节并打开修订稿", beforeEdit.includes("沈砚并不知道黑影就是师兄"), `len=${beforeEdit.length}`);
  await page.evaluate((extra) => {
    const el = document.querySelector('textarea[aria-label="修订稿正文"]');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
    setter.call(el, el.value + extra);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, "\n\n（界面编辑校验）");
  await sleep(200);
  await page.evaluate(() => {
    const btn = Array.from(document.querySelectorAll("button")).find((b) => (b.textContent || "").includes("保存修订稿"));
    btn?.click();
  });
  await sleep(1500);
  await page.screenshot({ path: `${OUT}\\novel-revision-editor.png` });
  const books = (await rpc("saios_novel_list")).books;
  const book = books.find((b) => b.id === bookId);
  const chapter = book.chapters.find((c) => c.id === chapterId);
  const rev = chapter.revisions[0];
  record("界面：编辑修订稿并保存后重读一致", rev.content.includes("界面编辑校验") && chapter.content === chapterText, `revLen=${rev.content.length}`);
  // 章节版本入口：历史版本下拉能打开同一份修订稿
  await page.select('select[aria-label="历史版本"]', rev.id);
  await page.waitForFunction(() => document.body.innerText.includes("历史版本对比"), { timeout: 10000 }).catch(() => {});
  const historyOpened = await page.evaluate(() => document.body.innerText.includes("历史版本对比"));
  record("界面：章节版本入口能打开同一份修订稿", historyOpened, rev.id);
} catch (e) {
  record("执行异常", false, String(e?.message || e).slice(0, 180));
} finally {
  await browser.close();
  const ok = results.every((r) => r.ok);
  console.log(`\n汇总：${results.filter((r) => r.ok).length}/${results.length} 通过`);
  process.exit(ok ? 0 : 1);
}
