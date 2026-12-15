// 本地语音桥（真实合成 + 真实识别，不花额度）：
// 用 Windows 自带的 SAPI 中文音色做 TTS、用系统中文识别引擎做 STT，外面套一层
// OpenAI 兼容壳，好让云章的 voice.rs 用**真实链路**去调（multipart / Bearer / 响应解析都是真的）。
//
// 口径（必须如实记）：
// * 这是**真实合成/识别**（内容真的来自回复文本、真的经过语音识别），但上游是**本机 SAPI**，
//   不是云端模型；离线和无 key 时用它验证链路，不等于验过云厂商。
// * 中文识别准确率一般（实测「用这张图做十五秒短片」→「用这张图措施5 s短片」），
//   它证明的是「能识别」，不是「识别得准」。
//
// 用法：
//   node scripts/local-speech-bridge.mjs                 # 端口 8790
//   node scripts/local-speech-bridge.mjs --port 8791
//   node scripts/local-speech-bridge.mjs --voice "Microsoft Huihui Desktop"
//   node scripts/local-speech-bridge.mjs --ffmpeg "C:\\...\\ffmpeg.exe"   # 转写前用它转 16k 单声道
//   node scripts/local-speech-bridge.mjs --selftest      # 起临时实例断言端点（退出码 0/1）
//
// 端点：
//   GET  /v1/models                → 两个 id（sapi-zh-tts / sapi-zh-stt）
//   POST /v1/audio/speech          → audio/wav（SAPI 合成；voice 字段可选）
//   POST /v1/audio/transcriptions  → {"text": "..."}（multipart: model + file）
//   GET  /healthz                  → {"ok":true}
import http from "node:http";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";

const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const PORT = Number(argValue("--port", "8790"));
const VOICE = argValue("--voice", "Microsoft Huihui Desktop");
const FFMPEG = argValue("--ffmpeg", "");

const runPowerShell = (script) =>
  new Promise((resolve, reject) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { timeout: 60_000, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) reject(new Error(`${error.message} ${String(stderr).slice(0, 200)}`));
        else resolve(String(stdout));
      },
    );
  });

const runFfmpeg = (input, output) =>
  new Promise((resolve, reject) => {
    if (!FFMPEG) {
      reject(new Error("没有指定 --ffmpeg：转写需要先把录音转成 16k 单声道 WAV"));
      return;
    }
    execFile(
      FFMPEG,
      ["-y", "-i", input, "-ac", "1", "-ar", "16000", "-f", "wav", output],
      { timeout: 60_000, windowsHide: true },
      (error, _stdout, stderr) => {
        if (error) reject(new Error(`${error.message} ${String(stderr).slice(-200)}`));
        else resolve();
      },
    );
  });

/** SAPI 合成到 wav：文本用 base64 传，绕开引号/换行。 */
async function synthesize(text, voice, wavPath) {
  const b64 = Buffer.from(text, "utf8").toString("base64");
  const escaped = wavPath.replace(/'/g, "''");
  const safeVoice = voice.replace(/'/g, "''");
  const script = [
    "Add-Type -AssemblyName System.Speech",
    "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer",
    `try { $s.SelectVoice('${safeVoice}') } catch { }`,
    `$s.SetOutputToWaveFile('${escaped}')`,
    `$text = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}'))`,
    "$s.Speak($text)",
    "$s.Dispose()",
    "Write-Output 'ok'",
  ].join("; ");
  await runPowerShell(script);
}

/** 系统中文识别引擎认一段 16k 单声道 wav，结果写 UTF-8 文本文件再读（避开控制台编码坑）。 */
async function recognize(wavPath, textPath) {
  const escapedWav = wavPath.replace(/'/g, "''");
  const escapedText = textPath.replace(/'/g, "''");
  const script = [
    "Add-Type -AssemblyName System.Speech",
    "$culture = New-Object System.Globalization.CultureInfo('zh-CN')",
    "$r = New-Object System.Speech.Recognition.SpeechRecognitionEngine($culture)",
    "$r.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))",
    `$r.SetInputToWaveFile('${escapedWav}')`,
    "$t = $r.Recognize()",
    "if ($t) { [System.IO.File]::WriteAllText('" + escapedText + "', $t.Text, (New-Object System.Text.UTF8Encoding($false))) }",
    "$r.Dispose()",
    "Write-Output 'ok'",
  ].join("; ");
  await runPowerShell(script);
  try {
    return (await readFile(textPath, "utf8")).trim();
  } catch {
    return "";
  }
}

/** 极简 multipart 解析（与 fake-upstream 同思路：name=model 与 name=file 的字节数）。 */
function parseMultipart(body, contentType) {
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType ?? "");
  if (!match) return null;
  const boundary = `--${(match[1] ?? match[2]).trim()}`;
  const text = body.toString("latin1");
  const parts = text.split(boundary).slice(1, -1);
  const fields = {};
  let fileBytes = null;
  let fileName = "";
  for (const part of parts) {
    const split = part.indexOf("\r\n\r\n");
    if (split < 0) continue;
    const head = part.slice(0, split);
    const value = part.slice(split + 4, part.length - 2);
    const nameMatch = /name="([^"]+)"/i.exec(head);
    const fileMatch = /filename="([^"]*)"/i.exec(head);
    if (!nameMatch) continue;
    if (fileMatch) {
      fileName = fileMatch[1];
      fileBytes = Buffer.from(value, "latin1");
    } else {
      fields[nameMatch[1]] = value.trim();
    }
  }
  return { fields, fileName, fileBytes };
}

const readBody = (request) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });

const json = (response, status, value) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
};

let count = 0;

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", `http://127.0.0.1:${PORT}`);
  const route = url.pathname.replace(/^\/v1/, "");
  count += 1;
  const workDir = await mkdtemp(path.join(tmpdir(), "yc-speech-"));
  try {
    if (request.method === "GET" && route === "/healthz") {
      json(response, 200, { ok: true, voice: VOICE, ffmpeg: Boolean(FFMPEG) });
      return;
    }
    if (request.method === "GET" && route === "/models") {
      json(response, 200, {
        data: [
          { id: "sapi-zh-tts", object: "model" },
          { id: "sapi-zh-stt", object: "model" },
        ],
      });
      return;
    }
    if (request.method === "POST" && route === "/audio/speech") {
      const body = JSON.parse((await readBody(request)).toString("utf8") || "{}");
      const text = String(body.input ?? "").trim();
      if (!text) {
        json(response, 400, { error: { message: "input 为空" } });
        return;
      }
      const wavPath = path.join(workDir, "tts.wav");
      const started = Date.now();
      await synthesize(text, String(body.voice ?? VOICE), wavPath);
      const wav = await readFile(wavPath);
      console.log(
        `[sapi] #${count} 合成 ${(Date.now() - started) / 1000}s 「${text.slice(0, 28)}${text.length > 28 ? "…" : ""}」→ ${wav.length}B`,
      );
      response.writeHead(200, { "content-type": "audio/wav", "content-length": wav.length });
      response.end(wav);
      return;
    }
    if (request.method === "POST" && route === "/audio/transcriptions") {
      const body = await readBody(request);
      const parsed = parseMultipart(body, request.headers["content-type"]);
      if (!parsed || !parsed.fileBytes) {
        json(response, 400, { error: { message: "multipart 里没有 file" } });
        return;
      }
      const rawPath = path.join(workDir, parsed.fileName || "clip.bin");
      await writeFile(rawPath, parsed.fileBytes);
      const wavPath = path.join(workDir, "clip.wav");
      await runFfmpeg(rawPath, wavPath);
      const wavSize = (await stat(wavPath)).size;
      const textPath = path.join(workDir, "result.txt");
      const text = await recognize(wavPath, textPath);
      console.log(
        `[sapi] #${count} 转写 model=${parsed.fields.model ?? "?"} ${parsed.fileBytes.length}B(${parsed.fileName || "?"}) → wav ${wavSize}B → 「${text}」`,
      );
      json(response, 200, { text });
      return;
    }
    json(response, 501, {
      error: { message: `本地语音桥不提供这个端点：${request.method} ${url.pathname}` },
    });
  } catch (error) {
    console.error(`[sapi] #${count} 失败：${String(error).slice(0, 300)}`);
    json(response, 500, { error: { message: String(error).slice(0, 300) } });
  } finally {
    setTimeout(() => {
      void rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }, 2_000);
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[sapi] 本地语音桥已起：http://127.0.0.1:${PORT}/v1（声音：${VOICE}）`);
  console.log("[sapi] 模型中心 → 语音模型：地址填上面的 /v1，模型/密钥随意");
  if (args.includes("--selftest")) void runSelftest();
});

// --selftest：起临时断言三端点（有 --ffmpeg 时额外做 TTS→STT 往返），PASS/FAIL + 退出码。
// 口径：往返只断言「形状」（200 + text 是字符串），**不断言识别准确率**——SAPI 对合成音的
// 识别准确率本来就一般（见文件头口径），准确率要靠人耳/真机复验。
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

  const models = await fetch(`${base}/models`);
  const modelIds = ((await models.json()).data ?? []).map((item) => item.id);
  expect(
    "models 200 且含 sapi-zh-tts/stt",
    models.status === 200 && modelIds.includes("sapi-zh-tts") && modelIds.includes("sapi-zh-stt"),
    modelIds.join(","),
  );

  const speak = await fetch(`${base}/audio/speech`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ input: "云章语音桥自检" }),
  });
  const wav = new Uint8Array(await speak.arrayBuffer());
  const riff = wav[0] === 0x52 && wav[1] === 0x49 && wav[2] === 0x46 && wav[3] === 0x46;
  expect(
    "speech 200 且 audio/wav 且 RIFF 头合法（真 SAPI 合成）",
    speak.status === 200 && speak.headers.get("content-type") === "audio/wav" && riff && wav.length > 44,
    `${wav.length}B`,
  );

  const form = new FormData();
  form.set("model", "sapi-zh-stt");
  form.set("file", new Blob([wav], { type: "audio/wav" }), "selftest.wav");
  const stt = await fetch(`${base}/audio/transcriptions`, { method: "POST", body: form });
  if (!FFMPEG) {
    expect(
      "无 --ffmpeg：转写如实 500（不假装能识别）",
      stt.status === 500,
      String(stt.status),
    );
  } else {
    const sttBody = await stt.json();
    expect(
      "转写（TTS→STT 往返）200 且返回 text 字符串（准确率不在自检范围）",
      stt.status === 200 && typeof sttBody.text === "string",
      `识别出「${String(sttBody.text).slice(0, 24)}」`,
    );
  }

  const failedCount = results.filter((item) => !item.ok).length;
  console.log(`[selftest] ${results.length - failedCount}/${results.length} 通过`);
  // 不调 server.close()：Windows 上 close+exit 的竞态会触发 libuv 断言；process.exit 即刻收尾。
  process.exit(failedCount === 0 ? 0 : 1);
}
