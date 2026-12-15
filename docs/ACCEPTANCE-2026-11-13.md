# 分功能点并行开发验收记录（2026-11-13）

> 对象：云章（D:\software\code\ideas\yuncai）按功能点拆成 5 条 AgentTeams 线后的交付。
> 口径：**只记已亲自复跑或交叉核对过的真实输出**；成员自证与 Lead 复核分开标注；未跑的一律列为待验，不冒充 green。
> 本轮全量回归与打包由 t8 verifier 串行执行，结论另见 `docs/ACCEPTANCE-2026-11-13.md` 的最终版本（t8 写入）。

## 环境前置（本机实测，非推测）

| 项 | 事实 | 证据 |
| --- | --- | --- |
| Node | `C:\Program Files\nodejs` 是 v24.20.0（nvm 默认 v16 且 `nvm use 24.20` 会 panic） | 本轮各次 build 实测 |
| Rust target | 必须 `$env:CARGO_TARGET_DIR='D:\software\code\ideas\yuncai\.build-target'`；默认 `target\` 下 `.cargo-lock` 写不了 | engine 线 + Lead 复跑 |
| Rust TEMP | Rust 进程写不了系统 `%TEMP%`（Os code 5）；直接 `cargo test` 会 87 条假失败（harness-rs）/ 25 条假红（yuncai-studio），全是 `temp_dir unwrap` panic，不是代码问题。把 `TEMP/TMP` 指到仓库内目录后恢复正常 | engine 线 + Lead 独立复跑 |
| ffmpeg / Tauri 实跑 TEMP | 需指到仓库内 **≥4 层深**的目录（如 `.build-target\tmp\w\a\b\c\deeptmp`）：`engine.rs::pick_harness_exe` 从 exe 目录往上走查 4 层找 `target\{release,debug}\harness-rs.exe`（源码 `for _ in 0..4`），TEMP 太浅会误触仓库根 target、让 `missing_exe_is_a_hard_error` 假红。**Lead 实测**该深层路径下 `cargo test -p yuncai-studio --lib` = 59 passed / 0 failed / 5 ignored / exit 0 | studio-pages 线报告 + Lead 读源码核实 + 复跑 |
| harness runs root | Rust 进程写不了默认 `%LOCALAPPDATA%\harness`；自起服务需 `serve --runs <仓库内可写目录>` | engine 线 |
| 8795 端口 | 用户已有一个常驻 harness（`target\release\harness-rs.exe`，runs=`%LOCALAPPDATA%\harness\runs`，`/api/health`=200）。不要杀、不要另起抢端口；`verify.mjs` 会走「已在跑，直接复用」 | Lead 实测 |
| 沙箱 | 用户已切「完全权限」，`vite build` 的 `spawn EPERM` 限制解除；`vite build` 2342 modules / 1.73s、`tsc -b` 退出码 0 | Lead 实测 |

## 已完成的线

### t1 流水线确定性节点收尾（engine，attempt 3，completed）

- 根因（实测，非推断）：`pipeline_run::unlock_downstream` 返回「该派出」的节点时状态当场不变（模型节点要等 `start_run`→`bind_dir` 才 running；合并门/确定性节点要等跑完才 passed），同一推进里后续每次 unlock 会再次返回同一个 pending 节点；`pipeline_enqueue` 无脑 append → **命令和合并门真的重跑**。对照实验：去掉去重后 `started.count=7 : a,b,b,m,m,s,s`，`ran.txt=a,b,b,s,s`。
- 修复：`server::pipeline_enqueue` 加 `dispatched: HashSet<String>`（一次推进每个 node id 只派一次，`/run`、`/rerun`、`advance_pipeline`、对账都受益）；`unlock_downstream` 补文档契约（只给「该派出」的节点、不改状态、调用方必须去重）。
- **Lead 独立复跑**（不只凭成员报告）：`cargo test -p harness-rs --lib` → `test result: ok. 146 passed; 0 failed; 0 ignored`，退出码 0（含 `deterministic_pipeline_dispatches_each_node_exactly_once`、`deterministic_node_fails_loudly_on_bad_acceptance` 两条新单测，以及此前被误记为 flaky 的 `a_cancelled_run_is_marked_cancelled_by_the_pump`）。
- 成员实机：4 节点全确定性流水线 `started`=4、全 passed、`ready=0`、产物 `a.mp4` 43607B / `b.mp4` 11065B / `out.mp4` 53278B（ffprobe 20.000s = 2×10s）、run 目录数 0、`docs/TOOLS-MULTIAGENT.md` 新增 deterministic 一节。
- 改动：`engine/harness/src/{server.rs,pipeline_run.rs}`、`docs/TOOLS-MULTIAGENT.md`。

### t4 画布资产选择器 + 节点设置 popover（canvas，attempt 2，completed）

- 交付：工具条 Library + 空白右键菜单双入口，与资产页同一份 `useAssets→library.json`，可搜索/分类/多选；插入经纯函数 `canvas-asset-insert.ts` 落格（图→image、文→text、labels 带 `asset:<id>`），单选节点为锚点时自动排右侧+连线，否则排视口空位并居中（居中并入同一次 commit，避开旧 `boardRef` 覆盖）。节点设置 popover 在图片/文本节点悬浮工具条就地弹出，标题/比例 chip（保面积重排画框）/模型/提示词或正文，与 `NodeInspector` 同一条 `applyBoard` 链路、同一份 `board.nodes`。
- **Lead 交叉核对**（不只凭成员报告）：3 个新文件 `canvas-asset-insert.ts`、`canvas-asset-picker.component.tsx`、`canvas-node-settings.component.tsx` 均存在；`scripts/canvas-ui-test.mjs` 的 §22 资产库选择器（工具条能打开/列出条目/可多选「已选 3」/插入后关闭）与 §23 节点设置 popover（模型/提示词/比例写回、与属性面板同源）断言真实存在。
- 成员真实输出：`npx tsc -b` exit 0；`vite build` exit 0；私有 preview 127.0.0.1:5361 跑 `canvas-ui-test.mjs` 全套「全部通过」（含新增 17 条断言）；`regression.mjs` 60/60。按分工**未跑** `npm run verify` 全量，留给 t8。
- 改动：`apps/studio/src/components/canvas/**`、`CanvasPage.tsx`、`scripts/canvas-ui-test.mjs`。

### t5 视频镜头时长 / 转场时长 / 片头卡模板（video，attempt 3，completed）

- 镜头时长：`DurationInput`（实时生效/Enter/方向键±）+ `DurationTrack` 拖拽条（pointer capture，1–15s，`role=slider`）。
- 转场时长：滑杆+输入框 0.1–3.0s（仅 slide/up/zoom 显示）；后端 `video_tools.rs` 的 `transition_seconds` 单一来源，filter 的 xfade duration/offset、`output_duration`、`build_srt` 三处共用；前端 `video-duration.ts` 的 `estimatedTotalSeconds` 同公式。
- 片头卡：`video-title-card.ts` 3 版式 + 4 主色 + 标题/副标题/时长，Canvas 画 PNG 落盘；片头/片尾卡均接模板与主色。修掉上一轮集成测试数据矛盾（中间镜头 2.0s < 转场 1.2s×2，字幕窗口落进重叠区导致 `build_srt=None` panic，改 3.0s 并同步期望 4.1s / 01,500→02,100）。
- **Lead 补的跨范围契约**：`apps/studio/src/lib/api-video.ts` 的 `VideoPlan` 加 `transitionDuration?: number | null`（`tsc -b` 退出码 0 实测）；video 收到后把 `VideoPage.tsx` 的 `const plan` 显式标注为 `VideoPlan` 并删掉过时注释，复验 `tsc -b` 0、`vite build` 1.04s。
- 成员真实输出：`vite build` 2341 modules/1.09s、`tsc -b` 0、`cargo test -p yuncai-studio --lib` 59 passed/0 failed、`--ignored` 5 passed（含 `renders_custom_transition_duration_with_title_card`，ffprobe 实测吻合）。按分工未跑 `npm run verify`。
- 改动：`apps/studio/src/components/video/**`、`apps/studio/src/pages/VideoPage.tsx`、`apps/studio/src-tauri/src/video_tools.rs`、`apps/studio/src/lib/api-video.ts`（Lead）。

### t2 产物输入清单（sha256）+ `kind: provenance` + 可注册验收器（engine，attempt 2，completed）

- 交付：`engine/harness/src/artifacts.rs` 写 `<worktree>/pipeline/<node>.inputs.json`（schema `yuncai.pipeline.inputs/v1`，path/producer/bytes/sha256/duration，视频走 ffprobe，另含 outputs/missing）；spec 新字段 `inputs`/`outputs`，不声明时按依赖 outputs 推断、合并门透传；missing 非空 → 门判失败、确定性节点拒绝开跑。`sha256.rs` 零依赖实现（FIPS 向量单测）。`verifiers.rs` 提供 `kind: check` 可注册验收器（内置 duration / sha256 / changed，`register_verifier` 扩展，未知名判负并列出已注册名字）。`kind: provenance` 比对上游清单哈希与磁盘字节，三种判负各有独立证据。`docs/TOOLS-MULTIAGENT.md` 第 456 行起新增一节。
- **Lead 独立复核**（不只凭成员报告）：`cargo test -p harness-rs --lib` → `test result: ok. 167 passed; 0 failed; 0 ignored`，退出码 0（146 → +21，含 `pipeline_provenance_catches_tampered_upstream_artifact`、`provenance_passes_then_fails_after_one_byte_change` 等）；5 个新文件（3 个 .rs + 2 个实验 spec）均存在；`accept.rs:206` 的 provenance 分发、`accept.rs:399` 的 `register_verifier`、文档第 456 节都核实到位。
- 成员实跑（端口 8796、runs=`.build-target\harness-runs`、跑完已 Stop-Process、未碰 8795）：正向 4 节点共享 worktree 全 passed，stitch 的 provenance `expected==actual`（a840717c… / c79abdb0…，各 10.0s），`check:duration` 20.0±0.5 ok，out.mp4 53278B；反向 5 节点给 `clips/a.mp4` 追加 1 个 0x00（43607→43608）后 stitch **failed**（a840717c… vs f2bf0a01…），而 out.mp4 仍被 ffmpeg 拼出 —— 旧口径会放过。
- **值得保留的诚实记录**：反向测试第一次「空转通过」——powershell 改字节的命令被 `cmd /C` 吃掉引号、实际没改，tamper 却过了；因此补了 `check: changed`（当前哈希必须 ≠ 清单记录）。这正是「可注册验收器」的实用样例，评审时值得看一眼。
- 改动：`engine/harness/src/{artifacts,sha256,verifiers}.rs`（新）、`{accept,lib,prompt,server,state}.rs`（改）、`scripts/experiments/vid-stitch-provenance{,-tamper}.json`（新）、`docs/TOOLS-MULTIAGENT.md`。

### t6 拉片真实 SRT 台词 + 真实帧图同时落位（studio-pages，attempt 2，completed）

- 交付：用上一会话同一条真实录屏（25.38s / 26fps）走完整链——真实 Rust `analyze` → 6 镜（场景检测 0 切点 → 5s 等距兜底，如实标注）/ 18 张真实截帧；配真实 SRT 10 条；用**真实前端源码** `lib/lapian/import.ts`（node 直接 import TS）逐条核对：9 条按字幕中点落位、1 条越界丢弃，两条跨切点均按中点归属；落位镜同挂 3 张真实帧图。`docs/LAPIAN.md` §四新增实测表、§六更新计数与 12 条断言明细。`scripts/regression.mjs` 新增 12 条拉片真实链断言与 `--lapian-chain-only` 开关；浏览器侧回归缝由 `?lapian-e2e=1` 门控（不带参数缝不存在），转发真实 `replaceData/gotoShot/importSrtText`。
- **Lead 交叉核对**：4 个改动文件均在；`--lapian-chain-only` 开关、`?module=lapian&lapian-e2e=1` 缝、`window.__lapianE2E`、同卡真解码断言都真实存在于 `regression.mjs`；`engine.rs:148` 的 `for _ in 0..4` 确认了「≥4 层深」的说法。
- **Lead 独立复跑**：用深层 TEMP（`.build-target\tmp\w\a\b\c\deeptmp`）跑 `cargo test -p yuncai-studio --lib` → `test result: ok. 59 passed; 0 failed; 5 ignored`，退出码 0。
- 成员真实输出：`--ignored` 5 passed（`YC_LAPIAN_TEST_VIDEO` 指真实录屏，6 镜/18 帧）；`--lapian-chain-only` 实跑 9/9 全绿；`vite build` 1.05s、`tsc -b` ✓。浏览器侧 3 条断言**按分工未跑**，留待 t8 串行全量（`npm run verify`）。
- 改动：`apps/studio/src-tauri/src/lapian_analyze.rs`（ignored 测试写出 lapian.json + `YC_LAPIAN_KEEP`）、`apps/studio/src/pages/LapianPage.tsx`、`apps/studio/scripts/regression.mjs`、`docs/LAPIAN.md`。`lib.rs` 未动，`components/lapian/**` 复用现有渲染路径。

### t3 验收审计口径改造（engine，attempt 1，completed）

- 交付：`server::acceptance_audit` 改收 `AuditFilter{label,since,engine}`；`since` 按 `state.created_at` 本地时间前缀比，`engine` 按 `state.code.harness_rs` 指纹（响应新增 `currentEngine`）；被排除的 run 记进 `skipped{beforeSince,noCreatedAt,label,engine}`，无 `created_at` 的显式排除而非混入。HTTP `GET /api/acceptance-audit?label=&since=&engine=`，`Engine::acceptance_audit_scoped` 同步但原签名不动（apps/studio 不受影响）。`scripts/{acceptance-audit,calibration}.ps1` 默认当前口径（`-Since` / `-AllHistory` / `scanned=0` 响亮警告），`calibration.ps1` 把历史可疑单列进快照文末「历史存疑」表，套件为 0 时响亮失败；顺手修 `rerun-after-quota.ps1` 没传 `-BaseUrl`。
- **Lead 独立复核**：`cargo test -p harness-rs --lib` → `test result: ok. 168 passed; 0 failed; 0 ignored`，退出码 0；9 个改动文件均在；`server.rs:1887` 的 `AuditFilter`、`:6124` 的 `acceptance_audit_since_scopes_out_history`、`docs/TOOLS-MULTIAGENT.md:311` 的历史状态横幅、两个脚本的默认 `Since='2026-11-12T00:00:00'` 都核实到位。
- 成员实跑（8791 + 真实账本，只读服务，跑完已杀，账本 30 分钟内零改动，未碰 8795）：旧口径 `-AllHistory` 扫 238 单、可疑 5 单（2 complete）；新口径默认扫 28 单、可疑 0 单、since 前排除 210 单。`basic-v1` 行「太简单·数据存疑」→「太简单」+ 历史存疑 1 单；`arc-eval-v2-c` 行「偏难·数据存疑」→「偏难」+ 历史存疑 3 单。两个脚本默认命令 exit 0；`-AllHistory` 可完整复现旧结论。
- **口径边界（如实记，别写成「修好了数据」）**：这是**审计口径切换**，不是把历史可疑单修好；账本只增不删、统计仍是全账本累计、QUOTA blocked 仍在分母里。`docs/REMAINING.md` A2 结论 II 写明取舍：选 ① 按时间切（离线可复核、0 配额），② `bench-clean:*` label 能让分母干净但要真重跑烧配额，留作配额恢复后的路并写了落地形状。`docs/CALIBRATION.md` 的 basic-v1 12→18 单是 11-12 22:23 那轮重跑的数据更新，非口径造成。
- 改动：`engine/harness/src/{server,state,core}.rs`、`scripts/{acceptance-audit,calibration,rerun-after-quota}.ps1`、`docs/{CALIBRATION,REMAINING,TOOLS-MULTIAGENT}.md`。其中 `TOOLS-MULTIAGENT.md` 仅加「历史状态（2026-11-12 当时的实现）」横幅并指到第 456 节 provenance，409k token 等历史数字一字未改（该文件 t2 也曾改，成员已报备）。

### t7 运行日志视图（studio-pages，attempt 1，completed）

- 交付：侧边栏 + 底部导航「日志」入口（ScrollText 图标）+ `?module=logs` 路由（`mock.ts` 的 `Module` 加 `"logs"`、`App.tsx` 渲染 `LogsPage`）。runs 列表复用任务页同一 `/api/runs`（`engineGet` 分发、`Run` 类型复用 `lib/harness-run-types`）；事件流复用任务页同一读取能力——桌面 `engine_events_since` 增量 offset（live 时每 2 秒拉新）、预览 SSE `/api/events?dir=`（服务端第 0 行重放后实时跟随）；事件行可展开看原始 data JSON。**`lib.rs` 未动**（`engine_runs`/`engine_events_since` 早已注册，零新命令）。过滤规则全在纯模块 `components/run-logs/logs-events.model.ts`（级别由事件类型/判定推导、关键字、时间），回归在 node 里直接 import 该 TS 锁规则。三态如实：引擎不可达横幅写明原因、无 run 空态引导、run 在跑绿点+「每 2 秒增量拉取」、过滤无匹配显示「当前过滤条件下 0 条（不过滤时 N 条）」；事件是 `events.jsonl` 原样字节，截断显示「已省略最早的 N 行」，零编造。
- **Lead 交叉核对**：7 个改动/新文件均在；`mock.ts:9` 的 `"logs"`、`App.tsx:186` 的 `{module === "logs" && <LogsPage />}`、`regression.mjs` 的 `--node-only` 与 §8.9 日志页断言（真实 runs/如实空态/如实降级三选一、无脚本错误、计数器）都真实存在。
- **Lead 复核的关键坑**：`apps/studio/.gitignore` 第 2 行旧规则 `logs`（不锚定）确实会静默吞掉 `src/components/logs/` 整个目录——`git check-ignore -v` 实证命中；成员把组件目录改名为 `run-logs/`，`git status --untracked-files=all` 确认 4 个新文件全部可见。**Lead 额外修因**：把该规则锚定为 `/logs`（根级 logs 仍忽略，子目录不再被吞），复核 `git check-ignore` 对 `src/components/logs/foo.tsx` 已不再命中、`apps/studio/logs/x.log` 仍命中。
- 成员真实输出：headless 实测（vite preview + 真实引擎 8795）列出 60 条真实 run，选中 `run-1794527350508002` 经 SSE 读到 12 条真实事件（run/init、run/code、harness/started、round/closed、run/outcome 全现身），无匹配关键字空态、级别过滤计数、展开 JSON、切第二条 run 跟随、无脚本错误——13 项全过；`--node-only` 实跑 14/14 全绿（含 t6 拉片 9 条）；`tsc -b` exit 0、`vite build` exit 0（880ms）。浏览器侧 5 条断言按分工留 t8 串行全量。
- 改动：`apps/studio/src/components/run-logs/*`（4 个新文件）、`pages/LogsPage.tsx`（新）、`App.tsx`、`Sidebar.tsx`、`BottomNav.tsx`、`lib/mock.ts`、`scripts/regression.mjs`；Lead 另改 `apps/studio/.gitignore`。

## 仍在跑 / 待解锁（不冒充已验收）

- 无。t1–t7 全部完成，t8 待调度器解锁后执行全量回归与打包。
- t8 独立验收 + 全量回归 + 重打安装包 — pending，依赖 t1–t7；环境简报已写入其任务描述。

## Lead 本轮额外改动（不属于任何成员写入范围）

- `.gitignore`（仓库根）：加 `.tmp-test/`、`.agent-teams/`（会话级状态/临时目录，防误提交）。
- `apps/studio/.gitignore`：把不锚定的 `logs` 规则改成 `/logs`，防止静默吞掉 `src/components/logs/` 这类组件目录（t7 实测踩到，改名 `run-logs/` 绕过；Lead 修因）。
- `apps/studio/scripts/verify.mjs`：harness exe 候选路径补 `.build-target/{debug,release}`；新增可选环境变量 `YC_HARNESS_RUNS`（传 `--runs <可写目录>`），不设则保持原行为。仅环境适配，**未改任何断言**。
- `apps/studio/src/lib/api-video.ts`：`VideoPlan.transitionDuration` 契约字段。

## Lead 全局静态一致性检查（t8 上手前）

在 t3/t6 已完成、t7 仍在跑的时点，跨全部四条前端/引擎线做了一次全局检查（不是成员各自的自证）：

- `apps/studio` 下 `node node_modules/typescript/bin/tsc -b` → 退出码 **0**，零错误。
- `apps/studio` 下 `node node_modules/vite/bin/vite.js build` → 退出码 **0**，`✓ built in 956ms`，产物 `index-CT-tZIHq.js` 884.35 kB / gzip 270.19 kB、`index-BJklYXvs.css` 90.98 kB；仅有 chunk >500kB 的分包建议警告（非错误）。
- 结论：canvas / video / studio-pages 三条前端线的改动在类型与模块引用层互相不冲突。这不替代 t8 的 headless 行为断言与实机抽验。

## 尚未执行（诚实列出，t8 负责）

- `npm run verify` 全量两套 headless 断言（串行，四条线都按分工没各自跑）。
- `cargo test -p yuncai-studio --lib -- --ignored` 的独立复核（video 自证跑过，Lead 未复跑）。
- 按 `docs/INSTALLER.md` 重打安装包并核对产物。
- 逐线 findings 闭环与「能交付 / 不能交付」结论。

---

# t8 verifier 独立验收（2026-11-13 12:0x–12:2x，全部串行、亲自复跑）

> 以下全部是 verifier 自己的进程与输出，**不抄成员/Lead 的数字**。Lead 的初稿与交叉核对记录完整保留在上方。
> 上方「尚未执行（诚实列出，t8 负责）」是 Lead 在 t8 上手前写下的待办快照，本节即那四条的逐条闭环（保留原文不覆盖）。
> 环境按简报：`PATH` 前置 `C:\Program Files\nodejs`（v24.20.0）；`CARGO_TARGET_DIR=<repo>\.build-target`；
> `TEMP/TMP=<repo>\.build-target\tmp\w\a\b\c\deeptmp`（≥4 层深）；`YC_LAPIAN_TEST_VIDEO` 指
> `<USER_HOME>\Videos\Captures\Customize - free_web_mcp - Cursor 2026-08-28 10-54-59.mp4`（25.38s 真实录屏）。
> 全程未碰 8795 上用户常驻 harness（每步前后 `/api/health` 均 200），未 git add/commit，未改任何实现代码。

## ① 六条验收门命令：命令 / 退出码 / 关键输出

| # | 命令 | 退出码 | verifier 亲跑的关键输出 |
| --- | --- | --- | --- |
| 1 | `cargo test -p harness-rs --lib` | **0** | `test result: ok. 168 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 11.70s`。含 t1 两条（`deterministic_pipeline_dispatches_each_node_exactly_once`、`deterministic_node_fails_loudly_on_bad_acceptance`）、t2 的 `pipeline_provenance_catches_tampered_upstream_artifact` / `provenance_passes_then_fails_after_one_byte_change`、t3 的 `acceptance_audit_since_scopes_out_history` 均 ok。 |
| 2 | `cargo test -p yuncai-studio --lib` | **0** | `test result: ok. 59 passed; 0 failed; 5 ignored; finished in 0.31s`（另有 2 条无害编译警告：`provider.rs` 未用 import、`lapian_analyze.rs` 的 `PathBuf`，非失败）。 |
| 3 | `cargo test -p yuncai-studio --lib -- --ignored` | **0** | `test result: ok. 5 passed; 0 failed; 59 filtered out; finished in 16.43s`：`renders_custom_transition_duration_with_title_card`、`renders_two_clips_to_mp4`、`analyzes_generated_video`、`analyzes_real_video_when_env_set`（真实录屏）、`ark_edit_live_via_model_center` 全部 ok。`YC_LAPIAN_TEST_VIDEO` 已按简报设置。 |
| 4 | `cd apps/studio; npm run verify` | **0** | `harness 已在跑，直接复用` → 预览 127.0.0.1:5199 → 画布交互 **82 条 PASS 全绿**（含 §22 资产选择器 10 条 + §23 节点设置 popover 11 条），页面回归自报 `共 81 项，通过 81，失败 0`（含拉片真实链 12 条、日志模型 5 条、日志页浏览器侧 5 条、`?lapian-e2e=1` 同卡帧图真解码 `imgs=3 decoded=3`），汇总 `✅ 画布交互：通过 / ✅ 页面回归：通过 / 全部通过`。 |
| 5 | `npx tsc -b`（apps/studio） | **0** | 零输出、零错误。 |
| 6 | `npm run build`（apps/studio） | **0** | `tsc -b && vite build` → `✓ 2349 modules transformed`、`✓ built in 1.69s`；`dist/assets/index-Carn8G4i.js` 897.86 kB / gzip 274.01 kB、`index-E1oeM7Jz.css` 91.63 kB。仅有 chunk >500 kB 的分包建议与 `__dirname` 的 Vite 未来版本提示（警告，非错误）。 |

> 逐条完整输出留档：`.build-target/t8-cmd{1..7}-*.log`（被 `.gitignore` 忽略，不进提交）。
> 项数说明：`canvas-ui-test.mjs` 不打印「共 N 项」总数，只逐条打 `PASS` 并在末尾打 `全部通过`；上表 82 由 verifier 按该套件 `PASS` 行数数出，`verify.mjs` 的退出码 0 已证明两套都无失败。

## ② 实机抽验（两项，均超出「读实现者自证」）

**抽验 A — 重跑 `vid-stitch-deterministic` 确定性流水线，核对 started 无重复 + 0 token（独立进程、独立账本）**
自起 `.build-target\debug\harness-rs.exe serve --port 8796 --runs <repo>\.build-target\t8-verify-runs`（跑完已 Stop-Process），POST `/api/pipeline/run` 传 spec `t8-vid-stitch-det` + `workspace_root=<repo>\.build-target\t8-pipeline-ws`：

- `started.count=4`，序列 **`clip-a, clip-b, merge, stitch`** —— 没有 t1 修掉的那组 `a,b,b,merge,merge,stitch,stitch` 重派；四项 `passed:true`、合并门 `gate:merge passed:true`、`attempts:1` 各一次、`ready=[]`、`failed=[]`。
- 最终状态 4 节点全 `passed`；共享工作区 `a.mp4` 43607B、`b.mp4` 11065B、`out.mp4` 53278B，`ffprobe` = **20.000000s**（两段各 10s）。
- **0 token / 0 run**：独立 runs root 下只有 `pipelines/t8-vid-stitch-det.json`，`run-*` 目录 0 个、含 `token|usage` 的 jsonl 0 个、`GET /api/runs` 返回 `{"runs":[],"total":0}`；每条确定性节点日志写明「尝试 1 次；退出码 0」，`clip-a.log` / `stitch.log` 验收统计分别为 1/1、2/2。
- 结论：t1 的 `dispatched` 去重与「确定性节点不建 run」在本轮代码上确实生效，不是单测里的模拟。

**抽验 B — 真实浏览器（非 headless 脚本）打开日志页 + 画布资产选择器**
`vite preview :5201` + 用户 Chrome 实机操作（UIA 读窗口文本）：

- `?module=logs`：**60 条 run** 真实列出；选中 `run-1794527350508002` 读到 **12 条真实事件**（`run/init`、`run/code`、`run/labels`、`harness/started`、`jev/decision`、`round/closed verdict=pass`、`run/outcome outcome=complete` …），计数串「过滤后 12 / 共 12 条事件」；输入 `zzz-no-such-event` 后如实变成「过滤后 0 / 共 12 条事件」+「没有匹配的事件：当前过滤条件下 0 条（不过滤时 12 条）」，**没有把空渲染成正常**。数据来自 8795 上真实 harness 账本，非 mock。
- `?module=assets`：新建一条真实文本素材「t8 验收素材 / 这是 t8 实机抽验建的文本素材」→ `共 1 条`。回画布点「从资产库加图」：选择器显示「与「资产」页同一份素材 · 共 1 条」且列出同一条（证实同源）；选中后 `已选 1`，「加入画布（1）」→ 画布 `1 节点 · 0 连线`、节点带标题 `t8 验收素材`、类型 `text`、正文一起带入，提示「已从资产库加入 1 个节点」。再点该节点的「节点设置」→ 就地弹出 popover（标题/正文与节点一致，写明「与右侧属性面板共用同一份节点状态」）。
- 收尾：通过资产页把这条验收素材删回 `共 0 条`；关掉自开标签页、`5201` 预览与 `8796` 私有服务均已停。**8795 全程 200，未被杀、未被抢端口。**

## ③ 按 docs/INSTALLER.md 重打安装包（含一次环境冲突与解法，如实记）

命令 `cd apps/studio; npx tauri build`（文档指定的唯一正确入口；`beforeBuildCommand` 会自动 `npm run build` + `cargo build --release -p harness-rs`）。

- **第一次 exit 1，纯环境冲突**：`failed to remove file target\release\harness-rs.exe`（`os error 5`）。原因是用户常驻的 8795 服务正在**执行**这个 exe（Windows 不允许覆写运行中的映象）。按简报**不得杀 8795**，所以没有停服务：把该 exe **改名**到 `.build-target\t8-8795-locked-harness-rs.exe.bak`（Windows 允许重命名运行中的 exe），改名前/后 `/api/health` 均 200、进程 42320 仍在；cargo 随后可自由重建新 exe。
- **第二次 exit 0**：`Finished \`release\` profile` → `Built application at: target\release\yuncai-studio.exe` → WiX `candle`/`light` + NSIS `makensis` 都成功，`Finished 2 bundles`，耗时 375.3s（`12:19–12:25`）。

| 产物 | 大小 | 生成时间 | 校验 |
| --- | --- | --- | --- |
| `target\release\bundle\msi\云章工作室_0.1.0_x64_zh-CN.msi` | 10,862,592 B / **10.36 MiB** | 2026-11-13 12:24:41 | `scripts\verify-msi-payload.ps1` **exit 0**：`payload ...\yuncai-studio.exe (18204160 bytes)`、`version: 云章工作室 0.1.0`、`结果：通过` |
| `target\release\bundle\nsis\云章工作室_0.1.0_x64-setup.exe` | 7,107,221 B / **6.78 MiB** | 2026-11-13 12:25:01 | 与 MSI 同一次 `tauri build` 产出 |
| `target\release\harness-rs.exe` | 4,982,272 B | 2026-11-13 12:19:34 | 本轮源码重编（此前 08:18 的旧 exe 4,764,672 B 已被 8795 占用，改名让位） |
| `target\release\yuncai-studio.exe` | 18,204,160 B | 2026-11-13 12:25:03 | 与 MSI 载荷字节数一致 |

MSI 管理安装（`msiexec /a`）只读展开核对：`PFiles\云章工作室\engine\harness\harness-rs.exe` = **4,982,272 B**（与盘上新编 exe 一致，不是旧引擎）、`benchmarks\` 18 个文件、`templates\` 5 个文件、`scripts\` 目录齐全——`tauri.conf.json` 的 `resources` 没有漏项。对照上一轮（2026-11-12 22:03）的 10,661,888 B / 6,963,016 B，本轮两个包都确实变大且时间戳更新。

> 未在本机覆盖安装（避免打断开发版与现有数据），符合 INSTALLER.md 的既有做法。
> 改名让位留下的 `.build-target\t8-8795-locked-harness-rs.exe.bak` 是旧 exe 的一份副本（8795 仍持有其句柄，删不掉），位于 `.build-target/` 内且被 `.gitignore:27` 忽略，**不会进提交**，也不影响 8795 继续运行；待用户自行停掉 8795 后可随手删除。

## ④ 交叉复核结论与 findings

四条线（engine t1/t2/t3、canvas t4、video t5、studio-pages t6/t7）的交付物在**同一份工作树**上被 verifier 用全量套件、真流水线、真浏览器、真安装包四个层面各验一遍：

- engine：168 条单测 + 独立进程重跑确定性流水线（started 无重复、0 run/0 token）+ 打包进 MSI 的是本轮重编引擎。
- canvas：82 条 headless 断言 + 实机「资产页建素材 → 画布选择器同源 → 插入落节点 → 节点设置 popover」全链。
- video：`--ignored` 里两镜直出 / 自定义转场时长带片头卡真跑 ffmpeg + 真实录屏分析，59+5 全绿；页面回归 81 项含视频页 11 项。
- studio-pages：日志页实机读到真实 60 run / 12 事件 + 诚实空态；拉片 12 条真实链断言（含同卡帧图真解码）在全量 verify 里全绿。
- Lead 提醒的坑已核实：`git status --untracked-files=all -- apps/studio/src/components/run-logs` 能列出 **4 个新文件**；`apps/studio/.gitignore` 第 2 行已是锚定的 `/logs`。

**findings：无阻塞项，为空（0 条）**。逐条复现/期望均通过，没有需要退回对应线修的文件+行级问题。仅记录 3 条非阻塞观察，不构成交付门槛：

1. 编译警告：`apps/studio/src-tauri/src/lapian_analyze.rs:10` 的 `use std::path::{Path, PathBuf}` 里 `PathBuf` 未用、`src/provider.rs:362` 的 `std::io::Write` 未用；`crates/yz-kernel/src/provider.rs:595` 的 `let mut body` 不必 mut。期望：后续清理，当前不影响任何测试/构建退出码。
2. `npm run build` 与 `npx tauri build` 的 Vite 输出有 chunk >500 kB 与 `__dirname` 未来不兼容提示，均为警告；期望：后续做 code-splitting / 换 `import.meta.dirname`，当前产物可用。
3. 打包需要「运行中的 release harness 让位」这一环境前提（本次用改名解决）。期望：INSTALLER.md 可补一句「若 8795 正跑着仓库 `target\release\harness-rs.exe`，先把该 exe 改名让位再 `tauri build`，不要杀用户服务」；不补也不影响本次产物正确性。

## ⑤ 最终结论：**能交付**

理由：验收门 6 条命令全部 exit 0（168 / 59 / 5 ignored / 画布 82 + 页面 81 / tsc 0 / build 0）；两项实机抽验（确定性流水线 0 重复 0 token、日志页与画布资产选择器真实数据）都通过；按 INSTALLER.md 重打的 MSI 与 NSIS 时间戳/大小均为本轮新产物，MSI 载荷校验 exit 0、内置引擎为本轮重编版本；findings 为空，只有 3 条非阻塞观察。提交前 Lead 只需按既有清单统一 `git add` 未跟踪文件（含 `run-logs/` 4 个文件、`docs/ACCEPTANCE-2026-11-13.md`、`engine/harness/src/{artifacts,sha256,verifiers}.rs`、`scripts/experiments/*.json`），不需要任何返工。

（t8 verifier 写入边界：仅追加本节 + `docs/REGRESSION.md` 的回归快照；未改实现代码、未 git add/commit。）
