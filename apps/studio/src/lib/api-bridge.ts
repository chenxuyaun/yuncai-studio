/**
 * 媒体桥出图（可信侧）：令牌由 Rust 保存在 Windows 凭据管理器，地址来自本机配置。
 * 前端从不接触令牌 —— 只提交画面描述与尺寸，拿回结果路径与溯源（job id / 地址 / 令牌来源）。
 */
import { invoke, inTauri } from "./api-base";

export interface BridgeGeneratePayload {
  prompt: string;
  ratio: string;
  longEdge: number;
  sourceImage?: string | null;
}

export interface BridgeImageResult {
  /** 图片落盘的本地路径（应用资产目录）。 */
  path: string;
  /** 媒体桥异步任务 id（同步直接出图时为 null）。 */
  jobId: string | null;
  bytes: number;
  width: number | null;
  height: number | null;
  /** 实际使用的媒体桥地址（来自本机配置，不是代理）。 */
  url: string;
  /** 令牌来源：env / credential / none —— 只有来源，绝无令牌本身。 */
  origin: string;
  /** 附加问题（如历史未入库）；一切正常为 null。 */
  message: string | null;
}

/**
 * 把出图交给可信侧：Rust 按现有优先级取令牌（env → 令牌文件 → 凭据管理器），
 * 调本机媒体桥 `/v1/images/generations`（图生图走 `/v1/images/edits`），
 * 处理 504+job_id 轮询与 `/api/jobs/<id>/files/<名>` 下载，结果落资产目录并入历史。
 *
 * 长任务（最长 45 分钟，worker 离线时到点如实失败）：调用方按异步等待处理。
 * 未配置令牌会如实报错。浏览器预览没有 Tauri 运行时，返回 null。
 */
export async function bridgeGenerate(
  payload: BridgeGeneratePayload,
): Promise<BridgeImageResult | null> {
  if (!inTauri) return null;
  return invoke<BridgeImageResult>("bridge_generate", { payload });
}
