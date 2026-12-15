export type ChatModelSelectionSource = "default" | "explicit";

export interface ChatModelSelection {
  model: string;
  source: ChatModelSelectionSource;
}

export function modelSelectionForThread(
  threadModel: string | null | undefined,
  availableModelIds: readonly string[],
  primaryModel: string | null | undefined,
  fallbackModel = "auto/glm-5.3-flash",
): ChatModelSelection {
  const savedModel = threadModel?.trim();
  if (savedModel && availableModelIds.includes(savedModel)) {
    return { model: savedModel, source: "explicit" };
  }

  return {
    model: primaryModel?.trim() || fallbackModel,
    source: "default",
  };
}

export function reconcileChatModelSelection(
  current: ChatModelSelection,
  availableModelIds: readonly string[],
  primaryModel: string | null | undefined,
  fallbackModel = "auto/glm-5.3-flash",
): ChatModelSelection {
  if (current.source === "explicit" && availableModelIds.includes(current.model)) {
    return current;
  }

  return {
    model: primaryModel?.trim() || fallbackModel,
    source: "default",
  };
}
