# 参考项目调研（infinite-canvas / Toonflow-app）

> 只读调研，路径基准 `explame/canvas/`。

## 一、infinite-canvas

只读调研完成，未修改任何文件。以下路径基准为 `D:/software/code/ideas/yuncai/explame/canvas/infinite-canvas/`，代码段行号对应的就是这些文件本身。

先说一个容易踩坑的对照结论：**你列的「技能 / 提示词模板库 / 画廊」三个名词里，前两个在这个项目里有对应物，「画廊」没有**。这个项目没有 `Gallery` 概念（全仓库搜不到），对应功能叫「我的资产 / 素材」（assets）；「技能」不是画布节点的技能菜单，而是本地 Agent（Codex）的 Skill 管理；「提示词模板库」对应的是多来源抓取的「提示词库」。另外，DSH 插件里那个「画框后挂一张跟随图片移动的提示词卡片」在这里也不存在——项目里是 6 种内置节点 + 插件扩展节点，提示词是文本节点 `metadata.prompt` 和挂在节点下方的生成面板，局部改图走的是蒙版编辑对话框。下面逐条给证据。

---

## 1. 画布核心实现

文件地图（核心两个，辅助三个）：

| 文件 | 职责 |
|---|---|
| `web/src/components/canvas/infinite-canvas.tsx` | 纯视图层：wheel 缩放、pan、Space/Ctrl 临时工具、网格背景、单一 transform 容器 |
| `web/src/pages/canvas/project.tsx` | 3476 行的编排层：坐标系换算、框选、拖放、节点拖拽、连线命中、可视裁剪、写回持久化 |
| `web/src/lib/canvas/canvas-node-geometry.ts` | 世界坐标几何：包围盒、分组吸附、viewport 聚焦公式 |
| `web/src/components/canvas/canvas-mini-map.tsx` | world ↔ minimap 双向映射 |
| `web/src/lib/canvas-theme.ts` | 全部颜色 token，网格/选中态颜色不硬编码 |

**`infinite-canvas.tsx`（L87–107）** — 缩放锚点保持鼠标下的世界点不动，且用 `closest()` 排除弹层内的滚动：

```ts
const delta = -event.deltaY;
const factor = Math.pow(1.1, delta / 100);
const newScale = Math.min(Math.max(viewport.k * factor, 0.05), 5);
const rect = containerRef.current?.getBoundingClientRect();
const mouseX = event.clientX - rect!.left;
const worldX = (mouseX - viewport.x) / viewport.k;
onViewportChange({ x: mouseX - worldX * newScale,
                   y: mouseY - worldY * newScale, k: newScale });
```

**`infinite-canvas.tsx`（L222–253）** — 整个画布只有一层 `transform`，网格用 CSS `background-position` 取模实现无限延展，不生成任何 DOM 网格线：

```tsx
<div className="absolute origin-top-left"
     style={{ transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.k})` }}>
  {children}
</div>
// CanvasGrid:
const gridSize = 48 * viewport.k;
const x = viewport.x % gridSize, y = viewport.y % gridSize;
const dotSize = viewport.k < 0.12 ? 0.8 : 1.15;
backgroundSize: `${gridSize}px ${gridSize}px`,
backgroundPosition: `${x}px ${y}px`,
```

**`infinite-canvas.tsx`（L109–139, L148–189）** — 值得抄的三点：① `setPointerCapture` + window 级 `pointermove`/`pointerup`，指针移出画布仍能平移；② pan 位移写进 `nextViewportRef` 后用 `requestAnimationFrame` 合帧，避免每帧 setState；③ 按下 3px 阈值才算移动，未移动且起点在背景才触发 `onCanvasDeselect`（避免「点击空白处取消选中」误伤拖拽）。

**`project.tsx`（L575–585）** — 全项目唯一的屏幕→世界换算函数，所有交互共用：

```ts
const screenToCanvas = useCallback((clientX: number, clientY: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    const v = viewportRef.current;
    return { x: (clientX - (rect?.left || 0) - v.x) / v.k,
             y: (clientY - (rect?.top || 0) - v.y) / v.k };
}, []);
```

**`project.tsx`（L1214–1242, L1404–1435）** — 框选存的是**世界坐标**而非屏幕坐标，所以缩放中拖框也不会错位；`additive`/`initialSelectedNodeIds` 支持 Shift 增量选择；`event.buttons === 0` 兜底清理卡住的框选：

```ts
const world = screenToCanvas(event.clientX, event.clientY);
selectionBoxRef.current = { startWorldX: world.x, startWorldY: world.y,
    currentWorldX: world.x, currentWorldY: world.y,
    additive: event.shiftKey,
    initialSelectedNodeIds: event.shiftKey ? Array.from(selectedNodeIdsRef.current) : [] };
// move:
const intersects = rectX < node.position.x + node.width && rectX + rectW > node.position.x
                && rectY < node.position.y + node.height && rectY + rectH > node.position.y;
if (intersects) nextSelected.add(node.id);
```

框选矩形本身渲染在 `L3272–3284`，注意 `strokeWidth={1 / viewport.k}` 和 `strokeDasharray` 都除以 k，保证视觉线宽恒定。

**`project.tsx`（L2284–2307）** — 拖放按 40px 错位排布多文件，落点直接换算成世界坐标：

```ts
const files = Array.from(event.dataTransfer.files).filter(
    (item) => item.type.startsWith("image/") || item.type.startsWith("video/") || isAudioFile(item));
const basePos = screenToCanvas(event.clientX, event.clientY);
for (let i = 0; i < files.length; i++) {
    const pos = { x: basePos.x + i * 40, y: basePos.y + i * 40 };
    ...
}
```

**`project.tsx`（L691–726）** — 视口裁剪：节点与连线都做 culling，连线的判据用「三次贝塞尔必在控制点凸包内」把端点包围盒按 curvature 扩张，是低成本且正确的做法：

```ts
const curvature = Math.max(Math.abs(endX - startX) * 0.5, 50);
const inView = Math.max(startX + curvature, endX) > viewBounds.left
    && Math.min(startX, endX - curvature) < viewBounds.right && ...;
```

**拖拽（`L1277–1303`, `L1362–1390`, `L1306–1340`）**：位移一律除以 `currentViewport.k`（缩放 0.5 时鼠标 100px 只移动 50 世界单位）；拖拽期间 `historyPausedRef = true`，松手才提交一次 undo 记录；group 节点被拖时会把 `metadata.groupId` 的子节点一并纳入 `dragIds`；松手调 `findGroupDropTarget` / `snapNodesIntoGroup` 做分组吸附。

---

## 2. 节点数据模型与节点类型

**定义位置：`web/src/types/canvas.ts`（L1–104）**。模型非常扁——没有嵌套 children、没有 `data` 包裹层、没有 handle 描述，几何和元数据都在 `metadata` 这个可选大对象里：

```ts
export type ViewportTransform = { x: number; y: number; k: number };
export enum CanvasNodeType {
    Image = "image", Text = "text", Config = "config",
    Video = "video", Audio = "audio", Group = "group",
}
// Node types are open strings: built-ins use CanvasNodeType and plugins use "<pluginId>:<name>".
export type CanvasNodeTypeId = CanvasNodeType | (string & {});
export type CanvasNodeData = {
    id: string; type: CanvasNodeTypeId; title: string;
    position: Position; width: number; height: number;
    metadata?: CanvasNodeMetadata;
};
```

`CanvasNodeMetadata`（L47–88）是「生成工作台」状态全集：`content`（图片/视频/音频 URL 或文本）、`prompt`、`composerContent`、`status`、`images[]`/`primaryImageId`（批量多图）、`texts[]`/`primaryTextId`（批量多文本）、`references[]`、`model`/`size`/`quality`/`count`、`videoTaskId`、`groupId`、`freeResize`、`interactive`。

**6 种内置节点**：Text / Image / Video / Audio / Config（生成配置，无 source handle）/ Group（虚线容器，靠 `metadata.groupId` 关联成员）。**没有独立的「提示词卡片」节点**；提示词以 `Text` 节点 + `metadata.prompt` 承载，生成面板是 UI 浮层。

**默认规格：`web/src/constant/canvas.ts`** — `NODE_SPECS` 用 `satisfies Record<CanvasNodeType, ...>` 保证六种类型全覆盖，`.map()` 时靠 registry 补齐插件类型：

```ts
export const NODE_SPECS = {
    [CanvasNodeType.Image]: { width: 340, height: 240, get title() {...},
        metadata: { content: "", status: "idle" } },
    [CanvasNodeType.Config]: { width: 340, height: 240, ...
        metadata: { content: "", status: "idle", generationMode: "image" } },
    ...
} satisfies Record<CanvasNodeType, CanvasNodeSpec>;
export function getNodeSpec(type: string) {
    if ((Object.values(CanvasNodeType) as string[]).includes(type)) return NODE_SPECS[type as CanvasNodeType];
    return getRegistryNodeSpec(type); // plugin types
}
```

**开放类型注册表：`web/src/lib/canvas/node-registry.ts`** — 两个 Map + 一个 zustand `version` 计数器，让创建菜单在插件装卸后自动刷新；`ownerByType` 支持按 pluginId 批量注销：

```ts
const definitions = new Map<string, CanvasNodeDefinition>();
const ownerByType = new Map<string, string>();
export const useNodeRegistryVersion = create<{ version: number }>(() => ({ version: 0 }));
function bump() { useNodeRegistryVersion.setState((s) => ({ version: s.version + 1 })); }
export function unregisterPluginNodes(pluginId: string) {
    for (const [type, owner] of ownerByType) {
        if (owner !== pluginId) continue;
        definitions.delete(type); ownerByType.delete(type);
    }
    bump();
}
```

**内置节点注册：`web/src/components/canvas/nodes/builtin-nodes.tsx`** — 内置节点也走同一张注册表（只是 `pluginId="builtin"`），渲染复用 `canvas-node.tsx` 内部 renderer，因此不提供 `Content`；`builtinResource()` 把节点内容归一化成上游输入：

```ts
function builtinResource(node: CanvasNodeData): CanvasNodeResource | null {
    if (node.type === CanvasNodeType.Image && node.metadata?.content) return { kind: "image", url: node.metadata.content };
    if (node.type === CanvasNodeType.Text && (node.metadata?.content || node.metadata?.prompt))
        return { kind: "text", text: node.metadata.content || node.metadata.prompt };
    return null;
}
// Config 节点声明 hasSourceHandle: false；Image 声明 keepAspectRatio
```

**插件节点契约：`web/src/types/canvas-plugin.ts`（L100–126）** — 一份 definition 同时驱动创建菜单、渲染、工具栏、面板、minimap 颜色，值得借鉴的字段：`useBuiltinPanel`（复用宿主生成面板）、`interactionToggle` + `metadata.interactive`（按需开启 iframe 交互）、`resource`（作为上游输入时的归一化）、`storage`（按命名空间隔离的插件持久化）。宿主能力注入见 `web/src/pages/canvas/hooks/use-plugin-host.tsx`（`getUpstream`/`getDownstream` 从 connections 实时算，L97–106）。

**创建：`web/src/lib/canvas/canvas-node-factory.ts`** — `createCanvasNode` 把传入的鼠标世界坐标当作节点中心（减半宽高），并 merge 默认 metadata；`applyNodeConfigPatch`（L65–70）在改尺寸比例时保持节点中心不动。

**渲染分发：`web/src/components/canvas/canvas-node.tsx`（L459–485）** — 内置走 `nodeContentRenderers` 映射表，插件走 registry 的 `Content`，找不到定义时降级占位而非报错：

```ts
const Renderer = nodeContentRenderers[props.node.type as CanvasNodeType];
if (Renderer) return <Renderer {...props} />;
const definition = getNodeDefinition(props.node.type);
if (definition?.Content && props.pluginContext) { ... }
return <MissingPluginContent theme={props.theme} type={props.node.type} />;
const nodeContentRenderers = { [Text]: TextContent, [Image]: ImageNodeContent,
    [Config]: EmptyImageContent, [Video]: VideoNodeContent,
    [Audio]: AudioNodeContent, [Group]: GroupNodeContent
} satisfies Record<CanvasNodeType, (props: NodeContentRendererProps) => ReactNode>;
```

同文件 L449–453 有个很实用的技巧：节点下方生成面板反向缩放 `scale(1 / scale)`，让面板在任何画布缩放下都保持屏幕尺寸恒定。

---

## 3. 连线数据模型与渲染

**模型（`types/canvas.ts` L100–104）**：极简，只有 `{ id, fromNodeId, toNodeId }`——没有 handle id、没有 edge 类型、没有标签、没有 waypoint。方向语义由「左 target / 右 source」和 `normalizeConnection()` 规则决定。

**渲染：`web/src/components/canvas/canvas-connections.tsx`（L23–57）** — 双 path 手法：一条透明宽 16px 命中层承接点击/右键（`pointerEvents: "stroke"`），一条细可见层 `pointerEvents: "none"`；曲率随水平距离自适应：

```ts
const startX = from.position.x + from.width, startY = from.position.y + from.height / 2;
const endX = to.position.x, endY = to.position.y + to.height / 2;
const curvature = Math.max(Math.abs(endX - startX) * 0.5, 50);
const pathD = `M ${startX} ${startY} C ${startX + curvature} ${startY}, ${endX - curvature} ${endY}, ${endX} ${endY}`;
<path data-connection-id={connection.id} d={pathD} stroke="transparent" strokeWidth="16"
      style={{ cursor: "pointer", pointerEvents: "stroke" }} onClick={...} onContextMenu={...} />
```

`ActiveConnectionPath`（L62–77）是拖拽中的虚线预览，命中目标时端点吸附到目标锚点。SVG 层挂在 `project.tsx` L3205 的 `<svg className="absolute ... overflow-visible" style={{ pointerEvents: "none" }}>` 里，只在命中层上放开 pointerEvents。

**连接规则：`web/src/lib/canvas/canvas-node-geometry.ts`（L141–151）** — 把「从哪端拖起」归一化成统一的有向边，并处理 Config 节点的特殊语义：

```ts
if (!first || !second || first.id === second.id) return null;
if (second.type === CanvasNodeType.Group) return null;
if (first.type === CanvasNodeType.Config && second.type === CanvasNodeType.Config) return null;
if (second.type === Config) return { fromNodeId: first.id, toNodeId: second.id };
if (first.type === Config && firstHandleType === "target") return { fromNodeId: second.id, toNodeId: first.id };
```

**命中判定（`project.tsx` L655–689）**：世界坐标下分三级优先级 `hitsInside ? 0 : hitsHandle ? 1 : 2`，命中容差 `CONNECTION_NODE_HIT_PADDING / scale` 与 `HANDLE_HIT_RADIUS / scale` 都除以缩放，保证小缩放下仍好点；节点列表 `reverse()` 后遍历，优先命中视觉上层的节点。

**拖到空白处自动建节点并连线（`project.tsx` L1437–1458）**：命中节点就 `connectNodes`，靠近节点但非法就取消，落在空白则弹出 `ConnectionCreateMenu`（`web/src/components/canvas/canvas-create-menus.tsx`）——这个「拖线到空白 → 选类型 → 自动连上」交互很值得借鉴。菜单同样用 `scale(1 / scale)` 反缩放（L33、L100）。

---

## 4. 持久化与文档结构

**结论：`zustand persist` + `localforage`（IndexedDB），不是 localStorage**。二进制图片单独存一套 store，JSON 文档里只留 `storageKey`。

**`web/src/lib/localforage-storage.ts`** — 实现 zustand `StateStorage` 接口，`localforage` 失败时降级到 `localStorage`（并注意 `typeof window === "undefined"` 的 SSR 保护）：

```ts
localforage.config({ name: "infinite-canvas", storeName: "app_state" });
export const localForageStorage: StateStorage = {
    getItem: async (name) => {
        if (typeof window === "undefined") return null;
        try { return (await localforage.getItem<string>(name)) || null; }
        catch { return window.localStorage.getItem(name); }
    },
    setItem: async (name, value) => { try { await localforage.setItem(name, value); }
        catch { window.localStorage.setItem(name, value); } },
    ...
};
```

**`web/src/stores/canvas/use-canvas-store.ts`** — 文档结构 `CanvasProject`（L10–22）：

```ts
export type CanvasProject = {
    id: string; title: string; createdAt: string; updatedAt: string;
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    chatSessions: CanvasAssistantSession[]; activeChatId: string | null;
    backgroundMode: CanvasBackgroundMode; showImageInfo: boolean;
    viewport: ViewportTransform;
};
```
即：一个「画布」= 一个 project 文档，包含节点数组、连线数组、聊天会话、视口、主题偏好；多文档由 `projects: CanvasProject[]` + `deletedProjects`（墓碑，用于同步）管理。

值得抄的两点（L48–67）：自定义 `PersistStorage` 做 **400ms 防抖写盘**，并用引用相等跳过无变化的写入（避免 zustand 的 hydrate/无关 state 变更触发大 JSON 序列化）：

```ts
setItem: (name, value) => {
    const nextState = value.state as PersistedCanvasState;
    if (queuedPersistState && queuedPersistState.projects === nextState.projects
        && queuedPersistState.deletedProjects === nextState.deletedProjects) return;
    queuedPersistState = nextState;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
        saveTimer = null;
        void localForageStorage.setItem(name, JSON.stringify(value));
    }, 400);
},
```
以及 `partialize` 只落 `projects` / `deletedProjects`，`hydrated` 标志通过 `onRehydrateStorage` 置位（L136–143）。

**页面态 → store 的写回（`project.tsx` L524–543）**：节点/连线变更走 `updateProject()` 立即同步，viewport 另用 500ms 防抖，避免平移缩放时高频写盘；`projectLoaded` 门闩防止 hydrate 前把空状态覆盖掉已存文档：

```ts
useEffect(() => { if (!projectLoaded || historyPausedRef.current) return;
    updateProject(projectId, { nodes, connections, chatSessions, activeChatId, backgroundMode, showImageInfo });
}, [...]);
useEffect(() => { if (!projectLoaded) return;
    viewportSaveTimerRef.current = setTimeout(() => {
        updateProject(projectId, { viewport: viewportRef.current }); }, 500);
    return () => clearTimeout(viewportSaveTimerRef.current);
}, [projectId, projectLoaded, updateProject, viewport]);
```

**二进制分离：`web/src/services/image-storage.ts`**（L17–21, L52–60）—— 多个命名 store 各司其职，节点只存 `image:<nanoid>` key + `blob:` URL：

```ts
const store = localforage.createInstance({ name: "infinite-canvas", storeName: "image_files" });
const previewStore = ... "image_previews";
const imageLogStore = ... "image_generation_logs";
const objectUrls = new Map<string, string>();
async function storeImage(blob: Blob, options?) {
    const storageKey = `image:${nanoid()}`;
    const url = URL.createObjectURL(blob);
    await store.setItem(storageKey, blob);
    ...
}
```

**`web/src/stores/use-asset-store.ts`（L47–73）** — 自定义 `getItem` 在 rehydrate 时做数据修复：把遗留的 base64 `dataUrl` 迁到 blob store、把 `blob:` 临时 URL 重新解析、异步预热缩略图；`cleanupImages` 会动态 import canvas store 做跨 store 的孤儿文件清理（L97–103）。

**导入/导出格式：`web/src/types/canvas-export.ts` + `web/src/lib/canvas/canvas-export.ts`** — `projects.json` + 二进制文件打 zip，带 `app` / `version: 3` / `exportedAt`；`collectStorageKeys()` 递归遍历任意对象收集 `storageKey`（L67–70），所以节点 metadata 加新字段不用改导出代码：

```ts
const data: CanvasExportFile = { app: "infinite-canvas", version: 3,
    exportedAt: new Date().toISOString(), projects: exportedProjects };
const zip = await createZip([{ name: "projects.json", data: JSON.stringify(data, null, 2) }, ...zipFiles]);
```

**可选云同步：`web/src/services/app-sync.ts`** — WebDAV manifest（`domain`/`version`/`data`/`files`），按 `canvas` / `assets` / `image-workbench` / `video-workbench` 分域合并。注意项目 AGENTS.md 明确提醒：本地存储为主，文档里不要写成「已支持云同步」。

其他用到 persist 的 store：`use-config-store.ts`（默认 localStorage，`CONFIG_STORE_KEY = "infinite-canvas:ai_config_store"`）、`stores/canvas/use-plugin-store.ts`（`createJSONStorage(() => localForageStorage)`）、`stores/use-prompt-source-store.ts`、`use-theme-store.ts`。

---

## 5. 右键菜单、悬浮工具条、选中态

| 文件 | 内容 |
|---|---|
| `web/src/components/canvas/canvas-context-menu.tsx` | 右键菜单（节点/连线两种 `ContextMenuState`） |
| `web/src/components/canvas/canvas-node-hover-toolbar.tsx` | 悬浮工具条 + 节点信息 Modal（含 JSON 视图） |
| `web/src/components/canvas/canvas-selection-toolbar.tsx` | 多选包围框 + 组合/解组 |
| `web/src/components/canvas/canvas-node.tsx` | 选中态样式、标题内联编辑、resize handles、连接点 |
| `web/src/components/canvas/canvas-create-menus.tsx` | 双击空白建节点菜单 / 连线拖空白菜单 |
| `web/src/components/canvas/canvas-side-panel.tsx` | 左侧三 Tab（画布元素/资产/提示词）、缩略图与列表切换、拖动改宽度 |
| `web/src/components/canvas/canvas-toolbar.tsx` | 底部 Dock：工具切换、撤销/重做、主题、背景模式、插件节点入口 |

**`canvas-node-hover-toolbar.tsx`（L107–111, L185–199）** — 工具条不是节点的子元素，而是画布层的绝对定位浮层，位置用视口公式反算，所以不受画布 transform 影响、也不随节点缩放变形；`onMouseEnter` 保活 / `onMouseLeave` 关闭，并在浮层上 `stopPropagation` 防止触发节点拖拽：

```ts
const left = viewport.x + (node.position.x + node.width / 2) * viewport.k;
const top = viewport.y + node.position.y * viewport.k - 14;
<div className="absolute z-[70] ... -translate-x-1/2 -translate-y-full ..."
     data-node-toolbar={node.id} style={{ left, top }}
     onMouseEnter={() => onKeep(node.id)} onMouseLeave={() => { if (!imageToolSettingsOpen) onLeave(); }}
     onMouseDown={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
```

同文件 L140–160 的第二个做法：工具条按节点类型**声明式拼装**，`hasImage` 时再按 `quickImageToolIdSet` 过滤，用户可在「配置快捷工具」里自定义可见项并存 `localStorage`（`IMAGE_QUICK_TOOLS_STORAGE_KEY`，L177–183）；插件节点通过 `extraTools` 追加按钮，宿主无需改组件。第三个做法：信息 Modal 的 JSON 视图把 `metadata.content` 的 base64 替换成 `"[base64 image]"` 再 `JSON.stringify`（L230–236），避免调试视图撑爆。

**`canvas-selection-toolbar.tsx`（L34–38）** — 多选包围框也用同一套视口换算 + `nodeBounds()`，视觉虚线框用 SVG、操作按钮另起一个浮层，两者 z-index 分层：

```ts
const bounds = nodeBounds(nodes);
const left = viewport.x + bounds.left * viewport.k - SELECTION_PAD;
const top  = viewport.y + bounds.top  * viewport.k - SELECTION_PAD;
const width = (bounds.right - bounds.left) * viewport.k + SELECTION_PAD * 2;
```

**`canvas-context-menu.tsx`（L11–43）** — 菜单状态是 discriminated union（`type: "node" | "connection"`，定义在 `types/canvas.ts` L154–166），一个组件渲染两种菜单；`fixed` 定位直接用 `clientX/clientY`；window `pointerdown` 关闭但放行 `.ant-popover`：

```ts
useEffect(() => {
    const close = (event: PointerEvent) => {
        if (event.target instanceof Element && event.target.closest(".ant-popover")) return;
        onClose();
    };
    window.addEventListener("pointerdown", close);
    ...
}, [onClose]);
```

**选中态（`canvas-node.tsx` L300–325, L361–368, L446–447）** — 三个可抄点：① 选中时 `z-50` / 未选 `z-10` / Group `z-[5]`，靠 z-index 表达层级；② 边框颜色优先级集中在一个表达式里（group drop target > active > image > related > default），`selectionBlue` 由主题统一；③ 连接点圆点用 `opacity` + `pointer-events` 控制显隐，`hovered || isSelected || isConnecting` 才出现；④ 标题栏用 `onMouseDownCapture` 做捕获阶段选中（L317–319），这样 textarea / iframe 内部点击也能选中节点，而拖拽仍在冒泡阶段开始——注释写得很清楚（L1261–1263）。

**组装位置**：`project.tsx` L3322–3360 挂工具条与多选工具条，L3391–3418 挂右键菜单并分派 `duplicateNode` / `deleteNodes` / `deleteConnection` / `groupSelection`；`isNodeDragging || isNodeResizing || ... 时传 node={null}`（L3323）统一隐藏浮层，避免拖拽残影。

---

## 6. 「技能」「提示词模板库」「画廊」对应文件

### 技能（Skill）— 本地 Agent/Codex，不是画布节点动作

| 文件 | 职责 |
|---|---|
| `web/src/components/agent/agent-skills-view.tsx` | 技能管理主界面：列表、scope 筛选、启停、CRUD、从对话/画布生成草稿 |
| `web/src/stores/use-agent-skill-store.ts` | 技能列表、选中态、`selectionRevision`、`connectionRevision` |
| `web/src/services/api/canvas-agent.ts` | `/agent/codex/skills*` REST 封装（列表/详情/草稿/创建/更新/删除/启停） |
| `web/src/components/agent/agent-chat-prompt-input.tsx` | 输入框 `/` 唤起技能、@ 引用画布素材 |
| `web/src/components/agent/agent-chat-inline-tokens.ts` | `$skill-name` 标记与消息内联 token 解析 |
| `web/src/components/agent/local-agent-panel.tsx` | Agent 面板 Tab 容器、`skills_changed` SSE 事件刷新 |

**`agent-chat-inline-tokens.ts`（L12–24）** — 技能在消息里就是一个 `$name` marker，解析时和 `@素材` 一起转成内联 token，显示成 `/显示名`，实现极轻：

```ts
export function agentSkillMarker(skill: Pick<AgentSkillReference, "name">) {
    return `$${skill.name}`;
}
export function parseAgentInlineTokens(text, references, skill?): AgentInlineToken[] {
    ...(skill ? [{ marker: agentSkillMarker(skill), token: { type: "skill", skill } }] : []),
```

**`agent-skills-view.tsx`（L67–71, L100–115）** — 值得抄的是「连接修订号」防竞态：所有异步返回前先校验 `connectionRevision` 和 endpoint/token 是否仍是当前连接，避免切换 Agent 后旧响应写进来；另外「从画布生成草稿」会先 `postState` 把画布快照同步给 Agent 再请求草稿。

**`use-agent-skill-store.ts`（L39–57）** — 刷新列表后按 `name + path + enabled` 重新解析 `selectedSkill`，若技能被禁用则自动清除输入框里的 `$name` 前缀（`clearSelectedSkillPrompt`）。

### 提示词模板库（Prompt Library）

| 文件 | 职责 |
|---|---|
| `web/src/components/canvas/canvas-prompt-library.tsx` | 画布内入口：一个 BookOpen 按钮 + 弹窗，选中即回填提示词 |
| `web/src/components/canvas/canvas-node-prompt-panel.tsx` | 节点下方生成面板，集成模板库按钮、模型选择、设置、@引用 |
| `web/src/components/prompts/prompt-select-dialog.tsx` | 弹窗内的分类/标签筛选 + 卡片网格 |
| `web/src/components/prompts/use-prompt-list.ts` | 300ms 搜索防抖 + `useInfiniteQuery` 分页 |
| `web/src/components/prompts/prompt-card.tsx` | 卡片（封面/标题/描述/标签/复制按钮） |
| `web/src/pages/prompts/index.tsx` | 独立「提示词库」页 + 收藏 |
| `web/src/services/api/prompts.ts` | 多来源聚合、IndexedDB 缓存、TTL、去重刷新 |
| `web/src/services/api/prompt-source-presets.ts` | 7 个内置 GitHub/社区 JSON 来源 |
| `web/src/stores/use-prompt-source-store.ts` + `web/src/hooks/use-prompt-source-scheduler.ts` | 来源管理 + 定时刷新（默认 30 分钟） |
| `web/src/components/canvas/canvas-side-panel.tsx` | 左侧面板第三个 Tab，可不展开来源直接跨来源搜索并「插入画布」 |

**`canvas-prompt-library.tsx`（全文 30 行）** — 模板库与画布的解耦方式值得抄：组件只暴露 `onSelect(prompt: string)`，不关心提示词是文本节点还是生图面板，因此同一弹窗在画布面板、生图工作台、视频工作台都能复用：

```tsx
export function CanvasPromptLibrary({ onSelect }: { onSelect: (prompt: string) => void }) {
    const [open, setOpen] = useState(false);
    return (<>
        <Tooltip title={t("navigation.prompts")}>
            <Button type="text" icon={<BookOpen className="size-3.5" />} onClick={() => setOpen(true)} />
        </Tooltip>
        <PromptSelectDialog open={open} onOpenChange={setOpen} onSelect={onSelect} />
    </>);
}
```

**`services/api/prompts.ts`（L48–50, L82–112, L114–124）** — 三个做法：① 独立的 `prompt_cache` localforage 实例缓存每个来源，带 `signature`（name+url+homepage 的 hash）判断来源配置是否变更；② 刷新失败时保留上一次成功缓存并记 `lastError`，不让一次网络失败清空整个库；③ `loadingSources` Map 做同源并发去重，stale 时后台刷新但立刻返回旧数据（stale-while-revalidate）：

```ts
const cacheTtlMs = 1000 * 60 * 60;
const promptCacheStore = localforage.createInstance({ name: "infinite-canvas", storeName: "prompt_cache" });
const loadingSources = new Map<string, Promise<PromptSourceRefreshResult>>();
function getOrStartRefresh(source: PromptSource) {
    const current = loadingSources.get(source.id);
    if (current) return current;
    const loading = refreshSourceRecord(source).finally(() => loadingSources.delete(source.id));
    loadingSources.set(source.id, loading);
    return loading;
}
```

**`use-prompt-list.ts`（L8–20）** — 搜索 300ms 防抖 + react-query `useInfiniteQuery`，`queryKey` 直接包含筛选条件，天然复用缓存；`getNextPageParam` 用累计条数与 `total` 比较判断是否还有下一页。

**`prompt-source-presets.ts`（L26–37）** — 内置 7 个社区提示词合集，全部归一成 `{id, name, url, homepage, enabled, builtIn}`，自定义来源只需提供同样格式的 JSON；`builtIn` 来源不可删除（`use-prompt-source-store.ts` L42 的 `removeSource` 过滤）。

**收藏的落点（`pages/prompts/index.tsx` L34–37）** — 没有独立「星标」表，收藏提示词 = 写进资产 store 的一条 text 资产，并带上来源元数据：

```ts
const savePromptAsset = (item: Prompt) => {
    addAsset({ kind: "text", title: item.title, coverUrl: item.coverUrl, tags: item.tags,
        source: item.category, data: { content: item.prompt },
        metadata: { source: "prompt-library", promptId: item.id, githubUrl: item.githubUrl } });
};
```

### 「画廊」— 项目里不存在，对应「我的资产」

全仓库（含 docs/CHANGELOG）搜索 `画廊` / `gallery` 无匹配（仅 `lucide-react` 的 `GalleryHorizontal*` 图标用于「视频取帧」菜单项）。等价功能的文件：

- `web/src/stores/use-asset-store.ts` — `Asset` 判别联合（`TextAsset` / `ImageAsset` / `VideoAsset`），字段 `id/kind/title/coverUrl/tags/source/note/createdAt/updatedAt/metadata`，localforage 持久化，key `infinite-canvas:asset_store`
- `web/src/pages/assets/index.tsx` — 「我的资产」页面（增删改、导入导出、类型筛选）
- `web/src/components/canvas/asset-picker-modal.tsx` — 画布内素材选择器，`InsertAssetPayload` 判别联合
- `web/src/components/canvas/canvas-side-panel.tsx`（L396–501）— assets Tab，按 kind 分组 + `AssetCard` + 「插入画布」
- 从画布节点加入资产：`project.tsx` 的 `saveNodeAsset`（工具条 `onSaveAsset`）；`assetCoverUrl()` 会优先用缩略图而非原图（`use-asset-store.ts` L38–43）

另外，若你说的「技能库」是指**可安装/卸载的插件面板**，对应的是 `web/src/components/canvas/canvas-plugin-manager-modal.tsx` + `web/src/lib/canvas/plugin-loader.ts`（`blob:` URL + `import()` 动态加载远程 ESM、缓存源码离线可用、启停时注册/注销节点定义与 CSS，L11–46）。项目里两套「技能」并存：Agent Codex Skill（文本指令）与画布插件（可渲染节点），注意区分。

---

## 几个最值得整体照搬的设计

1. **世界坐标只由 `{x, y, k}` 一个 transform 表达**，所有浮层（工具条、菜单、选中框）都用 `viewport.x + worldX * k` 反算屏幕坐标，不套在缩放容器里；需要恒定屏幕尺寸的浮层则单独 `scale(1 / k)`。这套约定贯穿全项目，代码里没有第二套坐标系。
2. **`screenToCanvas` 单点收敛** + 所有鼠标位移除以 `k`，框选存世界坐标，命中容差除以 `k`——缩放下的交互正确性全靠这一条。
3. **节点类型开放字符串 + 注册表 + version 计数器**，内置节点与插件节点走同一套 definition，创建菜单/渲染/工具栏/minimap 全部由一张表驱动，扩展节点不用改编排层。
4. **持久化分层**：JSON 文档（projects/connections/viewport）走 zustand persist + 防抖；二进制（图片/视频/缩略图/生成日志）走独立 localforage store，文档里只留 `storageKey`；导出时递归收集 `storageKey` 打包 zip。
5. **高频交互一律 rAF 合帧 + ref 镜像**（`nodesRef`/`viewportRef`/`selectionBoxRef`/`dragRef`），拖拽期间暂停 undo 记录，松手提交一次——这是 3000+ 行编排层还能保持流畅的关键。

## 二、Toonflow-app

调研完成。以下是基于真实文件与代码的只读分析。

---

# Toonflow-app 画布/节点系统调研

**技术栈定位**：Vue 3 + Pinia + **Vue Flow**（不是 React Flow），Bun monorepo；节点是**独立构建的 UMD 插件**，运行时动态加载注册；画布是工作区里的一个 `.json` 文件。

---

## 1. 画布/流程图框架：Vue Flow

**依赖声明** — `apps/web/package.json#L53-L55`

```json
"@vue-flow/background": "^1.3.2",
"@vue-flow/core": "^1.48.2",
"@vue-flow/minimap": "^1.5.4",
"@dagrejs/dagre": "^3.1.1",
```

`@dagrejs/dagre` 只用于「自动整理布局」（`arrangeCanvas.ts`），不是图执行引擎。

**主画布** — `apps/web/src/pages/workspace/panels/canvas/index.vue#L19-L64`

借鉴点：

1. **`<vue-flow>` 只做壳，节点类型通过 `:node-types` 注入，远程节点用动态具名插槽 `#[`node-${type}`]` 逐个渲染**，这样 UMD 插件可以后加载、无需重启画布。
2. **把交互策略全部关掉再自己接管**（`:edges-focusable="false"`、`:zoomOnScroll="false"`、`:delete-key-code="null"`、`ConnectionMode.Strict`），用 CSS class + 事件自己实现缩放、框选、删边等，避免与库默认行为打架。
3. **`v-model="flowData"` 同时装 Node 和 Edge 数组**，配合 `toObject()` 一次性导出完整快照用于持久化。

```vue
<vue-flow
  :node-types="nodeTypes"
  :connection-mode="ConnectionMode.Strict"
  :default-edge-options="defaultEdgeOptions"
  v-model="flowData"
  @connect="addEdges">
  <template v-for="type in remoteNodeTypes" :key="type" #[`node-${type}`]="nodeProps">
    <remoteNode v-bind="nodeProps" :component="nodeTypes[type]" />
  </template>
</vue-flow>
```

**只读展示画布** — `apps/web/src/pages/home/exploreProcess.vue#L183-L190`：把服务端返回的轻量画布对象映射回 VueFlow 的 `Edge[]`，缺失 handle 时按方向回退到 `out` / `in`，值得借鉴这种「外部格式 → 渲染格式」的适配层。

```ts
return (canvas.value?.edges ?? []).map(edge => ({
  id: edge.id, source: edge.source, target: edge.target,
  sourceHandle: edge.sourceHandle ?? byId.get(edge.source)?.handles?.find(h => h.type === "source")?.id ?? "out",
  targetHandle: edge.targetHandle ?? byId.get(edge.target)?.handles?.find(h => h.type === "target")?.id ?? "in",
  selectable: false, deletable: false,
}));
```

**节点热加载** — `apps/web/src/pages/workspace/panels/canvas/loadNodeComponent.ts#L14-L55`：借鉴点是**同名节点只加载一份脚本，用 `Map` 共享进行中的 Promise，且 UMD 全局导出 `window.toonflowNodes[name]` 在加载前先 `delete`**，避免旧脚本残留；按需检测 `toonflowTiptapHost` 才动态 import 共享依赖。

**边样式集中定义** — `apps/web/src/pages/workspace/panels/canvas/index.vue#L1356-L1367`

```ts
const defaultEdgeOptions = markRaw({
  type: "simplebezier",
  animated: false,
  focusable: false,
  selectable: false,
  updatable: false,
  interactionWidth: 40,
});
```

---

## 2. 节点类型系统与数据模型

`packages/nodes/` 下共 **10 个节点插件**：`textNode`、`imageNode`、`videoNode`、`audioNode`、`imageGenerationNode`、`videoGenerationNode`、`audioGenerationNode`、`frameAnalysisNode`、`director3dNode`（+ 宿主内置 `canvasGroup` 分组节点）。每个是独立子包，自带 `vite.config.ts` 打成单个 UMD。

**权威文档** — `packages/nodeScaffold/readme.md`（509 行，把端口、输出协议、事件、构建、配置全写清楚了）。强烈建议整份读，这是最值得借鉴的「单一事实来源」做法。

### 端口声明

**类型定义** — `packages/nodeScaffold/src/connection.ts#L4-L24`

```ts
export type NodeDataType = "STRING" | "INT" | "FLOAT" | "BOOLEAN" | "IMAGE" | "MASK" | "LATENT"
  | "AUDIO" | "VIDEO" | "FILE" | "MODEL" | "CLIP" | "VAE" | "CONDITIONING" | "*" | (string & {});

export type NodeHandle = {
  id: string;
  type: "source" | "target";
  dataType: NodeDataType | NodeDataType[];
  label?: string;
};

export type NodeData = {
  label?: string;
  handles?: NodeHandle[];
  outputs?: NodeOutputs;
};
```

借鉴点：`dataType` 仿 ComfyUI 用大写字符串 + `*` 通配 + 数组表示多类型；**`NodeData` 只有 3 个字段**，其余业务状态（prompt、model、textPath…）直接挂在 `node.data` 上，不进类型系统，保持插件自由度。

**节点自身声明端口** — `packages/nodes/textNode/src/index.vue#L70-L82`

```ts
defineOptions({
  inheritAttrs: false,
  icon: IconFileText,
  handles: [
    { id: "in", type: "target", dataType: ["VIDEO", "IMAGE", "STRING", "FILE"], label: "视频、图片、文本、文件输入" },
    { id: "text", type: "source", dataType: "STRING", label: "文本输出" },
  ] satisfies NodeHandle[],
});
const { node, nodeProps, outputs, ai, files, nodeEvent, previewReady } = useNode({
  label: "文本",
  outputs: { text: { dataType: "STRING", value: "" } },
});
```

借鉴点：**端口用 `defineOptions({ handles })` 静态声明**（不是写在 `data` 里），UMD 组件直接暴露该数组，宿主在**创建节点前**就能据此过滤可连接节点、生成右键菜单；`inheritAttrs: false` 防止 VueFlow 传入的顶层属性覆盖骨架的 `label`。

**输出值结构** — `packages/nodeScaffold/src/values.ts#L1-L19`

```ts
export type NodeValueMap = {
  STRING: string; INT: number; FLOAT: number; BOOLEAN: boolean;
  IMAGE: NodeMediaValue; MASK: NodeMediaValue; VIDEO: NodeMediaValue;
  AUDIO: NodeMediaValue; FILE: NodeMediaValue;
};
export type NodeOutput = {
  [type in keyof NodeValueMap]: { dataType: type; value: NodeValueMap[type] }
}[keyof NodeValueMap];
export type NodeOutputs = Record<string, NodeOutput | undefined>;
```

借鉴点：**输出是判别联合（discriminated union），媒体值只是 `{ url, mimeType }` 工作区相对路径引用，不是张量/二进制**；`isNodeOutput()` 做运行时校验（`INT` 要求 `Number.isSafeInteger`，媒体要求 `mimeType` 前缀匹配）。

**恢复已保存输出** — `packages/nodeScaffold/src/useNode.ts#L30-L44`：借鉴点是**只恢复仍存在的 source 端口且类型兼容的输出**，插件改端口定义后旧画布不会崩。

```ts
const handles = ref<NodeHandle[]>(options.handles ?? structuredClone(defaults?.handles ?? []));
const savedOutputs = Object.fromEntries(Object.entries(node.data.outputs ?? {}).filter(([handleId, output]) => {
  const handle = handles.value.find(item => item.type === "source" && item.id === handleId);
  const defaultOutput = options.outputs?.[handleId];
  return handle && isNodeOutput(output) && isTypeCompatible(output.dataType, handle.dataType)
    && (!defaultOutput || defaultOutput.dataType === output.dataType);
}));
const outputs = ref({ ...options.outputs, ...savedOutputs }) as Ref<T>;
```

**端口渲染** — `packages/nodeScaffold/src/nodeSkeleton.vue#L133-L157`：借鉴点是**按数量均匀分布在卡片两侧**（`(index+1)/(n+1)*100%`），连接状态直接换图标，`:isValidConnection` 挂共享校验函数。

```vue
<handle
  v-for="(item, index) in group.items"
  :id="item.id"
  :type="group.type"
  :position="group.position"
  :isValidConnection="validateConnection"
  :style="{ top: `${((index + 1) / (group.items.length + 1)) * 100}%` }">
  <component :is="isHandleConnected(item) ? IconCircleDot : IconCircleDashed" />
</handle>
```

---

## 3. 连线/边如何表示与「执行」

### ⚠️ 关键结论：没有 DAG 调度器

全仓 grep 无 `topological` / `executeNode` / `runNode` / 拓扑排序 / 批量执行。**这不是 ComfyUI 式的调度执行图，而是「响应式拉模型 + 用户逐节点触发」**：

- 连线（VueFlow `Edge`）= `{ id, source, target, sourceHandle, targetHandle }`，仅是**数据引用声明**；
- 上游节点把结果写进 `node.data.outputs[handleId]`；
- 下游节点用 Vue `computed`/`watch` **按需读取**上游值，不触发上游执行；
- 真正的耗时动作（AI 生成、视频合成、FFmpeg）由**用户点节点上的「生成」按钮**或 Agent 调用 `nodeTools` 触发，各节点自己管取消/恢复/落盘。

`packages/nodeScaffold/readme.md#L414` 明确写了：「输入、输出监听使用共享 Vue 的深度 `watch`，同一轮同步修改按 Vue 调度合并，**不执行上游节点**」。

### 连接校验（三段式）

**`packages/nodeScaffold/src/connection.ts#L33-L55`**

```ts
export function isTypeCompatible(sourceType, targetType) {
  const sourceTypes = getDataTypes(sourceType);
  const targetTypes = getDataTypes(targetType);
  return sourceTypes.length > 0 && targetTypes.length > 0
    && (sourceTypes.includes("*") || targetTypes.includes("*") || sourceTypes.some(type => targetTypes.includes(type)));
}

export const validateConnection: ValidConnectionFunc = (connection, context) => {
  if (connection.source === connection.target) return false;
  const source = sourceHandles.find(item => item?.id === connection.sourceHandle && item.type === "source");
  const target = targetHandles.find(item => item?.id === connection.targetHandle && item.type === "target");
  if (!source || !target || !isTypeCompatible(source.dataType, target.dataType)) return false;
  return !targetNode.isValidTargetPos || targetNode.isValidTargetPos(connection, context) === true;
};
```

借鉴点：① 类型交集校验，`*` 通配、兼容旧的逗号字符串；② **只调用 target 节点的 `canConnect` 附加规则，source 不参与**，且要求回调严格同步返回 `true`；③ 用 `Symbol.for("toonflow.nodeEvents")` 把事件注册表挂在共享 VueFlow 实例上，让**独立 UMD 节点之间能互相校验**，注册表不进画布 JSON。

**`packages/nodeScaffold/src/nodeEvent.ts#L31-L45`** — 输入事件本质就是一个深 `watch`：

```ts
if (name.startsWith("input:")) {
  return watch(
    () => getTargetValues(nodeId, name.slice(6)),
    values => (callback as NodeEventCallbacks[`input:${string}`])(values),
    { deep: true, immediate: true },
  );
}
```

**`packages/nodeScaffold/src/nodeInputs.ts#L42-L52`** — 读取上游值，按连线顺序返回数组，未产出的连接保留 `dataType` 但 `value: undefined`（UI 可显示占位类型图标），`0`/`false`/`""` 合法值不被过滤：

```ts
export function getTargetValues(targetId, targetHandleId, nodes, edges): NodeInputValue[] {
  const target = findNode(nodes, targetId)?.data?.handles?.find(h => h.type === "target" && h.id === targetHandleId);
  if (!target) return [];
  return getTargetSources(targetId, targetHandleId, nodes, edges).flatMap<NodeInputValue>(({ node, handle }) => {
    const output = readSourceValue(node, handle);
    if (!output) return [{ source: node.id, sourceHandle: handle.id, dataType: handle.dataType, value: undefined }];
    if (!isTypeCompatible(output.dataType, target.dataType)) return [];
    return [{ ...output, source: node.id, sourceHandle: handle.id }];
  });
}
```

**`apps/web/src/pages/workspace/panels/canvas/useCanvasTools.ts#L248-L274`** — Agent 批量连线工具的借鉴点：**候选边先只参与本批校验，全部通过后再一次性 `addEdges` 提交**，避免部分成功留下脏状态；重复连接直接返回已有边（幂等）。

```ts
const edges = [...flow.getEdges.value];
const entries = connections.map(connection => {
  const existing = edges.find(edge => edge.source === connection.source && edge.target === connection.target
    && edge.sourceHandle === connection.sourceHandle && edge.targetHandle === connection.targetHandle);
  if (existing) return { id: existing.id, connection, isNew: false };
  if (!validateConnection(connection, { sourceNode, targetNode, nodes: flow.getNodes.value, edges })) {
    throw new Error(`连接无效：${connection.source} -> ${connection.target}，请检查端口方向、数据类型以及目标节点的连接规则`);
  }
  edges.push({ ...connection, id: crypto.randomUUID(), sourceNode, targetNode });
  return { id, connection, isNew: true };
});
flow.addEdges(entries.filter(entry => entry.isNew).map(entry => ({ id: entry.id, ...entry.connection })));
```

**外部驱动补充**：`packages/tools/canvas/`（Agent 工具插件）与 `packages/skills/canvas/SKILL.md` 定义了 `getCanvasEdges` / `connectNodes` / `getNodeTools` 等带分页、64 KiB 响应上限的只读/结构化操作接口；`packages/mcp/skills/toonflow/SKILL.md#L38` 明确禁止 Agent 直接写 `toonflowCanvas` JSON，必须走工具以保留校验、历史记录和素材清理。

---

## 4. 画布文档持久化格式

**没有独立的 JSON Schema 文件**，是「内联 TS 类型 + 运行时校验 + 首字段标记」。格式为：

```json
{ "toonflowCanvas": true, "nodes": [...], "edges": [...], "viewport": { "x": 0, "y": 0, "zoom": 1 } }
```

`nodes`/`edges` 直接是 VueFlow 的 `Node[]` / `Edge[]`（含 `position`、`type`、`data.handles`、`data.outputs` 等），所以**画布文件就是 `toObject()` 的序列化结果**。

**类型定义** — `apps/web/src/pages/workspace/panels/canvas/canvasFiles.ts#L7`

```ts
type CanvasFile = { toonflowCanvas: true; nodes: Node[]; edges: Edge[]; viewport: ViewportTransform };
```

**写入点** — `apps/web/src/pages/workspace/panels/canvas/index.vue#L699-L721`：借鉴点是**防抖 500ms + `saving = saving.then(...)` 串行化**，防止慢请求覆盖后续修改（注释明确不处理多客户端并发）。

```ts
const saveCanvas = debounce((directory: string, fileName: string) => {
  const flow = toObject();
  const revision = saveRevision;
  // ACT: 同页保存按顺序完成，防止慢请求覆盖后续修改；不处理多个客户端的并发编辑。
  saving = saving.then(async () => {
    await useWorkspaceFiles(directory).writeJson(fileName, {
      toonflowCanvas: true, nodes: flow.nodes, edges: flow.edges, viewport: flow.viewport,
    });
    if (revision === saveRevision) canvasDirty.value = false;
  });
}, 500);
```

**文件识别** — `apps/web/src/pages/workspace/canvasFile.ts#L27-L44`：借鉴点是**只读前 4096 字节嗅探根对象首字段**，避免为判断文件类型去解析整个大画布；非首字段顺序时回退完整解析。服务端 `apps/server/src/utils/workspace/files.ts#L77-L78` 有同样的实现。

```ts
const header = await files.readText(path, 4096, signal);
if (!/^\s*\{/.test(header)) return false;
// ACT: 自有保存格式将标记置于根对象首字段；其他顺序完整解析，避免嵌套标记误判。
if (/^\s*\{\s*"toonflowCanvas"\s*:\s*true\s*[,}]/.test(header)) return true;
try { return JSON.parse(header.trimStart())?.toonflowCanvas === true; } catch { /* 截断则读全文 */ }
```

**结构校验** — `apps/web/src/pages/workspace/panels/canvas/canvasFiles.ts#L66-L75`：校验 `toonflowCanvas === true`、数组、viewport 有限数且 `zoom > 0`、节点 ID 不含路径分隔符、**`edges` 两端必须指向存在的节点**。借鉴点是「标记字段由调用方负责，不能因 `readJson<T>` 就假定结构有效」（`AGENTS.md#L101`）。

**新建空画布** — `apps/web/src/pages/home/index.vue#L575`

```ts
await useWorkspaceFiles(directory).writeJson("画布1.json", {
  toonflowCanvas: true, nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 },
}, true);
```

**第二套轻量格式（对外/只读展示）** — `apps/server/src/utils/channel/types.ts#L275-L288`：定义 `ExploreProcess`，用 `label`/`position`/`handles`/`text`/`prompt`/`media` 代替 VueFlow 的 `data`，`edges` 只有 6 个字段。`apps/server/src/utils/channel/toonflow.ts#L740-L797` 里的校验包含**分组父子环检测**和**连线端口方向/存在性校验**，是很好的「外部数据防御性校验」范本。

```ts
handles?: { id: string; type: "source" | "target"; dataType: string | string[]; label?: string }[];
edges: { id: string; source: string; target: string; sourceHandle?: string; targetHandle?: string }[];
```

---

## 5. 侧边栏 / 属性面板 / 节点工具条的组织方式

**核心设计：没有全局属性面板。** 属性编辑全部在**节点自身的浮动浮层**里，每个节点插件自带 UI，宿主只提供插槽和壳。这是最值得借鉴的一点——插件自治，宿主不维护节点表单 schema。

### 工作区级：两面板切换 + 多画布实例常驻

**`apps/web/src/pages/workspace/index.vue#L3-L37`**

```vue
<canvasPanel :class="{ backgroundPanel: activePanel !== 'canvas' }"
  :inert="activePanel !== 'canvas'" :active="activePanel === 'canvas'" />
<keep-alive :max="1">
  <documentPanel v-if="activePanel === 'document'" ... />
</keep-alive>
<el-segmented :modelValue="activePanel" :options="panelOptions" @change="switchPanel" />
```

借鉴点：① 画布与文档面板用 `el-segmented` 切换，非激活面板用 `backgroundPanel` CSS 置底 + `inert` 禁用交互，**不卸载**；② 文档面板 `keep-alive` 保留编辑器状态。

**`apps/web/src/pages/workspace/panels/canvas/canvasHost.vue#L101-L107`** — 借鉴点：**每张打开的画布保留一个 `canvasPanel` 实例直到退出工作区**，避免切换画布时卸载正在跑的生成任务（注释写了已知上限：大量画布时应按任务引用回收空闲实例）。

```ts
if (!entry) {
  // ACT: 已打开的画布保留至退出工作区，避免卸载后台节点任务；大量画布时可按任务引用回收空闲实例。
  entry = { key: crypto.randomUUID(), fileName };
  entries.value = [...entries.value, entry];
}
```

### 画布列表侧边栏

**`apps/web/src/pages/workspace/panels/canvas/components/canvasMenu.vue#L2-L21`** — 借鉴点：用 VueFlow 的 **`<Panel position="top-left">`** 把「项目名 + 画布切换器」挂进画布坐标系之外；`el-popover` + `el-tree`（`lazy :load`）支持文件夹层级、搜索、内联重命名、右键菜单，画布列表本身不占独立侧边栏空间。

```vue
<panel class="canvasMenuPanel" position="top-left">
  <el-card class="canvasMenu">
    <el-popover v-model:visible="canvasListVisible" trigger="click" placement="bottom-start" :width="320">
      <el-tree :data="treeEntries" nodeKey="path" lazy :load="loadTreeNode"
        :currentNodeKey="activeCanvasId" highlightCurrent @nodeClick="selectEntry" />
    </el-popover>
  </el-card>
</panel>
```

**画布控制条** — `.../components/canvasControls.vue`（`<Panel>` + `MiniMap` + 缩放/吸附/显示边开关），`.../components/canvasViewportHint.vue`（视口外节点提示）。

### 节点工具条：骨架插槽 + 选中触发

**`packages/nodeScaffold/src/nodeSkeleton.vue#L28-L83`** — 这是「属性面板/工具条」的核心抽象，借鉴点：

1. **上下两个浮动插槽 `top` / `bottom`，通过 `v-model:topVisible` / `v-model:bottomVisible` 控制，默认隐藏、节点选中时才显示**；浮层用 `.nodrag .nopan .nowheel` + 事件 `.stop` 隔离，编辑表单不会拖动画布。
2. **`top` 未自定义时给一套默认媒体工具栏**（素材库 / 下载 / 全屏），并留 `topActions`、`topRightActions` 两个扩展插槽——图片生成节点就往里塞「局部重绘 / 打光 / 多角度 / 宫格切分」按钮（`packages/nodes/imageGenerationNode/src/index.vue#L13-L25`）。
3. **`bottom` 插槽承载属性编辑**：提示词输入、模型选择、参数表单（如 `packages/nodes/textNode/src/index.vue#L21-L45`）。

```vue
<div v-if="!readOnly && (topVisible && slotsVisible)" class="floatingSlot topSlot nodrag nopan nowheel"
  @pointerdown.stop @mousedown.stop @dblclick.stop @keydown.stop @contextmenu.stop>
  <slot name="top">
    <el-card class="mediaToolbar">
      <el-button ...>添加到素材库</el-button>
      <slot name="topActions" />
      <el-divider direction="vertical" />
      <slot name="topRightActions" />
      <el-button :icon="IconDownload" ...>下载</el-button>
    </el-card>
  </slot>
</div>
<div v-if="$slots.bottom && bottomVisible" class="floatingSlot bottomSlot nodrag nopan nowheel">
  <slot name="bottom" />
</div>
```

**右键菜单** — `nodeSkeleton.vue#L5-L27` 用 `el-dropdown trigger="contextmenu" virtualTriggering :virtualRef="menuAnchor"` 实现虚拟锚点右键菜单（复制/副本/删除/存素材库）。

### 框选浮动工具条

**`apps/web/src/pages/workspace/panels/canvas/components/selectionToolbar.vue#L16-L68`** — 借鉴点：**多选时才出现的浮动操作条**，聚合「水平/垂直/宫格排列、创建副本、打组、解组、分组背景色」，所有操作走统一的 `operate(mode)` 并受 `busy` 串行控制；配合 `.../selectionNodes.ts`、`.../arrangeSelection.ts`（dagre 布局）。

```vue
<el-button v-for="action in layoutActions" :key="action.mode" text :icon="action.icon"
  :disabled="!canArrangeSelection" @click="operate(action.mode)">{{ action.label }}</el-button>
<el-button text :icon="IconCopyPlus" :disabled="busy || disabled" @click="operate('duplicate')">创建副本</el-button>
<el-button text :icon="IconBoxMultiple" @click="operate('group')">打组</el-button>
<el-button text :icon="IconDeselect" :disabled="!hasGroup" @click="operate('ungroup')">解组</el-button>
```

**右键添加节点菜单** — `.../components/nodeMenu.vue#L28-L60`：`el-dropdown-menu` 用 `menuLevel` 做**多级菜单状态机**（`selection` / `arrange` / `actions` / `nodes`），从「拖线释放」也能打开同一菜单（`selectionHandle.vue`），把「从端口拖出后创建并连接节点」做成一条流畅路径。

**底部常驻工具条** — `apps/web/src/pages/workspace/index.vue#L39-L101`：添加节点、移动/抓手切换、搜索节点、帮助，独立于画布 `Panel`。

---

## 整体可借鉴的架构模式（速览）

| 做法 | 位置 |
|---|---|
| 节点 = 独立 UMD 插件，`window.toonflowNodes[name]` 动态注册，宿主用 `provide` 注入 Vue/VueFlow/Element Plus/three/文件能力，不重复打包 | `nodeScaffold/index.ts`、`loadNodeComponent.ts`、`readme.md#L500-L509` |
| 端口静态声明在 `defineOptions`，运行时复制进 `handles` ref，端口变化自动清理失效连线 | `useNode.ts#L29-L44`、`nodeSkeleton.vue#L645-L660` |
| 类型系统仿 ComfyUI + 共享 `validateConnection`，target-only 附加规则 | `connection.ts`、`nodeEvent.ts` |
| 数据流用 Vue `computed`/`watch` 拉取，边只是引用，无调度器 | `nodeInputs.ts`、`nodeEvent.ts` |
| 画布 = 一个带 `toonflowCanvas` 标记的 JSON，`toObject()` 直接落盘，串行防抖保存 | `canvasFiles.ts`、`index.vue#L699-L733`、`canvasFile.ts` |
| 无全局属性面板，属性/工具栏由节点插件通过骨架插槽自治 | `nodeSkeleton.vue` |
| 节点事件（`delete`/`save`/`copy`/`canConnect`/`input:*`/`output:*`）走共享注册表，删除前逐个 await 回调，失败则保留节点 | `nodeEvent.ts`、`readme.md#L304-L317` |

**需要提醒 delegating agent 的一点**：如果用户/上游问题是冲着「DAG 调度执行」来的，这个仓库**没有**该能力——它是「图编辑器 + 响应式数据引用 + 人工/Agent 逐节点触发」。若需要 DAG 执行，可借鉴的是它的 `validateConnection` 类型校验与 `getTargetValues` 依赖读取，再在其上加拓扑排序与执行队列。
