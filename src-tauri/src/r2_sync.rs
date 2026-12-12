use crate::activator::{install_font_for_user_with_options, SessionActivator};
use crate::db::{
    font_family_match_key, match_font_by_name, normalize_family_match_key, Database,
    LicenseEvidence,
};
use crate::models::{
    AppSettings, FontAxisInfo, FontInternalInfo, FontRecord, FontResolveItem, PackageFontsReport,
    PackagedFontFile, PublicCatalogConfig, PublishPreviewSummary, R2Config, ResolveFontsReport,
    SyncSummary, TaskProgressEvent, UnsyncSummary,
};
use crate::pinyin_index::build_pinyin_fields;
use crate::scanner::{
    extract_name_aliases_from_info, inspect_font_file_internals,
    inspect_font_file_internals_from_bytes,
};
use chrono::{DateTime, Utc};
use hmac::{Hmac, Mac};
use reqwest::header::{HeaderMap, HeaderValue, AUTHORIZATION, CONTENT_TYPE};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

type HmacSha256 = Hmac<Sha256>;

fn default_license_tier_r2() -> String {
    "commercial_check".to_string()
}

fn default_license_source_r2() -> String {
    "auto".to_string()
}

fn default_weight_class() -> i32 {
    400
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudManifestFont {
    pub sha256: String,
    #[serde(default)]
    pub cloud_key: String,
    #[serde(default)]
    pub file_name: String,
    #[serde(default)]
    pub file_ext: String,
    #[serde(default)]
    pub file_size: i64,
    pub display_name: String,
    #[serde(default)]
    pub family_zh: Option<String>,
    #[serde(default)]
    pub family_en: String,
    #[serde(default)]
    pub subfamily: String,
    #[serde(default)]
    pub postscript_name: String,
    #[serde(default)]
    pub full_name: String,
    #[serde(default = "default_weight_class")]
    pub weight_class: i32,
    #[serde(default, skip_serializing_if = "is_zero_f32")]
    pub width_ratio: f32,
    #[serde(default)]
    pub is_italic: bool,
    #[serde(default)]
    pub is_variable: bool,
    #[serde(default)]
    pub variable_axes: Vec<FontAxisInfo>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub detected_scripts: Vec<String>,
    #[serde(default)]
    pub name_aliases: Vec<String>,
    #[serde(default = "default_license_tier_r2")]
    pub license_tier: String,
    #[serde(default)]
    pub license_manual: bool,
    #[serde(default = "default_license_source_r2")]
    pub license_source: String,
    #[serde(default)]
    pub license_note: Option<String>,
    #[serde(default)]
    pub license_expires_at: Option<String>,
    #[serde(default)]
    pub style_override: Option<String>,
    #[serde(default)]
    pub brand_override: Option<String>,
    #[serde(default)]
    pub script_override: Option<String>,
    #[serde(default)]
    pub internal_info: Option<FontInternalInfo>,
    #[serde(default)]
    pub download_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_key: Option<String>,
    #[serde(default)]
    pub is_favorite: bool,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudManifest {
    #[serde(default = "default_manifest_version")]
    pub version: u32,
    #[serde(default)]
    pub slim: bool,
    #[serde(default)]
    pub updated_at: i64,
    #[serde(default)]
    pub public_base_url: Option<String>,
    #[serde(default)]
    pub fonts: Vec<CloudManifestFont>,
    /// Set in the public slim index only (see `PublicIndex::restricted_count`).
    #[serde(default, skip_serializing_if = "is_zero_usize")]
    pub restricted_count: usize,
}

fn default_manifest_version() -> u32 {
    2
}

fn normalize_prefix(prefix: &str) -> String {
    let trimmed = prefix.trim().trim_start_matches('/');
    if trimmed.is_empty() {
        "shibafont/".to_string()
    } else if trimmed.ends_with('/') {
        trimmed.to_string()
    } else {
        format!("{}/", trimmed)
    }
}

pub fn build_r2_font_key(prefix: &str, sha256: &str, ext: &str) -> String {
    let p = normalize_prefix(prefix);
    let shard = if sha256.len() >= 2 { &sha256[..2] } else { "00" };
    let clean_ext = ext.trim().trim_start_matches('.').to_ascii_lowercase();
    let final_ext = if clean_ext.is_empty() { "ttf" } else { &clean_ext };
    format!("{}fonts/{}/{}.{}", p, shard, sha256, final_ext)
}

pub fn build_r2_preview_key(prefix: &str, sha256: &str, ext: &str) -> String {
    let p = normalize_prefix(prefix);
    let shard = if sha256.len() >= 2 { &sha256[..2] } else { "00" };
    let clean_ext = ext.trim().trim_start_matches('.').to_ascii_lowercase();
    let final_ext = if clean_ext.is_empty() { "ttf" } else { &clean_ext };
    format!("{}previews/{}/{}.{}", p, shard, sha256, final_ext)
}

fn build_manifest_key(prefix: &str) -> String {
    format!("{}manifest.json", normalize_prefix(prefix))
}

pub fn build_public_index_key(prefix: &str) -> String {
    format!("{}public-index.json", normalize_prefix(prefix))
}

pub fn build_license_registry_key(prefix: &str) -> String {
    format!("{}license-registry.json", normalize_prefix(prefix))
}

pub fn build_preview_html_key(prefix: &str) -> String {
    format!("{}index.html", normalize_prefix(prefix))
}

pub fn build_cloud_preview_html() -> Vec<u8> {
    include_str!("r2_preview.html").as_bytes().to_vec()
}

fn is_default_weight(w: &i32) -> bool {
    *w == 400
}

fn is_zero_f32(v: &f32) -> bool {
    *v <= 0.0
}

fn is_default_free_commercial(tier: &str) -> bool {
    tier == "free_commercial"
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicIndexFont {
    pub sha256: String,
    pub cloud_key: String,
    pub file_name: String,
    pub file_ext: String,
    pub file_size: i64,
    pub display_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub family_zh: Option<String>,
    pub family_en: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub subfamily: String,
    pub postscript_name: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub full_name: String,
    #[serde(skip_serializing_if = "is_default_weight")]
    pub weight_class: i32,
    #[serde(skip_serializing_if = "is_zero_f32")]
    pub width_ratio: f32,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub is_italic: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub detected_scripts: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub name_aliases: Vec<String>,
    #[serde(skip_serializing_if = "is_default_free_commercial")]
    pub license_tier: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub license_note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub style_override: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub brand_override: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub script_override: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub download_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview_key: Option<String>,
    /// The author forbids embedding or redistribution (built-in license reference):
    /// public pages show the font but offer `get_url` instead of a download.
    #[serde(skip_serializing_if = "is_false")]
    pub download_blocked: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub get_url: Option<String>,
}

fn is_false(b: &bool) -> bool {
    !*b
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicIndex {
    pub version: u32,
    pub slim: bool,
    pub updated_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub public_base_url: Option<String>,
    pub fonts: Vec<PublicIndexFont>,
    /// Fonts in the owner's cloud that are not free for commercial use: public users
    /// only see this number, never the fonts.
    #[serde(skip_serializing_if = "is_zero_usize")]
    pub restricted_count: usize,
}

fn is_zero_usize(n: &usize) -> bool {
    *n == 0
}

#[cfg(test)]
pub fn build_public_slim_index_bytes(
    fonts: &[CloudManifestFont],
    updated_at: i64,
    public_base_url: Option<String>,
) -> Result<Vec<u8>, String> {
    build_public_slim_index_bytes_with_restricted(fonts, updated_at, public_base_url, 0)
}

/// Fonts a public-catalog client may show, and how many it must keep hidden.
/// A slim index already lists only free fonts (and omits the tier of free_commercial
/// entries), so only a full manifest is filtered here.
fn public_visible_fonts(manifest: &CloudManifest) -> (Vec<CloudManifestFont>, usize) {
    if manifest.slim {
        return (manifest.fonts.clone(), manifest.restricted_count);
    }
    let (free, hidden) = split_public_index_fonts(&manifest.fonts, &HashSet::new());
    (free, manifest.restricted_count + hidden)
}

/// Splits manifest fonts into what the public index may list (free for commercial use)
/// and the number of the rest, which public users only see as a count.
pub fn split_public_index_fonts(
    fonts: &[CloudManifestFont],
    exclude_shas: &HashSet<String>,
) -> (Vec<CloudManifestFont>, usize) {
    let mut free = Vec::new();
    let mut restricted = 0usize;
    for f in fonts {
        if exclude_shas.contains(&f.sha256) {
            continue;
        }
        if is_free_commercial_tier(&f.license_tier) {
            free.push(f.clone());
        } else {
            restricted += 1;
        }
    }
    (free, restricted)
}

pub fn build_public_slim_index_bytes_with_restricted(
    fonts: &[CloudManifestFont],
    updated_at: i64,
    public_base_url: Option<String>,
    restricted_count: usize,
) -> Result<Vec<u8>, String> {
    let mut slim_fonts = Vec::with_capacity(fonts.len());
    for f in fonts {
        let mut combined_aliases = f.name_aliases.clone();
        if let Some(ref info) = f.internal_info {
            combined_aliases.extend(extract_name_aliases_from_info(info, &[]));
        }
        let merged = merge_aliases(combined_aliases, &[]);

        // Deduplicate against primary fields since public_manifest_entry_to_record re-merges them
        let mut primary_lower = HashSet::new();
        for p in [
            f.display_name.as_str(),
            f.family_en.as_str(),
            f.postscript_name.as_str(),
            f.full_name.as_str(),
            f.family_zh.as_deref().unwrap_or(""),
        ] {
            let trimmed = p.trim();
            if !trimmed.is_empty() {
                primary_lower.insert(trimmed.to_lowercase());
            }
        }
        let extra_aliases: Vec<String> = merged
            .into_iter()
            .filter(|a| !primary_lower.contains(&a.to_lowercase()))
            .collect();

        let clean_zh = f
            .family_zh
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string());

        let norm_tier = if f.license_tier == "open_source" {
            "open_source".to_string()
        } else {
            "free_commercial".to_string()
        };
        let blocked_ref = cloud_font_to_placeholder(f)
            .license_ref
            .filter(|r| r.download_blocked);

        slim_fonts.push(PublicIndexFont {
            sha256: f.sha256.clone(),
            cloud_key: f.cloud_key.clone(),
            file_name: f.file_name.clone(),
            file_ext: f.file_ext.clone(),
            file_size: f.file_size,
            display_name: f.display_name.clone(),
            family_zh: clean_zh,
            family_en: f.family_en.clone(),
            subfamily: if f.subfamily == "Regular" {
                String::new()
            } else {
                f.subfamily.clone()
            },
            postscript_name: f.postscript_name.clone(),
            full_name: if f.full_name.eq_ignore_ascii_case(&f.family_en) {
                String::new()
            } else {
                f.full_name.clone()
            },
            weight_class: f.weight_class,
            width_ratio: f.width_ratio,
            is_italic: f.is_italic,
            detected_scripts: f.detected_scripts.clone(),
            name_aliases: extra_aliases,
            license_tier: norm_tier,
            license_note: f
                .license_note
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string()),
            style_override: f
                .style_override
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty() && crate::db::is_valid_style_category(s))
                .map(|s| s.to_string()),
            brand_override: f
                .brand_override
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string()),
            script_override: f
                .script_override
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string()),
            tags: if f.license_manual || f.license_source == "manual" || f.license_source == "folder" {
                f.tags
                    .iter()
                    .map(|t| t.trim().to_string())
                    .filter(|t| !t.is_empty())
                    .collect()
            } else {
                Vec::new()
            },
            download_url: f
                .download_url
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string()),
            preview_key: f
                .preview_key
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string()),
            download_blocked: blocked_ref.is_some(),
            get_url: blocked_ref.map(|r| r.get_url),
        });
    }

    let clean_base = public_base_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());

    let index = PublicIndex {
        version: 3,
        slim: true,
        updated_at,
        public_base_url: clean_base,
        fonts: slim_fonts,
        restricted_count,
    };
    serde_json::to_vec(&index).map_err(|e| e.to_string())
}

fn format_index_bytes(len: usize) -> String {
    if len >= 1024 * 1024 {
        format!("{:.2} MB", (len as f64) / (1024.0 * 1024.0))
    } else {
        format!("{} KB", ((len + 1023) / 1024).max(1))
    }
}

pub fn build_r2_meta_key(prefix: &str, sha256: &str) -> String {
    let p = normalize_prefix(prefix);
    let shard = if sha256.len() >= 2 { &sha256[..2] } else { "00" };
    format!("{}meta/{}/{}.json", p, shard, sha256)
}

fn merge_aliases(primary: Vec<String>, extras: &[&str]) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for raw in primary.into_iter().chain(extras.iter().map(|s| s.to_string())) {
        let trimmed = raw.trim().to_string();
        if trimmed.is_empty() {
            continue;
        }
        if seen.insert(trimmed.to_lowercase()) {
            out.push(trimmed);
        }
    }
    out
}

fn build_cloud_manifest_font(
    db: &Database,
    font: &FontRecord,
    cloud_key: String,
    bytes_opt: Option<&[u8]>,
) -> CloudManifestFont {
    let internal_info = bytes_opt
        .and_then(|b| inspect_font_file_internals_from_bytes(font, b).ok())
        .or_else(|| db.get_font_internal_info_cached(&font.id).ok().flatten())
        .or_else(|| inspect_font_file_internals(font).ok());

    let mut extras: Vec<&str> = vec![
        font.display_name.as_str(),
        font.family_en.as_str(),
        font.full_name.as_str(),
        font.postscript_name.as_str(),
    ];
    if let Some(zh) = font.family_zh.as_deref() {
        extras.push(zh);
    }

    let name_aliases = if let Some(ref info) = internal_info {
        let merged = merge_aliases(
            font.name_aliases
                .iter()
                .cloned()
                .chain(extract_name_aliases_from_info(info, &[]))
                .collect(),
            &extras,
        );
        let _ = db.save_font_internal_info(&font.id, info, &merged);
        merged
    } else {
        merge_aliases(font.name_aliases.clone(), &extras)
    };

    let variable_axes = if !font.variable_axes.is_empty() {
        font.variable_axes.clone()
    } else if let Some(ref info) = internal_info {
        info.axes.clone()
    } else {
        Vec::new()
    };
    let is_variable = font.is_variable
        || internal_info.as_ref().map(|i| i.is_variable).unwrap_or(false)
        || !variable_axes.is_empty();

    CloudManifestFont {
        sha256: font.file_sha256.clone(),
        cloud_key,
        file_name: font.file_name.clone(),
        file_ext: font.file_ext.clone(),
        file_size: font.file_size,
        display_name: font.display_name.clone(),
        family_zh: font.family_zh.clone(),
        family_en: font.family_en.clone(),
        subfamily: font.subfamily.clone(),
        postscript_name: font.postscript_name.clone(),
        full_name: font.full_name.clone(),
        weight_class: font.weight_class,
        width_ratio: font.width_ratio,
        is_italic: font.is_italic,
        is_variable,
        variable_axes,
        detected_scripts: font.detected_scripts.clone(),
        name_aliases,
        license_tier: font.license_tier.clone(),
        license_manual: font.license_manual,
        license_source: font.license_source.clone(),
        license_note: font.license_note.clone(),
        license_expires_at: font.license_expires_at.clone(),
        style_override: font.style_override.clone(),
        brand_override: font.brand_override.clone(),
        script_override: font.script_override.clone(),
        internal_info,
        download_url: None,
        preview_key: font.preview_key.clone(),
        is_favorite: font.is_favorite,
        tags: font.tags.clone(),
        updated_at: font.updated_at,
    }
}

fn cloud_font_to_placeholder(cf: &CloudManifestFont) -> FontRecord {
    let mut rec = cloud_font_to_placeholder_record(cf);
    rec.license_ref = crate::license_reference::summary_for(&rec);
    rec.system_font = crate::system_fonts::summary_for(&rec);
    rec
}

fn cloud_font_to_placeholder_record(cf: &CloudManifestFont) -> FontRecord {
    let mut extras: Vec<&str> = vec![
        cf.display_name.as_str(),
        cf.family_en.as_str(),
        cf.full_name.as_str(),
        cf.postscript_name.as_str(),
    ];
    if let Some(zh) = cf.family_zh.as_deref() {
        extras.push(zh);
    }
    let from_info = cf
        .internal_info
        .as_ref()
        .map(|info| extract_name_aliases_from_info(info, &[]))
        .unwrap_or_default();
    let name_aliases = merge_aliases(
        cf.name_aliases.iter().cloned().chain(from_info).collect(),
        &extras,
    );
    let mut py_inputs: Vec<&str> = extras;
    for a in &name_aliases {
        py_inputs.push(a.as_str());
    }
    let (py_full, py_init) = build_pinyin_fields(&py_inputs);

    let variable_axes = if !cf.variable_axes.is_empty() {
        cf.variable_axes.clone()
    } else {
        cf.internal_info
            .as_ref()
            .map(|i| i.axes.clone())
            .unwrap_or_default()
    };
    let is_variable = cf.is_variable
        || cf.internal_info.as_ref().map(|i| i.is_variable).unwrap_or(false)
        || !variable_axes.is_empty();

    FontRecord {
        id: format!("cloud_{}", &cf.sha256[..cf.sha256.len().min(18)]),
        file_path: format!("cloud://{}", cf.cloud_key),
        file_name: cf.file_name.clone(),
        file_ext: cf.file_ext.clone(),
        file_size: cf.file_size,
        file_sha256: cf.sha256.clone(),
        source_type: "cloud".to_string(),
        folder_id: None,
        display_name: cf.display_name.clone(),
        family_zh: cf.family_zh.clone(),
        family_en: cf.family_en.clone(),
        subfamily: cf.subfamily.clone(),
        postscript_name: cf.postscript_name.clone(),
        full_name: cf.full_name.clone(),
        weight_class: cf.weight_class,
        width_ratio: cf.width_ratio,
        is_italic: cf.is_italic,
        is_variable,
        variable_axes,
        detected_scripts: cf.detected_scripts.clone(),
        version: None,
        copyright: None,
        pinyin_full: py_full,
        pinyin_initials: py_init,
        is_installed: false,
        is_activated: false,
        is_favorite: cf.is_favorite,
        tags: cf.tags.clone(),
        collection_ids: Vec::new(),
        name_aliases,
        license_tier: cf.license_tier.clone(),
        license_manual: cf.license_manual,
        license_source: if cf.license_manual {
            "manual".to_string()
        } else if cf.license_source.trim().is_empty() {
            "auto".to_string()
        } else {
            cf.license_source.clone()
        },
        license_note: cf.license_note.clone(),
        license_expires_at: cf.license_expires_at.clone(),
        style_override: cf
            .style_override
            .as_deref()
            .filter(|s| crate::db::is_valid_style_category(s))
            .map(|s| s.to_string()),
        brand_override: cf.brand_override.clone(),
        script_override: cf.script_override.clone(),
        use_count: 0,
        last_used_at: None,
        cloud_synced: true,
        cloud_key: Some(cf.cloud_key.clone()),
        preview_key: cf.preview_key.clone(),
        updated_at: cf.updated_at,
        license_ref: None,
        system_font: None,
    }
}

const PUBLIC_CACHE_TTL_SECS: u64 = 600;

pub fn is_free_commercial_tier(tier: &str) -> bool {
    tier == "open_source" || tier == "free_commercial"
}

fn norm_opt_str(val: &Option<String>) -> Option<&str> {
    val.as_deref().map(str::trim).filter(|s| !s.is_empty())
}

/// Merge a local manifest entry into a remote manifest entry.
/// Returns `true` if the remote entry's license fields changed (so callers can refresh sidecar metadata).
fn merge_local_into_remote_entry(
    remote: &mut CloudManifestFont,
    local: &CloudManifestFont,
) -> bool {
    remote.is_favorite |= local.is_favorite;
    for t in &local.tags {
        if !remote.tags.contains(t) {
            remote.tags.push(t.clone());
        }
    }
    remote.name_aliases = merge_aliases(
        remote
            .name_aliases
            .iter()
            .cloned()
            .chain(local.name_aliases.iter().cloned())
            .collect(),
        &[],
    );
    remote.is_variable |= local.is_variable;
    if local.width_ratio > 0.0 && (remote.width_ratio <= 0.0 || local.updated_at >= remote.updated_at) {
        remote.width_ratio = local.width_ratio;
    }
    if !local.detected_scripts.is_empty()
        && (remote.detected_scripts.is_empty() || local.updated_at >= remote.updated_at)
    {
        remote.detected_scripts = local.detected_scripts.clone();
    }
    if remote.variable_axes.is_empty() && !local.variable_axes.is_empty() {
        remote.variable_axes = local.variable_axes.clone();
    }
    if remote.internal_info.is_none() && local.internal_info.is_some() {
        remote.internal_info = local.internal_info.clone();
    }
    if remote.preview_key.is_none() && local.preview_key.is_some() {
        remote.preview_key = local.preview_key.clone();
    }
    if local.style_override.is_some() {
        remote.style_override = local.style_override.clone();
    }
    if local.brand_override.is_some() {
        remote.brand_override = local.brand_override.clone();
    }
    if local.script_override.is_some() {
        remote.script_override = local.script_override.clone();
    }

    // Resolve license BEFORE updating `remote.updated_at` so timestamp comparison uses original remote time.
    let local_wins_license = (local.license_manual && !remote.license_manual)
        || (local.license_manual == remote.license_manual && local.updated_at >= remote.updated_at);
    let mut license_changed = false;
    if local_wins_license {
        let differs = remote.license_tier != local.license_tier
            || remote.license_manual != local.license_manual
            || remote.license_source != local.license_source
            || norm_opt_str(&remote.license_note) != norm_opt_str(&local.license_note)
            || norm_opt_str(&remote.license_expires_at) != norm_opt_str(&local.license_expires_at);
        if differs {
            remote.license_tier = local.license_tier.clone();
            remote.license_manual = local.license_manual;
            remote.license_source = local.license_source.clone();
            remote.license_note = local.license_note.clone();
            remote.license_expires_at = local.license_expires_at.clone();
            license_changed = true;
        }
    }

    remote.updated_at = remote.updated_at.max(local.updated_at);
    license_changed
}

fn apply_remote_licenses_to_local(
    db: &Database,
    remote_fonts: &[CloudManifestFont],
) -> Result<usize, String> {
    let updates: Vec<(String, String, bool, Option<String>, Option<String>, i64)> = remote_fonts
        .iter()
        .map(|f| {
            (
                f.sha256.clone(),
                f.license_tier.clone(),
                f.license_manual,
                f.license_note.clone(),
                f.license_expires_at.clone(),
                f.updated_at,
            )
        })
        .collect();
    db.sync_licenses_from_cloud(&updates)
}

pub fn is_private_cloud_configured(settings: &AppSettings) -> bool {
    if settings.sync_mode == "cloud_api" {
        !settings.cloud_api.worker_url.trim().is_empty()
    } else {
        validate_r2(&settings.r2).is_ok()
    }
}

fn normalize_http_base(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
        Some(trimmed.to_string())
    } else {
        None
    }
}

pub fn effective_public_catalog_base_url(cfg: &PublicCatalogConfig) -> Option<String> {
    if !cfg.enabled {
        return None;
    }
    normalize_http_base(&cfg.base_url)
}

pub fn build_public_object_url(base_url: &str, object_key: &str) -> Result<String, String> {
    let clean_base = normalize_http_base(base_url)
        .ok_or_else(|| "公开只读地址必须以 https:// 或 http:// 开头".to_string())?;
    let clean_key = object_key.trim().trim_start_matches('/');
    if clean_key.is_empty() || clean_key.contains("..") || clean_key.contains("://") {
        return Err("无效的云端字体路径".to_string());
    }
    let encoded = encode_s3_path(clean_key);
    Ok(format!("{}/{}", clean_base, encoded))
}

pub fn resolve_public_manifest_candidates_and_asset_base(
    base_url: &str,
    prefix: &str,
) -> Result<(Vec<String>, String), String> {
    let clean_base = normalize_http_base(base_url)
        .ok_or_else(|| "公开只读地址必须以 https:// 或 http:// 开头".to_string())?;
    let lower = clean_base.to_ascii_lowercase();
    if lower.ends_with(".json") {
        let slim_suffix = format!("/{}", build_public_index_key(prefix).to_ascii_lowercase());
        let manifest_suffix = format!("/{}", build_manifest_key(prefix).to_ascii_lowercase());
        let asset_base = if lower.ends_with(&slim_suffix) {
            clean_base[..clean_base.len() - slim_suffix.len()]
                .trim_end_matches('/')
                .to_string()
        } else if lower.ends_with(&manifest_suffix) {
            clean_base[..clean_base.len() - manifest_suffix.len()]
                .trim_end_matches('/')
                .to_string()
        } else if let Some((parent, _)) = clean_base.rsplit_once('/') {
            parent.to_string()
        } else {
            clean_base.clone()
        };
        Ok((vec![clean_base], asset_base))
    } else {
        let slim_url = build_public_object_url(&clean_base, &build_public_index_key(prefix))?;
        let full_url = build_public_object_url(&clean_base, &build_manifest_key(prefix))?;
        Ok((vec![slim_url, full_url], clean_base))
    }
}

pub fn resolve_public_manifest_and_asset_base(
    base_url: &str,
    prefix: &str,
) -> Result<(String, String), String> {
    let (mut candidates, asset_base) =
        resolve_public_manifest_candidates_and_asset_base(base_url, prefix)?;
    let primary = candidates
        .drain(..)
        .next()
        .ok_or_else(|| "无效的公开只读地址".to_string())?;
    Ok((primary, asset_base))
}

pub fn resolve_public_font_download_url(
    entry: &CloudManifestFont,
    asset_base: &str,
    manifest_base_override: Option<&str>,
    prefix: &str,
) -> Result<String, String> {
    if let Some(ref direct) = entry.download_url {
        if let Some(clean_direct) = normalize_http_base(direct) {
            return Ok(clean_direct);
        }
    }
    let effective_base = manifest_base_override
        .and_then(normalize_http_base)
        .unwrap_or_else(|| asset_base.to_string());
    let key = if !entry.cloud_key.trim().is_empty() {
        entry.cloud_key.trim().to_string()
    } else {
        build_r2_font_key(prefix, &entry.sha256, &entry.file_ext)
    };
    build_public_object_url(&effective_base, &key)
}

fn parse_public_manifest_bytes(bytes: &[u8]) -> Result<CloudManifest, String> {
    if let Ok(manifest) = serde_json::from_slice::<CloudManifest>(bytes) {
        return Ok(manifest);
    }
    if let Ok(fonts) = serde_json::from_slice::<Vec<CloudManifestFont>>(bytes) {
        return Ok(CloudManifest {
            version: 2,
            slim: false,
            updated_at: 0,
            public_base_url: None,
            fonts,
            restricted_count: 0,
        });
    }
    Err("无法解析官方只读 JSON 索引格式（需包含 fonts 数组或字体列表）".to_string())
}

fn public_manifest_entry_to_record(cf: &CloudManifestFont) -> FontRecord {
    let mut rec = cloud_font_to_placeholder(cf);
    let short_sha = &cf.sha256[..cf.sha256.len().min(18)];
    let clean_key = cf.cloud_key.trim_start_matches('/');
    rec.id = format!("pub_{}", short_sha);
    rec.file_path = if clean_key.is_empty() {
        format!("cloud://public/{}", cf.sha256)
    } else {
        format!("cloud://public/{}", clean_key)
    };
    rec.source_type = "public".to_string();
    rec.cloud_synced = false;
    rec.cloud_key = if clean_key.is_empty() {
        None
    } else {
        Some(cf.cloud_key.clone())
    };
    rec.license_tier = if cf.license_tier == "open_source" {
        "open_source".to_string()
    } else {
        "free_commercial".to_string()
    };
    rec.license_source = "registry".to_string();
    rec.license_manual = false;
    rec.license_ref = crate::license_reference::summary_for(&rec);
    rec.system_font = crate::system_fonts::summary_for(&rec);
    rec
}

/// Persist the public cloud font catalog into SQLite (`source_type = "public"`)
/// so shared cloud fonts appear in "Cloud Fonts" & search, while preserving cached local files
/// and any active/favorite/tag state on re-sync.
pub fn sync_public_catalog_into_db(
    db: &Database,
    entries: &[CloudManifestFont],
) -> Result<usize, String> {
    let existing = db.get_all_fonts()?;
    let mut non_public_shas: HashSet<String> = HashSet::new();
    let mut existing_public_by_id: HashMap<String, FontRecord> = HashMap::new();
    for f in existing {
        if f.source_type == "public" {
            existing_public_by_id.insert(f.id.clone(), f);
        } else if !f.file_sha256.trim().is_empty() {
            non_public_shas.insert(f.file_sha256.clone());
        }
    }

    let mut active_public_ids: HashSet<String> = HashSet::new();
    let mut to_upsert: Vec<FontRecord> = Vec::with_capacity(entries.len());

    for cf in entries {
        if cf.sha256.trim().is_empty() || non_public_shas.contains(&cf.sha256) {
            continue;
        }
        let mut rec = public_manifest_entry_to_record(cf);
        active_public_ids.insert(rec.id.clone());

        if let Some(prev) = existing_public_by_id.get(&rec.id) {
            if !prev.file_path.starts_with("cloud://") {
                if Path::new(&prev.file_path).is_file() {
                    rec.file_path = prev.file_path.clone();
                } else {
                    // Stale cached path was removed externally; drop old row to avoid id PK mismatch on upsert
                    let _ = db.delete_font_entry(&prev.id, false);
                }
            }
            rec.is_activated = prev.is_activated;
            rec.is_favorite = prev.is_favorite;
            for t in &prev.tags {
                if !rec.tags.iter().any(|x| x == t) {
                    rec.tags.push(t.clone());
                }
            }
            rec.use_count = prev.use_count;
            rec.last_used_at = prev.last_used_at;
        }

        to_upsert.push(rec);
    }

    if !to_upsert.is_empty() {
        db.upsert_fonts_batch(&to_upsert)?;
    }
    let _ = db.prune_stale_public_fonts(&active_public_ids)?;
    Ok(to_upsert.len())
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct PublicCatalogCacheMeta {
    url: String,
    etag: Option<String>,
    last_modified: Option<String>,
}

enum PublicManifestFetch {
    NotModified,
    Updated {
        manifest: CloudManifest,
        bytes: Vec<u8>,
        is_slim: bool,
        meta: PublicCatalogCacheMeta,
    },
}

fn read_public_cache_meta(meta_path: &Path) -> Option<PublicCatalogCacheMeta> {
    let raw = std::fs::read(meta_path).ok()?;
    serde_json::from_slice::<PublicCatalogCacheMeta>(&raw).ok()
}

fn build_r2_etag_scope(cfg: &R2Config, manifest_key: &str) -> String {
    format!(
        "{}/{}",
        cfg.bucket.trim(),
        manifest_key.trim_start_matches('/')
    )
}

fn read_cached_r2_manifest_etag(data_dir: &Path, scope: &str) -> Option<String> {
    let raw = std::fs::read_to_string(data_dir.join("r2-manifest-etag.txt")).ok()?;
    let mut lines = raw.lines();
    let saved_scope = lines.next()?.trim();
    let saved_etag = lines.next()?.trim();
    if saved_scope == scope && !saved_etag.is_empty() {
        Some(saved_etag.to_string())
    } else {
        None
    }
}

fn write_cached_r2_manifest_etag(data_dir: &Path, scope: &str, etag: &str) {
    let clean = etag.trim();
    if clean.is_empty() {
        return;
    }
    let _ = std::fs::create_dir_all(data_dir);
    let _ = std::fs::write(
        data_dir.join("r2-manifest-etag.txt"),
        format!("{}\n{}", scope, clean),
    );
}

async fn fetch_public_manifest_conditional(
    client: &reqwest::Client,
    candidates: &[String],
    cached_meta: Option<&PublicCatalogCacheMeta>,
) -> Result<PublicManifestFetch, String> {
    let mut ordered: Vec<(String, bool)> = Vec::with_capacity(candidates.len());
    if let Some(meta) = cached_meta {
        if candidates.iter().any(|u| u == &meta.url) {
            ordered.push((meta.url.clone(), true));
        }
    }
    for url in candidates {
        if !ordered.iter().any(|(u, _)| u == url) {
            ordered.push((url.clone(), false));
        }
    }

    let mut last_err = String::from("连接官方只读字库失败");
    for (url, use_meta) in ordered {
        let mut req = client.get(&url);
        if use_meta {
            if let Some(meta) = cached_meta {
                if let Some(ref etag) = meta.etag {
                    req = req.header(reqwest::header::IF_NONE_MATCH, etag.as_str());
                }
                if let Some(ref lm) = meta.last_modified {
                    req = req.header(reqwest::header::IF_MODIFIED_SINCE, lm.as_str());
                }
            }
        }
        match req.send().await {
            Ok(resp) if resp.status() == reqwest::StatusCode::NOT_MODIFIED => {
                return Ok(PublicManifestFetch::NotModified);
            }
            Ok(resp) if resp.status().is_success() => {
                let etag = resp
                    .headers()
                    .get(reqwest::header::ETAG)
                    .and_then(|v| v.to_str().ok())
                    .map(|s| s.to_string());
                let last_modified = resp
                    .headers()
                    .get(reqwest::header::LAST_MODIFIED)
                    .and_then(|v| v.to_str().ok())
                    .map(|s| s.to_string());
                let bytes = resp.bytes().await.map_err(|e| e.to_string())?.to_vec();
                let parsed = parse_public_manifest_bytes(&bytes)?;
                let is_slim =
                    parsed.slim || url.to_ascii_lowercase().ends_with("public-index.json");
                return Ok(PublicManifestFetch::Updated {
                    manifest: parsed,
                    bytes,
                    is_slim,
                    meta: PublicCatalogCacheMeta {
                        url,
                        etag,
                        last_modified,
                    },
                });
            }
            Ok(resp) => {
                last_err = format!("拉取官方 JSON 索引失败: HTTP {}", resp.status());
            }
            Err(e) => {
                last_err = format!("连接官方只读字库失败: {}", e);
            }
        }
    }
    Err(last_err)
}

async fn fetch_public_manifest_from_candidates(
    client: &reqwest::Client,
    candidates: &[String],
) -> Result<(CloudManifest, Vec<u8>, bool), String> {
    match fetch_public_manifest_conditional(client, candidates, None).await? {
        PublicManifestFetch::Updated {
            manifest,
            bytes,
            is_slim,
            ..
        } => Ok((manifest, bytes, is_slim)),
        PublicManifestFetch::NotModified => Err("意外收到 304 响应".to_string()),
    }
}

async fn load_public_json_manifest_with_meta(
    db: &Database,
    cfg: &PublicCatalogConfig,
    force_refresh: bool,
) -> Result<(CloudManifest, String, usize, bool), String> {
    let (candidates, asset_base) =
        resolve_public_manifest_candidates_and_asset_base(&cfg.base_url, &cfg.prefix)?;
    let cache_path = db.data_dir.join("public-catalog-cache.json");
    let meta_path = db.data_dir.join("public-catalog-cache.meta.json");

    let cached_data = std::fs::read(&cache_path).ok().and_then(|bytes| {
        parse_public_manifest_bytes(&bytes)
            .ok()
            .map(|parsed| (parsed, bytes))
    });

    if !force_refresh {
        if let Some((parsed, bytes)) = cached_data.as_ref() {
            if let Ok(meta) = std::fs::metadata(&cache_path) {
                if let Ok(modified) = meta.modified() {
                    if let Ok(age) = modified.elapsed() {
                        if age.as_secs() <= PUBLIC_CACHE_TTL_SECS {
                            let is_slim = parsed.slim;
                            return Ok((parsed.clone(), asset_base, bytes.len(), is_slim));
                        }
                    }
                }
            }
        }
    }

    let cached_meta = if cached_data.is_some() {
        read_public_cache_meta(&meta_path)
    } else {
        None
    };

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;

    match fetch_public_manifest_conditional(&client, &candidates, cached_meta.as_ref()).await {
        Ok(PublicManifestFetch::NotModified) => {
            if let Some((parsed, bytes)) = cached_data {
                if let Ok(f) = std::fs::OpenOptions::new().write(true).open(&cache_path) {
                    let _ = f.set_modified(std::time::SystemTime::now());
                }
                let is_slim = parsed.slim;
                return Ok((parsed, asset_base, bytes.len(), is_slim));
            }
            Err("本地公共字库缓存损坏".to_string())
        }
        Ok(PublicManifestFetch::Updated {
            manifest,
            bytes,
            is_slim,
            meta,
        }) => {
            let len = bytes.len();
            let _ = tokio::fs::create_dir_all(&db.data_dir).await;
            let _ = tokio::fs::write(&cache_path, &bytes).await;
            if let Ok(meta_bytes) = serde_json::to_vec(&meta) {
                let _ = tokio::fs::write(&meta_path, &meta_bytes).await;
            }
            Ok((manifest, asset_base, len, is_slim))
        }
        Err(err_msg) => {
            if let Some((parsed, bytes)) = cached_data {
                let is_slim = parsed.slim;
                return Ok((parsed, asset_base, bytes.len(), is_slim));
            }
            Err(err_msg)
        }
    }
}

async fn load_public_json_manifest(
    db: &Database,
    cfg: &PublicCatalogConfig,
    force_refresh: bool,
) -> Result<(CloudManifest, String), String> {
    let (parsed, asset_base, _, _) =
        load_public_json_manifest_with_meta(db, cfg, force_refresh).await?;
    Ok((parsed, asset_base))
}

pub async fn test_public_catalog_connection(cfg: &PublicCatalogConfig) -> Result<String, String> {
    let base = normalize_http_base(&cfg.base_url)
        .ok_or_else(|| "请先填写以 https:// 或 http:// 开头的官方只读地址".to_string())?;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;

    if cfg.mode == "api" {
        let resp = client
            .get(format!("{}/v1/health", base))
            .send()
            .await
            .map_err(|e| format!("连接只读 API 失败: {}", e))?;
        if !resp.status().is_success() {
            return Err(format!("只读 API 返回 HTTP {}", resp.status()));
        }
        return Ok("官方只读 Resolve API 连接成功（按需缺字匹配与打包可用）".to_string());
    }

    let (candidates, _) = resolve_public_manifest_candidates_and_asset_base(&base, &cfg.prefix)?;
    let (manifest, bytes, is_slim) =
        fetch_public_manifest_from_candidates(&client, &candidates).await?;
    let kind_label = if is_slim {
        "精简索引 (public-index.json)"
    } else {
        "完整索引 (manifest.json)"
    };
    Ok(format!(
        "官方只读{}连接成功，共收录 {} 款免费商用字体（体积 {}，按需匹配与打包可用）",
        kind_label,
        manifest.fonts.len(),
        format_index_bytes(bytes.len())
    ))
}

pub async fn refresh_public_catalog_cache(
    db: &Database,
    settings: &AppSettings,
) -> Result<String, String> {
    if !settings.public_catalog.enabled {
        return Err("官方免费商用字库按需源当前处于关闭状态".to_string());
    }
    let _ = normalize_http_base(&settings.public_catalog.base_url)
        .ok_or_else(|| "请先填写官方只读字库地址".to_string())?;
    if settings.public_catalog.mode == "api" {
        return test_public_catalog_connection(&settings.public_catalog).await;
    }
    let (manifest, _, byte_len, is_slim) =
        load_public_json_manifest_with_meta(db, &settings.public_catalog, true).await?;
    let (visible_fonts, hidden_count) = public_visible_fonts(&manifest);
    let synced_count = sync_public_catalog_into_db(db, &visible_fonts)?;
    let _ = db.set_meta("public_restricted_count", &hidden_count.to_string());
    let mut registry_recognized = 0usize;
    if let Ok(Some(registry)) =
        load_public_license_registry(db, &settings.public_catalog, true).await
    {
        if let Ok(cnt) = apply_license_registry_to_db(db, &registry) {
            registry_recognized = cnt;
        }
    }
    let kind_label = if is_slim {
        "精简索引"
    } else {
        "完整索引"
    };
    let registry_hint = if registry_recognized > 0 {
        format!("，已识别本地字体 {} 款版权/分类", registry_recognized)
    } else {
        String::new()
    };
    Ok(format!(
        "已同步云端共享字库（{}）：共 {} 款，已收录至「云端字库」{} 款（体积 {}）{}",
        kind_label,
        manifest.fonts.len(),
        synced_count,
        format_index_bytes(byte_len),
        registry_hint
    ))
}

struct PublicResolvedMatch {
    font: FontRecord,
    matched_by: String,
    download_url: String,
    internal_info: Option<FontInternalInfo>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PublicApiResolveMatch {
    requested_name: String,
    found: bool,
    #[serde(default)]
    matched_by: Option<String>,
    #[serde(default)]
    download_path: Option<String>,
    #[serde(default)]
    download_url: Option<String>,
    #[serde(default)]
    font: Option<CloudManifestFont>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PublicApiResolveResponse {
    #[serde(default)]
    matches: Vec<PublicApiResolveMatch>,
}

async fn resolve_names_from_public_source(
    db: &Database,
    settings: &AppSettings,
    missing_names: &[String],
    force_refresh: bool,
) -> HashMap<String, PublicResolvedMatch> {
    let mut resolved = HashMap::new();
    if missing_names.is_empty() {
        return resolved;
    }
    let Some(base) = effective_public_catalog_base_url(&settings.public_catalog) else {
        return resolved;
    };

    if settings.public_catalog.mode == "api" {
        let Ok(client) = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(20))
            .build()
        else {
            return resolved;
        };
        let Ok(resp) = client
            .post(format!("{}/v1/fonts/resolve", base))
            .json(&serde_json::json!({ "names": missing_names }))
            .send()
            .await
        else {
            return resolved;
        };
        if !resp.status().is_success() {
            return resolved;
        }
        let Ok(body) = resp.json::<PublicApiResolveResponse>().await else {
            return resolved;
        };
        for item in body.matches {
            if !item.found {
                continue;
            }
            let Some(cf) = item.font else {
                continue;
            };
            let download_url = item
                .download_url
                .as_deref()
                .and_then(normalize_http_base)
                .or_else(|| {
                    cf.download_url
                        .as_deref()
                        .and_then(normalize_http_base)
                })
                .unwrap_or_else(|| {
                    if let Some(ref dp) = item.download_path {
                        format!("{}/{}", base, dp.trim_start_matches('/'))
                    } else {
                        format!("{}/v1/fonts/{}", base, cf.sha256)
                    }
                });
            let font = public_manifest_entry_to_record(&cf);
            let matched_by = format!(
                "官方免费字库 · {}",
                item.matched_by.unwrap_or_else(|| "API 匹配".to_string())
            );
            resolved.insert(
                item.requested_name.to_lowercase(),
                PublicResolvedMatch {
                    font,
                    matched_by,
                    download_url,
                    internal_info: cf.internal_info,
                },
            );
        }
        return resolved;
    }

    let Ok((manifest, asset_base)) =
        load_public_json_manifest(db, &settings.public_catalog, force_refresh).await
    else {
        return resolved;
    };

    let mut public_records = Vec::with_capacity(manifest.fonts.len());
    let mut url_by_id: HashMap<String, String> = HashMap::with_capacity(manifest.fonts.len());
    let mut info_by_id: HashMap<String, FontInternalInfo> = HashMap::new();
    for cf in manifest
        .fonts
        .iter()
        .filter(|cf| manifest.slim || is_free_commercial_tier(&cf.license_tier))
    {
        if let Ok(dl_url) = resolve_public_font_download_url(
            cf,
            &asset_base,
            manifest.public_base_url.as_deref(),
            &settings.public_catalog.prefix,
        ) {
            let rec = public_manifest_entry_to_record(cf);
            url_by_id.insert(rec.id.clone(), dl_url);
            if let Some(ref info) = cf.internal_info {
                info_by_id.insert(rec.id.clone(), info.clone());
            }
            public_records.push(rec);
        }
    }

    for req_name in missing_names {
        if let Some((font, matched_by)) = match_font_by_name(&public_records, req_name) {
            if let Some(dl_url) = url_by_id.get(&font.id) {
                let info = info_by_id.get(&font.id).cloned();
                resolved.insert(
                    req_name.to_lowercase(),
                    PublicResolvedMatch {
                        font,
                        matched_by: format!("官方免费字库 · {}", matched_by),
                        download_url: dl_url.clone(),
                        internal_info: info,
                    },
                );
            }
        }
    }

    resolved
}

/// Checks whether raw bytes start with a recognized font container magic header.
pub fn is_valid_font_bytes(bytes: &[u8]) -> bool {
    if bytes.len() < 12 {
        return false;
    }
    matches!(
        &bytes[..4],
        b"\x00\x01\x00\x00" | b"OTTO" | b"true" | b"typ1" | b"ttcf" | b"wOFF" | b"wOF2"
    )
}

/// Checks whether a cached font file exists and starts with a recognized font magic header.
pub fn is_valid_cached_font_file(path: &Path) -> bool {
    let Ok(mut f) = std::fs::File::open(path) else {
        return false;
    };
    let mut header = [0u8; 12];
    std::io::Read::read_exact(&mut f, &mut header).is_ok() && is_valid_font_bytes(&header)
}

/// Returns true if a cloud/public font record needs to be downloaded (or re-downloaded because
/// its `cloud-cache` file is missing or corrupted).
pub fn cloud_font_needs_download(font: &FontRecord) -> bool {
    if font.file_path.starts_with("cloud://") {
        return true;
    }
    if !(font.cloud_synced || font.source_type == "public") {
        return false;
    }
    let path = Path::new(&font.file_path);
    if !path.is_file() {
        return true;
    }
    let norm = crate::db::normalize_dir_path_key(&font.file_path);
    norm.contains("/cloud-cache/") && !is_valid_cached_font_file(path)
}

async fn write_validated_font_cache(dest: &Path, bytes: &[u8]) -> Result<(), String> {
    if !is_valid_font_bytes(bytes) {
        return Err("下载的字体文件无效或已损坏（非合法字体格式）".to_string());
    }
    let tmp_name = format!(
        ".{}.{}.tmp",
        dest.file_name().and_then(|n| n.to_str()).unwrap_or("font"),
        std::process::id()
    );
    let tmp_path = dest
        .parent()
        .map(|p| p.join(&tmp_name))
        .unwrap_or_else(|| std::path::PathBuf::from(&tmp_name));
    tokio::fs::write(&tmp_path, bytes)
        .await
        .map_err(|e| e.to_string())?;
    if tokio::fs::rename(&tmp_path, dest).await.is_err() {
        let _ = tokio::fs::remove_file(&tmp_path).await;
        tokio::fs::write(dest, bytes)
            .await
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

async fn download_public_font_to_cache(
    db: &Database,
    font: &FontRecord,
    download_url: &str,
) -> Result<String, String> {
    // Public-catalog users never get files whose authors forbid embedding/redistribution.
    crate::license_reference::ensure_download_allowed(font)?;
    let clean_url = normalize_http_base(download_url)
        .ok_or_else(|| "无效的官方字体下载地址".to_string())?;
    let cache_dir = db.data_dir.join("cloud-cache");
    tokio::fs::create_dir_all(&cache_dir)
        .await
        .map_err(|e| e.to_string())?;
    let safe_sha = if font.file_sha256.trim().is_empty() {
        font.id.trim_start_matches("pub_")
    } else {
        &font.file_sha256[..font.file_sha256.len().min(16)]
    };
    let clean_ext = font.file_ext.trim().trim_start_matches('.');
    let final_ext = if clean_ext.is_empty() { "ttf" } else { clean_ext };
    let dest = cache_dir.join(format!("{}.{}", safe_sha, final_ext));
    if dest.is_file() {
        if is_valid_cached_font_file(&dest) {
            return Ok(dest.to_string_lossy().to_string());
        }
        let _ = std::fs::remove_file(&dest);
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .get(&clean_url)
        .send()
        .await
        .map_err(|e| format!("下载官方免费字体失败: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("下载官方免费字体失败: HTTP {}", resp.status()));
    }
    let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
    write_validated_font_cache(&dest, &bytes).await?;
    Ok(dest.to_string_lossy().to_string())
}

fn validate_r2(cfg: &R2Config) -> Result<(), String> {
    if cfg.endpoint.trim().is_empty()
        || cfg.bucket.trim().is_empty()
        || cfg.access_key_id.trim().is_empty()
        || cfg.secret_access_key.trim().is_empty()
    {
        return Err("请先填写完整的 R2 Endpoint、Bucket、Access Key ID 与 Secret Access Key".to_string());
    }
    Ok(())
}

/// Sign an S3 / Cloudflare R2 request using AWS Signature Version 4 (region = "auto").
pub fn sign_s3_v4_headers(
    method: &str,
    endpoint: &str,
    bucket: &str,
    object_key: &str,
    query: &str,
    access_key: &str,
    secret_key: &str,
    payload: &[u8],
    content_type: Option<&str>,
    now: DateTime<Utc>,
) -> Result<(String, HeaderMap), String> {
    let clean_endpoint = endpoint.trim().trim_end_matches('/');
    let host = clean_endpoint
        .strip_prefix("https://")
        .or_else(|| clean_endpoint.strip_prefix("http://"))
        .unwrap_or(clean_endpoint)
        .split('/')
        .next()
        .ok_or_else(|| "无效的 R2 Endpoint".to_string())?;

    let clean_key = object_key.trim_start_matches('/');
    let encoded_key = encode_s3_path(clean_key);
    let canonical_uri = if encoded_key.is_empty() {
        format!("/{}", bucket.trim())
    } else {
        format!("/{}/{}", bucket.trim(), encoded_key)
    };
    let url = if query.is_empty() {
        format!("{}{}", clean_endpoint, canonical_uri)
    } else {
        format!("{}{}?{}", clean_endpoint, canonical_uri, query)
    };

    let amz_date = now.format("%Y%m%dT%H%M%SZ").to_string();
    let date_stamp = now.format("%Y%m%d").to_string();
    let payload_hash = hex::encode(Sha256::digest(payload));

    let mut headers_map: BTreeMap<String, String> = BTreeMap::new();
    headers_map.insert("host".to_string(), host.to_string());
    headers_map.insert("x-amz-content-sha256".to_string(), payload_hash.clone());
    headers_map.insert("x-amz-date".to_string(), amz_date.clone());
    if let Some(ct) = content_type {
        headers_map.insert("content-type".to_string(), ct.to_string());
    }

    let mut canonical_headers = String::new();
    let mut signed_headers_list = Vec::new();
    for (k, v) in &headers_map {
        canonical_headers.push_str(k);
        canonical_headers.push(':');
        canonical_headers.push_str(v.trim());
        canonical_headers.push('\n');
        signed_headers_list.push(k.as_str());
    }
    let signed_headers = signed_headers_list.join(";");

    let canonical_request = format!(
        "{}\n{}\n{}\n{}\n{}\n{}",
        method.to_ascii_uppercase(),
        canonical_uri,
        query,
        canonical_headers,
        signed_headers,
        payload_hash
    );

    let scope = format!("{}/auto/s3/aws4_request", date_stamp);
    let string_to_sign = format!(
        "AWS4-HMAC-SHA256\n{}\n{}\n{}",
        amz_date,
        scope,
        hex::encode(Sha256::digest(canonical_request.as_bytes()))
    );

    let k_date = hmac_sha256(format!("AWS4{}", secret_key).as_bytes(), date_stamp.as_bytes())?;
    let k_region = hmac_sha256(&k_date, b"auto")?;
    let k_service = hmac_sha256(&k_region, b"s3")?;
    let k_signing = hmac_sha256(&k_service, b"aws4_request")?;
    let signature = hex::encode(hmac_sha256(&k_signing, string_to_sign.as_bytes())?);

    let auth_header = format!(
        "AWS4-HMAC-SHA256 Credential={}/{}, SignedHeaders={}, Signature={}",
        access_key, scope, signed_headers, signature
    );

    let mut req_headers = HeaderMap::new();
    req_headers.insert(
        "x-amz-date",
        HeaderValue::from_str(&amz_date).map_err(|e| e.to_string())?,
    );
    req_headers.insert(
        "x-amz-content-sha256",
        HeaderValue::from_str(&payload_hash).map_err(|e| e.to_string())?,
    );
    req_headers.insert(
        AUTHORIZATION,
        HeaderValue::from_str(&auth_header).map_err(|e| e.to_string())?,
    );
    if let Some(ct) = content_type {
        req_headers.insert(
            CONTENT_TYPE,
            HeaderValue::from_str(ct).map_err(|e| e.to_string())?,
        );
    }

    Ok((url, req_headers))
}

fn hmac_sha256(key: &[u8], data: &[u8]) -> Result<Vec<u8>, String> {
    let mut mac = HmacSha256::new_from_slice(key).map_err(|e| e.to_string())?;
    mac.update(data);
    Ok(mac.finalize().into_bytes().to_vec())
}

fn encode_s3_path(path: &str) -> String {
    path.split('/')
        .map(encode_uri_component)
        .collect::<Vec<_>>()
        .join("/")
}

fn encode_uri_component(s: &str) -> String {
    let mut out = String::new();
    for b in s.as_bytes() {
        let ch = *b as char;
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' || ch == '.' || ch == '~' {
            out.push(ch);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

pub async fn test_connection(settings: &AppSettings) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;

    if settings.sync_mode == "cloud_api" {
        let base = settings.cloud_api.worker_url.trim().trim_end_matches('/');
        if base.is_empty() {
            return Err("请先填写 Cloudflare Workers API URL".to_string());
        }
        let mut req = client.get(format!("{}/v1/health", base));
        if !settings.cloud_api.token.trim().is_empty() {
            req = req.bearer_auth(settings.cloud_api.token.trim());
        }
        let resp = req.send().await.map_err(|e| format!("连接失败: {}", e))?;
        if !resp.status().is_success() {
            return Err(format!("Workers API 返回 HTTP {}", resp.status()));
        }
        return Ok("Cloudflare Workers 同步接口连接成功".to_string());
    }

    validate_r2(&settings.r2)?;
    let (url, headers) = sign_s3_v4_headers(
        "HEAD",
        &settings.r2.endpoint,
        &settings.r2.bucket,
        "",
        "",
        settings.r2.access_key_id.trim(),
        settings.r2.secret_access_key.trim(),
        b"",
        None,
        Utc::now(),
    )?;
    let resp = client
        .head(&url)
        .headers(headers)
        .send()
        .await
        .map_err(|e| format!("R2 连接失败: {}", e))?;

    if resp.status().is_success() || resp.status().as_u16() == 404 {
        Ok(format!("R2 存储桶「{}」连接成功", settings.r2.bucket))
    } else {
        Err(format!("R2 校验失败: HTTP {}", resp.status()))
    }
}

fn metadata_only_folder_ids(db: &Database) -> HashSet<String> {
    db.list_folders()
        .unwrap_or_default()
        .into_iter()
        .filter(|f| f.metadata_only)
        .map(|f| f.id)
        .collect()
}

fn is_font_in_metadata_only_folder(db: &Database, font: &FontRecord) -> bool {
    let Some(ref fid) = font.folder_id else {
        return false;
    };
    metadata_only_folder_ids(db).contains(fid)
}

pub async fn upload_single_font(
    db: &Database,
    settings: &AppSettings,
    font: &FontRecord,
) -> Result<String, String> {
    if font.source_type == "public" {
        return Err("官方免费商用字库为只读源，不支持上传".to_string());
    }
    if is_font_in_metadata_only_folder(db, font) {
        return Err(format!(
            "「{}」所属目录已设为「仅上传识别指纹」，已拦截上传字体文件本体",
            font.display_name
        ));
    }
    if !is_private_cloud_configured(settings) {
        return Err("官方免费字库为只读，无法上传。如需备份个人字体，请先在「设置 → 云端同步」中配置您自己的 R2 或 Workers 存储".to_string());
    }
    if settings.r2.only_free_commercial && !is_free_commercial_tier(&font.license_tier) {
        return Err(format!(
            "已开启「仅上传开源/免费商用字体」安全锁，已拦截「{}」（当前授权：{}）",
            font.display_name, font.license_tier
        ));
    }
    let path = Path::new(&font.file_path);
    if !path.is_file() {
        return Err("本地字体文件不存在，无法上传".to_string());
    }
    let bytes = tokio::fs::read(path)
        .await
        .map_err(|e| format!("读取字体失败: {}", e))?;

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;

    if settings.sync_mode == "cloud_api" {
        let base = settings.cloud_api.worker_url.trim().trim_end_matches('/');
        if base.is_empty() {
            return Err("请先配置 Workers API URL".to_string());
        }
        let manifest_entry = build_cloud_manifest_font(
            db,
            font,
            build_r2_font_key("shibafont/", &font.file_sha256, &font.file_ext),
            Some(&bytes),
        );
        let url = format!("{}/v1/fonts/{}", base, font.file_sha256);
        let mut req = client
            .put(&url)
            .header(CONTENT_TYPE, "application/octet-stream")
            .header("x-font-ext", &font.file_ext)
            .body(bytes);
        if !settings.cloud_api.token.trim().is_empty() {
            req = req.bearer_auth(settings.cloud_api.token.trim());
        }
        let resp = req.send().await.map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("Workers 上传失败: HTTP {}", resp.status()));
        }

        // Also push full internal JSON index to Workers D1 immediately
        let mut push_req = client
            .post(format!("{}/v1/sync/push", base))
            .json(&serde_json::json!({ "fonts": [manifest_entry] }));
        if !settings.cloud_api.token.trim().is_empty() {
            push_req = push_req.bearer_auth(settings.cloud_api.token.trim());
        }
        let _ = push_req.send().await;

        let key = build_r2_font_key("shibafont/", &font.file_sha256, &font.file_ext);
        db.mark_font_cloud_synced(&font.id, &key, None)?;
        return Ok(key);
    }

    validate_r2(&settings.r2)?;
    let key = build_r2_font_key(&settings.r2.prefix, &font.file_sha256, &font.file_ext);
    let mut manifest_entry = build_cloud_manifest_font(db, font, key.clone(), Some(&bytes));

    // Check if object already exists in R2 (SHA-256 deduplication)
    let (head_url, head_headers) = sign_s3_v4_headers(
        "HEAD",
        &settings.r2.endpoint,
        &settings.r2.bucket,
        &key,
        "",
        settings.r2.access_key_id.trim(),
        settings.r2.secret_access_key.trim(),
        b"",
        None,
        Utc::now(),
    )?;
    let mut already_uploaded = false;
    if let Ok(head_resp) = client.head(&head_url).headers(head_headers).send().await {
        if head_resp.status().is_success() {
            already_uploaded = true;
        }
    }

    if !already_uploaded {
        let (put_url, put_headers) = sign_s3_v4_headers(
            "PUT",
            &settings.r2.endpoint,
            &settings.r2.bucket,
            &key,
            "",
            settings.r2.access_key_id.trim(),
            settings.r2.secret_access_key.trim(),
            &bytes,
            Some("application/octet-stream"),
            Utc::now(),
        )?;
        let resp = client
            .put(&put_url)
            .headers(put_headers)
            .body(bytes.clone())
            .send()
            .await
            .map_err(|e| format!("上传 R2 失败: {}", e))?;

        if !resp.status().is_success() {
            let code = resp.status();
            let body = resp.text().await.unwrap_or_default();
            return Err(format!("R2 PUT 失败 (HTTP {}): {}", code, body));
        }
    }

    if let Some(pk) = ensure_r2_preview_uploaded(&client, &settings.r2, font, &bytes).await {
        manifest_entry.preview_key = Some(pk.clone());
        let _ = db.set_font_preview_key(&font.id, &pk);
    }

    // Upload lightweight JSON internal metadata sidecar for cloud indexing
    let meta_key = build_r2_meta_key(&settings.r2.prefix, &font.file_sha256);
    if let Ok(meta_bytes) = serde_json::to_vec(&manifest_entry) {
        if let Ok((meta_url, meta_headers)) = sign_s3_v4_headers(
            "PUT",
            &settings.r2.endpoint,
            &settings.r2.bucket,
            &meta_key,
            "",
            settings.r2.access_key_id.trim(),
            settings.r2.secret_access_key.trim(),
            &meta_bytes,
            Some("application/json"),
            Utc::now(),
        ) {
            let _ = client.put(&meta_url).headers(meta_headers).body(meta_bytes).send().await;
        }
    }

    db.mark_font_cloud_synced(&font.id, &key, None)?;
    Ok(key)
}

pub async fn download_font_from_cloud(
    db: &Database,
    settings: &AppSettings,
    font: &FontRecord,
) -> Result<String, String> {
    let is_public = font.source_type == "public" || font.file_path.starts_with("cloud://public/");
    if is_public {
        crate::license_reference::ensure_download_allowed(font)?;
        let base = normalize_http_base(&settings.public_catalog.base_url)
            .ok_or_else(|| "未配置官方只读字库公开地址，无法下载该字体".to_string())?;
        let dl_url = if settings.public_catalog.mode == "api" {
            format!("{}/v1/fonts/{}", base, font.file_sha256)
        } else {
            let (_, asset_base) =
                resolve_public_manifest_and_asset_base(&base, &settings.public_catalog.prefix)?;
            let key = font
                .cloud_key
                .as_deref()
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .or_else(|| font.file_path.strip_prefix("cloud://public/"))
                .map(|s| s.to_string())
                .unwrap_or_else(|| {
                    build_r2_font_key(
                        &settings.public_catalog.prefix,
                        &font.file_sha256,
                        &font.file_ext,
                    )
                });
            build_public_object_url(&asset_base, &key)?
        };
        let dest_str = download_public_font_to_cache(db, font, &dl_url).await?;
        db.mark_font_public_downloaded(&font.id, &dest_str)?;
        return Ok(dest_str);
    }

    let cache_dir = db.data_dir.join("cloud-cache");
    tokio::fs::create_dir_all(&cache_dir)
        .await
        .map_err(|e| e.to_string())?;
    let safe_name = format!(
        "{}.{}",
        &font.file_sha256[..font.file_sha256.len().min(16)],
        if font.file_ext.is_empty() { "ttf" } else { &font.file_ext }
    );
    let dest = cache_dir.join(safe_name);

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;

    let bytes = if settings.sync_mode == "cloud_api" {
        let base = settings.cloud_api.worker_url.trim().trim_end_matches('/');
        if base.is_empty() {
            return Err("请先配置 Workers API URL".to_string());
        }
        let mut req = client.get(format!("{}/v1/fonts/{}", base, font.file_sha256));
        if !settings.cloud_api.token.trim().is_empty() {
            req = req.bearer_auth(settings.cloud_api.token.trim());
        }
        let resp = req.send().await.map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("下载失败: HTTP {}", resp.status()));
        }
        resp.bytes().await.map_err(|e| e.to_string())?.to_vec()
    } else {
        validate_r2(&settings.r2)?;
        let key = font
            .cloud_key
            .clone()
            .unwrap_or_else(|| build_r2_font_key(&settings.r2.prefix, &font.file_sha256, &font.file_ext));
        let (url, headers) = sign_s3_v4_headers(
            "GET",
            &settings.r2.endpoint,
            &settings.r2.bucket,
            &key,
            "",
            settings.r2.access_key_id.trim(),
            settings.r2.secret_access_key.trim(),
            b"",
            None,
            Utc::now(),
        )?;
        let resp = client
            .get(&url)
            .headers(headers)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("R2 下载失败: HTTP {}", resp.status()));
        }
        resp.bytes().await.map_err(|e| e.to_string())?.to_vec()
    };

    write_validated_font_cache(&dest, &bytes).await?;
    let dest_str = dest.to_string_lossy().to_string();
    let key = font
        .cloud_key
        .clone()
        .unwrap_or_else(|| build_r2_font_key(&settings.r2.prefix, &font.file_sha256, &font.file_ext));
    db.mark_font_cloud_synced(&font.id, &key, Some(&dest_str))?;
    Ok(dest_str)
}

async fn ensure_r2_preview_uploaded(
    client: &reqwest::Client,
    r2: &R2Config,
    font: &FontRecord,
    font_bytes: &[u8],
) -> Option<String> {
    if font_bytes.len() <= crate::font_subset::MIN_SIZE_FOR_PREVIEW_SUBSET {
        return None;
    }
    let bytes_owned = font_bytes.to_vec();
    let extra_text = crate::font_subset::build_preview_extra_text(
        &font.display_name,
        font.family_zh.as_deref(),
        &font.family_en,
        &font.subfamily,
    );
    let subset_res = tokio::task::spawn_blocking(move || {
        crate::font_subset::maybe_build_preview_subset(&bytes_owned, &extra_text)
    })
    .await
    .ok()
    .flatten()?;

    let (subset_bytes, ext, mime) = subset_res;
    let preview_key = build_r2_preview_key(&r2.prefix, &font.file_sha256, ext);

    if let Ok((head_url, head_headers)) = sign_s3_v4_headers(
        "HEAD",
        &r2.endpoint,
        &r2.bucket,
        &preview_key,
        "",
        r2.access_key_id.trim(),
        r2.secret_access_key.trim(),
        b"",
        None,
        Utc::now(),
    ) {
        if let Ok(head_resp) = client.head(&head_url).headers(head_headers).send().await {
            if head_resp.status().is_success() {
                return Some(preview_key);
            }
        }
    }

    let (put_url, put_headers) = sign_s3_v4_headers(
        "PUT",
        &r2.endpoint,
        &r2.bucket,
        &preview_key,
        "",
        r2.access_key_id.trim(),
        r2.secret_access_key.trim(),
        &subset_bytes,
        Some(mime),
        Utc::now(),
    )
    .ok()?;

    let resp = client
        .put(&put_url)
        .headers(put_headers)
        .body(subset_bytes)
        .send()
        .await
        .ok()?;

    if resp.status().is_success() {
        Some(preview_key)
    } else {
        None
    }
}

pub async fn download_preview_subset_to_cache(
    db: &Database,
    settings: &AppSettings,
    font: &FontRecord,
) -> Result<String, String> {
    let preview_key = font
        .preview_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "该字体暂无云端预览子集".to_string())?;

    let cache_dir = db.data_dir.join("cloud-preview-cache");
    tokio::fs::create_dir_all(&cache_dir)
        .await
        .map_err(|e| e.to_string())?;

    let safe_sha = if font.file_sha256.trim().is_empty() {
        font.id.trim_start_matches("pub_")
    } else {
        &font.file_sha256[..font.file_sha256.len().min(16)]
    };
    let ext = Path::new(preview_key)
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .filter(|s| s == "otf" || s == "ttf")
        .unwrap_or_else(|| "ttf".to_string());
    let dest = cache_dir.join(format!("{}.{}", safe_sha, ext));

    if dest.is_file() {
        if let Ok(meta) = std::fs::metadata(&dest) {
            if meta.len() > 0 {
                return Ok(dest.to_string_lossy().to_string());
            }
        }
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;

    let is_public =
        font.source_type == "public" || font.file_path.starts_with("cloud://public/");
    let bytes = if is_public {
        let base = normalize_http_base(&settings.public_catalog.base_url)
            .ok_or_else(|| "未配置官方只读字库公开地址".to_string())?;
        let dl_url = if preview_key.starts_with("http://") || preview_key.starts_with("https://") {
            preview_key.to_string()
        } else {
            let (_, asset_base) =
                resolve_public_manifest_and_asset_base(&base, &settings.public_catalog.prefix)?;
            build_public_object_url(&asset_base, preview_key)?
        };
        let resp = client
            .get(&dl_url)
            .send()
            .await
            .map_err(|e| format!("下载云端预览子集失败: {}", e))?;
        if !resp.status().is_success() {
            return Err(format!("下载云端预览子集失败: HTTP {}", resp.status()));
        }
        resp.bytes().await.map_err(|e| e.to_string())?.to_vec()
    } else {
        if settings.sync_mode != "r2_s3" {
            return Err("当前同步模式不支持 R2 预览子集直连下载".to_string());
        }
        validate_r2(&settings.r2)?;
        let (url, headers) = sign_s3_v4_headers(
            "GET",
            &settings.r2.endpoint,
            &settings.r2.bucket,
            preview_key,
            "",
            settings.r2.access_key_id.trim(),
            settings.r2.secret_access_key.trim(),
            b"",
            None,
            Utc::now(),
        )?;
        let resp = client
            .get(&url)
            .headers(headers)
            .send()
            .await
            .map_err(|e| format!("R2 预览子集下载失败: {}", e))?;
        if !resp.status().is_success() {
            return Err(format!("R2 预览子集下载失败: HTTP {}", resp.status()));
        }
        resp.bytes().await.map_err(|e| e.to_string())?.to_vec()
    };

    let tmp_dest = cache_dir.join(format!("{}.{}.tmp", safe_sha, uuid::Uuid::new_v4().simple()));
    tokio::fs::write(&tmp_dest, &bytes)
        .await
        .map_err(|e| e.to_string())?;
    if tokio::fs::rename(&tmp_dest, &dest).await.is_err() {
        let _ = tokio::fs::remove_file(&tmp_dest).await;
        if !dest.is_file() {
            tokio::fs::write(&dest, &bytes)
                .await
                .map_err(|e| e.to_string())?;
        }
    }
    Ok(dest.to_string_lossy().to_string())
}

#[allow(dead_code)]
pub async fn sync_all(
    db: &Database,
    settings: &AppSettings,
    include_system: bool,
) -> Result<SyncSummary, String> {
    let cancel = Arc::new(AtomicBool::new(false));
    sync_all_with_progress(db, settings, include_system, cancel, |_| {}).await
}

pub async fn sync_all_with_progress<F>(
    db: &Database,
    settings: &AppSettings,
    include_system: bool,
    cancel: Arc<AtomicBool>,
    on_progress: F,
) -> Result<SyncSummary, String>
where
    F: Fn(TaskProgressEvent) + Send + Sync,
{
    if settings.sync_mode == "cloud_api" {
        refresh_local_exclusions_from_remote(db, settings).await;
        return sync_via_cloud_api(db, settings, include_system, &cancel, &on_progress).await;
    }
    refresh_local_exclusions_from_remote(db, settings).await;
    sync_via_r2_direct(db, settings, include_system, &cancel, &on_progress).await
}

fn collect_upload_candidates<'a>(
    db: &Database,
    local_fonts: &'a [FontRecord],
    settings: &AppSettings,
    include_system: bool,
) -> Result<Vec<&'a FontRecord>, String> {
    let disabled_folders: HashSet<String> = db
        .list_folders()?
        .into_iter()
        .filter(|folder| !folder.sync_to_cloud || folder.metadata_only)
        .map(|folder| folder.id)
        .collect();
    let excluded_shas: HashSet<String> = db
        .list_cloud_excluded_shas()
        .unwrap_or_default()
        .into_iter()
        .collect();

    Ok(local_fonts
        .iter()
        .filter(|f| {
            if f.source_type == "cloud" || f.source_type == "public" {
                return false;
            }
            if excluded_shas.contains(&f.file_sha256) {
                return false;
            }
            if f.source_type == "system" && !include_system && !f.is_favorite {
                return false;
            }
            if let Some(ref fid) = f.folder_id {
                if disabled_folders.contains(fid) {
                    return false;
                }
            }
            if settings.r2.only_free_commercial && !is_free_commercial_tier(&f.license_tier) {
                return false;
            }
            true
        })
        .collect())
}

async fn wait_cancelled(cancel: &AtomicBool) {
    while !cancel.load(Ordering::SeqCst) {
        tokio::time::sleep(std::time::Duration::from_millis(15)).await;
    }
}

fn emit_sync_cancelled<F>(on_progress: &F, current: usize, total: usize)
where
    F: Fn(TaskProgressEvent),
{
    on_progress(TaskProgressEvent {
        kind: "sync".to_string(),
        phase: "cancelled".to_string(),
        current,
        total,
        current_item: String::new(),
        done: true,
        cancelled: true,
    });
}

#[derive(Debug, Clone)]
enum ManifestBase {
    Etag(String),
    Absent,
    Unknown,
}

fn empty_cloud_manifest() -> CloudManifest {
    CloudManifest {
        version: 2,
        slim: false,
        updated_at: 0,
        public_base_url: None,
        fonts: Vec::new(),
        restricted_count: 0,
    }
}

/// Fetch the manifest together with the precondition to use for a later guarded write.
/// Returns `None` content when it could not be read/parsed (caller should fall back).
async fn fetch_manifest_for_merge(
    client: &reqwest::Client,
    cfg: &R2Config,
    manifest_key: &str,
) -> (Option<CloudManifest>, ManifestBase) {
    match get_r2_object_with_etag(client, cfg, manifest_key).await {
        Ok(Some((bytes, etag))) => match serde_json::from_slice::<CloudManifest>(&bytes) {
            Ok(m) => (
                Some(m),
                etag.map(ManifestBase::Etag).unwrap_or(ManifestBase::Unknown),
            ),
            Err(_) => (None, ManifestBase::Unknown),
        },
        Ok(None) => (Some(empty_cloud_manifest()), ManifestBase::Absent),
        Err(_) => (None, ManifestBase::Unknown),
    }
}

/// Merge local cloud-synced fonts into a remote manifest snapshot. Excluded fingerprints are dropped.
/// Returns the merged map and the SHA-256 set whose license fields changed.
fn merge_local_fonts_into_manifest(
    db: &Database,
    settings: &AppSettings,
    local: &[FontRecord],
    excluded: &HashSet<String>,
    remote: CloudManifest,
) -> (HashMap<String, CloudManifestFont>, HashSet<String>) {
    let mut by_sha: HashMap<String, CloudManifestFont> = HashMap::new();
    for rf in remote.fonts {
        if excluded.contains(&rf.sha256) {
            continue;
        }
        by_sha.insert(rf.sha256.clone(), rf);
    }
    let mut changed: HashSet<String> = HashSet::new();
    for lf in local {
        if lf.source_type == "public" || excluded.contains(&lf.file_sha256) {
            continue;
        }
        if by_sha.contains_key(&lf.file_sha256) || lf.cloud_synced {
            let key = lf
                .cloud_key
                .clone()
                .unwrap_or_else(|| build_r2_font_key(&settings.r2.prefix, &lf.file_sha256, &lf.file_ext));
            let local_entry = build_cloud_manifest_font(db, lf, key, None);
            if let Some(existing) = by_sha.get_mut(&lf.file_sha256) {
                if merge_local_into_remote_entry(existing, &local_entry) {
                    changed.insert(lf.file_sha256.clone());
                }
            } else if lf.cloud_synced {
                by_sha.insert(lf.file_sha256.clone(), local_entry);
            }
        }
    }
    (by_sha, changed)
}

/// Write a merged manifest guarded by the base precondition. On 412 the remote manifest is re-read,
/// `remerge` recomputes the font list from that fresh snapshot, and the write is retried.
async fn put_manifest_guarded_with_merge<M>(
    client: &reqwest::Client,
    cfg: &R2Config,
    manifest_key: &str,
    base: &mut ManifestBase,
    mut fonts: Vec<CloudManifestFont>,
    mut remerge: M,
) -> Result<CloudManifest, String>
where
    M: FnMut(CloudManifest) -> Vec<CloudManifestFont>,
{
    const MAX_ATTEMPTS: u32 = 4;
    for attempt in 0..MAX_ATTEMPTS {
        let manifest = CloudManifest {
            version: 2,
            slim: false,
            updated_at: Utc::now().timestamp(),
            public_base_url: None,
            fonts: fonts.clone(),
            restricted_count: 0,
        };
        let bytes = serde_json::to_vec_pretty(&manifest).map_err(|e| e.to_string())?;
        let guard = match &*base {
            ManifestBase::Etag(e) => WriteGuard::IfMatch(e.as_str()),
            ManifestBase::Absent => WriteGuard::IfAbsent,
            ManifestBase::Unknown => WriteGuard::Unconditional,
        };
        if put_r2_object_guarded(client, cfg, manifest_key, bytes, "application/json", guard).await? {
            return Ok(manifest);
        }
        tokio::time::sleep(std::time::Duration::from_millis(150 * (attempt as u64 + 1))).await;
        let (fresh, next_base) = fetch_manifest_for_merge(client, cfg, manifest_key).await;
        let Some(remote) = fresh else {
            return Err("并发冲突后重新读取 manifest.json 失败".to_string());
        };
        *base = next_base;
        fonts = remerge(remote);
    }
    Err(format!(
        "manifest.json 并发写入冲突（重试 {} 次仍失败），请稍后再试",
        MAX_ATTEMPTS
    ))
}

#[allow(clippy::too_many_arguments)]
async fn finalize_r2_manifest_and_preview<F>(
    db: &Database,
    settings: &AppSettings,
    client: &reqwest::Client,
    manifest_key: &str,
    remote_manifest: CloudManifest,
    pull_missing_placeholders: bool,
    cancel: &AtomicBool,
    total_candidates: usize,
    errors: &mut Vec<String>,
    on_progress: &F,
) -> Result<(usize, bool), String>
where
    F: Fn(TaskProgressEvent) + Send + Sync,
{
    let refreshed_local = db.get_all_fonts()?;
    let excluded: HashSet<String> = db
        .list_cloud_excluded_shas()
        .unwrap_or_default()
        .into_iter()
        .collect();
    // Re-read the manifest with its ETag so the final write can be guarded against concurrent writers.
    let (fresh, mut manifest_base) =
        fetch_manifest_for_merge(client, &settings.r2, manifest_key).await;
    let base_manifest = fresh.unwrap_or(remote_manifest);
    let (by_sha, changed_license_shas) =
        merge_local_fonts_into_manifest(db, settings, &refreshed_local, &excluded, base_manifest);

    let merged_values: Vec<CloudManifestFont> = by_sha.values().cloned().collect();
    let mut downloaded_meta = 0usize;
    if pull_missing_placeholders {
        let local_shas: HashSet<String> =
            refreshed_local.iter().map(|f| f.file_sha256.clone()).collect();
        let mut cloud_placeholders = Vec::new();
        let mut cached_internals_to_save: Vec<(String, FontInternalInfo, Vec<String>)> = Vec::new();
        for cf in &merged_values {
            if !local_shas.contains(&cf.sha256) {
                let placeholder = cloud_font_to_placeholder(cf);
                if let Some(ref info) = cf.internal_info {
                    cached_internals_to_save.push((
                        placeholder.id.clone(),
                        info.clone(),
                        placeholder.name_aliases.clone(),
                    ));
                }
                cloud_placeholders.push(placeholder);
            }
        }
        downloaded_meta = cloud_placeholders.len();
        if !cloud_placeholders.is_empty() {
            db.upsert_fonts_batch(&cloud_placeholders)?;
            for (pid, info, aliases) in &cached_internals_to_save {
                let _ = db.save_font_internal_info(pid, info, aliases);
            }
        }
    }
    let _ = apply_remote_licenses_to_local(db, &merged_values);

    // Refresh sidecar meta/{sha2}/{sha256}.json for fonts whose cloud license changed locally
    for sha in &changed_license_shas {
        if let Some(entry) = by_sha.get(sha) {
            let meta_key = build_r2_meta_key(&settings.r2.prefix, sha);
            if let Ok(meta_bytes) = serde_json::to_vec(entry) {
                tokio::select! {
                    biased;
                    _ = wait_cancelled(cancel) => {
                        emit_sync_cancelled(on_progress, total_candidates, total_candidates);
                        return Ok((downloaded_meta, true));
                    }
                    res = put_r2_json_object(client, &settings.r2, &meta_key, meta_bytes) => {
                        if let Err(e) = res {
                            errors.push(format!("更新元数据 {} 失败: {}", meta_key, e));
                        }
                    }
                }
            }
        }
    }

    // Push merged manifest (version 2) back to R2, guarded by ETag; on conflict re-read and re-merge.
    let merged_manifest = tokio::select! {
        biased;
        _ = wait_cancelled(cancel) => {
            emit_sync_cancelled(on_progress, total_candidates, total_candidates);
            return Ok((downloaded_meta, true));
        }
        res = put_manifest_guarded_with_merge(
            client,
            &settings.r2,
            manifest_key,
            &mut manifest_base,
            merged_values,
            |remote| {
                merge_local_fonts_into_manifest(db, settings, &refreshed_local, &excluded, remote)
                    .0
                    .into_values()
                    .collect()
            },
        ) => match res {
            Ok(m) => m,
            Err(e) => {
                errors.push(format!("更新 manifest.json 失败: {}", e));
                return Ok((downloaded_meta, false));
            }
        },
    };

    // Auto-build & publish slim public-index.json
    let public_base_opt = settings
        .r2
        .public_base_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());
    // The public index lists only free-for-commercial fonts, whatever was uploaded;
    // everything else is published as a bare count.
    let (slim_fonts_source, restricted_count) =
        split_public_index_fonts(&merged_manifest.fonts, &HashSet::new());
    match build_public_slim_index_bytes_with_restricted(
        &slim_fonts_source,
        merged_manifest.updated_at,
        public_base_opt,
        restricted_count,
    ) {
        Ok(slim_bytes) => {
            let slim_key = build_public_index_key(&settings.r2.prefix);
            tokio::select! {
                biased;
                _ = wait_cancelled(cancel) => {
                    emit_sync_cancelled(on_progress, total_candidates, total_candidates);
                    return Ok((downloaded_meta, true));
                }
                res = put_r2_json_object(client, &settings.r2, &slim_key, slim_bytes) => {
                    if let Err(e) = res {
                        errors.push(format!("更新 public-index.json 失败: {}", e));
                    }
                }
            }
        }
        Err(e) => {
            errors.push(format!("生成精简公开索引失败: {}", e));
        }
    }

    // Upload zero-server static HTML font preview & multi-select ZIP download page
    let preview_key = build_preview_html_key(&settings.r2.prefix);
    let preview_bytes = build_cloud_preview_html();
    tokio::select! {
        biased;
        _ = wait_cancelled(cancel) => {
            emit_sync_cancelled(on_progress, total_candidates, total_candidates);
            return Ok((downloaded_meta, true));
        }
        res = put_r2_object(client, &settings.r2, &preview_key, preview_bytes, "text/html; charset=utf-8") => {
            if let Err(e) = res {
                errors.push(format!("更新 index.html 预览页失败: {}", e));
            }
        }
    }

    Ok((downloaded_meta, false))
}

async fn sync_via_r2_direct<F>(
    db: &Database,
    settings: &AppSettings,
    include_system: bool,
    cancel: &AtomicBool,
    on_progress: &F,
) -> Result<SyncSummary, String>
where
    F: Fn(TaskProgressEvent) + Send + Sync,
{
    validate_r2(&settings.r2)?;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;

    let local_fonts = db.get_all_fonts()?;
    let candidates = collect_upload_candidates(db, &local_fonts, settings, include_system)?;
    let total_candidates = candidates.len();

    on_progress(TaskProgressEvent {
        kind: "sync".to_string(),
        phase: "preparing".to_string(),
        current: 0,
        total: total_candidates,
        current_item: String::new(),
        done: false,
        cancelled: false,
    });

    if cancel.load(Ordering::SeqCst) {
        emit_sync_cancelled(on_progress, 0, total_candidates);
        return Ok(SyncSummary {
            ok: true,
            mode: "r2_s3".to_string(),
            uploaded: 0,
            downloaded_meta: 0,
            skipped: 0,
            errors: vec![],
            message: "R2 同步已取消：已上传 0 个".to_string(),
        });
    }

    let manifest_key = build_manifest_key(&settings.r2.prefix);
    let remote_manifest = tokio::select! {
        biased;
        _ = wait_cancelled(cancel) => {
            emit_sync_cancelled(on_progress, 0, total_candidates);
            return Ok(SyncSummary {
                ok: true,
                mode: "r2_s3".to_string(),
                uploaded: 0,
                downloaded_meta: 0,
                skipped: 0,
                errors: vec![],
                message: "R2 同步已取消：已上传 0 个".to_string(),
            });
        }
        m = fetch_r2_manifest(&client, &settings.r2, &manifest_key) => m,
    };

    let mut uploaded = 0usize;
    let mut skipped = 0usize;
    let mut errors = Vec::new();
    let mut was_cancelled = false;

    for (idx, f) in candidates.iter().enumerate() {
        if cancel.load(Ordering::SeqCst) {
            was_cancelled = true;
            break;
        }
        if f.cloud_synced {
            skipped += 1;
            continue;
        }
        on_progress(TaskProgressEvent {
            kind: "sync".to_string(),
            phase: "r2_s3".to_string(),
            current: idx + 1,
            total: total_candidates,
            current_item: f.display_name.clone(),
            done: false,
            cancelled: false,
        });
        tokio::select! {
            biased;
            _ = wait_cancelled(cancel) => {
                was_cancelled = true;
                break;
            }
            res = upload_single_font(db, settings, f) => {
                match res {
                    Ok(_) => uploaded += 1,
                    Err(e) => {
                        if errors.len() < 8 {
                            errors.push(format!("{}: {}", f.display_name, e));
                        }
                    }
                }
            }
        }
    }

    if was_cancelled {
        emit_sync_cancelled(on_progress, uploaded, total_candidates);
        return Ok(SyncSummary {
            ok: errors.is_empty(),
            mode: "r2_s3".to_string(),
            uploaded,
            downloaded_meta: 0,
            skipped,
            errors,
            message: format!("R2 同步已取消：已上传 {} 个", uploaded),
        });
    }

    let (downloaded_meta, finalize_cancelled) = finalize_r2_manifest_and_preview(
        db,
        settings,
        &client,
        &manifest_key,
        remote_manifest,
        true,
        cancel,
        total_candidates,
        &mut errors,
        on_progress,
    )
    .await?;
    if finalize_cancelled {
        return Ok(SyncSummary {
            ok: errors.is_empty(),
            mode: "r2_s3".to_string(),
            uploaded,
            downloaded_meta,
            skipped,
            errors,
            message: format!("R2 同步已取消：已上传 {} 个", uploaded),
        });
    }

    on_progress(TaskProgressEvent {
        kind: "sync".to_string(),
        phase: "complete".to_string(),
        current: total_candidates,
        total: total_candidates,
        current_item: String::new(),
        done: true,
        cancelled: was_cancelled,
    });

    Ok(SyncSummary {
        ok: errors.is_empty(),
        mode: "r2_s3".to_string(),
        uploaded,
        downloaded_meta,
        skipped,
        errors: errors.clone(),
        message: if was_cancelled {
            format!(
                "R2 同步已中止：已上传 {} 个，拉取云端索引 {} 个",
                uploaded, downloaded_meta
            )
        } else {
            format!(
                "R2 同步完成：上传 {} 个，拉取云端索引 {} 个，跳过已同步 {} 个",
                uploaded, downloaded_meta, skipped
            )
        },
    })
}

pub async fn sync_specific_fonts_with_progress<F>(
    db: &Database,
    settings: &AppSettings,
    font_ids: &[String],
    cancel: Arc<AtomicBool>,
    on_progress: F,
) -> Result<SyncSummary, String>
where
    F: Fn(TaskProgressEvent) + Send + Sync,
{
    if !is_private_cloud_configured(settings) {
        return Err("请先配置您的私有 R2 或 Workers 存储后再执行云端备份".to_string());
    }

    let mut seen = HashSet::new();
    let mut targets: Vec<FontRecord> = Vec::new();
    for raw_id in font_ids {
        let id = raw_id.trim();
        if id.is_empty() || !seen.insert(id.to_string()) {
            continue;
        }
        if let Some(f) = db.get_font_by_id(id)? {
            if f.source_type != "public" && !f.file_path.starts_with("cloud://") {
                targets.push(f);
            }
        }
    }
    {
        let re_include: Vec<String> = targets.iter().map(|f| f.file_sha256.clone()).collect();
        if let Ok(n) = db.include_shas_in_cloud(&re_include) {
            if n > 0 {
                let _ = push_remote_exclusions(settings, &[], &re_include).await;
            }
        }
    }

    let mode = if settings.sync_mode == "cloud_api" {
        "cloud_api"
    } else {
        "r2_s3"
    };
    let total = targets.len();
    on_progress(TaskProgressEvent {
        kind: "sync".to_string(),
        phase: mode.to_string(),
        current: 0,
        total,
        current_item: String::new(),
        done: total == 0,
        cancelled: false,
    });

    if total == 0 {
        return Ok(SyncSummary {
            ok: true,
            mode: mode.to_string(),
            uploaded: 0,
            downloaded_meta: 0,
            skipped: 0,
            errors: vec![],
            message: "没有需要上传的本地字体".to_string(),
        });
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;

    let mut uploaded = 0usize;
    let mut skipped = 0usize;
    let mut errors = Vec::new();
    let mut was_cancelled = false;
    let meta_only_folders = metadata_only_folder_ids(db);

    for (idx, f) in targets.iter().enumerate() {
        if cancel.load(Ordering::SeqCst) {
            was_cancelled = true;
            break;
        }
        if f.folder_id
            .as_deref()
            .map(|fid| meta_only_folders.contains(fid))
            .unwrap_or(false)
        {
            skipped += 1;
            continue;
        }
        if settings.r2.only_free_commercial && !is_free_commercial_tier(&f.license_tier) {
            skipped += 1;
            continue;
        }
        on_progress(TaskProgressEvent {
            kind: "sync".to_string(),
            phase: mode.to_string(),
            current: idx + 1,
            total,
            current_item: f.display_name.clone(),
            done: false,
            cancelled: false,
        });
        tokio::select! {
            biased;
            _ = wait_cancelled(&cancel) => {
                was_cancelled = true;
                break;
            }
            res = upload_single_font(db, settings, f) => {
                match res {
                    Ok(_) => uploaded += 1,
                    Err(e) => {
                        if errors.len() < 8 {
                            errors.push(format!("{}: {}", f.display_name, e));
                        }
                    }
                }
            }
        }
    }

    if was_cancelled {
        emit_sync_cancelled(&on_progress, uploaded, total);
        return Ok(SyncSummary {
            ok: errors.is_empty(),
            mode: mode.to_string(),
            uploaded,
            downloaded_meta: 0,
            skipped,
            errors,
            message: format!("R2 同步已取消：已上传 {} 个", uploaded),
        });
    }

    if settings.sync_mode != "cloud_api" && uploaded > 0 {
        validate_r2(&settings.r2)?;
        let manifest_key = build_manifest_key(&settings.r2.prefix);
        let remote_manifest = tokio::select! {
            biased;
            _ = wait_cancelled(&cancel) => {
                emit_sync_cancelled(&on_progress, total, total);
                return Ok(SyncSummary {
                    ok: errors.is_empty(),
                    mode: mode.to_string(),
                    uploaded,
                    downloaded_meta: 0,
                    skipped,
                    errors,
                    message: format!("R2 同步已取消：已上传 {} 个", uploaded),
                });
            }
            m = fetch_r2_manifest(&client, &settings.r2, &manifest_key) => m,
        };
        let (_, fin_cancelled) = finalize_r2_manifest_and_preview(
            db,
            settings,
            &client,
            &manifest_key,
            remote_manifest,
            false,
            &cancel,
            total,
            &mut errors,
            &on_progress,
        )
        .await?;
        if fin_cancelled {
            return Ok(SyncSummary {
                ok: errors.is_empty(),
                mode: mode.to_string(),
                uploaded,
                downloaded_meta: 0,
                skipped,
                errors,
                message: format!("R2 同步已取消：已上传 {} 个", uploaded),
            });
        }
    }

    on_progress(TaskProgressEvent {
        kind: "sync".to_string(),
        phase: "complete".to_string(),
        current: total,
        total,
        current_item: String::new(),
        done: true,
        cancelled: false,
    });

    Ok(SyncSummary {
        ok: errors.is_empty(),
        mode: mode.to_string(),
        uploaded,
        downloaded_meta: 0,
        skipped,
        errors: errors.clone(),
        message: if skipped > 0 {
            format!("R2 同步完成：上传 {} 个，跳过受限/非免商 {} 个", uploaded, skipped)
        } else if !errors.is_empty() {
            format!("R2 同步完成：上传 {} 个（{} 个失败）", uploaded, errors.len())
        } else {
            format!("R2 同步完成：已上传 {} 个字体", uploaded)
        },
    })
}

pub async fn sync_folder_with_progress<F>(
    db: &Database,
    settings: &AppSettings,
    folder_id: &str,
    cancel: Arc<AtomicBool>,
    on_progress: F,
) -> Result<SyncSummary, String>
where
    F: Fn(TaskProgressEvent) + Send + Sync,
{
    let fonts = db.query_fonts(&crate::models::FontQuery {
        q: None,
        source: None,
        folder_id: Some(folder_id.to_string()),
        folder_path_prefix: None,
        collection_id: None,
        activated_only: None,
        favorite_only: None,
        sort: None,
        limit: None,
        offset: None,
    })?;
    let ids: Vec<String> = fonts
        .into_iter()
        .filter(|f| f.source_type != "public" && !f.file_path.starts_with("cloud://"))
        .map(|f| f.id)
        .collect();
    sync_specific_fonts_with_progress(db, settings, &ids, cancel, on_progress).await
}

async fn head_r2_manifest_etag(
    client: &reqwest::Client,
    cfg: &R2Config,
    manifest_key: &str,
) -> Option<String> {
    let (url, headers) = sign_s3_v4_headers(
        "HEAD",
        &cfg.endpoint,
        &cfg.bucket,
        manifest_key,
        "",
        cfg.access_key_id.trim(),
        cfg.secret_access_key.trim(),
        b"",
        None,
        Utc::now(),
    )
    .ok()?;
    let resp = client.head(&url).headers(headers).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    resp.headers()
        .get(reqwest::header::ETAG)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

async fn fetch_r2_manifest_with_etag(
    client: &reqwest::Client,
    cfg: &R2Config,
    manifest_key: &str,
) -> (CloudManifest, Option<String>) {
    if let Ok((url, headers)) = sign_s3_v4_headers(
        "GET",
        &cfg.endpoint,
        &cfg.bucket,
        manifest_key,
        "",
        cfg.access_key_id.trim(),
        cfg.secret_access_key.trim(),
        b"",
        None,
        Utc::now(),
    ) {
        if let Ok(resp) = client.get(&url).headers(headers).send().await {
            if resp.status().is_success() {
                let etag = resp
                    .headers()
                    .get(reqwest::header::ETAG)
                    .and_then(|v| v.to_str().ok())
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
                if let Ok(parsed) = resp.json::<CloudManifest>().await {
                    return (parsed, etag);
                }
            }
        }
    }
    (
        CloudManifest {
            version: 1,
            slim: false,
            updated_at: 0,
            public_base_url: None,
            fonts: Vec::new(),
            restricted_count: 0,
        },
        None,
    )
}

async fn fetch_r2_manifest(
    client: &reqwest::Client,
    cfg: &R2Config,
    manifest_key: &str,
) -> CloudManifest {
    fetch_r2_manifest_with_etag(client, cfg, manifest_key).await.0
}

async fn put_r2_object(
    client: &reqwest::Client,
    cfg: &R2Config,
    object_key: &str,
    bytes: Vec<u8>,
    content_type: &str,
) -> Result<(), String> {
    let (put_url, put_headers) = sign_s3_v4_headers(
        "PUT",
        &cfg.endpoint,
        &cfg.bucket,
        object_key,
        "",
        cfg.access_key_id.trim(),
        cfg.secret_access_key.trim(),
        &bytes,
        Some(content_type),
        Utc::now(),
    )?;
    let put_resp = client
        .put(&put_url)
        .headers(put_headers)
        .body(bytes)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !put_resp.status().is_success() {
        return Err(format!("HTTP {}", put_resp.status()));
    }
    Ok(())
}

async fn put_r2_json_object(
    client: &reqwest::Client,
    cfg: &R2Config,
    object_key: &str,
    bytes: Vec<u8>,
) -> Result<(), String> {
    put_r2_object(client, cfg, object_key, bytes, "application/json").await
}

async fn delete_r2_object(
    client: &reqwest::Client,
    cfg: &R2Config,
    object_key: &str,
) -> Result<(), String> {
    let (url, headers) = sign_s3_v4_headers(
        "DELETE",
        &cfg.endpoint,
        &cfg.bucket,
        object_key,
        "",
        cfg.access_key_id.trim(),
        cfg.secret_access_key.trim(),
        b"",
        None,
        Utc::now(),
    )?;
    let resp = client
        .delete(&url)
        .headers(headers)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = resp.status();
    // S3/R2 DELETE returns 204 even when the key is missing; 404 means the bucket is wrong.
    if status.is_success() {
        Ok(())
    } else {
        Err(format!("HTTP {}", status))
    }
}

pub fn build_exclusions_key(prefix: &str) -> String {
    format!("{}exclusions.json", normalize_prefix(prefix))
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudExclusions {
    #[serde(default)]
    pub version: u32,
    #[serde(default)]
    pub updated_at: i64,
    #[serde(default)]
    pub shas: Vec<String>,
}

/// Remote state of the shared exclusion list.
pub enum RemoteExclusions {
    /// The storage backend does not support a shared list (old Workers / not configured).
    Unsupported,
    /// No list has been written yet.
    Absent,
    Present(Vec<String>),
}

#[derive(Clone, Copy)]
enum WriteGuard<'a> {
    IfMatch(&'a str),
    IfAbsent,
    Unconditional,
}

/// GET an R2 object. Ok(None) when the object does not exist.
async fn get_r2_object_with_etag(
    client: &reqwest::Client,
    cfg: &R2Config,
    object_key: &str,
) -> Result<Option<(Vec<u8>, Option<String>)>, String> {
    let (url, headers) = sign_s3_v4_headers(
        "GET",
        &cfg.endpoint,
        &cfg.bucket,
        object_key,
        "",
        cfg.access_key_id.trim(),
        cfg.secret_access_key.trim(),
        b"",
        None,
        Utc::now(),
    )?;
    let resp = client
        .get(&url)
        .headers(headers)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = resp.status();
    if status.as_u16() == 404 {
        return Ok(None);
    }
    if !status.is_success() {
        return Err(format!("读取 {} 失败: HTTP {}", object_key, status));
    }
    let etag = resp
        .headers()
        .get(reqwest::header::ETAG)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let bytes = resp.bytes().await.map_err(|e| e.to_string())?.to_vec();
    Ok(Some((bytes, etag)))
}

/// Conditional PUT. Ok(false) when the precondition failed (concurrent writer).
async fn put_r2_object_guarded(
    client: &reqwest::Client,
    cfg: &R2Config,
    object_key: &str,
    bytes: Vec<u8>,
    content_type: &str,
    guard: WriteGuard<'_>,
) -> Result<bool, String> {
    let (url, mut headers) = sign_s3_v4_headers(
        "PUT",
        &cfg.endpoint,
        &cfg.bucket,
        object_key,
        "",
        cfg.access_key_id.trim(),
        cfg.secret_access_key.trim(),
        &bytes,
        Some(content_type),
        Utc::now(),
    )?;
    match guard {
        WriteGuard::IfMatch(etag) => {
            headers.insert(
                reqwest::header::IF_MATCH,
                HeaderValue::from_str(etag).map_err(|e| e.to_string())?,
            );
        }
        WriteGuard::IfAbsent => {
            headers.insert(reqwest::header::IF_NONE_MATCH, HeaderValue::from_static("*"));
        }
        WriteGuard::Unconditional => {}
    }
    let resp = client
        .put(&url)
        .headers(headers)
        .body(bytes)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = resp.status();
    if status.as_u16() == 412 {
        return Ok(false);
    }
    if !status.is_success() {
        return Err(format!("写入 {} 失败: HTTP {}", object_key, status));
    }
    Ok(true)
}

/// Optimistic read-modify-write of a JSON object on R2 guarded by ETag (If-Match / If-None-Match).
/// `mutate` returns false when nothing changed (no write is performed).
async fn update_r2_json_with_retry<T, D, M>(
    client: &reqwest::Client,
    cfg: &R2Config,
    object_key: &str,
    make_default: D,
    mut mutate: M,
) -> Result<T, String>
where
    T: Serialize + serde::de::DeserializeOwned,
    D: Fn() -> T,
    M: FnMut(&mut T) -> bool,
{
    const MAX_ATTEMPTS: u32 = 4;
    for attempt in 0..MAX_ATTEMPTS {
        let current = get_r2_object_with_etag(client, cfg, object_key).await?;
        let (mut value, etag, existed) = match current {
            Some((bytes, etag)) => {
                let parsed: T = serde_json::from_slice(&bytes)
                    .map_err(|e| format!("解析 {} 失败，已中止写入以免覆盖: {}", object_key, e))?;
                (parsed, etag, true)
            }
            None => (make_default(), None, false),
        };
        if !mutate(&mut value) {
            return Ok(value);
        }
        let bytes = serde_json::to_vec_pretty(&value).map_err(|e| e.to_string())?;
        let guard = match (&etag, existed) {
            (Some(e), _) => WriteGuard::IfMatch(e.as_str()),
            (None, false) => WriteGuard::IfAbsent,
            (None, true) => WriteGuard::Unconditional,
        };
        if put_r2_object_guarded(client, cfg, object_key, bytes, "application/json", guard).await? {
            return Ok(value);
        }
        tokio::time::sleep(std::time::Duration::from_millis(150 * (attempt as u64 + 1))).await;
    }
    Err(format!(
        "{} 并发写入冲突（重试 {} 次仍失败），请稍后再试",
        object_key, MAX_ATTEMPTS
    ))
}

fn workers_base(settings: &AppSettings) -> Option<String> {
    let b = settings.cloud_api.worker_url.trim().trim_end_matches('/');
    if b.is_empty() {
        None
    } else {
        Some(b.to_string())
    }
}

fn with_workers_auth(req: reqwest::RequestBuilder, settings: &AppSettings) -> reqwest::RequestBuilder {
    let tok = settings.cloud_api.token.trim();
    if tok.is_empty() {
        req
    } else {
        req.bearer_auth(tok)
    }
}

pub async fn fetch_remote_exclusions(settings: &AppSettings) -> Result<RemoteExclusions, String> {
    if !is_private_cloud_configured(settings) {
        return Ok(RemoteExclusions::Unsupported);
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .build()
        .map_err(|e| e.to_string())?;
    if settings.sync_mode == "cloud_api" {
        let Some(base) = workers_base(settings) else {
            return Ok(RemoteExclusions::Unsupported);
        };
        let resp = with_workers_auth(client.get(format!("{}/v1/sync/exclusions", base)), settings)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if resp.status().as_u16() == 404 {
            return Ok(RemoteExclusions::Unsupported);
        }
        if !resp.status().is_success() {
            return Err(format!("读取云端排除名单失败: HTTP {}", resp.status()));
        }
        let data: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
        let shas = data
            .get("shas")
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|s| s.as_str().map(|s| s.to_string()))
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        return Ok(RemoteExclusions::Present(shas));
    }
    validate_r2(&settings.r2)?;
    let key = build_exclusions_key(&settings.r2.prefix);
    match get_r2_object_with_etag(&client, &settings.r2, &key).await? {
        None => Ok(RemoteExclusions::Absent),
        Some((bytes, _)) => {
            let parsed: CloudExclusions = serde_json::from_slice(&bytes).unwrap_or_default();
            Ok(RemoteExclusions::Present(parsed.shas))
        }
    }
}

pub async fn push_remote_exclusions(
    settings: &AppSettings,
    add: &[String],
    remove: &[String],
) -> Result<(), String> {
    if !is_private_cloud_configured(settings) || (add.is_empty() && remove.is_empty()) {
        return Ok(());
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?;
    if settings.sync_mode == "cloud_api" {
        let Some(base) = workers_base(settings) else {
            return Ok(());
        };
        let resp = with_workers_auth(client.post(format!("{}/v1/sync/exclusions", base)), settings)
            .json(&serde_json::json!({ "add": add, "remove": remove }))
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!(
                "同步云端排除名单失败: HTTP {}（如为 404 请重新部署 cloud-api）",
                resp.status()
            ));
        }
        return Ok(());
    }
    validate_r2(&settings.r2)?;
    let key = build_exclusions_key(&settings.r2.prefix);
    let add_set: HashSet<String> = add.iter().map(|s| s.trim().to_ascii_lowercase()).filter(|s| !s.is_empty()).collect();
    let remove_set: HashSet<String> = remove.iter().map(|s| s.trim().to_ascii_lowercase()).collect();
    update_r2_json_with_retry(
        &client,
        &settings.r2,
        &key,
        || CloudExclusions {
            version: 1,
            updated_at: 0,
            shas: Vec::new(),
        },
        |ex: &mut CloudExclusions| {
            let mut set: HashSet<String> = ex.shas.iter().map(|s| s.to_ascii_lowercase()).collect();
            let before = set.clone();
            for s in &add_set {
                set.insert(s.clone());
            }
            for s in &remove_set {
                set.remove(s);
            }
            if set == before && ex.version != 0 {
                return false;
            }
            let mut list: Vec<String> = set.into_iter().collect();
            list.sort();
            ex.version = 1;
            ex.updated_at = Utc::now().timestamp();
            ex.shas = list;
            true
        },
    )
    .await
    .map(|_| ())
}

/// Pull the shared exclusion list into the local database (remote is the source of truth).
/// When no remote list exists yet, the local list is published so other devices pick it up.
pub async fn refresh_local_exclusions_from_remote(db: &Database, settings: &AppSettings) {
    match fetch_remote_exclusions(settings).await {
        Ok(RemoteExclusions::Present(list)) => {
            let _ = db.replace_cloud_exclusions(&list);
            // Another device unsynced these: drop stale local cloud flags so this device
            // neither re-adds them to the manifest nor offers downloads of deleted files.
            let set: HashSet<String> = list.iter().map(|s| s.to_ascii_lowercase()).collect();
            if let Ok(all) = db.get_all_fonts() {
                let stale: Vec<String> = all
                    .iter()
                    .filter(|f| {
                        f.source_type != "public"
                            && (f.cloud_synced || f.file_path.starts_with("cloud://"))
                            && set.contains(&f.file_sha256.to_ascii_lowercase())
                    })
                    .map(|f| f.id.clone())
                    .collect();
                if !stale.is_empty() {
                    let _ = db.mark_fonts_cloud_unsynced(&stale);
                }
            }
        }
        Ok(RemoteExclusions::Absent) => {
            if let Ok(local) = db.list_cloud_excluded_shas() {
                if !local.is_empty() {
                    let _ = push_remote_exclusions(settings, &local, &[]).await;
                }
            }
        }
        _ => {}
    }
}

/// Remove fonts from the private cloud: drop them from manifest/public index (ETag-guarded),
/// exclude their SHA-256 from future auto-sync (shared via the cloud), clear local cloud flags,
/// then optionally delete the stored objects with progress and cancellation support.
#[allow(dead_code)]
pub async fn unsync_fonts_from_cloud(
    db: &Database,
    settings: &AppSettings,
    font_ids: &[String],
    delete_remote: bool,
) -> Result<UnsyncSummary, String> {
    unsync_fonts_from_cloud_with_progress(
        db,
        settings,
        font_ids,
        delete_remote,
        Arc::new(AtomicBool::new(false)),
        |_| {},
    )
    .await
}

pub async fn unsync_fonts_from_cloud_with_progress<F>(
    db: &Database,
    settings: &AppSettings,
    font_ids: &[String],
    delete_remote: bool,
    cancel: Arc<AtomicBool>,
    on_progress: F,
) -> Result<UnsyncSummary, String>
where
    F: Fn(TaskProgressEvent) + Send + Sync,
{
    if !is_private_cloud_configured(settings) {
        return Err("请先配置您的私有 R2 或 Workers 存储".to_string());
    }
    let all = db.get_all_fonts()?;
    let wanted: HashSet<&str> = font_ids.iter().map(|s| s.trim()).filter(|s| !s.is_empty()).collect();
    let mut shas: HashSet<String> = HashSet::new();
    for f in &all {
        if f.source_type != "public" && wanted.contains(f.id.as_str()) && !f.file_sha256.trim().is_empty() {
            shas.insert(f.file_sha256.clone());
        }
    }
    if shas.is_empty() {
        return Err("没有可取消同步的字体（官方只读字库无法删除）".to_string());
    }
    let targets: Vec<&FontRecord> = all
        .iter()
        .filter(|f| f.source_type != "public" && shas.contains(&f.file_sha256))
        .collect();
    let mut sha_list: Vec<String> = shas.iter().cloned().collect();
    sha_list.sort();

    let is_workers = settings.sync_mode == "cloud_api";
    let delete_steps = if delete_remote || is_workers { sha_list.len() } else { 0 };
    let total = delete_steps + 2;
    let emit = |current: usize, phase: &str, item: String, done: bool, cancelled: bool| {
        on_progress(TaskProgressEvent {
            kind: "unsync".to_string(),
            phase: phase.to_string(),
            current,
            total,
            current_item: item,
            done,
            cancelled,
        });
    };

    let mut errors: Vec<String> = Vec::new();
    let mut deleted_objects = 0usize;
    let mut removed_from_index = 0usize;
    let mut was_cancelled = false;

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())?;

    emit(0, "index", "正在更新云端索引...".to_string(), false, false);

    if is_workers {
        // Workers keeps the index in D1; DELETE removes the row (and the object unless keepObject=1).
        let base = workers_base(settings).ok_or_else(|| "请先配置 Workers API URL".to_string())?;
        for (i, sha) in sha_list.iter().enumerate() {
            if cancel.load(Ordering::SeqCst) {
                was_cancelled = true;
                break;
            }
            emit(i + 1, "delete", sha.chars().take(12).collect(), false, false);
            let url = if delete_remote {
                format!("{}/v1/fonts/{}", base, sha)
            } else {
                format!("{}/v1/fonts/{}?keepObject=1", base, sha)
            };
            match with_workers_auth(client.delete(&url), settings).send().await {
                Ok(r) if r.status().is_success() => {
                    let body: serde_json::Value = r.json().await.unwrap_or_default();
                    if body.get("deleted").and_then(|v| v.as_bool()) == Some(true) {
                        removed_from_index += 1;
                        if delete_remote {
                            deleted_objects += 1;
                        }
                    } else {
                        errors.push(format!("Workers 未确认删除 {}（请重新部署 cloud-api）", sha));
                    }
                }
                Ok(r) => errors.push(format!(
                    "Workers 删除 {} 失败: HTTP {}{}",
                    sha,
                    r.status(),
                    if r.status().as_u16() == 404 || r.status().as_u16() == 405 {
                        "（当前 Workers 版本不支持删除，请重新部署 cloud-api）"
                    } else {
                        ""
                    }
                )),
                Err(e) => errors.push(format!("Workers 删除 {} 失败: {}", sha, e)),
            }
        }
    } else {
        validate_r2(&settings.r2)?;
        let r2 = &settings.r2;
        let manifest_key = build_manifest_key(&r2.prefix);
        let mut removed = 0usize;
        match update_r2_json_with_retry(
            &client,
            r2,
            &manifest_key,
            || CloudManifest {
                version: 2,
                slim: false,
                updated_at: 0,
                public_base_url: None,
                fonts: Vec::new(),
                restricted_count: 0,
            },
            |m: &mut CloudManifest| {
                let before = m.fonts.len();
                m.fonts.retain(|f| !shas.contains(&f.sha256));
                removed = before - m.fonts.len();
                if removed == 0 {
                    return false;
                }
                m.updated_at = Utc::now().timestamp();
                true
            },
        )
        .await
        {
            Ok(manifest) => {
                removed_from_index = removed;
                if removed > 0 {
                    let (slim_source, restricted_count) =
                        split_public_index_fonts(&manifest.fonts, &HashSet::new());
                    let public_base = r2
                        .public_base_url
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(|s| s.to_string());
                    match build_public_slim_index_bytes_with_restricted(
                        &slim_source,
                        manifest.updated_at,
                        public_base,
                        restricted_count,
                    ) {
                        Ok(bytes) => {
                            let slim_key = build_public_index_key(&r2.prefix);
                            if let Err(e) = put_r2_json_object(&client, r2, &slim_key, bytes).await {
                                errors.push(format!("更新 public-index.json 失败: {}", e));
                            }
                        }
                        Err(e) => errors.push(format!("生成精简公开索引失败: {}", e)),
                    }
                }
            }
            Err(e) => {
                // Index could not be updated safely: abort before touching local state or objects.
                emit(total, "error", e.clone(), true, false);
                return Err(format!("更新云端索引失败，未做任何删除: {}", e));
            }
        }
    }

    // Exclusion list (local + shared) and local flags
    emit(1.min(total), "exclusions", "正在更新排除名单...".to_string(), false, false);
    db.exclude_shas_from_cloud(&sha_list)?;
    if let Err(e) = push_remote_exclusions(settings, &sha_list, &[]).await {
        errors.push(e);
    }
    let ids: Vec<String> = targets.iter().map(|f| f.id.clone()).collect();
    let local_updated = db.mark_fonts_cloud_unsynced(&ids)?;

    // R2 object deletion runs last: the index no longer references them, so a cancel only leaves orphans.
    if delete_remote && !is_workers && !was_cancelled {
        let r2 = &settings.r2;
        for (i, sha) in sha_list.iter().enumerate() {
            if cancel.load(Ordering::SeqCst) {
                was_cancelled = true;
                break;
            }
            let mut keys: HashSet<String> = HashSet::new();
            for f in targets.iter().filter(|f| &f.file_sha256 == sha) {
                let font_key = f
                    .cloud_key
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && !s.starts_with("public/"))
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| build_r2_font_key(&r2.prefix, &f.file_sha256, &f.file_ext));
                keys.insert(font_key);
                if let Some(pk) = f.preview_key.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    if !pk.starts_with("http://") && !pk.starts_with("https://") {
                        keys.insert(pk.to_string());
                    }
                }
                keys.insert(build_r2_preview_key(&r2.prefix, &f.file_sha256, "ttf"));
                keys.insert(build_r2_preview_key(&r2.prefix, &f.file_sha256, "otf"));
            }
            keys.insert(build_r2_meta_key(&r2.prefix, sha));
            emit(i + 3, "delete", sha.chars().take(12).collect(), false, false);
            for key in &keys {
                match delete_r2_object(&client, r2, key).await {
                    Ok(()) => deleted_objects += 1,
                    Err(e) => errors.push(format!("删除 {} 失败: {}", key, e)),
                }
            }
        }
    }

    let message = format!(
        "已取消同步 {} 款字体：移出云端索引 {} 项{}，本地记录更新 {} 条{}{}",
        sha_list.len(),
        removed_from_index,
        if delete_remote {
            format!("，删除云端对象 {} 个", deleted_objects)
        } else {
            "（云端文件保留）".to_string()
        },
        local_updated,
        if was_cancelled { "；已中途取消，剩余文件未删除" } else { "" },
        if errors.is_empty() {
            String::new()
        } else {
            format!("；{} 个错误：{}", errors.len(), errors[0])
        }
    );
    emit(total, if was_cancelled { "cancelled" } else { "done" }, message.clone(), true, was_cancelled);
    Ok(UnsyncSummary {
        ok: errors.is_empty() && !was_cancelled,
        removed_from_index,
        deleted_objects,
        local_updated,
        errors,
        message,
    })
}

pub async fn publish_public_slim_index(
    db: &Database,
    settings: &AppSettings,
) -> Result<String, String> {
    publish_public_slim_index_with_progress(
        db,
        settings,
        Arc::new(AtomicBool::new(false)),
        |_| {},
    )
    .await
}

pub async fn publish_public_slim_index_with_progress<F>(
    db: &Database,
    settings: &AppSettings,
    cancel: Arc<AtomicBool>,
    on_progress: F,
) -> Result<String, String>
where
    F: Fn(TaskProgressEvent) + Send + Sync,
{
    if settings.sync_mode != "r2_s3" {
        return Err("请先切换到「R2 S3 直连模式」再发布精简公开索引".to_string());
    }
    validate_r2(&settings.r2)?;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;

    on_progress(TaskProgressEvent {
        kind: "publish_index".to_string(),
        phase: "preparing".to_string(),
        current: 0,
        total: 0,
        current_item: "正在拉取云端索引 manifest.json...".to_string(),
        done: false,
        cancelled: false,
    });

    let manifest_key = build_manifest_key(&settings.r2.prefix);
    refresh_local_exclusions_from_remote(db, settings).await;
    let (fresh_manifest, mut manifest_base) = tokio::select! {
        biased;
        _ = wait_cancelled(&cancel) => {
            on_progress(TaskProgressEvent {
                kind: "publish_index".to_string(),
                phase: "cancelled".to_string(),
                current: 0,
                total: 0,
                current_item: "已取消".to_string(),
                done: true,
                cancelled: true,
            });
            return Ok("已取消发布".to_string());
        }
        m = fetch_manifest_for_merge(&client, &settings.r2, &manifest_key) => m,
    };
    let remote_manifest = match fresh_manifest {
        Some(m) => m,
        None => fetch_r2_manifest(&client, &settings.r2, &manifest_key).await,
    };
    let refreshed_local = db.get_all_fonts()?;
    let excluded: HashSet<String> = db
        .list_cloud_excluded_shas()
        .unwrap_or_default()
        .into_iter()
        .collect();
    let (by_sha, _) =
        merge_local_fonts_into_manifest(db, settings, &refreshed_local, &excluded, remote_manifest);
    let mut generated_previews: HashMap<String, String> = HashMap::new();

    if by_sha.is_empty() {
        return Err("当前 R2 桶与本地均无已同步字体，请先上传字体后再生成精简索引".to_string());
    }

    let now = Utc::now().timestamp();
    let merged_fonts: Vec<CloudManifestFont> = by_sha.into_values().collect();
    let mut full_manifest = CloudManifest {
        version: 2,
        slim: false,
        updated_at: now,
        public_base_url: None,
        fonts: merged_fonts,
        restricted_count: 0,
    };

    let meta_only_folders = metadata_only_folder_ids(db);
    let meta_only_shas: HashSet<String> = refreshed_local
        .iter()
        .filter(|lf| {
            lf.folder_id
                .as_deref()
                .map(|fid| meta_only_folders.contains(fid))
                .unwrap_or(false)
        })
        .map(|lf| lf.file_sha256.clone())
        .collect();

    let local_disk_by_sha: HashMap<String, &FontRecord> = refreshed_local
        .iter()
        .filter(|lf| {
            lf.source_type != "public"
                && !lf.file_path.starts_with("cloud://")
                && !meta_only_shas.contains(&lf.file_sha256)
                && Path::new(&lf.file_path).is_file()
        })
        .map(|lf| (lf.file_sha256.clone(), lf))
        .collect();

    let subset_targets: Vec<usize> = full_manifest
        .fonts
        .iter()
        .enumerate()
        .filter(|(_, entry)| {
            entry.preview_key.is_none()
                && !meta_only_shas.contains(&entry.sha256)
                && (!settings.r2.only_free_commercial || is_free_commercial_tier(&entry.license_tier))
                && local_disk_by_sha.contains_key(&entry.sha256)
        })
        .map(|(idx, _)| idx)
        .collect();

    let total = subset_targets.len();
    on_progress(TaskProgressEvent {
        kind: "publish_index".to_string(),
        phase: "subsets".to_string(),
        current: 0,
        total,
        current_item: if total > 0 {
            format!("准备检查并为 {} 款字体生成轻量预览子集...", total)
        } else {
            "所有字体已有预览子集，准备上传精简索引...".to_string()
        },
        done: false,
        cancelled: false,
    });

    let mut preview_generated_count = 0usize;
    let mut processed = 0usize;
    let mut was_cancelled = false;

    for (idx, &entry_idx) in subset_targets.iter().enumerate() {
        if cancel.load(Ordering::SeqCst) {
            was_cancelled = true;
            break;
        }
        let sha = full_manifest.fonts[entry_idx].sha256.clone();
        let Some(local_rec) = local_disk_by_sha.get(&sha).copied() else {
            processed = idx + 1;
            continue;
        };
        on_progress(TaskProgressEvent {
            kind: "publish_index".to_string(),
            phase: "subsets".to_string(),
            current: idx + 1,
            total,
            current_item: format!("{}（已新增 {} 个子集）", local_rec.display_name, preview_generated_count),
            done: false,
            cancelled: false,
        });
        if let Ok(bytes) = tokio::fs::read(&local_rec.file_path).await {
            let pk_opt = tokio::select! {
                biased;
                _ = wait_cancelled(&cancel) => {
                    was_cancelled = true;
                    None
                }
                res = ensure_r2_preview_uploaded(&client, &settings.r2, local_rec, &bytes) => res,
            };
            if was_cancelled {
                break;
            }
            if let Some(pk) = pk_opt {
                full_manifest.fonts[entry_idx].preview_key = Some(pk.clone());
                generated_previews.insert(full_manifest.fonts[entry_idx].sha256.clone(), pk.clone());
                let _ = db.set_font_preview_key(&local_rec.id, &pk);
                preview_generated_count += 1;
            }
        }
        processed = idx + 1;
    }

    // Re-merge from a fresh snapshot on conflict and re-apply the preview keys generated in this run.
    let remerge = |remote: CloudManifest| -> Vec<CloudManifestFont> {
        let (map, _) =
            merge_local_fonts_into_manifest(db, settings, &refreshed_local, &excluded, remote);
        map.into_values()
            .map(|mut f| {
                if f.preview_key.is_none() {
                    if let Some(pk) = generated_previews.get(&f.sha256) {
                        f.preview_key = Some(pk.clone());
                    }
                }
                f
            })
            .collect()
    };
    if was_cancelled {
        if preview_generated_count > 0 {
            let _ = put_manifest_guarded_with_merge(
                &client,
                &settings.r2,
                &manifest_key,
                &mut manifest_base,
                full_manifest.fonts.clone(),
                remerge,
            )
            .await;
        }
        on_progress(TaskProgressEvent {
            kind: "publish_index".to_string(),
            phase: "cancelled".to_string(),
            current: processed,
            total,
            current_item: format!("已取消（已保存 {} 个已生成子集）", preview_generated_count),
            done: true,
            cancelled: true,
        });
        return Ok(format!(
            "已取消发布（已保留 {} 个已生成的预览子集）",
            preview_generated_count
        ));
    }

    on_progress(TaskProgressEvent {
        kind: "publish_index".to_string(),
        phase: "uploading_index".to_string(),
        current: total,
        total,
        current_item: "正在上传精简索引 public-index.json 与预览页...".to_string(),
        done: false,
        cancelled: false,
    });

    if preview_generated_count > 0 {
        match put_manifest_guarded_with_merge(
            &client,
            &settings.r2,
            &manifest_key,
            &mut manifest_base,
            full_manifest.fonts.clone(),
            remerge,
        )
        .await
        {
            Ok(saved) => full_manifest = saved,
            Err(e) => return Err(format!("更新 manifest.json 失败: {}", e)),
        }
    }

    let public_base_opt = settings
        .r2
        .public_base_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());
    let (slim_fonts_source, restricted_count) =
        split_public_index_fonts(&full_manifest.fonts, &meta_only_shas);
    let slim_bytes = build_public_slim_index_bytes_with_restricted(
        &slim_fonts_source,
        now,
        public_base_opt.clone(),
        restricted_count,
    )?;
    let slim_key = build_public_index_key(&settings.r2.prefix);
    put_r2_json_object(&client, &settings.r2, &slim_key, slim_bytes.clone())
        .await
        .map_err(|e| format!("上传精简索引 {} 失败: {}", slim_key, e))?;

    let mut registry = build_license_registry(&refreshed_local, false);
    enrich_registry_for_publish(db, settings, &mut registry);
    let registry_bytes = serde_json::to_vec(&registry).map_err(|e| e.to_string())?;
    let registry_key = build_license_registry_key(&settings.r2.prefix);
    put_r2_json_object(&client, &settings.r2, &registry_key, registry_bytes)
        .await
        .map_err(|e| format!("上传版权识别库 {} 失败: {}", registry_key, e))?;
    let _ = db.mark_registry_published();

    let preview_key = build_preview_html_key(&settings.r2.prefix);
    put_r2_object(
        &client,
        &settings.r2,
        &preview_key,
        build_cloud_preview_html(),
        "text/html; charset=utf-8",
    )
    .await
    .map_err(|e| format!("上传预览页面 {} 失败: {}", preview_key, e))?;

    on_progress(TaskProgressEvent {
        kind: "publish_index".to_string(),
        phase: "complete".to_string(),
        current: total,
        total,
        current_item: format!(
            "已发布 {} 款字体 + {} 个识别库字族（新增 {} 个预览子集）",
            slim_fonts_source.len(),
            registry.families.len(),
            preview_generated_count
        ),
        done: true,
        cancelled: false,
    });

    let full_bytes_len = serde_json::to_vec(&full_manifest).map(|b| b.len()).unwrap_or(0);
    let saved_pct = if full_bytes_len > slim_bytes.len() {
        ((full_bytes_len - slim_bytes.len()) * 100) / full_bytes_len.max(1)
    } else {
        0
    };
    let preview_hint = public_base_opt
        .as_deref()
        .map(|base| format!("，预览页：{}/{}", base.trim_end_matches('/'), preview_key))
        .unwrap_or_else(|| format!("，预览页：{}", preview_key));
    let preview_subset_hint = if preview_generated_count > 0 {
        format!("，同步生成 {} 个轻量预览子集", preview_generated_count)
    } else {
        String::new()
    };
    Ok(format!(
        "已发布精简公开索引 {}（{} 款字体）+ 版权识别库 {}（{} 个字族），体积 {}（缩减 {}%）{}{}",
        slim_key,
        slim_fonts_source.len(),
        registry_key,
        registry.families.len(),
        format_index_bytes(slim_bytes.len()),
        saved_pct,
        preview_subset_hint,
        preview_hint
    ))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegistryFamilyEntry {
    pub family_key: String,
    pub display_name: String,
    pub license_tier: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub license_note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub brand: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub script: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sha256s: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub ps_names: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub family_keys: Vec<String>,
    /// Public license evidence (never the private purchase proof).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub license_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub license_kind: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub license_scopes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegistryRuleEntry {
    #[serde(default)]
    pub match_keywords: Vec<String>,
    #[serde(default)]
    pub ps_prefixes: Vec<String>,
    pub license_tier: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub brand: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default)]
    pub priority: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LicenseRegistry {
    pub version: u32,
    pub updated_at: i64,
    #[serde(default)]
    pub families: Vec<RegistryFamilyEntry>,
    #[serde(default)]
    pub rules: Vec<RegistryRuleEntry>,
    /// Curator-defined `custom:<name>` styles, so clients can offer them even
    /// before any font uses them. Older clients ignore this field.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub custom_styles: Vec<String>,
}

/// Adds this machine's custom style list and public license evidence to a registry
/// about to be published.
fn enrich_registry_for_publish(db: &Database, settings: &AppSettings, registry: &mut LicenseRegistry) {
    let used = std::mem::take(&mut registry.custom_styles);
    registry.custom_styles =
        collect_custom_styles(settings.custom_styles.iter().chain(used.iter()));
    if let Ok(list) = db.list_license_evidence() {
        let map: HashMap<String, LicenseEvidence> =
            list.into_iter().map(|e| (e.family_key.clone(), e)).collect();
        for fam in registry.families.iter_mut() {
            if let Some(ev) = map.get(&fam.family_key) {
                let url = ev.license_url.trim();
                let kind = ev.license_kind.trim();
                fam.license_url = (!url.is_empty()).then(|| url.to_string());
                fam.license_kind = (!kind.is_empty()).then(|| kind.to_string());
                fam.license_scopes = ev.scopes.clone();
            }
        }
    }
}

/// Valid, de-duplicated custom style values in first-seen order.
fn collect_custom_styles<'a, I: IntoIterator<Item = &'a String>>(values: I) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for v in values {
        let v = v.trim();
        if v.starts_with(crate::db::CUSTOM_STYLE_PREFIX)
            && crate::db::is_valid_style_category(v)
            && seen.insert(v.to_string())
        {
            out.push(v.to_string());
        }
    }
    out
}

fn default_registry_rules() -> Vec<RegistryRuleEntry> {
    vec![
        RegistryRuleEntry {
            match_keywords: vec!["方正书宋".into(), "fzshusong".into()],
            ps_prefixes: vec!["fzss".into()],
            license_tier: "free_commercial".into(),
            brand: Some("founder".into()),
            style: None,
            note: Some("方正书宋（方正四款免费商用基础字体之一）".into()),
            priority: 200,
        },
        RegistryRuleEntry {
            match_keywords: vec!["方正黑体".into(), "fzhei".into()],
            ps_prefixes: vec!["fzht".into(), "fzhj".into()],
            license_tier: "free_commercial".into(),
            brand: Some("founder".into()),
            style: None,
            note: Some("方正黑体（方正四款免费商用基础字体之一）".into()),
            priority: 200,
        },
        RegistryRuleEntry {
            match_keywords: vec!["方正仿宋".into(), "fzfangsong".into()],
            ps_prefixes: vec!["fzfs".into()],
            license_tier: "free_commercial".into(),
            brand: Some("founder".into()),
            style: None,
            note: Some("方正仿宋（方正四款免费商用基础字体之一）".into()),
            priority: 200,
        },
        RegistryRuleEntry {
            match_keywords: vec!["方正楷体".into(), "fzkaiti".into()],
            ps_prefixes: vec!["fzkt".into()],
            license_tier: "free_commercial".into(),
            brand: Some("founder".into()),
            style: None,
            note: Some("方正楷体（方正四款免费商用基础字体之一）".into()),
            priority: 200,
        },
        RegistryRuleEntry {
            match_keywords: vec![
                "sil ofl".into(),
                "open font license".into(),
                "apache license".into(),
                "mit license".into(),
            ],
            ps_prefixes: vec![],
            license_tier: "open_source".into(),
            brand: None,
            style: None,
            note: Some("开源字体协议（SIL OFL / Apache / MIT）".into()),
            priority: 150,
        },
        RegistryRuleEntry {
            match_keywords: vec!["方正".into(), "founder".into()],
            ps_prefixes: vec!["fz".into()],
            license_tier: "restricted".into(),
            brand: Some("founder".into()),
            style: None,
            note: Some("方正字库商业字体，商用需向方正购买授权".into()),
            priority: 50,
        },
        RegistryRuleEntry {
            match_keywords: vec!["汉仪".into(), "hanyi".into()],
            ps_prefixes: vec!["hy".into()],
            license_tier: "restricted".into(),
            brand: Some("hanyi".into()),
            style: None,
            note: Some("汉仪字库商业字体，商用需向汉仪购买授权".into()),
            priority: 50,
        },
        RegistryRuleEntry {
            match_keywords: vec!["华康".into(), "dynacomware".into(), "dynafont".into()],
            ps_prefixes: vec!["df".into()],
            license_tier: "restricted".into(),
            brand: Some("dynafont".into()),
            style: None,
            note: Some("华康商业字体，商用需取得官方授权".into()),
            priority: 50,
        },
        RegistryRuleEntry {
            match_keywords: vec!["造字工房".into(), "makefont".into()],
            ps_prefixes: vec!["mf".into()],
            license_tier: "restricted".into(),
            brand: Some("zaozi".into()),
            style: None,
            note: Some("造字工房商业字体，商用需取得官方授权".into()),
            priority: 50,
        },
    ]
}

fn registry_source_priority(src: &str, manual: bool) -> u8 {
    if manual || src == "manual" {
        5
    } else if src == "folder" {
        4
    } else if src == "ai" {
        3
    } else if src == "registry" {
        2
    } else {
        1
    }
}

pub fn build_license_registry(local_fonts: &[FontRecord], only_verified: bool) -> LicenseRegistry {
    let mut grouped: BTreeMap<String, Vec<&FontRecord>> = BTreeMap::new();
    for f in local_fonts {
        if f.source_type == "public" {
            continue;
        }
        let is_verified = f.license_manual || f.license_source == "manual" || f.license_source == "folder";
        if only_verified && !is_verified {
            continue;
        }
        if !only_verified
            && f.license_source == "auto"
            && f.license_tier == "commercial_check"
            && f.style_override.is_none()
            && f.brand_override.is_none()
        {
            continue;
        }
        let key = font_family_match_key(f);
        if key.is_empty() {
            continue;
        }
        grouped.entry(key).or_default().push(f);
    }

    let mut families = Vec::with_capacity(grouped.len());
    for (family_key, members) in grouped {
        let rep = members
            .iter()
            .copied()
            .max_by_key(|f| {
                (
                    registry_source_priority(&f.license_source, f.license_manual),
                    f.license_note.is_some(),
                    f.style_override.is_some(),
                    f.brand_override.is_some(),
                    f.updated_at,
                )
            })
            .unwrap();

        let display_name = members
            .iter()
            .find_map(|f| {
                f.family_zh
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|s| s.to_string())
            })
            .unwrap_or_else(|| {
                if !rep.family_en.trim().is_empty() {
                    rep.family_en.trim().to_string()
                } else {
                    rep.display_name.clone()
                }
            });

        let license_note = rep
            .license_note
            .clone()
            .or_else(|| members.iter().find_map(|m| m.license_note.clone()));
        let brand = rep
            .brand_override
            .clone()
            .or_else(|| members.iter().find_map(|m| m.brand_override.clone()));
        let style = rep
            .style_override
            .clone()
            .or_else(|| members.iter().find_map(|m| m.style_override.clone()));
        let script = rep
            .script_override
            .clone()
            .or_else(|| members.iter().find_map(|m| m.script_override.clone()));

        let mut tags = Vec::new();
        let mut sha256s = Vec::new();
        let mut ps_names = Vec::new();
        let mut family_keys = Vec::new();
        let mut seen_tags = HashSet::new();
        let mut seen_shas = HashSet::new();
        let mut seen_ps = HashSet::new();
        let mut seen_fkeys = HashSet::new();

        for m in &members {
            for t in &m.tags {
                let clean = t.trim();
                if !clean.is_empty() && seen_tags.insert(clean.to_string()) {
                    tags.push(clean.to_string());
                }
            }
            let sha = m.file_sha256.trim().to_lowercase();
            if !sha.is_empty() && seen_shas.insert(sha.clone()) {
                sha256s.push(sha);
            }
            let ps = m.postscript_name.trim().to_lowercase();
            if !ps.is_empty() && seen_ps.insert(ps.clone()) {
                ps_names.push(ps);
            }
            for cand in [
                m.family_zh.as_deref().unwrap_or(""),
                m.family_en.as_str(),
                m.display_name.as_str(),
            ] {
                let nk = normalize_family_match_key(cand);
                if !nk.is_empty() && seen_fkeys.insert(nk.clone()) {
                    family_keys.push(nk);
                }
            }
        }

        families.push(RegistryFamilyEntry {
            family_key,
            display_name,
            license_tier: rep.license_tier.clone(),
            license_note,
            brand,
            style,
            script,
            tags,
            sha256s,
            ps_names,
            family_keys,
            license_url: None,
            license_kind: None,
            license_scopes: Vec::new(),
        });
    }

    let custom_styles = collect_custom_styles(families.iter().filter_map(|f| f.style.as_ref()));
    LicenseRegistry {
        version: 1,
        updated_at: Utc::now().timestamp(),
        families,
        rules: default_registry_rules(),
        custom_styles,
    }
}

pub fn compute_publish_preview(
    db: &Database,
    settings: &AppSettings,
) -> Result<PublishPreviewSummary, String> {
    let fonts = db.get_all_fonts()?;
    let meta_only_folders = metadata_only_folder_ids(db);
    let mut free_downloadable_count = 0usize;
    let mut free_synced_count = 0usize;
    let mut metadata_only_fonts_count = 0usize;

    let mut fam_status: HashMap<String, (bool, bool, bool, bool)> = HashMap::new();
    // tuple: (is_non_commercial, is_verified, is_ai, in_registry)

    for f in &fonts {
        if f.source_type == "public" {
            continue;
        }
        let in_meta_only = f
            .folder_id
            .as_deref()
            .map(|fid| meta_only_folders.contains(fid))
            .unwrap_or(false);
        if in_meta_only {
            metadata_only_fonts_count += 1;
        } else if is_free_commercial_tier(&f.license_tier) {
            free_downloadable_count += 1;
            if f.cloud_synced {
                free_synced_count += 1;
            }
        }

        let fk = font_family_match_key(f);
        if fk.is_empty() {
            continue;
        }
        let entry = fam_status.entry(fk).or_insert((false, false, false, false));
        if !is_free_commercial_tier(&f.license_tier) {
            entry.0 = true;
        }
        if f.license_manual || f.license_source == "manual" || f.license_source == "folder" {
            entry.1 = true;
        }
        if f.license_source == "ai" {
            entry.2 = true;
        }
        if f.license_source != "auto"
            || f.license_tier != "commercial_check"
            || f.style_override.is_some()
            || f.brand_override.is_some()
        {
            entry.3 = true;
        }
    }

    let _ = settings;
    let mut registry_total_families = 0usize;
    let mut registry_verified_families = 0usize;
    let mut registry_non_commercial_families = 0usize;
    let mut ai_pending_families = 0usize;
    let mut unverified_families = 0usize;

    for (non_comm, verified, ai_pending, in_reg) in fam_status.into_values() {
        if in_reg {
            registry_total_families += 1;
            if non_comm {
                registry_non_commercial_families += 1;
            }
        }
        if verified {
            registry_verified_families += 1;
        } else {
            unverified_families += 1;
            if ai_pending {
                ai_pending_families += 1;
            }
        }
    }

    Ok(PublishPreviewSummary {
        free_downloadable_count,
        free_synced_count,
        registry_total_families,
        registry_verified_families,
        registry_non_commercial_families,
        metadata_only_fonts_count,
        ai_pending_families,
        unverified_families,
        unpublished_changes: db.count_unpublished_curations().unwrap_or(0),
        last_registry_publish_at: db.get_meta_i64("registry_published_at"),
    })
}

pub async fn publish_license_registry(
    db: &Database,
    settings: &AppSettings,
    only_verified: bool,
) -> Result<String, String> {
    if settings.sync_mode != "r2_s3" {
        return Err("请先切换到「R2 S3 直连模式」再发布版权识别库".to_string());
    }
    validate_r2(&settings.r2)?;
    let local_fonts = db.get_all_fonts()?;
    let mut registry = build_license_registry(&local_fonts, only_verified);
    enrich_registry_for_publish(db, settings, &mut registry);
    let non_comm_count = registry
        .families
        .iter()
        .filter(|f| !is_free_commercial_tier(&f.license_tier))
        .count();
    let bytes = serde_json::to_vec(&registry).map_err(|e| e.to_string())?;
    let key = build_license_registry_key(&settings.r2.prefix);
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())?;
    put_r2_json_object(&client, &settings.r2, &key, bytes.clone())
        .await
        .map_err(|e| format!("上传版权识别库 {} 失败: {}", key, e))?;
    let _ = db.mark_registry_published();

    Ok(format!(
        "已发布版权与分类识别库 {}：共 {} 个字族（含 {} 个非商用仅指纹字族，0 文件上传），体积 {}",
        key,
        registry.families.len(),
        non_comm_count,
        format_index_bytes(bytes.len())
    ))
}

fn resolve_public_registry_url(cfg: &PublicCatalogConfig) -> Result<String, String> {
    let (_, asset_base) =
        resolve_public_manifest_candidates_and_asset_base(&cfg.base_url, &cfg.prefix)?;
    build_public_object_url(&asset_base, &build_license_registry_key(&cfg.prefix))
}

pub async fn load_public_license_registry(
    db: &Database,
    cfg: &PublicCatalogConfig,
    force_refresh: bool,
) -> Result<Option<LicenseRegistry>, String> {
    let url = resolve_public_registry_url(cfg)?;
    let cache_path = db.data_dir.join("license-registry-cache.json");
    let meta_path = db.data_dir.join("license-registry-cache.meta.json");

    let cached_registry = std::fs::read(&cache_path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<LicenseRegistry>(&bytes).ok());

    if !force_refresh {
        if let Some(ref reg) = cached_registry {
            if let Ok(meta) = std::fs::metadata(&cache_path) {
                if let Ok(modified) = meta.modified() {
                    if let Ok(age) = modified.elapsed() {
                        if age.as_secs() <= PUBLIC_CACHE_TTL_SECS {
                            return Ok(Some(reg.clone()));
                        }
                    }
                }
            }
        }
    }

    let cached_meta = if cached_registry.is_some() {
        read_public_cache_meta(&meta_path)
    } else {
        None
    };

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?;

    let mut req = client.get(&url);
    if let Some(ref meta) = cached_meta {
        if meta.url == url {
            if let Some(ref etag) = meta.etag {
                req = req.header(reqwest::header::IF_NONE_MATCH, etag.as_str());
            }
            if let Some(ref lm) = meta.last_modified {
                req = req.header(reqwest::header::IF_MODIFIED_SINCE, lm.as_str());
            }
        }
    }

    match req.send().await {
        Ok(resp) if resp.status() == reqwest::StatusCode::NOT_MODIFIED => {
            if let Ok(f) = std::fs::OpenOptions::new().write(true).open(&cache_path) {
                let _ = f.set_modified(std::time::SystemTime::now());
            }
            Ok(cached_registry)
        }
        Ok(resp) if resp.status() == reqwest::StatusCode::NOT_FOUND => Ok(cached_registry),
        Ok(resp) if resp.status().is_success() => {
            let etag = resp
                .headers()
                .get(reqwest::header::ETAG)
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_string());
            let last_modified = resp
                .headers()
                .get(reqwest::header::LAST_MODIFIED)
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_string());
            let bytes = resp.bytes().await.map_err(|e| e.to_string())?.to_vec();
            let parsed = serde_json::from_slice::<LicenseRegistry>(&bytes)
                .map_err(|e| format!("解析版权识别库失败: {}", e))?;
            let _ = tokio::fs::create_dir_all(&db.data_dir).await;
            let _ = tokio::fs::write(&cache_path, &bytes).await;
            let meta = PublicCatalogCacheMeta {
                url,
                etag,
                last_modified,
            };
            if let Ok(meta_bytes) = serde_json::to_vec(&meta) {
                let _ = tokio::fs::write(&meta_path, &meta_bytes).await;
            }
            Ok(Some(parsed))
        }
        Ok(_) | Err(_) => Ok(cached_registry),
    }
}

pub fn apply_license_registry_to_db(
    db: &Database,
    registry: &LicenseRegistry,
) -> Result<usize, String> {
    let announced = collect_custom_styles(
        registry
            .custom_styles
            .iter()
            .chain(registry.families.iter().filter_map(|f| f.style.as_ref())),
    );
    if let Ok(json) = serde_json::to_string(&announced) {
        let _ = db.set_meta("registry_custom_styles", &json);
    }
    let seeds: Vec<LicenseEvidence> = registry
        .families
        .iter()
        .filter(|f| f.license_url.is_some() || f.license_kind.is_some() || !f.license_scopes.is_empty())
        .map(|f| LicenseEvidence {
            family_key: f.family_key.clone(),
            license_url: f.license_url.clone().unwrap_or_default(),
            license_kind: f.license_kind.clone().unwrap_or_default(),
            proof: String::new(),
            scopes: f.license_scopes.clone(),
            updated_at: 0,
        })
        .collect();
    let curator_evidence_keys: HashSet<String> =
        seeds.iter().map(|s| s.family_key.clone()).collect();
    if !seeds.is_empty() {
        let _ = db.seed_license_evidence(&seeds);
    }
    let mut reference_evidence: BTreeMap<String, LicenseEvidence> = BTreeMap::new();
    let mut sha_map: HashMap<String, usize> = HashMap::new();
    let mut ps_map: HashMap<String, usize> = HashMap::new();
    let mut fam_map: HashMap<String, usize> = HashMap::new();

    for (idx, fam) in registry.families.iter().enumerate() {
        for sha in &fam.sha256s {
            let k = sha.trim().to_lowercase();
            if !k.is_empty() {
                sha_map.entry(k).or_insert(idx);
            }
        }
        for ps in &fam.ps_names {
            let k = ps.trim().to_lowercase();
            if !k.is_empty() {
                ps_map.entry(k).or_insert(idx);
            }
        }
        let primary_fk = normalize_family_match_key(&fam.family_key);
        if !primary_fk.is_empty() {
            fam_map.entry(primary_fk).or_insert(idx);
        }
        for fk in &fam.family_keys {
            let k = normalize_family_match_key(fk);
            if !k.is_empty() {
                fam_map.entry(k).or_insert(idx);
            }
        }
    }

    let mut sorted_rules = registry.rules.clone();
    sorted_rules.sort_by(|a, b| b.priority.cmp(&a.priority));

    let local_fonts = db.get_all_fonts()?;
    #[allow(clippy::type_complexity)]
    let mut pending: Vec<(
        String,
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Vec<String>,
    )> = Vec::new();

    for f in &local_fonts {
        if f.source_type == "public" || f.license_manual || f.license_source == "manual" {
            continue;
        }

        let fam_hit = sha_map
            .get(&f.file_sha256.trim().to_lowercase())
            .copied()
            .or_else(|| ps_map.get(&f.postscript_name.trim().to_lowercase()).copied())
            .or_else(|| {
                let cands = [
                    f.family_zh.as_deref().unwrap_or(""),
                    f.family_en.as_str(),
                    f.display_name.as_str(),
                ];
                cands.iter().find_map(|raw| {
                    let nk = normalize_family_match_key(raw);
                    if nk.is_empty() {
                        None
                    } else {
                        fam_map.get(&nk).copied()
                    }
                })
            });

        if let Some(idx) = fam_hit {
            let entry = &registry.families[idx];
            let valid_style = entry
                .style
                .as_deref()
                .filter(|s| crate::db::is_valid_style_category(s))
                .map(|s| s.to_string());
            pending.push((
                f.id.clone(),
                entry.license_tier.clone(),
                entry.license_note.clone(),
                valid_style,
                entry.brand.clone(),
                entry.script.clone(),
                entry.tags.clone(),
            ));
            continue;
        }

        // Generic rules (lowest level). Computed first so a reference match below can
        // keep the brand / style a rule gives.
        let meta_lower = format!(
            "{} {} {} {} {} {}",
            f.family_zh.as_deref().unwrap_or(""),
            f.family_en,
            f.full_name,
            f.display_name,
            f.postscript_name,
            f.copyright.as_deref().unwrap_or("")
        )
        .to_lowercase();
        let ps_lower = f.postscript_name.trim().to_lowercase();
        let rule_hit = sorted_rules.iter().find(|rule| {
            let kw_hit = rule
                .match_keywords
                .iter()
                .any(|kw| !kw.trim().is_empty() && meta_lower.contains(&kw.trim().to_lowercase()));
            let ps_hit = rule
                .ps_prefixes
                .iter()
                .any(|p| !p.trim().is_empty() && ps_lower.starts_with(&p.trim().to_lowercase()));
            kw_hit || ps_hit
        });

        // Level 4: built-in maoken.com reference, for fonts nobody has verified yet.
        // Folder defaults are the user's own choice and are left alone.
        if matches!(f.license_source.as_str(), "auto" | "ai" | "registry") {
            if let Some(entry) = crate::license_reference::lookup(f) {
                pending.push((
                    f.id.clone(),
                    entry.tier.clone(),
                    Some(entry.license_note()),
                    rule_hit
                        .and_then(|r| r.style.as_deref())
                        .filter(|s| crate::db::is_valid_style_category(s))
                        .map(|s| s.to_string()),
                    rule_hit.and_then(|r| r.brand.clone()),
                    None,
                    Vec::new(),
                ));
                let family_key = font_family_match_key(f);
                if !family_key.is_empty() && !curator_evidence_keys.contains(&family_key) {
                    reference_evidence
                        .entry(family_key.clone())
                        .or_insert_with(|| LicenseEvidence {
                            family_key,
                            license_url: entry.get_it_url(),
                            license_kind: entry.kind.clone(),
                            proof: String::new(),
                            scopes: entry.allowed_scopes(),
                            updated_at: 0,
                        });
                }
                continue;
            }
            if let Some(sys) = crate::system_fonts::lookup(f) {
                let os = crate::system_fonts::current_os();
                let tier = sys.effective_license_tier(os).to_string();
                let note = sys.resolved_note_zh(os);
                pending.push((
                    f.id.clone(),
                    tier,
                    Some(note),
                    rule_hit
                        .and_then(|r| r.style.as_deref())
                        .filter(|s| crate::db::is_valid_style_category(s))
                        .map(|s| s.to_string()),
                    rule_hit.and_then(|r| r.brand.clone()),
                    None,
                    Vec::new(),
                ));
                continue;
            }
        }

        // Level 5 fallback: priority rules
        if let Some(rule) = rule_hit {
            let valid_style = rule
                .style
                .as_deref()
                .filter(|s| crate::db::is_valid_style_category(s))
                .map(|s| s.to_string());
            pending.push((
                f.id.clone(),
                rule.license_tier.clone(),
                rule.note.clone(),
                valid_style,
                rule.brand.clone(),
                None,
                Vec::new(),
            ));
        }
    }

    if !reference_evidence.is_empty() {
        let seeds: Vec<LicenseEvidence> = reference_evidence.into_values().collect();
        let _ = db.seed_license_evidence(&seeds);
    }
    db.apply_registry_matches(&pending)
}

/// Applies the cached curator registry, or only the built-in license reference when
/// no registry has been downloaded yet.
pub fn apply_cached_license_registry_to_local(db: &Database) -> Result<usize, String> {
    let cache_path = db.data_dir.join("license-registry-cache.json");
    let cached = std::fs::read(&cache_path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<LicenseRegistry>(&bytes).ok());
    match cached {
        Some(registry) => apply_license_registry_to_db(db, &registry),
        None => apply_license_registry_to_db(
            db,
            &LicenseRegistry {
                version: 1,
                updated_at: 0,
                families: Vec::new(),
                rules: Vec::new(),
                custom_styles: Vec::new(),
            },
        ),
    }
}

async fn sync_via_cloud_api<F>(
    db: &Database,
    settings: &AppSettings,
    include_system: bool,
    cancel: &AtomicBool,
    on_progress: &F,
) -> Result<SyncSummary, String>
where
    F: Fn(TaskProgressEvent) + Send + Sync,
{
    let base = settings.cloud_api.worker_url.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err("请先填写 Cloudflare Workers API URL".to_string());
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;

    let local_fonts = db.get_all_fonts()?;
    let candidates = collect_upload_candidates(db, &local_fonts, settings, include_system)?;
    let total_candidates = candidates.len();

    on_progress(TaskProgressEvent {
        kind: "sync".to_string(),
        phase: "preparing".to_string(),
        current: 0,
        total: total_candidates,
        current_item: String::new(),
        done: false,
        cancelled: false,
    });

    if cancel.load(Ordering::SeqCst) {
        emit_sync_cancelled(on_progress, 0, total_candidates);
        return Ok(SyncSummary {
            ok: true,
            mode: "cloud_api".to_string(),
            uploaded: 0,
            downloaded_meta: 0,
            skipped: 0,
            errors: vec![],
            message: "云端同步已取消：已上传 0 个".to_string(),
        });
    }

    let mut uploaded = 0usize;
    let mut skipped = 0usize;
    let mut errors = Vec::new();
    let mut was_cancelled = false;

    for (idx, f) in candidates.iter().enumerate() {
        if cancel.load(Ordering::SeqCst) {
            was_cancelled = true;
            break;
        }
        if f.cloud_synced {
            skipped += 1;
            continue;
        }
        on_progress(TaskProgressEvent {
            kind: "sync".to_string(),
            phase: "cloud_api".to_string(),
            current: idx + 1,
            total: total_candidates,
            current_item: f.display_name.clone(),
            done: false,
            cancelled: false,
        });
        tokio::select! {
            biased;
            _ = wait_cancelled(cancel) => {
                was_cancelled = true;
                break;
            }
            res = upload_single_font(db, settings, f) => {
                match res {
                    Ok(_) => uploaded += 1,
                    Err(e) => {
                        if errors.len() < 8 {
                            errors.push(format!("{}: {}", f.display_name, e));
                        }
                    }
                }
            }
        }
    }

    if was_cancelled {
        emit_sync_cancelled(on_progress, uploaded, total_candidates);
        return Ok(SyncSummary {
            ok: errors.is_empty(),
            mode: "cloud_api".to_string(),
            uploaded,
            downloaded_meta: 0,
            skipped,
            errors,
            message: format!("云端同步已取消：已上传 {} 个", uploaded),
        });
    }

    // Push metadata batch with full internal JSON info & aliases
    let refreshed = db.get_all_fonts()?;
    let push_items: Vec<CloudManifestFont> = refreshed
        .iter()
        .filter(|f| f.cloud_synced && f.source_type != "public")
        .map(|f| {
            let key = f
                .cloud_key
                .clone()
                .unwrap_or_else(|| build_r2_font_key("shibafont/", &f.file_sha256, &f.file_ext));
            build_cloud_manifest_font(db, f, key, None)
        })
        .collect();

    let mut push_req = client
        .post(format!("{}/v1/sync/push", base))
        .json(&serde_json::json!({ "fonts": push_items }));
    if !settings.cloud_api.token.trim().is_empty() {
        push_req = push_req.bearer_auth(settings.cloud_api.token.trim());
    }
    tokio::select! {
        biased;
        _ = wait_cancelled(cancel) => {
            emit_sync_cancelled(on_progress, total_candidates, total_candidates);
            return Ok(SyncSummary {
                ok: errors.is_empty(),
                mode: "cloud_api".to_string(),
                uploaded,
                downloaded_meta: 0,
                skipped,
                errors,
                message: format!("云端同步已取消：已上传 {} 个", uploaded),
            });
        }
        res = push_req.send() => {
            if let Err(e) = res {
                errors.push(format!("推送元数据失败: {}", e));
            }
        }
    }

    // Pull changes
    let mut pull_req = client.get(format!("{}/v1/sync/changes?since=0", base));
    if !settings.cloud_api.token.trim().is_empty() {
        pull_req = pull_req.bearer_auth(settings.cloud_api.token.trim());
    }
    let mut downloaded_meta = 0usize;
    let pull_resp_opt = tokio::select! {
        biased;
        _ = wait_cancelled(cancel) => {
            emit_sync_cancelled(on_progress, total_candidates, total_candidates);
            return Ok(SyncSummary {
                ok: errors.is_empty(),
                mode: "cloud_api".to_string(),
                uploaded,
                downloaded_meta: 0,
                skipped,
                errors,
                message: format!("云端同步已取消：已上传 {} 个", uploaded),
            });
        }
        res = pull_req.send() => res.ok(),
    };
    if let Some(resp) = pull_resp_opt {
        if resp.status().is_success() {
            if let Ok(body) = resp.json::<serde_json::Value>().await {
                if let Some(arr) = body.get("fonts").and_then(|v| v.as_array()) {
                    let local_shas: std::collections::HashSet<String> =
                        refreshed.iter().map(|f| f.file_sha256.clone()).collect();
                    let mut parsed_remote_fonts = Vec::new();
                    let mut placeholders = Vec::new();
                    let mut cached_internals: Vec<(String, FontInternalInfo, Vec<String>)> =
                        Vec::new();
                    for item in arr {
                        if let Ok(cf) = serde_json::from_value::<CloudManifestFont>(item.clone()) {
                            if !local_shas.contains(&cf.sha256) {
                                let placeholder = cloud_font_to_placeholder(&cf);
                                if let Some(ref info) = cf.internal_info {
                                    cached_internals.push((
                                        placeholder.id.clone(),
                                        info.clone(),
                                        placeholder.name_aliases.clone(),
                                    ));
                                }
                                placeholders.push(placeholder);
                            }
                            parsed_remote_fonts.push(cf);
                        }
                    }
                    downloaded_meta = placeholders.len();
                    if !placeholders.is_empty() {
                        db.upsert_fonts_batch(&placeholders)?;
                        for (pid, info, aliases) in &cached_internals {
                            let _ = db.save_font_internal_info(pid, info, aliases);
                        }
                    }
                    let _ = apply_remote_licenses_to_local(db, &parsed_remote_fonts);
                }
            }
        }
    }

    on_progress(TaskProgressEvent {
        kind: "sync".to_string(),
        phase: "complete".to_string(),
        current: total_candidates,
        total: total_candidates,
        current_item: String::new(),
        done: true,
        cancelled: was_cancelled,
    });

    Ok(SyncSummary {
        ok: errors.is_empty(),
        mode: "cloud_api".to_string(),
        uploaded,
        downloaded_meta,
        skipped,
        errors,
        message: if was_cancelled {
            format!(
                "Workers API 同步已中止：已上传 {} 个，拉取云端索引 {} 个",
                uploaded, downloaded_meta
            )
        } else {
            format!(
                "Workers API 同步完成：上传 {} 个，拉取云端索引 {} 个，跳过 {} 个",
                uploaded, downloaded_meta, skipped
            )
        },
    })
}

pub async fn pull_cloud_index_only(db: &Database, settings: &AppSettings) -> Result<usize, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;

    let mut pulled_r2_etag: Option<(String, String)> = None;
    let remote_fonts: Vec<CloudManifestFont> = if settings.sync_mode == "cloud_api" {
        let base = settings.cloud_api.worker_url.trim().trim_end_matches('/');
        if base.is_empty() {
            return Ok(0);
        }
        let mut req = client.get(format!("{}/v1/sync/changes?since=0", base));
        if !settings.cloud_api.token.trim().is_empty() {
            req = req.bearer_auth(settings.cloud_api.token.trim());
        }
        let resp = req.send().await.map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("Workers 拉取云端索引失败: HTTP {}", resp.status()));
        }
        let body: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
        body.get("fonts")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| serde_json::from_value::<CloudManifestFont>(v.clone()).ok())
                    .collect()
            })
            .unwrap_or_default()
    } else {
        if validate_r2(&settings.r2).is_err() {
            return Ok(0);
        }
        let manifest_key = build_manifest_key(&settings.r2.prefix);
        let scope = build_r2_etag_scope(&settings.r2, &manifest_key);
        let cached_etag = read_cached_r2_manifest_etag(&db.data_dir, &scope);
        let head_etag = head_r2_manifest_etag(&client, &settings.r2, &manifest_key).await;
        if let (Some(prev), Some(remote)) = (cached_etag.as_deref(), head_etag.as_deref()) {
            let has_local_entries = db.get_all_fonts().map(|v| !v.is_empty()).unwrap_or(false);
            if prev == remote && has_local_entries {
                return Ok(0);
            }
        }
        let (manifest, get_etag) =
            fetch_r2_manifest_with_etag(&client, &settings.r2, &manifest_key).await;
        if let Some(etag) = get_etag.or(head_etag) {
            pulled_r2_etag = Some((scope, etag));
        }
        manifest.fonts
    };

    if remote_fonts.is_empty() {
        return Ok(0);
    }

    let local_fonts = db.get_all_fonts()?;
    let local_shas: HashSet<String> = local_fonts.iter().map(|f| f.file_sha256.clone()).collect();
    let mut placeholders = Vec::new();
    let mut cached_internals: Vec<(String, FontInternalInfo, Vec<String>)> = Vec::new();

    for cf in &remote_fonts {
        if !local_shas.contains(&cf.sha256) {
            let placeholder = cloud_font_to_placeholder(cf);
            if let Some(ref info) = cf.internal_info {
                cached_internals.push((
                    placeholder.id.clone(),
                    info.clone(),
                    placeholder.name_aliases.clone(),
                ));
            }
            placeholders.push(placeholder);
        }
    }

    let count = placeholders.len();
    if !placeholders.is_empty() {
        db.upsert_fonts_batch(&placeholders)?;
        for (pid, info, aliases) in &cached_internals {
            let _ = db.save_font_internal_info(pid, info, aliases);
        }
    }
    let _ = apply_remote_licenses_to_local(db, &remote_fonts);
    if let Some((scope, etag)) = pulled_r2_etag {
        write_cached_r2_manifest_etag(&db.data_dir, &scope, &etag);
    }
    Ok(count)
}

pub async fn resolve_and_install_fonts(
    db: &Database,
    activator: &SessionActivator,
    settings: &AppSettings,
    names: Vec<String>,
    auto_download: bool,
    install_mode: &str,
    sync_cloud_first: bool,
) -> Result<ResolveFontsReport, String> {
    let mut clean_names = Vec::new();
    let mut seen = HashSet::new();
    for n in names {
        let trimmed = n.trim().to_string();
        if trimmed.is_empty() {
            continue;
        }
        if seen.insert(trimmed.to_lowercase()) {
            clean_names.push(trimmed);
        }
    }

    if sync_cloud_first {
        let _ = pull_cloud_index_only(db, settings).await;
    }

    let mut all_fonts = db.get_all_fonts()?;
    // If not synced yet and at least one font isn't matched locally, try pulling private cloud index once
    if !sync_cloud_first
        && clean_names
            .iter()
            .any(|name| match_font_by_name(&all_fonts, name).is_none())
    {
        if let Ok(pulled) = pull_cloud_index_only(db, settings).await {
            if pulled > 0 {
                all_fonts = db.get_all_fonts()?;
            }
        }
    }

    // Always check remote public source via conditional ETag (304 when unchanged) whenever unmatched fonts remain
    let unmatched_names: Vec<String> = clean_names
        .iter()
        .filter(|name| match_font_by_name(&all_fonts, name).is_none())
        .cloned()
        .collect();
    let public_matches =
        resolve_names_from_public_source(db, settings, &unmatched_names, true).await;

    let mut items = Vec::with_capacity(clean_names.len());
    let mut matched = 0usize;
    let mut downloaded = 0usize;
    let mut installed_or_activated = 0usize;
    let mut not_found = 0usize;

    for req_name in clean_names {
        let local_match = match_font_by_name(&all_fonts, &req_name);
        let (mut font, matched_by, from_public_match) = if let Some((f, by)) = local_match {
            (f, by, None)
        } else if let Some(pub_m) = public_matches.get(&req_name.to_lowercase()) {
            (pub_m.font.clone(), pub_m.matched_by.clone(), Some(pub_m))
        } else {
            not_found += 1;
            items.push(FontResolveItem {
                requested_name: req_name,
                status: "not_found".to_string(),
                matched_by: None,
                font: None,
                message: "本地与云端索引中均未找到匹配字体".to_string(),
            });
            continue;
        };

        matched += 1;
        if font.is_installed {
            installed_or_activated += 1;
            items.push(FontResolveItem {
                requested_name: req_name,
                status: "already_installed".to_string(),
                matched_by: Some(matched_by),
                message: format!("系统已安装「{}」", font.display_name),
                font: Some(font),
            });
            continue;
        }

        let needs_download = font.file_path.starts_with("cloud://")
            || ((font.cloud_synced || font.source_type == "public")
                && !Path::new(&font.file_path).is_file());
        if needs_download {
            if !auto_download {
                let msg = if from_public_match.is_some() || font.source_type == "public" {
                    format!("官方免费商用字库匹配到「{}」（待按需下载）", font.display_name)
                } else {
                    format!("匹配到云端字体「{}」（待下载）", font.display_name)
                };
                items.push(FontResolveItem {
                    requested_name: req_name,
                    status: "matched_cloud".to_string(),
                    matched_by: Some(matched_by),
                    message: msg,
                    font: Some(font),
                });
                continue;
            }
            if let Some(pub_m) = from_public_match {
                match download_public_font_to_cache(db, &font, &pub_m.download_url).await {
                    Ok(local_path) => {
                        downloaded += 1;
                        font.file_path = local_path;
                        font.cloud_synced = false;
                        font.source_type = "public".to_string();
                        let _ = db.upsert_fonts_batch(&[font.clone()]);
                        if let Some(ref info) = pub_m.internal_info {
                            let _ = db.save_font_internal_info(&font.id, info, &font.name_aliases);
                        }
                    }
                    Err(e) => {
                        items.push(FontResolveItem {
                            requested_name: req_name,
                            status: "matched_cloud".to_string(),
                            matched_by: Some(matched_by),
                            message: format!("匹配到「{}」，但按需下载失败: {}", font.display_name, e),
                            font: Some(font),
                        });
                        continue;
                    }
                }
            } else {
                match download_font_from_cloud(db, settings, &font).await {
                    Ok(local_path) => {
                        downloaded += 1;
                        font.file_path = local_path;
                        if font.source_type != "public" {
                            font.cloud_synced = true;
                        }
                    }
                    Err(e) => {
                        items.push(FontResolveItem {
                            requested_name: req_name,
                            status: "matched_cloud".to_string(),
                            matched_by: Some(matched_by),
                            message: format!("匹配到「{}」，但自动下载失败: {}", font.display_name, e),
                            font: Some(font),
                        });
                        continue;
                    }
                }
            }
        }

        let target_path = Path::new(&font.file_path);
        if install_mode == "install" {
            let preferred_dir = {
                let raw = settings.windows_migration_target_dir.trim();
                if raw.is_empty() {
                    None
                } else {
                    Some(std::path::PathBuf::from(raw))
                }
            };
            match install_font_for_user_with_options(
                target_path,
                &font.display_name,
                settings.windows_shortcut_install,
                preferred_dir.as_deref(),
            ) {
                Ok(installed_path) => {
                    let installed_str = installed_path.to_string_lossy().to_string();
                    let _ = db.mark_font_installed(&font.id, &installed_str);
                    font.is_installed = true;
                    font.is_activated = true;
                    font.file_path = installed_str;
                    installed_or_activated += 1;
                    let status = if needs_download {
                        "downloaded_and_installed"
                    } else {
                        "installed"
                    };
                    let msg = if needs_download {
                        format!("已从云端下载并永久安装「{}」", font.display_name)
                    } else {
                        format!("已永久安装「{}」到系统用户字体库", font.display_name)
                    };
                    items.push(FontResolveItem {
                        requested_name: req_name,
                        status: status.to_string(),
                        matched_by: Some(matched_by),
                        font: Some(font),
                        message: msg,
                    });
                }
                Err(e) => {
                    items.push(FontResolveItem {
                        requested_name: req_name,
                        status: "matched_cloud".to_string(),
                        matched_by: Some(matched_by),
                        font: Some(font),
                        message: format!("安装失败: {}", e),
                    });
                }
            }
        } else {
            match activator.activate(&font.file_path) {
                Ok(()) => {
                    let _ = db.set_font_activated(&font.id, true);
                    font.is_activated = true;
                    installed_or_activated += 1;
                    let status = if needs_download {
                        "downloaded_and_activated"
                    } else {
                        "activated"
                    };
                    let msg = if needs_download {
                        format!("已从云端下载并临时激活「{}」", font.display_name)
                    } else {
                        format!("已临时激活「{}」", font.display_name)
                    };
                    items.push(FontResolveItem {
                        requested_name: req_name,
                        status: status.to_string(),
                        matched_by: Some(matched_by),
                        font: Some(font),
                        message: msg,
                    });
                }
                Err(e) => {
                    items.push(FontResolveItem {
                        requested_name: req_name,
                        status: "matched_cloud".to_string(),
                        matched_by: Some(matched_by),
                        font: Some(font),
                        message: format!("激活失败: {}", e),
                    });
                }
            }
        }
    }

    Ok(ResolveFontsReport {
        total: items.len(),
        matched,
        downloaded,
        installed_or_activated,
        not_found,
        items,
    })
}

fn default_package_folder_name(project_dir: &Path) -> String {
    let base = project_dir
        .file_name()
        .and_then(|s| s.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    match base {
        Some(name) => {
            let candidate = format!("{}_Fonts", name);
            sanitize_folder_segment(Some(&candidate))
        }
        None => "Fonts".to_string(),
    }
}

fn sanitize_folder_segment(raw: Option<&str>) -> String {
    let cleaned: String = raw
        .unwrap_or("Fonts")
        .trim()
        .chars()
        .map(|c| {
            if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.').trim();
    if trimmed.is_empty() {
        "Fonts".to_string()
    } else {
        trimmed.to_string()
    }
}

fn sanitize_font_file_name(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .map(|c| {
            if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        "font.ttf".to_string()
    } else {
        trimmed.to_string()
    }
}

pub async fn package_fonts_to_folder(
    db: &Database,
    settings: &AppSettings,
    names: Vec<String>,
    project_dir: &Path,
    folder_name: Option<&str>,
    document_name: Option<&str>,
    app_label: Option<&str>,
    auto_download: bool,
    sync_cloud_first: bool,
    skip_restricted: bool,
) -> Result<PackageFontsReport, String> {
    if !project_dir.is_dir() {
        return Err(format!(
            "项目目录不存在或不可访问: {}",
            project_dir.display()
        ));
    }

    let mut clean_names = Vec::new();
    let mut seen_names = HashSet::new();
    for n in names {
        let trimmed = n.trim().to_string();
        if trimmed.is_empty() {
            continue;
        }
        if seen_names.insert(trimmed.to_lowercase()) {
            clean_names.push(trimmed);
        }
    }
    if clean_names.is_empty() {
        return Err("没有可打包的字体名称".to_string());
    }

    let safe_folder = match folder_name.map(str::trim).filter(|s| !s.is_empty()) {
        Some(custom) => sanitize_folder_segment(Some(custom)),
        None => default_package_folder_name(project_dir),
    };
    let target_dir = project_dir.join(&safe_folder);
    std::fs::create_dir_all(&target_dir)
        .map_err(|e| format!("创建字体打包文件夹失败 ({}): {}", target_dir.display(), e))?;

    if sync_cloud_first {
        let _ = pull_cloud_index_only(db, settings).await;
    }

    let mut all_fonts = db.get_all_fonts()?;
    if !sync_cloud_first
        && clean_names
            .iter()
            .any(|name| match_font_by_name(&all_fonts, name).is_none())
    {
        if let Ok(pulled) = pull_cloud_index_only(db, settings).await {
            if pulled > 0 {
                all_fonts = db.get_all_fonts()?;
            }
        }
    }

    let unmatched_names: Vec<String> = clean_names
        .iter()
        .filter(|name| match_font_by_name(&all_fonts, name).is_none())
        .cloned()
        .collect();
    let public_matches =
        resolve_names_from_public_source(db, settings, &unmatched_names, true).await;

    let mut seen_sources: HashSet<String> = HashSet::new();
    let mut used_dest_names: HashSet<String> = HashSet::new();
    let mut files: Vec<PackagedFontFile> = Vec::new();
    let mut missing_names: Vec<String> = Vec::new();
    let mut downloaded_count = 0usize;
    let mut total_bytes = 0u64;

    for req_name in &clean_names {
        let local_match = match_font_by_name(&all_fonts, req_name);
        let (mut font, from_public_match) = if let Some((f, _matched_by)) = local_match {
            (f, None)
        } else if let Some(pub_m) = public_matches.get(&req_name.to_lowercase()) {
            (pub_m.font.clone(), Some(pub_m))
        } else {
            missing_names.push(req_name.clone());
            continue;
        };

        if skip_restricted && font.license_tier == "restricted" {
            missing_names.push(format!("{} (已跳过：禁止商用/高风险)", req_name));
            continue;
        }

        let needs_download = font.file_path.starts_with("cloud://")
            || ((font.cloud_synced || font.source_type == "public")
                && !Path::new(&font.file_path).is_file());
        if needs_download {
            if !auto_download {
                missing_names.push(req_name.clone());
                continue;
            }
            if let Some(pub_m) = from_public_match {
                match download_public_font_to_cache(db, &font, &pub_m.download_url).await {
                    Ok(local_path) => {
                        downloaded_count += 1;
                        font.file_path = local_path;
                    }
                    Err(_) => {
                        missing_names.push(req_name.clone());
                        continue;
                    }
                }
            } else {
                match download_font_from_cloud(db, settings, &font).await {
                    Ok(local_path) => {
                        downloaded_count += 1;
                        font.file_path = local_path;
                    }
                    Err(_) => {
                        missing_names.push(req_name.clone());
                        continue;
                    }
                }
            }
        }

        let src_path = Path::new(&font.file_path);
        if !src_path.is_file() {
            missing_names.push(req_name.clone());
            continue;
        }

        let source_key = if !font.file_sha256.trim().is_empty() {
            format!("sha:{}", font.file_sha256.to_ascii_lowercase())
        } else {
            format!("path:{}", font.file_path.to_ascii_lowercase())
        };
        if !seen_sources.insert(source_key) {
            continue;
        }

        let base_file_name = if !font.file_name.trim().is_empty() {
            sanitize_font_file_name(&font.file_name)
        } else {
            let fallback = src_path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("font.ttf");
            sanitize_font_file_name(fallback)
        };

        let base_path = Path::new(&base_file_name);
        let stem = base_path
            .file_stem()
            .and_then(|s| s.to_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("font");
        let ext = base_path.extension().and_then(|s| s.to_str()).unwrap_or("");

        let mut candidate_name = base_file_name.clone();
        let mut suffix_idx = 2usize;
        while !used_dest_names.insert(candidate_name.to_ascii_lowercase()) {
            candidate_name = if ext.is_empty() {
                format!("{}_{}", stem, suffix_idx)
            } else {
                format!("{}_{}.{}", stem, suffix_idx, ext)
            };
            suffix_idx += 1;
        }

        let dest_path = target_dir.join(&candidate_name);
        let copied_bytes = std::fs::copy(src_path, &dest_path).map_err(|e| {
            format!(
                "复制字体文件失败 ({} -> {}): {}",
                src_path.display(),
                dest_path.display(),
                e
            )
        })?;
        total_bytes = total_bytes.saturating_add(copied_bytes);

        files.push(PackagedFontFile {
            requested_name: req_name.clone(),
            display_name: font.display_name.clone(),
            postscript_name: font.postscript_name.clone(),
            file_name: candidate_name,
            dest_path: dest_path.to_string_lossy().to_string(),
            file_size: copied_bytes,
            license_tier: font.license_tier.clone(),
            license_note: font.license_note.clone(),
        });
    }

    let doc_label = document_name
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or("当前项目");
    let app_str = app_label
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or("ShibaFont");

    let mut manifest = String::new();
    manifest.push_str("ShibaFont 项目字体打包清单\n");
    manifest.push_str("========================================\n");
    manifest.push_str(&format!("来源应用: {}\n", app_str));
    manifest.push_str(&format!("文档名称: {}\n", doc_label));
    manifest.push_str(&format!(
        "生成时间: {}\n",
        Utc::now().format("%Y-%m-%d %H:%M:%S UTC")
    ));
    manifest.push_str(&format!("打包目录: {}\n", target_dir.display()));
    let restricted_count = files.iter().filter(|f| f.license_tier == "restricted").count();
    let check_count = files.iter().filter(|f| f.license_tier == "commercial_check").count();
    manifest.push_str(&format!(
        "统计: 请求 {} 款 · 成功打包 {} 款 · 云端下载 {} 款 · 未找到/跳过 {} 款\n",
        clean_names.len(),
        files.len(),
        downloaded_count,
        missing_names.len()
    ));
    if restricted_count > 0 || check_count > 0 {
        manifest.push_str(&format!(
            "版权提示: 含禁止商用/高风险字体 {} 款、待核查字体 {} 款，商业发布前请务必确认授权。\n",
            restricted_count, check_count
        ));
    }
    manifest.push('\n');

    if !files.is_empty() {
        manifest.push_str("[已打包字体]\n");
        for (idx, f) in files.iter().enumerate() {
            let note_part = f
                .license_note
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|n| format!(" | 授权备注: {}", n))
                .unwrap_or_default();
            manifest.push_str(&format!(
                "{}. {}  (请求名: {} | PostScript: {} | 授权: {}{} | {:.1} KB)\n",
                idx + 1,
                f.file_name,
                f.requested_name,
                f.postscript_name,
                f.license_tier,
                note_part,
                (f.file_size as f64) / 1024.0
            ));
        }
        manifest.push('\n');
    }

    if !missing_names.is_empty() {
        manifest.push_str("[未匹配或未能打包的字体]\n");
        for m in &missing_names {
            manifest.push_str(&format!("- {}\n", m));
        }
    }

    let readme_path = target_dir.join("README-Fonts.txt");
    let _ = std::fs::write(&readme_path, manifest.as_bytes());

    Ok(PackageFontsReport {
        target_dir: target_dir.to_string_lossy().to_string(),
        project_dir: project_dir.to_string_lossy().to_string(),
        document_name: doc_label.to_string(),
        total_requested: clean_names.len(),
        packaged_count: files.len(),
        downloaded_count,
        missing_names,
        total_bytes,
        files,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    #[test]
    fn builds_deduplicated_r2_font_key() {
        let key = build_r2_font_key("shibafont", "abcdef123456", ".OTF");
        assert_eq!(key, "shibafont/fonts/ab/abcdef123456.otf");
    }

    #[test]
    fn signs_r2_sigv4_headers_deterministically() {
        let dt = Utc.with_ymd_and_hms(2026, 12, 2, 10, 0, 0).unwrap();
        let (url, headers) = sign_s3_v4_headers(
            "PUT",
            "https://demo123.r2.cloudflarestorage.com",
            "fonts-bucket",
            "shibafont/fonts/ab/abcdef.ttf",
            "",
            "AKIAEXAMPLE",
            "SECRETEXAMPLE",
            b"hello",
            Some("application/octet-stream"),
            dt,
        )
        .expect("sigv4");

        assert_eq!(
            url,
            "https://demo123.r2.cloudflarestorage.com/fonts-bucket/shibafont/fonts/ab/abcdef.ttf"
        );
        let auth = headers
            .get(AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .unwrap();
        assert!(auth.starts_with("AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE/20261202/auto/s3/aws4_request"));
        assert!(auth.contains("SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date"));
        assert_eq!(
            headers.get("x-amz-date").unwrap().to_str().unwrap(),
            "20261202T100000Z"
        );
    }

    #[test]
    fn cloud_manifest_v2_roundtrips_internal_info_and_reads_v1() {
        let v1_json = r#"{
            "version": 1,
            "updatedAt": 1700000000,
            "fonts": [{
                "sha256": "abc123",
                "cloudKey": "shibafont/fonts/ab/abc123.ttf",
                "fileName": "Legacy.ttf",
                "fileExt": "ttf",
                "fileSize": 1000,
                "displayName": "传统字体",
                "familyZh": "传统字体",
                "familyEn": "Legacy Font",
                "subfamily": "Regular",
                "postscriptName": "LegacyFont-Regular",
                "fullName": "Legacy Font Regular",
                "weightClass": 400,
                "isItalic": false,
                "isFavorite": false,
                "tags": [],
                "updatedAt": 1700000000
            }]
        }"#;
        let parsed_v1: CloudManifest = serde_json::from_str(v1_json).expect("parse v1");
        assert_eq!(parsed_v1.fonts.len(), 1);
        assert!(parsed_v1.fonts[0].name_aliases.is_empty());
        assert!(parsed_v1.fonts[0].internal_info.is_none());

        let v2_entry = CloudManifestFont {
            sha256: "def456".into(),
            cloud_key: "shibafont/fonts/de/def456.otf".into(),
            file_name: "SourceHanSans.otf".into(),
            file_ext: "otf".into(),
            file_size: 2048,
            display_name: "思源黑体".into(),
            family_zh: Some("思源黑体".into()),
            family_en: "Source Han Sans SC".into(),
            subfamily: "Bold".into(),
            postscript_name: "SourceHanSansSC-Bold".into(),
            full_name: "Source Han Sans SC Bold".into(),
            weight_class: 700,
            width_ratio: 0.0,
            is_italic: false,
            is_variable: true,
            variable_axes: vec![FontAxisInfo {
                tag: "wght".into(),
                min_value: 250.0,
                default_value: 400.0,
                max_value: 900.0,
            }],
            detected_scripts: vec![],
            name_aliases: vec![
                "思源黑体".into(),
                "Source Han Sans SC".into(),
                "SourceHanSansSC-Bold".into(),
            ],
            license_tier: "open_source".into(),
            license_manual: false,
            license_source: "auto".into(),
            license_note: None,
            license_expires_at: None,
            style_override: None,
            brand_override: None,
            script_override: None,
            internal_info: None,
            download_url: None,
            preview_key: None,
            is_favorite: true,
            tags: vec!["UI".into()],
            updated_at: 1700000500,
        };
        let placeholder = cloud_font_to_placeholder(&v2_entry);
        assert!(placeholder.is_variable);
        assert_eq!(placeholder.variable_axes.len(), 1);
        assert!(placeholder
            .name_aliases
            .iter()
            .any(|a| a == "SourceHanSansSC-Bold"));
    }

    #[tokio::test]
    async fn packages_matched_fonts_into_project_sibling_folder_with_dedup_and_manifest() {
        let db = Database::open_in_memory().expect("open mem db");
        let root = std::env::temp_dir().join(format!(
            "shibafont_pkg_test_{}",
            uuid::Uuid::new_v4().simple()
        ));
        let src_dir = root.join("font_sources");
        let project_dir = root.join("client_project");
        std::fs::create_dir_all(&src_dir).unwrap();
        std::fs::create_dir_all(&project_dir).unwrap();

        let src_a = src_dir.join("FontA.otf");
        let src_b_1 = src_dir.join("dir1").join("SharedName.ttf");
        let src_b_2 = src_dir.join("dir2").join("SharedName.ttf");
        std::fs::create_dir_all(src_b_1.parent().unwrap()).unwrap();
        std::fs::create_dir_all(src_b_2.parent().unwrap()).unwrap();
        std::fs::write(&src_a, b"FONT_DATA_A").unwrap();
        std::fs::write(&src_b_1, b"FONT_DATA_B1").unwrap();
        std::fs::write(&src_b_2, b"FONT_DATA_B2_DIFFERENT").unwrap();

        let make_font = |id: &str, sha: &str, path: &Path, ps: &str, fam: &str, fname: &str| FontRecord {
            id: id.into(),
            file_path: path.to_string_lossy().to_string(),
            file_name: fname.into(),
            file_ext: "otf".into(),
            file_size: 12,
            file_sha256: sha.into(),
            source_type: "folder".into(),
            folder_id: None,
            display_name: fam.into(),
            family_zh: None,
            family_en: fam.into(),
            subfamily: "Regular".into(),
            postscript_name: ps.into(),
            full_name: fam.into(),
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
            is_installed: true,
            is_activated: true,
            is_favorite: false,
            tags: vec![],
            collection_ids: vec![],
            name_aliases: vec![ps.into(), fam.into()],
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

        db.upsert_fonts_batch(&[
            make_font("1", "sha_a", &src_a, "BrandSans-Bold", "Brand Sans", "FontA.otf"),
            make_font("2", "sha_b1", &src_b_1, "SerifOne-Regular", "Serif One", "SharedName.ttf"),
            make_font("3", "sha_b2", &src_b_2, "SerifTwo-Regular", "Serif Two", "SharedName.ttf"),
        ])
        .unwrap();

        let mut settings = AppSettings::default();
        settings.public_catalog.enabled = false;
        let report = package_fonts_to_folder(
            &db,
            &settings,
            vec![
                "BrandSans-Bold".into(),
                "Brand Sans".into(), // Same font via family alias -> must deduplicate by sha256
                "SerifOne-Regular".into(),
                "SerifTwo-Regular".into(), // Colliding file_name SharedName.ttf -> SharedName_2.ttf
                "MissingFont-Italic".into(),
            ],
            &project_dir,
            Some("../Fonts:Pack?"),
            Some("海报.psd"),
            Some("Photoshop"),
            false,
            false,
            false,
        )
        .await
        .expect("package");

        let expected_target = project_dir.join("_Fonts_Pack_");
        assert_eq!(Path::new(&report.target_dir), expected_target);
        assert!(expected_target.is_dir());
        assert_eq!(report.packaged_count, 3);
        assert_eq!(report.missing_names, vec!["MissingFont-Italic".to_string()]);
        assert!(expected_target.join("FontA.otf").is_file());
        assert!(expected_target.join("SharedName.ttf").is_file());
        assert!(expected_target.join("SharedName_2.ttf").is_file());
        let readme = std::fs::read_to_string(expected_target.join("README-Fonts.txt")).unwrap();
        assert!(readme.contains("海报.psd"));
        assert!(readme.contains("MissingFont-Italic"));

        // Default folder name (None) uses "<project_dir_name>_Fonts" beside the source file
        let named_project_dir = root.join("双十一活动KV");
        std::fs::create_dir_all(&named_project_dir).unwrap();
        let default_report = package_fonts_to_folder(
            &db,
            &settings,
            vec!["BrandSans-Bold".into()],
            &named_project_dir,
            None,
            Some("主视觉.psd"),
            Some("Photoshop"),
            false,
            false,
            false,
        )
        .await
        .expect("default folder name package");
        let expected_default = named_project_dir.join("双十一活动KV_Fonts");
        assert_eq!(Path::new(&default_report.target_dir), expected_default);
        assert!(expected_default.join("FontA.otf").is_file());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn resolves_public_manifest_url_from_domain_and_direct_json_url() {
        let (m1, b1) =
            resolve_public_manifest_and_asset_base("https://fonts.example.com/", "shibafont/")
                .unwrap();
        assert_eq!(m1, "https://fonts.example.com/shibafont/public-index.json");
        assert_eq!(b1, "https://fonts.example.com");

        let (m2, b2) = resolve_public_manifest_and_asset_base(
            "https://fonts.example.com/shibafont/manifest.json",
            "shibafont/",
        )
        .unwrap();
        assert_eq!(m2, "https://fonts.example.com/shibafont/manifest.json");
        assert_eq!(b2, "https://fonts.example.com");

        assert!(build_public_object_url("https://fonts.example.com", "../secret").is_err());
        assert!(build_public_object_url("https://fonts.example.com", "https://evil.test/x").is_err());
        assert!(resolve_public_manifest_and_asset_base("ftp://invalid.test", "shibafont/").is_err());
    }

    #[test]
    fn public_manifest_candidates_prefer_slim_index_with_manifest_fallback() {
        let (c1, b1) = resolve_public_manifest_candidates_and_asset_base(
            "https://fonts.example.com",
            "shibafont/",
        )
        .unwrap();
        assert_eq!(
            c1,
            vec![
                "https://fonts.example.com/shibafont/public-index.json".to_string(),
                "https://fonts.example.com/shibafont/manifest.json".to_string(),
            ]
        );
        assert_eq!(b1, "https://fonts.example.com");

        let (c2, b2) = resolve_public_manifest_candidates_and_asset_base(
            "https://fonts.example.com/shibafont/public-index.json",
            "shibafont/",
        )
        .unwrap();
        assert_eq!(
            c2,
            vec!["https://fonts.example.com/shibafont/public-index.json".to_string()]
        );
        assert_eq!(b2, "https://fonts.example.com");
    }

    #[test]
    fn slim_public_index_strips_bloat_preserves_aliases_and_shrinks_payload() {
        use crate::models::{FontNameEntry, FontTableEntry};

        let internal_info = FontInternalInfo {
            font_id: "f1".into(),
            file_path: "/fonts/Test.otf".into(),
            file_name: "Test.otf".into(),
            file_ext: "otf".into(),
            file_size: 102400,
            file_sha256: "deadbeef123456".into(),
            face_count: 1,
            units_per_em: 1000,
            number_of_glyphs: 9000,
            ascender: 880,
            descender: -120,
            line_gap: 0,
            cap_height: Some(700),
            x_height: Some(500),
            bbox: [-100, -200, 1100, 900],
            underline_position: Some(-100),
            underline_thickness: Some(50),
            strikeout_position: Some(300),
            strikeout_thickness: Some(50),
            weight_class: 400,
            width_class: 5,
            is_regular: true,
            is_bold: false,
            is_italic: false,
            is_monospaced: false,
            is_variable: true,
            permissions: Some("Installable".into()),
            axes: vec![FontAxisInfo {
                tag: "wght".into(),
                min_value: 100.0,
                default_value: 400.0,
                max_value: 900.0,
            }],
            scripts: vec!["hani".into(), "latn".into()],
            opentype_features: vec!["liga".into(), "kern".into()],
            tables: vec![
                FontTableEntry { tag: "CFF ".into(), size: 80000 },
                FontTableEntry { tag: "GSUB".into(), size: 12000 },
            ],
            names: vec![FontNameEntry {
                name_id: 16,
                label: "Typographic Family".into(),
                platform: "Windows".into(),
                language_id: 1033,
                language: "en-US".into(),
                value: "HiddenTypographicAlias".into(),
            }],
        };

        let entry = CloudManifestFont {
            sha256: "deadbeef123456".into(),
            cloud_key: "shibafont/fonts/de/deadbeef123456.otf".into(),
            file_name: "Test.otf".into(),
            file_ext: "otf".into(),
            file_size: 102400,
            display_name: "测试商用黑体".into(),
            family_zh: Some("测试商用黑体".into()),
            family_en: "Test Commercial Sans".into(),
            subfamily: "Regular".into(),
            postscript_name: "TestCommercialSans-Regular".into(),
            full_name: "Test Commercial Sans Regular".into(),
            weight_class: 400,
            width_ratio: 0.0,
            is_italic: false,
            is_variable: true,
            variable_axes: internal_info.axes.clone(),
            detected_scripts: vec![],
            name_aliases: vec!["测试商用黑体".into(), "Test Commercial Sans".into()],
            license_tier: "free_commercial".into(),
            license_manual: false,
            license_source: "auto".into(),
            license_note: None,
            license_expires_at: None,
            style_override: None,
            brand_override: None,
            script_override: None,
            internal_info: Some(internal_info),
            download_url: None,
            preview_key: None,
            is_favorite: true,
            tags: vec!["标题".into(), "UI".into()],
            updated_at: 1700000000,
        };

        let full_manifest = CloudManifest {
            version: 2,
            slim: false,
            updated_at: 1700000000,
            public_base_url: None,
            fonts: vec![entry.clone()],
            restricted_count: 0,
        };
        let full_pretty_bytes = serde_json::to_vec_pretty(&full_manifest).unwrap();
        let slim_bytes =
            build_public_slim_index_bytes(&[entry], 1700000000, None).unwrap();
        let slim_str = String::from_utf8(slim_bytes.clone()).unwrap();

        assert!(!slim_str.contains('\n'));
        assert!(!slim_str.contains("internalInfo"));
        assert!(!slim_str.contains("variableAxes"));
        assert!(!slim_str.contains("tables"));
        assert!(!slim_str.contains("isFavorite"));
        assert!(!slim_str.contains("tags"));
        assert!(slim_bytes.len() * 2 < full_pretty_bytes.len());

        let parsed = parse_public_manifest_bytes(&slim_bytes).expect("parse slim index");
        assert!(parsed.slim);
        assert_eq!(parsed.fonts.len(), 1);
        let rec = public_manifest_entry_to_record(&parsed.fonts[0]);
        assert!(rec
            .name_aliases
            .iter()
            .any(|a| a == "HiddenTypographicAlias"));
        let matched = match_font_by_name(&[rec], "HiddenTypographicAlias");
        assert!(matched.is_some());
    }

    #[test]
    fn parses_public_manifest_object_and_raw_array_and_marks_free_commercial() {
        let obj_json = r#"{
            "version": 2,
            "updatedAt": 1700000000,
            "fonts": [{
                "sha256": "112233445566",
                "cloudKey": "shibafont/fonts/11/112233445566.ttf",
                "fileName": "FreeSans.ttf",
                "fileExt": "ttf",
                "fileSize": 4096,
                "displayName": "免费黑体",
                "familyZh": "免费黑体",
                "familyEn": "Free Sans",
                "subfamily": "Regular",
                "postscriptName": "FreeSans-Regular",
                "fullName": "Free Sans Regular",
                "weightClass": 400,
                "isItalic": false,
                "licenseTier": "commercial_check"
            }]
        }"#
        .as_bytes();
        let m1 = parse_public_manifest_bytes(obj_json).expect("parse object manifest");
        assert_eq!(m1.fonts.len(), 1);
        let rec1 = public_manifest_entry_to_record(&m1.fonts[0]);
        assert_eq!(rec1.source_type, "public");
        assert!(!rec1.cloud_synced);
        assert_eq!(rec1.license_tier, "free_commercial");
        assert_eq!(
            rec1.file_path,
            "cloud://public/shibafont/fonts/11/112233445566.ttf"
        );

        let arr_json = br#"[{
            "sha256": "aabbccddeeff",
            "cloudKey": "shibafont/fonts/aa/aabbccddeeff.otf",
            "fileName": "OpenSerif.otf",
            "fileExt": "otf",
            "fileSize": 2048,
            "displayName": "Open Serif",
            "familyZh": null,
            "familyEn": "Open Serif",
            "subfamily": "Regular",
            "postscriptName": "OpenSerif-Regular",
            "fullName": "Open Serif Regular",
            "weightClass": 400,
            "isItalic": false,
            "licenseTier": "open_source"
        }]"#;
        let m2 = parse_public_manifest_bytes(arr_json).expect("parse array manifest");
        assert_eq!(m2.fonts.len(), 1);
        let rec2 = public_manifest_entry_to_record(&m2.fonts[0]);
        assert_eq!(rec2.source_type, "public");
        assert!(!rec2.cloud_synced);
        assert_eq!(rec2.license_tier, "open_source");
    }

    #[tokio::test]
    async fn upload_single_font_rejects_public_font_and_unconfigured_private_r2() {
        let db = Database::open_in_memory().expect("open mem db");
        let settings = AppSettings::default();
        assert!(!is_private_cloud_configured(&settings));

        let make_rec = |source_type: &str| FontRecord {
            id: "f1".into(),
            file_path: "/tmp/nonexistent.ttf".into(),
            file_name: "Test.ttf".into(),
            file_ext: "ttf".into(),
            file_size: 100,
            file_sha256: "abc".into(),
            source_type: source_type.into(),
            folder_id: None,
            display_name: "Test".into(),
            family_zh: None,
            family_en: "Test".into(),
            subfamily: "Regular".into(),
            postscript_name: "Test-Regular".into(),
            full_name: "Test Regular".into(),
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
            updated_at: 0,
            license_ref: None,
            system_font: None,
        };

        let err_pub = upload_single_font(&db, &settings, &make_rec("public"))
            .await
            .expect_err("public upload must fail");
        assert!(err_pub.contains("只读"));

        let err_unconf = upload_single_font(&db, &settings, &make_rec("folder"))
            .await
            .expect_err("unconfigured private R2 upload must fail");
        assert!(err_unconf.contains("只读"));
    }

    #[tokio::test]
    async fn on_demand_package_and_resolve_do_not_dump_catalog_into_sqlite() {
        use axum::{routing::get, Router};

        let root = std::env::temp_dir().join(format!(
            "shibafont_pub_ondemand_{}",
            uuid::Uuid::new_v4().simple()
        ));
        let data_dir = root.join("data");
        let project_dir = root.join("project");
        std::fs::create_dir_all(&data_dir).unwrap();
        std::fs::create_dir_all(&project_dir).unwrap();
        let db = Database::open_in_dir(data_dir).expect("open temp db");

        let manifest_json = serde_json::json!({
            "version": 2,
            "updatedAt": 1700000100,
            "fonts": [
                {
                    "sha256": "aaa111222333444555",
                    "cloudKey": "shibafont/fonts/aa/aaa111222333444555.ttf",
                    "fileName": "AlibabaPuHuiTi-Regular.ttf",
                    "fileExt": "ttf",
                    "fileSize": 18,
                    "displayName": "阿里巴巴普惠体",
                    "familyZh": "阿里巴巴普惠体",
                    "familyEn": "Alibaba PuHuiTi",
                    "subfamily": "Regular",
                    "postscriptName": "AlibabaPuHuiTi-Regular",
                    "fullName": "Alibaba PuHuiTi Regular",
                    "weightClass": 400,
                    "isItalic": false,
                    "nameAliases": ["AlibabaPuHuiTi-Regular", "阿里巴巴普惠体"],
                    "licenseTier": "free_commercial",
                    "isFavorite": false,
                    "tags": [],
                    "updatedAt": 1700000100
                },
                {
                    "sha256": "bbb999888777666555",
                    "cloudKey": "shibafont/fonts/bb/bbb999888777666555.otf",
                    "fileName": "UnusedCatalogFont.otf",
                    "fileExt": "otf",
                    "fileSize": 12,
                    "displayName": "未请求字体",
                    "familyZh": "未请求字体",
                    "familyEn": "Unused Catalog Font",
                    "subfamily": "Regular",
                    "postscriptName": "UnusedCatalogFont-Regular",
                    "fullName": "Unused Catalog Font Regular",
                    "weightClass": 400,
                    "isItalic": false,
                    "nameAliases": [],
                    "licenseTier": "open_source",
                    "isFavorite": false,
                    "tags": [],
                    "updatedAt": 1700000100
                }
            ]
        })
        .to_string();

        let app = Router::new()
            .route(
                "/shibafont/manifest.json",
                get(move || {
                    let body = manifest_json.clone();
                    async move { body }
                }),
            )
            .route(
                "/shibafont/fonts/aa/aaa111222333444555.ttf",
                get(|| async { b"\x00\x01\x00\x00FAKE_PUBLIC_TTF_DATA".to_vec() }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock server");
        let addr = listener.local_addr().unwrap();
        let server_handle = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let mut settings = AppSettings::default();
        settings.public_catalog.enabled = true;
        settings.public_catalog.mode = "json".to_string();
        settings.public_catalog.base_url = format!("http://{}", addr);
        settings.public_catalog.prefix = "shibafont/".to_string();

        let report = package_fonts_to_folder(
            &db,
            &settings,
            vec!["AlibabaPuHuiTi-Regular".to_string()],
            &project_dir,
            Some("Fonts"),
            Some("demo.psd"),
            Some("Photoshop"),
            true,
            true,
            false,
        )
        .await
        .expect("package from public source");

        assert_eq!(report.packaged_count, 1);
        assert_eq!(report.downloaded_count, 1);
        assert!(project_dir.join("Fonts").join("AlibabaPuHuiTi-Regular.ttf").is_file());
        // Full catalog must NOT be dumped into user's SQLite font library
        assert_eq!(db.get_all_fonts().unwrap().len(), 0);

        server_handle.abort();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn on_demand_prefers_public_slim_index_when_available() {
        use axum::{http::StatusCode, routing::get, Router};

        let root = std::env::temp_dir().join(format!(
            "shibafont_slim_pref_{}",
            uuid::Uuid::new_v4().simple()
        ));
        let data_dir = root.join("data");
        std::fs::create_dir_all(&data_dir).unwrap();
        let db = Database::open_in_dir(data_dir).expect("open temp db");

        let slim_font = CloudManifestFont {
            sha256: "ccc111222333444555".into(),
            cloud_key: "shibafont/fonts/cc/ccc111222333444555.ttf".into(),
            file_name: "SlimFont.ttf".into(),
            file_ext: "ttf".into(),
            file_size: 1024,
            display_name: "精简索引字体".into(),
            family_zh: Some("精简索引字体".into()),
            family_en: "Slim Index Font".into(),
            subfamily: "Regular".into(),
            postscript_name: "SlimIndexFont-Regular".into(),
            full_name: "Slim Index Font Regular".into(),
            weight_class: 400,
            width_ratio: 0.0,
            is_italic: false,
            is_variable: false,
            variable_axes: vec![],
            detected_scripts: vec![],
            name_aliases: vec!["SlimOnlyAlias".into()],
            license_tier: "free_commercial".into(),
            license_manual: false,
            license_source: "auto".into(),
            license_note: None,
            license_expires_at: None,
            style_override: None,
            brand_override: None,
            script_override: None,
            internal_info: None,
            download_url: None,
            preview_key: None,
            is_favorite: false,
            tags: vec![],
            updated_at: 1700000000,
        };
        let slim_bytes = build_public_slim_index_bytes(&[slim_font], 1700000000, None).unwrap();

        let app = Router::new()
            .route(
                "/shibafont/public-index.json",
                get(move || {
                    let body = slim_bytes.clone();
                    async move { body }
                }),
            )
            .route(
                "/shibafont/manifest.json",
                get(|| async { (StatusCode::INTERNAL_SERVER_ERROR, "must not fallback when slim exists") }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock server");
        let addr = listener.local_addr().unwrap();
        let server_handle = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let mut settings = AppSettings::default();
        settings.public_catalog.enabled = true;
        settings.public_catalog.mode = "json".to_string();
        settings.public_catalog.base_url = format!("http://{}", addr);
        settings.public_catalog.prefix = "shibafont/".to_string();

        let msg = refresh_public_catalog_cache(&db, &settings)
            .await
            .expect("refresh slim index");
        assert!(msg.contains("精简索引"));
        assert!(msg.contains("1 款"));

        let matches = resolve_names_from_public_source(
            &db,
            &settings,
            &["SlimOnlyAlias".to_string()],
            false,
        )
        .await;
        assert!(matches.contains_key("slimonlyalias"));

        server_handle.abort();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn safe_upload_lock_and_package_skip_restricted_work() {
        let root = std::env::temp_dir().join(format!(
            "shibafont_safety_lock_{}",
            uuid::Uuid::new_v4().simple()
        ));
        let data_dir = root.join("data");
        let project_dir = root.join("project");
        let fonts_dir = root.join("local_fonts");
        std::fs::create_dir_all(&data_dir).unwrap();
        std::fs::create_dir_all(&project_dir).unwrap();
        std::fs::create_dir_all(&fonts_dir).unwrap();
        let db = Database::open_in_dir(data_dir).expect("open temp db");

        let free_path = fonts_dir.join("FreeSans.ttf");
        let restricted_path = fonts_dir.join("FZShuSong.ttf");
        std::fs::write(&free_path, b"FREE_FONT_BYTES").unwrap();
        std::fs::write(&restricted_path, b"RESTRICTED_FONT_BYTES").unwrap();

        let make_local = |id: &str, path: &Path, name: &str, tier: &str, note: Option<&str>| FontRecord {
            id: id.into(),
            file_path: path.to_string_lossy().to_string(),
            file_name: path.file_name().unwrap().to_string_lossy().to_string(),
            file_ext: "ttf".into(),
            file_size: 16,
            file_sha256: format!("sha_{}", id),
            source_type: "folder".into(),
            folder_id: None,
            display_name: name.into(),
            family_zh: Some(name.into()),
            family_en: name.into(),
            subfamily: "Regular".into(),
            postscript_name: name.into(),
            full_name: name.into(),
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
            license_tier: tier.into(),
            license_manual: false,
            license_source: "auto".into(),
            license_note: note.map(|s| s.to_string()),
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

        let free_rec = make_local(
            "local_free",
            &free_path,
            "FreeSans",
            "free_commercial",
            Some("官方免费商用"),
        );
        let restricted_rec = make_local(
            "local_restricted",
            &restricted_path,
            "FZShuSong",
            "restricted",
            None,
        );
        let purchased_rec = make_local(
            "local_purchased",
            &free_path,
            "PurchasedFont",
            "purchased",
            Some("仅甲方内网授权"),
        );
        db.upsert_fonts_batch(&[free_rec.clone(), restricted_rec.clone()])
            .unwrap();

        // With only_free_commercial=true, upload_single_font must reject restricted & purchased
        let mut settings = AppSettings::default();
        settings.sync_mode = "r2_s3".into();
        settings.public_catalog.enabled = false;
        settings.r2.endpoint = "https://example.r2.cloudflarestorage.com".into();
        settings.r2.bucket = "test-bucket".into();
        settings.r2.access_key_id = "ak".into();
        settings.r2.secret_access_key = "sk".into();
        settings.r2.only_free_commercial = true;

        let err_restricted = upload_single_font(&db, &settings, &restricted_rec)
            .await
            .expect_err("must block restricted upload");
        assert!(err_restricted.contains("安全锁"));

        let err_purchased = upload_single_font(&db, &settings, &purchased_rec)
            .await
            .expect_err("must block purchased upload when public safety lock is enabled");
        assert!(err_purchased.contains("安全锁"));

        // Packaging with skip_restricted=true packages FreeSans and skips FZShuSong cleanly
        let report = package_fonts_to_folder(
            &db,
            &settings,
            vec!["FreeSans".into(), "FZShuSong".into()],
            &project_dir,
            Some("Fonts"),
            Some("pitch.pptx"),
            Some("PowerPoint"),
            false,
            false,
            true,
        )
        .await
        .expect("package with skip_restricted");

        assert_eq!(report.packaged_count, 1);
        assert!(project_dir.join("Fonts").join("FreeSans.ttf").is_file());
        assert!(!project_dir.join("Fonts").join("FZShuSong.ttf").exists());
        assert_eq!(report.missing_names.len(), 1);
        assert!(report.missing_names[0].contains("FZShuSong"));

        let readme = std::fs::read_to_string(project_dir.join("Fonts").join("README-Fonts.txt"))
            .expect("readme exists");
        assert!(readme.contains("官方免费商用"));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn cloud_sync_cancels_immediately_during_slow_upload() {
        use axum::{routing::put, Router};

        let root = std::env::temp_dir().join(format!(
            "shibafont_cancel_sync_{}",
            uuid::Uuid::new_v4().simple()
        ));
        let data_dir = root.join("data");
        let fonts_dir = root.join("fonts");
        std::fs::create_dir_all(&data_dir).unwrap();
        std::fs::create_dir_all(&fonts_dir).unwrap();
        let db = Database::open_in_dir(data_dir).expect("open temp db");

        let font_path = fonts_dir.join("SlowUpload.ttf");
        std::fs::write(&font_path, b"SLOW_UPLOAD_DATA").unwrap();
        let rec = FontRecord {
            id: "slow_1".into(),
            file_path: font_path.to_string_lossy().to_string(),
            file_name: "SlowUpload.ttf".into(),
            file_ext: "ttf".into(),
            file_size: 16,
            file_sha256: "slowsha123".into(),
            source_type: "folder".into(),
            folder_id: None,
            display_name: "SlowUpload".into(),
            family_zh: None,
            family_en: "SlowUpload".into(),
            subfamily: "Regular".into(),
            postscript_name: "SlowUpload-Regular".into(),
            full_name: "SlowUpload Regular".into(),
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
            updated_at: 100,
            license_ref: None,
            system_font: None,
        };
        db.upsert_fonts_batch(&[rec]).unwrap();

        let app = Router::new().route(
            "/v1/fonts/{sha}",
            put(|| async {
                tokio::time::sleep(std::time::Duration::from_secs(10)).await;
                "slow"
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind slow server");
        let addr = listener.local_addr().unwrap();
        let server_handle = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let mut settings = AppSettings::default();
        settings.sync_mode = "cloud_api".into();
        settings.cloud_api.worker_url = format!("http://{}", addr);

        let cancel = Arc::new(AtomicBool::new(false));
        let cancel_trigger = cancel.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(60)).await;
            cancel_trigger.store(true, Ordering::SeqCst);
        });

        let started = std::time::Instant::now();
        let summary = sync_all_with_progress(&db, &settings, false, cancel, |_| {})
            .await
            .expect("sync returns summary on cancel");
        let elapsed = started.elapsed();

        assert!(
            elapsed < std::time::Duration::from_secs(1),
            "expected immediate cancel, took {:?}",
            elapsed
        );
        assert!(summary.message.contains("取消"));
        assert_eq!(summary.uploaded, 0);

        server_handle.abort();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn license_sync_pushes_local_manual_edit_to_existing_cloud_manifest_and_filters_public_index() {
        use axum::{
            body::Bytes,
            extract::{Path as AxumPath, State},
            http::StatusCode,
            routing::get,
            Router,
        };
        use std::sync::Mutex;

        let root = std::env::temp_dir().join(format!(
            "shibafont_lic_push_{}",
            uuid::Uuid::new_v4().simple()
        ));
        let data_dir = root.join("data");
        std::fs::create_dir_all(&data_dir).unwrap();
        let db = Database::open_in_dir(data_dir).expect("open temp db");

        let sha = "sha_sync_license_001";
        let font_key = build_r2_font_key("", sha, "ttf");
        let rec = FontRecord {
            id: "loc_lic_1".into(),
            file_path: "C:/Fonts/BrandTest.ttf".into(),
            file_name: "BrandTest.ttf".into(),
            file_ext: "ttf".into(),
            file_size: 2048,
            file_sha256: sha.into(),
            source_type: "folder".into(),
            folder_id: None,
            display_name: "BrandTest".into(),
            family_zh: None,
            family_en: "BrandTest".into(),
            subfamily: "Regular".into(),
            postscript_name: "BrandTest-Regular".into(),
            full_name: "BrandTest Regular".into(),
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
            cloud_synced: true,
            cloud_key: Some(font_key.clone()),
            preview_key: None,
            updated_at: 100,
            license_ref: None,
            system_font: None,
        };
        db.upsert_fonts_batch(&[rec.clone()]).unwrap();
        db.set_fonts_license(&["loc_lic_1".into()], "restricted", Some("需商业授权"), None, false)
            .expect("update local manual license");

        let initial_manifest = CloudManifest {
            version: 2,
            slim: false,
            updated_at: 100,
            public_base_url: None,
            fonts: vec![CloudManifestFont {
                sha256: sha.into(),
                cloud_key: font_key.clone(),
                file_name: "BrandTest.ttf".into(),
                file_ext: "ttf".into(),
                file_size: 2048,
                display_name: "BrandTest".into(),
                family_zh: None,
                family_en: "BrandTest".into(),
                subfamily: "Regular".into(),
                postscript_name: "BrandTest-Regular".into(),
                full_name: "BrandTest Regular".into(),
                weight_class: 400,
                width_ratio: 0.0,
                is_italic: false,
                is_variable: false,
                variable_axes: vec![],
                detected_scripts: vec![],
                name_aliases: vec![],
                is_favorite: false,
                tags: vec![],
                license_tier: "free_commercial".into(),
                license_manual: false,
                license_source: "auto".into(),
                license_note: None,
                license_expires_at: None,
                style_override: None,
                brand_override: None,
                script_override: None,
                updated_at: 100,
                download_url: None,
                preview_key: None,
                internal_info: None,
            }],
            restricted_count: 0,
        };
        let store: Arc<Mutex<HashMap<String, Vec<u8>>>> = Arc::new(Mutex::new(HashMap::from([(
            "test-bucket/shibafont/manifest.json".to_string(),
            serde_json::to_vec(&initial_manifest).unwrap(),
        )])));

        let app = Router::new()
            .route(
                "/{bucket}/{*key}",
                get(
                    |AxumPath((bucket, key)): AxumPath<(String, String)>,
                     State(st): State<Arc<Mutex<HashMap<String, Vec<u8>>>>>| async move {
                        let full = format!("{}/{}", bucket, key);
                        if let Some(bytes) = st.lock().unwrap().get(&full).cloned() {
                            (StatusCode::OK, bytes)
                        } else {
                            (StatusCode::NOT_FOUND, Vec::new())
                        }
                    },
                )
                .put(
                    |AxumPath((bucket, key)): AxumPath<(String, String)>,
                     State(st): State<Arc<Mutex<HashMap<String, Vec<u8>>>>>,
                     body: Bytes| async move {
                        let full = format!("{}/{}", bucket, key);
                        st.lock().unwrap().insert(full, body.to_vec());
                        StatusCode::OK
                    },
                ),
            )
            .with_state(store.clone());

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock r2");
        let addr = listener.local_addr().unwrap();
        let server_handle = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let mut settings = AppSettings::default();
        settings.sync_mode = "r2_s3".into();
        settings.r2.endpoint = format!("http://{}", addr);
        settings.r2.bucket = "test-bucket".into();
        settings.r2.prefix = "".into();
        settings.r2.access_key_id = "ak".into();
        settings.r2.secret_access_key = "sk".into();
        settings.r2.only_free_commercial = true;

        let summary = sync_all_with_progress(
            &db,
            &settings,
            false,
            Arc::new(AtomicBool::new(false)),
            |_| {},
        )
        .await
        .expect("sync ok");
        assert!(summary.ok, "errors: {:?}", summary.errors);

        let guard = store.lock().unwrap();
        let manifest_bytes = guard
            .get("test-bucket/shibafont/manifest.json")
            .expect("manifest");
        let saved_manifest: CloudManifest = serde_json::from_slice(manifest_bytes).unwrap();
        assert_eq!(saved_manifest.fonts.len(), 1);
        assert_eq!(saved_manifest.fonts[0].license_tier, "restricted");
        assert!(saved_manifest.fonts[0].license_manual);
        assert_eq!(
            saved_manifest.fonts[0].license_note.as_deref(),
            Some("需商业授权")
        );

        let meta_key = format!("test-bucket/{}", build_r2_meta_key("", sha));
        let meta_bytes = guard.get(&meta_key).expect("sidecar meta updated");
        let saved_meta: CloudManifestFont = serde_json::from_slice(meta_bytes).unwrap();
        assert_eq!(saved_meta.license_tier, "restricted");
        assert!(saved_meta.license_manual);

        let slim_bytes = guard
            .get("test-bucket/shibafont/public-index.json")
            .expect("public index");
        let saved_slim: serde_json::Value = serde_json::from_slice(slim_bytes).unwrap();
        assert!(
            saved_slim["fonts"].as_array().unwrap().is_empty(),
            "restricted font must be excluded from public-index.json when only_free_commercial=true"
        );

        let html_bytes = guard
            .get("test-bucket/shibafont/index.html")
            .expect("cloud preview html uploaded");
        let html_str = std::str::from_utf8(html_bytes).expect("utf8 html");
        assert!(html_str.contains("<!doctype html>"));
        assert!(html_str.contains("public-index.json"));
        assert!(html_str.contains("FontFace"));
        assert!(html_str.contains("buildStoreZip"));

        drop(guard);
        server_handle.abort();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn license_sync_pulls_newer_or_manual_cloud_license_to_existing_local_font_without_overwriting_newer_local_manual() {
        let root = std::env::temp_dir().join(format!(
            "shibafont_lic_pull_{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let db = Database::open_in_dir(root.clone()).expect("open temp db");

        let mk = |id: &str, sha: &str, tier: &str, manual: bool, note: Option<&str>, ts: i64| FontRecord {
            id: id.into(),
            file_path: format!("C:/Fonts/{}.ttf", id),
            file_name: format!("{}.ttf", id),
            file_ext: "ttf".into(),
            file_size: 1024,
            file_sha256: sha.into(),
            source_type: "folder".into(),
            folder_id: None,
            display_name: id.into(),
            family_zh: None,
            family_en: id.into(),
            subfamily: "Regular".into(),
            postscript_name: format!("{}-Regular", id),
            full_name: format!("{} Regular", id),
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
            license_tier: tier.into(),
            license_manual: manual,
            license_source: if manual { "manual".into() } else { "auto".into() },
            license_note: note.map(|s| s.to_string()),
            license_expires_at: None,
            style_override: None,
            brand_override: None,
            script_override: None,
            use_count: 0,
            last_used_at: None,
            cloud_synced: true,
            cloud_key: None,
            preview_key: None,
            updated_at: ts,
            license_ref: None,
            system_font: None,
        };

        db.upsert_fonts_batch(&[
            mk("f_auto", "sha_auto", "free_commercial", false, None, 500),
            mk("f_older_manual", "sha_older_manual", "free_commercial", true, None, 200),
            mk("f_newer_manual", "sha_newer_manual", "restricted", true, Some("本地人工"), 600),
        ])
        .unwrap();

        let count = db
            .sync_licenses_from_cloud(&[
                (
                    "sha_auto".into(),
                    "restricted".into(),
                    true,
                    Some("云端人工标记".into()),
                    None,
                    200,
                ),
                (
                    "sha_older_manual".into(),
                    "purchased".into(),
                    true,
                    Some("已采购".into()),
                    Some("2028-12-31".into()),
                    400,
                ),
                (
                    "sha_newer_manual".into(),
                    "free_commercial".into(),
                    false,
                    None,
                    None,
                    999,
                ),
                (
                    "sha_newer_manual".into(),
                    "open_source".into(),
                    true,
                    Some("较旧人工".into()),
                    None,
                    500,
                ),
            ])
            .expect("sync licenses");
        assert_eq!(count, 2);

        let all = db.get_all_fonts().unwrap();
        let find = |id: &str| all.iter().find(|f| f.id == id).unwrap().clone();

        let auto_f = find("f_auto");
        assert_eq!(auto_f.license_tier, "restricted");
        assert!(auto_f.license_manual);
        assert_eq!(auto_f.license_note.as_deref(), Some("云端人工标记"));

        let older_f = find("f_older_manual");
        assert_eq!(older_f.license_tier, "purchased");
        assert!(older_f.license_manual);
        assert_eq!(older_f.license_note.as_deref(), Some("已采购"));
        assert_eq!(older_f.license_expires_at.as_deref(), Some("2028-12-31"));

        let newer_f = find("f_newer_manual");
        assert_eq!(newer_f.license_tier, "restricted");
        assert!(newer_f.license_manual);
        assert_eq!(newer_f.license_note.as_deref(), Some("本地人工"));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn cloud_font_mode_syncs_public_catalog_into_cloud_library_and_preserves_cache() {
        use axum::{routing::get, Router};
        use std::sync::{Arc, Mutex};

        let root = std::env::temp_dir().join(format!(
            "shibafont_cloud_mode_{}",
            uuid::Uuid::new_v4().simple()
        ));
        let data_dir = root.join("data");
        std::fs::create_dir_all(&data_dir).unwrap();
        let db = Database::open_in_dir(data_dir).expect("open temp db");

        let mk_entry = |sha: &str, name: &str| CloudManifestFont {
            sha256: sha.into(),
            cloud_key: build_r2_font_key("shibafont/", sha, "ttf"),
            file_name: format!("{}.ttf", name),
            file_ext: "ttf".into(),
            file_size: 4096,
            display_name: name.into(),
            family_zh: Some(name.into()),
            family_en: name.into(),
            subfamily: "Regular".into(),
            postscript_name: format!("{}-Regular", name),
            full_name: format!("{} Regular", name),
            weight_class: 400,
            width_ratio: 0.0,
            is_italic: false,
            is_variable: false,
            variable_axes: vec![],
            detected_scripts: vec![],
            name_aliases: vec![],
            is_favorite: false,
            tags: vec![],
            license_tier: "free_commercial".into(),
            license_manual: false,
            license_source: "auto".into(),
            license_note: None,
            license_expires_at: None,
            style_override: None,
            brand_override: None,
            script_override: None,
            updated_at: 1000,
            download_url: None,
            preview_key: None,
            internal_info: None,
        };

        let manifest_state = Arc::new(Mutex::new(
            build_public_slim_index_bytes(
                &[
                    mk_entry("pubsha_111111111111", "CloudSans"),
                    mk_entry("pubsha_222222222222", "CloudSerif"),
                ],
                1700000000,
                None,
            )
            .unwrap(),
        ));

        let st_clone = manifest_state.clone();
        let app = Router::new().route(
            "/shibafont/public-index.json",
            get(move || {
                let bytes = st_clone.lock().unwrap().clone();
                async move { bytes }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock public catalog");
        let addr = listener.local_addr().unwrap();
        let server_handle = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let mut settings = AppSettings::default();
        settings.public_catalog.enabled = true;
        settings.public_catalog.mode = "json".into();
        settings.public_catalog.base_url = format!("http://{}", addr);
        settings.public_catalog.prefix = "shibafont/".into();

        // First refresh populates Cloud Library in SQLite
        let msg1 = refresh_public_catalog_cache(&db, &settings)
            .await
            .expect("first refresh");
        assert!(msg1.contains("2 款"));

        let cloud_fonts = db
            .query_fonts(&crate::models::FontQuery {
                q: None,
                source: Some("cloud".into()),
                folder_id: None,
                folder_path_prefix: None,
                collection_id: None,
                activated_only: None,
                favorite_only: None,
                sort: None,
                limit: None,
                offset: None,
            })
            .unwrap();
        assert_eq!(cloud_fonts.len(), 2);
        let stats = db.get_stats().unwrap();
        assert_eq!(stats.synced_count, 2);

        // Simulate CloudSans downloaded to cloud-cache and marked favorite
        let cached_path = root.join("cloud_sans_cached.ttf");
        std::fs::write(&cached_path, b"CACHED_CLOUD_SANS").unwrap();
        let pub1_id = cloud_fonts
            .iter()
            .find(|f| f.display_name == "CloudSans")
            .unwrap()
            .id
            .clone();
        db.mark_font_public_downloaded(&pub1_id, &cached_path.to_string_lossy())
            .unwrap();
        db.set_font_favorite(&pub1_id, true).unwrap();

        // Second refresh removes CloudSerif; CloudSans keeps cached path + favorite, CloudSerif is pruned
        *manifest_state.lock().unwrap() = build_public_slim_index_bytes(
            &[mk_entry("pubsha_111111111111", "CloudSans")],
            1700000100,
            None,
        )
        .unwrap();

        refresh_public_catalog_cache(&db, &settings)
            .await
            .expect("second refresh");

        let cloud_after = db
            .query_fonts(&crate::models::FontQuery {
                q: None,
                source: Some("cloud".into()),
                folder_id: None,
                folder_path_prefix: None,
                collection_id: None,
                activated_only: None,
                favorite_only: None,
                sort: None,
                limit: None,
                offset: None,
            })
            .unwrap();
        assert_eq!(cloud_after.len(), 1);
        assert_eq!(cloud_after[0].id, pub1_id);
        assert_eq!(
            cloud_after[0].file_path,
            cached_path.to_string_lossy().to_string()
        );
        assert!(cloud_after[0].is_favorite);

        server_handle.abort();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn sync_folder_and_specific_fonts_upload_only_targets_and_update_manifests() {
        use axum::{
            body::Bytes,
            extract::{Path as AxumPath, State},
            http::StatusCode,
            routing::get,
            Router,
        };
        use std::sync::{Arc, Mutex};

        let root = std::env::temp_dir().join(format!(
            "shibafont_folder_sync_{}",
            uuid::Uuid::new_v4().simple()
        ));
        let data_dir = root.join("data");
        let dir_a = root.join("FolderA");
        let dir_b = root.join("FolderB");
        std::fs::create_dir_all(&data_dir).unwrap();
        std::fs::create_dir_all(&dir_a).unwrap();
        std::fs::create_dir_all(&dir_b).unwrap();
        let db = Database::open_in_dir(data_dir).expect("open temp db");

        let folder_a = db.add_folder(&dir_a.to_string_lossy(), Some("FolderA")).unwrap();
        let folder_b = db.add_folder(&dir_b.to_string_lossy(), Some("FolderB")).unwrap();

        let p_a1 = dir_a.join("A1Free.ttf");
        let p_a2 = dir_a.join("A2Restricted.ttf");
        let p_b1 = dir_b.join("B1Free.ttf");
        std::fs::write(&p_a1, b"FONT_A1_FREE_BYTES").unwrap();
        std::fs::write(&p_a2, b"FONT_A2_RESTRICTED_BYTES").unwrap();
        std::fs::write(&p_b1, b"FONT_B1_FREE_BYTES").unwrap();

        let mk = |id: &str, folder_id: &str, path: &Path, sha: &str, name: &str, tier: &str| FontRecord {
            id: id.into(),
            file_path: path.to_string_lossy().to_string(),
            file_name: path.file_name().unwrap().to_string_lossy().to_string(),
            file_ext: "ttf".into(),
            file_size: 20,
            file_sha256: sha.into(),
            source_type: "folder".into(),
            folder_id: Some(folder_id.into()),
            display_name: name.into(),
            family_zh: None,
            family_en: name.into(),
            subfamily: "Regular".into(),
            postscript_name: format!("{}-Regular", name),
            full_name: format!("{} Regular", name),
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
            license_tier: tier.into(),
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
            updated_at: 200,
            license_ref: None,
            system_font: None,
        };

        db.upsert_fonts_batch(&[
            mk("id_a1", &folder_a.id, &p_a1, "sha_a1_0001", "A1Free", "free_commercial"),
            mk("id_a2", &folder_a.id, &p_a2, "sha_a2_0002", "A2Restricted", "restricted"),
            mk("id_b1", &folder_b.id, &p_b1, "sha_b1_0003", "B1Free", "free_commercial"),
        ])
        .unwrap();

        let store: Arc<Mutex<HashMap<String, Vec<u8>>>> = Arc::new(Mutex::new(HashMap::new()));
        let app = Router::new()
            .route(
                "/{bucket}/{*key}",
                get(
                    |AxumPath((bucket, key)): AxumPath<(String, String)>,
                     State(st): State<Arc<Mutex<HashMap<String, Vec<u8>>>>>| async move {
                        let full = format!("{}/{}", bucket, key);
                        if let Some(bytes) = st.lock().unwrap().get(&full).cloned() {
                            (StatusCode::OK, bytes)
                        } else {
                            (StatusCode::NOT_FOUND, Vec::new())
                        }
                    },
                )
                .put(
                    |AxumPath((bucket, key)): AxumPath<(String, String)>,
                     State(st): State<Arc<Mutex<HashMap<String, Vec<u8>>>>>,
                     body: Bytes| async move {
                        let full = format!("{}/{}", bucket, key);
                        st.lock().unwrap().insert(full, body.to_vec());
                        StatusCode::OK
                    },
                ),
            )
            .with_state(store.clone());

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock r2");
        let addr = listener.local_addr().unwrap();
        let server_handle = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let mut settings = AppSettings::default();
        settings.sync_mode = "r2_s3".into();
        settings.public_catalog.enabled = false;
        settings.r2.endpoint = format!("http://{}", addr);
        settings.r2.bucket = "test-bucket".into();
        settings.r2.prefix = "shibafont/".into();
        settings.r2.access_key_id = "ak".into();
        settings.r2.secret_access_key = "sk".into();
        settings.r2.only_free_commercial = true;

        let summary = sync_folder_with_progress(
            &db,
            &settings,
            &folder_a.id,
            Arc::new(AtomicBool::new(false)),
            |_| {},
        )
        .await
        .expect("folder sync ok");
        assert!(summary.ok);
        assert_eq!(summary.uploaded, 1);
        assert_eq!(summary.skipped, 1);

        // Only A1Free should be marked cloud_synced; B1Free untouched; A2Restricted skipped by lock
        assert!(db.get_font_by_id("id_a1").unwrap().unwrap().cloud_synced);
        assert!(!db.get_font_by_id("id_a2").unwrap().unwrap().cloud_synced);
        assert!(!db.get_font_by_id("id_b1").unwrap().unwrap().cloud_synced);

        let guard = store.lock().unwrap();
        let manifest_bytes = guard.get("test-bucket/shibafont/manifest.json").expect("manifest");
        let saved_manifest: CloudManifest = serde_json::from_slice(manifest_bytes).unwrap();
        assert_eq!(saved_manifest.fonts.len(), 1);
        assert_eq!(saved_manifest.fonts[0].sha256, "sha_a1_0001");
        assert!(guard.contains_key("test-bucket/shibafont/public-index.json"));
        assert!(guard.contains_key("test-bucket/shibafont/index.html"));

        drop(guard);
        server_handle.abort();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn preview_subset_roundtrip_and_cache_cleanup_preserve_cloud_placeholder() {
        use axum::{routing::get, Router};

        assert_eq!(
            build_r2_preview_key("shibafont", "abcdef123456", ".OTF"),
            "shibafont/previews/ab/abcdef123456.otf"
        );

        let root = std::env::temp_dir().join(format!(
            "shibafont_preview_cache_{}",
            uuid::Uuid::new_v4().simple()
        ));
        let data_dir = root.join("data");
        std::fs::create_dir_all(&data_dir).unwrap();
        let db = Database::open_in_dir(data_dir).expect("open temp db");

        let sha = "prevsha_abcdef123456";
        let preview_key = build_r2_preview_key("shibafont/", sha, "ttf");
        let entry = CloudManifestFont {
            sha256: sha.into(),
            cloud_key: build_r2_font_key("shibafont/", sha, "ttf"),
            file_name: "PreviewDemo.ttf".into(),
            file_ext: "ttf".into(),
            file_size: 8_000_000,
            display_name: "预览测试字体".into(),
            family_zh: Some("预览测试字体".into()),
            family_en: "Preview Demo".into(),
            subfamily: "Regular".into(),
            postscript_name: "PreviewDemo-Regular".into(),
            full_name: "Preview Demo Regular".into(),
            weight_class: 400,
            width_ratio: 0.0,
            is_italic: false,
            is_variable: false,
            variable_axes: vec![],
            detected_scripts: vec![],
            name_aliases: vec![],
            license_tier: "free_commercial".into(),
            license_manual: false,
            license_source: "auto".into(),
            license_note: None,
            license_expires_at: None,
            style_override: None,
            brand_override: None,
            script_override: None,
            internal_info: None,
            download_url: None,
            preview_key: Some(preview_key.clone()),
            is_favorite: false,
            tags: vec![],
            updated_at: 1700000000,
        };

        let slim_bytes = build_public_slim_index_bytes(&[entry], 1700000000, None).unwrap();
        let slim_str = String::from_utf8(slim_bytes.clone()).unwrap();
        assert!(slim_str.contains("previewKey"));
        assert!(slim_str.contains(&preview_key));

        let parsed = parse_public_manifest_bytes(&slim_bytes).unwrap();
        assert_eq!(parsed.fonts[0].preview_key.as_deref(), Some(preview_key.as_str()));

        let preview_payload = b"SUBSET_TTF_PREVIEW_BYTES".to_vec();
        let payload_clone = preview_payload.clone();
        let app = Router::new()
            .route(
                "/shibafont/public-index.json",
                get(move || {
                    let b = slim_bytes.clone();
                    async move { b }
                }),
            )
            .route(
                "/shibafont/previews/pr/prevsha_abcdef123456.ttf",
                get(move || {
                    let b = payload_clone.clone();
                    async move { b }
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind preview mock");
        let addr = listener.local_addr().unwrap();
        let server_handle = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let mut settings = AppSettings::default();
        settings.public_catalog.enabled = true;
        settings.public_catalog.mode = "json".into();
        settings.public_catalog.base_url = format!("http://{}", addr);
        settings.public_catalog.prefix = "shibafont/".into();

        refresh_public_catalog_cache(&db, &settings)
            .await
            .expect("sync public catalog");

        let rec = db
            .get_all_fonts()
            .unwrap()
            .into_iter()
            .find(|f| f.file_sha256 == sha)
            .expect("public font persisted");
        assert_eq!(rec.preview_key.as_deref(), Some(preview_key.as_str()));
        assert!(rec.file_path.starts_with("cloud://public/"));

        let cached_preview = download_preview_subset_to_cache(&db, &settings, &rec)
            .await
            .expect("preview subset downloads");
        assert_eq!(std::fs::read(&cached_preview).unwrap(), preview_payload);

        // Downloading a preview subset must NOT overwrite the cloud:// placeholder in DB
        let rec_after = db.get_font_by_id(&rec.id).unwrap().unwrap();
        assert!(rec_after.file_path.starts_with("cloud://public/"));

        let stats = db.get_cloud_cache_stats().unwrap();
        assert_eq!(stats.file_count, 1);
        assert_eq!(stats.total_bytes, preview_payload.len() as u64);

        let cleared = db.clear_cloud_cache().unwrap();
        assert_eq!(cleared.file_count, 0);
        assert!(!std::path::Path::new(&cached_preview).exists());

        server_handle.abort();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn public_catalog_conditional_etag_304_and_r2_etag_scope_work() {
        use axum::{http::HeaderMap, http::StatusCode, routing::get, Router};
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;

        let root = std::env::temp_dir().join(format!(
            "shibafont_etag_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let db = Database::open_in_dir(root.clone()).expect("init db");

        let hits = Arc::new(AtomicUsize::new(0));
        let hits_srv = hits.clone();
        let manifest_bytes = serde_json::to_vec(&CloudManifest {
            version: 2,
            slim: true,
            updated_at: 100,
            public_base_url: None,
            fonts: vec![],
            restricted_count: 0,
        })
        .unwrap();

        let app = Router::new().route(
            "/shibafont/public-index.json",
            get(move |req_headers: HeaderMap| {
                let b = manifest_bytes.clone();
                let h = hits_srv.clone();
                async move {
                    let count = h.fetch_add(1, Ordering::SeqCst) + 1;
                    let mut resp_headers = HeaderMap::new();
                    resp_headers.insert("etag", "\"etag-v1\"".parse().unwrap());
                    resp_headers.insert(
                        "last-modified",
                        "Thu, 03 Dec 2026 12:00:00 GMT".parse().unwrap(),
                    );
                    if count > 1
                        && req_headers
                            .get("if-none-match")
                            .and_then(|v| v.to_str().ok())
                            == Some("\"etag-v1\"")
                    {
                        (StatusCode::NOT_MODIFIED, resp_headers, Vec::<u8>::new())
                    } else {
                        (StatusCode::OK, resp_headers, b)
                    }
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock");
        let addr = listener.local_addr().unwrap();
        let server_handle = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let cfg = PublicCatalogConfig {
            enabled: true,
            mode: "json".into(),
            base_url: format!("http://{}", addr),
            prefix: "shibafont/".into(),
        };

        // First force refresh downloads 200 and saves meta ETag
        let _ = load_public_json_manifest_with_meta(&db, &cfg, true)
            .await
            .expect("initial fetch 200");
        assert_eq!(hits.load(Ordering::SeqCst), 1);

        let saved_meta =
            read_public_cache_meta(&db.data_dir.join("public-catalog-cache.meta.json"))
                .expect("meta saved");
        assert_eq!(saved_meta.etag.as_deref(), Some("\"etag-v1\""));

        // Second force refresh sends If-None-Match and handles 304 seamlessly
        let _ = load_public_json_manifest_with_meta(&db, &cfg, true)
            .await
            .expect("conditional fetch 304");
        assert_eq!(hits.load(Ordering::SeqCst), 2);

        // Private R2 ETag scope isolation test
        let mut r2_cfg = R2Config::default();
        r2_cfg.bucket = "fonts-a".into();
        let scope_a = build_r2_etag_scope(&r2_cfg, "shibafont/manifest.json");
        r2_cfg.bucket = "fonts-b".into();
        let scope_b = build_r2_etag_scope(&r2_cfg, "shibafont/manifest.json");

        write_cached_r2_manifest_etag(&db.data_dir, &scope_a, "\"r2-etag-1\"");
        assert_eq!(
            read_cached_r2_manifest_etag(&db.data_dir, &scope_a).as_deref(),
            Some("\"r2-etag-1\"")
        );
        assert_eq!(read_cached_r2_manifest_etag(&db.data_dir, &scope_b), None);

        server_handle.abort();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn metadata_only_folder_blocks_binary_uploads_and_builds_zero_binary_registry() {
        let root = std::env::temp_dir().join(format!(
            "shibafont_meta_only_reg_{}",
            uuid::Uuid::new_v4().simple()
        ));
        let data_dir = root.join("data");
        let free_dir = root.join("FreeFonts");
        let meta_dir = root.join("CommercialOnly");
        std::fs::create_dir_all(&data_dir).unwrap();
        std::fs::create_dir_all(&free_dir).unwrap();
        std::fs::create_dir_all(&meta_dir).unwrap();
        let db = Database::open_in_dir(data_dir).expect("open temp db");

        let f_free = db
            .add_folder(&free_dir.to_string_lossy(), Some("FreeFonts"))
            .unwrap();
        let f_meta = db
            .add_folder(&meta_dir.to_string_lossy(), Some("CommercialOnly"))
            .unwrap();
        db.set_folder_options_full(
            &f_meta.id,
            None,
            Some(Some("restricted")),
            None,
            Some(true),
            Some(Some("custom:现代黑体")),
            Some(Some("founder")),
            None,
            true,
        )
        .unwrap();

        let p_free = free_dir.join("FreeOpen.ttf");
        let p_comm = meta_dir.join("FZLanTingHei.ttf");
        std::fs::write(&p_free, b"FREE_BYTES").unwrap();
        std::fs::write(&p_comm, b"COMMERCIAL_BYTES").unwrap();

        let mk = |id: &str, fid: Option<&str>, p: &Path, sha: &str, fam_zh: Option<&str>, fam_en: &str, ps: &str, tier: &str, src: &str, manual: bool, style: Option<&str>, brand: Option<&str>| FontRecord {
            id: id.into(),
            file_path: p.to_string_lossy().to_string(),
            file_name: p.file_name().unwrap().to_string_lossy().to_string(),
            file_ext: "ttf".into(),
            file_size: 16,
            file_sha256: sha.into(),
            source_type: "folder".into(),
            folder_id: fid.map(|s| s.to_string()),
            display_name: fam_zh.unwrap_or(fam_en).into(),
            family_zh: fam_zh.map(|s| s.to_string()),
            family_en: fam_en.into(),
            subfamily: "Regular".into(),
            postscript_name: ps.into(),
            full_name: fam_en.into(),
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
            tags: vec!["标题".into()],
            collection_ids: vec![],
            name_aliases: vec![],
            license_tier: tier.into(),
            license_manual: manual,
            license_source: src.into(),
            license_note: Some("测试授权说明".into()),
            license_expires_at: None,
            style_override: style.map(|s| s.to_string()),
            brand_override: brand.map(|s| s.to_string()),
            script_override: Some("cjk".into()),
            use_count: 0,
            last_used_at: None,
            cloud_synced: false,
            cloud_key: None,
            preview_key: None,
            updated_at: 300,
            license_ref: None,
            system_font: None,
        };

        let rec_free = mk(
            "rec_free",
            Some(&f_free.id),
            &p_free,
            "sha_free_1",
            Some("免费字体"),
            "FreeOpen",
            "FreeOpen-Regular",
            "free_commercial",
            "manual",
            true,
            Some("custom:现代黑体"),
            Some("indie_free"),
        );
        let rec_comm = mk(
            "rec_comm",
            Some(&f_meta.id),
            &p_comm,
            "sha_comm_1",
            Some("方正兰亭黑"),
            "FZLanTingHei",
            "FZLTHJW--GB1-0",
            "restricted",
            "folder",
            false,
            Some("custom:现代黑体"),
            Some("founder"),
        );
        db.upsert_fonts_batch(&[rec_free.clone(), rec_comm.clone()])
            .unwrap();

        let mut settings = AppSettings::default();
        settings.sync_mode = "r2_s3".into();
        settings.r2.endpoint = "https://example.invalid".into();
        settings.r2.bucket = "b".into();
        settings.r2.access_key_id = "ak".into();
        settings.r2.secret_access_key = "sk".into();
        settings.r2.only_free_commercial = false;

        // 1. Metadata-only folder must be excluded from upload candidates AND blocked by upload_single_font
        let all_local = db.get_all_fonts().unwrap();
        let candidates = collect_upload_candidates(&db, &all_local, &settings, false).unwrap();
        assert_eq!(candidates.len(), 1);
        assert_eq!(candidates[0].id, "rec_free");

        let block_err = upload_single_font(&db, &settings, &rec_comm)
            .await
            .expect_err("metadata_only binary upload must be blocked");
        assert!(block_err.contains("仅上传识别指纹"));

        // 2. Registry contains both families with ZERO file paths / cloud keys, and preview counts are accurate
        let registry = build_license_registry(&all_local, false);
        assert_eq!(registry.families.len(), 2);
        let reg_json = serde_json::to_string(&registry).unwrap();
        assert!(!reg_json.contains("CommercialOnly"));
        assert!(!reg_json.contains("FZLanTingHei.ttf"));

        let preview = compute_publish_preview(&db, &settings).unwrap();
        assert_eq!(preview.free_downloadable_count, 1);
        assert_eq!(preview.metadata_only_fonts_count, 1);
        assert_eq!(preview.registry_total_families, 2);
        assert_eq!(preview.registry_non_commercial_families, 1);

        // 3. Client DB applies 4-level matching while preserving local manual overrides
        let client_root = root.join("client_db");
        std::fs::create_dir_all(&client_root).unwrap();
        let client_db = Database::open_in_dir(client_root).expect("client db");
        let client_sha_match = mk(
            "c_sha",
            None,
            &p_comm,
            "sha_comm_1",
            None,
            "UnknownName",
            "UnknownPS",
            "commercial_check",
            "auto",
            false,
            None,
            None,
        );
        let client_ps_match = FontRecord {
            id: "c_ps".into(),
            file_path: "C:/Other/FZLT.ttf".into(),
            file_sha256: "different_sha_2".into(),
            postscript_name: "FZLTHJW--GB1-0".into(),
            ..client_sha_match.clone()
        };
        let client_fam_match = FontRecord {
            id: "c_fam".into(),
            file_path: "C:/Other/FZLT_v2.ttf".into(),
            file_sha256: "different_sha_3".into(),
            family_zh: Some("方正兰亭黑".into()),
            postscript_name: "FZLanTingHei-GBK".into(),
            ..client_sha_match.clone()
        };
        let client_rule_match = FontRecord {
            id: "c_rule".into(),
            file_path: "C:/Other/FZSS.ttf".into(),
            file_sha256: "different_sha_4".into(),
            display_name: "方正书宋".into(),
            family_zh: Some("方正书宋".into()),
            family_en: "FZShuSong".into(),
            postscript_name: "FZSSJW--GB1-0".into(),
            ..client_sha_match.clone()
        };
        let client_manual_override = FontRecord {
            id: "c_manual".into(),
            file_path: "C:/Other/FZLT_bought.ttf".into(),
            file_sha256: "sha_comm_1".into(),
            license_tier: "purchased".into(),
            license_manual: true,
            license_source: "manual".into(),
            license_note: Some("客户自购授权".into()),
            ..client_sha_match.clone()
        };
        client_db
            .upsert_fonts_batch(&[
                client_sha_match,
                client_ps_match,
                client_fam_match,
                client_rule_match,
                client_manual_override,
            ])
            .unwrap();

        let applied = apply_license_registry_to_db(&client_db, &registry).unwrap();
        assert_eq!(applied, 4);

        let r_sha = client_db.get_font_by_id("c_sha").unwrap().unwrap();
        assert_eq!(r_sha.license_tier, "restricted");
        assert_eq!(r_sha.license_source, "registry");
        assert_eq!(r_sha.style_override.as_deref(), Some("custom:现代黑体"));
        assert_eq!(r_sha.brand_override.as_deref(), Some("founder"));

        let r_ps = client_db.get_font_by_id("c_ps").unwrap().unwrap();
        assert_eq!(r_ps.license_tier, "restricted");

        let r_fam = client_db.get_font_by_id("c_fam").unwrap().unwrap();
        assert_eq!(r_fam.license_tier, "restricted");

        let r_rule = client_db.get_font_by_id("c_rule").unwrap().unwrap();
        assert_eq!(r_rule.license_tier, "free_commercial");
        assert_eq!(r_rule.brand_override.as_deref(), Some("founder"));
        assert_eq!(r_rule.style_override, None);

        let r_manual = client_db.get_font_by_id("c_manual").unwrap().unwrap();
        assert_eq!(r_manual.license_tier, "purchased");
        assert_eq!(r_manual.license_source, "manual");
        assert!(r_manual.license_manual);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[derive(Default)]
    struct EtagMockState {
        objects: HashMap<String, (Vec<u8>, u64)>,
        fail_next_conditional: usize,
        deleted: Vec<String>,
        conflicts: usize,
        /// When a conditional write is rejected, replace the object with these bytes (simulated other device).
        inject_on_conflict: Option<Vec<u8>>,
    }

    async fn spawn_etag_mock_r2(
        state: Arc<std::sync::Mutex<EtagMockState>>,
    ) -> (std::net::SocketAddr, tokio::task::JoinHandle<()>) {
        use axum::{
            body::Bytes,
            extract::{Path as AxumPath, State},
            http::{HeaderMap as AxHeaderMap, StatusCode},
            response::IntoResponse,
            routing::get,
            Router,
        };
        type St = Arc<std::sync::Mutex<EtagMockState>>;
        let app = Router::new()
            .route(
                "/{bucket}/{*key}",
                get(
                    |AxumPath((bucket, key)): AxumPath<(String, String)>, State(st): State<St>| async move {
                        let full = format!("{}/{}", bucket, key);
                        let g = st.lock().unwrap();
                        match g.objects.get(&full) {
                            Some((bytes, ver)) => (
                                StatusCode::OK,
                                [("etag", format!("\"v{}\"", ver))],
                                bytes.clone(),
                            )
                                .into_response(),
                            None => StatusCode::NOT_FOUND.into_response(),
                        }
                    },
                )
                .put(
                    |AxumPath((bucket, key)): AxumPath<(String, String)>,
                     State(st): State<St>,
                     headers: AxHeaderMap,
                     body: Bytes| async move {
                        let full = format!("{}/{}", bucket, key);
                        let mut g = st.lock().unwrap();
                        let current = g.objects.get(&full).map(|(_, v)| *v);
                        if let Some(if_match) = headers.get("if-match").and_then(|v| v.to_str().ok()) {
                            if g.fail_next_conditional > 0 {
                                g.fail_next_conditional -= 1;
                                g.conflicts += 1;
                                // Simulate a concurrent writer bumping the version
                                let injected = g.inject_on_conflict.take();
                                if let Some(entry) = g.objects.get_mut(&full) {
                                    entry.1 += 1;
                                    if let Some(bytes) = injected {
                                        entry.0 = bytes;
                                    }
                                }
                                return StatusCode::PRECONDITION_FAILED;
                            }
                            let expected = current.map(|v| format!("\"v{}\"", v));
                            if expected.as_deref() != Some(if_match) {
                                g.conflicts += 1;
                                return StatusCode::PRECONDITION_FAILED;
                            }
                        }
                        if headers.get("if-none-match").is_some() && current.is_some() {
                            g.conflicts += 1;
                            return StatusCode::PRECONDITION_FAILED;
                        }
                        let next = current.unwrap_or(0) + 1;
                        g.objects.insert(full, (body.to_vec(), next));
                        StatusCode::OK
                    },
                )
                .delete(
                    |AxumPath((bucket, key)): AxumPath<(String, String)>, State(st): State<St>| async move {
                        let full = format!("{}/{}", bucket, key);
                        let mut g = st.lock().unwrap();
                        g.objects.remove(&full);
                        g.deleted.push(full);
                        StatusCode::NO_CONTENT
                    },
                ),
            )
            .with_state(state);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock r2");
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (addr, handle)
    }

    fn unsync_fixture_font(id: &str, sha: &str, key: &str) -> FontRecord {
        FontRecord {
            id: id.into(),
            file_path: format!("C:/fonts/{}.ttf", id),
            file_name: format!("{}.ttf", id),
            file_ext: "ttf".into(),
            file_size: 10,
            file_sha256: sha.into(),
            source_type: "folder".into(),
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
            cloud_synced: true,
            cloud_key: Some(key.into()),
            preview_key: None,
            updated_at: 1,
            license_ref: None,
            system_font: None,
        }
    }

    fn manifest_entry(sha: &str, key: &str) -> CloudManifestFont {
        let mut e = build_cloud_manifest_font_for_test(sha, key);
        e.license_tier = "free_commercial".into();
        e
    }

    fn build_cloud_manifest_font_for_test(sha: &str, key: &str) -> CloudManifestFont {
        CloudManifestFont {
            sha256: sha.into(),
            cloud_key: key.into(),
            file_name: format!("{}.ttf", sha),
            file_ext: "ttf".into(),
            file_size: 10,
            display_name: sha.into(),
            family_zh: None,
            family_en: sha.into(),
            subfamily: "Regular".into(),
            postscript_name: sha.into(),
            full_name: sha.into(),
            weight_class: 400,
            width_ratio: 0.0,
            is_italic: false,
            is_variable: false,
            variable_axes: vec![],
            detected_scripts: vec![],
            name_aliases: vec![],
            is_favorite: false,
            tags: vec![],
            license_tier: "free_commercial".into(),
            license_manual: false,
            license_source: "auto".into(),
            license_note: None,
            license_expires_at: None,
            style_override: None,
            brand_override: None,
            script_override: None,
            updated_at: 1,
            download_url: None,
            preview_key: None,
            internal_info: None,
        }
    }

    #[tokio::test]
    async fn unsync_removes_index_entry_deletes_objects_and_shares_exclusion() {
        let db = Database::open_in_memory().expect("mem db");
        let sha_a = "aa11aa11aa11aa11";
        let sha_b = "bb22bb22bb22bb22";
        let key_a = build_r2_font_key("shibafont/", sha_a, "ttf");
        let key_b = build_r2_font_key("shibafont/", sha_b, "ttf");
        db.upsert_fonts_batch(&[
            unsync_fixture_font("fa", sha_a, &key_a),
            unsync_fixture_font("fb", sha_b, &key_b),
        ])
        .unwrap();

        let manifest = CloudManifest {
            version: 2,
            slim: false,
            updated_at: 1,
            public_base_url: None,
            fonts: vec![manifest_entry(sha_a, &key_a), manifest_entry(sha_b, &key_b)],
            restricted_count: 0,
        };
        let state = Arc::new(std::sync::Mutex::new(EtagMockState::default()));
        {
            let mut g = state.lock().unwrap();
            g.objects.insert(
                "test-bucket/shibafont/manifest.json".into(),
                (serde_json::to_vec(&manifest).unwrap(), 1),
            );
            g.objects.insert(format!("test-bucket/{}", key_a), (b"font-a".to_vec(), 1));
            g.objects.insert(format!("test-bucket/{}", key_b), (b"font-b".to_vec(), 1));
            // Force one concurrent-writer conflict on the manifest write to exercise the retry path
            g.fail_next_conditional = 1;
        }
        let (addr, server) = spawn_etag_mock_r2(state.clone()).await;

        let mut settings = AppSettings::default();
        settings.sync_mode = "r2_s3".into();
        settings.r2.endpoint = format!("http://{}", addr);
        settings.r2.bucket = "test-bucket".into();
        settings.r2.prefix = "".into();
        settings.r2.access_key_id = "ak".into();
        settings.r2.secret_access_key = "sk".into();

        let events = Arc::new(std::sync::Mutex::new(Vec::<TaskProgressEvent>::new()));
        let ev2 = events.clone();
        let summary = unsync_fonts_from_cloud_with_progress(
            &db,
            &settings,
            &["fa".to_string()],
            true,
            Arc::new(AtomicBool::new(false)),
            move |ev| ev2.lock().unwrap().push(ev),
        )
        .await
        .expect("unsync ok");
        assert!(summary.ok, "errors: {:?}", summary.errors);
        assert_eq!(summary.removed_from_index, 1);
        assert!(summary.deleted_objects >= 1);

        {
            let g = state.lock().unwrap();
            assert!(g.conflicts >= 1, "retry path should have been exercised");
            let (bytes, _) = g.objects.get("test-bucket/shibafont/manifest.json").unwrap();
            let saved: CloudManifest = serde_json::from_slice(bytes).unwrap();
            assert_eq!(saved.fonts.len(), 1);
            assert_eq!(saved.fonts[0].sha256, sha_b);
            assert!(!g.objects.contains_key(&format!("test-bucket/{}", key_a)));
            assert!(g.objects.contains_key(&format!("test-bucket/{}", key_b)));
            let (ex_bytes, _) = g
                .objects
                .get("test-bucket/shibafont/exclusions.json")
                .expect("shared exclusions written");
            let ex: CloudExclusions = serde_json::from_slice(ex_bytes).unwrap();
            assert_eq!(ex.shas, vec![sha_a.to_string()]);
            assert!(g.objects.contains_key("test-bucket/shibafont/public-index.json"));
        }

        let fa = db.get_font_by_id("fa").unwrap().unwrap();
        assert!(!fa.cloud_synced);
        assert_eq!(db.list_cloud_excluded_shas().unwrap(), vec![sha_a.to_string()]);
        let evs = events.lock().unwrap();
        assert!(evs.iter().all(|e| e.kind == "unsync"));
        assert!(evs.last().map(|e| e.done).unwrap_or(false));

        // A second device with an empty local list picks up the shared exclusion on refresh
        let db2 = Database::open_in_memory().expect("mem db2");
        refresh_local_exclusions_from_remote(&db2, &settings).await;
        assert_eq!(db2.list_cloud_excluded_shas().unwrap(), vec![sha_a.to_string()]);

        server.abort();
    }

    #[tokio::test]
    async fn full_sync_manifest_write_remerges_concurrent_changes() {
        let db = Database::open_in_memory().expect("mem db");
        let sha_local = "dd44dd44dd44dd44";
        let sha_other = "ee55ee55ee55ee55";
        let key_local = build_r2_font_key("shibafont/", sha_local, "ttf");
        let key_other = build_r2_font_key("shibafont/", sha_other, "ttf");
        let mut local = unsync_fixture_font("fd", sha_local, &key_local);
        local.file_path = "Z:/definitely/missing/fd.ttf".into();
        db.upsert_fonts_batch(&[local]).unwrap();

        let base = CloudManifest {
            version: 2,
            slim: false,
            updated_at: 1,
            public_base_url: None,
            fonts: vec![manifest_entry(sha_local, &key_local)],
            restricted_count: 0,
        };
        let concurrent = CloudManifest {
            version: 2,
            slim: false,
            updated_at: 2,
            public_base_url: None,
            fonts: vec![
                manifest_entry(sha_local, &key_local),
                manifest_entry(sha_other, &key_other),
            ],
            restricted_count: 0,
        };
        let state = Arc::new(std::sync::Mutex::new(EtagMockState::default()));
        {
            let mut g = state.lock().unwrap();
            g.objects.insert(
                "test-bucket/shibafont/manifest.json".into(),
                (serde_json::to_vec(&base).unwrap(), 1),
            );
            g.fail_next_conditional = 1;
            g.inject_on_conflict = Some(serde_json::to_vec(&concurrent).unwrap());
        }
        let (addr, server) = spawn_etag_mock_r2(state.clone()).await;
        let mut settings = AppSettings::default();
        settings.sync_mode = "r2_s3".into();
        settings.r2.endpoint = format!("http://{}", addr);
        settings.r2.bucket = "test-bucket".into();
        settings.r2.prefix = "".into();
        settings.r2.access_key_id = "ak".into();
        settings.r2.secret_access_key = "sk".into();

        let _ = sync_all_with_progress(&db, &settings, false, Arc::new(AtomicBool::new(false)), |_| {})
            .await;

        let g = state.lock().unwrap();
        assert!(g.conflicts >= 1, "guarded write should have hit the simulated conflict");
        let (bytes, _) = g.objects.get("test-bucket/shibafont/manifest.json").unwrap();
        let saved: CloudManifest = serde_json::from_slice(bytes).unwrap();
        let shas: HashSet<String> = saved.fonts.iter().map(|f| f.sha256.clone()).collect();
        assert!(shas.contains(sha_local));
        assert!(
            shas.contains(sha_other),
            "entry written concurrently by another device must survive the re-merge"
        );
        drop(g);
        server.abort();
    }

    #[tokio::test]
    async fn unsync_aborts_without_side_effects_when_index_write_keeps_conflicting() {
        let db = Database::open_in_memory().expect("mem db");
        let sha = "cc33cc33cc33cc33";
        let key = build_r2_font_key("shibafont/", sha, "ttf");
        db.upsert_fonts_batch(&[unsync_fixture_font("fc", sha, &key)]).unwrap();
        let manifest = CloudManifest {
            version: 2,
            slim: false,
            updated_at: 1,
            public_base_url: None,
            fonts: vec![manifest_entry(sha, &key)],
            restricted_count: 0,
        };
        let state = Arc::new(std::sync::Mutex::new(EtagMockState::default()));
        {
            let mut g = state.lock().unwrap();
            g.objects.insert(
                "test-bucket/shibafont/manifest.json".into(),
                (serde_json::to_vec(&manifest).unwrap(), 1),
            );
            g.objects.insert(format!("test-bucket/{}", key), (b"font".to_vec(), 1));
            g.fail_next_conditional = 99;
        }
        let (addr, server) = spawn_etag_mock_r2(state.clone()).await;
        let mut settings = AppSettings::default();
        settings.sync_mode = "r2_s3".into();
        settings.r2.endpoint = format!("http://{}", addr);
        settings.r2.bucket = "test-bucket".into();
        settings.r2.prefix = "".into();
        settings.r2.access_key_id = "ak".into();
        settings.r2.secret_access_key = "sk".into();

        let res = unsync_fonts_from_cloud(&db, &settings, &["fc".to_string()], true).await;
        assert!(res.is_err());
        let g = state.lock().unwrap();
        assert!(g.deleted.is_empty(), "no objects may be deleted when the index update fails");
        assert!(g.objects.contains_key(&format!("test-bucket/{}", key)));
        drop(g);
        let fc = db.get_font_by_id("fc").unwrap().unwrap();
        assert!(fc.cloud_synced);
        assert!(db.list_cloud_excluded_shas().unwrap().is_empty());
        server.abort();
    }

    #[test]
    fn registry_pass_backfills_os_default_fonts_and_preserves_manual() {
        let db = Database::open_in_memory().expect("mem db");
        let base = unsync_fixture_font("base", "s0", "k0");
        let arial_auto = FontRecord {
            id: "sys_arial".into(),
            file_path: "C:/Windows/Fonts/arial.ttf".into(),
            file_name: "arial.ttf".into(),
            file_sha256: "sha_arial".into(),
            source_type: "system".into(),
            display_name: "Arial".into(),
            family_zh: None,
            family_en: "Arial".into(),
            postscript_name: "ArialMT".into(),
            full_name: "Arial".into(),
            license_tier: "commercial_check".into(),
            license_manual: false,
            license_source: "auto".into(),
            license_note: None,
            ..base.clone()
        };
        let msyh_auto = FontRecord {
            id: "sys_msyh".into(),
            file_path: "C:/Windows/Fonts/msyh.ttc".into(),
            file_name: "msyh.ttc".into(),
            file_sha256: "sha_msyh".into(),
            source_type: "system".into(),
            display_name: "微软雅黑".into(),
            family_zh: Some("微软雅黑".into()),
            family_en: "Microsoft YaHei".into(),
            postscript_name: "MicrosoftYaHei".into(),
            full_name: "微软雅黑".into(),
            license_tier: "commercial_check".into(),
            license_manual: false,
            license_source: "auto".into(),
            license_note: None,
            ..base.clone()
        };
        let msyh_manual = FontRecord {
            id: "sys_msyh_bought".into(),
            file_path: "D:/Fonts/msyh_bought.ttc".into(),
            file_name: "msyh.ttc".into(),
            file_sha256: "sha_msyh_bought".into(),
            source_type: "folder".into(),
            display_name: "微软雅黑".into(),
            family_zh: Some("微软雅黑".into()),
            family_en: "Microsoft YaHei".into(),
            postscript_name: "MicrosoftYaHei".into(),
            full_name: "微软雅黑".into(),
            license_tier: "purchased".into(),
            license_manual: true,
            license_source: "manual".into(),
            license_note: Some("已购方正商业授权".into()),
            ..base.clone()
        };
        db.upsert_fonts_batch(&[arial_auto, msyh_auto, msyh_manual])
            .unwrap();

        let empty_registry = LicenseRegistry {
            version: 1,
            updated_at: 0,
            families: Vec::new(),
            rules: Vec::new(),
            custom_styles: Vec::new(),
        };
        let applied = apply_license_registry_to_db(&db, &empty_registry).unwrap();
        assert_eq!(applied, 2);

        let a = db.get_font_by_id("sys_arial").unwrap().unwrap();
        assert!(a.system_font.is_some());
        assert_eq!(
            a.license_tier,
            if matches!(crate::system_fonts::current_os(), "windows" | "macos") {
                "system"
            } else {
                "restricted"
            }
        );
        assert!(a.license_note.as_deref().unwrap_or("").contains("Windows"));

        let m = db.get_font_by_id("sys_msyh").unwrap().unwrap();
        assert_eq!(m.license_tier, "restricted");
        assert!(m.license_note.as_deref().unwrap_or("").contains("方正"));

        let bought = db.get_font_by_id("sys_msyh_bought").unwrap().unwrap();
        assert_eq!(bought.license_tier, "purchased");
        assert!(bought.license_manual);
        assert_eq!(bought.license_note.as_deref(), Some("已购方正商业授权"));
    }

    #[test]
    fn valid_font_header_validation_rejects_corrupt_html_and_accepts_fonts() {
        assert!(is_valid_font_bytes(b"\x00\x01\x00\x000123456789"));
        assert!(is_valid_font_bytes(b"OTTO0123456789"));
        assert!(is_valid_font_bytes(b"ttcf0123456789"));
        assert!(is_valid_font_bytes(b"true0123456789"));
        assert!(is_valid_font_bytes(b"wOF20123456789"));
        assert!(!is_valid_font_bytes(b"<!DOCTYPE html><html>404</html>"));
        assert!(!is_valid_font_bytes(b"\x00\x01\x00\x00")); // too short

        let dir = std::env::temp_dir().join(format!(
            "shibafont_cache_valid_test_{}",
            std::process::id()
        ));
        let cache_dir = dir.join("cloud-cache");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&cache_dir).unwrap();

        let bad_file = cache_dir.join("bad.ttf");
        std::fs::write(&bad_file, b"<html>502 Bad Gateway</html>").unwrap();
        assert!(!is_valid_cached_font_file(&bad_file));

        let good_file = cache_dir.join("good.ttf");
        std::fs::write(&good_file, b"\x00\x01\x00\x00\x00\x0c\x00\x80\x00\x03\x00\x40").unwrap();
        assert!(is_valid_cached_font_file(&good_file));

        let mut rec = FontRecord {
            file_path: bad_file.to_string_lossy().to_string(),
            source_type: "public".into(),
            cloud_synced: true,
            ..unsync_fixture_font("pub_demo", "8d1cead1150f42e5", "k0")
        };
        assert!(cloud_font_needs_download(&rec));
        rec.file_path = good_file.to_string_lossy().to_string();
        assert!(!cloud_font_needs_download(&rec));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
