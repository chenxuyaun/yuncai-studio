# 资源集合与外部能力（路线与实现）

> 面向：资源页（**素材 / 能力 / 参考资料**三组）、我的提示词、MCP、扩展。
> 状态：**批次①②③④⑤ 全部交付并线上验收**（最新 ⑤ = 内置包目录 + 提示词一处搜，2026-10-08）。
> ⚠️ **2026-10-10 入口收敛**：资源页已从「提示词 / 技能 / 流程 / 外部能力」四组重组为
> **素材 / 能力 / 参考资料**三组（提示词三处入口并成一个搜索与收藏入口；「流程」组整组删除；
> 392 张未接入手绘卡从页面撤下、资产未删）。下面「批次①」的资源页四组描述是当时的形态，
> 现状见 `docs/PROGRESS.md` 与 `docs/FEATURE-INVENTORY.md` 第十节。

## 地基决策（定死，不再讨论）

| # | 事项 | 决定 |
|---|---|---|
| 1 | 资源归口 | 四组：**提示词 / 技能 / 流程 / 外部能力**（MCP + 服务商 + 扩展） |
| 2 | 我的提示词 | owner 级记录 kind `prompts`，照 memories 的四层范式（存储→服务→路由→屏幕） |
| 3 | MCP 传输 | **HTTP 必须过 `createGuardedFetch`**（否则 SDK 裸 fetch 绕过出站闸门）；**stdio 只允许跑在 Docker 容器里**（`docker run -i`，不打破「唯一可启动宿主进程是 Docker」这条不变量），Docker 不可用即明确报不可用、不做裸宿主机回退 |
| 4 | 带代码的扩展 | 代码只能经 MCP 通道进入（HTTP 或容器内 stdio）；**服务端不内联执行用户 JS**，不新造第二套沙箱 |
| 5 | 诚实标注 | 没用上的资产（封面模板/排版预设/装潢主题等）在页面上如实标「尚未接入」，不摆点不动的按钮 |

## 批次与状态

### ① 资源页 + 我的提示词 —— 已交付（3da4273）

**资源页**（`apps/mobile/src/resources.tsx`，Section `resources`，底栏「资源」）四组：

- **提示词**：我的提示词 + 内置 26 条模板/共享块（`AssetLibrary` 新增 `only` 参数按组内嵌）。
- **技能**：handraw 手绘漫画技能（278 风格 / 120 版式 / 30 色）标「漫画在用」并提供「去画一本」；
  其余内置资产在对话侧可用（`list_prompt_templates` / `render_prompt`）。
- **流程**：漫画 / 文档 / 看页面 / 调研 / 邮件五张流程卡（写清输入产出，点「发起」到对应入口）。
- **外部能力**：服务商（可用，跳配置）、MCP 与扩展（标「规划中」）。

原「应用」页底部的内置资产库已迁入资源页（一处就好）。

**我的提示词**：

- 存储：`records(owner, kind="prompts")`；`AgentSavedPrompt{id,name,body,tags,source,createdAt,updatedAt}`。
- 服务：`AgentService.savePrompt / listPrompts / forgetPrompt`；**同名同文幂等**（内容 hash 即 id），
  带 `id` 的保存是更新；快照 `AgentWorkspace.prompts` 让界面 3 秒轮询自动出现。
- 路由：`GET /api/agent/prompts`、`POST /api/agent/prompts`、`POST /api/agent/prompts/:id/forget`。
- 对话：新工具 **`save_prompt`**（「把这段存成我的提示词，叫××」）；`list_prompt_templates`
  合并内置+我的（`source: builtin | mine`），`render_prompt` 支持我的 id 或名字（正文原样返回，无槽位）。
- 界面：`apps/mobile/src/prompts.tsx`（列表/新建/编辑/删除 + 「用它开一段对话」预填发送）；
  对话里的 `save_prompt` 结果卡片可一键跳到资源页。

### ② 资源可用化 —— 已交付（5f6630c）
提示词预填（已随①落地）；handraw 风格卡「用它画一本」跳漫画并预选；封面模板接入漫画封面
（`comicRequestSchema` 加可选 `coverTemplateId`）；排版/装潢类如实标注未接入的原因。

### ③ MCP（HTTP + 容器内 stdio）—— 已交付（b987210）
依赖显式声明 `@ai-sdk/mcp` + `@modelcontextprotocol/sdk`（已随 CopilotKit 传递安装）；
kind `mcp-servers`（token/env 走 AES-GCM 信封）；`/api/mcp` CRUD + `probe`；
`conversation.ts` 自建 `mcpClients`（HTTP 注入 guarded fetch；stdio 走
`docker run -i --rm --network bridge --read-only --tmpfs /tmp --memory 512m --pids-limit 128` + env 白名单），
工具名 `mcp__<server>__<tool>`；**stdio 容器内网络出口不受 net-guard 约束**（如实写进 UI 与文档）。

### ④ 扩展（声明式包 + 经 MCP 的代码）—— 已交付（b987210 前后）
包格式 `{name, version, prompts[], providers[]?, mcpServers[]?}`；导入=校验→落 kind `extensions`
（记来源）→内容装进对应集合；卸载连带清理。

### ⑤ 资源可用化之二：内置包目录 + 提示词一处搜 —— 已交付（2026-10-08）
`packages/domain/src/extension-packs.ts` 三份随包发布的内置包（小说创作/公众号运营/漫画分镜，
**只装提示词、零凭据**）；服务端 `GET /api/extensions/catalog`（只读、不落库）连包体一起读出，
界面在粘贴框上方列卡片、点「装上」走**同一条** `POST /api/extensions`（不新造导入通道）。
资源页提示词组加**来源筛选（全部/我的/内置）**与搜索时的**「我的 N 条 · 内置 M 条」**分段计数 ——
**只统一视图，不合并数据**（内置库仍在服务端、绝不进客户端包）。线上真机走查通过
（API 19/19 `.zcode/e2e-resources-b5.mjs` + IAB 一键装/一处搜/卸载）。

## 若干实现注意

- `AssetLibrary`（`apps/mobile/src/assets.tsx`）在资源页里按组内嵌：单组时隐藏组 chips。
- 提示词工具的 `{ error }` 契约：拒绝要在工具结果里回来，不能抛断整轮（见 `engine/prompts.ts` 注释）。
- 系统提示词已把残留的 "You are Moupian" 改为「云章」，并补了「我的提示词」一段（存的是给人用的材料，不是给模型自己的指令）。
