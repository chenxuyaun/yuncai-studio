/**
 * 云章 · 对话式创作闭环全链路无界面验收脚本（Batch 1 + Batch 2 + 异常恢复矩阵）
 *
 * 严格约束：
 * - 纯 HTTP API + 隔离临时目录（YZ_DATA_DIR），不触碰用户真实数据；
 * - 生图强制演练模式（YZ_FORCE_MOCK=1），绝不调用真实付费图片模型；
 * - 视频仅连接本脚本在 127.0.0.1 临时启动的确定性模拟上游（返回 ffmpeg 生成的真实短 MP4），不调用外部服务；
 * - 不启动浏览器、不运行 Playwright/Puppeteer/CDP 或桌面键鼠控制。
 */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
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

function generateRealShortMp4(targetPath) {
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "color=c=0x1e3a8a:s=320x240:d=1",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      targetPath,
    ],
    { stdio: "ignore" },
  );
  const bytes = fs.readFileSync(targetPath);
  assert.ok(bytes.length >= 1024, `real MP4 fixture must be >= 1024 bytes, got ${bytes.length}`);
  assert.ok(bytes.subarray(0, 16).includes(Buffer.from("ftyp")), "MP4 must contain ftyp box");
  return bytes;
}

/**
 * 本地确定性视频上游（模拟 muse2api OpenAI-style /v1/videos 契约）：
 * 可按测试场景控制 submit 响应、poll 状态迁移、cancel 能力、media 下载成功/失败及权限错误。
 */
async function startDeterministicVideoUpstream(mp4Bytes) {
  const port = await pickFreePort();
  const state = {
    submitCount: 0,
    submits: [],
    jobs: new Map(), // id -> { status, progress, mediaPath, error }
    nextSubmitError: null, // { status, message }
    nextCancelMode: "unsupported", // "unsupported" | "cancel_requested" | "cancelled"
    failDownloadFor: new Set(),
    autoCompleteAfterPolls: 2,
  };

  const server = http.createServer((req, res) => {
    const url = req.url || "/";
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const rawBody = Buffer.concat(chunks).toString("utf8");

      // POST /v1/videos
      if (req.method === "POST" && url === "/v1/videos") {
        if (state.nextSubmitError) {
          const err = state.nextSubmitError;
          state.nextSubmitError = null;
          res.writeHead(err.status, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { message: err.message } }));
          return;
        }
        const parsed = rawBody ? JSON.parse(rawBody) : {};
        state.submitCount += 1;
        const id = `mock_vid_${state.submitCount}`;
        state.submits.push({ id, body: parsed, auth: req.headers.authorization || "" });
        state.jobs.set(id, {
          status: "running",
          progress: 25,
          polls: 0,
          mediaUrl: `http://127.0.0.1:${port}/v1/media/${id}.mp4`,
          error: null,
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id, status: "running" }));
        return;
      }

      // POST /v1/videos/:id/cancel
      const cancelMatch = url.match(/^\/v1\/videos\/([^/]+)\/cancel$/);
      if (req.method === "POST" && cancelMatch) {
        const id = cancelMatch[1];
        if (state.nextCancelMode === "unsupported") {
          res.writeHead(405, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { message: "Cancel not supported" } }));
          return;
        }
        if (state.nextCancelMode === "cancel_requested") {
          res.writeHead(202, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ id, status: "cancel_requested" }));
          return;
        }
        const job = state.jobs.get(id);
        if (job) job.status = "cancelled";
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id, status: "cancelled" }));
        return;
      }

      // GET /v1/videos/:id
      const pollMatch = url.match(/^\/v1\/videos\/([^/]+)$/);
      if (req.method === "GET" && pollMatch) {
        const id = pollMatch[1];
        const job = state.jobs.get(id);
        if (!job) {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { message: "job not found" } }));
          return;
        }
        job.polls += 1;
        if (job.status === "running" && state.autoCompleteAfterPolls > 0 && job.polls >= state.autoCompleteAfterPolls) {
          job.status = "succeeded";
          job.progress = 100;
        }
        const payload = {
          id,
          status: job.status,
          progress: job.progress,
          ...(job.status === "succeeded" ? { result: { url: job.mediaUrl } } : {}),
          ...(job.status === "failed" ? { detail: job.error || "upstream failed" } : {}),
        };
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(payload));
        return;
      }

      // GET /v1/media/:id.mp4
      const mediaMatch = url.match(/^\/v1\/media\/([^/]+)\.mp4$/);
      if (req.method === "GET" && mediaMatch) {
        const id = mediaMatch[1];
        if (state.failDownloadFor.has(id)) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { message: "simulated media download outage" } }));
          return;
        }
        res.writeHead(200, {
          "Content-Type": "video/mp4",
          "Content-Length": String(mp4Bytes.length),
        });
        res.end(mp4Bytes);
        return;
      }

      res.writeHead(404);
      res.end("not found");
    });
  });

  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    state,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/** 本地 OpenAI-compatible 确定性聊天上游，用于验证图片确实进入流式请求体。 */
async function startDeterministicChatUpstream() {
  const port = await pickFreePort();
  const state = { requests: [] };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const rawBody = Buffer.concat(chunks).toString("utf8");
      state.requests.push({
        method: req.method,
        url: req.url,
        authorization: req.headers.authorization || "",
        body: rawBody ? JSON.parse(rawBody) : {},
      });
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      res.write(`data: ${JSON.stringify({
        model: "deterministic-vision-model",
        choices: [{ delta: { content: "图片中是一座被云雾环绕的城市。" } }],
      })}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    state,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function waitForHealth(baseUrl, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/api/saios/health`);
      if (res.ok) return await res.json();
    } catch {
      /* waiting */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("saios_server health timeout");
}

async function startServer(dataDir, extraEnv = {}) {
  const port = await pickFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env,
    YZ_DATA_DIR: dataDir,
    YC_SAIOS_PORT: String(port),
    YZ_FORCE_MOCK: "1",
    ...extraEnv,
  };
  if (extraEnv.YC_MUSE_VIDEO_URL === undefined) {
    delete env.YC_MUSE_VIDEO_URL;
    delete env.YC_MUSE_VIDEO_KEY;
  }
  const child = spawn(SERVER_BIN, [], {
    cwd: WORKSPACE_ROOT,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderrBuf = "";
  child.stderr.on("data", (d) => {
    stderrBuf += d.toString("utf8");
  });
  try {
    await waitForHealth(baseUrl);
  } catch (e) {
    throw new Error(`${e.message}\nstderr:\n${stderrBuf}`);
  }
  const token = fs.readFileSync(path.join(dataDir, "saios", ".rpc-token"), "utf8").trim();

  const rpcRaw = async (cmd, args = {}) => {
    const res = await fetch(`${baseUrl}/api/saios/rpc/${cmd}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Yuncai-Token": token,
      },
      body: JSON.stringify(args),
    });
    const body = await res.json();
    return { status: res.status, ok: res.ok, body };
  };

  const rpc = async (cmd, args = {}) => {
    const { status, ok, body } = await rpcRaw(cmd, args);
    if (!ok) {
      throw new Error(`RPC ${cmd} failed (${status}): ${JSON.stringify(body)}`);
    }
    return body.data !== undefined ? body.data : body;
  };

  const stop = async () => {
    if (child.exitCode === null) {
      const exited = new Promise((resolve) => child.once("exit", resolve));
      child.kill();
      await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))]);
    }
    await new Promise((r) => setTimeout(r, 200));
  };

  return { baseUrl, rpc, rpcRaw, stop };
}

async function waitForSyncDone(rpc, threadId, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await rpc("saios_dialogue_sync_media", { threadId });
    if (res.pendingCount === 0) return res;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`media sync timeout on thread ${threadId}`);
}

async function waitForStreamDone(rpc, streamId, timeoutMs = 15000) {
  const startedAt = Date.now();
  let sinceSeq = 0;
  const events = [];
  while (Date.now() - startedAt < timeoutMs) {
    const batch = await rpc("saios_dialogue_stream_poll", { streamId, sinceSeq });
    for (const event of batch.events ?? []) {
      events.push(event);
      sinceSeq = Math.max(sinceSeq, event.seq ?? sinceSeq);
    }
    if (batch.done) return events;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`dialogue stream timeout: ${streamId}`);
}

async function main() {
  assert.ok(fs.existsSync(SERVER_BIN), `missing binary: ${SERVER_BIN}`);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuncai-chat-goal-"));
  const fixtureMp4Path = path.join(tempDir, "fixture.mp4");
  const mp4Bytes = generateRealShortMp4(fixtureMp4Path);
  const videoUpstream = await startDeterministicVideoUpstream(mp4Bytes);
  const chatUpstream = await startDeterministicChatUpstream();

  const videoEnv = {
    YC_MUSE_VIDEO_URL: videoUpstream.baseUrl,
    YC_MUSE_VIDEO_KEY: "m2a_deterministic_test_key",
    YC_MUSE_VIDEO_LABEL: "确定性视频上游",
  };

  let srv = null;
  let visionProviderId = null;
  try {
    srv = await startServer(tempDir, videoEnv);

    // 强制双保险演练模式并核验确实生效（不触碰任何付费图片上游）
    await srv.rpc("set_provider_mode", { mode: "mock" });
    const pMode = await srv.rpc("get_provider_mode");
    assert.equal(pMode, "mock", "provider_mode must be explicitly verified as mock");
    console.log("INFO 环境隔离已核验: YZ_FORCE_MOCK=1, provider_mode=", pMode, ", videoUpstream=", videoUpstream.baseUrl);

    // ── [1] 新建无项目对话 → 画两张海报 + 并发同 Key 幂等防双发 ───────────────
    const createdA = await srv.rpc("saios_dialogue_create", { title: "新对话" });
    const threadA = createdA.createdId;
    assert.ok(threadA);

    // Mirror the redesigned chat's validated upload -> durable asset -> image task payload.
    const uploadThread = (await srv.rpc("saios_dialogue_create", { title: "参考图上传验收" })).createdId;
    const referenceBytes = fs.readFileSync(path.join(WORKSPACE_ROOT, "apps", "studio", "src", "redesign", "assets", "city-v1.jpg"));
    const uploadedReference = await srv.rpc("upload_image_base64", {
      dataBase64: `data:image/jpeg;base64,${referenceBytes.toString("base64")}`,
      prefix: "chat-ref",
    });
    assert.ok(fs.existsSync(uploadedReference), "uploaded reference must be durably stored under isolated assets");
    const referenceGeneration = await srv.rpc("saios_dialogue_try_image", {
      args: {
        threadId: uploadThread,
        content: "根据这张参考图重新绘制一张傍晚城市插画",
        attachedImages: [uploadedReference],
        attachedLabel: "city-v1.jpg",
        attachedMessageId: null,
        attachedMediaId: null,
        ratio: null,
        count: null,
        longEdge: 1024,
        idempotencyKey: "acceptance-uploaded-reference-image",
      },
    });
    assert.equal(referenceGeneration.handled, true);
    assert.equal(referenceGeneration.isEdit, true, "a newly uploaded reference should enter image-to-image flow");
    const uploadedImageSync = await waitForSyncDone(srv.rpc, uploadThread);
    const uploadedThread = uploadedImageSync.threads.find((thread) => thread.id === uploadThread);
    assert.ok(uploadedThread.messages.some((message) => message.role === "user" && message.attachedImages?.includes(uploadedReference)));
    assert.ok(uploadedThread.messages.some((message) => message.intent === "chat_image_edit" && message.media?.some((item) => item.status === "done" && item.filePath && fs.existsSync(item.filePath))));

    visionProviderId = `acceptance-vision-${process.pid}-${Date.now()}`;
    await srv.rpc("save_model_provider", {
      id: visionProviderId,
      name: "确定性视觉对话服务",
      baseUrl: chatUpstream.baseUrl,
      model: "deterministic-vision-model",
      provider: "acceptance",
      kind: "chat",
      key: "sk-deterministic-vision-test",
      makeDefault: false,
    });
    const visionThread = (await srv.rpc("saios_dialogue_create", { title: "图片理解验收" })).createdId;
    const visionStart = await srv.rpc("saios_dialogue_stream_start", {
      threadId: visionThread,
      content: "这张图里有什么？",
      attachedImages: [uploadedReference],
      model: "deterministic-vision-model",
      useKnowledge: false,
      idempotencyKey: "acceptance-vision-first-turn",
    });
    assert.ok(visionStart.streamId && visionStart.runId);
    const firstVisionEvents = await waitForStreamDone(srv.rpc, visionStart.streamId);
    assert.ok(firstVisionEvents.some((event) => event.eventType === "delta" && event.delta?.includes("云雾环绕的城市")));
    const firstVisionRequest = chatUpstream.state.requests.at(-1);
    assert.equal(firstVisionRequest.url, "/v1/chat/completions");
    assert.equal(firstVisionRequest.body.model, "deterministic-vision-model");
    assert.equal(firstVisionRequest.authorization, "Bearer sk-deterministic-vision-test");
    const firstVisionUser = firstVisionRequest.body.messages.at(-1);
    assert.equal(firstVisionUser.role, "user");
    assert.equal(firstVisionUser.content[0].text, "这张图里有什么？");
    assert.ok(firstVisionUser.content[1].image_url.url.startsWith("data:image/jpeg;base64,"));
    assert.equal(firstVisionUser.content[1].image_url.url.split(",", 2)[1], referenceBytes.toString("base64"));
    const visionStore = await srv.rpc("saios_dialogue_list");
    const persistedVisionThread = visionStore.threads.find((thread) => thread.id === visionThread);
    assert.ok(
      persistedVisionThread.messages.some((message) => message.role === "user" && message.attachedImages?.includes(uploadedReference)),
      `the uploaded image path must persist on its user message; stored=${JSON.stringify(persistedVisionThread.messages.map((message) => ({ role: message.role, attachedImages: message.attachedImages })))}`,
    );

    // 普通追问沿用最近一张已附图，避免用户每轮重新上传；图片仍进新一轮的用户消息块。
    const followupStart = await srv.rpc("saios_dialogue_stream_start", {
      threadId: visionThread,
      content: "再具体说说画面的氛围。",
      model: "deterministic-vision-model",
      useKnowledge: false,
      idempotencyKey: "acceptance-vision-followup",
    });
    await waitForStreamDone(srv.rpc, followupStart.streamId);
    const followupRequest = chatUpstream.state.requests.at(-1);
    const followupUser = followupRequest.body.messages.at(-1);
    assert.equal(followupUser.content[0].text, "再具体说说画面的氛围。");
    assert.equal(followupUser.content[1].image_url.url.split(",", 2)[1], referenceBytes.toString("base64"));
    const persistedFollowup = followupStart.threads.find((thread) => thread.id === visionThread);
    const userTurns = persistedFollowup.messages.filter((message) => message.role === "user");
    assert.equal(userTurns.length, 2);
    assert.ok(!userTurns[1].attachedImages?.length, "inherited image context must not duplicate attachment metadata on follow-up turn");

    const invalidImage = await srv.rpcRaw("saios_dialogue_stream_start", {
      threadId: visionThread,
      content: "不要读取数据目录以外的文件",
      attachedImages: [path.join(WORKSPACE_ROOT, "apps", "studio", "src", "redesign", "assets", "city-v1.jpg")],
      model: "deterministic-vision-model",
      idempotencyKey: "acceptance-vision-invalid-path",
    });
    assert.equal(invalidImage.status, 400, "out-of-root attachment must fail before the message is persisted");
    assert.match(JSON.stringify(invalidImage.body), /只能读取云章数据目录内的图片/);
    const afterInvalid = await srv.rpc("saios_dialogue_list");
    const afterInvalidThread = afterInvalid.threads.find((thread) => thread.id === visionThread);
    assert.equal(afterInvalidThread.messages.filter((message) => message.role === "user").length, 2);
    console.log("PASS 图片内容问答：隔离 HTTP API + 确定性 SSE 上游验证图像数据块、后续轮次沿用、附件路径拒绝与消息持久化");

    const [draw1, draw2] = await Promise.all([
      srv.rpc("saios_dialogue_try_image", {
        args: {
          threadId: threadA,
          content: "画两张雨天书店的海报",
          idempotencyKey: "idem-concurrent-draw",
        },
      }),
      srv.rpc("saios_dialogue_try_image", {
        args: {
          threadId: threadA,
          content: "画两张雨天书店的海报",
          idempotencyKey: "idem-concurrent-draw",
        },
      }),
    ]);
    assert.equal(draw1.handled, true);
    assert.equal(draw2.handled, true);
    assert.ok(draw1.deduped === true || draw2.deduped === true, "concurrent identical key must dedupe one caller");

    const sync1 = await waitForSyncDone(srv.rpc, threadA);
    const tA1 = sync1.threads.find((t) => t.id === threadA);
    const drawMsgs = tA1.messages.filter((m) => m.intent === "chat_image_gen");
    assert.equal(drawMsgs.length, 1, "concurrent duplicate request must create strictly 1 assistant draw message");
    const drawMsg = drawMsgs[0];
    assert.equal(drawMsg.media.length, 2);
    const img1 = drawMsg.media[0];
    const img2 = drawMsg.media[1];
    assert.equal(img1.status, "done");
    assert.equal(img2.status, "done");
    assert.ok(fs.existsSync(img1.filePath) && fs.existsSync(img2.filePath));
    console.log("PASS [1/10] 参考图上传→图片任务落入同一消息流；无项目直出 2 张海报 + 并发同 Key 严格幂等防双发");

    // ── [2] 首次生成多张且未选定目标时，短句「再暖一点」必须让用户选图，绝不瞎猜 ──
    const clarifyUnselected = await srv.rpc("saios_dialogue_try_image", {
      args: { threadId: threadA, content: "再暖一点" },
    });
    assert.equal(clarifyUnselected.handled, true);
    assert.equal(clarifyUnselected.needsClarification, true);
    assert.equal(clarifyUnselected.candidates.length, 2, "must return both unselected posters");
    console.log("PASS [2/10] 多候选未选定状态下说「再暖一点」准确弹出选图澄清，未误发任务");

    // ── [3] 说「用第二张，把招牌改成旧书交换日」→ 自动推进当前编辑目标 ──────────
    const editSecond = await srv.rpc("saios_dialogue_try_image", {
      args: {
        threadId: threadA,
        content: "用第二张，把招牌改成旧书交换日",
        idempotencyKey: "idem-edit-second",
      },
    });
    assert.equal(editSecond.handled, true);
    assert.equal(editSecond.isEdit, true);
    assert.equal(editSecond.sourceMediaId, img2.id);

    const sync2 = await waitForSyncDone(srv.rpc, threadA);
    const tA2 = sync2.threads.find((t) => t.id === threadA);
    const edit1Msg = tA2.messages[tA2.messages.length - 1];
    const edit1 = edit1Msg.media[0];
    assert.equal(edit1.status, "done");
    assert.equal(edit1.sourceImagePath, img2.filePath);
    assert.equal(tA2.activeEditTarget?.mediaId, edit1.id, "activeEditTarget must auto-advance to edit1");
    console.log("PASS [3/10] 「用第二张，把招牌改成旧书交换日」完成并自动锁定当前编辑目标");

    // ── [4] 短句连续追改「暖一点」沿用刚改好的 edit1，旧版本全部保留 ─────────────
    const shortWarm = await srv.rpc("saios_dialogue_try_image", {
      args: {
        threadId: threadA,
        content: "暖一点",
        idempotencyKey: "idem-short-warm",
      },
    });
    assert.equal(shortWarm.handled, true);
    assert.equal(shortWarm.isEdit, true);
    assert.equal(shortWarm.sourceMediaId, edit1.id, "short followup must reuse edit1");

    const sync3 = await waitForSyncDone(srv.rpc, threadA);
    const tA3 = sync3.threads.find((t) => t.id === threadA);
    const edit2Msg = tA3.messages[tA3.messages.length - 1];
    const edit2 = edit2Msg.media[0];
    assert.equal(edit2.status, "done");
    assert.equal(edit2.sourceImagePath, edit1.filePath);
    assert.equal(tA3.activeEditTarget?.mediaId, edit2.id);
    // 原第 1/2 张和 edit1 全部完好保留
    assert.equal(tA3.messages.find((m) => m.id === drawMsg.id).media.length, 2);
    console.log("PASS [4/10] 短句追改「暖一点」沿用改图结果，历次版本全部保留");

    // ── [5] 点回原第 1 张 + 明确说「用原来的第二张」+ 普通问答不误劫持 ────────────
    const setTarget1 = await srv.rpc("saios_dialogue_set_active_target", {
      threadId: threadA,
      messageId: drawMsg.id,
      mediaId: img1.id,
    });
    assert.equal(setTarget1.activeEditTarget.mediaId, img1.id);

    const darken1 = await srv.rpc("saios_dialogue_try_image", {
      args: {
        threadId: threadA,
        content: "背景再暗一点",
        idempotencyKey: "idem-darken-first",
      },
    });
    assert.equal(darken1.handled, true);
    assert.equal(darken1.sourceMediaId, img1.id, "clicking back to #1 must make followup target #1");
    await waitForSyncDone(srv.rpc, threadA);

    const orig2Edit = await srv.rpc("saios_dialogue_try_image", {
      args: {
        threadId: threadA,
        content: "用原来的第二张，文字小一点",
        attachedImages: [img1.filePath], // 即使前端带了旧的 img1 附带图，明确文字点名「原来的第二张」必须优先！
        idempotencyKey: "idem-orig-second",
      },
    });
    assert.equal(orig2Edit.handled, true);
    assert.equal(orig2Edit.sourceMediaId, img2.id, "explicit '原来的第二张' must win over conflicting attached img1");
    await waitForSyncDone(srv.rpc, threadA);

    // 验证清除当前编辑目标（另开一次创作前清空引用）
    const cleared = await srv.rpc("saios_dialogue_set_active_target", {
      threadId: threadA,
      messageId: null,
      mediaId: null,
    });
    assert.equal(cleared.activeEditTarget ?? null, null, "clearing activeEditTarget must persist null");

    for (const qa of ["暖色是什么", "这张图里有什么", "为什么雨天显冷？"]) {
      const qaImg = await srv.rpc("saios_dialogue_try_image", { args: { threadId: threadA, content: qa } });
      const qaVid = await srv.rpc("saios_dialogue_try_video", { args: { threadId: threadA, content: qa } });
      assert.equal(qaImg.handled, false, `QA must not hijack image: ${qa}`);
      assert.equal(qaVid.handled, false, `QA must not hijack video: ${qa}`);
    }
    console.log("PASS [5/10] 点回原第 1 张、冲突时明确点名「原来的第二张」优先、清除引用与问答隔离全部通过");

    // ── [6] 服务端会话隔离 + 多会话独立编辑目标跨重启恢复 ───────────────────────
    const createdB = await srv.rpc("saios_dialogue_create", { title: "会话 B" });
    const threadB = createdB.createdId;

    const crossImg = await srv.rpcRaw("saios_dialogue_try_image", {
      args: {
        threadId: threadB,
        content: "改暖一点",
        attachedImages: [img2.filePath],
      },
    });
    assert.equal(crossImg.status, 403, `cross-thread attached image must 403, got ${crossImg.status}`);
    assert.equal(crossImg.body.code, "CROSS_THREAD_DENIED");

    const crossTarget = await srv.rpcRaw("saios_dialogue_set_active_target", {
      threadId: threadB,
      messageId: drawMsg.id,
      mediaId: img1.id,
    });
    assert.equal(crossTarget.status, 403);
    assert.equal(crossTarget.body.code, "CROSS_THREAD_DENIED");

    // 让会话 B 生成自己独立的 1 张图，验证重开后会话 A 与会话 B 各自恢复自己的编辑目标
    await srv.rpc("saios_dialogue_try_image", {
      args: { threadId: threadB, content: "画一张海边日落插画", idempotencyKey: "idem-b-sunset" },
    });
    const syncB = await waitForSyncDone(srv.rpc, threadB);
    const tBInit = syncB.threads.find((t) => t.id === threadB);
    const bImg = tBInit.messages.find((m) => m.intent === "chat_image_gen").media[0];
    assert.equal(tBInit.activeEditTarget?.mediaId, bImg.id, "Thread B should maintain its own active target");
    console.log("PASS [6/10] 服务端跨会话隔离严格拦截（403）且双会话各自维护独立编辑目标");

    // ── [7] Batch 2 对话图生视频：能力校验 → 提交 → 切会话 → 杀进程重启 → 恢复与 Range 播放 ──
    // 先锁定原第 2 张或 edit2，测试 30 秒不支持先给确认
    await srv.rpc("saios_dialogue_set_active_target", {
      threadId: threadA,
      messageId: edit2Msg.id,
      mediaId: edit2.id,
    });
    const overlong = await srv.rpc("saios_dialogue_try_video", {
      args: { threadId: threadA, content: "把这张做成 30 秒视频，镜头慢慢推进" },
    });
    assert.equal(overlong.handled, true);
    assert.equal(overlong.needsConfirmation, true);
    assert.equal(overlong.unsupportedParam, "duration");
    assert.deepEqual(overlong.supportedDurations, [5, 10]);
    assert.equal(videoUpstream.state.submitCount, 0, "unsupported duration must NOT call upstream");

    // 暂停自动完成，以便验证「运行中切会话 + 进程重启」
    videoUpstream.state.autoCompleteAfterPolls = 0;

    // 并发发送同一 5 秒视频请求，确认上游只收到 1 次且带正确源图与参数
    const [vidReq1, vidReq2] = await Promise.all([
      srv.rpc("saios_dialogue_try_video", {
        args: {
          threadId: threadA,
          content: "把这张做成 5 秒视频，镜头慢慢推进",
          idempotencyKey: "idem-video-5s",
        },
      }),
      srv.rpc("saios_dialogue_try_video", {
        args: {
          threadId: threadA,
          content: "把这张做成 5 秒视频，镜头慢慢推进",
          idempotencyKey: "idem-video-5s",
        },
      }),
    ]);
    assert.equal(vidReq1.handled, true);
    assert.equal(vidReq2.handled, true);
    assert.equal(videoUpstream.state.submitCount, 1, "concurrent video submit must only call upstream ONCE");
    const firstSubmit = videoUpstream.state.submits[0];
    assert.equal(firstSubmit.body.duration, 5);
    assert.ok(
      Array.isArray(firstSubmit.body.images) && firstSubmit.body.images[0].startsWith("data:image/"),
      "upstream must receive source image data URL",
    );
    const expectedB64 = fs.readFileSync(edit2.filePath).toString("base64");
    assert.ok(firstSubmit.body.images[0].endsWith(expectedB64), "upstream image bytes must match locked target edit2");
    const upstreamVidId = firstSubmit.id;

    // 切到会话 B 期间进行同步，验证视频绝不串到会话 B
    await srv.rpc("saios_dialogue_sync_media", { threadId: threadB });
    const listDuringRun = await srv.rpc("saios_dialogue_list");
    const tBDuring = listDuringRun.threads.find((t) => t.id === threadB);
    assert.equal(
      tBDuring.messages.flatMap((m) => (m.media || []).filter((it) => it.kind === "video")).length,
      0,
      "video must never leak into thread B",
    );

    // 模拟关闭整个后端进程 → 重启全新进程（保持同一 YZ_DATA_DIR 与视频上游）
    await srv.stop();
    srv = await startServer(tempDir, videoEnv);

    // 上游出片（生成真实可播 MP4）
    videoUpstream.state.jobs.get(upstreamVidId).status = "succeeded";
    videoUpstream.state.jobs.get(upstreamVidId).progress = 100;

    const syncedAfterRestart = await waitForSyncDone(srv.rpc, threadA);
    assert.equal(videoUpstream.state.submitCount, 1, "restart + sync must NEVER re-submit video job");
    const tARestored = syncedAfterRestart.threads.find((t) => t.id === threadA);
    const tBRestored = syncedAfterRestart.threads.find((t) => t.id === threadB);
    assert.equal(
      tBRestored.messages.flatMap((m) => (m.media || []).filter((it) => it.kind === "video")).length,
      0,
    );
    assert.equal(
      tBRestored.activeEditTarget?.mediaId,
      bImg.id,
      "Thread B activeEditTarget must survive restart independently from Thread A",
    );

    const vidMsg = tARestored.messages.find((m) => m.intent === "chat_video_gen");
    assert.ok(vidMsg && vidMsg.media.length === 1);
    const vid1 = vidMsg.media[0];
    assert.equal(vid1.status, "done");
    assert.equal(vid1.kind, "video");
    assert.equal(vid1.mimeType, "video/mp4");
    assert.equal(vid1.upstreamJobId, upstreamVidId);
    assert.ok(vid1.filePath && fs.existsSync(vid1.filePath), "downloaded MP4 must exist on disk");
    assert.equal(tARestored.activeEditTarget?.mediaId, vid1.id, "active target should follow completed video");

    // 验证受控资产接口返回正确 video/mp4 与 HTTP 206 Range 播放支持
    const fullVideoRes = await fetch(`${srv.baseUrl}/api/saios/asset?path=${encodeURIComponent(vid1.filePath)}`);
    assert.equal(fullVideoRes.status, 200);
    assert.equal(fullVideoRes.headers.get("content-type"), "video/mp4");
    assert.equal(fullVideoRes.headers.get("accept-ranges"), "bytes");

    const rangeRes = await fetch(`${srv.baseUrl}/api/saios/asset?path=${encodeURIComponent(vid1.filePath)}`, {
      headers: { Range: "bytes=0-1023" },
    });
    assert.equal(rangeRes.status, 206, "video asset must support 206 Partial Content for player seeking");
    const rangeBuf = Buffer.from(await rangeRes.arrayBuffer());
    assert.equal(rangeBuf.length, 1024);
    assert.ok(rangeBuf.subarray(0, 16).includes(Buffer.from("ftyp")));
    console.log("PASS [7/10] 5 秒图生视频提交、切会话隔离、重启续查、MP4 落盘与 206 Range 播放全部通过");

    // 新聊天壳的“上传参考图 → 按自然语言生成短视频”仍走同一视频路由与媒体账本。
    videoUpstream.state.autoCompleteAfterPolls = 1;
    const uploadedVideo = await srv.rpc("saios_dialogue_try_video", {
      args: {
        threadId: uploadThread,
        content: "把这张做成 5 秒视频，镜头慢慢推进",
        attachedImages: [uploadedReference],
        attachedLabel: "city-v1.jpg",
        attachedMessageId: null,
        attachedMediaId: null,
        durationSecs: null,
        ratio: null,
        forceVideo: false,
        idempotencyKey: "acceptance-uploaded-reference-video",
      },
    });
    assert.equal(uploadedVideo.handled, true);
    assert.equal(uploadedVideo.sourceImagePath, uploadedReference);
    assert.equal(videoUpstream.state.submitCount, 2, "the uploaded-reference request must submit exactly one video job");
    const uploadedVideoSync = await waitForSyncDone(srv.rpc, uploadThread);
    const uploadedVideoThread = uploadedVideoSync.threads.find((thread) => thread.id === uploadThread);
    const uploadedVideoItem = uploadedVideoThread.messages.flatMap((message) => message.media || []).find((item) => item.kind === "video");
    assert.ok(uploadedVideoItem?.filePath && fs.existsSync(uploadedVideoItem.filePath), "uploaded reference video must return a durable MP4");
    assert.equal(uploadedVideoItem.sourceImagePath, uploadedReference);
    console.log("PASS [7b/10] 新对话上传图 → 视频任务 → 原会话持久成片沿用现有服务与账本");

    // ── [8] 对视频继续说「镜头再慢一点」→ 产出可区分新版本且原视频保留 ───────────
    videoUpstream.state.autoCompleteAfterPolls = 1;
    const vidFollow = await srv.rpc("saios_dialogue_try_video", {
      args: {
        threadId: threadA,
        content: "镜头再慢一点",
        idempotencyKey: "idem-video-slower",
      },
    });
    assert.equal(vidFollow.handled, true);
    assert.equal(vidFollow.generationMode, "i2v_redo");
    assert.equal(vidFollow.sourceImagePath, edit2.filePath, "i2v_redo must trace back to frozen source image");

    const syncVid2 = await waitForSyncDone(srv.rpc, threadA);
    const tAVid2 = syncVid2.threads.find((t) => t.id === threadA);
    const allVideos = tAVid2.messages.flatMap((m) => (m.media || []).filter((it) => it.kind === "video"));
    assert.equal(allVideos.length, 2, "must have both original video and new modified version");
    assert.equal(allVideos[0].filePath, vid1.filePath);
    assert.equal(allVideos[1].status, "done");
    assert.notEqual(allVideos[1].filePath, vid1.filePath);
    console.log("PASS [8/10] 对视频说「镜头再慢一点」产出可区分新版本，原视频完好保留");

    // ── [9] 异常与恢复矩阵：取消三态 / 下载失败断点重下 / 文件缺失 / 403 / 监督审批 / 回执丢失 ──
    // 9a. 取消三态（unsupported / cancel_requested / cancelled）
    videoUpstream.state.autoCompleteAfterPolls = 0;
    const cancelVid = await srv.rpc("saios_dialogue_try_video", {
      args: {
        threadId: threadA,
        content: "用第二张做成 5 秒视频",
        idempotencyKey: "idem-vid-cancel-test",
      },
    });
    const cancelMediaId = cancelVid.jobIds[0];

    videoUpstream.state.nextCancelMode = "unsupported";
    const c1 = await srv.rpc("saios_dialogue_cancel_media", { threadId: threadA, mediaId: cancelMediaId });
    assert.equal(c1.cancelState, "unsupported");

    videoUpstream.state.nextCancelMode = "cancel_requested";
    const c2 = await srv.rpc("saios_dialogue_cancel_media", { threadId: threadA, mediaId: cancelMediaId });
    assert.equal(c2.cancelState, "cancel_requested");

    videoUpstream.state.nextCancelMode = "cancelled";
    const c3 = await srv.rpc("saios_dialogue_cancel_media", { threadId: threadA, mediaId: cancelMediaId });
    assert.equal(c3.cancelState, "cancelled");

    // 9b. 下载失败后通过 retry_video_download 断点重下载，且不增加上游 submitCount
    const submitBeforeDl = videoUpstream.state.submitCount;
    const dlVid = await srv.rpc("saios_dialogue_try_video", {
      args: {
        threadId: threadA,
        content: "用第二张做成 5 秒视频，测试下载恢复",
        idempotencyKey: "idem-vid-dl-retry",
      },
    });
    const dlMediaId = dlVid.jobIds[0];
    const dlUpId = dlVid.upstreamJobIds[0];
    assert.equal(videoUpstream.state.submitCount, submitBeforeDl + 1);
    videoUpstream.state.failDownloadFor.add(dlUpId);
    videoUpstream.state.jobs.get(dlUpId).status = "succeeded";

    const syncDlFail = await srv.rpc("saios_dialogue_sync_media", { threadId: threadA });
    const dlFailedItem = syncDlFail.threads
      .find((t) => t.id === threadA)
      .messages.flatMap((m) => m.media || [])
      .find((it) => it.id === dlMediaId);
    assert.equal(dlFailedItem.status, "download_failed");
    assert.equal(dlFailedItem.filePath ?? null, null, "failed download must NOT expose broken filePath");

    videoUpstream.state.failDownloadFor.delete(dlUpId);
    const dlRecovered = await srv.rpc("saios_dialogue_retry_video_download", {
      threadId: threadA,
      mediaId: dlMediaId,
    });
    assert.equal(dlRecovered.status, "done");
    assert.ok(fs.existsSync(dlRecovered.filePath));
    assert.equal(videoUpstream.state.submitCount, submitBeforeDl + 1, "retry download must NEVER re-submit video");

    // 9c. 磁盘文件缺失检测与恢复入口
    fs.unlinkSync(edit1.filePath);
    const syncMissing = await srv.rpc("saios_dialogue_sync_media", { threadId: threadA });
    const missingItem = syncMissing.threads
      .find((t) => t.id === threadA)
      .messages.flatMap((m) => m.media || [])
      .find((it) => it.id === edit1.id);
    assert.equal(missingItem.fileMissing, true, "deleted asset must be flagged fileMissing=true");

    const tryDeleted = await srv.rpc("saios_dialogue_try_image", {
      args: {
        threadId: threadA,
        content: "再亮一点",
        attachedImages: [edit1.filePath],
      },
    });
    assert.equal(tryDeleted.handled, true);
    assert.equal(tryDeleted.fileMissing, true, "editing deleted image must prompt recovery without submitting");

    // 9d. 上游 403 权限不足 & 400 拒单
    videoUpstream.state.nextSubmitError = { status: 403, message: "API key lacks video scope" };
    const permRes = await srv.rpcRaw("saios_dialogue_try_video", {
      args: {
        threadId: threadA,
        content: "用第二张做成 5 秒视频，测 403",
        idempotencyKey: "idem-vid-403",
      },
    });
    assert.equal(permRes.status, 403);
    assert.equal(permRes.body.code, "PERMISSION_DENIED");

    // 9e. Agent OS 监督审批闸门（Supervised / Paused 拦住不调上游）
    const countBeforeGate = videoUpstream.state.submitCount;
    await srv.rpc("saios_agent_os_set_supervision", {
      agentId: "video-agent",
      supervision: "Manual",
      paused: false,
    });
    const gated = await srv.rpc("saios_dialogue_try_video", {
      args: {
        threadId: threadA,
        content: "用第二张做成 5 秒视频，测审批拦截",
        idempotencyKey: "idem-vid-gated",
      },
    });
    assert.equal(gated.handled, true);
    assert.equal(gated.needsApproval, true);
    assert.equal(videoUpstream.state.submitCount, countBeforeGate, "gated video must NOT call upstream");
    await srv.rpc("saios_agent_os_set_supervision", {
      agentId: "video-agent",
      supervision: "Monitored",
      paused: false,
    });

    // 9f. 模拟上次请求在 claiming 阶段崩溃（回执丢失）→ 拦截自动重发并要求对账
    const idemPath = path.join(tempDir, "saios", "media-idempotency.json");
    const ledgerJson = JSON.parse(fs.readFileSync(idemPath, "utf8"));
    ledgerJson.entries.unshift({
      scopedKey: `${threadA}::idem-lost-receipt-crash`,
      threadId: threadA,
      idempotencyKey: "idem-lost-receipt-crash",
      kind: "video",
      status: "claiming",
      pid: 4294967290,
      createdAt: Math.floor(Date.now() / 1000),
      updatedAt: Math.floor(Date.now() / 1000),
      jobIds: [],
      upstreamJobIds: [],
    });
    fs.writeFileSync(idemPath, JSON.stringify(ledgerJson, null, 2));
    const countBeforeLost = videoUpstream.state.submitCount;
    const lostReceipt = await srv.rpc("saios_dialogue_try_video", {
      args: {
        threadId: threadA,
        content: "用第二张做成 5 秒视频，测回执丢失",
        idempotencyKey: "idem-lost-receipt-crash",
      },
    });
    assert.equal(lostReceipt.handled, true);
    assert.equal(lostReceipt.reconcilePending, true);
    assert.equal(videoUpstream.state.submitCount, countBeforeLost, "lost receipt must reconcile first, never double-submit");
    console.log("PASS [9/10] 取消三态、下载失败零重扣恢复、文件缺失、403 鉴权、监督审批与回执丢失恢复全部通过");

    // ── [10] 无视频服务配置时返回清晰配置引导，不崩溃 ──────────────────────────
    await srv.stop();
    srv = await startServer(tempDir, {}); // 不传 YC_MUSE_VIDEO_URL
    const noCfg = await srv.rpc("saios_dialogue_try_video", {
      args: {
        threadId: threadA,
        content: "用第二张做成 5 秒视频",
        idempotencyKey: "idem-vid-no-config",
      },
    });
    assert.equal(noCfg.handled, true);
    assert.equal(noCfg.needsConfig, true);
    assert.equal(noCfg.configTarget, "settings");
    console.log("PASS [10/10] 未配置视频服务时返回简短配置入口，无异常崩溃");

    console.log("ALL 10 UNIFIED CHAT-FIRST (IMAGE + VIDEO + RECOVERY) ACCEPTANCE CHECKS PASSED!");
  } finally {
    if (srv && visionProviderId) {
      await srv.rpc("delete_model_provider", { id: visionProviderId }).catch(() => {});
    }
    if (srv) await srv.stop();
    await videoUpstream.close();
    await chatUpstream.close();
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      /* ignore windows handle settle */
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
