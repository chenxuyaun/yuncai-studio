/**
 * 云章 · 视频技术体检无界面隔离验收
 *
 * 约束（与 autocut-api-acceptance.mjs 一致）：
 * - 纯 HTTP JSON-RPC + 隔离临时目录（YZ_DATA_DIR），绝不触碰真实数据；
 * - 素材由本机 FFmpeg 临时合成（1s 移动画面 + 0.5s 黑场 + 1s 移动画面，低音量正弦）；
 * - 只验证技术层（黑帧/响度/剪段/复检），不调用任何真实或付费模型；
 * - 不启动浏览器、不运行 Playwright/Puppeteer/CDP 或桌面键鼠。
 */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const WORKSPACE_ROOT = "d:/software/code/ideas/yuncai";
const SERVER_BIN = path.join(WORKSPACE_ROOT, "target", "debug", "saios_server.exe");

function pickFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

function generateSyntheticVideo(targetPath) {
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=s=320x240:d=1:r=24",
      "-f",
      "lavfi",
      "-i",
      "color=c=black:s=320x240:d=0.5:r=24",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=s=320x240:d=1:r=24",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=2.5:sample_rate=44100",
      "-filter_complex",
      "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v];[3:a]volume=0.04[a]",
      "-map",
      "[v]",
      "-map",
      "[a]",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      targetPath,
    ],
    { stdio: "inherit" },
  );
}

async function waitForHealth(baseUrl) {
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(`${baseUrl}/api/saios/health`);
      if (res.ok) return;
    } catch {
      /* waiting */
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error("saios_server health timeout");
}

async function rpc(baseUrl, token, cmd, args = {}) {
  const res = await fetch(`${baseUrl}/api/saios/rpc/${cmd}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Yuncai-Token": token,
    },
    body: JSON.stringify(args),
  });
  const data = await res.json();
  if (!res.ok || data.ok === false) {
    throw new Error(`RPC ${cmd} failed (${res.status}): ${data.error || JSON.stringify(data)}`);
  }
  return data.data !== undefined ? data.data : data;
}

function findBlackFinding(report) {
  return (report.findings || []).find((item) => item.code === "BLACK_FRAMES");
}

async function main() {
  assert.ok(
    fs.existsSync(SERVER_BIN),
    `Missing server binary: ${SERVER_BIN}（先 cargo build -p yuncai-studio --bin saios_server）`,
  );
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "yc-checkup-api-"));
  const videoDir = path.join(dataDir, "videos");
  fs.mkdirSync(videoDir, { recursive: true });
  const sampleVideo = path.join(videoDir, "checkup-sample.mp4");
  generateSyntheticVideo(sampleVideo);

  const port = await pickFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(SERVER_BIN, [], {
    cwd: WORKSPACE_ROOT,
    env: {
      ...process.env,
      YZ_DATA_DIR: dataDir,
      YC_SAIOS_PORT: String(port),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderrBuf = "";
  child.stderr.on("data", (chunk) => {
    stderrBuf += chunk.toString("utf8");
  });

  let passed = 0;
  try {
    await waitForHealth(baseUrl);
    const token = fs.readFileSync(path.join(dataDir, "saios", ".rpc-token"), "utf8").trim();

    const caps = await rpc(baseUrl, token, "video_checkup_capabilities");
    assert.equal(caps.ffmpeg, true, "ffmpeg 不可用");
    assert.equal(caps.ffprobe, true, "ffprobe 不可用（本验收需要完整 FFmpeg 套件）");
    passed++;
    console.log("✓ [1/5] video_checkup_capabilities");

    const report = await rpc(baseUrl, token, "video_checkup_scan_file", { path: sampleVideo });
    assert.ok(report.reportId, "缺 reportId");
    assert.ok(["REPAIR_REQUIRED", "PASS_WITH_WARNINGS"].includes(report.verdict), `unexpected verdict ${report.verdict}`);
    const black = findBlackFinding(report);
    assert.ok(black, `expected BLACK_FRAMES, got ${JSON.stringify(report.findings)}`);
    assert.ok(black.startSec >= 0.8 && black.startSec <= 1.2, `black start ${black.startSec}`);
    assert.ok(black.endSec >= 1.3 && black.endSec <= 1.7, `black end ${black.endSec}`);
    assert.ok(
      (report.repairOptions || []).some((item) => item.id === "trim_black_freeze"),
      "missing trim repair option",
    );
    assert.ok(
      (report.repairOptions || []).some((item) => item.id === "loudnorm"),
      "missing loudnorm repair option",
    );
    passed++;
    console.log("✓ [2/5] scan finds black frames + repair options");

    const loud = await rpc(baseUrl, token, "video_checkup_apply", {
      reportId: report.reportId,
      repairId: "loudnorm",
    });
    assert.ok(fs.existsSync(loud.outputPath), `missing loudnorm output ${loud.outputPath}`);
    assert.ok(loud.verify && Array.isArray(loud.verify.checks) && loud.verify.checks.length > 0, "missing verify checks");
    if (loud.verify.passed) {
      assert.ok(
        loud.verify.outputLufs >= -15 && loud.verify.outputLufs <= -13,
        `unexpected output lufs ${loud.verify.outputLufs}`,
      );
    } else {
      assert.ok(loud.verify.warnings.length > 0, "failed verify must explain why");
    }
    passed++;
    console.log(`✓ [3/5] loudnorm repair (passed=${loud.verify.passed}, lufs=${loud.verify.outputLufs ?? "n/a"})`);

    const trimmed = await rpc(baseUrl, token, "video_checkup_apply", {
      reportId: report.reportId,
      repairId: "trim_black_freeze",
    });
    assert.ok(fs.existsSync(trimmed.outputPath), `missing trim output ${trimmed.outputPath}`);
    assert.ok(trimmed.verify && trimmed.verify.outputDurationSec != null, "missing trim duration");
    assert.ok(
      Math.abs(trimmed.verify.outputDurationSec - 2.0) <= 0.3,
      `trim duration ${trimmed.verify.outputDurationSec}, expected ~2.0s`,
    );
    assert.equal(trimmed.verify.passed, true, `trim verify failed: ${JSON.stringify(trimmed.verify)}`);
    passed++;
    console.log(`✓ [4/5] trim repair (duration=${trimmed.verify.outputDurationSec}s)`);

    const listed = await rpc(baseUrl, token, "video_checkup_reports", { limit: 10 });
    assert.ok(Array.isArray(listed.reports) && listed.reports.length >= 1, "report list empty");
    assert.ok(
      listed.reports.some((item) => item.reportId === report.reportId),
      "report not found in list",
    );
    passed++;
    console.log("✓ [5/5] reports list");

    console.log(`\nvideo checkup API acceptance: ${passed}/5 passed`);
  } finally {
    child.kill();
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (stderrBuf.trim()) {
      console.log("--- server stderr tail ---");
      console.log(stderrBuf.split("\n").slice(-12).join("\n"));
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error("\nvideo checkup API acceptance FAILED");
  console.error(error);
  process.exit(1);
});
