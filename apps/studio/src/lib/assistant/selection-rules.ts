/**
 * 候选自动挑选规则（M2-3）：用户显式给标准后，程序按规则挑——不静默决策。
 *
 * 诚实口径：v1 只支持**程序可判定**的两种规则（按顺序前 N、文件名含关键字）。
 * 「构图最稳」这类需要审美判断的规则 v1 不假装支持；给了就如实说做不了（parse 返回 null）。
 * 命中结果（规则 + 被挑中的文件）由调用方写进审计，用户看得见依据。
 * 纯函数不 import Tauri，node 可直接断言。
 */
export type SelectionRule =
  | { kind: "first"; count?: number; note: string }
  | { kind: "keyword"; keyword: string; note: string };

/** 解析用户给的规则描述；认不出返回 null（含糊不猜，交给用户手挑）。 */
export function parseSelectionRule(text: string): SelectionRule | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (trimmed === "按顺序" || trimmed === "按顺序挑") {
    return { kind: "first", note: "按顺序取前几张" };
  }
  const firstMatch = trimmed.match(/^前\s*(\d+)?\s*张$/);
  if (firstMatch) {
    return {
      kind: "first",
      ...(firstMatch[1] ? { count: Number(firstMatch[1]) } : {}),
      note: firstMatch[1] ? `按顺序前 ${firstMatch[1]} 张` : "按顺序（前几张）",
    };
  }
  if (/^前(面)?几(张|个)$/.test(trimmed)) {
    return { kind: "first", note: "按顺序（前几张）" };
  }
  const keywordMatch = trimmed.match(/(?:文件名含|包含|含有|带)\s*[「'"]?([^，。,」'"]{1,20})[」'"]?/);
  if (keywordMatch?.[1]?.trim()) {
    const keyword = keywordMatch[1].trim();
    return { kind: "keyword", keyword, note: `文件名含「${keyword}」` };
  }
  return null;
}

export interface PickOutcome {
  picked: string[];
  /** 人话摘要：规则 + 命中情况（写进 reply/审计）。 */
  note: string;
}

/**
 * 按规则挑候选。返回 null = 规则在这个候选集上没有命中（不硬凑、不静默回退成手挑）。
 * 数量上限 limit 与手动挑选一致（1–limit）。
 */
export function pickByRule(
  candidates: string[],
  rule: SelectionRule,
  limit: number,
): PickOutcome | null {
  if (candidates.length === 0 || limit < 1) return null;
  let picked: string[] = [];
  if (rule.kind === "first") {
    picked = candidates.slice(0, Math.min(rule.count ?? limit, limit));
  } else {
    const keyword = rule.keyword.toLowerCase();
    picked = candidates
      .filter((path) => path.split(/[\\/]/).pop()?.toLowerCase().includes(keyword))
      .slice(0, limit);
  }
  if (picked.length === 0) return null;
  const names = picked.map((path) => path.split(/[\\/]/).pop() ?? path).join("、");
  return { picked, note: `${rule.note} → 命中 ${picked.length} 张：${names}` };
}
