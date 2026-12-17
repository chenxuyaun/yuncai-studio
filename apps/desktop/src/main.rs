//! 【LEGACY / 已冻结】旧 egui 桌面壳。
//!
//! 现状（2026-11-17 复核，P3-18）：正式发布的是 `apps/studio/src-tauri`（Tauri 2 + React），
//! 它带助理面板、无限画布、资源图库、多参考图等全部新能力；本文件仍在 workspace 里，
//! 保证 `cargo test --workspace` 与旧构建路径不炸，但**功能已落后，不再加新特性**。
//!
//! 边界约定：
//! - 新功能只做在 `apps/studio/src-tauri`；
//! - 这里只接受"共享内核升级导致必须跟随"的编译修复；
//! - 删除本壳需要单独评审（历史入口与兼容脚本可能仍指向它），**未删**。
use std::sync::{Arc, mpsc};

use eframe::egui::{self, RichText};
use yz_kernel::{
    FeatureModule, HistoryDb, HistoryEntry, ImageJobRequest, ImageOperation, ImageProvider,
    JobQueue, JobStatus, MockImageProvider, ModuleCommand, ModuleDescriptor, ModuleId, UserData,
    palette,
};

/// 同时执行的任务数上限。
///
/// 定成 1 是照着媒体桥的实际能力来的：渲染服务一次只跑一段（cgroup 上限就那么点内存，
/// 并行会把服务端拖进 OOM）。排在后面的任务显示「排队中」，而不是全部一起发出去。
const MAX_CONCURRENT_JOBS: usize = 1;

/// 任务列表最多保留多少条（含已完成），避免长时间运行后无限增长。
const MAX_JOB_HISTORY: usize = 12;

enum JobMsg {
    Done {
        id: String,
        result: Result<Vec<u8>, String>,
    },
}

struct YunZhangApp {
    modules: Vec<Box<dyn FeatureModule>>,
    active: ModuleId,
    notice: Option<String>,
    provider: Arc<dyn ImageProvider>,
    data: UserData,
    tx: mpsc::Sender<JobMsg>,
    rx: mpsc::Receiver<JobMsg>,
    queue: JobQueue,
    pending_finished: Vec<std::path::PathBuf>,
    settings_open: bool,

    /// 登录/注册：邮箱与密码只存在内存里，提交后立刻清空密码。
    auth: yz_kernel::AuthRunner,
    auth_email: String,
    auth_password: String,
    /// (是否成功, 文案)
    auth_message: Option<(bool, String)>,

    /// 当前在登录页还是已进入应用。
    gate: Gate,
    /// 登录页上的提示（登录已过期 / 连不上服务器之类）。
    gate_hint: Option<String>,
    /// 没登录时先存下命令行要求的批量生成，登录后再执行。
    pending_cli_generate: Option<(String, u8)>,
    /// 启动校验时那份令牌的来源（决定失效时要不要删凭据）。
    gate_origin: yz_kernel::TokenOrigin,
    /// 账号面板当前显示「登录」还是「忘记密码」。
    auth_mode: AuthPanel,
    /// 忘记密码流程里的验证码输入。
    auth_code: String,
    /// 非机密本地设置（目前只记上次登录的邮箱）。
    settings: yz_kernel::AppSettings,
    /// 上次写进窗口标题的字符串：只有变了才发 ViewportCommand。
    window_title: String,
    /// 上次保存窗口尺寸的时间（节流用）。
    last_size_save: Option<std::time::Instant>,
}

fn build_provider() -> Arc<dyn ImageProvider> {
    // 配置了媒体桥令牌（PC_BRIDGE_TOKEN / PC_BRIDGE_TOKEN_FILE）时使用真实本地桥；
    // 否则回退演示模式（UI 明确标注，不冒充真实模型）。
    let bridge = yz_kernel::BridgeProvider::from_env();
    if bridge.is_configured() {
        Arc::new(bridge)
    } else {
        Arc::new(MockImageProvider)
    }
}

impl Default for YunZhangApp {
    fn default() -> Self {
        let data = UserData::new();
        // 两个模块各自持一条连接（SQLite 多连接只读没问题），互不阻塞。
        let history_db = HistoryDb::open(data.history_db_path()).ok();
        let generate_db = HistoryDb::open(data.history_db_path()).ok();
        let (tx, rx) = mpsc::channel();
        // 非机密设置：目前只记上次登录用的邮箱。
        let settings = yz_kernel::AppSettings::load(data.root());
        Self {
            modules: vec![
                Box::new(yz_image_generate::GenerateModule::new(
                    generate_db,
                    Some(data.clone()),
                )),
                Box::new(yz_image_edit::EditModule::default()),
                Box::new(yz_image_history::HistoryModule::new(
                    history_db,
                    Some(data.clone()),
                )),
            ],
            active: ModuleId::Generate,
            notice: None,
            provider: build_provider(),
            data,
            tx,
            rx,
            queue: JobQueue::new(MAX_CONCURRENT_JOBS, MAX_JOB_HISTORY),
            pending_finished: Vec::new(),
            settings_open: false,
            auth: yz_kernel::AuthRunner::new(),
            auth_password: String::new(),
            auth_message: None,
            gate: Gate::Login,
            gate_hint: None,
            pending_cli_generate: None,
            gate_origin: yz_kernel::TokenOrigin::None,
            auth_mode: AuthPanel::Login,
            auth_code: String::new(),
            auth_email: settings.prompt_email.clone(),
            settings,
            window_title: String::new(),
            last_size_save: None,
        }
    }
}

impl YunZhangApp {
    fn active_index(&self) -> usize {
        self.modules
            .iter()
            .position(|module| module.descriptor().id == self.active)
            .unwrap_or(0)
    }

    fn active_descriptor(&self) -> ModuleDescriptor {
        self.modules[self.active_index()].descriptor()
    }

    /// 入队（**不**直接起线程）。执行由 [`Self::pump_queue`] 按并发上限调度：
    /// 「生成数量 4 张」排出来是 1 个执行 + 3 个排队，界面能如实显示进度，
    /// 也不会把 4 个请求同时怼给只吃得下一段的渲染桥。
    /// 队列规则（并发上限、取消、裁剪）都在 `yz_kernel::JobQueue` 里，带单元测试。
    fn enqueue_job(&mut self, request: ImageJobRequest) {
        self.queue.enqueue(request);
    }

    /// 把排队中的任务按并发上限放出去。
    fn pump_queue(&mut self) {
        let Some(job) = self.queue.take_runnable() else {
            return;
        };
        let provider = Arc::clone(&self.provider);
        let tx = self.tx.clone();
        std::thread::spawn(move || {
            // 网络请求 + 解码都在工作线程里，UI 线程只收消息。
            let result = match job.request.operation {
                ImageOperation::Generate => provider.generate(&job.request),
                ImageOperation::Edit => provider.edit(&job.request),
            };
            let _ = tx.send(JobMsg::Done { id: job.id, result });
        });
    }

    fn cancel_job(&mut self, id: &str) {
        self.queue.cancel(id);
    }

    fn poll_jobs(&mut self, ctx: &egui::Context) {
        let mut finished = Vec::new();
        while let Ok(msg) = self.rx.try_recv() {
            let JobMsg::Done { id, result } = msg;
            finished.push((id, result));
        }
        if finished.is_empty() {
            return;
        }
        for (id, result) in finished {
            // 已取消：结果直接丢掉，不写盘、不进历史。
            if !self.queue.begin_finish(&id) {
                continue;
            }
            let Some(request) = self
                .queue
                .jobs()
                .iter()
                .find(|job| job.id == id)
                .map(|job| job.request.clone())
            else {
                continue;
            };
            let bytes = match result {
                Ok(bytes) => bytes,
                Err(message) => {
                    self.queue.mark_failed(&id, message);
                    continue;
                }
            };
            let ext = yz_kernel::detect_image_ext(&bytes).unwrap_or("png");
            // ⚠️ 首次生成时资产目录还不存在：必须先建目录再写文件，
            // 否则 `fs::write` 直接失败（新装第一次生成必挂，踩过）。
            if self.data.ensure_assets_dir().is_err() {
                self.queue.mark_failed(&id, "资产目录不可用");
                continue;
            }
            let path = self.data.allocate_asset_path(request.operation, ext);
            if std::fs::write(&path, &bytes).is_err() {
                self.queue.mark_failed(&id, "写入资产失败");
                continue;
            }
            let mut db = match HistoryDb::open(self.data.history_db_path()) {
                Ok(db) => db,
                Err(_) => {
                    self.queue.mark_failed(&id, "历史库不可用");
                    continue;
                }
            };
            let created_at = chrono::Local::now().to_rfc3339();
            let _ = db.insert(&HistoryEntry {
                id: id.clone(),
                operation: request.operation,
                prompt: request.prompt.trim().to_owned(),
                asset_path: path.clone(),
                width: Some(request.width),
                height: Some(request.height),
                created_at,
            });
            self.queue.mark_succeeded(&id);
            self.pending_finished.push(path);
        }
        ctx.request_repaint();
    }
    fn show_navigation(&mut self, ui: &mut egui::Ui) {
        let descriptors: Vec<_> = self
            .modules
            .iter()
            .map(|module| module.descriptor())
            .collect();
        egui::Panel::left("module-navigation")
            .exact_size(150.0)
            .frame(
                egui::Frame::new()
                    .fill(palette::INK)
                    .inner_margin(egui::Margin::symmetric(14, 16)),
            )
            .show(ui, |ui| {
                // ── 品牌块：标识 + 云章 / 图像工坊 ─────────────────────────────
                ui.vertical_centered(|ui| {
                    ui.add_space(6.0);
                    let mark = yz_kernel::show_asset_image(
                        ui,
                        yz_kernel::resources::BRAND_MARK,
                        egui::vec2(46.0, 44.0),
                    );
                    if !mark {
                        let (rect, _) =
                            ui.allocate_exact_size(egui::vec2(46.0, 44.0), egui::Sense::hover());
                        ui.painter().rect_stroke(
                            rect,
                            egui::CornerRadius::same(8),
                            egui::Stroke::new(1.6, palette::ACCENT),
                            egui::StrokeKind::Inside,
                        );
                    }
                    ui.add_space(8.0);
                    ui.label(
                        RichText::new("云章")
                            .size(21.0)
                            .strong()
                            .color(palette::SIDEBAR_TEXT),
                    );
                    ui.add_space(2.0);
                    ui.label(
                        RichText::new("图像工坊")
                            .size(11.0)
                            .color(palette::NAV_MUTED),
                    );
                });

                ui.add_space(30.0);

                // ── 模块导航：图标 + 文字横排，选中 = 深色卡 ──────────────────
                let width = ui.available_width();
                for descriptor in descriptors {
                    let icon_rel = match descriptor.id {
                        yz_kernel::ModuleId::Generate => "modules/generate/nav-icon.png",
                        yz_kernel::ModuleId::Edit => "modules/edit/nav-icon.png",
                        yz_kernel::ModuleId::History => "modules/history/nav-icon.png",
                    };
                    if yz_kernel::nav_item(
                        ui,
                        icon_rel,
                        descriptor.nav_label,
                        descriptor.id == self.active,
                        width,
                    )
                    .clicked()
                    {
                        self.active = descriptor.id;
                        self.notice = None;
                    }
                    ui.add_space(4.0);
                }

                // ── 底部设置 ────────────────────────────────────────────────
                ui.with_layout(egui::Layout::bottom_up(egui::Align::Center), |ui| {
                    ui.add_space(4.0);
                    let (rect, response) = ui.allocate_exact_size(
                        egui::vec2(ui.available_width(), 40.0),
                        egui::Sense::click(),
                    );
                    if response.hovered() {
                        ui.painter().rect_filled(
                            rect,
                            egui::CornerRadius::same(6),
                            palette::INK_HOVER,
                        );
                    }
                    yz_kernel::paint_glyph(
                        ui.painter(),
                        yz_kernel::Glyph::Gear,
                        egui::pos2(rect.left() + 16.0, rect.center().y),
                        palette::NAV_MUTED,
                    );
                    ui.painter().text(
                        egui::pos2(rect.left() + 34.0, rect.center().y),
                        egui::Align2::LEFT_CENTER,
                        "设置",
                        egui::FontId::proportional(13.0),
                        palette::NAV_MUTED,
                    );
                    if response.clicked() {
                        self.settings_open = true;
                    }
                });
            });
    }

    /// 设置窗口：数据目录、服务商状态、本地占用。
    ///
    /// 这里只展示**真实存在的信息**并能真的打开目录 —— 不放"以后会有"的开关，
    /// 免得变成一排点不动的假控件。
    fn show_settings(&mut self, ctx: &egui::Context) {
        if !self.settings_open {
            return;
        }
        let mut open = self.settings_open;
        egui::Window::new("设置")
            .open(&mut open)
            .collapsible(false)
            .resizable(false)
            .default_width(440.0)
            .anchor(egui::Align2::CENTER_CENTER, egui::Vec2::ZERO)
            .show(ctx, |ui| {
                yz_kernel::section_label(ui, "数据", 14.0);
                ui.add_space(8.0);
                let root = self.data.root().to_path_buf();
                ui.label(
                    RichText::new(root.to_string_lossy().to_string())
                        .size(12.0)
                        .color(palette::MUTED),
                );
                ui.add_space(6.0);
                ui.horizontal(|ui| {
                    if yz_kernel::quiet_button_with(ui, "打开目录", None, 96.0, 28.0, true).clicked()
                    {
                        let _ = std::process::Command::new("explorer").arg(&root).spawn();
                    }
                    if yz_kernel::quiet_button_with(ui, "复制路径", None, 96.0, 28.0, true).clicked()
                    {
                        ui.ctx().copy_text(root.to_string_lossy().to_string());
                    }
                });

                ui.add_space(14.0);
                let (files, bytes) = count_assets(&self.data);
                let history_count = HistoryDb::open(self.data.history_db_path())
                    .ok()
                    .and_then(|db| db.count().ok())
                    .unwrap_or(0);
                ui.label(
                    RichText::new(format!(
                        "本地资产 {files} 个 · {} MB · 历史记录 {history_count} 条",
                        bytes / (1024 * 1024)
                    ))
                    .size(12.0)
                    .color(palette::TEXT),
                );

                ui.add_space(16.0);
                yz_kernel::section_label(ui, "图片服务", 14.0);
                ui.add_space(8.0);
                let connected = self.provider.is_connected();
                ui.label(
                    RichText::new(match (connected, self.provider.name()) {
                        (true, "bridge") => "本地媒体桥（真实生成）".to_owned(),
                        (true, "demo") => "演示模式：程序化占位图，不是真实模型".to_owned(),
                        (true, other) => format!("已连接：{other}"),
                        (false, _) => "未连接".to_owned(),
                    })
                    .size(12.0)
                    .color(if connected { palette::TEXT } else { palette::ACCENT }),
                );
                if !connected {
                    ui.add_space(6.0);
                    ui.label(
                        RichText::new(
                            "配置 PC_BRIDGE_TOKEN（或 PC_BRIDGE_TOKEN_FILE）后重启即可接入本地媒体桥；\n\
                             PC_BRIDGE_URL 默认 http://127.0.0.1:8792。令牌只从环境变量读取，不写入任何文件。",
                        )
                        .size(11.0)
                        .color(palette::MUTED),
                    );
                }

                // ── 账号 ────────────────────────────────────────────────────
                ui.add_space(16.0);
                yz_kernel::section_label(ui, "账号", 14.0);
                ui.add_space(8.0);
                let prompt_config = yz_kernel::PromptConfig::resolve();
                let (status, color) = match prompt_config.origin() {
                    yz_kernel::TokenOrigin::Env => (
                        "已登录（令牌来自环境变量，优先级最高）".to_owned(),
                        palette::TEXT,
                    ),
                    yz_kernel::TokenOrigin::CredentialStore => (
                        "已登录（令牌保存在 Windows 凭据管理器）".to_owned(),
                        palette::TEXT,
                    ),
                    yz_kernel::TokenOrigin::None => ("未登录".to_owned(), palette::ACCENT),
                };
                ui.label(RichText::new(status).size(12.0).color(color));
                if !self.settings.prompt_email.is_empty() {
                    ui.add_space(3.0);
                    ui.label(
                        RichText::new(&self.settings.prompt_email)
                            .size(11.0)
                            .color(palette::MUTED),
                    );
                }
                ui.add_space(8.0);
                ui.horizontal(|ui| {
                    if yz_kernel::quiet_button_with(
                        ui,
                        "退出登录",
                        None,
                        84.0,
                        26.0,
                        prompt_config.origin() == yz_kernel::TokenOrigin::CredentialStore,
                    )
                    .clicked()
                    {
                        match yz_kernel::delete_prompt_token() {
                            Ok(()) => self.leave_app(Some("已退出登录".to_owned())),
                            Err(message) => {
                                self.auth_message = Some((false, message));
                            }
                        }
                    }
                    if prompt_config.origin() == yz_kernel::TokenOrigin::Env {
                        ui.label(
                            RichText::new("环境变量提供的令牌无法在这里退出")
                                .size(11.0)
                                .color(palette::MUTED),
                        );
                    }
                });
                ui.add_space(16.0);
                ui.label(
                    RichText::new(format!("云章 Windows {}", env!("CARGO_PKG_VERSION")))
                        .size(11.0)
                        .color(palette::MUTED),
                );
            });
        self.settings_open = open;
    }

    fn show_controls_panel(&mut self, ui: &mut egui::Ui) -> Option<ModuleCommand> {
        let index = self.active_index();
        let mut command = None;
        // 设置面板宽度跟着窗口走：窄窗口不能让它吃掉主画布。
        let panel_width = (ui.available_width() * 0.30).clamp(316.0, 384.0);
        egui::Panel::right("module-controls")
            .exact_size(panel_width)
            .frame(
                egui::Frame::new()
                    .fill(palette::PANEL)
                    .inner_margin(egui::Margin::symmetric(22, 20)),
            )
            .show(ui, |ui| {
                egui::ScrollArea::vertical()
                    .auto_shrink([false, false])
                    .show(ui, |ui| {
                        // 服务状态（演示模式如实标注，不冒充真实模型）
                        ui.horizontal(|ui| {
                            let connected = self.provider.is_connected();
                            let label = match (connected, self.provider.name()) {
                                (false, _) => "未连接",
                                (true, "bridge") => "本地媒体桥",
                                (true, "demo") => "演示模式（非真实模型）",
                                (true, _) => "已连接",
                            };
                            ui.label(RichText::new("图片服务").size(12.0).color(palette::MUTED));
                            ui.label(RichText::new(label).size(12.0).strong().color(
                                if connected {
                                    palette::ACCENT
                                } else {
                                    palette::MUTED
                                },
                            ));
                        });
                        ui.add_space(14.0);
                        command = self.modules[index].show_controls(ui);

                        // 后台任务状态
                        if !self.queue.is_empty() {
                            ui.add_space(18.0);
                            ui.separator();
                            ui.add_space(10.0);
                            ui.horizontal(|ui| {
                                ui.label(RichText::new("生成任务").strong().color(palette::TEXT));
                                let running = self
                                    .queue
                                    .jobs()
                                    .iter()
                                    .filter(|job| {
                                        matches!(job.status, JobStatus::Queued | JobStatus::Running)
                                    })
                                    .count();
                                if running > 0 {
                                    ui.label(
                                        RichText::new(format!("{running} 个进行中"))
                                            .size(11.0)
                                            .color(palette::MUTED),
                                    );
                                }
                                ui.with_layout(
                                    egui::Layout::right_to_left(egui::Align::Center),
                                    |ui| {
                                        let finished = self.queue.jobs().iter().any(|job| {
                                            !matches!(
                                                job.status,
                                                JobStatus::Queued | JobStatus::Running
                                            )
                                        });
                                        if finished
                                            && yz_kernel::quiet_button_with(
                                                ui,
                                                "清除已完成",
                                                None,
                                                84.0,
                                                24.0,
                                                true,
                                            )
                                            .clicked()
                                        {
                                            self.queue.clear_finished();
                                        }
                                    },
                                );
                            });
                            ui.add_space(6.0);
                            let mut cancel_target: Option<String> = None;
                            for job in self.queue.jobs() {
                                ui.horizontal(|ui| {
                                    ui.label(RichText::new(job.status.label()).size(12.0).color(
                                        match job.status {
                                            JobStatus::Succeeded => palette::TEXT,
                                            JobStatus::Failed(_) => palette::ACCENT,
                                            JobStatus::Running => palette::ACCENT,
                                            _ => palette::MUTED,
                                        },
                                    ));
                                    let prompt = job.request.prompt.trim();
                                    let clipped = if prompt.chars().count() > 20 {
                                        let mut s: String = prompt.chars().take(20).collect();
                                        s.push('…');
                                        s
                                    } else {
                                        prompt.to_owned()
                                    };
                                    ui.label(
                                        RichText::new(clipped).size(12.0).color(palette::MUTED),
                                    );
                                    // 进行中/排队中的任务可以取消，已完成的没有取消按钮。
                                    if matches!(job.status, JobStatus::Queued | JobStatus::Running)
                                    {
                                        ui.with_layout(
                                            egui::Layout::right_to_left(egui::Align::Center),
                                            |ui| {
                                                if yz_kernel::quiet_button_with(
                                                    ui, "取消", None, 52.0, 22.0, true,
                                                )
                                                .clicked()
                                                {
                                                    cancel_target = Some(job.id.clone());
                                                }
                                            },
                                        );
                                    }
                                });
                                // 失败要给出**具体原因**，不能只写「失败」——用户无法据此行动。
                                if let JobStatus::Failed(reason) = &job.status {
                                    ui.label(
                                        RichText::new(reason).size(11.0).color(palette::MUTED),
                                    );
                                }
                                if job.cancel_requested && matches!(job.status, JobStatus::Running)
                                {
                                    ui.label(
                                        RichText::new("已请求取消：当前请求无法中断，结果会被丢弃")
                                            .size(11.0)
                                            .color(palette::MUTED),
                                    );
                                }
                                ui.add_space(4.0);
                            }
                            if let Some(id) = cancel_target {
                                self.cancel_job(&id);
                            }
                        }

                        if let Some(notice) = &self.notice {
                            ui.add_space(14.0);
                            ui.separator();
                            ui.label(RichText::new(notice).size(12.0).color(palette::MUTED));
                        }

                        ui.add_space(14.0);
                        ui.label(
                            RichText::new(format!("标注 {}", env!("CARGO_PKG_VERSION")))
                                .size(11.0)
                                .color(palette::MUTED),
                        );
                    });
            });
        command
    }

    /// 独立登录页：未登录时**独占整窗**，看不到生成/修改/历史。
    ///
    /// 设计上刻意做成一张居中的卡片：没有侧栏、没有画布，避免「看起来进了应用但其实不能点」
    /// 的错觉。三态（校验中 / 未登录 / 忘记密码）共用同一个壳。
    fn show_auth_page(&mut self, ui: &mut egui::Ui) {
        let full = ui.max_rect();
        ui.painter().rect_filled(full, 0.0, palette::PAPER);

        // 左右分栏：左边石墨黑的「制图板」，右边表单。
        // 不用「白卡片浮在空地上」那种通用登录页 —— 那和产品的视觉语言无关，
        // 看起来像模板。左边用产品自己的颜色和制图网格建立调性。
        let split = full.left() + (full.width() * 0.46).round();

        // ── 左：石墨黑面板 + 制图网格 ──────────────────────────────
        let left_rect = egui::Rect::from_min_max(full.min, egui::pos2(split, full.bottom()));
        let painter = ui.painter();
        painter.rect_filled(left_rect, 0.0, palette::INK);
        // 细网格：32px 一格，线条极淡，像制图纸
        let grid = egui::Stroke::new(
            1.0,
            egui::Color32::from_rgba_unmultiplied(235, 234, 229, 14),
        );
        let mut x = left_rect.left() + 32.0;
        while x < left_rect.right() {
            painter.line_segment(
                [
                    egui::pos2(x, left_rect.top()),
                    egui::pos2(x, left_rect.bottom()),
                ],
                grid,
            );
            x += 32.0;
        }
        let mut y = left_rect.top() + 32.0;
        while y < left_rect.bottom() {
            painter.line_segment(
                [
                    egui::pos2(left_rect.left(), y),
                    egui::pos2(left_rect.right(), y),
                ],
                grid,
            );
            y += 32.0;
        }

        // 左侧内容：品牌 + 一句话 + 三个模块名，整体垂直居中、左对齐
        let brand_w = 46.0;
        let content_x = left_rect.left() + 64.0;
        let mut cursor = left_rect.center().y - 150.0;
        ui.painter().text(
            egui::pos2(content_x, cursor),
            egui::Align2::LEFT_TOP,
            "云章",
            egui::FontId::proportional(44.0),
            palette::SIDEBAR_TEXT,
        );
        cursor += 62.0;
        ui.painter().rect_filled(
            egui::Rect::from_min_size(egui::pos2(content_x, cursor), egui::vec2(40.0, 3.0)),
            1.5,
            palette::ACCENT,
        );
        cursor += 26.0;
        ui.painter().text(
            egui::pos2(content_x, cursor),
            egui::Align2::LEFT_TOP,
            "图像工坊",
            egui::FontId::proportional(15.0),
            palette::NAV_MUTED,
        );
        cursor += 30.0;
        ui.painter().text(
            egui::pos2(content_x, cursor),
            egui::Align2::LEFT_TOP,
            "描述  ·  生成  ·  归档",
            egui::FontId::proportional(13.0),
            egui::Color32::from_rgba_unmultiplied(154, 158, 162, 170),
        );

        // 左下角的版本号，和主界面同一位置感
        ui.painter().text(
            egui::pos2(left_rect.left() + 64.0, left_rect.bottom() - 44.0),
            egui::Align2::LEFT_BOTTOM,
            format!("标注 {}", env!("CARGO_PKG_VERSION")),
            egui::FontId::proportional(11.0),
            egui::Color32::from_rgba_unmultiplied(154, 158, 162, 150),
        );

        // 品牌标识落在左侧面板上方
        let mark_rect = egui::Rect::from_min_size(
            egui::pos2(content_x - 4.0, left_rect.center().y - 236.0),
            egui::vec2(brand_w, brand_w),
        );
        ui.scope_builder(egui::UiBuilder::new().max_rect(mark_rect), |ui| {
            let _ = yz_kernel::show_asset_image(
                ui,
                yz_kernel::resources::BRAND_MARK,
                egui::vec2(brand_w, brand_w),
            );
        });

        // ── 右：表单 ────────────────────────────────────────────────
        let right_rect = egui::Rect::from_min_max(egui::pos2(split, full.top()), full.max);
        let form_w = 340.0;
        let form_h = if self.gate == Gate::Checking {
            160.0
        } else if self.auth_mode == AuthPanel::Forgot {
            470.0
        } else {
            360.0
        };
        let form_rect = egui::Rect::from_min_size(
            egui::pos2(
                right_rect.center().x - form_w / 2.0,
                right_rect.center().y - form_h / 2.0,
            ),
            egui::vec2(form_w, form_h),
        );

        ui.scope_builder(egui::UiBuilder::new().max_rect(form_rect), |ui| {
            ui.with_layout(egui::Layout::top_down(egui::Align::Min), |ui| {
                ui.set_width(form_w);
                ui.set_min_width(form_w);
                ui.set_max_width(form_w);
                if self.gate == Gate::Checking {
                    ui.add_space(form_h / 2.0 - 24.0);
                    ui.label(
                        RichText::new("正在检查登录状态…")
                            .size(13.0)
                            .color(palette::MUTED),
                    );
                } else {
                    self.show_auth_form(ui);
                }
            });
        });
    }
    /// 登录 / 注册 / 忘记密码三套表单（右侧栏，宽度由调用方夹住）。
    fn show_auth_form(&mut self, ui: &mut egui::Ui) {
        let busy = self.auth.is_waiting();
        let forgot = self.auth_mode == AuthPanel::Forgot;

        // 标题
        ui.label(
            RichText::new(if forgot { "重设密码" } else { "登录" })
                .size(26.0)
                .strong()
                .color(palette::TEXT),
        );
        ui.add_space(6.0);
        ui.label(
            RichText::new(if forgot {
                "邮箱收验证码，重设后直接进入"
            } else {
                "用云章账号继续"
            })
            .size(12.0)
            .color(palette::MUTED),
        );
        ui.add_space(26.0);

        // ⚠️ 自定义 `frame` 之后 `TextEdit::margin()` 会被忽略（egui 源码里
        // `frame.unwrap_or_else(|| Frame::new().inner_margin(margin))`）——
        // 必须把内边距写进 Frame，否则文字贴着边框，看着像没居中的裸文本框。
        let field_width = ui.available_width();
        let field = |ui: &mut egui::Ui, text: &mut String, hint: &str, mask: bool| {
            let mut edit = egui::TextEdit::singleline(text)
                .hint_text(egui::RichText::new(hint).size(13.0).color(palette::MUTED))
                .font(egui::FontId::proportional(13.5))
                // desired_width 是**含内边距的总宽**（egui 内部先减 margin 再排文字），
                // 这里再减 26 会让输入框比下面的按钮窄一圈 —— 对齐就散了。
                .desired_width(field_width)
                .frame(
                    egui::Frame::new()
                        .fill(palette::FIELD)
                        .stroke(egui::Stroke::new(1.0, palette::FIELD_LINE))
                        .corner_radius(egui::CornerRadius::same(6))
                        .inner_margin(egui::Margin::symmetric(13, 11)),
                );
            if mask {
                edit = edit.password(true);
            }
            let response = ui.add(edit);
            // 聚焦时补一圈朱橙描边：焦点在哪个框里一眼看得出
            if response.has_focus() {
                ui.painter().rect_stroke(
                    response.rect,
                    egui::CornerRadius::same(6),
                    egui::Stroke::new(1.5, palette::ACCENT),
                    egui::StrokeKind::Inside,
                );
            }
            response
        };
        let label = |ui: &mut egui::Ui, text: &str| {
            ui.label(RichText::new(text).size(11.0).color(palette::MUTED));
            ui.add_space(6.0);
        };

        label(ui, "邮箱");
        field(ui, &mut self.auth_email, "you@example.com", false);
        ui.add_space(16.0);

        if forgot {
            // 发码按钮紧贴邮箱行，改完邮箱可以立刻重发
            let reset = yz_kernel::quiet_button_with(ui, "发送验证码", None, 112.0, 32.0, !busy);
            if reset.clicked() && !busy {
                let base = yz_kernel::api_base_url();
                self.auth.start_forgot(&base, &self.auth_email);
                self.auth_message = None;
            }
            ui.add_space(16.0);
            label(ui, "验证码");
            field(ui, &mut self.auth_code, "6 位数字", false);
            ui.add_space(16.0);
            label(ui, "新密码");
            field(ui, &mut self.auth_password, "至少 8 位", true);
            ui.add_space(22.0);
            if yz_kernel::accent_button(ui, "重置密码并进入", false, !busy, 44.0).clicked() && !busy
            {
                let base = yz_kernel::api_base_url();
                self.auth.start_reset(
                    &base,
                    &self.auth_email,
                    &self.auth_code,
                    &self.auth_password,
                );
                self.auth_message = None;
            }
        } else {
            // 密码行：标签左侧、「忘记密码？」右侧 —— 不占额外一行高度
            ui.horizontal(|ui| {
                ui.label(RichText::new("密码").size(11.0).color(palette::MUTED));
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    if yz_kernel::text_link(ui, "忘记密码？").clicked() {
                        self.auth_mode = AuthPanel::Forgot;
                        self.auth_message = None;
                    }
                });
            });
            ui.add_space(6.0);
            field(ui, &mut self.auth_password, "至少 8 位", true);
            ui.add_space(22.0);
            if yz_kernel::accent_button(ui, "登录", false, !busy, 44.0).clicked() && !busy {
                let base = yz_kernel::api_base_url();
                self.auth.start(
                    &base,
                    yz_kernel::AuthMode::Login,
                    &self.auth_email,
                    &self.auth_password,
                );
                self.auth_message = None;
            }
            ui.add_space(14.0);
            // 注册做成一行文字链接：不抢主操作
            ui.horizontal(|ui| {
                ui.label(
                    RichText::new("还没有账号？")
                        .size(11.0)
                        .color(palette::MUTED),
                );
                if yz_kernel::text_link(ui, "注册一个").clicked() && !busy {
                    let base = yz_kernel::api_base_url();
                    self.auth.start(
                        &base,
                        yz_kernel::AuthMode::Register,
                        &self.auth_email,
                        &self.auth_password,
                    );
                    self.auth_message = None;
                }
            });
        }

        // 提示区
        if let Some(hint) = self.gate_hint.clone() {
            ui.add_space(14.0);
            ui.label(RichText::new(hint).size(11.0).color(palette::ACCENT));
        }
        if let Some((ok, message)) = self.auth_message.clone() {
            ui.add_space(12.0);
            ui.label(RichText::new(message).size(11.0).color(if ok {
                palette::MUTED
            } else {
                palette::ACCENT
            }));
        }
        if busy {
            ui.add_space(10.0);
            ui.label(RichText::new("正在连接…").size(11.0).color(palette::MUTED));
        }

        // 底部动作
        ui.add_space(18.0);
        ui.horizontal(|ui| {
            if forgot && yz_kernel::text_link(ui, "返回登录").clicked() {
                self.auth_mode = AuthPanel::Login;
                self.auth_code.clear();
                self.auth_password.clear();
                self.auth_message = None;
            }
            if self.gate_hint.is_some() && yz_kernel::text_link(ui, "重试连接").clicked() {
                self.start_gate_check();
            }
        });
    }
    fn handle_dropped_files(&mut self, ctx: &egui::Context) {
        let dropped = ctx.input(|input| input.raw.dropped_files.clone());
        if dropped.is_empty() {
            return;
        }
        let index = self.active_index();
        self.modules[index].on_dropped_files(&dropped);

        // 拖图进来的意图是「想改这张图」。之前在生成页/历史页拖图毫无反应 ——
        // 因为那两个模块没有实现 on_dropped_files，事件就这么被吞掉了。
        // 现在只要拖进来的是支持的图片，就切到修改页并载入。
        let has_image = first_supported_image(&dropped).is_some();
        if self.active != ModuleId::Edit {
            if has_image {
                self.active = ModuleId::Edit;
                let target = self.active_index();
                self.modules[target].on_dropped_files(&dropped);
                self.notice = Some("已载入图片：写下修改要求即可生成新版本".to_owned());
            } else if dropped.iter().any(|file| file.path.is_some()) {
                // 有文件但都不是图片：说清楚为什么没反应。
                self.notice = Some("只支持 PNG / JPG / WebP 图片".to_owned());
            }
        }
    }

    /// 把模块产生的命令落到应用状态上（按钮与快捷键共用这一条通道）。
    fn apply_command(&mut self, command: ModuleCommand) {
        match command {
            ModuleCommand::SubmitImageJob(request) => {
                if self.provider.is_connected() {
                    // 「生成数量 N 张」= 入队 N 个任务，各自落一个资产与一条历史。
                    // 这样 N 是真的，不是把同一张图复制 N 份。
                    let repeats = request.count.clamp(1, 4);
                    for _ in 0..repeats {
                        self.enqueue_job(request.clone());
                    }
                    self.notice = None;
                } else {
                    self.notice = Some(match request.operation {
                        ImageOperation::Generate => {
                            "图片服务尚未连接：配置服务商后即可生成".to_owned()
                        }
                        ImageOperation::Edit => "图片服务尚未连接：配置服务商后即可修改".to_owned(),
                    });
                }
            }
            // 历史页「复用提示词」：切到生成页并把提示词填好（不自动提交）。
            ModuleCommand::ReusePrompt(prompt) => {
                let generate = self
                    .modules
                    .iter_mut()
                    .find(|module| module.descriptor().id == ModuleId::Generate);
                if let Some(module) = generate {
                    module.prefill_prompt(&prompt);
                }
                self.active = ModuleId::Generate;
                self.notice = Some("提示词已填入生成页".to_owned());
            }
        }
    }

    /// 记住窗口尺寸。
    ///
    /// 每帧读、**节流 2 秒**再写盘：拖拽调整窗口时尺寸每帧都在变，
    /// 不节流就是每秒几十次小文件写入。只有真的变了（>2px）才落盘。
    fn persist_window_size(&mut self, ctx: &egui::Context) {
        let now = std::time::Instant::now();
        if let Some(last) = self.last_size_save
            && now.duration_since(last) < std::time::Duration::from_secs(2)
        {
            return;
        }
        self.last_size_save = Some(now);
        let (inner_rect, maximized, fullscreen) = ctx.input(|input| {
            let viewport = input.viewport();
            (viewport.inner_rect, viewport.maximized, viewport.fullscreen)
        });
        // 最大化/全屏时**不要**记尺寸：那记下来的是屏幕工作区，
        // 下次启动就会是「一打开就几乎满屏」并且还原不回去（踩过）。
        if maximized == Some(true) || fullscreen == Some(true) {
            return;
        }
        let Some(rect) = inner_rect else {
            return;
        };
        let size = [rect.width().round(), rect.height().round()];
        let changed = match self.settings.window_size {
            Some(previous) => {
                (previous[0] - size[0]).abs() > 2.0 || (previous[1] - size[1]).abs() > 2.0
            }
            None => true,
        };
        if !changed {
            return;
        }
        self.settings.window_size = Some(size);
        let _ = self.settings.save(self.data.root());
    }

    /// 窗口标题反映任务进度：「云章 · 生成中 1/3」。
    ///
    /// 只在**标题变了**的时候发 `ViewportCommand::Title`：每帧都发会让窗口管理器
    /// 一直处理无意义的变更。
    fn sync_window_title(&mut self, ctx: &egui::Context) {
        let running = self
            .queue
            .jobs()
            .iter()
            .filter(|job| matches!(job.status, JobStatus::Running))
            .count();
        let queued = self
            .queue
            .jobs()
            .iter()
            .filter(|job| matches!(job.status, JobStatus::Queued))
            .count();
        let title = if running + queued > 0 {
            format!("云章 · 生成中 {}/{}", running, running + queued)
        } else {
            "云章".to_owned()
        };
        if title != self.window_title {
            ctx.send_viewport_cmd(egui::ViewportCommand::Title(title.clone()));
            self.window_title = title;
        }
    }

    /// 启动时决定停在登录页还是直接进应用：本地有令牌就先验一次。
    fn start_gate_check(&mut self) {
        // 调试构建下 `YZ_FORCE_LOGIN=1` 强制停在登录页（截图/演示用）。
        // 刻意只在 debug 里生效，且**不动**凭据管理器里的真实令牌。
        #[cfg(debug_assertions)]
        if std::env::var("YZ_FORCE_LOGIN").ok().as_deref() == Some("1") {
            self.gate = Gate::Login;
            return;
        }
        let config = yz_kernel::PromptConfig::resolve();
        self.gate_origin = config.origin();
        if config.is_configured() {
            self.gate = Gate::Checking;
            self.auth
                .start_verify(&yz_kernel::api_base_url(), &config.token);
        } else {
            self.gate = Gate::Login;
        }
    }

    /// 登录成功后进入应用（并补做登录前排队的命令行生成）。
    fn enter_app(&mut self, email: &str) {
        self.gate = Gate::In;
        self.gate_hint = None;
        self.auth_mode = AuthPanel::Login;
        self.auth_password.clear();
        self.auth_code.clear();
        self.notice = Some(format!("已登录：{email}"));
        if let Some((prompt, count)) = self.pending_cli_generate.take() {
            self.startup_generate(prompt, count);
        }
    }

    /// 回到登录页（退出登录 / 令牌失效）。
    fn leave_app(&mut self, hint: Option<String>) {
        self.gate = Gate::Login;
        self.gate_hint = hint;
        self.auth_mode = AuthPanel::Login;
        self.auth_password.clear();
        self.auth_code.clear();
        self.settings_open = false;
    }

    /// 收取登录/注册/发码/重置/校验的结果：成功就把令牌存进凭据管理器，密码立刻清空。
    fn poll_auth(&mut self) {
        let Some(result) = self.auth.poll() else {
            return;
        };
        // 不管成败，密码都只留在内存里这一次：拿到结果就清掉。
        self.auth_password.clear();
        match result {
            Ok(yz_kernel::AuthOutcome::CodeRequested) => {
                // 服务端对未知邮箱也回 200（不泄露注册状态），所以文案只说「已发送请求」。
                self.auth_message = Some((
                    true,
                    "如果这个邮箱已注册，验证码已发出（10 分钟内有效）。".to_owned(),
                ));
            }
            Ok(yz_kernel::AuthOutcome::Verified(session)) => {
                // 本地令牌还有效：直接进入，不再打扰。
                self.settings.prompt_email = session.email.clone();
                let _ = self.settings.save(self.data.root());
                self.enter_app(&session.email);
            }
            Ok(yz_kernel::AuthOutcome::Session(session)) => {
                let saved = yz_kernel::save_prompt_token(&session.token);
                // 记住邮箱（只记邮箱，不记密码）：下次打开自动填上。
                self.settings.prompt_email = session.email.clone();
                let _ = self.settings.save(self.data.root());
                self.auth_code.clear();
                match saved {
                    Ok(()) => {
                        self.auth_message = None;
                        self.enter_app(&session.email);
                    }
                    Err(message) => {
                        self.auth_message =
                            Some((false, format!("登录成功但令牌保存失败：{message}")))
                    }
                }
            }
            Err(error) => {
                use yz_kernel::AuthError;
                match error {
                    AuthError::Unauthorized => {
                        // 令牌被吊销/过期：清掉本地那份，回到登录页。
                        // ⚠️ 只有「来自凭据管理器」的才删：环境变量临时给了一张失效令牌时，
                        // 不该顺手把系统里存的另一张好令牌也抹掉。
                        if self.gate_origin == yz_kernel::TokenOrigin::CredentialStore {
                            let _ = yz_kernel::delete_prompt_token();
                        }
                        self.leave_app(Some("登录已过期，请重新登录".to_owned()));
                    }
                    AuthError::Message(message) => {
                        // 断网之类：保留令牌，登录页给一个「重试」入口。
                        if self.gate == Gate::Checking {
                            self.gate = Gate::Login;
                        }
                        self.gate_hint = Some(message.clone());
                        self.auth_message = Some((false, message));
                    }
                }
            }
        }
    }
    /// 从命令行/资源管理器打开一张图：切到「修改」页并载入为原图。
    fn open_external_image(&mut self, path: std::path::PathBuf) {
        self.active = ModuleId::Edit;
        let index = self.active_index();
        self.modules[index].on_open_path(&path);
    }

    /// `--module`：启动时停在指定页（拍截图用，不改变其它行为）。
    fn set_active_module(&mut self, name: &str) {
        self.active = match name.to_ascii_lowercase().as_str() {
            "edit" | "修改" => ModuleId::Edit,
            "history" | "历史" => ModuleId::History,
            _ => ModuleId::Generate,
        };
    }

    /// `--generate` 启动即入队（走和界面按钮完全相同的队列与 provider 路径）。
    fn startup_generate(&mut self, prompt: String, count: u8) {
        self.active = ModuleId::Generate;
        let index = self.active_index();
        self.modules[index].prefill_prompt(&prompt);
        if !self.provider.is_connected() {
            self.notice = Some("图片服务尚未连接：配置服务商后即可生成".to_owned());
            return;
        }
        for _ in 0..count.clamp(1, 4) {
            self.enqueue_job(ImageJobRequest {
                operation: ImageOperation::Generate,
                prompt: prompt.clone(),
                source_image: None,
                source_images: Vec::new(),
                mask_image: None,
                negative_prompt: None,
                preferred_provider_id: None,
                aspect_ratio: yz_kernel::AspectRatio::Landscape,
                width: 1536,
                height: 1024,
                count: 1,
            });
        }
    }
}

impl eframe::App for YunZhangApp {
    fn logic(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        yz_kernel::clamp_ui_scale(ctx);
        self.handle_dropped_files(ctx);
        self.poll_jobs(ctx);
        // 收完结果再排下一批：一次只跑 MAX_CONCURRENT_JOBS 个。
        self.pump_queue();
        self.poll_auth();
        self.sync_window_title(ctx);
        self.persist_window_size(ctx);
        if self
            .queue
            .jobs()
            .iter()
            .any(|job| matches!(job.status, JobStatus::Queued | JobStatus::Running))
        {
            // 有任务在跑就持续重绘，进度才会动。
            ctx.request_repaint_after(std::time::Duration::from_millis(120));
        }
        // 登录/发码/重置也是后台线程：不主动重绘的话，请求早回来了但界面还停在
        // 「正在连接…」，直到用户碰一下鼠标才刷新（实测踩到）。
        if self.auth.is_waiting() {
            ctx.request_repaint_after(std::time::Duration::from_millis(100));
        }
    }

    fn ui(&mut self, ui: &mut egui::Ui, _frame: &mut eframe::Frame) {
        // ⚠️ 不能每帧 `set_visuals(Visuals::light())`：那会把 `apply_app_style` 里配好的
        // 调色板、圆角和控件状态全部覆盖回 egui 默认亮色（选中的筛选块会变成默认蓝，
        // 和「不用霓虹蓝」的视觉方向直接冲突）。这里只声明**主题偏好**，
        // 实际样式仍由 `apply_app_style` 注入到 Light 主题上。
        ui.ctx().set_theme(egui::ThemePreference::Light);

        // 登录闸门：未登录（或正在校验）时独占整窗，只画登录页。
        if self.gate != Gate::In {
            self.show_auth_page(ui);
            return;
        }

        let descriptor = self.active_descriptor();
        let index = self.active_index();

        // 忙碌状态广播：有任务在跑时所有模块禁用提交、显示进行中。
        let busy = self
            .queue
            .jobs()
            .iter()
            .any(|job| matches!(job.status, JobStatus::Queued | JobStatus::Running));
        for module in self.modules.iter_mut() {
            module.on_busy_changed(busy);
        }

        // 任务完成广播：把成品资产路径交付给当前模块（生成/修改页展示结果图）。
        if !self.pending_finished.is_empty() {
            let index = self.active_index();
            let finished = std::mem::take(&mut self.pending_finished);
            for path in &finished {
                self.modules[index].on_job_finished(path);
            }
        }

        self.show_navigation(ui);
        let command = self.show_controls_panel(ui);
        self.show_settings(ui.ctx());

        // 键盘：Esc 收起浮层，Ctrl+Enter 提交当前页的主操作。
        let (escape, submit) = ui.ctx().input(|input| {
            (
                input.key_pressed(egui::Key::Escape),
                input.modifiers.command && input.key_pressed(egui::Key::Enter),
            )
        });
        if escape {
            self.settings_open = false;
            self.modules[index].on_escape();
        }
        if submit {
            // 面板里点按钮与快捷键走同一条命令通道，不另开分支。
            if command.is_none() {
                let shortcut_command = self.modules[index].keyboard_submit();
                if let Some(command) = shortcut_command {
                    self.apply_command(command);
                }
            }
        }

        egui::CentralPanel::default()
            .frame(
                egui::Frame::new()
                    .fill(palette::PAPER)
                    .inner_margin(egui::Margin::symmetric(26, 22)),
            )
            .show(ui, |ui| {
                ui.label(
                    RichText::new(descriptor.page_title)
                        .size(30.0)
                        .strong()
                        .color(palette::TEXT),
                );
                ui.add_space(6.0);
                ui.label(
                    RichText::new(descriptor.subtitle)
                        .size(14.0)
                        .color(palette::MUTED),
                );
                ui.add_space(22.0);
                self.modules[index].show_preview(ui);
            });

        // 统一出口：面板按钮产生的命令与新加的快捷键走同一处实现。
        if let Some(command) = command {
            self.apply_command(command);
        }
    }
}

/// 统计本地资产目录：文件数与总字节。目录不存在时返回 (0, 0)。
fn count_assets(data: &UserData) -> (usize, u64) {
    let dir = data.assets_dir();
    let Ok(entries) = std::fs::read_dir(dir) else {
        return (0, 0);
    };
    let mut files = 0;
    let mut bytes = 0u64;
    for entry in entries.flatten() {
        if let Ok(meta) = entry.metadata()
            && meta.is_file()
        {
            files += 1;
            bytes += meta.len();
        }
    }
    (files, bytes)
}

/// 命令行参数。首版只有两种用法：
/// - `yuncai-desktop.exe <图片>`      资源管理器「打开方式」，进「修改」页
/// - `yuncai-desktop.exe --generate <描述> [--count N]`  启动即提交一个生成任务
///
/// `--generate` 不是测试脚手架：批量/快捷方式里也用得上，而且它让「真实 HTTP 链路」
/// 可以被脚本重复验证（见 `scripts/verify-bridge-e2e.ps1`）。
#[derive(Default)]
struct CliArgs {
    open_image: Option<std::path::PathBuf>,
    generate: Option<String>,
    count: u8,
    /// 启动时停在哪个模块（`generate` / `edit` / `history`），用于可复现地拍截图。
    module: Option<String>,
}

fn parse_cli_args() -> CliArgs {
    let mut args = CliArgs {
        count: 1,
        ..Default::default()
    };
    let mut rest = std::env::args().skip(1);
    while let Some(arg) = rest.next() {
        match arg.as_str() {
            "--generate" => args.generate = rest.next(),
            "--module" => args.module = rest.next(),
            "--count" => {
                if let Some(value) = rest.next().and_then(|value| value.parse::<u8>().ok()) {
                    args.count = value.clamp(1, 4);
                }
            }
            other => {
                let path = std::path::PathBuf::from(other);
                if path.is_file() && yz_kernel::is_supported_image(&path) {
                    args.open_image = Some(path);
                }
            }
        }
    }
    args
}

/// 启动时的登录闸门：没登录只能看到登录页，看不到生成/修改/历史。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Gate {
    /// 正在校验本地保存的令牌
    Checking,
    /// 未登录 —— 显示独立登录页
    Login,
    /// 已登录 —— 可以进入功能页
    In,
}

/// 设置面板里「提示词库账号」当前显示哪一套表单。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum AuthPanel {
    /// 邮箱 + 密码 + 登录/注册
    Login,
    /// 忘记密码：发验证码 → 填码 + 新密码 → 重置
    Forgot,
}

/// 从拖放事件里挑出第一张受支持的图片（拖多个文件时只看第一个能用的）。
fn first_supported_image(files: &[egui::DroppedFile]) -> Option<std::path::PathBuf> {
    files.iter().find_map(|file| {
        let path = file.path.as_ref()?;
        yz_kernel::is_supported_image(path).then(|| path.clone())
    })
}
fn main() -> eframe::Result {
    let cli = parse_cli_args();
    let open_path = cli.open_image.clone();

    // 窗口图标：内嵌品牌资源（256×256 PNG）。
    let icon = yz_kernel::embedded_asset("branding/app-icon-256.png")
        .and_then(|bytes| image::load_from_memory(bytes).ok())
        .map(|img| {
            let rgba = img.to_rgba8();
            let (width, height) = rgba.dimensions();
            egui::viewport::IconData {
                rgba: rgba.into_raw(),
                width,
                height,
            }
        });
    // 记得上次的窗口尺寸：每次重开都回到默认大小很烦。
    // 只恢复尺寸不恢复位置 —— 换了显示器/改了分辨率后，旧坐标经常在屏幕外。
    let saved_size = yz_kernel::AppSettings::load(yz_kernel::default_data_root().as_path())
        .window_size
        .unwrap_or([1320.0, 760.0]);
    let mut viewport = egui::ViewportBuilder::default()
        .with_title("云章")
        // 逻辑像素下的默认窗口：1440×900 逻辑屏还要留任务栏与标题栏，
        // 所以高度先取 760（默认 840 会让窗口底边超出工作区，操作条被挡住）。
        .with_inner_size(saved_size)
        .with_min_inner_size([1040.0, 640.0]);
    if let Some(icon) = icon {
        viewport = viewport.with_icon(Arc::new(icon));
    }
    let options = eframe::NativeOptions {
        viewport,
        ..Default::default()
    };

    eframe::run_native(
        "云章",
        options,
        Box::new(move |creation_context| {
            yz_kernel::install_system_cjk_fonts(&creation_context.egui_ctx);
            yz_kernel::apply_app_style(&creation_context.egui_ctx);
            let mut app = YunZhangApp::default();
            // 启动就看登录态：本地有令牌就先验一次，没有就直接停在登录页。
            app.start_gate_check();
            if let Some(prompt) = cli.generate.clone() {
                // 没登录时先记下，登录成功后再真的提交（否则命令行的批量生成会被闸门吞掉）。
                if app.gate == Gate::In {
                    app.startup_generate(prompt, cli.count);
                } else {
                    app.pending_cli_generate = Some((prompt, cli.count));
                }
            }
            if let Some(module) = cli.module.as_deref() {
                app.set_active_module(module);
            }
            if let Some(path) = open_path.clone() {
                app.open_external_image(path);
            }
            Ok(Box::new(app))
        }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dropped(path: Option<&str>) -> egui::DroppedFile {
        egui::DroppedFile {
            path: path.map(std::path::PathBuf::from),
            ..Default::default()
        }
    }

    #[test]
    fn picks_supported_image_from_drop() {
        let files = vec![dropped(Some("C:\\a\\b.png"))];
        assert_eq!(
            first_supported_image(&files),
            Some(std::path::PathBuf::from("C:\\a\\b.png"))
        );
    }

    #[test]
    fn skips_non_images_and_pathless_entries() {
        let files = vec![
            dropped(Some("C:\\a\\note.txt")),
            dropped(None),
            dropped(Some("C:\\a\\pic.WEBP")),
        ];
        // 大小写不敏感；拿到的是第一张受支持的图
        assert_eq!(
            first_supported_image(&files),
            Some(std::path::PathBuf::from("C:\\a\\pic.WEBP"))
        );
    }

    #[test]
    fn no_image_when_nothing_supported() {
        let files = vec![dropped(Some("C:\\a\\x.pdf")), dropped(None)];
        assert_eq!(first_supported_image(&files), None);
        assert_eq!(first_supported_image(&[]), None);
    }
}
