/**
 * 蛙蛙写作融入六项功能 —— 桌面真机验收（tauri dev + WebView2 CDP + 确定性假上游）。
 *
 * 覆盖：
 *   A0 模型服务配置为确定性假上游（真实 Rust 链路，只有模型输出固定）
 *   A1 小说页渲染
 *   A2 作者高频词库：添加 → 徽标出现 → 删除
 *   A3 作者长期记忆：添加 → 「作者确认」标记 → 删除
 *   A4 一键开篇：选灵感卡 → 生成开篇并建书 → 书名出现在选择器
 *   A5 章节一键视频化：注入分镜交接上下文 → 视频页自动入轨 2 个镜头
 *   A6 在线工作流广场：在线 Tab 拉取 yuncai.site 真实列表（空态或卡片）
 *   A7 关窗保护：制造未保存修改 → 触发 close-requested → 捕获「保存先于批准关闭」的 RPC 序列
 *
 * 用法：node scripts/wawa-desktop-acceptance.mjs   （--keep 保留现场）
 * 结束自动清理进程树；断言失败退出码 1。
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

/**
 * 极简 CDP 客户端：WebView2 的页面级 WS 不实现 Target.getBrowserContexts，
 * 新版 puppeteer.connect 会因此报 "Protocol error"，这里直接用 Node 24 全局 WebSocket。
 */
function cdpConnect(url) {
  const ws = new WebSocket(url);
  let seq = 0;
  const pending = new Map();
  const ready = new Promise((resolve, reject) => {
    ws.addEventListener("open", () => resolve());
    ws.addEventListener("error", (e) => reject(new Error(`CDP WS error: ${e?.message ?? e}`)));
  });
  ws.addEventListener("message", (event) => {
    let msg;
    try {
      msg = JSON.parse(String(event.data));
    } catch {
      return;
    }
    if (typeof msg.id !== "number") return;
    const slot = pending.get(msg.id);
    if (!slot) return;
    pending.delete(msg.id);
    if (msg.error) slot.reject(new Error(`${msg.error.message ?? "cdp error"} (${msg.error.code ?? "?"})`));
    else slot.resolve(msg.result);
  });
  return {
    ready,
    send(method, params = {}) {
      return new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });
    },
    close() {
      try {
        ws.close();
      } catch {
        /* 已断开 */
      }
    },
  };
}

const OUT = path.resolve(".tmp/wawa-desktop");
const DATA_DIR = path.resolve("../../.tmp/wawa-acceptance-data");
const BEACONS = path.join(OUT, "beacons.log");
mkdirSync(OUT, { recursive: true });
mkdirSync(DATA_DIR, { recursive: true });

const results = [];
function record(id, ok, detail = "") {
  results.push({ id, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${id}${detail ? `  — ${detail}` : ""}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
    await sleep(600);
  }
  return false;
}

let cdp = null;

async function evaluate(fn, ...args) {
  const expression = `(${fn.toString()})(${args.map((a) => JSON.stringify(a)).join(",")})`;
  const result = await cdp.send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? "evaluate failed");
  }
  return result.result?.value;
}

async function clickText(text) {
  return evaluate((t) => {
    const els = Array.from(document.querySelectorAll("button, label, span"));
    const el = els.find((x) => (x.innerText ?? "").trim().includes(t));
    if (!el) return false;
    el.click();
    return true;
  }, text);
}

/** 按钮文案精确等于 text 才点（避免「添加」命中「添加偏好」）。 */
async function clickExact(text) {
  return evaluate((t) => {
    const el = Array.from(document.querySelectorAll("button")).find((x) => (x.innerText ?? "").trim() === t);
    if (!el) return false;
    el.click();
    return true;
  }, text);
}

async function typeByPlaceholder(ph, value) {
  return evaluate((needle, v) => {
    const inputs = Array.from(document.querySelectorAll("input, textarea"));
    const el = inputs.find((x) => (x.placeholder ?? "").includes(needle));
    if (!el) return false;
    const proto = el.tagName === "TEXTAREA" ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }, ph, value);
}

const bodyHas = (text) => evaluate((t) => document.body.innerText.includes(t), text);

async function waitBodyHas(text, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await bodyHas(text).catch(() => false)) return true;
    await sleep(500);
  }
  return false;
}

async function main() {
  killByName("saios_server.exe");
  killByName("yuncai-studio.exe");

  // A0 确定性上游
  const upstreamUp = await waitHttp("http://127.0.0.1:8787/healthz", 1200).catch(() => false);
  if (!upstreamUp) {
    spawnKeep("fake-upstream", process.execPath, ["scripts/wawa-fake-upstream.mjs", "--beacon-file", BEACONS]);
    await waitHttp("http://127.0.0.1:8787/healthz", 10000);
  }

  // 桌面调试壳
  spawnKeep("tauri-dev", "npx", ["tauri", "dev"], {
    YZ_DATA_DIR: DATA_DIR,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=9223",
  }, true);

  const cdpUp = await waitHttp("http://127.0.0.1:9223/json/version", 420000);
  if (!cdpUp) {
    record("A0 桌面壳 CDP 就绪", false, "420s 内 9223 未就绪");
    throw new Error("CDP 未就绪");
  }

  let pageTarget = null;
  const listStarted = Date.now();
  while (Date.now() - listStarted < 40000) {
    const targets = await (await fetch("http://127.0.0.1:9223/json/list")).json().catch(() => []);
    pageTarget = targets.find((entry) => entry.type === "page" && (entry.url.includes("localhost") || (entry.title ?? "").includes("云章")));
    if (pageTarget) break;
    await sleep(600);
  }
  if (!pageTarget) throw new Error("未找到云章页面目标");
  cdp = cdpConnect(pageTarget.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send("Runtime.enable");

  // 关键：CDP 目标出现时页面可能还在 about:blank（导航中），
  // 必须等真实文档加载且 React 挂载后再读数，否则 __TAURI_INTERNALS__ 不存在。
  let pageReady = false;
  const readyDeadline = Date.now() + 120000;
  while (Date.now() < readyDeadline) {
    const state = await evaluate(() => ({
      href: location.href,
      ready: document.readyState,
      bodyLen: document.body?.innerText?.length ?? 0,
      hasInternals: Boolean(window.__TAURI_INTERNALS__),
    })).catch(() => null);
    if (state && state.href.includes("localhost") && state.ready === "complete" && state.bodyLen > 0 && state.hasInternals) {
      pageReady = true;
      break;
    }
    await sleep(800);
  }
  record("A0 桌面壳启动且 CDP 连接（真实文档加载完成）", pageReady, pageReady ? "" : "120s 内未完成文档加载");

  // 模型服务 → 假上游
  try {
    await evaluate(() =>
      window.__TAURI_INTERNALS__.invoke("save_model_provider", {
        id: null,
        name: "验收假模型",
        baseUrl: "http://127.0.0.1:8787/v1",
        model: "fake-chat",
        kind: "chat",
        provider: "",
        key: "fake-key",
        makeDefault: true,
        modelTts: null,
      }),
    );
    record("A0 模型服务已指向确定性假上游", true);
  } catch (e) {
    record("A0 模型服务已指向确定性假上游", false, String(e).slice(0, 120));
  }

  // A1 小说页
  await evaluate(() => window.dispatchEvent(new CustomEvent("saios:navigate", { detail: "novel" })));
  const novelReady = await waitBodyHas("开新书", 40000);
  record("A1 小说创作页渲染", novelReady);

  // 打开 工具与导出 → 创作偏好与模型路由
  await clickText("工具与导出");
  await sleep(400);
  await clickText("创作偏好与模型路由");
  const prefsReady = await waitBodyHas("作者高频词库", 15000);
  record("A2a 创作偏好面板打开（文风/词库/记忆三区）", prefsReady);

  // A2 高频词库
  const word = "验收词·霞光";
  await typeByPlaceholder("常用词", word);
  await clickExact("添加");
  const wordAdded = await waitBodyHas(word, 10000);
  record("A2b 高频词库添加成功（落 SQLite 并即时刷新）", wordAdded);
  if (wordAdded) {
    await evaluate((w) => {
      const badge = Array.from(document.querySelectorAll(".saios-novel-badge")).find((b) => (b.innerText ?? "").includes(w));
      badge?.querySelector("button")?.click();
    }, word);
    const wordGone = await evaluate(async (w) => {
      for (let i = 0; i < 20; i += 1) {
        await new Promise((r) => setTimeout(r, 300));
        if (!document.body.innerText.includes(w)) return true;
      }
      return !document.body.innerText.includes(w);
    }, word);
    record("A2c 高频词库删除成功", wordGone);
  } else {
    record("A2c 高频词库删除成功", false, "未添加成功，跳过");
  }

  // A3 长期记忆
  const memKey = "验收记忆";
  const memVal = "主角姓沈";
  await typeByPlaceholder("记忆标题", memKey);
  await typeByPlaceholder("具体内容", memVal);
  await clickText("记下");
  const memAdded = await waitBodyHas(memVal, 10000);
  const memConfirmed = memAdded && (await bodyHas("作者确认"));
  record("A3a 长期记忆添加成功并标记「作者确认」", memConfirmed);
  if (memAdded) {
    await evaluate((v) => {
      const row = Array.from(document.querySelectorAll("div")).find((d) => (d.innerText ?? "").includes(v) && d.querySelector("button"));
      row?.querySelector("button")?.click();
    }, memVal);
    const memGone = await evaluate(async (v) => {
      for (let i = 0; i < 20; i += 1) {
        await new Promise((r) => setTimeout(r, 300));
        if (!document.body.innerText.includes(v)) return true;
      }
      return !document.body.innerText.includes(v);
    }, memVal);
    record("A3b 长期记忆删除成功", memGone);
  } else {
    record("A3b 长期记忆删除成功", false, "未添加成功，跳过");
  }

  // A4 一键开篇
  const newBookOpened = await clickExact("开新书");
  await sleep(800);
  const panelState = await evaluate(() => ({
    hasPanel: document.body.innerText.includes("创建新小说项目"),
    hasInspirationTitle: document.body.innerText.includes("一键开篇 · 灵感卡"),
    cardTexts: Array.from(document.querySelectorAll("button"))
      .map((b) => (b.innerText ?? "").trim())
      .filter((t) => t.includes("都市幻想") || t.includes("倒计时"))
      .slice(0, 4),
  }));
  const cardClicked = await evaluate(() => {
    const card = Array.from(document.querySelectorAll("button")).find(
      (b) => (b.innerText ?? "").includes("都市幻想") && (b.innerText ?? "").includes("倒计时"),
    );
    if (!card) return false;
    card.click();
    return true;
  });
  await sleep(500);
  const genClicked = await clickText("生成开篇并建书");
  let openingDone = false;
  let openingError = "";
  const openDeadline = Date.now() + 60000;
  while (Date.now() < openDeadline) {
    const state = await evaluate(() => ({
      hasTitle: document.body.innerText.includes("验收之书"),
      hasBody: document.body.innerText.includes("雨点砸在铁皮棚顶上"),
      errorText: Array.from(document.querySelectorAll(".saios-subcard"))
        .map((el) => el.innerText)
        .find((t) => t.includes("⚠") || t.includes("失败") || t.includes("错误")) ?? "",
    })).catch(() => ({ hasTitle: false, hasBody: false, errorText: "" }));
    openingError = state.errorText || openingError;
    if (state.hasTitle) {
      openingDone = state.hasBody || (await waitBodyHas("雨点砸在铁皮棚顶上", 5000));
      break;
    }
    if (state.errorText) break;
    await sleep(1000);
  }
  record(
    "A4 一键开篇建书成功（书名+第一章正文进入编辑器）",
    cardClicked && genClicked && openingDone,
    openingError
      ? `panel=${openingError.slice(0, 100)}`
      : `newBook=${newBookOpened} panel=${JSON.stringify(panelState)} card=${cardClicked} gen=${genClicked}`,
  );

  // A5 章节一键视频化（分镜交接 → 自动入轨）
  await evaluate(() => {
    sessionStorage.setItem(
      "saios:ctx:video",
      JSON.stringify({
        title: "验收交接工程",
        scenes: [
          {
            sceneNo: 1,
            location: "天台",
            timeOfDay: "夜",
            characters: ["沈青"],
            action: "沈青握紧录像带转身",
            dialogue: [{ speaker: "沈青", line: "这不是明天的日期吗", emotion: "警觉" }],
            cameraShot: "中景",
            durationSecs: 4,
            imagePrompt: "雨夜天台，霓虹反光，女子持录像带",
          },
          {
            sceneNo: 2,
            location: "旧城街口",
            timeOfDay: "清晨",
            action: "修表匠远远注视",
            narration: "巷口的风把招牌吹得作响",
            videoPrompt: "镜头缓慢拉远",
            durationSecs: 3,
          },
        ],
        scriptText: "# 验收分镜\n1. 天台对峙\n2. 街口注视",
      }),
    );
    window.dispatchEvent(new CustomEvent("saios:navigate", { detail: "video" }));
  });
  const handoffMsg = await waitBodyHas("已自动入轨", 40000);
  const shotCount = await evaluate(() => document.querySelectorAll('[id^="video-shot-"]').length);
  record("A5 分镜交接自动入轨（状态提示 + 镜头数=2）", handoffMsg && shotCount === 2, `shots=${shotCount}`);

  // A6 在线工作流广场
  await evaluate(() => window.dispatchEvent(new CustomEvent("saios:navigate", { detail: "agents" })));
  await waitBodyHas("智能体与 DSH 技能广场", 30000);
  await clickText("在线广场");
  let onlineOk = false;
  let onlineDetail = "";
  const onlineDeadline = Date.now() + 40000;
  while (Date.now() < onlineDeadline) {
    const state = await evaluate(() => {
      const text = document.body.innerText;
      const err = text.includes("⚠") && text.includes("广场暂不可达");
      const empty = text.includes("广场暂无已上架技能");
      const cards = document.querySelectorAll(".saios-grid-4 .saios-panel").length;
      return { err, empty, cards };
    }).catch(() => ({ err: false, empty: false, cards: 0 }));
    if (state.err) {
      onlineOk = false;
      onlineDetail = "列表请求失败（广场暂不可达）";
      break;
    }
    if (state.empty || state.cards > 0) {
      onlineOk = true;
      onlineDetail = state.cards > 0 ? `已上架 ${state.cards} 个技能` : "空态正常（列表接口 200）";
      break;
    }
    await sleep(800);
  }
  record("A6 在线广场从 yuncai.site 拉取真实列表", onlineOk, onlineDetail);

  // A7 关窗保护（最后一步：通过后窗口关闭，无法再求值）
  await evaluate(() => window.dispatchEvent(new CustomEvent("saios:navigate", { detail: "novel" })));
  await waitBodyHas("开新书", 30000);
  await clickText("工具与导出");
  await sleep(400);
  await clickText("创作偏好与模型路由");
  await waitBodyHas("新增一条个人文风要求", 15000);
  const dirtyMark = "关窗验收：先保存再放行";
  await typeByPlaceholder("新增一条个人文风要求", dirtyMark);
  await clickText("添加偏好");
  await sleep(1200);
  const dirtyState = await evaluate(() => document.body.innerText.includes("未保存") || document.body.innerText.includes("草稿待保存"));

  // 尽力而为：页面侧打信道补丁记录 invoke 序列（internals 可能被冻结，冻结则依赖 db 证据）
  await evaluate(() => {
    try {
      const orig = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = (cmd, args) => {
        fetch("http://127.0.0.1:8787/__beacon", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ kind: "invoke", cmd, at: Date.now() }),
        }).catch(() => {});
        return orig(cmd, args);
      };
    } catch {
      /* 冻结则跳过 */
    }
  });
  // 真实链路：调用窗口关闭命令 → Rust CloseRequested 拦截并 prevent_close → emit studio:close-requested
  // → useCloseRequested 先保存（saios_novel_save）→ saios_window_approve_close → 再次 close 放行。
  await evaluate(() =>
    window.__TAURI_INTERNALS__.invoke("plugin:window|close", { label: "main" }).catch(() => null),
  );

  // 等待窗口关闭（最多 20s）：页面目标从 /json/list 消失即视为窗口已关
  let closed = false;
  const closeDeadline = Date.now() + 20000;
  while (Date.now() < closeDeadline) {
    const targets = await fetch("http://127.0.0.1:9223/json/list")
      .then((r) => r.json())
      .catch(() => []);
    const stillThere = Array.isArray(targets) && targets.some((t) => t.type === "page" && (t.url ?? "").includes("localhost"));
    if (!stillThere) {
      closed = true;
      break;
    }
    await sleep(800);
  }
  let beaconLines = [];
  if (existsSync(BEACONS)) {
    beaconLines = readFileSync(BEACONS, "utf8").trim().split("\n").filter(Boolean).map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return { kind: "raw", line };
      }
    });
  }
  const invokeNames = beaconLines.filter((b) => b.kind === "invoke").map((b) => b.cmd);
  const saveIdx = invokeNames.indexOf("saios_novel_save");
  const approveIdx = invokeNames.indexOf("saios_window_approve_close");
  // 硬证据：窗口关闭流程把未保存偏好写进了 novels.db
  const dbSaved = await checkNovelDbSave(dirtyMark).catch(() => false);
  record(
    "A7 关窗保护：未保存修改在关窗前自动落库，随后窗口关闭",
    dirtyState && closed && dbSaved,
    `dirty=${dirtyState} closed=${closed} db=${dbSaved} save@${saveIdx} approve@${approveIdx}`,
  );

  cdp?.close();
}

/** 直接读验收数据目录的 novels.db，确认脏偏好已持久化。 */
async function checkNovelDbSave(mark) {
  const { execFileSync: exec } = await import("node:child_process");
  const dbPath = path.join(DATA_DIR, "saios", "novels.db");
  if (!existsSync(dbPath)) return false;
  const py = [
    "import sqlite3, sys",
    `con = sqlite3.connect(r"${dbPath.replaceAll("\\", "\\\\")}")`,
    "hit = False",
    "for (tbl,) in con.execute(\"select name from sqlite_master where type='table'\").fetchall():",
    "    try:",
    "        rows = con.execute(f'select * from \"{tbl}\"').fetchall()",
    "    except Exception:",
    "        continue",
    "    for row in rows:",
    "        for cell in row:",
    "            if cell is not None and sys.argv[1] in str(cell):",
    "                hit = True",
    "print('HIT' if hit else 'MISS')",
  ].join("\n");
  const out = exec("python", ["-I", "-c", py, mark], { encoding: "utf8", timeout: 30000 });
  return out.trim().endsWith("HIT");
}

try {
  await main();
} catch (error) {
  console.error(String(error?.message ?? error).slice(0, 400));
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
  console.log(`\n════ 蛙蛙功能桌面验收汇总 ════\n通过 ${results.filter((item) => item.ok).length}/${results.length}，失败 ${failed.length}`);
  process.exit(failed.length > 0 ? 1 : 0);
}
