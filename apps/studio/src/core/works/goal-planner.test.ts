import { describe, expect, it } from "vitest";
import {
  buildFallbackGoalPlan,
  buildStepResumeContext,
  parseGoalPlan,
} from "./goal-planner";

describe("goal-planner", () => {
  it("parses valid AI cross-media plan JSON", () => {
    const raw = `\`\`\`json
    [
      {"title":"创建主角三视图","targetPage":"character","rationale":"防止漂移","prompt":"赛博侦探少女"},
      {"title":"生成分镜短片","targetPage":"video","rationale":"串联镜头","prompt":"雨夜追踪"}
    ]
    \`\`\``;
    const steps = parseGoalPlan(raw);
    expect(steps).not.toBeNull();
    expect(steps).toHaveLength(2);
    expect(steps![0].targetPage).toBe("character");
    expect(steps![0].mediumLabel).toBe("角色锚点");
    expect(steps![1].targetPage).toBe("video");
  });

  it("returns null on malformed output instead of pretending AI succeeded", () => {
    expect(parseGoalPlan("not json at all")).toBeNull();
    expect(parseGoalPlan("[]")).toBeNull();
  });

  it("builds deterministic fallback plan and step resume contexts", () => {
    const plan = buildFallbackGoalPlan("赛博侦探悬疑短片");
    expect(plan).toHaveLength(4);
    const ctx = buildStepResumeContext(plan[3], "proj-42");
    expect(ctx).toMatchObject({
      projectId: "proj-42",
      prompt: "赛博侦探悬疑短片",
      storyIdea: "赛博侦探悬疑短片",
    });
  });
});
