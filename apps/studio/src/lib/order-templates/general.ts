/** 「通用」分类的任务模板（完整正文，可直接下单）。 */
import type { OrderTemplate } from "./types";

export const GENERAL_TEMPLATES: OrderTemplate[] = [
  {
    id: "general-handoff",
    category: "通用",
    title: "写一份交接说明",
    summary: "产出 notes/handoff.md，验收文件字节数与三节小标题是否齐全。",
    body: `# 写一份交接说明

## 目标
在 notes/handoff.md 写一份能直接交给下一位同事的交接说明，内容必须来自当前工作区的真实情况，不要编造。

## 要做的
1. 先浏览仓库根目录与 package.json（或等价的构建配置），确认项目怎么启动、怎么测试。
2. 新建 notes/handoff.md，至少包含三节：
   - 「## 已完成」：列出已经可用的能力，每条一句话；
   - 「## 下一步」：列出 2–4 件具体的未完成事项；
   - 「## 风险」：写出至少一个真实风险（例如未覆盖的测试、临时配置、已知缺陷）。
3. 文件总长度不少于 300 字节；不要用空的模板段落凑数。

## 验收标准
下面只有一个 yaml acceptance 块，命令都在工作区根目录执行。

\`\`\`yaml acceptance
- id: handoff-exists
  kind: artifact
  path: notes/handoff.md
  min_bytes: 300
- id: handoff-sections
  kind: command
  cmd: powershell -NoProfile -Command $t=Get-Content -Raw -Encoding UTF8 'notes/handoff.md'; if($t -notmatch '## 已完成' -or $t -notmatch '## 下一步' -or $t -notmatch '## 风险'){exit 1}
  expect_exit: 0
\`\`\`
`,
  },
  {
    id: "general-doc-skeleton",
    category: "通用",
    title: "搭一个文档目录骨架",
    summary: "创建 docs 三段式入口文件，验收三个 artifact 各不少于 120 字节。",
    body: `# 搭一个文档目录骨架

## 目标
在工作区里建立 docs 的三段式目录骨架，每个目录都有一份可读的入口文件。

## 要做的
1. 新建 docs/guide/index.md：写给第一次使用的人，说明「这是什么、怎么开始」。
2. 新建 docs/api/index.md：列出当前对外暴露的接口或模块；没有就写「暂无对外接口」并说明原因。
3. 新建 docs/faq.md：至少 3 个真实会被问到的问题与答案。
4. 每份文件都要有一级标题，内容不少于 120 字节；不要把「TODO」「待补充」当正文。
5. 不要删除 docs 下已有的文件，这一单只增不改。

## 验收标准
\`\`\`yaml acceptance
- id: guide
  kind: artifact
  path: docs/guide/index.md
  min_bytes: 120
- id: api
  kind: artifact
  path: docs/api/index.md
  min_bytes: 120
- id: faq
  kind: artifact
  path: docs/faq.md
  min_bytes: 120
\`\`\`
`,
  },
  {
    id: "general-todo",
    category: "通用",
    title: "生成可执行的 TODO 清单",
    summary: "把散落的 TODO/FIXME 汇总成 TODO.md，验收文件与「- [ ]」条目。",
    body: `# 生成可执行的 TODO 清单

## 目标
把当前工作区里散落的待办（代码里的 TODO/FIXME、README 里的「未完成」）汇总成一份可执行的 TODO.md。

## 要做的
1. 用搜索工具找 TODO、FIXME、待办，不要靠肉眼猜。
2. 新建 TODO.md，按优先级分三节：「## 高」「## 中」「## 低」。
3. 每条格式固定为「- [ ] 文件:行号 — 一句话说明」；找不到对应位置就写「- [ ] 全局 — …」。
4. 至少 5 条；如果确实少于 5 条，就在文件里写清「已全部清理」并列出检查过的路径。
5. 不要改源码，这一单只产出清单。

## 验收标准
\`\`\`yaml acceptance
- id: todo-exists
  kind: artifact
  path: TODO.md
  min_bytes: 200
- id: todo-sections
  kind: command
  cmd: powershell -NoProfile -Command $t=Get-Content -Raw -Encoding UTF8 'TODO.md'; if($t -notmatch '## 高' -or $t -notmatch '## 中' -or $t -notmatch '## 低'){exit 1}
  expect_exit: 0
- id: todo-items
  kind: command
  cmd: powershell -NoProfile -Command $t=Get-Content -Raw -Encoding UTF8 'TODO.md'; if($t -notmatch '- \\[ \\]'){exit 1}
  expect_exit: 0
\`\`\`
`,
  },

];
