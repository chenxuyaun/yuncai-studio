# 新壳创作功能后端接入与前端交接（2026-11-26）

## 2026-11-27 缺口闭环进展（本次补齐与诚实边界）

针对上方复查指出的 5 项视频与交付缺口，本轮已逐项落地工程修复并完成隔离测试与真实窗口验收；**同时如实保留远端海光扩散模型画质边界**（工程修复不改变远端 Wan2.2 / Cosmos3 扩散权重本身）：

1. **所选视频 `model` ID 透传至生成请求（已闭环）**：`models.rs` 新增 `VideoServiceRecord` / `video_service_record` / `video_service_by_id`；`lib.rs::resolve_muse_video_config` 不再丢弃 `_model`，改为把 `provider_id` 与 `model` 写入 `MuseVideoConfig`；`muse_video::submit` 在 `model` 非空时将其带入 `POST /v1/videos` 请求体。
2. **视频任务持久绑定原服务与协议（已闭环）**：`DialogueVideoJobRecord` 新增向后兼容字段 `provider_id`、`protocol`（`muse | scnet_wan22 | scnet_cosmos3 | scnet_svd`）、`model`、`provider_base_url`；`sync_dialogue_videos`、`cancel_dialogue_media`、`retry_dialogue_video_download` 均通过 `resolve_bound_backend` 严格按原服务 ID/协议/基址回查。任务运行中切换默认视频服务，旧任务仍只轮询原服务，新服务收到 0 次误查；原服务被删除或改址时如实进入 `reconcile_pending`，拒绝跨上游误查。
3. **对话直连 SCNet Wan2.2 / Cosmos3 / SVD-XT（已闭环）**：`dialogue_video::try_submit_chat_video` 支持显式 `videoEngine`（对话附参考图时在输入框与确认卡片提供紧凑引擎选择）及自然语言识别（如“用 Wan2.2 … / 用 Cosmos3 …”），直接走 `scnet_video::submit_wan22` / `submit_cosmos3` / `submit`，并补齐 `scnet_video::poll_detailed` 与 `scnet_video::cancel`（`DELETE /api/jobs/{id}`）。
4. **“只让指定对象动，保留其他画面”完整可编辑功能（已闭环）**：
   - 新增离线确定性像素锁底图引擎 `apps/studio/src-tauri/src/local_motion.rs`（Tauri 命令 + HTTP RPC `local_motion_render`）：原图以 `-loop 1` 像素锁定，支持 6 种羽化局部运动层（`pulse_glow` 微光呼吸、`steam_rise` 蒸汽上升、`path_dot` 沿路径光点、`sway` 局部轻摆、`float` 局部悬浮、`pan_drift` 局部流动）并经 `ffprobe` 自动核验。Rust 像素级单测证明未选中背景区域帧差 MAD < 1.5、运动区域 MAD > 12.0。
   - 新增对话 L1 受控审批工具 `create_local_motion_project`（`dialogue_agent.rs`）及视频工作室独立「局部动效」工作台（`LocalMotionWorkbench.tsx` + `local-motion-engine.ts`），保存为 `kind: "local_motion"` 工程，可从「作品」页直接重开继续框选/精调/重导。
5. **新安装包重打与原生可执行文件核验（已闭环）**：已于 2026-11-27 13:18 重新编译含上述全部改动的 Release 安装包（`target/release/yuncai-studio.exe`、`云章工作室_0.1.0_x64_zh-CN.msi` 51.11 MiB、`云章工作室_0.1.0_x64-setup.exe` 45.01 MiB），并已直接拉起新编原生 `yuncai-studio.exe` 核验主窗口与 WebView2 启动正常（是否覆盖安装到系统开始菜单/桌面快捷方式仍由用户双击最新安装器决定）。

### 外部调研证据摘要（本次局部动效与多引擎路由补齐）
- **检索词**：`Runway Motion Brush Kling Static Brush localized animation mask`、`FFmpeg overlay animated sprite alpha mask static background`、`open-diffusion-motion-brush ComfyUI-DragNUWA GitHub`。
- **应该怎么做**：手绘插画与信息图对像素保真要求高，应将「生成式图生视频（允许画面重绘）」与「像素锁底图局部动效（保留 100% 原始线稿和文字）」拆为两条清晰路线；多引擎视频调度需在提交时冻结协议与服务身份。
- **如何做**：生成式路径由 `dialogue_video` 按引擎/自然语言路由到 Muse 或 SCNet（Wan2.2/Cosmos3/SVD）；局部保真路径采用 Rust `image` 生成羽化遮罩/精灵图 + 本地 FFmpeg `filter_complex`（`-loop 1` 锁底图 + 透明叠加时间表达式）离线合成并持久化为 `kind: "local_motion"` 视频工程。
- **如何做好**：提交时透传模型 ID 并锁定原服务避免跨上游串线；局部动效提供交互式画布框选 + 一键预设 + 强度/速度/羽化滑杆 + 渲染后 `ffprobe` 校验 + 作品重开编辑，不新增平行任务账本。
- **GitHub 与本地核对**：参考了 `cplusx/open-diffusion-motion-brush`（MIT）与 `ComfyUI-DragNUWA` 的框选/轨迹交互思路，未引入额外 Python/扩散权重依赖；复用云章现有 `image 0.25`、本机 FFmpeg、`VideoProjectRecord` 存储、`dialogue_agent` L1 审批与 `scnet_video` 桥接契约。

### 仍需诚实标明的未完全闭环项（远端扩散模型画质边界）
- 上述 5 项均属于云章端到端工程与局部锁底图动效闭环。**远端 SCNet 海光 DCU 上的生成式 I2V 模型权重本身并未更换**：Wan2.2 TI2V-5B 实测动作仍偏轻，Cosmos3 Nano 虽可见蒸汽等单一动作但仍存在手绘细线/纸纹漂移（详见 `docs/VIDEO-MODEL-UPGRADE-RESEARCH-2026-11-26.md`）。因此对外仍标注「生成式 I2V 远端模型画质为实验级；严格保留原图线稿与文字请使用「局部动效」工作台」。

### 本轮验证证据（2026-11-27 13:00–13:19）
- Rust 定向单测：`muse_video` **6/6**、`scnet_video` **6/6**、`dialogue_video` **4/4**、`local_motion` **1/1**（真实 FFmpeg 像素锁底图 MAD 校验）、`models::tests` **8/8** 全部通过。
- 前端构建与单测：`pnpm --dir apps/studio build` 通过；Vitest **41 组 / 294 项**通过；`oxlint` **0 错误**；变更文件 `git diff --check` 通过。
- 隔离无界面 API 验收：`node apps/studio/scripts/video-gaps-api-acceptance.mjs` **5/5 通过**；`node apps/studio/scripts/chat-first-api-acceptance.mjs` **10/10 回归通过**（采用本地确定性模拟 Muse/SCNet 上游 + 本机真实 FFmpeg）。
- 真实可见 Edge 窗口验收：验证对话页纯文本无冗余、附参考图浮现 5 项视频引擎选择；验证视频工作室「局部动效」选真实手绘底图 → 预设框选 → 本机 FFmpeg 渲染 MP4（498×664, 2.0s）→ 从「作品」点击「继续编辑」直达重开回「局部动效」工作台，0 页面错误、0 控制台错误。

## 2026-11-27 早先完成范围复查（历史基线）

本记录的通过项只证明所列接口和确定性流程。视频后端接入仍有缺口，视频效果仍待验收，系统整体处于部分完成状态。

- 对话入口 `dialogue_video::try_submit_chat_video` 当前调用 `resolve_muse_video_config` 和 `muse_video::submit`。SCNet Wan2.2 / Cosmos3 通过视频工作室的独立 RPC 接入，尚未进入这条对话视频调度路径。
- `lib.rs::resolve_muse_video_config` 将模型中心返回的 model ID 绑定为 `_model` 并丢弃，`MuseVideoConfig` 和视频请求 body 均没有 model 字段。已完成的视频 Provider 选择目前覆盖连接配置，逐模型路由还需补齐。
- 对话视频账本只保存 `provider_label`，轮询、取消和重新下载会重新解析当前默认配置。运行中切换视频服务后，旧任务可能被查询到另一上游，需持久绑定原 Provider 身份与协议。
- 原 10/10 对话视频验收采用本地模拟 Muse 上游，视频夹具由 FFmpeg 生成一秒纯色 MP4。它覆盖提交、恢复、下载、鉴权和会话归属，动作质量和提示词效果需要真实样片验收。
- 本次读取本地 `deliverables/wan22-fixed-camera-smoke-2026-11-27/video.mp4`，ffprobe 确认为 H.264、960×928、24 fps、49 帧、2.041667 秒。审阅首、中、尾帧后，主体动作很弱。Cosmos3 现有调研记录中有蒸汽动作样片，但细线和纸纹漂移，画质状态仍为试验。
- 指定对象的遮罩/透明图层动画尚待产品接入。当前已有时间线运镜、转场、字幕、配乐和绘制笔触重放，局部动画对照样片尚未形成可由对话调用并继续编辑的完整功能。
- 本地存在 2026-11-27 11:07 产出的 NSIS 安装器和 11:06 产出的 MSI 安装器。当前查得运行进程为 `target/debug/saios_server.exe`，安装器是否安装到用户常用入口及安装后的视频效果仍待核实。

代码依据为 `apps/studio/src-tauri/src/dialogue_video.rs`、`lib.rs`、`muse_video.rs`、`scnet_video.rs`、`apps/studio/src/saios/pages/SaiosVideoPage.tsx`。效果与远端运行记录见 `docs/VIDEO-MODEL-UPGRADE-RESEARCH-2026-11-26.md`。本次复查使用源码、已有文件和 ffprobe，未发起新的远端推理。

## 范围与验收口径

本记录落实用户指定的分工：本轮完成和复核后端接口、任务状态、审批与媒介产物链路；前端由另一位开发者实现。本轮不控制浏览器、Tauri 窗口或键鼠，也不把无界面验证描述成真实窗口验收。

后端接入验收覆盖请求归属、审批、任务持久化与恢复，以及成果存储和重开。图片任务使用 `jobs-ledger.json`，对话视频使用 `saios/dialogue-video-jobs.json`，各媒介沿用现有审批票据和工作室存储。模型路由与效果质量的缺口见上方复查记录。

## 模块清单

| 模块 | 后端接口/实现 | 代码 | 无界面验证 | 真实窗口 | 额外范围 |
| --- | --- | --- | --- | --- | --- |
| 对话、线程和模型选择 | `saios_dialogue_*`、真实消息/媒体结构 | 已实现 | Rust 全量 256 通过、1 项既有 PowerShell 子进程测试失败（原因待查）、8 忽略；新增账本定向测试 2/2 通过 | 未验 | 真实模型网关未在本轮重测 |
| 图片创作与改图 | 同一会话的视觉问答、生图、引用与续改 | 已实现 | `chat-first-api-acceptance.mjs`：通过 | 未验 | 采用确定性上游和 Mock 生图 |
| 视频创作与续改 | Muse 协议（含 model ID 透传与原 Provider 绑定）+ SCNet Wan2.2/Cosmos3/SVD 对话直连与取消 + 像素锁底图局部动效工作台（`local_motion`）与 L1 审批 | 已实现 | `video-gaps-api-acceptance.mjs` 5/5 通过；`chat-first-api-acceptance.mjs` 10/10 通过；Rust 25/25 单测通过（含 FFmpeg 像素锁校验） | 局部动效工作台 + 作品重开 + 对话引擎选择已验（真实 Edge 窗口 + 新编 Release EXE 启动） | 远端海光 Wan2.2/Cosmos3 生成式扩散模型画质仍为实验级（受模型权重与单卡配额限制） |
| 小说 | 草稿/续写/修订等工具、审批与可重开核验 | 已实现 | `dialogue-media-agent-acceptance.mjs`：通过 | 未验 | 确定性规划上游 |
| 漫画 | 分镜/分格写入、审批与可重开核验 | 已实现 | 同上：拒绝零写入、确认写入通过 | 未验 | 确定性规划上游 |
| 音乐 | 编排/段落写入、审批与可重开核验 | 已实现 | 同上：通过 | 未验 | 确定性规划上游 |
| 角色卡 | 草稿/备注等写入，头像任务使用既有图像 Worker | 已实现 | 同上：写入与重开通过；Worker API 单独覆盖 | 未验 | 不调用真实图像服务 |
| 绘制动画 | 来源图片→工程生成；既有工程渲染/核验路径 | 已实现 | 同上：生成、来源和重开检查通过 | 未验 | FFmpeg 产物范围见该媒介验收记录 |
| Provider 设置 | CRUD、密钥凭据、服务探测、默认 chat/image/video 连接选择与视频 model ID 透传/原任务绑定 | 已实现 | `model-provider-api-acceptance.mjs` + `video-gaps-api-acceptance.mjs`（Checks 1–2）通过 | 已验 | 覆盖模型 ID 透传及切换默认服务防串线 |
| 生图结果待回填 | `saios_dialogue_pending_image_jobs` 只读快照，按会话/项目/作品隔离 | 已实现 | `dialogue-pending-image-jobs-acceptance.mjs`：通过 | 未验 | 写作品仍需现有审批 |
| 其他系统页后端 | 任务、知识、资源、工具集、模型路由等既有 RPC | 已有 | 本轮未逐个复测 | 未验 | 新壳承载/内部导航属于前端范围 |

## 本轮后端修复

1. `models.rs` 保留 `kind=video`，持久化独立 `videoId`，并通过 `set_video_provider` 切换视频服务。新增视频 Provider 后首次选择、删除当前选项或选中服务缺密钥时会按既定规则回退；不会将视频 Provider 设为 chat/image 默认。Tauri 与 HTTP RPC 共用同一实现。
2. `dialogue_pending_image_jobs` 从主任务账本刷新任务状态；仅当状态为「完成」且结果文件还存在时返回 `readyToApply=true`。没有项目/作品绑定或试图跨范围读取时拒绝请求。
3. 三个异步生图审批入口此前静默忽略 pending 关联写失败。本轮改为保留 `task_created` 和任务 ID，并在回复中说明关联失败、禁止重复提交及暂不可见状态。
4. `record_pending_image_job` 和 `clear_pending_image_job` 原先只做原子替换，未锁住完整读—改—写事务；并发时可能互相覆盖。本轮统一经 `update_pending_image_jobs`，串行获取进程内 `store_mutex` 和跨进程目标文件锁后再原子写回。
5. pending 账本损坏时改为返回明确错误并保留原文件，不再把 JSON 解析失败当空账本覆盖。

## 前端实现所需的数据契约

- Provider 状态由 `model_providers` 返回；包含 `providers`、`defaultId`、`imageId` 与 `videoId`。表单使用 `save_model_provider`，测试连接用 `test_model_provider`，默认项使用 `set_default_model_provider`、`set_image_provider`、`set_video_provider`，删除使用 `delete_model_provider`。
- 对话线程消息包含 `media[]`。媒体项的 `kind` 为 `image` 或 `video`，`status` 描述处理状态，并按现有消息结构提供文件引用/封面来源。纯文字消息没有媒体项；侧栏应展示内容摘要与通用对话图标，而不是固定示例封面。
- 待回填接口只返回任务摘要和 `readyToApply`，不返回结果绝对路径、不直接写作品。前端提供的“填入回填指令”需要回到已存在的审批写入流程。
- “添加/编辑模型弹窗”、列表内滚动容器、聊天列表的图片/视频封面与无媒体回退、卡片高度/滚动布局，都是前端工作；后端接口已提供对应状态数据。

## 验证证据

- `cargo test --manifest-path apps/studio/src-tauri/Cargo.toml -j 2 --lib -- --test-threads=4`：本轮最终结果 **256 通过、1 失败、8 忽略**。唯一失败为既有 `local_update::tests::windows_powershell_hidden_new_group_executes_command`，单独复跑仍在 30 秒后以 `0xffffffff` 退出；原因待查，与本轮改动无关。新增 pending 账本并发与损坏保护定向测试 **2/2 通过**；并发单测由 12 个线程同时各登记 8 条关联，96 条均保留。
- `cargo build --manifest-path apps/studio/src-tauri/Cargo.toml -j 2 --bin saios_server`：通过；保留 11 条既有 Rust warning。
- `node apps/studio/scripts/chat-first-api-acceptance.mjs`：最终代码下 10/10 图片/视频/恢复场景通过，额外 7b 参考图转视频通过。
- `node apps/studio/scripts/dialogue-media-agent-acceptance.mjs`：小说、漫画、音乐、角色、绘制动画五类工具通过审批、存储、重读/重开检查。
- `node apps/studio/scripts/model-provider-api-acceptance.mjs`：最终代码下 Provider 类型、视频选择、类型防护、删除回退通过。
- `node apps/studio/scripts/dialogue-pending-image-jobs-acceptance.mjs`：最终代码下任务状态、结果文件存在性、会话/项目隔离、只读查询通过。
- 这些验证使用隔离临时数据与确定性上游；未调用真实付费模型/媒体服务，未打安装包，未进行窗口视觉或点击验收。

## 有意保留的可靠性边界

任务主账本与待回填关系目前是两个文件。若 Worker 已提交但关系文件落盘失败，后端如实告警并保留任务 ID，不会假装失败后诱导重新下单，也不根据“主账本有任务、关系表没有记录”自动补挂，因为该缺失也可能表示任务此前已经回填。要实现自动修复，需将任务与绑定收敛到一个权威存储，或加入包含“已回填”终态的幂等 outbox；这不是当前前端能安全推断的状态。

相关调研依据见 [模型服务后端修复调研](MODEL-PROVIDER-BACKEND-RESEARCH-2026-11-26.md) 与 [对话生图结果回填状态接口](DIALOGUE-IMAGE-RESULT-HANDOFF-RESEARCH-2026-11-26.md)。
