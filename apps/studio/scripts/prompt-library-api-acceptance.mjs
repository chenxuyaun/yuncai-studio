import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const WORKSPACE_ROOT = path.resolve(SCRIPT_DIR, "../../..");
const SERVER_BIN = path.join(WORKSPACE_ROOT, "target", "debug", "saios_server.exe");
const MOCK_TOKEN = "prompt-library-acceptance-only";

function pickFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
    server.on("error", reject);
  });
}

async function startMockPromptApi() {
  const port = await pickFreePort();
  const requests = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", `http://127.0.0.1:${port}`);
    if (url.pathname !== "/api/library/prompts") {
      res.writeHead(404).end("not found");
      return;
    }
    requests.push({
      authorization: req.headers.authorization || "",
      q: url.searchParams.get("q"),
      category: url.searchParams.get("category"),
      offset: url.searchParams.get("offset"),
      limit: url.searchParams.get("limit"),
    });
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      total: 2,
      categories: [{ name: "图像", count: 2 }],
      items: [{
        id: "prompt-fixture-1",
        title: "雾城清晨",
        category: "图像",
        prompt: "雾中的城市在清晨被第一束光照亮。",
        source: "acceptance-fixture",
        coverUrl: "",
      }],
    }));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function startSaiosServer(dataDir, promptApiUrl) {
  const port = await pickFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(SERVER_BIN, [], {
    cwd: WORKSPACE_ROOT,
    env: {
      ...process.env,
      YZ_DATA_DIR: dataDir,
      YC_SAIOS_PORT: String(port),
      YZ_PROMPT_API: promptApiUrl,
      YZ_PROMPT_TOKEN: MOCK_TOKEN,
      YZ_FORCE_MOCK: "1",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`saios_server exited early:\n${stderr}`);
    try {
      const response = await fetch(`${baseUrl}/api/saios/health`);
      if (response.ok) break;
    } catch { /* server is still starting */ }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  const health = await fetch(`${baseUrl}/api/saios/health`).catch(() => null);
  assert.ok(health?.ok, `saios_server health timeout:\n${stderr}`);
  const tokenPath = path.join(dataDir, "saios", ".rpc-token");
  const token = fs.readFileSync(tokenPath, "utf8").trim();
  const rpcRaw = async (method, args = {}) => {
    const response = await fetch(`${baseUrl}/api/saios/rpc/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Yuncai-Token": token },
      body: JSON.stringify(args),
    });
    return { status: response.status, body: await response.json() };
  };
  return {
    rpc: async (method, args) => {
      const result = await rpcRaw(method, args);
      assert.equal(result.status, 200, `RPC ${method}: ${JSON.stringify(result.body)}`);
      return result.body.data;
    },
    stop: async () => {
      if (child.exitCode === null) {
        const exited = new Promise((resolve) => child.once("exit", resolve));
        child.kill();
        await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 3000))]);
      }
    },
  };
}

async function main() {
  assert.ok(fs.existsSync(SERVER_BIN), `build the server first: ${SERVER_BIN}`);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuncai-prompt-api-"));
  const mock = await startMockPromptApi();
  let backend;
  try {
    backend = await startSaiosServer(dataDir, mock.baseUrl);
    const page = await backend.rpc("search_prompts", { text: "雾城", category: "图像", offset: 0, limit: 12 });
    assert.equal(page.total, 2);
    assert.deepEqual(page.categories, [{ name: "图像", count: 2 }]);
    assert.equal(page.items[0].id, "prompt-fixture-1");
    assert.equal(page.items[0].prompt, "雾中的城市在清晨被第一束光照亮。");
    assert.deepEqual(mock.requests[0], {
      authorization: `Bearer ${MOCK_TOKEN}`,
      q: "雾城",
      category: "图像",
      offset: "0",
      limit: "12",
    });

    const initial = await backend.rpc("local_prompts");
    assert.equal(initial.favorites.length, 0);
    assert.equal(initial.custom.length, 0);

    const saved = await backend.rpc("save_local_prompt", {
      entry: { id: "", title: "夜景常用提示词", category: "图像", prompt: "画一座雾中城市。", source: "本地", savedAt: 0 },
    });
    assert.equal(saved.custom.length, 1);
    assert.ok(saved.custom[0].id.startsWith("local-"));

    const favorited = await backend.rpc("toggle_prompt_favorite", {
      entry: { id: page.items[0].id, title: page.items[0].title, category: page.items[0].category, prompt: page.items[0].prompt, source: page.items[0].source, savedAt: 0 },
    });
    assert.equal(favorited.favorites.length, 1);
    const reopened = await backend.rpc("local_prompts");
    assert.equal(reopened.favorites[0].id, "prompt-fixture-1");
    assert.equal(reopened.custom[0].title, "夜景常用提示词");

    const deleted = await backend.rpc("delete_local_prompt", { id: reopened.custom[0].id });
    assert.equal(deleted.custom.length, 0);
    assert.equal(deleted.favorites.length, 1);
    console.log("Prompt library API acceptance passed (isolated data + deterministic local upstream).");
  } finally {
    await backend?.stop();
    await mock.close();
    if (path.dirname(dataDir) === os.tmpdir() && path.basename(dataDir).startsWith("yuncai-prompt-api-")) {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  }
}

await main();
