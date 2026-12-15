// 假语音上游（M2-1 前置）：本机起一个 OpenAI 兼容的语音服务，
// 让桌面端走【真实 Rust 链路】（voice.rs 的 multipart / Bearer / 响应解析全都是真的），
// 只是上游是假的——不耗任何额度，就能把「本地模拟通过」升级成「真实链路+假上游通过」。
//
// 用法：
//   node scripts/fake-upstream.mjs                 # 端口 8788，转写文本用默认那句主线
//   node scripts/fake-upstream.mjs --port 8789
//   node scripts/fake-upstream.mjs --text "用这张图做 30 秒短片，导出到桌面"
//   node scripts/fake-upstream.mjs --selftest      # 起临时实例自检三端点（退出码 0/1）
//   node scripts/fake-upstream.mjs --fail          # 转写/朗读一律 500（验收「服务不可用」降级路径）
//
// 模型中心配置（设置页 → 模型中心 → 语音 kind=speech）：
//   地址：http://127.0.0.1:8788/v1     （voice.rs 要求非回环 http 会被拒，本机正好）
//   模型：fake-whisper（随意，服务不校验）
//   密钥：fake-key（随意，服务不校验，只确认 Bearer 头存在）
//
// 端点：
//   POST /v1/audio/transcriptions   multipart(model+file) → {"text": "..."}   （voice.rs 只读 text 字段）
//   POST /v1/audio/speech           JSON(model/input/voice) → audio/wav 字节    （voice.rs 按 Content-Type 拿 mime）
//   GET  /healthz                   → {"ok":true}
//
// 全程不写文件、不联网外发；每条请求打一行日志（含提取到的 model / 文件大小 / 朗读文本）。
import http from "node:http";
import process from "node:process";

const args = process.argv.slice(2);
function argValue(name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}
/** --fail：模拟上游不稳（转写/朗读一律 500），验收「服务不可用」的诚实降级路径用。 */
const FAIL = args.includes("--fail");
/** --selftest：起临时服务自检三端点并打印 PASS/FAIL（退出码 0/1），一条命令可复跑。 */
const SELFTEST = args.includes("--selftest");
const PORT = Number(argValue("--port", FAIL ? "8799" : "8788"));
/** 转写固定返回这句——和用户照着念的话对上，后面的意图解析才有得跑。 */
const TRANSCRIPT = argValue(
  "--text",
  "用这张图做一组变体，挑三张合成 15 秒短片，加上标题，导出到桌面",
);

/** 最小合法 WAV：单声道 8kHz 16-bit PCM，0.5 秒低幅正弦（够播放器认，不吵人）。 */
function fakeWav() {
  const sampleRate = 8000;
  const seconds = 0.5;
  const count = Math.floor(sampleRate * seconds);
  const data = Buffer.alloc(count * 2);
  for (let i = 0; i < count; i += 1) {
    // 220Hz、幅度 2000（满幅 32767 的 ~6%），听得见但不刺耳。
    data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 220 * i) / sampleRate) * 2000), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // 单声道
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

/** 极简 multipart 解析：按 boundary 切块（latin1 保证二进制 1:1），取 name=model 的值与 name=file 的大小。 */
function parseMultipart(body, contentType) {
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType ?? "");
  if (!match) return null;
  const boundary = `--${(match[1] ?? match[2]).trim()}`;
  const text = body.toString("latin1");
  const parts = text.split(boundary).slice(1, -1);
  const fields = {};
  let fileSize = 0;
  let fileName = "";
  for (const part of parts) {
    const split = part.indexOf("\r\n\r\n");
    if (split < 0) continue;
    const head = part.slice(0, split);
    const value = part.slice(split + 4, part.length - 2); // 去掉结尾 \r\n
    const nameMatch = /name="([^"]+)"/i.exec(head);
    const fileMatch = /filename="([^"]*)"/i.exec(head);
    if (!nameMatch) continue;
    if (fileMatch) {
      fileName = fileMatch[1];
      fileSize = Buffer.byteLength(value, "latin1");
    } else {
      fields[nameMatch[1]] = value.trim();
    }
  }
  return { fields, fileName, fileSize };
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

let requestCount = 0;
const startedAt = Date.now();

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", `http://127.0.0.1:${PORT}`);
  const path = url.pathname.replace(/^\/v1/, "");
  requestCount += 1;
  try {
    if (request.method === "GET" && path === "/healthz") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: true, uptimeMs: Date.now() - startedAt }));
      return;
    }
    if (FAIL && request.method === "POST" && (path === "/audio/transcriptions" || path === "/audio/speech")) {
      console.log(`[fake] #${requestCount} --fail 模式：${path} 返回 500`);
      response.writeHead(500, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "假上游故意失败（--fail）" } }));
      return;
    }
    if (request.method === "POST" && path === "/audio/transcriptions") {
      const body = await readBody(request);
      const parsed = parseMultipart(body, request.headers["content-type"]);
      if (!parsed) {
        response.writeHead(400, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "multipart 缺 boundary" } }));
        return;
      }
      console.log(
        `[fake] #${requestCount} 转写 model=${parsed.fields.model ?? "?"} file=${parsed.fileName || "?"}(${parsed.fileSize}B) → "${TRANSCRIPT}"`,
      );
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ text: TRANSCRIPT }));
      return;
    }
    if (request.method === "POST" && path === "/audio/speech") {
      const body = await readBody(request);
      let payload = {};
      try {
        payload = JSON.parse(body.toString("utf8") || "{}");
      } catch {
        response.writeHead(400, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "body 不是 JSON" } }));
        return;
      }
      const spoken = String(payload.input ?? "").replace(/\s+/g, " ").slice(0, 60);
      console.log(
        `[fake] #${requestCount} 朗读 model=${payload.model ?? "?"} voice=${payload.voice ?? "?"} 文本="${spoken}${String(payload.input ?? "").length > 60 ? "…" : ""}" → WAV`,
      );
      const wav = fakeWav();
      response.writeHead(200, { "content-type": "audio/wav", "content-length": wav.length });
      response.end(wav);
      return;
    }
    response.writeHead(404, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: { message: `假服务没有这个端点：${request.method} ${url.pathname}` } }));
  } catch (error) {
    console.error(`[fake] 处理失败：${String(error)}`);
    if (!response.headersSent) {
      response.writeHead(500, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: String(error) } }));
    }
  }
});

// --selftest：起临时实例打三端点，PASS/FAIL + 退出码，任何人一条命令可复跑。
async function runSelftest() {
  const { address, port } = server.address();
  const base = `http://${address}:${port}/v1`;
  const results = [];
  const expect = (name, ok, detail = "") => {
    results.push({ name, ok, detail });
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  };
  const health = await fetch(`${base}/healthz`);
  expect("healthz 200 且 ok", health.status === 200 && (await health.json()).ok === true);

  const form = new FormData();
  form.set("model", "fake-whisper");
  form.set("file", new Blob([new Uint8Array([1, 2, 3, 4])], { type: "audio/webm" }), "clip.webm");
  const transcribe = await fetch(`${base}/audio/transcriptions`, { method: "POST", body: form });
  if (FAIL) {
    expect("--fail 模式：转写返回 500", transcribe.status === 500, String(transcribe.status));
  } else {
    const transcribeBody = await transcribe.json();
    expect(
      "转写 200 且 text 与 --text 一致",
      transcribe.status === 200 && transcribeBody.text === TRANSCRIPT,
      transcribeBody.text?.slice(0, 24),
    );
  }

  const speak = await fetch(`${base}/audio/speech`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "fake-tts", input: "自检", voice: "alloy" }),
  });
  if (FAIL) {
    expect("--fail 模式：朗读返回 500", speak.status === 500, String(speak.status));
  } else {
    const bytes = new Uint8Array(await speak.arrayBuffer());
    const riff = bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;
    expect(
      "朗读 200 且 audio/wav 且 RIFF 头合法",
      speak.status === 200 && speak.headers.get("content-type") === "audio/wav" && riff,
      `${bytes.length}B`,
    );
  }

  const missing = await fetch(`${base}/nope`, { method: "POST" });
  expect("未知端点 404", missing.status === 404);

  const failedCount = results.filter((item) => !item.ok).length;
  console.log(`[selftest] ${results.length - failedCount}/${results.length} 通过`);
  // 不调 server.close()：Windows 上 close+exit 的竞态会触发 libuv 断言；process.exit 即刻收尾。
  process.exit(failedCount === 0 ? 0 : 1);
}

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[fake] 假语音上游已起：http://127.0.0.1:${PORT}/v1（Ctrl+C 停）`);
  console.log(`[fake] 转写固定返回："${TRANSCRIPT}"`);
  if (FAIL) console.log("[fake] ⚠ --fail 模式：转写/朗读一律 500（验收降级路径用）");
  console.log(`[fake] 模型中心配置：地址 http://127.0.0.1:${PORT}/v1 · 模型/密钥随意填`);
  if (SELFTEST) void runSelftest();
});
