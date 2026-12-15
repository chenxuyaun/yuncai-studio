# 术语表（概念索引）

> 术语 → 一句话定义 → 原始出处。定义只给「够认出它」的最小语义，完整语义读原文行。
> [[source: raw/README.md#L1]]

## A

- **AI Mock（CopilotKit AI Mock）** —— demo 录制用的假模型：真跑 CopilotKit agent 与 `browse_web`
  工具、真等工具结果，只是剧本化模型响应。 [[source: raw/DEMO.md#L13]]
- **Apps** —— 编辑 Agent 名字、语气、记忆的入口；目标/跟踪/产物在聊天外仍可用。
  [[source: raw/EXPERIENCE.md#L18]]

## C

- **Composer（输入胶囊）** —— 主输入控件：发送箭头在回复期间原位变停止方块，停止保留草稿。
  [[source: raw/EXPERIENCE.md#L8]] [[source: raw/DEMO.md#L57]]
- **Connectors** —— 可搜索的能力/状态目录（Google 连接、浏览器 worker）；Plaid/健康/社交等未接。
  [[source: raw/FEATURES.md#L16]]

## D

- **Docker 工作区** —— 已移除（2026-10-10 功能裁剪）：现在没有终端/文件系统工作区，
  Docker 不变量只剩 stdio MCP 传输承载。 [[source: raw/FEATURES.md#L19]] [[source: raw/EXPERIENCE.md#L26]]

## G

- **Guarded fetch（createGuardedFetch）** —— MCP HTTP 的出站闸门；SDK 裸 fetch 会绕过它，禁止。
  [[source: raw/RESOURCES-ROADMAP.md#L16]]

## M

- **MCP stdio 容器化** —— stdio 传输只许 `docker run -i` 容器内跑；容器网络出口不受 net-guard 约束
  （如实标注）。 [[source: raw/RESOURCES-ROADMAP.md#L16]] [[source: raw/RESOURCES-ROADMAP.md#L53]]
- **谋篇（Moupian）** —— 本 fork 的产品名；上游是 CopilotKit/OpenMuse，品牌与吉祥物仍是上游资产。
  [[source: raw/README.md#L1]] [[source: raw/DEMO.md#L3]] [[source: raw/EXPERIENCE.md#L22]]

## O

- **OpenBot** —— 目前禁用的适配器（协议/身份测试钉住）；会话桥、例程、computer 后端未接。
  [[source: raw/FEATURES.md#L17]]
- **OpenMuse 🪁** —— 上游品牌；现有 demo 录制带此品牌，展示前需重录。 [[source: raw/DEMO.md#L3]]

## Q

- **队列（follow-up queue）** —— 打开应用内的可见队列，按序执行；停止回复=暂停（不是取消委派任务），
  「Send queued messages」恢复。 [[source: raw/EXPERIENCE.md#L9]] [[source: raw/EXPERIENCE.md#L10]]

## S

- **SceneSpec** —— 场景工坊的 zod 校验数据契约：模型只写数据不写代码；seed 服务端决定。
  [[source: raw/SCENE-STUDIO.md#L7]] [[source: raw/SCENE-STUDIO.md#L14]] [[source: raw/SCENE-STUDIO.md#L53]]
- **星尘（Stardust）** —— `THREE.Points` 粒子沿向量场流动；**不是**梵高笔触（界面上如实叫法）。
  [[source: raw/SCENE-STUDIO.md#L44]] [[source: raw/SCENE-STUDIO.md#L81]]
- **水豚吉祥物（capybara）** —— 上游 OpenMuse 的 tan 色资产，随 fork 原样打包未改。
  [[source: raw/EXPERIENCE.md#L22]] [[source: raw/DEMO.md#L115]]

## T

- **Take control（接管）** —— 打开该会话浏览器实时控制台的交互；demo 桌面/手机故事都有此环节。
  [[source: raw/DEMO.md#L30]] [[source: raw/DEMO.md#L49]]

## W

- **我的提示词（prompts records）** —— owner 级 `kind="prompts"` 记录，内容 hash 即 id、同名同文幂等；
  是给人用的材料，不是给模型的指令。 [[source: raw/RESOURCES-ROADMAP.md#L15]] [[source: raw/RESOURCES-ROADMAP.md#L36]] [[source: raw/RESOURCES-ROADMAP.md#L72]]
