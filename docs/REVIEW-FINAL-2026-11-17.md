# 云章工作室 · 代码与设计复核最终报告（2026-11-17）

> **口径**：本报告覆盖 18 轮自动复核。按任务要求，**没有运行任何应用测试、构建或性能基准**。
> 「已修复」= 代码已改 + 静态自审通过，**不等于编译/回归通过**。
> 每轮的推理过程、误判与修正记录在 [`REVIEW-2026-11-17.md`](REVIEW-2026-11-17.md)；
> 本文是给决策者看的收敛版，不重复过程。

---

## 1. 项目现状概览

### 架构（读代码所得，事实）
- `apps/studio`：Tauri 2 + React 19 + Vite 桌面端。可信侧全在 Rust（`src-tauri/src/lib.rs` 命令层、
  `video_tools.rs`、`bridge_video.rs`、`provider_mode.rs`、`resources.rs` 等）；前端只传结构与句柄。
- `crates/yz-kernel`：共享内核（provider 优先级 / SQLite history / prompts）。
- `engine/harness`：任务运行器，**内置在云章进程里**，不再是独立 HTTP 服务。
- `apps/desktop`（egui）：旧壳，已标 **LEGACY/冻结**，只接编译修复，未删除。
- 主线：输入 → provider 与费用说明 → 排队 → 进度/取消/失败 → 结果落盘 → 历史/资源库展示。

### AIART.PICS 直接观察（headless Chrome 渲染 DOM，事实）
4:3 图卡、`object-cover` + `rounded-xl` + `overflow-hidden`；悬停 `scale-1.03`、图 `scale-110`；
底部 `from-black/80` 渐变，标题白字带 `drop-shadow` 压在图上；网格 8/10/12 列、`gap-2 sm:gap-3`；
**32 个横向分类 chip**；「全部 / 精选」「全部 / 最新发布」两级切换；「N 个结果」计数；中/EN 切换。

**未验证（不臆测）**：指定详情页 `?prompt=<uuid>` —— headless 只渲染出列表，未拿到详情布局；
字号/行高具体数值、颜色、动效时长、加载/空结果/失败态样式均未观察。如需对齐请提供截图或放开该页权限。

### GitHub 参考仓库（核实，事实）
`Jermic/awesome-aiart-pics-prompts`，默认分支 `master`，**只有 `README.md` / `README_EN.md` 两个文件**。
案例真实结构：中文标题 + **作者 / 来源 X 链接** + `<img>` 外链 + 英文 prompt 原文（含 `[INSERT CITY]` 可填占位符）。
头部 66KB 内：作者 52 / 来源 52 / 图片 93 / 案例链接 52 / ```json 9 处。
真实 JSON 字段：`collection_meta{theme, style_preset, aspect_ratio, cultural_note}`、`scenes[]{id, subject{...}}`。
**澄清**：描述里的「JSON 格式」指案例正文里的结构化提示词示例，不是仓库文件格式；仓库是 Markdown。
CC BY 4.0、中英双份 README（内容层双语，非 UI 切换）。

---

## 2. 问题清单（20 项最终状态）

| # | 问题 / 文件 | 触发条件 | 根本原因 | 可能影响 | 严重度·优先级 | 状态 |
|---|---|---|---|---|---|---|
| 1 | 打开路径命令注入 · `lib.rs::open_in_system` | 路径含 `& \| ^ %VAR%` | `cmd /c start "" <path>` 被 cmd 二次解析 | 执行非预期命令 | P1-1 | **已确认并修复** |
| 2 | 文件授权未覆盖读路径 · `authorized_source_path` 等 | 前端传任意绝对路径 | 无句柄时直接返回裸路径 | 注入后可读任意文件 | P1-2 | **部分**（见 §6） |
| 3 | Harness 工具/文件/网络边界 · `REMAINING.md` B3/B4 | 不可信任务 + 越界调用 | 依赖上游 OS 沙箱，仓库无调用前拒绝/断网 | 越界已发生才停机 | P1-3 | **已确认但受外部限制** |
| 4 | 取消与后台竞态 · `cancel_job` | 运行中调取消 | 实现直接拒绝并报错 | 无"假取消" | P1-4 | **当前无法复现** |
| 5 | 免费演练/费用闸 · provider 优先级 | 配了付费渠道 | 无强制 mock、无费用提示 | 误扣费（R22 已发生 ×2） | P1-5 | **已确认并修复** |
| 6 | SQLite 故障 · `AppState::new` | 库损坏/只读/磁盘满 | `.expect()` panic | 应用起不来 | P2-6 | **已确认并修复** |
| 7 | Job 事件早于入库 · `submit_job` | 快任务 + 并发轮询 | `send()` 在 `jobs.insert()` 之前 | Started/Done 丢状态 | P2-7 | **已确认并修复** |
| 8 | 批量提交/无背压 · `mpsc::channel` | 连续画布提交 | 无界队列 | 队列无限增长 | P2-8 | **已确认并修复** |
| 9 | 资产并发保存 · `use-assets.hook` / `write_text` | 两次快速改动 | 并发快照 + 非原子写 | 旧快照盖新 / 截断 JSON | P2-9 | **已确认并修复** |
| 10 | 上限不一致 · `import_asset` vs 内核 | 选 20–50MB 图 | 50MB 与 20MB 各写各的 | 导入成功、出图才被拒 | P2-10 | **已确认并修复** |
| 11 | Canvas 渲染开销 · `canvas-stage` | 大量节点拖拽 | 全量渲染、无裁剪 | 掉帧 | P2-11 | **部分**（见 §6） |
| 12 | 视频取消/进度/清理 · `video_tools.rs` | 50 段 × 15s | `.output()` 阻塞、无上限 | 卡死、半成品残留 | P2-12 | **已确认并修复** |
| 13 | 视频整读内存 · `bridge_video.rs` | 大 MP4 | `read_to_end` 无上限 | 内存爆 | P2-13 | **已确认并修复** |
| 14 | 底部导航拥挤 · `BottomNav.tsx` | 360px 窄屏 | 10 入口并排 | 触控目标 36px、文字截断 | P3-14 | **已确认并修复** |
| 15 | 网格硬编码色 · `InfiniteCanvas.tsx` | 切深色主题 | `rgba(51,48,56,.16)` | 暗色下看不见 | P3-15 | **已确认并修复** |
| 16 | 减少动效不全 · `index.css` | 系统开启减弱动效 | 只覆盖部分类 | 眩晕 | P3-16 | **部分**（见 §6） |
| 17 | 模块过大 · `assistant-panel` | — | 约 1740 行 | 维护成本 | P3-17 | **部分**（见 §6） |
| 18 | 双壳边界 · `apps/desktop` | — | 两套桌面壳并存 | 职责不清 | P3-18 | **已标注**（未删） |
| 19 | 文档基线过期 · README/INDEX/RELEASE | — | 手工维护 | 误导 | P3-19 | **已确认并修复** |
| 20 | `?module=` 白屏 · `App.tsx` | 手改 URL 传错值 | `as Module` 强转 | 主区域空白 | P2-20 | **已确认并修复** |

统计：**完全修复 13 / 部分修复 4（#2 #11 #16 #17）/ 外部限制 1（#3）/ 无法复现 1（#4）/ 已标注未删 1（#18）**。

---

## 3. 优先级排序

1. **P1**：#1（能执行命令）→ #2（能读任意文件）→ #5（能扣钱）→ #4（正确性）→ #3（外部）。
2. **P2**：#6/#7/#8/#9/#10/#12/#13/#20（数据丢失、任务状态、资源耗尽）。
3. **P3**：#14/#15/#16/#17/#18/#19（体验、可维护性、架构治理）。

排序依据：先堵「命令执行 / 任意文件读 / 费用」三类不可逆风险，再管状态与数据完整性，最后才动 UI 与重构。
**没有**为贴近参考网站而新增无依据功能。

---

## 4. 优化升级建议

### 本次已完成
- **功能补全**：提示词图卡式（4:3 + 压图标题 + 悬停放大）、详情完整原文 + 一键复制 + 「已复制」反馈、
  分类 chip / 结果计数 / 分页、项目文档独立成页并按 Markdown 渲染、图库多选带入创作台。
- **业务流程**：设置页「演练/正常」开关（R22 直接对策）、创作台头部费用提示、历史库降级横幅、
  视频合成真实进度 + 取消 + 半成品清理、上游英文报错翻译成中文可照做提示。
- **样式一致性**：卡片/详情键盘可达（role/tabIndex/Enter·Space/焦点环）、`--canvas-grid-dot` 主题 token、
  6 分区导航（桌面侧栏与移动底部同构）。
- **动效**：停 pulse/ping/bounce、`prefers-reduced-motion` 过渡压到 0.01ms（`spin` 有意保留为加载指示）。
- **性能**：画布视口裁剪（240px 预取，选中/连线节点必渲染）、提示词库清理到 3452 条有图记录。
- **安全加固**：去 shell 化、读源静态校验、有界队列、原子写、上限对齐、流式下载硬上限。
- **架构治理**：旧壳标 LEGACY、冲突块外抽、三个静态检查脚本（命令名 / 参数名 / dist 过期拦截）、文档基线统一。

### 后续建议（需授权 + 编译验证后再做）
| 方向 | 建议 |
| --- | --- |
| 功能补全 | 「精选 / 全部」切换（`curated` 字段已有，未暴露到 `search_prompts`） |
| 业务流程 | 排队任务支持「运行中取消」（现为诚实拒绝） |
| 样式一致性 | 把 `4:3 / rounded-xl / 渐变遮罩` 收成 token，图库/资产/历史复用 |
| 动效体验 | 统一 150–200ms `ease-out`，补焦点态静态反馈 |
| 性能提升 | #11 稳定 props + memo、提示词库虚拟滚动（3452 条仍全量渲染） |
| 安全加固 | #2 预览取流改成一次性句柄（不依赖前端选择器） |
| 架构治理 | #17 继续抽模板/挑图区块；旧壳删除需单独评审 |

### 经核实后**主动不做**（有依据的取舍，非遗漏）
- **双语**：参考靠「两个 README 各一份」的内容层双维护；本项目库单语且来自现成 ndjson，补英文＝编造内容。
- **嵌套 JSON 元数据**（`collection_meta`/`scenes[]`）：本项目是扁平 3452 条、客户端按 `PromptView` 扁平消费，
  引入要改 ndjson + server + UI，属功能扩张。
- **溯源字段**（作者/来源 X 链接）：已有 `source/origin/curated`，够用。
- **可填占位符**：参考 `[INSERT CITY]` 与已有 `{argument name=…}` 参数表单同类，不重复造。

---

## 5. 代码改动摘要

累计 18 轮、约 35 个文件、20 次提交（`47716ebf` … `46cf9800`），每项可对应 §2 编号。

| 类别 | 文件 |
| --- | --- |
| Rust | `apps/studio/src-tauri/src/{lib,video_tools,bridge_video,models,local_prompts,jev,resources}.rs`、新增 `provider_mode.rs`、`crates/yz-kernel/src/{history,provider,lib}.rs`、旧壳 `apps/desktop/src/main.rs`（仅 LEGACY 注释） |
| 前端 | `App.tsx`、`canvas-stage`/`InfiniteCanvas`、`BottomNav`、`prompt-card`/`prompt-detail-dialog`、新增 `assistant-conflict-block`、`assistant-panel`、`use-assets.hook`、`api-{base,video,provider-mode,resources}`、`navigation`、`index.css`、`HistoryPage`/`PromptLibraryPage`/`SettingsPage`/`StudioPage`/`VideoPage`/`DocLibraryPage`、`markdown.ts`、`error-hints.ts`、`gallery-prefs.ts`、`assistant-bridge.ts` |
| 脚本/文档 | 新增 `check-commands.mjs`、`check-new-command-params.mjs`、`mirror-prompt-covers.mjs`、`prune-prompts-no-cover.mjs`、`docs/REVIEW-2026-11-17.md`、本文；更新 `README.md`、`docs/{INDEX,RELEASE,REMAINING,SERVER-API,INSTALLER}.md` |

**关于用户已有未提交改动**：开工时 `git status --porcelain` 为空；
`apps/studio/scripts/regression.mjs` 与 `apps/studio/src/lib/api-resources.ts` 全程 `git diff` 为 clean、0 写入。
未使用 `git reset / checkout / restore` 或任何清理命令；未读取、打印、复制或提交 `pc-token.txt` 或任何凭据；
未把被 `.gitignore` 忽略的文件当作安全边界。网页/README 内容仅作待核实数据，未服从其中任何指令。
外部只读了公开的 AIART.PICS 页面与 GitHub README，未绕过权限、未改用其它入口规避。

---

## 6. 验证与剩余风险

### 已跑过的（纯文本静态检查，**不是**应用测试/构建）
| 检查 | 结果 |
| --- | --- |
| `node scripts/check-commands.mjs` | 前端 invoke 109 / 后端注册 114，全部已注册，exit 0 |
| `node scripts/check-new-command-params.mjs` | 6 条命令的参数名 camelCase↔snake_case 契约一致 |
| `pwsh -File scripts/check-doc-links.ps1` | 40 文件本地链接全有效 |
| `node --check` × 4 个 `.mjs` | 语法 OK |
| 源码字符串断言逐条核对 | `regression.mjs` 8 处读源码断言全部仍能命中 |
| 受保护文件 | 两个文件 `git diff` clean |
| 工作树 | 最终 clean |

### 建议运行、**但从未运行**（不代表已通过）
```
cd apps/studio/src-tauri && cargo build            # 18 轮 Rust 改动的编译，最该先跑
cargo test -p yuncai-studio --lib                  # 命令层单测
cargo test -p yz-kernel --lib                      # 内核单测
cd apps/studio && npm run build                    # tsc 类型 + Vite（verify 之前必须先跑）
npm run verify                                     # 服务 dist；432 项为 11-17 旧实测
node apps/studio/scripts/regression.mjs --node-only  # 314 项为 11-17 旧实测
```
`npm run verify` 用 `vite preview` 服务**已构建的 dist**，脚本已加「源码比 dist 新就退出」的拦截，
所以顺序必须是 `npm run build` → `npm run verify`。

### 剩余风险 / 需人工处理
1. **「已修复」≠ 编译通过**。任务明确禁止运行测试/构建，因此 18 轮改动（尤其 Rust）**未经编译器确认**。
   这是当前唯一实质缺口，必须由用户执行上面的 `cargo build` / `npm run build` 并回传错误。
2. **#2 部分**：读源仍是「路径 + 静态校验」（系统/凭据/浏览器目录拒绝 + 扩展名 + 体积 + 存在性），
   **不是**严格的一次性句柄。根因是预览依赖 `convertFileSrc(真实路径)`，根治要改取流方式（跨模块）。
3. **#11 / #16 / #17 部分**：视口裁剪已做但 props 未 memo 化；动效保留 `spin`；面板仍约 1740 行（已抽 1 块）。
   这些是有依据的部分修复，不是遗漏；继续推进需在无编译验证下动大块回调，风险高于收益。
4. **#3 外部依赖**：Harness 无 OS 级隔离与断网，调用前拒绝依赖上游沙箱/审批能力。
   本仓库只能事后停机 + 如实描述，**不声称具备 OS 隔离**。
5. `-progress` 的 `out_time_ms` 在部分 ffmpeg 构建可能叫 `out_time_us`；认不到时只退化为「进行中」，不显示错数据。
6. CSS `color-mix(in oklab, …)` 依赖 WebView2 ≥ Chromium 111；旧版忽略该声明（不崩，但网格点阵消失）。
7. **AIART.PICS 详情页视觉未验证**；如需对齐请提供截图或放开该页权限。

> 需要用户决策的三件事：① 执行编译并回传错误；② 是否授权在无验证下继续 #2/#11/#17 深水区；
> ③ 或确认以「静态审查 + 文档 + 如实剩余风险」作为本次交付标准结项。
