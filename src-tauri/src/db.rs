use crate::models::{
    AppSettings, AuditGroup, CloudCacheStats, FontAxisInfo, FontCollection, FontInternalInfo,
    FontMigrationBatchSummary, FontMigrationItemResult, FontMigrationRegistryRef, FontQuery,
    FontRecord, FontStats, LibraryAuditReport, PendingCleanupReport, WatchedFolder,
    WatchedSubfolder,
};
use sha2::{Digest, Sha256};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub fn is_valid_license_tier(tier: &str) -> bool {
    matches!(
        tier,
        "open_source"
            | "free_commercial"
            | "purchased"
            | "system"
            | "commercial_check"
            | "restricted"
    )
}

pub fn is_valid_license_source(src: &str) -> bool {
    matches!(src, "auto" | "folder" | "registry" | "ai" | "manual")
}

pub const CUSTOM_STYLE_PREFIX: &str = "custom:";
pub const CUSTOM_STYLE_MAX_CHARS: usize = 24;

/// Curator-defined `custom:<name>` (1-24 chars, no control chars).
/// Built-in style categories are removed; all style categories are created manually on the server.
pub fn is_valid_style_category(style: &str) -> bool {
    match style.strip_prefix(CUSTOM_STYLE_PREFIX) {
        Some(name) => {
            let n = name.chars().count();
            n > 0
                && n <= CUSTOM_STYLE_MAX_CHARS
                && name.trim() == name
                && !name.chars().any(|c| c.is_control())
        }
        None => false,
    }
}

pub fn is_valid_script_token(token: &str) -> bool {
    matches!(
        token,
        "zh_hans" | "zh_hant" | "ja" | "ko" | "en" | "symbol" | "cjk" | "latin"
    )
}

pub fn is_valid_script_category(script: &str) -> bool {
    let parts: Vec<&str> = script
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    !parts.is_empty() && parts.iter().all(|p| is_valid_script_token(p))
}

/// Normalize path separators, extended Windows prefixes (`\\?\`), repeated slashes and trailing slashes.
pub fn normalize_dir_path_key(raw: &str) -> String {
    let mut s = raw.trim().replace('\\', "/");
    if let Some(rest) = s.strip_prefix("//?/UNC/").or_else(|| s.strip_prefix("//?/unc/")) {
        s = format!("//{}", rest);
    } else if let Some(rest) = s.strip_prefix("//?/") {
        s = rest.to_string();
    }
    // Collapse repeated slashes (preserving a leading UNC `//` if present)
    let is_unc = s.starts_with("//");
    let mut collapsed = String::with_capacity(s.len());
    let mut prev_slash = false;
    for (idx, ch) in s.chars().enumerate() {
        if ch == '/' {
            if is_unc && idx < 2 {
                collapsed.push('/');
            } else if !prev_slash {
                collapsed.push('/');
            }
            prev_slash = true;
        } else {
            collapsed.push(ch);
            prev_slash = false;
        }
    }
    let mut s = collapsed;
    while s.len() > 1 && s.ends_with('/') {
        s.pop();
    }
    #[cfg(target_os = "windows")]
    {
        s = s.to_lowercase();
    }
    s
}

pub fn path_is_under_dir(file_path: &str, dir_path: &str) -> bool {
    let norm_dir = normalize_dir_path_key(dir_path);
    if norm_dir.is_empty() {
        return false;
    }
    let norm_file = normalize_dir_path_key(file_path);
    if norm_file.len() <= norm_dir.len() {
        return false;
    }
    norm_file.starts_with(&norm_dir)
        && norm_file.as_bytes().get(norm_dir.len()) == Some(&b'/')
}

pub fn move_file_to_trash(path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Ok(());
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::UI::Shell::{
            SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT,
            FO_DELETE, SHFILEOPSTRUCTW,
        };
        let mut wide: Vec<u16> = path.as_os_str().encode_wide().collect();
        // SHFileOperationW requires a double-null-terminated string list.
        wide.push(0);
        wide.push(0);
        let mut op: SHFILEOPSTRUCTW = unsafe { std::mem::zeroed() };
        op.wFunc = FO_DELETE;
        op.pFrom = wide.as_ptr();
        op.fFlags = (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI) as u16;
        let ret = unsafe { SHFileOperationW(&mut op) };
        if ret != 0 || op.fAnyOperationsAborted != 0 {
            return Err(format!(
                "移入回收站失败 ({}, code={})",
                path.display(),
                ret
            ));
        }
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        let script = format!(
            "tell application \"Finder\" to delete POSIX file \"{}\"",
            path.to_string_lossy().replace('\\', "\\\\").replace('"', "\\\"")
        );
        let out = std::process::Command::new("osascript")
            .args(["-e", &script])
            .output();
        if let Ok(o) = out {
            if o.status.success() {
                return Ok(());
            }
        }
        std::fs::remove_file(path).map_err(|e| format!("删除字体文件失败: {}", e))?;
        return Ok(());
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        std::fs::remove_file(path).map_err(|e| format!("删除字体文件失败: {}", e))?;
        Ok(())
    }
}

pub fn path_is_same_or_under_dir(target_path: &str, root_dir: &str) -> bool {
    let norm_root = normalize_dir_path_key(root_dir);
    let norm_target = normalize_dir_path_key(target_path);
    if norm_root.is_empty() || norm_target.is_empty() {
        return false;
    }
    norm_target == norm_root || path_is_under_dir(target_path, root_dir)
}

fn list_immediate_subfolders(root_path: &str, folder_font_paths: &[String]) -> Vec<WatchedSubfolder> {
    let dir = Path::new(root_path);
    if !dir.is_dir() {
        return Vec::new();
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut subs = Vec::new();
    for entry in entries.flatten() {
        let sub_path_buf = entry.path();
        if !sub_path_buf.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if name.is_empty() || name.starts_with('.') {
            continue;
        }
        let sub_path = sub_path_buf.to_string_lossy().to_string();
        let font_count = folder_font_paths
            .iter()
            .filter(|fp| path_is_under_dir(fp, &sub_path))
            .count() as i64;
        subs.push(WatchedSubfolder {
            path: sub_path,
            name,
            font_count,
        });
    }
    subs.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    subs
}

/// Usage scenarios a license can cover (print / web / video / app embedding / logo & trademark).
pub const LICENSE_SCOPES: &[&str] = &["print", "web", "video", "app", "logo"];

/// Per-family license evidence. `proof` (order no., invoice path...) never leaves this
/// machine; URL, kind and scopes are published with the license registry.
/// `updated_at == 0` marks a row seeded from the registry (safe to refresh on import).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LicenseEvidence {
    pub family_key: String,
    #[serde(default)]
    pub license_url: String,
    #[serde(default)]
    pub license_kind: String,
    #[serde(default)]
    pub proof: String,
    #[serde(default)]
    pub scopes: Vec<String>,
    #[serde(default)]
    pub updated_at: i64,
}

impl LicenseEvidence {
    pub fn is_empty(&self) -> bool {
        self.license_url.trim().is_empty()
            && self.license_kind.trim().is_empty()
            && self.proof.trim().is_empty()
            && self.scopes.is_empty()
    }
}

fn clean_license_scopes(scopes: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for s in scopes {
        let s = s.trim();
        if LICENSE_SCOPES.contains(&s) && !out.iter().any(|x| x == s) {
            out.push(s.to_string());
        }
    }
    out
}

pub fn normalize_family_match_key(raw: &str) -> String {
    raw.trim()
        .to_lowercase()
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-' && *c != '_' && *c != '.')
        .collect()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CurationSnapshot {
    pub license_tier: String,
    pub license_manual: bool,
    pub license_source: String,
    pub license_note: Option<String>,
    pub license_expires_at: Option<String>,
    pub style_override: Option<String>,
    pub brand_override: Option<String>,
    pub script_override: Option<String>,
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CurationChange {
    pub font_id: String,
    #[serde(default)]
    pub name: String,
    pub before: CurationSnapshot,
    pub after: CurationSnapshot,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CurationHistoryEntry {
    pub id: i64,
    pub created_at: i64,
    pub actor: String,
    pub action: String,
    pub font_count: i64,
    pub sample_names: Vec<String>,
    pub undone: bool,
}

fn current_actor() -> String {
    std::env::var("USERNAME")
        .or_else(|_| std::env::var("USER"))
        .unwrap_or_default()
}

fn describe_curate_request(req: &crate::models::BatchCurateRequest) -> String {
    let mut parts: Vec<String> = Vec::new();
    if req.reset_license_to_auto {
        parts.push("重置为自动识别".to_string());
    }
    if let Some(ref t) = req.license_tier {
        parts.push(format!("授权→{}", t.trim()));
    } else if req.license_source.as_deref().map(str::trim) == Some("manual") {
        parts.push("标为已核验".to_string());
    } else if let Some(ref s) = req.license_source {
        parts.push(format!("来源→{}", s.trim()));
    }
    if req.clear_license_note {
        parts.push("清空备注".to_string());
    } else if req.license_note.is_some() {
        parts.push("修改备注".to_string());
    }
    if let Some(ref s) = req.style_override {
        parts.push(format!("风格→{}", s.trim()));
    }
    if let Some(ref b) = req.brand_override {
        parts.push(format!("品牌→{}", b.trim()));
    }
    if let Some(ref s) = req.script_override {
        parts.push(format!("文字→{}", s.trim()));
    }
    if let Some(ref tags) = req.tags {
        parts.push(if req.merge_tags {
            format!("追加标签 {}", tags.join("/"))
        } else {
            "修改标签".to_string()
        });
    }
    if parts.is_empty() {
        "批量标定".to_string()
    } else {
        parts.join("，")
    }
}

pub fn font_family_match_key(font: &FontRecord) -> String {
    let preferred = font
        .family_zh
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| Some(font.family_en.trim()).filter(|s| !s.is_empty()))
        .unwrap_or(font.display_name.trim());
    let norm = normalize_family_match_key(preferred);
    if !norm.is_empty() {
        norm
    } else {
        font.display_name.trim().to_lowercase()
    }
}

fn license_source_rank(src: &str) -> u8 {
    match src {
        "manual" => 5,
        "folder" => 4,
        "registry" => 3,
        "ai" => 2,
        _ => 1,
    }
}

fn should_cloud_license_override_local(
    local_manual: bool,
    local_updated_at: i64,
    cloud_manual: bool,
    cloud_updated_at: i64,
) -> bool {
    if cloud_manual && !local_manual {
        return true;
    }
    if !cloud_manual && local_manual {
        return false;
    }
    cloud_updated_at > local_updated_at
}

fn folder_basename_from_path(path: &str) -> String {
    path.trim()
        .trim_end_matches(['/', '\\'])
        .rsplit(['/', '\\'])
        .next()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("自定义字体")
        .to_string()
}

pub fn sanitize_font_file_stem(raw: &str, ext: &str) -> Result<String, String> {
    let mut text = raw.trim().to_string();
    let clean_ext = ext.trim().trim_start_matches('.');
    if !clean_ext.is_empty() {
        let suffix = format!(".{}", clean_ext);
        if text.len() > suffix.len()
            && text[text.len() - suffix.len()..].eq_ignore_ascii_case(&suffix)
        {
            text.truncate(text.len() - suffix.len());
        }
    }

    let mut sanitized = String::with_capacity(text.len());
    let mut prev_space = false;
    for ch in text.chars() {
        let mapped = match ch {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '-',
            c if c.is_control() => ' ',
            c => c,
        };
        if mapped == ' ' {
            if !prev_space {
                sanitized.push(' ');
                prev_space = true;
            }
        } else {
            sanitized.push(mapped);
            prev_space = false;
        }
    }

    let trimmed = sanitized.trim_matches(|c| c == ' ' || c == '.').to_string();
    if trimmed.is_empty() {
        return Err("字体文件名不能为空".to_string());
    }

    let upper = trimmed.to_ascii_uppercase();
    let reserved = matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    );
    if reserved {
        return Err(format!("不可使用系统保留文件名: {}", trimmed));
    }
    Ok(trimmed)
}

#[derive(Debug, Clone)]
pub struct UserFontMetaSnapshot {
    pub is_favorite: bool,
    pub tags: Vec<String>,
    pub cloud_synced: bool,
    pub cloud_key: Option<String>,
    pub license_tier: String,
    pub license_manual: bool,
    pub license_source: String,
    pub license_note: Option<String>,
    pub license_expires_at: Option<String>,
    pub style_override: Option<String>,
    pub brand_override: Option<String>,
    pub script_override: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ScanCacheEntry {
    pub file_path: String,
    pub file_size: i64,
    pub file_mtime: i64,
    pub source_type: String,
    pub folder_id: Option<String>,
    pub is_installed: bool,
}

pub struct Database {
    conn: Mutex<Connection>,
    pub data_dir: PathBuf,
}

impl Database {
    pub fn open_default() -> Result<Self, String> {
        let base = dirs::document_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("ShibaFont");
        Self::open_in_dir(base)
    }

    pub fn open_in_dir(data_dir: PathBuf) -> Result<Self, String> {
        std::fs::create_dir_all(&data_dir)
            .map_err(|e| format!("Failed to create data dir: {}", e))?;
        let db_path = data_dir.join("shibafont.db");
        let conn = Connection::open(&db_path)
            .map_err(|e| format!("Failed to open sqlite db: {}", e))?;
        let db = Self {
            conn: Mutex::new(conn),
            data_dir,
        };
        db.init_schema()?;
        Ok(db)
    }

    #[cfg(test)]
    pub fn open_in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory()
            .map_err(|e| format!("Failed to open in-memory sqlite: {}", e))?;
        let db = Self {
            conn: Mutex::new(conn),
            data_dir: std::env::temp_dir().join("shibafont_test"),
        };
        db.init_schema()?;
        Ok(db)
    }

    fn init_schema(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute_batch(
            r#"
            PRAGMA journal_mode = WAL;
            PRAGMA foreign_keys = ON;

            CREATE TABLE IF NOT EXISTS watched_folders (
                id TEXT PRIMARY KEY,
                path TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL,
                last_scanned_at INTEGER,
                default_license_tier TEXT,
                sync_to_cloud INTEGER NOT NULL DEFAULT 1,
                metadata_only INTEGER NOT NULL DEFAULT 0,
                default_style TEXT,
                default_brand TEXT,
                default_tags_json TEXT NOT NULL DEFAULT '[]'
            );

            CREATE TABLE IF NOT EXISTS fonts (
                id TEXT PRIMARY KEY,
                file_path TEXT NOT NULL UNIQUE,
                file_name TEXT NOT NULL,
                file_ext TEXT NOT NULL,
                file_size INTEGER NOT NULL,
                file_sha256 TEXT NOT NULL,
                source_type TEXT NOT NULL,
                folder_id TEXT,
                display_name TEXT NOT NULL,
                family_zh TEXT,
                family_en TEXT NOT NULL,
                subfamily TEXT NOT NULL,
                postscript_name TEXT NOT NULL,
                full_name TEXT NOT NULL,
                weight_class INTEGER NOT NULL DEFAULT 400,
                width_ratio REAL NOT NULL DEFAULT 0.0,
                is_italic INTEGER NOT NULL DEFAULT 0,
                version TEXT,
                copyright TEXT,
                pinyin_full TEXT NOT NULL DEFAULT '',
                pinyin_initials TEXT NOT NULL DEFAULT '',
                is_installed INTEGER NOT NULL DEFAULT 0,
                is_activated INTEGER NOT NULL DEFAULT 0,
                is_favorite INTEGER NOT NULL DEFAULT 0,
                tags_json TEXT NOT NULL DEFAULT '[]',
                name_aliases_json TEXT NOT NULL DEFAULT '[]',
                is_variable INTEGER NOT NULL DEFAULT 0,
                variable_axes_json TEXT NOT NULL DEFAULT '[]',
                detected_scripts_json TEXT NOT NULL DEFAULT '[]',
                license_tier TEXT NOT NULL DEFAULT 'commercial_check',
                license_manual INTEGER NOT NULL DEFAULT 0,
                license_source TEXT NOT NULL DEFAULT 'auto',
                license_note TEXT,
                license_expires_at TEXT,
                style_override TEXT,
                brand_override TEXT,
                script_override TEXT,
                use_count INTEGER NOT NULL DEFAULT 0,
                last_used_at INTEGER,
                internal_info_json TEXT,
                cloud_synced INTEGER NOT NULL DEFAULT 0,
                cloud_key TEXT,
                preview_key TEXT,
                updated_at INTEGER NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_fonts_sha ON fonts(file_sha256);
            CREATE INDEX IF NOT EXISTS idx_fonts_source ON fonts(source_type);
            CREATE INDEX IF NOT EXISTS idx_fonts_folder ON fonts(folder_id);

            CREATE TABLE IF NOT EXISTS collections (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL UNIQUE,
                color TEXT,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS font_collections (
                font_id TEXT NOT NULL,
                collection_id TEXT NOT NULL,
                PRIMARY KEY (font_id, collection_id)
            );

            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value_json TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS cloud_exclusions (
                sha256 TEXT PRIMARY KEY,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS curation_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                created_at INTEGER NOT NULL,
                actor TEXT NOT NULL DEFAULT '',
                action TEXT NOT NULL DEFAULT '',
                font_count INTEGER NOT NULL DEFAULT 0,
                changes_json TEXT NOT NULL DEFAULT '[]',
                undone INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS app_meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS license_evidence (
                family_key TEXT PRIMARY KEY,
                license_url TEXT NOT NULL DEFAULT '',
                license_kind TEXT NOT NULL DEFAULT '',
                proof TEXT NOT NULL DEFAULT '',
                scopes_json TEXT NOT NULL DEFAULT '[]',
                updated_at INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS font_migration_batches (
                id TEXT PRIMARY KEY,
                created_at INTEGER NOT NULL,
                mode TEXT NOT NULL,
                target_dir TEXT NOT NULL,
                total_count INTEGER NOT NULL DEFAULT 0,
                migrated_count INTEGER NOT NULL DEFAULT 0,
                total_bytes INTEGER NOT NULL DEFAULT 0,
                rolled_back INTEGER NOT NULL DEFAULT 0,
                rolled_back_at INTEGER
            );

            CREATE TABLE IF NOT EXISTS font_migration_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                batch_id TEXT NOT NULL,
                old_path TEXT NOT NULL,
                new_path TEXT NOT NULL,
                file_name TEXT NOT NULL,
                display_name TEXT NOT NULL,
                file_size INTEGER NOT NULL DEFAULT 0,
                file_sha256 TEXT NOT NULL DEFAULT '',
                source_scope TEXT NOT NULL DEFAULT '',
                mode TEXT NOT NULL DEFAULT 'shortcut',
                registry_json TEXT NOT NULL DEFAULT '[]',
                status TEXT NOT NULL DEFAULT 'migrated',
                message TEXT NOT NULL DEFAULT ''
            );
            CREATE INDEX IF NOT EXISTS idx_migration_items_batch ON font_migration_items(batch_id);

            CREATE TABLE IF NOT EXISTS pending_font_cleanups (
                file_path TEXT PRIMARY KEY,
                batch_id TEXT NOT NULL,
                file_size INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL,
                attempts INTEGER NOT NULL DEFAULT 0,
                last_error TEXT
            );
            "#,
        )
        .map_err(|e| format!("Schema init error: {}", e))?;
        let _ = conn.execute(
            "ALTER TABLE fonts ADD COLUMN name_aliases_json TEXT NOT NULL DEFAULT '[]'",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE fonts ADD COLUMN is_variable INTEGER NOT NULL DEFAULT 0",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE fonts ADD COLUMN variable_axes_json TEXT NOT NULL DEFAULT '[]'",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE fonts ADD COLUMN license_tier TEXT NOT NULL DEFAULT 'commercial_check'",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE fonts ADD COLUMN use_count INTEGER NOT NULL DEFAULT 0",
            [],
        );
        let _ = conn.execute("ALTER TABLE fonts ADD COLUMN last_used_at INTEGER", []);
        let _ = conn.execute("ALTER TABLE fonts ADD COLUMN internal_info_json TEXT", []);
        let _ = conn.execute(
            "ALTER TABLE fonts ADD COLUMN license_manual INTEGER NOT NULL DEFAULT 0",
            [],
        );
        let _ = conn.execute("ALTER TABLE fonts ADD COLUMN license_note TEXT", []);
        let _ = conn.execute("ALTER TABLE fonts ADD COLUMN license_expires_at TEXT", []);
        let _ = conn.execute("ALTER TABLE fonts ADD COLUMN preview_key TEXT", []);
        let _ = conn.execute(
            "ALTER TABLE watched_folders ADD COLUMN default_license_tier TEXT",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE watched_folders ADD COLUMN sync_to_cloud INTEGER NOT NULL DEFAULT 1",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE watched_folders ADD COLUMN metadata_only INTEGER NOT NULL DEFAULT 0",
            [],
        );
        let _ = conn.execute("ALTER TABLE watched_folders ADD COLUMN default_style TEXT", []);
        let _ = conn.execute("ALTER TABLE watched_folders ADD COLUMN default_brand TEXT", []);
        let _ = conn.execute(
            "ALTER TABLE watched_folders ADD COLUMN default_tags_json TEXT NOT NULL DEFAULT '[]'",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE fonts ADD COLUMN license_source TEXT NOT NULL DEFAULT 'auto'",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE collections ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE collections ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0",
            [],
        );
        let _ = conn.execute("ALTER TABLE fonts ADD COLUMN style_override TEXT", []);
        let _ = conn.execute("ALTER TABLE fonts ADD COLUMN brand_override TEXT", []);
        let _ = conn.execute("ALTER TABLE fonts ADD COLUMN script_override TEXT", []);
        let _ = conn.execute(
            "ALTER TABLE fonts ADD COLUMN width_ratio REAL NOT NULL DEFAULT 0.0",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE fonts ADD COLUMN detected_scripts_json TEXT NOT NULL DEFAULT '[]'",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE fonts ADD COLUMN file_mtime INTEGER NOT NULL DEFAULT 0",
            [],
        );
        let _ = conn.execute("ALTER TABLE curation_history ADD COLUMN undone_at INTEGER", []);
        let _ = conn.execute(
            "UPDATE fonts SET license_source = 'manual' WHERE COALESCE(license_manual, 0) = 1 AND COALESCE(license_source, 'auto') = 'auto'",
            [],
        );
        let _ = conn.execute(
            "UPDATE fonts SET style_override = NULL WHERE style_override IN ('sans', 'serif', 'script', 'mono', 'display')",
            [],
        );
        let _ = conn.execute(
            "UPDATE watched_folders SET default_style = NULL WHERE default_style IN ('sans', 'serif', 'script', 'mono', 'display')",
            [],
        );
        Ok(())
    }

    pub fn load_settings(&self) -> AppSettings {
        let conn = match self.conn.lock() {
            Ok(c) => c,
            Err(_) => return AppSettings::default(),
        };
        let row: Option<String> = conn
            .query_row(
                "SELECT value_json FROM settings WHERE key = 'app_settings'",
                [],
                |r| r.get(0),
            )
            .optional()
            .ok()
            .flatten();

        if let Some(json) = row {
            if let Ok(mut parsed) = serde_json::from_str::<AppSettings>(&json) {
                if parsed.api_token.trim().is_empty() {
                    parsed.api_token = format!("sf_{}", uuid::Uuid::new_v4().simple());
                }
                if parsed.public_catalog.base_url.trim().is_empty()
                    && !crate::models::DEFAULT_PUBLIC_CATALOG_BASE_URL.trim().is_empty()
                {
                    parsed.public_catalog.base_url =
                        crate::models::DEFAULT_PUBLIC_CATALOG_BASE_URL.trim().to_string();
                }
                if parsed.public_catalog.mode.trim().is_empty() {
                    parsed.public_catalog.mode =
                        crate::models::DEFAULT_PUBLIC_CATALOG_MODE.to_string();
                }
                if parsed.public_catalog.prefix.trim().is_empty() {
                    parsed.public_catalog.prefix =
                        crate::models::DEFAULT_PUBLIC_CATALOG_PREFIX.to_string();
                }
                parsed
                    .custom_styles
                    .retain(|s| s.starts_with(CUSTOM_STYLE_PREFIX) && is_valid_style_category(s));
                parsed.registry_custom_styles = conn
                    .query_row(
                        "SELECT value FROM app_meta WHERE key = 'registry_custom_styles'",
                        [],
                        |r| r.get::<_, String>(0),
                    )
                    .optional()
                    .ok()
                    .flatten()
                    .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
                    .unwrap_or_default();
                return parsed;
            }
        }
        let defaults = AppSettings::default();
        drop(conn);
        let _ = self.save_settings(&defaults);
        defaults
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<(), String> {
        let json = serde_json::to_string(settings).map_err(|e| e.to_string())?;
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value_json) VALUES ('app_settings', ?1)
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
            params![json],
        )
        .map_err(|e| format!("Save settings failed: {}", e))?;
        Ok(())
    }

    pub fn list_folders(&self) -> Result<Vec<WatchedFolder>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut paths_by_folder: HashMap<String, Vec<String>> = HashMap::new();
        {
            let mut p_stmt = conn
                .prepare("SELECT folder_id, file_path FROM fonts WHERE folder_id IS NOT NULL")
                .map_err(|e| e.to_string())?;
            let p_rows = p_stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                .map_err(|e| e.to_string())?;
            for row in p_rows.flatten() {
                paths_by_folder.entry(row.0).or_default().push(row.1);
            }
        }
        let mut stmt = conn
            .prepare(
                "SELECT wf.id, wf.path, wf.name, wf.last_scanned_at,
                        (SELECT COUNT(*) FROM fonts f WHERE f.folder_id = wf.id) AS font_count,
                        wf.default_license_tier,
                        COALESCE(wf.sync_to_cloud, 1),
                        COALESCE(wf.metadata_only, 0),
                        wf.default_style,
                        wf.default_brand,
                        COALESCE(wf.default_tags_json, '[]')
                 FROM watched_folders wf
                 ORDER BY wf.name COLLATE NOCASE ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let id: String = r.get(0)?;
                let path: String = r.get(1)?;
                let tags_json: String = r.get::<_, String>(10).unwrap_or_else(|_| "[]".to_string());
                let default_tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
                let folder_paths = paths_by_folder.get(&id).map(Vec::as_slice).unwrap_or(&[]);
                let subfolders = list_immediate_subfolders(&path, folder_paths);
                Ok(WatchedFolder {
                    id,
                    path,
                    name: r.get(2)?,
                    last_scanned_at: r.get(3)?,
                    font_count: r.get(4)?,
                    default_license_tier: r.get(5)?,
                    sync_to_cloud: r.get::<_, i32>(6).unwrap_or(1) != 0,
                    metadata_only: r.get::<_, i32>(7).unwrap_or(0) != 0,
                    default_style: r.get(8)?,
                    default_brand: r.get(9)?,
                    default_tags,
                    subfolders,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn add_folder(&self, path: &str, name: Option<&str>) -> Result<WatchedFolder, String> {
        let clean = path.trim().trim_end_matches(['/', '\\']).to_string();
        if clean.is_empty() {
            return Err("文件夹路径不能为空".to_string());
        }
        let derived_name = name
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| folder_basename_from_path(&clean));

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let existing: Option<(
            String,
            String,
            Option<i64>,
            Option<String>,
            i32,
            i32,
            Option<String>,
            Option<String>,
            String,
        )> = conn
            .query_row(
                "SELECT id, name, last_scanned_at, default_license_tier, COALESCE(sync_to_cloud, 1),
                        COALESCE(metadata_only, 0), default_style, default_brand, COALESCE(default_tags_json, '[]')
                 FROM watched_folders WHERE LOWER(path) = LOWER(?1)",
                params![clean],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                        r.get(7)?,
                        r.get::<_, String>(8).unwrap_or_else(|_| "[]".to_string()),
                    ))
                },
            )
            .optional()
            .map_err(|e| e.to_string())?;

        if let Some((id, ex_name, scanned, def_lic, sync_flag, meta_only, def_style, def_brand, tags_json)) =
            existing
        {
            let cnt: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM fonts WHERE folder_id = ?1",
                    params![id],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            let default_tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
            let folder_paths: Vec<String> = conn
                .prepare("SELECT file_path FROM fonts WHERE folder_id = ?1")
                .and_then(|mut s| {
                    let rows = s.query_map(params![id], |r| r.get::<_, String>(0))?;
                    Ok(rows.flatten().collect())
                })
                .unwrap_or_default();
            let subfolders = list_immediate_subfolders(&clean, &folder_paths);
            return Ok(WatchedFolder {
                id,
                path: clean,
                name: ex_name,
                font_count: cnt,
                last_scanned_at: scanned,
                default_license_tier: def_lic,
                sync_to_cloud: sync_flag != 0,
                metadata_only: meta_only != 0,
                default_style: def_style,
                default_brand: def_brand,
                default_tags,
                subfolders,
            });
        }

        let id = uuid::Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO watched_folders (
                id, path, name, last_scanned_at, default_license_tier, sync_to_cloud,
                metadata_only, default_style, default_brand, default_tags_json
             ) VALUES (?1, ?2, ?3, NULL, NULL, 1, 0, NULL, NULL, '[]')",
            params![id, clean, derived_name],
        )
        .map_err(|e| format!("添加文件夹失败: {}", e))?;

        let subfolders = list_immediate_subfolders(&clean, &[]);
        Ok(WatchedFolder {
            id,
            path: clean,
            name: derived_name,
            font_count: 0,
            last_scanned_at: None,
            default_license_tier: None,
            sync_to_cloud: true,
            metadata_only: false,
            default_style: None,
            default_brand: None,
            default_tags: Vec::new(),
            subfolders,
        })
    }

    pub fn set_folder_options(
        &self,
        folder_id: &str,
        name: Option<&str>,
        default_license_tier: Option<Option<&str>>,
        sync_to_cloud: Option<bool>,
        apply_to_existing: bool,
    ) -> Result<WatchedFolder, String> {
        self.set_folder_options_full(
            folder_id,
            name,
            default_license_tier,
            sync_to_cloud,
            None,
            None,
            None,
            None,
            apply_to_existing,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn set_folder_options_full(
        &self,
        folder_id: &str,
        name: Option<&str>,
        default_license_tier: Option<Option<&str>>,
        sync_to_cloud: Option<bool>,
        metadata_only: Option<bool>,
        default_style: Option<Option<&str>>,
        default_brand: Option<Option<&str>>,
        default_tags: Option<&[String]>,
        apply_to_existing: bool,
    ) -> Result<WatchedFolder, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = chrono::Utc::now().timestamp();

        if let Some(raw_name) = name {
            let trimmed = raw_name.trim();
            let resolved_name = if !trimmed.is_empty() {
                trimmed.to_string()
            } else {
                let path_opt: Option<String> = conn
                    .query_row(
                        "SELECT path FROM watched_folders WHERE id = ?1",
                        params![folder_id],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                path_opt
                    .as_deref()
                    .map(folder_basename_from_path)
                    .unwrap_or_else(|| "自定义字体".to_string())
            };
            conn.execute(
                "UPDATE watched_folders SET name = ?1 WHERE id = ?2",
                params![resolved_name, folder_id],
            )
            .map_err(|e| e.to_string())?;
        }
        if let Some(lic_opt) = default_license_tier {
            let clean_lic = lic_opt.map(|s| s.trim()).filter(|s| !s.is_empty());
            if let Some(t) = clean_lic {
                if !is_valid_license_tier(t) {
                    return Err(format!("无效的商用授权等级: {}", t));
                }
            }
            conn.execute(
                "UPDATE watched_folders SET default_license_tier = ?1 WHERE id = ?2",
                params![clean_lic, folder_id],
            )
            .map_err(|e| e.to_string())?;
            if apply_to_existing {
                if let Some(t) = clean_lic {
                    conn.execute(
                        "UPDATE fonts
                         SET license_tier = ?1,
                             license_source = 'folder',
                             updated_at = ?2
                         WHERE folder_id = ?3
                           AND COALESCE(license_manual, 0) = 0
                           AND COALESCE(license_source, 'auto') != 'manual'",
                        params![t, now, folder_id],
                    )
                    .map_err(|e| e.to_string())?;
                } else {
                    // Re-run auto detection for fonts whose license came from folder default
                    let mut stmt = conn
                        .prepare(
                            "SELECT id, family_zh, family_en, full_name, postscript_name, copyright
                             FROM fonts
                             WHERE folder_id = ?1
                               AND COALESCE(license_manual, 0) = 0
                               AND COALESCE(license_source, 'auto') = 'folder'",
                        )
                        .map_err(|e| e.to_string())?;
                    let rows: Vec<(String, Option<String>, String, String, String, Option<String>)> =
                        stmt.query_map(params![folder_id], |r| {
                            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))
                        })
                        .map_err(|e| e.to_string())?
                        .flatten()
                        .collect();
                    drop(stmt);
                    for (fid, fzh, fen, fname, ps, cp) in rows {
                        let detected = crate::scanner::detect_license_tier(
                            fzh.as_deref(),
                            &fen,
                            &fname,
                            &ps,
                            cp.as_deref(),
                            None,
                        );
                        conn.execute(
                            "UPDATE fonts
                             SET license_tier = ?1, license_source = 'auto', updated_at = ?2
                             WHERE id = ?3",
                            params![detected, now, fid],
                        )
                        .map_err(|e| e.to_string())?;
                    }
                }
            }
        }
        if let Some(sync_flag) = sync_to_cloud {
            conn.execute(
                "UPDATE watched_folders SET sync_to_cloud = ?1 WHERE id = ?2",
                params![if sync_flag { 1 } else { 0 }, folder_id],
            )
            .map_err(|e| e.to_string())?;
        }
        if let Some(meta_only) = metadata_only {
            conn.execute(
                "UPDATE watched_folders SET metadata_only = ?1 WHERE id = ?2",
                params![if meta_only { 1 } else { 0 }, folder_id],
            )
            .map_err(|e| e.to_string())?;
        }
        if let Some(style_opt) = default_style {
            let clean_style = style_opt.map(|s| s.trim()).filter(|s| !s.is_empty());
            if let Some(st) = clean_style {
                if !is_valid_style_category(st) {
                    return Err(format!("无效的风格分类: {}", st));
                }
            }
            conn.execute(
                "UPDATE watched_folders SET default_style = ?1 WHERE id = ?2",
                params![clean_style, folder_id],
            )
            .map_err(|e| e.to_string())?;
            if apply_to_existing {
                if let Some(st) = clean_style {
                    conn.execute(
                        "UPDATE fonts
                         SET style_override = ?1, updated_at = ?2
                         WHERE folder_id = ?3 AND COALESCE(license_manual, 0) = 0",
                        params![st, now, folder_id],
                    )
                    .map_err(|e| e.to_string())?;
                }
            }
        }
        if let Some(brand_opt) = default_brand {
            let clean_brand = brand_opt.map(|s| s.trim()).filter(|s| !s.is_empty());
            conn.execute(
                "UPDATE watched_folders SET default_brand = ?1 WHERE id = ?2",
                params![clean_brand, folder_id],
            )
            .map_err(|e| e.to_string())?;
            if apply_to_existing {
                if let Some(br) = clean_brand {
                    conn.execute(
                        "UPDATE fonts
                         SET brand_override = ?1, updated_at = ?2
                         WHERE folder_id = ?3 AND COALESCE(license_manual, 0) = 0",
                        params![br, now, folder_id],
                    )
                    .map_err(|e| e.to_string())?;
                }
            }
        }
        if let Some(tags) = default_tags {
            let clean_tags: Vec<String> = tags
                .iter()
                .map(|t| t.trim().to_string())
                .filter(|t| !t.is_empty())
                .collect();
            let tags_json = serde_json::to_string(&clean_tags).unwrap_or_else(|_| "[]".to_string());
            conn.execute(
                "UPDATE watched_folders SET default_tags_json = ?1 WHERE id = ?2",
                params![tags_json, folder_id],
            )
            .map_err(|e| e.to_string())?;
            if apply_to_existing && !clean_tags.is_empty() {
                let mut stmt = conn
                    .prepare(
                        "SELECT id, tags_json FROM fonts WHERE folder_id = ?1 AND COALESCE(license_manual, 0) = 0",
                    )
                    .map_err(|e| e.to_string())?;
                let rows: Vec<(String, String)> = stmt
                    .query_map(params![folder_id], |r| Ok((r.get(0)?, r.get(1)?)))
                    .map_err(|e| e.to_string())?
                    .flatten()
                    .collect();
                drop(stmt);
                for (fid, existing_json) in rows {
                    let mut existing_tags: Vec<String> =
                        serde_json::from_str(&existing_json).unwrap_or_default();
                    let mut changed = false;
                    for t in &clean_tags {
                        if !existing_tags.iter().any(|x| x == t) {
                            existing_tags.push(t.clone());
                            changed = true;
                        }
                    }
                    if changed {
                        let next_json = serde_json::to_string(&existing_tags)
                            .unwrap_or_else(|_| "[]".to_string());
                        conn.execute(
                            "UPDATE fonts SET tags_json = ?1, updated_at = ?2 WHERE id = ?3",
                            params![next_json, now, fid],
                        )
                        .map_err(|e| e.to_string())?;
                    }
                }
            }
        }

        let folder_paths: Vec<String> = conn
            .prepare("SELECT file_path FROM fonts WHERE folder_id = ?1")
            .and_then(|mut s| {
                let rows = s.query_map(params![folder_id], |r| r.get::<_, String>(0))?;
                Ok(rows.flatten().collect())
            })
            .unwrap_or_default();
        conn.query_row(
            "SELECT wf.id, wf.path, wf.name, wf.last_scanned_at,
                    (SELECT COUNT(*) FROM fonts f WHERE f.folder_id = wf.id) AS font_count,
                    wf.default_license_tier,
                    COALESCE(wf.sync_to_cloud, 1),
                    COALESCE(wf.metadata_only, 0),
                    wf.default_style,
                    wf.default_brand,
                    COALESCE(wf.default_tags_json, '[]')
             FROM watched_folders wf WHERE wf.id = ?1",
            params![folder_id],
            |r| {
                let path: String = r.get(1)?;
                let tags_json: String = r.get::<_, String>(10).unwrap_or_else(|_| "[]".to_string());
                let default_tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
                let subfolders = list_immediate_subfolders(&path, &folder_paths);
                Ok(WatchedFolder {
                    id: r.get(0)?,
                    path,
                    name: r.get(2)?,
                    last_scanned_at: r.get(3)?,
                    font_count: r.get(4)?,
                    default_license_tier: r.get(5)?,
                    sync_to_cloud: r.get::<_, i32>(6).unwrap_or(1) != 0,
                    metadata_only: r.get::<_, i32>(7).unwrap_or(0) != 0,
                    default_style: r.get(8)?,
                    default_brand: r.get(9)?,
                    default_tags,
                    subfolders,
                })
            },
        )
        .map_err(|e| format!("未找到该目录或读取失败: {}", e))
    }

    pub fn mark_folder_scanned(&self, folder_id: &str, ts: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE watched_folders SET last_scanned_at = ?1 WHERE id = ?2",
            params![ts, folder_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn remove_folder(&self, folder_id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM font_collections WHERE font_id IN (SELECT id FROM fonts WHERE folder_id = ?1)",
            params![folder_id],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM fonts WHERE folder_id = ?1",
            params![folder_id],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM watched_folders WHERE id = ?1",
            params![folder_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Snapshot user metadata by SHA-256 so rescanning moved files preserves favorites, tags, license & cloud flags.
    pub fn snapshot_user_meta_by_sha(&self) -> HashMap<String, UserFontMetaSnapshot> {
        let mut map = HashMap::new();
        let Ok(conn) = self.conn.lock() else {
            return map;
        };
        let Ok(mut stmt) = conn.prepare(
            "SELECT file_sha256, is_favorite, tags_json, cloud_synced, cloud_key,
                    license_tier, COALESCE(license_manual, 0), COALESCE(license_source, 'auto'),
                    license_note, license_expires_at,
                    style_override, brand_override, script_override
             FROM fonts",
        ) else {
            return map;
        };
        if let Ok(rows) = stmt.query_map([], |r| {
            let sha: String = r.get(0)?;
            let fav: i32 = r.get(1)?;
            let tags_json: String = r.get(2)?;
            let synced: i32 = r.get(3)?;
            let key: Option<String> = r.get(4)?;
            let license_tier: String = r
                .get::<_, String>(5)
                .unwrap_or_else(|_| "commercial_check".to_string());
            let license_manual: i32 = r.get::<_, i32>(6).unwrap_or(0);
            let mut license_source: String = r
                .get::<_, String>(7)
                .unwrap_or_else(|_| "auto".to_string());
            if license_manual != 0 && license_source == "auto" {
                license_source = "manual".to_string();
            }
            let license_note: Option<String> = r.get(8)?;
            let license_expires_at: Option<String> = r.get(9)?;
            let style_override: Option<String> = r.get(10)?;
            let brand_override: Option<String> = r.get(11)?;
            let script_override: Option<String> = r.get(12)?;
            let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
            Ok((
                sha,
                UserFontMetaSnapshot {
                    is_favorite: fav != 0,
                    tags,
                    cloud_synced: synced != 0,
                    cloud_key: key,
                    license_tier,
                    license_manual: license_manual != 0,
                    license_source,
                    license_note,
                    license_expires_at,
                    style_override,
                    brand_override,
                    script_override,
                },
            ))
        }) {
            for item in rows.flatten() {
                map.entry(item.0)
                    .and_modify(|existing: &mut UserFontMetaSnapshot| {
                        let new_rank = license_source_rank(&item.1.license_source);
                        let old_rank = license_source_rank(&existing.license_source);
                        if new_rank > old_rank || (!existing.license_manual && item.1.license_manual) {
                            *existing = item.1.clone();
                        }
                    })
                    .or_insert(item.1);
            }
        }
        map
    }

    pub fn load_scan_cache(&self) -> HashMap<String, ScanCacheEntry> {
        let mut map = HashMap::new();
        let Ok(conn) = self.conn.lock() else {
            return map;
        };
        let Ok(mut stmt) = conn.prepare(
            "SELECT file_path, file_size, COALESCE(file_mtime, 0), source_type, folder_id, is_installed
             FROM fonts
             WHERE file_path NOT LIKE 'cloud://%' AND file_path NOT LIKE 'public://%'",
        ) else {
            return map;
        };
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok(ScanCacheEntry {
                file_path: r.get(0)?,
                file_size: r.get(1)?,
                file_mtime: r.get(2)?,
                source_type: r.get(3)?,
                folder_id: r.get(4)?,
                is_installed: r.get::<_, i64>(5)? != 0,
            })
        }) {
            for entry in rows.flatten() {
                let key = normalize_dir_path_key(&entry.file_path);
                map.insert(key, entry);
            }
        }
        map
    }

    pub fn update_fonts_installed_flags(&self, updates: &[(String, bool)]) -> Result<(), String> {
        if updates.is_empty() {
            return Ok(());
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        {
            let mut stmt = tx
                .prepare(
                    "UPDATE fonts
                     SET is_installed = ?1,
                         is_activated = CASE WHEN ?1 = 1 THEN 1 ELSE is_activated END
                     WHERE file_path = ?2",
                )
                .map_err(|e| e.to_string())?;
            for (path, is_installed) in updates {
                let flag = if *is_installed { 1i64 } else { 0i64 };
                stmt.execute(params![flag, path])
                    .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn upsert_fonts_batch(&self, fonts: &[FontRecord]) -> Result<(), String> {
        let with_zero: Vec<(FontRecord, i64)> = fonts.iter().cloned().map(|f| (f, 0)).collect();
        self.upsert_fonts_batch_with_mtimes(&with_zero)
    }

    pub fn upsert_fonts_batch_with_mtimes(&self, fonts: &[(FontRecord, i64)]) -> Result<(), String> {
        if fonts.is_empty() {
            return Ok(());
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        {
            let mut stmt = tx
                .prepare(
                    r#"
                    INSERT INTO fonts (
                        id, file_path, file_name, file_ext, file_size, file_sha256,
                        source_type, folder_id, display_name, family_zh, family_en,
                        subfamily, postscript_name, full_name, weight_class, is_italic,
                        version, copyright, pinyin_full, pinyin_initials,
                        is_installed, is_activated, is_favorite, tags_json,
                        name_aliases_json, cloud_synced, cloud_key, updated_at,
                        is_variable, variable_axes_json, license_tier,
                        license_manual, license_source, license_note, license_expires_at,
                        style_override, brand_override, script_override, preview_key,
                        width_ratio, detected_scripts_json, file_mtime
                    ) VALUES (
                        ?1, ?2, ?3, ?4, ?5, ?6,
                        ?7, ?8, ?9, ?10, ?11,
                        ?12, ?13, ?14, ?15, ?16,
                        ?17, ?18, ?19, ?20,
                        ?21, ?22, ?23, ?24,
                        ?25, ?26, ?27, ?28,
                        ?29, ?30, ?31,
                        ?32, ?33, ?34, ?35,
                        ?36, ?37, ?38, ?39,
                        ?40, ?41, ?42
                    )
                    ON CONFLICT(file_path) DO UPDATE SET
                        file_name = excluded.file_name,
                        file_ext = excluded.file_ext,
                        file_size = excluded.file_size,
                        file_sha256 = excluded.file_sha256,
                        source_type = excluded.source_type,
                        folder_id = excluded.folder_id,
                        display_name = excluded.display_name,
                        family_zh = excluded.family_zh,
                        family_en = excluded.family_en,
                        subfamily = excluded.subfamily,
                        postscript_name = excluded.postscript_name,
                        full_name = excluded.full_name,
                        weight_class = excluded.weight_class,
                        width_ratio = CASE
                            WHEN excluded.width_ratio > 0.0 THEN excluded.width_ratio
                            ELSE fonts.width_ratio
                        END,
                        is_italic = excluded.is_italic,
                        version = excluded.version,
                        copyright = excluded.copyright,
                        pinyin_full = excluded.pinyin_full,
                        pinyin_initials = excluded.pinyin_initials,
                        is_installed = excluded.is_installed,
                        is_activated = CASE WHEN excluded.is_installed = 1 THEN 1 ELSE fonts.is_activated END,
                        name_aliases_json = CASE
                            WHEN length(excluded.name_aliases_json) > 2 THEN excluded.name_aliases_json
                            ELSE fonts.name_aliases_json
                        END,
                        is_variable = MAX(fonts.is_variable, excluded.is_variable),
                        variable_axes_json = CASE
                            WHEN length(excluded.variable_axes_json) > 2 THEN excluded.variable_axes_json
                            ELSE fonts.variable_axes_json
                        END,
                        detected_scripts_json = CASE
                            WHEN length(excluded.detected_scripts_json) > 2 THEN excluded.detected_scripts_json
                            ELSE fonts.detected_scripts_json
                        END,
                        license_tier = CASE
                            WHEN COALESCE(fonts.license_manual, 0) = 1 AND excluded.license_manual = 0 THEN fonts.license_tier
                            WHEN excluded.license_manual = 1 THEN excluded.license_tier
                            WHEN excluded.license_source IN ('ai', 'registry', 'folder') THEN excluded.license_tier
                            WHEN excluded.license_tier != 'commercial_check' THEN excluded.license_tier
                            ELSE fonts.license_tier
                        END,
                        license_manual = MAX(COALESCE(fonts.license_manual, 0), excluded.license_manual),
                        license_source = CASE
                            WHEN COALESCE(fonts.license_manual, 0) = 1 AND excluded.license_manual = 0 THEN COALESCE(fonts.license_source, 'manual')
                            WHEN excluded.license_manual = 1 THEN 'manual'
                            WHEN excluded.license_source != 'auto' THEN excluded.license_source
                            ELSE COALESCE(fonts.license_source, 'auto')
                        END,
                        license_note = CASE
                            WHEN COALESCE(fonts.license_manual, 0) = 1 AND excluded.license_manual = 0 THEN fonts.license_note
                            ELSE COALESCE(excluded.license_note, fonts.license_note)
                        END,
                        license_expires_at = CASE
                            WHEN COALESCE(fonts.license_manual, 0) = 1 AND excluded.license_manual = 0 THEN fonts.license_expires_at
                            ELSE COALESCE(excluded.license_expires_at, fonts.license_expires_at)
                        END,
                        style_override = CASE
                            WHEN COALESCE(fonts.license_manual, 0) = 1 AND excluded.license_manual = 0 THEN COALESCE(fonts.style_override, excluded.style_override)
                            ELSE COALESCE(excluded.style_override, fonts.style_override)
                        END,
                        brand_override = CASE
                            WHEN COALESCE(fonts.license_manual, 0) = 1 AND excluded.license_manual = 0 THEN COALESCE(fonts.brand_override, excluded.brand_override)
                            ELSE COALESCE(excluded.brand_override, fonts.brand_override)
                        END,
                        script_override = CASE
                            WHEN COALESCE(fonts.license_manual, 0) = 1 AND excluded.license_manual = 0 THEN COALESCE(fonts.script_override, excluded.script_override)
                            ELSE COALESCE(excluded.script_override, fonts.script_override)
                        END,
                        cloud_synced = MAX(fonts.cloud_synced, excluded.cloud_synced),
                        cloud_key = COALESCE(fonts.cloud_key, excluded.cloud_key),
                        preview_key = COALESCE(excluded.preview_key, fonts.preview_key),
                        updated_at = excluded.updated_at,
                        file_mtime = CASE
                            WHEN excluded.file_mtime > 0 THEN excluded.file_mtime
                            ELSE fonts.file_mtime
                        END
                    "#,
                )
                .map_err(|e| e.to_string())?;

            for (f, file_mtime) in fonts {
                let tags_json = serde_json::to_string(&f.tags).unwrap_or_else(|_| "[]".to_string());
                let aliases_json =
                    serde_json::to_string(&f.name_aliases).unwrap_or_else(|_| "[]".to_string());
                let axes_json =
                    serde_json::to_string(&f.variable_axes).unwrap_or_else(|_| "[]".to_string());
                let detected_scripts_json =
                    serde_json::to_string(&f.detected_scripts).unwrap_or_else(|_| "[]".to_string());
                let lic = if f.license_tier.trim().is_empty() {
                    "commercial_check"
                } else {
                    f.license_tier.as_str()
                };
                let lic_src = if f.license_manual {
                    "manual"
                } else if is_valid_license_source(f.license_source.trim()) {
                    f.license_source.trim()
                } else {
                    "auto"
                };
                stmt.execute(params![
                    f.id,
                    f.file_path,
                    f.file_name,
                    f.file_ext,
                    f.file_size,
                    f.file_sha256,
                    f.source_type,
                    f.folder_id,
                    f.display_name,
                    f.family_zh,
                    f.family_en,
                    f.subfamily,
                    f.postscript_name,
                    f.full_name,
                    f.weight_class,
                    if f.is_italic { 1 } else { 0 },
                    f.version,
                    f.copyright,
                    f.pinyin_full,
                    f.pinyin_initials,
                    if f.is_installed { 1 } else { 0 },
                    if f.is_activated { 1 } else { 0 },
                    if f.is_favorite { 1 } else { 0 },
                    tags_json,
                    aliases_json,
                    if f.cloud_synced { 1 } else { 0 },
                    f.cloud_key,
                    f.updated_at,
                    if f.is_variable { 1 } else { 0 },
                    axes_json,
                    lic,
                    if f.license_manual { 1 } else { 0 },
                    lic_src,
                    f.license_note,
                    f.license_expires_at,
                    f.style_override,
                    f.brand_override,
                    f.script_override,
                    f.preview_key,
                    f.width_ratio as f64,
                    detected_scripts_json,
                    file_mtime,
                ])
                .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn remove_missing_paths_for_scope(
        &self,
        source_type: &str,
        folder_id: Option<&str>,
        present_paths: &std::collections::HashSet<String>,
    ) -> Result<usize, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let existing: Vec<(String, String)> = if let Some(fid) = folder_id {
            let mut stmt = conn
                .prepare("SELECT id, file_path FROM fonts WHERE source_type = ?1 AND folder_id = ?2")
                .map_err(|e| e.to_string())?;
            let rows: Vec<(String, String)> = stmt
                .query_map(params![source_type, fid], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(|e| e.to_string())?
                .flatten()
                .collect();
            rows
        } else {
            let mut stmt = conn
                .prepare("SELECT id, file_path FROM fonts WHERE source_type = ?1 AND folder_id IS NULL")
                .map_err(|e| e.to_string())?;
            let rows: Vec<(String, String)> = stmt
                .query_map(params![source_type], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(|e| e.to_string())?
                .flatten()
                .collect();
            rows
        };

        let mut removed = 0usize;
        for (id, path) in existing {
            if !present_paths.contains(&path) {
                conn.execute("DELETE FROM font_collections WHERE font_id = ?1", params![id])
                    .map_err(|e| e.to_string())?;
                conn.execute("DELETE FROM fonts WHERE id = ?1", params![id])
                    .map_err(|e| e.to_string())?;
                removed += 1;
            }
        }
        Ok(removed)
    }

    pub fn remove_missing_paths_for_subfolder(
        &self,
        folder_id: &str,
        subfolder_path: &str,
        present_paths: &std::collections::HashSet<String>,
    ) -> Result<usize, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT id, file_path FROM fonts WHERE source_type = 'folder' AND folder_id = ?1")
            .map_err(|e| e.to_string())?;
        let existing: Vec<(String, String)> = stmt
            .query_map(params![folder_id], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(|e| e.to_string())?
            .flatten()
            .collect();
        let present_norm: std::collections::HashSet<String> = present_paths
            .iter()
            .map(|p| normalize_dir_path_key(p))
            .collect();

        let mut removed = 0usize;
        for (id, path) in existing {
            if !path_is_under_dir(&path, subfolder_path) {
                continue;
            }
            if !present_paths.contains(&path) && !present_norm.contains(&normalize_dir_path_key(&path)) {
                conn.execute("DELETE FROM font_collections WHERE font_id = ?1", params![id])
                    .map_err(|e| e.to_string())?;
                conn.execute("DELETE FROM fonts WHERE id = ?1", params![id])
                    .map_err(|e| e.to_string())?;
                removed += 1;
            }
        }
        Ok(removed)
    }

    pub fn set_font_activated(&self, id: &str, activated: bool) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE fonts SET is_activated = ?1, updated_at = ?2 WHERE id = ?3",
            params![if activated { 1 } else { 0 }, chrono::Utc::now().timestamp(), id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn set_fonts_activated_batch(
        &self,
        ids: &[String],
        activated: bool,
    ) -> Result<usize, String> {
        if ids.is_empty() {
            return Ok(0);
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let flag = if activated { 1i64 } else { 0i64 };
        let now = chrono::Utc::now().timestamp();
        let mut updated = 0usize;
        {
            let mut stmt = tx
                .prepare("UPDATE fonts SET is_activated = ?1, updated_at = ?2 WHERE id = ?3 AND is_installed = 0")
                .map_err(|e| e.to_string())?;
            for id in ids {
                updated += stmt.execute(params![flag, now, id]).unwrap_or(0);
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(updated)
    }

    pub fn set_font_favorite(&self, id: &str, favorite: bool) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE fonts SET is_favorite = ?1, updated_at = ?2 WHERE id = ?3",
            params![if favorite { 1 } else { 0 }, chrono::Utc::now().timestamp(), id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn set_font_tags(&self, id: &str, tags: &[String]) -> Result<(), String> {
        let clean: Vec<String> = tags
            .iter()
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
            .collect();
        let json = serde_json::to_string(&clean).map_err(|e| e.to_string())?;
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE fonts SET tags_json = ?1, updated_at = ?2 WHERE id = ?3",
            params![json, chrono::Utc::now().timestamp(), id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn set_fonts_license(
        &self,
        font_ids: &[String],
        license_tier: &str,
        license_note: Option<&str>,
        license_expires_at: Option<&str>,
        apply_to_family: bool,
    ) -> Result<usize, String> {
        let clean_tier = license_tier.trim();
        if !is_valid_license_tier(clean_tier) {
            return Err(format!("无效的商用授权等级: {}", clean_tier));
        }
        let clean_note = license_note.map(str::trim).filter(|s| !s.is_empty());
        let clean_exp = license_expires_at.map(str::trim).filter(|s| !s.is_empty());

        let mut target_ids: HashSet<String> = font_ids
            .iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        if target_ids.is_empty() {
            return Ok(0);
        }

        if apply_to_family {
            let all = self.get_all_fonts()?;
            let mut family_keys: HashSet<String> = HashSet::new();
            for f in &all {
                if target_ids.contains(&f.id) {
                    let key = font_family_match_key(f);
                    if !key.is_empty() {
                        family_keys.insert(key);
                    }
                }
            }
            for f in &all {
                let key = font_family_match_key(f);
                if family_keys.contains(&key) {
                    target_ids.insert(f.id.clone());
                }
            }
        }

        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let now = chrono::Utc::now().timestamp();
        let mut updated = 0usize;
        {
            let mut stmt = tx
                .prepare(
                    "UPDATE fonts
                     SET license_tier = ?1,
                         license_manual = 1,
                         license_source = 'manual',
                         license_note = ?2,
                         license_expires_at = ?3,
                         updated_at = ?4
                     WHERE id = ?5",
                )
                .map_err(|e| e.to_string())?;
            for id in &target_ids {
                updated += stmt
                    .execute(params![clean_tier, clean_note, clean_exp, now, id])
                    .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(updated)
    }

    pub fn batch_curate_fonts(&self, req: &crate::models::BatchCurateRequest) -> Result<usize, String> {
        if let Some(ref tier) = req.license_tier {
            if !is_valid_license_tier(tier.trim()) {
                return Err(format!("无效的商用授权等级: {}", tier));
            }
        }
        if let Some(ref src) = req.license_source {
            if !is_valid_license_source(src.trim()) {
                return Err(format!("无效的授权来源标识: {}", src));
            }
        }
        if let Some(ref st) = req.style_override {
            let clean = st.trim();
            if !clean.is_empty() && !is_valid_style_category(clean) {
                return Err(format!("无效的风格分类: {}", st));
            }
        }
        if let Some(ref sc) = req.script_override {
            let clean = sc.trim();
            if !clean.is_empty() && !is_valid_script_category(clean) {
                return Err(format!("无效的文字系统分类: {}", sc));
            }
        }

        let mut target_ids: HashSet<String> = req
            .font_ids
            .iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        if target_ids.is_empty() {
            return Ok(0);
        }

        let all = self.get_all_fonts()?;
        if req.apply_to_family {
            let mut family_keys: HashSet<String> = HashSet::new();
            for f in &all {
                if target_ids.contains(&f.id) {
                    let key = font_family_match_key(f);
                    if !key.is_empty() {
                        family_keys.insert(key);
                    }
                }
            }
            for f in &all {
                if family_keys.contains(&font_family_match_key(f)) {
                    target_ids.insert(f.id.clone());
                }
            }
        }

        let fonts_by_id: HashMap<String, FontRecord> =
            all.into_iter().map(|f| (f.id.clone(), f)).collect();
        let now = chrono::Utc::now().timestamp();
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut updated = 0usize;
        let mut history_changes: Vec<CurationChange> = Vec::new();

        for id in &target_ids {
            let Some(f) = fonts_by_id.get(id) else {
                continue;
            };

            let mut next_tier = f.license_tier.clone();
            let mut next_source = if is_valid_license_source(&f.license_source) {
                f.license_source.clone()
            } else if f.license_manual {
                "manual".to_string()
            } else {
                "auto".to_string()
            };
            let mut next_manual = f.license_manual;
            let mut next_note = f.license_note.clone();
            let mut next_exp = f.license_expires_at.clone();
            let mut next_style = f.style_override.clone();
            let mut next_brand = f.brand_override.clone();
            let mut next_script = f.script_override.clone();
            let mut next_tags = f.tags.clone();

            if req.reset_license_to_auto {
                next_tier = crate::scanner::detect_license_tier_with_file(
                    f.family_zh.as_deref(),
                    &f.family_en,
                    &f.full_name,
                    &f.postscript_name,
                    Some(&f.file_name),
                    f.copyright.as_deref(),
                    None,
                );
                next_source = "auto".to_string();
                next_manual = false;
                next_note = crate::system_fonts::lookup(f)
                    .map(|e| e.resolved_note_zh(crate::system_fonts::current_os()));
                next_exp = None;
            } else {
                if let Some(ref tier) = req.license_tier {
                    next_tier = tier.trim().to_string();
                }
                if let Some(ref src) = req.license_source {
                    next_source = src.trim().to_string();
                    next_manual = next_source == "manual";
                } else if req.license_tier.is_some() {
                    next_source = "manual".to_string();
                    next_manual = true;
                }
                if req.clear_license_note {
                    next_note = None;
                } else if let Some(ref note) = req.license_note {
                    let clean = note.trim();
                    next_note = if clean.is_empty() {
                        None
                    } else {
                        Some(clean.to_string())
                    };
                }
                if req.clear_license_expires_at {
                    next_exp = None;
                } else if let Some(ref exp) = req.license_expires_at {
                    let clean = exp.trim();
                    next_exp = if clean.is_empty() {
                        None
                    } else {
                        Some(clean.to_string())
                    };
                }
            }

            if req.clear_style_override {
                next_style = None;
            } else if let Some(ref st) = req.style_override {
                let clean = st.trim();
                next_style = if clean.is_empty() {
                    None
                } else {
                    Some(clean.to_string())
                };
            }

            if req.clear_brand_override {
                next_brand = None;
            } else if let Some(ref br) = req.brand_override {
                let clean = br.trim();
                next_brand = if clean.is_empty() {
                    None
                } else {
                    Some(clean.to_string())
                };
            }

            if req.clear_script_override {
                next_script = None;
            } else if let Some(ref sc) = req.script_override {
                let clean = sc.trim();
                next_script = if clean.is_empty() {
                    None
                } else {
                    Some(clean.to_string())
                };
            }

            if let Some(ref incoming_tags) = req.tags {
                let clean_incoming: Vec<String> = incoming_tags
                    .iter()
                    .map(|t| t.trim().to_string())
                    .filter(|t| !t.is_empty())
                    .collect();
                if req.merge_tags {
                    for t in clean_incoming {
                        if !next_tags.iter().any(|existing| existing == &t) {
                            next_tags.push(t);
                        }
                    }
                } else {
                    let mut deduped = Vec::new();
                    for t in clean_incoming {
                        if !deduped.iter().any(|existing| existing == &t) {
                            deduped.push(t);
                        }
                    }
                    next_tags = deduped;
                }
            }

            let before_snap = CurationSnapshot {
                license_tier: f.license_tier.clone(),
                license_manual: f.license_manual,
                license_source: f.license_source.clone(),
                license_note: f.license_note.clone(),
                license_expires_at: f.license_expires_at.clone(),
                style_override: f.style_override.clone(),
                brand_override: f.brand_override.clone(),
                script_override: f.script_override.clone(),
                tags: f.tags.clone(),
            };
            let after_snap = CurationSnapshot {
                license_tier: next_tier.clone(),
                license_manual: next_manual,
                license_source: next_source.clone(),
                license_note: next_note.clone(),
                license_expires_at: next_exp.clone(),
                style_override: next_style.clone(),
                brand_override: next_brand.clone(),
                script_override: next_script.clone(),
                tags: next_tags.clone(),
            };
            if before_snap != after_snap {
                history_changes.push(CurationChange {
                    font_id: id.clone(),
                    name: f.display_name.clone(),
                    before: before_snap,
                    after: after_snap,
                });
            }

            let tags_json = serde_json::to_string(&next_tags).unwrap_or_else(|_| "[]".to_string());
            updated += tx
                .execute(
                    "UPDATE fonts
                     SET license_tier = ?1,
                         license_manual = ?2,
                         license_source = ?3,
                         license_note = ?4,
                         license_expires_at = ?5,
                         style_override = ?6,
                         brand_override = ?7,
                         script_override = ?8,
                         tags_json = ?9,
                         updated_at = ?10
                     WHERE id = ?11",
                    params![
                        next_tier,
                        if next_manual { 1 } else { 0 },
                        next_source,
                        next_note,
                        next_exp,
                        next_style,
                        next_brand,
                        next_script,
                        tags_json,
                        now,
                        id,
                    ],
                )
                .map_err(|e| e.to_string())?;
        }

        if !history_changes.is_empty() {
            let changes_json =
                serde_json::to_string(&history_changes).map_err(|e| e.to_string())?;
            tx.execute(
                "INSERT INTO curation_history (created_at, actor, action, font_count, changes_json, undone)
                 VALUES (?1, ?2, ?3, ?4, ?5, 0)",
                params![
                    now,
                    current_actor(),
                    describe_curate_request(req),
                    history_changes.len() as i64,
                    changes_json
                ],
            )
            .map_err(|e| e.to_string())?;
            // Keep the log bounded
            let _ = tx.execute(
                "DELETE FROM curation_history WHERE id NOT IN (SELECT id FROM curation_history ORDER BY id DESC LIMIT 500)",
                [],
            );
        }

        tx.commit().map_err(|e| e.to_string())?;
        Ok(updated)
    }

    pub fn list_curation_history(&self, limit: usize) -> Result<Vec<CurationHistoryEntry>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, created_at, actor, action, font_count, changes_json, undone
                 FROM curation_history ORDER BY id DESC LIMIT ?1",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![limit as i64], |r| {
                let changes_json: String = r.get(5)?;
                let changes: Vec<CurationChange> =
                    serde_json::from_str(&changes_json).unwrap_or_default();
                let mut names: Vec<String> = Vec::new();
                for c in &changes {
                    if !names.contains(&c.name) {
                        names.push(c.name.clone());
                    }
                    if names.len() >= 6 {
                        break;
                    }
                }
                Ok(CurationHistoryEntry {
                    id: r.get(0)?,
                    created_at: r.get(1)?,
                    actor: r.get(2)?,
                    action: r.get(3)?,
                    font_count: r.get(4)?,
                    sample_names: names,
                    undone: r.get::<_, i64>(6)? != 0,
                })
            })
            .map_err(|e| e.to_string())?;
        Ok(rows.flatten().collect())
    }

    /// Restore the field values captured before the most recent not-yet-undone curation batch.
    pub fn undo_last_curation(&self) -> Result<Option<(String, usize)>, String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let row: Option<(i64, String, String)> = tx
            .query_row(
                "SELECT id, action, changes_json FROM curation_history WHERE undone = 0 ORDER BY id DESC LIMIT 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some((hid, action, changes_json)) = row else {
            return Ok(None);
        };
        let changes: Vec<CurationChange> =
            serde_json::from_str(&changes_json).map_err(|e| e.to_string())?;
        let now = chrono::Utc::now().timestamp();
        let mut restored = 0usize;
        for c in &changes {
            let b = &c.before;
            restored += tx
                .execute(
                    "UPDATE fonts
                     SET license_tier = ?1, license_manual = ?2, license_source = ?3,
                         license_note = ?4, license_expires_at = ?5, style_override = ?6,
                         brand_override = ?7, script_override = ?8, tags_json = ?9, updated_at = ?10
                     WHERE id = ?11",
                    params![
                        b.license_tier,
                        if b.license_manual { 1 } else { 0 },
                        b.license_source,
                        b.license_note,
                        b.license_expires_at,
                        b.style_override,
                        b.brand_override,
                        b.script_override,
                        serde_json::to_string(&b.tags).unwrap_or_else(|_| "[]".to_string()),
                        now,
                        c.font_id,
                    ],
                )
                .map_err(|e| e.to_string())?;
        }
        tx.execute(
            "UPDATE curation_history SET undone = 1, undone_at = ?2 WHERE id = ?1",
            params![hid, now],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(Some((action, restored)))
    }

    pub fn list_license_evidence(&self) -> Result<Vec<LicenseEvidence>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT family_key, license_url, license_kind, proof, scopes_json, updated_at
                 FROM license_evidence ORDER BY family_key",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let scopes_json: String = r.get(4)?;
                Ok(LicenseEvidence {
                    family_key: r.get(0)?,
                    license_url: r.get(1)?,
                    license_kind: r.get(2)?,
                    proof: r.get(3)?,
                    scopes: serde_json::from_str(&scopes_json).unwrap_or_default(),
                    updated_at: r.get(5)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    /// Saves (or, when everything is blank, deletes) one family's evidence.
    pub fn save_license_evidence(&self, ev: &LicenseEvidence) -> Result<(), String> {
        let key = ev.family_key.trim();
        if key.is_empty() {
            return Err("缺少字族标识".to_string());
        }
        let scopes = clean_license_scopes(&ev.scopes);
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let blank = ev.license_url.trim().is_empty()
            && ev.license_kind.trim().is_empty()
            && ev.proof.trim().is_empty()
            && scopes.is_empty();
        if blank {
            conn.execute(
                "DELETE FROM license_evidence WHERE family_key = ?1",
                params![key],
            )
            .map_err(|e| e.to_string())?;
            return Ok(());
        }
        let scopes_json = serde_json::to_string(&scopes).map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO license_evidence
                (family_key, license_url, license_kind, proof, scopes_json, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(family_key) DO UPDATE SET
                license_url = excluded.license_url,
                license_kind = excluded.license_kind,
                proof = excluded.proof,
                scopes_json = excluded.scopes_json,
                updated_at = excluded.updated_at",
            params![
                key,
                ev.license_url.trim(),
                ev.license_kind.trim(),
                ev.proof.trim(),
                scopes_json,
                chrono::Utc::now().timestamp().max(1)
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Seeds public evidence from an imported registry. Rows edited on this machine
    /// (updated_at > 0) are never overwritten; `proof` is never set.
    pub fn seed_license_evidence(&self, entries: &[LicenseEvidence]) -> Result<usize, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut n = 0usize;
        for ev in entries {
            let key = ev.family_key.trim();
            if key.is_empty() {
                continue;
            }
            let scopes = clean_license_scopes(&ev.scopes);
            let scopes_json = serde_json::to_string(&scopes).map_err(|e| e.to_string())?;
            n += conn
                .execute(
                    "INSERT INTO license_evidence
                        (family_key, license_url, license_kind, proof, scopes_json, updated_at)
                     VALUES (?1, ?2, ?3, '', ?4, 0)
                     ON CONFLICT(family_key) DO UPDATE SET
                        license_url = excluded.license_url,
                        license_kind = excluded.license_kind,
                        scopes_json = excluded.scopes_json
                     WHERE license_evidence.updated_at = 0",
                    params![key, ev.license_url.trim(), ev.license_kind.trim(), scopes_json],
                )
                .map_err(|e| e.to_string())?;
        }
        Ok(n)
    }

    pub fn set_meta(&self, key: &str, value: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO app_meta (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_meta_i64(&self, key: &str) -> Option<i64> {
        let conn = self.conn.lock().ok()?;
        conn.query_row("SELECT value FROM app_meta WHERE key = ?1", params![key], |r| {
            r.get::<_, String>(0)
        })
        .optional()
        .ok()
        .flatten()
        .and_then(|s| s.trim().parse::<i64>().ok())
    }

    pub fn mark_registry_published(&self) -> Result<(), String> {
        self.set_meta(
            "registry_published_at",
            &chrono::Utc::now().timestamp().to_string(),
        )
    }

    /// Curation batches that make the local data differ from the last published registry:
    /// batches applied since the publish and still in effect, plus published batches that
    /// were undone afterwards. A change that is made and undone before publishing nets out.
    pub fn count_unpublished_curations(&self) -> Result<usize, String> {
        let since = self.get_meta_i64("registry_published_at").unwrap_or(0);
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let n: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM curation_history
                 WHERE (created_at > ?1 AND COALESCE(undone, 0) = 0)
                    OR (created_at <= ?1 AND COALESCE(undone_at, 0) > ?1)",
                params![since],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        Ok(n.max(0) as usize)
    }

    /// Apply matched entries from cloud `license-registry.json` to local non-public fonts.
    /// Never overwrites fonts that the user manually locked (`license_source == 'manual'` or `license_manual == 1`).
    #[allow(clippy::type_complexity)]
    pub fn apply_registry_matches(
        &self,
        matches: &[(
            String,
            String,
            Option<String>,
            Option<String>,
            Option<String>,
            Option<String>,
            Vec<String>,
        )],
    ) -> Result<usize, String> {
        if matches.is_empty() {
            return Ok(0);
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let now = chrono::Utc::now().timestamp();
        let mut updated = 0usize;

        {
            let mut sel = tx
                .prepare(
                    "SELECT source_type, license_tier, COALESCE(license_manual, 0),
                            COALESCE(license_source, 'auto'), license_note,
                            style_override, brand_override, script_override, tags_json
                     FROM fonts WHERE id = ?1",
                )
                .map_err(|e| e.to_string())?;
            let mut upd = tx
                .prepare(
                    "UPDATE fonts
                     SET license_tier = ?1,
                         license_manual = 0,
                         license_source = 'registry',
                         license_note = ?2,
                         style_override = ?3,
                         brand_override = ?4,
                         script_override = ?5,
                         tags_json = ?6,
                         updated_at = ?7
                     WHERE id = ?8",
                )
                .map_err(|e| e.to_string())?;

            for (font_id, tier, note, style, brand, script, tags) in matches {
                let clean_tier = tier.trim();
                if !is_valid_license_tier(clean_tier) {
                    continue;
                }
                let row: Option<(
                    String,
                    String,
                    i64,
                    String,
                    Option<String>,
                    Option<String>,
                    Option<String>,
                    Option<String>,
                    String,
                )> = sel
                    .query_row(params![font_id], |r| {
                        Ok((
                            r.get(0)?,
                            r.get(1)?,
                            r.get(2)?,
                            r.get(3)?,
                            r.get(4)?,
                            r.get(5)?,
                            r.get(6)?,
                            r.get(7)?,
                            r.get::<_, String>(8).unwrap_or_else(|_| "[]".to_string()),
                        ))
                    })
                    .optional()
                    .map_err(|e| e.to_string())?;

                let Some((
                    source_type,
                    cur_tier,
                    cur_manual,
                    cur_source,
                    cur_note,
                    cur_style,
                    cur_brand,
                    cur_script,
                    cur_tags_json,
                )) = row
                else {
                    continue;
                };

                if source_type == "public" || cur_manual != 0 || cur_source == "manual" {
                    continue;
                }

                let next_note = note
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|s| s.to_string())
                    .or(cur_note.clone());
                let next_style = style
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && is_valid_style_category(s))
                    .map(|s| s.to_string())
                    .or(cur_style.clone());
                let next_brand = brand
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|s| s.to_string())
                    .or(cur_brand.clone());
                let next_script = script
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && is_valid_script_category(s))
                    .map(|s| s.to_string())
                    .or(cur_script.clone());

                let mut merged_tags: Vec<String> =
                    serde_json::from_str(&cur_tags_json).unwrap_or_default();
                let mut tags_changed = false;
                for t in tags {
                    let clean = t.trim();
                    if !clean.is_empty() && !merged_tags.iter().any(|x| x == clean) {
                        merged_tags.push(clean.to_string());
                        tags_changed = true;
                    }
                }

                let changed = cur_tier != clean_tier
                    || cur_source != "registry"
                    || cur_note != next_note
                    || cur_style != next_style
                    || cur_brand != next_brand
                    || cur_script != next_script
                    || tags_changed;
                if !changed {
                    continue;
                }

                let tags_json =
                    serde_json::to_string(&merged_tags).unwrap_or_else(|_| "[]".to_string());
                updated += upd
                    .execute(params![
                        clean_tier,
                        next_note,
                        next_style,
                        next_brand,
                        next_script,
                        tags_json,
                        now,
                        font_id,
                    ])
                    .map_err(|e| e.to_string())?;
            }
        }

        tx.commit().map_err(|e| e.to_string())?;
        Ok(updated)
    }

    pub fn sync_licenses_from_cloud(
        &self,
        updates: &[(String, String, bool, Option<String>, Option<String>, i64)],
    ) -> Result<usize, String> {
        if updates.is_empty() {
            return Ok(0);
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut updated = 0usize;
        {
            let mut sel = tx
                .prepare(
                    "SELECT id, license_tier, license_manual, license_note, license_expires_at, updated_at
                     FROM fonts
                     WHERE file_sha256 = ?1 AND source_type != 'public'",
                )
                .map_err(|e| e.to_string())?;
            let mut upd = tx
                .prepare(
                    "UPDATE fonts
                     SET license_tier = ?1,
                         license_manual = ?2,
                         license_source = ?3,
                         license_note = ?4,
                         license_expires_at = ?5,
                         updated_at = ?6
                     WHERE id = ?7",
                )
                .map_err(|e| e.to_string())?;

            for (sha256, tier, cloud_manual, note, expires_at, cloud_updated_at) in updates {
                let clean_sha = sha256.trim();
                let clean_tier = tier.trim();
                if clean_sha.is_empty() || !is_valid_license_tier(clean_tier) {
                    continue;
                }
                let clean_note = note.as_deref().map(str::trim).filter(|s| !s.is_empty());
                let clean_exp = expires_at.as_deref().map(str::trim).filter(|s| !s.is_empty());

                let rows: Vec<(String, String, i64, Option<String>, Option<String>, i64)> = sel
                    .query_map(params![clean_sha], |r| {
                        Ok((
                            r.get(0)?,
                            r.get(1)?,
                            r.get(2)?,
                            r.get(3)?,
                            r.get(4)?,
                            r.get(5)?,
                        ))
                    })
                    .map_err(|e| e.to_string())?
                    .flatten()
                    .collect();

                for (id, local_tier, local_manual_i, local_note, local_exp, local_updated_at) in
                    rows
                {
                    let local_manual = local_manual_i != 0;
                    if !should_cloud_license_override_local(
                        local_manual,
                        local_updated_at,
                        *cloud_manual,
                        *cloud_updated_at,
                    ) {
                        continue;
                    }
                    let norm_local_note =
                        local_note.as_deref().map(str::trim).filter(|s| !s.is_empty());
                    let norm_local_exp =
                        local_exp.as_deref().map(str::trim).filter(|s| !s.is_empty());
                    let fields_differ = local_tier != clean_tier
                        || local_manual != *cloud_manual
                        || norm_local_note != clean_note
                        || norm_local_exp != clean_exp;
                    if !fields_differ {
                        continue;
                    }
                    let cloud_source = if *cloud_manual { "manual" } else { "auto" };
                    updated += upd
                        .execute(params![
                            clean_tier,
                            if *cloud_manual { 1i64 } else { 0i64 },
                            cloud_source,
                            clean_note,
                            clean_exp,
                            *cloud_updated_at,
                            id
                        ])
                        .map_err(|e| e.to_string())?;
                }
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(updated)
    }

    pub fn get_cloud_cache_stats(&self) -> Result<CloudCacheStats, String> {
        let cache_dir = self.data_dir.join("cloud-cache");
        let preview_dir = self.data_dir.join("cloud-preview-cache");
        let mut file_count = 0usize;
        let mut total_bytes = 0u64;
        for dir in [&cache_dir, &preview_dir] {
            if dir.is_dir() {
                if let Ok(entries) = std::fs::read_dir(dir) {
                    for entry in entries.flatten() {
                        let p = entry.path();
                        if p.is_file() {
                            file_count += 1;
                            if let Ok(meta) = entry.metadata() {
                                total_bytes = total_bytes.saturating_add(meta.len());
                            }
                        }
                    }
                }
            }
        }
        Ok(CloudCacheStats {
            file_count,
            total_bytes,
            cache_dir: cache_dir.to_string_lossy().to_string(),
        })
    }

    pub fn clear_cloud_cache(&self) -> Result<CloudCacheStats, String> {
        let cache_dir = self.data_dir.join("cloud-cache");
        let preview_dir = self.data_dir.join("cloud-preview-cache");
        // Never remove a cloud-cached font file that is currently installed (e.g. via shortcut).
        let protected_paths: HashSet<String> = {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            let mut set = HashSet::new();
            if let Ok(mut stmt) =
                conn.prepare("SELECT file_path FROM fonts WHERE is_installed != 0")
            {
                if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                    for p in rows.flatten() {
                        set.insert(normalize_dir_path_key(&p));
                    }
                }
            }
            set
        };
        for dir in [&cache_dir, &preview_dir] {
            if dir.is_dir() {
                if let Ok(entries) = std::fs::read_dir(dir) {
                    for entry in entries.flatten() {
                        let p = entry.path();
                        if p.is_file() {
                            let norm = normalize_dir_path_key(&p.to_string_lossy());
                            if protected_paths.contains(&norm) {
                                continue;
                            }
                            let _ = std::fs::remove_file(&p);
                        }
                    }
                }
            }
        }
        let cache_prefix = cache_dir.to_string_lossy().to_lowercase();
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        {
            let mut stmt = tx
                .prepare("SELECT id, file_path, source_type, is_installed, cloud_key FROM fonts")
                .map_err(|e| e.to_string())?;
            let rows: Vec<(String, String, String, i32, Option<String>)> = stmt
                .query_map([], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
                })
                .map_err(|e| e.to_string())?
                .flatten()
                .collect();
            drop(stmt);

            let now = chrono::Utc::now().timestamp();
            for (id, file_path, source_type, is_installed, cloud_key) in rows {
                if is_installed != 0 {
                    continue;
                }
                if file_path.to_lowercase().starts_with(&cache_prefix)
                    && !Path::new(&file_path).is_file()
                {
                    if source_type == "public" {
                        let _ = tx.execute(
                            "DELETE FROM font_collections WHERE font_id = ?1",
                            params![id],
                        );
                        let _ = tx.execute("DELETE FROM fonts WHERE id = ?1", params![id]);
                    } else if source_type == "cloud" {
                        let placeholder = cloud_key
                            .as_deref()
                            .map(|k| format!("cloud://{}", k))
                            .unwrap_or_else(|| "cloud://cached".to_string());
                        let _ = tx.execute(
                            "UPDATE fonts SET file_path = ?1, is_activated = 0, updated_at = ?2 WHERE id = ?3",
                            params![placeholder, now, id],
                        );
                    }
                }
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        drop(conn);
        self.get_cloud_cache_stats()
    }

    pub fn set_font_preview_key(&self, id: &str, preview_key: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = chrono::Utc::now().timestamp();
        conn.execute(
            "UPDATE fonts SET preview_key = ?1, updated_at = ?2 WHERE id = ?3",
            params![preview_key, now, id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn mark_font_cloud_synced(
        &self,
        id: &str,
        cloud_key: &str,
        local_path_update: Option<&str>,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        if let Some(lp) = local_path_update {
            conn.execute(
                "UPDATE fonts SET cloud_synced = 1, cloud_key = ?1, file_path = ?2, updated_at = ?3 WHERE id = ?4",
                params![cloud_key, lp, chrono::Utc::now().timestamp(), id],
            )
            .map_err(|e| e.to_string())?;
        } else {
            conn.execute(
                "UPDATE fonts SET cloud_synced = 1, cloud_key = ?1, updated_at = ?2 WHERE id = ?3",
                params![cloud_key, chrono::Utc::now().timestamp(), id],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn exclude_shas_from_cloud(&self, shas: &[String]) -> Result<usize, String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let now = chrono::Utc::now().timestamp();
        let mut n = 0usize;
        {
            let mut stmt = tx
                .prepare("INSERT OR REPLACE INTO cloud_exclusions (sha256, created_at) VALUES (?1, ?2)")
                .map_err(|e| e.to_string())?;
            for sha in shas {
                let s = sha.trim();
                if s.is_empty() {
                    continue;
                }
                n += stmt.execute(params![s, now]).map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(n)
    }

    pub fn replace_cloud_exclusions(&self, shas: &[String]) -> Result<usize, String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let now = chrono::Utc::now().timestamp();
        let mut n = 0usize;
        tx.execute("DELETE FROM cloud_exclusions", [])
            .map_err(|e| e.to_string())?;
        {
            let mut stmt = tx
                .prepare("INSERT OR REPLACE INTO cloud_exclusions (sha256, created_at) VALUES (?1, ?2)")
                .map_err(|e| e.to_string())?;
            for sha in shas {
                let s = sha.trim().to_ascii_lowercase();
                if s.is_empty() {
                    continue;
                }
                n += stmt.execute(params![s, now]).map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(n)
    }

    pub fn include_shas_in_cloud(&self, shas: &[String]) -> Result<usize, String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut n = 0usize;
        {
            let mut stmt = tx
                .prepare("DELETE FROM cloud_exclusions WHERE sha256 = ?1")
                .map_err(|e| e.to_string())?;
            for sha in shas {
                n += stmt.execute(params![sha.trim()]).map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(n)
    }

    pub fn list_cloud_excluded_shas(&self) -> Result<Vec<String>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT sha256 FROM cloud_exclusions")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        Ok(rows.flatten().collect())
    }

    /// Clear cloud flags on local fonts; remove pure cloud placeholder rows entirely.
    pub fn mark_fonts_cloud_unsynced(&self, ids: &[String]) -> Result<usize, String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let now = chrono::Utc::now().timestamp();
        let mut n = 0usize;
        {
            let mut sel = tx
                .prepare("SELECT source_type, file_path FROM fonts WHERE id = ?1")
                .map_err(|e| e.to_string())?;
            let mut upd = tx
                .prepare(
                    "UPDATE fonts SET cloud_synced = 0, cloud_key = NULL, preview_key = NULL, updated_at = ?1 WHERE id = ?2",
                )
                .map_err(|e| e.to_string())?;
            let mut del_col = tx
                .prepare("DELETE FROM font_collections WHERE font_id = ?1")
                .map_err(|e| e.to_string())?;
            let mut del_font = tx
                .prepare("DELETE FROM fonts WHERE id = ?1")
                .map_err(|e| e.to_string())?;
            for id in ids {
                let row: Option<(String, String)> = sel
                    .query_row(params![id], |r| Ok((r.get(0)?, r.get(1)?)))
                    .optional()
                    .map_err(|e| e.to_string())?;
                let Some((source_type, file_path)) = row else {
                    continue;
                };
                if source_type == "public" {
                    continue;
                }
                if source_type == "cloud" || file_path.starts_with("cloud://") {
                    del_col.execute(params![id]).map_err(|e| e.to_string())?;
                    n += del_font.execute(params![id]).map_err(|e| e.to_string())?;
                } else {
                    n += upd.execute(params![now, id]).map_err(|e| e.to_string())?;
                }
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(n)
    }

    pub fn mark_font_public_downloaded(&self, id: &str, local_path: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE fonts SET file_path = ?1, updated_at = ?2 WHERE id = ?3",
            params![local_path, chrono::Utc::now().timestamp(), id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn prune_stale_public_fonts(&self, keep_ids: &HashSet<String>) -> Result<usize, String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let stale_ids: Vec<String> = {
            let mut stmt = tx
                .prepare(
                    "SELECT id FROM fonts
                     WHERE source_type = 'public' AND is_installed = 0 AND is_activated = 0",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            rows.flatten()
                .filter(|id| !keep_ids.contains(id))
                .collect()
        };
        let mut deleted = 0usize;
        if !stale_ids.is_empty() {
            let mut del_col = tx
                .prepare("DELETE FROM font_collections WHERE font_id = ?1")
                .map_err(|e| e.to_string())?;
            let mut del_font = tx
                .prepare("DELETE FROM fonts WHERE id = ?1")
                .map_err(|e| e.to_string())?;
            for id in &stale_ids {
                let _ = del_col.execute(params![id]);
                deleted += del_font.execute(params![id]).map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(deleted)
    }

    pub fn record_font_used(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE fonts SET use_count = use_count + 1, last_used_at = ?1 WHERE id = ?2",
            params![chrono::Utc::now().timestamp(), id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_font_entry(&self, id: &str, delete_disk_file: bool) -> Result<(), String> {
        self.delete_font_entry_with_trash(id, delete_disk_file, true)
    }

    pub fn delete_font_entry_with_trash(
        &self,
        id: &str,
        delete_disk_file: bool,
        move_to_trash: bool,
    ) -> Result<(), String> {
        let target = self
            .get_font_by_id(id)?
            .ok_or_else(|| "未找到该字体记录".to_string())?;
        if delete_disk_file {
            if target.source_type == "system" || target.is_installed {
                return Err("系统已安装字体受保护，不可从此处删除磁盘文件".to_string());
            }
            let p = Path::new(&target.file_path);
            if p.is_file() {
                if move_to_trash {
                    move_file_to_trash(p)?;
                } else {
                    std::fs::remove_file(p).map_err(|e| format!("删除字体文件失败: {}", e))?;
                }
            }
        }
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM font_collections WHERE font_id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM fonts WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn rename_font_file(
        &self,
        id: &str,
        new_name: &str,
        activator: Option<&crate::activator::SessionActivator>,
    ) -> Result<FontRecord, String> {
        let target = self
            .get_font_by_id(id)?
            .ok_or_else(|| "未找到该字体记录".to_string())?;
        if target.source_type != "folder"
            || target.is_installed
            || target.file_path.starts_with("cloud://")
            || target.file_path.starts_with("blob:")
        {
            return Err("仅支持重命名本地自定义文件夹中的未安装字体文件".to_string());
        }

        let old_path = Path::new(&target.file_path);
        if !old_path.is_file() {
            return Err(format!("本地字体文件不存在: {}", target.file_path));
        }
        let parent = old_path
            .parent()
            .ok_or_else(|| "无法解析字体所在目录".to_string())?;

        let ext = old_path
            .extension()
            .and_then(|s| s.to_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(target.file_ext.as_str())
            .trim();
        let clean_stem = sanitize_font_file_stem(new_name, ext)?;
        let new_file_name = if ext.is_empty() {
            clean_stem
        } else {
            format!("{}.{}", clean_stem, ext)
        };
        let new_path = parent.join(&new_file_name);
        let new_path_str = new_path.to_string_lossy().to_string();

        if target.file_path == new_path_str {
            return Ok(target);
        }

        let is_case_only = target.file_path.eq_ignore_ascii_case(&new_path_str);
        if !is_case_only && new_path.exists() {
            return Err(format!("目标文件夹中已存在同名文件: {}", new_file_name));
        }

        let was_activated = target.is_activated;
        if was_activated {
            if let Some(act) = activator {
                let _ = act.deactivate(&target.file_path);
            }
        }

        if let Err(err) = std::fs::rename(old_path, &new_path) {
            if was_activated {
                if let Some(act) = activator {
                    let _ = act.activate(&target.file_path);
                }
            }
            return Err(format!("重命名字体文件失败（请检查是否被设计软件占用）: {}", err));
        }

        let next_activated = if was_activated {
            if let Some(act) = activator {
                let path_str = new_path.to_string_lossy().to_string();
                act.activate(&path_str).is_ok()
            } else {
                true
            }
        } else {
            false
        };

        {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            conn.execute(
                "UPDATE fonts
                 SET file_path = ?1, file_name = ?2, is_activated = ?3, internal_info_json = NULL, updated_at = ?4
                 WHERE id = ?5",
                params![
                    new_path_str,
                    new_file_name,
                    if next_activated { 1 } else { 0 },
                    chrono::Utc::now().timestamp(),
                    id
                ],
            )
            .map_err(|e| e.to_string())?;
        }

        self.get_font_by_id(id)?
            .ok_or_else(|| "重命名后读取字体信息失败".to_string())
    }

    pub fn audit_library(&self) -> Result<LibraryAuditReport, String> {
        let all = self.get_all_fonts()?;
        let total_fonts = all.len();

        let mut by_sha: HashMap<String, Vec<FontRecord>> = HashMap::new();
        let mut by_ps: HashMap<String, Vec<FontRecord>> = HashMap::new();
        let mut missing_files = Vec::new();

        for f in all {
            if !f.file_path.starts_with("cloud://") && !Path::new(&f.file_path).is_file() {
                missing_files.push(f.clone());
            }
            if !f.file_sha256.trim().is_empty() && !f.file_path.starts_with("cloud://") {
                by_sha.entry(f.file_sha256.clone()).or_default().push(f.clone());
            }
            let ps_key = f.postscript_name.trim().to_ascii_lowercase();
            if !ps_key.is_empty() && !f.file_path.starts_with("cloud://") {
                by_ps.entry(ps_key).or_default().push(f);
            }
        }

        let mut exact_duplicates = Vec::new();
        let mut reclaimable_bytes = 0i64;
        for (sha, mut group) in by_sha {
            if group.len() > 1 {
                group.sort_by(|a, b| b.is_installed.cmp(&a.is_installed).then_with(|| a.file_path.cmp(&b.file_path)));
                let extra_bytes: i64 = group
                    .iter()
                    .skip(1)
                    .filter(|f| !f.is_installed && f.source_type != "system")
                    .map(|f| f.file_size)
                    .sum();
                reclaimable_bytes += extra_bytes;
                let total_bytes: i64 = group.iter().map(|f| f.file_size).sum();
                let label = group
                    .first()
                    .map(|f| format!("{} ({})", f.display_name, group.len()))
                    .unwrap_or_else(|| sha.clone());
                exact_duplicates.push(AuditGroup {
                    key: sha,
                    label,
                    total_bytes,
                    fonts: group,
                });
            }
        }
        exact_duplicates.sort_by(|a, b| b.total_bytes.cmp(&a.total_bytes));

        let mut name_conflicts = Vec::new();
        for (ps, mut group) in by_ps {
            let distinct_shas: std::collections::HashSet<&str> =
                group.iter().map(|f| f.file_sha256.as_str()).collect();
            if distinct_shas.len() > 1 {
                group.sort_by(|a, b| b.is_installed.cmp(&a.is_installed).then_with(|| a.file_path.cmp(&b.file_path)));
                let total_bytes: i64 = group.iter().map(|f| f.file_size).sum();
                let label = group
                    .first()
                    .map(|f| f.postscript_name.clone())
                    .unwrap_or_else(|| ps.clone());
                name_conflicts.push(AuditGroup {
                    key: ps,
                    label,
                    total_bytes,
                    fonts: group,
                });
            }
        }
        name_conflicts.sort_by(|a, b| a.label.cmp(&b.label));

        Ok(LibraryAuditReport {
            total_fonts,
            exact_duplicates,
            name_conflicts,
            missing_files,
            reclaimable_bytes,
        })
    }

    pub fn save_font_internal_info(
        &self,
        id: &str,
        info: &FontInternalInfo,
        aliases: &[String],
    ) -> Result<(), String> {
        let info_json = serde_json::to_string(info).map_err(|e| e.to_string())?;
        let aliases_json = serde_json::to_string(aliases).map_err(|e| e.to_string())?;
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE fonts SET
                internal_info_json = ?1,
                name_aliases_json = CASE WHEN length(?2) > 2 THEN ?2 ELSE name_aliases_json END
             WHERE id = ?3",
            params![info_json, aliases_json, id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_font_internal_info_cached(&self, id: &str) -> Result<Option<FontInternalInfo>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let raw: Option<Option<String>> = conn
            .query_row(
                "SELECT internal_info_json FROM fonts WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some(Some(json)) = raw else {
            return Ok(None);
        };
        let parsed: FontInternalInfo =
            serde_json::from_str(&json).map_err(|e| format!("解析缓存字体内部信息失败: {}", e))?;
        Ok(Some(parsed))
    }

    pub fn mark_font_installed(&self, id: &str, installed_path: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE fonts SET is_installed = 1, is_activated = 1, file_path = ?1, updated_at = ?2 WHERE id = ?3",
            params![installed_path, chrono::Utc::now().timestamp(), id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_font_by_id(&self, id: &str) -> Result<Option<FontRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let col_map = Self::load_font_collections_map(&conn)?;
        let font = conn
            .query_row(
                "SELECT id, file_path, file_name, file_ext, file_size, file_sha256,
                        source_type, folder_id, display_name, family_zh, family_en,
                        subfamily, postscript_name, full_name, weight_class, is_italic,
                        version, copyright, pinyin_full, pinyin_initials,
                        is_installed, is_activated, is_favorite, tags_json,
                        cloud_synced, cloud_key, updated_at, name_aliases_json,
                        is_variable, variable_axes_json, license_tier, use_count, last_used_at,
                        COALESCE(license_manual, 0), license_note, license_expires_at, preview_key,
                        COALESCE(license_source, 'auto'), style_override, brand_override, script_override,
                        COALESCE(width_ratio, 0.0), COALESCE(detected_scripts_json, '[]')
                 FROM fonts WHERE id = ?1",
                params![id],
                |r| Self::row_to_font(r, &col_map),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        Ok(font)
    }

    pub fn get_all_fonts(&self) -> Result<Vec<FontRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let col_map = Self::load_font_collections_map(&conn)?;
        let mut stmt = conn
            .prepare(
                "SELECT id, file_path, file_name, file_ext, file_size, file_sha256,
                        source_type, folder_id, display_name, family_zh, family_en,
                        subfamily, postscript_name, full_name, weight_class, is_italic,
                        version, copyright, pinyin_full, pinyin_initials,
                        is_installed, is_activated, is_favorite, tags_json,
                        cloud_synced, cloud_key, updated_at, name_aliases_json,
                        is_variable, variable_axes_json, license_tier, use_count, last_used_at,
                        COALESCE(license_manual, 0), license_note, license_expires_at, preview_key,
                        COALESCE(license_source, 'auto'), style_override, brand_override, script_override,
                        COALESCE(width_ratio, 0.0), COALESCE(detected_scripts_json, '[]')
                 FROM fonts",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| Self::row_to_font(r, &col_map))
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn query_fonts(&self, query: &FontQuery) -> Result<Vec<FontRecord>, String> {
        let mut all = self.get_all_fonts()?;

        if let Some(src) = query.source.as_deref() {
            match src {
                "system" => all.retain(|f| f.source_type == "system" || f.is_installed),
                "folder" => all.retain(|f| f.source_type == "folder"),
                "cloud" => {
                    all.retain(|f| f.cloud_synced || f.source_type == "cloud" || f.source_type == "public")
                }
                "activated" => all.retain(|f| f.is_activated),
                "favorite" => all.retain(|f| f.is_favorite),
                "recent" => all.retain(|f| f.use_count > 0 || f.last_used_at.is_some()),
                "free_commercial" => all.retain(|f| {
                    f.license_tier == "open_source" || f.license_tier == "free_commercial"
                }),
                "safe_commercial" => all.retain(|f| {
                    matches!(
                        f.license_tier.as_str(),
                        "open_source" | "free_commercial" | "purchased" | "system"
                    )
                }),
                "purchased" => all.retain(|f| f.license_tier == "purchased"),
                "restricted" => all.retain(|f| f.license_tier == "restricted"),
                "commercial_check" => all.retain(|f| f.license_tier == "commercial_check"),
                _ => {}
            }
        }
        if let Some(fid) = query.folder_id.as_deref() {
            if !fid.is_empty() {
                all.retain(|f| f.folder_id.as_deref() == Some(fid));
            }
        }
        if let Some(prefix) = query.folder_path_prefix.as_deref() {
            let clean = prefix.trim();
            if !clean.is_empty() {
                all.retain(|f| path_is_under_dir(&f.file_path, clean));
            }
        }
        if let Some(cid) = query.collection_id.as_deref() {
            if !cid.is_empty() {
                all.retain(|f| f.collection_ids.iter().any(|c| c == cid));
            }
        }
        if query.activated_only == Some(true) {
            all.retain(|f| f.is_activated);
        }
        if query.favorite_only == Some(true) {
            all.retain(|f| f.is_favorite);
        }

        let q_raw = query.q.as_deref().unwrap_or("").trim().to_lowercase();
        let mut scored: Vec<(i32, FontRecord)> = if q_raw.is_empty() {
            all.into_iter().map(|f| (0, f)).collect()
        } else {
            let tokens: Vec<&str> = q_raw.split_whitespace().collect();
            all.into_iter()
                .filter_map(|f| {
                    let score = score_font_match(&f, &tokens);
                    if score > 0 {
                        Some((score, f))
                    } else {
                        None
                    }
                })
                .collect()
        };

        let sort_mode = query.sort.as_deref().unwrap_or("name");
        scored.sort_by(|(sa, a), (sb, b)| {
            if !q_raw.is_empty() && sa != sb {
                return sb.cmp(sa);
            }
            match sort_mode {
                "recent" => b
                    .last_used_at
                    .unwrap_or(0)
                    .cmp(&a.last_used_at.unwrap_or(0))
                    .then_with(|| b.updated_at.cmp(&a.updated_at)),
                "popular" => b
                    .use_count
                    .cmp(&a.use_count)
                    .then_with(|| b.last_used_at.unwrap_or(0).cmp(&a.last_used_at.unwrap_or(0)))
                    .then_with(|| a.display_name.to_lowercase().cmp(&b.display_name.to_lowercase())),
                "size" => b.file_size.cmp(&a.file_size),
                "weight" => a
                    .weight_class
                    .cmp(&b.weight_class)
                    .then_with(|| a.display_name.to_lowercase().cmp(&b.display_name.to_lowercase())),
                "width_narrow" => {
                    let wa = if a.width_ratio > 0.0 { a.width_ratio } else { f32::INFINITY };
                    let wb = if b.width_ratio > 0.0 { b.width_ratio } else { f32::INFINITY };
                    wa.total_cmp(&wb)
                        .then_with(|| a.display_name.to_lowercase().cmp(&b.display_name.to_lowercase()))
                }
                "width_wide" => {
                    let wa = if a.width_ratio > 0.0 { a.width_ratio } else { -1.0 };
                    let wb = if b.width_ratio > 0.0 { b.width_ratio } else { -1.0 };
                    wb.total_cmp(&wa)
                        .then_with(|| a.display_name.to_lowercase().cmp(&b.display_name.to_lowercase()))
                }
                _ => a
                    .display_name
                    .to_lowercase()
                    .cmp(&b.display_name.to_lowercase()),
            }
        });

        let offset = query.offset.unwrap_or(0);
        let limit = query.limit.unwrap_or(5000);
        Ok(scored
            .into_iter()
            .skip(offset)
            .take(limit)
            .map(|(_, f)| f)
            .collect())
    }

    pub fn get_stats(&self) -> Result<FontStats, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let total: i64 = conn
            .query_row("SELECT COUNT(*) FROM fonts", [], |r| r.get(0))
            .unwrap_or(0);
        let system_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM fonts WHERE source_type = 'system' OR is_installed = 1",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let folder_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM fonts WHERE source_type = 'folder'",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let cloud_only_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM fonts WHERE source_type IN ('cloud', 'public')",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let activated_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM fonts WHERE is_activated = 1",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let favorite_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM fonts WHERE is_favorite = 1",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let synced_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM fonts WHERE cloud_synced = 1 OR source_type IN ('cloud', 'public')",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let recent_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM fonts WHERE use_count > 0 OR last_used_at IS NOT NULL",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let free_commercial_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM fonts WHERE license_tier IN ('open_source', 'free_commercial')",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);

        Ok(FontStats {
            total,
            system_count,
            folder_count,
            cloud_only_count,
            activated_count,
            favorite_count,
            synced_count,
            recent_count,
            free_commercial_count,
            public_restricted_count: conn
                .query_row(
                    "SELECT value FROM app_meta WHERE key = 'public_restricted_count'",
                    [],
                    |r| r.get::<_, String>(0),
                )
                .ok()
                .and_then(|v| v.trim().parse::<i64>().ok())
                .unwrap_or(0),
        })
    }

    pub fn list_collections(&self) -> Result<Vec<FontCollection>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT c.id, c.name, c.color, c.created_at,
                        (SELECT COUNT(*) FROM font_collections fc WHERE fc.collection_id = c.id) AS cnt,
                        COALESCE(c.pinned, 0), COALESCE(c.sort_order, 0)
                 FROM collections c
                 ORDER BY COALESCE(c.pinned, 0) DESC, COALESCE(c.sort_order, 0) ASC, c.created_at ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(FontCollection {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    color: r.get(2)?,
                    created_at: r.get(3)?,
                    font_count: r.get(4)?,
                    pinned: r.get::<_, i64>(5).unwrap_or(0) != 0,
                    sort_order: r.get::<_, i64>(6).unwrap_or(0),
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn create_collection(&self, name: &str, color: Option<&str>) -> Result<FontCollection, String> {
        let clean = name.trim();
        if clean.is_empty() {
            return Err("字体集名称不能为空".to_string());
        }
        let clean_color = color
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string());
        let id = uuid::Uuid::new_v4().to_string();
        let now = chrono::Utc::now().timestamp();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let next_order: i64 = conn
            .query_row(
                "SELECT COALESCE(MAX(sort_order), 0) + 1 FROM collections",
                [],
                |r| r.get(0),
            )
            .unwrap_or(1);
        conn.execute(
            "INSERT INTO collections (id, name, color, created_at, pinned, sort_order) VALUES (?1, ?2, ?3, ?4, 0, ?5)",
            params![id, clean, clean_color, now, next_order],
        )
        .map_err(|e| format!("创建字体集失败: {}", e))?;
        Ok(FontCollection {
            id,
            name: clean.to_string(),
            color: clean_color,
            font_count: 0,
            created_at: now,
            pinned: false,
            sort_order: next_order,
        })
    }

    pub fn update_collection(
        &self,
        collection_id: &str,
        name: &str,
        color: Option<&str>,
    ) -> Result<FontCollection, String> {
        let clean = name.trim();
        if clean.is_empty() {
            return Err("字体集名称不能为空".to_string());
        }
        let clean_color = color
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string());
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let changed = conn
            .execute(
                "UPDATE collections SET name = ?1, color = ?2 WHERE id = ?3",
                params![clean, clean_color, collection_id],
            )
            .map_err(|e| format!("更新字体集失败: {}", e))?;
        if changed == 0 {
            return Err("字体集不存在".to_string());
        }
        conn.query_row(
            "SELECT c.id, c.name, c.color, c.created_at,
                    (SELECT COUNT(*) FROM font_collections fc WHERE fc.collection_id = c.id) AS cnt,
                    COALESCE(c.pinned, 0), COALESCE(c.sort_order, 0)
             FROM collections c
             WHERE c.id = ?1",
            params![collection_id],
            |r| {
                Ok(FontCollection {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    color: r.get(2)?,
                    created_at: r.get(3)?,
                    font_count: r.get(4)?,
                    pinned: r.get::<_, i64>(5).unwrap_or(0) != 0,
                    sort_order: r.get::<_, i64>(6).unwrap_or(0),
                })
            },
        )
        .map_err(|e| e.to_string())
    }

    pub fn set_collection_pinned(
        &self,
        collection_id: &str,
        pinned: bool,
    ) -> Result<FontCollection, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let changed = conn
            .execute(
                "UPDATE collections SET pinned = ?1 WHERE id = ?2",
                params![if pinned { 1i64 } else { 0i64 }, collection_id],
            )
            .map_err(|e| format!("更新字体集置顶状态失败: {}", e))?;
        if changed == 0 {
            return Err("字体集不存在".to_string());
        }
        conn.query_row(
            "SELECT c.id, c.name, c.color, c.created_at,
                    (SELECT COUNT(*) FROM font_collections fc WHERE fc.collection_id = c.id) AS cnt,
                    COALESCE(c.pinned, 0), COALESCE(c.sort_order, 0)
             FROM collections c
             WHERE c.id = ?1",
            params![collection_id],
            |r| {
                Ok(FontCollection {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    color: r.get(2)?,
                    created_at: r.get(3)?,
                    font_count: r.get(4)?,
                    pinned: r.get::<_, i64>(5).unwrap_or(0) != 0,
                    sort_order: r.get::<_, i64>(6).unwrap_or(0),
                })
            },
        )
        .map_err(|e| e.to_string())
    }

    pub fn reorder_collections(&self, ordered_ids: &[String]) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        {
            let mut stmt = tx
                .prepare("UPDATE collections SET sort_order = ?1 WHERE id = ?2")
                .map_err(|e| e.to_string())?;
            for (idx, id) in ordered_ids.iter().enumerate() {
                let clean = id.trim();
                if clean.is_empty() {
                    continue;
                }
                stmt.execute(params![(idx as i64) + 1, clean])
                    .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_collection(&self, collection_id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM font_collections WHERE collection_id = ?1",
            params![collection_id],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM collections WHERE id = ?1",
            params![collection_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn toggle_font_collection(
        &self,
        font_id: &str,
        collection_id: &str,
        member: bool,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        if member {
            conn.execute(
                "INSERT OR IGNORE INTO font_collections (font_id, collection_id) VALUES (?1, ?2)",
                params![font_id, collection_id],
            )
            .map_err(|e| e.to_string())?;
        } else {
            conn.execute(
                "DELETE FROM font_collections WHERE font_id = ?1 AND collection_id = ?2",
                params![font_id, collection_id],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn reset_session_activations(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE fonts SET is_activated = 0 WHERE is_installed = 0",
            [],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Lightweight metadata map keyed by normalized lowercase path, for fast C-drive migration preview.
    pub fn font_preview_meta_by_path(
        &self,
    ) -> HashMap<String, (String, String, String, String)> {
        let mut map = HashMap::new();
        let Ok(conn) = self.conn.lock() else {
            return map;
        };
        let Ok(mut stmt) = conn.prepare(
            "SELECT file_path, display_name, family_en, subfamily, file_sha256 FROM fonts",
        ) else {
            return map;
        };
        let Ok(rows) = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
            ))
        }) else {
            return map;
        };
        for row in rows.flatten() {
            map.insert(
                normalize_dir_path_key(&row.0),
                (row.1, row.2, row.3, row.4),
            );
        }
        map
    }

    /// Atomically remaps migrated font rows (`old_path -> new_path`) in SQLite so user
    /// collections (`font_collections`), favorites, tags, license curation, and usage stats
    /// are preserved with zero loss.
    pub fn remap_migrated_font_records(
        &self,
        remaps: &[(String, String, Option<String>, bool)],
    ) -> Result<usize, String> {
        if remaps.is_empty() {
            return Ok(0);
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let now = chrono::Utc::now().timestamp();
        let mut updated = 0usize;

        for (old_path, new_path, target_folder_id, still_installed) in remaps {
            let old_id = hex::encode(Sha256::digest(old_path.as_bytes()))[..24].to_string();
            let new_id = hex::encode(Sha256::digest(new_path.as_bytes()))[..24].to_string();
            let new_file_name = Path::new(new_path)
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("unknown")
                .to_string();
            let (new_source_type, new_folder_id): (&str, Option<&str>) =
                if let Some(fid) = target_folder_id.as_deref() {
                    ("folder", Some(fid))
                } else if *still_installed {
                    ("system", None)
                } else {
                    ("folder", None)
                };
            let inst_i = if *still_installed { 1i32 } else { 0i32 };

            let old_exists: bool = tx
                .query_row(
                    "SELECT 1 FROM fonts WHERE id = ?1",
                    params![&old_id],
                    |_| Ok(true),
                )
                .optional()
                .unwrap_or(None)
                .unwrap_or(false);
            if !old_exists {
                continue;
            }

            let target_exists: bool = tx
                .query_row(
                    "SELECT 1 FROM fonts WHERE id = ?1 OR file_path = ?2",
                    params![&new_id, new_path],
                    |_| Ok(true),
                )
                .optional()
                .unwrap_or(None)
                .unwrap_or(false);

            // Remap project collections from old_id -> new_id
            let _ = tx.execute(
                "INSERT OR IGNORE INTO font_collections (font_id, collection_id)
                 SELECT ?1, collection_id FROM font_collections WHERE font_id = ?2",
                params![&new_id, &old_id],
            );
            let _ = tx.execute(
                "DELETE FROM font_collections WHERE font_id = ?1",
                params![&old_id],
            );

            if !target_exists {
                let res = tx.execute(
                    "UPDATE fonts SET
                        id = ?1,
                        file_path = ?2,
                        file_name = ?3,
                        source_type = ?4,
                        folder_id = ?5,
                        is_installed = ?6,
                        is_activated = ?6,
                        updated_at = ?7
                     WHERE id = ?8",
                    params![
                        &new_id,
                        new_path,
                        &new_file_name,
                        new_source_type,
                        new_folder_id,
                        inst_i,
                        now,
                        &old_id,
                    ],
                );
                if res.is_ok() {
                    updated += 1;
                }
            } else {
                // Merge usage/favorite onto existing target row, then remove old row.
                let _ = tx.execute(
                    "UPDATE fonts SET
                        is_installed = MAX(is_installed, ?1),
                        is_activated = CASE WHEN ?1 = 1 THEN 1 ELSE is_activated END,
                        is_favorite = MAX(is_favorite, COALESCE((SELECT is_favorite FROM fonts WHERE id = ?2), 0)),
                        use_count = use_count + COALESCE((SELECT use_count FROM fonts WHERE id = ?2), 0),
                        last_used_at = MAX(COALESCE(last_used_at, 0), COALESCE((SELECT last_used_at FROM fonts WHERE id = ?2), 0)),
                        updated_at = ?3
                     WHERE id = ?4 OR file_path = ?5",
                    params![inst_i, &old_id, now, &new_id, new_path],
                );
                let _ = tx.execute("DELETE FROM fonts WHERE id = ?1", params![&old_id]);
                updated += 1;
            }
        }

        tx.commit().map_err(|e| e.to_string())?;
        Ok(updated)
    }

    pub fn save_migration_batch(
        &self,
        batch_id: &str,
        mode: &str,
        target_dir: &str,
        total_count: usize,
        migrated_count: usize,
        total_bytes: i64,
        items: &[FontMigrationItemResult],
    ) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let now = chrono::Utc::now().timestamp();
        tx.execute(
            "INSERT OR REPLACE INTO font_migration_batches
                (id, created_at, mode, target_dir, total_count, migrated_count, total_bytes, rolled_back, rolled_back_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, NULL)",
            params![
                batch_id,
                now,
                mode,
                target_dir,
                total_count as i64,
                migrated_count as i64,
                total_bytes
            ],
        )
        .map_err(|e| e.to_string())?;

        for item in items {
            let reg_json =
                serde_json::to_string(&item.registry_entries).unwrap_or_else(|_| "[]".to_string());
            tx.execute(
                "INSERT INTO font_migration_items
                    (batch_id, old_path, new_path, file_name, display_name, file_size, file_sha256, source_scope, mode, registry_json, status, message)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                params![
                    batch_id,
                    &item.old_path,
                    &item.new_path,
                    &item.file_name,
                    &item.display_name,
                    item.file_size,
                    &item.file_sha256,
                    &item.source_scope,
                    mode,
                    reg_json,
                    &item.status,
                    &item.message
                ],
            )
            .map_err(|e| e.to_string())?;
        }

        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_migration_batches(&self) -> Result<Vec<FontMigrationBatchSummary>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, created_at, mode, target_dir, total_count, migrated_count, total_bytes, rolled_back, rolled_back_at
                 FROM font_migration_batches
                 ORDER BY created_at DESC
                 LIMIT 50",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(FontMigrationBatchSummary {
                    id: r.get(0)?,
                    created_at: r.get(1)?,
                    mode: r.get(2)?,
                    target_dir: r.get(3)?,
                    total_count: r.get::<_, i64>(4)?.max(0) as usize,
                    migrated_count: r.get::<_, i64>(5)?.max(0) as usize,
                    total_bytes: r.get(6)?,
                    rolled_back: r.get::<_, i32>(7)? != 0,
                    rolled_back_at: r.get(8)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn get_migration_batch_items(
        &self,
        batch_id: &str,
    ) -> Result<(String, Vec<FontMigrationItemResult>), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mode: String = conn
            .query_row(
                "SELECT mode FROM font_migration_batches WHERE id = ?1",
                params![batch_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "未找到指定的迁移批次记录".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT old_path, new_path, file_name, display_name, file_size, file_sha256, source_scope, registry_json, status, message
                 FROM font_migration_items
                 WHERE batch_id = ?1
                 ORDER BY id ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![batch_id], |r| {
                let reg_json: String = r.get(7)?;
                let registry_entries: Vec<FontMigrationRegistryRef> =
                    serde_json::from_str(&reg_json).unwrap_or_default();
                Ok(FontMigrationItemResult {
                    old_path: r.get(0)?,
                    new_path: r.get(1)?,
                    file_name: r.get(2)?,
                    display_name: r.get(3)?,
                    file_size: r.get(4)?,
                    file_sha256: r.get(5)?,
                    source_scope: r.get(6)?,
                    registry_entries,
                    status: r.get(8)?,
                    message: r.get(9)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok((mode, out))
    }

    pub fn mark_migration_batch_rolled_back(&self, batch_id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = chrono::Utc::now().timestamp();
        conn.execute(
            "UPDATE font_migration_batches SET rolled_back = 1, rolled_back_at = ?1 WHERE id = ?2",
            params![now, batch_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn enqueue_pending_cleanup(
        &self,
        file_path: &str,
        batch_id: &str,
        file_size: i64,
        last_error: &str,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = chrono::Utc::now().timestamp();
        conn.execute(
            "INSERT OR REPLACE INTO pending_font_cleanups
                (file_path, batch_id, file_size, created_at, attempts, last_error)
             VALUES (?1, ?2, ?3, ?4, 1, ?5)",
            params![file_path, batch_id, file_size, now, last_error],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn count_pending_cleanups(&self) -> usize {
        let Ok(conn) = self.conn.lock() else {
            return 0;
        };
        conn.query_row("SELECT COUNT(*) FROM pending_font_cleanups", [], |r| {
            r.get::<_, i64>(0)
        })
        .unwrap_or(0)
        .max(0) as usize
    }

    pub fn process_pending_cleanups(&self) -> Result<PendingCleanupReport, String> {
        let rows: Vec<(String, i64)> = {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            let mut stmt = conn
                .prepare("SELECT file_path, file_size FROM pending_font_cleanups ORDER BY created_at ASC")
                .map_err(|e| e.to_string())?;
            let mapped = stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
                .map_err(|e| e.to_string())?;
            mapped.flatten().collect()
        };

        let attempted = rows.len();
        let mut cleaned = 0usize;
        let mut freed_bytes = 0i64;
        let mut to_remove: Vec<String> = Vec::new();
        let mut failures: Vec<(String, String)> = Vec::new();

        let mut any_deactivated = false;
        for (fp, size) in rows {
            let p = Path::new(&fp);
            if !p.exists() {
                to_remove.push(fp);
                cleaned += 1;
                continue;
            }
            let _ = crate::activator::deactivate_os_font_no_broadcast(p);
            any_deactivated = true;
            match std::fs::remove_file(p) {
                Ok(()) => {
                    to_remove.push(fp);
                    cleaned += 1;
                    freed_bytes += size;
                }
                Err(e) => {
                    failures.push((fp, e.to_string()));
                }
            }
        }
        if any_deactivated {
            crate::activator::broadcast_font_change_public();
        }

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        for fp in to_remove {
            let _ = conn.execute(
                "DELETE FROM pending_font_cleanups WHERE file_path = ?1",
                params![fp],
            );
        }
        for (fp, err) in failures {
            let _ = conn.execute(
                "UPDATE pending_font_cleanups SET attempts = attempts + 1, last_error = ?1 WHERE file_path = ?2",
                params![err, fp],
            );
        }
        let remaining = conn
            .query_row("SELECT COUNT(*) FROM pending_font_cleanups", [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap_or(0)
            .max(0) as usize;

        Ok(PendingCleanupReport {
            attempted,
            cleaned,
            remaining,
            freed_bytes,
        })
    }

    fn load_font_collections_map(conn: &Connection) -> Result<HashMap<String, Vec<String>>, String> {
        let mut map: HashMap<String, Vec<String>> = HashMap::new();
        let mut stmt = conn
            .prepare("SELECT font_id, collection_id FROM font_collections")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?;
        for row in rows.flatten() {
            map.entry(row.0).or_default().push(row.1);
        }
        Ok(map)
    }

    fn row_to_font(
        r: &rusqlite::Row<'_>,
        col_map: &HashMap<String, Vec<String>>,
    ) -> rusqlite::Result<FontRecord> {
        let id: String = r.get(0)?;
        let tags_json: String = r.get(23)?;
        let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
        let aliases_json: String = r.get::<_, String>(27).unwrap_or_else(|_| "[]".to_string());
        let name_aliases: Vec<String> = serde_json::from_str(&aliases_json).unwrap_or_default();
        let is_variable = r.get::<_, i32>(28).unwrap_or(0) != 0;
        let axes_json: String = r.get::<_, String>(29).unwrap_or_else(|_| "[]".to_string());
        let variable_axes: Vec<FontAxisInfo> = serde_json::from_str(&axes_json).unwrap_or_default();
        let license_tier: String = r
            .get::<_, String>(30)
            .unwrap_or_else(|_| "commercial_check".to_string());
        let use_count: i64 = r.get::<_, i64>(31).unwrap_or(0);
        let last_used_at: Option<i64> = r.get::<_, Option<i64>>(32).unwrap_or(None);
        let license_manual = r.get::<_, i32>(33).unwrap_or(0) != 0;
        let license_note: Option<String> = r.get::<_, Option<String>>(34).unwrap_or(None);
        let license_expires_at: Option<String> = r.get::<_, Option<String>>(35).unwrap_or(None);
        let preview_key: Option<String> = r.get::<_, Option<String>>(36).unwrap_or(None);
        let mut license_source: String = r
            .get::<_, String>(37)
            .unwrap_or_else(|_| "auto".to_string());
        if license_manual && license_source == "auto" {
            license_source = "manual".to_string();
        }
        let style_override: Option<String> = r.get::<_, Option<String>>(38).unwrap_or(None);
        let brand_override: Option<String> = r.get::<_, Option<String>>(39).unwrap_or(None);
        let script_override: Option<String> = r.get::<_, Option<String>>(40).unwrap_or(None);
        let width_ratio: f32 = r.get::<_, f64>(41).unwrap_or(0.0) as f32;
        let detected_scripts_json: String =
            r.get::<_, String>(42).unwrap_or_else(|_| "[]".to_string());
        let detected_scripts: Vec<String> =
            serde_json::from_str(&detected_scripts_json).unwrap_or_default();
        let collection_ids = col_map.get(&id).cloned().unwrap_or_default();
        let mut rec = FontRecord {
            id,
            file_path: r.get(1)?,
            file_name: r.get(2)?,
            file_ext: r.get(3)?,
            file_size: r.get(4)?,
            file_sha256: r.get(5)?,
            source_type: r.get(6)?,
            folder_id: r.get(7)?,
            display_name: r.get(8)?,
            family_zh: r.get(9)?,
            family_en: r.get(10)?,
            subfamily: r.get(11)?,
            postscript_name: r.get(12)?,
            full_name: r.get(13)?,
            weight_class: r.get(14)?,
            width_ratio,
            is_italic: r.get::<_, i32>(15)? != 0,
            is_variable,
            variable_axes,
            detected_scripts,
            version: r.get(16)?,
            copyright: r.get(17)?,
            pinyin_full: r.get(18)?,
            pinyin_initials: r.get(19)?,
            is_installed: r.get::<_, i32>(20)? != 0,
            is_activated: r.get::<_, i32>(21)? != 0,
            is_favorite: r.get::<_, i32>(22)? != 0,
            tags,
            collection_ids,
            name_aliases,
            license_tier,
            license_manual,
            license_source,
            license_note,
            license_expires_at,
            style_override,
            brand_override,
            script_override,
            use_count,
            last_used_at,
            cloud_synced: r.get::<_, i32>(24)? != 0,
            cloud_key: r.get(25)?,
            preview_key,
            updated_at: r.get(26)?,
            license_ref: None,
            system_font: None,
        };
        rec.license_ref = crate::license_reference::summary_for(&rec);
        rec.system_font = crate::system_fonts::summary_for(&rec);
        Ok(rec)
    }
}

fn score_font_match(f: &FontRecord, tokens: &[&str]) -> i32 {
    let display = f.display_name.to_lowercase();
    let fam_zh = f.family_zh.as_deref().unwrap_or("").to_lowercase();
    let fam_en = f.family_en.to_lowercase();
    let ps = f.postscript_name.to_lowercase();
    let full = f.full_name.to_lowercase();
    let file_name = f.file_name.to_lowercase();
    let py_full = f.pinyin_full.to_lowercase();
    let py_init = f.pinyin_initials.to_lowercase();
    let tags = f.tags.join(" ").to_lowercase();

    let mut total_score = 0;

    for token in tokens {
        let mut token_score = 0;

        // Exact / prefix display, family, postscript, or internal aliases
        let aliases_lower: Vec<String> =
            f.name_aliases.iter().map(|a| a.to_lowercase()).collect();
        if display == *token
            || fam_zh == *token
            || fam_en == *token
            || ps == *token
            || aliases_lower.iter().any(|a| a == token)
        {
            token_score = token_score.max(120);
        } else if display.starts_with(token)
            || fam_zh.starts_with(token)
            || fam_en.starts_with(token)
            || ps.starts_with(token)
            || aliases_lower.iter().any(|a| a.starts_with(token))
        {
            token_score = token_score.max(100);
        } else if display.contains(token)
            || fam_zh.contains(token)
            || fam_en.contains(token)
            || full.contains(token)
            || ps.contains(token)
            || aliases_lower.iter().any(|a| a.contains(token))
        {
            token_score = token_score.max(85);
        }

        // Pinyin initials match (e.g. "syht" for "思源黑体")
        for seg in py_init.split_whitespace() {
            if seg == *token {
                token_score = token_score.max(95);
            } else if seg.starts_with(token) {
                token_score = token_score.max(88);
            } else if seg.contains(token) {
                token_score = token_score.max(72);
            }
        }

        // Pinyin full match (e.g. "siyuan")
        for seg in py_full.split_whitespace() {
            if seg == *token {
                token_score = token_score.max(82);
            } else if seg.starts_with(token) {
                token_score = token_score.max(76);
            } else if seg.contains(token) {
                token_score = token_score.max(64);
            }
        }

        // Tags or filename match
        if tags.contains(token) {
            token_score = token_score.max(55);
        } else if file_name.contains(token) {
            token_score = token_score.max(45);
        }

        if token_score == 0 {
            return 0; // All tokens must match
        }
        total_score += token_score;
    }

    total_score
}

pub fn normalize_font_key(s: &str) -> String {
    s.trim()
        .to_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || !c.is_ascii())
        .collect()
}

pub fn match_font_by_name(fonts: &[FontRecord], requested: &str) -> Option<(FontRecord, String)> {
    let req_trim = requested.trim();
    if req_trim.is_empty() {
        return None;
    }
    let req_lower = req_trim.to_lowercase();
    let req_norm = normalize_font_key(req_trim);

    let mut best: Option<(i32, i32, FontRecord, String)> = None;

    for f in fonts {
        let mut score = 0i32;
        let mut matched_by = String::new();

        let ps_low = f.postscript_name.to_lowercase();
        let fam_en_low = f.family_en.to_lowercase();
        let full_low = f.full_name.to_lowercase();
        let fam_zh_low = f.family_zh.as_deref().unwrap_or("").to_lowercase();
        let disp_low = f.display_name.to_lowercase();
        let comb_space = format!("{} {}", f.family_en, f.subfamily).to_lowercase();
        let comb_dash = format!("{}-{}", f.family_en, f.subfamily).to_lowercase();
        let stem = Path::new(&f.file_name)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(&f.file_name);

        if ps_low == req_lower {
            score = 1000;
            matched_by = format!("PostScript: {}", f.postscript_name);
        } else if fam_en_low == req_lower {
            score = 1000;
            matched_by = format!("Family(EN): {}", f.family_en);
        } else if full_low == req_lower {
            score = 1000;
            matched_by = format!("FullName: {}", f.full_name);
        } else if fam_zh_low == req_lower && !fam_zh_low.is_empty() {
            score = 1000;
            matched_by = format!("Family(ZH): {}", f.family_zh.as_deref().unwrap_or(""));
        } else if disp_low == req_lower {
            score = 1000;
            matched_by = format!("DisplayName: {}", f.display_name);
        } else if let Some(alias) = f.name_aliases.iter().find(|a| a.to_lowercase() == req_lower) {
            score = 1000;
            matched_by = format!("Internal Alias: {}", alias);
        } else if comb_space == req_lower || comb_dash == req_lower {
            score = 950;
            matched_by = format!("Family+Subfamily: {} {}", f.family_en, f.subfamily);
        } else if !req_norm.is_empty() {
            if normalize_font_key(&f.postscript_name) == req_norm {
                score = 880;
                matched_by = format!("Normalized PostScript: {}", f.postscript_name);
            } else if normalize_font_key(&f.family_en) == req_norm {
                score = 880;
                matched_by = format!("Normalized Family(EN): {}", f.family_en);
            } else if normalize_font_key(&f.full_name) == req_norm {
                score = 880;
                matched_by = format!("Normalized FullName: {}", f.full_name);
            } else if let Some(alias) = f
                .name_aliases
                .iter()
                .find(|a| normalize_font_key(a) == req_norm)
            {
                score = 880;
                matched_by = format!("Normalized Alias: {}", alias);
            } else if normalize_font_key(stem) == req_norm {
                score = 860;
                matched_by = format!("FileName: {}", f.file_name);
            }
        }

        if score == 0 {
            if ps_low.starts_with(&req_lower) {
                score = 740;
                matched_by = format!("Prefix PostScript: {}", f.postscript_name);
            } else if fam_en_low.starts_with(&req_lower) {
                score = 740;
                matched_by = format!("Prefix Family(EN): {}", f.family_en);
            } else if let Some(alias) = f
                .name_aliases
                .iter()
                .find(|a| a.to_lowercase().starts_with(&req_lower))
            {
                score = 740;
                matched_by = format!("Prefix Alias: {}", alias);
            } else if let Some(alias) = f
                .name_aliases
                .iter()
                .find(|a| a.to_lowercase().contains(&req_lower))
            {
                score = 620;
                matched_by = format!("Contains Alias: {}", alias);
            } else if fam_en_low.contains(&req_lower)
                || full_low.contains(&req_lower)
                || ps_low.contains(&req_lower)
            {
                score = 620;
                matched_by = format!("Contains: {}", f.family_en);
            }
        }

        if score == 0 {
            continue;
        }

        // Tie-breaker: installed > local on disk > cloud placeholder
        let tier = if f.is_installed {
            3
        } else if !f.file_path.starts_with("cloud://") && Path::new(&f.file_path).is_file() {
            2
        } else {
            1
        };

        let replace = match &best {
            None => true,
            Some((b_score, b_tier, _, _)) => score > *b_score || (score == *b_score && tier > *b_tier),
        };
        if replace {
            best = Some((score, tier, f.clone(), matched_by));
        }
    }

    best.map(|(_, _, f, by)| (f, by))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pinyin_index::build_pinyin_fields;

    #[test]
    fn system_license_tier_is_valid_but_not_free_download() {
        assert!(is_valid_license_tier("system"));
        assert!(!crate::r2_sync::is_free_commercial_tier("system"));
    }

    #[test]
    fn license_evidence_save_seed_and_clear() {
        let db = Database::open_in_memory().unwrap();
        let ev = LicenseEvidence {
            family_key: "sourcehansans".into(),
            license_url: " https://example.com/ofl ".into(),
            license_kind: "OFL-1.1".into(),
            proof: "order-1".into(),
            scopes: vec!["web".into(), "bogus".into(), "web".into(), "print".into()],
            updated_at: 0,
        };
        db.save_license_evidence(&ev).unwrap();
        let got = db.list_license_evidence().unwrap();
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].license_url, "https://example.com/ofl");
        assert_eq!(got[0].scopes, vec!["web".to_string(), "print".to_string()]);
        assert!(got[0].updated_at > 0);

        // Registry seed must not overwrite a locally edited row...
        let seed = LicenseEvidence {
            family_key: "sourcehansans".into(),
            license_url: "https://other".into(),
            ..Default::default()
        };
        db.seed_license_evidence(&[seed.clone()]).unwrap();
        assert_eq!(db.list_license_evidence().unwrap()[0].license_url, "https://example.com/ofl");
        // ...but does fill a new family.
        let seed2 = LicenseEvidence { family_key: "misans".into(), ..seed };
        db.seed_license_evidence(&[seed2]).unwrap();
        assert_eq!(db.list_license_evidence().unwrap().len(), 2);

        // Clearing every field deletes the row.
        db.save_license_evidence(&LicenseEvidence {
            family_key: "sourcehansans".into(),
            ..Default::default()
        })
        .unwrap();
        assert_eq!(db.list_license_evidence().unwrap().len(), 1);
    }

    #[test]
    fn style_category_accepts_custom_only() {
        assert!(!is_valid_style_category("sans"));
        assert!(!is_valid_style_category("serif"));
        assert!(!is_valid_style_category("script"));
        assert!(!is_valid_style_category("mono"));
        assert!(!is_valid_style_category("display"));
        assert!(is_valid_style_category("custom:圆体"));
        assert!(is_valid_style_category("custom:Pixel Art"));
        assert!(!is_valid_style_category("custom:"));
        assert!(!is_valid_style_category("custom: 圆体"));
        assert!(!is_valid_style_category("custom:a\nb"));
        assert!(!is_valid_style_category(&format!("custom:{}", "字".repeat(25))));
        assert!(!is_valid_style_category("rounded"));
    }

    #[test]
    fn script_category_supports_split_zh_and_multi_tokens() {
        assert!(is_valid_script_category("zh_hans"));
        assert!(is_valid_script_category("zh_hant"));
        assert!(is_valid_script_category("ja"));
        assert!(is_valid_script_category("ko"));
        assert!(is_valid_script_category("en"));
        assert!(is_valid_script_category("symbol"));
        assert!(is_valid_script_category("zh_hans,zh_hant"));
        assert!(is_valid_script_category("zh_hans, zh_hant, ja"));
        assert!(!is_valid_script_category(""));
        assert!(!is_valid_script_category("zh_hans,bogus"));
    }

    fn unsync_test_font(id: &str, path: &str, sha: &str, source: &str) -> FontRecord {
        FontRecord {
            id: id.into(),
            file_path: path.into(),
            file_name: format!("{}.ttf", id),
            file_ext: "ttf".into(),
            file_size: 10,
            file_sha256: sha.into(),
            source_type: source.into(),
            folder_id: None,
            display_name: id.into(),
            family_zh: None,
            family_en: id.into(),
            subfamily: "Regular".into(),
            postscript_name: id.into(),
            full_name: id.into(),
            weight_class: 400,
            width_ratio: 0.0,
            is_italic: false,
            is_variable: false,
            variable_axes: vec![],
            detected_scripts: vec![],
            version: None,
            copyright: None,
            pinyin_full: String::new(),
            pinyin_initials: String::new(),
            is_installed: false,
            is_activated: false,
            is_favorite: false,
            tags: vec![],
            collection_ids: vec![],
            name_aliases: vec![],
            license_tier: "open_source".into(),
            license_manual: false,
            license_source: "auto".into(),
            license_note: None,
            license_expires_at: None,
            style_override: None,
            brand_override: None,
            script_override: None,
            use_count: 0,
            last_used_at: None,
            cloud_synced: true,
            cloud_key: Some(format!("shibafont/fonts/{}.ttf", sha)),
            preview_key: None,
            updated_at: 1,
            license_ref: None,
            system_font: None,
        }
    }

    #[test]
    fn curation_history_records_and_undo_restores_previous_values() {
        let db = Database::open_in_memory().expect("mem db");
        let mut f = unsync_test_font("h1", "C:/fonts/h1.ttf", "hh", "folder");
        f.license_tier = "commercial_check".into();
        f.tags = vec!["旧".into()];
        db.upsert_fonts_batch(&[f]).unwrap();

        let req: crate::models::BatchCurateRequest = serde_json::from_value(serde_json::json!({
            "fontIds": ["h1"],
            "licenseTier": "restricted",
            "licenseSource": "manual",
            "styleOverride": "custom:复古衬线",
            "tags": ["新"],
            "mergeTags": false
        }))
        .unwrap();
        assert_eq!(db.batch_curate_fonts(&req).unwrap(), 1);
        // A no-op request must not create a history record
        let noop: crate::models::BatchCurateRequest = serde_json::from_value(serde_json::json!({
            "fontIds": ["h1"],
            "styleOverride": "custom:复古衬线"
        }))
        .unwrap();
        db.batch_curate_fonts(&noop).unwrap();

        let hist = db.list_curation_history(10).unwrap();
        assert_eq!(hist.len(), 1);
        assert_eq!(hist[0].font_count, 1);
        assert!(hist[0].action.contains("restricted"));
        assert!(!hist[0].undone);

        let after = db.get_font_by_id("h1").unwrap().unwrap();
        assert_eq!(after.license_tier, "restricted");
        assert_eq!(after.style_override.as_deref(), Some("custom:复古衬线"));

        let (_, restored) = db.undo_last_curation().unwrap().expect("undo");
        assert_eq!(restored, 1);
        let back = db.get_font_by_id("h1").unwrap().unwrap();
        assert_eq!(back.license_tier, "commercial_check");
        assert_eq!(back.license_source, "auto");
        assert!(back.style_override.is_none());
        assert_eq!(back.tags, vec!["旧".to_string()]);
        assert!(db.list_curation_history(10).unwrap()[0].undone);
        assert!(db.undo_last_curation().unwrap().is_none());
        // The batch was made and undone before any publish: it nets out.
        assert_eq!(db.count_unpublished_curations().unwrap(), 0);
        let again: crate::models::BatchCurateRequest = serde_json::from_value(serde_json::json!({
            "fontIds": ["h1"],
            "licenseTier": "restricted",
            "licenseSource": "manual"
        }))
        .unwrap();
        db.batch_curate_fonts(&again).unwrap();
        assert_eq!(db.count_unpublished_curations().unwrap(), 1);
        db.set_meta("registry_published_at", &(chrono::Utc::now().timestamp() + 5).to_string())
            .unwrap();
        assert_eq!(db.count_unpublished_curations().unwrap(), 0);
    }

    #[test]
    fn cloud_exclusions_round_trip() {
        let db = Database::open_in_memory().expect("mem db");
        db.exclude_shas_from_cloud(&["aa".into(), "bb".into(), " ".into()])
            .unwrap();
        let mut list = db.list_cloud_excluded_shas().unwrap();
        list.sort();
        assert_eq!(list, vec!["aa".to_string(), "bb".to_string()]);
        db.include_shas_in_cloud(&["aa".into()]).unwrap();
        assert_eq!(db.list_cloud_excluded_shas().unwrap(), vec!["bb".to_string()]);
    }

    #[test]
    fn mark_fonts_cloud_unsynced_clears_local_and_drops_placeholders() {
        let db = Database::open_in_memory().expect("mem db");
        let local = unsync_test_font("loc", "C:/fonts/loc.ttf", "s1", "folder");
        let placeholder = unsync_test_font("ph", "cloud://shibafont/fonts/s2.ttf", "s2", "cloud");
        db.upsert_fonts_batch(&[local, placeholder]).unwrap();
        let n = db
            .mark_fonts_cloud_unsynced(&["loc".into(), "ph".into(), "missing".into()])
            .unwrap();
        assert_eq!(n, 2);
        let loc = db.get_font_by_id("loc").unwrap().expect("local kept");
        assert!(!loc.cloud_synced);
        assert!(loc.cloud_key.is_none());
        assert!(db.get_font_by_id("ph").unwrap().is_none());
    }

    #[test]
    fn sqlite_pinyin_search_ranking_works() {
        let db = Database::open_in_memory().expect("open mem db");
        let (py_full_1, py_init_1) = build_pinyin_fields(&["思源黑体", "Source Han Sans CN"]);
        let (py_full_2, py_init_2) = build_pinyin_fields(&["方正小标宋", "FZXiaoBiaoSong"]);

        let f1 = FontRecord {
            id: "1".into(),
            file_path: "C:/fonts/SourceHanSans.otf".into(),
            file_name: "SourceHanSans.otf".into(),
            file_ext: "otf".into(),
            file_size: 1024,
            file_sha256: "aaa".into(),
            source_type: "folder".into(),
            folder_id: None,
            display_name: "思源黑体".into(),
            family_zh: Some("思源黑体".into()),
            family_en: "Source Han Sans CN".into(),
            subfamily: "Regular".into(),
            postscript_name: "SourceHanSansCN-Regular".into(),
            full_name: "思源黑体 Regular".into(),
            weight_class: 400,
            width_ratio: 0.0,
            is_italic: false,
            is_variable: false,
            variable_axes: vec![],
            detected_scripts: vec![],
            version: None,
            copyright: None,
            pinyin_full: py_full_1,
            pinyin_initials: py_init_1,
            is_installed: false,
            is_activated: false,
            is_favorite: false,
            tags: vec!["标题".into()],
            collection_ids: vec![],
            name_aliases: vec![],
            license_tier: "open_source".into(),
            license_manual: false,
            license_source: "auto".into(),
            license_note: None,
            license_expires_at: None,
            style_override: None,
            brand_override: None,
            script_override: None,
            use_count: 0,
            last_used_at: None,
            cloud_synced: false,
            cloud_key: None,
            preview_key: None,
            updated_at: 100,
            license_ref: None,
            system_font: None,
        };
        let f2 = FontRecord {
            id: "2".into(),
            file_path: "C:/fonts/FZXBS.ttf".into(),
            file_name: "FZXBS.ttf".into(),
            file_ext: "ttf".into(),
            file_size: 2048,
            file_sha256: "bbb".into(),
            source_type: "system".into(),
            folder_id: None,
            display_name: "方正小标宋".into(),
            family_zh: Some("方正小标宋".into()),
            family_en: "FZXiaoBiaoSong-B05S".into(),
            subfamily: "Regular".into(),
            postscript_name: "FZXBSJW--GB1-0".into(),
            full_name: "方正小标宋".into(),
            weight_class: 400,
            width_ratio: 0.0,
            is_italic: false,
            is_variable: false,
            variable_axes: vec![],
            detected_scripts: vec![],
            version: None,
            copyright: None,
            pinyin_full: py_full_2,
            pinyin_initials: py_init_2,
            is_installed: true,
            is_activated: true,
            is_favorite: true,
            tags: vec![],
            collection_ids: vec![],
            name_aliases: vec![],
            license_tier: "open_source".into(),
            license_manual: false,
            license_source: "auto".into(),
            license_note: None,
            license_expires_at: None,
            style_override: None,
            brand_override: None,
            script_override: None,
            use_count: 0,
            last_used_at: None,
            cloud_synced: false,
            cloud_key: None,
            preview_key: None,
            updated_at: 101,
            license_ref: None,
            system_font: None,
        };

        db.upsert_fonts_batch(&[f1, f2]).expect("upsert");

        let res_syht = db
            .query_fonts(&FontQuery {
                q: Some("syht".into()),
                ..Default::default()
            })
            .expect("query syht");
        assert_eq!(res_syht.len(), 1);
        assert_eq!(res_syht[0].id, "1");

        let res_fzxbs = db
            .query_fonts(&FontQuery {
                q: Some("fzxbs".into()),
                ..Default::default()
            })
            .expect("query fzxbs");
        assert_eq!(res_fzxbs.len(), 1);
        assert_eq!(res_fzxbs[0].id, "2");
    }

    #[test]
    fn matches_cloud_font_by_english_and_postscript_name_aliases() {
        let f_cloud = FontRecord {
            id: "cloud_abc".into(),
            file_path: "cloud://shibafont/fonts/ab/abcdef.otf".into(),
            file_name: "SourceHanSansCN-Bold.otf".into(),
            file_ext: "otf".into(),
            file_size: 8_000_000,
            file_sha256: "abcdef".into(),
            source_type: "cloud".into(),
            folder_id: None,
            display_name: "思源黑体".into(),
            family_zh: Some("思源黑体".into()),
            family_en: "Source Han Sans CN".into(),
            subfamily: "Bold".into(),
            postscript_name: "SourceHanSansCN-Bold".into(),
            full_name: "思源黑体 Bold".into(),
            weight_class: 700,
            width_ratio: 0.0,
            is_italic: false,
            is_variable: false,
            variable_axes: vec![],
            detected_scripts: vec![],
            version: None,
            copyright: None,
            pinyin_full: "".into(),
            pinyin_initials: "".into(),
            is_installed: false,
            is_activated: false,
            is_favorite: false,
            tags: vec![],
            collection_ids: vec![],
            name_aliases: vec![
                "Source Han Sans CN".into(),
                "SourceHanSansCN-Bold".into(),
                "Source Han Sans".into(),
                "Noto Sans CJK SC Bold".into(),
            ],
            license_tier: "open_source".into(),
            license_manual: false,
            license_source: "auto".into(),
            license_note: None,
            license_expires_at: None,
            style_override: None,
            brand_override: None,
            script_override: None,
            use_count: 0,
            last_used_at: None,
            cloud_synced: true,
            cloud_key: Some("shibafont/fonts/ab/abcdef.otf".into()),
            preview_key: None,
            updated_at: 200,
            license_ref: None,
            system_font: None,
        };
        let list = vec![f_cloud];

        let (m1, _) = match_font_by_name(&list, "SourceHanSansCN-Bold").expect("ps match");
        assert_eq!(m1.id, "cloud_abc");

        let (m2, _) = match_font_by_name(&list, "noto sans cjk sc bold").expect("alias exact");
        assert_eq!(m2.id, "cloud_abc");

        let (m3, _) = match_font_by_name(&list, "SourceHanSans").expect("normalized/prefix");
        assert_eq!(m3.id, "cloud_abc");
    }

    #[test]
    fn caches_and_loads_cloud_font_internal_info() {
        let db = Database::open_in_memory().expect("open mem db");
        let rec = FontRecord {
            id: "cloud_meta_1".into(),
            file_path: "cloud://shibafont/fonts/11/112233.ttf".into(),
            file_name: "Demo.ttf".into(),
            file_ext: "ttf".into(),
            file_size: 1234,
            file_sha256: "112233".into(),
            source_type: "cloud".into(),
            folder_id: None,
            display_name: "演示字体".into(),
            family_zh: Some("演示字体".into()),
            family_en: "Demo Sans".into(),
            subfamily: "Regular".into(),
            postscript_name: "DemoSans-Regular".into(),
            full_name: "Demo Sans Regular".into(),
            weight_class: 400,
            width_ratio: 0.0,
            is_italic: false,
            is_variable: false,
            variable_axes: vec![],
            detected_scripts: vec![],
            version: None,
            copyright: None,
            pinyin_full: "".into(),
            pinyin_initials: "".into(),
            is_installed: false,
            is_activated: false,
            is_favorite: false,
            tags: vec![],
            collection_ids: vec![],
            name_aliases: vec!["Demo Sans".into()],
            license_tier: "commercial_check".into(),
            license_manual: false,
            license_source: "auto".into(),
            license_note: None,
            license_expires_at: None,
            style_override: None,
            brand_override: None,
            script_override: None,
            use_count: 0,
            last_used_at: None,
            cloud_synced: true,
            cloud_key: Some("shibafont/fonts/11/112233.ttf".into()),
            preview_key: None,
            updated_at: 300,
            license_ref: None,
            system_font: None,
        };
        db.upsert_fonts_batch(&[rec]).expect("upsert cloud placeholder");

        let info = FontInternalInfo {
            font_id: "cloud_meta_1".into(),
            file_path: "cloud://shibafont/fonts/11/112233.ttf".into(),
            file_name: "Demo.ttf".into(),
            file_ext: "ttf".into(),
            file_size: 1234,
            file_sha256: "112233".into(),
            face_count: 1,
            units_per_em: 1000,
            number_of_glyphs: 650,
            ascender: 800,
            descender: -200,
            line_gap: 0,
            cap_height: Some(700),
            x_height: Some(500),
            bbox: [0, -200, 1000, 800],
            underline_position: None,
            underline_thickness: None,
            strikeout_position: None,
            strikeout_thickness: None,
            weight_class: 400,
            width_class: 5,
            is_regular: true,
            is_bold: false,
            is_italic: false,
            is_monospaced: false,
            is_variable: false,
            permissions: None,
            axes: vec![],
            scripts: vec!["Latin".into()],
            opentype_features: vec!["liga".into()],
            tables: vec![],
            names: vec![],
        };
        let aliases = vec!["Demo Sans".into(), "DemoSans-Regular".into()];
        db.save_font_internal_info("cloud_meta_1", &info, &aliases)
            .expect("save internal info");

        let loaded = db
            .get_font_internal_info_cached("cloud_meta_1")
            .expect("get cached")
            .expect("exists");
        assert_eq!(loaded.units_per_em, 1000);
        let reloaded_font = db.get_font_by_id("cloud_meta_1").unwrap().unwrap();
        assert!(reloaded_font.name_aliases.contains(&"DemoSans-Regular".to_string()));
    }

    #[test]
    fn records_usage_and_audits_duplicates_and_conflicts() {
        let db = Database::open_in_memory().expect("mem db");
        let tmp_dir = std::env::temp_dir().join("shibafont_audit_test");
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let f1_path = tmp_dir.join("a.ttf");
        let f2_path = tmp_dir.join("b.ttf");
        let f3_path = tmp_dir.join("c.ttf");
        std::fs::write(&f1_path, b"dummy").unwrap();
        std::fs::write(&f2_path, b"dummy").unwrap();
        std::fs::write(&f3_path, b"different").unwrap();

        let make_rec = |id: &str, p: &Path, sha: &str, ps: &str| FontRecord {
            id: id.into(),
            file_path: p.to_string_lossy().to_string(),
            file_name: p.file_name().unwrap().to_string_lossy().to_string(),
            file_ext: "ttf".into(),
            file_size: 4096,
            file_sha256: sha.into(),
            source_type: "folder".into(),
            folder_id: None,
            display_name: ps.into(),
            family_zh: None,
            family_en: ps.into(),
            subfamily: "Regular".into(),
            postscript_name: ps.into(),
            full_name: ps.into(),
            weight_class: 400,
            width_ratio: 0.0,
            is_italic: false,
            is_variable: false,
            variable_axes: vec![],
            detected_scripts: vec![],
            version: None,
            copyright: None,
            pinyin_full: "".into(),
            pinyin_initials: "".into(),
            is_installed: false,
            is_activated: false,
            is_favorite: false,
            tags: vec![],
            collection_ids: vec![],
            name_aliases: vec![],
            license_tier: "free_commercial".into(),
            license_manual: false,
            license_source: "auto".into(),
            license_note: None,
            license_expires_at: None,
            style_override: None,
            brand_override: None,
            script_override: None,
            use_count: 0,
            last_used_at: None,
            cloud_synced: false,
            cloud_key: None,
            preview_key: None,
            updated_at: 10,
            license_ref: None,
            system_font: None,
        };

        db.upsert_fonts_batch(&[
            make_rec("d1", &f1_path, "sha_same", "SamePS"),
            make_rec("d2", &f2_path, "sha_same", "SamePS"),
            make_rec("d3", &f3_path, "sha_diff", "SamePS"),
        ])
        .unwrap();

        db.record_font_used("d1").unwrap();
        db.record_font_used("d1").unwrap();
        let rec_d1 = db.get_font_by_id("d1").unwrap().unwrap();
        assert_eq!(rec_d1.use_count, 2);
        assert!(rec_d1.last_used_at.is_some());

        let stats = db.get_stats().unwrap();
        assert_eq!(stats.recent_count, 1);
        assert_eq!(stats.free_commercial_count, 3);

        let audit = db.audit_library().unwrap();
        assert_eq!(audit.exact_duplicates.len(), 1);
        assert_eq!(audit.name_conflicts.len(), 1);
        assert_eq!(audit.reclaimable_bytes, 4096);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn manual_license_family_and_folder_options_persist_across_rescans() {
        let db = Database::open_in_memory().expect("mem db");
        let folder = db.add_folder("D:\\ClientFonts", Some("客户字体")).unwrap();

        let make_font = |id: &str, sha: &str, family: &str, sub: &str| FontRecord {
            id: id.into(),
            file_path: format!("D:\\ClientFonts\\{}.ttf", id),
            file_name: format!("{}.ttf", id),
            file_ext: "ttf".into(),
            file_size: 1024,
            file_sha256: sha.into(),
            source_type: "folder".into(),
            folder_id: Some(folder.id.clone()),
            display_name: format!("{} {}", family, sub),
            family_zh: Some(family.into()),
            family_en: family.into(),
            subfamily: sub.into(),
            postscript_name: format!("{}-{}", family, sub),
            full_name: format!("{} {}", family, sub),
            weight_class: 400,
            width_ratio: 0.0,
            is_italic: false,
            is_variable: false,
            variable_axes: vec![],
            detected_scripts: vec![],
            version: None,
            copyright: None,
            pinyin_full: "".into(),
            pinyin_initials: "".into(),
            is_installed: false,
            is_activated: false,
            is_favorite: false,
            tags: vec![],
            collection_ids: vec![],
            name_aliases: vec![],
            license_tier: "commercial_check".into(),
            license_manual: false,
            license_source: "auto".into(),
            license_note: None,
            license_expires_at: None,
            style_override: None,
            brand_override: None,
            script_override: None,
            use_count: 0,
            last_used_at: None,
            cloud_synced: false,
            cloud_key: None,
            preview_key: None,
            updated_at: 10,
            license_ref: None,
            system_font: None,
        };

        db.upsert_fonts_batch(&[
            make_font("fam_reg", "sha_reg", "AcmeSans", "Regular"),
            make_font("fam_bold", "sha_bold", "AcmeSans", "Bold"),
            make_font("other_1", "sha_other", "OtherFont", "Regular"),
        ])
        .unwrap();

        // Single + apply_to_family updates both AcmeSans weights with manual lock
        let updated = db
            .set_fonts_license(
                &["fam_reg".into()],
                "purchased",
                Some("2026 年度合同 #A1"),
                Some("2027-12-31"),
                true,
            )
            .unwrap();
        assert_eq!(updated, 2);

        let reg = db.get_font_by_id("fam_reg").unwrap().unwrap();
        let bold = db.get_font_by_id("fam_bold").unwrap().unwrap();
        assert_eq!(reg.license_tier, "purchased");
        assert!(reg.license_manual);
        assert_eq!(reg.license_note.as_deref(), Some("2026 年度合同 #A1"));
        assert_eq!(reg.license_expires_at.as_deref(), Some("2027-12-31"));
        assert_eq!(bold.license_tier, "purchased");
        assert!(bold.license_manual);

        // Rescan with license_manual=false must NOT clobber manually tagged fonts
        let rescan_reg = make_font("fam_reg", "sha_reg", "AcmeSans", "Regular");
        db.upsert_fonts_batch(&[rescan_reg]).unwrap();
        let reg_after = db.get_font_by_id("fam_reg").unwrap().unwrap();
        assert_eq!(reg_after.license_tier, "purchased");
        assert!(reg_after.license_manual);
        assert_eq!(reg_after.license_note.as_deref(), Some("2026 年度合同 #A1"));

        // Folder options update non-manual fonts while leaving manual ones untouched
        let updated_folder = db
            .set_folder_options(
                &folder.id,
                Some("客户已购商用字库"),
                Some(Some("free_commercial")),
                Some(false),
                true,
            )
            .unwrap();
        assert_eq!(updated_folder.name, "客户已购商用字库");
        assert_eq!(
            updated_folder.default_license_tier.as_deref(),
            Some("free_commercial")
        );
        assert!(!updated_folder.sync_to_cloud);

        // Blank remark resets to folder basename (across both Windows and Unix separators)
        let reset_folder = db
            .set_folder_options(&folder.id, Some("   "), None, None, false)
            .unwrap();
        assert_eq!(reset_folder.name, "ClientFonts");
        assert_eq!(folder_basename_from_path("D:\\ClientFonts\\"), "ClientFonts");
        assert_eq!(folder_basename_from_path("/home/user/UnixFonts/"), "UnixFonts");

        let other = db.get_font_by_id("other_1").unwrap().unwrap();
        assert_eq!(other.license_tier, "free_commercial");
        assert!(!other.license_manual);

        let bold_after = db.get_font_by_id("fam_bold").unwrap().unwrap();
        assert_eq!(bold_after.license_tier, "purchased");
    }

    #[test]
    fn renames_folder_font_file_preserving_metadata_and_blocking_system_or_collisions() {
        let db = Database::open_in_memory().expect("mem db");
        let tmp_dir = std::env::temp_dir().join(format!(
            "shibafont_rename_test_{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&tmp_dir).unwrap();

        let old_path = tmp_dir.join("12345_raw.ttf");
        let existing_path = tmp_dir.join("ExistingFont.ttf");
        std::fs::write(&old_path, b"FAKE_FONT_BYTES").unwrap();
        std::fs::write(&existing_path, b"OTHER_BYTES").unwrap();

        let folder_font = FontRecord {
            id: "folder_font_1".into(),
            file_path: old_path.to_string_lossy().to_string(),
            file_name: "12345_raw.ttf".into(),
            file_ext: "ttf".into(),
            file_size: 15,
            file_sha256: "sha_rename_1".into(),
            source_type: "folder".into(),
            folder_id: Some("f1".into()),
            display_name: "思源黑体".into(),
            family_zh: Some("思源黑体".into()),
            family_en: "Source Han Sans SC".into(),
            subfamily: "Bold".into(),
            postscript_name: "SourceHanSansSC-Bold".into(),
            full_name: "思源黑体 Bold".into(),
            weight_class: 700,
            width_ratio: 0.0,
            is_italic: false,
            is_variable: false,
            variable_axes: vec![],
            detected_scripts: vec![],
            version: None,
            copyright: None,
            pinyin_full: "siyuanheiti".into(),
            pinyin_initials: "syht".into(),
            is_installed: false,
            is_activated: false,
            is_favorite: true,
            tags: vec!["标题".into()],
            collection_ids: vec![],
            name_aliases: vec!["SourceHanSansSC-Bold".into()],
            license_tier: "open_source".into(),
            license_manual: true,
            license_source: "manual".into(),
            license_note: Some("OFL".into()),
            license_expires_at: None,
            style_override: None,
            brand_override: None,
            script_override: None,
            use_count: 3,
            last_used_at: None,
            cloud_synced: false,
            cloud_key: None,
            preview_key: None,
            updated_at: 100,
            license_ref: None,
            system_font: None,
        };
        let sys_font = FontRecord {
            id: "sys_font_1".into(),
            file_path: existing_path.to_string_lossy().to_string(),
            file_name: "ExistingFont.ttf".into(),
            source_type: "system".into(),
            is_installed: true,
            ..folder_font.clone()
        };
        db.upsert_fonts_batch(&[folder_font, sys_font]).unwrap();
        db.record_font_used("folder_font_1").unwrap();

        // System / installed fonts must be rejected
        let sys_err = db
            .rename_font_file("sys_font_1", "NewName", None)
            .expect_err("system font cannot be renamed");
        assert!(sys_err.contains("文件夹"));

        // Colliding filename must be rejected
        let dup_err = db
            .rename_font_file("folder_font_1", "ExistingFont.ttf", None)
            .expect_err("duplicate file must be rejected");
        assert!(dup_err.contains("已存在"));

        // Valid rename strips illegal chars & duplicate extension, preserves user metadata
        let renamed = db
            .rename_font_file("folder_font_1", "思源黑体:Bold.ttf", None)
            .expect("rename should succeed");
        assert_eq!(renamed.id, "folder_font_1");
        assert_eq!(renamed.file_name, "思源黑体-Bold.ttf");
        assert!(!old_path.exists());
        assert!(tmp_dir.join("思源黑体-Bold.ttf").is_file());
        assert!(renamed.is_favorite);
        assert_eq!(renamed.tags, vec!["标题".to_string()]);
        assert!(renamed.license_manual);
        assert_eq!(renamed.license_note.as_deref(), Some("OFL"));
        assert_eq!(renamed.use_count, 1);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn batch_curate_fonts_expands_family_and_resets_to_auto() {
        let db = Database::open_in_memory().expect("mem db");
        let folder = db.add_folder("D:\\NonCommercialFonts", Some("非商用库")).unwrap();

        let make_rec = |id: &str, fam_zh: &str, fam_en: &str, sub: &str| FontRecord {
            id: id.into(),
            file_path: format!("D:\\NonCommercialFonts\\{}.ttf", id),
            file_name: format!("{}.ttf", id),
            file_ext: "ttf".into(),
            file_size: 2048,
            file_sha256: format!("sha_{}", id),
            source_type: "folder".into(),
            folder_id: Some(folder.id.clone()),
            display_name: format!("{} {}", fam_zh, sub),
            family_zh: Some(fam_zh.into()),
            family_en: fam_en.into(),
            subfamily: sub.into(),
            postscript_name: format!("{}-{}", fam_en.replace(' ', ""), sub),
            full_name: format!("{} {}", fam_zh, sub),
            weight_class: 400,
            width_ratio: 0.0,
            is_italic: false,
            is_variable: false,
            variable_axes: vec![],
            detected_scripts: vec![],
            version: None,
            copyright: None,
            pinyin_full: "".into(),
            pinyin_initials: "".into(),
            is_installed: false,
            is_activated: false,
            is_favorite: false,
            tags: vec![],
            collection_ids: vec![],
            name_aliases: vec![],
            license_tier: "commercial_check".into(),
            license_manual: false,
            license_source: "auto".into(),
            license_note: None,
            license_expires_at: None,
            style_override: None,
            brand_override: None,
            script_override: None,
            use_count: 0,
            last_used_at: None,
            cloud_synced: false,
            cloud_key: None,
            preview_key: None,
            updated_at: 100,
            license_ref: None,
            system_font: None,
        };

        db.upsert_fonts_batch(&[
            make_rec("f1", "方正兰亭黑", "FZLanTingHei", "Regular"),
            make_rec("f2", "方正兰亭黑", "FZLanTingHei", "Bold"),
        ])
        .unwrap();

        let updated = db
            .batch_curate_fonts(&crate::models::BatchCurateRequest {
                font_ids: vec!["f1".into()],
                apply_to_family: true,
                license_tier: Some("restricted".into()),
                license_source: Some("manual".into()),
                license_note: Some("非商用，需方正授权".into()),
                style_override: Some("custom:现代黑体".into()),
                brand_override: Some("founder".into()),
                script_override: Some("zh_hans".into()),
                tags: Some(vec!["现代".into(), "正文".into()]),
                merge_tags: true,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(updated, 2);

        let f2 = db.get_font_by_id("f2").unwrap().unwrap();
        assert_eq!(f2.license_tier, "restricted");
        assert_eq!(f2.license_source, "manual");
        assert!(f2.license_manual);
        assert_eq!(f2.style_override.as_deref(), Some("custom:现代黑体"));
        assert_eq!(f2.brand_override.as_deref(), Some("founder"));
        assert_eq!(f2.script_override.as_deref(), Some("zh_hans"));
        assert_eq!(f2.tags, vec!["现代".to_string(), "正文".to_string()]);

        // Reset back to auto-detected license
        let reset_count = db
            .batch_curate_fonts(&crate::models::BatchCurateRequest {
                font_ids: vec!["f1".into()],
                apply_to_family: true,
                reset_license_to_auto: true,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(reset_count, 2);
        let f1_after = db.get_font_by_id("f1").unwrap().unwrap();
        assert_eq!(f1_after.license_tier, "restricted");
        assert_eq!(f1_after.license_source, "auto");
        assert!(!f1_after.license_manual);
        assert_eq!(f1_after.license_note, None);
    }

    #[test]
    fn sorts_by_width_ratio_and_filters_subfolders() {
        let db = Database::open_in_memory().expect("mem db");
        let tmp_dir = std::env::temp_dir().join(format!(
            "shibafont_subfolders_test_{}",
            uuid::Uuid::new_v4().simple()
        ));
        let sub_a = tmp_dir.join("手写体");
        let sub_b = tmp_dir.join("标题字");
        let sub_hidden = tmp_dir.join(".hidden");
        std::fs::create_dir_all(&sub_a).unwrap();
        std::fs::create_dir_all(&sub_b).unwrap();
        std::fs::create_dir_all(&sub_hidden).unwrap();

        let folder = db
            .add_folder(&tmp_dir.to_string_lossy(), Some("测试目录"))
            .unwrap();

        let mut narrow = unsync_test_font("w_narrow", &sub_a.join("narrow.ttf").to_string_lossy(), "s_n", "folder");
        narrow.folder_id = Some(folder.id.clone());
        narrow.width_ratio = 0.58;
        narrow.detected_scripts = vec!["zh_hans".into(), "zh_hant".into()];

        let mut wide = unsync_test_font("w_wide", &sub_b.join("wide.ttf").to_string_lossy(), "s_w", "folder");
        wide.folder_id = Some(folder.id.clone());
        wide.width_ratio = 1.32;
        wide.detected_scripts = vec!["en".into()];

        let mut unknown = unsync_test_font("w_zero", &tmp_dir.join("root.ttf").to_string_lossy(), "s_0", "folder");
        unknown.folder_id = Some(folder.id.clone());
        unknown.width_ratio = 0.0;

        db.upsert_fonts_batch(&[wide, unknown, narrow]).unwrap();

        // Width narrow -> wide puts positive narrow ratios first and unknown (0.0) last
        let narrow_first = db
            .query_fonts(&FontQuery {
                sort: Some("width_narrow".into()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(
            narrow_first.iter().map(|f| f.id.as_str()).collect::<Vec<_>>(),
            vec!["w_narrow", "w_wide", "w_zero"]
        );

        let wide_first = db
            .query_fonts(&FontQuery {
                sort: Some("width_wide".into()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(
            wide_first.iter().map(|f| f.id.as_str()).collect::<Vec<_>>(),
            vec!["w_wide", "w_narrow", "w_zero"]
        );

        // Detected scripts round-trip
        let got_narrow = db.get_font_by_id("w_narrow").unwrap().unwrap();
        assert_eq!(
            got_narrow.detected_scripts,
            vec!["zh_hans".to_string(), "zh_hant".to_string()]
        );

        // 1-level subfolders discovered, skipping dot directories
        let folders = db.list_folders().unwrap();
        assert_eq!(folders.len(), 1);
        assert_eq!(folders[0].subfolders.len(), 2);
        let sub_a_info = folders[0].subfolders.iter().find(|s| s.name == "手写体").unwrap();
        assert_eq!(sub_a_info.font_count, 1);

        // Query scoped to subfolder returns only fonts under that subfolder
        let scoped = db
            .query_fonts(&FontQuery {
                folder_id: Some(folder.id.clone()),
                folder_path_prefix: Some(sub_a.to_string_lossy().to_string()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(scoped.len(), 1);
        assert_eq!(scoped[0].id, "w_narrow");

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn updates_collection_name_and_color_and_preserves_count() {
        let db = Database::open_in_memory().expect("mem db");
        let f = unsync_test_font("col_f1", "C:\\fonts\\col_f1.ttf", "sha_col_f1", "folder");
        db.upsert_fonts_batch(&[f]).unwrap();

        let created = db.create_collection("PPT 常用", Some("#0ea5e9")).unwrap();
        assert_eq!(created.name, "PPT 常用");
        assert_eq!(created.color.as_deref(), Some("#0ea5e9"));

        db.toggle_font_collection("col_f1", &created.id, true).unwrap();

        let updated = db
            .update_collection(&created.id, "  客户项目 VI  ", Some("#f43f5e"))
            .unwrap();
        assert_eq!(updated.id, created.id);
        assert_eq!(updated.name, "客户项目 VI");
        assert_eq!(updated.color.as_deref(), Some("#f43f5e"));
        assert_eq!(updated.font_count, 1);

        let cleared = db.update_collection(&created.id, "无色分组", Some("  ")).unwrap();
        assert_eq!(cleared.name, "无色分组");
        assert_eq!(cleared.color, None);
        assert_eq!(cleared.font_count, 1);

        assert!(db.update_collection(&created.id, "   ", None).is_err());
        assert!(db.update_collection("missing-id", "Renamed", None).is_err());

        let c2 = db.create_collection("活动海报", None).unwrap();
        let c3 = db.create_collection("品牌规范", None).unwrap();
        // Custom reorder: c3, c2, created
        db.reorder_collections(&[c3.id.clone(), c2.id.clone(), created.id.clone()])
            .unwrap();
        let ordered = db.list_collections().unwrap();
        assert_eq!(
            ordered.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(),
            vec![c3.id.as_str(), c2.id.as_str(), created.id.as_str()]
        );

        // Pin `created` -> moves ahead of unpinned c3 & c2
        let pinned = db.set_collection_pinned(&created.id, true).unwrap();
        assert!(pinned.pinned);
        let after_pin = db.list_collections().unwrap();
        assert_eq!(
            after_pin.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(),
            vec![created.id.as_str(), c3.id.as_str(), c2.id.as_str()]
        );

        // Unpin `created` -> returns to its custom sort_order slot
        let unpinned = db.set_collection_pinned(&created.id, false).unwrap();
        assert!(!unpinned.pinned);
        let after_unpin = db.list_collections().unwrap();
        assert_eq!(
            after_unpin.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(),
            vec![c3.id.as_str(), c2.id.as_str(), created.id.as_str()]
        );
    }
}
