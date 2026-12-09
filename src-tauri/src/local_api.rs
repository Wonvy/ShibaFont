use crate::activator::SessionActivator;
use crate::app_bridge::{apply_font_to_target, extract_fonts_from_active_app, TargetAppTracker};
use crate::db::Database;
use crate::doc_parser;
use crate::font_matcher;
use crate::models::{
    ApiServerInfo, AppSettings, BatchCurateRequest, FontImageMatchRequest, FontQuery, OcrConfig,
    OcrRequest,
};
use crate::ocr;
use crate::r2_sync;
use crate::scanner::{self, FolderWatcherManager};
use axum::body::Bytes;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{ConnectInfo, DefaultBodyLimit, Path, Query, State};
use axum::http::{header, HeaderMap, HeaderName, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, patch, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use std::net::{IpAddr, SocketAddr};
use std::path::{Path as StdPath, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tokio::net::TcpListener;
use tokio::sync::broadcast;
use tower_http::cors::{Any, CorsLayer};

#[derive(Clone)]
pub struct ApiState {
    pub db: Arc<Database>,
    pub activator: Arc<SessionActivator>,
    pub tracker: TargetAppTracker,
    pub watcher: Arc<FolderWatcherManager>,
    pub settings: Arc<Mutex<AppSettings>>,
    pub ws_tx: broadcast::Sender<String>,
    pub cancel_flag: Arc<AtomicBool>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FontFileQuery {
    pub mode: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CoverageQuery {
    pub text: Option<String>,
    pub token: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CoveragePostBody {
    pub text: String,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GlyphsQuery {
    pub offset: Option<usize>,
    pub limit: Option<usize>,
    pub q: Option<String>,
    pub token: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RemoveFontRequest {
    pub delete_file: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameFontFileRequest {
    pub new_name: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProxyRequest {
    pub url: String,
    pub method: String,
    #[serde(default)]
    pub headers: std::collections::HashMap<String, String>,
    pub body: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncFontsRequest {
    pub font_ids: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnsyncFontsRequest {
    pub font_ids: Vec<String>,
    #[serde(default)]
    pub delete_remote: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncFolderRequest {
    pub folder_id: String,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ApiFontsParams {
    pub q: Option<String>,
    pub source: Option<String>,
    pub folder_id: Option<String>,
    pub folder_path_prefix: Option<String>,
    pub collection_id: Option<String>,
    pub activated: Option<bool>,
    pub favorite: Option<bool>,
    pub sort: Option<String>,
    pub limit: Option<usize>,
    pub offset: Option<usize>,
    pub token: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ApplyRequest {
    pub target: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LogsQuery {
    pub limit: Option<usize>,
    pub level: Option<String>,
    pub token: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppendLogRequest {
    pub level: String,
    pub scope: String,
    pub message: String,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TokenQuery {
    pub token: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ImportFileQuery {
    pub file_name: Option<String>,
    pub folder_id: Option<String>,
    pub target_dir: Option<String>,
    pub token: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportPathsRequest {
    pub paths: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportFolderFontsRequest {
    pub paths: Vec<String>,
    #[serde(default)]
    pub target_dir: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolveFontsRequest {
    pub names: Vec<String>,
    pub auto_download: Option<bool>,
    pub install_mode: Option<String>,
    pub sync_cloud_first: Option<bool>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ExtractActiveAppRequest {
    pub target: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackageFontsRequest {
    pub names: Vec<String>,
    pub project_dir: String,
    pub folder_name: Option<String>,
    pub document_name: Option<String>,
    pub app_label: Option<String>,
    pub auto_download: Option<bool>,
    pub sync_cloud_first: Option<bool>,
    pub skip_restricted: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetFontsLicenseRequest {
    pub font_ids: Vec<String>,
    pub license_tier: String,
    pub license_note: Option<String>,
    pub license_expires_at: Option<String>,
    pub apply_to_family: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetFolderOptionsRequest {
    pub name: Option<String>,
    pub default_license_tier: Option<String>,
    pub clear_default_license: Option<bool>,
    pub sync_to_cloud: Option<bool>,
    pub metadata_only: Option<bool>,
    pub default_style: Option<String>,
    pub clear_default_style: Option<bool>,
    pub default_brand: Option<String>,
    pub clear_default_brand: Option<bool>,
    pub default_tags: Option<Vec<String>>,
    pub apply_to_existing: Option<bool>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PublishRegistryRequest {
    pub settings_override: Option<AppSettings>,
    pub only_verified: Option<bool>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FsListQuery {
    pub path: Option<String>,
    pub token: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddFolderRequest {
    pub path: String,
    pub name: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FavoriteRequest {
    pub favorite: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TagsRequest {
    pub tags: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateCollectionRequest {
    pub name: String,
    pub color: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCollectionRequest {
    pub name: String,
    pub color: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToggleCollectionRequest {
    pub font_id: String,
    pub member: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RevealRequest {
    pub path: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyFilesRequest {
    pub paths: Vec<String>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CloudTestRequest {
    pub settings: Option<AppSettings>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CloudSyncRequest {
    pub include_system: Option<bool>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FsDirectoryEntry {
    pub name: String,
    pub path: String,
    pub is_drive: bool,
    pub font_count: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FsListResponse {
    pub ok: bool,
    pub current_path: String,
    pub parent_path: Option<String>,
    pub entries: Vec<FsDirectoryEntry>,
    pub shortcuts: Vec<FsDirectoryEntry>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ApiError {
    ok: bool,
    error: String,
}

fn json_err(status: StatusCode, msg: impl Into<String>) -> Response {
    (
        status,
        Json(ApiError {
            ok: false,
            error: msg.into(),
        }),
    )
        .into_response()
}

fn check_auth(
    state: &ApiState,
    headers: &HeaderMap,
    query_token: Option<&str>,
    peer_ip: Option<IpAddr>,
) -> Result<(), Response> {
    let expected = state
        .settings
        .lock()
        .map(|s| s.api_token.clone())
        .unwrap_or_default();

    let provided = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer ").or_else(|| s.strip_prefix("bearer ")))
        .map(|s| s.trim())
        .or_else(|| query_token.map(|s| s.trim()).filter(|s| !s.is_empty()));

    if let Some(tok) = provided {
        if tok == expected {
            return Ok(());
        }
        return Err(json_err(StatusCode::UNAUTHORIZED, "Invalid API token"));
    }

    let is_loopback = peer_ip.map(|ip| ip.is_loopback()).unwrap_or(true);
    if is_loopback {
        Ok(())
    } else {
        Err(json_err(
            StatusCode::UNAUTHORIZED,
            "Bearer token required for LAN clients",
        ))
    }
}

fn sync_watcher_from_db(state: &ApiState) {
    if let Ok(folders) = state.db.list_folders() {
        let paths: Vec<PathBuf> = folders.into_iter().map(|f| PathBuf::from(f.path)).collect();
        state.watcher.sync_paths(paths);
    }
}

pub fn build_router(state: ApiState) -> Router {
    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any)
        .expose_headers(Any);

    Router::new()
        .route("/api/v1/health", get(handle_health))
        .route("/api/v1/stats", get(handle_stats))
        .route("/api/v1/openapi.json", get(handle_openapi))
        .route("/api/v1/fonts", get(handle_list_fonts))
        .route("/api/v1/fonts/{id}", get(handle_get_font))
        .route("/api/v1/fonts/{id}/file", get(handle_get_font_file))
        .route("/api/v1/fonts/{id}/inspect", get(handle_inspect_font))
        .route("/api/v1/fonts/resolve", post(handle_resolve_fonts))
        .route("/api/v1/fonts/match-image", post(handle_match_fonts_by_glyphs))
        .route("/api/v1/ocr/status", get(handle_ocr_status))
        .route(
            "/api/v1/ocr/recognize",
            post(handle_ocr_recognize).layer(DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
        .route("/api/v1/ocr/test-http", post(handle_ocr_test_http))
        .route("/api/v1/fonts/package", post(handle_package_fonts))
        .route(
            "/api/v1/fonts/import-file",
            post(handle_import_font_file).layer(DefaultBodyLimit::max(64 * 1024 * 1024)),
        )
        .route("/api/v1/fonts/{id}/activate", post(handle_activate_font))
        .route("/api/v1/fonts/{id}/deactivate", post(handle_deactivate_font))
        .route("/api/v1/fonts/{id}/apply", post(handle_apply_font))
        .route("/api/v1/fonts/{id}/favorite", post(handle_set_favorite))
        .route("/api/v1/fonts/{id}/tags", post(handle_set_tags))
        .route("/api/v1/fonts/{id}/rename", post(handle_rename_font_file))
        .route("/api/v1/fonts/license", post(handle_set_fonts_license))
        .route("/api/v1/fonts/curate", post(handle_batch_curate_fonts))
        .route("/api/v1/fonts/curate/history", get(handle_list_curation_history))
        .route("/api/v1/fonts/curate/undo", post(handle_undo_last_curation))
        .route(
            "/api/v1/fonts/license-evidence",
            get(handle_list_license_evidence).post(handle_save_license_evidence),
        )
        .route("/api/v1/license-reference/{id}", get(handle_get_license_reference))
        .route("/api/v1/target", get(handle_get_target))
        .route(
            "/api/v1/target/extract-fonts",
            post(handle_extract_active_app_fonts),
        )
        .route(
            "/api/v1/folders",
            get(handle_list_folders).post(handle_add_folder),
        )
        .route("/api/v1/folders/import-paths", post(handle_import_paths))
        .route("/api/v1/folders/{id}", delete(handle_remove_folder))
        .route("/api/v1/folders/{id}/rescan", post(handle_rescan_folder))
        .route("/api/v1/folders/{id}/options", post(handle_set_folder_options))
        .route(
            "/api/v1/folders/{id}/import-fonts",
            post(handle_import_fonts_to_folder),
        )
        .route(
            "/api/v1/collections",
            get(handle_list_collections).post(handle_create_collection),
        )
        .route(
            "/api/v1/collections/reorder",
            post(handle_reorder_collections),
        )
        .route(
            "/api/v1/collections/{id}",
            patch(handle_update_collection).delete(handle_delete_collection),
        )
        .route(
            "/api/v1/collections/{id}/pin",
            post(handle_set_collection_pinned),
        )
        .route(
            "/api/v1/collections/{id}/fonts",
            post(handle_toggle_collection_font),
        )
        .route("/api/v1/rescan", post(handle_rescan))
        .route("/api/v1/fs/list", get(handle_fs_list))
        .route("/api/v1/fs/reveal", post(handle_fs_reveal))
        .route("/api/v1/fs/copy-files", post(handle_fs_copy_files))
        .route(
            "/api/v1/logs",
            get(handle_get_logs)
                .post(handle_append_log)
                .delete(handle_clear_logs),
        )
        .route("/api/v1/logs/open-folder", post(handle_open_logs_folder))
        .route(
            "/api/v1/settings",
            get(handle_get_settings).post(handle_save_settings),
        )
        .route(
            "/api/v1/settings/regenerate-token",
            post(handle_regenerate_token),
        )
        .route("/api/v1/cloud/test", post(handle_cloud_test))
        .route("/api/v1/cloud/public/test", post(handle_public_catalog_test))
        .route("/api/v1/cloud/public/refresh", post(handle_public_catalog_refresh))
        .route(
            "/api/v1/cloud/public/publish-index",
            post(handle_publish_public_slim_index),
        )
        .route(
            "/api/v1/cloud/public/publish-preview",
            post(handle_get_publish_preview),
        )
        .route(
            "/api/v1/cloud/public/publish-registry",
            post(handle_publish_license_registry),
        )
        .route(
            "/api/v1/cloud/public/apply-registry",
            post(handle_apply_cached_license_registry),
        )
        .route("/api/v1/cloud/cache", get(handle_get_cloud_cache))
        .route("/api/v1/cloud/cache/clear", post(handle_clear_cloud_cache))
        .route("/api/v1/cloud/sync", post(handle_cloud_sync))
        .route("/api/v1/cloud/sync-fonts", post(handle_sync_fonts))
        .route("/api/v1/cloud/unsync-fonts", post(handle_unsync_fonts))
        .route("/api/v1/cloud/excluded", get(handle_list_cloud_excluded))
        .route("/api/v1/cloud/sync-folder", post(handle_sync_folder))
        .route("/api/v1/cloud/fonts/{id}/upload", post(handle_cloud_upload))
        .route(
            "/api/v1/cloud/fonts/{id}/download",
            post(handle_cloud_download),
        )
        .route(
            "/api/v1/documents/extract-fonts",
            post(handle_extract_document_fonts).layer(DefaultBodyLimit::max(64 * 1024 * 1024)),
        )
        .route("/api/v1/collections/{id}/export", get(handle_export_collection))
        .route(
            "/api/v1/fonts/{id}/coverage",
            get(handle_font_coverage).post(handle_font_coverage_post),
        )
        .route("/api/v1/fonts/{id}/glyphs", get(handle_list_font_glyphs))
        .route("/api/v1/audit", get(handle_library_audit))
        .route("/api/v1/fonts/{id}/remove", post(handle_remove_font_entry))
        .route("/api/v1/ai/proxy", post(handle_ai_proxy))
        .route("/api/v1/tasks/cancel", post(handle_cancel_tasks))
        .route("/api/v1/ws", get(handle_ws_upgrade))
        .layer(cors)
        .with_state(state)
}

pub async fn start_local_api_server(
    state: ApiState,
    preferred_port: u16,
    allow_lan: bool,
) -> Result<ApiServerInfo, String> {
    let host = if allow_lan { "0.0.0.0" } else { "127.0.0.1" };
    let mut bound_listener: Option<(TcpListener, u16)> = None;

    for port in preferred_port..=preferred_port.saturating_add(20) {
        let addr = format!("{}:{}", host, port);
        if let Ok(listener) = TcpListener::bind(&addr).await {
            bound_listener = Some((listener, port));
            break;
        }
    }

    let (listener, port) = bound_listener
        .ok_or_else(|| format!("无法绑定本地接口端口 {}..{}", preferred_port, preferred_port + 20))?;

    let token = state
        .settings
        .lock()
        .map(|s| s.api_token.clone())
        .unwrap_or_default();

    let lan_url = if allow_lan {
        detect_lan_ip().map(|ip| format!("http://{}:{}", ip, port))
    } else {
        None
    };

    let info = ApiServerInfo {
        running: true,
        port,
        base_url: format!("http://127.0.0.1:{}", port),
        ws_url: format!("ws://127.0.0.1:{}/api/v1/ws", port),
        lan_url,
        token,
    };

    let app = build_router(state);
    tokio::spawn(async move {
        let _ = axum::serve(
            listener,
            app.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .await;
    });

    Ok(info)
}

fn detect_lan_ip() -> Option<String> {
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("8.8.8.8:80").ok()?;
    let addr = socket.local_addr().ok()?;
    Some(addr.ip().to_string())
}

async fn handle_health(State(state): State<ApiState>) -> Response {
    let stats = state.db.get_stats().ok();
    let target = state.tracker.current();
    let port_info = state
        .settings
        .lock()
        .map(|s| (s.api_port, s.api_token.clone()))
        .ok();
    Json(serde_json::json!({
        "ok": true,
        "service": "ShibaFont Local Bridge API",
        "version": "0.1.0",
        "stats": stats,
        "targetApp": target,
        "configuredPort": port_info.as_ref().map(|x| x.0),
    }))
    .into_response()
}

async fn handle_stats(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    match state.db.get_stats() {
        Ok(stats) => Json(serde_json::json!({ "ok": true, "stats": stats })).into_response(),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn handle_list_fonts(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(params): Query<ApiFontsParams>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, params.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let query = FontQuery {
        q: params.q,
        source: params.source,
        folder_id: params.folder_id,
        folder_path_prefix: params.folder_path_prefix,
        collection_id: params.collection_id,
        activated_only: params.activated,
        favorite_only: params.favorite,
        sort: params.sort,
        limit: params.limit,
        offset: params.offset,
    };
    match state.db.query_fonts(&query) {
        Ok(fonts) => Json(serde_json::json!({
            "ok": true,
            "count": fonts.len(),
            "fonts": fonts,
        }))
        .into_response(),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn handle_get_font(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Path(id): Path<String>,
    Query(q): Query<TokenQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    match state.db.get_font_by_id(&id) {
        Ok(Some(font)) => Json(serde_json::json!({ "ok": true, "font": font })).into_response(),
        Ok(None) => json_err(StatusCode::NOT_FOUND, "Font not found"),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn handle_get_font_file(
    State(state): State<ApiState>,
    Path(id): Path<String>,
    Query(q): Query<FontFileQuery>,
) -> Response {
    let font = match state.db.get_font_by_id(&id) {
        Ok(Some(f)) => f,
        Ok(None) => return json_err(StatusCode::NOT_FOUND, "Font not found"),
        Err(e) => return json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    };

    let preview_header = HeaderName::from_static("x-shibafont-preview");
    let mut path = PathBuf::from(&font.file_path);

    if !path.is_file()
        && q.mode.as_deref() == Some("preview")
        && font
            .preview_key
            .as_deref()
            .is_some_and(|k| !k.trim().is_empty())
    {
        let cfg_opt = state.settings.lock().ok().map(|g| g.clone());
        if let Some(cfg) = cfg_opt {
            if let Ok(preview_path) =
                r2_sync::download_preview_subset_to_cache(&state.db, &cfg, &font).await
            {
                if let Ok(bytes) = tokio::fs::read(&preview_path).await {
                    let (_, mime) = crate::font_subset::preview_subset_ext_and_mime(&bytes);
                    return (
                        StatusCode::OK,
                        [
                            (header::CONTENT_TYPE, mime),
                            (header::CACHE_CONTROL, "public, max-age=86400"),
                            (preview_header, "subset"),
                        ],
                        bytes,
                    )
                        .into_response();
                }
            }
        }
    }

    if !path.is_file()
        && (font.file_path.starts_with("cloud://")
            || font.cloud_synced
            || font.source_type == "public")
    {
        let cfg = match state.settings.lock() {
            Ok(g) => g.clone(),
            Err(e) => return json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
        };
        match r2_sync::download_font_from_cloud(&state.db, &cfg, &font).await {
            Ok(local_path) => {
                path = PathBuf::from(local_path);
            }
            Err(e) => return json_err(StatusCode::NOT_FOUND, e),
        }
    }
    if !path.is_file() {
        return json_err(StatusCode::NOT_FOUND, "Font file not cached locally");
    }

    match tokio::fs::read(&path).await {
        Ok(bytes) => {
            let mime = match font.file_ext.as_str() {
                "otf" => "font/otf",
                "woff2" => "font/woff2",
                "ttc" => "font/collection",
                _ => "font/ttf",
            };
            (
                StatusCode::OK,
                [
                    (header::CONTENT_TYPE, mime),
                    (header::CACHE_CONTROL, "public, max-age=86400"),
                    (preview_header, "full"),
                ],
                bytes,
            )
                .into_response()
        }
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

async fn handle_activate_font(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Path(id): Path<String>,
    Query(q): Query<TokenQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let mut font = match state.db.get_font_by_id(&id) {
        Ok(Some(f)) => f,
        Ok(None) => return json_err(StatusCode::NOT_FOUND, "Font not found"),
        Err(e) => return json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    if !font.is_installed
        && (font.file_path.starts_with("cloud://")
            || ((font.cloud_synced || font.source_type == "public")
                && !StdPath::new(&font.file_path).is_file()))
    {
        let cfg = match state.settings.lock() {
            Ok(g) => g.clone(),
            Err(e) => return json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
        };
        if let Err(e) = r2_sync::download_font_from_cloud(&state.db, &cfg, &font).await {
            return json_err(StatusCode::BAD_REQUEST, format!("自动下载云端字体失败: {}", e));
        }
        font = match state.db.get_font_by_id(&id) {
            Ok(Some(f)) => f,
            Ok(None) => return json_err(StatusCode::NOT_FOUND, "Font not found after download"),
            Err(e) => return json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
    }
    if !font.is_installed {
        if let Err(e) = state.activator.activate(&font.file_path) {
            return json_err(StatusCode::BAD_REQUEST, e);
        }
        let _ = state.db.set_font_activated(&font.id, true);
    }
    let updated = state.db.get_font_by_id(&font.id).ok().flatten().unwrap_or(font);
    let _ = state.ws_tx.send(
        serde_json::json!({
            "event": "font_activated",
            "fontId": updated.id,
            "displayName": updated.display_name,
            "postscriptName": updated.postscript_name,
        })
        .to_string(),
    );
    Json(serde_json::json!({ "ok": true, "font": updated, "activated": true })).into_response()
}

async fn handle_deactivate_font(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Path(id): Path<String>,
    Query(q): Query<TokenQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let font = match state.db.get_font_by_id(&id) {
        Ok(Some(f)) => f,
        Ok(None) => return json_err(StatusCode::NOT_FOUND, "Font not found"),
        Err(e) => return json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    if font.is_installed {
        return json_err(StatusCode::BAD_REQUEST, "系统已安装字体不可临时卸载");
    }
    if let Err(e) = state.activator.deactivate(&font.file_path) {
        return json_err(StatusCode::BAD_REQUEST, e);
    }
    let _ = state.db.set_font_activated(&font.id, false);
    let updated = state.db.get_font_by_id(&font.id).ok().flatten().unwrap_or(font);
    let _ = state.ws_tx.send(
        serde_json::json!({
            "event": "font_deactivated",
            "fontId": updated.id,
        })
        .to_string(),
    );
    Json(serde_json::json!({ "ok": true, "font": updated, "activated": false })).into_response()
}

async fn handle_apply_font(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Path(id): Path<String>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<ApplyRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let mut font = match state.db.get_font_by_id(&id) {
        Ok(Some(f)) => f,
        Ok(None) => return json_err(StatusCode::NOT_FOUND, "Font not found"),
        Err(e) => return json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    };

    if font.file_path.starts_with("cloud://")
        || ((font.cloud_synced || font.source_type == "public") && !StdPath::new(&font.file_path).is_file())
    {
        let cfg = match state.settings.lock() {
            Ok(g) => g.clone(),
            Err(e) => return json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
        };
        if let Err(e) = r2_sync::download_font_from_cloud(&state.db, &cfg, &font).await {
            return json_err(StatusCode::BAD_REQUEST, format!("自动下载云端字体失败: {}", e));
        }
        font = match state.db.get_font_by_id(&id) {
            Ok(Some(f)) => f,
            Ok(None) => return json_err(StatusCode::NOT_FOUND, "Font not found after download"),
            Err(e) => return json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
    }

    let target = body.target.clone();
    let db = state.db.clone();
    let activator = state.activator.clone();
    let tracker = state.tracker.clone();

    let res = tokio::task::spawn_blocking(move || {
        apply_font_to_target(&db, &activator, &tracker, &font, target.as_deref())
    })
    .await;

    match res {
        Ok(Ok(applied)) => {
            let _ = state.ws_tx.send(
                serde_json::json!({
                    "event": "font_applied",
                    "fontId": id,
                    "targetApp": applied.target_app,
                    "appliedFontName": applied.applied_font_name,
                })
                .to_string(),
            );
            Json(applied).into_response()
        }
        Ok(Err(e)) => json_err(StatusCode::BAD_REQUEST, e),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

async fn handle_set_favorite(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Path(id): Path<String>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<FavoriteRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    match state.db.set_font_favorite(&id, body.favorite) {
        Ok(_) => Json(serde_json::json!({ "ok": true })).into_response(),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn handle_set_tags(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Path(id): Path<String>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<TagsRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    match state.db.set_font_tags(&id, &body.tags) {
        Ok(_) => Json(serde_json::json!({ "ok": true })).into_response(),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn handle_inspect_font(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Path(id): Path<String>,
    Query(q): Query<TokenQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let font = match state.db.get_font_by_id(&id) {
        Ok(Some(f)) => f,
        Ok(None) => return json_err(StatusCode::NOT_FOUND, "Font not found"),
        Err(e) => return json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    let db = state.db.clone();
    match tokio::task::spawn_blocking(move || -> Result<crate::models::FontInternalInfo, String> {
        if StdPath::new(&font.file_path).is_file() {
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
    {
        Ok(Ok(info)) => Json(serde_json::json!({ "ok": true, "info": info })).into_response(),
        Ok(Err(e)) => json_err(StatusCode::BAD_REQUEST, e),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

async fn handle_resolve_fonts(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<ResolveFontsRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let cfg = match state.settings.lock() {
        Ok(g) => g.clone(),
        Err(e) => return json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    };
    match r2_sync::resolve_and_install_fonts(
        &state.db,
        &state.activator,
        &cfg,
        body.names,
        body.auto_download.unwrap_or(true),
        body.install_mode.as_deref().unwrap_or("install"),
        body.sync_cloud_first.unwrap_or(true),
    )
    .await
    {
        Ok(report) => {
            if report.downloaded > 0 || report.installed_or_activated > 0 {
                let _ = state
                    .ws_tx
                    .send(serde_json::json!({ "event": "library_updated" }).to_string());
            }
            Json(report).into_response()
        }
        Err(e) => json_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn handle_match_fonts_by_glyphs(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<FontImageMatchRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let cfg = match state.settings.lock() {
        Ok(g) => g.clone(),
        Err(e) => return json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    };
    let ws_ev = state.ws_tx.clone();
    let on_progress = std::sync::Arc::new(move |ev: crate::font_matcher::ImageMatchProgressEvent| {
        let _ = ws_ev.send(
            serde_json::json!({ "event": "image_match_progress", "progress": ev }).to_string(),
        );
    });
    match font_matcher::match_fonts_by_glyphs_with_progress(&state.db, &cfg, body, on_progress)
        .await
    {
        Ok(report) => Json(report).into_response(),
        Err(e) => json_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn handle_ocr_status(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let ocr_cfg = match state.settings.lock() {
        Ok(g) => g.ocr.clone(),
        Err(e) => return json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    };
    let data_dir = state.db.data_dir.clone();
    match tokio::task::spawn_blocking(move || ocr::get_ocr_status(&ocr_cfg, Some(&data_dir))).await {
        Ok(status) => Json(status).into_response(),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

async fn handle_ocr_recognize(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<OcrRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let ocr_cfg = match state.settings.lock() {
        Ok(g) => g.ocr.clone(),
        Err(e) => return json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    };
    match ocr::recognize_image(&ocr_cfg, body, Some(&state.db.data_dir)).await {
        Ok(res) => Json(res).into_response(),
        Err(e) => json_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn handle_ocr_test_http(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<OcrConfig>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    match ocr::test_http_ocr(&body).await {
        Ok(message) => Json(serde_json::json!({ "ok": true, "message": message })).into_response(),
        Err(e) => json_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn handle_extract_active_app_fonts(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
    body: Option<Json<ExtractActiveAppRequest>>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let db = state.db.clone();
    let tracker = state.tracker.clone();
    let target = body.and_then(|b| b.0.target);
    match tokio::task::spawn_blocking(move || {
        extract_fonts_from_active_app(&db, &tracker, target.as_deref())
    })
    .await
    {
        Ok(Ok(res)) => Json(res).into_response(),
        Ok(Err(e)) => json_err(StatusCode::BAD_REQUEST, e),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

async fn handle_package_fonts(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<PackageFontsRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let cfg = match state.settings.lock() {
        Ok(g) => g.clone(),
        Err(e) => return json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    };
    let project_path = PathBuf::from(body.project_dir.trim());
    match r2_sync::package_fonts_to_folder(
        &state.db,
        &cfg,
        body.names,
        &project_path,
        body.folder_name.as_deref(),
        body.document_name.as_deref(),
        body.app_label.as_deref(),
        body.auto_download.unwrap_or(true),
        body.sync_cloud_first.unwrap_or(true),
        body.skip_restricted.unwrap_or(false),
    )
    .await
    {
        Ok(report) => {
            if report.downloaded_count > 0 {
                let _ = state
                    .ws_tx
                    .send(serde_json::json!({ "event": "library_updated" }).to_string());
            }
            Json(report).into_response()
        }
        Err(e) => json_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn handle_import_font_file(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<ImportFileQuery>,
    body: Bytes,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let file_name = q
        .file_name
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "imported_font.ttf".to_string());
    let db = state.db.clone();
    let watcher = state.watcher.clone();
    let folder_id_opt = q.folder_id.clone().filter(|s| !s.trim().is_empty());
    let target_dir_opt = q.target_dir.clone().filter(|s| !s.trim().is_empty());
    match tokio::task::spawn_blocking(move || {
        if let Some(fid) = folder_id_opt {
            let (folder, font, _skipped) = scanner::import_font_bytes_to_folder(
                &db,
                &watcher,
                &fid,
                target_dir_opt.as_deref(),
                &file_name,
                &body,
            )?;
            let _ = r2_sync::apply_cached_license_registry_to_local(&db);
            Ok((folder, font))
        } else {
            scanner::import_font_bytes(&db, &watcher, &file_name, &body)
        }
    })
    .await
    {
        Ok(Ok((folder, font))) => {
            let _ = state
                .ws_tx
                .send(serde_json::json!({ "event": "library_updated" }).to_string());
            Json(serde_json::json!({
                "ok": true,
                "folder": folder,
                "font": font,
            }))
            .into_response()
        }
        Ok(Err(e)) => json_err(StatusCode::BAD_REQUEST, e),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

async fn handle_import_paths(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<ImportPathsRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let db = state.db.clone();
    let watcher = state.watcher.clone();
    match tokio::task::spawn_blocking(move || {
        scanner::import_dropped_paths(&db, &watcher, &body.paths)
    })
    .await
    {
        Ok(Ok(report)) => {
            let _ = state.ws_tx.send(
                serde_json::json!({
                    "event": "library_updated",
                    "totalFonts": report.total_fonts,
                })
                .to_string(),
            );
            Json(serde_json::json!({ "ok": true, "report": report })).into_response()
        }
        Ok(Err(e)) => json_err(StatusCode::BAD_REQUEST, e),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

async fn handle_import_fonts_to_folder(
    State(state): State<ApiState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<ImportFolderFontsRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let db = state.db.clone();
    let watcher = state.watcher.clone();
    match tokio::task::spawn_blocking(move || {
        let rep = scanner::import_fonts_to_folder(
            &db,
            &watcher,
            &id,
            body.target_dir.as_deref(),
            &body.paths,
        )?;
        let _ = r2_sync::apply_cached_license_registry_to_local(&db);
        Ok::<crate::models::ImportToFolderReport, String>(rep)
    })
    .await
    {
        Ok(Ok(report)) => {
            let _ = state.ws_tx.send(
                serde_json::json!({
                    "event": "library_updated",
                    "totalFonts": report.total_fonts,
                })
                .to_string(),
            );
            Json(serde_json::json!({ "ok": true, "report": report })).into_response()
        }
        Ok(Err(e)) => json_err(StatusCode::BAD_REQUEST, e),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

async fn handle_get_target(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    Json(serde_json::json!({
        "ok": true,
        "target": state.tracker.current(),
    }))
    .into_response()
}

async fn handle_list_folders(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    match state.db.list_folders() {
        Ok(folders) => Json(serde_json::json!({ "ok": true, "folders": folders })).into_response(),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn handle_add_folder(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<AddFolderRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let clean = body.path.trim().to_string();
    if !StdPath::new(&clean).is_dir() {
        return json_err(StatusCode::BAD_REQUEST, format!("目录不存在: {}", clean));
    }

    let db = state.db.clone();
    let name = body.name.clone();
    let folder = match tokio::task::spawn_blocking(move || db.add_folder(&clean, name.as_deref()))
        .await
    {
        Ok(Ok(f)) => f,
        Ok(Err(e)) => return json_err(StatusCode::BAD_REQUEST, e),
        Err(e) => return json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    };

    sync_watcher_from_db(&state);

    let db2 = state.db.clone();
    let fid = folder.id.clone();
    match tokio::task::spawn_blocking(move || scanner::scan_single_folder(&db2, &fid, None)).await {
        Ok(Ok(report)) => {
            let _ = state.ws_tx.send(
                serde_json::json!({
                    "event": "library_updated",
                    "totalFonts": report.total_fonts,
                })
                .to_string(),
            );
            Json(serde_json::json!({
                "ok": true,
                "folder": folder,
                "report": report,
            }))
            .into_response()
        }
        Ok(Err(e)) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

async fn handle_remove_folder(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Path(id): Path<String>,
    Query(q): Query<TokenQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let db = state.db.clone();
    match tokio::task::spawn_blocking(move || db.remove_folder(&id)).await {
        Ok(Ok(())) => {
            sync_watcher_from_db(&state);
            let _ = state
                .ws_tx
                .send(serde_json::json!({ "event": "library_updated" }).to_string());
            Json(serde_json::json!({ "ok": true })).into_response()
        }
        Ok(Err(e)) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

#[derive(Debug, Deserialize)]
struct RescanFolderQuery {
    token: Option<String>,
    #[serde(alias = "subfolderPath")]
    subfolder_path: Option<String>,
}

async fn handle_rescan_folder(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Path(id): Path<String>,
    Query(q): Query<RescanFolderQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let db = state.db.clone();
    let sub = q.subfolder_path;
    match tokio::task::spawn_blocking(move || {
        scanner::scan_single_folder(&db, &id, sub.as_deref())
    })
    .await
    {
        Ok(Ok(report)) => {
            let _ = state.ws_tx.send(
                serde_json::json!({
                    "event": "library_updated",
                    "totalFonts": report.total_fonts,
                })
                .to_string(),
            );
            Json(serde_json::json!({ "ok": true, "report": report })).into_response()
        }
        Ok(Err(e)) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

async fn handle_list_collections(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    match state.db.list_collections() {
        Ok(collections) => {
            Json(serde_json::json!({ "ok": true, "collections": collections })).into_response()
        }
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn handle_create_collection(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<CreateCollectionRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    match state.db.create_collection(&body.name, body.color.as_deref()) {
        Ok(collection) => {
            Json(serde_json::json!({ "ok": true, "collection": collection })).into_response()
        }
        Err(e) => json_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn handle_update_collection(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Path(id): Path<String>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<UpdateCollectionRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    match state
        .db
        .update_collection(&id, &body.name, body.color.as_deref())
    {
        Ok(collection) => {
            Json(serde_json::json!({ "ok": true, "collection": collection })).into_response()
        }
        Err(e) => json_err(StatusCode::BAD_REQUEST, e),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PinCollectionRequest {
    pinned: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReorderCollectionsRequest {
    ordered_ids: Vec<String>,
}

async fn handle_set_collection_pinned(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Path(id): Path<String>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<PinCollectionRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    match state.db.set_collection_pinned(&id, body.pinned) {
        Ok(collection) => {
            Json(serde_json::json!({ "ok": true, "collection": collection })).into_response()
        }
        Err(e) => json_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn handle_reorder_collections(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<ReorderCollectionsRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    match state.db.reorder_collections(&body.ordered_ids) {
        Ok(_) => Json(serde_json::json!({ "ok": true })).into_response(),
        Err(e) => json_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn handle_delete_collection(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Path(id): Path<String>,
    Query(q): Query<TokenQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    match state.db.delete_collection(&id) {
        Ok(_) => Json(serde_json::json!({ "ok": true })).into_response(),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn handle_toggle_collection_font(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Path(id): Path<String>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<ToggleCollectionRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    match state
        .db
        .toggle_font_collection(&body.font_id, &id, body.member)
    {
        Ok(_) => Json(serde_json::json!({ "ok": true })).into_response(),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn handle_rescan(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let scan_sys = state
        .settings
        .lock()
        .map(|s| s.scan_system_fonts)
        .unwrap_or(true);
    let db = state.db.clone();
    let ws_tx = state.ws_tx.clone();
    state.cancel_flag.store(false, Ordering::SeqCst);
    let cancel = state.cancel_flag.clone();
    let ws_progress = ws_tx.clone();
    match tokio::task::spawn_blocking(move || {
        scanner::scan_all_sources_with_progress(&db, scan_sys, &cancel, |ev| {
            let _ = ws_progress.send(
                serde_json::json!({ "event": "task_progress", "progress": ev }).to_string(),
            );
        })
    })
    .await
    {
        Ok(Ok(report)) => {
            let _ = ws_tx.send(
                serde_json::json!({
                    "event": "library_updated",
                    "totalFonts": report.total_fonts,
                })
                .to_string(),
            );
            Json(serde_json::json!({ "ok": true, "report": report })).into_response()
        }
        Ok(Err(e)) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

fn build_shortcuts() -> Vec<FsDirectoryEntry> {
    let mut list = Vec::new();
    if let Some(p) = dirs::desktop_dir() {
        list.push(FsDirectoryEntry {
            name: "桌面".to_string(),
            path: p.to_string_lossy().to_string(),
            is_drive: false,
            font_count: 0,
        });
    }
    if let Some(p) = dirs::download_dir() {
        list.push(FsDirectoryEntry {
            name: "下载".to_string(),
            path: p.to_string_lossy().to_string(),
            is_drive: false,
            font_count: 0,
        });
    }
    if let Some(p) = dirs::document_dir() {
        list.push(FsDirectoryEntry {
            name: "文档".to_string(),
            path: p.to_string_lossy().to_string(),
            is_drive: false,
            font_count: 0,
        });
    }
    if let Some(p) = dirs::home_dir() {
        list.push(FsDirectoryEntry {
            name: "用户目录".to_string(),
            path: p.to_string_lossy().to_string(),
            is_drive: false,
            font_count: 0,
        });
    }
    #[cfg(target_os = "windows")]
    {
        for letter in b'C'..=b'Z' {
            let drive = format!("{}:\\", letter as char);
            if StdPath::new(&drive).exists() {
                list.push(FsDirectoryEntry {
                    name: format!("{} 盘", letter as char),
                    path: drive,
                    is_drive: true,
                    font_count: 0,
                });
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        list.push(FsDirectoryEntry {
            name: "根目录 /".to_string(),
            path: "/".to_string(),
            is_drive: true,
            font_count: 0,
        });
    }
    list
}

fn count_immediate_fonts(dir: &StdPath) -> usize {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    let mut count = 0usize;
    for entry in entries.flatten().take(400) {
        let p = entry.path();
        if p.is_file() && scanner::is_supported_font_path(&p) {
            count += 1;
        }
    }
    count
}

async fn handle_fs_list(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<FsListQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }

    let raw_path = q.path.unwrap_or_default().trim().to_string();
    let res = tokio::task::spawn_blocking(move || -> Result<FsListResponse, String> {
        let shortcuts = build_shortcuts();

        if raw_path.is_empty() {
            // Show drives + home directory at root overview
            let mut root_entries = Vec::new();
            #[cfg(target_os = "windows")]
            {
                for s in &shortcuts {
                    if s.is_drive {
                        root_entries.push(FsDirectoryEntry {
                            name: s.name.clone(),
                            path: s.path.clone(),
                            is_drive: true,
                            font_count: count_immediate_fonts(StdPath::new(&s.path)),
                        });
                    }
                }
            }
            #[cfg(not(target_os = "windows"))]
            {
                let start = dirs::home_dir().unwrap_or_else(|| PathBuf::from("/"));
                return list_directory_path(&start, shortcuts);
            }
            return Ok(FsListResponse {
                ok: true,
                current_path: String::new(),
                parent_path: None,
                entries: root_entries,
                shortcuts,
            });
        }

        let target = PathBuf::from(&raw_path);
        if !target.is_dir() {
            return Err(format!("目录不存在或无权访问: {}", raw_path));
        }
        list_directory_path(&target, shortcuts)
    })
    .await;

    match res {
        Ok(Ok(body)) => Json(body).into_response(),
        Ok(Err(e)) => json_err(StatusCode::BAD_REQUEST, e),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

fn list_directory_path(
    target: &StdPath,
    shortcuts: Vec<FsDirectoryEntry>,
) -> Result<FsListResponse, String> {
    let read_dir = std::fs::read_dir(target).map_err(|e| format!("无法读取目录: {}", e))?;
    let mut entries = Vec::new();
    for item in read_dir.flatten() {
        let p = item.path();
        if !p.is_dir() {
            continue;
        }
        let name = item.file_name().to_string_lossy().to_string();
        if name.starts_with('$') || name == "System Volume Information" {
            continue;
        }
        let font_count = count_immediate_fonts(&p);
        entries.push(FsDirectoryEntry {
            name,
            path: p.to_string_lossy().to_string(),
            is_drive: false,
            font_count,
        });
    }
    entries.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));

    let current_path = target.to_string_lossy().to_string();
    let parent_path = target.parent().map(|p| p.to_string_lossy().to_string());

    Ok(FsListResponse {
        ok: true,
        current_path,
        parent_path,
        entries,
        shortcuts,
    })
}

async fn handle_fs_reveal(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<RevealRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    match crate::reveal_in_explorer_impl(&body.path) {
        Ok(_) => Json(serde_json::json!({ "ok": true })).into_response(),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn handle_fs_copy_files(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<CopyFilesRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    match crate::copy_files_to_clipboard_impl(&body.paths) {
        Ok(copied) => Json(serde_json::json!({ "ok": true, "copied": copied })).into_response(),
        Err(e) => json_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn handle_get_settings(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    match state.settings.lock() {
        Ok(s) => Json(serde_json::json!({ "ok": true, "settings": s.clone() })).into_response(),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

async fn handle_save_settings(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
    Json(settings): Json<AppSettings>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    if let Err(e) = state.db.save_settings(&settings) {
        return json_err(StatusCode::INTERNAL_SERVER_ERROR, e);
    }
    if let Err(err) = crate::apply_launch_at_startup(settings.launch_at_startup) {
        crate::logger::warn("autostart", format!("Failed to update launch-at-startup via API: {}", err));
    }
    if let Ok(mut guard) = state.settings.lock() {
        *guard = settings.clone();
    }
    Json(serde_json::json!({ "ok": true, "settings": settings })).into_response()
}

async fn handle_regenerate_token(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let new_token = format!("sf_{}", uuid::Uuid::new_v4().simple());
    let updated = {
        let Ok(mut guard) = state.settings.lock() else {
            return json_err(StatusCode::INTERNAL_SERVER_ERROR, "Settings lock failed");
        };
        guard.api_token = new_token.clone();
        guard.clone()
    };
    if let Err(e) = state.db.save_settings(&updated) {
        return json_err(StatusCode::INTERNAL_SERVER_ERROR, e);
    }
    Json(serde_json::json!({ "ok": true, "token": new_token })).into_response()
}

async fn handle_cloud_test(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<CloudTestRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let cfg = match body.settings {
        Some(s) => s,
        None => match state.settings.lock() {
            Ok(g) => g.clone(),
            Err(e) => return json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
        },
    };
    match r2_sync::test_connection(&cfg).await {
        Ok(msg) => Json(serde_json::json!({ "ok": true, "message": msg })).into_response(),
        Err(e) => json_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn handle_public_catalog_test(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<CloudTestRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let cfg = match body.settings {
        Some(s) => s,
        None => match state.settings.lock() {
            Ok(g) => g.clone(),
            Err(e) => return json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
        },
    };
    match r2_sync::test_public_catalog_connection(&cfg.public_catalog).await {
        Ok(msg) => Json(serde_json::json!({ "ok": true, "message": msg })).into_response(),
        Err(e) => json_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn handle_public_catalog_refresh(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<CloudTestRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let cfg = match body.settings {
        Some(s) => s,
        None => match state.settings.lock() {
            Ok(g) => g.clone(),
            Err(e) => return json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
        },
    };
    match r2_sync::refresh_public_catalog_cache(&state.db, &cfg).await {
        Ok(msg) => Json(serde_json::json!({ "ok": true, "message": msg })).into_response(),
        Err(e) => json_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn handle_publish_public_slim_index(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<CloudTestRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let cfg = match body.settings {
        Some(s) => s,
        None => match state.settings.lock() {
            Ok(g) => g.clone(),
            Err(e) => return json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
        },
    };
    match r2_sync::publish_public_slim_index(&state.db, &cfg).await {
        Ok(msg) => Json(serde_json::json!({ "ok": true, "message": msg })).into_response(),
        Err(e) => json_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn handle_cloud_sync(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<CloudSyncRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let cfg = match state.settings.lock() {
        Ok(g) => g.clone(),
        Err(e) => return json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    };
    state.cancel_flag.store(false, Ordering::SeqCst);
    let ws_progress = state.ws_tx.clone();
    match r2_sync::sync_all_with_progress(
        &state.db,
        &cfg,
        body.include_system.unwrap_or(false),
        state.cancel_flag.clone(),
        move |ev| {
            let _ = ws_progress.send(
                serde_json::json!({ "event": "task_progress", "progress": ev }).to_string(),
            );
        },
    )
    .await
    {
        Ok(summary) => {
            let _ = state
                .ws_tx
                .send(serde_json::json!({ "event": "library_updated" }).to_string());
            Json(summary).into_response()
        }
        Err(e) => json_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn handle_sync_fonts(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<SyncFontsRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let cfg = match state.settings.lock() {
        Ok(g) => g.clone(),
        Err(e) => return json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    };
    state.cancel_flag.store(false, Ordering::SeqCst);
    let ws_progress = state.ws_tx.clone();
    match r2_sync::sync_specific_fonts_with_progress(
        &state.db,
        &cfg,
        &body.font_ids,
        state.cancel_flag.clone(),
        move |ev| {
            let _ = ws_progress.send(
                serde_json::json!({ "event": "task_progress", "progress": ev }).to_string(),
            );
        },
    )
    .await
    {
        Ok(summary) => {
            let _ = state
                .ws_tx
                .send(serde_json::json!({ "event": "library_updated" }).to_string());
            Json(summary).into_response()
        }
        Err(e) => json_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn handle_unsync_fonts(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<UnsyncFontsRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let cfg = match state.settings.lock() {
        Ok(g) => g.clone(),
        Err(e) => return json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    };
    state.cancel_flag.store(false, Ordering::SeqCst);
    let ws_progress = state.ws_tx.clone();
    match r2_sync::unsync_fonts_from_cloud_with_progress(
        &state.db,
        &cfg,
        &body.font_ids,
        body.delete_remote.unwrap_or(true),
        state.cancel_flag.clone(),
        move |ev| {
            let _ = ws_progress.send(
                serde_json::json!({ "event": "task_progress", "progress": ev }).to_string(),
            );
        },
    )
    .await
    {
        Ok(summary) => {
            let _ = state
                .ws_tx
                .send(serde_json::json!({ "event": "library_updated" }).to_string());
            Json(summary).into_response()
        }
        Err(e) => json_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn handle_list_cloud_excluded(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let cfg = match state.settings.lock() {
        Ok(g) => g.clone(),
        Err(e) => return json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    };
    r2_sync::refresh_local_exclusions_from_remote(&state.db, &cfg).await;
    match state.db.list_cloud_excluded_shas() {
        Ok(shas) => Json(serde_json::json!({ "shas": shas })).into_response(),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn handle_sync_folder(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<SyncFolderRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let cfg = match state.settings.lock() {
        Ok(g) => g.clone(),
        Err(e) => return json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    };
    state.cancel_flag.store(false, Ordering::SeqCst);
    let ws_progress = state.ws_tx.clone();
    match r2_sync::sync_folder_with_progress(
        &state.db,
        &cfg,
        &body.folder_id,
        state.cancel_flag.clone(),
        move |ev| {
            let _ = ws_progress.send(
                serde_json::json!({ "event": "task_progress", "progress": ev }).to_string(),
            );
        },
    )
    .await
    {
        Ok(summary) => {
            let _ = state
                .ws_tx
                .send(serde_json::json!({ "event": "library_updated" }).to_string());
            Json(summary).into_response()
        }
        Err(e) => json_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn handle_get_publish_preview(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
    body: Option<Json<PublishRegistryRequest>>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let cfg = match body.and_then(|b| b.0.settings_override) {
        Some(s) => s,
        None => match state.settings.lock() {
            Ok(g) => g.clone(),
            Err(e) => return json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
        },
    };
    let db = state.db.clone();
    match tokio::task::spawn_blocking(move || r2_sync::compute_publish_preview(&db, &cfg)).await {
        Ok(Ok(summary)) => Json(summary).into_response(),
        Ok(Err(e)) => json_err(StatusCode::BAD_REQUEST, e),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

async fn handle_publish_license_registry(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
    body: Option<Json<PublishRegistryRequest>>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let payload = body.map(|b| b.0).unwrap_or_default();
    let cfg = match payload.settings_override {
        Some(s) => s,
        None => match state.settings.lock() {
            Ok(g) => g.clone(),
            Err(e) => return json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
        },
    };
    match r2_sync::publish_license_registry(&state.db, &cfg, payload.only_verified.unwrap_or(false))
        .await
    {
        Ok(message) => {
            let _ = state
                .ws_tx
                .send(serde_json::json!({ "event": "library_updated" }).to_string());
            Json(serde_json::json!({ "ok": true, "message": message })).into_response()
        }
        Err(e) => json_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn handle_apply_cached_license_registry(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let db = state.db.clone();
    match tokio::task::spawn_blocking(move || r2_sync::apply_cached_license_registry_to_local(&db))
        .await
    {
        Ok(Ok(updated)) => {
            if updated > 0 {
                let _ = state
                    .ws_tx
                    .send(serde_json::json!({ "event": "library_updated" }).to_string());
            }
            Json(serde_json::json!({ "ok": true, "updated": updated })).into_response()
        }
        Ok(Err(e)) => json_err(StatusCode::BAD_REQUEST, e),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

async fn handle_cloud_upload(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Path(id): Path<String>,
    Query(q): Query<TokenQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let cfg = match state.settings.lock() {
        Ok(g) => g.clone(),
        Err(e) => return json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    };
    let font = match state.db.get_font_by_id(&id) {
        Ok(Some(f)) => f,
        Ok(None) => return json_err(StatusCode::NOT_FOUND, "Font not found"),
        Err(e) => return json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    match r2_sync::upload_single_font(&state.db, &cfg, &font).await {
        Ok(key) => Json(serde_json::json!({ "ok": true, "cloudKey": key })).into_response(),
        Err(e) => json_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn handle_cloud_download(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Path(id): Path<String>,
    Query(q): Query<TokenQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let cfg = match state.settings.lock() {
        Ok(g) => g.clone(),
        Err(e) => return json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    };
    let font = match state.db.get_font_by_id(&id) {
        Ok(Some(f)) => f,
        Ok(None) => return json_err(StatusCode::NOT_FOUND, "Font not found"),
        Err(e) => return json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    match r2_sync::download_font_from_cloud(&state.db, &cfg, &font).await {
        Ok(path) => Json(serde_json::json!({ "ok": true, "localPath": path })).into_response(),
        Err(e) => json_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn handle_ws_upgrade(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
    ws: WebSocketUpgrade,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    ws.on_upgrade(move |socket| handle_ws_connection(socket, state))
}

async fn handle_ws_connection(mut socket: WebSocket, state: ApiState) {
    let mut rx = state.ws_tx.subscribe();
    let hello = serde_json::json!({
        "event": "connected",
        "target": state.tracker.current(),
    })
    .to_string();
    let _ = socket.send(Message::Text(hello.into())).await;

    loop {
        tokio::select! {
            msg = rx.recv() => {
                match msg {
                    Ok(txt) => {
                        if socket.send(Message::Text(txt.into())).await.is_err() {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(_) => break,
                }
            }
            incoming = socket.recv() => {
                match incoming {
                    Some(Ok(Message::Ping(p))) => {
                        let _ = socket.send(Message::Pong(p)).await;
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    _ => {}
                }
            }
        }
    }
}

async fn handle_extract_document_fonts(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<ImportFileQuery>,
    body: Bytes,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let file_name = q
        .file_name
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "document.pptx".to_string());
    let bytes = body.to_vec();
    match tokio::task::spawn_blocking(move || {
        doc_parser::extract_fonts_from_document_bytes(&file_name, &bytes)
    })
    .await
    {
        Ok(Ok(res)) => Json(res).into_response(),
        Ok(Err(e)) => json_err(StatusCode::BAD_REQUEST, e),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

async fn handle_export_collection(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Path(id): Path<String>,
    Query(q): Query<TokenQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let db = state.db.clone();
    match tokio::task::spawn_blocking(move || scanner::export_collection_zip_bytes(&db, &id)).await
    {
        Ok(Ok((file_name, bytes, _report))) => {
            let ascii_name: String = file_name
                .chars()
                .map(|c| {
                    if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') {
                        c
                    } else {
                        '_'
                    }
                })
                .collect();
            let fallback = if ascii_name.trim_matches('_').is_empty() {
                "shibafont-pack.zip".to_string()
            } else {
                ascii_name
            };
            let disp = format!("attachment; filename=\"{}\"", fallback);
            (
                StatusCode::OK,
                [
                    (header::CONTENT_TYPE, "application/zip".to_string()),
                    (header::CONTENT_DISPOSITION, disp),
                ],
                bytes,
            )
                .into_response()
        }
        Ok(Err(e)) => json_err(StatusCode::BAD_REQUEST, e),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

async fn check_coverage_inner(state: ApiState, id: String, text: String) -> Response {
    let db = state.db.clone();
    match tokio::task::spawn_blocking(move || -> Result<crate::models::TextCoverageResult, String> {
        let font = db
            .get_font_by_id(&id)?
            .ok_or_else(|| "未找到字体".to_string())?;
        scanner::check_text_coverage(&font, &text)
    })
    .await
    {
        Ok(Ok(res)) => Json(res).into_response(),
        Ok(Err(e)) => json_err(StatusCode::BAD_REQUEST, e),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

async fn handle_font_coverage(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Path(id): Path<String>,
    Query(q): Query<CoverageQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    check_coverage_inner(state, id, q.text.unwrap_or_default()).await
}

async fn handle_font_coverage_post(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Path(id): Path<String>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<CoveragePostBody>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    check_coverage_inner(state, id, body.text).await
}

async fn handle_list_font_glyphs(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Path(id): Path<String>,
    Query(q): Query<GlyphsQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let db = state.db.clone();
    match tokio::task::spawn_blocking(move || -> Result<crate::models::GlyphListResponse, String> {
        let font = db
            .get_font_by_id(&id)?
            .ok_or_else(|| "未找到字体".to_string())?;
        scanner::list_font_glyphs(
            &font,
            q.offset.unwrap_or(0),
            q.limit.unwrap_or(180),
            q.q.as_deref(),
        )
    })
    .await
    {
        Ok(Ok(res)) => Json(res).into_response(),
        Ok(Err(e)) => json_err(StatusCode::BAD_REQUEST, e),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

async fn handle_library_audit(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let db = state.db.clone();
    match tokio::task::spawn_blocking(move || db.audit_library()).await {
        Ok(Ok(report)) => Json(report).into_response(),
        Ok(Err(e)) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

async fn handle_remove_font_entry(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Path(id): Path<String>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<RemoveFontRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let db = state.db.clone();
    let del = body.delete_file.unwrap_or(false);
    match tokio::task::spawn_blocking(move || db.delete_font_entry(&id, del)).await {
        Ok(Ok(())) => {
            let _ = state
                .ws_tx
                .send(serde_json::json!({ "event": "library_updated" }).to_string());
            Json(serde_json::json!({ "ok": true })).into_response()
        }
        Ok(Err(e)) => json_err(StatusCode::BAD_REQUEST, e),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

async fn handle_rename_font_file(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Path(id): Path<String>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<RenameFontFileRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let db = state.db.clone();
    let activator = state.activator.clone();
    match tokio::task::spawn_blocking(move || {
        db.rename_font_file(&id, &body.new_name, Some(&activator))
    })
    .await
    {
        Ok(Ok(font)) => {
            let _ = state
                .ws_tx
                .send(serde_json::json!({ "event": "library_updated" }).to_string());
            Json(serde_json::json!({ "ok": true, "font": font })).into_response()
        }
        Ok(Err(e)) => json_err(StatusCode::BAD_REQUEST, e),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

async fn handle_cancel_tasks(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    state.cancel_flag.store(true, Ordering::SeqCst);
    Json(serde_json::json!({ "ok": true })).into_response()
}

async fn handle_set_fonts_license(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<SetFontsLicenseRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let db = state.db.clone();
    match tokio::task::spawn_blocking(move || {
        db.set_fonts_license(
            &body.font_ids,
            &body.license_tier,
            body.license_note.as_deref(),
            body.license_expires_at.as_deref(),
            body.apply_to_family.unwrap_or(false),
        )
    })
    .await
    {
        Ok(Ok(count)) => {
            let _ = state
                .ws_tx
                .send(serde_json::json!({ "event": "library_updated" }).to_string());
            Json(serde_json::json!({ "ok": true, "updated": count })).into_response()
        }
        Ok(Err(e)) => json_err(StatusCode::BAD_REQUEST, e),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

async fn handle_list_curation_history(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let db = state.db.clone();
    match tokio::task::spawn_blocking(move || db.list_curation_history(50)).await {
        Ok(Ok(entries)) => Json(serde_json::json!({ "entries": entries })).into_response(),
        Ok(Err(e)) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

async fn handle_list_license_evidence(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let db = state.db.clone();
    match tokio::task::spawn_blocking(move || db.list_license_evidence()).await {
        Ok(Ok(entries)) => Json(serde_json::json!({ "entries": entries })).into_response(),
        Ok(Err(e)) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

async fn handle_get_license_reference(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Path(id): Path<String>,
    Query(q): Query<TokenQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    match crate::license_reference::detail_by_id(&id) {
        Some(detail) => Json(detail).into_response(),
        None => json_err(StatusCode::NOT_FOUND, "未找到该授权参考条目".to_string()),
    }
}

async fn handle_save_license_evidence(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<crate::db::LicenseEvidence>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let db = state.db.clone();
    match tokio::task::spawn_blocking(move || db.save_license_evidence(&body)).await {
        Ok(Ok(())) => Json(serde_json::json!({ "ok": true })).into_response(),
        Ok(Err(e)) => json_err(StatusCode::BAD_REQUEST, e),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

async fn handle_undo_last_curation(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let db = state.db.clone();
    match tokio::task::spawn_blocking(move || db.undo_last_curation()).await {
        Ok(Ok(res)) => {
            let _ = state
                .ws_tx
                .send(serde_json::json!({ "event": "library_updated" }).to_string());
            let body = match res {
                Some((action, restored)) => serde_json::json!({ "undone": true, "action": action, "restored": restored }),
                None => serde_json::json!({ "undone": false, "action": "", "restored": 0 }),
            };
            Json(body).into_response()
        }
        Ok(Err(e)) => json_err(StatusCode::BAD_REQUEST, e),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

async fn handle_batch_curate_fonts(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<BatchCurateRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let db = state.db.clone();
    match tokio::task::spawn_blocking(move || db.batch_curate_fonts(&body)).await {
        Ok(Ok(count)) => {
            let _ = state
                .ws_tx
                .send(serde_json::json!({ "event": "library_updated" }).to_string());
            Json(serde_json::json!({ "ok": true, "updated": count })).into_response()
        }
        Ok(Err(e)) => json_err(StatusCode::BAD_REQUEST, e),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

async fn handle_set_folder_options(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Path(id): Path<String>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<SetFolderOptionsRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let db = state.db.clone();
    match tokio::task::spawn_blocking(move || {
        let lic_param = if body.clear_default_license.unwrap_or(false) {
            Some(None)
        } else {
            body.default_license_tier.as_deref().map(Some)
        };
        let style_param = if body.clear_default_style.unwrap_or(false) {
            Some(None)
        } else {
            body.default_style.as_deref().map(Some)
        };
        let brand_param = if body.clear_default_brand.unwrap_or(false) {
            Some(None)
        } else {
            body.default_brand.as_deref().map(Some)
        };
        db.set_folder_options_full(
            &id,
            body.name.as_deref(),
            lic_param,
            body.sync_to_cloud,
            body.metadata_only,
            style_param,
            brand_param,
            body.default_tags.as_deref(),
            body.apply_to_existing.unwrap_or(false),
        )
    })
    .await
    {
        Ok(Ok(folder)) => {
            let _ = state
                .ws_tx
                .send(serde_json::json!({ "event": "library_updated" }).to_string());
            Json(serde_json::json!({ "ok": true, "folder": folder })).into_response()
        }
        Ok(Err(e)) => json_err(StatusCode::BAD_REQUEST, e),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

async fn handle_get_cloud_cache(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let db = state.db.clone();
    match tokio::task::spawn_blocking(move || db.get_cloud_cache_stats()).await {
        Ok(Ok(stats)) => Json(stats).into_response(),
        Ok(Err(e)) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

async fn handle_clear_cloud_cache(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let db = state.db.clone();
    match tokio::task::spawn_blocking(move || db.clear_cloud_cache()).await {
        Ok(Ok(stats)) => {
            let _ = state
                .ws_tx
                .send(serde_json::json!({ "event": "library_updated" }).to_string());
            Json(stats).into_response()
        }
        Ok(Err(e)) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

async fn handle_ai_proxy(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<AiProxyRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let res = crate::execute_ai_http_request(
        &body.url,
        &body.method,
        &body.headers,
        body.body.as_deref(),
    )
    .await;
    Json(res).into_response()
}

async fn handle_openapi() -> Response {
    let mut paths = serde_json::Map::new();
    let entries: &[(&str, serde_json::Value)] = &[
        ("/api/v1/health", serde_json::json!({ "get": { "summary": "Health and target app status" } })),
        ("/api/v1/stats", serde_json::json!({ "get": { "summary": "Library statistics" } })),
        ("/api/v1/fonts", serde_json::json!({ "get": { "summary": "Search and list fonts (supports Pinyin and initials via ?q=syht)" } })),
        ("/api/v1/fonts/{id}", serde_json::json!({ "get": { "summary": "Get font metadata" } })),
        ("/api/v1/fonts/{id}/file", serde_json::json!({ "get": { "summary": "Stream font binary file" } })),
        ("/api/v1/fonts/{id}/inspect", serde_json::json!({ "get": { "summary": "Inspect internal OpenType / SFNT metadata and names (cached for cloud fonts)" } })),
        ("/api/v1/fonts/{id}/coverage", serde_json::json!({ "get": { "summary": "Check preview text glyph coverage" }, "post": { "summary": "Check preview text glyph coverage" } })),
        ("/api/v1/fonts/{id}/glyphs", serde_json::json!({ "get": { "summary": "List searchable Unicode glyphs in font" } })),
        ("/api/v1/fonts/{id}/remove", serde_json::json!({ "post": { "summary": "Remove duplicate or missing font entry" } })),
        ("/api/v1/fonts/{id}/rename", serde_json::json!({ "post": { "summary": "Rename a local folder font file cleanly on disk and in library" } })),
        ("/api/v1/fonts/license", serde_json::json!({ "post": { "summary": "Set commercial license tier, note, and expiry for fonts or families" } })),
        ("/api/v1/fonts/curate", serde_json::json!({ "post": { "summary": "Batch curate license, source, style, brand, script, and tags for fonts or families" } })),
        ("/api/v1/folders/{id}/options", serde_json::json!({ "post": { "summary": "Configure folder default license tier, metadataOnly flag, and R2 sync flag" } })),
        ("/api/v1/cloud/cache", serde_json::json!({ "get": { "summary": "Inspect cloud-cache disk usage" } })),
        ("/api/v1/cloud/cache/clear", serde_json::json!({ "post": { "summary": "Clear downloaded cloud-cache files" } })),
        ("/api/v1/cloud/sync-fonts", serde_json::json!({ "post": { "summary": "Upload specific font IDs to private R2 / Workers storage" } })),
        ("/api/v1/cloud/unsync-fonts", serde_json::json!({ "post": { "summary": "Remove font IDs from private cloud index, optionally delete R2 objects, exclude from auto-sync" } })),
        ("/api/v1/cloud/excluded", serde_json::json!({ "get": { "summary": "List SHA-256 fingerprints excluded from cloud auto-sync" } })),
        ("/api/v1/cloud/sync-folder", serde_json::json!({ "post": { "summary": "Upload all fonts inside a watched folder to private R2 / Workers storage" } })),
        ("/api/v1/ai/proxy", serde_json::json!({ "post": { "summary": "CORS-free proxy for user-configured OpenAI-compatible AI endpoints" } })),
        ("/api/v1/fonts/resolve", serde_json::json!({ "post": { "summary": "Match fonts by English/PostScript/internal names and auto-download & install from cloud" } })),
        ("/api/v1/fonts/package", serde_json::json!({ "post": { "summary": "Package matched fonts into a sibling folder beside the open project directory" } })),
        ("/api/v1/target/extract-fonts", serde_json::json!({ "post": { "summary": "Extract font references and project path from the currently active design/office app" } })),
        ("/api/v1/fonts/{id}/activate", serde_json::json!({ "post": { "summary": "Activate font in OS session" } })),
        ("/api/v1/fonts/{id}/deactivate", serde_json::json!({ "post": { "summary": "Deactivate session font" } })),
        ("/api/v1/fonts/{id}/apply", serde_json::json!({ "post": { "summary": "Apply font to active/specified target app" } })),
        ("/api/v1/documents/extract-fonts", serde_json::json!({ "post": { "summary": "Extract referenced fonts from PPTX/DOCX/SVG/PSD bytes" } })),
        ("/api/v1/folders", serde_json::json!({ "get": { "summary": "List watched local font folders" }, "post": { "summary": "Add and scan a local font folder" } })),
        ("/api/v1/fs/list", serde_json::json!({ "get": { "summary": "Browse local directories for Web folder picker dialog" } })),
        ("/api/v1/collections", serde_json::json!({ "get": { "summary": "List custom font collections" }, "post": { "summary": "Create font collection" } })),
        ("/api/v1/collections/{id}/export", serde_json::json!({ "get": { "summary": "Export collection font pack as ZIP" } })),
        ("/api/v1/audit", serde_json::json!({ "get": { "summary": "Audit library for duplicates, PostScript conflicts, and missing files" } })),
        ("/api/v1/rescan", serde_json::json!({ "post": { "summary": "Trigger full font rescan" } })),
        ("/api/v1/tasks/cancel", serde_json::json!({ "post": { "summary": "Cancel running scan or cloud sync task" } })),
        ("/api/v1/cloud/public/test", serde_json::json!({ "post": { "summary": "Test official read-only public font source connection" } })),
        ("/api/v1/cloud/public/refresh", serde_json::json!({ "post": { "summary": "Refresh official read-only public JSON manifest cache" } })),
        ("/api/v1/cloud/public/publish-index", serde_json::json!({ "post": { "summary": "Build and upload slim public-index.json and license-registry.json to R2" } })),
        ("/api/v1/cloud/public/publish-preview", serde_json::json!({ "post": { "summary": "Compute publish preview statistics" } })),
        ("/api/v1/cloud/public/publish-registry", serde_json::json!({ "post": { "summary": "Publish metadata-only license-registry.json to R2" } })),
        ("/api/v1/cloud/public/apply-registry", serde_json::json!({ "post": { "summary": "Apply cached license-registry.json to local library" } })),
        ("/api/v1/ws", serde_json::json!({ "get": { "summary": "WebSocket stream for library, progress, and apply events" } })),
    ];
    for (k, v) in entries {
        paths.insert((*k).to_string(), v.clone());
    }
    Json(serde_json::json!({
        "openapi": "3.0.3",
        "info": {
            "title": "ShibaFont Local Bridge API",
            "version": "0.1.0",
            "description": "Local HTTP + WebSocket API for querying fonts (with Pinyin & initials), browsing font directories, streaming font files, activating fonts, and applying them to Photoshop/Illustrator/PowerPoint/WPS."
        },
        "paths": paths
    }))
    .into_response()
}

async fn handle_get_logs(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<LogsQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    Json(crate::logger::get_logs(q.limit, q.level.as_deref())).into_response()
}

async fn handle_append_log(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
    Json(body): Json<AppendLogRequest>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    crate::logger::log(&body.level, &body.scope, body.message);
    Json(serde_json::json!({ "ok": true })).into_response()
}

async fn handle_clear_logs(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    match crate::logger::clear_logs() {
        Ok(()) => Json(serde_json::json!({ "ok": true })).into_response(),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn handle_open_logs_folder(
    State(state): State<ApiState>,
    headers: HeaderMap,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<TokenQuery>,
) -> Response {
    if let Err(resp) = check_auth(&state, &headers, q.token.as_deref(), Some(addr.ip())) {
        return resp;
    }
    let Some(path) = crate::logger::log_file_path() else {
        return json_err(StatusCode::BAD_REQUEST, "日志目录尚未初始化");
    };
    let target = if path.exists() {
        path.to_string_lossy().to_string()
    } else if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
        parent.to_string_lossy().to_string()
    } else {
        return json_err(StatusCode::BAD_REQUEST, "无法定位日志目录");
    };
    match crate::reveal_in_explorer_impl(&target) {
        Ok(()) => Json(serde_json::json!({ "ok": true })).into_response(),
        Err(e) => json_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}
