import { describe, expect, it } from "vitest";
import { evaluateDimensions } from "./multi-eval";
import { runTaskGraph, type TaskGraphState } from "./task-graph";
import { ToolRegistry } from "./tool-registry";

describe("AGI-ready Kernel Benchmark Suite", () => {
  it("resumes checkpointed DAG without re-executing completed nodes", async () => {
    const executed: string[] = [];
    const ac = new AbortController();
    const reg = new ToolRegistry(10)
      .register({
        name: "step.plan",
        domain: "image",
        description: "规划",
        costWeight: 1,
        async execute(inp) {
          executed.push("plan");
          return { plan: `planned:${String(inp)}` };
        },
      })
      .register({
        name: "step.gen",
        domain: "image",
        description: "生图",
        costWeight: 1,
        async execute() {
          executed.push("gen");
          ac.abort(); // 模拟第 2 步后用户关闭/中断
          return { img: "C:\\base.png" };
        },
      })
      .register({
        name: "step.video",
        domain: "video",
        description: "送入视频",
        costWeight: 1,
        async execute() {
          executed.push("video");
          return { ok: true };
        },
      });

    const initial: TaskGraphState = {
      id: "run-bench-1",
      goal: "海报到视频",
      domain: "multimodal",
      status: "running",
      updatedAt: Date.now(),
      nodes: [
        { id: "n1", title: "规划", tool: "step.plan", dependsOn: [], input: "香水", status: "pending" },
        { id: "n2", title: "生图", tool: "step.gen", dependsOn: ["n1"], input: null, status: "pending" },
        { id: "n3", title: "视频", tool: "step.video", dependsOn: ["n2"], input: null, status: "pending" },
      ],
    };

    const checkpoints: string[] = [];
    const interrupted = await runTaskGraph(initial, reg, {
      signal: ac.signal,
      onCheckpoint: (s) => {
        checkpoints.push(JSON.stringify(s));
      },
    });
    expect(interrupted.status).toBe("aborted");
    expect(executed).toEqual(["plan", "gen"]);

    // 从最后一个检查点恢复执行：不应重跑 n1/n2，只执行 n3
    const restored = JSON.parse(checkpoints[checkpoints.length - 1]) as TaskGraphState;
    const resumed = await runTaskGraph(restored, new ToolRegistry(10).register({
      name: "step.video",
      domain: "video",
      description: "送入视频",
      costWeight: 1,
      async execute() {
        executed.push("video-resumed");
        return { ok: true };
      },
    }));
    expect(resumed.status).toBe("done");
    expect(executed).toEqual(["plan", "gen", "video-resumed"]);
  });

  it("enforces ToolRegistry cost budget", async () => {
    const reg = new ToolRegistry(2).register({
      name: "heavy",
      domain: "image",
      description: "高成本工具",
      costWeight: 2,
      async execute() {
        return "ok";
      },
    });
    expect(await reg.invoke("heavy", null)).toBe("ok");
    expect(reg.remainingBudget).toBe(0);
    await expect(reg.invoke("heavy", null)).rejects.toThrow("预算上限");
  });

  it("attributes lowest quality dimension to targeted repair strategy", () => {
    const res = evaluateDimensions({
      aesthetics: 88,
      semanticAlignment: 85,
      typographyClarity: 42,
      consistency: 80,
      deliverableIntegrity: 90,
    });
    expect(res.passed).toBe(false);
    expect(res.rootCause).toBe("typography");
    expect(res.repairStrategy).toContain("文字图层");
  });
});
