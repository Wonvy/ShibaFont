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
const DEFAULT_MAX_LOCAL_CANDIDATES: usize = 480;
const DEFAULT_MAX_CLOUD_PREVIEW_FETCHES: usize = 12;
const CLOUD_PREVIEW_STAGE_TIMEOUT_MS: u64 = 3000;
const MAX_DEEP_CLOUD_VERIFICATIONS: usize = 8;
const CLOUD_FETCH_CONCURRENCY: usize = 8;
const GLYPH_CACHE_MAX_ENTRIES: usize = 4500;
const LIVE_PARTIAL_TOP_K: usize = 24;
const LIVE_EMIT_INTERVAL_MS: u64 = 220;
const DIST_INF: f32 = 1.0e9;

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
}

#[derive(Debug, Clone)]
struct GlyphFeatures {
    size: usize,
    pixels: Vec<u8>,
    bbox: (usize, usize, usize, usize),
    edge_indices: Vec<u16>,
    dist_map: Vec<f32>,
    nearest_edge: Vec<u16>,
    edge_nx: Vec<f32>,
    edge_ny: Vec<f32>,
    /// Local morphological convex corner sharpness at each edge pixel (`0.0` = straight/rounded, `~0.4` = sharp 90°).
    edge_sharp: Vec<f32>,
    /// Large-scale turning indicator (`|g_large - 0.5|`) at each edge pixel to weight corners higher in Chamfer.
    edge_turn: Vec<f32>,
    hog_4x4: [f32; 128],
    hog_cell_energy: [f32; 16],
    angle_hist_16: [f32; 16],
    corner_sig: CornerSignature,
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

fn compute_sobel_gradients(pixels: &[u8], size: usize) -> (Vec<f32>, Vec<f32>) {
    let total = size * size;
    let mut gx = vec![0.0f32; total];
    let mut gy = vec![0.0f32; total];

    let sample = |x: isize, y: isize| -> f32 {
        if x < 0 || y < 0 || x >= size as isize || y >= size as isize {
            0.0
        } else {
            (pixels[y as usize * size + x as usize] as f32) / 255.0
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

    let edge_indices = extract_edge_indices(&pixels, size);
    let (dist_map, nearest_edge) = compute_distance_map_with_nearest(&edge_indices, size);
    let (gx, gy) = compute_sobel_gradients(&pixels, size);

    // 1. Adaptive-Radius Exact-EDT Morphological Opening (Convex Corner Sharpness)
    //    & Closing (Concave Valley Sharpness).
    //    For a disk of radius R, opening leaves straight edges and rounded corners (r >= R) untouched
    //    (excess == 0), while sharp 90° corners protrude to distance R * sqrt(2) (excess == 0.414 * R).
    let scale_f = (size as f32) / 64.0;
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
    let mut max_depth = 0.0f32;
    for i in 0..total {
        if fg_mask[i] && inside_dist[i] < DIST_INF * 0.5 && inside_dist[i] > max_depth {
            max_depth = inside_dist[i];
        }
    }
    // Use an isotropic circular erosion threshold (`2.82` accepts both cardinal 3px and diagonal sqrt(8)px)
    // with `dilate_r = 2.25` (just above sqrt(5)=2.236) so BOTH straight edges (cd=2.0) AND smooth
    // curved/diagonal arcs (cd=2.236) yield exact 0.0 excess, while sharp 90° corners (cd=2.828) cleanly protrude!
    let (open_r, dilate_r) = if max_depth >= 2.82 * scale_f {
        (2.82 * scale_f, 2.25 * scale_f)
    } else if max_depth >= 2.0 {
        (2.0, 1.45)
    } else {
        (2.82 * scale_f, 2.25 * scale_f)
    };

    let mut core_mask = vec![false; total];
    let mut core_count = 0usize;
    for i in 0..total {
        if fg_mask[i] && inside_dist[i] >= open_r {
            core_mask[i] = true;
            core_count += 1;
        }
    }

    let mut pixel_convex_excess = vec![0.0f32; total];
    let mut convex_sharp_peak = 0.0f32;
    let mut convex_sharp_mass = 0.0f32;
    if core_count >= 4 {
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

    // Large-scale Gaussian integral invariant for corner/turning weighting in Chamfer.
    let g_large = gaussian_blur_2d(&f_pixels, size, (3.20 * scale_f).max(2.1));

    let num_edges = edge_indices.len();
    let mut edge_nx = Vec::with_capacity(num_edges);
    let mut edge_ny = Vec::with_capacity(num_edges);
    let mut edge_sharp = Vec::with_capacity(num_edges);
    let mut edge_turn = Vec::with_capacity(num_edges);

    for &pix in &edge_indices {
        let idx = pix as usize;
        let x = (idx % size) as f32;
        let y = (idx / size) as f32;
        let dx = gx[idx];
        let dy = gy[idx];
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

        // Average morphological sharpness in a 3x3 foreground neighborhood of the edge pixel so
        // isolated 1px stairstep pixels on curved arcs are suppressed while genuine corner clusters remain strong.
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

    // Bbox-aligned 4x4 Spatial HOG (8 signed orientation bins) + Global 16-bin arc orientation histogram.
    let mut hog_4x4 = [0.0f32; 128];
    let mut hog_cell_energy = [0.0f32; 16];
    let mut angle_hist_16 = [0.0f32; 16];
    let mut total_grad_mag = 0.0f32;

    let bx0 = min_x.saturating_sub(1);
    let by0 = min_y.saturating_sub(1);
    let bx1 = (max_x + 1).min(size.saturating_sub(1));
    let by1 = (max_y + 1).min(size.saturating_sub(1));
    let bw = (bx1 - bx0 + 1).max(1) as f32;
    let bh = (by1 - by0 + 1).max(1) as f32;
    let inv_two_pi = 1.0 / std::f32::consts::TAU;

    for y in by0..=by1 {
        let cy_f = ((y - by0) as f32 + 0.5) / bh * 4.0;
        let cy = (cy_f.floor() as usize).min(3);
        for x in bx0..=bx1 {
            let idx = y * size + x;
            let dx = gx[idx];
            let dy = gy[idx];
            let mag = dx.hypot(dy);
            if mag < 0.08 {
                continue;
            }
            total_grad_mag += mag;
            let mut theta = dy.atan2(dx);
            if theta < 0.0 {
                theta += std::f32::consts::TAU;
            }
            let norm_t = (theta * inv_two_pi).clamp(0.0, 0.999999);

            // Soft-interpolated 8-bin spatial HOG
            let cx_f = ((x - bx0) as f32 + 0.5) / bw * 4.0;
            let cx = (cx_f.floor() as usize).min(3);
            let cell_id = cy * 4 + cx;
            let pos8 = norm_t * 8.0;
            let b0 = (pos8.floor() as usize) % 8;
            let b1 = (b0 + 1) % 8;
            let frac8 = pos8 - pos8.floor();
            hog_4x4[cell_id * 8 + b0] += mag * (1.0 - frac8);
            hog_4x4[cell_id * 8 + b1] += mag * frac8;
            hog_cell_energy[cell_id] += mag;

            // Soft-interpolated 16-bin global orientation histogram (22.5° bins).
            let pos16 = norm_t * 16.0;
            let g0 = (pos16.floor() as usize) % 16;
            let g1 = (g0 + 1) % 16;
            let frac16 = pos16 - pos16.floor();
            angle_hist_16[g0] += mag * (1.0 - frac16);
            angle_hist_16[g1] += mag * frac16;
        }
    }

    for cell in 0..16 {
        let e = hog_cell_energy[cell];
        if e > 1e-4 {
            let inv = 1.0 / e;
            for b in 0..8 {
                hog_4x4[cell * 8 + b] *= inv;
            }
            hog_cell_energy[cell] = e / total_grad_mag.max(1e-4);
        }
    }

    let mut curved_arc_frac = 0.0f32;
    let mut diag45_frac = 0.0f32;
    let mut cardinal_frac = 0.0f32;
    if total_grad_mag > 1e-4 {
        let inv = 1.0 / total_grad_mag;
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
    };

    GlyphFeatures {
        size,
        pixels,
        bbox: (min_x, min_y, max_x, max_y),
        edge_indices,
        dist_map,
        nearest_edge,
        edge_nx,
        edge_ny,
        edge_sharp,
        edge_turn,
        hog_4x4,
        hog_cell_energy,
        angle_hist_16,
        corner_sig,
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

fn score_glyph_pair(q: &NormalizedQuerySample, cand: &RasterizedGlyph) -> f32 {
    let qf = &q.features;
    let cf = &cand.features;
    let size = q.size;
    if qf.edge_indices.is_empty() || cf.edge_indices.is_empty() || cf.size != size {
        return 0.0;
    }
    let scale_f = (size as f32) / 64.0;
    let inv_scale = 1.0 / scale_f.max(0.25);

    // 1. Corner-weighted Symmetric Chamfer + Trimmed-Tail Hausdorff + EDT-Corresponded Normals & Corner Sharpness
    let mut wsum_q = 0.0f32;
    let mut dsum_q = 0.0f32;
    let mut nsum_q = 0.0f32;
    let mut cwsum_q = 0.0f32;
    let mut csim_q = 0.0f32;
    let mut dists_q = Vec::with_capacity(qf.edge_indices.len());

    for (e, &pix) in qf.edge_indices.iter().enumerate() {
        let idx = pix as usize;
        let d = (cf.dist_map[idx] * inv_scale).min(20.0);
        dists_q.push(d);

        let w = 1.0 + 2.5 * qf.edge_turn[e];
        dsum_q += w * d;
        wsum_q += w;

        let j = cf.nearest_edge[idx] as usize;
        if j < cf.edge_indices.len() {
            let ndot = (qf.edge_nx[e] * cf.edge_nx[j] + qf.edge_ny[e] * cf.edge_ny[j]).clamp(0.0, 1.0);
            nsum_q += ndot;

            let max_s = qf.edge_sharp[e].max(cf.edge_sharp[j]);
            let turn_w = qf.edge_turn[e].max(cf.edge_turn[j]);
            // Strongly emphasize actual corner zones so straight stems never drown out rounded vs sharp caps.
            let cw = 0.04 + 0.7 * turn_w + 14.0 * max_s;
            let s_diff = (qf.edge_sharp[e] - cf.edge_sharp[j]).abs();
            csim_q += cw * (-s_diff * 15.0).exp();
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
        let idx = pix as usize;
        let d = (qf.dist_map[idx] * inv_scale).min(20.0);
        dists_c.push(d);

        let w = 1.0 + 2.5 * cf.edge_turn[e];
        dsum_c += w * d;
        wsum_c += w;

        let j = qf.nearest_edge[idx] as usize;
        if j < qf.edge_indices.len() {
            let ndot = (cf.edge_nx[e] * qf.edge_nx[j] + cf.edge_ny[e] * qf.edge_ny[j]).clamp(0.0, 1.0);
            nsum_c += ndot;

            let max_s = cf.edge_sharp[e].max(qf.edge_sharp[j]);
            let turn_w = cf.edge_turn[e].max(qf.edge_turn[j]);
            let cw = 0.04 + 0.7 * turn_w + 14.0 * max_s;
            let s_diff = (cf.edge_sharp[e] - qf.edge_sharp[j]).abs();
            csim_c += cw * (-s_diff * 15.0).exp();
            cwsum_c += cw;
        }
    }

    let mean_d = 0.5 * (dsum_q / wsum_q.max(1e-4) + dsum_c / wsum_c.max(1e-4));
    let tail_d = 0.5 * (trimmed_tail_mean(&mut dists_q) + trimmed_tail_mean(&mut dists_c));
    let chamfer_sim = 0.52 * (-mean_d / 3.0).exp() + 0.48 * (-tail_d / 5.8).exp();

    let normal_sim = 0.5
        * (nsum_q / qf.edge_indices.len() as f32 + nsum_c / cf.edge_indices.len() as f32);
    let local_corner_sim = 0.5 * (csim_q / cwsum_q.max(1e-4) + csim_c / cwsum_c.max(1e-4));

    // 2. Balanced Foreground + Interior-Background Soft IoU
    let ux0 = qf.bbox.0.min(cf.bbox.0);
    let uy0 = qf.bbox.1.min(cf.bbox.1);
    let ux1 = qf.bbox.2.max(cf.bbox.2);
    let uy1 = qf.bbox.3.max(cf.bbox.3);
    let mut fg_inter = 0.0f32;
    let mut fg_union = 0.0f32;
    let mut bg_inter = 0.0f32;
    let mut bg_union = 0.0f32;
    for y in uy0..=uy1 {
        let row = y * size;
        for x in ux0..=ux1 {
            let idx = row + x;
            let qv = (qf.pixels[idx] as f32) / 255.0;
            let cv = (cf.pixels[idx] as f32) / 255.0;
            fg_inter += qv.min(cv);
            fg_union += qv.max(cv);
            let qbg = 1.0 - qv;
            let cbg = 1.0 - cv;
            bg_inter += qbg.min(cbg);
            bg_union += qbg.max(cbg);
        }
    }
    let fg_iou = if fg_union > 1e-3 { fg_inter / fg_union } else { 0.0 };
    let bg_iou = if bg_union > 1e-3 { bg_inter / bg_union } else { 0.0 };
    let bg_w = (0.5 * (q.ink_density + cand.ink_density)).clamp(0.15, 0.55);
    let balanced_iou_sim = (1.0 - bg_w) * fg_iou + bg_w * bg_iou;

    // 3. Per-Cell Normalized 4x4 Spatial HOG + 16-bin Arc-Orientation Bhattacharyya Similarity
    let mut hog_sum = 0.0f32;
    let mut active_cells = 0.0f32;
    for cell in 0..16 {
        let qe = qf.hog_cell_energy[cell];
        let ce = cf.hog_cell_energy[cell];
        if qe < 0.012 && ce < 0.012 {
            continue;
        }
        active_cells += 1.0;
        if qe >= 0.012 && ce >= 0.012 {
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
    let spatial_hog_sim = 0.65 * hog_4x4_sim + 0.35 * hist16_bc.clamp(0.0, 1.0);

    // 4. Global Corner Geometry Signature Similarity (Morphological Opening + Curved-Arc vs Chamfer Ratio)
    let qs = qf.corner_sig;
    let cs = cf.corner_sig;
    let d_peak = (qs.convex_sharp_peak - cs.convex_sharp_peak).abs();
    let d_mass = (qs.convex_sharp_mass - cs.convex_sharp_mass).abs();
    let d_arc = (qs.curved_arc_frac - cs.curved_arc_frac).abs();
    let d_diag = (qs.diag45_frac - cs.diag45_frac).abs();
    let d_card = (qs.cardinal_frac - cs.cardinal_frac).abs();
    // Ratio of smooth curved-arc gradients (22.5°/67.5°) to total non-cardinal gradients:
    // cleanly unmasks 45° straight chamfers (low ratio ~0.40) from smooth rounded corners (high ratio ~0.60).
    let q_arc_ratio = qs.curved_arc_frac / (qs.curved_arc_frac + qs.diag45_frac + 0.02);
    let c_arc_ratio = cs.curved_arc_frac / (cs.curved_arc_frac + cs.diag45_frac + 0.02);
    let d_arc_ratio = (q_arc_ratio - c_arc_ratio).abs();

    let corner_dist = 3.2 * d_peak
        + 1.4 * d_mass
        + 14.5 * d_arc
        + 2.4 * d_arc_ratio
        + 2.6 * d_diag
        + 2.2 * d_card;
    let corner_style_sim = (-corner_dist).exp();

    // 5. Aspect ratio & ink density agreement
    let ratio_log_diff = (q.aspect_ratio.max(0.05) / cand.aspect_ratio.max(0.05))
        .ln()
        .abs();
    let aspect_sim = (-ratio_log_diff * 2.0).exp();
    let ink_sim = (1.0 - (q.ink_density - cand.ink_density).abs() * 1.9).clamp(0.0, 1.0);

    let base_combined = 0.20 * chamfer_sim
        + 0.14 * balanced_iou_sim
        + 0.16 * spatial_hog_sim
        + 0.16 * local_corner_sim
        + 0.21 * corner_style_sim
        + 0.05 * normal_sim
        + 0.04 * aspect_sim
        + 0.04 * ink_sim;

    // Style-consistency gate: when corner geometry directly contradicts (e.g., smooth rounded query
    // vs sharp 90°/chamfered candidate, or vice versa), prevent identical outer bounding boxes from
    // inflating the score above genuine style-consistent candidates.
    let style_gate = 0.58 + 0.42 * (0.65 * corner_style_sim + 0.35 * local_corner_sim);
    let combined = base_combined * style_gate;

    (combined * 100.0).clamp(0.0, 100.0)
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
    let mut aspect_diff = 0.0f32;
    let aspect_score = if font.width_ratio > 0.05 {
        let log_diff = (avg_query_aspect.max(0.05) / font.width_ratio.max(0.05))
            .ln()
            .abs();
        aspect_diff = (avg_query_aspect - font.width_ratio).abs();
        (-log_diff * 1.6).exp()
    } else {
        0.65
    };

    let has_cjk = chars.iter().any(|&c| is_cjk_ideograph(c));
    let expected_ink = estimate_expected_ink_density(font.weight_class);
    let mut weight_score = (1.0 - (avg_query_ink - expected_ink).abs() * 1.8).clamp(0.0, 1.0);
    // Most Chinese display/rounded/bold fonts leave OS/2 usWeightClass at 400; do not drop them in Stage-1.
    if has_cjk && font.weight_class == 400 {
        weight_score = weight_score.max(0.68);
    }

    let has_latin = chars
        .iter()
        .any(|&c| classify_char_script(c) == CharScriptKind::LatinOrDigit);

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
            0.25
        }
    } else if has_latin {
        if font
            .detected_scripts
            .iter()
            .any(|s| matches!(s.as_str(), "en" | "latin" | "zh_hans" | "zh_hant" | "ja"))
        {
            0.95
        } else {
            0.6
        }
    } else {
        0.8
    };

    let score = (0.48 * aspect_score + 0.32 * weight_score + 0.20 * script_bonus) * 100.0;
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

    let mut total_glyph_score = 0.0f32;
    let mut total_aspect_diff = 0.0f32;
    let mut matched_chars = Vec::with_capacity(samples.len());
    let mut overlay_svgs = Vec::with_capacity(samples.len());

    for (sample, cand_glyph) in samples.iter().zip(cached_glyphs.iter()) {
        let g_score = score_glyph_pair(sample, cand_glyph);
        total_glyph_score += g_score;
        total_aspect_diff += (sample.aspect_ratio - cand_glyph.aspect_ratio).abs();
        matched_chars.push(sample.ch.to_string());
        overlay_svgs.push(cand_glyph.overlay_svg.clone());
    }

    let n = samples.len().max(1) as f32;
    let glyph_score = ((total_glyph_score / n) * 10.0).round() / 10.0;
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

    let mut total_glyph_score = 0.0f32;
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
        total_glyph_score += g_score;
        total_aspect_diff += (sample.aspect_ratio - cand_glyph.aspect_ratio).abs();
        matched_chars.push(sample.ch.to_string());
        overlay_svgs.push(cand_glyph.overlay_svg.clone());
    }

    let n = samples.len().max(1) as f32;
    let glyph_score = ((total_glyph_score / n) * 10.0).round() / 10.0;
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
            let groups: Vec<(String, Vec<LocalCandidate>)> = by_path.into_iter().collect();
            if groups.is_empty() {
                return Vec::new();
            }

            let workers = std::thread::available_parallelism()
                .map(|n| n.get())
                .unwrap_or(4)
                .clamp(2, 8);
            let chunk_size = groups.len().div_ceil(workers).max(1);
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

            std::thread::scope(|s| {
                let mut handles = Vec::new();
                for chunk in groups.chunks(chunk_size) {
                    let samples_ref = samples_for_local.as_slice();
                    let done_c = done_counter.clone();
                    let matched_c = matched_counter.clone();
                    let last_emit_c = last_emit_ms.clone();
                    let top_k_c = live_top_k_local.clone();
                    let cb = progress_local.clone();
                    handles.push(s.spawn(move || {
                        let mut out = Vec::new();
                        for (path, candidates) in chunk {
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
}
