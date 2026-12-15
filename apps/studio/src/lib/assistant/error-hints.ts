/**
 * 上游报错 → 能照做的中文提示。
 *
 * 为什么需要：上游（火山方舟等）的报错是给开发者看的英文句子，原样丢给用户
 * 等于「4 个任务失败：… may contain sensitive information」——用户不知道下一步做什么。
 *
 * 原则：
 * - **不改写事实**：原始报错保留在括号里，方便对照任务页；
 * - 只加「这意味着什么 + 你能做什么」；
 * - 认不出的错误原样返回，不硬编解释。
 */

export type ErrorHint = {
  /** 给用户看的一句话（含原始原因摘要）。 */
  message: string;
  /** 归类，便于统计/测试。 */
  kind: "sensitive-image" | "quota" | "auth" | "model-missing" | "timeout" | "unknown";
};

const SENSITIVE = /sensitive information|may contain sensitive|content_policy|risk/i;
const QUOTA = /quota|insufficient|balance|余额|额度|429/;
const AUTH = /401|403|unauthori[sz]ed|invalid api key|令牌|密钥无效/i;
const MODEL = /model.*(not exist|not found)|does not exist|20012/i;
const TIMEOUT = /timeout|timed out|超时/i;

/** 截断原始报错，避免把整段上游 JSON 塞进界面。 */
function brief(raw: string, limit = 120): string {
  const text = String(raw ?? "").replace(/\s+/g, " ").trim();
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

/**
 * 把上游报错翻译成「原因 + 下一步」。
 * 参考图相关的拒绝（本次真机：`The request failed because the input image may contain sensitive information`）
 * 属于**上游内容审核**，本地无从判断，只能换图或改描述。
 */
export function explainUpstreamError(raw: string): ErrorHint {
  const text = String(raw ?? "");
  const short = brief(text);

  if (SENSITIVE.test(text)) {
    return {
      kind: "sensitive-image",
      message:
        `上游认为参考图可能含敏感内容，拒绝了这次生成（这是对方的自动审核，本地看不出具体是哪部分）。` +
        `换一张参考图、或把描述改得更中性后再试。原始报错：${short}`,
    };
  }
  if (QUOTA.test(text)) {
    return {
      kind: "quota",
      message: `上游额度或余额不足：充值或换一个渠道后再试。原始报错：${short}`,
    };
  }
  if (AUTH.test(text)) {
    return {
      kind: "auth",
      message: `上游不认这个密钥（可能过期或没开通该模型）：去模型中心重新填一次。原始报错：${short}`,
    };
  }
  if (MODEL.test(text)) {
    return {
      kind: "model-missing",
      message: `上游没有这个模型（或你的账号没开通）：换模型或换渠道。原始报错：${short}`,
    };
  }
  if (TIMEOUT.test(text)) {
    return {
      kind: "timeout",
      message: `上游响应超时：稍后重试，或减少一次生成的数量。原始报错：${short}`,
    };
  }
  return { kind: "unknown", message: short };
}
