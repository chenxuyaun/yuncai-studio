# 云章 / harness 风险台账

> 对应 `AGI-TARGET.md` 第 4 节与 AGI 报告第 7 节。每条风险都绑定**已经存在的控制点**和
> **可复发的检查方式**；没有控制点的写「残余风险」，不假装解决了。

| ID | 风险 | 典型场景 | 控制点（实现位置） | 检查 / 证据 | 残余风险 |
| --- | --- | --- | --- | --- | --- |
| R1 | 越权写文件 | 模型把文件写到工作区外 | DSH 文件策略 `workspace-write`（会话级）；harness 只在自己的 run 目录与任务工作区创建文件；**桌面端 Tauri commands 有路径白名单**：`read_text` 只允许数据目录内（规范化后比较，拦 `..\`），`write_text/write_bytes/save_as` 拒系统目录、数据目录外只放行 json/md/csv/txt/png/html/diff/mp4/webm/mov | 单测 `write_path_rules_*` / `read_whitelist_resists_dotdot_traversal` / `export_source_only_accepts_owned_roots` | 导出目标来自原生保存对话框，Rust 侧无法区分「刚选的」与「伪造的」——用户主目录写一个 `.json` 仍拦不住；彻底方案是对话框也走 Rust（未做）。读未隔离；跨机读（网络盘）不受控 |
| R2 | 进程失控 / 卡死 | 模型跑死循环、工具挂住 | `POST /api/cancel`：`taskkill /T /F` 杀整棵进程树，泵线程等进程退出后写 `outcome=cancelled` | 实测 `run-1794110630989000`：cancel 后 `state.json` = cancelled，事件 `run/cancelled {"reason":"cancelled by user"}` | 被 kill 的轮次没有判定，体检会报 `ledger_gap`（诚实记录） |
| R3 | 账本被篡改 / 证据丢失 | 手工改 `state.json`、删事件 | 账本只增不删：每轮 `audit.json` + `events.jsonl`；`halted` 只改状态不删轮次；`diagnose` 检查 ledger 缺口 | `GET /api/run?dir=` 返回逐轮证据；对取消/崩溃单体检显示 `ledger_gap` | 本机用户有写权限；没有签名/哈希链 |
| R4 | 静默假成功 / 验收命令被 shell 改写 | 模型声称完成但文件没写；或验收命令本身被 cmd 元字符拆坏 | 判定只由 harness 的 acceptance 决定（artifact 字节数 / command 退出码）；测试守卫：acceptance `cmd` 不得含 `\| & > <`（cmd /C 会先拆） | 报告 evidence 与 `diagnose`；`basic-v1 csv-summary` 修复后 6/6 首轮通过 | 验收写得弱时仍可能过；命令守卫只覆盖本仓库数据 |
| R5 | 无限烧额度 / 死循环重试 | 一直失败一直重跑 | `max_rounds` 预算；**整单 token 预算**（`max_tokens`，轮次边界检查，超了写 `halted{"reason":"token budget exceeded"}`）；`resume` 必须显式加预算 | 实测 `run-1794118793253001`：cap 100 / 用了 5546 → 第 1 轮后 halted，事件 `budget/tokens_exceeded`；`/api/scorecard` 的 `halted` 计数 | 单轮内仍无实时熔断（一轮可能超很多才被截停） |
| R6 | 凭据 / 隐私泄露 | 把 token 写进任务文本或报告 | 任务提示词明确禁止打印/写入密钥；媒体桥 token 存 Windows 凭据管理器（`YunZhang/MediaBridge`），不进任务文本 | 设置页只显示「已保存」；`docs/PROVIDER-INTEGRATION.md` | 模型仍可能复述工作区里的敏感文件内容 |
| R7 | 依赖 / 供应链 | 引入大量第三方 crate | harness 服务端只用 `std` + `serde_json`（手写 TcpListener）；云章 Rust 侧依赖见 `Cargo.toml` | `cargo tree`；`cargo test` | Windows 工具链与 Node 依赖仍需信任 |
| R8 | 评测自欺 / 指标漂移 | scorecard 口径被悄悄改 | 口径写死在 `server.rs::scorecard`，单测钉住（finish 只算已结束、firstPass/recovered 分开、token 求和） | `cargo test scorecard`；`GET /api/scorecard` 与报告数字对照 | 没有历史趋势基线（每次覆盖） |
| R9 | 误删用户文件 | 清理操作删错目录 | 应用不提供「删除 run」；取消只杀进程；测试清理只删 `%LOCALAPPDATA%\harness\runs` 下自己创建的 run | 代码路径 `cancel_run`/`finish_running` 无 remove 调用 | 用户可手动删；无回收站保障 |
| R12 | 模型配额耗尽 | 评测跑到一半，模型返回 `QUOTA / Insufficient Balance`，run 被记为 budget-limited | 任务账本保留 executor 原始错误码；人工核对 `executor.jsonl` 后判定为基础设施失败；报告中注明 | hard-v3 两单（binary-records/time-window）实测；恢复配额后需重跑 | 现在没有自动「配额熔断」：连续 QUOTA 仍会耗完轮次预算 |
| R11 | 本机没有 GPU | 想做训练/微调/本地大模型推理时卡住 | 路线只做评测/控制/记忆/工具；模型能力全部经外部 API 提供；不自建训练 | 任务清单与报告里不出现「本地训练」；阶段 D 标注为外部云/租用算力 | 无法做权重级改进；在拿到算力前，唯一「学习」手段是记忆/提示/工具闭环 |
| R10 | 监管 / 合规 | 生成内容或数据使用不合规 | 不收集遥测；模型请求只发往用户配置的网关；密钥仅本机 | 检查 `%LOCALAPPDATA%\云章\settings.json` 与网关地址 | 生成内容合规由使用者与模型提供方负责 |
| R13 | CLI 兼容服务的本机暴露面 | `harness-rs serve` 只绑 127.0.0.1，但本机其它用户进程可连；半截请求/巨型 body 可拖死工作线程 | 只绑回环 + 10s 头/30s 读写超时 + 8MB body 上限（413）+ 并发 64（503）+ 可选 `YC_HARNESS_TOKEN`（401）；`/api/events` 30 分钟空闲自动收 | 单测 `oversized_body_gets_413` / `half_sent_request_line_times_out_*` / `token_gate_blocks_and_allows` / `health_endpoint_serves_cors_*` | **桌面版不依赖这个进程**（引擎内置），攻击面只剩脚本/无头评估链路；回环内无 TLS，token 是本机明文头；不设 token 时同机任意进程仍可读账本 |
| R14 | 对话时间线 / 画布写盘失败被吞 | 「已保存」对写失败撒谎，用户以为记录在，实际盘上没有 | 轮次保存失败走 `onNotice`；画布防抖写失败进 store 错误通道并弹红色常驻提示条；切换/新建/重命名/删除画布**先 flush、失败则停在原画布**；历史插入失败不判负出图单，但状态旁如实挂 message | 单测 `completion_with_history_note_keeps_status_and_message`；手工：拔盘/只读目录重试 | 磁盘满时用户可能反复重试同一失败写（提示条会一直挂着，这是有意的）|
| R15 | 助理重复提交昂贵生成 / 重复计费 | 失败后自动重跑、或「挑三张」被静默切片导致用户没见过的图进片 | 技能契约标 `retryable`：出图类 false（重试被拒并提示去任务页对账）；合成/画布 true 且只重跑失败步骤（run 跳过已成功步骤）；超时提示「继续跟踪，不要重新下单」；候选必须用户勾选（`requiresSelection`） | node 断言：超时不重下、失败不重跑、重试仅失败步、没挑候选拒绝合成；浏览器主线 E2E 断言 submit 计数不增 | 用户手动再点「一张图做短片」会生成新任务（这是新任务，不是重试）；UI 未做「取消该步」入口 |
| R16 | 助理静默覆盖用户文件 | 导出同名文件把原作品顶掉 | 导出前 `pathExists` 检测→结构化 `conflict` **不落盘**；面板单独确认「覆盖导出」；拒绝→`cancelled` 且已完成产物保留；改路径后旧冲突失效 | node 4 条断言（不落盘/确认才写/改路径重算/拒保留产物） | 只在导出这一个入口覆盖；画布/视频内部写文件仍按既有规则 |
| R17 | 语音/麦克风被当成可用 | WebView2 拿不到麦克风却显示「能听」，或未配置语音服务就播报 | `voice-mime` 探测能力/权限，面板显示状态并标注「只读检测、不触发录音」；转写失败保留录音可重试/改用文字；`voice.rs` 未配置如实报错 | **2026-11-14 10:58 真机实测**：权限框→允许→录音→「结束」；未配语音服务时如实提示并降级（保留录音/重试/改用文字） | **真实转写/朗读仍未验证**（需用户配置语音服务）；面板权限状态在 WebView2 下常显示「未知」（不冒充已授权） |
| R18 | 假服务 E2E 通过 ≠ 真命令接受 | 浏览器 E2E 用假 `submitJob/renderVideo/saveAs`，payload 与 Rust 反序列化/白名单漂移时仍全绿 | 真实接线审查：用助手真实 payload 形状做 Rust 单测（`VideoPlan` 无 music/fit 可反序列化）；写路径白名单与实际导出类型对齐（mp4/webm/mov）；`query_jobs` 状态字面量与执行器 `SETTLED` 对齐 | cargo 86/0/5（含 `accepts_assistant_plan_without_music_or_fit`、导出白名单断言）；verify 363/363、node 256/256 | **真实出图/合成/导出/标题卡均已真机跑通（13:47、19:24、20:05）**；更多真命令参数仍未逐一实测 |


| R19 | 「条件渲染」被当成「组件卸载」 | 面板内层用 `{open && …}` 渲染，收起只卸载内层；外层 `AssistantPanel` 仍挂载，`useEffect` 的 cleanup 不跑 → 录音流不释放、按钮卡在「结束」且点不动 | 显式 `closePanel()`：收起/关悬浮按钮都先 `cancel()` 录音并复位 `recorder/listening`；录音按钮改用渲染期推导的 `recording = listening && recorder !== null`；假 `getUserMedia/MediaRecorder` 计数断言（8.17，回退修复即 FAIL） | verify 363/363（8.17 反证过）；真机复验：录音中收起→重开显示「说话」 | 托盘麦克风图标是否熄灭仍需人眼（`ConsentStore` 不记 WebView2） |
| R20 | 恢复策略过度保守 → 重复计费 | `restorePhase` 原把 `selecting` 当执行态一律降级 `recoverable`，重启后只能「从失败步骤重试」，为同一批候选再付一次出图费 | 候选还在 → 直接恢复 `selecting`（note 写明「不会重新出图」）；候选丢失才降级 `recoverable` | node 256/256（两条分支都断言） | 真机复点待做（需跑到挑选态后杀进程重启） |
| R21 | 默认对话模型是死端点 → 静默降级 | ~~`defaultId=magpie` 指向 `http://127.0.0.1:8402/v1`，本机无监听~~ | **已修**：magpie 网关实际在 `127.0.0.1:3425`，把该 provider 的 `baseUrl` 改为 `http://127.0.0.1:3425/v1`、`model` 改为 `loomy/DeepSeek-V4.1-Flash`（原配置备份 `.bak-20261114-2318`） | magpie `usage.jsonl` 出现 `agent:"ureq"` 的模型请求；云章 `heard→plan` 约 12 秒；回复不再有「模型调用失败」 | **已解决**（2026-11-14 23:14）。前置：magpie 需在运行；它退出时仍会如实降级为规则并写明原因。**2026-11-15 复核：备选的「第三方ds」key 现返回 401（/models 与 /chat 皆然），不能作为替补** |


## 与报告的对应

- **技术风险（不可解释）** → R3/R4：每轮验收证据、diff、体检、事件流；缺「决策链可视化导出」（P4）。
- **伦理风险（偏见/隐私）** → R6/R10：凭据隔离、最小化任务文本；缺内容审核（不在本项目范围）。
- **安全风险（错用/失控）** → R1/R2/R5/R13：沙箱写约束 + Tauri 路径白名单、进程树处置、预算与解武装、兼容服务本机暴露面。
- **诚实性（状态不撒谎）** → R14：写失败必须可见；取消/超时按后端真实状态报，不粉饰。
- **监管风险** → R10：不收集遥测、密钥本地；合规审查在外部。
- **社会风险** → 不适用：云章是工具，不代替人做社会决策。

## 检查清单（每次发版前）

```powershell
# 1. 账本与口径
cd D:\software\code\ideas\yuncai; cargo test -p harness-rs
# 2. 云章全量测试
cd D:\software\code\ideas\yuncai; cargo test --workspace -j 1
# 3. 服务与网关
pwsh -NoProfile -File scripts\health-check.ps1
# 4. 评估数字
curl.exe -s http://127.0.0.1:8791/api/scorecard
```







## 另记：R22（验证方法本身的风险，2026-11-16）

| 风险 | 等级 | 状态 | 缓解 |
| --- | --- | --- | --- |
| 执行类真机验证可能误打真实上游（假上游/环境变量方案未生效），产生不可撤销的费用。**已发生两次**：09:58:36 真实火山出图 1 张（2,368×1,568 / 1,257,505 B）；13:40:03 又 1 张（1,577,459 B） | 高 | 已发生 ×2 | ① 执行类验证先要用户额度授权；② **先读代码确认「哪个配置真的决定请求地址」**（第二次就是改错了开关：`active_image_provider` 优先用模型中心的图片服务，`settings.volcUrl` 不参与）；③ **零费用验证分两步**：先把目标指到关闭端口（如 `127.0.0.1:9`）确认「秒失败且错误里带该地址」，再指向本机假上游；④ 带环境变量启动后只用 `windows focus` 聚焦已有窗口，不要 `open_application`（会另起实例）；⑤ 以账本 + 资产时间戳复核「到底完成了几张」，验证后恢复配置、清理假产物、保留真实产物 |

## 另记：R23（临时改配置做测试，跨轮未还原，2026-11-16 → 11-17）

| 风险 | 等级 | 状态 | 缓解 |
| --- | --- | --- | --- |
| 为验证「模型卡住不再挂起」，把模型中心的两个 chat 服务 baseUrl 临时指到本机黑洞 `127.0.0.1:8798`；**当轮没做完就结束**，配置留了 **16 小时**，期间助手对话一直不可用（用户拿到的表现就是「模型判断这不是做短片的请求」/ 卡住）。11-17 13:32 恢复并结束黑洞进程 | 高 | 已发生 ×1 | ① 临时改配置的测试**必须在同一轮内还原**（做完再结束，或先还原再收尾）；② 下一轮开工第一件事是检查上一轮留下的临时开关（`model-providers.json` 是否指向 127.0.0.1）；③ 需要挂一整轮的测试，必须写进当轮回复的「未还原项」，让用户能看到 |