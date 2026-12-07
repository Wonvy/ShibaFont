use crate::db::Database;
use crate::font_subset::BASE_PREVIEW_CHARS;
use crate::license_reference::ensure_download_allowed;
use crate::models::{
    AppSettings, FontImageMatchCandidate, FontImageMatchReport, FontImageMatchRequest, FontRecord,
    GlyphOverlaySvg, GlyphQuerySample,
};
use crate::r2_sync;
use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;
use std::path::Path;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::sync::Semaphore;
use ttf_parser::{fonts_in_collection, name_id, Face, OutlineBuilder};

const CANONICAL_SIZE: usize = 64;
const DEFAULT_LIMIT: usize = 40;
const DEFAULT_MAX_LOCAL_CANDIDATES: usize = 2000;
const DEFAULT_MAX_CLOUD_PREVIEW_FETCHES: usize = 12;
const CLOUD_PREVIEW_STAGE_TIMEOUT_MS: u64 = 3000;
const MAX_DEEP_CLOUD_VERIFICATIONS: usize = 8;
const CLOUD_FETCH_CONCURRENCY: usize = 8;
const GLYPH_CACHE_MAX_ENTRIES: usize = 6000;
const LIVE_PARTIAL_TOP_K: usize = 24;
const LIVE_EMIT_INTERVAL_MS: u64 = 220;
const DIST_INF: f32 = 1.0e9;
const GRAD_QUANT_SCALE: f32 = 31.5;
const TSDF_QUANT_SCALE: f32 = 16.0;
const DIST_QUANT_SCALE: f32 = 10.0;

fn raster_pad_for_size(size: usize) -> f32 {
    ((size as f32) * 0.0625).round().max(2.0)
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageMatchProgressEvent {
    pub phase: String, // "preparing" | "local" | "cloud" | "done"
    pub current: usize,
    pub total: usize,
    pub matched: usize,
    pub current_item: String,
    pub elapsed_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub partial_results: Option<Vec<FontImageMatchCandidate>>,
}

struct LiveTopK {
    items: Vec<FontImageMatchCandidate>,
    dirty: bool,
}

impl LiveTopK {
    fn new() -> Self {
        Self {
            items: Vec::with_capacity(LIVE_PARTIAL_TOP_K + 1),
            dirty: false,
        }
    }

    fn push(&mut self, cand: FontImageMatchCandidate) {
        if self.items.len() >= LIVE_PARTIAL_TOP_K {
            if let Some(last) = self.items.last() {
                if cand.score < last.score {
                    return;
                }
            }
        }
        let sha = cand.font.file_sha256.trim().to_ascii_lowercase();
        let ps = cand.font.postscript_name.trim().to_ascii_lowercase();
        let ps_key = if !ps.is_empty() && !ps.contains('?') {
            Some(format!(
                "{}|{}",
                ps,
                cand.font.subfamily.trim().to_ascii_lowercase()
            ))
        } else {
            None
        };

        if let Some(existing_idx) = self.items.iter().position(|e| {
            if !sha.is_empty() && e.font.file_sha256.trim().eq_ignore_ascii_case(&sha) {
                return true;
            }
            if let Some(ref pk) = ps_key {
                let eps = e.font.postscript_name.trim().to_ascii_lowercase();
                if !eps.is_empty() && !eps.contains('?') {
                    let epk = format!(
                        "{}|{}",
                        eps,
                        e.font.subfamily.trim().to_ascii_lowercase()
                    );
                    if &epk == pk {
                        return true;
                    }
                }
            }
            false
        }) {
            let existing = &self.items[existing_idx];
            let better = cand.score > existing.score
                || (cand.score == existing.score
                    && source_priority_rank(&cand.source_scope)
                        > source_priority_rank(&existing.source_scope));
            if !better {
                return;
            }
            self.items[existing_idx] = cand;
        } else {
            self.items.push(cand);
        }

        self.items.sort_by(|a, b| {
            b.score.total_cmp(&a.score).then_with(|| {
                source_priority_rank(&b.source_scope).cmp(&source_priority_rank(&a.source_scope))
            })
        });
        if self.items.len() > LIVE_PARTIAL_TOP_K {
            self.items.truncate(LIVE_PARTIAL_TOP_K);
        }
        self.dirty = true;
    }

    fn snapshot_if_dirty(&mut self) -> Option<Vec<FontImageMatchCandidate>> {
        if !self.dirty {
            return None;
        }
        self.dirty = false;
        Some(self.items.clone())
    }
}

type GlyphCacheKey = (String, char, usize);

fn glyph_raster_cache() -> &'static Mutex<HashMap<GlyphCacheKey, Option<Arc<RasterizedGlyph>>>> {
    static CACHE: OnceLock<Mutex<HashMap<GlyphCacheKey, Option<Arc<RasterizedGlyph>>>>> =
        OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::with_capacity(1024)))
}

fn cache_lookup_glyph(key: &GlyphCacheKey) -> Option<Option<Arc<RasterizedGlyph>>> {
    glyph_raster_cache().lock().ok()?.get(key).cloned()
}

fn cache_store_glyph(key: GlyphCacheKey, val: Option<Arc<RasterizedGlyph>>) {
    if let Ok(mut map) = glyph_raster_cache().lock() {
        if map.len() >= GLYPH_CACHE_MAX_ENTRIES {
            map.clear();
        }
        map.insert(key, val);
    }
}

fn font_glyph_cache_id(font: &FontRecord, path_fallback: &str) -> String {
    let sha = font.file_sha256.trim();
    if !sha.is_empty() {
        format!("{}:{}", &sha[..sha.len().min(20)], font.postscript_name)
    } else {
        format!("{}:{}", path_fallback, font.postscript_name)
    }
}

#[derive(Debug, Clone)]
enum OutlineCmd {
    Move(f32, f32),
    Line(f32, f32),
    Quad(f32, f32, f32, f32),
    Curve(f32, f32, f32, f32, f32, f32),
    Close,
}

#[derive(Default)]
struct OutlineCollector {
    cmds: Vec<OutlineCmd>,
}

impl OutlineBuilder for OutlineCollector {
    fn move_to(&mut self, x: f32, y: f32) {
        self.cmds.push(OutlineCmd::Move(x, y));
    }

    fn line_to(&mut self, x: f32, y: f32) {
        self.cmds.push(OutlineCmd::Line(x, y));
    }

    fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
        self.cmds.push(OutlineCmd::Quad(x1, y1, x, y));
    }

    fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
        self.cmds.push(OutlineCmd::Curve(x1, y1, x2, y2, x, y));
    }

    fn close(&mut self) {
        self.cmds.push(OutlineCmd::Close);
    }
}

#[derive(Debug, Clone, Copy, Default)]
struct CornerSignature {
    /// Continuous scale-invariant sharpness of convex outer corners / stroke caps via EDT disk opening.
    /// Rounded corners (r >= R) score near ~0.00-0.05; sharp 90° corners score ~0.18-0.32.
    convex_sharp_peak: f32,
    /// Total normalized protrusion mass of sharp convex corners (0 on rounded glyphs, high on sharp/chamfered).
    convex_sharp_mass: f32,
    /// Fraction of Sobel gradient energy in intermediate curved-arc bins (22.5°, 67.5°, ...),
    /// isolating smooth curves from both 0°/90° straight edges and 45° straight chamfers.
    curved_arc_frac: f32,
    /// Fraction of Sobel gradient energy in 45°/135°/225°/315° diagonal bins.
    diag45_frac: f32,
    /// Fraction of Sobel gradient energy in axis-aligned 0°/90°/180°/270° bins.
    cardinal_frac: f32,
    /// Reliability of discrete morphological corner sharpness (0.0 for thin hairlines, 1.0 for thick display strokes).
    reliability: f32,
}

#[derive(Debug, Clone, Copy, Default)]
struct StrokeSignature {
    /// Median half-stroke-width on local medial-axis ridge pixels (in canonical 64px units).
    median_stroke_r: f32,
    /// Coefficient of variation of ridge stroke widths (low for monoline sans/heiti, high for serif/songti/calligraphy).
    stroke_cv: f32,
    /// Vertical-to-total stroke width ratio: vert_r / (vert_r + horiz_r).
    /// ~0.50 for Heiti/Sans, ~0.62-0.78 for Songti/Ming/Didone/Serif.
    hv_ratio: f32,
    /// True when both horizontal and vertical strokes have enough ridge samples.
    hv_valid: bool,
}

#[derive(Debug, Clone)]
struct GlyphFeatures {
    size: usize,
    pixels: Vec<u8>,
    bbox: (usize, usize, usize, usize),
    edge_indices: Vec<u16>,
    /// Quantized unsigned EDT to boundary edge (`dist * 10`, max 25.5px).
    dist_map_u8: Vec<u8>,
    nearest_edge: Vec<u16>,
    edge_nx: Vec<f32>,
    edge_ny: Vec<f32>,
    /// Local morphological convex corner sharpness at each edge pixel (`0.0` = straight/rounded, `~0.4` = sharp 90°).
    edge_sharp: Vec<f32>,
    /// Large-scale turning indicator (`|g_large - 0.5|`) at each edge pixel to weight corners higher in Chamfer.
    edge_turn: Vec<f32>,
    /// Quantized subpixel truncated signed distance field (`tsdf * 16`, range [-7.93, +7.93] px).
    tsdf_i8: Vec<i8>,
    /// Medium-blurred ink bitmap (`sigma = 1.85`, 0..255) for shift-tolerant silhouette correlation.
    blur_med_u8: Vec<u8>,
    /// Fine-scale smoothed Sobel gradients (`sigma = 0.85`), quantized by `GRAD_QUANT_SCALE`.
    gx_fine_i8: Vec<i8>,
    gy_fine_i8: Vec<i8>,
    grad_fine_norm: f32,
    /// Medium-scale smoothed Sobel gradients (`sigma = 1.85`), quantized by `GRAD_QUANT_SCALE`.
    gx_med_i8: Vec<i8>,
    gy_med_i8: Vec<i8>,
    grad_med_norm: f32,
    /// 2x2 downsampled coarse fields (`coarse_size = size / 2`) for ultra-fast translation search.
    coarse_size: usize,
    coarse_gx: Vec<i8>,
    coarse_gy: Vec<i8>,
    coarse_blur: Vec<u8>,
    hog_4x4: [f32; 128],
    hog_cell_energy: [f32; 16],
    angle_hist_16: [f32; 16],
    corner_sig: CornerSignature,
    stroke_sig: StrokeSignature,
}

#[derive(Debug, Clone)]
struct RasterizedGlyph {
    features: GlyphFeatures,
    aspect_ratio: f32,
    ink_density: f32,
    overlay_svg: GlyphOverlaySvg,
}

#[derive(Debug, Clone)]
struct NormalizedQuerySample {
    ch: char,
    size: usize,
    features: GlyphFeatures,
    aspect_ratio: f32,
    ink_density: f32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CharScriptKind {
    Cjk,
    Hangul,
    LatinOrDigit,
    Symbol,
}

fn classify_char_script(ch: char) -> CharScriptKind {
    let cp = ch as u32;
    if (0x4E00..=0x9FFF).contains(&cp)
        || (0x3400..=0x4DBF).contains(&cp)
        || (0x20000..=0x2A6DF).contains(&cp)
        || (0xF900..=0xFAFF).contains(&cp)
        || (0x3040..=0x30FF).contains(&cp)
    {
        CharScriptKind::Cjk
    } else if (0xAC00..=0xD7AF).contains(&cp) || (0x1100..=0x11FF).contains(&cp) {
        CharScriptKind::Hangul
    } else if ch.is_ascii_alphanumeric() || ((0x00C0..=0x024F).contains(&cp)) {
        CharScriptKind::LatinOrDigit
    } else {
        CharScriptKind::Symbol
    }
}

fn is_cjk_ideograph(ch: char) -> bool {
    let cp = ch as u32;
    (0x4E00..=0x9FFF).contains(&cp)
        || (0x3400..=0x4DBF).contains(&cp)
        || (0x20000..=0x2A6DF).contains(&cp)
        || (0xF900..=0xFAFF).contains(&cp)
}

fn script_plausible_for_font(font: &FontRecord, chars: &[char]) -> bool {
    if font.detected_scripts.is_empty() {
        return true;
    }
    let has_cjk_char = chars.iter().any(|&c| is_cjk_ideograph(c));
    if has_cjk_char {
        let supports_cjk = font.detected_scripts.iter().any(|s| {
            matches!(
                s.as_str(),
                "zh_hans" | "zh_hant" | "ja" | "cjk"
            )
        });
        // Skip explicitly non-CJK-only fonts when matching Chinese characters.
        if !supports_cjk
            && font
                .detected_scripts
                .iter()
                .all(|s| matches!(s.as_str(), "en" | "ko" | "symbol" | "latin"))
        {
            return false;
        }
    }
    true
}

fn is_remote_origin(font: &FontRecord) -> bool {
    font.source_type == "cloud"
        || font.source_type == "public"
        || font.file_path.starts_with("cloud://")
        || font.file_path.starts_with("public://")
}

fn is_font_cloud(font: &FontRecord) -> bool {
    font.cloud_synced || is_remote_origin(font)
}

fn is_free_commercial_font(font: &FontRecord) -> bool {
    matches!(font.license_tier.as_str(), "open_source" | "free_commercial")
}

fn resolve_cached_cloud_path(db: &Database, font: &FontRecord) -> Option<String> {
    if !font.file_path.trim().is_empty()
        && !font.file_path.starts_with("cloud://")
        && !font.file_path.starts_with("public://")
        && Path::new(&font.file_path).is_file()
    {
        return Some(font.file_path.clone());
    }
    let sha = font.file_sha256.trim();
    if sha.is_empty() {
        return None;
    }
    let prefix = &sha[..sha.len().min(16)];
    let ext = if font.file_ext.trim().is_empty() {
        "ttf"
    } else {
        font.file_ext.trim()
    };
    let candidate = db.data_dir.join("cloud-cache").join(format!("{prefix}.{ext}"));
    if candidate.is_file() {
        return Some(candidate.to_string_lossy().to_string());
    }
    None
}

fn find_matching_face_index(bytes: &[u8], font: &FontRecord) -> u32 {
    let face_count = fonts_in_collection(bytes).unwrap_or(1);
    if face_count <= 1 {
        return 0;
    }
    let target_ps = font.postscript_name.trim().to_ascii_lowercase();
    let target_full = font.full_name.trim().to_ascii_lowercase();
    for idx in 0..face_count {
        let Ok(face) = Face::parse(bytes, idx) else {
            continue;
        };
        for rec in face.names() {
            if rec.name_id != name_id::POST_SCRIPT_NAME && rec.name_id != name_id::FULL_NAME {
                continue;
            }
            if let Some(s) = rec.to_string() {
                let lower = s.trim().to_ascii_lowercase();
                if (!target_ps.is_empty() && lower == target_ps)
                    || (!target_full.is_empty() && lower == target_full)
                {
                    return idx;
                }
            }
        }
    }
    0
}

fn estimate_outline_max_dim(cmds: &[OutlineCmd]) -> f32 {
    let mut min_x = f32::INFINITY;
    let mut min_y = f32::INFINITY;
    let mut max_x = f32::NEG_INFINITY;
    let mut max_y = f32::NEG_INFINITY;
    let mut push = |x: f32, y: f32| {
        if x < min_x {
            min_x = x;
        }
        if x > max_x {
            max_x = x;
        }
        if y < min_y {
            min_y = y;
        }
        if y > max_y {
            max_y = y;
        }
    };
    for cmd in cmds {
        match *cmd {
            OutlineCmd::Move(x, y) | OutlineCmd::Line(x, y) => push(x, y),
            OutlineCmd::Quad(x1, y1, x, y) => {
                push(x1, y1);
                push(x, y);
            }
            OutlineCmd::Curve(x1, y1, x2, y2, x, y) => {
                push(x1, y1);
                push(x2, y2);
                push(x, y);
            }
            OutlineCmd::Close => {}
        }
    }
    let w = (max_x - min_x).max(0.0);
    let h = (max_y - min_y).max(0.0);
    w.max(h).max(1.0)
}

fn flatten_outline_contours(cmds: &[OutlineCmd], size: usize) -> Vec<Vec<(f32, f32)>> {
    let mut contours: Vec<Vec<(f32, f32)>> = Vec::new();
    let mut current: Vec<(f32, f32)> = Vec::new();
    let mut cur_pt = (0.0f32, 0.0f32);
    let mut start_pt = (0.0f32, 0.0f32);

    // Sub-0.08px adaptive flattening tolerance so curved/rounded corners stay smooth while straight lines stay fast.
    let max_dim = estimate_outline_max_dim(cmds);
    let active = (size as f32 - 2.0 * raster_pad_for_size(size)).max(8.0);
    let flatness_tol = (max_dim / active) * 0.08;

    for cmd in cmds {
        match *cmd {
            OutlineCmd::Move(x, y) => {
                if current.len() >= 2 {
                    contours.push(std::mem::take(&mut current));
                } else {
                    current.clear();
                }
                cur_pt = (x, y);
                start_pt = (x, y);
                current.push(cur_pt);
            }
            OutlineCmd::Line(x, y) => {
                cur_pt = (x, y);
                current.push(cur_pt);
            }
            OutlineCmd::Quad(x1, y1, x, y) => {
                let (x0, y0) = cur_pt;
                let dev = (x1 - 0.5 * (x0 + x)).hypot(y1 - 0.5 * (y0 + y));
                let steps = ((dev / flatness_tol.max(1e-4)).sqrt().ceil() as usize).clamp(2, 16);
                for s in 1..=steps {
                    let t = (s as f32) / (steps as f32);
                    let u = 1.0 - t;
                    let px = u * u * x0 + 2.0 * u * t * x1 + t * t * x;
                    let py = u * u * y0 + 2.0 * u * t * y1 + t * t * y;
                    current.push((px, py));
                }
                cur_pt = (x, y);
            }
            OutlineCmd::Curve(x1, y1, x2, y2, x, y) => {
                let (x0, y0) = cur_pt;
                let d1 = (x1 - (2.0 * x0 + x) / 3.0).hypot(y1 - (2.0 * y0 + y) / 3.0);
                let d2 = (x2 - (x0 + 2.0 * x) / 3.0).hypot(y2 - (y0 + 2.0 * y) / 3.0);
                let dev = d1.max(d2);
                let steps =
                    (((dev / flatness_tol.max(1e-4)).sqrt() * 1.35).ceil() as usize).clamp(2, 18);
                for s in 1..=steps {
                    let t = (s as f32) / (steps as f32);
                    let u = 1.0 - t;
                    let u2 = u * u;
                    let t2 = t * t;
                    let px = u2 * u * x0 + 3.0 * u2 * t * x1 + 3.0 * u * t2 * x2 + t2 * t * x;
                    let py = u2 * u * y0 + 3.0 * u2 * t * y1 + 3.0 * u * t2 * y2 + t2 * t * y;
                    current.push((px, py));
                }
                cur_pt = (x, y);
            }
            OutlineCmd::Close => {
                if !current.is_empty() {
                    if let Some(&last) = current.last() {
                        if (last.0 - start_pt.0).abs() > 1e-4 || (last.1 - start_pt.1).abs() > 1e-4
                        {
                            current.push(start_pt);
                        }
                    }
                    if current.len() >= 3 {
                        contours.push(std::mem::take(&mut current));
                    } else {
                        current.clear();
                    }
                }
                cur_pt = start_pt;
            }
        }
    }
    if current.len() >= 3 {
        if let Some(&last) = current.last() {
            if (last.0 - start_pt.0).abs() > 1e-4 || (last.1 - start_pt.1).abs() > 1e-4 {
                current.push(start_pt);
            }
        }
        contours.push(current);
    }
    contours
}

fn build_normalized_svg(
    ch: char,
    cmds: &[OutlineCmd],
    min_x: f32,
    max_y: f32,
    w: f32,
    h: f32,
) -> GlyphOverlaySvg {
    let view_height = 100.0f32;
    let scale = view_height / h.max(1e-3);
    let view_width = (w * scale).max(1.0);
    let mut path_d = String::with_capacity(cmds.len() * 14);

    let fmt_x = |x: f32| (x - min_x) * scale;
    let fmt_y = |y: f32| (max_y - y) * scale;

    for cmd in cmds {
        match *cmd {
            OutlineCmd::Move(x, y) => {
                let _ = write!(path_d, "M{:.2} {:.2}", fmt_x(x), fmt_y(y));
            }
            OutlineCmd::Line(x, y) => {
                let _ = write!(path_d, "L{:.2} {:.2}", fmt_x(x), fmt_y(y));
            }
            OutlineCmd::Quad(x1, y1, x, y) => {
                let _ = write!(
                    path_d,
                    "Q{:.2} {:.2} {:.2} {:.2}",
                    fmt_x(x1),
                    fmt_y(y1),
                    fmt_x(x),
                    fmt_y(y)
                );
            }
            OutlineCmd::Curve(x1, y1, x2, y2, x, y) => {
                let _ = write!(
                    path_d,
                    "C{:.2} {:.2} {:.2} {:.2} {:.2} {:.2}",
                    fmt_x(x1),
                    fmt_y(y1),
                    fmt_x(x2),
                    fmt_y(y2),
                    fmt_x(x),
                    fmt_y(y)
                );
            }
            OutlineCmd::Close => {
                path_d.push('Z');
            }
        }
    }

    GlyphOverlaySvg {
        ch: ch.to_string(),
        path_d,
        view_width: (view_width * 100.0).round() / 100.0,
        view_height,
        aspect_ratio: (w / h.max(1e-3)).clamp(0.05, 10.0),
    }
}

/// Rasterizes a single glyph from a `ttf_parser::Face` into a canonical `size x size`
/// tight-bbox-normalized anti-aliased bitmap using non-zero winding scanline fill.
fn rasterize_face_glyph(face: &Face<'_>, ch: char, size: usize) -> Option<RasterizedGlyph> {
    let gid = face.glyph_index(ch)?;
    if gid.0 == 0 {
        return None;
    }

    let mut collector = OutlineCollector::default();
    let _ = face.outline_glyph(gid, &mut collector)?;
    if collector.cmds.is_empty() {
        return None;
    }

    let contours = flatten_outline_contours(&collector.cmds, size);
    if contours.is_empty() {
        return None;
    }

    let mut min_x = f32::INFINITY;
    let mut min_y = f32::INFINITY;
    let mut max_x = f32::NEG_INFINITY;
    let mut max_y = f32::NEG_INFINITY;

    for contour in &contours {
        for &(x, y) in contour {
            if x < min_x {
                min_x = x;
            }
            if x > max_x {
                max_x = x;
            }
            if y < min_y {
                min_y = y;
            }
            if y > max_y {
                max_y = y;
            }
        }
    }

    let w = max_x - min_x;
    let h = max_y - min_y;
    if !w.is_finite() || !h.is_finite() || w <= 1e-3 || h <= 1e-3 {
        return None;
    }

    let pad = raster_pad_for_size(size);
    let active = (size as f32 - 2.0 * pad).max(4.0);
    let scale = active / w.max(h);
    let scaled_w = w * scale;
    let scaled_h = h * scale;
    let offset_x = (size as f32 - scaled_w) * 0.5;
    let offset_y = (size as f32 - scaled_h) * 0.5;

    // Precompute edge bounds & inverse slope for fast scanline culling.
    // Tuple: (y_min, y_max, x_at_y0, y0, dx_per_dy, dir)
    let mut edges: Vec<(f32, f32, f32, f32, f32, i32)> = Vec::new();
    for contour in &contours {
        for pair in contour.windows(2) {
            let x0 = offset_x + (pair[0].0 - min_x) * scale;
            let y0 = offset_y + (max_y - pair[0].1) * scale;
            let x1 = offset_x + (pair[1].0 - min_x) * scale;
            let y1 = offset_y + (max_y - pair[1].1) * scale;
            let dy = y1 - y0;
            if dy.abs() > 1e-5 {
                let (y_min, y_max, dir) = if dy > 0.0 {
                    (y0, y1, 1)
                } else {
                    (y1, y0, -1)
                };
                edges.push((y_min, y_max, x0, y0, (x1 - x0) / dy, dir));
            }
        }
    }
    if edges.is_empty() {
        return None;
    }

    let mut accum = vec![0.0f32; size * size];
    let mut crossings: Vec<(f32, i32)> = Vec::with_capacity(32);
    const SUB_Y: [f32; 4] = [0.125, 0.375, 0.625, 0.875];

    for row in 0..size {
        let row_offset = row * size;
        for &dy in &SUB_Y {
            let sy = row as f32 + dy;
            crossings.clear();
            for &(y_min, y_max, x0, y0, slope, dir) in &edges {
                if sy >= y_min && sy < y_max {
                    let ix = x0 + (sy - y0) * slope;
                    crossings.push((ix, dir));
                }
            }
            if crossings.len() < 2 {
                continue;
            }
            crossings.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));

            let mut winding = 0i32;
            for i in 0..(crossings.len() - 1) {
                winding += crossings[i].1;
                if winding != 0 {
                    let x_start = crossings[i].0.max(0.0);
                    let x_end = crossings[i + 1].0.min(size as f32);
                    if x_end <= x_start {
                        continue;
                    }
                    let px_start = (x_start.floor() as isize).clamp(0, size as isize - 1) as usize;
                    let px_end =
                        ((x_end.ceil() as isize) - 1).clamp(0, size as isize - 1) as usize;
                    for px in px_start..=px_end {
                        let lo = x_start.max(px as f32);
                        let hi = x_end.min((px + 1) as f32);
                        if hi > lo {
                            accum[row_offset + px] += (hi - lo) * 0.25;
                        }
                    }
                }
            }
        }
    }

    let mut pixels = Vec::with_capacity(size * size);
    let mut sum_ink = 0.0f32;
    for v in accum {
        let clamped = v.clamp(0.0, 1.0);
        sum_ink += clamped;
        pixels.push((clamped * 255.0).round() as u8);
    }

    let area = (scaled_w * scaled_h).max(1.0);
    let ink_density = (sum_ink / area).clamp(0.0, 1.0);
    let aspect_ratio = (w / h).clamp(0.05, 10.0);
    let overlay_svg = build_normalized_svg(ch, &collector.cmds, min_x, max_y, w, h);
    let features = extract_glyph_features(pixels, size);

    Some(RasterizedGlyph {
        features,
        aspect_ratio,
        ink_density,
        overlay_svg,
    })
}

fn extract_edge_indices(pixels: &[u8], size: usize) -> Vec<u16> {
    let mut edges = Vec::with_capacity(size * 6);
    for y in 0..size {
        for x in 0..size {
            let idx = y * size + x;
            if pixels[idx] < 110 {
                continue;
            }
            let left = x == 0 || pixels[idx - 1] < 110;
            let right = x + 1 >= size || pixels[idx + 1] < 110;
            let up = y == 0 || pixels[idx - size] < 110;
            let down = y + 1 >= size || pixels[idx + size] < 110;
            if left || right || up || down {
                edges.push(idx as u16);
            }
        }
    }
    edges
}

fn edt_1d_with_src(
    f: &[f32],
    n: usize,
    out_d2: &mut [f32],
    out_src: &mut [usize],
    v: &mut [usize],
    z: &mut [f32],
) {
    let mut k: usize = 0;
    let mut has_finite = false;

    for q in 0..n {
        let fq = f[q];
        if fq >= DIST_INF * 0.5 {
            continue;
        }
        if !has_finite {
            v[0] = q;
            z[0] = f32::NEG_INFINITY;
            z[1] = f32::INFINITY;
            has_finite = true;
            continue;
        }
        loop {
            let r = v[k];
            let s = ((fq + (q * q) as f32) - (f[r] + (r * r) as f32)) / (2.0 * (q - r) as f32);
            if s <= z[k] {
                if k == 0 {
                    v[0] = q;
                    z[1] = f32::INFINITY;
                    break;
                }
                k -= 1;
            } else {
                k += 1;
                v[k] = q;
                z[k] = s;
                z[k + 1] = f32::INFINITY;
                break;
            }
        }
    }

    if !has_finite {
        for q in 0..n {
            out_d2[q] = DIST_INF;
            out_src[q] = usize::MAX;
        }
        return;
    }

    let mut cur = 0usize;
    for q in 0..n {
        while z[cur + 1] < q as f32 {
            cur += 1;
        }
        let r = v[cur];
        let dx = q as f32 - r as f32;
        out_d2[q] = dx * dx + f[r];
        out_src[q] = r;
    }
}

/// Computes exact 2D Euclidean distance transform AND nearest edge index (`0..edge_indices.len()`).
fn compute_distance_map_with_nearest(edge_indices: &[u16], size: usize) -> (Vec<f32>, Vec<u16>) {
    let total = size * size;
    let mut grid = vec![DIST_INF; total];
    let mut pixel_to_edge = vec![u16::MAX; total];
    for (eid, &pix) in edge_indices.iter().enumerate() {
        let pi = pix as usize;
        if pi < total {
            grid[pi] = 0.0;
            pixel_to_edge[pi] = eid as u16;
        }
    }

    let mut col_in = vec![0.0f32; size];
    let mut col_out = vec![0.0f32; size];
    let mut col_src = vec![usize::MAX; size];
    let mut v = vec![0usize; size];
    let mut z = vec![0.0f32; size + 1];
    let mut src_y_grid = vec![usize::MAX; total];

    // Pass 1: columns
    for x in 0..size {
        for y in 0..size {
            col_in[y] = grid[y * size + x];
        }
        edt_1d_with_src(&col_in, size, &mut col_out, &mut col_src, &mut v, &mut z);
        for y in 0..size {
            grid[y * size + x] = col_out[y];
            src_y_grid[y * size + x] = col_src[y];
        }
    }

    // Pass 2: rows
    let mut row_out = vec![0.0f32; size];
    let mut row_src = vec![usize::MAX; size];
    let mut nearest_edge = vec![u16::MAX; total];
    for y in 0..size {
        let start = y * size;
        edt_1d_with_src(
            &grid[start..start + size],
            size,
            &mut row_out,
            &mut row_src,
            &mut v,
            &mut z,
        );
        for x in 0..size {
            grid[start + x] = row_out[x].sqrt();
            let sx = row_src[x];
            if sx < size {
                let sy = src_y_grid[y * size + sx];
                if sy < size {
                    nearest_edge[start + x] = pixel_to_edge[sy * size + sx];
                }
            }
        }
    }

    (grid, nearest_edge)
}

/// Computes exact 2D Euclidean distance transform from a boolean seed mask (`true` => distance 0).
fn compute_distance_field_mask(seeds: &[bool], size: usize) -> Vec<f32> {
    let total = size * size;
    let mut grid = vec![DIST_INF; total];
    for i in 0..total {
        if seeds[i] {
            grid[i] = 0.0;
        }
    }

    let mut col_in = vec![0.0f32; size];
    let mut col_out = vec![0.0f32; size];
    let mut col_src = vec![usize::MAX; size];
    let mut v = vec![0usize; size];
    let mut z = vec![0.0f32; size + 1];

    for x in 0..size {
        for y in 0..size {
            col_in[y] = grid[y * size + x];
        }
        edt_1d_with_src(&col_in, size, &mut col_out, &mut col_src, &mut v, &mut z);
        for y in 0..size {
            grid[y * size + x] = col_out[y];
        }
    }

    let mut row_out = vec![0.0f32; size];
    let mut row_src = vec![usize::MAX; size];
    for y in 0..size {
        let start = y * size;
        edt_1d_with_src(
            &grid[start..start + size],
            size,
            &mut row_out,
            &mut row_src,
            &mut v,
            &mut z,
        );
        for x in 0..size {
            grid[start + x] = row_out[x].sqrt();
        }
    }

    grid
}

fn gaussian_blur_2d(src: &[f32], size: usize, sigma: f32) -> Vec<f32> {
    let radius = (sigma * 2.6).ceil().max(1.0) as isize;
    let klen = (2 * radius + 1) as usize;
    let mut kernel = Vec::with_capacity(klen);
    let inv_2s2 = 1.0 / (2.0 * sigma * sigma).max(1e-6);
    let mut sum = 0.0f32;
    for d in -radius..=radius {
        let w = (-((d * d) as f32) * inv_2s2).exp();
        kernel.push(w);
        sum += w;
    }
    for w in &mut kernel {
        *w /= sum;
    }

    let mut tmp = vec![0.0f32; size * size];
    for y in 0..size {
        let row = y * size;
        for x in 0..size {
            let mut acc = 0.0f32;
            for (ki, &kw) in kernel.iter().enumerate() {
                let nx = x as isize + (ki as isize - radius);
                if nx >= 0 && nx < size as isize {
                    acc += src[row + nx as usize] * kw;
                }
            }
            tmp[row + x] = acc;
        }
    }

    let mut out = vec![0.0f32; size * size];
    for y in 0..size {
        for x in 0..size {
            let mut acc = 0.0f32;
            for (ki, &kw) in kernel.iter().enumerate() {
                let ny = y as isize + (ki as isize - radius);
                if ny >= 0 && ny < size as isize {
                    acc += tmp[ny as usize * size + x] * kw;
                }
            }
            out[y * size + x] = acc;
        }
    }
    out
}

fn sample_bilinear_zero(grid: &[f32], size: usize, fx: f32, fy: f32) -> f32 {
    let x0 = fx.floor() as isize;
    let y0 = fy.floor() as isize;
    let tx = fx - x0 as f32;
    let ty = fy - y0 as f32;
    let at = |x: isize, y: isize| -> f32 {
        if x < 0 || y < 0 || x >= size as isize || y >= size as isize {
            0.0
        } else {
            grid[y as usize * size + x as usize]
        }
    };
    let v00 = at(x0, y0);
    let v10 = at(x0 + 1, y0);
    let v01 = at(x0, y0 + 1);
    let v11 = at(x0 + 1, y0 + 1);
    v00 * (1.0 - tx) * (1.0 - ty)
        + v10 * tx * (1.0 - ty)
        + v01 * (1.0 - tx) * ty
        + v11 * tx * ty
}

fn compute_sobel_gradients_f32(field: &[f32], size: usize) -> (Vec<f32>, Vec<f32>) {
    let total = size * size;
    let mut gx = vec![0.0f32; total];
    let mut gy = vec![0.0f32; total];

    let sample = |x: isize, y: isize| -> f32 {
        if x < 0 || y < 0 || x >= size as isize || y >= size as isize {
            0.0
        } else {
            field[y as usize * size + x as usize]
        }
    };

    for y in 0..size {
        let yi = y as isize;
        for x in 0..size {
            let xi = x as isize;
            let tl = sample(xi - 1, yi - 1);
            let tc = sample(xi, yi - 1);
            let tr = sample(xi + 1, yi - 1);
            let ml = sample(xi - 1, yi);
            let mr = sample(xi + 1, yi);
            let bl = sample(xi - 1, yi + 1);
            let bc = sample(xi, yi + 1);
            let br = sample(xi + 1, yi + 1);

            let dx = (tr + 2.0 * mr + br) - (tl + 2.0 * ml + bl);
            let dy = (bl + 2.0 * bc + br) - (tl + 2.0 * tc + tr);
            let idx = y * size + x;
            gx[idx] = dx;
            gy[idx] = dy;
        }
    }

    (gx, gy)
}

fn quantize_grad_i8(gx: &[f32], gy: &[f32]) -> (Vec<i8>, Vec<i8>, f32) {
    let n = gx.len();
    let mut qx = Vec::with_capacity(n);
    let mut qy = Vec::with_capacity(n);
    let mut norm_sq = 0.0f32;
    for i in 0..n {
        let ix = (gx[i] * GRAD_QUANT_SCALE).round().clamp(-127.0, 127.0) as i8;
        let iy = (gy[i] * GRAD_QUANT_SCALE).round().clamp(-127.0, 127.0) as i8;
        let fx = ix as f32;
        let fy = iy as f32;
        norm_sq += fx * fx + fy * fy;
        qx.push(ix);
        qy.push(iy);
    }
    (qx, qy, norm_sq.sqrt().max(1e-4))
}

fn trimmed_mean_of_slice(vals: &mut [f32], lo_frac: f32, hi_frac: f32) -> f32 {
    if vals.is_empty() {
        return 0.0;
    }
    vals.sort_unstable_by(|a, b| a.total_cmp(b));
    let n = vals.len();
    let lo = ((n as f32) * lo_frac).floor() as usize;
    let hi = (((n as f32) * hi_frac).ceil() as usize).clamp(lo + 1, n);
    let slice = &vals[lo.min(n - 1)..hi];
    slice.iter().sum::<f32>() / (slice.len().max(1) as f32)
}

fn percentile_of_sorted(sorted: &[f32], frac: f32) -> f32 {
    if sorted.is_empty() {
        return 0.0;
    }
    let idx = (((sorted.len() - 1) as f32) * frac.clamp(0.0, 1.0)).round() as usize;
    sorted[idx.min(sorted.len() - 1)]
}

fn extract_glyph_features(pixels: Vec<u8>, size: usize) -> GlyphFeatures {
    let total = size * size;
    let mut min_x = size;
    let mut min_y = size;
    let mut max_x = 0usize;
    let mut max_y = 0usize;
    let mut f_pixels = vec![0.0f32; total];

    for y in 0..size {
        for x in 0..size {
            let idx = y * size + x;
            let v = pixels[idx];
            f_pixels[idx] = (v as f32) / 255.0;
            if v >= 96 {
                if x < min_x {
                    min_x = x;
                }
                if x > max_x {
                    max_x = x;
                }
                if y < min_y {
                    min_y = y;
                }
                if y > max_y {
                    max_y = y;
                }
            }
        }
    }
    if min_x > max_x || min_y > max_y {
        min_x = 0;
        min_y = 0;
        max_x = size.saturating_sub(1);
        max_y = size.saturating_sub(1);
    }

    let scale_f = (size as f32) / 64.0;
    let inv_scale = 1.0 / scale_f.max(0.25);

    let edge_indices = extract_edge_indices(&pixels, size);
    let (dist_map, nearest_edge) = compute_distance_map_with_nearest(&edge_indices, size);
    let dist_map_u8: Vec<u8> = dist_map
        .iter()
        .map(|&d| (d * inv_scale * DIST_QUANT_SCALE).round().clamp(0.0, 255.0) as u8)
        .collect();

    let (gx_raw, gy_raw) = compute_sobel_gradients_f32(&f_pixels, size);

    // Multi-scale Gaussian-smoothed ink & gradient vector fields.
    // Fine scale (`sigma=0.85`) captures serifs, hooks, terminals and sharp/rounded corners while
    // harmonizing vector rasterization with real-world antialiased screenshots.
    // Medium scale (`sigma=1.85`) matches stroke skeleton & layout robustly under blur, erosion/dilation & minor tilt.
    let blur_fine = gaussian_blur_2d(&f_pixels, size, (0.85 * scale_f).max(0.65));
    let blur_med = gaussian_blur_2d(&f_pixels, size, (1.85 * scale_f).max(1.25));
    let g_large = gaussian_blur_2d(&f_pixels, size, (3.20 * scale_f).max(2.1));

    let (gx_fine_f, gy_fine_f) = compute_sobel_gradients_f32(&blur_fine, size);
    let (gx_med_f, gy_med_f) = compute_sobel_gradients_f32(&blur_med, size);
    let (gx_fine_i8, gy_fine_i8, grad_fine_norm) = quantize_grad_i8(&gx_fine_f, &gy_fine_f);
    let (gx_med_i8, gy_med_i8, grad_med_norm) = quantize_grad_i8(&gx_med_f, &gy_med_f);
    let blur_med_u8: Vec<u8> = blur_med
        .iter()
        .map(|&v| (v.clamp(0.0, 1.0) * 255.0).round() as u8)
        .collect();

    // 2x2 downsampled coarse fields for ultra-fast translation search.
    let coarse_size = (size / 2).max(1);
    let coarse_total = coarse_size * coarse_size;
    let mut coarse_gx = vec![0i8; coarse_total];
    let mut coarse_gy = vec![0i8; coarse_total];
    let mut coarse_blur = vec![0u8; coarse_total];
    for cy in 0..coarse_size {
        let y0 = (cy * 2).min(size - 1);
        let y1 = (y0 + 1).min(size - 1);
        for cx in 0..coarse_size {
            let x0 = (cx * 2).min(size - 1);
            let x1 = (x0 + 1).min(size - 1);
            let i00 = y0 * size + x0;
            let i10 = y0 * size + x1;
            let i01 = y1 * size + x0;
            let i11 = y1 * size + x1;
            let agx = 0.25 * (gx_med_f[i00] + gx_med_f[i10] + gx_med_f[i01] + gx_med_f[i11]);
            let agy = 0.25 * (gy_med_f[i00] + gy_med_f[i10] + gy_med_f[i01] + gy_med_f[i11]);
            let ab = 0.25 * (blur_med[i00] + blur_med[i10] + blur_med[i01] + blur_med[i11]);
            let ci = cy * coarse_size + cx;
            coarse_gx[ci] = (agx * GRAD_QUANT_SCALE).round().clamp(-127.0, 127.0) as i8;
            coarse_gy[ci] = (agy * GRAD_QUANT_SCALE).round().clamp(-127.0, 127.0) as i8;
            coarse_blur[ci] = (ab.clamp(0.0, 1.0) * 255.0).round() as u8;
        }
    }

    // Exact foreground/background distance transforms -> Subpixel TSDF, Stroke Geometry & Adaptive Corner Opening.
    let mut bg_mask = vec![false; total];
    let mut fg_mask = vec![false; total];
    for i in 0..total {
        if pixels[i] >= 120 {
            fg_mask[i] = true;
        } else {
            bg_mask[i] = true;
        }
    }

    let inside_dist = compute_distance_field_mask(&bg_mask, size);
    let outside_dist = compute_distance_field_mask(&fg_mask, size);

    let mut tsdf_i8 = vec![0i8; total];
    let mut fg_count = 0usize;
    let mut max_depth = 0.0f32;
    for i in 0..total {
        let sdf = if fg_mask[i] {
            fg_count += 1;
            let d = inside_dist[i];
            if d < DIST_INF * 0.5 && d > max_depth {
                max_depth = d;
            }
            if d <= 1.01 {
                (f_pixels[i] - 0.5).max(0.0)
            } else {
                (d - 0.5) * inv_scale
            }
        } else {
            let d = outside_dist[i];
            if d <= 1.01 {
                -(0.5 - f_pixels[i]).max(0.0)
            } else {
                -((d - 0.5) * inv_scale)
            }
        };
        tsdf_i8[i] = (sdf.clamp(-7.9, 7.9) * TSDF_QUANT_SCALE)
            .round()
            .clamp(-127.0, 127.0) as i8;
    }

    // Extract continuous subpixel stroke widths & horizontal/vertical stroke contrast FIRST so we know
    // true stroke thickness (not T-junction max_depth) before running morphological corner opening.
    // Subpixel horizontal cross-sections measure vertical strokes; vertical cross-sections measure horizontal strokes.
    let max_run_px = (size as f32 * 0.34).max(8.0);
    let mut vert_stroke_w: Vec<f32> = Vec::with_capacity(size * 3);
    let mut horiz_stroke_w: Vec<f32> = Vec::with_capacity(size * 3);
    for y in 1..size.saturating_sub(1) {
        let row = y * size;
        let mut x = 1usize;
        while x < size - 1 {
            if !fg_mask[row + x] {
                x += 1;
                continue;
            }
            let x0 = x;
            while x < size - 1 && fg_mask[row + x] {
                x += 1;
            }
            let x1 = x - 1;
            let mid = (x0 + x1) / 2;
            // Require continuity above/below midpoint so this is a real vertical stroke stem, not a cap/corner
            if fg_mask[row - size + mid] && fg_mask[row + size + mid] {
                // Verify boundary normals at left/right edges are mostly horizontal
                let g_l = gx_fine_f[row + x0].abs();
                let g_ly = gy_fine_f[row + x0].abs();
                let g_r = gx_fine_f[row + x1].abs();
                let g_ry = gy_fine_f[row + x1].abs();
                if g_l > g_ly * 1.4 && g_r > g_ry * 1.4 {
                    let lo = x0.saturating_sub(1);
                    let hi = (x1 + 1).min(size - 1);
                    let mut sum_cov = 0.0f32;
                    for ix in lo..=hi {
                        sum_cov += f_pixels[row + ix];
                    }
                    let w_norm = sum_cov * inv_scale;
                    if w_norm >= 1.0 && w_norm <= max_run_px {
                        vert_stroke_w.push(w_norm);
                    }
                }
            }
        }
    }
    for x in 1..size.saturating_sub(1) {
        let mut y = 1usize;
        while y < size - 1 {
            if !fg_mask[y * size + x] {
                y += 1;
                continue;
            }
            let y0 = y;
            while y < size - 1 && fg_mask[y * size + x] {
                y += 1;
            }
            let y1 = y - 1;
            let mid = (y0 + y1) / 2;
            if fg_mask[mid * size + x - 1] && fg_mask[mid * size + x + 1] {
                let g_t = gy_fine_f[y0 * size + x].abs();
                let g_tx = gx_fine_f[y0 * size + x].abs();
                let g_b = gy_fine_f[y1 * size + x].abs();
                let g_bx = gx_fine_f[y1 * size + x].abs();
                if g_t > g_tx * 1.4 && g_b > g_bx * 1.4 {
                    let lo = y0.saturating_sub(1);
                    let hi = (y1 + 1).min(size - 1);
                    let mut sum_cov = 0.0f32;
                    for iy in lo..=hi {
                        sum_cov += f_pixels[iy * size + x];
                    }
                    let h_norm = sum_cov * inv_scale;
                    if h_norm >= 1.0 && h_norm <= max_run_px {
                        horiz_stroke_w.push(h_norm);
                    }
                }
            }
        }
    }

    // Collect ridge half-widths for overall thickness & 25th-percentile stroke radius (guards morphological opening).
    let mut ridge_radii: Vec<f32> = Vec::with_capacity(size * 4);
    for y in 1..size.saturating_sub(1) {
        let row = y * size;
        for x in 1..size.saturating_sub(1) {
            let idx = row + x;
            if !fg_mask[idx] {
                continue;
            }
            let d = inside_dist[idx];
            if d >= DIST_INF * 0.5 || d < 0.9 {
                continue;
            }
            let is_h_ridge = d >= inside_dist[idx - size] && d >= inside_dist[idx + size];
            let is_v_ridge = d >= inside_dist[idx - 1] && d >= inside_dist[idx + 1];
            if is_h_ridge || is_v_ridge {
                ridge_radii.push(d * inv_scale);
            }
        }
    }

    let mut all_stroke_half_w: Vec<f32> =
        Vec::with_capacity(vert_stroke_w.len() + horiz_stroke_w.len() + ridge_radii.len());
    for &w in &vert_stroke_w {
        all_stroke_half_w.push(w * 0.5);
    }
    for &w in &horiz_stroke_w {
        all_stroke_half_w.push(w * 0.5);
    }
    if all_stroke_half_w.len() < 8 {
        all_stroke_half_w.extend_from_slice(&ridge_radii);
    }
    all_stroke_half_w.sort_unstable_by(|a, b| a.total_cmp(b));

    let max_depth_norm = max_depth * inv_scale;
    let p25_stroke_r = if !all_stroke_half_w.is_empty() {
        percentile_of_sorted(&all_stroke_half_w, 0.25)
    } else {
        max_depth_norm * 0.5
    };
    let median_stroke_r = if !all_stroke_half_w.is_empty() {
        trimmed_mean_of_slice(&mut all_stroke_half_w, 0.25, 0.75)
    } else {
        max_depth_norm.max(0.8)
    };
    let stroke_cv = if all_stroke_half_w.len() >= 6 {
        let mean = all_stroke_half_w.iter().sum::<f32>() / all_stroke_half_w.len() as f32;
        if mean > 1e-4 {
            let var = all_stroke_half_w
                .iter()
                .map(|&v| {
                    let d = v - mean;
                    d * d
                })
                .sum::<f32>()
                / all_stroke_half_w.len() as f32;
            (var.sqrt() / mean).clamp(0.0, 1.5)
        } else {
            0.0
        }
    } else {
        0.0
    };
    let hv_valid = horiz_stroke_w.len() >= 6 && vert_stroke_w.len() >= 6;
    let hv_ratio = if hv_valid {
        let hw = trimmed_mean_of_slice(&mut horiz_stroke_w, 0.25, 0.75).max(0.8);
        let vw = trimmed_mean_of_slice(&mut vert_stroke_w, 0.25, 0.75).max(0.8);
        (vw / (vw + hw)).clamp(0.15, 0.85)
    } else {
        0.5
    };
    let stroke_sig = StrokeSignature {
        median_stroke_r,
        stroke_cv,
        hv_ratio,
        hv_valid,
    };

    // Disappearing-stroke-proof exact-EDT morphological opening for thick display/rounded glyphs:
    // Only apply disk opening (R=2.82) when p25_stroke_r >= 3.0 (stroke width >= 6px) so ALL strokes
    // survive erosion cleanly instead of thinner stems/loops vanishing into phantom corner mass.
    let open_r = 2.82 * scale_f;
    let dilate_r = 2.25 * scale_f;
    let mut core_mask = vec![false; total];
    let mut core_count = 0usize;
    if p25_stroke_r >= 2.95 {
        for i in 0..total {
            if fg_mask[i] && inside_dist[i] >= open_r {
                core_mask[i] = true;
                core_count += 1;
            }
        }
    }

    let core_coverage = if fg_count > 0 {
        core_count as f32 / fg_count as f32
    } else {
        0.0
    };
    let mut corner_reliability = 0.0f32;
    let mut pixel_convex_excess = vec![0.0f32; total];
    let mut convex_sharp_peak = 0.0f32;
    let mut convex_sharp_mass = 0.0f32;
    if core_count >= 12 && core_coverage >= 0.16 && p25_stroke_r >= 2.95 {
        corner_reliability = ((p25_stroke_r - 2.95) / 0.85).clamp(0.0, 1.0);
        let core_dist = compute_distance_field_mask(&core_mask, size);
        let max_attach = dilate_r * 2.15 + 1.0;
        let mut excesses: Vec<f32> = Vec::with_capacity(total / 4);
        let mut mass_sum = 0.0f32;
        for i in 0..total {
            if !fg_mask[i] {
                continue;
            }
            let cd = core_dist[i];
            if cd > max_attach {
                continue;
            }
            let raw_excess = ((cd - dilate_r) / dilate_r).max(0.0);
            pixel_convex_excess[i] = raw_excess.min(1.0);
            excesses.push(raw_excess);
            let above_noise = ((raw_excess - 0.08) / 0.22).clamp(0.0, 1.5);
            mass_sum += above_noise;
        }
        if !excesses.is_empty() {
            excesses.sort_unstable_by(|a, b| a.total_cmp(b));
            let top_k = (excesses.len() / 120).clamp(8, 16).min(excesses.len());
            let top_slice = &excesses[excesses.len() - top_k..];
            convex_sharp_peak = (top_slice.iter().sum::<f32>() / top_k as f32).clamp(0.0, 1.0);
            convex_sharp_mass =
                (mass_sum / (dilate_r * dilate_r * 2.2).max(1.0)).clamp(0.0, 1.5);
        }
    }

    let num_edges = edge_indices.len();
    let mut edge_nx = Vec::with_capacity(num_edges);
    let mut edge_ny = Vec::with_capacity(num_edges);
    let mut edge_sharp = Vec::with_capacity(num_edges);
    let mut edge_turn = Vec::with_capacity(num_edges);

    for &pix in &edge_indices {
        let idx = pix as usize;
        let x = (idx % size) as f32;
        let y = (idx / size) as f32;
        // Blend fine-smoothed and raw Sobel for stable, noise-resistant edge normals
        let dx = 0.65 * gx_fine_f[idx] + 0.35 * gx_raw[idx];
        let dy = 0.65 * gy_fine_f[idx] + 0.35 * gy_raw[idx];
        let mag = dx.hypot(dy);
        let (nx, ny) = if mag > 1e-4 {
            (dx / mag, dy / mag)
        } else {
            (0.0, 0.0)
        };
        edge_nx.push(nx);
        edge_ny.push(ny);

        let v = f_pixels[idx];
        let shift = (v - 0.5).clamp(-0.5, 0.5);
        let cl = sample_bilinear_zero(&g_large, size, x - shift * nx, y - shift * ny);
        edge_turn.push(((cl - 0.5).abs() * 5.0).clamp(0.0, 1.0));

        let xi = (idx % size) as isize;
        let yi = (idx / size) as isize;
        let mut sharp_acc = 0.0f32;
        let mut sharp_cnt = 0.0f32;
        for dyi in -1..=1 {
            let nyi = yi + dyi;
            if nyi < 0 || nyi >= size as isize {
                continue;
            }
            for dxi in -1..=1 {
                let nxi = xi + dxi;
                if nxi < 0 || nxi >= size as isize {
                    continue;
                }
                let nidx = nyi as usize * size + nxi as usize;
                if fg_mask[nidx] {
                    sharp_acc += pixel_convex_excess[nidx];
                    sharp_cnt += 1.0;
                }
            }
        }
        edge_sharp.push(if sharp_cnt > 0.0 {
            sharp_acc / sharp_cnt
        } else {
            0.0
        });
    }

    // Soft bilinear-interpolated bbox-aligned 4x4 Spatial HOG (on fine-smoothed gradients)
    // + Global 16-bin arc orientation histogram (on raw Sobel for sharp corner/arc separation).
    let mut hog_4x4 = [0.0f32; 128];
    let mut hog_cell_energy = [0.0f32; 16];
    let mut angle_hist_16 = [0.0f32; 16];
    let mut total_hog_mag = 0.0f32;
    let mut total_raw_mag = 0.0f32;

    let bx0 = min_x.saturating_sub(1);
    let by0 = min_y.saturating_sub(1);
    let bx1 = (max_x + 1).min(size.saturating_sub(1));
    let by1 = (max_y + 1).min(size.saturating_sub(1));
    let bw = (bx1 - bx0 + 1).max(1) as f32;
    let bh = (by1 - by0 + 1).max(1) as f32;
    let inv_two_pi = 1.0 / std::f32::consts::TAU;

    for y in by0..=by1 {
        let cy_pos = (((y - by0) as f32 + 0.5) / bh * 4.0 - 0.5).clamp(0.0, 3.0);
        let cy0 = (cy_pos.floor() as usize).min(3);
        let cy1 = (cy0 + 1).min(3);
        let wy1 = cy_pos - cy0 as f32;
        let wy0 = 1.0 - wy1;

        for x in bx0..=bx1 {
            let idx = y * size + x;

            // Bilinear spatial HOG on fine-smoothed gradients
            let fdx = gx_fine_f[idx];
            let fdy = gy_fine_f[idx];
            let fmag = fdx.hypot(fdy);
            if fmag >= 0.05 {
                total_hog_mag += fmag;
                let mut ftheta = fdy.atan2(fdx);
                if ftheta < 0.0 {
                    ftheta += std::f32::consts::TAU;
                }
                let fnorm_t = (ftheta * inv_two_pi).clamp(0.0, 0.999999);
                let pos8 = fnorm_t * 8.0;
                let b0 = (pos8.floor() as usize) % 8;
                let b1 = (b0 + 1) % 8;
                let frac8 = pos8 - pos8.floor();
                let w_b0 = 1.0 - frac8;
                let w_b1 = frac8;

                let cx_pos = (((x - bx0) as f32 + 0.5) / bw * 4.0 - 0.5).clamp(0.0, 3.0);
                let cx0 = (cx_pos.floor() as usize).min(3);
                let cx1 = (cx0 + 1).min(3);
                let wx1 = cx_pos - cx0 as f32;
                let wx0 = 1.0 - wx1;

                let cell_weights = [
                    (cy0 * 4 + cx0, wy0 * wx0),
                    (cy0 * 4 + cx1, wy0 * wx1),
                    (cy1 * 4 + cx0, wy1 * wx0),
                    (cy1 * 4 + cx1, wy1 * wx1),
                ];
                for &(cid, cw) in &cell_weights {
                    if cw > 1e-4 {
                        let m = fmag * cw;
                        hog_4x4[cid * 8 + b0] += m * w_b0;
                        hog_4x4[cid * 8 + b1] += m * w_b1;
                        hog_cell_energy[cid] += m;
                    }
                }
            }

            // Global 16-bin orientation histogram (22.5° bins) on raw Sobel
            let rdx = gx_raw[idx];
            let rdy = gy_raw[idx];
            let rmag = rdx.hypot(rdy);
            if rmag >= 0.08 {
                total_raw_mag += rmag;
                let mut theta = rdy.atan2(rdx);
                if theta < 0.0 {
                    theta += std::f32::consts::TAU;
                }
                let norm_t = (theta * inv_two_pi).clamp(0.0, 0.999999);
                let pos16 = norm_t * 16.0;
                let g0 = (pos16.floor() as usize) % 16;
                let g1 = (g0 + 1) % 16;
                let frac16 = pos16 - pos16.floor();
                angle_hist_16[g0] += rmag * (1.0 - frac16);
                angle_hist_16[g1] += rmag * frac16;
            }
        }
    }

    for cell in 0..16 {
        let e = hog_cell_energy[cell];
        if e > 1e-4 {
            let inv = 1.0 / e;
            for b in 0..8 {
                hog_4x4[cell * 8 + b] *= inv;
            }
            hog_cell_energy[cell] = e / total_hog_mag.max(1e-4);
        }
    }

    let mut curved_arc_frac = 0.0f32;
    let mut diag45_frac = 0.0f32;
    let mut cardinal_frac = 0.0f32;
    if total_raw_mag > 1e-4 {
        let inv = 1.0 / total_raw_mag;
        for (i, slot) in angle_hist_16.iter_mut().enumerate() {
            *slot *= inv;
            if i % 2 == 1 {
                curved_arc_frac += *slot;
            } else if i % 4 == 2 {
                diag45_frac += *slot;
            } else {
                cardinal_frac += *slot;
            }
        }
    }

    let corner_sig = CornerSignature {
        convex_sharp_peak,
        convex_sharp_mass,
        curved_arc_frac,
        diag45_frac,
        cardinal_frac,
        reliability: corner_reliability,
    };

    GlyphFeatures {
        size,
        pixels,
        bbox: (min_x, min_y, max_x, max_y),
        edge_indices,
        dist_map_u8,
        nearest_edge,
        edge_nx,
        edge_ny,
        edge_sharp,
        edge_turn,
        tsdf_i8,
        blur_med_u8,
        gx_fine_i8,
        gy_fine_i8,
        grad_fine_norm,
        gx_med_i8,
        gy_med_i8,
        grad_med_norm,
        coarse_size,
        coarse_gx,
        coarse_gy,
        coarse_blur,
        hog_4x4,
        hog_cell_energy,
        angle_hist_16,
        corner_sig,
        stroke_sig,
    }
}

fn prepare_query_sample(raw: &GlyphQuerySample) -> Result<NormalizedQuerySample, String> {
    let ch = raw
        .ch
        .chars()
        .find(|c| !c.is_whitespace())
        .ok_or_else(|| "请输入有效的单个字符".to_string())?;
    let size = if raw.size >= 24 && raw.size <= 96 {
        raw.size
    } else {
        CANONICAL_SIZE
    };
    if raw.pixels.len() != size * size {
        return Err(format!(
            "字符「{}」的像素尺寸不匹配：期望 {}，实际 {}",
            ch,
            size * size,
            raw.pixels.len()
        ));
    }

    let features = extract_glyph_features(raw.pixels.clone(), size);

    Ok(NormalizedQuerySample {
        ch,
        size,
        features,
        aspect_ratio: raw.aspect_ratio.clamp(0.05, 10.0),
        ink_density: raw.ink_density.clamp(0.0, 1.0),
    })
}

fn trimmed_tail_mean(dists: &mut [f32]) -> f32 {
    if dists.is_empty() {
        return 16.0;
    }
    dists.sort_unstable_by(|a, b| a.total_cmp(b));
    let n = dists.len();
    let start = ((n as f32) * 0.83).floor() as usize;
    let end = (((n as f32) * 0.98).ceil() as usize).clamp(start + 1, n);
    let slice = &dists[start.min(n - 1)..end];
    slice.iter().sum::<f32>() / (slice.len().max(1) as f32)
}

/// Fast 2-stage optimal translation `(dx, dy)` in `[-3..=3] x [-3..=3]` so 1–3px real-world
/// screenshot bbox quantization / noise offsets never degrade stroke alignment.
/// Convention: query pixel `(x, y)` matches candidate pixel `(x + dx, y + dy)`.
fn find_best_translation(qf: &GlyphFeatures, cf: &GlyphFeatures) -> (isize, isize) {
    let cs = qf.coarse_size as isize;
    let mut best_cdx = 0isize;
    let mut best_cdy = 0isize;
    let mut best_coarse = f32::NEG_INFINITY;

    for cdy in -1isize..=1 {
        let y0 = (0isize).max(-cdy);
        let y1 = (cs - 1).min(cs - 1 - cdy);
        for cdx in -1isize..=1 {
            let x0 = (0isize).max(-cdx);
            let x1 = (cs - 1).min(cs - 1 - cdx);
            let mut gdot = 0.0f32;
            let mut bdot = 0.0f32;
            for y in y0..=y1 {
                let qrow = (y * cs) as usize;
                let crow = ((y + cdy) * cs) as usize;
                for x in x0..=x1 {
                    let qi = qrow + x as usize;
                    let ci = crow + (x + cdx) as usize;
                    gdot += (qf.coarse_gx[qi] as f32) * (cf.coarse_gx[ci] as f32)
                        + (qf.coarse_gy[qi] as f32) * (cf.coarse_gy[ci] as f32);
                    bdot += (qf.coarse_blur[qi] as f32) * (cf.coarse_blur[ci] as f32);
                }
            }
            // Mild zero-shift tie-breaker only
            let shift_bias = 1.0 - 0.004 * ((cdx * cdx + cdy * cdy) as f32);
            let obj = (gdot * 3.0 + bdot * 0.25) * shift_bias;
            if obj > best_coarse {
                best_coarse = obj;
                best_cdx = cdx;
                best_cdy = cdy;
            }
        }
    }

    let size = qf.size as isize;
    let ux0 = qf.bbox.0.min(cf.bbox.0).saturating_sub(2) as isize;
    let uy0 = qf.bbox.1.min(cf.bbox.1).saturating_sub(2) as isize;
    let ux1 = (qf.bbox.2.max(cf.bbox.2) + 2).min(qf.size - 1) as isize;
    let uy1 = (qf.bbox.3.max(cf.bbox.3) + 2).min(qf.size - 1) as isize;

    let base_dx = best_cdx * 2;
    let base_dy = best_cdy * 2;
    let mut best_dx = base_dx.clamp(-3, 3);
    let mut best_dy = base_dy.clamp(-3, 3);
    let mut best_fine = f32::NEG_INFINITY;

    for dy in (base_dy - 1).max(-3)..=(base_dy + 1).min(3) {
        let y_start = ux_clamp_lo(uy0, -dy, 0);
        let y_end = ux_clamp_hi(uy1, size - 1 - dy, size - 1);
        for dx in (base_dx - 1).max(-3)..=(base_dx + 1).min(3) {
            let x_start = ux_clamp_lo(ux0, -dx, 0);
            let x_end = ux_clamp_hi(ux1, size - 1 - dx, size - 1);
            let mut gdot_m = 0.0f32;
            let mut gdot_f = 0.0f32;
            let mut y = y_start;
            while y <= y_end {
                let qrow = (y * size) as usize;
                let crow = ((y + dy) * size) as usize;
                let mut x = x_start;
                while x <= x_end {
                    let qi = qrow + x as usize;
                    let ci = crow + (x + dx) as usize;
                    gdot_m += (qf.gx_med_i8[qi] as f32) * (cf.gx_med_i8[ci] as f32)
                        + (qf.gy_med_i8[qi] as f32) * (cf.gy_med_i8[ci] as f32);
                    gdot_f += (qf.gx_fine_i8[qi] as f32) * (cf.gx_fine_i8[ci] as f32)
                        + (qf.gy_fine_i8[qi] as f32) * (cf.gy_fine_i8[ci] as f32);
                    x += 2;
                }
                y += 2;
            }
            let shift_bias = 1.0 - 0.002 * ((dx * dx + dy * dy) as f32);
            let obj = (0.68 * gdot_m + 0.32 * gdot_f) * shift_bias;
            if obj > best_fine {
                best_fine = obj;
                best_dx = dx;
                best_dy = dy;
            }
        }
    }

    (best_dx, best_dy)
}

#[inline]
fn ux_clamp_lo(a: isize, b: isize, min_v: isize) -> isize {
    a.max(b).max(min_v)
}

#[inline]
fn ux_clamp_hi(a: isize, b: isize, max_v: isize) -> isize {
    a.min(b).min(max_v)
}

fn score_glyph_pair(q: &NormalizedQuerySample, cand: &RasterizedGlyph) -> f32 {
    let qf = &q.features;
    let cf = &cand.features;
    let size = q.size;
    if qf.edge_indices.is_empty() || cf.edge_indices.is_empty() || cf.size != size {
        return 0.0;
    }
    let size_i = size as isize;
    let inv_dist_q = 1.0 / DIST_QUANT_SCALE;
    let inv_tsdf_q = 1.0 / TSDF_QUANT_SCALE;

    // 0. Optimal small translation alignment (absorbs 1–3px real-world screenshot bbox quantization)
    let (dx, dy) = find_best_translation(qf, cf);

    // 1. Shift-Aligned Multi-Scale Gradient Vector Correlation + TSDF (ZNCC & L1) + Balanced Soft IoU & Blurred ZNCC
    let ux0 = qf.bbox.0.min(cf.bbox.0).saturating_sub(3);
    let uy0 = qf.bbox.1.min(cf.bbox.1).saturating_sub(3);
    let ux1 = (qf.bbox.2.max(cf.bbox.2) + 3).min(size - 1);
    let uy1 = (qf.bbox.3.max(cf.bbox.3) + 3).min(size - 1);

    let mut gdot_fine = 0.0f32;
    let mut gdot_med = 0.0f32;

    let mut fg_inter = 0.0f32;
    let mut fg_union = 0.0f32;
    let mut bg_inter = 0.0f32;
    let mut bg_union = 0.0f32;

    let mut sdf_l1_sum = 0.0f32;
    let mut sdf_q_sum = 0.0f32;
    let mut sdf_c_sum = 0.0f32;
    let mut sdf_qq_sum = 0.0f32;
    let mut sdf_cc_sum = 0.0f32;
    let mut sdf_qc_sum = 0.0f32;

    let mut bm_q_sum = 0.0f32;
    let mut bm_c_sum = 0.0f32;
    let mut bm_qq_sum = 0.0f32;
    let mut bm_cc_sum = 0.0f32;
    let mut bm_qc_sum = 0.0f32;
    let mut roi_count = 0.0f32;

    for y in uy0..=uy1 {
        let qrow = y * size;
        let cy = y as isize + dy;
        let cy_in = cy >= 0 && cy < size_i;
        let crow = if cy_in { (cy as usize) * size } else { 0 };
        for x in ux0..=ux1 {
            let qi = qrow + x;
            let cx = x as isize + dx;
            let in_bounds = cy_in && cx >= 0 && cx < size_i;

            let (qv, cv, qs, cs, qbm, cbm) = if in_bounds {
                let ci = crow + cx as usize;
                gdot_fine += (qf.gx_fine_i8[qi] as f32) * (cf.gx_fine_i8[ci] as f32)
                    + (qf.gy_fine_i8[qi] as f32) * (cf.gy_fine_i8[ci] as f32);
                gdot_med += (qf.gx_med_i8[qi] as f32) * (cf.gx_med_i8[ci] as f32)
                    + (qf.gy_med_i8[qi] as f32) * (cf.gy_med_i8[ci] as f32);
                (
                    (qf.pixels[qi] as f32) * (1.0 / 255.0),
                    (cf.pixels[ci] as f32) * (1.0 / 255.0),
                    (qf.tsdf_i8[qi] as f32) * inv_tsdf_q,
                    (cf.tsdf_i8[ci] as f32) * inv_tsdf_q,
                    (qf.blur_med_u8[qi] as f32) * (1.0 / 255.0),
                    (cf.blur_med_u8[ci] as f32) * (1.0 / 255.0),
                )
            } else {
                (
                    (qf.pixels[qi] as f32) * (1.0 / 255.0),
                    0.0,
                    (qf.tsdf_i8[qi] as f32) * inv_tsdf_q,
                    -6.0,
                    (qf.blur_med_u8[qi] as f32) * (1.0 / 255.0),
                    0.0,
                )
            };

            fg_inter += qv.min(cv);
            fg_union += qv.max(cv);
            let qbg = 1.0 - qv;
            let cbg = 1.0 - cv;
            bg_inter += qbg.min(cbg);
            bg_union += qbg.max(cbg);

            sdf_l1_sum += (qs - cs).abs();
            sdf_q_sum += qs;
            sdf_c_sum += cs;
            sdf_qq_sum += qs * qs;
            sdf_cc_sum += cs * cs;
            sdf_qc_sum += qs * cs;

            bm_q_sum += qbm;
            bm_c_sum += cbm;
            bm_qq_sum += qbm * qbm;
            bm_cc_sum += cbm * cbm;
            bm_qc_sum += qbm * cbm;
            roi_count += 1.0;
        }
    }

    let grad_fine_sim = (gdot_fine / (qf.grad_fine_norm * cf.grad_fine_norm)).clamp(0.0, 1.0);
    let grad_med_sim = (gdot_med / (qf.grad_med_norm * cf.grad_med_norm)).clamp(0.0, 1.0);
    let grad_field_sim = 0.50 * grad_fine_sim + 0.50 * grad_med_sim;

    let inv_n = 1.0 / roi_count.max(1.0);
    let sdf_l1 = sdf_l1_sum * inv_n;
    let sdf_l1_sim = (-sdf_l1 / 1.55).exp();
    let sdf_cov = sdf_qc_sum - sdf_q_sum * sdf_c_sum * inv_n;
    let sdf_var_q = (sdf_qq_sum - sdf_q_sum * sdf_q_sum * inv_n).max(1e-6);
    let sdf_var_c = (sdf_cc_sum - sdf_c_sum * sdf_c_sum * inv_n).max(1e-6);
    let sdf_zncc_sim = (sdf_cov / (sdf_var_q * sdf_var_c).sqrt()).clamp(0.0, 1.0);
    let sdf_sim = 0.62 * sdf_zncc_sim + 0.38 * sdf_l1_sim;

    let fg_iou = if fg_union > 1e-3 { fg_inter / fg_union } else { 0.0 };
    let bg_iou = if bg_union > 1e-3 { bg_inter / bg_union } else { 0.0 };
    let bg_w = (0.5 * (q.ink_density + cand.ink_density)).clamp(0.15, 0.55);
    let balanced_iou_sim = (1.0 - bg_w) * fg_iou + bg_w * bg_iou;

    let bm_cov = bm_qc_sum - bm_q_sum * bm_c_sum * inv_n;
    let bm_var_q = (bm_qq_sum - bm_q_sum * bm_q_sum * inv_n).max(1e-6);
    let bm_var_c = (bm_cc_sum - bm_c_sum * bm_c_sum * inv_n).max(1e-6);
    let blur_zncc_sim = (bm_cov / (bm_var_q * bm_var_c).sqrt()).clamp(0.0, 1.0);
    let silhouette_sim = 0.52 * balanced_iou_sim + 0.48 * blur_zncc_sim;

    // 2. Shift-Aligned Corner-Weighted Symmetric Chamfer + Trimmed-Tail Hausdorff + Edge Normals & Local Corners
    let mut wsum_q = 0.0f32;
    let mut dsum_q = 0.0f32;
    let mut nsum_q = 0.0f32;
    let mut cwsum_q = 0.0f32;
    let mut csim_q = 0.0f32;
    let mut dists_q = Vec::with_capacity(qf.edge_indices.len());

    for (e, &pix) in qf.edge_indices.iter().enumerate() {
        let qidx = pix as usize;
        let qx = (qidx % size) as isize;
        let qy = (qidx / size) as isize;
        let cx = (qx + dx).clamp(0, size_i - 1) as usize;
        let cy = (qy + dy).clamp(0, size_i - 1) as usize;
        let cidx = cy * size + cx;

        let d = (cf.dist_map_u8[cidx] as f32 * inv_dist_q).min(20.0);
        dists_q.push(d);

        let w = 1.0 + 2.0 * qf.edge_turn[e];
        dsum_q += w * d;
        wsum_q += w;

        let j = cf.nearest_edge[cidx] as usize;
        if j < cf.edge_indices.len() {
            let ndot = (qf.edge_nx[e] * cf.edge_nx[j] + qf.edge_ny[e] * cf.edge_ny[j]).clamp(0.0, 1.0);
            nsum_q += ndot;

            let max_s = qf.edge_sharp[e].max(cf.edge_sharp[j]);
            let turn_w = qf.edge_turn[e].max(cf.edge_turn[j]);
            let cw = 0.05 + 0.7 * turn_w + 12.0 * max_s;
            let s_diff = (qf.edge_sharp[e] - cf.edge_sharp[j]).abs();
            csim_q += cw * (-s_diff * 12.0).exp();
            cwsum_q += cw;
        }
    }

    let mut wsum_c = 0.0f32;
    let mut dsum_c = 0.0f32;
    let mut nsum_c = 0.0f32;
    let mut cwsum_c = 0.0f32;
    let mut csim_c = 0.0f32;
    let mut dists_c = Vec::with_capacity(cf.edge_indices.len());

    for (e, &pix) in cf.edge_indices.iter().enumerate() {
        let cidx = pix as usize;
        let cx = (cidx % size) as isize;
        let cy = (cidx / size) as isize;
        let qx = (cx - dx).clamp(0, size_i - 1) as usize;
        let qy = (cy - dy).clamp(0, size_i - 1) as usize;
        let qidx = qy * size + qx;

        let d = (qf.dist_map_u8[qidx] as f32 * inv_dist_q).min(20.0);
        dists_c.push(d);

        let w = 1.0 + 2.0 * cf.edge_turn[e];
        dsum_c += w * d;
        wsum_c += w;

        let j = qf.nearest_edge[qidx] as usize;
        if j < qf.edge_indices.len() {
            let ndot = (cf.edge_nx[e] * qf.edge_nx[j] + cf.edge_ny[e] * qf.edge_ny[j]).clamp(0.0, 1.0);
            nsum_c += ndot;

            let max_s = cf.edge_sharp[e].max(qf.edge_sharp[j]);
            let turn_w = cf.edge_turn[e].max(qf.edge_turn[j]);
            let cw = 0.05 + 0.7 * turn_w + 12.0 * max_s;
            let s_diff = (cf.edge_sharp[e] - qf.edge_sharp[j]).abs();
            csim_c += cw * (-s_diff * 12.0).exp();
            cwsum_c += cw;
        }
    }

    let mean_d = 0.5 * (dsum_q / wsum_q.max(1e-4) + dsum_c / wsum_c.max(1e-4));
    let tail_d = 0.5 * (trimmed_tail_mean(&mut dists_q) + trimmed_tail_mean(&mut dists_c));
    let chamfer_sim = 0.55 * (-mean_d / 2.8).exp() + 0.45 * (-tail_d / 5.4).exp();

    let normal_sim = 0.5
        * (nsum_q / qf.edge_indices.len() as f32 + nsum_c / cf.edge_indices.len() as f32);
    let local_corner_sim = 0.5 * (csim_q / cwsum_q.max(1e-4) + csim_c / cwsum_c.max(1e-4));

    // 3. Soft-Bilinear 4x4 Spatial HOG + 16-bin Arc-Orientation Bhattacharyya Similarity
    let mut hog_sum = 0.0f32;
    let mut active_cells = 0.0f32;
    for cell in 0..16 {
        let qe = qf.hog_cell_energy[cell];
        let ce = cf.hog_cell_energy[cell];
        if qe < 0.010 && ce < 0.010 {
            continue;
        }
        active_cells += 1.0;
        if qe >= 0.010 && ce >= 0.010 {
            let mut bc = 0.0f32;
            let base = cell * 8;
            for b in 0..8 {
                bc += (qf.hog_4x4[base + b] * cf.hog_4x4[base + b]).sqrt();
            }
            hog_sum += bc.clamp(0.0, 1.0);
        }
    }
    let hog_4x4_sim = if active_cells > 0.0 {
        hog_sum / active_cells
    } else {
        0.0
    };

    let mut hist16_bc = 0.0f32;
    for b in 0..16 {
        hist16_bc += (qf.angle_hist_16[b] * cf.angle_hist_16[b]).sqrt();
    }
    let spatial_hog_sim = 0.68 * hog_4x4_sim + 0.32 * hist16_bc.clamp(0.0, 1.0);

    // 4. Stroke Geometry & Horizontal/Vertical Stroke Contrast (separates Songti/Serif vs Heiti/Sans & weights)
    let qst = qf.stroke_sig;
    let cst = cf.stroke_sig;
    let stroke_r_diff =
        (qst.median_stroke_r - cst.median_stroke_r).abs() / qst.median_stroke_r.max(cst.median_stroke_r).max(1.4);
    let stroke_w_sim = (-stroke_r_diff * 1.35).exp();
    let stroke_cv_sim = (-(qst.stroke_cv - cst.stroke_cv).abs() * 2.0).exp();
    let stroke_sim = if qst.hv_valid && cst.hv_valid {
        let hv_sim = (-(qst.hv_ratio - cst.hv_ratio).abs() * 5.2).exp();
        0.38 * stroke_w_sim + 0.24 * stroke_cv_sim + 0.38 * hv_sim
    } else {
        0.62 * stroke_w_sim + 0.38 * stroke_cv_sim
    };

    // 5. Deadzoned Corner-Style Contradiction Gate:
    //    Only fires when BOTH glyphs are thick rectilinear/cardinal-dominant shapes (`reliability > 0.4`
    //    and `cardinal_frac >= 0.55`) AND one is unambiguously smooth-rounded while the other is
    //    unambiguously sharp 90° or 45°-chamfered. Zero false penalty on blurred sharp fonts or curved letters ('8','e','A').
    let qs = qf.corner_sig;
    let cs = cf.corner_sig;
    let corner_rel = qs.reliability.min(cs.reliability);
    let cardinal_gate = ((qs.cardinal_frac.min(cs.cardinal_frac) - 0.52) / 0.16).clamp(0.0, 1.0);
    let style_applicable = corner_rel * cardinal_gate;

    let compute_roundedness = |s: CornerSignature| -> f32 {
        let peak_ind = ((s.convex_sharp_peak - 0.035) / 0.085).clamp(0.0, 1.0);
        let mass_ind = ((s.convex_sharp_mass - 0.15) / 0.32).clamp(0.0, 1.0);
        let sharp_ind = 0.60 * peak_ind + 0.40 * mass_ind;
        let arc_ratio = s.curved_arc_frac / (s.curved_arc_frac + s.diag45_frac + 0.02);
        let arc_ind = ((s.curved_arc_frac - 0.055) / 0.055).clamp(0.0, 1.0)
            * ((arc_ratio - 0.46) / 0.18).clamp(0.0, 1.0);
        0.55 * (1.0 - sharp_ind) + 0.45 * arc_ind
    };

    let q_round = compute_roundedness(qs);
    let c_round = compute_roundedness(cs);
    let round_diff = (q_round - c_round).abs();
    // Deadzone 0.42 ignores blur/low-res rounding on sharp fonts; fires at 1.0 on genuine rounded vs sharp/chamfered (~0.90-1.00).
    let round_contradiction = ((round_diff - 0.42) / 0.44).clamp(0.0, 1.0);
    let local_contradiction = ((1.0 - local_corner_sim - 0.28) / 0.48).clamp(0.0, 1.0);
    let total_contradiction = style_applicable * (0.85 * round_contradiction + 0.15 * local_contradiction);

    // 6. Aspect ratio & ink density agreement
    let ratio_log_diff = (q.aspect_ratio.max(0.05) / cand.aspect_ratio.max(0.05))
        .ln()
        .abs();
    let aspect_sim = (-ratio_log_diff * 2.2).exp();
    let ink_sim = (1.0 - (q.ink_density - cand.ink_density).abs() * 1.5).clamp(0.0, 1.0);
    let proportion_sim = 0.72 * aspect_sim + 0.28 * ink_sim;

    let base_combined = 0.28 * grad_field_sim
        + 0.21 * sdf_sim
        + 0.14 * chamfer_sim
        + 0.10 * silhouette_sim
        + 0.08 * spatial_hog_sim
        + 0.07 * stroke_sim
        + 0.06 * proportion_sim
        + 0.06 * normal_sim;

    let style_gate = 1.0 - 0.36 * total_contradiction;
    let combined = base_combined * style_gate;

    (combined * 100.0).clamp(0.0, 100.0)
}

fn aggregate_char_scores(scores: &[f32]) -> f32 {
    if scores.is_empty() {
        return 0.0;
    }
    if scores.len() == 1 {
        return (scores[0] * 10.0).round() / 10.0;
    }
    let sum: f32 = scores.iter().sum();
    let mean = sum / scores.len() as f32;
    let min_v = scores.iter().copied().fold(f32::INFINITY, f32::min);
    let blended = 0.80 * mean + 0.20 * min_v;
    (blended * 10.0).round() / 10.0
}

fn estimate_expected_ink_density(weight_class: i32) -> f32 {
    let w = (weight_class.clamp(100, 950) as f32 - 100.0) / 850.0;
    0.16 + w * 0.34
}

fn compute_coarse_metric_score(
    font: &FontRecord,
    avg_query_aspect: f32,
    avg_query_ink: f32,
    chars: &[char],
) -> (f32, f32) {
    let has_cjk = chars.iter().any(|&c| is_cjk_ideograph(c));
    let has_latin = chars
        .iter()
        .any(|&c| classify_char_script(c) == CharScriptKind::LatinOrDigit);

    // Only compare single-char aspect against font's probe width_ratio when the query char has a
    // typical near-square aspect (characters like '一', '1', 'I', 'W' have extreme natural aspects).
    let aspect_comparable = if has_cjk {
        (0.58..=1.42).contains(&avg_query_aspect)
    } else {
        (0.48..=1.35).contains(&avg_query_aspect)
    };

    let mut aspect_diff = 0.0f32;
    let aspect_score = if font.width_ratio > 0.05 && aspect_comparable {
        let log_diff = (avg_query_aspect.max(0.05) / font.width_ratio.max(0.05))
            .ln()
            .abs();
        aspect_diff = (avg_query_aspect - font.width_ratio).abs();
        (-log_diff * 1.15).exp()
    } else {
        0.72
    };

    let expected_ink = estimate_expected_ink_density(font.weight_class);
    let mut weight_score = (1.0 - (avg_query_ink - expected_ink).abs() * 1.35).clamp(0.0, 1.0);
    // Most Chinese display/rounded/bold fonts leave OS/2 usWeightClass at 400; do not drop them in Stage-1.
    if has_cjk && font.weight_class == 400 {
        weight_score = weight_score.max(0.75);
    }

    let script_bonus = if font.detected_scripts.is_empty() {
        0.75
    } else if has_cjk {
        if font
            .detected_scripts
            .iter()
            .any(|s| matches!(s.as_str(), "zh_hans" | "zh_hant" | "ja" | "cjk"))
        {
            1.0
        } else {
            0.20
        }
    } else if has_latin {
        if font
            .detected_scripts
            .iter()
            .any(|s| matches!(s.as_str(), "en" | "latin" | "zh_hans" | "zh_hant" | "ja"))
        {
            0.95
        } else {
            0.60
        }
    } else {
        0.80
    };

    // Slight Stage-1 ordering boost for installed/activated fonts so the live top-K stream surfaces
    // likely local matches within the first ~200ms (never affects exact glyph score).
    let availability_bonus = if font.is_installed || font.is_activated {
        1.0
    } else {
        0.82
    };

    let score = (0.36 * aspect_score
        + 0.24 * weight_score
        + 0.28 * script_bonus
        + 0.12 * availability_bonus)
        * 100.0;
    ((score * 10.0).round() / 10.0, (aspect_diff * 1000.0).round() / 1000.0)
}

fn evaluate_cached_glyphs_against_samples(
    font: &FontRecord,
    cache_id: &str,
    samples: &[NormalizedQuerySample],
    source_scope: &str,
    metric_score: f32,
) -> Option<Option<FontImageMatchCandidate>> {
    // Returns:
    // - None => cache miss (at least one sample needs disk read + rasterization)
    // - Some(None) => cached negative hit (font does not contain one of the characters)
    // - Some(Some(candidate)) => all samples served from RAM cache with 0 disk I/O!
    let mut cached_glyphs: Vec<Arc<RasterizedGlyph>> = Vec::with_capacity(samples.len());
    for sample in samples {
        let key = (cache_id.to_string(), sample.ch, sample.size);
        match cache_lookup_glyph(&key) {
            Some(Some(g)) => cached_glyphs.push(g),
            Some(None) => return Some(None),
            None => return None,
        }
    }

    let mut per_char_scores = Vec::with_capacity(samples.len());
    let mut total_aspect_diff = 0.0f32;
    let mut matched_chars = Vec::with_capacity(samples.len());
    let mut overlay_svgs = Vec::with_capacity(samples.len());

    for (sample, cand_glyph) in samples.iter().zip(cached_glyphs.iter()) {
        let g_score = score_glyph_pair(sample, cand_glyph);
        per_char_scores.push(g_score);
        total_aspect_diff += (sample.aspect_ratio - cand_glyph.aspect_ratio).abs();
        matched_chars.push(sample.ch.to_string());
        overlay_svgs.push(cand_glyph.overlay_svg.clone());
    }

    let n = samples.len().max(1) as f32;
    let glyph_score = aggregate_char_scores(&per_char_scores);
    let aspect_diff = ((total_aspect_diff / n) * 1000.0).round() / 1000.0;
    let final_score = glyph_score;

    Some(Some(FontImageMatchCandidate {
        font: font.clone(),
        score: final_score,
        match_kind: "exact_glyph".to_string(),
        source_scope: source_scope.to_string(),
        glyph_score,
        metric_score,
        aspect_diff,
        can_deep_verify: false,
        matched_chars,
        overlay_svgs,
    }))
}

fn evaluate_font_bytes_against_samples(
    font: &FontRecord,
    bytes: &[u8],
    samples: &[NormalizedQuerySample],
    source_scope: &str,
    metric_score: f32,
    cache_id: Option<&str>,
) -> Option<FontImageMatchCandidate> {
    let face_idx = find_matching_face_index(bytes, font);
    let face = Face::parse(bytes, face_idx).ok()?;

    let mut per_char_scores = Vec::with_capacity(samples.len());
    let mut total_aspect_diff = 0.0f32;
    let mut matched_chars = Vec::with_capacity(samples.len());
    let mut overlay_svgs = Vec::with_capacity(samples.len());

    for sample in samples {
        let cand_glyph: Arc<RasterizedGlyph> = if let Some(cid) = cache_id {
            let key = (cid.to_string(), sample.ch, sample.size);
            if let Some(cached) = cache_lookup_glyph(&key) {
                cached?
            } else {
                let raster = rasterize_face_glyph(&face, sample.ch, sample.size).map(Arc::new);
                cache_store_glyph(key, raster.clone());
                raster?
            }
        } else {
            Arc::new(rasterize_face_glyph(&face, sample.ch, sample.size)?)
        };
        let g_score = score_glyph_pair(sample, &cand_glyph);
        per_char_scores.push(g_score);
        total_aspect_diff += (sample.aspect_ratio - cand_glyph.aspect_ratio).abs();
        matched_chars.push(sample.ch.to_string());
        overlay_svgs.push(cand_glyph.overlay_svg.clone());
    }

    let n = samples.len().max(1) as f32;
    let glyph_score = aggregate_char_scores(&per_char_scores);
    let aspect_diff = ((total_aspect_diff / n) * 1000.0).round() / 1000.0;
    let final_score = glyph_score;

    Some(FontImageMatchCandidate {
        font: font.clone(),
        score: final_score,
        match_kind: "exact_glyph".to_string(),
        source_scope: source_scope.to_string(),
        glyph_score,
        metric_score,
        aspect_diff,
        can_deep_verify: false,
        matched_chars,
        overlay_svgs,
    })
}

/// Fast SFNT partial-read pre-check for standalone `.ttf`/`.otf` files > 256 KB.
/// Reads only the SFNT table directory (~512 B) + `cmap` table (typically < 80 KB) to detect
/// definitively missing query characters without loading a 10-25 MB CJK font file from disk.
/// Returns `Some(missing_ch)` only when `cmap` parses cleanly and proves `missing_ch` is absent.
fn sfnt_quick_missing_char(path: &str, samples: &[NormalizedQuerySample]) -> Option<char> {
    use std::io::{Read, Seek, SeekFrom};

    let meta = std::fs::metadata(path).ok()?;
    if meta.len() < 256 * 1024 {
        return None;
    }
    let mut file = std::fs::File::open(path).ok()?;
    let mut header = [0u8; 12];
    file.read_exact(&mut header).ok()?;

    // Only single-face SFNT containers (`\x00\x01\x00\x00`, `OTTO`, `true`); skip TTC collections.
    let tag = &header[0..4];
    if tag != b"\x00\x01\x00\x00" && tag != b"OTTO" && tag != b"true" {
        return None;
    }
    let num_tables = u16::from_be_bytes([header[4], header[5]]) as usize;
    if num_tables == 0 || num_tables > 128 {
        return None;
    }
    let mut dir = vec![0u8; num_tables * 16];
    file.read_exact(&mut dir).ok()?;

    let mut cmap_offset = 0u64;
    let mut cmap_len = 0usize;
    for chunk in dir.chunks_exact(16) {
        if &chunk[0..4] == b"cmap" {
            cmap_offset = u32::from_be_bytes([chunk[8], chunk[9], chunk[10], chunk[11]]) as u64;
            cmap_len = u32::from_be_bytes([chunk[12], chunk[13], chunk[14], chunk[15]]) as usize;
            break;
        }
    }
    if cmap_len == 0 || cmap_len > 2 * 1024 * 1024 || cmap_offset + cmap_len as u64 > meta.len() {
        return None;
    }
    file.seek(SeekFrom::Start(cmap_offset)).ok()?;
    let mut cmap_bytes = vec![0u8; cmap_len];
    file.read_exact(&mut cmap_bytes).ok()?;

    let cmap = ttf_parser::cmap::Table::parse(&cmap_bytes)?;
    let mut has_unicode_subtable = false;
    for sub in cmap.subtables {
        if sub.is_unicode() {
            has_unicode_subtable = true;
            break;
        }
    }
    if !has_unicode_subtable {
        return None;
    }

    for sample in samples {
        let cp = sample.ch as u32;
        let mut found = false;
        for sub in cmap.subtables {
            if !sub.is_unicode() {
                continue;
            }
            if let Some(gid) = sub.glyph_index(cp) {
                if gid.0 != 0 {
                    found = true;
                    break;
                }
            }
        }
        if !found {
            return Some(sample.ch);
        }
    }
    None
}

fn scope_allows_font(font: &FontRecord, scope: &str, is_cloud: bool) -> bool {
    match scope {
        "local" => !is_remote_origin(font),
        "cloud" => is_cloud,
        "free_commercial" => is_free_commercial_font(font),
        _ => true,
    }
}

fn source_priority_rank(scope: &str) -> u8 {
    match scope {
        "installed" => 4,
        "local" => 3,
        "cloud_cached" => 2,
        "cloud_preview" => 1,
        _ => 0,
    }
}

fn is_covered_by_preview_base(chars: &[char]) -> bool {
    let base_set: HashSet<char> = BASE_PREVIEW_CHARS.chars().collect();
    chars.iter().all(|c| base_set.contains(c))
}

#[allow(dead_code)]
pub async fn match_fonts_by_glyphs(
    db: &Arc<Database>,
    settings: &AppSettings,
    req: FontImageMatchRequest,
) -> Result<FontImageMatchReport, String> {
    match_fonts_by_glyphs_with_progress(db, settings, req, Arc::new(|_| {})).await
}

pub async fn match_fonts_by_glyphs_with_progress(
    db: &Arc<Database>,
    settings: &AppSettings,
    req: FontImageMatchRequest,
    on_progress: Arc<dyn Fn(ImageMatchProgressEvent) + Send + Sync>,
) -> Result<FontImageMatchReport, String> {
    let started = Instant::now();
    if req.samples.is_empty() {
        return Err("请至少框选 1 个文字区域并输入对应字符".to_string());
    }
    if req.samples.len() > 4 {
        return Err("单次最多同时比对 4 个字符".to_string());
    }

    on_progress(ImageMatchProgressEvent {
        phase: "preparing".to_string(),
        current: 0,
        total: 0,
        matched: 0,
        current_item: String::new(),
        elapsed_ms: 0,
        partial_results: None,
    });

    let mut samples = Vec::with_capacity(req.samples.len());
    for raw in &req.samples {
        samples.push(prepare_query_sample(raw)?);
    }

    let query_chars: Vec<char> = samples.iter().map(|s| s.ch).collect();
    let query_char_strings: Vec<String> = query_chars.iter().map(|c| c.to_string()).collect();
    let preview_subset_all_covered = is_covered_by_preview_base(&query_chars);

    let avg_aspect =
        samples.iter().map(|s| s.aspect_ratio).sum::<f32>() / (samples.len() as f32);
    let avg_ink = samples.iter().map(|s| s.ink_density).sum::<f32>() / (samples.len() as f32);

    let scope = req.scope.trim().to_ascii_lowercase();
    let limit = req.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, 100);
    let max_local = req
        .max_local_candidates
        .unwrap_or(DEFAULT_MAX_LOCAL_CANDIDATES);
    let max_cloud_preview = req
        .max_cloud_preview_fetches
        .unwrap_or(DEFAULT_MAX_CLOUD_PREVIEW_FETCHES)
        .min(48);

    let deep_ids: HashSet<String> = req
        .deep_cloud_font_ids
        .unwrap_or_default()
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .take(MAX_DEEP_CLOUD_VERIFICATIONS)
        .collect();

    let all_fonts = db.get_all_fonts()?;
    let total_scanned = all_fonts.len();

    struct LocalCandidate {
        font: FontRecord,
        path: String,
        source_scope: String,
        metric_score: f32,
    }

    struct CloudCandidate {
        font: FontRecord,
        metric_score: f32,
        aspect_diff: f32,
        can_deep_verify: bool,
    }

    let mut local_pool: Vec<LocalCandidate> = Vec::new();
    let mut cloud_pool: Vec<CloudCandidate> = Vec::new();
    let mut deep_targets: Vec<(FontRecord, f32, f32)> = Vec::new();

    for font in all_fonts {
        let is_cloud = is_font_cloud(&font);
        if !scope_allows_font(&font, &scope, is_cloud) {
            continue;
        }
        if !script_plausible_for_font(&font, &query_chars) {
            continue;
        }
        if font.file_ext.eq_ignore_ascii_case("woff2") {
            continue;
        }

        let (metric_score, aspect_diff) =
            compute_coarse_metric_score(&font, avg_aspect, avg_ink, &query_chars);

        if is_cloud {
            if let Some(cached_path) = resolve_cached_cloud_path(db, &font) {
                let source_scope = if font.is_installed {
                    "installed"
                } else if !is_remote_origin(&font) {
                    "local"
                } else {
                    "cloud_cached"
                };
                local_pool.push(LocalCandidate {
                    font,
                    path: cached_path,
                    source_scope: source_scope.to_string(),
                    metric_score,
                });
                continue;
            }
            let downloadable = ensure_download_allowed(&font).is_ok();
            if deep_ids.contains(&font.id) && downloadable {
                deep_targets.push((font, metric_score, aspect_diff));
            } else {
                cloud_pool.push(CloudCandidate {
                    font,
                    metric_score,
                    aspect_diff,
                    can_deep_verify: downloadable,
                });
            }
        } else if Path::new(&font.file_path).is_file() {
            let source_scope = if font.is_installed {
                "installed"
            } else {
                "local"
            };
            let path = font.file_path.clone();
            local_pool.push(LocalCandidate {
                font,
                path,
                source_scope: source_scope.to_string(),
                metric_score,
            });
        }
    }

    // Download explicitly requested cloud fonts into cloud-cache for exact glyph verification.
    if !deep_targets.is_empty() {
        let sem = Arc::new(Semaphore::new(CLOUD_FETCH_CONCURRENCY));
        let mut join_set = tokio::task::JoinSet::new();
        for (font, metric_score, aspect_diff) in deep_targets {
            let sem_c = sem.clone();
            let db_c = db.clone();
            let cfg_c = settings.clone();
            join_set.spawn(async move {
                let _permit = sem_c.acquire().await.ok()?;
                match r2_sync::download_font_from_cloud(&db_c, &cfg_c, &font).await {
                    Ok(local_path) => Some((font, local_path, metric_score, aspect_diff)),
                    Err(_) => None,
                }
            });
        }
        while let Some(res) = join_set.join_next().await {
            if let Ok(Some((font, local_path, metric_score, _))) = res {
                local_pool.push(LocalCandidate {
                    font,
                    path: local_path,
                    source_scope: "cloud_cached".to_string(),
                    metric_score,
                });
            }
        }
    }

    // Sort local candidates by Stage-1 coarse score, deduplicate identical font files
    // (keeping highest-priority source: installed > local > cloud_cached), then cap.
    local_pool.sort_by(|a, b| {
        b.metric_score
            .total_cmp(&a.metric_score)
            .then_with(|| source_priority_rank(&b.source_scope).cmp(&source_priority_rank(&a.source_scope)))
    });
    {
        let mut seen_local_sha: HashSet<String> = HashSet::new();
        let mut seen_local_ps: HashSet<String> = HashSet::new();
        // Sort by source priority first within same content so installed copy wins dedup.
        local_pool.sort_by(|a, b| {
            source_priority_rank(&b.source_scope)
                .cmp(&source_priority_rank(&a.source_scope))
                .then_with(|| b.metric_score.total_cmp(&a.metric_score))
        });
        local_pool.retain(|item| {
            let sha = item.font.file_sha256.trim().to_ascii_lowercase();
            if !sha.is_empty() && !seen_local_sha.insert(sha) {
                return false;
            }
            let ps = item.font.postscript_name.trim().to_ascii_lowercase();
            if !ps.is_empty() && !ps.contains('?') {
                let ps_key = format!("{}|{}", ps, item.font.subfamily.trim().to_ascii_lowercase());
                if !seen_local_ps.insert(ps_key) {
                    return false;
                }
            }
            true
        });
    }
    let local_total = local_pool.len();
    local_pool.sort_by(|a, b| b.metric_score.total_cmp(&a.metric_score));
    if max_local > 0 && local_pool.len() > max_local {
        // Keep top `max_local` uncached candidates PLUS every font already warm in RAM cache (0 disk I/O).
        let mut uncached_kept = 0usize;
        local_pool.retain(|item| {
            let cid = font_glyph_cache_id(&item.font, &item.path);
            let all_cached = samples.iter().all(|s| {
                cache_lookup_glyph(&(cid.clone(), s.ch, s.size)).is_some()
            });
            if all_cached {
                return true;
            }
            if uncached_kept < max_local {
                uncached_kept += 1;
                true
            } else {
                false
            }
        });
    }
    let local_evaluated = local_pool.len();

    // Group local fonts by file_path so TTC collections share a single disk read,
    // then rasterize & score across worker threads (serving cached glyphs with 0 disk I/O).
    let samples_arc = Arc::new(samples);
    let samples_for_local = samples_arc.clone();
    let progress_local = on_progress.clone();
    let live_top_k = Arc::new(Mutex::new(LiveTopK::new()));
    let live_top_k_local = live_top_k.clone();

    on_progress(ImageMatchProgressEvent {
        phase: "local".to_string(),
        current: 0,
        total: local_evaluated,
        matched: 0,
        current_item: String::new(),
        elapsed_ms: started.elapsed().as_millis() as u64,
        partial_results: None,
    });

    let mut exact_results: Vec<FontImageMatchCandidate> =
        tokio::task::spawn_blocking(move || -> Vec<FontImageMatchCandidate> {
            let mut by_path: HashMap<String, Vec<LocalCandidate>> = HashMap::new();
            for item in local_pool {
                by_path.entry(item.path.clone()).or_default().push(item);
            }
            let mut groups: Vec<(String, Vec<LocalCandidate>)> = by_path.into_iter().collect();
            if groups.is_empty() {
                return Vec::new();
            }
            // Preserve priority order (highest Stage-1 score & installed priority first) so live top-K
            // discovers likely local matches immediately instead of scanning HashMap buckets randomly.
            groups.sort_by(|a, b| {
                let best_score = |v: &[LocalCandidate]| {
                    v.iter()
                        .map(|c| c.metric_score)
                        .fold(f32::NEG_INFINITY, f32::max)
                };
                let best_rank = |v: &[LocalCandidate]| {
                    v.iter()
                        .map(|c| source_priority_rank(&c.source_scope))
                        .max()
                        .unwrap_or(0)
                };
                best_score(&b.1)
                    .total_cmp(&best_score(&a.1))
                    .then_with(|| best_rank(&b.1).cmp(&best_rank(&a.1)))
            });

            let workers = std::thread::available_parallelism()
                .map(|n| n.get())
                .unwrap_or(4)
                .clamp(2, 8)
                .min(groups.len());
            let next_group_idx = Arc::new(AtomicUsize::new(0));
            let done_counter = Arc::new(AtomicUsize::new(0));
            let matched_counter = Arc::new(AtomicUsize::new(0));
            let last_emit_ms = Arc::new(AtomicU64::new(0));

            let maybe_emit = |done_n: usize,
                              matched_n: usize,
                              item_name: &str,
                              force: bool,
                              last_emit: &AtomicU64,
                              top_k: &Mutex<LiveTopK>,
                              cb: &Arc<dyn Fn(ImageMatchProgressEvent) + Send + Sync>| {
                let now_ms = started.elapsed().as_millis() as u64;
                let prev = last_emit.load(Ordering::Relaxed);
                let should_emit = force
                    || done_n >= local_evaluated
                    || (now_ms.saturating_sub(prev) >= LIVE_EMIT_INTERVAL_MS
                        && last_emit
                            .compare_exchange(prev, now_ms, Ordering::Relaxed, Ordering::Relaxed)
                            .is_ok());
                if !should_emit {
                    return;
                }
                if force || done_n >= local_evaluated {
                    last_emit.store(now_ms, Ordering::Relaxed);
                }
                let partial = top_k.lock().ok().and_then(|mut l| l.snapshot_if_dirty());
                cb(ImageMatchProgressEvent {
                    phase: "local".to_string(),
                    current: done_n.min(local_evaluated),
                    total: local_evaluated,
                    matched: matched_n,
                    current_item: item_name.to_string(),
                    elapsed_ms: now_ms,
                    partial_results: partial,
                });
            };

            let groups_ref = groups.as_slice();
            std::thread::scope(|s| {
                let mut handles = Vec::new();
                for _ in 0..workers {
                    let samples_ref = samples_for_local.as_slice();
                    let next_idx = next_group_idx.clone();
                    let done_c = done_counter.clone();
                    let matched_c = matched_counter.clone();
                    let last_emit_c = last_emit_ms.clone();
                    let top_k_c = live_top_k_local.clone();
                    let cb = progress_local.clone();
                    handles.push(s.spawn(move || {
                        let mut out = Vec::new();
                        loop {
                            let gi = next_idx.fetch_add(1, Ordering::Relaxed);
                            if gi >= groups_ref.len() {
                                break;
                            }
                            let (path, candidates) = &groups_ref[gi];
                            // First serve any candidates already present in RAM glyph cache.
                            let mut uncached: Vec<&LocalCandidate> = Vec::new();
                            for c in candidates {
                                let cid = font_glyph_cache_id(&c.font, path);
                                if let Some(cached_opt) = evaluate_cached_glyphs_against_samples(
                                    &c.font,
                                    &cid,
                                    samples_ref,
                                    &c.source_scope,
                                    c.metric_score,
                                ) {
                                    let mut force_first = false;
                                    if let Some(hit) = cached_opt {
                                        let m = matched_c.fetch_add(1, Ordering::Relaxed) + 1;
                                        if m == 1 {
                                            force_first = true;
                                        }
                                        if let Ok(mut tk) = top_k_c.lock() {
                                            tk.push(hit.clone());
                                        }
                                        out.push(hit);
                                    }
                                    let done_n = done_c.fetch_add(1, Ordering::Relaxed) + 1;
                                    maybe_emit(
                                        done_n,
                                        matched_c.load(Ordering::Relaxed),
                                        &c.font.display_name,
                                        force_first,
                                        &last_emit_c,
                                        &top_k_c,
                                        &cb,
                                    );
                                } else {
                                    uncached.push(c);
                                }
                            }
                            if uncached.is_empty() {
                                continue;
                            }
                            // Fast partial-read cmap pre-check: avoid reading 10-25 MB files missing a query char.
                            if let Some(missing_ch) = sfnt_quick_missing_char(path, samples_ref) {
                                let sample_size =
                                    samples_ref.first().map(|s| s.size).unwrap_or(CANONICAL_SIZE);
                                for c in &uncached {
                                    let cid = font_glyph_cache_id(&c.font, path);
                                    cache_store_glyph((cid, missing_ch, sample_size), None);
                                }
                                let done_n = done_c.fetch_add(uncached.len(), Ordering::Relaxed)
                                    + uncached.len();
                                maybe_emit(
                                    done_n,
                                    matched_c.load(Ordering::Relaxed),
                                    "",
                                    false,
                                    &last_emit_c,
                                    &top_k_c,
                                    &cb,
                                );
                                continue;
                            }
                            let Ok(bytes) = std::fs::read(path) else {
                                let done_n = done_c.fetch_add(uncached.len(), Ordering::Relaxed)
                                    + uncached.len();
                                maybe_emit(
                                    done_n,
                                    matched_c.load(Ordering::Relaxed),
                                    "",
                                    false,
                                    &last_emit_c,
                                    &top_k_c,
                                    &cb,
                                );
                                continue;
                            };
                            for c in uncached {
                                let cid = font_glyph_cache_id(&c.font, path);
                                let mut force_first = false;
                                if let Some(hit) = evaluate_font_bytes_against_samples(
                                    &c.font,
                                    &bytes,
                                    samples_ref,
                                    &c.source_scope,
                                    c.metric_score,
                                    Some(&cid),
                                ) {
                                    let m = matched_c.fetch_add(1, Ordering::Relaxed) + 1;
                                    if m == 1 {
                                        force_first = true;
                                    }
                                    if let Ok(mut tk) = top_k_c.lock() {
                                        tk.push(hit.clone());
                                    }
                                    out.push(hit);
                                }
                                let done_n = done_c.fetch_add(1, Ordering::Relaxed) + 1;
                                maybe_emit(
                                    done_n,
                                    matched_c.load(Ordering::Relaxed),
                                    &c.font.display_name,
                                    force_first,
                                    &last_emit_c,
                                    &top_k_c,
                                    &cb,
                                );
                            }
                        }
                        out
                    }));
                }
                let mut merged = Vec::new();
                for h in handles {
                    if let Ok(part) = h.join() {
                        merged.extend(part);
                    }
                }
                merged
            })
        })
        .await
        .map_err(|e| format!("后台字形比对失败: {e}"))?;

    // Stage 2 for cloud preview subsets.
    cloud_pool.sort_by(|a, b| {
        let a_has_prev = a
            .font
            .preview_key
            .as_deref()
            .is_some_and(|k| !k.trim().is_empty());
        let b_has_prev = b
            .font
            .preview_key
            .as_deref()
            .is_some_and(|k| !k.trim().is_empty());
        b_has_prev
            .cmp(&a_has_prev)
            .then_with(|| b.metric_score.total_cmp(&a.metric_score))
    });

    let mut preview_targets: Vec<CloudCandidate> = Vec::new();
    let mut estimate_pool: Vec<CloudCandidate> = Vec::new();

    for c in cloud_pool {
        let has_preview = c
            .font
            .preview_key
            .as_deref()
            .is_some_and(|k| !k.trim().is_empty());
        // If query chars aren't in BASE_PREVIEW_CHARS, only fetch preview subsets whose
        // font name itself includes all query chars (otherwise subset won't have the glyphs),
        // or if the subset is already cached locally in cloud-preview-cache.
        let name_covers_chars = !preview_subset_all_covered && query_chars.iter().all(|&ch| {
            c.font.display_name.contains(ch)
                || c.font.family_zh.as_deref().unwrap_or("").contains(ch)
                || c.font.family_en.contains(ch)
        });
        let cached_preview_exists = has_preview && {
            let safe_sha = if c.font.file_sha256.trim().is_empty() {
                c.font.id.trim_start_matches("pub_")
            } else {
                &c.font.file_sha256[..c.font.file_sha256.len().min(16)]
            };
            let cache_dir = db.data_dir.join("cloud-preview-cache");
            cache_dir.join(format!("{safe_sha}.ttf")).is_file()
                || cache_dir.join(format!("{safe_sha}.otf")).is_file()
        };
        if has_preview
            && (preview_subset_all_covered || name_covers_chars || cached_preview_exists)
            && preview_targets.len() < max_cloud_preview
        {
            preview_targets.push(c);
        } else {
            estimate_pool.push(c);
        }
    }

    let mut cloud_preview_evaluated = 0usize;
    let cloud_target_total = preview_targets.len();
    if cloud_target_total > 0 {
        on_progress(ImageMatchProgressEvent {
            phase: "cloud".to_string(),
            current: 0,
            total: cloud_target_total,
            matched: exact_results.len(),
            current_item: String::new(),
            elapsed_ms: started.elapsed().as_millis() as u64,
            partial_results: live_top_k.lock().ok().and_then(|mut l| l.snapshot_if_dirty()),
        });

        let sem = Arc::new(Semaphore::new(CLOUD_FETCH_CONCURRENCY));
        let mut join_set = tokio::task::JoinSet::new();
        for cand in preview_targets {
            let sem_c = sem.clone();
            let db_c = db.clone();
            let cfg_c = settings.clone();
            let samples_c = samples_arc.clone();
            join_set.spawn(async move {
                let _permit = sem_c.acquire().await.ok()?;
                let path_res = tokio::time::timeout(
                    Duration::from_millis(CLOUD_PREVIEW_STAGE_TIMEOUT_MS),
                    r2_sync::download_preview_subset_to_cache(&db_c, &cfg_c, &cand.font),
                )
                .await;
                match path_res {
                    Ok(Ok(preview_path)) => {
                        let cid = font_glyph_cache_id(&cand.font, &preview_path);
                        if let Some(cached_opt) = evaluate_cached_glyphs_against_samples(
                            &cand.font,
                            &cid,
                            samples_c.as_slice(),
                            "cloud_preview",
                            cand.metric_score,
                        ) {
                            return match cached_opt {
                                Some(hit) => Some(Ok(hit)),
                                None => Some(Err(cand)),
                            };
                        }
                        let bytes = tokio::fs::read(&preview_path).await.ok()?;
                        if let Some(hit) = evaluate_font_bytes_against_samples(
                            &cand.font,
                            &bytes,
                            samples_c.as_slice(),
                            "cloud_preview",
                            cand.metric_score,
                            Some(&cid),
                        ) {
                            return Some(Ok(hit));
                        }
                        Some(Err(cand))
                    }
                    _ => Some(Err(cand)),
                }
            });
        }
        // Hard wall-clock budget so slow/unreachable remote CDN never freezes the UI.
        let deadline = tokio::time::Instant::now()
            + Duration::from_millis(CLOUD_PREVIEW_STAGE_TIMEOUT_MS);
        let mut cloud_done = 0usize;
        loop {
            match tokio::time::timeout_at(deadline, join_set.join_next()).await {
                Ok(Some(res)) => {
                    cloud_done += 1;
                    let mut item_name = String::new();
                    if let Ok(Some(inner)) = res {
                        match inner {
                            Ok(hit) => {
                                item_name = hit.font.display_name.clone();
                                cloud_preview_evaluated += 1;
                                if let Ok(mut tk) = live_top_k.lock() {
                                    tk.push(hit.clone());
                                }
                                exact_results.push(hit);
                            }
                            Err(cand) => {
                                item_name = cand.font.display_name.clone();
                                estimate_pool.push(cand);
                            }
                        }
                    }
                    on_progress(ImageMatchProgressEvent {
                        phase: "cloud".to_string(),
                        current: cloud_done.min(cloud_target_total),
                        total: cloud_target_total,
                        matched: exact_results.len(),
                        current_item: item_name,
                        elapsed_ms: started.elapsed().as_millis() as u64,
                        partial_results: live_top_k
                            .lock()
                            .ok()
                            .and_then(|mut l| l.snapshot_if_dirty()),
                    });
                }
                Ok(None) => break,
                Err(_) => {
                    join_set.abort_all();
                    break;
                }
            }
        }
    }

    exact_results.sort_by(|a, b| {
        b.score.total_cmp(&a.score).then_with(|| {
            source_priority_rank(&b.source_scope).cmp(&source_priority_rank(&a.source_scope))
        })
    });

    // Deduplicate final exact results by sha256 or clean PostScript name so duplicate copies never clutter ranking.
    {
        let mut seen_sha: HashSet<String> = HashSet::new();
        let mut seen_ps: HashSet<String> = HashSet::new();
        exact_results.retain(|cand| {
            let sha = cand.font.file_sha256.trim().to_ascii_lowercase();
            if !sha.is_empty() && !seen_sha.insert(sha) {
                return false;
            }
            let ps = cand.font.postscript_name.trim().to_ascii_lowercase();
            if !ps.is_empty() && !ps.contains('?') {
                let key = format!("{}|{}", ps, cand.font.subfamily.trim().to_ascii_lowercase());
                if !seen_ps.insert(key) {
                    return false;
                }
            }
            true
        });
    }

    estimate_pool.sort_by(|a, b| b.metric_score.total_cmp(&a.metric_score));

    let mut final_results: Vec<FontImageMatchCandidate> = exact_results;
    if final_results.len() < limit {
        let need = limit - final_results.len();
        for c in estimate_pool.into_iter().take(need.min(18)) {
            final_results.push(FontImageMatchCandidate {
                font: c.font,
                score: (c.metric_score * 0.65 * 10.0).round() / 10.0,
                match_kind: "feature_estimate".to_string(),
                source_scope: "cloud_meta".to_string(),
                glyph_score: 0.0,
                metric_score: c.metric_score,
                aspect_diff: c.aspect_diff,
                can_deep_verify: c.can_deep_verify,
                matched_chars: Vec::new(),
                overlay_svgs: Vec::new(),
            });
        }
    } else {
        final_results.truncate(limit);
        // Ensure the user can see at least a few cloud estimates if cloud results weren't pixel-matched
        // (e.g. when query characters are Chinese chars not present in preview subsets).
        if !preview_subset_all_covered && scope != "local" && !estimate_pool.is_empty() {
            let has_cloud_in_top = final_results.iter().any(|r| is_font_cloud(&r.font));
            if !has_cloud_in_top {
                let extra_cloud: Vec<FontImageMatchCandidate> = estimate_pool
                    .into_iter()
                    .take(5)
                    .map(|c| FontImageMatchCandidate {
                        font: c.font,
                        score: (c.metric_score * 0.65 * 10.0).round() / 10.0,
                        match_kind: "feature_estimate".to_string(),
                        source_scope: "cloud_meta".to_string(),
                        glyph_score: 0.0,
                        metric_score: c.metric_score,
                        aspect_diff: c.aspect_diff,
                        can_deep_verify: c.can_deep_verify,
                        matched_chars: Vec::new(),
                        overlay_svgs: Vec::new(),
                    })
                    .collect();
                let keep_local = limit.saturating_sub(extra_cloud.len());
                final_results.truncate(keep_local);
                final_results.extend(extra_cloud);
            }
        }
    }

    let duration_ms = started.elapsed().as_millis() as u64;

    on_progress(ImageMatchProgressEvent {
        phase: "done".to_string(),
        current: local_evaluated,
        total: local_evaluated,
        matched: final_results.len(),
        current_item: String::new(),
        elapsed_ms: duration_ms,
        partial_results: None,
    });

    Ok(FontImageMatchReport {
        total_scanned,
        local_total,
        local_evaluated,
        cloud_preview_evaluated,
        duration_ms,
        chars: query_char_strings,
        preview_subset_all_covered,
        results: final_results,
    })
}

pub fn read_image_file_as_data_url(path: &str) -> Result<String, String> {
    use std::io::Read;

    let clean = path.trim();
    if clean.is_empty() {
        return Err("图片路径为空".to_string());
    }
    let p = Path::new(clean);
    if !p.is_file() {
        return Err("找不到图片文件".to_string());
    }
    let meta = std::fs::metadata(p).map_err(|e| e.to_string())?;
    if meta.len() > 25 * 1024 * 1024 {
        return Err("图片文件过大（上限 25 MB）".to_string());
    }
    let ext = p
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let mime = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        _ => return Err("不支持的图片格式（支持 PNG / JPG / WebP / BMP / GIF）".to_string()),
    };
    let mut file = std::fs::File::open(p).map_err(|e| e.to_string())?;
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    file.read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    Ok(format!("data:{};base64,{}", mime, encode_base64(&bytes)))
}

fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3F) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((triple >> 6) & 0x3F) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(triple & 0x3F) as usize] as char
        } else {
            '='
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn find_sample_fonts() -> Vec<Vec<u8>> {
        let candidates = [
            "C:\\Windows\\Fonts\\msyh.ttc",
            "C:\\Windows\\Fonts\\simsun.ttc",
            "C:\\Windows\\Fonts\\simhei.ttf",
            "C:\\Windows\\Fonts\\arial.ttf",
            "C:\\Windows\\Fonts\\times.ttf",
            "/System/Library/Fonts/Helvetica.ttc",
            "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        ];
        let mut out = Vec::new();
        for p in candidates {
            if let Ok(bytes) = std::fs::read(p) {
                out.push(bytes);
            }
        }
        out
    }

    #[test]
    fn edt_computes_exact_zero_on_edges_and_nearest_edge() {
        let edges = vec![12u16, 24u16]; // (2,2) and (4,4) on 5x5
        let (d, nearest) = compute_distance_map_with_nearest(&edges, 5);
        assert!((d[12] - 0.0).abs() < 1e-5);
        assert_eq!(nearest[12], 0);
        assert!((d[13] - 1.0).abs() < 1e-5);
        assert_eq!(nearest[13], 0);
        assert!((d[0] - (8.0f32).sqrt()).abs() < 1e-4);
        assert_eq!(nearest[0], 0);
        assert!((d[24] - 0.0).abs() < 1e-5);
        assert_eq!(nearest[24], 1);
        assert_eq!(nearest[23], 1);
    }

    #[test]
    fn self_match_scores_above_95_and_beats_distinct_font() {
        let fonts = find_sample_fonts();
        if fonts.is_empty() {
            return;
        }
        let face0 = Face::parse(&fonts[0], 0).expect("parse font 0");
        let ch = if face0.glyph_index('永').is_some() { '永' } else { 'A' };
        let g0 = rasterize_face_glyph(&face0, ch, CANONICAL_SIZE).expect("rasterize g0");
        let q = prepare_query_sample(&GlyphQuerySample {
            ch: ch.to_string(),
            size: CANONICAL_SIZE,
            pixels: g0.features.pixels.clone(),
            aspect_ratio: g0.aspect_ratio,
            ink_density: g0.ink_density,
        })
        .expect("prepare query");

        let self_score = score_glyph_pair(&q, &g0);
        assert!(
            self_score > 95.0,
            "expected identical glyph score > 95, got {}",
            self_score
        );
        assert!(!g0.overlay_svg.path_d.is_empty());

        if fonts.len() >= 2 {
            let face1 = Face::parse(&fonts[1], 0).expect("parse font 1");
            if let Some(g1) = rasterize_face_glyph(&face1, ch, CANONICAL_SIZE) {
                let other_score = score_glyph_pair(&q, &g1);
                println!("Real fonts: self={self_score:.2}, other={other_score:.2}");
                assert!(
                    self_score > other_score,
                    "expected self ({}) > distinct font ({})",
                    self_score,
                    other_score
                );
            }
        }
    }

    /// Synthesizes an anti-aliased 64x64 glyph of '山' with configurable width, stroke thickness,
    /// corner style (rounded radius, sharp 90°, or 45° mechanical chamfer) to validate corner discrimination.
    fn synth_shan_glyph(
        width_px: f32,
        height_px: f32,
        stroke_px: f32,
        corner_radius: f32,
        chamfer_px: f32,
    ) -> RasterizedGlyph {
        let size = CANONICAL_SIZE;
        let cx = size as f32 * 0.5;
        let cy = size as f32 * 0.5;
        let x0 = cx - width_px * 0.5;
        let x1 = cx + width_px * 0.5;
        let y0 = cy - height_px * 0.5;
        let y1 = cy + height_px * 0.5;

        // SDF for axis-aligned rounded rectangle [ax0..ax1] x [ay0..ay1] with corner radius `r`
        let sdf_rrect = |px: f32, py: f32, ax0: f32, ay0: f32, ax1: f32, ay1: f32, r: f32| -> f32 {
            let mx = 0.5 * (ax0 + ax1);
            let my = 0.5 * (ay0 + ay1);
            let hx = 0.5 * (ax1 - ax0) - r;
            let hy = 0.5 * (ay1 - ay0) - r;
            let qx = (px - mx).abs() - hx.max(0.0);
            let qy = (py - my).abs() - hy.max(0.0);
            let out_d = qx.max(0.0).hypot(qy.max(0.0));
            let in_d = qx.max(qy).min(0.0);
            out_d + in_d - r
        };

        let mid_top = y0;
        let side_top = y0 + height_px * 0.14;
        let r = corner_radius.min(stroke_px * 0.48);

        let sdf_shan = |px: f32, py: f32| -> f32 {
            // Left, middle, right vertical bars + bottom horizontal bar
            let d_left = sdf_rrect(px, py, x0, side_top, x0 + stroke_px, y1, r);
            let d_mid = sdf_rrect(
                px,
                py,
                cx - stroke_px * 0.5,
                mid_top,
                cx + stroke_px * 0.5,
                y1,
                r,
            );
            let d_right = sdf_rrect(px, py, x1 - stroke_px, side_top, x1, y1, r);
            let d_bot = sdf_rrect(px, py, x0, y1 - stroke_px, x1, y1, r);
            let mut d = d_left.min(d_mid).min(d_right).min(d_bot);

            // Optional 45° chamfer cuts on outer bottom corners (mechanical-font style)
            if chamfer_px > 0.0 {
                let c_bl = ((x0 - px) + (py - y1) + chamfer_px) * 0.70710677;
                let c_br = ((px - x1) + (py - y1) + chamfer_px) * 0.70710677;
                d = d.max(c_bl).max(c_br);
            }
            d
        };

        let mut pixels = vec![0u8; size * size];
        let mut sum_ink = 0.0f32;
        for y in 0..size {
            for x in 0..size {
                let mut acc = 0.0f32;
                for sy in [0.25f32, 0.75f32] {
                    for sx in [0.25f32, 0.75f32] {
                        let d = sdf_shan(x as f32 + sx, y as f32 + sy);
                        let cov = (0.5 - d).clamp(0.0, 1.0);
                        acc += cov * 0.25;
                    }
                }
                sum_ink += acc;
                pixels[y * size + x] = (acc * 255.0).round() as u8;
            }
        }

        let aspect_ratio = (width_px / height_px).clamp(0.05, 10.0);
        let ink_density = (sum_ink / (width_px * height_px).max(1.0)).clamp(0.0, 1.0);
        let features = extract_glyph_features(pixels, size);
        RasterizedGlyph {
            features,
            aspect_ratio,
            ink_density,
            overlay_svg: GlyphOverlaySvg {
                ch: "山".to_string(),
                path_d: String::new(),
                view_width: width_px,
                view_height: height_px,
                aspect_ratio,
            },
        }
    }

    #[test]
    fn rounded_query_decisively_beats_sharp_and_chamfered_candidates() {
        // Query: thick tall rounded '山' (similar to user screenshot 60x81)
        let q_glyph = synth_shan_glyph(42.0, 56.0, 11.5, 5.2, 0.0);
        let q = prepare_query_sample(&GlyphQuerySample {
            ch: "山".to_string(),
            size: CANONICAL_SIZE,
            pixels: q_glyph.features.pixels.clone(),
            aspect_ratio: q_glyph.aspect_ratio,
            ink_density: q_glyph.ink_density,
        })
        .expect("prepare rounded query");

        // Candidate A: exact SAME width/height/thickness, but SHARP 90° corners
        let sharp_same = synth_shan_glyph(42.0, 56.0, 11.5, 0.0, 0.0);
        // Candidate B: exact SAME width/height/thickness, SHARP caps + 45° mechanical bottom chamfers
        let chamfer_same = synth_shan_glyph(42.0, 56.0, 11.5, 0.0, 5.0);
        // Candidate C: ROUNDED font with slightly different width (+3px) & slightly thinner stroke (-1px)
        let rounded_alt = synth_shan_glyph(45.0, 56.0, 10.5, 4.6, 0.0);

        let score_self = score_glyph_pair(&q, &q_glyph);
        let score_rounded_alt = score_glyph_pair(&q, &rounded_alt);
        let score_sharp_same = score_glyph_pair(&q, &sharp_same);
        let score_chamfer_same = score_glyph_pair(&q, &chamfer_same);

        println!(
            "Rounded Query -> self={:.2}, rounded_alt={:.2}, sharp_same={:.2}, chamfer_same={:.2}",
            score_self, score_rounded_alt, score_sharp_same, score_chamfer_same
        );
        println!("  q.corner_sig       = {:?}", q.features.corner_sig);
        println!("  rounded_alt.sig    = {:?}", rounded_alt.features.corner_sig);
        println!("  sharp_same.sig     = {:?}", sharp_same.features.corner_sig);
        println!("  chamfer_same.sig   = {:?}", chamfer_same.features.corner_sig);

        assert!(score_self > 98.0, "expected self > 98, got {score_self}");
        assert!(
            score_rounded_alt > score_sharp_same + 5.0,
            "expected rounded_alt ({score_rounded_alt}) to beat sharp_same ({score_sharp_same}) by >5 pts"
        );
        assert!(
            score_rounded_alt > score_chamfer_same + 5.0,
            "expected rounded_alt ({score_rounded_alt}) to beat chamfer_same ({score_chamfer_same}) by >5 pts"
        );

        // Symmetry check: when query IS sharp, sharp_alt must decisively beat rounded_same!
        let q_sharp = prepare_query_sample(&GlyphQuerySample {
            ch: "山".to_string(),
            size: CANONICAL_SIZE,
            pixels: sharp_same.features.pixels.clone(),
            aspect_ratio: sharp_same.aspect_ratio,
            ink_density: sharp_same.ink_density,
        })
        .expect("prepare sharp query");
        let sharp_alt = synth_shan_glyph(45.0, 56.0, 10.5, 0.0, 0.0);
        let score_s_vs_s_alt = score_glyph_pair(&q_sharp, &sharp_alt);
        let score_s_vs_r_same = score_glyph_pair(&q_sharp, &q_glyph);
        println!(
            "Sharp Query   -> sharp_alt={:.2}, rounded_same={:.2}",
            score_s_vs_s_alt, score_s_vs_r_same
        );
        assert!(
            score_s_vs_s_alt > score_s_vs_r_same + 5.0,
            "expected sharp_alt ({score_s_vs_s_alt}) to beat rounded_same ({score_s_vs_r_same}) by >5 pts"
        );

        // Noisy/blurred screenshot robustness check: apply mild Gaussian blur + re-threshold
        // (simulating real screenshot capture + Otsu anti-aliased ramp) and verify rounded still beats sharp.
        let blurred_f: Vec<f32> = q_glyph
            .features
            .pixels
            .iter()
            .map(|&p| p as f32 / 255.0)
            .collect();
        let blurred = gaussian_blur_2d(&blurred_f, CANONICAL_SIZE, 0.85);
        let noisy_pixels: Vec<u8> = blurred
            .into_iter()
            .map(|v| (((v - 0.5) * 4.0 + 0.5).clamp(0.0, 1.0) * 255.0).round() as u8)
            .collect();
        let q_noisy = prepare_query_sample(&GlyphQuerySample {
            ch: "山".to_string(),
            size: CANONICAL_SIZE,
            pixels: noisy_pixels,
            aspect_ratio: q_glyph.aspect_ratio,
            ink_density: q_glyph.ink_density,
        })
        .expect("prepare noisy query");
        let noisy_self = score_glyph_pair(&q_noisy, &q_glyph);
        let noisy_rounded_alt = score_glyph_pair(&q_noisy, &rounded_alt);
        let noisy_sharp_same = score_glyph_pair(&q_noisy, &sharp_same);
        println!(
            "Noisy Rounded -> self={:.2}, rounded_alt={:.2}, sharp_same={:.2}",
            noisy_self, noisy_rounded_alt, noisy_sharp_same
        );
        assert!(noisy_self > 88.0, "expected noisy self > 88, got {noisy_self}");
        assert!(
            noisy_rounded_alt > noisy_sharp_same + 5.0,
            "expected noisy rounded_alt ({noisy_rounded_alt}) to beat sharp_same ({noisy_sharp_same}) by >5 pts"
        );
    }

    #[test]
    fn scope_allows_cloud_synced_local_fonts_in_both_local_and_cloud_scopes() {
        let base_font = |source_type: &str, cloud_synced: bool, file_path: &str| FontRecord {
            id: "id".into(),
            file_path: file_path.into(),
            file_name: "f.ttf".into(),
            file_ext: "ttf".into(),
            file_size: 100,
            file_sha256: "abc".into(),
            source_type: source_type.into(),
            folder_id: None,
            display_name: "Test".into(),
            family_zh: None,
            family_en: "Test".into(),
            subfamily: "Regular".into(),
            postscript_name: "Test-Regular".into(),
            full_name: "Test Regular".into(),
            weight_class: 400,
            width_ratio: 1.0,
            is_italic: false,
            is_variable: false,
            variable_axes: vec![],
            detected_scripts: vec![],
            version: None,
            copyright: None,
            pinyin_full: String::new(),
            pinyin_initials: String::new(),
            is_installed: source_type == "system",
            is_activated: false,
            is_favorite: false,
            tags: vec![],
            collection_ids: vec![],
            name_aliases: vec![],
            license_tier: "free_commercial".into(),
            license_manual: false,
            license_source: "auto".into(),
            license_note: None,
            license_expires_at: None,
            style_override: None,
            brand_override: None,
            script_override: None,
            use_count: 0,
            last_used_at: None,
            cloud_synced,
            cloud_key: None,
            preview_key: None,
            updated_at: 0,
            license_ref: None,
            system_font: None,
        };

        let synced_folder = base_font("folder", true, "D:\\Fonts\\a.ttf");
        let unsynced_folder = base_font("folder", false, "D:\\Fonts\\b.ttf");
        let remote_public = base_font("public", false, "cloud://public/c.ttf");

        assert!(scope_allows_font(&synced_folder, "cloud", is_font_cloud(&synced_folder)));
        assert!(scope_allows_font(&synced_folder, "local", is_font_cloud(&synced_folder)));
        assert!(!scope_allows_font(&unsynced_folder, "cloud", is_font_cloud(&unsynced_folder)));
        assert!(scope_allows_font(&unsynced_folder, "local", is_font_cloud(&unsynced_folder)));
        assert!(scope_allows_font(&remote_public, "cloud", is_font_cloud(&remote_public)));
        assert!(!scope_allows_font(&remote_public, "local", is_font_cloud(&remote_public)));
    }

    #[test]
    fn base64_encoder_matches_standard_vectors() {
        assert_eq!(encode_base64(b"Man"), "TWFu");
        assert_eq!(encode_base64(b"Ma"), "TWE=");
        assert_eq!(encode_base64(b"M"), "TQ==");
    }

    fn degrade_glyph_screenshot(
        src: &RasterizedGlyph,
        blur_sigma: f32,
        thresh_bias: f32,
        shift_x: f32,
        shift_y: f32,
        scale_x: f32,
        scale_y: f32,
        angle_deg: f32,
    ) -> NormalizedQuerySample {
        let size = CANONICAL_SIZE;
        let f_in: Vec<f32> = src.features.pixels.iter().map(|&p| p as f32 / 255.0).collect();
        let blurred = if blur_sigma > 0.05 {
            gaussian_blur_2d(&f_in, size, blur_sigma)
        } else {
            f_in
        };
        let cx = size as f32 * 0.5;
        let cy = size as f32 * 0.5;
        let rad = -angle_deg.to_radians();
        let cos_a = rad.cos();
        let sin_a = rad.sin();
        let mut pixels = vec![0u8; size * size];
        let mut sum_ink = 0.0f32;
        for y in 0..size {
            for x in 0..size {
                let dx = (x as f32 - cx - shift_x) / scale_x;
                let dy = (y as f32 - cy - shift_y) / scale_y;
                let sx = cx + dx * cos_a - dy * sin_a;
                let sy = cy + dx * sin_a + dy * cos_a;
                let v = sample_bilinear_zero(&blurred, size, sx, sy);
                // Simulate Otsu + ramp threshold with bias (+bias dilates/thickens, -bias erodes/thins)
                let remapped = ((v - (0.5 - thresh_bias)) * 3.8 + 0.5).clamp(0.0, 1.0);
                sum_ink += remapped;
                pixels[y * size + x] = (remapped * 255.0).round() as u8;
            }
        }
        // Recompute tight bbox aspect & ink density just like frontend preprocessCropToGlyph
        let mut min_x = size;
        let mut min_y = size;
        let mut max_x = 0usize;
        let mut max_y = 0usize;
        for y in 0..size {
            for x in 0..size {
                if pixels[y * size + x] >= 104 {
                    min_x = min_x.min(x);
                    max_x = max_x.max(x);
                    min_y = min_y.min(y);
                    max_y = max_y.max(y);
                }
            }
        }
        let (ar, ink) = if max_x >= min_x && max_y >= min_y {
            let tw = (max_x - min_x + 1) as f32;
            let th = (max_y - min_y + 1) as f32;
            ((tw / th).clamp(0.05, 10.0), (sum_ink / (tw * th).max(1.0)).clamp(0.0, 1.0))
        } else {
            (src.aspect_ratio, src.ink_density)
        };
        let ch = src.overlay_svg.ch.chars().next().unwrap_or('永');
        prepare_query_sample(&GlyphQuerySample {
            ch: ch.to_string(),
            size,
            pixels,
            aspect_ratio: ar,
            ink_density: ink,
        })
        .expect("prepare degraded query")
    }

    #[test]
    #[ignore]
    fn benchmark_real_windows_fonts_accuracy() {
        let cjk_paths = [
            "C:\\Windows\\Fonts\\msyh.ttc",
            "C:\\Windows\\Fonts\\msyhbd.ttc",
            "C:\\Windows\\Fonts\\msyhl.ttc",
            "C:\\Windows\\Fonts\\Deng.ttf",
            "C:\\Windows\\Fonts\\Dengb.ttf",
            "C:\\Windows\\Fonts\\Dengl.ttf",
            "C:\\Windows\\Fonts\\simhei.ttf",
            "C:\\Windows\\Fonts\\simsun.ttc",
            "C:\\Windows\\Fonts\\simfang.ttf",
            "C:\\Windows\\Fonts\\simkai.ttf",
            "C:\\Windows\\Fonts\\hyswlongfangsong.ttf",
            "C:\\Windows\\Fonts\\MiSans-Medium.ttf",
            "C:\\Windows\\Fonts\\OPPOSans-H.ttf",
            "C:\\Windows\\Fonts\\NotoSansSC-Regular.otf",
            "C:\\Windows\\Fonts\\NotoSansSC-Bold.otf",
            "C:\\Windows\\Fonts\\NotoSerifSC-Regular.otf",
            "C:\\Windows\\Fonts\\NotoSerifSC-Bold.otf",
            "C:\\Windows\\Fonts\\NotoSerifSC-ExtraLight.otf",
            "C:\\Windows\\Fonts\\msjh.ttc",
            "C:\\Windows\\Fonts\\msjhbd.ttc",
            "C:\\Windows\\Fonts\\YuGothR.ttc",
            "C:\\Windows\\Fonts\\YuGothB.ttc",
            "C:\\Windows\\Fonts\\YuGothM.ttc",
            "C:\\Windows\\Fonts\\msgothic.ttc",
            "C:\\Windows\\Fonts\\mingliub.ttc",
        ];

        let latin_paths = [
            "C:\\Windows\\Fonts\\arial.ttf",
            "C:\\Windows\\Fonts\\arialbd.ttf",
            "C:\\Windows\\Fonts\\ARIALN.TTF",
            "C:\\Windows\\Fonts\\ariblk.ttf",
            "C:\\Windows\\Fonts\\calibri.ttf",
            "C:\\Windows\\Fonts\\calibrib.ttf",
            "C:\\Windows\\Fonts\\calibril.ttf",
            "C:\\Windows\\Fonts\\segoeui.ttf",
            "C:\\Windows\\Fonts\\segoeuib.ttf",
            "C:\\Windows\\Fonts\\segoeuil.ttf",
            "C:\\Windows\\Fonts\\Roboto-Regular.ttf",
            "C:\\Windows\\Fonts\\Roboto-Medium.ttf",
            "C:\\Windows\\Fonts\\Roboto-Bold.ttf",
            "C:\\Windows\\Fonts\\Roboto-Light.ttf",
            "C:\\Windows\\Fonts\\OpenSans-Regular.ttf",
            "C:\\Windows\\Fonts\\OpenSans-Bold.ttf",
            "C:\\Windows\\Fonts\\Lato-Regular.ttf",
            "C:\\Windows\\Fonts\\Lato-Bold.ttf",
            "C:\\Windows\\Fonts\\Montserrat-Regular.ttf",
            "C:\\Windows\\Fonts\\Montserrat-Bold.ttf",
            "C:\\Windows\\Fonts\\SourceSansPro-Regular.ttf",
            "C:\\Windows\\Fonts\\SourceSansPro-Bold.ttf",
            "C:\\Windows\\Fonts\\Raleway-Regular.ttf",
            "C:\\Windows\\Fonts\\Raleway-Bold.ttf",
            "C:\\Windows\\Fonts\\Oswald-Regular.ttf",
            "C:\\Windows\\Fonts\\verdana.ttf",
            "C:\\Windows\\Fonts\\tahoma.ttf",
            "C:\\Windows\\Fonts\\trebuc.ttf",
            "C:\\Windows\\Fonts\\times.ttf",
            "C:\\Windows\\Fonts\\timesbd.ttf",
            "C:\\Windows\\Fonts\\georgia.ttf",
            "C:\\Windows\\Fonts\\georgiab.ttf",
            "C:\\Windows\\Fonts\\cambria.ttc",
            "C:\\Windows\\Fonts\\pala.ttf",
            "C:\\Windows\\Fonts\\PlayfairDisplay-Regular.ttf",
            "C:\\Windows\\Fonts\\Merriweather-Regular.ttf",
            "C:\\Windows\\Fonts\\Lora-Regular.ttf",
            "C:\\Windows\\Fonts\\ZillaSlab-Regular.ttf",
            "C:\\Windows\\Fonts\\consola.ttf",
            "C:\\Windows\\Fonts\\cour.ttf",
            "C:\\Windows\\Fonts\\comic.ttf",
            "C:\\Windows\\Fonts\\impact.ttf",
            "C:\\Windows\\Fonts\\Futura Bk BT Book.ttf",
            "C:\\Windows\\Fonts\\Swis721 BT Roman.ttf",
            "C:\\Windows\\Fonts\\PT_Sans-Web-Regular.ttf",
            "C:\\Windows\\Fonts\\PT_Serif-Web-Regular.ttf",
        ];

        let run_suite = |label: &str, paths: &[&str], chars: &[char]| {
            let mut loaded: Vec<(String, Vec<u8>)> = Vec::new();
            for p in paths {
                if let Ok(b) = std::fs::read(p) {
                    let name = Path::new(p).file_name().unwrap().to_string_lossy().to_string();
                    loaded.push((name, b));
                }
            }
            // Pre-rasterize all glyphs
            let mut rasters: Vec<(String, HashMap<char, RasterizedGlyph>)> = Vec::new();
            for (name, bytes) in &loaded {
                let Ok(face) = Face::parse(bytes, 0) else { continue; };
                let mut map = HashMap::new();
                for &ch in chars {
                    if let Some(g) = rasterize_face_glyph(&face, ch, CANONICAL_SIZE) {
                        map.insert(ch, g);
                    }
                }
                if map.len() == chars.len() {
                    rasters.push((name.clone(), map));
                }
            }
            println!("\n=== {label} ({} fonts x {} chars) ===", rasters.len(), chars.len());
            let scenarios: &[(&str, f32, f32, f32, f32, f32, f32, f32)] = &[
                ("blur+dilate(+0.12)", 0.9, 0.12, 0.0, 0.0, 1.0, 1.0, 0.0),
                ("blur+erode(-0.12) ", 0.9, -0.12, 0.0, 0.0, 1.0, 1.0, 0.0),
                ("shift(+1.5,-1.0)  ", 0.7, 0.0, 1.5, -1.0, 1.0, 1.0, 0.0),
                ("lowres+shift+bias ", 1.15, 0.10, 1.2, 0.8, 1.02, 0.98, 1.2),
                ("rot(2deg)+blur    ", 0.8, 0.05, 0.5, -0.5, 1.0, 1.0, 2.0),
            ];
            let mut grand_top1 = 0usize;
            let mut grand_top3 = 0usize;
            let mut grand_mrr = 0.0f64;
            let mut grand_n = 0usize;
            let t0 = Instant::now();
            for &(sname, blur, bias, sx, sy, scx, scy, ang) in scenarios {
                let mut top1 = 0usize;
                let mut top3 = 0usize;
                let mut mrr = 0.0f64;
                let mut total = 0usize;
                let mut worst_misses: Vec<String> = Vec::new();
                for (ti, (tname, tmap)) in rasters.iter().enumerate() {
                    for &ch in chars {
                        let q = degrade_glyph_screenshot(&tmap[&ch], blur, bias, sx, sy, scx, scy, ang);
                        let mut scores: Vec<(usize, f32)> = rasters
                            .iter()
                            .enumerate()
                            .map(|(ci, (_, cmap))| (ci, score_glyph_pair(&q, &cmap[&ch])))
                            .collect();
                        scores.sort_by(|a, b| b.1.total_cmp(&a.1));
                        let rank = scores.iter().position(|&(ci, _)| ci == ti).unwrap() + 1;
                        if rank == 1 { top1 += 1; }
                        if rank <= 3 { top3 += 1; }
                        if rank > 3 && worst_misses.len() < 4 {
                            let best_name = &rasters[scores[0].0].0;
                            let self_sc = scores[rank - 1].1;
                            worst_misses.push(format!("{tname}('{ch}') rank={rank} ({self_sc:.1} vs #1 {best_name} {:.1})", scores[0].1));
                        }
                        mrr += 1.0 / (rank as f64);
                        total += 1;
                    }
                }
                grand_top1 += top1;
                grand_top3 += top3;
                grand_mrr += mrr;
                grand_n += total;
                println!(
                    "  {sname}: Top-1={:5.1}% ({top1}/{total}), Top-3={:5.1}%, MRR={:.3}",
                    100.0 * top1 as f64 / total as f64,
                    100.0 * top3 as f64 / total as f64,
                    mrr / total as f64
                );
                for m in worst_misses {
                    println!("      miss: {m}");
                }
            }
            println!(
                "  OVERALL 1-char: Top-1={:.1}%, Top-3={:.1}%, MRR={:.3} ({}ms)",
                100.0 * grand_top1 as f64 / grand_n as f64,
                100.0 * grand_top3 as f64 / grand_n as f64,
                grand_mrr / grand_n as f64,
                t0.elapsed().as_millis()
            );
        };

        run_suite("CJK Single-Char", &cjk_paths, &['永', '山', '国', '字', '美', '明']);
        run_suite("Latin Single-Char", &latin_paths, &['A', 'g', 'R', 'e', 'S', '8']);
    }

    #[test]
    fn shift_alignment_preserves_high_score_and_beats_other_fonts() {
        let fonts = find_sample_fonts();
        if fonts.len() < 2 {
            return;
        }
        let face0 = Face::parse(&fonts[0], 0).expect("parse font 0");
        let face1 = Face::parse(&fonts[1], 0).expect("parse font 1");
        let ch = if face0.glyph_index('永').is_some() && face1.glyph_index('永').is_some() {
            '永'
        } else {
            'A'
        };
        let Some(g0) = rasterize_face_glyph(&face0, ch, CANONICAL_SIZE) else {
            return;
        };
        let Some(g1) = rasterize_face_glyph(&face1, ch, CANONICAL_SIZE) else {
            return;
        };
        // Simulate a real 2px crop offset + mild blur
        let q_shifted = degrade_glyph_screenshot(&g0, 0.75, 0.0, 2.0, -1.5, 1.0, 1.0, 0.0);
        let s_self = score_glyph_pair(&q_shifted, &g0);
        let s_other = score_glyph_pair(&q_shifted, &g1);
        assert!(
            s_self > 85.0 && s_self > s_other + 5.0,
            "expected shifted self ({s_self:.2}) > 85 and > other ({s_other:.2}) + 5"
        );
    }

    #[test]
    fn aggregate_char_scores_prefers_consistent_multi_char_match() {
        let consistent = aggregate_char_scores(&[86.0, 84.0]);
        let inconsistent = aggregate_char_scores(&[95.0, 75.0]);
        assert!(
            consistent > inconsistent,
            "expected consistent ({consistent}) > inconsistent ({inconsistent})"
        );
    }

    #[test]
    fn sfnt_quick_missing_char_detects_missing_cjk_in_latin_font() {
        let path = "C:\\Windows\\Fonts\\arial.ttf";
        if !Path::new(path).is_file() {
            return;
        }
        let dummy_pixels = vec![0u8; CANONICAL_SIZE * CANONICAL_SIZE];
        let latin_sample = prepare_query_sample(&GlyphQuerySample {
            ch: "A".to_string(),
            size: CANONICAL_SIZE,
            pixels: dummy_pixels.clone(),
            aspect_ratio: 0.9,
            ink_density: 0.3,
        })
        .unwrap();
        let cjk_sample = prepare_query_sample(&GlyphQuerySample {
            ch: "永".to_string(),
            size: CANONICAL_SIZE,
            pixels: dummy_pixels,
            aspect_ratio: 0.9,
            ink_density: 0.3,
        })
        .unwrap();
        assert_eq!(sfnt_quick_missing_char(path, &[latin_sample]), None);
        assert_eq!(sfnt_quick_missing_char(path, &[cjk_sample]), Some('永'));
    }
}
