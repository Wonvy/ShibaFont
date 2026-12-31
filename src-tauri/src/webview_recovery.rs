use crate::logger;
use crate::AppRuntime;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

const MAX_RECOVERIES_IN_WINDOW: usize = 5;
const RECOVERY_WINDOW: Duration = Duration::from_secs(60);
const MIN_VALID_WIDTH: u32 = 340;
const MIN_VALID_HEIGHT: u32 = 480;
const MIN_VALID_COORD: i32 = -10_000;

/// Tracks WebView2 process health for the `"main"` window and orchestrates
/// automatic recovery (reload on renderer crash, full window recreation on
/// browser process exit) so ShibaFont never stays stuck on a blank white screen.
pub struct WebviewRecoveryState {
    generation: AtomicU64,
    browser_dead: AtomicBool,
    recovering: AtomicBool,
    exiting: AtomicBool,
    browser_pid: AtomicU32,
    show_after_recovery: AtomicBool,
    recent_recoveries: Mutex<VecDeque<Instant>>,
}

impl Default for WebviewRecoveryState {
    fn default() -> Self {
        Self::new()
    }
}

impl WebviewRecoveryState {
    pub fn new() -> Self {
        Self {
            generation: AtomicU64::new(0),
            browser_dead: AtomicBool::new(false),
            recovering: AtomicBool::new(false),
            exiting: AtomicBool::new(false),
            browser_pid: AtomicU32::new(0),
            show_after_recovery: AtomicBool::new(false),
            recent_recoveries: Mutex::new(VecDeque::new()),
        }
    }

    pub fn is_recovering(&self) -> bool {
        self.recovering.load(Ordering::SeqCst)
    }

    pub fn is_exiting(&self) -> bool {
        self.exiting.load(Ordering::SeqCst)
    }

    pub fn is_browser_dead(&self) -> bool {
        self.browser_dead.load(Ordering::SeqCst)
    }

    pub fn mark_exiting(&self) {
        self.exiting.store(true, Ordering::SeqCst);
    }

    pub fn current_generation(&self) -> u64 {
        self.generation.load(Ordering::SeqCst)
    }

    fn record_recovery_attempt(&self, now: Instant) -> bool {
        let Ok(mut guard) = self.recent_recoveries.lock() else {
            return true;
        };
        while let Some(&front) = guard.front() {
            if now.saturating_duration_since(front) > RECOVERY_WINDOW {
                guard.pop_front();
            } else {
                break;
            }
        }
        if guard.len() >= MAX_RECOVERIES_IN_WINDOW {
            return false;
        }
        guard.push_back(now);
        true
    }

    /// Attach crash / process-exit watchers to the current `"main"` WebviewWindow.
    pub fn attach_main_webview(self: &Arc<Self>, app: &AppHandle, win: &WebviewWindow) {
        let gen = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        self.browser_dead.store(false, Ordering::SeqCst);
        self.browser_pid.store(0, Ordering::SeqCst);

        #[cfg(target_os = "windows")]
        {
            self.attach_windows_webview2(app, win, gen);
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = (app, win, gen);
        }
    }

    /// Returns `false` if the `"main"` WebView2 process has died or crashed.
    pub fn is_main_webview_healthy(&self, win: &WebviewWindow) -> bool {
        if self.browser_dead.load(Ordering::SeqCst) {
            return false;
        }
        #[cfg(target_os = "windows")]
        {
            let pid = self.browser_pid.load(Ordering::SeqCst);
            if pid != 0 && !is_webview2_browser_pid_alive(pid) {
                self.browser_dead.store(true, Ordering::SeqCst);
                logger::error(
                    "webview",
                    format!(
                        "Detected dead WebView2 browser process (pid={}) during health check",
                        pid
                    ),
                );
                return false;
            }
            let _ = win;
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = win;
        }
        true
    }

    #[cfg(target_os = "windows")]
    fn attach_windows_webview2(self: &Arc<Self>, app: &AppHandle, win: &WebviewWindow, gen: u64) {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2Environment5, COREWEBVIEW2_BROWSER_PROCESS_EXIT_KIND,
            COREWEBVIEW2_BROWSER_PROCESS_EXIT_KIND_FAILED, COREWEBVIEW2_PROCESS_FAILED_KIND,
            COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
            COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED,
            COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED,
            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE,
        };
        use webview2_com::{BrowserProcessExitedEventHandler, ProcessFailedEventHandler};
        use windows_core::Interface;

        let state = self.clone();
        let app_handle = app.clone();

        if let Err(err) = win.with_webview(move |platform| {
            let controller = platform.controller();
            let env = platform.environment();
            let core = match unsafe { controller.CoreWebView2() } {
                Ok(c) => c,
                Err(e) => {
                    logger::error(
                        "webview",
                        format!("Failed to access CoreWebView2 (gen={}): {}", gen, e),
                    );
                    state.browser_dead.store(true, Ordering::SeqCst);
                    return;
                }
            };

            let mut pid: u32 = 0;
            if unsafe { core.BrowserProcessId(&mut pid) }.is_ok() && pid != 0 {
                state.browser_pid.store(pid, Ordering::SeqCst);
                logger::info(
                    "webview",
                    format!(
                        "Attached WebView2 recovery watcher to main window (gen={}, browser_pid={})",
                        gen, pid
                    ),
                );
            } else {
                logger::warn(
                    "webview",
                    format!(
                        "Attached WebView2 recovery watcher (gen={}), browser PID unavailable",
                        gen
                    ),
                );
            }

            // 1. ICoreWebView2::add_ProcessFailed (browser crash, renderer crash, GPU crash)
            let st_pf = state.clone();
            let app_pf = app_handle.clone();
            let pf_handler = ProcessFailedEventHandler::create(Box::new(move |_webview, args| {
                if st_pf.is_exiting() || st_pf.current_generation() != gen {
                    return Ok(());
                }
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                if let Some(args) = args {
                    let _ = unsafe { args.ProcessFailedKind(&mut kind) };
                }

                if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED {
                    st_pf.browser_dead.store(true, Ordering::SeqCst);
                    logger::error(
                        "webview",
                        format!(
                            "WebView2 browser process exited unexpectedly (gen={}); scheduling recovery",
                            gen
                        ),
                    );
                    let app_bg = app_pf.clone();
                    let st_bg = st_pf.clone();
                    std::thread::spawn(move || {
                        let visible_now = is_main_window_actively_visible(&app_bg);
                        if visible_now {
                            st_bg.recreate_main_window(app_bg, true, "browser_process_exited");
                        } else {
                            logger::info(
                                "webview",
                                "Main window is hidden/minimized; deferring WebView2 recreation until next show",
                            );
                        }
                    });
                } else if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
                    || kind == COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED
                {
                    let label = if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                        "render_process_exited"
                    } else {
                        "frame_render_process_exited"
                    };
                    logger::warn(
                        "webview",
                        format!(
                            "WebView2 {} (gen={}); reloading main webview",
                            label, gen
                        ),
                    );
                    let app_bg = app_pf.clone();
                    let st_bg = st_pf.clone();
                    std::thread::spawn(move || {
                        st_bg.reload_or_recreate_main_window(app_bg, label);
                    });
                } else if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED {
                    logger::warn(
                        "webview",
                        format!("WebView2 GPU process exited (gen={})", gen),
                    );
                } else if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE {
                    logger::warn(
                        "webview",
                        format!("WebView2 render process unresponsive (gen={})", gen),
                    );
                } else {
                    logger::warn(
                        "webview",
                        format!("WebView2 process failed (gen={}, kind={})", gen, kind.0),
                    );
                }
                Ok(())
            }));

            let mut pf_token: i64 = 0;
            if let Err(e) = unsafe { core.add_ProcessFailed(&pf_handler, &mut pf_token) } {
                logger::warn(
                    "webview",
                    format!("Failed to register WebView2 ProcessFailed handler: {}", e),
                );
            }

            // 2. ICoreWebView2Environment5::add_BrowserProcessExited (belt-and-suspenders)
            if let Ok(env5) = env.cast::<ICoreWebView2Environment5>() {
                let st_bpe = state.clone();
                let app_bpe = app_handle.clone();
                let bpe_handler =
                    BrowserProcessExitedEventHandler::create(Box::new(move |_env, args| {
                        if st_bpe.is_exiting() || st_bpe.current_generation() != gen {
                            return Ok(());
                        }
                        let mut exit_kind = COREWEBVIEW2_BROWSER_PROCESS_EXIT_KIND::default();
                        let mut exited_pid: u32 = 0;
                        if let Some(args) = args {
                            let _ = unsafe { args.BrowserProcessExitKind(&mut exit_kind) };
                            let _ = unsafe { args.BrowserProcessId(&mut exited_pid) };
                        }
                        if exit_kind == COREWEBVIEW2_BROWSER_PROCESS_EXIT_KIND_FAILED {
                            let already_dead = st_bpe.browser_dead.swap(true, Ordering::SeqCst);
                            if !already_dead {
                                logger::error(
                                    "webview",
                                    format!(
                                        "WebView2 BrowserProcessExited(FAILED) (gen={}, pid={})",
                                        gen, exited_pid
                                    ),
                                );
                                let app_bg = app_bpe.clone();
                                let st_bg = st_bpe.clone();
                                std::thread::spawn(move || {
                                    if is_main_window_actively_visible(&app_bg) {
                                        st_bg.recreate_main_window(
                                            app_bg,
                                            true,
                                            "browser_process_exited_env",
                                        );
                                    }
                                });
                            }
                        }
                        Ok(())
                    }));
                let mut bpe_token: i64 = 0;
                if let Err(e) =
                    unsafe { env5.add_BrowserProcessExited(&bpe_handler, &mut bpe_token) }
                {
                    logger::warn(
                        "webview",
                        format!(
                            "Failed to register WebView2 BrowserProcessExited handler: {}",
                            e
                        ),
                    );
                }
            }
        }) {
            logger::warn(
                "webview",
                format!("with_webview failed while attaching recovery watcher: {}", err),
            );
        }
    }

    /// Reloads the main webview after a renderer crash; escalates to full window
    /// recreation if reload fails or the browser process is already gone.
    pub fn reload_or_recreate_main_window(self: &Arc<Self>, app: AppHandle, reason: &str) {
        if self.is_exiting() {
            return;
        }
        if !self.record_recovery_attempt(Instant::now()) {
            logger::error(
                "webview",
                format!(
                    "Skipping recovery ({}) due to crash-loop protection ({} attempts in {}s)",
                    reason,
                    MAX_RECOVERIES_IN_WINDOW,
                    RECOVERY_WINDOW.as_secs()
                ),
            );
            return;
        }

        if let Some(win) = app.get_webview_window("main") {
            if self.is_main_webview_healthy(&win) {
                if win.reload().is_ok() {
                    logger::info(
                        "webview",
                        format!("Reloaded main WebView successfully (reason={})", reason),
                    );
                    return;
                }
            }
        }
        let show = is_main_window_actively_visible(&app);
        self.recreate_main_window(app, show, reason);
    }

    /// Destroys the dead `"main"` WebviewWindow (and any auxiliary windows sharing the
    /// dead WebView2 environment) and recreates a fresh `"main"` window on a background thread.
    pub fn recreate_main_window(self: &Arc<Self>, app: AppHandle, show: bool, reason: &str) {
        if self.is_exiting() {
            return;
        }
        if show {
            self.show_after_recovery.store(true, Ordering::SeqCst);
        }
        if self
            .recovering
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            logger::info(
                "webview",
                format!(
                    "Main window recovery already in progress (requested reason={}, show={})",
                    reason, show
                ),
            );
            return;
        }

        if !self.record_recovery_attempt(Instant::now()) {
            self.recovering.store(false, Ordering::SeqCst);
            logger::error(
                "webview",
                format!(
                    "Aborting main window recreation ({}): exceeded {} recoveries in {}s",
                    reason,
                    MAX_RECOVERIES_IN_WINDOW,
                    RECOVERY_WINDOW.as_secs()
                ),
            );
            return;
        }

        let state = self.clone();
        let reason_owned = reason.to_string();
        std::thread::Builder::new()
            .name("shibafont-webview-recovery".to_string())
            .spawn(move || {
                struct RecoveringGuard(Arc<WebviewRecoveryState>);
                impl Drop for RecoveringGuard {
                    fn drop(&mut self) {
                        self.0.recovering.store(false, Ordering::SeqCst);
                    }
                }
                let _guard = RecoveringGuard(state.clone());

                logger::info(
                    "webview",
                    format!(
                        "Recreating main window (reason={}, show={})",
                        reason_owned, show
                    ),
                );

                // Reset edge dock state so the recreated window is not stuck off-screen.
                if let Some(rt) = app.try_state::<Arc<AppRuntime>>() {
                    rt.edge_dock.undock_silent(&app);
                }

                // Capture usable geometry before destroying the old main window.
                let (saved_pos, saved_size) = app
                    .get_webview_window("main")
                    .map(|w| capture_valid_geometry(&w))
                    .unwrap_or((None, None));

                // Destroy auxiliary windows first so all stale WebView2 COM handles
                // for this user data directory are released cleanly.
                for (label, w) in app.windows() {
                    if label != "main" {
                        let _ = w.destroy();
                    }
                }
                for (label, w) in app.webview_windows() {
                    if label != "main" {
                        let _ = w.destroy();
                    }
                }

                if let Some(old_main) = app.get_webview_window("main") {
                    let _ = old_main.destroy();
                }

                // Wait until Tauri has completely removed "main" and dropped InnerWebView.
                let deadline = Instant::now() + Duration::from_secs(4);
                while app.get_webview_window("main").is_some() && Instant::now() < deadline {
                    std::thread::sleep(Duration::from_millis(50));
                }

                // Give WebView2 a brief grace period to finish tearing down the dead environment.
                std::thread::sleep(Duration::from_millis(250));

                if state.is_exiting() {
                    return;
                }

                let mut base_cfg = app
                    .config()
                    .app
                    .windows
                    .iter()
                    .find(|w| w.label == "main")
                    .cloned()
                    .unwrap_or_else(|| {
                        let mut cfg = tauri::utils::config::WindowConfig::default();
                        cfg.label = "main".to_string();
                        cfg.title = "ShibaFont".to_string();
                        cfg.width = 760.0;
                        cfg.height = 700.0;
                        cfg.min_width = Some(340.0);
                        cfg.min_height = Some(480.0);
                        cfg.center = true;
                        cfg.resizable = true;
                        cfg.decorations = false;
                        cfg.shadow = true;
                        cfg
                    });
                base_cfg.visible = false;

                let retry_delays_ms = [0u64, 400, 1000, 1800];
                let mut created: Option<WebviewWindow> = None;
                for (attempt, delay) in retry_delays_ms.iter().enumerate() {
                    if *delay > 0 {
                        std::thread::sleep(Duration::from_millis(*delay));
                    }
                    if state.is_exiting() {
                        return;
                    }
                    match tauri::WebviewWindowBuilder::from_config(&app, &base_cfg)
                        .and_then(|b| b.build())
                    {
                        Ok(win) => {
                            created = Some(win);
                            break;
                        }
                        Err(err) => {
                            logger::error(
                                "webview",
                                format!(
                                    "Attempt {} to recreate main window failed: {}",
                                    attempt + 1,
                                    err
                                ),
                            );
                        }
                    }
                }

                let Some(new_win) = created else {
                    logger::error(
                        "webview",
                        "All attempts to recreate main window failed",
                    );
                    return;
                };

                if let Some(size) = saved_size {
                    let _ = new_win.set_size(size);
                }
                if let Some(pos) = saved_pos {
                    let _ = new_win.set_position(pos);
                }

                state.attach_main_webview(&app, &new_win);

                let should_show = show || state.show_after_recovery.swap(false, Ordering::SeqCst);
                if should_show {
                    present_window(&app, &new_win);
                }

                logger::info(
                    "webview",
                    format!(
                        "Recreated main window successfully (reason={}, shown={})",
                        reason_owned, should_show
                    ),
                );
            })
            .ok();
    }
}

/// Checks whether the `"main"` window exists and its WebView2 browser process is alive.
/// Returns `true` if healthy; returns `false` and kicks off recreation if dead/missing.
pub fn ensure_main_window_healthy(app: &AppHandle, show: bool, reason: &str) -> bool {
    let Some(rt) = app.try_state::<Arc<AppRuntime>>() else {
        return true;
    };
    if rt.webview_recovery.is_exiting() {
        return false;
    }
    if rt.webview_recovery.is_recovering() {
        if show {
            rt.webview_recovery
                .show_after_recovery
                .store(true, Ordering::SeqCst);
        }
        return false;
    }

    match app.get_webview_window("main") {
        Some(win) => {
            if rt.webview_recovery.is_main_webview_healthy(&win) {
                true
            } else {
                rt.webview_recovery
                    .recreate_main_window(app.clone(), show, reason);
                false
            }
        }
        None => {
            logger::warn(
                "webview",
                format!("Main window missing on {}; recreating", reason),
            );
            rt.webview_recovery
                .recreate_main_window(app.clone(), show, reason);
            false
        }
    }
}

/// Manually forces a UI reload (or full window recreation if WebView2 is dead)
/// and brings the main window to the foreground.
pub fn manual_reload_main_window(app: &AppHandle) {
    let Some(rt) = app.try_state::<Arc<AppRuntime>>() else {
        return;
    };
    if !ensure_main_window_healthy(app, true, "tray_manual_reload") {
        return;
    }
    if let Some(win) = app.get_webview_window("main") {
        if let Err(err) = win.reload() {
            logger::warn(
                "webview",
                format!(
                    "Manual reload failed ({}); falling back to full window recreation",
                    err
                ),
            );
            rt.webview_recovery
                .recreate_main_window(app.clone(), true, "tray_manual_reload_fallback");
            return;
        }
        present_window(app, &win);
        logger::info("webview", "Manual main window reload triggered from tray");
    }
}

/// Shows, unminimizes, raises, and focuses the given `"main"` window.
pub fn present_window(app: &AppHandle, win: &WebviewWindow) {
    let _ = win.unminimize();
    let _ = win.show();
    #[cfg(target_os = "windows")]
    {
        let docked = app
            .try_state::<Arc<AppRuntime>>()
            .and_then(|rt| rt.edge_dock.current_state().docked_edge)
            .is_some();
        let _ = win.set_always_on_top(true);
        if !docked {
            let _ = win.set_always_on_top(false);
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = app;
    }
    let _ = win.set_focus();
}

fn is_main_window_actively_visible(app: &AppHandle) -> bool {
    let Some(win) = app.get_webview_window("main") else {
        return false;
    };
    let visible = win.is_visible().unwrap_or(false);
    let minimized = win.is_minimized().unwrap_or(false);
    visible && !minimized
}

fn validate_geometry(
    pos: Option<PhysicalPosition<i32>>,
    size: Option<PhysicalSize<u32>>,
) -> (Option<PhysicalPosition<i32>>, Option<PhysicalSize<u32>>) {
    let valid_pos = pos.filter(|p| p.x > MIN_VALID_COORD && p.y > MIN_VALID_COORD);
    let valid_size = size.filter(|s| s.width >= MIN_VALID_WIDTH && s.height >= MIN_VALID_HEIGHT);
    (valid_pos, valid_size)
}

fn capture_valid_geometry(
    win: &WebviewWindow,
) -> (Option<PhysicalPosition<i32>>, Option<PhysicalSize<u32>>) {
    if win.is_minimized().unwrap_or(false) {
        return (None, None);
    }
    validate_geometry(win.outer_position().ok(), win.inner_size().ok())
}

#[cfg(target_os = "windows")]
fn is_webview2_browser_pid_alive(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_ACCESS_DENIED, STATUS_PENDING,
    };
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, OpenProcess, QueryFullProcessImageNameW,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };

    if pid == 0 {
        return false;
    }

    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return GetLastError() == ERROR_ACCESS_DENIED;
        }

        let mut exit_code: u32 = 0;
        let ok = GetExitCodeProcess(handle, &mut exit_code);
        let still_active = ok != 0 && exit_code == STATUS_PENDING as u32;
        if !still_active {
            CloseHandle(handle);
            return false;
        }

        // Guard against OS PID reuse after the WebView2 browser exited hours/days ago.
        let mut buf = [0u16; 512];
        let mut len = buf.len() as u32;
        let name_ok = QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut len);
        CloseHandle(handle);
        if name_ok != 0 && len > 0 {
            let path = String::from_utf16_lossy(&buf[..len as usize]).to_ascii_lowercase();
            return path.ends_with("msedgewebview2.exe") || path.ends_with("msedge.exe");
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_geometry_rejects_minimized_coords_and_tiny_sizes() {
        let (pos, size) = validate_geometry(
            Some(PhysicalPosition::new(-32000, -32000)),
            Some(PhysicalSize::new(160, 28)),
        );
        assert!(pos.is_none());
        assert!(size.is_none());

        let (pos2, size2) = validate_geometry(
            Some(PhysicalPosition::new(120, 80)),
            Some(PhysicalSize::new(960, 720)),
        );
        assert_eq!(pos2, Some(PhysicalPosition::new(120, 80)));
        assert_eq!(size2, Some(PhysicalSize::new(960, 720)));
    }

    #[test]
    fn recovery_rate_limiter_blocks_crash_loops_and_recovers_after_window() {
        let state = WebviewRecoveryState::new();
        let t0 = Instant::now();
        for i in 0..MAX_RECOVERIES_IN_WINDOW {
            assert!(
                state.record_recovery_attempt(t0 + Duration::from_secs(i as u64)),
                "attempt {} should be allowed",
                i
            );
        }
        assert!(
            !state.record_recovery_attempt(t0 + Duration::from_secs(10)),
            "excess recovery within window should be rejected"
        );
        assert!(
            state.record_recovery_attempt(t0 + RECOVERY_WINDOW + Duration::from_secs(1)),
            "recovery after window expiry should be allowed again"
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn non_webview_pid_is_reported_not_alive() {
        assert!(!is_webview2_browser_pid_alive(0));
        // Current test runner PID is not msedgewebview2.exe, so PID-reuse check returns false.
        assert!(!is_webview2_browser_pid_alive(std::process::id()));
    }
}
