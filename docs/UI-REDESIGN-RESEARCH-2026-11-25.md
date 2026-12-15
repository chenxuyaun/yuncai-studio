# 云章对话首页改版：开发前调研与复用决策

日期：2026-11-25  
范围：将 `future-agi-platform-redesign.zip` 的暖纸色对话界面落到云章现有应用，不改造各创作域的生成后端。

## 用户目标与验收

- 用户进入应用后以真实对话为主入口，查看生成媒体、修改作品并继续对话；需要时仍可进入作品与灵感入口。
- 复用云章已有会话、流式响应、Markdown、项目/作品上下文、审批、任务恢复、媒体卡、作品归档与提示词检索；禁止把 ZIP 中的模拟生成与虚构状态接入产品。
- 主要入口在无界面检查可构建；真实鼠标/键盘和桌面视觉验收留待用户明确授权。

## 公开资料结论

检索关键词：`accessible React AI chat primitives streaming composer`、`Radix UI accessibility keyboard focus dialog`、`Tailwind CSS v4 theme variables`。

- assistant-ui 的 React primitives 把消息线程、输入区、滚动、流式状态和工具调用作为可组合界面能力；对云章的启发是保留平台自有状态机与协议，组件呈现层按真实状态组合，不另起一套聊天执行框架。来源：[assistant-ui primitives](https://www.assistant-ui.com/docs/primitives)。
- Radix 的无障碍指南强调键盘可达、焦点管理和语义状态；对作品/灵感对话框及窄屏侧栏继续使用现有 Radix 组件，避免自制不可访问的覆盖层。来源：[Radix accessibility](https://www.radix-ui.com/primitives/docs/overview/accessibility)。
- Tailwind v4 支持用 CSS-first theme variables 管理设计 token；本轮以页面作用域 CSS variables 统一暖纸色，不引入第二套 token/build 配置。来源：[Tailwind theme variables](https://tailwindcss.com/docs/theme)。

## GitHub 候选与决定

检索关键词：`GitHub React AI chat UI streaming MIT assistant-ui`、`GitHub shadcn ui Radix components`、`GitHub React chat UI kit`。

| 候选 | 看到的实现 / 许可 | 决定 |
| --- | --- | --- |
| [assistant-ui/assistant-ui](https://github.com/assistant-ui/assistant-ui) | 可组合 React 聊天组件、流式状态和适配器；MIT。云章已有自己的 Rust RPC/SSE、运行账本、审批票据和恢复语义。 | 不整套引入，避免第二状态机；参考组件边界与流式呈现。 |
| [shadcn-ui/ui](https://github.com/shadcn-ui/ui) | Radix/shadcn 源码组件；MIT。云章已有 Radix 与对应对话框等组件。 | 直接复用云章现有组件，不复制上游实现。 |
| [chatscope/chat-ui-kit-react](https://github.com/chatscope/chat-ui-kit-react) | 通用聊天组件库；MIT，但视觉体系和定制层不符合本次作品式对话布局。 | 不引入额外依赖。 |

## 云章本地盘点

- `apps/studio/src/saios/pages/SaiosDialoguePage.tsx` 已有会话列表、流式发送/停止/重试、Markdown、媒体生成/编辑卡、项目和目标作品上下文、审批/恢复、记忆与运行追踪；`MINIMAL_CHAT` 当前将多项入口整体隐藏。
- `apps/studio/src/HomeDashboard.tsx` 将非设置路由都钳制到 `dialogue`，导致作品浏览器“继续编辑”无法到达目标工作室。
- `apps/studio/src/components/works/works-browser-dialog.component.tsx` 是真实作品查询与继续编辑入口；`apps/studio/src/components/PromptDrawer.tsx` 使用既有提示词检索 RPC，可作为真实灵感库。
- 栈为 React 19、Tailwind v4、Radix、Lucide；无需新增依赖。ZIP 原型含内存假项目、假消息、延迟模拟生成和伪运行状态，仅采用页面结构/颜色/排版参考，不复用这些行为。

## 采用决策

采用 ZIP 的暖纸色、左侧最近对话、中央作品式消息流、底部输入区和可收起上下文栏；按云章现有业务接入真实对话、作品浏览器、提示词抽屉及工作室路由。新增样式作用域和少量导航回调，不替换 Rust 对话协议、不增加依赖、不改造媒体生成算法。静态 lint/build 后汇总未授权的真实窗口验收项。

改版隐藏了旧全局顶栏；复查发现本地更新检查原先只在旧顶栏可见。保留 `HomeDashboard` 已有的 `check_local_update` / `apply_local_update` 调用和 Rust `local_update` 的安装包路径校验，将同一状态、重检、安装包位置和更新动作接到新对话页头，不另建更新机制或安装器。依据是本地 `HomeDashboard.tsx` 与 `src-tauri/src/local_update.rs`，不新增外部依赖。

## 按解压源码和用户设计图逐项对齐（2026-11-25）

用户补充了解压目录 `<USER_HOME>\Downloads\future-agi-platform-redesign`。复核 `src/components/ChatView.tsx`、`Sidebar.tsx`、`Inspector.tsx`、`App.tsx` 和 `index.css` 后，确认此前把另一张空白对话截图误当成最终版式，导致页头加头像及双行标题、项目绑定条独立占一行、控制台默认收起、回复内容窄卡化。这些选择与用户当前指定的活跃对话设计不符，现按解压源码中一致的结构修正。

- 左侧栏直接移植解压源码的 `Sidebar.tsx` 结构与 `Icon.tsx` 路径，并把会话/导航回调映射到云章真实接口。复用源码的 Google Fonts：Noto Serif SC、Ma Shan Zheng、JetBrains Mono；底部 `ink-peaks.jpg` 按原始侧栏 288px、40% 混合与渐隐遮罩还原。状态文案使用真实模型与 `dshOnline`；保留视觉运行条，但不复制原型中的 Atlas-7 名称或虚构 token 统计。
- 页头改为单行会话标题与上下文摘要，真实服务状态作为 READY / 未连接指示；更新、刷新、右侧控制台仍沿用云章既有行为，重命名和导出收进更多操作菜单。
- 大屏默认打开右侧创作控制台。其沿用页承载原项目/作品绑定与知识库开关；参数页承载现有模型、Skill 选择及真实系统状态；执行与记忆页继续使用既有 runs / memories 数据。没有照搬原型中不存在于云章的自由协作模式、色彩/一致性滑块、虚构版本和生成分数。
- 移除主标题下独立项目绑定横条，避免抢占画布高度；项目与作品选择仍可由控制台入口及“需要先选项目”提示抵达。
- 助手文本使用朱砂色竖线，消息宽度与单张媒体内容最大 1180px，媒体卡铺满内容列并将操作栏放在作品下方；保留项目当前媒体尺寸和真实预览/重试/下载/继续修改行为。
- 把 502 / 后端解析错误压缩为不推动布局的大幅横幅的短错误行；错误、重试和关闭操作依旧明确可见，不伪装为正常连接。
- 不接入 ZIP 原型的模拟生成、内存假项目和演示聊天数据；不引入新依赖。该轮只跑构建/静态检查；按 `AGENTS.md`，真实窗口视觉验收等待用户明确授权。

## 设置页壳层复查与纠正（2026-11-25）

用户对照截图后发现：上一轮记录中“左侧栏直接移植源码”的结论只适用于对话路由。系统设置路由仍由 `HomeDashboard` 渲染旧 `studio-sidebar`、全局 topbar 与 footer；`settings-redesign.css` 只换色，没有复用源码布局。这是上一轮迁移范围遗漏，截图中仍显示旧星形 logo、新对话大按钮和鲸鱼坞即为证据。

本次复核解压源码：`src/components/Sidebar.tsx` 是作品/对话/灵感导航、最近会话、底部运行状态的左壳；`src/components/Inspector.tsx` 是**创作上下文控制台**，不包含系统设置表单。项目没有提供系统设置页设计。来源无单独 `LICENSE` 文件（该工作区是用户提供 ZIP 的解压副本，按用户明确指定将所需页面代码迁入；只复制左壳结构/表现并以真实会话与模型状态替换样例数据）。

决定：系统设置路由使用云章现有 `ReferenceSidebar`（其 DOM/类名按 `Sidebar.tsx` 迁入并已接真实会话）作为统一左壳，隐藏该路由的旧顶栏、旧全局侧栏和 footer；中间保留现有 `SaiosSettingsPage` 的真实设置表单和保存行为。设置页右侧“快捷操作”属于云章原有真实功能，不伪装成源码的 Agent Console；不引入原型中的 Atlas-7 假状态、假记忆或媒体参数。真实窗口验收仍需用户明确允许控制电脑。

## 按解压工程直接迁移前端基线（2026-11-25）

用户决定不再继续修补当前活动前端，先把 `<USER_HOME>\Downloads\future-agi-platform-redesign` 的页面源码迁入云章，再逐项接回功能。

- 公开资料与 GitHub 选型沿用本文件第一节已核对的 React 可组合聊天界面、Radix 无障碍和 Tailwind v4 token 结论；本轮没有引入新聊天框架或组件库。迁移目标是用户指定的本地原型源码，而不是再选择另一套视觉方案。
- 本地核对：原型使用 React 19、Tailwind v4、lucide-react 风格组件；云章已有 React 19、Tailwind v4、lucide-react 及兼容的 `clsx` / `tailwind-merge`，不需改依赖。原型目录未发现独立 `LICENSE` 文件；这是用户明确指定的本地设计工程，按用户授权迁移到同一产品代码库，不对外发布独立副本。
- 原型 `App.tsx` / `data.ts` 含内存 seed 项目、静态图片和 `setTimeout` 模拟的生图执行。迁移阶段严格区分“视觉源码已迁入”和“业务功能已接入”；其演示数据和模拟执行不作为云章真实后端能力的证据。后续连接聊天、作品和灵感时，以 Rust RPC、真实作品存储与现有任务/审批机制为准。
- 实施决定：把提供的 `src/components`、`data.ts`、`types.ts`、工具和资产复制到隔离的 `apps/studio/src/redesign`；根路由直接呈现原型 `App.tsx`，旧云章入口仍可经显式回退路由访问，保留全部后端和功能模块，不物理删除尚需复用的业务代码及工作树改动。原型 CSS 复用原内容，去掉其重复的 `@import "tailwindcss"`（云章入口已经导入），并沿用原型 HTML 中已存在的字体引用。
- 验证边界：先以 TypeScript / Vite build、lint、unit 和 diff 检查确认源码可运行；不进行浏览器点击或桌面视觉验收，直到用户明确授权控制电脑。不能据此宣称当前已接通的聊天或其他业务功能与原型视觉完全验收。

迁移核验结果：原型组件、数据、类型、工具与 6 个图片资产共 **17 个文件 SHA256 与源目录一致**；CSS 唯一适配是复用云章已导入的 Tailwind 与相同主题 token，并把浏览器控件色彩方案设为浅色。根路由和 `/$pageId` 现在载入迁移后的 `SourceDesignApp`，旧 `HomeDashboard` 只通过 `/legacy` 回退入口载入。`pnpm --dir apps/studio build` 通过，`lint` 退出码 0（包含 warning），单测 **204/204** 通过，`git diff --check` 通过。

本轮只切换 UI 基线，未接通业务：原型当前仍包含 `seedProjects` 静态演示数据及 `setTimeout` 模拟生成；作品和灵感页面也读原型样例。下一阶段必须逐项替换这些演示状态，优先接现有对话 RPC/流式状态机，再接真实作品和灵感源。HTTP 监听核对显示：云章 Vite 进程在 `127.0.0.1:5173` 和 `127.0.0.1:5174`，解压目录自己的预览进程在 `[::1]:5173`；由于 `localhost` 优先连到 IPv6 预览，查看云章修改应使用明确的 `http://127.0.0.1:5173/`。未用浏览器控制或截图验收。

## 新源码首页功能迁移：真实对话阶段 1（2026-11-25）

### 调研复用决定

- 公开资料关键词：`assistant-ui React ThreadPrimitive runtime streaming`、`AI SDK useChat resumable streams stop`、`LangGraph persistence checkpoint interrupt resume chat`。assistant-ui 的 thread primitives 负责消息呈现与滚动机制，要求应用提供 runtime；Vercel AI SDK `useChat` 可以提供 transport/streaming/stop，但可恢复流仍依赖应用自己的持久化，并且与停止行为有边界；LangGraph 文档强调 checkpoint 持久化状态。结论：本阶段复用云章已有持久化线程与流，不再叠加第二套 useChat/Agent runtime。
- GitHub 关键词：`site:github.com/assistant-ui/assistant-ui ThreadPrimitive auto-scroll streaming React source`、`site:github.com/vercel/ai useChat stop resumable streams issue source`、`site:github.com SSE streaming React chat message persistence checkpoint resume UI application`。复核 assistant-ui 的 thread 呈现组件、Vercel `use-chat.ts` 与停止/恢复 issue；未新增依赖。
- 本地核对：`SaiosDialoguePage.tsx`/`saios-api.ts` 已拥有 `saios_dialogue_list/create/bind_context/stream_start/stream_poll/streams_active/stream_stop`、项目上下文、模型/Skill、知识开关、Markdown、审批/任务/媒体消息卡等协议。本阶段新页面使用这些 API 和 message extra 组件；`SourceDesignApp.tsx` 仍是演示原型，不成为产品默认入口。

### 功能边界与落地情况

- 根路由现在呈现迁入的暖纸色源码布局并连到真实会话数据；`/$pageId` 与 `/legacy` 保留旧云章功能入口，`/prototype` 保留原始假数据原型以对照。未删除旧业务模块。
- 第一批落地：线程列表/创建/切换，真实模型与 Skill 选择，项目和目标作品绑定，知识检索开关，后端流式发送、事件轮询、停止、切回线程时续接，以及真实消息中的审批/任务/媒体附加卡片。自然语言仍可经既有对话后端触发受支持的媒体任务；此处复用现有后端与卡片，不复制原型本地 `setTimeout` 生图逻辑。
- 明确未迁入：参考图片上传与视觉理解、各媒介专业参数面板、作品/灵感导航的数据入口、从新壳打开对应专业编辑器继续修改、会话重命名/删除、更新提示等。侧栏“作品/灵感”显示禁用态，提示下一阶段接真实数据；旧功能仍从 `/$pageId` 或 `/legacy` 访问。
- AGI 实际性：此阶段把已有真实对话流、项目上下文和受控操作卡接入新外壳，是产品入口迁移，不证明系统具备通用自主规划或持续学习；媒体和跨工具闭环待逐项迁移与验收。

### 验收边界

无界面验证已完成：`pnpm --dir apps/studio build` 通过；`pnpm --dir apps/studio test:unit` 为 **31 个文件、206 个用例通过**；`pnpm --dir apps/studio lint` 退出码 0（有仓库既有及新增页面的 warning）；变更文件定向 oxlint 退出码 0；`cargo test -p yuncai-studio --lib dialogue_agent -- --test-threads=2` 为 **58 通过、0 失败**；`node apps/studio/scripts/regression.mjs --node-only` 为 **328 通过、0 失败、0 跳过**；`node apps/studio/scripts/chat-first-api-acceptance.mjs` 在隔离目录、Mock 生图和本地确定性视频上游下 **10/10 通过**；`git diff --check` 通过。Node-only 和 HTTP 回归覆盖既有规则/API，不等同于新页面组件的端到端交互。

未进行浏览器/桌面点击、CDP、Playwright/Puppeteer 或截图验收；按 `AGENTS.md`，待用户明确授权“可以控制电脑”后与其他模块集中验收。真实付费模型、媒体服务和发布安装包也未在本轮验证。

## 新对话壳恢复系统设置入口（2026-11-25）

- 用户目标与验收：从新对话首页能打开云章原有系统设置页，且设置表单仍使用云章后端 RPC。
- 公开资料结论：TanStack Router 使用已有路由进行 SPA 导航；适合沿用注册好的路由，不新增第二套路由状态。来源：[TanStack Router Navigation](https://tanstack.com/router/latest/docs/guide/navigation)。
- GitHub 核对：检查了 [TanStack/router navigation guide](https://github.com/TanStack/router/blob/main/docs/router/guide/navigation.md)，其推荐用户主动导航使用 `Link` 或 `useNavigate`，路径参数以 `params` 传入。
- 本地实现：`app-router.tsx` 的 `/$pageId` 已由 `HomeDashboard` 承载；`HomeDashboard.tsx` 已把 `settings` 纳入可路由页面并渲染 `SaiosSettingsPage`，设置后端操作使用既有 `saiosRpc`。新入口仅遗漏在 `redesign/components/Sidebar.tsx`。
- 采用决定：侧栏添加系统设置按钮，使用 `useNavigate` 导航到既有 `/$pageId` 参数 `settings`；复用 `Sidebar` 现有 icon、暖纸色样式和 `SaiosSettingsPage`，不引入依赖、不改业务 API。
- 验收边界：跑 `apps/studio` 要求的 lint/build/verify 与 diff 检查；不进行浏览器或桌面点击，等待用户授权后集中验收。

## 新对话壳接入真实作品页（2026-11-25）

- 用户目标与验收：让新侧栏“作品”入口可打开跨媒介真实作品，能按名称、类型和项目筛选，并继续进入原工作室；不显示原型中的虚构版本。
- 公开资料结论：页面型导航适合在当前内容区呈现真实列表；Radix Dialog 的官方约定包含焦点约束、Escape 关闭与受控 open 状态，但这里不把一级“作品”导航做成模态弹窗。来源：[Radix Dialog](https://www.radix-ui.com/primitives/docs/components/dialog)。
- GitHub 核对：检查了 [Radix Dialog 文档源码](https://github.com/radix-ui/website/blob/main/data/primitives/docs/components/dialog.mdx) 与 [Primitives 实现](https://github.com/radix-ui/primitives/blob/main/packages/react/dialog/src/dialog.tsx)；没有找到需要额外引入的跨媒介作品库组件。已有对话框仍由本地 Radix 封装提供，不复制上游代码。
- 本地实现：`core/works/work-adapters.ts` 的 `loadCrossMediaWorkspace` 是跨媒介真实作品聚合入口，`project-work.model.ts` 提供 `filterWorksForBrowser`、归档归属和 `WorkItem` 上的 `targetPage/resumeContext`；旧首页已复用它们。迁入的 `redesign/components/Works.tsx` 使用原型 `Version/Project` 演示结构，不能拿来伪造真实作品。
- 采用决定：启用新侧栏作品项，在新壳内容区显示真实作品页；复用作品快照、项目/类型/关键词筛选及 `navigateWithContext` 恢复到专业工作室。状态只由页面读取，不增加作品副本、组件库或后端接口。
- 验收边界：执行前端 lint/build/unit、Node-only 检查与 diff 检查；真实窗口视觉、键鼠与浏览器自动化留待明确授权后验收。

## 新对话壳接入真实灵感库（2026-11-26）

### 调研复用决定

- 公开产品资料：[Microsoft Copilot Prompt Gallery](https://support.microsoft.com/en-us/accessibility/copilot/use-copilot-prompt-gallery-with-a-screen-reader) 的使用路径是先选择提示词、把它带入 Copilot 输入框，再由用户决定是否发送；用户可以按任务分类筛选并保存提示词。[保存收藏提示词](https://support.microsoft.com/en-us/microsoft-365-copilot/save-your-favorite-prompts-to-use-again?trk=article-ssr-frontend-pulse-little-text-block) 将收藏作为可重复使用的用户资产，而不是一次性演示卡片。
- GitHub 检索与源码核对单独进行：[`Joycai/open-prompt-gallery`](https://github.com/Joycai/open-prompt-gallery)（MIT）使用 Next.js、PostgreSQL、Docker 的独立服务；[`lettucebo/PromptLibrary`](https://github.com/lettucebo/PromptLibrary)（MIT）将提示词和说明分开，但依赖 GitHub Issues、OAuth 与 Worker；[`EddieTYP/image-prompt-library`](https://github.com/EddieTYP/image-prompt-library)（AGPL-3.0-or-later）是带独立 Python/SQLite 服务的图像提示词库。它们的持久化与运行方式不适合直接嵌入云章，不引入依赖或复制实现。
- 云章本地实现已具备账号提示词查询 `search_prompts`、本地收藏快照和自建提示词 JSON 存储。`PromptLibraryPage` 已处理分页、防抖搜索、分类、模板参数、收藏与自建条目；Tauri 命令已支持账号库搜索，HTTP Bridge 已支持本地提示词读写，但此前缺少 HTTP `search_prompts` 路由。新壳的灵感页仍读取原型 `INSPIRATIONS` 静态样例。

### 采用决定与边界

- 复用现有 Rust `PromptClient`、账号凭据解析、`local-prompts.json` 和既有 RPC；为浏览器 HTTP Bridge 增加与 Tauri 统一的账号库搜索处理，不创建另一份提示词数据或鉴权实现。
- 新壳灵感页呈现真实远程库、本地收藏及自建提示词；搜索、分类、收藏、自建/删除及参数模板填充复用现有规则。选择提示词后仅填入对话草稿，不自动发送；未配置账号库时如实显示错误并仍允许访问本地条目。
- 新壳空白聊天不再展示原型静态灵感卡，改为打开真实灵感库的入口；原型对照路由中的静态示例保留，不作为真实产品数据。
- 验证限于无界面：构建、lint、单测、Rust 后端测试及隔离数据/确定性 API 检查。真实账号服务调用、浏览器/桌面窗口点击和截图对照仍待用户授权及验收。

## 新对话壳接入图片理解（2026-11-26）

### 目标与外部调研

- 用户目标：对话里上传图片后，既能生成/修改图片，也能像普通对话一样提问和追问；图片随原消息持久化，重开会话仍可见。
- 公开资料关键词：`OpenAI vision chat completions image_url content array`、`multimodal chat image attachment follow-up conversation history`。OpenAI 官方 Chat Completions 接受由文本块与 `image_url` 块组成的 user message，图片可用 URL 或 data URL；多图可放在同一消息中。来源：[Images and vision](https://developers.openai.com/api/docs/guides/images-vision)、[Chat Completions TypeScript reference](https://developers.openai.com/api/reference/typescript/resources/chat/subresources/completions/methods/create)。
- 结论：图片必须进入发送给当前模型的真实消息体，单纯在前端显示缩略图或将图片路径拼进文字都不构成视觉理解。多轮追问要在后续请求中重新附上最近一轮图片，否则 OpenAI-compatible stateless chat 请求没有图像上下文。

### GitHub 检索与本地对照

- GitHub 检索词：`GitHub Vercel AI SDK chatbot multimodal image data URL`、`GitHub assistant-ui image message part attachment`。查看了 [vercel/ai chatbot example](https://github.com/vercel/ai/blob/main/content/docs/04-ai-sdk-ui/02-chatbot.mdx)、assistant-ui 的 message/attachment primitives；它们分别提供多模态消息部件或前端展示/运行时适配，但不会替云章完成 Rust 模型请求、会话持久化、停止与任务状态。均不整套引入，避免形成第二套会话状态机；本次不复制其代码。
- 本地盘点：`DialogueMessage.attached_images` 已是兼容旧数据的可选持久字段，`ChatView` 已能将其渲染为图片缩略图；`upload_image_base64` 将前端附件落入应用数据目录。`dsh_bridge::chat_complete_v2_stream` 负责当前模型选路、OpenAI-compatible SSE 与停止，但目前只发字符串 `content`；`chat.rs::complete_with_images_blocking` 已有非流式图像 data URL 组包器，不过走默认模型配置，不能替代当前选定模型的流式路径。

### 采用决策与安全边界

- 沿用当前会话与模型选路，在 `dsh_bridge` 的既有流式请求中仅扩展 `image_url` 消息块；用户图片保存在原 `DialogueMessage.attached_images`，后续追问最多重附最近 4 张图片。新消息附件优先于历史附件。
- 后端独立校验附件最多 4 张、扩展名白名单、单图大小、合计请求大小与 canonical path 必须位于应用数据目录内；拒绝缺失文件及越界/符号链接逃逸。前端不传 base64 到对话接口，也不把图像路径写入模型提示词。
- 保留现有流式增量、停止、幂等和选定模型。若当前服务拒绝视觉消息，报告模型/网关不支持或拒绝图片输入，不静默退回纯文本。模型兼容性的范围以确定性 Mock 的协议验收为限，真实上游视觉兼容待人工/用户运行验证。
- 代码完成后执行 Rust 单测、前端单测/构建/lint，以及隔离数据 + 确定性上游 API 检查；真实模型调用及窗口交互不在本轮自动化验证内。

### 实施与无界面验收记录（2026-11-26）

- 已实现：新壳“灵感”页接入云章真实提示词库，支持远程提示词搜索、分类、分页、收藏、本地自建条目、参数模板填写、复制与详情查看；选择“填入对话草稿”只把内容带回聊天输入框，不会自动发送。远程库不可用时，页面保留本地收藏和自建条目入口并展示错误。
- 已实现：HTTP Bridge 新增 `search_prompts`，与 Tauri 共用 Rust 查询逻辑及既有账号凭据解析；原提示词库 API 统一走 `saiosRpc`，不增加新依赖或第二份提示词数据。
- 已实现：新壳侧栏开放“灵感”入口；切换聊天/灵感/作品时保留聊天组件与草稿；实时聊天空状态提供打开真实灵感库入口，原型静态示例仅保留在原型路由。
- 无界面验证：`pnpm --dir apps/studio build` 通过；`pnpm --dir apps/studio test:unit` 通过（31 个文件、206 个用例）；`pnpm --dir apps/studio lint` 退出码 0（有既有及新增 warning，0 errors）；`pnpm --dir apps/studio test:prompt-api` 通过（隔离数据目录 + 确定性本地上游）；`cargo check/build --bin saios_server` 此轮前已通过；`git -c core.whitespace=cr-at-eol diff --check` 通过。
- `cargo fmt --check` 对整个既有 Rust workspace 报告大量未格式化差异（包含本轮未改文件），因此不运行全仓格式化，避免制造无关大 diff。该结果不能视为本轮新增 Rust 代码的独立格式验收。
- 未验收：未连接真实账号提示词服务；未进行浏览器/Tauri 页面点击、截图与视觉对照；真实窗口集中验收需等用户明确授权。
- 总体状态：本次灵感库接入代码已完成，无界面自动检查通过；真实 UI 验收待做。其他创作模块迁入新壳及其真实功能验收仍未完成。

## 新壳对话接入图片生成与连续改图（2026-11-26）

### 用户目标与验收

让作者在设计图的新聊天界面里上传参考图或引用前一版图片，以自然语言发起生成/修改；结果回到同一消息流，能再次选中继续修改。验收以真实服务端任务和可重开的会话媒体记录为准，不把本地预览或模型响应文本当成图像交付。

### 外部调研证据摘要

- **应该怎么做**：OpenAI 官方将单张生成/改图与对话式可编辑体验区分；Responses API 可把图片生成放进多轮会话，并在后续轮次引用先前结果。Open WebUI 的公开使用指南也采用“聊天输入附图 + 自然语言描述更改 + 结果直接显示在对话”的产品路径。参考：[OpenAI 图像生成工具指南](https://developers.openai.com/api/docs/guides/tools-image-generation)、[OpenAI 多轮图像生成指南](https://developers.openai.com/api/docs/guides/image-generation)、[Open WebUI 在聊天中生成和编辑图片](https://github.com/open-webui/docs/blob/main/docs/features/chat-conversations/image-generation-and-editing/usage.md)。
- **如何做**：保留正常聊天模型作为对话理解入口，图像生成/编辑单独走可配置媒体提供方；会话消息携带已经落盘的参考图路径/媒体 ID，生成后返回媒体任务与文件路径。OpenAI 图像编辑接口支持一个请求引用多个输入图并可返回部分结果事件；ComfyUI 要用其 API workflow 格式，不能直接把普通画布工作流 JSON 当 API payload。参考：[OpenAI Images Edit API](https://developers.openai.com/api/reference/resources/images/methods/edit)、[ComfyUI API workflow format](https://github.com/Comfy-Org/docs/blob/main/development/api-development/workflow-api-format.mdx)。
- **如何做好**：沿用幂等键、媒体任务状态、文件存在性核验、失败对账和取消语义；后续改图应显式引用所选来源版本/媒体，不要只靠“上一张”猜测。Open WebUI 官方文档要求图像编辑连接显式具备 edit 能力；ComfyUI 前端通过独立 queue/history store 管理排队与已完成任务。来源同上及[ComfyUI 队列状态实现](https://github.com/Comfy-Org/ComfyUI_frontend/blob/main/src/stores/queueStore.ts)。

### GitHub 独立检索与候选判断

- 检查了 [open-webui/open-webui](https://github.com/open-webui/open-webui) 与其聊天图像生成/编辑文档和 `generate_image` / `edit_image` 服务代码。它是完整 Python/FastAPI 产品而非 React 小组件；其仓库使用 Open WebUI License，含严格品牌保留条件，不复制代码或品牌。
- 检查了 [Comfy-Org/ComfyUI_frontend](https://github.com/Comfy-Org/ComfyUI_frontend) 的队列/历史 store 与 [API 格式文档](https://github.com/Comfy-Org/docs/blob/main/development/api-development/workflow-api-format.mdx)。前端仓库为 GPL-3.0，且是 Vue 节点编辑器，不适合直接嵌入聊天壳；仅借鉴它把排队、运行、取消、历史区分开的状态模型。
- 检查了 [invoke-ai/InvokeAI](https://github.com/invoke-ai/InvokeAI) Unified Canvas；许可证为 Apache-2.0，但它提供的是完整专业画布（文生图、图生图、修补、扩图），不是用户目标中的对话聊天组件，且会引入另一套 Python/前端/模型运行时。暂不引入，后续若需专业蒙版编辑再评估。

### 云章现有实现与缺口

- 既有 `SaiosDialoguePage` 已使用 `inspectImageFile` + `upload_image_base64` 将图片安全落盘，并把参考图路径、标签、来源消息/媒体 ID 传给 `saios_dialogue_try_image`；Rust `dialogue_media::try_submit_chat_image` 已负责生成/改图判断、幂等拦截、任务和媒体结果写回。
- 新壳 `LiveDialoguePage` 已保留真实流式聊天、`DialogueMessageExtras` 媒体卡、取消/对账/预览及媒体目标绑定接口，但此前把 `ChatView` 的 `allowAttachments` 设为 `false`，`sendMessage` 仅调用普通 `saios_dialogue_stream_start`，没有 `try_image` 路由；因此设计图中的参考图编辑链在新壳并未接通。
- 本地还有 `saios_dialogue_set_active_target` 和旧消息卡 `onQuoteMedia` 行为，可以直接复用来选择某张图作为下一轮的明确修改对象。

### 采用决定、实施范围与验收边界

- **直接复用本地能力**：把新壳附件选择接到现有校验/上传 RPC；新壳发送先调用 `saios_dialogue_try_image`，收到真实任务后使用 `DialogueMessageExtras` 展示会话里的媒体状态；“继续修改”绑定选中的 messageId/mediaId 并回填 composer，不新造生图 Worker 或第二份任务账本。
- 上传失败、参数澄清、外部任务待对账时保留用户草稿和参考图并显示真实错误；不自动把不支持的附件丢给纯文本聊天。普通无图片文本聊天继续走原流式接口。

### 实施与无界面验收（2026-11-26）

- 已实现：新壳聊天 composer 支持选择或拖入最多 4 张参考图；先按 `inspectImageFile` 的文件头/格式/20 MB 规则校验，再由现有 `upload_image_base64` 保存到运行数据根。上传中的发送按钮禁用，失败会保留草稿并显示原因；用户消息重开后从持久路径恢复附件预览。
- 已实现：新壳发消息先调用既有 `saios_dialogue_try_image`。只有后端判定为图片生成/改图才切入媒体队列；普通文字问题仍进入 `saios_dialogue_stream_start`。附图但请求不属于图片创作时明确告知未接入视觉问答，不把附件悄悄丢给文字模型。图片澄清、待对账或幂等请求仍保留输入内容。
- 已实现：生成图片复用 `DialogueMessageExtras` 真实媒体卡；卡片上的“继续修改”调用既有 `saios_dialogue_set_active_target`，并把选中图片的路径、来源消息 ID 和媒体 ID 带回输入框。新壳按 1.2 秒轮询既有媒体同步 RPC，完成、失败和待对账状态沿用同一消息记录。媒体卡颜色对齐源码暖纸主题；没有调整旧壳样式。
- 新增纯逻辑覆盖：`dialogue-image-input.test.ts` 验证空白指令默认文案、历史成图来源绑定、多图引用参数及请求 ID 随路径变化。
- 无界面验证：`pnpm --dir apps/studio test:unit` **32 文件 / 209 用例通过**；`pnpm --dir apps/studio build`（`tsc -b && vite build`）退出码 0；`pnpm --dir apps/studio lint` 退出码 0、0 errors（有仓库 warning，并有新壳 composer 外部预填/会话切换同步状态的 `set-state-in-effect` warning）；`node apps/studio/scripts/chat-first-api-acceptance.mjs` **10/10 通过**，其中新增真实隔离 HTTP 用例覆盖上传 JPEG、校验落盘路径、调用生图 RPC、同会话记录附件与完成成片；生成和视频上游均为确定性本地 Mock，无付费请求。
- 本轮无 Rust 代码改动；API 验收使用已有 `target/debug/saios_server.exe`，隔离数据放系统临时目录并在脚本结束后停止服务。未运行桌面或浏览器自动化。
- **尚未验收**：未在新壳窗口实际点选/拖入图片、观察附件预览、点“继续修改”并确认页面布局；未连接真实付费图像模型/ComfyUI，未构建安装版。按 `AGENTS.md`，界面验收等用户明确允许控制电脑后集中进行。
- **总体状态**：图片生成/修改接入代码已实现、无界面验证通过、真实窗口待验。新壳的视频生成路由与确认交互、专业编辑器入口及小说/漫画/音乐/角色等工作空间迁移仍未完成；因此不能据此判断整套创作中心或对话中枢“全部完成”。

### 图片内容问答接入（2026-11-26）

- 已实现：新聊天中附图后提问会进入当前选定模型的真实流式对话；后端将本地图片编码为 OpenAI-compatible `image_url` data URL，并在原用户消息中持久化附件路径。只附图片时给出明确的默认描述请求；继续追问时复用最近一张已附图片。附图请求直接进入问答路由，不绕行意图规划，也不会被图片/视频创作路由误判。
- 安全边界：后端限制最多 4 张、PNG/JPG/WebP/GIF、每张最多 20 MB、请求总计最多 40 MB；canonical 路径必须位于应用数据根内，拒绝缺失、越界和符号链接逃逸。Windows canonical 路径在持久化前剥离 `\\?\`/UNC verbatim 前缀，避免附件预览资产 URL 不兼容。模型/网关拒绝视觉消息时返回明确错误，不静默降级为纯文本。
- 复用取舍：没有添加 AI SDK、聊天组件或第二套消息状态；沿用 `DialogueMessage.attached_images`、`saios_dialogue_stream_start`、既有流式/停止/幂等与选定模型。
- 无界面验证：Rust 全量库测试 **248 通过、0 失败、8 忽略**；`cargo build --bin saios_server` 通过；前端单测 **33 文件 / 216 用例通过**、`pnpm build` 通过、`pnpm lint` 退出码 0（保留仓库现有 warnings）；`chat-first-api-acceptance.mjs` 以隔离数据 + 本地确定性 SSE 上游验证图片 data URL 与字节、同图追问、消息持久化和越界路径拦截，并连带通过既有 **10/10** 图像/视频闭环验收。
- 尚未验证：真实模型或第三方网关的视觉兼容性与限流行为；未在浏览器/Tauri 窗口点击验收，也未构建安装版。按 `AGENTS.md` 等待用户明确授权后，再与新壳其他功能一起集中验收。
- **当前状态**：图片问答代码已落地、无界面测试通过，真实模型和真实窗口待验；不代表新壳所有创作功能已迁完或全部完成。

## 新壳对话接入视频生成与失败恢复（2026-11-26）

### 外部调研与 GitHub 复用判断

- ComfyUI 官方说明：通过 `/prompt` 提交的 API workflow 会经过校验并进入队列，返回 `prompt_id` / 队列位置或错误；WebSocket 可接收执行事件。对云章的约束是把“已提交、排队、执行、产物可用”分开表达，不能把入队当作视频完成。来源：[ComfyUI server communication routes](https://github.com/Comfy-Org/docs/blob/main/development/comfyui-server/comms_routes.mdx)。
- LangGraph 工作流资料建议把长任务拆成离散、有状态的步骤，在用户可补充信息的位置中断，并对可重试步骤设限；Temporal 的人工审批设计也强调审批信号与长流程状态持久化。云章已有任务/检查点/审批/对账协议，因此只借鉴状态与交互边界，不新加工作流运行时。来源：[LangGraph workflow API](https://docs.langchain.com/oss/javascript/langgraph/thinking-in-graph-api)、[Temporal human-in-the-loop design patterns](https://docs.temporal.io/design-patterns)。
- GitHub 单独检索并检查了 [ComfyUI_frontend](https://github.com/Comfy-Org/ComfyUI_frontend)（GPL-3.0，队列/历史状态 UI）、[comfyui_orchestrator](https://github.com/shannonbarrera/comfyui_orchestrator)（视频任务队列和参考图编排）及 [Calliope](https://github.com/benjiyaya/Calliope)（对话式创作工具和显式审核卡）。这些仓库都是完整产品/服务或受不同许可约束的实现，不直接复制、不增加第二套队列或任务账本；仅参考提交状态与人工确认的呈现方式。

### 云章实现对照与采用决定

- Rust 已有 `saios_dialogue_try_video` 路由、媒体任务账本、图生视频参数/审批处理、幂等键、取消、对账、结果路径及文件缺失检查；旧对话页已有视频媒体卡。缺口在迁移的新聊天页：composer 仅把请求发送到普通文本流，生成图的“制作视频”动作也没有走视频接口。
- 新壳应先让后端识别是否为视频任务，再由既有后端决定进入参数确认、服务配置、监督审批、源图澄清、状态对账或已完成状态。普通问答与生图继续走原路径。选择已有成图时绑定 `messageId/mediaId`，不依据“上一张”猜测目标。
- 采用决定：不创建新 Worker、服务、依赖或账本；复用 `saios_dialogue_try_video`、`saios_dialogue_sync_media`、`saios_dialogue_set_active_target` 与 `DialogueMessageExtras`。路由跳转到设置/审批时，sessionStorage 只暂存提示词、参数、线程 ID 和已落盘附件路径；返回后恢复到原线程和 composer，用户须再次确认发送。临时 blob URL 不写入恢复状态，文件路径、输入长度和序列化体积均有上限。

### 实施与无界面验收（2026-11-26）

- 已实现：新聊天发送先调用现有视频识别接口；识别为视频任务时展示源图选择、时长/比例确认、服务设置/监督审批入口、待对账操作。非视频文本和图片请求回到既有聊天/生图链路，不会因“只有附件”而误触发视频。
- 已实现：生成图片卡片的“制作视频”预填 5 秒镜头推进请求并绑定来源；对话中的成片可进入下一轮修改。设置/审批跳转会保存恢复草稿；返回新壳时选择原会话、恢复文本/持久参考图和相应操作卡，但不会自动提交。恢复数据校验版本、线程、最多 4 张路径、文本/路径/消息长度及序列化上限，并过滤临时 blob URL。
- 新增 `dialogue-video-input.test.ts` 覆盖视频请求映射、空白普通附件不自动变视频、无效源图拒绝、设置页往返草稿单次消费和损坏/临时路径拒绝。
- 无界面验证：`pnpm --dir apps/studio build` 通过；`pnpm --dir apps/studio test:unit` **33 个文件 / 214 个用例通过**；`pnpm --dir apps/studio lint` 退出码 0、0 errors（仓库仍有既有 warning）；`node apps/studio/scripts/chat-first-api-acceptance.mjs` 在隔离数据与确定性视频上游下通过 **10/10**，额外 `[7b/10]` 覆盖新壳上传参考图→图生视频→同会话持久成片；`git diff --check` 通过。
- 未验收：没有操作浏览器或 Tauri 窗口，没有真实付费视频服务或安装包验证。按 `AGENTS.md`，真实窗口的导航往返、布局与输入恢复留待用户明确允许控制电脑后集中验收。
- **当前进度**：新壳的图像和视频聊天生成/修改接入已有后端并通过无界面验证；视频设置/审批回程草稿已实现并有单测，但尚未真实窗口点验。专业视频工作室与对话产物的完整交接、绘制动画、小说、漫画、音乐、角色卡仍须逐域盘点并按同一流程接入；整个创作平台不算全部完成。

## 新壳全模块接入状态盘点（2026-11-26）

本节区分“旧系统已有能力”“新壳有真实入口”和“新壳已做模块级验收”，不得把旧页面仍可打开当成设计迁移完成。

### 外部调研证据摘要

- **应该怎么做**：对话仍是用户目标入口，按任务把自然语言路由到不同工具；涉及持久副作用时展示可审阅的工具/审批状态，长任务展示步骤并能在同一上下文恢复。LangGraph 将流程拆成离散步骤、原始状态与用户中断；OpenAI Function Calling 文档将工具调用定义为由应用与模型共同完成的多步对话。
- **如何做**：用一个会话运行时维护消息/线程/运行生命周期，媒介工具只作为后端适配器。GitHub 上 `assistant-ui` 的 LocalRuntime 允许保留应用自有聊天存储并以单一 adapter 接入；其 tool call UI 可呈现运行、结果、失败及 approval。`vercel/ai` 的 `useChat` 与 tool approval 协议提供另一种方式，但需要迁移消息协议与工具执行层。
- **如何做好**：把审批与 action 参数、线程、目标作品和版本基线绑定；持久化检查点、幂等键、失败与恢复状态，避免把工具入队误当成作品已完成。云章已有统一 Rust 任务账本、审批票据、状态对账和可重开核验，因此本轮采用本地实现，不引入第二套运行时。
- 资料：[LangGraph agent workflow design](https://docs.langchain.com/oss/javascript/langgraph/thinking-in-langgraph)、[OpenAI Function Calling](https://developers.openai.com/api/docs/guides/function-calling)、[assistant-ui LocalRuntime tool approvals](https://github.com/assistant-ui/assistant-ui/blob/main/apps/docs/content/docs/runtimes/custom/local-runtime.mdx)、[Vercel AI SDK tool calling and approvals](https://github.com/vercel/ai/blob/main/content/docs/03-ai-sdk-core/15-tools-and-tool-calling.mdx)。

### GitHub 候选与复用决定

- 单独检查了 `assistant-ui/assistant-ui` 的 LocalRuntime 文档与 MIT Skill，及 `vercel/ai` 的工具调用、审批和多步调用实现。二者是可参考的聊天 runtime/协议，而不是云章现有 Rust `saiosRpc`、媒体任务账本、对话运行记录和审批票据的直接替代品。
- **决定**：本阶段不迁移聊天 SDK，不复制第二份消息存储/任务执行循环；继续复用 `LiveDialoguePage`、`saios_dialogue_stream_start`、`saios_dialogue_try_image/video`、`DialogueMessageExtras` 与既有工作室 RPC。待有明确需求且能通过最小适配验证后，再评估是否引入独立 UI runtime。

### 云章实现核对与接入矩阵

| 能力 | 后端现状 | 新壳入口现状 | 新壳模块级无界面验收 | 真实窗口 |
| --- | --- | --- | --- | --- |
| 对话、项目/作品上下文、流式、运行卡、审批/恢复 | Rust 运行账本与 stream 已有 | `LiveDialoguePage` 使用真实流式与运行 API | 对话基线与图片/视频脚本有覆盖；所有工具意图尚未在新壳路径逐域跑完 | 待用户授权集中验收 |
| 图片生成、改图、图像问答 | 生图/媒体账本和视觉流已存在 | 新壳附件、图片路由、续改入口已接 | 通过：隔离数据 + 确定性上游，详见上节 | 待授权 |
| 视频生成、设置/审批往返、续改 | 视频服务路由、审批、取消、对账已存在 | 新壳视频路由与恢复草稿已接 | 通过：隔离数据 + 确定性上游，详见上节 | 待授权 |
| 小说、漫画、音乐、角色、绘制动画的自然语言任务 | `dialogue_agent` 注册了对应工具与存储/验证路径 | 新壳普通文字消息会进入通用 stream/agent pipeline，并复用任务卡 | 通过隔离数据 + 确定性上游 HTTP API 验收；见下方 2026-11-26 记录。任务卡视觉/页面点击未验 | 待授权 |
| 作品浏览与专业工作室 | 跨媒介作品适配器、7 个工作室和作品恢复上下文已存在 | `LiveWorksPage` 读取真实作品；图像、视频、绘制动画、音乐、漫画、小说、角色卡 7 个原页面在新壳内按需挂载；切页保留原页面状态，离开前调用原导航守卫 | 前端构建/单测通过；媒介 Agent 隔离 HTTP API 在上一节通过；新壳页面 DOM、真实入口、作品恢复与跨页保存尚未窗口验收 | 待授权 |
| 灵感 | 提示词服务与本地收藏已有 | `LiveInspirationPage` 使用真实提示词 API，填入新壳对话 | 隔离数据确定性 API 验收通过：远程检索、分类、收藏、本地自建、删除与重读通过；提示词卡片到新壳对话输入框的真实界面往返尚未窗口验收 | 待授权 |
| 系统设置/模型管理 | 旧设置页保留所有服务配置 RPC | 新壳侧栏已在新壳内容区按需挂载原设置页；provider 保存后刷新对话模型选择器；手选模型在仍可用时保持当前选择 | 模型选择来源单测、构建与 Lint 通过；真实页面视觉、设置操作与模型切换尚未验 | 待授权 |
| Agent OS 的 Bot DSH 文件工具权限 | Bot 配置默认无 DSH 工具授权；后端只接受运行时注册的 `read` / `read_image` / `write` / `edit`，并在 SDK 调用前校验 workspace 路径 | Agent OS Bot 编辑器提供动态目录对应的权限勾选，并按 Bot ID 执行 | 隔离 HTTP API 验收通过：动态目录、默认关闭、精确保存、危险工具拒绝、非 SDK 路径拒绝；前端构建通过 | 待用户授权集中验收 |
| 其他专业系统页（模型路由、任务中心、知识、资源、工具集、智能体广场等） | 旧页面与数据接口仍存在 | 新壳的内部导航现按需嵌入原有页面组件，不更换 RPC/数据层；主侧栏仍保持精简 | 类型白名单单测、前端构建、全量单测与 Lint 通过；页面 DOM 与各页操作尚未窗口验收 | 待授权 |

> Agent OS DSH 权限的 SDK guard 不是 OS 沙箱；真实模型/媒体服务和安装版状态见 [动态 Bot 路由 P3 记录](DYNAMIC-AGENT-ROUTING-RESEARCH-2026-11-30.md#p3bot-的-dsh-文件工具权限2026-12-02)。

### 下一批实施顺序

专业工作室承载和设置入口已按下文落地。剩余工作是：

1. 用户明确允许控制电脑后，按一份清单集中验收对话、设置、作品浏览、7 个工作室入口、跨页上下文、保存保护和重开路径。
2. 集中验收系统设置、模型路由、任务、知识、资源、工具集、智能体广场与平台页的内部跳转、返回、数据读写和错误态。
3. 真实模型、外部媒体服务和安装版单独记录验收范围，不以 Mock 或开发服务器结果代替。

### 新壳通用 Agent 五媒介无界面验收（2026-11-26）

- 新增可复跑脚本 `apps/studio/scripts/dialogue-media-agent-acceptance.mjs`。它临时启动 `saios_server` 和本地 `fake-chat-upstream.mjs`，使用唯一系统临时目录和新建项目；图片来源由既有 `YZ_FORCE_MOCK=1` 生图 Worker 产生。脚本退出时停止两个服务、删除测试 provider 并清理隔离数据。
- 小说：`create_novel_chapter_draft` 规划与审批卡正确；审批前章节快照不变；确认后章节仅追加一次，内容可重读，运行产物 `artifact_verified` 且 `reopenable=true`。
- 漫画：先拒绝一次，运行状态按当前后端语义记为 `cancelled`，漫画快照不变；再确认 `create_comic_storyboard_draft`，分格数加一、序号连续、原分格保留，目标作品可重开。
- 音乐：`create_music_track_draft` 审批前曲目不变；确认后只在原编排后追加备注，原字段保留且可重读。
- 角色：`update_character_card_draft` 审批前角色卡不变；确认后备注追加，不覆盖已有备注。
- 绘制动画：先用 Mock Worker 生成并从经核验的图片历史取得真实 `image:<id>` 来源，再走 `create_drawing_from_image`；审批前绘制工程列表为空，确认后只生成一个工程，含笔触、记录同一来源图片，并返回 `drawing:<id>` 可重开产物。
- 每条写任务都检查 `run.plan.steps` 选择了对应白名单工具、项目与作品绑定正确、审批票据存在、审批前零写入、确认后运行状态为 `artifact_verified`，且产物归属项目匹配。
- 验收命令：`node apps/studio/scripts/dialogue-media-agent-acceptance.mjs`，结果 **通过**（5 种媒介确认链路 + 漫画拒绝零写入）。`cargo build --manifest-path apps/studio/src-tauri/Cargo.toml -j 2 --bin saios_server` 通过；`node --check` 与本脚本运行通过。构建仅报告既有 Rust unused/dead-code warnings。
- **证据边界**：这是 HTTP RPC 到真实 Rust 后端的隔离数据验收，确定性上游只替代规划模型输出，绘制动画来源图来自本地 Mock Worker。它不验证 React 页面上的任务卡渲染/点击、浏览器/Tauri 路由、真实模型质量或付费媒体服务。以上仍按约定留待用户授权后的集中窗口验收。

### 新壳内接入系统设置（2026-11-26）

- `LiveDialoguePage` 新增 `settings` 视图，从侧栏和视频配置卡可以打开设置，不再直接切换到 `HomeDashboard` 旧导航壳。设置页首次打开时懒加载，离开后仍保持挂载，以保留聊天状态和未提交的表单。
- 直接复用 `SaiosSettingsPage`：保留五类设置、provider 增删改、目录探测、连通测试、默认对话/出图服务、Ark/媒体桥/JEV 和现有 `saiosRpc`；未复制配置、未更换凭据存储。侧栏设置项具有活动态；“模型路由”继续进入独立专业路由。
- provider 新增/删除及默认模型变更后，新壳重新读取 `model_router_overview` 并更新当前会话模型选项，错误会显示“配置已保存但刷新失败”，避免把保存状态误报为失败。
- 验证：`pnpm --dir apps/studio build` 通过（Vite 输出仍有现有 500KB chunk、React directive 警告）；`pnpm --dir apps/studio test:unit` **33 个文件 / 217 项通过**；目标文件 oxlint 退出码 0（3 条 `LiveDialoguePage` 既有 set-state-in-effect 警告）；`git diff --check` 通过。动态导入已保留设置页独立 chunk（约 23.9KB）。
- **未验收**：未操作浏览器/Tauri 窗口；未通过真实控件修改模型、断言配置重启后持久化或确认会话模型切换结果；没有构建安装包。本轮后端 RPC/数据格式没有修改，所以未重复运行已有隔离媒体 API 验收。

### 专业工作室与对话上下文接入结果（2026-11-26）

- 新增 `LiveWorkspaceView`，通过 React lazy 按需挂载现有图像、视频、绘制动画、音乐、漫画、小说、角色卡七个专业页面；未复制它们的存储、RPC 或编辑器状态。作品页“继续编辑”携带原 `resumeContext` 进入新壳工作区，并可返回作品页；对话任务产物可在原对话里打开后继续编辑。
- 新壳监听现有 `saios:navigate` 事件：七个支持页面之间在同一壳内切换；离开专业页前先调用已有 `canLeaveCurrentPage()`；用户取消离开时留在原工作区。模型路由等尚未嵌入的高级页继续走兼容路由。
- 修复专业页“交给对话”时新壳丢弃上下文的问题：恢复 thread/session/work ID、projectId、workKey、prompt、skillId；项目/作品绑定当前会话，暂时没有会话时记为待绑定并在创建会话后落到现有绑定 RPC。只填入草稿，不自动发送。
- 新增 `workspace-routes.ts` 和 `dialogue-handoff.ts` 纯逻辑单测，覆盖七种工作室白名单、非工作室路由拒绝、旧会话字段别名、上下文规范化。
- 验证：`pnpm --dir apps/studio build` 通过；`pnpm --dir apps/studio test:unit` **35 个文件 / 231 项通过**；`pnpm --dir apps/studio lint` 退出码 0（保留仓库现有 lint warnings）；目标文件 oxlint 退出码 0（`LiveDialoguePage` 仍有 3 条既有 effect 状态更新 warning）；对本轮相关文件的 whitespace 检查通过。`node apps/studio/scripts/chat-first-api-acceptance.mjs` **10/10 通过**；`node apps/studio/scripts/dialogue-media-agent-acceptance.mjs` 五种媒介确认/拒绝/重开链路通过。
- **未验收**：未在浏览器/Tauri 窗口点击上述导航；未核对七个嵌入页在新容器中的实际高度、滚动、视觉、恢复工程和离开确认交互；真实模型、真实媒体服务、安装版均未验证。本轮无 Rust 源码修改。

### 新壳兼容既有系统页导航（2026-11-26）

- **用户目标与成功结果**：用户在新设计壳里使用已有入口/内容卡片进入创作相关页面、任务、知识、工具或模型路由时，不整页切换到旧 `HomeDashboard`；返回时保留当前对话/设置/作品页状态。验证标准是所有已有可挂载页面都进入一份明确的路由白名单、懒加载并可返回，未支持的 URL 才走兼容路由。
- **公开资料**：本轮关键词为 `TanStack Router layout routes shared application shell`、`React lazy page loading error boundary`。TanStack Router 官方文档指出嵌套布局由父组件和 Outlet 组合，适合保留通用应用外壳；懒加载失败需由页面级边界处理。[Route Trees](https://tanstack.com/router/latest/docs/routing/route-trees)、[Routing Concepts](https://tanstack.com/router/latest/docs/routing/routing-concepts)、[Outlets](https://tanstack.com/router/latest/docs/guide/outlets)。
- **GitHub 独立检索**：检查 `TanStack/router` 的 [code-based routing 文档](https://github.com/TanStack/router/blob/main/docs/router/routing/code-based-routing.md)、[routing concepts](https://github.com/TanStack/router/blob/main/docs/router/routing/routing-concepts.md) 与 [manual setup](https://github.com/TanStack/router/blob/main/docs/router/installation/manual.md)。源码示例确认 pathless/layout route 可以用 Outlet 在父层保留壳；不需要再安装路由或页面组件库。
- **本地实现与缺口**：新壳监听 `saios:navigate`，但只认 7 个媒介页、dialogue/works/inspire/settings；其余事件直接 `navigate('/$pageId')`，导致整个根路由被 `HomeDashboard` 替换。仓库已有 `SaiosAgentPlazaPage`、`SaiosToolMarketPage`、`SaiosToolkitPage`、`SaiosKnowledgePage`、`SaiosTaskCenterPage`、`SaiosResourcePage`、`SaiosModelRouterPage`、`SaiosRuntimePage`、`SaiosAgentOsPage`、`SaiosOperatorPage`、`SaiosOrchestratorPage`、`SaiosMcpToolsPage`、`SaiosKnowledgeGraphPage`、`SaiosTraceReplayPage` 等导出页面，均走原 RPC；`SaiosSettingsPage` 的模型路由动作和任务中心的 trace replay 是明确跨页调用方。旧 HomeDashboard 当前只将部分 pageId 列为可达路由。
- **采用决定**：用一个类型完备、React lazy 的壳内页面注册表容纳现有导出页面，作为内部导航的承载层；继续由现有 `saios:navigate` 与 `sessionStorage` 传上下文，调用统一 `canLeaveCurrentPage()` 守卫，并记录来源视图以返回。主侧栏仍保持「对话、作品、灵感、设置」，不增加导航按钮、不重新设计各专业页面、不复制数据或工作流、不新增依赖。`home` 映射到新壳的对话入口；未知 pageId 仍安全回退既有兼容路由。
- **验证计划与边界**：页面白名单单测、TypeScript/Vite 构建、lint、已有隔离媒体 API 验收；真实页面 DOM/滚动/视觉、各页面 RPC 可用性、桌面点击与打包均留待集中窗口验收。

### 新壳承载专业创作页面与作品恢复（2026-11-26）

- **外部资料**：TanStack Router 官方 `Outlet` / layout 说明建议把共享外壳作为父布局，匹配子路由渲染在 Outlet；适合保持导航和页面上下文。来源：[Outlets](https://tanstack.com/router/latest/docs/guide/outlets)、[Layout Routes](https://tanstack.com/router/latest/docs/routing/routing-concepts)。
- **GitHub 对照**：检查了 [TanStack Router code-based routing](https://github.com/TanStack/router/blob/main/docs/router/routing/code-based-routing.md) 与路径无关布局的路由树示例，父组件包裹子页面是官方支持的结构。云章目前的 `/` 新壳与 `/$pageId` 旧壳是根路由兄弟，直接导航必然卸载 `LiveDialoguePage`；立即重构整个 route tree 将影响所有已运行页面。
- **本地能力**：`SaiosImagePage`、`SaiosVideoPage`、`SaiosDrawingPage`、`SaiosMusicPage`、`SaiosComicPage`、`SaiosNovelPage`、`SaiosCharacterPage` 均有可单独挂载的导出组件；它们用 `consumePageContext` 读取作品恢复上下文并复用原存储/RPC。`SaiosDrawingPage` 与 `SaiosVideoPage` 注册 `navigation-guard`；旧 `HomeDashboard.selectPage` 导航前调用 `canLeaveCurrentPage`。图像/专业页间的 `navigateWithContext` 依赖全局 `saios:navigate` 事件。
- **决定**：先在新壳新增按需加载的专业工作区视图，复用七个原编辑页面、页面上下文格式及原导航守卫，不复制编辑器/数据层；从真实作品卡带上下文进入，明确提供返回作品/对话的入口。新壳接管已挂载专业页发出的 `saios:navigate`，在支持媒介间内部切换，离开新壳暂不支持的高级路由则回退既有 `$pageId`。每次离开专业页（包括侧栏切换、返回与跨媒介）先 `canLeaveCurrentPage()`；用户取消则继续留在编辑器。
- **边界**：新壳只负责承载和导航，专业编辑器原有状态/外观与 RPC 不在本轮重写。无界面验证检查路由决策与上下文交接；实际编辑器页面视觉、作品重开及未保存提示仍需集中窗口验收。

**截至 2026-11-26 的总体判断**：代码层已把真实对话、作品与灵感页、系统设置、7 个专业创作工作室及所有已有导出组件对应的专业系统页接入新壳；媒介 Agent 的隔离 HTTP API 验收与前端构建/单测通过。新壳实际点击路径、嵌入页视觉、跨页恢复、离开守卫、设置保存后的模型切换均未做真实窗口验收，因此不能称为整体验收完成。真实模型/媒体服务和安装版也不在本轮验证范围。

## 新壳接入系统设置与已有模型配置（2026-11-26）

### 用户目标与公开资料

- 用户要在新设计壳里找回原有模型配置，不因迁移前端而丢失 provider、默认对话模型、出图服务或系统凭据。
- Open WebUI 的官方 provider 连接指南将多 provider 管理放在 Settings → Connections，保存连接后回到会话模型选择器使用；不可达服务及模型目录异常需要有明确的验证/错误反馈。参考：[Connect Local and Cloud Models](https://docs.openwebui.com/getting-started/quick-start/connect-a-provider/)、[OpenAI-compatible provider setup](https://docs.openwebui.com/getting-started/quick-start/connect-a-provider/starting-with-openai-compatible/)。
- Tauri Stronghold 是可选的秘密存储插件，但云章已经有操作系统凭据库通道，本轮没有理由增加另一份 secret store。参考：[Tauri Stronghold](https://v2.tauri.app/plugin/stronghold/)。

### GitHub 独立检索

- 检查了 [Open WebUI provider connection docs](https://github.com/open-webui/docs/blob/main/docs/getting-started/quick-start/connect-a-provider/index.md) 和连接编辑流程：管理多端点、测试/发现模型、选择会话模型。参考它的产品流程，不复制其 Python 服务或 UI 实现。
- 检查了 [NextChat chat model selector](https://github.com/ChatGPTNextWeb/NextChat/blob/main/app/components/chat.tsx)：会话模型选择和 provider 身份绑定在当前会话配置上；其多 provider 客户端实现与云章 Rust RPC/任务数据不同，不引入第二套 SDK。

### 本地核对与决定

- `SaiosSettingsPage` 已有五类设置、模型 provider 的新增/编辑/删除、模型目录探测、连通测试、默认对话与默认出图服务、火山方舟/媒体桥/JEV、存储与安全操作；都走既有 `saiosRpc` 和系统凭据库。`HomeDashboard` 已保留原设置路由和设计纸色 CSS。
- 新壳 `Sidebar` 有系统设置按钮，但 `LiveDialoguePage.openSystemSettings` 会跳到 `/$pageId`，整个应用因此切回旧导航壳；视频配置卡也会这样跳转。根因是设置页面尚未挂到新壳的视图状态，而非后端配置丢失。
- **采用决定**：新壳增加 `settings` 视图，直接复用 `SaiosSettingsPage` 与所有 RPC/存储；不重写页面、不复制 provider 数据、不新增依赖。将设置视图延迟挂载并保持隐藏时仍驻留，确保未保存表单和当前对话在视图切换时保留。系统设置按钮和视频配置入口在新壳内切换视图；模型路由仍是独立专业页，明确通过既有路由打开。保存/更改模型 provider 后刷新新壳模型选择器。
- **验收边界**：前端构建、Lint、单元测试与必要的隔离 API 检查；不打开浏览器/Tauri、不点击控件、不打安装包，等待用户授权后纳入集中窗口验收。

## 新壳保留专业系统页导航（2026-11-26）

- **问题**：作品恢复、视频审批或设置页内部操作通过 `saios:navigate` 请求进入模型路由、任务中心、知识、资源、工具集和 Agent/平台页时，新壳原先只识别 7 个创作工作室；其他路由会切回 `$pageId` 旧根页面，用户失去新壳左右栏和当前会话上下文。
- **实现决定**：复用原 `Saios*Page` 组件，新增完整的嵌入式页面类型与 `React.lazy` 注册表；保留 `saios:navigate` 事件、原页面 RPC、页面错误边界、离开编辑器时的 `canLeaveCurrentPage()` 守卫，并记录来源视图以支持返回。`home` 返回新壳对话入口。侧栏仍保持「对话、作品、灵感、设置」，不复制页面或数据层，不加新依赖。
- **清单维护**：最终代码审查发现路由事件白名单与 `SaiosPageId` 存在重复枚举风险；运行时将直接复用现有 `VALID_SAIOS_PAGES`，只排除由新壳自身承载的 `home`、`dialogue`、`settings`，注册表仍通过 `Record<EmbeddedShellPage,...>` 编译期要求所有页面组件齐全。
- **覆盖组件**：7 个创作页（图像、视频、绘制动画、音乐、漫画、小说、角色）及 14 个已有系统页（智能体广场、工具市场、工具集、知识库、任务中心、资源管理、运行时、Agent OS、运维、编排、模型路由、MCP 工具、知识图谱、链路追踪）。设置继续由新壳的专属 `settings` 视图承载。
- **无界面验证**：`pnpm --dir apps/studio build` 通过；`pnpm --dir apps/studio test:unit` 35 个文件、257 个测试通过；`pnpm --dir apps/studio lint` 退出码 0（仓库已有 warnings）；新路由单测覆盖 21 个嵌入页及 shell-owned/未知路由排除。Vite 仍报告既有的 chunk 体积与 native config loader 警告。
- **界面验收**：没有打开浏览器/Tauri，也未进行 DOM/视觉检查。页面外观、每个旧页操作、返回路径、上下文传递及滚动布局待用户明确授权后集中验收。

## 新壳 RPC 网关错误提示（2026-11-26）

- **用户目标与成功结果**：本地 Rust 后端未启动或代理断连时，前端应给出可操作的后端连接提示，而不是把代理返回的纯文本/HTML 误报为 JSON 解析失败；业务 RPC 错误和真实 JSON 错误维持原样。
- **公开资料结论**：Vite 开发服务器的 proxy 支持通过 `configure` 访问代理事件；代理请求失败会由代理层结束 HTTP 响应，实际错误响应可能不是 JSON。来源：[Vite server.proxy 文档](https://vite.dev/config/server-options)、[http-proxy 错误事件说明](https://github.com/http-party/node-http-proxy#listening-for-proxy-events)。
- **GitHub 独立检索**：检查 Vite [`proxy.ts`](https://github.com/vitejs/vite/blob/main/packages/vite/src/node/server/middlewares/proxy.ts)：代理错误处理在响应尚未结束时写入 HTTP 502 和 `text/plain`，因此前端盲目调用 `response.json()` 会落入解析错误分支；不覆盖代理层默认错误处理，不改代理协议。
- **本地核对与决定**：`vite.config.ts` 已将 `/api/saios` 转发到本地 8796 端口；开发代理还负责注入 RPC token。`saios-api.ts` 对所有响应直接调用 `resp.json()`，非 JSON 统一变成 `RESPONSE_PARSE_ERROR`。当前进程与端口检查没有发现正在运行的前后端服务，故截图中的故障本轮不能在线复现。采用最小前端适配：非 JSON 的 502/503/504 映射为 `BACKEND_UNAVAILABLE` 与中文后端不可用提示；其他非 JSON 状态继续使用通用解析错误，不新增依赖，不改后端或既有 provider 配置。
- **实际验证与边界**：`pnpm --dir apps/studio build` 通过；`pnpm --dir apps/studio test:unit` **36 个文件 / 262 项通过**（含 Vite 纯文本 502 响应经过真实 RPC 客户端分支的测试）；`pnpm --dir apps/studio lint` 退出码 0（仓库已有 warnings）；本次两个 TS 文件单独 oxlint 通过。`git diff --check` 被现有未改动范围之外的 `src/pages/PromptLibraryPage.tsx` 两处尾随空格挡住，本轮未改该文件。当前没有启动前后端服务，也未操作浏览器/Tauri；截图中的在线故障仍需用户授权后的真实页面集中验收。

## 设置页刷新模型列表时保留当前选择（2026-11-26）

- **公开资料**：Open WebUI 文档把管理员选定模型作为“新会话的预选项”，同时支持会话内选择/切换模型；显式选择不应在配置刷新时被全局默认静默覆盖。[Selected and Pinned Models](https://docs.openwebui.com/features/workspace/models/)、[per-chat model URL parameter](https://docs.openwebui.com/features/chat-conversations/chat-features/url-params/)。
- **GitHub 独立检索**：检查 [NextChat `chat.tsx`](https://github.com/ChatGPTNextWeb/NextChat/blob/main/app/components/chat.tsx)：当前会话的 `model` 与 `providerName` 写在该 session 的 model config 中；变更连接后仍需维持有效的会话选择，只有模型不可用时才回退。
- **本地核对**：新壳右栏的“本轮回答模型”影响下一次发送，Rust 在发送时把模型 ID 写回当前 `DialogueThread.model`。但设置页刷新原先会无条件改成全局 `primaryModel`，切换会话也不会读取该会话已保存的模型，可能静默改用上一条会话的模型。
- **采用决定**：打开会话时恢复其保存模型；模型仍可用时保持该会话选择，模型已不存在时回退当前全局 `primaryModel`。设置刷新时保留当前会话的显式模型选择，未显式选择时跟随新默认。只调整前端选择来源与恢复逻辑，不更改 provider 配置、凭据、后端 RPC 或模型选择协议。
- **实际验证**：`model-selection.ts` 单测覆盖手动选择保留、默认跟随、删除后回退、空默认回退，以及切换会话时读取已存模型/模型失效回退。`pnpm --dir apps/studio build` 通过；`pnpm --dir apps/studio test:unit` **37 个文件 / 270 项通过**；全仓 `pnpm --dir apps/studio lint` 退出码 0（全仓有既有 warnings）；还未操作设置 UI，默认切换与会话模型恢复需用户授权后窗口验收。

## 根路由恢复关窗保护与主题初始化（2026-11-26）

- **用户目标与成功结果**：在切换到新设计壳后，小说页注册的未保存状态仍必须由 Tauri 窗口关闭流程统一读取和保存；既有用户主题与强调色在任意路由首次渲染时恢复。切页不能重复注册多个关窗监听器。
- **公开资料结论**：Tauri 的事件监听返回明确的 unlisten 函数；窗口关闭请求允许应用在关闭前处理未保存工作，因此该监听器应由覆盖所有路由且稳定挂载的应用根层持有，而不是依赖某个页面是否当前可见。官方资料：[Tauri Event API](https://v2.tauri.app/reference/javascript/api/namespaceevent/)、[Tauri Window API](https://v2.tauri.app/reference/javascript/api/namespacewindow/)。
- **GitHub 独立检索**：检查 `tauri-apps/tauri` 的 [`Window.onCloseRequested` API 源码与示例](https://github.com/tauri-apps/tauri/blob/dev/packages/api/src/window.ts)以及 [`TauriEvent.WINDOW_CLOSE_REQUESTED`](https://github.com/tauri-apps/tauri/blob/dev/packages/api/src/event.ts)。源码要求异步处理若要阻止关闭，必须在 handler 返回前调用 `preventDefault`；云章当前采用 Rust CloseGuard 转发自定义事件并由专用命令批准关闭，本次不改这套既有状态机。
- **本地实现核对**：`HomeDashboard` 原来负责调用 `useCloseRequested()`，并在同一挂载 effect 中读取 `saios:mode` / `saios:accent` 后调用 `applySaiosTheme()`。新路由 `/` 直接渲染 `LiveDialoguePage`，因此未经过该 effect；小说页通过 Zustand `useCloseProtection` 注册保存回调，Rust `close_guard.rs` 等待前端发出 `saios_window_approve_close`。
- **采用决定**：将现有 `useCloseRequested()` 和首启主题读取迁移到 TanStack Router 的共享根组件；从 `HomeDashboard` 与未使用的 `SaiosShell` 移除重复监听，保留 Rust CloseGuard、Zustand 注册与各页面保存逻辑。主题读取失败时保留 CSS 默认值。不增加依赖或第二套关窗流程。
- **验证范围**：构建和单测验证类型与挂载改动；不进行 Tauri 关窗点击验收，真实 dirty/save/取消/失败分支仍留待用户授权后的集中窗口验收。
- **实际验证**：`pnpm --dir apps/studio build` 通过；`pnpm --dir apps/studio test:unit` 35 个文件、257 项通过；`pnpm --dir apps/studio lint` 退出码 0，仍有既有代码警告。打包尺寸、Vite native config loader 与 React compiler directive 警告未在本次处理。Tauri 真实关窗保存流程未点击验收。

## 用户提供的 Vibe Coding 视觉参考（2026-11-26）

- **完整页面与叙事**：用户提供 Awwwards、Lapa Ninja、SiteInspire、Godly 等整站/页面参考目录。已能访问 [Lapa Ninja](https://www.lapa.ninja/)：提供按行业、色彩、版块类型筛选的案例及整页截图/录屏索引，适合比较信息顺序与页面节奏。Awwwards 本次抓取超时，未宣称已逐页审阅。
- **交互组件与实现**：已能访问 [React Bits](https://reactbits.dev/) 与 [Animate UI](https://animate-ui.com/) 官方页面。前者提供可复制/安装的 React 动效与背景源码，支持 CSS/Tailwind；后者将动画封装为面向 Radix、Base UI、React Aria 的原语，页面说明保留各基础库的无障碍能力。Codrops 本次请求返回 403；其余目录仅作为用户提供的候选来源，未逐个核实版本/许可证。
- **使用原则**：案例站用来建立页面叙事、留白、字体与视觉层级的参照；组件站只在具体交互需要时评估单个组件。引入或复制前另查 GitHub 源码、许可证、维护与云章依赖兼容性。优先忠实执行用户选定的设计源码；不因“有动效”而加装饰动画，不把灵感图库当作生产实现。
- **当前待办边界**：本记录不触发新的视觉改版或新增依赖；新壳的真实窗口样式、响应式与动效验收仍需用户授权控制电脑后执行。

## 新壳会话列表移除原型示例缩略图（2026-11-26）

- **公开资料**：assistant-ui 的多会话说明以线程 ID、标题和应用自有的线程元数据组织列表，并将标题缺失处理为标题回退；Open WebUI 的侧栏会话组件围绕真实 chat id、标题、更新时间和实际会话操作构建。参考：[assistant-ui Threads](https://github.com/assistant-ui/assistant-ui/blob/main/apps/docs/content/docs/runtimes/concepts/threads.mdx)、[Open WebUI ChatItem.svelte](https://github.com/open-webui/open-webui/blob/main/src/lib/components/layout/Sidebar/ChatItem.svelte)。
- **GitHub 核对**：分别检查 `assistant-ui/assistant-ui` 线程列表元数据说明和 `open-webui/open-webui` 的真实会话侧栏组件；没有理由用固定示例图片代表无媒体的真实聊天记录。
- **本地根因**：新壳将后端 thread 投影到原型 `Project` 时，若消息没有生成图片，就固定回退 `city-v2.jpg`；空白新会话同样使用该原型城市图。结果是用户看到与当前对话无关的演示内容。右侧说明也仍写着专业能力“逐步接入”，与现有多媒介任务/API 验收状态不符。
- **采用决定**：保留真实媒体缩略图；无真实图片时展示中性的对话图标占位。空白新对话不绑定任何示例封面。右侧说明改为描述作品目标、服务依赖、修改/写入确认及已保存成果重开方式。保留原设计布局，不改历史会话、消息内容或数据存储，也不新增依赖。
- **实际验证**：扩展侧栏静态渲染单测，覆盖纯文字会话显示无图占位、没有 `city-v2.jpg` 或 `src="undefined"`；`pnpm --dir apps/studio test:unit` **37 文件 / 267 项通过**；`pnpm --dir apps/studio build` 通过；`pnpm --dir apps/studio lint` 退出码 0，仓库仍有既有 warnings。未操作浏览器/Tauri，缩略图布局仅完成代码级验证。

## 新壳前端集中修复：模型弹窗与视频默认服务、侧栏视频缩略图、待回填生图轮询与暖纸卡片统一（2026-11-26）

### 用户目标与验收
- 对齐后端最新交付契约（`docs/MODEL-PROVIDER-BACKEND-RESEARCH-2026-11-26.md` 与 `docs/DIALOGUE-IMAGE-RESULT-HANDOFF-RESEARCH-2026-11-26.md`），修复系统设置页“添加/编辑模型服务弹窗 + 列表滚动 + 默认视频服务切换”、对话侧栏“视频/图片/纯文本真实缩略图与滚动容器约束”、对话页“只读待回填生图任务轮询与审批安全入口”，以及新壳消息附加卡片（审批/任务/计划/引用/产物）的暖纸主题适配。
- 无界面验收覆盖 TypeScript/Vite 构建、oxlint 检查与全部单元测试；真实窗口视觉、弹窗点击、滚动手感与端到端交互留待用户授权控制电脑后集中验收。

### 公开资料结论与来源
- **Radix Dialog 受控表单与内部滚动**：Radix Dialog 提供原生焦点陷阱、Esc 关闭与焦点回退；异步提交表单应采用受控 `open` 状态，在提交成功后再关闭弹窗，并使用 `max-h-[85vh] flex flex-col` + 内部 `overflow-y-auto` 保证标题与底部操作栏固定。来源：[Radix UI Dialog Accessibility](https://www.radix-ui.com/primitives/docs/overview/accessibility)。
- **HTML5 视频列表缩略图性能**：MDN 建议列表中的视频优先展示轻量静态 `poster` 图片，避免多条视频并发拉取媒体流；无静态封面时使用 `preload="metadata"` 限制只拉元数据/首帧，避免 `preload="auto"`。来源：[MDN `<video>` element](https://developer.mozilla.org/en-US/docs/Web/HTML/Element/video)。

### GitHub 独立检索与候选判断
- 检查了 `radix-ui/primitives` 中关于 Dialog 内表单提交关闭竞争的 issue 与受控弹窗实践，以及 `magicui` 的 `animated-beam` SVG 贝塞尔连线和 `OpenCut-app/OpenCut`、`xzdarcy/react-timeline-editor` 等视频时间线方案（后者供视频自动剪辑界面复刻评估）。
- **采用决定**：本次前端修复全部直接复用云章已有 `components/ui/dialog.tsx`（Radix）、`saiosRpc` 与既有审批/工作室导航机制，不新增第三方依赖、不另建任务账本或绕过审批。

### 实施摘要
- **系统设置页 (`SaiosSettingsPage.tsx` + `settings-redesign.css`)**：补齐 `ModelProvidersPayload.videoId`、「默认视频」标签与「设为视频用」动作（调用 `set_video_provider`）；将「添加/编辑模型服务」迁入受控 Radix Dialog 弹窗（提交中锁关闭、失败保留输入和错误提示）；为模型服务列表增加独立滚动容器 `.saios-settings-provider-list`。
- **对话侧栏缩略图与壳层滚动 (`thread-preview.ts` + `Sidebar.tsx` + `LiveDialoguePage.tsx`)**：依据 `DialogueMessage.media[].kind/status/filePath/fileMissing/sourceImagePath` 派生真实封面——已完成图片显示图缩略图，已完成视频优先显示源图静态 poster + 视频角标（无源图时渲染轻量 `preload="metadata"` `<video>` + 角标），进行中媒体带 shimmer，纯文本或缺失文件统一展示中性对话图标占位且带 `onError` 回退；修正侧栏外层容器 `md:flex md:h-full` 与主内容区 `min-h-0 overflow-hidden`。
- **待回填生图任务轮询与卡片统一 (`pending-image-jobs.ts` + `PendingImageJobsBanner.tsx` + `LiveDialoguePage.tsx` + `source-design.css`)**：在对话可见且绑定项目时调用 `saios_dialogue_pending_image_jobs` 并在存在进行中任务时每 3 秒轮询，就绪后提供「填入回填指令（需审批）」与「去工作室查看」入口，不直接写作品；补齐 `busyTicketId`、`onPickProject`、`onRetryMedia`、`onRetryVideoDownload`；在 `.yuncai-live-dialogue` 作用域内将计划/引用/审批/产物/任务卡统一为暖纸色高对比样式，不改动旧暗色壳。

## 新壳嵌入式 21 个工作室/系统页暖纸主题统一（2026-11-26）

- **现象与根因**：用户截图指出进入「AI 视频工作室」后外框为暖纸色、内部 `.saios-panel` / `.saios-subcard` / 按钮 / 下拉框仍是深蓝紫霓虹暗色，且出现白字标题落于宣纸底不可见、深墨字落于深蓝卡不可读、顶栏双标题重复与边缘缺内边距等问题。根因是 `LiveWorkspaceView` 挂载的 21 个原有页面均复用 `saios.css` 深色类且未建立 `.yuncai-live-workspace` 暖纸 token 映射层；同时 `html[data-saios-mode="深空高对比"] .saios-panel` 优先级高于普通双类覆盖，且组件内部分硬编码深色内联样式在浏览器序列化为 `rgb(...)`。
- **外部参考与采用决定**：参照 CSS 语义分层与容器级 token 重映射（`color-scheme: light` + 容器级 semantic variables，低耦合覆盖历史暗色组件）及 Tailwind v4 CSS-first token scoping 实践，不新增依赖、不重写 21 个页面逻辑：
  1. 新增 `apps/studio/src/redesign/workspace-paper-theme.css`，由 `LiveWorkspaceView.tsx` 引入并严格限定在 `.yuncai-live-workspace` 作用域内，统一重映射全部 `.saios-*` 组件、小说编辑器 `.saios-novel-*`、工坊 `.yk-workshop` 与 `html[data-saios-mode]` 高对比优先级；同步为 `settings-redesign.css` 补齐同级优先级防护。
  2. `LiveWorkspaceView.tsx` 将顶栏收敛为轻盈面包屑条（消除重复 `h1`），内容区补齐与作品/灵感页一致的留白与 `max-w-[1440px]` 居中容器。
  3. 在 `saios.css` 补充语义表面变量（`--saios-surface-inset/media/warn/info/success/danger`、`--saios-modal-backdrop`），将 `SaiosVideoPage.tsx` 全部硬编码深色内联样式切换为语义变量；同时在 `workspace-paper-theme.css` 与 `source-design.css` 补齐浏览器标准化 `rgb(...)` 内联深色文字/底色兜底规则，确保其余 20 个嵌入式页面在暖纸主题下同样清晰统一。

## 视频与小说工作室界面精简（渐进披露，“功能在精不在多”，2026-11-26）

- **用户诉求**：视频与小说工作室首屏按钮、输入框与配置项过多，需要精简默认界面，保留核心主流程，次要与专业能力按需展开，不破坏既有后端功能、持久化与关窗保护。
- **公开资料结论**：Nielsen Norman Group 关于 Progressive Disclosure 的指南指出，将高频核心操作放在第一层、将低频专业选项收进次级抽屉/菜单可显著降低认知负担与误操作，且不牺牲高级用户能力；当代极简写作器（如 iA Writer / Linear 视图层级）同样将焦点集中在正文与单一主操作上。来源：[NN/g Progressive Disclosure](https://www.nngroup.com/articles/progressive-disclosure/)。
- **实施与复用决定（零新增依赖、零后端改动）**：
  1. **AI 视频工作室（`SaiosVideoPage.tsx`）**：顶栏仅保留工程选择、标题、状态与「保存」主按钮，将新建空工程/载入示例/返回对话/交给对话优化/刷新/删除收进「更多 ▾」菜单；创意区默认仅展示单行创意输入与「AI 拆解分镜」，多行脚本文本框与同步按钮收进「文本脚本 ▾」；每个分镜卡默认仅显示缩略图+生图/选图、镜头名与画面描述，将运镜/时长/角色/旁白字幕/调序/SCNet 与 Muse I2V 按钮收进单镜「参数 ▾」抽屉（I2V 运行中仍保留即时「停止 I2V」按钮）；全局角色锚点改为原生 `<details>` 折叠；本地视频库默认折叠；右栏导出区默认仅露画幅、字幕烧录、背景配乐与「合成成片 MP4」，将转场、帧率、画面适配与逐镜质检清单收进「高级参数与清单 ▾」。
  2. **小说创作工作室（`novel-ui-store.ts` + `SaiosNovelPage.tsx`）**：默认 `depthMode` 从 `"standard"` 调整为 `"light"`（轻量写作模式，顶部「更多 ▾ → 创作深度」可随时切回标准/专业）；顶栏隐藏单一项 Tab 条并将「智能拆书 / 转漫剧剧本 / 删除当前书籍」收进「更多 ▾」菜单；轻量模式下左栏隐藏四态筛选条、中栏仅保留标题+正文+「专注」切换、底栏移除重复的「保存章节」按钮；右栏默认仅保留创作指令框与「智能续写 / 去 AI 味」（划词时动态出现「局部改写选中段落」），将多分支续写、提取新设定、三步闭环与跨模块联动统一收进「更多创作与联动工具 ▾」；同时清理提示条与面板中残留的暗色硬编码文字颜色。
  3. **自动剪辑工作台方案绑定**：依据用户补充要求（「要绑定到云章」），将《自动剪辑工作台：详细功能需求草案》对齐到云章现有 Rust/FFmpeg/Works/Harness/JEV 架构，独立沉淀为 [AUTOCUT-WORKBENCH-YUNCAI-PLAN-2026-11-26.md](file:///d:/software/code/ideas/yuncai/docs/AUTOCUT-WORKBENCH-YUNCAI-PLAN-2026-11-26.md)，待用户确认后进入 P0 编码。
