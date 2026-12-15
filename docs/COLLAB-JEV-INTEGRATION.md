# 多智能体协作 UI 移植 × Jev 决策层接入

> 2026-11-11。本文记录这一轮改动的来源、取舍与接线位置。
> 相关文档：[TOOLS-MULTIAGENT](TOOLS-MULTIAGENT.md)（流水线/修复轮/工具白名单）、
> [HARNESS-INTEGRATION](HARNESS-INTEGRATION.md)（引擎内置与下单契约）、
> [CANVAS-REFERENCE](CANVAS-REFERENCE.md)（既有参考项目调研范式）。

## 一、来源与许可

| 来源 | 地址 | 取什么 | 许可 |
| --- | --- | --- | --- |
| Codeg 源码 | `explame/codeg`（`https://github.com/spacering-net/codeg`） | 外观层（oklch 主题预设 / 明暗 / 磨砂 / 动效）、多智能体协作 UI（Agent 胶囊、委派行、状态徽章、活动执行时间线、`@` 提及、协作设置） | Apache-2.0 |
| Codeg 指南 | `https://docs.codeg.app/zh/guide/`、`https://docs.codeg.app/zh/guide/multi-agent` | 委派理念与协作模式的**文字与交互语义** | 文档（引用，非代码复制） |
| Jev AI Model | `https://jevaimodel.dev/zh/docs`、`https://api.typesafe.ai/v1/systemone` | System-One 决策 API 契约（state + typed questions） | 外部服务，按官方协议对接 |

Codeg 是 Next.js 16 + Tauri 2 + SeaORM；云章是 Vite 8 + Tauri 2 + `yz-kernel`。
**只搬外观层与 UI 组件形态，不搬它的路由 / i18n / 数据库 / ACP / MCP 伴生进程**——
那些依赖 Codeg 自己的运行时，硬搬会带来整套不匹配的骨架。

## 二、Codeg 多智能体协作：值得抄的机制（不是抄代码）

文档里对云章有用的几条，都是「怎么用」而非「怎么实现」：

- **冷启动子智能体**：子智能体看不到主导智能体的对话，只看得到交给它的任务文本。
  所以委派提示词必须自成一体的、指向真实文件、说清要拿回什么。
  云章的流水线节点（`plan → impl → review`，各自独立工作区 + 交接产物 `pipeline/<node>.md`）
  已经是同一套约束，正好对得上。
- **交接不阻塞**：委派立刻返回任务句柄，主导智能体可以连发多次、并行扇出。
- **协作模式**：扇出（独立切片并行）/ 接力（上一阶段输出原文进下一份任务）/
  第二意见（一个建、另一个审）/ 评审团（多视角，必须要求汇总）/ 专才 /
  切分大范围（每个工作智能体自己的 worktree）/ 子团队（提高最大委托深度）/ 会话交接。
- **`@` 提及 = 明确的委派指令**：选择面板分智能体 / 助手 / 文件 / 会话 / 提交五个标签页；
  每个智能体一次提及、各得一个子智能体。这是最可靠的触发方式。
- **委派流程全程可见**：执行过程时间线上的任务行、子智能体胶囊、状态徽章
  （运行中 / 待批准 / 完成 / 失败）、可层叠的只读会话抽屉。
- **服务状态可见**：状态栏显示 `codeg-mcp` 伴生进程（运行中 / 未运行 / 未启用工具 /
  伴生程序缺失 / 未知），并显示会话数、委派数、深度上限。
- **不要把委派当默认**：细小改动、界定含糊、需要来回沟通、对同一批文件并行编辑，都不该委派。

云章已有的对应物：harness 流水线（依赖推进、失败自动修复轮、阶段顺序门、工具白名单、
节点耗时/卡住提示、worktree 隔离）。协作页把这些**真实数据**用 Codeg 的视觉语言重新呈现，
不新造一套假的「智能体团队」状态。

## 三、外观层（全量换肤）

用户选择「全量换肤」：连侧栏与所有既有页面一起换成 Codeg 的中性/暗色风，云章只保留 logo。

落点：

- `apps/studio/src/index.css`：重写成 Codeg 的 `@custom-variant dark` + `oklch` 主题预设
  （neutral / zinc，各含 light/dark）+ 磨砂表面（`.ws-surface` / `.ws-msg`）+ 微动效
  （shimmer / pulse / fade-in 的 `@keyframes`，不引外部 CSS 包）。
- **保留既有业务变量名**（`--color-page / surface / canvas / ink / hairline / fg /
  fg-muted / brand / brand-soft / brand-hover / status-doing / status-review / status-done /
  nav-fg / nav-muted`）：现有页面全靠这些类，删变量名会全站崩；只让它们的值随明暗变化。
- `appearance-provider` / `theme-toggle`：主题预设（含一个保留云章原桃红配色的预设）、
  light / dark / system、localStorage 持久化、`<html class="dark" data-theme="…">`。
- 接入：`main.tsx` 包 `AppearanceProvider`，`TopBar` 放 `ThemeToggle`。

## 四、Jev：为什么接、接在哪、怎么不骗人

Jev 是「面向软件的 System One 模型」：不生成文本，只把一份 `state` 和一组
typed questions（`noul` 是非 / `choice` 多选一 / `score` 分级打分）变成结构化答案
（带概率与 confidence）。一次请求并行问多个问题，70–500ms，概率经 RLCD 校准，
只收输入 token 费用。适合高频轻量判断：路由、放行/审批、完成度、验收预判、工具风险。

**它替代不了慢模型**：不生成代码、不做开放式推理。正确用法是「复杂生成交给大模型，
高频简单判断交给 Jev」的分层架构。

API 契约（官方 `https://jevaimodel.dev/zh/docs`）：

```
POST https://api.typesafe.ai/v1/systemone      # 可覆盖：https://jevaimodel.dev/v1/systemone
Authorization: Bearer <KEY>
Content-Type: application/json

{ "model": "jev-latest",
  "state": <string | object | array>,
  "questions": { "<id>": { "type": "noul|choice|score",
                            "instructions": "...", "criteria": ... } } }
→ { "model": "jev-1.13.0",
    "answers": { "<id>": {"type":"noul","noul":0.95}
                        | {"type":"choice","choice":"x","probabilities":{...},"confidence":0.81}
                        | {"type":"score","score":1.05,"legend":{...},"probabilities":{...},"confidence":0.92} },
    "usage": {"input_tokens":..,"output_tokens":..}, "elapsed": <ms> }
```

错误：401 未授权 / 422 校验失败 / 429 限流 / 529 过载；429、529 用指数退避重试。

### 接入位置（引擎内决策层）

每条 run 是 `harness-rs run` 子进程，`engine/harness/src/main.rs::run_rounds()` 的
`for n in first_round..=max_rounds` 里，`rt.request_until_event("session/prompt", …)`
这一句才真正烧慢模型额度。Jev 门插在它**之前**：

1. `jev::pre_round_decision(...)`：一次请求并行问
   `task_class`（choice：任务类型 → 挑模型档/角色）、
   `needs_full_llm`（noul：这轮是否真需要慢模型）、
   `risk`（score：0–2，提示审批）。
2. 验收跑完（`accept::run_staged` 之后）再 `jev::completion_check(...)`，
   给一个快速完成度信号。**验收仍由 harness 亲自跑**，Jev 不替它下结论。
3. 每次判断写一条 `jev/decision` 事件到 `events.jsonl`，payload 带
   `source`（`jev` / `fallback`）、`reason`、`decisions`、`elapsed_ms`、`model`；
   本轮另写 `rounds/round_N/jev.json` 供审计。协作页把它渲染成「Jev 决策 / 回退」状态灯。

### 不骗人的三条硬规则

- **没有 key 就确定性回退**：`JEV_API_KEY` / `TYPESAFE_API_KEY` 都没配、超时、
  429/529 用尽、解析失败 → `source: "fallback"`，保守决策（`needs_full_llm=true`、
  risk 取中、task_class=unknown），带 `reason`。绝不冒充真实 Jev 判断。
- **不阻断任务**：Jev 不可用不该让 harness 下单失败。回退只是少了快判，慢模型照跑。
- **key 不落盘、不进日志/事件/账本**：环境变量注入（`JEV_API_KEY`），
  宿主在启动引擎前 `set_var` 一次；run 子进程由 `Command::spawn` 继承环境变量，
  无需改 `spawn_run`。设置页里的 key 由用户稍后填写，走凭据管理器
  （与 `YunZhang/Model/<id>` 同一套机制）。

### 加速的诚实口径

默认 Jev 只做「快速门 + 审计事件 + 建议」，**不改变现有 verdict/outcome 逻辑**
（保住 111 项后端单测）。真正的「跳过慢模型」需要 `JEV_FAST_PATH=1` 且
needs_full_llm=false、confidence≥0.9、第 1 轮、且该轮验收本来就该跳过——默认关闭，
跳过也写清事件与原因。在此之前，Jev 的价值是：
把「要不要跑这一轮 / 用哪档模型 / 要不要人工看一眼」的判断从数秒级降到数百毫秒，
并把判断依据留进账本，让后续做模型分层时有真实数据。

## 五、协作页

新增 `CollabPage`（导航 id `collab`，标签「协作」）：

- 读 `listPipelines()` 的**真实**流水线，渲染成「主导 → 子智能体」的委派卡片
  （AgentCapsule / DelegationRow / ActivityTimeline / StatusBadge）。
- 没有数据时诚实空态 + 内置示例 spec（plan→impl→review 三节点带 `depends_on`）。
- 模式模板：扇出 / 接力 / 第二意见 / 评审团 / 专才 → 填进可编辑 JSON →
  调 `startPipeline(spec, {})` 真启动，成功/失败都如实提示。
- `@` 提及委派输入框（体现「@ = 明确委派指令」，目前是交互示意，见第八节）、**协作设置只读参考面板**
  （2026-11-13 诚实化，t4）：云章没有接入 codeg-mcp 一类协作伴生服务，也没有可写的委托设置通道，
  所以「启用委托」开关与「最大委托深度」+/- 控件**一律 disabled**（opacity + cursor-not-allowed +
  title/aria-label 提示「未连接协作服务：只读，不可调整」），不再是可交互的「示意面板」；
  面板带 Lock「只读」胶囊、「协作服务 · 未连接」徽章与信息框，明确数值仅为 Codeg 默认参考
  （关 / 深度 1，范围 1–8）**未生效**、不写入任何后端，并指明云章真实委派走上方「协作模式模板」
  的 harness 流水线（节点按 depends_on 推进，没有独立的委托深度上限设置）。
  将来真接了协作服务，再恢复可交互并接真实持久化。
- 5 秒刷新，卸载清定时器；节点有 `dir` 时可回链到任务页单条 run。

## 六、分工与验收

| 组件 | 范围 | 验证 |
| --- | --- | --- |
| 外观层 | `index.css` + `components/appearance/*` + `lib/appearance.ts` | `tsc --noEmit` |
| 协作页 | `components/collab/*` + `pages/CollabPage.tsx` | `tsc --noEmit` |
| Jev 决策层 | `engine/harness/src/jev.rs` + `main.rs` + `lib.rs` | `cargo test -p harness-rs --lib jev::tests` |
| 接线 / 文档 / 密钥注入 | `App.tsx` / `Sidebar` / `BottomNav` / `mock.ts` / `TopBar` / `main.tsx` / `src-tauri/src/jev.rs` / `docs/` | `tsc --noEmit` + `cargo check` |

前端单文件 ≤400 行（项目现行规矩）。Node 20+（`C:\Program Files\nodejs`）才跑得动 Vite 8 / TS 7。
`npm run build` 的完整打包在本机受限模式跑不通（见第七节），要在普通终端复核。

## 七、实测记录（2026-11-11）

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| Rust 两个 crate 一起编译 | `cargo check -p yuncai-studio -p harness-rs` | **exit 0**（仅 `yz-kernel` 一条既有 `unused_mut` 警告，与本轮无关） |
| 前端全量类型检查 | `tsc -p tsconfig.app.json --noEmit` | **exit 0**（含协作页、外观层、Jev 设置与状态灯全部接线） |
| 前端 node 侧配置类型 | `tsc -p tsconfig.node.json --noEmit` | **exit 0** |
| Jev 决策层单测 | `cargo test -p harness-rs --lib jev::tests` | **19 passed; 0 failed**（全离线，不联网） |
| 后端全量单测 | `cargo test -p harness-rs --lib` | **140 passed; 0 failed**（2026-11-12 复跑，原 `taskkill` 沙箱失败项已随权限放宽转绿） |

那 1 条失败（`server::tests::a_cancelled_run_is_marked_cancelled_by_the_pump`）
当时是沙箱里 `taskkill /T /F` 返回 `Access denied`；2026-11-12 在非沙箱下复跑已 **140/140 全绿**，
不是代码回归。

`npm run build` 当时在受限 shell 里**跑不完**，两处都是沙箱限制而非代码问题：
1. `tsc -b` → `TS5033` 无法写 `node_modules/.tmp/*.tsbuildinfo`（该目录对 shell 只读）；
2. `vite build` → `spawn EPERM`，出自 Vite 8 的
   `windowsSafeRealPathSync` 要 `exec("net use")` 探测网络盘，受限模式禁止 spawn。

2026-11-12 在普通的 full-access 会话里 `npm run build` 与 `npm run verify` 都已复跑通过，
上面两条限制只在受限 shell 中成立，不要当成当前状态。

所以当时的结论是「类型与后端测试全绿，打包需在普通终端复核」；2026-11-12 复核完成：
`npm run build`（tsc -b + vite build）与 `npm run verify`（54 + 29 项）在普通终端均 exit 0。

### Jev 事件读取在两种运行时的差异（别踩）

`GET /api/events` 在 CLI 里是 **SSE 长连接**（`server.rs::stream_events`，永不关闭），
不是返回 `{lines, offset}` 的 JSON。桌面版走 Tauri 的 `engine_events_since` 增量读
（新增映射：`engine-api.service.ts` 的 `case "/api/events"`）。
协作页的 Jev 状态灯因此只在桌面版读事件；浏览器预览下如实显示「预览读不到事件流」，
不伪造「Jev 已启用」。

## 八、还没做的（诚实清单）

- 没有把 Codeg 的 `codeg-mcp` 伴生进程 / ACP 委派工具搬进来：云章的委派走
  harness 流水线（子进程 + 磁盘交接产物），不是 ACP。协作页里的 `@` 提及目前是
  交互示意，不真的启动跨智能体会话。
- 协作设置面板已于 2026-11-13（t4）改为**只读禁用**（见第五节）：未连接协作服务时
  不再假装可交互；「能点但不生效」的 useState 示意已移除。恢复可交互的条件是
  真接入协作服务并有可写的持久化通道。
- 没有实现「Jev 跳过慢模型」的 fast-path（默认关闭，留作后续按真实账本数据评估）。
- Jev key 由用户稍后填；未填期间所有决策都是 `fallback`，界面如实标注。

### 遗留的临时文件（已清理）

验证过程中在 `apps/studio` 留下过六个**未被任何配置引用**的孤儿文件
（当时那个会话的 shell 被 ACL 拦住删不掉）：

```
apps/studio/tsconfig.appearance-check.json
apps/studio/vite.appearance-check.config.mts
apps/studio/vite.build-verify.config.mjs
apps/studio/.appearance-css-check.html
apps/studio/scripts/appearance-css-compile-check.mjs
apps/studio/src/appearance-css-check.entry.ts
```

2026-11-11 18:2x：六个文件已逐一核对（`tsconfig.json` references / `package.json` scripts /
源码 import 均无引用）并全部删除；删除后 `npm run build` 与 `npm run verify` 复跑通过。
