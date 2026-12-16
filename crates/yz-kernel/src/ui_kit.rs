//! 设计稿的共用控件。
//!
//! 设计语言是「现代建筑制图工作台」：暖纸灰底、石墨黑导航、朱橙强调；
//! 模块拼接感来自网格与对齐，不靠阴影和圆角堆叠。
//!
//! **为什么这些控件是自绘的**：egui 默认 `Button` 吃全局 `widgets.hovered.bg_fill`，
//! 而应用主题把 hover 底色设成了强调色 —— 次级按钮（放大 / 适应窗口 / 另存为）一悬停
//! 就变成一块橙，和设计稿的「浅底细边」完全不是一回事。自绘才能让每个控件自己决定
//! 静止/悬停/按下的样子，并且**统一在同一个文件里**，模块不各写一套。

use eframe::egui;

use crate::palette;
use crate::{AspectRatio, asset_texture};

/// 分区标题：左侧朱橙竖条 + 粗体标题（设计稿「创作设置」）。
/// 文字链接：没有边框和底色，hover 时变色 + 手型光标。
///
/// 登录页的「忘记密码 / 注册一个 / 返回登录」用它 —— 用按钮画出来会像三个药丸，
/// 在表单里抢主操作的注意力。
pub fn text_link(ui: &mut egui::Ui, label: &str) -> egui::Response {
    let response = ui.add(
        egui::Label::new(egui::RichText::new(label).size(11.5).color(palette::MUTED))
            .sense(egui::Sense::click()),
    );
    if response.hovered() {
        ui.ctx().set_cursor_icon(egui::CursorIcon::PointingHand);
        // 悬停时补一条下划线，比换色更明确
        let rect = response.rect;
        ui.painter().line_segment(
            [
                egui::pos2(rect.left(), rect.bottom() + 1.0),
                egui::pos2(rect.right(), rect.bottom() + 1.0),
            ],
            egui::Stroke::new(1.0, palette::ACCENT),
        );
    }
    response
}
pub fn section_label(ui: &mut egui::Ui, text: &str, size: f32) {
    ui.scope(|ui| {
        ui.spacing_mut().item_spacing.x = 8.0;
        ui.horizontal(|ui| {
            let (rect, _) =
                ui.allocate_exact_size(egui::vec2(3.0, size + 3.0), egui::Sense::hover());
            ui.painter()
                .rect_filled(rect, egui::CornerRadius::same(2), palette::ACCENT);
            ui.label(
                egui::RichText::new(text)
                    .size(size)
                    .strong()
                    .color(palette::TEXT),
            );
        });
    });
}

/// 小标签（画面描述 / 图片比例 / 图片尺寸）。
pub fn field_label(ui: &mut egui::Ui, text: &str) {
    ui.label(
        egui::RichText::new(text)
            .size(13.0)
            .strong()
            .color(palette::TEXT),
    );
}

/// 标签 + 向右延伸的细线（设计稿「最近生成 ————————」）。
pub fn label_with_rule(ui: &mut egui::Ui, text: &str) {
    ui.horizontal(|ui| {
        ui.label(
            egui::RichText::new(text)
                .size(15.0)
                .strong()
                .color(palette::TEXT),
        );
        ui.add_space(10.0);
        let width = ui.available_width().max(0.0);
        let (rect, _) = ui.allocate_exact_size(egui::vec2(width, 1.0), egui::Sense::hover());
        let y = rect.center().y;
        ui.painter().line_segment(
            [egui::pos2(rect.left(), y), egui::pos2(rect.right(), y)],
            egui::Stroke::new(1.0, palette::LINE),
        );
    });
}

/// 次级按钮：浅底 + 细边 + 深色字；悬停变白底、边框加深。高度固定 40。
pub fn quiet_button(ui: &mut egui::Ui, label: &str, width: f32) -> egui::Response {
    quiet_button_with(ui, label, None, width, 40.0, true)
}

/// 带小图标的次级按钮（「另存为」那种）。`enabled = false` 时画成灰字、不响应点击。
pub fn quiet_button_with(
    ui: &mut egui::Ui,
    label: &str,
    glyph: Option<Glyph>,
    width: f32,
    height: f32,
    enabled: bool,
) -> egui::Response {
    let (rect, response) = ui.allocate_exact_size(
        egui::vec2(width, height),
        if enabled {
            egui::Sense::click()
        } else {
            egui::Sense::hover()
        },
    );
    let hovered = enabled && response.hovered();
    let fill = if hovered {
        palette::FIELD_HOVER
    } else {
        palette::FIELD
    };
    let stroke = if hovered {
        palette::MUTED
    } else {
        palette::FIELD_LINE
    };
    let text_color = if enabled {
        palette::TEXT
    } else {
        palette::MUTED
    };
    let painter = ui.painter();
    painter.rect_filled(rect, egui::CornerRadius::same(5), fill);
    painter.rect_stroke(
        rect,
        egui::CornerRadius::same(5),
        egui::Stroke::new(1.0, stroke),
        egui::StrokeKind::Inside,
    );

    // 图标与文字必须**同一条中线**：`paint_glyph` 是绕传入的中心画的，
    // 之前这里传 `center.y - 6.0`，图标整体高出一截；水平上又落在槽位左侧
    // （x+6 而不是 x+icon_box/2），看起来就是「图标浮在文字左上角」。
    const ICON_BOX: f32 = 16.0;
    const ICON_GAP: f32 = 7.0;
    let text_width = painter
        .layout_no_wrap(
            label.to_owned(),
            egui::FontId::proportional(13.0),
            text_color,
        )
        .size()
        .x;
    let has_icon = glyph.is_some();
    let total = text_width + if has_icon { ICON_BOX + ICON_GAP } else { 0.0 };
    let mut x = rect.center().x - total * 0.5;
    if let Some(glyph) = glyph {
        paint_glyph(
            painter,
            glyph,
            egui::pos2(x + ICON_BOX * 0.5, rect.center().y),
            text_color,
        );
        x += ICON_BOX + ICON_GAP;
    }
    painter.text(
        egui::pos2(x, rect.center().y),
        egui::Align2::LEFT_CENTER,
        label,
        egui::FontId::proportional(13.0),
        text_color,
    );
    response
}

/// 主按钮：朱橙实底、白字、可带星形图标；悬停加深，禁用变灰（不假装可点）。
pub fn accent_button(
    ui: &mut egui::Ui,
    label: &str,
    icon: bool,
    enabled: bool,
    height: f32,
) -> egui::Response {
    let width = ui.available_width();
    let (rect, response) = ui.allocate_exact_size(
        egui::vec2(width, height),
        if enabled {
            egui::Sense::click()
        } else {
            egui::Sense::hover()
        },
    );
    let response = if enabled {
        response
    } else {
        response.on_hover_text("先写下画面描述")
    };
    let (fill, text_color) = if !enabled {
        (palette::FIELD_LINE, palette::MUTED)
    } else if response.is_pointer_button_down_on() {
        (palette::ACCENT_PRESSED, egui::Color32::WHITE)
    } else if response.hovered() {
        (palette::ACCENT_HOVER, egui::Color32::WHITE)
    } else {
        (palette::ACCENT, egui::Color32::WHITE)
    };
    let painter = ui.painter();
    painter.rect_filled(rect, egui::CornerRadius::same(6), fill);

    // 与次级按钮同一套中线与间距规则（主按钮字号大 1px，图标框略大）。
    const ICON_BOX: f32 = 17.0;
    const ICON_GAP: f32 = 8.0;
    let text_width = painter
        .layout_no_wrap(
            label.to_owned(),
            egui::FontId::proportional(14.0),
            text_color,
        )
        .size()
        .x;
    let total = text_width + if icon { ICON_BOX + ICON_GAP } else { 0.0 };
    let mut x = rect.center().x - total * 0.5;
    if icon {
        paint_glyph(
            painter,
            Glyph::Sparkle,
            egui::pos2(x + ICON_BOX * 0.5, rect.center().y),
            text_color,
        );
        x += ICON_BOX + ICON_GAP;
    }
    painter.text(
        egui::pos2(x, rect.center().y),
        egui::Align2::LEFT_CENTER,
        label,
        egui::FontId::proportional(14.0),
        text_color,
    );
    response
}

/// 比例选择卡：方框示意 + 比例文字。选中时朱橙描边 + 浅橙底 + 橙色字。
pub fn ratio_card(
    ui: &mut egui::Ui,
    ratio: AspectRatio,
    selected: bool,
    width: f32,
) -> egui::Response {
    let (rect, response) = ui.allocate_exact_size(egui::vec2(width, 88.0), egui::Sense::click());
    let hovered = response.hovered();
    let fill = if selected {
        palette::ACCENT_SOFT
    } else if hovered {
        palette::FIELD_HOVER
    } else {
        palette::FIELD
    };
    let stroke = if selected {
        palette::ACCENT
    } else if hovered {
        palette::MUTED
    } else {
        palette::FIELD_LINE
    };
    let painter = ui.painter();
    painter.rect_filled(rect, egui::CornerRadius::same(6), fill);
    painter.rect_stroke(
        rect,
        egui::CornerRadius::same(6),
        egui::Stroke::new(if selected { 1.5 } else { 1.0 }, stroke),
        egui::StrokeKind::Inside,
    );

    // 比例示意框（与真实比例一致：16:9 更扁，3:4 介于方形与 2:3 之间）
    let (gw, gh) = match ratio {
        AspectRatio::Square => (24.0f32, 24.0f32),
        AspectRatio::Wide => (32.0, 18.0),
        AspectRatio::Landscape => (30.0, 20.0),
        AspectRatio::Tall => (18.0, 24.0),
        AspectRatio::Portrait => (20.0, 30.0),
    };
    let icon_center = egui::pos2(rect.center().x, rect.top() + 34.0);
    let icon = egui::Rect::from_center_size(icon_center, egui::vec2(gw, gh));
    painter.rect_stroke(
        icon,
        egui::CornerRadius::same(2),
        egui::Stroke::new(
            1.5,
            if selected {
                palette::ACCENT
            } else {
                palette::TEXT
            },
        ),
        egui::StrokeKind::Inside,
    );
    painter.text(
        egui::pos2(rect.center().x, rect.bottom() - 18.0),
        egui::Align2::CENTER_CENTER,
        ratio.label(),
        egui::FontId::proportional(12.0),
        if selected {
            palette::ACCENT
        } else {
            palette::MUTED
        },
    );
    response
}

/// 左侧导航项：图标 + 文字横向排布；选中 = 深色卡 + 朱橙图标 + 白字。
pub fn nav_item(
    ui: &mut egui::Ui,
    icon_rel: &str,
    label: &str,
    selected: bool,
    width: f32,
) -> egui::Response {
    let (rect, response) = ui.allocate_exact_size(egui::vec2(width, 46.0), egui::Sense::click());
    let hovered = response.hovered();
    if selected {
        ui.painter()
            .rect_filled(rect, egui::CornerRadius::same(6), palette::INK_SOFT);
    } else if hovered {
        ui.painter()
            .rect_filled(rect, egui::CornerRadius::same(6), palette::INK_HOVER);
    }
    let tint = if selected {
        palette::ACCENT
    } else {
        palette::NAV_MUTED
    };
    let icon_rect = egui::Rect::from_center_size(
        egui::pos2(rect.left() + 22.0, rect.center().y),
        egui::vec2(18.0, 18.0),
    );
    if let Some(texture) = asset_texture(ui.ctx(), icon_rel) {
        ui.painter().image(
            texture.id(),
            icon_rect,
            egui::Rect::from_min_max(egui::pos2(0.0, 0.0), egui::pos2(1.0, 1.0)),
            tint,
        );
    } else {
        ui.painter()
            .circle_stroke(icon_rect.center(), 7.0, egui::Stroke::new(1.2, tint));
    }
    ui.painter().text(
        egui::pos2(rect.left() + 40.0, rect.center().y),
        egui::Align2::LEFT_CENTER,
        label,
        egui::FontId::proportional(13.0),
        if selected {
            egui::Color32::WHITE
        } else {
            palette::NAV_MUTED
        },
    );
    response
}

/// 下拉字段：浅底细边，宽度铺满。
/// 下拉选择。自绘按钮 + 自绘弹层。
///
/// 不用 `egui::ComboBox`：它带的是 egui 默认视觉（灰色填充、系统三角、默认弹层配色），
/// 放在这套暖纸灰/石墨黑的界面里会明显「不是一家人」。
pub fn select_value<T: PartialEq + Copy>(
    ui: &mut egui::Ui,
    // 弹层的开合状态跟着按钮自身的 id 走（egui 的 Popup 从 Response 取 id），
    // 这里保留参数是为了调用处可读，实际不再单独用作状态键。
    _id: &str,
    current: T,
    options: &[(T, &str)],
    width: f32,
) -> Option<T> {
    let mut picked = None;
    let label = options
        .iter()
        .find(|(value, _)| *value == current)
        .map(|(_, label)| *label)
        .unwrap_or("");

    let height = 38.0;
    let (rect, response) = ui.allocate_exact_size(egui::vec2(width, height), egui::Sense::click());
    ui.painter().rect_filled(
        rect,
        egui::CornerRadius::same(6),
        if response.hovered() {
            palette::FIELD_HOVER
        } else {
            palette::FIELD
        },
    );
    ui.painter().rect_stroke(
        rect,
        egui::CornerRadius::same(6),
        egui::Stroke::new(1.0, palette::FIELD_LINE),
        egui::StrokeKind::Inside,
    );
    ui.painter().text(
        egui::pos2(rect.left() + 13.0, rect.center().y),
        egui::Align2::LEFT_CENTER,
        label,
        egui::FontId::proportional(13.0),
        palette::TEXT,
    );
    // 右侧小三角：两条线画，不依赖字体里的箭头字符
    let caret_x = rect.right() - 16.0;
    let caret_y = rect.center().y;
    let caret = egui::Stroke::new(1.4, palette::MUTED);
    ui.painter().line_segment(
        [
            egui::pos2(caret_x - 4.0, caret_y - 2.0),
            egui::pos2(caret_x, caret_y + 2.5),
        ],
        caret,
    );
    ui.painter().line_segment(
        [
            egui::pos2(caret_x, caret_y + 2.5),
            egui::pos2(caret_x + 4.0, caret_y - 2.0),
        ],
        caret,
    );

    let popup = egui::Popup::from_toggle_button_response(&response)
        .frame(
            egui::Frame::new()
                .fill(palette::PANEL)
                .stroke(egui::Stroke::new(1.0, palette::LINE))
                .corner_radius(egui::CornerRadius::same(8))
                .inner_margin(egui::Margin::symmetric(6, 6)),
        )
        .show(|ui| {
            ui.set_min_width(width - 12.0);
            for (value, text) in options {
                let selected = *value == current;
                let (item_rect, item_response) =
                    ui.allocate_exact_size(egui::vec2(width - 12.0, 30.0), egui::Sense::click());
                if item_response.hovered() {
                    ui.painter().rect_filled(
                        item_rect,
                        egui::CornerRadius::same(5),
                        palette::FIELD_HOVER,
                    );
                }
                if selected {
                    ui.painter().rect_filled(
                        egui::Rect::from_min_size(
                            egui::pos2(item_rect.left(), item_rect.center().y - 6.0),
                            egui::vec2(3.0, 12.0),
                        ),
                        1.5,
                        palette::ACCENT,
                    );
                }
                ui.painter().text(
                    egui::pos2(item_rect.left() + 12.0, item_rect.center().y),
                    egui::Align2::LEFT_CENTER,
                    *text,
                    egui::FontId::proportional(13.0),
                    if selected {
                        palette::TEXT
                    } else {
                        palette::MUTED
                    },
                );
                if item_response.clicked() {
                    picked = Some(*value);
                    ui.close();
                }
            }
        });

    // 展开时把按钮描边点亮（弹层在独立层，盖在上面，所以这里后画也没问题）
    if popup.is_some() {
        ui.painter().rect_stroke(
            rect,
            egui::CornerRadius::same(6),
            egui::Stroke::new(1.0, palette::ACCENT),
            egui::StrokeKind::Inside,
        );
    }
    picked
}
/// 小标签（「示例」这类角标）。
pub fn tag(ui: &mut egui::Ui, text: &str) {
    let font = egui::FontId::proportional(11.0);
    let galley = ui
        .painter()
        .layout_no_wrap(text.to_owned(), font.clone(), palette::MUTED);
    let size = galley.size() + egui::vec2(12.0, 6.0);
    let (rect, _) = ui.allocate_exact_size(size, egui::Sense::hover());
    ui.painter()
        .rect_filled(rect, egui::CornerRadius::same(3), palette::FIELD);
    ui.painter().rect_stroke(
        rect,
        egui::CornerRadius::same(3),
        egui::Stroke::new(1.0, palette::FIELD_LINE),
        egui::StrokeKind::Inside,
    );
    ui.painter().text(
        rect.center(),
        egui::Align2::CENTER_CENTER,
        text,
        font,
        palette::MUTED,
    );
}

/// 画布：暖纸灰底 + 细边 + 等比「完整显示」的图片。
///
/// 与 [`crate::show_fitted_image`] 的区别：这里**允许放大**填满画布（大图预览要占满，
/// 不能缩在中间一小块），也**一定占位**（`allocate_exact_size`），后面的控件不会叠上来。
pub fn show_image_canvas(
    ui: &mut egui::Ui,
    texture: &egui::TextureHandle,
    size: egui::Vec2,
) -> egui::Rect {
    let (rect, _) = ui.allocate_exact_size(size, egui::Sense::hover());
    let painter = ui.painter();
    painter.rect_filled(rect, egui::CornerRadius::same(7), palette::CANVAS);
    painter.rect_stroke(
        rect,
        egui::CornerRadius::same(7),
        egui::Stroke::new(1.0, palette::LINE),
        egui::StrokeKind::Inside,
    );
    let tex = texture.size_vec2();
    let scale = (rect.width() / tex.x)
        .min(rect.height() / tex.y)
        .max(0.0001);
    let draw_rect = egui::Rect::from_center_size(rect.center(), tex * scale);
    painter.image(
        texture.id(),
        draw_rect,
        egui::Rect::from_min_max(egui::pos2(0.0, 0.0), egui::pos2(1.0, 1.0)),
        egui::Color32::WHITE,
    );
    rect
}

/// 空态区：虚线框 + 居中线条图标 + 标题 + 说明。
///
/// 为什么不用位图插画打底：`assets/illustrations/` 里现存的还是程序化占位图，
/// 放大到整块画布会显得像渲染坏了。矢量版本在任何 DPI 下都清楚，且和界面同一套线条语言。
/// 美术终稿到位后改用 [`crate::show_empty_canvas_opt`] 传资源 ID 即可（代码路径已保留）。
pub fn show_empty_zone(ui: &mut egui::Ui, glyph: Glyph, headline: &str, detail: &str) {
    let height = ui.available_height().max(200.0);
    show_empty_zone_h(ui, glyph, headline, detail, height);
}

/// 指定高度的版本：空态下方还要放按钮（如「选择图片…」）时，必须自己留出那段高度，
/// 否则空态会把下面的控件顶出可视区（修改页踩过）。
pub fn show_empty_zone_h(
    ui: &mut egui::Ui,
    glyph: Glyph,
    headline: &str,
    detail: &str,
    height: f32,
) {
    let available = ui.available_width();
    let size = egui::vec2(available.max(320.0), height.max(160.0));
    let (outer, _) = ui.allocate_exact_size(size, egui::Sense::hover());
    let painter = ui.painter();
    painter.rect_filled(outer, egui::CornerRadius::same(7), palette::CANVAS);

    // 虚线框：只画内缩的一圈，标注「这里将来放东西」。
    let zone = outer.shrink2(egui::vec2(28.0, 24.0));
    let dash = 7.0;
    let gap = 6.0;
    let stroke = egui::Stroke::new(1.0, palette::FIELD_LINE);
    let mut x = zone.left();
    while x < zone.right() {
        let end = (x + dash).min(zone.right());
        painter.line_segment(
            [egui::pos2(x, zone.top()), egui::pos2(end, zone.top())],
            stroke,
        );
        painter.line_segment(
            [egui::pos2(x, zone.bottom()), egui::pos2(end, zone.bottom())],
            stroke,
        );
        x += dash + gap;
    }
    let mut y = zone.top();
    while y < zone.bottom() {
        let end = (y + dash).min(zone.bottom());
        painter.line_segment(
            [egui::pos2(zone.left(), y), egui::pos2(zone.left(), end)],
            stroke,
        );
        painter.line_segment(
            [egui::pos2(zone.right(), y), egui::pos2(zone.right(), end)],
            stroke,
        );
        y += dash + gap;
    }

    // 图标 + 文案：整体在虚线框内垂直居中。
    let block_h = 150.0;
    let top = zone.center().y - block_h * 0.5;
    paint_glyph(
        painter,
        glyph,
        egui::pos2(zone.center().x, top + 26.0),
        palette::MUTED,
    );
    painter.text(
        egui::pos2(zone.center().x, top + 74.0),
        egui::Align2::CENTER_CENTER,
        headline,
        egui::FontId::proportional(16.0),
        palette::TEXT,
    );
    painter.text(
        egui::pos2(zone.center().x, top + 102.0),
        egui::Align2::CENTER_CENTER,
        detail,
        egui::FontId::proportional(13.0),
        palette::MUTED,
    );
}

/// 筛选小块（「全部图片 / 最近 7 天」）。选中 = 浅橙底 + 朱橙字 + 朱橙细边。
pub fn filter_chip(ui: &mut egui::Ui, label: &str, selected: bool) -> egui::Response {
    let font = egui::FontId::proportional(13.0);
    let galley = ui
        .painter()
        .layout_no_wrap(label.to_owned(), font.clone(), palette::TEXT);
    let size = galley.size() + egui::vec2(26.0, 14.0);
    let (rect, response) = ui.allocate_exact_size(size, egui::Sense::click());
    let hovered = response.hovered();
    let fill = if selected {
        palette::ACCENT_SOFT
    } else if hovered {
        palette::FIELD_HOVER
    } else {
        palette::FIELD
    };
    let stroke = if selected {
        palette::ACCENT
    } else if hovered {
        palette::MUTED
    } else {
        palette::FIELD_LINE
    };
    ui.painter()
        .rect_filled(rect, egui::CornerRadius::same(4), fill);
    ui.painter().rect_stroke(
        rect,
        egui::CornerRadius::same(4),
        egui::Stroke::new(1.0, stroke),
        egui::StrokeKind::Inside,
    );
    ui.painter().text(
        rect.center(),
        egui::Align2::CENTER_CENTER,
        label,
        font,
        if selected {
            palette::ACCENT
        } else {
            palette::TEXT
        },
    );
    response
}

/// 自绘小图标（不依赖字体里的符号，避免 CJK 字体缺字渲染成方块）。
#[derive(Clone, Copy)]
pub enum Glyph {
    /// 放大镜
    Magnify,
    /// 四角展开（适应窗口）
    Expand,
    /// 向下箭头 + 底座（另存为）
    Download,
    /// 四角星（生成）
    Sparkle,
    /// 画框 + 山形（图片/未导入）
    Image,
    /// 时钟（历史）
    Clock,
    /// 齿轮（设置）
    Gear,
}

pub fn paint_glyph(
    painter: &egui::Painter,
    glyph: Glyph,
    center: egui::Pos2,
    color: egui::Color32,
) {
    let stroke = egui::Stroke::new(1.4, color);
    match glyph {
        Glyph::Magnify => {
            painter.circle_stroke(center + egui::vec2(-1.0, -1.0), 5.0, stroke);
            painter.line_segment(
                [center + egui::vec2(2.8, 2.8), center + egui::vec2(7.0, 7.0)],
                stroke,
            );
        }
        Glyph::Expand => {
            let r = 6.5;
            for (sx, sy) in [(-1.0, -1.0), (1.0, -1.0), (-1.0, 1.0), (1.0, 1.0)] {
                let corner = center + egui::vec2(sx * r, sy * r);
                let h = corner - egui::vec2(sx * 4.0, 0.0);
                let v = corner - egui::vec2(0.0, sy * 4.0);
                painter.line_segment([corner, h], stroke);
                painter.line_segment([corner, v], stroke);
            }
        }
        Glyph::Download => {
            painter.line_segment(
                [
                    center + egui::vec2(0.0, -7.0),
                    center + egui::vec2(0.0, 4.0),
                ],
                stroke,
            );
            painter.line_segment(
                [
                    center + egui::vec2(-4.0, 0.0),
                    center + egui::vec2(0.0, 4.0),
                ],
                stroke,
            );
            painter.line_segment(
                [center + egui::vec2(4.0, 0.0), center + egui::vec2(0.0, 4.0)],
                stroke,
            );
            painter.line_segment(
                [
                    center + egui::vec2(-5.0, 7.0),
                    center + egui::vec2(5.0, 7.0),
                ],
                stroke,
            );
        }
        Glyph::Sparkle => {
            painter.line_segment(
                [
                    center + egui::vec2(0.0, -7.0),
                    center + egui::vec2(0.0, 7.0),
                ],
                stroke,
            );
            painter.line_segment(
                [
                    center + egui::vec2(-7.0, 0.0),
                    center + egui::vec2(7.0, 0.0),
                ],
                stroke,
            );
            painter.line_segment(
                [
                    center + egui::vec2(-4.2, -4.2),
                    center + egui::vec2(4.2, 4.2),
                ],
                egui::Stroke::new(1.0, color.gamma_multiply(0.55)),
            );
            painter.line_segment(
                [
                    center + egui::vec2(4.2, -4.2),
                    center + egui::vec2(-4.2, 4.2),
                ],
                egui::Stroke::new(1.0, color.gamma_multiply(0.55)),
            );
        }
        Glyph::Image => {
            // 画框 + 山形 + 太阳
            let frame = egui::Rect::from_center_size(center, egui::vec2(20.0, 15.0));
            painter.rect_stroke(
                frame,
                egui::CornerRadius::same(2),
                stroke,
                egui::StrokeKind::Inside,
            );
            painter.circle_filled(center + egui::vec2(5.0, -3.5), 1.5, color);
            painter.line_segment(
                [
                    center + egui::vec2(-8.0, 6.0),
                    center + egui::vec2(-2.0, -0.5),
                ],
                stroke,
            );
            painter.line_segment(
                [
                    center + egui::vec2(-2.0, -0.5),
                    center + egui::vec2(3.0, 4.5),
                ],
                stroke,
            );
            painter.line_segment(
                [center + egui::vec2(3.0, 4.5), center + egui::vec2(8.0, 1.0)],
                stroke,
            );
        }
        Glyph::Clock => {
            painter.circle_stroke(center, 8.0, stroke);
            painter.line_segment([center, center + egui::vec2(0.0, -5.0)], stroke);
            painter.line_segment([center, center + egui::vec2(3.5, 2.5)], stroke);
        }
        Glyph::Gear => {
            let r = 5.5;
            for index in 0..8 {
                let angle = std::f32::consts::TAU * index as f32 / 8.0;
                let dir = egui::vec2(angle.cos(), angle.sin());
                painter.line_segment([center + dir * r, center + dir * (r + 2.6)], stroke);
            }
            painter.circle_stroke(center, r, stroke);
        }
    }
}
