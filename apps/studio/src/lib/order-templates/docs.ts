/** 「文档」分类的任务模板（完整正文，可直接下单）。 */
import type { OrderTemplate } from "./types";

export const DOCS_TEMPLATES: OrderTemplate[] = [
  {
    id: "doc-readme",
    category: "文档",
    title: "写一份能照着跑的 README",
    summary: "补 README 的安装/使用/开发三节，验收 1200 字节与小标题。",
    body: `# 写一份能照着跑的 README

## 目标
在仓库根目录写 README.md，让一个没接触过这个项目的人能照着它把项目跑起来。

## 要做的
1. 读 package.json（或 Cargo.toml / pyproject.toml）与现有脚本，命令必须以项目真实配置为准。
2. README.md 至少包含：
   - 项目是做什么的（3 句以内）；
   - 「## 安装」：前置依赖与安装命令；
   - 「## 使用」：最短的一条可运行命令；
   - 「## 开发」：本地开发、测试、构建命令；
   - 「## 目录结构」：只列真正重要的 5–8 个路径。
3. 不要写「本项目非常优秀」这类空话；命令用代码块，路径写相对路径。
4. 总长度不少于 1200 字节。

## 验收标准
\`\`\`yaml acceptance
- id: readme
  kind: artifact
  path: README.md
  min_bytes: 1200
- id: readme-sections
  kind: command
  cmd: powershell -NoProfile -Command $t=Get-Content -Raw -Encoding UTF8 'README.md'; if($t -notmatch '## 安装' -or $t -notmatch '## 使用' -or $t -notmatch '## 开发'){exit 1}
  expect_exit: 0
\`\`\`
`,
  },
  {
    id: "doc-design",
    category: "文档",
    title: "把设计文档改写成可评审结构",
    summary: "按背景/目标/方案/风险重组 docs/design.md，验收 1500 字节与结构。",
    body: `# 把设计文档改写成可评审结构

## 目标
把 docs/design.md 改写成一份可以直接评审的设计文档：保留事实与既有决定，只调整结构与补齐缺失的理由。

## 要做的
1. 先通读原文，列出其中的事实、决定、已否决的方案；不要引入原文没有的新功能。
2. 按下面顺序重组：「## 背景」「## 目标」「## 方案」「## 风险与取舍」「## 未决问题」。
3. 「## 方案」要写清数据流或调用链；「## 风险与取舍」至少 2 条，写清选了什么、放弃了什么、为什么。
4. 原文没有依据的地方标注「待确认」，不要编造数字或结论。
5. 改写后总长度不少于 1500 字节。

## 验收标准
\`\`\`yaml acceptance
- id: design
  kind: artifact
  path: docs/design.md
  min_bytes: 1500
- id: design-sections
  kind: command
  cmd: powershell -NoProfile -Command $t=Get-Content -Raw -Encoding UTF8 'docs/design.md'; if($t -notmatch '## 背景' -or $t -notmatch '## 方案' -or $t -notmatch '## 风险与取舍'){exit 1}
  expect_exit: 0
\`\`\`
`,
  },
  {
    id: "doc-api",
    category: "文档",
    title: "补一份接口文档",
    summary: "按代码里的路由写 docs/api.md，验收字节数与接口小节。",
    body: `# 补一份接口文档

## 目标
为当前项目实际对外提供的接口写 docs/api.md，字段、错误码、示例都来自代码，不靠猜。

## 要做的
1. 从路由注册或导出的客户端函数入手，列全接口；没有接口就写「当前版本不对外提供 HTTP 接口」并说明替代方式。
2. 每个接口按固定小节写：标题形如「### GET /path」、用途、请求参数表、响应示例、可能的错误。
3. 参数表用 Markdown 表格，列：名称、类型、必填、说明。
4. 示例必须是合法 JSON；敏感字段用占位符，不要写真实密钥。
5. 总长度不少于 1000 字节。

## 验收标准
\`\`\`yaml acceptance
- id: api-doc
  kind: artifact
  path: docs/api.md
  min_bytes: 1000
- id: api-sections
  kind: command
  cmd: powershell -NoProfile -Command $t=Get-Content -Raw -Encoding UTF8 'docs/api.md'; if($t -notmatch '## 接口' -or $t -notmatch '### '){exit 1}
  expect_exit: 0
\`\`\`
`,
  },

];
