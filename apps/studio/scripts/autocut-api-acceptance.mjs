/**
 * 云章 · 自动剪辑工作台（P0 切片 A–D）无界面隔离 HTTP API 全链路验收脚本
 *
 * 严格约束：
 * - 纯 HTTP JSON-RPC + 隔离临时目录（YZ_DATA_DIR），绝不触碰用户真实数据；
 * - 媒体素材由本机 FFmpeg 临时合成（含明确静音段与镜头切换），不依赖外部样本；
 * - 可选语音转写（STT）与 JEV 复核仅连接本脚本在 127.0.0.1 临时启动的确定性 Mock 上游，绝不调用真实付费服务；
 * - 不启动浏览器、不运行 Playwright/Puppeteer/CDP 或桌面键鼠控制。
 */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const WORKSPACE_ROOT = "d:/software/code/ideas/yuncai";
const SERVER_BIN = path.join(WORKSPACE_ROOT, "target", "debug", "saios_server.exe");

function pickFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

function generateSyntheticInterviewMp4(targetPath, middleColor = "red") {
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=c=blue:s=320x240:d=2:r=24",
      "-f",
      "lavfi",
      "-i",
      `color=c=${middleColor}:s=320x240:d=2:r=24`,
      "-f",
      "lavfi",
      "-i",
      "color=c=green:s=320x240:d=2:r=24",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=2",
      "-f",
      "lavfi",
      "-i",
      "anullsrc=r=44100:cl=stereo:d=2",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=660:duration=2",
      "-filter_complex",
      "[0:v][3:a][1:v][4:a][2:v][5:a]concat=n=3:v=1:a=1[v][a]",
      "-map",
      "[v]",
      "-map",
      "[a]",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      targetPath,
    ],
    { stdio: "inherit" },
  );
}

async function startDeterministicJevMock() {
  const port = await pickFreePort();
  const captured = [];
  let failNext = false;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const bodyStr = Buffer.concat(chunks).toString("utf8");
      const body = bodyStr ? JSON.parse(bodyStr) : {};
      captured.push({ url: req.url, auth: req.headers.authorization || "", body });
      if (failNext) {
        failNext = false;
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "simulated outage" } }));
        return;
      }
      const answers = {};
      for (const qid of Object.keys(body.questions || {})) {
        answers[qid] = {
          type: "choice",
          choice: "safe_cut",
          confidence: 0.94,
          probabilities: { safe_cut: 0.94, needs_review: 0.04, keep: 0.02 },
        };
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          model: body.model || "jev-1.14",
          elapsed: 42,
          usage: { tokens: 80 },
          answers,
        }),
      );
    });
  });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${port}/v1/systemone`,
    captured,
    setFailNext: (v) => {
      failNext = v;
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function startDeterministicSttMock() {
  const port = await pickFreePort();
  const captured = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const buf = Buffer.concat(chunks);
      captured.push({
        method: req.method,
        url: req.url,
        contentType: req.headers["content-type"] || "",
        bytes: buf.length,
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          text: "开场第一段语音 第二段补充说明",
          segments: [
            { start: 0.1, end: 1.9, text: "开场第一段语音", speaker: "主持人" },
            { start: 4.1, end: 5.9, text: "第二段补充说明", speaker: "嘉宾" },
          ],
        }),
      );
    });
  });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    captured,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function waitForHealth(baseUrl, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/api/saios/health`);
      if (res.ok) return await res.json();
    } catch {
      /* waiting */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("saios_server health timeout");
}

async function rpc(baseUrl, token, cmd, args = {}) {
  const res = await fetch(`${baseUrl}/api/saios/rpc/${cmd}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Yuncai-Token": token,
    },
    body: JSON.stringify(args),
  });
  const data = await res.json();
  if (!res.ok || data.ok === false) {
    throw new Error(`RPC ${cmd} failed (${res.status}): ${data.error || JSON.stringify(data)}`);
  }
  return data.data !== undefined ? data.data : data;
}

async function main() {
  assert.ok(fs.existsSync(SERVER_BIN), `Missing server binary: ${SERVER_BIN}`);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "yc-autocut-api-"));
  const sampleVideo = path.join(dataDir, "interview-sample.mp4");
  generateSyntheticInterviewMp4(sampleVideo, "red");

  const jevMock = await startDeterministicJevMock();
  const sttMock = await startDeterministicSttMock();
  const port = await pickFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;

  const child = spawn(SERVER_BIN, [], {
    cwd: WORKSPACE_ROOT,
    env: {
      ...process.env,
      YZ_DATA_DIR: dataDir,
      YC_SAIOS_PORT: String(port),
      YZ_FORCE_MOCK: "1",
      JEV_API_KEY: "test-jev-secret-never-logged",
      JEV_BASE_URL: jevMock.url,
      JEV_MODEL: "jev-1.14",
      JEV_ENABLED: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stderrBuf = "";
  child.stderr.on("data", (d) => {
    stderrBuf += d.toString("utf8");
  });

  let passed = 0;
  let speechProviderId = null;
  try {
    await waitForHealth(baseUrl);
    const token = fs.readFileSync(path.join(dataDir, "saios", ".rpc-token"), "utf8").trim();

    // 1. 能力探测（验证本地 FFmpeg 就绪与 JEV 显式版本边界）
    const caps = await rpc(baseUrl, token, "autocut_capabilities");
    assert.equal(caps.ffmpegAvailable, true);
    assert.equal(caps.ffprobeAvailable, true);
    assert.equal(caps.jevAcceptsRawMedia, false);
    assert.equal(caps.jevModel, "jev-1.14");
    assert.equal(caps.jevVersionPinned, true);
    passed++;
    console.log("✓ [1/10] autocut_capabilities");

    // 2. 素材预检（FR-02）
    const probe = await rpc(baseUrl, token, "autocut_probe_media", { path: sampleVideo });
    assert.equal(probe.hasVideo, true);
    assert.equal(probe.hasAudio, true);
    assert.equal(probe.width, 320);
    assert.equal(probe.height, 240);
    assert.ok(probe.durationSec > 5.5 && probe.durationSec < 6.5);
    assert.ok(probe.fingerprint.length >= 32);
    passed++;
    console.log("✓ [2/10] autocut_probe_media");

    // 3. 静音与镜头切点分析 + 指纹缓存命中 + 改写原文件后缓存失效（FR-02 / FR-03 / FR-04）
    const analyzeReq = {
      sourcePath: sampleVideo,
      noiseDb: -30,
      minSilenceSec: 0.5,
      targetGapSec: 0.0,
      padSec: 0.05,
      detectScenes: true,
      sceneThreshold: 0.3,
      forceRefresh: false,
    };
    const first = await rpc(baseUrl, token, "autocut_analyze", { request: analyzeReq });
    assert.equal(first.fromCache, false);
    assert.ok(first.silences.length >= 1, "expected silence detection");
    assert.ok(first.sceneCuts.length >= 1, "expected scene cut detection");
    assert.ok(first.removedDurationSec > 1.0);

    const second = await rpc(baseUrl, token, "autocut_analyze", { request: analyzeReq });
    assert.equal(second.fromCache, true);
    assert.equal(second.cacheKey, first.cacheKey);

    generateSyntheticInterviewMp4(sampleVideo, "yellow");
    const afterModify = await rpc(baseUrl, token, "autocut_analyze", { request: analyzeReq });
    assert.equal(afterModify.fromCache, false);
    assert.notEqual(afterModify.probe.fingerprint, first.probe.fingerprint);
    passed++;
    console.log("✓ [3/10] autocut_analyze + fingerprint cache & invalidation");

    // 4. JEV 结构化复核（FR-10：显式版本、不传原视频、异常时平滑降级）
    fs.writeFileSync(
      path.join(dataDir, "jev.json"),
      JSON.stringify({ enabled: true, base_url: jevMock.url, model: "jev-1.14" }),
    );
    const silSuggestions = afterModify.suggestions.filter(
      (s) => s.kind === "remove_silence" || s.kind === "shorten_pause",
    );
    const jevOk = await rpc(baseUrl, token, "autocut_jev_review", {
      request: {
        items: silSuggestions.map((s) => ({
          id: s.id,
          kind: s.kind,
          start: s.start,
          end: s.end,
          reason: s.reason,
          nearbyText: "测试台词上下文",
        })),
      },
    });
    assert.equal(jevOk.source, "jev");
    assert.equal(jevOk.requestedModel, "jev-1.14");
    assert.equal(jevOk.returnedModel, "jev-1.14");
    assert.equal(jevOk.decisions.length, silSuggestions.length);
    assert.equal(jevMock.captured.length, 1);
    const firstQ = Object.values(jevMock.captured[0].body.questions || {})[0];
    assert.equal(firstQ?.type, "choice");
    assert.ok(typeof firstQ?.instructions === "string" && firstQ.instructions.length > 10);
    assert.ok(firstQ?.criteria?.safe_cut && firstQ?.criteria?.needs_review && firstQ?.criteria?.keep);
    assert.ok(!JSON.stringify(jevMock.captured[0].body).includes("interview-sample.mp4"));

    jevMock.setFailNext(true);
    const jevDegraded = await rpc(baseUrl, token, "autocut_jev_review", {
      request: {
        items: [{ id: "sil-1", kind: "remove_silence", start: 2, end: 4, reason: "test", nearbyText: "" }],
      },
    });
    assert.equal(jevDegraded.source, "fallback");
    assert.ok(jevDegraded.degradedReason.includes("503"));
    passed++;
    console.log("✓ [4/10] autocut_jev_review + 503 fallback");

    // 5. 自动剪辑工程保存与重开往返（FR-01）
    const saveRes = await rpc(baseUrl, token, "saios_video_project_save", {
      project: {
        id: "",
        title: "访谈自动粗剪测试工程",
        ideaInput: sampleVideo,
        ratio: "16:9",
        kind: "autocut",
        autocutState: {
          title: "访谈自动粗剪测试工程",
          sourcePath: sampleVideo,
          segments: afterModify.initialSegments,
          suggestions: afterModify.suggestions,
        },
        clips: [{ assetPath: sampleVideo, prompt: "访谈自动粗剪测试工程" }],
        shots: [],
      },
    });
    const savedAuto = (saveRes.projects || []).find((p) => p.kind === "autocut");
    assert.ok(savedAuto, "saved autocut project must be returned");
    const listRes = await rpc(baseUrl, token, "saios_video_project_list");
    const reopened = (listRes.projects || []).find((p) => p.id === savedAuto.id);
    assert.ok(reopened && reopened.kind === "autocut");
    assert.equal(reopened.autocutState.segments.length, afterModify.initialSegments.length);
    passed++;
    console.log("✓ [5/10] autocut project save & reopen roundtrip");

    // 6. 非破坏性片段导出 + 外挂 .srt + ffprobe 导出后核验（FR-08）
    const rendered = await rpc(baseUrl, token, "autocut_render", {
      request: {
        sourcePath: sampleVideo,
        segments: afterModify.initialSegments,
        subtitles: [{ start: 0.1, end: 1.5, text: "自动剪辑测试字幕" }],
        subtitleMode: "sidecar",
        ratio: "source",
        fps: 24,
        outputName: "api_acceptance_cut",
      },
    });
    assert.equal(rendered.verified, true);
    assert.ok(fs.existsSync(rendered.outputPath));
    assert.ok(rendered.subtitlePath && fs.existsSync(rendered.subtitlePath));
    assert.ok(rendered.actualDurationSec < afterModify.probe.durationSec - 1.0);
    passed++;
    console.log("✓ [6/10] autocut_render + sidecar SRT + ffprobe verification");

    // 7. 可选语音转写：先验未配置诚实报错，再接本地确定性 Mock STT 验证抽音轨 + 分段时间码
    let sttErr = "";
    try {
      await rpc(baseUrl, token, "autocut_transcribe", { sourcePath: sampleVideo });
    } catch (e) {
      sttErr = e.message;
    }
    assert.ok(sttErr.includes("语音服务"), `expected honest STT unconfigured error, got: ${sttErr}`);

    speechProviderId = `autocut-stt-${process.pid}-${Date.now()}`;
    await rpc(baseUrl, token, "save_model_provider", {
      id: speechProviderId,
      name: "确定性测试语音服务",
      baseUrl: sttMock.baseUrl,
      model: "whisper-mock-v1",
      provider: "acceptance",
      kind: "speech",
      key: "sk-deterministic-stt-test",
      makeDefault: false,
    });
    const sttRes = await rpc(baseUrl, token, "autocut_transcribe", { sourcePath: sampleVideo });
    assert.equal(sttRes.estimatedTiming, false);
    assert.equal(sttRes.cues.length, 2);
    assert.equal(sttRes.cues[0].text, "开场第一段语音");
    assert.equal(sttRes.cues[0].speaker, "主持人");
    assert.equal(sttRes.cues[1].speaker, "嘉宾");
    assert.equal(sttMock.captured.length, 1);
    assert.ok(sttMock.captured[0].bytes > 1000, "extracted MP3 audio must be sent to STT");
    passed++;
    console.log("✓ [7/10] autocut_transcribe (unconfigured boundary + deterministic STT segments & speakers)");

    // 8. P1 多画幅一键批量派生（16:9 + 9:16 + 1:1，逐项 ffprobe 校验）
    const batchRes = await rpc(baseUrl, token, "autocut_batch_render", {
      request: {
        sourcePath: sampleVideo,
        segments: afterModify.initialSegments,
        subtitles: sttRes.cues,
        subtitleMode: "sidecar",
        ratios: ["16:9", "9:16", "1:1"],
        fps: 24,
        outputName: "api_batch_demo",
      },
    });
    assert.equal(batchRes.succeeded, 3);
    assert.equal(batchRes.failed, 0);
    assert.equal(batchRes.items[0].result.width, 1920);
    assert.equal(batchRes.items[0].result.height, 1080);
    assert.equal(batchRes.items[1].result.width, 1080);
    assert.equal(batchRes.items[1].result.height, 1920);
    assert.equal(batchRes.items[2].result.width, 1080);
    assert.equal(batchRes.items[2].result.height, 1080);
    passed++;
    console.log("✓ [8/10] autocut_batch_render (16:9 + 9:16 + 1:1 ffprobe verified)");

    // 9. P2 OpenTimelineIO (.otio) & Premiere Pro XMEML v5 (.xml) 导出校验
    const otioRes = await rpc(baseUrl, token, "autocut_export_timeline", {
      request: {
        sourcePath: sampleVideo,
        title: "访谈粗剪工程",
        format: "otio",
        segments: afterModify.initialSegments,
        sceneCuts: afterModify.sceneCuts,
        subtitles: sttRes.cues,
        fps: 24,
      },
    });
    assert.ok(fs.existsSync(otioRes.path));
    const otioJson = JSON.parse(fs.readFileSync(otioRes.path, "utf8"));
    assert.equal(otioJson.OTIO_SCHEMA, "Timeline.1");
    assert.equal(otioJson.tracks.children[0].kind, "Video");

    const xmlRes = await rpc(baseUrl, token, "autocut_export_timeline", {
      request: {
        sourcePath: sampleVideo,
        title: "访谈 & 粗剪",
        format: "premiere_xml",
        segments: afterModify.initialSegments,
        sceneCuts: afterModify.sceneCuts,
        subtitles: sttRes.cues,
        fps: 24,
      },
    });
    assert.ok(fs.existsSync(xmlRes.path));
    const xmlStr = fs.readFileSync(xmlRes.path, "utf8");
    assert.ok(xmlStr.includes('<xmeml version="5">'));
    assert.ok(xmlStr.includes("<name>访谈 &amp; 粗剪</name>"));
    passed++;
    console.log("✓ [9/10] autocut_export_timeline (OpenTimelineIO .otio + Premiere XMEML v5 .xml)");

    // 8. L1 对话中枢自然语言触发自动剪辑 → 审批放行 → 生成可重开 kind:"autocut" 作品卡片
    const projRes = await rpc(baseUrl, token, "saios_projects_create", { name: "自动剪辑对话验收项目" });
    const projectId = projRes.createdId || projRes.projects?.[0]?.projectId;
    assert.ok(projectId, "project must be created");

    const srcVidSave = await rpc(baseUrl, token, "saios_video_project_save", {
      project: {
        id: "",
        title: "访谈原片工程",
        ideaInput: "原片",
        ratio: "16:9",
        renderedVideoPath: sampleVideo,
        clips: [],
        shots: [],
      },
    });
    const srcVid = (srcVidSave.projects || []).find((p) => p.title === "访谈原片工程");
    assert.ok(srcVid);
    const srcWorkKey = `video-project:${srcVid.id}`;
    await rpc(baseUrl, token, "project_work_link_set", {
      workKey: srcWorkKey,
      projectId,
      medium: "video-project",
    });

    const dlgCreate = await rpc(baseUrl, token, "saios_dialogue_create", { title: "自动剪辑验收会话" });
    const threadId = dlgCreate.createdId;
    await rpc(baseUrl, token, "saios_dialogue_bind_context", {
      threadId,
      projectId,
      workKey: srcWorkKey,
    });
    const agentRes = await rpc(baseUrl, token, "saios_dialogue_agent_send", {
      threadId,
      content: "请帮我把这段视频自动剪辑去静音",
      projectId,
      workKey: srcWorkKey,
    });
    const threadObj = (agentRes.threads || []).find((t) => t.id === threadId);
    const approvalMsg = [...(threadObj?.messages || [])]
      .reverse()
      .find((m) => m.pendingApproval?.toolName === "create_autocut_project");
    const ticket = approvalMsg?.pendingApproval;
    assert.ok(
      ticket && ticket.toolName === "create_autocut_project",
      `dialogue agent must propose create_autocut_project approval ticket, got: ${JSON.stringify(threadObj?.messages?.slice(-2))}`,
    );

    const approved = await rpc(baseUrl, token, "saios_dialogue_resolve_approval", {
      ticketId: ticket.ticketId,
      approved: true,
    });
    const finalThread = (approved.threads || []).find((t) => t.id === threadId);
    const artifactMsg = [...(finalThread?.messages || [])]
      .reverse()
      .find((m) => (m.artifacts || []).some((a) => a.medium === "video-project" && a.id !== srcVid.id));
    assert.ok(
      artifactMsg,
      `approved create_autocut_project must emit new video-project artifact, got: ${JSON.stringify(finalThread?.messages?.slice(-2))}`,
    );
    const newArt = artifactMsg.artifacts.find((a) => a.medium === "video-project" && a.id !== srcVid.id);
    assert.equal(newArt.reopenable, true);

    const allVids = await rpc(baseUrl, token, "saios_video_project_list");
    const createdAuto = (allVids.projects || []).find((p) => p.id === newArt.id);
    assert.ok(createdAuto && createdAuto.kind === "autocut");
    assert.ok(createdAuto.autocutState.segments.length >= 1);
    passed++;
    console.log("✓ [10/10] L1 dialogue_agent create_autocut_project approval & reopenable artifact");

    console.log(`\nALL AUTOCUT API ACCEPTANCE CHECKS PASSED (${passed}/10)`);
  } catch (err) {
    console.error("ACCEPTANCE FAILED:", err);
    if (stderrBuf) console.error("saios_server stderr:\n", stderrBuf);
    process.exitCode = 1;
  } finally {
    if (speechProviderId) {
      try {
        const token = fs.readFileSync(path.join(dataDir, "saios", ".rpc-token"), "utf8").trim();
        await rpc(baseUrl, token, "delete_model_provider", { id: speechProviderId });
      } catch {
        /* ignore cleanup */
      }
    }
    child.kill();
    await jevMock.close();
    await sttMock.close();
    try {
      fs.rmSync(dataDir, { recursive: true, force: true });
    } catch {
      /* ignore cleanup lock on Windows */
    }
  }
}

void main();
