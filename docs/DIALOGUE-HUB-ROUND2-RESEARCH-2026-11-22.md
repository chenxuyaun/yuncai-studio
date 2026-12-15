# 对话中枢第二轮：对象级接入调研与接入表（2026-11-22）

> 面向 A–H 剩余接入。先给结论与来源，再按模块实施；无界面验证止于 API，窗口点验等用户「可以控制电脑」。

## 1. 公开资料结论

| 主题 | 结论 | 来源 |
| --- | --- | --- |
| 对象级编辑 | 每个设计对象要有稳定 ID + 对象级版本指针，才能只回滚/只改一个对象而不动同层其他对象；基线用「对象 ID + 版本」而非数组序号。 | [Object level selective undo（专利，对象级树与版本指针）](https://patents.justia.com/patent/20240403542) |
| 蒙版语义 | 不同上游对蒙版黑白/透明语义相反：diffusers 约定白色=重绘，OpenAI edits 约定透明=可编辑。适配层必须显式声明并统一成一种语义，再按上游翻转。 | [InferHub 蒙版约定说明](https://github.com/dev-art-solutions/inferhub/blob/072739d3256ac771479446d2e5aeb2f7cbf6552d/.claude/release-notes-v3.18.0.md)、[Replicate inpainting 字段（white=replace/black=keep）](https://replicate.com/aiunivers/utopianpony-inpainting/versions/d68201f06edae6dae4392500ecc7b59537fd14ddd2bae42d058585b5b2070754/api) |
| 蒙版边界 | 硬边蒙版会在重绘结果边缘留可见接缝，产品上应提示「前景边缘留一点羽化」或直接按上游建议处理。 | [AI image editing sharp edges](https://github.com/omer-metin/skills-for-antigravity/blob/e8dcf4e8737921a10088bd5c9eb65e81f74c051f/skills/ai-image-editing/references/sharp_edges.md) |
| 异步结果回填 | 提交时由客户端生成幂等键，服务端对 (thread, key) 建唯一记录；响应丢失后用同一键查回同一 task id，不重复下单。 | [异步任务、幂等键与状态机设计](https://cloud.tencent.com.cn/developer/article/2789976)、[AI 音频任务幂等](https://sonilo.com/blog/guides/prevent-duplicate-ai-audio-api-jobs) |
| 分页图片渲染 | 页级导出应把「页 → 分格 → 素材」作为一次渲染规格，输出页 PNG 与 sidecar（格序/来源），便于复核与重开。 | [plakat comic render_spec](https://docs.rs/plakat/latest/plakat/comic/render/fn.render_spec.html)、[takumi Rust 渲染引擎](https://github.com/kravetsone/skills/blob/c1167f2bc29679df2e689785e59729d0dbf1a212/takumi/SKILL.md) |
| 三视图 | 先锁一份角色 profile（身份/服装/配色），首图作为后续参考图，再生成正/侧/背；每次生成都复用同一 profile，避免脸部漂移。 | 本地参考 [explame/character-turnaround-sheets](explame/character-turnaround-sheets/README.md)（MIT，Python 无依赖 prompt builder，16:9 turnaround：正面/四分之三/侧面/背面 + 2×2 脸部） |

选型：不引入第三方 agent/渲染框架。沿用云章已有的工具注册表、审批票据、幂等台账、写后重读与对账；图像仍走现有 `submit_job_of` 队列（已支持 `source_image` 与 `mask_image`）；页级图片用本机 `image` crate 合成（视频导出已依赖本机 ffmpeg，可作文字叠加后备）。

## 2. 共用契约（本轮先定，避免各模块各写一套）

1. **对象引用**：`{ projectId, workKey, objectKind, objectId, versionToken }`。`workKey` 仍是 `medium:id`；`objectKind` ∈ `chapter|character-state|revision|layer|shot|clip|panel|bar-range|character-angle`；序号只用于让用户选，落库只认 ID。
2. **基线**：写工具一律带 `baseVersion`（作品级版本 + 目标对象级哈希）。执行时重新计算，不一致即拒写并提示重新预览。
3. **预览**：票据 `diffPreview` 用人话写清「项目 / 作品 / 对象 + 改前 → 改后 + 保留什么」；页级/格级导出写清页数、格序、尺寸、目标路径。
4. **产物**：`DialogueArtifactRef` 增加可选的 `objectKind/objectId/objectLabel`，前端按对象定位深链（书→章、视频→镜、漫画→格、图像→图层）。
5. **异步**：提交即记 `external_job_id`；确认回填前必须按真实 job id 从 `job_store` 对账；源版本变化则拒绝回填并要求重新确认。

## 3. 接入表

| 模块 | 用户目标 | 复用点 | 缺口 | 本轮交付 | 验证 |
| --- | --- | --- | --- | --- | --- |
| A 精确定位 | 「打开这本书第 2 章的修订稿」「定位这个视频第 3 镜」 | `list_all_works_internal`、`scoped_works_for_project`、各领域存储 | 无对象级解析与深链 | 只读工具 `locate_work_object`；引用带对象坐标；前端按章/镜/格/图层打开 | 两项目同名作品、调序后重开、目标被删、同名段落歧义 |
| B 小说大纲/续写/改写 | 「接着这一章写一段」「把选中的第二段改得更紧凑」 | `novel_list`/`novel_save`、正史构造、审校任务账本 | 对话只有新增章节 | 任务型 `novel_continue`/`novel_rewrite`/`novel_outline` + 写工具；锚点唯一性校验、原文保留为版本 | 预览→确认→章节重读；重复段落歧义；确认前正文变化；可重开 |
| C 图片蒙版/导出 | 「只修改蒙版里这一块」「导出当前版本 PNG」 | `submit_job_of`（mask_image）、`design_db` 版本、画布蒙版组件 | 无对象级蒙版工具与后端导出 | 蒙版参数校验与提案 → 队列 → 按 job id 回填图层；PNG 导出（图像/形状图层，文字给出可执行后续） | 蒙版尺寸/黑白语义、源版本、其他图层不变；导出文件可读 |
| D 视频镜头/素材 | 「第 3 镜调到第 1 镜后，时长 4 秒」「用这张图替换第 2 镜」 | `VideoProjectRecord.shots`（含 id/duration/keyframePath）、渲染任务 | 无镜头级写工具 | `update_video_shots`：定位/重排/改时长/替换关键帧，预览前后与总时长 | 重开时间线、其他镜不变、素材来源与文件校验、失效目标 |
| E 漫画分格/分页 | 「重画第 2 页第 3 格」「把前两页导出为图片」 | 漫画工程、`submit_job_of`、作品链接 | 无单格生成、无页级图片导出 | 单格生成任务（绑定 comic/panel/base）+ 页级 PNG 合成（image crate） | 格 ID 精确、其他格不变、队列对账、页文件可读 |
| F 音乐段落 | 「副歌前两小节改得更轻快」 | `MusicTrack.notes/bpm`、`export_music_wav` | 无段落定位 | 4/4 一小节=4 音符的确定性小节模型 + 可选段落标注；`update_music_section` 只改目标小节 | 段落外音符/BPM 不变、时长变化预览、可重开 |
| G 角色头像/三视图 | 「生成头像」「正侧背三视图」「用角色卡做全身插画」 | 角色卡 `avatarPath/turnaroundPath`、生图队列、图象交接 | 无图像生成入口 | 角色绑定的图像任务（avatar/turnaround/illustration），确认后挂回角色资产；三视图记录各角度产物 | 源设定不变、任务对账、产物可找回、跨项目同名角色隔离 |
| H 素材/历史检索 | 「最近的参考图，只看已归档」「三周前的手绘图并打开」 | `search_project_materials`、作品索引 | 无类型筛选/分页/时间排序 | 查询参数扩展（mediums/archived/since/limit/cursor）+ 稳定排序 + 下一页提示 | 跨页、同名、空结果、越权素材 |

## 4. 实施顺序与边界

1. 先落 A（所有模块共用对象解析）与 H（只读、低风险），再 B、D、F（纯领域数据写入），最后 C、E、G（依赖图像队列/渲染）。
2. 真实付费图像/媒体服务只在既有授权与预算内调用；无界面验收用确定性上游，真实服务单独标注。
3. 旧的 `clips` 时间线保留兼容：D 以 `shots` 为准（工作室镜头板与按镜渲染都读它），`clips` 仍按原逻辑参与工程级渲染。
4. 任何一步拿不到目标对象都返回可选清单（带 ID + 人话路径），不靠猜序号写入。
