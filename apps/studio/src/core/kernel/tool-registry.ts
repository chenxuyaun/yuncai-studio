/**
 * 统一工具注册表（核心 04 · 工具使用与环境交互系统）：
 * 将图像、文档、记忆、视频交接等能力抽象为带预算计数与 Schema 的统一 Tool，
 * 由智能内核与任务图统一调度，不直接暴露给终端用户。
 */

export type ToolDomain = "image" | "document" | "memory" | "novel" | "video";

export type RegisteredTool<TInput = unknown, TOutput = unknown> = {
  name: string;
  domain: ToolDomain;
  description: string;
  costWeight: number;
  execute: (input: TInput, ctx: { signal?: AbortSignal }) => Promise<TOutput>;
};

export class ToolRegistry {
  private readonly tools = new Map<string, RegisteredTool<unknown, unknown>>();
  private callsUsed = 0;
  private readonly maxCalls: number;

  constructor(maxCalls = 12) {
    this.maxCalls = Math.max(1, maxCalls);
  }

  register<TInput, TOutput>(tool: RegisteredTool<TInput, TOutput>): this {
    this.tools.set(tool.name, tool as RegisteredTool<unknown, unknown>);
    return this;
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  list(): { name: string; domain: ToolDomain; description: string }[] {
    return [...this.tools.values()].map((t) => ({
      name: t.name,
      domain: t.domain,
      description: t.description,
    }));
  }

  get remainingBudget(): number {
    return Math.max(0, this.maxCalls - this.callsUsed);
  }

  async invoke<TInput, TOutput>(
    name: string,
    input: TInput,
    signal?: AbortSignal,
  ): Promise<TOutput> {
    if (signal?.aborted) {
      throw new Error("任务已被用户中止");
    }
    const tool = this.tools.get(name);
    if (!tool) {
      throw new Error(`未注册的工具：${name}`);
    }
    const nextCost = this.callsUsed + tool.costWeight;
    if (nextCost > this.maxCalls) {
      throw new Error(`已达工具调用预算上限（${this.callsUsed}/${this.maxCalls}），停止调用「${name}」`);
    }
    this.callsUsed = nextCost;
    return (await tool.execute(input, { signal })) as TOutput;
  }
}
