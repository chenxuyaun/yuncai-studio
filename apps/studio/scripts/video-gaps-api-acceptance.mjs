/**
 * 隔离无界面 API 验收：覆盖视频 5 项缺口的真实闭环（使用本地确定性模拟上游 + 本机真实 FFmpeg）。
 *
 * 1. Gap 1: 模型中心所选视频 `model` ID 真实进入上游 POST `/v1/videos` 请求体；
 * 2. Gap 2: 任务运行中切换默认视频服务，旧任务轮询/下载严格绑定原服务，新服务 0 误查；
 * 3. Gap 3: 对话直连 SCNet Wan2.2（自然语言触发）与 Cosmos3（显式引擎 + DELETE 取消）；
 * 4. Gap 4a: `local_motion_render` 像素锁底图局部动效渲染并经 ffprobe 核验；
 * 5. Gap 4b: 对话 L1 受控审批 `create_local_motion_project` 产出可重开的 `kind: "local_motion"` 工程。
 */

import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..", "..");
const SERVER_BIN = path.join(REPO_ROOT, "target", "debug", "saios_server.exe");

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}

function generateFixtureFiles(dir) {
  const imgPath = path.join(dir, "assets", "desk-fixture.png");
  const mp4Path = path.join(dir, "assets", "valid-clip.mp4");
  fs.mkdirSync(path.dirname(imgPath), { recursive: true });

  // 生成带高对比度静态背景与亮色前景区域的 PNG，以及一个最小有效 H.264 MP4
  const r1 = spawnSync(
    "ffmpeg",
    [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=640x360:duration=1:rate=1",
      "-frames:v",
      "1",
      imgPath,
    ],
    { encoding: "utf8" },
  );
  if (r1.status !== 0) {
    throw new Error(`ffmpeg fixture PNG failed: ${r1.stderr}`);
  }
  const r2 = spawnSync(
    "ffmpeg",
    [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=c=#334455:s=320x180:d=1",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      mp4Path,
    ],
    { encoding: "utf8" },
  );
  if (r2.status !== 0) {
    throw new Error(`ffmpeg fixture MP4 failed: ${r2.stderr}`);
  }
  return { imgPath, mp4Bytes: fs.readFileSync(mp4Path) };
}

function startMockMuse(name, mp4Bytes) {
  const stats = {
    submits: [],
    polls: [],
    downloads: 0,
    statusMode: "running",
  };
  let seq = 0;
  const server = http.createServer(async (req, res) => {
    const url = req.url || "";
    if (req.method === "POST" && url === "/v1/videos") {
      const raw = await readBody(req);
      let body = {};
      try {
        body = JSON.parse(raw);
      } catch {
        // ignore
      }
      seq += 1;
      const id = `${name}job${String(seq).padStart(4, "0")}`;
      stats.submits.push({ id, body });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id, status: "queued" }));
      return;
    }
    const pollMatch = url.match(/^\/v1\/videos\/([a-zA-Z0-9_-]+)$/);
    if (req.method === "GET" && pollMatch) {
      const id = pollMatch[1];
      stats.polls.push(id);
      const addr = server.address();
      if (stats.statusMode === "succeeded") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            id,
            status: "succeeded",
            progress: 100,
            result: { url: `http://127.0.0.1:${addr.port}/v1/media/${id}.mp4` },
          }),
        );
      } else {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id, status: "running", progress: 45 }));
      }
      return;
    }
    if (req.method === "GET" && url.startsWith("/v1/media/")) {
      stats.downloads += 1;
      res.writeHead(200, { "Content-Type": "video/mp4" });
      res.end(mp4Bytes);
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, port, stats });
    });
  });
}

function startMockScnetBridge(expectedToken, mp4Bytes) {
  const stats = {
    wan22Submits: [],
    cosmos3Submits: [],
    polls: [],
    cancels: [],
    downloads: 0,
  };
  const jobStatuses = new Map();
  let seq = 0;

  const server = http.createServer(async (req, res) => {
    if (req.headers["x-bridge-token"] !== expectedToken) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "bad token" } }));
      return;
    }
    const url = req.url || "";
    if (req.method === "POST" && (url === "/v1/videos/wan22/generations" || url === "/v1/videos/cosmos3/generations")) {
      const raw = await readBody(req);
      const body = JSON.parse(raw || "{}");
      seq += 1;
      const id = String(seq).padStart(32, "a");
      if (url.includes("wan22")) {
        stats.wan22Submits.push({ id, body });
        jobStatuses.set(id, "done");
      } else {
        stats.cosmos3Submits.push({ id, body });
        jobStatuses.set(id, "running");
      }
      res.writeHead(504, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ job_id: id, error: { message: "queued" } }));
      return;
    }
    const fileMatch = url.match(/^\/api\/jobs\/([0-9a-f]{32})\/files\/video\.mp4$/);
    if (req.method === "GET" && fileMatch) {
      stats.downloads += 1;
      res.writeHead(200, { "Content-Type": "video/mp4" });
      res.end(mp4Bytes);
      return;
    }
    const jobMatch = url.match(/^\/api\/jobs\/([0-9a-f]{32})$/);
    if (jobMatch) {
      const id = jobMatch[1];
      if (req.method === "GET") {
        stats.polls.push(id);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: jobStatuses.get(id) || "running" }));
        return;
      }
      if (req.method === "DELETE") {
        stats.cancels.push(id);
        jobStatuses.set(id, "cancelled");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "cancelled" }));
        return;
      }
    }
    res.writeHead(404);
    res.end("not found");
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, port, stats });
    });
  });
}

async function waitForServer(port, tokenPath, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (fs.existsSync(tokenPath)) {
        const res = await fetch(`http://127.0.0.1:${port}/api/saios/health`);
        if (res.ok) {
          return fs.readFileSync(tokenPath, "utf8").trim();
        }
      }
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`saios_server did not become healthy on port ${port}`);
}

async function rpc(port, token, method, args = {}) {
  const res = await fetch(`http://127.0.0.1:${port}/api/saios/rpc/${method}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Yuncai-Token": token,
    },
    body: JSON.stringify(args),
  });
  const json = await res.json();
  if (!res.ok || !json.ok) {
    throw new Error(`RPC ${method} failed (${res.status}): ${JSON.stringify(json)}`);
  }
  return json.data;
}

async function main() {
  assert(fs.existsSync(SERVER_BIN), `Missing server binary: ${SERVER_BIN}`);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "yc-video-gaps-acc-"));
  const { imgPath, mp4Bytes } = generateFixtureFiles(tmpRoot);

  const museA = await startMockMuse("musea", mp4Bytes);
  const museB = await startMockMuse("museb", mp4Bytes);
  const scnetToken = "test-scnet-bridge-token";
  const scnet = await startMockScnetBridge(scnetToken, mp4Bytes);

  const serverPort = 18800 + Math.floor(Math.random() * 1000);
  const env = {
    ...process.env,
    YZ_DATA_DIR: tmpRoot,
    YC_SAIOS_PORT: String(serverPort),
    PC_BRIDGE_URL: `http://127.0.0.1:${scnet.port}`,
    PC_BRIDGE_TOKEN: scnetToken,
  };
  delete env.YC_MUSE_VIDEO_URL;
  delete env.YC_MUSE_VIDEO_KEY;

  const child = spawn(SERVER_BIN, [], { env, stdio: ["ignore", "pipe", "pipe"] });
  let stderrBuf = "";
  child.stderr.on("data", (d) => {
    stderrBuf += d.toString();
  });

  const savedProviderIds = [];
  const results = [];

  try {
    const tokenPath = path.join(tmpRoot, "saios", ".rpc-token");
    const token = await waitForServer(serverPort, tokenPath);

    // 配置两个视频服务 A & B
    const pA = await rpc(serverPort, token, "save_model_provider", {
      name: "MockMuseA",
      baseUrl: `http://127.0.0.1:${museA.port}/v1`,
      model: "muse-test-model-v1",
      kind: "video",
      key: "key-a-test",
    });
    const idA = pA.providers.find((p) => p.name === "MockMuseA")?.id;
    assert(idA, "Provider A id missing");
    savedProviderIds.push(idA);

    const pB = await rpc(serverPort, token, "save_model_provider", {
      name: "MockMuseB",
      baseUrl: `http://127.0.0.1:${museB.port}/v1`,
      model: "kling-2.1",
      kind: "video",
      key: "key-b-test",
    });
    const idB = pB.providers.find((p) => p.name === "MockMuseB")?.id;
    assert(idB, "Provider B id missing");
    savedProviderIds.push(idB);

    await rpc(serverPort, token, "set_video_provider", { id: idA });

    const created = await rpc(serverPort, token, "saios_dialogue_create", { title: "视频缺口验收会话" });
    const threadId = created.thread?.id || created.createdId || created.activeId || created.threads?.[0]?.id;
    assert(threadId, `dialogue_create returned no threadId: ${JSON.stringify(created)}`);

    // ── Check 1: Gap 1 — 所选 model ID 真实进入 POST /v1/videos 请求体 ──
    const subA = await rpc(serverPort, token, "saios_dialogue_try_video", {
      args: {
        threadId,
        content: "把这张图做成一段5秒柔和推进的视频",
        attachedImages: [imgPath],
        forceVideo: true,
        idempotencyKey: "gap1-muse-a",
      },
    });
    assert(subA.handled === true, "Muse A submission should be handled");
    assert(
      museA.stats.submits.length === 1,
      `Muse A should receive 1 submit, got ${museA.stats.submits.length}; subA=${JSON.stringify(subA)}`,
    );
    assert(
      museA.stats.submits[0].body.model === "muse-test-model-v1",
      `Expected model=muse-test-model-v1 in POST /v1/videos body, got ${JSON.stringify(museA.stats.submits[0].body)}`,
    );
    results.push("PASS 1/5: Selected video model ID ('muse-test-model-v1') forwarded in POST /v1/videos");

    // ── Check 2: Gap 2 — 运行中切换默认视频服务至 B，旧任务仍只轮询/下载 A，B 收到 0 次误查 ──
    await rpc(serverPort, token, "set_video_provider", { id: idB });
    museA.stats.statusMode = "succeeded";
    const synced = await rpc(serverPort, token, "saios_dialogue_sync_media", { threadId });
    assert(museA.stats.polls.length >= 1, "Provider A must be polled for its bound job");
    assert(museA.stats.downloads === 1, "Provider A MP4 must be downloaded");
    assert(museB.stats.polls.length === 0, `Provider B must receive 0 cross-polls, got ${museB.stats.polls.length}`);
    const threadAfterA = (synced.threads || []).find((t) => t.id === threadId);
    const doneVideoA = threadAfterA?.messages.flatMap((m) => m.media || []).find((it) => it.kind === "video");
    assert(doneVideoA?.status === "done" && doneVideoA?.filePath && fs.existsSync(doneVideoA.filePath), "Job A should complete with verified local MP4");
    results.push("PASS 2/5: Mid-job default provider switch stays pinned to original provider A (0 polls on B)");

    // ── Check 3: Gap 3 — 对话直连 SCNet Wan2.2（自然语言）与 Cosmos3（显式引擎 + DELETE 取消） ──
    const subWan = await rpc(serverPort, token, "saios_dialogue_try_video", {
      args: {
        threadId,
        content: "用 Wan2.2 让茶杯上的蒸汽轻轻升起",
        attachedImages: [imgPath],
        idempotencyKey: "gap3-wan22",
      },
    });
    assert(subWan.handled === true, "Wan2.2 natural-language video submit must be handled");
    assert(scnet.stats.wan22Submits.length === 1, "SCNet Wan2.2 route must receive 1 submit");

    const syncWan = await rpc(serverPort, token, "saios_dialogue_sync_media", { threadId });
    assert(scnet.stats.downloads === 1, "SCNet Wan2.2 MP4 must be downloaded on sync");
    const wanItems = (syncWan.threads || [])
      .find((t) => t.id === threadId)
      ?.messages.flatMap((m) => m.media || [])
      .filter((it) => it.kind === "video");
    assert(wanItems?.some((it) => it.filePath?.includes("scnet-")), "Downloaded SCNet Wan2.2 MP4 must be persisted to thread");

    const subCos = await rpc(serverPort, token, "saios_dialogue_try_video", {
      args: {
        threadId,
        content: "让光线轻轻晃动",
        attachedImages: [imgPath],
        videoEngine: "scnet_cosmos3",
        forceVideo: true,
        idempotencyKey: "gap3-cosmos3",
      },
    });
    assert(subCos.handled === true, "Cosmos3 explicit videoEngine submit must be handled");
    assert(scnet.stats.cosmos3Submits.length === 1, "SCNet Cosmos3 route must receive 1 submit");
    const cosMedia = (subCos.threads || [])
      .find((t) => t.id === threadId)
      ?.messages.flatMap((m) => m.media || [])
      .filter((it) => it.kind === "video")
      .at(-1);
    assert(cosMedia?.id, "Cosmos3 media item id missing");

    const cancelRes = await rpc(serverPort, token, "saios_dialogue_cancel_media", {
      threadId,
      mediaId: cosMedia.id,
    });
    assert(scnet.stats.cancels.length === 1, "SCNet bridge must receive DELETE /api/jobs/{id}");
    assert(cancelRes.cancelState === "cancelled", `Expected cancelState=cancelled, got ${cancelRes.cancelState}`);
    results.push("PASS 3/5: Dialogue directly invokes SCNet Wan2.2 & Cosmos3 + DELETE cancel verified");

    // ── Check 4: Gap 4a — 像素锁底图局部动效渲染 (`local_motion_render`) ──
    const lmRes = await rpc(serverPort, token, "local_motion_render", {
      request: {
        sourcePath: imgPath,
        durationSec: 2,
        fps: 15,
        outputName: "api-local-motion-check",
        layers: [
          {
            id: "l1",
            name: "右上微光",
            effect: "pulse_glow",
            x: 0.62,
            y: 0.12,
            w: 0.25,
            h: 0.28,
            intensity: 0.85,
            speed: 1.2,
            feather: 0.45,
            color: "#ffe099",
            enabled: true,
          },
          {
            id: "l2",
            name: "路径光点",
            effect: "path_dot",
            x: 0.55,
            y: 0.72,
            w: 0.08,
            h: 0.08,
            endX: 0.9,
            endY: 0.72,
            intensity: 0.9,
            speed: 1.0,
            feather: 0.4,
            color: "#f59e0b",
            enabled: true,
          },
        ],
      },
    });
    assert(lmRes.verified === true && lmRes.backgroundLocked === true, "local_motion_render must return verified+backgroundLocked");
    assert(fs.existsSync(lmRes.outputPath) && lmRes.fileSize > 1024, "Rendered local_motion MP4 must exist");
    results.push(`PASS 4/5: local_motion_render produced verified ${lmRes.width}x${lmRes.height} MP4 (${lmRes.fileSize} bytes, backgroundLocked=true)`);

    // ── Check 5: Gap 4b — 对话 L1 受控审批创建可重开的局部动效工程 ──
    const projCreated = await rpc(serverPort, token, "saios_projects_create", { name: "局部动效验收项目" });
    const projectId = projCreated.project?.projectId || projCreated.projects?.[0]?.projectId;
    assert(projectId, `projects_create returned no projectId: ${JSON.stringify(projCreated)}`);
    const savedBaseVp = await rpc(serverPort, token, "saios_video_project_save", {
      project: {
        id: "vidp-src-lm-01",
        title: "静物底图工程",
        clips: [{ assetPath: imgPath, prompt: "静物底图" }],
        shots: [],
        characterIds: [],
        updatedAt: Math.floor(Date.now() / 1000),
      },
    });
    assert(savedBaseVp.projects?.some((p) => p.id === "vidp-src-lm-01"), "Base video project must save");
    await rpc(serverPort, token, "project_work_link_set", {
      workKey: "video-project:vidp-src-lm-01",
      projectId,
      medium: "video-project",
    });

    const lmCreated = await rpc(serverPort, token, "saios_dialogue_create", { title: "局部动效对话" });
    const lmThread = lmCreated.thread?.id || lmCreated.createdId || lmCreated.activeId || lmCreated.threads?.[0]?.id;
    assert(lmThread, "lmThread id missing");
    await rpc(serverPort, token, "saios_dialogue_bind_context", {
      threadId: lmThread,
      projectId,
      workKey: "video-project:vidp-src-lm-01",
    });

    // 验证 dialogue_video 主动放行，不抢占确定性局部动效请求
    const tryVidCheck = await rpc(serverPort, token, "saios_dialogue_try_video", {
      args: {
        threadId: lmThread,
        content: "只让台灯微微发光、蒸汽往上飘，保留其他画面不动",
      },
    });
    assert(tryVidCheck.handled === false, "dialogue_video must defer deterministic local_motion intent to dialogue_agent");

    const agentRes = await rpc(serverPort, token, "saios_dialogue_agent_send", {
      threadId: lmThread,
      content: "只让台灯微微发光、蒸汽往上飘，保留其他画面不动",
      projectId,
      workKey: "video-project:vidp-src-lm-01",
    });
    const ticketId = agentRes.run?.approvalTicketId;
    assert(ticketId, `Expected approvalTicketId in agentRes.run, got ${JSON.stringify(agentRes.run)}`);
    const hasLmTool = (agentRes.run?.toolCalls || []).some((tc) => tc.toolName === "create_local_motion_project")
      || (agentRes.run?.plan?.steps || []).some((st) => st.toolName === "create_local_motion_project");
    assert(hasLmTool, `Expected create_local_motion_project in run toolCalls/plan, got ${JSON.stringify(agentRes.run)}`);

    const approved = await rpc(serverPort, token, "saios_dialogue_resolve_approval", {
      ticketId,
      approved: true,
    });
    assert(approved.run?.status === "artifact_verified", `Expected artifact_verified, got ${approved.run?.status}`);
    const lmArtifact = approved.run?.artifacts?.[0];
    assert(lmArtifact?.filePath && fs.existsSync(lmArtifact.filePath), "Approved local_motion artifact MP4 must exist");

    const allVps = (await rpc(serverPort, token, "saios_video_project_list")).projects || [];
    const reopenedLm = allVps.find((p) => p.id === lmArtifact.id);
    assert(reopenedLm?.kind === "local_motion" && reopenedLm?.localMotionState?.layers?.length >= 2, "Reopened project must preserve kind=local_motion & layers");
    results.push(`PASS 5/5: Dialogue L1 approval created reopenable local_motion work (${reopenedLm.id}) with verified MP4`);

    console.log("\n=== VIDEO GAPS API ACCEPTANCE SUMMARY ===");
    for (const line of results) console.log(line);
    console.log("ALL 5/5 CHECKS PASSED");
  } finally {
    // 清理写入 Windows 凭据管理器的临时测试密钥
    for (const pid of savedProviderIds) {
      try {
        const tokenPath = path.join(tmpRoot, "saios", ".rpc-token");
        if (fs.existsSync(tokenPath)) {
          const token = fs.readFileSync(tokenPath, "utf8").trim();
          await rpc(serverPort, token, "delete_model_provider", { id: pid });
        }
      } catch {
        // ignore cleanup error
      }
    }
    child.kill();
    museA.server.close();
    museB.server.close();
    scnet.server.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    if (stderrBuf && results.length < 5) {
      console.error("saios_server stderr:\n", stderrBuf);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
