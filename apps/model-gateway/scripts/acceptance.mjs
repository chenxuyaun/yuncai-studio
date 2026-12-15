/**
 * 模型网关无界面验收：真实二进制 + 确定性假上游。
 * 覆盖：配置 CRUD / 令牌 / models / chat 非流式与流式 / embeddings / responses 非流式与流式 /
 *      知识库重建与检索 / x-reference 注入与引用头。
 *
 * 用法：node apps/model-gateway/scripts/acceptance.mjs
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../..");
const EXE = path.join(repoRoot, "target", "debug", process.platform === "win32" ? "yuncai-model-gateway.exe" : "yuncai-model-gateway");
const DATA = path.join(repoRoot, ".tmp", "gateway-acceptance");
const UPSTREAM_PORT = 8798;
const GATEWAY_PORT = 8801; // 独立端口，避免打到用户正在跑的 8799 实例

const results = [];
const record = (id, ok, detail = "") => {
  results.push({ id, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${id}${detail ? `  — ${detail}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const children = [];
let lastChatRequest = null;
let lastEmbeddingRequest = null;

function startUpstream() {
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
      if (req.method === "GET" && req.url.includes("/models")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ object: "list", data: [{ id: "fake-chat" }, { id: "fake-embed" }] }));
        return;
      }
      if (req.url.includes("/embeddings")) {
        lastEmbeddingRequest = { auth: req.headers.authorization, body };
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ object: "list", data: [{ object: "embedding", index: 0, embedding: [0.1, 0.2] }], model: body.model }));
        return;
      }
      if (req.url.includes("/chat/completions")) {
        lastChatRequest = { auth: req.headers.authorization, body };
        const userText = (body.messages || []).filter((m) => m.role === "user").pop()?.content ?? "";
        const systemText = (body.messages || []).filter((m) => m.role === "system").map((m) => m.content).join("\n");
        const text = `假上游回复：${String(userText).slice(0, 40)}`;
        if (body.stream) {
          res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
          const pieces = [text.slice(0, 6), text.slice(6)];
          for (const piece of pieces) {
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`);
          }
          res.write("data: [DONE]\n\n");
          res.end();
        } else {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              id: "chatcmpl-fake",
              object: "chat.completion",
              model: body.model,
              choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
              usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12 },
              _systemHadReference: systemText.includes("参考材料"),
            }),
          );
        }
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });
  return new Promise((resolve) => server.listen(UPSTREAM_PORT, "127.0.0.1", () => resolve(server)));
}

async function waitHttp(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      if (r.ok) return true;
    } catch {
      /* retry */
    }
    await sleep(300);
  }
  return false;
}

let state = null;
async function admin(pathname, body) {
  const resp = await fetch(`http://127.0.0.1:${GATEWAY_PORT}${pathname}`, body === undefined ? {} : {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data?.error?.message || `HTTP ${resp.status}`);
  return data;
}

try {
  rmSync(DATA, { recursive: true, force: true });
  mkdirSync(path.join(DATA, "kb"), { recursive: true });
  // 1) 假上游与网关
  const upstream = await startUpstream();
  if (!existsSync(EXE)) throw new Error(`先构建：cargo build -p yuncai-model-gateway（缺 ${EXE}）`);
  const gateway = spawn(EXE, [], {
    env: { ...process.env, YZ_GATEWAY_DATA: DATA, YC_GATEWAY_PORT: String(GATEWAY_PORT) },
    stdio: "ignore",
  });
  children.push(gateway);
  if (!(await waitHttp(`http://127.0.0.1:${GATEWAY_PORT}/api/state`, 20000))) throw new Error("网关未就绪（检查端口是否被占用）");

  state = await admin("/api/state");
  const token = state.gateway.token;
  const auth = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  record("G0 网关启动并生成/读取令牌", Boolean(token) && token.length > 20);

  // 2) 未授权拒绝
  const unauthorized = await fetch(`http://127.0.0.1:${GATEWAY_PORT}/v1/models`);
  record("G1 无令牌访问 /v1/models 被拒（401）", unauthorized.status === 401, `status=${unauthorized.status}`);

  // 3) 配置两个服务（chat + embedding）
  const chatSave = await admin("/api/providers/save", {
    name: "假上游", baseUrl: `http://127.0.0.1:${UPSTREAM_PORT}/v1`, model: "fake-chat",
    kind: "chat", key: "test-key", makeDefault: true,
  });
  const embedSave = await admin("/api/providers/save", {
    name: "假向量", baseUrl: `http://127.0.0.1:${UPSTREAM_PORT}/v1`, model: "fake-embed",
    kind: "embedding", key: "test-key", makeDefault: true,
  });
  state = await admin("/api/state");
  const ours = state.providers.filter((p) => p.id === chatSave.id || p.id === embedSave.id);
  const hasKeys = ours.length === 2 && ours.every((p) => p.hasKey);
  record("G2 服务保存并可读（含 hasKey，不回传密钥）", Boolean(chatSave.id && embedSave.id) && hasKeys && !JSON.stringify(state).includes("test-key"));

  // 4) /v1/models
  const models = await (await fetch(`http://127.0.0.1:${GATEWAY_PORT}/v1/models`, { headers: auth })).json();
  const modelIds = (models.data || []).map((m) => m.id);
  record("G3 /v1/models 列出 chat 与 embedding",
    modelIds.includes("fake-chat") && modelIds.includes("fake-embed"),
    `含 ${modelIds.length} 个模型（首次运行会同时导入云章已有服务）`);

  // 5) 非流式 chat
  const chatResp = await fetch(`http://127.0.0.1:${GATEWAY_PORT}/v1/chat/completions`, {
    method: "POST", headers: auth,
    body: JSON.stringify({ model: "fake-chat", messages: [{ role: "user", content: "写个开头" }] }),
  });
  const chatJson = await chatResp.json();
  const chatText = chatJson?.choices?.[0]?.message?.content ?? "";
  record("G4 非流式 chat 转发（Bearer 与模型正确）",
    chatResp.ok && chatText.includes("假上游回复") && lastChatRequest?.auth === "Bearer test-key" && lastChatRequest?.body?.model === "fake-chat",
    chatText);

  // 6) 流式 chat
  const streamResp = await fetch(`http://127.0.0.1:${GATEWAY_PORT}/v1/chat/completions`, {
    method: "POST", headers: auth,
    body: JSON.stringify({ model: "fake-chat", stream: true, messages: [{ role: "user", content: "继续" }] }),
  });
  const streamText = await streamResp.text();
  const deltaText = streamText
    .split("\n")
    .filter((line) => line.startsWith("data:") && !line.includes("[DONE]"))
    .map((line) => {
      try {
        return JSON.parse(line.slice(5)).choices?.[0]?.delta?.content ?? "";
      } catch {
        return "";
      }
    })
    .join("");
  record("G5 流式 chat 透传（SSE 增量 + [DONE]）", streamResp.ok && deltaText.includes("假上游回复") && streamText.includes("[DONE]"), `delta=${deltaText.slice(0, 30)}`);

  // 7) embeddings
  const embedResp = await fetch(`http://127.0.0.1:${GATEWAY_PORT}/v1/embeddings`, {
    method: "POST", headers: auth,
    body: JSON.stringify({ model: "fake-embed", input: "雨天书店" }),
  });
  const embedJson = await embedResp.json();
  record("G6 embeddings 透传", embedResp.ok && Array.isArray(embedJson.data) && lastEmbeddingRequest?.body?.model === "fake-embed");

  // 8) responses 非流式
  const respNonStream = await fetch(`http://127.0.0.1:${GATEWAY_PORT}/v1/responses`, {
    method: "POST", headers: auth,
    body: JSON.stringify({ model: "fake-chat", input: "写个雨夜开场", instructions: "你是写作助手" }),
  });
  const respJson = await respNonStream.json();
  record("G7 /v1/responses 非流式（形状转换）",
    respNonStream.ok && respJson.object === "response" && String(respJson.output_text || "").includes("假上游回复"));

  // 9) responses 流式
  const respStream = await fetch(`http://127.0.0.1:${GATEWAY_PORT}/v1/responses`, {
    method: "POST", headers: auth,
    body: JSON.stringify({ model: "fake-chat", input: "继续", stream: true }),
  });
  const respSse = await respStream.text();
  record("G8 /v1/responses 流式事件",
    respStream.ok && respSse.includes("response.created") && respSse.includes("response.output_text.delta") && respSse.includes("response.completed"));

  // 10) 知识库：临时语料 + 方法论目录
  writeFileSync(
    path.join(DATA, "kb", "corpus.jsonl"),
    [
      JSON.stringify({ title: "雨夜书店", text: "雨点砸在铁皮棚顶上，旧书店的招牌在风里吱呀作响。沈青把湿透的外套挂在门后，听见第七次敲门声。".repeat(8) }),
      JSON.stringify({ title: "机甲废墟", text: "机甲驾驶员在废墟中醒来，反应堆的蓝光映着断裂的街道。".repeat(8) }),
    ].join("\n") + "\n",
  );
  const docsDir = path.join(DATA, "method-docs");
  mkdirSync(docsDir, { recursive: true });
  writeFileSync(path.join(docsDir, "开篇.md"), "# 开篇写法\n第一章要在前三百字内抛出危机，用具体动作代替心理描写。".repeat(6));
  await admin("/api/kb/save", { docDirs: [docsDir], corpusJsonl: "", includeWorks: false });
  const rebuild = await admin("/api/kb/rebuild", {});
  record("G9 知识库重建（三源可裁剪，块数 > 0）", rebuild.ok && rebuild.chunks > 0, `chunks=${rebuild.chunks} ${JSON.stringify(rebuild.sourceCounts)}`);

  const search = await admin("/api/kb/search", { query: "雨夜书店 敲门", k: 3 });
  record("G10 BM25 检索命中语料", search.items.length > 0 && search.items[0].title.includes("雨夜书店"), search.items[0]?.title ?? "无命中");

  // 11) 引用注入：x-reference: on 时上游 system 应含参考材料，响应头带引用清单
  const refResp = await fetch(`http://127.0.0.1:${GATEWAY_PORT}/v1/chat/completions`, {
    method: "POST",
    headers: { ...auth, "x-reference": "on" },
    body: JSON.stringify({ model: "fake-chat", messages: [{ role: "user", content: "续写雨夜书店的第七次敲门" }] }),
  });
  const refHeader = refResp.headers.get("x-references-b64");
  const systemInjected = lastChatRequest?.body?.messages?.some((m) => m.role === "system" && String(m.content).includes("参考材料"));
  let refCount = 0;
  if (refHeader) {
    try {
      refCount = JSON.parse(Buffer.from(refHeader.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")).length;
    } catch {
      refCount = -1;
    }
  }
  record("G11 x-reference 注入 + 引用头", refResp.ok && systemInjected && refCount > 0, `refs=${refCount}`);

  // 12) 清理配置（同时清掉测试凭据）
  await admin("/api/providers/delete", { id: chatSave.id });
  await admin("/api/providers/delete", { id: embedSave.id });
  state = await admin("/api/state");
  record("G12 删除服务并清理凭据", !state.providers.some((p) => p.id === chatSave.id || p.id === embedSave.id));

  gateway.kill();
  upstream.close();
} catch (e) {
  console.error("验收中断:", String(e?.message ?? e));
} finally {
  // 只清理自己拉起的子进程（按 PID），绝不用 /IM 杀用户正在跑的真实实例。
  for (const child of children) {
    try {
      execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      /* 已退出 */
    }
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n════ 模型网关验收汇总 ════\n通过 ${results.filter((r) => r.ok).length}/${results.length}，失败 ${failed.length}`);
  process.exit(failed.length ? 1 : 0);
}
