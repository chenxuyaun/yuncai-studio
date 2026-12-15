/**
 * 小说工作室 UI E2E 冒烟测试（无头 Chrome + Mock RPC）。
 *
 * 覆盖：三空间切换（写作工作台 / 故事规划 / 故事资产 + 关系网络图）、
 *       Tiptap 编辑与自动暂存、Ctrl+K 全局命令面板、AI 续写 → Diff 审阅 → 采纳留存快照。
 *
 * 用法：node scripts/novel-ui-test.mjs [baseUrl]
 */
import { spawn } from "node:child_process";
import puppeteer from "puppeteer-core";

const PORT = 5198;
const BASE = process.argv[2] ?? `http://127.0.0.1:${PORT}`;
const CHROME =
  process.env.CHROME_PATH ?? "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

let failures = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const MOCK_BOOK = {
  id: "book_e2e_1",
  title: "苍穹回响",
  genre: "都市科幻",
  summary: "工程师发现异常自检协议。",
  targetWords: 120000,
  updatedAt: 1700000000,
  chapters: [
    {
      id: "ch_e2e_1",
      title: "第 1 章 零点异常日志",
      outline: "深夜捕获未知信号",
      content: "夜雨刚停，林澈收起全息终端。",
      words: 15,
      updatedAt: 1700000000,
      volume: "第一卷",
      status: "draft",
      pov: "林澈",
      summary: "",
      sceneBeats: ["终端告警"],
      revisions: [],
    },
    {
      id: "ch_e2e_2",
      title: "第 2 章 镜像觉醒",
      outline: "追踪异常频段来源",
      content: "凌晨三点，地下机房的指示灯逐一熄灭。",
      words: 19,
      updatedAt: 1700000100,
      volume: "第一卷",
      status: "draft",
      pov: "林澈",
      summary: "",
      sceneBeats: ["机房断电"],
      revisions: [],
    },
  ],
  worldRules: [
    {
      id: "wr_1",
      category: "规则",
      title: "天枢审计律",
      content: "未署名协议自动上报。",
      canonStatus: "confirmed",
      confidence: "fact",
      version: 1,
    },
  ],
  characterStates: [
    {
      id: "cs_1",
      name: "林澈",
      role: "主角",
      desire: "查明真相",
      fear: "系统失控",
      belief: "日志不会撒谎",
      secret: "离线权重",
      currentState: "警觉",
      knowledgeBoundary: "未知唤醒信标",
      relationships: "与陆沉合作",
      canonStatus: "confirmed",
      confidence: "fact",
      version: 1,
      stateTimeline: [],
    },
  ],
  foreshadows: [],
  timeline: [],
  styleMemory: ["少用抽象心理词"],
  ignoredCriticKeys: [],
};

let serverProc = null;
if (!process.argv[2]) {
  serverProc = spawn("pnpm", ["exec", "vite", "preview", "--port", String(PORT), "--host", "127.0.0.1"], {
    shell: true,
    stdio: "ignore",
  });
  for (let i = 0; i < 30; i++) {
    try {
      const r = await fetch(`${BASE}/`);
      if (r.ok) break;
    } catch {
      // wait for vite preview
    }
    await sleep(300);
  }
}

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: "new",
  args: ["--no-sandbox", "--window-size=1440,900"],
});

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String(e)));

  await page.setRequestInterception(true);
  page.on("request", (req) => {
    const url = req.url();
    if (url.includes("/api/saios/rpc/")) {
      if (url.includes("saios_novel_list")) {
        return req.respond({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, data: { books: [MOCK_BOOK] } }),
        });
      }
      if (url.includes("saios_novel_ai_assist")) {
        return req.respond({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ok: true,
            data: {
              generated: "窗外霓虹在积水中碎成一片冷蓝。",
              model: "mock-model",
              latencyMs: 42,
              totalTokens: 128,
              usedContextSources: ["世界规则：天枢审计律"],
            },
          }),
        });
      }
      if (url.includes("saios_novel_save")) {
        return req.respond({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, data: { books: [MOCK_BOOK] } }),
        });
      }
      return req.respond({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ ok: false, error: "mocked non-novel rpc" }),
      });
    }
    return req.continue();
  });

  await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  try {
    await page.waitForFunction(() => document.body.innerText.includes("小说创作"), {
      timeout: 15000,
    });
  } catch (err) {
    const snap = await page.evaluate(() => document.body.innerText.slice(0, 300));
    console.error("Home page text snapshot:", JSON.stringify(snap), "errors:", pageErrors);
    throw err;
  }
  await page.evaluate(() => {
    const el = [...document.querySelectorAll("button, a, [role='button']")].find((n) =>
      n.textContent?.includes("小说创作"),
    );
    el?.click();
  });
  await page.waitForFunction(() => document.body.innerText.includes("写作工作台"), {
    timeout: 15000,
  });

  const hasBook = await page.evaluate(() => document.body.innerText.includes("第 1 章 零点异常日志"));
  check("加载小说工作室与默认章节", hasBook);

  // Tiptap 编辑器输入并检查字数更新
  await page.click(".ProseMirror");
  await page.keyboard.type("新增测试句。");
  await sleep(300);
  const wordsUpdated = await page.evaluate(() => document.body.innerText.includes("未保存更改"));
  check("Tiptap 编辑触发脏状态与字数同步", wordsUpdated);

  // Ctrl+K 打开命令面板并 Esc 关闭
  await page.keyboard.down("Control");
  await page.keyboard.press("KeyK");
  await page.keyboard.up("Control");
  await sleep(200);
  const cmdOpen = await page.evaluate(() =>
    document.body.innerText.includes("多角色认知模拟推演"),
  );
  check("Ctrl+K 呼出全局命令面板", cmdOpen);
  await page.keyboard.press("Escape");
  await sleep(150);

  // 点击智能续写 → 弹出 Diff 对比 → 采纳并留存快照
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("智能续写"),
    );
    btn?.click();
  });
  await page.waitForFunction(() => document.body.innerText.includes("Diff 对比"), {
    timeout: 5000,
  });
  check("AI 续写弹出 Diff 对比审阅", true);

  await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("采纳并留存版本快照"),
    );
    btn?.click();
  });
  await sleep(200);
  const hasSnapshot = await page.evaluate(() =>
    document.body.innerText.includes("历史版本 (1)"),
  );
  check("采纳提案后生成版本快照", hasSnapshot);

  // 拖拽章节排序：将第 1 章拖至第 2 章下方
  const handles = await page.$$('[title="拖动调整章节顺序"]');
  if (handles.length >= 2) {
    const box1 = await handles[0].boundingBox();
    const box2 = await handles[1].boundingBox();
    if (box1 && box2) {
      const startX = box1.x + box1.width / 2;
      const startY = box1.y + box1.height / 2;
      const endX = box2.x + box2.width / 2;
      const endY = box2.y + box2.height / 2 + 16;
      await page.mouse.move(startX, startY);
      await page.mouse.down();
      await page.mouse.move(startX, startY + 8, { steps: 4 });
      await page.mouse.move(endX, endY, { steps: 10 });
      await sleep(100);
      await page.mouse.up();
      await sleep(250);
    }
  }
  const reorderedOk = await page.evaluate(() => {
    const text = document.body.innerText;
    const idx1 = text.indexOf("第 1 章 零点异常日志");
    const idx2 = text.indexOf("第 2 章 镜像觉醒");
    return idx1 !== -1 && idx2 !== -1 && idx2 < idx1;
  });
  check("章节拖拽排序更新顺序", reorderedOk);

  // 切换至故事规划 & 故事资产（关系网络图）
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("故事规划"),
    );
    btn?.click();
  });
  await sleep(200);
  check(
    "切换至故事规划视图",
    await page.evaluate(() => document.body.innerText.includes("DOME 动态大纲规划器")),
  );

  await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("故事资产"),
    );
    btn?.click();
  });
  await sleep(200);
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("关系网络图"),
    );
    btn?.click();
  });
  await sleep(300);
  check(
    "切换至故事资产与关系网络图",
    await page.evaluate(() => Boolean(document.querySelector(".react-flow"))),
  );

  // 切换至小说页内原生工作流编排
  const wfBtnFound = await page.evaluate(() => {
    const btn = [...document.querySelectorAll(".saios-novel-tab")].find((b) =>
      b.textContent?.includes("章节工作流"),
    );
    btn?.click();
    return Boolean(btn);
  });
  await sleep(300);
  const wfOk = await page.evaluate(
    () =>
      document.body.innerText.includes("小说原生工作流编排") &&
      Boolean(document.querySelector(".react-flow")),
  );
  const wfDebug = await page.evaluate(() => document.body.innerText.slice(0, 220).replace(/\s+/g, " "));
  check(
    "切换至页内原生工作流编排画布",
    wfOk,
    wfOk ? "" : `wfBtnFound=${wfBtnFound}; text=${wfDebug}`,
  );

  // 打开跨设备同步与多人协作面板并切换至 Yjs + Hocuspocus 权限页签
  const syncBtnFound = await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("协同与同步"),
    );
    btn?.click();
    return Boolean(btn);
  });
  await sleep(200);
  const syncTabOk = await page.evaluate(() =>
    document.body.innerText.includes("远端同步服务地址"),
  );
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("多人协作（Yjs + Hocuspocus）"),
    );
    btn?.click();
  });
  await sleep(200);
  const collabTabOk = await page.evaluate(() =>
    document.body.innerText.includes("当前会话角色权限（RBAC）"),
  );
  check(
    "打开协同与同步面板（云端同步 + Yjs/Hocuspocus 权限）",
    syncTabOk && collabTabOk,
    syncTabOk && collabTabOk ? "" : `syncBtnFound=${syncBtnFound}, syncTabOk=${syncTabOk}, collabTabOk=${collabTabOk}`,
  );
  await page.evaluate(() => {
    const btn = document.querySelector('[aria-label="关闭"]');
    if (btn instanceof HTMLElement) btn.click();
  });
  await sleep(150);

  check("全程零未捕获页面异常", pageErrors.length === 0, pageErrors.join("; "));
} finally {
  await browser.close();
  if (serverProc) serverProc.kill();
}

process.exit(failures === 0 ? 0 : 1);
