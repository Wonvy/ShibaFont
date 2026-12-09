import type {
  AiConfig,
  OcrBox,
  OcrCharBox,
  OcrConfig,
  OcrLine,
  OcrResult,
} from "../types";
import { recognizeNumberedBoxesWithVisionAI } from "./ai";
import { isPreviewBaseChar } from "./fontLoader";
import {
  alignOcrLineToExactCharBoxes,
  detectCharacterBoxes,
  estimateCharAdvanceWeight,
  sampleImageBorderColor,
  type DetectedBoxRect,
  type OcrCharPrior,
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
 * - Preserves natural ~32–1800px text scale (avoids over-upscaling 40px strips to 120px, which
 *   breaks Windows.Media.Ocr's printed-text detector window!)
 * - Only gently upscales ultra-tiny screenshots (< 32px short edge) up to ~48px
 * - Adds generous uniform border-color padding so edge-touching glyphs are never clipped
 * - In `high_contrast_retry` mode, separates foreground ink onto pure white for dark/gray posters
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
  const rotationDeg = opts.rotationDeg ?? 0;

  let scale = 1;
  const shortSide = Math.min(imgW, imgH);
  const longSide = Math.max(imgW, imgH);
  if (shortSide < 32) {
    scale = Math.min(2, 48 / Math.max(1, shortSide));
  }
  if (longSide * scale > maxLongEdge) {
    scale = maxLongEdge / Math.max(1, longSide);
  }

  const drawW = Math.max(24, Math.round(imgW * scale));
  const drawH = Math.max(24, Math.round(imgH * scale));
  const basePad = opts.padRatio !== undefined
    ? Math.max(16, Math.round(Math.min(drawW, drawH) * opts.padRatio))
    : Math.max(24, Math.min(80, Math.round(Math.min(drawW, drawH) * 0.45)));
  const padX = basePad;
  const padY = basePad;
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
    // Convert dark/gray/colored poster text into crisp black ink on pure white background.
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
      const boosted = ink < 38 ? 0 : Math.min(255, Math.round(((ink - 38) / 217) * 255));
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

/**
 * Identifies high-precision neural scene-text OCR engines (WeChatOCR, Apple Vision, AI Vision,
 * external neural HTTP OCR, or explicit user manual text) whose line & character detection should
 * take precedence over classical global Otsu thresholding.
 */
export function isNeuralOcrEngine(engineUsed?: string | null): boolean {
  if (!engineUsed) return false;
  return (
    engineUsed.startsWith("wechat_ocr") ||
    engineUsed === "macos_vision" ||
    engineUsed === "ai_vision" ||
    engineUsed === "manual" ||
    engineUsed.startsWith("http:")
  );
}

function boxesNearlyIdentical(a: OcrBox, b: OcrBox): boolean {
  return (
    Math.abs(a.x - b.x) < 0.006 &&
    Math.abs(a.y - b.y) < 0.006 &&
    Math.abs(a.w - b.w) < 0.008 &&
    Math.abs(a.h - b.h) < 0.008
  );
}

function subdivideSharedBoxToPriors(
  shared: OcrBox,
  span: OcrCharBox[]
): OcrCharPrior[] {
  const weights = span.map((s) => estimateCharAdvanceWeight(s.ch));
  const totalW = weights.reduce((a, b) => a + b, 0) || span.length;
  const isVert = shared.h > shared.w * 1.65;
  const out: OcrCharPrior[] = [];
  let acc = 0;
  for (let k = 0; k < span.length; k++) {
    const f0 = acc / totalW;
    acc += weights[k];
    const f1 = acc / totalW;
    const subBox: DetectedBoxRect = isVert
      ? {
          x: shared.x,
          y: shared.y + shared.h * f0,
          w: shared.w,
          h: Math.max(0.004, shared.h * (f1 - f0)),
        }
      : {
          x: shared.x + shared.w * f0,
          y: shared.y,
          w: Math.max(0.004, shared.w * (f1 - f0)),
          h: shared.h,
        };
    out.push({
      ch: span[k].ch,
      box: subBox,
      confidence: span[k].confidence,
    });
  }
  return out;
}

/**
 * OCR-guided hybrid localization: uses each OCR line's bounding box (`line.box`) and per-character
 * priors (`line.chars`, e.g. WeChatOCR CTC blocks) to jointly align every character onto exact
 * pixel ink clusters via 1D dynamic programming — eliminating CTC drift & CJK radical splitting.
 */
export function enrichLinesWithHybridCharBoxes(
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
    let charPriors: OcrCharPrior[] = [];

    if (rawChars.length > 0) {
      // Group consecutive chars sharing an identical word-level box (e.g. Apple Vision English words)
      // and subdivide each shared span by advance weight so every char gets a clean monotonic prior.
      let i = 0;
      while (i < rawChars.length) {
        let j = i + 1;
        while (j < rawChars.length && boxesNearlyIdentical(rawChars[i], rawChars[j])) {
          j++;
        }
        const span = rawChars.slice(i, j);
        if (span.length === 1) {
          charPriors.push({
            ch: span[0].ch,
            box: { x: span[0].x, y: span[0].y, w: span[0].w, h: span[0].h },
            confidence: span[0].confidence,
          });
        } else {
          charPriors.push(...subdivideSharedBoxToPriors(span[0], span));
        }
        i = j;
      }
    } else if (line.box.w > 0.004 && line.box.h > 0.004) {
      // Line-only OCR engine (e.g. HTTP wxocr / Umi-OCR): pass character sequence & line box.
      charPriors = lineCharsText.map((ch) => ({
        ch,
        confidence: line.confidence,
      }));
    }

    if (charPriors.length === 0) {
      return { ...line, chars: [] };
    }

    const hasValidLineBox = line.box.w > 0.004 && line.box.h > 0.004;
    let effectiveLineBox: DetectedBoxRect;
    if (hasValidLineBox) {
      effectiveLineBox = line.box;
    } else {
      const withBox = charPriors.filter((p) => p.box && p.box.w > 0 && p.box.h > 0);
      if (withBox.length === 0) return { ...line, chars: [] };
      const minX = Math.min(...withBox.map((p) => p.box!.x));
      const minY = Math.min(...withBox.map((p) => p.box!.y));
      const maxX = Math.max(...withBox.map((p) => p.box!.x + p.box!.w));
      const maxY = Math.max(...withBox.map((p) => p.box!.y + p.box!.h));
      effectiveLineBox = { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
    }

    const aligned = alignOcrLineToExactCharBoxes(img, effectiveLineBox, charPriors, opts);
    const resolved: OcrCharBox[] = aligned.map((c) => ({
      ch: c.ch,
      x: c.x,
      y: c.y,
      w: c.w,
      h: c.h,
      confidence: c.confidence ?? line.confidence,
    }));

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
 * Bound CJK radical forms that almost never appear as standalone words in real typography,
 * commonly hallucinated by printed-text OCR on cursive/handwriting strokes (e.g. 手 -> 犭).
 */
const BOUND_RADICAL_HALLUCINATIONS = new Set([
  "犭", "亻", "氵", "彳", "扌", "讠", "纟", "阝", "饣", "刂", "灬",
  "忄", "衤", "礻", "钅", "卩", "廴", "辶", "夂", "攵", "艹", "宀",
  "疒", "丬", "冫", "冖", "凵", "勹", "匚", "匸", "厶", "彡", "廾",
  "彐", "牜", "罒", "耂", "虍",
]);

export function isLikelyOcrHallucinationChar(ch: string): boolean {
  return BOUND_RADICAL_HALLUCINATIONS.has(ch);
}

function scoreOcrPassQuality(res: OcrResult): number {
  const chars = Array.from(res.fullText.replace(/\s+/g, ""));
  if (chars.length === 0) return 0;
  let score = 0;
  for (const ch of chars) {
    if (isLikelyOcrHallucinationChar(ch)) {
      score -= 0.7;
    } else if (isMatchableGlyphChar(ch)) {
      score += 1.0;
    } else {
      score += 0.15;
    }
  }
  return score * (0.6 + 0.4 * clamp01(res.avgConfidence || 0.8));
}

/**
 * Runs optimized OCR (native OS engine or optional configured external HTTP OCR) with natural
 * resolution preservation, generous border padding, smart high-contrast retry when Pass 1 misses
 * visible glyphs or hallucinates radicals, and hybrid pixel char alignment.
 */
export async function recognizeImageSmart(
  img: HTMLImageElement,
  opts: {
    rotationDeg?: number;
    polarity?: PolarityMode;
    threshold?: number | null;
    langHint?: string;
    engineOverride?: "auto" | "native" | "http";
    visualBoxes?: DetectedBoxRect[];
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
  const firstChars = Array.from(chosen.fullText.replace(/\s+/g, ""));
  const visualCount = opts.visualBoxes?.length ?? 0;
  const hasHallucination = firstChars.some(isLikelyOcrHallucinationChar);
  const neuralFirst = isNeuralOcrEngine(chosen.engineUsed);
  const lowNeuralConf = neuralFirst && chosen.avgConfidence > 0 && chosen.avgConfidence < 0.72;
  const underCovered = !neuralFirst && visualCount >= 2 && firstChars.length < Math.ceil(visualCount * 0.65);

  // Two-pass adaptive retry: if normal pass yielded no text, produced bound-radical hallucinations,
  // had low confidence on neural OCR, or missed a large share of visual glyphs on legacy Windows OCR,
  // retry once on a clean black-on-white perceptual separation and keep whichever pass scores higher.
  if ((chosen.lines.length === 0 || underCovered || hasHallucination || lowNeuralConf) && !opts.signal?.aborted) {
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
      if (scoreOcrPassQuality(retryMapped) > scoreOcrPassQuality(chosen)) {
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
 * Draws numbered red bounding boxes (1..N) onto a padded, upscaled screenshot copy
 * for Set-of-Mark Vision LLM recognition so box-to-character mapping never drifts.
 */
function renderSetOfMarkImage(
  img: HTMLImageElement,
  boxes: DetectedBoxRect[],
  rotationDeg = 0
): string {
  const imgW = img.naturalWidth || img.width;
  const imgH = img.naturalHeight || img.height;
  let scale = 1;
  if (imgW < 420 && imgH < 180) {
    scale = Math.min(3, 420 / Math.max(1, imgW), 180 / Math.max(1, imgH));
  }
  if (Math.max(imgW, imgH) * scale > 1280) {
    scale = 1280 / Math.max(1, Math.max(imgW, imgH));
  }
  const drawW = Math.max(48, Math.round(imgW * scale));
  const drawH = Math.max(48, Math.round(imgH * scale));
  const padTop = 28;
  const padSide = 18;
  const padBottom = 18;
  const totalW = drawW + padSide * 2;
  const totalH = drawH + padTop + padBottom;

  const border = sampleImageBorderColor(img);
  const canvas = document.createElement("canvas");
  canvas.width = totalW;
  canvas.height = totalH;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";

  ctx.fillStyle = `rgb(${border.r}, ${border.g}, ${border.b})`;
  ctx.fillRect(0, 0, totalW, totalH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  if (Math.abs(rotationDeg) > 0.05) {
    ctx.save();
    ctx.translate(padSide + drawW / 2, padTop + drawH / 2);
    ctx.rotate((rotationDeg * Math.PI) / 180);
    ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();
  } else {
    ctx.drawImage(img, padSide, padTop, drawW, drawH);
  }

  ctx.lineWidth = 2;
  ctx.font = "bold 12px monospace";
  ctx.textBaseline = "middle";
  boxes.forEach((b, idx) => {
    const x = padSide + b.x * drawW;
    const y = padTop + b.y * drawH;
    const w = b.w * drawW;
    const h = b.h * drawH;
    ctx.strokeStyle = "#ef4444";
    ctx.strokeRect(x, y, w, h);

    const label = String(idx + 1);
    const tw = Math.max(14, ctx.measureText(label).width + 6);
    const th = 15;
    const ly = Math.max(2, y - th - 2);
    ctx.fillStyle = "#ef4444";
    ctx.fillRect(x, ly, tw, th);
    ctx.fillStyle = "#ffffff";
    ctx.fillText(label, x + 3, ly + th / 2 + 0.5);
  });

  return canvas.toDataURL("image/png");
}

/**
 * Optional AI Vision fallback using ShibaFont's already-configured AI provider (0 extra files).
 * Uses Set-of-Mark numbered box prompting when visual boxes are detected so calligraphy/artistic
 * glyphs map 1-to-1 with zero off-by-one shift.
 */
export async function recognizeImageWithAiFallback(
  img: HTMLImageElement,
  aiConfig: AiConfig,
  ocrConfig?: OcrConfig,
  opts: {
    rotationDeg?: number;
    polarity?: PolarityMode;
    threshold?: number | null;
    visualBoxes?: DetectedBoxRect[];
  } = {}
): Promise<EnhancedOcrResult> {
  const started = performance.now();
  const detectedBoxes = (
    opts.visualBoxes && opts.visualBoxes.length > 0
      ? opts.visualBoxes
      : detectCharacterBoxes(img, {
          polarity: opts.polarity ?? "auto",
          threshold: opts.threshold ?? null,
          rotationDeg: opts.rotationDeg ?? 0,
          maxBoxes: 12,
        })
  ).slice(0, 12);

  const imageUrl =
    detectedBoxes.length > 0
      ? renderSetOfMarkImage(img, detectedBoxes, opts.rotationDeg ?? 0)
      : prepareImageForOcr(img, {
          rotationDeg: opts.rotationDeg,
          mode: "normal",
          maxLongEdge: 1280,
          padRatio: 0.08,
        }).dataUrl;

  const aiRes = await recognizeNumberedBoxesWithVisionAI(
    imageUrl,
    detectedBoxes.length,
    aiConfig,
    ocrConfig?.visionModel
  );

  const cleanedLines = aiRes.fullText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const charsFlat = Array.from(cleanedLines.join("").replace(/\s+/g, ""));
  const hasExplicitMap = Object.keys(aiRes.boxChars).length > 0;

  const allChars: OcrCharBox[] = detectedBoxes
    .map((b, idx) => ({
      ch: hasExplicitMap ? aiRes.boxChars[idx + 1] || "" : charsFlat[idx] || "",
      x: b.x,
      y: b.y,
      w: b.w,
      h: b.h,
      confidence: 0.96,
    }))
    .filter((c) => c.ch.length > 0);

  const lines: OcrLine[] = cleanedLines.map((text, idx) => ({
    text,
    box:
      idx === 0 && detectedBoxes.length > 0
        ? {
            x: Math.min(...detectedBoxes.map((b) => b.x)),
            y: Math.min(...detectedBoxes.map((b) => b.y)),
            w:
              Math.max(...detectedBoxes.map((b) => b.x + b.w)) -
              Math.min(...detectedBoxes.map((b) => b.x)),
            h:
              Math.max(...detectedBoxes.map((b) => b.y + b.h)) -
              Math.min(...detectedBoxes.map((b) => b.y)),
          }
        : { x: 0, y: 0, w: 0, h: 0 },
    confidence: 0.96,
    chars: idx === 0 ? allChars : [],
  }));

  return {
    engineUsed: "ai_vision",
    fullText: cleanedLines.join("\n"),
    lines,
    allChars,
    durationMs: Math.round(performance.now() - started),
    avgConfidence: cleanedLines.length > 0 ? 0.96 : 0,
    warnings: [],
  };
}

/**
 * Manual quick-split fallback ("整行输词按字精切"):
 * When a user types a word/phrase (e.g. "丁香手书") directly into the text bar, splits the
 * primary text line accurately using the exact known character count `N` and selects the best 1–3
 * characters for font matching.
 */
export function applyManualLineTextToBoxes(
  img: HTMLImageElement,
  rawText: string,
  visualAll: DetectedBoxRect[],
  opts: {
    polarity?: PolarityMode;
    threshold?: number | null;
    maxBoxes?: number;
    ocrLineBox?: DetectedBoxRect | null;
  } = {}
): FusedAutoBox[] {
  const chars = Array.from(rawText.replace(/\s+/g, ""));
  if (chars.length === 0) return [];
  const maxBoxes = opts.maxBoxes ?? 3;

  let charBoxes: Array<DetectedBoxRect & { ch: string }>;
  if (!opts.ocrLineBox && visualAll.length === chars.length) {
    charBoxes = visualAll.map((b, idx) => ({ ...b, ch: chars[idx] }));
  } else {
    const lineRect: DetectedBoxRect =
      opts.ocrLineBox && opts.ocrLineBox.w > 0.01 && opts.ocrLineBox.h > 0.01
        ? opts.ocrLineBox
        : visualAll.length > 0
          ? {
              x: Math.min(...visualAll.map((b) => b.x)),
              y: Math.min(...visualAll.map((b) => b.y)),
              w:
                Math.max(...visualAll.map((b) => b.x + b.w)) -
                Math.min(...visualAll.map((b) => b.x)),
              h:
                Math.max(...visualAll.map((b) => b.y + b.h)) -
                Math.min(...visualAll.map((b) => b.y)),
            }
          : { x: 0.02, y: 0.05, w: 0.96, h: 0.9 };
    charBoxes = alignOcrLineToExactCharBoxes(
      img,
      lineRect,
      chars.map((ch) => ({ ch, confidence: 1 })),
      {
        polarity: opts.polarity,
        threshold: opts.threshold,
      }
    );
  }

  const fakeOcr: EnhancedOcrResult = {
    engineUsed: "manual",
    fullText: chars.join(""),
    lines: [],
    durationMs: 0,
    avgConfidence: 1,
    warnings: [],
    allChars: charBoxes.map((c) => ({
      ch: c.ch,
      x: c.x,
      y: c.y,
      w: c.w,
      h: c.h,
      confidence: 1,
    })),
  };

  return buildFusedAutoBoxes(
    charBoxes.map(({ x, y, w, h }) => ({ x, y, w, h })),
    fakeOcr,
    maxBoxes,
    0
  );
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
    (c) =>
      isMatchableGlyphChar(c.ch) &&
      !isLikelyOcrHallucinationChar(c.ch) &&
      c.w >= 0.006 &&
      c.h >= 0.008
  );
  if (valid.length === 0) return [];

  const maxArea = Math.max(...valid.map((c) => c.w * c.h), 1e-4);
  const maxH = Math.max(...valid.map((c) => c.h), 1e-4);

  // Deduplicate identical characters, keeping the largest/cleanest occurrence of each character.
  // Strongly favor the dominant headline typographic tier (`heightRatio >= 0.62`) so multi-line
  // posters/screenshots don't mix giant title fonts with tiny caption fonts in one 3-char query.
  const bestByChar = new Map<string, { item: OcrCharBox; score: number }>();
  for (const item of valid) {
    const heightRatio = clamp01(item.h / maxH);
    const areaScore = Math.sqrt(clamp01((item.w * item.h) / maxArea));
    const ar = item.w / Math.max(1e-4, item.h);
    const arScore = Math.exp(-Math.abs(Math.log(Math.max(0.25, ar) / 0.88)) * 1.1);
    const structScore = glyphDiscriminationScore(item.ch);
    const previewBonus = isPreviewBaseChar(item.ch) ? 0.14 : 0;
    const dominantTierBonus = heightRatio >= 0.62 ? 0.36 : heightRatio >= 0.45 ? 0.12 : 0;
    const score =
      item.confidence * 0.22 +
      heightRatio * 0.22 +
      areaScore * 0.16 +
      structScore * 0.26 +
      arScore * 0.14 +
      previewBonus +
      dominantTierBonus;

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
    if (!c.ch.trim() || isLikelyOcrHallucinationChar(c.ch)) continue;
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

export interface FusedAutoBox extends DetectedBoxRect {
  ch: string;
  confidence: number;
}

function boxIoU(a: DetectedBoxRect, b: DetectedBoxRect): number {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const inter = ix * iy;
  if (inter <= 0) return 0;
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * Neural-OCR-first hybrid auto-box fusion:
 * - When a high-precision neural OCR engine (WeChatOCR, Apple Vision, AI Vision, HTTP wxocr/Umi-OCR,
 *   or manual line split) returns valid aligned characters, ALWAYS use its OCR-guided DP-aligned
 *   character boxes as primary — never letting broken classical Otsu boxes override WeChatOCR.
 * - When falling back to legacy printed-text engines (Windows.Media.Ocr), retain the visual-anchored
 *   reliability gate so radical hallucinations / missed handwriting glyphs never drop clean visual boxes.
 */
export function buildFusedAutoBoxes(
  visualAll: DetectedBoxRect[],
  ocr: EnhancedOcrResult,
  maxBoxes = 3,
  cycleOffset = 0
): FusedAutoBox[] {
  const cleanOcrChars = ocr.allChars.filter(
    (c) =>
      isMatchableGlyphChar(c.ch) &&
      !isLikelyOcrHallucinationChar(c.ch) &&
      c.w >= 0.006 &&
      c.h >= 0.008
  );

  // 1) Neural OCR primary path (WeChatOCR / Apple Vision / AI Vision / HTTP neural OCR / manual):
  // Boxes in `ocr.allChars` are already pixel-aligned via `alignOcrLineToExactCharBoxes`!
  if (isNeuralOcrEngine(ocr.engineUsed) && cleanOcrChars.length > 0) {
    const picked = pickBestGlyphBoxesFromOcr(ocr, maxBoxes, cycleOffset);
    return picked.map((c) => ({
      x: c.x,
      y: c.y,
      w: c.w,
      h: c.h,
      ch: c.ch,
      confidence: c.confidence,
    }));
  }

  // 2) Legacy OCR on complex photo/multi-line scene where visual CV missed text clearly.
  const useOcrPrimary =
    visualAll.length === 0 ||
    cleanOcrChars.length >= Math.max(2, visualAll.length + 2);

  if (useOcrPrimary) {
    const picked = pickBestGlyphBoxesFromOcr(ocr, maxBoxes, cycleOffset);
    return picked.map((c) => {
      // Snap to complete visual box if it cleanly encloses this legacy OCR glyph.
      const snap = visualAll.find((vb) => boxIoU(vb, c) >= 0.48);
      return {
        x: snap ? snap.x : c.x,
        y: snap ? snap.y : c.y,
        w: snap ? snap.w : c.w,
        h: snap ? snap.h : c.h,
        ch: c.ch,
        confidence: c.confidence,
      };
    });
  }

  // Reliability check: when OCR misses >65% of clearly segmented visual characters on the same
  // line or emits a high ratio of bound-radical hallucinations (typical when printed-text OCR
  // meets cursive/brush calligraphy like "丁香手书" -> "仃犭"), keep all clean visual boxes and
  // avoid auto-filling likely wrong characters that would poison glyph-outline matching.
  const rawNonWs = Array.from(ocr.fullText.replace(/\s+/g, ""));
  const hallucinationCount = rawNonWs.filter(isLikelyOcrHallucinationChar).length;
  const matchedVisualCount = visualAll.filter((vb) =>
    Boolean(findBestCharForBox(vb, cleanOcrChars))
  ).length;
  const ocrUnreliableForAutofill =
    (visualAll.length >= 3 && matchedVisualCount / visualAll.length <= 0.35) ||
    (rawNonWs.length >= 2 && hallucinationCount / rawNonWs.length >= 0.35);

  // Visual-anchored mode: preserve every cleanly detected visual glyph and attach reliable OCR labels.
  const maxArea = Math.max(...visualAll.map((b) => b.w * b.h), 1e-4);
  const annotated = visualAll.map((vb, idx) => {
    const match = ocrUnreliableForAutofill ? null : findBestCharForBox(vb, cleanOcrChars);
    const ch = match?.ch ?? "";
    const conf = match?.confidence ?? 0;
    const areaScore = Math.sqrt(clamp01((vb.w * vb.h) / maxArea));
    const ar = vb.w / Math.max(1e-4, vb.h);
    const arScore = Math.exp(-Math.abs(Math.log(Math.max(0.25, ar) / 0.9)) * 1.15);
    const hugsEdge = vb.x <= 0.01 || vb.x + vb.w >= 0.99;
    const edgeMult = hugsEdge ? 0.82 : 1.0;
    const ocrBonus = ch
      ? 0.16 + (isPreviewBaseChar(ch) ? 0.1 : 0) + glyphDiscriminationScore(ch) * 0.12
      : 0;
    const score = (areaScore * 0.42 + arScore * 0.38 + ocrBonus) * edgeMult;
    return {
      x: vb.x,
      y: vb.y,
      w: vb.w,
      h: vb.h,
      ch,
      confidence: conf,
      score,
      idx,
    };
  });

  // Sort by quality, select `maxBoxes` (supporting cycling), then present in natural reading order.
  const ranked = [...annotated].sort((a, b) => b.score - a.score);
  const count = Math.min(maxBoxes, ranked.length);
  const start = ranked.length > count ? (cycleOffset * count) % ranked.length : 0;
  const chosen: typeof annotated = [];
  for (let i = 0; i < count; i++) {
    chosen.push(ranked[(start + i) % ranked.length]);
  }
  chosen.sort((a, b) => a.idx - b.idx);

  return chosen.map(({ x, y, w, h, ch, confidence }) => ({
    x,
    y,
    w,
    h,
    ch,
    confidence,
  }));
}

export function formatOcrEngineLabel(engineUsed: string, locale: "zh" | "en" = "zh"): string {
  switch (engineUsed) {
    case "macos_vision":
      return "Apple Vision";
    case "windows_ocr":
      return "Windows OCR";
    case "wechat_ocr_v4":
    case "wechat_ocr_v3":
    case "wechat_ocr_portable":
      return locale === "zh" ? "微信 OCR" : "WeChat OCR";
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
