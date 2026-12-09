use crate::models::{OcrBox, OcrConfig, OcrLine};
use serde_json::Value;
use std::time::Duration;

fn build_request_payload(preset: &str, raw_base64: &str) -> Value {
    match preset.trim().to_ascii_lowercase().as_str() {
        "umi_ocr" => serde_json::json!({
            "base64": raw_base64,
            "options": {
                "data.format": "dict"
            }
        }),
        "wxocr" => serde_json::json!({
            "image": raw_base64
        }),
        _ => serde_json::json!({
            "image": raw_base64,
            "base64": raw_base64
        }),
    }
}

fn normalize_quad_or_rect(
    item: &Value,
    img_w: f32,
    img_h: f32,
) -> Option<OcrBox> {
    let w_norm = img_w.max(1.0);
    let h_norm = img_h.max(1.0);

    // Format 1: 4-point polygon `box: [[x1,y1],[x2,y2],[x3,y3],[x4,y4]]` (wxocr / Umi-OCR / RapidOCR)
    if let Some(arr) = item.get("box").or_else(|| item.get("bbox")).and_then(Value::as_array) {
        if arr.len() >= 4 && arr[0].is_array() {
            let mut min_x = f32::INFINITY;
            let mut min_y = f32::INFINITY;
            let mut max_x = f32::NEG_INFINITY;
            let mut max_y = f32::NEG_INFINITY;
            for pt in arr {
                if let Some(coords) = pt.as_array() {
                    if coords.len() >= 2 {
                        let px = coords[0].as_f64().unwrap_or(0.0) as f32;
                        let py = coords[1].as_f64().unwrap_or(0.0) as f32;
                        if px < min_x { min_x = px; }
                        if py < min_y { min_y = py; }
                        if px > max_x { max_x = px; }
                        if py > max_y { max_y = py; }
                    }
                }
            }
            if min_x.is_finite() && max_x > min_x && max_y > min_y {
                let already_norm = max_x <= 1.05 && max_y <= 1.05;
                let (dx, dy) = if already_norm { (1.0, 1.0) } else { (w_norm, h_norm) };
                return Some(OcrBox {
                    x: (min_x / dx).clamp(0.0, 1.0),
                    y: (min_y / dy).clamp(0.0, 1.0),
                    w: ((max_x - min_x) / dx).clamp(0.0, 1.0),
                    h: ((max_y - min_y) / dy).clamp(0.0, 1.0),
                });
            }
        } else if arr.len() == 4 && arr.iter().all(|v| v.is_number()) {
            // Format 2: `[x1, y1, x2, y2]`
            let x1 = arr[0].as_f64().unwrap_or(0.0) as f32;
            let y1 = arr[1].as_f64().unwrap_or(0.0) as f32;
            let x2 = arr[2].as_f64().unwrap_or(0.0) as f32;
            let y2 = arr[3].as_f64().unwrap_or(0.0) as f32;
            if x2 > x1 && y2 > y1 {
                let already_norm = x2 <= 1.05 && y2 <= 1.05;
                let (dx, dy) = if already_norm { (1.0, 1.0) } else { (w_norm, h_norm) };
                return Some(OcrBox {
                    x: (x1 / dx).clamp(0.0, 1.0),
                    y: (y1 / dy).clamp(0.0, 1.0),
                    w: ((x2 - x1) / dx).clamp(0.0, 1.0),
                    h: ((y2 - y1) / dy).clamp(0.0, 1.0),
                });
            }
        }
    }

    // Format 3: `location: { left, top, right, bottom }` or `{ left, top, width, height }` (wechat-ocr wrappers)
    if let Some(loc) = item.get("location").or_else(|| item.get("pos")).or_else(|| item.get("rect")).and_then(Value::as_object) {
        let left = loc.get("left").or_else(|| loc.get("x")).and_then(Value::as_f64).map(|v| v as f32)?;
        let top = loc.get("top").or_else(|| loc.get("y")).and_then(Value::as_f64).map(|v| v as f32)?;
        let (bw, bh) = if let (Some(r), Some(b)) = (
            loc.get("right").and_then(Value::as_f64).map(|v| v as f32),
            loc.get("bottom").and_then(Value::as_f64).map(|v| v as f32),
        ) {
            (r - left, b - top)
        } else {
            (
                loc.get("width").or_else(|| loc.get("w")).and_then(Value::as_f64).unwrap_or(0.0) as f32,
                loc.get("height").or_else(|| loc.get("h")).and_then(Value::as_f64).unwrap_or(0.0) as f32,
            )
        };
        if bw > 0.0 && bh > 0.0 {
            let already_norm = (left + bw) <= 1.05 && (top + bh) <= 1.05;
            let (dx, dy) = if already_norm { (1.0, 1.0) } else { (w_norm, h_norm) };
            return Some(OcrBox {
                x: (left / dx).clamp(0.0, 1.0),
                y: (top / dy).clamp(0.0, 1.0),
                w: (bw / dx).clamp(0.0, 1.0),
                h: (bh / dy).clamp(0.0, 1.0),
            });
        }
    }

    None
}

pub(crate) fn parse_http_ocr_json(
    body: &str,
    img_w: f32,
    img_h: f32,
) -> Result<Vec<OcrLine>, String> {
    let val: Value = serde_json::from_str(body)
        .map_err(|e| format!("外部 OCR 返回非合法 JSON: {}", e))?;

    // Umi-OCR convention: code 101 means "no text detected" (valid empty result).
    if let Some(code) = val.get("code").and_then(Value::as_i64) {
        if code == 101 {
            return Ok(Vec::new());
        }
        // Fail fast if an explicit error code + string message is returned and no data array exists.
        if code != 0 && code != 100 && code != 200 && val.get("data").and_then(Value::as_array).is_none() {
            let msg = val
                .get("message")
                .or_else(|| val.get("msg"))
                .or_else(|| val.get("data"))
                .and_then(Value::as_str)
                .unwrap_or("外部 OCR 返回错误状态");
            return Err(format!("外部 OCR 错误 (code={}): {}", code, msg));
        }
    }

    // Extract array of text entries across wxocr / wechat-ocr / Umi-OCR / RapidOCR / custom formats.
    let items: Option<&Vec<Value>> = val
        .get("data")
        .and_then(Value::as_array)
        .or_else(|| {
            val.get("data")
                .and_then(|d| d.get("ocrResult").or_else(|| d.get("results")).or_else(|| d.get("lines")))
                .and_then(Value::as_array)
        })
        .or_else(|| val.get("ocrResult").and_then(Value::as_array))
        .or_else(|| val.get("results").and_then(Value::as_array))
        .or_else(|| val.get("lines").and_then(Value::as_array))
        .or_else(|| val.as_array());

    let mut lines = Vec::new();
    if let Some(arr) = items {
        for item in arr {
            let raw_text = item
                .get("text")
                .or_else(|| item.get("words"))
                .or_else(|| item.get("content"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            let cleaned = super::clean_cjk_line_text(raw_text);
            if cleaned.is_empty() {
                continue;
            }
            let score = item
                .get("score")
                .or_else(|| item.get("confidence"))
                .or_else(|| item.get("rate"))
                .and_then(Value::as_f64)
                .map(|v| v as f32)
                .unwrap_or(0.92)
                .clamp(0.0, 1.0);

            let box_rect = normalize_quad_or_rect(item, img_w, img_h).unwrap_or(OcrBox {
                x: 0.0,
                y: 0.0,
                w: 0.0,
                h: 0.0,
            });

            lines.push(OcrLine {
                text: cleaned,
                box_rect,
                confidence: score,
                angle_deg: None,
                chars: Vec::new(),
            });
        }
        return Ok(lines);
    }

    // Fallback: plain text response `{ "text": "..." }` or `{ "data": "..." }`
    if let Some(plain) = val
        .get("text")
        .or_else(|| val.get("data"))
        .and_then(Value::as_str)
    {
        for raw_line in plain.lines() {
            let cleaned = super::clean_cjk_line_text(raw_line);
            if !cleaned.is_empty() {
                lines.push(OcrLine {
                    text: cleaned,
                    box_rect: OcrBox {
                        x: 0.0,
                        y: 0.0,
                        w: 0.0,
                        h: 0.0,
                    },
                    confidence: 0.9,
                    angle_deg: None,
                    chars: Vec::new(),
                });
            }
        }
        return Ok(lines);
    }

    Ok(lines)
}

pub async fn recognize_via_http(
    cfg: &OcrConfig,
    raw_base64: &str,
    img_w: f32,
    img_h: f32,
) -> Result<Vec<OcrLine>, String> {
    let url = cfg.http_url.trim();
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("外部 OCR 接口地址必须以 http:// 或 https:// 开头".to_string());
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|e| format!("初始化 HTTP 客户端失败: {}", e))?;

    let payload = build_request_payload(&cfg.http_preset, raw_base64);
    let mut req = client
        .post(url)
        .header("Content-Type", "application/json")
        .json(&payload);

    let token = cfg.http_token.trim();
    if !token.is_empty() {
        req = req.header("Authorization", format!("Bearer {}", token));
    }

    let resp = req
        .send()
        .await
        .map_err(|e| format!("无法连接外部 OCR 接口 ({}): {}", url, e))?;

    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        let snippet: String = body.chars().take(160).collect();
        return Err(format!("外部 OCR 返回 HTTP {}: {}", status.as_u16(), snippet));
    }

    parse_http_ocr_json(&body, img_w, img_h)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_wxocr_quad_boxes() {
        let sample = r#"{
            "code": 0,
            "message": "success",
            "data": [
                {
                    "text": "山川湖海",
                    "box": [[100, 50], [300, 50], [300, 110], [100, 110]]
                }
            ]
        }"#;
        let lines = parse_http_ocr_json(sample, 400.0, 200.0).unwrap();
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].text, "山川湖海");
        assert!((lines[0].box_rect.x - 0.25).abs() < 1e-4);
        assert!((lines[0].box_rect.y - 0.25).abs() < 1e-4);
        assert!((lines[0].box_rect.w - 0.50).abs() < 1e-4);
        assert!((lines[0].box_rect.h - 0.30).abs() < 1e-4);
    }

    #[test]
    fn parses_wechat_ocr_location_format() {
        let sample = r#"{
            "ocrResult": [
                {
                    "text": "Design 2026",
                    "location": { "left": 20, "top": 10, "right": 220, "bottom": 60 },
                    "rate": 0.96
                }
            ]
        }"#;
        let lines = parse_http_ocr_json(sample, 400.0, 200.0).unwrap();
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].text, "Design 2026");
        assert!((lines[0].box_rect.w - 0.50).abs() < 1e-4);
        assert!((lines[0].confidence - 0.96).abs() < 1e-4);
    }

    #[test]
    fn handles_umi_ocr_empty_code_101() {
        let sample = r#"{"code": 101, "data": "No text found in image."}"#;
        let lines = parse_http_ocr_json(sample, 300.0, 100.0).unwrap();
        assert!(lines.is_empty());
    }
}
