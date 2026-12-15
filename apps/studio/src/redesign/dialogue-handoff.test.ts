import { describe, expect, it } from "vitest";
import { normalizeDialogueHandoff } from "./dialogue-handoff";

describe("dialogue workspace handoff", () => {
  it("normalizes legacy session aliases and keeps project, work, prompt, and skill context", () => {
    expect(normalizeDialogueHandoff({
      sessionId: " thread-1 ",
      projectId: "project-1",
      workKey: "character:hero",
      prompt: "  帮我完善角色弧光  ",
      skillId: "story-planner",
    })).toEqual({
      threadId: "thread-1",
      projectId: "project-1",
      workKey: "character:hero",
      prompt: "帮我完善角色弧光",
      skillId: "story-planner",
    });
  });

  it("prefers the explicit thread ID and rejects empty or malformed contexts", () => {
    expect(normalizeDialogueHandoff({ threadId: "new", sessionId: "old" })?.threadId).toBe("new");
    expect(normalizeDialogueHandoff({ prompt: "  " })).toBeNull();
    expect(normalizeDialogueHandoff(null)).toBeNull();
    expect(normalizeDialogueHandoff(["thread"])).toBeNull();
  });
});
