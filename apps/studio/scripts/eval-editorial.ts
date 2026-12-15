/**
 * 第 08 章《评测（Evals）》CLI 跑分器与 CI 回归闸门。
 * 通过 Vite SSR 模块加载器（零额外依赖且支持 .jpg 等静态资源）跑 12 题基准评测并存档对比。
 *
 * 用法：
 *   npm run eval:editorial -- --save-baseline --tag v1
 *   npm run eval:editorial:gate -- --tag v2
 *   npm run eval:editorial -- --live --tag live-deepseek
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import type {
  EditorialEvalCase,
  EvalComparisonReport,
  EvalRunSummary,
  LiveEvalGenerator,
} from "../src/redesign/evals/editorial-eval-suite";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_DIR = path.resolve(SCRIPT_DIR, "..");
const EVALS_DIR = path.join(STUDIO_DIR, "evals");
const HISTORY_DIR = path.join(EVALS_DIR, "history");
const BASELINE_PATH = path.join(EVALS_DIR, "baseline.json");

function readRpcCredentials(): { baseUrl: string; token: string } {
  const dataRoot =
    process.env.YZ_DATA_DIR?.trim() ||
    path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "云章");
  const tokenPath = path.join(dataRoot, "saios", ".rpc-token");
  const token = fs.existsSync(tokenPath) ? fs.readFileSync(tokenPath, "utf8").trim() : "";
  return {
    baseUrl: process.env.YC_RPC_URL?.trim() || "http://127.0.0.1:8796",
    token,
  };
}

function createLiveGenerator(
  buildFallbackAngles: (topic: string) => Array<{ tag: string; coverTitle: string }>,
): LiveEvalGenerator {
  const { baseUrl, token } = readRpcCredentials();
  if (!token) {
    throw new Error("未找到 saios/.rpc-token，请先启动 yuncai-studio 或 saios_server 后再跑 --live 评测。");
  }
  return async (evalCase: EditorialEvalCase) => {
    const angle = buildFallbackAngles(evalCase.topic)[0];
    const sys = [
      "你是顶刊级中文图文主编。严格输出 === PAGE 1 === 至 === POST === 分块格式（不要 JSON 和代码块）。",
      evalCase.expectedTrack === "tech-cheatsheet"
        ? "包含 PAGE 1 (cover)、PAGE 2 (tech-card，务必带 FLOW/PROS/CONS/RULE/PROMPT) 和 PAGE 3 (quote)。"
        : "包含 PAGE 1 (cover)、PAGE 2 (evidence 或 comparison/checklist) 和 PAGE 3 (quote)。",
      "严禁使用任何 AI 套话（的背后是 / 值得注意的是 / 情绪出口 / 建议收藏 / 令人深思），只用查证资料中真实数字。",
    ].join("\n");
    const user = [
      `主题：${evalCase.topic}`,
      `切入角：${angle.tag} — ${angle.coverTitle.replace(/\n/g, " ")}`,
      evalCase.factSummary ? `实时参考资料：\n${evalCase.factSummary}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");

    const t0 = Date.now();
    const res = await fetch(`${baseUrl}/api/saios/rpc/chat_complete_v2`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Yuncai-Token": token,
      },
      body: JSON.stringify({
        messages: [
          { role: "system", content: sys },
          { role: "user", content: user },
        ],
        providerId: null,
        model: null,
        tier: "strong",
        maxTokens: 1600,
        temperature: 0.35,
        imageDataUrls: null,
      }),
    });
    const latencyMs = Date.now() - t0;
    if (!res.ok) {
      throw new Error(`chat_complete_v2 HTTP ${res.status}`);
    }
    const body = (await res.json()) as {
      ok?: boolean;
      data?: { content?: string; model?: string; totalTokens?: number };
    };
    return {
      rawBlocks: String(body?.data?.content ?? ""),
      latencyMs,
      tokens: Number(body?.data?.totalTokens ?? 0),
      model: String(body?.data?.model ?? "live-model"),
    };
  };
}

function parseArgs(argv: string[]) {
  let saveBaseline = false;
  let enforceGate = false;
  let live = false;
  let tag = "";
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--save-baseline") saveBaseline = true;
    else if (arg === "--compare" || arg === "--gate") enforceGate = true;
    else if (arg === "--live") live = true;
    else if (arg.startsWith("--tag=")) tag = arg.slice(6).trim();
    else if (arg === "--tag" && argv[i + 1]) {
      tag = argv[i + 1].trim();
      i += 1;
    }
  }
  return { saveBaseline, enforceGate, live, tag };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const versionTag = args.tag || (args.live ? "live-run" : "v1");

  const vite = await createServer({
    root: STUDIO_DIR,
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "silent",
  });

  try {
    const plannerMod = (await vite.ssrLoadModule("/src/redesign/editorial-studio/editorial-planner.ts")) as {
      buildFallbackAngles: (topic: string) => Array<{ tag: string; coverTitle: string }>;
    };
    const suiteMod = (await vite.ssrLoadModule("/src/redesign/evals/editorial-eval-suite.ts")) as {
      EDITORIAL_EVAL_CASES: EditorialEvalCase[];
      runEditorialEvalSuite: (opts: {
        versionTag?: string;
        cases?: EditorialEvalCase[];
        liveGenerator?: LiveEvalGenerator;
      }) => Promise<EvalRunSummary>;
      compareEvalRuns: (b: EvalRunSummary, c: EvalRunSummary) => EvalComparisonReport;
      formatEvalReport: (run: EvalRunSummary, comp?: EvalComparisonReport) => string;
    };

    const run = await suiteMod.runEditorialEvalSuite({
      versionTag,
      cases: suiteMod.EDITORIAL_EVAL_CASES,
      liveGenerator: args.live ? createLiveGenerator(plannerMod.buildFallbackAngles) : undefined,
    });

    fs.mkdirSync(HISTORY_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const historyPath = path.join(HISTORY_DIR, `eval-${versionTag}-${stamp}.json`);
    fs.writeFileSync(historyPath, `${JSON.stringify(run, null, 2)}\n`, "utf8");

    let comparison: EvalComparisonReport | undefined;
    if (fs.existsSync(BASELINE_PATH) && !args.saveBaseline) {
      const baseline = JSON.parse(fs.readFileSync(BASELINE_PATH, "utf8")) as EvalRunSummary;
      comparison = suiteMod.compareEvalRuns(baseline, run);
    }

    console.log(suiteMod.formatEvalReport(run, comparison));
    console.log(`\n运行日志已存档: ${historyPath}`);

    if (args.saveBaseline) {
      fs.mkdirSync(EVALS_DIR, { recursive: true });
      fs.writeFileSync(BASELINE_PATH, `${JSON.stringify(run, null, 2)}\n`, "utf8");
      console.log(`已锁定为对比基线: ${BASELINE_PATH}`);
    }

    if (args.enforceGate && comparison?.verdict === "reject") {
      console.error("\n[回归闸门] 本次改动导致评测分数退化，已拦截。");
      process.exitCode = 1;
    }
  } finally {
    await vite.close();
  }
}

void main();
