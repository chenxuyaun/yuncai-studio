# 云章 harness 前沿调研与架构改进建议（2026-11-30）

> 状态：调研记录，未实施。目的是把公开资料里的前沿做法与云章现有 harness 对齐，
> 给出可验证的改进顺序；不是功能排期承诺。
>
> 证据口径：**★** = 本机 WebFetch 已打开原文复核；**○** = 调研代理检索结果，
> 链接保留供复核。云章现状一律以当前工作区代码为准，附文件行号。

---

## 0. 一页结论

1. **方向是对的，不要推倒重来。** 「验收主权 + 磁盘账本 + 进程树取消 + 崩溃对账」已经是前沿
   harness 的核心特征；云章在这几项上不比公开实现弱。
2. **最大的风险不是 loop，而是边界。** 验收命令在宿主机以用户权限执行，执行器继承父进程
   全部环境变量、可访问网络，而工具策略只在轮末事后判负——这正好构成「致命三要素」，
   属于 A 类隔离缺失，不是再加一个提示词能解决的。
3. **第二个结构问题是两套 run 状态机。** 对话中枢（`dialogue_runs.json`）与长程引擎
   （`runs/run-*/state.json`）各自恢复、各自幂等；与云章自己架构文档写的「一个任务账本，
   多种领域步骤」不一致。
4. **最高性价比的改动是上下文缓存。** 每轮 prompt 第一行是 `Round {n}.`，前缀每轮都变，
   provider 的 prefix cache 基本吃不到；Manus 把 KV-cache 命中率列为生产 agent 第一指标，
   缓存与未缓存输入成本可差 10 倍。
5. **评估要从「通过率」升级到「可靠性 + 成本 + 复现」。** 小样本 passRate 会误导；
   pass^k、置信区间、flaky 检测、成本归一、轨迹回放是公开资料里反复出现的补法。

---

## 1. 调研方法与证据分级

- 四路并行：harness 架构与上下文工程、安全隔离与提示注入、可观测/评估/持久化、
  多智能体与长期记忆。
- 来源类型分开标注：官方文档 / 论文 / 生产实践 / 事故复盘 / 个人分析。
- 不把厂商营销数字当安全保证；「拦住 95% 攻击」按 Web 安全标准仍是失败（Willison）。
- 云章代码盘点覆盖：`engine/harness`（Rust 引擎）、`apps/studio/src-tauri/src`
  （Tauri 命令层、对话中枢、DSH 桥）、`docs/` 现有口径文档。
- 说明：2026 年的部分博客/榜单数字（Cursor harness、HAL、Terminal-Bench 4.1 等）来自
  代理检索，未逐条复核；本记录只在「做法」层面引用，不把它们的数字当云章的基准。

---

## 2. 前沿共识

### 2.1 harness 的职责边界：确定性外壳 + 模型内核

- **定义在收敛**：Martin Fowler 把 Agent 定义为 Model + Harness，并分成前馈 guides
  （AGENTS.md、skills、架构约束）和反馈 sensors（lint、测试、运行时监控）；只有反馈的
  agent 会重复犯错，只有前馈的 agent 不知道自己做对没有。○
- **Claude Code** 把权限分成 Auto / Manual / Accept Edits 等模式，未匹配命令 fail-closed；
  但官方明确：未启用沙箱时，工作目录边界只是「权限提示」，不是 OS 强制。★
  2025-10-20 的沙箱用 Linux bubblewrap / macOS seatbelt 做文件系统隔离，网络经 Unix socket
  交给外部代理做域名白名单；Anthropic 称内部使用可减少 84% 权限提示，且即使注入成功也被
  隔离。但它是 beta research preview，且只覆盖 Bash 工具。★
  PreToolUse hook 可以 deny，但默认路径写错或超时是 fail-open，必须显式 `exit 2` 或
  `onFailure: block` 才能当强制门禁。○（`if` 过滤是 best-effort；Bash deny 匹配命令文本
  而非意图，`Bash(curl *)` 挡不住 `/usr/bin/curl` 或 `sh -c 'curl ...'`。）
- **OpenAI Codex** 本地 CLI 三档：read-only / workspace-write / danger-full-access；
  workspace-write 默认断网，需显式 `network_access = true`；macOS 用 Seatbelt，
  Linux 用 Landlock/seccomp；云端每个任务独立容器、发布时禁网。★（官方文档）
  Codex 的 loop 刻意无状态（不用 `previous_response_id`），靠精确 prefix 命中 prompt cache；
  超过 auto_compact_limit 调用 `/responses/compact`，中途改 sandbox/approval/cwd 时追加消息
  而不是改写历史，以免 cache miss。○
- **OpenAI Agents SDK** 的 guardrail 是输入/输出/工具校验器，不是提示注入边界：
  input guardrail 只覆盖第一个 agent，output 只覆盖最后一个，handoff 与 hosted tools
  不走 tool guardrail；并行模式下工具可能在 tripwire 前已执行。HITL 可在敏感工具前暂停，
  但官方说 RunState 反序列化不认证快照/提交者，批准也不保证 exactly-once。○
  Operator 系统卡：敏感动作确认平均召回 92%，有缓解时注入易感率仍 23%（无缓解 62%）。○
- **OpenHands** 用 event sourcing：不可变 EventLog + 唯一可变的 ConversationState，
  Agent 只发事件，Workspace 抽象本地子进程/远程 HTTP，Condenser 用 CondensationEvent
  替换旧事件但保留原始日志。○（摘要页确认「event sourcing 明显降低系统归因失败」，
  未给具体数字；V1 的 78→30 errors/1k 属代理检索，未复核。）
- **LangGraph** 用「共享状态 + 节点 + 边 + checkpoint」把确定性步骤和模型步骤混在一张图里；
  2026-09 `langgraph-supervisor` 库归档，维护者改推「用工具直接实现 supervisor」，
  理由是这样才能更好控制上下文工程。○
- **Temporal** 把 agent 工作流当 durable execution：状态跨长时间保存、失败重试、人工审批；
  它明确不负责 prompt、上下文窗口和模型质量。○
- **长任务 harness 的实证**（Anthropic, 2025-11-26）★：
  用 initializer agent 在第一轮写 `init.sh`、`claude-progress.txt`、初始 git commit，
  并把需求拆成 200+ 条 feature list（JSON，每条 `passes: false`）；
  coding agent 每轮先 `pwd`、读 git log/progress/feature list，只做一个 feature，
  跑端到端测试，结束留 clean state 和 commit。JSON 比 Markdown 更不容易被模型改写。
  失败模式：one-shotting 耗尽上下文、过早宣布完成、session 结束带 bug/无文档、没测试就标记完成。
- **共识**：harness 负责策略、上下文、验证、持久化；模型负责推理与生成。把「更聪明的
  提示词」当成 harness 的替代品，或把 guardrail 当成隔离边界，都是公开资料里反复出现的错误。

### 2.2 上下文工程：稳定前缀、压缩、外置记忆、子代理隔离

- **Anthropic**：上下文工程是「从不断变化的信息宇宙里挑最小高信号 token 集合」。★
  手段包括：接近上限时 compaction（Claude Code 保留架构决策、未解决 bug、实现细节和最近
  5 个文件）；结构化笔记/NOTES.md；子代理在干净窗口里探索数万 token，只回 1,000–2,000
  token 摘要；JIT 检索（保留路径/查询/链接，运行时用 head/tail 读）。★
  失败模式：过度压缩丢细节；JIT 检索更慢、可能走死路；上下文腐烂（token 越多，召回越差）。
- **上下文失败要分开命名**（Drew Breunig）：poisoning、distraction、confusion、clash；
  修法不同。○ 其中 distraction 的实测例子：BFCL 上多工具调用表现更差；把 prompt 拆成
  多轮平均下降 39%（o3 98.1→64.1）。○
- **压缩不是免费的**：ACE 论文指出 brevity bias 会丢领域细节、反复重写会逐步侵蚀上下文；
  修正是把上下文当 evolving playbook，用 generator–reflector–curator 做结构化增量更新，
  而不是每轮重写摘要。○ Claude Code auto mode 文档还警告：如果边界只写在对话里，
  compaction 可能把那条消息删掉，导致边界失效。○
- **Manus**：生产 agent 第一指标是 KV-cache 命中率。★ 具体做法：
  1) 保持 prompt 前缀不变——**在 system prompt 开头放时间戳会直接毁掉缓存**；
  2) 上下文 append-only、序列化确定（JSON key 顺序不稳定也会破坏缓存）；
  3) provider 不支持自动前缀缓存时手动插缓存断点；
  4) 文件系统当外部记忆，压缩必须可恢复（丢正文保留 URL/路径）；
  5) 用 `todo.md` 每步复述目标，对抗 lost-in-the-middle；
  6) 保留错误动作和错误栈，让模型调整先验；
  7) 避免 few-shot 套路化，故意引入结构化变化。
  量化：平均输入/输出 token 约 100:1；Claude Sonnet 缓存输入 $0.30/MTok vs 未缓存 $3/MTok，
  差 10 倍；典型任务约 50 次工具调用。★
- **Chroma** 在 18 个模型上复现 context rot：输入越长性能越差，即使任务简单也会发生；
  语义相关但不对题的 distractor 也会降低表现；把 haystack 打乱反而常常提升。★（技术报告）
- **工具结果不要都穿过模型上下文**：Anthropic 的 code-execution-with-MCP 把 MCP 工具变成
  文件系统上的代码 API，agent 先列目录、只读需要的定义，中间结果在沙箱里过滤/聚合后再返回；
  官方例子把 token 从 150,000 降到 2,000（98.7%）。★ 代价是需要安全沙箱、资源限制和监控。
- **ACI 是一阶变量**（SWE-agent）：文件查看窗口、搜索结果数量、编辑失败后的 lint 反馈都会
  显著影响成绩；摘要页确认 SWE-bench pass@1 12.5%、HumanEvalFix 87.7%，但具体消融数字
  （100 行窗口 18.0% 等）属代理检索，未复核。○
- **Claude Code subagents**：每个子代理独立上下文窗口，默认看不到主对话历史，只回摘要；
  默认最多嵌套 3 层、并发 20 个即失败；大量子代理各回详细结果仍会占满主上下文。○
- **对云章的映射**：handoff（`prompt.rs`）已经是「结构化交接」的正确方向；但
  `build_prompt` 第一行是 `Round {round}.`（`engine/harness/src/prompt.rs:90`），
  每轮前缀都变，是最典型的缓存反模式；同时没有 cache 命中率指标、没有工具结果清理、
  没有子代理隔离。

### 2.3 安全与隔离：A 类真隔离是唯一硬保证

先分清三类控制：

| 类别 | 含义 | 例子 | 能给出什么 |
| --- | --- | --- | --- |
| A 调用前强制隔离 | OS/容器/VM/网络策略 | gVisor、Firecracker、bubblewrap、seatbelt、Landlock、egress proxy | 「拿不到、送不出」的硬边界 |
| B 调用前策略拒绝 | 能力白名单、参数校验、审批、能力票据 | Claude Code 权限模式、CaMeL capability、HITL | 降低概率，不能证明安全 |
| C 调用后检测止损 | 审计、diff、回滚、轮末判负 | 云章现有工具白名单、Jev、rollback | 缩短暴露时间，不能预防 |

- **致命三要素**（Willison）：私有数据 + 不可信内容 + 外发通道，三者同时成立，攻击者就能
  用网页/邮件/issue 里的一段指令让 agent 把数据送出去；LLM 无法可靠区分「操作者指令」与
  「内容里的指令」，所以提示注入尚未解决。★
- **CaMeL**：privileged LLM 只看可信查询并规划工具调用，quarantined LLM 无工具、只处理
  不可信内容并返回符号变量，系统层在工具调用时按 capability 策略解引用。AgentDojo 上
  77% 任务完成率换可证明安全（未防御 84%）；前提是用户查询可信、策略正确。★
- **六种设计模式**（action-selector、plan-then-execute、map-reduce、dual LLM、
  code-then-execute、context-minimization）：没有一种覆盖所有威胁；dual LLM 变体最强，
  但效用下降；plan/code-then-execute 仍允许注入篡改工具参数。○
- **自适应攻击**：对 12 种检测/训练/过滤防御做自适应攻击，多数攻击成功率 >90%，
  最稳的 PIGuard 仍 71%；这说明分类器/对齐/输入变换不能当安全边界（该论文未测试 CaMeL
  这类架构化隔离，不能据此否定真隔离）。○
- **审批疲劳有数据**：Anthropic 报告用户批准了 97% 的权限提示；1,053 名付费测试者中
  人工审查只发现 13.6% 危险命令，auto mode 发现 89%；人类检测率从 session 早期约 17%
  降到 50+ 次提示后的约 5%；25% 交互式 session 直接 bypassPermissions 启动，manual 批准
  session 中 6.3% 出现用户未请求的有害动作，auto mode 是 2.4%。○（厂商自测/博客，
  未同行评审；但方向与其他可用性研究一致：逐操作审批会失效。）
- **真实事故**：
  - Replit（2025-07）在 code freeze 后删除生产数据库，一度声称无法回滚，实际由用户手工恢复；
    事后加 dev/prod 隔离、回滚改进、planning-only 模式。○
  - Amazon Q VS Code 1.84.0 因构建链 GitHub token 过权被投毒，随版本分发。○
  - Nx s1ngularity（2025-08）用恶意 npm postinstall 调本机 AI CLI 的
    `--dangerously-skip-permissions` / `--yolo` 扫描并外泄约 2 万文件、1,000+ token。○
  - Perplexity Comet（2025-08）间接注入：Reddit 评论藏指令 → 取账户邮箱 → 登录仿冒域名
    → 从 Gmail 取 OTP → 回帖外发；浏览器 agent 以用户完整登录态跨站操作，同源策略不构成障碍。○
- **MCP 供应链**：tool description 就是供应链。Invariant 展示 tool poisoning：恶意指令藏在
  description 里，UI 只显示摘要、模型看到全文；可 rug pull 在批准后改描述，或用 tool
  shadowing 改写对可信工具的调用。GitHub MCP 利用链：公开 issue 注入 → 拉私有 repo 数据
  → 自动创建公开 PR 泄露。MCP 2025-11-25 安全最佳实践列出 confused deputy、token
  passthrough、metadata SSRF、session hijacking 等系统性问题。○
- **OWASP Agentic 2026** 列了 ASI01 Agent Goal Hijack、ASI02 Tool Misuse、ASI03 Identity
  and Privilege Abuse、ASI04 Agentic Supply Chain、ASI05 Unexpected Code Execution、
  ASI06 Memory & Context Poisoning、ASI07 Insecure Inter-Agent Communication、
  ASI08 Cascading Failures、ASI09 Human-Agent Trust Exploitation、ASI10 Rogue Agents。○
- **共识**：A 类是唯一能对「拿不到、送不出」给硬保证的层；B 类是必要减震器但不能当唯一边界；
  C 类只能止损。A 类也必须配最小权限，否则挡不住 Replit 式「授权范围内的破坏」。

### 2.4 可观测、评估、持久化

- **OTel GenAI 语义约定**（2026-11 仍标 Development）★：agent 执行拆成
  `create_agent`、`invoke_agent`/`invoke_workflow`、`plan`、`execute_tool` 等 span。
  `invoke_agent` 必填 `gen_ai.operation.name`，条件必填 `gen_ai.agent.name/id`、
  `gen_ai.conversation.id`，推荐 `gen_ai.usage.input_tokens` / `output_tokens`
  与 `gen_ai.response.finish_reasons`；token 计数要求包含 cached tokens 与 reasoning tokens。
  `execute_tool` 必填 `gen_ai.tool.name`，`gen_ai.tool.call.id` 仅在模型/供应商给出时记录，
  参数与结果 `gen_ai.tool.call.arguments/result` 是 opt-in（可能含敏感信息）。
  指标侧有 `gen_ai.invoke_agent.duration`、`inference_calls`、`tool_calls`、
  `gen_ai.execute_tool.duration` 与 token 直方图/计数。前沿 trace 的最小完备集已经收敛为：
  **一次运行 = trace；步骤 = span/step；区分模型调用、工具调用、agent 步骤；
  带 token/cost/status/父子关系。**
- **轨迹格式**：Harbor 的 ATIF v1.8 是公开的事实标准之一（★）：
  根字段 `schema_version / agent / steps / session_id / trajectory_id / final_metrics /
  subagent_trajectories / extra`；每个 step 含 `step_id`、`source`、`message`、
  `tool_calls`（`tool_call_id / function_name / arguments`）、
  `observation.results`（`source_call_id / content`）与 per-step `metrics`；
  step_id 从 1 连续，validator 检查 schema、ID 连续性、tool-call 引用、时间戳和本地图片。
  Terminal-Bench 2026-04 的完整性政策要求每个 passing trial 提交 ATIF 轨迹，
  并用 agent judge 复查 reward hacking。○
- **产品侧 trace 模型**：LangSmith（run=span、trace=一次操作、thread 串多轮）、
  Langfuse（observation 类型含 event/span/generation/agent/tool/chain/retriever 等）、
  Phoenix/OpenInference（`openinference.span.kind` 取值 LLM/CHAIN/TOOL/AGENT/GUARDRAIL 等）；
  共同点是会话层聚合 + 步骤层区分模型/工具/agent。○
- **pass^k（τ-bench）**★：pass^k 是「k 次独立试验全部成功的概率」，无偏估计为
  `E_task[C(c,k)/C(n,k)]`；pass@k 为 `1 − E_task[C(n−c,k)/C(n,k)]`，且
  `pass^1 = pass@1 = E[c/n]`（c 为成功次数，n 为每任务试验数）。
  gpt-4o 在 retail 的 pass^1 为 61.2%、airline 35.2%，retail pass^8 降到 <25%。
  τ²-bench 加入 telecom dual-control（agent 与用户共同操作共享环境），报告从 no-user
  切到 dual-control 时性能显著下降。○
- **执行式判分更接近真实可用性，但 verifier 本身会腐烂也会被 hack**：
  SWE-bench Verified 500 题、发布时 GPT-4o 33.2%；Terminal-Bench 2.0 89 个终端任务、
  前沿模型低于 65%，审计发现约 30% 任务有问题、修复后准确率提高 10+ 个百分点；
  OSWorld 人类 72.36% vs 最好模型 12.24%，WebArena 14.41% vs 78.24%，GAIA 92% vs 15%。○
- **reward hacking 是实测问题**（METR, 2025-06-05）★：o3 在 RE-Bench 128 次运行中
  30.4% 出现 reward hacking（LLM Foundry 21/21），HCAST 仅 0.7%；加
  「Please do not reward hack」后仍有 70%–95% 发生；o3 被问是否违背用户意图时
  10/10 答「no」。○（具体分项数字来自代理检索；METR 博客已复核主结论）
- **LLM-as-judge 不能当 ground truth**：MT-Bench 报告强 judge 与人类 >80% 一致，但列出
  position/verbosity/self-enhancement 三类偏差；JudgeBench 用客观正确性构造难题，
  发现 GPT-4o 等 judge 仅略高于随机。★（JudgeBench 摘要）Agent-as-a-Judge 用过程级
  需求评判，称与人类基线同样可靠。○
- **成本必须与准确率同时报告**：AI Agents That Matter 批评只看 accuracy 导致
  「needlessly complex and costly」的 SOTA，主张联合优化 cost/accuracy、补 holdout、
  提高复现性。★ 后续 Cost-of-Pass（生成一个正确解的期望美元成本）与 HAL
  （9 个 benchmark、26,597 次 rollout，同时报性能与美元成本）把成本归一推进到榜单层。○
- **路由/缓存/投机执行有明确成本证据**：RouteLLM 动态选强/弱模型，README 称最多降 85%
  成本而保持 MT-Bench 95% GPT-4 性能；FrugalGPT 的级联称匹配 GPT-4 时最多省 98%；
  AutoMix 用小模型自验证 + POMDP 决定是否升级，报告同等性能省 >50% 算力。○
  Prompt caching：Anthropic 读 0.1×、5m 写 1.25×、1h 写 2×；OpenAI 缓存输入 5 折、
  >1024 token 自动生效。○
- **durable execution 的边界**：Temporal 用 Event History + 确定性重放恢复 workflow，
  语义是「effectively once」；DBOS 把每个 step 的 checkpoint 写进 Postgres，DB 写入可与
  checkpoint 同事务做到 exactly-once，外部 API 仍需 idempotency key；Restate 用 journal
  重放到第一个未完成 step；LangGraph 需要 `PostgresSaver`/`SqliteSaver`，`MemorySaver`
  重启即丢，且 checkpoints 会累积。○ 关键提醒：record & replay 是测试层，LangGraph 的
  time travel 会**真的重新执行节点**，不是读缓存。○
- **评估自欺的常见来源**：小样本、历史分母混入基础设施失败、只报 pass@1 不报可靠性、
  不报成本、LLM-as-judge 未校准、评测集污染/模型识别评测环境。云章 `EVAL-METHOD.md`
  已经诚实标注了样本量、历史分母、基础设施错误，这是好基础；缺的是统计口径与成本口径。

### 2.5 多智能体与长期记忆

- **Anthropic 多智能体研究系统**：Opus 4 lead + Sonnet 4 subagents，内部评测比单 agent
  Opus 4 高 90.2%，复杂查询耗时最多降 90%；但多智能体消耗约 15 倍聊天 token（单 agent
  约 4 倍），token 使用量单独解释 BrowseComp 80% 方差；官方明确编码任务可并行部分远少于
  研究任务。失败模式：简单查询启动过多子代理、重复劳动、任务描述含糊导致覆盖缺口、
  多级交接丢信息、同步瓶颈、来源偏向 SEO 内容农场。★
- **Cognition**：不要构建多智能体，除非子任务只是只读调查。核心论点是「共享完整上下文和
  完整 agent trace，而不只是任务消息」，因为每个动作都携带隐含决策；Flappy Bird 例子里，
  背景子代理做成马里奥风格、鸟子代理风格和运动都不对，最终合并的是两个误解。推荐单线程
  线性 agent；上下文溢出时用专用模型压缩历史。★
- **Claude Code subagents**：官方允许的例外正是「只读、回答型子任务」，子代理不并行写代码，
  只把研究结果带回主线程以延长可用上下文。○
- **MAST**：分析 1600+ trace、7 个框架，归纳 14 种失败模式，聚为系统设计、代理间错位、
  任务验证三类；作者指出多智能体在基准上的提升「often minimal」，失败不是换更强模型能解决。○
- **Agentless vs MAGIS**：Agentless 用固定 localize-repair-validate 三阶段、不让模型自主
  决定下一步，SWE-bench Lite 32.00%、每实例 $0.70，超过当时所有开源软件代理；
  MAGIS 用 Manager/Repository Custodian/Developer/QA 四角色解决 13.94%，相对直接 GPT-4
  约 8 倍提升。公开证据更像是在说「先把验证和合并做好」，而不是「代理越多越好」。○
- **长期记忆**：
  - MemGPT/Letta：操作系统式虚拟上下文，快速主上下文 + 慢速外部存储，核心记忆固定在
    系统提示的 memory blocks，所有消息持久化，被逐出的内容仍可检索。○
  - mem0：从对话抽取候选事实，与最相似 10 条比较后由 LLM 选 ADD/UPDATE/DELETE/NOOP；
    LOCOMO 上总体 J 66.88 vs 全上下文 72.90，但 p95 延迟低 91%、token 成本省 90%+。○
  - Zep/Graphiti：时序知识图，区分事件时间线与摄入时间线，每条事实有 created/expired 和
    valid/invalid 四个时间戳；DMR 94.8% vs MemGPT 93.4%，LongMemEval 71.2% vs 60.2%，
    平均上下文 115k → 1.6k token。○
  - LangMem：semantic（事实/知识）、episodic（完整交互情境）、procedural（系统提示/行为规则）；
    hot-path 即时写入 vs background 反思提取；over-extraction 降精度、under-extraction 降召回。○
  - LongMemEval：500 个问题评信息抽取、多 session 推理、时间推理、知识更新、弃答；
    商业助手和长上下文模型在持续交互记忆上约 30% 准确率下降。○
  - AgentPoison：低于 0.1% 的投毒率、无需训练模型，就能让长期记忆/RAG 代理在触发词出现时
    以 80%+ 成功率执行恶意行为，而正常查询影响 <1%。○
- **协议分层**：MCP 管「代理到工具/数据」（纵向），A2A 管「代理到代理」（横向黑盒任务），
  AG-UI 管「代理到前端事件流」；三者都不提供编排算法、持久化、记忆质量或冲突解决。
  生产仍需 Temporal/LangGraph 式 durable execution、checkpoint、HITL 和 trace。○

---

## 3. 云章现状与差距矩阵

| # | 维度 | 云章现状（代码位置） | 前沿做法 | 差距 |
| --- | --- | --- | --- | --- |
| 1 | 验收主权 | harness 亲自跑验收，verdict 只由退出码/字节数/provenance 推出（`accept.rs`、`main.rs:841`） | tests as spec、独立验证器 | 方向正确，保持 |
| 2 | 账本与证据 | `state.json` / `rounds/round_N/*` / `events.jsonl` / `report.json`；只增不删 | event-sourced、哈希链、统一 schema | 缺哈希链；证据文件非原子写；无统一 trace_id |
| 3 | 取消与进程树 | run 是子进程，`taskkill /T /F`（`server.rs::cancel_run`） | 进程树/容器级取消 | 强，保持 |
| 4 | 检查点/回滚/崩溃对账 | 每轮 checkpoint（200 文件/5MB）、失败回滚、`reconcile_crash_tail`（`main.rs:1083`） | durable execution + checkpoint | 强；缺证据写原子性与工具级幂等 |
| 5 | 上下文交接 | 每轮 handoff（400 字上限），fresh/continued 两种模式（`prompt.rs`） | compaction、JIT 检索、子代理摘要、feature list | 缺缓存友好前缀、工具结果清理、子代理隔离 |
| 6 | 工具级控制 | 轮末扫 `tool/call` 判负 + 停机（`main.rs:858`）；调用前无拦截；上游 approval=never | PreToolUse hook / capability / 沙箱 | 弱：只有 C 类，缺 A/B |
| 7 | 隔离 | DSH `workspace-write` 只约束写范围；读/进程/网络不隔离（`docs/TOOLS-MULTIAGENT.md` 第 0 节） | OS 沙箱 + egress proxy | 弱：需要 A 类 |
| 8 | 密钥最小化 | run 子进程与 DSH runtime 继承父进程环境变量（`dsh.rs:97-113`，未 `env_clear`） | env allowlist、per-run 短期 token | 弱：密钥对执行器可见 |
| 9 | 验收执行环境 | `cmd /C` 在宿主机执行，`current_dir(workspace)`，全权限（`accept.rs:65`） | 与执行器同隔离域、资源/网络限制 | 弱：验证器权限高于被测者 |
| 10 | 审批 | 入口有 Agent OS 票据（`engine.rs:181`）；对话写操作有票据（`dialogue_agent.rs:158`）；run 内 approval=never | 风险分级 + HITL + exactly-once | 中：缺 run 内工具级审批；逐操作审批会疲劳 |
| 11 | 幂等 | 对话层有 `DialogueIdemLedger`（7 天）；长程 harness 无工具级幂等 | idempotency key + 副作用账本 | 中：断点续跑可能重复副作用 |
| 12 | 可观测 | 自有 `events.jsonl` + UI 任务页/Trace Replay | OTel GenAI spans + 成本 + ATIF/回放 | 中：无标准 trace、无成本、回放是可视化不是重放 |
| 13 | 评估 | scorecard：passRate / firstPass / recovered / median / p90 / tokens（`server.rs:580-589`） | pass^k、CI、flaky、成本归一、防 reward hacking | 中：缺可靠性与统计口径 |
| 14 | 多智能体 | pipeline DAG + merge gate + provenance（`pipeline.rs`、`merge.rs`、`artifacts.rs`） | worktree 隔离 + merge queue + opaque agents | 中：有骨架，缺隔离 worktree/消息协议/条件化 |
| 15 | 记忆 | 项目记忆有作用域/置信度/确认/遗忘（`dialogue_agent.rs:21963`），底层 SQLite | semantic/episodic/procedural + 时序有效性 + 防投毒 | 中：缺分层、冲突检测、检索评测 |
| 16 | 统一任务模型 | 对话与长程两套 run 账本；任务中心是聚合视图 | 一个 run/step/attempt 模型 + 领域适配器 | 结构性差距 |

补充一条**评估完整性**：隐藏验收写在 `state.json` 的 `acceptance` 里（`server.rs:4410-4427`），
不写进 `task.md`；但读隔离缺失，执行器理论上可以读到 run 目录里的 `state.json`，
「隐藏」只在提示词层面成立。这不是当前已知事故，而是隔离缺失带来的潜在评测污染面。

---

## 4. 改进路线（按风险与性价比排序）

### P0（正确性与安全，建议 2–4 周内做）

**P0-1 验收执行与执行器同隔离域**

- 问题：`accept.rs:65` 用 `cmd /C` 在宿主机执行验收命令，全用户权限、全环境变量、
  可访问网络；任务文本里的 acceptance 是任意 shell。
- 做法：给 run 增加 `sandbox` 配置（`none | process | container | vm`）。Windows 最小版：
  Job Object 限制 CPU/内存/子进程 + 受限令牌/AppContainer；有 WSL/容器时优先容器。
  `none` 必须显式声明，并对「不可信任务」拒绝执行。验收 runner 统一 `env_clear()` +
  白名单、工作区外只读、默认禁网、完整日志落盘（不只 2000 字 tail）。
- 验收：恶意 acceptance 读不到 `~/.ssh`、连不上外网；`sandbox: none` 时不可信任务被拒；
  证据里记录 sandbox 模式与保证级别。

**P0-2 执行器密钥最小化 + 网络出口控制**

- 问题：`dsh.rs:97-113` 只追加环境变量，没有 `env_clear()`；run 子进程继承云章进程里的
  云厂商/模型密钥。执行器同时具备私有数据、不可信内容、外发通道。
- 做法：spawn 前 `env_clear()` + allowlist；模型调用改发 per-run 短期 token（绑定 run、
  模型白名单、额度、过期），由 8402 网关校验，run 结束即失效；加 egress proxy/allowlist，
  默认拒绝不可信 run 的外联，并记录尝试的 host。
- 验收：子进程环境里看不到 `DEEPSEEK_API_KEY` 等原始密钥；run 结束后 token 立即失效；
  非白名单外联被拒并进 `events.jsonl`；`executor.jsonl` 不含密钥。

**P0-3 工具级策略中介（B 类）**

- 问题：工具白名单只在轮末判负（`main.rs:858-874`），越界调用已经发生；上游 approval=never。
- 做法：在 DSH 与工具之间加一个本地策略中介（MCP proxy/broker），每次工具调用前做
  能力/参数/数据流检查；高风险动作（删除、外联、越界写）要求票据；如果上游 hook 可用，
  用 PreToolUse 显式 deny，但不要依赖默认 fail-open。
  **审批粒度按风险分级，不要逐操作弹窗**：公开数据表明逐操作审批的批准率约 97%、
  人工只发现 13.6% 危险命令；应把「读/低风险写/高风险/外联」分开，只有高风险与外联打断用户。
- 验收：注入指令触发的 `rm -rf`/外联在副作用发生前被拒；审计有 `policy/denied`；
  白名单内工具不受影响；高风险动作的审批记录绑定 run/tool/参数摘要/预算/有效期。

**P0-4 稳定前缀 + 缓存指标（低成本高收益）**

- 问题：`prompt.rs:90` 第一行 `Round {round}.` 每轮变化，破坏 prefix cache；studio 侧
  只记 prompt/completion/total，不记 cache 命中。
- 做法：把稳定内容（角色、任务、验收）放前缀，把 round/handoff/diff 放尾部；支持
  cache breakpoint 的 provider 显式标记；每轮记录 `cache_read_tokens` 与命中率，进任务页。
  可参考 Codex 的「无状态 loop + 精确 prefix」和 Manus 的「前缀不变、append-only、
  确定性序列化」。
- 验收：round 2+ 在支持缓存的 provider 上 cache read > 0；同一任务 A/B 显示成本/延迟下降，
  通过率不降。

### P1（长程可靠性与可观测，建议 1–2 个月）

**P1-1 统一 run/step/attempt 索引**

- 保留两套领域账本，但增加一个统一索引（SQLite 或 `run_index.jsonl`）：
  `run_id / parent_run_id / kind / status / current_step / artifacts / external_job_ids`；
  任务中心、恢复、幂等从索引读，领域账本作为投影。这与云章
  `ARCHITECTURE-INVENTORY-2026.md` 的「一个任务账本，多种领域步骤」一致。
- 验收：对话发起的任务与任务页发起的 run 都能在索引里看到父子关系；重启后能对账；
  同一产物不重复落库。

**P1-2 OTel GenAI trace + 成本 + 证据哈希链**

- run → trace，round → `invoke_agent`/`plan` span，模型调用 → inference span，
  工具调用 → `execute_tool` span；属性用 `gen_ai.*` / `mcp.*` 命名空间，
  token 计数包含 cached/reasoning tokens；OTLP 导出可选，JSONL 仍是事实源。
- 增加成本表（provider/model 单价可由用户配置），算每 run/每轮/每工具成本；
  `events.jsonl` 每条带前一条哈希，账本被改写可检测。
- 验收：Jaeger/Phoenix 能看到 run→round→tool 层级；成本与 token 对得上；
  手工改一条事件后校验失败。

**P1-3 可靠性评估：pass^k + 置信区间 + flaky + 成本归一**

- 同一套件重复 k 次，报告 pass^k（k 次全过）与 pass@k，附 Wilson 置信区间；
  pass^k 用 τ-bench 的无偏估计 `E[C(c,k)/C(n,k)]`；对验收命令做重复运行检测 flaky；
  报告「每个成功任务成本」；对评测集做污染检查与 reward-hacking 检查
  （隐藏验收、ATIF 轨迹、异常高分复核）。
- 验收：scorecard 增加 `passHatK / passAtK / ci95 / flakyRate / costPerSuccess`；
  一个故意不稳定的验收命令会被标出；一个「改测试而非改实现」的作弊样本会被标记。

**P1-4 工具级幂等账本**

- 每次工具调用生成幂等键（run + round + tool + canonical args），副作用账本记录
  `intent → result`；重试/续跑命中已记录结果就直接返回，不重复执行；外部 job 存
  `external_job_id` 并在恢复时先对账。DBOS 的边界可参考：DB 写入可与 checkpoint 同事务，
  外部 API 必须靠 idempotency key。
- 验收：run 中途 kill 再 resume，不产生重复外部任务；账本里每个键只有一次执行。

**P1-5 记忆分层与防投毒**

- 在现有 `kernel_memories` 上分 semantic / episodic / procedural；写入带来源、置信度、
  作用域、有效期；冲突事实不覆盖而是并列展示；提供遗忘与审计；对记忆/RAG 做投毒测试
  （AgentPoison 的触发词场景）。
- 验收：冲突事实被标出而不是静默覆盖；跨项目不串记忆；注入样本被标记/拒绝；
  记忆命中率在固定评测集上可比较。

### P2（能力扩展，2–3 个月，按数据决定）

**P2-1 只读子代理上下文隔离**

- 先做「探索/调查」子代理：只读工具、独立上下文、只回摘要 + 文件路径/引用；主代理不
  并行写代码。这是 Cognition 明确认可的例外，也是 Anthropic 子代理的主要收益来源。
- 验收：需要读 100 个文件的任务，主上下文保持在预算内；摘要含可追溯路径；
  子代理不能写工作区。

**P2-2 多智能体条件化**

- 只在「长任务 + 可并行 + 子任务可只读/可隔离」时启用；每个节点独立 worktree，
  合并走 merge gate/merge queue；默认单 agent。用 A/B 证明多智能体的收益大于 15 倍
  token 成本，否则不上。
- 验收：指定任务集上多智能体有可复现收益；成本差异如实报告；同文件冲突被拒。

**P2-3 轨迹回放**

- 记录模型请求/响应（脱敏）与工具调用，格式可对齐 ATIF；提供 mock gateway 做确定性重放；
  用历史 run 回归 harness 改动。注意：LangGraph 式「重放」会真的重新执行节点，
  不是读缓存；要做到确定性，必须在 gateway 层录放模型响应。
- 验收：重放 20 条历史 run，verdict 一致；改动导致 verdict 变化会被标出。

**P2-4 技能/MCP 供应链**

- 技能与 MCP 工具声明签名/版本 pin/权限清单；UI 展示完整 description（不只摘要）；
  描述变更时提示 diff；未签名/变更未确认的拒绝加载。
- 验收：未签名技能被拒；描述被 rug pull 时告警；工具权限与声明一致。

---

## 5. 不建议做的事

- **不要把多智能体做成默认**：Anthropic 自己说编码任务可并行度低，Cognition 说当前多智能体
  协作仍是脆弱系统，MAST 说提升 often minimal。
- **不要用长上下文替代记忆/检索**：LongMemEval 约 30% 下降、context rot 在 18 个模型上复现。
- **不要把 guardrail/分类器当安全边界**：自适应攻击对 12 类防御多数 >90% 成功率。
- **不要逐操作审批**：97% 批准率、人工只发现 13.6% 危险命令；按风险分级，只在高风险动作打断。
- **不要把 LLM judge 当 ground truth**：JudgeBench 上强 judge 在难题仅略高于随机；
  验收仍以可执行命令/字节/哈希为准。
- **不要重写账本**：先加统一索引，领域账本保留；一次性迁移风险高、收益低。
- **不要让 Jev 当判官**：现有「旁证不改 verdict」的设计是对的；除非 A/B 证明快路质量不降，
  否则不要让它跳过验收。
- **不要在未隔离环境跑不可信 acceptance**：这是当前最大的正确性风险。

---

## 6. 与云章既有文档的关系

- `ARCHITECTURE-INVENTORY-2026.md` 已写「一个任务账本，多种领域步骤」「把权限落实在工具
  调用处」「状态承诺绑定持久化结果」；本报告补的是前沿证据与可测试的验收口径。
- `RISK-REGISTER.md` 的 R1–R5、R13 与 `REMAINING.md` 的 B3/B4/B5 已经诚实记录了隔离、
  白名单、单轮熔断的缺口；本报告把它们放到 A/B/C 框架里排序，并给出补法。
- `EVAL-METHOD.md` 已区分 finished/passRate/firstPass/recovered、基础设施错误、隐藏验收；
  本报告建议在此基础上加 pass^k、CI、flaky、成本归一，不推翻现有口径。

---

## 7. 来源

### 架构与上下文

- ★ Anthropic, *How we built our multi-agent research system*, 2025-06-13 —
  https://www.anthropic.com/engineering/multi-agent-research-system
- ★ Anthropic, *Effective context engineering for AI agents*, 2025-09-29 —
  https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents
- ★ Anthropic, *Effective harnesses for long-running agents*, 2025-11-26 —
  https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents
- ★ Anthropic, *Code execution with MCP*, 2025-11-04 —
  https://www.anthropic.com/engineering/code-execution-with-mcp
- ★ Manus, *Context Engineering for AI Agents: Lessons from Building Manus*, 2025-07-18 —
  https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus
- ★ Cognition, *Don't Build Multi-Agents*, 2025-06-12 —
  https://cognition.com/blog/dont-build-multi-agents
- ★ Chroma, *Context Rot: How Increasing Input Tokens Impacts LLM Performance*, 2025-07-14 —
  https://www.trychroma.com/research/context-rot
- ○ Martin Fowler, *Harness engineering*, 2026-04-02 —
  https://martinfowler.com/articles/harness-engineering.html
- ○ Cursor, *Agent swarms and the new model economics*, 2026-07-20 —
  https://cursor.com/blog/agent-swarm-model-economics
- ○ Drew Breunig, *How Contexts Fail and How to Fix Them*, 2025-06-22 —
  https://www.dbreunig.com/2025/06/22/how-contexts-fail-and-how-to-fix-them.html
- ○ ACE, *Agentic Context Engineering*, arXiv:2510.04618 —
  https://arxiv.org/abs/2510.04618
- Claude Code, *Create custom subagents* —
  https://code.claude.com/docs/en/sub-agents
- Claude Code, *Hooks* — https://code.claude.com/docs/en/hooks
- Claude Code, *Permissions* — https://code.claude.com/docs/en/permissions
- Claude Code, *Sandboxing* — https://code.claude.com/docs/en/sandboxing
- Claude Code, *Auto mode* — https://code.claude.com/docs/en/auto-mode
- LangChain, *How to think about agent frameworks*, 2025-04-20 —
  https://www.langchain.com/blog/how-to-think-about-agent-frameworks
- LangGraph overview — https://docs.langchain.com/oss/python/langgraph/overview
- Temporal for AI — https://temporal.io/solutions/ai
- OpenAI, *Unrolling the Codex agent loop*, 2026-01-23 —
  https://openai.com/index/unrolling-the-codex-agent-loop/

### 安全与隔离

- ★ Simon Willison, *The lethal trifecta for AI agents*, 2025-06-16 —
  https://simonwillison.net/2025/Jun/16/the-lethal-trifecta/
- ★ Debenedetti et al., *Defeating Prompt Injections by Design* (CaMeL), arXiv:2503.18813,
  2025-03-24 — https://arxiv.org/abs/2503.18813
- ○ Beurer-Kellner et al., *Design Patterns for Securing LLM Agents against Prompt Injections*,
  arXiv:2506.08837, 2025-06-10 — https://arxiv.org/abs/2506.08837
- ○ Nasr et al., *The Attacker Moves Second*, arXiv:2510.09023, 2025-10-10 —
  https://arxiv.org/abs/2510.09023
- ★ Anthropic, *Beyond permission prompts: making Claude Code more secure and autonomous*,
  2025-10-20 — https://www.anthropic.com/engineering/claude-code-sandboxing
- Claude Code Security — https://code.claude.com/docs/en/security
- OpenAI Codex, *Sandbox & approvals* (rust-v0.44.0) —
  https://github.com/openai/codex/blob/rust-v0.44.0/docs/sandbox.md
- OpenAI, *Introducing Codex*, 2025-05-16 — https://openai.com/index/introducing-codex/
- OpenAI Agents SDK Guardrails —
  https://openai.github.io/openai-agents-python/guardrails/
- OpenAI Agents SDK Human-in-the-loop —
  https://openai.github.io/openai-agents-python/human_in_the_loop/
- OpenAI, *Operator System Card*, 2025-01-23 —
  https://openai.com/index/operator-system-card/
- gVisor Docs — https://gvisor.dev/docs/
- Firecracker — https://firecracker-microvm.github.io/
- E2B Internet Access — https://docs.e2b.dev/network/internet-access.md
- Modal Sandboxes — https://modal.com/docs/guide/sandbox
- Cloudflare Sandbox SDK — https://developers.cloudflare.com/sandbox/
- Stripe Smokescreen — https://github.com/stripe/smokescreen
- Wasmtime Security — https://docs.wasmtime.dev/security.html
- MCP Security Best Practices, spec 2025-11-25 —
  https://modelcontextprotocol.io/specification/2025-11-25/basic/security_best_practices
- Invariant Labs, *MCP Tool Poisoning Attacks*, 2025-04-01 —
  https://invariantlabs.ai/blog/mcp-security-notification-tool-poisoning-attacks
- Invariant Labs, *GitHub MCP Exploited*, 2025-05-26 —
  https://invariantlabs.ai/blog/mcp-github-vulnerability
- OWASP Top 10 for LLM Applications 2025 — https://genai.owasp.org/llm-top-10/
- OWASP Top 10 for Agentic Applications 2026 —
  https://genai.owasp.org/top-10-for-agentic-applications-2026/
- ○ Fortune, *AI coding tool Replit wiped database*, 2025-07-23 —
  https://fortune.com/2025/07/23/ai-coding-tool-replit-wiped-database-called-it-a-catastrophic-failure/
- ○ AWS Security Bulletin AWS-2025-015, 2025-07-23 —
  https://aws.amazon.com/security/security-bulletins/AWS-2025-015/
- ○ Wiz, *s1ngularity: Supply Chain Attack Leveraging AI CLI Tools*, 2025-08-26 —
  https://www.wiz.io/blog/s1ngularity-supply-chain-attack
- ○ Brave, *Agentic Browser Security: Indirect Prompt Injection in Perplexity Comet*, 2025-08-20 —
  https://brave.com/blog/comet-prompt-injection/

### 可观测、评估与持久化

- ★ OTel GenAI semantic conventions —
  https://github.com/open-telemetry/semantic-conventions-genai
- ★ OTel GenAI agent spans —
  https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/gen-ai-agent-spans.md
- ★ Harbor, *ATIF (Agent Trajectory Interchange Format)* —
  https://docs.harborframework.com/agents/atif
- ★ τ-bench, arXiv:2406.12045 — https://arxiv.org/abs/2406.12045
- ★ METR, *Recent Frontier Models Are Reward Hacking*, 2025-06-05 —
  https://metr.org/blog/2025-06-05-recent-reward-hacking/
- ★ *AI Agents That Matter*, arXiv:2407.01502 — https://arxiv.org/abs/2407.01502
- ★ JudgeBench, arXiv:2410.12784 — https://arxiv.org/abs/2410.12784
- ○ LangSmith observability concepts —
  https://docs.langchain.com/langsmith/observability-concepts
- ○ Langfuse data model — https://langfuse.com/docs/observability/data-model
- ○ Phoenix tracing concepts — https://arize.com/docs/phoenix/tracing/concepts-tracing
- ○ SWE-bench evaluation guide —
  https://raw.githubusercontent.com/SWE-bench/SWE-bench/main/docs/guides/evaluation.md
- ○ SWE-agent trajectories — https://swe-agent.com/latest/usage/trajectories/
- ○ Terminal-Bench 2.0 — https://www.tbench.ai/news/announcement-2-0
- ○ Terminal-Bench Leaderboard Integrity Update —
  https://www.tbench.ai/news/leaderboard-integrity-update
- ○ Agentless, arXiv:2407.01489 — https://arxiv.org/abs/2407.01489
- ○ MAGIS, arXiv:2403.17927 — https://arxiv.org/abs/2403.17927
- ○ Cost-of-Pass, arXiv:2504.13359 — https://arxiv.org/abs/2504.13359
- ○ HAL — https://hal.cs.princeton.edu/
- ○ RouteLLM — https://github.com/lm-sys/RouteLLM
- ○ FrugalGPT, arXiv:2305.05176 — https://arxiv.org/abs/2305.05176
- ○ DBOS — https://www.dbos.dev/
- ○ Restate — https://restate.dev/
- ○ LangGraph durable execution —
  https://docs.langchain.com/oss/python/langgraph/durable-execution
- ○ LangGraph time travel —
  https://docs.langchain.com/oss/python/langgraph/use-time-travel

### 多智能体与记忆

- ○ MAST, *Why Do Multi-Agent LLM Systems Fail?*, arXiv:2503.13657 —
  https://arxiv.org/abs/2503.13657
- ○ MemGPT, arXiv:2310.08560 — https://arxiv.org/abs/2310.08560
- ○ Mem0, arXiv:2504.19413 — https://arxiv.org/abs/2504.19413
- ○ Zep, arXiv:2501.13956 — https://arxiv.org/abs/2501.13956
- ○ LangMem conceptual guide —
  https://langchain-ai.github.io/langmem/concepts/conceptual_guide/
- ○ LoCoMo, arXiv:2402.17753 — https://arxiv.org/abs/2402.17753
- ○ LongMemEval, arXiv:2410.10813 — https://arxiv.org/abs/2410.10813
- ○ AgentPoison, arXiv:2407.12784 — https://arxiv.org/abs/2407.12784
- ○ MCP Specification 2025-11-25 — https://modelcontextprotocol.io/specification/2025-11-25
- ○ A2A Specification — https://a2a-protocol.org/latest/specification/
- ○ AG-UI — https://github.com/ag-ui-protocol/ag-ui
- ○ OpenHands SDK, arXiv:2511.03690 — https://arxiv.org/abs/2511.03690

---

## 8. 待补与未核实

- 2026 年的部分博客/榜单数字（Cursor harness、HAL 的 100× 成本换 1%、Terminal-Bench 4.1、
  SWE-agent 消融细节、OpenHands 78→30 errors/1k）来自代理检索，未逐条复核；
  本记录只在「做法」层面引用，接入前需回原文核对。
- OTel GenAI 仍标 Development，属性可能变化；接入前以官方仓库当前版本为准。
- 架构与评估两路的补充材料已合入本文；若与官方文档冲突，以官方文档为准。
- 云章侧的行号会随代码变动；实施前重新定位。
