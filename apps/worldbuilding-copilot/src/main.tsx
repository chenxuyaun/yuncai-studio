import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  categories,
  tests,
  payoff,
  entry,
  project,
  canon,
  snapshot,
  issue,
  check,
  download,
  validProject,
  migrateLegacyProject,
  uid,
  type Project,
  type Entry,
  type Status,
} from "./model";
import { list, save } from "./db";
import { suggest, type Config } from "./ai";
import {
  analyzeNovel,
  candidatesFromReference,
  exportProfileMarkdown,
  parseNovelFile,
  referenceSummary,
  splitChapters,
  type ReferenceProfile,
} from "./novel";
import { analyzeCraft } from "./craft";
import { charCount } from "./text";
import "./style.css";

type Field = {
  name: string;
  value?: string;
  options?: string[];
  optional?: boolean;
  secret?: boolean;
};
type Form = { confirmLabel?: string; title: string; fields: Field[]; submit: (v: string[]) => void };
function Sheet({ form, close }: { form: Form; close: () => void }) {
  const ref = React.useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog ref={ref} onCancel={close}>
      <form
        onSubmit={(ev) => {
          ev.preventDefault();
          const data = new FormData(ev.currentTarget);
          const values = form.fields.map((_, i) =>
            String(data.get(String(i))).trim(),
          );
          if (values.some((v, i) => !v && !form.fields[i].optional)) return;
          close();
          form.submit(values);
        }}
      >
        <h2>{form.title}</h2>
        {form.fields.map((f, i) => (
          <label key={i}>
            {f.name}
            {f.options ? (
              <select name={String(i)} defaultValue={f.value}>
                {f.options.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            ) : f.secret ? (
              <input name={String(i)} type="password" defaultValue={f.value} />
            ) : (
              <textarea
                name={String(i)}
                required={!f.optional}
                defaultValue={f.value}
              />
            )}
          </label>
        ))}
        <footer>
          <button type="button" onClick={close}>
            取消
          </button>
          <button className="primary">{form.confirmLabel ?? "确认"}</button>
        </footer>
      </form>
    </dialog>
  );
}
function ReferenceSheet({
  project: p,
  close,
  tab,
  setTab,
  onGenerate,
  onCraftCandidates,
}: {
  project: Project;
  close: () => void;
  tab: string;
  setTab: (value: string) => void;
  onGenerate: () => void;
  onCraftCandidates: () => void;
}) {
  const ref = React.useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  const profile = p.referenceProfile;
  if (!profile) return null;
  const tabs = ["写作技法", "摘要", "参考模版", "节选", "术语线索"];
  const craft = p.craftReport;
  return (
    <dialog ref={ref} onCancel={close} className="reference-sheet">
      <article>
        <div className="reference-head">
          <small>参考模版 · 本地学样</small>
          <h2>{p.filename || "参考小说"}</h2>
          <p>
            <small>{referenceSummary(profile)}</small>
          </p>
        </div>
        <nav className="reference-tabs">
          {tabs.map((item) => (
            <button
              key={item}
              className={tab === item ? "active" : ""}
              onClick={() => setTab(item)}
            >
              {item}
            </button>
          ))}
        </nav>
        {tab === "写作技法" && (
          <div className="craft-report">
            {!craft ? (
              <p>这本书还没有生成技法画像。在左栏点「重新分析」即可生成。</p>
            ) : (
              <>
                <h3>这本书的写作公式</h3>
                <ol className="craft-formula">
                  {craft.formula.map((line, index) => (
                    <li key={index}>{line}</li>
                  ))}
                </ol>
                <div className="craft-grid">
                  <div className="craft-card">
                    <h4>开篇钩子</h4>
                    {craft.hook.distribution.map((item) => (
                      <p key={item.type}>
                        <span className="craft-bar" style={{ width: Math.max(item.percent * 1.6, 6) + "px" }} />
                        {item.type} <b>{item.percent}%</b>
                      </p>
                    ))}
                    <small>平均开场 {craft.hook.avgOpeningLength} 字</small>
                  </div>
                  <div className="craft-card">
                    <h4>章末钩（有钩率 {craft.ending.hookRate}%）</h4>
                    {craft.ending.distribution.map((item) => (
                      <p key={item.type}>
                        <span className="craft-bar" style={{ width: Math.max(item.percent * 1.6, 6) + "px" }} />
                        {item.type} <b>{item.percent}%</b>
                      </p>
                    ))}
                    {craft.ending.examples.slice(0, 2).map((example) => (
                      <p key={example.chapter} className="craft-quote">
                        【{example.chapter}】{example.text}
                      </p>
                    ))}
                  </div>
                  <div className="craft-card">
                    <h4>节奏曲线（每 10 章高能密度）</h4>
                    <div className="craft-spark">
                      {craft.pacing.intensity
                        .filter((_, index) => index % 2 === 0)
                        .map((point) => (
                          <i
                            key={point.start}
                            title={`第 ${point.start}–${point.end} 章：${point.value}`}
                            style={{
                              height: Math.min(Math.max(point.value * 6, 3), 64) + "px",
                            }}
                          />
                        ))}
                    </div>
                    <small>
                      均值 {craft.pacing.mean} · 峰 {craft.pacing.peak} · 谷 {craft.pacing.trough} ·
                      落差 {craft.pacing.dynamicRange} 倍；最长平缓 {craft.pacing.longestCalm.chapters}{" "}
                      窗口
                    </small>
                  </div>
                  <div className="craft-card">
                    <h4>解锁节拍</h4>
                    <p>{craft.unlock.summary}</p>
                    <div className="craft-beats">
                      {craft.unlock.beats.slice(0, 10).map((beat) => (
                        <span key={beat.chapter}>
                          {beat.chapter}章·{beat.tag}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="craft-card">
                    <h4>对白密度</h4>
                    <p>
                      占比 <b>{craft.dialogue.ratio}%</b> · 句均 {craft.dialogue.avgLength} 字
                    </p>
                    <small>
                      最快 {craft.dialogue.fastest.chapter}（{craft.dialogue.fastest.ratio}%）· 最慢{" "}
                      {craft.dialogue.slowest.chapter}（{craft.dialogue.slowest.ratio}%）
                    </small>
                  </div>
                  <div className="craft-card">
                    <h4>悬念手法</h4>
                    {craft.suspense.devices.slice(0, 5).map((device) => (
                      <p key={device.name}>
                        {device.name} <b>{device.count}</b> 章
                        {device.example && (
                          <span className="craft-quote">【{device.example.chapter}】{device.example.text}</span>
                        )}
                      </p>
                    ))}
                    <small>
                      时限压迫约每 {craft.suspense.deadlineEvery} 章一次；威胁再确认约每{" "}
                      {craft.suspense.threatReminderEvery} 章一次
                    </small>
                  </div>
                </div>
                <h3>迁移到新书的操作手册</h3>
                <ol className="craft-formula">
                  {craft.playbook.map((line, index) => (
                    <li key={index}>{line}</li>
                  ))}
                </ol>
              </>
            )}
          </div>
        )}
        {tab === "摘要" && (
          <div className="reference-summary">
            <div className="reference-stats">
              {[
                ["字数", Math.round(profile.stats.chars / 1000) + "k"],
                ["章节", String(profile.stats.chapters)],
                ["对白占比", Math.round(profile.stats.dialogueRatio * 100) + "%"],
                ["平均句长", Math.round(profile.stats.avgSentenceLength) + " 字"],
              ].map(([label, value]) => (
                <div key={label}>
                  <b>{value}</b>
                  <small>{label}</small>
                </div>
              ))}
            </div>
            <p>
              <b>语感</b> {profile.tone.join("、")}；{profile.pacing}；{profile.pov}
            </p>
            <p>
              <b>命名法</b> {profile.naming}
            </p>
            <h3>可借鉴的设定方法</h3>
            <ol>
              {profile.methods.map((method, index) => (
                <li key={index}>{method}</li>
              ))}
            </ol>
          </div>
        )}
        {tab === "参考模版" && <pre className="reference-template">{profile.template}</pre>}
        {tab === "节选" && (
          <div className="reference-excerpts">
            {profile.excerpts.map((excerpt, index) => (
              <div key={index} className="reference-excerpt">
                <small>
                  {excerpt.label} · {excerpt.chapter}
                </small>
                <p>{excerpt.text}</p>
              </div>
            ))}
            <small>节选只用于观察语感与呈现方式，不应直接改写进项目。</small>
          </div>
        )}
        {tab === "术语线索" && (
          <div className="reference-terms">
            {profile.terms.length === 0 ? (
              <p>未提取到稳定专名，叙述可能以普通名词为主。</p>
            ) : (
              profile.terms.map((term) => (
                <p key={term.name}>
                  <b>{term.name}</b>{" "}
                  <small>
                    {term.category} · {term.count} 次 · {term.basis}
                  </small>
                </p>
              ))
            )}
            <small>只观察构词方式，不要把这些专名直接写进底稿。</small>
          </div>
        )}
        <footer>
          <button onClick={close}>关闭</button>
          <button onClick={() => { onCraftCandidates(); close(); }}>
            生成技法候选
          </button>
          <button
            className="primary"
            onClick={() => {
              onGenerate();
              close();
            }}
          >
            生成 3 条候选
          </button>
        </footer>
      </article>
    </dialog>
  );
}
export function App() {
  const [all, setAll] = useState<Project[]>([]),
    [id, setId] = useState(""),
    [page, setPage] = useState("工作台"),
    [sel, select] = useState(""),
    [msg, message] = useState(""),
    [form, dialog] = useState<Form | null>(null),
    [draft, write] = useState(""),
    [query, search] = useState(""),
    [kind, test] = useState(tests[0]),
    [mobile, panel] = useState("对话"),
    [busy, wait] = useState(false),
    [condition, setCondition] = useState(""),
    [left, L] = useState(0),
    [right, R] = useState(0),
    [format, F] = useState("Markdown"),
    [scope, S] = useState("仅底稿"),
    [refBusy, setRefBusy] = useState(false),
    [refOpen, setRefOpen] = useState(false),
    [refTab, setRefTab] = useState("摘要"),
    [cfg, config] = useState<Config>({
      base: "https://api.openai.com/v1",
      key: "",
      model: "",
    });
  const p = all.find((x) => x.id === id),
    e = p?.entries.find((x) => x.id === sel);
  useEffect(() => {
    list()
      .then(async (rows) => {
        if (!rows.length) {
          const demo = project("海港诸邦志", "一座用潮水计时的港城。", "奇幻");
          await save(demo);
          rows = [demo];
        }
        rows.sort((a, b) => b.updated.localeCompare(a.updated));
        setAll(rows);
        setId(rows[0].id);
      })
      .catch((err) => message(String(err)));
  }, []);
  async function persist(next: Project, prev?: string) {
    try {
      next.updated = new Date(
        Math.max(Date.now(), Date.parse(prev ?? "") + 1 || 0),
      ).toISOString();
      await save(next, prev);
      setAll((old) => [next, ...old.filter((x) => x.id !== next.id)]);
      message("已保存在此浏览器");
      return true;
    } catch (err) {
      message(String(err));
      return false;
    }
  }
  async function edit(fn: (v: Project) => void) {
    if (!p) return false;
    const copy = structuredClone(p);
    fn(copy);
    return persist(copy, p.updated);
  }
  function open(v: Project) {
    setId(v.id);
    select("");
    search("");
    write("");
    setCondition("");
    panel("对话");
    setPage("工作台");
  }
  function ask(title: string, names: string[], submit: (v: string[]) => void) {
    dialog({ title, fields: names.map((name) => ({ name })), submit });
  }
  function pick(x: Entry) {
    select(x.id);
    setCondition("");
    panel("对话");
    setPage("工作台");
  }
  function add(body: string) {
    if (!body.trim()) return;
    const x = entry(body.trim());
    edit((v) => {
      v.entries.push(x);
      v.messages.push({ role: "作者", text: x.body });
      x.checks.push({ kind: tests[0], text: check(v, x, tests[0]) });
    }).then((ok) => {
      if (ok) {
        pick(x);
        write("");
        test(tests[0]);
      }
    });
  }
  function stateChange(x: Entry, status: Status) {
    dialog({
      title:
        status === "已锁定"
          ? "确认将这条设定锁入新版底稿？"
          : "将这条设定标为" + status + "？",
      fields: [],
      submit: () =>
        edit((v) => {
          const item = v.entries.find((a) => a.id === x.id)!;
          item.status = status;
          const old = canon(v);
          if (status === "已锁定" || old.some((a) => a.id === item.id))
            snapshot(v, [
              ...old.filter((a) => a.id !== item.id),
              ...(status === "已锁定" ? [item] : []),
            ]);
        }),
    });
  }
  function details(x: Entry) {
    const keys = [
      "title",
      "body",
      "cause",
      "effect",
      "scope",
      "failure",
      "example",
    ] as const;
    dialog({
      title: "编辑设定",
      fields: [
        ...keys.map((key, i) => ({
          name: [
            "标题",
            "正文",
            "因为",
            "所以",
            "适用范围",
            "失效条件",
            "反例",
          ][i],
          value: x[key],
          optional: i > 1,
        })),
        { name: "分类", options: categories, value: x.category },
        {
          name: "关联条目",
          options: [
            "无",
            ...p!.entries.filter((a) => a.id !== x.id).map((a) => a.title),
          ],
          value: p!.entries.find((a) => x.relations.includes(a.id))?.title,
        },
      ],
      submit: (values) =>
        edit((v) => {
          const item = v.entries.find((a) => a.id === x.id)!;
          keys.forEach((key, i) => (item[key] = values[i]));
          item.category = values[7];
          item.relations = v.entries
            .filter((a) => a.title === values[8])
            .map((a) => a.id);
          item.status = "待确认";
        }),
    });
  }
  function file(
    accept: string,
    receive: (f: File, s: string) => Promise<void>,
  ) {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.onchange = async () => {
      const f = input.files?.[0];
      if (f)
        try {
          await receive(f, await f.text());
        } catch (err) {
          message("导入失败：" + (err instanceof Error ? err.message : String(err)));
        }
    };
    input.click();
  }
  function analyzeChaptersFor(chapters: { title: string; content: string }[], bookName: string) {
    const profile = analyzeNovel(
      chapters.map((chapter) => chapter.title + "\n" + chapter.content).join("\n\n"),
      bookName,
    );
    const craft = analyzeCraft(chapters);
    return { profile, craft };
  }
  function importReference() {
    if (!p || refBusy) return;
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".txt,.md,.markdown,.epub,.docx,.json";
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return;
      setRefBusy(true);
      try {
        const parsed = await parseNovelFile(f);
        const { profile, craft } = analyzeChaptersFor(parsed.chapters, parsed.name);
        const ok = await edit((v) => {
          v.reference = parsed.text;
          v.filename = parsed.fileName;
          v.referenceFormat = parsed.format;
          v.referenceChars = charCount(parsed.text);
          v.referenceProfile = profile;
          v.craftReport = craft;
        });
        if (ok) {
          message(`《${parsed.name}》已导入并完成学样 + 技法画像`);
          setRefTab("写作技法");
          setRefOpen(true);
        }
      } catch (err) {
        message("参考小说导入失败：" + (err instanceof Error ? err.message : String(err)));
      } finally {
        setRefBusy(false);
      }
    };
    input.click();
  }
  async function reanalyzeReference() {
    if (!p || !p.reference || refBusy) return;
    setRefBusy(true);
    await new Promise((resolve) => setTimeout(resolve, 30));
    try {
      const { profile, craft } = analyzeChaptersFor(
        splitChapters(p.reference).map((chapter) => ({
          title: chapter.title,
          content: p.reference.slice(chapter.start, chapter.end),
        })),
        p.filename || "参考小说",
      );
      const ok = await edit((v) => {
        v.referenceProfile = profile;
        v.craftReport = craft;
        v.referenceChars = charCount(v.reference);
      });
      if (ok) {
        message("参考模版与技法画像已重新分析");
        setRefTab("写作技法");
        setRefOpen(true);
      }
    } catch (err) {
      message("分析失败：" + (err instanceof Error ? err.message : String(err)));
    } finally {
      setRefBusy(false);
    }
  }
  function generateReferenceCandidates() {
    if (!p || !p.referenceProfile) return;
    const items = candidatesFromReference(p, p.referenceProfile);
    if (!items.length) return;
    edit((v) => {
      items.forEach((candidate) => {
        v.issues.push(issue("", `【参考候选】${candidate.title}\n${candidate.body}`));
      });
      v.messages.push({
        role: "协作助手",
        text: `参考模版《${p.filename || "参考小说"}》派生 ${items.length} 条候选，已放入待确认项，不会直接进入底稿。`,
      });
    }).then((ok) => {
      if (ok) message(`已生成 ${items.length} 条参考候选，等待你逐条处理`);
    });
  }
  function generateCraftCandidates() {
    if (!p || !p.craftReport) return;
    const playbook = p.craftReport.playbook;
    const formula = p.craftReport.formula;
    if (!playbook.length) return;
    edit((v) => {
      playbook.forEach((item) => {
        v.issues.push(issue("", `【技法迁移】${item}`));
      });
      v.messages.push({
        role: "协作助手",
        text: `从《${p.filename || "参考小说"}》的技法画像派生 ${playbook.length} 条写作规则（开篇/章末/节奏/节拍/对白），已放入待确认项。逐条确认后即可用于约束新章节的写作。`,
      });
    }).then((ok) => {
      if (ok) message(`已生成 ${playbook.length} 条技法候选，等待你逐条确认`);
    });
  }
  async function ai(action: string) {
    if (!p || busy) return;
    wait(true);
    try {
      const items = await suggest(cfg, action, p, e, condition || draft);
      await edit((v) =>
        items.forEach((text) => {
          v.issues.push(issue(e?.id ?? "", text));
          v.messages.push({ role: "协作助手", text });
        }),
      );
    } catch (err) {
      message(String(err) + "。可继续手动检查。");
    } finally {
      wait(false);
    }
  }
  function resolve(i: string, status: Status, text: string) {
    edit((v) => {
      const item = v.issues.find((a) => a.id === i)!;
      item.status = status;
      item.resolution = text;
      if (status === "已锁定") {
        const x = entry(text);
        if (item.entryId) x.relations = [item.entryId];
        v.entries.push(x);
      }
    });
  }
  function action(i: string, s: Status, t: string) {
    dialog({
      title:
        s === "已锁定"
          ? "采纳为候选设定？"
          : s === "待确认"
            ? "改写待确认项"
            : "标记为" + s + "？",
      fields: [{ name: "处理内容", value: t }],
      submit: ([text]) => resolve(i, s, text),
    });
  }
  function exportData() {
    if (!p) return;
    const full = scope === "全部含否决记录";
    const entries = full
      ? p.entries
      : [
          ...canon(p),
          ...(scope === "底稿＋待定"
            ? p.entries.filter(
                (x) =>
                  x.status === "待定" && !canon(p).some((c) => c.id === x.id),
              )
            : []),
        ];
    const issues = full
      ? p.issues
      : scope === "底稿＋待定"
        ? p.issues.filter((i) => i.status === "待定")
        : [];
    const md = format === "Markdown";
    const content =
      format === "JSON"
        ? JSON.stringify(
            full
              ? p
              : { name: p.name, version: p.versions.length, entries, issues },
            null,
            2,
          )
        : [
            (md ? "# " : "") + p.name + " · v" + p.versions.length,
            p.pitch,
            ...categories.flatMap((c) => [
              (md ? "## " : "") + c,
              ...entries
                .filter((x) => x.category === c)
                .map((x) => x.title + "（" + x.status + "）\n" + x.body),
            ]),
            ...issues.map((i) => i.status + " · " + (i.resolution || i.text)),
          ].join("\n\n");
    download(
      p.name + "." + { Markdown: "md", JSON: "json", 纯文本: "txt" }[format],
      content,
    );
  }
  const btn = (s: string, fn: () => void) => (
    <button key={s} onClick={fn}>
      {s}
    </button>
  );
  const settings = () =>
    dialog({
      title: "协作模型设置",
      fields: [
        { name: "接口地址", value: cfg.base },
        {
          name: "API Key（仅当前页面持有）",
          value: cfg.key,
          secret: true,
          optional: true,
        },
        { name: "模型名", value: cfg.model, optional: true },
      ],
      submit: ([base, key, model]) => config({ base, key, model }),
    });
  const aiButton = (s: string, task = s) => (
    <button
      disabled={!cfg.key || !cfg.model || busy}
      title="配置模型后可用，将发送底稿与参考节选"
      onClick={() => ai(task)}
    >
      {busy ? "推演中…" : s}
    </button>
  );
  const versions = p?.versions ?? [],
    a = versions[left]?.entries ?? [],
    b = versions[right]?.entries ?? [];
  return (
    <>
      <header>
        <button className="brand" onClick={() => setPage("工作台")}><i aria-hidden="true"/><b>海蓝纸船</b><span>世界观共创生成器</span></button>
        <nav>
          {["项目库", "导出"].map((s) =>
            btn(s, () => {
              setPage(s);
              if (s === "版本对比") {
                L(Math.max(0, versions.length - 2));
                R(Math.max(0, versions.length - 1));
              }
            }),
          )}
          {btn(cfg.key ? "模型设置" : "本地模式", settings)}
        </nav>
      </header>
      {msg && (
        <output role="status">
          {msg} {btn("×", () => message(""))}
        </output>
      )}
      {p && page === "工作台" ? (
        <>
          <nav className="mobile">
            {["分类", "对话", "底稿"].map((s) => btn(s, () => panel(s)))}
          </nav>
          <div className="layout">
            <aside data-show={mobile === "分类"}>
              <h3>设定档案</h3>
              
              <input
                aria-label="搜索条目"
                placeholder="搜索条目…"
                value={query}
                onChange={(ev) => search(ev.target.value)}
              />
              {categories.map(c => {
                const matches = (title: string, body: string) => (c + title + body).includes(query.trim());
                const entries = p.entries.filter(x => x.category === c && matches(x.title, x.body));
                if (query.trim() && !entries.length) return null;
                return <details key={c} open={query.trim() ? true : undefined}>
                  <summary>{c} <small>{entries.length}</small></summary>
                  {entries.map(x => <button className="archive-row" key={x.id} onClick={() => {pick(x);setPage("条目详情")}}>{x.title} <small>{x.status}</small></button>)}
                </details>
              })}
              <hr />
              <h3>参考小说</h3>
              <button disabled={refBusy} onClick={importReference}>
                {refBusy ? "本地分析中…" : p.filename ? "更换参考小说" : "导入参考小说"}
              </button>
              {p.filename && (
                <details open={p.referenceProfile ? true : undefined}>
                  <summary>
                    {p.filename}{" "}
                    <small>{p.referenceProfile ? "已学样" : "待分析"}</small>
                  </summary>
                  {p.referenceProfile ? (
                    <>
                      <p>
                        <small>{referenceSummary(p.referenceProfile)}</small>
                      </p>
                      <nav>
                        {btn("查看模版", () => {
                          setRefTab("摘要");
                          setRefOpen(true);
                        })}
                        {btn("生成候选", generateReferenceCandidates)}
                        {btn("重新分析", reanalyzeReference)}
                      </nav>
                      <details>
                        <summary>参考节选</summary>
                        {p.referenceProfile.excerpts.slice(0, 2).map((excerpt, index) => (
                          <p key={index}>
                            <small>
                              {excerpt.label} · {excerpt.chapter}
                            </small>
                            <br />
                            {excerpt.text}
                          </p>
                        ))}
                      </details>
                    </>
                  ) : (
                    <>
                      <p>
                        <small>原文已导入，尚未完成本地学样。</small>
                      </p>
                      {btn("开始学样", reanalyzeReference)}
                    </>
                  )}
                  <details>
                    <summary>原文开头</summary>
                    <pre>{p.reference.slice(0, 1200)}</pre>
                  </details>
                </details>
              )}
              <small>支持 TXT / Markdown / EPUB / DOCX / 章节 JSON；只在本机分析，不复制专名与情节</small>
            </aside>
            <main data-show={mobile === "对话"}>
              <small>{p.name}　/　创作工作台</small>
              <h1>{e ? "推敲这条设定。" : p.entries.length ? "从档案里挑一条推敲。" : "先写下一条设定。"}</h1>
              <div className="paper">
                <textarea
                  aria-label="设定或对话"
                  placeholder="城里所有的钟，都由潮水拨动。"
                  value={draft}
                  onChange={(ev) => write(ev.target.value)}
                  onKeyDown={(ev) => {
                    if ((ev.ctrlKey || ev.metaKey) && ev.key === "Enter")
                      add(draft);
                  }}
                />
                <footer>
                  {btn("记入对话", () => {
                    if (draft.trim())
                      edit((v) =>
                        v.messages.push({ role: "作者", text: draft }),
                      ).then((ok) => ok && write(""));
                  })}
                  <button
                    className="primary"
                    onClick={() => add(draft)}
                    disabled={!draft.trim()}
                  >
                    检查这条设定 →
                  </button>
                </footer>
              </div>
              {!e && p.referenceProfile && (
                <div className="reference-callout">
                  <small>参考模版已解析 · {p.filename}</small>
                  <p>{referenceSummary(p.referenceProfile)}</p>
                  <p>
                    {p.entries.length
                      ? `这是写作模版。左栏分类树已有 ${p.entries.length} 条待确认条目，右侧「待确认」共 ${
                          p.entries.filter((item) => item.status === "待确认").length +
                          p.issues.filter((item) => item.status === "待确认").length
                        } 条。从左侧展开分类选择一条，或继续写新的。`
                      : "参考模版已解析；可查看模版，或生成候选。候选不会直接进入底稿。"}
                  </p>
                  <nav>
                    {btn("查看参考模版", () => {
                      setRefTab("摘要");
                      setRefOpen(true);
                    })}
                    {btn("再生成 3 条候选", generateReferenceCandidates)}
                  </nav>
                </div>
              )}
              {!e && (
                <div className="note tide-note">
                  如果海面连续三天无风，
                  <br />
                  城里的人如何约定时间？
                </div>
              )}
              {e && (
                <article key={e.id}>
                  <small>
                    {e.category}　/　{e.status}
                  </small>
                  <h2>{e.title}</h2>
                  <p>{e.body}</p>
                  <nav>
                    {btn("条目详情", () => setPage("条目详情"))}
                    {btn("编辑", () => details(e))}
                    {btn("锁入底稿", () => stateChange(e, "已锁定"))}
                  </nav>
                  <hr />
                  <nav>
                    {tests.map((t) => (
                      <button
                        className={kind === t ? "active" : ""}
                        key={t}
                        onClick={() => test(t)}
                      >
                        {t}
                      </button>
                    ))}
                  </nav>
                  {kind === tests[1] && (
                    <input
                      placeholder="如果……"
                      aria-label="反例条件"
                      value={condition}
                      onChange={(ev) => setCondition(ev.target.value)}
                    />
                  )}
                  <p className="note">
                    {check(p, e, kind, condition || "前提改变")}
                  </p>
                  {btn(
                    kind === tests[2] ? "生成补链建议" : "填写检查结果",
                    () =>
                      dialog({
                        title: kind,
                        fields: [
                          {
                            name: "检查记录",
                            value: check(p, e, kind, condition || "前提改变"),
                          },
                        ],
                        submit: ([text]) =>
                          edit((v) =>
                            v.entries
                              .find((x) => x.id === e.id)!
                              .checks.push({ kind, text }),
                          ),
                      }),
                  )}
                  {e.checks
                    .filter((c) => c.kind === kind)
                    .map((c, i) => (
                      <p key={i}>
                        {c.text}{" "}
                        {btn("转为待确认项", () =>
                          edit((v) => v.issues.push(issue(e.id, c.text))),
                        )}
                      </p>
                    ))}
                </article>
              )}
              <details>
                <summary>对话记录 · {p.messages.length}</summary>
                {p.messages.map((m, i) => (
                  <section key={i}>
                    <small>{m.role}</small>
                    <p>{m.text}</p>
                    {btn("提取为设定条目", () => {
                      const x = entry(m.text);
                      edit((v) => v.entries.push(x)).then(
                        (ok) => ok && pick(x),
                      );
                    })}
                    {btn("标记待确认", () =>
                      edit((v) => v.issues.push(issue(e?.id ?? "", m.text))),
                    )}
                  </section>
                ))}
              </details>
              <details>
                <summary>模型协作</summary>
                <p>
                  {cfg.key
                    ? "调用时发送当前底稿和参考小说前 6000 字。"
                    : "本地模式：手动填写检查结果"}
                </p>
                {aiButton("生成设定建议", "提出3条候选设定")}
                {aiButton("矛盾检查")}
                {aiButton("反例推演", "给出三条后果与一条边界建议")}
                {aiButton("补链建议", "给出2至3种补链方案")}
                {btn("设置", settings)}
              </details>
            </main>
            <aside data-show={mobile === "底稿"}>
              <h2>我的底稿</h2>
              <div className="harbor" aria-hidden="true" />
              <div className="slip" key={versions.length}>
                <small>当前版本　v{versions.length}</small>
                <h3>{p.name} · 底稿</h3>
                <p>{canon(p).length} 条已锁定设定</p>
              </div>
              {categories.map(
                (c) =>
                  canon(p).some((x) => x.category === c) && (
                    <details key={c}>
                      <summary>{c}</summary>
                      {canon(p)
                        .filter((x) => x.category === c)
                        .map((x) => (
                          <p key={x.id}>
                            {x.title} · {x.body}
                          </p>
                        ))}
                    </details>
                  ),
              )}
              {(["待确认", "待定", "已否决", "已锁定"] as Status[]).map((s) => (
                <details key={s} open={s === "待确认" || undefined}>
                  <summary>
                    {s === "已锁定" ? "已采纳" : s} ·{" "}
                    {p.issues.filter((x) => x.status === s).length +
                      p.entries.filter((x) => x.status === s).length}
                  </summary>
                  {(s === "待确认" || s === "待定") &&
                    p.entries
                      .filter((x) => x.status === s)
                      .slice(0, 8)
                      .map((x) => btn(x.title, () => pick(x)))}
                  {(s === "待确认" || s === "待定") &&
                    p.entries.filter((x) => x.status === s).length > 8 && (
                      <p>
                        <small>
                          还有{" "}
                          {p.entries.filter((x) => x.status === s).length - 8} 条在左栏分类树中。
                        </small>
                      </p>
                    )}
                  {p.issues
                    .filter((x) => x.status === s)
                    .map((i) => (
                      <section key={i.id}>
                        <p>{i.resolution || i.text}</p>
                        {s !== "已锁定" && (
                          <>
                            {btn("确认", () =>
                              action(i.id, "已锁定", i.resolution || i.text),
                            )}
                            {btn("否决", () => action(i.id, "已否决", i.text))}
                            {btn("待定", () => action(i.id, "待定", i.text))}
                            {btn("改写", () =>
                              action(i.id, "待确认", i.resolution || i.text),
                            )}
                          </>
                        )}
                      </section>
                    ))}
                </details>
              ))}
              <details>
                <summary>风险标记</summary>
                {p.entries
                  .filter((x) => x.status !== "已否决")
                  .map((x) => {
                    const risks = [
                      ...x.risks,
                      ...(!x.cause || !x.effect ? ["因果缺口"] : []),
                      ...(["系统", "世界规则"].includes(x.category) &&
                      (!x.scope || !x.failure || !x.example)
                        ? ["边界未定"]
                        : []),
                    ];
                    return (
                      risks.length > 0 && (
                        <p key={x.id}>
                          {x.title} · {risks.join("、")}
                        </p>
                      )
                    );
                  })}
              </details>
              <details>
                <summary>信息差账本</summary>
                {p.ledger.map((l, i) => (
                  <p key={i}>
                    {l.who} · {l.state} · {l.what}（{l.source}）
                    {p.ledger.some(
                      (o) =>
                        o.who === l.who &&
                        o.what === l.what &&
                        o.state !== l.state,
                    ) && " ⚠ 知情记录冲突"}{" "}
                    {btn("移除", () => edit((v) => v.ledger.splice(i, 1)))}
                  </p>
                ))}
                {btn("登记知情关系", () =>
                  dialog({
                    title: "登记知情关系",
                    fields: [
                      { name: "谁" },
                      { name: "知道什么（可填写他人的知情情况）" },
                      { name: "状态", options: ["知道", "不知道"] },
                      { name: "来源" },
                    ],
                    submit: ([who, what, state, source]) =>
                      edit((v) => v.ledger.push({ who, what, state, source })),
                  }),
                )}
              </details>
              {btn("版本历史", () => {
                L(Math.max(0, versions.length - 2));
                R(Math.max(0, versions.length - 1));
                setPage("版本对比");
              })}
            </aside>
          </div>
        </>
      ) : (
        <div className="page">
          <h1>{page}</h1>
          {page === "项目库" && (
            <>
              {btn("＋ 新建项目", () =>
                ask(
                  "新建项目",
                  ["项目名", "一句话创意", "类型"],
                  async ([n, s, g]) => {
                    const v = project(n, s, g);
                    if (await persist(v)) open(v);
                  },
                ),
              )}
              {btn("导入工作台 JSON", () =>
                file(".json", async (f, s) => {
                  const raw = JSON.parse(s);
                  // 参考小说 JSON 误点到项目库时，自动按参考小说导入，而不是静默建成空项目。
                  if (raw?.kind === "worldbuilding-reference-book" || Array.isArray(raw?.chapters)) {
                    setRefBusy(true);
                    message("识别为参考小说 JSON，正在本地学样…");
                    try {
                      const parsed = await parseNovelFile(f);
                      const { profile, craft } = analyzeChaptersFor(parsed.chapters, parsed.name);
                      const target =
                        p &&
                        !p.referenceProfile &&
                        (p.name === parsed.name ||
                          p.name.includes(parsed.name) ||
                          parsed.name.includes(p.name))
                          ? p
                          : null;
                      if (target) {
                        const ok = await edit((v) => {
                          v.reference = parsed.text;
                          v.filename = parsed.fileName;
                          v.referenceFormat = parsed.format;
                          v.referenceChars = charCount(parsed.text);
                          v.referenceProfile = profile;
                          v.craftReport = craft;
                        });
                        if (ok) {
                          message("已导入当前项目的参考小说");
                          setRefTab("写作技法");
                          setRefOpen(true);
                        }
                      } else {
                        const v = project(
                          parsed.name,
                          `从参考小说《${parsed.name}》学习设定方法`,
                          "其他",
                        );
                        v.reference = parsed.text;
                        v.filename = parsed.fileName;
                        v.referenceFormat = parsed.format;
                        v.referenceChars = charCount(parsed.text);
                        v.referenceProfile = profile;
                        v.craftReport = craft;
                        if (await persist(v)) {
                          open(v);
                          message("已建立项目并导入参考小说");
                          setRefTab("写作技法");
                          setRefOpen(true);
                        }
                      }
                    } finally {
                      setRefBusy(false);
                    }
                    return;
                  }
                  const v = migrateLegacyProject(raw);
                  if (!validProject(v))
                    throw Error("不是有效的工作台项目 JSON；参考小说请在工作台左栏导入。");
                  v.id = uid();
                  if (await persist(v)) open(v);
                }),
              )}
              <small>这里只收工作台项目 JSON；参考小说请到工作台左栏「导入参考小说」</small>
              {all.map((v) => (
                <article key={v.id}>
                  <small>
                    {v.genre}　·　v{v.versions.length}
                  </small>
                  <h2>{v.name}</h2>
                  <p>{v.pitch}</p>
                  <p>
                    待确认{" "}
                    {v.issues.filter((i) => i.status === "待确认").length}　待定{" "}
                    {
                      [...v.entries, ...v.issues].filter(
                        (i) => i.status === "待定",
                      ).length
                    }
                    　{new Date(v.updated).toLocaleString()}
                  </p>
                  {btn("进入工作台", () => open(v))}
                  {btn("备份项目", () =>
                    download(v.name + ".json", JSON.stringify(v, null, 2)),
                  )}
                </article>
              ))}
            </>
          )}
          {p && page === "条目详情" && e && (
            <>
              <small>
                {e.category} · {e.status} · 最近锁定 v
                {versions
                  .filter((v) => v.entries.some((x) => x.id === e.id))
                  .at(-1)?.n ?? 0}
              </small>
              <h2>{e.title}</h2>
              <p>{e.body}</p>
              {btn("编辑", () => details(e))}
              {btn("锁定", () => stateChange(e, "已锁定"))}
              {btn("否决", () => stateChange(e, "已否决"))}
              {btn("转为待定", () => stateChange(e, "待定"))}
              {btn("导出条目", () =>
                download(e.title + ".json", JSON.stringify(e, null, 2)),
              )}
              <h3>关联</h3>
              {p.entries
                .filter((x) => e.relations.includes(x.id))
                .map((x) => btn(x.title, () => pick(x)))}
              {p.issues
                .filter((i) => i.entryId === e.id)
                .map((i) => (
                  <p key={i.id}>
                    {i.text} · {i.status}
                  </p>
                ))}
              <h3>检查记录</h3>
              {e.checks.map((c, i) => (
                <p key={i}>
                  {c.kind} · {c.text}
                </p>
              ))}
              <h3>爽点检查</h3>
              {payoff.map((s) => (
                <label key={s}>
                  <input
                    type="checkbox"
                    checked={e.risks.includes(s)}
                    onChange={() =>
                      edit((v) => {
                        const item = v.entries.find((x) => x.id === e.id)!;
                        item.risks = item.risks.includes(s)
                          ? item.risks.filter((x) => x !== s)
                          : [...item.risks, s];
                      })
                    }
                  />
                  {s}
                </label>
              ))}
              {e.risks.length > 0 && (
                <p>给主角一次主动选择，并记录这个选择能改变什么。</p>
              )}
            </>
          )}
          {p &&
            page === "版本对比" &&
            (versions.length ? (
              <>
                <nav>
                  {[left, right].map((n, i) => (
                    <label key={i}>
                      {i ? "对比版本" : "起始版本"}
                      <select
                        value={n}
                        onChange={(ev) => (i ? R : L)(+ev.target.value)}
                      >
                        {versions.map((v, j) => (
                          <option key={j} value={j}>
                            v{v.n}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                </nav>
                {[...new Set([...a, ...b].map((x) => x.id))].map((key) => {
                  const x = a.find((i) => i.id === key),
                    y = b.find((i) => i.id === key);
                  return (
                    <article key={key}>
                      <small>
                        {!x
                          ? "新增"
                          : !y
                            ? "删除"
                            : x.status !== y.status
                              ? "状态变更"
                              : JSON.stringify(x) !== JSON.stringify(y)
                                ? "修改"
                                : "相同"}
                      </small>
                      <div className="diff">
                        {[x, y].map((z, i) => (
                          <section key={i}>
                            <b>{z?.title ?? "—"}</b>
                            <p>{z?.body}</p>
                            {z && (
                              <details>
                                <summary>全部字段</summary>
                                <pre>{JSON.stringify(z, null, 2)}</pre>
                              </details>
                            )}
                          </section>
                        ))}
                      </div>
                    </article>
                  );
                })}
                {btn("恢复右侧版本", () =>
                  dialog({
                    title: "确认以 v" + (right + 1) + " 为新底稿？",
                    fields: [],
                    submit: () =>
                      edit((v) => {
                        const restored = structuredClone(b);
                        v.entries = v.entries
                          .filter((x) => !restored.some((y) => y.id === x.id))
                          .map((x) =>
                            x.status === "已锁定"
                              ? { ...x, status: "待定" }
                              : x,
                          );
                        v.entries.push(...restored);
                        snapshot(v, restored);
                      }),
                  }),
                )}
              </>
            ) : (
              <p>锁定第一条设定后，这里会保留每一版底稿。</p>
            ))}
          {p && page === "导出" && (
            <>
              <label>
                文件格式
                <select value={format} onChange={(ev) => F(ev.target.value)}>
                  {["Markdown", "JSON", "纯文本"].map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
              </label>
              <label>
                导出范围
                <select value={scope} onChange={(ev) => S(ev.target.value)}>
                  {["仅底稿", "底稿＋待定", "全部含否决记录"].map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
              </label>
              {btn("下载文件", exportData)}
            </>
          )}
        </div>
      )}
      {form && <Sheet form={form} close={() => dialog(null)} />}
      {refOpen && p?.referenceProfile && (
        <ReferenceSheet
          project={p}
          close={() => setRefOpen(false)}
          tab={refTab}
          setTab={setRefTab}
          onGenerate={generateReferenceCandidates}
          onCraftCandidates={generateCraftCandidates}
        />
      )}
    </>
  );
}
const rootElement = document.getElementById("root");
if (rootElement) createRoot(rootElement).render(<App />);
