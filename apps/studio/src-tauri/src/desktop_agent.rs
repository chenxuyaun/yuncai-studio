//! Windows 全桌面 Computer-Use 执行引擎（方案 B）。
//!
//! 零新增外部 Crate，直接复用 `windows-sys 0.61` + `image` + `base64`：
//! - 屏幕捕获：GDI `BitBlt` + `GetDIBits` → 缩放到 ≤1280px JPEG（低 token 延迟）；
//! - 坐标映射：接收 0..1000 归一化坐标 → Win32 `MOUSEEVENTF_ABSOLUTE`（0..65535），天然免疫 DPI 缩放漂移；
//! - 文本输入：`SendInput` + `KEYEVENTF_UNICODE` 原生输入中英文，不污染剪贴板；
//! - 急停保护：每次输入前检测鼠标是否被用户甩到屏幕左上角（x<=4 && y<=4），触发即立刻中止。

use serde::Serialize;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopWindowInfo {
    pub hwnd: isize,
    pub title: String,
    pub is_foreground: bool,
    pub width: i32,
    pub height: i32,
}

#[derive(Clone, Debug, Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DesktopRect {
    pub left: i32,
    pub top: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopUiaElement {
    pub ref_id: String,
    pub name: String,
    pub control_type: String,
    pub x_norm: i32,
    pub y_norm: i32,
    pub width_norm: i32,
    pub height_norm: i32,
    pub global_x_norm: f64,
    pub global_y_norm: f64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopScreenshotResult {
    pub data_url: String,
    pub screen_width: i32,
    pub screen_height: i32,
    pub active_window: String,
    pub scope: String,
    pub capture_rect: DesktopRect,
    pub virtual_rect: DesktopRect,
    pub elements: Vec<DesktopUiaElement>,
}

/// 将 0..1000 归一化坐标映射到 Win32 `MOUSEEVENTF_ABSOLUTE`（0..65535）。
pub fn norm1000_to_abs_u16(norm: f64) -> i32 {
    let clamped = norm.clamp(0.0, 1000.0);
    ((clamped / 1000.0) * 65535.0).round() as i32
}

/// 将局部截屏区域（`capture_rect`）内的 0..1000 归一化坐标投影到全虚拟桌面（`virtual_rect`）的 0..1000 坐标。
pub fn capture_norm_to_virtual_norm(
    x_norm: f64,
    y_norm: f64,
    capture_rect: &DesktopRect,
    virtual_rect: &DesktopRect,
) -> (f64, f64) {
    let vw = virtual_rect.width.max(1) as f64;
    let vh = virtual_rect.height.max(1) as f64;
    let px = (capture_rect.left as f64)
        + (x_norm.clamp(0.0, 1000.0) / 1000.0) * (capture_rect.width.max(1) as f64);
    let py = (capture_rect.top as f64)
        + (y_norm.clamp(0.0, 1000.0) / 1000.0) * (capture_rect.height.max(1) as f64);
    let gx = ((px - (virtual_rect.left as f64)) / vw * 1000.0).clamp(0.0, 1000.0);
    let gy = ((py - (virtual_rect.top as f64)) / vh * 1000.0).clamp(0.0, 1000.0);
    (gx, gy)
}

fn pixel_glyph(ch: u8) -> Option<[u8; 5]> {
    match ch {
        b'0' => Some([0b111, 0b101, 0b101, 0b101, 0b111]),
        b'1' => Some([0b010, 0b110, 0b010, 0b010, 0b111]),
        b'2' => Some([0b111, 0b001, 0b111, 0b100, 0b111]),
        b'3' => Some([0b111, 0b001, 0b111, 0b001, 0b111]),
        b'4' => Some([0b101, 0b101, 0b111, 0b001, 0b001]),
        b'5' => Some([0b111, 0b100, 0b111, 0b001, 0b111]),
        b'6' => Some([0b111, 0b100, 0b111, 0b101, 0b111]),
        b'7' => Some([0b111, 0b001, 0b010, 0b010, 0b010]),
        b'8' => Some([0b111, 0b101, 0b111, 0b101, 0b111]),
        b'9' => Some([0b111, 0b101, 0b111, 0b001, 0b111]),
        b'u' | b'U' => Some([0b101, 0b101, 0b101, 0b101, 0b111]),
        _ => None,
    }
}

fn draw_pixel_badge(
    img: &mut image::RgbImage,
    ox: u32,
    oy: u32,
    text: &str,
    bg: [u8; 3],
    alpha: f32,
) {
    let (w, h) = img.dimensions();
    let blend = |img: &mut image::RgbImage, x: u32, y: u32, r: u8, g: u8, b: u8, a: f32| {
        if x >= w || y >= h {
            return;
        }
        let p = img.get_pixel_mut(x, y);
        p[0] = ((p[0] as f32) * (1.0 - a) + (r as f32) * a) as u8;
        p[1] = ((p[1] as f32) * (1.0 - a) + (g as f32) * a) as u8;
        p[2] = ((p[2] as f32) * (1.0 - a) + (b as f32) * a) as u8;
    };
    let bw = (text.len() as u32) * 8 + 4;
    let bh = 14u32;
    for dy in 0..bh {
        for dx in 0..bw {
            blend(img, ox + dx, oy + dy, bg[0], bg[1], bg[2], alpha);
        }
    }
    for (idx, ch) in text.bytes().enumerate() {
        let Some(glyph) = pixel_glyph(ch) else {
            continue;
        };
        let gx = ox + 3 + (idx as u32) * 8;
        let gy = oy + 2;
        for (row, &bits) in glyph.iter().enumerate() {
            for col in 0..3u32 {
                if (bits >> (2 - col)) & 1 == 1 {
                    for sy in 0..2u32 {
                        for sx in 0..2u32 {
                            blend(
                                img,
                                gx + col * 2 + sx,
                                gy + (row as u32) * 2 + sy,
                                255,
                                255,
                                255,
                                1.0,
                            );
                        }
                    }
                }
            }
        }
    }
}

/// 在截屏上叠加半透明 10×10 坐标标尺网格（100..900）与清晰数字刻度，帮助通用视觉模型精准读出 (x, y) 坐标。
pub fn draw_coord_grid(img: &mut image::RgbImage) {
    let (w, h) = img.dimensions();
    if w < 200 || h < 120 {
        return;
    }
    let blend = |img: &mut image::RgbImage, x: u32, y: u32, r: u8, g: u8, b: u8, alpha: f32| {
        if x >= w || y >= h {
            return;
        }
        let p = img.get_pixel_mut(x, y);
        p[0] = ((p[0] as f32) * (1.0 - alpha) + (r as f32) * alpha) as u8;
        p[1] = ((p[1] as f32) * (1.0 - alpha) + (g as f32) * alpha) as u8;
        p[2] = ((p[2] as f32) * (1.0 - alpha) + (b as f32) * alpha) as u8;
    };

    for step in 1..10u32 {
        let gx = (w * step) / 10;
        for y in 0..h {
            blend(img, gx, y, 255, 85, 51, 0.22);
        }
        let label = format!("{}00", step);
        draw_pixel_badge(
            img,
            gx.saturating_add(2).min(w.saturating_sub(30)),
            2,
            &label,
            [255, 85, 51],
            0.78,
        );

        let gy = (h * step) / 10;
        for x in 0..w {
            blend(img, x, gy, 255, 85, 51, 0.22);
        }
        draw_pixel_badge(
            img,
            2,
            gy.saturating_add(2).min(h.saturating_sub(16)),
            &label,
            [255, 85, 51],
            0.78,
        );
    }
}

/// 在截屏上绘制 Windows UI Automation 交互控件的红色 Set-of-Mark 边框与 `u1..uN` 编号徽章。
pub fn draw_uia_som_boxes(img: &mut image::RgbImage, elements: &[DesktopUiaElement]) {
    let (w, h) = img.dimensions();
    if w < 120 || h < 80 || elements.is_empty() {
        return;
    }
    let set_px = |img: &mut image::RgbImage, x: u32, y: u32| {
        if x < w && y < h {
            let p = img.get_pixel_mut(x, y);
            p[0] = 232;
            p[1] = 48;
            p[2] = 36;
        }
    };

    for el in elements {
        let cx = ((el.x_norm as f64) / 1000.0 * (w as f64)).round() as i32;
        let cy = ((el.y_norm as f64) / 1000.0 * (h as f64)).round() as i32;
        let bw = (((el.width_norm as f64) / 1000.0 * (w as f64)).round() as i32).max(12);
        let bh = (((el.height_norm as f64) / 1000.0 * (h as f64)).round() as i32).max(12);

        let x0 = (cx - bw / 2).clamp(0, (w as i32) - 1) as u32;
        let y0 = (cy - bh / 2).clamp(0, (h as i32) - 1) as u32;
        let x1 = (cx + bw / 2).clamp(0, (w as i32) - 1) as u32;
        let y1 = (cy + bh / 2).clamp(0, (h as i32) - 1) as u32;

        // 2px 鲜红边框
        for x in x0..=x1 {
            set_px(img, x, y0);
            set_px(img, x, y0.saturating_add(1));
            set_px(img, x, y1);
            set_px(img, x, y1.saturating_sub(1));
        }
        for y in y0..=y1 {
            set_px(img, x0, y);
            set_px(img, x0.saturating_add(1), y);
            set_px(img, x1, y);
            set_px(img, x1.saturating_sub(1), y);
        }

        let badge_w = (el.ref_id.len() as u32) * 8 + 4;
        let bx = x0.min(w.saturating_sub(badge_w + 1));
        let by = y0.saturating_sub(14).min(h.saturating_sub(15));
        draw_pixel_badge(img, bx, by, &el.ref_id, [220, 38, 38], 0.92);
    }
}

#[cfg(target_os = "windows")]
mod win_impl {
    use super::{
        DesktopRect, DesktopScreenshotResult, DesktopUiaElement, DesktopWindowInfo,
        draw_coord_grid, draw_uia_som_boxes, norm1000_to_abs_u16,
    };
    use base64::Engine as _;
    use std::collections::VecDeque;
    use std::ffi::c_void;
    use std::mem::size_of;
    use std::time::{Duration, Instant};
    use windows::Win32::Foundation::HWND as WinHwnd;
    use windows::Win32::System::Com::{
        CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
    };
    use windows::Win32::UI::Accessibility::{
        CUIAutomation, IUIAutomation, IUIAutomationElement, UIA_ButtonControlTypeId,
        UIA_CONTROLTYPE_ID, UIA_CheckBoxControlTypeId, UIA_ComboBoxControlTypeId,
        UIA_DocumentControlTypeId, UIA_EditControlTypeId, UIA_HyperlinkControlTypeId,
        UIA_ListItemControlTypeId, UIA_MenuItemControlTypeId, UIA_RadioButtonControlTypeId,
        UIA_TabItemControlTypeId, UIA_TreeItemControlTypeId,
    };
    use windows_sys::Win32::Foundation::{HANDLE, HWND, LPARAM, POINT, RECT};
    use windows_sys::Win32::Graphics::Gdi::{
        BI_RGB, BITMAPINFO, BITMAPINFOHEADER, BitBlt, CreateCompatibleBitmap, CreateCompatibleDC,
        DIB_RGB_COLORS, DeleteDC, DeleteObject, GetDC, GetDIBits, ReleaseDC, SRCCOPY, SelectObject,
    };
    use windows_sys::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData,
    };
    use windows_sys::Win32::System::Memory::{
        GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalUnlock,
    };
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT, KEYEVENTF_KEYUP,
        KEYEVENTF_UNICODE, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP,
        MOUSEEVENTF_MOVE, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_VIRTUALDESK,
        MOUSEEVENTF_WHEEL, MOUSEINPUT, SendInput, VK_BACK, VK_CONTROL, VK_DELETE, VK_DOWN, VK_END,
        VK_ESCAPE, VK_HOME, VK_LEFT, VK_LWIN, VK_MENU, VK_NEXT, VK_PRIOR, VK_RETURN, VK_RIGHT,
        VK_SHIFT, VK_SPACE, VK_TAB, VK_UP,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        BringWindowToTop, EnumWindows, GetCursorPos, GetForegroundWindow, GetSystemMetrics,
        GetWindowRect, GetWindowTextLengthW, GetWindowTextW, IsIconic, IsWindowVisible,
        SM_CXSCREEN, SM_CXVIRTUALSCREEN, SM_CYSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN,
        SM_YVIRTUALSCREEN, SW_RESTORE, SW_SHOW, SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER,
        SetForegroundWindow, SetWindowPos, ShowWindow,
    };
    use windows_sys::core::BOOL;

    const CAPTUREBLT: u32 = 0x4000_0000;

    fn read_window_title(hwnd: HWND) -> String {
        unsafe {
            let len = GetWindowTextLengthW(hwnd);
            if len <= 0 {
                return String::new();
            }
            let mut buf = vec![0u16; (len as usize) + 1];
            let written = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
            if written <= 0 {
                return String::new();
            }
            String::from_utf16_lossy(&buf[..written as usize])
                .trim()
                .to_owned()
        }
    }

    /// 硬件级急停保护：用户把鼠标甩到主屏或虚拟桌面最左上角时立即中止执行。
    pub fn check_corner_failsafe() -> Result<(), String> {
        unsafe {
            let mut pt = POINT { x: 0, y: 0 };
            let vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
            let vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
            if GetCursorPos(&mut pt) != 0 {
                let hit_primary_corner = pt.x >= 0 && pt.x <= 4 && pt.y >= 0 && pt.y <= 4;
                let hit_virtual_corner = pt.x <= vx + 4 && pt.y <= vy + 4;
                if hit_primary_corner || hit_virtual_corner {
                    return Err(
                        "EMERGENCY_STOP: 检测到鼠标移至屏幕左上角急停区，已立即中止桌面接管。"
                            .to_owned(),
                    );
                }
            }
        }
        Ok(())
    }

    pub fn list_windows() -> Vec<DesktopWindowInfo> {
        struct CollectCtx {
            fg: HWND,
            items: Vec<DesktopWindowInfo>,
        }
        unsafe extern "system" fn enum_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
            unsafe {
                let iconic = IsIconic(hwnd) != 0;
                if IsWindowVisible(hwnd) == 0 && !iconic {
                    return 1;
                }
                let title = read_window_title(hwnd);
                if title.is_empty() {
                    return 1;
                }
                let mut rect = RECT {
                    left: 0,
                    top: 0,
                    right: 0,
                    bottom: 0,
                };
                if GetWindowRect(hwnd, &mut rect) == 0 {
                    return 1;
                }
                let w = rect.right - rect.left;
                let h = rect.bottom - rect.top;
                if !iconic && (w < 120 || h < 80) {
                    return 1;
                }
                let ctx = &mut *(lparam as *mut CollectCtx);
                ctx.items.push(DesktopWindowInfo {
                    hwnd: hwnd as isize,
                    title,
                    is_foreground: hwnd == ctx.fg,
                    width: w,
                    height: h,
                });
                1
            }
        }
        let mut ctx = CollectCtx {
            fg: unsafe { GetForegroundWindow() },
            items: Vec::new(),
        };
        unsafe {
            EnumWindows(Some(enum_cb), (&mut ctx as *mut CollectCtx) as LPARAM);
        }
        ctx.items.truncate(30);
        ctx.items
    }

    fn expand_window_aliases(q: &str) -> Vec<String> {
        let lower = q.trim().to_ascii_lowercase();
        let mut terms = vec![lower.clone()];
        let extra: &[&str] = match lower.as_str() {
            "微信" | "wechat" | "weixin" => &["微信", "wechat", "weixin"],
            "剪映" | "capcut" | "jianying" => &["剪映", "capcut", "jianying"],
            "记事本" | "notepad" => &["记事本", "notepad"],
            "文件资源管理器" | "explorer" => &["文件资源管理器", "explorer"],
            "飞书" | "feishu" | "lark" => &["飞书", "feishu", "lark"],
            "钉钉" | "dingtalk" => &["钉钉", "dingtalk"],
            _ => &[],
        };
        for t in extra {
            if !terms.iter().any(|x| x == t) {
                terms.push((*t).to_owned());
            }
        }
        terms
    }

    fn find_window_by_query(title_query: &str) -> Option<(HWND, String)> {
        struct SearchCtx {
            terms: Vec<String>,
            visible_normal: Option<(HWND, String)>,
            minimized: Option<(HWND, String)>,
            hidden_tray: Option<(HWND, String)>,
        }
        unsafe extern "system" fn search_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
            unsafe {
                let title = read_window_title(hwnd);
                if title.is_empty() {
                    return 1;
                }
                let lower = title.to_ascii_lowercase();
                let ctx = &mut *(lparam as *mut SearchCtx);
                if !ctx.terms.iter().any(|t| lower.contains(t.as_str())) {
                    return 1;
                }
                let visible = IsWindowVisible(hwnd) != 0;
                let iconic = IsIconic(hwnd) != 0;
                if visible && !iconic {
                    let mut rect = RECT {
                        left: 0,
                        top: 0,
                        right: 0,
                        bottom: 0,
                    };
                    if GetWindowRect(hwnd, &mut rect) != 0 {
                        let w = rect.right - rect.left;
                        let h = rect.bottom - rect.top;
                        if w >= 120 && h >= 80 && ctx.visible_normal.is_none() {
                            ctx.visible_normal = Some((hwnd, title));
                            return 0; // 找到最优正常可见窗口，提前终止枚举
                        }
                    }
                } else if iconic && ctx.minimized.is_none() {
                    ctx.minimized = Some((hwnd, title));
                } else if !visible && ctx.hidden_tray.is_none() {
                    ctx.hidden_tray = Some((hwnd, title));
                }
                1
            }
        }
        let mut ctx = SearchCtx {
            terms: expand_window_aliases(title_query),
            visible_normal: None,
            minimized: None,
            hidden_tray: None,
        };
        unsafe {
            EnumWindows(Some(search_cb), (&mut ctx as *mut SearchCtx) as LPARAM);
        }
        ctx.visible_normal.or(ctx.minimized).or(ctx.hidden_tray)
    }

    pub fn focus_window(title_query: &str) -> Result<String, String> {
        let q = title_query.trim();
        if q.is_empty() {
            return Err("窗口名称关键词不能为空".to_owned());
        }
        let (hwnd, title) = find_window_by_query(q)
            .ok_or_else(|| format!("未找到标题包含「{title_query}」的窗口（请确认该软件已启动；若在系统托盘隐藏，请先点击托盘图标）"))?;
        unsafe {
            ShowWindow(hwnd, SW_SHOW);
            ShowWindow(hwnd, SW_RESTORE);
            BringWindowToTop(hwnd);
            SetForegroundWindow(hwnd);
        }
        std::thread::sleep(std::time::Duration::from_millis(240));
        Ok(title)
    }

    /// 原生移动/调整指定窗口（或当前前台窗口）在多屏虚拟桌面上的位置与尺寸（0..1000 归一化坐标）。
    pub fn move_window_norm(
        title_query: Option<&str>,
        x_norm: f64,
        y_norm: f64,
        width_norm: Option<f64>,
        height_norm: Option<f64>,
    ) -> Result<String, String> {
        check_corner_failsafe()?;
        let (hwnd, title) = match title_query.map(str::trim).filter(|s| !s.is_empty()) {
            Some(q) => {
                find_window_by_query(q).ok_or_else(|| format!("未找到标题包含「{q}」的窗口"))?
            }
            None => {
                let fg = unsafe { GetForegroundWindow() };
                if fg.is_null() {
                    return Err("当前没有可移动的前台窗口".to_owned());
                }
                (fg, read_window_title(fg))
            }
        };
        unsafe {
            let mut vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
            let mut vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
            let mut vw = GetSystemMetrics(SM_CXVIRTUALSCREEN);
            let mut vh = GetSystemMetrics(SM_CYVIRTUALSCREEN);
            if vw <= 0 || vh <= 0 {
                vx = 0;
                vy = 0;
                vw = GetSystemMetrics(SM_CXSCREEN);
                vh = GetSystemMetrics(SM_CYSCREEN);
            }
            ShowWindow(hwnd, SW_RESTORE);
            let px = vx + ((x_norm.clamp(0.0, 980.0) / 1000.0) * (vw as f64)).round() as i32;
            let py = vy + ((y_norm.clamp(0.0, 980.0) / 1000.0) * (vh as f64)).round() as i32;
            let (pw, ph, flags) = match (width_norm, height_norm) {
                (Some(wn), Some(hn)) => (
                    ((wn.clamp(80.0, 1000.0) / 1000.0) * (vw as f64)).round() as i32,
                    ((hn.clamp(80.0, 1000.0) / 1000.0) * (vh as f64)).round() as i32,
                    SWP_NOZORDER | SWP_NOACTIVATE,
                ),
                _ => (0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE),
            };
            let ok = SetWindowPos(hwnd, std::ptr::null_mut(), px, py, pw, ph, flags);
            if ok == 0 {
                return Err(format!("移动窗口「{title}」失败（可能为管理员权限窗口）"));
            }
            SetForegroundWindow(hwnd);
        }
        std::thread::sleep(std::time::Duration::from_millis(160));
        Ok(title)
    }

    fn uia_control_type_label(ct: UIA_CONTROLTYPE_ID) -> Option<&'static str> {
        match ct {
            x if x == UIA_ButtonControlTypeId => Some("Button"),
            x if x == UIA_EditControlTypeId => Some("Edit"),
            x if x == UIA_DocumentControlTypeId => Some("Document"),
            x if x == UIA_ListItemControlTypeId => Some("ListItem"),
            x if x == UIA_TabItemControlTypeId => Some("TabItem"),
            x if x == UIA_MenuItemControlTypeId => Some("MenuItem"),
            x if x == UIA_HyperlinkControlTypeId => Some("Hyperlink"),
            x if x == UIA_CheckBoxControlTypeId => Some("CheckBox"),
            x if x == UIA_ComboBoxControlTypeId => Some("ComboBox"),
            x if x == UIA_RadioButtonControlTypeId => Some("RadioButton"),
            x if x == UIA_TreeItemControlTypeId => Some("TreeItem"),
            _ => None,
        }
    }

    /// 进程内零子进程开销扫描前台窗口的 Windows UI Automation 交互控件树（限时 350ms、最多 50 个元素）。
    fn scan_foreground_uia_elements(
        hwnd: HWND,
        capture_rect: &DesktopRect,
        virtual_rect: &DesktopRect,
    ) -> Vec<DesktopUiaElement> {
        if hwnd.is_null() || capture_rect.width <= 0 || capture_rect.height <= 0 {
            return Vec::new();
        }
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let Ok(uia) =
                CoCreateInstance::<_, IUIAutomation>(&CUIAutomation, None, CLSCTX_INPROC_SERVER)
            else {
                return Vec::new();
            };
            let Ok(root) = uia.ElementFromHandle(WinHwnd(hwnd)) else {
                return Vec::new();
            };
            let Ok(walker) = uia.ControlViewWalker() else {
                return Vec::new();
            };

            let deadline = Instant::now() + Duration::from_millis(350);
            let mut queue: VecDeque<(IUIAutomationElement, u8)> = VecDeque::new();
            queue.push_back((root, 0));

            let mut visited = 0usize;
            let mut results: Vec<DesktopUiaElement> = Vec::new();
            let mut centers: Vec<(i32, i32)> = Vec::new();
            let max_area = ((capture_rect.width as i64) * (capture_rect.height as i64)) * 75 / 100;

            while let Some((el, depth)) = queue.pop_front() {
                if visited >= 420 || results.len() >= 50 || Instant::now() >= deadline {
                    break;
                }
                visited += 1;

                if depth > 0 {
                    if let Ok(ct) = el.CurrentControlType() {
                        if let Some(label) = uia_control_type_label(ct) {
                            let enabled =
                                el.CurrentIsEnabled().map(|b| b.as_bool()).unwrap_or(true);
                            let offscreen = el
                                .CurrentIsOffscreen()
                                .map(|b| b.as_bool())
                                .unwrap_or(false);
                            if enabled && !offscreen {
                                if let Ok(r) = el.CurrentBoundingRectangle() {
                                    let bw = r.right - r.left;
                                    let bh = r.bottom - r.top;
                                    let area = (bw as i64) * (bh as i64);
                                    let cx = r.left + bw / 2;
                                    let cy = r.top + bh / 2;
                                    let in_capture = cx >= capture_rect.left
                                        && cx <= capture_rect.left + capture_rect.width
                                        && cy >= capture_rect.top
                                        && cy <= capture_rect.top + capture_rect.height;
                                    if bw >= 12
                                        && bh >= 12
                                        && area > 0
                                        && area < max_area
                                        && in_capture
                                    {
                                        let dup = centers.iter().any(|(px, py)| {
                                            (px - cx).abs() <= 6 && (py - cy).abs() <= 6
                                        });
                                        if !dup {
                                            let raw_name = el
                                                .CurrentName()
                                                .map(|b| b.to_string())
                                                .unwrap_or_default();
                                            let clean_name: String = raw_name
                                                .replace('\n', " ")
                                                .replace('\r', " ")
                                                .trim()
                                                .chars()
                                                .take(36)
                                                .collect();
                                            let x_norm = (((cx - capture_rect.left) as f64)
                                                / (capture_rect.width as f64)
                                                * 1000.0)
                                                .round()
                                                .clamp(0.0, 1000.0)
                                                as i32;
                                            let y_norm = (((cy - capture_rect.top) as f64)
                                                / (capture_rect.height as f64)
                                                * 1000.0)
                                                .round()
                                                .clamp(0.0, 1000.0)
                                                as i32;
                                            let width_norm = ((bw as f64)
                                                / (capture_rect.width as f64)
                                                * 1000.0)
                                                .round()
                                                .clamp(1.0, 1000.0)
                                                as i32;
                                            let height_norm = ((bh as f64)
                                                / (capture_rect.height as f64)
                                                * 1000.0)
                                                .round()
                                                .clamp(1.0, 1000.0)
                                                as i32;
                                            let global_x_norm = (((cx - virtual_rect.left) as f64)
                                                / (virtual_rect.width.max(1) as f64)
                                                * 1000.0)
                                                .clamp(0.0, 1000.0);
                                            let global_y_norm = (((cy - virtual_rect.top) as f64)
                                                / (virtual_rect.height.max(1) as f64)
                                                * 1000.0)
                                                .clamp(0.0, 1000.0);

                                            centers.push((cx, cy));
                                            results.push(DesktopUiaElement {
                                                ref_id: format!("u{}", results.len() + 1),
                                                name: clean_name,
                                                control_type: label.to_owned(),
                                                x_norm,
                                                y_norm,
                                                width_norm,
                                                height_norm,
                                                global_x_norm,
                                                global_y_norm,
                                            });
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                if depth < 9 {
                    if let Ok(mut child) = walker.GetFirstChildElement(&el) {
                        loop {
                            queue.push_back((child.clone(), depth + 1));
                            if queue.len() > 500 || Instant::now() >= deadline {
                                break;
                            }
                            match walker.GetNextSiblingElement(&child) {
                                Ok(next) => child = next,
                                Err(_) => break,
                            }
                        }
                    }
                }
            }

            results
        }
    }

    pub fn capture_screenshot(
        max_width: u32,
        quality: u8,
        show_grid: bool,
        scope: &str,
        include_uia: bool,
    ) -> Result<DesktopScreenshotResult, String> {
        let fg_hwnd = unsafe { GetForegroundWindow() };
        let active_window = read_window_title(fg_hwnd);

        let (virtual_rect, capture_rect, effective_scope, bgra) = unsafe {
            let mut vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
            let mut vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
            let mut vw = GetSystemMetrics(SM_CXVIRTUALSCREEN);
            let mut vh = GetSystemMetrics(SM_CYVIRTUALSCREEN);
            if vw <= 0 || vh <= 0 {
                vx = 0;
                vy = 0;
                vw = GetSystemMetrics(SM_CXSCREEN);
                vh = GetSystemMetrics(SM_CYSCREEN);
            }
            if vw <= 0 || vh <= 0 {
                return Err("无法读取显示器虚拟桌面分辨率".to_owned());
            }
            let vrect = DesktopRect {
                left: vx,
                top: vy,
                width: vw,
                height: vh,
            };

            let is_self_window = active_window.contains("云章")
                || active_window.to_ascii_lowercase().contains("yuncai");
            let want_active_window = match scope {
                "active_window" => true,
                "auto" => !active_window.is_empty() && !is_self_window,
                _ => false,
            };

            let mut crect = vrect.clone();
            let mut eff_scope = "full".to_owned();
            if want_active_window && !fg_hwnd.is_null() {
                let mut r = RECT {
                    left: 0,
                    top: 0,
                    right: 0,
                    bottom: 0,
                };
                if GetWindowRect(fg_hwnd, &mut r) != 0 {
                    let cl = r.left.max(vx);
                    let ct = r.top.max(vy);
                    let cr = r.right.min(vx + vw);
                    let cb = r.bottom.min(vy + vh);
                    let cw = cr - cl;
                    let ch = cb - ct;
                    if cw >= 240 && ch >= 160 {
                        crect = DesktopRect {
                            left: cl,
                            top: ct,
                            width: cw,
                            height: ch,
                        };
                        eff_scope = "active_window".to_owned();
                    }
                }
            }

            let screen_dc = GetDC(std::ptr::null_mut());
            if screen_dc.is_null() {
                return Err("GetDC 失败，无法捕获桌面画面".to_owned());
            }
            let mem_dc = CreateCompatibleDC(screen_dc);
            let bitmap = CreateCompatibleBitmap(screen_dc, crect.width, crect.height);
            let old_obj = SelectObject(mem_dc, bitmap);
            let ok = BitBlt(
                mem_dc,
                0,
                0,
                crect.width,
                crect.height,
                screen_dc,
                crect.left,
                crect.top,
                SRCCOPY | CAPTUREBLT,
            );

            let mut bmi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: crect.width,
                    biHeight: -crect.height, // top-down DIB
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB,
                    biSizeImage: 0,
                    biXPelsPerMeter: 0,
                    biYPelsPerMeter: 0,
                    biClrUsed: 0,
                    biClrImportant: 0,
                },
                bmiColors: [std::mem::zeroed(); 1],
            };
            let mut buf = vec![0u8; (crect.width as usize) * (crect.height as usize) * 4];
            if ok != 0 {
                GetDIBits(
                    mem_dc,
                    bitmap,
                    0,
                    crect.height as u32,
                    buf.as_mut_ptr() as *mut c_void,
                    &mut bmi,
                    DIB_RGB_COLORS,
                );
            }
            SelectObject(mem_dc, old_obj);
            DeleteObject(bitmap);
            DeleteDC(mem_dc);
            ReleaseDC(std::ptr::null_mut(), screen_dc);
            if ok == 0 {
                return Err("BitBlt 桌面截屏失败".to_owned());
            }
            (vrect, crect, eff_scope, buf)
        };

        let elements = if include_uia {
            scan_foreground_uia_elements(fg_hwnd, &capture_rect, &virtual_rect)
        } else {
            Vec::new()
        };

        let mut rgb =
            Vec::with_capacity((capture_rect.width as usize) * (capture_rect.height as usize) * 3);
        for chunk in bgra.chunks_exact(4) {
            rgb.push(chunk[2]);
            rgb.push(chunk[1]);
            rgb.push(chunk[0]);
        }
        let img =
            image::RgbImage::from_raw(capture_rect.width as u32, capture_rect.height as u32, rgb)
                .ok_or_else(|| "构造截屏 RGB 缓冲区失败".to_owned())?;
        let dyn_img = image::DynamicImage::ImageRgb8(img);
        let resized = if (capture_rect.width as u32) > max_width {
            let target_h = ((capture_rect.height as u64) * (max_width as u64)
                / (capture_rect.width as u64))
                .max(1) as u32;
            dyn_img.resize(max_width, target_h, image::imageops::FilterType::Triangle)
        } else {
            dyn_img
        };

        let mut rgb_out = resized.to_rgb8();
        if show_grid {
            draw_coord_grid(&mut rgb_out);
        }
        if !elements.is_empty() {
            draw_uia_som_boxes(&mut rgb_out, &elements);
        }

        let mut jpeg_bytes = Vec::new();
        let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg_bytes, quality);
        enc.encode_image(&rgb_out)
            .map_err(|e| format!("编码桌面 JPEG 截屏失败：{e}"))?;

        let b64 = base64::engine::general_purpose::STANDARD.encode(&jpeg_bytes);
        Ok(DesktopScreenshotResult {
            data_url: format!("data:image/jpeg;base64,{b64}"),
            screen_width: capture_rect.width,
            screen_height: capture_rect.height,
            active_window,
            scope: effective_scope,
            capture_rect,
            virtual_rect,
            elements,
        })
    }

    fn send_inputs(inputs: &[INPUT]) -> Result<(), String> {
        if inputs.is_empty() {
            return Ok(());
        }
        let sent = unsafe {
            SendInput(
                inputs.len() as u32,
                inputs.as_ptr(),
                size_of::<INPUT>() as i32,
            )
        };
        if sent == 0 {
            return Err(
                "Win32 SendInput 发送失败（可能目标窗口为管理员权限或 UAC 隔离）".to_owned(),
            );
        }
        Ok(())
    }

    fn mouse_input(dx: i32, dy: i32, flags: u32, mouse_data: u32) -> INPUT {
        INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dx,
                    dy,
                    mouseData: mouse_data,
                    dwFlags: flags,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        }
    }

    pub fn click_norm(
        x_norm: f64,
        y_norm: f64,
        button: &str,
        double_click: bool,
    ) -> Result<(), String> {
        check_corner_failsafe()?;
        let ax = norm1000_to_abs_u16(x_norm);
        let ay = norm1000_to_abs_u16(y_norm);
        let (down_flag, up_flag) = if button.eq_ignore_ascii_case("right") {
            (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP)
        } else {
            (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP)
        };

        let abs_flags = MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
        send_inputs(&[mouse_input(ax, ay, MOUSEEVENTF_MOVE | abs_flags, 0)])?;
        std::thread::sleep(std::time::Duration::from_millis(60));

        let clicks = if double_click { 2 } else { 1 };
        for i in 0..clicks {
            check_corner_failsafe()?;
            send_inputs(&[
                mouse_input(ax, ay, down_flag | abs_flags, 0),
                mouse_input(ax, ay, up_flag | abs_flags, 0),
            ])?;
            if i + 1 < clicks {
                std::thread::sleep(std::time::Duration::from_millis(75));
            }
        }
        Ok(())
    }

    pub fn scroll_norm(x_norm: f64, y_norm: f64, delta_y: i32) -> Result<(), String> {
        check_corner_failsafe()?;
        let ax = norm1000_to_abs_u16(x_norm);
        let ay = norm1000_to_abs_u16(y_norm);
        send_inputs(&[mouse_input(
            ax,
            ay,
            MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
            0,
        )])?;
        std::thread::sleep(std::time::Duration::from_millis(40));
        // Windows WHEEL_DELTA = 120; 向下滚动在浏览器习惯里是正 delta_y，Win32 向下是负值
        let wheel = (-delta_y).clamp(-1200, 1200) as i32;
        send_inputs(&[mouse_input(0, 0, MOUSEEVENTF_WHEEL, wheel as u32)])
    }

    pub fn type_unicode(text: &str, press_enter: bool) -> Result<usize, String> {
        check_corner_failsafe()?;
        let mut inputs: Vec<INPUT> = Vec::new();
        for unit in text.encode_utf16() {
            inputs.push(INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wVk: 0,
                        wScan: unit,
                        dwFlags: KEYEVENTF_UNICODE,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            });
            inputs.push(INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wVk: 0,
                        wScan: unit,
                        dwFlags: KEYEVENTF_UNICODE | KEYEVENTF_KEYUP,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            });
        }
        if press_enter {
            inputs.push(INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wVk: VK_RETURN,
                        wScan: 0,
                        dwFlags: 0,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            });
            inputs.push(INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wVk: VK_RETURN,
                        wScan: 0,
                        dwFlags: KEYEVENTF_KEYUP,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            });
        }
        send_inputs(&inputs)?;
        Ok(text.chars().count())
    }

    fn key_name_to_vk(raw: &str) -> Option<u16> {
        let k = raw.trim().to_ascii_lowercase();
        match k.as_str() {
            "ctrl" | "control" => Some(VK_CONTROL),
            "alt" | "menu" => Some(VK_MENU),
            "shift" => Some(VK_SHIFT),
            "win" | "meta" | "super" => Some(VK_LWIN),
            "enter" | "return" => Some(VK_RETURN),
            "esc" | "escape" => Some(VK_ESCAPE),
            "tab" => Some(VK_TAB),
            "space" => Some(VK_SPACE),
            "backspace" => Some(VK_BACK),
            "delete" | "del" => Some(VK_DELETE),
            "home" => Some(VK_HOME),
            "end" => Some(VK_END),
            "pageup" => Some(VK_PRIOR),
            "pagedown" => Some(VK_NEXT),
            "up" => Some(VK_UP),
            "down" => Some(VK_DOWN),
            "left" => Some(VK_LEFT),
            "right" => Some(VK_RIGHT),
            s if s.len() == 1 => {
                let ch = s.as_bytes()[0].to_ascii_uppercase();
                if ch.is_ascii_alphanumeric() {
                    Some(ch as u16)
                } else {
                    None
                }
            }
            _ => None,
        }
    }

    pub fn press_hotkey(keys: &[String]) -> Result<(), String> {
        check_corner_failsafe()?;
        let vks: Vec<u16> = keys.iter().filter_map(|k| key_name_to_vk(k)).collect();
        if vks.is_empty() {
            return Err("未识别到有效的快捷键名称".to_owned());
        }
        let mut inputs = Vec::with_capacity(vks.len() * 2);
        for &vk in &vks {
            inputs.push(INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wVk: vk,
                        wScan: 0,
                        dwFlags: 0,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            });
        }
        for &vk in vks.iter().rev() {
            inputs.push(INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wVk: vk,
                        wScan: 0,
                        dwFlags: KEYEVENTF_KEYUP,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            });
        }
        send_inputs(&inputs)
    }

    pub fn drag_norm(from_x: f64, from_y: f64, to_x: f64, to_y: f64) -> Result<(), String> {
        check_corner_failsafe()?;
        let abs_flags = MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
        let sx = norm1000_to_abs_u16(from_x);
        let sy = norm1000_to_abs_u16(from_y);
        send_inputs(&[mouse_input(sx, sy, MOUSEEVENTF_MOVE | abs_flags, 0)])?;
        std::thread::sleep(std::time::Duration::from_millis(60));
        send_inputs(&[mouse_input(sx, sy, MOUSEEVENTF_LEFTDOWN | abs_flags, 0)])?;
        std::thread::sleep(std::time::Duration::from_millis(60));

        let steps = 12;
        for step in 1..=steps {
            if let Err(err) = check_corner_failsafe() {
                let _ = send_inputs(&[mouse_input(sx, sy, MOUSEEVENTF_LEFTUP | abs_flags, 0)]);
                return Err(err);
            }
            let t = (step as f64) / (steps as f64);
            let cx = norm1000_to_abs_u16(from_x + (to_x - from_x) * t);
            let cy = norm1000_to_abs_u16(from_y + (to_y - from_y) * t);
            send_inputs(&[mouse_input(cx, cy, MOUSEEVENTF_MOVE | abs_flags, 0)])?;
            std::thread::sleep(std::time::Duration::from_millis(22));
        }

        let ex = norm1000_to_abs_u16(to_x);
        let ey = norm1000_to_abs_u16(to_y);
        send_inputs(&[mouse_input(ex, ey, MOUSEEVENTF_LEFTUP | abs_flags, 0)])
    }

    /// 写入 Windows 剪贴板（CF_UNICODETEXT）并发送 Ctrl+V 粘贴：微信/剪映输入长中文与路径零丢字。
    pub fn paste_unicode(text: &str, press_enter: bool) -> Result<usize, String> {
        check_corner_failsafe()?;
        const CF_UNICODETEXT: u32 = 13;
        let mut wide: Vec<u16> = text.encode_utf16().collect();
        wide.push(0);
        let byte_len = wide.len() * size_of::<u16>();

        unsafe {
            if OpenClipboard(std::ptr::null_mut()) == 0 {
                return Err("无法打开 Windows 剪贴板（可能正被其他软件占用）".to_owned());
            }
            EmptyClipboard();
            let hmem = GlobalAlloc(GMEM_MOVEABLE, byte_len);
            if hmem.is_null() {
                CloseClipboard();
                return Err("剪贴板内存分配失败".to_owned());
            }
            let ptr = GlobalLock(hmem) as *mut u16;
            if ptr.is_null() {
                CloseClipboard();
                return Err("剪贴板内存锁定失败".to_owned());
            }
            std::ptr::copy_nonoverlapping(wide.as_ptr(), ptr, wide.len());
            GlobalUnlock(hmem);
            let res = SetClipboardData(CF_UNICODETEXT, hmem as HANDLE);
            CloseClipboard();
            if res.is_null() {
                return Err("写入 Windows 剪贴板失败".to_owned());
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
        press_hotkey(&["ctrl".to_owned(), "v".to_owned()])?;
        if press_enter {
            std::thread::sleep(std::time::Duration::from_millis(80));
            press_hotkey(&["enter".to_owned()])?;
        }
        Ok(text.chars().count())
    }
}

#[tauri::command]
pub async fn desktop_list_windows() -> Result<Vec<DesktopWindowInfo>, String> {
    #[cfg(target_os = "windows")]
    {
        tauri::async_runtime::spawn_blocking(win_impl::list_windows)
            .await
            .map_err(|e| format!("枚举桌面窗口失败：{e}"))
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("桌面 Computer-Use 目前仅支持 Windows 系统".to_owned())
    }
}

#[tauri::command]
pub async fn desktop_screenshot(
    max_width: Option<u32>,
    quality: Option<u8>,
    show_grid: Option<bool>,
    scope: Option<String>,
    include_uia: Option<bool>,
) -> Result<DesktopScreenshotResult, String> {
    #[cfg(target_os = "windows")]
    {
        let mw = max_width.unwrap_or(1600).clamp(640, 2200);
        let q = quality.unwrap_or(76).clamp(35, 92);
        let grid = show_grid.unwrap_or(true);
        let sc = scope.unwrap_or_else(|| "auto".to_owned());
        let uia = include_uia.unwrap_or(true);
        tauri::async_runtime::spawn_blocking(move || {
            win_impl::capture_screenshot(mw, q, grid, &sc, uia)
        })
        .await
        .map_err(|e| format!("桌面截屏线程失败：{e}"))?
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (max_width, quality, show_grid, scope, include_uia);
        Err("桌面 Computer-Use 目前仅支持 Windows 系统".to_owned())
    }
}

#[tauri::command]
pub async fn desktop_focus_window(title_query: String) -> Result<String, String> {
    #[cfg(target_os = "windows")]
    {
        tauri::async_runtime::spawn_blocking(move || win_impl::focus_window(&title_query))
            .await
            .map_err(|e| format!("切换窗口失败：{e}"))?
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = title_query;
        Err("桌面 Computer-Use 目前仅支持 Windows 系统".to_owned())
    }
}

#[tauri::command]
pub async fn desktop_click(
    x_norm: f64,
    y_norm: f64,
    button: Option<String>,
    double_click: Option<bool>,
) -> Result<serde_json::Value, String> {
    #[cfg(target_os = "windows")]
    {
        let btn = button.unwrap_or_else(|| "left".to_owned());
        let dbl = double_click.unwrap_or(false);
        tauri::async_runtime::spawn_blocking(move || {
            win_impl::click_norm(x_norm, y_norm, &btn, dbl)
        })
        .await
        .map_err(|e| format!("桌面点击线程失败：{e}"))??;
        Ok(serde_json::json!({ "ok": true, "xNorm": x_norm, "yNorm": y_norm }))
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (x_norm, y_norm, button, double_click);
        Err("桌面 Computer-Use 目前仅支持 Windows 系统".to_owned())
    }
}

#[tauri::command]
pub async fn desktop_type(
    text: String,
    press_enter: Option<bool>,
) -> Result<serde_json::Value, String> {
    #[cfg(target_os = "windows")]
    {
        let enter = press_enter.unwrap_or(false);
        let chars =
            tauri::async_runtime::spawn_blocking(move || win_impl::type_unicode(&text, enter))
                .await
                .map_err(|e| format!("桌面输入线程失败：{e}"))??;
        Ok(serde_json::json!({ "ok": true, "chars": chars }))
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (text, press_enter);
        Err("桌面 Computer-Use 目前仅支持 Windows 系统".to_owned())
    }
}

#[tauri::command]
pub async fn desktop_hotkey(keys: Vec<String>) -> Result<serde_json::Value, String> {
    #[cfg(target_os = "windows")]
    {
        tauri::async_runtime::spawn_blocking(move || win_impl::press_hotkey(&keys))
            .await
            .map_err(|e| format!("桌面快捷键线程失败：{e}"))??;
        Ok(serde_json::json!({ "ok": true }))
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = keys;
        Err("桌面 Computer-Use 目前仅支持 Windows 系统".to_owned())
    }
}

#[tauri::command]
pub async fn desktop_scroll(
    x_norm: f64,
    y_norm: f64,
    delta_y: i32,
) -> Result<serde_json::Value, String> {
    #[cfg(target_os = "windows")]
    {
        tauri::async_runtime::spawn_blocking(move || {
            win_impl::scroll_norm(x_norm, y_norm, delta_y)
        })
        .await
        .map_err(|e| format!("桌面滚动线程失败：{e}"))??;
        Ok(serde_json::json!({ "ok": true }))
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (x_norm, y_norm, delta_y);
        Err("桌面 Computer-Use 目前仅支持 Windows 系统".to_owned())
    }
}

#[tauri::command]
pub async fn desktop_drag(
    from_x: f64,
    from_y: f64,
    to_x: f64,
    to_y: f64,
) -> Result<serde_json::Value, String> {
    #[cfg(target_os = "windows")]
    {
        tauri::async_runtime::spawn_blocking(move || {
            win_impl::drag_norm(from_x, from_y, to_x, to_y)
        })
        .await
        .map_err(|e| format!("桌面拖拽线程失败：{e}"))??;
        Ok(serde_json::json!({ "ok": true }))
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (from_x, from_y, to_x, to_y);
        Err("桌面 Computer-Use 目前仅支持 Windows 系统".to_owned())
    }
}

#[tauri::command]
pub async fn desktop_paste(
    text: String,
    press_enter: Option<bool>,
) -> Result<serde_json::Value, String> {
    #[cfg(target_os = "windows")]
    {
        let enter = press_enter.unwrap_or(false);
        let chars =
            tauri::async_runtime::spawn_blocking(move || win_impl::paste_unicode(&text, enter))
                .await
                .map_err(|e| format!("剪贴板粘贴线程失败：{e}"))??;
        Ok(serde_json::json!({ "ok": true, "chars": chars }))
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (text, press_enter);
        Err("桌面 Computer-Use 目前仅支持 Windows 系统".to_owned())
    }
}

#[tauri::command]
pub async fn desktop_move_window(
    title_query: Option<String>,
    x_norm: f64,
    y_norm: f64,
    width_norm: Option<f64>,
    height_norm: Option<f64>,
) -> Result<String, String> {
    #[cfg(target_os = "windows")]
    {
        tauri::async_runtime::spawn_blocking(move || {
            win_impl::move_window_norm(
                title_query.as_deref(),
                x_norm,
                y_norm,
                width_norm,
                height_norm,
            )
        })
        .await
        .map_err(|e| format!("移动窗口线程失败：{e}"))?
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (title_query, x_norm, y_norm, width_norm, height_norm);
        Err("桌面 Computer-Use 目前仅支持 Windows 系统".to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn norm1000_maps_accurately_and_clamps() {
        assert_eq!(norm1000_to_abs_u16(0.0), 0);
        assert_eq!(norm1000_to_abs_u16(500.0), 32768);
        assert_eq!(norm1000_to_abs_u16(1000.0), 65535);
        assert_eq!(norm1000_to_abs_u16(-20.0), 0);
        assert_eq!(norm1000_to_abs_u16(1500.0), 65535);
    }

    #[test]
    fn capture_norm_projects_to_dual_monitor_virtual_desktop() {
        // 模拟双屏：左屏 -1920..0，主屏 0..1920（总宽 3840，高 1080）
        let virtual_rect = DesktopRect {
            left: -1920,
            top: 0,
            width: 3840,
            height: 1080,
        };
        // 微信窗口在左屏正中：left=-1440, top=100, width=960, height=880
        let capture_rect = DesktopRect {
            left: -1440,
            top: 100,
            width: 960,
            height: 880,
        };
        let (gx, gy) = capture_norm_to_virtual_norm(500.0, 500.0, &capture_rect, &virtual_rect);
        // 中心点 px = -960 -> (-960 - (-1920)) / 3840 * 1000 = 250.0
        assert!((gx - 250.0).abs() < 0.01);
        // 中心点 py = 540 -> 540 / 1080 * 1000 = 500.0
        assert!((gy - 500.0).abs() < 0.01);
    }

    #[test]
    fn draw_uia_som_boxes_paints_red_border() {
        let mut img = image::RgbImage::from_pixel(400, 300, image::Rgb([255, 255, 255]));
        let elements = vec![DesktopUiaElement {
            ref_id: "u1".to_owned(),
            name: "发送".to_owned(),
            control_type: "Button".to_owned(),
            x_norm: 500,
            y_norm: 500,
            width_norm: 100,
            height_norm: 100,
            global_x_norm: 500.0,
            global_y_norm: 500.0,
        }];
        draw_uia_som_boxes(&mut img, &elements);
        // x0 = 200 - 20 = 180, y0 = 150 - 15 = 135
        let p = img.get_pixel(180, 135);
        assert_eq!(p[0], 232);
        assert_eq!(p[1], 48);
        assert_eq!(p[2], 36);
    }
}
