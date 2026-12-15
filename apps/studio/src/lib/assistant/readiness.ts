/**
 * 助理的「上游就绪」判断（M1）。
 *
 * 为什么单独抽出来：面板要如实告诉用户「出图会走演示占位图」「语音没配」，
 * 这段规则必须可断言，不能写死在组件里靠肉眼保证。
 *
 * 口径（与 README / 模型中心一致）：
 * - 图片：模型中心里任一 image/edit 服务有密钥 → ready；否则媒体桥连上 → ready；
 *   都没有 → **demo**（应用会走演示占位图，不是模型结果，必须明说）。
 * - 语音：任一 speech 服务有密钥 → ready；没有 → missing（转写/朗读会失败）。
 * - providers 为 null（浏览器预览 / 取不到）→ unknown（不猜，也不提示）。
 */

export type Readiness = "ready" | "demo" | "missing" | "unknown";

export interface ProviderLike {
  kind: string;
  hasKey: boolean;
}

export interface AssistantReadiness {
  image: Readiness;
  speech: Readiness;
  /** 出图会走演示占位图（不是模型结果）。 */
  imageIsDemo: boolean;
  /** 给面板直接显示的一句话；unknown 时为空字符串（不打扰）。 */
  imageNote: string;
  speechNote: string;
}

export function readinessOf(input: {
  providers: readonly ProviderLike[] | null;
  /** 本地媒体桥是否已连（桥本身就是真实出图通道）。 */
  bridgeConnected?: boolean;
}): AssistantReadiness {
  const providers = input.providers;
  if (!providers) {
    return {
      image: "unknown",
      speech: "unknown",
      imageIsDemo: false,
      imageNote: "",
      speechNote: "",
    };
  }
  const hasImageKey = providers.some(
    (item) => (item.kind === "image" || item.kind === "edit") && item.hasKey,
  );
  const image: Readiness = hasImageKey
    ? "ready"
    : input.bridgeConnected
      ? "ready"
      : "demo";
  const speech: Readiness = providers.some((item) => item.kind === "speech" && item.hasKey)
    ? "ready"
    : "missing";
  return {
    image,
    speech,
    imageIsDemo: image === "demo",
    imageNote:
      image === "demo"
        ? "出图：未配置图片服务，会走演示占位图（不是模型结果）"
        : "",
    speechNote:
      speech === "missing" ? "语音：未配置语音服务（转写/朗读会失败）" : "",
  };
}
