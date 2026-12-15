import type { CraftReport } from "./craft";
import type { ReferenceProfile } from "./novel";
export const categories = [
  "世界规则",
  "势力",
  "地点",
  "系统",
  "人物",
  "剧情线",
  "术语",
];
export const tests = ["矛盾检查", "反例验证", "因果补链", "边界限定"];
export const payoff = ["主角被逼着走", "只有防御没有进攻", "限制多于机会"];
export const uid = () =>
  globalThis.crypto?.randomUUID?.() ??
  "id-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
export type Status = "待确认" | "已锁定" | "待定" | "已否决";
export type Entry = {
  id: string;
  title: string;
  body: string;
  category: string;
  status: Status;
  checks: { kind: string; text: string }[];
  cause: string;
  effect: string;
  scope: string;
  failure: string;
  example: string;
  risks: string[];
  relations: string[];
};
export const entry = (body: string, category = "世界规则"): Entry => ({
  id: uid(),
  title: body.slice(0, 20),
  body,
  category,
  status: "待确认",
  checks: [],
  cause: "",
  effect: "",
  scope: "",
  failure: "",
  example: "",
  risks: [],
  relations: [],
});
export type Issue = {
  id: string;
  entryId: string;
  text: string;
  status: Status;
  resolution: string;
};
export type Project = {
  id: string;
  name: string;
  pitch: string;
  genre: string;
  updated: string;
  created: string;
  entries: Entry[];
  issues: Issue[];
  versions: { n: number; date: string; entries: Entry[] }[];
  messages: { role: string; text: string }[];
  reference: string;
  filename: string;
  /** 参考小说本地学样结果；旧项目没有该字段 */
  referenceProfile?: ReferenceProfile;
  /** 参考小说的写作技法画像；由本地分析生成 */
  craftReport?: CraftReport;
  referenceFormat?: string;
  referenceChars?: number;
  ledger: { who: string; what: string; state: string; source: string }[];
};
export function project(name: string, pitch: string, genre: string): Project {
  const date = new Date().toISOString();
  return {
    id: uid(),
    name,
    pitch,
    genre,
    updated: date,
    created: date,
    entries: [],
    issues: [],
    versions: [],
    messages: [],
    reference: "",
    filename: "",
    ledger: [],
  };
}
export function canon(p: Project) {
  return p.versions.at(-1)?.entries ?? [];
}
export function snapshot(p: Project, entries: Entry[]) {
  p.versions.push({
    n: p.versions.length + 1,
    date: new Date().toISOString(),
    entries: structuredClone(entries),
  });
}
export function check(p: Project, e: Entry, kind: string, condition = "") {
  if (kind === tests[0]) {
    const conflicts = canon(p).filter(
      (other) =>
        other.id !== e.id &&
        [
          ["不可见", "可视化"],
          ["永久", "临时"],
          ["唯一", "多个"],
        ].some(
          ([a, b]) =>
            (e.body.includes(a) && other.body.includes(b)) ||
            (e.body.includes(b) && other.body.includes(a)),
        ),
    );
    return (
      conflicts
        .map((x) => "与《" + x.title + "》存在互斥用词，请核对适用条件。")
        .join("\n") || "未匹配到互斥词，可手动补充冲突。"
    );
  }
  if (kind === tests[1])
    return (
      "如果" +
      condition +
      "，" +
      (e.failure
        ? "请核对是否触发失效条件「" + e.failure + "」。"
        : "请记录机制是否失效。") +
      " 再核对「" +
      e.title +
      "」所依赖的前提。"
    );
  if (kind === tests[2])
    return (
      [
        !e.cause && "缺少原因：因为什么前提成立？",
        !e.effect && "缺少结果：因此发生什么变化？",
      ]
        .filter(Boolean)
        .join("\n") || "因为" + e.cause + "，所以" + e.effect
    );
  return (
    [!e.scope && "适用范围", !e.failure && "失效条件", !e.example && "反例"]
      .filter(Boolean)
      .join("、")
      .replace(/^(.+)$/, "尚需限定：$1") || "边界已填写。"
  );
}
export const issue = (entryId: string, text: string): Issue => ({
  id: uid(),
  entryId,
  text,
  status: "待确认",
  resolution: "",
});
export function download(name: string, content: string) {
  const url = URL.createObjectURL(
    new Blob([content], { type: "text/plain;charset=utf-8" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
/**
 * 兼容上一版（深色工作台）数据：把英文状态、issues/versions/infoGaps 等字段
 * 归一化到本源码基线的数据形状。源码基线项目没有 schemaVersion，直接放行。
 */
export function migrateLegacyProject(raw: unknown): Project {
  const data = raw as Record<string, unknown>;
  if (!data || typeof data !== "object") return raw as Project;
  if (!("schemaVersion" in data) && "reference" in data && "updated" in data) {
    return data as unknown as Project;
  }
  const statusMap: Record<string, Status> = {
    pending: "待确认",
    locked: "已锁定",
    tbd: "待定",
    rejected: "已否决",
    已锁定: "已锁定",
    待确认: "待确认",
    待定: "待定",
    已否决: "已否决",
  };
  const checkMap: Record<string, string> = {
    contradiction: "矛盾检查",
    counterexample: "反例验证",
    causalGap: "因果补链",
    boundary: "边界限定",
    payoff: "爽点检查",
    suggestion: "待确认项",
    infoGap: "信息差账本",
    矛盾检查: "矛盾检查",
    反例验证: "反例验证",
    因果补链: "因果补链",
    边界限定: "边界限定",
    爽点检查: "爽点检查",
  };
  const categoryMap: Record<string, string> = {
    地理与生态: "地点",
    势力与政治: "势力",
    时间与历法: "世界规则",
    科技与工艺: "系统",
    魔法与异能: "系统",
    资源与经济: "系统",
    生物与种族: "术语",
    核心概念与术语: "术语",
    世界总览: "世界规则",
    社会与文化: "世界规则",
  };
  const roleMap: Record<string, string> = {
    author: "作者",
    assistant: "协作助手",
    system: "系统",
  };
  const now = new Date().toISOString();
  const mapEntry = (value: unknown): Entry => {
    const e = (value || {}) as Record<string, any>;
    const payoffFlags = e.payoff || {};
    const risks = [
      ...(Array.isArray(e.risks) ? e.risks.filter((x: unknown) => typeof x === "string") : []),
      ...(payoffFlags.passive ? ["主角被逼着走"] : []),
      ...(payoffFlags.defensiveOnly ? ["只有防御没有进攻"] : []),
      ...(payoffFlags.restrictsMore ? ["限制多于机会"] : []),
    ];
    const category = categories.includes(e.category)
      ? e.category
      : categoryMap[e.category] ?? "世界规则";
    return {
      id: String(e.id || uid()),
      title: String(e.title || "未命名设定"),
      body: String(e.body || ""),
      category,
      status: statusMap[String(e.status)] ?? "待确认",
      checks: Array.isArray(e.checks)
        ? e.checks.map((c: any) => ({
            kind: checkMap[String(c?.kind)] ?? String(c?.kind || "待确认项"),
            text: String(c?.text || ""),
          }))
        : [],
      cause: String(e.cause || ""),
      effect: String(e.effect || ""),
      scope: String(e.scope || ""),
      failure: String(e.failure || ""),
      example: String(e.example || ""),
      risks: [...new Set(risks)],
      relations: Array.isArray(e.relations) ? e.relations.filter((x: unknown) => typeof x === "string") : [],
    };
  };
  const entries = Array.isArray(data.entries) ? data.entries.map(mapEntry) : [];
  const versions = Array.isArray(data.versions)
    ? data.versions.map((value: any, index: number) => ({
        n: Number(value?.version ?? value?.n ?? index + 1),
        date: String(value?.lockedAt ?? value?.date ?? now),
        entries: Array.isArray(value?.entries) ? value.entries.map(mapEntry) : [],
      }))
    : [];
  const issues = Array.isArray(data.issues)
    ? data.issues.map((value: any) => ({
        id: String(value?.id || uid()),
        entryId: String(value?.entryId || ""),
        text: String(value?.text || value?.description || value?.title || ""),
        status: statusMap[String(value?.status)] ?? "待确认",
        resolution: String(value?.resolution || ""),
      }))
    : [];
  const tbdIssues = Array.isArray(data.tbds)
    ? data.tbds
        .filter((value: any) => value && !value.resolvedAt)
        .map((value: any) => ({
          id: String(value.id || uid()),
          entryId: String(value.entryId || ""),
          text: String(value.question || "待定事项"),
          status: "待定" as Status,
          resolution: String(value.note || ""),
        }))
    : [];
  const ledger = [
    ...(Array.isArray(data.infoGaps)
      ? data.infoGaps.map((value: any) => ({
          who: String(value?.knower || ""),
          what: String(value?.knowledge || ""),
          state: value?.state === "unknown" ? "不知道" : "知道",
          source: String(value?.source || ""),
        }))
      : []),
    ...(Array.isArray(data.ledger)
      ? data.ledger.map((value: any) => ({
          who: String(value?.who || ""),
          what: String(value?.what || ""),
          state: String(value?.state || ""),
          source: String(value?.source || ""),
        }))
      : []),
  ];
  const firstReference = Array.isArray(data.references)
    ? (data.references[0] as Record<string, any> | undefined)
    : undefined;
  const reference = String(firstReference?.text ?? data.reference ?? "");
  return {
    id: String(data.id || uid()),
    name: String(data.name || "导入的世界观"),
    pitch: String(data.pitch || ""),
    genre: String(data.genre || "其他"),
    updated: String(data.updated ?? data.updatedAt ?? now),
    created: String(data.created ?? data.createdAt ?? now),
    entries,
    issues: [...issues, ...tbdIssues],
    versions,
    messages: Array.isArray(data.messages)
      ? data.messages.map((value: any) => ({
          role: roleMap[String(value?.role)] ?? String(value?.role || "作者"),
          text: String(value?.text || ""),
        }))
      : [],
    reference,
    filename: String(firstReference?.fileName ?? data.filename ?? ""),
    referenceProfile: (firstReference?.profile ?? data.referenceProfile) as ReferenceProfile | undefined,
    referenceFormat: firstReference?.format ? String(firstReference.format) : undefined,
    referenceChars: firstReference?.chars ? Number(firstReference.chars) : reference.length,
    ledger,
  };
}

export function validProject(p: Project) {
  const str = (v: unknown) => typeof v === "string";
  const status = (v: string) =>
    ["待确认", "已锁定", "待定", "已否决"].includes(v);
  const strings = (v: string[]) => Array.isArray(v) && v.every(str);
  const profileOk =
    p.referenceProfile === undefined ||
    (typeof p.referenceProfile === "object" &&
      p.referenceProfile !== null &&
      Array.isArray(p.referenceProfile.methods) &&
      Array.isArray(p.referenceProfile.excerpts) &&
      Array.isArray(p.referenceProfile.terms));
  const craftOk =
    p.craftReport === undefined ||
    (typeof p.craftReport === "object" &&
      p.craftReport !== null &&
      Array.isArray(p.craftReport.formula) &&
      Array.isArray(p.craftReport.playbook));
  const valid = (e: Entry) =>
    [
      e.id,
      e.title,
      e.body,
      e.cause,
      e.effect,
      e.scope,
      e.failure,
      e.example,
    ].every(str) &&
    categories.includes(e.category) &&
    status(e.status) &&
    strings(e.risks) &&
    strings(e.relations) &&
    e.checks.every((c) => str(c.kind) && str(c.text));
  return (
    [
      p.name,
      p.pitch,
      p.genre,
      p.id,
      p.created,
      p.updated,
      p.reference,
      p.filename,
    ].every(str) &&
    p.entries.every(valid) &&
    p.versions.every(
      (v, i) => v.n === i + 1 && str(v.date) && v.entries.every(valid),
    ) &&
    p.messages.every((m) => str(m.role) && str(m.text)) &&
    p.issues.every(
      (i) =>
        str(i.id) &&
        str(i.entryId) &&
        str(i.text) &&
        str(i.resolution) &&
        status(i.status),
    ) &&
    p.ledger.every((l) => [l.who, l.what, l.state, l.source].every(str)) &&
    profileOk &&
    craftOk
  );
}
