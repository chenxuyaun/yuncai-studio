#!/usr/bin/env node
/**
 * 对话延迟测量：只看时间，不判断内容。
 *
 * 用法：
 *   node scripts/dialogue-latency.mjs --scenario short|long|query|draft|all --runs 2 \
 *     --model "loomy/DeepSeek-V4.1-Flash" --project wsp-... --work video-project:vp-... \
 *     --out ../../.tmp/latency-before.json [--stop-after-content-ms 1500]
 *
 * 时间点（全部相对 stream_start 发出时刻 t0）：
 *   ack          后端确认接收（stream_start 返回）
 *   understand   “正在理解意图与上下文”阶段事件
 *   generating   “正在生成回复”阶段事件（= 规划结束、准备请求上游）
 *   firstDelta   任意增量（含思考）
 *   firstContent 第一段正文增量
 *   done         结束事件
 * 上游首事件等待 = firstDelta - generating（无增量只看 done）。
 */
import fs from "node:fs";
import path from "node:path";

const RPC = process.env.YZ_RPC_BASE || "http://localhost:5173/api/saios/rpc";

function arg(name, fallback = "") {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const scenario = arg("scenario", "all");
const runs = Number(arg("runs", "1"));
const model = arg("model", "loomy/DeepSeek-V4.1-Flash");
const project = arg("project", "");
const work = arg("work", "");
const outFile = arg("out", "");
const stopAfterContentMs = Number(arg("stop-after-content-ms", "0"));

const PROMPTS = {
  short: "用三句话说明什么是景别。",
  long: "详细说明分镜里景别、运镜、声音、时长四个要素，写 500 字左右。",
  query: "这个项目里有哪些视频作品？它们现在的脚本里写了什么？",
  draft: "为当前视频项目创建一份分镜草稿，写一个雨夜追逐的 3 镜头方案。",
};

async function rpc(method, args = {}) {
  const res = await fetch(`${RPC}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`${method} 非 JSON：${text.slice(0, 200)}`);
  }
  if (!res.ok || json.error) {
    throw new Error(`${method} ${res.status}: ${JSON.stringify(json.error || json).slice(0, 200)}`);
  }
  return json.data;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function oneRun(kind, index) {
  const created = await rpc("saios_dialogue_create", {
    title: `延迟测量-${kind}-${index}`,
    model,
  });
  const threadId = created.createdId;
  if (project) {
    await rpc("saios_dialogue_bind_context", { threadId, projectId: project, workKey: work || null });
  }
  const started = Date.now();
  const res = await rpc("saios_dialogue_stream_start", {
    threadId,
    content: PROMPTS[kind],
    model,
    useKnowledge: false,
    projectId: project || null,
    workKey: work || null,
    idempotencyKey: `lat-${kind}-${index}-${started}`,
  });
  const tAck = Date.now() - started;
  const streamId = res.streamId;
  const marks = { ack: tAck };
  let since = 0;
  let content = "";
  let reasoning = "";
  let status = "running";
  let stopAt = 0;
  let stoppedLen = null;
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    const polled = await rpc("saios_dialogue_stream_poll", { streamId, sinceSeq: since });
    for (const ev of polled.events || []) {
      since = Math.max(since, Number(ev.seq));
      if (ev.stage && !marks.understand) marks.understand = Date.now() - started;
      if (ev.stage === "正在生成回复" && !marks.generating) marks.generating = Date.now() - started;
      if (ev.delta) {
        content += ev.delta;
        if (!marks.firstContent) marks.firstContent = Date.now() - started;
      }
      if (ev.reasoningDelta) {
        reasoning += ev.reasoningDelta;
        if (!marks.firstReasoning) marks.firstReasoning = Date.now() - started;
      }
      if ((ev.delta || ev.reasoningDelta) && !marks.firstDelta) marks.firstDelta = Date.now() - started;
      if (ev.eventType === "completed" || ev.eventType === "stopped" || ev.eventType === "error") {
        status = ev.eventType;
      }
    }
    if (
      stopAfterContentMs > 0 &&
      !stopAt &&
      marks.firstContent &&
      Date.now() - started > marks.firstContent + stopAfterContentMs
    ) {
      stopAt = Date.now() - started;
      stoppedLen = content.length;
      await rpc("saios_dialogue_stream_stop", { streamId });
    }
    if (polled.done) break;
    await sleep(80);
  }
  const doneMs = Date.now() - started;
  await sleep(300);
  const final = await rpc("saios_dialogue_stream_poll", { streamId, sinceSeq: since }).catch(() => null);
  const finalContentLen = content.length + (final?.events || []).reduce((n, e) => n + (e.delta ? e.delta.length : 0), 0);
  const threads = await rpc("saios_dialogue_list", {});
  const thread = (threads.threads || []).find((t) => t.id === threadId);
  const last = thread?.messages?.[thread.messages.length - 1];
  return {
    kind,
    run: index,
    threadId,
    ack: marks.ack,
    understand: marks.understand ?? null,
    generating: marks.generating ?? null,
    planMs: marks.generating != null ? marks.generating - marks.ack : null,
    firstDelta: marks.firstDelta ?? null,
    firstContent: marks.firstContent ?? null,
    firstReasoning: marks.firstReasoning ?? null,
    done: doneMs,
    contentChars: content.length,
    reasoningChars: reasoning.length,
    status,
    stopAt: stopAt || null,
    stoppedLen,
    finalContentLen,
    messageStatus: last?.deliveryStatus ?? null,
    messageLen: last?.content?.length ?? null,
  };
}

const kinds = scenario === "all" ? ["short", "long", "query", "draft"] : [scenario];
const rows = [];
for (const kind of kinds) {
  for (let i = 1; i <= runs; i += 1) {
    try {
      const row = await oneRun(kind, i);
      rows.push(row);
      console.log(JSON.stringify(row));
    } catch (error) {
      const failed = { kind, run: i, error: String(error.message || error) };
      rows.push(failed);
      console.error(JSON.stringify(failed));
    }
  }
}
if (outFile) {
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify({ model, project, work, stopAfterContentMs, rows }, null, 2), "utf8");
  console.log(`saved ${outFile}`);
}
