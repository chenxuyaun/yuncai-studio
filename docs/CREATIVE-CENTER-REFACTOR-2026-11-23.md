# 云章创作中心修复与体验重构 · 调研、复用决策与验收台账（2026-11-23）

> 依据 `AGENTS.md`、`.agents/rules/research-and-reuse.md` 与 `.agents/rules/agi-feature-workflow.md` 编制。保留既有项目、作品 ID、历史数据、旧路由、深链、队列和审批票据，在现有领域模型与任务账本上增量修复与改造。

---

## 1. 用户目标与验收边界

- **目标**：修复并重构创作中心 7 个工作台（AI 生图、AI 视频、绘制动画、AI 音乐、AI 漫画、小说创作、角色卡）并收尾对话中枢到各工作台的交接。
- **核心体验标准**：
  1. 用户既能从工作台直接开始，也能从对话/首页/工坊带参数进入；同一作品从任一入口打开，都回到正确的项目、工程与编辑位置。
  2. 明确展示当前选中对象、已保存/未保存状态、真实能力边界与失败恢复入口；杜绝静默覆盖、静默丢参数或未经确认的额外付费调用。
  3. 严格区分「无界面验证通过」与「真实窗口已验」（在用户明确授权「可以控制电脑」前，仅执行无界面检查与自动化单测/构建/API 验证）。

---

## 2. 外部调研证据摘要（公开资料 + GitHub）

### 2.1 公开资料调研结论（AGI 创作工作台标准实践）

检索关键词：
- `AI creative studio UX guidelines image generation inpainting mask selection video storyboard I2V workflow draft recovery confirmation`
- `comic storyboard editor speech bubbles AI novel writing canon consistency character sheet asset management WebAudio step sequencer UX`

三问结论：
1. **应该怎么做（产品与工作流）**：
   - **图像生成与局部重绘**：参数分级（主输入/比例/风格常驻，高级项折叠）、多图结果必须支持明确选中与分支迭代、遮罩重绘需与底图真实比例严丝合缝并支持连续笔触与撤回、质量评估只给建议，再次触发付费/额外生图必须经过用户显式确认（展示目标图、操作与通道/成本）。
   - **视频分镜与 I2V**：分镜卡片与时间轴统一心智模型（顺序、景别、动作、时长、首帧/动态素材绑定），明确区分新建空工程、示例模板、打开保存工程、跨工作台接图；全局角色/风格托盘贯穿镜头；渲染提供真实进度、取消与配乐/字幕开关。
   - **漫画 / 小说 / 角色 / 音乐 / 绘制动画**：漫画需要可读的画布分页/条漫视图、单格选中与角色锚点持久化、非破坏性拆镜和真图导出；小说需要把核心写作/大纲/设定与低频运维/协作解耦，保障按章时间戳与草稿恢复；角色卡作为跨媒介视觉与人设锚点；音乐与绘制动画须如实标明本地合成/算法边界，提供可视化编辑与稳定导出。
2. **如何做（技术选型与架构）**：
   - 保持单一权威领域文档（`DesignDocument` / `NovelBook` / `VideoProjectRecord` / `ComicProject` / `MusicTrack` / `CharacterCard` / `DrawingProject`），通过统一 `workKey` 与 `project_work_link` 维护归属与深链，不新增平行任务账本。
3. **如何做好（质量闭环、恢复与可靠性）**：
   - 所有跨工程切换先做原子状态重置，杜绝项目 A 的预览/素材/音频泄漏到项目 B；
   - 统一草稿与服务端时间戳单位（毫秒/秒归一），防止旧草稿覆写后台更新；
   - 任何破坏性动作（覆盖分镜、重置工程、额外付费重绘）均有明确确认与防重保护；
   - 不可用/未接入后端的能力如实标注或降级，绝不静默丢弃遮罩/结果或伪装完成。

### 2.2 GitHub 开源实现检索与选型对比

检索关键词：
- `domain:github.com react video timeline editor canvas mask inpainting konva tiptap accessible primitives MIT license`
- `domain:github.com xzdry react-timeline-editor OR wavesurfer.js OR tonejs OR radix-ui primitives OR OpenCut video editor MIT license`

| 候选项 / 仓库 | 能力范围 | 许可 | 维护与兼容性 | 接入成本 | 本轮采用决定 |
| --- | --- | --- | --- | --- | --- |
| `konvajs/konva`（云章已装 `konva@10.9.1`） | 2D 多图层画布、变换、导出 | MIT | 活跃，Windows/Tauri/Web 全兼容 | 0（已装） | **直接复用本地**：继续承担设计工作室画布与导出 |
| `ueberdosis/tiptap`（云章已装 `@tiptap/react@3.34.0`） | 富文本/纯文本正文编辑、选区与扩展 | MIT | 活跃，兼容 React 19 | 0（已装） | **直接复用本地**：保留小说编辑器底座，修清纯文本契约与协作写回 |
| `radix-ui/primitives`（云章已装 `radix-ui@1.8.1`） | 无障碍弹层、菜单、对话框与焦点管理 | MIT | 活跃（WorkOS 维护） | 0（已装） | **直接复用本地** + 复用现有无障碍弹窗模式 |
| `xzdarcy/react-timeline-editor` | 通用多轨时间轴组件 | MIT | 维护偏缓，依赖旧 React 生态，与现有分镜卡模型存在双态同步成本 | 中高 | **不引入**：本轮优先收敛 `SaiosVideoPage` 单一分镜时间轴模型，复用 `video-director.ts` 与 `video_tools.rs` |
| `OpenCut-app/OpenCut` | 独立 Web/桌面非线性视频剪辑应用 | MIT | 整站应用级体量（非轻量组件），改造成本极高 | 极高 | **仅参考交互心智，不引入源码** |
| `wavesurfer-js/wavesurfer.js` / `Tonejs/Tone.js` | 音频波形可视化 / WebAudio 音乐引擎 | BSD-3 / MIT | 活跃，但当前 AI 音乐仅需稳定的音符步进器与原生 `<audio>` 播放导出 WAV | 中 | **暂不新增依赖**：先用零依赖原生 WebAudio + Canvas/DOM 步进音序器与 `<audio>` 解决真实可用性，待接入外部 AI 音乐模型后再评估波形库 |

**总复用策略**：不新增任何 npm 或 Cargo 依赖；全面优先复用云章现有底座（`saiosRpc`、`creativeRuntime`、`draft-store`、`project-work.model`、`video_tools.rs`、`muse_video.rs`、`dialogue_agent.rs` 现成漫画分页渲染器、`drawing_anim.rs`、`novel_db.rs`）。

---

## 3. 开工基线与工作树逐项核对（2026-11-23）

### 3.1 实测初始基线
- 前端单测 `npm run test:unit`：23 文件 **168 passed / 0 failed**
- 前端构建 `npm run build`（`tsc -b && vite build`）：**0 error**
- 前端静态检查 `npm run lint`（`oxlint`）：**0 error / 69 warnings**
- Rust 全库单测 `cargo test -p yuncai-studio --lib`：**214 passed / 0 failed / 8 ignored**（含对话单测 57 项）
- Rust 全工作区检查 `cargo check --workspace`：**通过**

### 3.2 七个工作台真实入口、保存、导出与重开总台账

| 工作台 | 真实入口 | 主要任务 | 核心编辑对象 | 持久化位置 | 可编辑工程 | 导出产物 | 重开方式 | 验证范围（本轮） |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **AI 生图**（含设计工作室） | 首页/侧栏 `image`、全部作品、工坊配方、对话成果/引用/任务卡、其他页送图 | 文/图生图、局部遮罩重绘、叠字、视觉自检、设计画布精修 | 选中结果 ID（`job.id` / `asset`）、设计文档 `docId` + 图层 `layerId` | 任务账本 + `assets/` + `design.db`（`design_doc_autosave` 可恢复落锚） | 任务历史 + 设计工作室 `DesignDocument` | PNG / JPG / 叠字海报 / 画布导出图 | 侧栏/首页、作品列表、对话卡片（带 `assetPath`/`docId`/`layerId`/`projectId`） | 代码已实现；单测/构建/HTTP 落锚验证通过；真实窗口待验 |
| **AI 视频** | 首页/侧栏 `video`、全部作品、对话视频工程卡、生图/音乐/角色交接 | 分镜规划、单镜首帧/I2V 动态段绑定、配乐与字幕配置、FFmpeg 合成 | 当前工程 `VideoProjectRecord` + 镜头 `shotId`（动态段优先于静态帧） | `saios/video-projects.json`（兼容旧字段，新增 `musicPath/Title/TrackId/Volume`、`burnSubtitles`）+ `videos/` | `VideoProjectRecord`（工程切换原子隔离，未保存变更拦护） | H.264 MP4（含实轨 AAC 配乐）+ SRT | 工程下拉切换、全部作品、对话成果卡（带 `videoProjectId`/`shotId`） | 代码已实现；单测/构建/HTTP + 真 FFmpeg/ffprobe 像素与音轨验证通过；真实窗口待验 |
| **绘制动画** | 首页/侧栏 `drawing`、全部作品、生图/对话送图 | 参考图轮廓采样、参数（精细度/种子/时长）预览与重算、逐笔动画渲染 | `DrawingProject`（参数 + 笔画列表 + 历史版本） | `drawing-projects/`（索引损坏可自愈）+ `videos/` | `DrawingProject`（保存/加载/版本快照） | 偶数分辨率对齐 H.264 MP4 | 工程下拉切换、全部作品、对话成果卡（带 `drawingProjectId`/`sourceImage`） | 代码已实现；单测/Rust 偶数对齐/HTTP 保存加载验证通过；真实窗口待验 |
| **AI 音乐** | 首页/侧栏 `music`、全部作品、对话音频/小节卡 | AI 词曲草案 + 本地 WebAudio 步进音序器编辑、试听、WAV 导出、送视频配乐 | `MusicTrack` + 音符序列 / 4/4 小节 `barId` | `saios/music.json` + `music-exports/*.wav` | `MusicTrack` | 真实 PCM RIFF/WAVE（`.wav`） | 左侧曲目列表、全部作品、对话卡（带 `musicTrackId`/`barId`） | 代码已实现；音序器单测/Rust WAV 导出/HTTP + 视频实轨 mux 验证通过；真实窗口待验 |
| **AI 漫画** | 首页/侧栏 `comic`、全部作品、角色卡/小说/对话交接 | 非破坏性 AI 拆镜、单格编辑与排序、单格生图/选图、绑定角色锚点、分页拼版导出 | `ComicProject` + 分格 `panelId` + 持久 `boundCharacterId` | `saios/comics.json` + `comic-exports/*.png`（已放行 `/api/saios/asset` 与 `assetProtocol`） | `ComicProject` | 分页 PNG（每页 4 格）+ Markdown 脚本 | 左侧话目列表、全部作品、对话卡（带 `comicId`/`panelId`） | 代码已实现；单测/Rust PNG 导出/HTTP `/api/saios/asset` 验证通过；真实窗口待验 |
| **小说创作** | 首页/侧栏 `novel`、全部作品、角色卡导入、对话章节/修订卡 | 章节正文编辑、大纲/世界观/角色设定、7 节点工作流审校推演、版本快照与导出 | `NovelBook` + 章节 `chapterId` + 修订 `revisionId` | `saios/novels.json`（仅修改/新增章刷新 `updated_at`）+ 本地草稿缓存 | `NovelBook`（切书前保护草稿，无指定章自动回到最近修改章） | TXT / Markdown / DOCX 等导出 | 书架切换、全部作品、对话卡（带 `bookId`/`chapterId`/`revisionId`） | 代码已实现；单测/Rust 时间戳保护/HTTP 实测通过；真实窗口待验 |
| **角色卡** | 首页/侧栏 `character`、全部作品、对话角色卡 | 档案编写、立绘/角色三视图设定表生成与图库/上传绑定、音色试听、跨工作台分发 | `CharacterCard`（立绘 `avatarPath` + 三视图 `turnaroundPath`） | `saios/characters.json` + 防抖草稿（毫秒统一防覆写） | `CharacterCard`（含 JSON 导入导出） | 角色卡 JSON / 跨页交接数据包 | 角色列表/搜索筛选、全部作品、对话卡（带 `characterId`） | 代码已实现；单测/回读验证/HTTP 持久化验证通过；真实窗口待验 |

### 3.3 七个工作台 + 对话交接问题逐条核对表

| 编号 | 模块 | 核心问题 | 开工状态 | 本轮完成状态 |
| --- | --- | --- | --- | --- |
| 1.1 | AI 生图 | 四宫格无稳定 ID 选中态，放大/重绘/叠字/下载/进画布/绘制动画硬取第一张图 | 仍存在 | **已修且有证据（无界面）**：稳定 ID 选中、全动作与单卡动作绑定目标 ID、`lastBatchSnapshot` 参数核对、`image-workbench.test.ts` 5/5 |
| 1.2 | AI 生图 | 视觉自检失败直接静默触发自动重绘；缺少目标图/操作/成本确认与防重；`autoCritique` 漏依赖数组 | 仍存在 | **已修且有证据（无界面）**：拆清自检→采纳建议→显式确认再生成 + 防重守卫 + 折叠高级配置 |
| 1.3 | AI 生图 | 风格记忆写死 `saios-default` 且输入无防抖；遮罩画布锁死 768×432 错位且快滑断线；模型中心渠道无遮罩支持时未诚实提示；历史条只露 5 条 | 仍存在 | **已修且有证据（无界面）**：项目绑定 + 显式保存；遮罩按原图比例对齐 + 连续笔触 + 橡皮/撤销 + 通道诚实提示；历史检索展开 |
| 1.4 | AI 生图 | 设计工作室新工程首次保存前 autosave `UPDATE` 静默命中 0 行；ComfyUI 按钮发无效图且不回取 | 仍存在 | **已修且有证据（无界面）**：`design_db.rs` 新增可恢复落锚并补 Rust 单测 + HTTP 实测；ComfyUI 离线诚实禁态 |
| 2.1 | AI 视频 | 切换工程残留旧预览/素材/成片引用；缺少「新建空工程 / 使用示例 / 打开保存工程 / 接收素材」清晰边界与删工程入口；浏览片库污染当前工程成片 | 仍存在 | **已修且有证据（无界面）**：原子状态水合与 A→B 隔离、`setNavigationGuard` 切页拦护、独立片库预览、真实空工程、`video-director.test.ts` 8/8 + HTTP 实测 |
| 2.2 | AI 视频 | 外部 I2V 轮询判 `st.localPath` 但 `muse_video.rs` 返回 `path`（100% 永不完成）；切页丢任务或版本冲突乱绑；动态段不回填分镜参与合成 | 仍存在 | **已修且有证据（无界面）**：修 `extractMuseVideoPath`、持久化 `PendingI2vBinding` + 冲突横幅人工核对、工作台与对话 `render_video_project` 统一优先动态段 + FFmpeg 实帧蓝像素验证 |
| 2.3 | AI 视频 | `shots` 与 `selectedClips` 双轨打架静默忽略素材；缺导出前检查/缺素材定位/进度/取消/配乐持久化与试听/字幕开关；成片关联失败丢 MP4 | 仍存在 | **已修且有证据（无界面）**：收敛单一分镜主轨、导出前逐镜清单与部分导出显式勾选、`pendingRenderAssoc` 保留 MP4 重试关联、BGM 试听/音量/更换/移除持久化 + FFprobe AAC 音轨验证 |
| 3.1 | 绘制动画 | 选图/打开工程/调时长强制 `drawFrame(0)` 导致白屏；暂停后再播放强制清零；调参数无待重算提示 | 仍存在 | **已修且有证据（无界面）**：默认渲染完整帧、暂停/续播/重播、`appliedDetail`/`appliedSeed` 变更提示 + 高亮重算按钮 |
| 3.2 | 绘制动画 | `analyzePixels` 第三轮误把自身 RGB 差算色差导致下半图 ~89% 零细节；奇数图导出 MP4 在 FFmpeg `yuv420p` 必崩 | 仍存在 | **已修且有证据（无界面）**：修复邻域色差采样与全局打散、前后端偶数对齐（`drawing-engine.test.ts` 8/8 + Rust `align_even_edge` 测试） |
| 3.3 | 绘制动画 | 重复按钮、写死三栏、缺删工程/内联视频预览、纯浏览器选本地图报错、空画布与高频配置层次不清 | 仍存在 | **已修且有证据（无界面）**：空画布导入引导、折叠历史成片与高级参数、内联 `<video>` 预览、浏览器 `ObjectURL` 降级 |
| 4.1 | AI 漫画 | 118px 扁条画格无大图与分页阅读；假宣传图占位；底部硬盖白条气泡；无排序与选图 | 仍存在 | **已修且有证据（无界面）**：分页 3:2 + 条漫双视图、点击联动、灯箱放大、稳定 ID 排序/删除（`comic-workbench.test.ts` 2/2）与完整图库选图、移除假占位图 |
| 4.2 | AI 漫画 | AI 拆镜无确认清空整话；`boundCharId` 未持久化且不进拆镜；并发单格回填覆盖未保存编辑；仅导出 MD 未接后端分页 PNG | 仍存在 | **已修且有证据（无界面）**：非破坏拆镜确认弹窗、持久化 `boundCharacterId`、`patchComicPanelImage` 仅更新目标格、单次挂起恢复、`saios_comic_export_pages` 真 PNG 导出 + 资产协议放行 `comic-exports` |
| 5.1 | AI 音乐 | 缺真实边界说明；State updater 内副作用导致双倍重音且漏首音；假 25% 进度条；无法查看/编辑音符/段落/编曲；不播 `audioPath`；送视频失效 | 仍存在 | **已修且有证据（无界面）**：诚实标注本地合成器边界、StrictMode 安全首拍播放 + 可拖动进度、可视化小节音序器（`music-sequencer.test.ts` 3/3）、真 WAV 导出与 `<audio>` 播放及视频配乐闭环实测通过 |
| 6.1 | 小说创作 | `novel_save` 无条件把全书所有章节 `updated_at` 写成 `now`（毁掉最近位置与同步合并） | 仍存在 | **已修且有证据（无界面）**：仅改动/新增章节刷新 `updated_at`（Rust 单测 + HTTP 实测验证） |
| 6.2 | 小说创作 | 顶栏 19+ 控件与 4 套模式过载；工程黑话裸露；节点工作流 4/7 节点丢弃 LLM 输出；新建章漏更 React Query 缓存；多卷拖拽索引错位；协作态阻塞采纳提案；切书吞未保存态 | 仍存在 | **已修且有证据（无界面）**：收束顶栏与「工具与导出」菜单、清理工程黑话、工作流全节点产出展示并向下游透传、修缓存/按稳定 ID 跨卷拖拽/协作写回/切书保护/最近章恢复、补角色卡导入（`novel-core.test.ts` 13/13） |
| 7.1 | 角色卡 | `savedAt` 毫秒比 `updatedAt` 秒导致旧草稿永久覆盖后台更新；保存失败被吞导致误报「已绑定」；切到角色 B 后 A 的任务强行把用户拉回 A | 仍存在 | **已修且有证据（无界面）**：统一毫秒对比 + `handleSave` 返回结果与回读校验 + `failedBindings` 留图重试 + 跨角色后台绑定不抢选（`character-workbench.test.ts` 4/4） |
| 7.2 | 角色卡 | 切角色残留旧音频；三视图无挂起回填且文案夸大；仅显示前 6 张历史图；送漫画覆盖 `storyIdea`；TTS 缺省错跳 `"models"`；缺搜索导入导出 | 仍存在 | **已修且有证据（无界面）**：切换清音频 + MIME 后缀、诚实标注「角色三视图设定表」、大图灯箱 + 完整图库与本地上传、搜索/标签筛选 + JSON 导入导出、修正 `"model-router"`、全交接透传 `projectId` |
| 8.1 | 对话中枢交接 | 右栏「前往任务中心」发 `"task-center"` 误跳首页；多页重复发导航事件；部分交接目标缺上下文读取或缺失目标时静默退回 | 仍存在 | **已修且有证据（无界面）**：修正 `"tasks"` 与 `"model-router"` 路由、统一单次 `navigateWithContext`、全 7 工作台补齐深链定位与目标不存在可恢复提示、`dialogue-agent.test.ts` 8/8、补齐 `prefers-reduced-motion` |

---

## 4. 批次交付状态与无界面验证结果（2026-11-23）

### 4.1 按模块交付清单

| 模块 | 代码已实现 | 无界面验证通过 | 真实窗口已验 | 本轮关键改造与回归文件 |
| --- | --- | --- | --- | --- |
| AI 生图 + 设计工作室 | 是 | 是 | 待用户授权「可以控制电脑」后集中验收 | `SaiosImagePage.tsx`、`image-workbench.ts`、`image-workbench.test.ts`、`canvas-mask-editor.component.tsx`、`ImageStudioPage.tsx`、`design_db.rs` |
| AI 视频 | 是 | 是 | 待集中验收 | `SaiosVideoPage.tsx`、`video-director.ts`、`video-director.test.ts`、`saios_store.rs`（BGM/字幕字段）、`work-adapters.ts`、`dialogue_agent.rs`（`render_video_project` 动态段+配乐+字幕） |
| 绘制动画 | 是 | 是 | 待集中验收 | `SaiosDrawingPage.tsx`、`drawing-engine.ts`、`drawing-engine.test.ts`、`drawing_anim.rs`（`align_even_edge` 偶数对齐） |
| AI 漫画 | 是 | 是 | 待集中验收 | `SaiosComicPage.tsx`、`comic-workbench.ts`、`comic-workbench.test.ts`、`saios_store.rs`（`bound_character_id`）、`dialogue_agent.rs`（`export_comic_pages_direct`）、`lib.rs`、`http_bridge.rs`（放行 `comic-exports`） |
| AI 音乐 | 是 | 是 | 待集中验收 | `SaiosMusicPage.tsx`、`music-sequencer.ts`、`music-sequencer.test.ts`、`dialogue_agent.rs`（`export_music_wav_direct`）、`lib.rs`、`http_bridge.rs` |
| 小说创作 | 是 | 是 | 待集中验收 | `SaiosNovelPage.tsx`、`novel-types.ts`、`novel-core.test.ts`、`NovelTiptapEditor.tsx`、`NovelWorkflowEditor.tsx`、`NovelCanonView.tsx`、`NovelCollabPanel.tsx`、`NovelOutlinePlannerView.tsx`、`saios_store.rs`（`novel_save` 保留未改动章时间戳） |
| 角色卡 | 是 | 是 | 待集中验收 | `SaiosCharacterPage.tsx`、`character-workbench.ts`、`character-workbench.test.ts`、`saios-api.ts`（`character-turnaround` 挂起回填与类型隔离） |
| 对话中枢交接与共用底座 | 是 | 是 | 待集中验收 | `SaiosDialoguePage.tsx`、`DialogueMessageCards.tsx`、`dialogue-agent.test.ts`、`SaiosOrchestratorPage.tsx`、`SaiosKnowledgeGraphPage.tsx`、`saios.css` |

### 4.2 本轮最终无界面验证记录

- **前端单元测试**（`pnpm --dir apps/studio test:unit`）：**27 文件 / 191 passed / 0 failed**（较上轮基线 168 项净增 23 项）
- **TypeScript + Vite 生产构建**（`pnpm --dir apps/studio build`）：**通过，0 error**（2962 modules）
- **Oxlint 静态检查**（`pnpm --dir apps/studio lint`）：**0 error**（76 warnings，均为存量提醒）
- **仓库无界面回归脚本**（`node apps/studio/scripts/regression.mjs --node-only`）：**328 passed / 0 failed / 0 skipped**
- **Rust 全库单元测试**（`cargo test -p yuncai-studio --lib`）：**218 passed / 0 failed / 8 ignored**
  - `dialogue_agent::tests`：**58 passed / 0 failed**
  - `executor_lease`：**2 passed / 0 failed**
  - `http_bridge` + `bridge_video` HTTP 防护：**5 passed / 0 failed**（`bridge_video` 4 项全通过）
  - 新增：`design_db` 未落盘 autosave、`drawing_anim` 偶数对齐、`saios_store` 章节时间戳保护、`dialogue_agent` 漫画分页 PNG / 音乐 WAV 直接导出测试
- **全 Rust 工作区锁定编译检查 & 服务构建**（`cargo build -p yuncai-studio --bin saios_server` + `cargo check --workspace --locked`）：**通过**
- **隔离数据目录无界面 HTTP + 真 FFmpeg/ffprobe 端到端实测**（`saios_server` + 独立临时 `YZ_DATA_DIR` + 随机回环端口 + `YZ_FORCE_MOCK=1`，全部 8/8 通过）：
  - `[0/8]` 无令牌 RPC 拒绝（HTTP 401）
  - `[1/8]` 设计工作室未落盘 `design_doc_autosave` 落锚恢复
  - `[2/8]` AI 音乐保存 → `saios_music_export_wav` → `/api/saios/asset` HTTP 200（RIFF/WAVE）
  - `[3/8]` AI 视频工程 A→B 零残留隔离 + 镜头 3 蓝色动态视频优先覆盖红色静态帧（采样中心像素 `{"r":0,"g":0,"b":253}`）+ 音乐 WAV 混音进 MP4（`ffprobe` 验出 H.264 视频轨 + `aac` 音轨，时长 `4.00s`）+ 移除配乐与成片绑定持久化
  - `[4/8]` 绘制动画工程保存与重开
  - `[5/8]` AI 漫画绑定角色 + `saios_comic_export_pages` 真 PNG 导出 + `/api/saios/asset` HTTP 200 读取
  - `[6/8]` 小说单章改写仅推进修改章 `updatedAt`，未改动章保持原值
  - `[7/8]` 角色卡立绘与三视图路径保存回读
  - `[8/8]` 对话中枢会话列表与上下文总览

### 4.3 兼容旧数据与边界声明

1. **旧数据与路由兼容**：
   - `VideoProjectRecord` 新增 `music_path`/`music_title`/`music_track_id`/`music_volume`/`burn_subtitles` 全部使用 `#[serde(default)]`，旧版 JSON 工程零迁移无损读取；
   - `ComicProject` 新增 `bound_character_id` 使用 `#[serde(default)]`，旧漫画工程正常读取；
   - 保留既有项目、作品 ID、历史数据、旧路由深链（`regression.mjs` 328 项全通过）、任务账本、执行者租约（`executor_lease`）、HTTP 令牌与资产白名单边界及 PPT 保护逻辑。
2. **未执行范围（诚实边界）**：
   - **未执行真实窗口 / 键鼠 / 浏览器自动化**：遵循 `AGENTS.md`，等待用户明确说明「可以控制电脑」后按下方清单集中验证真实桌面窗口与安装版；
   - **未触发外部真实付费 AI / 媒体接口**：外部商业生图、I2V、TTS、大模型回复质量需配置真实密钥并在授权后实测；
   - **能力边界透明**：AI 音乐当前为「AI 词曲草案 + 本地 WebAudio/Rust WAV 音符合成器」，不伪装成人声/商业音频模型；设计工作室 ComfyUI 与离线媒体桥在未就绪时如实提示。

### 4.4 真实窗口集中验收待验清单（待用户说「可以控制电脑」后执行）

1. **AI 生图**：一次生成 2 张图 → 选中第 2 张 → 校验轮询/刷新不跳选、放大/重绘/叠字/下载/进画布/绘制动画全指向第 2 张；遮罩画布按原图比例对齐且支持撤销；质检失败仅展示建议，经弹窗确认后才提交额外重绘且防重；设计工作室新工程首次修改即有可恢复 autosave。
2. **AI 视频**：工程 A 切工程 B 零残留；新建空工程 / 应用示例 / 删除工程；单分镜主轨选图、调序、I2V 回填动态段参与合成；导出进度条、取消、配乐音量与字幕开关。
3. **绘制动画**：选图/开工程/调时长首屏展示完整成图（非白屏）；暂停/续播/重播；奇数分辨率原图导出 MP4 成功并可页内播放。
4. **AI 漫画**：分页 3:2 画布 + 条漫切换 + 点击分格同步右栏 + 灯箱放大；绑定角色锚点保存重开不丢；AI 拆镜触发追加/覆盖确认；分页 PNG 导出并通过 `/api/saios/asset` 真实渲染。
5. **AI 音乐**：步进音序器点击试听、半音编辑、增减小节；播放首拍对齐无重音且进度条可拖动；导出 WAV 并内嵌 `<audio>` 播放；「送往视频配乐」带真实 `audioPath` 进视频页。
6. **小说创作**：精简顶栏与「工具与导出」菜单；只改第 1 章保存后第 2 章 `updatedAt` 保持不变；多卷拖拽按稳定 ID 跨卷准确落位；工作流审校/推演节点产出在右侧可见且传给下游；从角色卡工坊导入角色进小说设定。
7. **角色卡**：刷新后旧本地草稿不覆盖较新的服务端档案；切角色立即清空旧试听音频；立绘/三视图大图无裁切、支持从完整图库与本地上传绑定；送入小说/漫画（保留原创意）/视频/生图单次跳转准确。
8. **对话中枢交接**：右栏「前往任务中心」直达 `tasks`；对话引用/产物/任务卡打开 7 个工作台全部命中正确项目、作品与子对象（章/修订稿/镜头/分格/图层/小节），刷新与重启可恢复。
