import { beforeEach, describe, expect, it } from "vitest";
import {
  addPptRevision,
  buildPptRecoveryDump,
  deletePptProject,
  emptyPptDraft,
  getPptProject,
  handdrawRunSchema,
  listPptProjects,
  newPptDraftId,
  PPT_PROJECTS_LIMIT,
  PPT_RECOVERY_KEY,
  pptDraftSchema,
  readActivePptProject,
  readActivePptProjectId,
  readHanddrawRun,
  readPptDraft,
  readPptStore,
  saveHanddrawRun,
  savePptDraft,
  upsertPptProject,
} from "./toolkit-storage";

/** node 环境没有 localStorage：装一个最小垫片来验证真实读写、迁移与失败路径。 */
const backing = new Map<string, string>();
let storageShim: Storage;

function installStorageShim() {
  storageShim = {
    getItem: (key: string) => backing.get(key) ?? null,
    setItem: (key: string, value: string) => void backing.set(key, value),
    removeItem: (key: string) => void backing.delete(key),
    clear: () => backing.clear(),
    key: (index: number) => [...backing.keys()][index] ?? null,
    get length() {
      return backing.size;
    },
  } as Storage;
  (globalThis as { localStorage?: unknown }).localStorage = storageShim;
}

/** 模拟配额/权限异常：只让 setItem 抛错，读取与原数据保持真实。 */
function breakWrites(makeError: () => Error): () => void {
  const original = storageShim.setItem;
  storageShim.setItem = () => {
    throw makeError();
  };
  return () => {
    storageShim.setItem = original;
  };
}

function quotaError(): Error {
  const error = new Error("The quota has been exceeded.");
  error.name = "QuotaExceededError";
  return error;
}

beforeEach(() => {
  backing.clear();
  installStorageShim();
});

describe("handdrawRunSchema", () => {
  const plan = {
    headline: "旧书交换日",
    subtitle: "",
    scene: "两个人在窗边交换书本",
    styleId: "FB-007",
    layoutId: "SC-001",
    colorId: "natural",
    ratio: "3:4",
  };

  it("旧版记录（无 projectId/linkError）仍可解析，归属视为未归档", () => {
    const parsed = handdrawRunSchema.parse({ id: "job-1", demo: false, plan });
    expect(parsed.projectId ?? null).toBeNull();
    expect(parsed.documentId).toBeUndefined();
  });

  it("非法任务 ID 或缺失 demo 被拒绝", () => {
    expect(handdrawRunSchema.safeParse({ id: "", demo: true }).success).toBe(false);
    expect(handdrawRunSchema.safeParse({ id: "job-1" }).success).toBe(false);
  });

  it("读写往返保留任务 ID、工程 ID 与项目归属", () => {
    saveHanddrawRun({ id: "job-9", demo: false, plan, documentId: "doc-cover-job-9", projectId: "wsp-1" });
    const run = readHanddrawRun();
    expect(run?.id).toBe("job-9");
    expect(run?.documentId).toBe("doc-cover-job-9");
    expect(run?.projectId).toBe("wsp-1");
  });

  it("损坏的 JSON 与缺 id 的记录按无运行处理", () => {
    backing.set("saios:toolkit:handdraw-job", "{oops");
    expect(readHanddrawRun()).toBeNull();
    backing.set("saios:toolkit:handdraw-job", JSON.stringify({ demo: true }));
    expect(readHanddrawRun()).toBeNull();
  });

  it("写入失败返回 false（调用方可提示记录未保存）", () => {
    const restore = breakWrites(quotaError);
    expect(saveHanddrawRun({ id: "job-1", demo: false })).toBe(false);
    restore();
    expect(readHanddrawRun()).toBeNull();
  });
});

describe("pptDraftSchema", () => {
  it("旧版草稿（无 draftId/projectId）向后兼容", () => {
    const legacy = { brief: "给新客户的提案", count: 6, outline: null, deck: null };
    const parsed = pptDraftSchema.parse(legacy);
    expect(parsed.draftId).toBeUndefined();
    expect(parsed.projectId ?? null).toBeNull();
  });

  it("读写往返保留草稿 ID 与归属项目", () => {
    const draft = { ...emptyPptDraft(), draftId: newPptDraftId(1700000000000), projectId: "wsp-2", brief: "春活动提案" };
    const result = savePptDraft(draft);
    expect(result.ok).toBe(true);
    const loaded = readPptDraft();
    expect(loaded.draftId).toBe(draft.draftId);
    expect(loaded.projectId).toBe("wsp-2");
    expect(loaded.brief).toBe("春活动提案");
  });

  it("空草稿读取返回默认值", () => {
    expect(readPptDraft()).toEqual(emptyPptDraft());
  });
});

describe("PPT 多工程（Phase 5）", () => {
  const content = (title: string) => ({
    brief: `${title} 的需求`,
    count: 6,
    outline: { title, pages: [
      { title: "封面", focus: "开场" },
      { title: "方案", focus: "重点" },
      { title: "计划", focus: "落地" },
    ] },
    deck: null,
  });

  it("savePptDraft 以 draftId 落库并设为活动工程，可切换", () => {
    expect(savePptDraft({ ...emptyPptDraft(), draftId: "ppt-a", ...content("工程A") }).ok).toBe(true);
    expect(savePptDraft({ ...emptyPptDraft(), draftId: "ppt-b", ...content("工程B") }).ok).toBe(true);
    expect(listPptProjects().map((p) => p.draftId)).toEqual(["ppt-b", "ppt-a"]);
    expect(readActivePptProject()?.draftId).toBe("ppt-b");
    // 读回旧工程
    expect(getPptProject("ppt-a")?.outline?.title).toBe("工程A");
  });

  it("同一 draftId 重复保存是更新而不是新增（防重复工程）", () => {
    savePptDraft({ ...emptyPptDraft(), draftId: "ppt-a", ...content("工程A") });
    savePptDraft({ ...emptyPptDraft(), draftId: "ppt-a", ...content("工程A改") });
    expect(listPptProjects()).toHaveLength(1);
    expect(getPptProject("ppt-a")?.outline?.title).toBe("工程A改");
  });

  it("两个同名工程按 ID 独立保存", () => {
    savePptDraft({ ...emptyPptDraft(), draftId: "ppt-a", ...content("同名提案") });
    savePptDraft({ ...emptyPptDraft(), draftId: "ppt-b", ...content("同名提案") });
    expect(listPptProjects()).toHaveLength(2);
    expect(getPptProject("ppt-a")?.brief).toContain("同名提案");
    expect(getPptProject("ppt-b")?.brief).toContain("同名提案");
  });

  it("旧单份草稿迁移为工程，核验成功后才清除旧键（可重复运行）", () => {
    backing.set("saios:toolkit:presentation", JSON.stringify({
      brief: "旧草稿需求", count: 6, outline: null, deck: null, draftId: "ppt-legacy", projectId: "wsp-1",
    }));
    expect(listPptProjects().map((p) => p.draftId)).toEqual(["ppt-legacy"]);
    expect(backing.has("saios:toolkit:presentation")).toBe(false);
    // 再跑一次迁移：无事发生，不产生重复工程
    expect(listPptProjects()).toHaveLength(1);
    expect(readActivePptProject()?.draftId).toBe("ppt-legacy");
    expect(getPptProject("ppt-legacy")?.projectId).toBe("wsp-1");
  });

  it("旧草稿损坏时保留旧键并给出恢复线索，不静默丢弃", () => {
    backing.set("saios:toolkit:presentation", "{oops");
    const snapshot = readPptStore();
    expect(snapshot.projects).toHaveLength(0);
    expect(snapshot.issue?.kind).toBe("legacy-invalid");
    expect(backing.get("saios:toolkit:presentation")).toBe("{oops");
    expect(backing.has(PPT_RECOVERY_KEY)).toBe(true);
    // 空内容旧键：不导入，可安全清理
    backing.clear();
    backing.set("saios:toolkit:presentation", JSON.stringify({ brief: "", count: 6, outline: null, deck: null }));
    expect(listPptProjects()).toHaveLength(0);
    expect(backing.has("saios:toolkit:presentation")).toBe(false);
  });

  it("迁移写入失败时保留旧稿；恢复后重复迁移仍只有一份", () => {
    backing.set("saios:toolkit:presentation", JSON.stringify({
      brief: "中断的旧稿", count: 6, outline: null, deck: null, draftId: "ppt-legacy",
    }));
    const restore = breakWrites(quotaError);
    const failed = readPptStore();
    expect(failed.projects).toHaveLength(0);
    expect(failed.issue?.kind).toBe("legacy-write-failed");
    expect(backing.has("saios:toolkit:presentation")).toBe(true);
    restore();

    expect(listPptProjects().map((p) => p.draftId)).toEqual(["ppt-legacy"]);
    expect(backing.has("saios:toolkit:presentation")).toBe(false);
    // 成功迁移后再次访问（以及手工重放迁移源）都不会产生第二份
    backing.set("saios:toolkit:presentation", JSON.stringify({
      brief: "中断的旧稿", count: 6, outline: null, deck: null, draftId: "ppt-legacy",
    }));
    expect(listPptProjects()).toHaveLength(1);
    expect(backing.has("saios:toolkit:presentation")).toBe(false);
  });

  it("配额写满时明确失败，当前稿可重试且原工程仍可打开", () => {
    savePptDraft({ ...emptyPptDraft(), draftId: "ppt-a", ...content("工程A") });
    const restore = breakWrites(quotaError);
    const failed = savePptDraft({ ...emptyPptDraft(), draftId: "ppt-a", brief: "改到一半的内容", count: 6, outline: null, deck: null });
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.code).toBe("STORAGE_QUOTA");
    // 旧值没有被半截覆盖
    expect(getPptProject("ppt-a")?.outline?.title).toBe("工程A");
    expect(readPptDraft().brief).toContain("工程A");
    restore();
    // 重试成功
    expect(savePptDraft({ ...emptyPptDraft(), draftId: "ppt-a", brief: "改到一半的内容", count: 6, outline: null, deck: null }).ok).toBe(true);
    expect(getPptProject("ppt-a")?.brief).toBe("改到一半的内容");
  });

  it("保存第 41 个工程时拒绝新增，第 1 个工程仍在", () => {
    const created: string[] = [];
    for (let i = 0; i < PPT_PROJECTS_LIMIT; i += 1) {
      const id = `ppt-${i + 1}`;
      const result = savePptDraft({ ...emptyPptDraft(), draftId: id, ...content(`工程${i + 1}`) });
      expect(result.ok).toBe(true);
      created.push(id);
    }
    expect(listPptProjects()).toHaveLength(PPT_PROJECTS_LIMIT);

    const overflow = savePptDraft({ ...emptyPptDraft(), draftId: "ppt-overflow", ...content("第 41 份") });
    expect(overflow.ok).toBe(false);
    if (!overflow.ok) expect(overflow.code).toBe("PROJECT_LIMIT");
    const projects = listPptProjects();
    expect(projects).toHaveLength(PPT_PROJECTS_LIMIT);
    expect(projects.some((p) => p.draftId === created[0])).toBe(true);
    expect(projects.some((p) => p.draftId === "ppt-overflow")).toBe(false);
  });

  it("工程库 JSON 损坏时不覆盖原值，并可导出恢复文件", () => {
    backing.set("yuncai.presentation.projects.v1", "{broken");
    const snapshot = readPptStore();
    expect(snapshot.issue?.kind).toBe("corrupt");
    expect(snapshot.projects).toHaveLength(0);
    const failed = savePptDraft({ ...emptyPptDraft(), draftId: "ppt-new", brief: "新内容" });
    expect(failed.ok).toBe(false);
    expect(backing.get("yuncai.presentation.projects.v1")).toBe("{broken");
    const dump = JSON.parse(buildPptRecoveryDump()) as { raw: Record<string, string | null> };
    expect(dump.raw.projects).toBe("{broken");
    expect(dump.raw.recoveryBackup).toBe("{broken");
  });

  it("活动工程指针失效时回退到最近工程并修复指针", () => {
    savePptDraft({ ...emptyPptDraft(), draftId: "ppt-a", ...content("工程A") });
    savePptDraft({ ...emptyPptDraft(), draftId: "ppt-b", ...content("工程B") });
    backing.set("yuncai.presentation.active.v1", JSON.stringify("ppt-gone"));
    const snapshot = readPptStore();
    expect(snapshot.issue?.kind).toBe("pointer-invalid");
    expect(readActivePptProject()?.draftId).toBe("ppt-b");
    expect(readActivePptProjectId()).toBe("ppt-b");
  });

  it("版本快照递增、超上限丢最旧、恢复内容正确", () => {
    savePptDraft({ ...emptyPptDraft(), draftId: "ppt-a", ...content("工程A") });
    upsertPptProject({ ...content("工程A改"), draftId: "ppt-a" });
    for (let i = 0; i < 14; i += 1) {
      addPptRevision("ppt-a", `第${i}次`);
    }
    const project = getPptProject("ppt-a")!;
    expect(project.revisions).toHaveLength(12);
    expect(project.revisions[0].rev).toBe(3);
    const restored = { ...project, ...project.revisions[0].snapshot };
    expect(restored.outline?.title).toBe("工程A改");
  });

  it("删除工程并清理活动指针", () => {
    savePptDraft({ ...emptyPptDraft(), draftId: "ppt-a", ...content("工程A") });
    savePptDraft({ ...emptyPptDraft(), draftId: "ppt-b", ...content("工程B") });
    expect(deletePptProject("ppt-b").ok).toBe(true);
    expect(listPptProjects().map((p) => p.draftId)).toEqual(["ppt-a"]);
    expect(readActivePptProject()?.draftId).toBe("ppt-a");
  });

  it("readPptDraft 是活动工程的视图（兼容旧调用方）", () => {
    savePptDraft({ ...emptyPptDraft(), draftId: "ppt-a", ...content("工程A") });
    expect(readPptDraft().draftId).toBe("ppt-a");
    expect(readPptDraft().brief).toContain("工程A");
  });
});
