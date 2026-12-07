use crate::db::{is_valid_license_tier, Database, ScanCacheEntry, UserFontMetaSnapshot};
use crate::models::{
    ExportPackReport, FontAxisInfo, FontInternalInfo, FontNameEntry, FontRecord, FontTableEntry,
    GlyphEntry, GlyphListResponse, ImportToFolderReport, ScanReport, TaskProgressEvent,
    TextCoverageResult, WatchedFolder,
};
use crate::pinyin_index::build_pinyin_fields;
use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use sha2::{Digest, Sha256};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs;
use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant, UNIX_EPOCH};
use ttf_parser::{fonts_in_collection, name_id, Face, Permissions, PlatformId};
use walkdir::WalkDir;
use zip::write::SimpleFileOptions;
use zip::{ZipArchive, ZipWriter};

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
    is_supported_font_path_with_opts(path, false)
}

pub fn is_supported_font_path_with_opts(path: &Path, skip_woff2: bool) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| {
            let lower = e.to_ascii_lowercase();
            if skip_woff2 && lower == "woff2" {
                return false;
            }
            FONT_EXTS.contains(&lower.as_str())
        })
        .unwrap_or(false)
}

fn strip_font_ext_suffixes(raw: &str) -> String {
    let mut s = raw.trim().to_string();
    loop {
        let lower = s.to_ascii_lowercase();
        let matched = [".woff2", ".woff", ".ttf", ".otf", ".ttc"]
            .iter()
            .find(|ext| lower.ends_with(*ext) && s.len() > ext.len());
        if let Some(ext) = matched {
            s.truncate(s.len() - ext.len());
        } else {
            break;
        }
    }
    s
}

pub fn parse_font_file(
    path: &Path,
    source_type: &str,
    folder_id: Option<&str>,
    is_installed: bool,
    folder_defaults: Option<&WatchedFolder>,
    meta_snapshot: &HashMap<String, UserFontMetaSnapshot>,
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

    let raw_stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(&file_name);
    let stem = strip_font_ext_suffixes(raw_stem);

    let mut family_zh: Option<String> = None;
    let mut family_en = stem.clone();
    let mut subfamily = "Regular".to_string();
    let mut postscript_name = stem.replace(' ', "");
    let mut full_name = stem.clone();
    let mut weight_class: i32 = 400;
    let mut width_ratio: f32 = 0.0;
    let mut is_italic = false;
    let mut is_variable = false;
    let mut variable_axes: Vec<FontAxisInfo> = Vec::new();
    let mut detected_scripts: Vec<String> = Vec::new();
    let mut version: Option<String> = None;
    let mut copyright: Option<String> = None;
    let mut license_text: Option<String> = None;
    let mut parsed_aliases: Vec<String> = Vec::new();

    let mut parsed_face_ok = false;
    if let Ok(face) = Face::parse(&bytes, 0) {
        parsed_face_ok = true;
        weight_class = face.weight().to_number() as i32;
        width_ratio = detect_width_ratio(&face);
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
        let mut full_fallback: Option<String> = None;

        for (name, val) in ordered_decoded_names(&face) {
            let is_zh_lang = is_zh_name_lang(name.platform_id, name.language_id, &val);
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
                    } else if full_fallback.is_none() {
                        full_fallback = Some(val);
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
                13 | 14 => {
                    if license_text.is_none() {
                        license_text = Some(val);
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
        if let Some(fn_val) = full_zh.or(full_en).or(full_fallback) {
            full_name = fn_val;
        } else {
            full_name = format!("{} {}", family_en, subfamily);
        }

        let joined_meta = format!(
            "{} {} {} {} {}",
            family_zh.as_deref().unwrap_or(""),
            family_en,
            full_name,
            postscript_name,
            file_name
        );
        detected_scripts = detect_font_scripts(&face, &joined_meta);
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
    if !parsed_face_ok {
        let joined_meta = format!(
            "{} {} {} {}",
            family_zh.as_deref().unwrap_or(""),
            family_en,
            full_name,
            file_name
        );
        detected_scripts = detect_font_scripts_from_name(&joined_meta);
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

    let snap_opt = meta_snapshot.get(&sha256);
    let (is_favorite, mut tags, cloud_synced, cloud_key) = snap_opt
        .map(|s| {
            (
                s.is_favorite,
                s.tags.clone(),
                s.cloud_synced,
                s.cloud_key.clone(),
            )
        })
        .unwrap_or((false, Vec::new(), false, None));

    // Deterministic ID based on path so rescans keep stable IDs
    let id = hex::encode(Sha256::digest(file_path.as_bytes()))[..24].to_string();
    let detected_license = detect_license_tier_with_file(
        family_zh.as_deref(),
        &family_en,
        &full_name,
        &postscript_name,
        Some(&file_name),
        copyright.as_deref(),
        license_text.as_deref(),
    );
    let system_default_note = crate::system_fonts::lookup_by_meta(
        family_zh.as_deref(),
        &family_en,
        &full_name,
        &postscript_name,
        Some(&file_name),
    )
    .map(|e| e.resolved_note_zh(crate::system_fonts::current_os()));
    let folder_lic = folder_defaults
        .and_then(|f| f.default_license_tier.as_deref())
        .map(str::trim)
        .filter(|t| !t.is_empty() && is_valid_license_tier(t));
    let folder_style = folder_defaults
        .and_then(|f| f.default_style.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());
    let folder_brand = folder_defaults
        .and_then(|f| f.default_brand.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());

    if let Some(fd) = folder_defaults {
        let is_locked = snap_opt
            .map(|s| s.license_manual || s.license_source == "manual")
            .unwrap_or(false);
        if !is_locked {
            for t in &fd.default_tags {
                let clean = t.trim();
                if !clean.is_empty() && !tags.iter().any(|x| x == clean) {
                    tags.push(clean.to_string());
                }
            }
        }
    }

    let (
        license_tier,
        license_manual,
        license_source,
        license_note,
        license_expires_at,
        style_override,
        brand_override,
        script_override,
    ) = match snap_opt {
        Some(s)
            if (s.license_manual || s.license_source == "manual")
                && is_valid_license_tier(&s.license_tier) =>
        {
            (
                s.license_tier.clone(),
                true,
                "manual".to_string(),
                s.license_note.clone(),
                s.license_expires_at.clone(),
                s.style_override.clone(),
                s.brand_override.clone(),
                s.script_override.clone(),
            )
        }
        Some(s)
            if matches!(s.license_source.as_str(), "ai" | "registry")
                && is_valid_license_tier(&s.license_tier) =>
        {
            (
                s.license_tier.clone(),
                false,
                s.license_source.clone(),
                s.license_note.clone(),
                s.license_expires_at.clone(),
                s.style_override.clone().or(folder_style),
                s.brand_override.clone().or(folder_brand),
                s.script_override.clone(),
            )
        }
        _ => {
            let (tier, source, default_note) = if let Some(t) = folder_lic {
                (t.to_string(), "folder".to_string(), None)
            } else {
                (detected_license, "auto".to_string(), system_default_note)
            };
            (
                tier,
                false,
                source,
                snap_opt
                    .and_then(|s| s.license_note.clone())
                    .or(default_note),
                snap_opt.and_then(|s| s.license_expires_at.clone()),
                snap_opt
                    .and_then(|s| s.style_override.clone())
                    .or(folder_style),
                snap_opt
                    .and_then(|s| s.brand_override.clone())
                    .or(folder_brand),
                snap_opt.and_then(|s| s.script_override.clone()),
            )
        }
    };

    let mut rec = FontRecord {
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
        width_ratio,
        is_italic,
        is_variable,
        variable_axes,
        detected_scripts,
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
        license_tier,
        license_manual,
        license_source,
        license_note,
        license_expires_at,
        style_override,
        brand_override,
        script_override,
        use_count: 0,
        last_used_at: None,
        cloud_synced,
        cloud_key,
        preview_key: None,
        updated_at: chrono::Utc::now().timestamp(),
        license_ref: None,
        system_font: None,
    };
    rec.license_ref = crate::license_reference::summary_for(&rec);
    rec.system_font = crate::system_fonts::summary_for(&rec);
    Some(rec)
}

pub fn detect_license_tier(
    family_zh: Option<&str>,
    family_en: &str,
    full_name: &str,
    postscript_name: &str,
    copyright: Option<&str>,
    license_text: Option<&str>,
) -> String {
    detect_license_tier_with_file(
        family_zh,
        family_en,
        full_name,
        postscript_name,
        None,
        copyright,
        license_text,
    )
}

pub fn detect_license_tier_with_file(
    family_zh: Option<&str>,
    family_en: &str,
    full_name: &str,
    postscript_name: &str,
    file_name: Option<&str>,
    copyright: Option<&str>,
    license_text: Option<&str>,
) -> String {
    let meta = format!(
        "{} {} {} {} {} {}",
        family_zh.unwrap_or(""),
        family_en,
        full_name,
        postscript_name,
        copyright.unwrap_or(""),
        license_text.unwrap_or("")
    )
    .to_ascii_lowercase();

    let raw_all = format!(
        "{} {} {} {}",
        family_zh.unwrap_or(""),
        family_en,
        copyright.unwrap_or(""),
        license_text.unwrap_or("")
    );

    let ps_lower = postscript_name.trim().to_ascii_lowercase();

    // Built-in Windows & macOS default font catalog takes precedence over generic
    // copyright substring heuristics (e.g. Arial embeds an MIT notice for its Hebrew
    // subset even though Arial itself is OS-licensed, not open source).
    if let Some(sys) = crate::system_fonts::lookup_by_meta(
        family_zh,
        family_en,
        full_name,
        postscript_name,
        file_name,
    ) {
        return sys
            .effective_license_tier(crate::system_fonts::current_os())
            .to_string();
    }

    if meta.contains("open font license")
        || meta.contains("sil ofl")
        || meta.contains("ofl-1")
        || meta.contains("apache license")
        || meta.contains("mit license")
        || meta.contains("gnu general public license")
        || meta.contains("ubuntu font licence")
        || meta.contains("source han")
        || meta.contains("noto sans")
        || meta.contains("noto serif")
        || meta.contains("lxgw")
        || meta.contains("smiley sans")
        || meta.contains("jetbrains")
        || meta.contains("fira ")
        || meta.contains("roboto")
        || meta.contains("inter ")
        || meta == "inter"
        || meta.contains("maple mono")
        || meta.contains("sarasa")
        || meta.contains("cascadia")
        || meta.contains("ibm plex")
        || meta.contains("wenquanyi")
        || meta.contains("zhuque")
        || meta.contains("plangothic")
        || meta.contains("chiron")
        || meta.contains("huninn")
        || meta.contains("chill")
        || raw_all.contains("思源")
        || raw_all.contains("霞鹜")
        || raw_all.contains("得意黑")
        || raw_all.contains("文泉驿")
        || raw_all.contains("更纱")
        || raw_all.contains("朱雀")
        || raw_all.contains("遍黑体")
        || raw_all.contains("昭源")
        || raw_all.contains("粉圆")
        || raw_all.contains("寒蝉")
    {
        return "open_source".to_string();
    }

    if meta.contains("free for commercial")
        || raw_all.contains("方正黑体")
        || raw_all.contains("方正书宋")
        || raw_all.contains("方正仿宋")
        || raw_all.contains("方正楷体")
        || meta.contains("fzshusong")
        || meta.contains("fzfangsong")
        || meta.contains("fzkaiti")
        || ps_lower.starts_with("fzht")
        || ps_lower.starts_with("fzhj")
        || ps_lower.starts_with("fzss")
        || ps_lower.starts_with("fzfs")
        || ps_lower.starts_with("fzkt")
        || meta.contains("alibaba puhuiti")
        || meta.contains("alimama")
        || meta.contains("harmonyos")
        || meta.contains("misans")
        || meta.contains("oppo sans")
        || meta.contains("vivo sans")
        || meta.contains("zcool")
        || meta.contains("pangmenzhengdao")
        || meta.contains("dingtalk")
        || meta.contains("douyin sans")
        || meta.contains("youshe")
        || meta.contains("jiangcheng")
        || meta.contains("canger")
        || meta.contains("tsanger")
        || meta.contains("yangrendong")
        || meta.contains("baotu")
        || meta.contains("lianmeng")
        || meta.contains("yozai")
        || meta.contains("xiaolai")
        || meta.contains("huangkaihua")
        || raw_all.contains("免费商用")
        || raw_all.contains("阿里巴巴普惠体")
        || raw_all.contains("阿里妈妈")
        || raw_all.contains("鸿蒙")
        || raw_all.contains("站酷")
        || raw_all.contains("庞门正道")
        || raw_all.contains("优设")
        || raw_all.contains("抖音美好体")
        || raw_all.contains("钉钉进步体")
        || raw_all.contains("江城")
        || raw_all.contains("仓耳")
        || raw_all.contains("杨任东")
        || raw_all.contains("包图")
        || raw_all.contains("联盟起艺")
        || raw_all.contains("悠哉")
        || raw_all.contains("小赖")
        || raw_all.contains("黄凯华")
    {
        return "free_commercial".to_string();
    }

    if meta.contains("microsoft yahei")
        || meta.contains("microsoft jhenghei")
        || meta.contains("pingfang")
        || meta.contains("simsun")
        || meta.contains("simhei")
        || meta.contains("kaiti")
        || meta.contains("fangsong")
        || meta.contains("mingliu")
        || meta.contains("dfkai")
        || meta.contains("dengxian")
        || meta.contains("youyuan")
        || meta.contains("lisu")
        || meta.contains("stsong")
        || meta.contains("stkaiti")
        || meta.contains("stfangsong")
        || meta.contains("stheiti")
        || meta.contains("founder")
        || meta.contains("hanyi")
        || meta.contains("dynacomware")
        || meta.contains("zaozi")
        || meta.contains("zihun")
        || meta.contains("monotype")
        || meta.contains("arphic")
        || meta.contains("reeji")
        || meta.contains("yegenyou")
        || meta.contains("tensentype")
        || meta.contains("jinmei")
        || ps_lower.starts_with("fz")
        || ps_lower.starts_with("hy")
        || ps_lower.starts_with("df")
        || ps_lower.starts_with("mf")
        || raw_all.contains("微软雅黑")
        || raw_all.contains("微软正黑")
        || raw_all.contains("苹方")
        || raw_all.contains("等线")
        || raw_all.contains("幼圆")
        || raw_all.contains("华文")
        || raw_all.contains("方正")
        || raw_all.contains("汉仪")
        || raw_all.contains("华康")
        || raw_all.contains("造字工房")
        || raw_all.contains("字魂")
        || raw_all.contains("蒙纳")
        || raw_all.contains("文鼎")
        || raw_all.contains("锐字")
        || raw_all.contains("叶根友")
        || raw_all.contains("腾祥")
        || raw_all.contains("金梅")
    {
        return "restricted".to_string();
    }

    "commercial_check".to_string()
}

fn contains_cjk(s: &str) -> bool {
    s.chars().any(|c| ('\u{4E00}'..='\u{9FFF}').contains(&c))
}

fn has_replacement_char(s: &str) -> bool {
    s.contains('\u{FFFD}')
}

fn is_zh_name_lang(platform_id: PlatformId, language_id: u16, val: &str) -> bool {
    matches!(language_id, 0x0804 | 0x0404 | 0x0C04 | 0x1004)
        || (platform_id == PlatformId::Macintosh && matches!(language_id, 19 | 33))
        || contains_cjk(val)
}

fn clean_decoded_name(raw: &str) -> Option<String> {
    let cleaned = raw.replace('\0', "").trim().to_string();
    if cleaned.is_empty() || cleaned.contains('\u{FFFD}') {
        return None;
    }
    if cleaned.chars().any(|c| c.is_control() && !c.is_whitespace()) {
        return None;
    }
    Some(cleaned)
}

fn try_decode_with(enc: &'static encoding_rs::Encoding, raw: &[u8]) -> Option<String> {
    let (cow, _, had_errors) = enc.decode(raw);
    if had_errors {
        return None;
    }
    clean_decoded_name(&cow)
}

/// Properly decode raw non-Unicode SFNT `name` table bytes using platform/encoding/language IDs.
/// Never produces U+FFFD replacement characters (``) from GBK/Big5/Shift-JIS/EUC-KR bytes.
pub fn decode_sfnt_name_bytes(
    platform_id: PlatformId,
    encoding_id: u16,
    language_id: u16,
    raw: &[u8],
) -> Option<String> {
    // Strip embedded/trailing NUL bytes that some legacy font editors leave in Mac strings.
    let trimmed: Vec<u8> = raw.iter().copied().filter(|&b| b != 0).collect();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.is_ascii() {
        return std::str::from_utf8(&trimmed).ok().and_then(clean_decoded_name);
    }

    match platform_id {
        PlatformId::Macintosh => match encoding_id {
            25 => try_decode_with(encoding_rs::GB18030, &trimmed)
                .or_else(|| std::str::from_utf8(&trimmed).ok().and_then(clean_decoded_name)),
            2 => try_decode_with(encoding_rs::BIG5, &trimmed)
                .or_else(|| try_decode_with(encoding_rs::GB18030, &trimmed)),
            1 => try_decode_with(encoding_rs::SHIFT_JIS, &trimmed),
            3 => try_decode_with(encoding_rs::EUC_KR, &trimmed),
            0 => {
                // Many Chinese fonts mistakenly store GBK/Big5/UTF-8 bytes under MacRoman (encoding 0).
                if language_id == 33 {
                    return try_decode_with(encoding_rs::GB18030, &trimmed)
                        .or_else(|| std::str::from_utf8(&trimmed).ok().and_then(clean_decoded_name));
                }
                if language_id == 19 {
                    return try_decode_with(encoding_rs::BIG5, &trimmed)
                        .or_else(|| try_decode_with(encoding_rs::GB18030, &trimmed))
                        .or_else(|| std::str::from_utf8(&trimmed).ok().and_then(clean_decoded_name));
                }
                if language_id == 11 {
                    return try_decode_with(encoding_rs::SHIFT_JIS, &trimmed);
                }
                if language_id == 23 {
                    return try_decode_with(encoding_rs::EUC_KR, &trimmed);
                }
                if let Ok(utf8) = std::str::from_utf8(&trimmed) {
                    if let Some(s) = clean_decoded_name(utf8) {
                        return Some(s);
                    }
                }
                if let Some(gb) = try_decode_with(encoding_rs::GB18030, &trimmed) {
                    if contains_cjk(&gb) {
                        return Some(gb);
                    }
                }
                try_decode_with(encoding_rs::MACINTOSH, &trimmed)
            }
            _ => std::str::from_utf8(&trimmed)
                .ok()
                .and_then(clean_decoded_name)
                .or_else(|| {
                    try_decode_with(encoding_rs::GB18030, &trimmed).filter(|s| contains_cjk(s))
                }),
        },
        PlatformId::Windows => match encoding_id {
            2 => try_decode_with(encoding_rs::SHIFT_JIS, &trimmed),
            3 => try_decode_with(encoding_rs::GB18030, &trimmed),
            4 => try_decode_with(encoding_rs::BIG5, &trimmed),
            5 => try_decode_with(encoding_rs::EUC_KR, &trimmed),
            _ => {
                if let Ok(utf8) = std::str::from_utf8(&trimmed) {
                    if let Some(s) = clean_decoded_name(utf8) {
                        return Some(s);
                    }
                }
                if matches!(language_id, 0x0804 | 0x1004) {
                    return try_decode_with(encoding_rs::GB18030, &trimmed);
                }
                if matches!(language_id, 0x0404 | 0x0C04) {
                    return try_decode_with(encoding_rs::BIG5, &trimmed);
                }
                try_decode_with(encoding_rs::WINDOWS_1252, &trimmed)
            }
        },
        _ => std::str::from_utf8(&trimmed).ok().and_then(clean_decoded_name),
    }
}

fn decode_sfnt_name(name: &ttf_parser::name::Name<'_>) -> Option<(String, u8)> {
    if name.is_unicode() {
        if let Some(s) = name.to_string().and_then(|v| clean_decoded_name(&v)) {
            let prio = match name.platform_id {
                PlatformId::Windows => 3,
                PlatformId::Unicode => 2,
                _ => 2,
            };
            return Some((s, prio));
        }
        return None;
    }
    decode_sfnt_name_bytes(name.platform_id, name.encoding_id, name.language_id, name.name)
        .map(|s| (s, 1))
}

/// Returns decoded `name` table entries ordered with Windows/Unicode UTF-16BE entries first,
/// followed by properly decoded legacy Macintosh/codepage entries.
fn ordered_decoded_names<'a>(face: &'a Face<'a>) -> Vec<(ttf_parser::name::Name<'a>, String)> {
    let mut items: Vec<(u8, usize, ttf_parser::name::Name<'a>, String)> = Vec::new();
    for (idx, name) in face.names().into_iter().enumerate() {
        if let Some((val, prio)) = decode_sfnt_name(&name) {
            items.push((prio, idx, name, val));
        }
    }
    items.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    items.into_iter().map(|(_, _, n, s)| (n, s)).collect()
}

fn median_f32(vals: &mut [f32]) -> Option<f32> {
    if vals.is_empty() {
        return None;
    }
    vals.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let mid = vals.len() / 2;
    if vals.len() % 2 == 1 {
        Some(vals[mid])
    } else {
        Some((vals[mid - 1] + vals[mid]) * 0.5)
    }
}

fn width_class_to_ratio(width_class: u16) -> f32 {
    match width_class {
        1 => 0.50,
        2 => 0.625,
        3 => 0.75,
        4 => 0.875,
        5 => 1.00,
        6 => 1.125,
        7 => 1.25,
        8 => 1.50,
        9 => 2.00,
        _ => 1.00,
    }
}

/// Measure visual glyph width / height ratio so fonts can be sorted from narrow/tall to wide/flat.
pub fn detect_width_ratio(face: &Face<'_>) -> f32 {
    const CJK_PROBES: &[char] = &[
        '永', '国', '國', '中', '字', '汉', '漢', '民', '好', '思', '源', '美', '体', '體', '方',
        '正', '明', '新', '高', '大',
    ];
    const HANGUL_PROBES: &[char] = &['가', '나', '다', '마', '바', '사', '아', '자', '한', '글'];
    const LATIN_PROBES: &[char] = &[
        'H', 'O', 'N', 'E', 'M', 'A', 'S', 'B', 'D', 'R', 'G', 'K', 'P', 'T', 'U',
    ];

    let collect_bbox_ratios = |chars: &[char]| -> Vec<f32> {
        let mut out = Vec::with_capacity(chars.len());
        for &ch in chars {
            if let Some(gid) = face.glyph_index(ch) {
                if let Some(bb) = face.glyph_bounding_box(gid) {
                    let w = (bb.x_max as i32 - bb.x_min as i32) as f32;
                    let h = (bb.y_max as i32 - bb.y_min as i32) as f32;
                    if w > 1.0 && h > 1.0 {
                        let r = w / h;
                        if (0.15..=3.5).contains(&r) {
                            out.push(r);
                        }
                    }
                }
            }
        }
        out
    };

    let mut cjk = collect_bbox_ratios(CJK_PROBES);
    let raw = if cjk.len() >= 3 {
        median_f32(&mut cjk)
    } else {
        let mut hangul = collect_bbox_ratios(HANGUL_PROBES);
        if hangul.len() >= 3 {
            median_f32(&mut hangul)
        } else {
            let mut latin = collect_bbox_ratios(LATIN_PROBES);
            if latin.len() >= 2 {
                median_f32(&mut latin)
            } else {
                // Fallback for bitmap/CFF2 faces without glyph_bounding_box: advance / cap-height
                let ref_h = face
                    .capital_height()
                    .map(|v| v as f32)
                    .filter(|&v| v > 1.0)
                    .unwrap_or_else(|| (face.ascender() as f32).max(1.0));
                let mut adv_ratios = Vec::new();
                for &ch in CJK_PROBES.iter().chain(LATIN_PROBES.iter()) {
                    if let Some(gid) = face.glyph_index(ch) {
                        if let Some(adv) = face.glyph_hor_advance(gid) {
                            let r = (adv as f32) / ref_h;
                            if (0.15..=3.5).contains(&r) {
                                adv_ratios.push(r);
                            }
                        }
                    }
                }
                if adv_ratios.len() >= 2 {
                    median_f32(&mut adv_ratios)
                } else {
                    None
                }
            }
        }
    };

    let ratio = raw
        .unwrap_or_else(|| width_class_to_ratio(face.width().to_number()))
        .clamp(0.15, 3.0);
    (ratio * 1000.0).round() / 1000.0
}

fn read_os2_codepage_range1(face: &Face<'_>) -> u32 {
    let Some(os2_bytes) = face
        .raw_face()
        .table(ttf_parser::Tag::from_bytes(b"OS/2"))
    else {
        return 0;
    };
    if os2_bytes.len() < 82 {
        return 0;
    }
    let version = u16::from_be_bytes([os2_bytes[0], os2_bytes[1]]);
    if version < 1 {
        return 0;
    }
    u32::from_be_bytes([os2_bytes[78], os2_bytes[79], os2_bytes[80], os2_bytes[81]])
}

/// Detect supported languages/scripts from SFNT cmap, OS/2 code page bits, and name table.
/// Returns tokens from: "zh_hans", "zh_hant", "ja", "ko", "en", "symbol".
/// Fonts supporting both SC & TC return both; CJK/JP/KR fonts are never tagged "en".
pub fn detect_font_scripts(face: &Face<'_>, joined_meta: &str) -> Vec<String> {
    // 24 everyday Simplified Chinese chars (not in Big5, not in JIS X 0208)
    const SC_PROBES: &[char] = &[
        '简', '书', '东', '车', '门', '马', '风', '龙', '飞', '汉', '语', '设', '计', '办', '为',
        '动', '开', '华', '产', '业', '义', '习', '乡', '买',
    ];
    // 24 everyday Traditional Chinese chars (not in GB2312, not in JIS X 0208)
    const TC_PROBES: &[char] = &[
        '們', '說', '沒', '裡', '嗎', '讓', '幫', '樣', '產', '夠', '賣', '總', '錢', '妳', '壞',
        '廳', '雞', '嚇', '顯', '顏', '綠', '黃', '驗', '臉',
    ];
    // 24 Japanese Kana
    const KANA_PROBES: &[char] = &[
        'あ', 'い', 'う', 'え', 'お', 'か', 'き', 'く', 'け', 'こ', 'の', 'は', 'を', 'ん', 'ア',
        'イ', 'ウ', 'エ', 'オ', 'カ', 'キ', 'ク', 'ケ', 'ン',
    ];
    // 24 Japanese Shinjitai / Kokuji (JIS Level 1, not in GB2312)
    const JP_KANJI_PROBES: &[char] = &[
        '込', '働', '畑', '枠', '峠', '辻', '匂', '戻', '払', '択', '抜', '拠', '拡', '挙', '掲',
        '揺', '摂', '広', '駅', '読', '売', '黒', '発', '実',
    ];
    // 16 Korean Hangul syllables
    const KO_PROBES: &[char] = &[
        '가', '나', '다', '라', '마', '바', '사', '아', '자', '차', '카', '타', '파', '하', '한',
        '글',
    ];

    let count_hits = |chars: &[char]| -> usize {
        chars
            .iter()
            .filter(|&&c| face.glyph_index(c).is_some())
            .count()
    };

    let sc_hits = count_hits(SC_PROBES);
    let tc_hits = count_hits(TC_PROBES);
    let kana_hits = count_hits(KANA_PROBES);
    let jp_kanji_hits = count_hits(JP_KANJI_PROBES);
    let ko_hits = count_hits(KO_PROBES);
    let latin_hits = ('A'..='Z')
        .chain('a'..='z')
        .filter(|&c| face.glyph_index(c).is_some())
        .count();

    let cp1 = read_os2_codepage_range1(face);
    let os2_jis = (cp1 & (1 << 17)) != 0;
    let has_ja_name = face.names().into_iter().any(|n| n.language_id == 0x0411);
    let meta_low = joined_meta.to_ascii_lowercase();
    let meta_is_symbol = [
        "emoji",
        "symbol",
        "icon",
        "dingbat",
        "wingding",
        "webding",
        "marlett",
        "awesome",
        "codicon",
        "icomoon",
        "iconfont",
    ]
    .iter()
    .any(|kw| meta_low.contains(kw));
    let meta_mentions_ja = [
        "mincho",
        "gothic",
        "meiryo",
        "hiragino",
        "yu gothic",
        "yu mincho",
        "noto sans jp",
        "noto serif jp",
        "source han",
        "noto sans cjk",
        "noto serif cjk",
        "jp",
        "japan",
        "明朝",
        "ゴシック",
        "日文",
        "日语",
    ]
    .iter()
    .any(|kw| meta_low.contains(kw) || joined_meta.contains(kw));

    let glyph_count = face.number_of_glyphs();
    let small_subset = glyph_count < 2000;

    let mut scripts: Vec<String> = Vec::new();
    if meta_is_symbol && sc_hits < 12 && tc_hits < 12 && kana_hits < 12 && ko_hits < 8 {
        scripts.push("symbol".to_string());
        return scripts;
    }

    let is_sc = sc_hits >= 12 || (small_subset && sc_hits >= 4 && sc_hits >= tc_hits);
    let is_tc = tc_hits >= 12 || (small_subset && tc_hits >= 4 && tc_hits >= sc_hits);
    let is_ja = kana_hits >= 12
        && (has_ja_name
            || os2_jis
            || meta_mentions_ja
            || (!is_sc && !is_tc)
            || (!is_sc && jp_kanji_hits >= 8));
    let is_ko = ko_hits >= 8;

    if is_sc {
        scripts.push("zh_hans".to_string());
    }
    if is_tc {
        scripts.push("zh_hant".to_string());
    }
    if is_ja {
        scripts.push("ja".to_string());
    }
    if is_ko {
        scripts.push("ko".to_string());
    }

    if scripts.is_empty() {
        if meta_is_symbol || latin_hits < 10 {
            scripts.push("symbol".to_string());
        } else {
            scripts.push("en".to_string());
        }
    }

    scripts
}

pub fn detect_font_scripts_from_name(meta: &str) -> Vec<String> {
    let low = meta.to_ascii_lowercase();
    let mut out: Vec<String> = Vec::new();
    if [
        "emoji", "symbol", "icon", "dingbat", "wingding", "webding", "marlett", "awesome",
    ]
    .iter()
    .any(|k| low.contains(k))
    {
        return vec!["symbol".to_string()];
    }
    if low.contains("tc")
        || low.contains("hant")
        || low.contains("big5")
        || low.contains("hk")
        || low.contains("tw")
        || meta.contains("繁")
        || meta.contains("正體")
        || meta.contains("正体")
    {
        out.push("zh_hant".to_string());
    }
    if low.contains("sc")
        || low.contains("hans")
        || low.contains("gb2312")
        || low.contains("gbk")
        || low.contains("gb18030")
        || meta.contains("简")
        || meta.contains("簡")
    {
        out.push("zh_hans".to_string());
    }
    if low.contains("jp")
        || low.contains("mincho")
        || low.contains("gothic")
        || low.contains("meiryo")
        || low.contains("hiragino")
        || meta.chars().any(|c| ('\u{3040}'..='\u{30FF}').contains(&c))
    {
        out.push("ja".to_string());
    }
    if low.contains("kr")
        || low.contains("korean")
        || low.contains("hangul")
        || low.contains("malgun")
        || meta.chars().any(|c| ('\u{AC00}'..='\u{D7AF}').contains(&c))
    {
        out.push("ko".to_string());
    }
    if out.is_empty() {
        if contains_cjk(meta) {
            out.push("zh_hans".to_string());
        } else {
            out.push("en".to_string());
        }
    }
    out
}

/// Extract the font's internal Full Name (preferring ZH/EN/fallback name_id::FULL_NAME,
/// then Family + Subfamily, then fallback_stem) for auto-renaming imported font files.
pub fn extract_font_full_name_from_bytes(bytes: &[u8], fallback_stem: &str) -> String {
    let Ok(face) = Face::parse(bytes, 0) else {
        return fallback_stem.to_string();
    };
    let mut pref_family_zh: Option<String> = None;
    let mut pref_family_en: Option<String> = None;
    let mut std_family_zh: Option<String> = None;
    let mut std_family_en: Option<String> = None;
    let mut fallback_family: Option<String> = None;
    let mut pref_subfamily: Option<String> = None;
    let mut std_subfamily: Option<String> = None;
    let mut full_zh: Option<String> = None;
    let mut full_en: Option<String> = None;
    let mut full_fallback: Option<String> = None;

    for (name, val) in ordered_decoded_names(&face) {
        let is_zh_lang = is_zh_name_lang(name.platform_id, name.language_id, &val);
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
            name_id::FULL_NAME => {
                if is_zh_lang && full_zh.is_none() {
                    full_zh = Some(val);
                } else if is_en_lang && full_en.is_none() {
                    full_en = Some(val);
                } else if full_fallback.is_none() {
                    full_fallback = Some(val);
                }
            }
            _ => {}
        }
    }

    if let Some(full) = full_zh.or(full_en).or(full_fallback) {
        return full;
    }
    let family = pref_family_zh
        .or(std_family_zh)
        .or(pref_family_en)
        .or(std_family_en)
        .or(fallback_family);
    let sub = pref_subfamily.or(std_subfamily);
    match (family, sub) {
        (Some(f), Some(s)) if !s.eq_ignore_ascii_case("regular") && !f.ends_with(&s) => {
            format!("{} {}", f, s)
        }
        (Some(f), _) => f,
        _ => fallback_stem.to_string(),
    }
}

/// Silently backfill width_ratio, detected_scripts, and repair any legacy garbled names (containing U+FFFD).
pub fn backfill_missing_glyph_metrics(db: &Database) -> usize {
    let Ok(all_fonts) = db.get_all_fonts() else {
        return 0;
    };
    let snapshot = db.snapshot_user_meta_by_sha();
    let folders_map: HashMap<String, WatchedFolder> = db
        .list_folders()
        .unwrap_or_default()
        .into_iter()
        .map(|f| (f.id.clone(), f))
        .collect();
    let mut updated = 0usize;
    let mut repaired_garbled = 0usize;
    let mut batch: Vec<FontRecord> = Vec::new();
    for mut rec in all_fonts {
        if rec.file_path.starts_with("cloud://") || rec.file_path.starts_with("public://") {
            continue;
        }
        let is_garbled = has_replacement_char(&rec.display_name)
            || rec.family_zh.as_deref().map(has_replacement_char).unwrap_or(false)
            || has_replacement_char(&rec.family_en)
            || has_replacement_char(&rec.full_name)
            || has_replacement_char(&rec.postscript_name);
        if !is_garbled && rec.width_ratio > 0.0 && !rec.detected_scripts.is_empty() {
            continue;
        }
        let path = Path::new(&rec.file_path);
        if !path.is_file() {
            continue;
        }
        if is_garbled {
            let folder_defaults = rec
                .folder_id
                .as_deref()
                .and_then(|fid| folders_map.get(fid));
            if let Some(reparsed) = parse_font_file(
                path,
                &rec.source_type,
                rec.folder_id.as_deref(),
                rec.is_installed,
                folder_defaults,
                &snapshot,
            ) {
                repaired_garbled += 1;
                batch.push(reparsed);
                if batch.len() >= 64 {
                    if db.upsert_fonts_batch(&batch).is_ok() {
                        updated += batch.len();
                    }
                    batch.clear();
                }
                continue;
            }
        }
        let Ok(bytes) = fs::read(path) else {
            continue;
        };
        let joined_meta = format!(
            "{} {} {} {} {}",
            rec.family_zh.as_deref().unwrap_or(""),
            rec.family_en,
            rec.full_name,
            rec.postscript_name,
            rec.file_name
        );
        if let Ok(face) = Face::parse(&bytes, 0) {
            if rec.width_ratio <= 0.0 {
                rec.width_ratio = detect_width_ratio(&face);
            }
            if rec.detected_scripts.is_empty() {
                rec.detected_scripts = detect_font_scripts(&face, &joined_meta);
            }
        } else if rec.detected_scripts.is_empty() {
            rec.detected_scripts = detect_font_scripts_from_name(&joined_meta);
        }
        if rec.width_ratio > 0.0 || !rec.detected_scripts.is_empty() {
            batch.push(rec);
            if batch.len() >= 64 {
                if db.upsert_fonts_batch(&batch).is_ok() {
                    updated += batch.len();
                }
                batch.clear();
            }
        }
    }
    if !batch.is_empty() && db.upsert_fonts_batch(&batch).is_ok() {
        updated += batch.len();
    }
    if repaired_garbled > 0 {
        crate::logger::info(
            "scanner",
            format!("Auto-repaired {} font(s) with legacy garbled name encoding", repaired_garbled),
        );
    }
    updated
}

fn file_size_and_mtime(path: &Path) -> Option<(i64, i64)> {
    let meta = fs::metadata(path).ok()?;
    let size = meta.len() as i64;
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    Some((size, mtime))
}

struct ScopeScanOutcome {
    present_paths: HashSet<String>,
    added_or_updated: usize,
    was_cancelled: bool,
}

/// Scans a single scope (system fonts or a watched folder) using:
/// 1. Incremental `(file_size, file_mtime)` cache check to skip unchanged files without reading them.
/// 2. Multi-threaded parallel parsing (`std::thread::scope`) for new/changed files, streaming
///    parsed records back to the caller thread for batched SQLite upserts and progress reporting.
#[allow(clippy::too_many_arguments)]
fn scan_scope_incremental_parallel<F>(
    db: &Database,
    candidates: &[PathBuf],
    source_type: &str,
    folder_id: Option<&str>,
    folder: Option<&WatchedFolder>,
    always_installed: bool,
    installed_registry_paths: &HashSet<String>,
    scan_cache: &HashMap<String, ScanCacheEntry>,
    snapshot: &HashMap<String, UserFontMetaSnapshot>,
    cancel: &AtomicBool,
    phase: &str,
    processed: &mut usize,
    total_files: usize,
    on_progress: &F,
) -> Result<ScopeScanOutcome, String>
where
    F: Fn(TaskProgressEvent),
{
    let mut present_paths = HashSet::with_capacity(candidates.len());
    let mut install_updates: Vec<(String, bool)> = Vec::new();
    let mut to_parse: Vec<(&PathBuf, i64, bool)> = Vec::new();
    let mut was_cancelled = false;

    for p in candidates {
        if cancel.load(Ordering::Relaxed) {
            was_cancelled = true;
            break;
        }
        let norm_key = crate::db::normalize_dir_path_key(&p.to_string_lossy());
        let is_installed = always_installed || installed_registry_paths.contains(&norm_key);
        let Some((fsize, fmtime)) = file_size_and_mtime(p) else {
            *processed += 1;
            continue;
        };

        if let Some(cached) = scan_cache.get(&norm_key) {
            if cached.file_mtime > 0
                && cached.file_mtime == fmtime
                && cached.file_size == fsize
                && cached.source_type == source_type
                && cached.folder_id.as_deref() == folder_id
            {
                present_paths.insert(cached.file_path.clone());
                if cached.is_installed != is_installed {
                    install_updates.push((cached.file_path.clone(), is_installed));
                }
                *processed += 1;
                if *processed == 1 || *processed % 50 == 0 || *processed == total_files {
                    let fname = p
                        .file_name()
                        .and_then(|s| s.to_str())
                        .unwrap_or("")
                        .to_string();
                    on_progress(TaskProgressEvent {
                        kind: "scan".to_string(),
                        phase: phase.to_string(),
                        current: *processed,
                        total: total_files,
                        current_item: fname,
                        done: false,
                        cancelled: false,
                    });
                }
                continue;
            }
        }
        to_parse.push((p, fmtime, is_installed));
    }

    if !install_updates.is_empty() {
        db.update_fonts_installed_flags(&install_updates)?;
    }

    let mut added_or_updated = install_updates.len();
    if was_cancelled || to_parse.is_empty() {
        return Ok(ScopeScanOutcome {
            present_paths,
            added_or_updated,
            was_cancelled,
        });
    }

    let worker_count = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .clamp(1, 8)
        .min(to_parse.len());
    let next_idx = AtomicUsize::new(0);
    let (tx, rx) = mpsc::sync_channel::<(String, Option<(FontRecord, i64)>)>(256);

    let mut batch: Vec<(FontRecord, i64)> = Vec::with_capacity(128);
    let mut db_err: Option<String> = None;

    std::thread::scope(|s| {
        for _ in 0..worker_count {
            let tx_w = tx.clone();
            let next_ref = &next_idx;
            let to_parse_ref = &to_parse;
            s.spawn(move || loop {
                if cancel.load(Ordering::Relaxed) {
                    break;
                }
                let idx = next_ref.fetch_add(1, Ordering::Relaxed);
                if idx >= to_parse_ref.len() {
                    break;
                }
                let (p, fmtime, is_installed) = to_parse_ref[idx];
                let fname = p
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("")
                    .to_string();
                let parsed =
                    parse_font_file(p, source_type, folder_id, is_installed, folder, snapshot)
                        .map(|rec| (rec, fmtime));
                if tx_w.send((fname, parsed)).is_err() {
                    break;
                }
            });
        }
        drop(tx);

        for (fname, parsed) in rx {
            *processed += 1;
            if *processed == 1 || *processed % 25 == 0 || *processed == total_files {
                on_progress(TaskProgressEvent {
                    kind: "scan".to_string(),
                    phase: phase.to_string(),
                    current: *processed,
                    total: total_files,
                    current_item: fname,
                    done: false,
                    cancelled: false,
                });
            }
            if let Some((rec, fmtime)) = parsed {
                present_paths.insert(rec.file_path.clone());
                batch.push((rec, fmtime));
                if batch.len() >= 128 && db_err.is_none() {
                    added_or_updated += batch.len();
                    if let Err(e) = db.upsert_fonts_batch_with_mtimes(&batch) {
                        db_err = Some(e);
                    }
                    batch.clear();
                }
            }
        }
    });

    if let Some(e) = db_err {
        return Err(e);
    }
    if !batch.is_empty() {
        added_or_updated += batch.len();
        db.upsert_fonts_batch_with_mtimes(&batch)?;
    }
    if cancel.load(Ordering::Relaxed) {
        was_cancelled = true;
    }

    Ok(ScopeScanOutcome {
        present_paths,
        added_or_updated,
        was_cancelled,
    })
}

pub fn scan_all_sources(db: &Database, scan_system: bool) -> Result<ScanReport, String> {
    scan_all_sources_with_progress(db, scan_system, &AtomicBool::new(false), |_| {})
}

pub fn scan_all_sources_with_progress<F>(
    db: &Database,
    scan_system: bool,
    cancel: &AtomicBool,
    on_progress: F,
) -> Result<ScanReport, String>
where
    F: Fn(TaskProgressEvent),
{
    let start = Instant::now();
    let skip_woff2 = db.load_settings().skip_woff2;
    let snapshot = db.snapshot_user_meta_by_sha();
    let scan_cache = db.load_scan_cache();
    let mut added_or_updated = 0usize;
    let mut removed = 0usize;

    let installed_registry_paths = crate::activator::list_windows_installed_font_paths();
    let folders = db.list_folders()?;
    let watched_roots: Vec<String> = folders.iter().map(|f| f.path.clone()).collect();

    let mut sys_candidates: Vec<PathBuf> = Vec::new();
    let mut sys_candidate_keys: HashSet<String> = HashSet::new();
    if scan_system {
        for dir in system_font_dirs() {
            if !dir.exists() {
                continue;
            }
            for entry in WalkDir::new(&dir).max_depth(3).into_iter().flatten() {
                let p = entry.path();
                if entry.file_type().is_file() && is_supported_font_path_with_opts(p, skip_woff2) {
                    let key = crate::db::normalize_dir_path_key(&p.to_string_lossy());
                    if sys_candidate_keys.insert(key) {
                        sys_candidates.push(p.to_path_buf());
                    }
                }
            }
        }
        // Include Windows shortcut-installed fonts outside C:\Windows\Fonts that are NOT already
        // covered by a watched folder (watched folders own their own shortcut-installed fonts).
        for ext_p in crate::activator::list_windows_external_shortcut_font_files() {
            if !is_supported_font_path_with_opts(&ext_p, skip_woff2) {
                continue;
            }
            let p_str = ext_p.to_string_lossy().to_string();
            if watched_roots
                .iter()
                .any(|root| crate::db::path_is_under_dir(&p_str, root))
            {
                continue;
            }
            let key = crate::db::normalize_dir_path_key(&p_str);
            if sys_candidate_keys.insert(key) {
                sys_candidates.push(ext_p);
            }
        }
    }

    let mut folder_candidates: Vec<(WatchedFolder, Vec<PathBuf>)> = Vec::with_capacity(folders.len());
    let mut total_files = sys_candidates.len();
    for folder in folders {
        let dir = PathBuf::from(&folder.path);
        let mut files = Vec::new();
        if dir.exists() {
            for entry in WalkDir::new(&dir).into_iter().flatten() {
                let p = entry.path();
                if entry.file_type().is_file() && is_supported_font_path_with_opts(p, skip_woff2) {
                    files.push(p.to_path_buf());
                }
            }
        }
        total_files += files.len();
        folder_candidates.push((folder, files));
    }

    let mut processed = 0usize;
    let mut was_cancelled = false;

    if scan_system && !sys_candidates.is_empty() {
        let outcome = scan_scope_incremental_parallel(
            db,
            &sys_candidates,
            "system",
            None,
            None,
            true,
            &installed_registry_paths,
            &scan_cache,
            &snapshot,
            cancel,
            "system",
            &mut processed,
            total_files,
            &on_progress,
        )?;
        added_or_updated += outcome.added_or_updated;
        was_cancelled |= outcome.was_cancelled;
        if !was_cancelled {
            removed += db.remove_missing_paths_for_scope("system", None, &outcome.present_paths)?;
        }
    }

    let now_ts = chrono::Utc::now().timestamp();
    if !was_cancelled {
        for (folder, files) in &folder_candidates {
            if cancel.load(Ordering::Relaxed) {
                was_cancelled = true;
                break;
            }
            let outcome = scan_scope_incremental_parallel(
                db,
                files,
                "folder",
                Some(&folder.id),
                Some(folder),
                false,
                &installed_registry_paths,
                &scan_cache,
                &snapshot,
                cancel,
                &folder.name,
                &mut processed,
                total_files,
                &on_progress,
            )?;
            added_or_updated += outcome.added_or_updated;
            was_cancelled |= outcome.was_cancelled;
            if !was_cancelled {
                removed += db.remove_missing_paths_for_scope(
                    "folder",
                    Some(&folder.id),
                    &outcome.present_paths,
                )?;
                let _ = db.mark_folder_scanned(&folder.id, now_ts);
            }
        }
    }

    if !was_cancelled {
        let _ = crate::r2_sync::apply_cached_license_registry_to_local(db);
    }

    on_progress(TaskProgressEvent {
        kind: "scan".to_string(),
        phase: "complete".to_string(),
        current: processed,
        total: total_files,
        current_item: String::new(),
        done: true,
        cancelled: was_cancelled,
    });

    let stats = db.get_stats()?;
    Ok(ScanReport {
        total_fonts: stats.total,
        added_or_updated,
        removed,
        duration_ms: start.elapsed().as_millis(),
    })
}

pub fn scan_single_folder(
    db: &Database,
    folder_id: &str,
    subfolder_path: Option<&str>,
) -> Result<ScanReport, String> {
    let start = Instant::now();
    let folders = db.list_folders()?;
    let folder = folders
        .into_iter()
        .find(|f| f.id == folder_id)
        .ok_or_else(|| "未找到指定字体目录".to_string())?;
    let sub_clean = subfolder_path.map(str::trim).filter(|s| !s.is_empty());
    let dir = match sub_clean {
        Some(sub) => {
            if !crate::db::path_is_same_or_under_dir(sub, &folder.path) {
                return Err("目标子目录不属于该指定文件夹".to_string());
            }
            PathBuf::from(sub)
        }
        None => PathBuf::from(&folder.path),
    };
    let skip_woff2 = db.load_settings().skip_woff2;
    let installed_registry_paths = crate::activator::list_windows_installed_font_paths();
    let snapshot = db.snapshot_user_meta_by_sha();
    let scan_cache = db.load_scan_cache();
    let mut files = Vec::new();
    if dir.exists() {
        for entry in WalkDir::new(&dir).into_iter().flatten() {
            let p = entry.path();
            if entry.file_type().is_file() && is_supported_font_path_with_opts(p, skip_woff2) {
                files.push(p.to_path_buf());
            }
        }
    }

    let cancel = AtomicBool::new(false);
    let mut processed = 0usize;
    let total = files.len();
    let outcome = scan_scope_incremental_parallel(
        db,
        &files,
        "folder",
        Some(&folder.id),
        Some(&folder),
        false,
        &installed_registry_paths,
        &scan_cache,
        &snapshot,
        &cancel,
        &folder.name,
        &mut processed,
        total,
        &|_| {},
    )?;

    let removed = match sub_clean {
        Some(sub) => {
            db.remove_missing_paths_for_subfolder(&folder.id, sub, &outcome.present_paths)?
        }
        None => db.remove_missing_paths_for_scope(
            "folder",
            Some(&folder.id),
            &outcome.present_paths,
        )?,
    };
    let _ = db.mark_folder_scanned(&folder.id, chrono::Utc::now().timestamp());
    let _ = crate::r2_sync::apply_cached_license_registry_to_local(db);
    let stats = db.get_stats()?;
    crate::logger::info(
        "scanner",
        format!(
            "Rescanned {}: {} font(s) updated, {} removed ({}ms)",
            dir.display(),
            outcome.added_or_updated,
            removed,
            start.elapsed().as_millis()
        ),
    );

    Ok(ScanReport {
        total_fonts: stats.total,
        added_or_updated: outcome.added_or_updated,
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
    for (name, val) in ordered_decoded_names(face) {
        if !matches!(name.name_id, 1 | 4 | 6 | 16 | 18 | 21) {
            continue;
        }
        collected.push(val);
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
    for (name, value) in ordered_decoded_names(&face) {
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
    let rec = parse_font_file(
        &dest,
        "folder",
        Some(&folder.id),
        false,
        Some(&folder),
        &snapshot,
    )
        .ok_or_else(|| format!("无法解析字体文件: {}", clean_name))?;
    db.upsert_fonts_batch(&[rec.clone()])?;
    let _ = db.mark_folder_scanned(&folder.id, chrono::Utc::now().timestamp());

    if let Ok(all_folders) = db.list_folders() {
        watcher.sync_paths(all_folders.into_iter().map(|f| PathBuf::from(f.path)).collect());
    }
    Ok((folder, rec))
}

fn write_font_bytes_renamed_into_dir(
    dest_dir: &Path,
    source_path: Option<&Path>,
    fallback_stem: &str,
    ext: &str,
    bytes: &[u8],
) -> Result<(PathBuf, String, bool), String> {
    let ext_clean = ext.trim().trim_start_matches('.').to_ascii_lowercase();
    let src_sha = hex::encode(Sha256::digest(bytes));
    let raw_full = extract_font_full_name_from_bytes(bytes, fallback_stem);
    let clean_stem = crate::db::sanitize_font_file_stem(&raw_full, &ext_clean)
        .or_else(|_| crate::db::sanitize_font_file_stem(fallback_stem, &ext_clean))
        .unwrap_or_else(|_| "font".to_string());

    let mut suffix_num = 1u32;
    let (final_path, final_name, skipped_dup) = loop {
        let candidate_name = if suffix_num == 1 {
            format!("{}.{}", clean_stem, ext_clean)
        } else {
            format!("{} ({}).{}", clean_stem, suffix_num, ext_clean)
        };
        let candidate_path = dest_dir.join(&candidate_name);

        if let Some(src) = source_path {
            let same_path = fs::canonicalize(src)
                .ok()
                .zip(fs::canonicalize(&candidate_path).ok())
                .map(|(a, b)| a == b)
                .unwrap_or_else(|| src == candidate_path);
            if same_path {
                break (candidate_path, candidate_name, true);
            }
        }

        if candidate_path.exists() {
            if let Ok(existing_bytes) = fs::read(&candidate_path) {
                let existing_sha = hex::encode(Sha256::digest(&existing_bytes));
                if existing_sha == src_sha {
                    break (candidate_path, candidate_name, true);
                }
            }
            suffix_num += 1;
            if suffix_num > 999 {
                let short = &src_sha[..8.min(src_sha.len())];
                let fallback_name = format!("{} ({}).{}", clean_stem, short, ext_clean);
                let fallback_path = dest_dir.join(&fallback_name);
                break (fallback_path, fallback_name, false);
            }
            continue;
        }

        break (candidate_path, candidate_name, false);
    };

    if !skipped_dup {
        fs::write(&final_path, bytes).map_err(|e| format!("写入字体文件失败: {}", e))?;
    }

    Ok((final_path, final_name, skipped_dup))
}

pub fn import_font_bytes_to_folder(
    db: &Database,
    watcher: &FolderWatcherManager,
    folder_id: &str,
    target_dir: Option<&str>,
    file_name: &str,
    bytes: &[u8],
) -> Result<(WatchedFolder, FontRecord, bool), String> {
    let clean_name = Path::new(file_name)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("imported_font.ttf")
        .to_string();
    let p_name = Path::new(&clean_name);
    if !is_supported_font_path(p_name) {
        return Err(format!("不支持的字体格式: {}", clean_name));
    }
    let folder = db
        .list_folders()?
        .into_iter()
        .find(|f| f.id == folder_id)
        .ok_or_else(|| "未找到指定的监控文件夹".to_string())?;
    let dest_dir = match target_dir.map(str::trim).filter(|s| !s.is_empty()) {
        Some(sub) => {
            if !crate::db::path_is_same_or_under_dir(sub, &folder.path) {
                return Err("目标子目录不属于该指定文件夹".to_string());
            }
            PathBuf::from(sub)
        }
        None => PathBuf::from(&folder.path),
    };
    fs::create_dir_all(&dest_dir).map_err(|e| format!("无法创建目标目录: {}", e))?;

    let fallback_stem = p_name
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("font");
    let ext = p_name
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("ttf");
    let (final_path, _final_name, skipped_dup) =
        write_font_bytes_renamed_into_dir(&dest_dir, None, fallback_stem, ext, bytes)?;

    let snapshot = db.snapshot_user_meta_by_sha();
    let rec = parse_font_file(
        &final_path,
        "folder",
        Some(&folder.id),
        false,
        Some(&folder),
        &snapshot,
    )
    .ok_or_else(|| format!("无法解析字体文件: {}", clean_name))?;
    db.upsert_fonts_batch(&[rec.clone()])?;
    let _ = db.mark_folder_scanned(&folder.id, chrono::Utc::now().timestamp());
    if let Ok(all_folders) = db.list_folders() {
        watcher.sync_paths(all_folders.into_iter().map(|f| PathBuf::from(f.path)).collect());
    }
    Ok((folder, rec, skipped_dup))
}

/// Copy dropped font files (or directories / ZIPs containing fonts) into a watched folder
/// (or one of its subfolders) and auto-rename each copied file to its internal Full Name.
pub fn import_fonts_to_folder(
    db: &Database,
    watcher: &FolderWatcherManager,
    folder_id: &str,
    target_dir: Option<&str>,
    paths: &[String],
) -> Result<ImportToFolderReport, String> {
    let folder = db
        .list_folders()?
        .into_iter()
        .find(|f| f.id == folder_id)
        .ok_or_else(|| "未找到指定的监控文件夹".to_string())?;

    let dest_dir = match target_dir.map(str::trim).filter(|s| !s.is_empty()) {
        Some(sub) => {
            if !crate::db::path_is_same_or_under_dir(sub, &folder.path) {
                return Err("目标子目录不属于该指定文件夹".to_string());
            }
            PathBuf::from(sub)
        }
        None => PathBuf::from(&folder.path),
    };
    fs::create_dir_all(&dest_dir).map_err(|e| format!("无法创建目标目录: {}", e))?;

    // Gather (optional source path, fallback_stem, ext, bytes)
    let skip_woff2 = db.load_settings().skip_woff2;
    let mut items: Vec<(Option<PathBuf>, String, String, Vec<u8>)> = Vec::new();
    for raw in paths {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let p = PathBuf::from(trimmed);
        if p.is_file() && is_supported_font_path_with_opts(&p, skip_woff2) {
            if let Ok(bytes) = fs::read(&p) {
                let stem = p
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("font")
                    .to_string();
                let ext = p
                    .extension()
                    .and_then(|s| s.to_str())
                    .unwrap_or("ttf")
                    .to_ascii_lowercase();
                items.push((Some(p), stem, ext, bytes));
            }
        } else if p.is_dir() {
            for entry in WalkDir::new(&p).into_iter().flatten() {
                let ep = entry.path();
                if entry.file_type().is_file() && is_supported_font_path_with_opts(ep, skip_woff2) {
                    if let Ok(bytes) = fs::read(ep) {
                        let stem = ep
                            .file_stem()
                            .and_then(|s| s.to_str())
                            .unwrap_or("font")
                            .to_string();
                        let ext = ep
                            .extension()
                            .and_then(|s| s.to_str())
                            .unwrap_or("ttf")
                            .to_ascii_lowercase();
                        items.push((Some(ep.to_path_buf()), stem, ext, bytes));
                    }
                }
            }
        } else if p.is_file()
            && p.extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("zip"))
                .unwrap_or(false)
        {
            if let Ok(zip_bytes) = fs::read(&p) {
                if let Ok(mut archive) = ZipArchive::new(Cursor::new(&zip_bytes)) {
                    for i in 0..archive.len() {
                        let Ok(mut entry) = archive.by_index(i) else {
                            continue;
                        };
                        if entry.is_dir() {
                            continue;
                        }
                        let entry_path = Path::new(entry.name());
                        if !is_supported_font_path_with_opts(entry_path, skip_woff2) {
                            continue;
                        }
                        let stem = entry_path
                            .file_stem()
                            .and_then(|s| s.to_str())
                            .unwrap_or("font")
                            .to_string();
                        let ext = entry_path
                            .extension()
                            .and_then(|s| s.to_str())
                            .unwrap_or("ttf")
                            .to_ascii_lowercase();
                        let mut data = Vec::new();
                        if entry.read_to_end(&mut data).is_ok() && !data.is_empty() {
                            items.push((None, stem, ext, data));
                        }
                    }
                }
            }
        }
    }

    if items.is_empty() {
        return Err("未在拖入内容中检测到支持的字体文件（.ttf / .otf / .ttc / .woff2 / .zip）".to_string());
    }

    let snapshot = db.snapshot_user_meta_by_sha();
    let mut copied_count = 0usize;
    let mut skipped_duplicate_count = 0usize;
    let mut renamed_files: Vec<String> = Vec::new();
    let mut batch: Vec<FontRecord> = Vec::new();

    for (src_opt, stem, ext, bytes) in items {
        let (final_path, final_name, skipped_dup) = write_font_bytes_renamed_into_dir(
            &dest_dir,
            src_opt.as_deref(),
            &stem,
            &ext,
            &bytes,
        )?;
        if skipped_dup {
            skipped_duplicate_count += 1;
        } else {
            copied_count += 1;
            renamed_files.push(final_name);
        }
        if let Some(rec) = parse_font_file(
            &final_path,
            "folder",
            Some(&folder.id),
            false,
            Some(&folder),
            &snapshot,
        ) {
            batch.push(rec);
            if batch.len() >= 64 {
                db.upsert_fonts_batch(&batch)?;
                batch.clear();
            }
        }
    }
    if !batch.is_empty() {
        db.upsert_fonts_batch(&batch)?;
    }

    let _ = db.mark_folder_scanned(&folder.id, chrono::Utc::now().timestamp());
    if let Ok(all_folders) = db.list_folders() {
        watcher.sync_paths(all_folders.into_iter().map(|f| PathBuf::from(f.path)).collect());
    }

    let stats = db.get_stats()?;
    Ok(ImportToFolderReport {
        folder_id: folder.id,
        folder_name: folder.name,
        target_dir: dest_dir.to_string_lossy().to_string(),
        copied_count,
        skipped_duplicate_count,
        renamed_files,
        total_fonts: stats.total,
    })
}

pub fn import_dropped_paths(
    db: &Database,
    watcher: &FolderWatcherManager,
    paths: &[String],
) -> Result<ScanReport, String> {
    let start = Instant::now();
    let skip_woff2 = db.load_settings().skip_woff2;
    let snapshot = db.snapshot_user_meta_by_sha();
    let mut added_or_updated = 0usize;
    let mut imported_folder: Option<WatchedFolder> = None;

    for raw in paths {
        let p = PathBuf::from(raw.trim());
        if p.is_dir() {
            let folder = db.add_folder(&p.to_string_lossy(), None)?;
            let rep = scan_single_folder(db, &folder.id, None)?;
            added_or_updated += rep.added_or_updated;
        } else if p.is_file() && is_supported_font_path_with_opts(&p, skip_woff2) {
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
            if let Some(rec) = parse_font_file(
                &dest,
                "folder",
                Some(&folder.id),
                false,
                Some(&folder),
                &snapshot,
            ) {
                db.upsert_fonts_batch(&[rec])?;
                added_or_updated += 1;
            }
        } else if p.is_file()
            && p.extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("zip"))
                .unwrap_or(false)
        {
            if let Ok(zip_bytes) = fs::read(&p) {
                if let Ok(mut archive) = ZipArchive::new(Cursor::new(&zip_bytes)) {
                    for i in 0..archive.len() {
                        let Ok(mut entry) = archive.by_index(i) else {
                            continue;
                        };
                        if entry.is_dir() {
                            continue;
                        }
                        let entry_path = Path::new(entry.name());
                        if !is_supported_font_path_with_opts(entry_path, skip_woff2) {
                            continue;
                        }
                        let Some(fname) = entry_path
                            .file_name()
                            .and_then(|s| s.to_str())
                            .map(|s| s.to_string())
                        else {
                            continue;
                        };
                        let mut data = Vec::new();
                        if entry.read_to_end(&mut data).is_ok() {
                            let folder = match &imported_folder {
                                Some(f) => f.clone(),
                                None => {
                                    let f = ensure_imported_folder(db)?;
                                    imported_folder = Some(f.clone());
                                    f
                                }
                            };
                            let dest = PathBuf::from(&folder.path).join(fname);
                            if fs::write(&dest, &data).is_ok() {
                                if let Some(rec) = parse_font_file(
                                    &dest,
                                    "folder",
                                    Some(&folder.id),
                                    false,
                                    Some(&folder),
                                    &snapshot,
                                ) {
                                    db.upsert_fonts_batch(&[rec])?;
                                    added_or_updated += 1;
                                }
                            }
                        }
                    }
                }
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

pub fn check_text_coverage(font: &FontRecord, text: &str) -> Result<TextCoverageResult, String> {
    let path = Path::new(&font.file_path);
    if !path.is_file() {
        return Err("本地字体文件不存在，无法校验字符覆盖率".to_string());
    }
    let bytes = fs::read(path).map_err(|e| format!("读取字体失败: {}", e))?;
    let face = Face::parse(&bytes, 0).map_err(|e| format!("解析字体失败: {:?}", e))?;

    let mut seen = HashSet::new();
    let mut total_chars = 0usize;
    let mut supported_count = 0usize;
    let mut missing_chars = Vec::new();

    for ch in text.chars() {
        if ch.is_whitespace() || ch.is_control() {
            continue;
        }
        if !seen.insert(ch) {
            continue;
        }
        total_chars += 1;
        if face.glyph_index(ch).is_some() {
            supported_count += 1;
        } else {
            missing_chars.push(ch.to_string());
        }
    }

    Ok(TextCoverageResult {
        total_chars,
        supported_count,
        missing_chars,
    })
}

pub fn list_font_glyphs(
    font: &FontRecord,
    offset: usize,
    limit: usize,
    query: Option<&str>,
) -> Result<GlyphListResponse, String> {
    let path = Path::new(&font.file_path);
    if !path.is_file() {
        return Err("本地字体文件不存在，无法读取字形列表".to_string());
    }
    let bytes = fs::read(path).map_err(|e| format!("读取字体失败: {}", e))?;
    let face = Face::parse(&bytes, 0).map_err(|e| format!("解析字体失败: {:?}", e))?;

    let mut cps = BTreeSet::new();
    if let Some(cmap) = face.tables().cmap {
        for sub in cmap.subtables {
            sub.codepoints(|cp| {
                if let Some(ch) = char::from_u32(cp) {
                    if !ch.is_control() && face.glyph_index(ch).is_some() {
                        cps.insert(cp);
                    }
                }
            });
        }
    }

    let q_clean = query.unwrap_or("").trim().to_ascii_lowercase();
    let q_hex = q_clean.trim_start_matches("u+");

    let filtered: Vec<GlyphEntry> = cps
        .into_iter()
        .filter_map(|cp| {
            let ch = char::from_u32(cp)?;
            let gid = face.glyph_index(ch)?.0;
            let hex = format!("U+{:04X}", cp);
            if !q_clean.is_empty() {
                let ch_str = ch.to_string();
                let matches_char = ch_str.to_lowercase() == q_clean || ch_str.contains(&q_clean);
                let matches_hex = hex.to_ascii_lowercase().contains(q_hex);
                if !matches_char && !matches_hex {
                    return None;
                }
            }
            Some(GlyphEntry {
                codepoint: cp,
                hex,
                ch: ch.to_string(),
                glyph_id: gid,
            })
        })
        .collect();

    let total_codepoints = filtered.len();
    let safe_limit = limit.clamp(1, 512);
    let items: Vec<GlyphEntry> = filtered
        .into_iter()
        .skip(offset)
        .take(safe_limit)
        .collect();

    Ok(GlyphListResponse {
        total_codepoints,
        offset,
        limit: safe_limit,
        items,
    })
}

pub fn export_collection_zip_bytes(
    db: &Database,
    collection_id: &str,
) -> Result<(String, Vec<u8>, ExportPackReport), String> {
    let collections = db.list_collections()?;
    let col = collections
        .into_iter()
        .find(|c| c.id == collection_id)
        .ok_or_else(|| "未找到指定字体集".to_string())?;

    let all_fonts = db.get_all_fonts()?;
    let members: Vec<FontRecord> = all_fonts
        .into_iter()
        .filter(|f| f.collection_ids.iter().any(|id| id == collection_id))
        .collect();

    let mut zip_buf = Vec::new();
    let mut exported_count = 0usize;
    let mut skipped_cloud_count = 0usize;
    let mut used_names = HashSet::new();
    let mut manifest_items = Vec::new();

    {
        let mut zw = ZipWriter::new(Cursor::new(&mut zip_buf));
        let opts = SimpleFileOptions::default();
        for f in &members {
            let p = Path::new(&f.file_path);
            if !p.is_file() {
                skipped_cloud_count += 1;
                continue;
            }
            let Ok(bytes) = fs::read(p) else {
                skipped_cloud_count += 1;
                continue;
            };
            let mut archive_name = f.file_name.clone();
            if !used_names.insert(archive_name.to_ascii_lowercase()) {
                archive_name = format!("{}_{}", &f.file_sha256[..6.min(f.file_sha256.len())], f.file_name);
                used_names.insert(archive_name.to_ascii_lowercase());
            }
            zw.start_file(format!("fonts/{}", archive_name), opts)
                .map_err(|e| format!("写入 ZIP 失败: {}", e))?;
            zw.write_all(&bytes)
                .map_err(|e| format!("写入字体字节失败: {}", e))?;
            exported_count += 1;
            manifest_items.push(serde_json::json!({
                "fileName": archive_name,
                "displayName": f.display_name,
                "familyEn": f.family_en,
                "postscriptName": f.postscript_name,
                "licenseTier": f.license_tier,
                "sha256": f.file_sha256,
            }));
        }

        let manifest = serde_json::json!({
            "collection": col.name,
            "exportedAt": chrono::Utc::now().to_rfc3339(),
            "exportedCount": exported_count,
            "skippedCloudCount": skipped_cloud_count,
            "fonts": manifest_items,
        });
        let manifest_bytes = serde_json::to_vec_pretty(&manifest).map_err(|e| e.to_string())?;
        zw.start_file("shibafont-pack.json", opts)
            .map_err(|e| e.to_string())?;
        zw.write_all(&manifest_bytes).map_err(|e| e.to_string())?;
        zw.finish().map_err(|e| e.to_string())?;
    }

    let safe_col: String = col
        .name
        .chars()
        .map(|c| if c.is_alphanumeric() || ('\u{4E00}'..='\u{9FFF}').contains(&c) { c } else { '_' })
        .collect();
    let zip_name = format!(
        "{}-fonts.zip",
        if safe_col.is_empty() { "collection" } else { &safe_col }
    );
    let total_bytes = zip_buf.len() as u64;
    let report = ExportPackReport {
        collection_name: col.name,
        exported_count,
        skipped_cloud_count,
        zip_path: zip_name.clone(),
        total_bytes,
    };
    Ok((zip_name, zip_buf, report))
}

pub fn export_collection_zip_to_path(
    db: &Database,
    collection_id: &str,
    dest: &Path,
) -> Result<ExportPackReport, String> {
    let (_name, bytes, mut report) = export_collection_zip_bytes(db, collection_id)?;
    fs::write(dest, &bytes).map_err(|e| format!("保存导出包失败: {}", e))?;
    report.zip_path = dest.to_string_lossy().to_string();
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inspect_font_internals_handles_system_font_or_missing_gracefully() {
        let win_arial = PathBuf::from(r"C:\Windows\Fonts\arial.ttf");
        if win_arial.is_file() {
            let snapshot = HashMap::new();
            let rec = parse_font_file(&win_arial, "system", None, true, None, &snapshot)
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
                updated_at: 0,
                license_ref: None,
                system_font: None,
            };
            assert!(inspect_font_file_internals(&fake).is_err());
        }
    }

    #[test]
    fn detects_open_source_and_free_commercial_licenses() {
        assert_eq!(
            detect_license_tier(
                Some("思源黑体"),
                "Source Han Sans CN",
                "Source Han Sans CN",
                "SourceHanSansCN-Regular",
                Some("Copyright Adobe / SIL OFL 1.1"),
                None
            ),
            "open_source"
        );
        assert_eq!(
            detect_license_tier(
                Some("阿里巴巴普惠体 2.0"),
                "Alibaba PuHuiTi 2.0",
                "Alibaba PuHuiTi 2.0",
                "AlibabaPuHuiTi_2_55_Regular",
                None,
                None
            ),
            "free_commercial"
        );
        assert_eq!(
            detect_license_tier(
                Some("优设标题黑"),
                "YousheBiaotiHei",
                "YousheBiaotiHei",
                "YousheBiaotiHei",
                None,
                None
            ),
            "free_commercial"
        );
        assert_eq!(
            detect_license_tier(
                Some("微软雅黑"),
                "Microsoft YaHei",
                "Microsoft YaHei",
                "MicrosoftYaHei",
                Some("Microsoft Corporation"),
                None
            ),
            "restricted"
        );
        assert_eq!(
            detect_license_tier(
                Some("方正兰亭黑"),
                "FZLanTingHei",
                "FZLanTingHei-R-GBK",
                "FZLTHJW--GB1-0",
                None,
                None
            ),
            "restricted"
        );
        assert_eq!(
            detect_license_tier(
                Some("方正书宋"),
                "FZShuSong",
                "FZShuSong-Z01S",
                "FZSSJW--GB1-0",
                None,
                None
            ),
            "free_commercial"
        );
        assert_eq!(
            detect_license_tier(
                Some("方正黑体"),
                "FZHei",
                "FZHei-B01S",
                "FZHTJW--GB1-0",
                None,
                None
            ),
            "free_commercial"
        );
        assert_eq!(
            detect_license_tier(
                None,
                "Custom Foundry Pro",
                "Custom Foundry Pro",
                "CustomFoundryPro",
                Some("All Rights Reserved"),
                None
            ),
            "commercial_check"
        );
        assert_eq!(
            detect_license_tier(None, "Cascadia Code", "Cascadia Code", "CascadiaCode-Regular", None, None),
            "open_source"
        );
        assert_eq!(
            detect_license_tier(Some("楷体"), "KaiTi", "KaiTi", "KaiTi", None, None),
            "restricted"
        );
        assert_eq!(
            detect_license_tier(Some("仿宋"), "FangSong", "FangSong", "FangSong", None, None),
            "restricted"
        );
        assert_eq!(
            detect_license_tier(None, "SF Pro Display", "SF Pro Display", "SFProDisplay-Regular", None, None),
            "restricted"
        );
        #[cfg(target_os = "windows")]
        {
            assert_eq!(
                detect_license_tier(None, "Arial", "Arial", "ArialMT", None, None),
                "system"
            );
            assert_eq!(
                detect_license_tier(None, "Calibri", "Calibri", "Calibri", None, None),
                "system"
            );
            assert_eq!(
                detect_license_tier(Some("苹方-简"), "PingFang SC", "PingFang SC Regular", "PingFangSC-Regular", None, None),
                "restricted"
            );
        }
        #[cfg(target_os = "macos")]
        {
            assert_eq!(
                detect_license_tier(Some("苹方-简"), "PingFang SC", "PingFang SC Regular", "PingFangSC-Regular", None, None),
                "system"
            );
            assert_eq!(
                detect_license_tier(None, "Calibri", "Calibri", "Calibri", None, None),
                "restricted"
            );
        }
    }

    #[test]
    fn parses_real_windows_default_fonts_with_system_font_metadata() {
        let snapshot = HashMap::new();
        let win_arial = PathBuf::from(r"C:\Windows\Fonts\arial.ttf");
        if win_arial.is_file() {
            let rec = parse_font_file(&win_arial, "system", None, true, None, &snapshot).expect("arial");
            let sf = rec.system_font.as_ref().expect("arial system_font");
            assert_eq!(sf.platforms, vec!["windows", "macos"]);
            assert!(sf.commercial_on_current_os);
            assert!(!sf.cross_platform_mismatch);
            assert_eq!(rec.license_tier, "system");
        }
        let win_msyh = PathBuf::from(r"C:\Windows\Fonts\msyh.ttc");
        if win_msyh.is_file() {
            let rec = parse_font_file(&win_msyh, "system", None, true, None, &snapshot).expect("msyh");
            let sf = rec.system_font.as_ref().expect("msyh system_font");
            assert_eq!(sf.platforms, vec!["windows"]);
            assert!(!sf.commercial_on_current_os);
            assert_eq!(rec.license_tier, "restricted");
        }
    }

    #[test]
    fn coverage_glyphs_and_zip_export_work() {
        let win_arial = PathBuf::from(r"C:\Windows\Fonts\arial.ttf");
        if win_arial.is_file() {
            let db = Database::open_in_memory().expect("mem db");
            let col = db.create_collection("TestPack", None).expect("create col");
            let snapshot = HashMap::new();
            let rec = parse_font_file(&win_arial, "system", None, true, None, &snapshot).expect("arial");
            db.upsert_fonts_batch(&[rec.clone()]).expect("upsert");
            db.toggle_font_collection(&rec.id, &col.id, true)
                .expect("link col");

            let cov = check_text_coverage(&rec, "ABC 你").expect("coverage");
            assert_eq!(cov.total_chars, 4);
            assert!(cov.supported_count >= 3);

            let glyphs = list_font_glyphs(&rec, 0, 20, None).expect("glyphs");
            assert!(glyphs.total_codepoints > 100);
            assert_eq!(glyphs.items.len(), 20);

            let (name, zip_bytes, rep) =
                export_collection_zip_bytes(&db, &col.id).expect("export zip");
            assert!(name.ends_with(".zip"));
            assert_eq!(rep.exported_count, 1);
            assert!(zip_bytes.len() > 1000);
        }
    }

    #[test]
    fn detects_width_ratio_scripts_and_renames_on_folder_import() {
        let win_arial = PathBuf::from(r"C:\Windows\Fonts\arial.ttf");
        if !win_arial.is_file() {
            return;
        }
        let snapshot = HashMap::new();
        let rec = parse_font_file(&win_arial, "system", None, true, None, &snapshot)
            .expect("parse arial");
        assert!(rec.width_ratio > 0.4 && rec.width_ratio < 1.5);
        assert_eq!(rec.detected_scripts, vec!["en".to_string()]);

        // Verify condensed vs regular width ratio when Arial Narrow is present
        let win_arial_narrow = PathBuf::from(r"C:\Windows\Fonts\ARIALN.TTF");
        if win_arial_narrow.is_file() {
            let narrow = parse_font_file(&win_arial_narrow, "system", None, true, None, &snapshot)
                .expect("parse arial narrow");
            assert!(narrow.width_ratio < rec.width_ratio);
        }

        // Verify CJK scripts on Windows CJK fonts when present
        let win_msyh = PathBuf::from(r"C:\Windows\Fonts\msyh.ttc");
        if win_msyh.is_file() {
            let msyh = parse_font_file(&win_msyh, "system", None, true, None, &snapshot)
                .expect("parse msyh");
            assert!(msyh.detected_scripts.contains(&"zh_hans".to_string()));
            assert!(!msyh.detected_scripts.contains(&"en".to_string()));
        }
        let win_malgun = PathBuf::from(r"C:\Windows\Fonts\malgun.ttf");
        if win_malgun.is_file() {
            let malgun = parse_font_file(&win_malgun, "system", None, true, None, &snapshot)
                .expect("parse malgun");
            assert!(malgun.detected_scripts.contains(&"ko".to_string()));
            assert!(!malgun.detected_scripts.contains(&"en".to_string()));
        }

        // Verify import_fonts_to_folder copies & renames to internal Full Name and skips duplicates
        let db = Database::open_in_memory().expect("mem db");
        let watcher = FolderWatcherManager::start(|| {});
        let tmp_root = std::env::temp_dir().join(format!(
            "shibafont_import_folder_{}",
            uuid::Uuid::new_v4().simple()
        ));
        let src_dir = tmp_root.join("src");
        let dst_dir = tmp_root.join("watched");
        let sub_dir = dst_dir.join("子分类");
        fs::create_dir_all(&src_dir).unwrap();
        fs::create_dir_all(&sub_dir).unwrap();

        let random_src = src_dir.join("998877_ugly_name.ttf");
        fs::copy(&win_arial, &random_src).unwrap();

        let folder = db
            .add_folder(&dst_dir.to_string_lossy(), Some("导入目标"))
            .unwrap();
        let rep = import_fonts_to_folder(
            &db,
            &watcher,
            &folder.id,
            Some(&sub_dir.to_string_lossy()),
            &[random_src.to_string_lossy().to_string()],
        )
        .expect("import to subfolder");
        assert_eq!(rep.copied_count, 1);
        assert_eq!(rep.skipped_duplicate_count, 0);
        assert_eq!(rep.renamed_files.len(), 1);
        assert!(
            rep.renamed_files[0].to_ascii_lowercase().contains("arial"),
            "expected internal Full Name, got {:?}",
            rep.renamed_files
        );
        assert!(sub_dir.join(&rep.renamed_files[0]).is_file());

        // Dropping the exact same file again skips duplicate copy
        let rep2 = import_fonts_to_folder(
            &db,
            &watcher,
            &folder.id,
            Some(&sub_dir.to_string_lossy()),
            &[random_src.to_string_lossy().to_string()],
        )
        .expect("duplicate drop");
        assert_eq!(rep2.copied_count, 0);
        assert_eq!(rep2.skipped_duplicate_count, 1);

        let _ = fs::remove_dir_all(&tmp_root);
    }

    #[test]
    fn decodes_legacy_mac_and_windows_cjk_name_bytes_without_mojibake() {
        // GBK bytes for "字魂68号-浪漫雅圆"
        let (gbk_bytes, _, _) = encoding_rs::GB18030.encode("字魂68号-浪漫雅圆");
        let dec_mac_sc = decode_sfnt_name_bytes(PlatformId::Macintosh, 25, 33, &gbk_bytes)
            .expect("decode Mac Simplified Chinese GBK");
        assert_eq!(dec_mac_sc, "字魂68号-浪漫雅圆");
        assert!(!dec_mac_sc.contains('\u{FFFD}'));

        // Buggy Chinese fonts that tag GBK bytes as MacRoman (encoding 0, lang 0)
        let dec_mac_roman_gbk = decode_sfnt_name_bytes(PlatformId::Macintosh, 0, 0, &gbk_bytes)
            .expect("decode MacRoman-tagged GBK");
        assert_eq!(dec_mac_roman_gbk, "字魂68号-浪漫雅圆");

        // Windows PRC (encoding 3)
        let dec_win_prc = decode_sfnt_name_bytes(PlatformId::Windows, 3, 0x0804, &gbk_bytes)
            .expect("decode Windows PRC GBK");
        assert_eq!(dec_win_prc, "字魂68号-浪漫雅圆");

        // Big5 Traditional Chinese (Mac encoding 2)
        let (big5_bytes, _, _) = encoding_rs::BIG5.encode("繁體測試字體");
        let dec_mac_tc = decode_sfnt_name_bytes(PlatformId::Macintosh, 2, 19, &big5_bytes)
            .expect("decode Mac Big5");
        assert_eq!(dec_mac_tc, "繁體測試字體");
    }
}
