use std::collections::HashMap;
use std::path::PathBuf;

use yz_kernel::{
    FeatureModule, HistoryDb, HistoryEntry, ModuleCommand, ModuleDescriptor, ModuleId, UserData,
    egui, palette,
};

#[derive(Clone, Copy, Eq, PartialEq)]
enum Filter {
    All,
    Recent7d,
}

/// 后台解码任务：把「读缩略图 + 解码」挪出 UI 线程。
struct DecodeRequest {
    id: String,
    path: PathBuf,
}

pub struct HistoryModule {
    db: Option<HistoryDb>,
    /// 缩略图缓存目录：删记录时要顺手清掉对应缓存。
    thumb_ctx: Option<UserData>,
    entries: Vec<HistoryEntry>,
    selected_id: Option<String>,
    textures: HashMap<String, egui::TextureHandle>,
    filter: Filter,
    /// 解码请求通道（发给工作线程）。
    decode_tx: std::sync::mpsc::Sender<DecodeRequest>,
    /// 解码结果通道（收回 ColorImage；纹理上传仍在 UI 线程做，那是 GPU 操作）。
    decode_rx: std::sync::mpsc::Receiver<(String, egui::ColorImage)>,
    /// 解码失败过的 id：不要每帧重试同一个坏文件。
    decode_failed: std::collections::HashSet<String>,
    /// 已经发出、还没回来的请求。
    decoding: std::collections::HashSet<String>,
    /// 是否处于「多选」模式。
    selecting: bool,
    /// 多选模式里勾中的记录 id。
    selected: std::collections::HashSet<String>,
    /// 待确认的批量删除（已经点过一次「删除所选」，正等确认）。
    confirm_batch_delete: bool,
    /// 本帧产生的命令（例如「复用提示词」）。`show_controls` 返回 `Option`，
    /// 但一个面板里可能有多个动作，所以先存下来再一起返回。
    pending_command: Option<ModuleCommand>,
}

impl HistoryModule {
    pub fn new(db: Option<HistoryDb>, user_data: Option<UserData>) -> Self {
        let (decode_tx, job_rx) = std::sync::mpsc::channel::<DecodeRequest>();
        let (result_tx, decode_rx) = std::sync::mpsc::channel::<(String, egui::ColorImage)>();
        let worker_data = user_data.clone();
        let worker_ctx = user_data.clone();
        // 缩略图落盘 + 解码都是 IO/CPU，放在这里才不卡界面。
        std::thread::spawn(move || {
            while let Ok(job) = job_rx.recv() {
                let load_path = worker_data
                    .as_ref()
                    .and_then(|data| yz_kernel::ensure_thumbnail(data, &job.path))
                    .unwrap_or_else(|| job.path.clone());
                if let Some(image) = yz_kernel::load_color_image(&load_path)
                    && result_tx.send((job.id, image)).is_err()
                {
                    break;
                }
            }
        });
        Self {
            db,
            thumb_ctx: worker_ctx,
            entries: Vec::new(),
            selected_id: None,
            textures: HashMap::new(),
            filter: Filter::All,
            pending_command: None,
            decode_tx,
            decode_rx,
            decode_failed: std::collections::HashSet::new(),
            decoding: std::collections::HashSet::new(),
            selecting: false,
            selected: std::collections::HashSet::new(),
            confirm_batch_delete: false,
        }
    }

    fn reload(&mut self) {
        if let Some(db) = &self.db {
            let entries = match self.filter {
                Filter::All => db.list(120),
                Filter::Recent7d => db.list_with_days(120, Some(7)),
            };
            if let Ok(entries) = entries {
                self.entries = entries;
            }
        }
        // 没有选中项时自动选中最新的那条：右侧「记录详情」不该一进来就是空白，
        // 用户也不用先点一下才知道这里有什么。
        if self.selected_id.is_none()
            && let Some(first) = self.entries.first()
        {
            self.selected_id = Some(first.id.clone());
        }
    }

    /// 收解码结果并上传纹理。纹理上传必须在 UI 线程（GPU 操作），但解码已经在工作线程做完了。
    fn poll_decodes(&mut self, ctx: &egui::Context) {
        let mut uploaded = false;
        while let Ok((id, image)) = self.decode_rx.try_recv() {
            let texture =
                ctx.load_texture(format!("history-{id}"), image, egui::TextureOptions::LINEAR);
            self.textures.insert(id.clone(), texture);
            self.decoding.remove(&id);
            uploaded = true;
        }
        // 有结果回来就再画一帧，否则要等下一次交互才显示。
        if uploaded {
            ctx.request_repaint();
        }
    }

    /// 取纹理。**不在这里解码**：没有就排一个后台任务并返回 `None`，
    /// 调用方先画占位图。历史一多，UI 线程同步解码会明显卡顿。
    fn ensure_texture(
        &mut self,
        ui: &egui::Ui,
        id: &str,
        path: &std::path::Path,
    ) -> Option<egui::TextureHandle> {
        if let Some(texture) = self.textures.get(id) {
            return Some(texture.clone());
        }
        if self.decode_failed.contains(id) {
            return None;
        }
        if !self.decoding.contains(id) {
            self.decoding.insert(id.to_owned());
            if self
                .decode_tx
                .send(DecodeRequest {
                    id: id.to_owned(),
                    path: path.to_path_buf(),
                })
                .is_err()
            {
                // 线程没了就别一直卡在「解码中」。
                self.decoding.remove(id);
                self.decode_failed.insert(id.to_owned());
            } else {
                ui.ctx().request_repaint();
            }
        }
        None
    }

    /// 批量删除勾中的记录：删库记录 + 删磁盘文件，然后刷新。
    ///
    /// 顺序上先删记录再删文件：万一删文件失败，至少列表里不会留一条点不开的僵尸记录。
    fn delete_selected(&mut self) {
        let ids: Vec<String> = self.selected.drain().collect();
        if ids.is_empty() {
            return;
        }
        let paths: Vec<PathBuf> = self
            .entries
            .iter()
            .filter(|entry| ids.contains(&entry.id))
            .map(|entry| entry.asset_path.clone())
            .collect();
        if let Some(db) = &mut self.db {
            for id in &ids {
                let _ = db.delete(id);
            }
        }
        for path in &paths {
            let _ = std::fs::remove_file(path);
            if let Some(data) = &self.thumb_ctx {
                yz_kernel::remove_thumbnail(data, path);
            }
        }
        // 选中的那条可能已经被删掉了
        if let Some(selected) = &self.selected_id
            && ids.contains(selected)
        {
            self.selected_id = None;
        }
        self.confirm_batch_delete = false;
        self.selecting = false;
        self.reload();
    }

    fn open_image(path: &std::path::Path) {
        #[cfg(windows)]
        {
            let _ = std::process::Command::new("cmd")
                .args(["/c", "start", "", &path.to_string_lossy()])
                .spawn();
        }
        #[cfg(not(windows))]
        {
            let _ = std::process::Command::new("xdg-open").arg(path).spawn();
        }
    }
}

impl FeatureModule for HistoryModule {
    fn descriptor(&self) -> ModuleDescriptor {
        ModuleDescriptor {
            id: ModuleId::History,
            nav_label: "历史",
            page_title: "历史记录",
            subtitle: "生成和修改过的图片会保存在这里",
        }
    }

    fn show_preview(&mut self, ui: &mut egui::Ui) {
        self.poll_decodes(ui.ctx());
        self.reload();
        if self.entries.is_empty() {
            yz_kernel::show_empty_zone(
                ui,
                yz_kernel::Glyph::Clock,
                "还没有图片记录",
                "生成或修改图片后，可以在这里继续查看和使用",
            );
            return;
        }

        // 选中条目的中央大图预览
        if let Some(selected_id) = &self.selected_id {
            let preview = self
                .entries
                .iter()
                .find(|entry| &entry.id == selected_id)
                .map(|entry| (entry.id.clone(), entry.asset_path.clone()));
            if let Some((id, path)) = preview {
                if let Some(texture) = self.ensure_texture(ui, &id, &path) {
                    let available = ui.available_size();
                    let size = egui::vec2(available.x, 320.0);
                    egui::Frame::new()
                        .fill(palette::CANVAS)
                        .stroke(egui::Stroke::new(1.0, palette::LINE))
                        .corner_radius(egui::CornerRadius::same(6))
                        .inner_margin(egui::Margin::same(16))
                        .show(ui, |ui| {
                            ui.set_min_size(size);
                            yz_kernel::show_fitted_image(
                                ui,
                                &texture,
                                size - egui::vec2(32.0, 32.0),
                            );
                        });
                    ui.add_space(12.0);
                }
            }
        }

        // 顶部信息与刷新 / 批量操作
        ui.horizontal(|ui| {
            ui.label(
                egui::RichText::new(format!("共 {} 张", self.entries.len()))
                    .size(13.0)
                    .color(palette::MUTED),
            );
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                if ui.button("刷新").clicked() {
                    self.reload();
                }
                ui.add_space(6.0);
                if self.selecting {
                    // 二次确认：删图片不可撤销，不能让一次误点就没了。
                    if self.confirm_batch_delete {
                        if yz_kernel::quiet_button_with(ui, "取消", None, 56.0, 28.0, true)
                            .clicked()
                        {
                            self.confirm_batch_delete = false;
                        }
                        ui.add_space(4.0);
                        let count = self.selected.len();
                        if yz_kernel::accent_button(
                            ui,
                            &format!("确认删除 {count} 张"),
                            false,
                            count > 0,
                            28.0,
                        )
                        .clicked()
                            && count > 0
                        {
                            self.delete_selected();
                        }
                    } else {
                        let count = self.selected.len();
                        if yz_kernel::quiet_button_with(ui, "退出多选", None, 76.0, 28.0, true)
                            .clicked()
                        {
                            self.selecting = false;
                            self.selected.clear();
                            self.confirm_batch_delete = false;
                        }
                        ui.add_space(4.0);
                        if yz_kernel::quiet_button_with(
                            ui,
                            &format!("删除所选（{count}）"),
                            None,
                            104.0,
                            28.0,
                            count > 0,
                        )
                        .clicked()
                            && count > 0
                        {
                            self.confirm_batch_delete = true;
                        }
                        ui.add_space(4.0);
                        let all_selected =
                            !self.entries.is_empty() && self.selected.len() == self.entries.len();
                        if yz_kernel::quiet_button_with(
                            ui,
                            if all_selected {
                                "取消全选"
                            } else {
                                "全选"
                            },
                            None,
                            68.0,
                            28.0,
                            !self.entries.is_empty(),
                        )
                        .clicked()
                        {
                            if all_selected {
                                self.selected.clear();
                            } else {
                                self.selected =
                                    self.entries.iter().map(|entry| entry.id.clone()).collect();
                            }
                        }
                    }
                    ui.add_space(6.0);
                } else if yz_kernel::quiet_button_with(ui, "多选", None, 56.0, 28.0, true).clicked()
                {
                    self.selecting = true;
                    self.selected.clear();
                    self.confirm_batch_delete = false;
                }
            });
        });
        if self.selecting {
            ui.label(
                egui::RichText::new("点图片勾选 / 取消勾选；双击仍然直接打开")
                    .size(11.0)
                    .color(palette::MUTED),
            );
        }
        ui.add_space(12.0);

        // 缩略图网格（每行 5 张）
        let card_width = (ui.available_width() - 4.0 * 12.0) / 5.0;
        let card_size = egui::vec2(card_width, card_width);

        // 快照条目（避免遍历时可变借用 self）
        let snapshot: Vec<(String, PathBuf)> = self
            .entries
            .iter()
            .map(|entry| (entry.id.clone(), entry.asset_path.clone()))
            .collect();

        egui::ScrollArea::vertical().show(ui, |ui| {
            let mut open_path: Option<PathBuf> = None;
            let mut row = Vec::new();
            for (id, path) in &snapshot {
                let texture = self.ensure_texture(ui, id, path);
                row.push((id.clone(), texture));
                if row.len() == 5 {
                    ui.horizontal(|ui| {
                        for (id, texture) in row.drain(..) {
                            let selected = self.selected_id.as_deref() == Some(id.as_str());
                            let response =
                                ui.add_sized(card_size, egui::Button::new("").frame(false));
                            if let Some(texture) = texture {
                                ui.painter().image(
                                    texture.id(),
                                    response.rect,
                                    egui::Rect::from_min_max(
                                        egui::pos2(0.0, 0.0),
                                        egui::pos2(1.0, 1.0),
                                    ),
                                    egui::Color32::WHITE,
                                );
                            }
                            if selected {
                                ui.painter().rect_stroke(
                                    response.rect,
                                    2.0,
                                    egui::Stroke::new(2.0, palette::ACCENT),
                                    egui::StrokeKind::Inside,
                                );
                            }
                            if self.selecting {
                                if response.clicked() {
                                    if !self.selected.remove(&id) {
                                        self.selected.insert(id.clone());
                                    }
                                    self.confirm_batch_delete = false;
                                }
                                // 勾选框（左上角）
                                let box_rect = egui::Rect::from_min_size(
                                    response.rect.min + egui::vec2(6.0, 6.0),
                                    egui::vec2(18.0, 18.0),
                                );
                                let checked = self.selected.contains(&id);
                                ui.painter().rect_filled(
                                    box_rect,
                                    egui::CornerRadius::same(4),
                                    if checked {
                                        palette::ACCENT
                                    } else {
                                        palette::PAPER
                                    },
                                );
                                ui.painter().rect_stroke(
                                    box_rect,
                                    egui::CornerRadius::same(4),
                                    egui::Stroke::new(
                                        1.0,
                                        if checked {
                                            palette::ACCENT
                                        } else {
                                            palette::LINE
                                        },
                                    ),
                                    egui::StrokeKind::Inside,
                                );
                                if checked {
                                    ui.painter().text(
                                        box_rect.center(),
                                        egui::Align2::CENTER_CENTER,
                                        "✓",
                                        egui::FontId::proportional(12.0),
                                        egui::Color32::WHITE,
                                    );
                                }
                                if checked {
                                    ui.painter().rect_stroke(
                                        response.rect,
                                        2.0,
                                        egui::Stroke::new(2.0, palette::ACCENT),
                                        egui::StrokeKind::Inside,
                                    );
                                }
                            } else if response.clicked() {
                                self.selected_id = Some(id.clone());
                            }
                            if response.double_clicked() {
                                if let Some(entry) =
                                    self.entries.iter().find(|entry| entry.id == id)
                                {
                                    open_path = Some(entry.asset_path.clone());
                                }
                            }
                            ui.add_space(12.0);
                        }
                    });
                    ui.add_space(12.0);
                }
            }
            if !row.is_empty() {
                ui.horizontal(|ui| {
                    for (id, texture) in row {
                        let response = ui.add_sized(card_size, egui::Button::new("").frame(false));
                        if let Some(texture) = texture {
                            ui.painter().image(
                                texture.id(),
                                response.rect,
                                egui::Rect::from_min_max(
                                    egui::pos2(0.0, 0.0),
                                    egui::pos2(1.0, 1.0),
                                ),
                                egui::Color32::WHITE,
                            );
                        }
                        if self.selecting {
                            if response.clicked() {
                                if !self.selected.remove(&id) {
                                    self.selected.insert(id.clone());
                                }
                                self.confirm_batch_delete = false;
                            }
                            let box_rect = egui::Rect::from_min_size(
                                response.rect.min + egui::vec2(6.0, 6.0),
                                egui::vec2(18.0, 18.0),
                            );
                            let checked = self.selected.contains(&id);
                            ui.painter().rect_filled(
                                box_rect,
                                egui::CornerRadius::same(4),
                                if checked {
                                    palette::ACCENT
                                } else {
                                    palette::PAPER
                                },
                            );
                            ui.painter().rect_stroke(
                                box_rect,
                                egui::CornerRadius::same(4),
                                egui::Stroke::new(
                                    1.0,
                                    if checked {
                                        palette::ACCENT
                                    } else {
                                        palette::LINE
                                    },
                                ),
                                egui::StrokeKind::Inside,
                            );
                            if checked {
                                ui.painter().text(
                                    box_rect.center(),
                                    egui::Align2::CENTER_CENTER,
                                    "✓",
                                    egui::FontId::proportional(12.0),
                                    egui::Color32::WHITE,
                                );
                                ui.painter().rect_stroke(
                                    response.rect,
                                    2.0,
                                    egui::Stroke::new(2.0, palette::ACCENT),
                                    egui::StrokeKind::Inside,
                                );
                            }
                        } else if response.clicked() {
                            self.selected_id = Some(id.clone());
                        }
                        if response.double_clicked() {
                            if let Some(entry) = self.entries.iter().find(|entry| entry.id == id) {
                                open_path = Some(entry.asset_path.clone());
                            }
                        }
                        ui.add_space(12.0);
                    }
                });
            }

            if let Some(path) = open_path {
                Self::open_image(&path);
            }
        });
    }

    fn show_controls(&mut self, ui: &mut egui::Ui) -> Option<ModuleCommand> {
        yz_kernel::section_label(ui, "筛选记录", 17.0);
        ui.add_space(14.0);
        ui.horizontal(|ui| {
            let all_selected = self.filter == Filter::All;
            if yz_kernel::filter_chip(ui, "全部图片", all_selected).clicked() && !all_selected {
                self.filter = Filter::All;
                self.selected_id = None;
                self.reload();
            }
            let recent_selected = self.filter == Filter::Recent7d;
            if yz_kernel::filter_chip(ui, "最近 7 天", recent_selected).clicked()
                && !recent_selected
            {
                self.filter = Filter::Recent7d;
                self.selected_id = None;
                self.reload();
            }
        });
        ui.add_space(20.0);
        yz_kernel::section_label(ui, "记录详情", 15.0);
        ui.add_space(14.0);

        let Some(selected_id) = &self.selected_id else {
            ui.label(egui::RichText::new("在画布中选择一张图片查看详情").color(palette::MUTED));
            return None;
        };

        let Some(entry) = self.entries.iter().find(|entry| &entry.id == selected_id) else {
            return None;
        };

        ui.label(
            egui::RichText::new(match entry.operation {
                yz_kernel::ImageOperation::Generate => "生成",
                yz_kernel::ImageOperation::Edit => "修改",
            })
            .size(12.0)
            .color(palette::ACCENT)
            .strong(),
        );
        ui.add_space(10.0);
        ui.label(egui::RichText::new("提示词").strong().color(palette::TEXT));
        ui.add_space(6.0);
        ui.label(egui::RichText::new(&entry.prompt).color(palette::TEXT));
        ui.add_space(6.0);
        ui.label(
            egui::RichText::new(&entry.created_at)
                .size(12.0)
                .color(palette::MUTED),
        );

        ui.add_space(18.0);
        let stats = [
            entry
                .width
                .zip(entry.height)
                .map(|(w, h)| format!("{w} × {h}")),
            entry
                .asset_path
                .file_name()
                .and_then(|name| name.to_str())
                .map(|name| name.to_owned()),
        ]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join(" · ");
        if !stats.is_empty() {
            ui.label(egui::RichText::new(stats).size(12.0).color(palette::MUTED));
            ui.add_space(10.0);
        }

        let button_w = ui.available_width();
        if yz_kernel::quiet_button_with(ui, "打开图片", None, button_w, 32.0, true).clicked() {
            Self::open_image(&entry.asset_path);
        }
        ui.add_space(8.0);
        if yz_kernel::quiet_button_with(ui, "另存为…", None, button_w, 32.0, true).clicked() {
            if let Some(target) = rfd::FileDialog::new()
                .set_file_name(
                    entry
                        .asset_path
                        .file_name()
                        .and_then(|name| name.to_str())
                        .unwrap_or("yunzhang.png"),
                )
                .save_file()
            {
                let _ = std::fs::copy(&entry.asset_path, &target);
            }
        }
        ui.add_space(8.0);
        if yz_kernel::quiet_button_with(ui, "复用提示词", None, button_w, 32.0, true).clicked()
        {
            self.pending_command = Some(ModuleCommand::ReusePrompt(entry.prompt.clone()));
        }
        ui.add_space(8.0);
        if yz_kernel::quiet_button_with(ui, "复制提示词", None, button_w, 32.0, true).clicked()
        {
            ui.ctx().copy_text(entry.prompt.clone());
        }
        ui.add_space(16.0);
        if yz_kernel::quiet_button_with(ui, "删除记录", None, button_w, 32.0, true).clicked() {
            if let Some(db) = &mut self.db {
                let _ = db.delete(&entry.id);
            }
            self.selected_id = None;
            self.reload();
        }
        self.pending_command.take()
    }
}
