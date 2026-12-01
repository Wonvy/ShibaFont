use crate::models::DocumentFontsResult;
use std::collections::HashSet;
use std::io::{Cursor, Read};
use std::path::Path;
use zip::ZipArchive;

fn push_unique_font(seen: &mut HashSet<String>, out: &mut Vec<String>, raw: &str) {
    let cleaned = raw
        .trim()
        .trim_matches(|c| c == '"' || c == '\'' || c == '(' || c == ')')
        .trim();
    if cleaned.is_empty() || cleaned.len() > 140 {
        return;
    }
    let lower = cleaned.to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        "serif"
            | "sans-serif"
            | "monospace"
            | "cursive"
            | "fantasy"
            | "system-ui"
            | "ui-sans-serif"
            | "ui-serif"
            | "inherit"
            | "initial"
            | "unset"
            | "auto"
            | "none"
    ) || lower.starts_with("+mj-")
        || lower.starts_with("+mn-")
    {
        return;
    }
    if seen.insert(lower) {
        out.push(cleaned.to_string());
    }
}

fn extract_attr_values(xml: &str, attr_names: &[&str], seen: &mut HashSet<String>, out: &mut Vec<String>) {
    for attr in attr_names {
        let needle_dq = format!("{}=\"", attr);
        let needle_sq = format!("{}='", attr);
        for (needle, quote) in [(needle_dq.as_str(), '"'), (needle_sq.as_str(), '\'')] {
            let mut rest = xml;
            while let Some(pos) = rest.find(needle) {
                let after = &rest[pos + needle.len()..];
                if let Some(end) = after.find(quote) {
                    let val = &after[..end];
                    if *attr == "font-family" {
                        for part in val.split(',') {
                            push_unique_font(seen, out, part);
                        }
                    } else {
                        push_unique_font(seen, out, val);
                    }
                    rest = &after[end + 1..];
                } else {
                    break;
                }
            }
        }
    }
}

fn extract_pptx_fonts(bytes: &[u8]) -> Result<Vec<String>, String> {
    let reader = Cursor::new(bytes);
    let mut archive = ZipArchive::new(reader).map_err(|e| format!("无法解析 PPTX 压缩包: {}", e))?;
    let mut seen = HashSet::new();
    let mut out = Vec::new();

    for i in 0..archive.len() {
        let Ok(mut entry) = archive.by_index(i) else {
            continue;
        };
        let name = entry.name().to_ascii_lowercase();
        if !name.ends_with(".xml")
            || (!name.starts_with("ppt/slides/")
                && !name.starts_with("ppt/slidelayouts/")
                && !name.starts_with("ppt/slidemasters/")
                && !name.starts_with("ppt/theme/"))
        {
            continue;
        }
        let mut content = String::new();
        if entry.read_to_string(&mut content).is_ok() {
            extract_attr_values(&content, &["typeface"], &mut seen, &mut out);
        }
    }
    Ok(out)
}

fn extract_docx_fonts(bytes: &[u8]) -> Result<Vec<String>, String> {
    let reader = Cursor::new(bytes);
    let mut archive = ZipArchive::new(reader).map_err(|e| format!("无法解析 DOCX 压缩包: {}", e))?;
    let mut seen = HashSet::new();
    let mut out = Vec::new();

    for i in 0..archive.len() {
        let Ok(mut entry) = archive.by_index(i) else {
            continue;
        };
        let name = entry.name().to_ascii_lowercase();
        if !name.ends_with(".xml") || !name.starts_with("word/") {
            continue;
        }
        let mut content = String::new();
        if entry.read_to_string(&mut content).is_ok() {
            extract_attr_values(
                &content,
                &["w:ascii", "w:eastAsia", "w:hAnsi", "w:cs", "w:name"],
                &mut seen,
                &mut out,
            );
        }
    }
    Ok(out)
}

fn extract_svg_fonts(bytes: &[u8]) -> Result<Vec<String>, String> {
    let content = String::from_utf8_lossy(bytes);
    let mut seen = HashSet::new();
    let mut out = Vec::new();

    extract_attr_values(&content, &["font-family"], &mut seen, &mut out);

    // Also parse CSS rules inside <style> or style="..." like `font-family: "Source Han Sans CN", 'Inter', sans-serif;`
    let lower = content.to_ascii_lowercase();
    let needle = "font-family:";
    let mut offset = 0usize;
    while let Some(pos) = lower[offset..].find(needle) {
        let start = offset + pos + needle.len();
        let tail = &content[start..];
        let mut end_rel = tail.len().min(256);
        let mut in_double = false;
        let mut in_single = false;
        let mut has_content = false;
        let mut last_non_ws = '\0';
        for (idx, ch) in tail.char_indices() {
            if idx >= 256 {
                end_rel = idx;
                break;
            }
            if ch == '"' && !in_single {
                if in_double {
                    in_double = false;
                } else if !has_content || last_non_ws == ',' {
                    in_double = true;
                } else {
                    end_rel = idx;
                    break;
                }
            } else if ch == '\'' && !in_double {
                in_single = !in_single;
            } else if !in_double && !in_single && matches!(ch, ';' | '}' | '<') {
                end_rel = idx;
                break;
            }
            if !ch.is_whitespace() {
                has_content = true;
                last_non_ws = ch;
            }
        }
        let decl = &tail[..end_rel];
        for part in decl.split(',') {
            push_unique_font(&mut seen, &mut out, part);
        }
        offset = start + end_rel;
    }

    Ok(out)
}

fn extract_psd_fonts(bytes: &[u8]) -> Result<Vec<String>, String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();

    // Narrow down around /FontSet if present, otherwise scan EngineData segments
    let marker = b"/FontSet";
    let slices: Vec<&[u8]> = if let Some(pos) = bytes.windows(marker.len()).position(|w| w == marker) {
        let end = (pos + 256 * 1024).min(bytes.len());
        vec![&bytes[pos..end]]
    } else {
        vec![bytes]
    };

    let name_marker = b"/Name";
    for slice in slices {
        let mut i = 0usize;
        while i + name_marker.len() < slice.len() {
            if &slice[i..i + name_marker.len()] == name_marker {
                let mut j = i + name_marker.len();
                while j < slice.len() && matches!(slice[j], b' ' | b'\t' | b'\r' | b'\n') {
                    j += 1;
                }
                if j < slice.len() && slice[j] == b'(' {
                    j += 1;
                    let mut raw = Vec::new();
                    let mut escaped = false;
                    while j < slice.len() && raw.len() < 256 {
                        let b = slice[j];
                        if escaped {
                            raw.push(b);
                            escaped = false;
                        } else if b == b'\\' {
                            escaped = true;
                        } else if b == b')' {
                            break;
                        } else {
                            raw.push(b);
                        }
                        j += 1;
                    }
                    let decoded = if raw.starts_with(&[0xFE, 0xFF]) && raw.len() >= 4 {
                        let u16s: Vec<u16> = raw[2..]
                            .chunks_exact(2)
                            .map(|c| u16::from_be_bytes([c[0], c[1]]))
                            .collect();
                        String::from_utf16_lossy(&u16s)
                    } else {
                        String::from_utf8_lossy(&raw).to_string()
                    };
                    if !decoded.eq_ignore_ascii_case("AdobeInvisFont") {
                        push_unique_font(&mut seen, &mut out, &decoded);
                    }
                    i = j;
                    continue;
                }
            }
            i += 1;
        }
    }

    Ok(out)
}

fn extract_idml_fonts(bytes: &[u8]) -> Result<Vec<String>, String> {
    let reader = Cursor::new(bytes);
    let mut archive = ZipArchive::new(reader).map_err(|e| format!("无法解析 IDML 压缩包: {}", e))?;
    let mut seen = HashSet::new();
    let mut out = Vec::new();

    for i in 0..archive.len() {
        let Ok(mut entry) = archive.by_index(i) else {
            continue;
        };
        let name = entry.name().to_ascii_lowercase();
        if !name.ends_with(".xml") {
            continue;
        }
        if !(name.contains("fonts.xml") || name.starts_with("stories/") || name.starts_with("resources/")) {
            continue;
        }
        let mut content = String::new();
        if entry.read_to_string(&mut content).is_ok() {
            extract_attr_values(
                &content,
                &["FontFamily", "PostScriptName", "AppliedFont"],
                &mut seen,
                &mut out,
            );
            // Also parse `<AppliedFont type="string">Font Family</AppliedFont>`
            let open_tag = "<AppliedFont";
            let close_tag = "</AppliedFont>";
            let mut rest = content.as_str();
            while let Some(pos) = rest.find(open_tag) {
                let after = &rest[pos + open_tag.len()..];
                if let Some(gt) = after.find('>') {
                    let inner = &after[gt + 1..];
                    if let Some(end) = inner.find(close_tag) {
                        let raw = inner[..end].split('\t').next().unwrap_or("");
                        push_unique_font(&mut seen, &mut out, raw);
                        rest = &inner[end + close_tag.len()..];
                        continue;
                    }
                }
                break;
            }
        }
    }
    Ok(out)
}

fn strip_pdf_subset_prefix(raw: &str) -> &str {
    let b = raw.as_bytes();
    if b.len() > 7 && b[6] == b'+' && b[..6].iter().all(|c| c.is_ascii_uppercase()) {
        &raw[7..]
    } else {
        raw
    }
}

fn extract_ai_fonts(bytes: &[u8]) -> Result<Vec<String>, String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();

    for marker in [b"/BaseFont".as_slice(), b"/FontName".as_slice()] {
        let mut i = 0usize;
        while i + marker.len() < bytes.len() {
            if &bytes[i..i + marker.len()] == marker {
                let mut j = i + marker.len();
                while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                    j += 1;
                }
                if j < bytes.len() && bytes[j] == b'/' {
                    j += 1;
                    let start = j;
                    while j < bytes.len()
                        && !bytes[j].is_ascii_whitespace()
                        && !matches!(bytes[j], b'/' | b'[' | b']' | b'<' | b'>' | b'(' | b')')
                        && j - start < 140
                    {
                        j += 1;
                    }
                    let raw = String::from_utf8_lossy(&bytes[start..j]);
                    let trimmed = strip_pdf_subset_prefix(&raw);
                    if !trimmed.eq_ignore_ascii_case("AdobeInvisFont") {
                        push_unique_font(&mut seen, &mut out, trimmed);
                    }
                    i = j;
                    continue;
                }
            }
            i += 1;
        }
    }

    if let Ok(psd_names) = extract_psd_fonts(bytes) {
        for n in psd_names {
            push_unique_font(&mut seen, &mut out, &n);
        }
    }

    Ok(out)
}

pub fn extract_fonts_from_document_bytes(
    file_name: &str,
    bytes: &[u8],
) -> Result<DocumentFontsResult, String> {
    let ext = Path::new(file_name)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    let font_names = match ext.as_str() {
        "pptx" | "potx" | "ppsx" => extract_pptx_fonts(bytes)?,
        "docx" | "dotx" => extract_docx_fonts(bytes)?,
        "svg" => extract_svg_fonts(bytes)?,
        "psd" | "psb" => extract_psd_fonts(bytes)?,
        "idml" => extract_idml_fonts(bytes)?,
        "ai" => extract_ai_fonts(bytes)?,
        _ => {
            return Err(format!(
                "不支持的设计文档格式 .{}（仅支持 .pptx / .docx / .svg / .psd / .idml / .ai）",
                ext
            ))
        }
    };

    Ok(DocumentFontsResult {
        file_name: file_name.to_string(),
        doc_type: ext,
        font_names,
    })
}

pub fn extract_fonts_from_document_path(path: &Path) -> Result<DocumentFontsResult, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("读取设计文档失败: {}", e))?;
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("document");
    extract_fonts_from_document_bytes(name, &bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    #[test]
    fn extracts_fonts_from_svg_and_css() {
        let svg = br#"
        <svg xmlns="http://www.w3.org/2000/svg">
          <style>.t { font-family: "Source Han Sans CN", 'Inter', sans-serif; }</style>
          <text font-family="Alibaba PuHuiTi 2.0, sans-serif">Hello</text>
        </svg>
        "#;
        let res = extract_fonts_from_document_bytes("poster.svg", svg).expect("svg");
        assert_eq!(res.doc_type, "svg");
        assert!(res.font_names.contains(&"Alibaba PuHuiTi 2.0".to_string()));
        assert!(res.font_names.contains(&"Source Han Sans CN".to_string()));
        assert!(res.font_names.contains(&"Inter".to_string()));
        assert!(!res.font_names.iter().any(|n| n == "sans-serif"));
    }

    #[test]
    fn extracts_fonts_from_pptx_zip() {
        let mut buf = Vec::new();
        {
            let mut zw = ZipWriter::new(Cursor::new(&mut buf));
            zw.start_file("ppt/slides/slide1.xml", SimpleFileOptions::default())
                .unwrap();
            zw.write_all(
                br#"<p:sld><a:rPr><a:latin typeface="FZXiaoBiaoSong-B05S"/><a:ea typeface="+mj-ea"/></a:rPr></p:sld>"#,
            )
            .unwrap();
            zw.finish().unwrap();
        }
        let res = extract_fonts_from_document_bytes("deck.pptx", &buf).expect("pptx");
        assert_eq!(res.font_names, vec!["FZXiaoBiaoSong-B05S".to_string()]);
    }

    #[test]
    fn extracts_fonts_from_psd_enginedata() {
        let psd = b"8BIMTySh... /FontSet [ << /Name (SourceHanSansCN-Bold) >> << /Name (AdobeInvisFont) >> << /Name (\xFE\xFF\x00I\x00n\x00t\x00e\x00r) >> ]";
        let res = extract_fonts_from_document_bytes("banner.psd", psd).expect("psd");
        assert!(res.font_names.contains(&"SourceHanSansCN-Bold".to_string()));
        assert!(res.font_names.contains(&"Inter".to_string()));
        assert!(!res.font_names.iter().any(|n| n == "AdobeInvisFont"));
    }

    #[test]
    fn extracts_fonts_from_idml_zip() {
        let mut buf = Vec::new();
        {
            let mut zw = ZipWriter::new(Cursor::new(&mut buf));
            zw.start_file("Resources/Fonts.xml", SimpleFileOptions::default())
                .unwrap();
            zw.write_all(
                br#"<idPkg:Fonts><FontFamily Name="Source Han Serif CN"><Font PostScriptName="SourceHanSerifCN-Heavy"/></FontFamily></idPkg:Fonts>"#,
            )
            .unwrap();
            zw.start_file("Stories/Story_u1.xml", SimpleFileOptions::default())
                .unwrap();
            zw.write_all(
                br#"<Story><CharacterStyleRange><Properties><AppliedFont type="string">Alibaba PuHuiTi 2.0	Regular</AppliedFont></Properties></CharacterStyleRange></Story>"#,
            )
            .unwrap();
            zw.finish().unwrap();
        }
        let res = extract_fonts_from_document_bytes("book.idml", &buf).expect("idml");
        assert!(res.font_names.contains(&"SourceHanSerifCN-Heavy".to_string()));
        assert!(res.font_names.contains(&"Alibaba PuHuiTi 2.0".to_string()));
    }

    #[test]
    fn extracts_fonts_from_ai_pdf_stream() {
        let ai = b"%PDF-1.6\n<< /Type /Font /BaseFont /XKCDAB+SourceHanSansCN-Bold /FontName /Inter-Medium >>";
        let res = extract_fonts_from_document_bytes("poster.ai", ai).expect("ai");
        assert!(res.font_names.contains(&"SourceHanSansCN-Bold".to_string()));
        assert!(res.font_names.contains(&"Inter-Medium".to_string()));
    }
}
