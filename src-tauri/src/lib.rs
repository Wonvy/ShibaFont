mod activator;
mod app_bridge;
mod db;
mod local_api;
mod models;
mod pinyin_index;
mod r2_sync;
mod scanner;

use activator::SessionActivator;
use app_bridge::TargetAppTracker;
use db::Database;
use local_api::{start_local_api_server, ApiState};
use models::{
    ApiServerInfo, AppSettings, ApplyFontResult, FontCollection, FontQuery, FontRecord, FontStats,
    ResolveFontsReport, ScanReport, SyncSummary, TargetAppInfo, WatchedFolder,
};
use scanner::FolderWatcherManager;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, State, WindowEvent,
};
use tokio::sync::broadcast;

pub struct AppRuntime {
    pub db: Arc<Database>,
    pub activator: Arc<SessionActivator>,
    pub tracker: TargetAppTracker,
    pub watcher: Arc<FolderWatcherManager>,
    pub settings: Arc<Mutex<AppSettings>>,
    pub api_info: Mutex<Option<ApiServerInfo>>,
    pub ws_tx: broadcast::Sender<String>,
}

fn sync_watcher_folders(runtime: &AppRuntime) {
    if let Ok(folders) = runtime.db.list_folders() {
        let paths: Vec<PathBuf> = folders.into_iter().map(|f| PathBuf::from(f.path)).collect();
        runtime.watcher.sync_paths(paths);
    }
}

#[tauri::command]
async fn query_fonts(
    state: State<'_, Arc<AppRuntime>>,
    query: FontQuery,
) -> Result<Vec<FontRecord>, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.query_fonts(&query))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_font_stats(state: State<'_, Arc<AppRuntime>>) -> Result<FontStats, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.get_stats())
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn rescan_all_fonts(state: State<'_, Arc<AppRuntime>>) -> Result<ScanReport, String> {
    let db = state.db.clone();
    let scan_sys = state
        .settings
        .lock()
        .map(|s| s.scan_system_fonts)
        .unwrap_or(true);
    let report = tokio::task::spawn_blocking(move || scanner::scan_all_sources(&db, scan_sys))
        .await
        .map_err(|e| e.to_string())??;
    let _ = state.ws_tx.send(
        serde_json::json!({
            "event": "library_updated",
            "totalFonts": report.total_fonts,
        })
        .to_string(),
    );
    Ok(report)
}

#[tauri::command]
async fn list_watched_folders(
    state: State<'_, Arc<AppRuntime>>,
) -> Result<Vec<WatchedFolder>, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.list_folders())
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn add_watched_folder(
    state: State<'_, Arc<AppRuntime>>,
    path: String,
    name: Option<String>,
) -> Result<(WatchedFolder, ScanReport), String> {
    let db = state.db.clone();
    let folder = tokio::task::spawn_blocking(move || db.add_folder(&path, name.as_deref()))
        .await
        .map_err(|e| e.to_string())??;

    sync_watcher_folders(&state);

    let db2 = state.db.clone();
    let fid = folder.id.clone();
    let report = tokio::task::spawn_blocking(move || scanner::scan_single_folder(&db2, &fid))
        .await
        .map_err(|e| e.to_string())??;

    let _ = state.ws_tx.send(
        serde_json::json!({
            "event": "library_updated",
            "totalFonts": report.total_fonts,
        })
        .to_string(),
    );

    Ok((folder, report))
}

#[tauri::command]
async fn remove_watched_folder(
    state: State<'_, Arc<AppRuntime>>,
    folder_id: String,
) -> Result<(), String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.remove_folder(&folder_id))
        .await
        .map_err(|e| e.to_string())??;
    sync_watcher_folders(&state);
    let _ = state.ws_tx.send(
        serde_json::json!({ "event": "library_updated" }).to_string(),
    );
    Ok(())
}

#[tauri::command]
async fn rescan_folder(
    state: State<'_, Arc<AppRuntime>>,
    folder_id: String,
) -> Result<ScanReport, String> {
    let db = state.db.clone();
    let report = tokio::task::spawn_blocking(move || scanner::scan_single_folder(&db, &folder_id))
        .await
        .map_err(|e| e.to_string())??;
    let _ = state.ws_tx.send(
        serde_json::json!({ "event": "library_updated", "totalFonts": report.total_fonts }).to_string(),
    );
    Ok(report)
}

#[tauri::command]
async fn inspect_font_internals(
    state: State<'_, Arc<AppRuntime>>,
    font_id: String,
) -> Result<models::FontInternalInfo, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || -> Result<models::FontInternalInfo, String> {
        let font = db
            .get_font_by_id(&font_id)?
            .ok_or_else(|| "未找到该字体".to_string())?;
        if PathBuf::from(&font.file_path).is_file() {
            let info = scanner::inspect_font_file_internals(&font)?;
            let aliases = scanner::extract_name_aliases_from_info(
                &info,
                &[
                    font.display_name.as_str(),
                    font.family_en.as_str(),
                    font.full_name.as_str(),
                    font.postscript_name.as_str(),
                ],
            );
            let _ = db.save_font_internal_info(&font.id, &info, &aliases);
            return Ok(info);
        }
        if let Some(cached) = db.get_font_internal_info_cached(&font.id)? {
            return Ok(cached);
        }
        scanner::inspect_font_file_internals(&font)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn import_dropped_paths(
    state: State<'_, Arc<AppRuntime>>,
    paths: Vec<String>,
) -> Result<ScanReport, String> {
    let db = state.db.clone();
    let watcher = state.watcher.clone();
    let report = tokio::task::spawn_blocking(move || {
        scanner::import_dropped_paths(&db, &watcher, &paths)
    })
    .await
    .map_err(|e| e.to_string())??;
    let _ = state.ws_tx.send(
        serde_json::json!({
            "event": "library_updated",
            "totalFonts": report.total_fonts,
        })
        .to_string(),
    );
    Ok(report)
}

#[tauri::command]
async fn set_font_activated(
    state: State<'_, Arc<AppRuntime>>,
    font_id: String,
    activated: bool,
) -> Result<FontRecord, String> {
    let db = state.db.clone();
    let activator = state.activator.clone();
    let updated = tokio::task::spawn_blocking(move || -> Result<FontRecord, String> {
        let font = db
            .get_font_by_id(&font_id)?
            .ok_or_else(|| "未找到该字体".to_string())?;
        if font.is_installed {
            return Ok(font);
        }
        if activated {
            activator.activate(&font.file_path)?;
        } else {
            activator.deactivate(&font.file_path)?;
        }
        db.set_font_activated(&font.id, activated)?;
        db.get_font_by_id(&font.id)?
            .ok_or_else(|| "更新后读取字体失败".to_string())
    })
    .await
    .map_err(|e| e.to_string())??;

    let _ = state.ws_tx.send(
        serde_json::json!({
            "event": if activated { "font_activated" } else { "font_deactivated" },
            "fontId": updated.id,
        })
        .to_string(),
    );
    Ok(updated)
}

#[tauri::command]
async fn set_font_favorite(
    state: State<'_, Arc<AppRuntime>>,
    font_id: String,
    favorite: bool,
) -> Result<(), String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.set_font_favorite(&font_id, favorite))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn set_font_tags(
    state: State<'_, Arc<AppRuntime>>,
    font_id: String,
    tags: Vec<String>,
) -> Result<(), String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.set_font_tags(&font_id, &tags))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn list_collections(
    state: State<'_, Arc<AppRuntime>>,
) -> Result<Vec<FontCollection>, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.list_collections())
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn create_collection(
    state: State<'_, Arc<AppRuntime>>,
    name: String,
    color: Option<String>,
) -> Result<FontCollection, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.create_collection(&name, color.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn delete_collection(
    state: State<'_, Arc<AppRuntime>>,
    collection_id: String,
) -> Result<(), String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.delete_collection(&collection_id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn toggle_font_collection(
    state: State<'_, Arc<AppRuntime>>,
    font_id: String,
    collection_id: String,
    member: bool,
) -> Result<(), String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.toggle_font_collection(&font_id, &collection_id, member))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_target_app(state: State<'_, Arc<AppRuntime>>) -> Result<TargetAppInfo, String> {
    Ok(state.tracker.current())
}

#[tauri::command]
async fn apply_font(
    state: State<'_, Arc<AppRuntime>>,
    font_id: String,
    target_override: Option<String>,
) -> Result<ApplyFontResult, String> {
    let mut font = state
        .db
        .get_font_by_id(&font_id)?
        .ok_or_else(|| "未找到该字体".to_string())?;
    if font.file_path.starts_with("cloud://")
        || (font.cloud_synced && !PathBuf::from(&font.file_path).is_file())
    {
        let cfg = state.settings.lock().map_err(|e| e.to_string())?.clone();
        r2_sync::download_font_from_cloud(&state.db, &cfg, &font).await?;
        font = state
            .db
            .get_font_by_id(&font_id)?
            .ok_or_else(|| "下载后读取字体失败".to_string())?;
    }

    let db = state.db.clone();
    let activator = state.activator.clone();
    let tracker = state.tracker.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<ApplyFontResult, String> {
        app_bridge::apply_font_to_target(&db, &activator, &tracker, &font, target_override.as_deref())
    })
    .await
    .map_err(|e| e.to_string())??;

    let _ = state.ws_tx.send(
        serde_json::json!({
            "event": "font_applied",
            "fontId": font_id,
            "targetApp": res.target_app,
            "appliedFontName": res.applied_font_name,
        })
        .to_string(),
    );

    Ok(res)
}

#[tauri::command]
async fn get_settings(state: State<'_, Arc<AppRuntime>>) -> Result<AppSettings, String> {
    state
        .settings
        .lock()
        .map(|s| s.clone())
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn save_settings(
    state: State<'_, Arc<AppRuntime>>,
    settings: AppSettings,
) -> Result<AppSettings, String> {
    state.db.save_settings(&settings)?;
    if let Ok(mut guard) = state.settings.lock() {
        *guard = settings.clone();
    }
    Ok(settings)
}

#[tauri::command]
async fn regenerate_api_token(state: State<'_, Arc<AppRuntime>>) -> Result<String, String> {
    let new_token = format!("sf_{}", uuid::Uuid::new_v4().simple());
    let updated = {
        let mut guard = state.settings.lock().map_err(|e| e.to_string())?;
        guard.api_token = new_token.clone();
        guard.clone()
    };
    state.db.save_settings(&updated)?;
    if let Ok(mut api_guard) = state.api_info.lock() {
        if let Some(ref mut info) = *api_guard {
            info.token = new_token.clone();
        }
    }
    Ok(new_token)
}

#[tauri::command]
async fn get_api_server_info(
    state: State<'_, Arc<AppRuntime>>,
) -> Result<Option<ApiServerInfo>, String> {
    state
        .api_info
        .lock()
        .map(|g| g.clone())
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn test_cloud_connection(
    state: State<'_, Arc<AppRuntime>>,
    settings_override: Option<AppSettings>,
) -> Result<String, String> {
    let cfg = match settings_override {
        Some(s) => s,
        None => state.settings.lock().map_err(|e| e.to_string())?.clone(),
    };
    r2_sync::test_connection(&cfg).await
}

#[tauri::command]
async fn upload_font_to_cloud(
    state: State<'_, Arc<AppRuntime>>,
    font_id: String,
) -> Result<String, String> {
    let cfg = state.settings.lock().map_err(|e| e.to_string())?.clone();
    let font = state
        .db
        .get_font_by_id(&font_id)?
        .ok_or_else(|| "未找到字体".to_string())?;
    r2_sync::upload_single_font(&state.db, &cfg, &font).await
}

#[tauri::command]
async fn download_cloud_font(
    state: State<'_, Arc<AppRuntime>>,
    font_id: String,
) -> Result<String, String> {
    let cfg = state.settings.lock().map_err(|e| e.to_string())?.clone();
    let font = state
        .db
        .get_font_by_id(&font_id)?
        .ok_or_else(|| "未找到字体".to_string())?;
    r2_sync::download_font_from_cloud(&state.db, &cfg, &font).await
}

#[tauri::command]
async fn sync_cloud_library(
    state: State<'_, Arc<AppRuntime>>,
    include_system: Option<bool>,
) -> Result<SyncSummary, String> {
    let cfg = state.settings.lock().map_err(|e| e.to_string())?.clone();
    r2_sync::sync_all(&state.db, &cfg, include_system.unwrap_or(false)).await
}

#[tauri::command]
async fn resolve_and_install_fonts(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    names: Vec<String>,
    auto_download: Option<bool>,
    install_mode: Option<String>,
    sync_cloud_first: Option<bool>,
) -> Result<ResolveFontsReport, String> {
    let cfg = state.settings.lock().map_err(|e| e.to_string())?.clone();
    let report = r2_sync::resolve_and_install_fonts(
        &state.db,
        &state.activator,
        &cfg,
        names,
        auto_download.unwrap_or(true),
        install_mode.as_deref().unwrap_or("install"),
        sync_cloud_first.unwrap_or(true),
    )
    .await?;
    if report.downloaded > 0 || report.installed_or_activated > 0 {
        let _ = app.emit("library-updated", &report);
        let _ = state.ws_tx.send(
            serde_json::json!({ "event": "library_updated" }).to_string(),
        );
    }
    Ok(report)
}

pub(crate) fn reveal_in_explorer_impl(path: &str) -> Result<(), String> {
    let target = PathBuf::from(path);
    #[cfg(target_os = "windows")]
    {
        if target.exists() {
            std::process::Command::new("explorer.exe")
                .arg(format!("/select,{}", target.display()))
                .spawn()
                .map_err(|e| e.to_string())?;
        }
    }
    #[cfg(target_os = "macos")]
    {
        if target.exists() {
            std::process::Command::new("open")
                .args(["-R", path])
                .spawn()
                .map_err(|e| e.to_string())?;
        }
    }
    #[cfg(target_os = "linux")]
    {
        if let Some(parent) = target.parent() {
            let _ = std::process::Command::new("xdg-open").arg(parent).spawn();
        }
    }
    Ok(())
}

#[tauri::command]
async fn reveal_in_explorer(path: String) -> Result<(), String> {
    reveal_in_explorer_impl(&path)
}

#[tauri::command]
async fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !trimmed.starts_with("https://") && !trimmed.starts_with("http://") {
        return Err("Only http/https URLs are supported".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/c", "start", "", trimmed])
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn show_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        #[cfg(target_os = "windows")]
        {
            let _ = win.set_always_on_top(true);
            let _ = win.set_always_on_top(false);
        }
        let _ = win.set_focus();
    }
}

fn setup_tray(app: &AppHandle, runtime: Arc<AppRuntime>) -> tauri::Result<()> {
    let show_item = MenuItem::with_id(app, "show", "显示 ShibaFont", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "退出程序", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_item, &quit_item])?;

    let mut builder = TrayIconBuilder::new()
        .menu(&menu)
        .tooltip("ShibaFont - 字体管家");

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder
        .on_menu_event(move |app_handle, event| match event.id.as_ref() {
            "show" => {
                show_main_window(app_handle);
            }
            "quit" => {
                let auto_clean = runtime
                    .settings
                    .lock()
                    .map(|s| s.auto_deactivate_on_exit)
                    .unwrap_or(true);
                if auto_clean {
                    runtime.activator.deactivate_all();
                    let _ = runtime.db.reset_session_activations();
                }
                app_handle.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                show_main_window(app);
            }
        })
        .build(app)?;

    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let db = Arc::new(Database::open_default().expect("Failed to open ShibaFont database"));
    let _ = db.reset_session_activations();
    let settings = Arc::new(Mutex::new(db.load_settings()));
    let activator = Arc::new(SessionActivator::new_or_default());
    let tracker = TargetAppTracker::new();
    let (ws_tx, _) = broadcast::channel::<String>(64);

    let db_for_watch = db.clone();
    let ws_for_watch = ws_tx.clone();
    let settings_for_watch = settings.clone();
    let watcher = Arc::new(FolderWatcherManager::start(move || {
        let scan_sys = settings_for_watch
            .lock()
            .map(|s| s.scan_system_fonts)
            .unwrap_or(true);
        if let Ok(report) = scanner::scan_all_sources(&db_for_watch, scan_sys) {
            let _ = ws_for_watch.send(
                serde_json::json!({
                    "event": "library_updated",
                    "totalFonts": report.total_fonts,
                })
                .to_string(),
            );
        }
    }));

    let runtime = Arc::new(AppRuntime {
        db,
        activator,
        tracker,
        watcher,
        settings,
        api_info: Mutex::new(None),
        ws_tx,
    });
    sync_watcher_folders(&runtime);

    let runtime_setup = runtime.clone();
    let runtime_exit = runtime.clone();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app);
        }))
        .manage(runtime)
        .invoke_handler(tauri::generate_handler![
            query_fonts,
            get_font_stats,
            rescan_all_fonts,
            list_watched_folders,
            add_watched_folder,
            remove_watched_folder,
            rescan_folder,
            inspect_font_internals,
            import_dropped_paths,
            set_font_activated,
            set_font_favorite,
            set_font_tags,
            list_collections,
            create_collection,
            delete_collection,
            toggle_font_collection,
            get_target_app,
            apply_font,
            get_settings,
            save_settings,
            regenerate_api_token,
            get_api_server_info,
            test_cloud_connection,
            upload_font_to_cloud,
            download_cloud_font,
            sync_cloud_library,
            resolve_and_install_fonts,
            reveal_in_explorer,
            open_external_url,
        ])
        .setup(move |app| {
            let app_handle = app.handle().clone();
            let _ = setup_tray(&app_handle, runtime_setup.clone());
            show_main_window(&app_handle);

            // Start foreground target app tracker
            let app_for_tracker = app_handle.clone();
            let ws_for_tracker = runtime_setup.ws_tx.clone();
            runtime_setup.tracker.start_polling(move |info| {
                let _ = app_for_tracker.emit("target-app-changed", &info);
                let _ = ws_for_tracker.send(
                    serde_json::json!({
                        "event": "target_app_changed",
                        "target": info,
                    })
                    .to_string(),
                );
            });

            // Start local HTTP + WebSocket API server
            let rt_api = runtime_setup.clone();
            let app_for_api = app_handle.clone();
            tauri::async_runtime::spawn(async move {
                let (port, allow_lan) = {
                    let guard = rt_api.settings.lock().ok();
                    guard
                        .map(|s| (s.api_port, s.api_allow_lan))
                        .unwrap_or((17890, false))
                };
                let api_state = ApiState {
                    db: rt_api.db.clone(),
                    activator: rt_api.activator.clone(),
                    tracker: rt_api.tracker.clone(),
                    watcher: rt_api.watcher.clone(),
                    settings: rt_api.settings.clone(),
                    ws_tx: rt_api.ws_tx.clone(),
                };
                if let Ok(info) = start_local_api_server(api_state, port, allow_lan).await {
                    if let Ok(mut guard) = rt_api.api_info.lock() {
                        *guard = Some(info.clone());
                    }
                    let _ = app_for_api.emit("api-server-ready", &info);
                }
            });

            // Initial background scan if DB empty
            let rt_scan = runtime_setup.clone();
            let app_for_scan = app_handle.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let empty = rt_scan.db.get_stats().map(|s| s.total == 0).unwrap_or(true);
                if empty {
                    let scan_sys = rt_scan
                        .settings
                        .lock()
                        .map(|s| s.scan_system_fonts)
                        .unwrap_or(true);
                    if let Ok(report) = scanner::scan_all_sources(&rt_scan.db, scan_sys) {
                        let _ = app_for_scan.emit("library-updated", &report);
                    }
                }
            });

            Ok(())
        })
        .on_window_event(move |window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                // Hide to system tray cleanly on close, matching ShibaPlan
                if window.label() == "main" {
                    api.prevent_close();
                    let _ = window.hide();
                }
            } else if let WindowEvent::Destroyed = event {
                let auto_clean = runtime_exit
                    .settings
                    .lock()
                    .map(|s| s.auto_deactivate_on_exit)
                    .unwrap_or(true);
                if auto_clean {
                    runtime_exit.activator.deactivate_all();
                    let _ = runtime_exit.db.reset_session_activations();
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running ShibaFont");
}

trait ActivatorExt {
    fn new_or_default() -> Self;
}

impl ActivatorExt for SessionActivator {
    fn new_or_default() -> Self {
        Self::default()
    }
}
