# 云章拟人助理 M1：范围、技能与验收

> 状态：**进行中**（2026-11-13 起）。本文件是 M1 的唯一范围来源；实现进度以本文
> 「已落地 / 待做」与代码为准，日期不等于验证状态。
>
> 一句话目标：**一个能听懂语音、会先列计划、按受控技能操作云章现有功能，
> 并在执行前后可确认、可暂停、可审计的拟人创作助理。**

## 0. 非目标（M1 明确不做）

- **不做通用 Windows 桌面操作代理**：不承诺「任何应用、任何状态都能点通」。
  UI Automation 在锁屏 / UAC / 不同完整性级别下本就受限（UIPI），M1 不接。
- 不做网络隔离、不做调用前工具拦截——这两项仍卡上游能力（见 `REMAINING.md` B3/B4/B5），
  文档与 UI 都必须如实标注，**不得声称已具备**。
- 不做本地训练/微调、默认联网、默认多智能体。
- 不把自动语义分析或语音识别结果当实测：一律标「待复核」。

## 1. 首条完整体验（M1 的验收主线）

> 「用这张图做一组变体，挑三张合成 15 秒短片，加上标题，导出到桌面。」

拆开就是 5 个技能中的 4 个（生成/改图 → 合成视频 → 导出），加上语音确认与进度播报。
这条链路跑通并可靠，M1 才算立住；其余技能只要 dry-run 正确即可。

## 2. 受控技能（首版 5 个）

每个技能统一返回 **计划项**（不直接执行）：
`{ id, skill, title, args, affects: string[], risk: "read" | "write" | "destructive", needsConfirm }`。

| 技能 | 做什么 | 底层调用（已存在，不另造一套） | 风险 | 确认 |
| --- | --- | --- | --- | --- |
| `image.generate` | 文生图 / 图生图（带引用图与参数） | `submit_job` / `bridge_generate` | write | 否（出图不覆盖） |
| `image.edit` | 按指令改图（必须有显式引用图） | `submit_job(source_image)` / `bridge_generate` | write | 否 |
| `canvas.organize` | 整理画布：新建文本/提示词节点、按选中节点分组、自动布局 | `canvasStore` 节点操作 | write | 否（可撤销） |
| `video.compose` | 用画布/资产里的图片合成短片（转场、片头、字幕、配乐） | `render_video` | write | 否（新文件） |
| `harness.task` | 查看 Harness 任务/流水线状态；确认后运行模板任务 | harness API（`/api/...`） | read / write | 运行需确认 |
| `file.export`（含在上列） | 把产物导出到用户指定位置 | `save_as`（授权句柄） | **destructive** | **必须确认 + 影响范围** |

> 注：`file.export` 不是第 6 个独立技能，而是上列技能的可选收尾步骤；单列是因为
> 它可能覆盖同名文件，属于必须确认的高风险动作。

### 2.1 确认分级

- `read`：直接执行（只读状态、列出任务）。
- `write`：先展示计划（做什么、改哪些文件/节点、预计产物路径），用户说「继续」后执行；
  失败可重试，不自动重试超过 1 次。
- `destructive`：覆盖、删除、外发（含导出到已存在路径）**先展示影响范围并要求明确确认**；
  确认记录进审计；用户取消即停止，不回滚已完成的无关步骤。

### 2.2 审计

每个计划项与执行结果都写入会话审计：`ts / skill / args（脱敏）/ risk / confirmed / result / error`。
审计是本地文件（`<dataDir>/assistant/audit.jsonl`），只追加；密钥与令牌绝不入库。

## 3. 语音链路（已落地后端）

- 配置：模型中心新增「语音（speech）」服务（地址 + 模型 + 密钥）；未配置时助理只能文本对话，
  UI 如实显示「未配置语音服务」（配好后显示就绪；2026-11-16 已配并验通，见 §2.13/§2.15）。
- **转写**：`voice_transcribe(audio_base64, mime)` → Rust 调 `{base}/audio/transcriptions`
  （multipart：model + file），返回文本；空文本/空录音/超 12MB 如实报错。
- **朗读**：`voice_speak(text, voice?)` → Rust 调 `{base}/audio/speech`（JSON：model/input/voice），
  返回 base64 音频 + mime；前端拼 data URL 播放。
- 安全：密钥只在 Rust 读（`Authorization: Bearer`），不进前端/任务文本/事件日志；
  地址来自模型中心真实配置，**不做代理替换**；非回环 http 被 `validate_credential_url` 拒绝。
- 采集：优先 `MediaRecorder`（WebView2 需实测麦克风权限）；若拿不到权限，**降级为文本输入 +
  TTS 播报**，并在界面与文档写明，不伪造语音输入可用。

## 4. 已落地（2026-11-13）

- [x] 模型中心 kind 收束支持 `speech`（不再被静默改写成 chat），`speech_service()` 查找可用语音服务。
- [x] `voice.rs`：`resolve_config` / `transcribe_blocking` / `speak_blocking` + 两个 Tauri 命令
      `voice_transcribe` / `voice_speak`；假服务单测 6 条（multipart 形状、Bearer 头不回显、
      空输入/超限/非回环拒绝、未配置如实报错）。
- [x] 前端 `api-voice.ts`（浏览器预览返回 null，调用方降级）。
- [x] `model-kinds.ts` / 模型中心文案：语音从「仅登记」改为助理消费方。
- [x] **技能注册表与 dry-run 计划**（`lib/assistant/skills.ts` + `types.ts`）：5 个技能 + 导出；
      参数校验（引用图/数量/比例/画布操作/镜头与时长/绝对导出路径）、影响面、风险级、
      `needsConfirm`（导出恒确认；`harness.task` 的 run 需确认、status 只读）、
      主线 `planCreativeShort`（变体→合成→导出）。
      node 断言 7 条在 `scripts/regression.mjs` §8.9。
- [x] **会话状态机**（`lib/assistant/session.ts`）：idle→listening→thinking→planning→
      awaiting-confirm→executing→done，支持 pause/resume/cancel/fail；执行中不允许再抢听写；
      参数有问题的计划直接 error（不进入执行）；每步都写审计条目（内存，上限 200）。
- [x] **审计格式与落盘**（`audit-format.ts` + `audit.ts`）：JSONL、坏行跳过、读-改-写
      `<dataDir>/assistant/audit.jsonl`、失败抛出由 UI 上报。
      node 断言 10 条在 §8.10。
- [x] **技能执行器**（`lib/assistant/executors.ts`，依赖注入）：出图/改图提交并轮询到落定
      （超时提示「继续跟踪，不要重新下单」、失败带原因）；合成视频从上一步产物里挑 N 张；
      导出前先确认上一步真有产物（不静默导空）；画布/ Harness 映射到 board+ops / status|run；
      `executePlan` 顺序执行、**首步失败即停**、返回各步产物。
      node 断言 9 条在 §8.11。
- [x] **应用级运行时**（`lib/assistant/runtime.ts`）：单例 + 订阅（切页/重挂载不丢这一轮）；
      计划→确认→逐步执行→done/error；暂停只挡在下一步之前（不强行打断正在执行的单步，如实口径）；
      取消是竞态安全的（确认后立刻取消不会再提交任务）；审计按增量交 sink 落盘。
      node 断言 5 条在 §8.12。
- [x] **面板与接线**（`components/assistant/assistant-panel.component.tsx` + `use-assistant.hook` +
      `real-deps.ts`）：右下角悬浮面板（形象随阶段变化）、计划列表（风险/影响面/参数问题）、
      确认/拒绝/暂停/继续/取消、审计列表；「一张图做短片」走 `pickImage` + `pickSavePath`
      → 3 步计划。真实依赖已接出图/改图、合成视频、导出；**画布整理走 `canvas-bridge`**
      （画布页挂载时注册句柄，没打开就如实拒绝，不替你新建画布）；**Harness「运行任务」仍如实拒绝**
      （只做只读状态，避免重复消费额度）。
- [x] **意图解析（规则版）**（`lib/assistant/intents.ts`）：从一句中文里识别「做短片」
      （时长/变体数/挑几张/标题/导出到桌面）；缺引用图或导出位置时返回 **incomplete + 缺什么**，
      认不出则 **unknown 并直说只会做短片**——不猜、不假装听懂。面板底部输入框已接这个入口。
      node 断言 7 条在 §8.13。
- [x] **模型版意图（可选增强）**：新增 `chat_complete`（Rust，OpenAI 兼容 `/chat/completions`，
      密钥留在 Rust、非回环 http 拒绝）+ `intent-model.ts`。面板先问模型，**没配置/失败/返回非 JSON
      一律回落规则并在界面上说明「按规则理解」**；模型缺参数时照样 incomplete，不替用户编。
      node 断言 6 条在 §8.17；Rust 4 条假服务单测。
- [x] **语音采集与播报**（`voice-port.ts` + `voice-mime.ts`）：MediaRecorder 录音（按能力选 mime），
      结束后走 `voice_transcribe` 转写并直接进入意图解析；**拿不到麦克风/浏览器预览时如实降级为
      文字输入**（`canRecord=false`），面板按钮置灰 + 提示；reply 变化时可选朗读（`voice_speak`
      → data URL 播放），失败只提示不打断状态机。node 断言 3 条在 §8.14。
- [x] **Harness 只读接线**：`real-deps` 的 `harnessStatus` 走 `engineGet("/api/runs?limit=5")`
      如实返回条数；`harnessRun` 仍拒绝代跑（「请在任务页确认后提交」），避免重复消费额度。
- [x] **画布整理执行**（`canvas-bridge.ts` + `CanvasPage` 注册）：layout / addText / addPrompt
      走画布页真实 action（board 名不符先要求切画布、`group` 在计划阶段就被拒）；
      **画布页没打开时执行如实拒绝**（「我不会替你新建一份画布」）。
      node 断言 3 条在 §8.15。
- [x] **面板浏览器 E2E**（`?assistant-e2e=1` 回归缝注入假依赖，不请求真实上游）：
      打开面板、计划 3 步上屏（导出标「危险」）、确认后跑完 3 步且结果/审计上屏、
      失败时显示原因不显示成功。5 条断言在 §8.16；`npm run verify` 共 409 项全过。

- [x] **候选选择门（P0-1）**：合成视频前**必须由用户挑候选**——`requiresSelection` 判定依赖
      上一步产物的步骤，runtime 进入 `selecting` 等 `choose(paths)`；executor 缺 `selections`
      直接失败（「我不会替你静默挑」）。面板给出候选缩略图 + 勾选 + 「用这 N 张继续」。
      计划新增 `planId/taskId/version/createdAt`（P0-2 第一步）。
      node 断言：没挑选拒绝合成、按用户选择顺序合成、runtime 停在选择态且未渲染。

- [x] **重启对账（§5F，2026-11-14）**：出图提交成功即把 jobId 记进会话快照（`submittedJobs`，
      可选字段、旧快照兼容）；重启 `activate()` 按 ID 查真实状态——都完成→该步标完成、停在等确认
      （确认后从下一步继续，**不重复下单**）；还在跑→recoverable + 引导「继续跟踪，不要重新下单」；
      失败→带原因；没记录/查不到/查询失败→保持保守对账提示。node 断言 7 条。
- [x] **理解中与澄清态（2026-11-14）**：文字与语音转写入口先 dispatch `understanding`
      （记 transcript + 审计 heard；面板「你说」行、状态标签生效）；理解不了、没选参考图、
      没选导出位置→`clarification` 直说缺什么（不猜默认值往下跑）。node 断言 4 条。
- [x] **执行中拒绝新计划覆盖（2026-11-14）**：执行/暂停/取消/挑选中 `planCreativeShort` 返回
      null、面板入口拦截提示，不再静默覆盖正在跑的任务。node 断言 1 条。

## 5. 待做（M1 验收前必须完成）

1. ~~画布整理执行 / 面板 E2E / 打包~~ ✅（2026-11-13 23:23 重新打包并静默安装，
   见 [ACCEPTANCE-assistant-m1](verify/ACCEPTANCE-assistant-m1.md)）。
2. ~~麦克风在 Tauri/WebView2 的实测~~ ✅（2026-11-14 10:58：权限框→允许→录音→「结束」；
   未配语音服务时降级 UI 实测正确；自检状态变「已授权（可录音）」）。~~真实转写/朗读仍缺语音服务~~ **已于 2026-11-16 打通**（硅基流动 SenseVoiceSmall / CosyVoice2，见 ACCEPTANCE §2.13/§2.15）。
3. ~~规则意图替换为模型意图~~ ✅（`chat_complete` + `intent-model.ts`，失败/没配置回落规则并标注）。
4. ~~候选选择 / 快照恢复 / 冲突单步确认 / 计划参数编辑 / 偏好与形象配置~~ ✅（见 §4）。
5. ~~真实上游演练~~ ✅（2026-11-14）：出图 13:47（4 张 edit jpg）；**整条主线 19:18–19:34 真机跑通**
   （出图→挑 3→合成 15.000 s→导出桌面→「完成：产物已核验存在。」）；**含标题 20:05 再跑通**（标题卡抽帧可见）。
   桌面路径回填、同名冲突「换个位置…」、取消、杀进程对账都已实测。
   **仍未调用真实语音服务**（未配置），见第 2 项。
6. **Windows 桌面操作**：明确不在 M1；等上游 B3（调用前拦截）/B4（网络隔离）完成后再谈。


> 验收证据与未覆盖项：[ACCEPTANCE-assistant-m1](verify/ACCEPTANCE-assistant-m1.md)。
> 阶段 0 现状核查与 P0/P1 清单：[REVIEW-assistant-stage0](REVIEW-assistant-stage0.md)。

## 6. 验收口径（怎么算过）

- 单测：`cargo test -p yuncai-studio --lib voice::` 全绿；技能 dry-run 纯函数断言全绿。
- 门禁：`npm run lint` 0 errors、`tsc --noEmit` exit 0、`cargo test -p yuncai-studio --lib` 全绿。
- 演示：按第 1 节主线走一遍（可用假语音服务），确认分级、暂停/取消、审计记录与产物路径可核验。
- 任何未覆盖项（麦克风权限、真实上游语音）在验收记录里如实标注「未覆盖/需普通终端复跑」。

## 7. 当前状态（2026-11-14 21:39，按真机实跑更新）

| 验收项 | 状态 | 证据 |
| --- | --- | --- |
| 文字完成完整主线 | ✅ | 真机 19:18–19:34 与 20:05 两次跑通（出图→挑 3→合成 15 秒含标题卡→导出桌面）；verify 409 |
| 语音完成完整主线 | ◐ | 真机：麦克风采集/收起即停/失败保留录音已验；**23:17–23:20 用「真实 Rust 链路 + 本机假上游」跑通录音→转写→计划→朗读**（§2.8）；真实云语音仍待配 key |
| 结构化计划 + 程序端校验 | ✅ | `buildPlan` / `validateRequest` + node 断言 |
| 图片引用显式/稳定/可审计 | ✅ | 选择器/换参考图 + 审计 sessionId/taskId；真机任务账本记 sourceImage 与 4 个 jobId |
| 生成/选择/合成/导出调现有能力 | ✅ | 执行器只调 `submit_job` / `render_video` / `save_as`；真机四步全跑通，`ffprobe` 15.000 s |
| 挑三张不静默决策 | ✅ | 选择门：没挑就拒绝合成；挑选阶段另有「取消」出口 |
| 每步状态/产物/完成条件 | ✅ | 状态机 + artifacts + 缩略图 + 「完成条件」上屏 |
| 暂停/取消/失败/重启恢复 | ✅ | 执行中取消→`cancelled`；杀进程→`recoverable` 不自动重跑；**挑选态恢复回 `selecting` 并重新挂上挑选门** |
| 重试前对账 | ✅ | 出图不自动重跑；重试只跑失败步；恢复接续的 `submit` 计数断言为 0 |
| 高风险单步确认、审计无密钥 | ✅ | 覆盖冲突单步确认；E2E 审计正则；真机 `audit.jsonl` 无密钥字样 |
| 未配置如实提示/降级 | ✅ | 语音未配提前提示；出图未配走演示占位图；**规划模型连不上时按规则降级并写明失败原因** |
| 构建/lint/tsc/E2E | ✅ | node 293 / verify 409 / lint 0 / tsc 0 / cargo 86（+5 ignored） |
| 不宣称 Windows 任意操作 | ✅ | USER-GUIDE §10.5、RISK R15–R17 / R19–R21 |

**仍待你本人**：① 配「语音」服务后复验真实转写/朗读；② 托盘麦克风图标肉眼确认（收起面板后应熄灭）；
③ 复点「挑选态恢复 + 挑选阶段取消」——21:39 版已就绪，复点需先跑到挑选态（一次出图）。

**已知限制**：计划编辑只到字段级（张数/秒数/标题/导出路径/参考图）；Harness「运行任务」不由助理代跑；
默认对话模型已接通 magpie 网关（R21 已修，23:14 真机验证）；magpie 未运行时规划仍会如实降级为规则；恢复时不重建「产物→步骤」以外的映射。

## 8. 下一阶段建议（M2 候选，按价值/前置排）

1. **真实语音闭环（最高性价比）**：只需在模型中心配「语音」服务，就能把 ◐ 变 ✅；顺带确认托盘麦克风指示器。
   前置：语音服务地址/模型/密钥。风险：真实上游不稳定时的重试上限已实现（最多 2 次、沿用同一段录音）。
   **本地层已闭环（lead，2026-11-15）**：SAPI 本地语音桥（`scripts/local-speech-bridge.mjs`，
   Windows 自带中文合成/识别套 OpenAI 兼容壳）真机验证 §2.11——真实合成/真实识别、不花额度；
   口径如实：上游是本机 SAPI 不是云厂商，中文识别准确率一般（证明能识别，不证明识别得准）。
   两个语音脚本（fake-upstream / local-speech-bridge）均有 `--selftest`。云端厂商仍待用户 key。
2. ~~把规划接回模型（R21）~~ **已接通（2026-11-14 23:14）**：默认 provider 端口由 8402 纠正为 magpie 网关的 3425，模型为 loomy/DeepSeek-V4.1-Flash。后续可做：按任务复杂度选模型、给出费用上限。
   前置：用户决定用哪个 provider（会耗其额度）。风险：模型输出仍必须过 `validateRequest`，不得直接进执行器。
3. **候选评分与「自动挑选规则」**：M1 只有手动挑；M2 支持用户显式给出标准（如「构图最稳的三张」）后自动选，
   并在计划里写明规则与命中的候选，避免静默决策。
   **v1 已落地（ZCode，2026-11-15 凌晨）**：两条路——① 挑选界面「自动挑」（即时给规则）；
   ② 计划级规则：文字说「挑文件名带x/按顺序/前N张」→ 意图提取进计划（summary 明示
   「确认计划即授权按它自动挑」）→ 选择点自动挑（先展示候选再选中，审计带「计划级规则」）。
   只支持程序可判定的规则，审美类如实说做不了；没命中不硬凑、回落手挑。
   模型意图路径暂不产出 rule（回落手挑，如实）。
4. **多参考图与指代消歧**：M1 是单引用图 + 「换参考图」；M2 支持多图引用与选择器，仍坚持「不靠上下文猜图」。
   **进展（2026-11-16）**：可行性调研 + 三步计划见 [M2-4-MULTI-REFERENCE](M2-4-MULTI-REFERENCE.md)；
   步骤 A（kernel `source_images`/`sources()`，火山数组、桥加性 `images`）与 B（`sourceImages` 数组、上限 4、
   多选/换/删、审计「引用 N 张…按此顺序」）已落地并装包（安装版 11:59:02）。
   界面与计划真机通过（§2.12）；执行层只有「真实上游接受 2 图数组、1/4 完成」的部分证据（§2.12.1，
   且该次调用未获授权，已记事故与 R22）。**完整 4/4 与剩余 3 张待用户额度授权**；指代消歧（「把第二张当背景」这类）仍未做。
5. **可撤销的画布写入**：`applyCanvasOps` 目前只记录不改；M2 若要真写画布，需要先设计撤销/回滚与冲突合并。
   **已核实并补上证据（ZCode，2026-11-15 凌晨）**：`applyCanvasOps` 路由到画布真实 action
   （autoLayout/addNodeAtCenter），画布 document 自带 undo/redo。浏览器 E2E 已证明
   「助理整理的 ops 真的进了 undo 历史」：加节点 undo+1、撤销后节点消失、数量还原
   （回归缝 `window.__assistantCanvas`，仅 ?assistant-e2e=1）。handler 返回执行摘要（②）
   仍待做（现在是空泛的「N 个操作」）；`group` 依旧计划阶段拒绝。撤销责任在用户（Ctrl+Z），
   助理不代撤销、不声称「已回滚」。
6. **流程模板记忆**：长期偏好已有（尺寸/时长/导出目录/形象），M2 增加可编辑的「流程模板」，
   每条记忆带来源与更新时间，删除模板不影响历史作品与账本。
   **已落地（ZCode，2026-11-14 深夜）**：参数级模板（秒/张/挑/标题）——templates.json 版本化、
   同名=整份快照更新、应用只做精确同名（含糊不猜）、面板 应用/存/删 + 浏览器 E2E 3 条、node 8 条；
   流程形状（换步骤序列）仍不做。
7. **Windows 桌面操作：仍不做**。若将来要做，必须先补调用前拦截与网络隔离（REMAINING B3/B4），
   否则等于把「轮末检测」包装成「调用前已拦截」，与本项目的诚实口径冲突。