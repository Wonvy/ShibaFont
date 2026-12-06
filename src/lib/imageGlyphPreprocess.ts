import type { GlyphQuerySample } from "../types";

export const CANONICAL_GLYPH_SIZE = 64;
const CANONICAL_SIZE = CANONICAL_GLYPH_SIZE;
const RASTER_PAD = 4;
const ACTIVE_BOX = CANONICAL_GLYPH_SIZE - RASTER_PAD * 2; // 56

export interface NormalizedCropBox {
  id: string;
  /** Normalized coordinates (0..1) relative to the loaded image dimensions. */
  x: number;
  y: number;
  w: number;
  h: number;
  ch: string;
}

export type PolarityMode = "auto" | "dark_on_light" | "light_on_dark";

export interface CropPreprocessOptions {
  threshold: number | null; // null = auto Otsu
  polarity: PolarityMode;
  rotationDeg: number;
}

export interface PreprocessedGlyphResult {
  sample: GlyphQuerySample;
  /** Data URL of the cropped normalized preview for UI thumbnail / overlay background. */
  previewDataUrl: string;
  /** Original (rotated, un-thresholded) tight-cropped data URL for overlay diff reference. */
  rawCropDataUrl: string;
  usedThreshold: number;
  inverted: boolean;
}

function computeOtsuThreshold(hist: Uint32Array, total: number): number {
  if (total <= 0) return 128;
  let sumAll = 0;
  for (let i = 0; i < 256; i++) {
    sumAll += i * hist[i];
  }
  let sumBg = 0;
  let wBg = 0;
  let maxVar = -1;
  let bestT = 128;

  for (let t = 0; t < 256; t++) {
    wBg += hist[t];
    if (wBg === 0) continue;
    const wFg = total - wBg;
    if (wFg === 0) break;
    sumBg += t * hist[t];
    const meanBg = sumBg / wBg;
    const meanFg = (sumAll - sumBg) / wFg;
    const betweenVar = wBg * wFg * (meanBg - meanFg) * (meanBg - meanFg);
    if (betweenVar > maxVar) {
      maxVar = betweenVar;
      bestT = t;
    }
  }
  return Math.max(24, Math.min(232, bestT));
}

function detectBorderStats(
  rgb: Uint8ClampedArray,
  luma: Float32Array,
  w: number,
  h: number
): { bgR: number; bgG: number; bgB: number; bgLuma: number; darkBg: boolean } {
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let sumLuma = 0;
  let count = 0;
  const band = Math.max(1, Math.min(3, Math.floor(Math.min(w, h) * 0.08)));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (x < band || x >= w - band || y < band || y >= h - band) {
        const idx = y * w + x;
        const p = idx * 4;
        sumR += rgb[p];
        sumG += rgb[p + 1];
        sumB += rgb[p + 2];
        sumLuma += luma[idx];
        count++;
      }
    }
  }
  const n = Math.max(1, count);
  const bgLuma = sumLuma / n;
  return {
    bgR: sumR / n,
    bgG: sumG / n,
    bgB: sumB / n,
    bgLuma,
    darkBg: bgLuma < 128,
  };
}

/**
 * Extracts a normalized 64x64 grayscale glyph sample (ink = 255, background = 0)
 * matching the Rust `font_matcher::rasterize_face_glyph` tight-bbox contract.
 */
export function preprocessCropToGlyph(
  img: HTMLImageElement,
  box: NormalizedCropBox,
  opts: CropPreprocessOptions
): PreprocessedGlyphResult | null {
  const imgW = img.naturalWidth || img.width;
  const imgH = img.naturalHeight || img.height;
  if (imgW <= 0 || imgH <= 0) return null;

  const ch = Array.from(box.ch.trim())[0] || "";
  const sx = Math.max(0, Math.min(imgW - 1, box.x * imgW));
  const sy = Math.max(0, Math.min(imgH - 1, box.y * imgH));
  const sw = Math.max(4, Math.min(imgW - sx, box.w * imgW));
  const sh = Math.max(4, Math.min(imgH - sy, box.h * imgH));

  // Work at clean intermediate resolution so rounded corners & tight bbox stay smooth.
  const targetMax = 192;
  const workScale = Math.max(1, Math.min(4, targetMax / Math.max(sw, sh)));
  const workW = Math.max(24, Math.round(sw * workScale));
  const workH = Math.max(24, Math.round(sh * workScale));

  const workCanvas = document.createElement("canvas");
  workCanvas.width = workW;
  workCanvas.height = workH;
  const wctx = workCanvas.getContext("2d", { willReadFrequently: true });
  if (!wctx) return null;

  wctx.fillStyle = "#ffffff";
  wctx.fillRect(0, 0, workW, workH);
  wctx.save();
  wctx.translate(workW / 2, workH / 2);
  if (Math.abs(opts.rotationDeg) > 0.05) {
    wctx.rotate((opts.rotationDeg * Math.PI) / 180);
  }
  wctx.drawImage(img, sx, sy, sw, sh, -workW / 2, -workH / 2, workW, workH);
  wctx.restore();

  const imgData = wctx.getImageData(0, 0, workW, workH);
  const rgba = imgData.data;
  const total = workW * workH;
  const rgbFlat = new Uint8ClampedArray(total * 4);
  const luma = new Float32Array(total);
  const hist = new Uint32Array(256);

  for (let i = 0; i < total; i++) {
    const p = i * 4;
    const alpha = rgba[p + 3] / 255;
    // Composite over white background if image has alpha
    const r = rgba[p] * alpha + 255 * (1 - alpha);
    const g = rgba[p + 1] * alpha + 255 * (1 - alpha);
    const b = rgba[p + 2] * alpha + 255 * (1 - alpha);
    rgbFlat[p] = r;
    rgbFlat[p + 1] = g;
    rgbFlat[p + 2] = b;
    rgbFlat[p + 3] = 255;
    const y = 0.299 * r + 0.587 * g + 0.114 * b;
    luma[i] = y;
  }

  const border = detectBorderStats(rgbFlat, luma, workW, workH);
  const inverted =
    opts.polarity === "light_on_dark"
      ? true
      : opts.polarity === "dark_on_light"
        ? false
        : border.darkBg;

  // In auto polarity mode, compute hybrid color-contrast signal so colored text on colored
  // backgrounds (even with similar luminance) separates cleanly from the border background.
  const signal = new Float32Array(total);
  if (opts.polarity === "auto") {
    for (let i = 0; i < total; i++) {
      const p = i * 4;
      const dr = rgbFlat[p] - border.bgR;
      const dg = rgbFlat[p + 1] - border.bgG;
      const db = rgbFlat[p + 2] - border.bgB;
      const colorDist = Math.sqrt(dr * dr + dg * dg + db * db) / 1.73205;
      const lumaDiff = Math.abs(luma[i] - border.bgLuma);
      const val = Math.max(0, Math.min(255, Math.max(lumaDiff, colorDist * 0.92)));
      signal[i] = val;
      hist[Math.round(val)]++;
    }
  } else {
    for (let i = 0; i < total; i++) {
      const val = Math.max(0, Math.min(255, luma[i]));
      signal[i] = val;
      hist[Math.round(val)]++;
    }
  }

  const usedThreshold =
    opts.threshold !== null
      ? Math.max(16, Math.min(240, Math.round(opts.threshold)))
      : computeOtsuThreshold(hist, total);

  // Convert signal into ink strength (0 = background, 255 = ink) with a narrow anti-aliased ramp.
  const inkMap = new Uint8Array(total);
  const rampHalf = 14;
  for (let i = 0; i < total; i++) {
    const val = signal[i];
    const diff =
      opts.polarity === "auto"
        ? val - usedThreshold
        : inverted
          ? val - usedThreshold
          : usedThreshold - val;
    const norm = Math.max(0, Math.min(1, (diff + rampHalf) / (2 * rampHalf)));
    inkMap[i] = Math.round(norm * 255);
  }

  // Tight ink bounding box, ignoring isolated 1px speckles.
  let minX = workW;
  let minY = workH;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < workH; y++) {
    for (let x = 0; x < workW; x++) {
      const idx = y * workW + x;
      if (inkMap[idx] < 104) continue;
      let neighbors = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= workH) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= workW) continue;
          if (inkMap[ny * workW + nx] >= 72) neighbors++;
        }
      }
      if (neighbors === 0) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }

  // Fallback without neighbor filter if stroke is hairline thin.
  if (maxX < minX || maxY < minY) {
    for (let y = 0; y < workH; y++) {
      for (let x = 0; x < workW; x++) {
        if (inkMap[y * workW + x] >= 96) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
  }

  if (maxX < minX || maxY < minY) return null;

  const tightW = maxX - minX + 1;
  const tightH = maxY - minY + 1;
  if (tightW < 2 || tightH < 2) return null;

  // Build normalized 64x64 canvas matching Rust `ACTIVE_BOX = 56, PAD = 4`
  // using 2x2 supersampled area averaging to preserve smooth rounded corner arcs.
  const scale = ACTIVE_BOX / Math.max(tightW, tightH);
  const scaledW = tightW * scale;
  const scaledH = tightH * scale;
  const offsetX = (CANONICAL_SIZE - scaledW) * 0.5;
  const offsetY = (CANONICAL_SIZE - scaledH) * 0.5;

  const pixels = new Array<number>(CANONICAL_SIZE * CANONICAL_SIZE).fill(0);
  let sumInk = 0;
  const SUB_OFFSETS = [0.25, 0.75];

  const sampleBilinear = (srcX: number, srcY: number): number => {
    if (srcX < minX - 0.5 || srcX > maxX + 0.5 || srcY < minY - 0.5 || srcY > maxY + 0.5) {
      return 0;
    }
    const x0 = Math.max(minX, Math.min(maxX, Math.floor(srcX)));
    const x1 = Math.max(minX, Math.min(maxX, x0 + 1));
    const fx = Math.max(0, Math.min(1, srcX - x0));
    const y0 = Math.max(minY, Math.min(maxY, Math.floor(srcY)));
    const y1 = Math.max(minY, Math.min(maxY, y0 + 1));
    const fy = Math.max(0, Math.min(1, srcY - y0));

    const v00 = inkMap[y0 * workW + x0];
    const v10 = inkMap[y0 * workW + x1];
    const v01 = inkMap[y1 * workW + x0];
    const v11 = inkMap[y1 * workW + x1];
    return (
      v00 * (1 - fx) * (1 - fy) +
      v10 * fx * (1 - fy) +
      v01 * (1 - fx) * fy +
      v11 * fx * fy
    );
  };

  for (let py = 0; py < CANONICAL_SIZE; py++) {
    for (let px = 0; px < CANONICAL_SIZE; px++) {
      let acc = 0;
      for (const oy of SUB_OFFSETS) {
        const srcY = minY + (py + oy - offsetY) / scale - 0.5;
        for (const ox of SUB_OFFSETS) {
          const srcX = minX + (px + ox - offsetX) / scale - 0.5;
          acc += sampleBilinear(srcX, srcY);
        }
      }
      const clamped = Math.max(0, Math.min(255, Math.round(acc * 0.25)));
      pixels[py * CANONICAL_SIZE + px] = clamped;
      sumInk += clamped / 255;
    }
  }

  const aspectRatio = Math.max(0.05, Math.min(10, tightW / tightH));
  const area = Math.max(1, scaledW * scaledH);
  const inkDensity = Math.max(0, Math.min(1, sumInk / area));

  // Render preview thumbnails for UI (white background, dark ink for readability).
  const prevCanvas = document.createElement("canvas");
  prevCanvas.width = CANONICAL_SIZE;
  prevCanvas.height = CANONICAL_SIZE;
  const pctx = prevCanvas.getContext("2d");
  let previewDataUrl = "";
  if (pctx) {
    const outImg = pctx.createImageData(CANONICAL_SIZE, CANONICAL_SIZE);
    for (let i = 0; i < pixels.length; i++) {
      const ink = pixels[i];
      const shade = 255 - ink;
      const p = i * 4;
      outImg.data[p] = shade;
      outImg.data[p + 1] = shade;
      outImg.data[p + 2] = shade;
      outImg.data[p + 3] = 255;
    }
    pctx.putImageData(outImg, 0, 0);
    previewDataUrl = prevCanvas.toDataURL("image/png");
  }

  // Raw tight-cropped reference image for Overlay Diff backdrop.
  const rawCanvas = document.createElement("canvas");
  const rawSize = 140;
  rawCanvas.width = rawSize;
  rawCanvas.height = rawSize;
  const rctx = rawCanvas.getContext("2d");
  let rawCropDataUrl = "";
  if (rctx) {
    const rawScale = ((rawSize - 16) / Math.max(tightW, tightH));
    const rw = tightW * rawScale;
    const rh = tightH * rawScale;
    const rx = (rawSize - rw) * 0.5;
    const ry = (rawSize - rh) * 0.5;
    rctx.fillStyle = inverted ? "#111318" : "#f7f8fa";
    rctx.fillRect(0, 0, rawSize, rawSize);
    rctx.drawImage(workCanvas, minX, minY, tightW, tightH, rx, ry, rw, rh);
    rawCropDataUrl = rawCanvas.toDataURL("image/png");
  }

  return {
    sample: {
      ch,
      size: CANONICAL_SIZE,
      pixels,
      aspectRatio: Number(aspectRatio.toFixed(4)),
      inkDensity: Number(inkDensity.toFixed(4)),
    },
    previewDataUrl,
    rawCropDataUrl,
    usedThreshold,
    inverted,
  };
}

export interface DetectedBoxRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface PixelBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  area: number;
}

function mergePixelBox(a: PixelBox, b: PixelBox): PixelBox {
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
    area: a.area + b.area,
  };
}

function boxWidth(b: PixelBox): number {
  return b.maxX - b.minX + 1;
}

function boxHeight(b: PixelBox): number {
  return b.maxY - b.minY + 1;
}

function toNormalizedPaddedRect(
  b: PixelBox,
  workW: number,
  workH: number
): DetectedBoxRect {
  const bw = boxWidth(b);
  const bh = boxHeight(b);
  const pad = Math.max(2, Math.round(Math.max(bw, bh) * 0.08));
  const x0 = Math.max(0, b.minX - pad);
  const y0 = Math.max(0, b.minY - pad);
  const x1 = Math.min(workW, b.maxX + 1 + pad);
  const y1 = Math.min(workH, b.maxY + 1 + pad);
  return {
    x: Number((x0 / workW).toFixed(4)),
    y: Number((y0 / workH).toFixed(4)),
    w: Number(Math.max(0.04, (x1 - x0) / workW).toFixed(4)),
    h: Number(Math.max(0.04, (y1 - y0) / workH).toFixed(4)),
  };
}

function extractConnectedComponents(
  fg: Uint8Array,
  w: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  minArea: number
): PixelBox[] {
  const roiW = x1 - x0 + 1;
  const roiH = y1 - y0 + 1;
  const visited = new Uint8Array(roiW * roiH);
  const queueX = new Int32Array(roiW * roiH);
  const queueY = new Int32Array(roiW * roiH);
  const comps: PixelBox[] = [];

  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (fg[y * w + x] === 0) continue;
      const localIdx = (y - y0) * roiW + (x - x0);
      if (visited[localIdx]) continue;

      visited[localIdx] = 1;
      let head = 0;
      let tail = 0;
      queueX[tail] = x;
      queueY[tail] = y;
      tail++;

      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let area = 0;

      while (head < tail) {
        const cx = queueX[head];
        const cy = queueY[head];
        head++;
        area++;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < y0 || ny > y1) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = cx + dx;
            if (nx < x0 || nx > x1) continue;
            if (fg[ny * w + nx] === 0) continue;
            const nLocal = (ny - y0) * roiW + (nx - x0);
            if (visited[nLocal]) continue;
            visited[nLocal] = 1;
            queueX[tail] = nx;
            queueY[tail] = ny;
            tail++;
          }
        }
      }

      if (area >= minArea) {
        comps.push({ minX, minY, maxX, maxY, area });
      }
    }
  }
  return comps;
}

/**
 * Automatically detects 1..maxBoxes character bounding boxes on a loaded image.
 * Handles single-character crops, multi-character horizontal headlines (with CJK radical
 * merging so characters like 湖/明/字/川 aren't split into separate strokes), and vertical text.
 */
export function detectCharacterBoxes(
  img: HTMLImageElement,
  opts: { polarity: PolarityMode; threshold: number | null; maxBoxes?: number }
): DetectedBoxRect[] {
  const imgW = img.naturalWidth || img.width;
  const imgH = img.naturalHeight || img.height;
  if (imgW <= 0 || imgH <= 0) return [];

  const maxBoxes = Math.max(1, Math.min(3, opts.maxBoxes ?? 3));
  const maxDim = 360;
  const scale = Math.min(1, maxDim / Math.max(imgW, imgH));
  const workW = Math.max(24, Math.round(imgW * scale));
  const workH = Math.max(24, Math.round(imgH * scale));

  const canvas = document.createElement("canvas");
  canvas.width = workW;
  canvas.height = workH;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return [];

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, workW, workH);
  ctx.drawImage(img, 0, 0, workW, workH);

  const rgba = ctx.getImageData(0, 0, workW, workH).data;
  const total = workW * workH;
  const rgbFlat = new Uint8ClampedArray(total * 4);
  const luma = new Float32Array(total);
  const hist = new Uint32Array(256);

  for (let i = 0; i < total; i++) {
    const p = i * 4;
    const alpha = rgba[p + 3] / 255;
    const r = rgba[p] * alpha + 255 * (1 - alpha);
    const g = rgba[p + 1] * alpha + 255 * (1 - alpha);
    const b = rgba[p + 2] * alpha + 255 * (1 - alpha);
    rgbFlat[p] = r;
    rgbFlat[p + 1] = g;
    rgbFlat[p + 2] = b;
    rgbFlat[p + 3] = 255;
    luma[i] = 0.299 * r + 0.587 * g + 0.114 * b;
  }

  const border = detectBorderStats(rgbFlat, luma, workW, workH);
  const inverted =
    opts.polarity === "light_on_dark"
      ? true
      : opts.polarity === "dark_on_light"
        ? false
        : border.darkBg;

  const signal = new Float32Array(total);
  if (opts.polarity === "auto") {
    for (let i = 0; i < total; i++) {
      const p = i * 4;
      const dr = rgbFlat[p] - border.bgR;
      const dg = rgbFlat[p + 1] - border.bgG;
      const db = rgbFlat[p + 2] - border.bgB;
      const colorDist = Math.sqrt(dr * dr + dg * dg + db * db) / 1.73205;
      const lumaDiff = Math.abs(luma[i] - border.bgLuma);
      const val = Math.max(0, Math.min(255, Math.max(lumaDiff, colorDist * 0.92)));
      signal[i] = val;
      hist[Math.round(val)]++;
    }
  } else {
    for (let i = 0; i < total; i++) {
      const val = Math.max(0, Math.min(255, luma[i]));
      signal[i] = val;
      hist[Math.round(val)]++;
    }
  }

  const usedThreshold =
    opts.threshold !== null
      ? Math.max(16, Math.min(240, Math.round(opts.threshold)))
      : computeOtsuThreshold(hist, total);

  const fg = new Uint8Array(total);
  let fgTotal = 0;
  for (let i = 0; i < total; i++) {
    const val = signal[i];
    const isInk =
      opts.polarity === "auto"
        ? val >= usedThreshold
        : inverted
          ? val >= usedThreshold
          : val <= usedThreshold;
    if (isInk) {
      fg[i] = 1;
      fgTotal++;
    }
  }

  // Reject blank or completely solid noisy images.
  if (fgTotal < 8 || fgTotal > total * 0.92) return [];

  // Extract global components with speckle filtering to find true ink bounds.
  const globalMinArea = Math.max(3, Math.round(total * 0.00025));
  const globalComps = extractConnectedComponents(
    fg,
    workW,
    0,
    0,
    workW - 1,
    workH - 1,
    globalMinArea
  );
  if (globalComps.length === 0) return [];

  let allMinX = workW;
  let allMinY = workH;
  let allMaxX = 0;
  let allMaxY = 0;
  let allArea = 0;
  for (const c of globalComps) {
    if (c.minX < allMinX) allMinX = c.minX;
    if (c.minY < allMinY) allMinY = c.minY;
    if (c.maxX > allMaxX) allMaxX = c.maxX;
    if (c.maxY > allMaxY) allMaxY = c.maxY;
    allArea += c.area;
  }
  const allW = allMaxX - allMinX + 1;
  const allH = allMaxY - allMinY + 1;
  if (allW < 4 || allH < 4) return [];

  // Find horizontal row bands (lines of text).
  const rowCounts = new Uint32Array(workH);
  for (let y = allMinY; y <= allMaxY; y++) {
    let cnt = 0;
    const off = y * workW;
    for (let x = allMinX; x <= allMaxX; x++) {
      cnt += fg[off + x];
    }
    rowCounts[y] = cnt;
  }

  interface RowBand {
    y0: number;
    y1: number;
    ink: number;
  }
  const bands: RowBand[] = [];
  let inBand = false;
  let bStart = 0;
  let bInk = 0;
  const rowMinInk = Math.max(1, Math.round(allW * 0.006));
  for (let y = allMinY; y <= allMaxY; y++) {
    if (rowCounts[y] >= rowMinInk) {
      if (!inBand) {
        inBand = true;
        bStart = y;
        bInk = 0;
      }
      bInk += rowCounts[y];
    } else if (inBand) {
      bands.push({ y0: bStart, y1: y - 1, ink: bInk });
      inBand = false;
    }
  }
  if (inBand) {
    bands.push({ y0: bStart, y1: allMaxY, ink: bInk });
  }

  // Merge tiny vertical gaps inside the same text line (e.g. top dot of i / 宀 radical of 字).
  const mergedBands: RowBand[] = [];
  const lineGapLimit = Math.max(2, Math.round(Math.min(allW, allH) * 0.09));
  for (const band of bands) {
    const prev = mergedBands[mergedBands.length - 1];
    if (prev && band.y0 - prev.y1 - 1 <= lineGapLimit) {
      prev.y1 = band.y1;
      prev.ink += band.ink;
    } else {
      mergedBands.push({ ...band });
    }
  }

  // Case 1: Single-character screenshot (roughly square/portrait single glyph, 1 band).
  if (mergedBands.length <= 1 && allW <= allH * 1.42 && allH <= allW * 1.75) {
    return [
      toNormalizedPaddedRect(
        { minX: allMinX, minY: allMinY, maxX: allMaxX, maxY: allMaxY, area: allArea },
        workW,
        workH
      ),
    ];
  }

  // Case 2: Vertical text column (tall narrow image with >=2 character-sized stacked bands).
  if (allH > allW * 1.65 && mergedBands.length >= 2) {
    const vertBoxes: PixelBox[] = [];
    for (const band of mergedBands) {
      const bh = band.y1 - band.y0 + 1;
      if (bh < allW * 0.35) continue;
      let bx0 = workW;
      let bx1 = 0;
      let area = 0;
      for (let y = band.y0; y <= band.y1; y++) {
        const off = y * workW;
        for (let x = allMinX; x <= allMaxX; x++) {
          if (fg[off + x]) {
            if (x < bx0) bx0 = x;
            if (x > bx1) bx1 = x;
            area++;
          }
        }
      }
      if (bx1 >= bx0 && area >= globalMinArea) {
        vertBoxes.push({ minX: bx0, minY: band.y0, maxX: bx1, maxY: band.y1, area });
      }
    }
    if (vertBoxes.length >= 2) {
      const picked = vertBoxes.slice(0, maxBoxes);
      return picked.map((b) => toNormalizedPaddedRect(b, workW, workH));
    }
  }

  // Case 3: Pick primary horizontal text line (largest visual prominence).
  const primaryBand =
    mergedBands.length > 0
      ? mergedBands.reduce((best, cur) => {
          const curScore = (cur.y1 - cur.y0 + 1) * Math.sqrt(Math.max(1, cur.ink));
          const bestScore = (best.y1 - best.y0 + 1) * Math.sqrt(Math.max(1, best.ink));
          return curScore > bestScore ? cur : best;
        })
      : { y0: allMinY, y1: allMaxY, ink: allArea };

  const lineH = Math.max(4, primaryBand.y1 - primaryBand.y0 + 1);
  const lineMinArea = Math.max(3, Math.round(lineH * lineH * 0.008));
  let boxes = extractConnectedComponents(
    fg,
    workW,
    allMinX,
    primaryBand.y0,
    allMaxX,
    primaryBand.y1,
    lineMinArea
  );
  if (boxes.length === 0) {
    return [
      toNormalizedPaddedRect(
        { minX: allMinX, minY: primaryBand.y0, maxX: allMaxX, maxY: primaryBand.y1, area: primaryBand.ink },
        workW,
        workH
      ),
    ];
  }

  // Iterative greedy merge:
  // 1) Overlapping X intervals (e.g. top-bottom CJK radicals 宀+子=字, i+dot)
  // 2) Close left-right CJK radicals (e.g. 氵+古+月=湖, 日+月=明, 川) while respecting ~square glyph width.
  let mergedAny = true;
  while (mergedAny && boxes.length > 1) {
    mergedAny = false;
    boxes.sort((a, b) => a.minX - b.minX);

    // Pass A: X-overlapping components whose merged width stays reasonable
    let bestOverlapIdx = -1;
    for (let i = 0; i < boxes.length - 1; i++) {
      const a = boxes[i];
      const b = boxes[i + 1];
      const mergedW = Math.max(a.maxX, b.maxX) - Math.min(a.minX, b.minX) + 1;
      if (b.minX <= a.maxX + 1 && mergedW <= lineH * 1.28) {
        bestOverlapIdx = i;
        break;
      }
    }
    if (bestOverlapIdx >= 0) {
      boxes[bestOverlapIdx] = mergePixelBox(boxes[bestOverlapIdx], boxes[bestOverlapIdx + 1]);
      boxes.splice(bestOverlapIdx + 1, 1);
      mergedAny = true;
      continue;
    }

    // Pass B: Closest small-gap pair that forms a single CJK/Latin glyph (width <= 1.14 * lineH)
    let bestPairIdx = -1;
    let bestGap = Number.POSITIVE_INFINITY;
    for (let i = 0; i < boxes.length - 1; i++) {
      const a = boxes[i];
      const b = boxes[i + 1];
      const gap = b.minX - a.maxX - 1;
      const mergedW = Math.max(a.maxX, b.maxX) - Math.min(a.minX, b.minX) + 1;
      if (mergedW > lineH * 1.14) continue;
      const minW = Math.min(boxWidth(a), boxWidth(b));
      const looksLikeRadical = minW <= lineH * 0.58 && gap <= lineH * 0.16;
      const tinyInternalGap = gap <= lineH * 0.07;
      if ((looksLikeRadical || tinyInternalGap) && gap < bestGap) {
        bestGap = gap;
        bestPairIdx = i;
      }
    }
    if (bestPairIdx >= 0) {
      boxes[bestPairIdx] = mergePixelBox(boxes[bestPairIdx], boxes[bestPairIdx + 1]);
      boxes.splice(bestPairIdx + 1, 1);
      mergedAny = true;
    }
  }

  // Split any overly wide touching pair (e.g. tight Latin kerning) along its deepest vertical valley.
  const refined: PixelBox[] = [];
  for (const b of boxes) {
    const bw = boxWidth(b);
    if (bw > lineH * 1.75) {
      const lo = b.minX + Math.floor(bw * 0.28);
      const hi = b.minX + Math.ceil(bw * 0.72);
      let bestX = -1;
      let bestInk = Number.POSITIVE_INFINITY;
      for (let x = lo; x <= hi; x++) {
        let colInk = 0;
        for (let y = b.minY; y <= b.maxY; y++) {
          colInk += fg[y * workW + x];
        }
        if (colInk < bestInk) {
          bestInk = colInk;
          bestX = x;
        }
      }
      if (bestX > b.minX + 2 && bestX < b.maxX - 2 && bestInk <= Math.max(1, lineH * 0.14)) {
        refined.push({ ...b, maxX: bestX - 1, area: Math.round(b.area / 2) });
        refined.push({ ...b, minX: bestX + 1, area: Math.round(b.area / 2) });
        continue;
      }
    }
    refined.push(b);
  }

  // Filter out tiny punctuation/dots when full characters exist.
  const fullChars = refined.filter(
    (b) => boxHeight(b) >= lineH * 0.42 || boxWidth(b) >= lineH * 0.35
  );
  const candidates = fullChars.length > 0 ? fullChars : refined;

  // Pick up to `maxBoxes` clearest characters, keeping left-to-right reading order.
  let chosen = candidates;
  if (candidates.length > maxBoxes) {
    const scored = candidates.map((b, idx) => {
      const bw = boxWidth(b);
      const bh = boxHeight(b);
      const ar = bw / Math.max(1, bh);
      const density = b.area / Math.max(1, bw * bh);
      const hScore = Math.min(1, bh / lineH);
      const arScore = Math.exp(-Math.abs(Math.log(Math.max(0.2, ar) / 0.92)) * 1.4);
      const densScore = density >= 0.08 && density <= 0.68 ? 1.0 : 0.45;
      return { b, idx, score: hScore * 0.45 + arScore * 0.35 + densScore * 0.2 };
    });
    scored.sort((a, b) => b.score - a.score);
    chosen = scored
      .slice(0, maxBoxes)
      .sort((a, b) => a.idx - b.idx)
      .map((s) => s.b);
  }

  return chosen.map((b) => toNormalizedPaddedRect(b, workW, workH));
}
