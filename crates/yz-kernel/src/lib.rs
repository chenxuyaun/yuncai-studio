#[cfg(feature = "egui")]
pub use eframe::egui;

mod auth;
mod credentials;
mod history;
mod job;
mod prompts;
mod provider;
mod settings;
#[cfg(feature = "egui")]
pub mod ui_kit;
mod user_data;

pub use auth::{
    AuthError, AuthMode, AuthOutcome, AuthRunner, AuthSession, authenticate, request_password_code,
    reset_password, verify_token,
};
pub use credentials::{
    MEDIA_BRIDGE_TARGET, PROMPT_TARGET, delete as delete_secret, delete_prompt_token,
    load as load_secret, load_prompt_token, save as save_secret, save_prompt_token,
};
pub use history::{HistoryDb, HistoryEntry};
pub use job::{Job, JobQueue, JobStatus};
pub use prompts::{
    PromptClient, PromptConfig, PromptEntry, PromptLoader, PromptPage, PromptQuery, TokenOrigin,
    api_base_url,
};
pub use provider::{
    BridgeConfig, BridgeProvider, DEFAULT_BRIDGE_URL, DEFAULT_VOLC_MODEL, DEFAULT_VOLC_URL,
    DisconnectedProvider, ImageProvider, MAX_SOURCE_IMAGE_BYTES, MockImageProvider,
    OpenAiImageProvider, VolcengineConfig, VolcengineProvider, active_provider,
    delete_bridge_config, delete_volcengine_config, resolve_bridge_config, save_bridge_config,
    save_volcengine_config, validate_credential_url,
};
pub use settings::AppSettings;
#[cfg(feature = "egui")]
pub use ui_kit::{
    Glyph, accent_button, field_label, filter_chip, label_with_rule, nav_item, paint_glyph,
    quiet_button, quiet_button_with, ratio_card, section_label, select_value, show_empty_zone,
    show_empty_zone_h, show_image_canvas, tag, text_link,
};
pub use user_data::{UserData, default_data_root};

use std::path::PathBuf;

#[cfg(feature = "egui")]
pub mod palette {
    use eframe::egui::Color32;

    pub const INK: Color32 = Color32::from_rgb(23, 27, 31);
    /// 导航选中项底色（比 INK 亮一档，靠底色区分，不加描边）。
    pub const INK_SOFT: Color32 = Color32::from_rgb(38, 43, 49);
    /// 导航悬停底色（几乎与 INK 齐平，只做轻微反馈）。
    pub const INK_HOVER: Color32 = Color32::from_rgb(31, 36, 41);
    pub const PAPER: Color32 = Color32::from_rgb(230, 227, 220);
    pub const PANEL: Color32 = Color32::from_rgb(244, 242, 237);
    pub const CANVAS: Color32 = Color32::from_rgb(237, 234, 227);
    pub const LINE: Color32 = Color32::from_rgb(211, 208, 200);
    /// 输入框/次级按钮的底（比面板更亮一档）。
    pub const FIELD: Color32 = Color32::from_rgb(251, 250, 247);
    pub const FIELD_HOVER: Color32 = Color32::from_rgb(255, 255, 255);
    pub const FIELD_LINE: Color32 = Color32::from_rgb(222, 219, 211);
    pub const ACCENT: Color32 = Color32::from_rgb(240, 90, 54);
    pub const ACCENT_HOVER: Color32 = Color32::from_rgb(225, 82, 48);
    pub const ACCENT_PRESSED: Color32 = Color32::from_rgb(208, 70, 38);
    /// 选中卡片的浅橙底。
    pub const ACCENT_SOFT: Color32 = Color32::from_rgb(253, 237, 232);
    pub const TEXT: Color32 = Color32::from_rgb(32, 36, 41);
    pub const MUTED: Color32 = Color32::from_rgb(119, 118, 111);
    pub const SIDEBAR_TEXT: Color32 = Color32::from_rgb(235, 234, 229);
    /// 导航未选中项的文字与图标（深底上要够亮但不能抢）。
    pub const NAV_MUTED: Color32 = Color32::from_rgb(154, 158, 162);
}

/// 切图资产 ID 的唯一出处。
///
/// 设计稿切图放在 `assets/images/yunzhang_slices/`，模块**只引用这里的常量**，
/// 不把路径写死在页面代码里 —— 美术换图时只换文件，代码不动。
/// 这些是设计稿裁切出来的占位素材（见 `切图说明.json`），不是最终品牌资源。
pub mod resources {
    /// 品牌标识（六边形）。
    pub const BRAND_MARK: &str = "images/yunzhang_slices/brand-mark.png";
    /// 生成页的示例预览图（结果为空时的默认画布内容）。
    pub const PREVIEW_SAMPLE: &str = "images/yunzhang_slices/preview-main.png";
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ModuleId {
    Generate,
    Edit,
    History,
}

#[derive(Clone, Copy, Debug)]
pub struct ModuleDescriptor {
    pub id: ModuleId,
    pub nav_label: &'static str,
    pub page_title: &'static str,
    pub subtitle: &'static str,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum AspectRatio {
    Square,
    /// 16:9 横幅（视频封面 / 插画常用）。
    Wide,
    #[default]
    Landscape,
    /// 3:4 竖幅（人像海报常用，介于方形与 2:3 之间）。
    Tall,
    Portrait,
}

impl AspectRatio {
    pub const ALL: [Self; 5] = [
        Self::Square,
        Self::Wide,
        Self::Landscape,
        Self::Tall,
        Self::Portrait,
    ];

    pub const fn label(self) -> &'static str {
        match self {
            Self::Square => "1:1",
            Self::Wide => "16:9",
            Self::Landscape => "3:2",
            Self::Tall => "3:4",
            Self::Portrait => "2:3",
        }
    }

    pub const fn dimensions(self) -> (u32, u32) {
        match self {
            Self::Square => (1024, 1024),
            Self::Wide => (1536, 864),
            Self::Landscape => (1536, 1024),
            Self::Tall => (1024, 1365),
            Self::Portrait => (1024, 1536),
        }
    }
}

impl ImageJobRequest {
    /// 与 [`ImageJobRequest::new`] 同义的缺省构造（测试与旧壳共用）。
    pub fn new(operation: ImageOperation, prompt: impl Into<String>) -> Self {
        Self {
            operation,
            prompt: prompt.into(),
            source_image: None,
            source_images: Vec::new(),
            mask_image: None,
            negative_prompt: None,
            preferred_provider_id: None,
            aspect_ratio: AspectRatio::default(),
            width: 1024,
            height: 1024,
            count: 1,
        }
    }

    /// 实际要传的参考图顺序：`source_image` 在前，`source_images` 依次在后；去重但保序。
    /// 单图调用（旧路径）返回 1 个元素，行为与扩展前一致。
    pub fn sources(&self) -> Vec<&std::path::Path> {
        let mut out: Vec<&std::path::Path> = Vec::new();
        for path in self.source_image.iter().chain(self.source_images.iter()) {
            let candidate = path.as_path();
            if out.iter().any(|existing| *existing == candidate) {
                continue;
            }
            out.push(candidate);
        }
        out
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ImageOperation {
    Generate,
    Edit,
}

#[derive(Clone, Debug)]
pub struct ImageJobRequest {
    pub operation: ImageOperation,
    pub prompt: String,
    pub source_image: Option<PathBuf>,
    /// 多参考图（M2-4）：火山方舟的 `image` 字段本来就是数组，最多 14 张。
    /// 这里与 `source_image` **合并**使用（`source_image` 在前），旧调用只填单张也照旧工作。
    pub source_images: Vec<PathBuf>,
    /// 局部重绘遮罩图（白色区域重绘、黑色保留）；不支持的通道必须显式报错，禁止静默忽略。
    pub mask_image: Option<PathBuf>,
    /// 反向约束（负面提示词）：协议支持的服务作为独立字段发送；
    /// 不支持的服务忽略该字段——上层界面必须如实标注「该通道不保证生效」，
    /// 不允许出现「界面有输入框但参数从未离开进程」的摆设。
    pub negative_prompt: Option<String>,
    /// 语义路由指定的模型服务 ID（来自模型中心）；None 时按全局默认出图服务执行。
    pub preferred_provider_id: Option<String>,
    pub aspect_ratio: AspectRatio,
    pub width: u32,
    pub height: u32,
    pub count: u8,
}

#[derive(Clone, Debug)]
pub enum ModuleCommand {
    SubmitImageJob(ImageJobRequest),
    /// 把一段提示词交给生成页（历史页「复用提示词」）。
    /// 跨模块的通信只走这个枚举，模块之间不互相引用。
    ReusePrompt(String),
}

#[cfg(feature = "egui")]
pub trait FeatureModule {
    fn descriptor(&self) -> ModuleDescriptor;
    fn show_preview(&mut self, ui: &mut egui::Ui);
    fn show_controls(&mut self, ui: &mut egui::Ui) -> Option<ModuleCommand>;
    fn on_dropped_files(&mut self, _files: &[egui::DroppedFile]) {}
    /// 外部打开一张图（命令行参数、资源管理器「打开方式」）。
    /// 拖放与文件选择走的是同一段载入逻辑，这里只是另一个入口。
    fn on_open_path(&mut self, _path: &std::path::Path) {}
    /// 接收复用过来的提示词（来自历史页）。
    fn prefill_prompt(&mut self, _prompt: &str) {}
    /// Ctrl+Enter：把当前页的主操作提交出去（生成 / 生成修改版）。
    /// 默认没有主操作，返回 `None`。
    fn keyboard_submit(&mut self) -> Option<ModuleCommand> {
        None
    }
    /// Esc：收起模块自己的浮层（例如生成页的提示词库抽屉）。
    fn on_escape(&mut self) {}
    /// 全局忙碌状态（有任务正在生成）。模块据此一致地禁用提交与显示进行中。
    fn on_busy_changed(&mut self, _busy: bool) {}
    /// 任务完成广播：桌面把产出资产路径交给各模块（如生成/修改页展示结果图）。
    fn on_job_finished(&mut self, _asset_path: &std::path::Path) {}
}

/// 支持的图片扩展名（拖放/文件选择/命令行打开共用一处）。
pub const SUPPORTED_IMAGE_EXTENSIONS: [&str; 4] = ["png", "jpg", "jpeg", "webp"];

/// 路径是否是支持的图片格式。**只看扩展名**，不读文件内容 ——
/// 真正的解码成败由载入环节给出提示，这里不做半吊子校验。
pub fn is_supported_image(path: &std::path::Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| SUPPORTED_IMAGE_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

#[cfg(feature = "egui")]
pub fn show_empty_canvas(ui: &mut egui::Ui, headline: &str, detail: &str) {
    show_empty_canvas_opt(ui, None, headline, detail);
}

/// 空态画布，可选插图（资源存在时优先显示，否则回落符号占位）。
///
/// 版式：插图在上、标题在中、说明在下，三者**各自占位**（`show_asset_image` 会真的
/// 申请空间）。早前的写法把插图按「可用区域的 320×220」画、又用 `centered_and_justified`
/// 叠一层，结果插图和文字压在一起、网格底纹还铺满整块画布，看起来像渲染坏了。
#[cfg(feature = "egui")]
pub fn show_empty_canvas_opt(
    ui: &mut egui::Ui,
    illustration_rel: Option<&str>,
    headline: &str,
    detail: &str,
) {
    let available = ui.available_size();
    let size = egui::vec2(available.x.max(360.0), available.y.max(260.0));
    egui::Frame::new()
        .fill(palette::CANVAS)
        .stroke(egui::Stroke::new(1.0, palette::LINE))
        .corner_radius(egui::CornerRadius::same(7))
        .inner_margin(egui::Margin::same(24))
        .show(ui, |ui| {
            let inner = size - egui::vec2(48.0, 48.0);
            ui.set_min_size(inner);
            ui.allocate_ui_with_layout(inner, egui::Layout::top_down(egui::Align::Center), |ui| {
                // 插图占上半区，最多 240×170 —— 只做点缀，不铺满整块画布。
                let illo_h = (inner.y * 0.42).clamp(80.0, 170.0);
                let illo_w = (inner.x * 0.45).clamp(160.0, 240.0);
                ui.add_space(((inner.y - illo_h) * 0.30).max(8.0));
                let drawn = illustration_rel
                    .map(|rel| show_asset_image(ui, rel, egui::vec2(illo_w, illo_h)))
                    .unwrap_or(false);
                if !drawn {
                    let (rect, _) =
                        ui.allocate_exact_size(egui::vec2(illo_w, illo_h), egui::Sense::hover());
                    paint_glyph(ui.painter(), Glyph::Sparkle, rect.center(), palette::LINE);
                }
                ui.add_space(18.0);
                ui.label(
                    egui::RichText::new(headline)
                        .size(17.0)
                        .strong()
                        .color(palette::TEXT),
                );
                ui.add_space(6.0);
                ui.label(egui::RichText::new(detail).size(13.0).color(palette::MUTED));
            });
        });
}

#[cfg(feature = "egui")]
pub fn primary_button(ui: &mut egui::Ui, label: &str, width: f32) -> egui::Response {
    ui.add_sized(
        [width, 46.0],
        egui::Button::new(
            egui::RichText::new(label)
                .color(egui::Color32::WHITE)
                .strong(),
        )
        .fill(palette::ACCENT)
        .corner_radius(egui::CornerRadius::same(5)),
    )
}

/// 解码本地图片为 egui 纹理数据（PNG/JPG/WebP）。失败返回 `None`。
#[cfg(feature = "egui")]
pub fn load_color_image(path: &std::path::Path) -> Option<egui::ColorImage> {
    let image = image::open(path).ok()?;
    let rgba = image.to_rgba8();
    let (width, height) = rgba.dimensions();
    Some(egui::ColorImage::from_rgba_unmultiplied(
        [width as usize, height as usize],
        &rgba,
    ))
}

/// 读取本地图片像素尺寸（不加载整图）。
pub fn image_dimensions(path: &std::path::Path) -> Option<(u32, u32)> {
    let reader = image::ImageReader::open(path).ok()?;
    reader.into_dimensions().ok()
}

/// 按内容识别图像格式（PNG/WebP/JPEG），返回扩展名。
/// 从服务端错误正文里挑出人能看懂的原因：JSON 的 `message` / `error.message` / `error` 字符串，
/// 否则用原文前 120 字。**只报状态码等于让用户猜**（真机踩过：音色不支持却只显示「HTTP 400」）。
///
/// 约定：正文为空返回空串（调用方据此决定只报状态码）。
pub fn error_reason(body: &str) -> String {
    let trimmed = body.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let parsed = serde_json::from_str::<serde_json::Value>(trimmed)
        .ok()
        .and_then(|value| {
            value
                .get("message")
                .and_then(|item| item.as_str())
                .or_else(|| {
                    value
                        .pointer("/error/message")
                        .and_then(|item| item.as_str())
                })
                .or_else(|| value.get("error").and_then(|item| item.as_str()))
                .or_else(|| value.get("code").map(|_| ""))
                .map(|item| item.to_owned())
        });
    let text = parsed.unwrap_or_else(|| trimmed.to_owned());
    text.chars().take(120).collect()
}
pub fn detect_image_ext(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("png")
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("webp")
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Some("jpg")
    } else {
        None
    }
}

/// 定位随程序分发的资源文件。查找顺序：
/// 1. 可执行文件旁的 `assets/<rel>`；2. 当前工作目录 `assets/<rel>`。
pub fn asset_path(rel: &str) -> Option<PathBuf> {
    let rel = rel.trim_start_matches('/');
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let candidate = dir.join("assets").join(rel);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    let candidate = PathBuf::from("assets").join(rel);
    candidate.is_file().then_some(candidate)
}

/// 编译期内嵌资源（发行单 EXE 自包含；美术终稿替换后仍以文件优先）。
pub fn embedded_asset(rel: &str) -> Option<&'static [u8]> {
    match rel.trim_start_matches('/') {
        "branding/app-logo-horizontal.png" => Some(include_bytes!(
            "../../../assets/branding/app-logo-horizontal.png"
        )),
        "branding/app-icon-256.png" => {
            Some(include_bytes!("../../../assets/branding/app-icon-256.png"))
        }
        "modules/generate/nav-icon.png" => Some(include_bytes!(
            "../../../assets/modules/generate/nav-icon.png"
        )),
        "modules/edit/nav-icon.png" => {
            Some(include_bytes!("../../../assets/modules/edit/nav-icon.png"))
        }
        "modules/history/nav-icon.png" => Some(include_bytes!(
            "../../../assets/modules/history/nav-icon.png"
        )),
        "illustrations/empty-canvas.png" => Some(include_bytes!(
            "../../../assets/illustrations/empty-canvas.png"
        )),
        "illustrations/empty-edit.png" => Some(include_bytes!(
            "../../../assets/illustrations/empty-edit.png"
        )),
        "illustrations/empty-history.png" => Some(include_bytes!(
            "../../../assets/illustrations/empty-history.png"
        )),
        // 设计稿切图（占位素材，美术换图后仍是同名同路径）
        "images/yunzhang_slices/brand-mark.png" => Some(include_bytes!(
            "../../../assets/images/yunzhang_slices/brand-mark.png"
        )),
        "images/yunzhang_slices/preview-main.png" => Some(include_bytes!(
            "../../../assets/images/yunzhang_slices/preview-main.png"
        )),
        _ => None,
    }
}

/// 获取资源字节：磁盘文件优先，缺失回退内嵌。
pub fn asset_bytes(rel: &str) -> Option<Vec<u8>> {
    if let Some(path) = asset_path(rel) {
        if let Ok(bytes) = std::fs::read(path) {
            return Some(bytes);
        }
    }
    embedded_asset(rel).map(<[u8]>::to_vec)
}

/// 应用统一视觉风格（建筑制图工作台）：硬朗少圆角、层级色、朱橙强调。
/// 应在应用启动时、设置字体后调用一次。
#[cfg(feature = "egui")]
pub fn apply_app_style(ctx: &egui::Context) {
    ctx.style_mut_of(egui::Theme::Light, |style| {
        style.spacing.item_spacing = egui::vec2(10.0, 8.0);
        style.spacing.button_padding = egui::vec2(14.0, 7.0);
        style.spacing.interact_size = egui::vec2(30.0, 22.0);
        style.spacing.indent = 14.0;
        style.spacing.window_margin = egui::Margin::same(12);

        let visuals = &mut style.visuals;
        visuals.override_text_color = Some(palette::TEXT);
        visuals.faint_bg_color = palette::LINE;
        visuals.extreme_bg_color = palette::CANVAS;
        visuals.window_fill = palette::PANEL;
        visuals.window_stroke = egui::Stroke::new(1.0, palette::LINE);
        visuals.window_corner_radius = egui::CornerRadius::same(4);
        visuals.menu_corner_radius = egui::CornerRadius::same(3);
        visuals.selection.bg_fill = palette::ACCENT;
        // 选中项的文字要能在朱橙底上读：egui 用 `selection.stroke` 的颜色画选中文字。
        visuals.selection.stroke = egui::Stroke::new(1.0, egui::Color32::WHITE);

        let corner = egui::CornerRadius::same(4);
        {
            let w = &mut visuals.widgets;
            for state in [&mut w.inactive, &mut w.hovered, &mut w.active, &mut w.open] {
                state.corner_radius = corner;
            }
            w.noninteractive.bg_fill = palette::PANEL;
            w.noninteractive.bg_stroke = egui::Stroke::new(1.0, palette::LINE);
            w.noninteractive.fg_stroke = egui::Stroke::new(1.0, palette::TEXT);

            // 常规控件（下拉框、勾选、普通按钮）= 浅底细边，和设计稿输入框同款。
            // ⚠️ 别把 hover 设成朱橙实底：下拉框一悬停就整块变橙，比设计稿重得多，
            // 而且下拉项滚过去一片橙。强调色只留给「选中 / 打开 / 主按钮」。
            w.inactive.bg_fill = palette::FIELD;
            w.inactive.weak_bg_fill = palette::FIELD;
            w.inactive.bg_stroke = egui::Stroke::new(1.0, palette::FIELD_LINE);
            w.inactive.fg_stroke = egui::Stroke::new(1.0, palette::TEXT);

            w.hovered.bg_fill = palette::FIELD_HOVER;
            w.hovered.weak_bg_fill = palette::FIELD_HOVER;
            w.hovered.bg_stroke = egui::Stroke::new(1.0, palette::MUTED);
            w.hovered.fg_stroke = egui::Stroke::new(1.0, palette::TEXT);

            w.active.bg_fill = palette::ACCENT_SOFT;
            w.active.weak_bg_fill = palette::ACCENT_SOFT;
            w.active.bg_stroke = egui::Stroke::new(1.0, palette::ACCENT);
            w.active.fg_stroke = egui::Stroke::new(1.0, palette::TEXT);

            w.open.bg_fill = palette::FIELD;
            w.open.weak_bg_fill = palette::FIELD;
            w.open.bg_stroke = egui::Stroke::new(1.0, palette::ACCENT);
            w.open.fg_stroke = egui::Stroke::new(1.0, palette::TEXT);
        }
    });
}

/// 绘制制图网格底纹（淡网格 + 每隔若干格的深网格），用于空态画布等。
#[cfg(feature = "egui")]
pub fn draw_grid_background(ui: &egui::Ui, rect: egui::Rect) {
    let painter = ui.painter();
    let step = 28.0f32;
    let major = 140.0f32;
    let mut x = rect.left().ceil();
    while x < rect.right() {
        let is_major = ((x - rect.left()) % major).abs() < 0.5;
        let color = if is_major {
            palette::MUTED.gamma_multiply(0.35)
        } else {
            palette::LINE.gamma_multiply(0.9)
        };
        painter.line_segment(
            [egui::pos2(x, rect.top()), egui::pos2(x, rect.bottom())],
            egui::Stroke::new(if is_major { 1.2 } else { 1.0 }, color),
        );
        x += step;
    }
    let mut y = rect.top().ceil();
    while y < rect.bottom() {
        let is_major = ((y - rect.top()) % major).abs() < 0.5;
        let color = if is_major {
            palette::MUTED.gamma_multiply(0.35)
        } else {
            palette::LINE.gamma_multiply(0.9)
        };
        painter.line_segment(
            [egui::pos2(rect.left(), y), egui::pos2(rect.right(), y)],
            egui::Stroke::new(if is_major { 1.2 } else { 1.0 }, color),
        );
        y += step;
    }
}

/// 加载系统中文字体（微软黑体/雅黑等）并以 fallback 追加，
/// 解决 egui 默认字体不含 CJK 导致的「方块乱码」。应在应用启动时调用一次。
#[cfg(feature = "egui")]
pub fn install_system_cjk_fonts(ctx: &egui::Context) {
    let candidates = [
        "C:/Windows/Fonts/simhei.ttf",
        "C:/Windows/Fonts/msyh.ttc",
        "C:/Windows/Fonts/Deng.ttf",
        "C:/Windows/Fonts/msyhbd.ttc",
    ];
    for path in candidates {
        let Ok(bytes) = std::fs::read(path) else {
            continue;
        };
        if bytes.is_empty() {
            continue;
        }
        let mut fonts = egui::FontDefinitions::default();
        fonts.font_data.insert(
            "cjk".to_owned(),
            std::sync::Arc::new(egui::FontData::from_owned(bytes)),
        );
        for family in [egui::FontFamily::Proportional, egui::FontFamily::Monospace] {
            fonts
                .families
                .entry(family)
                .or_default()
                .push("cjk".to_owned());
        }
        ctx.set_fonts(fonts);
        break;
    }
}

/// 解码随程序分发的资源图片（磁盘优先，内嵌兜底；均缺失返回 None）。
#[cfg(feature = "egui")]
pub fn load_asset_color_image(rel: &str) -> Option<egui::ColorImage> {
    let bytes = asset_bytes(rel)?;
    let image = image::load_from_memory(&bytes).ok()?;
    let rgba = image.to_rgba8();
    let (width, height) = rgba.dimensions();
    Some(egui::ColorImage::from_rgba_unmultiplied(
        [width as usize, height as usize],
        &rgba,
    ))
}

/// 生成（或复用）资产图的缩略图缓存。缓存落在 `user_data.root()/thumbs`，
/// 文件名与资产同名但扩展名为 `.jpg`。返回缓存路径。
/// 删掉某张资产对应的缩略图缓存（资产被删时调用，免得缓存越积越多）。
pub fn remove_thumbnail(user_data: &UserData, asset: &std::path::Path) {
    let Some(file_name) = asset.file_name().and_then(|name| name.to_str()) else {
        return;
    };
    let cached = user_data
        .root()
        .join("thumbs")
        .join(format!("{file_name}.jpg"));
    let _ = std::fs::remove_file(cached);
}
pub fn ensure_thumbnail(user_data: &UserData, asset: &std::path::Path) -> Option<PathBuf> {
    let thumbs = user_data.root().join("thumbs");
    std::fs::create_dir_all(&thumbs).ok()?;
    let file_name = asset.file_name()?.to_string_lossy().to_string();
    let cached = thumbs.join(format!("{file_name}.jpg"));
    if cached.is_file() {
        return Some(cached);
    }
    let image = image::open(asset).ok()?;
    let thumb = image.thumbnail(256, 256);
    let mut buffer = std::io::Cursor::new(Vec::new());
    thumb.write_to(&mut buffer, image::ImageFormat::Jpeg).ok()?;
    std::fs::write(&cached, buffer.into_inner()).ok()?;
    Some(cached)
}

/// 屏幕逻辑尺寸太小会把固定两栏布局挤爆（200% 缩放的 1440×900 屏只有 720×450 逻辑像素，
/// 左导航 150 + 右面板 384 就占掉一大半）。这里把缩放系数压到「至少 1280×800 逻辑像素」为止：
/// 100% 缩放的普通屏（ppp=1）完全不受影响，高缩放小屏则换成更小的缩放换更多可用空间。
///
/// 注意：物理像素 = 逻辑点 × ppp 恒等，所以每帧重算得到的是同一个目标值，不会来回抖。
#[cfg(feature = "egui")]
pub fn clamp_ui_scale(ctx: &egui::Context) {
    let ppp = ctx.pixels_per_point();
    let physical = ctx.content_rect().size() * ppp;
    if physical.x < 1.0 || physical.y < 1.0 {
        return;
    }
    let max_ppp = (physical.x / 1280.0).min(physical.y / 800.0);
    let target = ppp.min(max_ppp).max(1.0);
    if (target - ppp).abs() > 0.01 {
        ctx.set_pixels_per_point(target);
    }
}

/// 资产图纹理（带缓存）。**每帧都 `load_texture` 会重复上传同一张图**，
/// 导航图标、品牌标识这种常驻元素必须走缓存。
#[cfg(feature = "egui")]
pub fn asset_texture(ctx: &egui::Context, rel: &str) -> Option<egui::TextureHandle> {
    let key = egui::Id::new(("yz-asset-texture", rel));
    if let Some(handle) = ctx.data(|data| data.get_temp::<egui::TextureHandle>(key)) {
        return Some(handle);
    }
    let image = load_asset_color_image(rel)?;
    let handle = ctx.load_texture(format!("asset:{rel}"), image, egui::TextureOptions::LINEAR);
    ctx.data_mut(|data| data.insert_temp(key, handle.clone()));
    Some(handle)
}

/// 若资源存在，在指定尺寸内等比绘制；不存在则返回 false（调用方决定占位）。
#[cfg(feature = "egui")]
pub fn show_asset_image(ui: &mut egui::Ui, rel: &str, size: egui::Vec2) -> bool {
    let Some(texture) = asset_texture(ui.ctx(), rel) else {
        return false;
    };
    // ⚠️ 必须 `allocate_exact_size` 占住这块地方：只 `painter().image()` 不申请空间的话，
    // 后续控件仍从原光标位置开始排 —— 品牌标识会被「云章」文字压住，
    // 空态插图会和标题并排挤在一起（两处都踩过）。
    let (slot, _) = ui.allocate_exact_size(size, egui::Sense::hover());
    let tex_size = texture.size_vec2();
    let scale = (size.x / tex_size.x).min(size.y / tex_size.y).min(1.0);
    let draw_size = tex_size * scale;
    let rect = egui::Rect::from_center_size(slot.center(), draw_size);
    ui.painter().image(
        texture.id(),
        rect,
        egui::Rect::from_min_max(egui::pos2(0.0, 0.0), egui::pos2(1.0, 1.0)),
        egui::Color32::WHITE,
    );
    true
}

/// 把纹理按目标区域等比缩放居中绘制（保持宽高比）。
#[cfg(feature = "egui")]
pub fn show_fitted_image(ui: &mut egui::Ui, texture: &egui::TextureHandle, size: egui::Vec2) {
    let tex_size = texture.size_vec2();
    let scale = (size.x / tex_size.x).min(size.y / tex_size.y).min(1.0);
    let draw_size = tex_size * scale;
    let pos = ui.cursor().min + ((size - draw_size) * 0.5).max(egui::Vec2::ZERO);
    let rect = egui::Rect::from_min_size(pos, draw_size);
    ui.painter().image(
        texture.id(),
        rect,
        egui::Rect::from_min_max(egui::pos2(0.0, 0.0), egui::pos2(1.0, 1.0)),
        egui::Color32::WHITE,
    );
}

#[cfg(test)]
mod error_reason_tests {
    use super::error_reason;

    #[test]
    fn picks_readable_reason_from_common_shapes() {
        assert_eq!(error_reason(""), "");
        assert_eq!(error_reason("   "), "");
        assert_eq!(
            error_reason(r#"{"message":"Invalid voice."}"#),
            "Invalid voice."
        );
        assert_eq!(
            error_reason(r#"{"error":{"message":"余额不足"}}"#),
            "余额不足"
        );
        assert_eq!(error_reason(r#"{"error":"bad key"}"#), "bad key");
        assert_eq!(error_reason("纯文本"), "纯文本");
        let long = "x".repeat(400);
        assert_eq!(
            error_reason(&long).chars().count(),
            120,
            "超长要截断到 120 字"
        );
    }
}
