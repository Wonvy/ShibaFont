use crate::models::{DocumentFontsResult, FontUsageRef};
use std::collections::{HashMap, HashSet};
use std::io::{Cursor, Read};
use std::path::Path;
use zip::ZipArchive;

fn clean_font_name(raw: &str) -> Option<String> {
    let cleaned = raw
        .trim()
        .trim_matches(|c| c == '"' || c == '\'' || c == '(' || c == ')')
        .trim();
    if cleaned.is_empty() || cleaned.len() > 140 {
        return None;
    }
    let lower = cleaned.to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        "adobeinvisfont"
            | "photoshopkinsokuhard"
            | "photoshopkinsokusoft"
            | "serif"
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
        return None;
    }
    Some(cleaned.to_string())
}

fn push_unique_font(seen: &mut HashSet<String>, out: &mut Vec<String>, raw: &str) {
    let Some(cleaned) = clean_font_name(raw) else {
        return;
    };
    let lower = cleaned.to_ascii_lowercase();
    if seen.insert(lower) {
        out.push(cleaned);
    }
}

fn normalize_snippet(raw: &str) -> Option<String> {
    let cleaned: String = raw
        .chars()
        .filter(|c| !matches!(c, '\0' | '\u{0003}'))
        .collect();
    if cleaned.is_empty() {
        return None;
    }
    if cleaned.chars().all(|c| c.is_whitespace()) {
        return Some("（纯空格）".to_string());
    }
    let mut collapsed = String::new();
    let mut prev_ws = false;
    for ch in cleaned.trim().chars() {
        if ch.is_whitespace() {
            if !prev_ws {
                collapsed.push(' ');
                prev_ws = true;
            }
        } else {
            collapsed.push(ch);
            prev_ws = false;
        }
    }
    let mut chars = collapsed.chars();
    let truncated: String = chars.by_ref().take(40).collect();
    if chars.next().is_some() {
        Some(format!("{}…", truncated))
    } else {
        Some(truncated)
    }
}

fn record_font_usage(
    usages: &mut HashMap<String, Vec<FontUsageRef>>,
    usage_counts: &mut HashMap<String, usize>,
    font_name: &str,
    location: &str,
    raw_text: &str,
    hidden: bool,
) {
    let Some(cleaned_font) = clean_font_name(font_name) else {
        return;
    };
    let Some(snippet) = normalize_snippet(raw_text) else {
        return;
    };
    let key = cleaned_font.to_lowercase();
    *usage_counts.entry(key.clone()).or_insert(0) += 1;
    let list = usages.entry(key).or_default();
    if list.len() >= 6 {
        return;
    }
    if list
        .iter()
        .any(|u| u.location == location && u.snippet == snippet && u.hidden == hidden)
    {
        return;
    }
    list.push(FontUsageRef {
        location: location.to_string(),
        snippet,
        hidden,
    });
}

fn decode_xml_entities(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&#10;", " ")
        .replace("&#13;", " ")
        .replace("&#9;", " ")
}

fn strip_xml_tags(block: &str) -> String {
    let mut out = String::with_capacity(block.len());
    let mut in_tag = false;
    for ch in block.chars() {
        if ch == '<' {
            in_tag = true;
        } else if ch == '>' {
            in_tag = false;
        } else if !in_tag {
            out.push(ch);
        }
    }
    decode_xml_entities(&out)
}

fn extract_inner_tag_text(block: &str, open_prefix: &str, close_tag: &str) -> String {
    let mut out = String::new();
    let mut rest = block;
    while let Some(pos) = rest.find(open_prefix) {
        let after = &rest[pos + open_prefix.len()..];
        let Some(next_ch) = after.chars().next() else {
            break;
        };
        if !matches!(next_ch, '>' | ' ' | '\t' | '\r' | '\n') {
            rest = after;
            continue;
        }
        if let Some(gt) = after.find('>') {
            let inner = &after[gt + 1..];
            if let Some(end) = inner.find(close_tag) {
                out.push_str(&decode_xml_entities(&inner[..end]));
                rest = &inner[end + close_tag.len()..];
                continue;
            }
        }
        break;
    }
    out
}

fn scan_xml_blocks(xml: &str, open_prefix: &str, close_tag: &str) -> Vec<(String, String)> {
    let mut blocks = Vec::new();
    let mut rest = xml;
    while let Some(pos) = rest.find(open_prefix) {
        let after = &rest[pos + open_prefix.len()..];
        let Some(next_ch) = after.chars().next() else {
            break;
        };
        if !matches!(next_ch, '>' | ' ' | '\t' | '\r' | '\n') {
            rest = after;
            continue;
        }
        if let Some(gt) = after.find('>') {
            let attrs = after[..gt].to_string();
            let inner = &after[gt + 1..];
            if let Some(end) = inner.find(close_tag) {
                blocks.push((attrs, inner[..end].to_string()));
                rest = &inner[end + close_tag.len()..];
                continue;
            }
        }
        break;
    }
    blocks
}

fn collect_attr_values(xml: &str, attr_names: &[&str]) -> Vec<String> {
    let mut vals = Vec::new();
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
                            vals.push(part.to_string());
                        }
                    } else {
                        vals.push(val.to_string());
                    }
                    rest = &after[end + 1..];
                } else {
                    break;
                }
            }
        }
    }
    vals
}

fn extract_attr_values(xml: &str, attr_names: &[&str], seen: &mut HashSet<String>, out: &mut Vec<String>) {
    for v in collect_attr_values(xml, attr_names) {
        push_unique_font(seen, out, &v);
    }
}

fn find_tag_typeface(block: &str, tag_prefix: &str) -> Option<String> {
    let mut rest = block;
    while let Some(pos) = rest.find(tag_prefix) {
        let after = &rest[pos + tag_prefix.len()..];
        let Some(next_ch) = after.chars().next() else {
            break;
        };
        if !matches!(next_ch, ' ' | '\t' | '\r' | '\n' | '/' | '>') {
            rest = after;
            continue;
        }
        if let Some(gt) = after.find('>') {
            let attrs = &after[..gt];
            for cand in collect_attr_values(attrs, &["typeface"]) {
                if let Some(cleaned) = clean_font_name(&cand) {
                    return Some(cleaned);
                }
            }
            rest = &after[gt + 1..];
            continue;
        }
        break;
    }
    None
}

fn find_script_font_typeface(block: &str, script_name: &str) -> Option<String> {
    for (attrs, _) in scan_xml_blocks(block, "<a:font", "/>") {
        let scripts = collect_attr_values(&attrs, &["script"]);
        if scripts.iter().any(|s| s.eq_ignore_ascii_case(script_name)) {
            for cand in collect_attr_values(&attrs, &["typeface"]) {
                if let Some(cleaned) = clean_font_name(&cand) {
                    return Some(cleaned);
                }
            }
        }
    }
    // Also check `<a:font script="Hans" typeface="..."/>` via attribute window when scan_xml_blocks ends at `>`
    let mut rest = block;
    while let Some(pos) = rest.find("<a:font") {
        let after = &rest[pos + "<a:font".len()..];
        if let Some(gt) = after.find('>') {
            let tag = &after[..gt];
            let scripts = collect_attr_values(tag, &["script"]);
            if scripts.iter().any(|s| s.eq_ignore_ascii_case(script_name)) {
                for cand in collect_attr_values(tag, &["typeface"]) {
                    if let Some(cleaned) = clean_font_name(&cand) {
                        return Some(cleaned);
                    }
                }
            }
            rest = &after[gt + 1..];
        } else {
            break;
        }
    }
    None
}

fn parse_theme_font_map(theme_xml: &str, out_map: &mut HashMap<String, String>) {
    for (section_open, section_close, prefix) in [
        ("<a:majorFont", "</a:majorFont>", "mj"),
        ("<a:minorFont", "</a:minorFont>", "mn"),
    ] {
        for (_, inner) in scan_xml_blocks(theme_xml, section_open, section_close) {
            if let Some(lt) = find_tag_typeface(&inner, "<a:latin") {
                out_map.entry(format!("+{}-lt", prefix)).or_insert(lt);
            }
            if let Some(ea) = find_tag_typeface(&inner, "<a:ea")
                .or_else(|| find_script_font_typeface(&inner, "Hans"))
            {
                out_map.entry(format!("+{}-ea", prefix)).or_insert(ea);
            }
            if let Some(cs) = find_tag_typeface(&inner, "<a:cs") {
                out_map.entry(format!("+{}-cs", prefix)).or_insert(cs);
            }
        }
    }
}

fn resolve_theme_font_ref(raw: &str, theme_map: &HashMap<String, String>) -> String {
    let trimmed = raw
        .trim()
        .trim_matches(|c| c == '"' || c == '\'')
        .trim();
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("+mj-") || lower.starts_with("+mn-") {
        if let Some(mapped) = theme_map.get(&lower) {
            return mapped.clone();
        }
    }
    trimmed.to_string()
}

fn parse_slide_location(zip_name: &str) -> String {
    if let Some(rest) = zip_name.strip_prefix("ppt/slides/slide") {
        if let Some(num_str) = rest.strip_suffix(".xml") {
            if let Ok(n) = num_str.parse::<usize>() {
                return format!("第 {} 页", n);
            }
        }
    }
    "幻灯片".to_string()
}

fn extract_pptx_fonts(
    bytes: &[u8],
    usages: &mut HashMap<String, Vec<FontUsageRef>>,
    usage_counts: &mut HashMap<String, usize>,
) -> Result<Vec<String>, String> {
    let reader = Cursor::new(bytes);
    let mut archive = ZipArchive::new(reader).map_err(|e| format!("无法解析 PPTX 压缩包: {}", e))?;
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    let mut theme_map = HashMap::new();
    let mut slide_entries: Vec<(String, String)> = Vec::new();
    let mut fallback_entries: Vec<String> = Vec::new();

    for i in 0..archive.len() {
        let Ok(mut entry) = archive.by_index(i) else {
            continue;
        };
        let name = entry.name().to_ascii_lowercase();
        if !name.ends_with(".xml") {
            continue;
        }
        let is_theme = name.starts_with("ppt/theme/");
        let is_slide = name.starts_with("ppt/slides/slide");
        let is_fallback = name.starts_with("ppt/slidelayouts/") || name.starts_with("ppt/slidemasters/");
        if !is_theme && !is_slide && !is_fallback {
            continue;
        }
        let mut content = String::new();
        if entry.read_to_string(&mut content).is_ok() {
            if is_theme {
                parse_theme_font_map(&content, &mut theme_map);
            } else if is_slide {
                slide_entries.push((name, content));
            } else {
                fallback_entries.push(content);
            }
        }
    }

    for (name, content) in slide_entries {
        for raw in collect_attr_values(&content, &["typeface"]) {
            let resolved = resolve_theme_font_ref(&raw, &theme_map);
            push_unique_font(&mut seen, &mut out, &resolved);
        }
        let location = parse_slide_location(&name);
        for (_, inner) in scan_xml_blocks(&content, "<a:r", "</a:r>") {
            let text = extract_inner_tag_text(&inner, "<a:t", "</a:t>");
            if text.is_empty() {
                continue;
            }
            for fname in collect_attr_values(&inner, &["typeface"]) {
                let resolved = resolve_theme_font_ref(&fname, &theme_map);
                record_font_usage(usages, usage_counts, &resolved, &location, &text, false);
            }
        }
    }

    // Fallback to masters/layouts only when slide XMLs contain no font references (e.g. .potx templates)
    if out.is_empty() {
        for content in fallback_entries {
            for raw in collect_attr_values(&content, &["typeface"]) {
                let resolved = resolve_theme_font_ref(&raw, &theme_map);
                push_unique_font(&mut seen, &mut out, &resolved);
            }
        }
    }
    Ok(out)
}

fn is_docx_content_xml(name: &str) -> bool {
    name == "word/document.xml"
        || name == "word/footnotes.xml"
        || name == "word/endnotes.xml"
        || name.starts_with("word/header")
        || name.starts_with("word/footer")
}

fn extract_docx_fonts(
    bytes: &[u8],
    usages: &mut HashMap<String, Vec<FontUsageRef>>,
    usage_counts: &mut HashMap<String, usize>,
) -> Result<Vec<String>, String> {
    let reader = Cursor::new(bytes);
    let mut archive = ZipArchive::new(reader).map_err(|e| format!("无法解析 DOCX 压缩包: {}", e))?;
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    let mut theme_map = HashMap::new();
    let mut content_entries: Vec<(String, String)> = Vec::new();
    let mut styles_xml: Option<String> = None;

    for i in 0..archive.len() {
        let Ok(mut entry) = archive.by_index(i) else {
            continue;
        };
        let name = entry.name().to_ascii_lowercase();
        if !name.ends_with(".xml") || !name.starts_with("word/") {
            continue;
        }
        let is_theme = name.starts_with("word/theme/");
        let is_content = is_docx_content_xml(&name);
        let is_styles = name == "word/styles.xml";
        if !is_theme && !is_content && !is_styles {
            continue;
        }
        let mut content = String::new();
        if entry.read_to_string(&mut content).is_ok() {
            if is_theme {
                parse_theme_font_map(&content, &mut theme_map);
            } else if is_content {
                content_entries.push((name, content));
            } else if is_styles {
                styles_xml = Some(content);
            }
        }
    }

    for (name, content) in content_entries {
        for raw in collect_attr_values(&content, &["w:ascii", "w:eastAsia", "w:hAnsi", "w:cs", "w:name"]) {
            let resolved = resolve_theme_font_ref(&raw, &theme_map);
            push_unique_font(&mut seen, &mut out, &resolved);
        }
        let loc = if name.starts_with("word/header") || name.starts_with("word/footer") {
            "页眉页脚"
        } else {
            "正文段落"
        };
        for (_, inner) in scan_xml_blocks(&content, "<w:r", "</w:r>") {
            let text = extract_inner_tag_text(&inner, "<w:t", "</w:t>");
            if text.is_empty() {
                continue;
            }
            for fname in collect_attr_values(&inner, &["w:ascii", "w:eastAsia", "w:hAnsi", "w:cs"]) {
                let resolved = resolve_theme_font_ref(&fname, &theme_map);
                record_font_usage(usages, usage_counts, &resolved, loc, &text, false);
            }
        }
    }

    if out.is_empty() {
        if let Some(content) = styles_xml {
            for raw in collect_attr_values(&content, &["w:ascii", "w:eastAsia", "w:hAnsi", "w:cs", "w:name"]) {
                let resolved = resolve_theme_font_ref(&raw, &theme_map);
                push_unique_font(&mut seen, &mut out, &resolved);
            }
        }
    }
    Ok(out)
}

fn extract_css_font_families(decl_text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let lower = decl_text.to_ascii_lowercase();
    let needle = "font-family:";
    let mut offset = 0usize;
    while let Some(pos) = lower[offset..].find(needle) {
        let start = offset + pos + needle.len();
        let tail = &decl_text[start..];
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
            out.push(part.to_string());
        }
        offset = start + end_rel;
    }
    out
}

fn extract_svg_fonts(
    bytes: &[u8],
    usages: &mut HashMap<String, Vec<FontUsageRef>>,
    usage_counts: &mut HashMap<String, usize>,
) -> Result<Vec<String>, String> {
    let content = String::from_utf8_lossy(bytes);
    let mut seen = HashSet::new();
    let mut out = Vec::new();

    extract_attr_values(&content, &["font-family"], &mut seen, &mut out);
    for fname in extract_css_font_families(&content) {
        push_unique_font(&mut seen, &mut out, &fname);
    }

    let mut idx = 0usize;
    for (open, close) in [("<tspan", "</tspan>"), ("<text", "</text>")] {
        for (attrs, inner) in scan_xml_blocks(&content, open, close) {
            let text = strip_xml_tags(&inner);
            if text.trim().is_empty() && text.is_empty() {
                continue;
            }
            let mut fnames = collect_attr_values(&attrs, &["font-family"]);
            fnames.extend(extract_css_font_families(&attrs));
            if fnames.is_empty() {
                continue;
            }
            idx += 1;
            let loc = format!("SVG 文本 #{}", idx);
            for fname in fnames {
                record_font_usage(usages, usage_counts, &fname, &loc, &text, false);
            }
        }
    }

    Ok(out)
}

fn find_bytes(slice: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    if from >= slice.len() || needle.is_empty() || needle.len() > slice.len() - from {
        return None;
    }
    slice[from..]
        .windows(needle.len())
        .position(|w| w == needle)
        .map(|rel| from + rel)
}

fn decode_pdf_bytes_utf16(slice: &[u8], paren_idx: usize, max_raw: usize) -> Option<(Vec<u16>, usize)> {
    if paren_idx >= slice.len() || slice[paren_idx] != b'(' {
        return None;
    }
    let mut j = paren_idx + 1;
    let mut raw = Vec::new();
    let mut escaped = false;
    while j < slice.len() && raw.len() < max_raw {
        let b = slice[j];
        if escaped {
            match b {
                b'r' => raw.push(b'\r'),
                b'n' => raw.push(b'\n'),
                b't' => raw.push(b'\t'),
                _ => raw.push(b),
            }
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
    let code_units = if raw.starts_with(&[0xFE, 0xFF]) && raw.len() >= 4 {
        raw[2..]
            .chunks_exact(2)
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect()
    } else {
        String::from_utf8_lossy(&raw).encode_utf16().collect()
    };
    Some((code_units, j))
}

fn decode_pdf_bytes_string(slice: &[u8], paren_idx: usize) -> Option<(String, usize)> {
    let (u16s, next_j) = decode_pdf_bytes_utf16(slice, paren_idx, 512)?;
    let decoded = char::decode_utf16(u16s)
        .map(|r| r.unwrap_or(char::REPLACEMENT_CHARACTER))
        .collect::<String>();
    Some((decoded, next_j))
}

fn extract_enginedata_bracket_slice(slice: &[u8], from_idx: usize) -> Option<&[u8]> {
    let open = find_bytes(slice, b"[", from_idx)?;
    let mut depth = 0usize;
    let mut in_paren = false;
    let mut escaped = false;
    for (idx, &b) in slice.iter().enumerate().skip(open) {
        if in_paren {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b')' {
                in_paren = false;
            }
        } else if b == b'(' {
            in_paren = true;
        } else if b == b'[' {
            depth += 1;
        } else if b == b']' {
            depth = depth.saturating_sub(1);
            if depth == 0 {
                return Some(&slice[open + 1..idx]);
            }
        }
    }
    None
}

fn parse_first_font_index(slice: &[u8]) -> Option<usize> {
    let marker = b"/Font";
    let mut pos = 0usize;
    while let Some(found) = find_bytes(slice, marker, pos) {
        let mut j = found + marker.len();
        if j < slice.len() && matches!(slice[j], b' ' | b'\t' | b'\r' | b'\n') {
            while j < slice.len() && matches!(slice[j], b' ' | b'\t' | b'\r' | b'\n') {
                j += 1;
            }
            let start = j;
            while j < slice.len() && slice[j].is_ascii_digit() {
                j += 1;
            }
            if j > start {
                if let Ok(idx) = std::str::from_utf8(&slice[start..j]).unwrap_or("").parse::<usize>() {
                    return Some(idx);
                }
            }
        }
        pos = found + marker.len();
    }
    None
}

fn scan_enginedata_strings(slice: &[u8], marker: &[u8], max_results: usize) -> Vec<String> {
    let mut out = Vec::new();
    let mut i = 0usize;
    while i + marker.len() < slice.len() {
        if &slice[i..i + marker.len()] == marker {
            let after_marker = i + marker.len();
            // Ensure marker is followed by whitespace before '('
            if after_marker < slice.len()
                && matches!(slice[after_marker], b' ' | b'\t' | b'\r' | b'\n' | b'(')
            {
                let mut j = after_marker;
                while j < slice.len() && matches!(slice[j], b' ' | b'\t' | b'\r' | b'\n') {
                    j += 1;
                }
                if let Some((decoded, next_j)) = decode_pdf_bytes_string(slice, j) {
                    out.push(decoded);
                    if out.len() >= max_results {
                        break;
                    }
                    i = next_j;
                    continue;
                }
            }
        }
        i += 1;
    }
    out
}

fn scan_first_enginedata_utf16(slice: &[u8], marker: &[u8]) -> Option<Vec<u16>> {
    let mut i = 0usize;
    while let Some(found) = find_bytes(slice, marker, i) {
        let after = found + marker.len();
        if after < slice.len() && matches!(slice[after], b' ' | b'\t' | b'\r' | b'\n' | b'(') {
            let mut j = after;
            while j < slice.len() && matches!(slice[j], b' ' | b'\t' | b'\r' | b'\n') {
                j += 1;
            }
            if let Some((u16s, _)) = decode_pdf_bytes_utf16(slice, j, 16384) {
                return Some(u16s);
            }
        }
        i = after;
    }
    None
}

fn extract_psd_fonts(
    bytes: &[u8],
    usages: &mut HashMap<String, Vec<FontUsageRef>>,
    usage_counts: &mut HashMap<String, usize>,
) -> Result<Vec<String>, String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();

    let tysh_marker = b"8BIMTySh";
    let mut tysh_offsets: Vec<usize> = bytes
        .windows(tysh_marker.len())
        .enumerate()
        .filter_map(|(idx, w)| if w == tysh_marker { Some(idx) } else { None })
        .collect();
    if tysh_offsets.is_empty() {
        tysh_offsets.push(0);
    }

    for (block_idx, &start) in tysh_offsets.iter().enumerate() {
        let next_start = tysh_offsets
            .get(block_idx + 1)
            .copied()
            .unwrap_or(bytes.len());
        let end = next_start.min(start.saturating_add(512 * 1024)).min(bytes.len());
        if end <= start {
            continue;
        }
        let chunk = &bytes[start..end];
        let location = format!("文本图层 #{}", block_idx + 1);

        // Strictly scope /FontSet parsing to /ResourceDict -> /FontSet [ ... ] brackets
        let rd_pos = find_bytes(chunk, b"/ResourceDict", 0).unwrap_or(0);
        let font_set: Vec<String> = find_bytes(chunk, b"/FontSet", rd_pos)
            .or_else(|| find_bytes(chunk, b"/FontSet", 0))
            .and_then(|fs_pos| extract_enginedata_bracket_slice(chunk, fs_pos))
            .map(|fs_slice| scan_enginedata_strings(fs_slice, b"/Name", 256))
            .unwrap_or_default();

        if font_set.is_empty() {
            continue;
        }

        // Check /StyleRun -> /RunArray [ ... ] so unused default stylesheet fonts are excluded
        let style_run_opt = find_bytes(chunk, b"/StyleRun", 0).and_then(|sr_pos| {
            let ra_pos = find_bytes(chunk, b"/RunArray", sr_pos)?;
            let ra_slice = extract_enginedata_bracket_slice(chunk, ra_pos)?;
            let rla_slice = find_bytes(chunk, b"/RunLengthArray", sr_pos)
                .and_then(|p| extract_enginedata_bracket_slice(chunk, p));
            Some((ra_slice, rla_slice))
        });

        if let Some((ra_slice, rla_slice)) = style_run_opt {
            let ss_pos = find_bytes(chunk, b"/StyleSheetSet", rd_pos).unwrap_or(rd_pos);
            let default_font_idx = extract_enginedata_bracket_slice(chunk, ss_pos)
                .and_then(parse_first_font_index)
                .unwrap_or(0);

            let lens: Vec<usize> = rla_slice
                .map(|s| {
                    String::from_utf8_lossy(s)
                        .split_whitespace()
                        .filter_map(|t| t.parse::<usize>().ok())
                        .collect()
                })
                .unwrap_or_default();

            let full_u16 = scan_first_enginedata_utf16(chunk, b"/Text").unwrap_or_default();

            // Locate each /StyleSheetData block inside /StyleRun -> /RunArray
            let ssd_marker = b"/StyleSheetData";
            let mut ssd_offsets: Vec<usize> = Vec::new();
            let mut p = 0usize;
            while let Some(pos) = find_bytes(ra_slice, ssd_marker, p) {
                ssd_offsets.push(pos);
                p = pos + ssd_marker.len();
            }

            if !ssd_offsets.is_empty() {
                // Merge consecutive runs referencing the same font index so snippets aren't split mid-word
                let mut merged_runs: Vec<(usize, usize, usize)> = Vec::new();
                let mut off = 0usize;
                for (ri, &ssd_start) in ssd_offsets.iter().enumerate() {
                    let ssd_end = ssd_offsets.get(ri + 1).copied().unwrap_or(ra_slice.len());
                    let run_slice = &ra_slice[ssd_start..ssd_end];
                    let fi = parse_first_font_index(run_slice).unwrap_or(default_font_idx);
                    let run_len = lens.get(ri).copied().unwrap_or_else(|| full_u16.len().saturating_sub(off));
                    let next_off = off.saturating_add(run_len);
                    if let Some(last) = merged_runs.last_mut() {
                        if last.0 == fi {
                            last.2 = next_off;
                            off = next_off;
                            continue;
                        }
                    }
                    merged_runs.push((fi, off, next_off));
                    off = next_off;
                }

                let mut recorded_any = false;
                for &(fi, s_u16, e_u16) in &merged_runs {
                    let Some(raw_fname) = font_set.get(fi) else {
                        continue;
                    };
                    if clean_font_name(raw_fname).is_none() {
                        continue;
                    }
                    let slice_end = e_u16.min(full_u16.len());
                    let slice_start = s_u16.min(slice_end);
                    let sub_text = String::from_utf16_lossy(&full_u16[slice_start..slice_end]);
                    let has_visible_or_space = sub_text
                        .chars()
                        .any(|c| !matches!(c, '\r' | '\n' | '\u{0003}' | '\0'));
                    if !full_u16.is_empty() && !has_visible_or_space {
                        continue;
                    }
                    push_unique_font(&mut seen, &mut out, raw_fname);
                    recorded_any = true;
                    if has_visible_or_space {
                        record_font_usage(usages, usage_counts, raw_fname, &location, &sub_text, false);
                    }
                }

                if !recorded_any {
                    if let Some(&(first_fi, _, _)) = merged_runs.first() {
                        if let Some(raw_fname) = font_set.get(first_fi) {
                            push_unique_font(&mut seen, &mut out, raw_fname);
                        }
                    }
                }
                continue;
            }
        }

        // Fallback for compact/synthetic PSD EngineData chunks without /StyleRun
        let mut chunk_fonts = Vec::new();
        let mut chunk_seen = HashSet::new();
        for raw_fname in &font_set {
            push_unique_font(&mut seen, &mut out, raw_fname);
            push_unique_font(&mut chunk_seen, &mut chunk_fonts, raw_fname);
        }
        if !chunk_fonts.is_empty() {
            let texts = scan_enginedata_strings(chunk, b"/Text", 32);
            for txt in texts {
                for fname in &chunk_fonts {
                    record_font_usage(usages, usage_counts, fname, &location, &txt, false);
                }
            }
        }
    }

    if out.is_empty() {
        extract_xmp_fonts(bytes, &mut seen, &mut out);
    }
    Ok(out)
}

fn extract_idml_fonts(
    bytes: &[u8],
    usages: &mut HashMap<String, Vec<FontUsageRef>>,
    usage_counts: &mut HashMap<String, usize>,
) -> Result<Vec<String>, String> {
    let reader = Cursor::new(bytes);
    let mut archive = ZipArchive::new(reader).map_err(|e| format!("无法解析 IDML 压缩包: {}", e))?;
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    let mut story_idx = 0usize;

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
            if name.starts_with("stories/") {
                story_idx += 1;
                let loc = format!("文本块 #{}", story_idx);
                for (attrs, inner) in scan_xml_blocks(&content, "<CharacterStyleRange", "</CharacterStyleRange>") {
                    let text = extract_inner_tag_text(&inner, "<Content", "</Content>");
                    if text.is_empty() {
                        continue;
                    }
                    for fname in collect_attr_values(&attrs, &["AppliedFont"]) {
                        record_font_usage(usages, usage_counts, &fname, &loc, &text, false);
                    }
                    let mut rest_af = inner.as_str();
                    while let Some(pos) = rest_af.find(open_tag) {
                        let after = &rest_af[pos + open_tag.len()..];
                        if let Some(gt) = after.find('>') {
                            let inner_af = &after[gt + 1..];
                            if let Some(end) = inner_af.find(close_tag) {
                                let raw = inner_af[..end].split('\t').next().unwrap_or("");
                                record_font_usage(usages, usage_counts, raw, &loc, &text, false);
                                rest_af = &inner_af[end + close_tag.len()..];
                                continue;
                            }
                        }
                        break;
                    }
                }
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

fn extract_xml_tag_values(
    content: &str,
    tag_name: &str,
    seen: &mut HashSet<String>,
    out: &mut Vec<String>,
) {
    let open_tag = format!("<{}", tag_name);
    let close_tag = format!("</{}>", tag_name);
    let mut rest = content;
    while let Some(pos) = rest.find(&open_tag) {
        let after = &rest[pos + open_tag.len()..];
        if let Some(gt) = after.find('>') {
            let inner = &after[gt + 1..];
            if let Some(end) = inner.find(&close_tag) {
                let val = inner[..end].trim();
                if !val.is_empty() && !val.eq_ignore_ascii_case("AdobeInvisFont") {
                    push_unique_font(seen, out, val);
                }
                rest = &inner[end + close_tag.len()..];
                continue;
            }
        }
        break;
    }
}

fn extract_xmp_fonts(bytes: &[u8], seen: &mut HashSet<String>, out: &mut Vec<String>) {
    let marker = b"<xmpTPg:Fonts";
    let slice = if let Some(pos) = bytes.windows(marker.len()).position(|w| w == marker) {
        let end = (pos + 512 * 1024).min(bytes.len());
        &bytes[pos..end]
    } else if bytes.windows(7).any(|w| w == b"<stFnt:") {
        bytes
    } else {
        return;
    };
    let text = String::from_utf8_lossy(slice);
    extract_xml_tag_values(&text, "stFnt:fontName", seen, out);
    extract_xml_tag_values(&text, "stFnt:fontFamily", seen, out);
}

fn extract_dsc_fonts(bytes: &[u8], seen: &mut HashSet<String>, out: &mut Vec<String>) {
    let text = String::from_utf8_lossy(&bytes[..bytes.len().min(256 * 1024)]);
    let mut in_fonts_cont = false;
    for line in text.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("%%DocumentFonts:") {
            in_fonts_cont = true;
            for tok in rest.split_whitespace() {
                if tok != "(atend)" {
                    push_unique_font(seen, out, tok);
                }
            }
        } else if let Some(rest) = trimmed.strip_prefix("%%DocumentNeededResources:") {
            let rest_t = rest.trim_start();
            if let Some(fonts_part) = rest_t.strip_prefix("font") {
                in_fonts_cont = true;
                for tok in fonts_part.split_whitespace() {
                    push_unique_font(seen, out, tok);
                }
            } else {
                in_fonts_cont = false;
            }
        } else if in_fonts_cont && trimmed.starts_with("%%+") {
            let cont = trimmed.trim_start_matches("%%+").trim();
            let fonts_part = cont.strip_prefix("font").map(str::trim).unwrap_or(cont);
            for tok in fonts_part.split_whitespace() {
                push_unique_font(seen, out, tok);
            }
        } else {
            in_fonts_cont = false;
        }
    }
}

fn extract_first_json_field_in_window(window: &str, key: &str) -> Option<String> {
    let needle = format!("\"{}\"", key);
    let pos = window.find(&needle)?;
    let after_key = &window[pos + needle.len()..];
    let trimmed = after_key.trim_start();
    let after_colon = trimmed.strip_prefix(':')?;
    let val_start = after_colon.trim_start();
    let inner = val_start.strip_prefix('"')?;
    let mut val = String::new();
    let mut escaped = false;
    for ch in inner.chars() {
        if escaped {
            match ch {
                'n' | 'r' | 't' => val.push(' '),
                _ => val.push(ch),
            }
            escaped = false;
        } else if ch == '\\' {
            escaped = true;
        } else if ch == '"' {
            return Some(val);
        } else {
            val.push(ch);
        }
        if val.len() >= 180 {
            return Some(val);
        }
    }
    None
}

fn extract_json_font_and_context(
    content: &str,
    font_key: &str,
    text_keys: &[&str],
    location: &str,
    seen: &mut HashSet<String>,
    out: &mut Vec<String>,
    usages: &mut HashMap<String, Vec<FontUsageRef>>,
    usage_counts: &mut HashMap<String, usize>,
) {
    let needle = format!("\"{}\"", font_key);
    let mut offset = 0usize;
    while let Some(rel_pos) = content[offset..].find(&needle) {
        let abs_pos = offset + rel_pos;
        let after_key = &content[abs_pos + needle.len()..];
        let trimmed = after_key.trim_start();
        if let Some(after_colon) = trimmed.strip_prefix(':') {
            let val_start = after_colon.trim_start();
            if let Some(inner) = val_start.strip_prefix('"') {
                let mut val = String::new();
                let mut escaped = false;
                for ch in inner.chars() {
                    if escaped {
                        val.push(ch);
                        escaped = false;
                    } else if ch == '\\' {
                        escaped = true;
                    } else if ch == '"' {
                        break;
                    } else {
                        val.push(ch);
                    }
                    if val.len() >= 140 {
                        break;
                    }
                }
                if !val.is_empty() && !val.eq_ignore_ascii_case("AdobeInvisFont") {
                    push_unique_font(seen, out, &val);
                    if clean_font_name(&val).is_some() {
                        let mut win_start = abs_pos.saturating_sub(500);
                        while win_start > 0 && !content.is_char_boundary(win_start) {
                            win_start -= 1;
                        }
                        let mut win_end = (abs_pos + 500).min(content.len());
                        while win_end < content.len() && !content.is_char_boundary(win_end) {
                            win_end += 1;
                        }
                        let window = &content[win_start..win_end];
                        for &tk in text_keys {
                            if let Some(txt) = extract_first_json_field_in_window(window, tk) {
                                record_font_usage(usages, usage_counts, &val, location, &txt, false);
                                break;
                            }
                        }
                    }
                }
            }
        }
        offset = abs_pos + needle.len();
    }
}

fn extract_ai_pdf_eps_fonts(
    bytes: &[u8],
    usages: &mut HashMap<String, Vec<FontUsageRef>>,
    usage_counts: &mut HashMap<String, usize>,
) -> Result<Vec<String>, String> {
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

    extract_dsc_fonts(bytes, &mut seen, &mut out);
    extract_xmp_fonts(bytes, &mut seen, &mut out);
    if let Ok(psd_names) = extract_psd_fonts(bytes, usages, usage_counts) {
        for n in psd_names {
            push_unique_font(&mut seen, &mut out, &n);
        }
    }

    Ok(out)
}

fn extract_indd_fonts(bytes: &[u8]) -> Result<Vec<String>, String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    extract_xmp_fonts(bytes, &mut seen, &mut out);
    Ok(out)
}

fn extract_sketch_fonts(
    bytes: &[u8],
    usages: &mut HashMap<String, Vec<FontUsageRef>>,
    usage_counts: &mut HashMap<String, usize>,
) -> Result<Vec<String>, String> {
    let reader = Cursor::new(bytes);
    let mut archive = ZipArchive::new(reader).map_err(|e| format!("无法解析 Sketch 压缩包: {}", e))?;
    let mut seen = HashSet::new();
    let mut out = Vec::new();

    for i in 0..archive.len() {
        let Ok(mut entry) = archive.by_index(i) else {
            continue;
        };
        let name = entry.name().to_ascii_lowercase();
        if !name.ends_with(".json") || (!name.starts_with("pages/") && name != "document.json") {
            continue;
        }
        let mut content = String::new();
        if entry.read_to_string(&mut content).is_ok() {
            extract_json_font_and_context(
                &content,
                "fontName",
                &["string"],
                "Sketch 画板",
                &mut seen,
                &mut out,
                usages,
                usage_counts,
            );
            extract_json_font_and_context(
                &content,
                "name",
                &["string"],
                "Sketch 画板",
                &mut seen,
                &mut out,
                usages,
                usage_counts,
            );
        }
    }
    Ok(out)
}

fn extract_xd_fonts(
    bytes: &[u8],
    usages: &mut HashMap<String, Vec<FontUsageRef>>,
    usage_counts: &mut HashMap<String, usize>,
) -> Result<Vec<String>, String> {
    let reader = Cursor::new(bytes);
    let mut archive = ZipArchive::new(reader).map_err(|e| format!("无法解析 Adobe XD 压缩包: {}", e))?;
    let mut seen = HashSet::new();
    let mut out = Vec::new();

    for i in 0..archive.len() {
        let Ok(mut entry) = archive.by_index(i) else {
            continue;
        };
        let name = entry.name().to_ascii_lowercase();
        if (!name.ends_with(".agc") && !name.ends_with(".json"))
            || (!name.starts_with("artwork/") && !name.starts_with("resources/"))
        {
            continue;
        }
        let mut content = String::new();
        if entry.read_to_string(&mut content).is_ok() {
            extract_json_font_and_context(
                &content,
                "postscriptName",
                &["rawText", "text"],
                "XD 画板",
                &mut seen,
                &mut out,
                usages,
                usage_counts,
            );
            extract_json_font_and_context(
                &content,
                "family",
                &["rawText", "text"],
                "XD 画板",
                &mut seen,
                &mut out,
                usages,
                usage_counts,
            );
        }
    }
    Ok(out)
}

fn extract_cdr_fonts(bytes: &[u8]) -> Result<Vec<String>, String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    let reader = Cursor::new(bytes);
    if let Ok(mut archive) = ZipArchive::new(reader) {
        for i in 0..archive.len() {
            let Ok(mut entry) = archive.by_index(i) else {
                continue;
            };
            let name = entry.name().to_ascii_lowercase();
            if !name.ends_with(".xml") && !name.ends_with(".dat") && !name.ends_with(".xmp") {
                continue;
            }
            let mut content = String::new();
            if entry.read_to_string(&mut content).is_ok() {
                extract_attr_values(
                    &content,
                    &["font-name", "FontName", "FamilyName", "fontFamily", "typeface", "font-family"],
                    &mut seen,
                    &mut out,
                );
                extract_xml_tag_values(&content, "stFnt:fontName", &mut seen, &mut out);
                extract_xml_tag_values(&content, "stFnt:fontFamily", &mut seen, &mut out);
            }
        }
    }
    extract_xmp_fonts(bytes, &mut seen, &mut out);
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

    let mut font_usages = HashMap::new();
    let mut font_usage_counts = HashMap::new();
    let font_names = match ext.as_str() {
        "pptx" | "potx" | "ppsx" => {
            extract_pptx_fonts(bytes, &mut font_usages, &mut font_usage_counts)?
        }
        "docx" | "dotx" => extract_docx_fonts(bytes, &mut font_usages, &mut font_usage_counts)?,
        "svg" | "html" | "htm" | "css" => {
            extract_svg_fonts(bytes, &mut font_usages, &mut font_usage_counts)?
        }
        "psd" | "psb" => extract_psd_fonts(bytes, &mut font_usages, &mut font_usage_counts)?,
        "idml" => extract_idml_fonts(bytes, &mut font_usages, &mut font_usage_counts)?,
        "ai" | "pdf" | "eps" => {
            extract_ai_pdf_eps_fonts(bytes, &mut font_usages, &mut font_usage_counts)?
        }
        "indd" => extract_indd_fonts(bytes)?,
        "sketch" => extract_sketch_fonts(bytes, &mut font_usages, &mut font_usage_counts)?,
        "xd" => extract_xd_fonts(bytes, &mut font_usages, &mut font_usage_counts)?,
        "cdr" => extract_cdr_fonts(bytes)?,
        _ => {
            return Err(format!(
                "不支持的设计文档格式 .{}（支持 .psd / .psb / .ai / .indd / .idml / .pdf / .eps / .cdr / .sketch / .xd / .pptx / .docx / .svg / .html / .css）",
                ext
            ))
        }
    };

    Ok(DocumentFontsResult {
        file_name: file_name.to_string(),
        doc_type: ext,
        font_names,
        font_usages,
        font_usage_counts,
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

    #[test]
    fn extracts_fonts_from_pdf_eps_and_indd_xmp() {
        let pdf = b"%PDF-1.7\n/BaseFont /ABCDEF+Roboto-Bold\n<xmpTPg:Fonts><rdf:Bag><rdf:li><stFnt:fontName>NotoSansSC-Regular</stFnt:fontName><stFnt:fontFamily>Noto Sans SC</stFnt:fontFamily></rdf:li></rdf:Bag></xmpTPg:Fonts>";
        let res_pdf = extract_fonts_from_document_bytes("brochure.pdf", pdf).expect("pdf");
        assert!(res_pdf.font_names.contains(&"Roboto-Bold".to_string()));
        assert!(res_pdf.font_names.contains(&"NotoSansSC-Regular".to_string()));
        assert!(res_pdf.font_names.contains(&"Noto Sans SC".to_string()));

        let eps = b"%!PS-Adobe-3.0 EPSF-3.0\n%%DocumentFonts: HelveticaNeue-Bold\n%%+ PingFangSC-Medium\n%%DocumentNeededResources: font AlibabaPuHuiTi-Regular\n";
        let res_eps = extract_fonts_from_document_bytes("logo.eps", eps).expect("eps");
        assert!(res_eps.font_names.contains(&"HelveticaNeue-Bold".to_string()));
        assert!(res_eps.font_names.contains(&"PingFangSC-Medium".to_string()));
        assert!(res_eps.font_names.contains(&"AlibabaPuHuiTi-Regular".to_string()));

        let indd = b"\x06\x06EDF5...<xmpTPg:Fonts><stFnt:fontName>FZXiaoBiaoSong-B05S</stFnt:fontName><stFnt:fontFamily>FZXiaoBiaoSong</stFnt:fontFamily></xmpTPg:Fonts>";
        let res_indd = extract_fonts_from_document_bytes("mag.indd", indd).expect("indd");
        assert!(res_indd.font_names.contains(&"FZXiaoBiaoSong-B05S".to_string()));
        assert!(res_indd.font_names.contains(&"FZXiaoBiaoSong".to_string()));
    }

    #[test]
    fn extracts_fonts_from_sketch_and_xd_archives() {
        let mut sketch_buf = Vec::new();
        {
            let mut zw = ZipWriter::new(Cursor::new(&mut sketch_buf));
            zw.start_file("pages/p1.json", SimpleFileOptions::default())
                .unwrap();
            zw.write_all(
                br#"{"layers":[{"attributedString":{"attributes":[{"attributes":{"MSAttributedStringFontAttribute":{"attributes":{"name":"PingFangSC-Semibold"}}}}]}}],"fontName":"Inter-Bold"}"#,
            )
            .unwrap();
            zw.finish().unwrap();
        }
        let res_sketch =
            extract_fonts_from_document_bytes("ui.sketch", &sketch_buf).expect("sketch");
        assert!(res_sketch.font_names.contains(&"PingFangSC-Semibold".to_string()));
        assert!(res_sketch.font_names.contains(&"Inter-Bold".to_string()));

        let mut xd_buf = Vec::new();
        {
            let mut zw = ZipWriter::new(Cursor::new(&mut xd_buf));
            zw.start_file(
                "artwork/artboard-1/graphics/graphicContent.agc",
                SimpleFileOptions::default(),
            )
            .unwrap();
            zw.write_all(
                br#"{"children":[{"style":{"font":{"family":"Source Han Sans CN","postscriptName":"SourceHanSansCN-Medium"}}}]}"#,
            )
            .unwrap();
            zw.finish().unwrap();
        }
        let res_xd = extract_fonts_from_document_bytes("wireframe.xd", &xd_buf).expect("xd");
        assert!(res_xd.font_names.contains(&"SourceHanSansCN-Medium".to_string()));
        assert!(res_xd.font_names.contains(&"Source Han Sans CN".to_string()));
    }

    #[test]
    fn extracts_fonts_from_cdr_and_html_css() {
        let mut cdr_buf = Vec::new();
        {
            let mut zw = ZipWriter::new(Cursor::new(&mut cdr_buf));
            zw.start_file("content/riffData.xml", SimpleFileOptions::default())
                .unwrap();
            zw.write_all(br#"<text typeface="FZHei-B01S" FontName="Montserrat-Bold"/>"#)
                .unwrap();
            zw.finish().unwrap();
        }
        let res_cdr = extract_fonts_from_document_bytes("flyer.cdr", &cdr_buf).expect("cdr");
        assert!(res_cdr.font_names.contains(&"FZHei-B01S".to_string()));
        assert!(res_cdr.font_names.contains(&"Montserrat-Bold".to_string()));

        let css = br#"body { font-family: "HarmonyOS Sans SC", sans-serif; }"#;
        let res_css = extract_fonts_from_document_bytes("theme.css", css).expect("css");
        assert_eq!(res_css.font_names, vec!["HarmonyOS Sans SC".to_string()]);
    }

    #[test]
    fn extracts_font_usage_snippets_and_whitespace_placeholder() {
        // PPTX with <a:r> text snippet
        let mut pptx_buf = Vec::new();
        {
            let mut zw = ZipWriter::new(Cursor::new(&mut pptx_buf));
            zw.start_file("ppt/slides/slide2.xml", SimpleFileOptions::default())
                .unwrap();
            zw.write_all(
                r#"<p:sld><a:r><a:rPr><a:latin typeface="FZXiaoBiaoSong-B05S"/></a:rPr><a:t>2026 春季新品发布会</a:t></a:r></p:sld>"#.as_bytes(),
            )
            .unwrap();
            zw.finish().unwrap();
        }
        let res_pptx = extract_fonts_from_document_bytes("deck.pptx", &pptx_buf).expect("pptx");
        let pptx_usages = res_pptx
            .font_usages
            .get("fzxiaoBiaoSong-b05s".to_lowercase().as_str())
            .expect("pptx usages");
        assert_eq!(pptx_usages[0].location, "第 2 页");
        assert_eq!(pptx_usages[0].snippet, "2026 春季新品发布会");

        // DOCX with <w:r> text snippet
        let mut docx_buf = Vec::new();
        {
            let mut zw = ZipWriter::new(Cursor::new(&mut docx_buf));
            zw.start_file("word/document.xml", SimpleFileOptions::default())
                .unwrap();
            zw.write_all(
                r#"<w:document><w:body><w:p><w:r><w:rPr><w:rFonts w:eastAsia="SourceHanSansCN-Bold"/></w:rPr><w:t>品牌视觉识别手册</w:t></w:r></w:p></w:body></w:document>"#.as_bytes(),
            )
            .unwrap();
            zw.finish().unwrap();
        }
        let res_docx = extract_fonts_from_document_bytes("guide.docx", &docx_buf).expect("docx");
        let docx_usages = res_docx
            .font_usages
            .get("sourcehansanscn-bold")
            .expect("docx usages");
        assert_eq!(docx_usages[0].location, "正文段落");
        assert_eq!(docx_usages[0].snippet, "品牌视觉识别手册");

        // SVG with <text> snippet
        let svg = r#"<svg xmlns="http://www.w3.org/2000/svg"><text font-family="SmileySans-Oblique">限时特惠 立减 50%</text></svg>"#.as_bytes();
        let res_svg = extract_fonts_from_document_bytes("banner.svg", svg).expect("svg");
        let svg_usages = res_svg
            .font_usages
            .get("smileysans-oblique")
            .expect("svg usages");
        assert_eq!(svg_usages[0].location, "SVG 文本 #1");
        assert_eq!(svg_usages[0].snippet, "限时特惠 立减 50%");

        // PSD EngineData with UTF-16BE text + whitespace-only block
        let psd = b"8BIMTySh... /Text (\xFE\xFF\x79\xCB\x5B\x63\x4E\x3B\x68\x07\x98\x98) ... /FontSet [ << /Name (Inter-Bold) >> ]\
8BIMTySh... /Text (   \r) ... /FontSet [ << /Name (Consolas) >> ]";
        let res_psd = extract_fonts_from_document_bytes("poster.psd", psd).expect("psd");
        let psd_inter = res_psd.font_usages.get("inter-bold").expect("psd inter");
        assert_eq!(psd_inter[0].location, "文本图层 #1");
        assert_eq!(psd_inter[0].snippet, "秋季主标题");
        let psd_ws = res_psd.font_usages.get("consolas").expect("psd whitespace");
        assert_eq!(psd_ws[0].location, "文本图层 #2");
        assert_eq!(psd_ws[0].snippet, "（纯空格）");
    }

    #[test]
    fn filters_pptx_ghost_theme_fonts_and_resolves_placeholders() {
        let mut buf = Vec::new();
        {
            let mut zw = ZipWriter::new(Cursor::new(&mut buf));
            zw.start_file("ppt/theme/theme1.xml", SimpleFileOptions::default())
                .unwrap();
            zw.write_all(
                r#"<a:theme><a:themeElements><a:fontScheme name="Office"><a:majorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:font script="Jpan" typeface="游ゴシック Light"/><a:font script="Hans" typeface="微软雅黑"/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:font script="Hans" typeface="等线"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>"#.as_bytes(),
            )
            .unwrap();
            zw.start_file("ppt/slideMasters/slideMaster1.xml", SimpleFileOptions::default())
                .unwrap();
            zw.write_all(br#"<p:sldMaster><a:rPr><a:latin typeface="Arial Black"/><a:sym typeface="Wingdings"/></a:rPr></p:sldMaster>"#)
                .unwrap();
            zw.start_file("ppt/slides/slide1.xml", SimpleFileOptions::default())
                .unwrap();
            zw.write_all(
                r#"<p:sld><a:r><a:rPr><a:ea typeface="+mj-ea"/></a:rPr><a:t>主题大标题</a:t></a:r><a:r><a:rPr><a:latin typeface="SmileySans-Oblique"/></a:rPr><a:t>副标题</a:t></a:r></p:sld>"#.as_bytes(),
            )
            .unwrap();
            zw.finish().unwrap();
        }
        let res = extract_fonts_from_document_bytes("clean.pptx", &buf).expect("pptx");
        assert!(res.font_names.contains(&"微软雅黑".to_string()));
        assert!(res.font_names.contains(&"SmileySans-Oblique".to_string()));
        assert!(!res.font_names.iter().any(|n| n.contains("游ゴシック")));
        assert!(!res.font_names.iter().any(|n| n == "Arial Black"));
        assert!(!res.font_names.iter().any(|n| n == "Wingdings"));
        let yh_usages = res.font_usages.get("微软雅黑").expect("resolved theme usage");
        assert_eq!(yh_usages[0].snippet, "主题大标题");
    }

    #[test]
    fn counts_total_font_usages_beyond_snippet_cap() {
        let mut buf = Vec::new();
        {
            let mut zw = ZipWriter::new(Cursor::new(&mut buf));
            zw.start_file("ppt/slides/slide1.xml", SimpleFileOptions::default())
                .unwrap();
            let mut xml = String::from("<p:sld>");
            for i in 1..=10 {
                xml.push_str(&format!(
                    r#"<a:r><a:rPr><a:latin typeface="Inter-Bold"/></a:rPr><a:t>Item {}</a:t></a:r>"#,
                    i
                ));
            }
            xml.push_str("</p:sld>");
            zw.write_all(xml.as_bytes()).unwrap();
            zw.finish().unwrap();
        }
        let res = extract_fonts_from_document_bytes("many.pptx", &buf).expect("pptx");
        assert_eq!(res.font_usages.get("inter-bold").unwrap().len(), 6);
        assert_eq!(res.font_usage_counts.get("inter-bold").copied(), Some(10));
    }

    #[test]
    fn psd_ignores_kinsoku_and_unused_default_stylesheet_fonts_and_slices_runs() {
        let mut psd = Vec::new();
        psd.extend_from_slice(b"8BIMTySh << /EngineDict << /Editor << /Text (");
        psd.extend_from_slice(&[0xFE, 0xFF]);
        for ch in "优惠力度 可提前预约\r".encode_utf16() {
            psd.extend_from_slice(&ch.to_be_bytes());
        }
        psd.extend_from_slice(
            b") >> /StyleRun << /RunArray [ << /StyleSheet << /StyleSheetData << /Font 0 >> >> >> << /StyleSheet << /StyleSheetData << /Font 1 >> >> >> ] /RunLengthArray [ 5 6 ] >> >> /ResourceDict << /StyleSheetSet [ << /Name (Normal RGB) /StyleSheetData << /Font 3 >> >> ] /FontSet [ << /Name (HarmonyOS_Sans_SC_Bold) >> << /Name (HarmonyOS_Sans_SC_Medium) >> << /Name (AdobeInvisFont) >> << /Name (AdobeHeitiStd-Regular) >> ] >> /DocumentResources << /KinsokuSet [ << /Name (PhotoshopKinsokuHard) >> << /Name (PhotoshopKinsokuSoft) >> ] >> >>",
        );

        let res = extract_fonts_from_document_bytes("promo.psd", &psd).expect("psd");
        assert!(res.font_names.contains(&"HarmonyOS_Sans_SC_Bold".to_string()));
        assert!(res.font_names.contains(&"HarmonyOS_Sans_SC_Medium".to_string()));
        assert!(!res.font_names.iter().any(|n| n == "AdobeHeitiStd-Regular"));
        assert!(!res.font_names.iter().any(|n| n == "PhotoshopKinsokuHard"));
        assert!(!res.font_names.iter().any(|n| n == "PhotoshopKinsokuSoft"));
        assert!(!res.font_names.iter().any(|n| n == "Normal RGB"));
        assert!(!res.font_names.iter().any(|n| n == "AdobeInvisFont"));

        let bold_usages = res
            .font_usages
            .get("harmonyos_sans_sc_bold")
            .expect("bold usage");
        assert_eq!(bold_usages[0].snippet, "优惠力度");
        let med_usages = res
            .font_usages
            .get("harmonyos_sans_sc_medium")
            .expect("medium usage");
        assert_eq!(med_usages[0].snippet, "可提前预约");
    }
}
