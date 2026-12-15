// 全链路回归：逐个模块渲染 + 关键交互，收集错误与预期文案。
// 用法：node scripts/regression.mjs [baseUrl] [--node-only]
//   --node-only（旧名 --lapian-chain-only 仍可用）：只跑 node 侧确定性断言
//   （拉片真实链 + 日志事件模型），不拉浏览器 —— 适合没有 vite preview 在跑的时候。
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

// 回归专用 resolve 钩子：把生产源码的 "./api"/"../api" 重定向到脚本本地 mock
// （t16/t18 固化 + 五路径断言跑在真实源码上，不触网、不起 Tauri）。
register("./regression-hooks.mjs", import.meta.url);
// 服务在方法里才引用 window：先备好 localStorage / confirm（与 t16 临时脚本一致）。
globalThis.window = {
  localStorage: { getItem: () => null, setItem: () => {} },
  confirm: () => globalThis.__mockApi.confirmAnswer,
};

const argvRest = process.argv.slice(2);
const NODE_ONLY = argvRest.includes("--node-only") || argvRest.includes("--lapian-chain-only");
const BASE = argvRest.find((arg) => !arg.startsWith("--")) || "http://127.0.0.1:5199";
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

const checks = [];
function check(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}
/** 环境限制跳过（如沙箱禁 piped-stdio spawn）：如实记 SKIP，不算通过也不算失败。 */
function skip(name, detail = "") {
  checks.push({ name, ok: null, skipped: true, detail });
  console.log(`SKIP  ${name}${detail ? ` — ${detail}` : ""}`);
}
const isFailed = (item) => item.ok === false;

// ---------------------------------------------------------------------------
// 拉片真实链（造片 + 造 SRT）：把「分析 → 台词落镜 → 帧图与台词同镜」这条链锁住。
//
// 与 Rust 侧 ignored 测试（lapian_analyze.rs，锁 ffmpeg 切镜取帧）分工：
// 这里用 ffmpeg **造一条 6 秒三段片**（分段边界是我们给 ffmpeg 的已知条件），抓**真实帧**，
// 写一份**造 SRT**（含跨切点与越界字幕），然后调用**真实前端源码**
// `src/lib/lapian/import.ts` 的 parseSrt/applySrt 做落位 —— 断言跑在生产代码上，
// 不是测试里重写的另一套规则。浏览器侧再用同一份落位结果断言「同卡可见」。
// ---------------------------------------------------------------------------

/** 与 Rust 侧 ffmpeg_path 同口径：YC_FFMPEG → PATH → WinGet 安装位置。 */
function resolveFfmpeg() {
  const custom = process.env.YC_FFMPEG;
  if (custom && existsSync(custom)) return custom;
  for (const dir of (process.env.PATH || "").split(";")) {
    if (!dir) continue;
    const candidate = join(dir, "ffmpeg.exe");
    if (existsSync(candidate)) return candidate;
  }
  const local = process.env.LOCALAPPDATA;
  if (local) {
    const packages = join(local, "Microsoft", "WinGet", "Packages");
    try {
      for (const entry of readdirSync(packages)) {
        if (!entry.includes("FFmpeg")) continue;
        for (const candidate of [
          join(packages, entry, "bin", "ffmpeg.exe"),
          join(packages, entry, "ffmpeg-8.0.1-full_build", "bin", "ffmpeg.exe"),
        ]) {
          if (existsSync(candidate)) return candidate;
        }
      }
    } catch {
      // 没有 WinGet 目录就算了
    }
  }
  return null;
}

function ffmpegRun(ffmpeg, args) {
  return spawnSync(ffmpeg, args, { encoding: "utf8" });
}

/** 从 `ffmpeg -i` 的 stderr 读时长（秒）；读不出返回 null。 */
function probeDuration(ffmpeg, video) {
  const result = ffmpegRun(ffmpeg, ["-hide_banner", "-i", video]);
  const match = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(result.stderr || "");
  if (!match) return null;
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

/** 造 SRT：3 条落在三个镜里，1 条跨切点（中点在第二镜、起点在第一镜），1 条越界被丢弃。 */
function regressionSrt() {
  return [
    "1",
    "00:00:00,200 --> 00:00:01,200",
    "开场旁白：镜头一是测试卡",
    "",
    "2",
    "00:00:01,800 --> 00:00:03,400",
    "跨切点台词：中点 2.6s 在第二镜，起点在第一镜",
    "",
    "3",
    "00:00:04,200 --> 00:00:05,200",
    "收尾旁白：第三镜收束全片",
    "",
    "4",
    "00:00:05,900 --> 00:00:06,600",
    "越界字幕：中点 6.25s 超过片尾，应被丢弃",
    "",
  ].join("\r\n");
}

/** 造片对应的拉片数据（形状与 Rust analyze 产物一致；分段是拼接时给定的已知边界）。 */
function regressionFixture(framesByShot, total = 6) {
  const wait = "待看图复核";
  const windows = [
    [0, 2],
    [2, 4],
    [4, 6],
  ];
  const shots = windows.map(([start, end], index) => ({
    id: index + 1,
    sceneId: 1,
    in: start,
    out: end,
    durationAuto: true,
    size: wait,
    angle: wait,
    movement: wait,
    movementAuto: "未测量",
    lines: [],
    narrative: wait,
    cut: index === 0 ? "开场" : "自动切镜（场景变化检测）",
    analysis: {
      镜头语言: wait,
      构图分析: wait,
      剪辑分析: wait,
      台词分析: wait,
      声画关系: wait,
      叙事分析: wait,
    },
    extra: {
      构图: { v: wait, reviewed: false },
      焦段感: { v: wait, reviewed: false },
      调度: { v: wait, reviewed: false },
      光和色: { v: wait, reviewed: false },
      声音: { v: wait, reviewed: false },
      剪辑点: { v: "自动切镜（场景变化检测）", reviewed: false, auto: "场景变化检测" },
    },
    measure: `入点 00:00:${String(start).padStart(2, "0")}:00；回归造片分段（ffmpeg 拼接的已知边界）；帧图为真实截帧。`,
    thumbs: framesByShot[index + 1] ?? [],
    characters: [],
  }));
  return {
    meta: {
      title: "regression-lapian-clip.mp4",
      fps: 30,
      totalDuration: total,
      featureDuration: total,
      subtitleSource: "—",
      reviewedCount: 0,
      note: "回归造片数据：分段是 ffmpeg 拼接时给定的已知边界，帧图是本机 ffmpeg 的真实截帧；切镜取帧本身由 cargo ignored 测试锁。",
    },
    scenes: [
      {
        id: 1,
        title: "未分场（造片）",
        start: 0,
        end: total,
        notInFilm: false,
        tags: "—",
        summary: "回归造片的单场。",
        valueChange: "—",
        turningPoint: "—",
        goal: "—",
        obstacle: "—",
        beats: [],
        strategy: "—",
        role: "—",
      },
    ],
    shots,
    tracks: { voice: [], music: [], sfx: [] },
    fullAnalysis: {
      结构: "待填写",
      节奏: "待填写",
      视听风格: "待填写",
      母题: "待填写",
      叙述方式: "待填写",
      可借鉴: "待填写",
      可改进: "待填写",
    },
    characters: [],
  };
}

async function runLapianChain() {
  const result = { ok: false, cue2: "跨切点台词：中点 2.6s 在第二镜，起点在第一镜", browserFixture: null, summary: "" };
  // 沙箱边界探测：DSH 沙箱禁止 piped-stdio 子进程 spawn（status=null EPERM）。
  // ffmpeg 造片/取帧依赖 spawnSync 管道读 stderr，禁了就如实 SKIP，不伪造通过。
  // 纯 parseSrt/applySrt 链不依赖 ffmpeg，由五路径③的 node 断言覆盖。
  const probe = spawnSync(process.execPath, ["-e", "0"], { encoding: "utf8" });
  if (probe.status === null && probe.error && probe.error.code === "EPERM") {
    skip("拉片真实链：ffmpeg 造片/取帧（沙箱禁 piped-stdio spawn）", "spawnSync EPERM；需在普通终端复跑");
    skip("拉片真实链：造片成功（6s 三段拼接）", "同上，环境限制");
    skip("拉片真实链：帧图真实落盘（每镜 3 张）", "同上，环境限制");
    skip("拉片真实链：有台词的镜同时挂着真实帧图", "同上，环境限制");
    return result;
  }
  const ffmpeg = resolveFfmpeg();
  if (!ffmpeg) {
    check("拉片真实链：ffmpeg 可用", false, "没找到 ffmpeg（YC_FFMPEG / PATH / WinGet 都没有），造片链断言无法执行");
    return result;
  }
  check("拉片真实链：ffmpeg 可用", true, ffmpeg);
  const dir = join(tmpdir(), `yc-regression-lapian-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  try {
    // ① 造片：testsrc / 红底 / 蓝底 各 2s 拼接 —— 分段边界（2s、4s）是我们给 ffmpeg 的已知条件
    const clip = join(dir, "clip.mp4");
    const made = ffmpegRun(ffmpeg, [
      "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "testsrc=size=320x180:rate=30:duration=2",
      "-f", "lavfi", "-i", "color=c=red:size=320x180:rate=30:duration=2",
      "-f", "lavfi", "-i", "color=c=blue:size=320x180:rate=30:duration=2",
      "-filter_complex", "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]",
      "-map", "[v]", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-y", clip,
    ]);
    const clipDuration = made.status === 0 ? probeDuration(ffmpeg, clip) : null;
    const madeOk = made.status === 0 && existsSync(clip) && clipDuration !== null && Math.abs(clipDuration - 6) < 0.15;
    check(
      "拉片真实链：造片成功（6s 三段拼接）",
      madeOk,
      madeOk
        ? `duration=${clipDuration}s`
        : `status=${made.status} error=${String(made.error ?? "").slice(0, 120)} stderr=${(made.stderr || "").slice(-160)}`,
    );

    // ② 每镜抓 3 张真实帧（与生产 analyze 相同的首/中/尾比例），断言真的落了盘
    const ratios = [1 / 6, 3 / 6, 5 / 6];
    const windows = [
      [0, 2],
      [2, 4],
      [4, 6],
    ];
    const framesByShot = {};
    let grabbed = 0;
    let wanted = 0;
    windows.forEach(([start, end], index) => {
      framesByShot[index + 1] = [];
      for (let slot = 0; slot < 3; slot++) {
        wanted++;
        const at = start + (end - start) * ratios[slot];
        const target = join(dir, `shot-00${index + 1}-${slot + 1}.jpg`);
        const grabbedResult = ffmpegRun(ffmpeg, [
          "-hide_banner", "-loglevel", "error",
          "-ss", at.toFixed(3), "-i", clip, "-frames:v", "1", "-q:v", "4", "-y", target,
        ]);
        if (grabbedResult.status === 0 && existsSync(target) && statSync(target).size > 0) {
          framesByShot[index + 1].push(target);
          grabbed++;
        }
      }
    });
    check("拉片真实链：帧图真实落盘（每镜 3 张）", grabbed === wanted && grabbed > 0, `${grabbed}/${wanted} 张`);

    // ③ 造 SRT + 调用真实前端源码落位（不是测试里重写的规则）
    const lapianImport = await import(new URL("../src/lib/lapian/import.ts", import.meta.url).href);
    const cues = lapianImport.parseSrt(regressionSrt());
    check("拉片真实链：真实 parseSrt 解析出 4 条字幕", cues.length === 4, `${cues.length} 条`);
    const landed = lapianImport.applySrt(regressionFixture(framesByShot), cues, "回归字幕.srt");
    const linesOf = (index) => (landed.shots[index]?.lines ?? []).join(" / ");
    check(
      "拉片真实链（造片+造SRT）：台词按字幕中点落到对应镜（真实 import.ts）",
      linesOf(0).includes("开场旁白") && linesOf(1).includes("跨切点") && linesOf(2).includes("收尾旁白"),
      `镜1=[${linesOf(0)}] 镜2=[${linesOf(1)}] 镜3=[${linesOf(2)}]`,
    );
    check(
      "拉片真实链：跨切点字幕按中点归属，不按起点（起点在镜1、落位在镜2）",
      !linesOf(0).includes("跨切点") && linesOf(1).includes("跨切点"),
      "",
    );
    check(
      "拉片真实链：越界字幕（中点超过片尾）被丢弃",
      landed.shots.every((shot) => !shot.lines.some((line) => line.includes("越界"))),
      "",
    );
    check("拉片真实链：字幕来源改为外挂字幕", landed.meta.subtitleSource === "外挂字幕 回归字幕.srt", landed.meta.subtitleSource);
    check(
      "拉片真实链：有台词的镜同时挂着真实帧图（同一镜数据里帧图与台词并存）",
      landed.shots
        .filter((shot) => shot.lines.length > 0)
        .every((shot) => shot.thumbs.length === 3 && shot.thumbs.every((thumb) => existsSync(thumb) && statSync(thumb).size > 0)),
      "",
    );

    // ④ 给浏览器侧的同一份落位结果：帧图换成 data URI（真实截帧字节）。
    //    桌面版 thumbs 是本机路径、走 asset:// 加载；浏览器预览没有 asset 协议，
    //    file:// 不给 http 页面加载，所以浏览器断言用同一批帧的字节内联，保证 <img> 真解码。
    result.browserFixture = JSON.parse(JSON.stringify(landed));
    for (const shot of result.browserFixture.shots) {
      shot.thumbs = shot.thumbs.map((thumb) => `data:image/jpeg;base64,${readFileSync(thumb).toString("base64")}`);
    }
    result.ok = true;
    result.summary = `${cues.length} 条字幕 / ${landed.shots.length} 镜 / ${grabbed} 张真实帧图`;
  } catch (error) {
    check("拉片真实链：执行", false, String(error).slice(0, 220));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return result;
}

/** 日志事件模型（node 侧，确定性）：锁级别推导与三组过滤的规则 —— 规则改了这里立刻红。 */
async function runLogsModelChecks() {
  try {
    const model = await import(
      new URL("../src/components/run-logs/logs-events.model.ts", import.meta.url).href
    );
    const line = (seq, time, type, data) => JSON.stringify({ seq, time, type, data });
    const events = model.parseEventLines([
      line(1, "2026-11-13T11:00:00", "run/init", { task_file: "C:/x/task.md" }),
      line(2, "2026-11-13T11:00:05", "round/closed", { round: 1, verdict: "pass", seconds: 6.4 }),
      line(3, "2026-11-13T11:00:10", "round/closed", { round: 2, verdict: "fail" }),
      line(4, "2026-11-13T11:00:15", "round/turn_failed", { round: 2, error: "boom" }),
      line(5, "2026-11-13T11:00:20", "round/closed", { round: 3, verdict: "blocked" }),
      line(6, "2026-11-13T11:00:25", "tool/policy_violation", { tool: "shell" }),
      line(7, "2026-11-13T11:00:30", "run/cancelled", {}),
      line(8, "2026-11-13T11:00:35", "run/outcome", { outcome: "complete" }),
    ]);
    check(
      "日志模型：解析真实形状的事件行（seq/time/type/data）",
      events.length === 8 && events[0].seq === 1 && events[0].type === "run/init" && events[7].data.outcome === "complete",
      `${events.length} 条`,
    );
    const levelOf = (type, verdict) => {
      const hit = events.find((event) => event.type === type && (verdict === undefined || event.data.verdict === verdict));
      return hit ? hit.level : "?";
    };
    check(
      "日志模型：级别推导符合写死的规则表",
      model.eventLevel("round/turn_failed", {}) === "error" &&
        model.eventLevel("tool/policy_violation", {}) === "error" &&
        levelOf("round/closed", "fail") === "error" &&
        levelOf("round/closed", "blocked") === "warn" &&
        levelOf("run/cancelled") === "warn" &&
        levelOf("run/init") === "info" &&
        levelOf("run/outcome") === "info" &&
        levelOf("round/closed", "pass") === "info",
      "turn_failed/policy_violation/verdict fail→错误；blocked/cancelled→警告；其余→信息",
    );
    check(
      "日志模型：关键字过滤对原始行不区分大小写，无匹配就是 0 条",
      model.filterEvents(events, { level: "all", keyword: "TURN_FAILED", range: "all" }).length === 1 &&
        model.filterEvents(events, { level: "all", keyword: "肯定不存在的关键字xyz", range: "all" }).length === 0,
      "",
    );
    check(
      "日志模型：级别过滤只留对应级别（错误 = turn_failed + policy_violation + verdict fail）",
      JSON.stringify(model.filterEvents(events, { level: "error", keyword: "", range: "all" }).map((event) => event.seq)) ===
        JSON.stringify([3, 4, 6]),
      "",
    );
    const nowFixed = new Date();
    const timed = model.parseEventLines([
      line(1, new Date(nowFixed.getTime() - 5 * 60000).toISOString(), "run/checkpoint", {}),
      line(2, new Date(nowFixed.getTime() - 2 * 86400000).toISOString(), "run/checkpoint", {}),
      line(3, "", "run/checkpoint", {}),
    ]);
    check(
      "日志模型：时间过滤（最近 10 分钟/1 小时只含 5 分钟前那条；全部时间档保留全部，无时间行也不丢）",
      model.filterEvents(timed, { level: "all", keyword: "", range: "10m", now: nowFixed }).length === 1 &&
        model.filterEvents(timed, { level: "all", keyword: "", range: "1h", now: nowFixed }).length === 1 &&
        model.filterEvents(timed, { level: "all", keyword: "", range: "all", now: nowFixed }).length === 3,
      "",
    );
    // F5 双端契约：SSE 控制行必须能被识别为「窗口」，且不混进事件列表。
    const control = JSON.stringify({
      seq: 0, time: "", type: "harness/log-window", data: { omitted: 137 },
    });
    const mixed = model.parseEventLines([
      control,
      line(1, "2026-11-13T11:00:00", "run/init", {}),
    ]);
    check(
      "日志模型：parseLogWindow 识别 type=harness/log-window 并如实返回 omitted",
      model.LOG_WINDOW_TYPE === "harness/log-window" &&
        model.parseLogWindow(control) === 137 &&
        model.parseLogWindow(line(1, "", "run/init", {})) === null &&
        model.parseLogWindow("not-json") === null &&
        model.parseLogWindow("") === null,
      "控制行形状用 type 而非 kind",
    );
    check(
      "日志模型：控制行不进事件列表（不抬高 eventsRaw）",
      mixed.length === 1 && mixed[0].type === "run/init" && model.parseEventLine(control) === null,
      "",
    );
  } catch (error) {
    check("日志模型：执行", false, String(error).slice(0, 220));
  }
}

// ---------------------------------------------------------------------------
// 创作台跟踪器回归（t16 + t18 固化，原平台临时目录 t16-tracker-regression 的永久版）
// 断言跑在真实生产源码 studio-job-tracker.service.ts 上（node24 原生 TS 剥离 +
// resolve 钩子 mock ./api，不触网）。temp 清理会丢，故固化进本脚本。
// ---------------------------------------------------------------------------

const SERVICE_URL = new URL("../src/lib/studio-job-tracker.service.ts", import.meta.url).href;
const { resetMock } = await import("./regression-mock-api.mjs");
const mock = globalThis.__mockApi;

const tView = (id, status, extra = {}) => ({ id, prompt: "p", status, message: null, resultPath: null, ...extra });
const tQueryResult = (id, status, extra = {}) => ({ id, found: true, job: tView(id, status, extra), note: null });
const INTERRUPTED = "应用重启，任务被中断：后端没有拿到结果。如仍需要这张图，请重新提交。";

/** 停掉实例的轮询/落盘定时器，避免 node 进程被 setInterval 挂住。 */
async function stopTracker(tracker) {
  mock.confirmAnswer = true;
  tracker.clearTurns();
  await tracker.flushSave();
  mock.confirmAnswer = false;
}

async function runTrackerRegression() {
  try {
    // ── t16 套件（场景 A/B，与临时脚本 test.mjs 逐条对应）─────────────────
    const { studioJobTracker: tracker } = await import(`${SERVICE_URL}?suite=t16`);
    const turnOf = (id) => tracker.getSnapshot().turns.find((t) => t.id === id);
    const sinkCalls = [];
    const sink = (turn, job, path) => {
      sinkCalls.push({ turnId: turn.id, jobId: job.jobId, path });
      return `node-${job.jobId}`;
    };

    // 场景 A：ts 早于 10 分钟的误标 settled 轮次，retry 对账揭示仍在运行
    resetMock();
    const oldTs = Date.now() - 11 * 60_000;
    const docA = {
      version: 1, board: "回归板A",
      turns: [{
        id: "turn-old", ts: oldTs, prompt: "一只猫", ratio: "3:2", longEdge: 1024, count: 1,
        source: null,
        jobs: [{ jobId: "job-1", status: "失败", message: INTERRUPTED, path: null, nodeId: null }],
        settled: true, error: null,
      }],
      base: null,
    };
    mock.readTextImpl = async (p) => (p.includes("回归板A") ? JSON.stringify(docA) : null);
    mock.queryJobsImpl = async (ids) => ids.map((id) => tQueryResult(id, "失败", { message: INTERRUPTED }));
    await tracker.attach("回归板A", sink);
    check("t16回归 A1 加载对账后误标轮次仍落定", turnOf("turn-old").settled === true);

    mock.queryJobsImpl = async (ids) => ids.map((id) => tQueryResult(id, "运行中"));
    mock.pollJobsImpl = async () => [tView("job-1", "运行中")];
    const retryStart = Date.now();
    await tracker.retry("turn-old");
    let turn = turnOf("turn-old");
    check("t16回归 A2 retry 未触发新 submitJob（防重复下单）", mock.submitCalls.length === 0, `submitCalls=${mock.submitCalls.length}`);
    check("t16回归 A3 轮次复活（settled=false）", turn.settled === false);
    check("t16回归 A4 复活后未处于停止跟踪", turn.trackingStopped !== true);
    check("t16回归 A5 trackedAt 已重置为 retry 时刻", Number.isFinite(turn.trackedAt) && turn.trackedAt >= retryStart, `trackedAt=${turn.trackedAt}`);
    check("t16回归 A6 提示如实（已恢复跟踪，未重复下单）", (tracker.getSnapshot().notice ?? "").includes("已恢复跟踪"));
    await tracker.pollTick();
    turn = turnOf("turn-old");
    check("t16回归 A7 pollTick 后仍保持跟踪（未被超时停掉）", turn.trackingStopped !== true && turn.settled === false);
    // 反证：trackedAt 改回旧值（模拟修复前缺陷），同一拍就会被停掉
    tracker.turns = tracker.turns.map((t) => (t.id === "turn-old" ? { ...t, trackedAt: oldTs } : t));
    await tracker.pollTick();
    turn = turnOf("turn-old");
    check("t16回归 A8 反证：旧 trackedAt 会被 pollTick 停掉（超时逻辑有效）", turn.trackingStopped === true);

    // 场景 B：仍落定轮次对账揭示完成 → 立即落画布，取消确认后零下单
    resetMock();
    const docB = {
      version: 1, board: "回归板B",
      turns: [{
        id: "turn-done", ts: Date.now() - 60_000, prompt: "一只狗", ratio: "1:1", longEdge: 1024, count: 1,
        source: null,
        jobs: [{ jobId: "job-2", status: "失败", message: "应用重启，任务中断", path: null, nodeId: null }],
        settled: true, error: null,
      }],
      base: null,
    };
    mock.readTextImpl = async (p) => (p.includes("回归板B") ? JSON.stringify(docB) : null);
    mock.queryJobsImpl = async (ids) => ids.map((id) => tQueryResult(id, "失败", { message: "应用重启，任务中断" }));
    await tracker.attach("回归板B", sink);
    check("t16回归 B1 加载后轮次仍落定（未落画布）", turnOf("turn-done").settled === true && turnOf("turn-done").jobs[0].nodeId === null);
    mock.queryJobsImpl = async (ids) => ids.map((id) => tQueryResult(id, "完成", { resultPath: "C:\\out\\dog.png" }));
    mock.confirmAnswer = false;
    const sinkBefore = sinkCalls.length;
    await tracker.retry("turn-done");
    turn = turnOf("turn-done");
    check("t16回归 B2 轮次仍落定（完成是终态）", turn.settled === true);
    check("t16回归 B3 对账揭示的完成结果立即落画布（nodeId 写回）", turn.jobs[0].nodeId === "node-job-2", `nodeId=${turn.jobs[0].nodeId}`);
    check("t16回归 B4 sink 恰好调用一次（幂等）", sinkCalls.length === sinkBefore + 1, `calls=${sinkCalls.length - sinkBefore}`);
    check("t16回归 B5 用户取消确认后无新 submitJob", mock.submitCalls.length === 0, `submitCalls=${mock.submitCalls.length}`);
    await stopTracker(tracker);

    // ── t18 套件（C1/C2/C3/D，与临时脚本 test-t18.mjs 逐条对应）───────────
    const { studioJobTracker: t18 } = await import(`${SERVICE_URL}?suite=t18`);
    const turnOf18 = (id) => t18.getSnapshot().turns.find((t) => t.id === id);
    const jobOf18 = (id) => turnOf18(id).jobs[0];
    const docWith = (board, turn) => JSON.stringify({ version: 1, board, turns: [turn], base: null });
    const settledTurn = (id, jobId, message) => ({
      id, ts: Date.now() - 60_000, prompt: "p", ratio: "1:1", longEdge: 1024, count: 1,
      source: null, jobs: [{ jobId, status: "失败", message, path: null, nodeId: null }],
      settled: true, error: null,
    });
    const docs = {};
    resetMock();
    mock.readTextImpl = async (p) => {
      for (const board of Object.keys(docs)) if (p.includes(board)) return docs[board];
      return null;
    };
    const sink18 = (turn, job) => `node-${job.jobId}`;

    // C1：retry 对账揭示完成（后端 message=null）→ 旧中断文案必须清空
    docs["回归板C1"] = docWith("回归板C1", settledTurn("turn-c1", "job-c1", INTERRUPTED));
    mock.queryJobsImpl = async (ids) => ids.map((id) => tQueryResult(id, "失败", { message: INTERRUPTED }));
    await t18.attach("回归板C1", sink18);
    check("t18回归 C1a 失败/中断态文案如实保留（后端原样）", jobOf18("turn-c1").message === INTERRUPTED);
    mock.queryJobsImpl = async (ids) => ids.map((id) => tQueryResult(id, "完成", { resultPath: "C:\\out\\c1.png" }));
    mock.confirmAnswer = false;
    await t18.retry("turn-c1");
    let job = jobOf18("turn-c1");
    check("t18回归 C1b 完成态 message 清空（无旧中断残留）", job.message === null, `message=${JSON.stringify(job.message)}`);
    check("t18回归 C1c 结果路径与 nodeId 照常落画布（T8-F1 sweep 不破坏）", job.path === "C:\\out\\c1.png" && job.nodeId === "node-job-c1");
    check("t18回归 C1d 轮次仍落定且零新下单", turnOf18("turn-c1").settled === true && mock.submitCalls.length === 0);

    // C2：pollTick 路径同样清空
    docs["回归板C2"] = docWith("回归板C2", {
      id: "turn-c2", ts: Date.now() - 60_000, prompt: "p", ratio: "1:1", longEdge: 1024, count: 1,
      source: null, jobs: [{ jobId: "job-c2", status: "运行中", message: INTERRUPTED, path: null, nodeId: null }],
      settled: false, error: null, trackedAt: Date.now(),
    });
    mock.queryJobsImpl = async (ids) => ids.map((id) => tQueryResult(id, "运行中", { message: INTERRUPTED }));
    await t18.attach("回归板C2", sink18);
    check("t18回归 C2a 后端消息未变时原样保留", jobOf18("turn-c2").message === INTERRUPTED);
    mock.pollJobsImpl = async () => [tView("job-c2", "完成", { resultPath: "C:\\out\\c2.png" })];
    await t18.pollTick();
    job = jobOf18("turn-c2");
    check("t18回归 C2b pollTick 完成态 message 清空（无旧中断残留）", job.message === null, `message=${JSON.stringify(job.message)}`);
    check("t18回归 C2c 完成落画布且轮次落定", job.nodeId === "node-job-c2" && turnOf18("turn-c2").settled === true);

    // C3：后端真有消息 → 如实保留
    docs["回归板C3"] = docWith("回归板C3", settledTurn("turn-c3", "job-c3", "应用重启，任务中断"));
    mock.queryJobsImpl = async (ids) => ids.map((id) => tQueryResult(id, "失败", { message: "应用重启，任务中断" }));
    await t18.attach("回归板C3", sink18);
    mock.queryJobsImpl = async (ids) => ids.map((id) => tQueryResult(id, "完成", { message: "历史未入库", resultPath: "C:\\out\\c3.png" }));
    mock.confirmAnswer = false;
    await t18.retry("turn-c3");
    job = jobOf18("turn-c3");
    check("t18回归 C3a 后端真实警告如实保留（完成但有警告是合法的）", job.message === "历史未入库", `message=${JSON.stringify(job.message)}`);
    check("t18回归 C3b 警告结果照常落画布", job.nodeId === "node-job-c3");

    // D：t6 不变量抽查（MAX4 钳制 + 防重复闸）
    mock.pollJobsImpl = async () => [];
    mock.queryJobsImpl = async (ids) => ids.map((id) => ({ id, found: false, job: null, note: null }));
    const okFirst = await t18.submit({ prompt: "x", ratio: "1:1", longEdge: 1024, count: 9, source: null });
    check("t18回归 D1 提交成功且 count 钳制到上限 4", okFirst === true && mock.submitCalls.at(-1).count === 4, `count=${mock.submitCalls.at(-1)?.count}`);
    const callsBefore = mock.submitCalls.length;
    const okSecond = await t18.submit({ prompt: "y", ratio: "1:1", longEdge: 1024, count: 1, source: null });
    check("t18回归 D2 上一轮未落定时拒绝新轮（防重复闸）", okSecond === false && mock.submitCalls.length === callsBefore);
    await stopTracker(t18);
  } catch (error) {
    check("t16/t18 跟踪器回归：执行", false, String(error).slice(0, 220));
  }
}

// ---------------------------------------------------------------------------
// 五条真实用户路径（node 侧确定性断言，跑在真实生产源码上，mock Tauri 后端）。
// 浏览器全量 remount/渲染回归需 vite preview（沙箱受限，见验收记录）；
// 这里锁住服务/store 层的状态机与持久化契约 —— 页面只是它们的薄绑定。
// ---------------------------------------------------------------------------

async function runUserPathChecks() {
  // ── 路径①：任务运行时切页再返回，状态继续更新且完成只落一次画布节点 ──────
  try {
    resetMock();
    const { studioJobTracker: t } = await import(`${SERVICE_URL}?path=1`);
    const turnOf = () => t.getSnapshot().turns.find((x) => x.id === "turn-p1");
    const doc = {
      version: 1, board: "路径①",
      turns: [{
        id: "turn-p1", ts: Date.now(), prompt: "p", ratio: "3:2", longEdge: 1024, count: 1,
        source: null, jobs: [{ jobId: "job-p1", status: "排队中", message: null, path: null, nodeId: null }],
        settled: false, error: null, trackedAt: Date.now(),
      }],
      base: null,
    };
    mock.readTextImpl = async (p) => (p.includes("路径①") ? JSON.stringify(doc) : null);
    mock.queryJobsImpl = async (ids) => ids.map((id) => tQueryResult(id, "排队中"));
    let callsA = 0;
    let callsB = 0;
    const sinkA = (turn, job) => { callsA += 1; return `A-${job.jobId}`; };
    const sinkB = (turn, job) => { callsB += 1; return `B-${job.jobId}`; };
    await t.attach("路径①", sinkA);
    t.detach(sinkA); // 切页：只摘 sink，跟踪不中断
    mock.pollJobsImpl = async () => [tView("job-p1", "运行中")];
    await t.pollTick();
    check("路径① 切页后状态继续更新（排队中→运行中）", turnOf().jobs[0].status === "运行中" && turnOf().settled === false);
    check("路径① 离开期间不落画布（sink 已摘）", callsA === 0 && turnOf().jobs[0].nodeId === null);
    mock.pollJobsImpl = async () => [tView("job-p1", "完成", { resultPath: "C:\\out\\p1.png" })];
    await t.pollTick();
    check("路径① 离开期间完成并落定，仍不落画布", turnOf().settled === true && callsA === 0 && turnOf().jobs[0].nodeId === null);
    await t.attach("路径①", sinkB); // 回页：补落
    check("路径① 回页补落恰好一次（nodeId 写回）", callsB === 1 && turnOf().jobs[0].nodeId === "B-job-p1", `callsB=${callsB}`);
    await t.pollTick();
    check("路径① 后续轮询不重复落节点（nodeId 幂等）", callsB === 1 && callsA === 0, `callsA=${callsA} callsB=${callsB}`);
    await stopTracker(t);
  } catch (error) {
    check("路径①：执行", false, String(error).slice(0, 220));
  }

  // ── 路径②：应用重启后按 job ID 恢复对账 ─────────────────────────────────
  try {
    const restartDoc = (board) => JSON.stringify({
      version: 1, board,
      turns: [{
        id: "turn-r", ts: Date.now() - 20 * 60_000, prompt: "p", ratio: "1:1", longEdge: 1024, count: 1,
        source: null, jobs: [{ jobId: "job-r", status: "运行中", message: null, path: null, nodeId: null }],
        settled: false, error: null, trackedAt: Date.now() - 20 * 60_000,
      }],
      base: null,
    });
    // 2a：后端有最终态（完成）→ 如实显示，不无条件标失败
    resetMock();
    const { studioJobTracker: ta } = await import(`${SERVICE_URL}?path=2a`);
    mock.readTextImpl = async (p) => (p.includes("重启板A") ? restartDoc("重启板A") : null);
    mock.queryJobsImpl = async (ids) => ids.map((id) => tQueryResult(id, "完成", { resultPath: "C:\\out\\r2a.png" }));
    await ta.attach("重启板A", (turn, job) => `node-${job.jobId}`);
    let turn = ta.getSnapshot().turns[0];
    check("路径② 重启对账：后端已完成→如实显示完成（不标失败）", turn.settled === true && turn.jobs[0].status === "完成" && turn.jobs[0].path === "C:\\out\\r2a.png");
    check("路径② 重启对账：完成结果落画布", turn.jobs[0].nodeId === "node-job-r");
    await stopTracker(ta);
    // 2b：后端查无此 job → 才标中断
    resetMock();
    const { studioJobTracker: tb } = await import(`${SERVICE_URL}?path=2b`);
    mock.readTextImpl = async (p) => (p.includes("重启板B") ? restartDoc("重启板B") : null);
    mock.queryJobsImpl = async (ids) => ids.map((id) => ({ id, found: false, job: null, note: null }));
    await tb.attach("重启板B", null);
    turn = tb.getSnapshot().turns[0];
    check("路径② 重启对账：查无此 job 才标中断（消息如实）", turn.settled === true && turn.jobs[0].status === "失败" && /查无/.test(turn.jobs[0].message ?? ""), `message=${turn.jobs[0].message}`);
    await stopTracker(tb);
    // 2c：后端账本对账为「失败（重启中断）」→ 原样显示后端事实
    resetMock();
    const { studioJobTracker: tc } = await import(`${SERVICE_URL}?path=2c`);
    mock.readTextImpl = async (p) => (p.includes("重启板C") ? restartDoc("重启板C") : null);
    mock.queryJobsImpl = async (ids) => ids.map((id) => tQueryResult(id, "失败", { message: "失败（重启中断）" }));
    await tc.attach("重启板C", null);
    turn = tc.getSnapshot().turns[0];
    check("路径② 重启对账：后端终态（重启中断）原样显示", turn.settled === true && turn.jobs[0].status === "失败" && turn.jobs[0].message === "失败（重启中断）");
    await stopTracker(tc);
  } catch (error) {
    check("路径②：执行", false, String(error).slice(0, 220));
  }

  // ── 路径③：拉片编辑后切页再回来数据不丢（非演示数据）────────────────────
  try {
    resetMock();
    mock.files = {};
    const store = await import(new URL("../src/lib/lapian/store.ts", import.meta.url).href);
    const lapianImport = await import(new URL("../src/lib/lapian/import.ts", import.meta.url).href);
    // 纯 parseSrt/applySrt 链（不依赖 ffmpeg；造片/取帧部分沙箱 SKIP）
    const cues = lapianImport.parseSrt(regressionSrt());
    check("路径③ 真实 parseSrt 解析出 4 条字幕", cues.length === 4, `${cues.length} 条`);
    const landed = lapianImport.applySrt(regressionFixture({}), cues, "回归字幕.srt");
    const linesOf = (index) => (landed.shots[index]?.lines ?? []).join(" / ");
    check("路径③ 台词按字幕中点落到对应镜（真实 import.ts）", linesOf(0).includes("开场旁白") && linesOf(1).includes("跨切点") && linesOf(2).includes("收尾旁白"));
    check("路径③ 跨切点字幕按中点归属（起点在镜1、落位在镜2）", !linesOf(0).includes("跨切点") && linesOf(1).includes("跨切点"));
    check("路径③ 越界字幕（中点超过片尾）被丢弃", landed.shots.every((shot) => !shot.lines.some((line) => line.includes("越界"))));
    check("路径③ 字幕来源改为外挂字幕", landed.meta.subtitleSource === "外挂字幕 回归字幕.srt");
    // 用户编辑 + 复核标记 + 视图偏好 → 保存 → 切页（重新 load）→ 数据不丢
    landed.meta.title = "真实项目.mp4";
    landed.shots[0].reviewed = true;
    landed.shots[0].narrative = "用户改过的叙事";
    landed.shots[0].extra["构图"].v = "用户改过的构图";
    landed.shots[0].extra["构图"].reviewed = true;
    landed.shots[0].thumbs = ["data:image/jpeg;base64,AAAA", "C:\\frames\\shot1.jpg"];
    const projectDoc = {
      version: 1, savedAt: Date.now(), videoPath: "C:\\videos\\真实项目.mp4",
      data: landed,
      prefs: { view: "拉片表", zoom: 40, sceneFilter: 1, fieldMode: "完整字段", currentShotId: 2 },
    };
    await store.saveProject(projectDoc);
    const { doc: loaded, note } = await store.loadProject();
    check("路径③ 切页返回恢复真实项目（非演示：源视频路径在）", loaded !== null && loaded.videoPath === "C:\\videos\\真实项目.mp4" && loaded.data.meta.title === "真实项目.mp4" && note === null);
    check("路径③ 用户修改与复核标记不丢", loaded.data.shots[0].reviewed === true && loaded.data.shots[0].narrative === "用户改过的叙事" && loaded.data.shots[0].extra["构图"].v === "用户改过的构图" && loaded.data.shots[0].extra["构图"].reviewed === true);
    check("路径③ SRT 落位台词随项目持久化", (loaded.data.shots[1]?.lines ?? []).join("/").includes("跨切点"));
    check("路径③ 视图偏好恢复（拉片表/完整字段/当前镜）", loaded.prefs.view === "拉片表" && loaded.prefs.fieldMode === "完整字段" && loaded.prefs.currentShotId === 2 && loaded.prefs.zoom === 40);
    check("路径③ 落盘剥 base64 帧图只留路径", JSON.stringify(loaded.data.shots[0].thumbs) === JSON.stringify(["C:\\frames\\shot1.jpg"]), JSON.stringify(loaded.data.shots[0].thumbs));
    // 损坏 → .bak 留证 + 如实 note + 可恢复
    const path = "C:\\mock-data\\lapian\\project.json";
    const goodText = mock.files[path];
    mock.files[path] = "{corrupt";
    const broken = await store.loadProject();
    check("路径③ 损坏文件：doc=null + 如实 note + .bak 留证", broken.doc === null && /损坏/.test(broken.note ?? "") && typeof mock.files[`${path}.bak`] === "string");
    // 备份语义：loadProject 把「当前坏文件」留证为 .bak（覆盖旧备份）。
    // 备份也损坏时如实报错；存在好备份时可恢复。
    let backupThrew = false;
    try {
      await store.loadBackup();
    } catch (cause) {
      backupThrew = /损坏/.test(String(cause));
    }
    check("路径③ 备份也损坏时如实报错（不假装恢复）", backupThrew);
    mock.files[`${path}.bak`] = goodText;
    const backup = await store.loadBackup();
    check("路径③ 恢复备份找回上次真实内容", backup.videoPath === "C:\\videos\\真实项目.mp4" && backup.data.shots[0].reviewed === true);
  } catch (error) {
    check("路径③：执行", false, String(error).slice(0, 220));
  }

  // ── 路径④：从引用图发起 Harness 任务并核对输入清单（令牌不入订单）──────
  try {
    resetMock();
    const draft = await import(new URL("../src/lib/harnessDraft.ts", import.meta.url).href);
    const ar = await import(new URL("../src/lib/asset-ref.ts", import.meta.url).href);
    const media = await import(new URL("../src/lib/order-templates/media.ts", import.meta.url).href);
    const engineTemplates = JSON.parse(readFileSync(new URL("../../../engine/harness/templates/05-yuncai-image.json", import.meta.url), "utf8"));
    const refs = [
      ar.assetRefFromCanvasNode({ kind: "image", content: "C:\\img\\a.png", title: "参考A", width: 100, height: 80 }),
      { path: "C:\\img\\b.jpg", name: "参考B", source: "assets", width: null, height: null },
    ];
    const handoff = { prompt: "雨后徽州天井，青石板反光", ratio: "3:2", longEdge: 1536, count: 2, refs };
    const goal = draft.imageOrderGoal(handoff);
    const clean = (s) => !/pc-token|token|X-Bridge-Token/i.test(s);
    check("路径④ 订单带完整参数（提示词/比例/长边/数量）", goal.includes("雨后徽州天井") && goal.includes("比例：3:2") && goal.includes("长边：1536px") && goal.includes("数量：2"));
    check("路径④ 订单带引用图输入清单 + provenance 指引", goal.includes("inputs/ref-1.png") && goal.includes("inputs/ref-2.jpg") && goal.includes("inputs/provenance.json") && goal.includes("改图（带 2 张引用图"));
    check("路径④ 订单保留可信侧分工与凭据禁令", goal.includes("bridge_generate") && goal.includes("不得读取任何凭据文件") && goal.includes("acceptance"));
    check("路径④ 订单无令牌/pc-token（令牌不入 task/模型上下文）", clean(goal));
    const txtGoal = draft.imageOrderGoal({ ...handoff, refs: [] });
    check("路径④ 文生图订单如实标注无输入图", txtGoal.includes("输入图：无（文生图）") && txtGoal.includes("文生图") && clean(txtGoal));
    check("路径④ 前端模板库 3 条正文全干净且含可信侧分工", media.MEDIA_TEMPLATES.length === 3 && media.MEDIA_TEMPLATES.every((t) => clean(t.body) && clean(t.summary) && t.body.includes("bridge_generate") && t.body.includes("acceptance") && t.body.includes("不得读取任何凭据文件")));
    check("路径④ 引擎 /api/templates 3 条正文全干净且与前端逐字一致", engineTemplates.length === 3 && engineTemplates.every((t, i) => clean(t.body) && clean(t.summary) && t.body === media.MEDIA_TEMPLATES[i].body));
    // copyHandoffInputs：引用图复制进 inputs/ + provenance.json 源→工作区映射
    const svc = await import(new URL("../src/lib/harness-api.service.ts", import.meta.url).href);
    const copied = await svc.copyHandoffInputs(refs, "C:\\ws\\run-1");
    const provenanceWrite = mock.writeTextCalls.find((w) => w.path === "C:\\ws\\run-1\\inputs\\provenance.json");
    const provenance = provenanceWrite ? JSON.parse(provenanceWrite.text) : null;
    check("路径④ 引用图逐张复制进工作区 inputs/（ref-1.png/ref-2.jpg）", copied.entries.length === 2 && copied.errors.length === 0 && mock.saveAsCalls[0].target === "C:\\ws\\run-1\\inputs\\ref-1.png" && mock.saveAsCalls[1].target === "C:\\ws\\run-1\\inputs\\ref-2.jpg");
    check("路径④ provenance.json 记录源→工作区映射", provenance !== null && provenance.version === 1 && provenance.inputs.length === 2 && provenance.inputs[0].source === "C:\\img\\a.png" && provenance.inputs[0].workspace === "C:\\ws\\run-1\\inputs\\ref-1.png");
    // 单张失败不影响其余，错误如实收集
    resetMock();
    mock.saveAsImpl = async (source, target) => {
      if (target.includes("ref-2")) throw new Error("磁盘满");
    };
    const partial = await svc.copyHandoffInputs(refs, "C:\\ws\\run-2");
    const partialProvenance = JSON.parse(mock.writeTextCalls.find((w) => w.path.includes("provenance.json")).text);
    check("路径④ 单张复制失败：其余照常 + 错误如实收集", partial.entries.length === 1 && partial.errors.length === 1 && partial.errors[0].includes("磁盘满") && partialProvenance.inputs.length === 1);
  } catch (error) {
    check("路径④：执行", false, String(error).slice(0, 220));
  }

  // ── 路径⑤：从画布选素材生成视频草稿并切页恢复 ───────────────────────────
  try {
    resetMock();
    mock.files = {};
    const ar = await import(new URL("../src/lib/asset-ref.ts", import.meta.url).href);
    const vd = await import(new URL("../src/lib/video-draft.ts", import.meta.url).href);
    const canvasRef = ar.assetRefFromCanvasNode({ kind: "image", content: "C:\\canvas\\node1.png", title: "画布素材", width: 1536, height: 1024 });
    check("路径⑤ 画布图片节点→共享 AssetRef（source=canvas，路径引用）", canvasRef !== null && canvasRef.source === "canvas" && canvasRef.path === "C:\\canvas\\node1.png" && canvasRef.name === "画布素材");
    check("路径⑤ 非图片节点不产生引用", ar.assetRefFromCanvasNode({ kind: "text", content: "文字" }) === null);
    const state = {
      ...vd.DEFAULT_DRAFT_STATE,
      clips: [
        { path: canvasRef.path, duration: 4, motion: "in", caption: "镜头一" },
        { path: "C:\\canvas\\node2.png", duration: 3, motion: "out", caption: "镜头二" },
      ],
      transition: "slide",
      transitionDuration: 0.8,
      music: "C:\\music\\bgm.mp3",
      musicVolume: 0.6,
      title: { ...vd.DEFAULT_DRAFT_STATE.title, enabled: true, text: "片头标题" },
      mode: "bridge",
      lastRenderPath: "C:\\videos\\out.mp4",
    };
    await vd.saveDraft({ version: 1, savedAt: Date.now(), state });
    const { doc, note } = await vd.loadDraft();
    check("路径⑤ 切页返回草稿完整恢复（镜头/转场/字幕/音乐/片头/成片路径）", doc !== null && note === null && JSON.stringify(doc.state) === JSON.stringify(state));
    const written = mock.writeTextCalls.find((w) => w.path === "C:\\mock-data\\video\\draft.json");
    check("路径⑤ clips 只存路径引用不复制素材（无 base64）", written.text.includes("C:\\\\canvas\\\\node1.png") && !written.text.includes("data:image") && !written.text.includes("base64"));
    // 损坏 → .bak + 如实 note + 恢复
    const draftFile = "C:\\mock-data\\video\\draft.json";
    const goodDraft = mock.files[draftFile];
    mock.files[draftFile] = "not json";
    const broken = await vd.loadDraft();
    check("路径⑤ 草稿损坏：doc=null + 如实 note + .bak 留证", broken.doc === null && /损坏/.test(broken.note ?? "") && typeof mock.files[`${draftFile}.bak`] === "string");
    let backupThrew = false;
    try {
      await vd.loadBackup();
    } catch (cause) {
      backupThrew = /损坏/.test(String(cause));
    }
    check("路径⑤ 备份也损坏时如实报错（不假装恢复）", backupThrew);
    mock.files[`${draftFile}.bak`] = goodDraft;
    const backup = await vd.loadBackup();
    check("路径⑤ 恢复备份找回草稿（clips 与成片路径在）", backup.state.clips.length === 2 && backup.state.lastRenderPath === "C:\\videos\\out.mp4");
    // 归一口径：非法值夹回后端同口径
    const normalized = vd.parseDraft(JSON.stringify({
      version: 1, savedAt: 0,
      state: { ...state, clips: [{ path: "C:\\x.png", duration: 99, motion: "bogus", caption: "" }], ratio: "21:9", musicVolume: 9 },
    }));
    check("路径⑤ 时长/运镜/比例/音量归一到后端口径", normalized.state.clips[0].duration === 15 && normalized.state.clips[0].motion === "in" && normalized.state.ratio === "16:9" && normalized.state.musicVolume === 1.5);
  } catch (error) {
    check("路径⑤：执行", false, String(error).slice(0, 220));
  }
}

// ---------------------------------------------------------------------------
// 拉片 P3（2026-11-13）：可编辑字段 / 表头排序 / 滚轮缩放
// 断言全部跑在真实生产源码上：
//   · 字段编辑 = `use-lapian.hook.ts` 导出的 applyShot*（卡片 UI 与回归缝共用同一函数）
//   · 排序 = `derive.ts` 的 nextSort/sortShots/sortKeyOf/lapianTableGroups
//   · 持久化 = `store.ts` 的 saveProject/loadProject（mock Tauri 后端，不触网）
//   · 向光标缩放的滚动锚定 = `lapian-timeline.anchor.ts` 的 anchorScrollLeft（T2-ANCHOR-01：
//     横向滚动之后不能把光标处的时间点带跑；公式抽在 .ts 里，node 能 import 同一份实现）
// 浏览器点击/滚轮级断言见 §8.8（需 vite preview + Chrome；沙箱 piped-stdio spawn EPERM
// 时整段不执行，如实记在验收文档的「未覆盖」里，不拿 node PASS 冒充浏览器 E2E）。
// 缩放 clamp 4..240 与 preventDefault 范围仍只由 §8.8 真实派发 wheel 事件验证（DOM 行为，
// node 侧不重写一套规则去验它）；锚定算式是纯算术，node 侧直接断言公式本身。
// ---------------------------------------------------------------------------
async function runLapianP3Checks() {
  try {
    resetMock();
    mock.files = {};
    const derive = await import(new URL("../src/lib/lapian/derive.ts", import.meta.url).href);
    const edit = await import(new URL("../src/lib/lapian/use-lapian.hook.ts", import.meta.url).href);
    const store = await import(new URL("../src/lib/lapian/store.ts", import.meta.url).href);
    const { LAPIAN_DEMO } = await import(new URL("../src/lib/lapian/demo-data.ts", import.meta.url).href);

    const emptyTexts = ["", "—", "—", "待看图复核"];
    const isEmpty = (value) => emptyTexts.includes(value);

    // ── ① 可编辑字段：改值 + 该字段来源 reviewed（灰字→黑字），不动整镜复核 ──
    const baseShot = LAPIAN_DEMO.shots[0];
    const originalIds = LAPIAN_DEMO.shots.map((shot) => shot.id);
    const reviewed = (shot, field) => shot.sources?.[field] === "reviewed";
    const changedKeys = (before, after) =>
      Object.keys(after.sources ?? {}).filter((key) => after.sources[key] !== before.sources?.[key]);
    const textEdited = edit.applyShotText(baseShot, "size", "P3 回归特写");
    check(
      "P3 编辑：基础字段改值 + 该字段来源 reviewed（灰字→黑字）",
      textEdited.size === "P3 回归特写" && reviewed(textEdited, "size"),
      `size=${textEdited.size} sources=${JSON.stringify(textEdited.sources)}`,
    );
    check(
      "P3 编辑：只标被编辑的字段来源（不整镜连带），整镜复核标记不变",
      changedKeys(baseShot, textEdited).join(",") === "size" && textEdited.reviewed === baseShot.reviewed,
      `changed=${changedKeys(baseShot, textEdited).join(",")}`,
    );
    check("P3 编辑：纯函数不改入参（原数据仍是旧值）", baseShot.size !== "P3 回归特写");
    const linesEdited = edit.applyShotLines(baseShot, ["回归台词一", "回归台词二"]);
    check(
      "P3 编辑：台词按行改值 + lines 来源 reviewed",
      linesEdited.lines.length === 2 && linesEdited.lines[1] === "回归台词二" && reviewed(linesEdited, "lines"),
    );
    const analysisEdited = edit.applyShotAnalysis(baseShot, "构图分析", "P3 三分法构图");
    check(
      "P3 编辑：分析六维改值 + 该项来源 reviewed（其余维度不动）",
      analysisEdited.analysis["构图分析"] === "P3 三分法构图" &&
        reviewed(analysisEdited, "构图分析") &&
        analysisEdited.analysis["镜头语言"] === baseShot.analysis["镜头语言"],
    );
    const extraEdited = edit.applyShotExtra(baseShot, "构图", "P3 用户构图");
    check(
      "P3 编辑：extra 改值 + reviewed=true（自动值 auto 留档）",
      extraEdited.extra["构图"].v === "P3 用户构图" &&
        extraEdited.extra["构图"].reviewed === true &&
        extraEdited.extra["构图"].auto === baseShot.extra["构图"].auto,
    );

    // ── ② 编辑结果随项目落盘往返（切页 / 重启不丢）──────────────────────────
    const editedShot = edit.applyShotExtra(
      edit.applyShotAnalysis(edit.applyShotText(baseShot, "size", "P3 回归特写"), "构图分析", "P3 三分法构图"),
      "构图",
      "P3 用户构图",
    );
    await store.saveProject({
      version: 1,
      savedAt: Date.now(),
      videoPath: "C:\\videos\\p3-回归.mp4",
      data: { ...LAPIAN_DEMO, shots: [editedShot, ...LAPIAN_DEMO.shots.slice(1)] },
      prefs: { view: "时间轴", zoom: 36, sceneFilter: "all", fieldMode: "完整字段", currentShotId: editedShot.id },
    });
    const roundTrip = await store.loadProject();
    const loadedShot = roundTrip.doc?.data.shots[0];
    check(
      "P3 持久化：编辑值 + 字段来源 reviewed 切页/重启往返不丢",
      roundTrip.note === null &&
        loadedShot !== undefined &&
        loadedShot.size === "P3 回归特写" &&
        reviewed(loadedShot, "size") &&
        loadedShot.analysis["构图分析"] === "P3 三分法构图" &&
        reviewed(loadedShot, "构图分析") &&
        loadedShot.extra["构图"].v === "P3 用户构图" &&
        loadedShot.extra["构图"].reviewed === true,
      `note=${roundTrip.note} sources=${JSON.stringify(loadedShot?.sources ?? null)}`,
    );
    check("P3 持久化：缩放偏好随项目往返（zoom=36）", roundTrip.doc?.prefs.zoom === 36);

    // ── ③ 表头排序纯函数：三态 / 场内排序 / 空值末尾 / 稳定 / 不改入参 ──────
    const sortOf = (column, direction) => ({ column, direction });
    const idsOf = (shots) => shots.map((shot) => shot.id);
    const ascId = derive.nextSort(null, "镜号");
    const descId = derive.nextSort(ascId, "镜号");
    const noneId = derive.nextSort(descId, "镜号");
    const switched = derive.nextSort(noneId, "时长");
    check(
      "P3 表头三态：无→asc→desc→无，换列从 asc 重来",
      ascId?.direction === "asc" &&
        descId?.direction === "desc" &&
        noneId === null &&
        switched?.column === "时长" &&
        switched.direction === "asc",
      `asc=${ascId?.direction} desc=${descId?.direction} none=${String(noneId)}`,
    );
    const ascIds = idsOf(derive.sortShots(LAPIAN_DEMO.shots, sortOf("镜号", "asc")));
    const descIds = idsOf(derive.sortShots(LAPIAN_DEMO.shots, sortOf("镜号", "desc")));
    check(
      "P3 排序：镜号 asc/desc 按数值有序且行数不变",
      ascIds.length === originalIds.length &&
        ascIds.every((id, index) => index === 0 || ascIds[index - 1] <= id) &&
        descIds.every((id, index) => index === 0 || descIds[index - 1] >= id),
      `asc=${ascIds.slice(0, 4).join(",")} desc=${descIds.slice(0, 4).join(",")}`,
    );
    check(
      "P3 排序：不排序＝原镜序，排序不改入参",
      idsOf(derive.sortShots(LAPIAN_DEMO.shots, null)).join(",") === originalIds.join(",") &&
        idsOf(LAPIAN_DEMO.shots).join(",") === originalIds.join(","),
    );
    // 文本列：中文排序（拼音）与空值恒末尾；空值不随 asc/desc 翻到最前。
    // 列名用表头文字（景别），与真实表头点击是同一套 sortKeyOf 分支。
    const sizeShots = ["中景", "—", "特写", ""].map((size, index) => ({ ...baseShot, id: 101 + index, size }));
    const textAsc = derive.sortShots(sizeShots, sortOf("景别", "asc"));
    const textDesc = derive.sortShots(sizeShots, sortOf("景别", "desc"));
    check(
      "P3 排序：文本列按中文排序（特写在前、中景在后）",
      textAsc[0].size === "特写" && textAsc[1].size === "中景",
      textAsc.map((shot) => shot.size).join("/"),
    );
    check(
      "P3 排序：空值（空串/—/待看图复核）恒排末尾，asc 与 desc 一致",
      textAsc.filter((shot) => isEmpty(shot.size)).length === 2 &&
        textAsc.slice(0, 2).every((shot) => !isEmpty(shot.size)) &&
        textDesc.filter((shot) => isEmpty(shot.size)).length === 2 &&
        textDesc.slice(0, 2).every((shot) => !isEmpty(shot.size)),
      `asc=${textAsc.map((shot) => shot.size || "∅").join("/")}`,
    );
    const stableShots = [5, 2, 9].map((id) => ({ ...baseShot, id, size: "同值" }));
    check(
      "P3 排序：相等键保持原镜序（稳定排序）",
      idsOf(derive.sortShots(stableShots, sortOf("景别", "asc"))).join(",") === "5,2,9",
    );

    // ── ④ 场分组：分组保留 + 场内排序 + 筛选/搜索叠加，导出仍按原镜序 ──────
    const groups = derive.lapianTableGroups(LAPIAN_DEMO, { sort: sortOf("镜号", "desc") });
    const sceneIdsWithShots = LAPIAN_DEMO.scenes
      .filter((scene) => LAPIAN_DEMO.shots.some((shot) => shot.sceneId === scene.id))
      .map((scene) => scene.id);
    check(
      "P3 分组：场分组保留 + 场内排序，镜头不跨场",
      groups.map((group) => group.scene.id).join(",") === sceneIdsWithShots.join(",") &&
        groups.every(
          (group) =>
            group.shots.length > 0 &&
            group.shots.every((shot) => shot.sceneId === group.scene.id) &&
            group.shots.every((shot, index) => index === 0 || group.shots[index - 1].id >= shot.id),
        ),
      `groups=${groups.map((group) => `${group.scene.id}:${group.shots.length}`).join(" ")}`,
    );
    const filterScene = sceneIdsWithShots[1] ?? sceneIdsWithShots[0];
    const filtered = derive.lapianTableGroups(LAPIAN_DEMO, { sceneFilter: filterScene });
    check(
      "P3 分组：场次筛选只出该场（其它场连组都不出）",
      filtered.length === 1 && filtered[0].scene.id === filterScene,
      `scene=${filterScene} groups=${filtered.length}`,
    );
    const keywordShot = LAPIAN_DEMO.shots.find((shot) => shot.size.trim().length > 1 && !isEmpty(shot.size)) ?? baseShot;
    const keyword = keywordShot.size;
    const searched = derive.lapianTableGroups(LAPIAN_DEMO, {
      search: keyword,
      sort: sortOf("镜号", "asc"),
      sceneFilter: "all",
    });
    check(
      "P3 分组：搜索 + 排序叠加（结果全命中搜索口径，空场丢弃）",
      searched.length > 0 &&
        searched.every(
          (group) =>
            group.shots.length > 0 &&
            group.shots.every((shot) => derive.shotSearchText(shot).includes(keyword.toLowerCase())),
        ),
      `keyword=${keyword} groups=${searched.length}`,
    );
    const missed = derive.lapianTableGroups(LAPIAN_DEMO, { search: "绝对不存在的关键词zzz" });
    check("P3 分组：搜索无命中时不渲染空组", missed.length === 0, `groups=${missed.length}`);
    // 导出（CSV/Markdown）由表格组件按 data.shots 原序生成，与表头排序无关：
    // 排序只作用在 lapianTableGroups 的返回副本上，原 data.shots 顺序必须不变。
    check(
      "P3 分组：排序/筛选不改原 data.shots 顺序（导出仍按原镜序的前提）",
      idsOf(LAPIAN_DEMO.shots).join(",") === originalIds.join(","),
    );

    // ── ⑤ 向光标缩放的滚动锚定（T2-ANCHOR-01）：横向滚过之后光标处时间不能漂 ─────
    // 公式在 `lapian-timeline.anchor.ts`（抽成 .ts 才能被 node import 同一份实现）。
    const { anchorScrollLeft } = await import(
      new URL("../src/components/lapian/lapian-timeline.anchor.ts", import.meta.url).href
    );
    /** 光标在滚动容器视口里的位置 x0 + 缩放前 scrollLeft S = 内容坐标系 offset。 */
    const anchorDriftPx = ({ x0, scrollLeft, zoomBefore, zoomAfter }) => {
      const offset = x0 + scrollLeft;
      const time = offset / zoomBefore;
      const after = anchorScrollLeft({ time, offset, scrollLeft }, zoomAfter);
      return Math.abs((x0 + after) / zoomAfter - time) * zoomAfter;
    };
    /** 缩小到 16 px/s：缩小时内容变短，靠近左端时目标滚动量为负（只能夹 0），如实区分。 */
    const zoomOutRows = [0, 137, 1000, 2500].map((scrollLeft) => {
      const x0 = 300;
      const offset = x0 + scrollLeft;
      const time = offset / 24;
      const after = anchorScrollLeft({ time, offset, scrollLeft }, 16);
      return {
        scrollLeft,
        target: time * 16 - x0,
        after,
        drift: Math.abs((x0 + after) / 16 - time) * 16,
      };
    });
    const driftS0 = anchorDriftPx({ x0: 300, scrollLeft: 0, zoomBefore: 24, zoomAfter: 36 });
    check(
      "P3 锚定：S=0（未横向滚动）滚轮缩放后光标处时间不漂（<0.5px）",
      driftS0 < 0.5,
      `drift=${driftS0.toFixed(3)}px`,
    );
    const driftMid = anchorDriftPx({ x0: 500, scrollLeft: 1000, zoomBefore: 24, zoomAfter: 36 });
    check(
      "P3 锚定：S=1000 横向滚到中段，放大一格后光标处时间不漂（<0.5px/格）",
      driftMid < 0.5,
      `drift=${driftMid.toFixed(3)}px（offset=1500 → 62.5s）`,
    );
    check(
      "P3 锚定：缩小一格（24→16）在目标滚动量非负时同样锚住（<0.5px）",
      zoomOutRows.filter((row) => row.target >= 0).length >= 2 &&
        zoomOutRows.filter((row) => row.target >= 0).every((row) => row.drift < 0.5),
      `targets=${zoomOutRows.map((row) => row.target.toFixed(0)).join("/")}`,
    );
    check(
      "P3 锚定：目标滚动量为负（最左端）时夹 0，漂移量精确等于 -target（物理下限，不假装锚住）",
      zoomOutRows
        .filter((row) => row.target < 0)
        .every((row) => row.after === 0 && Math.abs(row.drift + row.target) < 1e-9),
      `clamped=${zoomOutRows.filter((row) => row.target < 0).map((row) => `${row.target.toFixed(1)}→${row.drift.toFixed(1)}px`).join("/")}`,
    );
    // 修复前写法（漏扣 scrollLeft）在同一组参数下会漂 S=1000px：光标处的 62.5s 变成 34.72s。
    const legacyTime = (500 + 1000) / 24;
    const legacyAfter = Math.max(0, legacyTime * 36 - (500 + 1000));
    const legacyTimeAfter = (500 + legacyAfter) / 36;
    check(
      "P3 锚定：旧写法（漏扣 S）实测漂 1000px（62.5s→34.72s），新写法为 0 —— 防回退",
      Math.abs(legacyTimeAfter - legacyTime) * 36 >= 999 &&
        anchorDriftPx({ x0: 500, scrollLeft: 1000, zoomBefore: 24, zoomAfter: 36 }) < 0.5,
      `legacy=${legacyTimeAfter.toFixed(2)}s`,
    );
    check(
      "P3 锚定：算式边界（最左端夹 0 / 中段精确值 1750）",
      anchorScrollLeft({ time: 1, offset: 400, scrollLeft: 0 }, 16) === 0 &&
        anchorScrollLeft({ time: 62.5, offset: 1500, scrollLeft: 1000 }, 36) === 1750,
      `mid=${anchorScrollLeft({ time: 62.5, offset: 1500, scrollLeft: 1000 }, 36)}`,
    );
  } catch (error) {
    check("P3：执行", false, String(error).slice(0, 220));
  }
}

// 8.9 拟人助理 M1：技能 dry-run 计划（纯函数，直接 import 真实源码）。
// 不执行任何技能、不碰网络：只断言「计划 = 参数校验 + 影响面 + 风险级 + 是否需要确认」。
async function runAssistantSkillChecks() {
  try {
    const { planCreativeShort, buildPlan, blockingProblems, SKILL_CONTRACTS, updatePlanArgs: patchPlan } = await import(
      new URL("../src/lib/assistant/skills.ts", import.meta.url).href
    );

    const contractIds = Object.keys(SKILL_CONTRACTS);
    check(
      "技能契约：每个技能都有版本/前置/成功判据（6 个）",
      contractIds.length === 6 &&
        contractIds.every(
          (id) =>
            SKILL_CONTRACTS[id].version >= 1 &&
            SKILL_CONTRACTS[id].preconditions.length > 0 &&
            SKILL_CONTRACTS[id].successCriteria.length > 0 &&
            SKILL_CONTRACTS[id].cancelable === "between-steps",
        ),
      contractIds.join(","),
    );
    check(
      "技能契约：风险口径一致（导出 destructive、harness 基础只读）",
      SKILL_CONTRACTS["file.export"].risk === "destructive" &&
        SKILL_CONTRACTS["harness.task"].risk === "read" &&
        SKILL_CONTRACTS["video.compose"].preconditions.some((item) => item.includes("挑选")),
      `${SKILL_CONTRACTS["file.export"].risk}/${SKILL_CONTRACTS["harness.task"].risk}`,
    );

    const editBase = planCreativeShort({
      sourceImage: "C:\\in.png",
      exportPath: "D:\\out\\e.mp4",
    });
    const patched = patchPlan(editBase, "step-2", { seconds: 30, title: "新标题" });
    const badPatch = patchPlan(editBase, "step-2", { seconds: 120 });
    check(
      "计划编辑：改参数版本+1、参数生效且仍可执行",
      patched.version === editBase.version + 1 &&
        patched.items[1].args.seconds === 30 &&
        patched.items[1].args.title === "新标题" &&
        patched.executable,
      `v=${patched.version} seconds=${patched.items[1].args.seconds}`,
    );
    check(
      "计划编辑：非法参数→不可执行并列出问题（不静默钳制）",
      !badPatch.executable && badPatch.items[1].problems.length > 0,
      JSON.stringify(badPatch.items[1].problems),
    );

    const retargeted = patchPlan(editBase, "step-1", { sourceImage: "D:\\pics\\new.png" });    const cleared = patchPlan(editBase, "step-1", { sourceImage: "" });
    check(
      "计划编辑：换参考图走同一校验（换图成功、清空则报缺图）",
      retargeted.items[0].args.sourceImage === "D:\\pics\\new.png" &&
        retargeted.executable &&
        !cleared.executable &&
        cleared.items[0].problems.join(" ").includes("引用图"),
      `${JSON.stringify(retargeted.items[0].args)} | ${JSON.stringify(cleared.items[0].problems)}`,
    );

    check(
      "计划：每步都有预计耗时/费用（算不出明确写未知，不编数字）",
      editBase.items.every((item) => typeof item.estimate === "string" && item.estimate.length > 0) &&
        editBase.items[0].estimate.includes("未知") &&
        editBase.items[1].estimate.includes("本地合成"),
      editBase.items.map((item) => item.estimate).join(" | ").slice(0, 160),
    );

    const oversized = planCreativeShort({
      sourceImage: "C:\\in.png",
      exportPath: "D:\\out\\o.mp4",
      variants: 8,
      pick: 5,
    });
    check(
      "计划：变体/挑片超过后端上限时先夹到 1–4（不交给后端静默夹）",
      oversized.items[0].args.count === 4 &&
        oversized.items[1].args.pick === 4 &&
        oversized.executable,
      `${oversized.items[0].args.count}/${oversized.items[1].args.pick} exec=${oversized.executable}`,
    );

    const plan = planCreativeShort({
      sourceImage: "C:\\Users\\me\\Pictures\\in.png",
      exportPath: "D:\\Desktop\\short.mp4",
    });
    check(
      "助理：主线计划 3 步、step-id 连续、可执行",
      plan.items.length === 3 &&
        plan.items.map((item) => item.id).join(",") === "step-1,step-2,step-3" &&
        plan.executable,
      plan.items.map((item) => `${item.id}:${item.skill}:${item.problems.length}`).join(" | "),
    );
    check(
      "助理：只有导出需要确认且为 destructive（出图/合成不打扰）",
      plan.needsConfirm &&
        plan.destructive &&
        plan.items.filter((item) => item.needsConfirm).length === 1 &&
        plan.items[2].risk === "destructive" &&
        plan.items[0].needsConfirm === false,
      plan.items.map((item) => `${item.skill}:${item.risk}:${item.needsConfirm}`).join(" | "),
    );
    check(
      "助理：影响面写清（导出会覆盖同名文件）",
      plan.items[2].affects.join(" ").includes("覆盖"),
      JSON.stringify(plan.items[2].affects),
    );

    const bad = planCreativeShort({ sourceImage: "  ", exportPath: "relative\\x.mp4" });
    const blocking = blockingProblems(bad);
    check(
      "助理：缺引用图 + 相对导出路径 → 不可执行且两步都给原因",
      !bad.executable &&
        blocking.length === 2 &&
        blocking.some((item) => item.id === "step-1") &&
        blocking.some((item) => item.id === "step-3") &&
        blocking.some((item) => item.problems.join(" ").includes("绝对路径")),
      JSON.stringify(blocking).slice(0, 240),
    );

    const run = buildPlan([{ skill: "harness.task", args: { action: "run", template: "media" } }]);
    const status = buildPlan([{ skill: "harness.task", args: { action: "status" } }]);
    check(
      "助理：harness run 需确认、status 只读不确认",
      run.needsConfirm && !run.destructive && !status.needsConfirm && status.executable,
      `run=${run.needsConfirm} status=${status.needsConfirm}`,
    );

    const badRun = buildPlan([{ skill: "harness.task", args: { action: "run" } }]);
    check(
      "助理：run 缺模板 → 不可执行并给原因（不静默跑空任务）",
      !badRun.executable && badRun.items[0].problems.join(" ").includes("模板"),
      JSON.stringify(badRun.items[0].problems),
    );

    const video = buildPlan([
      { skill: "video.compose", args: { clips: ["C:\\a.png", ""], seconds: 90 } },
    ]);
    check(
      "助理：视频参数校验（空镜头路径 + 超时长）",
      !video.executable && video.items[0].problems.length === 2,
      JSON.stringify(video.items[0].problems),
    );
  } catch (error) {
    check("助理：技能 dry-run 执行", false, String(error).slice(0, 220));
  }
}


const lapianChain = await runLapianChain();
await runLogsModelChecks();
await runTrackerRegression();
await runUserPathChecks();
await runLapianP3Checks();
// 8.10 拟人助理 M1：会话状态机 + 审计格式（纯 reducer / 纯格式，直接 import 真实源码）。
async function runAssistantSessionChecks() {
  try {
    const { initialSession, reduceSession } = await import(
      new URL("../src/lib/assistant/session.ts", import.meta.url).href
    );
    const { planCreativeShort, buildPlan } = await import(
      new URL("../src/lib/assistant/skills.ts", import.meta.url).href
    );
    const { serializeAudit, parseAudit, maskUserPaths, mergeAudit, AUDIT_LIMIT } = await import(
      new URL("../src/lib/assistant/audit-format.ts", import.meta.url).href
    );
    const { avatarMood } = await import(
      new URL("../src/lib/assistant/avatar.ts", import.meta.url).href
    );
    check(
      "形象：每个会话阶段都映射到具体表情（不是循环动画）",
      avatarMood("listening") === "listening" &&
        avatarMood("transcribing") === "busy" &&
        avatarMood("awaiting-confirm") === "waiting" &&
        avatarMood("executing") === "executing" &&
        avatarMood("paused") === "paused" &&
        avatarMood("done") === "done" &&
        avatarMood("error") === "failed" &&
        avatarMood("unknown") === "idle",
      [
        avatarMood("listening"),
        avatarMood("executing"),
        avatarMood("done"),
        avatarMood("error"),
      ].join(","),
    );

    const plan = planCreativeShort({
      sourceImage: "C:\\in.png",
      exportPath: "D:\\out\\short.mp4",
    });
    let state = initialSession();
    state = reduceSession(state, { type: "listen" });
    state = reduceSession(state, { type: "heard", text: "用这张图做三个变体，合成 15 秒短片导出到桌面" });
    state = reduceSession(state, { type: "planned", plan });

    const transcribing = reduceSession(initialSession(), { type: "transcribing" });
    const transcribeFailed = reduceSession(transcribing, {
      type: "transcribe-failed",
      error: "语音服务超时",
    });
    check(
      "助理会话：转写中有明确状态，失败回 idle 并留原因（面板给重试/改用文字）",
      transcribing.phase === "transcribing" &&
        transcribeFailed.phase === "idle" &&
        transcribeFailed.error.includes("语音服务超时") &&
        transcribeFailed.reply.includes("转写失败"),
      `${transcribing.phase} → ${transcribeFailed.phase} ${transcribeFailed.reply}`,
    );

    const withArtifact = reduceSession(initialSession(), {
      type: "step-done",
      stepId: "step-1",
      detail: "已生成 2 张（引用：in.png，比例 3:2）",
      outputs: ["C:\\out\\a.png", "C:\\out\\b.png"],
    });
    check(
      "助理会话：产物带来源摘要（引用图/参数可溯源）",
      withArtifact.artifacts.length === 1 &&
        withArtifact.artifacts[0].detail?.includes("引用：in.png") === true,
      JSON.stringify(withArtifact.artifacts).slice(0, 160),
    );

    const noConfirmPlan = buildPlan([
      { skill: "image.edit", args: { sourceImage: "C:\\in.png", prompt: "a", count: 1 } },
      { skill: "image.generate", args: { prompt: "b", count: 1 } },
    ]);
    const plannedNoConfirm = reduceSession(initialSession(), {
      type: "planned",
      plan: noConfirmPlan,
    });
    check(
      "助理会话：计划级无需确认时也停在 awaiting-confirm（不裸进执行、不出现无 runner 的 executing）",
      noConfirmPlan.needsConfirm === false && plannedNoConfirm.phase === "awaiting-confirm",
      `needsConfirm=${noConfirmPlan.needsConfirm} phase=${plannedNoConfirm.phase}`,
    );
    check(
      "助理会话：计划就绪进入待确认",
      state.phase === "awaiting-confirm" && state.plan?.items.length === 3,
      state.phase,
    );
    check(
      "助理会话：计划后给出可播报的复述（等你确认）",
      state.reply.includes("3 步") && state.reply.includes("确认后"),
      state.reply,
    );

    state = reduceSession(state, { type: "confirm" });
    check("助理会话：确认后进入执行", state.phase === "executing", state.phase);

    let progressReply = "";
    for (const item of plan.items) {
      state = reduceSession(state, { type: "step-start", stepId: item.id });
      if (!progressReply) progressReply = state.reply;
      state = reduceSession(state, { type: "step-done", stepId: item.id, detail: `${item.id} 产物已生成` });
    }
    check(
      "助理会话：开始某一步时有进度播报（正在做…）",
      progressReply.includes("正在做"),
      progressReply,
    );
    check(
      "助理会话：三步全完成后 done 且审计含 heard/plan/confirm/step-done",
      state.phase === "done" &&
        state.results.length === 3 &&
        ["heard", "plan", "confirm", "step-done"].every((kind) =>
          state.audit.some((audit) => audit.kind === kind),
        ),
      `${state.phase} results=${state.results.length} audit=${state.audit.map((a) => a.kind).join(",")}`,
    );

    const badPlan = planCreativeShort({ sourceImage: "", exportPath: "rel.mp4" });
    const blocked = reduceSession(initialSession(), { type: "planned", plan: badPlan });
    check(
      "助理会话：参数有问题的计划直接 error、不进入执行",
      blocked.phase === "error" && !!blocked.error && blocked.audit.some((audit) => audit.kind === "error"),
      `${blocked.phase} ${String(blocked.error).slice(0, 80)}`,
    );

    const rejected = reduceSession(
      reduceSession(initialSession(), { type: "planned", plan }),
      { type: "reject", reason: "先不做了" },
    );
    check(
      "助理会话：拒绝→idle 且审计记录原因",
      rejected.phase === "idle" &&
        rejected.cancelled &&
        rejected.audit.some((audit) => audit.kind === "reject"),
      rejected.phase,
    );

    let running = reduceSession(
      reduceSession(initialSession(), { type: "planned", plan }),
      { type: "confirm" },
    );
    const paused = reduceSession(running, { type: "pause" });
    const resumed = reduceSession(paused, { type: "resume" });
    check(
      "助理会话：执行中可暂停/继续",
      paused.phase === "paused" && paused.paused && resumed.phase === "executing" && !resumed.paused,
      `${paused.phase}→${resumed.phase}`,
    );

    const busy = reduceSession(running, { type: "listen" });
    check(
      "助理会话：执行中不抢占听写（保持 executing 并记 error）",
      busy.phase === "executing" && busy.audit.some((audit) => audit.kind === "error"),
      `${busy.phase}`,
    );

    const failed = reduceSession(running, { type: "step-failed", stepId: "step-1", error: "媒体桥离线" });
    check(
      "助理会话：步骤失败→error 且保留失败结果",
      failed.phase === "error" && failed.results.some((item) => !item.ok),
      `${failed.phase} ${failed.results.length}`,
    );

    const cancelled = reduceSession(running, { type: "cancel" });
    check(
      "助理会话：取消→idle 且标记 cancelled",
      cancelled.phase === "idle" && cancelled.cancelled,
      cancelled.phase,
    );

    const masked = serializeAudit([
      { ts: 1, kind: "step-done", text: "导出到 C:\\Users\\alice\\Desktop\\a.mp4" },
    ]);
    check(
      "审计：落盘遮挡个人目录（%USERPROFILE%），保留可核对子路径",
      maskUserPaths("C:\\Users\\alice\\Desktop\\a.mp4") === "%USERPROFILE%\\Desktop\\a.mp4" &&
        parseAudit(masked)[0].text.endsWith("%USERPROFILE%\\Desktop\\a.mp4") &&
        !parseAudit(masked)[0].text.includes("alice"),
      parseAudit(masked)[0].text,
    );
    // 上游就绪判断：没配图片服务 = 演示占位图（必须明说），没配语音 = 转写/朗读会失败。
    const { readinessOf } = await import(
      new URL("../src/lib/assistant/readiness.ts", import.meta.url).href
    );
    const demo = readinessOf({ providers: [] });
    const withImage = readinessOf({
      providers: [{ kind: "image", hasKey: true }, { kind: "speech", hasKey: false }],
    });
    const bridge = readinessOf({ providers: [], bridgeConnected: true });
    const unknown = readinessOf({ providers: null });
    check(
      "就绪判断：无图片服务→demo 且明说占位图；有密钥/媒体桥→ready；语音缺→missing；取不到→unknown",
      demo.image === "demo" &&
        demo.imageIsDemo &&
        demo.imageNote.includes("演示占位图") &&
        demo.speech === "missing" &&
        demo.speechNote.includes("语音") &&
        withImage.image === "ready" &&
        !withImage.imageIsDemo &&
        withImage.speech === "missing" &&
        bridge.image === "ready" &&
        unknown.image === "unknown" &&
        unknown.imageNote === "",
      `${demo.image}/${withImage.image}/${bridge.image}/${unknown.image}`,
    );

    // 账本上限：超了丢最旧的，新条目一定在（追加式，不改旧行）。
    const older = Array.from({ length: AUDIT_LIMIT }, (_, index) => ({
      ts: index,
      kind: "plan",
      text: `旧条目 ${index}`,
    }));
    const merged = mergeAudit(older, [{ ts: 9999, kind: "confirm", text: "新条目" }]);
    check(
      "审计：超过上限丢最旧、新条目保留（600 条→500 条）",
      AUDIT_LIMIT === 500 &&
        merged.length === 500 &&
        merged[merged.length - 1].text === "新条目" &&
        merged[0].text === "旧条目 1",
      `${merged.length} first=${merged[0].text} last=${merged[merged.length - 1].text}`,
    );

    const text = serializeAudit(state.audit) + "{坏行}\n";
    const parsed = parseAudit(text);
    check(
      "审计：序列化/解析往返一致且坏行跳过（含 session/task 关联身份）",
      parsed.length === state.audit.length &&
        parsed[0].kind === state.audit[0].kind &&
        parsed[0].text === state.audit[0].text &&
        parsed[0].sessionId === state.audit[0].sessionId &&
        parsed[0].taskId === state.audit[0].taskId,
      `${parsed.length}/${state.audit.length} ids=${parsed[0].sessionId}/${parsed[0].taskId}`,
    );
  } catch (error) {
    check("助理会话：执行", false, String(error).slice(0, 220));
  }
}

// 8.11 拟人助理 M1：技能执行器（注入假依赖，不碰 Tauri/网络）。
async function runAssistantExecutorChecks() {
  try {
    const { executeItem, executePlan } = await import(
      new URL("../src/lib/assistant/executors.ts", import.meta.url).href
    );
    const { planCreativeShort, buildPlan } = await import(
      new URL("../src/lib/assistant/skills.ts", import.meta.url).href
    );
    const plan = planCreativeShort({
      sourceImage: "C:\\in.png",
      exportPath: "D:\\out\\short.mp4",
    });

    const baseDeps = (overrides = {}) => ({
      submitJob: async () => ["j1", "j2"],
      queryJobs: async (ids) =>
        ids.map((id) => ({
          id,
          found: true,
          job: { id, status: "完成", resultPath: `C:\\out\\${id}.png`, message: null },
          note: null,
        })),
      renderVideo: async () => ({ path: "C:\\out\\short.mp4" }),
      saveAs: async (source, target) => target ?? source,
      applyCanvasOps: async () => {},
      harnessStatus: async () => ({ runs: 3 }),
      harnessRun: async () => ({ dir: "run-1" }),
      sleep: async () => {},
      now: () => 0,
      ...overrides,
    });

    const submitted = [];
    const imageResult = await executeItem(
      plan.items[0],
      { outputs: {} },
      baseDeps({
        submitJob: async (payload) => {
          submitted.push(payload);
          return ["j1", "j2"];
        },
      }),
    );
    check(
      "执行器：改图提交带引用图/数量并回传 2 个产物",
      imageResult.ok &&
        imageResult.outputs.length === 2 &&
        submitted[0].sourceImage === "C:\\in.png" &&
        submitted[0].count === 4,
      `${imageResult.ok} ${submitted[0]?.count} ${imageResult.detail}`,
    );

    const missingFile = await executeItem(
      plan.items[0],
      { outputs: {} },
      baseDeps({ pathExists: async (paths) => paths.map(() => false) }),
    );
    const verifiedFile = await executeItem(
      plan.items[0],
      { outputs: {} },
      baseDeps({ pathExists: async (paths) => paths.map(() => true) }),
    );
    check(
      "执行器：产物文件不存在判失败；存在才算成功（不只信路径字符串）",
      !missingFile.ok &&
        missingFile.detail.includes("产物核验失败") &&
        verifiedFile.ok &&
        verifiedFile.outputs.length === 2,
      `${missingFile.detail} | ok=${verifiedFile.ok}`,
    );

    const failedJob = await executeItem(
      plan.items[0],
      { outputs: {} },
      baseDeps({
        queryJobs: async (ids) =>
          ids.map((id) => ({
            id,
            found: true,
            job: { id, status: "失败", resultPath: null, message: "媒体桥离线" },
            note: null,
          })),
      }),
    );
    check(
      "执行器：任务失败→如实失败并带原因（不伪造产物）",
      !failedJob.ok && failedJob.detail.includes("媒体桥离线"),
      failedJob.detail,
    );

    // 提交请求本身报错（响应没回来）：结果可能已生效，必须提示先对账再重试。
    let submitCalls = 0;
    const unknownSubmit = await executeItem(
      { ...plan.items[0], problems: [] },
      {},
      baseDeps({
        submitJob: async () => {
          submitCalls += 1;
          throw new Error("IPC 超时");
        },
      }),
    );
    check(
      "执行器：提交出图出错时提示「先去任务页核对再重试」（不诱导重复下单）",
      !unknownSubmit.ok &&
        unknownSubmit.detail.includes("IPC 超时") &&
        unknownSubmit.detail.includes("先去任务页核对") &&
        submitCalls === 1,
      unknownSubmit.detail.slice(0, 120),
    );

    let clock = 0;
    const timedOut = await executeItem(
      plan.items[0],
      { outputs: {} },
      baseDeps({
        queryJobs: async (ids) =>
          ids.map((id) => ({
            id,
            found: true,
            job: { id, status: "运行中", resultPath: null, message: null },
            note: null,
          })),
        now: () => clock,
        sleep: async (ms) => {
          clock += ms;
        },
      }),
    );
    check(
      "执行器：轮询超时→如实失败并提示继续跟踪（不重复下单）",
      !timedOut.ok &&
        timedOut.detail.includes("超时") &&
        timedOut.detail.includes("继续跟踪"),
      timedOut.detail,
    );

    const candidates = { "step-1": ["a.png", "b.png", "c.png", "d.png"] };
    const rendered = [];
    const noSelection = await executeItem(
      plan.items[1],
      { outputs: candidates },
      baseDeps({
        renderVideo: async (videoPlan) => {
          rendered.push(videoPlan);
          return { path: "C:\\out\\short.mp4" };
        },
      }),
    );
    const withSelection = await executeItem(
      plan.items[1],
      { outputs: candidates, selections: { "step-1": ["c.png", "a.png"] } },
      baseDeps({
        renderVideo: async (videoPlan) => {
          rendered.push(videoPlan);
          return { path: "C:\\out\\short.mp4" };
        },
      }),
    );
    check(
      "执行器：没挑选候选时拒绝合成（不静默取前 N 张）",
      !noSelection.ok && noSelection.detail.includes("还没挑"),
      noSelection.detail,
    );
    check(
      "执行器：按用户挑选的候选合成（顺序照用户选）",
      withSelection.ok &&
        rendered[0].clips.map((clip) => clip.path).join(",") === "c.png,a.png" &&
        withSelection.outputs[0].endsWith("short.mp4"),
      rendered[0]?.clips.map((clip) => clip.path).join(","),
    );

    const titledPlan = planCreativeShort({
      sourceImage: "C:\\in.png",
      exportPath: "D:\\out\\titled.mp4",
      title: "云章测试",
    });
    const titledClips = { "step-1": ["a.png", "b.png"] };
    const titledSelection = { "step-1": ["a.png", "b.png"] };
    const titledRenders = [];
    let titleCardInput = null;
    const titled = await executeItem(
      titledPlan.items[1],
      { outputs: titledClips, selections: titledSelection },
      baseDeps({
        renderVideo: async (videoPlan) => {
          titledRenders.push(videoPlan);
          return { path: "C:\\out\\titled.mp4" };
        },
        renderTitleCard: async (input) => {
          titleCardInput = input;
          return "C:\\out\\title.png";
        },
      }),
    );
    const titleTotal = (titledRenders[0]?.clips ?? []).reduce(
      (sum, clip) => sum + clip.duration,
      0,
    );
    check(
      "执行器：有标题时先画标题卡并计入成片（总时长≈15 秒）",
      titled.ok &&
        titledRenders[0].clips[0].path === "C:\\out\\title.png" &&
        Math.abs(titleTotal - 15) < 0.3 &&
        titled.detail.includes("标题卡") &&
        titleCardInput?.title === "云章测试",
      `total=${titleTotal.toFixed(2)} clips=${titledRenders[0]?.clips.length} detail=${titled.detail}`,
    );

    // 镜头最少 1 秒：要求 2 秒 + 3 镜头 + 标题卡时凑不出来，必须如实说「实际几秒」。
    const tooShort = await executeItem(
      {
        ...titledPlan.items[1],
        problems: [],
        args: { ...titledPlan.items[1].args, seconds: 2 },
      },
      { outputs: titledClips, selections: { "step-1": titledClips["step-1"].slice(0, 3) } },
      baseDeps({ renderTitleCard: async () => "C:\\out\\title.png" }),
    );
    check(
      "执行器：凑不到目标时长时如实报「实际几秒」而不是沿用 2 秒",
      tooShort.ok &&
        tooShort.detail.includes("实际 3 秒") &&
        tooShort.detail.includes("凑不到 2 秒") &&
        !tooShort.detail.includes("（时长 2 秒"),
      tooShort.detail.slice(0, 140),
    );

    const noTitleCapability = await executeItem(
      titledPlan.items[1],
      { outputs: titledClips, selections: titledSelection },
      baseDeps(),
    );
    check(
      "执行器：没有标题卡能力时如实失败（不假装加了标题）",
      !noTitleCapability.ok && noTitleCapability.detail.includes("不能假装加了标题"),
      noTitleCapability.detail,
    );

    const noSource = await executeItem(
      plan.items[2],
      { outputs: {} },
      baseDeps(),
    );
    check(
      "执行器：导出前一步没有产物→失败（不静默导空）",
      !noSource.ok && noSource.detail.includes("还没有产物"),
      noSource.detail,
    );

    // 合成/导出中途抛错：如实说明可能留下的半成品/部分文件，不假装干净。
    const renderBoom = await executeItem(
      { ...plan.items[1], problems: [] },
      { outputs: { "step-1": ["C:\\out\\a.png"] }, selections: { "step-1": ["C:\\out\\a.png"] } },
      baseDeps({ renderVideo: async () => { throw new Error("ffmpeg 退出码 1"); } }),
    );
    check(
      "执行器：合成失败提示「半成品可能还在、不会自动删」",
      !renderBoom.ok &&
        renderBoom.detail.includes("合成失败：ffmpeg 退出码 1") &&
        renderBoom.detail.includes("不会自动删除"),
      renderBoom.detail.slice(0, 120),
    );

    // 导出目标 == 来源文件：复制到自身会截断源文件，必须先拒绝。
    let selfSaveCalled = 0;
    const selfTarget = await executeItem(
      {
        ...plan.items[2],
        problems: [],
        args: { ...plan.items[2].args, path: "C:\\out\\short.mp4", overwrite: true },
      },
      { outputs: { "step-2": ["C:\\out\\short.mp4"] } },
      baseDeps({
        saveAs: async (_source, dest) => {
          selfSaveCalled += 1;
          return dest;
        },
      }),
    );
    check(
      "执行器：导出目标就是来源文件→拒绝（不把源文件覆盖掉）",
      !selfTarget.ok &&
        selfTarget.detail.includes("来源文件本身") &&
        selfSaveCalled === 0,
      selfTarget.detail.slice(0, 120),
    );

    const saveBoom = await executeItem(
      { ...plan.items[2], problems: [] },
      { outputs: { "step-2": ["C:\\out\\short.mp4"] } },
      baseDeps({
        saveAs: async () => {
          throw new Error("磁盘已满");
        },
      }),
    );
    check(
      "执行器：导出失败提示「目标可能已写一部分，先核对再重试」",
      !saveBoom.ok &&
        saveBoom.detail.includes("导出失败：磁盘已满") &&
        saveBoom.detail.includes("可能已写入一部分"),
      saveBoom.detail.slice(0, 120),
    );

    const saved = [];
    const exportResult = await executeItem(
      plan.items[2],
      { outputs: { "step-2": ["C:\\out\\short.mp4"] } },
      baseDeps({
        saveAs: async (source, target) => {
          saved.push([source, target]);
          return target;
        },
      }),
    );
    check(
      "执行器：导出把上一步产物写到目标路径",
      exportResult.ok &&
        saved.length === 1 &&
        saved[0][0].endsWith("short.mp4") &&
        saved[0][1] === "D:\\out\\short.mp4",
      JSON.stringify(saved),
    );

    const noDir = await executeItem(
      plan.items[2],
      { outputs: { "step-2": ["C:\\out\\short.mp4"] } },
      baseDeps({ dirExists: async () => false }),
    );
    check(
      "执行器：导出目录不存在时拒绝（不替用户建目录）",
      !noDir.ok && noDir.detail.includes("导出目录不存在"),
      noDir.detail,
    );

    const harnessCalls = [];
    const harnessStatus = await executeItem(
      { ...plan.items[0], skill: "harness.task", args: { action: "status" } },
      { outputs: {} },
      baseDeps(),
    );
    const harnessRun = await executeItem(
      { ...plan.items[0], skill: "harness.task", args: { action: "run", template: "media" } },
      { outputs: {} },
      baseDeps({
        harnessRun: async (template) => {
          harnessCalls.push(template);
          return { dir: "run-9" };
        },
      }),
    );
    check(
      "执行器：harness status 只读、run 才提交模板",
      harnessStatus.ok && harnessRun.ok && harnessCalls.join(",") === "media",
      `${harnessStatus.ok}/${harnessRun.ok}/${harnessCalls.join(",")}`,
    );

    const canvasCalls = [];
    const canvasResult = await executeItem(
      { ...plan.items[0], skill: "canvas.organize", args: { board: "默认", ops: [{ type: "layout" }] } },
      { outputs: {} },
      baseDeps({
        applyCanvasOps: async (board, ops) => {
          canvasCalls.push([board, ops.length]);
        },
      }),
    );
    check(
      "执行器：整理画布转成 board+ops 调用",
      canvasResult.ok && canvasCalls[0][0] === "默认" && canvasCalls[0][1] === 1,
      JSON.stringify(canvasCalls),
    );

    const runAll = await executePlan(
      plan,
      baseDeps({ saveAs: async (source, target) => target }),
      { selections: { "step-1": ["C:\\out\\j1.png"] } },
    );
    const failFirst = await executePlan(
      plan,
      baseDeps({
        queryJobs: async (ids) =>
          ids.map((id) => ({
            id,
            found: true,
            job: { id, status: "失败", resultPath: null, message: "拒绝" },
            note: null,
          })),
      }),
    );
    check(
      "执行器：主计划顺序执行成功；首步失败即停（不跑后续）",
      runAll.ok && Object.keys(runAll.outputs).length === 3 && !failFirst.ok && failFirst.stoppedAt === "step-1" && failFirst.results.length === 1,
      `ok=${runAll.ok} outputs=${Object.keys(runAll.outputs).length} stop=${failFirst.stoppedAt} results=${failFirst.results.length}`,
    );
  } catch (error) {
    check("执行器：执行", false, String(error).slice(0, 220));
  }
}


// 8.12 拟人助理 M1：应用级运行时（状态 + 执行 + 审计单例，注入假依赖）。
async function runAssistantRuntimeChecks() {
  try {
    const { AssistantRuntime } = await import(
      new URL("../src/lib/assistant/runtime.ts", import.meta.url).href
    );
    const { planCreativeShort, buildPlan } = await import(
      new URL("../src/lib/assistant/skills.ts", import.meta.url).href
    );

    const makeDeps = (overrides = {}) => {
      const calls = { submit: 0, render: 0 };
      return {
        calls,
        deps: {
          submitJob: async () => {
            calls.submit += 1;
            return ["j1"];
          },
          queryJobs: async (ids) =>
            ids.map((id) => ({
              id,
              found: true,
              job: { id, status: "完成", resultPath: `C:\\out\\${id}.png`, message: null },
              note: null,
            })),
          renderVideo: async () => {
            calls.render += 1;
            return { path: "C:\\out\\short.mp4" };
          },
          saveAs: async (source, target) => target,
          applyCanvasOps: async () => {},
          harnessStatus: async () => ({}),
          harnessRun: async () => ({}),
          sleep: async () => {},
          now: () => 0,
          ...overrides,
        },
      };
    };

    const ok = makeDeps();
    const audits = [];
    const runtime = new AssistantRuntime();
    runtime.configure({
      deps: ok.deps,
      audit: async (entries) => {
        audits.push(...entries);
        return audits.length;
      },
      tickMs: 0,
    });
    runtime.planCreativeShort({
      sourceImage: "C:\\in.png",
      exportPath: "D:\\out\\short.mp4",
    });
    const started = runtime.confirm();
    // 出图结束后必须停在选择态，等用户挑；渲染器这时还不能被调用。
    let waitedForSelection = 0;
    while (runtime.getState().phase !== "selecting" && waitedForSelection < 3000) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      waitedForSelection += 10;
    }
    const selection = runtime.getState().selection;
    check(
      "运行时：出图后停在「等待挑选」，合成还没发生",
      runtime.getState().phase === "selecting" && !!selection && ok.calls.render === 0,
      `${runtime.getState().phase} render=${ok.calls.render}`,
    );
    const chosen = selection ? runtime.choose(selection.candidates.slice(0, 2)) : false;
    const resolved = await started;
    check(
      "运行时：主线端到端 done，3 步结果与产物齐全",
      resolved &&
        runtime.getState().phase === "done" &&
        runtime.getState().results.length === 3 &&
        ok.calls.submit === 1 &&
        ok.calls.render === 1 &&
        chosen,
      `${runtime.getState().phase} results=${runtime.getState().results.length} submit=${ok.calls.submit} render=${ok.calls.render} chosen=${chosen}`,
    );
    check(
      "运行时：审计经 sink 落盘（含 plan/confirm/step-done）",
      ["plan", "confirm", "step-done"].every((kind) => audits.some((entry) => entry.kind === kind)) &&
        audits.length >= 6,
      audits.map((entry) => entry.kind).join(","),
    );

    // 计划参数可改：等确认时改秒数 → 版本+1；执行中改被拒绝。
    const editing = makeDeps();
    const editRuntime = new AssistantRuntime();
    editRuntime.configure({ deps: editing.deps, tickMs: 0 });
    editRuntime.planCreativeShort({ sourceImage: "C:\\in.png", exportPath: "D:\\out\\e.mp4" });
    const beforeVersion = editRuntime.getState().plan.version;
    const editResult = editRuntime.updatePlanArgs("step-2", { seconds: 20, title: "改过的标题" });
    check(
      "运行时：等确认时能改计划参数（版本+1、参数生效）",
      editResult.ok &&
        editRuntime.getState().plan.version === beforeVersion + 1 &&
        editRuntime.getState().plan.items[1].args.seconds === 20,
      JSON.stringify(editRuntime.getState().plan?.items[1].args),
    );
    const editRunning = editRuntime.confirm();
    let editWaited = 0;
    while (editRuntime.getState().phase !== "selecting" && editWaited < 3000) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      editWaited += 10;
    }
    const denied = editRuntime.updatePlanArgs("step-2", { seconds: 10 });
    check(
      "运行时：执行中改计划被拒绝（避免状态与真实产物对不上）",
      !denied.ok && String(denied.reason).includes("只有"),
      String(denied.reason),
    );
    if (editRuntime.getState().selection) {
      editRuntime.choose(editRuntime.getState().selection.candidates.slice(0, 1));
    }
    await editRunning;

    // 审计写盘串行化：并发「读-改-写」会丢条目，这里断言不会重入。
    let activeAudits = 0;
    let maxActiveAudits = 0;
    let auditBatches = 0;
    const serialRuntime = new AssistantRuntime();
    serialRuntime.configure({
      deps: makeDeps().deps,
      tickMs: 0,
      audit: async (entries) => {
        auditBatches += 1;
        activeAudits += 1;
        maxActiveAudits = Math.max(maxActiveAudits, activeAudits);
        await new Promise((resolve) => setTimeout(resolve, 20));
        activeAudits -= 1;
        return entries.length;
      },
    });
    serialRuntime.planCreativeShort({ sourceImage: "C:\\in.png", exportPath: "D:\\out\\s.mp4" });
    serialRuntime.heard("再改一下");
    await new Promise((resolve) => setTimeout(resolve, 150));
    check(
      "运行时：审计写盘串行（不并发读改写、不丢批次）",
      maxActiveAudits === 1 && auditBatches >= 2,
      `maxActive=${maxActiveAudits} batches=${auditBatches}`,
    );

    const failing = makeDeps({      queryJobs: async (ids) =>
        ids.map((id) => ({
          id,
          found: true,
          job: { id, status: "失败", resultPath: null, message: "桥离线" },
          note: null,
        })),
    });
    const failRuntime = new AssistantRuntime();
    failRuntime.configure({ deps: failing.deps, tickMs: 0 });
    failRuntime.planCreativeShort({ sourceImage: "C:\\in.png", exportPath: "D:\\out\\x.mp4" });
    await failRuntime.confirm();
    check(
      "运行时：首步失败即停（error，不合成/不导出）",
      failRuntime.getState().phase === "error" &&
        failing.calls.render === 0 &&
        String(failRuntime.getState().error).includes("桥离线"),
      `${failRuntime.getState().phase} render=${failing.calls.render}`,
    );

    const cancelled = makeDeps();
    const cancelRuntime = new AssistantRuntime();
    cancelRuntime.configure({ deps: cancelled.deps, tickMs: 0 });
    cancelRuntime.planCreativeShort({ sourceImage: "C:\\in.png", exportPath: "D:\\out\\y.mp4" });
    const running = cancelRuntime.confirm();
    cancelRuntime.cancel();
    await running;
    check(
      "运行时：确认后立刻取消→不提交任何任务，状态落到「已取消」",
      cancelRuntime.getState().phase === "cancelled" &&
        cancelRuntime.getState().cancelled &&
        cancelled.calls.submit === 0,
      `${cancelRuntime.getState().phase} submit=${cancelled.calls.submit}`,
    );

    // 挑选阶段取消后，迟到的 choose 必须无效：不能偷偷继续合成/导出。
    {
      const late = makeDeps();
      const lateRuntime = new AssistantRuntime();
      lateRuntime.configure({ deps: late.deps, tickMs: 0 });
      lateRuntime.planCreativeShort({ sourceImage: "C:\\in.png", exportPath: "D:\\out\\late.mp4" });
      const lateRun = lateRuntime.confirm();
      let lateSpins = 0;
      while (lateRuntime.getState().phase !== "selecting" && lateSpins < 200) {
        await new Promise((resolve) => setTimeout(resolve, 5));
        lateSpins += 5;
      }
      const lateSelection = lateRuntime.getState().selection;
      lateRuntime.cancel();
      const lateAccepted = lateSelection
        ? lateRuntime.choose(lateSelection.candidates.slice(0, 1))
        : true;
      await lateRun;
      check(
        "运行时：挑选阶段取消后，迟到的选择无效（不继续合成/导出）",
        lateAccepted === false &&
          lateRuntime.getState().phase === "idle" &&
          late.calls.render === 0 &&
          late.calls.submit === 1,
        `accepted=${lateAccepted} phase=${lateRuntime.getState().phase} render=${late.calls.render}`,
      );
    }

    // 等待出图轮询时取消：必须立刻停，而不是卡到 10 分钟超时。
    {
      const abort = makeDeps();
      abort.deps.submitJob = async () => {
        abort.calls.submit += 1;
        return ["s1"];
      };
      abort.deps.queryJobs = async (ids) =>
        ids.map((id) => ({
          id,
          found: true,
          job: { id, status: "运行中", resultPath: null, message: null },
          note: null,
        }));
      abort.deps.now = () => 0;
      abort.deps.timeoutMs = 600_000;
      abort.deps.sleep = () => new Promise((resolve) => setTimeout(resolve, 5));
      const cancelledJobs = [];
      abort.deps.cancelJob = async (id) => {
        cancelledJobs.push(id);
      };
      const abortRuntime = new AssistantRuntime();
      abortRuntime.configure({ deps: abort.deps, tickMs: 0 });
      abortRuntime.planCreativeShort({
        sourceImage: "C:\\in.png",
        exportPath: "D:\\out\\abort.mp4",
      });
      const abortRun = abortRuntime.confirm();
      await new Promise((resolve) => setTimeout(resolve, 40));
      const startedAt = Date.now();
      abortRuntime.cancel();
      await Promise.race([
        abortRun,
        new Promise((resolve) => setTimeout(resolve, 2000)),
      ]);
      check(
        "运行时：取消能中断等待中的轮询（不卡到超时、不继续合成、尽力取消未完成任务）",
        abortRuntime.getState().phase === "cancelled" &&
          Date.now() - startedAt < 2000 &&
          abort.calls.render === 0 &&
          abort.calls.submit === 1 &&
          cancelledJobs.length === 1 &&
          cancelledJobs[0] === "s1",
        `phase=${abortRuntime.getState().phase} elapsed=${Date.now() - startedAt}ms cancelled=${cancelledJobs.join(",")}`,
      );
    }

    // 取消只取消「当前步骤」的 job；已完成步骤的任务不能被误伤。
    {
      const twoStep = makeDeps();
      let submitRound = 0;
      twoStep.deps.submitJob = async () => {
        twoStep.calls.submit += 1;
        submitRound += 1;
        return [submitRound === 1 ? "a1" : "b1"];
      };
      twoStep.deps.queryJobs = async (ids) =>
        ids.map((id) => ({
          id,
          found: true,
          job: {
            id,
            status: id === "a1" ? "完成" : "运行中",
            resultPath: id === "a1" ? "C:\\out\\a1.png" : null,
            message: null,
          },
          note: null,
        }));
      twoStep.deps.now = () => 0;
      twoStep.deps.timeoutMs = 600_000;
      twoStep.deps.sleep = () => new Promise((resolve) => setTimeout(resolve, 5));
      const cancelledOnly = [];
      twoStep.deps.cancelJob = async (id) => {
        cancelledOnly.push(id);
      };
      const twoRt = new AssistantRuntime();
      twoRt.configure({ deps: twoStep.deps, tickMs: 0 });
      twoRt.plan(
        buildPlan([
          {
            skill: "image.edit",
            args: { sourceImage: "C:\\in.png", prompt: "保持构图", count: 1 },
          },
          { skill: "image.generate", args: { prompt: "另一张", count: 1 } },
        ]),
      );
      const twoRun = twoRt.confirm();
      let waited = 0;
      while (twoRt.getState().currentStep < 1 && waited < 1000) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        waited += 10;
      }
      twoRt.cancel();
      await Promise.race([twoRun, new Promise((resolve) => setTimeout(resolve, 2000))]);
      check(
        "运行时：取消只取消当前步骤的 job（已完成步骤不误伤）",
        twoRt.getState().phase === "cancelled" &&
          cancelledOnly.length === 1 &&
          cancelledOnly[0] === "b1",
        `phase=${twoRt.getState().phase} submit=${twoStep.calls.submit} cancelled=${cancelledOnly.join(",")}`,
      );
    }

    // 收尾核验：全部成功后再整体查一遍产物；文件不见了要如实报错。
    {
      const verifyOk = makeDeps();
      const okSaved = new Set();
      verifyOk.deps.pathExists = async (paths) =>
        paths.map((path) => !path.endsWith("v.mp4") || okSaved.has(path));
      verifyOk.deps.saveAs = async (_source, target) => {
        okSaved.add(target);
        return target;
      };
      const okRt = new AssistantRuntime();
      okRt.configure({ deps: verifyOk.deps, tickMs: 0, persistDebounceMs: 0 });
      okRt.planCreativeShort({ sourceImage: "C:\\in.png", exportPath: "D:\\out\\v.mp4" });
      const okRun = okRt.confirm();
      let okSpins = 0;
      while (okRt.getState().phase !== "selecting" && okSpins < 400) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        okSpins += 10;
      }
      const okSel = okRt.getState().selection;
      okRt.choose(okSel ? okSel.candidates.slice(0, 1) : []);
      await Promise.race([okRun, new Promise((resolve) => setTimeout(resolve, 3000))]);
      check(
        "运行时：收尾核验通过→done，回复说明产物已核验",
        okRt.getState().phase === "done" && okRt.getState().reply.includes("产物已核验存在"),
        `${okRt.getState().phase} ${okRt.getState().reply}`,
      );

      const verifyGone = makeDeps();
      verifyGone.deps.pathExists = async (paths) =>
        paths.map((path) => !path.endsWith("v2.mp4"));
      const goneRt = new AssistantRuntime();
      goneRt.configure({ deps: verifyGone.deps, tickMs: 0, persistDebounceMs: 0 });
      goneRt.planCreativeShort({ sourceImage: "C:\\in.png", exportPath: "D:\\out\\v2.mp4" });
      const goneRun = goneRt.confirm();
      let goneSpins = 0;
      while (goneRt.getState().phase !== "selecting" && goneSpins < 400) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        goneSpins += 10;
      }
      const goneSel = goneRt.getState().selection;
      goneRt.choose(goneSel ? goneSel.candidates.slice(0, 1) : []);
      await Promise.race([goneRun, new Promise((resolve) => setTimeout(resolve, 3000))]);
      check(
        "运行时：收尾核验发现产物不见了→error（不假装完成）",
        goneRt.getState().phase === "error" &&
          String(goneRt.getState().error).includes("产物核验"),
        `${goneRt.getState().phase} ${goneRt.getState().error}`,
      );
      const goneRetry = await goneRt.retryFailedStep();
      check(
        "运行时：核验失败后「重试」不会说死胡同，而是告诉你去看产物/重新导出",
        goneRetry.ok === false && String(goneRetry.reason).includes("收尾核验"),
        String(goneRetry.reason).slice(0, 100),
      );

      const verifyBoom = makeDeps();
      // 单步核验（每次 1 个路径）正常；只有收尾的整体核验（一次多个路径）抛错。
      const boomSaved = new Set();
      verifyBoom.deps.pathExists = async (paths) => {
        if (paths.length > 1) throw new Error("IPC 断了");
        return paths.map((path) => !path.endsWith("v3.mp4") || boomSaved.has(path));
      };
      verifyBoom.deps.saveAs = async (_source, target) => {
        boomSaved.add(target);
        return target;
      };
      const boomRt = new AssistantRuntime();
      boomRt.configure({ deps: verifyBoom.deps, tickMs: 0, persistDebounceMs: 0 });
      boomRt.planCreativeShort({ sourceImage: "C:\\in.png", exportPath: "D:\\out\\v3.mp4" });
      const boomRun = boomRt.confirm();
      let boomSpins = 0;
      while (boomRt.getState().phase !== "selecting" && boomSpins < 400) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        boomSpins += 10;
      }
      const boomSel = boomRt.getState().selection;
      boomRt.choose(boomSel ? boomSel.candidates.slice(0, 1) : []);
      await Promise.race([boomRun, new Promise((resolve) => setTimeout(resolve, 3000))]);
      check(
        "运行时：核验本身出错→仍算完成，但回复明说「核验没跑成」（不冒充已核验）",
        boomRt.getState().phase === "done" &&
          boomRt.getState().reply.includes("核验没跑成") &&
          !boomRt.getState().reply.includes("已核验存在"),
        `${boomRt.getState().phase} ${boomRt.getState().reply}`,
      );
    }

    // 新计划不能继承上一个任务的候选选择：否则会静默拿旧图合成。
    {
      const fresh = makeDeps();
      const freshRt = new AssistantRuntime();
      freshRt.configure({ deps: fresh.deps, tickMs: 0 });
      freshRt.planCreativeShort({ sourceImage: "C:\\a.png", exportPath: "D:\\out\\a.mp4" });
      const firstRun = freshRt.confirm();
      let firstSpins = 0;
      while (freshRt.getState().phase !== "selecting" && firstSpins < 400) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        firstSpins += 10;
      }
      const firstSelection = freshRt.getState().selection;
      freshRt.choose(firstSelection ? firstSelection.candidates.slice(0, 1) : []);
      await Promise.race([firstRun, new Promise((resolve) => setTimeout(resolve, 2000))]);
      const afterFirst = { phase: freshRt.getState().phase, render: fresh.calls.render };

      freshRt.planCreativeShort({ sourceImage: "C:\\b.png", exportPath: "D:\\out\\b.mp4" });
      const secondRun = freshRt.confirm();
      let secondSpins = 0;
      while (freshRt.getState().phase !== "selecting" && secondSpins < 400) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        secondSpins += 10;
      }
      check(
        "运行时：新计划不继承旧候选选择（重新让用户挑，不静默拿旧图合成）",
        afterFirst.phase === "done" &&
          freshRt.getState().phase === "selecting" &&
          fresh.calls.render === 1,
        `first=${afterFirst.phase}/${afterFirst.render} second=${freshRt.getState().phase} render=${fresh.calls.render}`,
      );
      freshRt.cancel();
      await Promise.race([secondRun, new Promise((resolve) => setTimeout(resolve, 500))]);
    }

    // 审计写失败必须通知 UI，但不打断状态机。
    {
      const auditErrors = [];
      const auditFail = new AssistantRuntime();
      auditFail.configure({
        deps: makeDeps().deps,
        audit: async () => {
          throw new Error("磁盘满");
        },
        onAuditError: (message) => auditErrors.push(message),
        persistDebounceMs: 0,
      });
      auditFail.planCreativeShort({
        sourceImage: "C:\\in.png",
        exportPath: "D:\\out\\audit.mp4",
      });
      await new Promise((resolve) => setTimeout(resolve, 40));
      check(
        "运行时：审计写失败会通知 UI（不静默吞、不打断状态机）",
        auditErrors.length > 0 &&
          auditErrors[0].includes("磁盘满") &&
          auditFail.getState().phase === "awaiting-confirm",
        `errors=${auditErrors.length} phase=${auditFail.getState().phase}`,
      );
    }

    // 快照写失败同样要让人看见（否则用户以为重启能恢复）。
    {
      const persistErrors = [];
      const persistFail = new AssistantRuntime();
      persistFail.configure({
        deps: makeDeps().deps,
        persist: async () => {
          throw new Error("目录不可写");
        },
        onPersistError: (message) => persistErrors.push(message),
        persistDebounceMs: 0,
      });
      persistFail.planCreativeShort({
        sourceImage: "C:\\in.png",
        exportPath: "D:\\out\\persist.mp4",
      });
      await new Promise((resolve) => setTimeout(resolve, 40));
      check(
        "运行时：快照写失败会通知 UI（重启恢复风险可见，状态机不受影响）",
        persistErrors.length > 0 &&
          persistErrors[0].includes("目录不可写") &&
          persistFail.getState().phase === "awaiting-confirm",
        `errors=${persistErrors.length} phase=${persistFail.getState().phase}`,
      );
    }

    // Q2：提交成功后必须【立刻】落盘 jobId，不能等防抖——否则 submit 返回后瞬间被杀就丢 jobId。
    {
      const nowSnaps = [];
      const nowRuntime = new AssistantRuntime();
      nowRuntime.configure({
        deps: makeDeps().deps,
        persist: async (snapshot) => {
          nowSnaps.push(snapshot);
        },
        // 故意设成 60 秒：这条断言只有在「立即写」成立时才会通过。
        persistDebounceMs: 60000,
        tickMs: 0,
      });
      nowRuntime.planCreativeShort({
        sourceImage: "C:\\in.png",
        exportPath: "D:\\out\\now.mp4",
      });
      void nowRuntime.confirm().catch(() => undefined);
      // 轮询上限给到 5 秒：负载高时「提交 + 调度 + 落盘」可能超过 2 秒，之前见过一次瞬时红。
      // 这不影响断言强度——防抖被故意设成 60 秒，只有「立即写」才会在这 5 秒内出现带 jobId 的快照。
      for (let wait = 0; wait < 500; wait += 1) {
        const hit = nowSnaps.some(
          (snapshot) => Object.keys(snapshot.submittedJobs ?? {}).length > 0,
        );
        if (hit) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const withJobs = nowSnaps.filter(
        (snapshot) => Object.keys(snapshot.submittedJobs ?? {}).length > 0,
      );
      const ids = withJobs.length > 0 ? Object.values(withJobs[0].submittedJobs).flat() : [];
      check(
        "快照：提交 jobId 后立即落盘（不等 60 秒防抖，重启能按 ID 对账）",
        withJobs.length > 0 && ids.length > 0,
        JSON.stringify({ snaps: nowSnaps.length, withJobs: withJobs.length, ids }).slice(0, 200),
      );
    }

    // 面板收回再打开会再次 activate：不能拿旧快照覆盖内存里的新任务。
    {
      const restoredPlan = buildPlan([
        { skill: "image.edit", args: { sourceImage: "C:\\old.png", prompt: "旧", count: 1 } },
      ]);
      let restoreCalls = 0;
      const reopen = new AssistantRuntime();
      reopen.configure({
        deps: makeDeps().deps,
        restore: async () => {
          restoreCalls += 1;
          return {
            version: 1,
            savedAt: Date.now(),
            sessionId: "session-old",
            phase: "awaiting-confirm",
            plan: restoredPlan,
            currentStep: 0,
            results: [],
            artifacts: [],
            selection: null,
            conflict: null,
            reply: "旧计划",
            error: null,
          };
        },
      });
      const firstActivate = await reopen.activate();
      const firstPlanId = reopen.getState().plan?.planId;
      reopen.planCreativeShort({ sourceImage: "C:\\new.png", exportPath: "D:\\out\\new.mp4" });
      const newPlanId = reopen.getState().plan?.planId;
      const secondActivate = await reopen.activate();
      check(
        "运行时：activate 只恢复一次（面板重开不覆盖内存里的新任务）",
        firstActivate === true &&
          secondActivate === false &&
          restoreCalls === 1 &&
          typeof firstPlanId === "string" &&
          reopen.getState().plan?.planId === newPlanId &&
          newPlanId !== firstPlanId,
        `first=${firstActivate} second=${secondActivate} calls=${restoreCalls} plan=${newPlanId}`,
      );
    }

    // 导出冲突时「换个位置」：只改导出步 path 并续跑，不覆盖、不重新下单。
    {
      const saved = [];
      const savedFiles = new Set();
      const conflictDeps = makeDeps();
      // 原目标存在（触发冲突）；换的新路径在导出完成后才存在（收尾核验要能看到）。
      conflictDeps.deps.pathExists = async (paths) =>
        paths.map((path) => !path.endsWith("new.mp4") || savedFiles.has(path));
      conflictDeps.deps.saveAs = async (_source, target) => {
        saved.push(target);
        savedFiles.add(target);
        return target;
      };
      const conflictRt = new AssistantRuntime();
      conflictRt.configure({ deps: conflictDeps.deps, tickMs: 0, persistDebounceMs: 0 });
      conflictRt.planCreativeShort({
        sourceImage: "C:\\in.png",
        exportPath: "D:\\out\\old.mp4",
      });
      const conflictRun = conflictRt.confirm();
      let conflictSpins = 0;
      while (conflictRt.getState().phase !== "selecting" && conflictSpins < 400) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        conflictSpins += 10;
      }
      const conflictSelection = conflictRt.getState().selection;
      conflictRt.choose(conflictSelection ? conflictSelection.candidates.slice(0, 1) : []);
      await Promise.race([conflictRun, new Promise((resolve) => setTimeout(resolve, 2000))]);
      const conflictPhase = conflictRt.getState().phase;
      const conflictPath = conflictRt.getState().conflict?.path ?? "";
      const versionBefore = conflictRt.getState().plan?.version ?? 0;
      const changed = await conflictRt.changeConflictPath("D:\\out\\new.mp4");
      const versionAfter = conflictRt.getState().plan?.version ?? 0;
      const auditAfter = conflictRt.getState().audit.map((entry) => entry.text).join(" | ");
      check(
        "运行时：导出冲突可「换个位置」续跑（不覆盖、不重新下单）",
        conflictPhase === "clarification" &&
          conflictPath.endsWith("old.mp4") &&
          changed &&
          conflictRt.getState().phase === "done" &&
          saved.length === 1 &&
          saved[0].endsWith("new.mp4") &&
          conflictDeps.calls.submit === 1 &&
          versionAfter === versionBefore + 1 &&
          auditAfter.includes("用户改了导出位置"),
        `conflict=${conflictPhase}/${conflictPath} changed=${changed} phase=${conflictRt.getState().phase} saved=${saved.join(",")} v=${versionBefore}->${versionAfter}`,
      );
    }

    // 暂停中取消：等待中的暂停门要放行，状态落到 cancelled，不继续后续步骤。
    {
      const paused = makeDeps();
      paused.deps.sleep = () => new Promise((resolve) => setTimeout(resolve, 2));
      const pausedRuntime = new AssistantRuntime();
      pausedRuntime.configure({ deps: paused.deps, tickMs: 0 });
      pausedRuntime.planCreativeShort({
        sourceImage: "C:\\in.png",
        exportPath: "D:\\out\\paused.mp4",
      });
      const pausedRun = pausedRuntime.confirm();
      pausedRuntime.pause();
      await new Promise((resolve) => setTimeout(resolve, 15));
      const cancelledAt = Date.now();
      pausedRuntime.cancel();
      await Promise.race([
        pausedRun,
        new Promise((resolve) => setTimeout(resolve, 2000)),
      ]);
      check(
        "运行时：暂停后取消→放行暂停门并落到 cancelled（不继续合成）",
        pausedRuntime.getState().phase === "cancelled" &&
          paused.calls.render === 0 &&
          Date.now() - cancelledAt < 2000,
        `${pausedRuntime.getState().phase} render=${paused.calls.render}`,
      );
    }

    // 执行中取消：先进「正在取消」，当前步骤收尾后才变「已取消」（不谎报立刻停住）。
    let releaseSubmit = null;
    const slow = makeDeps({
      submitJob: () =>
        new Promise((resolve) => {
          releaseSubmit = () => resolve(["slow-1"]);
        }),
    });
    const slowRuntime = new AssistantRuntime();
    slowRuntime.configure({ deps: slow.deps, tickMs: 0 });
    slowRuntime.planCreativeShort({ sourceImage: "C:\\in.png", exportPath: "D:\\out\\slow.mp4" });
    const slowRun = slowRuntime.confirm();
    let slowSpins = 0;
    while (!releaseSubmit && slowSpins < 200) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      slowSpins += 5;
    }
    slowRuntime.cancel();
    const midPhase = slowRuntime.getState().phase;
    const planBefore = slowRuntime.getState().plan.planId;
    const replaced = slowRuntime.planCreativeShort({
      sourceImage: "C:\\other.png",
      exportPath: "D:\\out\\other.mp4",
    });
    check(
      "运行时：执行中不接受新计划（不覆盖正在跑的任务）",
      replaced === null && slowRuntime.getState().plan.planId === planBefore,
      `${String(replaced)} ${slowRuntime.getState().plan.planId === planBefore}`,
    );
    if (releaseSubmit) releaseSubmit();
    await slowRun;
    check(
      "运行时：执行中取消先进「正在取消」，步骤收尾后变「已取消」（诚实反馈）",
      midPhase === "cancelling" &&
        slowRuntime.getState().phase === "cancelled" &&
        slowRuntime.getState().cancelled,
      `${midPhase} → ${slowRuntime.getState().phase}`,
    );

    const empty = new AssistantRuntime();
    empty.planCreativeShort({ sourceImage: "C:\\in.png", exportPath: "D:\\out\\z.mp4" });
    await empty.confirm();
    check(
      "运行时：未配置执行能力→error 并说明（不假装在跑）",
      empty.getState().phase === "error" &&
        String(empty.getState().error).includes("deps"),
      `${empty.getState().phase} ${empty.getState().error}`,
    );
  } catch (error) {
    check("运行时：执行", false, String(error).slice(0, 220));
  }
}

// 8.13 拟人助理 M1：意图解析（规则版，纯函数）。
async function runAssistantIntentChecks() {
  try {
    const { parseAssistantIntent } = await import(
      new URL("../src/lib/assistant/intents.ts", import.meta.url).href
    );
    const desktop = "C:\\Users\\me\\Desktop";

    const full = parseAssistantIntent({
      text: "用这张图做三个变体，挑三张合成 15 秒短片加标题「云章测试」，导出到桌面",
      sourceImage: "C:\\in.png",
      desktopDir: desktop,
    });
    check(
      "意图：完整句解析成短片输入（时长/变体/挑几张/导出路径/标题）",
      full.kind === "creative-short" &&
        full.input.seconds === 15 &&
        full.input.variants === 3 &&
        full.input.pick === 3 &&
        full.input.title === "云章测试" &&
        full.input.exportPath.endsWith("云章短片.mp4"),
      JSON.stringify(full).slice(0, 220),
    );

    const noSource = parseAssistantIntent({
      text: "做个 15 秒短片导出到桌面",
      desktopDir: desktop,
    });
    check(
      "意图：缺引用图→incomplete 并说明缺什么",
      noSource.kind === "incomplete" && noSource.missing.some((item) => item.includes("引用图")),
      JSON.stringify(noSource).slice(0, 160),
    );

    const unknown = parseAssistantIntent({ text: "帮我把微信打开", sourceImage: "C:\\in.png" });
    check(
      "意图：认不出的请求→unknown，不硬凑(不假装听懂)",
      unknown.kind === "unknown" && unknown.reason.includes("短片"),
      JSON.stringify(unknown).slice(0, 160),
    );

    const tooLong = parseAssistantIntent({
      text: "用这张图做 90 秒短片导出到桌面",
      sourceImage: "C:\\in.png",
      desktopDir: desktop,
    });
    check(
      "意图：90 秒→按 60 秒上限并在要点里说明",
      tooLong.kind === "creative-short" &&
        tooLong.input.seconds === 60 &&
        tooLong.understood.some((item) => item.includes("上限")),
      JSON.stringify(tooLong).slice(0, 200),
    );

    const noExport = parseAssistantIntent({ text: "用这张图做个短片", sourceImage: "C:\\in.png" });
    check(
      "意图：没说导出位置→incomplete（不默认往哪写）",
      noExport.kind === "incomplete" && noExport.missing.some((item) => item.includes("导出位置")),
      JSON.stringify(noExport).slice(0, 160),
    );

    const five = parseAssistantIntent({
      text: "用这张图出五张，挑三张做 20 秒视频，导出到桌面",
      sourceImage: "C:\\in.png",
      desktopDir: desktop,
    });
    check(
      "意图：五张挑三按后端上限夹到 4 张（挑 3）",
      five.kind === "creative-short" && five.input.variants === 4 && five.input.pick === 3,
      JSON.stringify(five).slice(0, 160),
    );

    const empty = parseAssistantIntent({ text: "   " });
    check(
      "意图：空文本→incomplete 并说明没听到",
      empty.kind === "incomplete" && empty.reason.includes("没有听到"),
      JSON.stringify(empty),
    );
  } catch (error) {
    check("意图：执行", false, String(error).slice(0, 220));
  }
}

// 8.14 拟人助理 M1：录音能力探测（纯函数；环境缺失必须如实降级）。
async function runAssistantVoiceChecks() {
  try {
    const { pickMime, canRecord, micFromEnvironment, describeMic, MAX_RECORD_MS } = await import(
      new URL("../src/lib/assistant/voice-mime.ts", import.meta.url).href
    );
    check(
      "语音：单段录音有 120 秒上限（先截断，不让用户录到 12MB 才被拒）",
      MAX_RECORD_MS === 120_000,
      String(MAX_RECORD_MS),
    );
    check(
      "语音：无支持格式时返回空串（不硬塞一个浏览器不认的 mime）",
      pickMime(["audio/webm"], () => false) === "",
      pickMime(["audio/webm"], () => false),
    );
    check(
      "语音：按候选顺序选第一个支持的格式",
      pickMime(["audio/webm;codecs=opus", "audio/mp4"], (mime) => mime === "audio/mp4") ===
        "audio/mp4",
      pickMime(["audio/webm;codecs=opus", "audio/mp4"], (mime) => mime === "audio/mp4"),
    );
    check(
      "语音：缺麦克风或 MediaRecorder 时判为不可录音（面板据此降级为文字）",
      !canRecord({ hasMediaDevices: false, hasMediaRecorder: false }) &&
        !canRecord({ hasMediaDevices: true, hasMediaRecorder: false }) &&
        canRecord({ hasMediaDevices: true, hasMediaRecorder: true }),
      "ok",
    );
    check(
      "语音自检：无接口→不可用；已授权→已授权；未询问→未授权；未知→未知（都不冒充能用）",
      micFromEnvironment(false) === "unsupported" &&
        describeMic("unsupported").includes("不可用") &&
        describeMic(micFromEnvironment(true, "granted")) === "麦克风：已授权（可录音）" &&
        describeMic(micFromEnvironment(true, "prompt")).includes("未授权") &&
        describeMic("unknown").includes("未知"),
      [
        micFromEnvironment(false),
        micFromEnvironment(true, "granted"),
        micFromEnvironment(true, "prompt"),
      ].join(","),
    );
  } catch (error) {
    check("语音：执行", false, String(error).slice(0, 220));
  }
}

// 8.15 拟人助理 M1：画布整理桥（注册/转发/注销/未注册拒绝，纯模块）。
async function runAssistantCanvasChecks() {
  try {
    const { registerCanvasOpsHandler, applyCanvasOps, hasCanvasHandler } = await import(
      new URL("../src/lib/assistant/canvas-bridge.ts", import.meta.url).href
    );

    const missing = await applyCanvasOps("默认", []).then(
      () => "",
      (error) => String(error),
    );
    check(
      "画布桥：没有画布页时如实拒绝（不假装整理过）",
      !hasCanvasHandler() && missing.includes("画布页没有打开"),
      missing,
    );

    const calls = [];
    const unregister = registerCanvasOpsHandler(async (boardName, ops) => {
      calls.push([boardName, ops]);
      return "新增 1 个文本/提示词节点；自动布局 1 次";
    });
    const summary = await applyCanvasOps("默认", [{ type: "layout" }, { type: "addText", text: "你好" }]);
    check(
      "画布桥：注册后把 board+ops 原样转发给真实 action，并带回执行摘要（进审计不空话）",
      hasCanvasHandler() &&
        calls.length === 1 &&
        calls[0][0] === "默认" &&
        calls[0][1].length === 2 &&
        summary.includes("新增 1 个") &&
        summary.includes("自动布局"),
      `${JSON.stringify(calls).slice(0, 120)} ${summary}`,
    );

    unregister();
    check("画布桥：注销后回到未注册（不会调用已卸载页面的动作）", !hasCanvasHandler(), "ok");
  } catch (error) {
    check("画布桥：执行", false, String(error).slice(0, 220));
  }
}

// 8.16b 拟人助理：意图里的挑选规则（M2-3 计划级：显式说出规则 → 计划带 rule）。
async function runAssistantIntentRuleChecks() {
  try {
    const { parseAssistantIntent } = await import(
      new URL("../src/lib/assistant/intents.ts", import.meta.url).href
    );
    const base = { sourceImage: "C:\\in.png", desktopDir: "C:\\Users\\me\\Desktop" };
    const cases = [
      ["挑文件名带「tail」的三张做成 15 秒短片，导出到桌面", "文件名含「tail」"],
      ["做短片，文件名含 tail 挑出来，导出到桌面", "文件名含「tail」"],
      ["按顺序挑三张做 15 秒短片，导出到桌面", "按顺序"],
      ["挑前2张做 15 秒短片，导出到桌面", "前2张"],
    ];
    const results = cases.map(([text, expected]) => {
      const parsed = parseAssistantIntent({ text, ...base });
      return {
        text,
        expected,
        kind: parsed.kind,
        rule: parsed.kind === "creative-short" ? parsed.input.pickRule : null,
        understood: parsed.kind === "creative-short" ? parsed.understood.join("/") : "",
      };
    });
    check(
      "规则意图：显式挑选规则进计划输入（引号/ASCII/按顺序/前N张），understood 说明授权语义",
      results.every((item) => item.kind === "creative-short" && item.rule === item.expected) &&
        results.every((item) => item.understood.includes("授权")),
      JSON.stringify(results.map((item) => ({ rule: item.rule, expected: item.expected }))),
    );
    const noRule = parseAssistantIntent({
      text: "做 15 秒短片，导出到桌面",
      ...base,
    });
    check(
      "规则意图：没说规则 → input 不带 pickRule（手挑不变）",
      noRule.kind === "creative-short" && noRule.input.pickRule === undefined,
      String(noRule.kind),
    );

    // 画布整理意图（M2-5 可达性）：用户终于有生产入口了。
    const organize = parseAssistantIntent({ text: "帮我把画布整理一下", ...base });
    const organizeAdd = parseAssistantIntent({
      text: "画布加一个文本节点写「便签」，再整理一下",
      ...base,
    });
    const notCanvas = parseAssistantIntent({ text: "把思绪整理一下", ...base });
    check(
      "规则意图：整理画布 → canvas-organize（layout）；加节点写法提取 addText；无关「整理」不中",
      organize.kind === "canvas-organize" &&
        JSON.stringify(organize.ops) === JSON.stringify([{ type: "layout" }]) &&
        organizeAdd.kind === "canvas-organize" &&
        JSON.stringify(organizeAdd.ops) ===
          JSON.stringify([{ type: "addText", text: "便签" }, { type: "layout" }]) &&
        notCanvas.kind === "unknown",
      JSON.stringify({
        organize: organize.kind === "canvas-organize" ? organize.ops : organize.kind,
        organizeAdd: organizeAdd.kind === "canvas-organize" ? organizeAdd.ops : organizeAdd.kind,
        notCanvas: notCanvas.kind,
      }),
    );
  } catch (error) {
    check("规则意图：挑选规则执行", false, String(error).slice(0, 220));
  }
}

// 8.17 拟人助理 M1：模型版意图（注入假模型；失败必须回落规则并说明）。
async function runAssistantModelIntentChecks() {
  try {
    const { parseIntentWithModel } = await import(
      new URL("../src/lib/assistant/intent-model.ts", import.meta.url).href
    );
    const { parseAssistantIntent } = await import(
      new URL("../src/lib/assistant/intents.ts", import.meta.url).href
    );
    const base = {
      text: "用这张图做 20 秒短片，3 张挑 2 张，导出到桌面",
      sourceImage: "C:\\in.png",
      desktopDir: "C:\\Users\\me\\Desktop",
    };

    // 拿不到桌面路径时必须如实说「稍后选保存位置」，不许编一个桌面路径。
    const noDesktop = parseAssistantIntent({
      text: "用这张图做 15 秒短片，导出到桌面",
      sourceImage: "C:\\in.png",
      desktopDir: null,
    });
    check(
      "规则意图：没有桌面路径时不编路径（如实说稍后选保存位置）",
      noDesktop.kind === "incomplete" &&
        noDesktop.missing.some((item) => item.includes("桌面") || item.includes("导出位置")),
      JSON.stringify(noDesktop).slice(0, 200),
    );

    const ok = await parseIntentWithModel(base, {
      complete: async () => ({
        text: '```json\n{"kind":"creative-short","seconds":20,"variants":3,"pick":2,"title":"测试","wantsDesktop":true}\n```',
      }),
    });
    check(
      "模型意图：合法 JSON（含围栏）走模型且参数生效",
      ok.via === "model" &&
        ok.intent.kind === "creative-short" &&
        ok.intent.input.seconds === 20 &&
        ok.intent.input.pick === 2 &&
        ok.intent.input.exportPath.endsWith("云章短片.mp4"),
      JSON.stringify(ok).slice(0, 200),
    );

    const none = await parseIntentWithModel(base, { complete: async () => null });
    check(
      "模型意图：没配置对话模型→回落规则并标注原因",
      none.via === "rules" && !!none.note && none.intent.kind === "creative-short",
      `${none.via} ${none.note}`,
    );

    const bad = await parseIntentWithModel(base, {
      complete: async () => ({ text: "抱歉，我不知道你在说什么" }),
    });
    check(
      "模型意图：非 JSON→回落规则（不崩、不当成听不懂）",
      bad.via === "rules" && !!bad.note && bad.intent.kind === "creative-short",
      `${bad.via} ${bad.note}`,
    );

    const thrown = await parseIntentWithModel(base, {
      complete: async () => {
        throw new Error("HTTP 500");
      },
    });
    check(
      "模型意图：调用失败→回落规则并带原因",
      thrown.via === "rules" && String(thrown.note).includes("HTTP 500"),
      String(thrown.note),
    );

    const unknown = await parseIntentWithModel(base, {
      complete: async () => ({ text: '{"kind":"unknown"}' }),
    });
    check(
      "模型意图：unknown 照实返回（不硬凑成短片）",
      unknown.via === "model" && unknown.intent.kind === "unknown",
      JSON.stringify(unknown.intent),
    );

    const missing = await parseIntentWithModel(
      { ...base, sourceImage: "" },
      {
        complete: async () => ({
          text: '{"kind":"creative-short","seconds":15,"wantsDesktop":true}',
        }),
      },
    );
    check(
      "模型意图：缺引用图仍 incomplete（模型也不能替用户编）",
      missing.intent.kind === "incomplete" &&
        missing.intent.missing.some((item) => item.includes("引用图")),
      JSON.stringify(missing.intent).slice(0, 160),
    );
  } catch (error) {
    check("模型意图：执行", false, String(error).slice(0, 220));
  }
}

// 8.18 拟人助理：任务快照持久化与恢复（重启不丢上下文、不自动重跑）。
async function runAssistantPersistenceChecks() {
  try {
    const { serializeSession, parseSession, restorePhase, RESUMABLE_PHASES, SESSION_SNAPSHOT_VERSION } = await import(
      new URL("../src/lib/assistant/session-format.ts", import.meta.url).href
    );
    const { AssistantRuntime } = await import(
      new URL("../src/lib/assistant/runtime.ts", import.meta.url).href
    );
    const { planCreativeShort, buildPlan } = await import(
      new URL("../src/lib/assistant/skills.ts", import.meta.url).href
    );

    const plan = planCreativeShort({
      sourceImage: "C:\\in.png",
      exportPath: "D:\\out\\short.mp4",
    });
    const snapshot = {
      version: SESSION_SNAPSHOT_VERSION,
      savedAt: Date.now(),
      sessionId: "session-test-1",
      phase: "awaiting-confirm",
      plan,
      currentStep: 0,
      results: [],
      selection: null,
      reply: "等你确认",
      error: null,
    };
    check(
      "快照：序列化/解析往返一致",
      parseSession(serializeSession(snapshot))?.plan?.planId === plan.planId,
      "roundtrip",
    );
    check(
      "快照：版本不符/坏 JSON 一律拒绝（不猜不迁移）",
      parseSession(JSON.stringify({ ...snapshot, version: 0 })) === null &&
        parseSession("{bad") === null,
      "reject",
    );
    const dirty = parseSession(
      JSON.stringify({
        ...snapshot,
        phase: "awaiting-confirm",
        plan: null,
        results: [{ bad: true }, "x"],
        artifacts: [{ stepId: "step-1" }, { stepId: "step-2", paths: [1, "C:\\a.png"] }],
        selection: { stepId: "step-1" },
        conflict: { stepId: "step-1" },
      }),
    );
    check(
      "快照：坏 results/artifacts/selection/conflict 会被清洗（不让面板崩、不误覆盖）",
      dirty !== null &&
        dirty.results.length === 0 &&
        dirty.artifacts?.length === 1 &&
        dirty.artifacts[0].paths[0] === "C:\\a.png" &&
        dirty.selection === null &&
        dirty.conflict === null,
      JSON.stringify({
        results: dirty?.results.length,
        artifacts: dirty?.artifacts,
        selection: dirty?.selection,
        conflict: dirty?.conflict,
      }).slice(0, 200),
    );
    // 澄清态：重启后要接着显示「我在问什么」；以前没进 RESUMABLE_PHASES，导致快照不写、重启回到更早状态。
    const clarifySnapshot = {
      ...snapshot,
      phase: "clarification",
      reply: "模型判断这不是「做短片」的请求",
    };
    const clarifyStrategy = restorePhase(clarifySnapshot);
    check(
      "快照：澄清态可恢复且保留原问题（note 不覆盖 reply）",
      clarifyStrategy?.phase === "clarification" &&
        clarifyStrategy?.note === null &&
        RESUMABLE_PHASES.has("clarification"),
      JSON.stringify({ strategy: clarifyStrategy, inSet: RESUMABLE_PHASES.has("clarification") }).slice(0, 160),
    );
    {
      // 澄清态往往没有计划：必须仍然落盘（否则重启读回更早的状态）。
      const noPlanPuts = [];
      const noPlanRuntime = new AssistantRuntime();
      noPlanRuntime.configure({
        persist: async (snapshot) => {
          noPlanPuts.push(snapshot);
          return true;
        },
        persistDebounceMs: 0,
        tickMs: 0,
      });
      noPlanRuntime.clarify("模型判断这不是「做短片」的请求");
      check(
        "快照：澄清态即使没有计划也会落盘（phase/reply 都在）",
        noPlanPuts.some(
          (snapshot) =>
            snapshot.phase === "clarification" &&
            snapshot.plan === null &&
            snapshot.reply === "模型判断这不是「做短片」的请求",
        ),
        JSON.stringify({ puts: noPlanPuts.length, last: noPlanPuts.at(-1)?.phase }).slice(0, 160),
      );
    }
    {
      const clarifyRuntime = new AssistantRuntime();
      clarifyRuntime.configure({
        restore: async () => clarifySnapshot,
        persist: async () => true,
        tickMs: 0,
      });
      const restored = await clarifyRuntime.activate();
      check(
        "快照：运行时恢复澄清态（不自动执行，问题原样显示）",
        restored === true &&
          clarifyRuntime.getState().phase === "clarification" &&
          clarifyRuntime.getState().reply === "模型判断这不是「做短片」的请求",
        JSON.stringify({
          restored,
          phase: clarifyRuntime.getState().phase,
          reply: clarifyRuntime.getState().reply,
        }).slice(0, 180),
      );
    }
    check(
      "快照：执行中被中断→recoverable（不自动重跑）；等确认→原样恢复",
      restorePhase({ ...snapshot, phase: "executing" })?.phase === "recoverable" &&
        restorePhase({ ...snapshot, phase: "awaiting-confirm" })?.phase === "awaiting-confirm",
      JSON.stringify([
        restorePhase({ ...snapshot, phase: "executing" }),
        restorePhase({ ...snapshot, phase: "awaiting-confirm" }),
      ]).slice(0, 160),
    );
    // 挑选态恢复：候选是已付费的结果，别逼用户重跑出图。
    const pickingSnapshot = {
      ...snapshot,
      phase: "selecting",
      selection: { stepId: "step-2", candidates: ["C:\\a.png", "C:\\b.png"], limit: 3, chosen: [] },
    };
    check(
      "快照：挑选态恢复回 selecting（候选还在就不重新出图）；候选丢失才降级 recoverable",
      restorePhase(pickingSnapshot)?.phase === "selecting" &&
        restorePhase(pickingSnapshot)?.note?.includes("不会重新出图") === true &&
        restorePhase({ ...pickingSnapshot, selection: null })?.phase === "recoverable",
      JSON.stringify([
        restorePhase(pickingSnapshot),
        restorePhase({ ...pickingSnapshot, selection: null }),
      ]).slice(0, 200),
    );
    // 恢复进 selecting 之后，挑选门必须重新挂上：否则面板有候选、点「继续」却没反应（真机踩到的死胡同）。
    const restoredCalls = { submit: 0 };
    const restoredRuntime = new AssistantRuntime();
    restoredRuntime.configure({
      deps: {
        submitJob: async () => {
          restoredCalls.submit += 1;
          return { id: "j-restore" };
        },
        queryJobs: async () => [],
        renderVideo: async () => ({ path: "C:\\out.mp4" }),
        saveAs: async () => "C:\\final.mp4",
        now: () => Date.now(),
        sleep: () => Promise.resolve(),
      },
      tickMs: 0,
      restore: async () => ({
        version: SESSION_SNAPSHOT_VERSION,
        savedAt: Date.now(),
        sessionId: "session-restore-picking",
        phase: "selecting",
        plan,
        currentStep: 1,
        results: [{ stepId: plan.items[0].id, ok: true, detail: "done" }],
        artifacts: [
          {
            stepId: plan.items[0].id,
            paths: ["C:\\a.png", "C:\\b.png", "C:\\c.png", "C:\\d.png"],
            detail: "x",
          },
        ],
        selection: {
          stepId: plan.items[1].id,
          candidates: ["C:\\a.png", "C:\\b.png", "C:\\c.png", "C:\\d.png"],
          limit: 3,
          chosen: [],
        },
        conflict: null,
        reply: "",
        error: null,
        submittedJobs: {},
      }),
    });
    const restoredOk = await restoredRuntime.activate();
    const restoredPhase = restoredRuntime.getState().phase;
    const restoredCandidates = restoredRuntime.getState().selection?.candidates?.length ?? 0;
    const restoredChosen = restoredRuntime.choose(["C:\\a.png", "C:\\b.png", "C:\\c.png"]);
    await new Promise((resolve) => setTimeout(resolve, 120));
    check(
      "快照：恢复挑选态后「继续」可用（重新挂上挑选门，且不重新出图）",
      restoredOk &&
        restoredPhase === "selecting" &&
        restoredCandidates === 4 &&
        restoredChosen &&
        restoredCalls.submit === 0,
      JSON.stringify({
        restoredOk,
        restoredPhase,
        restoredCandidates,
        restoredChosen,
        submit: restoredCalls.submit,
      }).slice(0, 200),
    );
    // Q6-b：源图大小判断是纯函数（真拦截在 kernel；这里保证「提示文案」与边界一致）。
    {
      const {
        MAX_SOURCE_IMAGE_BYTES,
        isSourceImageTooLarge,
        describeSourceImageSize,
        formatMegaBytes,
      } = await import(new URL("../src/lib/assistant/source-image.ts", import.meta.url).href);
      const over = MAX_SOURCE_IMAGE_BYTES + 1;
      const text = describeSourceImageSize(over) ?? "";
      check(
        "源图大小：20MB 边界（等于放行、+1 字节提示）、未知不拦、文案含实际值/上限/建议",
        MAX_SOURCE_IMAGE_BYTES === 20 * 1024 * 1024 &&
          !isSourceImageTooLarge(MAX_SOURCE_IMAGE_BYTES) &&
          isSourceImageTooLarge(over) &&
          describeSourceImageSize(MAX_SOURCE_IMAGE_BYTES) === null &&
          describeSourceImageSize(null) === null &&
          describeSourceImageSize(Number.NaN) === null &&
          text.includes(formatMegaBytes(over)) &&
          text.includes("字节") &&
          text.includes("超过上限") &&
          text.includes("压缩"),
        JSON.stringify({ over: formatMegaBytes(over), text }).slice(0, 220),
      );
    }
    // 画布整理不能被模型的 unknown 吞掉（真机踩过：magpie 开着时永远到不了 canvas 分支）。
    {
      const { parseIntentWithModel } = await import(
        new URL("../src/lib/assistant/intent-model.ts", import.meta.url).href
      );
      const modelUnknown = { complete: async () => ({ text: '{"kind":"unknown"}' }) };
      const canvasIntent = await parseIntentWithModel(
        { text: "把画布整理一下", sourceImage: null, desktopDir: null },
        modelUnknown,
      );
      const otherIntent = await parseIntentWithModel(
        { text: "今天天气怎么样", sourceImage: null, desktopDir: null },
        modelUnknown,
      );
      check(
        "意图：模型回 unknown 时画布整理仍走规则识别（不被吞），无关请求仍是 unknown",
        canvasIntent.intent.kind === "canvas-organize" &&
          canvasIntent.via === "rules" &&
          (canvasIntent.intent.ops ?? []).some((op) => op.type === "layout") &&
          otherIntent.intent.kind === "unknown",
        JSON.stringify({
          canvas: canvasIntent.intent.kind,
          via: canvasIntent.via,
          other: otherIntent.intent.kind,
        }).slice(0, 200),
      );
    }
    // 两处上限必须一致：TS 决定「选图时提示什么」，Rust 决定「执行时拦什么」。
    // 漂移的话会出现「界面说 20MB、内核实际放 25MB」这种自相矛盾，所以锁一下常量。
    {
      const { readFileSync } = await import("node:fs");
      const rustPath = new URL("../../../crates/yz-kernel/src/provider.rs", import.meta.url);
      const rust = readFileSync(rustPath, "utf8");
      const match = /pub const MAX_SOURCE_IMAGE_BYTES: u64 = (\d+) \* (\d+) \* (\d+);/.exec(rust);
      const rustBytes = match
        ? Number(match[1]) * Number(match[2]) * Number(match[3])
        : Number.NaN;
      const { MAX_SOURCE_IMAGE_BYTES } = await import(
        new URL("../src/lib/assistant/source-image.ts", import.meta.url).href
      );
      check(
        "源图大小：TS 提示阈值与 kernel 硬上限一致（20MB，防两边漂移）",
        rustBytes === MAX_SOURCE_IMAGE_BYTES && MAX_SOURCE_IMAGE_BYTES === 20 * 1024 * 1024,
        JSON.stringify({
          rust: match?.[0] ?? "未匹配",
          rustBytes,
          ts: MAX_SOURCE_IMAGE_BYTES,
        }).slice(0, 200),
      );
    }
    // 转写失败文案只补一次前缀（真机踩过：「转写失败：转写失败（录音已保留）：…」）。
    {
      const voiceRuntime = new AssistantRuntime();
      voiceRuntime.configure({ tickMs: 0 });
      voiceRuntime.transcribeFailed("转写失败（录音已保留）：语音服务没有返回转写文本");
      const doubled = voiceRuntime.getState().reply;
      voiceRuntime.transcribeFailed("网络断了");
      const plain = voiceRuntime.getState().reply;
      check(
        "文案：转写失败不叠前缀（已有「转写失败」就不再补，普通错误补一次）",
        doubled === "转写失败（录音已保留）：语音服务没有返回转写文本" &&
          plain === "转写失败：网络断了",
        JSON.stringify({ doubled, plain }).slice(0, 200),
      );
    }
    check(
      "快照：空闲置快照不会被恢复；已取消快照恢复为 cancelled（不误判为可恢复）",
      restorePhase({ ...snapshot, phase: "idle", plan: null }) === null &&
        restorePhase({ ...snapshot, phase: "cancelled" })?.phase === "cancelled",
      JSON.stringify([
        restorePhase({ ...snapshot, phase: "idle", plan: null }),
        restorePhase({ ...snapshot, phase: "cancelled" }),
      ]).slice(0, 160),
    );

    // 取消/新任务必须写快照覆盖旧计划，否则重启会读回已作废任务。
    const overwriteSnapshots = [];
    const overwrite = new AssistantRuntime();
    overwrite.configure({
      deps: {},
      persist: async (value) => {
        overwriteSnapshots.push(value);
        return true;
      },
      persistDebounceMs: 0,
    });
    overwrite.planCreativeShort({ sourceImage: "C:\\in.png", exportPath: "D:\\out\\w.mp4" });
    overwrite.reset();
    const idleSnapshot = overwriteSnapshots.at(-1);
    check(
      "快照：新任务/重置会写空闲快照覆盖旧计划（plan=null）",
      idleSnapshot.phase === "idle" && idleSnapshot.plan === null,
      JSON.stringify({ phase: idleSnapshot?.phase, plan: idleSnapshot?.plan }),
    );

    const restored = new AssistantRuntime();
    restored.configure({
      deps: {},
      restore: async () => snapshot,
      persistDebounceMs: 0,
    });
    const activated = await restored.activate();
    check(
      "运行时：启动能读回上次计划（planId 一致、停在等确认）",
      activated &&
        restored.getState().plan?.planId === plan.planId &&
        restored.getState().phase === "awaiting-confirm",
      `${activated} ${restored.getState().phase}`,
    );

    const persisted = [];
    const live = new AssistantRuntime();
    live.configure({
      deps: {},
      persist: async (value) => {
        persisted.push(value);
        return true;
      },
      persistDebounceMs: 0,
    });
    live.planCreativeShort({ sourceImage: "C:\\in.png", exportPath: "D:\\out\\p.mp4" });
    check(
      "运行时：计划生成后写快照（含 planId 与会话 id）",
      persisted.length >= 1 &&
        persisted[0].plan?.planId &&
        persisted[0].sessionId === live.getState().sessionId,
      `${persisted.length} ${persisted[0]?.phase}`,
    );
    check(
      "运行时：审计条目带 sessionId/taskId（可回溯）",
      live.getState().audit.length > 0 &&
        live.getState().audit[0].sessionId === live.getState().sessionId &&
        live.getState().audit[0].taskId === live.getState().plan?.taskId,
      JSON.stringify(live.getState().audit[0]).slice(0, 160),
    );
  } catch (error) {
    check("快照：执行", false, String(error).slice(0, 220));
  }
}

// 8.18b 拟人助理：重启对账（先查已提交 job 的真实状态再决定展示；不自动重跑、不重复下单）。
async function runAssistantReconcileChecks() {
  const sleepLocal = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    const { AssistantRuntime } = await import(
      new URL("../src/lib/assistant/runtime.ts", import.meta.url).href
    );
    const { planCreativeShort, buildPlan } = await import(
      new URL("../src/lib/assistant/skills.ts", import.meta.url).href
    );
    const { parseSession, serializeSession, SESSION_SNAPSHOT_VERSION } = await import(
      new URL("../src/lib/assistant/session-format.ts", import.meta.url).href
    );

    const plan = planCreativeShort({ sourceImage: "C:\\in.png", exportPath: "D:\\out\\short.mp4" });
    const makeSnapshot = (submittedJobs) => ({
      version: SESSION_SNAPSHOT_VERSION,
      savedAt: Date.now(),
      sessionId: "s-reconcile",
      phase: "executing",
      plan,
      currentStep: 0,
      results: [],
      selection: null,
      reply: "",
      error: null,
      submittedJobs,
    });
    const makeDeps = (status, calls) => ({
      queryJobs: async (ids) =>
        ids.map((id) => ({
          id,
          found: true,
          job: {
            id,
            status,
            resultPath: status === "完成" ? `C:\\out\\${id}.png` : null,
            message: status === "失败" ? "上游 500" : null,
          },
          note: null,
        })),
      submitJob: async () => {
        calls.submit += 1;
        return ["j-new"];
      },
      renderVideo: async () => {
        calls.render += 1;
        return { path: "C:\\out\\v.mp4" };
      },
      saveAs: async (_source, target) => target,
      sleep: sleepLocal,
      now: () => Date.now(),
    });

    // 快照：submittedJobs 往返保留；坏形状丢弃（不猜）。
    const roundtrip = parseSession(serializeSession(makeSnapshot({ "step-1": ["j1", "j2"] })));
    const badShape = parseSession(
      serializeSession(makeSnapshot({ "step-1": "不是数组" })),
    );
    check(
      "助理重启对账：快照 submittedJobs 往返保留、坏形状丢弃",
      roundtrip?.submittedJobs?.["step-1"]?.join(",") === "j1,j2" &&
        badShape !== null &&
        Object.keys(badShape?.submittedJobs ?? {}).length === 0,
      `${JSON.stringify(roundtrip?.submittedJobs)} ${JSON.stringify(badShape?.submittedJobs)}`,
    );

    // ① job 已完成：对账后标成已完成、停在等确认；确认后从下一步继续（出图步不重复下单）。
    {
      const calls = { submit: 0, render: 0 };
      const rt = new AssistantRuntime();
      rt.configure({
        deps: makeDeps("完成", calls),
        restore: async () => makeSnapshot({ "step-1": ["j1", "j2"] }),
        persistDebounceMs: 0,
      });
      const activated = await rt.activate();
      const st = rt.getState();
      check(
        "助理重启对账：job 已完成 → 该步标完成、停在等确认（不自动跑）",
        activated &&
          st.phase === "awaiting-confirm" &&
          st.results.some((r) => r.stepId === "step-1" && r.ok) &&
          st.reply.includes("不会重复下单"),
        `${activated} ${st.phase} ${JSON.stringify(st.results)}`,
      );
      const confirmPromise = rt.confirm();
      for (let i = 0; i < 50 && rt.getState().phase !== "selecting"; i += 1) {
        await sleepLocal(10);
      }
      const selecting = rt.getState();
      check(
        "助理重启对账：确认后不重复下单（submit=0），候选=对账核到的产物",
        calls.submit === 0 &&
          selecting.selection !== null &&
          JSON.stringify(selecting.selection.candidates) ===
            JSON.stringify(["C:\\out\\j1.png", "C:\\out\\j2.png"]),
        `submit=${calls.submit} ${JSON.stringify(selecting.selection?.candidates)}`,
      );
      rt.cancel();
      await confirmPromise;
      check(
        "助理重启对账：挑选中取消直接收尾（idle、无重复下单/合成）",
        rt.getState().phase === "idle" && calls.submit === 0 && calls.render === 0,
        `${rt.getState().phase} submit=${calls.submit} render=${calls.render}`,
      );

      // ①b 恢复→接管→进挑选→挑完→跑完 整链：对账接管的产物直接喂给后续步骤（不重复下单）。
      {
        const calls = { submit: 0, render: 0, save: 0 };
        const savedPaths = new Set();
        const rt = new AssistantRuntime();
        rt.configure({
          deps: {
            ...makeDeps("完成", calls),
            dirExists: async () => true,
            // 只认 C:\out 下的产物 + saveAs「落过盘」的目标；其余（导出前）如实不存在。
            pathExists: async (paths) =>
              paths.map((path) => path.startsWith("C:\\out") || savedPaths.has(path)),
            saveAs: async (_source, target) => {
              calls.save += 1;
              savedPaths.add(target);
              return target;
            },
          },
          restore: async () => makeSnapshot({ "step-1": ["j1", "j2"] }),
          persistDebounceMs: 0,
        });
        await rt.activate();
        const confirmPromise = rt.confirm();
        for (let i = 0; i < 50 && rt.getState().phase !== "selecting"; i += 1) {
          await sleepLocal(10);
        }
        const candidates = rt.getState().selection?.candidates ?? [];
        const chosen = rt.choose(candidates.slice(0, 2));
        await confirmPromise;
        const st = rt.getState();
        const okCount = st.results.filter((item) => item.ok).length;
        check(
          "助理重启对账：恢复→接管→挑选→跑完整链（submit=0、成片与导出落地、3 步全成）",
          chosen &&
            st.phase === "done" &&
            okCount === 3 &&
            calls.submit === 0 &&
            calls.render === 1 &&
            calls.save === 1 &&
            (st.artifacts ?? []).length >= 2,
          `${st.phase} ok=${okCount} submit=${calls.submit} render=${calls.render} save=${calls.save} error=${st.error} tail=${JSON.stringify(st.audit.slice(-3).map((entry) => entry.kind + ":" + entry.text.slice(0, 40)))}`,
        );
      }

      // ①c 计划级挑选规则：确认计划即授权 → 选择点自动按规则挑（审计带「计划级规则」），
      // 不命中回落手挑（停在 selecting）。
      {
        const planWithRule = planCreativeShort({
          sourceImage: "C:\\in.png",
          exportPath: "D:\\out\\short.mp4",
          pickRule: "文件名含「j1」",
        });
        const compose = planWithRule.items.find((item) => item.skill === "video.compose");
        check(
          "计划级挑选规则：planCreativeShort 把 rule 写进合成步、summary 提示授权语义",
          typeof compose?.args?.rule === "string" && compose.args.rule.includes("j1") &&
            compose.summary.includes("规则") && compose.summary.includes("授权"),
          JSON.stringify({ rule: compose?.args?.rule, summary: compose?.summary }),
        );

        const makeRuleDeps = () => {
          const calls = { submit: 0, render: 0, save: 0 };
          const savedPaths = new Set();
          return {
            calls,
            deps: {
              ...makeDeps("完成", calls),
              dirExists: async () => true,
              pathExists: async (paths) =>
                paths.map((path) => path.startsWith("C:\\out") || savedPaths.has(path)),
              saveAs: async (_source, target) => {
                calls.save += 1;
                savedPaths.add(target);
                return target;
              },
            },
          };
        };

        const ruleCalls = makeRuleDeps();
        const rt = new AssistantRuntime();
        rt.configure({
          deps: ruleCalls.deps,
          restore: async () => ({ ...makeSnapshot({ "step-1": ["j1", "j2"] }), plan: planWithRule }),
          persistDebounceMs: 0,
        });
        await rt.activate();
        await rt.confirm();
        const st = rt.getState();
        const selectEntry = st.audit.find(
          (entry) => entry.kind === "select" && entry.text.includes("计划级规则"),
        );
        check(
          "计划级挑选规则：选择点自动按规则挑、审计写明「计划级规则」、跑完不重复下单",
          st.phase === "done" &&
            st.results.filter((item) => item.ok).length === 3 &&
            ruleCalls.calls.submit === 0 &&
            selectEntry !== undefined &&
            selectEntry.text.includes("j1.png"),
          `${st.phase} submit=${ruleCalls.calls.submit} select=${JSON.stringify(st.audit.filter((entry) => entry.kind === "select").map((entry) => entry.text.slice(0, 90)))}`,
        );

        // 规则不命中 → 回落手挑（停在 selecting）。
        const planMiss = planCreativeShort({
          sourceImage: "C:\\in.png",
          exportPath: "D:\\out\\short.mp4",
          pickRule: "文件名含「不存在的」",
        });
        const missDeps = makeRuleDeps();
        const missRt = new AssistantRuntime();
        missRt.configure({
          deps: missDeps.deps,
          restore: async () => ({ ...makeSnapshot({ "step-1": ["j1", "j2"] }), plan: planMiss }),
          persistDebounceMs: 0,
        });
        await missRt.activate();
        const missConfirm = missRt.confirm();
        for (let i = 0; i < 50 && missRt.getState().phase !== "selecting"; i += 1) {
          await sleepLocal(10);
        }
        const missState = missRt.getState();
        missRt.cancel();
        await missConfirm;
        check(
          "计划级挑选规则：规则不命中 → 回落手挑（selecting + 如实说明）",
          missState.phase === "selecting" &&
            missState.audit.some((entry) => entry.text.includes("没命中")),
          `${missState.phase}`,
        );
      }
    }

    // ② job 还在跑：recoverable + 引导继续跟踪（不自动重跑）。
    {
      const calls = { submit: 0, render: 0 };
      const rt = new AssistantRuntime();
      rt.configure({
        deps: makeDeps("运行中", calls),
        restore: async () => makeSnapshot({ "step-1": ["j1"] }),
        persistDebounceMs: 0,
      });
      await rt.activate();
      const st = rt.getState();
      check(
        "助理重启对账：job 还在跑 → recoverable + 继续跟踪（不重新下单）",
        st.phase === "recoverable" &&
          st.reply.includes("继续跟踪") &&
          st.reply.includes("不要重新下单") &&
          calls.submit === 0,
        `${st.phase} ${st.reply}`,
      );
    }

    // ③ job 失败：recoverable + 失败原因可见。
    {
      const rt = new AssistantRuntime();
      rt.configure({
        deps: makeDeps("失败", { submit: 0, render: 0 }),
        restore: async () => makeSnapshot({ "step-1": ["j1"] }),
        persistDebounceMs: 0,
      });
      await rt.activate();
      const st = rt.getState();
      check(
        "助理重启对账：job 失败 → recoverable + 原因上屏",
        st.phase === "recoverable" && (st.error ?? "").includes("上游 500"),
        `${st.phase} ${st.error}`,
      );
    }

    // ④ 没记录 jobId / 队列里查不到：保持保守提示（去任务页对账）。
    {
      const calls = { submit: 0, render: 0 };
      const noIds = new AssistantRuntime();
      noIds.configure({
        deps: makeDeps("完成", calls),
        restore: async () => makeSnapshot(undefined),
        persistDebounceMs: 0,
      });
      await noIds.activate();
      const notFound = new AssistantRuntime();
      notFound.configure({
        deps: {
          ...makeDeps("完成", calls),
          queryJobs: async (ids) =>
            ids.map((id) => ({ id, found: false, job: null, note: "没有这条" })),
        },
        restore: async () => makeSnapshot({ "step-1": ["j-gone"] }),
        persistDebounceMs: 0,
      });
      await notFound.activate();
      check(
        "助理重启对账：没记录/查不到 job → 保守提示对账（不瞎标完成）",
        noIds.getState().phase === "recoverable" &&
          noIds.getState().reply.includes("对账") &&
          notFound.getState().phase === "recoverable" &&
          notFound.getState().reply.includes("对账") &&
          calls.submit === 0,
        `${noIds.getState().phase}/${notFound.getState().phase}`,
      );
    }

    // ⑤ 任务显示「完成」但没有产物路径：不许标完成（下游会拿空产物），如实对账失败。
    {
      const rt = new AssistantRuntime();
      rt.configure({
        deps: {
          ...makeDeps("完成", { submit: 0, render: 0 }),
          queryJobs: async (ids) =>
            ids.map((id) => ({
              id,
              found: true,
              job: { id, status: "完成", resultPath: null, message: null },
              note: null,
            })),
        },
        restore: async () => makeSnapshot({ "step-1": ["j1"] }),
        persistDebounceMs: 0,
      });
      await rt.activate();
      const st = rt.getState();
      check(
        "助理重启对账：完成但没产物路径 → 不标完成，如实对账失败",
        st.phase === "recoverable" &&
          !st.results.some((r) => r.ok) &&
          (st.error ?? "").includes("产物路径"),
        `${st.phase} ${st.error}`,
      );
    }

    // ⑥ 新计划清掉上一个任务的 jobId（旧任务的 job 不能给新任务对账用）。
    {
      const persisted = [];
      const calls = { submit: 0, render: 0 };
      const rt = new AssistantRuntime();
      rt.configure({
        deps: { ...makeDeps("运行中", calls), timeoutMs: 20 },
        persist: async (value) => {
          persisted.push(value);
          return true;
        },
        persistDebounceMs: 0,
      });
      rt.planCreativeShort({ sourceImage: "C:\\in.png", exportPath: "D:\\out\\a.mp4" });
      await rt.confirm(); // 提交 → 轮询超时 → error（出图不可自动重跑）
      const recordedJob = persisted.some((p) =>
        Object.keys(p.submittedJobs ?? {}).includes("step-1"),
      );
      rt.planCreativeShort({ sourceImage: "C:\\in2.png", exportPath: "D:\\out\\b.mp4" });
      const planId = rt.getState().plan?.planId;
      const forNewPlan = [...persisted].reverse().find((p) => p.plan?.planId === planId);
      check(
        "助理重启对账：新计划清旧 jobId（提交时记过、新计划快照不再带）",
        recordedJob && forNewPlan && Object.keys(forNewPlan.submittedJobs ?? {}).length === 0,
        `recorded=${recordedJob} ${JSON.stringify(forNewPlan?.submittedJobs)}`,
      );
    }
  } catch (error) {
    check("助理重启对账：执行", false, String(error).slice(0, 220));
  }
}

// 8.18c 拟人助理：理解中/澄清态（文字与语音入口真实进会话，审计记下用户说了什么）。
async function runAssistantUnderstandingChecks() {
  try {
    const { AssistantRuntime } = await import(
      new URL("../src/lib/assistant/runtime.ts", import.meta.url).href
    );

    const rt = new AssistantRuntime();
    rt.configure({ deps: {}, persistDebounceMs: 0 });
    rt.understanding("用这张图做 15 秒短片，导出到桌面");
    const st = rt.getState();
    check(
      "助理理解中：文字入口记 transcript + 审计（heard），进入 understanding",
      st.phase === "understanding" &&
        st.transcript.includes("15 秒") &&
        st.audit.length > 0 &&
        st.audit[st.audit.length - 1].kind === "heard",
      `${st.phase} ${JSON.stringify(st.transcript)} ${st.audit[st.audit.length - 1]?.kind}`,
    );

    // 审计最小化：长语音原文只留前 80 字，完整原文仍在 transcript 里。
    const longLine = "帮我把这张图做成短片".repeat(20);
    const longRt = new AssistantRuntime();
    longRt.understanding(longLine);
    const longState = longRt.getState();
    const heardEntry = longState.audit[longState.audit.length - 1];
    check(
      "助理会话：长语音原文只进 transcript，审计截到 80 字（最小化）",
      longState.transcript === longLine &&
        heardEntry.kind === "heard" &&
        heardEntry.text.length === 81 &&
        heardEntry.text.endsWith("…"),
      `${heardEntry.text.length} ${heardEntry.text.slice(-3)}`,
    );

    rt.clarify("我认不出这句话要做什么：我只会做「一张图做短片」这一件事。");
    const clarified = rt.getState();
    check(
      "助理理解中：理解不了 → clarification + 原因上屏（审计记 clarify）",
      clarified.phase === "clarification" &&
        clarified.reply.includes("只会做") &&
        clarified.audit[clarified.audit.length - 1].kind === "clarify",
      `${clarified.phase} ${clarified.reply}`,
    );

    // 澄清态可以继续给计划（不卡死在澄清）。
    const { planCreativeShort, buildPlan } = await import(
      new URL("../src/lib/assistant/skills.ts", import.meta.url).href
    );
    rt.planCreativeShort({ sourceImage: "C:\\in.png", exportPath: "D:\\out\\s.mp4" });
    const planned = rt.getState();
    check(
      "助理理解中：澄清态后给计划 → 等确认，transcript 保留（面板「你说」行有内容）",
      planned.phase === "awaiting-confirm" && planned.transcript.includes("15 秒"),
      `${planned.phase} ${planned.transcript}`,
    );

    const empty = new AssistantRuntime();
    empty.configure({ deps: {}, persistDebounceMs: 0 });
    empty.understanding("   ");
    check(
      "助理理解中：空输入 → error（不假装听懂）",
      empty.getState().phase === "error",
      empty.getState().phase,
    );
  } catch (error) {
    check("助理理解中：执行", false, String(error).slice(0, 220));
  }
}

// 8.19 拟人助理：失败恢复（可重试技能可续跑，出图类不许自动重跑）。
async function runAssistantRecoveryChecks() {
  try {
    const { AssistantRuntime } = await import(
      new URL("../src/lib/assistant/runtime.ts", import.meta.url).href
    );
    const { buildPlan } = await import(
      new URL("../src/lib/assistant/skills.ts", import.meta.url).href
    );

    const makeDeps = (overrides = {}) => {
      const calls = { submit: 0, render: 0 };
      return {
        calls,
        deps: {
          submitJob: async () => {
            calls.submit += 1;
            return ["j1"];
          },
          queryJobs: async (ids) =>
            ids.map((id) => ({
              id,
              found: true,
              job: { id, status: "完成", resultPath: `C:\\out\\${id}.png`, message: null },
              note: null,
            })),
          renderVideo: async () => {
            calls.render += 1;
            return { path: "C:\\out\\short.mp4" };
          },
          saveAs: async (source, target) => target,
          applyCanvasOps: async () => {},
          harnessStatus: async () => ({}),
          harnessRun: async () => ({}),
          sleep: async () => {},
          now: () => 0,
          ...overrides,
        },
      };
    };
    const waitPhase = async (runtime, phase, timeoutMs = 3000) => {
      let waited = 0;
      while (runtime.getState().phase !== phase && waited < timeoutMs) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        waited += 10;
      }
      return runtime.getState().phase === phase;
    };

    // 1) 出图失败（非可重试）：停在 error，重试被拒绝并说明原因。
    const imgFail = makeDeps({
      queryJobs: async (ids) =>
        ids.map((id) => ({
          id,
          found: true,
          job: { id, status: "失败", resultPath: null, message: "桥离线" },
          note: null,
        })),
    });
    const r1 = new AssistantRuntime();
    r1.configure({ deps: imgFail.deps, tickMs: 0 });
    r1.planCreativeShort({ sourceImage: "C:\\in.png", exportPath: "D:\\out\\a.mp4" });
    await r1.confirm();
    const retryImage = await r1.retryFailedStep();
    check(
      "恢复：出图失败不自动重跑（防止重复计费），并给出对账指引",
      r1.getState().phase === "error" &&
        !retryImage.ok &&
        String(retryImage.reason).includes("不能自动重跑") &&
        String(retryImage.reason).includes("任务页"),
      `${r1.getState().phase} ${retryImage.reason}`,
    );

    // 2) 合成失败（可重试）：进 recoverable，重试只重跑失败步骤，出图不重复提交。
    let renderAttempts = 0;
    const composeFailOnce = makeDeps({
      renderVideo: async () => {
        composeFailOnce.calls.render += 1;
        renderAttempts += 1;
        if (renderAttempts === 1) throw new Error("ffmpeg 临时失败");
        return { path: "C:\\out\\short.mp4" };
      },
    });
    const r2 = new AssistantRuntime();
    r2.configure({ deps: composeFailOnce.deps, tickMs: 0 });
    r2.planCreativeShort({ sourceImage: "C:\\in.png", exportPath: "D:\\out\\b.mp4" });
    const running = r2.confirm();
    await waitPhase(r2, "selecting");
    const selection = r2.getState().selection;
    r2.choose(selection.candidates.slice(0, 1));
    await running;
    check(
      "恢复：合成失败进 recoverable（不是彻底失败）",
      r2.getState().phase === "recoverable" && composeFailOnce.calls.render === 1,
      `${r2.getState().phase} render=${composeFailOnce.calls.render}`,
    );
    const retried = await r2.retryFailedStep();
    check(
      "恢复：重试只重跑失败步骤，成功后跑完且出图不重复提交",
      retried.ok &&
        r2.getState().phase === "done" &&
        composeFailOnce.calls.render === 2 &&
        composeFailOnce.calls.submit === 1,
      `ok=${retried.ok} phase=${r2.getState().phase} render=${composeFailOnce.calls.render} submit=${composeFailOnce.calls.submit}`,
    );
    check(
      "恢复：产物清单按步骤记录（面板可打开核对）",
      r2.getState().artifacts.length === 3 &&
        r2.getState().artifacts.every((artifact) => artifact.paths.length > 0),
      JSON.stringify(r2.getState().artifacts).slice(0, 160),
    );

    // 「继续跟踪」：不重新提交，按 jobId 查真实状态；完成就接管产物继续。
    let trackTick = 0;
    let trackSubmits = 0;
    const trackQuery = { status: "运行中" };
    const trackDeps = {
      submitJob: async () => {
        trackSubmits += 1;
        return ["r1", "r2"];
      },
      queryJobs: async (ids) =>
        ids.map((id) => ({
          id,
          found: true,
          job: {
            id,
            status: trackQuery.status,
            resultPath: trackQuery.status === "完成" ? `C:\\out\\${id}.png` : null,
            message: null,
          },
          note: null,
        })),
      renderVideo: async () => ({ path: "C:\\out\\r.mp4" }),
      saveAs: async (source, target) => target,
      applyCanvasOps: async () => {},
      harnessStatus: async () => ({}),
      harnessRun: async () => ({}),
      sleep: async () => {},
      now: () => (trackTick += 1000),
      timeoutMs: 0,
    };
    const tracker = new AssistantRuntime();
    tracker.configure({ deps: trackDeps, tickMs: 0 });
    tracker.plan(
      buildPlan([
        {
          skill: "image.edit",
          args: { sourceImage: "C:\\in.png", prompt: "保持构图", count: 1 },
        },
        { skill: "file.export", args: { fromStep: 1, path: "D:\\out\\t.mp4" } },
      ]),
    );
    await tracker.confirm();
    const whileRunning = await tracker.resumeTracking();
    check(
      "恢复：继续跟踪——任务还在跑时如实说「还在跑」（不接管、不重下）",
      !whileRunning.ok &&
        String(whileRunning.reason).includes("还在跑") &&
        trackSubmits === 1,
      `${whileRunning.reason} submit=${trackSubmits}`,
    );
    trackQuery.status = "完成";
    const adopted = await tracker.resumeTracking();
    check(
      "恢复：继续跟踪——全部完成后接管产物并继续（不重新下单）",
      adopted.ok &&
        tracker.getState().phase === "done" &&
        tracker.getState().artifacts.some(
          (artifact) => artifact.stepId === "step-1" && artifact.paths.length === 2,
        ) &&
        trackSubmits === 1,
      `ok=${adopted.ok} phase=${tracker.getState().phase} submit=${trackSubmits} artifacts=${tracker.getState().artifacts.length}`,
    );
  } catch (error) {
    check("恢复：执行", false, String(error).slice(0, 220));
  }
}

// 8.20 拟人助理：导出同名冲突的单步确认（不并进计划级泛化授权）。
async function runAssistantConflictChecks() {
  try {
    const { AssistantRuntime } = await import(
      new URL("../src/lib/assistant/runtime.ts", import.meta.url).href
    );
    const { executeItem } = await import(
      new URL("../src/lib/assistant/executors.ts", import.meta.url).href
    );
    const { planCreativeShort, buildPlan } = await import(
      new URL("../src/lib/assistant/skills.ts", import.meta.url).href
    );

    const target = "D:\\out\\conflict.mp4";
    const plan = planCreativeShort({ sourceImage: "C:\\in.png", exportPath: target });

    let saveCalls = 0;
    const exportDeps = {
      submitJob: async () => ["j1"],
      queryJobs: async (ids) =>
        ids.map((id) => ({
          id,
          found: true,
          job: { id, status: "完成", resultPath: `C:\\out\\${id}.png`, message: null },
          note: null,
        })),
      renderVideo: async () => ({ path: "C:\\out\\short.mp4" }),
      saveAs: async (source, dest) => {
        saveCalls += 1;
        return dest;
      },
      applyCanvasOps: async () => {},
      harnessStatus: async () => ({}),
      harnessRun: async () => ({}),
      sleep: async () => {},
      now: () => 0,
      pathExists: async (paths) => paths.map((path) => path === target),
      dirExists: async () => true,
    };
    const ctx = { outputs: { "step-2": ["C:\\out\\short.mp4"] } };
    const blocked = await executeItem(plan.items[2], ctx, exportDeps);
    check(
      "冲突：目标已存在时不落盘，返回结构化 conflict",
      !blocked.ok && blocked.code === "conflict" && blocked.conflictPath === target && saveCalls === 0,
      JSON.stringify(blocked).slice(0, 160),
    );
    const forced = await executeItem(
      { ...plan.items[2], args: { ...plan.items[2].args, overwrite: true } },
      ctx,
      exportDeps,
    );
    check(
      "冲突：用户确认覆盖后才真的写",
      forced.ok && saveCalls === 1,
      `ok=${forced.ok} save=${saveCalls}`,
    );

    // 整条主线：遇到冲突停住，确认覆盖后继续；拒绝则保留已完成产物。
    const exportedFiles = new Set();
    const makeDeps = (overrides = {}) => ({
      submitJob: async () => ["j1"],
      queryJobs: async (ids) =>
        ids.map((id) => ({
          id,
          found: true,
          job: { id, status: "完成", resultPath: `C:\\out\\${id}.png`, message: null },
          note: null,
        })),
      renderVideo: async () => ({ path: "C:\\out\\short.mp4" }),
      saveAs: async (source, dest) => {
        exportedFiles.add(dest);
        return dest;
      },
      applyCanvasOps: async () => {},
      harnessStatus: async () => ({}),
      harnessRun: async () => ({}),
      sleep: async () => {},
      now: () => 0,
      pathExists: async (paths) =>
        paths.map(
          (path) => path === target || path.startsWith("C:\\out\\") || exportedFiles.has(path),
        ),
      dirExists: async () => true,
      ...overrides,
    });
    const waitPhase = async (runtime, phase, timeoutMs = 3000) => {
      let waited = 0;
      while (runtime.getState().phase !== phase && waited < timeoutMs) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        waited += 10;
      }
      return runtime.getState().phase === phase;
    };

    const accepted = new AssistantRuntime();
    accepted.configure({ deps: makeDeps(), tickMs: 0 });
    accepted.planCreativeShort({ sourceImage: "C:\\in.png", exportPath: target });
    const running = accepted.confirm();
    await waitPhase(accepted, "selecting");
    accepted.choose(accepted.getState().selection.candidates.slice(0, 1));
    await running;
    check(
      "冲突：主线停在 clarification 等用户决定",
      accepted.getState().phase === "clarification" &&
        accepted.getState().conflict?.path === target,
      `${accepted.getState().phase} ${accepted.getState().conflict?.path}`,
    );
    // 改了导出路径后，旧的覆盖冲突不再成立，应被清掉。
    accepted.updatePlanArgs("step-3", { path: "D:\\out\\renamed.mp4" });
    check(
      "冲突：改导出路径后旧冲突失效（回到等确认）",
      accepted.getState().conflict === null &&
        accepted.getState().phase === "awaiting-confirm",
      `${accepted.getState().phase} ${accepted.getState().conflict?.path}`,
    );
    // 改了路径后直接确认：只重跑导出步，应当成功。
    await accepted.confirm();
    check(
      "冲突：改导出路径后确认→只跑导出并成功（产物三条）",
      accepted.getState().phase === "done" &&
        accepted.getState().artifacts.length === 3 &&
        accepted.getState().artifacts[2].paths[0] === "D:\\out\\renamed.mp4",
      `${accepted.getState().phase} ${JSON.stringify(accepted.getState().artifacts[2])}`,
    );

    const overwriting = new AssistantRuntime();
    overwriting.configure({ deps: makeDeps(), tickMs: 0 });
    overwriting.planCreativeShort({ sourceImage: "C:\\in.png", exportPath: target });
    const running3 = overwriting.confirm();
    await waitPhase(overwriting, "selecting");
    overwriting.choose(overwriting.getState().selection.candidates.slice(0, 1));
    await running3;
    const overwritten = await overwriting.confirmOverwrite();
    check(
      "冲突：确认覆盖后跑完，产物三条齐全",
      overwritten &&
        overwriting.getState().phase === "done" &&
        overwriting.getState().artifacts.length === 3,
      `${overwritten} ${overwriting.getState().phase} ${overwriting.getState().artifacts.length}`,
    );

    const rejected = new AssistantRuntime();
    rejected.configure({ deps: makeDeps(), tickMs: 0 });
    rejected.planCreativeShort({ sourceImage: "C:\\in.png", exportPath: target });
    const running2 = rejected.confirm();
    await waitPhase(rejected, "selecting");
    rejected.choose(rejected.getState().selection.candidates.slice(0, 1));
    await running2;
    rejected.rejectOverwrite();
    check(
      "冲突：拒绝覆盖→cancelled，已完成的产物保留（不整体回滚）",
      rejected.getState().phase === "cancelled" &&
        rejected.getState().artifacts.length === 2,
      `${rejected.getState().phase} ${rejected.getState().artifacts.length}`,
    );
  } catch (error) {
    check("冲突：执行", false, String(error).slice(0, 220));
  }
}

// 8.22 拟人助理：长期偏好（明确、可解释、可删；只存秒数/张数/导出目录）。
async function runAssistantPreferenceChecks() {
  try {
    const { parsePreferences, serializePreferences, mergePreferences, applyPreferences, emptyPreferences, formatSavedAt, MAX_VOICE_LENGTH } =
      await import(new URL("../src/lib/assistant/preferences.ts", import.meta.url).href);
    const { planCreativeShort, buildPlan } = await import(
      new URL("../src/lib/assistant/skills.ts", import.meta.url).href
    );

    {
      // 音色留空的语义要说清楚：不是「服务默认」，而是发 alloy（很多服务不认）。
      const { readFile: readSrc } = await import("node:fs/promises");
      const settingsSrc = await readSrc(new URL("../src/pages/SettingsPage.tsx", import.meta.url), "utf8");
      check(
        "设置页：显式显示「当前出图服务」（改了地址也能看出实际打到哪）",
        settingsSrc.includes("data-active-image-provider") &&
          settingsSrc.includes("当前出图服务") &&
          settingsSrc.includes("data-provider-mode-current") &&
          settingsSrc.includes("aria-live"),
        JSON.stringify({ marker: settingsSrc.includes("data-active-image-provider") }),
      );
      const { readFile } = await import("node:fs/promises");
      check(
        "设置页：模型与提示词直达入口沿用应用导航回调",
        settingsSrc.includes("onOpenModelCenter") && settingsSrc.includes("onOpenPromptLibrary"),
      );
      const panel = await readFile(new URL("../src/components/assistant/assistant-panel.component.tsx", import.meta.url), "utf8");
      check(
        "面板：音色留空的说明与实现一致（不再写「服务默认」）",
        panel.includes("留空 = alloy") &&
          panel.includes("模型:音色") &&
          panel.includes("data-assistant-voice-hint") &&
          !panel.includes('placeholder="服务默认"'),
        JSON.stringify({ alloy: panel.includes("留空 = alloy"), hint: panel.includes("data-assistant-voice-hint") }),
      );
    }    {
      // M2-4 指代消歧 v1：只认「第 N 张」这类显式指代，不猜审美。
      const skills = await import(new URL("../src/lib/assistant/skills.ts", import.meta.url).href);
      const parse = skills.parseExplicitReference;
      const cases = {
        arabic: parse("把第2张当背景"),
        chinese: parse("用第一张做主体"),
        verbatim: parse("第 3 幅试试"),
        last: parse("以最后一张为准"),
        none: parse("做得好看一点"),
        zero: parse("第0张"),
      };
      check(
        "指代消歧：只认显式「第N张/最后一张」，其余返回 null",
        cases.arabic?.index === 1 &&
          cases.chinese?.index === 0 &&
          cases.verbatim?.index === 2 &&
          cases.last?.index === -1 &&
          cases.none === null &&
          cases.zero === null,
        JSON.stringify(cases),
      );
      const two = ["C:\\a\\one.png", "C:\\b\\two.jpg"];
      const p1 = skills.variantPrompt(two, "把第二张当背景");
      const p2 = skills.variantPrompt(two, "随便做点变化");
      const p3 = skills.variantPrompt(two, "用第9张");
      const single = skills.variantPrompt(["C:\\only.png"], "把第二张当背景");
      check(
        "指代消歧：多图写顺序并按显式指代强调；单图不加；越界不瞎编",
        p1.includes("参考图顺序：第1张=one.png、第2张=two.jpg") &&
          p1.includes("重点参考第2张") &&
          !p2.includes("重点参考") &&
          p2.includes("参考图顺序") &&
          !p3.includes("重点参考") &&
          single === "保持主体与构图，做风格变体",
        JSON.stringify({ p1, p2, p3, single }).slice(0, 320),
      );
      {
        // 文字入口只能选 1 张图：把原话留在计划里，之后「再加一张」仍能按「第2张」标注重点。
        const first = skills.planCreativeShort({
          sourceImage: "C:\\pics\\one.png",
          exportPath: "C:\\out\\v.mp4",
          referenceHint: "把第二张当背景",
        });
        const step = first.items.find((item) => item.skill === "image.edit");
        const twoLater = skills.variantPrompt(
          ["C:\\pics\\one.png", "C:\\pics\\two.jpg"],
          String(step.args.referenceHint ?? ""),
        );
        check(
          "指代消歧：文字里的「第2张」留在计划里，之后加图仍生效",
          step.args.referenceHint === "把第二张当背景" &&
            twoLater.includes("参考图顺序") &&
            twoLater.includes("重点参考第2张") &&
            skills.variantPrompt(["C:\\pics\\one.png"], step.args.referenceHint) ===
              "保持主体与构图，做风格变体",
          JSON.stringify({ hint: step.args.referenceHint, twoLater }).slice(0, 240),
        );
      }      {
        // 摘要不能把「参考图顺序」重复一遍（真机见过被截断的重复文案）。
        const plan = skills.planCreativeShort({
          sourceImage: "C:\\pics\\one.png",
          sourceImages: ["C:\\pics\\one.png", "C:\\pics\\two.jpg"],
          exportPath: "C:\\out\\v.mp4",
          referenceHint: "把第二张当背景",
        });
        const step = plan.items.find((item) => item.skill === "image.edit");
        const described = skills.describeRequest({ skill: "image.edit", args: step.args });
        check(
          "指代消歧：prompt 带顺序与显式指代，摘要只写一次顺序",
          String(step.args.prompt).includes("参考图顺序") &&
            String(step.args.prompt).includes("重点参考第2张") &&
            !described.summary.includes("参考图顺序") &&
            described.summary.includes("引用 2 张"),
          JSON.stringify({ prompt: step.args.prompt, summary: described.summary }).slice(0, 320),
        );
      }      {
        // 选图是边界：必须永不抛错，否则「再加一张 / 换」按钮会看起来没反应。
        const { readFile } = await import("node:fs/promises");
        const panelSrc = await readFile(
          new URL("../src/components/assistant/assistant-panel.component.tsx", import.meta.url),
          "utf8",
        );
        const start = panelSrc.indexOf("const pickSourceImage = async");
        const body = panelSrc.slice(start, start + 900);
        check(
          "面板：选图边界永不抛错（失败折成 { error }，调用点统一提示）",
          body.includes("try {") && body.includes("选图失败：") && body.includes("return { error:"),
          JSON.stringify({ hasTry: body.includes("try {") }),
        );
      }      {
        // 导出冲突：界面既有按钮，也必须接受「打字回答」（真机踩过被当新请求）。
        const { readFile } = await import("node:fs/promises");
        const panelSrc = await readFile(
          new URL("../src/components/assistant/assistant-panel.component.tsx", import.meta.url),
          "utf8",
        );
        const hasTypedAnswer =
          panelSrc.includes('state.phase === "clarification" && state.conflict') &&
          panelSrc.includes("confirmOverwrite()") &&
          panelSrc.includes("changeConflictPath(picked)") &&
          /覆盖\|替换/.test(panelSrc) &&
          /换个\|换一个\|别处\|其它\|其他/.test(panelSrc);
        // 按钮在 2026-11-17 被抽到 assistant-conflict-block.component.tsx：
        // 断言要跟着看新文件，否则"面板里没有 data-* "会误报（这正是拆组件时的回归点）。
        const conflictSrc = await readFile(
          new URL("../src/components/assistant/assistant-conflict-block.component.tsx", import.meta.url),
          "utf8",
        );
        const hasButtons =
          conflictSrc.includes("data-assistant-overwrite") &&
          conflictSrc.includes("data-assistant-change-path") &&
          conflictSrc.includes("data-assistant-reject-overwrite");
        check(
          "导出冲突：按钮与「打字回答」两条路都在（覆盖 / 换个位置）",
          hasTypedAnswer && hasButtons,
          JSON.stringify({ hasTypedAnswer, hasButtons }),
        );
      }      {
        // 一句话入口必须把整个流程包在 try/catch 里：任何一步抛错都不能让助手停在「理解中」。
        const { readFile } = await import("node:fs/promises");
        const panelSrc = await readFile(
          new URL("../src/components/assistant/assistant-panel.component.tsx", import.meta.url),
          "utf8",
        );
        const start = panelSrc.indexOf("const sendText = async");
        const head = panelSrc.slice(start, start + 200);
        check(
          "面板：一句话入口整体有 try/catch（抛错也要有出口，不卡在「理解中」）",
          head.includes("try {") &&
            panelSrc.includes("这次没走完（") &&
            panelSrc.includes("runtime.clarify(`这次没走完"),
          JSON.stringify({ tryInHead: head.includes("try {") }),
        );
        const acceptedAt = panelSrc.indexOf("runtime.understanding(trimmed)");
        const clearAt = panelSrc.indexOf('setText("")', acceptedAt);
        check(
          "面板：输入进入对话记录后立即清空，澄清分支不残留已发送文字",
          acceptedAt >= 0 && clearAt > acceptedAt && clearAt - acceptedAt < 240,
          JSON.stringify({ acceptedAt, clearAt }),
        );
        check(
          "面板：处理中或空内容禁用重复发送",
          /disabled=\{busy \|\| !text\.trim\(\)\}/.test(panelSrc),
          "send button guards busy and blank input",
        );
      }      {
        // 面板路径：加/换/删参考图必须同步提示词，否则顺序说明到不了模型。
        const { readFile } = await import("node:fs/promises");
        const panelSrc = await readFile(
          new URL("../src/components/assistant/assistant-panel.component.tsx", import.meta.url),
          "utf8",
        );
        const synced = (panelSrc.match(/prompt: variantPrompt\(list, String\(item\.args\.referenceHint/g) || []).length;
        check(
          "指代消歧：面板改参考图时同步提示词（加/换/删 三处都同步）",
          synced === 3,
          JSON.stringify({ synced }),
        );
      }
      check(
        "指代消歧：「最后一张」按当前张数换算，不写死",
        skills.variantPrompt(two, "以最后一张为准").includes("重点参考第2张") &&
          skills.variantPrompt(["C:\\1.png", "C:\\2.png", "C:\\3.png"], "以最后一张为准").includes(
            "重点参考第3张",
          ),
        "last",
      );
    }    {
      // 提示词库条目常带 {argument name="x" default="y"}：必须替换，否则模型收到大括号文本。
      const { fillPromptArguments, describePromptArguments } = await import(
        new URL("../src/lib/prompt-arguments.ts", import.meta.url).href
      );
      const withDefault = fillPromptArguments(
        '将我上传的 {argument name="reference photo" default="uploaded portrait photo"} 作为唯一参考',
      );
      const noDefault = fillPromptArguments("把画面改成 {argument name=\"color\"} 调，保留主体");
      const untouched = fillPromptArguments("普通提示词，没有参数 {不是占位符}");
      {
        // 填参数表单的基础逻辑：抽取 + 应用（空值回落默认值 / 留 {字段}）。
        const { extractPromptArguments, applyPromptArguments } = await import(
          new URL("../src/lib/prompt-arguments.ts", import.meta.url).href
        );
        // 图库：分类统计 / 分类过滤 / 编号搜索 / 相对地址拼绝对地址
        {
          const g = await import(new URL("../src/lib/api-resources.ts", import.meta.url).href);
          const entries = [
            { id: "AUT-0001", title: "衣服 · 酒红女衬衫", cat: "衣服", kind: "image", thumb: "/t1", full: "/f1" },
            { id: "AUT-0002", title: "衣服 · 牛仔裤", cat: "衣服", kind: "image", thumb: "/t2", full: "/f2" },
            { id: "P001", title: "姿势 · 侧身", cat: "姿势参考", kind: "image", thumb: "/t3", full: "/f3" },
          ];
          const cats = g.resourceCategories(entries);
          const byCat = g.filterResources(entries, { cat: "衣服" });
          const byText = g.filterResources(entries, { text: "aut-0002" });
          const miss = g.filterResources(entries, { text: "不存在的词" });
          // 记住上次分类/搜索：坏数据要能回退，正常值要能往返
          const gp = await import(new URL("../src/lib/gallery-prefs.ts", import.meta.url).href);
          const memory = new Map();
          const fakeStorage = {
            getItem: (k) => (memory.has(k) ? memory.get(k) : null),
            setItem: (k, v) => memory.set(k, v),
          };
          gp.saveGalleryPrefs(fakeStorage, { cat: "衣服", text: "  酒红  " });
          const restored = gp.loadGalleryPrefs(fakeStorage);
          memory.set("yuncai.gallery.prefs.v1", "{坏JSON");
          const recovered = gp.loadGalleryPrefs(fakeStorage);
          memory.set("yuncai.gallery.prefs.v1", JSON.stringify({ cat: 123, text: "x".repeat(200) }));
          const cleaned = gp.loadGalleryPrefs(fakeStorage);
          check(
            "图库记忆：分类/搜索往返、坏 JSON 回退、超长与脏类型被清洗",
            restored.cat === "衣服" &&
              restored.text === "酒红" &&
              recovered.cat === null &&
              recovered.text === "" &&
              cleaned.cat === null &&
              cleaned.text.length === 60,
            JSON.stringify({ restored, recovered, cleanedLen: cleaned.text.length }).slice(0, 240),
          );          const abs = g.absoluteResourceUrl("/api/resources/file?source=costume");
          // 另两种形态：静态资源根（创作资料的 /handraw/*、项目文档的 /resources/docs/*）
          const absStatic = g.absoluteResourceUrl("/handraw/001.webp");
          const absDoc = g.absoluteResourceUrl("/resources/docs/README.md");
          check(
            "图库：分类统计/分类过滤/编号搜索/绝对地址拼接",
            cats.length === 2 &&
              cats[0].cat === "衣服" &&
              cats[0].count === 2 &&
              byCat.length === 2 &&
              byText.length === 1 &&
              byText[0].id === "AUT-0002" &&
              miss.length === 0 &&
              abs === "https://yuncai.site/muse-api/api/resources/file?source=costume" &&
              absStatic === "https://yuncai.site/muse/assets/handraw/001.webp" &&
              absDoc === "https://yuncai.site/muse/assets/resources/docs/README.md",
            JSON.stringify({ cats, byCat: byCat.length, abs, absStatic, absDoc }).slice(0, 320),
          );
        }
        const raw =
          '把 {argument name="main" default="木匣"} 放在 {argument name="era" default="明"}，背景 {argument name="bg"}';
        const fields = extractPromptArguments(raw);
        const applied = applyPromptArguments(raw, { main: "榫卯木匣", bg: "旧作坊" });
        check(
          "提示词参数表单：抽取字段（含默认值）+ 应用（用户值优先、空则回落默认、仍空留 {字段}）",
          fields.length === 3 &&
            fields[0].name === "main" &&
            fields[0].defaultValue === "木匣" &&
            fields[2].defaultValue === "" &&
            applied === "把 榫卯木匣 放在 明，背景 旧作坊",
          JSON.stringify({ fields, applied }).slice(0, 300),
        );
      }
      check(
        "提示词模板：argument 占位符按默认值替换（无默认值留 {字段} 让人补）",
        withDefault.text === "将我上传的 uploaded portrait photo 作为唯一参考" &&
          withDefault.filled.join(",") === "reference photo" &&
          withDefault.missing.length === 0 &&
          noDefault.text.includes("{color}") &&
          noDefault.missing.join(",") === "color" &&
          untouched.text === "普通提示词，没有参数 {不是占位符}" &&
          describePromptArguments(withDefault)?.includes("已按默认值填入") === true &&
          describePromptArguments(noDefault)?.includes("要你自己补") === true &&
          describePromptArguments(untouched) === null,
        JSON.stringify({ withDefault, noDefault, untouched }).slice(0, 300),
      );
    }    {
      // 模型解析必须有硬超时：网关卡住时不能永远停在「理解中」。
      const { parseIntentWithModel, MODEL_TIMEOUT_MS } = await import(
        new URL("../src/lib/assistant/intent-model.ts", import.meta.url).href
      );
      const never = new Promise(() => {});
      const started = Date.now();
      const result = await parseIntentWithModel(
        { text: "用这张图做15秒短片", sourceImage: "C:\\pics\\a.png", desktopDir: "C:\\Users\\x\\Desktop" },
        { complete: () => never },
      );
      const elapsed = Date.now() - started;
      check(
        "模型解析有硬超时（网关卡住也不卡「理解中」），超时后回落规则",
        result.via === "rules" &&
          typeof result.note === "string" &&
          result.note.includes("没响应") &&
          elapsed >= MODEL_TIMEOUT_MS - 500 &&
          elapsed < MODEL_TIMEOUT_MS + 3000,
        JSON.stringify({ via: result.via, note: result.note, elapsed, timeout: MODEL_TIMEOUT_MS }),
      );
    }
    {
      // 图库多选 → 助手：交接只发生一次、上限 4 张、去重保序。
      const bridge = await import(new URL("../src/lib/assistant-bridge.ts", import.meta.url).href);
      bridge.resetOfferedSourcesForTest();
      const seen = [];
      const off = bridge.subscribeOfferedSources((paths) => seen.push(paths.length));
      const norm = bridge.normalizeOfferedSources(["C:\\a.png", " C:\\a.png ", "", "C:\\b.png"]);
      const many = bridge.offerSources(["C:\\1.png", "C:\\2.png", "C:\\3.png", "C:\\4.png", "C:\\5.png"]);
      const taken = bridge.takeOfferedSources();
      const again = bridge.takeOfferedSources();
      off();
      check(
        "图库交接：去重保序、最多 4 张、取走即清空、订阅收到通知",
        norm.paths.length === 2 &&
          norm.dropped === 0 &&
          many.accepted === 4 &&
          many.dropped === 1 &&
          Array.isArray(taken) &&
          taken.length === 4 &&
          again === null &&
          seen.length === 1 &&
          seen[0] === 4,
        JSON.stringify({ norm, many, taken: taken?.length, again, seen }).slice(0, 260),
      );
    }
    {
      // 「理解中」必须有手动出口，且取消后不会又冒出计划。
      const { readFile } = await import("node:fs/promises");
      const panelSrc = await readFile(
        new URL("../src/components/assistant/assistant-panel.component.tsx", import.meta.url),
        "utf8",
      );
      const hasButton = panelSrc.includes('data-assistant-cancel-thinking');
      const guards = (panelSrc.match(/if \(!stillMine\(\)\) return;/g) || []).length;
      check(
        "「理解中」可手动取消，且取消后不再建计划（有守卫）",
        hasButton && guards >= 3,
        JSON.stringify({ hasButton, guards }),
      );
    }
    {
      // 上游英文报错要翻译成「原因 + 下一步」，且保留原始原因。
      const { explainUpstreamError } = await import(
        new URL("../src/lib/assistant/error-hints.ts", import.meta.url).href
      );
      const sensitive = explainUpstreamError(
        "「火山方舟」图生图错误（HTTP 400）：The request failed because the input image may contain sensitive information. Request id: 0217",
      );
      const quota = explainUpstreamError('{"code":30001,"message":"balance is insufficient"}');
      const other = explainUpstreamError("something totally new");
      check(
        "上游报错→可照做的中文（敏感图/额度/未知原样保留）",
        sensitive.kind === "sensitive-image" &&
          sensitive.message.includes("换一张参考图") &&
          sensitive.message.includes("sensitive information") &&
          quota.kind === "quota" &&
          other.kind === "unknown" &&
          other.message === "something totally new",
        JSON.stringify({ sensitive: sensitive.kind, quota: quota.kind, other: other.kind }),
      );
    }
    {
      // 项目文档：Markdown 必须**渲染**（标题/列表/代码/链接），且内容先转义，不执行原始 HTML。
      const { renderMarkdown, escapeHtml } = await import(
        new URL("../src/lib/markdown.ts", import.meta.url).href
      );
      const html = renderMarkdown(
        "# 标题\n\n正文 **加粗** 和 `代码`\n\n- 项目一\n- 项目二\n\n```\nconst a = 1 < 2;\n```\n\n[链接](https://example.com/x)",
      );
      const injected = renderMarkdown('<img src=x onerror="alert(1)">');
      check(
        "项目文档：Markdown 渲染标题/列表/代码/链接，并转义原始 HTML",
        html.includes("<h1") &&
          html.includes("<strong>加粗</strong>") &&
          html.includes('class="md-code"') &&
          html.includes("<ul") &&
          html.includes("<pre") &&
          html.includes("&lt; 2") &&
          html.includes('rel="noreferrer"') &&
          injected.includes("&lt;img") &&
          !injected.includes("<img") &&
          escapeHtml("<b>&") === "&lt;b&gt;&amp;",
        JSON.stringify({ h1: html.includes("<h1"), escaped: injected.slice(0, 40) }).slice(0, 240),
      );
    }
    const base = mergePreferences(emptyPreferences(), { seconds: 20, variants: 4 });
    const roundtrip = parsePreferences(serializePreferences(base));
    check(
      "偏好：往返一致（版本号保留）",
      roundtrip && roundtrip.seconds === 20 && roundtrip.variants === 4 && roundtrip.version === 1,
      JSON.stringify(roundtrip),
    );
    {
      // 音色：「模型:音色」写法必须完整保存（硅基流动 FunAudioLLM/CosyVoice2-0.5B:bella 已 33 字）。
      const voiceValue = "FunAudioLLM/CosyVoice2-0.5B:bella";
      const withVoice = parsePreferences(serializePreferences(mergePreferences(emptyPreferences(), { voice: voiceValue })));
      const longVoice = "x".repeat(MAX_VOICE_LENGTH + 20);
      const clipped = parsePreferences(serializePreferences(mergePreferences(emptyPreferences(), { voice: longVoice })));
      check(
        "偏好：音色完整保存（模型:音色 不被截断）；超长按上限截断",
        withVoice?.voice === voiceValue && clipped?.voice?.length === MAX_VOICE_LENGTH,
        JSON.stringify({ voice: withVoice?.voice, max: MAX_VOICE_LENGTH, clippedLen: clipped?.voice?.length }).slice(0, 180),
      );
    }    const clamped = mergePreferences(emptyPreferences(), { seconds: 120, variants: 99 });
    check(
      "偏好：越界值夹到合法范围（1–60 / 1–8）",
      clamped.seconds === 60 && clamped.variants === 4,
      `${clamped.seconds}/${clamped.variants}`,
    );
    check(
      "偏好：版本不符或坏 JSON 一律拒绝（不猜）",
      parsePreferences('{"version":0}') === null && parsePreferences("{bad") === null,
      "reject",
    );
    check(
      "偏好：可解释来源与保存时间（面板显示「上次保存」）",
      formatSavedAt(0).startsWith("1970-") && formatSavedAt(Number.NaN) === "未知时间",
      `${formatSavedAt(0)} / ${formatSavedAt(Number.NaN)}`,
    );
    const cleared = mergePreferences(base, { seconds: null });
    check(
      "偏好：显式清空只删该项，其它偏好保留",
      cleared.seconds === undefined && cleared.variants === 4,
      JSON.stringify(cleared),
    );
    const filled = applyPreferences({ sourceImage: "x", exportPath: "y" }, base);
    const kept = applyPreferences({ seconds: 5 }, base);
    check(
      "偏好：只补未指定字段，用户当次输入优先",
      filled.seconds === 20 && filled.variants === 4 && kept.seconds === 5,
      `${filled.seconds}/${kept.seconds}`,
    );
    const plan = planCreativeShort(
      applyPreferences({ sourceImage: "C:\\in.png", exportPath: "D:\\o.mp4" }, base),
    );
    check(
      "偏好：应用到计划（秒数 20 / 张数 6 生效）",
      plan.items[1].args.seconds === 20 && plan.items[0].args.count === 4,
      `${plan.items[1].args.seconds}/${plan.items[0].args.count}`,
    );

    // 形象配置化：名字/音色/形象从偏好读，不写死在组件里。
    const identity = mergePreferences(emptyPreferences(), {
      name: "  小云  ",
      voice: "alloy-x",
      avatar: "ink",
    });
    check(
      "偏好：名字去空白、音色保留、形象白名单通过",
      identity.name === "小云" && identity.voice === "alloy-x" && identity.avatar === "ink",
      JSON.stringify(identity),
    );
    const dirPrefs = mergePreferences(emptyPreferences(), { exportDir: "  D:\\out  " });
    const clearedDir = mergePreferences(dirPrefs, { exportDir: null });
    const blankDir = mergePreferences(dirPrefs, { exportDir: "   " });
    check(
      "偏好：导出目录保存/清除（空串等同清除，不删作品）",
      dirPrefs.exportDir === "D:\\out" &&
        clearedDir.exportDir === undefined &&
        blankDir.exportDir === undefined,
      JSON.stringify({ dir: dirPrefs.exportDir, cleared: clearedDir.exportDir, blank: blankDir.exportDir }),
    );
    const truncated = parsePreferences(
      JSON.stringify({
        version: 1,
        updatedAt: 1,
        name: "名".repeat(40),
        voice: "v".repeat(MAX_VOICE_LENGTH + 20),
        avatar: "weird",
      }),
    );
    check(
      "偏好：名字限 20 字、音色限 MAX_VOICE_LENGTH 字、未知形象丢弃",
      truncated.name.length === 20 &&
        truncated.voice.length === MAX_VOICE_LENGTH &&
        truncated.avatar === undefined,
      `${truncated.name.length}/${truncated.voice.length}/${String(truncated.avatar)}`,
    );
    const renamed = mergePreferences(identity, { name: null });
    check(
      "偏好：清空名字只删该项（音色/形象保留）",
      renamed.name === undefined && renamed.voice === "alloy-x" && renamed.avatar === "ink",
      JSON.stringify(renamed),
    );
  } catch (error) {
    check("偏好：执行", false, String(error).slice(0, 220));
  }
}

// 8.23 拟人助理：转写失败保留录音（可重试或改用文字）。
async function runAssistantVoiceRetryChecks() {
  try {
    const {
      makeVoiceFailure,
      nextVoiceFailure,
      canRetry,
      describeFailure,
      MAX_TRANSCRIBE_RETRIES,
    } = await import(new URL("../src/lib/assistant/voice-retry.ts", import.meta.url).href);

    const recording = { base64: "AAA", mime: "audio/webm" };
    const first = makeVoiceFailure(recording, new Error("服务超时"));
    check(
      "语音重试：首次失败保留录音且允许重试",
      first.recording.base64 === "AAA" &&
        first.attempts === 1 &&
        canRetry(first) &&
        describeFailure(first).includes("还可以重试 1 次"),
      describeFailure(first),
    );
    const second = nextVoiceFailure(first, new Error("还是超时"));
    check(
      "语音重试：重试用尽后不再允许（也有明确提示）",
      second.attempts === MAX_TRANSCRIBE_RETRIES &&
        !canRetry(second) &&
        describeFailure(second).includes("重试次数已用完"),
      describeFailure(second),
    );
    check(
      "语音重试：重试沿用同一段录音（不重新录）",
      second.recording.base64 === "AAA" && second.recording.mime === "audio/webm",
      JSON.stringify(second.recording),
    );
    check(
      "语音重试：错误信息截断，不把整段堆进界面",
      nextVoiceFailure(first, new Error("x".repeat(300))).lastError.length === 120,
      String(nextVoiceFailure(first, new Error("x".repeat(300))).lastError.length),
    );
  } catch (error) {
    check("语音重试：执行", false, String(error).slice(0, 220));
  }
}

await runAssistantSkillChecks();
await runAssistantSessionChecks();
await runAssistantExecutorChecks();
await runAssistantRuntimeChecks();
await runAssistantIntentChecks();
await runAssistantIntentRuleChecks();
await runAssistantVoiceChecks();
await runAssistantCanvasChecks();
await runAssistantModelIntentChecks();
await runAssistantAuditFilterChecks();
await runAssistantPersistenceChecks();
await runAssistantReconcileChecks();
await runAssistantUnderstandingChecks();
await runAssistantRecoveryChecks();
await runAssistantConflictChecks();
await runAssistantVariantsExportChecks();
await runAssistantMultiSourceChecks();
// 8.25d 拟人助理：多参考图（M2-4 步骤 B：sourceImages 数组、上限 4、顺序可追溯）。
async function runAssistantMultiSourceChecks() {
  try {
    const {
      effectiveSources,
      validateRequest,
      planCreativeShort,
      updatePlanArgs,
      MAX_REFERENCE_IMAGES,
    } = await import(new URL("../src/lib/assistant/skills.ts", import.meta.url).href);
    const { executeItem } = await import(
      new URL("../src/lib/assistant/executors.ts", import.meta.url).href
    );

    check(
      "多参考图：effectiveSources 合并去重保序（数组优先、单值兜底、空值丢弃）",
      JSON.stringify(
        effectiveSources({ sourceImages: ["C:\\a.png", "", "C:\\b.png"], sourceImage: "C:\\a.png" }),
      ) === JSON.stringify(["C:\\a.png", "C:\\b.png"]) &&
        JSON.stringify(effectiveSources({ sourceImage: "C:\\only.png" })) ===
          JSON.stringify(["C:\\only.png"]) &&
        effectiveSources({}).length === 0,
      JSON.stringify(effectiveSources({ sourceImages: ["C:\\a.png", "", "C:\\b.png"] })),
    );

    const base = { prompt: "保持主体", count: 2 };
    const zero = validateRequest({ skill: "image.edit", args: { ...base } });
    const five = validateRequest({
      skill: "image.edit",
      args: {
        ...base,
        sourceImages: ["1", "2", "3", "4", "5"].map((n) => `C:\\${n}.png`),
      },
    });
    const two = validateRequest({
      skill: "image.edit",
      args: { ...base, sourceImages: ["C:\\a.png", "C:\\b.png"] },
    });
    check(
      `多参考图：0 张不行；${MAX_REFERENCE_IMAGES + 1} 张拒绝（说明上限不截断）；2 张合法`,
      zero.some((item) => item.includes("引用图")) &&
        five.some((item) => item.includes(`最多 ${MAX_REFERENCE_IMAGES} 张`)) &&
        two.length === 0,
      JSON.stringify({ zero, five }),
    );

    const plan = planCreativeShort({
      sourceImage: "C:\\a.png",
      sourceImages: ["C:\\a.png", "C:\\b.png"],
      exportPath: "D:\\out\\s.mp4",
    });
    const editArgs = plan.items[0].args;
    check(
      "多参考图：计划带数组（sourceImage 同步首张）、summary 按顺序列图",
      JSON.stringify(editArgs.sourceImages) === JSON.stringify(["C:\\a.png", "C:\\b.png"]) &&
        editArgs.sourceImage === "C:\\a.png" &&
        plan.items[0].summary.includes("2 张") &&
        plan.items[0].summary.includes("按此顺序"),
      JSON.stringify({ args: editArgs, summary: plan.items[0].summary }),
    );

    // 换参考图语义统一：patch 单值 = 整表替换；patch 数组 = 同步首张。
    const swapped = updatePlanArgs(plan, "step-1", { sourceImage: "C:\\new.png" });
    const swappedArgs = swapped.items[0].args;
    const reordered = updatePlanArgs(plan, "step-1", {
      sourceImages: ["C:\\b.png", "C:\\a.png"],
    });
    const reorderedArgs = reordered.items[0].args;
    check(
      "多参考图：patch 单值=整表替换（旧列表不留）；patch 数组=sourceImage 同步第一张",
      JSON.stringify(swappedArgs.sourceImages) === JSON.stringify(["C:\\new.png"]) &&
        swappedArgs.sourceImage === "C:\\new.png" &&
        JSON.stringify(reorderedArgs.sourceImages) ===
          JSON.stringify(["C:\\b.png", "C:\\a.png"]) &&
        reorderedArgs.sourceImage === "C:\\b.png",
      JSON.stringify({ swapped: swappedArgs.sourceImages, reordered: reorderedArgs.sourceImages }),
    );

    // executor：payload 带数组；detail 写「引用 N 张…按此顺序」。
    const submitted = [];
    const result = await executeItem(
      plan.items[0],
      {},
      {
        submitJob: async (payload) => {
          submitted.push(payload);
          return ["j1", "j2"];
        },
        queryJobs: async (ids) =>
          ids.map((id) => ({
            id,
            found: true,
            job: { id, status: "完成", resultPath: `C:\\out\\${id}.png`, message: null },
            note: null,
          })),
        sleep: async () => {},
        now: () => Date.now(),
      },
    );
    check(
      "多参考图：executor 提交带数组、detail 写「引用 2 张…按此顺序」",
      submitted.length === 1 &&
        JSON.stringify(submitted[0].sourceImages) ===
          JSON.stringify(["C:\\a.png", "C:\\b.png"]) &&
        submitted[0].sourceImage === "C:\\a.png" &&
        result.detail.includes("引用 2 张") &&
        result.detail.includes("按此顺序"),
      JSON.stringify(submitted[0]) + " " + result.detail.slice(0, 120),
    );
  } catch (error) {
    check("多参考图：执行", false, String(error).slice(0, 220));
  }
}
// 8.25c 拟人助理：「变体→挑一张导出」流程形状（M2-6b：导出也走挑选门，不静默取第一张）。
async function runAssistantVariantsExportChecks() {
  try {
    const { planVariantsExport } = await import(
      new URL("../src/lib/assistant/skills.ts", import.meta.url).href
    );
    const { requiresSelection, executeItem } = await import(
      new URL("../src/lib/assistant/executors.ts", import.meta.url).href
    );
    const { AssistantRuntime } = await import(
      new URL("../src/lib/assistant/runtime.ts", import.meta.url).href
    );

    const plan = planVariantsExport({ sourceImage: "C:\\in.png", count: 2, exportPath: "D:\\out\\pick.png" });
    const exportStep = plan.items.find((item) => item.skill === "file.export");
    check(
      "挑一张导出：两步计划（变体→导出），导出带 pickFromStep 且 summary 说明挑选",
      plan.items.length === 2 &&
        exportStep?.args?.pickFromStep === true &&
        exportStep.args.fromStep === 1 &&
        (exportStep.summary ?? "").includes("挑 1 张") &&
        plan.needsConfirm === true,
      JSON.stringify({ items: plan.items.map((item) => item.skill), summary: exportStep?.summary }),
    );
    check(
      "挑一张导出：requiresSelection 认出导出挑选门（fromStep 1 / limit 1）",
      JSON.stringify(requiresSelection(exportStep)) === JSON.stringify({ fromStep: 1, limit: 1 }),
      JSON.stringify(requiresSelection(exportStep)),
    );

    // executor：没挑就失败（不静默取第一张）；挑了 b，saveAs 收到的源就是 b（不是第一张 a）。
    const savedSources = [];
    const deps = {
      dirExists: async () => true,
      saveAs: async (source, target) => {
        savedSources.push(source);
        return target;
      },
    };
    const noPick = await executeItem(
      exportStep,
      { outputs: { "step-1": ["C:\\out\\a.png", "C:\\out\\b.png"] } },
      deps,
    );
    const withPick = await executeItem(
      exportStep,
      {
        outputs: { "step-1": ["C:\\out\\a.png", "C:\\out\\b.png"] },
        selections: { "step-1": ["C:\\out\\b.png"] },
      },
      deps,
    );
    check(
      "挑一张导出：没挑拒绝（不静默取第一张）；挑了 b 就导出 b（源=挑中的那张）",
      noPick.ok === false && noPick.detail.includes("还没挑") &&
        withPick.ok === true &&
        savedSources[0] === "C:\\out\\b.png" &&
        withPick.outputs?.[0] === "D:\\out\\pick.png",
      `${noPick.detail} | ${withPick.detail} 源=${savedSources[0]}`,
    );

    // runtime 整链：确认 → 挑选门（limit 1）→ 挑 1 张 → 导出 → done，submit 不重复。
    const calls = { submit: 0, save: 0 };
    const saved = new Set();
    const rt = new AssistantRuntime();
    rt.configure({
      deps: {
        submitJob: async () => {
          calls.submit += 1;
          return ["j1", "j2"];
        },
        queryJobs: async (ids) =>
          ids.map((id) => ({
            id,
            found: true,
            job: { id, status: "完成", resultPath: `C:\\out\\${id}.png`, message: null },
            note: null,
          })),
        saveAs: async (_source, target) => {
          calls.save += 1;
          saved.add(target);
          return target;
        },
        dirExists: async () => true,
        pathExists: async (paths) =>
          paths.map((path) => path.startsWith("C:\\out") || saved.has(path)),
        sleep: async () => {},
        now: () => Date.now(),
      },
      persistDebounceMs: 0,
    });
    rt.plan(plan);
    const confirmPromise = rt.confirm();
    for (let i = 0; i < 50 && rt.getState().phase !== "selecting"; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const selecting = rt.getState();
    const candidates = selecting.selection?.candidates ?? [];
    rt.choose([candidates[0]]);
    await confirmPromise;
    const st = rt.getState();
    check(
      "挑一张导出：整链（确认→挑选门 limit 1→导出→done，submit=1）",
      selecting.selection?.limit === 1 &&
        st.phase === "done" &&
        st.results.filter((item) => item.ok).length === 2 &&
        calls.submit === 1 &&
        calls.save === 1,
      `${selecting.selection?.limit} ${st.phase} submit=${calls.submit} save=${calls.save}`,
    );
  } catch (error) {
    check("挑一张导出：执行", false, String(error).slice(0, 220));
  }
}

// 8.25b 拟人助理：审计检索最小视图（Q5：taskId/类型/文本子串过滤，空=全量）。
async function runAssistantAuditFilterChecks() {
  try {
    const { auditMatches } = await import(
      new URL("../src/lib/assistant/audit-format.ts", import.meta.url).href
    );
    const entry = {
      ts: 1,
      kind: "step-done",
      text: "step-3 完成：已导出到 D:\\out\\short.mp4",
      sessionId: "session-abc",
      taskId: "task-xyz",
    };
    check(
      "审计检索：空串全量；taskId/kind/text 子串（大小写不敏感）命中；无关词不中",
      auditMatches(entry, "") &&
        auditMatches(entry, "task-xyz") &&
        auditMatches(entry, "TASK-XYZ") &&
        auditMatches(entry, "step-done") &&
        auditMatches(entry, "导出") &&
        !auditMatches(entry, "不存在的词") &&
        !auditMatches(entry, "session-other"),
      JSON.stringify({
        empty: auditMatches(entry, ""),
        task: auditMatches(entry, "task-xyz"),
        none: auditMatches(entry, "不存在的词"),
      }),
    );
  } catch (error) {
    check("审计检索：执行", false, String(error).slice(0, 220));
  }
}

// 8.25 拟人助理：候选自动挑选规则（M2-3：显式规则才挑，规则+命中进审计，不静默）。
async function runAssistantSelectionRuleChecks() {
  try {
    const { parseSelectionRule, pickByRule } = await import(
      new URL("../src/lib/assistant/selection-rules.ts", import.meta.url).href
    );

    check(
      "自动挑选：规则解析——前2张/按顺序/文件名含x 认得；审美类与空的不猜",
      JSON.stringify(parseSelectionRule("前2张")) ===
        JSON.stringify({ kind: "first", count: 2, note: "按顺序前 2 张" }) &&
        parseSelectionRule("按顺序")?.kind === "first" &&
        parseSelectionRule("前几张")?.kind === "first" &&
        parseSelectionRule("文件名含「尾灯」")?.kind === "keyword" &&
        parseSelectionRule("构图最稳的三张") === null &&
        parseSelectionRule("") === null,
      JSON.stringify([
        parseSelectionRule("前2张"),
        parseSelectionRule("文件名含「尾灯」"),
        String(parseSelectionRule("构图最稳的三张")),
      ]),
    );

    const candidates = [
      "C:\\out\\a-taillight.png",
      "C:\\out\\b-front.png",
      "C:\\out\\c-TAILLIGHT.png",
      "C:\\out\\d.png",
    ];
    const first2 = pickByRule(candidates, parseSelectionRule("前2张"), 3);
    const firstDefault = pickByRule(candidates, parseSelectionRule("前几张"), 3);
    const keyword = pickByRule(candidates, parseSelectionRule("文件名含「tail」"), 3);
    const keywordBounded = pickByRule(candidates, parseSelectionRule("文件名含「.png」"), 2);
    const miss = pickByRule(candidates, parseSelectionRule("文件名含「车头灯」"), 3);
    check(
      "自动挑选：命中正确（前2=按序、默认=limit、关键字大小写不敏感且封顶 limit）；没命中返回 null 不硬凑",
      JSON.stringify(first2?.picked) === JSON.stringify(candidates.slice(0, 2)) &&
        firstDefault?.picked.length === 3 &&
        keyword?.picked.length === 2 &&
        keywordBounded?.picked.length === 2 &&
        miss === null,
      JSON.stringify({ first2: first2?.picked, keyword: keyword?.picked, miss: miss?.note ?? null }),
    );

    // 规则说明进审计（selected 事件带 ruleNote）。
    const { initialSession, reduceSession } = await import(
      new URL("../src/lib/assistant/session.ts", import.meta.url).href
    );
    let state = initialSession();
    state = reduceSession(state, {
      type: "selection-required",
      stepId: "step-2",
      candidates,
      limit: 3,
    });
    state = reduceSession(state, {
      type: "selected",
      stepId: "step-2",
      paths: [candidates[0], candidates[2]],
      ruleNote: "文件名含「尾灯」 → 命中 2 张",
    });
    const selectEntry = state.audit[state.audit.length - 1];
    check(
      "自动挑选：审计记下规则与命中（不静默决策）",
      selectEntry.kind === "select" && selectEntry.text.includes("按规则：文件名含「尾灯」"),
      selectEntry.text,
    );
  } catch (error) {
    check("自动挑选：执行", false, String(error).slice(0, 220));
  }
}

// 8.24 拟人助理：流程模板（M2-6 用户记忆：可存可删、精确同名应用、删除不碰历史）。
async function runAssistantTemplateChecks() {
  try {
    const {
      parseTemplates,
      serializeTemplates,
      emptyTemplateStore,
      upsertTemplate,
      deleteTemplate,
      findTemplateByName,
      applyTemplate,
      findTemplateMention,
      TEMPLATES_VERSION,
      TEMPLATES_LIMIT,
    } = await import(new URL("../src/lib/assistant/templates.ts", import.meta.url).href);

    // 保存与往返：字段夹紧 + 版本往返。
    let store = emptyTemplateStore();
    const first = upsertTemplate(store, {
      name: "  我的标准短片  ",
      seconds: 200,
      variants: 9,
      pick: 9,
      title: "标题A",
    });
    check(
      "流程模板：保存时越界值夹紧（秒 200→60 / 张 9→4 / 挑 9→4）",
      first.ok && first.store.templates.length === 1,
      JSON.stringify(first.store.templates[0]),
    );
    const saved = first.store.templates[0];
    check(
      "流程模板：名字去空白、来源 user、带创建/更新时间（可解释记忆）",
      saved.name === "我的标准短片" &&
        saved.source === "user" &&
        typeof saved.createdAt === "number" &&
        typeof saved.updatedAt === "number",
      JSON.stringify({ name: saved.name, source: saved.source }),
    );
    const roundtrip = parseTemplates(serializeTemplates(first.store));
    check(
      "流程模板：序列化/解析往返一致；版本不符/坏 JSON 拒绝",
      roundtrip?.templates[0]?.name === "我的标准短片" &&
        parseTemplates(JSON.stringify({ ...first.store, version: 0 })) === null &&
        parseTemplates("{bad") === null,
      String(roundtrip?.templates.length),
    );

    // 同名更新原地（保留 id/createdAt）；坏条目在解析时被丢、好条目保留。
    const second = upsertTemplate(first.store, {
      name: "我的标准短片",
      seconds: 30,
      variants: 2,
      pick: 2,
    });
    const updated = second.store.templates[0];
    check(
      "流程模板：同名保存=原地更新（id/createdAt 不变、参数刷新、旧 title 清除）",
      second.ok &&
        second.store.templates.length === 1 &&
        updated.id === saved.id &&
        updated.createdAt === saved.createdAt &&
        updated.seconds === 30 &&
        updated.title === undefined,
      JSON.stringify(updated),
    );
    const mixed = parseTemplates(
      JSON.stringify({
        version: TEMPLATES_VERSION,
        updatedAt: 1,
        templates: [
          { id: "tpl-x1", name: "好模板", seconds: 10, variants: 2, pick: 1, source: "user", createdAt: 1, updatedAt: 1 },
          { id: "bad", name: "没 id 前缀", seconds: 10, variants: 2, pick: 1 },
          { name: "没 id", seconds: 10, variants: 2, pick: 1 },
          { id: "tpl-x2", name: "", seconds: 10, variants: 2, pick: 1 },
        ],
      }),
    );
    check(
      "流程模板：坏条目丢弃、好条目保留（不猜不阻塞）",
      mixed?.templates.length === 1 && mixed.templates[0].name === "好模板",
      JSON.stringify(mixed?.templates.map((item) => item.name)),
    );

    // 精确同名应用：子串不命中（含糊不猜）；用户当次输入优先。
    const target = findTemplateByName(second.store, "我的标准短片");
    const substring = findTemplateByName(second.store, "标准短片");
    const merged = applyTemplate({}, target);
    const userWins = applyTemplate({ seconds: 20, pick: 1 }, target);
    check(
      "流程模板：精确同名才命中（子串不算）；应用时用户输入优先、模板补缺",
      target !== undefined &&
        substring === undefined &&
        merged.seconds === 30 &&
        merged.variants === 2 &&
        merged.pick === 2 &&
        userWins.seconds === 20 &&
        userWins.pick === 1,
      JSON.stringify({ substring: substring?.name ?? null, merged, userWins }),
    );

    // 删除：只删这条，其它保留；幂等；删完 find 不命中。
    const third = upsertTemplate(second.store, { name: "备用", seconds: 10, variants: 1, pick: 1 });
    const afterDelete = deleteTemplate(third.store, third.store.templates[0].id);
    check(
      "流程模板：删除只删该条（其它保留）、幂等、按名查不中",
      afterDelete.templates.length === 1 &&
        afterDelete.templates[0].name === "备用" &&
        JSON.stringify(deleteTemplate(afterDelete, "tpl-不存在")) === JSON.stringify(afterDelete) &&
        findTemplateByName(afterDelete, "我的标准短片") === undefined,
      JSON.stringify(afterDelete.templates.map((item) => item.name)),
    );

    // 上限：不静默挤掉，拒绝并说明。
    let full = emptyTemplateStore();
    for (let i = 0; i < TEMPLATES_LIMIT; i += 1) {
      full = upsertTemplate(full, { name: `模板${i}`, seconds: 10, variants: 1, pick: 1 }).store;
    }
    const overflow = upsertTemplate(full, { name: "再来一条", seconds: 10, variants: 1, pick: 1 });
    check(
      "流程模板：超上限拒绝并说明（不静默挤掉旧模板）",
      full.templates.length === TEMPLATES_LIMIT &&
        !overflow.ok &&
        (overflow.reason ?? "").includes("先删一条"),
      `${full.templates.length} ${overflow.reason}`,
    );

    // 文字提模板名：精确同名才认；没引号/子串/未知名都不猜。
    const pool = second.store.templates;
    const hit = findTemplateMention("用「我的标准短片」做一张", pool);
    const missSubstring = findTemplateMention("用「标准短片」做一张", pool);
    const missUnknown = findTemplateMention("用「不存在的」做一张", pool);
    const missNoQuote = findTemplateMention("用我的标准短片做一张", pool);
    check(
      "流程模板：文字提「名字」精确命中；子串/未知/无引号一律不猜",
      hit?.name === "我的标准短片" &&
        missSubstring === null &&
        missUnknown === null &&
        missNoQuote === null,
      JSON.stringify({ hit: hit?.name ?? null, missSubstring, missUnknown, missNoQuote }),
    );
  } catch (error) {
    check("流程模板：执行", false, String(error).slice(0, 220));
  }
}

await runAssistantPreferenceChecks();
await runAssistantSelectionRuleChecks();
await runAssistantTemplateChecks();
await runAssistantVoiceRetryChecks();

// 应用导航：生产映射行为在 node 侧验证；浏览器侧再检查真实菜单和窄屏高亮。
try {
  const navigation = await import(new URL("../src/lib/navigation.ts", import.meta.url).href);
  const {
    PRIMARY_SECTIONS, TOOL_SECTIONS, SETTINGS_SECTION, COMPATIBILITY_PAGES,
    activeSectionId, sectionOf, sectionPages, parseModuleParam, moduleHref,
  } = navigation;
  check(
    "导航：三个主要目的地为创作空间、灵感库、我的作品",
    JSON.stringify(PRIMARY_SECTIONS.map((section) => [section.id, section.label])) ===
      JSON.stringify([["workspace", "创作空间"], ["prompts", "灵感库"], ["works", "我的作品"]]),
  );
  check(
    "导航：专业工具与设置单独分组",
    JSON.stringify(TOOL_SECTIONS.map((section) => section.id)) ===
      JSON.stringify(["canvas", "video", "harness", "docs"]) &&
      SETTINGS_SECTION.id === "models" &&
      SETTINGS_SECTION.pages.some((page) => page.id === "settings") &&
      !PRIMARY_SECTIONS.some((section) => section.id === "models"),
  );
  const supportedModules = [
    "studio", "history", "works", "assets", "gallery", "docs", "harness", "canvas",
    "video", "lapian", "logs", "models", "prompts", "collab", "settings", "workspace",
    "workspace-proto",
  ];
  const wrongRoutes = supportedModules.filter((moduleId) => {
    const parsed = parseModuleParam(moduleId);
    return parsed.module !== moduleId || parsed.invalid !== null;
  });
  check("导航：所有现有 module 深链仍原样解析", wrongRoutes.length === 0, wrongRoutes.join("/"));
  check(
    "导航：缺省进入创作空间，未知深链保留可见错误回退",
    [null, "", "  "].every((value) => parseModuleParam(value).module === "workspace") &&
      parseModuleParam("unknown-module").module === "history" &&
      parseModuleParam("unknown-module").invalid === "unknown-module",
  );
  check(
    "导航：模块地址更新保留其他查询参数和 hash",
    moduleHref("lapian", {
      pathname: "/studio",
      search: "?mode=preview&module=video&keep=1",
      hash: "#scene-2",
    }) === "/studio?mode=preview&module=lapian&keep=1#scene-2",
  );
  const shellCss = readFileSync(new URL("../src/components/shell.css", import.meta.url), "utf8");
  const sharedTokens = readFileSync(new URL("../../../design-system/yuncai/tokens.css", import.meta.url), "utf8");
  const reducedMotionCss = shellCss.slice(shellCss.indexOf("@media (prefers-reduced-motion: reduce)"));
  check(
    "应用壳：共享尺寸/间距/字号令牌、键盘焦点和 Reduced Motion 规则齐全",
    shellCss.includes("--yz-shell-space-4") &&
      shellCss.includes("--yz-shell-font-sm") &&
      sharedTokens.includes("--yz-shell-sidebar-width: 208px") &&
      sharedTokens.includes("--yz-shell-topbar-height: 54px") &&
      sharedTokens.includes("--yz-gradient-primary") &&
      shellCss.includes(".yz-shell-menu [role=\"menuitem\"]:focus-visible") &&
      reducedMotionCss.includes("animation: none !important") &&
      reducedMotionCss.includes("scroll-behavior: auto !important") &&
      reducedMotionCss.includes("transition: none !important"),
  );
  const expectedParents = {
    studio: "workspace", history: "works", assets: "works", gallery: "prompts",
    lapian: "video", collab: "harness", logs: "harness", settings: "models",
  };
  check(
    "导航：子页高亮所属目的地而非自身旧模块",
    Object.entries(expectedParents).every(([child, parent]) => activeSectionId(child) === parent),
  );
  check(
    "导航：旧版入口可达但不占主要视图标签",
    JSON.stringify(COMPATIBILITY_PAGES.map((page) => page.id)) ===
      JSON.stringify(["studio", "history", "assets"]) &&
      COMPATIBILITY_PAGES.every((page) =>
        sectionOf(page.id)?.pages.some((entry) => entry.id === page.id)) &&
      sectionPages(sectionOf("workspace")).every((page) => page.id !== "studio") &&
      sectionPages(sectionOf("works")).every((page) => !["history", "assets"].includes(page.id)),
  );
} catch (error) {
  check("导航映射回归可执行", false, String(error));
}

try {
  const { parseProjectMemory, applyMemoryToIntent, memoryContextSummary } = await import(
    "../src/lib/workspace/memory.model.ts"
  );
  const { routeImageProvider } = await import("../src/lib/workspace/routing.service.ts");
  const { composeArtboardNodes } = await import(
    "../src/lib/canvas/artboard-composer.service.ts"
  );

  const mem = parseProjectMemory(
    "p1",
    JSON.stringify({
      styleDirectives: "极简暖纸灰",
      palette: ["#E6E3DC", "#F05A36"],
      bannedElements: "霓虹渐变",
      defaultRatio: "16:9",
      defaultLongEdge: 1536,
      pinnedRefs: [{ path: "C:\\logo.png", name: "logo.png" }],
    }),
  );
  const applied = applyMemoryToIntent(
    {
      projectId: "p1",
      prompt: "桌面端登录页",
      refs: [{ path: "C:\\ref1.png", name: "ref1.png" }],
      params: { ratio: "16:9", longEdge: 1536, count: 1 },
      provider: null,
    },
    mem,
  );
  check(
    "项目记忆：解析、摘要与自动注入（合并常驻参考图+风格+禁用词）",
    !!mem &&
      memoryContextSummary(mem).includes("极简暖纸灰") &&
      applied.refs.length === 2 &&
      applied.prompt.includes("极简暖纸灰") &&
      applied.negativePrompt === "霓虹渐变",
    JSON.stringify({ refs: applied.refs.length, neg: applied.negativePrompt }),
  );

  const providers = [
    { id: "p-flux", name: "FLUX", baseUrl: "https://a.test", model: "flux-dev", provider: "openai", kind: "image", hasKey: true },
    { id: "p-seed", name: "即梦", baseUrl: "https://b.test", model: "doubao-seedream-4-5", provider: "volc", kind: "image", hasKey: true },
  ];
  const r1 = routeImageProvider({ prompt: "设计「云章」中文海报", hasMask: false, refCount: 0 }, providers, "p-flux");
  const r2 = routeImageProvider({ prompt: "换背景", hasMask: true, refCount: 1 }, providers, "p-flux");
  check(
    "语义路由：中文排版选中即梦、局部遮罩路由至本地桥",
    r1.providerId === "p-seed" && r1.taskTag === "chinese-typography" && r2.providerId === null && r2.taskTag === "inpaint",
    JSON.stringify({ r1: r1.providerId, r2: r2.taskTag }),
  );

  const artNodes = composeArtboardNodes({
    title: "登录页画板",
    x: 100,
    y: 200,
    width: 800,
    height: 600,
    backgroundPath: "C:\\bg.png",
    headline: "云章 Studio",
    subheadline: "下一代智能视觉创作平台",
  });
  check(
    "半结构化画板：生成 artboard group + 底图 + 可编辑文字层且 zIndex 递增",
    artNodes.length === 4 &&
      artNodes[0].kind === "group" &&
      artNodes[0].artboard === true &&
      artNodes[1].kind === "image" &&
      artNodes[2].kind === "text" &&
      (artNodes[2].zIndex ?? 0) > (artNodes[1].zIndex ?? 0),
    JSON.stringify(artNodes.map((n) => `${n.kind}:${n.zIndex}`)),
  );
} catch (error) {
  check("AGI 生图四步改造纯函数回归可执行", false, String(error));
}

if (NODE_ONLY) {
  const failedOnly = checks.filter(isFailed);
  const skipped = checks.filter((item) => item.skipped);
  const passed = checks.length - failedOnly.length - skipped.length;
  console.log(`\n[node-only] 共 ${checks.length} 项，通过 ${passed}，失败 ${failedOnly.length}，环境跳过 ${skipped.length}`);
  if (skipped.length > 0) {
    console.log("环境跳过项（需在普通终端复跑，不算通过）：");
    skipped.forEach((item) => console.log(`  - ${item.name} ${item.detail}`));
  }
  if (failedOnly.length > 0) {
    console.log("失败项：");
    failedOnly.forEach((item) => console.log(`  - ${item.name} ${item.detail}`));
    process.exit(1);
  }
  process.exit(0);
}

const browser = await (await import("puppeteer-core")).default.launch({
  executablePath: CHROME,
  headless: "new",
  args: ["--no-sandbox", "--disable-web-security", "--disable-dev-shm-usage"],
});

const page = await browser.newPage();
const errors = [];
/** 4xx/5xx 的具体 URL：控制台只会说「Failed to load resource: 404」，不给地址，
 *  排查时最想知道的就是哪个请求挂了，所以单独记一份。 */
const httpErrors = [];
/** 「定义好的 404」：`/api/pipeline/for-run` 用 404 表示「这一单不在任何流水线里」，
 *  前端已按 null 处理（harness-pipeline.service.ts），但浏览器照样把 404 记进 console。
 *  只有这一种 404 不算失败，其它 404 照旧。 */
let expected404 = 0;
page.on("pageerror", (error) => errors.push(String(error).slice(0, 200)));
page.on("console", (message) => {
  if (message.type() !== "error") return;
  const text = message.text();
  if (text.includes("404") && expected404 > 0) {
    expected404 -= 1;
    return;
  }
  errors.push(`console: ${text.slice(0, 160)}`);
});
page.on("response", (response) => {
  const url = response.url();
  if (response.status() >= 400) {
    httpErrors.push(`${response.status()} ${url.slice(0, 160)}`);
    if (response.status() === 404 && url.includes("/api/pipeline/for-run")) expected404 += 1;
  }
});
await page.setViewport({ width: 1440, height: 980 });

const text = () => page.evaluate(() => document.body.innerText.replace(/\n+/g, " | "));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function visit(module, marker, name) {
  errors.length = 0;
  httpErrors.length = 0;
  expected404 = 0;
  await page.goto(`${BASE}/?module=${module}`, { waitUntil: "networkidle2" });
  await sleep(1800);
  const body = await text();
  const detail = errors.length > 0 ? [...errors.slice(0, 2), ...httpErrors.slice(0, 3)].join(" / ") : "";
  check(name, body.includes(marker) && errors.length === 0, detail);
  return body;
}

// 1. 创作台（生成 + 修改 合并）
const studio = await visit("studio", "创作台", "创作台渲染");
// 输入区看 textarea 的 placeholder（空时间线的引导文案会随状态消失，placeholder 一直在）
const studioPlaceholders = await page.evaluate(() =>
  [...document.querySelectorAll("textarea, input")].map((x) => x.getAttribute("placeholder") || ""),
);
check(
  "创作台有对话输入区",
  studioPlaceholders.some((p) => p.includes("画面描述") || p.includes("修改")),
  studioPlaceholders.join(" / ") || studio.slice(0, 80),
);
check("创作台有参数 chip（比例/张数）", studio.includes("张") && studio.includes("3:2"), "");
check("创作台并列画布面板", studio.includes("画布"), "");

// 创作台右栏的结构约束（这三条都是真踩过的坑，别删）
const studioLayout = await page.evaluate(() => {
  const root = document.querySelector('[data-pane="canvas"]');
  const width = (sel) => document.querySelector(sel)?.getBoundingClientRect().width ?? 0;
  return {
    bar: !!root?.querySelector("[data-canvas-pane-bar]"),
    barButtons: [...(root?.querySelectorAll("[data-canvas-pane-bar] button") ?? [])].map(
      (button) => button.getAttribute("aria-label") || "",
    ),
    docks: document.querySelectorAll("[data-canvas-viewport-dock]").length,
    zooms: document.querySelectorAll("[data-canvas-zoom-controls]").length,
    chat: width('[data-pane="chat"]'),
    canvas: width('[data-pane="canvas"]'),
  };
});
const paneBarLabels = ["画布列表", "从历史加图", "导入 harness 轨迹", "新建文本节点", "新建提示词节点"];
check(
  "创作台画布栏有入口条（画布/历史/轨迹/文本/提示词）",
  studioLayout.bar && paneBarLabels.every((label) => studioLayout.barButtons.includes(label)),
  studioLayout.barButtons.join("/"),
);
// 曾经有两个缩放簇同时 absolute 在左下角，叠成一团（截图级 bug）
check(
  "创作台画布只有一套控制簇（无重复缩放条）",
  studioLayout.docks === 1 && studioLayout.zooms === 0,
  `dock=${studioLayout.docks} zoom=${studioLayout.zooms}`,
);
// 对话栏写过 lg:w-[380px] 但 flex-1 把宽度吃成 50/50，画布被压窄
check(
  "创作台对话栏 380px、画布占剩余宽度",
  studioLayout.chat > 340 &&
    studioLayout.chat < 420 &&
    studioLayout.canvas > studioLayout.chat + 100,
  `chat=${Math.round(studioLayout.chat)} canvas=${Math.round(studioLayout.canvas)}`,
);

// 3. 视频工作台（本地 ffmpeg 合成；AI 视频未接入 —— 页面必须如实标注）
const video = await visit("video", "视频工作台", "视频页渲染");
check(
  "视频页有本地合成与参数",
  video.includes("本地合成") && video.includes("720p") && video.includes("合成视频"),
  video.slice(0, 120),
);
check(
  "视频页有 AI 生成（本地媒体桥）模式",
  video.includes("AI 生成") && video.includes("本地媒体桥"),
  "",
);
check(
  "视频页如实说明 AI 生成的前提与边界",
  video.includes("worker") && video.includes("不做图生视频"),
  "",
);
check(
  "视频页有本地/历史/资产选图入口",
  video.includes("本地图片") && video.includes("历史 / 资产"),
  "",
);
check("视频页有片头/片尾卡入口", video.includes("片头卡") && video.includes("片尾卡"), "");
check("视频页有最近合成区", video.includes("最近合成"), "");
check("视频页有字幕入口提示", video.includes("字幕"), "");
check("视频页有铺满/完整适配", video.includes("铺满") && video.includes("留黑边"), "");
check(
  "视频页有硬切/淡入淡出/滑动/上滑/推近转场",
  video.includes("硬切") && video.includes("滑动") && video.includes("上滑") && video.includes("推近"),
  "",
);
check("视频页有配乐音量", video.includes("音量") && video.includes("淡出"), "");

// 3.5 画布
const canvas = await visit("canvas", "画布", "画布页渲染");
const canvasLabels = await page.evaluate(() =>
  [...document.querySelectorAll("[title]")].map((x) => x.getAttribute("title") || ""),
);
check(
  "画布工具栏有文本/提示词节点",
  canvasLabels.some((t) => t.includes("新建文本节点")) &&
    canvasLabels.some((t) => t.includes("新建提示词节点")),
  canvasLabels.slice(0, 3).join(" / "),
);

// 4. 历史
const history = await visit("history", "历史记录", "历史页渲染");
check("历史页有筛选与多选", history.includes("全部") && history.includes("多选"), "");
check("历史详情有「加入资产库」入口", history.includes("加入资产库"), "");

// 4.5 资产库：新建文本 → 加入画布（跨页联动）
const assets = await visit("assets", "资产库", "资产页渲染");
check(
  "资产页有导入图片与新建文本",
  assets.includes("导入图片") && assets.includes("新建文本"),
  assets.slice(0, 120),
);
await page.evaluate(() =>
  [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("新建文本"))?.click(),
);
await sleep(400);
await page.evaluate(() => {
  const inputs = [...document.querySelectorAll("input,textarea")];
  const setValue = (element, value) => {
    const proto = element.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const title = inputs.find((i) => i.getAttribute("placeholder")?.includes("名字"));
  const body = inputs.find((i) => i.getAttribute("placeholder")?.includes("粘贴提示词"));
  if (title) setValue(title, "回归素材");
  if (body) setValue(body, "回归测试正文：清晨薄雾里的青石庭院。");
});
await sleep(200);
await page.evaluate(() =>
  [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "保存")?.click(),
);
await sleep(700);
check("资产页能新建文本素材", (await text()).includes("回归素材"), "");
await page.evaluate(() =>
  [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "多选")?.click(),
);
await sleep(300);
await page.evaluate(() => document.querySelector("[data-asset-id]")?.click());
await sleep(300);
check("资产页多选能选中素材", (await text()).includes("已选 1 条"), "");
await page.evaluate(() =>
  [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("导出所选"))?.click(),
);
await sleep(300);
check("资产批量导出在预览里如实提示", (await text()).includes("批量导出需要桌面版"), "");
await page.evaluate(() =>
  [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("退出多选"))?.click(),
);
await sleep(300);
await page.evaluate(() =>
  [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("加入画布"))?.click(),
);
await sleep(1500);
check("资产能一键加入画布", (await text()).includes("回归素材"), "");

// 5. 任务
const harness = await visit("harness", "个任务", "任务页渲染");
check("任务页有运行/流水线切换", harness.includes("运行") && harness.includes("流水线"), "");
// 切到流水线视图
await page.evaluate(() => {
  [...document.querySelectorAll("button")].find((x) => x.textContent?.trim() === "流水线")?.click();
});
await sleep(1500);
const pipelines = await text();
check("流水线视图可用", pipelines.includes("新建流水线") || pipelines.includes("共 "), "");

// 5.5 协作：真实流水线 + 模式模板（装配自任务页数据）
const collab = await visit("collab", "多智能体协作", "协作页渲染");
check("协作页有模式模板与启动器", collab.includes("扇出") && collab.includes("接力"), "");
// Jev 状态灯只读真实 jev/decision 事件；没跑过是「尚无记录」，不许伪装成「已启用」
check(
  "协作页有 Jev 决策状态灯（真实事件/诚实空态）",
  collab.includes("Jev 决策层"),
  collab.slice(0, 160),
);

// 6. 模型中心
const models = await visit("models", "模型中心", "模型中心渲染");
check("模型中心有出图通道", models.includes("出图通道"), "");
await page.evaluate(() => {
  [...document.querySelectorAll("button")].find((x) => x.textContent?.trim() === "出图通道")?.click();
});
await sleep(1200);
const channels = await text();
check("出图通道显示媒体桥与火山", channels.includes("本地媒体桥") && channels.includes("火山方舟"), "");

// 7. 提示词
const prompts = await visit("prompts", "提示词", "提示词页渲染");
const promptPlaceholders = await page.evaluate(() =>
  [...document.querySelectorAll("input,textarea")].map((x) => x.getAttribute("placeholder") || ""),
);
check(
  "提示词页有搜索框（placeholder 在）",
  promptPlaceholders.some((p) => p.includes("搜索")),
  promptPlaceholders.join(" / "),
);

// 8. 设置
const settings = await visit("settings", "内置任务引擎", "设置页渲染");
check("设置页无模型配置（只有指路）", !settings.includes("新增模型") && settings.includes("账号"), "");
// 引擎已内置：不再有端口输入框，改成只读状态 + 数据目录
check("设置页有内置引擎与数据", settings.includes("内置任务引擎") && settings.includes("数据"), "");
check("设置页提供模型服务与提示词直达入口", settings.includes("模型服务") && settings.includes("提示词灵感"), "");
const modeControlCount = await page.$$eval("[data-provider-mode]", (buttons) => buttons.length);
check("设置页明确区分出图模式成本并保留两个模式控制", settings.includes("可能产生费用") && modeControlCount === 2, JSON.stringify({ modeControlCount }));
check("设置页有快捷键总表", settings.includes("快捷键") && settings.includes("Ctrl + Enter"), "");
check("设置页不再有端口配置", !settings.includes("保存端口"), settings.slice(0, 120));
// Jev 决策层配置入口（key 走凭据管理器，未配置时如实标回退）
check(
  "设置页有 Jev 决策层配置",
  settings.includes("Jev") && (settings.includes("未配置") || settings.includes("已启用") || settings.includes("浏览器预览")),
  settings.slice(0, 160),
);
await page.click(".yz-settings-shortcut-links .yz-settings-link-card:first-child");
await sleep(300);
const modelSettingsShortcut = await page.evaluate(() => new URLSearchParams(location.search).get("module"));
await page.click('aside [data-page="settings"]');
await sleep(350);
await page.click(".yz-settings-shortcut-links .yz-settings-link-card:last-child");
await sleep(300);
const promptSettingsShortcut = await page.evaluate(() => new URLSearchParams(location.search).get("module"));
check(
  "设置快捷入口：模型服务与提示词灵感回调到既有 module 页面",
  modelSettingsShortcut === "models" && promptSettingsShortcut === "prompts",
  JSON.stringify({ modelSettingsShortcut, promptSettingsShortcut }),
);

// 8.6 拉片（PRD 复刻：内置演示数据 + 四个视图）
const lapian = await visit("lapian", "拉片 ·", "拉片页渲染");
check(
  "拉片统计串与 PRD 附录一致",
  lapian.includes("正片 02:50.0") &&
    lapian.includes("4 场") &&
    lapian.includes("32 镜") &&
    lapian.includes("平均 5.31s") &&
    lapian.includes("每分钟 11.3 刀") &&
    lapian.includes("已复核 46 镜"),
  lapian.slice(0, 200),
);
check(
  "拉片有四个视图标签",
  ["时间轴", "拉片表", "场次与全片分析", "节奏与角色"].every((view) => lapian.includes(view)),
  "",
);
check("拉片时间轴有六轨提示", lapian.includes("场次·镜头·台词·人声·配乐·音效"), "");
check(
  "镜头详情卡有六项分析",
  ["镜头语言", "构图分析", "剪辑分析", "台词分析", "声画关系", "叙事分析"].every((key) =>
    lapian.includes(key),
  ),
  "",
);
check(
  "镜头详情卡有看图/自动徽标语义",
  lapian.includes("看图") && lapian.includes("自动："),
  "",
);

/** 按文字点一个按钮（四个视图标签、导出按钮都用它）。 */
const clickByText = async (label) => {
  await page.evaluate((value) => {
    const target = [...document.querySelectorAll("button")].find(
      (button) => (button.textContent || "").trim() === value,
    );
    target?.click();
  }, label);
  await sleep(700);
  return text();
};

const lapianTable = await clickByText("拉片表");
check(
  "拉片表有场分组头与三个导出按钮",
  lapianTable.includes("第 5 场") &&
    lapianTable.includes("不属于本片") &&
    lapianTable.includes("导出 CSV（精简）") &&
    lapianTable.includes("导出 CSV（完整）") &&
    lapianTable.includes("导出 Markdown"),
  lapianTable.slice(0, 160),
);
check(
  "拉片表有场次下拉与字段模式",
  lapianTable.includes("全部场次") && lapianTable.includes("精简字段"),
  "",
);

const lapianAnalysis = await clickByText("场次与全片分析");
check(
  "全片分析七维度齐全",
  ["结构", "节奏", "视听风格", "母题", "叙述方式", "可借鉴", "可改进"].every((key) =>
    lapianAnalysis.includes(key),
  ),
  "",
);
check(
  "场次分析卡有目标/阻力/节拍",
  lapianAnalysis.includes("目标") && lapianAnalysis.includes("阻力") && lapianAnalysis.includes("节拍"),
  "",
);

const lapianRhythm = await clickByText("节奏与角色");
check(
  "节奏与角色有曲线与两张表",
  lapianRhythm.includes("节奏曲线") &&
    lapianRhythm.includes("场次统计") &&
    lapianRhythm.includes("角色出镜") &&
    lapianRhythm.includes("博主"),
  "",
);
check(
  "角色出镜表数字与 PRD 一致",
  lapianRhythm.includes("9.8s") && lapianRhythm.includes("6%") && lapianRhythm.includes("创始人 Alex"),
  "",
);

// 8.7 拉片真实链·同卡可见：把 node 侧已落位的数据（真实截帧字节 → data URI）喂给真实页面，
// 断言**同一张镜头卡**里同时渲染「真实帧图 <img>」与「落位台词」。桌面版 thumbs 是本机
// 路径、由 asset:// 加载（同一组件同一渲染路径）；浏览器预览没有 asset 协议，data URI
// 才能让 <img> 真解码（naturalWidth > 0）。
if (lapianChain.ok && lapianChain.browserFixture) {
  errors.length = 0;
  httpErrors.length = 0;
  expected404 = 0;
  await page.goto(`${BASE}/?module=lapian&lapian-e2e=1`, { waitUntil: "networkidle2" });
  await sleep(1600);
  const seamReady = await page.evaluate(
    () => typeof window.__lapianE2E === "object" && window.__lapianE2E !== null,
  );
  check("拉片真实链：回归缝就位（?module=lapian&lapian-e2e=1）", seamReady, "");
  if (seamReady) {
    await page.evaluate((fixture) => window.__lapianE2E.replaceData(fixture), lapianChain.browserFixture);
    await sleep(500);
    await page.evaluate(() => window.__lapianE2E.gotoShot(2));
    await sleep(800);
    const card = await page.evaluate((cueText) => {
      const sections = [...document.querySelectorAll("section")];
      const hit = sections.find((section) =>
        [...section.querySelectorAll("img")].some((img) =>
          (img.getAttribute("alt") || "").startsWith("镜 2 关键帧"),
        ),
      );
      if (!hit) return { found: false, imgs: 0, decoded: 0, text: "" };
      const imgs = [...hit.querySelectorAll("img")].filter((img) =>
        (img.getAttribute("alt") || "").startsWith("镜 2 关键帧"),
      );
      return {
        found: true,
        imgs: imgs.length,
        decoded: imgs.filter((img) => img.naturalWidth > 0 && img.naturalHeight > 0).length,
        text: hit.innerText.replace(/\n+/g, " | "),
      };
    }, lapianChain.cue2);
    check(
      "拉片真实链：镜头卡同时渲染真实帧图与落位台词（同一张卡，帧图真解码）",
      card.found && card.imgs >= 3 && card.decoded >= 3 && card.text.includes(lapianChain.cue2),
      `imgs=${card.imgs} decoded=${card.decoded} 卡内文字=${String(card.text).slice(0, 90)}`,
    );
    check(
      "拉片真实链：header 统计串显示外挂字幕来源",
      (await text()).includes("台词：外挂字幕 回归字幕.srt"),
      "",
    );
  }
}

// 8.8 拉片 P3：可编辑字段（来源 reviewed）/ 表头排序 / 滚轮缩放 clamp —— 真实浏览器交互。
// 全部经真实组件事件路径：编辑走回归缝转发的 hook action（与卡片同一函数），排序真点表头，
// 缩放真在时间线容器上派发 wheel（组件挂的是非 passive 原生监听）。
// 需要 vite preview + Chrome；沙箱 piped-stdio spawn EPERM 时本段不执行（node 侧 P3 断言
// 已在 runLapianP3Checks 里跑过，浏览器层不算通过，见验收文档「未覆盖」）。
errors.length = 0;
httpErrors.length = 0;
expected404 = 0;
await page.goto(`${BASE}/?module=lapian&lapian-e2e=1`, { waitUntil: "networkidle2" });
/** 等缝就位且读盘结束（status != loading）：固定 sleep 在慢机器上会抖。 */
const waitForLapian = async (timeoutMs = 12000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await page.evaluate(() => {
      const seam = window.__lapianE2E;
      return seam ? { ready: true, status: seam.status() } : { ready: false, status: null };
    });
    if (state.ready && state.status !== "loading") return state.status;
    await sleep(300);
  }
  return null;
};
const initialStatus = await waitForLapian();
const p3Seam = await page.evaluate(() => {
  const seam = window.__lapianE2E;
  return {
    ready: typeof seam === "object" && seam !== null,
    actions: ["updateShotField", "updateShotLines", "updateShotAnalysis", "updateExtraField", "setZoom", "zoom", "saveNow"]
      .filter((name) => typeof seam?.[name] !== "function"),
  };
});
check(
  "拉片 P3：回归缝暴露编辑/缩放 action（?lapian-e2e=1）",
  p3Seam.ready && p3Seam.actions.length === 0,
  `missing=${p3Seam.actions.join(",")}`,
);
if (p3Seam.ready && p3Seam.actions.length === 0) {
  // ── 可编辑字段：改值 → 来源 reviewed（灰→黑）→ 演示态转项目态 ──────────────
  const editProbe = await page.evaluate(async () => {
    const seam = window.__lapianE2E;
    seam.gotoShot(1);
    seam.updateShotField(1, "size", "特写（P3 回归）");
    // setState 是异步的：必须等 React 提交后重新取窗口上的缝（它每次渲染都会换新闭包），
    // 否则读到的是更新前的 data() 快照（曾因此误报 value=待看图复核 source=null）。
    await new Promise((resolve) => setTimeout(resolve, 120));
    const fresh = window.__lapianE2E;
    const shot = fresh.data().shots.find((item) => item.id === 1);
    return { value: shot?.size ?? null, source: shot?.sources?.size ?? null, status: fresh.status() };
  });
  await sleep(600);
  check(
    "拉片 P3 编辑：字段值改掉 + 来源 reviewed（真实 hook action）",
    editProbe.value === "特写（P3 回归）" && editProbe.source === "reviewed",
    `value=${editProbe.value} source=${editProbe.source}`,
  );
  check(
    "拉片 P3 编辑：演示态编辑转项目态（markRealChange 已触发）",
    editProbe.status === "project",
    `status=${editProbe.status}（编辑前 ${initialStatus ?? "unknown"}）`,
  );
  const editDom = await page.evaluate(() => {
    const node = document.querySelector('[data-lapian-field="size"]');
    return { text: (node?.textContent ?? "").trim(), source: node?.getAttribute("data-lapian-source") ?? "" };
  });
  check(
    "拉片 P3 编辑：镜头卡该字段显示黑字（data-lapian-source=reviewed）且是新值",
    editDom.source === "reviewed" && editDom.text.includes("特写（P3 回归）"),
    JSON.stringify(editDom),
  );

  // ── 表头排序：真点表头三态，场分组内排序，分组保留 ──────────────────────────
  await clickByText("拉片表");
  const sortState = () =>
    page.evaluate(() => {
      const header = document.querySelector('[data-lapian-sort="镜号"]');
      const rows = [...document.querySelectorAll("[data-lapian-row-id]")].map((row) =>
        Number(row.getAttribute("data-lapian-row-id")),
      );
      return {
        direction: header?.getAttribute("data-lapian-sort-direction") ?? "",
        ariaSort: header?.closest("th")?.getAttribute("aria-sort") ?? "",
        rows,
      };
    });
  const clickSort = async () => {
    await page.evaluate(() => document.querySelector('[data-lapian-sort="镜号"]')?.click());
    await sleep(450);
    return sortState();
  };
  // 期望行序：场分组保留（按 data.scenes 顺序），组内按镜号 asc/desc；
  // 取消排序时回到原镜序（data.shots 过滤后的原顺序）。
  const expectedRows = await page.evaluate(() => {
    const data = window.__lapianE2E.data();
    return data.scenes.map((scene) =>
      data.shots.filter((shot) => shot.sceneId === scene.id).map((shot) => shot.id),
    );
  });
  const flat = (lists) => lists.flat();
  const ascExpected = flat(expectedRows.map((ids) => [...ids].sort((a, b) => a - b)));
  const descExpected = flat(expectedRows.map((ids) => [...ids].sort((a, b) => b - a)));
  const originalExpected = flat(expectedRows);
  const ascSort = await clickSort();
  check(
    "拉片 P3 排序：点表头升序（指示器 asc + 场内镜号升序 + 分组保留）",
    ascSort.direction === "asc" &&
      ascSort.ariaSort === "ascending" &&
      ascSort.rows.length === ascExpected.length &&
      ascSort.rows.every((id, index) => id === ascExpected[index]),
    `dir=${ascSort.direction} aria=${ascSort.ariaSort} rows=${ascSort.rows.slice(0, 6).join(",")}`,
  );
  const descSort = await clickSort();
  check(
    "拉片 P3 排序：再点降序（指示器 desc + 场内镜号降序）",
    descSort.direction === "desc" &&
      descSort.ariaSort === "descending" &&
      descSort.rows.length === descExpected.length &&
      descSort.rows.every((id, index) => id === descExpected[index]),
    `dir=${descSort.direction} rows=${descSort.rows.slice(0, 6).join(",")}`,
  );
  const noneSort = await clickSort();
  check(
    "拉片 P3 排序：第三下取消（指示器 none + 回到原镜序）",
    noneSort.direction === "none" &&
      noneSort.ariaSort === "none" &&
      noneSort.rows.length === originalExpected.length &&
      noneSort.rows.every((id, index) => id === originalExpected[index]),
    `dir=${noneSort.direction} rows=${noneSort.rows.slice(0, 6).join(",")}`,
  );

  // ── 滚轮缩放：时间线容器上真派发 wheel → zoom clamp 4..240 ──────────────────
  await page.evaluate(() => window.__lapianE2E.gotoShot(1)); // 回时间轴，缝的真实跳转
  await sleep(700);
  const wheelProbe = await page.evaluate(() => {
    const section = [...document.querySelectorAll("section")].find(
      (item) => item.querySelector("h2")?.textContent === "时间线",
    );
    const container = section?.querySelector(".overflow-x-auto");
    if (!container) return { found: false };
    const rect = container.getBoundingClientRect();
    const inside = new WheelEvent("wheel", {
      deltaY: -100,
      bubbles: true,
      cancelable: true,
      clientX: rect.left + 40,
      clientY: rect.top + 20,
    });
    container.dispatchEvent(inside);
    const outside = new WheelEvent("wheel", { deltaY: -100, bubbles: true, cancelable: true });
    document.body.dispatchEvent(outside);
    return { found: true, insidePrevented: inside.defaultPrevented, outsidePrevented: outside.defaultPrevented };
  });
  check(
    "拉片 P3 缩放：时间线内 wheel 被 preventDefault，页面其余区域不拦",
    wheelProbe.found && wheelProbe.insidePrevented === true && wheelProbe.outsidePrevented === false,
    JSON.stringify(wheelProbe),
  );
  const wheelZoom = async (deltaY, steps) =>
    page.evaluate(
      async ({ dy, count }) => {
        const section = [...document.querySelectorAll("section")].find(
          (item) => item.querySelector("h2")?.textContent === "时间线",
        );
        const container = section?.querySelector(".overflow-x-auto");
        if (!container) return { error: "no-timeline" };
        const rect = container.getBoundingClientRect();
        for (let index = 0; index < count; index += 1) {
          container.dispatchEvent(
            new WheelEvent("wheel", {
              deltaY: dy,
              bubbles: true,
              cancelable: true,
              clientX: rect.left + 40,
              clientY: rect.top + 20,
            }),
          );
          // 等 React 提交：组件里的 wheel 监听闭包持有当次渲染的 zoom
          await new Promise((resolve) => setTimeout(resolve, 90));
        }
        return { zoom: window.__lapianE2E.zoom() };
      },
      { dy: deltaY, count: steps },
    );
  const zoomedIn = await wheelZoom(-100, 12);
  check(
    "拉片 P3 缩放：连续滚轮放大 clamp 到上限 240（一格 100px ≈ ×1.5，与 +/- 同口径）",
    zoomedIn.zoom === 240,
    JSON.stringify(zoomedIn),
  );
  const zoomedOut = await wheelZoom(100, 24);
  check(
    "拉片 P3 缩放：连续滚轮缩小 clamp 到下限 4（不越过 4..240）",
    zoomedOut.zoom === 4,
    JSON.stringify(zoomedOut),
  );

  // ── 编辑持久化往返：浏览器预览的 readText/writeText 回落 localStorage，
  //    与桌面版 project.json 是同一份 store 契约；saveNow → 重载页面 → 读回同一份项目。──
  const saved = await page.evaluate(async () => {
    await window.__lapianE2E.saveNow();
    return { chip: (document.querySelector("[data-lapian-save-status]")?.textContent ?? "").trim() };
  });
  check(
    "拉片 P3 持久化：立即保存生效（保存状态 chip 不报失败）",
    saved.chip.length > 0 && !saved.chip.includes("保存失败"),
    saved.chip,
  );
  await page.goto(`${BASE}/?module=lapian&lapian-e2e=1`, { waitUntil: "networkidle2" });
  const reloadStatus = await waitForLapian();
  const reloaded = await page.evaluate(() => {
    const seam = window.__lapianE2E;
    if (!seam) return { ready: false };
    const shot = seam.data().shots.find((item) => item.id === 1);
    return { ready: true, size: shot?.size ?? null, source: shot?.sources?.size ?? null, status: seam.status(), zoom: seam.zoom() };
  });
  check(
    "拉片 P3 持久化：刷新后编辑值 + 来源 reviewed 仍在（真实 save→load 往返）",
    reloaded.ready &&
      reloaded.size === "特写（P3 回归）" &&
      reloaded.source === "reviewed" &&
      reloaded.status === "project",
    `${JSON.stringify(reloaded)} reloadStatus=${reloadStatus ?? "timeout"}`,
  );
  check(
    "拉片 P3 持久化：缩放偏好随项目恢复（最后一次滚轮值 4）",
    reloaded.ready && reloaded.zoom === 4,
    `zoom=${reloaded.zoom}`,
  );

  // ── 向光标缩放锚定（T2-ANCHOR-01）：S=0 与 S>0 两组，±1 格 wheel 后光标处时间漂移 < 0.5px ──
  // 做法：把时间线滚到指定位置 → 记光标处时间（offset / zoom，offset 含缩放前 scrollLeft）→
  // 在同一 clientX 派发 ±1 格 wheel → 等 React 提交后按新的 offset / zoom 反算时间 → 比较漂移。
  // 旧写法漏扣 scrollLeft：S=0 时看不出问题，S>0 时光标处时间会整体漂 S/zoomAfter 秒（S 像素）。
  //
  // 断言前提自给自足（t8 修复）：§8.7 把 6 秒回归片经 replaceData 写进 localStorage，§8.8 刷新后
  // 读到的可能就是它 —— zoom=24 时宽度 max(640, 6×24)=640px，比 1440 视口下的容器还窄，
  // scrollLeft 恒 0，S>0 两条会**假失败**（这是断言对前序数据的依赖，不是产品缺陷）。
  // 这里先用回归缝换一份 ≥600s 的数据（镜头/场次/台词都不动，只拉长 meta 时长），
  // 600×24 = 14400px 远超容器宽；再显式断言 scrollWidth − clientWidth > 0，让「前提」自己也能失败报警。
  const anchorData = await page.evaluate(() => {
    const seam = window.__lapianE2E;
    const data = seam.data();
    const totalDuration = Math.max(600, data.meta.totalDuration);
    seam.replaceData({
      ...data,
      meta: { ...data.meta, totalDuration, featureDuration: Math.max(600, data.meta.featureDuration) },
    });
    return { totalDuration, shots: data.shots.length, scenes: data.scenes.length };
  });
  await sleep(700);
  await page.evaluate(() => window.__lapianE2E?.gotoShot?.(1)); // 回时间轴，保证时间线已挂载
  await sleep(400);
  await page.evaluate(() => window.__lapianE2E?.setZoom?.(24));
  await sleep(400);
  const timelineMetrics = await page.evaluate(() => {
    const section = [...document.querySelectorAll("section")].find(
      (item) => item.querySelector("h2")?.textContent === "时间线",
    );
    const container = section?.querySelector(".overflow-x-auto");
    if (!container) return { error: "no-timeline" };
    return {
      scrollWidth: container.scrollWidth,
      clientWidth: container.clientWidth,
      scrollable: container.scrollWidth - container.clientWidth,
    };
  });
  check(
    "拉片 P3 锚定前提：时间线可横向滚动（长数据 ≥600s + zoom=24，scrollWidth > clientWidth）",
    timelineMetrics.error === undefined && timelineMetrics.scrollable > 0,
    JSON.stringify({ ...timelineMetrics, totalDuration: anchorData.totalDuration, shots: anchorData.shots }),
  );
  const anchorProbe = async ({ ratio, deltaY }) => {
    await page.evaluate((value) => window.__lapianE2E?.setZoom?.(value), 24);
    await sleep(350);
    const before = await page.evaluate((scrollRatio) => {
      const section = [...document.querySelectorAll("section")].find(
        (item) => item.querySelector("h2")?.textContent === "时间线",
      );
      const container = section?.querySelector(".overflow-x-auto");
      const content = container?.firstElementChild;
      if (!container || !content) return { error: "no-timeline" };
      const scrollable = container.scrollWidth - container.clientWidth;
      container.scrollLeft = Math.round(scrollable * scrollRatio);
      const rect = container.getBoundingClientRect();
      const clientX = rect.left + Math.min(200, Math.max(40, container.clientWidth / 2));
      const clientY = rect.top + 20;
      const zoom = window.__lapianE2E.zoom();
      const offset = clientX - content.getBoundingClientRect().left;
      return {
        clientX,
        clientY,
        zoom,
        offset,
        scrollLeft: container.scrollLeft,
        time: offset / zoom,
        scrollable,
        scrollWidth: container.scrollWidth,
        clientWidth: container.clientWidth,
      };
    }, ratio);
    if (before.error) return before;
    const after = await page.evaluate(
      async ({ clientX, clientY, dy, timeBefore }) => {
        const section = [...document.querySelectorAll("section")].find(
          (item) => item.querySelector("h2")?.textContent === "时间线",
        );
        const container = section?.querySelector(".overflow-x-auto");
        const content = container?.firstElementChild;
        if (!container || !content) return { error: "no-timeline" };
        container.dispatchEvent(
          new WheelEvent("wheel", { deltaY: dy, bubbles: true, cancelable: true, clientX, clientY }),
        );
        // 等 React 提交 + useLayoutEffect 还原 scrollLeft（wheel 监听闭包持有当次渲染的 zoom）
        await new Promise((resolve) => setTimeout(resolve, 260));
        const zoomAfter = window.__lapianE2E.zoom();
        const timeAfter = (clientX - content.getBoundingClientRect().left) / zoomAfter;
        return {
          zoomAfter,
          timeAfter,
          scrollLeftAfter: container.scrollLeft,
          driftPx: Math.abs(timeAfter - timeBefore) * zoomAfter,
        };
      },
      { clientX: before.clientX, clientY: before.clientY, dy: deltaY, timeBefore: before.time },
    );
    return { ...before, ...after };
  };
  const anchorAtStart = await anchorProbe({ ratio: 0, deltaY: -100 });
  check(
    "拉片 P3 锚定：S=0（未横向滚动）滚轮放大一格后光标处时间漂移 ≤ 0.5px（整数 scrollLeft 量化上限）",
    anchorAtStart.error === undefined &&
      anchorAtStart.scrollLeft === 0 &&
      anchorAtStart.zoomAfter !== anchorAtStart.zoom &&
      anchorAtStart.driftPx <= 0.5 + 1e-6,
    JSON.stringify({
      scrollLeft: anchorAtStart.scrollLeft,
      zoom: `${anchorAtStart.zoom}→${anchorAtStart.zoomAfter}`,
      driftPx: anchorAtStart.driftPx,
      totalDuration: anchorData.totalDuration,
      scrollWidth: anchorAtStart.scrollWidth,
      clientWidth: anchorAtStart.clientWidth,
      scrollable: anchorAtStart.scrollable,
      error: anchorAtStart.error,
    }),
  );
  const anchorAtMid = await anchorProbe({ ratio: 0.5, deltaY: -100 });
  check(
    "拉片 P3 锚定：S>0（横向滚到中段）滚轮放大一格后光标处时间漂移 ≤ 0.5px（整数 scrollLeft 量化上限；旧写法会漂 S 像素）",
    anchorAtMid.error === undefined &&
      anchorAtMid.scrollable > 0 &&
      anchorAtMid.scrollLeft > 0 &&
      anchorAtMid.zoomAfter !== anchorAtMid.zoom &&
      anchorAtMid.driftPx <= 0.5 + 1e-6,
    JSON.stringify({
      scrollLeft: anchorAtMid.scrollLeft,
      zoom: `${anchorAtMid.zoom}→${anchorAtMid.zoomAfter}`,
      driftPx: anchorAtMid.driftPx,
      totalDuration: anchorData.totalDuration,
      scrollWidth: anchorAtMid.scrollWidth,
      clientWidth: anchorAtMid.clientWidth,
      scrollable: anchorAtMid.scrollable,
      error: anchorAtMid.error,
    }),
  );
  const anchorAtMidOut = await anchorProbe({ ratio: 0.5, deltaY: 100 });
  check(
    "拉片 P3 锚定：S>0 缩小一格（24→16）同样锚住，漂移 ≤ 0.5px（整数 scrollLeft 量化上限）",
    anchorAtMidOut.error === undefined &&
      anchorAtMidOut.scrollable > 0 &&
      anchorAtMidOut.scrollLeft > 0 &&
      anchorAtMidOut.zoomAfter !== anchorAtMidOut.zoom &&
      anchorAtMidOut.driftPx <= 0.5 + 1e-6,
    JSON.stringify({
      scrollLeft: anchorAtMidOut.scrollLeft,
      zoom: `${anchorAtMidOut.zoom}→${anchorAtMidOut.zoomAfter}`,
      driftPx: anchorAtMidOut.driftPx,
      totalDuration: anchorData.totalDuration,
      scrollWidth: anchorAtMidOut.scrollWidth,
      clientWidth: anchorAtMidOut.clientWidth,
      scrollable: anchorAtMidOut.scrollable,
      error: anchorAtMidOut.error,
    }),
  );
}

// 8.9 运行日志页：读真实 harness runs。三种状态都诚实 —— 有 run 就列真实 run，
// 没有就是空态文案，读不到引擎就是降级文案；绝不把「没有」渲染成「正常」。
errors.length = 0;
httpErrors.length = 0;
expected404 = 0;
await page.goto(`${BASE}/?module=logs`, { waitUntil: "networkidle2" });
await sleep(2600);
const logsBody = await text();
check(
  "日志页渲染（真实 runs / 如实空态 / 如实降级，三选一）",
  logsBody.includes("运行日志") &&
    (logsBody.includes("条 run") || logsBody.includes("还没有跑过任务") || logsBody.includes("读不到引擎账本")),
  logsBody.slice(0, 160),
);
check("日志页无脚本错误", errors.length === 0, errors.slice(0, 2).concat(httpErrors.slice(0, 2)).join(" / "));

// 过滤断言：事件读到了才做（读不到时过滤逻辑已由 node 侧确定性断言锁住）。
const counterText = await page.evaluate(() => document.querySelector("[data-logs-counter]")?.textContent ?? "");
const counterMatch = /过滤后 (\d+) \/ 共 (\d+) 条事件/.exec(counterText);
if (counterMatch && Number(counterMatch[2]) > 0) {
  // 关键字无匹配 → 页面必须如实显示「没有匹配的事件」（不许渲染成正常列表）
  await page.evaluate(() => {
    const input = document.querySelector('input[aria-label="按关键字过滤事件"]');
    const proto = HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(input, "肯定不存在的关键字xyz");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await sleep(400);
  check("日志过滤：无匹配关键字时如实显示空态（不渲染假列表）", (await text()).includes("没有匹配的事件"), "");
  await page.evaluate(() => {
    const input = document.querySelector('input[aria-label="按关键字过滤事件"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await sleep(300);
  const counterAfter = await page.evaluate(() => document.querySelector("[data-logs-counter]")?.textContent ?? "");
  const afterMatch = /过滤后 (\d+) \/ 共 (\d+) 条事件/.exec(counterAfter);
  check(
    "日志过滤：清空关键字后计数恢复（过滤后=共）",
    afterMatch !== null && afterMatch[1] === afterMatch[2],
    counterAfter.trim(),
  );
} else {
  check(
    "日志过滤：事件未加载（引擎不可达或这条 run 没有事件）——页面仍处于诚实状态",
    logsBody.includes("读不到引擎账本") || logsBody.includes("还没有可读的事件") || logsBody.includes("读不到"),
    `counter=${counterText.trim() || "（无计数条）"}`,
  );
}

// 8.16 拟人助理面板（?assistant-e2e=1 注入假依赖；不请求真实上游、不耗额度）
await page.goto(`${BASE}/?module=studio&assistant-e2e=1`, { waitUntil: "networkidle2" });
await sleep(900);
const assistantSeam = await page.evaluate(
  () => typeof window.__assistantE2E === "object" && window.__assistantE2E !== null,
);
check("助理面板：回归缝就位（?assistant-e2e=1）", assistantSeam, String(assistantSeam));
await page.evaluate(() => document.querySelector("[data-assistant-toggle]")?.click());
await sleep(300);
const assistantOpen = await page.evaluate(() => !!document.querySelector("[data-assistant-panel]"));
check("助理面板：点悬浮按钮能打开面板", assistantOpen, String(assistantOpen));

// 历史记录：浏览器预览的 readText 回落 localStorage（key = canvas:<path>），
// 种一条「上次运行」的审计，刷新后面板应能读出来。
await page.evaluate(() => {
  const line = JSON.stringify({
    ts: Date.now(),
    kind: "step-done",
    text: "上次运行的产物：C:\\fake\\old.png",
  });
  window.localStorage.setItem("canvas:云章\\assistant\\audit.jsonl", `${line}\n`);
});
await page.reload({ waitUntil: "networkidle2" });
await sleep(700);
await page.evaluate(() => document.querySelector("[data-assistant-toggle]")?.click());
await sleep(300);
const assistantHistory = await page.evaluate(
  () => document.querySelector("[data-assistant-history]")?.textContent ?? "",
);
check(
  "助理面板：能读上次运行的审计（历史记录可见）",
  assistantHistory.includes("上次运行的产物"),
  assistantHistory.slice(0, 160),
);

const assistantPlan = await page.evaluate(async () => {
  window.__assistantE2E.fake("ok");
  window.__assistantE2E.plan({ sourceImage: "C:\\in.png", exportPath: "D:\\out\\short.mp4" });
  await new Promise((resolve) => setTimeout(resolve, 150));
  const items = [...document.querySelectorAll("[data-assistant-plan] li")].map(
    (node) => node.textContent || "",
  );
  return {
    phase: window.__assistantE2E.state().phase,
    items,
    confirmButton: !!document.querySelector("[data-assistant-confirm]"),
  };
});
check(
  "助理面板：计划 3 步上屏、导出标「危险」、出现确认按钮",
  assistantPlan.phase === "awaiting-confirm" &&
    assistantPlan.items.length === 3 &&
    assistantPlan.items.some((item) => item.includes("危险")) &&
    assistantPlan.confirmButton,
  JSON.stringify(assistantPlan).slice(0, 240),
);

const assistantDone = await page.evaluate(async () => {
  const running = window.__assistantE2E.confirm();
  // 出图后进入选择态：由回归脚本替用户挑 2 个（真实面板需要用户点选）。
  await new Promise((resolve) => setTimeout(resolve, 200));
  const selection = window.__assistantE2E.state().selection;
  const picked = selection ? window.__assistantE2E.choose(selection.candidates.slice(0, 2)) : false;
  await running;
  await new Promise((resolve) => setTimeout(resolve, 200));
  const results = [...document.querySelectorAll("[data-assistant-results] li")].map(
    (node) => node.textContent || "",
  );
  return {
    phase: window.__assistantE2E.state().phase,
    results,
    audit: window.__assistantE2E.state().audit.length,
    picked,
  };
});
check(
  "助理面板：确认后需挑候选，挑完跑完 3 步且结果/审计上屏",
  assistantDone.phase === "done" &&
    assistantDone.picked &&
    assistantDone.results.length === 3 &&
    assistantDone.audit >= 6,
  JSON.stringify(assistantDone).slice(0, 240),
);

const artifactView = await page.evaluate(() => ({
  imgs: document.querySelectorAll("[data-assistant-artifacts] img").length,
  text: document.querySelector("[data-assistant-artifacts]")?.textContent || "",
  title:
    document
      .querySelector("[data-assistant-artifacts] span[title]")
      ?.getAttribute("title") || "",
}));
check(
  "助理面板：产物列表有缩略图/步骤标记/来源摘要（可核对）",
  artifactView.imgs >= 2 &&
    artifactView.text.includes("step-1") &&
    /已生成|已导出到|成片已生成/.test(artifactView.title),
  JSON.stringify(artifactView).slice(0, 200),
);

const avatarDone = await page.evaluate(() =>
  document.querySelector("[data-assistant-avatar-mood]")?.getAttribute("data-assistant-avatar-mood"),
);
check("助理面板：完成后形象切到成功表情（状态驱动）", avatarDone === "done", String(avatarDone));

const assistantFail = await page.evaluate(async () => {
  window.__assistantE2E.fake("fail");
  window.__assistantE2E.plan({ sourceImage: "C:\\in.png", exportPath: "D:\\out\\x.mp4" });
  await new Promise((resolve) => setTimeout(resolve, 120));
  await window.__assistantE2E.confirm();
  await new Promise((resolve) => setTimeout(resolve, 200));
  const panelText = document.querySelector("[data-assistant-panel]")?.textContent ?? "";
  return {
    phase: window.__assistantE2E.state().phase,
    showsReason: panelText.includes("假服务失败"),
    track: !!document.querySelector("[data-assistant-track]"),
  };
});
check(
  "助理面板：任务失败时显示原因与「继续跟踪」入口（不显示成功态）",
  assistantFail.phase === "error" && assistantFail.showsReason && assistantFail.track,
  JSON.stringify(assistantFail).slice(0, 200),
);

// 8.21 拟人助理：主线验收（假服务；拒绝/取消/重试不重复下单/重启恢复/审计无密钥）
await page.goto(`${BASE}/?module=studio&assistant-e2e=1`, { waitUntil: "networkidle2" });
await sleep(700);
await page.evaluate(() => document.querySelector("[data-assistant-toggle]")?.click());
await sleep(250);

const rejectCase = await page.evaluate(async () => {
  const seam = window.__assistantE2E;
  seam.resetStats();
  seam.fake("ok");
  seam.plan({ sourceImage: "C:\\in.png", exportPath: "D:\\out\\r.mp4" });
  await new Promise((resolve) => setTimeout(resolve, 120));
  seam.reject();
  await new Promise((resolve) => setTimeout(resolve, 60));
  return {
    phase: seam.state().phase,
    cancelled: seam.state().cancelled,
    stats: seam.stats(),
    results: seam.state().results.length,
  };
});
check(
  "主线E2E：拒绝确认后不执行任何受保护操作",
  rejectCase.phase === "idle" &&
    rejectCase.cancelled &&
    rejectCase.stats.submit === 0 &&
    rejectCase.stats.render === 0 &&
    rejectCase.results === 0,
  JSON.stringify(rejectCase),
);

// 导出同名：面板必须显示「覆盖 / 换个位置 / 取消」三个入口，且取消走真实状态。
// 计划参数可改：改秒数后计划版本 +1、第 2 步标题跟着变（DOM 层验证，不只 node）。
const editUi = await page.evaluate(async () => {
  const seam = window.__assistantE2E;
  seam.fake("ok");
  seam.plan({ sourceImage: "C:\\in.png", exportPath: "D:\\out\\e.mp4" });
  await new Promise((resolve) => setTimeout(resolve, 120));
  const before = seam.state().plan;
  const input = document.querySelector("[data-assistant-arg-seconds]");
  if (!input) return { ok: false, reason: "no-input" };
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  // 面板是「失焦提交」（onBlur）：设值后真的 focus+blur 一次，才等于用户改完点别处。
  setter.call(input, "20");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.focus();
  input.blur();
  await new Promise((resolve) => setTimeout(resolve, 150));
  const after = seam.state().plan;
  const step2 = after?.items?.[1]?.title ?? "";
  return {
    ok: true,
    versionBefore: before?.version ?? 0,
    versionAfter: after?.version ?? 0,
    step2,
    seconds: after?.items?.[1]?.args?.seconds ?? null,
  };
});
check(
  "主线E2E：面板改秒数→计划版本+1、第2步标题变成 20 秒",
  editUi.ok &&
    editUi.versionAfter > editUi.versionBefore &&
    Number(editUi.seconds) === 20 &&
    editUi.step2.includes("20"),
  JSON.stringify(editUi).slice(0, 160),
);

// 计划每一步都要能看到「完成条件」（提示词 4.1：成功条件是什么）。
const criteriaUi = await page.evaluate(async () => {
  const seam = window.__assistantE2E;
  seam.fake("ok");
  seam.plan({ sourceImage: "C:\\in.png", exportPath: "D:\\out\\k.mp4" });
  await new Promise((resolve) => setTimeout(resolve, 120));
  const rows = Array.from(document.querySelectorAll("[data-assistant-criteria]"));
  return { count: rows.length, text: rows.map((row) => row.textContent ?? "").join(" | ") };
});
check(
  "主线E2E：计划每步显示「完成条件」（不是只给标题和风险）",
  criteriaUi.count === 3 &&
    criteriaUi.text.includes("文件真实存在"),
  JSON.stringify(criteriaUi).slice(0, 160),
);

const conflictUi = await page.evaluate(async () => {
  const seam = window.__assistantE2E;
  seam.resetStats();
  seam.fake("conflict");
  seam.plan({ sourceImage: "C:\\in.png", exportPath: "D:\\out\\same.mp4" });
  await new Promise((resolve) => setTimeout(resolve, 120));
  seam.confirm();
  for (let i = 0; i < 200 && seam.state().phase !== "selecting"; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const selection = seam.state().selection;
  seam.choose(selection ? selection.candidates.slice(0, 1) : []);
  for (let i = 0; i < 200 && seam.state().phase !== "clarification"; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const panel = document.querySelector("[data-assistant-panel]");
  const shown = {
    conflicted: !!document.querySelector("[data-assistant-conflict]"),
    overwrite: !!document.querySelector("[data-assistant-overwrite]"),
    changePath: !!document.querySelector("[data-assistant-change-path]"),
    reject: !!document.querySelector("[data-assistant-reject-overwrite]"),
    text: panel?.textContent?.includes("目标已存在") ?? false,
  };
  document.querySelector("[data-assistant-reject-overwrite]")?.click();
  await new Promise((resolve) => setTimeout(resolve, 80));
  return { shown, phase: seam.state().phase, stats: seam.stats() };
});
check(
  "主线E2E：导出同名时面板给出「换位置/覆盖/取消」，取消后状态为 cancelled",
  conflictUi.shown.conflicted &&
    conflictUi.shown.overwrite &&
    conflictUi.shown.changePath &&
    conflictUi.shown.reject &&
    conflictUi.shown.text &&
    conflictUi.phase === "cancelled" &&
    conflictUi.stats.submit === 1 &&
    conflictUi.stats.render === 1,
  JSON.stringify(conflictUi),
);

const cancelCase = await page.evaluate(async () => {
  const seam = window.__assistantE2E;
  seam.resetStats();
  seam.fake("ok");
  seam.plan({ sourceImage: "C:\\in.png", exportPath: "D:\\out\\c.mp4" });
  await new Promise((resolve) => setTimeout(resolve, 80));
  const running = seam.confirm();
  let waited = 0;
  while (seam.state().phase !== "selecting" && waited < 2000) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    waited += 10;
  }
  seam.cancel();
  await running;
  await new Promise((resolve) => setTimeout(resolve, 80));
  return { phase: seam.state().phase, stats: seam.stats(), cancelled: seam.state().cancelled };
});
check(
  "主线E2E：取消有真实状态反馈且不继续合成",
  cancelCase.phase === "idle" &&
    cancelCase.cancelled &&
    cancelCase.stats.submit === 1 &&
    cancelCase.stats.render === 0,
  JSON.stringify(cancelCase),
);

const retryCase = await page.evaluate(async () => {
  const seam = window.__assistantE2E;
  seam.resetStats();
  seam.fake("fail");
  seam.plan({ sourceImage: "C:\\in.png", exportPath: "D:\\out\\f.mp4" });
  await new Promise((resolve) => setTimeout(resolve, 80));
  await seam.confirm();
  const retry = await seam.retry();
  return { phase: seam.state().phase, retry, stats: seam.stats() };
});
check(
  "主线E2E：出图失败后重试不重复下单（拒绝自动重跑）",
  retryCase.phase === "error" && retryCase.retry.ok === false && retryCase.stats.submit === 1,
  JSON.stringify(retryCase).slice(0, 220),
);

// 执行中切换页面：任务不中断、面板状态保留、回来后能继续挑候选跑完。
const pageSwitch = { picked: null, keep: null, done: null };
await page.evaluate(async () => {
  const seam = window.__assistantE2E;
  seam.resetStats();
  seam.fake("ok");
  seam.plan({ sourceImage: "C:\\in.png", exportPath: "D:\\out\\s.mp4" });
  await new Promise((resolve) => setTimeout(resolve, 80));
  // 不 await confirm（它在跑完整条计划后才 resolve）；用轮询观察状态。
  seam.confirm();
  for (let i = 0; i < 60; i += 1) {
    if (seam.state().phase === "selecting") break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
});
pageSwitch.picked = await page.evaluate(() => window.__assistantE2E.state().phase);
await page.evaluate(() => {
  // 新壳（2026-11-18）侧栏文案改为「自由画布」：改用稳定的 data-section 锚点。
    const target = document.querySelector("aside [data-section='canvas']");
    target?.click();
});
await sleep(350);
pageSwitch.keep = await page.evaluate(() => ({
  phase: window.__assistantE2E.state().phase,
  panel: !!document.querySelector("[data-assistant-panel]"),
}));
await page.evaluate(() => {
  // 新壳下旧创作台走兼容菜单；这里回创作空间即可（面板全局挂载，断言目标一致）。
    const target = document.querySelector("aside [data-section='workspace']");
    target?.click();
});
await sleep(350);
pageSwitch.done = await page.evaluate(async () => {
  const seam = window.__assistantE2E;
  const selection = seam.state().selection;
  seam.choose(selection ? selection.candidates.slice(0, 2) : []);
  for (let i = 0; i < 120; i += 1) {
    if (seam.state().phase === "done") break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return { phase: seam.state().phase, submit: seam.stats().submit };
});
check(
  "主线E2E：执行中切换到画布再回来，任务不中断、面板保留并跑完",
  pageSwitch.picked === "selecting" &&
    pageSwitch.keep.phase === "selecting" &&
    pageSwitch.keep.panel &&
    pageSwitch.done.phase === "done" &&
    pageSwitch.done.submit === 1,
  JSON.stringify(pageSwitch).slice(0, 240),
);

// 流程模板（M2-6）：注入→应用（按模板参数重建计划）→存→删。
const tplCase = await page.evaluate(async () => {
  const seam = window.__assistantE2E;
  seam.fake("ok");
  seam.resetStats();
  seam.plan({ sourceImage: "C:\\in.png", exportPath: "D:\\out\\s.mp4" });
  await new Promise((resolve) => setTimeout(resolve, 60));
  seam.setTemplates([
    {
      id: "tpl-t1",
      name: "我的30秒",
      seconds: 30,
      variants: 2,
      pick: 2,
      title: "模板标题",
      source: "user",
      createdAt: 1,
      updatedAt: 1,
    },
  ]);
  const applied = seam.applyTemplateById("tpl-t1");
  const st = seam.state();
  const step1 = st.plan?.items?.find(
    (item) => item.skill === "image.generate" || item.skill === "image.edit",
  );
  const step2 = st.plan?.items?.find((item) => item.skill === "video.compose");
  return {
    applied,
    phase: st.phase,
    variants: step1?.args?.count,
    seconds: step2?.args?.seconds,
    pick: step2?.args?.pick,
    title: step2?.args?.title ?? "",
    sourceImage: step1?.args?.sourceImage,
    exportPath: st.plan?.items?.find((item) => item.skill === "file.export")?.args?.path,
  };
});
check(
  "主线E2E：应用模板=按模板参数重建计划（张2/秒30/挑2/标题，引用图与导出路径沿用）",
  tplCase.applied &&
    tplCase.phase === "awaiting-confirm" &&
    tplCase.variants === 2 &&
    tplCase.seconds === 30 &&
    tplCase.pick === 2 &&
    tplCase.title === "模板标题" &&
    tplCase.sourceImage === "C:\\in.png" &&
    tplCase.exportPath === "D:\\out\\s.mp4",
  JSON.stringify(tplCase),
);

// 模板 UI 可见性：等确认态出现模板区块（下拉/应用/存/删），别让接线悄悄断了。
const tplUi = await page.evaluate(() => {
  const block = document.querySelector("[data-assistant-templates]");
  return {
    visible: !!block,
    select: !!document.querySelector("[data-assistant-template-select]"),
    apply: !!document.querySelector("[data-assistant-template-apply]"),
    save: !!document.querySelector("[data-assistant-template-save]"),
    del: !!document.querySelector("[data-assistant-template-delete]"),
    name: !!document.querySelector("[data-assistant-template-name]"),
  };
});
check(
  "主线E2E：等确认态模板区块齐全（下拉/应用/存/删/名字输入都在）",
  tplUi.visible && tplUi.select && tplUi.apply && tplUi.save && tplUi.del && tplUi.name,
  JSON.stringify(tplUi),
);



const tplSaved = await page.evaluate(async () => {
  const seam = window.__assistantE2E;
  const message = await seam.saveTemplate("浏览器E2E模板");
  const stored = seam.templates().find((item) => item.name === "浏览器E2E模板");
  return {
    message,
    count: seam.templates().length,
    seconds: stored?.seconds,
    variants: stored?.variants,
    pick: stored?.pick,
    updatedAt: stored?.updatedAt,
  };
});
check(
  "主线E2E：存当前参数为模板（浏览器无盘=内存生效，参数取自当前计划）",
  tplSaved.count === 2 &&
    tplSaved.seconds === 30 &&
    tplSaved.variants === 2 &&
    tplSaved.pick === 2 &&
    typeof tplSaved.updatedAt === "number",
  JSON.stringify(tplSaved).slice(0, 200),
);

const tplRemoved = await page.evaluate(async () => {
  const seam = window.__assistantE2E;
  const target = seam.templates().find((item) => item.name === "浏览器E2E模板");
  const message = await seam.deleteTemplateById(target.id);
  return { message, count: seam.templates().length, left: seam.templates()[0]?.name };
});
check(
  "主线E2E：删除模板只删该条（其它保留）",
  tplRemoved.count === 1 && tplRemoved.left === "我的30秒",
  JSON.stringify(tplRemoved),
);

// 自动挑选（M2-3）：真实 DOM 输入规则 → 按规则挑 → 审计记规则 → 跑完不重复下单。
const autoPick = { phase: null, auditHit: false, done: null };
await page.evaluate(async () => {
  const seam = window.__assistantE2E;
  seam.fake("ok");
  seam.resetStats();
  seam.plan({ sourceImage: "C:\\in.png", exportPath: "D:\\out\\s.mp4" });
  await new Promise((resolve) => setTimeout(resolve, 80));
  window.__autoPickRun = seam.confirm();
  for (let i = 0; i < 60; i += 1) {
    if (seam.state().phase === "selecting") break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
});
await page.evaluate(() => {
  const input = document.querySelector("[data-assistant-autopick-rule]");
  const run = document.querySelector("[data-assistant-autopick-run]");
  if (input && run) {
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value",
    ).set;
    setter.call(input, "前2张");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    run.click();
  }
});
await page.evaluate(async () => {
  await window.__autoPickRun;
});
autoPick.auditHit = await page.evaluate(() => {
  const seam = window.__assistantE2E;
  return JSON.stringify(seam.state().audit).includes("按规则");
});
autoPick.done = await page.evaluate(() => {
  const seam = window.__assistantE2E;
  return { phase: seam.state().phase, submit: seam.stats().submit };
});
check(
  "主线E2E：自动挑「前2张」按规则挑完并写审计（submit=1 不重复下单）",
  autoPick.auditHit && autoPick.done.phase === "done" && autoPick.done.submit === 1,
  JSON.stringify(autoPick),
);

// 计划级规则（M2-3）：计划带 rule → 确认后不等手挑、自动按规则挑完；summary 明示授权。
const planRule = { done: null, summary: "", auditHit: false };
await page.evaluate(async () => {
  const seam = window.__assistantE2E;
  seam.fake("ok");
  seam.resetStats();
  seam.plan({ sourceImage: "C:\\in.png", exportPath: "D:\\out\\s.mp4", pickRule: "按顺序" });
  await new Promise((resolve) => setTimeout(resolve, 80));
  return (
    seam
      .state()
      .plan?.items?.find((item) => item.skill === "video.compose")
    ?.summary ?? ""
  );
}).then((summary) => {
  planRule.summary = summary;
});
await page.evaluate(async () => {
  await window.__assistantE2E.confirm();
});
planRule.done = await page.evaluate(() => {
  const seam = window.__assistantE2E;
  return {
    phase: seam.state().phase,
    submit: seam.stats().submit,
    auditHit: JSON.stringify(seam.state().audit).includes("计划级规则"),
  };
});
check(
  "主线E2E：计划级规则确认即自动挑（不等手挑、审计带「计划级规则」、summary 明示授权）",
  planRule.done.phase === "done" &&
    planRule.done.submit === 1 &&
    planRule.done.auditHit &&
    planRule.summary.includes("规则") &&
    planRule.summary.includes("授权"),
  JSON.stringify(planRule).slice(0, 240),
);

// M2-5 证据：助理整理画布的 ops 真的进了 undo 历史（切到画布页驱动回归缝）。
const canvasUndo = { nav: false, before: null, afterAdd: null, afterUndo: null };
await page.evaluate(() => {
  // 新壳（2026-11-18）侧栏文案改为「自由画布」：改用稳定的 data-section 锚点。
    const target = document.querySelector("aside [data-section='canvas']");
    target?.click();
});
await page.waitForFunction(() => window.__assistantCanvas !== undefined, { timeout: 15000 });
canvasUndo.nav = true;
canvasUndo.before = await page.evaluate(() => ({
  nodes: window.__assistantCanvas.nodeCount(),
  undo: window.__assistantCanvas.undoCount(),
}));
await page.evaluate(async () => {
  await window.__assistantCanvas.organize([{ type: "addText", text: "助理M2五验证" }]);
});
canvasUndo.afterAdd = await page.evaluate(() => ({
  nodes: window.__assistantCanvas.nodeCount(),
  undo: window.__assistantCanvas.undoCount(),
  visible: document.body.innerText.includes("助理M2五验证"),
}));
await page.evaluate(() => {
  window.__assistantCanvas.undo();
});
await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 120)));
canvasUndo.afterUndo = await page.evaluate(() => ({
  nodes: window.__assistantCanvas.nodeCount(),
  visible: document.body.innerText.includes("助理M2五验证"),
}));
check(
  "M2-5：助理整理画布写入 undo 历史（加节点 undo+1、撤销后节点消失、数量还原）",
  canvasUndo.nav &&
    canvasUndo.afterAdd.nodes === canvasUndo.before.nodes + 1 &&
    canvasUndo.afterAdd.undo > canvasUndo.before.undo &&
    canvasUndo.afterAdd.visible &&
    canvasUndo.afterUndo.nodes === canvasUndo.before.nodes &&
    !canvasUndo.afterUndo.visible,
  JSON.stringify(canvasUndo),
);

// M2-5 可达性（用户路径）：画布页开着时在面板输入「整理画布」→ 意图 → 计划 → 真实 handler → 摘要进审计。
const canvasEntry = { planned: null, done: null };
await page.evaluate(async () => {
  const seam = window.__assistantE2E;
  seam.resetStats();
  seam.cancel(); // 上一个测试可能留着旧计划：先清到 idle，避免等待循环撞上残留状态。
  await new Promise((resolve) => setTimeout(resolve, 80));
  document.body.dataset.sendTrace = "";
  const input = document.querySelector("[data-assistant-input]");
  const send = document.querySelector("[data-assistant-send]");
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  setter.call(input, "整理画布");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  send.click();
  for (let i = 0; i < 40; i += 1) {
    if (seam.state().plan?.items?.[0]?.skill === "canvas.organize") break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return seam.state().plan?.items?.map((item) => item.skill) ?? [];
}).then((skills) => {
  canvasEntry.planned = skills;
});
canvasEntry.done = await page.evaluate(async () => {
  const seam = window.__assistantE2E;
  await seam.confirm();
  const st = seam.state();
  return {
    phase: st.phase,
    detail: st.results.map((item) => item.detail).join(" | "),
  };
});
check(
  "M2-5 可达性：面板输入「整理画布」→ 单步计划真实执行（审计/结果带真实摘要，不再空话）",
  Array.isArray(canvasEntry.planned) &&
    canvasEntry.planned.length === 1 &&
    canvasEntry.planned[0] === "canvas.organize" &&
    canvasEntry.done.phase === "done" &&
    /新增|自动布局/.test(canvasEntry.done.detail),
  JSON.stringify(canvasEntry).slice(0, 240),
);

// 回到创作台，后续断言继续用面板 seam。
await page.evaluate(() => {
  // 新壳下旧创作台走兼容菜单；这里回创作空间即可（面板全局挂载，断言目标一致）。
    const target = document.querySelector("aside [data-section='workspace']");
    target?.click();
});
await sleep(250);

// 「变体→挑一张导出」形状（M2-6b）：seam 建计划 → 计划卡片说明挑 1 张 → 确认后进挑选门 → 跑完。
const pickExport = { planned: null, summary: "", limit: null, done: null };
await page.evaluate(async () => {
  const seam = window.__assistantE2E;
  seam.resetStats();
  seam.cancel();
  await new Promise((resolve) => setTimeout(resolve, 80));
  seam.planVariantsExport({ sourceImage: "C:\\in.png", exportPath: "D:\\out\\pick.png" });
  await new Promise((resolve) => setTimeout(resolve, 80));
  const st = seam.state();
  return {
    skills: st.plan?.items?.map((item) => item.skill) ?? [],
    summary:
      st.plan?.items?.find((item) => item.skill === "file.export")?.summary ?? "",
  };
}).then((planned) => {
  pickExport.planned = planned.skills;
  pickExport.summary = planned.summary;
});
const pickExportRun = await page.evaluate(async () => {
  const seam = window.__assistantE2E;
  const run = seam.confirm();
  for (let i = 0; i < 40; i += 1) {
    if (seam.state().phase === "selecting") break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const limit = seam.state().selection?.limit ?? null;
  const candidates = seam.state().selection?.candidates ?? [];
  seam.choose(candidates.slice(0, 1));
  await run;
  return { phase: seam.state().phase, submit: seam.stats().submit, limit };
});
pickExport.limit = pickExportRun.limit;
pickExport.done = { phase: pickExportRun.phase, submit: pickExportRun.submit };
check(
  "主线E2E：变体→挑一张导出（计划说明挑 1 张、挑选门 limit 1、跑完不重复下单）",
  Array.isArray(pickExport.planned) &&
    pickExport.planned.join(",") === "image.edit,file.export" &&
    pickExport.summary.includes("挑 1 张") &&
    pickExport.limit === 1 &&
    pickExport.done.phase === "done" &&
    pickExport.done.submit === 1,
  JSON.stringify(pickExport).slice(0, 260),
);

const auditSafe = await page.evaluate(() => {
  const text = JSON.stringify(window.__assistantE2E.state().audit);
  return {
    // 注意：task-xxx / session-xxx 里含 "sk-"，用前置非字母边界避免误报。
    hasKeyLike: /(^|[^a-z])sk-[A-Za-z0-9]{6,}|api[_-]?key|bearer\s+[a-z0-9]{6,}/i.test(text),
    count: window.__assistantE2E.state().audit.length,
  };
});
check(
  "主线E2E：审计不含密钥类字样",
  !auditSafe.hasKeyLike && auditSafe.count > 0,
  JSON.stringify(auditSafe),
);

// 重启恢复：种一份 awaiting-confirm 快照 → 刷新 → 面板应读回同一计划且不自动执行。
await page.evaluate(() => {
  const plan = {
    planId: "plan-restore",
    taskId: "task-restore",
    version: 1,
    createdAt: 1,
    items: [
      { id: "step-1", skill: "image.edit", title: "生成变体", summary: "", affects: [], risk: "write", needsConfirm: false, args: { prompt: "x", sourceImage: "C:\\in.png" }, problems: [] },
      { id: "step-2", skill: "video.compose", title: "合成短片", summary: "", affects: [], risk: "write", needsConfirm: false, args: { clipsFromStep: 1 }, problems: [] },
      { id: "step-3", skill: "file.export", title: "导出", summary: "", affects: [], risk: "destructive", needsConfirm: true, args: { fromStep: 2, path: "D:\\out\\x.mp4" }, problems: [] },
    ],
    executable: true,
    needsConfirm: true,
    destructive: true,
  };
  const snapshot = {
    version: 1,
    savedAt: Date.now(),
    sessionId: "session-restore",
    phase: "awaiting-confirm",
    plan,
    currentStep: 0,
    results: [],
    artifacts: [],
    selection: null,
    conflict: null,
    reply: "等你确认",
    error: null,
  };
  window.localStorage.setItem("canvas:云章\\assistant\\session.json", JSON.stringify(snapshot));
});
await page.reload({ waitUntil: "networkidle2" });
await sleep(900);
await page.evaluate(() => document.querySelector("[data-assistant-toggle]")?.click());
await sleep(350);
const restored = await page.evaluate(() => ({
  phase: window.__assistantE2E.state().phase,
  planId: window.__assistantE2E.state().plan?.planId,
  planItems: document.querySelectorAll("[data-assistant-plan] li").length,
}));
check(
  "主线E2E：重启后读回上次计划（等确认、不自动执行）",
  restored.phase === "awaiting-confirm" &&
    restored.planId === "plan-restore" &&
    restored.planItems === 3,
  JSON.stringify(restored),
);

const editedPlan = await page.evaluate(() => {
  const seam = window.__assistantE2E;
  const step = seam.state().plan.items.find((item) => item.skill === "video.compose");
  seam.updateArgs(step.id, { seconds: 30, title: "改过的标题" });
  const updated = seam.state().plan.items.find((item) => item.skill === "video.compose");
  return {
    version: seam.state().plan.version,
    seconds: updated.args.seconds,
    title: updated.args.title,
    hasInput: !!document.querySelector("[data-assistant-arg-seconds]"),
  };
});
check(
  "主线E2E：计划参数可改（版本+1、参数生效、面板有输入框）",
  editedPlan.version >= 2 &&
    editedPlan.seconds === 30 &&
    editedPlan.title === "改过的标题" &&
    editedPlan.hasInput,
  JSON.stringify(editedPlan),
);

const retargetedPlan = await page.evaluate(async () => {
  const seam = window.__assistantE2E;
  const step = seam.state().plan.items.find((item) => item.skill === "image.edit");
  seam.updateArgs(step.id, { sourceImage: "C:\\pics\\new.png" });
  // React 重渲染是异步的：轮询等「换」按钮出现（多参考图 UI 的行来自计划参数，不再是静态按钮）。
  for (let i = 0; i < 40; i += 1) {
    if (document.querySelector("[data-assistant-change-source]")) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const updated = seam.state().plan.items.find((item) => item.skill === "image.edit");
  return {
    sourceImage: updated.args.sourceImage,
    version: seam.state().plan.version,
    hasButton: !!document.querySelector("[data-assistant-change-source]"),
    addSource: !!document.querySelector("[data-assistant-add-source]"),
  };
});
check(
  "主线E2E：换参考图（显式引用、版本+1、换/加一张按钮都在）",
  retargetedPlan.sourceImage === "C:\\pics\\new.png" &&
    retargetedPlan.version >= 3 &&
    retargetedPlan.hasButton &&
    retargetedPlan.addSource,
  JSON.stringify(retargetedPlan),
);

// 多参考图面板：2 张时每行都有「换」、且出现「删」；4 张时「再加一张」消失；降到 1 张时「删」消失。
const multiRows = await page.evaluate(async () => {
  const seam = window.__assistantE2E;
  const step = seam.state().plan.items.find((item) => item.skill === "image.edit");
  const wait = async (predicate) => {
    for (let i = 0; i < 40; i += 1) {
      if (predicate()) return true;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return false;
  };
  // `data-assistant-change-source` 按设计只挂在第一行（E2E 定位用），所以用「删」按钮数判断行数。
  const rows = () => document.querySelectorAll("[data-assistant-remove-source]").length;
  const removes = () => document.querySelectorAll("[data-assistant-remove-source]").length;
  const addButton = () => !!document.querySelector("[data-assistant-add-source]");

  seam.updateArgs(step.id, { sourceImages: ["C:\\a.png", "C:\\b.png"] });
  await wait(() => removes() === 2);
  const two = { rows: rows(), removes: removes(), add: addButton() };

  seam.updateArgs(step.id, {
    sourceImages: ["C:\\1.png", "C:\\2.png", "C:\\3.png", "C:\\4.png"],
  });
  await wait(() => removes() === 4);
  const four = { rows: rows(), removes: removes(), add: addButton() };

  seam.updateArgs(step.id, { sourceImages: ["C:\\only.png"] });
  await wait(() => removes() === 0);
  const one = { rows: rows(), removes: removes(), add: addButton() };
  return { two, four, one };
});
check(
  "多参考图E2E：2 张各有换/删、4 张时「再加一张」消失、1 张时不允许删到空",
  multiRows.two.removes === 2 &&
    multiRows.two.removes === 2 &&
    multiRows.two.add === true &&
    multiRows.four.removes === 4 &&
    multiRows.four.add === false &&
    multiRows.one.removes === 0 &&
    multiRows.one.removes === 0 &&
    multiRows.one.add === true,
  JSON.stringify(multiRows),
);
const voiceRetry = await page.evaluate(async () => {
  const seam = window.__assistantE2E;
  seam.voiceFailure("模拟转写失败");
  await new Promise((resolve) => setTimeout(resolve, 150));
  const block = document.querySelector("[data-assistant-voice-failure]");
  const before = {
    visible: !!block,
    text: block?.textContent || "",
    retryEnabled: !document.querySelector("[data-assistant-retry-transcribe]")?.disabled,
  };
  const discard = [...document.querySelectorAll("[data-assistant-voice-failure] button")].find(
    (button) => (button.textContent || "").includes("改用文字"),
  );
  discard?.click();
  await new Promise((resolve) => setTimeout(resolve, 150));
  return {
    ...before,
    cleared: !document.querySelector("[data-assistant-voice-failure]"),
  };
});
check(
  "主线E2E：转写失败保留录音并可重试/改用文字",
  voiceRetry.visible &&
    voiceRetry.text.includes("转写失败") &&
    voiceRetry.retryEnabled &&
    voiceRetry.cleared,
  JSON.stringify(voiceRetry).slice(0, 220),
);

const micBadge = await page.evaluate(() => {
  const node = document.querySelector("[data-assistant-mic-status]");
  return { text: node?.textContent || "", title: node?.getAttribute("title") || "" };
});
check(
  "主线E2E：面板展示麦克风自检状态（只读、不冒充已录音）",
  micBadge.text.startsWith("麦克风：") && micBadge.title.includes("不触发录音"),
  JSON.stringify(micBadge),
);

// 8.17 麦克风生命周期：录音中点「收起」必须释放麦克风（回归：真机上曾是「面板关了、还在录」）
// 用假的 getUserMedia/MediaRecorder 计数：开始录音 +1，track.stop() +1；收起后 live 必须归零。
await page.evaluateOnNewDocument(() => {
  const probe = { starts: 0, stops: 0, live: 0 };
  window.__micProbe = probe;
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: async () => {
        probe.starts += 1;
        probe.live += 1;
        const track = {
          kind: "audio",
          readyState: "live",
          stop() {
            probe.stops += 1;
            probe.live -= 1;
          },
        };
        return { getTracks: () => [track], getAudioTracks: () => [track] };
      },
    },
  });
  class FakeMediaRecorder {
    static isTypeSupported() {
      return true;
    }
    constructor(stream, options) {
      this.stream = stream;
      this.mimeType = (options && options.mimeType) || "audio/webm";
      this.state = "inactive";
      this.ondataavailable = null;
      this.onstop = null;
    }
    start() {
      this.state = "recording";
    }
    stop() {
      if (this.state === "inactive") return;
      this.state = "inactive";
      if (this.ondataavailable) {
        this.ondataavailable({ data: new Blob(["fake-audio"], { type: this.mimeType }) });
      }
      if (this.onstop) this.onstop();
    }
  }
  window.MediaRecorder = FakeMediaRecorder;
});
await page.goto(`${BASE}/?module=studio&assistant-e2e=1`, { waitUntil: "networkidle2" });
await sleep(800);
await page.evaluate(() => document.querySelector("[data-assistant-toggle]")?.click());
await sleep(300);
const micCollapse = await page.evaluate(async () => {
  const mic = () => document.querySelector("[data-assistant-mic]");
  mic()?.click();
  await new Promise((resolve) => setTimeout(resolve, 300));
  const afterStart = {
    label: (mic()?.textContent || "").trim(),
    starts: window.__micProbe.starts,
    live: window.__micProbe.live,
  };
  const collapse = [...document.querySelectorAll("button")].find(
    (node) => (node.textContent || "").trim() === "收起",
  );
  collapse?.click();
  await new Promise((resolve) => setTimeout(resolve, 350));
  const afterCollapse = { stops: window.__micProbe.stops, live: window.__micProbe.live };
  document.querySelector("[data-assistant-toggle]")?.click();
  await new Promise((resolve) => setTimeout(resolve, 350));
  return { afterStart, afterCollapse, reopened: (mic()?.textContent || "").trim() };
});
check(
  "麦克风：录音中点「收起」会释放麦克风并复位按钮（回归）",
  micCollapse.afterStart.label === "结束" &&
    micCollapse.afterStart.starts === 1 &&
    micCollapse.afterStart.live === 1 &&
    micCollapse.afterCollapse.stops >= 1 &&
    micCollapse.afterCollapse.live === 0 &&
    micCollapse.reopened === "说话",
  JSON.stringify(micCollapse).slice(0, 260),
);

// 8.18 挑选阶段也能取消：否则只能硬挑完，或关面板把任务挂在 selecting
const cancelAtSelect = await page.evaluate(async () => {
  const seam = window.__assistantE2E;
  seam.fake("ok");
  await seam.plan({ sourceImage: "C:\\in.png", exportPath: "D:\\out\\pick.mp4" });
  // 不能 await：挑图态不会自己结束，await 会把 evaluate 挂死。
  const running = seam.confirm();
  if (running && typeof running.catch === "function") running.catch(() => undefined);
  for (let i = 0; i < 60 && seam.state().phase !== "selecting"; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const phaseBefore = seam.state().phase;
  const artifactsBefore = (seam.state().artifacts || []).length;
  const button = document.querySelector("[data-assistant-cancel-select]");
  button?.click();
  await new Promise((resolve) => setTimeout(resolve, 250));
  // 非执行阶段取消：按设计回「待机 + 已取消。」，产物必须还在；迟到的选择要被拒。
  const chosenLate = seam.choose([String((seam.state().selection?.candidates ?? [])[0] ?? "")]);
  return {
    phaseBefore,
    artifactsBefore,
    hasButton: !!button,
    phaseAfter: seam.state().phase,
    reply: String(seam.state().reply || ""),
    artifactsAfter: (seam.state().artifacts || []).length,
    chosenLate,
  };
});
check(
  "助理面板：挑选阶段能取消，已生成产物仍保留在列表",
  cancelAtSelect.phaseBefore === "selecting" &&
    cancelAtSelect.hasButton &&
    cancelAtSelect.phaseAfter === "idle" &&
    cancelAtSelect.reply.includes("已取消") &&
    cancelAtSelect.artifactsBefore >= 1 &&
    cancelAtSelect.artifactsAfter === cancelAtSelect.artifactsBefore &&
    cancelAtSelect.chosenLate === false,
  JSON.stringify(cancelAtSelect).slice(0, 260),
);

// 9. 应用壳：三个主要目的地，专业工具分组，旧入口保持可达。
await page.goto(`${BASE}/?module=workspace`, { waitUntil: "networkidle2" });
await sleep(1200);
const nav = await page.evaluate(() => ({
  primary: [...document.querySelectorAll('aside nav[aria-label="创作与作品"] button')].map((x) =>
    [x.getAttribute("data-section"), (x.textContent || "").trim()]),
  tools: [...document.querySelectorAll('aside nav[aria-label="专业工具"] button')].map((x) =>
    [x.getAttribute("data-section"), (x.textContent || "").trim()]),
  settings: [...document.querySelectorAll(".yz-shell-sidebar-footer [data-page]")].map((x) =>
    x.getAttribute("data-page")),
}));
check(
  "导航：三主入口与专业工具分层，设置位于侧栏底部",
  JSON.stringify(nav.primary) === JSON.stringify([
    ["workspace", "创作空间"], ["prompts", "灵感库"], ["works", "我的作品"],
  ]) &&
    JSON.stringify(nav.tools.map(([id]) => id)) === JSON.stringify(["canvas", "video", "harness", "docs"]) &&
    JSON.stringify(nav.settings) === JSON.stringify(["models", "settings"]),
  JSON.stringify(nav),
);
await page.click("aside .yz-shell-compat-trigger");
await page.waitForSelector('[role="menuitem"]');
const compatibilityMenu = await page.evaluate(() =>
  [...document.querySelectorAll('[role="menuitem"]')].map((x) => (x.textContent || "").trim()),
);
check(
  "导航：旧创作台、历史和资产从兼容菜单仍可访问",
  ["旧版创作台", "历史记录（旧版）", "资产管理（旧版）"].every((label) =>
    compatibilityMenu.includes(label)),
  compatibilityMenu.join("/"),
);
await page.keyboard.press("Escape");
// 多页面分区只在侧栏展开当前分区时显示实际子路由。
const subnavOf = async (moduleId) => {
  await page.goto(`${BASE}/?module=${moduleId}`, { waitUntil: "networkidle2" });
  await sleep(900);
  return page.evaluate(() =>
    [...document.querySelectorAll("aside .yz-shell-subnav button")].map((x) =>
      (x.textContent || "").trim(),
    ),
  );
};
const videoTabs = await subnavOf("video");
const inspirationTabs = await subnavOf("prompts");
const taskTabs = await subnavOf("harness");
const settingsTabs = await page.evaluate(() =>
  [...document.querySelectorAll("aside .yz-shell-settings-item")].map((x) => (x.textContent || "").trim()),
);
check(
  "分组导航：视频含拉片、灵感含图库、任务含协作日志、设置含偏好",
  videoTabs.includes("拉片分析") &&
    inspirationTabs.includes("参考图库") &&
    taskTabs.includes("协作") &&
    taskTabs.includes("运行日志") &&
    settingsTabs.includes("偏好设置"),
  JSON.stringify({ videoTabs, inspirationTabs, taskTabs, settingsTabs }),
);

await page.goto(`${BASE}/?module=lapian&keep=1#scene-2`, { waitUntil: "networkidle2" });
await sleep(800);
const lapianShell = await page.evaluate(() => ({
  activeSection: document.querySelector('aside [data-section="video"]')?.textContent?.trim() || "",
  activeSubpage: document.querySelector('aside [data-page="lapian"]')?.getAttribute("aria-current") || "",
}));
await page.click('aside [data-section="video"]');
await sleep(300);
const returnedShell = await page.evaluate(() => ({
  module: new URLSearchParams(location.search).get("module"),
  keep: new URLSearchParams(location.search).get("keep"),
  hash: location.hash,
}));
check(
  "分组导航：拉片页标记当前路由，选择视频工作台后保留 URL 参数",
  lapianShell.activeSection.includes("视频工作台") &&
    lapianShell.activeSubpage === "page" &&
    returnedShell.module === "video" &&
    returnedShell.keep === "1" &&
    returnedShell.hash === "#scene-2",
  JSON.stringify({ lapianShell, returnedShell }),
);
await page.evaluate(() => history.back());
await sleep(250);
const poppedShell = await page.evaluate(() => ({
  module: new URLSearchParams(location.search).get("module"),
  activeSubpage: document.querySelector('aside [data-page="lapian"]')?.getAttribute("aria-current") || "",
}));
check(
  "深链回退：浏览器后退恢复先前 module 和侧栏当前路由",
  poppedShell.module === "lapian" && poppedShell.activeSubpage === "page",
  JSON.stringify(poppedShell),
);

await page.goto(`${BASE}/?module=models&keep=1`, { waitUntil: "networkidle2" });
await sleep(800);
const modelShell = await page.evaluate(() => ({
  title: document.querySelector("[data-page-title]")?.textContent?.trim() || "",
  hasSearch: !!document.querySelector(".yz-shell-topbar input"),
  module: document.querySelector(".yz-shell-page")?.getAttribute("data-active-module"),
}));
check(
  "设置入口：模型中心保留原 module 深链，全局栏不重复显示页面标题",
  modelShell.title === "" && modelShell.hasSearch && modelShell.module === "models",
  JSON.stringify(modelShell),
);
await page.click('aside [data-page="settings"]');
await sleep(350);
const settingsShell = await page.evaluate(() => ({
  module: document.querySelector(".yz-shell-page")?.getAttribute("data-active-module"),
  title: document.querySelector("[data-page-title]")?.textContent?.trim() || "",
  bodyHasEngineStatus: document.querySelector(".yz-shell-page")?.textContent?.includes("内置任务引擎") === true,
  hasReturn: !!document.querySelector('button[aria-label="返回设置"]'),
}));
await page.click('aside [data-page="models"]');
await sleep(300);
const settingsReturn = await page.evaluate(() => new URLSearchParams(location.search).get("module"));
check(
  "偏好设置集成：设置子路由可直达，返回模型服务并保持 module 路由",
  settingsShell.module === "settings" &&
    settingsShell.title === "" &&
    settingsShell.bodyHasEngineStatus &&
    !settingsShell.hasReturn &&
    settingsReturn === "models",
  JSON.stringify({ settingsShell, settingsReturn }),
);

await page.goto(`${BASE}/?module=not-a-module&keep=1`, { waitUntil: "networkidle2" });
await sleep(500);
const invalidRoute = await page.evaluate(() => ({
  warning: !!document.querySelector("[data-module-param-warning]"),
  title: document.querySelector("[data-page-title]")?.textContent?.trim() || "",
}));
await page.click('aside [data-section="works"]');
await sleep(300);
const recoveredRoute = await page.evaluate(() => ({
  warning: !!document.querySelector("[data-module-param-warning]"),
  module: new URLSearchParams(location.search).get("module"),
  keep: new URLSearchParams(location.search).get("keep"),
}));
check(
  "深链回退：未知 module 显示可见提示，用户导航后提示清除并修正 URL",
  invalidRoute.warning &&
    invalidRoute.title === "" &&
    !recoveredRoute.warning &&
    recoveredRoute.module === "works" &&
    recoveredRoute.keep === "1",
  JSON.stringify({ invalidRoute, recoveredRoute }),
);

const legacyTabs = await subnavOf("history");
const legacyBanner = await page.evaluate(() =>
  document.querySelector(".yz-shell-compat-banner")?.textContent || "",
);
check(
  "导航：旧历史页有返回我的作品入口，不与新页面并列子路由",
  legacyTabs.length === 0 && legacyBanner.includes("历史记录（旧版）") && legacyBanner.includes("前往我的作品"),
  legacyBanner,
);
const mobileSelections = {};
await page.setViewport({ width: 390, height: 844 });
for (const moduleId of ["gallery", "history", "lapian", "docs"]) {
  await page.goto(`${BASE}/?module=${moduleId}`, { waitUntil: "networkidle2" });
  await sleep(800);
  mobileSelections[moduleId] = await page.evaluate(() => {
    const root = document.querySelector('nav[aria-label="移动端主导航"]');
    const current = [...(root?.querySelectorAll(":scope > button") ?? [])].find(
      (button) => button.getAttribute("aria-label") !== "更多工具与设置" && button.hasAttribute("aria-current"),
    );
    const more = root?.querySelector('button[aria-label="更多工具与设置"]');
    return {
      label: (current?.textContent || "").trim(),
      more: more?.classList.contains("is-active") === true,
      visible: !!root && getComputedStyle(root).display !== "none",
      count: root?.querySelectorAll(":scope > button").length || 0,
    };
  });
}
check(
  "窄屏导航：三个主入口加更多，子页高亮正确目的地",
  mobileSelections.gallery.label === "灵感库" &&
    mobileSelections.history.label === "我的作品" &&
    mobileSelections.lapian.more &&
    mobileSelections.docs.more &&
    Object.values(mobileSelections).every((state) => state.visible && state.count === 4),
  JSON.stringify(mobileSelections),
);
const mobileLayout = await page.evaluate(() => {
  const nav = document.querySelector('nav[aria-label="移动端主导航"]');
  const main = document.querySelector(".yz-shell-main");
  const docList = document.querySelector("[data-doc-list]");
  return {
    bottomHeight: nav?.getBoundingClientRect().height ?? 0,
    contentPaddingBottom: Number.parseFloat(main ? getComputedStyle(main).paddingBottom : "0"),
    docListWidth: docList?.getBoundingClientRect().width ?? 0,
    hasSearch: !!document.querySelector(".yz-shell-topbar input"),
  };
});
check(
  "移动端壳层：内容避开底栏，文档列表在窄屏收窄",
  mobileLayout.bottomHeight >= 56 &&
    mobileLayout.contentPaddingBottom >= mobileLayout.bottomHeight - 1 &&
    mobileLayout.docListWidth > 0 &&
    mobileLayout.docListWidth < 180 &&
    mobileLayout.hasSearch,
  JSON.stringify(mobileLayout),
);
await page.click('nav[aria-label="移动端主导航"] button[aria-label="更多工具与设置"]');
await page.waitForSelector('[role="menuitem"]');
const mobileMenu = await page.evaluate(() =>
  [...document.querySelectorAll('[role="menuitem"]')].map((x) => (x.textContent || "").trim()),
);
check(
  "窄屏更多菜单包含专业工具、设置与兼容入口",
  ["参考图库", "自由画布", "视频工作台", "拉片分析", "任务中心", "协作", "运行日志", "项目文档", "模型服务", "偏好设置", "旧版创作台", "历史记录（旧版）", "资产管理（旧版）"]
    .every((label) => mobileMenu.includes(label)),
  mobileMenu.join("/"),
);
await page.keyboard.press("Escape");
await page.goto(`${BASE}/?module=workspace`, { waitUntil: "networkidle2" });
await sleep(250);
await page.keyboard.press("Tab");
const skipLink = await page.evaluate(() => {
  const active = document.activeElement;
  return {
    text: active?.textContent?.trim() || "",
    visible: active?.matches(":focus-visible") === true && (active?.getBoundingClientRect().top ?? -999) >= 0,
  };
});
check(
  "键盘导航：首个焦点显示跳转到当前页面入口",
  skipLink.text === "跳转到当前页面" && skipLink.visible,
  JSON.stringify(skipLink),
);
await page.setViewport({ width: 1440, height: 980 });
// 导航按钮里不应再有单独的「生成」「修改」
const navLabels = await page.evaluate(() =>
  [...document.querySelectorAll("aside nav button, nav button")].map((x) => (x.textContent || "").trim()),
);
const legacy = navLabels.filter((label) => label === "生成" || label === "修改");
check("旧「生成/修改」导航已移除", legacy.length === 0, navLabels.join("/"));

await browser.close();

const failed = checks.filter(isFailed);
const skippedAll = checks.filter((item) => item.skipped);
console.log(`\n共 ${checks.length} 项，通过 ${checks.length - failed.length - skippedAll.length}，失败 ${failed.length}，环境跳过 ${skippedAll.length}`);
if (skippedAll.length > 0) {
  console.log("环境跳过项（需在普通终端复跑，不算通过）：");
  skippedAll.forEach((item) => console.log(`  - ${item.name} ${item.detail}`));
}
if (failed.length > 0) {
  console.log("失败项：");
  failed.forEach((item) => console.log(`  - ${item.name} ${item.detail}`));
  process.exit(1);
}







