use super::*;

// ── 工具注册表（显式白名单 + Schema 契约） ────────────────────────────────

pub fn tool_registry() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: "search_project_materials".to_owned(),
            title: "检索项目资料".to_owned(),
            description: "在当前绑定项目内检索小说、漫画、图像、视频、音乐、角色与知识资料，返回带来源位置的引用。".to_owned(),
            media_scope: "all".to_owned(),
            read_only: true,
            cost_hint: "免费 / 本地只读".to_owned(),
            cancellable: false,
            requires_approval: false,
            error_category: "context_isolation_or_not_found".to_owned(),
            recoverable_behavior: "绑定或切换正确项目后重试，无匹配时诚实报告".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "query"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "query": { "type": "string", "minLength": 1, "maxLength": 500 },
                    "medium": { "type": "string" },
                    "mediums": { "type": "array", "items": { "type": "string" } },
                    "archivedOnly": { "type": "boolean" },
                    "sinceDays": { "type": "integer", "minimum": 0, "maximum": 3650 },
                    "untilDays": { "type": "integer", "minimum": 0, "maximum": 3650 },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 50 },
                    "cursor": { "type": "string" },
                    "sort": { "type": "string", "enum": ["recent", "title"] }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "hits": { "type": "array" }, "citations": { "type": "array" } }
            }),
        },
        ToolSpec {
            name: "inspect_work_summary".to_owned(),
            title: "读取作品摘要".to_owned(),
            description: "读取当前项目下指定作品（小说章节、漫画分格完成度、视频分镜、音乐音符、设计工程）的结构摘要。".to_owned(),
            media_scope: "novel|comic|image-studio|video-project|music|character".to_owned(),
            read_only: true,
            cost_hint: "免费 / 本地只读".to_owned(),
            cancellable: false,
            requires_approval: false,
            error_category: "permission_denied_or_missing_work".to_owned(),
            recoverable_behavior: "核对 workKey 归属当前项目后重试".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string" }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "summary": { "type": "string" }, "metrics": { "type": "object" } }
            }),
        },
        ToolSpec {
            name: "list_project_characters_assets".to_owned(),
            title: "查看项目角色与素材".to_owned(),
            description: "列出当前绑定项目关联的角色卡、风格集合与 CAS 素材元数据。".to_owned(),
            media_scope: "character|knowledge|image-studio".to_owned(),
            read_only: true,
            cost_hint: "免费 / 本地只读".to_owned(),
            cancellable: false,
            requires_approval: false,
            error_category: "context_missing".to_owned(),
            recoverable_behavior: "先选择项目后再查询".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId"],
                "properties": { "projectId": { "type": "string", "minLength": 1 } }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "characters": { "type": "array" }, "assets": { "type": "array" } }
            }),
        },
        ToolSpec {
            name: "locate_work_object".to_owned(),
            title: "定位作品内部对象".to_owned(),
            description: "按自然语言在当前项目内定位书与章节、图像工程与图层、视频工程与镜头/片段、漫画分格、音乐小节与作品版本，返回稳定 ID、人话路径和版本基线。".to_owned(),
            media_scope: "novel|comic|image-studio|video-project|music|character".to_owned(),
            read_only: true,
            cost_hint: "免费 / 本地只读".to_owned(),
            cancellable: false,
            requires_approval: false,
            error_category: "context_isolation_or_not_found".to_owned(),
            recoverable_behavior: "同名或多候选时返回可点选项；目标被删除时如实报告".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "query"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "query": { "type": "string", "minLength": 1, "maxLength": 500 },
                    "workKey": { "type": "string" },
                    "medium": {
                        "type": "string",
                        "enum": ["novel", "comic", "video-project", "image-studio", "music", "character", "drawing", "image", "knowledge"]
                    },
                    "objectKind": {
                        "type": "string",
                        "enum": ["chapter", "revision", "layer", "shot", "clip", "panel", "version", "track", "character"]
                    }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": {
                    "resolved": { "type": "boolean" },
                    "path": { "type": "string" },
                    "matches": { "type": "array" }
                }
            }),
        },
        ToolSpec {
            name: "check_task_status".to_owned(),
            title: "查询任务与运行状态".to_owned(),
            description: "查询本地内核任务、图像队列与 Harness 运行状态及最近检查点。".to_owned(),
            media_scope: "task".to_owned(),
            read_only: true,
            cost_hint: "免费 / 本地只读".to_owned(),
            cancellable: false,
            requires_approval: false,
            error_category: "store_read_error".to_owned(),
            recoverable_behavior: "刷新并查看任务中心".to_owned(),
            input_schema: json!({
                "type": "object",
                "properties": { "projectId": { "type": "string" } }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "tasks": { "type": "array" } }
            }),
        },
        ToolSpec {
            name: "verify_work_reopenable".to_owned(),
            title: "核验作品可重新打开".to_owned(),
            description: "从持久化存储重新加载指定作品并验证其完整性与版本基线。".to_owned(),
            media_scope: "all".to_owned(),
            read_only: true,
            cost_hint: "免费 / 本地校验".to_owned(),
            cancellable: false,
            requires_approval: false,
            error_category: "verification_failed".to_owned(),
            recoverable_behavior: "检查存储写入错误或从最近版本恢复".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "workKey"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string", "minLength": 3 }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "reopenable": { "type": "boolean" }, "versionToken": { "type": "string" } }
            }),
        },
        ToolSpec {
            name: "create_novel_chapter_draft".to_owned(),
            title: "创建小说章节草稿".to_owned(),
            description: "为绑定项目下的小说新增章节草稿或修订版本，不静默覆盖已确认章节正文。".to_owned(),
            media_scope: "novel".to_owned(),
            read_only: false,
            cost_hint: "本地写入（需用户确认）".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "version_conflict_or_permission".to_owned(),
            recoverable_behavior: "发生版本冲突时保留原内容并重新生成审批单".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "workKey", "chapterTitle", "content"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string", "minLength": 1 },
                    "chapterTitle": { "type": "string", "minLength": 1, "maxLength": 120 },
                    "content": { "type": "string", "minLength": 1, "maxLength": 20000 }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "bookId": { "type": "string" }, "chapterId": { "type": "string" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "continue_novel_chapter".to_owned(),
            title: "续写小说章节".to_owned(),
            description: "把新正文追加到指定章节末尾，保留原文与未选内容，并把续写前正文存为版本记录；需人工确认。".to_owned(),
            media_scope: "novel".to_owned(),
            read_only: false,
            cost_hint: "本地写入（需用户确认）".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "version_conflict_or_missing_chapter".to_owned(),
            recoverable_behavior: "章节正文或正史变化时保留原稿并提示重新预览".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "workKey", "bookId", "chapterId", "baseHash", "canonHash", "addedText"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string", "minLength": 1 },
                    "bookId": { "type": "string", "minLength": 1 },
                    "chapterId": { "type": "string", "minLength": 1 },
                    "baseHash": { "type": "string", "minLength": 1 },
                    "canonHash": { "type": "string", "minLength": 1 },
                    "addedText": { "type": "string", "minLength": 1, "maxLength": 8000 },
                    "objectKind": { "type": "string", "enum": ["chapter"] },
                    "objectId": { "type": "string" },
                    "objectParentId": { "type": "string" },
                    "objectLabel": { "type": "string" }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "bookId": { "type": "string" }, "chapterId": { "type": "string" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "rewrite_novel_selection".to_owned(),
            title: "改写小说选中段落".to_owned(),
            description: "只替换指定段落的内容，保留同章其他段落与未选内容，并把改写前正文存为版本记录；需人工确认。".to_owned(),
            media_scope: "novel".to_owned(),
            read_only: false,
            cost_hint: "本地写入（需用户确认）".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "version_conflict_or_anchor_mismatch".to_owned(),
            recoverable_behavior: "段落锚点或正文基线变化时保留原稿并提示重新选择".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "workKey", "bookId", "chapterId", "baseHash", "canonHash", "paragraphIndex", "originalText", "rewrittenText"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string", "minLength": 1 },
                    "bookId": { "type": "string", "minLength": 1 },
                    "chapterId": { "type": "string", "minLength": 1 },
                    "baseHash": { "type": "string", "minLength": 1 },
                    "canonHash": { "type": "string", "minLength": 1 },
                    "paragraphIndex": { "type": "integer", "minimum": 0, "maximum": 1000 },
                    "originalText": { "type": "string", "minLength": 1, "maxLength": 8000 },
                    "rewrittenText": { "type": "string", "minLength": 1, "maxLength": 8000 },
                    "objectKind": { "type": "string", "enum": ["chapter"] },
                    "objectId": { "type": "string" },
                    "objectParentId": { "type": "string" },
                    "objectLabel": { "type": "string" }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "bookId": { "type": "string" }, "chapterId": { "type": "string" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "create_novel_outline_draft".to_owned(),
            title: "新建小说大纲草稿".to_owned(),
            description: "为绑定小说新增一章大纲草稿（标题 + 大纲 + 节拍），不改动已有章节正文；需人工确认。".to_owned(),
            media_scope: "novel".to_owned(),
            read_only: false,
            cost_hint: "本地写入（需用户确认）".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "invalid_params_or_missing_work".to_owned(),
            recoverable_behavior: "保留原书并提示重新发起".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "workKey", "bookId", "title", "outline"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string", "minLength": 1 },
                    "bookId": { "type": "string", "minLength": 1 },
                    "title": { "type": "string", "minLength": 1, "maxLength": 120 },
                    "outline": { "type": "string", "minLength": 1, "maxLength": 4000 },
                    "beats": { "type": "array", "items": { "type": "string" } },
                    "objectKind": { "type": "string", "enum": ["chapter"] },
                    "objectId": { "type": "string" },
                    "objectParentId": { "type": "string" },
                    "objectLabel": { "type": "string" }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "bookId": { "type": "string" }, "chapterId": { "type": "string" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "generate_character_image".to_owned(),
            title: "生成角色头像/三视图/插画".to_owned(),
            description: "绑定角色卡与设定版本，按参考图提交头像、正侧背三视图或全身插画生图任务；保留源设定，记录真实任务 ID。".to_owned(),
            media_scope: "character".to_owned(),
            read_only: false,
            cost_hint: "按生图模型配额计费 / 异步 Worker 任务".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "version_conflict_or_invalid_character".to_owned(),
            recoverable_behavior: "角色设定变化时保留原卡并提示重新预览".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "workKey", "cardVersion", "outputType", "prompt", "ratio", "longEdge"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string", "minLength": 1 },
                    "cardVersion": { "type": "string", "minLength": 1 },
                    "outputType": { "type": "string", "enum": ["avatar", "turnaround", "illustration"] },
                    "prompt": { "type": "string", "minLength": 1, "maxLength": 2000 },
                    "ratio": { "type": "string" },
                    "longEdge": { "type": "integer", "minimum": 256, "maximum": 4096 }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "jobId": { "type": "string" }, "characterId": { "type": "string" }, "outputType": { "type": "string" } }
            }),
        },
        ToolSpec {
            name: "export_comic_pages".to_owned(),
            title: "导出漫画分页图片".to_owned(),
            description: "按分页与格序把漫画合成为页面 PNG（含分格画面/占位与对白），保存并核验文件可读；需人工确认。".to_owned(),
            media_scope: "comic".to_owned(),
            read_only: false,
            cost_hint: "免费 / 本地图片合成".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "version_conflict_or_invalid_page".to_owned(),
            recoverable_behavior: "版本变化或页码越界时保留漫画并提示重新预览".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "workKey", "comicHash", "pages"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string", "minLength": 1 },
                    "comicHash": { "type": "string", "minLength": 1 },
                    "pages": { "type": "array", "items": { "type": "integer", "minimum": 1, "maximum": 1000 } },
                    "panelsPerPage": { "type": "integer", "minimum": 1, "maximum": 9 }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "files": { "type": "array" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "generate_comic_panel_image".to_owned(),
            title: "漫画单格出图/重绘".to_owned(),
            description: "按漫画工程、分格 ID 与工程基线提交单格生图任务，保留其他格；异步任务用真实 job ID 对账。".to_owned(),
            media_scope: "comic".to_owned(),
            read_only: false,
            cost_hint: "按生图模型配额计费 / 异步 Worker 任务".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "version_conflict_or_invalid_panel".to_owned(),
            recoverable_behavior: "分格或工程变化时保留漫画并提示重新确认".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "workKey", "comicHash", "panelId", "prompt", "ratio", "longEdge"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string", "minLength": 1 },
                    "comicHash": { "type": "string", "minLength": 1 },
                    "panelId": { "type": "string", "minLength": 1 },
                    "prompt": { "type": "string", "minLength": 1, "maxLength": 2000 },
                    "ratio": { "type": "string" },
                    "longEdge": { "type": "integer", "minimum": 256, "maximum": 4096 }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "jobId": { "type": "string" }, "panelId": { "type": "string" } }
            }),
        },
        ToolSpec {
            name: "export_comic_storyboard".to_owned(),
            title: "导出漫画分镜".to_owned(),
            description: "把绑定漫画的标题与所有分格（镜头/描述/对白）导出为 Markdown 文件；需人工确认。".to_owned(),
            media_scope: "comic".to_owned(),
            read_only: false,
            cost_hint: "免费 / 本地文本导出".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "missing_work".to_owned(),
            recoverable_behavior: "保留漫画工程并提示重试".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "workKey"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string", "minLength": 1 }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "path": { "type": "string" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "update_comic_panel".to_owned(),
            title: "修改漫画单格内容".to_owned(),
            description: "只修改指定分格的镜头/描述/对白，保留其他分格与已生成画面；需人工确认。".to_owned(),
            media_scope: "comic".to_owned(),
            read_only: false,
            cost_hint: "免费 / 本地漫画写入".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "version_conflict_or_missing_panel".to_owned(),
            recoverable_behavior: "分格变化时保留原漫画并提示重新发起".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "workKey", "panelId", "comicHash"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string", "minLength": 1 },
                    "panelId": { "type": "string", "minLength": 1 },
                    "comicHash": { "type": "string", "minLength": 1 },
                    "shot": { "type": "string", "maxLength": 120 },
                    "description": { "type": "string", "maxLength": 1000 },
                    "dialogue": { "type": "string", "maxLength": 1000 },
                    "prompt": { "type": "string", "maxLength": 2000 }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "panelId": { "type": "string" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "create_comic_storyboard_draft".to_owned(),
            title: "创建漫画分格草稿".to_owned(),
            description: "为绑定项目下的漫画新增分格草稿，保留既有分格与已生成画面。".to_owned(),
            media_scope: "comic".to_owned(),
            read_only: false,
            cost_hint: "本地写入（需用户确认）".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "version_conflict_or_permission".to_owned(),
            recoverable_behavior: "保留原漫画分格并提示重新确认".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "workKey", "shot", "description"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string", "minLength": 1 },
                    "shot": { "type": "string", "minLength": 1, "maxLength": 120 },
                    "description": { "type": "string", "minLength": 1, "maxLength": 1000 }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "comicId": { "type": "string" }, "panelId": { "type": "string" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "add_design_shape_node".to_owned(),
            title: "在设计工程添加形状图层".to_owned(),
            description: "向绑定设计工程追加一个矩形/椭圆/线条图层，保留其他图层并生成版本快照；需人工确认。".to_owned(),
            media_scope: "image-studio".to_owned(),
            read_only: false,
            cost_hint: "免费 / 本地图层写入".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "version_conflict_or_invalid_doc".to_owned(),
            recoverable_behavior: "工程变化时保留原工程并提示重新生成".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "workKey", "docHash"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string", "minLength": 1 },
                    "docHash": { "type": "string", "minLength": 1 },
                    "shapeKind": { "type": "string", "enum": ["rect", "ellipse", "line"] },
                    "fill": { "type": "string", "minLength": 4, "maxLength": 32 },
                    "x": { "type": "number" },
                    "y": { "type": "number" },
                    "width": { "type": "number", "minimum": 1 },
                    "height": { "type": "number", "minimum": 1 },
                    "cornerRadius": { "type": "number", "minimum": 0 },
                    "stroke": { "type": "string", "maxLength": 32 },
                    "strokeWidth": { "type": "number", "minimum": 0 }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "nodeId": { "type": "string" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "add_design_text_node".to_owned(),
            title: "在设计工程添加文字图层".to_owned(),
            description: "向绑定设计工程追加一个文字图层（不删除或改动其他图层），保存并生成版本快照；需人工确认。".to_owned(),
            media_scope: "image-studio".to_owned(),
            read_only: false,
            cost_hint: "免费 / 本地图层写入".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "version_conflict_or_invalid_doc".to_owned(),
            recoverable_behavior: "工程变化时保留原工程并提示重新生成".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "workKey", "text", "docHash"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string", "minLength": 1 },
                    "text": { "type": "string", "minLength": 1, "maxLength": 500 },
                    "docHash": { "type": "string", "minLength": 1 },
                    "x": { "type": "number" },
                    "y": { "type": "number" },
                    "width": { "type": "number", "minimum": 1 },
                    "height": { "type": "number", "minimum": 1 },
                    "fontSize": { "type": "number", "minimum": 6, "maximum": 512 },
                    "color": { "type": "string", "minLength": 4, "maxLength": 32 }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "nodeId": { "type": "string" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "create_design_snapshot".to_owned(),
            title: "保存设计工程版本快照".to_owned(),
            description: "为绑定项目下的图像/设计工程创建命名版本快照，便于对比与回滚。".to_owned(),
            media_scope: "image-studio".to_owned(),
            read_only: false,
            cost_hint: "本地写入（需用户确认）".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "version_conflict_or_missing_doc".to_owned(),
            recoverable_behavior: "保留原工程并重新确认".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "workKey", "label"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string", "minLength": 1 },
                    "label": { "type": "string", "minLength": 1, "maxLength": 120 }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "versionId": { "type": "string" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "update_character_card_draft".to_owned(),
            title: "补充角色设定草稿".to_owned(),
            description: "为绑定项目下的角色卡追加设定备注，不覆盖既有核心字段。".to_owned(),
            media_scope: "character".to_owned(),
            read_only: false,
            cost_hint: "本地写入（需用户确认）".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "version_conflict_or_permission".to_owned(),
            recoverable_behavior: "保留原角色卡并提示重新确认".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "workKey", "note"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string", "minLength": 1 },
                    "note": { "type": "string", "minLength": 1, "maxLength": 1000 }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "characterId": { "type": "string" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "apply_completed_image_results".to_owned(),
            title: "批量回填已完成的生图任务".to_owned(),
            description: "一次确认后，把所有已完成且仍绑定作品的生图任务按目标回填；失败的逐个报告，不重复写入。".to_owned(),
            media_scope: "image-studio".to_owned(),
            read_only: false,
            cost_hint: "免费 / 本地资产入库".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "no_completed_jobs_or_version_conflict".to_owned(),
            recoverable_behavior: "部分失败时保留未回填绑定并逐项报告".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string" }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "applied": { "type": "integer" }, "failed": { "type": "integer" } }
            }),
        },
        ToolSpec {
            name: "apply_design_image_result".to_owned(),
            title: "回填图层重绘结果".to_owned(),
            description: "按真实 job ID 取回局部重绘结果，校验图层与任务绑定后回填到指定图层并生成版本快照；其他图层不动。".to_owned(),
            media_scope: "image-studio".to_owned(),
            read_only: false,
            cost_hint: "免费 / 本地资产入库".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "job_not_ready_or_version_conflict".to_owned(),
            recoverable_behavior: "任务未完成时保留绑定等待；版本变化时拒绝回填".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "workKey", "layerId", "layerHash", "jobId"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string", "minLength": 1 },
                    "layerId": { "type": "string", "minLength": 1 },
                    "layerHash": { "type": "string", "minLength": 1 },
                    "jobId": { "type": "string", "minLength": 1 }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "layerId": { "type": "string" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "apply_comic_panel_result".to_owned(),
            title: "回填漫画分格出图结果".to_owned(),
            description: "按真实 job ID 取回单格出图结果，校验 comic/panel/基线后回填该格；其他格保持原样。".to_owned(),
            media_scope: "comic".to_owned(),
            read_only: false,
            cost_hint: "免费 / 本地资产入库".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "job_not_ready_or_version_conflict".to_owned(),
            recoverable_behavior: "任务未完成时等待；源版本变化时拒绝回填".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "workKey", "panelId", "baseComicHash", "jobId"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string", "minLength": 1 },
                    "panelId": { "type": "string", "minLength": 1 },
                    "baseComicHash": { "type": "string", "minLength": 1 },
                    "jobId": { "type": "string", "minLength": 1 }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "panelId": { "type": "string" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "apply_character_image_result".to_owned(),
            title: "回填角色图像结果".to_owned(),
            description: "按真实 job ID 取回角色头像/三视图/插画结果：头像与三视图挂回角色卡，插画生成可编辑图像工程；校验设定版本。".to_owned(),
            media_scope: "character".to_owned(),
            read_only: false,
            cost_hint: "免费 / 本地资产入库".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "job_not_ready_or_version_conflict".to_owned(),
            recoverable_behavior: "任务未完成时等待；角色设定变化时拒绝回填".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "workKey", "cardVersion", "jobId", "outputType"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string", "minLength": 1 },
                    "cardVersion": { "type": "string", "minLength": 1 },
                    "jobId": { "type": "string", "minLength": 1 },
                    "outputType": { "type": "string", "enum": ["avatar", "turnaround", "illustration"] }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "characterId": { "type": "string" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "edit_design_image_region".to_owned(),
            title: "图片图层局部重绘".to_owned(),
            description: "按选定图层与蒙版提交局部重绘：白色=重绘、黑色=保留；锁住图层与源图版本，其他图层不动。".to_owned(),
            media_scope: "image-studio".to_owned(),
            read_only: false,
            cost_hint: "按生图模型配额计费 / 异步 Worker 任务".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "invalid_mask_or_version_conflict".to_owned(),
            recoverable_behavior: "蒙版尺寸/语义不符时保留工程并提示重新框选".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "workKey", "layerId", "layerHash", "maskPath", "prompt", "ratio", "longEdge"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string", "minLength": 1 },
                    "layerId": { "type": "string", "minLength": 1 },
                    "layerHash": { "type": "string", "minLength": 1 },
                    "maskPath": { "type": "string", "minLength": 1 },
                    "prompt": { "type": "string", "minLength": 1, "maxLength": 1000 },
                    "ratio": { "type": "string" },
                    "longEdge": { "type": "integer", "minimum": 256, "maximum": 4096 }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "jobId": { "type": "string" }, "maskSemantics": { "type": "string" } }
            }),
        },
        ToolSpec {
            name: "export_design_png".to_owned(),
            title: "导出设计工程 PNG".to_owned(),
            description: "按确认的工程设计版本渲染 PNG（图片/形状/文字图层），保存到本机导出目录并核验文件可读；需人工确认。".to_owned(),
            media_scope: "image-studio".to_owned(),
            read_only: false,
            cost_hint: "免费 / 本地渲染导出".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "version_conflict_or_missing_asset".to_owned(),
            recoverable_behavior: "素材缺失或版本变化时保留工程并提示重新导出".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "workKey", "docHash"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string", "minLength": 1 },
                    "docHash": { "type": "string", "minLength": 1 }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "path": { "type": "string" }, "width": { "type": "integer" }, "height": { "type": "integer" } }
            }),
        },
        ToolSpec {
            name: "create_comic_from_character".to_owned(),
            title: "从角色卡生成漫画草稿".to_owned(),
            description: "用当前角色卡生成一格可编辑漫画草稿，保留角色卡来源 ID/版本，需人工确认。".to_owned(),
            media_scope: "comic".to_owned(),
            read_only: false,
            cost_hint: "免费 / 本地漫画工程写入".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "version_conflict_or_permission".to_owned(),
            recoverable_behavior: "角色卡变化时保留原卡并提示重新生成".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "characterId", "comicId", "title", "sourceVersion"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "characterId": { "type": "string", "minLength": 1 },
                    "comicId": { "type": "string", "minLength": 4 },
                    "title": { "type": "string", "minLength": 1, "maxLength": 120 },
                    "sourceVersion": { "type": "string", "minLength": 1 }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "comicId": { "type": "string" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "create_comic_from_novel".to_owned(),
            title: "从小说章节生成漫画草稿".to_owned(),
            description: "把指定小说章节按段落拆成可编辑漫画分格草稿，保留来源作品 ID/版本，需人工确认。".to_owned(),
            media_scope: "comic".to_owned(),
            read_only: false,
            cost_hint: "免费 / 本地漫画工程写入".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "version_conflict_or_permission".to_owned(),
            recoverable_behavior: "来源变化时保留小说原文并提示重新生成".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "novelId", "chapterId", "comicId", "title", "sourceHash"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "novelId": { "type": "string", "minLength": 1 },
                    "chapterId": { "type": "string", "minLength": 1 },
                    "comicId": { "type": "string", "minLength": 4 },
                    "title": { "type": "string", "minLength": 1, "maxLength": 120 },
                    "sourceHash": { "type": "string", "minLength": 1 }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "comicId": { "type": "string" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "list_project_memory".to_owned(),
            title: "查看项目记忆".to_owned(),
            description: "只读列出当前项目已保存的记忆及其确认来源。".to_owned(),
            media_scope: "memory".to_owned(),
            read_only: true,
            cost_hint: "免费 / 本地读取".to_owned(),
            cancellable: false,
            requires_approval: false,
            error_category: "permission".to_owned(),
            recoverable_behavior: "提示补充项目上下文".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId"],
                "properties": { "projectId": { "type": "string", "minLength": 1 } }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "memories": { "type": "array" } }
            }),
        },
        ToolSpec {
            name: "confirm_project_memory".to_owned(),
            title: "保存项目记忆".to_owned(),
            description: "把作者确认的设定或偏好写入当前项目记忆，带来源与作用域，需人工确认。".to_owned(),
            media_scope: "memory".to_owned(),
            read_only: false,
            cost_hint: "免费 / 本地记忆写入".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "permission".to_owned(),
            recoverable_behavior: "保留原记忆并提示重新确认".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "scope", "content"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "scope": { "type": "string", "enum": ["project_fact", "brand_rule", "user_preference", "thread_context"] },
                    "category": { "type": "string", "maxLength": 80 },
                    "content": { "type": "string", "minLength": 1, "maxLength": 1000 }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "memoryId": { "type": "string" } }
            }),
        },
        ToolSpec {
            name: "forget_project_memory".to_owned(),
            title: "删除项目记忆".to_owned(),
            description: "只删除指定 ID 的一条项目记忆，需人工确认，不影响作品正文。".to_owned(),
            media_scope: "memory".to_owned(),
            read_only: false,
            cost_hint: "免费 / 本地记忆删除".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "permission".to_owned(),
            recoverable_behavior: "找不到记忆时保留现状并提示查看".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "memoryId"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "memoryId": { "type": "string", "minLength": 6 }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "forgotten": { "type": "string" } }
            }),
        },
        ToolSpec {
            name: "render_drawing_animation".to_owned(),
            title: "导出绘制动画".to_owned(),
            description: "把已绑定的绘制动画工程按现有笔触和参数渲染为 mp4，并把成片记回工程版本；需人工确认。".to_owned(),
            media_scope: "drawing".to_owned(),
            read_only: false,
            cost_hint: "免费 / 本地 ffmpeg 渲染".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "missing_dependency_or_invalid_params".to_owned(),
            recoverable_behavior: "保留工程与已生成文件，提示补 ffmpeg 或调整参数".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "workKey"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string", "minLength": 1 },
                    "durationSec": { "type": "number", "minimum": 1, "maximum": 60 },
                    "fps": { "type": "integer", "minimum": 1, "maximum": 60 }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "path": { "type": "string" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "create_character_card".to_owned(),
            title: "新建角色卡草稿".to_owned(),
            description: "在绑定项目下新建一张角色卡草稿（不覆盖同名已有角色），写入后核验可从角色页打开。".to_owned(),
            media_scope: "character".to_owned(),
            read_only: false,
            cost_hint: "免费 / 本地角色卡写入".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "version_conflict_or_permission".to_owned(),
            recoverable_behavior: "保留已有角色卡并提示重新确认".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "characterId", "name", "role", "personality"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "characterId": { "type": "string", "minLength": 4, "maxLength": 80 },
                    "name": { "type": "string", "minLength": 1, "maxLength": 40 },
                    "role": { "type": "string", "minLength": 1, "maxLength": 120 },
                    "personality": { "type": "string", "minLength": 1, "maxLength": 1000 },
                    "tags": { "type": "array", "items": { "type": "string" } }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "characterId": { "type": "string" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "create_video_from_character".to_owned(),
            title: "从角色卡创建视频工程".to_owned(),
            description: "用角色卡的头像/三视图作为首个片段创建可编辑视频工程，保留角色来源与版本；需人工确认。".to_owned(),
            media_scope: "character".to_owned(),
            read_only: false,
            cost_hint: "免费 / 本地工程写入".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "missing_asset_or_version_conflict".to_owned(),
            recoverable_behavior: "角色图缺失或变化时保留角色卡并提示重新选择".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "characterId", "videoId", "title", "sourceVersion"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "characterId": { "type": "string", "minLength": 1 },
                    "videoId": { "type": "string", "minLength": 4 },
                    "title": { "type": "string", "minLength": 1, "maxLength": 120 },
                    "sourceVersion": { "type": "string", "minLength": 1 }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "videoId": { "type": "string" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "create_drawing_from_image".to_owned(),
            title: "从生图创建绘制动画工程".to_owned(),
            description: "读取来源生图，按现有 brush-v1 三轮采样生成可编辑绘制动画工程，保留来源与参数；需人工确认。".to_owned(),
            media_scope: "image".to_owned(),
            read_only: false,
            cost_hint: "免费 / 本地工程写入".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "missing_asset_or_invalid_params".to_owned(),
            recoverable_behavior: "来源图缺失或参数非法时保留原图并提示重试".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "sourceWorkKey", "drawingId", "title", "sourceHash"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "sourceWorkKey": { "type": "string", "minLength": 1 },
                    "drawingId": { "type": "string", "minLength": 4 },
                    "title": { "type": "string", "minLength": 1, "maxLength": 120 },
                    "sourceHash": { "type": "string", "minLength": 1 },
                    "durationSec": { "type": "number", "minimum": 1, "maximum": 60 },
                    "holdSec": { "type": "number", "minimum": 0, "maximum": 30 },
                    "detail": { "type": "number", "minimum": 0, "maximum": 1 },
                    "fps": { "type": "integer", "minimum": 1, "maximum": 60 },
                    "seed": { "type": "integer", "minimum": 0 }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "drawingId": { "type": "string" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "create_design_from_image".to_owned(),
            title: "从生图创建设计工程".to_owned(),
            description: "把一张已核验的生图导入设计工程画布作为图片图层，保留来源生图 ID/版本；需人工确认。".to_owned(),
            media_scope: "image".to_owned(),
            read_only: false,
            cost_hint: "免费 / 本地工程写入".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "version_conflict_or_missing_asset".to_owned(),
            recoverable_behavior: "来源图缺失或变化时保留原图并提示重新选择".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "sourceWorkKey", "docId", "title", "sourceHash"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "sourceWorkKey": { "type": "string", "minLength": 1 },
                    "docId": { "type": "string", "minLength": 4 },
                    "title": { "type": "string", "minLength": 1, "maxLength": 120 },
                    "sourceHash": { "type": "string", "minLength": 1 }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "docId": { "type": "string" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "create_video_from_image".to_owned(),
            title: "从生图创建视频工程".to_owned(),
            description: "把一张已核验的生图作为首个片段创建可编辑视频工程，保留来源生图 ID/版本；需人工确认。".to_owned(),
            media_scope: "image".to_owned(),
            read_only: false,
            cost_hint: "免费 / 本地工程写入".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "version_conflict_or_missing_asset".to_owned(),
            recoverable_behavior: "来源图缺失或变化时保留原图并提示重新选择".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "sourceWorkKey", "videoId", "title", "sourceHash"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "sourceWorkKey": { "type": "string", "minLength": 1 },
                    "videoId": { "type": "string", "minLength": 4 },
                    "title": { "type": "string", "minLength": 1, "maxLength": 120 },
                    "sourceHash": { "type": "string", "minLength": 1 }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "videoId": { "type": "string" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "create_autocut_project".to_owned(),
            title: "创建自动剪辑工程".to_owned(),
            description: "用本机 FFmpeg 对绑定视频执行预检、静音检测与镜头切点识别，在同项目下创建新的非破坏性自动剪辑工程（不覆盖原素材），写入后核验可重新打开；需人工确认。".to_owned(),
            media_scope: "video-project".to_owned(),
            read_only: false,
            cost_hint: "免费 / 本地 ffmpeg 自动剪辑分析".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "missing_assets_or_dependency".to_owned(),
            recoverable_behavior: "保留原视频工程，提示先渲染或选择本地视频素材".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "workKey"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string", "minLength": 1 },
                    "noiseDb": { "type": "number", "minimum": -60, "maximum": -10 },
                    "minSilenceSec": { "type": "number", "minimum": 0.15, "maximum": 10 }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "videoId": { "type": "string" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "create_local_motion_project".to_owned(),
            title: "创建指定对象局部动效工程".to_owned(),
            description: "将绑定图片或视频首帧作为像素锁定的静态底图，仅让指定局部对象运动（保留其他画面完全不动），渲染真实 MP4 并保存为可重开编辑的局部动效工程；需人工确认。".to_owned(),
            media_scope: "video-project|image".to_owned(),
            read_only: false,
            cost_hint: "免费 / 本地 FFmpeg 锁底图渲染".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "missing_assets_or_dependency".to_owned(),
            recoverable_behavior: "保留原作品，提示选择本地图片或在视频工作室「局部动效」中框选区域".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "workKey"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string", "minLength": 1 },
                    "sourcePath": { "type": "string" },
                    "instruction": { "type": "string", "maxLength": 1000 },
                    "durationSec": { "type": "number", "minimum": 1, "maximum": 20 },
                    "fps": { "type": "integer", "minimum": 12, "maximum": 60 },
                    "layers": { "type": "array" }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "videoId": { "type": "string" }, "outputPath": { "type": "string" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "render_video_project".to_owned(),
            title: "渲染视频工程成片".to_owned(),
            description: "用工程现有图片片段和画幅/转场参数调用本地 ffmpeg 合成 mp4，并把成片记回工程；需人工确认。".to_owned(),
            media_scope: "video-project".to_owned(),
            read_only: false,
            cost_hint: "免费 / 本地 ffmpeg 渲染".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "missing_assets_or_dependency".to_owned(),
            recoverable_behavior: "保留工程与已生成文件，提示补素材或 ffmpeg".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "workKey"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string", "minLength": 1 }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "path": { "type": "string" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "update_video_project_settings".to_owned(),
            title: "调整视频工程参数".to_owned(),
            description: "修改绑定视频工程的画幅、运镜、转场、镜头时长或帧率，不重写分镜脚本；需人工确认。".to_owned(),
            media_scope: "video-project".to_owned(),
            read_only: false,
            cost_hint: "免费 / 本地工程写入".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "invalid_params_or_missing_work".to_owned(),
            recoverable_behavior: "保留原工程并提示重新确认".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "workKey"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string", "minLength": 1 },
                    "ratio": { "type": "string", "enum": ["16:9", "9:16", "1:1"] },
                    "motion": { "type": "string", "enum": ["in", "out", "left", "right", "none"] },
                    "transition": { "type": "string", "enum": ["fade", "slide", "up", "zoom", "none"] },
                    "fit": { "type": "string", "enum": ["cover", "contain"] },
                    "clipDuration": { "type": "number", "minimum": 0.5, "maximum": 30 },
                    "fps": { "type": "integer", "enum": [24, 25, 30] },
                    "transitionDuration": { "type": "number", "minimum": 0, "maximum": 3 }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "videoId": { "type": "string" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "update_video_shots".to_owned(),
            title: "调整视频镜头与素材".to_owned(),
            description: "按镜头 ID 移动顺序、修改时长、用项目内图片替换关键帧；保留其他镜头与设置，需人工确认。".to_owned(),
            media_scope: "video-project".to_owned(),
            read_only: false,
            cost_hint: "免费 / 本地工程写入".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "version_conflict_or_missing_shot".to_owned(),
            recoverable_behavior: "目标镜头或素材失效时保留原工程并提示重新选择".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "workKey", "baseVersion", "ops"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string", "minLength": 1 },
                    "baseVersion": { "type": "string", "minLength": 1 },
                    "ops": { "type": "array", "items": { "type": "object" } },
                    "objectKind": { "type": "string", "enum": ["shot"] },
                    "objectId": { "type": "string" },
                    "objectParentId": { "type": "string" },
                    "objectLabel": { "type": "string" }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "videoId": { "type": "string" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "create_video_project_draft".to_owned(),
            title: "追加视频分镜脚本草稿".to_owned(),
            description: "为已绑定的视频工程追加分镜脚本草稿，不覆盖原视频成品，写入后核验可重新打开。".to_owned(),
            media_scope: "video-project".to_owned(),
            read_only: false,
            cost_hint: "免费 / 本地工程写入".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "version_conflict_or_missing_work".to_owned(),
            recoverable_behavior: "保留原视频工程并提示重新确认".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "workKey", "scriptNote"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string", "minLength": 1 },
                    "scriptNote": { "type": "string", "minLength": 1, "maxLength": 4000 }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "videoId": { "type": "string" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "save_script_revision".to_owned(),
            title: "保存分镜修订稿为新视频工程".to_owned(),
            description: "把对话任务确认过的分镜预览保存为同项目下的新视频工程，不覆盖源工程；写入后重读核验。".to_owned(),
            media_scope: "video-project".to_owned(),
            read_only: false,
            cost_hint: "免费 / 本地工程写入".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "version_conflict_or_result_exists".to_owned(),
            recoverable_behavior: "保留原工程与已确认预览，提示重新生成预览或补齐归属".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "workKey", "resultWorkId", "title", "shots", "scriptText", "previewHash", "sourceHash", "resultHash"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "shotCount": { "type": "integer", "minimum": 2, "maximum": 12 },
                    "workKey": { "type": "string", "minLength": 1 },
                    "resultWorkId": { "type": "string", "minLength": 1 },
                    "title": { "type": "string", "minLength": 1, "maxLength": 120 },
                    "shots": { "type": "array", "minItems": 6, "maxItems": 6 },
                    "scriptText": { "type": "string", "minLength": 1, "maxLength": 20000 },
                    "previewHash": { "type": "string", "minLength": 1 },
                    "sourceHash": { "type": "string", "minLength": 1 },
                    "resultHash": { "type": "string", "minLength": 1 },
                    "revisionSummary": { "type": "string" }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "videoId": { "type": "string" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "save_novel_revision".to_owned(),
            title: "保存章节审校修订稿".to_owned(),
            description: "把单章审校任务确认过的局部修订保存到目标章节的版本记录，不覆盖当前正文；写入后重读核验。".to_owned(),
            media_scope: "novel".to_owned(),
            read_only: false,
            cost_hint: "免费 / 本地章节写入".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "version_conflict_or_result_exists".to_owned(),
            recoverable_behavior: "保留原正文与已确认预览，提示重新审校或补齐归属".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "workKey", "bookId", "chapterId", "revisionId", "label", "content", "chapterHash", "canonHash", "previewHash"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string", "minLength": 1 },
                    "bookId": { "type": "string", "minLength": 1 },
                    "chapterId": { "type": "string", "minLength": 1 },
                    "revisionId": { "type": "string", "minLength": 1 },
                    "label": { "type": "string", "minLength": 1, "maxLength": 120 },
                    "content": { "type": "string", "minLength": 1, "maxLength": 200000 },
                    "chapterHash": { "type": "string", "minLength": 1 },
                    "canonHash": { "type": "string", "minLength": 1 },
                    "previewHash": { "type": "string", "minLength": 1 },
                    "summary": { "type": "string" }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "revisionId": { "type": "string" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "update_music_section".to_owned(),
            title: "修改音乐指定小节".to_owned(),
            description: "按小节范围替换指定段落的音符，保留段落外音符、BPM 和其他曲目字段；需人工确认。".to_owned(),
            media_scope: "music".to_owned(),
            read_only: false,
            cost_hint: "免费 / 本地曲目写入".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "version_conflict_or_missing_section".to_owned(),
            recoverable_behavior: "段落或音符变化时保留原曲目并提示重新预览".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "workKey", "baseVersion", "notesHash", "startBar", "barCount", "notes"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string", "minLength": 1 },
                    "baseVersion": { "type": "string", "minLength": 1 },
                    "notesHash": { "type": "string", "minLength": 1 },
                    "startBar": { "type": "integer", "minimum": 1, "maximum": 128 },
                    "barCount": { "type": "integer", "minimum": 1, "maximum": 32 },
                    "notes": { "type": "array", "items": { "type": "integer", "minimum": 0, "maximum": 127 } },
                    "objectKind": { "type": "string", "enum": ["bar-range"] },
                    "objectId": { "type": "string" },
                    "objectParentId": { "type": "string" },
                    "objectLabel": { "type": "string" }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "trackId": { "type": "string" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "export_music_wav".to_owned(),
            title: "导出曲目音频".to_owned(),
            description: "把绑定曲目的音符按当前时长导出为 WAV，并把音频路径记回曲目；需人工确认。".to_owned(),
            media_scope: "music".to_owned(),
            read_only: false,
            cost_hint: "免费 / 本地音频合成".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "invalid_params_or_missing_work".to_owned(),
            recoverable_behavior: "保留原曲目并提示调整音符或时长".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "workKey"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string", "minLength": 1 }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "path": { "type": "string" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "update_music_notes".to_owned(),
            title: "修改曲目音符与速度".to_owned(),
            description: "替换绑定曲目的音符序列（可同时改 BPM/时长），保留曲目其他字段，写入后核验可重新打开。".to_owned(),
            media_scope: "music".to_owned(),
            read_only: false,
            cost_hint: "免费 / 本地曲目写入".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "invalid_params_or_missing_work".to_owned(),
            recoverable_behavior: "保留原曲目并提示重新确认".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "workKey", "notes"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string", "minLength": 1 },
                    "notes": { "type": "array", "minItems": 1, "maxItems": 512, "items": { "type": "integer", "minimum": 0, "maximum": 127 } },
                    "bpm": { "type": "integer", "minimum": 40, "maximum": 240 },
                    "durationSec": { "type": "integer", "minimum": 5, "maximum": 600 }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "trackId": { "type": "string" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "create_music_track_draft".to_owned(),
            title: "更新音乐曲目编排草稿".to_owned(),
            description: "为已绑定的音乐曲目追加编排与歌词草稿备注，不覆盖原音频，写入后核验可重新打开。".to_owned(),
            media_scope: "music".to_owned(),
            read_only: false,
            cost_hint: "免费 / 本地曲目写入".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "version_conflict_or_missing_work".to_owned(),
            recoverable_behavior: "保留原曲目并提示重新确认".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "workKey", "arrangementNote"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string", "minLength": 1 },
                    "arrangementNote": { "type": "string", "minLength": 1, "maxLength": 4000 }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "trackId": { "type": "string" }, "reopenable": { "type": "boolean" } }
            }),
        },
        ToolSpec {
            name: "submit_image_generation_task".to_owned(),
            title: "提交图像生成异步任务".to_owned(),
            description: "经用户确认后向应用主任务队列与 Worker 提交生图任务，写入 jobs-ledger.json 并支持状态对账与取消。".to_owned(),
            media_scope: "image-studio".to_owned(),
            read_only: false,
            cost_hint: "按生图模型配额计费 / 异步 Worker 任务".to_owned(),
            cancellable: true,
            requires_approval: true,
            error_category: "task_queue_or_reconcile_pending".to_owned(),
            recoverable_behavior: "队列满/通道断开/重启中断时标记明确失败或待对账，禁止自动重复提交付费任务".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "workKey", "prompt", "ratio", "count", "longEdge"],
                "properties": {
                    "projectId": { "type": "string", "minLength": 1 },
                    "workKey": { "type": "string", "minLength": 1 },
                    "prompt": { "type": "string", "minLength": 2, "maxLength": 2000 },
                    "ratio": { "type": "string", "enum": ["1:1", "16:9", "3:2", "3:4", "2:3"] },
                    "count": { "type": "integer", "minimum": 1, "maximum": 4 },
                    "longEdge": { "type": "integer", "minimum": 512, "maximum": 2048 },
                    "negativePrompt": { "type": "string", "maxLength": 1000 },
                    "sourceImage": { "type": "string", "maxLength": 500 }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": { "jobId": { "type": "string" }, "status": { "type": "string" } }
            }),
        },
        ToolSpec {
            name: "handoff_to_bot".to_owned(),
            title: "异步委派给专职 Bot".to_owned(),
            description: "仅在用户明确要求转交时，将最小必要任务说明交给一个专职 Bot，在独立对话中异步运行；不复制源对话、附件、工具结果或项目资料。由 bot_handoff 意图专门调度，不经通用写工具执行器。".to_owned(),
            media_scope: "text".to_owned(),
            read_only: false,
            cost_hint: "可能启动独立模型运行并消耗模型配额".to_owned(),
            cancellable: true,
            requires_approval: false,
            error_category: "handoff_denied_or_target_unavailable".to_owned(),
            recoverable_behavior: "检查 Bot 的委派权限与文本工作流，再由用户明确发起一次交接".to_owned(),
            input_schema: json!({
                "type": "object",
                "required": ["targetBotId", "task"],
                "properties": {
                    "targetBotId": { "type": "string", "minLength": 1 },
                    "task": { "type": "string", "minLength": 1, "maxLength": 2000 }
                }
            }),
            output_schema: json!({
                "type": "object",
                "properties": {
                    "targetThreadId": { "type": "string" },
                    "childRunId": { "type": "string" },
                    "alreadyDispatched": { "type": "boolean" }
                }
            }),
        },
    ]
}

pub(super) fn find_tool_spec(name: &str) -> Option<ToolSpec> {
    tool_registry().into_iter().find(|t| t.name == name)
}

pub(super) fn validate_tool_args(spec: &ToolSpec, args: &Value) -> Result<(), String> {
    let obj = args
        .as_object()
        .ok_or_else(|| format!("工具 {} 参数必须是 JSON 对象", spec.name))?;
    let props = spec
        .input_schema
        .get("properties")
        .and_then(|v| v.as_object());

    // 拒绝未在 schema 中声明的多余字段（防参数注入）
    if let Some(prop_map) = props {
        for key in obj.keys() {
            if !prop_map.contains_key(key) {
                return Err(format!("工具 {} 不接受未声明参数: {}", spec.name, key));
            }
        }
    }

    if let Some(reqs) = spec.input_schema.get("required").and_then(|v| v.as_array()) {
        for req in reqs {
            if let Some(key) = req.as_str() {
                if !obj.contains_key(key) {
                    return Err(format!("工具 {} 缺少必填参数: {}", spec.name, key));
                }
            }
        }
    }

    if let Some(prop_map) = props {
        for (key, val) in obj {
            let Some(schema) = prop_map.get(key) else {
                continue;
            };
            if schema.get("type").and_then(|t| t.as_str()) == Some("string") {
                let s = val
                    .as_str()
                    .ok_or_else(|| format!("工具 {} 参数 {} 必须是字符串", spec.name, key))?;
                let char_len = s.trim().chars().count();
                if let Some(min_len) = schema.get("minLength").and_then(|m| m.as_u64()) {
                    if char_len < min_len as usize {
                        return Err(format!(
                            "工具 {} 参数 {} 长度不能少于 {} 个字符",
                            spec.name, key, min_len
                        ));
                    }
                }
                if let Some(max_len) = schema.get("maxLength").and_then(|m| m.as_u64()) {
                    if s.chars().count() > max_len as usize {
                        return Err(format!(
                            "工具 {} 参数 {} 超过最大长度 {}",
                            spec.name, key, max_len
                        ));
                    }
                }
                if let Some(enum_vals) = schema.get("enum").and_then(|e| e.as_array()) {
                    if !enum_vals.iter().any(|ev| ev.as_str() == Some(s)) {
                        return Err(format!(
                            "工具 {} 参数 {} 值「{}」不在允许范围内",
                            spec.name, key, s
                        ));
                    }
                }
            } else if schema.get("type").and_then(|t| t.as_str()) == Some("integer") {
                let n = val
                    .as_u64()
                    .ok_or_else(|| format!("工具 {} 参数 {} 必须是非负整数", spec.name, key))?;
                if let Some(min_v) = schema.get("minimum").and_then(|m| m.as_u64()) {
                    if n < min_v {
                        return Err(format!(
                            "工具 {} 参数 {} 不能小于 {}",
                            spec.name, key, min_v
                        ));
                    }
                }
                if let Some(max_v) = schema.get("maximum").and_then(|m| m.as_u64()) {
                    if n > max_v {
                        return Err(format!(
                            "工具 {} 参数 {} 不能大于 {}",
                            spec.name, key, max_v
                        ));
                    }
                }
            }
        }
    }
    Ok(())
}

