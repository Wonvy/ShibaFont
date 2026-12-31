use crate::models::EdgeDockStateEvent;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, WebviewWindow};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DockEdge {
    Left,
    Right,
    Top,
}

impl DockEdge {
    pub fn as_str(&self) -> &'static str {
        match self {
            DockEdge::Left => "left",
            DockEdge::Right => "right",
            DockEdge::Top => "top",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RectI {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl RectI {
    pub fn width(&self) -> i32 {
        (self.right - self.left).max(1)
    }

    pub fn height(&self) -> i32 {
        (self.bottom - self.top).max(1)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct FrameInsets {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowMetrics {
    pub outer: RectI,
    pub visible: RectI,
    pub insets: FrameInsets,
}

impl WindowMetrics {
    pub fn from_outer_and_visible(outer: RectI, visible: RectI) -> Self {
        let insets = FrameInsets {
            left: (visible.left - outer.left).max(0),
            top: (visible.top - outer.top).max(0),
            right: (outer.right - visible.right).max(0),
            bottom: (outer.bottom - visible.bottom).max(0),
        };
        Self {
            outer,
            visible,
            insets,
        }
    }
}

#[derive(Debug, Clone, Copy, Default)]
pub struct AdjacentMonitors {
    pub has_left: bool,
    pub has_right: bool,
    pub has_top: bool,
}

pub fn detect_snap_edge(
    vis: RectI,
    work: RectI,
    cursor: Option<(i32, i32)>,
    scale: f64,
    adj: AdjacentMonitors,
) -> Option<DockEdge> {
    let s = scale.max(1.0);
    let thresh = (20.0 * s).round() as i32;
    let cur_thresh = (12.0 * s).round() as i32;

    if let Some((cx, cy)) = cursor {
        let mut best_cursor: Option<(i32, DockEdge)> = None;
        let candidates = [
            (!adj.has_left, DockEdge::Left, (cx - work.left).abs(), cx <= work.left + cur_thresh),
            (!adj.has_right, DockEdge::Right, (work.right - cx).abs(), cx >= work.right - cur_thresh),
            (!adj.has_top, DockEdge::Top, (cy - work.top).abs(), cy <= work.top + cur_thresh),
        ];
        for (eligible, edge, dist, near) in candidates {
            if eligible && near && best_cursor.map(|(bd, _)| dist < bd).unwrap_or(true) {
                best_cursor = Some((dist, edge));
            }
        }
        if let Some((_, edge)) = best_cursor {
            return Some(edge);
        }
    }

    let mut best_win: Option<(i32, DockEdge)> = None;
    let win_candidates = [
        (!adj.has_left, DockEdge::Left, (vis.left - work.left).max(0), vis.left <= work.left + thresh),
        (!adj.has_right, DockEdge::Right, (work.right - vis.right).max(0), vis.right >= work.right - thresh),
        (!adj.has_top, DockEdge::Top, (vis.top - work.top).max(0), vis.top <= work.top + thresh),
    ];
    for (eligible, edge, dist, near) in win_candidates {
        if eligible && near && best_win.map(|(bd, _)| dist < bd).unwrap_or(true) {
            best_win = Some((dist, edge));
        }
    }
    best_win.map(|(_, edge)| edge)
}

pub fn compute_highlight_rect(edge: DockEdge, vis: RectI, work: RectI, scale: f64) -> RectI {
    let thickness = (6.0 * scale.max(1.0)).round().max(6.0) as i32;
    match edge {
        DockEdge::Left => {
            let max_y = (work.bottom - vis.height()).max(work.top);
            let top = vis.top.clamp(work.top, max_y);
            let bottom = (top + vis.height()).min(work.bottom);
            RectI {
                left: work.left,
                top,
                right: work.left + thickness,
                bottom,
            }
        }
        DockEdge::Right => {
            let max_y = (work.bottom - vis.height()).max(work.top);
            let top = vis.top.clamp(work.top, max_y);
            let bottom = (top + vis.height()).min(work.bottom);
            RectI {
                left: work.right - thickness,
                top,
                right: work.right,
                bottom,
            }
        }
        DockEdge::Top => {
            let max_x = (work.right - vis.width()).max(work.left);
            let left = vis.left.clamp(work.left, max_x);
            let right = (left + vis.width()).min(work.right);
            RectI {
                left,
                top: work.top,
                right,
                bottom: work.top + thickness,
            }
        }
    }
}

pub const HOVER_EXPAND_DELAY_MS: u64 = 320;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HoverExpandDecision {
    Idle,
    Waiting,
    ExpandNow,
}

pub fn evaluate_hover_expand(
    in_trigger_zone: bool,
    primary_button_down: bool,
    hover_enter_since: Option<Instant>,
    now: Instant,
    delay: Duration,
) -> (HoverExpandDecision, Option<Instant>) {
    if !in_trigger_zone || primary_button_down {
        return (HoverExpandDecision::Idle, None);
    }
    let start = hover_enter_since.unwrap_or(now);
    if now.saturating_duration_since(start) >= delay {
        (HoverExpandDecision::ExpandNow, None)
    } else {
        (HoverExpandDecision::Waiting, Some(start))
    }
}

pub fn compute_collapsed_indicator_rect(
    edge: DockEdge,
    expanded_vis: RectI,
    work: RectI,
    scale: f64,
    hovering: bool,
) -> RectI {
    let s = scale.max(1.0);
    let (thickness, target_len) = if hovering {
        (
            (3.0 * s).round().clamp(3.0, 4.0) as i32,
            (72.0 * s).round().clamp(64.0, 144.0) as i32,
        )
    } else {
        (
            (2.0 * s).round().clamp(2.0, 3.0) as i32,
            (48.0 * s).round().clamp(44.0, 96.0) as i32,
        )
    };

    match edge {
        DockEdge::Left | DockEdge::Right => {
            let span_top = expanded_vis.top.max(work.top);
            let span_bottom = expanded_vis.bottom.min(work.bottom);
            let span = (span_bottom - span_top).max(1);
            let max_len = (span / 2).max(24).min(span);
            let len = target_len.clamp(24.min(span), max_len);
            let center = span_top + span / 2;
            let top = (center - len / 2).clamp(span_top, (span_bottom - len).max(span_top));
            let bottom = (top + len).min(span_bottom);
            if edge == DockEdge::Left {
                RectI {
                    left: work.left,
                    top,
                    right: work.left + thickness,
                    bottom,
                }
            } else {
                RectI {
                    left: work.right - thickness,
                    top,
                    right: work.right,
                    bottom,
                }
            }
        }
        DockEdge::Top => {
            let span_left = expanded_vis.left.max(work.left);
            let span_right = expanded_vis.right.min(work.right);
            let span = (span_right - span_left).max(1);
            let max_len = (span / 2).max(24).min(span);
            let len = target_len.clamp(24.min(span), max_len);
            let center = span_left + span / 2;
            let left = (center - len / 2).clamp(span_left, (span_right - len).max(span_left));
            let right = (left + len).min(span_right);
            RectI {
                left,
                top: work.top,
                right,
                bottom: work.top + thickness,
            }
        }
    }
}

/// Returns `(expanded_outer_pos, collapsed_outer_pos, expanded_visible_rect)`
/// accounting for invisible platform window frame/shadow insets (`FrameInsets`) so
/// the visible client area sits flush on the screen edge when expanded and slides
/// completely off-screen (`peek = 0`) when collapsed so it never covers underlying apps.
pub fn compute_dock_positions(
    edge: DockEdge,
    vis: RectI,
    insets: FrameInsets,
    work: RectI,
    _scale: f64,
) -> ((i32, i32), (i32, i32), RectI) {
    let vw = vis.width();
    let vh = vis.height();
    let peek = 0i32;

    let (exp_vis, col_vx, col_vy) = match edge {
        DockEdge::Left => {
            let max_y = (work.bottom - vh).max(work.top);
            let vy = vis.top.clamp(work.top, max_y);
            let exp_v = RectI {
                left: work.left,
                top: vy,
                right: work.left + vw,
                bottom: vy + vh,
            };
            (exp_v, work.left - vw + peek, vy)
        }
        DockEdge::Right => {
            let max_y = (work.bottom - vh).max(work.top);
            let vy = vis.top.clamp(work.top, max_y);
            let vx = work.right - vw;
            let exp_v = RectI {
                left: vx,
                top: vy,
                right: work.right,
                bottom: vy + vh,
            };
            (exp_v, work.right - peek, vy)
        }
        DockEdge::Top => {
            let max_x = (work.right - vw).max(work.left);
            let vx = vis.left.clamp(work.left, max_x);
            let exp_v = RectI {
                left: vx,
                top: work.top,
                right: vx + vw,
                bottom: work.top + vh,
            };
            (exp_v, vx, work.top - vh + peek)
        }
    };

    let exp_outer = (exp_vis.left - insets.left, exp_vis.top - insets.top);
    let col_outer = (col_vx - insets.left, col_vy - insets.top);
    (exp_outer, col_outer, exp_vis)
}

pub fn is_cursor_in_trigger_zone(
    edge: DockEdge,
    expanded_vis: RectI,
    work: RectI,
    cursor: (i32, i32),
    scale: f64,
) -> bool {
    let (cx, cy) = cursor;
    let s = scale.max(1.0);
    let peek_hit = (3.0 * s).round().clamp(2.0, 5.0) as i32;
    let outer_slop = (2.0 * s).round().clamp(2.0, 4.0) as i32;
    let pad = 0i32;

    match edge {
        DockEdge::Left => {
            cx >= work.left - outer_slop
                && cx <= work.left + peek_hit
                && cy >= expanded_vis.top - pad
                && cy <= expanded_vis.bottom + pad
        }
        DockEdge::Right => {
            cx >= work.right - peek_hit
                && cx <= work.right + outer_slop
                && cy >= expanded_vis.top - pad
                && cy <= expanded_vis.bottom + pad
        }
        DockEdge::Top => {
            cy >= work.top - outer_slop
                && cy <= work.top + peek_hit
                && cx >= expanded_vis.left - pad
                && cx <= expanded_vis.right + pad
        }
    }
}

pub fn is_cursor_inside_expanded(expanded_vis: RectI, cursor: (i32, i32), margin: i32) -> bool {
    let (cx, cy) = cursor;
    cx >= expanded_vis.left - margin
        && cx <= expanded_vis.right + margin
        && cy >= expanded_vis.top - margin
        && cy <= expanded_vis.bottom + margin
}

#[cfg(target_os = "windows")]
mod platform {
    use super::{AdjacentMonitors, RectI, WindowMetrics};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Mutex, OnceLock};
    use tauri::WebviewWindow;
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
    use windows_sys::Win32::Graphics::Gdi::{
        BeginPaint, ClientToScreen, CreateSolidBrush, DeleteObject, EndPaint, FillRect,
        GetMonitorInfoW, InvalidateRect, MonitorFromPoint, MonitorFromWindow, MONITORINFO,
        MONITOR_DEFAULTTONEAREST, MONITOR_DEFAULTTONULL, PAINTSTRUCT,
    };
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::System::Threading::GetCurrentProcessId;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DispatchMessageW, GetClientRect, GetCursorPos,
        GetForegroundWindow, GetMessageW, GetSystemMetrics, GetWindowRect,
        GetWindowThreadProcessId, PostMessageW, RegisterClassW, SetLayeredWindowAttributes,
        SetWindowPos, ShowWindow, TranslateMessage, CS_HREDRAW, CS_VREDRAW, HWND_TOPMOST,
        LWA_ALPHA, MSG, SM_SWAPBUTTON, SWP_NOACTIVATE, SWP_NOSIZE, SWP_SHOWWINDOW, SW_HIDE,
        SW_SHOWNOACTIVATE, WM_APP, WM_ERASEBKGND, WM_PAINT, WNDCLASSW, WS_EX_LAYERED,
        WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
    };

    const WM_UPDATE_HIGHLIGHT: u32 = WM_APP + 1;
    const ACCENT_BGR: u32 = 0x00F27B6E; // #6E7BF2 Indigo primary accent

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    struct OverlayVisual {
        rect: RectI,
        alpha: u8,
        color_bgr: u32,
    }

    static OVERLAY_HWND: AtomicUsize = AtomicUsize::new(0);
    static OVERLAY_VISUAL: OnceLock<Mutex<Option<OverlayVisual>>> = OnceLock::new();
    static OVERLAY_STARTED: OnceLock<()> = OnceLock::new();

    fn visual_store() -> &'static Mutex<Option<OverlayVisual>> {
        OVERLAY_VISUAL.get_or_init(|| Mutex::new(None))
    }

    unsafe extern "system" fn overlay_wndproc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            WM_UPDATE_HIGHLIGHT => {
                let visual = visual_store().lock().ok().and_then(|g| *g);
                if let Some(v) = visual {
                    SetLayeredWindowAttributes(hwnd, 0, v.alpha, LWA_ALPHA);
                    SetWindowPos(
                        hwnd,
                        HWND_TOPMOST,
                        v.rect.left,
                        v.rect.top,
                        v.rect.width(),
                        v.rect.height(),
                        SWP_NOACTIVATE | SWP_SHOWWINDOW,
                    );
                    InvalidateRect(hwnd, std::ptr::null(), 1);
                } else {
                    ShowWindow(hwnd, SW_HIDE);
                }
                0
            }
            WM_ERASEBKGND => 1,
            WM_PAINT => {
                let mut ps: PAINTSTRUCT = std::mem::zeroed();
                let hdc = BeginPaint(hwnd, &mut ps);
                let color = visual_store()
                    .lock()
                    .ok()
                    .and_then(|g| g.map(|v| v.color_bgr))
                    .unwrap_or(ACCENT_BGR);
                let brush = CreateSolidBrush(color);
                FillRect(hdc, &ps.rcPaint, brush);
                DeleteObject(brush as _);
                EndPaint(hwnd, &ps);
                0
            }
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }

    fn ensure_overlay_thread() {
        OVERLAY_STARTED.get_or_init(|| {
            std::thread::Builder::new()
                .name("shibafont-edge-overlay".to_string())
                .spawn(|| unsafe {
                    let h_inst = GetModuleHandleW(std::ptr::null());
                    let mut class_name: Vec<u16> =
                        "ShibaFontEdgeHighlightClass".encode_utf16().collect();
                    class_name.push(0);

                    let mut wc: WNDCLASSW = std::mem::zeroed();
                    wc.style = CS_HREDRAW | CS_VREDRAW;
                    wc.lpfnWndProc = Some(overlay_wndproc);
                    wc.hInstance = h_inst;
                    wc.lpszClassName = class_name.as_ptr();
                    RegisterClassW(&wc);

                    let mut title: Vec<u16> = "ShibaFontEdgeLine".encode_utf16().collect();
                    title.push(0);

                    let hwnd = CreateWindowExW(
                        WS_EX_TOPMOST
                            | WS_EX_TOOLWINDOW
                            | WS_EX_TRANSPARENT
                            | WS_EX_NOACTIVATE
                            | WS_EX_LAYERED,
                        class_name.as_ptr(),
                        title.as_ptr(),
                        WS_POPUP,
                        0,
                        0,
                        8,
                        8,
                        std::ptr::null_mut(),
                        std::ptr::null_mut(),
                        h_inst,
                        std::ptr::null(),
                    );
                    if hwnd.is_null() {
                        return;
                    }
                    SetLayeredWindowAttributes(hwnd, 0, 236, LWA_ALPHA);
                    OVERLAY_HWND.store(hwnd as usize, Ordering::SeqCst);

                    if visual_store().lock().ok().and_then(|g| *g).is_some() {
                        PostMessageW(hwnd, WM_UPDATE_HIGHLIGHT, 0, 0);
                    }

                    let mut msg: MSG = std::mem::zeroed();
                    while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
                        TranslateMessage(&msg);
                        DispatchMessageW(&msg);
                    }
                })
                .ok();
        });
    }

    fn show_visual(visual: OverlayVisual) {
        ensure_overlay_thread();
        if let Ok(mut g) = visual_store().lock() {
            if *g == Some(visual) {
                return;
            }
            *g = Some(visual);
        }
        let raw = OVERLAY_HWND.load(Ordering::SeqCst);
        if raw != 0 {
            unsafe {
                PostMessageW(raw as HWND, WM_UPDATE_HIGHLIGHT, 0, 0);
            }
        }
    }

    pub fn show_highlight(rect: RectI) {
        show_visual(OverlayVisual {
            rect,
            alpha: 236,
            color_bgr: ACCENT_BGR,
        });
    }

    pub fn show_collapsed_indicator(rect: RectI, hovering: bool) {
        show_visual(OverlayVisual {
            rect,
            alpha: if hovering { 225 } else { 115 },
            color_bgr: ACCENT_BGR,
        });
    }

    pub fn hide_highlight() {
        let changed = if let Ok(mut g) = visual_store().lock() {
            let was_some = g.is_some();
            *g = None;
            was_some
        } else {
            false
        };
        if changed {
            let raw = OVERLAY_HWND.load(Ordering::SeqCst);
            if raw != 0 {
                unsafe {
                    PostMessageW(raw as HWND, WM_UPDATE_HIGHLIGHT, 0, 0);
                }
            }
        }
    }

    pub fn hide_collapsed_window(win: &WebviewWindow) {
        if let Ok(tauri_hwnd) = win.hwnd() {
            let hwnd = (tauri_hwnd.0 as usize) as HWND;
            unsafe {
                ShowWindow(hwnd, SW_HIDE);
            }
            return;
        }
        let _ = win.hide();
    }

    pub fn show_window_at_no_activate(win: &WebviewWindow, pos: (i32, i32)) {
        if let Ok(tauri_hwnd) = win.hwnd() {
            let hwnd = (tauri_hwnd.0 as usize) as HWND;
            unsafe {
                SetWindowPos(
                    hwnd,
                    HWND_TOPMOST,
                    pos.0,
                    pos.1,
                    0,
                    0,
                    SWP_NOSIZE | SWP_NOACTIVATE,
                );
                ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            }
            return;
        }
        let _ = win.set_position(tauri::PhysicalPosition::new(pos.0, pos.1));
        let _ = win.show();
    }

    pub fn is_primary_button_down() -> bool {
        unsafe {
            let swapped = GetSystemMetrics(SM_SWAPBUTTON) != 0;
            let vk = if swapped { VK_RBUTTON } else { VK_LBUTTON };
            GetAsyncKeyState(vk as i32) < 0
        }
    }

    pub fn get_cursor_pos() -> Option<(i32, i32)> {
        let mut pt = POINT { x: 0, y: 0 };
        let ok = unsafe { GetCursorPos(&mut pt) };
        if ok != 0 {
            Some((pt.x, pt.y))
        } else {
            None
        }
    }

    pub fn is_own_auxiliary_window_foreground(win: &WebviewWindow) -> bool {
        let Ok(main_tauri_hwnd) = win.hwnd() else {
            return false;
        };
        let main_hwnd = (main_tauri_hwnd.0 as usize) as HWND;
        unsafe {
            let fg = GetForegroundWindow();
            if fg.is_null() || fg == main_hwnd {
                return false;
            }
            let mut fg_pid: u32 = 0;
            GetWindowThreadProcessId(fg, &mut fg_pid);
            fg_pid != 0 && fg_pid == GetCurrentProcessId()
        }
    }

    pub fn read_window_metrics(win: &WebviewWindow) -> Option<WindowMetrics> {
        if let Ok(tauri_hwnd) = win.hwnd() {
            let hwnd = (tauri_hwnd.0 as usize) as HWND;
            unsafe {
                let mut wr: RECT = std::mem::zeroed();
                let mut cr: RECT = std::mem::zeroed();
                let mut tl = POINT { x: 0, y: 0 };
                let mut br = POINT { x: 0, y: 0 };
                if GetWindowRect(hwnd, &mut wr) != 0 && GetClientRect(hwnd, &mut cr) != 0 {
                    tl.x = cr.left;
                    tl.y = cr.top;
                    br.x = cr.right;
                    br.y = cr.bottom;
                    if ClientToScreen(hwnd, &mut tl) != 0 && ClientToScreen(hwnd, &mut br) != 0 {
                        let outer = RectI {
                            left: wr.left,
                            top: wr.top,
                            right: wr.right,
                            bottom: wr.bottom,
                        };
                        let visible = if br.x > tl.x && br.y > tl.y {
                            RectI {
                                left: tl.x,
                                top: tl.y,
                                right: br.x,
                                bottom: br.y,
                            }
                        } else {
                            outer
                        };
                        return Some(WindowMetrics::from_outer_and_visible(outer, visible));
                    }
                }
            }
        }
        let pos = win.outer_position().ok()?;
        let size = win.outer_size().ok()?;
        let rect = RectI {
            left: pos.x,
            top: pos.y,
            right: pos.x + size.width as i32,
            bottom: pos.y + size.height as i32,
        };
        Some(WindowMetrics::from_outer_and_visible(rect, rect))
    }

    fn monitor_info_to_result(
        hmon: windows_sys::Win32::Graphics::Gdi::HMONITOR,
        scale: f64,
    ) -> Option<(RectI, f64, AdjacentMonitors)> {
        if hmon.is_null() {
            return None;
        }
        let mut mi: MONITORINFO = unsafe { std::mem::zeroed() };
        mi.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if unsafe { GetMonitorInfoW(hmon, &mut mi) } == 0 {
            return None;
        }
        let rc: RECT = mi.rcWork;
        let mr: RECT = mi.rcMonitor;
        let work = RectI {
            left: rc.left,
            top: rc.top,
            right: rc.right,
            bottom: rc.bottom,
        };
        let mid_y = (mr.top + mr.bottom) / 2;
        let mid_x = (mr.left + mr.right) / 2;
        let left_mon = unsafe {
            MonitorFromPoint(
                POINT {
                    x: mr.left - 8,
                    y: mid_y,
                },
                MONITOR_DEFAULTTONULL,
            )
        };
        let right_mon = unsafe {
            MonitorFromPoint(
                POINT {
                    x: mr.right + 8,
                    y: mid_y,
                },
                MONITOR_DEFAULTTONULL,
            )
        };
        let top_mon = unsafe {
            MonitorFromPoint(
                POINT {
                    x: mid_x,
                    y: mr.top - 8,
                },
                MONITOR_DEFAULTTONULL,
            )
        };
        let adj = AdjacentMonitors {
            has_left: !left_mon.is_null() && left_mon != hmon,
            has_right: !right_mon.is_null() && right_mon != hmon,
            has_top: !top_mon.is_null() && top_mon != hmon,
        };
        Some((work, scale, adj))
    }

    pub fn get_work_area_and_adjacent(
        win: &WebviewWindow,
    ) -> Option<(RectI, f64, AdjacentMonitors)> {
        let tauri_hwnd = win.hwnd().ok()?;
        let hwnd = (tauri_hwnd.0 as usize) as HWND;
        let hmon = unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) };
        let scale = win.scale_factor().unwrap_or(1.0);
        monitor_info_to_result(hmon, scale)
    }

    pub fn get_work_area_for_point(
        x: i32,
        y: i32,
        scale: f64,
    ) -> Option<(RectI, f64, AdjacentMonitors)> {
        let hmon = unsafe { MonitorFromPoint(POINT { x, y }, MONITOR_DEFAULTTONEAREST) };
        monitor_info_to_result(hmon, scale)
    }
}

#[cfg(not(target_os = "windows"))]
mod platform {
    use super::{AdjacentMonitors, RectI, WindowMetrics};
    use tauri::WebviewWindow;

    pub fn show_highlight(_rect: RectI) {}
    pub fn show_collapsed_indicator(_rect: RectI, _hovering: bool) {}
    pub fn hide_highlight() {}
    pub fn hide_collapsed_window(win: &WebviewWindow) {
        let _ = win.hide();
    }
    pub fn show_window_at_no_activate(win: &WebviewWindow, pos: (i32, i32)) {
        let _ = win.set_position(tauri::PhysicalPosition::new(pos.0, pos.1));
        let _ = win.show();
    }
    pub fn is_primary_button_down() -> bool {
        false
    }
    pub fn get_cursor_pos() -> Option<(i32, i32)> {
        None
    }
    pub fn is_own_auxiliary_window_foreground(_win: &WebviewWindow) -> bool {
        false
    }

    pub fn read_window_metrics(win: &WebviewWindow) -> Option<WindowMetrics> {
        let pos = win.outer_position().ok()?;
        let size = win.outer_size().ok()?;
        let rect = RectI {
            left: pos.x,
            top: pos.y,
            right: pos.x + size.width as i32,
            bottom: pos.y + size.height as i32,
        };
        Some(WindowMetrics::from_outer_and_visible(rect, rect))
    }

    pub fn get_work_area_and_adjacent(
        win: &WebviewWindow,
    ) -> Option<(RectI, f64, AdjacentMonitors)> {
        let mon = win.current_monitor().ok().flatten()?;
        let pos = mon.position();
        let size = mon.size();
        let work = RectI {
            left: pos.x,
            top: pos.y,
            right: pos.x + size.width as i32,
            bottom: pos.y + size.height as i32,
        };
        let scale = win.scale_factor().unwrap_or(mon.scale_factor());
        Some((work, scale, AdjacentMonitors::default()))
    }

    pub fn get_work_area_for_point(
        _x: i32,
        _y: i32,
        _scale: f64,
    ) -> Option<(RectI, f64, AdjacentMonitors)> {
        None
    }
}

#[derive(Debug)]
struct EdgeDockInner {
    enabled: bool,
    mini_mode: bool,
    dragging: bool,
    programmatic_moving: bool,
    last_move_at: Option<Instant>,
    last_move_size: Option<(i32, i32)>,
    resizing_until: Option<Instant>,
    release_pending_since: Option<Instant>,
    preview_edge: Option<DockEdge>,
    docked_edge: Option<DockEdge>,
    collapsed: bool,
    dock_anchor: i32,
    dock_monitor_point: Option<(i32, i32)>,
    work_area: Option<RectI>,
    scale: f64,
    outside_since: Option<Instant>,
    hover_enter_since: Option<Instant>,
    ignore_moves_until: Option<Instant>,
    grace_until: Option<Instant>,
    last_emitted: Option<EdgeDockStateEvent>,
}

impl Default for EdgeDockInner {
    fn default() -> Self {
        Self {
            enabled: true,
            mini_mode: false,
            dragging: false,
            programmatic_moving: false,
            last_move_at: None,
            last_move_size: None,
            resizing_until: None,
            release_pending_since: None,
            preview_edge: None,
            docked_edge: None,
            collapsed: false,
            dock_anchor: 0,
            dock_monitor_point: None,
            work_area: None,
            scale: 1.0,
            outside_since: None,
            hover_enter_since: None,
            ignore_moves_until: None,
            grace_until: None,
            last_emitted: None,
        }
    }
}

pub struct EdgeDockManager {
    inner: Mutex<EdgeDockInner>,
}

impl EdgeDockManager {
    pub fn new(enabled: bool) -> Self {
        Self {
            inner: Mutex::new(EdgeDockInner {
                enabled,
                ..Default::default()
            }),
        }
    }

    pub fn current_state(&self) -> EdgeDockStateEvent {
        let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        EdgeDockStateEvent {
            enabled: g.enabled,
            preview_edge: g.preview_edge.map(|e| e.as_str().to_string()),
            docked_edge: g.docked_edge.map(|e| e.as_str().to_string()),
            collapsed: g.collapsed,
        }
    }

    fn emit_if_changed(&self, app: &AppHandle) {
        let ev = {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let next = EdgeDockStateEvent {
                enabled: g.enabled,
                preview_edge: g.preview_edge.map(|e| e.as_str().to_string()),
                docked_edge: g.docked_edge.map(|e| e.as_str().to_string()),
                collapsed: g.collapsed,
            };
            if g.last_emitted.as_ref() == Some(&next) {
                None
            } else {
                g.last_emitted = Some(next.clone());
                Some(next)
            }
        };
        if let Some(payload) = ev {
            let _ = app.emit("edge-dock-state", &payload);
        }
    }

    fn resolve_live_dock_geometry(
        edge: DockEdge,
        anchor: i32,
        monitor_pt: Option<(i32, i32)>,
        saved_work: Option<RectI>,
        saved_scale: f64,
        win: &WebviewWindow,
    ) -> Option<(WindowMetrics, RectI, f64, (i32, i32), (i32, i32), RectI)> {
        let metrics = platform::read_window_metrics(win)?;
        let (work, scale) = monitor_pt
            .and_then(|(x, y)| platform::get_work_area_for_point(x, y, saved_scale))
            .map(|(w, s, _)| (w, s))
            .or_else(|| saved_work.map(|w| (w, saved_scale)))
            .or_else(|| platform::get_work_area_and_adjacent(win).map(|(w, s, _)| (w, s)))?;

        let mut anchored_vis = metrics.visible;
        let vw = anchored_vis.width();
        let vh = anchored_vis.height();
        match edge {
            DockEdge::Left | DockEdge::Right => {
                anchored_vis.top = anchor;
                anchored_vis.bottom = anchor + vh;
            }
            DockEdge::Top => {
                anchored_vis.left = anchor;
                anchored_vis.right = anchor + vw;
            }
        }
        let (exp_outer, col_outer, exp_vis) =
            compute_dock_positions(edge, anchored_vis, metrics.insets, work, scale);
        Some((metrics, work, scale, exp_outer, col_outer, exp_vis))
    }

    /// Smoothly animates the window's outer position from `from` to `to`.
    /// When `reverse_on_hover` is `Some((expanded_vis, margin))` (used while collapsing),
    /// cursor re-entry into `expanded_vis` cleanly aborts and reverses back to `from`
    /// so the window is never left half-hidden.
    fn animate_window_to(
        &self,
        win: &WebviewWindow,
        from: (i32, i32),
        to: (i32, i32),
        abort_on_primary: bool,
        reverse_on_hover: Option<(RectI, i32)>,
    ) -> bool {
        if let Ok(mut g) = self.inner.lock() {
            g.programmatic_moving = true;
        }
        let steps = 8i32;
        let mut completed = true;
        let mut aborted_pos = from;
        let mut abort_by_hover = false;

        for step in 1..=steps {
            if abort_on_primary && platform::is_primary_button_down() {
                completed = false;
                break;
            }
            if let Some((exp_vis, margin)) = reverse_on_hover {
                if let Some(cursor) = platform::get_cursor_pos() {
                    if is_cursor_inside_expanded(exp_vis, cursor, margin) {
                        completed = false;
                        abort_by_hover = true;
                        break;
                    }
                }
            }
            let t = step as f64 / steps as f64;
            let eased = 1.0 - (1.0 - t).powi(3);
            let nx = (from.0 as f64 + (to.0 - from.0) as f64 * eased).round() as i32;
            let ny = (from.1 as f64 + (to.1 - from.1) as f64 * eased).round() as i32;
            let _ = win.set_position(PhysicalPosition::new(nx, ny));
            aborted_pos = (nx, ny);
            if step < steps {
                std::thread::sleep(Duration::from_millis(14));
            }
        }

        if !completed && aborted_pos != from {
            let rev_steps = 5i32;
            for step in 1..=rev_steps {
                let t = step as f64 / rev_steps as f64;
                let eased = 1.0 - (1.0 - t).powi(3);
                let nx = (aborted_pos.0 as f64 + (from.0 - aborted_pos.0) as f64 * eased).round()
                    as i32;
                let ny = (aborted_pos.1 as f64 + (from.1 - aborted_pos.1) as f64 * eased).round()
                    as i32;
                let _ = win.set_position(PhysicalPosition::new(nx, ny));
                if step < rev_steps {
                    std::thread::sleep(Duration::from_millis(12));
                }
            }
            let _ = win.set_position(PhysicalPosition::new(from.0, from.1));
        }
        let _ = abort_by_hover;

        if let Ok(mut g) = self.inner.lock() {
            g.programmatic_moving = false;
            g.ignore_moves_until = Some(Instant::now() + Duration::from_millis(220));
        }
        completed
    }

    pub fn on_window_resized(&self, app: &AppHandle, win: &WebviewWindow) {
        if win.is_minimized().unwrap_or(false) {
            self.undock_silent(app);
            return;
        }

        if win.is_maximized().unwrap_or(false) {
            let snap_in_progress = {
                let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                g.preview_edge.is_some() || g.release_pending_since.is_some()
            };
            if !snap_in_progress {
                let keep_top = self
                    .inner
                    .lock()
                    .ok()
                    .map(|g| g.mini_mode)
                    .unwrap_or(false);
                let _ = win.set_always_on_top(keep_top);
                self.undock_silent(app);
            }
            return;
        }

        let live_metrics = platform::read_window_metrics(win);
        let redock_info = {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if g.programmatic_moving {
                return;
            }
            let size_changed = match (live_metrics, g.last_move_size) {
                (Some(m), Some((lw, lh))) => {
                    (m.visible.width() - lw).abs() > 2 || (m.visible.height() - lh).abs() > 2
                }
                _ => false,
            };
            if let Some(m) = live_metrics {
                g.last_move_size = Some((m.visible.width(), m.visible.height()));
            }
            let snap_in_progress = g.preview_edge.is_some() || g.release_pending_since.is_some();
            if size_changed && !snap_in_progress {
                g.resizing_until = Some(Instant::now() + Duration::from_millis(260));
                if g.dragging {
                    g.preview_edge = None;
                    g.dragging = false;
                    platform::hide_highlight();
                }
            }
            if let (Some(edge), false) = (g.docked_edge, g.collapsed) {
                Some((
                    edge,
                    g.dock_anchor,
                    g.dock_monitor_point,
                    g.work_area,
                    g.scale,
                ))
            } else {
                None
            }
        };

        if let Some((edge, anchor, mon_pt, saved_work, saved_scale)) = redock_info {
            if let Some((_, work, scale, exp_outer, _col_outer, exp_vis)) =
                Self::resolve_live_dock_geometry(edge, anchor, mon_pt, saved_work, saved_scale, win)
            {
                if let Ok(mut g) = self.inner.lock() {
                    g.programmatic_moving = true;
                }
                let _ = win.set_position(PhysicalPosition::new(exp_outer.0, exp_outer.1));
                if let Ok(mut g) = self.inner.lock() {
                    g.programmatic_moving = false;
                    g.work_area = Some(work);
                    g.scale = scale;
                    g.dock_anchor = match edge {
                        DockEdge::Left | DockEdge::Right => exp_vis.top,
                        DockEdge::Top => exp_vis.left,
                    };
                    g.dock_monitor_point = Some((
                        (exp_vis.left + exp_vis.right) / 2,
                        (exp_vis.top + exp_vis.bottom) / 2,
                    ));
                    g.ignore_moves_until = Some(Instant::now() + Duration::from_millis(220));
                    g.grace_until = Some(Instant::now() + Duration::from_millis(700));
                    g.outside_since = None;
                }
            }
        }
        self.emit_if_changed(app);
    }

    pub fn on_window_moved(&self, app: &AppHandle, win: &WebviewWindow) {
        let now = Instant::now();
        {
            let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if !g.enabled || g.programmatic_moving {
                return;
            }
            if let Some(until) = g.ignore_moves_until {
                if now < until {
                    return;
                }
            }
            if let Some(until) = g.resizing_until {
                if now < until {
                    return;
                }
            }
        }

        if win.is_maximized().unwrap_or(false) || win.is_minimized().unwrap_or(false) {
            platform::hide_highlight();
            let changed = {
                let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                let had = g.docked_edge.is_some() || g.preview_edge.is_some();
                g.dragging = false;
                g.release_pending_since = None;
                g.preview_edge = None;
                g.docked_edge = None;
                g.collapsed = false;
                g.hover_enter_since = None;
                had
            };
            if changed {
                self.emit_if_changed(app);
            }
            return;
        }

        #[cfg(target_os = "windows")]
        let active_drag = platform::is_primary_button_down();
        #[cfg(not(target_os = "windows"))]
        let active_drag = true;

        if !active_drag {
            return;
        }

        let Some(metrics) = platform::read_window_metrics(win) else {
            return;
        };

        let vis_w = metrics.visible.width();
        let vis_h = metrics.visible.height();
        let is_border_resize = {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let changed = match g.last_move_size {
                Some((lw, lh)) => (vis_w - lw).abs() > 2 || (vis_h - lh).abs() > 2,
                None => false,
            };
            g.last_move_size = Some((vis_w, vis_h));
            if changed {
                g.resizing_until = Some(now + Duration::from_millis(260));
                g.preview_edge = None;
                g.dragging = false;
                g.release_pending_since = None;
                true
            } else {
                false
            }
        };
        if is_border_resize {
            platform::hide_highlight();
            self.emit_if_changed(app);
            return;
        }

        let Some((work, scale, adj)) = platform::get_work_area_and_adjacent(win) else {
            return;
        };
        let cursor = platform::get_cursor_pos();
        let snap_edge = detect_snap_edge(metrics.visible, work, cursor, scale, adj);

        if let Some(edge) = snap_edge {
            let hl = compute_highlight_rect(edge, metrics.visible, work, scale);
            platform::show_highlight(hl);
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            g.dragging = true;
            g.release_pending_since = None;
            g.last_move_at = Some(now);
            g.preview_edge = Some(edge);
            g.work_area = Some(work);
            g.scale = scale;
        } else {
            platform::hide_highlight();
            let restore_top = {
                let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                g.dragging = true;
                g.release_pending_since = None;
                g.last_move_at = Some(now);
                g.preview_edge = None;
                let mut should_undock = false;
                if let Some(docked) = g.docked_edge {
                    let s = scale.max(1.0);
                    let thresh = (20.0 * s).round() as i32;
                    let moved_away = match docked {
                        DockEdge::Left => (metrics.visible.left - work.left).abs() > thresh,
                        DockEdge::Right => (work.right - metrics.visible.right).abs() > thresh,
                        DockEdge::Top => (metrics.visible.top - work.top).abs() > thresh,
                    };
                    if moved_away {
                        g.docked_edge = None;
                        g.collapsed = false;
                        g.outside_since = None;
                        g.hover_enter_since = None;
                        g.dock_monitor_point = None;
                        should_undock = true;
                    }
                }
                if should_undock {
                    Some(g.mini_mode)
                } else {
                    None
                }
            };
            if let Some(keep_top) = restore_top {
                let _ = win.set_always_on_top(keep_top);
            }
        }
        self.emit_if_changed(app);
    }

    pub fn set_enabled(&self, app: &AppHandle, enabled: bool) {
        let need_undock = {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            g.enabled = enabled;
            !enabled && (g.docked_edge.is_some() || g.preview_edge.is_some())
        };
        if !enabled {
            platform::hide_highlight();
        }
        if need_undock {
            self.undock(app);
        } else {
            self.emit_if_changed(app);
        }
    }

    pub fn set_mini_mode(&self, mini: bool) {
        if let Ok(mut g) = self.inner.lock() {
            g.mini_mode = mini;
            g.grace_until = Some(Instant::now() + Duration::from_millis(800));
            g.outside_since = None;
        }
    }

    fn ensure_on_screen(&self, win: &WebviewWindow) {
        let Some(metrics) = platform::read_window_metrics(win) else {
            return;
        };
        let Some((work, scale, _)) = platform::get_work_area_and_adjacent(win) else {
            return;
        };
        let s = scale.max(1.0);
        let min_visible = (40.0 * s).round() as i32;
        let vis = metrics.visible;
        let off_screen = vis.bottom < work.top + min_visible
            || vis.top > work.bottom - min_visible
            || vis.right < work.left + min_visible
            || vis.left > work.right - min_visible;
        if !off_screen {
            return;
        }
        let vw = vis.width();
        let vh = vis.height();
        let max_x = (work.right - vw).max(work.left);
        let max_y = (work.bottom - vh).max(work.top);
        let target_vx = vis.left.clamp(work.left, max_x);
        let target_vy = (work.top + min_visible).min(max_y).max(work.top);
        let outer_x = target_vx - metrics.insets.left;
        let outer_y = target_vy - metrics.insets.top;
        if let Ok(mut g) = self.inner.lock() {
            g.programmatic_moving = true;
        }
        let _ = win.set_shadow(true);
        let _ = win.set_position(PhysicalPosition::new(outer_x, outer_y));
        if let Ok(mut g) = self.inner.lock() {
            g.programmatic_moving = false;
            g.ignore_moves_until = Some(Instant::now() + Duration::from_millis(220));
        }
    }

    fn reveal_collapsed_window(&self, win: &WebviewWindow, pos: (i32, i32)) {
        if let Ok(mut g) = self.inner.lock() {
            g.programmatic_moving = true;
        }
        platform::show_window_at_no_activate(win, pos);
        if let Ok(mut g) = self.inner.lock() {
            g.programmatic_moving = false;
            g.ignore_moves_until = Some(Instant::now() + Duration::from_millis(120));
        }
    }

    fn conceal_collapsed_window(&self, win: &WebviewWindow) {
        if let Ok(mut g) = self.inner.lock() {
            g.programmatic_moving = true;
        }
        platform::hide_collapsed_window(win);
        if let Ok(mut g) = self.inner.lock() {
            g.programmatic_moving = false;
            g.ignore_moves_until = Some(Instant::now() + Duration::from_millis(220));
        }
    }

    pub fn on_hidden_to_tray(&self, app: &AppHandle) {
        platform::hide_highlight();
        let changed = {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let had = g.collapsed || g.preview_edge.is_some() || g.dragging;
            g.collapsed = false;
            g.hover_enter_since = None;
            g.outside_since = None;
            g.preview_edge = None;
            g.dragging = false;
            g.release_pending_since = None;
            had
        };
        if changed {
            self.emit_if_changed(app);
        }
    }

    pub fn expand_if_collapsed(&self, app: &AppHandle) {
        let Some(win) = app.get_webview_window("main") else {
            return;
        };
        let target = {
            let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if g.docked_edge.is_some() && g.collapsed {
                Some((
                    g.docked_edge.unwrap(),
                    g.dock_anchor,
                    g.dock_monitor_point,
                    g.work_area,
                    g.scale,
                ))
            } else {
                None
            }
        };
        if let Some((edge, anchor, mon_pt, saved_work, saved_scale)) = target {
            if let Some((_metrics, work, scale, exp_outer, col_outer, exp_vis)) =
                Self::resolve_live_dock_geometry(edge, anchor, mon_pt, saved_work, saved_scale, &win)
            {
                platform::hide_highlight();
                let _ = win.set_shadow(true);
                let _ = win.set_always_on_top(true);
                self.reveal_collapsed_window(&win, col_outer);
                if self.animate_window_to(&win, col_outer, exp_outer, false, None) {
                    if let Ok(mut g) = self.inner.lock() {
                        g.collapsed = false;
                        g.outside_since = None;
                        g.hover_enter_since = None;
                        g.work_area = Some(work);
                        g.scale = scale;
                        g.dock_monitor_point = Some((
                            (exp_vis.left + exp_vis.right) / 2,
                            (exp_vis.top + exp_vis.bottom) / 2,
                        ));
                        g.grace_until = Some(Instant::now() + Duration::from_millis(800));
                    }
                    self.emit_if_changed(app);
                }
            }
        } else {
            let has_dock = self
                .inner
                .lock()
                .ok()
                .and_then(|g| g.docked_edge)
                .is_some();
            if !has_dock {
                self.ensure_on_screen(&win);
            }
        }
    }

    pub fn undock(&self, app: &AppHandle) {
        platform::hide_highlight();
        let Some(win) = app.get_webview_window("main") else {
            return;
        };
        let _ = win.set_shadow(true);
        let info = {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let edge = g.docked_edge.take();
            let was_collapsed = g.collapsed;
            let anchor = g.dock_anchor;
            let mon_pt = g.dock_monitor_point.take();
            let saved_work = g.work_area;
            let saved_scale = g.scale;
            g.collapsed = false;
            g.preview_edge = None;
            g.dragging = false;
            g.release_pending_since = None;
            g.outside_since = None;
            g.hover_enter_since = None;
            (edge, was_collapsed, anchor, mon_pt, saved_work, saved_scale, g.mini_mode)
        };
        let (edge_opt, was_collapsed, anchor, mon_pt, saved_work, saved_scale, keep_top) = info;
        if let Some(edge) = edge_opt {
            if let Some((_metrics, _work, scale, exp_outer, col_outer, _)) =
                Self::resolve_live_dock_geometry(edge, anchor, mon_pt, saved_work, saved_scale, &win)
            {
                let nudge = (28.0 * scale.max(1.0)).round() as i32;
                let dest = match edge {
                    DockEdge::Left => (exp_outer.0 + nudge, exp_outer.1),
                    DockEdge::Right => (exp_outer.0 - nudge, exp_outer.1),
                    DockEdge::Top => (exp_outer.0, exp_outer.1 + nudge),
                };
                if was_collapsed {
                    self.reveal_collapsed_window(&win, col_outer);
                    self.animate_window_to(&win, col_outer, dest, false, None);
                } else {
                    if let Ok(mut g) = self.inner.lock() {
                        g.programmatic_moving = true;
                    }
                    let _ = win.set_position(PhysicalPosition::new(dest.0, dest.1));
                    if let Ok(mut g) = self.inner.lock() {
                        g.programmatic_moving = false;
                        g.ignore_moves_until = Some(Instant::now() + Duration::from_millis(220));
                    }
                }
            }
            let _ = win.set_always_on_top(keep_top);
        }
        self.emit_if_changed(app);
    }

    pub fn undock_silent(&self, app: &AppHandle) {
        platform::hide_highlight();
        let changed = {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let had = g.docked_edge.is_some() || g.preview_edge.is_some() || g.collapsed;
            g.docked_edge = None;
            g.preview_edge = None;
            g.collapsed = false;
            g.dragging = false;
            g.release_pending_since = None;
            g.outside_since = None;
            g.hover_enter_since = None;
            g.dock_monitor_point = None;
            had
        };
        if changed {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.set_shadow(true);
            }
            self.emit_if_changed(app);
        }
    }

    pub fn start_watcher(self: &Arc<Self>, app: AppHandle) {
        let mgr = self.clone();
        std::thread::Builder::new()
            .name("shibafont-edge-watcher".to_string())
            .spawn(move || loop {
                std::thread::sleep(Duration::from_millis(45));
                mgr.tick(&app);
            })
            .ok();
    }

    fn tick(&self, app: &AppHandle) {
        let Some(win) = app.get_webview_window("main") else {
            return;
        };

        // 1. Handle drag release (with brief settle delay for Windows Aero Snap / WM_EXITSIZEMOVE)
        enum DragResolution {
            None,
            StillDragging,
            Finalize(Option<DockEdge>),
        }

        let resolution = {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if g.dragging {
                #[cfg(target_os = "windows")]
                let released = !platform::is_primary_button_down();
                #[cfg(not(target_os = "windows"))]
                let released = g
                    .last_move_at
                    .map(|t| t.elapsed() >= Duration::from_millis(260))
                    .unwrap_or(true);

                if !released {
                    g.release_pending_since = None;
                    DragResolution::StillDragging
                } else {
                    #[cfg(target_os = "windows")]
                    let settled = {
                        let started = *g.release_pending_since.get_or_insert_with(Instant::now);
                        started.elapsed() >= Duration::from_millis(65)
                    };
                    #[cfg(not(target_os = "windows"))]
                    let settled = true;

                    if settled {
                        g.dragging = false;
                        g.release_pending_since = None;
                        platform::hide_highlight();
                        DragResolution::Finalize(g.preview_edge.take())
                    } else {
                        DragResolution::StillDragging
                    }
                }
            } else {
                DragResolution::None
            }
        };

        match resolution {
            DragResolution::StillDragging => return,
            DragResolution::Finalize(Some(edge)) => {
                if win.is_minimized().unwrap_or(false) {
                    self.emit_if_changed(app);
                    return;
                }
                if win.is_maximized().unwrap_or(false) {
                    if let Ok(mut g) = self.inner.lock() {
                        g.programmatic_moving = true;
                    }
                    let _ = win.unmaximize();
                    std::thread::sleep(Duration::from_millis(55));
                    if let Ok(mut g) = self.inner.lock() {
                        g.programmatic_moving = false;
                        g.ignore_moves_until = Some(Instant::now() + Duration::from_millis(220));
                    }
                }
                if let (Some(metrics), Some((work, scale, _))) = (
                    platform::read_window_metrics(&win),
                    platform::get_work_area_and_adjacent(&win),
                ) {
                    let (exp_outer, _col_outer, exp_vis) = compute_dock_positions(
                        edge,
                        metrics.visible,
                        metrics.insets,
                        work,
                        scale,
                    );
                    let from = (metrics.outer.left, metrics.outer.top);
                    self.animate_window_to(&win, from, exp_outer, false, None);
                    let _ = win.set_always_on_top(true);
                    let anchor = match edge {
                        DockEdge::Left | DockEdge::Right => exp_vis.top,
                        DockEdge::Top => exp_vis.left,
                    };
                    if let Ok(mut g) = self.inner.lock() {
                        g.docked_edge = Some(edge);
                        g.collapsed = false;
                        g.outside_since = None;
                        g.hover_enter_since = None;
                        g.dock_anchor = anchor;
                        g.dock_monitor_point = Some((
                            (exp_vis.left + exp_vis.right) / 2,
                            (exp_vis.top + exp_vis.bottom) / 2,
                        ));
                        g.work_area = Some(work);
                        g.scale = scale;
                        g.last_move_size =
                            Some((metrics.visible.width(), metrics.visible.height()));
                        g.grace_until = Some(Instant::now() + Duration::from_millis(900));
                    }
                }
                self.emit_if_changed(app);
                return;
            }
            DragResolution::Finalize(None) => {
                self.emit_if_changed(app);
                return;
            }
            DragResolution::None => {}
        }

        self.emit_if_changed(app);

        // 2. Handle auto-hide / hover-expand dynamically from live window metrics
        let snapshot = {
            let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if !g.enabled || g.dragging || g.programmatic_moving {
                return;
            }
            let Some(edge) = g.docked_edge else {
                return;
            };
            (
                edge,
                g.collapsed,
                g.dock_anchor,
                g.dock_monitor_point,
                g.work_area,
                g.scale,
                g.outside_since,
                g.hover_enter_since,
                g.grace_until,
                g.mini_mode,
            )
        };
        let (
            edge,
            collapsed,
            anchor,
            mon_pt,
            saved_work,
            saved_scale,
            outside_since,
            hover_enter_since,
            grace_until,
            keep_top,
        ) = snapshot;

        if win.is_maximized().unwrap_or(false) || win.is_minimized().unwrap_or(false) {
            let _ = win.set_always_on_top(keep_top);
            self.undock_silent(app);
            return;
        }
        if !collapsed && !win.is_visible().unwrap_or(true) {
            return;
        }
        let Some(cursor) = platform::get_cursor_pos() else {
            return;
        };
        let Some((metrics, work, scale, exp_outer, col_outer, exp_vis)) =
            Self::resolve_live_dock_geometry(edge, anchor, mon_pt, saved_work, saved_scale, &win)
        else {
            return;
        };

        let s = scale.max(1.0);
        if !collapsed {
            if platform::is_primary_button_down() {
                if outside_since.is_some() {
                    if let Ok(mut g) = self.inner.lock() {
                        g.outside_since = None;
                    }
                }
                return;
            }
            // Detect external moves (e.g., Win+Arrow snap or programmatic reposition outside edge)
            let drift_thresh = (28.0 * s).round() as i32;
            let drifted = (metrics.visible.left - exp_vis.left).abs() > drift_thresh
                || (metrics.visible.top - exp_vis.top).abs() > drift_thresh;
            if drifted {
                let _ = win.set_always_on_top(keep_top);
                self.undock_silent(app);
                return;
            }

            // Do not auto-hide while still in grace period or while our own auxiliary dialog is open
            if grace_until.map(|t| Instant::now() < t).unwrap_or(false)
                || platform::is_own_auxiliary_window_foreground(&win)
            {
                if outside_since.is_some() {
                    if let Ok(mut g) = self.inner.lock() {
                        g.outside_since = None;
                    }
                }
                return;
            }

            let margin = (20.0 * s).round() as i32;
            if is_cursor_inside_expanded(exp_vis, cursor, margin) {
                if outside_since.is_some() {
                    if let Ok(mut g) = self.inner.lock() {
                        g.outside_since = None;
                    }
                }
            } else {
                let start = match outside_since {
                    Some(t) => t,
                    None => {
                        let now = Instant::now();
                        if let Ok(mut g) = self.inner.lock() {
                            g.outside_since = Some(now);
                        }
                        now
                    }
                };
                if start.elapsed() >= Duration::from_millis(420) {
                    if self.animate_window_to(
                        &win,
                        exp_outer,
                        col_outer,
                        false,
                        Some((exp_vis, margin)),
                    ) {
                        let _ = win.set_shadow(false);
                        self.conceal_collapsed_window(&win);
                        let ind = compute_collapsed_indicator_rect(edge, exp_vis, work, scale, false);
                        platform::show_collapsed_indicator(ind, false);
                        if let Ok(mut g) = self.inner.lock() {
                            g.collapsed = true;
                            g.hover_enter_since = None;
                            g.work_area = Some(work);
                            g.scale = scale;
                        }
                        self.emit_if_changed(app);
                    } else if let Ok(mut g) = self.inner.lock() {
                        g.outside_since = None;
                    }
                }
            }
        } else {
            let in_zone = is_cursor_in_trigger_zone(edge, exp_vis, work, cursor, scale);
            let primary_down = platform::is_primary_button_down();
            let (decision, next_since) = evaluate_hover_expand(
                in_zone,
                primary_down,
                hover_enter_since,
                Instant::now(),
                Duration::from_millis(HOVER_EXPAND_DELAY_MS),
            );
            match decision {
                HoverExpandDecision::Idle => {
                    if hover_enter_since.is_some() {
                        if let Ok(mut g) = self.inner.lock() {
                            g.hover_enter_since = None;
                        }
                    }
                    let ind = compute_collapsed_indicator_rect(edge, exp_vis, work, scale, false);
                    platform::show_collapsed_indicator(ind, false);
                }
                HoverExpandDecision::Waiting => {
                    if hover_enter_since != next_since {
                        if let Ok(mut g) = self.inner.lock() {
                            g.hover_enter_since = next_since;
                        }
                    }
                    let ind = compute_collapsed_indicator_rect(edge, exp_vis, work, scale, true);
                    platform::show_collapsed_indicator(ind, true);
                }
                HoverExpandDecision::ExpandNow => {
                    if let Ok(mut g) = self.inner.lock() {
                        g.hover_enter_since = None;
                    }
                    platform::hide_highlight();
                    if !crate::webview_recovery::ensure_main_window_healthy(
                        app,
                        true,
                        "edge_dock_expand",
                    ) {
                        return;
                    }
                    let _ = win.set_shadow(true);
                    let _ = win.set_always_on_top(true);
                    self.reveal_collapsed_window(&win, col_outer);
                    if self.animate_window_to(&win, col_outer, exp_outer, false, None) {
                        if let Ok(mut g) = self.inner.lock() {
                            g.collapsed = false;
                            g.outside_since = None;
                            g.hover_enter_since = None;
                            g.work_area = Some(work);
                            g.scale = scale;
                            g.grace_until = Some(Instant::now() + Duration::from_millis(650));
                        }
                        self.emit_if_changed(app);
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_work() -> RectI {
        RectI {
            left: 0,
            top: 0,
            right: 1920,
            bottom: 1040,
        }
    }

    #[test]
    fn detects_outer_edges_and_respects_adjacent_monitor_seams() {
        let work = sample_work();
        let win = RectI {
            left: 6,
            top: 100,
            right: 406,
            bottom: 780,
        };
        assert_eq!(
            detect_snap_edge(win, work, None, 1.0, AdjacentMonitors::default()),
            Some(DockEdge::Left)
        );
        // Adjacent monitor on the left -> do not trap on internal seam!
        assert_eq!(
            detect_snap_edge(
                win,
                work,
                None,
                1.0,
                AdjacentMonitors {
                    has_left: true,
                    has_right: false,
                    has_top: false,
                }
            ),
            None
        );

        let right_win = RectI {
            left: 1510,
            top: 120,
            right: 1915,
            bottom: 800,
        };
        assert_eq!(
            detect_snap_edge(right_win, work, None, 1.0, AdjacentMonitors::default()),
            Some(DockEdge::Right)
        );

        let top_win = RectI {
            left: 400,
            top: 4,
            right: 1100,
            bottom: 600,
        };
        assert_eq!(
            detect_snap_edge(top_win, work, None, 1.0, AdjacentMonitors::default()),
            Some(DockEdge::Top)
        );

        // Near top-left corner, cursor closest to Top should pick Top instead of Left
        let corner_win = RectI {
            left: 4,
            top: 5,
            right: 404,
            bottom: 685,
        };
        assert_eq!(
            detect_snap_edge(
                corner_win,
                work,
                Some((180, 2)),
                1.0,
                AdjacentMonitors::default()
            ),
            Some(DockEdge::Top)
        );
    }

    #[test]
    fn computes_highlight_strip_along_edge() {
        let work = sample_work();
        let win = RectI {
            left: -5,
            top: 120,
            right: 395,
            bottom: 800,
        };
        let hl = compute_highlight_rect(DockEdge::Left, win, work, 1.0);
        assert_eq!(hl.left, 0);
        assert_eq!(hl.right, 6);
        assert_eq!(hl.top, 120);
        assert_eq!(hl.bottom, 800);
    }

    #[test]
    fn computes_expanded_and_collapsed_positions_with_dwm_insets() {
        let work = sample_work();
        // Simulated DWM invisible borders: 8px on left, right, bottom; 0px top
        let outer = RectI {
            left: 1542,
            top: 80,
            right: 1928,
            bottom: 788,
        };
        let vis = RectI {
            left: 1550,
            top: 80,
            right: 1920,
            bottom: 780,
        };
        let metrics = WindowMetrics::from_outer_and_visible(outer, vis);
        assert_eq!(metrics.insets.left, 8);
        assert_eq!(metrics.insets.right, 8);
        assert_eq!(metrics.insets.bottom, 8);
        assert_eq!(metrics.insets.top, 0);

        let (exp_outer, col_outer, exp_vis) =
            compute_dock_positions(DockEdge::Right, metrics.visible, metrics.insets, work, 1.0);
        assert_eq!(exp_vis.right, 1920);
        assert_eq!(exp_vis.left, 1550);
        // Outer left must be vis.left - insets.left so visible right sits flush at 1920!
        assert_eq!(exp_outer, (1542, 80));
        // Collapsed slides completely off-screen (visible left = 1920 -> outer left = 1920 - 8 = 1912)
        assert_eq!(col_outer, (1912, 80));
    }

    #[test]
    fn dynamic_recomputation_adapts_to_mini_mode_resize() {
        let work = sample_work();
        let insets = FrameInsets {
            left: 8,
            top: 0,
            right: 8,
            bottom: 8,
        };
        let full_vis = RectI {
            left: 720,
            top: 100,
            right: 1920,
            bottom: 880,
        };
        let (exp_full, _, _) =
            compute_dock_positions(DockEdge::Right, full_vis, insets, work, 1.0);
        assert_eq!(exp_full, (712, 100));

        // Switched to Mini Mode (width shrinks 1200 -> 365) while docked on Right edge:
        let mini_vis = RectI {
            left: 720,
            top: 100,
            right: 1085,
            bottom: 780,
        };
        let (exp_mini, col_mini, exp_mini_vis) =
            compute_dock_positions(DockEdge::Right, mini_vis, insets, work, 1.0);
        assert_eq!(exp_mini_vis.right, 1920);
        assert_eq!(exp_mini_vis.left, 1555);
        assert_eq!(exp_mini, (1547, 100));
        assert_eq!(col_mini, (1912, 100));
    }

    #[test]
    fn top_dock_collapses_to_discreet_sliver_and_triggers_expand_at_screen_edge() {
        let work = sample_work();
        let insets = FrameInsets::default();
        let top_vis = RectI {
            left: 400,
            top: 0,
            right: 1500,
            bottom: 700,
        };
        let (exp_outer, col_outer, exp_vis) =
            compute_dock_positions(DockEdge::Top, top_vis, insets, work, 1.0);
        assert_eq!(exp_outer, (400, 0));
        assert_eq!(col_outer, (400, -700));

        let (_exp2, col2, _) = compute_dock_positions(DockEdge::Top, top_vis, insets, work, 2.0);
        assert_eq!(col2, (400, -700));

        // Moving cursor onto screen edge triggers, while 8px below does NOT encroach on browser tabs
        assert!(is_cursor_in_trigger_zone(DockEdge::Top, exp_vis, work, (900, 0), 1.0));
        assert!(is_cursor_in_trigger_zone(DockEdge::Top, exp_vis, work, (900, 3), 1.0));
        assert!(!is_cursor_in_trigger_zone(DockEdge::Top, exp_vis, work, (900, 8), 1.0));
        assert!(!is_cursor_in_trigger_zone(DockEdge::Top, exp_vis, work, (900, 40), 1.0));
    }

    #[test]
    fn computes_subtle_centered_collapsed_indicator() {
        let work = sample_work();
        let top_vis = RectI {
            left: 400,
            top: 0,
            right: 1500,
            bottom: 700,
        };
        let idle = compute_collapsed_indicator_rect(DockEdge::Top, top_vis, work, 1.0, false);
        assert_eq!(idle.top, 0);
        assert_eq!(idle.bottom, 2);
        assert_eq!(idle.width(), 48);
        assert_eq!(idle.left, 950 - 24);

        let hovering = compute_collapsed_indicator_rect(DockEdge::Top, top_vis, work, 1.0, true);
        assert_eq!(hovering.top, 0);
        assert_eq!(hovering.bottom, 3);
        assert_eq!(hovering.width(), 72);

        let left_vis = RectI {
            left: 0,
            top: 100,
            right: 400,
            bottom: 800,
        };
        let left_hidpi =
            compute_collapsed_indicator_rect(DockEdge::Left, left_vis, work, 2.0, true);
        assert_eq!(left_hidpi.left, 0);
        assert_eq!(left_hidpi.right, 4);
        assert_eq!(left_hidpi.height(), 144);

        let right_vis = RectI {
            left: 1520,
            top: 100,
            right: 1920,
            bottom: 800,
        };
        let right_idle =
            compute_collapsed_indicator_rect(DockEdge::Right, right_vis, work, 1.0, false);
        assert_eq!(right_idle.right, 1920);
        assert_eq!(right_idle.left, 1918);
        assert_eq!(right_idle.height(), 48);
    }

    #[test]
    fn hover_expand_requires_dwell_delay_and_cancels_on_leave_or_click() {
        let delay = Duration::from_millis(HOVER_EXPAND_DELAY_MS);
        let t0 = Instant::now();

        let (d1, s1) = evaluate_hover_expand(true, false, None, t0, delay);
        assert_eq!(d1, HoverExpandDecision::Waiting);
        assert_eq!(s1, Some(t0));

        let (d2, s2) = evaluate_hover_expand(
            true,
            false,
            s1,
            t0 + Duration::from_millis(HOVER_EXPAND_DELAY_MS - 1),
            delay,
        );
        assert_eq!(d2, HoverExpandDecision::Waiting);
        assert_eq!(s2, Some(t0));

        let (d3, s3) = evaluate_hover_expand(
            true,
            false,
            s2,
            t0 + Duration::from_millis(HOVER_EXPAND_DELAY_MS),
            delay,
        );
        assert_eq!(d3, HoverExpandDecision::ExpandNow);
        assert_eq!(s3, None);

        // Leaving trigger zone cancels dwell timer immediately
        let (d4, s4) = evaluate_hover_expand(false, false, s1, t0 + Duration::from_millis(400), delay);
        assert_eq!(d4, HoverExpandDecision::Idle);
        assert_eq!(s4, None);

        // Primary mouse button down cancels dwell timer (clicking/dragging browser tabs)
        let (d5, s5) = evaluate_hover_expand(true, true, s1, t0 + Duration::from_millis(400), delay);
        assert_eq!(d5, HoverExpandDecision::Idle);
        assert_eq!(s5, None);
    }

    #[test]
    fn detects_cursor_in_bounded_edge_trigger_zone() {
        let work = sample_work();
        let expanded = RectI {
            left: 0,
            top: 100,
            right: 400,
            bottom: 800,
        };
        assert!(is_cursor_in_trigger_zone(
            DockEdge::Left,
            expanded,
            work,
            (2, 300),
            1.0
        ));
        // Secondary monitor far to the left (-200) must NOT falsely trigger
        assert!(!is_cursor_in_trigger_zone(
            DockEdge::Left,
            expanded,
            work,
            (-200, 300),
            1.0
        ));
        assert!(!is_cursor_in_trigger_zone(
            DockEdge::Left,
            expanded,
            work,
            (60, 300),
            1.0
        ));
        assert!(!is_cursor_in_trigger_zone(
            DockEdge::Left,
            expanded,
            work,
            (2, 40),
            1.0
        ));
    }
}
