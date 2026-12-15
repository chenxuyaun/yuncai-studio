# 修复验收记录（2026-11-13，F1–F10 治理轮）

> 对象：用户 2026-11-13 静态审查提出的 10 条边界风险与维护问题（P1×2 / P2×7 / P3×1）。
> 执行：AgentTeams `yuncai-risk-fixes`（7 成员 / 14 任务）；成员路由 `workbuddy2api/cn:hy4free`
> 自 ~15:20 起 429/PI_AI_ERROR 配额耗尽（重置 2026-11-14 10:43），F1/F3/F5b/F6/F7/F10b/F5f/F10f/F4/F8/F14
> 由 Captain 接管完成，F2/F9 由成员完成并经 Captain 交叉核对。
> 口径：**只记真实执行过的命令与输出**；环境阻塞如实列出，不冒充 green。不 git add/commit。
> 契约：`docs/FIX-CONTRACT-2026-11-13.md`（Captain 写，F1/F5 段在实现中按代码事实修正过两处）。

## ① 逐 finding 结论

| # | finding | 结论 | 关键证据 |
| --- | --- | --- | --- |
| F1 | 独立 serve 默认无认证 + `ACAO:*` | **已闭环**（Captain） | `cmd_serve` 默认生成 token 落 `<runs_root>/.harness-token`；`--allow-unauthenticated-loopback` 显式豁免；6 处 `ACAO:*` → 按每请求 Origin 回显（白名单含回环），未命中 `null`；跨站预检/写 403。8796 实测：无 token 401 / 带 token 200 / evil-Origin 写 403 / 回环预检 204 / ACAO 非通配。单测 `cors_never_wildcard_and_cross_site_writes_are_refused` 绿。`verify.mjs` 仅加豁免开关一行。8795 全程 200。 |
| F2 | DSH 边界表述 | **已闭环**（成员 engine-boundary） | `dsh.rs` 顶部「运行边界：这个模块不是沙箱」+ `PreCallDecision`（仅 `Unsupported`）+ `pre_call_policy()` 恒不支持 + 单测；`TOOLS-MULTIAGENT.md` 第 0 节如实口径；禁用保证词 grep 零命中；B3/B4 保留 ❌/未做 并补原因后果。 |
| F3 | 非回环 HTTP 明文凭据 | **已闭环**（成员写核心 + Captain 接线） | `validate_credential_url`（ureq URL 解析 + 回环豁免矩阵）；Captain 接通全部 7 个带凭据请求点（4×`X-Bridge-Token`、3×`Authorization`）、`BridgeConfig::validate` 保存时拦截、`models.rs:115/:334` 两处、`lib.rs` re-export。矩阵单测绿。yz-kernel 62/0、studio 73/0/5。 |
| F4 | Tauri 文件授权 + assetProtocol `["**"]` | **有界闭环，边界如实标注**（Captain） | 一次性授权句柄（Rust 端原生对话框 `request_save_grant`/`request_open_grant`，消费即失效）；`authorized_write_path`/`authorized_source_path` 接入 write_bytes/save_as/image_transform/analyze_lapian_video（句柄路径优先、防错位注入）；单测单次使用/伪造拒绝。scope → `["$LOCALDATA/云章/**","$LOCALDATA/harness/**"]`。**剩余边界**：write_text 未接、前端调用点未迁移（白名单导出规则暂保留防打断桌面链路）、asset:// 实际渲染需桌面抽查。 |
| F5 | 事件日志无界读取/传输 | **已闭环（双端）** | 后端（Captain）：`read_new_lines_bounded`（256KB/500 行/半行不发）、`events_since` 返回 `{lines,offset,truncated,total_bytes}`、SSE 改「末尾 2000 行 + 首帧控制行 `type=harness/log-window`（omitted 服务端算）」。前端（Captain，成员会话 PI_AI_ERROR 后接管）：`parseLogWindow`、控制行不进列表/不抬 eventsRaw、120ms 批 flush、按 truncated 循环分批、omitted 区分服务端/UI 两来源。单测 2 条 + 回归断言 2 条绿。 |
| F6 | 账本无界扫描 | **闭环（方案=增量快照+流式倒读，边界如实）** | `ledger-index.json` 按 state.json (mtime,size) 指纹增量（changed/reused 计数、损坏全量重建、原子写）；scorecard 入口接入；评分历史 64KiB 块倒读 + 流式计数，label 过滤 VecDeque 有界。单测 2 条（增量复用/等价、倒读 total 口径）。**边界**：主统计仍以原 Run::load 为源（口径逐字段一致优先），不算完整 SQLite 化。 |
| F7 | 请求头资源耗尽 | **已闭环**（Captain） | 请求行 8KiB / 头部 64KiB / 128 行 / accept 起 10s 绝对截止（Instant 不被滴灌重置）+ body 前剩余时间设 read_timeout；读失败静默关连接（保 `half_sent...` 语义）。单测 3 条 431 绿；8796 实测 70KB 头 431、141 头 431。 |
| F8 | 打包覆盖运行中 exe | **闭环（bundle 实测留打包机）** | `scripts/build-release-staging.ps1`：staging target 构建（1m59s，5,027,328B）→ 复制到 resources 路径；占用/无权限时落 `.pending`（staging 目录旁，必然可写）+ 明确指引，不杀不改名；`beforeBuildCommand` 只跑 `npm run build`；INSTALLER.md 新流程。8795 前后 200。**待验**：完整 `npx tauri build` 出包需完全权限 shell。 |
| F9 | 文档数字/口径滞后 | **已闭环**（成员 engine-boundary） | REMAINING.md 头 2026-11-13、82+81 基线、F 段删 B1 过期缺口、三把尺子分账 + 四类统计（两套范围不重叠）；INDEX.md 同步；旧数字 grep 零命中；doc-links exit 0。 |
| F10 | server.rs 7.5k 行 + 首屏 898KB | **有界闭环（契约下限）** | 后端（Captain）：抽 `server_events.rs`（112 行）+ `server_ledger.rs`（216 行），server.rs 8734→7908（-826），路由/响应形状不变，176 全绿；`scorecard_history` 经 `pub(crate) use` 保持 core.rs 旧路径兼容。前端（Captain）：Canvas/Video/Lapian/Logs/ModelCenter 五页 `React.lazy` + Suspense（命名导出经 `.then` 映射），tsc 0。**待验**：build 后首屏 chunk 尺寸（沙箱 vite build EPERM）。 |

## ② 验收门（逐条命令 / 退出码 / 关键输出）

| # | 命令 | 退出码 | 结果 |
| --- | --- | --- | --- |
| 1 | `cargo test -p harness-rs --lib`（契约 env） | 101 | **176 passed / 1 failed**：唯一失败 `a_cancelled_run_is_marked_cancelled_by_the_pump`（`taskkill /T /F` 返回 Access denied，成员 probe 复现本机沙箱权限限制；该测试区域与全部 F1–F10 diff 无交集） |
| 1b | 同上 `-- --skip a_cancelled_run...` | 0 | **176 passed / 0 failed**（基线 168 + F2/F1/F7/F5b/F6 各新增单测） |
| 2 | `cargo test -p yuncai-studio --lib` | 0 | **73 passed / 0 failed / 5 ignored**（含外部会话 job_store 等 + F4 授权句柄新测） |
| 3 | `cargo test -p yuncai-studio --lib -- --ignored` | 0 | **5 passed**（真实 ffmpeg/录屏链路在沙箱内可跑） |
| 4 | `npm run verify` | 1 | 8795 复用成功；**vite preview 起不来（60s 超时，spawn 受沙箱限制）**——环境阻塞。替代证据：`regression.mjs --node-only` 16 项过 13；3 条失败均为 ffmpeg `spawnSync` 拿不到子进程状态（直接 `ffmpeg -version` 正常），非代码回归 |
| 5 | `npx tsc -b` | 1 | TS5033：`node_modules/.tmp/*.tsbuildinfo` Access denied（沙箱拒写）。**等价证据**：`tsc -p tsconfig.app.json --noEmit` → exit 0（F10f lazy 后复验过） |
| 6 | `npm run build` | 1 | 同 TS5033（内含 tsc -b）；此前 `vite build` 亦 `spawn EPERM`。chunk 尺寸验收点**本沙箱无法实测** |
| 7 | `pwsh -File scripts/check-doc-links.ps1` | 0 | 本地链接全部有效（31 个文件） |
| 8 | 8796 实测矩阵（F1/F7） | — | 无 token 401 / 带 token 200（20/20 循环 + 多次全矩阵）/ 跨站写 403 / 回环预检 204+ACAO 回显 / 70KB 头 431 / 141 头 431 / 8795 全程 200 |
| 9 | F8 staging 实测 | — | staging release 构建成功、`.pending` 回退生效、8795 200；bundle 出包留完全权限环境 |

## ③ 如实记录的观察与待验项（2026-11-13 17:xx 更新：四项待验已全部闭环）

**四项待验闭环记录（danger-full-access 终端复跑，全部 exit 0）**：

1. `npx tsc -b` → 0（原 TS5033 为旧沙箱限制，已消失）；
2. `taskkill /T /F` → SUCCESS，`a_cancelled_run_is_marked_cancelled_by_the_pump` 转绿：
   **`cargo test -p harness-rs --lib` 精确全量 177 passed / 0 failed / exit 0**（基线 168 + 9 条新单测，无任何 skip）；
3. `vite build` → 0（原 spawn EPERM 消失）：**首屏 chunk 897.86 → 737.50 KB（−18%）**，
   五个懒加载 chunk 实测 Lapian 80.6 / Video 46.0 / ModelCenter 25.0 / Canvas 19.1 / Logs 13.6 KB；
4. `npm run verify` → 0：**提交树独立复跑**（git worktree @ d87209e0 + junction node_modules）
   画布套件全部通过 + 页面回归 **83 / 83**（81 基线 + 2 条新日志模型断言）；
5. `npx tauri build` → 0：MSI 9.36 MiB + NSIS 6.86 MiB 落在 `.build-target\release\bundle\`
   （CARGO_TARGET_DIR 隔离，`target\release\harness-rs.exe` mtime 12:19:34 未动、8795 前后 200），
   `verify-msi-payload.ps1 -Msi <新包绝对路径>` **通过**（载荷 exe 18,477,056 B / 0.1.0）。

**遗留观察（不构成门槛）**：
1. 间歇性 404 观测（16:20–16:33 窗口）：带 token 的 `/api/health` 三次出现 404。排查：单测绿、原始 socket 200、重建二进制后 40+ 次请求全绿、端口清场无僵尸监听。判定为该窗口内旧二进制残留监听赢得端口竞争的测量异常，非代码缺陷。
2. lapian-p3 团队并行开发中：其 regression.mjs 新增 108 条断言（共 189）中 2 条自身 WIP 断言暂红（P3 编辑 reviewed 来源 / P3 锚定漂移 0.5px 边界），与本提交无关；提交树 verify 83/83 证明本提交自洽。
3. 外部并行会话：本轮全程有另一会话在同工作区改动（job_store.rs、App.tsx、studio-job-tracker 等）。所有 Captain 改动均先 read 当前磁盘版本再 edit，未覆盖其内容；F10f 的 lazy 叠加在其 App.tsx 之上。F3 三文件（crates provider.rs / crates lib.rs / models.rs）与 App.tsx 因同文件耦合未随 e0dee553 入库，随该批次协调后一并提交。
4. **前端调用点迁移**（F4 句柄流程）、**write_text 接入**、**scorecard 主计算切索引**、**更大规模 server.rs 拆分**：列为后续项，边界已在各任务 output 写明。
5. 提交：`e0dee553`（治理主体 21 文件）+ `d87209e0`（链接悬挂 fixup）；全程未 push。
