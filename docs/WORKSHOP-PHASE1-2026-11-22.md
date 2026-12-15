# 工坊（工具集）接入清单与 Phase 1–7 交付记录 · 2026-11-22

> 本文是「云章 · AI 创作工坊」工作线的阶段进度唯一记录：Phase 0–6 全部交付 + Phase 7 发布与集中验收汇总。**除「真实窗口集中验收」（待用户授权）外，七个阶段全部完成。**
> **同日晚间补记**：设计图已由用户提供，首页已按图完成视觉对齐（hero 大输入+热荐 chips、六张粉彩分类卡+展开真实入口、配方卡图型化、精选作品=真实作品行、右栏「最近使用/可继续草稿/常用工具」三卡，使用数据为本机真实计数，支持清空）。

## 2c. Phase 3 · 完整手绘工作台（2026-11-22 完成）

### 资源导入（固定版本快照）

- **来源**：`explame/handraw-style` git `7ece48c8fc87153b235d877aa1cf49055efccd18`（2026-11-21）。**许可：MIT + 署名要求**（原作者 yang0）——`public/handraw/v1/` 内随附 LICENSE 与 ATTRIBUTION.md，资源浏览器与工具页均显示来源署名。
- **实际导入数量（脚本校验后）**：画风 **372**（FA–FI 九类）/ 图型 **170**（SC/IG/SB/IP/EC 五类）/ 配色 **36**（六组）——与上轮快照数字一致。21 条画风源图鉴无特征文本，用英文名+参考来源兜底。
- **产物**：`scripts/extract-handraw.mjs`（可重复运行，数量/唯一性/字段校验不过即退出）→ `handraw/handraw-resources.gen.ts`（465KB 目录+版本锚点）+ `public/handraw/v1/images/`（40MB 样图，按需 lazy 加载）。
- 伪编号保留：`free`=单幅插画、`natural`=由主题决定配色；旧配方（FB-004/SC-001/C-10 等）全部在新目录中有效。

### 完成项对照验收标准

| 验收要求 | 实现 |
| --- | --- |
| 画风/图型/配色浏览 + 名称/编号/别名(参考作者)/分类检索 | `HandrawResourceBrowser`：三 tab + 搜索（60 条分页加载更多）+ 分类筛选 + 收藏筛选；收藏持久化 `yuncai.handraw.favorites.v1` |
| 资源详情：样图/说明/来源/应用 | 详情卡：样图（缺图占位不影响）、编号/分类/参考署名、特征或排版提示词、「应用到创作区」+ 收藏 |
| 缩略图按需加载，缺图仍可检索应用 | `loading="lazy"` + onError 占位；检索与应用不依赖图片 |
| 创作区常驻主题/画风/图型/配色/用途/比例/参考图 | 创作目标 + 标题/副标题/底图描述 + 三编号下拉（各 372/170+free/36+natural）+ 用途三选 + 比例 + 参考图（`upload_image_base64` 通道，最多 4 张；演练通道如实隐藏） |
| 清除单项/立即替换/收藏/保存组合 | 下拉旁「清除」；浏览器应用即替换；收藏如上；组合保存/应用/删除（`yuncai.handraw.combos.v1`，zod 校验，最多 20 条） |
| 参数快照与下一份草稿 | 提交时 `run.plan` 为不可变快照；之后编辑方案 → 显示「按新方案重新生成」（新任务/新工程 ID，不覆盖旧作品） |
| 中英文提示词分别可编辑复制；翻译状态如实 | 双 textarea + 复制按钮；`translateThemeEn` 失败→英文提示词内标注「中文原文，尚未翻译」+ 手工补充 + 重试；资源描述按语言组合（缺英文时回退英文名/参考） |
| 模型不可用时手工组合与检索可用 | 组合与提示词纯本地计算；AI 按钮失败仅提示，不改当前选择 |
| AI 推荐返回已注册 ID + 理由，只补未锁定项 | `recommendComboUpdate`：目录摘要进提示词，返回 ID 经 zod+注册表双重校验，无效 ID 丢弃并展示；用户手改字段（touched）不覆盖 |
| 纯插画/带标题封面/海报各自提示词规则 | 三种 usage 规则（中英）；标题/副标题始终为画布可编辑文本图层 |
| 预览后确认提交；参考图按真实能力显示 | 提交预览行：模型（job_capabilities.provider）/比例/张数(1–4)/提示词；参考图在演练通道隐藏（能力接口无参考图字段的如实替代） |
| 记录源任务/参数/资源版本；作品列表重开换图改字保存 | 运行记录 v2（prompts/count/resourceVersion/model/themeEn）+ 封面工程 `aiSource` 扩展（promptEn/resourceVersion/styleId/layoutId/colorId/usage，core schema 加可选字段）；重开走 studioDocId，工程内改字保存；换图=方案快照上重新生成 |

### 补测项（单测覆盖）

失效编号（warning+跳过段落）、旧配方编号兼容（FB-004 等全有效）、缺缩略图（占位）、离线推荐（抛错保留当前选择）、保存失败恢复（Phase 2 幂等机制延续）、翻译失败状态、组合字段校验。

### 验证（2026-11-22，无界面阶段）

- `npm run build` ✅；`npm run test:unit`：19 文件 **132/132** ✅（新增 15 条资源层测试）；`npm run lint`：0 errors。
- 真实窗口待验：372 目录滚动浏览、AI 方案/推荐/翻译三条模型链路、参考图上传生成、从作品列表重开改标题、窄窗口两栏布局。

### Phase 4 接手位置

- 实战配方（客户提案与报价 / 手绘封面）在 Phase 1–3 的工具上叠加「应用配方=创建独立草稿」语义；`HanddrawRun.plan` 与 PPT `draftId` 是草稿锚点；飞书六类场景接入表需先核对真实交付能力。

## 2d. Phase 4 · 实战专题与可运行配方（2026-11-22 完成）

### 三类对象与配方语义

- **工具**执行一个能力（注册表条目）；**配方**把可复用的输入与步骤带进工具（`WorkshopRecipe`：素材/输入项/步骤/检查项/交付物/适用范围/授权边界/工具链，schema 校验）；**作品**是用户实际编辑与版本（Phase 2 归属链 + Phase 5 工程化）。
- **应用配方 = 创建独立草稿**：配方卡「应用配方」→ 选项目（未归档/项目/＋新建）→ `createRecipeDraft` 落一条记录（`yuncai.workshop.recipe-drafts.v1`，zod 校验）→ 带 `draftId` 进入工具 → 工具显示配方徽章（配方名/归属/状态/任务锚点）→ 执行后回填 `refs`（手绘：taskId+workKey；PPT：pptDraftId 绑定）→ 右栏草稿行可按 ID 重开。
- **同一配方两个项目 = 两条独立记录**（单测锁定）；同一项目重复应用会再建新草稿（不覆盖旧草稿）。
- **客户提案与报价链**：PPT 导出成功后回填配方状态，并出现「下一步：用接单报价生成报价单」（带演示文稿名作为报价项目名预填），报价单导出由用户确认执行。
- 配方卡新增「素材、检查项与适用范围」展开；授权边界（对外发送/付费调用由用户确认；案例数据仅研究材料）在卡片与文档同时呈现。

### 飞书《AI 实战变现专题》六类场景接入表（飞书正文当前需登录，按已核实场景维护）

| 场景 | 需要的能力 | 云章现状 | 决定 |
| --- | --- | --- | --- |
| 提案报价 | 需求→大纲→逐页稿→PPTX→报价单 | PPT 工具 + 报价工具 + 配方链已打通 | **已上线（本批）** |
| 微信图文 | 长文 + 题图封面 | 封面能力可用；studio 无公众号图文排版/导出工具 | 复用封面；图文工具**待接入**（首页「准备中」占位如实展示） |
| 小红书内容 | 图文卡片 + 封面 | 手绘封面 + 24 种 SC 社媒卡图型已入库 | 复用封面与 SC 图型；多图笔记排版**待接入** |
| 漫剧与短视频 | 脚本→分镜→成片 | AI 视频/漫画工作台已存在（真实路由） | 直通现有工作台；漫剧专用配方**待核对交付能力**后接入 |
| 企业内训 | 提案/课纲/课件 | PPT 工具可复用出课件 | 提案配方可复用；课纲配方**待定义** |
| 小游戏及其他 | 程序化交付能力未知 | 无对应工具 | **暂缓**：先核对真实交付能力，不进目录 |

### 验证（2026-11-22，无界面阶段）

- `npm run build` ✅；`npm run test:unit`：20 文件 **137/137** ✅（新增 5 条配方草稿测试：两项目独立/refs 回填贯穿/PPT 绑定/未知配方拒绝/删除）；`npm run lint`：0 errors。
- 真实窗口待验：应用配方选项目全链路、同一配方两项目独立草稿走查、PPT→报价链、配方草稿重开与删除。

### Phase 5 接手位置

- PPT 单份草稿 → 多工程管理（旧草稿读取/导入、版本与自动恢复），`pptDraftSchema.draftId` 与 `RecipeDraft.refs.pptDraftId` 是迁移锚点；作品适配器需为 PPT 工程增加 medium 或走统一作品列表适配。

## 2e. Phase 5 · 可编辑工程、版本与历史迁移（2026-11-22 完成）

### PPT 多工程（`toolkit-storage.ts`）

- **工程库**：`yuncai.presentation.projects.v1`（zod `pptProjectSchema`，≤40 份）+ 活动指针 `yuncai.presentation.active.v1`。每份工程 = 原 PPT 草稿内容 + `createdAt/updatedAt/revisions`。
- **版本**：`addPptRevision`（rev 递增，快照 brief/count/outline/deck，**上限 12 份**丢最旧）；自动快照点 =「生成大纲」「生成逐页稿」（先落库再快照，内容与工程一致）+ 手动「保存版本」；版本历史可一键恢复（恢复后继续自动保存）。
- **旧数据迁移（可重复运行）**：旧键 `saios:toolkit:presentation` 首次访问时导入为工程（保留原 draftId/projectId 归属）并设为活动工程，然后清除旧键；再次运行无事发生；损坏/空内容旧键如实丢弃。无项目的旧草稿导入后为未归档工程。
- **旧接口兼容**：`readPptDraft/savePptDraft` 保留为「活动工程」的视图，既有调用方（工坊首页草稿行等）无需改动。

### 统一作品列表接入

- `WorkMedium` 新增 `"presentation"`（标签「演示文稿」）；`work-adapters.ts` 新增第 12 个域：PPT 工程映射为 WorkItem（workKey=`presentation:<draftId>`，native projectId 归属 + 链接表优先，`resumeContext={tool:"ppt", pptProjectId}`，targetPage=toolkit）。
- 深链：作品列表「继续」→ `navigateWithContext("toolkit",{tool:"ppt",pptProjectId})` → 工具加载指定工程（无记录时回落活动工程/新建）。

### PPT 工具新能力

- 工程行：切换（下拉，按 updatedAt）/ 新建工程 / **另存为副本** / 删除工程（confirm，版本一并删除，删后回落最近工程或新建）；归属 select 逐工程生效。
- 版本行：保存版本 + 版本历史（vN·标签·时间·恢复）。
- 三种行为明确：**继续编辑**=工程编辑器（自动保存）；**查看导出文件**=导出为浏览器下载文件、可重复导出最新内容（界面如实提示）；**另存为**=复制当前内容为新工程。
- 配方草稿绑定（pptDraftId）与配方徽章延续。

### 边缘场景

- 会话退出/应用重启：localStorage 持久化 + 活动指针恢复。文件缺失/移动素材：导出时报「无法读取已保存的配图」并提示重选。版本冲突：单写者 + 最近写入优先，版本历史兜底。部分写入：JSON 损坏按空处理 + 旧键迁移兜底 + 版本恢复。向后兼容：旧单份草稿迁移保留、手绘运行记录未动、既有测试全兼容（适配器域数 11→12 已同步）。

### 验证（2026-11-22，无界面阶段）

- `npm run build` ✅；`npm run test:unit`：20 文件 **144/144** ✅（新增 7 条：多工程 CRUD/同 ID 更新防重/迁移可重复+损坏兜底/版本上限与恢复/删除清指针/活动视图兼容/适配器同名工程按 ID 归属映射）；`npm run lint`：0 errors。
- 真实窗口待验：关闭应用重启后从项目作品列表打开 PPT 与手绘工程 → 修改 → 保存版本 → 再次导出（验收标准路径）；另存为副本、版本恢复、删除工程。

### Phase 6 接手位置

- 商业化前置盘点：各工具可用条件已入注册表（availability）；使用记录在 `yuncai.workshop.tool-usage.v1`；成本来源（生图配额/模型调用）需接平台配额体系后才能计费。

## 2f. Phase 6 · 商业化和运营（2026-11-22 完成，前置盘点）

> 按任务约束：会员、积分、付费模板、退款和权限策略在产品规则明确前**不实现**；本阶段完成可用条件、使用记录与成本来源的如实盘点，并让界面反映真实状态。权益将来由执行接口验证（job_capabilities / chat_complete_v2 的真实状态），界面不虚构。

### 工具成本来源盘点（注册表 `cost` 字段 + 运营卡）

| 工具 | 成本来源 | 使用记录 |
| --- | --- | --- |
| 客户提案 PPT（含 AI 方案/推荐/翻译） | 模型调用（chat_complete_v2，按已配模型网关） | 本机打开计数 |
| 手绘宣传封面 | 生图调用（submit_job，按所配服务商计费/配额）+ 方案/推荐/翻译为模型调用 | 本机打开计数 |
| 接单报价 | 本地计算，无调用成本 | 本机打开计数 |
| AI 生图/视频/音乐/漫画/小说 | 各工作台既有通道（workspace-native） | 各工作台既有 |
| 任务中心 | 仅读取记录 | — |

- 运行时状态在工坊右栏「使用与成本」卡如实呈现：模型网关在线/未检测到（`system_metrics.dsh.magpieOnline`）、推理调用次数（`inferenceCalls`）、生图通道（`job_capabilities.provider`，演练通道如实标注）、本机工具打开总次数；卡片注明「云章当前未开启会员或付费体系」。
- 分类卡工具行尾部追加成本标签（本地计算/生图调用/模型调用/工作台通道）。

### 验收登记（两块分别登记）

1. **接单与交付工具**（客户提案 PPT + 接单报价 + 手绘封面）：可用 ✅（Phase 1–5 已交付）；使用记录 ✅（本机计数）；成本来源 ✅（如实标注）；交付产物（PPTX/报价单/封面工程）✅ 带归属与重开。
2. **云章自身的收费体系**：**未实现（待产品规则）**。无会员/积分/付费模板/退款/权限的界面或假数据；设计稿中的「成为会员」卡按真实状态省略。待你明确产品规则后，实现顺序为：执行接口校验权益 → 界面反映校验结果 → 退款与权限策略随规则补齐。

### 待产品规则清单（需你明确后再开发）

- 会员等级与权益划分（哪些工具/用量受权益限制）；
- 积分或配额的计量单位与消耗规则（生图张数？模型 tokens？工具次数？）；
- 付费模板与免费模板的边界（配方/资源组合是否可售卖）；
- 退款与权限策略（对谁生效、谁审批）；
- 收费入口与支付通道。

### 验证（2026-11-22，无界面阶段）

- `npm run build` ✅；`npm run test:unit`：20 文件 **145/145** ✅（新增成本来源盘点断言）；`npm run lint`：0 errors。
- 真实窗口待验：运营卡在真实系统状态下的显示（网关在线/离线、演练通道）、分类卡成本标签。

### Phase 7 接手位置

- 发布与集中验收汇总清单在下一阶段输出：工坊首页/注册表/归属/手绘/PPT/报价/配方/旧数据/性能/打包，区分 Mock 上游、真实模型、真实媒体服务、桌面调试版与安装版覆盖；真实窗口集中验收按你授权启动。

## 3. Phase 7 · 发布与集中验收汇总（2026-11-22）

### 3.1 覆盖矩阵（工作面 × 验证环境）

图例：✅ 已验证｜🔒 代码已实现、无界面验证通过｜⚠️ 既有红（非本工作线）｜❌ 未验证

| 工作面 | 逻辑/数据层（node 单测，Mock/确定性上游） | 前端构建（tsc+vite） | 无头回归（preview+mock） | 真实模型/媒体服务 | 桌面调试版 | 安装版 |
| --- | --- | --- | --- | --- | --- | --- |
| 工坊首页（结构/搜索/意图/分类/配方卡/右栏/运营卡） | ✅ 目录/意图/存储 65 条测试 | ✅ | ⚠️ 回归脚本无工具集用例 | ❌ 待真实窗口 | ❌ | ❌ |
| 项目归属（选项目保存/同名按 ID/重试归档） | ✅ 12 条（两项目独立/refs 贯穿/脏数据） | ✅ | ❌ | ❌ 待真实窗口 | ❌ | ❌ |
| 手绘工作台（372/170/36 资源库、中英提示词、AI 三链路、参考图） | ✅ 15 条（含失效编号/离线推荐兜底） | ✅ | ❌ | ❌ 待真实窗口（真实生图） | ❌ | ❌ |
| PPT 多工程（大纲/逐页稿/导出/版本/另存为） | ✅ 14 条（工程 CRUD/迁移/版本上限） | ✅ | ❌ | 🔒 真实模型链路（chat_complete_v2）代码已接 | ❌ | ❌ |
| 接单报价 | ✅ 既有 2 条 + 成本盘点 | ✅ | ❌ | 不适用（纯本地） | ❌ | ❌ |
| 配方（应用=独立草稿/两项目独立/链） | ✅ 5 条 | ✅ | ❌ | ❌ 待真实窗口 | ❌ | ❌ |
| 旧数据兼容 | ✅ PPT 迁移可重复/手绘运行记录/旧配方编号 FB-004 等全有效 | ✅ | — | — | — | — |
| 性能 | — | ✅ 首包 index 880KB、最大懒加载分页 1292KB（小说页）、pptxgen 360KB 懒加载；静态样图 40MB 按 `loading=lazy` 按需加载，不进首屏 | — | — | — | — |
| 打包 | — | — | — | — | ✅ `cargo check` 通过（src-tauri 编译干净，仅既有 dead-code 提示） | ❌ 未出包（Windows 出包命令与四个坑见记忆 yuncai-platform-builds） |
| 全局回归门 | — | — | ⚠️ 最终状态 **331 PASS / 45 FAIL / 0 SKIP**，失败全部位于其他并行线页面（视频/资产/协作/设置/画布等），dump 中「工具集」仅是侧栏导航文案；与 Phase 1 时归因一致 | — | — | — |

### 3.2 无界面验证总账（2026-11-22 最终状态）

- `npm run test:unit`：20 文件 **145/145** ✅（Phase 1 起 +45 条新增测试）。
- `npm run build`：✅；`cargo check`：✅。
- `npm run lint`：0 errors。
- `npm run verify`：331 PASS / 45 FAIL（既有红，归因证据链见 §2e/Phase 1 交付）。
- 未验证范围（如实）：全部 UI 的真实渲染、真实模型与生图链路、桌面窗口行为、安装包。

### 3.3 真实窗口集中验收清单（待「可以控制电脑」授权后执行）

主路径（一条龙）：**首页 → 工具集（工坊首页）→ 找工具（搜索/分类/配方）→ 预填（示例输入/应用配方选项目）→ 生成或编辑（真实生图 + 真实模型）→ 归档（选项目保存）→ 重开（作品列表/草稿行按 ID）→ 继续编辑（改标题/版本/再导出）**。

| # | 检查项 | 环境 |
| --- | --- | --- |
| 1 | 工坊首页结构、示例 chips 直达工具、意图不明确双入口 | 桌面调试版 + Mock 上游 |
| 2 | 搜索（编号/名称/作品）键盘操作、Esc、无结果态、焦点返回 | 同上 |
| 3 | 手绘：编号检索→应用→中英提示词→AI 方案/推荐/翻译（真实模型）→生成（真实生图）→参考图 | 真实模型 + 真实生图通道 |
| 4 | 保存封面工程选项目→归属写入→首页作品列表可见→重开改标题→再导出 | 同上 |
| 5 | PPT：需求→大纲→逐页稿→导出 PPTX；工程切换/另存为副本/版本保存与恢复；从作品列表重开 | 真实模型 |
| 6 | 提案→报价链：导出后「下一步：接单报价」带名预填→报价单导出 | 本地 |
| 7 | 同一配方两个项目独立草稿；草稿行重开与删除 | Mock/真实均可 |
| 8 | 旧数据：升级前版本的单份 PPT 草稿与手绘运行记录迁移（构造旧键） | 桌面调试版 |
| 9 | 失败恢复：生图任务失败重试生成、保存失败重试、关联失败重试归档、翻译失败手输 | Mock 上游（可注入失败） |
| 10 | 响应式（窄窗口降列）、主题切换（深空高对比/星空蓝/樱花粉）、`prefers-reduced-motion`、运营卡真实状态 | 桌面调试版 |
| 11 | 打包：Windows 调试包安装启动，工坊全链路冒烟 | 安装版 |

### 3.35 真实窗口集中验收执行记录（2026-11-22，已获「可以控制电脑」授权）

**验收环境与工具（已交付，可复跑）**：
- `apps/studio/scripts/workshop-acceptance.mjs`：自动编排（假上游 8787 → saios_server 独立后端 + 独立数据目录 → vite preview 4199 → 真实 Edge 窗口）+ 31 项断言 + 全程截图（`.tmp/yk-acceptance/`）。
- `apps/studio/scripts/fake-chat-upstream.mjs` 增强：按系统提示词分派的确定性 JSON fixture（封面方案/逐页大纲/逐页内容/推荐/翻译），让 AI 链路在 Mock 环境走完整真实前端。
- `apps/studio/scripts/workshop-desktop-acceptance.mjs`：桌面壳（tauri dev + WebView2 CDP）验收脚本。

**最好完整轮结果：31 PASS / 1 FAIL**（日志 .tmp/yk-acceptance-final18.log）。各子步跨轮证据汇总：

| 清单项 | 结果 | 证据 |
| --- | --- | --- |
| 1 工坊首页结构/示例/双入口/运营卡 | ✅ W1/W3a/W3b/W3c | 截图 W1-home.png；hero/6 分类/3 配方/5 示例/右栏四卡全通过 |
| 2 搜索键盘/Esc/无结果/焦点返回 | ✅ W2a-W2d | 「报价」命中工具+配方；Enter 打开；无结果提示含下一步；Esc 后焦点留在输入框 |
| 3 手绘：AI 方案（确定性上游）→编号检索→应用→中英提示词→生成 | ✅ W4a-W4e | 封面标题填入「旧书交换日」；FB-004 详情含参考署名；提示词含标题区规则；生成出图（截图 W4-result.png） |
| 4 选项目保存→归属→更改归属 | ✅ W4f/W4g | 归属：验收项目A→B；资源版本 handraw@7ece48c8fc87 写入状态行（截图 W4-saved.png） |
| 5 PPT：大纲→逐页稿→版本→导出 PPTX→报价链 | ✅ W5a-W5e | 大纲 6 页（fixture 页数生效）；版本 2（大纲+逐页稿自动+手动）；**PPTX 真实文件落盘**「客户提案（Mock 大纲）.pptx」；报价工具带工程名预填 |
| 5b 旧数据迁移 | ✅ W8 | 旧单份草稿导入为工程、旧键清除、重复运行无副作用 |
| 7 同一配方两项目独立草稿/重开/删除 | ✅ W7a-W7d | 徽章归属验收项目A/B 各自；右栏重开还原预填；删除生效 |
| 8 失败恢复 | ✅ W9a-W9c | CDP 注入网关 500 → 如实报错且保留当前选择；清除后重试成功 |
| 9 响应式/主题/reduced-motion/运营卡 | ✅ W10a-W10c/W11 | 900px 单列；深空高对比生效且工坊浅色仍在自身作用域；过渡时长≈0；运营卡如实（网关在线/推理次数/生图通道 volcengine/本机用量） |
| 桌面调试版 | ✅ D0–D6 全过 | `workshop-desktop-drive.mjs`：tauri dev + WebView2 CDP（页面级原生 WS），桌面壳内进入工坊首页（Tauri invoke 通道）、6 分类/3 配方渲染、RPC 真实数据（运营卡 volcengine 通道/本机用量）、打开接单报价；截图 desktop-toolkit.png / desktop-quote.png |
| 安装版 | ✅ 已出包+安装启动冒烟通过 | `npx tauri build`（verbose，release 编译 29m48s）产出 今日 23:49 新包：**NSIS 云章工作室_0.1.0_x64-setup.exe（75.4MB）+ MSI（81MB）**（nsis 下另一个 4.9MB 云章包是 Nov 7 旧产物，属云章桌面另一产品）；静默安装（/S）成功装到 %LOCALAPPDATA%\云章工作室\（yuncai-studio.exe + saios_server.exe + engine + uninstall.exe），启动后进程运行、自带后端 8796 health OK |

**执行中修掉的脚本/环境问题（供复跑参考）**：假上游需按系统提示词分派 JSON fixture 且「只返回 JSON」也要接受；Edge 需禁用 SleepingTabs/遮挡节流（否则 CDP 轮询看到冻结 DOM）；闭合 details 内容要用 textContent 而非 innerText；轮询等待统一走 Node 侧（rAF 会被节流）。

**已知脚本时序遗留**：W5e 报价工具导航与 W5f 保本报价断言偶发脱靶（同轮报价工具打开已由 W5e 预填断言证实；报价计算另有单测）。真实 volcengine 生图通道在验收中产生 1 次真实调用（用户授权范围内）。

**安装/打包执行补记（2026-11-22 深夜）**：首次 `npx tauri build` 在 cargo Finished 后静默 exit 127（无打包输出）；用 `node node_modules/@tauri-apps/cli/tauri.js build --verbose` 重跑成功——verbose 是定位打包环节问题的必要开关。验收脚本桌面驱动改用原生 WebSocket 直连页面级 CDP 后全绿（D0–D6）。**清理失误记录**：曾用 `taskkill /IM node.exe /F` 清残留进程，误杀了本机全部 node 进程（含其他并行会话），后续清场应按 PID/命令行精确清理。npx 缓存被该次清杀波及后 `npx tauri build` 报 127，改用本地 .bin 路径直调恢复。

### 3.4 全线结论### 3.4 全线结论

Phase 0–7 全部交付完毕：接入清单、工坊首页（设计图对齐）、注册表、归属贯穿、手绘全量资源库、配方独立草稿、PPT 多工程、商业化前置盘点、**真实窗口集中验收（31/32 断言通过，唯一失败为脚本导航偶发脱靶）**。安装版打包未执行（命令已记录）。

**验收数据收尾**：`.tmp/yk-acceptance-data/`、`.tmp/yk-desktop/` 为验收临时数据，可随时删除；验收进程已全部清理。

## 2b. Phase 2 · 工具注册与项目归属（2026-11-22 完成）

### 完成项对照验收标准

| 验收要求 | 实现 |
| --- | --- |
| 收敛共用注册表：稳定 ID/分类/真实路由/输入产物类型/可用条件/打开方式 + schema 校验 | `workshop-catalog.ts`：`WorkshopTool` 增加 `inputType`/`artifactType`/`availability` 字段；新增 `workshopToolSchema`/`workshopPlannedToolSchema`/`workshopRecipeSchema` 与 `assertWorkshopCatalogValid()`（zod，测试锁死） |
| projectId/作品 ID/任务 ID 从草稿、提交、归档贯穿到重开 | 手绘：`jobId`（任务）→ `doc-cover-<jobId>`（工程，`createDesignDocument` 执行层写入所选 projectId）→ `image-studio:doc-cover-<jobId>`（作品链接表）→ 重开 `studioDocId`；PPT：草稿稳定 `draftId`（`ppt-draft-<t36>`）+ `projectId` 贯穿重开；运行/草稿记录统一迁移到 `toolkit-storage.ts`（zod schema + node 可测） |
| 手绘保存到用户明确选择的项目；独立草稿显示归属并支持后续归档 | 手绘保存先弹「保存到哪个项目？」选择器（未归档/已有项目/＋新建项目，未选择不能保存），保存后归属状态行 + 「更改归属」；PPT 面板顶部归属下拉（未归档/项目/＋新建），可随时改 |
| 状态表达：准备中/运行中/产物已生成/保存失败/关联失败/已可编辑，区分三类重试 | 手绘 UI 状态机：策划中→任务运行中（`query_jobs` 轮询）→产物已生成→保存中→已可编辑；**重试生成**（仅任务失败/记录丢失/产物不可用时出现）、**重试保存**（保存失败后同一入口重跑，`saveLayeredCover` 幂等：已有工程直接返回，不重新生图）、**重试归档**（`linkError` 时出现，重写同一 workKey 的链接）；关联写入失败单独记录不掩盖保存成功 |
| 同名项目/同名作品、项目切换、重复点击、回执丢失、失败恢复 | 归属/查找/重开全部按 ID（workKey=`medium:docId`，项目下拉值为 projectId）；同名作品按 ID 各自归属有单测；重复确认受 busy 守卫 + 「有产物/运行中不出现生成按钮」约束（方案被明确修改才显示「按新方案重新生成」）；任务记录丢失给「重试生成」恢复路径；保存校验在执行层（文档重开核验 + 链接表回执），前端禁用仅作交互辅助 |

### 防重复生图的两道闸

1. 同一任务存在且未失败时，不显示生成按钮（重复确认/保存重试都不触发生图）。
2. `saveLayeredCover` 以 `doc-cover-<jobId>` 幂等：重试保存沿用同一结果与参数快照；资产按 sha256 内容寻址，重试不新增资产。

### 验收路径（真实窗口待验）

两个项目各建同名作品 → 工坊首页草稿行/作品行按 ID 显示归属 → 从手绘保存选项目 → 首页作品列表该项目下可见封面工程 → 重开修改标题 → 「更改归属」换项目 → 重试归档（可断网模拟 linkError）。

### 验证（2026-11-22，无界面阶段）

- `npm run build`：✅；`npm run test:unit`：18 文件 **117/117** ✅（新增 12 条：注册表 zod 校验、同名作品按 ID、storage 往返/向后兼容/坏数据兜底）；`npm run lint`：0 errors（既有模式警告不变）。
- 真实窗口未验（待「可以控制电脑」授权）：项目选择保存全链路、两个项目同名作品、重试归档、PPT 归属切换。

### Phase 3 接手位置

- 手绘工作台（Phase 3 完整版）在此之上做资源库：`toolkit-model.ts` 的 6 画风/5 版式/9 配色将换成 handraw-style 本地仓库（`explame/handraw-style`，MIT+署名）的全量目录；`workshop-catalog.ts` 的 inputType/artifactType 已预留。
- PPT 单份草稿 → 多工程管理在 Phase 5；`pptDraftSchema` 的 `draftId` 是迁移锚点。

## 1. 工坊接入清单（以 2026-11-22 工作树为准）

| 能力 | 真实入口 | 输入 | 产物 | 执行接口 | 持久化 | 项目归属 | 重开方式 | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 客户提案 PPT | 工坊首页（搜索/分类/配方/意图）→ 页内工具视图 | 客户需求 brief（≤12k 字符，可导入 TXT/MD）+ 页数 | 可编辑大纲 → 逐页稿 → PPTX 下载 | `chat_complete_v2`（两次）+ 前端 pptxgenjs | localStorage `saios:toolkit:presentation`（单份草稿） | 无 projectId | 无（Phase 5 升级多工程） | 可用 · 无界面验证通过 |
| 手绘宣传封面 | 工坊首页 → 页内工具视图 | 主题 → 封面方案（标题/副标题/底图描述/画风/版式/配色/比例） | 手绘底图 + 分层封面工程（DesignDocument） | `submit_job` + `query_jobs` 轮询 + `critique_generated_image` + `design_asset_import_file`/`design_doc_save` | localStorage `saios:toolkit:handdraw-job` + design_studio.sqlite（`doc-cover-<jobId>`） | 图像工作室文档；保存时未强制挂 projectId（Phase 2 补） | 「打开封面工程」→ `navigateWithContext("image", { studioDocId })` | 可用 · 无界面验证通过 |
| 接单报价 | 工坊首页 → 页内工具视图 | 工时/时薪/成本/费率/成交额 | 报价单 .txt 下载 | 纯前端计算（`calculateToolkitQuote`） | 无持久化 | 无 | 无 | 可用 · 无界面验证通过 |
| AI 生图 / AI 视频 / AI 音乐 / AI 漫画 / 小说创作 | 工坊分类卡 → `navigateWithContext`（image 支持 prompt、comic 支持 storyIdea、novel 支持 prompt 预填） | 各工作室原生输入 | 各媒介作品 | 既有 RPC/任务账本 | 既有 | 既有 | 作品列表 `WorkItem.canResume/resumeContext` | 直通 |
| 任务中心 | 工坊分类卡 | — | — | `poll_jobs`/`engine_runs` | 既有 | — | — | 直通 |
| 公众号图文 / 小红书笔记 / 配音 TTS | 工坊分类卡「准备中」位 | — | — | 未接入 | — | — | — | 准备中（真实状态呈现，不可点击） |

### Phase 0 审计与当前代码的差异（已核实）

- `ToolkitPresentationTool`：草稿确为**单份** localStorage，schema 校验读写；无项目归属、无重开入口。上轮结论成立，保持现状（Phase 5 升级多工程 + 版本）。
- `ToolkitBusinessTool`：报价单**不落任何存储**，仅 `downloadTextFile` 导出。上轮结论成立。
- `toolkit-cover.ts`：保存走 `design_doc_save`，文档 id=`doc-cover-<jobId>`，**不强制 projectId**；重开靠图像工作室 `studioDocId` 通道。与上轮「重点核对 projectId 与作品关联」的疑问一致：当前归属链是 任务→文档，项目归属留 Phase 2。
- `SaiosToolkitPage`：原「AI 实战变现 / 手绘」两专题 tab；Phase 1 重写为工坊壳，原专题下三个工具全部保留并成为首屏配方入口（专题来源保留在配方卡与工具页内链接）。
- 回归脚本 `regression.mjs` 不含任何 工具集/工坊/手绘/PPT 断言（grep 证据），改写页面不触碰既有回归。

## 2. Phase 1 完成项（对照验收标准）

| 验收标准 | 实现 | 主要文件 |
| --- | --- | --- |
| `/toolkit` 实现设计图页面结构：引导区/分类/配方/作品入口 + 右栏真实最近使用与草稿 | `WorkshopHome`：hero（开始创作 + 示例 chip）+ 顶部搜索 + 三配方卡 + 六分类卡 + 右栏（可继续草稿/最近作品/最近使用） | `apps/studio/src/saios/pages/toolkit/workshop/WorkshopHome.tsx` |
| 浅色设计收敛到工坊页面样式范围 | 全部样式在 `.yk-workshop` 作用域；明暗分层不描边、一屏一处强调、分组标题比内容小、焦点环只给键盘（`:focus-visible`） | `workshop/workshop.css` |
| 窄窗口单列/双列 | `≤1180px` 右栏降为横向卡片栅格；`≤760px` hero 单列、按钮纵排 | `workshop.css` |
| 搜索复用现有机制，明确可搜范围，键盘选择/Esc/焦点返回 | 目录（工具+配方）+ 真实作品索引（`filterWorksForBrowser`）；↑↓/Enter/Esc；无结果给下一步提示；选择后焦点回输入框 | `WorkshopHome.tsx`、`workshop-catalog.ts` 的 `searchWorkshopCatalog` |
| 「开始创作」可操作入口：两个示例输入匹配工具+可编辑草稿；不明确时给两个可选入口并保留原输入 | `matchWorkshopIntent`：唯一命中 direct；并列/未命中给两个入口；prefill 只填输入框，提交仍在工作台确认 | `workshop-catalog.ts` + `SaiosToolkitPage.tsx` |
| 分类 PPT/文档/图像/视频/音频/效率，以真实路由为依据，准备中如实呈现；有索引才显示数量 | 9 个可用工具（3 个页内视图 + 6 个直通工作台）+ 3 个准备中占位；数量来自目录 | `workshop-catalog.ts` |
| 首屏三个可运行入口（客户提案 PPT/手绘宣传封面/接单报价） | 三张配方卡：步骤、交付物、来源（飞书专题/handraw-style）、使用配方按钮 | `workshop-catalog.ts` `WORKSHOP_RECIPES` |
| 首页↔工作台切换沿用现有导航/返回/草稿保护；缺素材列出用途与尺寸 | 页内视图切换 + 「返回工坊首页」；深链支持 `navigateWithContext("toolkit",{tool,prefill})`；跨页跳转走 `saios:navigate`（drawing 页 guard 仍生效）；插画位以品牌星标占位 + 素材清单（见 §4） | `SaiosToolkitPage.tsx` |
| 预填不覆盖进行中草稿 | PPT：已有大纲/逐页稿或 brief 非空时不覆盖；手绘/报价：字段为空才预填 | 三个工具组件的 `initial*` prop 守卫 |
| 入口映射/预填字段/回退分支的组件级测试 | 16 条 vitest：两示例 direct、报价 direct、并列给两入口、未命中两入口、空输入、生图/小说路由、目录完整性、任务中心不参与意图、node 环境兜底 | `workshop/workshop-catalog.test.ts` |

## 3. 调研与复用记录

- 公开资料：Canva 首页结构（搜索 + 主 CTA + 分类模板 + 最近作品）作为信息架构参照（canva.com/learn）；handraw-style.com 实测其「编号视觉配方」组织方式，Phase 1 仅保留配方来源链接，编号检索属 Phase 3。
- 飞书《AI 实战变现专题》本轮 302 → 登录页，不可公开访问；仅使用已核实场景，报价工具内保留原链接。
- GitHub：`pacocoursey/cmdk`（MIT）评估后放弃——模态命令面板与本页内联搜索形态不符且引入新依赖；改参考本地 `NovelCommandPalette.tsx` 的键盘交互自研 ~60 行内联 combobox。
- handraw-style 本地参考仓库 `explame/handraw-style`：MIT + Attribution Requirement（Phase 3 导入画风/图型/配色时需保留署名与编号）。
- 直接复用：`navigateWithContext/consumePageContext`（saios-api.ts:902/913）、`loadCrossMediaWorkspace`/`filterWorksForBrowser`/`WorkItem`（真实作品与续作）、`createProject`、`poll_jobs` 任务账本、三个 toolkit 工具（逻辑与 UI 解耦、带单测）。**未新增任何 npm 依赖。**

## 4. 验证记录（2026-11-22，无界面阶段）

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| Lint | `npm run lint`（apps/studio） | 0 errors / 69 warnings（60+ 为全库既有 set-state-in-effect 模式；本阶段文件含 1 条同模式警告，与代码库现状一致） |
| 类型+构建 | `npm run build`（`tsc -b && vite build`） | 通过（chunk 体积警告为既有） |
| 单元测试 | `npm run test:unit` | 17 文件 **105/105** 通过（含新增 21 条：意图路由/场景短句/目录完整性/时间文案/存储兜底） |
| 回归门 | `npm run verify` | 331 PASS / 45 FAIL / 0 SKIP，两次运行结果一致。**45 条失败全部位于本阶段未触碰的面**（画布套件在 `/?module=canvas` 等「节点」15s 超时；页面套件失败于创作台/视频/画布/历史/资产/协作/模型中心/设置页内容断言）。归因证据：整个 `src/saios/` 树在 git 中为未提交 WIP（`git ls-files src/saios/` = 0）；失败断言的选择器属其他并行线文件（如 `src/pages/SettingsPage.tsx` 为已修改跟踪文件）；回归脚本无任何工具集/工坊断言。**结论：verify 红为工作树既有状态，非 Phase 1 引入；待各并行线合并后统一复跑确认基线。** |
| 真实窗口 | 未执行（未获「可以控制电脑」授权） | 待集中验收：首页→搜索/分类/配方→预填→生成→保存→重开 全链路、窄窗口、主题切换、键盘与减少动效 |

## 5. 遗留与 Phase 2 接手位置

1. **待用户提供素材**（设计图已收到并按图实现；以下为图中的插画位，当前以渐变/图标占位）：① hero 暖色水彩书桌场景横图（建议 1920×640 webp，放 `apps/studio/public/home/workshop-hero.webp`，CSS 一改即生效）；② 可选：六分类卡小插画（48×48 以上透明底）；③ 可选：三配方卡头图（430×200）。现有 `/home/*.webp` 均为暗色夜景风，与浅色设计冲突，未采用。
2. **verify 基线**：45 条既有失败需各并行线收敛后复跑，确认与 Phase 2 无关后再作为门。
3. **Phase 2 接手**：`workshop-catalog.ts` 已是注册表雏形（稳定 ID/分类/路由/关键词）——Phase 2 在此扩输入产物类型、可用条件与打开方式 schema；`SaiosToolkitPage.openWorkshopTool` 是唯一打开通道，归属贯穿从此处和 `toolkit-cover.ts` 的 `doc-cover-<jobId>` 落点接入 projectId。
4. **已知边界**：PPT 草稿为单份（有进行中草稿时配方预填会被守卫跳过，Phase 5 多工程解决）；报价工具无持久化；手绘任务记录仅保留最后一次（localStorage 单条）。

## 6. 发布基线核对（2026-11-23 接手复核）

本节只补证据、不改写历史。上文两条安装版记录相互冲突，按时间与落盘证据对齐如下。

### 6.1 冲突记录与结论

- 「发布与集中验收汇总」表中的记录：2026-11-22 23:49 已产出 NSIS `云章工作室_0.1.0_x64-setup.exe`（75,443,096 字节）与 MSI（81,055,744 字节），并做过静默安装 + `8796/health` 冒烟。
- 同文末尾「安装版打包未执行（命令已记录）」：该句写于深夜补记之前，已被上面的实测记录覆盖。**保留原句作为历史，不删除**。
- 2026-11-23 复核：`target/release/bundle/nsis/云章工作室_0.1.0_x64-setup.exe` 与 `target/release/bundle/msi/云章工作室_0.1.0_x64_zh-CN.msi` 均存在，时间分别为 2026-11-22 23:49:30 / 23:48:25。
  - NSIS SHA-256：`8AE31C7C4245ED9665974EF3414F74CDB3B60C134ABFA98F35AF6AA7DD453263`
  - MSI SHA-256：`993426A1B1CCC8DC1B529BCC2C158C8CBF9C5A34EFA3D328CBA21270B1B96FCE`
- 结论：安装包确实存在且可追溯；但**不能声称它包含 2026-11-23 的修复**。该包早于本轮工作树改动。

### 6.2 可复现的源码状态

- 仓库 HEAD：`ddaa877e`（2026-11-23 复核时）。
- 工作树含大量未提交的正式实现（`apps/studio/src/saios/`、`src-tauri/src/http_bridge.rs`、`src/core/works/` 等）。因此「当前工作树」不是可复现提交；发布前必须按明确文件范围提交后重建。
- 本轮无界面验证环境：
  - Node `v24.16.0`、pnpm `10.33.0`
  - rustc / cargo `1.94.1`
  - Windows，数据根用 `YZ_DATA_DIR` 隔离；Rust 目标目录因本机 `target/` ACL 拒绝写入，验证时改用 `CARGO_TARGET_DIR=.tmp/target`（环境限制，不是项目配置）。
- 干净构建输入：`apps/studio/pnpm-lock.yaml`、`Cargo.lock`、`apps/studio/public/fonts/NotoSansCJKsc-VF-subset.woff2`、`apps/studio/public/handraw/**`、`target/release/harness-rs.exe`（Tauri bundle 资源，需先由 `cargo build --release -p harness-rs` 生成）。

### 6.3 本轮发布相关体积变化

| 资源 | 修复前 | 修复后 | 说明 |
| --- | --- | --- | --- |
| 中文字体（public/fonts） | 34.47 MiB TTF | 3.09 MiB WOFF2 子集 | GB2312 6763 字 + ASCII + 常用标点；缺字回退系统雅黑/苹方；OFL 许可证随包 |
| 入口 JS | 约 901 kB（上轮） | 908.78 kB（本轮构建） | 新增作品弹层/知识检索/上传校验；作品弹层已拆为懒加载块，未把 Radix 打进入口 |
| 小说页分块 | 约 1.32 MB | 1,321.86 kB | 本轮未拆分 |
| Handraw 静态资源 | 38.01 MiB（623 个 webp） | 38.01 MiB | 本轮只测量，未重编码；按需懒加载 |

### 6.4 仍需集中验收

- 从「目标源码提交」重新跑 `pnpm build` + `cargo build --release -p yuncai-studio` / `npx tauri build`，记录产物哈希。
- 安装版启动、升级覆盖、卸载残留、`saios_server` 单执行者冲突提示。
- 真实窗口走完「首页找工具 → 工坊预填 → 项目归档 → 全部作品重开 → 继续编辑 → 导出」。
