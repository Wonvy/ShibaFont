use serde::{Deserialize, Serialize};
use std::collections::HashMap;

fn default_license_tier() -> String {
    "commercial_check".to_string()
}

fn default_license_source() -> String {
    "auto".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontRecord {
    pub id: String,
    pub file_path: String,
    pub file_name: String,
    pub file_ext: String,
    pub file_size: i64,
    pub file_sha256: String,
    pub source_type: String, // "system" | "folder" | "cloud" | "public"
    pub folder_id: Option<String>,
    pub display_name: String,
    pub family_zh: Option<String>,
    pub family_en: String,
    pub subfamily: String,
    pub postscript_name: String,
    pub full_name: String,
    pub weight_class: i32,
    #[serde(default)]
    pub width_ratio: f32,
    pub is_italic: bool,
    #[serde(default)]
    pub is_variable: bool,
    #[serde(default)]
    pub variable_axes: Vec<FontAxisInfo>,
    #[serde(default)]
    pub detected_scripts: Vec<String>,
    pub version: Option<String>,
    pub copyright: Option<String>,
    pub pinyin_full: String,
    pub pinyin_initials: String,
    pub is_installed: bool,
    pub is_activated: bool,
    pub is_favorite: bool,
    pub tags: Vec<String>,
    pub collection_ids: Vec<String>,
    #[serde(default)]
    pub name_aliases: Vec<String>,
    #[serde(default = "default_license_tier")]
    pub license_tier: String, // "open_source" | "free_commercial" | "purchased" | "commercial_check" | "restricted"
    #[serde(default)]
    pub license_manual: bool,
    #[serde(default = "default_license_source")]
    pub license_source: String, // "auto" | "folder" | "registry" | "ai" | "manual"
    #[serde(default)]
    pub license_note: Option<String>,
    #[serde(default)]
    pub license_expires_at: Option<String>,
    #[serde(default)]
    pub style_override: Option<String>, // "custom:<name>"
    #[serde(default)]
    pub brand_override: Option<String>, // BrandCategory value
    #[serde(default)]
    pub script_override: Option<String>, // "zh_hans" | "zh_hant" | "ja" | "ko" | "en" | "symbol" (comma-separated allowed)
    #[serde(default)]
    pub use_count: i64,
    #[serde(default)]
    pub last_used_at: Option<i64>,
    pub cloud_synced: bool,
    pub cloud_key: Option<String>,
    #[serde(default)]
    pub preview_key: Option<String>,
    pub updated_at: i64,
    /// Built-in license reference match (maoken.com table). Computed on read, never stored.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub license_ref: Option<crate::license_reference::LicenseRefSummary>,
    /// Built-in Windows / macOS default system font match. Computed on read, never stored.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub system_font: Option<crate::system_fonts::SystemFontInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchedSubfolder {
    pub path: String,
    pub name: String,
    pub font_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchedFolder {
    pub id: String,
    pub path: String,
    pub name: String,
    pub font_count: i64,
    pub last_scanned_at: Option<i64>,
    #[serde(default)]
    pub default_license_tier: Option<String>,
    #[serde(default = "default_true")]
    pub sync_to_cloud: bool,
    #[serde(default)]
    pub metadata_only: bool,
    #[serde(default)]
    pub default_style: Option<String>,
    #[serde(default)]
    pub default_brand: Option<String>,
    #[serde(default)]
    pub default_tags: Vec<String>,
    #[serde(default)]
    pub subfolders: Vec<WatchedSubfolder>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontCollection {
    pub id: String,
    pub name: String,
    pub color: Option<String>,
    pub font_count: i64,
    pub created_at: i64,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub sort_order: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetAppInfo {
    pub app_kind: String, // "photoshop" | "illustrator" | "powerpoint" | "wps" | "figma" | "indesign" | "sketch" | "unknown"
    pub process_name: String,
    pub window_title: String,
    pub display_label: String,
    pub detected_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct R2Config {
    pub endpoint: String,
    pub bucket: String,
    pub access_key_id: String,
    pub secret_access_key: String,
    pub prefix: String,
    pub public_base_url: Option<String>,
    #[serde(default)]
    pub only_free_commercial: bool,
}

impl Default for R2Config {
    fn default() -> Self {
        Self {
            endpoint: String::new(),
            bucket: String::new(),
            access_key_id: String::new(),
            secret_access_key: String::new(),
            prefix: "shibafont/".to_string(),
            public_base_url: None,
            only_free_commercial: false,
        }
    }
}

/// Built-in default read-only public font source URL for shared cloud font mode & on-demand resolving.
/// Fill directly here before building, or set `SHIBAFONT_PUBLIC_CATALOG_URL` at compile time.
pub const DEFAULT_PUBLIC_CATALOG_BASE_URL: &str = match option_env!("SHIBAFONT_PUBLIC_CATALOG_URL") {
    Some(v) if !v.is_empty() => v,
    _ => "https://fonts.shibappt.com",
};

/// Built-in default mode for the public read-only font source: `"json"` (static manifest.json) or `"api"` (read-only Workers API).
/// Override at compile time via `SHIBAFONT_PUBLIC_CATALOG_MODE`.
pub const DEFAULT_PUBLIC_CATALOG_MODE: &str = match option_env!("SHIBAFONT_PUBLIC_CATALOG_MODE") {
    Some(v) if !v.is_empty() => v,
    _ => "json",
};

/// Built-in default object prefix for `"json"` mode (matches admin R2 upload prefix).
/// Override at compile time via `SHIBAFONT_PUBLIC_CATALOG_PREFIX`.
pub const DEFAULT_PUBLIC_CATALOG_PREFIX: &str = match option_env!("SHIBAFONT_PUBLIC_CATALOG_PREFIX") {
    Some(v) if !v.is_empty() => v,
    _ => "shibafont/",
};

fn default_public_catalog_mode() -> String {
    let trimmed = DEFAULT_PUBLIC_CATALOG_MODE.trim();
    if trimmed == "api" {
        "api".to_string()
    } else {
        "json".to_string()
    }
}

fn default_public_catalog_base_url() -> String {
    DEFAULT_PUBLIC_CATALOG_BASE_URL.trim().to_string()
}

fn default_public_catalog_prefix() -> String {
    let trimmed = DEFAULT_PUBLIC_CATALOG_PREFIX.trim();
    if trimmed.is_empty() {
        "shibafont/".to_string()
    } else {
        trimmed.to_string()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicCatalogConfig {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_public_catalog_mode")]
    pub mode: String, // "json" | "api"
    #[serde(default = "default_public_catalog_base_url")]
    pub base_url: String,
    #[serde(default = "default_public_catalog_prefix")]
    pub prefix: String,
}

impl Default for PublicCatalogConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            mode: default_public_catalog_mode(),
            base_url: default_public_catalog_base_url(),
            prefix: default_public_catalog_prefix(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudApiConfig {
    pub worker_url: String,
    pub token: String,
}

impl Default for CloudApiConfig {
    fn default() -> Self {
        Self {
            worker_url: String::new(),
            token: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct AiProviderProfile {
    pub base_url: String,
    pub api_key: String,
    pub model: String,
}

fn default_ai_provider_id() -> String {
    "zhipu".to_string()
}

fn default_ai_base_url() -> String {
    "https://open.bigmodel.cn/api/paas/v4".to_string()
}

fn default_ai_model() -> String {
    "glm-4-flash".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AiConfig {
    #[serde(default = "default_ai_provider_id")]
    pub provider_id: String,
    #[serde(default = "default_ai_base_url")]
    pub base_url: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default = "default_ai_model")]
    pub model: String,
    #[serde(default)]
    pub profiles: HashMap<String, AiProviderProfile>,
}

impl Default for AiConfig {
    fn default() -> Self {
        Self {
            provider_id: default_ai_provider_id(),
            base_url: default_ai_base_url(),
            api_key: String::new(),
            model: default_ai_model(),
            profiles: HashMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiHttpResult {
    pub ok: bool,
    pub status: u16,
    pub body: String,
    pub error: Option<String>,
}

fn default_ocr_preset() -> String {
    "wxocr".to_string()
}

fn default_ocr_lang() -> String {
    "auto".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct OcrConfig {
    /// Automatically run silent OCR when a screenshot is pasted/loaded in image-match dialog.
    #[serde(default = "default_true")]
    pub auto_recognize: bool,
    /// Optional external local HTTP OCR service (e.g. wechat-ocr/wxocr or Umi-OCR).
    #[serde(default)]
    pub http_enabled: bool,
    /// "wxocr" | "umi_ocr" | "custom"
    #[serde(default = "default_ocr_preset")]
    pub http_preset: String,
    #[serde(default)]
    pub http_url: String,
    #[serde(default)]
    pub http_token: String,
    /// Preferred OCR language hint ("auto" | "zh-Hans" | "zh-Hant" | "en-US" | "ja" | "ko").
    #[serde(default = "default_ocr_lang")]
    pub preferred_lang: String,
    /// Optional vision model override for AI fallback (defaults to active AI model when empty).
    #[serde(default)]
    pub vision_model: String,
    /// Windows optional standalone WeChatOCR directory (contains WeChatOCR.exe + mmmojo_64.dll) for PCs without WeChat.
    #[serde(default)]
    pub wechat_ocr_dir: String,
}

impl Default for OcrConfig {
    fn default() -> Self {
        Self {
            auto_recognize: true,
            http_enabled: false,
            http_preset: default_ocr_preset(),
            http_url: String::new(),
            http_token: String::new(),
            preferred_lang: default_ocr_lang(),
            vision_model: String::new(),
            wechat_ocr_dir: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrBox {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrCharBox {
    pub ch: String,
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
    pub confidence: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrLine {
    pub text: String,
    #[serde(rename = "box")]
    pub box_rect: OcrBox,
    pub confidence: f32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub angle_deg: Option<f32>,
    #[serde(default)]
    pub chars: Vec<OcrCharBox>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrRequest {
    pub image_base64: String,
    #[serde(default)]
    pub image_width: Option<u32>,
    #[serde(default)]
    pub image_height: Option<u32>,
    #[serde(default)]
    pub lang_hint: Option<String>,
    /// "auto" | "native" | "http"
    #[serde(default)]
    pub engine_override: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrResult {
    pub engine_used: String,
    pub full_text: String,
    pub lines: Vec<OcrLine>,
    pub duration_ms: u64,
    pub avg_confidence: f32,
    #[serde(default)]
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrStatus {
    pub native_available: bool,
    pub native_engine: String,
    pub native_languages: Vec<String>,
    #[serde(default)]
    pub wechat_ocr_available: bool,
    #[serde(default)]
    pub wechat_ocr_label: String,
    pub http_configured: bool,
    pub active_engine: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomLocalePack {
    pub code: String,
    pub name: String,
    pub strings: HashMap<String, String>,
}

fn default_locale() -> String {
    "zh-CN".to_string()
}

fn default_search_engine() -> String {
    "bing".to_string()
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub theme: String, // "dark" | "light" | "paper"
    pub grain: bool,
    pub accent_color: String,
    pub preview_text: String,
    pub preview_size: i32,
    pub view_mode: String, // "list" | "grid"
    pub scan_system_fonts: bool,
    #[serde(default = "default_true")]
    pub skip_woff2: bool,
    pub auto_deactivate_on_exit: bool,
    pub click_to_apply: bool,
    pub target_mode: String, // "auto" | "powerpoint" | "photoshop" | "illustrator" | "wps" | "figma"
    pub api_port: u16,
    pub api_allow_lan: bool,
    pub api_token: String,
    pub sync_mode: String, // "r2_s3" | "cloud_api"
    #[serde(default)]
    pub public_catalog: PublicCatalogConfig,
    pub r2: R2Config,
    pub cloud_api: CloudApiConfig,
    #[serde(default)]
    pub ai: AiConfig,
    #[serde(default)]
    pub ocr: OcrConfig,
    #[serde(default = "default_locale")]
    pub locale: String,
    #[serde(default)]
    pub custom_locales: Vec<CustomLocalePack>,
    #[serde(default = "default_true")]
    pub auto_check_updates: bool,
    #[serde(default)]
    pub skipped_update_version: Option<String>,
    #[serde(default = "default_true")]
    pub edge_dock_hide: bool,
    #[serde(default)]
    pub curator_mode: bool,
    /// Curator-defined `custom:<name>` style categories created on this machine.
    #[serde(default)]
    pub custom_styles: Vec<String>,
    /// Custom styles announced by the last imported license registry. Filled from
    /// app_meta on every load, so a settings save can never drop them.
    #[serde(default)]
    pub registry_custom_styles: Vec<String>,
    /// Web search used by the font context menu: "bing" | "baidu" | "google" |
    /// "duckduckgo" | "custom".
    #[serde(default = "default_search_engine")]
    pub search_engine: String,
    /// For `search_engine = "custom"`: an http(s) URL with `{q}` where the query goes.
    #[serde(default)]
    pub search_url_template: String,
    /// Experimental: hovering a font search icon fetches the search page's AI overview in a hidden webview.
    #[serde(default)]
    pub search_hover_overview: bool,
    /// Launch ShibaFont automatically when signing in to the OS.
    #[serde(default)]
    pub launch_at_startup: bool,
    /// When true (default), closing the main window hides it to the system tray (keeping local API alive).
    /// When false, closing the main window exits the application directly.
    #[serde(default = "default_true")]
    pub close_to_tray: bool,
    /// Windows only: install permanent fonts via registry shortcut instead of copying into C: drive.
    #[serde(default = "default_true")]
    pub windows_shortcut_install: bool,
    /// Windows only: remembered target folder for C-drive font migration (e.g. `D:\Fonts`).
    #[serde(default)]
    pub windows_migration_target_dir: String,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme: "dark".to_string(),
            grain: false,
            accent_color: "".to_string(),
            preview_text: "山川湖海，排版之美 · Design Typography 0123456789".to_string(),
            preview_size: 30,
            view_mode: "list".to_string(),
            scan_system_fonts: true,
            skip_woff2: true,
            auto_deactivate_on_exit: true,
            click_to_apply: true,
            target_mode: "auto".to_string(),
            api_port: 17890,
            api_allow_lan: false,
            api_token: format!("sf_{}", uuid::Uuid::new_v4().simple()),
            sync_mode: "r2_s3".to_string(),
            public_catalog: PublicCatalogConfig::default(),
            r2: R2Config::default(),
            cloud_api: CloudApiConfig::default(),
            ai: AiConfig::default(),
            ocr: OcrConfig::default(),
            locale: default_locale(),
            custom_locales: Vec::new(),
            auto_check_updates: true,
            skipped_update_version: None,
            edge_dock_hide: true,
            curator_mode: false,
            custom_styles: Vec::new(),
            registry_custom_styles: Vec::new(),
            search_engine: default_search_engine(),
            search_url_template: String::new(),
            search_hover_overview: false,
            launch_at_startup: false,
            close_to_tray: true,
            windows_shortcut_install: true,
            windows_migration_target_dir: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FontQuery {
    pub q: Option<String>,
    pub source: Option<String>, // "all" | "system" | "folder" | "cloud" | "activated" | "favorite"
    pub folder_id: Option<String>,
    pub folder_path_prefix: Option<String>,
    pub collection_id: Option<String>,
    pub activated_only: Option<bool>,
    pub favorite_only: Option<bool>,
    pub sort: Option<String>, // "name" | "recent" | "popular" | "size" | "weight" | "width_narrow" | "width_wide"
    pub limit: Option<usize>,
    pub offset: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontStats {
    pub total: i64,
    pub system_count: i64,
    pub folder_count: i64,
    pub cloud_only_count: i64,
    pub activated_count: i64,
    pub favorite_count: i64,
    pub synced_count: i64,
    #[serde(default)]
    pub recent_count: i64,
    #[serde(default)]
    pub free_commercial_count: i64,
    /// Fonts the public catalog keeps private (not free for commercial use); only the count is shown.
    #[serde(default)]
    pub public_restricted_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanReport {
    pub total_fonts: i64,
    pub added_or_updated: usize,
    pub removed: usize,
    pub duration_ms: u128,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportToFolderReport {
    pub folder_id: String,
    pub folder_name: String,
    pub target_dir: String,
    pub copied_count: usize,
    pub skipped_duplicate_count: usize,
    pub renamed_files: Vec<String>,
    pub total_fonts: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyFontResult {
    pub ok: bool,
    pub target_app: String,
    pub applied_font_name: String,
    pub message: String,
    pub activated_temporarily: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiServerInfo {
    pub running: bool,
    pub port: u16,
    pub base_url: String,
    pub ws_url: String,
    pub lan_url: Option<String>,
    pub token: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncSummary {
    pub ok: bool,
    pub mode: String,
    pub uploaded: usize,
    pub downloaded_meta: usize,
    pub skipped: usize,
    pub errors: Vec<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnsyncSummary {
    pub ok: bool,
    pub removed_from_index: usize,
    pub deleted_objects: usize,
    pub local_updated: usize,
    pub errors: Vec<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontNameEntry {
    pub name_id: u16,
    pub label: String,
    pub platform: String,
    pub language_id: u16,
    pub language: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontAxisInfo {
    pub tag: String,
    pub min_value: f32,
    pub default_value: f32,
    pub max_value: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontTableEntry {
    pub tag: String,
    pub size: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontInternalInfo {
    pub font_id: String,
    pub file_path: String,
    pub file_name: String,
    pub file_ext: String,
    pub file_size: i64,
    pub file_sha256: String,
    pub face_count: u32,
    pub units_per_em: u16,
    pub number_of_glyphs: u16,
    pub ascender: i16,
    pub descender: i16,
    pub line_gap: i16,
    pub cap_height: Option<i16>,
    pub x_height: Option<i16>,
    pub bbox: [i16; 4],
    pub underline_position: Option<i16>,
    pub underline_thickness: Option<i16>,
    pub strikeout_position: Option<i16>,
    pub strikeout_thickness: Option<i16>,
    pub weight_class: u16,
    pub width_class: u16,
    pub is_regular: bool,
    pub is_bold: bool,
    pub is_italic: bool,
    pub is_monospaced: bool,
    pub is_variable: bool,
    pub permissions: Option<String>,
    pub axes: Vec<FontAxisInfo>,
    pub scripts: Vec<String>,
    pub opentype_features: Vec<String>,
    pub tables: Vec<FontTableEntry>,
    pub names: Vec<FontNameEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontResolveItem {
    pub requested_name: String,
    pub status: String,
    pub matched_by: Option<String>,
    pub font: Option<FontRecord>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolveFontsReport {
    pub total: usize,
    pub matched: usize,
    pub downloaded: usize,
    pub installed_or_activated: usize,
    pub not_found: usize,
    pub items: Vec<FontResolveItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FontUsageRef {
    pub location: String,
    pub snippet: String,
    #[serde(default)]
    pub hidden: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentFontsResult {
    pub file_name: String,
    pub doc_type: String,
    pub font_names: Vec<String>,
    #[serde(default)]
    pub font_usages: HashMap<String, Vec<FontUsageRef>>,
    #[serde(default)]
    pub font_usage_counts: HashMap<String, usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveAppFontEntry {
    pub name: String,
    pub status: String, // "installed" | "missing_matched_local" | "missing_matched_cloud" | "missing"
    pub app_reported_missing: Option<bool>,
    pub matched_font_id: Option<String>,
    pub matched_display_name: Option<String>,
    pub matched_file_path: Option<String>,
    pub is_installed: bool,
    pub is_activated: bool,
    #[serde(default)]
    pub license_tier: Option<String>,
    #[serde(default)]
    pub license_note: Option<String>,
    #[serde(default)]
    pub usages: Vec<FontUsageRef>,
    #[serde(default)]
    pub usage_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveAppFontsResult {
    pub app_kind: String,
    pub app_label: String,
    pub document_name: String,
    pub document_path: Option<String>,
    pub project_dir: Option<String>,
    pub fonts: Vec<ActiveAppFontEntry>,
    pub all_font_names: Vec<String>,
    pub missing_font_names: Vec<String>,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackagedFontFile {
    pub requested_name: String,
    pub display_name: String,
    pub postscript_name: String,
    pub file_name: String,
    pub dest_path: String,
    pub file_size: u64,
    pub license_tier: String,
    #[serde(default)]
    pub license_note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudCacheStats {
    pub file_count: usize,
    pub total_bytes: u64,
    pub cache_dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackageFontsReport {
    pub target_dir: String,
    pub project_dir: String,
    pub document_name: String,
    pub total_requested: usize,
    pub packaged_count: usize,
    pub downloaded_count: usize,
    pub missing_names: Vec<String>,
    pub total_bytes: u64,
    pub files: Vec<PackagedFontFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportPackReport {
    pub collection_name: String,
    pub exported_count: usize,
    pub skipped_cloud_count: usize,
    pub zip_path: String,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextCoverageResult {
    pub total_chars: usize,
    pub supported_count: usize,
    pub missing_chars: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlyphEntry {
    pub codepoint: u32,
    pub hex: String,
    pub ch: String,
    pub glyph_id: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlyphListResponse {
    pub total_codepoints: usize,
    pub offset: usize,
    pub limit: usize,
    pub items: Vec<GlyphEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditGroup {
    pub key: String,
    pub label: String,
    pub total_bytes: i64,
    pub fonts: Vec<FontRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryAuditReport {
    pub total_fonts: usize,
    pub exact_duplicates: Vec<AuditGroup>,
    pub name_conflicts: Vec<AuditGroup>,
    pub missing_files: Vec<FontRecord>,
    pub reclaimable_bytes: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskProgressEvent {
    pub kind: String,
    pub phase: String,
    pub current: usize,
    pub total: usize,
    pub current_item: String,
    pub done: bool,
    pub cancelled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EdgeDockStateEvent {
    pub enabled: bool,
    pub preview_edge: Option<String>,
    pub docked_edge: Option<String>,
    pub collapsed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishPreviewSummary {
    pub free_downloadable_count: usize,
    pub free_synced_count: usize,
    pub registry_total_families: usize,
    pub registry_verified_families: usize,
    pub registry_non_commercial_families: usize,
    pub metadata_only_fonts_count: usize,
    pub ai_pending_families: usize,
    pub unverified_families: usize,
    /// Curation batches (incl. undos) made after the last successful registry publish.
    #[serde(default)]
    pub unpublished_changes: usize,
    #[serde(default)]
    pub last_registry_publish_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BatchCurateRequest {
    pub font_ids: Vec<String>,
    #[serde(default)]
    pub apply_to_family: bool,
    pub license_tier: Option<String>,
    pub license_source: Option<String>,
    pub license_note: Option<String>,
    #[serde(default)]
    pub clear_license_note: bool,
    pub license_expires_at: Option<String>,
    #[serde(default)]
    pub clear_license_expires_at: bool,
    pub style_override: Option<String>,
    #[serde(default)]
    pub clear_style_override: bool,
    pub brand_override: Option<String>,
    #[serde(default)]
    pub clear_brand_override: bool,
    pub script_override: Option<String>,
    #[serde(default)]
    pub clear_script_override: bool,
    pub tags: Option<Vec<String>>,
    #[serde(default)]
    pub merge_tags: bool,
    #[serde(default)]
    pub reset_license_to_auto: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FontMigrationRegistryRef {
    pub hive: String, // "HKLM" | "HKCU"
    pub value_name: String,
    pub raw_value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MigratableFontItem {
    pub file_path: String,
    pub file_name: String,
    pub display_name: String,
    pub family_en: String,
    pub subfamily: String,
    pub file_ext: String,
    pub file_size: i64,
    pub file_sha256: String,
    pub source_scope: String, // "user_fonts" | "system_fonts"
    pub risk_level: String,   // "recommended" | "caution" | "protected"
    pub risk_reason: String,
    pub owner: String,
    pub hardlink_count: u32,
    pub created_at: Option<i64>,
    pub created_date: String,
    pub registry_entries: Vec<FontMigrationRegistryRef>,
    pub is_orphan: bool,
    pub requires_uac: bool,
    pub default_selected: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MigrationDriveOption {
    pub drive_letter: String,
    pub suggested_path: String,
    pub free_bytes: u64,
    pub total_bytes: u64,
    pub is_system_drive: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontMigrationScanReport {
    pub supported: bool,
    pub system_drive: String,
    pub default_target_dir: String,
    pub available_drives: Vec<MigrationDriveOption>,
    pub recommended_count: usize,
    pub recommended_bytes: i64,
    pub caution_count: usize,
    pub caution_bytes: i64,
    pub protected_count: usize,
    pub protected_bytes: i64,
    pub existing_shortcut_count: usize,
    pub pending_cleanup_count: usize,
    pub items: Vec<MigratableFontItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MigrationTargetValidation {
    pub ok: bool,
    pub normalized_path: String,
    pub drive_type: String,
    pub is_system_drive: bool,
    pub is_cloud_sync_dir: bool,
    pub free_bytes: u64,
    pub required_bytes: u64,
    pub warnings: Vec<String>,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontMigrationRequest {
    pub source_paths: Vec<String>,
    pub target_dir: String,
    pub mode: String, // "shortcut" | "library_only"
    #[serde(default = "default_flat_layout")]
    pub folder_layout: String, // "flat" | "by_source"
    #[serde(default = "default_true")]
    pub add_watched_folder: bool,
    #[serde(default)]
    pub allow_system_drive: bool,
    #[serde(default)]
    pub verify_hash: bool,
}

fn default_flat_layout() -> String {
    "flat".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontMigrationItemResult {
    pub old_path: String,
    pub new_path: String,
    pub file_name: String,
    pub display_name: String,
    pub file_size: i64,
    pub file_sha256: String,
    pub source_scope: String,
    pub status: String, // "migrated" | "migrated_pending_reboot" | "migrated_pending_cleanup" | "skipped" | "failed"
    pub message: String,
    pub registry_entries: Vec<FontMigrationRegistryRef>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontMigrationReport {
    pub batch_id: String,
    pub ok: bool,
    pub cancelled: bool,
    pub mode: String,
    pub target_dir: String,
    pub total_requested: usize,
    pub migrated_count: usize,
    pub immediate_freed_bytes: i64,
    pub pending_reboot_count: usize,
    pub pending_reboot_bytes: i64,
    pub pending_cleanup_count: usize,
    pub pending_cleanup_bytes: i64,
    pub skipped_count: usize,
    pub failed_count: usize,
    pub acl_configured: bool,
    pub watched_folder_added: bool,
    pub uac_used: bool,
    pub items: Vec<FontMigrationItemResult>,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontMigrationBatchSummary {
    pub id: String,
    pub created_at: i64,
    pub mode: String,
    pub target_dir: String,
    pub total_count: usize,
    pub migrated_count: usize,
    pub total_bytes: i64,
    pub rolled_back: bool,
    pub rolled_back_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontMigrationRollbackReport {
    pub batch_id: String,
    pub ok: bool,
    pub restored_count: usize,
    pub failed_count: usize,
    pub skipped_count: usize,
    pub uac_used: bool,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingCleanupReport {
    pub attempted: usize,
    pub cleaned: usize,
    pub remaining: usize,
    pub freed_bytes: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchActivationReport {
    pub total: usize,
    pub changed: usize,
    pub skipped_installed: usize,
    pub skipped_cloud: usize,
    pub failed: usize,
    pub activated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchRemoveFontsReport {
    pub removed: usize,
    pub skipped: usize,
    pub failed: usize,
    pub freed_bytes: i64,
    pub moved_to_trash: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlyphQuerySample {
    /// Single character entered by the user for this crop box.
    pub ch: String,
    /// Raster square dimension (e.g. 48).
    #[serde(default = "default_glyph_raster_size")]
    pub size: usize,
    /// Flattened row-major grayscale bitmap (`size * size`, 0 = background, 255 = ink).
    pub pixels: Vec<u8>,
    /// Tight ink bounding box width / height from the user's crop.
    pub aspect_ratio: f32,
    /// Average ink ratio (0..1) inside the tight bounding box.
    pub ink_density: f32,
}

fn default_glyph_raster_size() -> usize {
    48
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontImageMatchRequest {
    pub samples: Vec<GlyphQuerySample>,
    /// "all" | "local" | "cloud" | "free_commercial"
    #[serde(default = "default_match_scope")]
    pub scope: String,
    #[serde(default)]
    pub limit: Option<usize>,
    #[serde(default)]
    pub max_local_candidates: Option<usize>,
    #[serde(default)]
    pub max_cloud_preview_fetches: Option<usize>,
    #[serde(default)]
    pub deep_cloud_font_ids: Option<Vec<String>>,
}

fn default_match_scope() -> String {
    "all".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlyphOverlaySvg {
    pub ch: String,
    /// SVG path `d` normalized inside `[0..viewWidth, 0..100]`.
    pub path_d: String,
    pub view_width: f32,
    pub view_height: f32,
    pub aspect_ratio: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontImageMatchCandidate {
    pub font: FontRecord,
    pub score: f32,
    /// "exact_glyph" | "feature_estimate"
    pub match_kind: String,
    /// "installed" | "local" | "cloud_cached" | "cloud_preview" | "cloud_meta"
    pub source_scope: String,
    pub glyph_score: f32,
    pub metric_score: f32,
    pub aspect_diff: f32,
    pub can_deep_verify: bool,
    pub matched_chars: Vec<String>,
    pub overlay_svgs: Vec<GlyphOverlaySvg>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontImageMatchReport {
    pub total_scanned: usize,
    pub local_total: usize,
    pub local_evaluated: usize,
    pub cloud_preview_evaluated: usize,
    pub duration_ms: u64,
    pub chars: Vec<String>,
    pub preview_subset_all_covered: bool,
    pub results: Vec<FontImageMatchCandidate>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deserializes_legacy_app_settings_with_new_defaults() {
        let legacy_json = r##"{
            "theme": "paper",
            "grain": true,
            "accentColor": "#f59e0b",
            "previewText": "Hello",
            "previewSize": 28,
            "viewMode": "grid",
            "scanSystemFonts": true,
            "autoDeactivateOnExit": true,
            "clickToApply": true,
            "targetMode": "auto",
            "apiPort": 17890,
            "apiAllowLan": false,
            "apiToken": "sf_123",
            "syncMode": "r2_s3",
            "r2": { "endpoint": "", "bucket": "", "accessKeyId": "", "secretAccessKey": "", "prefix": "shibafont/" },
            "cloudApi": { "workerUrl": "", "token": "" }
        }"##;
        let parsed: AppSettings = serde_json::from_str(legacy_json).expect("parse legacy settings");
        assert_eq!(parsed.locale, "zh-CN");
        assert!(parsed.custom_locales.is_empty());
        assert!(parsed.auto_check_updates);
        assert_eq!(parsed.skipped_update_version, None);
        assert!(parsed.edge_dock_hide);
        assert_eq!(parsed.ai.provider_id, "zhipu");
        assert_eq!(parsed.ai.model, "glm-4-flash");
    }
}
