/** 出图任务与应用信息：提交、轮询、取消、按 job ID 对账、能力探测。 */
import { invoke, inTauri, type AppInfo, type JobView } from "./api-base";

export async function getAppInfo(): Promise<AppInfo | null> {
  if (!inTauri) return null;
  return invoke<AppInfo>("app_info");
}

export interface SubmitPayload {
  prompt: string;
  ratio: string;
  longEdge: number;
  count: number;
  sourceImage?: string | null;
  /** 多参考图（M2-4 步骤 B）：完整列表（按序）；kernel 侧数组语义由步骤 A 提供。 */
  sourceImages?: string[] | null;
  /** 局部重绘遮罩图路径（白色重绘、黑色保留）。 */
  maskImage?: string | null;
  /** 反向约束（负向提示词）。 */
  negativePrompt?: string | null;
  /** 语义路由指定的模型服务 ID。 */
  providerId?: string | null;
}

/** 提交一单：count>1 时后端入队 N 个任务，这里返回**整批** id（对比视图要盯全部）。 */
export async function submitJob(payload: SubmitPayload): Promise<string[] | null> {
  if (!inTauri) return null;
  // Q7：后端返回结构化批量结果 {items, ids, failed, message}；这里归一化为 id 列表，
  // 部分成功不再整体报错 —— 失败项的原因已在后端账本里（JobView.message），跟踪时如实可见。
  const res = await invoke<{ items?: { ok: boolean; id: string; error?: string | null }[]; ids?: string[] } | string[]>(
    "submit_job",
    { payload },
  );
  if (Array.isArray(res)) return res;
  return res.ids ?? res.items?.filter((it) => it.ok).map((it) => it.id) ?? [];
}

export async function pollJobs(): Promise<JobView[]> {
  if (!inTauri) return [];
  return invoke<JobView[]>("poll_jobs");
}

export async function cancelJob(id: string): Promise<void> {
  if (!inTauri) return;
  await invoke("cancel_job", { id });
}

/** 按 job ID 对账的单条结果：found=false 表示后端已无此 job（如实返回，不编状态）。 */
export interface JobQueryResult {
  id: string;
  found: boolean;
  job: JobView | null;
  note: string | null;
}

/** 任务能力的如实声明：运行中能否取消由 provider 决定，不假装支持。 */
export interface JobCapabilities {
  cancelQueued: boolean;
  cancelRunning: boolean;
  persistentLedger: boolean;
  provider: string;
}

/**
 * 按 job ID 查询单个任务的真实状态：应用重启后仍可查到上一会话的记录
 * （持久账本；上一会话未落定的已被对账为「失败（重启中断）」）。
 * 浏览器预览没有后端，返回 null。
 */
export async function queryJob(id: string): Promise<JobQueryResult | null> {
  if (!inTauri) return null;
  return invoke<JobQueryResult>("query_job", { id });
}

/** 批量对账（一次最多 256 个）：与 pollJobs 同源，先消费 worker 事件再查。 */
export async function queryJobs(ids: string[]): Promise<JobQueryResult[]> {
  if (!inTauri) return [];
  return invoke<JobQueryResult[]>("query_jobs", { ids });
}

/** 探测任务能力（运行中取消 / 持久账本），供界面如实展示。 */
export async function getJobCapabilities(): Promise<JobCapabilities | null> {
  if (!inTauri) return null;
  return invoke<JobCapabilities>("job_capabilities");
}
