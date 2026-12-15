/**
 * 协作模式模板。
 *
 * 来自 Codeg 多智能体文档的协作模式：扇出 / 接力 / 第二意见（建+审） /
 * 评审团 / 专才。点选后把对应 pipeline spec 填进可编辑 JSON 文本框，
 * 由 CollabPage 调 startPipeline(spec, {}) 真正启动。
 *
 * node spec 沿用 harness 现有格式（见 harness-pipelines.component.tsx 的 TEMPLATE）：
 * { id, role, depends_on?, goal }，role 用 planner / executor / reviewer。
 */
export type ModeId = "fanout" | "relay" | "second-opinion" | "jury" | "specialist";

export interface CollabMode {
  id: ModeId;
  label: string;
  summary: string;
  detail: string;
  spec: unknown;
}

function spec(id: string, goal: string, nodes: unknown[]): unknown {
  return { id, goal, max_rounds: 2, nodes };
}

export const COLLAB_MODES: CollabMode[] = [
  {
    id: "fanout",
    label: "扇出",
    summary: "并行派给多个子智能体，各自拿回结果再汇总",
    detail: "交接不阻塞：主导智能体拿到任务句柄后立刻继续，可同时扇出多个自成一体的子任务。",
    spec: spec(
      "collab-fanout",
      "把三件互相独立的事同时派出去，各自拿回结果",
      [
        { id: "plan", role: "planner", goal: "列出 3 个互相独立的子任务，写进 collab/plan.md" },
        { id: "impl-a", role: "executor", depends_on: ["plan"], goal: "子任务 A：写结论到 collab/a.md" },
        { id: "impl-b", role: "executor", depends_on: ["plan"], goal: "子任务 B：写结论到 collab/b.md" },
        { id: "impl-c", role: "executor", depends_on: ["plan"], goal: "子任务 C：写结论到 collab/c.md" },
        { id: "review", role: "reviewer", depends_on: ["impl-a", "impl-b", "impl-c"], goal: "汇总三份结果，只读复核后写 collab/review.md" },
      ],
    ),
  },
  {
    id: "relay",
    label: "接力",
    summary: "一个接一个串起来，每一步等上一步交付",
    detail: "plan → impl → review 的经典链：每个节点 depends_on 前一个，依赖通过后自动启动。",
    spec: spec(
      "collab-relay",
      "接力：计划完交给实现，实现完交给复核",
      [
        { id: "plan", role: "planner", goal: "写 3 行计划到 collab/plan.md" },
        { id: "impl", role: "executor", depends_on: ["plan"], goal: "按计划实现，写进 collab/impl.md" },
        { id: "review", role: "reviewer", depends_on: ["impl"], goal: "只读复核，写结论到 collab/review.md" },
      ],
    ),
  },
  {
    id: "second-opinion",
    label: "第二意见",
    summary: "建 + 审：一个智能体产出，另一个独立复核",
    detail: "让审查者冷启动、只看得到任务文本，避免被实现者的思路带着走。",
    spec: spec(
      "collab-second-opinion",
      "建 + 审：实现与独立复核分给两个智能体",
      [
        { id: "impl", role: "executor", goal: "实现需求，写进 collab/impl.md" },
        { id: "audit", role: "reviewer", depends_on: ["impl"], goal: "独立复核 collab/impl.md，指出问题并写进 collab/audit.md" },
      ],
    ),
  },
  {
    id: "jury",
    label: "评审团",
    summary: "多个评审并行给结论，再由主导收敛",
    detail: "多个评审者同时看同一份产出，主导智能体收集不同意见后定稿。",
    spec: spec(
      "collab-jury",
      "评审团：多方评审并行，最后收敛",
      [
        { id: "impl", role: "executor", goal: "产出候选方案，写进 collab/impl.md" },
        { id: "judge-a", role: "reviewer", depends_on: ["impl"], goal: "评审视角 A，写进 collab/judge-a.md" },
        { id: "judge-b", role: "reviewer", depends_on: ["impl"], goal: "评审视角 B，写进 collab/judge-b.md" },
        { id: "judge-c", role: "reviewer", depends_on: ["impl"], goal: "评审视角 C，写进 collab/judge-c.md" },
        { id: "verdict", role: "reviewer", depends_on: ["judge-a", "judge-b", "judge-c"], goal: "综合三份意见收敛出结论，写 collab/verdict.md" },
      ],
    ),
  },
  {
    id: "specialist",
    label: "专才",
    summary: "按专长分派（前端 / 后端 / 测试 / 文档）",
    detail: "@ 点名专才是最可靠的触发；把工作流程封装成 /command 技能可复用。",
    spec: spec(
      "collab-specialist",
      "专才分工：每个子任务点名一个专长智能体",
      [
        { id: "frontend", role: "executor", goal: "@frontend：实现界面，指向真实文件 apps/studio/src/App.tsx" },
        { id: "backend", role: "executor", goal: "@backend：实现接口，指向真实文件 apps/studio/src/lib/api.ts" },
        { id: "test", role: "reviewer", depends_on: ["frontend", "backend"], goal: "@test：复核两侧改动并写结论" },
      ],
    ),
  },
];

/** 模式说明卡（无流水线时展示理念）。 */
export const MODE_CARDS = COLLAB_MODES.map((mode) => ({
  id: mode.id,
  label: mode.label,
  summary: mode.summary,
}));

export function specToText(value: unknown): string {
  return JSON.stringify(value, null, 2);
}
