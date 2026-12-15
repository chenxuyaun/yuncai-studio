/**
 * 旧数据 → 工作区项目的一次性迁移（R4，方案 §6「旧数据迁移」）。
 *
 * 策略：**复制派生，不动旧文件**。
 * - 旧创作台的轮次在 `<dataDir>/studio/<board>.turns.json`（studioTurns v1）；
 * - 每个有轮次的画布映射为一个 legacy 工作区项目（projectId = `wsp-legacy-<归一画布名>`）；
 * - 轮次转成 Revision（intent 从 turn 元数据重建），落盘到 workspace 自己的文件；
 * - `projects.json` 里补一条 manifest（名字 = 画布名，带 legacy 标记）；
 * - 升级前备份 manifest；整个迁移幂等：重复执行按已导入计数补增量。
 *
 * 回退语义（方案 §6.5）：旧文件一个字节不改 —— 删掉 `<dataDir>/workspace/` 与
 * localStorage 里的迁移标记，旧版应用照常用；新版独有数据不承诺可被旧版编辑。
 */
import { listBoards, readText, writeText } from "../api";
import { loadDoc, type StudioTurn } from "../studioTurns";
import {
  listProjects,
  projectsIndexPath,
  type ProjectManifest,
} from "./project.model";
import {
  loadRevisions,
  saveRevisions,
  newRevisionId,
  type WorkspaceRevision,
} from "./revision.model";
import type { GenerationIntent } from "./intent.model";

/** legacy manifest 的扩展字段（合入 ProjectManifest 的可选位）。 */
export type LegacyMarker = {
  /** 由旧创作台画布迁移而来 */
  legacy: true;
  /** 来源画布名（改名不影响映射；重复迁移靠它去重） */
  legacySource: string;
  /** 上次迁移时已导入的轮次数（增量对账值） */
  legacyTurns: number;
};

/** legacy 项目的固定 id 前缀；归一化画布名跟在后面。 */
const LEGACY_PREFIX = "wsp-legacy-";

export type MigrationResult = {
  /** 扫到的画布数 */
  boards: number;
  /** 有轮次、被迁移（含增量补齐）的画布数 */
  imported: number;
  /** 本次新导入的轮次数（不含之前已迁移的） */
  turns: number;
  /** 跳过的（无轮次文件） */
  skipped: number;
  /** 每块画布一条摘要，供 UI 汇报 */
  notes: string[];
};

const EMPTY_RESULT: MigrationResult = { boards: 0, imported: 0, turns: 0, skipped: 0, notes: [] };

/** manifest 上的 legacy 标记读取（宽松：非 legacy 返回 null）。 */
function legacyMarkerOf(manifest: ProjectManifest): LegacyMarker | null {
  const value = manifest as ProjectManifest & Partial<LegacyMarker>;
  return value.legacy === true && typeof value.legacySource === "string"
    ? { legacy: true, legacySource: value.legacySource, legacyTurns: value.legacyTurns ?? 0 }
    : null;
}

/** 画布名 → 稳定 projectId（同名画布永远映射同一项目）。 */
export function legacyProjectId(boardName: string): string {
  return LEGACY_PREFIX + (boardName.replace(/[\\/:*?"<>|]/g, "_") || "默认");
}

/** turn 元数据 → Revision（intent 从旧轮次重建；provider 快照如实留空）。 */
function toRevision(turn: StudioTurn, projectId: string, seq: number): WorkspaceRevision {
  const refs = turn.source ? [turn.source] : [];
  const intent: GenerationIntent = {
    // 幂等键带 turn id 与序号：同一条旧轮次重复迁移不会生成新 requestId
    requestId: `legacy-${turn.id}-${seq}`,
    projectId,
    mode: refs.length > 0 ? "edit" : "generate",
    prompt: turn.prompt,
    refs,
    params: { ratio: turn.ratio, longEdge: turn.longEdge, count: turn.count },
    // 旧轮次没有 provider 快照，如实留 null（界面按「未记录」显示，不编造）
    provider: null,
    createdAt: turn.ts,
  };
  return {
    id: newRevisionId(),
    ts: turn.ts,
    intent,
    // 旧数据没有修改链信息，全部作为根版本导入；原图在 refs 里仍可访问
    parentRevisionId: null,
    jobs: turn.jobs,
    settled: turn.settled || turn.trackingStopped === true,
    error: turn.error,
    trackingStopped: turn.trackingStopped === true,
    trackedAt: turn.trackedAt ?? turn.ts,
  };
}

/** 升级前备份 projects.json；还没有索引或备份失败都返回 null（旧文件不动）。 */
async function backupProjectsIndex(): Promise<{
  ok: boolean;
  backupPath: string | null;
  cause?: string;
}> {
  try {
    const path = await projectsIndexPath();
    const text = await readText(path);
    if (text === null) return { ok: true, backupPath: null }; // 首次使用，无需备份
    const backup = `${path}.bak-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    await writeText(backup, text);
    return { ok: true, backupPath: backup };
  } catch (cause) {
    return { ok: false, backupPath: null, cause: String(cause) };
  }
}

/** 把 legacy 标记写进 manifest 索引（读-改-写，与 createProject 同一把锁——进程内串行）。 */
async function upsertLegacyManifest(
  manifests: ProjectManifest[],
  next: ProjectManifest,
): Promise<ProjectManifest[]> {
  const updated = manifests.some((manifest) => manifest.projectId === next.projectId)
    ? manifests.map((manifest) => (manifest.projectId === next.projectId ? next : manifest))
    : [...manifests, next];
  await writeText(await projectsIndexPath(), JSON.stringify(updated, null, 2));
  return updated;
}

/**
 * 执行迁移。幂等：重复调用只补新增轮次；无旧数据时是空操作。
 * 任何一块画布失败都记录并继续，不中断其它画布。
 */
export async function migrateLegacyBoards(): Promise<MigrationResult> {
  const result: MigrationResult = { ...EMPTY_RESULT, notes: [] };
  let boardNames: string[] = [];
  try {
    boardNames = await listBoards();
  } catch (cause) {
    return { ...result, notes: [`画布列表读取失败：${String(cause)}`] };
  }
  result.boards = boardNames.length;
  if (boardNames.length === 0) return result;

  const backup = await backupProjectsIndex();
  if (!backup.ok) result.notes.push("projects.json 备份失败，迁移继续（旧文件本身未改动）。");
  else if (backup.backupPath === null) result.notes.push("还没有 projects.json（首次使用），无需备份。");

  let manifests = await listProjects();

  for (const boardName of boardNames) {
    try {
      const { doc } = await loadDoc(boardName);
      if (doc.turns.length === 0) {
        result.skipped += 1;
        continue;
      }
      const projectId = legacyProjectId(boardName);
      const existing = manifests.find((manifest) => manifest.projectId === projectId);
      const alreadyImported = existing ? (legacyMarkerOf(existing)?.legacyTurns ?? 0) : 0;
      // 增量：turns 按时间追加、裁剪只从头部丢已落定轮，所以只迁移上次没导过的尾部
      const from = Math.min(alreadyImported, doc.turns.length);
      const pending = doc.turns.slice(from);
      if (pending.length === 0) {
        result.notes.push(`「${boardName}」：${doc.turns.length} 轮此前已全部导入。`);
        continue;
      }

      // revisions 合并：读现有链 → 追加 → 保存（saveRevisions 内部做裁剪与落盘）
      const { revisions: chain } = await loadRevisions(projectId);
      const imported = pending.map((turn, index) => toRevision(turn, projectId, from + index));
      await saveRevisions(projectId, [...chain, ...imported]);

      const nextLegacyTurns = from + pending.length;
      const nextManifest: ProjectManifest = existing
        ? { ...existing, updatedAt: Date.now(), legacyTurns: nextLegacyTurns } as ProjectManifest
        : ({
            schemaVersion: 1,
            projectId,
            name: boardName,
            createdAt: doc.turns[0]?.ts ?? Date.now(),
            updatedAt: Date.now(),
            legacy: true,
            legacySource: boardName,
            legacyTurns: nextLegacyTurns,
          } as ProjectManifest);
      manifests = await upsertLegacyManifest(manifests, nextManifest);

      result.imported += 1;
      result.turns += pending.length;
      result.notes.push(
        `「${boardName}」：导入 ${pending.length} 轮（该画布共 ${doc.turns.length} 轮）→ 项目「${boardName}」。`,
      );
    } catch (cause) {
      result.notes.push(`「${boardName}」迁移失败（已跳过，不影响其它画布）：${String(cause)}`);
    }
  }
  return result;
}

/** 旧画布名 → legacy 项目（作品筛选/深链映射的反查）。 */
export async function findLegacyProject(boardName: string): Promise<ProjectManifest | null> {
  const projectId = legacyProjectId(boardName);
  const manifests = await listProjects();
  return manifests.find((manifest) => manifest.projectId === projectId) ?? null;
}

/** 给 UI 的一句话摘要；无可导入数据时返回 null（不打扰）。 */
export function migrationSummary(result: MigrationResult): string | null {
  if (result.boards === 0) return null;
  if (result.imported === 0 && result.turns === 0) {
    return result.skipped > 0 ? `旧画布 ${result.skipped} 块没有可导入的创作记录。` : null;
  }
  return `已从旧创作台导入 ${result.imported} 个项目、${result.turns} 轮记录；原文件未改动。`;
}

export type { ProjectManifest };
