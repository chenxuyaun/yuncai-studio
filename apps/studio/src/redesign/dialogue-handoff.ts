export interface DialogueHandoffContext {
  threadId?: string;
  projectId?: string;
  workKey?: string;
  prompt?: string;
  skillId?: string;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function normalizeDialogueHandoff(value: unknown): DialogueHandoffContext | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const context = value as Record<string, unknown>;
  const normalized: DialogueHandoffContext = {
    threadId: nonEmptyString(context.threadId) ?? nonEmptyString(context.sessionId) ?? nonEmptyString(context.workId),
    projectId: nonEmptyString(context.projectId),
    workKey: nonEmptyString(context.workKey),
    prompt: nonEmptyString(context.prompt),
    skillId: nonEmptyString(context.skillId),
  };
  return Object.values(normalized).some(Boolean) ? normalized : null;
}
