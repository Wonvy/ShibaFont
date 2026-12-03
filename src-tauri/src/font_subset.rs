use allsorts::binary::read::ReadScope;
use allsorts::font::{Font, MatchingPresentation};
use allsorts::font_data::FontData;
use allsorts::subset::{subset, CmapTarget, SubsetProfile};
use std::collections::HashSet;

pub const MIN_SIZE_FOR_PREVIEW_SUBSET: usize = 80 * 1024;

/// Characters required for default list/grid/paged/waterfall/loupe previews without
/// downloading the full font binary: printable ASCII, CJK punctuation, built-in
/// specimen presets, and default inspector loupe glyphs.
pub const BASE_PREVIEW_CHARS: &str = concat!(
    " !\"#$%&'()*+,-./0123456789:;<=>?@",
    "ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`",
    "abcdefghijklmnopqrstuvwxyz{|}~",
    "，。、·！？：；（）「」《》【】—…“”‘’",
    "山川湖海，排版之美 · Design Typography 0123456789",
    "万物生长 · SHIBAFONT STUDIO 2026",
    "CRAFTED TYPE · SHIBAFONT STUDIO 2026",
    "字形之美 ShibaFont 0123",
    "Typography Specimen ShibaFont 0123",
    "永龙字AgR8&"
);

pub fn build_preview_extra_text(
    display_name: &str,
    family_zh: Option<&str>,
    family_en: &str,
    subfamily: &str,
) -> String {
    let mut out = String::new();
    out.push_str(display_name);
    if let Some(zh) = family_zh {
        out.push_str(zh);
    }
    out.push_str(family_en);
    out.push_str(subfamily);
    out
}

pub fn preview_subset_ext_and_mime(bytes: &[u8]) -> (&'static str, &'static str) {
    if bytes.starts_with(b"OTTO") {
        ("otf", "font/otf")
    } else {
        ("ttf", "font/ttf")
    }
}

pub fn build_preview_subset(font_bytes: &[u8], extra_text: &str) -> Result<Vec<u8>, String> {
    let scope = ReadScope::new(font_bytes);
    let font_data = scope
        .read::<FontData<'_>>()
        .map_err(|e| format!("解析字体容器失败: {:?}", e))?;
    let provider = font_data
        .table_provider(0)
        .map_err(|e| format!("读取字体表失败: {:?}", e))?;
    let mut font = Font::new(provider).map_err(|e| format!("初始化字体失败: {:?}", e))?;

    let mut seen_chars = HashSet::new();
    let mut glyph_set = HashSet::new();
    glyph_set.insert(0u16); // `.notdef` must always be present at index 0

    for ch in BASE_PREVIEW_CHARS.chars().chain(extra_text.chars()) {
        if ch.is_control() || !seen_chars.insert(ch) {
            continue;
        }
        let (gid, _) = font.lookup_glyph_index(ch, MatchingPresentation::NotRequired, None);
        if gid != 0 {
            glyph_set.insert(gid);
        }
    }

    // Fallback for pure icon/symbol fonts whose cmap has no Latin/CJK characters
    if glyph_set.len() <= 1 {
        if let Ok(face) = ttf_parser::Face::parse(font_bytes, 0) {
            if let Some(cmap) = face.tables().cmap {
                for subtable in cmap.subtables {
                    if !subtable.is_unicode() {
                        continue;
                    }
                    subtable.codepoints(|cp| {
                        if glyph_set.len() >= 96 {
                            return;
                        }
                        if let Some(gid) = subtable.glyph_index(cp) {
                            if gid.0 != 0 {
                                glyph_set.insert(gid.0);
                            }
                        }
                    });
                    if glyph_set.len() >= 96 {
                        break;
                    }
                }
            }
        }
    }

    let mut glyph_ids: Vec<u16> = glyph_set.into_iter().collect();
    glyph_ids.sort_unstable();
    glyph_ids.dedup();
    if glyph_ids.first().copied() != Some(0) {
        glyph_ids.insert(0, 0);
    }

    let subset_bytes = subset(
        &font.font_table_provider,
        &glyph_ids,
        &SubsetProfile::Minimal,
        CmapTarget::Unicode,
    )
    .map_err(|e| format!("生成预览子集失败: {:?}", e))?;

    if subset_bytes.is_empty() {
        return Err("生成的预览子集为空".to_string());
    }
    Ok(subset_bytes)
}

pub fn maybe_build_preview_subset(
    font_bytes: &[u8],
    extra_text: &str,
) -> Option<(Vec<u8>, &'static str, &'static str)> {
    if font_bytes.len() <= MIN_SIZE_FOR_PREVIEW_SUBSET {
        return None;
    }
    let subset_bytes = build_preview_subset(font_bytes, extra_text).ok()?;
    if subset_bytes.len() >= (font_bytes.len() * 80) / 100 {
        return None;
    }
    let (ext, mime) = preview_subset_ext_and_mime(&subset_bytes);
    Some((subset_bytes, ext, mime))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn find_sample_system_font() -> Option<Vec<u8>> {
        let candidates = [
            "C:\\Windows\\Fonts\\msyh.ttc",
            "C:\\Windows\\Fonts\\simhei.ttf",
            "C:\\Windows\\Fonts\\arial.ttf",
            "C:\\Windows\\Fonts\\segoeui.ttf",
            "/System/Library/Fonts/Helvetica.ttc",
            "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        ];
        for path in candidates {
            if let Ok(bytes) = std::fs::read(path) {
                if bytes.len() > MIN_SIZE_FOR_PREVIEW_SUBSET {
                    return Some(bytes);
                }
            }
        }
        None
    }

    #[test]
    fn builds_valid_compact_preview_subset_when_system_font_exists() {
        let Some(full_bytes) = find_sample_system_font() else {
            return;
        };
        let subset_bytes =
            build_preview_subset(&full_bytes, "测试字体名称 TestFont").expect("subset should build");

        assert!(!subset_bytes.is_empty());
        assert!(
            subset_bytes.len() < full_bytes.len(),
            "expected subset ({}) < full ({})",
            subset_bytes.len(),
            full_bytes.len()
        );

        let parsed = ttf_parser::Face::parse(&subset_bytes, 0).expect("subset must parse as SFNT");
        assert!(parsed.glyph_index('A').is_some());
        assert!(parsed.glyph_index('0').is_some());
    }
}
