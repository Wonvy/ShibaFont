#![cfg(target_os = "windows")]

use crate::models::{OcrBox, OcrCharBox, OcrLine};
use std::sync::{mpsc, OnceLock};
use windows::core::HSTRING;
use windows::Globalization::Language;
use windows::Graphics::Imaging::{
    BitmapAlphaMode, BitmapDecoder, BitmapPixelFormat, BitmapTransform, ColorManagementMode,
    ExifOrientationMode, SoftwareBitmap,
};
use windows::Media::Ocr::OcrEngine;
use windows::Storage::Streams::{DataWriter, InMemoryRandomAccessStream};
use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};

enum WinRtOcrJob {
    AvailableLanguages(mpsc::Sender<Vec<String>>),
    RecognizeBytes {
        image_bytes: Vec<u8>,
        preferred_lang: Option<String>,
        reply: mpsc::Sender<Result<(Vec<OcrLine>, Vec<String>), String>>,
    },
}

/// Runs all Windows.Media.Ocr WinRT calls on a single dedicated MTA thread that stays alive for
/// the process lifetime. This prevents two real Windows crashes:
/// 1) Calling `CoUninitialize` (or letting the last MTA thread exit) tears down the COM MTA and
///    unmaps WinRT DLLs while `windows-rs`'s process-wide static `FactoryCache` still holds raw
///    `IActivationFactory` pointers, causing `0xc0000005` (`STATUS_ACCESS_VIOLATION`).
/// 2) Calling WinRT `OcrEngine` from an STA UI thread or concurrently from multiple worker threads
///    can trigger COM apartment mismatch / activation races.
fn winrt_ocr_tx() -> &'static mpsc::Sender<WinRtOcrJob> {
    static TX: OnceLock<mpsc::Sender<WinRtOcrJob>> = OnceLock::new();
    TX.get_or_init(|| {
        let (tx, rx) = mpsc::channel::<WinRtOcrJob>();
        let _ = std::thread::Builder::new()
            .name("shibafont-winrt-ocr".to_string())
            .spawn(move || {
                unsafe {
                    let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
                }
                while let Ok(job) = rx.recv() {
                    match job {
                        WinRtOcrJob::AvailableLanguages(reply) => {
                            let _ = reply.send(query_available_languages_on_mta());
                        }
                        WinRtOcrJob::RecognizeBytes {
                            image_bytes,
                            preferred_lang,
                            reply,
                        } => {
                            let _ = reply.send(recognize_bytes_on_mta(
                                &image_bytes,
                                preferred_lang.as_deref(),
                            ));
                        }
                    }
                }
            });
        tx
    })
}

fn query_available_languages_on_mta() -> Vec<String> {
    let Ok(langs) = OcrEngine::AvailableRecognizerLanguages() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let count = langs.Size().unwrap_or(0);
    for idx in 0..count {
        if let Ok(lang) = langs.GetAt(idx) {
            if let Ok(tag) = lang.LanguageTag() {
                let s = tag.to_string_lossy();
                if !s.is_empty() {
                    out.push(s);
                }
            }
        }
    }
    out
}

pub fn available_languages() -> Vec<String> {
    let (reply_tx, reply_rx) = mpsc::channel();
    if winrt_ocr_tx()
        .send(WinRtOcrJob::AvailableLanguages(reply_tx))
        .is_err()
    {
        return Vec::new();
    }
    reply_rx.recv().unwrap_or_default()
}

fn select_best_language(
    available: &[String],
    preferred_lang: Option<&str>,
) -> Option<String> {
    if available.is_empty() {
        return None;
    }

    let find_prefix = |prefixes: &[&str]| -> Option<String> {
        for p in prefixes {
            let p_lower = p.to_ascii_lowercase();
            if let Some(hit) = available
                .iter()
                .find(|tag| tag.to_ascii_lowercase().starts_with(&p_lower))
            {
                return Some(hit.clone());
            }
        }
        None
    };

    if let Some(pref) = preferred_lang.map(str::trim).filter(|s| !s.is_empty() && *s != "auto") {
        let lower = pref.to_ascii_lowercase();
        let candidates: Vec<&str> = match lower.as_str() {
            "zh-hans" | "zh-cn" | "zh" => vec!["zh-hans", "zh-cn", "zh-sg", "zh"],
            "zh-hant" | "zh-tw" | "zh-hk" => vec!["zh-hant", "zh-tw", "zh-hk", "zh"],
            _ => vec![pref],
        };
        if let Some(hit) = find_prefix(&candidates) {
            return Some(hit);
        }
    }

    // Default priority for Chinese/design typography: Simplified Chinese (also handles English/digits),
    // then Traditional Chinese, Japanese, Korean, English, then any available pack.
    find_prefix(&[
        "zh-hans", "zh-cn", "zh-sg", "zh-hant", "zh-tw", "zh-hk", "ja", "ko", "en-us", "en",
    ])
    .or_else(|| available.first().cloned())
}

fn decode_bitmap_for_ocr(image_bytes: &[u8]) -> Result<(SoftwareBitmap, f32, f32), String> {
    let stream = InMemoryRandomAccessStream::new()
        .map_err(|e| format!("创建内存图像流失败: {}", e))?;
    let writer = DataWriter::CreateDataWriter(&stream)
        .map_err(|e| format!("初始化图像写入器失败: {}", e))?;
    writer
        .WriteBytes(image_bytes)
        .map_err(|e| format!("写入图像字节失败: {}", e))?;
    writer
        .StoreAsync()
        .map_err(|e| format!("提交图像缓冲区失败: {}", e))?
        .join()
        .map_err(|e| format!("等待图像缓冲区写入失败: {}", e))?;
    writer
        .FlushAsync()
        .map_err(|e| format!("刷新图像缓冲区失败: {}", e))?
        .join()
        .map_err(|e| format!("等待图像缓冲区刷新失败: {}", e))?;
    let _ = writer.DetachStream();
    stream
        .Seek(0)
        .map_err(|e| format!("重置图像流位置失败: {}", e))?;

    let decoder = BitmapDecoder::CreateAsync(&stream)
        .map_err(|e| format!("初始化 Windows 图像解码器失败: {}", e))?
        .join()
        .map_err(|e| format!("无法解码该图片格式: {}", e))?;

    let raw_w = decoder.PixelWidth().unwrap_or(0);
    let raw_h = decoder.PixelHeight().unwrap_or(0);
    if raw_w == 0 || raw_h == 0 {
        return Err("图片尺寸无效".to_string());
    }

    let max_dim = OcrEngine::MaxImageDimension().unwrap_or(2600).max(512);
    let bitmap = if raw_w > max_dim || raw_h > max_dim {
        let scale = (max_dim as f64) / (raw_w.max(raw_h) as f64);
        let scaled_w = ((raw_w as f64) * scale).round().max(1.0) as u32;
        let scaled_h = ((raw_h as f64) * scale).round().max(1.0) as u32;
        let transform = BitmapTransform::new()
            .map_err(|e| format!("创建缩放变换失败: {}", e))?;
        let _ = transform.SetScaledWidth(scaled_w);
        let _ = transform.SetScaledHeight(scaled_h);
        decoder
            .GetSoftwareBitmapTransformedAsync(
                BitmapPixelFormat::Bgra8,
                BitmapAlphaMode::Premultiplied,
                &transform,
                ExifOrientationMode::RespectExifOrientation,
                ColorManagementMode::DoNotColorManage,
            )
            .map_err(|e| format!("缩放解码图片失败: {}", e))?
            .join()
            .map_err(|e| format!("等待缩放解码失败: {}", e))?
    } else {
        decoder
            .GetSoftwareBitmapAsync()
            .map_err(|e| format!("解码 SoftwareBitmap 失败: {}", e))?
            .join()
            .map_err(|e| format!("等待 SoftwareBitmap 解码失败: {}", e))?
    };

    let w = bitmap.PixelWidth().unwrap_or(raw_w as i32).max(1) as f32;
    let h = bitmap.PixelHeight().unwrap_or(raw_h as i32).max(1) as f32;
    Ok((bitmap, w, h))
}

pub fn recognize_bytes(
    image_bytes: &[u8],
    preferred_lang: Option<&str>,
) -> Result<(Vec<OcrLine>, Vec<String>), String> {
    let (reply_tx, reply_rx) = mpsc::channel();
    winrt_ocr_tx()
        .send(WinRtOcrJob::RecognizeBytes {
            image_bytes: image_bytes.to_vec(),
            preferred_lang: preferred_lang.map(|s| s.to_string()),
            reply: reply_tx,
        })
        .map_err(|_| "Windows OCR 工作线程不可用".to_string())?;
    reply_rx
        .recv()
        .map_err(|_| "Windows OCR 工作线程异常退出".to_string())?
}

fn recognize_bytes_on_mta(
    image_bytes: &[u8],
    preferred_lang: Option<&str>,
) -> Result<(Vec<OcrLine>, Vec<String>), String> {
    let available = query_available_languages_on_mta();
    if available.is_empty() {
        return Err("当前 Windows 系统未安装可用的 OCR 语言包".to_string());
    }

    let mut warnings = Vec::new();
    let selected_tag = select_best_language(&available, preferred_lang);
    let has_chinese = available
        .iter()
        .any(|t| t.to_ascii_lowercase().starts_with("zh"));

    let engine = if let Some(ref tag) = selected_tag {
        let lang = Language::CreateLanguage(&HSTRING::from(tag.as_str()))
            .map_err(|e| format!("创建 OCR 语言 {} 失败: {}", tag, e))?;
        match OcrEngine::TryCreateFromLanguage(&lang) {
            Ok(eng) => eng,
            Err(_) => OcrEngine::TryCreateFromUserProfileLanguages()
                .map_err(|e| format!("初始化 Windows OCR 引擎失败: {}", e))?,
        }
    } else {
        OcrEngine::TryCreateFromUserProfileLanguages()
            .map_err(|e| format!("初始化 Windows OCR 引擎失败: {}", e))?
    };

    if !has_chinese {
        let active_tag = selected_tag.as_deref().unwrap_or("system");
        warnings.push(format!(
            "Windows 未检测到中文 OCR 语言包（当前使用 {}），识别中文时建议在「Windows 设置 → 时间和语言 → 语言」中安装中文包。",
            active_tag
        ));
    }

    let (bitmap, img_w, img_h) = decode_bitmap_for_ocr(image_bytes)?;
    let ocr_res = engine
        .RecognizeAsync(&bitmap)
        .map_err(|e| format!("启动 Windows OCR 识别失败: {}", e))?
        .join()
        .map_err(|e| format!("Windows OCR 识别执行失败: {}", e))?;

    let angle_deg = ocr_res.TextAngle().ok().and_then(|v| v.GetDouble().ok()).map(|d| d as f32);

    let win_lines = ocr_res
        .Lines()
        .map_err(|e| format!("读取 OCR 文本行失败: {}", e))?;
    let line_count = win_lines.Size().unwrap_or(0);
    let mut lines = Vec::with_capacity(line_count as usize);

    for li in 0..line_count {
        let Ok(wline) = win_lines.GetAt(li) else {
            continue;
        };
        let raw_text = wline
            .Text()
            .map(|h| h.to_string_lossy())
            .unwrap_or_default();
        let cleaned = super::clean_cjk_line_text(&raw_text);
        if cleaned.is_empty() {
            continue;
        }

        let mut min_x = f32::INFINITY;
        let mut min_y = f32::INFINITY;
        let mut max_x = f32::NEG_INFINITY;
        let mut max_y = f32::NEG_INFINITY;
        let mut chars = Vec::new();

        if let Ok(words) = wline.Words() {
            let word_count = words.Size().unwrap_or(0);
            for wi in 0..word_count {
                let Ok(word) = words.GetAt(wi) else {
                    continue;
                };
                let wtext = word
                    .Text()
                    .map(|h| h.to_string_lossy())
                    .unwrap_or_default();
                let Ok(rect) = word.BoundingRect() else {
                    continue;
                };
                let x = (rect.X / img_w).clamp(0.0, 1.0);
                let y = (rect.Y / img_h).clamp(0.0, 1.0);
                let w = (rect.Width / img_w).clamp(0.0, 1.0);
                let h = (rect.Height / img_h).clamp(0.0, 1.0);
                if w <= 0.0 || h <= 0.0 {
                    continue;
                }
                if x < min_x {
                    min_x = x;
                }
                if y < min_y {
                    min_y = y;
                }
                if x + w > max_x {
                    max_x = x + w;
                }
                if y + h > max_y {
                    max_y = y + h;
                }

                let non_ws: Vec<char> = wtext.chars().filter(|c| !c.is_whitespace()).collect();
                if non_ws.is_empty() {
                    continue;
                }
                if non_ws.len() == 1 {
                    chars.push(OcrCharBox {
                        ch: non_ws[0].to_string(),
                        x,
                        y,
                        w,
                        h,
                        confidence: 0.9,
                    });
                } else {
                    // Multi-char Latin/digit word: slice proportionally so hybrid pixel refiner can tighten cleanly.
                    let step = w / (non_ws.len() as f32);
                    for (ci, ch) in non_ws.into_iter().enumerate() {
                        chars.push(OcrCharBox {
                            ch: ch.to_string(),
                            x: (x + step * (ci as f32)).clamp(0.0, 1.0),
                            y,
                            w: step.clamp(0.0, 1.0),
                            h,
                            confidence: 0.85,
                        });
                    }
                }
            }
        }

        if !min_x.is_finite() || !min_y.is_finite() || max_x <= min_x || max_y <= min_y {
            continue;
        }

        lines.push(OcrLine {
            text: cleaned,
            box_rect: OcrBox {
                x: min_x.clamp(0.0, 1.0),
                y: min_y.clamp(0.0, 1.0),
                w: (max_x - min_x).clamp(0.0, 1.0),
                h: (max_y - min_y).clamp(0.0, 1.0),
            },
            confidence: 0.9,
            angle_deg,
            chars,
        });
    }

    Ok((lines, warnings))
}
