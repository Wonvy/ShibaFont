#![cfg(target_os = "macos")]

use crate::models::{OcrBox, OcrCharBox, OcrLine};
use serde::Deserialize;
use std::ffi::{CStr, CString};
use std::os::raw::c_char;

extern "C" {
    fn shibafont_macos_vision_ocr(
        bytes: *const u8,
        len: usize,
        langs_csv: *const c_char,
    ) -> *mut c_char;
    fn shibafont_macos_vision_free(ptr: *mut c_char);
}

#[derive(Debug, Deserialize)]
struct VisionCharPayload {
    ch: String,
    x: f32,
    y: f32,
    w: f32,
    h: f32,
    confidence: f32,
}

#[derive(Debug, Deserialize)]
struct VisionLinePayload {
    text: String,
    x: f32,
    y: f32,
    w: f32,
    h: f32,
    confidence: f32,
    #[serde(default)]
    chars: Vec<VisionCharPayload>,
}

#[derive(Debug, Deserialize)]
struct VisionResponsePayload {
    ok: bool,
    error: Option<String>,
    #[serde(default)]
    lines: Vec<VisionLinePayload>,
}

pub fn available_languages() -> Vec<String> {
    vec![
        "zh-Hans".to_string(),
        "zh-Hant".to_string(),
        "en-US".to_string(),
        "ja-JP".to_string(),
        "ko-KR".to_string(),
    ]
}

pub fn recognize_bytes(
    image_bytes: &[u8],
    preferred_lang: Option<&str>,
) -> Result<(Vec<OcrLine>, Vec<String>), String> {
    let csv = preferred_lang
        .map(|s| s.trim())
        .filter(|s| !s.is_empty() && *s != "auto")
        .map(|s| format!("{},zh-Hans,zh-Hant,en-US,ja-JP,ko-KR", s))
        .unwrap_or_else(|| "zh-Hans,zh-Hant,en-US,ja-JP,ko-KR".to_string());

    let c_langs = CString::new(csv).map_err(|e| format!("Invalid language hint: {}", e))?;

    let raw_ptr = unsafe {
        shibafont_macos_vision_ocr(image_bytes.as_ptr(), image_bytes.len(), c_langs.as_ptr())
    };
    if raw_ptr.is_null() {
        return Err("macOS Vision OCR returned null response".to_string());
    }

    let json_str = unsafe {
        let s = CStr::from_ptr(raw_ptr).to_string_lossy().into_owned();
        shibafont_macos_vision_free(raw_ptr);
        s
    };

    let parsed: VisionResponsePayload = serde_json::from_str(&json_str)
        .map_err(|e| format!("Failed to parse macOS Vision OCR response: {}", e))?;

    if !parsed.ok {
        return Err(parsed
            .error
            .unwrap_or_else(|| "macOS Vision OCR failed".to_string()));
    }

    let mut lines = Vec::with_capacity(parsed.lines.len());
    for item in parsed.lines {
        let cleaned = super::clean_cjk_line_text(&item.text);
        if cleaned.is_empty() {
            continue;
        }
        let chars = item
            .chars
            .into_iter()
            .filter(|c| !c.ch.trim().is_empty() && c.w > 0.0 && c.h > 0.0)
            .map(|c| OcrCharBox {
                ch: c.ch,
                x: c.x.clamp(0.0, 1.0),
                y: c.y.clamp(0.0, 1.0),
                w: c.w.clamp(0.0, 1.0),
                h: c.h.clamp(0.0, 1.0),
                confidence: c.confidence.clamp(0.0, 1.0),
            })
            .collect::<Vec<_>>();

        lines.push(OcrLine {
            text: cleaned,
            box_rect: OcrBox {
                x: item.x.clamp(0.0, 1.0),
                y: item.y.clamp(0.0, 1.0),
                w: item.w.clamp(0.0, 1.0),
                h: item.h.clamp(0.0, 1.0),
            },
            confidence: item.confidence.clamp(0.0, 1.0),
            angle_deg: None,
            chars,
        });
    }

    Ok((lines, Vec::new()))
}
