# 模型服务后端修复调研（2026-11-26）

## 用户目标与验收

当前由另一位开发者负责前端。本轮只修复云章模型服务后端的真实缺口：保存为视频类型的 Provider 后，重读仍是 `kind=video`，可被现有视频服务解析器识别；不能误设为对话默认或出图服务。文本会话及视频会话的侧栏缩略图表现属于前端职责，后端已通过消息 `media[].kind/status/filePath` 暴露判断素材类型所需的数据；纯文本消息自然没有媒体缩略图。

## 公开资料

- [OpenAI List models API](https://developers.openai.com/api/reference/resources/models/methods/list)：`/v1/models` 目录返回模型标识 `id` 等基础元数据，不保证它能承担哪种媒体任务。结论：不能由通用模型目录推断视频能力，应用需保存并验证自己的 Provider 类型。
- [Open WebUI 视频生成连接文档](https://docs.openwebui.com/features/chat-conversations/image-generation-and-editing/video-generation/)：视频生成采用单独的视频连接、模型 ID、连接验证与异步状态轮询。结论：视频能力应与通用聊天/图片服务分开路由，并保留明确类型。

## GitHub 实现参考

- [Open WebUI `routers/openai.py`](https://github.com/open-webui/open-webui/blob/main/backend/open_webui/routers/openai.py)：按已配置连接获取上游模型，再把模型关联回对应连接索引，调用时使用该连接路由。仅借鉴“能力路由必须依据本地连接配置”的做法，不复制其多用户服务端实现。
- 未引入代码、依赖或资产；本轮改动是云章现有 Provider 枚举归一化缺陷修复。

## 云章实现与决定

- `apps/studio/src-tauri/src/models.rs` 已有 Provider CRUD、密钥系统凭据保护、目录拉取、连接探测，以及 `video_service()` 对 `kind == "video"` 的选择逻辑。
- Tauri IPC 与 HTTP Bridge 都调用同一 `models::save()`。但保存归一化只保留 `image/edit/speech`，其它类型都改写成 `chat`，导致 `video_service()` 永远无法通过该保存入口取得视频 Provider。
- 决定：允许持久化 `video` 类型；继续只允许 `chat` 作为对话默认，视频 Provider 不进入 image 路由；不新增数据库、RPC、依赖或第二套 Provider 表。

## 追加发现：多组视频 Provider 的默认选择

- 第一次修复后，多个 `kind=video` 服务仍由 `video_service()` 按数组顺序选第一个有密钥的服务；设置中没有持久化的视频默认项。这样用户无法稳定指定 SVD-XT、Muse 或其他视频连接，Provider 顺序变化也会改变实际路由。
- Open WebUI 的[视频连接文档](https://docs.openwebui.com/features/chat-conversations/image-generation-and-editing/video-generation/)明确区分视频连接和默认视频模型；GitHub 的连接路由会把模型映射回具体 provider connection。云章本地已有同构的 `imageId` + `set_image_provider()`。
- 决定：新增向后兼容的 `videoId` 存储字段和 `set_video_provider` 服务端命令；首次保存视频 Provider 时自动选中第一组；删除当前选中组后回退到下一组；已选组密钥缺失时像图片服务一样回退到其他可用视频组。`videoId` 不影响 chat、image、speech 路由。Tauri 和 HTTP Bridge 共用这项后端逻辑，前端后续调用即可。

## 验证

- Rust 单测覆盖：`video` 类型保存/读取不变、视频默认服务可选/删除后回退/无密钥回退、不会自动成为默认对话或出图服务、不能被设为默认对话或出图服务；不调用真实媒体服务。
- `cargo check --manifest-path apps/studio/src-tauri/Cargo.toml --bin saios_server` 与 `cargo build --manifest-path apps/studio/src-tauri/Cargo.toml --bin saios_server` 通过（Rust crate 存在既有 warning）。
- `node apps/studio/scripts/model-provider-api-acceptance.mjs` 通过：隔离临时数据根中的真实 Rust HTTP Bridge 验证新增 RPC、`videoId` 持久选择、类型拒绝、删除回退；不启动桌面端、不调用外部模型/媒体服务。
- 按 AGENTS.md，在用户明确允许控制电脑之前，不做桌面/浏览器点击验收。

## 前端对接契约

- `model_providers` 返回 `videoId`；新增/编辑第一组视频服务后会自动选择，后续新增服务不覆盖用户选择。
- 用户在前端切换视频服务时调用 `set_video_provider({ id })`；成功响应仍是 Provider 状态视图，可用其中 `videoId` 更新 UI。
- 服务端只允许 `kind=video` 成为视频选择；已有选择缺密钥时运行路由会回退到第一组有密钥的视频服务，删除所选服务后会持久回退到下一组。
- 这次后端没有做添加模型弹窗、列表滚动、聊天列表封面等 UI 改动；消息已经通过 `media[].kind/status/filePath` 暴露图片或视频引用，纯文本消息不应伪造图片封面。
