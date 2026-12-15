/**
 * harness 页面用到的调用封装（请求 / 错误翻译 / 输入 provenance / 结果回收）。
 *
 * 桌面版走进程内引擎（engine-api 分发），浏览器预览回落 CLI 的 HTTP。
 * 不碰 UI 状态：副作用（复制输入图、回收结果）在这里，状态留给页面。
 * 媒体桥地址一律由可信侧本机配置解析（bridge_generate），这里不拼任何代理地址。
 */
import { saveAs, writeText } from "./api";
import { archiveImages, importImageAsset, loadAssets } from "./assets";
import { workspaceInputName, type AssetRef, type ProvenanceEntry } from "./asset-ref";
import { loadBoard, saveBoard } from "./canvasStore";
import { createNode } from "./canvasTypes";
import { engineGet, engineRequest } from "./engine-api.service";
import type { Run } from "./harness-run-types";

export type PostResult = { ok: true; data: Record<string, unknown> } | { ok: false; error: string };

function toResult(response: Awaited<ReturnType<typeof engineRequest>>): PostResult {
  const data = response.json() as Record<string, unknown>;
  if (!response.ok) {
    if (response.status === 404) {
      return { ok: false, error: "引擎没有这个操作（版本过旧？重启云章试试）" };
    }
    const message =
      typeof data.error === "string" && data.error ? data.error : `请求失败（HTTP ${response.status}）`;
    return { ok: false, error: message };
  }
  return { ok: true, data };
}

/**
 * 操作类请求（取消 / 续跑 / 下单）：返回后端的 error 原文，不抛异常。
 */
export async function postHarness(path: string, body: Record<string, unknown>): Promise<PostResult> {
  try {
    return toResult(await engineRequest("POST", path, body));
  } catch {
    return { ok: false, error: "连不上 harness 引擎" };
  }
}

/** GET 请求（列表/详情/统计），同样不抛异常。 */
export async function getHarness(path: string): Promise<PostResult> {
  try {
    const response = await engineGet(path);
    return toResult(response);
  } catch {
    return { ok: false, error: "连不上 harness 引擎" };
  }
}

/** 删除队列里第 index 项。 */
export async function deleteQueued(index: number): Promise<PostResult> {
  try {
    return toResult(await engineRequest("DELETE", `/api/queue?i=${index}`));
  } catch {
    return { ok: false, error: "移除失败：连不上 harness 引擎" };
  }
}

// ── 输入 provenance 与结果回收（t9） ───────────────────────────────────

/**
 * 下单后把引用图复制进任务工作区 `inputs/`，并写 `inputs/provenance.json`
 * 记录「源路径 → 工作区路径」映射。逐张复制，单张失败不影响其余，错误如实收集。
 * save_as 由 Rust 侧建好父目录；浏览器预览没有文件写权限，会如实报错。
 */
export async function copyHandoffInputs(
  refs: AssetRef[],
  workspace: string,
): Promise<{ entries: ProvenanceEntry[]; errors: string[] }> {
  const entries: ProvenanceEntry[] = [];
  const errors: string[] = [];
  const inputsDir = `${workspace}\\inputs`;
  for (let index = 0; index < refs.length; index += 1) {
    const ref = refs[index];
    const target = `${inputsDir}\\${workspaceInputName(index, ref)}`;
    try {
      await saveAs(ref.path, target);
      entries.push({
        source: ref.path,
        workspace: target,
        name: ref.name,
        width: ref.width ?? null,
        height: ref.height ?? null,
      });
    } catch (cause) {
      errors.push(`${ref.name}：${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }
  if (entries.length > 0) {
    try {
      await writeText(
        `${inputsDir}\\provenance.json`,
        JSON.stringify({ version: 1, inputs: entries }, null, 2),
      );
    } catch (cause) {
      errors.push(`provenance.json 写入失败：${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }
  return { entries, errors };
}

/** 按 run 目录查它的工作区路径（在 /api/runs 列表里找；查不到返回 null）。 */
export async function resolveRunWorkspace(dir: string): Promise<string | null> {
  const result = await getHarness("/api/runs");
  if (!result.ok) return null;
  const runs = (result.data.runs as Run[] | undefined) ?? [];
  const found = runs.find((run) => run.dir === dir);
  return found?.workspace_path ?? found?.workspace ?? null;
}

/**
 * 一键回收 `out.webp` 到资产库：按源路径去重（含 src 标签），首次复制进 assets/
 * 再入索引；已回收过就跳过，不重复落第二份。复用现有 importImageAsset / archiveImages。
 */
export async function collectRunImageToAssets(
  workspace: string,
  prompt: string,
): Promise<{ path: string; added: number; skipped: number }> {
  const out = `${workspace}\\out.webp`;
  const key = out.replace(/\\/g, "/").toLowerCase();
  const srcTag = `src:${key}`;
  const existing = await loadAssets();
  const already = existing.some(
    (asset) =>
      asset.kind === "image" &&
      (asset.content.replace(/\\/g, "/").toLowerCase() === key || asset.tags.includes(srcTag)),
  );
  if (already) return { path: out, added: 0, skipped: 1 };
  const imported = await importImageAsset(out);
  const { added, skipped } = await archiveImages(
    [{ path: imported.content, prompt, width: imported.width, height: imported.height }],
    ["harness", srcTag],
  );
  return { path: imported.content, added, skipped };
}

/**
 * 一键回收 `out.webp` 到画布：按 run 标签去重，已有节点就复用，不重复落节点。
 * 复用现有 canvasStore（loadBoard / saveBoard）与 canvasTypes（createNode）。
 */
export async function collectRunImageToCanvas(
  workspace: string,
  runId: string,
  prompt: string,
  boardName: string,
): Promise<{ nodeId: string; created: boolean; path: string }> {
  const out = `${workspace}\\out.webp`;
  const { board } = await loadBoard(boardName);
  const label = `harness-run:${runId}`;
  const existing = board.nodes.find(
    (node) => node.kind === "image" && node.labels?.includes(label),
  );
  if (existing) return { nodeId: existing.id, created: false, path: existing.content ?? out };
  const offset = board.nodes.length * 24;
  const node = createNode("image", 40 + offset, 40 + offset, {
    content: out,
    prompt,
    title: "Harness 出图",
    labels: [label, "harness:collected"],
  });
  board.nodes.push(node);
  const error = await saveBoard(boardName, board);
  if (error) throw new Error(error);
  return { nodeId: node.id, created: true, path: out };
}