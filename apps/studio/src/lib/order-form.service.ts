/**
 * 下单表单的纯逻辑：验收块校验、路径/轮数校验、默认工作区命名。
 *
 * 不碰 React，便于单独测试；`OrderDialog` 与 `use-order-form` 都用这里。
 */
import type { HarnessTemplate } from "./api";

/** 匹配 ```yaml acceptance 这类围栏（acceptance 可能出现在围栏信息里）。 */
export const ACCEPTANCE_FENCE = /^[ \t]*```[^\r\n]*\bacceptance\b[^\r\n]*$/im;

/** 「只插入验收块」用的模板。 */
export const ACCEPTANCE_TEMPLATE = `\n\n## 验收标准\n\n\`\`\`yaml acceptance\n# 每条验收：id 要稳定，kind 是 command / artifact\n- id: build\n  kind: command\n  cmd: npm run build\n  expect_exit: 0\n\`\`\`\n`;

/** 验收块检查：没围栏 / 没闭合 / 没有一条 `- id:` 都算有问题。 */
export function acceptanceProblem(goal: string): string | null {
  const fence = ACCEPTANCE_FENCE.exec(goal);
  if (!fence) {
    return "没有找到 ```yaml acceptance 围栏块 —— harness 会拒绝没有验收标准的订单。";
  }
  const rest = goal.slice(fence.index + fence[0].length);
  const close = /^[ \t]*```[^\r\n]*$/m.exec(rest);
  if (!close) {
    return "验收块没有闭合（缺少结尾的 ```）。";
  }
  const block = rest.slice(0, close.index);
  if (!/^\s*-\s+id\s*:/m.test(block)) {
    return "验收块里还没有条目：至少写一条 `- id: xxx` 加 kind/cmd 或 path。";
  }
  return null;
}

export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

/** `20261111-081530`：默认工作区名的后缀。 */
export function stamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

/** 从数据目录里猜用户主目录（`C:\Users\name\AppData\...` → `C:\Users\name`）。 */
export function homeFromDataDir(dataDir: string | null | undefined): string | null {
  if (!dataDir) return null;
  const match = /[A-Za-z]:\\Users\\[^\\]+/.exec(dataDir);
  return match ? match[0] : null;
}

/** 中文标题转不出 slug 时返回空串（调用方回落到时间戳）。 */
export function slugFromGoal(goal: string): string {
  const head =
    goal
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.length > 0 && !line.startsWith("#")) ?? "";
  const ascii = head
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return ascii;
}

export function isAbsoluteWorkspace(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\") || path.startsWith("/");
}

export type OrderValidation =
  | { ok: true; goal: string; workspace: string; maxRounds: number }
  | { ok: false; error: string };

/** 提交前的完整校验：正文、验收块、工作区、轮数。 */
export function validateOrder(goal: string, workspace: string, rounds: string): OrderValidation {
  const goalText = goal.trim();
  if (!goalText) return { ok: false, error: "任务正文不能为空。" };

  const acceptance = acceptanceProblem(goalText);
  if (acceptance) return { ok: false, error: acceptance };

  const cleaned = workspace.trim().replace(/[\\/]+$/, "");
  if (cleaned.includes("<") || cleaned.includes(">")) {
    return {
      ok: false,
      error: "工作区路径里还有 <用户名> 这样的占位符，请换成真实路径（例如 C:\\Users\\你\\harness-ws\\task-1）。",
    };
  }
  if (!isAbsoluteWorkspace(cleaned)) {
    return { ok: false, error: "工作区要是绝对路径，例如 C:\\Users\\你\\harness-ws\\task-1。" };
  }

  const parsedRounds = Number(rounds);
  if (!Number.isFinite(parsedRounds) || parsedRounds < 1 || parsedRounds > 8) {
    return { ok: false, error: "轮数要在 1–8 之间。" };
  }

  return { ok: true, goal: goalText, workspace: cleaned, maxRounds: Math.round(parsedRounds) };
}

/** 模板按服务端给的分类顺序分组；落在未知分类的归到「其它」，不吞掉任何一条。 */
export function groupTemplates(
  templates: HarnessTemplate[],
  categories: string[],
): { category: string; items: HarnessTemplate[] }[] {
  const groups = categories
    .map((category) => ({
      category,
      items: templates.filter((template) => template.category === category),
    }))
    .filter((group) => group.items.length > 0);
  const ungrouped = templates.filter((template) => !categories.includes(template.category));
  if (ungrouped.length > 0) {
    groups.push({ category: "其它", items: ungrouped });
  }
  return groups;
}
