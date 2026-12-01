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

#[derive(Debug, Clone, Copy, Default)]
pub struct AdjacentMonitors {
    pub has_left: bool,
    pub has_right: bool,
    pub has_top: bool,
}

pub fn detect_snap_edge(
    win: RectI,
    work: RectI,
    cursor: Option<(i32, i32)>,
    scale: f64,
    adj: AdjacentMonitors,
) -> Option<DockEdge> {
    let thresh = (20.0 * scale.max(1.0)).round() as i32;
    let cur_thresh = (10.0 * scale.max(1.0)).round() as i32;

    if !adj.has_left
        && (win.left <= work.left + thresh
            || cursor
                .map(|(cx, _)| cx <= work.left + cur_thresh)
                .unwrap_or(false))
    {
        return Some(DockEdge::Left);
    }
    if !adj.has_right
        && (win.right >= work.right - thresh
            || cursor
                .map(|(cx, _)| cx >= work.right - cur_thresh)
                .unwrap_or(false))
    {
        return Some(DockEdge::Right);
    }
    if !adj.has_top
        && (win.top <= work.top + thresh
            || cursor
                .map(|(_, cy)| cy <= work.top + cur_thresh)
                .unwrap_or(false))
    {
        return Some(DockEdge::Top);
    }
    None
}

pub fn compute_highlight_rect(edge: DockEdge, win: RectI, work: RectI, scale: f64) -> RectI {
    let thickness = (6.0 * scale.max(1.0)).round().max(5.0) as i32;
    match edge {
        DockEdge::Left => {
            let max_y = (work.bottom - win.height()).max(work.top);
            let top = win.top.clamp(work.top, max_y);
            let bottom = (top + win.height()).min(work.bottom);
            RectI {
                left: work.left,
                top,
                right: work.left + thickness,
                bottom,
            }
        }
        DockEdge::Right => {
            let max_y = (work.bottom - win.height()).max(work.top);
            let top = win.top.clamp(work.top, max_y);
            let bottom = (top + win.height()).min(work.bottom);
            RectI {
                left: work.right - thickness,
                top,
                right: work.right,
                bottom,
            }
        }
        DockEdge::Top => {
            let max_x = (work.right - win.width()).max(work.left);
            let left = win.left.clamp(work.left, max_x);
            let right = (left + win.width()).min(work.right);
            RectI {
                left,
                top: work.top,
                right,
                bottom: work.top + thickness,
            }
        }
    }
}

pub fn compute_dock_positions(
    edge: DockEdge,
    win: RectI,
    work: RectI,
    scale: f64,
) -> ((i32, i32), (i32, i32)) {
    let w = win.width();
    let h = win.height();
    let peek = (6.0 * scale.max(1.0)).round().max(5.0) as i32;

    match edge {
        DockEdge::Left => {
            let max_y = (work.bottom - h).max(work.top);
            let y = win.top.clamp(work.top, max_y);
            ((work.left, y), (work.left - w + peek, y))
        }
        DockEdge::Right => {
            let max_y = (work.bottom - h).max(work.top);
            let y = win.top.clamp(work.top, max_y);
            ((work.right - w, y), (work.right - peek, y))
        }
        DockEdge::Top => {
            let max_x = (work.right - w).max(work.left);
            let x = win.left.clamp(work.left, max_x);
            ((x, work.top), (x, work.top - h + peek))
        }
    }
}

pub fn is_cursor_in_trigger_zone(
    edge: DockEdge,
    expanded: RectI,
    work: RectI,
    cursor: (i32, i32),
    scale: f64,
) -> bool {
    let (cx, cy) = cursor;
    let peek_hit = (12.0 * scale.max(1.0)).round() as i32;
    let pad = (12.0 * scale.max(1.0)).round() as i32;

    match edge {
        DockEdge::Left => {
            cx <= work.left + peek_hit && cy >= expanded.top - pad && cy <= expanded.bottom + pad
        }
        DockEdge::Right => {
            cx >= work.right - peek_hit && cy >= expanded.top - pad && cy <= expanded.bottom + pad
        }
        DockEdge::Top => {
            cy <= work.top + peek_hit && cx >= expanded.left - pad && cx <= expanded.right + pad
        }
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use super::{AdjacentMonitors, RectI};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Mutex, OnceLock};
    use tauri::WebviewWindow;
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
    use windows_sys::Win32::Graphics::Gdi::{
        BeginPaint, CreateSolidBrush, DeleteObject, EndPaint, FillRect, GetMonitorInfoW,
        InvalidateRect, MonitorFromPoint, MonitorFromWindow, MONITORINFO,
        MONITOR_DEFAULTTONEAREST, MONITOR_DEFAULTTONULL, PAINTSTRUCT,
    };
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DispatchMessageW, GetCursorPos, GetMessageW,
        PostMessageW, RegisterClassW, SetLayeredWindowAttributes, SetWindowPos, ShowWindow,
        TranslateMessage, CS_HREDRAW, CS_VREDRAW, HWND_TOPMOST, LWA_ALPHA, MSG, SWP_NOACTIVATE,
        SWP_SHOWWINDOW, SW_HIDE, WM_APP, WM_ERASEBKGND, WM_PAINT, WNDCLASSW, WS_EX_LAYERED,
        WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
    };

    const WM_UPDATE_HIGHLIGHT: u32 = WM_APP + 1;
    static OVERLAY_HWND: AtomicUsize = AtomicUsize::new(0);
    static OVERLAY_RECT: OnceLock<Mutex<Option<RectI>>> = OnceLock::new();
    static OVERLAY_STARTED: OnceLock<()> = OnceLock::new();

    fn rect_store() -> &'static Mutex<Option<RectI>> {
        OVERLAY_RECT.get_or_init(|| Mutex::new(None))
    }

    unsafe extern "system" fn overlay_wndproc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            WM_UPDATE_HIGHLIGHT => {
                let rect = rect_store().lock().ok().and_then(|g| *g);
                if let Some(r) = rect {
                    SetWindowPos(
                        hwnd,
                        HWND_TOPMOST,
                        r.left,
                        r.top,
                        r.width(),
                        r.height(),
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
                // BGR 0x00F27B6E -> #6E7BF2 Indigo primary accent
                let brush = CreateSolidBrush(0x00F27B6E);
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
                    SetLayeredWindowAttributes(hwnd, 0, 232, LWA_ALPHA);
                    OVERLAY_HWND.store(hwnd as usize, Ordering::SeqCst);

                    // Flush any highlight requested during startup
                    if rect_store().lock().ok().and_then(|g| *g).is_some() {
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

    pub fn show_highlight(rect: RectI) {
        ensure_overlay_thread();
        if let Ok(mut g) = rect_store().lock() {
            if *g == Some(rect) {
                return;
            }
            *g = Some(rect);
        }
        let raw = OVERLAY_HWND.load(Ordering::SeqCst);
        if raw != 0 {
            unsafe {
                PostMessageW(raw as HWND, WM_UPDATE_HIGHLIGHT, 0, 0);
            }
        }
    }

    pub fn hide_highlight() {
        let changed = if let Ok(mut g) = rect_store().lock() {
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

    pub fn is_lbutton_down() -> bool {
        unsafe { GetAsyncKeyState(VK_LBUTTON as i32) < 0 }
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

    pub fn get_work_area_and_adjacent(
        win: &WebviewWindow,
    ) -> Option<(RectI, f64, AdjacentMonitors)> {
        let tauri_hwnd = win.hwnd().ok()?;
        let hwnd = (tauri_hwnd.0 as usize) as HWND;
        let hmon = unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) };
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
        let scale = win.scale_factor().unwrap_or(1.0);
        Some((work, scale, adj))
    }
}

#[cfg(not(target_os = "windows"))]
mod platform {
    use super::{AdjacentMonitors, RectI};
    use tauri::WebviewWindow;

    pub fn show_highlight(_rect: RectI) {}
    pub fn hide_highlight() {}
    pub fn is_lbutton_down() -> bool {
        false
    }
    pub fn get_cursor_pos() -> Option<(i32, i32)> {
        None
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
}

#[derive(Debug)]
struct EdgeDockInner {
    enabled: bool,
    mini_mode: bool,
    dragging: bool,
    programmatic_moving: bool,
    last_move_at: Option<Instant>,
    preview_edge: Option<DockEdge>,
    docked_edge: Option<DockEdge>,
    collapsed: bool,
    expanded_pos: (i32, i32),
    collapsed_pos: (i32, i32),
    work_area: Option<RectI>,
    scale: f64,
    outside_since: Option<Instant>,
    ignore_moves_until: Option<Instant>,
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
            preview_edge: None,
            docked_edge: None,
            collapsed: false,
            expanded_pos: (0, 0),
            collapsed_pos: (0, 0),
            work_area: None,
            scale: 1.0,
            outside_since: None,
            ignore_moves_until: None,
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

    fn read_win_rect(win: &WebviewWindow) -> Option<RectI> {
        let pos = win.outer_position().ok()?;
        let size = win.outer_size().ok()?;
        Some(RectI {
            left: pos.x,
            top: pos.y,
            right: pos.x + size.width as i32,
            bottom: pos.y + size.height as i32,
        })
    }

    fn animate_window_to(
        &self,
        win: &WebviewWindow,
        from: (i32, i32),
        to: (i32, i32),
        abort_on_lbutton: bool,
    ) -> bool {
        if let Ok(mut g) = self.inner.lock() {
            g.programmatic_moving = true;
        }
        let steps = 8i32;
        let mut completed = true;
        for step in 1..=steps {
            if abort_on_lbutton && platform::is_lbutton_down() {
                completed = false;
                break;
            }
            let t = step as f64 / steps as f64;
            let eased = 1.0 - (1.0 - t).powi(3);
            let nx = (from.0 as f64 + (to.0 - from.0) as f64 * eased).round() as i32;
            let ny = (from.1 as f64 + (to.1 - from.1) as f64 * eased).round() as i32;
            let _ = win.set_position(PhysicalPosition::new(nx, ny));
            if step < steps {
                std::thread::sleep(Duration::from_millis(14));
            }
        }
        if let Ok(mut g) = self.inner.lock() {
            g.programmatic_moving = false;
            g.ignore_moves_until = Some(Instant::now() + Duration::from_millis(80));
        }
        completed
    }

    pub fn on_window_moved(&self, app: &AppHandle, win: &WebviewWindow) {
        {
            let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if !g.enabled || g.programmatic_moving {
                return;
            }
            if let Some(until) = g.ignore_moves_until {
                if Instant::now() < until {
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
                g.preview_edge = None;
                g.docked_edge = None;
                g.collapsed = false;
                had
            };
            if changed {
                self.emit_if_changed(app);
            }
            return;
        }

        #[cfg(target_os = "windows")]
        let active_drag = platform::is_lbutton_down();
        #[cfg(not(target_os = "windows"))]
        let active_drag = true;

        if !active_drag {
            return;
        }

        let Some(win_rect) = Self::read_win_rect(win) else {
            return;
        };
        let Some((work, scale, adj)) = platform::get_work_area_and_adjacent(win) else {
            return;
        };
        let cursor = platform::get_cursor_pos();
        let snap_edge = detect_snap_edge(win_rect, work, cursor, scale, adj);

        if let Some(edge) = snap_edge {
            let hl = compute_highlight_rect(edge, win_rect, work, scale);
            platform::show_highlight(hl);
            let (exp, col) = compute_dock_positions(edge, win_rect, work, scale);
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            g.dragging = true;
            g.last_move_at = Some(Instant::now());
            g.preview_edge = Some(edge);
            g.expanded_pos = exp;
            g.collapsed_pos = col;
            g.work_area = Some(work);
            g.scale = scale;
        } else {
            platform::hide_highlight();
            let restore_top = {
                let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                g.dragging = true;
                g.last_move_at = Some(Instant::now());
                g.preview_edge = None;
                let mut should_undock = false;
                if g.docked_edge.is_some() {
                    let dx = (win_rect.left - g.expanded_pos.0).abs();
                    let dy = (win_rect.top - g.expanded_pos.1).abs();
                    if dx > 28 || dy > 28 {
                        g.docked_edge = None;
                        g.collapsed = false;
                        g.outside_since = None;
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
        }
    }

    pub fn expand_if_collapsed(&self, app: &AppHandle) {
        let Some(win) = app.get_webview_window("main") else {
            return;
        };
        let target = {
            let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if g.docked_edge.is_some() && g.collapsed {
                Some((g.collapsed_pos, g.expanded_pos))
            } else {
                None
            }
        };
        if let Some((from, to)) = target {
            if self.animate_window_to(&win, from, to, false) {
                if let Ok(mut g) = self.inner.lock() {
                    g.collapsed = false;
                    g.outside_since = None;
                }
                self.emit_if_changed(app);
            }
        }
    }

    pub fn undock(&self, app: &AppHandle) {
        platform::hide_highlight();
        let Some(win) = app.get_webview_window("main") else {
            return;
        };
        let info = {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let edge = g.docked_edge.take();
            let was_collapsed = g.collapsed;
            let from = if was_collapsed {
                g.collapsed_pos
            } else {
                g.expanded_pos
            };
            let exp = g.expanded_pos;
            g.collapsed = false;
            g.preview_edge = None;
            g.dragging = false;
            g.outside_since = None;
            (edge, was_collapsed, from, exp, g.mini_mode, g.scale)
        };
        let (edge_opt, was_collapsed, from, exp, keep_top, scale) = info;
        if let Some(edge) = edge_opt {
            let nudge = (28.0 * scale.max(1.0)).round() as i32;
            let dest = match edge {
                DockEdge::Left => (exp.0 + nudge, exp.1),
                DockEdge::Right => (exp.0 - nudge, exp.1),
                DockEdge::Top => (exp.0, exp.1 + nudge),
            };
            if was_collapsed {
                self.animate_window_to(&win, from, dest, false);
            } else {
                if let Ok(mut g) = self.inner.lock() {
                    g.programmatic_moving = true;
                }
                let _ = win.set_position(PhysicalPosition::new(dest.0, dest.1));
                if let Ok(mut g) = self.inner.lock() {
                    g.programmatic_moving = false;
                    g.ignore_moves_until = Some(Instant::now() + Duration::from_millis(80));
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
            g.outside_since = None;
            had
        };
        if changed {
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

        // 1. Handle drag release
        let snap_action = {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if g.dragging {
                #[cfg(target_os = "windows")]
                let released = !platform::is_lbutton_down();
                #[cfg(not(target_os = "windows"))]
                let released = g
                    .last_move_at
                    .map(|t| t.elapsed() >= Duration::from_millis(260))
                    .unwrap_or(true);

                if released {
                    g.dragging = false;
                    platform::hide_highlight();
                    if let Some(edge) = g.preview_edge.take() {
                        Some((edge, g.expanded_pos))
                    } else {
                        None
                    }
                } else {
                    return;
                }
            } else {
                None
            }
        };

        if let Some((edge, exp)) = snap_action {
            if !win.is_maximized().unwrap_or(false) && !win.is_minimized().unwrap_or(false) {
                if let Some(cur_rect) = Self::read_win_rect(&win) {
                    self.animate_window_to(&win, (cur_rect.left, cur_rect.top), exp, false);
                }
                let _ = win.set_always_on_top(true);
                if let Ok(mut g) = self.inner.lock() {
                    g.docked_edge = Some(edge);
                    g.collapsed = false;
                    g.outside_since = None;
                }
            }
            self.emit_if_changed(app);
            return;
        }
        self.emit_if_changed(app);

        // 2. Handle auto-hide / hover-expand when docked
        let snapshot = {
            let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if !g.enabled || g.dragging || g.programmatic_moving {
                return;
            }
            let Some(edge) = g.docked_edge else {
                return;
            };
            let Some(work) = g.work_area else {
                return;
            };
            (
                edge,
                g.collapsed,
                g.expanded_pos,
                g.collapsed_pos,
                work,
                g.scale,
                g.outside_since,
                g.mini_mode,
            )
        };
        let (edge, collapsed, expanded_pos, collapsed_pos, work, scale, outside_since, keep_top) =
            snapshot;

        if win.is_maximized().unwrap_or(false) || win.is_minimized().unwrap_or(false) {
            let _ = win.set_always_on_top(keep_top);
            self.undock_silent(app);
            return;
        }
        if !win.is_visible().unwrap_or(true) || platform::is_lbutton_down() {
            return;
        }
        let Some(cursor) = platform::get_cursor_pos() else {
            return;
        };
        let Some(cur_size) = win.outer_size().ok() else {
            return;
        };
        let expanded_rect = RectI {
            left: expanded_pos.0,
            top: expanded_pos.1,
            right: expanded_pos.0 + cur_size.width as i32,
            bottom: expanded_pos.1 + cur_size.height as i32,
        };

        if !collapsed {
            let margin = (14.0 * scale.max(1.0)).round() as i32;
            let (cx, cy) = cursor;
            let inside = cx >= expanded_rect.left - margin
                && cx <= expanded_rect.right + margin
                && cy >= expanded_rect.top - margin
                && cy <= expanded_rect.bottom + margin;
            if inside {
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
                if start.elapsed() >= Duration::from_millis(340) {
                    if self.animate_window_to(&win, expanded_pos, collapsed_pos, true) {
                        if let Ok(mut g) = self.inner.lock() {
                            g.collapsed = true;
                        }
                        self.emit_if_changed(app);
                    }
                }
            }
        } else if is_cursor_in_trigger_zone(edge, expanded_rect, work, cursor, scale) {
            if self.animate_window_to(&win, collapsed_pos, expanded_pos, false) {
                if let Ok(mut g) = self.inner.lock() {
                    g.collapsed = false;
                    g.outside_since = None;
                }
                self.emit_if_changed(app);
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
    fn computes_expanded_and_collapsed_positions() {
        let work = sample_work();
        let win = RectI {
            left: 1550,
            top: 80,
            right: 1920,
            bottom: 780,
        };
        let (exp, col) = compute_dock_positions(DockEdge::Right, win, work, 1.0);
        assert_eq!(exp, (1550, 80));
        // Only 6px left exposed on right edge
        assert_eq!(col, (1914, 80));
    }

    #[test]
    fn detects_cursor_in_edge_trigger_zone() {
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
