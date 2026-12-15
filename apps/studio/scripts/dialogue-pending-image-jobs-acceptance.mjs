/**
 * Isolated HTTP API acceptance for dialogue image-result handoff.
 * Uses a real Rust bridge, local mock worker, and a temporary data root only.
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
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuncai-dialogue-image-handoff-"));
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const env = { ...process.env, YZ_DATA_DIR: dataDir, YC_SAIOS_PORT: String(port), YZ_FORCE_MOCK: "1" };
  delete env.YC_MUSE_VIDEO_URL;
  delete env.YC_MUSE_VIDEO_KEY;
  const child = spawn(SERVER_BIN, [], { cwd: ROOT, env, stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
  let token = "";

  try {
    await waitFor(`${baseUrl}/api/saios/health`, child);
    const tokenPath = path.join(dataDir, "saios", ".rpc-token");
    const tokenEnd = Date.now() + 5000;
    while (!fs.existsSync(tokenPath) && Date.now() < tokenEnd) await sleep(40);
    assert.ok(fs.existsSync(tokenPath), "isolated server should create its RPC token");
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

    async function expectRejected(command, args, reason) {
      const result = await request(command, args);
      assert.ok(!result.response.ok || result.body.error, `${command} should reject this request`);
      assert.match(JSON.stringify(result.body), reason);
    }

    const projectA = (await rpc("saios_projects_create", { name: "图片回填项目 A" })).project;
    const projectB = (await rpc("saios_projects_create", { name: "图片回填项目 B" })).project;
    assert.ok(projectA?.projectId && projectB?.projectId, "isolated projects should be created");
    const threadA = (await rpc("saios_dialogue_create", { title: "回填会话 A", model: "acceptance" })).createdId;
    const threadB = (await rpc("saios_dialogue_create", { title: "回填会话 B", model: "acceptance" })).createdId;
    await rpc("saios_dialogue_bind_context", { threadId: threadA, projectId: projectA.projectId });
    await rpc("saios_dialogue_bind_context", { threadId: threadB, projectId: projectA.projectId });

    await rpc("set_provider_mode", { mode: "mock" });
    async function submitAndWait(prompt) {
      const submitted = await rpc("submit_job", {
        payload: {
          prompt,
          ratio: "1:1",
          longEdge: 256,
          count: 1,
          sourceImage: null,
          sourceImages: null,
          maskImage: null,
          negativePrompt: null,
          providerId: null,
        },
      });
      const id = submitted.ids?.[0];
      assert.ok(id, `mock worker should return a job ID: ${JSON.stringify(submitted)}`);
      const end = Date.now() + 60000;
      while (Date.now() < end) {
        const query = await rpc("query_job", { id });
        if (query.job?.status === "完成" || query.job?.status === "失败" || query.job?.status === "已取消") {
          assert.equal(query.job.status, "完成", `mock generation should succeed: ${JSON.stringify(query.job)}`);
          assert.ok(query.job.resultPath && fs.existsSync(query.job.resultPath), "completed mock job must have a real result file");
          return { id, job: query.job };
        }
        await sleep(100);
      }
      throw new Error(`mock image job timed out: ${id}`);
    }

    const jobA = await submitAndWait("绘制会话 A 的蓝色山谷插画");
    const jobB = await submitAndWait("绘制会话 B 的紫色星空插画");
    const saiosDir = path.join(dataDir, "saios");
    fs.mkdirSync(saiosDir, { recursive: true });
    fs.writeFileSync(path.join(saiosDir, "pending_image_jobs.json"), JSON.stringify({
      jobs: {
        [jobA.id]: {
          kind: "design-layer", threadId: threadA, runId: "run-a", projectId: projectA.projectId,
          workKey: null, targetId: "layer-a", outputType: "image", createdAt: Math.floor(Date.now() / 1000),
        },
        [jobB.id]: {
          kind: "character-image", threadId: threadB, runId: "run-b", projectId: projectA.projectId,
          workKey: null, targetId: "character-b", outputType: "illustration", createdAt: Math.floor(Date.now() / 1000),
        },
      },
    }, null, 2));

    const result = await rpc("saios_dialogue_pending_image_jobs", {
      threadId: threadA,
      projectId: projectA.projectId,
    });
    assert.equal(result.threadId, threadA);
    assert.equal(result.projectId, projectA.projectId);
    assert.equal(result.total, 1, "the response should be limited to this thread");
    assert.equal(result.returned, 1);
    assert.equal(result.readyCount, 1, "fresh worker status and a real result file should mark the job ready");
    assert.equal(result.failedCount, 0);
    assert.equal(result.writeRequiresApproval, true, "the status endpoint must preserve approval-gated writes");
    assert.equal(result.jobs[0].jobId, jobA.id);
    assert.equal(result.jobs[0].runId, "run-a");
    assert.equal(result.jobs[0].kind, "design-layer");
    assert.equal(result.jobs[0].status, "完成");
    assert.equal(result.jobs[0].readyToApply, true);
    assert.equal("resultPath" in result.jobs[0], false, "filesystem paths are not exposed by the handoff endpoint");

    await expectRejected("saios_dialogue_pending_image_jobs", {
      threadId: threadA,
      projectId: projectB.projectId,
    }, /跨项目|绑定该项目/);
    await expectRejected("saios_dialogue_pending_image_jobs", {
      threadId: threadA,
      projectId: projectA.projectId,
      workKey: "image:another-thread-work",
    }, /跨作品|目标作品/);
    await expectRejected("saios_dialogue_pending_image_jobs", { threadId: threadA }, /threadId.*projectId/);

    const bindingsAfter = JSON.parse(fs.readFileSync(path.join(saiosDir, "pending_image_jobs.json"), "utf8"));
    assert.equal(Object.keys(bindingsAfter.jobs).length, 2, "reading status must not consume or rewrite pending bindings");
    console.log("PASS dialogue image handoff API: fresh job status, result-file check, thread/project isolation, approval-only writes");
  } finally {
    if (child.exitCode === null) {
      const exited = new Promise((resolve) => child.once("exit", resolve));
      child.kill();
      await Promise.race([exited, sleep(3000)]);
    }
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* best-effort temp cleanup */ }
    if (child.exitCode && child.exitCode !== 0 && stderr) console.error(stderr);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
