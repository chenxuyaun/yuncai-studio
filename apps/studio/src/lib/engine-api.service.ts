/**
 * 引擎调用统一分发层。
 *
 * 桌面版（Tauri）：所有 harness 能力走进程内 commands / events，**不再有 HTTP**。
 * 浏览器预览（vite preview + `harness-rs serve` CLI）：回落到 fetch，
 * 让 `npm run verify` 这类无头测试仍能对着真实引擎跑。
 *
 * 这里刻意保留「path → command」的映射形状（engineFetch / enginePost / engineGetJson），
 * 而不是把每个调用点都改成 invoke：
 * - 改动面小，8 个调用文件共用一张表，字段名对照只维护一处；
 * - 预览回退天然可用（CLI 兼容模式与进程内引擎共用同一核心，行为一致）。
 * 新增能力时：先在 `engine.rs` 加 command，再在这里登记映射。
 */
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import { HARNESS_BASE, inTauri } from "./api-base";

/** 引擎事件（Tauri 侧 payload 形状，与 engine.rs 的 EngineEvent 对齐）。 */
export type EngineEventPayload = {
  kind: string;
  payload: Record<string, unknown>;
};

/** 订阅引擎事件（仅 Tauri）。返回取消函数 —— 组件卸载必须调用。 */
export async function onEngineEvent(
  handler: (event: EngineEventPayload) => void,
): Promise<UnlistenFn> {
  if (!inTauri) return () => {};
  return listen<EngineEventPayload>("engine-event", (event) => handler(event.payload));
}

/** GET 类响应包一层，和 fetch 的 Response 用法对齐（ok + json()）。 */
export type EngineResponse = { ok: boolean; status: number; json: () => unknown };

function okJson(data: unknown): EngineResponse {
  return { ok: true, status: 200, json: () => data };
}

function errJson(status: number, error: string): EngineResponse {
  return { ok: false, status, json: () => ({ error }) };
}

/** 查询串 → 参数表（GET 路由都靠 query 传参）。 */
function queryParams(query: string): Record<string, string> {
  const out: Record<string, string> = {};
  const index = query.indexOf("?");
  if (index < 0) return out;
  for (const [key, value] of new URLSearchParams(query.slice(index + 1))) out[key] = value;
  return out;
}

/**
 * 把 CLI 响应读成与进程内 command 同形状：能按 JSON 解析的原样返回；
 * 解析不了的（报告 markdown/csv —— server.rs 的 respond() 一律打
 * application/json 头，body 其实是纯文本）包成 {text}，错误包成 {error}。
 */
async function readEngineResponse(response: Response): Promise<unknown> {
  const text = await response.text().catch(() => "");
  if (text) {
    try {
      return JSON.parse(text);
    } catch {
      /* 不是 JSON：按文本处理 */
    }
  }
  if (response.ok) return { text };
  return { error: text.slice(0, 200) || `HTTP ${response.status}` };
}

/**
 * GET 分发：`path` 含查询串（如 `/api/runs?limit=50`）。
 * Tauri 走对应 command；浏览器预览走 fetch(CLI)。
 */
export async function engineGet(path: string): Promise<EngineResponse> {
  if (!inTauri) {
    const response = await fetch(`${HARNESS_BASE}${path}`);
    const data = await readEngineResponse(response);
    return { ok: response.ok, status: response.status, json: () => data };
  }
  try {
    return await engineGetInner(path);
  } catch (cause) {
    // command 的 Err(String)（invoke reject）：与 HTTP 时代的 {error} 对齐
    return errJson(400, String(cause));
  }
}

async function engineGetInner(path: string): Promise<EngineResponse> {
  const [route, query = ""] = path.split("?");
  const q = queryParams(path);
  switch (route) {
    case "/api/runs":
      return okJson(await invoke("engine_runs", { query }));
    case "/api/run":
      return wrap(await invoke("engine_run_detail", { dir: q.dir ?? "" }));
    case "/api/trace":
      return q.dir
        ? wrap(await invoke("engine_run_trace", { dir: q.dir }))
        : okJson(await invoke("engine_traces", { label: q.label ?? null }));
    case "/api/live":
      return wrap(await invoke("engine_live", { dir: q.dir ?? "" }));
    case "/api/events":
      // 事件流增量读：与 CLI 的 GET /api/events?dir=&offset= 对齐（jev/decision 等）
      return okJson(
        await invoke("engine_events_since", {
          dir: q.dir ?? "",
          offset: q.offset ? Number(q.offset) : 0,
        }),
      );
    case "/api/diff":
      return wrap(await invoke("engine_diff", { dir: q.dir ?? "", round: q.round ?? "1" }));
    case "/api/checkpoints":
      return okJson(await invoke("engine_checkpoints", { dir: q.dir ?? "" }));
    case "/api/tools":
      return okJson(
        await invoke("engine_tools_audit", {
          dir: q.dir ?? null,
          label: q.label ?? null,
          limit: q.limit ? Number(q.limit) : null,
        }),
      );
    case "/api/acceptance-audit":
      return okJson(await invoke("engine_acceptance_audit", { label: q.label ?? null }));
    case "/api/insights":
      return okJson(await invoke("engine_insights", { limit: q.limit ? Number(q.limit) : null }));
    case "/api/templates":
      return okJson(await invoke("engine_templates"));
    case "/api/benchmarks":
      return okJson(await invoke("engine_benchmarks"));
    case "/api/scorecard":
      return okJson(
        await invoke("engine_scorecard", { label: q.label ?? null, model: q.model ?? null }),
      );
    case "/api/scorecard/history":
      return okJson(
        await invoke("engine_scorecard_history", {
          label: q.label ?? null,
          limit: q.limit ? Number(q.limit) : null,
        }),
      );
    case "/api/leaderboard":
      return okJson(await invoke("engine_leaderboard"));
    case "/api/report": {
      const value = await invoke("engine_report", {
        label: q.label ?? null,
        format: q.format ?? null,
        slow: q.slow ? Number(q.slow) : null,
      });
      // markdown/csv 后端包在 {text}；HTTP 时代直接是文本 —— 这里统一成 JSON 对象，
      // 调用方（导出报告）本来就按 JSON 取 text 字段。
      return okJson(value);
    }
    case "/api/memory":
      return wrap(await invoke("engine_memory"));
    case "/api/pipelines":
      return okJson(await invoke("engine_pipelines"));
    case "/api/pipeline/status":
      return wrap(await invoke("engine_pipeline_status", { id: q.id ?? "" }));
    case "/api/pipeline/for-run":
      return wrap(await invoke("engine_pipeline_for_run", { dir: q.dir ?? "" }));
    default:
      return errJson(404, `内置引擎没有这个查询：${route}`);
  }
}

/** command 的 Result<Value,String> 映射成 EngineResponse。 */
async function wrap(value: unknown): Promise<EngineResponse> {
  return okJson(value);
}

/** POST/DELETE 分发：body 是对象；返回 EngineResponse（ok=false 时 json() 带 error）。 */
export async function engineRequest(
  method: "POST" | "DELETE",
  path: string,
  body?: Record<string, unknown>,
): Promise<EngineResponse> {
  if (!inTauri) {
    const response = await fetch(`${HARNESS_BASE}${path}`, {
      method,
      headers: method === "POST" ? { "content-type": "application/json" } : undefined,
      body: method === "POST" ? JSON.stringify(body ?? {}) : undefined,
    });
    const text = await response.text();
    let data: unknown = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { error: text.slice(0, 200) };
    }
    return { ok: response.ok, status: response.status, json: () => data };
  }
  const [route] = path.split("?");
  const q = queryParams(path);
  try {
    switch (route) {
      case "/api/start":
        return okJson(await invoke("engine_start", { body: body ?? {} }));
      case "/api/cancel":
        return okJson(await invoke("engine_cancel", { body: body ?? {} }));
      case "/api/resume":
        return okJson(await invoke("engine_resume", { body: body ?? {} }));
      case "/api/benchmark":
        return okJson(await invoke("engine_run_benchmark", { body: body ?? {} }));
      case "/api/scorecard/snapshot":
        return okJson(await invoke("engine_snapshot_scorecard", { body: body ?? {} }));
      case "/api/benchmarks/import-arc":
        return okJson(
          await invoke("engine_import_arc", {
            path: String(body?.path ?? ""),
            suite: body?.suite ?? null,
            force: Boolean(body?.force),
          }),
        );
      case "/api/benchmarks/import-arc-dir":
        return okJson(
          await invoke("engine_import_arc_dir", {
            dir: String(body?.dir ?? ""),
            prefix: body?.prefix ?? null,
            force: Boolean(body?.force),
          }),
        );
      case "/api/merge": {
        // 引擎返回 {code, body}：409/400 不再 throw，而是映射成 ok=false（与 HTTP 语义一致）
        const result = (await invoke("engine_merge", { body: body ?? {} })) as {
          code: number;
          body: unknown;
        };
        return {
          ok: result.code < 400,
          status: result.code,
          json: () => result.body,
        };
      }
      case "/api/memory":
        // POST = 写记忆；DELETE = 清空（与 CLI 的 /api/memory 两条路由同一语义）
        if (method === "DELETE") return okJson(await invoke("engine_memory_clear"));
        return okJson(await invoke("engine_memory_write", { content: String(body?.content ?? "") }));
      case "/api/pipeline":
        return okJson(await invoke("engine_pipeline_parse", { spec: body ?? {} }));
      case "/api/pipeline/run":
        return okJson(await invoke("engine_pipeline_run", { body: body ?? {} }));
      case "/api/pipeline/rerun":
        return okJson(await invoke("engine_pipeline_rerun", { body: body ?? {} }));
      case "/api/queue": {
        if (method !== "DELETE") return errJson(405, "队列只支持 DELETE");
        return okJson(await invoke("engine_remove_queued", { index: Number(q.i ?? "0") }));
      }
      default:
        return errJson(404, `内置引擎没有这个操作：${route}`);
    }
  } catch (cause) {
    // command 的 Err(String)：与 HTTP 时代的 {error} 对齐
    return errJson(400, String(cause));
  }
}

/** GET 简写（旧 fetch(url) 的直接替身）。 */
export async function engineFetch(path: string): Promise<EngineResponse> {
  return engineGet(path);
}
