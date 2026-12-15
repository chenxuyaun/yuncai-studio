/**
 * Isolated backend acceptance for model-provider routing.
 * Uses the real Rust HTTP bridge and a temporary data root; no upstream model is called.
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
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function waitFor(url, child, timeoutMs = 20000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const response = await fetch(url);
      if (response.ok) return await response.json();
    } catch {
      if (child.exitCode !== null) throw new Error(`server exited early (${child.exitCode})`);
    }
    await sleep(100);
  }
  throw new Error(`server did not become ready: ${url}`);
}

async function main() {
  assert.ok(fs.existsSync(SERVER_BIN), `missing debug server binary: ${SERVER_BIN}`);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuncai-model-provider-"));
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const env = { ...process.env, YZ_DATA_DIR: dataDir, YC_SAIOS_PORT: String(port), YZ_FORCE_MOCK: "1" };
  const child = spawn(SERVER_BIN, [], { cwd: ROOT, env, stdio: ["ignore", "ignore", "pipe"] });
  const ids = [
    `api-video-a-${process.pid}-${Date.now()}`,
    `api-video-b-${process.pid}-${Date.now()}`,
    `api-chat-${process.pid}-${Date.now()}`,
  ];
  let stderr = "";
  let token = "";
  child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });

  try {
    await waitFor(`${baseUrl}/api/saios/health`, child);
    const tokenPath = path.join(dataDir, "saios", ".rpc-token");
    const tokenEnd = Date.now() + 5000;
    while (!fs.existsSync(tokenPath) && Date.now() < tokenEnd) await sleep(40);
    assert.ok(fs.existsSync(tokenPath), "isolated server should create an RPC token");
    token = fs.readFileSync(tokenPath, "utf8").trim();

    async function request(command, args = {}) {
      const response = await fetch(`${baseUrl}/api/saios/rpc/${command}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Yuncai-Token": token },
        body: JSON.stringify(args),
      });
      const body = await response.json();
      return { response, body, data: body.data !== undefined ? body.data : body };
    }

    async function rpc(command, args = {}) {
      const result = await request(command, args);
      assert.ok(result.response.ok, `${command} failed (${result.response.status}): ${JSON.stringify(result.body)}`);
      assert.equal(result.body.error, undefined, `${command} returned an error: ${JSON.stringify(result.body)}`);
      return result.data;
    }

    async function expectRejected(command, args, message) {
      const result = await request(command, args);
      assert.ok(!result.response.ok || result.body.error, `${command} should reject this request`);
      if (message) assert.match(JSON.stringify(result.body), message);
    }

    const initial = await rpc("model_providers");
    assert.equal(initial.videoId, "", "new install should have no selected video provider");

    const save = (id, name, kind, key) => rpc("save_model_provider", {
      id,
      name,
      baseUrl: "http://127.0.0.1:9/v1",
      model: `${id}-model`,
      provider: "acceptance",
      kind,
      key,
      makeDefault: false,
    });

    const first = await save(ids[0], "视频 A", "video", "sk-test-video-a");
    assert.equal(first.providers.find((item) => item.id === ids[0]).kind, "video");
    assert.equal(first.videoId, ids[0], "first video provider should be selected automatically");
    assert.equal(first.defaultId, "", "video provider must not become the chat default");
    assert.equal(first.imageId, "", "video provider must not become the image provider");

    const second = await save(ids[1], "视频 B", "video", "sk-test-video-b");
    assert.equal(second.videoId, ids[0], "adding another provider must preserve the explicit selection");
    const selected = await rpc("set_video_provider", { id: ids[1] });
    assert.equal(selected.videoId, ids[1], "video selection should persist through the HTTP RPC");

    await save(ids[2], "聊天", "chat", "sk-test-chat");
    await expectRejected("set_video_provider", { id: ids[2] }, /视频/);
    await expectRejected("set_default_model_provider", { id: ids[1] }, /对话/);

    const afterDelete = await rpc("delete_model_provider", { id: ids[1] });
    assert.equal(afterDelete.videoId, ids[0], "deleting the selected video provider should choose the remaining one");
    const afterLastDelete = await rpc("delete_model_provider", { id: ids[0] });
    assert.equal(afterLastDelete.videoId, "", "deleting the last video provider should clear selection");

    console.log("PASS model-provider API: kind persistence, video selection, type guards, delete fallback");
  } finally {
    for (const id of ids) {
      await fetch(`${baseUrl}/api/saios/rpc/delete_model_provider`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Yuncai-Token": token },
        body: JSON.stringify({ id }),
      }).catch(() => {});
    }
    if (child.exitCode === null) {
      const exited = new Promise((resolve) => child.once("exit", resolve));
      child.kill();
      await Promise.race([exited, sleep(3000)]);
    }
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* best effort */ }
    if (child.exitCode && child.exitCode !== 0 && stderr) console.error(stderr);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
