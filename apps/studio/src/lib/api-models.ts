/** 图片服务与模型中心：媒体桥、模型服务增删改、目录拉取、体检。 */
import { invoke, inTauri, type ModelKind } from "./api-base";

// ── 图片服务（本地媒体桥）─────────────────────────────────────────────

export type ProviderOrigin = "env" | "credential" | "none";

export interface ProviderState {
  configured: boolean;
  provider: string;
  connected: boolean;
  url: string;
  origin: ProviderOrigin;
  message: string;
}

/** 当前图片服务状态。浏览器预览没有凭据管理器，与其他 mock 命令一样返回 null。 */
export async function providerState(): Promise<ProviderState | null> {
  if (!inTauri) return null;
  return invoke<ProviderState>("provider_state");
}

/** 保存桥地址与令牌（令牌进 Windows 凭据管理器，不落配置文件）。 */
export async function saveProvider(params: { token: string; url: string }): Promise<ProviderState | null> {
  if (!inTauri) return null;
  return invoke<ProviderState>("save_provider", {
    token: params.token,
    url: params.url,
  });
}

/** 清掉保存的桥令牌，回到演示模式。 */
export async function clearProvider(): Promise<ProviderState | null> {
  if (!inTauri) return null;
  return invoke<ProviderState>("clear_provider");
}

/** 媒体桥体检结果：队列里 pending 涨起来通常意味着 Muse worker 离线。 */
export type BridgeDiagnostics = {
  reachable: boolean;
  health: boolean;
  jobsPending: number;
  jobsDone: number;
  jobsError: number;
  message: string;
};


export type ModelProvider = {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  provider: string;
  /** chat = 对话模型（harness 用）；image = 图片模型（出图用）。 */
  kind: ModelKind;
  hasKey: boolean;
  /** 语音服务的朗读模型（可能为空/未设置）。 */
  modelTts?: string;
};

export type ModelProvidersState = {
  providers: ModelProvider[];
  defaultId: string;
  /** 出图用哪一组（文生图/图生图）；空 = 自动取第一个有密钥的。 */
  imageId: string;
};

/** 模型服务列表（密钥只回 hasKey，不回明文）。 */
export async function modelProviders(): Promise<ModelProvidersState | null> {
  if (!inTauri) return null;
  return invoke<ModelProvidersState>("model_providers");
}

export async function saveModelProvider(params: {
  id?: string | null;
  name: string;
  baseUrl: string;
  model: string;
  provider: string;
  kind: ModelKind;
  key?: string;
  makeDefault: boolean;
  /** 语音服务的朗读模型（可选）。 */
  modelTts?: string;
}): Promise<ModelProvidersState> {
  return invoke<ModelProvidersState>("save_model_provider", params);
}

export async function deleteModelProvider(id: string): Promise<ModelProvidersState> {
  return invoke<ModelProvidersState>("delete_model_provider", { id });
}

export async function setDefaultModelProvider(id: string): Promise<ModelProvidersState> {
  return invoke<ModelProvidersState>("set_default_model_provider", { id });
}

/** 指定出图用哪一组模型服务（必须是图片类）。 */
export async function setImageProvider(id: string): Promise<ModelProvidersState> {
  return invoke<ModelProvidersState>("set_image_provider", { id });
}
export type ModelCatalog = { count: number; models: string[] };

/** 拉取模型目录（表单还没保存时也能用；key 为空则用环境变量）。 */
export async function fetchModelCatalog(baseUrl: string, key: string): Promise<ModelCatalog> {
  return invoke<ModelCatalog>("fetch_model_catalog", { baseUrl, key });
}

export type ModelTestResult = { ok: boolean; count: number; models: string[]; found: boolean };

export async function testModelProvider(id: string): Promise<ModelTestResult> {
  return invoke<ModelTestResult>("test_model_provider", { id });
}
export type VolcengineState = {
  configured: boolean;
  model: string;
  url: string;
};

/** 火山方舟（Ark）配置状态（不回密钥）。 */
export async function volcengineState(): Promise<VolcengineState | null> {
  if (!inTauri) return null;
  return invoke<VolcengineState>("volcengine_state");
}

/** 保存火山方舟配置（密钥进凭据管理器）。 */
export async function saveVolcengine(params: {
  key: string;
  model: string;
  url: string;
}): Promise<VolcengineState | null> {
  if (!inTauri) return null;
  return invoke<VolcengineState>("save_volcengine", params);
}

export async function clearVolcengine(): Promise<VolcengineState | null> {
  if (!inTauri) return null;
  return invoke<VolcengineState>("clear_volcengine");
}
export async function bridgeStatus(): Promise<BridgeDiagnostics | null> {
  if (!inTauri) return null;
  return invoke<BridgeDiagnostics>("bridge_status");
}















