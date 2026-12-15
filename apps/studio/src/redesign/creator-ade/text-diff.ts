export type DiffSegmentKind = "equal" | "removed" | "added";

export interface DiffSegment {
  kind: DiffSegmentKind;
  text: string;
}

export interface TextDiffSummary {
  segments: DiffSegment[];
  removedChars: number;
  addedChars: number;
  changed: boolean;
  /** 在原稿中命中但在精修稿中被清除的常见 AI 套话列表 */
  clearedCliches: string[];
}

const KNOWN_AI_CLICHES = [
  "的背后是",
  "的背后，是",
  "情绪出口",
  "真正改变的是",
  "值得注意的是",
  "不得不说",
  "归根结底",
  "总而言之",
  "综上所述",
  "建议收藏",
  "赶紧抄作业",
  "抄作业",
  "流量密码",
  "赋能",
  "闭环",
];

function tokenizeForDiff(text: string): string[] {
  // 按中文单字、连续英文/数字词、标点切分，保证中文 Diff 颗粒度精准且性能极快
  const matches = text.match(/[A-Za-z0-9_]+|\s+|[\s\S]/g);
  return matches ?? [];
}

function mergeSegments(raw: DiffSegment[]): DiffSegment[] {
  const out: DiffSegment[] = [];
  for (const seg of raw) {
    if (!seg.text) continue;
    const last = out[out.length - 1];
    if (last && last.kind === seg.kind) {
      last.text += seg.text;
    } else {
      out.push({ ...seg });
    }
  }
  return out;
}

/**
 * 计算中文「原稿 vs 去 AI 味精修稿」的可视化 Diff。
 * 保证拼接所有 equal + added 片段严格等于 after，拼接 equal + removed 严格等于 before。
 */
export function computeChineseTextDiff(beforeRaw: string, afterRaw: string): TextDiffSummary {
  const before = beforeRaw.trim();
  const after = afterRaw.trim();

  const clearedCliches = KNOWN_AI_CLICHES.filter(
    (cliche) => before.includes(cliche) && !after.includes(cliche),
  );

  if (before === after) {
    return {
      segments: before ? [{ kind: "equal", text: before }] : [],
      removedChars: 0,
      addedChars: 0,
      changed: false,
      clearedCliches,
    };
  }

  const a = tokenizeForDiff(before);
  const b = tokenizeForDiff(after);
  const m = a.length;
  const n = b.length;

  // 保护极端超长文本（> 1800 token）的内存开销，退化为整段对比
  if (m * n > 1_800_000) {
    const segments = mergeSegments([
      ...(before ? [{ kind: "removed" as const, text: before }] : []),
      ...(after ? [{ kind: "added" as const, text: after }] : []),
    ]);
    return {
      segments,
      removedChars: before.length,
      addedChars: after.length,
      changed: true,
      clearedCliches,
    };
  }

  // 标准 LCS 动态规划（Uint16Array 紧凑内存）
  const cols = n + 1;
  const dp = new Uint16Array((m + 1) * cols);
  for (let i = m - 1; i >= 0; i -= 1) {
    const rowOff = i * cols;
    const nextRowOff = (i + 1) * cols;
    for (let j = n - 1; j >= 0; j -= 1) {
      if (a[i] === b[j]) {
        dp[rowOff + j] = dp[nextRowOff + j + 1] + 1;
      } else {
        const down = dp[nextRowOff + j];
        const right = dp[rowOff + j + 1];
        dp[rowOff + j] = down >= right ? down : right;
      }
    }
  }

  const rawSegs: DiffSegment[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      rawSegs.push({ kind: "equal", text: a[i] });
      i += 1;
      j += 1;
    } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
      rawSegs.push({ kind: "removed", text: a[i] });
      i += 1;
    } else {
      rawSegs.push({ kind: "added", text: b[j] });
      j += 1;
    }
  }
  while (i < m) {
    rawSegs.push({ kind: "removed", text: a[i] });
    i += 1;
  }
  while (j < n) {
    rawSegs.push({ kind: "added", text: b[j] });
    j += 1;
  }

  const segments = mergeSegments(rawSegs);
  let removedChars = 0;
  let addedChars = 0;
  for (const seg of segments) {
    if (seg.kind === "removed") removedChars += seg.text.length;
    if (seg.kind === "added") addedChars += seg.text.length;
  }

  return {
    segments,
    removedChars,
    addedChars,
    changed: removedChars > 0 || addedChars > 0,
    clearedCliches,
  };
}
