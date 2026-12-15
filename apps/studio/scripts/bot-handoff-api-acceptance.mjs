import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const root = await mkdtemp(join(tmpdir(), "yuncai-bot-acceptance-"));
const real = process.argv.includes("--real");
const keep = process.argv.includes("--keep");
const desktop = process.argv.includes("--desktop");
const port = Number(process.env.YC_ACCEPTANCE_PORT || 18896);
const executable = fileURLToPath(new URL("../../../target/debug/saios_server.exe", import.meta.url));
const task = "只回复 BOT_HANDOFF_OK。";
let child;
let upstream;
let capturedTask = "";
let upstreamCalls = 0;

try {
  const env = { ...process.env, YZ_DATA_DIR: root, YC_SAIOS_PORT: String(port) };
  let model = "acceptance-chat";
  if (real) {
    delete env.YC_CHAT_BASE_URL;
    delete env.YC_CHAT_KEY;
    const live = JSON.parse(await readFile(join(process.env.LOCALAPPDATA, "云章", "model-providers.json"), "utf8"));
    const provider = live.providers.find((entry) => entry.kind === "chat" && entry.id === live.defaultId);
    assert.ok(provider, "需要一个已配置的默认对话模型。");
    model = provider.model;
    // Only provider metadata is copied. The configured credential is resolved by provider ID.
    await writeFile(join(root, "model-providers.json"), JSON.stringify({ defaultId: provider.id, providers: [provider] }));
  } else {
    upstream = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const messages = body.messages.map((message) => message.content).join("\n");
      upstreamCalls++;
      if (messages.includes(task)) {
        capturedTask = messages;
        await delay(500);
      }
      const response = messages.includes(task) ? "BOT_HANDOFF_OK" : "SOURCE_OK";
      if (body.stream) {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: response } }] })}\n\ndata: [DONE]\n\n`);
      } else {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { content: response } }], usage: { total_tokens: 4 } }));
      }
    });
    await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    env.YC_CHAT_BASE_URL = `http://127.0.0.1:${upstream.address().port}/v1`;
    env.YC_CHAT_MODEL = model;
  }
  const profiles = [
    { id: "accept-src", name: "验收主 Bot", enabled: true, instructions: "简短回答。", model, allowedDialogueTools: ["handoff_to_bot"] },
    { id: "accept-dst", name: "验收目标 Bot", enabled: true, instructions: "执行交接文字中的简单任务。", model, allowedDialogueTools: [] },
    { id: "accept-third", name: "验收替代 Bot", enabled: true, model, allowedDialogueTools: [] },
    { id: "accept-disabled", name: "已停用 Bot", enabled: false, model },
  ];
  await mkdir(join(root, "saios"));
  await writeFile(join(root, "saios", "agent-os.json"), JSON.stringify({ supervision: {}, paused: [], approvals: [], bots: profiles }));
  child = spawn(executable, [], { env, windowsHide: true, stdio: "ignore" });
  let token = "";
  for (let attempt = 0; attempt < 50 && !token; attempt++) {
    try { token = (await readFile(join(root, "saios", ".rpc-token"), "utf8")).trim(); } catch { await delay(200); }
  }
  assert.ok(token, "后端未启动或未落盘 RPC 令牌。");
  const rpc = async (method, args = {}) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/saios/rpc/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Yuncai-Token": token },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(20_000),
    });
    const payload = await response.json();
    if (!payload.ok) throw new Error(`${method}: ${payload.error}`);
    return payload.data;
  };
  const { items } = await rpc("saios_agent_bots_list");
  assert.equal(items.length, profiles.length);
  const { createdId } = await rpc("saios_dialogue_create", { agentId: profiles[0].id, model });
  const startParent = async () => {
    const send = await rpc("saios_dialogue_stream_start", { threadId: createdId, content: "只回复 SOURCE_PRIVATE_MARKER。", model });
    for (let i = 0; i < 80; i++) {
      const poll = await rpc("saios_dialogue_stream_poll", { streamId: send.streamId });
      if (poll.done) {
        const failure = poll.events?.find((event) => event.eventType === "error");
        if (failure) {
          const message = String(failure.error ?? "");
          const status = message.match(/\b(?:HTTP\s*)?([45]\d{2})\b/)?.[1];
          const category = /拒绝|凭据|credential|token|API.?key/i.test(message) ? "认证或配置" :
            /网络|连接|超时|timed? ?out|connect|DNS/i.test(message) ? "网络或连接" : "模型或响应";
          throw new Error(`来源模型请求失败（${category}${status ? `，HTTP ${status}` : ""}）`);
        }
        const { runs } = await rpc("saios_dialogue_runs_list", { threadId: createdId });
        const run = runs.find((entry) => entry.runId === send.runId);
        assert.equal(run?.botId, profiles[0].id, JSON.stringify(poll.events?.map((event) => event.eventType)));
        assert.equal(run.status, "reply_only");
        return run.runId;
      }
      await delay(300);
    }
    assert.fail("来源 Bot 请求超时。");
  };
  const parentRunId = await startParent();
  await assert.rejects(rpc("saios_agent_bot_handoff", { parentRunId, targetBotId: profiles[3].id, task }), /停用/);
  const dispatched = await rpc("saios_agent_bot_handoff", {
    parentRunId,
    targetBotId: profiles[1].id,
    task: real ? task : `${task} 测试备注 @${profiles[2].name}`,
  });
  const duplicate = await rpc("saios_agent_bot_handoff", { parentRunId, targetBotId: profiles[1].id, task });
  assert.equal(duplicate.targetThreadId, dispatched.targetThreadId);
  assert.equal(duplicate.alreadyDispatched, true);
  const statuses = new Set();
  for (let i = 0; i < 80; i++) {
    const state = await rpc("saios_agent_bot_handoff_status", { parentRunId });
    statuses.add(state.status);
    if (state.status === "completed") break;
    assert.ok(["running", "pending"].includes(state.status), `unexpected status ${state.status}`);
    await delay(300);
  }
  assert.ok(statuses.has("completed"), "目标 Bot 请求超时。");
  const { threads } = await rpc("saios_dialogue_list");
  const target = threads.find((thread) => thread.id === dispatched.targetThreadId);
  assert.equal(target.handoffParentRunId, parentRunId);
  assert.equal(target.messages.filter((message) => message.role === "user").length, 1);
  assert.equal(target.messages.find((message) => message.role === "assistant")?.botId, profiles[1].id);
  assert.match(target.messages.find((message) => message.role === "assistant")?.content ?? "", /BOT_HANDOFF_OK/);
  await assert.rejects(rpc("saios_agent_bot_handoff", { parentRunId: dispatched.childRunId, targetBotId: profiles[0].id, task }), /一跳/);
  if (!real) {
    assert.ok(capturedTask);
    assert.ok(!capturedTask.includes("SOURCE_PRIVATE_MARKER"));
    assert.ok(upstreamCalls >= 2);
    await startParent(); // A separate completed reply for exercising the form in the desktop window.
  }
  console.log(`${real ? model : "确定性模型"} PASS ${[...statuses].join(" → ")} · 目标回复、任务单次派发、限制一跳`);
  if (desktop) {
    await new Promise((resolve) => {
      child.once("exit", resolve);
      child.kill();
    });
    const app = fileURLToPath(new URL("../../../target/debug/yuncai-studio.exe", import.meta.url));
    const window = spawn(app, [], { env, stdio: ["ignore", "ignore", "inherit"] });
    console.log("已启动隔离数据下的云章开发窗口。");
    const code = await new Promise((resolve, reject) => {
      window.once("error", reject);
      window.once("exit", resolve);
    });
    assert.equal(code, 0, "云章开发窗口异常退出。");
  }
} finally {
  if (child?.exitCode === null) {
    await new Promise((resolve) => {
      child.once("exit", resolve);
      child.kill();
    });
  }
  upstream?.close();
  if (keep) console.log(`验收数据目录 ${root}`);
  else await rm(root, { recursive: true, force: true });
}
