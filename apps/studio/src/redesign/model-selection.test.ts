import { describe, expect, it } from "vitest";
import { modelSelectionForThread, reconcileChatModelSelection } from "./model-selection";

describe("modelSelectionForThread", () => {
  it("restores a conversation's saved model when it is available", () => {
    expect(modelSelectionForThread("model-a", ["model-a", "model-b"], "model-b"))
      .toEqual({ model: "model-a", source: "explicit" });
  });

  it("uses the latest default when the saved conversation model was removed", () => {
    expect(modelSelectionForThread("removed-model", ["model-b"], "model-b"))
      .toEqual({ model: "model-b", source: "default" });
  });

  it("uses the default for a conversation without a saved model", () => {
    expect(modelSelectionForThread(null, ["model-b"], "model-b"))
      .toEqual({ model: "model-b", source: "default" });
  });
});

describe("reconcileChatModelSelection", () => {
  it("keeps an explicitly selected model while it remains available", () => {
    expect(reconcileChatModelSelection(
      { model: "model-a", source: "explicit" },
      ["model-a", "model-b"],
      "model-b",
    )).toEqual({ model: "model-a", source: "explicit" });
  });

  it("follows the latest primary model when the selection is still default", () => {
    expect(reconcileChatModelSelection(
      { model: "model-a", source: "default" },
      ["model-a", "model-b"],
      "model-b",
    )).toEqual({ model: "model-b", source: "default" });
  });

  it("falls back to the latest primary model when the explicit model disappears", () => {
    expect(reconcileChatModelSelection(
      { model: "deleted-model", source: "explicit" },
      ["model-b"],
      "model-b",
    )).toEqual({ model: "model-b", source: "default" });
  });

  it("uses the built-in fallback when the backend has no primary model", () => {
    expect(reconcileChatModelSelection(
      { model: "deleted-model", source: "explicit" },
      [],
      " ",
    )).toEqual({ model: "auto/glm-5.3-flash", source: "default" });
  });
});
