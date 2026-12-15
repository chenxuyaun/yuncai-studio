# R5 实施记录（第一批）：默认入口切换与回退入口（2026-11-18）

对应 [REFACTOR-IMAGE-WORKFLOW-2026-11-17.md](REFACTOR-IMAGE-WORKFLOW-2026-11-17.md) §7 R5
「默认入口切换、旧界面回退开关」的第一部分；实机走查、性能优化与发布仍是后续。

## 交付了什么

1. **「创作」分区默认进工作区**（`lib/navigation.ts`）：
   - 分区 `studio` 改为 `workspace`（label「创作」），子页 = 工作区 + 旧创作台；
   - 点侧栏/底部导航「创作」→ 默认进**新工作区**；
   - 旧创作台降为分区内第二标签「旧创作台」（**回退开关**：随时可切回旧界面）；
   - `?module=studio` 等全部旧深链不变（浏览器 E2E 不受影响）。
2. **应用首开默认页**：空 `?module=` 从历史页改为**工作区**（`parseModuleParam`）；
   非法深链仍回退历史页（有效且熟悉的入口，行为不变）。
3. **跨页流程统一进工作区**（`App.tsx` 8 处 `setModule("studio")` → `"workspace"`）：
   - 历史「复用提示词」、资产「使用提示词」、图库「设为参考 / 打开助理」、
     提示词页与全局 PromptDrawer「使用」、拖图入窗、首次使用跳转；
   - **WorkspacePage 接外部注入**（与旧 StudioPage 同契约：`initialPrompt` / `initialSource`
     + consume 回调），灵感填入/参考带入在工作区就位。
4. 图标：Sidebar/BottomNav 的 `workspace` 用 `Sparkles`。

## 改动（7 个文件）

| 文件 | 内容 |
| --- | --- |
| `lib/navigation.ts` | SECTIONS[0] = workspace 分区（工作区+旧创作台）；首开默认 workspace |
| `pages/WorkspacePage.tsx` | props 注入（initialPrompt/initialSource），ready 后一次性消费 |
| `App.tsx` | workspace 传注入 props；8 处跨页跳转改 workspace |
| `components/Sidebar.tsx` | workspace: Sparkles 图标 |
| `components/BottomNav.tsx` | 同上 |

## 回退路径（方案 R5 的「旧界面回退开关」）

- 导航「创作」分区 → 第二标签「旧创作台」：完整旧界面（旧时间线 + 画布）随时可用；
- 深链 `?module=studio` / `?module=canvas` 不变；
- 未迁移的数据走 R4 复制派生迁移，旧文件未动，可删 `workspace/` 目录整体回退。

## 验证（本轮实际跑过）

| 检查 | 结果 |
| --- | --- |
| `npx tsc -b` | **exit 0** |
| `npx oxlint`（全量） | **0 errors / 93 warnings**（基线不变） |
| `npm run build` | **exit 0** |
| section 逻辑纯函数核对 | workspace→创作、studio→创作分区、canvas→画布、未知→原值，全过 |
| `node scripts/check-commands.mjs` 等 | 前端 109/后端 114；参数契约一致；链接 48 文件有效 |
| 受保护文件 | `regression.mjs` / `api-resources.ts` clean |

> **未做**：作品筛选 IA（我的作品页面级汇总，方案 §3，属 R5 后半）、
> 实机走查（窄屏/高DPI/失败恢复/性能）、Rust `cargo build`、安装包发布。
> 「旧创作台」标签名与分区文案需用户实机确认后微调。
