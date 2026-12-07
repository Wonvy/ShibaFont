//! Built-in Windows and macOS default system font catalog
//! (`resources/system-default-fonts.json`).
//!
//! Identifies whether a font is a default preinstalled font on Windows and/or macOS,
//! determines its commercial usability on the current host OS (including cross-platform
//! license mismatch detection), and enriches `FontRecord.system_font` on read.

use crate::db::normalize_family_match_key;
use crate::models::FontRecord;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

const DATA: &str = include_str!("../resources/system-default-fonts.json");

/// Pure weight / slant / variable trailing tokens that can safely be stripped when
/// an exact family key does not match (never strips foundry tags like BT / PT / Pro / MT).
const WEIGHT_STYLE_SUFFIXES: &[&str] = &[
    "regular",
    "normal",
    "roman",
    "book",
    "plain",
    "thin",
    "hairline",
    "ultralight",
    "extralight",
    "light",
    "semilight",
    "medium",
    "semibold",
    "demibold",
    "bold",
    "extrabold",
    "ultrabold",
    "heavy",
    "black",
    "italic",
    "oblique",
    "slanted",
    "variable",
    "常规",
    "粗体",
    "细体",
    "中等",
    "极细",
    "纤细",
    "中黑",
    "中粗",
    "特粗",
];

/// Current host OS identifier used for cross-platform OS-license evaluation.
pub fn current_os() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        "windows"
    }
    #[cfg(target_os = "macos")]
    {
        "macos"
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        "linux"
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemFontEntry {
    pub id: String,
    pub platforms: Vec<String>,
    /// "open_source" | "os_licensed" | "restricted"
    pub commercial: String,
    #[serde(default)]
    pub also_on_windows_office: bool,
    #[serde(default)]
    pub vendor: String,
    #[serde(default)]
    pub names: Vec<String>,
    #[serde(default)]
    pub ps_prefixes: Vec<String>,
    #[serde(default)]
    pub files: Vec<String>,
    #[serde(default)]
    pub note_zh: String,
    #[serde(default)]
    pub note_en: String,
}

impl SystemFontEntry {
    pub fn has_platform(&self, os: &str) -> bool {
        self.platforms.iter().any(|p| p == os)
    }

    /// True if an OS-licensed font is legitimately licensed on `os` (including
    /// macOS Supplemental fonts that Microsoft also ships via Office on Windows).
    pub fn supports_licensed_os(&self, os: &str) -> bool {
        self.has_platform(os) || (os == "windows" && self.also_on_windows_office)
    }

    /// True when this font is `os_licensed` on another OS only, NOT on `os`
    /// (e.g., macOS-only PingFang installed on Windows, or Windows-only Calibri on macOS).
    pub fn is_cross_platform_mismatch(&self, os: &str) -> bool {
        self.commercial == "os_licensed" && !self.supports_licensed_os(os)
    }

    /// True when this font is commercially usable on `os` under its built-in OS policy.
    pub fn commercial_on_os(&self, os: &str) -> bool {
        match self.commercial.as_str() {
            "open_source" => true,
            "os_licensed" => self.supports_licensed_os(os),
            _ => false,
        }
    }

    /// Effective ShibaFont `license_tier` for `os`:
    /// - `"open_source"` -> `"open_source"` (commercial on all OSes)
    /// - `"os_licensed"` -> `"system"` on matching OS, `"restricted"` on non-matching OS
    /// - `"restricted"` -> `"restricted"`
    pub fn effective_license_tier(&self, os: &str) -> &'static str {
        match self.commercial.as_str() {
            "open_source" => "open_source",
            "os_licensed" => {
                if self.supports_licensed_os(os) {
                    "system"
                } else {
                    "restricted"
                }
            }
            _ => "restricted",
        }
    }

    fn platform_label_zh(&self) -> &'static str {
        let win = self.has_platform("windows");
        let mac = self.has_platform("macos");
        match (win, mac) {
            (true, true) => "Windows 与 macOS 共有",
            (true, false) => "Windows",
            (false, true) => "macOS",
            (false, false) => "系统",
        }
    }

    fn platform_label_en(&self) -> &'static str {
        let win = self.has_platform("windows");
        let mac = self.has_platform("macos");
        match (win, mac) {
            (true, true) => "Windows & macOS",
            (true, false) => "Windows",
            (false, true) => "macOS",
            (false, false) => "OS",
        }
    }

    fn os_display(os: &str) -> &'static str {
        match os {
            "windows" => "Windows",
            "macos" => "macOS",
            _ => "Linux",
        }
    }

    fn base_note_zh(&self) -> String {
        if !self.note_zh.trim().is_empty() {
            return self.note_zh.trim().to_string();
        }
        let plat = self.platform_label_zh();
        match self.commercial.as_str() {
            "open_source" => format!(
                "{plat} 默认内置开源字体，跨平台可免费商用、嵌入与分发。"
            ),
            "os_licensed" => {
                if self.also_on_windows_office && !self.has_platform("windows") {
                    "macOS 默认自带字体（Windows 端通常随 Microsoft Office 附带）。在对应正版系统或 Office 环境下制作设计成品（印刷/图片/视频/PPT/PDF）可商用；不可提取分发字体文件或作为网页/App 字体嵌入。".to_string()
                } else {
                    format!(
                        "{plat} 默认系统字体。在对应正版系统上制作设计成品（印刷/图片/视频/PPT/PDF）可随系统授权商用；不可提取分发字体文件、跨系统安装或作为网页/App 字体嵌入。"
                    )
                }
            }
            _ => format!(
                "{plat} 默认自带字体，但商用受版权方或协议限制，商业发布前需向版权方核查或另行购买授权。"
            ),
        }
    }

    fn base_note_en(&self) -> String {
        if !self.note_en.trim().is_empty() {
            return self.note_en.trim().to_string();
        }
        let plat = self.platform_label_en();
        match self.commercial.as_str() {
            "open_source" => format!(
                "{plat} built-in open-source font. Free for commercial use, embedding, and redistribution on all platforms."
            ),
            "os_licensed" => {
                if self.also_on_windows_office && !self.has_platform("windows") {
                    "macOS default font (also bundled with Microsoft Office on Windows). Commercial finished output (print, graphics, video, slides, PDF) is permitted on a licensed system; do not redistribute or embed font files in web/apps.".to_string()
                } else {
                    format!(
                        "{plat} default system font. Commercial finished output (print, graphics, video, slides, PDF) is permitted under the OS license on {plat}; do not copy to another OS, redistribute font files, or embed in web/apps."
                    )
                }
            }
            _ => format!(
                "{plat} built-in font with commercial restrictions. Verify or purchase a commercial license from the rights holder before commercial publishing."
            ),
        }
    }

    pub fn resolved_note_zh(&self, os: &str) -> String {
        let base = self.base_note_zh();
        if self.is_cross_platform_mismatch(os) {
            format!(
                "跨平台风险：此字体为 {} 默认字体，当前系统为 {}，跨平台无系统授权不可免费商用。{}",
                self.platform_label_zh(),
                Self::os_display(os),
                base
            )
        } else {
            base
        }
    }

    pub fn resolved_note_en(&self, os: &str) -> String {
        let base = self.base_note_en();
        if self.is_cross_platform_mismatch(os) {
            format!(
                "Cross-platform warning: this is a {} default font and is not covered by the {} OS license for commercial use here. {}",
                self.platform_label_en(),
                Self::os_display(os),
                base
            )
        } else {
            base
        }
    }
}

/// Compact OS default font info carried by `FontRecord` (computed on read, never stored in SQLite).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemFontInfo {
    pub id: String,
    /// Subset of ["windows", "macos"].
    pub platforms: Vec<String>,
    /// "open_source" | "os_licensed" | "restricted"
    pub commercial_policy: String,
    /// True if commercially usable on the current host OS under its built-in OS policy.
    pub commercial_on_current_os: bool,
    /// True when OS-licensed on another OS only, not the current host OS.
    pub cross_platform_mismatch: bool,
    /// Host OS: "windows" | "macos" | "linux".
    pub current_os: String,
    pub vendor: String,
    pub note_zh: String,
    pub note_en: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SystemFontFile {
    #[allow(dead_code)]
    #[serde(default)]
    version: u32,
    fonts: Vec<SystemFontEntry>,
}

struct SystemFontIndex {
    entries: Vec<SystemFontEntry>,
    by_name: HashMap<String, usize>,
    by_file: HashMap<String, usize>,
    ps_prefixes: Vec<(String, usize)>,
}

fn index() -> &'static SystemFontIndex {
    static INDEX: OnceLock<SystemFontIndex> = OnceLock::new();
    INDEX.get_or_init(|| {
        let file: SystemFontFile = serde_json::from_str(DATA).unwrap_or_else(|e| {
            eprintln!("system default fonts data is unreadable: {e}");
            SystemFontFile {
                version: 1,
                fonts: Vec::new(),
            }
        });
        let mut by_name: HashMap<String, usize> = HashMap::new();
        let mut ambiguous_names: HashSet<String> = HashSet::new();
        let mut by_file: HashMap<String, usize> = HashMap::new();
        let mut ps_prefixes: Vec<(String, usize)> = Vec::new();

        for (idx, entry) in file.fonts.iter().enumerate() {
            for raw in &entry.names {
                let key = normalize_family_match_key(raw);
                if key.is_empty() {
                    continue;
                }
                match by_name.get(&key) {
                    Some(&other) if other != idx => {
                        ambiguous_names.insert(key);
                    }
                    Some(_) => {}
                    None => {
                        by_name.insert(key, idx);
                    }
                }
            }
            for f in &entry.files {
                let lf = f.trim().to_ascii_lowercase();
                if !lf.is_empty() {
                    by_file.entry(lf).or_insert(idx);
                }
            }
            for pref in &entry.ps_prefixes {
                let lp = pref.trim().to_ascii_lowercase();
                if !lp.is_empty() {
                    ps_prefixes.push((lp, idx));
                }
            }
        }
        for key in ambiguous_names {
            by_name.remove(&key);
        }
        // Longer PostScript prefixes match first (e.g. "SegoeUIVariable" before "SegoeUI-").
        ps_prefixes.sort_by(|a, b| b.0.len().cmp(&a.0.len()));

        SystemFontIndex {
            entries: file.fonts,
            by_name,
            by_file,
            ps_prefixes,
        }
    })
}

fn stripped_weight_variants(raw: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut tokens: Vec<&str> = raw
        .split(|c: char| c.is_whitespace() || c == '-' || c == '_')
        .filter(|t| !t.is_empty())
        .collect();
    while tokens.len() > 1 {
        let last = tokens[tokens.len() - 1].to_lowercase();
        let is_suffix = WEIGHT_STYLE_SUFFIXES.contains(&last.as_str())
            || (last.len() >= 2
                && last.starts_with('w')
                && last[1..].chars().all(|c| c.is_ascii_digit()));
        if !is_suffix {
            break;
        }
        tokens.pop();
        let key = normalize_family_match_key(&tokens.join(""));
        if !key.is_empty() {
            out.push(key);
        }
    }
    out
}

fn lookup_candidates(
    names: &[&str],
    postscript_name: &str,
    file_name: Option<&str>,
) -> Option<&'static SystemFontEntry> {
    let idx = index();
    if idx.entries.is_empty() {
        return None;
    }

    // 1. Exact normalized family/display name match (family_en first to disambiguate
    //    shared CJK labels like DFKai-SB vs BiauKai).
    for raw in names {
        let key = normalize_family_match_key(raw);
        if !key.is_empty() {
            if let Some(&i) = idx.by_name.get(&key) {
                return idx.entries.get(i);
            }
        }
    }

    // 2. Strip trailing weight/slant suffixes one token at a time (e.g. "Helvetica Neue Bold").
    for raw in names {
        for key in stripped_weight_variants(raw) {
            if let Some(&i) = idx.by_name.get(&key) {
                return idx.entries.get(i);
            }
        }
    }

    // 3. Unambiguous PostScript prefix match.
    let ps_lower = postscript_name.trim().to_ascii_lowercase();
    if !ps_lower.is_empty() {
        for (pref, i) in &idx.ps_prefixes {
            if ps_lower.starts_with(pref.as_str()) {
                return idx.entries.get(*i);
            }
        }
    }

    // 4. Canonical OS font file name fallback (e.g. "msyh.ttc", "simsun.ttc", "pingfang.ttc").
    if let Some(fname) = file_name {
        let lf = fname.trim().to_ascii_lowercase();
        if !lf.is_empty() {
            if let Some(&i) = idx.by_file.get(&lf) {
                return idx.entries.get(i);
            }
        }
    }

    None
}

/// Look up a `FontRecord` in the built-in Windows/macOS default font catalog.
pub fn lookup(font: &FontRecord) -> Option<&'static SystemFontEntry> {
    let mut names: Vec<&str> = Vec::new();
    for raw in [
        font.family_en.as_str(),
        font.family_zh.as_deref().unwrap_or(""),
        font.display_name.as_str(),
        font.full_name.as_str(),
    ]
    .into_iter()
    .chain(font.name_aliases.iter().map(String::as_str))
    {
        let trimmed = raw.trim();
        if !trimmed.is_empty() && !names.contains(&trimmed) {
            names.push(trimmed);
        }
    }
    lookup_candidates(
        &names,
        &font.postscript_name,
        if font.file_name.trim().is_empty() {
            None
        } else {
            Some(font.file_name.as_str())
        },
    )
}

/// Look up by raw metadata fields (used during initial scanning and fallback detection).
pub fn lookup_by_meta(
    family_zh: Option<&str>,
    family_en: &str,
    full_name: &str,
    postscript_name: &str,
    file_name: Option<&str>,
) -> Option<&'static SystemFontEntry> {
    let mut names: Vec<&str> = Vec::new();
    for raw in [family_en, family_zh.unwrap_or(""), full_name] {
        let trimmed = raw.trim();
        if !trimmed.is_empty() && !names.contains(&trimmed) {
            names.push(trimmed);
        }
    }
    lookup_candidates(&names, postscript_name, file_name)
}

pub fn summary_for_os(font: &FontRecord, os: &str) -> Option<SystemFontInfo> {
    let e = lookup(font)?;
    Some(SystemFontInfo {
        id: e.id.clone(),
        platforms: e.platforms.clone(),
        commercial_policy: e.commercial.clone(),
        commercial_on_current_os: e.commercial_on_os(os),
        cross_platform_mismatch: e.is_cross_platform_mismatch(os),
        current_os: os.to_string(),
        vendor: e.vendor.clone(),
        note_zh: e.resolved_note_zh(os),
        note_en: e.resolved_note_en(os),
    })
}

pub fn summary_for(font: &FontRecord) -> Option<SystemFontInfo> {
    summary_for_os(font, current_os())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_font(
        zh: Option<&str>,
        en: &str,
        ps: &str,
        file_name: &str,
    ) -> FontRecord {
        let display = zh.unwrap_or(en);
        serde_json::from_value(serde_json::json!({
            "id": "t",
            "filePath": "",
            "fileName": file_name,
            "fileExt": "ttf",
            "fileSize": 0,
            "fileSha256": "",
            "sourceType": "system",
            "folderId": null,
            "displayName": display,
            "familyZh": zh,
            "familyEn": en,
            "subfamily": "Regular",
            "postscriptName": ps,
            "fullName": display,
            "weightClass": 400,
            "isItalic": false,
            "version": null,
            "copyright": null,
            "pinyinFull": "",
            "pinyinInitials": "",
            "isInstalled": true,
            "isActivated": true,
            "isFavorite": false,
            "tags": [],
            "collectionIds": [],
            "cloudSynced": false,
            "cloudKey": null,
            "updatedAt": 0
        }))
        .unwrap()
    }

    #[test]
    fn catalog_loads_cleanly_without_empty_entries() {
        let idx = index();
        assert!(idx.entries.len() > 100);
        for e in &idx.entries {
            assert!(!e.id.is_empty());
            assert!(!e.platforms.is_empty());
            assert!(matches!(
                e.commercial.as_str(),
                "open_source" | "os_licensed" | "restricted"
            ));
            assert!(!e.names.is_empty());
        }
    }

    #[test]
    fn shared_win_mac_fonts_are_commercial_on_both_platforms() {
        let arial = make_font(None, "Arial", "ArialMT", "arial.ttf");
        let win = summary_for_os(&arial, "windows").expect("arial win");
        assert_eq!(win.platforms, vec!["windows", "macos"]);
        assert!(win.commercial_on_current_os);
        assert!(!win.cross_platform_mismatch);
        assert_eq!(
            lookup(&arial).unwrap().effective_license_tier("windows"),
            "system"
        );

        let mac = summary_for_os(&arial, "macos").expect("arial mac");
        assert!(mac.commercial_on_current_os);
        assert!(!mac.cross_platform_mismatch);
        assert_eq!(
            lookup(&arial).unwrap().effective_license_tier("macos"),
            "system"
        );
    }

    #[test]
    fn pingfang_is_system_on_macos_but_cross_platform_restricted_on_windows() {
        let pf = make_font(Some("苹方-简"), "PingFang SC", "PingFangSC-Regular", "PingFang.ttc");
        let on_mac = summary_for_os(&pf, "macos").expect("pingfang mac");
        assert_eq!(on_mac.platforms, vec!["macos"]);
        assert!(on_mac.commercial_on_current_os);
        assert!(!on_mac.cross_platform_mismatch);
        assert_eq!(lookup(&pf).unwrap().effective_license_tier("macos"), "system");

        let on_win = summary_for_os(&pf, "windows").expect("pingfang win");
        assert!(!on_win.commercial_on_current_os);
        assert!(on_win.cross_platform_mismatch);
        assert!(on_win.note_zh.contains("跨平台"));
        assert_eq!(lookup(&pf).unwrap().effective_license_tier("windows"), "restricted");
    }

    #[test]
    fn calibri_is_system_on_windows_but_cross_platform_restricted_on_macos() {
        let cal = make_font(None, "Calibri", "Calibri", "calibri.ttf");
        assert_eq!(lookup(&cal).unwrap().effective_license_tier("windows"), "system");
        assert_eq!(lookup(&cal).unwrap().effective_license_tier("macos"), "restricted");
        let on_mac = summary_for_os(&cal, "macos").unwrap();
        assert!(on_mac.cross_platform_mismatch);
    }

    #[test]
    fn windows_cjk_and_apple_sf_and_huawen_are_always_restricted() {
        for (zh, en, ps, file) in [
            (Some("微软雅黑"), "Microsoft YaHei", "MicrosoftYaHei", "msyh.ttc"),
            (Some("宋体"), "SimSun", "SimSun", "simsun.ttc"),
            (Some("楷体"), "KaiTi", "KaiTi", "simkai.ttf"),
            (Some("仿宋"), "FangSong", "FangSong", "simfang.ttf"),
            (Some("等线"), "DengXian", "DengXian", "Deng.ttf"),
            (None, "SF Pro Display", "SFProDisplay-Regular", "SF-Pro.ttf"),
            (None, "New York", "NewYork-Regular", "NewYork.ttf"),
            (Some("宋体-简"), "Songti SC", "STSongti-SC-Regular", "Songti.ttc"),
            (Some("兰亭黑-简"), "Lantinghei SC", "FZLTXHK--GBK1-0", "Lantinghei.ttc"),
        ] {
            let f = make_font(zh, en, ps, file);
            let e = lookup(&f).unwrap_or_else(|| panic!("expected match for {en}"));
            assert_eq!(e.effective_license_tier("windows"), "restricted", "{en} on win");
            assert_eq!(e.effective_license_tier("macos"), "restricted", "{en} on mac");
        }
    }

    #[test]
    fn open_source_os_fonts_are_commercial_everywhere() {
        let cascadia = make_font(None, "Cascadia Code", "CascadiaCode-Regular", "CascadiaCode.ttf");
        for os in ["windows", "macos", "linux"] {
            let s = summary_for_os(&cascadia, os).expect("cascadia");
            assert!(s.commercial_on_current_os);
            assert!(!s.cross_platform_mismatch);
            assert_eq!(lookup(&cascadia).unwrap().effective_license_tier(os), "open_source");
        }

        let ptsans = make_font(None, "PT Sans", "PTSans-Regular", "PTSans.ttc");
        for os in ["windows", "macos", "linux"] {
            assert_eq!(lookup(&ptsans).unwrap().effective_license_tier(os), "open_source");
        }
    }

    #[test]
    fn third_party_lookalike_fonts_do_not_false_positive() {
        for (zh, en, ps, file) in [
            (Some("思源黑体"), "Source Han Sans CN", "SourceHanSansCN-Regular", "SourceHanSansCN.otf"),
            (None, "Noto Sans SC", "NotoSansSC-Regular", "NotoSansSC.ttf"),
            (None, "Futura Bk BT", "FuturaBT-Book", "Futura Bk BT Book.ttf"),
            (None, "Futura PT", "FuturaPT-Medium", "FuturaPT.otf"),
            (None, "Bodoni Bd BT", "BodoniBT-Bold", "Bodoni Bd BT Bold.ttf"),
            (None, "Helvetica Neue LT Pro", "HelveticaNeueLTPro-Roman", "HelveticaNeueLTPro.otf"),
            (None, "ConsolasCn", "ConsolasCn", "consolasCn.otf"),
            (Some("方正兰亭黑"), "FZLanTingHei-R-GBK", "FZLTHJW--GB1-0", "FZLTH.ttf"),
        ] {
            let f = make_font(zh, en, ps, file);
            assert!(
                lookup(&f).is_none(),
                "expected NO system default match for third-party font {en}, got {:?}",
                lookup(&f).map(|e| &e.id)
            );
        }
    }

    #[test]
    fn dfkai_sb_and_biaukai_disambiguate_by_english_family() {
        let win_kai = make_font(Some("標楷體"), "DFKai-SB", "DFKaiShu-SB-Estd-BF", "kaiu.ttf");
        let mac_kai = make_font(Some("標楷體"), "BiauKai", "BiauKai", "BiauKai.ttf");
        assert_eq!(lookup(&win_kai).unwrap().id, "dfkai-sb");
        assert_eq!(lookup(&win_kai).unwrap().platforms, vec!["windows"]);
        assert_eq!(lookup(&mac_kai).unwrap().id, "biaukai");
        assert_eq!(lookup(&mac_kai).unwrap().platforms, vec!["macos"]);
    }

    #[test]
    fn windows_office_arial_narrow_does_not_flag_cross_platform_mismatch() {
        let an = make_font(None, "Arial Narrow", "ArialNarrow", "ARIALN.TTF");
        let win = summary_for_os(&an, "windows").expect("arial narrow");
        assert_eq!(win.platforms, vec!["macos"]);
        assert!(win.commercial_on_current_os);
        assert!(!win.cross_platform_mismatch);
        assert_eq!(lookup(&an).unwrap().effective_license_tier("windows"), "system");
    }
}
