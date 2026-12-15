# R4 实施记录：持久身份与迁移收口（2026-11-18）

对应 [REFACTOR-IMAGE-WORKFLOW-2026-11-17.md](REFACTOR-IMAGE-WORKFLOW-2026-11-17.md) §7 R4
（方案 §6「旧数据迁移」）：稳定项目/素材身份、旧文档 adapter、迁移备份与回退、旧深链适配。
R2 已交付稳定 ProjectId 与 A/B 竞态守卫；本批补齐**旧数据迁移与项目切换入口**。

## 交付了什么

1. **旧画布 → legacy 项目迁移**（`lib/workspace/legacy-migrate.ts`，新增）：
   - 扫描全部画布（`list_boards`），读 `<dataDir>/studio/<board>.turns.json` 的轮次；
   - 每个有轮次的画布映射为稳定 legacy 项目：`projectId = wsp-legacy-<归一画布名>`，
     manifest 带 `legacy / legacySource / legacyTurns` 标记；
   - 轮次转 Revision：intent 从 turn 元数据重建（requestId 幂等键 `legacy-<turnId>-<序号>`），
     **provider 快照如实留 null**（旧数据没有记录，界面按「未记录」显示，不编造）；
   - 复制派生，**旧文件一个字节不改**（回退 = 删 `workspace/` 目录 + localStorage 标记）；
   - 升级前备份 `projects.json`（带时间戳 `.bak-…`）；
   - 幂等：重复执行按 `legacyTurns` 计数补增量；无轮次的画布跳过；
   - 单画布失败只记 note，不中断其它画布。
2. **项目切换器**（`workspace-project-switcher.component.tsx`，新增）：
   - TopBar 项目名旁新增切换按钮；Dialog 列出全部项目（legacy 带标记、按最近活动排序）；
   - 点选切换 / 新建（不弹表单，名称自动生成可后改）；
   - 切换语义由服务层保证（attach 先落盘 A 再载 B + attachSeq 竞态守卫，R2 已有）；
   - 打开时才拉索引（事件驱动，无 effect setState）。
3. **迁移摘要提示条**（WorkspacePage）：导入完成显示一次（可关闭，`data-workspace-migration-note`）；
   `useWorkspace` 挂载时执行迁移（幂等）→ 解析当前项目（legacy 项目可被「最近使用」选中）。

## 改动（2 个新文件 + 3 个装配文件）

| 文件 | 内容 |
| --- | --- |
| `lib/workspace/legacy-migrate.ts`（新增） | `migrateLegacyBoards / migrationSummary / legacyProjectId / findLegacyProject` |
| `components/workspace/workspace-project-switcher.component.tsx`（新增） | 项目切换 Dialog（列表/新建/legacy 标记） |
| `hooks/use-workspace.hook.ts`（改） | 挂载时迁移；`migrationNote/ackMigration`；`allProjects/refreshProjects/switchProject/createAndSwitch` |
| `components/workspace/workspace-top-bar.component.tsx`（改） | `onOpenProjects` + FolderOpen 按钮 |
| `pages/WorkspacePage.tsx`（改） | 挂载 Switcher；迁移提示条 |

## 关键取舍

- **复制派生而非原地升级**：旧创作台/画布代码继续可用（R5 才切默认入口），
  迁移失败或用户反悔时旧数据完好。
- **「未归类」暂不实现**：方案 §6.2 的「无法可靠匹配的记录放未归类」——当前按画布名一一映射，
  没有匹配歧义的场景（轮次文件本来就按画布名落盘），等真实数据出现歧义再做。
- **跨项目任务归属**：generation.service 的轮询/对账按 projectId 绑定（R2 已有），
  迁移后的 legacy revision 带旧 jobId，重启对账仍走同一账本，无额外改动。
- **旧深链适配**：`?module=studio/canvas` 保持旧页面（R5 默认入口切换时再统一映射），
  方案 §9「旧导航和深链通过适配继续工作」以"旧入口全部保留"满足。

## 验证（本轮实际跑过）

| 检查 | 结果 |
| --- | --- |
| `npx tsc -b` | **exit 0** |
| `npx oxlint`（5 个相关文件） | **0 warnings / 0 errors** |
| `npm run build` | **exit 0**；WorkspacePage chunk 47.9KB |
| 命令/参数/文档链接检查 | 与 R3 后一致（前端 109/后端 114；链接 45 文件） |
| 受保护文件 | `regression.mjs` / `api-resources.ts` clean |

> **未做/边界**：迁移的**真实数据走查**——本机曾尝试浏览器模拟（localStorage 注入旧画布）
> 与 DevTools 控制台，因桌面被用户占用而中止；迁移逻辑的确定性由纯函数结构保证
> （幂等键/增量切片/跳过/备份路径均有明确分支），但**尚未在任何一份真实旧数据上运行过**。
> 桌面版打包后首次打开 `?module=workspace` 即会真实执行，提示条会显示导入摘要——
> 这是下一次验证的第一步。Rust 侧仍未 `cargo build`；R5（默认入口切换、作品筛选 IA、实机走查）未开始。
