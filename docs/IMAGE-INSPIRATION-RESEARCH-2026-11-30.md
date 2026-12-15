# 美图灵感页调研与接入决定

## 用户目标与验收

系统增加独立的「美图」入口，集中保存用户从 X 收集的视觉参考，能查看图片、维护 X 来源和个人笔记，并可把选中的参考图带入 Harness 对话。首批导入本轮提供的 7 个附件；经 SHA-256 比对，其中两份相同，只保留 6 张独图。没有提供原帖链接的条目标记为待补来源，不猜测作者或 X 帖子。

验收结果：六张图在独立入口可浏览和放大；可补充标题、来源链接、标签和笔记；可导入本地图片并在重启后保留；最多选择四张图片并连同明确的视觉参考说明填入对话草稿。

## 外部调研证据摘要

检索词：`image inspiration library moodboard`、`style reference gallery upload reuse`、`reference images prompt workflow`。核对 Adobe Firefly 的参考图说明和 Midjourney 的 Style Reference 文档。

- **应该怎么做**：将图片收藏、筛选/查看和再次使用连成一条路径。Midjourney 支持从上传库选择并复用多张 Style Reference；Adobe 将 Reference 放在生成设置旁，支持上传自有图和调整影响强度。
- **如何做**：媒体引用和文字任务分开传递；界面明确所选图是风格参考，文字负责描述新的主体/任务。Midjourney 明确 Style Reference 传递颜色、质感、光线等整体风格，不传递人物/物体本身；Adobe 提供可调节的参考强度。
- **如何做好**：保存原图与来源信息，允许复用和移除；在转交 Harness 时说明只借鉴视觉语言，避免把“参考图已附加”误报成模型一定支持专门的风格权重。云章当前对话能传本地图片，但没有通用的 style-strength 参数，因此本期不展示不存在的强度控制。

来源：[Midjourney Style Reference](https://docs.midjourney.com/hc/en-us/articles/32180011136653-Style-Reference)、[Adobe Firefly reference images for styling](https://helpx.adobe.com/ca/firefly/web/work-with-images/generate-images/reference-images-for-styling.html)。

## GitHub 实现检索

检索词：`site:github.com open source moodboard image gallery React`、`image inspiration library local-first`、`moodboard save tags notes source URL`。查看了 [fegbewunmi/moodboard-builder](https://github.com/fegbewunmi/moodboard-builder)、[algrifff/moodboard](https://github.com/algrifff/moodboard) 和 [dorPx/taste-library](https://github.com/dorPx/taste-library) 的仓库首页与文件清单。前两者是独立 moodboard/无限画布产品，后一项依赖 Next.js 与模型服务；没有找到与云章当前引用协议匹配、且许可和维护状况足以直接复用的实现。本期仅借鉴“收藏—浏览—复用”交互，不复制代码，不加依赖。

## 云章现有能力与接入决定

- 当前主壳已有独立「灵感」入口，但 `LiveInspirationPage` 是提示词库和热点素材页，没有图片收藏工作流。
- `upload_image_base64` 已把图片保存到云章数据目录；`local_prompts.rs` 提供小型 JSON 文件原子写入模式。
- `ChatView` 已接收本地路径图片作为草稿附件，`referenceSetPrefill` 最多接入 4 张；因此新页不自建 Harness 任务或第二套图片上传协议。
- 复用现有 React/Tailwind、图片上传 RPC、数据目录 JSON 存储与对话引用状态；新增侧栏入口和轻量本地收藏记录。X 来源 URL 可后补，仅链接到用户填写的来源；不抓取 X，也不推断来源。
- 首批内置图片转为高质量 WebP，保留原始比例；被选为 Harness 引用时再通过现有上传 RPC 落入数据目录，取得真实本地路径。

## 范围边界

本期交付图片收藏、来源/笔记编辑、本地导入、放大预览和带图进入 Harness 草稿。参考图作为对话附件交给已配置模型；具体风格遵循程度取决于模型与生成服务。没有原帖 URL 的图片仍保留为用户本地提供的素材。
