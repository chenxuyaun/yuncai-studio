/**
 * Opt-in live smoke for one chat, one image, and one minimum-duration video job.
 * Uses the current user's provider IDs and Windows Credential Manager keys with
 * an isolated YZ_DATA_DIR; it never prints credentials or modifies the profile.
 * Run only when a live provider smoke is intended: node .../live-media-smoke.mjs --allow-live-cost
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const SERVER_BIN = path.join(ROOT, "target", "debug", "saios_server.exe");
const USER_DATA = path.join(process.env.LOCALAPPDATA ?? "", "云章");
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

async function waitForMedia(rpc, threadId, kind, timeoutMs) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const sync = await rpc("saios_dialogue_sync_media", { threadId });
    const thread = sync.threads?.find((item) => item.id === threadId);
    const media = thread?.messages?.flatMap((message) =>
      (message.media ?? []).map((item) => ({ ...item, messageId: message.id })),
    ) ?? [];
    const completed = media.find((item) =>
      item.kind === kind && item.status === "done" && item.filePath && fs.existsSync(item.filePath),
    );
    if (completed) return completed;
    if (sync.pendingCount === 0 && media.some((item) => item.kind === kind && ["failed", "error", "cancelled"].includes(item.status))) {
      throw new Error(`${kind} provider job reached a terminal failure`);
    }
    await delay(1000);
  }
  throw new Error(`${kind} provider job timed out`);
}

async function main() {
  assert.ok(process.argv.includes("--allow-live-cost"), "pass --allow-live-cost to run live provider calls");
  assert.ok(process.env.LOCALAPPDATA, "LOCALAPPDATA is required to locate the user's provider profile");
  assert.ok(fs.existsSync(SERVER_BIN), `missing debug server binary: ${SERVER_BIN}`);

  const sourceConfig = JSON.parse(fs.readFileSync(path.join(USER_DATA, "model-providers.json"), "utf8"));
  const imageProviderId = sourceConfig.imageId;
  const videoProvider = sourceConfig.providers?.find((provider) => provider.kind === "video");
  const chatProvider = sourceConfig.providers?.find((provider) => provider.id === sourceConfig.defaultId);
  assert.ok(imageProviderId && videoProvider && chatProvider, "configured chat, image, or video provider is missing");

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "yuncai-live-smoke-"));
  let child;
  let serverStderr = "";
  try {
    sourceConfig.videoId = videoProvider.id;
    fs.writeFileSync(path.join(tempRoot, "model-providers.json"), JSON.stringify(sourceConfig, null, 2));
    const modePath = path.join(USER_DATA, "provider-mode.json");
    if (fs.existsSync(modePath)) fs.copyFileSync(modePath, path.join(tempRoot, "provider-mode.json"));

    const port = await freePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const env = { ...process.env, YZ_DATA_DIR: tempRoot, YC_SAIOS_PORT: String(port) };
    delete env.YZ_FORCE_MOCK;
    delete env.YC_MUSE_VIDEO_URL;
    delete env.YC_MUSE_VIDEO_KEY;
    child = spawn(SERVER_BIN, [], { cwd: ROOT, env, stdio: ["ignore", "ignore", "pipe"] });
    child.stderr.on("data", (chunk) => {
      serverStderr = (serverStderr + chunk.toString("utf8")).slice(-4000);
    });

    const healthUntil = Date.now() + 20000;
    let healthy = false;
    while (Date.now() < healthUntil) {
      try {
        const response = await fetch(`${baseUrl}/api/saios/health`);
        if (response.ok) { healthy = true; break; }
      } catch {}
      if (child.exitCode !== null) throw new Error("isolated server exited during startup");
      await delay(100);
    }
    assert.ok(healthy, "isolated API server did not become ready");

    const tokenPath = path.join(tempRoot, "saios", ".rpc-token");
    const tokenUntil = Date.now() + 5000;
    while (!fs.existsSync(tokenPath) && Date.now() < tokenUntil) await delay(50);
    assert.ok(fs.existsSync(tokenPath), "isolated server did not create its local RPC token");
    const token = fs.readFileSync(tokenPath, "utf8").trim();

    async function rpc(command, args = {}) {
      const response = await fetch(`${baseUrl}/api/saios/rpc/${command}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Yuncai-Token": token },
        body: JSON.stringify(args),
      });
      const body = await response.json();
      assert.ok(response.ok && !body.error, `RPC ${command} failed (${response.status})`);
      return body.data !== undefined ? body.data : body;
    }

    const providerState = await rpc("model_providers");
    for (const id of [sourceConfig.defaultId, imageProviderId, videoProvider.id]) {
      assert.ok(providerState.providers?.find((provider) => provider.id === id)?.hasKey, `configured credential unavailable for provider ${id}`);
    }
    const thread = await rpc("saios_dialogue_create", {
      title: "临时 live smoke",
      model: chatProvider.model,
    });
    const threadId = thread.createdId;
    assert.ok(threadId, "could not create isolated dialogue");

    const started = await rpc("saios_dialogue_stream_start", {
      threadId,
      content: "只回复 TEXT_SMOKE_OK。",
      idempotencyKey: `live-smoke-${Date.now()}-text`,
    });
    assert.ok(started.streamId, "text provider did not start a stream");
    let textComplete = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      const poll = await rpc("saios_dialogue_stream_poll", { streamId: started.streamId, sinceSeq: 0 });
      if (poll.done) { textComplete = true; break; }
      await delay(300);
    }
    assert.ok(textComplete, "text provider did not complete within 30 seconds");
    const dialogueState = await rpc("saios_dialogue_list");
    const textThread = dialogueState.threads?.find((item) => item.id === threadId);
    assert.ok(textThread?.messages?.some((message) => message.role === "assistant" && message.content?.trim()), "text provider returned no assistant message");
    process.stdout.write("PASS · configured text provider\n");

    const image = await rpc("saios_dialogue_try_image", { args: {
      threadId,
      content: "低成本 smoke：极简几何插画，纯白背景中央只有一个蓝色圆形。",
      ratio: "1:1",
      count: 1,
      longEdge: 512,
      providerId: imageProviderId,
      forceImage: true,
      idempotencyKey: `live-smoke-${Date.now()}-image`,
    } });
    assert.ok(image.handled && image.jobIds?.length === 1, "image provider did not create one job");
    await waitForMedia(rpc, threadId, "image", 180000);
    process.stdout.write("PASS · one configured image provider job\n");

    const video = await rpc("saios_dialogue_try_video", { args: {
      threadId,
      content: "把刚生成的图片做成 5 秒视频，固定镜头，让蓝色圆形轻微脉动。",
      durationSecs: 5,
      ratio: "16:9",
      videoEngine: "muse",
      forceVideo: true,
      idempotencyKey: `live-smoke-${Date.now()}-video`,
    } });
    assert.ok(video.handled && (video.mediaId || video.jobId || video.messageId), "video provider did not create a job");
    await waitForMedia(rpc, threadId, "video", 360000);
    process.stdout.write("PASS · one minimum-duration video provider job\n");
  } catch (error) {
    process.stderr.write(`LIVE_SMOKE_FAILED · ${error.message}\n`);
    const safeTail = serverStderr
      .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
      .replace(/[A-Za-z0-9_-]{32,}/g, "[redacted]")
      .slice(-800);
    if (safeTail) process.stderr.write(`SERVER_DIAGNOSTICS · ${safeTail}\n`);
    process.exitCode = 1;
  } finally {
    if (child && child.exitCode === null) {
      const exited = new Promise((resolve) => child.once("exit", resolve));
      child.kill();
      await Promise.race([exited, delay(3000)]);
    }
    const resolvedRoot = path.resolve(tempRoot);
    const tempParent = path.resolve(os.tmpdir()) + path.sep;
    assert.ok(resolvedRoot.startsWith(tempParent) && path.basename(resolvedRoot).startsWith("yuncai-live-smoke-"), "refusing to remove a path outside the dedicated smoke temp directory");
    fs.rmSync(resolvedRoot, { recursive: true, force: true });
  }
}

main().catch((error) => {
  process.stderr.write(`LIVE_SMOKE_FAILED · ${error.message}\n`);
  process.exitCode = 1;
});
