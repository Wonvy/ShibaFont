use crate::db::Database;
use crate::models::{
    FontAxisInfo, FontInternalInfo, FontNameEntry, FontRecord, FontTableEntry, ScanReport,
    WatchedFolder,
};
use crate::pinyin_index::build_pinyin_fields;
use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use sha2::{Digest, Sha256};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use ttf_parser::{fonts_in_collection, name_id, Face, Permissions, PlatformId};
use walkdir::WalkDir;

const FONT_EXTS: &[&str] = &["ttf", "otf", "ttc", "woff2"];

pub fn system_font_dirs() -> Vec<PathBuf> {
    let mut dirs_out = Vec::new();
    #[cfg(target_os = "windows")]
    {
        if let Ok(win_dir) = std::env::var("WINDIR") {
            dirs_out.push(PathBuf::from(win_dir).join("Fonts"));
        } else {
            dirs_out.push(PathBuf::from(r"C:\Windows\Fonts"));
        }
        if let Ok(local_app) = std::env::var("LOCALAPPDATA") {
            dirs_out.push(
                PathBuf::from(local_app)
                    .join("Microsoft")
                    .join("Windows")
                    .join("Fonts"),
            );
        }
    }
    #[cfg(target_os = "macos")]
    {
        dirs_out.push(PathBuf::from("/System/Library/Fonts"));
        dirs_out.push(PathBuf::from("/Library/Fonts"));
        if let Some(home) = dirs::home_dir() {
            dirs_out.push(home.join("Library").join("Fonts"));
        }
    }
    #[cfg(target_os = "linux")]
    {
        dirs_out.push(PathBuf::from("/usr/share/fonts"));
        dirs_out.push(PathBuf::from("/usr/local/share/fonts"));
        if let Some(home) = dirs::home_dir() {
            dirs_out.push(home.join(".local").join("share").join("fonts"));
            dirs_out.push(home.join(".fonts"));
        }
    }
    dirs_out
}

pub fn is_supported_font_path(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| {
            let lower = e.to_ascii_lowercase();
            FONT_EXTS.contains(&lower.as_str())
        })
        .unwrap_or(false)
}

pub fn parse_font_file(
    path: &Path,
    source_type: &str,
    folder_id: Option<&str>,
    is_installed: bool,
    meta_snapshot: &HashMap<String, (bool, Vec<String>, bool, Option<String>)>,
) -> Option<FontRecord> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() == 0 {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    let sha256 = hex::encode(Sha256::digest(&bytes));
    let file_path = path.to_string_lossy().to_string();
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("unknown")
        .to_string();
    let file_ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(&file_name)
        .to_string();

    let mut family_zh: Option<String> = None;
    let mut family_en = stem.clone();
    let mut subfamily = "Regular".to_string();
    let mut postscript_name = stem.replace(' ', "");
    let mut full_name = stem.clone();
    let mut weight_class: i32 = 400;
    let mut is_italic = false;
    let mut is_variable = false;
    let mut variable_axes: Vec<FontAxisInfo> = Vec::new();
    let mut version: Option<String> = None;
    let mut copyright: Option<String> = None;
    let mut parsed_aliases: Vec<String> = Vec::new();

    if let Ok(face) = Face::parse(&bytes, 0) {
        weight_class = face.weight().to_number() as i32;
        is_italic = face.is_italic();
        is_variable = face.is_variable();
        if is_variable {
            variable_axes = face
                .variation_axes()
                .into_iter()
                .map(|a| FontAxisInfo {
                    tag: tag_to_string(a.tag),
                    min_value: a.min_value,
                    default_value: a.def_value,
                    max_value: a.max_value,
                })
                .collect();
        }
        parsed_aliases = extract_name_aliases_from_face(&face, &[]);

        let mut pref_family_zh: Option<String> = None;
        let mut pref_family_en: Option<String> = None;
        let mut std_family_zh: Option<String> = None;
        let mut std_family_en: Option<String> = None;
        let mut fallback_family: Option<String> = None;
        let mut pref_subfamily: Option<String> = None;
        let mut std_subfamily: Option<String> = None;
        let mut ps_name: Option<String> = None;
        let mut full_zh: Option<String> = None;
        let mut full_en: Option<String> = None;

        for name in face.names() {
            let text = name.to_string().or_else(|| {
                if !name.is_unicode() {
                    let s = String::from_utf8_lossy(name.name).trim().to_string();
                    if !s.is_empty() {
                        Some(s)
                    } else {
                        None
                    }
                } else {
                    None
                }
            });
            let Some(val) = text.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) else {
                continue;
            };

            let is_zh_lang = matches!(name.language_id, 0x0804 | 0x0404 | 0x0C04 | 0x1004)
                || contains_cjk(&val);
            let is_en_lang = name.language_id == 0x0409
                || (name.platform_id == PlatformId::Macintosh && name.language_id == 0);

            match name.name_id {
                name_id::TYPOGRAPHIC_FAMILY => {
                    if is_zh_lang && pref_family_zh.is_none() {
                        pref_family_zh = Some(val);
                    } else if is_en_lang && pref_family_en.is_none() {
                        pref_family_en = Some(val);
                    } else if fallback_family.is_none() {
                        fallback_family = Some(val);
                    }
                }
                name_id::FAMILY => {
                    if is_zh_lang && std_family_zh.is_none() {
                        std_family_zh = Some(val);
                    } else if is_en_lang && std_family_en.is_none() {
                        std_family_en = Some(val);
                    } else if fallback_family.is_none() {
                        fallback_family = Some(val);
                    }
                }
                name_id::TYPOGRAPHIC_SUBFAMILY => {
                    if pref_subfamily.is_none() || is_en_lang {
                        pref_subfamily = Some(val);
                    }
                }
                name_id::SUBFAMILY => {
                    if std_subfamily.is_none() || is_en_lang {
                        std_subfamily = Some(val);
                    }
                }
                name_id::POST_SCRIPT_NAME => {
                    if ps_name.is_none() || is_en_lang {
                        ps_name = Some(val);
                    }
                }
                name_id::FULL_NAME => {
                    if is_zh_lang && full_zh.is_none() {
                        full_zh = Some(val);
                    } else if is_en_lang && full_en.is_none() {
                        full_en = Some(val);
                    }
                }
                name_id::VERSION => {
                    if version.is_none() {
                        version = Some(val);
                    }
                }
                0 => {
                    if copyright.is_none() {
                        copyright = Some(val);
                    }
                }
                _ => {}
            }
        }

        family_zh = pref_family_zh.or(std_family_zh);
        if let Some(en) = pref_family_en.or(std_family_en).or(fallback_family) {
            family_en = en;
        }
        if let Some(sub) = pref_subfamily.or(std_subfamily) {
            subfamily = sub;
        }
        if let Some(ps) = ps_name {
            postscript_name = ps;
        }
        if let Some(fn_val) = full_zh.or(full_en) {
            full_name = fn_val;
        } else {
            full_name = format!("{} {}", family_en, subfamily);
        }
    } else if file_ext == "woff2" {
        // woff2 compressed sfnt isn't directly parsed by ttf-parser; keep clean stem metadata
        family_en = stem.clone();
        if contains_cjk(&stem) {
            family_zh = Some(stem.clone());
        }
    } else {
        // Still allow indexing if readable font file, or skip corrupted sfnt
        if contains_cjk(&stem) {
            family_zh = Some(stem.clone());
        }
    }

    let display_name = family_zh
        .clone()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| family_en.clone());

    let mut extra_slices: Vec<&str> = vec![
        display_name.as_str(),
        family_en.as_str(),
        full_name.as_str(),
        postscript_name.as_str(),
        stem.as_str(),
    ];
    if let Some(zh) = family_zh.as_deref() {
        extra_slices.push(zh);
    }
    let name_aliases = merge_alias_lists(&parsed_aliases, &extra_slices);

    let mut py_inputs: Vec<&str> = extra_slices;
    for alias in &name_aliases {
        py_inputs.push(alias.as_str());
    }
    let (pinyin_full, pinyin_initials) = build_pinyin_fields(&py_inputs);

    let (is_favorite, tags, cloud_synced, cloud_key) = meta_snapshot
        .get(&sha256)
        .cloned()
        .unwrap_or((false, Vec::new(), false, None));

    // Deterministic ID based on path so rescans keep stable IDs
    let id = hex::encode(Sha256::digest(file_path.as_bytes()))[..24].to_string();

    Some(FontRecord {
        id,
        file_path,
        file_name,
        file_ext,
        file_size: meta.len() as i64,
        file_sha256: sha256,
        source_type: source_type.to_string(),
        folder_id: folder_id.map(|s| s.to_string()),
        display_name,
        family_zh,
        family_en,
        subfamily,
        postscript_name,
        full_name,
        weight_class,
        is_italic,
        is_variable,
        variable_axes,
        version,
        copyright,
        pinyin_full,
        pinyin_initials,
        is_installed,
        is_activated: is_installed,
        is_favorite,
        tags,
        collection_ids: Vec::new(),
        name_aliases,
        cloud_synced,
        cloud_key,
        updated_at: chrono::Utc::now().timestamp(),
    })
}

fn contains_cjk(s: &str) -> bool {
    s.chars().any(|c| ('\u{4E00}'..='\u{9FFF}').contains(&c))
}

pub fn scan_all_sources(db: &Database, scan_system: bool) -> Result<ScanReport, String> {
    let start = Instant::now();
    let snapshot = db.snapshot_user_meta_by_sha();
    let mut added_or_updated = 0usize;
    let mut removed = 0usize;

    if scan_system {
        let mut sys_paths = HashSet::new();
        let mut sys_fonts = Vec::new();
        for dir in system_font_dirs() {
            if !dir.exists() {
                continue;
            }
            for entry in WalkDir::new(&dir).max_depth(3).into_iter().flatten() {
                let p = entry.path();
                if entry.file_type().is_file() && is_supported_font_path(p) {
                    if let Some(rec) = parse_font_file(p, "system", None, true, &snapshot) {
                        sys_paths.insert(rec.file_path.clone());
                        sys_fonts.push(rec);
                    }
                }
            }
        }
        added_or_updated += sys_fonts.len();
        if !sys_fonts.is_empty() {
            db.upsert_fonts_batch(&sys_fonts)?;
        }
        removed += db.remove_missing_paths_for_scope("system", None, &sys_paths)?;
    }

    let folders = db.list_folders()?;
    let now_ts = chrono::Utc::now().timestamp();
    for folder in folders {
        let dir = PathBuf::from(&folder.path);
        let mut folder_paths = HashSet::new();
        let mut folder_fonts = Vec::new();
        if dir.exists() {
            for entry in WalkDir::new(&dir).into_iter().flatten() {
                let p = entry.path();
                if entry.file_type().is_file() && is_supported_font_path(p) {
                    if let Some(rec) =
                        parse_font_file(p, "folder", Some(&folder.id), false, &snapshot)
                    {
                        folder_paths.insert(rec.file_path.clone());
                        folder_fonts.push(rec);
                    }
                }
            }
        }
        added_or_updated += folder_fonts.len();
        if !folder_fonts.is_empty() {
            db.upsert_fonts_batch(&folder_fonts)?;
        }
        removed += db.remove_missing_paths_for_scope("folder", Some(&folder.id), &folder_paths)?;
        let _ = db.mark_folder_scanned(&folder.id, now_ts);
    }

    let stats = db.get_stats()?;
    Ok(ScanReport {
        total_fonts: stats.total,
        added_or_updated,
        removed,
        duration_ms: start.elapsed().as_millis(),
    })
}

pub fn scan_single_folder(db: &Database, folder_id: &str) -> Result<ScanReport, String> {
    let start = Instant::now();
    let folders = db.list_folders()?;
    let folder = folders
        .into_iter()
        .find(|f| f.id == folder_id)
        .ok_or_else(|| "未找到指定字体目录".to_string())?;
    let snapshot = db.snapshot_user_meta_by_sha();
    let dir = PathBuf::from(&folder.path);
    let mut folder_paths = HashSet::new();
    let mut folder_fonts = Vec::new();

    if dir.exists() {
        for entry in WalkDir::new(&dir).into_iter().flatten() {
            let p = entry.path();
            if entry.file_type().is_file() && is_supported_font_path(p) {
                if let Some(rec) =
                    parse_font_file(p, "folder", Some(&folder.id), false, &snapshot)
                {
                    folder_paths.insert(rec.file_path.clone());
                    folder_fonts.push(rec);
                }
            }
        }
    }

    let count = folder_fonts.len();
    if !folder_fonts.is_empty() {
        db.upsert_fonts_batch(&folder_fonts)?;
    }
    let removed = db.remove_missing_paths_for_scope("folder", Some(&folder.id), &folder_paths)?;
    let _ = db.mark_folder_scanned(&folder.id, chrono::Utc::now().timestamp());
    let stats = db.get_stats()?;

    Ok(ScanReport {
        total_fonts: stats.total,
        added_or_updated: count,
        removed,
        duration_ms: start.elapsed().as_millis(),
    })
}

/// Manages file system watchers for user custom font directories.
pub struct FolderWatcherManager {
    watcher: Mutex<Option<RecommendedWatcher>>,
    watched_paths: Mutex<Vec<PathBuf>>,
}

impl FolderWatcherManager {
    pub fn start<F>(on_change: F) -> Self
    where
        F: Fn() + Send + Sync + 'static,
    {
        let last_fire = Arc::new(Mutex::new(Instant::now() - Duration::from_secs(10)));
        let cb = Arc::new(on_change);
        let lf = last_fire.clone();
        let watcher = notify::recommended_watcher(move |res: Result<Event, notify::Error>| {
            if let Ok(ev) = res {
                let interesting = ev.paths.iter().any(|p| is_supported_font_path(p) || p.is_dir());
                if !interesting {
                    return;
                }
                if let Ok(mut guard) = lf.lock() {
                    if guard.elapsed() >= Duration::from_millis(900) {
                        *guard = Instant::now();
                        let cb_clone = cb.clone();
                        std::thread::spawn(move || {
                            std::thread::sleep(Duration::from_millis(600));
                            cb_clone();
                        });
                    }
                }
            }
        })
        .ok();

        Self {
            watcher: Mutex::new(watcher),
            watched_paths: Mutex::new(Vec::new()),
        }
    }

    pub fn sync_paths(&self, paths: Vec<PathBuf>) {
        let Ok(mut w_guard) = self.watcher.lock() else {
            return;
        };
        let Some(ref mut w) = *w_guard else {
            return;
        };
        let Ok(mut p_guard) = self.watched_paths.lock() else {
            return;
        };
        for old in p_guard.drain(..) {
            let _ = w.unwatch(&old);
        }
        for p in paths {
            if p.exists() && w.watch(&p, RecursiveMode::Recursive).is_ok() {
                p_guard.push(p);
            }
        }
    }
}

fn name_id_label(id: u16) -> &'static str {
    match id {
        0 => "Copyright",
        1 => "Font Family",
        2 => "Font Subfamily",
        3 => "Unique ID",
        4 => "Full Name",
        5 => "Version",
        6 => "PostScript Name",
        7 => "Trademark",
        8 => "Manufacturer",
        9 => "Designer",
        10 => "Description",
        11 => "Vendor URL",
        12 => "Designer URL",
        13 => "License Description",
        14 => "License URL",
        16 => "Typographic Family",
        17 => "Typographic Subfamily",
        18 => "Compatible Full",
        19 => "Sample Text",
        20 => "PostScript CID",
        21 => "WWS Family",
        22 => "WWS Subfamily",
        _ => "Custom",
    }
}

fn platform_label(p: PlatformId) -> &'static str {
    match p {
        PlatformId::Unicode => "Unicode",
        PlatformId::Macintosh => "Macintosh",
        PlatformId::Iso => "ISO",
        PlatformId::Windows => "Windows",
        PlatformId::Custom => "Custom",
    }
}

fn language_label(p: PlatformId, lang_id: u16) -> String {
    match (p, lang_id) {
        (PlatformId::Windows, 0x0409) => "en-US".to_string(),
        (PlatformId::Windows, 0x0804) => "zh-CN".to_string(),
        (PlatformId::Windows, 0x0404) => "zh-TW".to_string(),
        (PlatformId::Windows, 0x0C04) => "zh-HK".to_string(),
        (PlatformId::Windows, 0x0411) => "ja-JP".to_string(),
        (PlatformId::Windows, 0x0412) => "ko-KR".to_string(),
        (PlatformId::Macintosh, 0) => "en".to_string(),
        (PlatformId::Macintosh, 33) => "zh-CN".to_string(),
        (PlatformId::Macintosh, 19) => "zh-TW".to_string(),
        _ => format!("0x{:04X}", lang_id),
    }
}

fn tag_to_string(tag: ttf_parser::Tag) -> String {
    let bytes = tag.to_bytes();
    String::from_utf8_lossy(&bytes).to_string()
}

fn merge_alias_lists(primary: &[String], extras: &[&str]) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for raw in primary.iter().map(|s| s.as_str()).chain(extras.iter().copied()) {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let key = trimmed.to_lowercase();
        if seen.insert(key) {
            out.push(trimmed.to_string());
        }
    }
    out
}

pub fn extract_name_aliases_from_face(face: &Face<'_>, extras: &[&str]) -> Vec<String> {
    let mut collected = Vec::new();
    for name in face.names() {
        if !matches!(name.name_id, 1 | 4 | 6 | 16 | 18 | 21) {
            continue;
        }
        let text = name.to_string().or_else(|| {
            if !name.is_unicode() {
                let s = String::from_utf8_lossy(name.name).trim().to_string();
                if !s.is_empty() {
                    Some(s)
                } else {
                    None
                }
            } else {
                None
            }
        });
        if let Some(val) = text.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
            collected.push(val);
        }
    }
    merge_alias_lists(&collected, extras)
}

pub fn extract_name_aliases_from_info(info: &FontInternalInfo, extras: &[&str]) -> Vec<String> {
    let mut collected = Vec::new();
    for entry in &info.names {
        if matches!(entry.name_id, 1 | 4 | 6 | 16 | 18 | 21) {
            let trimmed = entry.value.trim();
            if !trimmed.is_empty() {
                collected.push(trimmed.to_string());
            }
        }
    }
    merge_alias_lists(&collected, extras)
}

pub fn inspect_font_file_internals(font: &FontRecord) -> Result<FontInternalInfo, String> {
    let path = Path::new(&font.file_path);
    if !path.is_file() {
        return Err("本地字体文件不存在，无法读取内部表信息".to_string());
    }
    let bytes = fs::read(path).map_err(|e| format!("读取字体文件失败: {}", e))?;
    inspect_font_file_internals_from_bytes(font, &bytes)
}

pub fn inspect_font_file_internals_from_bytes(
    font: &FontRecord,
    bytes: &[u8],
) -> Result<FontInternalInfo, String> {
    let face_count = fonts_in_collection(bytes).unwrap_or(1);

    let face = Face::parse(bytes, 0)
        .map_err(|e| format!("无法解析 SFNT 结构 ({}): {:?}", font.file_ext, e))?;

    let bbox = face.global_bounding_box();
    let underline = face.underline_metrics();
    let strikeout = face.strikeout_metrics();

    let permissions = face.permissions().map(|p| match p {
        Permissions::Installable => "Installable (允许嵌入与安装)".to_string(),
        Permissions::Restricted => "Restricted (禁止嵌入)".to_string(),
        Permissions::PreviewAndPrint => "Preview & Print (仅预览与打印)".to_string(),
        Permissions::Editable => "Editable (可编辑嵌入)".to_string(),
    });

    let axes = face
        .variation_axes()
        .into_iter()
        .map(|a| FontAxisInfo {
            tag: tag_to_string(a.tag),
            min_value: a.min_value,
            default_value: a.def_value,
            max_value: a.max_value,
        })
        .collect();

    let mut feature_set: BTreeSet<String> = BTreeSet::new();
    if let Some(gsub) = face.tables().gsub {
        for f in gsub.features {
            feature_set.insert(tag_to_string(f.tag));
        }
    }
    if let Some(gpos) = face.tables().gpos {
        for f in gpos.features {
            feature_set.insert(tag_to_string(f.tag));
        }
    }

    let mut scripts = Vec::new();
    if face.glyph_index('A').is_some() || face.glyph_index('a').is_some() {
        scripts.push("Latin".to_string());
    }
    if face.glyph_index('中').is_some() || face.glyph_index('字').is_some() {
        scripts.push("CJK (中文)".to_string());
    }
    if face.glyph_index('あ').is_some() {
        scripts.push("Japanese Kana".to_string());
    }
    if face.glyph_index('한').is_some() {
        scripts.push("Hangul".to_string());
    }
    if face.glyph_index('Д').is_some() {
        scripts.push("Cyrillic".to_string());
    }
    if face.glyph_index('Ω').is_some() {
        scripts.push("Greek".to_string());
    }
    if face.glyph_index('€').is_some() || face.glyph_index('©').is_some() {
        scripts.push("Symbols".to_string());
    }

    let mut tables: Vec<FontTableEntry> = face
        .raw_face()
        .table_records
        .into_iter()
        .map(|tr| FontTableEntry {
            tag: tag_to_string(tr.tag),
            size: tr.length as usize,
        })
        .collect();
    tables.sort_by(|a, b| b.size.cmp(&a.size));

    let mut names = Vec::new();
    for name in face.names() {
        let val = name.to_string().or_else(|| {
            if !name.is_unicode() {
                let s = String::from_utf8_lossy(name.name).trim().to_string();
                if !s.is_empty() {
                    Some(s)
                } else {
                    None
                }
            } else {
                None
            }
        });
        let Some(value) = val.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) else {
            continue;
        };
        names.push(FontNameEntry {
            name_id: name.name_id,
            label: name_id_label(name.name_id).to_string(),
            platform: platform_label(name.platform_id).to_string(),
            language_id: name.language_id,
            language: language_label(name.platform_id, name.language_id),
            value,
        });
    }

    Ok(FontInternalInfo {
        font_id: font.id.clone(),
        file_path: font.file_path.clone(),
        file_name: font.file_name.clone(),
        file_ext: font.file_ext.clone(),
        file_size: font.file_size,
        file_sha256: font.file_sha256.clone(),
        face_count,
        units_per_em: face.units_per_em(),
        number_of_glyphs: face.number_of_glyphs(),
        ascender: face.ascender(),
        descender: face.descender(),
        line_gap: face.line_gap(),
        cap_height: face.capital_height(),
        x_height: face.x_height(),
        bbox: [bbox.x_min, bbox.y_min, bbox.x_max, bbox.y_max],
        underline_position: underline.map(|u| u.position),
        underline_thickness: underline.map(|u| u.thickness),
        strikeout_position: strikeout.map(|s| s.position),
        strikeout_thickness: strikeout.map(|s| s.thickness),
        weight_class: face.weight().to_number(),
        width_class: face.width().to_number(),
        is_regular: face.is_regular(),
        is_bold: face.is_bold(),
        is_italic: face.is_italic(),
        is_monospaced: face.is_monospaced(),
        is_variable: face.is_variable(),
        permissions,
        axes,
        scripts,
        opentype_features: feature_set.into_iter().collect(),
        tables,
        names,
    })
}

fn ensure_imported_folder(db: &Database) -> Result<WatchedFolder, String> {
    let dir = db.data_dir.join("imported-fonts");
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建导入字体目录: {}", e))?;
    db.add_folder(&dir.to_string_lossy(), Some("拖入导入"))
}

pub fn import_font_bytes(
    db: &Database,
    watcher: &FolderWatcherManager,
    file_name: &str,
    bytes: &[u8],
) -> Result<(WatchedFolder, FontRecord), String> {
    let clean_name = Path::new(file_name)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("imported_font.ttf")
        .to_string();
    if !is_supported_font_path(Path::new(&clean_name)) {
        return Err(format!("不支持的字体格式: {}", clean_name));
    }
    let folder = ensure_imported_folder(db)?;
    let dest = PathBuf::from(&folder.path).join(&clean_name);
    fs::write(&dest, bytes).map_err(|e| format!("写入导入字体失败: {}", e))?;

    let snapshot = db.snapshot_user_meta_by_sha();
    let rec = parse_font_file(&dest, "folder", Some(&folder.id), false, &snapshot)
        .ok_or_else(|| format!("无法解析字体文件: {}", clean_name))?;
    db.upsert_fonts_batch(&[rec.clone()])?;
    let _ = db.mark_folder_scanned(&folder.id, chrono::Utc::now().timestamp());

    if let Ok(all_folders) = db.list_folders() {
        watcher.sync_paths(all_folders.into_iter().map(|f| PathBuf::from(f.path)).collect());
    }
    Ok((folder, rec))
}

pub fn import_dropped_paths(
    db: &Database,
    watcher: &FolderWatcherManager,
    paths: &[String],
) -> Result<ScanReport, String> {
    let start = Instant::now();
    let snapshot = db.snapshot_user_meta_by_sha();
    let mut added_or_updated = 0usize;
    let mut imported_folder: Option<WatchedFolder> = None;

    for raw in paths {
        let p = PathBuf::from(raw.trim());
        if p.is_dir() {
            let folder = db.add_folder(&p.to_string_lossy(), None)?;
            let rep = scan_single_folder(db, &folder.id)?;
            added_or_updated += rep.added_or_updated;
        } else if p.is_file() && is_supported_font_path(&p) {
            let folder = match &imported_folder {
                Some(f) => f.clone(),
                None => {
                    let f = ensure_imported_folder(db)?;
                    imported_folder = Some(f.clone());
                    f
                }
            };
            let fname = p
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("font.ttf");
            let dest = PathBuf::from(&folder.path).join(fname);
            if dest != p {
                fs::copy(&p, &dest).map_err(|e| format!("复制字体失败: {}", e))?;
            }
            if let Some(rec) = parse_font_file(&dest, "folder", Some(&folder.id), false, &snapshot) {
                db.upsert_fonts_batch(&[rec])?;
                added_or_updated += 1;
            }
        }
    }

    if let Some(f) = imported_folder {
        let _ = db.mark_folder_scanned(&f.id, chrono::Utc::now().timestamp());
    }
    if let Ok(all_folders) = db.list_folders() {
        watcher.sync_paths(all_folders.into_iter().map(|f| PathBuf::from(f.path)).collect());
    }

    let stats = db.get_stats()?;
    Ok(ScanReport {
        total_fonts: stats.total,
        added_or_updated,
        removed: 0,
        duration_ms: start.elapsed().as_millis(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inspect_font_internals_handles_system_font_or_missing_gracefully() {
        let win_arial = PathBuf::from(r"C:\Windows\Fonts\arial.ttf");
        if win_arial.is_file() {
            let snapshot = HashMap::new();
            let rec = parse_font_file(&win_arial, "system", None, true, &snapshot)
                .expect("parse arial.ttf");
            let info = inspect_font_file_internals(&rec).expect("inspect arial.ttf");
            assert!(info.units_per_em > 0);
            assert!(info.number_of_glyphs > 100);
            assert!(!info.tables.is_empty());
            assert!(!info.names.is_empty());
        } else {
            let fake = FontRecord {
                id: "missing".into(),
                file_path: "Z:/nonexistent/font.ttf".into(),
                file_name: "font.ttf".into(),
                file_ext: "ttf".into(),
                file_size: 0,
                file_sha256: "".into(),
                source_type: "folder".into(),
                folder_id: None,
                display_name: "Missing".into(),
                family_zh: None,
                family_en: "Missing".into(),
                subfamily: "Regular".into(),
                postscript_name: "Missing".into(),
                full_name: "Missing".into(),
                weight_class: 400,
                is_italic: false,
                is_variable: false,
                variable_axes: vec![],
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
                cloud_synced: false,
                cloud_key: None,
                updated_at: 0,
            };
            assert!(inspect_font_file_internals(&fake).is_err());
        }
    }
}
