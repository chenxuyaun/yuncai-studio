/**
 * 蛙蛙功能验收专用假上游：确定性、可观测。
 *
 * 与 fake-chat-upstream.mjs 的区别：
 *   1. 识别「一键开篇」提示词（含 Quick Opening 标记），返回合法的全书方案 JSON；
 *   2. 提供 POST /__beacon —— 页面把关键 RPC 调用名 POST 进来落文件，
 *      供关窗保护这类「窗口关闭后无法再 evaluate」的场景事后取证。
 *
 * 用法：node scripts/wawa-fake-upstream.mjs --port 8787 --beacon-file .tmp/wawa-desktop/beacons.log
 */
import { appendFileSync, mkdirSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import process from "node:process";

const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const PORT = Number(argValue("--port", "8787"));
const BEACON_FILE = path.resolve(argValue("--beacon-file", ".tmp/wawa-desktop/beacons.log"));
mkdirSync(path.dirname(BEACON_FILE), { recursive: true });

/** 约 900 字开篇正文：确定性文本，满足 800-1200 字期望。 */
function openingText() {
  const sentence = "雨点砸在铁皮棚顶上，声音密得像有人在上面撒豆子。沈青把湿透的外套挂在门后，屋里没开灯，只有旧电视的雪花点把影子拉得很长。她数到第七次敲门声才动，门外站着一个不该出现在这条巷子里的人。";
  let text = "";
  while (text.length < 900) text += sentence;
  return text.slice(0, 920);
}

function proposalJson() {
  return JSON.stringify({
    title: "验收之书",
    genre: "都市幻想",
    summary: "雨夜巷口的第七次敲门声，把沈青拖进一场以旧城记忆为筹码的交易；她必须在遗忘与真相之间选一个代价。",
    worldRules: [
      { category: "规则", title: "记忆可典当", content: "旧城区的记忆可以被典当，典当者失去与之相关的全部情感。" },
      { category: "禁忌", title: "不可赎回两次", content: "同一段记忆只能赎回一次，第二次交易会引来「收账人」。" },
    ],
    characters: [
      {
        name: "沈青",
        role: "旧城修理铺老板",
        desire: "找回母亲失踪那晚的记忆",
        fear: "自己也是共谋",
        belief: "记忆比真相更值得保护",
        secret: "她典当过自己的童年",
        currentState: "欠着一次未赎回的典当",
        knowledgeBoundary: "不知道收账人就是巷口修表匠",
      },
    ],
    styleRules: ["冷峻克制的短句", "环境细节承担情绪"],
    chapters: [
      {
        title: "第 1 章 第七次敲门",
        pov: "沈青",
        outline: "雨夜来客以一段旧录像换她一次典当；她拒绝，来客留下母亲的字迹后消失；断章在她发现录像里的日期是明天。",
        sceneBeats: ["雨夜店铺对峙", "录像里的明日日期", "巷口修表匠的注视"],
        openingText: openingText(),
      },
    ],
  });
}

const FIXED_REPLY = "这是确定性验收样例回答（非真实模型输出）。";

function sseBody(content) {
  const chunk = (delta, finish = null) =>
    `data: ${JSON.stringify({
      id: "chatcmpl-wawa",
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta, finish_reason: finish }],
    })}\n\n`;
  return (
    chunk({ role: "assistant", content: "" }) +
    chunk({ content }) +
    chunk({}, "stop") +
    "data: [DONE]\n\n"
  );
}

function cors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
}

const server = http.createServer((req, res) => {
  cors(res);
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }
  if (req.method === "GET" && req.url.startsWith("/healthz")) {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  if (req.method === "POST" && req.url.startsWith("/__beacon")) {
    const parts = [];
    req.on("data", (c) => parts.push(c));
    req.on("end", () => {
      const body = Buffer.concat(parts).toString("utf8").slice(0, 2000);
      appendFileSync(BEACON_FILE, `${body.replace(/\r?\n/gu, " ")}\n`);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    return;
  }
  if (req.method === "POST" && req.url.includes("chat/completions")) {
    const parts = [];
    req.on("data", (c) => parts.push(c));
    req.on("end", () => {
      let body = {};
      try {
        body = JSON.parse(Buffer.concat(parts).toString("utf8"));
      } catch {
        /* 保持空对象 */
      }
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const corpus = messages.map((m) => String(m.content ?? "")).join("\n");
      const content = /Quick Opening|严格输出纯 JSON/iu.test(corpus) ? proposalJson() : FIXED_REPLY;
      appendFileSync(BEACON_FILE, `${JSON.stringify({ kind: "llm", quick: content === proposalJson(), at: Date.now() })}\n`);
      if (body.stream) {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
        res.end(sseBody(content));
      } else {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            id: "chatcmpl-wawa",
            object: "chat.completion",
            model: body.model ?? "fake-chat",
            choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
            usage: { prompt_tokens: 10, completion_tokens: 100, total_tokens: 110 },
          }),
        );
      }
    });
    return;
  }
  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: `unknown path ${req.method} ${req.url}` }));
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`wawa-fake-upstream on http://127.0.0.1:${PORT}  beacon=${BEACON_FILE}`);
});
