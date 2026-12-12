mod http_provider;
#[cfg(target_os = "macos")]
mod macos_vision;
#[cfg(target_os = "windows")]
mod wechat_ocr;
#[cfg(target_os = "windows")]
mod windows_ocr;

use crate::models::{OcrConfig, OcrLine, OcrRequest, OcrResult, OcrStatus};
use base64::Engine as _;
use std::path::Path;
use std::time::Instant;

fn is_cjk_or_fullwidth(ch: char) -> bool {
    let cp = ch as u32;
    (0x4E00..=0x9FFF).contains(&cp)
        || (0x3400..=0x4DBF).contains(&cp)
        || (0x20000..=0x2A6DF).contains(&cp)
        || (0xF900..=0xFAFF).contains(&cp)
        || (0x3000..=0x303F).contains(&cp)
        || (0x3040..=0x30FF).contains(&cp)
        || (0xAC00..=0xD7AF).contains(&cp)
        || (0xFF00..=0xFFEF).contains(&cp)
}

fn is_cjk_punctuation(ch: char) -> bool {
    let cp = ch as u32;
    (0x3000..=0x303F).contains(&cp)
        || matches!(
            ch,
            '，' | '。' | '、' | '！' | '？' | '：' | '；' | '（' | '）' | '【' | '】' | '《' | '》'
                | '「' | '」' | '“' | '”' | '‘' | '’' | '—' | '…' | '／'
        )
}

/// Cleans extraneous spaces inserted between adjacent CJK characters or around CJK punctuation
/// (a known Windows.Media.Ocr quirk: `"山 川 湖 海"` -> `"山川湖海"`, `"API ： 17890"` -> `"API：17890"`)
/// while preserving natural spaces in Latin/digit runs.
pub(crate) fn clean_cjk_line_text(raw: &str) -> String {
    let collapsed: String = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        return String::new();
    }
    let chars: Vec<char> = collapsed.chars().collect();
    let mut out = String::with_capacity(collapsed.len());
    for i in 0..chars.len() {
        let cur = chars[i];
        if cur == ' ' && i > 0 && i + 1 < chars.len() {
            let prev = chars[i - 1];
            let next = chars[i + 1];
            if (is_cjk_or_fullwidth(prev) && is_cjk_or_fullwidth(next))
                || is_cjk_punctuation(prev)
                || is_cjk_punctuation(next)
            {
                continue;
            }
        }
        out.push(cur);
    }
    out.trim().to_string()
}

fn assemble_full_text(lines: &mut [OcrLine]) -> String {
    if lines.is_empty() {
        return String::new();
    }

    // Detect if the layout is predominantly vertical columns (tall narrow lines).
    let vertical_count = lines
        .iter()
        .filter(|l| l.box_rect.w > 0.0 && l.box_rect.h > l.box_rect.w * 1.8 && l.text.chars().count() >= 2)
        .count();
    let is_vertical = lines.len() >= 2 && vertical_count * 2 >= lines.len();

    let has_boxes = lines.iter().any(|l| l.box_rect.w > 0.0 && l.box_rect.h > 0.0);
    if has_boxes {
        if is_vertical {
            // Vertical CJK reading order: right-to-left columns, top-to-bottom within a column.
            lines.sort_by(|a, b| {
                let col_tol = a.box_rect.w.max(b.box_rect.w).max(0.03) * 0.6;
                if (a.box_rect.x - b.box_rect.x).abs() <= col_tol {
                    a.box_rect.y.total_cmp(&b.box_rect.y)
                } else {
                    b.box_rect.x.total_cmp(&a.box_rect.x)
                }
            });
        } else {
            // Standard horizontal reading order: top-to-bottom rows, left-to-right within same row.
            lines.sort_by(|a, b| {
                let row_tol = a.box_rect.h.min(b.box_rect.h).max(0.015) * 0.55;
                let ay = a.box_rect.y + a.box_rect.h * 0.5;
                let by = b.box_rect.y + b.box_rect.h * 0.5;
                if (ay - by).abs() <= row_tol {
                    a.box_rect.x.total_cmp(&b.box_rect.x)
                } else {
                    ay.total_cmp(&by)
                }
            });
        }
    }

    let mut out = String::new();
    for (idx, line) in lines.iter().enumerate() {
        if idx > 0 {
            let prev = &lines[idx - 1];
            let same_row = !is_vertical
                && has_boxes
                && prev.box_rect.h > 0.0
                && line.box_rect.h > 0.0
                && ((prev.box_rect.y + prev.box_rect.h * 0.5)
                    - (line.box_rect.y + line.box_rect.h * 0.5))
                    .abs()
                    <= prev.box_rect.h.min(line.box_rect.h) * 0.55;
            if same_row {
                let prev_last = prev.text.chars().last();
                let cur_first = line.text.chars().next();
                if matches!((prev_last, cur_first), (Some(p), Some(n)) if is_cjk_or_fullwidth(p) && is_cjk_or_fullwidth(n))
                {
                    // Join adjacent same-row CJK fragments seamlessly.
                } else {
                    out.push(' ');
                }
            } else {
                out.push('\n');
            }
        }
        out.push_str(&line.text);
    }
    out
}

fn strip_data_url_prefix(input: &str) -> &str {
    let trimmed = input.trim();
    if let Some(comma) = trimmed.find(',') {
        if trimmed[..comma].starts_with("data:") && trimmed[..comma].contains("base64") {
            return trimmed[comma + 1..].trim();
        }
    }
    trimmed
}

/// Lightweight header-only dimension probe for PNG / JPEG / BMP so HTTP OCR pixel boxes
/// normalize cleanly even if the caller didn't pass `imageWidth` / `imageHeight`.
pub(crate) fn probe_image_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    // PNG signature + IHDR
    if bytes.len() >= 24 && &bytes[0..8] == b"\x89PNG\r\n\x1a\n" && &bytes[12..16] == b"IHDR" {
        let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
        let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
        if w > 0 && h > 0 {
            return Some((w, h));
        }
    }
    // BMP
    if bytes.len() >= 26 && &bytes[0..2] == b"BM" {
        let w = i32::from_le_bytes([bytes[18], bytes[19], bytes[20], bytes[21]]).unsigned_abs();
        let h = i32::from_le_bytes([bytes[22], bytes[23], bytes[24], bytes[25]]).unsigned_abs();
        if w > 0 && h > 0 {
            return Some((w, h));
        }
    }
    // JPEG SOF0 / SOF1 / SOF2
    if bytes.len() >= 4 && bytes[0] == 0xFF && bytes[1] == 0xD8 {
        let mut i = 2usize;
        while i + 9 < bytes.len() {
            if bytes[i] != 0xFF {
                i += 1;
                continue;
            }
            let marker = bytes[i + 1];
            i += 2;
            if marker == 0xD8 || marker == 0xD9 || marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
                continue;
            }
            if i + 2 > bytes.len() {
                break;
            }
            let seg_len = u16::from_be_bytes([bytes[i], bytes[i + 1]]) as usize;
            if seg_len < 2 || i + seg_len > bytes.len() {
                break;
            }
            if matches!(marker, 0xC0 | 0xC1 | 0xC2 | 0xC3 | 0xC5 | 0xC6 | 0xC7 | 0xC9 | 0xCA | 0xCB)
                && seg_len >= 7
            {
                let h = u16::from_be_bytes([bytes[i + 3], bytes[i + 4]]) as u32;
                let w = u16::from_be_bytes([bytes[i + 5], bytes[i + 6]]) as u32;
                if w > 0 && h > 0 {
                    return Some((w, h));
                }
            }
            i += seg_len;
        }
    }
    None
}

pub fn get_ocr_status(cfg: &OcrConfig, data_dir: Option<&Path>) -> OcrStatus {
    #[cfg(target_os = "macos")]
    let (native_available, native_engine, native_languages, wechat_ocr_available, wechat_ocr_label) = {
        let _ = data_dir;
        (
            true,
            "macos_vision".to_string(),
            macos_vision::available_languages(),
            false,
            String::new(),
        )
    };

    #[cfg(target_os = "windows")]
    let (native_available, native_engine, native_languages, wechat_ocr_available, wechat_ocr_label) = {
        let langs = windows_ocr::available_languages();
        let wx = wechat_ocr::detect_wechat_ocr(&cfg.wechat_ocr_dir, data_dir);
        let (wx_ok, wx_label) = match wx {
            Some(found) => (true, found.label),
            None => (false, String::new()),
        };
        (!langs.is_empty(), "windows_ocr".to_string(), langs, wx_ok, wx_label)
    };

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let (native_available, native_engine, native_languages, wechat_ocr_available, wechat_ocr_label) = {
        let _ = data_dir;
        (false, "none".to_string(), Vec::new(), false, String::new())
    };

    let http_configured = cfg.http_enabled && !cfg.http_url.trim().is_empty();
    let active_engine = if http_configured {
        format!("http:{}", cfg.http_preset.trim())
    } else if wechat_ocr_available {
        "wechat_ocr".to_string()
    } else if native_available {
        native_engine.clone()
    } else {
        "none".to_string()
    };

    OcrStatus {
        native_available,
        native_engine,
        native_languages,
        wechat_ocr_available,
        wechat_ocr_label,
        http_configured,
        active_engine,
    }
}

async fn run_native_ocr(
    cfg: &OcrConfig,
    image_bytes: Vec<u8>,
    img_w: f32,
    img_h: f32,
    preferred_lang: Option<String>,
    data_dir: Option<std::path::PathBuf>,
    prefer_wechat: bool,
) -> Result<(String, Vec<OcrLine>, Vec<String>), String> {
    #[cfg(target_os = "macos")]
    {
        let _ = (cfg, img_w, img_h, data_dir, prefer_wechat);
        let (lines, warnings) = tokio::task::spawn_blocking(move || {
            macos_vision::recognize_bytes(&image_bytes, preferred_lang.as_deref())
        })
        .await
        .map_err(|e| format!("macOS Vision OCR 线程异常: {}", e))??;
        return Ok(("macos_vision".to_string(), lines, warnings));
    }

    #[cfg(target_os = "windows")]
    {
        if prefer_wechat {
            let custom_dir = cfg.wechat_ocr_dir.clone();
            let has_wx = wechat_ocr::detect_wechat_ocr(&custom_dir, data_dir.as_deref()).is_some();
            if has_wx {
                let bytes_wx = image_bytes.clone();
                let dd = data_dir.clone();
                let wx_res = tokio::task::spawn_blocking(move || {
                    wechat_ocr::recognize_bytes(&bytes_wx, img_w, img_h, &custom_dir, dd.as_deref())
                })
                .await
                .map_err(|e| format!("WeChatOCR 线程异常: {}", e));

                if let Ok(Ok((engine_id, lines))) = wx_res {
                    return Ok((engine_id, lines, Vec::new()));
                }
            }
        }

        let (lines, warnings) = tokio::task::spawn_blocking(move || {
            windows_ocr::recognize_bytes(&image_bytes, preferred_lang.as_deref())
        })
        .await
        .map_err(|e| format!("Windows OCR 线程异常: {}", e))??;
        return Ok(("windows_ocr".to_string(), lines, warnings));
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (cfg, image_bytes, img_w, img_h, preferred_lang, data_dir, prefer_wechat);
        Err("当前系统暂不支持内置原生 OCR，可配置外部 HTTP OCR 接口或 AI 视觉模型".to_string())
    }
}

pub async fn recognize_image(
    cfg: &OcrConfig,
    req: OcrRequest,
    data_dir: Option<&Path>,
) -> Result<OcrResult, String> {
    let started = Instant::now();
    let raw_b64 = strip_data_url_prefix(&req.image_base64);
    if raw_b64.is_empty() {
        return Err("图片数据为空".to_string());
    }
    let image_bytes = base64::engine::general_purpose::STANDARD
        .decode(raw_b64)
        .map_err(|e| format!("解码图片 Base64 失败: {}", e))?;

    let (probed_w, probed_h) = probe_image_dimensions(&image_bytes).unwrap_or((1, 1));
    let img_w = req.image_width.unwrap_or(probed_w).max(1) as f32;
    let img_h = req.image_height.unwrap_or(probed_h).max(1) as f32;

    let preferred_lang = req
        .lang_hint
        .clone()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            let p = cfg.preferred_lang.trim();
            if p.is_empty() || p == "auto" {
                None
            } else {
                Some(p.to_string())
            }
        });

    let requested_engine = req
        .engine_override
        .as_deref()
        .map(str::trim)
        .unwrap_or("auto")
        .to_ascii_lowercase();

    let mut warnings = Vec::new();
    let http_ready = cfg.http_enabled && !cfg.http_url.trim().is_empty();
    let data_dir_owned = data_dir.map(|p| p.to_path_buf());

    let (engine_used, mut lines) = if requested_engine == "http"
        || (requested_engine == "auto" && http_ready)
    {
        match http_provider::recognize_via_http(cfg, raw_b64, img_w, img_h).await {
            Ok(http_lines) => (format!("http:{}", cfg.http_preset.trim()), http_lines),
            Err(http_err) => {
                if requested_engine == "http" {
                    return Err(http_err);
                }
                warnings.push(format!("外部 OCR 不可用，已自动回退本机引擎（{}）", http_err));
                let (native_name, native_lines, mut native_warns) = run_native_ocr(
                    cfg,
                    image_bytes,
                    img_w,
                    img_h,
                    preferred_lang,
                    data_dir_owned,
                    true,
                )
                .await?;
                warnings.append(&mut native_warns);
                (native_name, native_lines)
            }
        }
    } else {
        let prefer_wechat = requested_engine != "native";
        let (native_name, native_lines, mut native_warns) = run_native_ocr(
            cfg,
            image_bytes,
            img_w,
            img_h,
            preferred_lang,
            data_dir_owned,
            prefer_wechat,
        )
        .await?;
        warnings.append(&mut native_warns);
        (native_name, native_lines)
    };

    let full_text = assemble_full_text(&mut lines);
    let avg_confidence = if lines.is_empty() {
        0.0
    } else {
        lines.iter().map(|l| l.confidence).sum::<f32>() / (lines.len() as f32)
    };

    Ok(OcrResult {
        engine_used,
        full_text,
        lines,
        duration_ms: started.elapsed().as_millis() as u64,
        avg_confidence,
        warnings,
    })
}

pub async fn test_http_ocr(cfg: &OcrConfig) -> Result<String, String> {
    if cfg.http_url.trim().is_empty() {
        return Err("请先填写外部 OCR 接口地址".to_string());
    }
    // Minimal valid 1x1 white PNG (67 bytes) to check connectivity & protocol parsing without heavy payloads.
    const TINY_PNG_B64: &str =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==";
    let lines = http_provider::recognize_via_http(cfg, TINY_PNG_B64, 1.0, 1.0).await?;
    Ok(format!(
        "连接成功（{}，返回 {} 行）",
        cfg.http_preset.trim(),
        lines.len()
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::OcrBox;

    #[test]
    fn cleans_windows_cjk_spaces_only() {
        assert_eq!(clean_cjk_line_text("山 川 湖 海"), "山川湖海");
        assert_eq!(clean_cjk_line_text("Design  2026  设 计 之 美"), "Design 2026 设计之美");
        assert_eq!(clean_cjk_line_text("Hello World 123"), "Hello World 123");
        assert_eq!(clean_cjk_line_text("字 体 ， 排 版 ！"), "字体，排版！");
        assert_eq!(clean_cjk_line_text("R2 同步 ， API ： 17890"), "R2 同步，API：17890");
    }

    #[test]
    fn probes_png_dimensions() {
        let tiny_png = base64::engine::general_purpose::STANDARD
            .decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==")
            .unwrap();
        assert_eq!(probe_image_dimensions(&tiny_png), Some((1, 1)));
    }

    #[test]
    fn sorts_horizontal_lines_top_to_bottom() {
        let mut lines = vec![
            OcrLine {
                text: "第二行".into(),
                box_rect: OcrBox { x: 0.1, y: 0.5, w: 0.4, h: 0.15 },
                confidence: 0.9,
                angle_deg: None,
                chars: vec![],
            },
            OcrLine {
                text: "第一行".into(),
                box_rect: OcrBox { x: 0.1, y: 0.1, w: 0.4, h: 0.15 },
                confidence: 0.9,
                angle_deg: None,
                chars: vec![],
            },
        ];
        assert_eq!(assemble_full_text(&mut lines), "第一行\n第二行");
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_ocr_lists_languages() {
        // Headless Windows Server CI runners (e.g. GitHub Actions windows-latest) lack full
        // Desktop Experience WinRT OCR components and can fault with STATUS_ACCESS_VIOLATION.
        if std::env::var_os("CI").is_some() {
            return;
        }
        let langs = windows_ocr::available_languages();
        println!("Detected Windows OCR languages: {:?}", langs);
        // Simply ensure calling WinRT does not panic.
        assert!(langs.len() < 100);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_ocr_recognizes_real_chinese_screenshot() {
        if std::env::var_os("CI").is_some() {
            return;
        }
        let img_path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("docs")
            .join("screenshots")
            .join("zh")
            .join("main-dark.png");
        if !img_path.is_file() || windows_ocr::available_languages().is_empty() {
            return;
        }
        let bytes = std::fs::read(&img_path).expect("read screenshot");
        let started = Instant::now();
        let (mut lines, warnings) =
            windows_ocr::recognize_bytes(&bytes, Some("zh-Hans")).expect("windows ocr");
        let full = assemble_full_text(&mut lines);
        println!(
            "Real screenshot OCR finished in {}ms, lines={}, chars={}, warnings={:?}\nPreview: {}",
            started.elapsed().as_millis(),
            lines.len(),
            lines.iter().map(|l| l.chars.len()).sum::<usize>(),
            warnings,
            full.chars().take(160).collect::<String>()
        );
        assert!(!lines.is_empty(), "expected recognized lines from zh screenshot");
        assert!(
            lines.iter().all(|l| l.box_rect.w > 0.0 && l.box_rect.h > 0.0 && l.box_rect.x <= 1.0 && l.box_rect.y <= 1.0),
            "expected valid normalized line boxes"
        );
        assert!(
            lines.iter().any(|l| !l.chars.is_empty()),
            "expected character boxes"
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn wechat_ocr_live_recognizes_screenshot_and_calligraphy_when_installed() {
        let detected = wechat_ocr::detect_wechat_ocr("", None);
        println!("Detected local WeChatOCR: {:?}", detected);
        let Some(found) = detected else {
            return;
        };
        let img_path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("docs")
            .join("screenshots")
            .join("zh")
            .join("main-dark.png");
        if img_path.is_file() {
            let bytes = std::fs::read(&img_path).expect("read screenshot");
            let (w, h) = probe_image_dimensions(&bytes).unwrap_or((1, 1));
            let started = Instant::now();
            let (engine_id, mut lines) = wechat_ocr::recognize_bytes(
                &bytes,
                w as f32,
                h as f32,
                "",
                None,
            )
            .expect("wechat ocr on screenshot");
            let full = assemble_full_text(&mut lines);
            println!(
                "WeChatOCR ({}, {}) finished in {}ms, lines={}, chars={}\nPreview: {}",
                engine_id,
                found.label,
                started.elapsed().as_millis(),
                lines.len(),
                lines.iter().map(|l| l.chars.len()).sum::<usize>(),
                full.chars().take(180).collect::<String>()
            );
            assert!(!lines.is_empty(), "WeChatOCR should extract text lines");
        }
        if let Ok(extra) = std::env::var("SHIBAFONT_TEST_OCR_IMAGE") {
            let extra_path = std::path::Path::new(&extra);
            if extra_path.is_file() {
                let bytes = std::fs::read(extra_path).expect("read extra image");
                let (w, h) = probe_image_dimensions(&bytes).unwrap_or((1, 1));
                let started = Instant::now();
                let (_, mut lines) = wechat_ocr::recognize_bytes(
                    &bytes,
                    w as f32,
                    h as f32,
                    "",
                    None,
                )
                .expect("wechat ocr on extra image");
                let full = assemble_full_text(&mut lines);
                println!(
                    "WeChatOCR EXTRA ({}) in {}ms -> [{}] chars={:?}",
                    extra_path.display(),
                    started.elapsed().as_millis(),
                    full,
                    lines.iter().flat_map(|l| l.chars.iter().map(|c| format!("{}({:.2},{:.2},{:.2}x{:.2})", c.ch, c.x, c.y, c.w, c.h))).collect::<Vec<_>>()
                );
            }
        }
    }
}
