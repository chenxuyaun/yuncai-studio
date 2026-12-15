/**
 * 创作台轮次的数据模型与持久化（v1）。
 *
 * 一轮 = 一次 submitJob 提交（一批 job）。这里只存**元数据**：提示词、参数、
 * 显式引用路径、job id、结果路径、错误 —— 绝不把图片内容或 base64 塞进 JSON。
 *
 * 落盘：`<dataDir>/studio/<board>.turns.json`（与画布文档同名，一画布一套轮次）。
 * 损坏处理：解析失败时把坏文件挪成 `.bak`，从空列表重建，并把消息报给 UI（不静默）。
 */
import { getAppInfo, readText, writeText } from "./api";
import { fileNameOf } from "./api";

/** 一轮里单个 job 的结果。 */
export type TurnJob = {
  jobId: string;
  /** 后端原文状态：排队中 / 运行中 / 完成 / 失败 / 已取消 */
  status: string;
  /** 结果资产绝对路径（完成才有） */
  path: string | null;
  message: string | null;
  /** 结果落到画布哪个节点（点对话卡片定位用） */
  nodeId: string | null;
};

/** 一张显式引用的图片。 */
export type ImageRef = {
  path: string;
  name: string;
};

/** 一轮创作：用户输入 + 这批任务的结果组。 */
export type StudioTurn = {
  id: string;
  /** 创建时间（毫秒），时间线排序用 */
  ts: number;
  prompt: string;
  ratio: string;
  /** 长边像素 */
  longEdge: number;
  count: number;
  /** 这一轮实际带的引用图（提交时已定死，之后改基准不影响历史轮） */
  source: ImageRef | null;
  jobs: TurnJob[];
  /** 整批是否已落定（全部完成/失败/取消）——以后端事实为准 */
  settled: boolean;
  /** 提交失败时的错误（没有 jobs 也会留下一轮，方便重试） */
  error: string | null;
  /**
   * 前端「停止跟踪」（超时上限到点）：与 settled 分离 ——
   * 任务在后端可能仍在运行，只是不再轮询；点「继续跟踪」按 job ID 重新对账。
   * 旧文档没有这个字段，parseDoc 补默认 false。
   */
  trackingStopped?: boolean;
  /** 本轮跟踪（重新）启动的时间；超时从它起算，缺省回落到 ts。 */
  trackedAt?: number;
};

/** 后端终态口径（与 Rust is_settled 一致）。 */
export const TERMINAL_STATUSES: readonly string[] = ["完成", "失败", "已取消"];

export function isTerminalStatus(status: string): boolean {
  return TERMINAL_STATUSES.includes(status);
}

/**
 * job 的 recorded 结果是否「不确定」：未落定，或旧版本误标的
 * 「中断 / 找不到」失败 —— 需要按 job ID 向后端账本对账后再下结论。
 */
export function jobIsUncertain(job: TurnJob): boolean {
  if (!isTerminalStatus(job.status)) return true;
  return /中断|找不到|查无/.test(job.message ?? "");
}

export type StudioDoc = {
  version: 1;
  board: string;
  turns: StudioTurn[];
  /** 固定基准图：新一轮默认引用它，直到用户解除/更换 */
  base: ImageRef | null;
};

/** 轮次保留上限：超出只丢最老的**已落定**轮（进行中的永不丢）。 */
export const TURNS_LIMIT = 200;

export function emptyDoc(board: string): StudioDoc {
  return { version: 1, board, turns: [], base: null };
}

export function refOf(path: string): ImageRef {
  return { path, name: fileNameOf(path) };
}

/** 轮次文件路径：`<dataDir>/studio/<board>.turns.json`。 */
export async function turnsPath(board: string): Promise<string> {
  const info = await getAppInfo();
  const root = info?.dataDir ?? "云章";
  const safe = board.replace(/[\\/:*?"<>|]/g, "_") || "默认";
  return `${root}\\studio\\${safe}.turns.json`;
}

function isTurn(value: unknown): value is StudioTurn {
  const turn = value as Partial<StudioTurn>;
  return (
    !!turn &&
    typeof turn.id === "string" &&
    typeof turn.prompt === "string" &&
    Array.isArray(turn.jobs) &&
    turn.jobs.every(
      (job) =>
        job &&
        typeof (job as TurnJob).jobId === "string" &&
        typeof (job as TurnJob).status === "string",
    )
  );
}

/** 宽松解析：结构不对返回 null；字段缺省补默认，不让坏数据炸页面。 */
export function parseDoc(text: string | null): StudioDoc | null {
  if (!text) return null;
  try {
    const raw = JSON.parse(text) as Partial<StudioDoc>;
    if (raw.version !== 1 || !Array.isArray(raw.turns)) return null;
    const turns = raw.turns.filter(isTurn).map((turn) => ({
      ...turn,
      ts: Number.isFinite(turn.ts) ? turn.ts : 0,
      ratio: typeof turn.ratio === "string" ? turn.ratio : "3:2",
      longEdge: Number.isFinite(turn.longEdge) ? turn.longEdge : 1024,
      count: Number.isFinite(turn.count) ? turn.count : 1,
      settled: turn.settled === true,
      error: typeof turn.error === "string" ? turn.error : null,
      // 新字段兼容旧文档：缺省补默认；已落定的轮次不可能处于「停止跟踪」
      trackingStopped: turn.settled === true ? false : turn.trackingStopped === true,
      trackedAt: Number.isFinite(turn.trackedAt) ? turn.trackedAt : undefined,
      source:
        turn.source && typeof turn.source.path === "string"
          ? { path: turn.source.path, name: turn.source.name ?? fileNameOf(turn.source.path) }
          : null,
      jobs: turn.jobs.map((job) => ({
        jobId: job.jobId,
        status: job.status,
        path: typeof job.path === "string" ? job.path : null,
        message: typeof job.message === "string" ? job.message : null,
        nodeId: typeof job.nodeId === "string" ? job.nodeId : null,
      })),
    }));
    const base =
      raw.base && typeof raw.base.path === "string"
        ? { path: raw.base.path, name: raw.base.name ?? fileNameOf(raw.base.path) }
        : null;
    return { version: 1, board: typeof raw.board === "string" ? raw.board : "默认", turns, base };
  } catch {
    return null;
  }
}

/** 读轮次；损坏时备份坏文件后重建（返回 fresh=true 让 UI 说明发生了什么）。 */
export async function loadDoc(
  board: string,
): Promise<{ doc: StudioDoc; fresh: boolean; note: string | null }> {
  const path = await turnsPath(board);
  const text = await readText(path);
  if (text === null) return { doc: emptyDoc(board), fresh: true, note: null };
  const parsed = parseDoc(text);
  if (parsed) return { doc: parsed, fresh: false, note: null };
  // 坏文件：留证据再重建，不静默覆盖
  try {
    await writeText(`${path}.bak`, text);
  } catch {
    /* 备份失败也继续重建，下面的 note 会说明 */
  }
  return {
    doc: emptyDoc(board),
    fresh: true,
    note: "轮次文件损坏，已备份为 .bak 并从空时间线重建（画布与历史库不受影响）。",
  };
}

/** 裁剪：超过上限时从最老的一端丢已落定的轮次。 */
export function trimTurns(turns: StudioTurn[]): StudioTurn[] {
  if (turns.length <= TURNS_LIMIT) return turns;
  const cut = turns.length - TURNS_LIMIT;
  const dropped = new Set<number>();
  for (let index = 0; index < turns.length && dropped.size < cut; index += 1) {
    if (turns[index].settled) dropped.add(index);
  }
  return turns.filter((_, index) => !dropped.has(index));
}

/**
 * 保存轮次。写失败会抛出 —— 调用方必须把「保存失败」显示给用户，
 * 不能只写控制台然后继续显示成功。
 */
export async function saveDoc(board: string, doc: StudioDoc): Promise<void> {
  const path = await turnsPath(board);
  const trimmed = trimTurns(doc.turns);
  await writeText(path, JSON.stringify({ ...doc, board, version: 1, turns: trimmed }, null, 2));
}

let nextTurnId = 0;
export function newTurnId(): string {
  nextTurnId += 1;
  return `turn-${Date.now().toString(36)}-${nextTurnId}`;
}
