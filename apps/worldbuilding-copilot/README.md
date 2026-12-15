# 世界观共创生成器

把“作者和 AI 一问一答拆解世界观”的过程，变成可追踪、可验证、可锁定底稿的工作台。

**线上：<https://worldbuilding.yuncai.site/>**

UI/UX 基线来自你提供的源码：`D:\software\code\ideas\list\tools\worldbuilding-copilot`。这次保留它的海蓝纸船品牌、纸张输入、潮汐便签、港口插画、右栏底稿便签与原生 dialog，不再使用之前的深色重写版；只在这套界面上扩展「参考小说本地学样」与新数据兼容。

---

## 一、启动与构建

需要 Node 22.12+（或 Node 24）。在 `apps/worldbuilding-copilot` 下：

```bash
npm install
npm run dev
npm run build      # tsc --noEmit && vite build
npm run preview
npm test           # vitest（10 项无界面测试）
```

构建产物在 `dist/`，纯静态，无后端。

---

## 二、工作台

- 顶栏：海蓝纸船 / 世界观共创生成器；项目库、导出、本地模式。
- 左栏：搜索、设定档案（世界规则 / 势力 / 地点 / 系统 / 人物 / 剧情线 / 术语）、参考小说。
- 中栏：纸张输入框、潮汐便签、对话记录、四类检查（矛盾检查 / 反例验证 / 因果补链 / 边界限定）、模型协作。
- 右栏：我的底稿、港口插画、底稿便签、待确认 / 待定 / 已否决 / 已采纳、风险标记、信息差账本、版本历史。
- 移动端：分类 / 对话 / 底稿三个 Tab。

核心规则保持不变：

1. AI 与检查结果只进「待确认项」。
2. 确认后才进入底稿；旧版自动作废，历史快照保留。
3. 否决只留档；待定不替你选。
4. 编辑已锁定条目的正文会退出底稿，需要重新锁定。

---

## 三、参考小说学习（本次扩展）

左栏「参考小说」支持导入你已有的小说：

- 格式：TXT / Markdown / EPUB / DOCX / 章节 JSON；单本上限 20MB，正文最多保留 400 万字符。
- 章节 JSON 结构：`{ name, author, frontMatter, chapters: [{ title, content }] }`；也接受章节数组本身。可用项目内脚本把 TXT 拆成这种 JSON。
- 解析：TXT 自动尝试 UTF-8，必要时回退 GB18030；EPUB 读 `container.xml → OPF → spine`；DOCX 读 `word/document.xml` 段落。
- 本地学样（不调用模型）：
  - 章节切分、字数、对白占比、平均句长、人称视角
  - 语感（冷峻 / 史诗 / 悬疑 / 热血 / 诡谲 / 明快 / 温情等）
  - 命名法：高频后缀、专名长度、对白提示词中出现的人名
  - 规则句线索、2–3 段节选
  - 生成一份只描述方法的《参考模版》
- 点「查看模版」可看：摘要 / 参考模版 / 节选 / 术语线索。
- 点「生成候选」会从模版派生 3 条待补全候选，全部进入「待确认项」，不会直接进底稿。
- 导入入口区分：参考小说走**左栏「参考小说 → 导入参考小说」**；项目库的「导入工作台 JSON」只收工作台项目 JSON。若在项目库误选了参考小说 JSON，会自动识别并按参考小说导入，不会静默创建空项目。
- AI 调用时，如果已学样，会发送模版摘要与节选（约 3000 字），而不是整本原文；系统提示明确“只学结构、语感、命名法与呈现方式，不复制专名与情节”。
- 原文与模版只存在当前浏览器 IndexedDB；`参考模版` 标签页和“原文开头”都只在本机展示。

> 之前部署的深色版数据会在读取时自动迁移到本界面的数据形状（英文状态、`references/infoGaps/tbds` 等）；导入旧版 JSON 也会先迁移再校验。

---

## 四、本地模式与 AI

### 本地模式

不配置模型也能完整使用：项目库、建条目、四类检查、待确认项四种处理、锁底稿、版本对比/回滚、参考小说学样、导出。

### 模型协作（可选）

设置里填写 OpenAI 兼容接口、API Key、模型名。四个动作：

1. 生成设定建议
2. 矛盾检查
3. 反例推演
4. 补链建议

所有输出只进入待确认项。Key 只存在当前页面内存，刷新后需重填；不写入项目或导出。远端接口必须 HTTPS，本机 localhost 可用 HTTP；跨域由模型服务决定。

---

## 五、数据与导出

- IndexedDB：库 `worldbuilding-copilot`，对象仓库 `projects`，按项目 ID 隔离。
- `Project`：`id/name/pitch/genre/updated/created/entries/issues/versions/messages/reference/filename/ledger`，本次新增可选 `referenceProfile/referenceFormat/referenceChars`。
- `Entry`：标题、正文、分类、状态（待确认/已锁定/待定/已否决）、检查、因果、边界、爽点风险、关联。
- `DraftVersion`：`{ n, date, entries }`；锁定后当前底稿取最后一个版本。
- 导出：Markdown（按分类分节）、JSON（完整数据）、纯文本摘要；范围：仅底稿 / 底稿+待定 / 全部含否决记录。
- 项目库「备份项目」与导出 JSON 都包含参考原文和模版，便于换域名/换浏览器恢复。浏览器按 origin 隔离存储，换域名前先备份。

---

## 六、文件

```text
src/
├── main.tsx       工作台、项目库、条目详情、版本对比、导出、设置、参考模版 dialog
├── model.ts       数据类型、快照、检查、导入校验、旧版数据迁移
├── db.ts          IndexedDB
├── ai.ts          OpenAI 兼容适配；发送参考模版摘要/节选
├── novel.ts       参考小说解析（TXT/MD/EPUB/DOCX/JSON）与本地学样
├── craft.ts       六维写作技法分析（开篇钩子/章末钩/节奏/节拍/对白/悬念）
├── text.ts        文本统计与截断
├── style.css      海蓝纸船/纸张/港口插画、响应式、参考模版面板
└── test/          10 项无界面测试
public/
├── art/           boat / paper / grain / tides / harbor
└── design-light.png
```

---

## 七、部署

**2026-12-11 12:37 已上线 <https://worldbuilding.yuncai.site/>**（新增六维写作技法画像：开篇钩子/章末钩/节奏曲线/解锁节拍/对白密度/悬念手法，含 CSS 可视化 + AI 提示词注入 + 技法候选生成）

- 静态根：`/var/www/worldbuilding-copilot`
- nginx：`/etc/nginx/sites-enabled/worldbuilding-copilot`
- 证书：Let's Encrypt ECDSA，`/etc/letsencrypt/live/worldbuilding.yuncai.site/`，到期 2027-03-10；certbot webroot `/var/www/letsencrypt`，续期 dry-run 通过
- 已验收：HTTP → HTTPS 301、HTTPS 200、证书 SAN、CSP/HSTS、静态资源 200、SPA fallback 200、未知资源 404
- 更新：`npm run build` 后上传 `dist/` 即可，nginx/证书无需改动

真实窗口的视觉/交互验收仍待授权控制电脑后执行；当前验证为类型检查、构建、10 项无界面测试与公网 HTTP 验收。

---

## 八、验证与限制

- `npm run typecheck` 通过；`npm run build` 通过。
- `npm test`：6 个测试文件 / 20 项通过（章节与参考分析、EPUB/DOCX/JSON 解析、快照、旧版迁移、六维写作技法、海蓝纸船工作台启动、参考模版 dialog 与候选生成）。
- 已知限制：本地规则是启发式，可能误报/漏报；参考分析基于抽样统计与正则线索，术语抽取会有噪声；EPUB/DOCX 只提取正文文本；无后端、登录、云同步；数据只在此浏览器。
- 视觉素材来自你提供的源码目录；没有引入付费字体或图片。
