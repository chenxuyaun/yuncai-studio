# 云章无限画布 v1 落地方案

> 依据 `docs/CANVAS-REFERENCE.md` 对 infinite-canvas / Toonflow-app 的只读调研编写。
> 目标：在已搭好的 harness 本地 AGI 框架上，做一个**真正可用的无限画布**，而不是把参考项目整包搬过来。

## 0. 名词与范围

| 名词 | 参考项目 | 云章 v1 |
| --- | --- | --- |
| 画廊 / 资产 | infinite-canvas 叫「我的资产」(asset store)，Toonflow 无 Gallery | **不做独立资产库**，复用云章已有 SQLite 历史（`list_history`），画布内做「从历史加图」抽屉 |
| 技能 | infinite-canvas 是 Agent/Codex Skill；Toonflow 是 UMD 节点插件 | **不做运行时**，v1 明确排除 |
| 提示词卡片 | 两项目都没有独立节点（infinite-canvas 是 Text + `metadata.prompt`，Toonflow 是节点 bottom 插槽） | **做**，作为独立节点，并实现「挂到图片节点、随图片移动」 |
| 局部改图/抠图/拆图层 | DSH imagegen 插件有 | **v1 不做**，留 v2 |

## 1. 数据模型（世界坐标）

借鉴 infinite-canvas `types/canvas.ts` 的**扁平**模型 + Toonflow `canvasFiles.ts` 的**标记字段**：
不引入 react-flow / vue-flow，自己写一层 `transform: translate(x,y) scale(k)`，坐标全部是世界坐标。

```ts
// apps/studio/src/lib/canvasTypes.ts
export type Viewport = { x: number; y: number; k: number };

export type NodeKind = "image" | "text" | "prompt" | "board";

export type CanvasNode = {
  id: string;
  kind: NodeKind;
  title: string;
  x: number; y: number;          // 世界坐标（左上角）
  width: number; height: number;
  content?: string;              // image: asset 绝对路径；text/prompt: 正文
  prompt?: string;               // image 节点的提示词
  attachedTo?: string;           // prompt 卡片挂到哪个 image 节点（相对跟随）
  offsetX?: number; offsetY?: number; // 相对被挂节点的偏移
  labels?: string[];             // 与 harness 衔接：bench:/task: 标签
  model?: string;                // 节点记录模型（沿用 harness run_config 语义）
};

export type CanvasEdge = { id: string; from: string; to: string };

export type CanvasBoard = {
  yuncaiCanvas: true;            // 借鉴 Toonflow 的 toonflowCanvas 标记
  version: 1;
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  viewport: Viewport;
};
```

要点（来自调研）：
- **单一 transform**，浮层（工具条/菜单）用 `viewport.x + worldX*k` 反算屏幕坐标，不套在缩放容器里；
  需要恒定屏幕尺寸的浮层单独 `scale(1/k)`。
- `screenToWorld` 单点收敛，所有鼠标位移 / 命中容差除以 `k`。
- 连线只有 `{id, from, to}`（infinite-canvas 做法），贝塞尔用透明宽命中层 + 细可见层。
- `attachedTo` 的 prompt 卡片在被挂节点移动时一起走（DSH 插件那个语义）。

## 2. v1 交互清单

必须做（可验证）：
1. 平移（空格/中键/空白拖拽）、滚轮缩放（**保持鼠标下世界点不动**）
2. 拖拽节点（位移除以 `k`）、选中、Delete 删除、多选（Shift 框选，框存世界坐标）
3. 从历史加图（左侧抽屉，`list_history` → `assetUrl(assetPath)`）
4. 新建文本节点 / 提示词卡片；提示词卡片可挂到图片节点
5. 连线：从节点右侧 handle 拖到另一节点；点击连线选中、Delete 删除
6. 本地持久化：`<dataDir>/boards/*.json`，防抖 400ms；多画布列表、新建/切换/重命名
7. 导出：画布 JSON（人可读）+ 导出为 harness 任务草稿

v1 不做：抠图、拆图层、技能运行时、视频/音频节点、云同步、插件热加载。

## 3. 文件清单（尽量少改现有页面）

**新增**
| 文件 | 职责 |
| --- | --- |
| `apps/studio/src/lib/canvasTypes.ts` | 类型 + 默认节点尺寸 + `createEmptyBoard()` |
| `apps/studio/src/lib/canvasStore.ts` | 文档读写（Tauri `read_text`/`write_text`）、防抖保存、多画布列表 |
| `apps/studio/src/components/canvas/InfiniteCanvas.tsx` | 纯视图层：transform、网格背景、wheel/pan、screenToWorld |
| `apps/studio/src/components/canvas/CanvasNodeView.tsx` | 单个节点渲染（图片/文本/提示词）、选中态、handle |
| `apps/studio/src/components/canvas/CanvasEdges.tsx` | SVG 连线（双 path 命中层） |
| `apps/studio/src/components/canvas/CanvasToolbar.tsx` | 顶部/底部工具条：加节点、缩放适应、导出 |
| `apps/studio/src/components/canvas/HistoryDrawer.tsx` | 左侧「从历史加图」抽屉 |
| `apps/studio/src/pages/CanvasPage.tsx` | 编排层：状态、交互、持久化、与 App 集成 |

**修改（小）**
| 文件 | 改动 |
| --- | --- |
| `apps/studio/src/lib/mock.ts` | `Module` 加 `"canvas"` |
| `apps/studio/src/components/Sidebar.tsx` / `BottomNav.tsx` | 各加一项「画布」 |
| `apps/studio/src/App.tsx` | 加 `module === "canvas"` 分支 + placeholder |
| `apps/studio/src/lib/api.ts` | 加 `readText(path)` |
| `apps/studio/src-tauri/src/lib.rs` | 加 `read_text` 命令并注册 |

**不改**：GeneratePage / EditPage / HistoryPage / HarnessPage（保持现有功能不动）。

## 4. 与 harness 的衔接（用户要求的「在本地 AGI 框架下」）

调研确认 harness 引擎已有：
- `POST /api/start`：`{goal, workspace, max_rounds, labels[]}`，labels 落 `state.json`
- `GET /api/trace?label=&format=jsonl`：按 label 导出轨迹
- `GET /api/runs?label=`：按 label 筛
- `state.rs::parse_acceptance` 解析任务 md 里的 `yaml acceptance`

具体衔接（v1 做 3 个可验证的点）：
1. **节点挂 label**：图片/文本节点可写 `labels`（如 `bench:canvas-v1`、`task:poster`），
   与 harness 账本同一套命名空间，不另造概念。
2. **导出为 harness 任务草稿**：画布工具栏「导出任务」把选中节点拼成一个 `.md`，
   含 `yaml acceptance` 块（artifact 检查文件存在/字节数），可直接 `POST /api/start` 下单；
   这样画布节点就是「AGI 候选的工作区」，验收由 harness 亲自跑，不靠画布 UI 自述。
3. **轨迹回写**：`scripts/export-trace.ps1` 已能导出 JSONL；画布可导入一条 trace，
   把每轮 `rounds[].evidence` 落成文本节点，形成「任务 → 轨迹 → 证据」的可视化链。
   （v1 先做导出，导入放 v2，避免一次摊太大。）

## 5. 从两个参考项目各借鉴什么

**infinite-canvas（主要借鉴）**
- `infinite-canvas.tsx`：wheel 缩放锚点公式、单一 transform 容器、CSS 网格取模无限延展、
  `setPointerCapture` + window 级 pointermove
- `project.tsx`：`screenToCanvas` 单点收敛、框选存世界坐标、拖拽位移除以 `k`、
  拖放多文件 40px 错位落点
- `types/canvas.ts`：扁平节点模型、开放字符串类型
- `canvas-connections.tsx`：透明宽 16px 命中层 + 自适应曲率贝塞尔
- `use-canvas-store.ts`：400ms 防抖写盘 + 引用相等跳过、viewport 另用 500ms 防抖
- `canvas-node-hover-toolbar.tsx`：浮层用视口公式反算屏幕坐标、`stopPropagation` 防拖拽
- **不借鉴**：antd、zustand、localforage、插件热加载、3476 行编排层（对 Tauri 单机应用过重）

**Toonflow-app（选择性借鉴）**
- `canvasFiles.ts`：`{toonflowCanvas:true, nodes, edges, viewport}` 标记字段 + 首字段嗅探
- `index.vue`：保存串行化 `saving = saving.then(...)` 防慢写覆盖
- `nodeScaffold/nodeSkeleton.vue`：浮动插槽（top/bottom）在选中时显示、`.nodrag .nopan` 隔离表单
- `connection.ts`：`isTypeCompatible` / `validateConnection`（v1 简化为「同节点不可连、不重复」）
- `canvasFiles.ts` 结构校验：edges 两端必须指向存在的节点、viewport 有限数
- **不借鉴**：Vue Flow、UMD 插件体系、bun monorepo、`window.toonflowNodes` 动态注册
- **关键提醒**：Toonflow **没有 DAG 调度执行**，是「图编辑 + 响应式引用 + 人工触发」。
  云章画布要真「执行」，靠的是已有的 harness `/api/start`，不是照抄它的连线模型。

## 6. 里程碑与验收门

| 阶段 | 内容 | 验收门 |
| --- | --- | --- |
| M1 骨架 | 类型 + store + `read_text` + 导航接入 + 空画布 | `npm run build` 通过；侧栏出现「画布」，能新建/持久化一个空 board |
| M2 交互 | 平移缩放、拖拽节点、选中/删除/框选 | 缩放后拖拽不错位；刷新页面节点位置恢复 |
| M3 内容 | 从历史加图、文本/提示词节点、挂随、连线 | 历史图能放上画布；提示词卡片随图片移动；连线可建可删 |
| M4 harness 衔接 | 节点 labels + 导出任务 md（含 acceptance） | 导出的 md 能被 `harness-rs init` 解析出 acceptance 块 |
| M5 打包 | 安装包验证 | 安装后「画布」页可用、持久化目录在 `<dataDir>/boards/` |

## 7. 风险与取舍

- **Tauri 文件协议**：`assetProtocol.scope: ["**"]` 已开，历史图直接 `convertFileSrc` 显示，
  不把图片 base64 塞进画布 JSON（借鉴 infinite-canvas 二进制分离）。
- **性能**：v1 节点数控制在几百内，不做 culling；若卡顿再加视口裁剪（调研里给了做法）。
- **与现有导航融合**：新增 module 而不是改现有页面，生成/修改/历史/任务全部不动。
- **不引第三方画布库**：两个参考项目一个手写、一个用 Vue Flow；云章是 React + 单机，
  手写一层 transform 最小、可控、无依赖，也避免把 antd/vue-flow 的设计语言带进来。
- **配额**：画布功能本身不需要模型配额（图片来自已有历史/媒体桥），可全程离线开发验证。

---

## 8. 实现状态（2026-11-09）

| 里程碑 | 状态 | 证据 |
| --- | --- | --- |
| M1 骨架 | ✅ | `npm run build` 通过；侧栏出现「画布」；新建/重命名/切换画布；`<dataDir>/boards/默认.json` 落盘（含 `yuncaiCanvas:true`） |
| M2 交互 | ✅ | 平移/滚轮缩放（锚点保持鼠标下世界点）；拖拽节点；Shift 框选；Delete 删除；重启后节点位置从 JSON 恢复（实测 2 节点） |
| M3 内容 | ✅ | 从历史加图（真实资产 `gen-bf8d208c...webp` + 提示词随节点保存）；文本/提示词节点；提示词卡片「挂随」图片节点；连线（点击建/选中/删除） |
| M4 harness 衔接 | ✅ | UI「导出任务」写出 425B md；`harness-rs init` 成功解析出 `board-json` acceptance（两次验证：模板 + 真实导出文件） |
| M5 打包 | ✅ | NSIS 安装 exit=0；安装后「画布」页可用；boards 目录在 `%LOCALAPPDATA%\云章\boards` |

### 本次实现新增/修改的文件

新增：
- `apps/studio/src/lib/canvasTypes.ts` — 类型 + 默认尺寸 + `parseBoard` 结构校验
- `apps/studio/src/lib/canvasStore.ts` — 读/写/防抖/串行化/多画布
- `apps/studio/src/components/canvas/InfiniteCanvas.tsx` — 单一 transform + CSS 取模网格 + wheel 锚点
- `apps/studio/src/components/canvas/CanvasNodeView.tsx` — 节点渲染 + 选中态 + 连接点
- `apps/studio/src/components/canvas/CanvasEdges.tsx` — 双 path 连线（16px 命中层）
- `apps/studio/src/components/canvas/HistoryDrawer.tsx` — 从历史加图抽屉
- `apps/studio/src/pages/CanvasPage.tsx` — 编排层

修改：
- `apps/studio/src-tauri/src/lib.rs` — 新增 `read_text` / `list_boards` 命令
- `apps/studio/src/lib/api.ts` — `readText` / `listBoards` / `boardPath`，`writeText` 浏览器回落 localStorage
- `apps/studio/src/lib/mock.ts`、`Sidebar.tsx`、`BottomNav.tsx`、`App.tsx` — 导航接入

### 与 harness 的实际衔接（已验证）

画布「导出任务」生成：

```yaml acceptance
- id: board-json
  kind: artifact
  path: boards/默认.json
  min_bytes: 2
```

`harness-rs init` 输出 `acceptance: board-json`，`state.json` 里 `acceptance` 数组含该项 —— 即画布可以真正作为 harness 任务的工作区，验收由 harness 执行而不是画布自述。

### v1 明确未做

抠图、拆图层、技能运行时、视频/音频节点、云同步、插件热加载、把 harness 轨迹导入成文本节点（v2）。

---

## 9. 轨迹导入（M6，2026-11-09）

把 harness 账本里**真实跑过**的 run 导入画布：任务节点 + 每轮节点 + 链式连线。数据只读：

- `GET /api/runs?limit=&label=` — 列表（labels 是**字符串数组**，不是空格分隔字符串，已踩过）
- `GET /api/run?dir=` — 详情（rounds / evidence / tokens / final_verdict）

节点内容（真实证据，不是示意图）：

- 任务节点（`board`）：run id、结论、判定、模型/provider、轮次、token、labels
- 每轮节点（`text`）：耗时、token、验收证据 `✓/✗ <acceptance_id>(exit=N)`
- 连线：任务 → 第 1 轮 → 第 2 轮 → …

实测（安装包，window UIA）：

| 项 | 结果 |
| --- | --- |
| 抽屉列出 run | 40 条真实 run（含 complete / budget-limited） |
| 单轮 run 导入 | 2 节点 / 1 连线（board + 第 1 轮） |
| 3 轮 run 导入（ARC，全 fail） | 4 节点 / 4 连线（1 任务 + 3 轮，链式） |
| 证据忠实度 | `✗ answer  ✗ grid(exit=1)` 与实际验收一致 |
| 连续导入两次 | 第二次落在第一次右侧（x=1382），不重叠 |

新增文件：`apps/studio/src/lib/harnessCanvas.ts`、`apps/studio/src/components/canvas/RunDrawer.tsx`。

**意义**：画布不再只是「摆放图片」，而是能显示「某次 harness 运行到底怎么走的、每轮证据是什么」。
这一步不需要模型配额（只读账本），所以离线也能验证。

### 未做

把轨迹在画布上实时跟随 live run 更新（需要轮询 /api/run）；把节点上的证据点击后跳到任务页对应 run（v2）。

---

## 10. 节点工具条 / 右键菜单 / 快捷键（M7，2026-11-09）

借鉴 infinite-canvas `canvas-node-hover-toolbar.tsx` + `canvas-context-menu.tsx`：

- **节点悬浮工具条**（hover 或选中时出现在标题栏）：复制、置顶、置底、删除
- **右键菜单**：空白处 → 新建文本/提示词、从历史加图、导入 harness 轨迹、全选、适应窗口；
  节点上 → 复制节点（Ctrl+D）、置顶、置底、另存为图片、删除（Del）
- **快捷键**：`Ctrl+A` 全选、`Ctrl+D` 复制、方向键微移 1px（Shift 10px）、`Del` 删除、
  `Esc` 取消、`Shift+F10` 在画布中心打开菜单
- 复制时若宿主也被选中，**保留挂随关系**；删除时挂随卡片一并删除

### 无头验证（不抢用户焦点）

新增 `apps/studio/scripts/canvas-ui-test.mjs`（puppeteer-core + 本机 Chrome，headless），
在 `vite preview` 上用真实鼠标事件跑一遍：

```
PASS 画布容器存在 — 1204x798
PASS 右键空白弹出菜单
PASS 菜单新建节点落盘 — nodes=1
PASS Ctrl+A + 方向键微移 +1 — 10 → 11
PASS Ctrl+D 复制节点 — nodes=2
PASS 节点已渲染 — 240x140
PASS 右键节点弹出节点菜单
PASS 节点菜单删除 — nodes=1
PASS 无未捕获的前端错误
```

运行方式：

```powershell
cd apps\studio
npm run build
node node_modules/vite/bin/vite.js preview --port 5199 --strictPort --host 127.0.0.1
# 另开一个终端
npm run test:canvas
```

**为什么用浏览器预览而不是 Tauri**：浏览器里画布会回落到 localStorage（`readText/writeText` 已有回落），
所以节点/菜单/快捷键逻辑完全一致，而 harness 导入不参与这个测试。这样可以在用户打游戏时验证，不抢焦点。

---

## 11. 小地图 / 节点缩放 / 网格吸附（M8，2026-11-09）

- **小地图**（借鉴 infinite-canvas `canvas-mini-map.tsx`）：world→minimap 线性映射，取「所有节点 + 当前视口」并集，
  等比缩放进 176×112；图片节点桃红、其它灰；视口矩形虚线；点击跳转视口中心。
- **节点缩放**：右下角手柄，1/k 保持视觉恒定；最小 120×80、最大 1200×900。
- **网格吸附**：工具栏「磁吸」开关，拖拽/缩放对齐 20px（默认开启）。
- 容器尺寸用 `ResizeObserver` 观测，小地图与适应窗口都按真实像素算。

### 无头验证（13 项全过）

```
PASS 画布容器存在 — 1204x798
PASS 右键空白弹出菜单
PASS 菜单新建节点落盘 — nodes=1
PASS Ctrl+A + 方向键微移 +1 — 10 → 11
PASS Ctrl+D 复制节点 — nodes=2
PASS 小地图渲染 — {"w":176,"h":112,"rects":3}
PASS 缩放手柄存在 — 14x14
PASS 拖拽缩放手柄 — 240x140 → 300x180
PASS 网格吸附到 20px — (35,642) → (40,640)
PASS 节点已渲染 — 240x140
PASS 右键节点弹出节点菜单
PASS 节点菜单删除 — nodes=1
PASS 无未捕获的前端错误
```

### 测试抓到的真 bug（重要）

`InfiniteCanvas` 的 window `pointermove/pointerup` 原来在「没在平移」时直接 `return`，
导致**节点拖拽、缩放手柄、框选全都不生效**——只有键盘微移能改坐标，所以之前的验收没发现。
改成：平移只更新视口，但回调始终派发给编排层。这个 bug 在桌面版同样存在，已一并修好。

### 测试自身的坑

复制出的节点盖住原节点右下角手柄，导致第一次测缩放时点到了上层节点本体。
测试改为「取 DOM 里最后一个节点 + 按 id 找它的手柄」。

---

## 12. 多选工具条（对齐/等距）+ 节点复制粘贴（M9，2026-11-09）

借鉴 infinite-canvas `canvas-selection-toolbar.tsx`：

- 选中 ≥2 个节点时，画布顶部中间出现浮动工具条：左/水平居中/右、上/垂直居中/下 对齐，
  水平/垂直等距分布，复制、删除、取消选择。
- 对齐基准是选中节点的整体包围盒；等距按「相邻盒子间隙相等」算（首尾不动）。
- 节点剪贴板：`Ctrl+C` / `Ctrl+V`（画布内剪贴板，不写系统剪贴板，避免污染用户剪贴板历史）；
  粘贴保留挂随关系并整体偏移 32px。

### 无头验证（17 项全过）

```
PASS 多选工具条出现 — 已选 3
PASS 上对齐：所有 y 相等 — [60,60,60]
PASS 水平等距：间隙相等 — gaps=-20,-20
PASS Ctrl+C / Ctrl+V 复制粘贴 — nodes=6
```

（其余 13 项同前两轮：右键菜单、快捷键、小地图、缩放、吸附、节点删除等。）

### 已知取舍

- 等距分布首尾不动；若节点宽度之和超过跨度，间隙会是负数（重叠），v2 可改成「必要时扩大跨度」。
- 剪贴板只在当前画布会话内有效，不跨应用、不跨重启。

---

## 13. 全屏预览 + 画布内搜索（M10，2026-11-09）

- **全屏预览**（`CanvasPreview.tsx`）：右键「查看大图」打开；图片可放大/缩小/适应窗口（25%–400%），
  文本节点直接阅读全文；`Esc` / 关闭按钮 / 点背景退出。
- **画布内搜索**（`CanvasSearch.tsx`）：`Ctrl+F` 或工具栏「搜索」；匹配标题、内容、提示词、标签；
  点结果选中并把视口居中到该节点。
- 图片节点内容区改为 `cursor-zoom-in`，双击即预览。

### 无头验证（21 项全过）

```
PASS 节点菜单含「查看大图」
PASS 全屏预览打开 — {"text":"文本\ntext · 240×140\n（空节点）"}
PASS Esc 关闭预览
PASS Ctrl+F 打开搜索
PASS 搜索有结果 — buttons=7
PASS 点结果后视口居中到节点 — {"x":0,"y":0,"k":1} → {"x":130,"y":170,"k":1}
```

### 踩到的两个真坑

1. 菜单项插入用了错误的换行锚点，`查看大图` 静默没插进去——直到测试报 FAIL 才发现。
   **教训**：改完必须 grep 确认，不能只看 build 通过。
2. `Esc` 不生效：`onKey` 的 `useEffect` 依赖数组没带 `previewId`，闭包里永远是初始的 `null`。
   把 Escape 收敛到 CanvasPage 单一入口并补依赖后修复。

---

## 14. 节点成组 / 解组（M11，2026-11-09）

- `Ctrl+G` 或工具栏「成组」：在选中节点包围盒外扩 16px（顶部 40px 留给标题栏）建 `group` 节点，
  子节点记 `parentId`；group 插在第一个子节点之前，保证子节点绘制在容器之上。
- `Ctrl+Shift+G` 或「解组」：删掉 group，子节点保留并清掉 `parentId`。
- 拖动 group：子节点同步位移（只算一层）。
- group 渲染为虚线容器 + 淡桃底，无内容区。

### 无头验证（24 项全过）

```
PASS Ctrl+G 成组 — {"total":7,"groups":1,"children":6}
PASS 拖动分组：子节点同步位移 — 全部 dx=66 dy=40
PASS Ctrl+Shift+G 解组 — {"groups":0,"orphans":0,"total":6}
```

### 抓到并修掉的 bug

多选/成组拖动时，**每个节点各自做 20px 吸附**，导致子节点位移散架（实测 70/58 混杂）。
改为：只对「拖动的锚点节点」算一次吸附，把同一个 delta 应用到全部被拖节点。
这个修复对普通多选拖动同样生效。

---

## 15. 画布内直接出图（M12，2026-11-09）

走云章已有的本地媒体桥（`127.0.0.1:8792`），**不消耗 DeepSeek 配额**：

- 图片 / 提示词节点的悬浮工具条多一个「生成图片」（✨）按钮；右键菜单也有「生成图片」。
- `image` 节点：按节点 `prompt` 重绘，替换图片内容。
- `prompt` 节点：按卡片正文生成一张新图片节点，并自动从提示词节点连一条边过去。
- 生成中按钮脉冲；完成/失败/超时（5 分钟）都会在画布顶部给提示。
- 浏览器预览里不会静默失败，明确提示「生成需要桌面版（Tauri）」。

实现复用 `api.ts` 现有的 `submitJob` / `pollJobs`（与生成页同一条链路），
所以桥的鉴权、落盘、历史入库都沿用既有逻辑。

### 已验证

- 媒体桥存活：`GET http://127.0.0.1:8792/health` → `200 {"ok": true, "service": "media-bridge-pc"}`
- 无头 UI 测试（26 项全过）：

```
PASS 选中后出现「生成图片」按钮 — count=1
PASS 浏览器预览给出明确提示
```

### 未验证（需要一次真实出图）

桌面端「点生成 → 桥出图 → 落成/替换节点」这一段没有实跑。它花钱（桥的上游额度）且约 1 分钟，
留待用户同意后做一次端到端验收。

---

## 16. 自动布局（M13，2026-11-09）

借鉴 Toonflow 的 `arrangeCanvas` 思路（它用 dagre，这里手写，不引依赖）：

- **有连线**：按拓扑分层，从左到右排列（层间距 380），同层从上到下堆叠（行高 220）；
- **无连线**：3 列网格；
- 只排顶层节点，group 的子节点跟随 group 的位移；
- 工具栏「整理」或右键菜单「自动整理布局」。

### 已验证（无头 27 项全过）

```
PASS 连线按钮可见
PASS 点击连线建立一条边 — edges=1
PASS 自动布局：源在目标左侧且同层对齐 — from=(80,80) to=(460,80)
```

顺带把「点击连线」也纳入回归（之前只测过鼠标拖拽式连线未覆盖，实际是：点连线按钮 → 点目标节点整卡）。

### 已知限制

- 拓扑分层用 BFS，遇到环只保证不卡死（`guard` 上限），不保证最优层次；
- 同层按数组顺序排列，不按连线交叉数优化（v2 可接 Sugiyama）。

---

## 17. 节点属性面板 + 颜色标签（M14，2026-11-09）

借鉴 Toonflow 的节点检查器：

- 单选一个节点时，工具栏「属性」打开右侧面板（260px）：
  标题、提示词（image/prompt）、内容（文本类）、标签（空格分隔，可与 harness label 同名）、
  宽高数值输入、颜色标签（默认/桃红/靛蓝/苔绿/琥珀/紫藤）、以及 id/位置/分组/挂随只读信息。
- 改动**即时写回**画布文档（防抖保存由上层负责），不需要「保存」按钮。
- 颜色标签同时作用于节点边框与标题栏下沿。

### 无头验证（31 项全过）

```
PASS 属性面板打开
PASS 改标题即时写回 — {"title":"改过的标题","color":"brand"}
PASS 选颜色即时写回 — {"title":"改过的标题","color":"brand"}
```

### 测试坑

用 `click({clickCount: 3})` 三击全选输入框文本没有生效，`type` 变成了追加（"文本改过的标题"）。
改用「点击 → Ctrl+A → 输入」，与应用行为一致（输入框内 Ctrl+A 不会触发画布全选，
因为键盘处理器对 INPUT/TEXTAREA 直接 early return）。

---

## 18. 连线标签 + 连线检查器（M15，2026-11-09）

- `CanvasEdge` 增加 `label`；连线中点渲染带底色的文字（1/k 描边，缩放时不变粗）。
- 点击连线（16px 透明命中层）打开顶部「连线标签」条：输入即写回，右侧可删除连线或取消选中。
- 节点标题栏的连接点加了 `data-connect-handle` 稳定钩子，测试不再依赖中文 title 选择器。

### 无头验证（35 项全过）

```
PASS 能算出连线中点 — {"x":766,"y":452}
PASS 点连线打开标签编辑
PASS 连线标签写回 — label=依赖
```

### 测试坑

PowerShell 里拼含中文双引号的 JS 选择器反复被这里转义坏（`\'` 报 ParserError）。
改成给关键控件加 `data-*` 稳定钩子（如 `data-connect-handle`），测试里只查属性，
既躲开 shell 转义，也不再随文案变化而碎。

---

## 19. 多画布面板（M16，2026-11-09）

- 工具栏左侧「画布列表」按钮打开左侧面板：
  列出所有画布（名字 / 节点数 / 更新时间），当前画布高亮；
  顶部输入框 + 「+」新建并立即切换。
- 不做物理删除：画布文件在数据目录 `boards/` 下，误删会丢素材，只提供新建与切换。
- 节点数由 `parseBoard` 读文件统计（浏览器预览走 localStorage 回落，逻辑一致）。

### 无头验证（39 项全过）

```
PASS 画布面板列出画布 — ["默认"]
PASS 新建画布并切换 — last=测试画布oqx6
PASS 画布索引含新画布 — ["默认","测试画布oqx6"]
PASS 面板显示两个画布 — ["默认","测试画布oqx6"]
```

### 取舍

- 列表面板每次打开都重新读一遍文件（画布少，代价可忽略）；画布很多时可以加缓存/缩略图。
- 没有「删除画布」：与 harness「账本只增不删」一致的保守策略。

---

## 20. 导出 PNG（M17，2026-11-09）

借鉴 infinite-canvas 的 canvas-export，但**不引 html2canvas**：节点结构简单，
直接用 Canvas2D 按世界坐标重绘一遍（背景、连线、贝塞尔、连线标签、标题栏、正文换行、图片等比缩放），
输出可控且无额外依赖。

- 工具栏「PNG」按钮：`boardToPng(board, scale=2)` → `pickSavePath` → `write_bytes`（新增 Tauri 命令）；
  浏览器预览里退化成 `a.download`。
- 图片通过 `assetUrl` 加载（Tauri 是 `convertFileSrc`）；加载失败画虚线占位框，不让整张导出失败。
- 空白画布直接提示，不生成空图。

### 无头验证（42 项全过）

```
PASS 导出 PNG 生成有效位图 — {"size":11600,"type":"image/png","w":640,"h":440}
```

做法：在测试里拦截 `HTMLCanvasElement.prototype.toBlob`，记录真实 Blob 的
size / type / 像素尺寸，再断言是合法 PNG 且尺寸符合 bbox + padding。

### 已知限制

- 只渲染节点与连线，不画画布网格背景（导出图更干净）；
- 文本超过 600 字或超出节点高度会截断（与画布内显示一致）；
- 图片多时导出会串行 `await` 加载，大画布可能慢几秒。

---

## 21. 真实出图验证：被上游 worker 挡住（M18，2026-11-09）

按 `BridgeProvider` 的真实契约直接打媒体桥（不经过 UI，不抢焦点）：

```
桥：在线（media-bridge-pc）
令牌：已读取（32 字符，不显示内容）
生成：HTTP 504 —— 桥在，但上游 worker 离线/未就绪
```

结论：**请求被桥接受（不是 401），但下游 Muse worker 没在跑**，
所以桥无法在 `wait` 时间内拿到图，返回 504。这不是云章或画布的问题。

佐证：本机 87xx/88xx 只有 8791（harness）和 8792（bridge）在监听，
没有任何 muse/worker 进程。

### 因此

- 画布「生成图片」的**代码路径已就绪**，但端到端出图**现在无法验证**，等 worker 上线；
- 生成等待从 5 分钟收紧到 **90 秒**（正常出图实测约 63 秒），超时提示直接指向诊断脚本。

### 新增诊断脚本

`scripts/check-bridge.ps1`：读 Windows 凭据（不打印）→ `/health` → `wait=5` 探针：

| 退出码 | 含义 |
| --- | --- |
| 0 | 桥 + worker 都可用，能出图 |
| 2 | 桥在、worker 离线（当前状态） |
| 3 | 令牌缺失/无效 |
| 1 | 桥没起 |

实测当前 **exit=2**。

### 待办

worker 上线后跑一次 `check-bridge.ps1`（应 exit 0），再在画布上点一次「生成图片」完成端到端验收。

---

## 22. 媒体桥状态灯 + worker 位置确认（M19，2026-11-09）

### worker 在哪里（补上一轮的疑问）

读 `D:\software\code\ideas\sourcess\pc-bridge_2.py` 确认：bridge 只是**队列服务**，
注释写明「Muse 侧 worker 通过 Tailscale 私有网络访问本服务的 8792 端口取任务、回传成品」。
也就是说 worker 跑在**另一台机器**上，本地没有、也不该由本仓库启动。
所以 504 不是配置遗漏，是那台机器/进程没上线。

### 状态灯

工具栏右侧加「桥」指示灯（`data-bridge-chip`）：

- 灰 = 状态未知（浏览器预览，没有 Tauri 命令）
- 绿 = `/health` 通
- 红 = 不可达
- 有排队时显示 `· 排队N`
- 悬停显示 `在线/不可达 · 排队 · 完成 · 失败` 与桥返回的 message
- 挂载时拉一次，之后每 60 秒刷新；点击可手动刷新

数据来自已有的 Tauri 命令 `bridge_status`（`provider.rs::probe_bridge`），不新增后端。

### 无头验证（44 项全过）

```
PASS 工具栏有媒体桥状态灯 — {"text":"桥?","title":"媒体桥状态未知（浏览器预览没有该信息）"}
PASS 浏览器里明确标注状态未知
```

---

## 23. 画布列表缩略图（M20，2026-11-09）

每行画布前面加一张 56×38 的缩略图：

- 纯 SVG，按节点包围盒等比缩放（不加载图片、不截图，零 IO）；
- 图片节点桃红实心、分组桃红虚线框、其它灰块；
- 空画布显示「空」。
- 与节点数、更新时间同一行展示，切换画布一眼能认出是哪个。

### 无头验证（46 项全过）

```
PASS 每个画布都有缩略图 — [{"name":"默认","hasThumb":true,"rects":2,"svg":1}, ...]
PASS 有节点的画布缩略图画出节点 — [{"n":"默认","rects":2}]
```

### 测试坑

画布面板是**开关式**的：上一段测试结束时面板还开着，再点「画布列表」反而把它关了，
导致 `rows=[]`。测试改成「已开就不再点」。

---

## 24. 撤销 / 重做（M21，2026-11-09）

- 每个「会改文档」的动作前把快照压进 undo 栈（上限 50），清空 redo：
  新建/删除/复制/粘贴/对齐/等距/成组/解组/属性/颜色/布局/连线/连线标签；
- 拖拽与缩放在**开始时**压一次快照，避免拖动过程产生几十条历史；
- `Ctrl+Z` 撤销、`Ctrl+Shift+Z` / `Ctrl+Y` 重做；工具栏两个按钮跟随可用状态。
- 撤销/重做后清空选择，避免选中已不存在的节点。

### 无头验证（50 项全过）

```
PASS 删除后节点数减少 — 1 → 0
PASS Ctrl+Z 撤销删除 — 0 → 1
PASS Ctrl+Shift+Z 重做 — 1 → 0
PASS 撤销按钮状态随历史变化 — {"disabled":false}
```

### 测试坑

`readCount()` 原来固定读 `默认.json`，但测试中途切换到了新建画布，
于是「删除」操作作用在新画布、断言却看旧画布，出现「删了没变」的假失败。
改成按 `canvas:last` 找到当前画布再读。

---

## 25. 画布直接下单 harness（M22，2026-11-09）

把「导出任务草稿」升级成「直接下单」：

- 抽出 `buildTaskMarkdown()`（选中节点，无选中则全部）→ 导出的 `.md` 与下单用的正文**同一份**，
  避免两套模板漂移；
- 工具栏「下单」按钮 → `harnessOrder({goal: md, workspace: <dataDir>/boards, maxRounds: 3})`，
  复用已有 Tauri 命令，不新增后端；
- 成功提示「已下单 / 排队中」，失败原样显示 harness 返回的错误；
- 浏览器预览明确提示「下单需要桌面版（Tauri）」。

### 无头验证（53 项全过）

```
PASS 工具栏有「下单」按钮 — {"text":"下单"}
PASS 浏览器预览下单给出明确提示
```

### 说明

真正跑起来还需要模型配额（当前 QUOTA）。契约侧已验证：`harness-rs init` 能解析同一份
`buildTaskMarkdown()` 的产物（acceptance=board-json）。所以这里缺的只是额度，不是接口。

---

## 26. 等距分布不再重叠（M23，2026-11-09）

上一轮文档里记的「节点总宽超过跨度时会出现负间隙（重叠）」已经修掉：

- 间隙下限 16px；
- 一旦触发下限，就把**末尾节点顺延**到「起点 + 中间总宽 + gap×(n−1)」，保证所有间隙一致且非负；
- 水平、垂直两个方向都改；
- 正常情况（原间隙 ≥16）末尾不动，行为不变。

### 无头验证（53 项全过）

```
PASS 水平等距：间隙相等且非负 — gaps=16,16（前一版 x=150,590,310）
```

### 取舍

这违反「首尾不动」的字面约定，但避免了重叠这个明显更差的结果；文档同步更新。

---

## 27. 节点类型图标（M24，2026-11-09）

标题栏的 kind 文本前加图标：image→图片、text→Type、prompt→便签、group→盒子、board→看板。
纯装饰，不改数据；小尺寸（9px）与 9px 文本对齐。

### 无头验证（55 项全过）

```
PASS 每个节点标题栏都有类型图标 — [{"svg":1,"text":"text"}]
```

---

## 28. 真实出图端到端验证通过（M25，2026-11-10）

### 先定位了昨天 504 的真实原因

不是桥坏了，是**本机 Tailscale 没连上**：

```
backend=NoState  ips=    health=Tailscale is starting. Please wait.
tailscaled 进程两个（服务 8144 + 另一个 9424）
```

Tailscale 起来后 `tailscale status` 显示：

```
100.85.237.66  win-3rqj75jko5q   windows  -
100.71.195.27  muse             active; relay "nyc"
```

Muse 节点在线后，worker 立刻开始认领任务。

### 端到端证据（应用内，非直接打桥）

在画布里点「生成图片」→ 90 秒后画布出现新图片节点，并自动从提示词节点连了一条边：

```
09:29:53 点击生成
09:31:23 FOUND: nodes=3 kinds=prompt,text,image
image = %LOCALAPPDATA%\云章\assets\gen-9e3d98e3ad6e4315ba46ab8f7c508f10.webp
bytes = 858708   head = RIFF....WEBP
edges = 1 (prompt-gen-1 -> image-mwa0kwpq-ceh691l)
```

另外直接用桥的契约调用也成功一次（`838,922` 字节 WebP，`93.5s`）。

### 顺带清理

- 昨天积压的 6 个 pending 测试任务全部从 inbox/outbox 删除，避免 worker 上线后白烧额度（清理后 pending=0）。
- 新增 `scripts/mock-worker.py`：模拟 worker，用于在没有上游时验证「建任务→认领→回传→取图」契约
  （在临时桥 8793 上实测 3.1 秒拿到合法 PNG，不碰真实队列）。

### 仍未做

- 图生图（`/v1/images/edits`）在画布上的入口

---

## 29. 工具栏样式重做（M26，2026-11-10）

用户指出：画布工具栏文字被挤成**竖排**（「重命 / 令」「磁 / 吸」），像坏掉一样。

### 原因

- 一条 bar 里塞了 20+ 个带文字的按钮，窗口 1356px 时每个按钮被压到几十像素；
- 没有 `whitespace-nowrap` / `shrink-0`，中文按字换行 → 变成两行竖排。

### 改法

- 顶栏改为**分组 + 图标优先**：
  文档组（画布列表/切换/重命名/新建/切换走）、插入组（历史/轨迹/搜索/文本/提示词/挂随）、
  编辑组（撤销/重做/属性/整理/成组/解组/复制/删除）、视图组（缩放/比例/适应/磁吸）、
  输出组（下单/PNG/任务/JSON/保存）；
- 所有按钮 `shrink-0` + `whitespace-nowrap`，容器 `whitespace-nowrap + overflow-x-auto`：
  窄窗口横向滚动，而不是把字挤成竖排；
- 只有「下单」「保存」保留文字（主操作），其余用图标 + tooltip；
- 新增 `.tb-btn` / `.tb-sep` 两个组件类（`index.css`），统一 28px 高、hover 底色、分隔线。

### 验证

- 无头 UI 测试 **54 项全过**（工具栏相关：下单按钮、桥状态灯、撤销按钮状态、搜索/属性/整理入口等）
- 桌面截图确认：单行、无竖排、右侧桥状态绿点 + 「3 节点 · 1 连线」

### 顺带修

右键菜单项加了 `data-menu-id`：工具栏「删除」改成纯图标后，测试按文字找不到菜单项了。
测试改查属性，不再依赖文案。
