/**
 * New-shell generic dialogue → cross-media agent workflows.
 * Uses an isolated data root and deterministic local chat/image providers.
 * No browser, desktop automation, paid model, or external media service is used.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const SERVER_BIN = path.join(ROOT, "target", "debug", "saios_server.exe");
const FAKE_CHAT = path.join(ROOT, "apps", "studio", "scripts", "fake-chat-upstream.mjs");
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

async function waitFor(url, label, timeoutMs = 20000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const response = await fetch(url);
      if (response.ok) return await response.json();
    } catch {
      // The child process is still starting.
    }
    await sleep(120);
  }
  throw new Error(`${label} did not become ready: ${url}`);
}

function startFakeChat() {
  return freePort().then(async (port) => {
    const child = spawn(process.execPath, [FAKE_CHAT, "--port", String(port), "--delay-ms", "0"], {
      cwd: ROOT,
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
    try {
      await waitFor(`http://127.0.0.1:${port}/healthz`, "fake chat upstream");
    } catch (error) {
      child.kill();
      throw new Error(`${error.message}\n${stderr}`);
    }
    return {
      baseUrl: `http://127.0.0.1:${port}/v1`,
      async stop() {
        if (child.exitCode === null) {
          const exited = new Promise((resolve) => child.once("exit", resolve));
          child.kill();
          await Promise.race([exited, sleep(3000)]);
        }
      },
    };
  });
}

async function startServer(dataDir) {
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const env = { ...process.env, YZ_DATA_DIR: dataDir, YC_SAIOS_PORT: String(port), YZ_FORCE_MOCK: "1" };
  delete env.YC_MUSE_VIDEO_URL;
  delete env.YC_MUSE_VIDEO_KEY;
  const child = spawn(SERVER_BIN, [], { cwd: ROOT, env, stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
  try {
    await waitFor(`${baseUrl}/api/saios/health`, "isolated saios server");
    const tokenPath = path.join(dataDir, "saios", ".rpc-token");
    const tokenEnd = Date.now() + 5000;
    while (!fs.existsSync(tokenPath) && Date.now() < tokenEnd) await sleep(40);
    assert.ok(fs.existsSync(tokenPath), "isolated server should create its RPC token");
    const token = fs.readFileSync(tokenPath, "utf8").trim();
    const rpc = async (command, args = {}) => {
      const response = await fetch(`${baseUrl}/api/saios/rpc/${command}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Yuncai-Token": token },
        body: JSON.stringify(args),
      });
      const body = await response.json();
      if (!response.ok || body.error) {
        throw new Error(`RPC ${command} failed (${response.status}): ${JSON.stringify(body)}`);
      }
      return body.data !== undefined ? body.data : body;
    };
    const stop = async () => {
      if (child.exitCode === null) {
        const exited = new Promise((resolve) => child.once("exit", resolve));
        child.kill();
        await Promise.race([exited, sleep(3000)]);
      }
    };
    return { baseUrl, rpc, stop, stderr: () => stderr };
  } catch (error) {
    child.kill();
    throw new Error(`${error.message}\n${stderr}`);
  }
}

async function waitForStream(rpc, streamId, timeoutMs = 30000) {
  const end = Date.now() + timeoutMs;
  let sinceSeq = 0;
  while (Date.now() < end) {
    const batch = await rpc("saios_dialogue_stream_poll", { streamId, sinceSeq });
    for (const event of batch.events ?? []) sinceSeq = Math.max(sinceSeq, event.seq ?? sinceSeq);
    if (batch.done) return;
    await sleep(60);
  }
  throw new Error(`stream timed out: ${streamId}`);
}

async function waitForMedia(rpc, threadId, timeoutMs = 30000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const result = await rpc("saios_dialogue_sync_media", { threadId });
    if (result.pendingCount === 0) return result.threads.find((thread) => thread.id === threadId);
    await sleep(150);
  }
  throw new Error(`mock image generation timed out for ${threadId}`);
}

async function waitForRun(rpc, threadId, runId, timeoutMs = 30000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const result = await rpc("saios_dialogue_runs_list", { threadId });
    const run = result.runs.find((item) => item.runId === runId);
    if (run && run.status !== "running") return run;
    await sleep(100);
  }
  throw new Error(`run timed out: ${runId}`);
}

async function sendAgentTask(rpc, { projectId, workKey, providerId, label, text, expectedTool, readBack }) {
  const baseline = await readBack();
  const threadId = (await rpc("saios_dialogue_create", { title: `新壳验收-${label}`, model: "acceptance-chat" })).createdId;
  await rpc("saios_dialogue_bind_context", { threadId, projectId, workKey });
  const started = await rpc("saios_dialogue_stream_start", {
    threadId,
    content: text,
    model: "acceptance-chat",
    providerId,
    useKnowledge: false,
    projectId,
    workKey,
    idempotencyKey: `new-shell-${label}-${Date.now()}`,
  });
  assert.ok(started.runId && started.streamId, `${label}: stream should create a run`);
  await waitForStream(rpc, started.streamId);
  const run = await waitForRun(rpc, threadId, started.runId);
  assert.equal(run.status, "awaiting_approval", `${label}: expected a reviewable approval card, got ${run.status}`);
  assert.ok(run.approvalTicketId, `${label}: approval ticket should be attached to the run`);
  assert.equal(run.workKey, workKey, `${label}: run must keep the selected target work`);
  assert.ok(
    run.plan?.steps?.some((step) => step.toolName === expectedTool),
    `${label}: plan should route to ${expectedTool}; got ${JSON.stringify(run.plan?.steps ?? [])}`,
  );
  return { threadId, run, baseline, projectId };
}

async function approveAndVerify(rpc, action, check, { artifactWorkKey, artifactPrefix } = {}) {
  const before = await check();
  assert.deepEqual(before, action.baseline, "approval preview must not write domain data before confirmation");
  const result = await rpc("saios_dialogue_resolve_approval", {
    ticketId: action.run.approvalTicketId,
    approved: true,
  });
  assert.ok(result, "approval should return a recorded decision");
  const runs = await rpc("saios_dialogue_runs_list", { threadId: action.threadId });
  const final = runs.runs.find((item) => item.runId === action.run.runId);
  assert.equal(final?.status, "artifact_verified", "approved result should be reloaded and verified");
  assert.equal(final?.artifacts?.length, 1, "verified work reference should be attached to the run");
  assert.equal(final.artifacts[0].projectId, action.projectId, "artifact must remain in the selected project");
  if (artifactWorkKey) assert.equal(final.artifacts[0].workKey, artifactWorkKey);
  else if (artifactPrefix) assert.ok(final.artifacts[0].workKey.startsWith(artifactPrefix));
  else assert.equal(final.artifacts[0].workKey, action.run.workKey);
  assert.equal(final.artifacts[0].reopenable, true);
  await check(before);
  return final;
}

async function main() {
  assert.ok(fs.existsSync(SERVER_BIN), `missing debug server binary: ${SERVER_BIN}`);
  assert.ok(fs.existsSync(FAKE_CHAT), `missing deterministic upstream: ${FAKE_CHAT}`);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuncai-new-shell-agent-"));
  let server = null;
  let upstream = null;
  const providerId = `new-shell-agent-${process.pid}-${Date.now()}`;
  try {
    upstream = await startFakeChat();
    server = await startServer(dataDir);
    await server.rpc("set_provider_mode", { mode: "mock" });
    assert.equal(await server.rpc("get_provider_mode"), "mock");
    await server.rpc("save_model_provider", {
      id: providerId,
      name: "确定性新壳验收模型",
      baseUrl: upstream.baseUrl,
      model: "acceptance-chat",
      provider: "acceptance",
      kind: "chat",
      key: "sk-new-shell-acceptance",
      makeDefault: false,
    });

    const project = (await server.rpc("saios_projects_create", { name: `新壳媒介验收-${Date.now()}` })).project;
    assert.ok(project?.projectId, "isolated test project should be created");
    const rpc = server.rpc;

    // Novel
    const book = (await rpc("saios_novel_list")).books?.[0];
    assert.ok(book?.id, "novel fixture should exist");
    const novelKey = `novel:${book.id}`;
    await rpc("project_work_link_set", { workKey: novelKey, projectId: project.projectId, medium: "novel" });
    const readNovel = async () => {
      const current = (await rpc("saios_novel_list")).books.find((item) => item.id === book.id);
      return { count: current.chapters.length, newest: current.chapters.at(-1) };
    };
    const novelAction = await sendAgentTask(rpc, {
      projectId: project.projectId, workKey: novelKey, providerId, label: "novel",
      text: "给当前小说新增一章草稿，标题写作《雨夜追踪》，内容描述主角发现线索。",
      expectedTool: "create_novel_chapter_draft",
      readBack: readNovel,
    });
    await approveAndVerify(rpc, novelAction, readNovel);
    await readNovel().then((afterBook) => {
      assert.equal(afterBook.count, novelAction.baseline.count + 1, "novel chapter should append exactly once");
      assert.ok(afterBook.newest.content.includes("发现线索"));
    });

    // Comic
    const comic = (await rpc("saios_comic_list")).projects?.[0];
    assert.ok(comic?.id, "comic fixture should exist");
    const comicKey = `comic:${comic.id}`;
    await rpc("project_work_link_set", { workKey: comicKey, projectId: project.projectId, medium: "comic" });
    const readComic = async () => {
      const current = (await rpc("saios_comic_list")).projects.find((item) => item.id === comic.id);
      return {
        count: current.panels.length,
        lastIndex: current.panels.at(-1)?.index,
        newestDescription: current.panels.at(-1)?.description,
      };
    };
    const comicRejected = await sendAgentTask(rpc, {
      projectId: project.projectId, workKey: comicKey, providerId, label: "comic-reject",
      text: "给当前漫画新增一格分镜草稿：少女推开雨夜书店的门。",
      expectedTool: "create_comic_storyboard_draft",
      readBack: readComic,
    });
    const rejectResult = await rpc("saios_dialogue_resolve_approval", {
      ticketId: comicRejected.run.approvalTicketId,
      approved: false,
    });
    assert.ok(rejectResult);
    const rejectedRun = (await rpc("saios_dialogue_runs_list", { threadId: comicRejected.threadId })).runs
      .find((item) => item.runId === comicRejected.run.runId);
    assert.equal(rejectedRun?.status, "cancelled", "rejected approval is currently recorded as a cancelled run");
    assert.deepEqual(await readComic(), comicRejected.baseline, "reject must leave the comic unchanged");
    const comicAction = await sendAgentTask(rpc, {
      projectId: project.projectId, workKey: comicKey, providerId, label: "comic",
      text: "给当前漫画新增一格分镜草稿：少女推开雨夜书店的门。",
      expectedTool: "create_comic_storyboard_draft",
      readBack: readComic,
    });
    await approveAndVerify(rpc, comicAction, readComic, { artifactWorkKey: comicKey });
    const comicAfter = await readComic();
    assert.equal(comicAfter.count, comicAction.baseline.count + 1, "comic panel should append exactly once");
    assert.equal(comicAfter.lastIndex, comicAction.baseline.lastIndex + 1);
    assert.ok(comicAfter.newestDescription.includes("少女推开"));

    // Music
    const track = (await rpc("saios_music_list")).tracks?.[0];
    assert.ok(track?.id, "music fixture should exist");
    const musicKey = `music:${track.id}`;
    await rpc("project_work_link_set", { workKey: musicKey, projectId: project.projectId, medium: "music" });
    const readMusic = async () => ({ arrangement: (await rpc("saios_music_list")).tracks.find((item) => item.id === track.id).arrangement });
    const musicAction = await sendAgentTask(rpc, {
      projectId: project.projectId, workKey: musicKey, providerId, label: "music",
      text: "给当前曲目补一段编排草稿：副歌加入温暖的弦乐。",
      expectedTool: "create_music_track_draft",
      readBack: readMusic,
    });
    await approveAndVerify(rpc, musicAction, readMusic);
    const musicAfter = await readMusic();
    assert.ok(musicAfter.arrangement.includes("温暖的弦乐"));
    assert.ok(musicAfter.arrangement.startsWith(musicAction.baseline.arrangement));

    // Character
    const character = (await rpc("saios_character_list")).items?.[0];
    assert.ok(character?.id, "character fixture should exist");
    const characterKey = `character:${character.id}`;
    await rpc("project_work_link_set", { workKey: characterKey, projectId: project.projectId, medium: "character" });
    const readCharacter = async () => ({ notes: (await rpc("saios_character_list")).items.find((item) => item.id === character.id).outfitNotes });
    const characterAction = await sendAgentTask(rpc, {
      projectId: project.projectId, workKey: characterKey, providerId, label: "character",
      text: "给当前角色卡补充一条设定备注：危急时会先保护同伴的数据。",
      expectedTool: "update_character_card_draft",
      readBack: readCharacter,
    });
    await approveAndVerify(rpc, characterAction, readCharacter);
    const characterAfter = await readCharacter();
    assert.ok(characterAfter.notes.includes("先保护同伴的数据"));
    if (characterAction.baseline.notes) assert.ok(characterAfter.notes.startsWith(characterAction.baseline.notes));

    // Produce a genuine image artifact through the existing mock worker, then route the
    // generic agent request to create_drawing_from_image using its durable image work key.
    const imageThread = (await rpc("saios_dialogue_create", { title: "绘制动画来源图" })).createdId;
    const imageRequest = await rpc("saios_dialogue_try_image", {
      args: {
        threadId: imageThread,
        content: "画一张用于绘制动画验收的蓝色山谷插画",
        idempotencyKey: `drawing-source-${Date.now()}`,
      },
    });
    assert.equal(imageRequest.handled, true);
    const imageSynced = await waitForMedia(rpc, imageThread);
    const sourceImage = imageSynced.messages.flatMap((message) => message.media ?? []).find((item) => item.kind === "image" && item.status === "done");
    assert.ok(sourceImage?.id && sourceImage.filePath && fs.existsSync(sourceImage.filePath), "mock source image must be durable");
    const history = await rpc("list_history", { limit: 100, offset: 0 });
    const historyRecord = history.find((item) => item.assetPath === sourceImage.filePath);
    assert.ok(historyRecord?.id, "generated image should appear in the verified image-history source used by Works");
    const imageKey = `image:${historyRecord.id}`;
    await rpc("project_work_link_set", { workKey: imageKey, projectId: project.projectId, medium: "image" });
    const readDrawings = async () => ({ ids: ((await rpc("drawing_project_list")).projects ?? []).map((item) => item.id) });
    const drawingAction = await sendAgentTask(rpc, {
      projectId: project.projectId, workKey: imageKey, providerId, label: "drawing",
      text: "把这张生图做成可编辑的绘制动画工程。",
      expectedTool: "create_drawing_from_image",
      readBack: readDrawings,
    });
    await approveAndVerify(rpc, drawingAction, readDrawings, { artifactPrefix: "drawing:" });
    const drawingsAfter = (await rpc("drawing_project_list")).projects ?? [];
    const createdDrawings = drawingsAfter.filter((item) => !drawingAction.baseline.ids.includes(item.id));
    assert.equal(createdDrawings.length, 1, "drawing project should be created exactly once");
    assert.ok(createdDrawings[0].strokeCount > 0, "drawing project should contain analyzed strokes");
    assert.equal(path.resolve(createdDrawings[0].sourcePath), path.resolve(sourceImage.filePath), "drawing project should retain the selected source image");

    console.log("PASS new-shell generic agent acceptance: novel, comic, music, character, and drawing");
    console.log("PASS each task required explicit approval, wrote only after confirmation, and returned a reopenable artifact");
  } finally {
    if (server) {
      await server.rpc("delete_model_provider", { id: providerId }).catch(() => {});
      await server.stop();
    }
    if (upstream) await upstream.stop();
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* best-effort temp cleanup */ }
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
