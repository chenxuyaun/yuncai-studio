/**
 * 多维质量评估与归因系统（核心 05 · 反思、验证与学习系统）：
 * 将单一打分升级为 5 维评估 + 问题根因归因，指导针对性修复而非盲目整图重抽。
 */

export type QualityDimension =
  | "aesthetics"
  | "semanticAlignment"
  | "typographyClarity"
  | "consistency"
  | "deliverableIntegrity";

export type FailureRootCause =
  | "subject"
  | "composition"
  | "typography"
  | "style"
  | "spatial"
  | "none";

export type MultiDimEvaluation = {
  scores: Record<QualityDimension, number>;
  overall: number;
  passed: boolean;
  rootCause: FailureRootCause;
  repairStrategy: string;
};

export function evaluateDimensions(
  scores: Record<QualityDimension, number>,
  threshold = 72,
): MultiDimEvaluation {
  const entries = Object.entries(scores) as [QualityDimension, number][];
  const overall = Math.round(
    entries.reduce((sum, [, v]) => sum + Math.max(0, Math.min(100, v)), 0) / entries.length,
  );

  let lowestDim: QualityDimension = "aesthetics";
  let lowestVal = 101;
  for (const [dim, val] of entries) {
    if (val < lowestVal) {
      lowestVal = val;
      lowestDim = dim;
    }
  }

  const passed = overall >= threshold && lowestVal >= 55;
  if (passed) {
    return {
      scores,
      overall,
      passed: true,
      rootCause: "none",
      repairStrategy: "各项指标达标，可直接交付可编辑工程",
    };
  }

  const causeMap: Record<QualityDimension, { cause: FailureRootCause; strategy: string }> = {
    typographyClarity: {
      cause: "typography",
      strategy: "底图保持不变，由画布原生文字图层替换模糊文字区域",
    },
    semanticAlignment: {
      cause: "subject",
      strategy: "保留构图与色调，补充主体缺失特征并局部重绘",
    },
    consistency: {
      cause: "style",
      strategy: "重新注入项目视觉规范与参考图锚点，对齐品牌风格",
    },
    aesthetics: {
      cause: "composition",
      strategy: "优化主视觉留白与光影对比，调整构图重心",
    },
    deliverableIntegrity: {
      cause: "spatial",
      strategy: "检查画幅裁切与图层边界，扩展边缘留白",
    },
  };

  return {
    scores,
    overall,
    passed: false,
    rootCause: causeMap[lowestDim].cause,
    repairStrategy: causeMap[lowestDim].strategy,
  };
}

/**
 * 将 VLM 单次视觉质检结果映射为 5 维质量评估与根因归因，避免盲目整图重抽。
 */
export function evaluateVisionCritique(
  critique: { score: number; passed: boolean; issues: string[] },
  hasBrandAnchor = false,
): MultiDimEvaluation {
  const base = Math.max(0, Math.min(100, Math.round(critique.score)));
  const joined = critique.issues.join(" ").toLowerCase();

  const penalty = (patterns: RegExp[]) => (patterns.some((re) => re.test(joined)) ? 22 : 0);

  const scores: Record<QualityDimension, number> = {
    aesthetics: Math.max(20, base - penalty([/构图|留白|光影|杂乱|模糊|layout|composition|blur/])),
    semanticAlignment: Math.max(20, base - penalty([/主体|缺失|偏离|语义|动作|subject|missing|mismatch/])),
    typographyClarity: Math.max(20, base - penalty([/文字|水印|乱码|排版|字体|text|watermark|typo/])),
    consistency: Math.min(
      100,
      Math.max(
        20,
        base - penalty([/画风|风格|颜色|角色|一致|style|color|consistency/]) + (hasBrandAnchor ? 4 : 0),
      ),
    ),
    deliverableIntegrity: Math.max(20, base - penalty([/裁切|边缘|畸形|手指|比例|crop|deform|ratio/])),
  };

  return evaluateDimensions(scores, critique.passed ? 68 : 75);
}
