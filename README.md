# 云章 Windows

> **先看 [docs/INDEX.md](docs/INDEX.md)** —— 文档地图（哪些是现行规矩、哪些是历史过程记录）。
> 当前：6 个分区（创作台 / 画布 / 视频 / 素材库 / 任务 / 设置，分区内用标签切子页），harness 引擎**内置在云章进程里**
> （不再有 8795 本地服务；`harness-rs serve` 只作为 CLI/脚本的兼容入口保留），
> 最近一次实测：Rust 后端 CI 全量单测 `cargo test -p yz-kernel -p yz-story-video -p harness-rs -p yuncai-studio --lib` 共 **616 通过 / 11 忽略**（`yuncai-studio` 356 / 11 忽略、`harness-rs` 179、`yz-kernel` 68、`yz-story-video` 13）；历史前端回归（2026-11-17）`npm run build && npm run verify` **432 项**全绿（含助理面板与主线 E2E）。
>
> 桌面壳说明：**正式发布的是 `apps/studio/src-tauri`（Tauri 2 + React）**；`apps/desktop`（egui）已标记 LEGACY/冻结，只保留编译与历史入口，不再加新特性。

## 快速开始（Yuncai Studio）

前置：Windows 10/11、Rust stable、Node.js 22+、`pnpm` 10+，视频剪辑/检验功能需本机安装 `ffmpeg` / `ffprobe`。

```bash
cd apps/studio
pnpm install
pnpm dev          # 启动前端开发服务（浏览器预览）
pnpm tauri dev    # 启动完整 Tauri 桌面端
```

常用质量检查（同 [`.github/workflows/ci.yml`](.github/workflows/ci.yml)）：

```bash
pnpm --dir apps/studio exec tsc -b
pnpm --dir apps/studio lint
pnpm --dir apps/studio test:unit
pnpm --dir apps/studio build
cargo test -p yz-kernel -p yz-story-video -p harness-rs -p yuncai-studio --lib
```

> **Release 构建说明**：完整 Release 打包（`cd apps/studio && pnpm tauri build`）需要系统**虚拟内存（提交上限）≥ 32 GB**；内存紧张时请设置 `CARGO_BUILD_JOBS=1` 串行编译。当前默认启用全局 `opt-level = "s"` 与主包 `codegen-units = 64`，实测安装包体积为 **MSI 79.59 MiB / NSIS 74.02 MiB**（详见 [docs/perf/RELEASE_BUILD.md](docs/perf/RELEASE_BUILD.md)）。


## 已实现（新工作室）

| 页面 | 能力 |
| --- | --- |
| 登录 | 登录 / 注册 / 忘记密码 / 重置；令牌存 Windows 凭据管理器，**有令牌自动进入** |
| 创作台 | 生成与修改合并成的对话式工作台：左栏对话时间线 + 右栏无限画布并行出图。一轮对话 = 一次批量下单（job 按轮分组）；引用必须显式（画布选中 / 引图按钮 / 固定基准），参数降级为 chip 不消失；结果自动落画布成节点（labels 带 `job:`/`turn:`，改自关系连线）；时间线按画布持久化，清空对话不删画布与历史 |
| 画布 | 独立入口的无限画布（与创作台共用同一套文档/快捷键/导出逻辑）；图片节点支持**裁剪 / 旋转 90° / 拆分 / 放大**（像素变换在 Rust，输出落 `assets/`，可撤销） |
| 助理 | 右下角拟人助理：语音/文字提目标 → **结构化计划（可改张数/秒数/标题/导出路径）→ 你确认** → 调现有出图/合成/导出；候选必须你挑（不静默切片）；失败/超时先对账再重试（不重复下单）；暂停/取消/继续跟踪/重启恢复；审计落盘无密钥、个人目录遮挡；未配置语音/图片服务时如实降级 |
| 视频 | 视频工作台：**本地 ffmpeg 合成**（0 元、不联网）——本地/历史/资产选图，每张 1–15s、推拉运镜、**字幕烧进画面**、**硬切/淡入淡出/滑动/上滑/推近转场**、**片头/片尾标题卡**、**铺满/完整适配**、配乐（音量 + 结尾淡出）、比例/分辨率，成片 mp4 落盘并可播放/另存，**最近合成列表**可回放/定位/删除；**AI 文生视频走本地媒体桥**（提示词 → 你自己的 worker，异步轮询 + 自动落盘，桥这版无图生视频）；云端按条计费的视频模型不接（页面如实标注） |
| 拉片 | 视频结构化分析查看器（PRD 复刻）：四个视图（时间轴 / 拉片表 / 场次与全片分析 / 节奏与角色）共享一份数据与同一套跳转；内置 46 镜演示数据（时间码与统计严格对齐 PRD 附录 A.1/A.2）；导入本地视频 / SRT / 拉片 JSON；导出 CSV（精简·完整）与 Markdown；详见 [LAPIAN](docs/LAPIAN.md) |
| 历史 | 真实 SQLite、**SQL 侧搜索**（不受已加载条数限制）、类型筛选、详情、打开/另存/复用/复制/删除、多选批量删除/导出/归档到资产库、按需加载更多（60 条/页） |
| 资产 | 图片/文本素材库（`assets/library.json`）：导入图片（复制进 assets/，原文件不动）、新建文本、搜索/标签筛选、编辑/删除（只移除索引不删文件）、**多选批量删除/导出到目录**、一键「加入画布」 |
| 提示词 | 账号提示词库 13,984 条（分类/搜索/分页）、本地**收藏**（快照，远程删了也在）与**自建**条目；一键「用它生成」 |
| 模型中心 | 7 类模型服务（对话/文生图/图生图/视频/向量/重排/语音）+ **出图通道**（本地媒体桥 / 火山方舟）；「用于出图」指定图片服务；默认服务必须是对话类（图片服务想顶默认会被拒） |
| 任务 | 进程内内置引擎（commands + events，无 HTTP/SSE/端口）：模板库、任务列表/每轮验收/体检、**下单、队列（可移除）、取消运行中、解武装再跑几轮、看每轮改动、增量事件流、搜索、批量导出 report/diff、按状态筛选、实时进度；「评估」弹窗：套件列表（含最近成绩）、记录评分快照/历史、导出 Markdown 报告、导入 ARC JSON/目录**、停止/重新启动引擎；打开任务页自动拉起模型网关代理（8402，独立职责） |
| 设置 | 账号、内置引擎状态（账本目录/执行体，只读展示）、数据目录、外观（主题/明暗/动效）、Jev 决策层、快捷键总表；**不再有端口配置** |
| 队列 | 运行/排队/完成/失败/已取消；排队可取消（运行中不可，如实提示） |
| 桌面 | 窗口尺寸记忆、拖放图片进窗口、窄屏底部导航 |

**真实图像服务（2026-11-07 接通）**：本机媒体桥（`127.0.0.1:8792`）可用时，在
「设置 → 图片服务」填地址与令牌（令牌进 Windows 凭据管理器，不落盘、不回传前端），
生成即走真实模型；实测 1920×1280 WebP 落盘并写历史。没配令牌时仍走演示模式（占位图），
界面如实标注，不冒充模型。

**任务页（内置引擎）**：harness 引擎跑在云章进程里（`harness_rs::core::Engine`，
Tauri commands + 事件推送；HTTP 只是 CLI 兼容层）。每条 run 仍是 `harness-rs run`
**子进程**（取消要能杀进程树，这是执行模型不是遗留）——安装包从 `engine/harness/`
资源里解析它，开发期回落 `target/{release,debug}`。「+ 下单」直接投任务（正文必须含
```` ```yaml acceptance ```` 块），内置 **15 条 / 5 类模板**（通用 / 代码 / 文档 / 数据 /
云章出图）；队列可移除排队项（run 记为 `cancelled`），实时进度与每轮验收都在页面里；
「停止」只停内置引擎并杀掉正在跑的 run 树，退出应用同样按树收尾。
**创作台 → 交给 harness**：把当前画面描述变成一张订单，由 harness 调媒体桥出图并跑验收
（出图也进任务账本，能查到哪一轮、花了多久、验收过没过）。
详见 [docs/HARNESS-INTEGRATION.md](docs/HARNESS-INTEGRATION.md)。

测试：Rust 后端 `cargo test -p yz-kernel -p yz-story-video -p harness-rs -p yuncai-studio --lib`（**616 通过 / 11 忽略**，其中 `harness-rs` 179、`yuncai-studio` 356 / 11 忽略、`yz-kernel` 68、`yz-story-video` 13）；历史前端回归（2026-11-17）：`node apps/studio/scripts/regression.mjs --node-only`（**314 项**纯函数断言）+ `npm run build && npm run verify`（**432 项**：画布交互 + 页面回归 + 助理面板与主线 E2E，项数以套件输出为准）。
安装包：`target/release/bundle/{msi,nsis}/`（`cd apps/studio && pnpm tauri build`，实测 **MSI 79.59 MiB / NSIS 74.02 MiB**；Release 构建需虚拟内存 ≥ 32 GB，内存紧张时使用 `CARGO_BUILD_JOBS=1`，详见 [docs/perf/RELEASE_BUILD.md](docs/perf/RELEASE_BUILD.md)）。
用户手册：[docs/USER-GUIDE.md](docs/USER-GUIDE.md)；评估口径：[docs/EVAL-METHOD.md](docs/EVAL-METHOD.md)；工具/多智能体设计：[docs/TOOLS-MULTIAGENT.md](docs/TOOLS-MULTIAGENT.md)；装机验收清单：[docs/VERIFY-CHECKLIST.md](docs/VERIFY-CHECKLIST.md)；验收结果：[docs/VERIFY-RESULT.md](docs/VERIFY-RESULT.md)；剩余工作：[docs/REMAINING.md](docs/REMAINING.md)；无限画布交付说明：[docs/CANVAS-DELIVERY.md](docs/CANVAS-DELIVERY.md)；无限画布方案：[docs/CANVAS-PLAN.md](docs/CANVAS-PLAN.md)；参考项目调研：[docs/CANVAS-REFERENCE.md](docs/CANVAS-REFERENCE.md)；自检脚本：`pwsh -File scripts/health-check.ps1`；配额探测：`pwsh -File scripts/check-quota.ps1`；媒体桥体检：`pwsh -File scripts/check-bridge.ps1`；配额恢复后重跑：`pwsh -File scripts/rerun-after-quota.ps1`；套件静态检查：`pwsh -File scripts/check-suites.ps1`；验收定义审计：`pwsh -File scripts/acceptance-audit.ps1`；校准快照：`pwsh -File scripts/calibration.ps1`；导出轨迹：`pwsh -File scripts/export-trace.ps1 -Label bench:hard-v1`；失败模式：`pwsh -File scripts/insights.ps1`；工具审计：`pwsh -File scripts/tools-audit.ps1 -Label bench:hard-v1`；记忆：`pwsh -File scripts/memory.ps1 -Set "..."` / `-Clear`；生成记忆：`pwsh -File scripts/build-memory.ps1`（写入 %LOCALAPPDATA%\harness\memory.md，下一轮提示词自动带上）；
> 启动 harness —— **仅脚本/无头评估需要**（桌面应用内置引擎，不需要它）：从本仓库根跑 `pwsh -File scripts/start-harness.ps1`（起的是 `harness-rs serve` CLI 兼容模式，默认 8795，`YC_HARNESS_PORT` 可改）；评估层接口冒烟（只读）：`pwsh -File scripts/verify-api.ps1`；无 UI 跑套件：`pwsh -File scripts/run-suite.ps1 -Suite arc-mini-v1 -Repeat 1`；包载荷校验：`pwsh -File scripts/verify-msi-payload.ps1`；装机验收：`pwsh -File scripts/verify-ui.ps1`（前台是游戏时会拒绝，确认空闲加 -Force）。
## 两套壳并存（当前状态）

| | 旧原生壳 | 新工作室 |
| --- | --- | --- |
| 位置 | `apps/desktop`（egui/eframe） | `apps/studio`（Tauri 2 + React + shadcn/ui） |
| 功能 | 完整可用 | 生成 / 修改 / 历史 / 提示词库 / 账号 已接通 |
| 产物 | `yuncai-desktop.exe` 18.48 MB | `云章工作室_0.1.0_x64-setup.exe` **74.02 MiB** · `.msi` **79.59 MiB** |
| 状态 | 保留作为对照 | **主力开发中** |

新工作室复用同一个 `yz-kernel`（生成队列 / 服务商 / SQLite 历史 / 凭据 / 提示词库），
Rust 一侧不重写逻辑，只把内核包成 15 条 Tauri 命令；界面是 React + Tailwind v4 + shadcn/ui。

```bash
cd apps/studio
pnpm install
pnpm dev          # 浏览器里看界面（mock 数据）
pnpm tauri dev    # 桌面版（真功能）
pnpm tauri build  # 出 msi / nsis 安装包
```

> 注意：`cargo test` 与 `tauri dev` 同时跑会因页面文件不足失败（os error 1455），
> 跑测试前先停 dev。

云章 Windows 是一个 Rust 原生图像生成与修改工具。首版提供生成、修改、历史三个模块。

启动先到**登录页**：未登录看不到生成/修改/历史（本地有令牌时会先校验，有效就直接进入）。
登录页包含登录、注册、忘记密码（邮箱验证码）三套表单。
不依赖 Gugu/Electron/Node/WebView。

## 界面

三栏布局，和设计稿一致：左侧石墨黑窄导航（品牌标识 + 生成/修改/历史 + 设置），
中间大画布，右侧紧凑设置面板。

- **生成**：画布 + 放大 / 适应窗口 / 另存为 + 最近生成（读真实历史）；
  右侧「创作设置」含画面描述、图片比例（1:1 / 3:2 / 2:3）、图片尺寸、生成数量。
  画面描述下方的「提示词库」打开右栏抽屉，可在线搜索 13,000+ 条提示词并一键填入；
  翻页结果会缓存（同一页不重复请求）。
  登录在「设置 → 提示词库」里直接填邮箱密码（也支持注册与**忘记密码**：邮箱收验证码后重设）。
- **修改**：拖入、选择或从命令行打开图片，原图保留，按文字要求生成新图；
  结果可「另存为…」。
- **通用**：任何页面拖进图片都会切到「修改」页并载入（之前只有修改页接得住，别处是死路）；
  `Ctrl+Enter` 提交当前页主操作，`Esc` 收起浮层；窗口标题显示生成进度（`云章 · 生成中 1/3`）。
- **历史**：筛选、浏览、打开、另存为、复用/复制提示词、删除；数据存 SQLite，重启后仍在。
  支持多选批量删除（二次确认）。进入历史页会自动选中最新一条，右侧直接显示详情。
- **设置**（左下齿轮）：数据目录（可打开/复制）、本地占用、服务商状态。

视觉令牌（暖纸灰 `#E6E3DC`、石墨黑 `#171B1F`、朱橙 `#F05A36`）与共用控件
（分区标签、比例卡、次级按钮、下拉字段、空态区）集中在
`crates/yz-kernel/src/lib.rs` 的 `palette` 与 `crates/yz-kernel/src/ui_kit.rs`；
模块只调用，不各自定义颜色和控件外观。设计取舍见 `docs/UI-DESIGN-NOTES.md`。

## 开发

```powershell
cargo run -p yuncai-desktop
```

环境变量（均为可选；缺省自动回退演示模式）：

| 变量 | 说明 |
| --- | --- |
| `PC_BRIDGE_TOKEN` | 媒体桥令牌（pc-bridge 的 pc-token.txt 内容） |
| `PC_BRIDGE_TOKEN_FILE` | 或指定令牌文件路径（读取文件，避免令牌进命令行历史） |
| `PC_BRIDGE_URL` | 媒体桥地址（默认 `http://127.0.0.1:8792`） |
| `PC_BRIDGE_TIMEOUT_SECS` | 生成最长等待（默认 600） |
| `YZ_PROMPT_TOKEN` / `YZ_PROMPT_TOKEN_FILE` | 提示词库令牌（也可以不配，在「设置」里粘贴并保存到凭据管理器；环境变量优先级更高） |
| `YZ_PROMPT_API` | 提示词库地址，默认 `https://yuncai.site/muse-api` |
| `YZ_DATA_DIR` | 覆盖数据目录（便携模式 / 自动化验证用） |

未配置令牌时应用进入**演示模式**（程序化生成占位图），UI 如实标注，不冒充真实模型。
配置令牌后自动切换为真实媒体桥（需桥与 worker 在线）。
媒体桥的完整 HTTP 契约、以及「没有服务商时怎么验证链路」，见 `docs/PROVIDER-INTEGRATION.md`。

## 运行媒体桥（真实生成）

媒体桥是本地队列/网关（`pc-bridge_2.py`，端口 8792），生成 worker 消费任务并回传成品
（如 Tailscale 上的 muse 节点）。桥与 worker 在线后，应用内「生成图片」即走真实链路。

## 任务与队列

任务状态机 `queued → running → succeeded / failed / cancelled` 与队列规则都在
`crates/yz-kernel/src/job.rs`（`JobQueue`），**带 8 项单元测试**：并发上限、
取消排队项、取消运行项后丢弃结果、历史裁剪不动进行中的任务。

- 同时只跑 **1 个**任务（渲染桥一次只吃得下一段，并行会把服务端拖进 OOM）；
  其余显示「排队中」。
- 「生成数量 4 张」= 入队 4 个任务，各自落一个资产与一条历史，不是复制同一张图。
- 取消：排队项立即变「已取消」；运行项的请求拦不住，**结果回来直接丢弃**、不写盘不入历史。
- 提交中主按钮变「正在生成…」并禁用，不会重复提交。
- 网络请求与解码都在工作线程；UI 线程只收消息。

## 命令

```powershell
cargo run -p yuncai-desktop                    # 开发运行
cargo run -p yuncai-desktop -- .\photo.png     # 直接打开一张图（进「修改」页）
cargo run -p yuncai-desktop -- --generate "现代东方庭院" --count 2   # 启动即提交生成
cargo test --workspace                         # 单元 + 集成测试
cargo clippy --workspace --all-targets         # 静态检查（存量告警未清零）
pwsh -File scripts/verify-bridge-e2e.ps1       # 端到端验证真实 HTTP 链路（本地假桥）
pwsh -File scripts/capture-window.ps1 -Out docs/screenshots/x.png -Window  # 截窗口（不抢焦点）
pwsh -File scripts/gen-nav-icons.ps1           # 重生成三枚模块导航图标
```

`YZ_DATA_DIR` 可覆盖数据目录（便携模式 / 自动化验证用，避免碰真实历史）。

截图脚本用 `PrintWindow(PW_RENDERFULLCONTENT)` 直接渲染窗口内容：不抢前台焦点、
不被其他窗口遮挡 —— 这台开发机的桌面是共用的，抢焦点会打断正在进行的操作。

## 结构

- `apps/studio`：**主力桌面端（Tauri 2 + React 19 + TypeScript + Tailwind v4）**
  - `src/`：对话中枢（`LiveDialoguePage`）、视频 OS 与 NLE 工作台（`redesign/video-os`、`redesign/nle`）、拉片分析、无限画布、圆桌探讨与模型中心。
  - `src-tauri/src/`：Rust 桌面宿主与领域编排层，含模块化后的 `dialogue_agent/`（对话上下文/工具注册/读写执行/流水线/运行生命周期/记忆）、`nle/`（扫描/字幕渲染与校验/在线曲库/I2V 台账/原画检索）、`saios_store.rs`、`video_checkup.rs` 等。
- `crates/yz-kernel`：模块协议、主题色、图片工具、SQLite 历史、Windows 凭据管理器与图像服务商接口（`ImageProvider`：`BridgeProvider` / `OpenAiImageProvider` / `VolcengineProvider` / `MockImageProvider`）。
- `crates/yz-story-video`：Story-to-Video OS 领域内核（Story/NKG/Asset/JEV/Hooks/Outbox/Provider 能力矩阵）。
- `engine/harness`：**执行/评估/控制引擎（harness-rs）**，独立 Cargo 包、与云章同一个 workspace；内置 `benchmarks/`、`templates/`、`scripts/probe/`（模型补丁与网关代理），安装包会把它放到 `engine/harness/`。
- `apps/model-gateway`：基于 `axum` + `tokio` + `rusqlite` 的本地 Rust 模型代理网关与凭据隔离服务。
- `services/`：可选外围服务，含 `director-hub`（零依赖 Node 导演策略热更新与复盘中心）与 `scnet-media-bridge`（算力集群图像/图生视频控制面）。
- `apps/desktop`：早期 egui 原生壳（窗口、导航、任务调度，已标记 legacy 冻结对照）。
- `modules/image-generate` / `image-edit` / `image-history`：早期独立功能 crate（通过 `FeatureModule` 接口接入 `apps/desktop`）。

功能模块编译进同一个程序，通过 `FeatureModule` 接口接入，模块之间不互相依赖。
新功能独立 crate 开发，完成后在桌面程序注册一次。

## 数据

- 资产目录：`%LOCALAPPDATA%/云章/assets`
- 历史库：`%LOCALAPPDATA%/云章/history.sqlite3`（重启保留）
- 缩略图缓存：`%LOCALAPPDATA%/云章/thumbs`
- 非机密设置：`%LOCALAPPDATA%/云章/settings.json`（只存上次登录的邮箱，方便下次预填）

令牌不在这里：它存在 **Windows 凭据管理器**（`YunZhang/PromptLibrary`），密码从不落盘。

## 资源切图约定

品牌资源放 `assets/branding/`；模块图标放 `assets/modules/<module-id>/`；空态插画放
`assets/illustrations/`。小写英文 + 短横线命名；由桌面程序统一加载，模块只引用资源 ID。
占位资源由 `cargo run -p yz-kernel --example gen_default_assets` 生成，美术交付后直接替换同路径文件。
完整交付清单见 `docs/ASSETS-REQUIRED.md`。

## 文档

- `docs/AGI-TARGET.md`：**AGI 目标蓝图**（把 AGI 报告翻译成云章/harness 的分阶段计划与指标）。
- `docs/RISK-REGISTER.md`：**风险台账**（每条风险绑定控制点、检查命令与残余风险）。
- `docs/USER-GUIDE.md`：**用户手册**（安装、图片服务体检、各页面、故障排查）。
- `docs/HARNESS-INTEGRATION.md`：任务页（harness）的接口、下单契约、实测记录。
- `docs/PROVIDER-INTEGRATION.md`：图片服务（媒体桥）契约与令牌/地址解析。
- `docs/RELEASE.md`：发布包说明与质量记录。
- `docs/perf/RELEASE_BUILD.md`：Release 优化对比（F1–F4）、内存采样方法与 `cargo llvm-lines` 分片采集指南。
- `docs/UI-DESIGN-NOTES.md`：设计稿到代码的落点、布局取舍与已知偏差。
- `docs/ASSETS-REQUIRED.md`：切图交付清单与视觉规范。

## 友情链接

- [LINUX DO](https://linux.do/) —— 新的理想型社区

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。

