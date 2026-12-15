/**
 * harness 轨迹 → 画布节点（v1）。
 *
 * 把一条 harness run 导入画布：任务节点 + 每轮节点 + 链式连线。
 * 这样画布上的东西不是「画出来的示意图」，而是 harness 账本里真实跑过的轮次与证据。
 *
 * 只用 harness 已有的只读接口：
 *   GET /api/runs?label=&limit=  → 列表（labels/model/outcome）
 *   GET /api/run?dir=            → 详情（rounds/evidence/tokens/final_verdict）
 * 桌面版走进程内引擎（engine-api 分发），浏览器预览回落 CLI 的 HTTP。
 * 不调用模型，不需要配额。
 */
import { engineGet } from "./engine-api.service";
import { createNode, type CanvasEdge, type CanvasNode } from "./canvasTypes";

export type HarnessRunItem = {
  dir: string;
  run: string;
  goal: string;
  labels?: string[];
  model: string;
  provider: string;
  outcome: string;
  rounds: number;
  purpose: string;
};

export type HarnessEvidence = {
  acceptance_id?: string;
  ok?: boolean;
  exit?: number | null;
  seconds?: number;
};

export type HarnessRound = {
  n: number;
  verdict: string;
  seconds: number;
  tokens?: unknown;
  evidence?: HarnessEvidence[];
};

export type HarnessRunDetail = {
  run_id: string;
  outcome: string;
  role: string;
  final_verdict: string;
  tokens: { input?: number; output?: number; total?: number } | null;
  rounds: HarnessRound[];
};

async function getJson<T>(path: string): Promise<T> {
  const response = await engineGet(path);
  if (!response.ok) throw new Error(`harness ${path} → HTTP ${response.status}`);
  return response.json() as T;
}

export async function harnessRuns(limit = 40, label = ""): Promise<HarnessRunItem[]> {
  const suffix = label ? `&label=${encodeURIComponent(label)}` : "";
  const body = await getJson<{ runs: HarnessRunItem[] }>(`/api/runs?limit=${limit}${suffix}`);
  return body.runs ?? [];
}

export async function harnessRunDetail(dir: string): Promise<HarnessRunDetail> {
  return getJson<HarnessRunDetail>(`/api/run?dir=${encodeURIComponent(dir)}`);
}

/** 把 token 字段（可能是对象、数字、缺失）压成一个可读字符串。 */
function tokenText(tokens: unknown): string {
  if (!tokens) return "";
  if (typeof tokens === "number") return `${tokens} tok`;
  const t = tokens as { total?: number; input?: number; output?: number };
  if (typeof t.total === "number") return `${t.total} tok`;
  if (typeof t.input === "number" || typeof t.output === "number") {
    return `in ${t.input ?? 0} / out ${t.output ?? 0}`;
  }
  return "";
}

function evidenceText(evidence?: HarnessEvidence[]): string {
  if (!evidence || evidence.length === 0) return "（无验收证据）";
  return evidence
    .map((e) => `${e.ok ? "✓" : "✗"} ${e.acceptance_id ?? "?"}${e.exit !== undefined && e.exit !== null ? `(exit=${e.exit})` : ""}`)
    .join("  ");
}

/** 目标文本压成一行（去掉 markdown 标题符号）。 */
export function goalLine(goal: string, max = 48): string {
  const line =
    goal
      .split("\n")
      .map((s) => s.trim())
      .find((s) => s.length > 0) ?? "（无目标）";
  const clean = line.replace(/^#+\s*/, "");
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

/**
 * 生成节点与连线：任务节点在左，每轮节点纵向排列并串联。
 * origin 为世界坐标落点。
 */
export function runToNodes(
  run: HarnessRunItem,
  detail: HarnessRunDetail,
  origin: { x: number; y: number },
): { nodes: CanvasNode[]; edges: CanvasEdge[] } {
  const labels = Array.isArray(run.labels) ? run.labels : run.labels ? [run.labels] : [];
  const title = createNode("board", origin.x, origin.y, {
    title: goalLine(run.goal),
    content: [
      `run: ${run.run}`,
      `结论: ${detail.outcome || run.outcome}`,
      `判定: ${detail.final_verdict || "—"}`,
      `模型: ${run.model || "—"}${run.provider ? ` (${run.provider})` : ""}`,
      `轮次: ${detail.rounds?.length ?? run.rounds}`,
      `token: ${tokenText(detail.tokens) || "—"}`,
      labels.length ? `labels: ${labels.join(" ")}` : "",
    ]
      .filter(Boolean)
      .join("\n"),
    labels: labels.length ? labels : undefined,
    model: run.model || undefined,
  });

  const nodes: CanvasNode[] = [title];
  const edges: CanvasEdge[] = [];
  let prev = title.id;
  (detail.rounds ?? []).forEach((round, i) => {
    const ok = round.verdict === "pass";
    const node = createNode("text", origin.x + 360, origin.y + i * 172, {
      title: `第 ${round.n} 轮 · ${round.verdict || "?"}`,
      content: [
        `耗时: ${round.seconds ?? 0}s`,
        `token: ${tokenText(round.tokens) || "—"}`,
        evidenceText(round.evidence),
      ].join("\n"),
      labels: [`round:${round.n}`, ok ? "verdict:pass" : `verdict:${round.verdict || "?"}`],
    });
    nodes.push(node);
    edges.push({
      id: `edge-${prev}-${node.id}`,
      from: prev,
      to: node.id,
    });
    prev = node.id;
  });
  return { nodes, edges };
}

