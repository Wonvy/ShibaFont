use serde::{Deserialize, Serialize};
use std::collections::HashMap;

fn default_license_tier() -> String {
    "commercial_check".to_string()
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
    pub source_type: String, // "system" | "folder" | "cloud"
    pub folder_id: Option<String>,
    pub display_name: String,
    pub family_zh: Option<String>,
    pub family_en: String,
    pub subfamily: String,
    pub postscript_name: String,
    pub full_name: String,
    pub weight_class: i32,
    pub is_italic: bool,
    #[serde(default)]
    pub is_variable: bool,
    #[serde(default)]
    pub variable_axes: Vec<FontAxisInfo>,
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
    pub license_tier: String, // "open_source" | "free_commercial" | "commercial_check"
    #[serde(default)]
    pub use_count: i64,
    #[serde(default)]
    pub last_used_at: Option<i64>,
    pub cloud_synced: bool,
    pub cloud_key: Option<String>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchedFolder {
    pub id: String,
    pub path: String,
    pub name: String,
    pub font_count: i64,
    pub last_scanned_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontCollection {
    pub id: String,
    pub name: String,
    pub color: Option<String>,
    pub font_count: i64,
    pub created_at: i64,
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
    pub auto_deactivate_on_exit: bool,
    pub click_to_apply: bool,
    pub target_mode: String, // "auto" | "powerpoint" | "photoshop" | "illustrator" | "wps" | "figma"
    pub api_port: u16,
    pub api_allow_lan: bool,
    pub api_token: String,
    pub sync_mode: String, // "r2_s3" | "cloud_api"
    pub r2: R2Config,
    pub cloud_api: CloudApiConfig,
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
            auto_deactivate_on_exit: true,
            click_to_apply: true,
            target_mode: "auto".to_string(),
            api_port: 17890,
            api_allow_lan: false,
            api_token: format!("sf_{}", uuid::Uuid::new_v4().simple()),
            sync_mode: "r2_s3".to_string(),
            r2: R2Config::default(),
            cloud_api: CloudApiConfig::default(),
            locale: default_locale(),
            custom_locales: Vec::new(),
            auto_check_updates: true,
            skipped_update_version: None,
            edge_dock_hide: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FontQuery {
    pub q: Option<String>,
    pub source: Option<String>, // "all" | "system" | "folder" | "cloud" | "activated" | "favorite"
    pub folder_id: Option<String>,
    pub collection_id: Option<String>,
    pub activated_only: Option<bool>,
    pub favorite_only: Option<bool>,
    pub sort: Option<String>, // "name" | "recent" | "weight"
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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentFontsResult {
    pub file_name: String,
    pub doc_type: String,
    pub font_names: Vec<String>,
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
    }
}
