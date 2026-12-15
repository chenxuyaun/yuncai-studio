import { beforeEach, describe, expect, it } from "vitest";
import {
  createRecipeDraft,
  deleteRecipeDraft,
  listRecipeDrafts,
  resolveRecipeDraft,
  updateRecipeDraft,
} from "./workshop-drafts";

const backing = new Map<string, string>();
beforeEach(() => {
  backing.clear();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (key: string) => backing.get(key) ?? null,
    setItem: (key: string, value: string) => void backing.set(key, value),
    removeItem: (key: string) => void backing.delete(key),
  };
});

describe("配方草稿（应用=创建独立草稿）", () => {
  it("同一配方在两个项目下形成彼此独立的草稿", () => {
    const draftA = createRecipeDraft({
      recipeId: "recipe-handdraw-cover",
      projectId: "wsp-a",
      prefill: { theme: "旧书交换日，两个人在窗边交换书本，上方留标题区" },
    });
    const draftB = createRecipeDraft({
      recipeId: "recipe-handdraw-cover",
      projectId: "wsp-b",
      prefill: { theme: "旧书交换日，两个人在窗边交换书本，上方留标题区" },
    });
    expect(draftA && draftB).toBeTruthy();
    expect(draftA?.id).not.toBe(draftB?.id);
    const drafts = listRecipeDrafts({ recipeId: "recipe-handdraw-cover" });
    expect(drafts).toHaveLength(2);
    expect(drafts.map((draft) => draft.projectId).sort()).toEqual(["wsp-a", "wsp-b"]);
    // 按项目过滤互不可见
    expect(listRecipeDrafts({ recipeId: "recipe-handdraw-cover", projectId: "wsp-a" })).toHaveLength(1);
    expect(listRecipeDrafts({ recipeId: "recipe-handdraw-cover", projectId: "unarchived" })).toHaveLength(0);
  });

  it("执行后回填任务与作品锚点，状态推进（按 ID 贯穿）", () => {
    const draft = createRecipeDraft({
      recipeId: "recipe-handdraw-cover",
      projectId: null,
      prefill: { theme: "旧书交换日" },
    });
    expect(draft?.status).toBe("draft");
    const submitted = updateRecipeDraft(draft!.id, { status: "submitted", refs: { taskId: "job-77" } });
    expect(submitted?.status).toBe("submitted");
    expect(submitted?.refs?.taskId).toBe("job-77");
    const archived = updateRecipeDraft(draft!.id, {
      status: "archived",
      refs: { workKey: "image-studio:doc-cover-job-77" },
    });
    expect(archived?.refs?.workKey).toBe("image-studio:doc-cover-job-77");
    expect(archived?.refs?.taskId).toBe("job-77");
    expect(resolveRecipeDraft(draft!.id)?.status).toBe("archived");
  });

  it("PPT 配方草稿携带 brief 并可绑定 pptDraftId", () => {
    const draft = createRecipeDraft({
      recipeId: "recipe-client-proposal",
      projectId: "wsp-a",
      prefill: { brief: "给新客户做一份产品介绍提案" },
    });
    expect(draft?.prefill.brief).toContain("产品介绍提案");
    const bound = updateRecipeDraft(draft!.id, { refs: { pptDraftId: "ppt-draft-abc" } });
    expect(bound?.refs?.pptDraftId).toBe("ppt-draft-abc");
    expect(listRecipeDrafts({ toolId: "proposal-ppt" })).toHaveLength(1);
  });

  it("未知配方或非法记录被拒绝", () => {
    expect(createRecipeDraft({ recipeId: "recipe-nope", projectId: null, prefill: {} })).toBeNull();
    backing.set("yuncai.workshop.recipe-drafts.v1", "{oops");
    expect(listRecipeDrafts()).toEqual([]);
  });

  it("删除配方草稿", () => {
    const draft = createRecipeDraft({ recipeId: "recipe-quote", projectId: null, prefill: {} });
    expect(deleteRecipeDraft(draft!.id)).toHaveLength(0);
  });
});
