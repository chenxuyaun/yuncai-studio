/**
 * 拟人助理 M1 的计划模型（纯数据，不碰 React / DOM）。
 *
 * 设计口径：技能先产出「计划项」再执行——计划项带影响面、风险级和参数问题，
 * 用户确认后才会真的调用 Tauri/Harness。这样「先列计划、再受控执行」是同一条数据流，
 * 也方便 node 侧直接断言（不依赖浏览器）。
 */

/** 首版 5 个技能 + 导出（导出是可选收尾，风险最高）。 */
export type SkillId =
  | "image.generate"
  | "image.edit"
  | "canvas.organize"
  | "video.compose"
  | "harness.task"
  | "file.export";

/** 风险级：read 直接跑；write 先展示计划；destructive 必须明确确认影响范围。 */
export type SkillRisk = "read" | "write" | "destructive";

export interface SkillRequest {
  skill: SkillId;
  args: Record<string, unknown>;
}

export interface PlanItem {
  /** 步骤 id（step-1 起），执行顺序即数组顺序。 */
  id: string;
  skill: SkillId;
  /** 一句话动作（给计划列表和语音播报）。 */
  title: string;
  /** 更具体的人话摘要（参数、结果预期）。 */
  summary: string;
  /** 影响面：会改哪些文件/节点/任务，确认时展示。 */
  affects: string[];
  risk: SkillRisk;
  /** 这一步是否需要用户明确确认。 */
  needsConfirm: boolean;
  args: Record<string, unknown>;
  /** 预计耗时/费用（不能算就明确写「未知」，不编数字）。 */
  estimate: string;
  /** 参数问题（非空 = 这一步不可执行，必须如实展示，不能静默跳过）。 */
  problems: string[];
}

export interface Plan {
  /** 计划身份：审计/恢复按它关联（不靠数组下标或显示名）。 */
  planId: string;
  /** 任务身份：一次用户目标对应一个 taskId，重试/恢复都沿用。 */
  taskId: string;
  /** 计划版本：用户改参数后递增。 */
  version: number;
  /** 创建时间（毫秒）。 */
  createdAt: number;
  items: PlanItem[];
  /** 全部步骤参数都成立才为 true。 */
  executable: boolean;
  /** 计划里是否有需要确认的步骤。 */
  needsConfirm: boolean;
  /** 计划里是否有 destructive 步骤。 */
  destructive: boolean;
}
