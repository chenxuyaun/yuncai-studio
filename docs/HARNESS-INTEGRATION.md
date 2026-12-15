# 云章 × harness 集成

云章的「任务」页把长程 harness 的状态直接嵌进客户端。

> **2026-11-11 架构变更**：桌面版引擎已**内置进云章进程**（Tauri commands + 事件，
> 无 HTTP/SSE/端口）。下面「结构/怎么跑/接口」已按新架构改写；
> 「端口可配置（2026-11-10）」一节保留作历史，但已被取代（见该节开头）。
> `harness-rs serve` 仍然存在 —— 只作为 CLI/评估脚本的兼容入口，与桌面共用同一个核心。

## 结构

```
云章 (Tauri + React)
  ├─ 任务页 / 创作台 ── invoke("engine_*") ──▶  harness_rs::core::Engine（进程内）
  │                                   │
  │                 app.emit("engine-event") ◀── EventSink（run/started、run/settled、queue/updated…）
  │                                   │
  │                                   ▼
  │                        engine/harness/src/server.rs 同一批函数
  │                                   │  读写 state.json / rounds/*/audit.json / events.jsonl
  │                                   ▼
  │                        run 记录 (%LOCALAPPDATA%\harness\runs\<run-id>\)
  │
  └─ 每条 run = `harness-rs run` 子进程（执行模型：取消要能按进程树杀）
        ▲ exe 路径解析：资源 engine/harness/harness-rs.exe → 并排 → 仓库 target（见 engine.rs）
```

crate 布局：`engine/harness` 是 **lib（`harness_rs`，全部引擎逻辑）+ bin（CLI）**。
云章 `src-tauri` 直接链接 lib；HTTP 兼容层与进程内门面调用**同一批函数**
（`core::Engine` 只是门面，不复制业务逻辑），所以不存在两套实现漂移。

**云章不推断任何东西**：列表、每轮判定、每条验收的退出码与输出、体检结论，全部是
harness 写进磁盘的原文经引擎转出来。所以页面与 `report.html` 不可能各说一套。

## 怎么跑

1. **桌面版**：没有要启动的东西。安装包自带 `engine\harness\`（exe + 模板 + 套件 + 网关脚本），
   应用启动时建引擎、打开任务页时准备模型网关代理（8402）。
   「停止/重新启动」控制的是内置引擎（拒收新单 + 杀活动 run 树 / 清标记 + 泵现有队列）。

2. **脚本 / 无头评估**（CLI 兼容模式）：

   ```powershell
   cd D:\software\code\ideas\yuncai
   cargo build --release -p harness-rs
   pwsh -File scripts\start-harness.ps1        # 默认 8791，-Port 可改
   # 或直接：target\release\harness-rs.exe serve --port 8791
   ```

   加固（只影响这个兼容入口，桌面版没有它）：只绑 127.0.0.1；10s 请求头 / 30s 读写超时；
   body ≤8MB（413）；并发 ≤64（503）；`YC_HARNESS_TOKEN` 设置后要求 `X-Harness-Token`
   完全一致（401）。`npm run verify` 的 preview 浏览器链路就靠这条 HTTP 回落。

3. 跑云章（开发模式）：

   ```powershell
   cd D:\software\code\ideas\yuncai\apps\studio
   npm run dev          # 需要 Node 20+，见下面「踩过的坑」
   ```

   开发期引擎的 run 子进程会回落到仓库 `target\{release,debug}\harness-rs.exe`：
   先 `cargo build -p harness-rs`，否则下单时报「找不到 harness-rs.exe」（不会静默用错 exe）。
   `YC_HARNESS_BIN` 可以显式覆盖。

## 为什么换成了 Rust 版

Python 版需要 `dshvenv`（SDK + 273 MB runtime）才能跑；Rust 版是一个 **1.08 MB 的可执行文件**，
只依赖 DSH 自己的 runtime 可执行文件。两者的磁盘格式一致（`state.json` / `events.jsonl` /
`rounds/round_N/*`），所以：

* 已有的 run 记录继续可读；
* Python 的 `diagnose` / `report_html.py` 能直接读 Rust 跑出来的 run（已验证）；
* 云的「任务」页不用改一行——接口形状逐字段对齐。

## 引擎资源从哪来

桌面版没有「harness 目录配置」这回事了。资源随安装包分发（`tauri.conf.json` 的
`resources`），运行时按顺序解析（`src-tauri/src/engine.rs`）：

**harness-rs.exe（起 run 子进程用）**：

1. 环境变量 `YC_HARNESS_BIN`（开发调试用）；
2. `<资源目录>/engine/harness/harness-rs.exe`（安装包布局）；
3. 云章 exe 同目录及其 `resources/engine/harness` 变体；
4. 开发期：从 `target\{debug,release}` 逐级向上找仓库根的 `target\{release,debug}`；
5. 都找不到 → **明确报错**（下单时把原因还给界面）。绝不回退到 `current_exe` ——
   那等于每条 run 再开一个云章自己。

**模板 / 套件 / 网关脚本**：同一个 `engine/harness` 资源目录（`benchmarks/`、
`templates/`、`scripts/probe/proxy_usage.py`），解析不到时接口如实返回空 + 说明。

账本位置固定 `%LOCALAPPDATA%\harness\runs`（桌面内置引擎与 CLI serve 同一批账本，
迁移不动磁盘格式，历史 run 直接可见）。

## 进程归属：为什么每条 run 还是子进程、为什么按进程树杀

- **run 是子进程是执行模型，不是遗留**：取消必须能杀正在烧模型额度的进程，
  进程内线程做不到同等强度的「立刻、干净、连他起的孙子进程一起」。
  `spawn_run` 起 `harness-rs run`，pid 记进队列状态，取消/停止/退出走
  `taskkill /T /F` 杀**整棵树**。
- venv 的 `python.exe` 是**转发器**（再 exec 真解释器），所以模型桥方向的孙子进程
  也在树里 —— 只 terminate 转发器会留下真在跑的进程（当年 8791「停了但还开着」的实测教训）。
- 网关代理（8402，`proxy_usage.py`）也是子进程，规则不变：**只收自己启动的**。
- 被删掉的只有 `harness-rs serve`：引擎在进程内，没有需要常驻监听的 HTTP 服务了。
- 应用退出（`RunEvent::Exit`）：先停引擎（拒收新单 + 杀活动 run 树），再收网关代理。

## 页面怎么读（commands + events）

前端统一走 `lib/engine-api.service.ts` 的分发层：桌面版 = Tauri commands；
浏览器预览（`npm run verify` 的 preview 链路）= fetch 到 CLI 兼容服务。
HTTP path ↔ command 的映射表集中在这一个文件里，两边共用。

| command | 用途 |
|---|---|
| `engine_runs(query)` | 任务列表（结论、轮数、是否正在跑） |
| `engine_run_detail(dir)` | 某一单的每轮判定 + 每条验收的命令/退出码/输出尾巴 + 体检 |
| `engine_live(dir)` | 实时：第几轮、最后事件、进度与 ETA |
| `engine_events_since(dir, offset)` | 事件流增量读（替代 SSE：按 `run/settled`、`queue/updated` 等事件驱动，跑动时 2s 兜底增量拉一个 run 的日志） |
| `engine_start / cancel / resume / remove_queued` | 下单 / 取消 / 续跑 / 移除排队 |
| `engine_status / engine_shutdown / engine_start_engine` | 引擎状态 / 停止 / 重新启动 |

事件通道：`app.emit("engine-event", {kind, payload})`，kind 用 `run/…`、`queue/…`、
`engine/…` 命名空间；前端 `onEngineEvent` 订阅、组件卸载必须取消订阅（每个 hook 都这么做）。
没有事件回调时引擎事件是 no-op（CLI 模式），引擎本身行为不变。

## 踩过的坑（下次别再踩）

1. **PATH 里的 Node 是 v16，构建直接失败**。
   `D:\software\system\nvm\nodejs`（v16）排在前面，而 Vite 8 / TypeScript 7 需要 Node 20+。
   用 `C:\Program Files\nodejs`（v24）：
   ```powershell
   $env:PATH = "C:\Program Files\nodejs;" + $env:PATH
   npm run build
   ```
2. **pnpm 不可用**：`pnpm` 要求 Node ≥18.12，而默认 PATH 是 v16，所以
   `tauri.conf.json` 里的 `beforeDevCommand: "pnpm dev"` 会直接失败。用 `npm run dev`
   或把 Node 24 放进 PATH 后再用 pnpm。
3. **CORS**：浏览器预览页（localhost:5173）fetch `127.0.0.1:8791` 属跨域，
   serve 已加 `Access-Control-Allow-Origin` 与 OPTIONS 预检；它只绑 127.0.0.1，
   所以放宽来源不扩大可达范围。桌面版走 commands 后不再有这个问题。
4. **别把 harness 起在 D 盘工作区**：DSH 的沙箱在 D: 上会因 ACL 失败。

## 任务页现在能做什么（2026-11-07）

| 能力 | 状态 | 实现 |
| --- | --- | --- |
| 看任务列表 / 每轮判定 / 验收命令与输出尾巴 / 体检 | 已有 | `GET /api/runs`、`GET /api/run` |
| **下单** | 已接通 | 任务页「+ 下单」→ Tauri `harness_order` → `POST /api/start` |
| 队列 | 已接通 | `/api/runs` 的 `queue` 字段显示「排队中 N」；每项可「移除」→ `DELETE /api/queue?i=N`（只取消排队，不删 run 目录：那头可能已经 init 过，账本按「永不删除」保留；被移除的 run 写 `outcome=cancelled` + `run/cancelled` 事件，列表显示「已移除」） |
| 运行控制 | 已接通 | 运行中「取消这单」→ `POST /api/cancel`（`taskkill /T /F` 杀执行进程树，run 记 `cancelled`）；解武装 / 失败 / 预算用尽「再跑几轮」→ `POST /api/resume`（清 `halted`、抬预算、重新排队） |
| 单轮改动 | 已接通 | 每轮「看这轮改了什么」→ `GET /api/diff?dir=&round=`，直接显示该轮 `workspace.diff` 原文 |
| 模板库（服务端） | 已接通 | harness 仓库 `templates/*.json`（15 条 / 5 类）→ `GET /api/templates`；下单弹窗优先读服务端，失败回退本地模板并标注 |
| 实时事件流 | 已接通 | `GET /api/events?dir=`（SSE）：先补发 `events.jsonl` 全部完整行，500ms 追新增，10s 一个 ping；任务详情「事件流」面板保留最近 80 条 |
| 搜索/筛选 | 已接通 | `GET /api/runs?q=&workspace=&outcome=&limit=&offset=`，响应带 `total` 与 `workspace_path`；任务页搜索框 300ms 防抖，详情里「只看这个工作区」把搜索设为该 workspace；状态筛选仍在前端 |
| 批量导出 | 已接通 | 任务页多选 run → 选目录 → 复制 `report.html`、`rounds/round_*/workspace.diff`、`state.json`、`task.md` 到 `<目录>/<run-id>/`；源文件不存在算跳过 |
| 评估概览 | 已接通 | `GET /api/scorecard?label=&model=`（可按模型过滤）：完成率、平均轮数、平均/中位/p90 耗时、首轮通过、修复后通过、解武装/取消计数、token 总量；任务页筛选条下显示（老 harness 没有这个接口时不显示） |
| 按类别聚合 | 已接通 | `category:<类>` 标签（评估套件自动打）→ scorecard `categories[]`（通过率/轮数/耗时/token）；任务页显示「按类别 …」 |
| token 统计 | 已接通 | 扫 `rounds/*/executor.jsonl` 的 `usage` 块求和（input/output/total；total 含缓存读，按 provider 原值）；没有 usage 的旧 run 记 0，不估算；`/api/run` 也返回单 run 的 token |
| 隐藏验收 | 已接通 | 套件任务 `hidden:[…]` 并入 `state.acceptance` 但不写进 task.md；`tricky-v2` 实测 2/2 首轮通过 |
| ARC 导入 | 已接通 | `POST /api/benchmarks/import-arc {"path"}`（单文件）与 `{"dir"}`（整目录批量，坏文件只记 errors）把 ARC JSON 转成套件；「评估」弹窗「导入 ARC JSON」/「导入 ARC 目录」；官方数据由用户提供 |
| token 熔断 | 已接通 | `POST /api/start {"max_tokens":N}`：整单 input+output 上限，轮次边界检查，超了 `halted`；详情显示原因与用量 |
| 套件排行榜 | 已接通 | `GET /api/leaderboard`：`bench:*` 一行一套件 + `categories` 跨套件按类聚合 + `models` 按模型聚合 + `modelCategories` 模型×类别交叉 |
| 报告最慢单 | 已接通 | 报告「最慢的 5 单」：按单 run 总耗时排序，含任务/轮数/token/未通过的验收（含中间失败轮） |
| 评估报告 | 已接通 | `GET /api/report?label=` 生成 Markdown（`&format=json` 机器可读、`&format=csv` 每单明细；带 label 时含「按模型（该套件）」）（总览/按类别/任务明细/历史）；「评估」弹窗导出 Markdown / JSON / CSV；带 `bench:` 标签时含「人类基线」段（套件 human_minutes 对比机器中位） |
| 评分趋势 | 已接通 | `POST /api/scorecard/snapshot` 追加 `scorecard-history.jsonl`；`GET /api/scorecard/history?label=&limit=`；「评估」弹窗「记录当前评分」并与上条比耗时 |
| 评估套件 | 已接通 | `GET /api/benchmarks` 列套件（含每套件最近 stats）（`harness/benchmarks/*.json`：basic-v1 6 题 / arc-mini-v1 5 题 / debug-v2 4 题；任务可带 `setup` 预置文件）；`POST /api/benchmark {"suite":"basic-v1","repeat"?,"model"?}` 串行入队（repeat 做稳定性回归，model 整套件换模型），每个 run 带 `bench:<id>`/`category:<类>` 标签；`?label=` 过滤 runs 与 scorecard；任务页「评估」按钮选套件运行 |
| 模型记录 | 已接通 | 每个 run 的 `state.run_config` 记录实际 provider/model/gateway；`/api/runs`/`/api/run` 返回，leaderboard `models` 聚合；`/api/start` 可按单覆盖（`provider/model/gateway`），报告有「按模型」段 |
| 按标签筛选 | 已接通 | `/api/runs?label=bench:basic-v1`；任务页显示「评估：bench:… ×」可清除 |
| 完整报告 | 已接通 | 用系统默认程序打开 `report.html`（不再用 webview 里的 file:// 链接） |
| 任务模板库 | 已接通 | 下单弹窗「模板库」：15 条 / 5 类（通用 / 代码 / 文档 / 数据 / 云章出图），每条正文都带一个 `yaml acceptance` 块 |
| 出图任务交给 harness | 已接通 | 生成页「交给 harness」→ 切到任务页并预填订单：让执行者调本机媒体桥出图（`wait=30`，504 时轮询 `/api/jobs/<id>`，done 后从 `/api/jobs/<id>/files/<文件名>` 下载），验收 `out.webp` ≥ 10KB。**⚠️ 2026-11-13 起分工已改**：出图由可信侧 `bridge_generate` 执行、执行者只验收产物，订单不再含凭据读取步骤，见「出图交接：可信侧 + 完整交接」节 |
| 实时进度 | 已接通 | `GET /api/live`（`harness_live` 命令），第 x/y 轮、已完成轮数、平均秒/轮、ETA |
| 服务生命周期 | 已托管 | 打开任务页自动拉起 harness（优先 `harness-rs serve`，回退 Python `webui.py`）**和模型网关代理（8402）**；「停止」和退出应用只收**云章自己启动**的进程树 |
| 体检结论 | 已接通 | `report.json` 的 `diagnose`，页面直接显示 |

## 任务页迁移到内置引擎（2026-11-11）

上面两张表（2026-11-07）保留作历史快照，其中「服务生命周期 / 打开任务页自动拉起
`harness-rs serve`」「SSE 事件流」两条描述的是**旧架构**，现状如下：

| 旧（2026-11-07 快照） | 现（2026-11-11） |
| --- | --- |
| 任务页 fetch `http://127.0.0.1:8791/api/*` | 桌面版 `invoke("engine_*")` 进程内直调；HTTP 只剩浏览器预览回落与 CLI 脚本 |
| 打开任务页自动 `harness-rs serve`（回退 Python `webui.py`） | 引擎在建会时 `EmbeddedEngine::new` 就绑进进程；**不再有 serve / Python 后端 / 端口** |
| 状态检查探 8791 + `/api/health` 核对 service | 没有存活探测：`engine_status` 读的是真实队列状态（running/queued/stopped/last_error） |
| 「停止」杀 serve 进程树 + 代理 | 「停止」= `engine.stop()`：拒收新单 + 杀活动 run 子进程树；代理（8402）单独归 GatewayService |
| SSE `GET /api/events`（EventSource） | `engine_events_since` 增量读 + `app.emit("engine-event")` 事件驱动；预览模式仍走 SSE |
| 设置页「harness 端口」+ `harness_status.url` | 设置页显示内置引擎只读状态（账本目录 / 执行体 / 在跑哪单）；无端口项 |

不变的部分：磁盘账本格式、`%LOCALAPPDATA%\harness\runs` 位置、每条 run 是子进程、
取消按进程树杀、网关代理只收自己起的。`harness-rs serve` 作为 CLI 兼容入口保留并加固
（回环 / 超时 / 8MB body / 并发 64 / 可选 token），供 `scripts/*.ps1` 与 `npm run verify` 用。

下单表单的三条约束（前端与 harness 一致，不是装饰）：

1. 任务正文必须含 **一个** ```` ```yaml acceptance ```` 围栏块 —— 没有验收标准 harness 会直接拒绝；
2. 工作区默认 `C:\Users\<用户名>\harness-ws\<任务名>`，可改；harness 会自己建目录；
3. 轮数 1–8；提交的是 `max_rounds`（下划线），后端 `harness_order` 已按 harness 契约拼好。

## 实测记录（2026-11-07，云章桌面版里真点）

| 步骤 | 结果 |
| --- | --- |
| 打开「任务」页 | 8791 没起 → 页面自动拉起 `harness-rs.exe serve`，列表出现 33 个 run |
| 看详情 | 结论徽章、模式、事件数、体检、每轮 verdict 与验收（`A1 out.txt · 26 字节（要求 ≥ 5）✅`）全部来自 harness 写的文件 |
| 「+ 下单」 | 对话框填任务正文 + 工作区 + 轮数 → 新 run `run-1794040298068000` 出现并跑完（complete，1 轮，工作区 `%USERPROFILE%\harness-ws\ui` 里落了 `ui-ok.txt`） |
| 队列移除 | 连下两单（A 跑、B 排队）→ `DELETE /api/queue?i=0` 返回 200 与 `{"removed": B, "queue": []}`，A 继续跑完 |
| 模型网关 | 打开任务页时 8402 没起、8326 在线 → 云章自动拉起代理，8791 与 8402 同时就绪；「停止」后两个端口一起关、进程归零；再点启动又同时起来 |
| 「停止」 | 8791 与 8402 关闭，`harness-rs` / 代理进程归零 |
| 关闭窗口 | 退出钩子按进程树收掉自己启动的两个服务：8791/8402 关闭、进程 0 |
| 取消运行中 | UI「取消这单」→ confirm → `POST /api/cancel`：`run-1794110630989000` 由在跑变 `outcome=cancelled`，`state.json` 落 `run/cancelled {"reason":"cancelled by user"}`，`running_pid` 清空 |
| 解武装续跑 | 对 halted 的 `probe-blockdiff2` 点「再跑几轮」→ `POST /api/resume`：`halted` 被删、重新排队并跑完（2 轮，complete） |
| 每轮改动 | 点「看这轮改了什么」→ `GET /api/diff?dir=&round=1`，页面显示 `+ hello.txt (8 B)` |
| 服务端模板 | 下单弹窗显示「服务端模板 · 15 条」，分类 通用/代码/文档/数据/云章出图 来自 `GET /api/templates` |
| SSE 事件流 | 选中 run 后「事件流」面板显示「最近 13 条」，curl 也抓到 5 帧 `data:`（run/init、run/code…） |
| 搜索 | 任务页搜「订单」→ 「共 13 条匹配」，列表只剩 13 条；点「只看这个工作区」→ 搜索框变成 workspace 路径，共 1 条匹配 |
| 批量导出 | 多选两单 → 选目录 → 生成 `<目录>/<run-id>/report.html`、`state.json`、`rounds/round_N/workspace.diff`；提示「成功 2 单 / 失败 0 单（复制 7 个文件，跳过 2 个不存在的文件）」 |

**模型网关怎么来（现在自动了）**：本机链路是 `127.0.0.1:8326`（DSH 桌面端网关）→
`127.0.0.1:8402`（harness 的换 key / 记 usage 代理，`scripts/probe/proxy_usage.py`）。
harness-rs 默认连 8402，所以 `start()` 里会先确保代理在跑：

- 8402 已开（有人自己起了）→ 不动它，`gateway_owned=false`，退出不杀；
- 8326 不通或找不到 `proxy_usage.py` → 跳过，`status().message` 会写「模型网关 8402 没起来
  （下单会以 TRANSPORT 失败）」；
- 由云章拉起 → `gateway_owned=true`，「停止」/退出一起收掉。

手工起代理（调试用）：

```powershell
C:\Users\<you>\...\python.exe -I D:\software\code\ideas\yuncai\engine\harness\scripts\probe\proxy_usage.py `
  --port 8402 --upstream http://127.0.0.1:8326 --log C:\Users\<you>\proxy8402-usage.jsonl
```

## 出图交接：可信侧 + 完整交接（2026-11-13 工作流收口批）

> 取代 2026-11-07 快照里「让执行者自己调桥出图」的旧分工。验收见
> [verify/ACCEPTANCE-2026-11-13](verify/ACCEPTANCE-2026-11-13.md)（t7/t15 审查 pass）。

- **令牌留在可信侧**：出图由 Tauri 受控命令 `bridge_generate`（Rust/yz-kernel）执行。
  令牌按 `PC_BRIDGE_TOKEN` → `PC_BRIDGE_TOKEN_FILE` → Windows 凭据管理器
  （`YunZhang/MediaBridge`）优先级在 Rust 里取，只经 `X-Bridge-Token` 请求头发送；
  非回环地址强制 HTTPS（传输守卫已接线到全部请求点）。订单文本 / 任务体 / 模型可见
  工具输出 / 事件日志**不含任何凭据或凭据读取步骤**——创作台草稿、前端模板库 3 条、
  引擎 `/api/templates` 3 条共三处来源都有编译期 `include_str!` 回归锁（断言无
  token/pc-token/X-Bridge-Token，且两份模板逐字一致）。
- **桥地址来自真实本机配置**：`PC_BRIDGE_URL` → settings.json `bridgeUrl` → 默认
  `http://127.0.0.1:8792`，不做任何代理替换。504+job_id 时轮询 `/api/jobs/<id>`、
  从 `/api/jobs/<id>/files/<名>` 下载成品；worker 离线长时间 pending 到 45 分钟总时限
  **如实失败**，不伪造图片；未配置令牌/桥如实报错。
- **完整交接**：创作台「交给 harness」带完整当前轮状态（提示词/比例/长边/数量/引用图清单，
  共享 `AssetRef`）。下单后引用图复制进工作区 `inputs/`，源→工作区映射记
  `inputs/provenance.json`；执行者只验收受控调用写进工作区的产物（`out.webp`/`out.txt`），
  不得自行调桥或读取凭据。
- **结果回收**：run 完成（outcome=complete）后，任务详情页可一键把 `out.webp` 回收到
  资产库 / 画布（按源路径与标签去重，不重复落第二份）。回收是手动一键，不是自动。
- **创作台侧配套**：任务跟踪是应用级的（切页不中断、重启按 job ID 对账、停止跟踪≠失败、
  防重复下单），见 USER-GUIDE §4 与 REMAINING §H。

## 还没做的（诚实清单）

- ~~没有「让 harness 直接复用到云章生成的图」~~ **已做（2026-11-13，t9）**：共享 `AssetRef`
  统一三入口引用；交接引用图复制进工作区 `inputs/` + `provenance.json`；run 完成结果可
  一键回收到资产库/画布（见上节）。剩余边界：回收是手动一键，不是全自动。
- 模板库是内置静态数据，不能由用户在界面里新增/编辑（要改就改 `orderTemplates.ts`，
  引擎侧同步改 `engine/harness/templates/*.json`，两份有回归锁要求一致）。
- 出图桥**依赖媒体桥的 Muse worker 在线**：worker 离线时任务会一直 `pending`（可信侧
  轮询到 45 分钟总时限后如实失败）。设置 → 图片服务 → 检测 能看到排队积压；
  这不是云章/harness 的缺陷。
- 队列移除依赖 2026-11-07 之后构建的 `harness-rs.exe`；更旧的二进制上点「移除」会显示
  「当前 harness 版本不支持移除排队项」。
- 运行中取消出图任务：`job_capabilities.cancelRunning` 当前恒 false（所有 provider 都是
  阻塞请求，无可撤回句柄），界面如实不显示假取消按钮；排队中可取消。provider 真支持
  异步取消后才覆写为 true。































---

## 模型目录在哪配（2026-11-10）

**harness 能跑哪些模型，不是由云章的「模型服务」决定的**，而是由引擎侧的 DSH patch 决定：

`engine/harness/scripts/probe/patch-r5-approval.yml` → `llm-pi-ai.providers.probe-openai.models`

它写死了 provider `probe-openai`（`baseURL: http://127.0.0.1:8402/v1`，`apiKeyEnv: DEEPSEEK_API_KEY`）
和一份模型清单。清单里没有的 model id，SDK 初始化会直接报：

```
pi-ai provider "probe-openai" has no configured model "xxx"
```

2026-11-10 之前清单里只有 `deepseek-official/deepseek-flash` 与 `deepseek-official/deepseek-v4-pro`，
而这两条上游通道额度耗尽（`QUOTA / Insufficient Balance`）—— 所以评测/下单全部 `budget-limited`。

### 解法：把网关里的免费通道加进清单

网关（`GET http://127.0.0.1:8402/v1/models`）实际有 **652 个模型**，含免费通道。已加入：

```yaml
          - id: workbuddy/hy4free
            name: WorkBuddy free (probe)
            contextWindow: 200000
            maxTokens: 32000
          - id: workbuddy/glm-5.3-flash
            name: GLM 5.3 Flash (probe)
            contextWindow: 200000
            maxTokens: 32000
```

实测（2026-11-10 14:36）：`model=workbuddy/hy4free`、`gateway=http://127.0.0.1:8402/v1`，
一个「创建 hello.txt」的探针任务 **78 秒完成，verdict=pass**，没有额度报错。

### 注意

- 改完 patch 后**重启 harness serve**（或重启应用）才生效；安装目录里也有一份副本：
  `target/release/engine/harness/scripts/probe/patch-r5-approval.yml`，打包会覆盖。
- `HARNESS_PATCH=<绝对路径>` 可以临时指定别的 patch。
- 云章「模型中心」（左侧导航，独立页面）里的默认服务只是**告诉 harness 用哪个 base/model/key**；
  model id 必须先在 patch 的清单里存在，否则照样会报 "has no configured model"。

### 2026-11-12 实测：patch 有 4 份副本，exe 就近的那份才算数

引擎的解析顺序是「**从 exe 往上找** `engine/harness/scripts/probe/` → 再找 `scripts/probe/`」
（`engine/harness/src/main.rs` 的 `default_patch()`），所以同一个「模型清单」在不同入口下取自不同文件：

| 文件 | 谁在读 |
| --- | --- |
| `engine/harness/scripts/probe/patch-r5-approval.yml`（仓库源） | 只改这里**不生效** |
| `target/release/engine/harness/scripts/probe/…` | `target/release/harness-rs.exe`（CLI、评测脚本） |
| `target/debug/engine/harness/scripts/probe/…` | 开发版 app（`tauri dev` 会跟着源文件同步） |
| `%LOCALAPPDATA%\云章工作室\engine\harness\scripts\probe\…` | **安装版 app** |

只改仓库源、然后直接跑 CLI，会出现「明明加了模型还是 `has no configured model`」（2026-11-12 踩到）。
要么把源文件同步到对应产物，要么 `npx tauri build` 重打（打包会覆盖进去）。

### 2026-11-12 加入 magpie 通道（实测 10.7 秒跑完）

`baseURL` 与 `model` 必须**成对**，混用会 404 或 `no configured model`：

| 走法 | baseURL | model id | 实测 |
| --- | --- | --- | --- |
| 经 DSH 网关（patch 默认的 baseURL） | `http://127.0.0.1:8402/v1` | `magpie/loomy/DeepSeek-V4.1-Flash` | ✅ complete，1 轮 10.7 秒 |
| 直连 magpie 服务 | `http://127.0.0.1:3425/v1` | `loomy/DeepSeek-V4.1-Flash` | ⚠️ budget-limited（3.8 秒，该服务要它自己的密钥） |

两条 id 都已登记进 patch 清单，模型中心里选哪一对都能跑（前提是那一侧的密钥也对）。
对照：免费通道 `workbuddy/hy4free` 同样可用，但单轮是分钟级。

---

## 端口可配置（2026-11-10）【已过时：2026-11-11 起桌面版无端口】

> 本节保留作历史。引擎内置后，桌面版没有端口、没有 `harness_status`、也没有设置页的
> 端口输入框；8791 只剩 **CLI 兼容服务**（默认端口，`--port` / `YC_HARNESS_PORT` 可改）。

8791 被别的本地项目（`stub-server.mjs`，wild-work 管理面板）占用时，
harness 会启动失败，而界面之前只做 TCP 判断会误报「已连接」。

现在：

- **默认端口改为 8795**（`harness.rs::DEFAULT_PORT`）
- 覆盖顺序：`YC_HARNESS_PORT` 环境变量 → `%APPDATA%\site.yuncai.studio\harness.json` 的 `port` → 8795
- 设置页新增「harness 服务 → 端口 + 保存端口」（改完重启应用生效）
- 状态检查改为请求 `/api/health` 并核对 `service == "harness-rs"`；
  端口被别的程序占用时会明确显示「8791 被别的程序占用了（xxx），harness 没在运行」
- 前端 `HARNESS_BASE` 不再是常量：页面挂载时用 `harness_status.url` 覆盖，
  所以改端口后界面自动跟着走

---

## 模型中心（2026-11-10）

跑任务/评测用的对话模型从「设置」里独立出来，成为左侧导航的**模型中心**页面
（`apps/studio/src/pages/ModelCenterPage.tsx`）。

- 一组「服务」= 接口地址 + 模型名 + 密钥；默认那组自动带到 `/api/start` 与 `/api/benchmark`
- 密钥仍只写 Windows 凭据管理器 `YunZhang/Model/<id>`
- 页面操作：检测（请求一次 `/models` 核对连通与模型是否存在）、设为默认、编辑、删除
- 「获取模型列表」用表单里的地址和密钥拉一次目录，可从下拉选模型
- 图片生成不在这里配：仍是「设置 → 图片服务 / 火山方舟」

### 出图也用模型中心（2026-11-10）

模型中心里 `文生图 / 图生图` 类型的服务不再只是登记：

- 出图 provider 链变成：**模型中心的图片服务（有密钥）** → 设置里的火山方舟 → 媒体桥 → 演示
- 图片页签里点「用于出图」，那组就固定用于生成（列表上标「出图中」）
- `imageId` 指向的服务没有密钥时，会自动退到第一个有密钥的图片类服务，而不是直接失败
- 具体实现：`models::image_service()` 读 `model-providers.json` + 凭据管理器，
  交给 `OpenAiImageProvider`（`POST {base}/images/generations`，`response_format: b64_json`）

---

## 信息架构调整（2026-11-10）

设置不再是弹窗，也不再放模型/出图配置：

- **设置**（左侧导航）：账号、harness 引擎端口、数据目录、其它配置的入口说明、版本
- **模型中心**：两个视图 ——「模型目录」（7 类模型服务）与「出图通道」（本地媒体桥 + 火山方舟）
- **提示词**（左侧导航）：账号里提示词库的浏览页，支持搜索、分类、复制、拿去生成

`components/SettingsDialog.tsx` 已删除；原图片服务/火山方舟两块搬进
`components/models/image-channels.component.tsx`，由「模型中心 → 出图通道」渲染。
