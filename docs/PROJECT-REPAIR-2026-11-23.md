# 云章全项目修复记录（2026-11-23）

> 本文件随修复推进持续更新。证据等级只有三种：**代码已实现**、**无界面验证通过**、**真实窗口已验**。
> 构建或单测通过只代表该项检查通过，不代表真实窗口验收完成。

## 0. 开工基线

| 项目 | 上轮记录 | 本轮复核 |
| --- | --- | --- |
| 前端单测 | 145 通过 | 待本轮全量重跑 |
| Node 无界面回归 | 328 通过 | 待本轮全量重跑 |
| Studio Rust 单测 | 208 通过 / 8 忽略 | 待本轮全量重跑 |
| `saios_server` 编译 | 通过 | `cargo check -p yuncai-studio --bin saios_server --locked` 通过 |
| 全 Rust 工作区编译 | 失败：图像生成/编辑四处缺任务字段 | **已修复**：`cargo check --workspace --locked` 退出 0 |
| Lint | 0 错误 / 71 警告 | 待本轮重跑 |
| 已复现问题 | PPT 写入失败误报保存、迁移丢旧稿、第 41 个工程挤掉旧稿、原生绑定作品解除归档回原项目 | 本轮逐项补回归 |

### 工作区说明

`git status` 显示大量未跟踪的正式实现（`apps/studio/src/saios/`、`src-tauri/src/http_bridge.rs`、`src/core/works/`、`HomeDashboard.tsx` 等）与本地验证脚本。它们按当前正式实现对待，只做限定范围修改，不做目录级覆盖、清理或格式化。`target/`、`.tmp/`、`debug.log`、`deliverables/`、`target-review/` 视为本地构建/验证产物，不纳入源码提交。

## 1. 调研与复用（P0 范围）

### 用户目标与验收

- PPT 草稿在写入失败、配额耗尽、JSON 损坏、迁移中断时都可找回；第 41 个工程不挤掉旧工程。
- 本地媒体入口只暴露图片/音视频；工程库、配置、`.rpc-token` 不可通过 HTTP/asset 读取。
- 全 Rust 工作区可编译。
- 作品归属区分「未设置 / 显式未归档 / 绑定项目」，刷新和重启后保持最后一次选择。

### 公开资料结论

| 主题 | 结论 | 来源 |
| --- | --- | --- |
| localStorage 写失败 | `setItem` 超配额会抛 `QuotaExceededError`；只包一层 try/catch 会出现「界面已更新、存储没写」。应区分禁用/配额/序列化失败，写入后回读核验，失败保留内存态并提供重试或备份。 | [当 localStorage 写入失败](https://cloud.tencent.cn/developer/article/2756051)、[localStorage 使用边界](https://bbs.huaweicloud.com/blogs/523075) |
| Tauri 资产协议 | `app.security.assetProtocol.scope` 是路径白名单；官方明确警告「高权限 scope 需极端谨慎」。运行时可用 `asset_protocol_scope().allow_directory()` 追加受控目录。 | [Tauri Asset protocol scope](https://tauri.app/security/asset-protocol/) |
| Tauri 权限 | 最小权限 + scope 收敛；禁止把整个数据根交给 WebView。 | [Tauri v2 Capabilities](https://github.com/midudev/autoskills/blob/46f50bab19243618547c46ae085ba30906332e0b/packages/autoskills/skills-registry/tauri-v2/references/capabilities-reference.md) |

### GitHub 检索

检索词：`localstorage quota`、`tauri asset protocol`、`tauri single instance`。实际查看的候选：

| 候选 | 许可 | 结论 |
| --- | --- | --- |
| [tauri-apps/tauri](https://github.com/tauri-apps/tauri) | Apache-2.0 | 直接采用官方 asset protocol + 运行时 scope API，不自研协议。 |
| [tauri-apps/plugins-workspace](https://github.com/tauri-apps/plugins-workspace) | Apache-2.0 | 单实例/存储插件的官方实现；本轮先用现有 `store_lock` + 文件锁思路，不新增依赖。 |
| localStorage 配额示例仓库 | 多为无许可证小仓库 | 只作失败模式参考，不复制代码；事务式写入按本地存储层自研（约 300 行）。 |

### 云章已有能力与缺口

| 已有 | 缺口 | 决定 |
| --- | --- | --- |
| `toolkit-storage.ts` 已有 schema、多工程、版本、迁移骨架 | 读失败当空库、写失败吞掉、迁移先删旧键、上限切片淘汰 | 局部改造为「可失败 + 可核验 + 不淘汰」 |
| `http_bridge.rs` 已有回环 Origin 围栏、RPC 令牌、Range | 资产根含整个 `saios/`；非媒体扩展名可读；Tauri scope 是整个数据根 | 收敛媒体根 + 扩展名白名单 + 运行时 scope |
| `project-work.model.ts` 已有本地映射 + 后端链接 + 稳定 workKey | 无「显式未归档」表示；后端链接覆盖本地；项目列表失败时误判 | 增加墓碑集合、本地优先合并、项目列表不可读时跳过校验 |
| `work-adapters.ts` 已有 12 类媒介并行加载 + 单域错误 | 归属解析无墓碑、项目列表失败时全变未归档 | 传墓碑 + `knownProjectIds=null` |

## 2. 修复清单

### P0-1 PPT 保存、迁移与数量上限

- 定位：`apps/studio/src/saios/pages/toolkit/toolkit-storage.ts`、`ToolkitPresentationTool.tsx`、`toolkit-pptx.ts`
- 复核：已复现「写入失败仍提示保存」「迁移先删旧键」「第 41 个切片淘汰第 1 个」
- 改动：
  - 读失败分 `unavailable / unreadable / corrupt / partial`，损坏原始 JSON 备份到 `yuncai.presentation.recovery.v1`，不再当空库覆盖。
  - 每次写入 `setItem` 后回读比对；失败返回 `STORAGE_QUOTA / STORAGE_WRITE_FAILED / STORAGE_UNREADABLE`，原数据保持。
  - 迁移改为「读取 → 校验 → 写入 → 重读核验 → 清旧键」，失败保留旧键。
  - 工程上限 40：新增第 41 份直接拒绝，旧工程全部保留。
  - 活动指针失效自动回退并修复；损坏/迁移问题提供「导出恢复文件」。
  - 自动保存显示「已保存/未保存」与重试；生成大纲/逐页稿/另存/版本/恢复都按真实写入结果反馈。
- 回归：`toolkit-storage.test.ts` 21 项通过；新增 `toolkit-pptx.test.ts` 2 项（PPTX ZIP 头、无效配图失败）。
- 状态：**无界面验证通过**；真实窗口待验。

### P0-2 本地媒体读取边界

- 定位：`http_bridge.rs`、`tauri.conf.json`、`lib.rs`、`saios-api.ts`
- 复核：`/api/saios/asset` 原放行 `<data_root>/saios`，可读 `.rpc-token`、`novels.db`、`novels.json`；Tauri scope 为整个 `$LOCALDATA/云章/**`
- 改动：
  - 媒体根收敛为 `assets / videos / thumbs / music-exports / ~/.dsh/dsh-imagegen/{images,template-images,canvas}`；移除 `saios`。
  - 扩展名白名单只含图片/音视频（SVG 作为设计素材保留，响应带 sandbox CSP），排除 `.json/.db/.rpc-token`。
  - 媒体响应加 `nosniff`、`CSP default-src 'none'; sandbox`、CORP。
  - Tauri scope 改为四个媒体目录；启动时按运行期数据根 `allow_directory`，支持自定义数据目录。
- 回归：Rust 单测覆盖数据根内 `saios/.rpc-token`、`assets/notes.json`、`assets/ledger.db` 均拒绝；PNG/MP4/SVG 允许；Range 继续可用。
- 状态：**代码已实现 + Rust 单测通过**；HTTP 合同测试与真实窗口待验。

### P0-3 全 Rust 工作区编译

- 定位：`modules/image-generate/src/lib.rs`（2 处）、`modules/image-edit/src/lib.rs`（2 处）、`apps/desktop/src/main.rs`（旧壳 1 处）
- 复核：`ImageJobRequest` 新增 `mask_image`、`preferred_provider_id` 后构造点未同步
- 改动：旧路径显式传 `None`，保持「无蒙版、按全局默认出图服务」的既有语义。
- 回归：`cargo check --workspace --locked` 退出 0；`cargo check -p yuncai-studio --bin saios_server --locked` 退出 0。
- 状态：**无界面验证通过**。

### P1-2 作品归属与重开

- 定位：`core/works/project-work.model.ts`、`core/works/work-adapters.ts`、`HomeDashboard.tsx`
- 复核：原生绑定作品解除归档后，本地映射被删除，解析时回退到原生 `projectId`，刷新即回原项目
- 改动：
  - 新增 `yuncai.work_unarchive_set.v1` 墓碑集合；`null` 归属写墓碑，解析时优先返回未归档。
  - 本地状态优先于后端旧链接（`mergeArchiveMaps` 本地覆盖后端）。
  - 项目列表不可读时 `knownProjectIds=null`，保留既有归属；已删除项目仍按未归档。
  - 归档下拉失败时恢复上次值并提示；后端失败但本地成功时提示「本机已保存」。
- 回归：新增「原生绑定作品解除归档」「本地优先后端」「项目列表失败保留归属」「已删除项目」「墓碑刷新后生效」5 项。
- 状态：**无界面验证通过**；项目 A/B、重启后重开待真实窗口。

## 3. 数据兼容

- PPT：旧单份键 `saios:toolkit:presentation` 原样保留直至新记录核验成功；工程 ID、标题、内容、项目关联、版本、配图路径均按原字段迁移；可重复迁移。
- 配额/损坏：旧键不被覆盖；损坏原文备份在 `yuncai.presentation.recovery.v1`，可通过「导出恢复文件」拿到完整 JSON。
- 作品归属：旧 `yuncai.work_archive_map.v1` 原样可读；新增墓碑键不影响旧数据；未设置归属的作品继续按原生 `projectId` 兼容。

## 4. 性能

本轮尚未测量；P2 阶段记录首屏请求数、作品列表准备时间、入口 JS/字体/Handraw 体积与绘制动画导出耗时。

## 5. 待真实窗口点验

1. 工坊 → 制作客户 PPT：写入失败（DevTools 注入配额异常）后界面显示未保存、可重试，刷新后旧工程仍可打开。
2. 连续保存 41 份工程：第 41 份提示容量上限，第 1 份仍在。
3. 首页「全部作品」把原生绑定作品改为未归档 → 刷新 → 重启，仍在未归档。
4. 自定义 `YZ_DATA_DIR`：画布/PPT 配图可预览，`.rpc-token` 不可通过媒体 URL 读取。
5. 从「全部作品」重开 PPT/绘制动画/对话作品并继续编辑、导出 PPTX。

## 6. P1 修复与验证补记

### P1-1 任务所有权、取消与恢复

- 复核：已有 `TaskExecutorGuard` 只保证**进程内**单执行；桌面端与 `saios_server` 可同时指向同一数据根，两边都能启动 Worker 并对账账本。
- 改动：
  - 新增 `executor_lease.rs`：`<data_root>/saios/.executor.lock`，`create_new` 原子创建，内容 `pid:unix_secs`；正常退出 `Drop` 删除，崩溃后按 pid 探活抢占（1 小时上限处理 pid 复用）。
  - `AppState::new` 在读取后改写账本、重启对账、启动 Worker **之前**取租约；失败时不启动 Worker，只保留只读能力。
  - 桌面端在 `setup` 中检测冲突：弹原生错误框并退出（退出码 2），不进入半启动状态。
  - `saios_server` 在监听端口前返回错误退出（退出码 1），并输出可读冲突说明。
  - 轮询改为只在首页运行；离开首页清定时器，页面隐藏不发请求，回到前台补一次；单域失败用 `allSettled` 隔离并显示「部分数据暂不可用」。
- 回归：
  - Rust `executor_lease` 2 项：同进程第二租约拒绝、崩溃 pid 抢占。
  - `scripts/asset-auth-contract.mjs` 真实双进程：同数据根第二个 `saios_server` `exit=1` 且 stderr 含「已有另一个云章执行者」。
  - 既有 `dialogue_agent` 状态测试（running/cancel_requested/interrupted/awaiting_confirmation）全部通过。
- 状态：**无界面验证通过**；真实桌面/Web 双开提示与重启恢复待窗口验收。

### P1-3 参考图上传与自定义数据目录

- 复核：前端各入口只查 `file.type`/大小不一；Rust 上传 20 MB 后一律命名 `.png`；`MAX_RPC_BODY_BYTES=8 MB` 会让 20 MB 图的 Base64 请求必然 413。
- 改动：
  - 新增 `lib/asset-upload.ts`：原文件 20 MB、Base64 传输体积、HTTP 32 MB 上限、真实文件头识别（PNG/JPEG/WebP/GIF/SVG），四个入口统一调用。
  - HTTP Bridge 只对 `upload_image_base64` / `design_asset_import_base64` 放宽到 32 MB，其余 RPC 仍 8 MB。
  - Rust 用同一套文件头识别决定扩展名；未知格式明确拒绝，不再默认 `.png`。
  - Tauri asset scope 已收敛到媒体目录并在启动时按运行期数据根放行，自定义 `YZ_DATA_DIR` 的预览不再依赖编译期 `$LOCALDATA`。
- 回归：`asset-upload.test` 5 项；`design_db` 格式识别 1 项；Rust 媒体授权合同 11 项（见 P0-2）。
- 状态：**无界面验证通过**；真实自定义目录/中文路径预览待窗口验收。

### P1-4 知识库检索

- 复核：`DocLibraryPage` 已有 AKOS 搜索 UI，但不在当前导航；`SaiosKnowledgePage` 只有本地筛选与 RAG 问答；`knowledgeSearch` 在 Web 端直接返回空数组。
- 改动：
  - HTTP Bridge 新增 `knowledge_search` RPC，与 Tauri 命令共用 `resources::fetch_knowledge_search`。
  - `knowledgeSearch` 改走 `saiosRpc`，Web/Tauri 同一入口。
  - `SaiosKnowledgePage` 新增「在线知识库检索（AKOS）」独立面板：保留输入、加载/空/失败/重试、来源链接；在线失败不影响本地文档筛选。
  - 过期响应用请求序号守卫，慢的旧结果不能覆盖新关键词。
- 回归：`api-resources.test` 3 项（Web RPC 路径、错误透传、空词不发请求）。
- 状态：**代码已实现 + 无界面单测通过**；真实检索服务可用性未调用（避免依赖线上网络），Web/Tauri 真机待验。

### P1-5 首页、工坊与作品列表

- 「全部作品」改用仓库既有 Radix Dialog（`components/ui/dialog`），并拆为懒加载 `WorksBrowserDialog`：
  - 打开后焦点进入搜索框，Tab 约束在弹层内，Esc 关闭，关闭后焦点回到触发按钮；
  - 「继续编辑」关闭弹层后按作品 ID 打开对应工作台；
  - 空态提供「清空筛选」，失败恢复由父级 `assignWorkProject` 负责。
- 首页主线补「继续作品」「查看任务」次级动作；主按钮仍是「开始创作」。
- 工坊保持浅色视觉与既有 `yk-*` 令牌；窄窗口/减少动效规则已在 `workshop.css` 与 `home.css`。
- 任务进度：生图与 Harness 无百分比时用 `progress-unknown` 不确定态，完成才 100%。
- 状态：**代码已实现 + 类型/构建通过**；真实窗口焦点、窄窗口、明暗主题、减少动效待验。

### P1-6 发布基线

- 已在 `docs/WORKSHOP-PHASE1-2026-11-22.md` 追加「发布基线核对（2026-11-23）」：
  - 保留「安装版打包未执行」旧句作为历史，用 23:49 的产物时间、大小与 SHA-256 对齐冲突；
  - 明确该包早于本轮修复，不能声称包含 2026-11-23 改动；
  - 记录源码 HEAD、工具链版本、锁文件、字体/Handraw/Harness 资源与干净构建输入。
- 状态：**文档已整理**；从提交后源码重出包与安装启动待集中验收。

## 7. P2 进展

### P2-1 首屏聚合与轮询

- 删除首页重复的 `refreshWorks`：首屏由 2 次 `loadCrossMediaWorkspace` 降为 1 次（mount 与 activePage 两个 effect 合并）。
- `syncDashboard` 由单个 `Promise.all` 改为 `Promise.allSettled`：单域失败不再清空其他面板，任务面板显示「部分数据暂不可用：…」。
- 轮询只在 `activePage === "home"` 时运行；离开首页即清理；页面隐藏不发请求，`visibilitychange` 回前台补一次。
- 真实首屏请求数/耗时：**待测**（需要真实后端与窗口；本轮只做静态路径收敛与单测）。

### P2-2 体积与绘制动画

- 中文字体：34.47 MiB TTF → **3.09 MiB WOFF2 子集**（GB2312 6763 字 + ASCII + 常用标点；缺字回退系统雅黑/苹方；OFL 许可证随包）。`dist` 由 81.45 MiB 降到 **50.07 MiB**。
- 入口 JS：901 kB（上轮）→ **909.27 kB**（本轮）。新增弹层已拆为 74.11 kB 懒加载块，未把 Radix 打进入口。
- 小说页分块：1,321.86 kB，本轮未拆。
- Handraw：623 个 webp / 38.01 MiB，本轮只测量，未重编码。
- 绘制动画导出（同一输入 320×240 / 30fps / 6s / 180 帧，debug 构建，ffmpeg 8.0.1）：**3.65 秒**（含测试进程启动总耗时 5.14 秒），输出时长由 ffprobe 断言约 6 秒。临时磁盘峰值**待测**；本轮未改帧流水线。

### P2-3 高耦合模块

- 已把「全部作品」弹层从 `HomeDashboard` 拆为独立懒加载组件（导航/查询/展示状态的一部分边界），入口体积未回涨。
- 对话协调器、首页其余查询的更大拆分未在本轮展开；导致陈旧数据的轮询/合并问题已优先修复。
- Lint：**0 错误 / 69 警告**（上轮 71；本轮改动未新增警告）。

## 8. 本轮验证汇总

| 层级 | 命令 | 结果 |
| --- | --- | --- |
| 前端类型 | `pnpm exec tsc -p tsconfig.app.json --noEmit --incremental false` | 退出 0 |
| 前端生产构建 | `pnpm build` | 退出 0；入口 909.27 kB，字体 3.09 MiB |
| 前端单测 | `pnpm test:unit` | 23 文件 **168/168** 通过 |
| Lint | `pnpm lint` | **0 错误 / 69 警告** |
| Node 回归 | `node apps/studio/scripts/regression.mjs --node-only` | **328/328** 通过 |
| Rust 工作区 | `cargo check --workspace --locked` | 退出 0 |
| saios_server | `cargo check -p yuncai-studio --bin saios_server --locked` | 退出 0 |
| Studio Rust 单测 | `cargo test -p yuncai-studio --lib --locked` | **211 通过 / 0 失败 / 8 忽略**（首次全量曾出现 1 项偶发失败，单测单独通过后重跑全绿；未定位到产品代码缺陷） |
| 模块 Rust 单测 | `cargo test -p yz-kernel -p yz-image-generate -p yz-image-edit --locked` | 89 通过 / 0 失败 |
| 图片格式识别 | `cargo test -p yuncai-studio --lib design_db::tests::detects_real_image_formats...` | 通过（PNG/JPEG/GIF/WebP/SVG；未知字节拒绝） |
| 媒体+执行者合同 | `node apps/studio/scripts/asset-auth-contract.mjs` | 11 项全部通过 |
| 绘制动画真实导出 | `cargo test ... renders_mp4_with_ffmpeg -- --ignored` | 通过，3.65 秒 / 180 帧 |

环境说明：本机 `target/` 目录存在 ACL 拒绝写入（`os error 5`），Rust 验证统一使用 `CARGO_TARGET_DIR=.tmp/target`；Rust 测试的 `std::env::temp_dir()` 同样受 ACL 影响，运行时把 `TEMP/TMP` 指向 `.tmp/test-temp`。这是本机环境限制，不是项目配置缺陷。

## 9. 最终回答四个问题

1. **原稿能否找回**：能。PPT 旧单份草稿迁移失败时旧键保留；写入失败不覆盖旧数据；损坏 JSON 有原始备份与「导出恢复文件」；第 41 份工程被拒绝而不是淘汰旧工程。旧手绘运行记录格式未改动。
2. **作品能否重开**：代码层可以。PPT/绘制动画/对话/小说等按稳定 ID 与既有 `resumeContext` 重开；「全部作品」弹层按 ID 打开并关闭自身。真实窗口重开链路待验收。
3. **双端是否一致**：媒体授权、知识检索、上传上限与执行者约束已收到同一 Rust 通道/同一服务端规则；Tauri 与 Web 的资产 scope 对齐到媒体目录。真实双端 UI 待验收。
4. **完整源码能否构建**：当前工作树可以：前端 `tsc + vite build` 通过、全 Rust 工作区 `cargo check --workspace --locked` 通过、`saios_server` 编译通过。可复现的**提交状态**尚不存在（大量正式实现仍未跟踪），发布前必须按范围提交后重出包。

## 10. 仍需真实窗口验收（单一清单）

1. 首页 →「继续作品」→ 全部作品弹层：初始焦点、Tab 约束、Esc、关闭后焦点归还。
2. 工坊 → 制作客户 PPT：注入 localStorage 配额异常 → 显示未保存 + 重试；刷新后旧工程仍在；保存第 41 份提示上限且第 1 份仍在。
3. 原生绑定作品解除归档 → 刷新 → 重启 → 仍在未归档；项目 A/B 同名作品按 ID 重开；删除项目后的归属回退。
4. 自定义 `YZ_DATA_DIR` + 中文路径：画布图片/角色头像/音视频预览与 Range 播放；`.rpc-token` 媒体 URL 返回 403。
5. 知识库在线检索：真实服务命中/空结果/断网三种状态；本地文档筛选不受影响。
6. 桌面端与 `saios_server` 同时启动：先到者可用，后到者明确提示冲突；关闭先到者后重启可恢复执行。
7. 绘制动画：同一工程导出 MP4，记录处理时间、临时磁盘峰值、时长、帧数；取消后不发布成片。
8. 窄窗口、明暗主题、减少动态效果、键盘 Tab/Enter/Esc。
9. 从目标源码提交重建安装包，安装/升级/卸载并跑首页→工坊→归档→重开→导出全链路。

## 11. 数据兼容补充（P1-2 v2 键）

- 归属状态新增 `yuncai.work_project_state.v2`：`{ assignments, unarchived }` 一次 `setItem` 写入并回读核验，避免旧版两个键只成功一半。
- 读取顺序：v2 存在时用 v2；不存在时继续读旧键 `yuncai.work_archive_map.v1` 与 `yuncai.work_unarchive_set.v1`。用户第一次修改归属时，旧键内容会合并进 v2 后一次性落盘。
- 旧数据不会丢：v2 写入失败时旧键保持原样，界面恢复到上一次确认值并提示重试。
- 项目 A/B 同名作品按 `workKey`（`medium:id`）区分，不按标题合并；删除项目后的归属在读取时按「未知项目」回退为未归档，但原映射保留，项目恢复后仍可解析。

## 12. 媒体访问方式（发布说明口径）

- **桌面端（Tauri）**：`saiosAssetUrl()` → `convertFileSrc()` → Tauri asset 协议。启动时按**运行期数据根**放行 `assets / videos / thumbs / music-exports` 四个媒体目录，并放行 DSH 生图插件的 `images / template-images / canvas` 三个媒体子目录，支持 `YZ_DATA_DIR` 自定义目录；不再放行整个 `$LOCALDATA/云章/**` 或 `$LOCALDATA/harness/**`。
- **Web（开发/浏览器）**：`/api/saios/asset?path=<绝对路径>` 经 Vite 代理到 `127.0.0.1:8796`。服务端校验：回环 Origin、路径必须落在媒体根内、扩展名必须在图片/音视频白名单内；非媒体记录、`saios/.rpc-token`、账本、工程元数据一律 403。
- **Range**：图片/音视频支持 `Range: bytes=...`（206/416），缺失媒体返回 404；响应带 `nosniff` 与 `CSP: default-src 'none'; sandbox`。
- **Web 与桌面共用规则**：媒体根、扩展名白名单与错误语义保持一致；区别只在传输协议（asset vs 回环 HTTP）。

## 13. 本轮发布需纳入版本管理的范围

> 工作树在本轮开始前已有大量未提交的正式实现（`src/saios/`、`src-tauri/src/http_bridge.rs`、`src/core/works/`、`HomeDashboard.tsx` 等）。以下列出**本轮实际触碰**的源码与资源；提交时按这些路径逐项审阅，不做目录级 `git add .`。本轮未执行提交：其中多个文件已包含本轮之前的工作树改动，整文件暂存会把无关变更一起带入。

**修改（tracked 文件中本轮触碰的部分）**

- `apps/desktop/src/main.rs`（旧壳补 `mask_image` / `preferred_provider_id`）
- `apps/studio/src-tauri/Cargo.toml`（`protocol-asset` crate feature）
- `apps/studio/src-tauri/tauri.conf.json`（媒体目录 scope）
- `apps/studio/src-tauri/src/lib.rs`（执行者租约、上传格式、asset scope）
- `apps/studio/src/lib/api-resources.ts`（Web/Tauri 知识检索）
- `apps/studio/src/index.css`（字体）
- `modules/image-generate/src/lib.rs`、`modules/image-edit/src/lib.rs`（任务字段）
- `docs/INDEX.md`

**修改（本轮之前即未跟踪的正式实现，本轮在其上修改）**

- `apps/studio/src-tauri/src/http_bridge.rs`（媒体白名单/范围/请求体上限/知识检索 RPC）
- `apps/studio/src-tauri/src/design_db.rs`（图片格式识别）
- `apps/studio/src/home.css`（字体与首页主线）
- `docs/WORKSHOP-PHASE1-2026-11-22.md`（发布基线补记）
- `apps/studio/src/saios/pages/toolkit/toolkit-storage.ts`
- `apps/studio/src/saios/pages/toolkit/ToolkitPresentationTool.tsx`
- `apps/studio/src/saios/pages/SaiosKnowledgePage.tsx`
- `apps/studio/src/saios/pages/SaiosImagePage.tsx`
- `apps/studio/src/saios/pages/SaiosDrawingPage.tsx`
- `apps/studio/src/saios/pages/toolkit/ToolkitHanddrawTool.tsx`
- `apps/studio/src/core/works/project-work.model.ts`
- `apps/studio/src/core/works/work-adapters.ts`
- `apps/studio/src/HomeDashboard.tsx`

**新增**

- `apps/studio/src-tauri/src/executor_lease.rs`
- `apps/studio/src/components/works/works-browser-dialog.component.tsx`
- `apps/studio/src/lib/asset-upload.ts` + `.test.ts`
- `apps/studio/src/lib/api-resources.test.ts`
- `apps/studio/src/saios/pages/toolkit/toolkit-pptx.test.ts`
- `apps/studio/src/saios/pages/toolkit/toolkit-storage.test.ts`
- `apps/studio/src/core/works/work-adapters.test.ts`
- `apps/studio/scripts/asset-auth-contract.mjs`
- `apps/studio/public/fonts/NotoSansCJKsc-VF-subset.woff2`
- `apps/studio/public/fonts/LICENSE-NOTO.txt`
- `docs/PROJECT-REPAIR-2026-11-23.md`

**不纳入发布**

- `.tmp/`（构建/测试临时数据，含 `CARGO_TARGET_DIR` 与测试 TEMP）
- `apps/studio/.tmp/`、`apps/studio/dist/`、`debug.log`、`target-review/`、`target/`
- 运行期用户数据根（`%LOCALAPPDATA%\云章` / `YZ_DATA_DIR`）

## 14. 真实窗口验收补记（2026-11-23，已获「可以控制电脑」授权）

环境：Windows 桌面调试版 `yuncai-studio.exe`（本轮源码，`cargo build -p yuncai-studio`），数据根 `D:\software\code\ideas\yuncai\.tmp\acceptance-live`（`YZ_DATA_DIR` 隔离），WebView2 用户目录隔离，Vite `localhost:5173` 提供当前源码。

### 已通过

| 项 | 实际操作与观察 |
| --- | --- |
| 首页主线 | 可见「开始创作 / 继续作品 / 查看任务」三个入口；作品统计 18、项目 2、未归档 18 与真实数据一致 |
| 全部作品弹层 | 打开后焦点在搜索框；Tab 进入首行「继续编辑」；Esc 关闭；关闭后焦点回到触发按钮 |
| 从全部作品重开 | 点「继续编辑」后弹层关闭，进入 PPT 工作台且加载正确工程（`ppt-draft-mwso5h54-e3bd`） |
| PPT 配额失败 | DevTools 覆盖 `Storage.prototype.setItem` 抛 `QuotaExceededError`；输入后显示「未保存到本地」+「重试保存」+「导出恢复文件」，正文保留在内存；恢复 `setItem` 后点重试显示「已重新保存到本地」 |
| 刷新后回读 | 重启/刷新后 PPT 正文「制作客户 PPT 测试配额」仍在 |
| 第 41 份工程 | 写入 40 份工程后点「新建工程」，显示「本地已保存 40 份演示工程（上限），本次未新增，所有旧工程保持原样」；当前工程仍是 `capacity-0` |
| 原生绑定作品解除归档 | PPT 先归档到「项目A」，首页改为「未归档」；刷新后仍为未归档；**重启应用后仍为未归档**；重新打开 PPT 显示「未归档（独立草稿）」 |
| 自定义数据根媒体 | `dataDir` 确认为 `.tmp\acceptance-live`；该根下图片、视频缩略图与 MP4 正常预览 |
| DSH 生图预览 | 修复前 `~/.dsh/dsh-imagegen/images/*.webp` 在 asset 协议下 403；补运行时 scope 后 `DSH_IMAGE_OK 1920`；`~/.dsh/dsh-imagegen/index.json` 仍 `BAD_BLOCKED`（403） |
| 单执行者冲突 | 桌面端运行时启动同数据根 `saios_server`：`exit=1`，stderr 明确提示「同一数据根已有另一个云章执行者正在运行（pid …）」 |
| 在线知识库检索 | 知识库页输入「谋篇」→ 加载中 → 返回 5 条真实 AKOS 结果，含标题、docId、匹配度、片段与「打开来源原文」；本地文档列表不受影响 |
| 窄窗口 | 860×700 下侧栏、内容、工坊卡片与检索结果无横向溢出，文字正常换行 |
| 减少动态效果 | DevTools 模拟 `prefers-reduced-motion: reduce` 后 `matchMedia` 为 `true`，侧栏吉祥物 `animation-duration` 计算为 `1e-05s`（规则生效） |
| 绘制动画导出 | 480×960 / 1194 笔 / 6s / 30fps：导出成功，180 帧，MP4 82,965 字节；第二次计时 **37.01 秒**（含轮询启动与检测误差，首次约 26 秒），媒体目录临时峰值 **53.63 MiB**；工程与成片关联已保存 |

### 发现并已修复的问题

**DSH 生图插件图片在桌面端 403**：`~/.dsh/dsh-imagegen/images/**` 在 HTTP 媒体白名单内，但 Tauri asset scope 只放了数据根媒体目录。已在启动时把 `dsh-imagegen/{images,template-images,canvas}` 加入运行时 scope；HTTP 白名单同步从整个 `dsh-imagegen` 收敛到这三个媒体子目录。验证：图片 `DSH_IMAGE_OK 1920`，插件 `index.json` 仍被拒绝。

### 未覆盖 / 说明

- 主壳明暗主题：本轮只验证外观状态持久化（`localStorage` 写入 `light` 可回读），但当前主壳没有消费 `AppearanceProvider`，因此主壳仍是深色；工坊保持独立浅色。这是既有产品形态，不是本轮改动引入；若要主壳明暗切换，需要单独一轮设计/实现。
- 减少动态效果通过 DevTools 媒体模拟验证，未改系统级 Windows 动画设置。
- 真实模型/付费生图未调用；本轮窗口验收只使用本地素材与真实检索服务。
- 安装包未重出：窗口验收使用调试版；发布版需按第 6 节源码提交后重建。

### 真实窗口补记之二（P1-2 归属一致性）

解除归档后再打开 PPT，曾出现「列表未归档、编辑器仍显示项目A」的分层不一致。已修：

- `ToolkitPresentationTool` 初始化时读取作品层覆盖：未归档墓碑 → `projectId = null`；显式归档 → 覆盖工程自身 `projectId`。
- PPT 内更改「草稿归属」同时写作品层（`saveWorkProjectLink`）与工程自身 `projectId`；新增项目、另存副本也同步作品层。
- 验证：归档到项目A → 首页改未归档 → 刷新 → 重启 → 重新打开 PPT，均显示「未归档（独立草稿）」；写入失败时回退选择并提示。

### PPTX 导出说明

真实窗口点击「导出可编辑 PPTX」后，应用成功生成 Blob 并弹出 Windows 下载保存框；保存到 `Documents` 被 Windows 拒绝（测试进程在 DSH 沙箱内），改到工作区路径后对话框关闭但未落盘。PPTX 内容本身由 `toolkit-pptx.test.ts` 验证（非空、ZIP 头 `50 4B 03 04`、无效配图明确失败）；**真实文件落盘需在非沙箱普通启动下复验**。

## 15. 收尾补记（2026-11-23 午后）

### 首屏真实度量（新增 DEV-only 指标，无生产影响）

`saiosRpc` 增加 DEV 记录（`window.__YC_RPC.calls`）；`loadCrossMediaWorkspace` 增加 `performance.mark/measure("yuncai:works:aggregate")`。CDP `Page.reload` 后读数：

| 窗口 | RPC 数 | 失败 | 首条 | 全部 settle | 作品聚合 |
| --- | --- | --- | --- | --- | --- |
| 2.5s ×3 | 25 | 0 | 238/240/350 ms | 529/586/603 ms | 353–439 ms（20 作品） |
| 12s | 29 | 0 | 281 ms | 8609 ms | —（含一次 8s 轮询） |

已知取舍：`refreshWorks` 与 `syncDashboard` 并行，`saios_novel_list` / `saios_knowledge_list` / `poll_jobs` / `engine_runs` 首屏各 ×2（数据形状与缓存语义不同，未强行合并）；轮询只在首页且 8s 一次、页面隐藏不发。

### Handraw 资源优化

623 张 webp 重编码：quality 72、max 1280、仅当新体积 < 原体积×0.92 才替换；**38.01 MiB → 21.23 MiB（-16.78）**。原稿备份 `.tmp/handraw-original-backup`；无 alpha 通道；全部可解码；样张 IG-037 1.22MB → 198KB 视觉可用。安装体积预期同步下降。

### 桌面导出链路修复（真实窗口发现的新 bug）

现象：PPTX 导出生成 Blob 后，WebView2 两个实例均未落盘（CDP 实例弹「另存为」但保存失败；普通实例静默无下载）。wry 0.57.1 仅在配置 download handler 时接管下载，本项目未配置。

修复：新增 Rust `exports.rs`（`save_export_file`：文件名清洗 + 扩展名白名单 + `<数据根>/exports/` 落盘 + 同名加序号不覆盖）与前端 `downloadBlob` async 化——桌面端走该命令返回绝对路径，失败回退浏览器下载；Web 端行为不变。调用点：PPT 导出 / PPT 恢复 JSON / 音乐 WAV。状态栏显示真实落盘路径。

验证：`exports::tests` 3 条；Studio Rust 全量 **214 通过 / 0 失败 / 8 忽略**；tsc/lint/前端单测全绿。**真实落盘复验被锁屏阻断，待解锁后进行**。

### 安装包（2026-11-23 12:20，含本轮全部修复）

| 产物 | 大小 | SHA-256 |
| --- | --- | --- |
| `target/release/bundle/nsis/云章工作室_0.1.0_x64-setup.exe` | 43,920,944 B（41.9 MiB） | `F46BFAD5559D497B66AC1BD658F557C75A5BE246726AB9F95FF0C0B581F2CC05` |
| `target/release/bundle/msi/云章工作室_0.1.0_x64_zh-CN.msi` | 49,885,184 B（47.6 MiB） | `FA9365ED6CC0D41FAAD770A249884255D8056110A27E51B4F89EFF693B9970F6` |

对比 2026-11-22 旧包：NSIS 75.4MB → 41.9 MiB、MSI 81MB → 47.6 MiB（字体子集 + Handraw 重编码）。构建输入：当前工作树（未提交），`cargo build --release -p harness-rs` + `tauri.js build --verbose`；NSIS 有一条无害的 LangString 警告。**安装/升级冒烟与 PPTX 真实落盘复验待解锁后进行**。

### 真实落盘复验（2026-11-23 12:22，普通实例非沙箱）

「导出可编辑 PPTX」→ 状态栏显示真实路径 `D:\...\acceptance-live\exports\客户合作简报.pptx`；文件 93,853 字节、ZIP 头 `PK`、`ppt/slides/slide*.xml` 共 6 页。桌面导出链路修复闭环。

### 收尾验证终态（2026-11-23 12:30）

- Studio Rust 全量连跑 4 次：**214 / 214 全绿**（含新增 exports 3 条）。
- 修复既有 flaky：`comfy::submit_prompt` 测试服务器线程写完响应直接退出，并发负载下客户端收到 10054 RST；改为 `shutdown(Write)` + 读到 EOF 优雅关闭。此前文档所述「偶发失败」实为此竞态，已定位并修复。
- PPTX 真实落盘：`exports/客户合作简报.pptx`，93,853 B，ZIP 头 `PK`，6 页幻灯片，状态栏显示真实绝对路径；同名导出由单测保证不覆盖。
- 安装包已含全部修复（哈希见上表）；安装/升级冒烟仍未做（需用户确认安装）。

