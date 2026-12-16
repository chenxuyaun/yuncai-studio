use std::path::PathBuf;
use std::time::{Duration, Instant};

use yz_kernel::{
    AspectRatio, FeatureModule, HistoryDb, ImageJobRequest, ImageOperation, ModuleCommand,
    ModuleDescriptor, ModuleId, PromptConfig, PromptEntry, PromptLoader, PromptPage, PromptQuery,
    UserData, egui, palette, quiet_button_with, ratio_card, resources, section_label, select_value,
};

/// 输出长边尺寸。三档够用，且都对应真实请求的 width/height。
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum OutputSize {
    Standard,
    Large,
    Max,
}

impl OutputSize {
    const ALL: [Self; 3] = [Self::Standard, Self::Large, Self::Max];

    const fn label(self) -> &'static str {
        match self {
            Self::Standard => "标准 1024 px",
            Self::Large => "高清 1536 px",
            Self::Max => "超清 2048 px",
        }
    }

    const fn long_edge(self) -> u32 {
        match self {
            Self::Standard => 1024,
            Self::Large => 1536,
            Self::Max => 2048,
        }
    }
}

/// 一次提交几张。大于 1 时由桌面层提交同样多的任务，各自落一个资产。
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum BatchCount {
    One,
    Two,
    Four,
}

impl BatchCount {
    const ALL: [Self; 3] = [Self::One, Self::Two, Self::Four];

    const fn label(self) -> &'static str {
        match self {
            Self::One => "1 张",
            Self::Two => "2 张",
            Self::Four => "4 张",
        }
    }

    const fn value(self) -> u8 {
        match self {
            Self::One => 1,
            Self::Two => 2,
            Self::Four => 4,
        }
    }
}

/// 「最近生成」里的一格：真实历史记录（不造假）。
struct RecentItem {
    path: PathBuf,
    texture: Option<egui::TextureHandle>,
}

pub struct GenerateModule {
    prompt: String,
    aspect_ratio: AspectRatio,
    size: OutputSize,
    count: BatchCount,
    busy: bool,
    /// 0.0 = 适应窗口；>0 = 按原始像素的放大倍数（1.0 / 1.5 / 2.0）。
    zoom: f32,
    result_path: Option<PathBuf>,
    result_texture: Option<egui::TextureHandle>,
    sample_texture: Option<egui::TextureHandle>,
    sample_tried: bool,
    recent: Vec<RecentItem>,
    recent_stale: bool,
    last_recent_scan: Option<Instant>,
    db: Option<HistoryDb>,
    user_data: Option<UserData>,
    notice: Option<String>,
    /// 右栏「提示词库」抽屉是否展开。
    palette_open: bool,
    palette: PromptLoader,
    palette_search: String,
    palette_category: Option<String>,
    palette_page_index: usize,
    palette_page: Option<PromptPage>,
    palette_error: Option<String>,
    palette_last_edit: Option<Instant>,
    /// 分类 chips 是否已展开（默认只显示前 8 个）。
    palette_more_categories: bool,
    /// 抽屉内的轻提示（复制成功之类）。
    palette_notice: Option<String>,
}

impl GenerateModule {
    pub fn new(db: Option<HistoryDb>, user_data: Option<UserData>) -> Self {
        Self {
            prompt: String::new(),
            aspect_ratio: AspectRatio::Landscape,
            size: OutputSize::Standard,
            count: BatchCount::One,
            busy: false,
            zoom: 0.0,
            result_path: None,
            result_texture: None,
            sample_texture: None,
            sample_tried: false,
            recent: Vec::new(),
            recent_stale: true,
            last_recent_scan: None,
            db,
            user_data,
            notice: None,
            palette_open: false,
            // 配置在打开抽屉时解析一次（环境变量 → 系统凭据），令牌不落盘。
            palette: PromptLoader::new(PromptConfig::resolve()),
            palette_search: String::new(),
            palette_category: None,
            palette_page_index: 0,
            palette_page: None,
            palette_error: None,
            palette_last_edit: None,
            palette_more_categories: false,
            palette_notice: None,
        }
    }

    fn dimensions(&self) -> (u32, u32) {
        let edge = self.size.long_edge();
        // 与 yz_kernel::AspectRatio::dimensions 的真实比例一致（16:9 / 3:4 是真实比例，不再是 3:2 / 2:3 的别名）。
        match self.aspect_ratio {
            AspectRatio::Square => (edge, edge),
            AspectRatio::Wide => (edge, edge * 9 / 16),
            AspectRatio::Landscape => (edge, edge * 2 / 3),
            AspectRatio::Tall => (edge * 3 / 4, edge),
            AspectRatio::Portrait => (edge * 2 / 3, edge),
        }
    }

    /// 成品是否可另存 / 放大。
    fn has_result(&self) -> bool {
        self.result_path.is_some()
    }

    fn ensure_result_texture(&mut self, ui: &egui::Ui) {
        if self.result_texture.is_some() {
            return;
        }
        let Some(path) = &self.result_path else {
            return;
        };
        if let Some(color_image) = yz_kernel::load_color_image(path) {
            self.result_texture = Some(ui.ctx().load_texture(
                "generate-result",
                color_image,
                egui::TextureOptions::LINEAR,
            ));
        }
    }

    /// 设计稿的示例预览图：只在**还没有生成结果**时显示，并打「示例」角标。
    fn ensure_sample_texture(&mut self, ui: &egui::Ui) {
        if self.sample_tried {
            return;
        }
        self.sample_tried = true;
        if let Some(texture) = yz_kernel::asset_texture(ui.ctx(), resources::PREVIEW_SAMPLE) {
            self.sample_texture = Some(texture);
        }
    }

    fn ensure_recent_textures(&mut self, ui: &egui::Ui) {
        for item in &mut self.recent {
            if item.texture.is_some() {
                continue;
            }
            // 缩略图优先（只解码一次），原图在点开时才读。
            let load_path = self
                .user_data
                .as_ref()
                .and_then(|data| yz_kernel::ensure_thumbnail(data, &item.path))
                .unwrap_or_else(|| item.path.clone());
            if let Some(color_image) = yz_kernel::load_color_image(&load_path) {
                item.texture = Some(ui.ctx().load_texture(
                    format!("recent:{}", item.path.to_string_lossy()),
                    color_image,
                    egui::TextureOptions::LINEAR,
                ));
            }
        }
    }

    /// 重新扫一遍最近记录。节流 1.2 秒，避免每帧查库。
    fn refresh_recent(&mut self) {
        if let Some(last) = self.last_recent_scan
            && last.elapsed() < Duration::from_millis(1200)
        {
            return;
        }
        self.last_recent_scan = Some(Instant::now());
        self.recent_stale = false;
        let Some(db) = &self.db else {
            self.recent.clear();
            return;
        };
        let Ok(entries) = db.list(3) else {
            self.recent.clear();
            return;
        };
        self.recent = entries
            .into_iter()
            .filter(|entry| entry.asset_path.is_file())
            .take(3)
            .map(|entry| RecentItem {
                path: entry.asset_path,
                texture: None,
            })
            .collect();
    }

    fn save_as(&mut self) {
        let Some(source) = self.result_path.clone() else {
            return;
        };
        let default_name = source
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("yunzhang.png")
            .to_owned();
        let mut dialog = rfd::FileDialog::new()
            .set_file_name(&default_name)
            .add_filter("PNG 图片", &["png"]);
        if matches!(
            source.extension().and_then(|ext| ext.to_str()),
            Some("jpg" | "jpeg")
        ) {
            dialog = dialog.add_filter("JPEG 图片", &["jpg", "jpeg"]);
        }
        if matches!(
            source.extension().and_then(|ext| ext.to_str()),
            Some("webp")
        ) {
            dialog = dialog.add_filter("WebP 图片", &["webp"]);
        }
        let Some(target) = dialog.save_file() else {
            return;
        };
        match std::fs::copy(&source, &target) {
            Ok(_) => self.notice = Some(format!("已另存为 {}", target.display())),
            Err(error) => self.notice = Some(format!("另存失败：{error}")),
        }
    }
}

impl FeatureModule for GenerateModule {
    fn descriptor(&self) -> ModuleDescriptor {
        ModuleDescriptor {
            id: ModuleId::Generate,
            nav_label: "生成",
            page_title: "生成图片",
            subtitle: "写下画面描述，生成一张图片",
        }
    }

    fn show_preview(&mut self, ui: &mut egui::Ui) {
        self.ensure_result_texture(ui);
        self.ensure_sample_texture(ui);
        if self.recent_stale {
            self.refresh_recent();
        }
        self.ensure_recent_textures(ui);

        // ── 画布 + 操作条 + 最近生成 三段的高度分配 ───────────────────────────
        let available = ui.available_size();
        let action_h = 44.0;
        let recent_block = if self.recent.is_empty() { 34.0 } else { 150.0 };
        let max_canvas_h = (available.y - action_h - recent_block - 28.0).max(220.0);

        // 画布高度跟着图片比例走：设计稿里画布就是图片本身，不留上下大空白。
        let is_sample = self.result_texture.is_none();
        let texture = self.result_texture.clone().or(self.sample_texture.clone());
        let canvas_h = match &texture {
            Some(texture) => {
                let tex = texture.size_vec2();
                let by_aspect = available.x / (tex.x / tex.y).max(0.01);
                by_aspect.min(max_canvas_h).max(200.0)
            }
            None => max_canvas_h,
        };
        Self::paint_canvas(ui, texture.as_ref(), self.zoom, canvas_h, is_sample);

        // ── 操作条：放大 / 适应窗口 / 另存为 ─────────────────────────────────
        ui.add_space(12.0);
        let gap = 12.0;
        let button_w = ((ui.available_width() - gap * 2.0) / 3.0).max(80.0);
        // 放大/适应窗口对着「正在显示的画面」生效（示例图也能缩放）；
        // 另存为只对真实成品生效 —— 不能把设计稿示例图当成用户作品存出去。
        let can_view = texture.is_some();
        let has = self.has_result();
        ui.horizontal(|ui| {
            ui.spacing_mut().item_spacing.x = gap;
            if quiet_button_with(
                ui,
                "放大",
                Some(yz_kernel::Glyph::Magnify),
                button_w,
                action_h,
                can_view,
            )
            .clicked()
                && can_view
            {
                self.zoom = match self.zoom {
                    z if z <= 0.0 => 1.0,
                    z if z < 1.5 => 1.5,
                    _ => 2.0,
                };
            }
            if quiet_button_with(
                ui,
                "适应窗口",
                Some(yz_kernel::Glyph::Expand),
                button_w,
                action_h,
                can_view,
            )
            .clicked()
                && can_view
            {
                self.zoom = 0.0;
            }
            if quiet_button_with(
                ui,
                "另存为",
                Some(yz_kernel::Glyph::Download),
                button_w,
                action_h,
                has,
            )
            .clicked()
                && has
            {
                self.save_as();
            }
        });

        // ── 最近生成 ────────────────────────────────────────────────────────
        ui.add_space(18.0);
        if self.recent.is_empty() {
            ui.horizontal(|ui| {
                ui.label(
                    egui::RichText::new("最近生成")
                        .size(15.0)
                        .strong()
                        .color(palette::TEXT),
                );
                ui.add_space(10.0);
                ui.label(
                    egui::RichText::new("生成后会在这里出现最近三张")
                        .size(12.0)
                        .color(palette::MUTED),
                );
            });
        } else {
            yz_kernel::label_with_rule(ui, "最近生成");
            ui.add_space(10.0);
            let gap = 12.0;
            // 固定按三列宽度排：只有一张时也占一格，而不是拉成整条横幅。
            let thumb_w = ((ui.available_width() - gap * 2.0) / 3.0).max(80.0);
            let mut picked: Option<PathBuf> = None;
            let thumb_h = 104.0;
            ui.horizontal(|ui| {
                ui.spacing_mut().item_spacing.x = gap;
                for item in &self.recent {
                    let (rect, response) =
                        ui.allocate_exact_size(egui::vec2(thumb_w, thumb_h), egui::Sense::click());
                    let hovered = response.hovered();
                    ui.painter()
                        .rect_filled(rect, egui::CornerRadius::same(5), palette::CANVAS);
                    if let Some(texture) = &item.texture {
                        // 等比缩放「完整显示」（contain），不裁切：
                        // 缩略图是给人认图的，裁掉一半反而认不出是哪张。
                        let tex = texture.size_vec2();
                        let scale = (rect.width() / tex.x)
                            .min(rect.height() / tex.y)
                            .max(0.0001);
                        let draw_rect = egui::Rect::from_center_size(rect.center(), tex * scale);
                        ui.painter().image(
                            texture.id(),
                            draw_rect,
                            egui::Rect::from_min_max(egui::pos2(0.0, 0.0), egui::pos2(1.0, 1.0)),
                            egui::Color32::WHITE,
                        );
                    }
                    ui.painter().rect_stroke(
                        rect,
                        egui::CornerRadius::same(5),
                        egui::Stroke::new(
                            if hovered { 1.5 } else { 1.0 },
                            if hovered {
                                palette::MUTED
                            } else {
                                palette::FIELD_LINE
                            },
                        ),
                        egui::StrokeKind::Inside,
                    );
                    if response.clicked() {
                        picked = Some(item.path.clone());
                    }
                }
            });
            if let Some(path) = picked {
                self.result_path = Some(path);
                self.result_texture = None;
                self.zoom = 0.0;
            }
        }

        if let Some(notice) = &self.notice {
            ui.add_space(8.0);
            ui.label(
                egui::RichText::new(notice.clone())
                    .size(12.0)
                    .color(palette::MUTED),
            );
        }
    }

    fn show_controls(&mut self, ui: &mut egui::Ui) -> Option<ModuleCommand> {
        // 提示词库抽屉展开时接管整个右栏（「生成页右栏抽屉」，不新开页面）。
        if self.palette_open {
            self.show_prompt_palette(ui);
            return None;
        }

        // 创作设置
        section_label(ui, "创作设置", 17.0);
        ui.add_space(18.0);

        // 画面描述
        section_label(ui, "画面描述", 13.0);
        ui.add_space(8.0);
        // ⚠️ `desired_width` 必须用实测可用宽度：写 `f32::INFINITY` 会让 ScrollArea 里的
        // 内容宽度无限延伸，比例卡与下拉框跟着撑到面板外（右侧被窗口边缘切掉）。
        let text_width = ui.available_width();
        // 输入框自带的框就是设计稿那层浅底细边（不再套第二层 Frame）
        ui.add(
            egui::TextEdit::multiline(&mut self.prompt)
                .hint_text(
                    egui::RichText::new("描述你想要的画面：主体、光线、材质、构图…")
                        .size(13.0)
                        .color(palette::MUTED),
                )
                .font(egui::FontId::proportional(13.0))
                .text_color(palette::TEXT)
                .desired_rows(6)
                .desired_width(text_width)
                .frame(
                    egui::Frame::new()
                        .fill(palette::FIELD)
                        .stroke(egui::Stroke::new(1.0, palette::FIELD_LINE))
                        .corner_radius(egui::CornerRadius::same(5))
                        .inner_margin(egui::Margin::symmetric(11, 10)),
                ),
        );
        // 清空（右上角对齐，空描述时不可点）
        // ⚠️ 必须 `allocate_ui_with_layout` 限定高度：直接 `ui.with_layout(right_to_left)`
        // 会把控件放到「剩余全部空间」的垂直居中位置，一行按钮就吃掉半个面板，
        // 后面的比例/尺寸/生成按钮全被顶到看不见的地方（踩过）。
        ui.add_space(6.0);
        let row_height = 30.0;
        ui.allocate_ui_with_layout(
            egui::vec2(ui.available_width(), row_height),
            egui::Layout::right_to_left(egui::Align::Center),
            |ui| {
                let enabled = !self.prompt.trim().is_empty();
                if quiet_button_with(ui, "清空", None, 68.0, row_height, enabled).clicked()
                    && enabled
                {
                    self.prompt.clear();
                }
                ui.add_space(8.0);
                // 提示词库入口：在「清空」左边，同一行
                if quiet_button_with(ui, "提示词库", None, 84.0, row_height, true).clicked() {
                    self.palette_open = true;
                    self.palette_error = None;
                    // 一进来就拉第一页，不让面板空着等人点搜索。
                    if self.palette_page.is_none() {
                        self.request_prompt_page(0);
                    }
                }
            },
        );

        // 图片比例
        ui.add_space(18.0);
        yz_kernel::field_label(ui, "图片比例");
        ui.add_space(8.0);
        let gap = 10.0;
        let card_w = ((ui.available_width() - gap * 2.0) / 3.0).max(64.0);
        ui.horizontal(|ui| {
            ui.spacing_mut().item_spacing.x = gap;
            for ratio in AspectRatio::ALL {
                if ratio_card(ui, ratio, self.aspect_ratio == ratio, card_w).clicked() {
                    self.aspect_ratio = ratio;
                }
            }
        });

        // 图片尺寸 / 生成数量（两列）
        ui.add_space(18.0);
        let col_gap = 14.0;
        let col_w = ((ui.available_width() - col_gap) / 2.0).max(96.0);
        ui.horizontal(|ui| {
            ui.spacing_mut().item_spacing.x = col_gap;
            ui.vertical(|ui| {
                ui.set_width(col_w);
                yz_kernel::field_label(ui, "图片尺寸");
                ui.add_space(7.0);
                let options: Vec<(OutputSize, &str)> =
                    OutputSize::ALL.iter().map(|s| (*s, s.label())).collect();
                if let Some(picked) = select_value(ui, "output-size", self.size, &options, col_w) {
                    self.size = picked;
                }
            });
            ui.vertical(|ui| {
                ui.set_width(col_w);
                yz_kernel::field_label(ui, "生成数量");
                ui.add_space(7.0);
                let options: Vec<(BatchCount, &str)> =
                    BatchCount::ALL.iter().map(|c| (*c, c.label())).collect();
                if let Some(picked) = select_value(ui, "batch-count", self.count, &options, col_w) {
                    self.count = picked;
                }
            });
        });

        // 提交
        ui.add_space(22.0);
        let can_submit = !self.prompt.trim().is_empty() && !self.busy;
        let label = if self.busy {
            "正在生成…"
        } else {
            "生成图片"
        };
        let response = yz_kernel::accent_button(ui, label, !self.busy, can_submit, 46.0);
        if response.clicked() && can_submit {
            let (width, height) = self.dimensions();
            return Some(ModuleCommand::SubmitImageJob(ImageJobRequest {
                operation: ImageOperation::Generate,
                prompt: self.prompt.trim().to_owned(),
                source_image: None,
                source_images: Vec::new(),
                mask_image: None,
                negative_prompt: None,
                preferred_provider_id: None,
                aspect_ratio: self.aspect_ratio,
                width,
                height,
                count: self.count.value(),
            }));
        }
        None
    }

    fn on_busy_changed(&mut self, busy: bool) {
        if self.busy && !busy {
            // 任务结束：让最近生成在下一帧重新扫库
            self.recent_stale = true;
        }
        self.busy = busy;
    }

    fn prefill_prompt(&mut self, prompt: &str) {
        // 历史页「复用提示词」：直接填进输入框，不改其它选项、不自动提交。
        self.prompt = prompt.to_owned();
    }

    fn on_escape(&mut self) {
        self.palette_open = false;
    }

    /// Ctrl+Enter：和点「生成图片」走同一条路（同样的校验与队列）。
    fn keyboard_submit(&mut self) -> Option<ModuleCommand> {
        if self.busy || self.prompt.trim().is_empty() {
            return None;
        }
        let (width, height) = self.dimensions();
        Some(ModuleCommand::SubmitImageJob(ImageJobRequest {
            operation: ImageOperation::Generate,
            prompt: self.prompt.trim().to_owned(),
            source_image: None,
            source_images: Vec::new(),
            mask_image: None,
            negative_prompt: None,
            preferred_provider_id: None,
            aspect_ratio: self.aspect_ratio,
            width,
            height,
            count: self.count.value(),
        }))
    }

    fn on_job_finished(&mut self, asset_path: &std::path::Path) {
        self.result_path = Some(asset_path.to_path_buf());
        self.result_texture = None;
        self.zoom = 0.0;
        self.recent_stale = true;
    }
}

impl GenerateModule {
    /// 右栏「提示词库」抽屉。
    ///
    /// 交互：搜索框（300ms 防抖）→ 分类 chips → 结果列表（点一行即填入画面描述并收起）。
    /// 状态一律显式：未配置令牌 / 加载中 / 失败（带原因和重试）/ 空结果。
    fn show_prompt_palette(&mut self, ui: &mut egui::Ui) {
        // 设置面板里改了令牌就不用重启：这里每次打开都重新解析配置，
        // 变了就换一个 loader（顺带清空旧账号的缓存）。
        self.refresh_palette_config();

        // 顶部：返回 + 标题
        ui.horizontal(|ui| {
            if quiet_button_with(ui, "← 返回", None, 72.0, 28.0, true).clicked() {
                self.palette_open = false;
            }
            ui.add_space(8.0);
            ui.label(
                egui::RichText::new("提示词库")
                    .size(15.0)
                    .strong()
                    .color(palette::TEXT),
            );
        });
        ui.add_space(12.0);

        // 令牌没配就不发请求，直接说清楚怎么配
        if !self.palette.is_configured() {
            ui.label(
                egui::RichText::new(
                    "在线提示词库需要一个访问令牌。设置环境变量 YZ_PROMPT_TOKEN（或 YZ_PROMPT_TOKEN_FILE 指向令牌文件）后重启程序；\
                     YZ_PROMPT_API 可改成别的服务地址。",
                )
                .size(12.0)
                .color(palette::MUTED),
            );
            return;
        }

        // 首次进入（或上次没成功）就自动拉第一页；成功过就不再自动请求，避免每帧重发。
        if self.palette_page.is_none()
            && self.palette_error.is_none()
            && !self.palette.is_waiting()
            && self.palette_last_edit.is_none()
        {
            self.request_prompt_page(0);
        }

        // 搜索框：输入 300ms 后再查，避免每敲一个字都打一次请求
        let search_width = ui.available_width() - 74.0;
        ui.horizontal(|ui| {
            let response = ui.add(
                egui::TextEdit::singleline(&mut self.palette_search)
                    .hint_text(
                        egui::RichText::new("搜索标题 / 提示词 / 分类")
                            .size(13.0)
                            .color(palette::MUTED),
                    )
                    .font(egui::FontId::proportional(13.0))
                    .text_color(palette::TEXT)
                    .desired_width(search_width)
                    .frame(
                        egui::Frame::new()
                            .fill(palette::FIELD)
                            .stroke(egui::Stroke::new(1.0, palette::FIELD_LINE))
                            .corner_radius(egui::CornerRadius::same(5))
                            .inner_margin(egui::Margin::symmetric(10, 7)),
                    ),
            );
            if response.changed() {
                self.palette_last_edit = Some(Instant::now());
            }
            if response.lost_focus() && ui.input(|input| input.key_pressed(egui::Key::Enter)) {
                self.request_prompt_page(0);
            }
            if quiet_button_with(ui, "搜索", None, 64.0, 32.0, true).clicked() {
                self.request_prompt_page(0);
            }
        });
        if let Some(edited_at) = self.palette_last_edit
            && edited_at.elapsed() >= Duration::from_millis(300)
        {
            self.palette_last_edit = None;
            self.request_prompt_page(0);
        }

        // 收后台结果
        if let Some(result) = self.palette.poll() {
            match result {
                Ok(page) => {
                    self.palette_page = Some(page);
                    self.palette_error = None;
                }
                Err(message) => {
                    self.palette_error = Some(message);
                    self.palette_page = None;
                }
            }
        }
        if self.palette.is_waiting() {
            ui.ctx().request_repaint_after(Duration::from_millis(120));
        }

        ui.add_space(10.0);

        if let Some(error) = self.palette_error.clone() {
            ui.label(egui::RichText::new(error).size(12.0).color(palette::ACCENT));
            ui.add_space(8.0);
            if quiet_button_with(ui, "重试", None, 72.0, 28.0, true).clicked() {
                self.request_prompt_page(self.palette_page_index);
            }
            return;
        }

        let Some(page) = self.palette_page.clone() else {
            ui.label(
                egui::RichText::new(if self.palette.is_waiting() {
                    "正在加载提示词库…"
                } else {
                    "点击「搜索」或输入关键词开始查找"
                })
                .size(12.0)
                .color(palette::MUTED),
            );
            return;
        };

        // 分类 chips（服务端按出现次数排好序）
        if !page.categories.is_empty() {
            let all_chips: Vec<(Option<String>, String, usize)> =
                std::iter::once((None, "全部".to_owned(), page.total))
                    .chain(
                        page.categories
                            .iter()
                            .map(|(name, count)| (Some(name.clone()), name.clone(), *count)),
                    )
                    .collect();
            // 分类有三十多个：全摊开会把结果列表挤没。默认只放「全部 + 前 7」，
            // 其余收进「更多分类」；展开后限高滚动，列表仍然看得见。
            // 也不用横向 ScrollArea —— 右栏只有三百来像素，会把 chip 从中间截断。
            const COLLAPSED: usize = 8;
            let show_all = self.palette_more_categories;
            let visible: Vec<(Option<String>, String, usize)> = if show_all {
                all_chips.clone()
            } else {
                all_chips.iter().take(COLLAPSED).cloned().collect()
            };
            let mut picked: Option<Option<String>> = None;
            let mut toggle_more = false;
            let scroll_height = if show_all { 150.0 } else { 0.0 };
            let mut body = |ui: &mut egui::Ui| {
                ui.horizontal_wrapped(|ui| {
                    ui.spacing_mut().item_spacing = egui::vec2(6.0, 6.0);
                    for (value, label, count) in &visible {
                        if yz_kernel::filter_chip(
                            ui,
                            &format!("{label} {count}"),
                            self.palette_category == *value,
                        )
                        .clicked()
                        {
                            picked = Some(value.clone());
                        }
                    }
                    if all_chips.len() > COLLAPSED
                        && yz_kernel::filter_chip(
                            ui,
                            if show_all {
                                "收起分类"
                            } else {
                                "更多分类"
                            },
                            false,
                        )
                        .clicked()
                    {
                        toggle_more = true;
                    }
                });
            };
            if show_all {
                egui::ScrollArea::vertical()
                    .id_salt("prompt-categories")
                    .max_height(scroll_height)
                    .auto_shrink([false, false])
                    .show(ui, body);
            } else {
                body(ui);
            }
            if let Some(category) = picked {
                self.palette_category = category;
                self.request_prompt_page(0);
            }
            if toggle_more {
                self.palette_more_categories = !show_all;
            }
            ui.add_space(10.0);
        }

        ui.label(
            egui::RichText::new(format!(
                "共 {} 条 · 点卡片填入，点「复制」只复制",
                page.total
            ))
            .size(11.0)
            .color(palette::MUTED),
        );
        if let Some(notice) = &self.palette_notice {
            ui.label(
                egui::RichText::new(notice)
                    .size(11.0)
                    .color(palette::ACCENT),
            );
        }
        ui.add_space(6.0);

        if page.items.is_empty() {
            ui.label(
                egui::RichText::new(if self.palette.is_waiting() {
                    "正在加载…"
                } else {
                    "没有匹配的提示词，换个关键词试试"
                })
                .size(12.0)
                .color(palette::MUTED),
            );
            return;
        }

        // 结果列表：点一行就填入画面描述；右下角「复制」只复制不填入。
        let mut picked: Option<String> = None;
        let mut copy_target: Option<String> = None;
        egui::ScrollArea::vertical()
            .id_salt("prompt-results")
            .auto_shrink([false, false])
            .max_height((ui.available_height() - 56.0).max(120.0))
            .show(ui, |ui| {
                for entry in &page.items {
                    let (rect, response) = ui.allocate_exact_size(
                        egui::vec2(ui.available_width(), 76.0),
                        egui::Sense::click(),
                    );
                    let hovered = response.hovered();
                    if hovered {
                        ui.painter().rect_filled(
                            rect,
                            egui::CornerRadius::same(5),
                            palette::FIELD_HOVER,
                        );
                    }
                    ui.painter().rect_stroke(
                        rect,
                        egui::CornerRadius::same(5),
                        egui::Stroke::new(1.0, palette::FIELD_LINE),
                        egui::StrokeKind::Inside,
                    );
                    let inner = rect.shrink2(egui::vec2(10.0, 8.0));
                    // 文字必须按卡片宽度截断：`painter.text` 不会自动换行/裁剪，
                    // 按固定字数截断会在窄面板里冲出卡片外（踩过）。
                    // 右侧留出「复制」按钮的位置，文字不要压到它下面。
                    let text_width = (inner.width() - 58.0).max(80.0);
                    let title_budget = ((text_width / 13.0) as usize).max(8);
                    let body_budget = ((text_width / 11.0) as usize).max(10);
                    let title = if entry.title.is_empty() {
                        "未命名".to_owned()
                    } else {
                        PromptEntry::fit(&entry.title, title_budget)
                    };
                    ui.painter().text(
                        egui::pos2(inner.left(), inner.top() + 6.0),
                        egui::Align2::LEFT_TOP,
                        title,
                        egui::FontId::proportional(13.0),
                        palette::TEXT,
                    );
                    ui.painter().text(
                        egui::pos2(inner.left(), inner.top() + 24.0),
                        egui::Align2::LEFT_TOP,
                        entry.summary(body_budget),
                        egui::FontId::proportional(11.0),
                        palette::MUTED,
                    );
                    ui.painter().text(
                        egui::pos2(inner.left(), inner.bottom() - 2.0),
                        egui::Align2::LEFT_BOTTOM,
                        &entry.category,
                        egui::FontId::proportional(10.0),
                        palette::ACCENT,
                    );
                    // 右下角的「复制」：单独一块交互区，按在它上面不该整行都被选中。
                    let copy_rect = egui::Rect::from_center_size(
                        egui::pos2(rect.right() - 30.0, rect.center().y),
                        egui::vec2(46.0, 24.0),
                    );
                    let copy = ui.interact(
                        copy_rect,
                        ui.id().with(("prompt-copy", &entry.id)),
                        egui::Sense::click(),
                    );
                    ui.painter().rect_filled(
                        copy_rect,
                        egui::CornerRadius::same(4),
                        if copy.hovered() {
                            palette::FIELD_HOVER
                        } else {
                            palette::FIELD
                        },
                    );
                    ui.painter().rect_stroke(
                        copy_rect,
                        egui::CornerRadius::same(4),
                        egui::Stroke::new(1.0, palette::FIELD_LINE),
                        egui::StrokeKind::Inside,
                    );
                    ui.painter().text(
                        copy_rect.center(),
                        egui::Align2::CENTER_CENTER,
                        "复制",
                        egui::FontId::proportional(11.0),
                        palette::TEXT,
                    );
                    if copy.clicked() {
                        copy_target = Some(entry.prompt.clone());
                    } else if response.clicked() {
                        picked = Some(entry.prompt.clone());
                    }
                    ui.add_space(6.0);
                }
            });
        if let Some(prompt) = copy_target {
            ui.ctx().copy_text(prompt);
            self.palette_notice = Some("提示词已复制到剪贴板".to_owned());
        }
        if let Some(prompt) = picked {
            self.prompt = prompt;
            self.palette_open = false;
        }

        // 分页
        ui.add_space(8.0);
        let pages = page.total.div_ceil(30).max(1);
        ui.horizontal(|ui| {
            let has_prev = self.palette_page_index > 0;
            if quiet_button_with(ui, "上一页", None, 64.0, 26.0, has_prev).clicked() && has_prev
            {
                let next = self.palette_page_index - 1;
                self.request_prompt_page(next);
            }
            ui.label(
                egui::RichText::new(format!("第 {}/{} 页", self.palette_page_index + 1, pages))
                    .size(11.0)
                    .color(palette::MUTED),
            );
            let has_next = self.palette_page_index + 1 < pages;
            if quiet_button_with(ui, "下一页", None, 64.0, 26.0, has_next).clicked() && has_next
            {
                let next = self.palette_page_index + 1;
                self.request_prompt_page(next);
            }
        });
    }

    /// 发起一次查询（分页 / 搜索 / 切分类都走这里）。
    fn request_prompt_page(&mut self, page_index: usize) {
        self.palette_page_index = page_index;
        self.palette_notice = None;
        let query = PromptQuery {
            text: self.palette_search.clone(),
            category: self.palette_category.clone(),
            offset: page_index * 30,
            limit: 30,
        };
        self.palette.request(query);
    }

    /// 令牌可能在设置面板里被改过：配置变了就重建 loader（换账号时不能复用旧缓存）。
    fn refresh_palette_config(&mut self) {
        let resolved = PromptConfig::resolve();
        if self.palette.config() == &resolved {
            return;
        }
        self.palette = PromptLoader::new(resolved);
        self.palette_page = None;
        self.palette_error = None;
        self.palette_category = None;
        self.palette_page_index = 0;
    }
    /// 画布：结果图（或示例图）按「适应窗口 / 放大」两种模式绘制。
    fn paint_canvas(
        ui: &mut egui::Ui,
        texture: Option<&egui::TextureHandle>,
        zoom: f32,
        height: f32,
        is_sample: bool,
    ) {
        let width = ui.available_width();
        if zoom > 0.0
            && let Some(texture) = texture
        {
            let wanted = texture.size_vec2() * zoom;
            egui::ScrollArea::both()
                .auto_shrink([false, false])
                .max_height(height)
                .show(ui, |ui| {
                    let (rect, _) = ui.allocate_exact_size(wanted, egui::Sense::hover());
                    ui.painter().image(
                        texture.id(),
                        rect,
                        egui::Rect::from_min_max(egui::pos2(0.0, 0.0), egui::pos2(1.0, 1.0)),
                        egui::Color32::WHITE,
                    );
                });
            return;
        }

        let (rect, _) = ui.allocate_exact_size(egui::vec2(width, height), egui::Sense::hover());
        let painter = ui.painter();
        painter.rect_filled(rect, egui::CornerRadius::same(7), palette::CANVAS);
        painter.rect_stroke(
            rect,
            egui::CornerRadius::same(7),
            egui::Stroke::new(1.0, palette::LINE),
            egui::StrokeKind::Inside,
        );

        let Some(texture) = texture else {
            painter.text(
                rect.center(),
                egui::Align2::CENTER_CENTER,
                "还没有画面",
                egui::FontId::proportional(14.0),
                palette::MUTED,
            );
            return;
        };

        // 等比缩放居中（contain），不裁切
        let tex = texture.size_vec2();
        let scale = (rect.width() / tex.x)
            .min(rect.height() / tex.y)
            .max(0.0001);
        let draw = tex * scale;
        let image_rect = egui::Rect::from_center_size(rect.center(), draw);
        painter.image(
            texture.id(),
            image_rect,
            egui::Rect::from_min_max(egui::pos2(0.0, 0.0), egui::pos2(1.0, 1.0)),
            egui::Color32::WHITE,
        );

        // 示例图打角标：不让人误以为这是自己生成的
        if is_sample {
            let label = "示例预览";
            let galley = painter.layout_no_wrap(
                label.to_owned(),
                egui::FontId::proportional(11.0),
                palette::PAPER,
            );
            let size = galley.size() + egui::vec2(12.0, 6.0);
            let tag_rect =
                egui::Rect::from_min_size(rect.left_top() + egui::vec2(12.0, 12.0), size);
            painter.rect_filled(
                tag_rect,
                egui::CornerRadius::same(3),
                palette::INK.gamma_multiply(0.78),
            );
            painter.galley(
                tag_rect.center() - galley.size() * 0.5,
                galley,
                palette::PAPER,
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn module() -> GenerateModule {
        GenerateModule::new(None, None)
    }

    #[test]
    fn keyboard_submit_needs_a_prompt() {
        let mut module = module();
        assert!(module.keyboard_submit().is_none(), "空描述不该提交");
        module.prompt = "   ".to_owned();
        assert!(module.keyboard_submit().is_none(), "只有空白也不该提交");
    }

    #[test]
    fn keyboard_submit_matches_the_button() {
        let mut module = module();
        module.prompt = "  现代东方庭院  ".to_owned();
        module.aspect_ratio = AspectRatio::Portrait;
        module.size = OutputSize::Large;
        module.count = BatchCount::Two;
        let command = module.keyboard_submit().expect("应当能提交");
        let ModuleCommand::SubmitImageJob(request) = command else {
            panic!("应当产生生成任务，实际是 {command:?}");
        };
        assert_eq!(request.prompt, "现代东方庭院", "应当 trim");
        assert_eq!(request.operation, ImageOperation::Generate);
        assert_eq!(request.aspect_ratio, AspectRatio::Portrait);
        // 竖版 1536 长边 → 宽 1024
        assert_eq!((request.width, request.height), (1024, 1536));
        assert_eq!(request.count, 2);
    }

    #[test]
    fn busy_blocks_keyboard_submit() {
        let mut module = module();
        module.prompt = "庭院".to_owned();
        module.busy = true;
        assert!(module.keyboard_submit().is_none(), "正在生成时不该重复提交");
    }

    #[test]
    fn escape_closes_the_prompt_drawer() {
        let mut module = module();
        module.palette_open = true;
        module.on_escape();
        assert!(!module.palette_open, "Esc 应当收起抽屉");
    }
}
