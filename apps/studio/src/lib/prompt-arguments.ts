/**
 * 提示词模板参数（`{argument name="x" default="y"}`）替换。
 *
 * 为什么需要：服务器提示词库里很多条目是**带参数的模板**（例如
 * `将我上传的 {argument name="reference photo" default="uploaded portrait photo"} 作为唯一参考`）。
 * 之前这些占位符被原样贴进创作台，模型收到的是一串大括号文本，等于没用。
 *
 * 策略（不猜、不编）：
 * - 有 `default`：用默认值替换，并记下这个字段名（用户可以再改）；
 * - 没有 `default`：替换成 `{字段名}`，并记进 `missing`，让调用方提示用户补。
 * - 不认识的 `{...}` 原样保留（可能是用户自己的花括号文本）。
 */

export type FilledPrompt = {
  /** 替换后的文本。 */
  text: string;
  /** 用默认值填过的字段名（顺序即出现顺序）。 */
  filled: string[];
  /** 没有默认值、需要用户自己补的字段名。 */
  missing: string[];
};

const ARGUMENT_PATTERN = /\{\s*argument\s+name\s*=\s*"([^"]*)"(?:\s+default\s*=\s*"([^"]*)")?\s*\}/g;

/** 把模板里的 argument 占位符换成可用的文本。 */
export function fillPromptArguments(raw: string): FilledPrompt {
  const filled: string[] = [];
  const missing: string[] = [];
  const text = String(raw ?? "").replace(
    ARGUMENT_PATTERN,
    (_match, name: string, def?: string) => {
      const field = String(name ?? "").trim();
      if (def !== undefined) {
        if (field) filled.push(field);
        return def;
      }
      if (field) missing.push(field);
      return field ? `{${field}}` : "";
    },
  );
  return { text, filled, missing };
}

/** 给用户看的一句话说明（没用占位符时返回 null，不制造噪音）。 */
export function describePromptArguments(result: FilledPrompt): string | null {
  if (result.missing.length > 0) {
    return `这条提示词还有 ${result.missing.length} 处要你自己补：${result.missing.join("、")}`;
  }
  if (result.filled.length > 0) {
    return `已按默认值填入 ${result.filled.length} 处参数：${result.filled.join("、")}（可直接改）`;
  }
  return null;
}

/** 模板里的一个参数（表单用）。 */
export type PromptArgument = {
  /** 参数名（原样，作为表单标签）。 */
  name: string;
  /** 默认值（没有就是空串）。 */
  defaultValue: string;
};

/** 把模板里的参数按出现顺序抽出来去重，供「填参数表单」渲染。 */
export function extractPromptArguments(raw: string): PromptArgument[] {
  const seen = new Set<string>();
  const list: PromptArgument[] = [];
  for (const match of String(raw ?? "").matchAll(ARGUMENT_PATTERN)) {
    const name = String(match[1] ?? "").trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    list.push({ name, defaultValue: String(match[2] ?? "") });
  }
  return list;
}

/**
 * 用表单值替换模板参数。空值保留默认值；仍为空则留 `{参数名}`（不编内容）。
 */
export function applyPromptArguments(raw: string, values: Record<string, string>): string {
  return String(raw ?? "").replace(ARGUMENT_PATTERN, (_match, name: string, def?: string) => {
    const field = String(name ?? "").trim();
    const given = String(values[field] ?? "").trim();
    if (given) return given;
    if (def !== undefined) return def;
    return field;
  });
}