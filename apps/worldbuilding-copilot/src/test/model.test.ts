import { describe, expect, it } from "vitest";
import { canon, entry, migrateLegacyProject, project, snapshot } from "../model";

describe("底稿快照", () => {
  it("版本追加并保留条目", () => {
    const p = project("潮汐", "一句话", "奇幻");
    const e = entry("按潮月计时。", "世界规则");
    e.status = "已锁定";
    p.entries.push(e);
    snapshot(p, [e]);
    expect(p.versions).toHaveLength(1);
    expect(canon(p)[0].title).toBe("按潮月计时。");
  });
});

describe("旧版深色工作台数据迁移", () => {
  it("把英文状态、references、infoGaps 与 tbds 归一化", () => {
    const legacy = {
      schemaVersion: 1,
      id: "old",
      name: "旧项目",
      pitch: "一句话",
      genre: "奇幻",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
      entries: [
        {
          id: "e1",
          title: "潮汐历法",
          body: "按潮月计时。",
          category: "世界规则",
          status: "pending",
          checks: [{ kind: "contradiction", text: "可能冲突" }],
          cause: "",
          effect: "",
          scope: "",
          failure: "",
          example: "",
          risks: [],
          relations: [],
          payoff: { passive: true, defensiveOnly: false, restrictsMore: false, note: "" },
        },
      ],
      issues: [
        {
          id: "i1",
          entryId: "e1",
          title: "换算误差",
          description: "未说明误差",
          status: "pending",
          resolution: "",
        },
      ],
      versions: [],
      messages: [{ id: "m1", role: "author", text: "你好", createdAt: "" }],
      references: [
        {
          id: "r1",
          text: "参考原文内容",
          fileName: "参考.txt",
          format: "txt",
          chars: 6,
          profile: { methods: ["方法"], excerpts: [], terms: [] },
        },
      ],
      tbds: [{ id: "t1", entryId: "e1", question: "要不要闰潮月？", note: "" }],
      infoGaps: [{ knower: "阿岑", knowledge: "改道", state: "unknown", source: "亲见" }],
    };
    const migrated = migrateLegacyProject(legacy);
    expect(migrated.reference).toBe("参考原文内容");
    expect(migrated.filename).toBe("参考.txt");
    expect(migrated.entries[0].status).toBe("待确认");
    expect(migrated.entries[0].checks[0].kind).toBe("矛盾检查");
    expect(migrated.entries[0].risks).toContain("主角被逼着走");
    expect(migrated.issues.some((i) => i.text.includes("未说明误差"))).toBe(true);
    expect(migrated.issues.some((i) => i.status === "待定" && i.text.includes("闰潮月"))).toBe(true);
    expect(migrated.ledger[0]).toMatchObject({ who: "阿岑", state: "不知道" });
    expect(migrated.messages[0].role).toBe("作者");
    expect(migrated.referenceProfile?.methods).toEqual(["方法"]);
  });
});
