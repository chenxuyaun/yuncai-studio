# 对话中枢第一版：调研与复用决定（2026-11-21）

范围：`/dialogue` 普通对话稳定性（P0）、项目上下文（P0）、一个已存在的草稿动作闭环（P1）。
开发前按 [AGENTS.md](../AGENTS.md) 与 [.agents/rules/research-and-reuse.md](../.agents/rules/research-and-reuse.md) 走完「公开资料 → GitHub → 本地实现 → 决定」四步。

## 1. 用户目标与可验证结果

| 目标 | 可验证结果 |
| --- | --- |
| 不绑项目也能问 | 新用户进入 `/dialogue`，输入中文问题，消息逐步出现并渲染 Markdown，后端接收后输入框才清空 |
| 发送失败但原文不丢 | 模拟 `stream_start` 拒绝、上游中断，草稿仍在输入框，错误提示在输入框附近 |
| 不重复发 | 双击/超时重试/重连只产生一条用户消息（同一请求 ID 幂等） |
| 项目上下文可靠 | A 项目的对话切到 B 或通用对话后，历史摘要与引用不再带 A 的资料 |
| 一个草稿闭环 | 拒绝审批无写入；批准后真实读回；对话与重启后的作品列表都能打开同一份分镜草稿 |

## 2. 公开资料结论（先查官方/一手材料）

搜索词：`chat UI streaming lifecycle states`、`SSE resumable streams Last-Event-ID`、
`human-in-the-loop tool approval UX`、`useChat status stop resumeStream`、
`react-markdown streaming incomplete markdown`、`use-stick-to-bottom chat scroll`。

1. **流式回复应该是一个显式状态机，而不是若干布尔量。** 讨论把一次回复拆成 idle / 生成中 / 已停止 / 完成 / 失败，
   并强调「失败后保留已收到的部分」与「重试只重发用户这一轮」。参考：
   [Single-Turn State Machine for Reliable Chat UI Updates](https://www.educative.io/courses/engineering-reliable-state-logic-for-ai-features/single-turn-state-machine-idle-to-stale#The-six-states-and-their-UI-contracts)、
   [MUI Chat streaming lifecycle](https://github.com/mui/mui-x/blob/2822eee108e8f0bcba36969468eda0e8469aa023/docs/data/chat/core/examples/streaming-lifecycle/streaming-lifecycle.md)
   （`retry(messageId)` 会移除失败的助手消息、重发原始用户轮次）。
2. **断点恢复的标准做法是「按 seq 补洞」，不是重新生成。** 服务端持久化事件，客户端带最后看到的 seq / `Last-Event-ID`，
   重连只补发缺口；写入先落库再发布。参考：
   [gears-rust ADR 0027 stream resumability](https://github.com/constructorfabric/gears-rust/blob/fe9ed143a369d9e543e9655bf476a581d629cbe8/gears/chat-engine/docs/ADR/0027-stream-resumability.md)、
   [chatpack ADR 0006 SSE gap-fill](https://github.com/chddaniel/chatpack/blob/b950d0313fa7588f8e8d4887eeb81cd6aa0d5ca6/docs/decisions/0006-sse-gap-fill.md)、
   [AI 对话 SSE 断点续传实践](https://blog.csdn.net/weixin_28728279/article/details/170507165)。
   已知失败点：把「重连」实现成「重新发一轮」，会造成重复用户消息与重复计费。
3. **人工审批要作为对话里的一条消息，而不是模态框。** 审批卡说明目标、会写入什么；拒绝后不执行；重复确认只执行一次。
   参考：[FastMCP Approval](https://gofastmcp.com/docs/apps/providers/approval)、
   [ADK Human-in-the-Loop Card](https://pub.dev/documentation/flutter_adk/latest/flutter_adk/AdkHumanInTheLoopCard-class.html)。
   Vercel AI SDK 的 `addToolApprovalResponse` 也有一个已知坑：只更新最后一条消息导致更早的审批仍挂起
   （[vercel/ai#21193](https://github.com/vercel/ai/issues/21193)）——云章按「票据 ID」直接改对应消息，绕开这个坑。
4. **自动滚动必须可被用户上翻打断。** 常见实现是「贴底」容器：用户上翻即解除贴底，回到底部才恢复。
   参考：[use-stick-to-bottom](https://www.npmjs.com/package/use-stick-to-bottom/v/1.0.22)、
   [Omnigent 贴底开关](https://github.com/omnigent-ai/omnigent/pull/6658)。
5. **流式 Markdown 的已知断点**：未闭合代码围栏/粗体/表格会让渲染跳动，有团队专门做流式解析器（Streamdown），
   也有实现的处理是「只清洗尾部不完整的链接/标记，再交给 react-markdown」
   （[oni 的修复](https://www.cubic.dev/pr/onyx-dot-app/onyx/pull/10224)、
   [Streamdown 介绍](https://cloud.tencent.com.cn/developer/article/2582872)）。
   结论：先补「未闭合围栏」，其余交给 CommonMark 的「不完整即按字面」规则，不引入新渲染库。

## 3. GitHub 一手实现

- **DSH（本地参考源码 `explame/deepseek-harness`）**
  - `packages/client/ui-conversation/src/client/input/machine.ts`：每会话一个提交状态机；一条消息在 Host 接收前
    一直留在只读编辑器里，**只有接受后才清空**；拒绝或失败原样退回编辑；`release` 时 abort 在途请求。
    这正是「后端确认收到再清草稿」和「切换会话不串流」的现成参考。
  - `packages/client/ui-conversation/src/client/draft.ts`：草稿是有 schema 的快照（文本 + 引用 + 命令），
    解析失败就丢弃而不是半恢复。
  - `packages/client/ui-conversation/src/client/skeleton/InputBar.tsx`：失败时草稿留在输入机里，toast 报错误原因，
    停止与重试是两个动作。
- **Vercel AI SDK**（[`use-chat.ts`](https://github.com/vercel/ai/blob/main/packages/react/src/use-chat.ts)）：`status`
  （submitted/streaming/ready/error）、`stop()`、`resumeStream()`、`regenerate()` 分开；`resume: true` 时在页面重新可见时
  自动续流，并且「断线」与「重发」是两条路径。
- **react-markdown**（[readme](https://github.com/remarkjs/react-markdown)）：默认安全（不走 `dangerouslySetInnerHTML`），
  CommonMark + `remark-gfm` 覆盖表格/删除线/任务列表；自定义 `urlTransform` 是唯一的 XSS 面。

## 4. 云章已有能力与缺口

已有（本轮复用，不重写）：

- `saios_dialogue_*` 20 个 RPC，Tauri 命令与 HTTP Bridge 同名同参（本轮再次核对）；
- `DialogueMarkdown` 已用 react-markdown + remark-gfm，含 URL 白名单与图片屏蔽、流式补全代码围栏；
- 后端已有 `append_video_storyboard_draft` 等写入工具、审批票据、`verify_work_reopenable`、运行账本；
- 会话/草稿按会话存储（`yuncai:dialogue:draft:*`）、流事件 `seq` 去重与 thread/run 过滤。

缺口（本轮实施）：

| 缺口 | 做法（本轮已实施） |
| --- | --- |
| 中文输入法回车会发送 | `dialogue-input.ts` 的 `shouldSubmitOnEnter` + 输入框 composition 追踪；单测覆盖选字 Enter / Shift+Enter |
| 草稿在请求前就清空 | 收到 `stream_start` 回执后才清空；拒绝/断连/未知时保留原文，并在输入框上方给出下一步 |
| 重试会换请求 ID | `stableRequestId(threadId, text)`：同一会话同一段原文复用同一个 key；后端新增**接收台账**（`dialogue_idempotency.json`），在追加用户消息的同一请求里记账，覆盖「已接收、回执丢失」 |
| 停止只有一个词 | `stopUiText` 三档：只会请求后端（停止生成/已请求停止）/ 只能停止接收 / 后端已停止；停止后保留已收到的内容 |
| 重进页面看不到在跑的流 | 新增 `saios_dialogue_streams_active`（Tauri 与 HTTP 同名同参），进页与切回会话时续接；进程重启后回退到「已保存状态 + 状态未知 + 恢复入口」 |
| 错误只在页顶 | 输入框上方就近错误块，按「请求被拒绝 / 连接失败 / 模型失败 / 接收中断」给不同下一步 |
| 运行时技术信息占屏 | 页头只留当前模型与是否使用项目资料；模型/Skill/知识范围进「回答设置」，CPU、内存、网关进「技术信息」折叠区 |
| 布局在矮窗口挤压输入框 | 页面只滚消息框（不再 `scrollIntoView` 滚整页）；宽屏一屏锁定，窄屏把会话排到最前并占一屏 |
| 「重新生成」与重试混在一起 | 后端新增 `saios_dialogue_regenerate`（删除这条无副作用的回复 + 同一段用户原文重跑，不追加用户消息）；带审批/写入的回复拒绝重新生成 |

### 实现与验收

- 前端：`apps/studio/src/saios/pages/SaiosDialoguePage.tsx`、`dialogue/dialogue-input.ts`、`dialogue/DialogueContextBar.tsx`、`dialogue/DialogueMessageCards.tsx`、`saios.css`
- 后端：`apps/studio/src-tauri/src/dialogue_agent.rs`（接收台账、`streams_active`、票据错误码、状态文案去内部 token）、`http_bridge.rs`、`lib.rs`
- 验收脚本与假上游：`apps/studio/scripts/dialogue-acceptance.mjs`、`apps/studio/scripts/fake-chat-upstream.mjs`
- 结果与截图：[DIALOGUE-HUB-ACCEPTANCE-2026-11-21.md](./DIALOGUE-HUB-ACCEPTANCE-2026-11-21.md)

## 5. 第二轮补查（真实使用中发现的问题）

只针对本轮实测暴露的三个点补查，其余沿用第 2–4 节的结论。

### 5.1 作品弹层点「继续」后不关闭

- 公开资料：对话框/弹层里的操作按钮触发导航时应同时关闭自身；Radix 的做法是把操作包成 `Dialog.Close`，官方讨论给出的另一种做法是「受控弹层，在链接被点中时主动 close」——
  [radix-ui/primitives Discussion #1361](https://github.com/radix-ui/primitives/discussions/1361)、
  [WAI-ARIA Modal Dialog 实践](https://www.w3.org/TR/2019/WD-wai-aria-practices-1.2-20191218/examples/dialog-modal/dialog.html)（弹层内的功能按钮执行后应关闭弹层）。
- 云章现状：`HomeDashboard` 的「全部作品」是自绘的受控弹层（`worksViewOpen`），导航只调 `selectPage`。
- 决定：不引入 Radix Dialog，只在导航前关闭受控状态（复用现有实现，最小改动），并给绘画入口同样处理。

### 5.2 项目查询回答「没有资料」

- 公开资料结论：项目问答要「只引用实际读到的内容」，检索范围必须覆盖该媒介真正保存的字段，否则会退化成「没找到」或凭空推断。
- 云章现状：`search_project_materials` 对小说/漫画/知识有内容检索，对视频工程只匹配标题与副标题；且中文长问句被按空白/标点切成整段关键词，几乎不可能命中。
- 决定：为视频工程补 `scriptText/ideaInput` 检索；「盘点类」问句（哪些/有什么/列出/清单）在项目内返回作品清单与真实内容片段，仍然只限绑定项目、最多 8 条。没有采用向量库/重排，因为现有问题是「字段没读」，不是排序问题。

### 5.3 真实模型的规划 JSON 不符合约定

- 公开资料：结构化输出（JSON Schema/JSON mode）在不同供应商与兼容网关上的保证并不一致；
  [OpenAI structured outputs 文档](https://developers.openai.com/api/docs/guides/structured-outputs) 说明这类能力依赖模型与接口支持，兼容网关不保证同样的约束。
- 云章现状：`parse_llm_plan_json` 只接受顶层含 `intent` 的对象，失败即整体回退到本地规则；本地规则对「创建一份分镜草稿」不判为写任务。
- 决定：解析容忍被包裹一层的对象，并在错误里带原文开头便于审计；同时把「写动词 + 草稿类对象」补进本地兜底规则，规划提示补一条明确规则。没有引入 JSON Schema 严格模式（当前网关不保证支持）。

## 6. 响应延迟专项（2026-11-21 第二轮之后）

目标：普通聊天更快出现正文，同时不改变项目隔离、写入审批和停止行为。先测再改，测量脚本见 `apps/studio/scripts/dialogue-latency.mjs`。

### 6.1 公开资料：TTFT 与前置路由

- [OpenAI Latency optimization](https://developers.openai.com/zh-Hans/api/docs/guides/latency-optimization)：TTFT 是「发出请求到开始收到内容」；缩短提示词、流式返回、降低推理强度都会影响 TTFT。
- [elizaOS PR #15252（server TTFT）](https://github.com/elizaOS/eliza/pull/15252)：在模型前置工作之前就把 SSE 打开、先发一个 `thinking` 状态，并把 recall/embedding 与流式通道重叠；作者把「先把流打开、前置工作期间保持连接」列为首要改动。
- [Automatos 路由架构](https://github.com/AutomatosAI/automatos-ai/blob/287aebea7078f6af4905c8a417a841a7ff6e7811/docs/universal-router/routing-architecture.md)：明确的请求用「<1ms 的属性检查」直接路由，只有拿不准时才走更重的判断；重复请求可缓存路由结果。
- [aiq Intent classifier](https://raw.githubusercontent.com/cdgamarose-nv/aiq/251aa2852b2b8cea500d729d40fe90fb7c90885a/docs/source/architecture/agents/intent-classifier.md)：把意图与深度合并在一次 LLM 调用里，避免为每个请求多付一次往返；能即时回答的元问题直接回。
- 结论：**先出状态、能规则判定的就不要先调一次模型**；但涉及项目检索/写入的请求仍需要规划来选择工具与参数。

### 6.2 云章现有实现对照

- `dialogue_agent_send_stream_start` 立即返回 `streamId`，随后在后台线程里：`plan_intent_with_llm`（阻塞，一次完整的 chat completion）→ 按 intent 走只读工具/审批/流式回复。
- 也就是说，**每条消息都要先付一次规划往返**，哪怕它只是「用三句话解释景别」。真实网关下这次规划实测 5–16s，正好压在首段正文之前。
- 本地 DSH 参考实现（`explame/deepseek-harness`）没有在流式回复前加一次独立的路由模型调用：消息被 Host 接收后直接进入该轮模型流，工具/审批在流内发生。这与 6.1 的结论一致。
- 现有 `classify_intent` 已经能确定性地判定 `direct_qa`（无项目/写入/核验关键词），`direct_qa` 分支本身不读项目资料、不写作品，因此可以安全跳过规划。

### 6.3 决定

- 只对「本地规则判定 direct_qa 且问句明确」的消息跳过规划（`should_skip_intent_planning`），直接进入现有流式回复；其余（项目查询、明确写入、核验、未绑定却要查资料、含糊请求）照旧走规划。
- 不引入新的路由依赖/缓存/向量库；复用现有 `classify_intent` 和流式接口，改动集中在一处判断 + 一条 checkpoint（`llm_plan_skipped`）。
- 顺手补齐 `inspect_work_summary` 对视频工程只给「0 个镜头片段」、不给脚本的问题，避免规划选中该工具时项目查询答不出脚本内容。
- 验证方法：同一组输入在改动前后各跑 `dialogue-latency.mjs`（ack/规划/firstDelta/firstContent/done + 思考与正文分开计数），再做四类路由检查（未绑定查资料、已绑定查询、明确写入、含糊请求）和 33 项回归；停止分「首字前」与「收到正文后」两种。


