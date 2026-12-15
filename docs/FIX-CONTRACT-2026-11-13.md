# 修复契约与环境简报（2026-11-13，F1–F10 唯一接口来源）

> 面向：`yuncai-risk-fixes` 团队的 13 个下游任务。**先读本文再动手**；本文的裁定是
> 跨端接口的唯一来源，不要各自发明形状。静态审查原文见用户消息；代码事实以本仓库
> `HEAD d6fc9c37` 为准（本文为 Captain 实读代码后写成，非照抄审查报告）。
> 与 `docs/ACCEPTANCE-2026-11-13.md` 的「能交付」结论不冲突：这是更宽范围的治理。

## 0. 环境简报（所有 Rust / 前端任务必读，照抄即可）

- Node：`C:\Program Files\nodejs` 是 v24.20.0，需前置 PATH；nvm 默认 v16 不可用。
  前端命令前缀：`$env:PATH='C:/Program Files/nodejs;'+$env:PATH`
- Rust target：`$env:CARGO_TARGET_DIR='D:/software/code/ideas/yuncai/.build-target'`
  （默认 `target\` 下 `.cargo-lock` 写不了）。
- Rust TEMP/TMP：`$env:TEMP='D:/software/code/ideas/yuncai/.build-target/tmp/w/a/b/c/deeptmp'`
  `$env:TMP=$env:TEMP`（**≥4 层深**：`engine.rs::pick_harness_exe` 从 exe 目录往上走查
  4 层找 `target\{release,debug}\harness-rs.exe`，TEMP 太浅会假红；`temp_dir unwrap`
  否则 87 条假失败）。
- **8795 是用户常驻 harness**（执行 `target\release\harness-rs.exe`，runs=
  `%LOCALAPPDATA%\harness\runs`）：**严禁杀、严禁抢端口**；前后 `/api/health` 应为 200。
  需自起服务用 **8796** + `serve --runs <仓库内可写目录>`，跑完 `Stop-Process` 收掉。
  `apps/studio/scripts/verify.mjs` 会走「已在跑，直接复用」（它 `fetch /api/health`，
  若没跑则 `spawn <exe> serve --port 8795 [--runs …]`）。
- 全程不得 `git add` / `git commit`；未跑的项目如实标「待验」，不冒充 green。

**回归基线（11-13 t8 verifier，见 `docs/ACCEPTANCE-2026-11-13.md` 与 `docs/REGRESSION.md`）**：

| 命令 | 基线 |
| --- | --- |
| `cargo test -p harness-rs --lib` | exit 0，168 passed / 0 failed / 0 ignored |
| `cargo test -p yuncai-studio --lib` | exit 0，59 passed / 0 failed / 5 ignored |
| `cargo test -p yuncai-studio --lib -- --ignored` | exit 0，5 passed（`YC_LAPIAN_TEST_VIDEO` 指真实录屏） |
| `cd apps/studio; npm run verify` | exit 0，画布 82 条 PASS + 页面回归「共 81 项，通过 81，失败 0」 |
| `npx tsc -b`（apps/studio） | exit 0，零错误 |
| `npm run build`（apps/studio） | exit 0，`dist/assets/index-*.js` ≈897.86 kB / gzip 274.01 kB |

`--ignored` 需要 `YC_LAPIAN_TEST_VIDEO=<USER_HOME>\Videos\Captures\Customize - free_web_mcp - Cursor 2026-08-28 10-54-59.mp4`。
`npm run verify` 是唯一的全量门：各线只跑自己的局部命令，全量留给最终 `t-verify` 串行复跑。

## 1. 代码事实（Captain 实读，纠正审查报告里易误读的点）

- `server.rs` 现为 **8052 行**（不是 7567），`read_new_lines` 在 `:3054` 确实
  `read_to_end(&mut buf)`；`events_since` (`:3077`) 返回 `{"lines","offset"}` 供**进程内引擎**
  使用；`stream_events` (`:3094`) 的 SSE 从 `offset=0` 重放全部已有行后每 500ms 追新增。
- 认证现状（`:3433`）：`YC_HARNESS_TOKEN` **可选**，不设/空串 → `serve_token_ok` 直接 true；
  校验头是 `X-Harness-Token`。`handle` (`:3444`) 的 `OPTIONS` 预检 **必须排在 413/令牌闸之前**
  （已有注释：否则 `POST/DELETE` 卡死在预检 401）。已有 `413` 请求体上限（默认 8MB，
  `YC_HARNESS_MAX_BODY` 覆盖）、并发 64（`YC_HARNESS_MAX_CONNS`）、`set_read_timeout(10s)`
  读头 + 之后 30s。
- **CORS 现状**：`respond` (`:3370`)、SSE head (`:3103`)、`204` (`:3482`)、`413` (`:3499`)、
  `401` (`:3506`)、`503` (`:4154`) 全部硬编码 `Access-Control-Allow-Origin: *`，
  `Allow-Headers` 仅 `Content-Type`（预检那处含 `X-Harness-Token`）。
- `verify.mjs` 对 harness 的请求是**简单 GET**（`/api/health`、页面 `/api/runs`、SSE），
  不带 `X-Harness-Token`；前端 `engine-api.service` 走 `HARNESS_BASE` 的 fetch 同样不带自定义头。
- `App.tsx:1–18` 静态 `import` 了 13 个页面组件（含 Canvas/Video/Lapian/Logs）。
- `tauri.conf.json:45` 写死 `resources` 源路径
  `"../../../target/release/harness-rs.exe" -> "engine/harness/harness-rs.exe"`；
  `beforeBuildCommand` = `npm run build && cargo build --release -p harness-rs --manifest-path ../../Cargo.toml`。
- `lib.rs`：`save_as` (`:482`) 有 `check_export_source`（数据目录 + engine runs）；
  `write_bytes` (`:523`)、`write_text` (`:847`)、`save_as` 的 `to` 走 `check_write_path` (`:765`)
  —— **root 之外只按扩展名白名单**（json/md/csv/txt/png/html/diff）+ 系统目录拒绝，
  注释自认「伪造的对话框路径无法区分，主目录 foo.json 仍可写」；
  `image_transform` (`:538`) 与 `analyze_lapian_video` (`:732`) 收渲染层传入的 `source`/`video`；
  已有单测 `save_as_creates_missing_parent_directories` / `write_path_rules_accept_app_files_and_reject_the_rest` /
  `export_source_only_accepts_owned_roots`。

## 2. 写入范围互斥表（硬约束）

| 文件 / 路径 | 唯一持有者（严格串行） |
| --- | --- |
| `engine/harness/src/server.rs` | `engine-sec`（F1 → F7）→ `engine-scale`（F5b → F6 → F10b），**单写者链** |
| `engine/harness/src/main.rs` | `engine-sec`（仅 F1 加 CLI 开关） |
| `engine/harness/src/lib.rs` | `engine-scale`（F6/F10b 加 `mod` 声明；不得改其它逻辑） |
| `engine/harness/src/dsh.rs`、`docs/TOOLS-MULTIAGENT.md`、`docs/REMAINING.md` | `engine-boundary`（F2 → F9） |
| `apps/studio/src-tauri/src/models.rs`、`crates/yz-kernel/src/provider.rs` | `studio-rust`（F3） |
| `apps/studio/src-tauri/src/lib.rs`、`tauri.conf.json`、打包脚本、`docs/INSTALLER.md` | `studio-rust`（F4 → F8，`tauri.conf.json` 内部再串行） |
| `apps/studio/src/components/run-logs/**` | `studio-frontend`（F5f） |
| `apps/studio/src/App.tsx`、vite 配置、回归脚本 | `studio-frontend`（F10f） |
| `docs/FIX-CONTRACT-2026-11-13.md` | 本文件，`t-scope` 已交付，下游只读 |
| `docs/ACCEPTANCE-2026-11-13-fixes.md`、`docs/REGRESSION.md` | `verifier`（最终门） |

**禁止**：任何实现任务改 `docs/ACCEPTANCE-2026-11-13.md`（历史验收记录，保留原文）；
任何成员不得改别人的写入范围；不得 `git add/commit`。

## 3. 逐 finding 的明确裁定（下游照此实现，不得留「待定」）

### F1 独立 serve 默认要求令牌 + 来源白名单（`engine-sec`）

**裁定：默认启用令牌，同时保留一条可审计的显式开发豁免。**

- `serve_token_ok` **保持原语义**（设了 `YC_HARNESS_TOKEN` 就要求 `X-Harness-Token` 一致；
  不设/空串 → 放行）。**「默认要求令牌」由 CLI 入口 `cmd_serve` 保证**，不动 `serve()`：
  1. 显式 `YC_HARNESS_TOKEN` → 用它；
  2. 否则 `cmd_serve` 生成一次性随机 token，写入
     `<runs_root>/.harness-token`，stderr 打印 token + 路径，并 `set_var` 注入本进程；
  3. 仅当显式传 `--allow-unauthenticated-loopback`（或 `YC_HARNESS_ALLOW_ANON=1`）时才
     恢复旧的「不设即放行」行为，且**必须打印醒目警告**。
  这样 Tauri 进程内 Engine（`server::serve()` 直调）与既有单测完全不受影响。
- **兼容三条路径（都不能红）**：
  - `verify.mjs`：`harnessUp()` 只 `fetch /api/health`。**`/api/health` 也要令牌**
    （既有单测 `token_gate_blocks_and_allows` 断言设了 token 时无 token → 401，
    不能免认证）；因此 `verify.mjs` 自起临时服务时**必须显式传
    `--allow-unauthenticated-loopback`**（只允许改「启动」那一行 args，
    不改任何断言与项数），页面经 `engineGet` 的 fetch 不带 token 时依赖
    `ACAO: null` 的如实降级。8795 已在跑则走「直接复用」，不动。
  - **8795 用户常驻服务**：它是既存进程、不受新二进制影响；不要动它。F1 的实测在
    **8796 私有服务**上做。
  - **Tauri 进程内 Engine**：`engine_events_since` / `engine_runs` 是 `invoke`，**不经过
    HTTP `handle`**，因此不需要也不应该要求令牌；F1 不得改动进程内路径。
- CORS：去掉所有 `Access-Control-Allow-Origin: *`（`respond` / SSE head / 204 / 413 /
  401 / 503 六处），改为 `cors_allow_origin_line()` 按每请求 `Origin` 回显：
  **`YC_HARNESS_ALLOWED_ORIGINS`（逗号分隔）覆盖；默认只放行回环来源**
  （`http://127.0.0.1:<port>` / `http://localhost` / `http://[::1]`），
  这正是 vite preview 的来源 —— 既有单测
  `health_endpoint_serves_cors_for_preview` 要求 health 响应带 ACAO 头，
  `options_preflight_passes_even_with_token_gate` 要求回环预检 204，所以**不能**
  写成「默认空白名单回 403」。未命中白名单回 `Access-Control-Allow-Origin: null`；
  预检 `OPTIONS` 未命中白名单回 `403`；`Access-Control-Allow-Headers` 统一补
  `X-Harness-Token`。
- 写接口（POST/DELETE）跨站防护：带 `Origin` 的浏览器请求必须命中白名单，
  否则在 413/令牌闸之前回 403；无 `Origin` 的本机 CLI/curl 仍必须过令牌闸。

### F7 请求头/整请求时限（`engine-sec`，在 F1 之后同文件）

- `handle` 头部循环加：请求行 ≤ 8 KiB、头部总字节 ≤ 64 KiB、头部行数 ≤ 128、
  从 accept 到读完头的**绝对截止时间** ≤ 10s（用 `Instant` 判定，不能被滴灌重置）。
  超限回 `431 Request Header Fields Too Large` 或 `400`，并计入测试。
- **不得误伤 `verify.mjs`**：它只发短 GET + 少量头；F7 的阈值远大于它。
- body：保留现有 8MB 上限，可选增加全局并发内存预算（`AtomicUsize`，超限 503），
  但不得降低现有单请求 8MB 门（回归脚本会传较大 spec）。

### F5 事件日志分页（后端 `engine-scale` / 前端 `studio-frontend`，**同一份形状**）

**接口形状（唯一，双端必须一致）**：

- 常量：`MAX_EVENT_BATCH_BYTES = 256 * 1024`、`MAX_EVENT_BATCH_LINES = 500`。
- `read_new_lines(path, offset)` **保留签名与语义**（进程内 `events_since` 与既有 5 条
  单测依赖它），改为**有界增量读**：从 offset 起最多读 `MAX_EVENT_BATCH_BYTES`、
  最多 `MAX_EVENT_BATCH_LINES` 行，末尾半行不发、offset 不前进；返回 `(lines, next)`。
  单次内存与传输都有上界，不 `read_to_end`。
- 进程内 `events_since` 返回 `{"lines","offset","truncated":bool,"total_bytes":u64}`：
  `truncated=true` 表示本次未追到文件末尾，调用方需继续用返回的 `offset` 拉下一批。
- **SSE 契约保持 `GET /api/events?dir=`**（路径与方法不变）：服务端重放改为「从文件
  **末尾 N 行**（默认 2000，上限 `MAX_EVENT_BATCH_LINES×4`）开始，按批写 `data:` 帧」，
  并在首个 `data:` 帧发一条**控制行**（见下方形状）；之后继续用有界 `read_new_lines`
  追新增。响应头不再 `ACAO:*`（见 F1）。
  **控制行形状（修正，双端必须照此）**：必须是 `parseEventLine` 能识别的合法 JSON
  事件行，**用 `type` 而不是 `kind`**：
  `{"seq":0,"time":"","type":"harness/log-window","data":{"omitted":N}}`，
  `omitted` = 文件总完整行数 − 本次实际发出的行数（服务端算，前端不编）。
  `logs-events.model.ts` 的 `parseEventLine` 对 `type === "harness/log-window"` **返回
  `null`（控制行不进事件列表）**，并新增纯函数 `parseLogWindow(raw): number | null`
  供 hook 读取 `data.omitted`。**不要用 `data: {"kind":...}`**：`parseEventLine:71-72`
  要求 `record.type` 非空，否则整行被丢，`omitted` 传不到前端。
- 前端 `use-run-logs.hook.ts`：桌面路径每 2 秒调 `engine_events_since`，按 `truncated`
  **循环分批拉**直到 `false`，一次 `setEvents` 合并一批（禁止逐行 setState）；
  SSE 路径按 `data:` 帧累积成批再提交；**`append(raw)` 先判 `parseLogWindow`：
  是控制行就只记 `serverOmitted`、`eventsRaw` 不自增、不进 `parseEventLines`**，
  避免「共 N 条事件」虚高。`MAX_EVENT_LINES=2000` 的 UI 上限保留；返回给页面的
  `omitted` 合成口径要如实：服务端省略数（`serverOmitted`）+ UI 截断数
  （`eventsRaw - events.length`），文案标明两者来源，不把服务端省略数伪装成 UI 截断。
- 验收：造一个 >1MB 的 events.jsonl，断言单次返回 ≤256KB/500 行、游标能追到末尾不丢行、
  `omitted` 与实际省略数一致；控制行 `harness/log-window` 不进事件列表且不抬高
  `eventsRaw`；`--node-only` 里日志模型断言（含新增 `parseLogWindow` 单测）与
  `npm run verify` 的日志页 5 条浏览器侧断言不回归。

### F6 账本增量汇总（`engine-scale`）

**裁定：选「可重建的增量汇总快照 + 流式倒读」，不选 SQLite**（理由：账本只增不删、
`Cargo.toml` 无 sqlite 依赖、引入新库会扩大回归面；快照可删可重建，原账本不动）。

- 在 runs root 维护 `ledger-index.json`：记录每个 run 目录的 `mtime/size` 与统计所需
  字段（created_at / label / engine / verdict / outcome），**增量**只处理新增或变化的
  run；缺失/损坏时**从原始账本全量重建**（确定性、可离线复核）。
- scorecard 与 `/api/acceptance-audit` 改用索引（结果口径必须与旧全量扫描**逐字段一致**，
  用真实账本或造样本对比）。
- 评分历史 JSONL：用**流式倒读**（从文件末尾按块反向读，取末尾 N 条即停），不再
  `read_to_string` 整份载入。保留 t3 的 `since/label/engine` 过滤与 `skipped` 计数语义。
- 新单测：等价性（旧算法 vs 索引）、快照重建、倒读分页。

### F2 DSH 运行边界（`engine-boundary`）

统一口径为 **「事后检测和停止」**：白名单外工具调用 = 该轮判负 + 立即停机
（`run/halted`，`policy::violations` 在轮末检查），**不是调用前拒绝**。
`patch disabled` 在本机 DSH 不生效、网络隔离依赖上游沙箱能力且**当前未实现**——
文档中不得出现「已具备调用前拒绝」「无网络」「完整沙箱」等表述；上游不可用时应
**明确拒绝声称具备隔离保证**。建议写清：不可信任务用隔离工作区 + 受限运行环境。
`dsh.rs:25` 只做注释/文档化边界澄清（可加 `pre_call_policy` 钩子但**必须如实返回
「不支持」**），不得假造拦截能力。`REMAINING.md` B3 保持「调用前拒绝 ❌」、
B4 保持「未做（依赖上游）」。

### F3 非回环强制 HTTPS（`studio-rust`）

用 URL 解析器（已有 `ureq`/`url` 能力范围内，优先复用现有依赖）校验 scheme + host：

| URL | 结果 |
| --- | --- |
| `https://任意主机` + 凭据 | ✅ 放行 |
| `http://127.0.0.1` / `http://[::1]` / `http://localhost` | ✅ **放行**（本地媒体桥、假桥测试依赖，硬约束） |
| `http://非回环主机` + `Authorization` / `X-Bridge-Token` | ❌ 拒绝，文案「非回环地址必须使用 HTTPS，否则凭据会明文传输」 |
| 非法 URL / 缺 host / 其它 scheme | ❌ 拒绝并重申格式 |

覆盖 `models.rs:115`、`provider.rs:201/357/674/785`。若产品需要「用户坚持远程 HTTP」，
必须走显式二次确认（前端 UI 提示 + 保存时再校验），**不得静默允许**。

### F4 Tauri 文件授权句柄（`studio-rust`）

- 由 Rust 端 `tauri-plugin-dialog` 的 save/open 对话框选择文件，返回一个**一次性授权
  句柄**（进程内 `HashMap<handle, PathBuf>` + 单调 id，消费即失效）；`save_as` /
  `write_bytes` / `write_text` / `image_transform` / `analyze_lapian_video` 等收路径的
  命令**只接受句柄或已授权根内路径**，渲染层传任意绝对路径一律拒。
- **兼容**：应用数据目录内的既有调用（`dataDir\boards\*`、`studio\*`、`assets\*`）
  继续按 `within_data_root` 放行，避免全量改前端；`asset://` 图片渲染必须不回归
  （`assetProtocol.scope` 从 `["**"]` 收紧到「应用数据目录 + 用户明确选择的文件」，
  动态 scope 需确认 Tauri 2 的 `assetProtocol.scope` 是否支持运行时添加；若不支持，
  **保留数组但把 glob 收窄到数据目录**，并在文档里如实标注剩余边界）。
- 需要改的前端调用方（精确清单，只限这些，避开 F5f 的 `run-logs/**` 与 F10f 的
  `App.tsx`）：`apps/studio/src/lib/api.ts` / `api-base.ts` 里封装 `save_as`/
  `write_bytes`/`write_text`/`image_transform`/`analyze_lapian_video` 的那一层，
  以及 `apps/studio/src/components/canvas/**`、`apps/studio/src/pages/LapianPage.tsx`、
  `apps/studio/src/pages/HistoryPage.tsx`（批量导出）中直接传路径的调用点。
  **F4 成员先在契约实现里列实际命中的调用点**，不得顺手改 `App.tsx`。
- 新增 Rust 单测：伪造绝对路径被拒、句柄消费一次后失效、数据目录内路径仍可用。

### F8 staging 打包（`studio-rust`，在 F4 之后）

耦合解法（**裁定**）：`tauri.conf.json:45` 的 `resources` 源路径**保持不动**
（`../../../target/release/harness-rs.exe`），由 `scripts/build-release-staging.ps1`：

1. 用 `$env:CARGO_TARGET_DIR=<repo>\.build-target\release-staging` 跑
   `cargo build --release -p harness-rs`（独立 target，绝不碰 `target\release\`）；
2. 把 `<staging>\release\harness-rs.exe` **复制**到 `target\release\harness-rs.exe`
   —— 若该目标正被 8795 执行（Windows 不允许覆写），脚本**检测文件占用**：
   占用时把 staged exe 复制到 `target\release\harness-rs.exe.pending` 并明确报错提示
   「请先停 8795 或用 `--bundle-from` 指定替代路径」，**绝不改名/杀进程**；
   未占用时正常复制；
3. `beforeBuildCommand` 改为只 `npm run build`（去掉 `cargo build --release -p harness-rs`），
   引擎 exe 由 staging 脚本产出，再 `npx tauri build`。
- 更新 `docs/INSTALLER.md`：写清新流程、保留 `verify-msi-payload.ps1` 校验，
  并补一句「若 8795 正跑着 `target\release\harness-rs.exe`，不要杀服务，用 staging 脚本」。
- 验收：8795 前后 `/api/health` 均 200；staging 产物存在；MSI 载荷校验 exit 0。
- 注：`scripts/build-installer.ps1` 是旧 egui 壳的遗留（`yuncai-desktop`），**不复用**，
  新脚本单独命名，避免误覆盖。

### F9 文档口径（`engine-boundary`）

以 `ACCEPTANCE-2026-11-13.md` / `REGRESSION.md` 为源：`REMAINING.md` 头日期改
**2026-11-13**；首页回归数 **105 项（画布 59 + 页面 46）→ 画布 82 + 页面 81**；
F 段删掉「缺口集中在 … B1（C3 编排）」的过期表述（B1 已于 11-10 完成）；
分别统计「可写代码项 / 等配额项 / 上游阻塞项 / 设计上不做项」并注明计数范围
（例如本轮 F1–F10 中可写代码项 8、需上游能力 2 之类，**以实际分节数为准**）；
「约 10 项」与 A/B/C/D/E 的计数口径统一；能力验证与工程进度分开写。
`scripts/check-doc-links.ps1` exit 0。

### F10 有界拆分（`engine-scale` 后端 / `studio-frontend` 前端，最后做）

- 后端：`server.rs` 只做**有界抽取**（把报表/账本、流水线、审计三块中至少 2 块及其
  测试移到 `server_*.rs` 子模块并在 `lib.rs` 注册），**不是全量重写**；所有 HTTP 路由、
  响应形状、单测行为不变；`cargo test -p harness-rs --lib` 仍 ≥168 全绿。
- 前端：`App.tsx` 用 `React.lazy` + `Suspense` 按需加载，优先拆
  `CanvasPage` / `VideoPage` / `LapianPage`（其次 `LogsPage` / `HarnessPage`）；
  `?module=` 路由与全部页面回归断言不变；构建首屏 chunk 应明显小于 897.86 kB；
  `npm run verify` 的画布 82 + 页面 81 不回归。
- 两者都在各自线的其它任务完成后执行；不得改变任何对外契约。

## 4. 全局验收（`verifier`）

逐条命令 + 退出码 + 关键输出，写 `docs/ACCEPTANCE-2026-11-13-fixes.md`，
追加快照到 `docs/REGRESSION.md`；逐条给 F1–F10「已闭环 / 部分 / 待验」结论与证据；
findings 阻塞项退回、非阻塞观察如实记；不冒充 green。主门：
`cargo test -p harness-rs --lib` / `cargo test -p yuncai-studio --lib` /
`… -- --ignored` / `npm run verify` / `npx tsc -b` / `npm run build` /
`pwsh -File scripts/check-doc-links.ps1`，外加 8796 私有 serve 的 F1/F7 实测与 F8
staging 在 8795 运行时不覆盖其 exe 的核对。

## 5. 计数口径说明（给 F9 与用户对齐）

本轮审查列出 **10 条 finding**（编号 1–10；F1–F10 一一对应）；其中 P1 2 条、
P2 7 条、P3 1 条。「t1–t8 共 7 个功能点」是上一批交付的口径，与本轮 10 条治理项
**不是同一把尺子**，文档里分开写，不要混算。外部阻塞（配额、上游实时 usage、
图生视频能力、明确不做的本地训练）不计入代码缺陷，见 `REMAINING.md` A/C/D 段。
