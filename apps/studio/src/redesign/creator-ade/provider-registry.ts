import type { ProviderExecutionResult, ProviderSlotId } from "./contracts";

export interface ProviderRunner<TInput, TOutput> {
  id: string;
  label: string;
  timeoutMs: number;
  run: (input: TInput) => Promise<TOutput>;
}

/**
 * BYOS 可插拔能力槽位执行器（抄 Zed ACP / T3 Code 协议解耦模式）：
 * 按优先级依次尝试主槽位与备用槽位，任何超时或失败均确定性降级并如实返回降级原因，绝不无限挂起。
 */
export async function executeProviderChain<TInput, TOutput>(
  _slot: ProviderSlotId,
  input: TInput,
  runners: Array<ProviderRunner<TInput, TOutput>>,
): Promise<ProviderExecutionResult<TOutput>> {
  const startedAll = Date.now();
  const errors: string[] = [];

  for (let i = 0; i < runners.length; i += 1) {
    const runner = runners[i];
    const t0 = Date.now();
    try {
      const value = await Promise.race([
        runner.run(input),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`${runner.label} 超时（>${runner.timeoutMs}ms）`)), runner.timeoutMs),
        ),
      ]);
      return {
        ok: true,
        data: value,
        providerId: runner.id,
        degraded: i > 0,
        fallbackReason: i > 0 ? errors.join("；") : undefined,
        elapsedMs: Date.now() - t0,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`${runner.label}: ${msg}`);
    }
  }

  return {
    ok: false,
    providerId: runners[runners.length - 1]?.id ?? "none",
    degraded: true,
    fallbackReason: errors.join("；") || "未配置可用 Provider 槽位",
    elapsedMs: Date.now() - startedAll,
  };
}
