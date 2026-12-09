import type {
  AiConfig,
  OcrBox,
  OcrCharBox,
  OcrConfig,
  OcrLine,
  OcrResult,
} from "../types";
import { recognizeTextWithVisionAI } from "./ai";
import { isPreviewBaseChar } from "./fontLoader";
import {
  detectCharacterBoxes,
  refineCropBoxToInk,
  sampleImageBorderColor,
  splitLineRegionByCharCount,
  type DetectedBoxRect,
  type PolarityMode,
} from "./imageGlyphPreprocess";
import { ocrRecognizeImage } from "./tauri";

export interface EnhancedOcrResult extends OcrResult {
  /** Flattened, pixel-refined character boxes across all lines for 1-click selection & 0ms drag fill. */
  allChars: OcrCharBox[];
}

interface PreparedOcrImage {
  dataUrl: string;
  base64: string;
  width: number;
  height: number;
  /** Mapping of the original image area inside the padded canvas (normalized 0..1). */
  contentX: number;
  contentY: number;
  contentW: number;
  contentH: number;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

/**
 * Prepares an image for OS-native / HTTP OCR:
 * - Upscales small screenshots so tiny text becomes readable
 * - Caps oversized screenshots at `maxLongEdge` to keep latency low
 * - Pads all 4 sides with the detected border background color (prevents edge-touching text misses)
 * - In `high_contrast_retry` mode, separates perceptual foreground from dark/colored backgrounds into
 *   crisp black-on-white text for a second pass when Pass 1 returns empty.
 */
function prepareImageForOcr(
  img: HTMLImageElement,
  opts: {
    rotationDeg?: number;
    mode?: "normal" | "high_contrast_retry";
    maxLongEdge?: number;
    padRatio?: number;
  } = {}
): PreparedOcrImage {
  const imgW = img.naturalWidth || img.width;
  const imgH = img.naturalHeight || img.height;
  const maxLongEdge = opts.maxLongEdge ?? 1800;
  const padRatio = opts.padRatio ?? 0.14;
  const rotationDeg = opts.rotationDeg ?? 0;

  let scale = 1;
  const shortSide = Math.min(imgW, imgH);
  const longSide = Math.max(imgW, imgH);
  if (shortSide < 180) {
    scale = Math.min(3, 180 / Math.max(1, shortSide));
  }
  if (longSide * scale > maxLongEdge) {
    scale = maxLongEdge / Math.max(1, longSide);
  }

  const drawW = Math.max(32, Math.round(imgW * scale));
  const drawH = Math.max(32, Math.round(imgH * scale));
  const padX = Math.max(16, Math.round(drawW * padRatio));
  const padY = Math.max(16, Math.round(drawH * padRatio));
  const totalW = drawW + padX * 2;
  const totalH = drawH + padY * 2;

  const border = sampleImageBorderColor(img);
  const canvas = document.createElement("canvas");
  canvas.width = totalW;
  canvas.height = totalH;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    return {
      dataUrl: "",
      base64: "",
      width: totalW,
      height: totalH,
      contentX: padX / totalW,
      contentY: padY / totalH,
      contentW: drawW / totalW,
      contentH: drawH / totalH,
    };
  }

  ctx.fillStyle = `rgb(${border.r}, ${border.g}, ${border.b})`;
  ctx.fillRect(0, 0, totalW, totalH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  if (Math.abs(rotationDeg) > 0.05) {
    ctx.save();
    ctx.translate(totalW / 2, totalH / 2);
    ctx.rotate((rotationDeg * Math.PI) / 180);
    ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();
  } else {
    ctx.drawImage(img, padX, padY, drawW, drawH);
  }

  if (opts.mode === "high_contrast_retry") {
    // Convert dark/colored poster text into clean dark-on-white grayscale for native OCR retry.
    const imageData = ctx.getImageData(0, 0, totalW, totalH);
    const data = imageData.data;
    const totalPx = totalW * totalH;
    const dist = new Float32Array(totalPx);
    let maxDist = 1;
    const bgLuma = 0.299 * border.r + 0.587 * border.g + 0.114 * border.b;
    for (let i = 0; i < totalPx; i++) {
      const p = i * 4;
      const r = data[p];
      const g = data[p + 1];
      const b = data[p + 2];
      const dr = r - border.r;
      const dg = g - border.g;
      const db = b - border.b;
      const colorDist = Math.sqrt(2 * dr * dr + 4 * dg * dg + 3 * db * db) / 3;
      const lumaDiff = Math.abs(0.299 * r + 0.587 * g + 0.114 * b - bgLuma);
      const val = Math.max(lumaDiff, colorDist * 0.96);
      dist[i] = val;
      if (val > maxDist) maxDist = val;
    }
    const normScale = maxDist > 24 ? 255 / maxDist : 1;
    for (let i = 0; i < totalPx; i++) {
      const ink = Math.min(255, Math.max(0, dist[i] * normScale));
      // Mild S-curve boost suppresses background texture while keeping anti-aliased strokes crisp.
      const boosted = ink < 42 ? 0 : Math.min(255, Math.round(((ink - 42) / 213) * 255));
      const shade = 255 - boosted;
      const p = i * 4;
      data[p] = shade;
      data[p + 1] = shade;
      data[p + 2] = shade;
      data[p + 3] = 255;
    }
    ctx.putImageData(imageData, 0, 0);
  }

  const dataUrl = canvas.toDataURL("image/png");
  const comma = dataUrl.indexOf(",");
  const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  return {
    dataUrl,
    base64,
    width: totalW,
    height: totalH,
    contentX: padX / totalW,
    contentY: padY / totalH,
    contentW: drawW / totalW,
    contentH: drawH / totalH,
  };
}

function unpadBox(box: OcrBox, prep: PreparedOcrImage): OcrBox {
  if (box.w <= 0 || box.h <= 0) return { x: 0, y: 0, w: 0, h: 0 };
  const x0 = clamp01((box.x - prep.contentX) / Math.max(1e-5, prep.contentW));
  const y0 = clamp01((box.y - prep.contentY) / Math.max(1e-5, prep.contentH));
  const x1 = clamp01((box.x + box.w - prep.contentX) / Math.max(1e-5, prep.contentW));
  const y1 = clamp01((box.y + box.h - prep.contentY) / Math.max(1e-5, prep.contentH));
  return {
    x: Number(x0.toFixed(4)),
    y: Number(y0.toFixed(4)),
    w: Number(Math.max(0, x1 - x0).toFixed(4)),
    h: Number(Math.max(0, y1 - y0).toFixed(4)),
  };
}

function remapOcrResultToOriginalCoords(raw: OcrResult, prep: PreparedOcrImage): OcrResult {
  return {
    ...raw,
    lines: raw.lines.map((line) => ({
      ...line,
      box: unpadBox(line.box, prep),
      chars: (line.chars || [])
        .map((c) => {
          const b = unpadBox(c, prep);
          return { ...c, ...b };
        })
        .filter((c) => c.w > 0.005 && c.h > 0.005),
    })),
  };
}

function boxesNearlyIdentical(a: OcrBox, b: OcrBox): boolean {
  return (
    Math.abs(a.x - b.x) < 0.006 &&
    Math.abs(a.y - b.y) < 0.006 &&
    Math.abs(a.w - b.w) < 0.008 &&
    Math.abs(a.h - b.h) < 0.008
  );
}

/**
 * Hybrid localization: combines OCR's accurate text & coarse line/word boxes with pixel-level
 * valley splitting & tight ink refinement so every single character has a clean glyph box.
 */
function enrichLinesWithHybridCharBoxes(
  img: HTMLImageElement,
  result: OcrResult,
  opts: { polarity?: PolarityMode; threshold?: number | null } = {}
): EnhancedOcrResult {
  const allChars: OcrCharBox[] = [];
  const enrichedLines: OcrLine[] = result.lines.map((line) => {
    const lineCharsText = Array.from(line.text.replace(/\s+/g, ""));
    if (lineCharsText.length === 0) {
      return { ...line, chars: [] };
    }

    const rawChars = line.chars || [];
    let resolved: OcrCharBox[] = [];

    if (rawChars.length > 0) {
      // Group consecutive chars that share an identical bounding box (e.g. Apple Vision `.accurate`
      // returning the enclosing English word rect for each letter) and split each shared span cleanly.
      let i = 0;
      while (i < rawChars.length) {
        let j = i + 1;
        while (j < rawChars.length && boxesNearlyIdentical(rawChars[i], rawChars[j])) {
          j++;
        }
        const span = rawChars.slice(i, j);
        if (span.length === 1) {
          const refined = refineCropBoxToInk(img, span[0], opts);
          resolved.push({
            ch: span[0].ch,
            x: refined.x,
            y: refined.y,
            w: refined.w,
            h: refined.h,
            confidence: span[0].confidence,
          });
        } else {
          const splitBoxes = splitLineRegionByCharCount(
            img,
            span[0],
            span.map((s) => s.ch),
            opts
          );
          for (let k = 0; k < splitBoxes.length; k++) {
            resolved.push({
              ch: splitBoxes[k].ch,
              x: splitBoxes[k].x,
              y: splitBoxes[k].y,
              w: splitBoxes[k].w,
              h: splitBoxes[k].h,
              confidence: span[k]?.confidence ?? line.confidence,
            });
          }
        }
        i = j;
      }
    } else if (line.box.w > 0.01 && line.box.h > 0.01) {
      // Engine only returned line-level boxes (e.g. wxocr / Umi-OCR): split by known char count!
      const splitBoxes = splitLineRegionByCharCount(img, line.box, lineCharsText, opts);
      resolved = splitBoxes.map((b) => ({
        ch: b.ch,
        x: b.x,
        y: b.y,
        w: b.w,
        h: b.h,
        confidence: line.confidence,
      }));
    }

    for (const c of resolved) {
      allChars.push(c);
    }
    return {
      ...line,
      chars: resolved,
    };
  });

  return {
    ...result,
    lines: enrichedLines,
    allChars,
  };
}

/**
 * Runs optimized OCR (native OS engine or optional configured external HTTP OCR) with automatic
 * upscaling, border padding, high-contrast retry on dark/gradient posters, and hybrid pixel char alignment.
 */
export async function recognizeImageSmart(
  img: HTMLImageElement,
  opts: {
    rotationDeg?: number;
    polarity?: PolarityMode;
    threshold?: number | null;
    langHint?: string;
    engineOverride?: "auto" | "native" | "http";
    signal?: AbortSignal;
  } = {}
): Promise<EnhancedOcrResult> {
  const prepNormal = prepareImageForOcr(img, {
    rotationDeg: opts.rotationDeg,
    mode: "normal",
  });

  const firstRaw = await ocrRecognizeImage(
    {
      imageBase64: prepNormal.base64,
      imageWidth: prepNormal.width,
      imageHeight: prepNormal.height,
      langHint: opts.langHint,
      engineOverride: opts.engineOverride,
    },
    opts.signal
  );

  let chosen = remapOcrResultToOriginalCoords(firstRaw, prepNormal);

  // Two-pass adaptive retry: if normal pass yielded no text (common for Windows OCR on
  // light-on-dark / gradient posters), retry once on a clean black-on-white perceptual separation.
  if (chosen.lines.length === 0 && !opts.signal?.aborted) {
    try {
      const prepContrast = prepareImageForOcr(img, {
        rotationDeg: opts.rotationDeg,
        mode: "high_contrast_retry",
      });
      const retryRaw = await ocrRecognizeImage(
        {
          imageBase64: prepContrast.base64,
          imageWidth: prepContrast.width,
          imageHeight: prepContrast.height,
          langHint: opts.langHint,
          engineOverride: opts.engineOverride,
        },
        opts.signal
      );
      const retryMapped = remapOcrResultToOriginalCoords(retryRaw, prepContrast);
      if (retryMapped.lines.length > 0) {
        chosen = {
          ...retryMapped,
          durationMs: chosen.durationMs + retryMapped.durationMs,
        };
      }
    } catch {
      // Keep first pass result silently.
    }
  }

  return enrichLinesWithHybridCharBoxes(img, chosen, {
    polarity: opts.polarity,
    threshold: opts.threshold,
  });
}

/**
 * Optional AI Vision fallback using ShibaFont's already-configured AI provider (0 extra files).
 * Extracts accurate text on artistic/calligraphy posters and maps characters onto detected glyph boxes.
 */
export async function recognizeImageWithAiFallback(
  img: HTMLImageElement,
  aiConfig: AiConfig,
  ocrConfig?: OcrConfig,
  opts: { rotationDeg?: number; polarity?: PolarityMode; threshold?: number | null } = {}
): Promise<EnhancedOcrResult> {
  const started = performance.now();
  const prep = prepareImageForOcr(img, {
    rotationDeg: opts.rotationDeg,
    mode: "normal",
    maxLongEdge: 1280,
    padRatio: 0.08,
  });
  const fullText = await recognizeTextWithVisionAI(
    prep.dataUrl,
    aiConfig,
    ocrConfig?.visionModel
  );
  const cleanedLines = fullText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // Pair AI-extracted text with local glyph boxes so users still get auto-filled boxes.
  const charsFlat = Array.from(cleanedLines.join("").replace(/\s+/g, ""));
  const detectedBoxes = detectCharacterBoxes(img, {
    polarity: opts.polarity ?? "auto",
    threshold: opts.threshold ?? null,
    maxBoxes: 3,
  });

  const allChars: OcrCharBox[] = detectedBoxes.map((b, idx) => ({
    ch: charsFlat[idx] || "",
    x: b.x,
    y: b.y,
    w: b.w,
    h: b.h,
    confidence: 0.95,
  })).filter((c) => c.ch.length > 0);

  const lines: OcrLine[] = cleanedLines.map((text, idx) => ({
    text,
    box: idx === 0 && detectedBoxes.length > 0
      ? {
          x: Math.min(...detectedBoxes.map((b) => b.x)),
          y: Math.min(...detectedBoxes.map((b) => b.y)),
          w: Math.max(...detectedBoxes.map((b) => b.x + b.w)) - Math.min(...detectedBoxes.map((b) => b.x)),
          h: Math.max(...detectedBoxes.map((b) => b.y + b.h)) - Math.min(...detectedBoxes.map((b) => b.y)),
        }
      : { x: 0, y: 0, w: 0, h: 0 },
    confidence: 0.95,
    chars: idx === 0 ? allChars : [],
  }));

  return {
    engineUsed: "ai_vision",
    fullText: cleanedLines.join("\n"),
    lines,
    allChars,
    durationMs: Math.round(performance.now() - started),
    avgConfidence: cleanedLines.length > 0 ? 0.95 : 0,
    warnings: [],
  };
}

const LOW_DISCRIMINATION_CHARS = new Set([
  "一", "二", "三", "十", "丨", "丶", "丿", "乙", "口", "人", "八", "入",
  "l", "I", "1", "|", "i", "o", "O", "0", "c", "C", "v", "V", "x", "X",
]);

function isMatchableGlyphChar(ch: string): boolean {
  if (!ch || ch.trim().length === 0) return false;
  const cp = ch.codePointAt(0) ?? 0;
  // CJK ideographs, Hiragana/Katakana, Hangul, Latin letters, digits.
  if (
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x20000 && cp <= 0x2a6df) ||
    (cp >= 0x3040 && cp <= 0x30ff) ||
    (cp >= 0xac00 && cp <= 0xd7af)
  ) {
    return true;
  }
  return /[A-Za-z0-9]/.test(ch);
}

function glyphDiscriminationScore(ch: string): number {
  if (LOW_DISCRIMINATION_CHARS.has(ch)) return 0.35;
  const cp = ch.codePointAt(0) ?? 0;
  // CJK ideographs carry rich stroke & terminal structure for font identification.
  if (cp >= 0x4e00 && cp <= 0x9fff) return 1.0;
  if (/[gGaAeERrSsQqBbKkMmWwNnHhDdFfTtYy23456789]/.test(ch)) return 0.92;
  return 0.72;
}

/**
 * Selects up to `maxBoxes` highest-value character boxes for font matching, prioritizing:
 * 1) High OCR confidence & prominent glyph area
 * 2) Structurally rich characters (skipping punctuation & simple 1-stroke glyphs)
 * 3) Characters covered by ShibaFont's cloud preview subset (`BASE_PREVIEW_CHARS`)
 * Supports cycling via `cycleOffset` ("换一批字").
 */
export function pickBestGlyphBoxesFromOcr(
  ocr: EnhancedOcrResult,
  maxBoxes = 3,
  cycleOffset = 0
): OcrCharBox[] {
  const valid = ocr.allChars.filter(
    (c) => isMatchableGlyphChar(c.ch) && c.w >= 0.015 && c.h >= 0.015
  );
  if (valid.length === 0) return [];

  const maxArea = Math.max(...valid.map((c) => c.w * c.h), 1e-4);

  // Deduplicate identical characters, keeping the largest/cleanest occurrence of each character.
  const bestByChar = new Map<string, { item: OcrCharBox; score: number }>();
  for (const item of valid) {
    const areaScore = Math.sqrt(clamp01((item.w * item.h) / maxArea));
    const ar = item.w / Math.max(1e-4, item.h);
    const arScore = Math.exp(-Math.abs(Math.log(Math.max(0.25, ar) / 0.88)) * 1.1);
    const structScore = glyphDiscriminationScore(item.ch);
    const previewBonus = isPreviewBaseChar(item.ch) ? 0.16 : 0;
    const score =
      item.confidence * 0.24 +
      areaScore * 0.28 +
      structScore * 0.32 +
      arScore * 0.16 +
      previewBonus;

    const existing = bestByChar.get(item.ch);
    if (!existing || score > existing.score) {
      bestByChar.set(item.ch, { item, score });
    }
  }

  const ranked = Array.from(bestByChar.values())
    .sort((a, b) => b.score - a.score)
    .map((e) => e.item);

  const count = Math.min(maxBoxes, ranked.length);
  const start = ranked.length > count ? (cycleOffset * count) % ranked.length : 0;
  const picked: OcrCharBox[] = [];
  for (let i = 0; i < count; i++) {
    picked.push(ranked[(start + i) % ranked.length]);
  }

  // Present chosen boxes in natural reading order (top-to-bottom, left-to-right).
  picked.sort((a, b) => {
    const ay = a.y + a.h * 0.5;
    const by = b.y + b.h * 0.5;
    const tol = Math.min(a.h, b.h) * 0.55;
    if (Math.abs(ay - by) <= tol) return a.x - b.x;
    return ay - by;
  });

  return picked;
}

/**
 * 0ms cache lookup: given a user-drawn/moved crop box, finds the best overlapping character
 * from the cached full-image OCR result so manual box adjustments auto-fill `ch` instantly.
 */
export function findBestCharForBox(
  box: DetectedBoxRect,
  allChars: OcrCharBox[]
): OcrCharBox | null {
  if (allChars.length === 0 || box.w <= 0 || box.h <= 0) return null;
  const bx1 = box.x + box.w;
  const by1 = box.y + box.h;
  const bArea = box.w * box.h;
  const bcx = box.x + box.w * 0.5;
  const bcy = box.y + box.h * 0.5;

  let best: OcrCharBox | null = null;
  let bestScore = 0;

  for (const c of allChars) {
    if (!c.ch.trim()) continue;
    const cx1 = c.x + c.w;
    const cy1 = c.y + c.h;
    const ix = Math.max(0, Math.min(bx1, cx1) - Math.max(box.x, c.x));
    const iy = Math.max(0, Math.min(by1, cy1) - Math.max(box.y, c.y));
    const inter = ix * iy;
    if (inter <= 0) continue;

    const cArea = c.w * c.h;
    const union = bArea + cArea - inter;
    const iou = union > 0 ? inter / union : 0;
    const ccx = c.x + c.w * 0.5;
    const ccy = c.y + c.h * 0.5;
    const centerIn =
      ccx >= box.x && ccx <= bx1 && ccy >= box.y && ccy <= by1 &&
      bcx >= c.x && bcx <= cx1 && bcy >= c.y && bcy <= cy1;
    const coverMin = inter / Math.max(1e-6, Math.min(bArea, cArea));
    const score = iou + (centerIn ? 0.25 : 0) + coverMin * 0.15;

    if ((iou >= 0.28 || (centerIn && coverMin >= 0.5)) && score > bestScore) {
      bestScore = score;
      best = c;
    }
  }

  return best;
}

export function formatOcrEngineLabel(engineUsed: string, locale: "zh" | "en" = "zh"): string {
  switch (engineUsed) {
    case "macos_vision":
      return "Apple Vision";
    case "windows_ocr":
      return "Windows OCR";
    case "ai_vision":
      return locale === "zh" ? "AI 视觉" : "AI Vision";
    case "http:wxocr":
      return "wechat-ocr";
    case "http:umi_ocr":
      return "Umi-OCR";
    default:
      if (engineUsed.startsWith("http:")) {
        return locale === "zh" ? "外部 OCR" : "HTTP OCR";
      }
      return engineUsed;
  }
}
