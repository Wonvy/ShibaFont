mod activator;
mod app_bridge;
mod db;
mod doc_parser;
mod edge_dock;
mod font_matcher;
mod font_subset;
mod license_reference;
mod local_api;
mod logger;
mod migrator;
mod models;
mod ocr;
mod pinyin_index;
mod r2_sync;
mod scanner;
mod system_fonts;
mod webview_recovery;
#[cfg(target_os = "windows")]
mod win_com;

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

use activator::SessionActivator;
use app_bridge::TargetAppTracker;
use db::Database;
use edge_dock::EdgeDockManager;
use webview_recovery::WebviewRecoveryState;
use local_api::{start_local_api_server, ApiState};
use models::{
    ActiveAppFontsResult, AiHttpResult, ApiServerInfo, AppSettings, ApplyFontResult,
    BatchActivationReport, BatchCurateRequest, BatchRemoveFontsReport, CloudCacheStats,
    DocumentFontsResult, EdgeDockStateEvent,
    ExportPackReport, FontCollection, FontImageMatchReport, FontImageMatchRequest,
    FontMigrationBatchSummary, FontMigrationReport,
    FontMigrationRequest, FontMigrationRollbackReport, FontMigrationScanReport, FontQuery,
    FontRecord, FontStats, GlyphListResponse, ImportToFolderReport, LibraryAuditReport,
    MigrationTargetValidation, OcrConfig, OcrRequest, OcrResult, OcrStatus, PackageFontsReport,
    PendingCleanupReport, PublishPreviewSummary,
    ResolveFontsReport, ScanReport, SyncSummary, TargetAppInfo, TextCoverageResult, UnsyncSummary,
    WatchedFolder,
};
use scanner::FolderWatcherManager;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, State, WindowEvent,
};
use tokio::sync::broadcast;

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchOverviewSource {
    pub title: String,
    pub url: String,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchOverviewResult {
    /// "ok" | "blocked" | "empty" | "timeout" | "cancelled"
    pub status: String,
    /// "ai" | "snippet" | ""
    pub kind: String,
    pub text: String,
    #[serde(default)]
    pub sources: Vec<SearchOverviewSource>,
}

pub struct SearchOverviewState {
    pub active_req_id: AtomicU64,
    pub pending_tx: Mutex<Option<(u64, tokio::sync::oneshot::Sender<SearchOverviewResult>)>>,
    pub latest_card_payload: Mutex<Option<String>>,
}

impl SearchOverviewState {
    pub fn new() -> Self {
        Self {
            active_req_id: AtomicU64::new(0),
            pending_tx: Mutex::new(None),
            latest_card_payload: Mutex::new(None),
        }
    }
}

pub struct AppRuntime {
    pub db: Arc<Database>,
    pub activator: Arc<SessionActivator>,
    pub tracker: TargetAppTracker,
    pub watcher: Arc<FolderWatcherManager>,
    pub settings: Arc<Mutex<AppSettings>>,
    pub api_info: Mutex<Option<ApiServerInfo>>,
    pub ws_tx: broadcast::Sender<String>,
    pub cancel_flag: Arc<AtomicBool>,
    pub edge_dock: Arc<EdgeDockManager>,
    pub search_overview: Arc<SearchOverviewState>,
    pub webview_recovery: Arc<WebviewRecoveryState>,
    pub exit_cleaned: AtomicBool,
}

fn cleanup_session_on_exit(runtime: &AppRuntime) {
    runtime.webview_recovery.mark_exiting();
    if runtime.exit_cleaned.swap(true, Ordering::SeqCst) {
        return;
    }
    let auto_clean = runtime
        .settings
        .lock()
        .map(|s| s.auto_deactivate_on_exit)
        .unwrap_or(true);
    if auto_clean {
        runtime.activator.deactivate_all();
        let _ = runtime.db.reset_session_activations();
    }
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
async fn rescan_all_fonts(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
) -> Result<ScanReport, String> {
    let db = state.db.clone();
    let scan_sys = state
        .settings
        .lock()
        .map(|s| s.scan_system_fonts)
        .unwrap_or(true);
    state.cancel_flag.store(false, Ordering::SeqCst);
    let cancel = state.cancel_flag.clone();
    let app_ev = app.clone();
    let ws_ev = state.ws_tx.clone();
    let report = tokio::task::spawn_blocking(move || {
        scanner::scan_all_sources_with_progress(&db, scan_sys, &cancel, |ev| {
            let _ = app_ev.emit("task-progress", &ev);
            let _ = ws_ev.send(
                serde_json::json!({ "event": "task_progress", "progress": ev }).to_string(),
            );
        })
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
    let report = tokio::task::spawn_blocking(move || scanner::scan_single_folder(&db2, &fid, None))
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
    subfolder_path: Option<String>,
) -> Result<ScanReport, String> {
    let db = state.db.clone();
    let report = tokio::task::spawn_blocking(move || {
        scanner::scan_single_folder(&db, &folder_id, subfolder_path.as_deref())
    })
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
async fn import_fonts_to_folder(
    state: State<'_, Arc<AppRuntime>>,
    folder_id: String,
    paths: Vec<String>,
    target_dir: Option<String>,
) -> Result<ImportToFolderReport, String> {
    let db = state.db.clone();
    let watcher = state.watcher.clone();
    let report = tokio::task::spawn_blocking(move || {
        let rep = scanner::import_fonts_to_folder(
            &db,
            &watcher,
            &folder_id,
            target_dir.as_deref(),
            &paths,
        )?;
        let _ = r2_sync::apply_cached_license_registry_to_local(&db);
        Ok::<ImportToFolderReport, String>(rep)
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
    if activated {
        let existing = state
            .db
            .get_font_by_id(&font_id)?
            .ok_or_else(|| "未找到该字体".to_string())?;
        if !existing.is_installed && r2_sync::cloud_font_needs_download(&existing) {
            let cfg = state.settings.lock().map_err(|e| e.to_string())?.clone();
            r2_sync::download_font_from_cloud(&state.db, &cfg, &existing).await?;
        }
    }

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
async fn batch_set_fonts_activated(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    font_ids: Option<Vec<String>>,
    collection_id: Option<String>,
    folder_id: Option<String>,
    subfolder_path: Option<String>,
    activated: bool,
) -> Result<BatchActivationReport, String> {
    let db = state.db.clone();
    let activator = state.activator.clone();
    let report = tokio::task::spawn_blocking(move || -> Result<BatchActivationReport, String> {
        let fonts: Vec<FontRecord> = if let Some(ids) = font_ids {
            let mut out = Vec::with_capacity(ids.len());
            for id in ids {
                if let Ok(Some(f)) = db.get_font_by_id(&id) {
                    out.push(f);
                }
            }
            out
        } else if let Some(cid) = collection_id {
            db.query_fonts(&FontQuery {
                collection_id: Some(cid),
                limit: Some(20000),
                ..Default::default()
            })?
        } else if let Some(fid) = folder_id {
            let all = db.query_fonts(&FontQuery {
                folder_id: Some(fid),
                limit: Some(50000),
                ..Default::default()
            })?;
            if let Some(sub) = subfolder_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                all.into_iter()
                    .filter(|f| crate::db::path_is_same_or_under_dir(&f.file_path, sub))
                    .collect()
            } else {
                all
            }
        } else {
            Vec::new()
        };

        let total = fonts.len();
        let mut skipped_installed = 0usize;
        let mut skipped_cloud = 0usize;
        let mut eligible_ids = Vec::new();
        let mut eligible_paths = Vec::new();

        for f in fonts {
            if f.is_installed {
                skipped_installed += 1;
                continue;
            }
            if f.file_path.starts_with("cloud://")
                || f.file_path.starts_with("public://")
                || !PathBuf::from(&f.file_path).is_file()
            {
                skipped_cloud += 1;
                continue;
            }
            if f.is_activated == activated {
                continue;
            }
            eligible_ids.push(f.id);
            eligible_paths.push(f.file_path);
        }

        let (changed, failed) = if eligible_paths.is_empty() {
            (0, 0)
        } else if activated {
            activator.activate_batch(&eligible_paths)
        } else {
            activator.deactivate_batch(&eligible_paths)
        };

        if changed > 0 {
            let _ = db.set_fonts_activated_batch(&eligible_ids, activated);
        }

        Ok(BatchActivationReport {
            total,
            changed,
            skipped_installed,
            skipped_cloud,
            failed,
            activated,
        })
    })
    .await
    .map_err(|e| e.to_string())??;

    if report.changed > 0 {
        let _ = app.emit("library-updated", serde_json::json!({}));
        let _ = state
            .ws_tx
            .send(serde_json::json!({ "event": "library_updated" }).to_string());
    }
    Ok(report)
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
async fn set_fonts_license(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    font_ids: Vec<String>,
    license_tier: String,
    license_note: Option<String>,
    license_expires_at: Option<String>,
    apply_to_family: Option<bool>,
) -> Result<usize, String> {
    let db = state.db.clone();
    let count = tokio::task::spawn_blocking(move || {
        db.set_fonts_license(
            &font_ids,
            &license_tier,
            license_note.as_deref(),
            license_expires_at.as_deref(),
            apply_to_family.unwrap_or(false),
        )
    })
    .await
    .map_err(|e| e.to_string())??;
    let _ = app.emit("library-updated", serde_json::json!({ "updated": count }));
    let _ = state
        .ws_tx
        .send(serde_json::json!({ "event": "library_updated" }).to_string());
    Ok(count)
}

#[tauri::command]
async fn list_curation_history(
    state: State<'_, Arc<AppRuntime>>,
    limit: Option<usize>,
) -> Result<Vec<db::CurationHistoryEntry>, String> {
    let db = state.db.clone();
    let lim = limit.unwrap_or(50).clamp(1, 500);
    tokio::task::spawn_blocking(move || db.list_curation_history(lim))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn list_license_evidence(
    state: State<'_, Arc<AppRuntime>>,
) -> Result<Vec<db::LicenseEvidence>, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.list_license_evidence())
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn get_license_reference(ref_id: String) -> Option<license_reference::ReferenceDetail> {
    license_reference::detail_by_id(&ref_id)
}

#[tauri::command]
async fn save_license_evidence(
    state: State<'_, Arc<AppRuntime>>,
    evidence: db::LicenseEvidence,
) -> Result<(), String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.save_license_evidence(&evidence))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn undo_last_curation(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
) -> Result<serde_json::Value, String> {
    let db = state.db.clone();
    let res = tokio::task::spawn_blocking(move || db.undo_last_curation())
        .await
        .map_err(|e| e.to_string())??;
    let _ = app.emit("library-updated", serde_json::json!({}));
    let _ = state
        .ws_tx
        .send(serde_json::json!({ "event": "library_updated" }).to_string());
    Ok(match res {
        Some((action, restored)) => serde_json::json!({ "undone": true, "action": action, "restored": restored }),
        None => serde_json::json!({ "undone": false, "action": "", "restored": 0 }),
    })
}

#[tauri::command]
async fn batch_curate_fonts(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    request: BatchCurateRequest,
) -> Result<usize, String> {
    let db = state.db.clone();
    let count = tokio::task::spawn_blocking(move || db.batch_curate_fonts(&request))
        .await
        .map_err(|e| e.to_string())??;
    let _ = app.emit("library-updated", serde_json::json!({ "updated": count }));
    let _ = state
        .ws_tx
        .send(serde_json::json!({ "event": "library_updated" }).to_string());
    Ok(count)
}

#[tauri::command]
async fn set_folder_options(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    folder_id: String,
    name: Option<String>,
    default_license_tier: Option<String>,
    clear_default_license: Option<bool>,
    sync_to_cloud: Option<bool>,
    metadata_only: Option<bool>,
    default_style: Option<String>,
    clear_default_style: Option<bool>,
    default_brand: Option<String>,
    clear_default_brand: Option<bool>,
    default_tags: Option<Vec<String>>,
    apply_to_existing: Option<bool>,
) -> Result<WatchedFolder, String> {
    let db = state.db.clone();
    let folder = tokio::task::spawn_blocking(move || {
        let lic_param = if clear_default_license.unwrap_or(false) {
            Some(None)
        } else {
            default_license_tier.as_deref().map(Some)
        };
        let style_param = if clear_default_style.unwrap_or(false) {
            Some(None)
        } else {
            default_style.as_deref().map(Some)
        };
        let brand_param = if clear_default_brand.unwrap_or(false) {
            Some(None)
        } else {
            default_brand.as_deref().map(Some)
        };
        db.set_folder_options_full(
            &folder_id,
            name.as_deref(),
            lic_param,
            sync_to_cloud,
            metadata_only,
            style_param,
            brand_param,
            default_tags.as_deref(),
            apply_to_existing.unwrap_or(false),
        )
    })
    .await
    .map_err(|e| e.to_string())??;
    let _ = app.emit("library-updated", serde_json::json!({}));
    let _ = state
        .ws_tx
        .send(serde_json::json!({ "event": "library_updated" }).to_string());
    Ok(folder)
}

#[tauri::command]
async fn get_cloud_cache_stats(
    state: State<'_, Arc<AppRuntime>>,
) -> Result<CloudCacheStats, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.get_cloud_cache_stats())
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn clear_cloud_cache(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
) -> Result<CloudCacheStats, String> {
    let db = state.db.clone();
    let stats = tokio::task::spawn_blocking(move || db.clear_cloud_cache())
        .await
        .map_err(|e| e.to_string())??;
    let _ = app.emit("library-updated", serde_json::json!({}));
    let _ = state
        .ws_tx
        .send(serde_json::json!({ "event": "library_updated" }).to_string());
    Ok(stats)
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
async fn update_collection(
    state: State<'_, Arc<AppRuntime>>,
    collection_id: String,
    name: String,
    color: Option<String>,
) -> Result<FontCollection, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        db.update_collection(&collection_id, &name, color.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn set_collection_pinned(
    state: State<'_, Arc<AppRuntime>>,
    collection_id: String,
    pinned: bool,
) -> Result<FontCollection, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.set_collection_pinned(&collection_id, pinned))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn reorder_collections(
    state: State<'_, Arc<AppRuntime>>,
    ordered_ids: Vec<String>,
) -> Result<(), String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.reorder_collections(&ordered_ids))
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
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    font_id: String,
    target_override: Option<String>,
) -> Result<ApplyFontResult, String> {
    let mut font = state
        .db
        .get_font_by_id(&font_id)?
        .ok_or_else(|| "未找到该字体".to_string())?;
    let emit_stage = |handle: &AppHandle, stage: &str, target: Option<&str>| {
        let _ = handle.emit(
            "apply-font-progress",
            serde_json::json!({
                "fontId": &font_id,
                "stage": stage,
                "targetApp": target,
            }),
        );
    };
    if r2_sync::cloud_font_needs_download(&font) {
        emit_stage(&app, "downloading", target_override.as_deref());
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
    let font_label = font.display_name.clone();
    let app_for_progress = app.clone();
    let font_id_for_progress = font_id.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<ApplyFontResult, String> {
        app_bridge::apply_font_to_target_with_progress(
            &db,
            &activator,
            &tracker,
            &font,
            target_override.as_deref(),
            |stage, target| {
                let _ = app_for_progress.emit(
                    "apply-font-progress",
                    serde_json::json!({
                        "fontId": &font_id_for_progress,
                        "stage": stage,
                        "targetApp": target,
                    }),
                );
            },
        )
    })
    .await
    .map_err(|e| e.to_string())?;

    let res = match res {
        Ok(r) => {
            if r.ok {
                logger::info("apply", format!("Applied '{}' -> {} ({})", font_label, r.target_app, r.message));
            } else if r.message != "已被新的应用请求替代" {
                logger::warn("apply", format!("Apply '{}' -> {}: {}", font_label, r.target_app, r.message));
            }
            r
        }
        Err(err) => {
            logger::error("apply", format!("Apply '{}' failed: {}", font_label, err));
            return Err(err);
        }
    };

    if res.ok {
        let _ = state.ws_tx.send(
            serde_json::json!({
                "event": "font_applied",
                "fontId": font_id,
                "targetApp": res.target_app,
                "appliedFontName": res.applied_font_name,
            })
            .to_string(),
        );
    }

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
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    settings: AppSettings,
) -> Result<AppSettings, String> {
    if let Err(err) = apply_launch_at_startup(settings.launch_at_startup) {
        logger::warn("autostart", format!("Failed to update launch-at-startup: {}", err));
    }
    state.db.save_settings(&settings)?;
    if let Ok(mut guard) = state.settings.lock() {
        *guard = settings.clone();
    }
    state.edge_dock.set_enabled(&app, settings.edge_dock_hide);
    if !settings.public_catalog.enabled {
        let _ = state
            .db
            .prune_stale_public_fonts(&std::collections::HashSet::new());
        let _ = app.emit("library-updated", ());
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
async fn test_public_catalog(
    state: State<'_, Arc<AppRuntime>>,
    settings_override: Option<AppSettings>,
) -> Result<String, String> {
    let cfg = match settings_override {
        Some(s) => s,
        None => state.settings.lock().map_err(|e| e.to_string())?.clone(),
    };
    r2_sync::test_public_catalog_connection(&cfg.public_catalog).await
}

#[tauri::command]
async fn refresh_public_catalog_cache(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    settings_override: Option<AppSettings>,
) -> Result<String, String> {
    let cfg = match settings_override {
        Some(s) => s,
        None => state.settings.lock().map_err(|e| e.to_string())?.clone(),
    };
    let msg = r2_sync::refresh_public_catalog_cache(&state.db, &cfg).await?;
    let _ = app.emit("library-updated", ());
    Ok(msg)
}

#[tauri::command]
async fn publish_public_slim_index(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    settings_override: Option<AppSettings>,
) -> Result<String, String> {
    let cfg = match settings_override {
        Some(s) => s,
        None => state.settings.lock().map_err(|e| e.to_string())?.clone(),
    };
    state.cancel_flag.store(false, Ordering::SeqCst);
    let app_ev = app.clone();
    let ws_ev = state.ws_tx.clone();
    let msg = r2_sync::publish_public_slim_index_with_progress(
        &state.db,
        &cfg,
        state.cancel_flag.clone(),
        move |ev| {
            let _ = app_ev.emit("task-progress", &ev);
            let _ = ws_ev.send(
                serde_json::json!({ "event": "task_progress", "progress": ev }).to_string(),
            );
        },
    )
    .await?;
    let _ = app.emit("library-updated", serde_json::json!({}));
    Ok(msg)
}

#[tauri::command]
async fn get_publish_preview(
    state: State<'_, Arc<AppRuntime>>,
    settings_override: Option<AppSettings>,
) -> Result<PublishPreviewSummary, String> {
    let cfg = match settings_override {
        Some(s) => s,
        None => state.settings.lock().map_err(|e| e.to_string())?.clone(),
    };
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || r2_sync::compute_publish_preview(&db, &cfg))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn publish_license_registry(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    settings_override: Option<AppSettings>,
    only_verified: Option<bool>,
) -> Result<String, String> {
    let cfg = match settings_override {
        Some(s) => s,
        None => state.settings.lock().map_err(|e| e.to_string())?.clone(),
    };
    let msg =
        r2_sync::publish_license_registry(&state.db, &cfg, only_verified.unwrap_or(false)).await?;
    let _ = app.emit("library-updated", serde_json::json!({}));
    Ok(msg)
}

#[tauri::command]
async fn apply_cached_license_registry(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
) -> Result<usize, String> {
    let db = state.db.clone();
    let count = tokio::task::spawn_blocking(move || r2_sync::apply_cached_license_registry_to_local(&db))
        .await
        .map_err(|e| e.to_string())??;
    if count > 0 {
        let _ = app.emit("library-updated", serde_json::json!({}));
    }
    Ok(count)
}

#[tauri::command]
async fn upload_font_to_cloud(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    font_id: String,
) -> Result<String, String> {
    let cfg = state.settings.lock().map_err(|e| e.to_string())?.clone();
    let font = state
        .db
        .get_font_by_id(&font_id)?
        .ok_or_else(|| "未找到字体".to_string())?;
    let key = r2_sync::upload_single_font(&state.db, &cfg, &font).await?;
    let _ = app.emit("library-updated", serde_json::json!({}));
    Ok(key)
}

#[tauri::command]
async fn download_cloud_font(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    font_id: String,
) -> Result<String, String> {
    let cfg = state.settings.lock().map_err(|e| e.to_string())?.clone();
    let font = state
        .db
        .get_font_by_id(&font_id)?
        .ok_or_else(|| "未找到字体".to_string())?;
    let path = r2_sync::download_font_from_cloud(&state.db, &cfg, &font).await?;
    let _ = app.emit("library-updated", serde_json::json!({}));
    Ok(path)
}

#[tauri::command]
async fn sync_cloud_library(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    include_system: Option<bool>,
) -> Result<SyncSummary, String> {
    let cfg = state.settings.lock().map_err(|e| e.to_string())?.clone();
    state.cancel_flag.store(false, Ordering::SeqCst);
    let app_ev = app.clone();
    let ws_ev = state.ws_tx.clone();
    let summary = match r2_sync::sync_all_with_progress(
        &state.db,
        &cfg,
        include_system.unwrap_or(false),
        state.cancel_flag.clone(),
        move |ev| {
            let _ = app_ev.emit("task-progress", &ev);
            let _ = ws_ev.send(
                serde_json::json!({ "event": "task_progress", "progress": ev }).to_string(),
            );
        },
    )
    .await
    {
        Ok(s) => {
            logger::info(
                "cloud",
                format!(
                    "Cloud sync finished ({}): uploaded={}, downloaded_meta={}, skipped={}",
                    s.mode, s.uploaded, s.downloaded_meta, s.skipped
                ),
            );
            s
        }
        Err(err) => {
            logger::error("cloud", format!("Cloud sync failed: {}", err));
            return Err(err);
        }
    };
    let _ = app.emit("library-updated", &summary);
    let _ = state.ws_tx.send(
        serde_json::json!({ "event": "library_updated" }).to_string(),
    );
    Ok(summary)
}

#[tauri::command]
async fn sync_fonts_to_cloud(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    font_ids: Vec<String>,
) -> Result<SyncSummary, String> {
    let cfg = state.settings.lock().map_err(|e| e.to_string())?.clone();
    state.cancel_flag.store(false, Ordering::SeqCst);
    let app_ev = app.clone();
    let ws_ev = state.ws_tx.clone();
    let summary = r2_sync::sync_specific_fonts_with_progress(
        &state.db,
        &cfg,
        &font_ids,
        state.cancel_flag.clone(),
        move |ev| {
            let _ = app_ev.emit("task-progress", &ev);
            let _ = ws_ev.send(
                serde_json::json!({ "event": "task_progress", "progress": ev }).to_string(),
            );
        },
    )
    .await?;
    let _ = app.emit("library-updated", &summary);
    let _ = state.ws_tx.send(
        serde_json::json!({ "event": "library_updated" }).to_string(),
    );
    Ok(summary)
}

#[tauri::command]
async fn unsync_fonts_from_cloud(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    font_ids: Vec<String>,
    delete_remote: Option<bool>,
) -> Result<UnsyncSummary, String> {
    let cfg = state.settings.lock().map_err(|e| e.to_string())?.clone();
    state.cancel_flag.store(false, Ordering::SeqCst);
    let app_ev = app.clone();
    let ws_ev = state.ws_tx.clone();
    let summary = r2_sync::unsync_fonts_from_cloud_with_progress(
        &state.db,
        &cfg,
        &font_ids,
        delete_remote.unwrap_or(true),
        state.cancel_flag.clone(),
        move |ev| {
            let _ = app_ev.emit("task-progress", &ev);
            let _ = ws_ev.send(
                serde_json::json!({ "event": "task_progress", "progress": ev }).to_string(),
            );
        },
    )
    .await?;
    let _ = app.emit("library-updated", serde_json::json!({}));
    let _ = state.ws_tx.send(
        serde_json::json!({ "event": "library_updated" }).to_string(),
    );
    Ok(summary)
}

#[tauri::command]
async fn list_cloud_excluded_shas(
    state: State<'_, Arc<AppRuntime>>,
) -> Result<Vec<String>, String> {
    let cfg = state.settings.lock().map_err(|e| e.to_string())?.clone();
    r2_sync::refresh_local_exclusions_from_remote(&state.db, &cfg).await;
    state.db.list_cloud_excluded_shas()
}

#[tauri::command]
async fn sync_folder_to_cloud(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    folder_id: String,
) -> Result<SyncSummary, String> {
    let cfg = state.settings.lock().map_err(|e| e.to_string())?.clone();
    state.cancel_flag.store(false, Ordering::SeqCst);
    let app_ev = app.clone();
    let ws_ev = state.ws_tx.clone();
    let summary = r2_sync::sync_folder_with_progress(
        &state.db,
        &cfg,
        &folder_id,
        state.cancel_flag.clone(),
        move |ev| {
            let _ = app_ev.emit("task-progress", &ev);
            let _ = ws_ev.send(
                serde_json::json!({ "event": "task_progress", "progress": ev }).to_string(),
            );
        },
    )
    .await?;
    let _ = app.emit("library-updated", &summary);
    let _ = state.ws_tx.send(
        serde_json::json!({ "event": "library_updated" }).to_string(),
    );
    Ok(summary)
}

#[tauri::command]
async fn match_fonts_by_glyphs(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    request: FontImageMatchRequest,
) -> Result<FontImageMatchReport, String> {
    let had_deep_ids = request
        .deep_cloud_font_ids
        .as_ref()
        .is_some_and(|v| !v.is_empty());
    let cfg = state.settings.lock().map_err(|e| e.to_string())?.clone();
    let app_ev = app.clone();
    let ws_ev = state.ws_tx.clone();
    let on_progress = Arc::new(move |ev: font_matcher::ImageMatchProgressEvent| {
        let _ = app_ev.emit("image-match-progress", &ev);
        let _ = ws_ev.send(
            serde_json::json!({ "event": "image_match_progress", "progress": ev }).to_string(),
        );
    });
    let report =
        font_matcher::match_fonts_by_glyphs_with_progress(&state.db, &cfg, request, on_progress)
            .await?;
    if had_deep_ids {
        let _ = app.emit("library-updated", serde_json::json!({}));
    }
    Ok(report)
}

#[tauri::command]
async fn read_local_image_data_url(path: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || font_matcher::read_image_file_as_data_url(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn ocr_recognize_image(
    state: State<'_, Arc<AppRuntime>>,
    request: OcrRequest,
) -> Result<OcrResult, String> {
    let ocr_cfg = state.settings.lock().map_err(|e| e.to_string())?.ocr.clone();
    ocr::recognize_image(&ocr_cfg, request, Some(&state.db.data_dir)).await
}

#[tauri::command]
async fn ocr_get_status(state: State<'_, Arc<AppRuntime>>) -> Result<OcrStatus, String> {
    let ocr_cfg = state.settings.lock().map_err(|e| e.to_string())?.ocr.clone();
    let data_dir = state.db.data_dir.clone();
    tokio::task::spawn_blocking(move || ocr::get_ocr_status(&ocr_cfg, Some(&data_dir)))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ocr_test_http(config: OcrConfig) -> Result<String, String> {
    ocr::test_http_ocr(&config).await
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

#[tauri::command]
async fn extract_active_app_fonts(
    state: State<'_, Arc<AppRuntime>>,
    target_override: Option<String>,
) -> Result<ActiveAppFontsResult, String> {
    let db = state.db.clone();
    let tracker = state.tracker.clone();
    tokio::task::spawn_blocking(move || {
        app_bridge::extract_fonts_from_active_app(&db, &tracker, target_override.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn package_project_fonts(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    names: Vec<String>,
    project_dir: Option<String>,
    folder_name: Option<String>,
    document_name: Option<String>,
    app_label: Option<String>,
    auto_download: Option<bool>,
    sync_cloud_first: Option<bool>,
    skip_restricted: Option<bool>,
) -> Result<Option<PackageFontsReport>, String> {
    let target_project_dir = if let Some(dir) = project_dir
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
    {
        PathBuf::from(dir)
    } else {
        let app_clone = app.clone();
        let chosen = tokio::task::spawn_blocking(move || {
            use tauri_plugin_dialog::DialogExt;
            app_clone
                .dialog()
                .file()
                .set_title("选择字体打包保存位置（将在该目录下创建字体文件夹）")
                .blocking_pick_folder()
        })
        .await
        .map_err(|e| e.to_string())?;
        let Some(fp) = chosen else {
            return Ok(None);
        };
        fp.into_path().map_err(|e| e.to_string())?
    };

    let cfg = state.settings.lock().map_err(|e| e.to_string())?.clone();
    let report = r2_sync::package_fonts_to_folder(
        &state.db,
        &cfg,
        names,
        &target_project_dir,
        folder_name.as_deref(),
        document_name.as_deref(),
        app_label.as_deref(),
        auto_download.unwrap_or(true),
        sync_cloud_first.unwrap_or(true),
        skip_restricted.unwrap_or(false),
    )
    .await?;

    if report.downloaded_count > 0 {
        let _ = app.emit("library-updated", &report);
        let _ = state
            .ws_tx
            .send(serde_json::json!({ "event": "library_updated" }).to_string());
    }
    Ok(Some(report))
}

pub(crate) fn reveal_in_explorer_impl(path: &str) -> Result<(), String> {
    let target = PathBuf::from(path);
    #[cfg(target_os = "windows")]
    {
        if target.is_dir() {
            std::process::Command::new("explorer.exe")
                .arg(&target)
                .spawn()
                .map_err(|e| e.to_string())?;
        } else if target.exists() {
            std::process::Command::new("explorer.exe")
                .arg(format!("/select,{}", target.display()))
                .spawn()
                .map_err(|e| e.to_string())?;
        }
    }
    #[cfg(target_os = "macos")]
    {
        if target.is_dir() {
            std::process::Command::new("open")
                .arg(path)
                .spawn()
                .map_err(|e| e.to_string())?;
        } else if target.exists() {
            std::process::Command::new("open")
                .args(["-R", path])
                .spawn()
                .map_err(|e| e.to_string())?;
        }
    }
    #[cfg(target_os = "linux")]
    {
        if target.is_dir() {
            let _ = std::process::Command::new("xdg-open").arg(&target).spawn();
        } else if let Some(parent) = target.parent() {
            let _ = std::process::Command::new("xdg-open").arg(parent).spawn();
        }
    }
    Ok(())
}

/// Shows a native "Save as" dialog and writes text there. The path is chosen by the
/// user in the dialog, never passed in by the page. Returns None when cancelled.
#[tauri::command]
async fn save_text_file(
    app: AppHandle,
    default_name: String,
    contents: String,
) -> Result<Option<String>, String> {
    let safe_name: String = default_name
        .chars()
        .map(|c| if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') { '_' } else { c })
        .collect();
    let ext = std::path::Path::new(&safe_name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("txt")
        .to_lowercase();
    let app_clone = app.clone();
    let chosen = tokio::task::spawn_blocking(move || {
        use tauri_plugin_dialog::DialogExt;
        app_clone
            .dialog()
            .file()
            .set_file_name(&safe_name)
            .add_filter(ext.to_uppercase(), &[ext.as_str()])
            .blocking_save_file()
    })
    .await
    .map_err(|e| e.to_string())?;
    let Some(fp) = chosen else {
        return Ok(None);
    };
    let path = fp.into_path().map_err(|e| e.to_string())?;
    let target = path.clone();
    tokio::task::spawn_blocking(move || std::fs::write(&target, contents.as_bytes()))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("写入 {} 失败: {}", path.display(), e))?;
    Ok(Some(path.to_string_lossy().to_string()))
}

#[tauri::command]
async fn reveal_in_explorer(path: String) -> Result<(), String> {
    reveal_in_explorer_impl(&path)
}

pub(crate) fn copy_files_to_clipboard_impl(paths: &[String]) -> Result<usize, String> {
    let mut valid_paths: Vec<String> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for raw in paths {
        let trimmed = raw.trim();
        if trimmed.is_empty()
            || trimmed.starts_with("cloud://")
            || trimmed.starts_with("public://")
            || trimmed.starts_with("blob:")
        {
            continue;
        }
        let p = PathBuf::from(trimmed);
        if !p.is_file() {
            continue;
        }
        let abs = std::fs::canonicalize(&p).unwrap_or(p);
        let mut s = abs.to_string_lossy().to_string();
        #[cfg(target_os = "windows")]
        {
            if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
                s = format!(r"\\{}", rest);
            } else if let Some(rest) = s.strip_prefix(r"\\?\") {
                s = rest.to_string();
            }
        }
        if seen.insert(s.clone()) {
            valid_paths.push(s);
        }
    }

    if valid_paths.is_empty() {
        return Err("没有可复制的本地字体文件".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Foundation::GlobalFree;
        use windows_sys::Win32::System::DataExchange::{
            CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData,
        };
        use windows_sys::Win32::System::Memory::{
            GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE, GMEM_ZEROINIT,
        };

        const CF_HDROP: u32 = 15;

        #[repr(C)]
        struct DropFiles {
            p_files: u32,
            pt_x: i32,
            pt_y: i32,
            f_nc: i32,
            f_wide: i32,
        }

        let mut wide_chars: Vec<u16> = Vec::new();
        for p in &valid_paths {
            wide_chars.extend(OsStr::new(p).encode_wide());
            wide_chars.push(0);
        }
        wide_chars.push(0); // double-null terminator

        let header_size = std::mem::size_of::<DropFiles>();
        let total_bytes = header_size + wide_chars.len() * std::mem::size_of::<u16>();

        unsafe {
            let hmem = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, total_bytes);
            if hmem.is_null() {
                return Err("分配剪贴板内存失败".to_string());
            }
            let ptr = GlobalLock(hmem) as *mut u8;
            if ptr.is_null() {
                GlobalFree(hmem);
                return Err("锁定剪贴板内存失败".to_string());
            }
            let header = DropFiles {
                p_files: header_size as u32,
                pt_x: 0,
                pt_y: 0,
                f_nc: 0,
                f_wide: 1,
            };
            std::ptr::copy_nonoverlapping(
                &header as *const DropFiles as *const u8,
                ptr,
                header_size,
            );
            std::ptr::copy_nonoverlapping(
                wide_chars.as_ptr() as *const u8,
                ptr.add(header_size),
                wide_chars.len() * std::mem::size_of::<u16>(),
            );
            GlobalUnlock(hmem);

            if OpenClipboard(std::ptr::null_mut()) == 0 {
                GlobalFree(hmem);
                return Err("打开系统剪贴板失败，请稍后重试".to_string());
            }
            EmptyClipboard();
            let set_res = SetClipboardData(CF_HDROP, hmem);
            CloseClipboard();
            if set_res.is_null() {
                GlobalFree(hmem);
                return Err("写入剪贴板失败".to_string());
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        let mut script = String::from("use framework \"AppKit\"\nset pb to current application's NSPasteboard's generalPasteboard()\npb's clearContents()\nset urls to current application's NSMutableArray's array()\n");
        for p in &valid_paths {
            let escaped = p.replace('\\', "\\\\").replace('"', "\\\"");
            script.push_str(&format!(
                "urls's addObject:(current application's NSURL's fileURLWithPath:\"{}\")\n",
                escaped
            ));
        }
        script.push_str("pb's writeObjects:urls\n");
        let status = std::process::Command::new("osascript")
            .arg("-e")
            .arg(&script)
            .status()
            .map_err(|e| format!("复制文件到剪贴板失败: {}", e))?;
        if !status.success() {
            return Err("写入 macOS 剪贴板失败".to_string());
        }
    }

    #[cfg(target_os = "linux")]
    {
        use std::io::Write;
        let uri_list = valid_paths
            .iter()
            .map(|p| format!("file://{}", p))
            .collect::<Vec<_>>()
            .join("\r\n");
        let mut child = std::process::Command::new("xclip")
            .args(["-selection", "clipboard", "-t", "text/uri-list"])
            .stdin(std::process::Stdio::piped())
            .spawn()
            .map_err(|e| format!("复制文件到剪贴板失败 (需要 xclip): {}", e))?;
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(uri_list.as_bytes());
        }
        let _ = child.wait();
    }

    logger::info(
        "clipboard",
        format!("Copied {} font file(s) to OS clipboard", valid_paths.len()),
    );
    Ok(valid_paths.len())
}

#[tauri::command]
async fn copy_font_files_to_clipboard(paths: Vec<String>) -> Result<usize, String> {
    tokio::task::spawn_blocking(move || copy_files_to_clipboard_impl(&paths))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_app_logs(
    limit: Option<usize>,
    level: Option<String>,
) -> Result<logger::AppLogsResponse, String> {
    Ok(logger::get_logs(limit, level.as_deref()))
}

#[tauri::command]
async fn clear_app_logs() -> Result<(), String> {
    logger::clear_logs()
}

#[tauri::command]
async fn append_app_log(level: String, scope: String, message: String) -> Result<(), String> {
    logger::log(&level, &scope, message);
    Ok(())
}

#[tauri::command]
async fn open_logs_folder() -> Result<(), String> {
    let path = logger::log_file_path().ok_or_else(|| "日志目录尚未初始化".to_string())?;
    if path.exists() {
        reveal_in_explorer_impl(&path.to_string_lossy())
    } else if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
        reveal_in_explorer_impl(&parent.to_string_lossy())
    } else {
        Err("无法定位日志目录".to_string())
    }
}

#[tauri::command]
async fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !trimmed.starts_with("https://")
        && !trimmed.starts_with("http://")
        && !trimmed.starts_with("mailto:")
    {
        return Err("Only http/https/mailto URLs are supported".to_string());
    }
    // Callers percent-encode their URLs; anything that could split or quote an
    // argument is refused rather than passed on.
    if trimmed
        .chars()
        .any(|c| c.is_whitespace() || c.is_control() || c == '"')
    {
        return Err("Invalid URL".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        // Not `cmd /c start`: cmd treats `&` (query strings, mailto bodies) as a
        // command separator, and a console program flashes a console window.
        // FileProtocolHandler hands the URL to its default app.
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        std::process::Command::new("rundll32")
            .creation_flags(CREATE_NO_WINDOW)
            .args(["url.dll,FileProtocolHandler", trimmed])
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

/// Height of the search window's own top bar (logical px).
const SEARCH_BAR_HEIGHT: f64 = 40.0;
/// Page inset on the left / right / bottom, left uncovered so the frameless window's
/// edges stay grabbable for resizing.
const SEARCH_EDGE: f64 = 3.0;

const SEARCH_OVERVIEW_LABEL: &str = "search-overview-bg";
const SEARCH_OVERVIEW_CARD_LABEL: &str = "search-overview-card";
const SEARCH_OVERVIEW_TITLE_PREFIX: &str = "__SF_OV__:";

fn build_overview_extractor_script(req_id: u64) -> String {
    format!(
        r##"(function() {{
  if (window !== window.top) return;

  // Spoof foreground visibility so search engines do not defer or skip AI Overview streaming
  // when loaded inside our hidden background webview.
  try {{
    Object.defineProperty(document, "hidden", {{ get: function() {{ return false; }}, configurable: true }});
    Object.defineProperty(document, "visibilityState", {{ get: function() {{ return "visible"; }}, configurable: true }});
    document.hasFocus = function() {{ return true; }};
  }} catch (e) {{}}

  var REQ_ID = {req_id};
  var PREFIX = "__SF_OV__:";
  var done = false;
  var startedAt = Date.now();
  var lastAiText = "";
  var lastAiResult = null;
  var stableTicks = 0;
  var sawAiHeader = false;

  var AI_HEADER_RE = /^(?:AI\s*Overview|AI\s*概览|AI\s*摘要|AI\s*回答|AI\s*总结|智能回答|Copilot\s*(?:Search|Answer)?|Bing\s*AI|Search\s*with\s*AI)\b/i;
  var NOISE_LINE_RE = /^(?:AI\s*Overview|AI\s*概览|AI\s*摘要|AI\s*回答|Copilot|生成式\s*AI.*|Generative\s*AI\s*is\s*experimental.*|Learn\s*more|了解更多|显示更多|收起|展开|复制|Copy|Share|反馈|Feedback)$/i;

  function emit(payload) {{
    if (done) return;
    done = true;
    try {{
      payload.reqId = REQ_ID;
      document.title = PREFIX + JSON.stringify(payload);
    }} catch (e) {{}}
  }}

  function cleanText(raw, maxLen) {{
    if (!raw) return "";
    var s = String(raw)
      .replace(/\r/g, "")
      .replace(/\u00a0/g, " ")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n[ \t]+/g, "\n")
      .replace(/\n{{3,}}/g, "\n\n")
      .replace(/[ \t]{{2,}}/g, " ")
      .trim();
    if (maxLen && s.length > maxLen) {{
      s = s.slice(0, maxLen).trim() + "…";
    }}
    return s;
  }}

  function postProcessAiText(raw) {{
    var lines = String(raw || "").replace(/\r/g, "").split("\n");
    var kept = [];
    for (var i = 0; i < lines.length; i++) {{
      var line = lines[i].replace(/[ \t]{{2,}}/g, " ").trim();
      if (!line) {{
        if (kept.length > 0 && kept[kept.length - 1] !== "") kept.push("");
        continue;
      }}
      if (NOISE_LINE_RE.test(line)) continue;
      // Drop isolated citation badge counters like "+1", "+2", "1", "[1]"
      if (/^(?:\+\d+|\[\d+\]|\d+)$/.test(line)) continue;
      kept.push(line);
    }}
    return cleanText(kept.join("\n"), 1400);
  }}

  function isBlockedPage() {{
    var href = (location.href || "").toLowerCase();
    if (
      href.indexOf("/sorry/") !== -1 ||
      href.indexOf("wappass.baidu.com") !== -1 ||
      href.indexOf("captcha") !== -1
    ) return true;
    if (
      document.querySelector(
        'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], #captcha-form, form[action*="/sorry/"]'
      )
    ) return true;
    var bodyTxt = ((document.body && document.body.innerText) || "").slice(0, 600).toLowerCase();
    if (
      bodyTxt.indexOf("unusual traffic") !== -1 ||
      bodyTxt.indexOf("verify you are human") !== -1 ||
      bodyTxt.indexOf("安全验证") !== -1 ||
      bodyTxt.indexOf("人机验证") !== -1
    ) return true;
    return false;
  }}

  function walkElementsDeep(root, visitor) {{
    if (!root) return;
    var stack = [root];
    var visited = 0;
    while (stack.length > 0 && visited < 6000) {{
      var cur = stack.pop();
      visited++;
      if (cur.nodeType === 1) {{
        if (visitor(cur) === false) return;
        if (cur.shadowRoot) stack.push(cur.shadowRoot);
      }}
      var children = cur.children;
      if (children) {{
        for (var i = children.length - 1; i >= 0; i--) {{
          stack.push(children[i]);
        }}
      }}
    }}
  }}

  function isHiddenEl(el) {{
    try {{
      if (el.getAttribute && el.getAttribute("aria-hidden") === "true") return true;
      var st = window.getComputedStyle(el);
      if (st && (st.display === "none" || st.visibility === "hidden")) return true;
    }} catch (e) {{}}
    return false;
  }}

  function serializeStructured(node, out) {{
    if (!node) return;
    if (node.nodeType === 3) {{
      var t = node.nodeValue || "";
      if (t.trim()) out.push(t.replace(/\s+/g, " "));
      return;
    }}
    if (node.nodeType !== 1 && node.nodeType !== 11) return;
    if (node.nodeType === 1) {{
      var tag = (node.tagName || "").toUpperCase();
      if (
        tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT" ||
        tag === "SVG" || tag === "NAV" || tag === "FOOTER" ||
        tag === "FORM" || tag === "INPUT" || tag === "TEXTAREA"
      ) return;
      if (isHiddenEl(node)) return;
      // Skip compact UI controls / feedback / inline citation pill buttons
      if (tag === "BUTTON") {{
        var bt = (node.textContent || "").trim();
        if (bt.length < 28) return;
      }}
      var cls = typeof node.className === "string" ? node.className.toLowerCase() : "";
      if (
        cls.indexOf("feedback") !== -1 ||
        cls.indexOf("disclaimer") !== -1 ||
        cls.indexOf("attribution") !== -1 ||
        cls.indexOf("citation") !== -1 ||
        cls.indexOf("ac_cit") !== -1 ||
        cls.indexOf("b_footnote") !== -1
      ) return;

      if (tag === "BR") {{
        out.push("\n");
        return;
      }}
      var isHeading = tag === "H1" || tag === "H2" || tag === "H3" || tag === "H4";
      var isListItem = tag === "LI";
      var isBlock = isHeading || tag === "P" || tag === "DIV" || tag === "SECTION" || tag === "ARTICLE" || tag === "UL" || tag === "OL";
      if (isHeading) out.push("\n\n");
      else if (isListItem) out.push("\n• ");
      else if (isBlock) out.push("\n");

      if (node.shadowRoot) {{
        serializeStructured(node.shadowRoot, out);
      }}
      var kids = node.childNodes;
      for (var i = 0; i < kids.length; i++) {{
        serializeStructured(kids[i], out);
      }}
      if (isHeading) out.push("\n");
      else if (isBlock || isListItem) out.push("\n");
      return;
    }}
    // DocumentFragment / ShadowRoot
    var sKids = node.childNodes;
    for (var j = 0; j < sKids.length; j++) {{
      serializeStructured(sKids[j], out);
    }}
  }}

  function extractFromNode(el) {{
    if (!el) return "";
    var chunks = [];
    serializeStructured(el, chunks);
    return postProcessAiText(chunks.join(""));
  }}

  function collectSourcesDeep(root, limit) {{
    var out = [];
    var seen = {{}};
    if (!root) return out;
    walkElementsDeep(root, function(el) {{
      if (out.length >= limit) return false;
      if (el.tagName !== "A" || !el.href) return;
      var href = el.href || "";
      if (!/^https?:\/\//i.test(href)) return;
      if (/google\.com\/(search|url|preferences)|bing\.com\/(search|ck\/a|aclick|copilot)|baidu\.com\/s\?|microsoft\.com\/.*privacy/i.test(href)) return;
      if (seen[href]) return;
      var label = cleanText(el.innerText || el.textContent || el.getAttribute("aria-label") || "", 48);
      label = label.replace(/\s*\+\d+$/, "").trim();
      if (!label || label.length < 2 || /^\d+$/.test(label)) {{
        try {{ label = new URL(href).hostname.replace(/^www\./, ""); }} catch (_) {{ return; }}
      }}
      seen[href] = true;
      out.push({{ title: label, url: href }});
    }});
    return out;
  }}

  function isOrganicContainer(el) {{
    if (!el || !el.tagName) return true;
    var tag = el.tagName.toUpperCase();
    if (tag === "BODY" || tag === "HTML" || tag === "MAIN") return true;
    var id = (el.id || "").toLowerCase();
    if (id === "b_results" || id === "b_content" || id === "rso" || id === "search" || id === "center_col" || id === "content_left" || id === "rcnt") return true;
    if (el.querySelector && el.querySelector("li.b_algo, #rso, #b_results > li.b_algo")) return true;
    return false;
  }}

  function parentAcrossShadow(el) {{
    if (!el) return null;
    if (el.parentElement) return el.parentElement;
    if (el.getRootNode) {{
      var rn = el.getRootNode();
      if (rn && rn.host) return rn.host;
    }}
    return null;
  }}

  function findAiByHeaderAnchor() {{
    var headerMatches = [];
    walkElementsDeep(document.body, function(el) {{
      if (isHiddenEl(el)) return;
      // Only check leaf-ish elements so we start right at the "AI Overview" label
      if (el.children && el.children.length > 3) return;
      var txt = (el.textContent || "").replace(/\s+/g, " ").trim();
      if (txt.length < 4 || txt.length > 42) return;
      if (AI_HEADER_RE.test(txt)) {{
        headerMatches.push(el);
      }}
    }});

    if (headerMatches.length === 0) return null;
    sawAiHeader = true;

    for (var i = 0; i < headerMatches.length; i++) {{
      var cur = headerMatches[i];
      var bestCard = null;
      var bestText = "";
      for (var hop = 0; hop < 10; hop++) {{
        cur = parentAcrossShadow(cur);
        if (!cur || isOrganicContainer(cur)) break;
        var text = extractFromNode(cur);
        if (text.length >= 40 && text.length <= 6000) {{
          bestCard = cur;
          bestText = text;
        }}
      }}
      if (bestCard && bestText.length >= 40) {{
        return {{ text: bestText, sources: collectSourcesDeep(bestCard, 4) }};
      }}
    }}
    return null;
  }}

  function findAiOverview() {{
    // Pass 1: Label-anchored discovery (works across Bing/Google/Baidu even when classes change)
    var byHeader = findAiByHeaderAnchor();
    if (byHeader) return byHeader;

    // Pass 2: Known AI Overview CSS selectors across light DOM + Shadow DOM
    var host = (location.hostname || "").toLowerCase();
    var selectors = [];
    if (host.indexOf("google.") !== -1) {{
      selectors = [
        "[data-mcpr]",
        ".M8OgIe .WaaZC",
        ".M8OgIe",
        ".LT6RMe",
        ".YzCcne",
        ".pWvJNd",
        "[jsname='yEVEwb']",
        "[data-attrid='wa:/description']",
        ".hgKElc",
        ".LGOjhe"
      ];
    }} else if (host.indexOf("bing.") !== -1) {{
      selectors = [
        "#b_copilot_search",
        "[id*='copilot_search']",
        "[id*='genserp']",
        "[data-tag*='Copilot']",
        ".gs_cit_cont",
        ".gs_ans",
        ".gs_c",
        ".b_cs_answer",
        "[class*='aioverview']",
        "[class*='ai_overview']",
        "[class*='genserp']",
        "#b_results .b_ans [class*='copilot']",
        "#b_results .gs_cit",
        "#b_results .b_ans.b_topborder .b_paractl",
        "#b_results .b_ans .b_wpt_bl",
        "#b_results .b_ans .rwrl",
        "#b_results .qna-mf"
      ];
    }} else if (host.indexOf("baidu.") !== -1) {{
      selectors = [
        "[class*='ai-summary']",
        "[class*='cos-ai']",
        "[class*='dqa-']",
        "[tpl*='ai'] .c-abstract",
        "[tpl*='ai']",
        "[data-module='ai']"
      ];
    }} else {{
      selectors = [
        "[data-testid='ai-chat']",
        "[class*='duckassist']",
        ".module--about"
      ];
    }}

    var roots = [document];
    walkElementsDeep(document.body, function(el) {{
      if (el.shadowRoot) roots.push(el.shadowRoot);
    }});

    for (var i = 0; i < selectors.length; i++) {{
      for (var r = 0; r < roots.length; r++) {{
        var nodes;
        try {{ nodes = roots[r].querySelectorAll(selectors[i]); }} catch (e) {{ continue; }}
        for (var j = 0; j < nodes.length; j++) {{
          if (isOrganicContainer(nodes[j])) continue;
          var text = extractFromNode(nodes[j]);
          if (text && text.length >= 40) {{
            return {{ text: text, sources: collectSourcesDeep(nodes[j], 4) }};
          }}
        }}
      }}
    }}
    return null;
  }}

  function findOrganicSnippets() {{
    var host = (location.hostname || "").toLowerCase();
    var itemSelectors = [];
    if (host.indexOf("google.") !== -1) {{
      itemSelectors = ["#search .g", "#rso .MjjYud"];
    }} else if (host.indexOf("bing.") !== -1) {{
      itemSelectors = ["#b_results li.b_algo"];
    }} else if (host.indexOf("baidu.") !== -1) {{
      itemSelectors = ["#content_left .result, #content_left .c-container"];
    }} else {{
      itemSelectors = ["article[data-testid='result']", ".result"];
    }}

    var lines = [];
    var sources = [];
    var seenHref = {{}};
    for (var s = 0; s < itemSelectors.length && lines.length < 3; s++) {{
      var items = document.querySelectorAll(itemSelectors[s]);
      for (var i = 0; i < items.length && lines.length < 3; i++) {{
        var item = items[i];
        var h = item.querySelector("h2, h3");
        var a = (h && h.querySelector("a[href]")) || item.querySelector("a[href]");
        var p = item.querySelector(".b_caption p, .VwiC3b, .c-abstract, [data-testid='result-snippet'], p");
        var title = cleanText(h ? h.innerText : (a ? a.innerText : ""), 70);
        var desc = cleanText(p ? p.innerText : "", 200);
        if (!desc || desc.length < 16) continue;
        lines.push((title ? title + "：" : "") + desc);
        if (a && /^https?:\/\//i.test(a.href || "") && !seenHref[a.href]) {{
          seenHref[a.href] = true;
          sources.push({{ title: title || a.hostname, url: a.href }});
        }}
      }}
    }}
    if (lines.length === 0) return null;
    return {{ text: cleanText(lines.join("\n\n"), 900), sources: sources.slice(0, 3) }};
  }}

  var timer = setInterval(function() {{
    if (done) {{ clearInterval(timer); return; }}
    var elapsed = Date.now() - startedAt;

    if (isBlockedPage()) {{
      clearInterval(timer);
      emit({{ status: "blocked", kind: "", text: "", sources: [] }});
      return;
    }}

    var ai = findAiOverview();
    if (ai) {{
      lastAiResult = ai;
      if (ai.text === lastAiText && ai.text.length >= 40) {{
        stableTicks++;
      }} else {{
        lastAiText = ai.text;
        stableTicks = 0;
      }}
      // Wait for ~750ms of stability so streamed AI Overview bullets finish rendering
      if (stableTicks >= 3 || elapsed >= 9500) {{
        clearInterval(timer);
        emit({{ status: "ok", kind: "ai", text: ai.text, sources: ai.sources }});
        return;
      }}
      return;
    }}

    // Give AI Overview plenty of time to stream in before falling back to organic snippets
    var fallbackWait = sawAiHeader ? 10500 : 6500;
    if (elapsed >= fallbackWait && document.readyState !== "loading") {{
      clearInterval(timer);
      if (lastAiResult && lastAiResult.text.length >= 24) {{
        emit({{ status: "ok", kind: "ai", text: lastAiResult.text, sources: lastAiResult.sources }});
        return;
      }}
      var snip = findOrganicSnippets();
      if (snip) {{
        emit({{ status: "ok", kind: "snippet", text: snip.text, sources: snip.sources }});
      }} else {{
        emit({{ status: "empty", kind: "", text: "", sources: [] }});
      }}
      return;
    }}

    if (elapsed >= 11500) {{
      clearInterval(timer);
      if (lastAiResult && lastAiResult.text.length >= 24) {{
        emit({{ status: "ok", kind: "ai", text: lastAiResult.text, sources: lastAiResult.sources }});
        return;
      }}
      var lastSnip = findOrganicSnippets();
      if (lastSnip) {{
        emit({{ status: "ok", kind: "snippet", text: lastSnip.text, sources: lastSnip.sources }});
      }} else {{
        emit({{ status: "empty", kind: "", text: "", sources: [] }});
      }}
    }}
  }}, 250);
}})();"##
    )
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawOverviewTitlePayload {
    req_id: u64,
    status: String,
    #[serde(default)]
    kind: String,
    #[serde(default)]
    text: String,
    #[serde(default)]
    sources: Vec<SearchOverviewSource>,
}

/// Fetches a search page's AI overview / top summary inside a hidden background webview
/// so hovering a search icon shows a quick inline popover without popping up a visible window.
#[tauri::command]
async fn fetch_search_overview(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    url: String,
) -> Result<SearchOverviewResult, String> {
    let target: tauri::Url = url.trim().parse().map_err(|_| "Invalid URL".to_string())?;
    if target.scheme() != "https" && target.scheme() != "http" {
        return Err("Only http/https URLs are supported".to_string());
    }

    let req_id = state
        .search_overview
        .active_req_id
        .fetch_add(1, Ordering::SeqCst)
        + 1;

    let (tx, rx) = tokio::sync::oneshot::channel::<SearchOverviewResult>();
    if let Ok(mut guard) = state.search_overview.pending_tx.lock() {
        if let Some((_, old_tx)) = guard.take() {
            let _ = old_tx.send(SearchOverviewResult {
                status: "cancelled".to_string(),
                kind: String::new(),
                text: String::new(),
                sources: Vec::new(),
            });
        }
        *guard = Some((req_id, tx));
    }

    if let Some(existing) = app.get_webview_window(SEARCH_OVERVIEW_LABEL) {
        let _ = existing.destroy();
    }

    let overview_state = state.search_overview.clone();
    let script = build_overview_extractor_script(req_id);
    let win = tauri::WebviewWindowBuilder::new(
        &app,
        SEARCH_OVERVIEW_LABEL,
        tauri::WebviewUrl::External(target),
    )
    .title("ShibaFont Background Overview")
    .inner_size(1160.0, 860.0)
    .visible(false)
    .skip_taskbar(true)
    .decorations(false)
    .focused(false)
    .initialization_script(&script)
    .on_document_title_changed(move |window, title| {
        if let Some(json_str) = title.strip_prefix(SEARCH_OVERVIEW_TITLE_PREFIX) {
            if let Ok(parsed) = serde_json::from_str::<RawOverviewTitlePayload>(json_str) {
                if parsed.req_id == overview_state.active_req_id.load(Ordering::SeqCst) {
                    if let Ok(mut guard) = overview_state.pending_tx.lock() {
                        if let Some((id, sender)) = guard.take() {
                            if id == parsed.req_id {
                                let _ = sender.send(SearchOverviewResult {
                                    status: parsed.status,
                                    kind: parsed.kind,
                                    text: parsed.text,
                                    sources: parsed.sources,
                                });
                            } else {
                                *guard = Some((id, sender));
                            }
                        }
                    }
                    let _ = window.destroy();
                }
            }
        }
    })
    .build()
    .map_err(|e| e.to_string())?;

    let result = match tokio::time::timeout(std::time::Duration::from_secs(13), rx).await {
        Ok(Ok(res)) => res,
        Ok(Err(_)) => SearchOverviewResult {
            status: "cancelled".to_string(),
            kind: String::new(),
            text: String::new(),
            sources: Vec::new(),
        },
        Err(_) => SearchOverviewResult {
            status: "timeout".to_string(),
            kind: String::new(),
            text: String::new(),
            sources: Vec::new(),
        },
    };

    if state.search_overview.active_req_id.load(Ordering::SeqCst) == req_id {
        if let Ok(mut guard) = state.search_overview.pending_tx.lock() {
            if guard.as_ref().map(|(id, _)| *id) == Some(req_id) {
                guard.take();
            }
        }
        let _ = win.destroy();
    }

    Ok(result)
}

#[tauri::command]
async fn cancel_search_overview(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
) -> Result<(), String> {
    state
        .search_overview
        .active_req_id
        .fetch_add(1, Ordering::SeqCst);
    if let Ok(mut guard) = state.search_overview.pending_tx.lock() {
        if let Some((_, old_tx)) = guard.take() {
            let _ = old_tx.send(SearchOverviewResult {
                status: "cancelled".to_string(),
                kind: String::new(),
                text: String::new(),
                sources: Vec::new(),
            });
        }
    }
    if let Some(existing) = app.get_webview_window(SEARCH_OVERVIEW_LABEL) {
        let _ = existing.destroy();
    }
    Ok(())
}

/// Shows or updates the reusable frameless AI Overview side card window positioned to the right
/// of the main window, without stealing focus.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn show_search_overview_card(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    theme: String,
    payload_json: String,
) -> Result<(), String> {
    if let Ok(mut guard) = state.search_overview.latest_card_payload.lock() {
        *guard = Some(payload_json.clone());
    }

    if let Some(win) = app.get_webview_window(SEARCH_OVERVIEW_CARD_LABEL) {
        let _ = win.set_size(tauri::LogicalSize::new(width, height));
        let _ = win.set_position(tauri::LogicalPosition::new(x, y));
        let _ = win.show();
        let _ = app.emit_to(
            SEARCH_OVERVIEW_CARD_LABEL,
            "search-overview-update",
            payload_json,
        );
        return Ok(());
    }

    let safe_theme = match theme.as_str() {
        "light" | "paper" | "dark" => theme.as_str(),
        _ => "dark",
    };
    let bg = match safe_theme {
        "light" => tauri::utils::config::Color(255, 255, 255, 255),
        "paper" => tauri::utils::config::Color(250, 246, 238, 255),
        _ => tauri::utils::config::Color(26, 28, 33, 255),
    };
    let mut builder = tauri::WebviewWindowBuilder::new(
        &app,
        SEARCH_OVERVIEW_CARD_LABEL,
        tauri::WebviewUrl::App(format!("index.html?overviewCard=1&theme={safe_theme}").into()),
    )
    .title("ShibaFont AI Overview")
    .inner_size(width, height)
    .position(x, y)
    .decorations(false)
    .shadow(true)
    .resizable(false)
    .skip_taskbar(true)
    .always_on_top(true)
    .focused(false)
    .background_color(bg)
    .visible(true);

    if let Some(main) = app.get_webview_window("main") {
        builder = builder.parent(&main).map_err(|e| e.to_string())?;
    }
    let _win = builder.build().map_err(|e| e.to_string())?;
    let _ = app.emit_to(
        SEARCH_OVERVIEW_CARD_LABEL,
        "search-overview-update",
        payload_json,
    );
    Ok(())
}

#[tauri::command]
async fn get_search_overview_card_payload(
    state: State<'_, Arc<AppRuntime>>,
) -> Result<Option<String>, String> {
    Ok(state
        .search_overview
        .latest_card_payload
        .lock()
        .ok()
        .and_then(|g| g.clone()))
}

#[tauri::command]
async fn hide_search_overview_card(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(SEARCH_OVERVIEW_CARD_LABEL) {
        let _ = win.hide();
    }
    Ok(())
}

/// The in-app search window: frameless, with two webviews. On top, `bar_query` loads
/// the app's own page as a styled icon bar (layout switch, open in browser, close);
/// below, the search page loads normally, so result links work as in a browser.
///
/// With `mobile_user_agent` the page poses as a phone so search engines serve their
/// compact mobile pages. On Windows the user agent alone isn't enough: WebView2 keeps
/// sending desktop client hints (`Sec-CH-UA-Mobile: ?0`) and Bing trusts those, so the
/// page is loaded only after a DevTools device emulation that sets both.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn open_search_window(
    app: AppHandle,
    label: String,
    url: String,
    title: String,
    x: Option<f64>,
    y: Option<f64>,
    width: f64,
    height: f64,
    mobile_user_agent: Option<String>,
    bar_query: String,
    dark: bool,
) -> Result<(), String> {
    let label_ok =
        label.starts_with("search-") && label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    if !label_ok {
        return Err("Invalid search window label".to_string());
    }
    let target: tauri::Url = url.trim().parse().map_err(|_| "Invalid URL".to_string())?;
    if target.scheme() != "https" && target.scheme() != "http" {
        return Err("Only http/https URLs are supported".to_string());
    }

    let background = if dark {
        tauri::utils::config::Color(24, 25, 28, 255)
    } else {
        tauri::utils::config::Color(244, 244, 245, 255)
    };
    let mut builder = tauri::window::WindowBuilder::new(&app, &label)
        .title(title)
        .inner_size(width, height)
        .min_inner_size(320.0, 240.0)
        .decorations(false)
        .shadow(true)
        .resizable(true)
        .focused(true)
        .background_color(background);
    builder = match (x, y) {
        (Some(x), Some(y)) => builder.position(x, y),
        _ => builder.center(),
    };
    if let Some(main) = app.get_window("main") {
        builder = builder.parent(&main).map_err(|e| e.to_string())?;
    }
    let window = builder.build().map_err(|e| e.to_string())?;

    let bar = window
        .add_child(
            tauri::webview::WebviewBuilder::new(
                format!("{label}-bar"),
                tauri::WebviewUrl::App(format!("index.html?{bar_query}").into()),
            ),
            tauri::LogicalPosition::new(0.0, 0.0),
            tauri::LogicalSize::new(width, SEARCH_BAR_HEIGHT),
        )
        .map_err(|e| e.to_string())?;

    let mut page_builder = tauri::webview::WebviewBuilder::new(
        format!("{label}-page"),
        tauri::WebviewUrl::External(target.clone()),
    );
    if let Some(ua) = mobile_user_agent.as_deref() {
        page_builder = page_builder.user_agent(ua);
    }
    let page = window
        .add_child(
            page_builder,
            tauri::LogicalPosition::new(SEARCH_EDGE, SEARCH_BAR_HEIGHT),
            tauri::LogicalSize::new(
                (width - 2.0 * SEARCH_EDGE).max(0.0),
                (height - SEARCH_BAR_HEIGHT - SEARCH_EDGE).max(0.0),
            ),
        )
        .map_err(|e| e.to_string())?;

    // Keep the bar across the top and the page filling the rest as the window resizes.
    {
        let (bar, page, win) = (bar.clone(), page.clone(), window.clone());
        window.on_window_event(move |event| {
            if let WindowEvent::Resized(size) = event {
                let scale = win.scale_factor().unwrap_or(1.0);
                let size = size.to_logical::<f64>(scale);
                let _ = bar.set_size(tauri::LogicalSize::new(size.width, SEARCH_BAR_HEIGHT));
                let _ = page.set_position(tauri::LogicalPosition::new(SEARCH_EDGE, SEARCH_BAR_HEIGHT));
                let _ = page.set_size(tauri::LogicalSize::new(
                    (size.width - 2.0 * SEARCH_EDGE).max(0.0),
                    (size.height - SEARCH_BAR_HEIGHT - SEARCH_EDGE).max(0.0),
                ));
            }
        });
    }

    #[cfg(target_os = "windows")]
    {
        if let Some(ua) = mobile_user_agent.as_deref() {
            // Best effort: if emulation fails, the page still gets the phone user agent.
            if let Err(e) = emulate_mobile_device(&page, ua) {
                eprintln!("[search-window] mobile emulation failed: {e}");
            }
            // Reload with the emulation in place (the first request had desktop hints).
            page.navigate(target).map_err(|e| e.to_string())?;
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (&page, &target);
    }
    Ok(())
}

/// Shows a new search in the open search window: same window, position and size; the
/// page loads the new URL and the bar reloads with the new query text.
#[tauri::command]
async fn navigate_search_window(
    app: AppHandle,
    label: String,
    url: String,
    title: String,
    bar_query: String,
) -> Result<(), String> {
    let label_ok =
        label.starts_with("search-") && label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    if !label_ok {
        return Err("Invalid search window label".to_string());
    }
    let target: tauri::Url = url.trim().parse().map_err(|_| "Invalid URL".to_string())?;
    if target.scheme() != "https" && target.scheme() != "http" {
        return Err("Only http/https URLs are supported".to_string());
    }
    let window = app
        .get_window(&label)
        .ok_or_else(|| "Search window not found".to_string())?;
    let page = app
        .get_webview(&format!("{label}-page"))
        .ok_or_else(|| "Search page not found".to_string())?;
    page.navigate(target).map_err(|e| e.to_string())?;
    if let Some(bar) = app.get_webview(&format!("{label}-bar")) {
        if let Ok(mut bar_url) = bar.url() {
            bar_url.set_query(Some(&bar_query));
            let _ = bar.navigate(bar_url);
        }
    }
    let _ = window.set_title(&title);
    let _ = window.unminimize();
    let _ = window.set_focus();
    Ok(())
}

/// Buttons of the search window's own bar. `mobile` / `desktop` ask the main window to
/// reopen the search in that layout (it owns placement and the saved preference).
#[tauri::command]
async fn search_window_action(app: AppHandle, label: String, action: String) -> Result<(), String> {
    if !label.starts_with("search-") {
        return Err("Invalid search window label".to_string());
    }
    let window = app
        .get_window(&label)
        .ok_or_else(|| "Search window not found".to_string())?;
    match action.as_str() {
        "drag" => window.start_dragging().map_err(|e| e.to_string()),
        "close" => window.close().map_err(|e| e.to_string()),
        "browser" => {
            let page = app
                .get_webview(&format!("{label}-page"))
                .ok_or_else(|| "Search page not found".to_string())?;
            let current = page.url().map_err(|e| e.to_string())?;
            open_external_url(current.to_string()).await
        }
        "mobile" | "desktop" => app
            .emit("search-window-mode", action == "mobile")
            .map_err(|e| e.to_string()),
        _ => Err(format!("Unknown action: {action}")),
    }
}

/// DevTools `Emulation.setUserAgentOverride` with Android device metadata, so the
/// `Sec-CH-UA-*` headers say "mobile" too. Waits until WebView2 has applied it.
#[cfg(target_os = "windows")]
fn emulate_mobile_device(webview: &tauri::Webview, user_agent: &str) -> Result<(), String> {
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows_core::HSTRING;

    let params = serde_json::json!({
        "userAgent": user_agent,
        "platform": "Linux armv8l",
        "userAgentMetadata": {
            "brands": [
                { "brand": "Chromium", "version": "126" },
                { "brand": "Google Chrome", "version": "126" },
                { "brand": "Not/A)Brand", "version": "24" }
            ],
            "fullVersion": "126.0.0.0",
            "platform": "Android",
            "platformVersion": "14.0.0",
            "architecture": "",
            "model": "Pixel 8",
            "mobile": true
        }
    })
    .to_string();

    let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();
    let tx_sync = tx.clone();
    webview
        .with_webview(move |platform| {
            let done = tx.clone();
            let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                move |result, _json| {
                    let _ = done.send(result.map_err(|e| e.to_string()));
                    Ok(())
                },
            ));
            let started = unsafe {
                platform.controller().CoreWebView2().and_then(|core| {
                    core.CallDevToolsProtocolMethod(
                        &HSTRING::from("Emulation.setUserAgentOverride"),
                        &HSTRING::from(params.as_str()),
                        &handler,
                    )
                })
            };
            if let Err(e) = started {
                let _ = tx_sync.send(Err(e.to_string()));
            }
        })
        .map_err(|e| e.to_string())?;
    rx.recv_timeout(std::time::Duration::from_secs(5))
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn extract_document_fonts(path: String) -> Result<DocumentFontsResult, String> {
    tokio::task::spawn_blocking(move || doc_parser::extract_fonts_from_document_path(PathBuf::from(path).as_path()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn extract_document_fonts_bytes(
    file_name: String,
    bytes: Vec<u8>,
) -> Result<DocumentFontsResult, String> {
    tokio::task::spawn_blocking(move || {
        doc_parser::extract_fonts_from_document_bytes(&file_name, &bytes)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn export_collection_zip(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    collection_id: String,
    dest_path: Option<String>,
) -> Result<Option<ExportPackReport>, String> {
    let db = state.db.clone();
    let target_path = if let Some(p) = dest_path.filter(|s| !s.trim().is_empty()) {
        PathBuf::from(p)
    } else {
        let collections = db.list_collections()?;
        let col_name = collections
            .into_iter()
            .find(|c| c.id == collection_id)
            .map(|c| c.name)
            .unwrap_or_else(|| "collection".to_string());
        let safe_name: String = col_name
            .chars()
            .map(|c| if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') { '_' } else { c })
            .collect();
        let default_name = format!("{}-fonts.zip", safe_name.trim());
        let app_clone = app.clone();
        let chosen = tokio::task::spawn_blocking(move || {
            use tauri_plugin_dialog::DialogExt;
            app_clone
                .dialog()
                .file()
                .set_file_name(&default_name)
                .add_filter("ZIP Archive", &["zip"])
                .blocking_save_file()
        })
        .await
        .map_err(|e| e.to_string())?;
        let Some(fp) = chosen else {
            return Ok(None);
        };
        fp.into_path().map_err(|e| e.to_string())?
    };

    let report = tokio::task::spawn_blocking(move || {
        scanner::export_collection_zip_to_path(&db, &collection_id, &target_path)
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(Some(report))
}

#[tauri::command]
async fn check_font_coverage(
    state: State<'_, Arc<AppRuntime>>,
    font_id: String,
    text: String,
) -> Result<TextCoverageResult, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let font = db
            .get_font_by_id(&font_id)?
            .ok_or_else(|| "未找到字体".to_string())?;
        scanner::check_text_coverage(&font, &text)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn list_font_glyphs(
    state: State<'_, Arc<AppRuntime>>,
    font_id: String,
    offset: Option<usize>,
    limit: Option<usize>,
    query: Option<String>,
) -> Result<GlyphListResponse, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let font = db
            .get_font_by_id(&font_id)?
            .ok_or_else(|| "未找到字体".to_string())?;
        scanner::list_font_glyphs(
            &font,
            offset.unwrap_or(0),
            limit.unwrap_or(180),
            query.as_deref(),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn audit_font_library(
    state: State<'_, Arc<AppRuntime>>,
) -> Result<LibraryAuditReport, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.audit_library())
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn remove_font_entry(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    font_id: String,
    delete_file: Option<bool>,
) -> Result<(), String> {
    let db = state.db.clone();
    let del = delete_file.unwrap_or(false);
    tokio::task::spawn_blocking(move || db.delete_font_entry(&font_id, del))
        .await
        .map_err(|e| e.to_string())??;
    let _ = app.emit("library-updated", serde_json::json!({}));
    let _ = state
        .ws_tx
        .send(serde_json::json!({ "event": "library_updated" }).to_string());
    Ok(())
}

#[tauri::command]
async fn batch_remove_font_entries(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    font_ids: Vec<String>,
    delete_file: Option<bool>,
    move_to_trash: Option<bool>,
) -> Result<BatchRemoveFontsReport, String> {
    let db = state.db.clone();
    let del = delete_file.unwrap_or(false);
    let trash = move_to_trash.unwrap_or(true);
    let report = tokio::task::spawn_blocking(move || -> Result<BatchRemoveFontsReport, String> {
        let mut removed = 0usize;
        let mut skipped = 0usize;
        let mut failed = 0usize;
        let mut freed_bytes = 0i64;
        for id in font_ids {
            let Ok(Some(f)) = db.get_font_by_id(&id) else {
                skipped += 1;
                continue;
            };
            if del && (f.source_type == "system" || f.is_installed) {
                skipped += 1;
                continue;
            }
            match db.delete_font_entry_with_trash(&id, del, trash) {
                Ok(()) => {
                    removed += 1;
                    if del {
                        freed_bytes += f.file_size.max(0);
                    }
                }
                Err(_) => {
                    failed += 1;
                }
            }
        }
        Ok(BatchRemoveFontsReport {
            removed,
            skipped,
            failed,
            freed_bytes,
            moved_to_trash: del && trash,
        })
    })
    .await
    .map_err(|e| e.to_string())??;

    if report.removed > 0 {
        let _ = app.emit("library-updated", serde_json::json!({}));
        let _ = state
            .ws_tx
            .send(serde_json::json!({ "event": "library_updated" }).to_string());
    }
    Ok(report)
}

#[tauri::command]
async fn rename_font_file(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    font_id: String,
    new_name: String,
) -> Result<FontRecord, String> {
    let db = state.db.clone();
    let activator = state.activator.clone();
    let updated = tokio::task::spawn_blocking(move || {
        db.rename_font_file(&font_id, &new_name, Some(&activator))
    })
    .await
    .map_err(|e| e.to_string())??;
    let _ = app.emit("library-updated", serde_json::json!({}));
    let _ = state
        .ws_tx
        .send(serde_json::json!({ "event": "library_updated" }).to_string());
    Ok(updated)
}

#[tauri::command]
async fn cancel_background_task(state: State<'_, Arc<AppRuntime>>) -> Result<(), String> {
    state.cancel_flag.store(true, Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
async fn get_edge_dock_state(
    state: State<'_, Arc<AppRuntime>>,
) -> Result<EdgeDockStateEvent, String> {
    Ok(state.edge_dock.current_state())
}

#[tauri::command]
async fn undock_edge_window(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
) -> Result<(), String> {
    state.edge_dock.undock(&app);
    Ok(())
}

#[tauri::command]
async fn expand_edge_window(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
) -> Result<(), String> {
    state.edge_dock.expand_if_collapsed(&app);
    Ok(())
}

#[tauri::command]
fn start_main_window_dragging(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("main") {
        win.start_dragging().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
async fn set_mini_mode_state(
    state: State<'_, Arc<AppRuntime>>,
    enabled: bool,
) -> Result<(), String> {
    state.edge_dock.set_mini_mode(enabled);
    Ok(())
}

pub async fn execute_ai_http_request(
    url: &str,
    method: &str,
    headers: &HashMap<String, String>,
    body: Option<&str>,
) -> AiHttpResult {
    let trimmed = url.trim();
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return AiHttpResult {
            ok: false,
            status: 0,
            body: String::new(),
            error: Some("AI 接口地址必须以 http:// 或 https:// 开头".to_string()),
        };
    }
    let client = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            return AiHttpResult {
                ok: false,
                status: 0,
                body: String::new(),
                error: Some(e.to_string()),
            };
        }
    };

    let verb = if method.eq_ignore_ascii_case("GET") {
        reqwest::Method::GET
    } else {
        reqwest::Method::POST
    };
    let mut req = client.request(verb.clone(), trimmed);
    for (k, v) in headers {
        req = req.header(k, v);
    }
    if verb == reqwest::Method::POST {
        if let Some(payload) = body {
            req = req.body(payload.to_string());
        }
    }

    match req.send().await {
        Ok(resp) => {
            let status = resp.status().as_u16();
            let ok = resp.status().is_success();
            let text = resp.text().await.unwrap_or_default();
            AiHttpResult {
                ok,
                status,
                body: text,
                error: None,
            }
        }
        Err(e) => AiHttpResult {
            ok: false,
            status: 0,
            body: String::new(),
            error: Some(e.to_string()),
        },
    }
}

#[tauri::command]
async fn ai_http_request(
    url: String,
    method: String,
    headers: HashMap<String, String>,
    body: Option<String>,
) -> Result<AiHttpResult, String> {
    Ok(execute_ai_http_request(&url, &method, &headers, body.as_deref()).await)
}

fn show_main_window(app: &AppHandle) {
    if !webview_recovery::ensure_main_window_healthy(app, true, "show_main_window") {
        return;
    }
    if let Some(rt) = app.try_state::<Arc<AppRuntime>>() {
        rt.edge_dock.expand_if_collapsed(app);
    }
    if let Some(win) = app.get_webview_window("main") {
        webview_recovery::present_window(app, &win);
    }
}

pub(crate) fn apply_launch_at_startup(enabled: bool) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
        use windows_sys::Win32::System::Registry::{
            RegCloseKey, RegCreateKeyExW, RegDeleteValueW, RegSetValueExW, HKEY,
            HKEY_CURRENT_USER, KEY_SET_VALUE, REG_SZ,
        };

        fn to_wide(s: &str) -> Vec<u16> {
            OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
        }

        let subkey = to_wide("Software\\Microsoft\\Windows\\CurrentVersion\\Run");
        let value_name = to_wide("ShibaFont");
        let mut hkey: HKEY = std::ptr::null_mut();
        let open_status = unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                subkey.as_ptr(),
                0,
                std::ptr::null(),
                0,
                KEY_SET_VALUE,
                std::ptr::null(),
                &mut hkey,
                std::ptr::null_mut(),
            )
        };
        if open_status != ERROR_SUCCESS {
            return Err(format!(
                "Failed to open HKCU Run registry key (code {})",
                open_status
            ));
        }

        let result = if enabled {
            let exe = std::env::current_exe()
                .map_err(|e| format!("Failed to locate executable: {}", e))?;
            let cmd = format!("\"{}\" --autostart", exe.to_string_lossy());
            let data = to_wide(&cmd);
            let status = unsafe {
                RegSetValueExW(
                    hkey,
                    value_name.as_ptr(),
                    0,
                    REG_SZ,
                    data.as_ptr() as *const u8,
                    (data.len() * std::mem::size_of::<u16>()) as u32,
                )
            };
            if status == ERROR_SUCCESS {
                Ok(())
            } else {
                Err(format!("RegSetValueExW failed (code {})", status))
            }
        } else {
            let status = unsafe { RegDeleteValueW(hkey, value_name.as_ptr()) };
            if status == ERROR_SUCCESS || status == ERROR_FILE_NOT_FOUND {
                Ok(())
            } else {
                Err(format!("RegDeleteValueW failed (code {})", status))
            }
        };

        unsafe {
            RegCloseKey(hkey);
        }
        result
    }

    #[cfg(target_os = "macos")]
    {
        let home = dirs::home_dir().ok_or_else(|| "Unable to locate home directory".to_string())?;
        let agents_dir = home.join("Library").join("LaunchAgents");
        let plist_path = agents_dir.join("com.shibafont.desktop.plist");
        if enabled {
            std::fs::create_dir_all(&agents_dir).map_err(|e| e.to_string())?;
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            let plist = format!(
                r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.shibafont.desktop</string>
  <key>ProgramArguments</key>
  <array>
    <string>{}</string>
    <string>--autostart</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
</dict>
</plist>
"#,
                exe.to_string_lossy()
            );
            std::fs::write(&plist_path, plist).map_err(|e| e.to_string())?;
        } else if plist_path.exists() {
            let _ = std::fs::remove_file(&plist_path);
        }
        Ok(())
    }

    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        let cfg_dir = dirs::config_dir()
            .ok_or_else(|| "Unable to locate config directory".to_string())?
            .join("autostart");
        let desktop_path = cfg_dir.join("shibafont.desktop");
        if enabled {
            std::fs::create_dir_all(&cfg_dir).map_err(|e| e.to_string())?;
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            let entry = format!(
                "[Desktop Entry]\nType=Application\nName=ShibaFont\nExec=\"{}\" --autostart\nX-GNOME-Autostart-enabled=true\n",
                exe.to_string_lossy()
            );
            std::fs::write(&desktop_path, entry).map_err(|e| e.to_string())?;
        } else if desktop_path.exists() {
            let _ = std::fs::remove_file(&desktop_path);
        }
        Ok(())
    }
}

fn setup_tray(app: &AppHandle, runtime: Arc<AppRuntime>) -> tauri::Result<()> {
    let show_item = MenuItem::with_id(app, "show", "显示 ShibaFont", true, None::<&str>)?;
    let reload_item = MenuItem::with_id(app, "reload", "重新加载界面", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "退出程序", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_item, &reload_item, &quit_item])?;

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
            "reload" => {
                webview_recovery::manual_reload_main_window(app_handle);
            }
            "quit" => {
                cleanup_session_on_exit(&runtime);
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

#[tauri::command]
async fn scan_migratable_c_drive_fonts(
    state: State<'_, Arc<AppRuntime>>,
) -> Result<FontMigrationScanReport, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || migrator::scan_migratable_fonts(&db))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn validate_migration_target_dir(
    target_dir: String,
    required_bytes: u64,
    allow_system_drive: Option<bool>,
) -> Result<MigrationTargetValidation, String> {
    let allow_sys = allow_system_drive.unwrap_or(false);
    tokio::task::spawn_blocking(move || {
        migrator::validate_target_dir(&target_dir, required_bytes, allow_sys)
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn execute_font_migration(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    request: FontMigrationRequest,
) -> Result<FontMigrationReport, String> {
    state.cancel_flag.store(false, Ordering::SeqCst);
    let db = state.db.clone();
    let cancel = state.cancel_flag.clone();
    let app_ev = app.clone();
    let ws_ev = state.ws_tx.clone();
    let report = tokio::task::spawn_blocking(move || {
        migrator::execute_migration(&db, request, &cancel, |ev| {
            let _ = app_ev.emit("task-progress", &ev);
            let _ = ws_ev.send(
                serde_json::json!({ "event": "task_progress", "progress": ev }).to_string(),
            );
        })
    })
    .await
    .map_err(|e| e.to_string())??;

    // Sync remembered settings, folder watcher & notify frontend to refresh library
    if report.migrated_count > 0 {
        let fresh_settings = state.db.load_settings();
        if let Ok(mut guard) = state.settings.lock() {
            *guard = fresh_settings;
        }
        sync_watcher_folders(&state);
        let db_scan = state.db.clone();
        let scan_sys = state
            .settings
            .lock()
            .map(|s| s.scan_system_fonts)
            .unwrap_or(true);
        let app_bg = app.clone();
        let ws_bg = state.ws_tx.clone();
        // DB paths were already remapped synchronously; run full rescan in background so the result UI returns immediately.
        tokio::spawn(async move {
            if let Ok(Ok(scan_report)) =
                tokio::task::spawn_blocking(move || scanner::scan_all_sources(&db_scan, scan_sys))
                    .await
            {
                let _ = app_bg.emit("library-updated", &scan_report);
                let _ = ws_bg.send(
                    serde_json::json!({
                        "event": "library_updated",
                        "totalFonts": scan_report.total_fonts,
                    })
                    .to_string(),
                );
            }
        });
    }

    logger::info(
        "migrator",
        format!(
            "Migration batch {}: migrated={}/{}, freed={}B, pending_reboot={}, pending_cleanup={}, failed={}, uac={}",
            report.batch_id,
            report.migrated_count,
            report.total_requested,
            report.immediate_freed_bytes,
            report.pending_reboot_count,
            report.pending_cleanup_count,
            report.failed_count,
            report.uac_used
        ),
    );
    Ok(report)
}

#[tauri::command]
async fn list_font_migration_batches(
    state: State<'_, Arc<AppRuntime>>,
) -> Result<Vec<FontMigrationBatchSummary>, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || migrator::list_batches(&db))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn rollback_font_migration_batch(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    batch_id: String,
) -> Result<FontMigrationRollbackReport, String> {
    let db = state.db.clone();
    let app_ev = app.clone();
    let ws_ev = state.ws_tx.clone();
    let report = tokio::task::spawn_blocking(move || {
        migrator::rollback_batch(&db, &batch_id, |ev| {
            let _ = app_ev.emit("task-progress", &ev);
            let _ = ws_ev.send(
                serde_json::json!({ "event": "task_progress", "progress": ev }).to_string(),
            );
        })
    })
    .await
    .map_err(|e| e.to_string())??;

    if report.restored_count > 0 {
        let db_scan = state.db.clone();
        let scan_sys = state
            .settings
            .lock()
            .map(|s| s.scan_system_fonts)
            .unwrap_or(true);
        let app_bg = app.clone();
        let ws_bg = state.ws_tx.clone();
        tokio::spawn(async move {
            if let Ok(Ok(scan_report)) =
                tokio::task::spawn_blocking(move || scanner::scan_all_sources(&db_scan, scan_sys))
                    .await
            {
                let _ = app_bg.emit("library-updated", &scan_report);
                let _ = ws_bg.send(
                    serde_json::json!({
                        "event": "library_updated",
                        "totalFonts": scan_report.total_fonts,
                    })
                    .to_string(),
                );
            }
        });
    }
    logger::info(
        "migrator",
        format!(
            "Rollback batch {}: restored={}, failed={}, skipped={}, uac={}",
            report.batch_id,
            report.restored_count,
            report.failed_count,
            report.skipped_count,
            report.uac_used
        ),
    );
    Ok(report)
}

#[tauri::command]
async fn process_pending_font_cleanups(
    state: State<'_, Arc<AppRuntime>>,
) -> Result<PendingCleanupReport, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.process_pending_cleanups())
        .await
        .map_err(|e| e.to_string())?
}

pub fn maybe_run_elevated_worker_from_args() -> Option<i32> {
    migrator::maybe_run_elevated_worker_from_args()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        // Register single-instance FIRST so secondary launches exit immediately before
        // opening the database, resetting session activations, or starting watchers.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    use tauri_plugin_global_shortcut::ShortcutState;
                    if event.state() == ShortcutState::Pressed {
                        show_main_window(app);
                        let _ = app.emit("global-shortcut-pin", ());
                    }
                })
                .build(),
        )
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
            import_fonts_to_folder,
            set_font_activated,
            set_font_favorite,
            set_font_tags,
            set_fonts_license,
            batch_curate_fonts,
            list_curation_history,
            list_license_evidence,
            save_license_evidence,
            get_license_reference,
            undo_last_curation,
            set_folder_options,
            get_cloud_cache_stats,
            clear_cloud_cache,
            list_collections,
            create_collection,
            update_collection,
            set_collection_pinned,
            reorder_collections,
            delete_collection,
            toggle_font_collection,
            get_target_app,
            apply_font,
            get_settings,
            save_settings,
            regenerate_api_token,
            get_api_server_info,
            test_cloud_connection,
            test_public_catalog,
            refresh_public_catalog_cache,
            publish_public_slim_index,
            get_publish_preview,
            publish_license_registry,
            apply_cached_license_registry,
            upload_font_to_cloud,
            download_cloud_font,
            sync_cloud_library,
            sync_fonts_to_cloud,
            unsync_fonts_from_cloud,
            list_cloud_excluded_shas,
            sync_folder_to_cloud,
            resolve_and_install_fonts,
            match_fonts_by_glyphs,
            read_local_image_data_url,
            ocr_recognize_image,
            ocr_get_status,
            ocr_test_http,
            extract_active_app_fonts,
            package_project_fonts,
            save_text_file,
            reveal_in_explorer,
            copy_font_files_to_clipboard,
            get_app_logs,
            clear_app_logs,
            append_app_log,
            open_logs_folder,
            open_external_url,
            open_search_window,
            navigate_search_window,
            search_window_action,
            fetch_search_overview,
            cancel_search_overview,
            show_search_overview_card,
            get_search_overview_card_payload,
            hide_search_overview_card,
            extract_document_fonts,
            extract_document_fonts_bytes,
            export_collection_zip,
            check_font_coverage,
            list_font_glyphs,
            audit_font_library,
            remove_font_entry,
            batch_remove_font_entries,
            batch_set_fonts_activated,
            rename_font_file,
            cancel_background_task,
            get_edge_dock_state,
            undock_edge_window,
            expand_edge_window,
            start_main_window_dragging,
            set_mini_mode_state,
            ai_http_request,
            scan_migratable_c_drive_fonts,
            validate_migration_target_dir,
            execute_font_migration,
            list_font_migration_batches,
            rollback_font_migration_batch,
            process_pending_font_cleanups,
        ])
        .setup(move |app| {
            let app_handle = app.handle().clone();
            let db = Arc::new(Database::open_default().expect("Failed to open ShibaFont database"));
            logger::init(&db.data_dir);
            logger::info(
                "app",
                format!(
                    "Starting ShibaFont v{} (data_dir={})",
                    env!("CARGO_PKG_VERSION"),
                    db.data_dir.display()
                ),
            );
            let _ = db.reset_session_activations();
            let settings = Arc::new(Mutex::new(db.load_settings()));
            let activator = Arc::new(SessionActivator::new_or_default());
            let tracker = TargetAppTracker::new();
            let (ws_tx, _) = broadcast::channel::<String>(64);

            let db_for_watch = db.clone();
            let ws_for_watch = ws_tx.clone();
            let settings_for_watch = settings.clone();
            let app_for_watch = app_handle.clone();
            let watcher = Arc::new(FolderWatcherManager::start(move || {
                let scan_sys = settings_for_watch
                    .lock()
                    .map(|s| s.scan_system_fonts)
                    .unwrap_or(true);
                if let Ok(report) = scanner::scan_all_sources(&db_for_watch, scan_sys) {
                    let _ = app_for_watch.emit("library-updated", &report);
                    let _ = ws_for_watch.send(
                        serde_json::json!({
                            "event": "library_updated",
                            "totalFonts": report.total_fonts,
                        })
                        .to_string(),
                    );
                }
            }));

            let edge_dock_enabled = settings
                .lock()
                .map(|s| s.edge_dock_hide)
                .unwrap_or(true);
            let edge_dock = Arc::new(EdgeDockManager::new(edge_dock_enabled));
            let webview_recovery = Arc::new(WebviewRecoveryState::new());

            let runtime_setup = Arc::new(AppRuntime {
                db,
                activator,
                tracker,
                watcher,
                settings,
                api_info: Mutex::new(None),
                ws_tx,
                cancel_flag: Arc::new(AtomicBool::new(false)),
                edge_dock,
                search_overview: Arc::new(SearchOverviewState::new()),
                webview_recovery,
                exit_cleaned: AtomicBool::new(false),
            });
            sync_watcher_folders(&runtime_setup);
            app.manage(runtime_setup.clone());

            if let Some(win) = app_handle.get_webview_window("main") {
                runtime_setup
                    .webview_recovery
                    .attach_main_webview(&app_handle, &win);
            }

            let _ = setup_tray(&app_handle, runtime_setup.clone());
            let launched_via_autostart = std::env::args().any(|a| a == "--autostart");
            let (launch_at_startup, close_to_tray) = runtime_setup
                .settings
                .lock()
                .map(|s| (s.launch_at_startup, s.close_to_tray))
                .unwrap_or((false, true));
            if launch_at_startup {
                if let Err(err) = apply_launch_at_startup(true) {
                    logger::warn("autostart", format!("Failed to refresh autostart entry: {}", err));
                }
            }
            if launched_via_autostart && close_to_tray {
                if let Some(win) = app_handle.get_webview_window("main") {
                    let _ = win.hide();
                }
            } else {
                show_main_window(&app_handle);
            }
            runtime_setup.edge_dock.start_watcher(app_handle.clone());

            #[cfg(desktop)]
            {
                use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut};
                let shortcut =
                    Shortcut::new(Some(Modifiers::ALT | Modifiers::SHIFT), Code::KeyF);
                let _ = app.global_shortcut().register(shortcut);
            }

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
                    cancel_flag: rt_api.cancel_flag.clone(),
                };
                if let Ok(info) = start_local_api_server(api_state, port, allow_lan).await {
                    if let Ok(mut guard) = rt_api.api_info.lock() {
                        *guard = Some(info.clone());
                    }
                    let _ = app_for_api.emit("api-server-ready", &info);
                }
            });

            // Initial background scan so local & system font counts stay synced on launch
            let rt_scan = runtime_setup.clone();
            let app_for_scan = app_handle.clone();
            tauri::async_runtime::spawn_blocking(move || {
                #[cfg(target_os = "windows")]
                {
                    if let Ok(clean) = rt_scan.db.process_pending_cleanups() {
                        if clean.cleaned > 0 {
                            logger::info(
                                "migrator",
                                format!(
                                    "Startup pending cleanup removed {} locked C-drive font(s), freed {} bytes (remaining={})",
                                    clean.cleaned, clean.freed_bytes, clean.remaining
                                ),
                            );
                        }
                    }
                }
                let empty = rt_scan.db.get_stats().map(|s| s.total == 0).unwrap_or(true);
                if !empty {
                    std::thread::sleep(std::time::Duration::from_millis(600));
                }
                let scan_sys = rt_scan
                    .settings
                    .lock()
                    .map(|s| s.scan_system_fonts)
                    .unwrap_or(true);
                match scanner::scan_all_sources(&rt_scan.db, scan_sys) {
                    Ok(report) => {
                        let backfilled = scanner::backfill_missing_glyph_metrics(&rt_scan.db);
                        logger::info(
                            "scanner",
                            format!(
                                "Startup scan complete: total={}, updated={}, removed={}, backfilled={}, {}ms",
                                report.total_fonts,
                                report.added_or_updated,
                                report.removed,
                                backfilled,
                                report.duration_ms
                            ),
                        );
                        let _ = app_for_scan.emit("library-updated", &report);
                        let _ = rt_scan.ws_tx.send(
                            serde_json::json!({
                                "event": "library_updated",
                                "totalFonts": report.total_fonts,
                            })
                            .to_string(),
                        );
                    }
                    Err(e) => {
                        logger::error("scanner", format!("Startup scan failed: {}", e));
                    }
                }
            });

            Ok(())
        })
        .on_window_event(move |window, event| {
            let app = window.app_handle();
            let Some(rt) = app.try_state::<Arc<AppRuntime>>() else {
                return;
            };
            if let WindowEvent::Moved(_) = event {
                if window.label() == "main" {
                    if let Some(wv) = app.get_webview_window("main") {
                        rt.edge_dock.on_window_moved(app, &wv);
                    }
                }
            } else if let WindowEvent::Resized(size) = event {
                if window.label() == "main" {
                    if size.width > 0
                        && size.height > 0
                        && rt.webview_recovery.is_browser_dead()
                    {
                        webview_recovery::ensure_main_window_healthy(
                            app,
                            true,
                            "main_window_restored",
                        );
                        return;
                    }
                    if let Some(wv) = app.get_webview_window("main") {
                        rt.edge_dock.on_window_resized(app, &wv);
                    }
                }
            } else if let WindowEvent::Focused(true) = event {
                if window.label() == "main" {
                    webview_recovery::ensure_main_window_healthy(
                        app,
                        true,
                        "main_window_focused",
                    );
                }
            } else if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    let close_to_tray = rt
                        .settings
                        .lock()
                        .map(|s| s.close_to_tray)
                        .unwrap_or(true);
                    api.prevent_close();
                    if close_to_tray {
                        // Default: hide to system tray cleanly so local HTTP/WS API stays available
                        if let Some(ov) = app.get_webview_window(SEARCH_OVERVIEW_CARD_LABEL) {
                            let _ = ov.hide();
                        }
                        rt.edge_dock.on_hidden_to_tray(app);
                        let _ = window.hide();
                    } else {
                        // User chose direct exit on window close
                        cleanup_session_on_exit(&rt);
                        app.exit(0);
                    }
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building ShibaFont");

    app.run(|app_handle, event| match event {
        tauri::RunEvent::ExitRequested { api, code, .. } => {
            if code.is_none() {
                if let Some(rt) = app_handle.try_state::<Arc<AppRuntime>>() {
                    if rt.webview_recovery.is_recovering() && !rt.webview_recovery.is_exiting() {
                        api.prevent_exit();
                    }
                }
            }
        }
        tauri::RunEvent::Exit => {
            if let Some(rt) = app_handle.try_state::<Arc<AppRuntime>>() {
                cleanup_session_on_exit(&rt);
            }
        }
        _ => {}
    });
}

trait ActivatorExt {
    fn new_or_default() -> Self;
}

impl ActivatorExt for SessionActivator {
    fn new_or_default() -> Self {
        Self::default()
    }
}
