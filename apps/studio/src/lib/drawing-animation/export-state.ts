/**
 * 绘制动画的保存/关联状态决策（纯函数，便于回归测试）。
 *
 * 关键约束：
 * - 导出成功但工程保存失败：成片仍可播放，提供「重试保存工程」；
 * - 工程保存成功但项目关联失败：工程与成片都已保存，提供「重试关联」，且重试只用同一份成片；
 * - 重试保存成功后若关联再次失败，不能显示「关联完成」；
 * - 任何状态只要手上有成片路径，都必须保留「播放成片」入口。
 */

export interface DrawingNotice {
  kind: "ok" | "warn" | "error";
  title: string;
  detail?: string;
  outputPath?: string;
  retry?: "link" | "save";
}

export function saveResultNotice(input: {
  mode: "save" | "export";
  outputPath?: string;
  linkOk: boolean;
  linkError?: string;
  indexWarning?: string | null;
}): DrawingNotice {
  if (!input.linkOk) {
    return {
      kind: "warn",
      title: input.mode === "export" ? "视频已生成，工程关联失败" : "工程已保存，但项目关联失败",
      detail: `${input.linkError ?? "后端未确认"}。工程与成片都已保存，可重试关联；重试不会重新渲染。`,
      outputPath: input.outputPath,
      retry: "link",
    };
  }
  if (input.indexWarning) {
    return {
      kind: "warn",
      title: "工程已保存（列表索引更新失败，重新打开会自动修复）",
      detail: input.indexWarning,
      outputPath: input.outputPath,
    };
  }
  return {
    kind: "ok",
    title: input.mode === "export" ? "视频已生成，工程与项目关联已保存" : "工程已保存",
    detail: input.outputPath,
    outputPath: input.outputPath,
  };
}

export function retryLinkNotice(input: { outputPath?: string; ok: boolean; error?: string }): DrawingNotice {
  if (input.ok) {
    return {
      kind: "ok",
      title: input.outputPath ? "视频已生成，工程与项目关联已修复" : "项目关联已修复",
      detail: input.outputPath,
      outputPath: input.outputPath,
    };
  }
  return {
    kind: "warn",
    title: "关联仍然失败",
    detail: `${input.error ?? "后端未确认"}。可稍后重试；工程与成片不受影响。`,
    outputPath: input.outputPath,
    retry: "link",
  };
}

/**
 * 重试保存工程后的状态：只有「保存成功且关联成功」才是完成；
 * 保存成功但关联失败返回 warn + retry link；保存失败返回 null（保留原 error 与重试按钮）。
 */
export function retrySaveNotice(input: {
  outputPath?: string;
  saveOk: boolean;
  linkOk?: boolean;
  linkError?: string;
}): DrawingNotice | null {
  if (!input.saveOk) return null;
  if (!input.linkOk) {
    return {
      kind: "warn",
      title: "视频已生成，工程关联失败",
      detail: `${input.linkError ?? "后端未确认"}。工程已保存、成片可播放，可重试关联。`,
      outputPath: input.outputPath,
      retry: "link",
    };
  }
  return {
    kind: "ok",
    title: "工程已保存，成片关联完成",
    detail: input.outputPath,
    outputPath: input.outputPath,
  };
}
