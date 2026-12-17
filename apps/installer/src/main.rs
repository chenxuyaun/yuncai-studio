//! 云章 Windows 安装器（Rust 原生，egui）。
//!
//! 安装目标：`%LOCALAPPDATA%\Programs\云章`（复制主程序 EXE，创建开始菜单快捷方式）。
//! 用法：
//!   yuncai-installer.exe --source <release exe 路径>   // 可选，默认找同目录 yuncai-desktop.exe
//! 说明：本工具不申请管理员权限，安装到当前用户应用目录，无需 UAC。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;

use eframe::egui::{self, Color32, RichText};

const PAPER: Color32 = Color32::from_rgb(230, 227, 220);
const ACCENT: Color32 = Color32::from_rgb(240, 90, 54);
const TEXT: Color32 = Color32::from_rgb(32, 36, 41);
const MUTED: Color32 = Color32::from_rgb(119, 118, 111);

#[derive(Clone, Copy, PartialEq)]
enum Stage {
    Welcome,
    Install,
    Done,
}

struct InstallerApp {
    stage: Stage,
    source: PathBuf,
    target_dir: PathBuf,
    log: Vec<String>,
    failed: bool,
}

fn default_target_dir() -> PathBuf {
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        PathBuf::from(local).join("Programs").join("云章")
    } else {
        PathBuf::from("C:/Programs/云章".replace('/', std::path::MAIN_SEPARATOR_STR))
    }
}

fn resolve_source() -> PathBuf {
    if let Some(value) = std::env::args().find_map(|arg| {
        arg.strip_prefix("--source=")
            .map(|rest| PathBuf::from(rest))
    }) {
        if value.is_file() {
            return value;
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            let candidate = parent.join("yuncai-desktop.exe");
            if candidate.is_file() {
                return candidate;
            }
        }
    }
    PathBuf::from("target/release/yuncai-desktop.exe")
}

fn create_shortcut(target: &Path, link_path: &Path) -> Result<(), String> {
    let target_str = target.to_string_lossy().to_string();
    let link_str = link_path.to_string_lossy().to_string();
    let ps = format!(
        "$ws = New-Object -ComObject WScript.Shell; \
         $s = $ws.CreateShortcut('{link}'); \
         $s.TargetPath = '{target}'; \
         $s.WorkingDirectory = '{dir}'; \
         $s.Save()",
        link = link_str.replace('\'', "''"),
        target = target_str.replace('\'', "''"),
        dir = target
            .parent()
            .map(|p| p.to_string_lossy().replace('\'', "''"))
            .unwrap_or_default(),
    );
    let output = Command::new("powershell")
        .args(["-NoProfile", "-Command", &ps])
        .output()
        .map_err(|error| format!("调用 PowerShell 失败：{error}"))?;
    if output.status.success() {
        Ok(())
    } else {
        Err(format!(
            "创建快捷方式失败：{}",
            String::from_utf8_lossy(&output.stderr).trim()
        ))
    }
}

fn start_menu_dir() -> PathBuf {
    if let Some(appdata) = std::env::var_os("APPDATA") {
        PathBuf::from(appdata).join("Microsoft/Windows/Start Menu/Programs")
    } else {
        default_target_dir()
    }
}

/// 用 reg.exe 向 HKCU 写入当前用户的卸载信息（无需管理员）。
///
/// 键：HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\YunZhang
/// 写入后可在系统「设置 → 应用」中卸载。
fn write_uninstall_registry(target_dir: &Path) -> Result<(), String> {
    let key = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\YunZhang";
    let dir_str = target_dir.to_string_lossy().to_string();
    let exe_str = target_dir
        .join("yuncai-desktop.exe")
        .to_string_lossy()
        .to_string();
    let uninstall_str =
        format!("powershell -ExecutionPolicy Bypass -File {dir_str}\\uninstall.ps1");

    let add = |name: &str, ty: &str, value: &str| {
        let output = Command::new("reg")
            .args(["add", key, "/v", name, "/t", ty, "/d", value, "/f"])
            .output()
            .map_err(|error| format!("调用 reg.exe 失败：{error}"))?;
        if output.status.success() {
            Ok(())
        } else {
            Err(format!(
                "写入注册表项 {name} 失败：{}",
                String::from_utf8_lossy(&output.stderr).trim()
            ))
        }
    };

    add("DisplayName", "REG_SZ", "云章")?;
    add("DisplayIcon", "REG_SZ", &exe_str)?;
    add("InstallLocation", "REG_SZ", &dir_str)?;
    add("UninstallString", "REG_SZ", &uninstall_str)?;
    add("NoModify", "REG_DWORD", "1")?;
    add("NoRepair", "REG_DWORD", "1")?;
    add("Publisher", "REG_SZ", "云章")?;
    Ok(())
}

fn do_install(app: &mut InstallerApp) {
    app.stage = Stage::Install;
    let source = app.source.clone();
    let target_dir = app.target_dir.clone();
    let log = &mut app.log;
    log.push(format!("源程序：{}", source.display()));
    log.push(format!("安装目录：{}", target_dir.display()));

    let result = (|| -> Result<(), String> {
        if !source.is_file() {
            return Err(format!("找不到主程序：{}", source.display()));
        }
        std::fs::create_dir_all(&target_dir)
            .map_err(|error| format!("创建安装目录失败：{error}"))?;
        std::fs::copy(&source, target_dir.join("yuncai-desktop.exe"))
            .map_err(|error| format!("复制主程序失败：{error}"))?;
        // 卸载说明
        let uninstall = target_dir.join("uninstall.ps1");
        let script = format!(
            "Remove-Item -Recurse -Force '{dir}';\nRemove-Item -Force '{link}';\n",
            dir = target_dir.to_string_lossy().replace('\'', "''"),
            link = start_menu_dir()
                .join("云章.lnk")
                .to_string_lossy()
                .replace('\'', "''"),
        );
        std::fs::write(&uninstall, script).map_err(|error| format!("写入卸载脚本失败：{error}"))?;

        let link = start_menu_dir().join("云章.lnk");
        create_shortcut(&target_dir.join("yuncai-desktop.exe"), &link)?;
        Ok(())
    })();

    match result {
        Ok(()) => {
            app.log
                .push("✓ 安装完成（开始菜单已建「云章」快捷方式）。".to_owned());
            match write_uninstall_registry(&target_dir) {
                Ok(()) => {
                    app.log.push(
                        "✓ 已写入当前用户卸载注册表（可在系统「设置 → 应用」中卸载）。".to_owned(),
                    );
                }
                Err(message) => {
                    app.log.push(format!(
                        "⚠ 写入卸载注册表失败（仍可运行 uninstall.ps1 卸载）：{message}"
                    ));
                }
            }
            app.log
                .push("卸载：运行安装目录下 uninstall.ps1。".to_owned());
            app.stage = Stage::Done;
        }
        Err(message) => {
            app.failed = true;
            app.log.push(format!("✗ {message}"));
            app.stage = Stage::Done;
        }
    }
}

impl InstallerApp {
    fn show_welcome(&mut self, ui: &mut egui::Ui) {
        ui.add_space(20.0);
        ui.label(
            RichText::new("云章 Windows")
                .size(30.0)
                .strong()
                .color(TEXT),
        );
        ui.add_space(6.0);
        ui.label(
            RichText::new("Rust 原生图像生成与修改工具")
                .size(14.0)
                .color(MUTED),
        );
        ui.add_space(30.0);
        ui.label(RichText::new("安装将：").strong().color(TEXT));
        ui.add_space(8.0);
        ui.label("· 把主程序复制到当前用户的 Programs 目录；");
        ui.label("· 在开始菜单创建「云章」快捷方式；");
        ui.label("· 不申请管理员权限，不影响系统全局。");
        ui.add_space(24.0);
        ui.label(RichText::new("安装目录").strong().color(TEXT));
        ui.add_space(6.0);
        ui.horizontal(|ui| {
            ui.label(
                RichText::new(self.target_dir.to_string_lossy())
                    .size(13.0)
                    .color(MUTED),
            );
            if ui.button("浏览…").clicked() {
                if let Some(dir) = rfd::FileDialog::new()
                    .set_directory(&self.target_dir)
                    .pick_folder()
                {
                    self.target_dir = dir;
                }
            }
        });
        if self.target_dir.join("yuncai-desktop.exe").is_file() {
            ui.add_space(6.0);
            ui.label(
                RichText::new("检测到已安装，将覆盖")
                    .size(13.0)
                    .color(ACCENT),
            );
        }
        ui.add_space(28.0);
        let width = ui.available_width();
        let button = egui::Button::new(RichText::new("开始安装").color(Color32::WHITE).strong())
            .fill(ACCENT)
            .corner_radius(egui::CornerRadius::same(5))
            .min_size(egui::vec2(width, 46.0));
        if ui.add(button).clicked() {
            self.target_dir = default_target_dir();
            do_install(self);
        }
    }

    fn show_done(&self, ui: &mut egui::Ui) {
        ui.add_space(24.0);
        ui.label(
            RichText::new(if self.failed {
                "安装失败"
            } else {
                "安装完成"
            })
            .size(24.0)
            .strong()
            .color(if self.failed { ACCENT } else { TEXT }),
        );
        ui.add_space(12.0);
        for line in &self.log {
            ui.label(RichText::new(line).size(13.0).color(TEXT));
        }
        ui.add_space(24.0);
        if !self.failed {
            let width = ui.available_width();
            let run = egui::Button::new(RichText::new("运行云章").color(Color32::WHITE).strong())
                .fill(ACCENT)
                .corner_radius(egui::CornerRadius::same(5))
                .min_size(egui::vec2(width, 44.0));
            if ui.add(run).clicked() {
                let _ = Command::new(self.target_dir.join("yuncai-desktop.exe")).spawn();
            }
        }
        ui.add_space(8.0);
        if ui.button("退出").clicked() {
            std::process::exit(0);
        }
    }
}

impl eframe::App for InstallerApp {
    fn ui(&mut self, ui: &mut egui::Ui, _frame: &mut eframe::Frame) {
        ui.ctx().set_visuals(egui::Visuals::light());
        egui::CentralPanel::default()
            .frame(
                egui::Frame::new()
                    .fill(PAPER)
                    .inner_margin(egui::Margin::same(32)),
            )
            .show(ui, |ui| match self.stage {
                Stage::Welcome => self.show_welcome(ui),
                Stage::Install => {
                    ui.add_space(30.0);
                    ui.label(RichText::new("正在安装…").size(20.0).strong().color(TEXT));
                }
                Stage::Done => self.show_done(ui),
            });
    }
}

fn main() -> eframe::Result {
    let icon = image::load_from_memory(include_bytes!("../../../assets/branding/app-icon-256.png"))
        .ok()
        .map(|img| {
            let rgba = img.to_rgba8();
            let (width, height) = rgba.dimensions();
            egui::viewport::IconData {
                rgba: rgba.into_raw(),
                width,
                height,
            }
        });
    let mut viewport = egui::ViewportBuilder::default()
        .with_title("安装云章")
        .with_inner_size([720.0, 520.0])
        .with_min_inner_size([640.0, 480.0]);
    if let Some(icon) = icon {
        viewport = viewport.with_icon(Arc::new(icon));
    }

    let app = InstallerApp {
        stage: Stage::Welcome,
        source: resolve_source(),
        target_dir: default_target_dir(),
        log: Vec::new(),
        failed: false,
    };

    eframe::run_native(
        "安装云章",
        eframe::NativeOptions {
            viewport,
            ..Default::default()
        },
        Box::new(|creation_context| {
            yz_kernel::install_system_cjk_fonts(&creation_context.egui_ctx);
            yz_kernel::apply_app_style(&creation_context.egui_ctx);
            Ok(Box::new(app))
        }),
    )
}
