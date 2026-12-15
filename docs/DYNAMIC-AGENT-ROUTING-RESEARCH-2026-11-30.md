# 云章动态 Bot 团队与路由调研（2026-11-30）

## 用户目标与可验证结果

用户希望云章支持 Grok Bot 式的长期专职助手，并提出前端动态路由的类比：Bot 数量和分工不应由源码里固定几项决定。首阶段成功结果：用户创建的 Bot 配置可持久化；同一聊天页面按 Bot ID 打开各自会话；对话可手动指定 Bot，也可按 Bot 自己声明的专长动态匹配；实际执行复用现有模型、Skill、审批与对话运行记录。

## 外部调研证据摘要

实际关键词：`Grok Bot persistent specialist bots primary bot coordination`、`React Router dynamic route segment params`、`agent orchestration agent as tools handoffs`、`LangGraph conditional dynamic routing`。

- Grok Bot 把 Bot 定义为可长期复用的同事：专职角色、独立对话、会积累的工作上下文；primary Bot 可以协调专职 Bot。其指南建议一个 Bot 做一类持续工作，Bot 之间交接要有明确责任人。[Create and manage Bots](https://docs.x.ai/grok-bot/bots)、[How Grok Bot works](https://docs.x.ai/grok-bot/how-grok-bot-works)、[Message and collaborate](https://docs.x.ai/grok-bot/chat-and-collaboration)
- 前端动态路由只解决“用一个页面模板打开不同 ID”：例如 `/bots/:botId`，参数交给同一页面读取对应配置。它不会自行创建新能力或决定任务交给谁。[React Router dynamic segments](https://reactrouter.com/start/data/routing)
- 编排层应把路由与页面分开：OpenAI Agents 文档区分 handoff（控制权交给专职 Agent）与 agent-as-tool（主控保留最终答复）；建议只在指令、工具或策略确实不同的节点拆分专职 Agent。[Orchestration and handoffs](https://developers.openai.com/api/docs/guides/agents/orchestration)、[Building agents](https://developers.openai.com/tracks/building-agents)
- LangGraph 把动态路由表达为 state 驱动的 conditional edges / `Command`，可用确定性策略或模型路由；固定工作流不必为了“多 Agent”而拆节点。[LangGraph graph API](https://langchain-ai.github.io/langgraph/how-tos/multi-agent-network/)
- 因此这里的“动态”分成四个可以逐步扩展的层次：动态 Bot 配置、动态 Bot 页面路由、按能力动态选 Bot、之后再做有界交接/并行。它不等于运行时无限生成代码或自动获得新工具。

## GitHub 检索与复用决定

检索词：`multi-agent supervisor`, `agents as tools`, `agent registry`, `dynamic routing`。查看了以下候选：

| 候选 | 看到的实现/限制 | 云章决定 |
| --- | --- | --- |
| [OpenAI Agents JS](https://github.com/openai/openai-agents-js) | TypeScript，多 Agent、tools、handoffs、guardrails；MIT；与云章 Rust DSH/对话 runtime 并行，会把模型循环、持久状态和工具执行另起一套 | 仅参考窄专家与主控边界，不引入依赖 |
| [LangGraph JS](https://github.com/langchain-ai/langgraphjs) | TypeScript 状态图，支持 conditional routing、checkpoint、人审；MIT；需要引入第二套编排/状态持久化 | 仅参考 state 驱动路由，不引入依赖 |
| [LangGraph Supervisor Python](https://github.com/langchain-ai/langgraph-supervisor-py) | 代码展示中心 Supervisor + 专家 Agent，但仓库于 2026-09-20 归档；README 明确大多数新场景建议直接用工具式 supervisor | 不采用此旧包 |
| [LobeHub](https://github.com/lobehub/lobehub) | 有 Agent、团队任务、并行、记忆和市场等完整产品参考；当前仓库采用 LobeHub Community License，不复制实现 | 仅作产品面参考，不移植源码 |

未引入新库：云章已拥有 Rust Harness、DSH/provider 路由、Skill、对话流式运行、对话任务/审批与项目绑定；新增 SDK 将带来第二套 run/session 账本和权限模型。

## 云章现状与真实缺口

- 当前应用用 TanStack Router：`apps/studio/src/app-router.tsx` 已有通用 `/$pageId` 动态页段；工作区组件仍用 `PAGE_LABELS`/`PAGES` 枚举受支持页面。路由参数负责页面身份，页面注册仍需明确允许的类型。
- `SaiosAgentOsPage` 展示的 Agent 列表目前由 `saios_store::agent_os_overview` 内四个固定定义生成，状态和部分次数是概览指标，不是可编辑的 Bot 配置。
- `AgentOsStore` 已位于每用户数据目录 `agent-os.json`，提供监督级别、暂停、审批与工具审计；适合扩充可持久化 Bot Profile。不能把 Profile 列表当成另一份任务账本。
- `DialogueThread` 存在 `dialogues.json`，支持线程级模型、Skill、项目/作品绑定；新增可选 `agentId` 就能让每个 Bot 复用一条持久对话，不需要新建聊天存储。
- 对话执行通过 `dialogue_agent` 和既有 `DialogueRun` 账本；高级能力还受当前路由、MCP、Harness 策略约束。Bot Profile 不能据此宣称有独立沙箱或独立密钥。

## 决策与实施边界

**P0：先实现可控的动态 Bot 目录 + 动态聊天路由。** Bot Profile 存在既有 `agent-os.json`，聊天继续写入 `dialogues.json` / `DialogueRun`；`/bots/$botId` 使用同一聊天组件和数据驱动配置。每个 Profile 可定义名称、职责、系统指令、专长关键词、默认模型和可选 Skill。聊天既可明确打开某个 Bot，也可进入“自动匹配”会话；自动匹配仅在用户配置的专长关键词里做确定性打分，平分按稳定 ID 决胜，无命中回到通用助手；实际 Bot ID 随每条 assistant 消息保存，并在对话中标注。首阶段一次只由一个 Bot 回答，避免把有界角色路由包装成并行多智能体。

**安全与能力边界：**所有 Bot 共享现有 DSH 工具、媒体入口、模型密钥和全局审批机制；首阶段 Profile 不授予新工具权限，不绕过现有审批，也不承诺跨会话自动学习或无人值守 routine。Bot 角色指令进入普通问答和 LLM 规划上下文，但不会扩展工具白名单或绕过审批；本地固定规则/脚本管线，以及视频和生图的专用直达入口，仍按原工作流处理，目前不按 Bot 指令重新路由。专属工具权限/记忆审批/异步协作留在 P1，接入现有 MCP broker、对话记忆与 Harness run，而不是旁建账本。

**实现验收：**创建/编辑/停用 Profile 后重启仍可读取；直达 `/bots/{id}` 可恢复同一 Bot 的历史对话；自动匹配命中在本轮可解释，未命中回退通用助手；删除/停用 Profile 后历史对话仍保留且执行行为明确；模型/Skill 不可用时有报错，不静默切换。构建和静态检查执行后记录；按仓库门槛，真实窗口验收留待用户明确授权“可以控制电脑”。

## P1 后端扩展调研（2026-12-01）

### 用户目标与成功结果

让已配置 Bot 真正参与对话、生图和视频直达入口；支持用户在同一对话中通过 `@Bot名称` 明确把本轮交给另一角色；可见地记录本轮执行 Bot 与交接来源。Bot 可用工作流由后端强制校验，不能靠角色提示词授权。继续复用现有 `dialogues.json`、`DialogueRun`、媒体幂等账本、作品绑定、审批与恢复路径，不新增任务或会话账本，不改前端。

### 外部资料结论

- 检索词：`Grok Bot handoff/team bots`、`agent handoff tool routing`、`multi-agent handoff state/payload`、`agent tool guardrails approvals`。
- Grok Bot 文档将 Bot-to-Bot handoff 描述为可见的异步消息；建议每阶段指定单一 owner，避免并行转交造成重复劳动与消息噪声：[Message and collaborate](https://docs.grok.com/grok-bot/chat-and-collaboration)。
- OpenAI Agents 文档区分 handoff（专家接手当前分支）与 agents-as-tools（主 Agent 保留最终回复权），并建议只有职责、工具或策略真正不同时再拆分专家：[Orchestration and handoffs](https://developers.openai.com/api/docs/guides/agents/orchestration)。安全检查应放在产生副作用的工具调用边界，Agent 提示词和顶层 guardrail 不覆盖所有后续动作：[Guardrails and human review](https://developers.openai.com/api/docs/guides/agents/guardrails-approvals)。
- 多模态工作流继续把职责 Bot 和实际媒体提供方分开：Bot 角色可影响请求解释与构图/运镜提示；图像、视频模型、参数、任务状态及成品仍由现有媒体 provider 管理，不能把文本模型当作媒体生成器。

### GitHub 实现对照

- 检查了 [openai/openai-agents-js](https://github.com/openai/openai-agents-js)：TypeScript handoff 示例支持显式目标和历史过滤；仓库为 MIT，当前发布的 agents 包为 0.22.0，但 SDK 还带入自己的 runner/session/tool lifecycle。
- 检查了 [langchain-ai/langgraphjs](https://github.com/langchain-ai/langgraphjs)：MIT，多 Agent handoff 通过图节点、目标节点与 payload 管理转交；适用于有明确图状态的工作流，但会新增状态图和执行模型。
- 决策：不加依赖。现有 Tauri/Rust 已有 Bot Profile、同一线程存储、运行账本、媒体幂等与审批恢复；本次只实现单轮显式转交及工作流 allowlist，避免复制 run/session 状态。Bot 不获取新 DSH/MCP/OS 工具权限；工具级能力隔离仍需未来接入统一 broker 并在每个副作用入口执行。

### 本地实现边界与验收

- 已有 `AgentBotProfile`、`agent_id=auto` 关键词路由、回复 `botId`、`dialogues.json`，普通文本回复会使用 Bot 指令/默认模型/Skill。缺口是 `dialogue_media`、`dialogue_video` 直达提交入口未读取 Bot，且没有可审计的本轮交接来源。
- 新增/默认兼容的工作流 allowlist：`text`、`image`、`video`；文本发送、图片提交、视频提交都在服务端检查。旧配置缺少字段时保持原有能力，用户可通过后端配置接口收窄。
- `@Bot名称` 仅改变本轮目标 Bot；记录 `botId` 与 `handoffFromBotId`，同一线程和账本继续使用。一次消息只接受一个明确目标，不自动并行；没有 Bot 命中时自动会话回退通用助手。
- 媒体任务仍使用当前图片/视频 provider 与其模型/参数。角色指导作为受限的媒体 prompt 上下文，不声明工具权限已隔离。验收包含旧 JSON 兼容、禁用能力被拒绝、handoff 归属可追溯、图片/视频继续走原幂等与作品恢复路径；不做真实窗口操作，等待用户明确授权。

### 本轮实现状态（2026-12-01）

- 已在 `AgentBotProfile` 增加 `allowedWorkflows`，并提供 `saios_agent_bot_set_workflows` 后端命令；旧配置缺省字段按原有全能力处理。当前强制校验范围是 `text`、`image`、`video`。
- 新增 `allowedDialogueTools` 精确工具名覆盖，并提供 `saios_agent_bot_set_dialogue_tools` 与 `saios_agent_dialogue_tool_registry`；未设置时继承当前应用对话工具集，显式空数组表示无对话工具。规划清单、只读执行、写审批创建及审批后执行都会校验。
- 对话、生图、视频入口都支持显式 `@Bot名称` 单 Bot 转交；目标 Bot 必须启用且允许对应工作流。自动会话的关键词候选也会过滤不允许该工作流的 Bot。单轮只允许一个目标，不自动并行。
- 对话中的临时 `@Bot` 使用目标 Bot 的模型与 Skill，但不覆盖线程默认模型/Skill；下一轮恢复线程绑定角色时沿用原线程模型。
- 文本回复、图像/视频生成消息记录 `botId`；明确转交时记录 `handoffFromBotId`。图像和视频 provider 收到附带截断后的 Bot 职责/指令提示，但模型与任务仍由现有 provider、对话账本和媒体幂等账本管理。
- 对话工具白名单只约束此 Rust 对话 runtime 的注册工具，不覆盖独立 DSH/MCP 子进程、任意文件/命令访问或其他 Tauri 命令，不能作为 OS 安全隔离承诺。`engine/harness/src/dsh.rs` 明确指出 DSH 目前仅能轮末判负，调用前拦截返回 `Unsupported`。
- 无界面 Rust 编译检查：`cargo check --manifest-path apps/studio/src-tauri/Cargo.toml` 通过；输出 11 条既有未使用变量/字段等 warning，没有新增权限代码编译错误。没有运行真实模型/媒体请求或真实窗口验收。
- 未完成项：每 Bot 的 DSH/MCP/文件/命令权限需要 DSH runtime/工具 broker 的调用前策略钩子，Bot 自主异步交接/并行执行未实现；前端需要接入两类权限的展示/编辑、`@Bot` 提示及交接标记。真实 provider 和窗口验收仍待后续。

## P2 异步单 Bot 交接后端调研与决定（2026-12-01）

### 外部证据

- 检索词：`Grok Bot async bot-to-bot handoff messages`、`OpenAI Agents SDK agent as tool versus handoff`、`LangGraph retry checkpoint idempotency`、`agent handoff input filter tool output privacy`。
- Grok Bot 将 Bot 间交接作为可见消息处理，并让收件 Bot 在自己的聊天里继续工作；群聊转交是文本消息，复杂上下文应显式挑选后发送。[Grok Bot collaboration](https://docs.x.ai/grok-bot/chat-and-collaboration)
- OpenAI Agents 将“专家接管当前轮”与“主 Agent 调用专家并保留最终答复权”区分为 handoff 和 agents-as-tools；handoff 输入过滤需要显式做，默认历史可能把工具参数和输出一起带给下游。[Multi-agent orchestration](https://openai.github.io/openai-agents-python/multi_agent/)、[Handoffs and input filters](https://openai.github.io/openai-agents-python/handoffs/)
- LangGraph 文档指出节点重试/中断会从边界重新执行，外部副作用需要由应用自己的幂等键/upsert 保护；检查点能保存恢复状态，但不能把外部副作用变成 exactly-once。[Retry boundaries and idempotency](https://github.com/langchain-ai/docs/blob/main/src/oss/langgraph/fault-tolerance.mdx)、[Checkpointing](https://github.com/langchain-ai/langgraph/blob/main/libs/checkpoint/README.md)
- GitHub 复核到 OpenAI handoff 示例用显式 `input_filter` 控制转交内容；LangGraph 文档用稳定幂等键和可恢复 checkpoint 避免副作用重复。二者均可借鉴边界，不复用执行器或引入第二套 run/session。

### 云章方案

- 新增一个由当前 Bot 的结构化规划触发的**单目标、异步文本交接**：请求显式选择一个已启用且允许 `text` 的 Bot，生成一条精简任务消息；目标 Bot 在新建的专属对话线程里执行，结果留在该 Bot 的线程。
- 交接只发送显式任务文本，不自动转发当前对话历史、项目资料、附件、工具调用参数或工具输出。文本长度设硬上限；目标工作流沿用目标 Bot 自己的文本工具 allowlist、模型和 Skill。
- 复用 `DialogueThread` 和 `DialogueRunRecord`：目标线程保存 `handoffParentRunId`、来源 Bot、交接深度；目标 Run 记录父 Run ID 和深度。幂等键按父 Run 固定，同一个父 Run 不能重复投递；目标线程一旦有消息，不再重放此交接。
- 第一版最多一跳、每次最多一个目标，不并行、不回传到源 Bot 的 prompt，也不允许目标 Bot 继续派生交接。前端稍后可通过线程/运行元数据展示来源和结果入口。
- 决定：在现有 Rust 对话 runtime 内自研这个窄交接边界，不引入 Agents SDK / LangGraph，不建立第二个任务账本。DFH/MCP/OS 的调用前权限仍被 DSH runtime 缺少 pre-call hook 阻塞；本次不改变也不声称覆盖这条边界。

### 验收边界

- 无界面检查：旧线程/运行 JSON 可反序列化；handoff 只能命中启用的文本 Bot；禁用/未知/同源目标被拒绝；不传历史/附件；重复父 Run 命中既有交接线程；目标 Run 可通过父 Run ID 追溯。
- 构建只验证 Rust 编译。真实模型调用、真实窗口和前端交互留待集中验收授权后进行；本次不运行真实 provider。

### 本轮后端实现状态（2026-12-01）

- 新增 Tauri 命令 `saios_agent_bot_handoff(parentRunId, targetBotId, task)`。仅接受已落账的 Bot 来源 Run；父运行不存在、深度非 0、目标 Bot 停用/无文本能力、自我交接、空任务或超过 2000 字符都会拒绝。模型规划器也能看到当前源 Bot 可交接的启用文本 Bot 清单；仅在用户明确要求转交时选择一个目标，并启动相同的后端流程。
- 每个父 Run 只允许一个收件 Bot。`DialogueThread` 记录 `handoffParentRunId`、`handoffFromBotId`、`handoffDepth=1`；目标 `DialogueRunRecord` 记录父 Run 与深度。旧 JSON 缺失这些字段时由 serde 默认兼容。
- 命令为目标 Bot 新建专属持久线程，复用既有流式发送与 Run 账本。幂等键由父 Run 派生；重复调用返回已有目标线程/运行，不再发送第二条消息。
- 隔离边界：仅传任务字符串，不复制源聊天历史、附件、项目绑定或工具输出；目标 Bot 用自己的模型、Skill、文本工具 allowlist。结果留在目标 Bot 的对话线程，子 Bot 不能再继续交接。
- 委派能力 `handoff_to_bot` 纳入既有对话工具 allowlist；未设置时沿用兼容默认值，显式空数组/未授予该能力时不向规划器提供目标 Bot，后端交接入口也再次校验。能力标记不会暴露给通用写工具执行器。
- `cargo check --manifest-path apps/studio/src-tauri/Cargo.toml` 通过；11 条既有未使用变量/字段 warning。未运行测试、真实模型或媒体调用。
- `cargo fmt --manifest-path apps/studio/src-tauri/Cargo.toml -- --check` 当前未通过：rustfmt 在整个 Tauri 工程报告大量格式差异，涉及多个无关模块；没有执行全量格式化，避免改写用户工作树中的其他功能。
- **尚未完成**：Bot UI 的“交给另一个 Bot”入口、收件线程/结果状态展示、前端 Tauri 调用接线；没有并行 fan-out。DSH/MCP/命令/文件的调用前工具隔离依旧缺少 runtime hook，当前轮末审计不能代替隔离。真实窗口/真实 provider 集中验收尚未授权。

## P3：Bot 的 DSH 文件工具权限（2026-12-02）

### 实施决定

- 复用已安装 DSH SDK 的 `ctx.tools.guard()` 作为每次工具调用前的拒绝边界，并通过 `ctx.tools.schemas()` / `tools/change` 读取当前运行时已注册工具；不引入第二套 Agent runner。
- 首批只开放运行时实际注册的 `read`、`read_image`、`write`、`edit`，且每个路径必须落在当前 canonical workspace root 内。Shell、MCP、`apply_patch`、未知工具和越界路径一律拒绝；运行时没有 guard / schema API 时 Bot 执行直接失败关闭。
- Bot 的 `allowedDshTools` 默认空数组（含旧配置），由 Agent OS 明确勾选后才可使用。无 Bot 的通用对话仍不获得 DSH 工具权限；Bot 请求只能走 SDK runner，不能退回不带同一 guard 的通用执行路径。
- 这只是 DSH 注册文件工具的调用前策略门，不是 OS 沙箱。进程、网络、MCP server、其他应用命令和文件系统竞争条件仍需 Windows AppContainer 或统一工具 broker 等 OS 级方案处理。

### 本轮实现状态与验证

- [x] `engine/harness/src/tool-guard.cjs` 在 pre-execute hook 拒绝未授权工具和 workspace 外路径；监视工具注册变化并输出随机 nonce 绑定的 guard-ready 标记。`engine/harness/src/dsh.rs` 在 SDK 初始化后收集真实注册目录；运行时启动/guard 初始化失败会失败关闭。
- [x] Agent OS Bot 配置增加 `allowedDshTools`，空值默认关闭；Tauri 与隔离 HTTP API 可读取动态目录、精确保存 `read` / `read_image` / `write` / `edit` 列表。执行端按 Bot ID 交集过滤；未选择 Bot 时工具列表为空。
- [x] Bot SDK 执行失败时返回错误，不落回 Magpie；无 Bot 的既有文本路由保留原回退行为。工具授权不会被角色提示词扩大。
- [x] 无界面验证：DSH runtime guard 2/2、Harness Rust 179/179、Bot allowlist store 1/1；`cargo check -p yuncai-studio` 与 `saios_server` debug 构建通过；Studio build、lint 退出码 0，前端单测 298/298；DSH 权限隔离 API、Chat-first 图片/视频/恢复验收 10/10、视频缺口验收 5/5 均通过。
- [x] 路径回归修复：`file_grants::canonical_prefix` 逐段解析已有路径并保留缺失后缀，修复缺失敏感目录把整个用户目录误判的问题；针对性 Rust 单测 3/3 通过。视频缺口夹具改用非协议保留的 Muse 测试模型名，避免把 Seedance 自动路由误当 Muse 接口故障。
- [ ] 真实窗口：尚未验收；依仓库约定等待用户明确允许控制电脑后集中验收。
- [~] 真实模型/媒体：配置的文本 provider 请求与一张 Muse 图片任务通过；一次 Muse 视频 live smoke 在服务线程栈溢出后失败，未重复发送真实视频请求。真实视频生成与质量尚未通过验证。
- [ ] 安装版：release/Tauri 打包在 LLVM 编译阶段因内存不足失败，未生成新的可验收安装包；磁盘上的旧包不作为本轮结果。

后续 OS 级沙箱与真实窗口验收须分别记录；不能把本轮 SDK guard 通过等同于文件、命令、网络全隔离。
