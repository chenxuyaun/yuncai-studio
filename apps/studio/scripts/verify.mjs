// 一条命令跑完前端验证：起预览 → 跑两套无头测试 → 收尾。
//
//   npm run verify            # 自动挑空端口起 preview，跑 canvas(54) + regression(20)
//   npm run verify -- --keep  # 跑完不关预览（方便人工看）
//
// 不依赖已经在跑的 harness：两套测试都是浏览器层面，harness 相关的检查会如实显示「可用的走真实/不可用降级」。
import { spawn } from "node:child_process";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import net from "node:net";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import process from "node:process";

const KEEP = process.argv.includes("--keep");

/** 找一个空闲端口（从 5199 往上试）。 */
function freePort(start = 5199) {
  return new Promise((resolve, reject) => {
    const attempt = (port) => {
      if (port > start + 40) return reject(new Error("找不到空闲端口"));
      const server = net.createServer();
      server.once("error", () => attempt(port + 1));
      server.once("listening", () => server.close(() => resolve(port)));
      server.listen(port, "127.0.0.1");
    };
    attempt(start);
  });
}

async function waitForServer(url, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return true;
    } catch {
      /* 还没起来 */
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

function runNode(script, args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], {
      cwd: process.cwd(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
      process.stdout.write(chunk);
    });
    child.stderr.on("data", (chunk) => {
      output += chunk;
      process.stderr.write(chunk);
    });
    child.on("close", (code) => resolve({ code: code ?? 1, output }));
  });
}

/** 任务页要连 harness；没跑就自己起一个（结束后关掉自己起的那个）。 */
const HARNESS = "http://127.0.0.1:8795";
async function harnessUp() {
  try {
    const response = await fetch(`${HARNESS}/api/health`);
    return response.ok;
  } catch {
    return false;
  }
}

let harnessChild = null;
function harnessExeCandidates() {
  const candidates = [
    "../../../target/debug/harness-rs.exe",
    "../../../target/release/harness-rs.exe",
    "../../../target/release/engine/harness/harness-rs.exe",
    // CARGO_TARGET_DIR 变通目录（Low Mandatory Level / 完全权限沙箱下用）
    "../../../.build-target/debug/harness-rs.exe",
    "../../../.build-target/release/harness-rs.exe",
    "../../../.build-target/debug/engine/harness/harness-rs.exe",
  ];
  return candidates
    .map((candidate) => fileURLToPath(new URL(candidate, import.meta.url)))
    .filter((full) => existsSync(full));
}

/**
 * 依次试候选二进制：旧版可能不认识新参数（实测 11-11 的 debug 版遇到
 * `--allow-unauthenticated-loopback` 直接 exit 2），换下一个继续试。
 * 不这样做的后果是：引擎没起来 → 任务/协作/日志页全红，看起来像代码回归，实际是环境。
 */
async function startHarness() {
  // Rust 进程写不了默认 %LOCALAPPDATA%\harness 时，用 YC_HARNESS_RUNS 指到仓库内可写目录。
  const runs = process.env.YC_HARNESS_RUNS;
  // 独立 serve 默认要求令牌（见 docs/FIX-CONTRACT-2026-11-13.md F1）；
  // 本脚本自起的临时服务只跑本地预览回归、生命周期与本进程相同，
  // 显式开回环免认证；已在跑的 8795 走「直接复用」，不受影响。
  const args = ["serve", "--port", "8795", "--allow-unauthenticated-loopback"];
  if (runs) args.push("--runs", runs);
  for (const exe of harnessExeCandidates()) {
    console.log(`起 harness：${exe}${runs ? ` --runs ${runs}` : ""}`);
    const child = spawn(exe, args, { stdio: "ignore" });
    harnessChild = child;
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline && !(await harnessUp())) {
      if (child.exitCode !== null) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    if (await harnessUp()) return true;
    console.log(`这个候选没起来（exit=${child.exitCode ?? "?"}），换下一个`);
    try {
      child.kill();
    } catch {
      /* 已经退出就算了 */
    }
    harnessChild = null;
  }
  return false;
}

// ── 陈旧产物拦截 ─────────────────────────────────────────────────────────────
// 这里用 `vite preview`，服务的是**已构建的 dist**，不会替你重新构建。
// 源码比 dist 新时继续跑，等于拿旧代码验证新改动 —— 真机踩过：面板改动没进包，
// M2-5 那条断言一直红，还被误判成"原有 bug"。
async function newestMtime(dir) {
  let newest = 0;
  const walk = async (current) => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else {
        const info = await stat(full);
        if (info.mtimeMs > newest) newest = info.mtimeMs;
      }
    }
  };
  await walk(dir);
  return newest;
}

{
  const distIndex = join(process.cwd(), "dist", "index.html");
  let distTime = 0;
  try {
    distTime = (await stat(distIndex)).mtimeMs;
  } catch {
    console.log("没有 dist/index.html：先跑 npm run build");
    process.exit(1);
  }
  const srcTime = await newestMtime(join(process.cwd(), "src"));
  if (srcTime > distTime) {
    const minutes = Math.round((srcTime - distTime) / 60000);
    console.log(
      `\n✗ dist 比源码旧 ${minutes} 分钟：verify 跑的是旧产物。\n  请先 npm run build（本脚本不替你构建，避免误判）。\n`,
    );
    process.exit(1);
  }
}
if (!(await harnessUp())) {
  if (!(await startHarness())) {
    console.log("harness 没起来：任务页相关检查会失败");
  }
} else {
  console.log("harness 已在跑，直接复用");
}
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
console.log(`起预览：${base}`);

const vite = spawn(
  process.execPath,
  ["node_modules/vite/bin/vite.js", "preview", "--port", String(port), "--strictPort", "--host", "127.0.0.1"],
  { cwd: process.cwd(), stdio: "ignore" },
);

const stopExtras = () => {
  if (harnessChild && !harnessChild.killed) harnessChild.kill();
};

const stopVite = () => {
  if (!vite.killed) {
    vite.kill();
    // Windows 上 vite 是 node 子进程，kill 后确认退出
    setTimeout(() => {
      try {
        vite.kill("SIGKILL");
      } catch {
        /* 已经退出 */
      }
    }, 1500);
  }
};

process.on("exit", () => {
  stopExtras();
  stopVite();
});
process.on("SIGINT", () => {
  stopVite();
  process.exit(130);
});

const up = await waitForServer(base);
if (!up) {
  console.error("预览没起来（60 秒超时）");
  stopVite();
  process.exit(1);
}

const results = [];
for (const [name, script] of [
  // 具体项数以套件自己打印的「共 N 项」为准，这里不写死数字（写死过一次就烂过一次）
  ["画布交互", "scripts/canvas-ui-test.mjs"],
  ["页面回归", "scripts/regression.mjs"],
]) {
  console.log(`\n── ${name} ─────────────────────────────`);
  const { code } = await runNode(script, [base]);
  const summary = code === 0 ? "通过" : "失败";
  results.push({ name, code, summary });
}

if (!KEEP) {
  stopVite();
  stopExtras();
} else {
  console.log(`\n预览保留在 ${base}（Ctrl+C 结束）`);
}

console.log("\n════ 汇总 ════");
for (const item of results) {
  console.log(`${item.code === 0 ? "✅" : "❌"}  ${item.name}：${item.summary}`);
}
const failed = results.filter((item) => item.code !== 0);
console.log(failed.length === 0 ? "\n全部通过" : `\n${failed.length} 套失败`);
process.exit(failed.length === 0 ? 0 : 1);



