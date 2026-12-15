# R2 实施记录：真实图片工作区（2026-11-17）

对应 [REFACTOR-IMAGE-WORKFLOW-2026-11-17.md](REFACTOR-IMAGE-WORKFLOW-2026-11-17.md) §7 R2：
**统一工作区、项目草稿、生成意图、共享图片执行服务、当前任务状态、作品预览与导出**。
退出条件是「生成 → 修改 → 导出」一条完整路径在现有后端上走通；真实付费生成仍按方案只在明确授权后验证。

## 怎么用

浏览器预览或桌面版打开：**`?module=workspace`**（例如 `http://localhost:5173/?module=workspace`）。
与 R1 原型同规矩：**不占主导航，只能深链进入**；创作台/画布/历史等旧页面行为零改动（R5 才切默认入口）。

## 交付了什么

- 稳定 `ProjectId` 的项目身份与索引（manifest + 自动建项目 + 可改名，最近项目记忆）；
- 按 projectId 持久化的**草稿**（提示词/参数/引用列表/修改父锚点，重启恢复）；
- `GenerationIntent` 单一权威快照：主按钮文字、当前操作说明、费用摘要、提交 payload **全部从同一 intent 派生**（U01 的类型级堵死）；
- 应用级单例执行服务：intent 化提交、多参考图、幂等 requestId、轮询对账、超时停止跟踪、防重复下单；
- 结果区：单图大预览 + 版本卡流 / 2–4 张对比视图 / 按需版本侧栏（一次只开一类）；
- 修改链：点「继续修改」→ 该版本成为参考 → 新版本记录 `parentRevisionId`（原图始终可访问）；
- 导出：`pickSavePath` + `saveAs` 复制，失败保留作品与全部状态；
- 后台活动计数与「继续跟踪」跨切页/重启持续（服务为应用级单例，App 根部 Provider 激活）。

## 改动（14 个新文件 + 3 个装配文件；旧页面零改动）

| 文件 | 作用 |
| --- | --- |
| `lib/workspace/project.model.ts`（新增） | `ProjectId`（`wsp-*` 不可变）+ manifest 索引 `<dataDir>/workspace/projects.json`（schemaVersion 1，坏数据宽松解析）；自动命名不弹表单；改名只动显示名。 |
| `lib/workspace/intent.model.ts`（新增） | `GenerationIntent` 与全部派生纯函数：`buildIntent`（模式由引用列表唯一推导）、`toSubmitPayload`（payload 唯一实现）、`primaryLabel`/`describeRefState`/`costSummary`（显示派生）、`validateIntent`、`renewRequestId`。零运行时依赖，可直接单测。 |
| `lib/workspace/revision.model.ts`（新增） | 版本记录 + 父指针 + 持久化（`<dataDir>/workspace/<projectId>.revisions.json`）；损坏备份 `.bak`；trim 只丢已落定。`TurnJob` 形状复用 studioTurns（nodeId 暂恒 null，留给 R3/R4 画布视图引用）。 |
| `lib/workspace/draft.store.ts`（新增） | 草稿 localStorage 按 projectId；refs 是唯一权威引用列表（**没有固定基准第二优先级**）；坏数据逐字段回退。 |
| `lib/workspace/generation.service.ts`（新增） | 共享执行服务单例（口径与 studioJobTracker 同构）：attach 按项目加载→对账→轮询；submit 防重复（submitting + 未落定拒绝）；重试先对账再确认；取消按 job_capabilities 如实。**不做画布落点**（结果从 jobs[].path 渲染）。 |
| `hooks/use-workspace.hook.ts`（新增） | React 绑定：项目解析（最近使用→最新→自动新建）、草稿恢复/保存、provider 快照、intent 构建、引用增删（清空引用同步清父锚点）。 |
| `components/workspace/workspace-top-bar.component.tsx`（新增） | 项目名（点击改名）/ 保存状态 / 服务标签 / 后台活动 / 导出。 |
| `components/workspace/workspace-composer.component.tsx`（新增） | 参考缩略图 chips（可移除）+ 参数 chips（复用 StudioParamChips）+ 当前操作说明 + 44px 主按钮（intent 派生「生成/修改」）。 |
| `components/workspace/workspace-revision-card.component.tsx`（新增） | 版本卡：占位卡就地等待（排队/运行/取消）、完成图选择/加入对比、失败错误 + 重新生成、停止跟踪 → 继续跟踪。 |
| `components/workspace/workspace-empty-state.component.tsx`（新增） | 三个直接入口（描述生成/上传图片修改/找个灵感）+ 示例描述。 |
| `components/workspace/workspace-compare-view.component.tsx`（新增） | 2–4 张并排（窄屏竖排）、适配显示不裁切、每张可直接「选中继续修改/导出」。 |
| `components/workspace/workspace-versions-panel.component.tsx`（新增） | 版本链侧栏：新到旧、↳ 改自上一版、点回看任意版本。 |
| `components/workspace/workspace-generation-provider.component.tsx`（新增） | App 根部激活服务单例（与 StudioJobTrackerProvider 同模式）。 |
| `pages/WorkspacePage.tsx`（新增） | 页面壳：视图切换/单图大预览/对比/侧栏/导出动作/提示条。 |
| `lib/mock.ts` / `lib/navigation.ts` / `App.tsx`（装配） | `Module` 加 `"workspace"`；`WORKSPACE_PAGE` 入白名单不进 `SECTIONS`；lazy 懒加载 + 渲染分支 + Provider。 |

## 关键取舍

- **新服务与旧 tracker 并存**：R2 不动旧创作台；两者共用同一套后端命令（`submit_job`/`poll_jobs`/`query_jobs`）但文档文件互不相干，R4 迁移时以本服务为权威写入方收口。重复的轮询/对账骨架是有意的隔离代价。
- **「已保存」只反映版本链落盘**：草稿写 localStorage（静默失败），版本链写失败如实进顶栏「保存失败」。
- **导出未做格式转换**：另存即复制原件（与 saveAs 现有能力一致），格式/范围选择留 R3。
- **a11y 修正**：带可见文字的按钮不再用长 title 覆盖可访问名（走查中实测发现）。

## 验证（本轮实际跑过）

| 检查 | 结果 |
| --- | --- |
| `npx tsc -b` | **exit 0** |
| `npx oxlint`（全量） | **0 errors**；warnings 与基线一致（93，未新增） |
| `npm run build` | **exit 0**；`WorkspacePage-*.js` 独立 chunk 32.7KB（gzip 9.8KB），首屏不加载 |
| R2 契约断言（`.zcode/r2-contract.mjs`，可复跑） | 全过：intent 模式推导/payload 同源/校验/幂等键/草稿回退与隔离/坏 JSON/schemaVersion 闸/.bak 备份/trim 保进行中/深链白名单不占导航/懒加载/旧分支保留/无 `.exec(` |
| `node scripts/check-commands.mjs` | 前端 109 / 后端 114 全注册，exit 0 |
| `node scripts/check-new-command-params.mjs` | 6 条参数契约一致 |
| **真浏览器走查**（vite + IAB，`?module=workspace`） | 空态三入口/自动建项目（创作 2026-11-17 HH:mm）/改张数→费用摘要同步/输入提示词/提交→预览模式如实报错 + 失败版本卡 + 重新生成/**刷新后草稿与参数恢复**/对比视图提示/版本侧栏开合 |

> **浏览器预览的既定边界**：无 Tauri 后端时版本链不落盘（刷新后失败记录消失、结果不可见），
> 与旧创作台 demo 模式同口径；桌面版才持久化。
> **未做**：Rust 侧 0 改动（不需要）；`npm run verify` E2E 未跑（studio 无对应冒烟脚本，走查靠上面真浏览器完成）；真实付费生成未验证（按方案需明确授权）；R1 原型八态的用户走查仍待用户完成（本批按「不能停」指令直接推进 R2）。

## 未做（按方案属于后续批次）

- R3：灵感抽屉（提示词/模板接入同一数据源）、统一作品/素材选择器、生成产物自动进「我的作品」的前台视图、画布视图接入（自由画布 tab）；
- R4：旧画布/轮次迁移为 legacy 项目、`A/B` 项目切换对账收口、旧深链适配；
- R5：默认入口切换、旧界面回退开关、分辨率/缩放全量走查。
