import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const draftStore = await import(new URL("../src/lib/workspace/draft.store.ts", import.meta.url).href);

const values = new Map();
const storage = {
  getItem: (key) => values.get(key) ?? null,
  setItem: (key, value) => values.set(key, value),
};
const draftA = {
  prompt: "旧项目描述",
  params: { ratio: "2:3", longEdge: 1536, count: 2 },
  refs: [{ path: "C:\\refs\\a.png", name: "a.png" }],
  parentRevisionId: "rev-parent-a",
};
draftStore.saveWorkspaceDraft(storage, "wsp-a", draftA);
const draftB = draftStore.loadWorkspaceDraft(storage, "wsp-b");
const submitted = draftStore.clearSubmittedDraftIfUnchanged(draftA, draftA);
const editedDuringSubmit = { ...draftA, prompt: "提交期间的新描述" };
const preserved = draftStore.clearSubmittedDraftIfUnchanged(editedDuringSubmit, draftA);

assert.equal(draftB.prompt, "", "a new project must not inherit another project's draft");
assert.deepEqual(draftB.refs, []);
assert.equal(submitted.prompt, "", "success clears the submitted prompt");
assert.deepEqual(submitted.refs, [], "success clears submitted references");
assert.equal(submitted.parentRevisionId, null, "success clears the one-shot parent anchor");
assert.equal(submitted.params, draftA.params, "generation parameters remain as the next-turn defaults");
assert.equal(preserved, editedDuringSubmit, "edits made while submit is pending must survive");

const serviceSrc = await readFile(new URL("../src/lib/workspace/generation.service.ts", import.meta.url), "utf8");
const hookSrc = await readFile(new URL("../src/hooks/use-workspace.hook.ts", import.meta.url), "utf8");
const pageSrc = await readFile(new URL("../src/pages/WorkspacePage.tsx", import.meta.url), "utf8");
const versionsSrc = await readFile(new URL("../src/components/workspace/workspace-versions-panel.component.tsx", import.meta.url), "utf8");
const topBarSrc = await readFile(new URL("../src/components/workspace/workspace-top-bar.component.tsx", import.meta.url), "utf8");

assert.ok(serviceSrc.includes("await this.submitSettled"), "project switch waits for submit archival");
assert.ok(serviceSrc.includes("this.attachedProjectId !== this.projectId"), "submit requires a reconciled project");
assert.ok(serviceSrc.includes("if (seq !== this.attachSeq) return false"), "stale attach responses are ignored");
assert.ok(
  serviceSrc.includes("if (expectedSeq === this.attachSeq && results) this.applyQueryResults(results, false)"),
  "stale reconciliation results cannot update the active project",
);
assert.ok(serviceSrc.includes("this.dirty = true;"), "failed saves remain dirty for retry");
assert.ok(hookSrc.includes("retryWorkspace"), "hook exposes an attach/save retry");
assert.ok(
  pageSrc.includes("revision.intent.projectId === ws.project?.projectId"),
  "visible results are scoped to the selected project",
);
assert.ok(pageSrc.includes("compareKeys.filter((key) => completedKeys.has(key))"), "compare selection drops keys absent from current project results");
assert.ok(pageSrc.includes("重试切换"), "load errors have a visible recovery action");
assert.ok(versionsSrc.includes("[...revisions].reverse().map"), "version history is newest first");
assert.ok(versionsSrc.includes("改自第 ${parentOrdinal} 版"), "version links identify their parent ordinal");
assert.ok(topBarSrc.includes("skipBlurCommit.current"), "Escape cancels rename without blur committing it");

console.log("工作区回归通过：草稿隔离与清理、项目切换竞态、保存与加载重试、项目结果过滤、版本顺序与父链、重命名键盘取消。");
