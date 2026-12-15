/**
 * 出图模式（演练 / 正常）。
 *
 * 为什么要有它：`YZ_FORCE_MOCK` 只有会改环境变量的人用得上，
 * 而"以为在演练、其实打了付费上游"已经真实发生过两次（RISK R22）。
 * 这里把它变成界面上的显式开关，并持久化到 `<dataDir>/provider-mode.json`。
 */

import { invoke, inTauri } from "./api-base";

export type ProviderMode = "auto" | "mock";

/** 读当前模式；浏览器预览按 auto 处理（反正没有真实上游）。 */
export async function getProviderMode(): Promise<ProviderMode> {
  if (!inTauri) return "auto";
  try {
    const mode = await invoke<string>("get_provider_mode");
    return mode === "mock" ? "mock" : "auto";
  } catch {
    return "auto";
  }
}

/** 切换模式。写失败会抛错（调用方要显示出来，不能静默）。 */
export async function setProviderMode(mode: ProviderMode): Promise<void> {
  if (!inTauri) throw new Error("浏览器预览不能改出图模式");
  await invoke<string>("set_provider_mode", { mode });
}
