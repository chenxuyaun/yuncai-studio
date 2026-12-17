use std::path::PathBuf;

use yz_kernel::{
    AspectRatio, FeatureModule, ImageJobRequest, ImageOperation, ModuleCommand, ModuleDescriptor,
    ModuleId, egui, palette,
};

#[derive(Default, Clone, Copy, Eq, PartialEq)]
enum ViewMode {
    #[default]
    Source,
    Result,
}

#[derive(Default)]
pub struct EditModule {
    prompt: String,
    source_image: Option<PathBuf>,
    loaded_path: Option<PathBuf>,
    texture: Option<egui::TextureHandle>,
    source_dims: Option<(u32, u32)>,
    aspect_ratio: AspectRatio,
    busy: bool,
    view_mode: ViewMode,
    result_path: Option<PathBuf>,
    result_texture: Option<egui::TextureHandle>,
    /// 操作反馈（另存成功/失败）。
    notice: Option<String>,
}

impl EditModule {
    fn set_source(&mut self, path: PathBuf) {
        self.source_image = Some(path);
        // 纹理在渲染帧内按需重建（刷新纹理）
        self.texture = None;
        self.loaded_path = None;
    }

    /// 把修改结果复制到用户选的位置。**不移动原资产**：历史里那条记录还要指过去。
    fn save_result(&mut self) {
        let Some(source) = self.result_path.clone() else {
            return;
        };
        let default_name = source
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("yunzhang-edit.png")
            .to_owned();
        let Some(target) = rfd::FileDialog::new()
            .set_file_name(&default_name)
            .save_file()
        else {
            return;
        };
        match std::fs::copy(&source, &target) {
            Ok(_) => self.notice = Some(format!("已另存为 {}", target.display())),
            Err(error) => self.notice = Some(format!("另存失败：{error}")),
        }
    }

    fn refresh_texture(&mut self, ui: &egui::Ui) {
        let Some(path) = &self.source_image else {
            self.texture = None;
            self.loaded_path = None;
            return;
        };
        if self.texture.is_some() && self.loaded_path.as_ref() == Some(path) {
            return;
        }
        if let Some(color_image) = yz_kernel::load_color_image(path) {
            self.texture = Some(ui.ctx().load_texture(
                "edit-source-image",
                color_image,
                egui::TextureOptions::LINEAR,
            ));
            self.loaded_path = Some(path.clone());
            self.source_dims = yz_kernel::image_dimensions(path);
        } else {
            // 解码失败：保留路径但清空纹理，界面给出提示。
            self.texture = None;
            self.loaded_path = Some(path.clone());
            self.source_dims = None;
        }
    }
}

impl FeatureModule for EditModule {
    fn descriptor(&self) -> ModuleDescriptor {
        ModuleDescriptor {
            id: ModuleId::Edit,
            nav_label: "修改",
            page_title: "修改图片",
            subtitle: "导入一张图片，再描述你想怎么修改",
        }
    }

    fn show_preview(&mut self, ui: &mut egui::Ui) {
        self.refresh_texture(ui);
        if self.result_path.is_some()
            && self.result_texture.is_none()
            && let Some(path) = &self.result_path
            && let Some(color_image) = yz_kernel::load_color_image(path)
        {
            self.result_texture = Some(ui.ctx().load_texture(
                "edit-result",
                color_image,
                egui::TextureOptions::LINEAR,
            ));
        }

        // 底部信息条固定占位，画布拿剩下的高度 —— 之前画布把「剩余高度 - 52」写死，
        // 结果文件名那行正好压到窗口底边外面。
        let bottom_row_h = 42.0;
        let canvas_size = egui::vec2(
            ui.available_width(),
            (ui.available_height() - bottom_row_h).max(200.0),
        );

        if self.view_mode == ViewMode::Result
            && let Some(texture) = self.result_texture.clone()
        {
            yz_kernel::show_image_canvas(ui, &texture, canvas_size);
            ui.add_space(12.0);
            ui.horizontal(|ui| {
                ui.label(
                    egui::RichText::new("修改结果")
                        .size(13.0)
                        .strong()
                        .color(palette::ACCENT),
                );
                ui.label(
                    egui::RichText::new("原图已保留")
                        .size(12.0)
                        .color(palette::MUTED),
                );
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    if yz_kernel::quiet_button_with(ui, "查看原图", None, 92.0, 30.0, true)
                        .clicked()
                    {
                        self.view_mode = ViewMode::Source;
                    }
                    ui.add_space(6.0);
                    // 与生成页对齐：结果也要能另存（之前只有生成页有，两边不对称）。
                    if yz_kernel::quiet_button_with(ui, "另存为…", None, 88.0, 30.0, true).clicked()
                    {
                        self.save_result();
                    }
                });
            });
            return;
        }
        if self.view_mode == ViewMode::Result {
            self.view_mode = ViewMode::Source;
        }

        if let Some(texture) = self.texture.clone() {
            yz_kernel::show_image_canvas(ui, &texture, canvas_size);
            ui.add_space(12.0);
            let name = self
                .source_image
                .as_ref()
                .and_then(|path| path.file_name())
                .and_then(|name| name.to_str())
                .unwrap_or("图片文件")
                .to_owned();
            let dims = self
                .source_dims
                .map(|(w, h)| format!("{w} × {h}"))
                .unwrap_or_else(|| "尺寸未知".to_owned());
            ui.horizontal(|ui| {
                ui.label(
                    egui::RichText::new(name)
                        .size(13.0)
                        .strong()
                        .color(palette::TEXT),
                );
                ui.label(egui::RichText::new(dims).size(12.0).color(palette::MUTED));
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    if yz_kernel::quiet_button_with(ui, "更换图片", None, 92.0, 30.0, true)
                        .clicked()
                        && let Some(picked) = pick_image_file()
                    {
                        self.set_source(picked);
                    }
                });
            });
            if let Some(notice) = &self.notice {
                ui.label(egui::RichText::new(notice).size(11.0).color(palette::MUTED));
            }
        } else if self.source_image.is_some() {
            yz_kernel::show_empty_zone_h(
                ui,
                yz_kernel::Glyph::Image,
                "图片无法预览",
                "文件格式可能不受支持，或文件已损坏",
                canvas_size.y,
            );
        } else {
            yz_kernel::show_empty_zone_h(
                ui,
                yz_kernel::Glyph::Image,
                "拖入一张图片",
                "支持 PNG、JPG 和 WebP",
                canvas_size.y,
            );
            ui.add_space(10.0);
            ui.horizontal(|ui| {
                ui.label(egui::RichText::new("或").size(12.0).color(palette::MUTED));
                if yz_kernel::quiet_button_with(ui, "选择图片…", None, 108.0, 30.0, true).clicked()
                    && let Some(picked) = pick_image_file()
                {
                    self.set_source(picked);
                }
            });
        }
    }

    /// Ctrl+Enter：和点「生成修改版」同一条路。
    fn keyboard_submit(&mut self) -> Option<ModuleCommand> {
        if self.busy || self.source_image.is_none() || self.prompt.trim().is_empty() {
            return None;
        }
        let (width, height) = self.aspect_ratio.dimensions();
        Some(ModuleCommand::SubmitImageJob(ImageJobRequest {
            operation: ImageOperation::Edit,
            prompt: self.prompt.trim().to_owned(),
            source_image: self.source_image.clone(),
            source_images: Vec::new(),
            mask_image: None,
            negative_prompt: None,
            preferred_provider_id: None,
            aspect_ratio: self.aspect_ratio,
            width,
            height,
            count: 1,
        }))
    }
    fn show_controls(&mut self, ui: &mut egui::Ui) -> Option<ModuleCommand> {
        // 与生成页同一套分区标签 / 比例卡 / 主按钮，三页视觉保持一致。
        yz_kernel::section_label(ui, "修改设置", 17.0);
        ui.add_space(18.0);

        yz_kernel::section_label(ui, "修改要求", 13.0);
        ui.add_space(8.0);
        let text_width = ui.available_width();
        ui.add(
            egui::TextEdit::multiline(&mut self.prompt)
                .hint_text(
                    egui::RichText::new("例如：把背景改成雪山，保留人物和构图…")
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

        ui.add_space(18.0);
        yz_kernel::field_label(ui, "图片比例");
        ui.add_space(8.0);
        let gap = 10.0;
        let card_w = ((ui.available_width() - gap * 2.0) / 3.0).max(64.0);
        ui.horizontal(|ui| {
            ui.spacing_mut().item_spacing.x = gap;
            for ratio in AspectRatio::ALL {
                if yz_kernel::ratio_card(ui, ratio, self.aspect_ratio == ratio, card_w).clicked() {
                    self.aspect_ratio = ratio;
                }
            }
        });

        ui.add_space(22.0);
        let enabled = self.source_image.is_some() && !self.prompt.trim().is_empty() && !self.busy;
        let label = if self.busy {
            "正在修改…"
        } else {
            "生成修改版"
        };
        let response = yz_kernel::accent_button(ui, label, !self.busy, enabled, 46.0);
        if response.clicked() && enabled {
            let (width, height) = self.aspect_ratio.dimensions();
            return Some(ModuleCommand::SubmitImageJob(ImageJobRequest {
                operation: ImageOperation::Edit,
                prompt: self.prompt.trim().to_owned(),
                source_image: self.source_image.clone(),
                source_images: Vec::new(),
                mask_image: None,
                negative_prompt: None,
                preferred_provider_id: None,
                aspect_ratio: self.aspect_ratio,
                width,
                height,
                count: 1,
            }));
        }
        if !enabled && !self.busy {
            ui.add_space(8.0);
            ui.label(
                egui::RichText::new(if self.source_image.is_some() {
                    "写下修改要求后即可提交"
                } else {
                    "先导入一张图片，再描述想怎么改"
                })
                .size(11.0)
                .color(palette::MUTED),
            );
        }
        None
    }

    fn on_busy_changed(&mut self, busy: bool) {
        self.busy = busy;
    }

    fn on_job_finished(&mut self, asset_path: &std::path::Path) {
        self.result_path = Some(asset_path.to_path_buf());
        self.result_texture = None;
        if self.source_image.is_some() {
            self.view_mode = ViewMode::Result;
        }
    }

    fn on_dropped_files(&mut self, files: &[egui::DroppedFile]) {
        if let Some(path) = files
            .iter()
            .filter_map(|file| file.path.as_ref())
            .find(|path| yz_kernel::is_supported_image(path))
        {
            self.set_source(path.to_path_buf());
        }
    }

    fn on_open_path(&mut self, path: &std::path::Path) {
        if yz_kernel::is_supported_image(path) {
            self.set_source(path.to_path_buf());
        }
    }
}

fn pick_image_file() -> Option<PathBuf> {
    rfd::FileDialog::new()
        .add_filter("图片", &["png", "jpg", "jpeg", "webp"])
        .pick_file()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keyboard_submit_requires_a_source_image() {
        let mut module = EditModule {
            prompt: "改成雪山".to_owned(),
            ..Default::default()
        };
        assert!(module.keyboard_submit().is_none(), "没有原图不该提交");
    }

    #[test]
    fn keyboard_submit_requires_a_prompt() {
        let mut module = EditModule {
            source_image: Some(PathBuf::from("C:\\a\\b.png")),
            ..Default::default()
        };
        assert!(module.keyboard_submit().is_none(), "没有修改要求不该提交");
    }

    #[test]
    fn keyboard_submit_builds_an_edit_request() {
        let mut module = EditModule {
            source_image: Some(PathBuf::from("C:\\a\\b.png")),
            prompt: "  改成雪山  ".to_owned(),
            aspect_ratio: AspectRatio::Square,
            ..Default::default()
        };
        let command = module.keyboard_submit().expect("应当能提交");
        let ModuleCommand::SubmitImageJob(request) = command else {
            panic!("应当产生修改任务，实际是 {command:?}");
        };
        assert_eq!(request.operation, ImageOperation::Edit);
        assert_eq!(request.prompt, "改成雪山");
        assert_eq!(
            request.source_image.as_deref(),
            Some(std::path::Path::new("C:\\a\\b.png"))
        );
        assert_eq!((request.width, request.height), (1024, 1024));
        assert_eq!(request.count, 1);
    }

    #[test]
    fn busy_blocks_keyboard_submit() {
        let mut module = EditModule {
            source_image: Some(PathBuf::from("C:\\a\\b.png")),
            prompt: "改成雪山".to_owned(),
            busy: true,
            ..Default::default()
        };
        assert!(module.keyboard_submit().is_none());
    }
}
