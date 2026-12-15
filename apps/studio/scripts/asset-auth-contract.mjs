#!/usr/bin/env node
/**
 * 本地媒体授权 + 单执行者合同测试（无界面、隔离数据根、虚构素材）。
 *
 * 覆盖：
 * - 授权媒体（PNG / MP4）可读，Range 返回 206；
 * - 非媒体记录（.json/.db/.rpc-token）、未授权来源、非回环 Origin 被拒绝；
 * - 资源不存在返回 404，而不是 200/空文件；
 * - 同一数据根第二个 saios-server 在监听前明确失败。
 *
 * 用法：node apps/studio/scripts/asset-auth-contract.mjs
 * 前置：cargo build -p yuncai-studio --bin saios_server
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../..");
const binary = path.join(repo, ".tmp/target/debug/saios_server.exe");
const workdir = path.join(repo, "apps/studio/src-tauri");
const root = path.join(repo, `.tmp/asset-auth-${process.pid}`);
const port = 18900 + Math.floor(Math.random() * 500);

const failures = [];
function check(name, ok, detail = "") {
  if (ok) {
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    failures.push(`${name}${detail ? ` — ${detail}` : ""}`);
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHealth(timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/saios/health`);
      if (res.ok) return true;
    } catch {
      // not up yet
    }
    await sleep(200);
  }
  return false;
}

function startServer() {
  return spawn(binary, [], {
    cwd: workdir,
    env: { ...process.env, YZ_DATA_DIR: root, YC_SAIOS_PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function main() {
  if (!fs.existsSync(binary)) {
    throw new Error(`缺少 ${binary}；先运行 cargo build -p yuncai-studio --bin saios_server`);
  }
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(path.join(root, "assets"), { recursive: true });
  fs.mkdirSync(path.join(root, "videos"), { recursive: true });
  fs.mkdirSync(path.join(root, "saios"), { recursive: true });

  // 1x1 PNG（虚构素材）
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nm4cAAAAASUVORK5CYII=",
    "base64",
  );
  fs.writeFileSync(path.join(root, "assets", "demo.png"), png);
  fs.writeFileSync(path.join(root, "assets", "notes.json"), "{}");
  fs.writeFileSync(path.join(root, "assets", "ledger.db"), "db");
  fs.writeFileSync(path.join(root, "saios", ".rpc-token"), "yc-secret");
  fs.writeFileSync(path.join(root, "videos", "clip.mp4"), Buffer.from("0123456789"));

  const server = startServer();
  let stderr = "";
  server.stderr.on("data", (chunk) => {
    stderr += String(chunk);
  });
  try {
    const healthy = await waitForHealth();
    if (!healthy) throw new Error(`server 未监听 ${port}\n${stderr}`);
    check("健康检查可用", true, `127.0.0.1:${port}`);

    const asset = (name) =>
      `http://127.0.0.1:${port}/api/saios/asset?path=${encodeURIComponent(path.join(root, name))}`;

    const pngRes = await fetch(asset("assets/demo.png"));
    check("授权图片可读", pngRes.status === 200 && (pngRes.headers.get("content-type") || "").includes("image/png"), `HTTP ${pngRes.status}`);
    check("媒体响应带 nosniff", pngRes.headers.get("x-content-type-options") === "nosniff");

    const rangeRes = await fetch(asset("videos/clip.mp4"), { headers: { Range: "bytes=0-3" } });
    check(
      "MP4 Range 返回 206",
      rangeRes.status === 206 && (rangeRes.headers.get("content-range") || "").includes("0-3"),
      `HTTP ${rangeRes.status} ${rangeRes.headers.get("content-range") || ""}`,
    );

    const jsonRes = await fetch(asset("assets/notes.json"));
    check("非媒体记录被拒绝（assets/notes.json）", jsonRes.status === 403, `HTTP ${jsonRes.status}`);

    const dbRes = await fetch(asset("assets/ledger.db"));
    check("账本文件被拒绝（assets/ledger.db）", dbRes.status === 403, `HTTP ${dbRes.status}`);

    const tokenRes = await fetch(asset("saios/.rpc-token"));
    check("鉴权材料被拒绝（saios/.rpc-token）", tokenRes.status === 403, `HTTP ${tokenRes.status}`);

    const missingRes = await fetch(asset("assets/missing.png"));
    check("缺失媒体返回 404", missingRes.status === 404, `HTTP ${missingRes.status}`);

    const evilRes = await fetch(asset("assets/demo.png"), { headers: { Origin: "https://evil.example.com" } });
    check("非回环 Origin 被拒绝", evilRes.status === 403, `HTTP ${evilRes.status}`);

    const rpcRes = await fetch(`http://127.0.0.1:${port}/api/saios/rpc/poll_jobs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    check("无令牌 RPC 被拒绝", rpcRes.status === 401, `HTTP ${rpcRes.status}`);

    // 同一数据根的第二执行者：必须在监听前失败。
    const second = spawn(binary, [], {
      cwd: workdir,
      env: { ...process.env, YZ_DATA_DIR: root, YC_SAIOS_PORT: String(port + 1) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let secondErr = "";
    second.stderr.on("data", (chunk) => {
      secondErr += String(chunk);
    });
    const exitCode = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        second.kill();
        resolve("timeout");
      }, 15_000);
      second.on("exit", (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });
    check(
      "同一数据根第二个执行者被明确拒绝",
      exitCode === 1 && secondErr.includes("已有另一个云章执行者"),
      `exit=${exitCode}`,
    );
  } finally {
    server.kill();
    await sleep(300);
    fs.rmSync(root, { recursive: true, force: true });
  }

  console.log("");
  if (failures.length > 0) {
    console.error(`资产授权合同：${failures.length} 项失败`);
    process.exit(1);
  }
  console.log("资产授权合同：全部通过");
}

main().catch((error) => {
  console.error(String(error?.stack || error));
  fs.rmSync(root, { recursive: true, force: true });
  process.exit(1);
});
