# R5 实施记录（第二批）：我的作品——历史+资产展示层合并（2026-11-18）

对应 [REFACTOR-IMAGE-WORKFLOW-2026-11-17.md](REFACTOR-IMAGE-WORKFLOW-2026-11-17.md) §3
「历史 / 资产 → 我的作品：最近生成 / 收藏 / 导入等筛选」；R5 第一批（默认入口切换）见
[REFACTOR-R5-IMPLEMENTATION-2026-11-18.md](REFACTOR-R5-IMPLEMENTATION-2026-11-18.md)。

## 交付了什么

1. **统一数据适配器**（`lib/works-query.ts`，新增）：
   - 历史（`listHistory`/`searchHistory` → `toRecord`）→「最近生成」；
     资产（`loadAssets`，仅 image kind）→「导入素材」；
   - 同路径去重（历史图归档后两边都有）：保留历史条目、标题注明「已归档」；
   - 按创建时间倒序；**底层存储零改动**，操作按 source 分派回各自 API。
2. **WorksPage**（`pages/WorksPage.tsx`，新增）：
   - 筛选标签：全部 / 最近生成 / 导入素材；顶栏搜索词透传（历史走服务端搜索、
     资产本地过滤标题/提示词/路径）；
   - 4:3 图卡网格 + 来源徽标 + 比例/时间；点选卡片展开操作：
     打开 / 另存为… / 加入资产库（仅生成）/ 复用提示词；
   - 加载：effect 内 async + 搜索词 250ms 防抖（不触发 set-state-in-effect）；
   - 空态区分「还没有作品」与「无筛选结果」。
3. **导航**：素材库分区默认入口改「我的作品」（分区 id `history`→`works`）；
   历史/资产降为分区内标签（回退入口）；深链 `?module=history/assets` 不变。

## 改动（4 个新/改文件 + 2 装配）

| 文件 | 内容 |
| --- | --- |
| `lib/works-query.ts`（新增） | `loadWorks` / `WorkItem` / 去重与排序 |
| `pages/WorksPage.tsx`（新增） | 筛选/网格/条件操作/空态 |
| `lib/mock.ts` | `Module` 加 `"works"` |
| `lib/navigation.ts` | 素材库分区 id→`works`，默认进我的作品 |
| `App.tsx` | WorksPage import + 渲染分支（query/onReusePrompt 透传） |
| `Sidebar/BottomNav` | `works` 图标（Library/Clock，与 history 同族） |

## 关键取舍

- **收藏筛选暂缺**：历史/资产都没有收藏标记，方案 §3 的「收藏」筛等底层支持后接上
  （works-query 已按来源留位）；不无中生有。
- **不合并删除**：WorksPage 首版不提供删除（两套删除语义/确认方式不同），删除仍在
  历史/资产页做；避免一个按钮两种后果。
- **去重策略**：以路径为键；历史条目胜出（它的打开/另存/删除链路更完整）。

## 验证（本轮实际跑过）

| 检查 | 结果 |
| --- | --- |
| `npx tsc -b` | **exit 0** |
| `npx oxlint`（全量） | **0 errors / 93 warnings**（基线不变；WorksPage 0 警告） |
| `npm run build` | **exit 0** |
| 命令契约 | 前端 109 / 后端 114 全注册 |
| 文档链接 | 49 文件有效 |
| 受保护文件 | `regression.mjs` / `api-resources.ts` clean |

> **未做**：真浏览器/桌面走查（搜索合并、去重显示、来源徽标的实机确认）；
> 收藏；Rust `cargo build`；安装包。
